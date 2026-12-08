package mail

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	netmail "net/mail"
	"net/textproto"
	"strings"
	"time"

	"mailbox-hub/internal/store"
)

// EMLAttachment 封装用于合成标准 .eml 原信文件的单个已加载附件数据
type EMLAttachment struct {
	Filename    string
	ContentType string
	ContentID   string
	IsInline    bool
	Data        []byte
}

func cleanHeaderVal(v string) string {
	v = strings.ReplaceAll(v, "\r", "")
	v = strings.ReplaceAll(v, "\n", "")
	return strings.TrimSpace(v)
}

func encodeQHeaderIfNeeded(v string) string {
	cleaned := cleanHeaderVal(v)
	if cleaned == "" {
		return ""
	}
	needsEncode := strings.Contains(cleaned, "=?")
	if !needsEncode {
		for i := 0; i < len(cleaned); i++ {
			b := cleaned[i]
			if b < 0x20 || b > 0x7e {
				needsEncode = true
				break
			}
		}
	}
	if needsEncode {
		return mime.QEncoding.Encode("utf-8", cleaned)
	}
	return cleaned
}

// SanitizeMIMEContentType 清洗并校验附件 MIME 类型，防止 CRLF 头注入，非法值安全兜底为 application/octet-stream
func SanitizeMIMEContentType(raw string) string {
	if strings.ContainsAny(raw, "\r\n") {
		cleaned := cleanHeaderVal(raw)
		if mediaType, _, err := mime.ParseMediaType(cleaned); err == nil && strings.Contains(mediaType, "/") {
			if idx := strings.IndexAny(raw, "\r\n"); idx >= 0 {
				if strings.TrimSpace(raw[idx:]) != "" {
					return "application/octet-stream"
				}
			}
			return mediaType
		}
		return "application/octet-stream"
	}
	cleaned := cleanHeaderVal(raw)
	if cleaned == "" {
		return "application/octet-stream"
	}
	mediaType, _, err := mime.ParseMediaType(cleaned)
	if err != nil || !strings.Contains(mediaType, "/") {
		return "application/octet-stream"
	}
	return mediaType
}

func normalizeAddressDelimiters(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	inQuotes := false
	escaped := false
	for _, r := range raw {
		if escaped {
			b.WriteRune(r)
			escaped = false
			continue
		}
		if r == '\\' && inQuotes {
			b.WriteRune(r)
			escaped = true
			continue
		}
		if r == '"' {
			inQuotes = !inQuotes
			b.WriteRune(r)
			continue
		}
		if !inQuotes && (r == ';' || r == '；' || r == '，') {
			b.WriteByte(',')
			continue
		}
		b.WriteRune(r)
	}

	// 剥离引号外的空白空段（兼容末尾分号/连续逗号如 "a@b.com; c@d.com;"）
	s := b.String()
	var parts []string
	start := 0
	inQuotes = false
	escaped = false
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if escaped {
			escaped = false
			continue
		}
		if ch == '\\' && inQuotes {
			escaped = true
			continue
		}
		if ch == '"' {
			inQuotes = !inQuotes
			continue
		}
		if ch == ',' && !inQuotes {
			if seg := strings.TrimSpace(s[start:i]); seg != "" {
				parts = append(parts, seg)
			}
			start = i + 1
		}
	}
	if tail := strings.TrimSpace(s[start:]); tail != "" {
		parts = append(parts, tail)
	}
	return strings.Join(parts, ", ")
}

func isValidBareEmail(addr string) bool {
	a := strings.TrimSpace(addr)
	if a == "" || strings.ContainsAny(a, " \t\r\n<>\"',;") {
		return false
	}
	at := strings.IndexByte(a, '@')
	if at <= 0 || at >= len(a)-1 {
		return false
	}
	if strings.IndexByte(a[at+1:], '@') >= 0 {
		return false
	}
	return true
}

