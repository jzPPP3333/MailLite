package mail

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"html"
	"io"
	"mime"
	"mime/quotedprintable"
	netmail "net/mail"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	stdunicode "unicode"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-message"
	"github.com/emersion/go-message/charset"
	gomail "github.com/emersion/go-message/mail"
	"github.com/saintfish/chardet"
	xhtmlcharset "golang.org/x/net/html/charset"
	"golang.org/x/net/idna"
	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/japanese"
	"golang.org/x/text/encoding/korean"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"
	"golang.org/x/text/encoding/unicode"

	"mailbox-hub/internal/otp"
	"mailbox-hub/internal/store"
)

func init() {
	// 补充国内外各主流邮局（QQ/163/Yahoo/Yandex/港台日韩/西欧）常见的非标准字符集名称映射
	charset.RegisterEncoding("gb2312", simplifiedchinese.GB18030)
	charset.RegisterEncoding("gbk", simplifiedchinese.GB18030)
	charset.RegisterEncoding("cp936", simplifiedchinese.GB18030)
	charset.RegisterEncoding("ms936", simplifiedchinese.GB18030)
	charset.RegisterEncoding("gb18030", simplifiedchinese.GB18030)
	charset.RegisterEncoding("utf8", unicode.UTF8)
	charset.RegisterEncoding("big5", traditionalchinese.Big5)
	charset.RegisterEncoding("cp950", traditionalchinese.Big5)
	charset.RegisterEncoding("big5-hkscs", traditionalchinese.Big5)
	charset.RegisterEncoding("shift_jis", japanese.ShiftJIS)
	charset.RegisterEncoding("shift-jis", japanese.ShiftJIS)
	charset.RegisterEncoding("sjis", japanese.ShiftJIS)
	charset.RegisterEncoding("x-sjis", japanese.ShiftJIS)
	charset.RegisterEncoding("cp932", japanese.ShiftJIS)
	charset.RegisterEncoding("ms932", japanese.ShiftJIS)
	charset.RegisterEncoding("windows-31j", japanese.ShiftJIS)
	charset.RegisterEncoding("euc-jp", japanese.EUCJP)
	charset.RegisterEncoding("iso-2022-jp", japanese.ISO2022JP)
	charset.RegisterEncoding("euc-kr", korean.EUCKR)
	charset.RegisterEncoding("cp949", korean.EUCKR)
	charset.RegisterEncoding("ks_c_5601-1987", korean.EUCKR)
	charset.RegisterEncoding("windows-1251", charmap.Windows1251)
	charset.RegisterEncoding("cp1251", charmap.Windows1251)
	charset.RegisterEncoding("win-1251", charmap.Windows1251)
	charset.RegisterEncoding("koi8-r", charmap.KOI8R)
	charset.RegisterEncoding("koi8r", charmap.KOI8R)
	charset.RegisterEncoding("koi8-u", charmap.KOI8U)
	charset.RegisterEncoding("windows-1252", charmap.Windows1252)
	charset.RegisterEncoding("cp1252", charmap.Windows1252)
	charset.RegisterEncoding("iso8859-1", charmap.ISO8859_1)
	charset.RegisterEncoding("iso-8859-1", charmap.ISO8859_1)
	charset.RegisterEncoding("latin1", charmap.ISO8859_1)

	message.CharsetReader = tolerantCharsetReader
}

func cleanCharsetName(cs string) string {
	cleaned := strings.TrimSpace(cs)
	if idx := strings.IndexAny(cleaned, "; \t\r\n"); idx >= 0 {
		cleaned = cleaned[:idx]
	}
	return strings.ToLower(strings.Trim(cleaned, "\"'`"))
}

func tolerantCharsetReader(cs string, input io.Reader) (io.Reader, error) {
	norm := cleanCharsetName(cs)
	if norm == "" || norm == "utf-8" || norm == "utf8" || norm == "us-ascii" || norm == "ascii" {
		return input, nil
	}
	return charset.Reader(norm, input)
}

// NewWordDecoder 返回支持全字符集与非标参数清洗的 RFC 2047 邮件头解码器
func NewWordDecoder() *mime.WordDecoder {
	return &mime.WordDecoder{
		CharsetReader: tolerantCharsetReader,
	}
}

// ParsedMessage 封装解析完成的单封邮件字段
type ParsedMessage struct {
	MessageID      string
	Subject        string
	FromName       string
	FromAddress    string
	ToAddress      string
	CcAddress      string
	ReplyTo        string
	InReplyTo      string
	References     string
	ReceivedAt     time.Time
	Snippet        string
	TextBody       string
	HTMLBody       string
	OTPCode        string
	VerifyURL      string
	DeliveredTo    string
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
	reCSSImport       = regexp.MustCompile(`(?is)@import\s+(?:url\s*\([^)]*\)|["'][^"']*["'])[^;]*;`)
	reRemoteFontFace  = regexp.MustCompile(`(?is)@font-face\s*\{[^}]*(?:https?:)?//[^}]*\}`)
	reNestedDocShell  = regexp.MustCompile(`(?is)<!doctype\b[^>]*>|</?(?:html|head|body)\b[^>]*>|<title\b[^>]*>.*?</title>|<meta\b[^>]*>`)
	reImgTag          = regexp.MustCompile(`(?is)<img\b(?:[^>"']|"[^"]*"|'[^']*')*>`)
	reRemoteImgSrc    = regexp.MustCompile(`(?i)(\b(?:src|srcset|poster)\s*=\s*["'])\s*(?:https?:)?//[^"']+(["'])`)
	reRemoteImgBare   = regexp.MustCompile(`(?i)(\b(?:src|poster)\s*=\s*)(?:https?:)?//[^\s>]+`)
	reRemoteCSSURL    = regexp.MustCompile(`(?is)(?:url|(?:-webkit-)?image-set)\s*\(\s*["']?\s*(?:https?:)?//[^)]*\)`)
	reAttrBgColor     = regexp.MustCompile(`(?i)(\s+bgcolor\s*=\s*["']?)(#[0-9a-f]{3,8}|rgb\([^)]*\)|rgba\([^)]*\)|[a-z]+)(["']?)`)
	reFontTagAttr     = regexp.MustCompile(`(?is)<font\b[^>]*>`)
	reAttrFontColor   = regexp.MustCompile(`(?i)(\s+color\s*=\s*["']?)(#[0-9a-f]{3,8}|rgb\([^)]*\)|rgba\([^)]*\)|[a-z]+)(["']?)`)
	reStyleBlock      = regexp.MustCompile(`(?is)(<style\b[^>]*>)(.*?)(</style>)`)
	reInlineStyleAttr = regexp.MustCompile(`(?is)(\s+style\s*=\s*)(?:"([^"]*)"|'([^']*)')`)
	reCSSColorProp    = regexp.MustCompile(`(?i)(^|[;{\s])(background-color|background-image|background|color|border(?:-(?:top|right|bottom|left))?(?:-color)?)\s*:\s*([^;}"']+)`)
	reCSSColorToken   = regexp.MustCompile(`(?i)#[0-9a-f]{3,8}\b|rgba?\(\s*[^)]+\)|\b[a-z]{3,20}\b`)
)

const blankPixelDataURI = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"

// ParseMessageHeader 解析 RFC822 原始邮件头字节流（供超大邮件 BODY.PEEK[HEADER] 提取元信息，避免依赖易出错的 IMAP ENVELOPE）
func ParseMessageHeader(rawHeader []byte, fallbackDate time.Time, extraRecipientHints ...string) *ParsedMessage {
	out := &ParsedMessage{
		ReceivedAt: fallbackDate,
	}
	if len(bytes.TrimSpace(rawHeader)) == 0 {
		return out
	}
	buf := rawHeader
	if !bytes.HasSuffix(buf, []byte("\r\n\r\n")) && !bytes.HasSuffix(buf, []byte("\n\n")) {
		buf = append(append([]byte(nil), buf...), '\r', '\n', '\r', '\n')
	}
	if mr, err := createTolerantMailReader(buf); err == nil && mr != nil {
		populateMessageHeaderFields(out, mr.Header, extraRecipientHints...)
		return out
	}
	populateLooseHeaderLines(out, rawHeader, extraRecipientHints...)
	return out
}

// ParseRawMessage 解析完整 RFC822 邮件字节流并将附件写入本地缓存目录；
// 可选传入 extraRecipientHints（例如收件账号地址），在解析阶段一次性提取验证码避免二次重复扫描
func ParseRawMessage(raw []byte, attachmentsDir string, accountID int64, uid uint32, fallbackDate time.Time, extraRecipientHints ...string) (*ParsedMessage, error) {
	return parseRawMessageDepth(raw, attachmentsDir, accountID, uid, fallbackDate, 0, extraRecipientHints...)
}

func parseRawMessageDepth(raw []byte, attachmentsDir string, accountID int64, uid uint32, fallbackDate time.Time, depth int, extraRecipientHints ...string) (*ParsedMessage, error) {
	parsed, needEncodingRetry, err := parseRawMessageOnce(raw, attachmentsDir, accountID, uid, fallbackDate, depth, extraRecipientHints...)
	if needEncodingRetry {
		repaired := repairRawTransferBodies(normalizeRawTransferEncoding(raw))
		if !bytes.Equal(repaired, raw) {
			if retried, retryNeedFix, rErr := parseRawMessageOnce(repaired, attachmentsDir, accountID, uid, fallbackDate, depth, extraRecipientHints...); rErr == nil && retried != nil {
				origBodyLen := 0
				if parsed != nil {
					origBodyLen = len(parsed.TextBody) + len(parsed.HTMLBody)
				}
				retriedBodyLen := len(retried.TextBody) + len(retried.HTMLBody)
				if !retryNeedFix && (retriedBodyLen > 0 || origBodyLen == 0) {
					return retried, nil
				}
				if retriedBodyLen > origBodyLen {
					parsed = retried
					err = nil
					needEncodingRetry = retryNeedFix
				}
			}
		}
	}
	if err == nil && parsed != nil {
		hasBody := parsed.TextBody != "" || parsed.HTMLBody != ""
		if hasBody || (!needEncodingRetry && len(parsed.Attachments) > 0) || len(bytes.TrimSpace(raw)) == 0 {
			return parsed, nil
		}
		fallback := parseFallbackRawMessage(raw, fallbackDate, extraRecipientHints...)
		if fallback.TextBody != "" || fallback.HTMLBody != "" {
			parsed.TextBody = fallback.TextBody
			parsed.HTMLBody = fallback.HTMLBody
			parsed.Snippet = fallback.Snippet
			if parsed.OTPCode == "" {
				parsed.OTPCode = fallback.OTPCode
			}
			if parsed.VerifyURL == "" {
				parsed.VerifyURL = fallback.VerifyURL
			}
		}
		if parsed.ReplyTo == "" {
			parsed.ReplyTo = fallback.ReplyTo
		}
		if parsed.InReplyTo == "" {
			parsed.InReplyTo = fallback.InReplyTo
		}
		if parsed.References == "" {
			parsed.References = fallback.References
		}
		if parsed.DeliveredTo == "" {
			parsed.DeliveredTo = fallback.DeliveredTo
		}
		return parsed, nil
	}
	if len(bytes.TrimSpace(raw)) > 0 {
		return parseFallbackRawMessage(raw, fallbackDate, extraRecipientHints...), nil
	}
	return nil, err
}

func createTolerantMailReader(raw []byte) (*gomail.Reader, error) {
	ent, err := message.Read(bytes.NewReader(raw))
	if err != nil && (!isTolerableEntityError(err) || ent == nil) {
		return nil, err
	}
	if ent == nil {
		return nil, fmt.Errorf("空的邮件实体")
	}
	return gomail.NewReader(ent), nil
}

