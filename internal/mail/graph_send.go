//go:build !lite

package mail

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/hashicorp/go-retryablehttp"

	"mailbox-hub/internal/store"
)

type graphOutgoingAttachment struct {
	filename     string
	contentType  string
	raw          []byte
	localPath    string
	size         int64
	openReaderAt func() (io.ReaderAt, io.Closer, int64, error)
}

func (a graphOutgoingAttachment) byteSize() int64 {
	if a.size > 0 {
		return a.size
	}
	if a.raw != nil {
		return int64(len(a.raw))
	}
	if a.localPath != "" {
		if info, err := os.Stat(a.localPath); err == nil {
			return info.Size()
		}
	}
	return 0
}

// graphSendParams 为 Graph 443 发信双通道路由提供结构化参数与原始 MIME 字节流
type graphSendParams struct {
	fromEmail   string
	fromName    string
	subject     string
	textBody    string
	to          []string
	cc          []string
	bcc         []string
	replyTo     []string
	inReplyTo   string
	references  string
	headers     []graphInternetHeader
	attachments []graphOutgoingAttachment
	rawMIME     []byte
}

type graphEmailAddress struct {
	Address string `json:"address"`
}

type graphRecipientPayload struct {
	EmailAddress graphEmailAddress `json:"emailAddress"`
}

type graphSingleValueExtendedProperty struct {
	ID    string `json:"id"`
	Value string `json:"value"`
}

type graphDraftMessage struct {
	From                          *graphRecipientPayload             `json:"from,omitempty"`
	Subject                       string                             `json:"subject"`
	Body                          graphItemBody                      `json:"body"`
	ToRecipients                  []graphRecipientPayload            `json:"toRecipients"`
	CcRecipients                  []graphRecipientPayload            `json:"ccRecipients"`
	BccRecipients                 []graphRecipientPayload            `json:"bccRecipients"`
	ReplyTo                       []graphRecipientPayload            `json:"replyTo"`
	InternetMessageHeaders        []graphInternetHeader              `json:"internetMessageHeaders,omitempty"`
	SingleValueExtendedProperties []graphSingleValueExtendedProperty `json:"singleValueExtendedProperties,omitempty"`
}

func graphRecipientPayloads(list []string) []graphRecipientPayload {
	out := make([]graphRecipientPayload, 0, len(list))
	for _, item := range list {
		addr := strings.TrimSpace(item)
		if addr == "" {
			continue
		}
		out = append(out, graphRecipientPayload{EmailAddress: graphEmailAddress{Address: addr}})
	}
	return out
}

func (gc *graphClient) doBytes(ctx context.Context, method, rawURL string, body []byte, headers map[string]string) (*http.Response, []byte, error) {
	reqCtx, cancel := context.WithTimeout(ctx, graphRequestTimeout)
	defer cancel()
	build := func() (*retryablehttp.Request, error) {
		req, err := retryablehttp.NewRequestWithContext(reqCtx, method, rawURL, bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		return req, nil
	}
	resp, err := gc.do(reqCtx, rawURL, build)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, graphMaxResponseBytes+1))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(data)) > graphMaxResponseBytes {
		return nil, nil, errors.New("Graph 响应体超过大小上限")
	}
	return resp, data, nil
}