// ParseRecipientAddresses 解析并校验逗号/分号分隔的收件人列表（兼容裸邮箱与 "Name <email>"）
func ParseRecipientAddresses(raw string) ([]*netmail.Address, error) {
	if strings.ContainsAny(raw, "\r\n") {
		return nil, errors.New("收件人地址包含非法换行符")
	}
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	normalized := normalizeAddressDelimiters(raw)
	if normalized == "" {
		return nil, nil
	}
	list, err := netmail.ParseAddressList(normalized)
	if err != nil || len(list) == 0 {
		return nil, fmt.Errorf("无效的邮箱地址列表: %w", err)
	}
	out := make([]*netmail.Address, 0, len(list))
	for _, item := range list {
		email := cleanHeaderVal(item.Address)
		if !isValidBareEmail(email) {
			return nil, fmt.Errorf("无效的邮箱地址 %q", item.Address)
		}
		out = append(out, &netmail.Address{
			Name:    cleanHeaderVal(item.Name),
			Address: email,
		})
	}
	return out, nil
}

// FormatAddressHeader 将收件人列表格式化为符合 RFC 5322 / RFC 2047 Q 编码的 MIME 头字符串
func FormatAddressHeader(list []*netmail.Address) string {
	if len(list) == 0 {
		return ""
	}
	parts := make([]string, 0, len(list))
	for _, a := range list {
		if a == nil {
			continue
		}
		email := cleanHeaderVal(a.Address)
		if email == "" {
			continue
		}
		name := cleanHeaderVal(a.Name)
		if name == "" {
			parts = append(parts, email)
		} else {
			parts = append(parts, (&netmail.Address{Name: name, Address: email}).String())
		}
	}
	return strings.Join(parts, ", ")
}

// ExtractPlainEmails 提取地址列表中的纯邮箱地址并以 ", " 拼接（供数据库存储展示）
func ExtractPlainEmails(list []*netmail.Address) string {
	if len(list) == 0 {
		return ""
	}
	parts := make([]string, 0, len(list))
	for _, a := range list {
		if a != nil && strings.TrimSpace(a.Address) != "" {
			parts = append(parts, strings.TrimSpace(a.Address))
		}
	}
	return strings.Join(parts, ", ")
}

func formatSingleEMLAddress(name, address, fallback string) string {
	addr := cleanHeaderVal(address)
	if !isValidBareEmail(addr) {
		if m := reFallbackHeaderEmail.FindString(addr); m != "" {
			addr = m
		} else if isValidBareEmail(cleanHeaderVal(fallback)) {
			addr = cleanHeaderVal(fallback)
		} else {
			addr = "unknown@localhost"
		}
	}
	cleanName := cleanHeaderVal(name)
	if cleanName == "" {
		return addr
	}
	return (&netmail.Address{Name: cleanName, Address: addr}).String()
}

func formatEMLAddressListField(raw, fallback string) string {
	cleaned := cleanHeaderVal(raw)
	if cleaned == "" {
		fb := cleanHeaderVal(fallback)
		if isValidBareEmail(fb) {
			return fb
		}
		return ""
	}
	if list, err := ParseRecipientAddresses(cleaned); err == nil && len(list) > 0 {
		return FormatAddressHeader(list)
	}
	matches := reFallbackHeaderEmail.FindAllString(cleaned, -1)
	if len(matches) > 0 {
		return strings.Join(matches, ", ")
	}
	return encodeQHeaderIfNeeded(cleaned)
}

func restoreCIDReferences(messageID int64, htmlBody string, metaAtts []store.Attachment) string {
	if messageID <= 0 || strings.TrimSpace(htmlBody) == "" || len(metaAtts) == 0 {
		return htmlBody
	}
	out := htmlBody
	for _, att := range metaAtts {
		cid := strings.Trim(cleanHeaderVal(att.ContentID), "<> ")
		if att.ID <= 0 || cid == "" {
			continue
		}
		localURL := fmt.Sprintf("/api/messages/%d/attachments/%d?inline=1", messageID, att.ID)
		out = strings.ReplaceAll(out, localURL, "cid:"+cid)
	}
	return out
}

