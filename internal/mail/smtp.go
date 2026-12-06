//go:build !lite

package mail

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"net"
	"net/smtp"
	"net/textproto"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"mailbox-hub/internal/store"
)

// OutgoingAttachment 前端上传的待发送邮件附件
type OutgoingAttachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	DataBase64  string `json:"data_base64"`
}

// SendMailInput 发送或回复邮件参数
type SendMailInput struct {
	AccountID    int64                `json:"account_id"`
	To           string               `json:"to"`
	Subject      string               `json:"subject"`
	TextBody     string               `json:"text_body"`
	ReplyToMsgID int64                `json:"reply_to_msg_id"`
	Attachments  []OutgoingAttachment `json:"attachments"`
}

// InferSMTPTarget 根据邮箱服务商与域名自动推导最佳 SMTP 主机、端口及是否直连 Implicit TLS (465)
func InferSMTPTarget(provider, email, imapHost string) (host string, port int, implicitTLS bool) {
	p := strings.ToLower(strings.TrimSpace(provider))
	domain := ""
	if at := strings.LastIndex(strings.ToLower(strings.TrimSpace(email)), "@"); at >= 0 {
		domain = strings.ToLower(strings.TrimSpace(email[at+1:]))
	}

	switch {
	case p == "gmail" || domain == "gmail.com" || domain == "googlemail.com":
		return "smtp.gmail.com", 465, true
	case p == "qq" || domain == "qq.com" || domain == "foxmail.com" || domain == "vip.qq.com":
		return "smtp.qq.com", 465, true
	case domain == "vip.163.com":
		return "smtp.vip.163.com", 465, true
	case domain == "yeah.net":
		return "smtp.yeah.net", 465, true
	case p == "163" || domain == "163.com":
		return "smtp.163.com", 465, true
	case p == "126" || domain == "126.com":
		return "smtp.126.com", 465, true
	case p == "icloud" || domain == "icloud.com" || domain == "me.com" || domain == "mac.com":
		return "smtp.mail.me.com", 587, false
	case p == "outlook" || domain == "outlook.com" || domain == "hotmail.com" || domain == "live.com" || domain == "msn.com":
		return "smtp-mail.outlook.com", 587, false
	case p == "yahoo" || strings.HasPrefix(domain, "yahoo.") || domain == "ymail.com":
		return "smtp.mail.yahoo.com", 465, true
	case p == "yandex" || strings.HasPrefix(domain, "yandex."):
		return "smtp.yandex.com", 465, true
	case p == "exmail_qq" || domain == "exmail.qq.com":
		return "smtp.exmail.qq.com", 465, true
	case p == "aliyun_qiye" || domain == "qiye.aliyun.com":
		return "smtp.qiye.aliyun.com", 465, true
	default:
		ih := strings.ToLower(strings.TrimSpace(imapHost))
		if strings.HasPrefix(ih, "imap.") {
			return "smtp." + strings.TrimPrefix(ih, "imap."), 465, true
		}
		if domain != "" {
			return "smtp." + domain, 465, true
		}
		return ih, 465, true
	}
}

// loginFallbackAuth 同时兼容标准 PLAIN 与微软/企业邮局常见的 LOGIN 认证机制
type loginFallbackAuth struct {
	username string
	password string
	host     string
}

func (a *loginFallbackAuth) Start(server *smtp.ServerInfo) (string, []byte, error) {
	isLocalHost := a.host == "localhost" || a.host == "127.0.0.1" || a.host == "::1"
	if !server.TLS && !isLocalHost {
		return "", nil, errors.New("拒绝在非加密 SMTP 连接上发送凭证")
	}
	for _, mech := range server.Auth {
		if strings.EqualFold(mech, "PLAIN") {
			resp := []byte("\x00" + a.username + "\x00" + a.password)
			return "PLAIN", resp, nil
		}
	}
	for _, mech := range server.Auth {
		if strings.EqualFold(mech, "LOGIN") {
			return "LOGIN", []byte(a.username), nil
		}
	}
	return "PLAIN", []byte("\x00" + a.username + "\x00" + a.password), nil
}

