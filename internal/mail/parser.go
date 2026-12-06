package mail

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"html"
	"io"
	"mime"
	"mime/quotedprintable"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-message"
	"github.com/emersion/go-message/charset"
	gomail "github.com/emersion/go-message/mail"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/unicode"

	"mailbox-hub/internal/otp"
	"mailbox-hub/internal/store"
)

func init() {
	// 补充国内邮件服务端常见的非标准字符集名称映射
	charset.RegisterEncoding("gb2312", simplifiedchinese.GB18030)
	charset.RegisterEncoding("gbk", simplifiedchinese.GB18030)
	charset.RegisterEncoding("cp936", simplifiedchinese.GB18030)
	charset.RegisterEncoding("utf8", unicode.UTF8)
}

// NewWordDecoder 返回支持 GBK/GB18030/UTF-8 等全字符集的 RFC 2047 邮件头解码器
func NewWordDecoder() *mime.WordDecoder {
	return &mime.WordDecoder{
		CharsetReader: charset.Reader,
	}
}

// ParsedMessage 封装解析完成的单封邮件字段
type ParsedMessage struct {
	MessageID      string
	Subject        string
	FromName       string
	FromAddress    string
	ToAddress      string
	ReceivedAt     time.Time
	Snippet        string
	TextBody       string
	HTMLBody       string
	OTPCode        string
	VerifyURL      string
	HasAttachments bool
	Attachments    []store.Attachment
}

var (
	reStripScript     = regexp.MustCompile(`(?is)<script[^>]*>.*?</script>`)
	reStripUnsafeTags = regexp.MustCompile(`(?is)(?:<base\b[^>]*>|</?form\b[^>]*>|<iframe\b[^>]*>.*?</iframe>|<iframe\b[^>]*>|<object\b[^>]*>.*?</object>|<object\b[^>]*>|<embed\b[^>]*>)`)
	reMetaRefresh     = regexp.MustCompile(`(?is)<meta[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>`)
	reEventAttrs      = regexp.MustCompile(`(?i)[\s/]on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)`)
	reUnsafeHref      = regexp.MustCompile(`(?i)(\b(?:href|src|action|formaction)\s*=\s*["']?)\s*(?:javascript|vbscript|data:text/html)[^"'>\s]*`)
	reRemoteLinkCSS   = regexp.MustCompile(`(?is)<link\b[^>]*\bhref\s*=\s*["']?\s*(?:https?:)?//[^>]*>`)
	reRemoteImgSrc    = regexp.MustCompile(`(?i)(\b(?:src|srcset|poster)\s*=\s*["'])\s*(?:https?:)?//[^"']+(["'])`)
	reRemoteImgBare   = regexp.MustCompile(`(?i)(\b(?:src|poster)\s*=\s*)(?:https?:)?//[^\s>]+`)
	reRemoteCSSURL    = regexp.MustCompile(`(?is)(?:url|(?:-webkit-)?image-set)\s*\(\s*["']?\s*(?:https?:)?//[^)]*\)`)
)

const blankPixelDataURI = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"