func isTolerableEntityError(err error) bool {
	return message.IsUnknownCharset(err) || message.IsUnknownEncoding(err)
}

func populateMessageHeaderFields(out *ParsedMessage, hdr gomail.Header, extraRecipientHints ...string) {
	fallbackDate := out.ReceivedAt
	if msgID, err := hdr.MessageID(); err == nil {
		out.MessageID = msgID
	} else if rawID := strings.Trim(hdr.Get("Message-ID"), "<> \t\r\n"); rawID != "" {
		out.MessageID = rawID
	}
	if subj, err := hdr.Subject(); err == nil {
		out.Subject = decodeIfRFC2047(subj)
	} else {
		out.Subject = decodeFallbackHeader(hdr.Get("Subject"))
	}
	if dt, err := hdr.Date(); err == nil && !dt.IsZero() {
		out.ReceivedAt = dt
	} else if rawDate := strings.TrimSpace(hdr.Get("Date")); rawDate != "" {
		if parsedDt, dErr := netmail.ParseDate(rawDate); dErr == nil && !parsedDt.IsZero() {
			out.ReceivedAt = parsedDt
		}
	}
	if !fallbackDate.IsZero() && !out.ReceivedAt.IsZero() && out.ReceivedAt.After(fallbackDate.Add(15*time.Minute)) {
		out.ReceivedAt = fallbackDate
	}
	if fromList, err := hdr.AddressList("From"); err == nil && len(fromList) > 0 {
		out.FromName = decodeIfRFC2047(fromList[0].Name)
		out.FromAddress = strings.TrimSpace(fromList[0].Address)
	} else {
		rawFrom := decodeFallbackHeader(hdr.Get("From"))
		if m := reFallbackHeaderEmail.FindString(rawFrom); m != "" {
			out.FromAddress = m
			namePart := strings.Trim(strings.Replace(rawFrom, m, "", 1), " <>\"'\t\r\n")
			out.FromName = namePart
		} else {
			out.FromAddress = rawFrom
		}
	}
	if toList, err := hdr.AddressList("To"); err == nil && len(toList) > 0 {
		addrs := make([]string, 0, len(toList))
		for _, addr := range toList {
			if addr.Address != "" {
				addrs = append(addrs, strings.TrimSpace(addr.Address))
			}
		}
		out.ToAddress = strings.Join(addrs, ", ")
	}
	if out.ToAddress == "" {
		out.ToAddress = extractFallbackRecipient(hdr)
	}
	out.CcAddress = extractUniqueHeaderEmails(hdr, "Cc")
	out.ReplyTo = extractUniqueHeaderEmails(hdr, "Reply-To")
	out.InReplyTo = NormalizeMessageIDHeader(hdr.Values("In-Reply-To")...)
	out.References = NormalizeMessageIDHeader(hdr.Values("References")...)
	out.DeliveredTo = ExtractTrustedDeliveredTo(hdr, extraRecipientHints...)
}

const maxReferencesTokens = 25

func dedupeEmailsPreserveCase(matches []string) []string {
	if len(matches) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(matches))
	uniq := make([]string, 0, len(matches))
	for _, raw := range matches {
		a := strings.TrimSpace(raw)
		if a == "" {
			continue
		}
		lower := strings.ToLower(a)
		if _, exists := seen[lower]; !exists {
			seen[lower] = struct{}{}
			uniq = append(uniq, a)
		}
	}
	return uniq
}

// extractUniqueHeaderEmails 提取指定地址头（如 Cc / Reply-To）中的有效邮箱列表，兼容多同名头、RFC 2047 编码与非标 <addr> 回退提取
func extractUniqueHeaderEmails(hdr gomail.Header, key string) string {
	vals := hdr.Values(key)
	if len(vals) == 0 {
		return ""
	}
	var rawAddrs []string
	allParsed := true
	for _, v := range vals {
		if strings.TrimSpace(v) == "" {
			continue
		}
		if list, err := gomail.ParseAddressList(v); err == nil && len(list) > 0 {
			for _, addr := range list {
				if a := strings.TrimSpace(addr.Address); a != "" {
					rawAddrs = append(rawAddrs, a)
				}
			}
		} else {
			allParsed = false
			decoded := decodeFallbackHeader(v)
			rawAddrs = append(rawAddrs, reFallbackHeaderEmail.FindAllString(decoded, -1)...)
		}
	}
	if len(rawAddrs) == 0 && allParsed {
		for _, v := range vals {
			decoded := decodeFallbackHeader(v)
			rawAddrs = append(rawAddrs, reFallbackHeaderEmail.FindAllString(decoded, -1)...)
		}
	}
	return strings.Join(dedupeEmailsPreserveCase(rawAddrs), ", ")
}

// stripOutsideAngleComments 剥离尖括号 <...> 外部的 RFC 5322 圆括号注释 (...)，避免将注释文本误识别为裸 Message-ID
func stripOutsideAngleComments(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	inAngle := false
	commentDepth := 0
	escaped := false
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if commentDepth > 0 {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '(' {
				commentDepth++
			} else if ch == ')' {
				commentDepth--
			}
			continue
		}
		if !inAngle && ch == '(' {
			commentDepth = 1
			b.WriteByte(' ')
			continue
		}
		if ch == '<' {
			inAngle = true
		} else if ch == '>' && inAngle {
			inAngle = false
		}
		b.WriteByte(ch)
	}
	return b.String()
}

func sanitizeBareMsgIDToken(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if ch <= 0x20 || ch >= 0x7f {
			continue
		}
		switch ch {
		case '<', '>', '"', '\'', ',', ';', '(', ')':
			continue
		default:
			b.WriteByte(ch)
		}
	}
	return b.String()
}

// ParseMessageIDTokens 从 In-Reply-To / References 原始邮件头中按顺序提取并去重规范化 <msg-id> 列表；
// 兼容跨多行折叠空白、逗号分隔以及偶发不带尖括号的非标 Message-ID token
func ParseMessageIDTokens(rawValues ...string) []string {
	var tokens []string
	seen := make(map[string]struct{})
	push := func(cleanID string) {
		if cleanID == "" {
			return
		}
		tok := "<" + cleanID + ">"
		if _, exists := seen[tok]; !exists {
			seen[tok] = struct{}{}
			tokens = append(tokens, tok)
		}
	}
	isTokenDelim := func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\r' || r == '\n' || r == ',' || r == ';'
	}

	for _, rawVal := range rawValues {
		if strings.TrimSpace(rawVal) == "" {
			continue
		}
		stripped := stripOutsideAngleComments(rawVal)
		hasAngleToken := false
		if lt := strings.IndexByte(stripped, '<'); lt >= 0 && strings.IndexByte(stripped[lt+1:], '>') >= 0 {
			hasAngleToken = true
		}

		for i := 0; i < len(stripped); {
			lt := strings.IndexByte(stripped[i:], '<')
			if lt < 0 {
				for _, f := range strings.FieldsFunc(stripped[i:], isTokenDelim) {
					clean := sanitizeBareMsgIDToken(f)
					if clean != "" && (!hasAngleToken || strings.ContainsRune(clean, '@')) {
						push(clean)
					}
				}
				break
			}
			if lt > 0 {
				for _, f := range strings.FieldsFunc(stripped[i:i+lt], isTokenDelim) {
					clean := sanitizeBareMsgIDToken(f)
					if clean != "" && (!hasAngleToken || strings.ContainsRune(clean, '@')) {
						push(clean)
					}
				}
			}
			gt := strings.IndexByte(stripped[i+lt+1:], '>')
			if gt < 0 {
				for _, f := range strings.FieldsFunc(stripped[i+lt+1:], isTokenDelim) {
					clean := sanitizeBareMsgIDToken(f)
					if clean != "" && (!hasAngleToken || strings.ContainsRune(clean, '@')) {
						push(clean)
					}
				}
				break
			}
			inside := stripped[i+lt+1 : i+lt+1+gt]
			push(sanitizeBareMsgIDToken(inside))
			i = i + lt + 1 + gt + 1
		}
	}
	return tokens
}

// NormalizeMessageIDHeader 将一个或多个 In-Reply-To / References 头值清洗为单个空格分隔的规范 "<id1> <id2>" 格式
func NormalizeMessageIDHeader(rawValues ...string) string {
	return strings.Join(ParseMessageIDTokens(rawValues...), " ")
}

// BuildReplyThreadHeaders 按 RFC 5322 §3.6.4 构造回复邮件的 In-Reply-To 与累积 References 祖先链；
// 优先以原邮件 References 为基础链（缺失时回退原邮件 In-Reply-To），保序去重追加 <origMessageID>，
// 并在超过 25 个节点时保留第 1 个根 ID + 最近 24 个 ID 防止邮件头超长
func BuildReplyThreadHeaders(origMessageID, origInReplyTo, origReferences string) (inReplyTo string, references string) {
	var parentToken string
	if parentList := ParseMessageIDTokens(origMessageID); len(parentList) > 0 {
		parentToken = parentList[0]
	}
	inReplyTo = parentToken

	baseTokens := ParseMessageIDTokens(origReferences)
	if len(baseTokens) == 0 && strings.TrimSpace(origInReplyTo) != "" {
		baseTokens = ParseMessageIDTokens(origInReplyTo)
	}

	chain := make([]string, 0, len(baseTokens)+1)
	seen := make(map[string]struct{}, len(baseTokens)+1)
	for _, tok := range baseTokens {
		if _, exists := seen[tok]; !exists {
			seen[tok] = struct{}{}
			chain = append(chain, tok)
		}
	}
	if parentToken != "" {
		if _, exists := seen[parentToken]; !exists {
			chain = append(chain, parentToken)
		}
	}
	if len(chain) > maxReferencesTokens {
		trimmed := make([]string, 0, maxReferencesTokens)
		trimmed = append(trimmed, chain[0])
		trimmed = append(trimmed, chain[len(chain)-(maxReferencesTokens-1):]...)
		chain = trimmed
	}
	references = strings.Join(chain, " ")
	return inReplyTo, references
}

// writeFoldedMsgIDHeader 写出 In-Reply-To / References 等空格分隔 <msg-id> 邮件头，接近 RFC 5322 998 字节上限时自动安全折行
func writeFoldedMsgIDHeader(buf *bytes.Buffer, headerName, normalized string) {
	cleaned := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(normalized, "\r", ""), "\n", ""))
	if cleaned == "" {
		return
	}
	prefix := headerName + ": "
	if len(prefix)+len(cleaned) <= 900 {
		buf.WriteString(prefix)
		buf.WriteString(cleaned)
		buf.WriteString("\r\n")
		return
	}
	tokens := strings.Fields(cleaned)
	buf.WriteString(prefix)
	lineLen := len(prefix)
	for i, tok := range tokens {
		if i == 0 {
			buf.WriteString(tok)
			lineLen += len(tok)
			continue
		}
		if lineLen+1+len(tok) > 900 {
			buf.WriteString("\r\n\t")
			buf.WriteString(tok)
			lineLen = 1 + len(tok)
		} else {
			buf.WriteByte(' ')
			buf.WriteString(tok)
			lineLen += 1 + len(tok)
		}
	}
	buf.WriteString("\r\n")
}

func extractInlineExplicitFilename(h *gomail.InlineHeader) string {
	if _, dispParams, err := h.ContentDisposition(); err == nil {
		if fn := strings.TrimSpace(dispParams["filename"]); fn != "" {
			return decodeIfRFC2047(fn)
		}
	}
	if _, ctParams, err := h.ContentType(); err == nil {
		if fn := strings.TrimSpace(ctParams["name"]); fn != "" {
			return decodeIfRFC2047(fn)
		}
	}
	return ""
}