func (a *loginFallbackAuth) Next(fromServer []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	prompt := strings.ToLower(strings.TrimSpace(string(fromServer)))
	if strings.Contains(prompt, "user") || strings.Contains(prompt, "login") {
		return []byte(a.username), nil
	}
	if strings.Contains(prompt, "pass") {
		return []byte(a.password), nil
	}
	return nil, nil
}

// SendMail 复用账号已存授权码与代理分流规则通过 SMTP 发送邮件，并将已发邮件落库同步到气泡流
func (m *Manager) SendMail(ctx context.Context, in SendMailInput) (*store.MessageSummary, error) {
	if in.AccountID <= 0 {
		return nil, errors.New("请选择发件邮箱账号")
	}
	toAddr := strings.TrimSpace(in.To)
	if toAddr == "" || !strings.Contains(toAddr, "@") || strings.ContainsAny(toAddr, "\r\n") {
		return nil, errors.New("请输入有效的收件人邮箱地址")
	}
	bodyText := strings.TrimSpace(in.TextBody)
	if bodyText == "" && len(in.Attachments) == 0 {
		return nil, errors.New("邮件正文不能为空")
	}

	acc, err := m.store.GetAccount(in.AccountID)
	if err != nil {
		return nil, err
	}
	pwd, err := m.store.DecryptAccountPassword(acc)
	if err != nil {
		return nil, fmt.Errorf("解密发件账号凭证失败: %w", err)
	}

	subject := strings.TrimSpace(in.Subject)
	var inReplyTo, references string
	if in.ReplyToMsgID > 0 {
		if orig, gErr := m.store.GetMessage(in.ReplyToMsgID); gErr == nil && orig != nil {
			if orig.MessageID != "" {
				msgIDClean := orig.MessageID
				if !strings.HasPrefix(msgIDClean, "<") {
					msgIDClean = "<" + msgIDClean + ">"
				}
				inReplyTo = msgIDClean
				references = msgIDClean
			}
			if subject == "" && strings.TrimSpace(orig.Subject) != "" {
				if strings.HasPrefix(strings.ToLower(orig.Subject), "re:") {
					subject = orig.Subject
				} else {
					subject = "Re: " + orig.Subject
				}
			}
		}
	}
	if subject == "" {
		runes := []rune(strings.ReplaceAll(bodyText, "\n", " "))
		if len(runes) > 28 {
			subject = string(runes[:28]) + "…"
		} else if len(runes) > 0 {
			subject = string(runes)
		} else {
			subject = "来自 TeleMail 的消息"
		}
	}

	// 解析并校验待发送附件（先仅在内存校验与构包，待 SMTP 投递成功后再落盘，杜绝失败产生孤儿附件文件）
	var preparedAtts []smtpAttachment
	now := time.Now()

	for idx, att := range in.Attachments {
		b64 := strings.TrimSpace(att.DataBase64)
		if comma := strings.IndexByte(b64, ','); comma >= 0 && strings.Contains(b64[:comma], "base64") {
			b64 = b64[comma+1:]
		}
		rawBytes, decErr := base64.StdEncoding.DecodeString(b64)
		if decErr != nil {
			return nil, fmt.Errorf("解析附件 %q 失败: %w", att.Filename, decErr)
		}
		if len(rawBytes) > 20*1024*1024 {
			return nil, fmt.Errorf("单个附件 %q 超过 20MB 限制", att.Filename)
		}
		fn := cleanMIMEHeaderValue(sanitizeFilename(att.Filename))
		if fn == "" {
			fn = fmt.Sprintf("file_%d.bin", idx+1)
		}
		ct := sanitizeAttachmentContentType(att.ContentType)

		preparedAtts = append(preparedAtts, smtpAttachment{
			filename:    fn,
			contentType: ct,
			raw:         rawBytes,
		})
	}

	msgIDHeader := generateMessageID(acc.Email)
	rawMIME, err := buildOutgoingMIME(acc.DisplayName, acc.Email, toAddr, subject, bodyText, msgIDHeader, inReplyTo, references, now, preparedAtts)
	if err != nil {
		return nil, err
	}

	settings, _ := m.store.GetSettings()
	proxyUsed := ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy)
	smtpHost, smtpPort, implicitTLS := InferSMTPTarget(acc.Provider, acc.Email, acc.IMAPHost)

	if err := dialAndSendSMTP(ctx, smtpHost, smtpPort, implicitTLS, proxyUsed, acc.Email, pwd, toAddr, rawMIME); err != nil {
		// 若自定义邮箱 465 直连失败，自动回退一次 587 STARTTLS
		if acc.Provider == "custom" && implicitTLS && smtpPort == 465 {
			if err2 := dialAndSendSMTP(ctx, smtpHost, 587, false, proxyUsed, acc.Email, pwd, toAddr, rawMIME); err2 != nil {
				return nil, fmt.Errorf("SMTP 发送失败 (%s:465/587): %w", smtpHost, err)
			}
		} else {
			return nil, fmt.Errorf("SMTP 发送失败 (%s:%d): %w", smtpHost, smtpPort, err)
		}
	}

	// 仅在 SMTP 发送成功后再将附件缓存落盘；若后续写库失败则回滚清理本次写入的附件
	var writtenPaths []string
	if m.attachmentsDir != "" && len(preparedAtts) > 0 {
		subDir := filepath.Join(m.attachmentsDir, fmt.Sprintf("acc_%d_sent", acc.ID))
		if mkErr := os.MkdirAll(subDir, 0o700); mkErr == nil {
			for idx := range preparedAtts {
				savedPath := filepath.Join(subDir, fmt.Sprintf("%d_%d_%s", now.UnixNano(), idx+1, preparedAtts[idx].filename))
				if wErr := os.WriteFile(savedPath, preparedAtts[idx].raw, 0o600); wErr == nil {
					preparedAtts[idx].localPath = savedPath
					writtenPaths = append(writtenPaths, savedPath)
				}
			}
		}
	}

	var storeAtts []store.Attachment
	for idx, pa := range preparedAtts {
		storeAtts = append(storeAtts, store.Attachment{
			PartID:      strconv.Itoa(idx + 2),
			Filename:    pa.filename,
			ContentType: pa.contentType,
			Size:        int64(len(pa.raw)),
			LocalPath:   pa.localPath,
		})
	}

	snippet := buildSnippet(bodyText, "")
	summary, err := m.store.SaveOutboundMessage(store.MessageInsert{
		AccountID:      acc.ID,
		MessageID:      strings.Trim(msgIDHeader, "<>"),
		Subject:        subject,
		FromName:       acc.DisplayName,
		FromAddress:    acc.Email,
		ToAddress:      toAddr,
		ReceivedAt:     now,
		Snippet:        snippet,
		TextBody:       bodyText,
		HasAttachments: len(storeAtts) > 0,
		RawSize:        int64(len(rawMIME)),
		Attachments:    storeAtts,
	})
	if err != nil {
		for _, p := range writtenPaths {
			_ = os.Remove(p)
		}
		return nil, err
	}

	m.hub.Broadcast("new_message", *summary)
	if updatedAcc, aErr := m.store.GetAccount(acc.ID); aErr == nil {
		m.DecorateAccount(updatedAcc)
		m.hub.Broadcast("account_updated", updatedAcc)
	}
	if counts, cErr := m.store.GetOverviewCounts(); cErr == nil {
		m.hub.Broadcast("overview_counts", counts)
	}
	return summary, nil
}