// sendMailViaMicrosoftGraph 经 443 HTTPS 直发 Microsoft Graph：
// 1) rawMIME <= 3MB：Base64 后以 text/plain 提交 /me/sendMail，100% 保留别名头、线程头与内联结构；
// 2) rawMIME > 3MB：创建草稿 → 分片 createUploadSession 上传附件 → 提交草稿发送。
func (m *Manager) sendMailViaMicrosoftGraph(ctx context.Context, acc *store.Account, p graphSendParams) error {
	if acc == nil {
		return errors.New("发件账号不能为空")
	}
	gc, err := m.newGraphClient(ctx, acc)
	if err != nil {
		return err
	}

	// 通道 A：小体积邮件直接 MIME Base64 发送
	if len(p.rawMIME) > 0 && len(p.rawMIME) <= graphSendMIMEMaxBytes {
		encoded := base64.StdEncoding.EncodeToString(p.rawMIME)
		resp, body, err := gc.doBytes(ctx, http.MethodPost, gc.apiURL("/me/sendMail"), []byte(encoded), map[string]string{
			"Content-Type": "text/plain; charset=utf-8",
		})
		if err != nil {
			return err
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return fmt.Errorf("Graph sendMail 失败: %s", graphResponseError(resp.StatusCode, body))
		}
		return nil
	}

	// 通道 B：大附件走草稿 + createUploadSession 分片上传
	// Microsoft Graph v1.0 规定 internetMessageHeaders 仅允许 x-/X- 前缀自定义头，
	// 标准回复线程头 In-Reply-To / References 必须经 MAPI singleValueExtendedProperties（0x1042 / 0x1039）写入。
	var customHeaders []graphInternetHeader
	for _, h := range p.headers {
		if len(h.Name) >= 2 && (strings.HasPrefix(h.Name, "x-") || strings.HasPrefix(h.Name, "X-")) {
			customHeaders = append(customHeaders, h)
		}
	}
	var extProps []graphSingleValueExtendedProperty
	if v := strings.TrimSpace(p.inReplyTo); v != "" {
		extProps = append(extProps, graphSingleValueExtendedProperty{ID: "String 0x1042", Value: v})
	}
	if v := strings.TrimSpace(p.references); v != "" {
		extProps = append(extProps, graphSingleValueExtendedProperty{ID: "String 0x1039", Value: v})
	}
	var fromPayload *graphRecipientPayload
	if fromAddr := strings.TrimSpace(p.fromEmail); fromAddr != "" && !strings.EqualFold(fromAddr, strings.TrimSpace(acc.Email)) {
		emailAddress := graphEmailAddress{Address: fromAddr}
		fromPayload = &graphRecipientPayload{EmailAddress: emailAddress}
	}
	draftPayload := graphDraftMessage{
		From:                          fromPayload,
		Subject:                       strings.TrimSpace(p.subject),
		Body:                          graphItemBody{ContentType: "Text", Content: p.textBody},
		ToRecipients:                  graphRecipientPayloads(p.to),
		CcRecipients:                  graphRecipientPayloads(p.cc),
		BccRecipients:                 graphRecipientPayloads(p.bcc),
		ReplyTo:                       graphRecipientPayloads(p.replyTo),
		InternetMessageHeaders:        customHeaders,
		SingleValueExtendedProperties: extProps,
	}
	jsonHeaders := map[string]string{"Content-Type": "application/json"}
	resp, body, err := gc.doJSON(ctx, http.MethodPost, gc.apiURL("/me/messages"), draftPayload, jsonHeaders)
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("Graph 创建草稿失败: %s", graphResponseError(resp.StatusCode, body))
	}
	var created struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(body, &created); err != nil || strings.TrimSpace(created.ID) == "" {
		return fmt.Errorf("解析 Graph 草稿 ID 失败: %s", graphResponseError(resp.StatusCode, body))
	}
	draftID := strings.TrimSpace(created.ID)
	draftURL := gc.apiURL("/me/messages/" + url.PathEscape(draftID))

	sent := false
	defer func() {
		if sent {
			return
		}
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _, _ = gc.doJSON(cleanupCtx, http.MethodDelete, draftURL, nil, nil)
	}()

	for _, att := range p.attachments {
		name := strings.TrimSpace(att.filename)
		if name == "" {
			name = "attachment"
		}
		size := att.byteSize()
		if size <= 0 {
			// Graph 的 createUploadSession 拒绝 size=0 的附件（400）；0 字节附件改为直接创建 fileAttachment 挂载到草稿
			contentType := strings.TrimSpace(att.contentType)
			if contentType == "" {
				contentType = "application/octet-stream"
			}
			zeroPayload := map[string]any{
				"@odata.type":  "#microsoft.graph.fileAttachment",
				"name":         name,
				"contentType":  contentType,
				"contentBytes": "",
			}
			zResp, zBody, zErr := gc.doJSON(ctx, http.MethodPost, draftURL+"/attachments", zeroPayload, jsonHeaders)
			if zErr != nil {
				return zErr
			}
			if zResp.StatusCode < 200 || zResp.StatusCode >= 300 {
				return fmt.Errorf("Graph 创建 0 字节附件失败: %s", graphResponseError(zResp.StatusCode, zBody))
			}
			continue
		}
		sessionPayload := map[string]any{
			"AttachmentItem": map[string]any{
				"attachmentType": "file",
				"name":           name,
				"size":           size,
			},
		}
		resp, body, err := gc.doJSON(ctx, http.MethodPost, draftURL+"/attachments/createUploadSession", sessionPayload, jsonHeaders)
		if err != nil {
			return err
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return fmt.Errorf("Graph 创建附件上传会话失败: %s", graphResponseError(resp.StatusCode, body))
		}
		var session struct {
			UploadURL string `json:"uploadUrl"`
		}
		if err := json.Unmarshal(body, &session); err != nil || strings.TrimSpace(session.UploadURL) == "" {
			return fmt.Errorf("解析 Graph uploadUrl 失败: %s", graphResponseError(resp.StatusCode, body))
		}
		uploadURL := strings.TrimSpace(session.UploadURL)
		if err := validateGraphUploadURL(uploadURL); err != nil {
			return err
		}

		var readerAt io.ReaderAt
		var directCloser io.Closer
		var tmp *os.File
		var tmpName string
		if att.openReaderAt != nil {
			// outbox 暂存附件：直接对 .enc 密文文件做 sio.DecryptReaderAt 分段流式解密上传，全程零明文临时文件
			ra, closer, plainSize, openErr := att.openReaderAt()
			if openErr != nil {
				return openErr
			}
			readerAt = ra
			directCloser = closer
			if size <= 0 {
				size = plainSize
			}
		} else if att.localPath != "" {
			// 已有本地附件文件：直接打开 *os.File 作为 io.ReaderAt 流式分片读取，避免二次磁盘拷贝
			f, openErr := os.Open(att.localPath)
			if openErr != nil {
				return openErr
			}
			if size <= 0 {
				if st, sErr := f.Stat(); sErr == nil {
					size = st.Size()
				}
			}
			readerAt = f
			directCloser = f
		} else {
			tmp, err = os.CreateTemp("", "maillite-graph-upload-*")
			if err != nil {
				return err
			}
			tmpName = tmp.Name()
			_, err = io.Copy(tmp, bytes.NewReader(att.raw))
			if err != nil {
				_ = tmp.Close()
				_ = os.Remove(tmpName)
				return err
			}
			if err := tmp.Chmod(0o600); err != nil {
				_ = tmp.Close()
				_ = os.Remove(tmpName)
				return err
			}
			readerAt = tmp
		}

		var uploadErr error
		for offset := int64(0); offset < size; offset += graphUploadChunkSize {
			chunkLen := graphUploadChunkSize
			if offset+chunkLen > size {
				chunkLen = size - offset
			}
			off, ln := offset, chunkLen
			chunkHeaders := map[string]string{
				"Content-Type":  "application/octet-stream",
				"Content-Range": fmt.Sprintf("bytes %d-%d/%d", off, off+ln-1, size),
			}
			bodyFn := func() (io.Reader, error) {
				return io.NewSectionReader(readerAt, off, ln), nil
			}
			chunkResp, cErr := gc.doStreamPUT(ctx, uploadURL, bodyFn, ln, chunkHeaders)
			if cErr != nil {
				uploadErr = cErr
				break
			}
			if chunkResp.StatusCode < 200 || chunkResp.StatusCode >= 300 {
				errBody, _ := io.ReadAll(io.LimitReader(chunkResp.Body, 8<<10))
				_ = chunkResp.Body.Close()
				uploadErr = fmt.Errorf("Graph 附件分片上传失败 (offset=%d): %s", off, graphResponseError(chunkResp.StatusCode, errBody))
				break
			}
			_, _ = io.Copy(io.Discard, io.LimitReader(chunkResp.Body, 8<<10))
			_ = chunkResp.Body.Close()
		}
		if tmp != nil {
			_ = tmp.Close()
		} else if directCloser != nil {
			_ = directCloser.Close()
		}
		if tmpName != "" {
			_ = os.Remove(tmpName)
		}
		if uploadErr != nil {
			return uploadErr
		}
	}

	resp, body, err = gc.doJSON(ctx, http.MethodPost, draftURL+"/send", nil, nil)
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("Graph 提交草稿发信失败: %s", graphResponseError(resp.StatusCode, body))
	}
	sent = true
	return nil
}