// ParseRawMessage 解析完整 RFC822 邮件字节流并将附件写入本地缓存目录
func ParseRawMessage(raw []byte, attachmentsDir string, accountID int64, uid uint32, fallbackDate time.Time) (*ParsedMessage, error) {
	mr, err := gomail.CreateReader(bytes.NewReader(raw))
	if err != nil && (!message.IsUnknownCharset(err) || mr == nil) {
		return nil, fmt.Errorf("解析邮件头失败: %w", err)
	}

	out := &ParsedMessage{
		ReceivedAt: fallbackDate,
	}

	if msgID, err := mr.Header.MessageID(); err == nil {
		out.MessageID = msgID
	}
	if subj, err := mr.Header.Subject(); err == nil {
		out.Subject = decodeIfRFC2047(subj)
	} else {
		out.Subject = decodeFallbackHeader(mr.Header.Get("Subject"))
	}
	if dt, err := mr.Header.Date(); err == nil && !dt.IsZero() {
		out.ReceivedAt = dt
	}
	if fromList, err := mr.Header.AddressList("From"); err == nil && len(fromList) > 0 {
		out.FromName = decodeIfRFC2047(fromList[0].Name)
		out.FromAddress = strings.TrimSpace(fromList[0].Address)
	} else {
		out.FromAddress = decodeFallbackHeader(mr.Header.Get("From"))
	}
	if toList, err := mr.Header.AddressList("To"); err == nil && len(toList) > 0 {
		addrs := make([]string, 0, len(toList))
		for _, addr := range toList {
			if addr.Address != "" {
				addrs = append(addrs, strings.TrimSpace(addr.Address))
			}
		}
		out.ToAddress = strings.Join(addrs, ", ")
	}
	if out.ToAddress == "" {
		out.ToAddress = extractFallbackRecipient(mr.Header)
	}

	var plainParts []string
	var htmlParts []string
	attIdx := 0

	for {
		p, partErr := mr.NextPart()
		if partErr == io.EOF {
			break
		}
		if partErr != nil {
			if message.IsUnknownCharset(partErr) && p != nil {
				// 继续读取
			} else {
				break
			}
		}

		switch h := p.Header.(type) {
		case *gomail.InlineHeader:
			ct, _, _ := h.ContentType()
			ct = strings.ToLower(ct)
			cid := strings.Trim(h.Get("Content-ID"), "<> \t\r\n")

			bodyBytes, readErr := io.ReadAll(io.LimitReader(p.Body, 15*1024*1024))
			if readErr != nil {
				continue
			}

			if strings.HasPrefix(ct, "text/plain") && cid == "" {
				plainParts = append(plainParts, ensureUTF8(bodyBytes))
			} else if strings.HasPrefix(ct, "text/html") && cid == "" {
				htmlParts = append(htmlParts, ensureUTF8(bodyBytes))
			} else if cid != "" || strings.HasPrefix(ct, "image/") {
				attIdx++
				filename := guessInlineFilename(h, ct, attIdx)
				localPath := saveAttachmentFile(attachmentsDir, accountID, uid, attIdx, filename, bodyBytes)
				out.Attachments = append(out.Attachments, store.Attachment{
					Filename:    filename,
					ContentType: ct,
					ContentID:   cid,
					IsInline:    true,
					Size:        int64(len(bodyBytes)),
					LocalPath:   localPath,
				})
			}

		case *gomail.AttachmentHeader:
			attIdx++
			ct, _, _ := h.ContentType()
			if ct == "" {
				ct = "application/octet-stream"
			}
			filename, fnErr := h.Filename()
			if fnErr != nil || strings.TrimSpace(filename) == "" {
				filename = fmt.Sprintf("attachment_%d.bin", attIdx)
			}
			cid := strings.Trim(h.Get("Content-ID"), "<> \t\r\n")

			bodyBytes, readErr := io.ReadAll(io.LimitReader(p.Body, 25*1024*1024))
			if readErr != nil {
				continue
			}
			localPath := saveAttachmentFile(attachmentsDir, accountID, uid, attIdx, filename, bodyBytes)
			out.HasAttachments = true
			out.Attachments = append(out.Attachments, store.Attachment{
				Filename:    sanitizeFilename(filename),
				ContentType: strings.ToLower(ct),
				ContentID:   cid,
				IsInline:    false,
				Size:        int64(len(bodyBytes)),
				LocalPath:   localPath,
			})
		}
	}

	out.TextBody = strings.TrimSpace(strings.Join(plainParts, "\n\n"))
	out.HTMLBody = strings.TrimSpace(strings.Join(htmlParts, "\n"))

	if out.TextBody == "" && out.HTMLBody != "" {
		out.TextBody = htmlToPlainSnippet(out.HTMLBody, 0)
	}
	out.Snippet = buildSnippet(out.TextBody, out.HTMLBody)
	out.OTPCode = otp.ExtractWithHints(out.Subject, out.TextBody, out.HTMLBody, out.ToAddress)
	out.VerifyURL = otp.ExtractVerifyURL(out.Subject, out.TextBody, out.HTMLBody)

	if !out.HasAttachments {
		for _, a := range out.Attachments {
			if !a.IsInline {
				out.HasAttachments = true
				break
			}
		}
	}
	return out, nil
}

// TextPartSpec 描述大邮件中需要单独拉取的文本分片路径与编码
type TextPartSpec struct {
	Path     []int
	PartKey  string
	Media    string
	Charset  string
	Encoding string
}