func parseRawMessageOnce(raw []byte, attachmentsDir string, accountID int64, uid uint32, fallbackDate time.Time, depth int, extraRecipientHints ...string) (*ParsedMessage, bool, error) {
	ent, err := message.Read(bytes.NewReader(raw))
	if err != nil {
		if message.IsUnknownEncoding(err) {
			return nil, true, err
		}
		if !message.IsUnknownCharset(err) || ent == nil {
			return nil, false, fmt.Errorf("解析邮件头失败: %w", err)
		}
	}
	mr := gomail.NewReader(ent)

	out := &ParsedMessage{
		ReceivedAt: fallbackDate,
	}
	populateMessageHeaderFields(out, mr.Header, extraRecipientHints...)

	var plainParts []string
	var htmlParts []string
	var embeddedPlainParts []string
	var embeddedHTMLParts []string
	var embeddedOTP string
	var embeddedVerifyURL string
	attIdx := 0

	appendNestedMessage := func(nestedBytes []byte) {
		if depth >= 2 || len(bytes.TrimSpace(nestedBytes)) == 0 {
			return
		}
		if nested, nErr := parseRawMessageDepth(nestedBytes, "", accountID, uid, out.ReceivedAt, depth+1, extraRecipientHints...); nErr == nil && nested != nil {
			if nested.TextBody != "" {
				embeddedPlainParts = append(embeddedPlainParts, nested.TextBody)
			}
			if nested.HTMLBody != "" {
				embeddedHTMLParts = append(embeddedHTMLParts, nested.HTMLBody)
			}
			if embeddedOTP == "" && nested.OTPCode != "" {
				embeddedOTP = nested.OTPCode
			}
			if embeddedVerifyURL == "" && nested.VerifyURL != "" {
				embeddedVerifyURL = nested.VerifyURL
			}
		}
	}

	var fallbackInlinePlainParts []string
	var fallbackInlineHTMLParts []string
	sawRecoverablePartErr := false

	for {
		p, partErr := mr.NextPart()
		if partErr == io.EOF {
			break
		}
		if partErr != nil {
			if message.IsUnknownEncoding(partErr) {
				sawRecoverablePartErr = true
				break
			}
			if isTolerableEntityError(partErr) && p != nil {
				// 继续读取未知字符集分片原始字节并按分片 charset 提示转码
			} else {
				break
			}
		}

		switch h := p.Header.(type) {
		case *gomail.InlineHeader:
			ct, ctParams, _ := h.ContentType()
			ct = strings.ToLower(strings.TrimSpace(ct))
			partCharset := ctParams["charset"]
			cid := strings.Trim(h.Get("Content-ID"), "<> \t\r\n")
			explicitFilename := extractInlineExplicitFilename(h)

			bodyBytes, readErr := io.ReadAll(io.LimitReader(p.Body, 25*1024*1024))
			if readErr != nil {
				encVal := strings.ToLower(h.Get("Content-Transfer-Encoding"))
				if strings.Contains(encVal, "base64") || strings.Contains(encVal, "quoted") {
					sawRecoverablePartErr = true
				}
				if len(bodyBytes) == 0 {
					continue
				}
			}

			if strings.HasPrefix(ct, "message/rfc822") || strings.HasPrefix(ct, "message/global") {
				appendNestedMessage(bodyBytes)
				if len(bodyBytes) > 0 {
					attIdx++
					fn := explicitFilename
					if fn == "" {
						fn = fmt.Sprintf("forwarded_%d.eml", attIdx)
					}
					localPath := saveAttachmentFile(attachmentsDir, accountID, uid, attIdx, fn, bodyBytes)
					out.HasAttachments = true
					out.Attachments = append(out.Attachments, store.Attachment{
						Filename:    sanitizeFilename(fn),
						ContentType: "message/rfc822",
						ContentID:   cid,
						IsInline:    false,
						Size:        int64(len(bodyBytes)),
						LocalPath:   localPath,
					})
				}
				continue
			}

			if strings.HasPrefix(ct, "text/plain") && cid == "" && explicitFilename == "" {
				plainParts = append(plainParts, decodeBytesWithCharsetHint(bodyBytes, partCharset))
			} else if strings.HasPrefix(ct, "text/html") && cid == "" && explicitFilename == "" {
				htmlParts = append(htmlParts, decodeBytesWithCharsetHint(bodyBytes, partCharset))
			} else if ct == "" && cid == "" && explicitFilename == "" && len(bodyBytes) > 0 {
				plainParts = append(plainParts, decodeBytesWithCharsetHint(bodyBytes, partCharset))
			} else if len(bodyBytes) > 0 {
				if strings.HasPrefix(ct, "text/plain") {
					fallbackInlinePlainParts = append(fallbackInlinePlainParts, decodeBytesWithCharsetHint(bodyBytes, partCharset))
				} else if strings.HasPrefix(ct, "text/html") {
					fallbackInlineHTMLParts = append(fallbackInlineHTMLParts, decodeBytesWithCharsetHint(bodyBytes, partCharset))
				}
				// 保留 Apple Mail / iCloud / Gmail / 飞书等默认以 Content-Disposition: inline 发送的 PDF/文档/压缩包与内联图片
				attIdx++
				filename := explicitFilename
				if filename == "" {
					filename = guessInlineFilename(h, ct, attIdx)
				}
				effCT := ct
				if effCT == "" {
					effCT = "application/octet-stream"
				}
				isInline := cid != ""
				if !isInline {
					out.HasAttachments = true
				}
				localPath := saveAttachmentFile(attachmentsDir, accountID, uid, attIdx, filename, bodyBytes)
				out.Attachments = append(out.Attachments, store.Attachment{
					Filename:    sanitizeFilename(filename),
					ContentType: effCT,
					ContentID:   cid,
					IsInline:    isInline,
					Size:        int64(len(bodyBytes)),
					LocalPath:   localPath,
				})
			}

		case *gomail.AttachmentHeader:
			attIdx++
			ct, _, _ := h.ContentType()
			ct = strings.ToLower(strings.TrimSpace(ct))
			if ct == "" {
				ct = "application/octet-stream"
			}
			filename, fnErr := h.Filename()
			if fnErr != nil || strings.TrimSpace(filename) == "" {
				if strings.HasPrefix(ct, "message/rfc822") || strings.HasPrefix(ct, "message/global") {
					filename = fmt.Sprintf("forwarded_%d.eml", attIdx)
				} else {
					filename = fmt.Sprintf("attachment_%d.bin", attIdx)
				}
			} else {
				filename = decodeIfRFC2047(filename)
			}
			cid := strings.Trim(h.Get("Content-ID"), "<> \t\r\n")

			bodyBytes, readErr := io.ReadAll(io.LimitReader(p.Body, 25*1024*1024))
			if readErr != nil && len(bodyBytes) == 0 {
				continue
			}
			if strings.HasPrefix(ct, "message/rfc822") || strings.HasPrefix(ct, "message/global") {
				appendNestedMessage(bodyBytes)
			}
			localPath := saveAttachmentFile(attachmentsDir, accountID, uid, attIdx, filename, bodyBytes)
			out.HasAttachments = true
			out.Attachments = append(out.Attachments, store.Attachment{
				Filename:    sanitizeFilename(filename),
				ContentType: ct,
				ContentID:   cid,
				IsInline:    false,
				Size:        int64(len(bodyBytes)),
				LocalPath:   localPath,
			})
		}
	}

	if len(plainParts) == 0 && len(htmlParts) == 0 {
		if len(fallbackInlinePlainParts) > 0 || len(fallbackInlineHTMLParts) > 0 {
			plainParts = fallbackInlinePlainParts
			htmlParts = fallbackInlineHTMLParts
		} else {
			plainParts = embeddedPlainParts
			htmlParts = embeddedHTMLParts
		}
	}

	out.TextBody = strings.TrimSpace(strings.Join(plainParts, "\n\n"))
	out.HTMLBody = strings.TrimSpace(strings.Join(htmlParts, "\n"))

	if out.TextBody == "" && out.HTMLBody != "" {
		out.TextBody = htmlToPlainSnippet(out.HTMLBody, 0)
	}
	out.Snippet = buildSnippet(out.TextBody, out.HTMLBody)
	otpHints := make([]string, 0, len(extraRecipientHints)+3)
	otpHints = append(otpHints, extraRecipientHints...)
	otpHints = append(otpHints, out.ToAddress)
	if out.DeliveredTo != "" {
		otpHints = append(otpHints, out.DeliveredTo)
	}
	if envRecip := extractFallbackRecipient(mr.Header); envRecip != "" && envRecip != out.ToAddress {
		otpHints = append(otpHints, envRecip)
	}
	out.OTPCode = otp.ExtractWithHints(out.Subject, out.TextBody, out.HTMLBody, otpHints...)
	if out.OTPCode == "" && embeddedOTP != "" {
		out.OTPCode = embeddedOTP
	}
	out.VerifyURL = otp.ExtractVerifyURL(out.Subject, out.TextBody, out.HTMLBody)
	if out.VerifyURL == "" && embeddedVerifyURL != "" {
		out.VerifyURL = embeddedVerifyURL
	}

	if !out.HasAttachments {
		for _, a := range out.Attachments {
			if !a.IsInline {
				out.HasAttachments = true
				break
			}
		}
	}
	return out, sawRecoverablePartErr, nil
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
		media := strings.ToLower(strings.TrimSpace(sp.MediaType()))
		partKey := formatPartPath(path)
		cid := strings.Trim(sp.ID, "<> ")
		filename := decodeIfRFC2047(sp.Filename())
		disp := sp.Disposition()
		explicitAtt := disp != nil && strings.EqualFold(disp.Value, "attachment")

		if (media == "text/plain" || media == "text/html") && !explicitAtt && filename == "" && cid == "" {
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

		isNonBodyPart := explicitAtt || filename != "" || cid != "" ||
			(!strings.HasPrefix(media, "text/") && media != "")
		if isNonBodyPart {
			if filename == "" {
				exts, _ := mime.ExtensionsByType(media)
				ext := ".bin"
				if len(exts) > 0 {
					ext = exts[0]
				}
				filename = fmt.Sprintf("part_%s%s", strings.ReplaceAll(partKey, ".", "_"), ext)
			}
			atts = append(atts, store.Attachment{
				PartID:      partKey,
				Encoding:    strings.ToLower(sp.Encoding),
				Filename:    sanitizeFilename(filename),
				ContentType: media,
				ContentID:   cid,
				IsInline:    cid != "" && !explicitAtt,
				Size:        int64(sp.Size),
			})
		}
		return true
	})

	return textSpecs, atts
}

// DecodePartBytes 解码单独通过 BODY.PEEK[part] 拉取的原始分片字节（容错补齐缺失 '=' 的 Base64 并转换字符集）
func DecodePartBytes(raw []byte, transferEncoding, charsetName string) ([]byte, error) {
	enc := strings.ToLower(strings.TrimSpace(transferEncoding))
	if idx := strings.IndexAny(enc, ";( \t"); idx >= 0 {
		enc = enc[:idx]
	}
	enc = strings.Trim(enc, "\"'`")

	var decoded []byte
	var err error
	switch enc {
	case "base64", "base-64":
		decoded, err = decodeLenientBase64(raw)
	case "quoted-printable", "quoted_printable":
		decoded, err = io.ReadAll(quotedprintable.NewReader(bytes.NewReader(raw)))
		if err != nil {
			decoded = decodeLenientQuotedPrintable(raw)
			err = nil
		}
	default:
		decoded = raw
	}
	if err != nil && len(decoded) == 0 {
		return nil, err
	}

	normCS := cleanCharsetName(charsetName)
	if normCS != "" && normCS != "utf-8" && normCS != "utf8" && normCS != "us-ascii" && normCS != "ascii" {
		if cr, csErr := tolerantCharsetReader(normCS, bytes.NewReader(decoded)); csErr == nil {
			if utf8Bytes, uErr := io.ReadAll(cr); uErr == nil {
				return utf8Bytes, nil
			}
		}
	}
	return decoded, nil
}