func writeWrappedBase64Lines(buf *bytes.Buffer, src []byte) {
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

func encodeQuotedPrintableUTF8(s string) ([]byte, error) {
	normalized := strings.ReplaceAll(s, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	normalized = strings.ReplaceAll(normalized, "\n", "\r\n")

	var buf bytes.Buffer
	qpw := quotedprintable.NewWriter(&buf)
	if _, err := qpw.Write([]byte(normalized)); err != nil {
		_ = qpw.Close()
		return nil, err
	}
	if err := qpw.Close(); err != nil {
		return nil, err
	}
	if buf.Len() > 0 && !bytes.HasSuffix(buf.Bytes(), []byte("\r\n")) {
		buf.WriteString("\r\n")
	}
	return buf.Bytes(), nil
}

func writeAlternativeParts(altWriter *multipart.Writer, textBody, htmlBody string) error {
	textQP, err := encodeQuotedPrintableUTF8(textBody)
	if err != nil {
		return err
	}
	th := make(textproto.MIMEHeader)
	th.Set("Content-Type", "text/plain; charset=UTF-8")
	th.Set("Content-Transfer-Encoding", "quoted-printable")
	tpw, err := altWriter.CreatePart(th)
	if err != nil {
		return err
	}
	if _, err := tpw.Write(textQP); err != nil {
		return err
	}

	htmlQP, err := encodeQuotedPrintableUTF8(htmlBody)
	if err != nil {
		return err
	}
	hh := make(textproto.MIMEHeader)
	hh.Set("Content-Type", "text/html; charset=UTF-8")
	hh.Set("Content-Transfer-Encoding", "quoted-printable")
	hpw, err := altWriter.CreatePart(hh)
	if err != nil {
		return err
	}
	if _, err := hpw.Write(htmlQP); err != nil {
		return err
	}
	return nil
}

// BuildEML 将数据库中的邮件详情与可用附件合成为标准合规的 RFC 5322 / MIME .eml 字节流
func BuildEML(detail *store.MessageDetail, attachments []EMLAttachment) ([]byte, error) {
	if detail == nil {
		return nil, errors.New("空的邮件详情")
	}

	var buf bytes.Buffer

	fromVal := formatSingleEMLAddress(detail.FromName, detail.FromAddress, detail.AccountEmail)
	toVal := formatEMLAddressListField(detail.ToAddress, detail.AccountEmail)
	if toVal == "" {
		toVal = "undisclosed-recipients:;"
	}
	ccVal := formatEMLAddressListField(detail.CcAddress, "")
	replyToVal := formatEMLAddressListField(detail.ReplyTo, "")
	inReplyToVal := NormalizeMessageIDHeader(detail.InReplyTo)
	referencesVal := NormalizeMessageIDHeader(detail.References)
	subjVal := encodeQHeaderIfNeeded(detail.Subject)

	recvAt := detail.ReceivedAt
	if recvAt.IsZero() {
		recvAt = time.Now().UTC()
	}

	msgID := strings.Trim(cleanHeaderVal(detail.MessageID), "<> ")
	if msgID == "" || strings.ContainsAny(msgID, " \t") {
		msgID = fmt.Sprintf("maillite-msg-%d@localhost", detail.ID)
	}

	fmt.Fprintf(&buf, "From: %s\r\n", fromVal)
	if replyToVal != "" {
		fmt.Fprintf(&buf, "Reply-To: %s\r\n", replyToVal)
	}
	fmt.Fprintf(&buf, "To: %s\r\n", toVal)
	if ccVal != "" {
		fmt.Fprintf(&buf, "Cc: %s\r\n", ccVal)
	}
	fmt.Fprintf(&buf, "Subject: %s\r\n", subjVal)
	fmt.Fprintf(&buf, "Date: %s\r\n", recvAt.Format(time.RFC1123Z))
	fmt.Fprintf(&buf, "Message-ID: <%s>\r\n", msgID)
	if inReplyToVal != "" {
		writeFoldedMsgIDHeader(&buf, "In-Reply-To", inReplyToVal)
	}
	if referencesVal != "" {
		writeFoldedMsgIDHeader(&buf, "References", referencesVal)
	}
	buf.WriteString("MIME-Version: 1.0\r\n")

	htmlBody := restoreCIDReferences(detail.ID, detail.HTMLBody, detail.Attachments)
	textBody := detail.TextBody
	hasText := strings.TrimSpace(textBody) != ""
	hasHTML := strings.TrimSpace(htmlBody) != ""

	if len(attachments) == 0 {
		if hasText && hasHTML {
			altW := multipart.NewWriter(&buf)
			fmt.Fprintf(&buf, "Content-Type: multipart/alternative; boundary=%q\r\n\r\n", altW.Boundary())
			if err := writeAlternativeParts(altW, textBody, htmlBody); err != nil {
				return nil, err
			}
			if err := altW.Close(); err != nil {
				return nil, err
			}
			return buf.Bytes(), nil
		}
		if hasHTML {
			qpBytes, err := encodeQuotedPrintableUTF8(htmlBody)
			if err != nil {
				return nil, err
			}
			buf.WriteString("Content-Type: text/html; charset=UTF-8\r\n")
			buf.WriteString("Content-Transfer-Encoding: quoted-printable\r\n\r\n")
			buf.Write(qpBytes)
			return buf.Bytes(), nil
		}
		qpBytes, err := encodeQuotedPrintableUTF8(textBody)
		if err != nil {
			return nil, err
		}
		buf.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
		buf.WriteString("Content-Transfer-Encoding: quoted-printable\r\n\r\n")
		buf.Write(qpBytes)
		return buf.Bytes(), nil
	}

	mixedW := multipart.NewWriter(&buf)
	fmt.Fprintf(&buf, "Content-Type: multipart/mixed; boundary=%q\r\n\r\n", mixedW.Boundary())

	if hasText && hasHTML {
		var altSubBuf bytes.Buffer
		altW := multipart.NewWriter(&altSubBuf)
		altHdr := make(textproto.MIMEHeader)
		altHdr.Set("Content-Type", fmt.Sprintf("multipart/alternative; boundary=%q", altW.Boundary()))
		altPart, err := mixedW.CreatePart(altHdr)
		if err != nil {
			return nil, err
		}
		if err := writeAlternativeParts(altW, textBody, htmlBody); err != nil {
			return nil, err
		}
		if err := altW.Close(); err != nil {
			return nil, err
		}
		if _, err := altPart.Write(altSubBuf.Bytes()); err != nil {
			return nil, err
		}
	} else if hasHTML {
		qpBytes, err := encodeQuotedPrintableUTF8(htmlBody)
		if err != nil {
			return nil, err
		}
		hh := make(textproto.MIMEHeader)
		hh.Set("Content-Type", "text/html; charset=UTF-8")
		hh.Set("Content-Transfer-Encoding", "quoted-printable")
		hpw, err := mixedW.CreatePart(hh)
		if err != nil {
			return nil, err
		}
		if _, err := hpw.Write(qpBytes); err != nil {
			return nil, err
		}
	} else {
		qpBytes, err := encodeQuotedPrintableUTF8(textBody)
		if err != nil {
			return nil, err
		}
		th := make(textproto.MIMEHeader)
		th.Set("Content-Type", "text/plain; charset=UTF-8")
		th.Set("Content-Transfer-Encoding", "quoted-printable")
		tpw, err := mixedW.CreatePart(th)
		if err != nil {
			return nil, err
		}
		if _, err := tpw.Write(qpBytes); err != nil {
			return nil, err
		}
	}

	for idx, att := range attachments {
		safeName := cleanHeaderVal(sanitizeFilename(att.Filename))
		if safeName == "" {
			safeName = fmt.Sprintf("attachment_%d.bin", idx+1)
		}
		safeCT := SanitizeMIMEContentType(att.ContentType)
		encodedName := encodeQHeaderIfNeeded(safeName)
		cleanCID := strings.Trim(cleanHeaderVal(att.ContentID), "<> ")

		disp := "attachment"
		if att.IsInline && cleanCID != "" {
			disp = "inline"
		}

		ah := make(textproto.MIMEHeader)
		ah.Set("Content-Type", fmt.Sprintf("%s; name=%q", safeCT, encodedName))
		ah.Set("Content-Disposition", fmt.Sprintf("%s; filename=%q", disp, encodedName))
		ah.Set("Content-Transfer-Encoding", "base64")
		if cleanCID != "" {
			ah.Set("Content-ID", fmt.Sprintf("<%s>", cleanCID))
		}

		apw, err := mixedW.CreatePart(ah)
		if err != nil {
			return nil, err
		}
		var b64Buf bytes.Buffer
		writeWrappedBase64Lines(&b64Buf, att.Data)
		if _, err := apw.Write(b64Buf.Bytes()); err != nil {
			return nil, err
		}
	}

	if err := mixedW.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