// InspectBodyStructure 遍历大邮件的 IMAP BodyStructure，分离文本分片与延迟下载的大附件元数据
func InspectBodyStructure(bs imap.BodyStructure) ([]TextPartSpec, []store.Attachment) {
	if bs == nil {
		return nil, nil
	}
	var textSpecs []TextPartSpec
	var atts []store.Attachment

	bs.Walk(func(path []int, part imap.BodyStructure) bool {
		sp, ok := part.(*imap.BodyStructureSinglePart)
		if !ok {
			return true
		}
		media := strings.ToLower(sp.MediaType())
		partKey := formatPartPath(path)
		cid := strings.Trim(sp.ID, "<> ")
		filename := sp.Filename()
		disp := sp.Disposition()
		isAttachment := (disp != nil && strings.EqualFold(disp.Value, "attachment")) || filename != ""

		if (media == "text/plain" || media == "text/html") && !isAttachment && cid == "" {
			cs := ""
			if sp.Params != nil {
				for k, v := range sp.Params {
					if strings.EqualFold(k, "charset") {
						cs = v
						break
					}
				}
			}
			textSpecs = append(textSpecs, TextPartSpec{
				Path:     append([]int{}, path...),
				PartKey:  partKey,
				Media:    media,
				Charset:  cs,
				Encoding: sp.Encoding,
			})
			return true
		}

		if isAttachment || cid != "" {
			if filename == "" {
				filename = fmt.Sprintf("part_%s.bin", strings.ReplaceAll(partKey, ".", "_"))
			}
			atts = append(atts, store.Attachment{
				PartID:      partKey,
				Encoding:    strings.ToLower(sp.Encoding),
				Filename:    sanitizeFilename(filename),
				ContentType: media,
				ContentID:   cid,
				IsInline:    cid != "" && !isAttachment,
				Size:        int64(sp.Size),
			})
		}
		return true
	})

	return textSpecs, atts
}

// DecodePartBytes 解码单独通过 BODY.PEEK[part] 拉取的原始分片字节（传输层编码 + 字符集）
func DecodePartBytes(raw []byte, transferEncoding, charsetName string) ([]byte, error) {
	var r io.Reader = bytes.NewReader(raw)
	switch strings.ToLower(strings.TrimSpace(transferEncoding)) {
	case "base64":
		r = base64.NewDecoder(base64.StdEncoding, trimWhitespaceReader(raw))
	case "quoted-printable":
		r = quotedprintable.NewReader(r)
	}
	decoded, err := io.ReadAll(r)
	if err != nil && len(decoded) == 0 {
		return nil, err
	}
	if charsetName != "" && !strings.EqualFold(charsetName, "utf-8") && !strings.EqualFold(charsetName, "us-ascii") {
		if cr, csErr := charset.Reader(charsetName, bytes.NewReader(decoded)); csErr == nil {
			if utf8Bytes, uErr := io.ReadAll(cr); uErr == nil {
				return utf8Bytes, nil
			}
		}
	}
	return decoded, nil
}

// ParsePartPath 将数据库存储的 "1.2" 解析回 []int{1, 2}
func ParsePartPath(partID string) ([]int, error) {
	if strings.TrimSpace(partID) == "" {
		return nil, nil
	}
	segs := strings.Split(partID, ".")
	out := make([]int, 0, len(segs))
	for _, s := range segs {
		n, err := strconv.Atoi(strings.TrimSpace(s))
		if err != nil || n <= 0 {
			return nil, fmt.Errorf("无效的分片路径 %q", partID)
		}
		out = append(out, n)
	}
	return out, nil
}

// BuildSafeHTML 为沙箱 iframe 清洗邮件 HTML、重写 cid 内联图片地址并注入基础可读排版样式（默认浅色并加载外链图片）
func BuildSafeHTML(detail *store.MessageDetail) string {
	return BuildSafeHTMLWithOptions(detail, false, true)
}

// BuildSafeHTMLWithTheme 根据日间/夜间主题生成安全隔离的邮件 HTML 文档（默认允许外链图片，可通过 BuildSafeHTMLWithOptions 按需屏蔽）
func BuildSafeHTMLWithTheme(detail *store.MessageDetail, darkMode bool) string {
	return BuildSafeHTMLWithOptions(detail, darkMode, true)
}