func decodeLenientBase64(raw []byte) ([]byte, error) {
	cleaned := make([]byte, 0, len(raw)+3)
	for _, b := range raw {
		if b != '\r' && b != '\n' && b != ' ' && b != '\t' {
			cleaned = append(cleaned, b)
		}
	}
	if len(cleaned) == 0 {
		return nil, nil
	}
	// Strip existing '=' so we can normalize padding cleanly even if truncated or malformed
	cleaned = bytes.TrimRight(cleaned, "=")
	switch len(cleaned) % 4 {
	case 1:
		cleaned = cleaned[:len(cleaned)-1]
	case 2:
		cleaned = append(cleaned, '=', '=')
	case 3:
		cleaned = append(cleaned, '=')
	}
	out := make([]byte, base64.StdEncoding.DecodedLen(len(cleaned)))
	n, err := base64.StdEncoding.Decode(out, cleaned)
	if n > 0 {
		return out[:n], nil
	}
	return nil, err
}

func fromHexByte(b byte) (byte, bool) {
	switch {
	case b >= '0' && b <= '9':
		return b - '0', true
	case b >= 'A' && b <= 'F':
		return b - 'A' + 10, true
	case b >= 'a' && b <= 'f':
		return b - 'a' + 10, true
	default:
		return 0, false
	}
}

// decodeLenientQuotedPrintable 无单行 4KB 长度限制的容错 Quoted-Printable 解码器，防止超长压缩单行 HTML 在中途报 bufio.ErrBufferFull 丢失验证码
func decodeLenientQuotedPrintable(raw []byte) []byte {
	if len(raw) == 0 {
		return nil
	}
	out := make([]byte, 0, len(raw))
	for i := 0; i < len(raw); i++ {
		if raw[i] != '=' {
			out = append(out, raw[i])
			continue
		}
		j := i + 1
		for j < len(raw) && (raw[j] == ' ' || raw[j] == '\t') {
			j++
		}
		if j < len(raw) && raw[j] == '\r' {
			if j+1 < len(raw) && raw[j+1] == '\n' {
				i = j + 1
				continue
			}
			i = j
			continue
		}
		if j < len(raw) && raw[j] == '\n' {
			i = j
			continue
		}
		if i+2 < len(raw) {
			hi, ok1 := fromHexByte(raw[i+1])
			lo, ok2 := fromHexByte(raw[i+2])
			if ok1 && ok2 {
				out = append(out, (hi<<4)|lo)
				i += 2
				continue
			}
		}
		out = append(out, '=')
	}
	return out
}

var reMIMEBoundaryParam = regexp.MustCompile(`(?i)\bboundary\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s;()<>@,;:\\"/\[\]?=]+))`)

func collectDeclaredMIMEBoundaries(raw []byte) map[string]struct{} {
	res := make(map[string]struct{})
	matches := reMIMEBoundaryParam.FindAllSubmatch(raw, -1)
	for _, m := range matches {
		for idx := 1; idx <= 3; idx++ {
			if len(m[idx]) > 0 {
				b := strings.TrimSpace(string(m[idx]))
				if b != "" {
					res[b] = struct{}{}
				}
				break
			}
		}
	}
	return res
}

func isDeclaredMIMEBoundaryLine(trimmedLine []byte, boundaries map[string]struct{}) bool {
	if len(boundaries) == 0 || !bytes.HasPrefix(trimmedLine, []byte("--")) {
		return false
	}
	rest := strings.TrimRight(string(trimmedLine[2:]), " \t")
	if _, ok := boundaries[rest]; ok {
		return true
	}
	if strings.HasSuffix(rest, "--") {
		base := rest[:len(rest)-2]
		if _, ok := boundaries[base]; ok {
			return true
		}
	}
	return false
}

// escapeBareEqualsInQPLine 将 Quoted-Printable 单行中既非软换行也非合法 2 位十六进制的裸 '=' 转义为 '=3D'
func escapeBareEqualsInQPLine(ln []byte) []byte {
	if !bytes.ContainsRune(ln, '=') {
		return ln
	}
	body := ln
	var eol []byte
	if bytes.HasSuffix(body, []byte("\r\n")) {
		eol = []byte("\r\n")
		body = body[:len(body)-2]
	} else if bytes.HasSuffix(body, []byte("\n")) {
		eol = []byte("\n")
		body = body[:len(body)-1]
	}
	trimmedRight := bytes.TrimRight(body, " \t")
	softBreakIdx := -1
	if len(trimmedRight) > 0 && trimmedRight[len(trimmedRight)-1] == '=' {
		softBreakIdx = len(trimmedRight) - 1
	}

	changed := false
	var buf bytes.Buffer
	for i := 0; i < len(body); i++ {
		if body[i] != '=' || i == softBreakIdx {
			if changed {
				buf.WriteByte(body[i])
			}
			continue
		}
		if i+2 < len(body) {
			_, ok1 := fromHexByte(body[i+1])
			_, ok2 := fromHexByte(body[i+2])
			if ok1 && ok2 {
				if changed {
					buf.WriteByte('=')
				}
				continue
			}
		}
		if !changed {
			changed = true
			buf.Grow(len(ln) + 16)
			buf.Write(body[:i])
		}
		buf.WriteString("=3D")
	}
	if !changed {
		return ln
	}
	buf.Write(eol)
	return buf.Bytes()
}