func dialAndSendSMTP(
	ctx context.Context,
	host string,
	port int,
	implicitTLS bool,
	proxyURL string,
	fromEmail string,
	password string,
	toEmail string,
	rawMIME []byte,
) error {
	sendCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	targetAddr := net.JoinHostPort(host, strconv.Itoa(port))
	rawConn, err := dialRawOrProxy(sendCtx, targetAddr, proxyURL)
	if err != nil {
		return err
	}
	_ = rawConn.SetDeadline(time.Now().Add(25 * time.Second))

	tlsCfg := &tls.Config{
		ServerName: host,
		MinVersion: tls.VersionTLS12,
	}

	var client *smtp.Client
	if implicitTLS {
		tlsConn := tls.Client(rawConn, tlsCfg)
		if err := tlsConn.HandshakeContext(sendCtx); err != nil {
			_ = rawConn.Close()
			return fmt.Errorf("SMTP TLS 握手失败: %w", err)
		}
		client, err = smtp.NewClient(tlsConn, host)
		if err != nil {
			_ = tlsConn.Close()
			return err
		}
	} else {
		client, err = smtp.NewClient(rawConn, host)
		if err != nil {
			_ = rawConn.Close()
			return err
		}
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err := client.StartTLS(tlsCfg); err != nil {
				_ = client.Close()
				return fmt.Errorf("SMTP STARTTLS 升级失败: %w", err)
			}
		} else if host != "localhost" && host != "127.0.0.1" && host != "::1" {
			_ = client.Close()
			return errors.New("SMTP 服务器未启用 STARTTLS 加密，拒绝明文传输邮箱凭证")
		}
	}
	defer func() { _ = client.Close() }()

	auth := &loginFallbackAuth{
		username: fromEmail,
		password: password,
		host:     host,
	}
	if err := client.Auth(auth); err != nil {
		return fmt.Errorf("SMTP 认证失败: %w", err)
	}
	if err := client.Mail(fromEmail); err != nil {
		return err
	}
	if err := client.Rcpt(toEmail); err != nil {
		return err
	}
	wc, err := client.Data()
	if err != nil {
		return err
	}
	if _, err := wc.Write(rawMIME); err != nil {
		_ = wc.Close()
		return err
	}
	if err := wc.Close(); err != nil {
		return err
	}
	_ = client.Quit()
	return nil
}