// BuildSafeHTMLWithOptions 根据日夜主题与远程图片放行标志生成隔离渲染文档
func BuildSafeHTMLWithOptions(detail *store.MessageDetail, darkMode bool, allowRemoteImages bool) string {
	rawHTML := detail.HTMLBody
	isPlainOnly := strings.TrimSpace(rawHTML) == ""
	if isPlainOnly {
		escaped := html.EscapeString(detail.TextBody)
		rawHTML = `<pre style="white-space:pre-wrap;word-break:break-word;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',sans-serif;font-size:14px;line-height:1.65;margin:0;">` + escaped + `</pre>`
	} else {
		rawHTML = reStripScript.ReplaceAllString(rawHTML, "")
		rawHTML = reStripUnsafeTags.ReplaceAllString(rawHTML, "")
		rawHTML = reMetaRefresh.ReplaceAllString(rawHTML, "")
		rawHTML = reEventAttrs.ReplaceAllString(rawHTML, " ")
		rawHTML = reUnsafeHref.ReplaceAllString(rawHTML, "${1}#")
		rawHTML = store.RewriteCIDReferences(detail.ID, rawHTML, detail.Attachments)

		if !allowRemoteImages {
			rawHTML = reRemoteLinkCSS.ReplaceAllString(rawHTML, "")
			rawHTML = reRemoteCSSURL.ReplaceAllString(rawHTML, "none")
			rawHTML = reRemoteImgSrc.ReplaceAllString(rawHTML, "${1}"+blankPixelDataURI+"${2}")
			rawHTML = reRemoteImgBare.ReplaceAllString(rawHTML, `${1}"`+blankPixelDataURI+`"`)
		}
	}

	if darkMode && isPlainOnly {
		return `<!DOCTYPE html>
<html style="color-scheme: dark;">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
  html, body {
    margin: 0;
    padding: 16px 20px;
    background: #0f172a;
    color: #e2e8f0;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.65;
    word-wrap: break-word;
    overflow-x: auto;
  }
  a { color: #60a5fa; }
  pre, code { white-space: pre-wrap; word-break: break-word; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(71, 85, 105, 0.65); border-radius: 9999px; }
</style>
</head>
<body>` + rawHTML + `</body>
</html>`
	}

	if darkMode {
		return `<!DOCTYPE html>
<html style="color-scheme: dark;">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    background: #0f172a;
    overflow-x: auto;
  }
  .mh-mail-canvas {
    min-height: 100vh;
    box-sizing: border-box;
    padding: 16px 20px;
    background: #edf2fb;
    color: #0f172a;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    word-wrap: break-word;
    filter: invert(0.93) hue-rotate(180deg);
  }
  .mh-mail-canvas img,
  .mh-mail-canvas video,
  .mh-mail-canvas picture,
  .mh-mail-canvas canvas {
    max-width: 100%;
    height: auto;
    filter: invert(1) hue-rotate(180deg);
  }
  .mh-mail-canvas a { color: #1d4ed8; }
  .mh-mail-canvas pre, .mh-mail-canvas code { white-space: pre-wrap; word-break: break-word; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(71, 85, 105, 0.65); border-radius: 9999px; }
</style>
</head>
<body><div class="mh-mail-canvas">` + rawHTML + `</div></body>
</html>`
	}

	wrapper := `<!DOCTYPE html>
<html style="color-scheme: light;">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
  html, body {
    margin: 0;
    padding: 16px 20px;
    background: #ffffff;
    color: #1e293b;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    word-wrap: break-word;
    overflow-x: auto;
  }
  img { max-width: 100%; height: auto; }
  a { color: #2563eb; }
  pre, code { white-space: pre-wrap; word-break: break-word; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.45); border-radius: 9999px; }
</style>
</head>
<body>` + rawHTML + `</body>
</html>`
	return wrapper
}

func formatPartPath(path []int) string {
	if len(path) == 0 {
		return "1"
	}
	parts := make([]string, len(path))
	for i, p := range path {
		parts[i] = strconv.Itoa(p)
	}
	return strings.Join(parts, ".")
}