// repairRawTransferBodies 为原始 RFC822/MIME 分片修补缺失 '=' padding 的 Base64 块、裸 '=' 与超 900 字节的 Quoted-Printable 单行
func repairRawTransferBodies(raw []byte) []byte {
	if len(raw) == 0 {
		return raw
	}
	boundaries := collectDeclaredMIMEBoundaries(raw)
	lines := bytes.SplitAfter(raw, []byte("\n"))
	var out bytes.Buffer
	out.Grow(len(raw) + 256)

	inHeaders := true
	curEnc := ""
	var partBody [][]byte

	flushPartBody := func() {
		if len(partBody) == 0 {
			return
		}
		switch curEnc {
		case "base64":
			for idx, ln := range partBody {
				trimmed := bytes.TrimRight(ln, "\r\n \t")
				if len(trimmed) > 0 && !isDeclaredMIMEBoundaryLine(trimmed, boundaries) {
					isLastB64 := true
					for k := idx + 1; k < len(partBody); k++ {
						tk := bytes.TrimRight(partBody[k], "\r\n \t")
						if len(tk) == 0 {
							continue
						}
						if !isDeclaredMIMEBoundaryLine(tk, boundaries) {
							isLastB64 = false
						}
						break
					}
					if isLastB64 {
						rawNoPad := bytes.TrimRight(trimmed, "=")
						rem := len(rawNoPad) % 4
						if rem == 2 || rem == 3 {
							pad := bytes.Repeat([]byte("="), 4-rem)
							eol := ln[len(trimmed):]
							out.Write(rawNoPad)
							out.Write(pad)
							out.Write(eol)
							continue
						}
					}
				}
				out.Write(ln)
			}
		case "quoted-printable":
			for _, origLn := range partBody {
				trimmedOrig := bytes.TrimRight(origLn, "\r\n")
				if isDeclaredMIMEBoundaryLine(trimmedOrig, boundaries) {
					out.Write(origLn)
					continue
				}
				ln := escapeBareEqualsInQPLine(origLn)
				if len(ln) <= 900 {
					out.Write(ln)
					continue
				}
				body := ln
				var eol []byte
				if bytes.HasSuffix(body, []byte("\r\n")) {
					eol = []byte("\r\n")
					body = body[:len(body)-2]
				} else if bytes.HasSuffix(body, []byte("\n")) {
					eol = []byte("\n")
					body = body[:len(body)-1]
				}
				for len(body) > 900 {
					cut := 880
					if body[cut-1] == '=' {
						cut--
					} else if cut >= 2 && body[cut-2] == '=' {
						cut -= 2
					}
					out.Write(body[:cut])
					out.WriteString("=\r\n")
					body = body[cut:]
				}
				out.Write(body)
				out.Write(eol)
			}
		default:
			for _, ln := range partBody {
				out.Write(ln)
			}
		}
		partBody = partBody[:0]
	}

	for _, ln := range lines {
		trimmed := bytes.TrimRight(ln, "\r\n")
		if isDeclaredMIMEBoundaryLine(trimmed, boundaries) {
			flushPartBody()
			out.Write(ln)
			inHeaders = true
			curEnc = ""
			continue
		}
		if inHeaders {
			out.Write(ln)
			if len(bytes.TrimSpace(trimmed)) == 0 {
				inHeaders = false
				continue
			}
			lower := strings.ToLower(string(trimmed))
			if strings.HasPrefix(lower, "content-transfer-encoding:") {
				v := strings.TrimSpace(lower[len("content-transfer-encoding:"):])
				if strings.HasPrefix(v, "base64") {
					curEnc = "base64"
				} else if strings.HasPrefix(v, "quoted-printable") {
					curEnc = "quoted-printable"
				}
			}
		} else {
			partBody = append(partBody, ln)
		}
	}
	flushPartBody()
	return out.Bytes()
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
		// 无论是否放行外链图片，始终移除阻塞渲染的外链样式表、@import 与远程字体 @font-face（彻底根治 macOS WKWebView 3 秒 FOIT 黑屏）
		rawHTML = reRemoteLinkCSS.ReplaceAllString(rawHTML, "")
		rawHTML = reCSSImport.ReplaceAllString(rawHTML, "")
		rawHTML = reRemoteFontFace.ReplaceAllString(rawHTML, "")
		// 剥离内层多余文档壳标签，避免 html.Parse 合并内层 <body> 样式破坏外层布局
		rawHTML = reNestedDocShell.ReplaceAllString(rawHTML, "")
		rawHTML = store.RewriteCIDReferences(detail.ID, rawHTML, detail.Attachments)
		rawHTML = normalizeHTMLStyleBlocksForLightBase(rawHTML)

		if !allowRemoteImages {
			rawHTML = reRemoteCSSURL.ReplaceAllString(rawHTML, "none")
			rawHTML = reRemoteImgSrc.ReplaceAllString(rawHTML, "${1}"+blankPixelDataURI+"${2}")
			rawHTML = reRemoteImgBare.ReplaceAllString(rawHTML, `${1}"`+blankPixelDataURI+`"`)
		} else {
			// 为图片补充异步解码与靠后图片懒加载，避免几十张外链图同步抢占 WKWebView 首帧合成线程
			rawHTML = enhanceImgAsyncLoading(rawHTML)
		}
	}

	if darkMode && isPlainOnly {
		return `<!DOCTYPE html>
<html style="color-scheme: dark; background: #1e1e20;">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
  html {
    margin: 0;
    padding: 0;
    height: auto !important;
    background: #1e1e20;
    overflow-x: auto;
    overflow-y: auto;
  }
  body {
    margin: 0;
    padding: 16px 20px;
    height: auto !important;
    min-height: 100%;
    box-sizing: border-box;
    background: #1e1e20;
    color: #f2f2f7;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.65;
    word-wrap: break-word;
    overflow: visible !important;
  }
  a { color: #4da3ff; }
  pre, code { white-space: pre-wrap; word-break: break-word; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.22); border-radius: 9999px; }
</style>
</head>
<body>` + rawHTML + `</body>
</html>`
	}

	if darkMode {
		// 使用零 GPU filter 的语义颜色亮度自适应，彻底根治 macOS WKWebView 大面积 filter:invert 超出离屏纹理上限导致的数秒黑屏/闪黑，同时保持图片与品牌色真实不反相
		darkAdapted := adaptHTMLColorsForDarkMode(rawHTML)
		return `<!DOCTYPE html>
<html style="color-scheme: dark; background: #1e1e20;">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
  html {
    margin: 0;
    padding: 0;
    height: auto !important;
    background: #1e1e20 !important;
    color: #f2f2f7 !important;
    overflow-x: auto;
    overflow-y: auto;
  }
  body {
    margin: 0;
    padding: 0;
    height: auto !important;
    min-height: 100%;
    background: #1e1e20 !important;
    color: #f2f2f7 !important;
    overflow: visible !important;
  }
  .mh-mail-canvas {
    min-height: 100vh;
    box-sizing: border-box;
    padding: 16px 20px;
    background: #1e1e20;
    color: #f2f2f7;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    word-wrap: break-word;
  }
  .mh-mail-canvas img,
  .mh-mail-canvas video,
  .mh-mail-canvas picture,
  .mh-mail-canvas canvas {
    max-width: 100%;
    height: auto;
  }
  .mh-mail-canvas tr > td:not(:only-child) img,
  .mh-mail-canvas tr > th:not(:only-child) img {
    max-width: none;
  }
  .mh-mail-canvas img.mh-dark-logo { filter: url(#mh-dark-logo-lift); }
  .mh-mail-canvas a { color: #4da3ff; }
  .mh-mail-canvas hr { border-color: rgba(148, 163, 184, 0.25); }
  .mh-mail-canvas blockquote { border-left: 3px solid rgba(148, 163, 184, 0.35); color: #d1d1d6; }
  .mh-mail-canvas pre, .mh-mail-canvas code { white-space: pre-wrap; word-break: break-word; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.22); border-radius: 9999px; }
</style>
</head>
<body><svg aria-hidden="true" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none"><defs><filter id="mh-dark-logo-lift" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="1 -1 0 0 0 0 1 -1 0 0 -1 0 1 0 0 0 0 0 0 1" result="chromaParts"/><feColorMatrix in="chromaParts" type="matrix" values="5.5 5.5 5.5 0 -0.66 5.5 5.5 5.5 0 -0.66 5.5 5.5 5.5 0 -0.66 0 0 0 0 1" result="chromaGate"/><feColorMatrix in="SourceGraphic" type="matrix" values="-0.42 -0.42 -0.42 0 0.95 -0.42 -0.42 -0.42 0 0.96 -0.42 -0.42 -0.42 0 0.98 0 0 0 0 1" result="baseLift"/><feComposite in="baseLift" in2="chromaGate" operator="arithmetic" k1="0" k2="1" k3="-1" k4="0" result="darkLift"/><feComponentTransfer in="SourceGraphic" result="opaqueSrc"><feFuncA type="discrete" tableValues="1"/></feComponentTransfer><feComposite in="opaqueSrc" in2="darkLift" operator="arithmetic" k1="0" k2="1" k3="1" k4="0" result="liftedRgb"/><feComposite in="liftedRgb" in2="SourceGraphic" operator="in"/></filter></defs></svg><div class="mh-mail-canvas">` + darkAdapted + `</div></body>
</html>`
	}

	wrapper := `<!DOCTYPE html>
<html style="color-scheme: light; background: #ffffff;">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
  html {
    margin: 0;
    padding: 0;
    height: auto !important;
    background: #ffffff;
    overflow-x: auto;
    overflow-y: auto;
  }
  body {
    margin: 0;
    padding: 16px 20px;
    height: auto !important;
    min-height: 100%;
    box-sizing: border-box;
    background: #ffffff;
    color: #1e293b;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    word-wrap: break-word;
    overflow: visible !important;
  }
  img { max-width: 100%; height: auto; }
  tr > td:not(:only-child) img, tr > th:not(:only-child) img { max-width: none; }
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

func decodeFallbackHeader(v string) string {
	if v == "" {
		return ""
	}
	dec, err := NewWordDecoder().DecodeHeader(v)
	if err == nil {
		if utf8.ValidString(dec) {
			return strings.TrimSpace(dec)
		}
		// 裸 8-bit 邮件头（无 RFC 2047 编码词）经 DecodeHeader 会原样透传非法 UTF-8 字节，需走统一编码识别链路
		return strings.TrimSpace(ensureUTF8([]byte(dec)))
	}
	return strings.TrimSpace(ensureUTF8([]byte(v)))
}

func decodeIfRFC2047(v string) string {
	s := strings.TrimSpace(v)
	if !utf8.ValidString(s) {
		// 裸 8-bit 头部（无 RFC 2047 编码词）先经统一编码识别链路转为 UTF-8
		s = strings.TrimSpace(ensureUTF8([]byte(s)))
	}
	if strings.Contains(s, "=?") && strings.Contains(s, "?=") {
		if dec, err := NewWordDecoder().DecodeHeader(s); err == nil && strings.TrimSpace(dec) != "" {
			return strings.TrimSpace(dec)
		}
	}
	return s
}

func decodeBytesWithCharsetHint(b []byte, csHint string) string {
	if len(b) == 0 {
		return ""
	}
	if utf8.Valid(b) {
		return string(b)
	}
	normCS := cleanCharsetName(csHint)
	if normCS != "" {
		if cr, err := tolerantCharsetReader(normCS, bytes.NewReader(b)); err == nil {
			if out, rErr := io.ReadAll(cr); rErr == nil && utf8.Valid(out) {
				return string(out)
			}
		}
	}
	return ensureUTF8(b)
}

func looksLikeHTMLDocumentBytes(b []byte) bool {
	n := len(b)
	if n > 1024 {
		n = 1024
	}
	head := bytes.ToLower(b[:n])
	return bytes.Contains(head, []byte("<meta")) || bytes.Contains(head, []byte("<html"))
}

// decodeHTMLDeclaredCharset 对缺失 Content-Type charset 的 HTML 文档优先依据 WHATWG 规则（<meta charset> / 前 1024 字节嗅探）确定编码并转码
func decodeHTMLDeclaredCharset(b []byte) (string, bool) {
	if !looksLikeHTMLDocumentBytes(b) {
		return "", false
	}
	enc, name, certain := xhtmlcharset.DetermineEncoding(b, "text/html")
	if enc == nil {
		return "", false
	}
	normName := strings.ToLower(strings.TrimSpace(name))
	if !certain && (normName == "" || normName == "windows-1252") {
		return "", false
	}
	out, err := enc.NewDecoder().Bytes(b)
	if err != nil || len(out) == 0 || !utf8.Valid(out) {
		return "", false
	}
	return string(out), true
}

// strictDecodeChineseCandidate 仅在候选编码为中文多字节字符集时，以对应解码器严格无损转码：
// 拒绝任何 U+FFFD ReplacementRune / 非法控制字符，并要求解码文本由高占比 CJK 与可打印 ASCII 构成
func strictDecodeChineseCandidate(raw []byte, charsetLabel string) (string, bool) {
	var decoded []byte
	var err error
	switch strings.ToLower(strings.TrimSpace(charsetLabel)) {
	case "gb-18030", "gb18030", "gbk", "gb2312", "cp936", "gb_18030":
		decoded, err = simplifiedchinese.GB18030.NewDecoder().Bytes(raw)
	case "big5", "big5-hkscs", "cp950":
		decoded, err = traditionalchinese.Big5.NewDecoder().Bytes(raw)
	default:
		return "", false
	}
	if err != nil || len(decoded) == 0 || !utf8.Valid(decoded) {
		return "", false
	}
	s := string(decoded)
	cjkCount, asciiCount, otherCount := 0, 0, 0
	for _, r := range s {
		if r == utf8.RuneError {
			return "", false
		}
		switch {
		case r < 0x80:
			if r == '\t' || r == '\n' || r == '\r' || (r >= 0x20 && r != 0x7f) {
				asciiCount++
			} else {
				return "", false
			}
		case stdunicode.Is(stdunicode.Han, r):
			cjkCount++
		default:
			otherCount++
		}
	}
	total := cjkCount + asciiCount + otherCount
	if cjkCount == 0 || total == 0 {
		return "", false
	}
	if float64(cjkCount+asciiCount)/float64(total) < 0.85 {
		return "", false
	}
	return s, true
}

// detectAndDecodeChineseBytes 使用 saintfish/chardet 识别无 charset 声明的裸 8-bit 简繁中文（GB18030 / Big5）；
// 极短裸头下 chardet 可能将中文误判为单字节拉丁编码，故结合 DetectAll 置信度与解码文本常用字合理性在中文候选间择优
func detectAndDecodeChineseBytes(b []byte) (string, bool) {
	det := chardet.NewTextDetector()
	if best, err := det.DetectBest(b); err == nil && best != nil && best.Confidence >= 30 {
		if decoded, ok := strictDecodeChineseCandidate(b, best.Charset); ok {
			return decoded, true
		}
	}
	all, err := det.DetectAll(b)
	if err != nil || len(all) == 0 {
		return "", false
	}
	topConfidence := all[0].Confidence
	bestDecoded := ""
	bestConfidence := -1
	bestScore := -1
	for _, cand := range all {
		if cand.Confidence < topConfidence-10 {
			continue
		}
		decoded, ok := strictDecodeChineseCandidate(b, cand.Charset)
		if !ok {
			continue
		}
		score := chinesePlausibilityScore(decoded)
		if bestConfidence < 0 || cand.Confidence > bestConfidence || (cand.Confidence == bestConfidence && score > bestScore) {
			bestDecoded = decoded
			bestConfidence = cand.Confidence
			bestScore = score
		}
	}
	if bestConfidence < 0 {
		return "", false
	}
	return bestDecoded, true
}

func chinesePlausibilityScore(s string) int {
	score := 0
	for _, r := range s {
		if _, ok := cjkFrequentRunes[r]; ok {
			score++
		}
	}
	return score
}

// cjkFrequentRunes 为解码后文本的常用字合理性评分表（仅用于同置信度中文候选间择优，不参与原始字节嗅探）
var cjkFrequentRunes = func() map[rune]struct{} {
	const corpus = `的一是不了在人有我他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实日军者意无力它与长把机十民第公此已工使情明性知全三又关点正业外将两高间由问很最重并物手应战向头文体政美相见被利什二等产或新己制身果加西斯月话合回特代内信表化老给世位次度门任常先海通教儿原东声提立及比员解水名真论处走义各入几口认条平系气题活尔更别打女变四神总何电数安少报才结反受目太量再感建务做接必场件计管期市直德资命山金指克许统区保至队形社便空决治展马科司五基眼书非则听白却界达光放强即像难且权思王象完设式色路记南品住告类求据程北边死张该交规万取拉格望觉术领共确传师观清今切院让识候带导争运笑飞风步改收根干造言联持组每济车亲极林服快办议往元英士证近失转夫令准布始怎呢存未远叫台单影具罗字爱击流备兵连调深商算质团集百需价花党华城石级整府离况亚请技际约示复病息究线似官火断精满支视消越器容照须九增研写称企八功吗包片史委乎查轻易早曾除农找装广显吧阿李标谈吃图念六引历首医局突专费号尽另周较注语仅考落青随选列武红响虽推势参希古众构房半节土投某案黑维革划敌致陈律足态护七兴派孩验责营星够章音跟志底站严巴例防族供效续施留讲型料终答紧黄绝奇察母京段依批群项故按河米围江织害斗双境客纪采举杀攻父苏密低朝友诉止细愿千值仍男钱破网热助倒育属坐帝限船脸职速刻乐否刚威毛状率甚独球般普怕弹校苦创假久错承印晚兰试股拿脑预谁益阳若哪微尼继送急血惊伤素药适波夜省初喜卫源食险待述陆习置居劳财环排福纳欢雷警获模充负云停木游龙树疑层冷洲冲射略范竟句室异激汉村哈策演简卡罪判担州静退既衣您宗积余痛检差富灵协角占配征修皮挥胜降阶审沉坚善妈刘读啊超免压银买皇养伊怀执副乱抗犯追帮宣佛岁航优怪香著田铁控税左右份穿艺背阵草脚概恶块顿敢守酒岛托央户烈洋哥索胡款靠评版宝座释景顾弟登货互付伯慢欧换闻危忙核暗姐介坏讨丽良序升监临亮露永呼味野架域沙掉括舰鱼杂误湾吉减编楚肯测败屋跑梦散温困剑渐封救贵枪缺楼县尚毫移娘朋画班智亦耳恩短掌恐遗固席松秘谢鲁遇康虑幸均销钟诗藏赶剧票损忽巨炮旧端探湖录叶春乡附吸予礼港雨呀板庭妇归睛饭额含顺输摇招婚脱补谓督毒油疗旅泽材灭逐莫笔亡鲜词圣择寻厂睡博勒烟授诺伦岸奥唐卖俄炸载洛健堂旁宫喝借君禁阴园谋宋避抓荣姑孙逃牙束跳顶玉镇雪午练迫爷篇肉嘴馆遍凡础洞卷坦牛宁纸诸训私庄祖丝翻暴森塔默握戏隐熟骨访弱蒙歌店鬼软典欲萨伙遭盘爸扩盖弄雄稳忘亿刺拥徒姆杨齐赛趣曲刀床迎冰虚玩析窗醒妻透购替塞努休虎扬途侵刑绿兄迅套贸毕唯谷轮库尤竞街促延震弃甲伟麻川申缓潜闪售灯针哲络抵朱埃抱鼓植纯夏忍页杰筑折郑贝尊吴秀混臣雅振染盛怒舞圆搞狂措姓残秋培迷诚宽宇猛摆梅毁伸摩盟末乃悲拍丁赵這們來為國說時會對後經麼學現當沒動還進樣開從實與證碼電帳單通記錄歡迎查處驗郵繁體測試電子訂貨運簽優惠積兌會員提醒戶密碼重置支付微信錢包扣款成功失敗安全風險異常分鐘輸入本次用途身份勿泄露他人歡迎查看最新及時處理開關閉發送接收`
	m := make(map[rune]struct{}, len(corpus))
	for _, r := range corpus {
		m[r] = struct{}{}
	}
	return m
}()

func ensureUTF8(b []byte) string {
	if len(b) == 0 {
		return ""
	}
	if utf8.Valid(b) {
		return string(b)
	}
	if decoded, ok := decodeHTMLDeclaredCharset(b); ok {
		return decoded
	}
	if decoded, ok := detectAndDecodeChineseBytes(b); ok {
		return decoded
	}
	// 对西欧单字节高字节邮件（如含 © / € / é 等未标 charset 的通知），回退 Windows-1252 无损解码避免转成生僻汉字或丢字符
	if decoded, err := charmap.Windows1252.NewDecoder().Bytes(b); err == nil && utf8.Valid(decoded) {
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
	if fn := extractInlineExplicitFilename(h); fn != "" {
		return sanitizeFilename(fn)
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
	sum := sha256.Sum256(data)
	// 引入内容前 4 字节指纹，彻底隔离 INBOX 与 Spam 文件夹或 UIDValidity 重置前后的同 UID 附件文件碰撞
	full := filepath.Join(dir, fmt.Sprintf("%d_%d_%d_%x_%s", accountID, uid, idx, sum[:4], safeName))
	if err := os.WriteFile(full, data, 0o600); err != nil {
		return ""
	}
	return full
}

var reFallbackHeaderEmail = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)

// deliveredToHeaderPriority 信封收件头信任优先级：栈顶最终投递 MTA 写入的 Delivered-To 高于转发链头部
var deliveredToHeaderPriority = []string{"Delivered-To", "Envelope-To", "X-Forwarded-To", "X-Original-To"}

// publicMailboxDomains 公共大邮局域名集合：此类域名不支持跨账号域名归属，仅允许 user+tag 加号子地址匹配同一 local-part 前缀
var publicMailboxDomains = map[string]struct{}{
	"gmail.com":      {},
	"googlemail.com": {},
	"outlook.com":    {},
	"hotmail.com":    {},
	"live.com":       {},
	"msn.com":        {},
	"qq.com":         {},
	"foxmail.com":    {},
	"163.com":        {},
	"126.com":        {},
	"yeah.net":       {},
	"icloud.com":     {},
	"me.com":         {},
	"mac.com":        {},
	"yahoo.com":      {},
	"yahoo.co.uk":    {},
	"yahoo.co.jp":    {},
	"yahoo.com.tw":   {},
	"yahoo.com.hk":   {},
	"yandex.com":     {},
	"yandex.ru":      {},
	"mail.ru":        {},
	"sina.com":       {},
	"sina.cn":        {},
	"sohu.com":        {},
	"189.cn":          {},
	"139.com":         {},
	"vip.qq.com":      {},
	"vip.163.com":     {},
	"vip.126.com":     {},
	"188.com":         {},
	"proton.me":       {},
	"protonmail.com":  {},
	"protonmail.ch":   {},
	"pm.me":           {},
	"fastmail.com":    {},
	"fastmail.fm":     {},
	"zohomail.com":    {},
	"zohomail.cn":     {},
	"zohomail.eu":     {},
	"zoho.com":        {},
	"zoho.com.cn":     {},
	"zoho.eu":         {},
	"aol.com":         {},
	"aim.com":         {},
	"ymail.com":       {},
	"rocketmail.com":  {},
	"ymail.ne.jp":     {},
	"aliyun.com":      {},
	"web.de":          {},
	"gmx.com":         {},
	"gmx.de":          {},
	"gmx.net":         {},
}

func isPublicMailboxDomain(domain string) bool {
	d := strings.ToLower(strings.TrimSpace(domain))
	if d == "" {
		return false
	}
	if _, ok := publicMailboxDomains[d]; ok {
		return true
	}
	if IsPersonalMicrosoftDomain(d) || mailComDomains[d] {
		return true
	}
	return false
}

type structuredEmailAddr struct {
	local  string
	domain string
	full   string
	lower  string
}

func normalizeEmailDomain(domain string) (string, bool) {
	d := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(domain), "."))
	if d == "" {
		return "", false
	}
	for _, r := range d {
		if r > 0x7f {
			ascii, err := idna.Lookup.ToASCII(d)
			if err != nil || ascii == "" {
				return "", false
			}
			d = strings.ToLower(ascii)
			break
		}
	}
	if d == "" || strings.ContainsAny(d, " \t\r\n<>()@,;:\"/\\") {
		return "", false
	}
	return d, true
}

func normalizeStructuredEmailAddress(raw string) (structuredEmailAddr, bool) {
	s := strings.TrimSpace(raw)
	at := strings.LastIndexByte(s, '@')
	if at <= 0 || at >= len(s)-1 {
		return structuredEmailAddr{}, false
	}
	local := strings.TrimSpace(s[:at])
	domain, ok := normalizeEmailDomain(s[at+1:])
	if !ok || local == "" || strings.ContainsAny(local, " \t\r\n<>()@,;:\"/\\") {
		return structuredEmailAddr{}, false
	}
	full := local + "@" + domain
	return structuredEmailAddr{local: local, domain: domain, full: full, lower: strings.ToLower(full)}, true
}

// parseStructuredAddressesStrict 强制仅用标准库 net/mail 结构化解析收件头，绝不回退正则提取裸文本
func parseStructuredAddressesStrict(value string) []structuredEmailAddr {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	var parsed []*netmail.Address
	if list, err := netmail.ParseAddressList(trimmed); err == nil && len(list) > 0 {
		parsed = list
	} else if addr, err := netmail.ParseAddress(trimmed); err == nil && addr != nil {
		parsed = []*netmail.Address{addr}
	} else {
		return nil
	}
	out := make([]structuredEmailAddr, 0, len(parsed))
	for _, a := range parsed {
		if a == nil {
			continue
		}
		if se, ok := normalizeStructuredEmailAddress(a.Address); ok {
			out = append(out, se)
		}
	}
	return out
}

// firstTopHeaderFieldValue 通过 FieldsByKey 仅返回同名头在最顶部（第 1 次迭代命中）的栈顶字段值，
// 忽略攻击者在邮件底部预塞的伪造信封头
func firstTopHeaderFieldValue(hdr gomail.Header, key string) string {
	fields := hdr.FieldsByKey(key)
	if !fields.Next() {
		return ""
	}
	return strings.TrimSpace(fields.Value())
}

type deliveredToTrust struct {
	emails          []string
	primaryDomains  []string
	catchallDomains []string
}

func appendUniqueString(list []string, v string) []string {
	for _, exist := range list {
		if exist == v {
			return list
		}
	}
	return append(list, v)
}

func (t deliveredToTrust) empty() bool {
	return len(t.emails) == 0 && len(t.primaryDomains) == 0 && len(t.catchallDomains) == 0
}

func addTrustedEmailAddress(t *deliveredToTrust, se structuredEmailAddr) {
	t.emails = appendUniqueString(t.emails, se.lower)
	if !isPublicMailboxDomain(se.domain) {
		t.primaryDomains = appendUniqueString(t.primaryDomains, se.domain)
	}
}

func parseDeliveredToTrustHints(hints []string) deliveredToTrust {
	var trust deliveredToTrust
	for _, raw := range hints {
		hint := strings.TrimSpace(raw)
		if hint == "" {
			continue
		}
		if strings.HasPrefix(hint, "@") {
			if d, ok := normalizeEmailDomain(hint[1:]); ok {
				trust.catchallDomains = appendUniqueString(trust.catchallDomains, d)
			}
			continue
		}
		if strings.Contains(hint, "@") {
			if list, err := netmail.ParseAddressList(hint); err == nil && len(list) > 0 {
				for _, a := range list {
					if a == nil {
						continue
					}
					if se, ok := normalizeStructuredEmailAddress(a.Address); ok {
						addTrustedEmailAddress(&trust, se)
					}
				}
				continue
			}
			if se, ok := normalizeStructuredEmailAddress(hint); ok {
				addTrustedEmailAddress(&trust, se)
			}
			continue
		}
		// 裸域名：视为显式配置的 catchall_domain
		if d, ok := normalizeEmailDomain(hint); ok {
			trust.catchallDomains = appendUniqueString(trust.catchallDomains, d)
		}
	}
	return trust
}

func splitLocalPart(local string) (base string, hasPlusTag bool) {
	if idx := strings.IndexByte(local, '+'); idx >= 0 {
		return local[:idx], true
	}
	return local, false
}

func (t deliveredToTrust) allows(addr structuredEmailAddr) bool {
	if t.empty() {
		return true
	}
	for _, e := range t.emails {
		if addr.lower == e {
			return true
		}
	}
	// 自定义域名/企业邮/Catch-All 账号：同主域名任意收件 local-part 均归属本账号
	for _, d := range t.primaryDomains {
		if addr.domain == d {
			return true
		}
	}
	// 显式配置的 catchall_domain 及其子域
	for _, d := range t.catchallDomains {
		if addr.domain == d || strings.HasSuffix(addr.domain, "."+d) {
			return true
		}
	}
	// 公共大邮局：仅允许 user+tag@domain 加号子地址匹配同一 local-part 前缀，拒绝跨他人同邮局账号
	if isPublicMailboxDomain(addr.domain) {
		candBase, hasTag := splitLocalPart(strings.ToLower(addr.local))
		if !hasTag || candBase == "" {
			return false
		}
		for _, e := range t.emails {
			at := strings.LastIndexByte(e, '@')
			if at <= 0 {
				continue
			}
			if e[at+1:] != addr.domain {
				continue
			}
			trustedBase, _ := splitLocalPart(e[:at])
			if trustedBase != "" && candBase == trustedBase {
				return true
			}
		}
	}
	return false
}

// ExtractTrustedDeliveredTo 按 RFC 5322 栈顶优先规则提取可信的投递收件地址：
// Delivered-To > Envelope-To > X-Forwarded-To > X-Original-To，仅取每个头最顶部的第 1 个字段，
// 强制使用 net/mail 结构化解析地址（绝不回退正则），并在传入 trustedHints 时做归属防伪造校验
func ExtractTrustedDeliveredTo(hdr gomail.Header, trustedHints ...string) string {
	trust := parseDeliveredToTrustHints(trustedHints)
	for _, key := range deliveredToHeaderPriority {
		value := firstTopHeaderFieldValue(hdr, key)
		if value == "" {
			continue
		}
		for _, addr := range parseStructuredAddressesStrict(value) {
			if trust.allows(addr) {
				return addr.full
			}
		}
	}
	return ""
}

// extractFallbackRecipient 在标准 To 头缺失或含非标字符解析失败时，按优先级回退提取实际收件子地址（兼容 Catch-All / 密送转发头）
func extractFallbackRecipient(h gomail.Header) string {
	for _, key := range []string{"To", "Delivered-To", "Envelope-To", "X-Forwarded-To", "X-Original-To"} {
		if strings.EqualFold(key, "To") {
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
			continue
		}
		// 信封收件头仅走 net/mail 结构化解析，且仅取栈顶第 1 条字段，不走正则回退
		addrs := parseStructuredAddressesStrict(firstTopHeaderFieldValue(h, key))
		if len(addrs) == 0 {
			continue
		}
		uniq := make([]string, 0, len(addrs))
		for _, a := range addrs {
			uniq = appendUniqueString(uniq, a.full)
		}
		return strings.Join(uniq, ", ")
	}
	return ""
}

var (
	reRawTransferEncoding = regexp.MustCompile(`(?im)^(Content-Transfer-Encoding\s*:\s*)([^\r\n]+)`)
	reHeaderCharsetParam  = regexp.MustCompile(`(?i)charset\s*=\s*["']?([A-Za-z0-9_\-]+)`)
)