func generateMessageID(fromEmail string) string {
	var b [10]byte
	_, _ = rand.Read(b[:])
	domain := "mailbox-hub.local"
	if at := strings.LastIndexByte(fromEmail, '@'); at >= 0 && at+1 < len(fromEmail) {
		domain = fromEmail[at+1:]
	}
	return fmt.Sprintf("<%d.%s@%s>", time.Now().UnixNano(), hex.EncodeToString(b[:]), domain)
}

type smtpAttachment struct {
	filename    string
	contentType string
	raw         []byte
	localPath   string
}

func writeWrappedBase64(buf *bytes.Buffer, src []byte) {
	encoded := base64.StdEncoding.EncodeToString(src)
	for i := 0; i < len(encoded); i += 76 {
		end := i + 76
		if end > len(encoded) {
			end = len(encoded)
		}
		buf.WriteString(encoded[i:end])
		buf.WriteString("\r\n")
	}
}

func cleanMIMEHeaderValue(v string) string {
	v = strings.ReplaceAll(v, "\r", "")
	v = strings.ReplaceAll(v, "\n", "")
	return strings.TrimSpace(v)
}

// sanitizeAttachmentContentType 清洗并校验附件 MIME 类型，防止 \r\n 头注入或恶意参数污染，非法值一律兜底 application/octet-stream
func sanitizeAttachmentContentType(raw string) string {
	if strings.ContainsAny(raw, "\r\n") {
		// 检测到 CR/LF 头注入特征时先彻底剔除换行再校验；仅保留规范 mediaType，防止携带伪造头字段
		cleaned := cleanMIMEHeaderValue(raw)
		if mediaType, _, err := mime.ParseMediaType(cleaned); err == nil && strings.Contains(mediaType, "/") {
			// 若原始串在换行后附带了额外头部文本（例如 "text/plain\r\nBcc: a@b.com"），拒绝直接放行
			firstLine := raw
			if idx := strings.IndexAny(firstLine, "\r\n"); idx >= 0 {
				rest := strings.TrimSpace(raw[idx:])
				if rest != "" {
					return "application/octet-stream"
				}
			}
			return mediaType
		}
		return "application/octet-stream"
	}
	cleaned := cleanMIMEHeaderValue(raw)
	if cleaned == "" {
		return "application/octet-stream"
	}
	mediaType, _, err := mime.ParseMediaType(cleaned)
	if err != nil || !strings.Contains(mediaType, "/") {
		return "application/octet-stream"
	}
	return mediaType
}