func trimWhitespaceReader(raw []byte) io.Reader {
	cleaned := make([]byte, 0, len(raw))
	for _, b := range raw {
		if b != '\r' && b != '\n' && b != ' ' && b != '\t' {
			cleaned = append(cleaned, b)
		}
	}
	return bytes.NewReader(cleaned)
}

func decodeFallbackHeader(v string) string {
	if v == "" {
		return ""
	}
	dec, err := NewWordDecoder().DecodeHeader(v)
	if err == nil {
		return strings.TrimSpace(dec)
	}
	return strings.TrimSpace(ensureUTF8([]byte(v)))
}

func decodeIfRFC2047(v string) string {
	s := strings.TrimSpace(v)
	if strings.Contains(s, "=?") && strings.Contains(s, "?=") {
		if dec, err := NewWordDecoder().DecodeHeader(s); err == nil && strings.TrimSpace(dec) != "" {
			return strings.TrimSpace(dec)
		}
	}
	return s
}

func ensureUTF8(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	decoded, err := simplifiedchinese.GB18030.NewDecoder().Bytes(b)
	if err == nil && utf8.Valid(decoded) {
		return string(decoded)
	}
	return strings.ToValidUTF8(string(b), "")
}

func buildSnippet(textBody, htmlBody string) string {
	return otp.CleanSnippet(textBody, htmlBody, 140)
}

func htmlToPlainSnippet(h string, maxRunes int) string {
	s := otp.HTMLToPlainText(h)
	if maxRunes > 0 {
		runes := []rune(s)
		if len(runes) > maxRunes {
			return string(runes[:maxRunes])
		}
	}
	return s
}

func guessInlineFilename(h *gomail.InlineHeader, ct string, idx int) string {
	_, params, _ := h.ContentType()
	if name := params["name"]; name != "" {
		return sanitizeFilename(name)
	}
	exts, _ := mime.ExtensionsByType(ct)
	ext := ".bin"
	if len(exts) > 0 {
		ext = exts[0]
	}
	return fmt.Sprintf("inline_%d%s", idx, ext)
}

func sanitizeFilename(name string) string {
	base := filepath.Base(strings.TrimSpace(name))
	replacer := strings.NewReplacer("/", "_", "\\", "_", "..", "_", "\x00", "")
	clean := replacer.Replace(base)
	if clean == "" || clean == "." {
		return "attachment.bin"
	}
	return clean
}

func saveAttachmentFile(dir string, accountID int64, uid uint32, idx int, filename string, data []byte) string {
	if dir == "" || len(data) == 0 {
		return ""
	}
	safeName := sanitizeFilename(filename)
	full := filepath.Join(dir, fmt.Sprintf("%d_%d_%d_%s", accountID, uid, idx, safeName))
	if err := os.WriteFile(full, data, 0o600); err != nil {
		return ""
	}
	return full
}

var reFallbackHeaderEmail = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)

// extractFallbackRecipient 在标准 To 头缺失或含非标字符解析失败时，按优先级回退提取实际收件子地址（兼容 Catch-All / 密送转发头）
func extractFallbackRecipient(h gomail.Header) string {
	for _, key := range []string{"To", "X-Original-To", "Envelope-To", "X-Forwarded-To", "Delivered-To"} {
		if list, err := h.AddressList(key); err == nil && len(list) > 0 {
			addrs := make([]string, 0, len(list))
			for _, addr := range list {
				if a := strings.TrimSpace(addr.Address); a != "" {
					addrs = append(addrs, a)
				}
			}
			if len(addrs) > 0 {
				return strings.Join(addrs, ", ")
			}
		}
		if raw := strings.TrimSpace(h.Get(key)); raw != "" {
			decoded := decodeFallbackHeader(raw)
			matches := reFallbackHeaderEmail.FindAllString(decoded, -1)
			if len(matches) > 0 {
				seen := make(map[string]struct{}, len(matches))
				uniq := make([]string, 0, len(matches))
				for _, m := range matches {
					lower := strings.ToLower(m)
					if _, exists := seen[lower]; !exists {
						seen[lower] = struct{}{}
						uniq = append(uniq, m)
					}
				}
				return strings.Join(uniq, ", ")
			}
		}
	}
	return ""
}