func normalizeRawTransferEncoding(raw []byte) []byte {
	return reRawTransferEncoding.ReplaceAllFunc(raw, func(line []byte) []byte {
		colon := bytes.IndexByte(line, ':')
		if colon < 0 {
			return line
		}
		val := strings.TrimSpace(string(line[colon+1:]))
		if idx := strings.IndexAny(val, ";("); idx >= 0 {
			val = val[:idx]
		}
		val = strings.ToLower(strings.Trim(val, " \t\"'`"))
		canon := "8bit"
		switch val {
		case "base64", "base-64":
			canon = "base64"
		case "quoted-printable", "quoted_printable":
			canon = "quoted-printable"
		case "7bit", "7bits":
			canon = "7bit"
		case "binary":
			canon = "binary"
		}
		return append([]byte("Content-Transfer-Encoding: "), []byte(canon)...)
	})
}

func populateLooseHeaderLines(out *ParsedMessage, rawHeader []byte, extraRecipientHints ...string) (transferEnc string, charsetHint string) {
	lines := strings.Split(strings.ReplaceAll(string(rawHeader), "\r\n", "\n"), "\n")
	var unfolded []string
	var rawTo, rawDeliveredTo, rawEnvelopeTo, rawXForwardedTo, rawXOriginalTo string
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			break
		}
		if (strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t")) && len(unfolded) > 0 {
			unfolded[len(unfolded)-1] += " " + strings.TrimSpace(line)
			continue
		}
		unfolded = append(unfolded, line)
	}
	for _, line := range unfolded {
		colon := strings.IndexByte(line, ':')
		if colon <= 0 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(line[:colon]))
		v := strings.TrimSpace(line[colon+1:])
		switch k {
		case "subject":
			if out.Subject == "" {
				out.Subject = decodeFallbackHeader(v)
			}
		case "from":
			if out.FromAddress == "" {
				dec := decodeFallbackHeader(v)
				if m := reFallbackHeaderEmail.FindString(dec); m != "" {
					out.FromAddress = m
					out.FromName = strings.Trim(strings.Replace(dec, m, "", 1), " <>\"'\t")
				} else {
					out.FromAddress = dec
				}
			}
		case "to":
			if rawTo == "" {
				rawTo = v
			}
		case "delivered-to":
			if rawDeliveredTo == "" {
				rawDeliveredTo = v
			}
		case "envelope-to":
			if rawEnvelopeTo == "" {
				rawEnvelopeTo = v
			}
		case "x-forwarded-to":
			if rawXForwardedTo == "" {
				rawXForwardedTo = v
			}
		case "x-original-to":
			if rawXOriginalTo == "" {
				rawXOriginalTo = v
			}
		case "cc":
			if out.CcAddress == "" {
				dec := decodeFallbackHeader(v)
				if matches := dedupeEmailsPreserveCase(reFallbackHeaderEmail.FindAllString(dec, -1)); len(matches) > 0 {
					out.CcAddress = strings.Join(matches, ", ")
				}
			}
		case "reply-to":
			if out.ReplyTo == "" {
				dec := decodeFallbackHeader(v)
				if matches := dedupeEmailsPreserveCase(reFallbackHeaderEmail.FindAllString(dec, -1)); len(matches) > 0 {
					out.ReplyTo = strings.Join(matches, ", ")
				}
			}
		case "in-reply-to":
			if merged := NormalizeMessageIDHeader(out.InReplyTo, v); merged != "" {
				out.InReplyTo = merged
			}
		case "references":
			if merged := NormalizeMessageIDHeader(out.References, v); merged != "" {
				out.References = merged
			}
		case "message-id":
			if out.MessageID == "" {
				out.MessageID = strings.Trim(v, "<> \t")
			}
		case "date":
			if dt, err := netmail.ParseDate(v); err == nil && !dt.IsZero() {
				out.ReceivedAt = dt
			}
		case "content-transfer-encoding":
			if transferEnc == "" {
				transferEnc = v
			}
		case "content-type":
			if charsetHint == "" {
				if m := reHeaderCharsetParam.FindStringSubmatch(v); len(m) == 2 {
					charsetHint = m[1]
				}
			}
		}
	}
	if out.DeliveredTo == "" {
		out.DeliveredTo = extractTrustedDeliveredToFromRawValues(extraRecipientHints, rawDeliveredTo, rawEnvelopeTo, rawXForwardedTo, rawXOriginalTo)
	}
	if out.ToAddress == "" && rawTo != "" {
		dec := decodeFallbackHeader(rawTo)
		if matches := dedupeEmailsPreserveCase(reFallbackHeaderEmail.FindAllString(dec, -1)); len(matches) > 0 {
			out.ToAddress = strings.Join(matches, ", ")
		}
	}
	if out.ToAddress == "" {
		out.ToAddress = extractStructuredRecipientFromRawValues(rawDeliveredTo, rawEnvelopeTo, rawXForwardedTo, rawXOriginalTo)
	}
	return transferEnc, charsetHint
}