func buildOutgoingMIME(
	fromName, fromEmail, toEmail, subject, textBody, msgID, inReplyTo, references string,
	sentAt time.Time,
	atts []smtpAttachment,
) ([]byte, error) {
	var buf bytes.Buffer

	fromEmail = cleanMIMEHeaderValue(fromEmail)
	toEmail = cleanMIMEHeaderValue(toEmail)
	msgID = cleanMIMEHeaderValue(msgID)
	inReplyTo = cleanMIMEHeaderValue(inReplyTo)
	references = cleanMIMEHeaderValue(references)

	fromHeader := fromEmail
	if cleanName := cleanMIMEHeaderValue(fromName); cleanName != "" {
		fromHeader = fmt.Sprintf("%s <%s>", mime.BEncoding.Encode("utf-8", cleanName), fromEmail)
	}

	fmt.Fprintf(&buf, "From: %s\r\n", fromHeader)
	fmt.Fprintf(&buf, "To: %s\r\n", toEmail)
	fmt.Fprintf(&buf, "Subject: %s\r\n", mime.BEncoding.Encode("utf-8", cleanMIMEHeaderValue(subject)))
	fmt.Fprintf(&buf, "Date: %s\r\n", sentAt.Format(time.RFC1123Z))
	fmt.Fprintf(&buf, "Message-ID: %s\r\n", msgID)
	if inReplyTo != "" {
		fmt.Fprintf(&buf, "In-Reply-To: %s\r\n", inReplyTo)
	}
	if references != "" {
		fmt.Fprintf(&buf, "References: %s\r\n", references)
	}
	buf.WriteString("MIME-Version: 1.0\r\n")

	if len(atts) == 0 {
		buf.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
		buf.WriteString("Content-Transfer-Encoding: base64\r\n\r\n")
		writeWrappedBase64(&buf, []byte(strings.ReplaceAll(textBody, "\r\n", "\n")))
		return buf.Bytes(), nil
	}

	mw := multipart.NewWriter(&buf)
	fmt.Fprintf(&buf, "Content-Type: multipart/mixed; boundary=%q\r\n\r\n", mw.Boundary())

	// 1. 纯文本正文分片
	textHeader := make(textproto.MIMEHeader)
	textHeader.Set("Content-Type", "text/plain; charset=UTF-8")
	textHeader.Set("Content-Transfer-Encoding", "base64")
	pw, err := mw.CreatePart(textHeader)
	if err != nil {
		return nil, err
	}
	var textB64 bytes.Buffer
	writeWrappedBase64(&textB64, []byte(strings.ReplaceAll(textBody, "\r\n", "\n")))
	if _, err := pw.Write(textB64.Bytes()); err != nil {
		return nil, err
	}

	// 2. 附件分片
	for _, att := range atts {
		safeFilename := cleanMIMEHeaderValue(att.filename)
		if safeFilename == "" {
			safeFilename = "attachment.bin"
		}
		safeContentType := sanitizeAttachmentContentType(att.contentType)
		encodedName := mime.BEncoding.Encode("utf-8", safeFilename)
		attHeader := make(textproto.MIMEHeader)
		attHeader.Set("Content-Type", fmt.Sprintf("%s; name=%q", safeContentType, encodedName))
		attHeader.Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", encodedName))
		attHeader.Set("Content-Transfer-Encoding", "base64")
		apw, cErr := mw.CreatePart(attHeader)
		if cErr != nil {
			return nil, cErr
		}
		var attB64 bytes.Buffer
		writeWrappedBase64(&attB64, att.raw)
		if _, wErr := apw.Write(attB64.Bytes()); wErr != nil {
			return nil, wErr
		}
	}

	if err := mw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