func extractStructuredRecipientFromRawValues(values ...string) string {
	for _, raw := range values {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		addrs := parseStructuredAddressesStrict(decodeIfRFC2047(s))
		if len(addrs) == 0 {
			continue
		}
		uniq := make([]string, 0, len(addrs))
		for _, a := range addrs {
			uniq = appendUniqueString(uniq, a.full)
		}
		return strings.Join(uniq, ", ")
	}
	return ""
}

func extractTrustedDeliveredToFromRawValues(hints []string, values ...string) string {
	trust := parseDeliveredToTrustHints(hints)
	for _, raw := range values {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		for _, addr := range parseStructuredAddressesStrict(decodeIfRFC2047(s)) {
			if trust.allows(addr) {
				return addr.full
			}
		}
	}
	return ""
}

func parseFallbackRawMessage(raw []byte, fallbackDate time.Time, extraRecipientHints ...string) *ParsedMessage {
	out := &ParsedMessage{
		ReceivedAt: fallbackDate,
	}
	headerPart := raw
	var bodyPart []byte
	if idx := bytes.Index(raw, []byte("\r\n\r\n")); idx >= 0 {
		headerPart = raw[:idx]
		bodyPart = raw[idx+4:]
	} else if idx := bytes.Index(raw, []byte("\n\n")); idx >= 0 {
		headerPart = raw[:idx]
		bodyPart = raw[idx+2:]
	}
	transferEnc, charsetHint := populateLooseHeaderLines(out, headerPart, extraRecipientHints...)

	decodedBody := bodyPart
	if len(bodyPart) > 0 && transferEnc != "" {
		if dec, err := DecodePartBytes(bodyPart, transferEnc, charsetHint); err == nil && len(dec) > 0 {
			decodedBody = dec
		}
	}

	bodyStr := strings.TrimSpace(decodeBytesWithCharsetHint(decodedBody, charsetHint))
	lowerBody := strings.ToLower(bodyStr)
	if strings.Contains(lowerBody, "<html") || strings.Contains(lowerBody, "<body") || strings.Contains(lowerBody, "<div") || strings.Contains(lowerBody, "<table") {
		out.HTMLBody = bodyStr
		out.TextBody = htmlToPlainSnippet(bodyStr, 0)
	} else {
		out.TextBody = bodyStr
	}
	out.Snippet = buildSnippet(out.TextBody, out.HTMLBody)
	otpHints := make([]string, 0, len(extraRecipientHints)+2)
	otpHints = append(otpHints, extraRecipientHints...)
	otpHints = append(otpHints, out.ToAddress)
	if out.DeliveredTo != "" {
		otpHints = append(otpHints, out.DeliveredTo)
	}
	out.OTPCode = otp.ExtractWithHints(out.Subject, out.TextBody, out.HTMLBody, otpHints...)
	out.VerifyURL = otp.ExtractVerifyURL(out.Subject, out.TextBody, out.HTMLBody)
	return out
}

// enhanceImgAsyncLoading 为邮件正文图片补齐 decoding="async" 与靠后图片 loading="lazy"，防止数十张海外外链图阻塞 WKWebView 首帧绘制
func enhanceImgAsyncLoading(rawHTML string) string {
	idx := 0
	return reImgTag.ReplaceAllStringFunc(rawHTML, func(tag string) string {
		idx++
		lower := strings.ToLower(tag)
		var extra strings.Builder
		if !strings.Contains(lower, "decoding=") {
			extra.WriteString(` decoding="async"`)
		}
		if idx > 4 && !strings.Contains(lower, "loading=") {
			extra.WriteString(` loading="lazy"`)
		}
		if extra.Len() == 0 {
			return tag
		}
		if strings.HasSuffix(tag, "/>") {
			return tag[:len(tag)-2] + extra.String() + "/>"
		}
		return tag[:len(tag)-1] + extra.String() + ">"
	})
}

// adaptHTMLColorsForDarkMode 在不引入 GPU filter:invert 的前提下，仅对 <style>、内联 style 与 bgcolor 做语义亮度重映射，
// 既根治 macOS WKWebView 大面积滤镜纹理超限黑屏，又完整保留图片与品牌按钮原色。
func adaptHTMLColorsForDarkMode(rawHTML string) string {
	return adaptHTMLColorsWithBgContext(rawHTML)
}

func adaptHTMLColorsRegexFallback(rawHTML string) string {
	out := reAttrBgColor.ReplaceAllStringFunc(rawHTML, func(match string) string {
		sub := reAttrBgColor.FindStringSubmatch(match)
		if len(sub) < 4 {
			return match
		}
		if mapped, ok := remapColorForDark(sub[2], true); ok {
			return sub[1] + mapped + sub[3]
		}
		return match
	})

	out = reFontTagAttr.ReplaceAllStringFunc(out, func(fontTag string) string {
		return reAttrFontColor.ReplaceAllStringFunc(fontTag, func(attrMatch string) string {
			sub := reAttrFontColor.FindStringSubmatch(attrMatch)
			if len(sub) < 4 {
				return attrMatch
			}
			if mapped, ok := remapColorForDark(sub[2], false); ok {
				return sub[1] + mapped + sub[3]
			}
			return attrMatch
		})
	})

	out = reStyleBlock.ReplaceAllStringFunc(out, func(match string) string {
		sub := reStyleBlock.FindStringSubmatch(match)
		if len(sub) < 4 {
			return match
		}
		return sub[1] + remapCSSDeclarationsForDark(sub[2]) + sub[3]
	})

	out = reInlineStyleAttr.ReplaceAllStringFunc(out, func(match string) string {
		sub := reInlineStyleAttr.FindStringSubmatch(match)
		if len(sub) < 4 {
			return match
		}
		if strings.HasPrefix(match[len(sub[1]):], `"`) {
			return sub[1] + `"` + remapCSSDeclarationsForDark(sub[2]) + `"`
		}
		return sub[1] + `'` + remapCSSDeclarationsForDark(sub[3]) + `'`
	})

	return out
}

func remapBorderColorForDark(raw string) (string, bool) {
	r, g, b, a, ok := parseSimpleCSSColor(raw)
	if !ok || a < 0.18 {
		return "", false
	}
	maxC := maxInt(r, maxInt(g, b))
	minC := minInt(r, minInt(g, b))
	sat := 0.0
	if maxC > 0 {
		sat = float64(maxC-minC) / float64(maxC)
	}
	lum := (0.299*float64(r) + 0.587*float64(g) + 0.114*float64(b)) / 255.0
	if lum >= 0.75 && sat <= 0.25 {
		return "rgba(148, 163, 184, 0.24)", true
	}
	return "", false
}

func remapPureLightGradientForDark(val string) (string, bool) {
	lower := strings.ToLower(val)
	if !strings.Contains(lower, "gradient(") || strings.Contains(lower, "url(") {
		return "", false
	}
	colorCount := 0
	allLightBg := true
	replaced := reCSSColorToken.ReplaceAllStringFunc(val, func(tok string) string {
		if _, _, _, _, ok := parseSimpleCSSColor(tok); !ok {
			return tok
		}
		colorCount++
		if mapped, ok := remapColorForDark(tok, true); ok {
			return mapped
		}
		allLightBg = false
		return tok
	})
	if colorCount > 0 && allLightBg {
		return replaced, true
	}
	return "", false
}

func remapCSSDeclarationsForDark(cssText string) string {
	return reCSSColorProp.ReplaceAllStringFunc(cssText, func(match string) string {
		sub := reCSSColorProp.FindStringSubmatch(match)
		if len(sub) < 4 {
			return match
		}
		prefix := sub[1]
		prop := strings.ToLower(sub[2])
		rawVal := strings.TrimSpace(sub[3])
		imp := ""
		if strings.HasSuffix(strings.ToLower(rawVal), "!important") {
			imp = " !important"
			rawVal = strings.TrimSpace(rawVal[:len(rawVal)-len("!important")])
		}
		lowerVal := strings.ToLower(rawVal)
		if rawVal == "" {
			return match
		}
		if strings.Contains(lowerVal, "url(") {
			if prop == "background" || prop == "background-image" {
				for _, u := range darkCtxExtractCSSURLs(rawVal) {
					if darkCtxIsLightPaperBgURL(u) {
						return prefix + sub[2] + ": none" + imp
					}
				}
			}
			return match
		}
		if strings.Contains(lowerVal, "gradient(") {
			if prop == "background" || prop == "background-image" {
				if mappedGrad, ok := remapPureLightGradientForDark(rawVal); ok {
					return prefix + sub[2] + ": " + mappedGrad + imp
				}
			}
			return match
		}
		if strings.HasPrefix(prop, "border") {
			if mappedBorder, ok := remapBorderColorForDark(rawVal); ok {
				return prefix + sub[2] + ": " + mappedBorder + imp
			}
			changed := false
			rebuilt := reCSSColorToken.ReplaceAllStringFunc(rawVal, func(tok string) string {
				if m, ok := remapBorderColorForDark(tok); ok {
					changed = true
					return m
				}
				return tok
			})
			if changed {
				return prefix + sub[2] + ": " + rebuilt + imp
			}
			return match
		}
		if prop == "background-image" {
			return match
		}
		isBg := prop == "background" || prop == "background-color"
		// 先整体尝试解析（避免 rgb(255, 255, 255) 中的空格被按复合简写拆断）
		if mapped, ok := remapColorForDark(rawVal, isBg); ok {
			return prefix + sub[2] + ": " + mapped + imp
		}
		// 对于 background 复合简写（如 "#fff no-repeat"），仅替换其中独立的色值 token
		if prop == "background" {
			changed := false
			rebuilt := reCSSColorToken.ReplaceAllStringFunc(rawVal, func(tok string) string {
				if m, ok := remapColorForDark(tok, true); ok {
					changed = true
					return m
				}
				return tok
			})
			if changed {
				return prefix + sub[2] + ": " + rebuilt + imp
			}
		}
		return match
	})
}

func remapColorForDark(raw string, isBackground bool) (string, bool) {
	r, g, b, a, ok := parseSimpleCSSColor(raw)
	if !ok || a < 0.15 {
		return "", false
	}
	maxC := maxInt(r, maxInt(g, b))
	minC := minInt(r, minInt(g, b))
	chroma := maxC - minC
	sat := 0.0
	if maxC > 0 {
		sat = float64(chroma) / float64(maxC)
	}
	lum := (0.299*float64(r) + 0.587*float64(g) + 0.114*float64(b)) / 255.0

	if isBackground {
		if lum >= 0.78 && sat <= 0.25 {
			if lum >= 0.93 {
				return "#1e1e20", true
			}
			return "#262628", true
		}
		return "", false
	}

	if lum <= 0.48 {
		if sat <= 0.24 || (lum <= 0.24 && chroma <= 36) {
			if lum <= 0.28 {
				return "#f2f2f7", true
			}
			return "#d1d1d6", true
		}
		if b > r+25 && b > g+10 && lum <= 0.45 {
			return "#4da3ff", true
		}
	}
	return "", false
}

func parseRGBChannelValue(tok string) (int, bool) {
	t := strings.TrimSpace(tok)
	if strings.HasSuffix(t, "%") {
		pct, err := strconv.ParseFloat(strings.TrimSuffix(t, "%"), 64)
		if err != nil {
			return 0, false
		}
		v := int(pct*2.55 + 0.5)
		if v < 0 {
			v = 0
		} else if v > 255 {
			v = 255
		}
		return v, true
	}
	v, err := strconv.Atoi(t)
	if err != nil {
		return 0, false
	}
	if v < 0 {
		v = 0
	} else if v > 255 {
		v = 255
	}
	return v, true
}

func parseSimpleCSSColor(raw string) (r, g, b int, a float64, ok bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.TrimSuffix(s, "!important")
	s = strings.TrimSpace(s)
	if s == "" || s == "transparent" || s == "inherit" || s == "initial" || s == "unset" || s == "none" || s == "currentcolor" {
		return 0, 0, 0, 0, false
	}
	named := map[string][3]int{
		"white":         {255, 255, 255},
		"whitesmoke":    {245, 245, 245},
		"snow":          {255, 250, 250},
		"ivory":         {255, 255, 240},
		"ghostwhite":    {248, 248, 255},
		"aliceblue":     {240, 248, 255},
		"gainsboro":     {220, 220, 220},
		"lightgray":     {211, 211, 211},
		"lightgrey":     {211, 211, 211},
		"black":         {0, 0, 0},
		"dimgray":       {105, 105, 105},
		"dimgrey":       {105, 105, 105},
		"gray":          {128, 128, 128},
		"grey":          {128, 128, 128},
		"darkgray":      {80, 80, 80},
		"darkslategray": {47, 79, 79},
		"navy":          {0, 0, 128},
		"darkblue":      {0, 0, 139},
		"mediumblue":    {0, 0, 205},
		"blue":          {0, 0, 255},
	}
	if rgb, hit := named[s]; hit {
		return rgb[0], rgb[1], rgb[2], 1.0, true
	}
	if strings.HasPrefix(s, "#") {
		hexStr := s[1:]
		switch len(hexStr) {
		case 3, 4:
			rv, e1 := strconv.ParseInt(string([]byte{hexStr[0], hexStr[0]}), 16, 32)
			gv, e2 := strconv.ParseInt(string([]byte{hexStr[1], hexStr[1]}), 16, 32)
			bv, e3 := strconv.ParseInt(string([]byte{hexStr[2], hexStr[2]}), 16, 32)
			if e1 != nil || e2 != nil || e3 != nil {
				return 0, 0, 0, 0, false
			}
			alpha := 1.0
			if len(hexStr) == 4 {
				if av, e4 := strconv.ParseInt(string([]byte{hexStr[3], hexStr[3]}), 16, 32); e4 == nil {
					alpha = float64(av) / 255.0
				}
			}
			return int(rv), int(gv), int(bv), alpha, true
		case 6, 8:
			rv, e1 := strconv.ParseInt(hexStr[0:2], 16, 32)
			gv, e2 := strconv.ParseInt(hexStr[2:4], 16, 32)
			bv, e3 := strconv.ParseInt(hexStr[4:6], 16, 32)
			if e1 != nil || e2 != nil || e3 != nil {
				return 0, 0, 0, 0, false
			}
			alpha := 1.0
			if len(hexStr) == 8 {
				if av, e4 := strconv.ParseInt(hexStr[6:8], 16, 32); e4 == nil {
					alpha = float64(av) / 255.0
				}
			}
			return int(rv), int(gv), int(bv), alpha, true
		}
		return 0, 0, 0, 0, false
	}
	if (strings.HasPrefix(s, "rgb(") || strings.HasPrefix(s, "rgba(")) && strings.HasSuffix(s, ")") {
		inner := s[strings.IndexByte(s, '(')+1 : len(s)-1]
		inner = strings.ReplaceAll(inner, "/", ",")
		var parts []string
		if strings.Contains(inner, ",") {
			parts = strings.Split(inner, ",")
		} else {
			parts = strings.Fields(inner)
		}
		if len(parts) < 3 {
			return 0, 0, 0, 0, false
		}
		rv, ok1 := parseRGBChannelValue(parts[0])
		gv, ok2 := parseRGBChannelValue(parts[1])
		bv, ok3 := parseRGBChannelValue(parts[2])
		if !ok1 || !ok2 || !ok3 {
			return 0, 0, 0, 0, false
		}
		alpha := 1.0
		if len(parts) >= 4 {
			at := strings.TrimSpace(parts[3])
			if strings.HasSuffix(at, "%") {
				if av, e4 := strconv.ParseFloat(strings.TrimSuffix(at, "%"), 64); e4 == nil {
					alpha = av / 100.0
				}
			} else if av, e4 := strconv.ParseFloat(at, 64); e4 == nil {
				alpha = av
			}
		}
		return rv, gv, bv, alpha, true
	}
	return 0, 0, 0, 0, false
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
