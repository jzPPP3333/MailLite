package server

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
	"golang.org/x/net/html"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/otp"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/translate"
)

const (
	maxEMLOnDemandAttachmentBytes = 15 * 1024 * 1024
	maxBatchDownloadAttachments   = 200
	maxBatchDownloadTotalBytes    = 256 * 1024 * 1024
	maxBatchExportEMLs            = 100
)

func (s *Server) handleListMessages(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	accID, _ := strconv.ParseInt(q.Get("account_id"), 10, 64)
	folderID, _ := strconv.ParseInt(q.Get("folder_id"), 10, 64)
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	items, total, err := s.store.ListMessages(store.MessageQuery{
		AccountID: accID,
		FolderID:  folderID,
		SenderKey: q.Get("sender_key"),
		Filter:    q.Get("filter"),
		Search:    q.Get("search"),
		SortBy:    q.Get("sort"),
		Limit:     limit,
		Offset:    offset,
	})
	if err != nil {
		if errors.Is(err, store.ErrInvalidSearchQuery) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
		"total": total,
	})
}

func (s *Server) handleGetMessage(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的邮件 ID")
		return
	}
	detail, err := s.store.GetMessage(id)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}

	if acc, aErr := s.store.GetAccount(detail.AccountID); aErr == nil && acc != nil {
		detail.AccountProxyMode = acc.ProxyMode
	}
	if r.URL.Query().Get("mark_read") == "1" && !detail.IsRead {
		if targets, mErr := s.store.SetMessagesRead([]int64{id}, true); mErr == nil {
			detail.IsRead = true
			if s.manager != nil {
				s.manager.QueueFlagUpdate(targets, imap.FlagSeen, true)
			}
			s.broadcastCountsAndAccount(detail.AccountID)
		}
	}
	writeJSON(w, http.StatusOK, detail)
}

// handleDiagnoseMessageOTP 对指定原始邮件实时重跑 OTP 分层诊断，返回命中梯队、验证码与排除词（仅本机或已鉴权管理会话可读）
func (s *Server) handleDiagnoseMessageOTP(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "需要本机或口令鉴权后才能诊断邮件验证码")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的邮件 ID")
		return
	}
	detail, err := s.store.GetMessage(id)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	start := time.Now()
	diag := otp.Diagnose(detail.Subject, detail.TextBody, detail.HTMLBody, detail.FromAddress, detail.AccountEmail, detail.ToAddress)
	elapsedUs := time.Since(start).Microseconds()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"message_id":        detail.ID,
		"account_email":     detail.AccountEmail,
		"to_address":        detail.ToAddress,
		"from_address":      detail.FromAddress,
		"stored_otp_code":   detail.OTPCode,
		"stored_verify_url": detail.VerifyURL,
		"elapsed_us":        elapsedUs,
		"diagnosis":         diag,
	})
}

func (s *Server) handleGetMessageHTML(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的邮件 ID")
		return
	}
	detail, err := s.store.GetMessage(id)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}

	renderTarget := detail
	tMode := r.URL.Query().Get("translated")
	if tMode == "1" || tMode == "bilingual" {
		copied := *detail
		if strings.TrimSpace(detail.TranslatedHTML) != "" {
			if tMode == "bilingual" && strings.TrimSpace(detail.HTMLBody) != "" {
				copied.HTMLBody = translate.MergeBilingualHTML(detail.HTMLBody, detail.TranslatedHTML)
			} else {
				copied.HTMLBody = detail.TranslatedHTML
			}
		} else if strings.TrimSpace(detail.TranslatedBody) != "" {
			copied.HTMLBody = ""
			if tMode == "bilingual" && strings.TrimSpace(detail.TextBody) != "" {
				sepTitle := "中文译文"
				if translate.DetectTargetLanguage(detail.Subject, detail.TextBody, detail.HTMLBody) == "en" {
					sepTitle = "English Translation"
				}
				copied.TextBody = detail.TextBody + "\n\n──────── " + sepTitle + " ────────\n\n" + detail.TranslatedBody
			} else {
				copied.TextBody = detail.TranslatedBody
			}
		}
		renderTarget = &copied
	}

	darkMode := r.URL.Query().Get("theme") == "dark"
	// Lite 纯收件版强制严格阻断全部远程图片，忽略任何 remote_img 查询参数与设置项
	remoteMode := mail.RemoteImageStrict
	if !config.IsLite {
		q := r.URL.Query()
		remoteMode = mail.RemoteImageSmart
		switch strings.ToLower(strings.TrimSpace(q.Get("remote_img"))) {
		case "0", "strict":
			remoteMode = mail.RemoteImageStrict
		case "smart":
			remoteMode = mail.RemoteImageSmart
		case "1", "always":
			remoteMode = mail.RemoteImageAlways
		case "proxy":
			remoteMode = mail.RemoteImageProxy
		default:
			if q.Get("block_remote_img") == "1" {
				remoteMode = mail.RemoteImageStrict
			}
		}

		acc, _ := s.store.GetAccount(detail.AccountID)
		if acc != nil && strings.EqualFold(strings.TrimSpace(acc.ProxyMode), "custom") {
			if remoteMode != mail.RemoteImageProxy {
				// 防关联零信任铁律：独立代理邮箱绝不允许浏览器直连外链图片，仅允许 strict 或经账号代理拉取 proxy
				remoteMode = mail.RemoteImageStrict
			}
		}
	}

	opts := mail.SafeHTMLOptions{DarkMode: darkMode, Mode: remoteMode}
	if !config.IsLite && remoteMode == mail.RemoteImageProxy {
		opts.ProxyImageURL = func(rawImageURL string) string {
			if s.redirectSigner == nil {
				return ""
			}
			return s.redirectSigner.SignProxyImageURL(renderTarget.ID, rawImageURL)
		}
	}
	safeDoc, stats := mail.BuildSafeHTMLWithPolicy(renderTarget, opts)
	if config.IsLite && renderTarget.HTMLBody != "" {
		safeDoc = stripRemoteImageAttrs(safeDoc, id)
	}
	if r.URL.Query().Get("desktop_host") == "1" && s.HostBridge() != nil && isLoopbackRequest(r) {
		safeDoc = RewriteExternalLinksForHostRedirect(safeDoc, s.redirectSigner.SignURL)
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("X-MailLite-External-Total", strconv.Itoa(stats.ExternalTotal))
	w.Header().Set("X-MailLite-External-Loaded", strconv.Itoa(stats.ExternalLoaded))
	w.Header().Set("X-MailLite-Trackers-Blocked", strconv.Itoa(stats.TrackersBlocked))
	if stats.ViaAccountProxy {
		w.Header().Set("X-MailLite-Via-Proxy", "1")
	} else {
		w.Header().Set("X-MailLite-Via-Proxy", "0")
	}
	if remoteMode == mail.RemoteImageStrict || remoteMode == mail.RemoteImageProxy {
		// strict/proxy 模式下图片全部为同源/内联或经同源代理，CSP 物理阻断任何浏览器漏网直连外网行为
		w.Header().Set("Content-Security-Policy", "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:;")
	} else {
		// 始终锁定 font-src 为本机与 data:，禁止外链字体下载引发 WKWebView 3 秒 FOIT 黑屏
		w.Header().Set("Content-Security-Policy", "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self' data: https: http:; style-src 'unsafe-inline'; font-src 'self' data:;")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(safeDoc))
}

// 沙箱和原生富文本使用相同的位图类型，避免把可嵌套引用的 SVG 当成普通图片。
var inlineRasterImage = regexp.MustCompile(`(?i)^data:image/(?:png|jpe?g|gif|webp|bmp|x-icon|vnd\.microsoft\.icon)[;,]`)
var mailCSSImage = regexp.MustCompile(`(?i)(?:-webkit-)?image-set\s*\((?:[^()]|\([^()]*\))*\)|\burl\s*\([^)]*\)`)

func isLocalMailImage(value, attachments string) bool {
	if id, ok := strings.CutPrefix(value, attachments); ok {
		n, err := strconv.ParseUint(strings.TrimSuffix(id, "?inline=1"), 10, 63)
		return err == nil && n > 0
	}
	return inlineRasterImage.MatchString(value)
}

func stripRemoteCSSImages(css, attachments string) string {
	return mailCSSImage.ReplaceAllStringFunc(css, func(token string) string {
		fn, args, _ := strings.Cut(token, "(")
		// image-set 可能同时包含本地与外部候选，整组丢弃。
		if strings.EqualFold(strings.TrimSpace(fn), "url") {
			v := strings.Trim(strings.TrimSuffix(args, ")"), " \t\r\n\f'\"")
			if strings.HasPrefix(v, "#") || isLocalMailImage(v, attachments) {
				return token
			}
		}
		return "none"
	})
}

// 共享渲染器按原始字符串过滤 URL。这里再检查浏览器解码后的属性，
// 避免实体编码的 src、混合 srcset 或 SVG 引用残留在 Lite 的沙箱文档中。
func stripRemoteImageAttrs(doc string, messageID int64) string {
	attachments := "/api/messages/" + strconv.FormatInt(messageID, 10) + "/attachments/"
	z := html.NewTokenizer(strings.NewReader(doc))
	var out strings.Builder
	start, offset := 0, 0
	inStyle := false
	for kind := z.Next(); kind != html.ErrorToken; kind = z.Next() {
		pos := offset
		offset += len(z.Raw())
		if inStyle && kind == html.TextToken {
			css := doc[pos:offset]
			if cleaned := stripRemoteCSSImages(css, attachments); cleaned != css {
				out.WriteString(doc[start:pos])
				out.WriteString(cleaned)
				start = offset
			}
		}
		inStyle = false
		if kind != html.StartTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		tag := z.Token()
		inStyle = tag.Data == "style"
		attrs := tag.Attr[:0]
		changed := false
		for _, attr := range tag.Attr {
			switch attr.Key {
			case "style":
				cleaned := stripRemoteCSSImages(attr.Val, attachments)
				changed = changed || cleaned != attr.Val
				attr.Val = cleaned
			case "srcset", "imagesrcset":
				continue
			case "href", "xlink:href":
				if tag.Data != "image" && tag.Data != "feimage" && tag.Data != "use" {
					break
				}
				if strings.HasPrefix(strings.TrimSpace(attr.Val), "#") {
					break
				}
				fallthrough
			case "src", "poster", "background":
				if !isLocalMailImage(strings.TrimSpace(attr.Val), attachments) {
					continue
				}
			}
			attrs = append(attrs, attr)
		}
		if changed || len(attrs) != len(tag.Attr) {
			out.WriteString(doc[start:pos])
			tag.Attr = attrs
			out.WriteString(tag.String())
			start = offset
		}
	}
	if start == 0 {
		return doc
	}
	out.WriteString(doc[start:])
	return out.String()
}

func (s *Server) attachmentsDir() string {
	if s.manager != nil {
		if dir := strings.TrimSpace(s.manager.AttachmentsDir()); dir != "" {
			return dir
		}
	}
	if s.cfg != nil {
		return strings.TrimSpace(s.cfg.AttachmentsDir())
	}
	return ""
}

func (s *Server) isAttachmentPathAllowed(localPath string) bool {
	return mail.IsPathWithinDir(localPath, s.attachmentsDir())
}

func (s *Server) buildMessageEMLBytes(ctx context.Context, id int64) (string, []byte, error) {
	if s.store == nil {
		return "", nil, errors.New("服务存储未就绪")
	}
	detail, err := s.store.GetMessage(id)
	if err != nil {
		return "", nil, err
	}

	var emlAtts []mail.EMLAttachment
	for _, att := range detail.Attachments {
		localPath := att.LocalPath
		if localPath != "" {
			if !s.isAttachmentPathAllowed(localPath) {
				localPath = ""
			} else if st, statErr := os.Stat(localPath); statErr != nil || !st.Mode().IsRegular() {
				localPath = ""
			}
		}
		if localPath == "" && s.manager != nil && att.Size >= 0 && att.Size <= maxEMLOnDemandAttachmentBytes {
			attCopy := att
			if fetched, fErr := s.manager.FetchAttachmentOnDemand(ctx, &attCopy); fErr == nil {
				localPath = fetched
			}
		}
		if localPath == "" || !s.isAttachmentPathAllowed(localPath) {
			continue
		}
		rawBytes, rErr := os.ReadFile(localPath)
		if rErr != nil {
			continue
		}
		emlAtts = append(emlAtts, mail.EMLAttachment{
			Filename:    att.Filename,
			ContentType: att.ContentType,
			ContentID:   att.ContentID,
			IsInline:    att.IsInline,
			Data:        rawBytes,
		})
	}

	rawEML, err := mail.BuildEML(detail, emlAtts)
	if err != nil {
		return "", nil, err
	}
	return fmt.Sprintf("maillite-%d.eml", id), rawEML, nil
}

func (s *Server) handleExportMessageEML(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的邮件 ID")
		return
	}
	filename, rawEML, err := s.buildMessageEMLBytes(r.Context(), id)
	if err != nil {
		if strings.Contains(err.Error(), "不存在") || strings.Contains(strings.ToLower(err.Error()), "no rows") {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	w.Header().Set("Content-Type", "message/rfc822")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename=%q`, filename))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(rawEML)
}

func inferSafeAttachmentContentType(rawContentType, filename string) string {
	rawCT := strings.ToLower(strings.TrimSpace(rawContentType))
	if semi := strings.IndexByte(rawCT, ';'); semi >= 0 {
		rawCT = strings.TrimSpace(rawCT[:semi])
	}
	if rawCT == "video/x-m4v" {
		return "video/mp4"
	}
	if rawCT == "" || rawCT == "application/octet-stream" || rawCT == "binary/octet-stream" {
		switch strings.ToLower(filepath.Ext(strings.TrimSpace(filename))) {
		case ".png":
			return "image/png"
		case ".jpg", ".jpeg":
			return "image/jpeg"
		case ".gif":
			return "image/gif"
		case ".webp":
			return "image/webp"
		case ".bmp":
			return "image/bmp"
		case ".avif":
			return "image/avif"
		case ".ico":
			return "image/x-icon"
		case ".pdf":
			return "application/pdf"
		case ".mp4", ".m4v":
			return "video/mp4"
		case ".webm":
			return "video/webm"
		case ".mov":
			return "video/quicktime"
		case ".ogv":
			return "video/ogg"
		}
	}
	return rawCT
}

func (s *Server) handleDownloadAttachment(w http.ResponseWriter, r *http.Request) {
	msgID, err1 := strconv.ParseInt(r.PathValue("id"), 10, 64)
	attID, err2 := strconv.ParseInt(r.PathValue("attId"), 10, 64)
	if err1 != nil || err2 != nil || msgID <= 0 || attID <= 0 {
		writeError(w, http.StatusBadRequest, "无效的附件参数")
		return
	}

	att, err := s.store.GetAttachment(msgID, attID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}

	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	localPath, err := s.manager.FetchAttachmentOnDemand(r.Context(), att)
	if err != nil {
		if errors.Is(err, mail.ErrAttachmentPathOutsideDir) {
			writeError(w, http.StatusForbidden, "附件路径超出受控目录边界")
			return
		}
		if errors.Is(err, mail.ErrAttachmentTooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, err.Error())
			return
		}
		writeUpstreamError(w, r, err.Error(), err)
		return
	}
	if !s.isAttachmentPathAllowed(localPath) {
		writeError(w, http.StatusForbidden, "附件路径超出受控目录边界")
		return
	}

	f, err := os.Open(localPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "本地附件文件读取失败")
		return
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !info.Mode().IsRegular() {
		writeError(w, http.StatusForbidden, "不支持读取非普通附件文件")
		return
	}

	rawCT := inferSafeAttachmentContentType(att.ContentType, att.Filename)

	safeInlineImage := false
	switch rawCT {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif", "image/x-icon", "image/vnd.microsoft.icon":
		safeInlineImage = true
	}
	safeInlineVideo := false
	switch rawCT {
	case "video/mp4", "video/webm", "video/quicktime", "video/ogg":
		safeInlineVideo = r.URL.Query().Get("inline") == "1"
	}
	safeInlinePDF := rawCT == "application/pdf" && r.URL.Query().Get("inline") == "1"

	dispType := "attachment"
	outCT := "application/octet-stream"
	if safeInlinePDF {
		outCT = "application/pdf"
		dispType = "inline"
	} else if safeInlineVideo {
		outCT = rawCT
		dispType = "inline"
	} else if safeInlineImage {
		outCT = rawCT
		if r.URL.Query().Get("inline") == "1" || att.IsInline {
			dispType = "inline"
		}
	} else if rawCT != "" &&
		!strings.Contains(rawCT, "html") &&
		!strings.Contains(rawCT, "svg") &&
		!strings.Contains(rawCT, "xml") &&
		!strings.Contains(rawCT, "script") {
		outCT = rawCT
	}

	if safeInlinePDF {
		w.Header().Set("Content-Security-Policy", "default-src 'self' blob: data:; object-src 'self' blob:; style-src 'unsafe-inline'; script-src 'none';")
	} else if safeInlineVideo {
		w.Header().Set("Content-Security-Policy", "default-src 'none'; media-src 'self' blob: data:; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self';")
	} else {
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline';")
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", outCT)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(dispType, map[string]string{
		"filename": filepath.Base(att.Filename),
	}))
	http.ServeContent(w, r, att.Filename, info.ModTime(), f)
}

type batchAttachmentItemReq struct {
	MessageID    int64  `json:"message_id"`
	AttachmentID int64  `json:"attachment_id"`
	Filename     string `json:"filename,omitempty"`
}

const maxSanitizedFilenameBytes = 180

func truncateUTF8Bytes(s string, maxBytes int) string {
	if maxBytes <= 0 || s == "" {
		return ""
	}
	if len(s) <= maxBytes {
		return s
	}
	n := 0
	for i, r := range s {
		rLen := utf8.RuneLen(r)
		if i+rLen > maxBytes {
			break
		}
		n = i + rLen
	}
	return s[:n]
}

func isWindowsReservedFilename(name string) bool {
	stem := name
	if dot := strings.IndexByte(stem, '.'); dot >= 0 {
		stem = stem[:dot]
	}
	stem = strings.ToUpper(strings.TrimRight(stem, " ."))
	switch stem {
	case "CON", "PRN", "AUX", "NUL",
		"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		return true
	default:
		return false
	}
}

// SanitizeBatchAttachmentFilename 对批量保存/打包落盘的附件文件名执行跨平台安全清洗：
// 移除路径穿越与非法字符、按 UTF-8 字节预算逐 rune 截断至 <=180 字节、防止 .ext 隐藏名并拦截 Windows 保留设备名。
func SanitizeBatchAttachmentFilename(raw, fallback string) string {
	return sanitizeBatchAttachmentFilename(raw, fallback)
}

func sanitizeBatchAttachmentFilename(raw, fallback string) string {
	s := strings.TrimSpace(raw)
	s = strings.ReplaceAll(s, `\`, "/")
	if s != "" {
		s = filepath.Base(s)
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r < 0x20 || r == 0x7f || r == '/' || r == '\\' || r == ':' || r == '*' || r == '?' || r == '"' || r == '<' || r == '>' || r == '|' {
			continue
		}
		b.WriteRune(r)
	}
	cleaned := strings.Trim(strings.TrimSpace(b.String()), ". ")
	if cleaned == "" {
		return fallback
	}

	truncateToLimit := func(name string, limit int) string {
		if len(name) <= limit {
			return name
		}
		ext := filepath.Ext(name)
		if len(ext) > 20 || len(ext) >= len(name) {
			ext = ""
		}
		base := strings.TrimSuffix(name, ext)
		maxBaseBytes := limit - len(ext)
		if maxBaseBytes < 1 {
			ext = ""
			base = name
			maxBaseBytes = limit
		}
		base = strings.Trim(truncateUTF8Bytes(base, maxBaseBytes), ". ")
		if base == "" {
			return ""
		}
		res := strings.Trim(base+ext, ". ")
		if len(res) > limit {
			res = strings.Trim(truncateUTF8Bytes(res, limit), ". ")
		}
		return res
	}

	cleaned = truncateToLimit(cleaned, maxSanitizedFilenameBytes)
	if cleaned == "" {
		return fallback
	}
	if isWindowsReservedFilename(cleaned) {
		if len(cleaned)+1 > maxSanitizedFilenameBytes {
			cleaned = truncateToLimit(cleaned, maxSanitizedFilenameBytes-1)
			if cleaned == "" {
				return fallback
			}
		}
		cleaned = "_" + cleaned
	}
	return cleaned
}

func dedupeBatchFilename(name string, used map[string]int) string {
	key := strings.ToLower(name)
	if _, exists := used[key]; !exists {
		used[key] = 1
		return name
	}
	ext := filepath.Ext(name)
	base := strings.TrimSuffix(name, ext)
	for seq := used[key] + 1; ; seq++ {
		candidate := fmt.Sprintf("%s (%d)%s", base, seq, ext)
		candKey := strings.ToLower(candidate)
		if _, taken := used[candKey]; !taken {
			used[key] = seq
			used[candKey] = 1
			return candidate
		}
	}
}

func sanitizeBatchArchiveName(raw string, count int) string {
	fallback := fmt.Sprintf("maillite-attachments-%d.zip", count)
	cleaned := sanitizeBatchAttachmentFilename(raw, fallback)
	if !strings.HasSuffix(strings.ToLower(cleaned), ".zip") {
		if len(cleaned)+4 > maxSanitizedFilenameBytes {
			cleaned = strings.Trim(truncateUTF8Bytes(cleaned, maxSanitizedFilenameBytes-4), ". ")
			if cleaned == "" {
				return fallback
			}
		}
		cleaned += ".zip"
	}
	return cleaned
}

func dedupePositiveInt64s(raw []int64) []int64 {
	seen := make(map[int64]struct{}, len(raw))
	out := make([]int64, 0, len(raw))
	for _, id := range raw {
		if id <= 0 {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

func shouldStoreUncompressedInZip(filename string) bool {
	switch strings.ToLower(filepath.Ext(filename)) {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".heic",
		".mp4", ".m4v", ".mov", ".webm", ".ogv", ".mkv",
		".mp3", ".m4a", ".aac", ".ogg", ".opus", ".flac",
		".zip", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".pdf":
		return true
	default:
		return false
	}
}

func dedupeBatchItems(raw []batchAttachmentItemReq) []batchAttachmentItemReq {
	seen := make(map[string]struct{}, len(raw))
	out := make([]batchAttachmentItemReq, 0, len(raw))
	for _, it := range raw {
		if it.MessageID <= 0 || it.AttachmentID <= 0 {
			continue
		}
		key := fmt.Sprintf("%d:%d", it.MessageID, it.AttachmentID)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, it)
	}
	return out
}

func (s *Server) handleBatchDownloadAttachments(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Items       []batchAttachmentItemReq `json:"items"`
		MessageIDs  []int64                  `json:"message_ids"`
		ArchiveName string                   `json:"archive_name"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "无效的批量下载参数") {
		return
	}
	items := dedupeBatchItems(req.Items)
	if len(items) == 0 && len(req.MessageIDs) > 0 {
		msgIDs := dedupePositiveInt64s(req.MessageIDs)
		if len(msgIDs) > maxBatchDownloadAttachments {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("单次最多按 %d 封邮件批量下载附件", maxBatchDownloadAttachments))
			return
		}
		if len(msgIDs) > 0 {
			if s.store == nil || s.manager == nil {
				writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
				return
			}
			atts, err := s.store.ListAttachmentsByMessageIDs(msgIDs)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			if len(atts) == 0 {
				writeError(w, http.StatusNotFound, "所选邮件中没有可下载的附件")
				return
			}
			mapped := make([]batchAttachmentItemReq, 0, len(atts))
			for _, a := range atts {
				mapped = append(mapped, batchAttachmentItemReq{
					MessageID:    a.MessageID,
					AttachmentID: a.ID,
					Filename:     a.Filename,
				})
			}
			items = dedupeBatchItems(mapped)
		}
	}
	if len(items) == 0 {
		writeError(w, http.StatusBadRequest, "请至少选择一个有效附件")
		return
	}
	if len(items) > maxBatchDownloadAttachments {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("单次最多批量下载 %d 个附件", maxBatchDownloadAttachments))
		return
	}
	if s.store == nil || s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}

	type resolvedBatchFile struct {
		zipName   string
		localPath string
		modTime   time.Time
		size      int64
	}

	usedNames := make(map[string]int, len(items))
	resolved := make([]resolvedBatchFile, 0, len(items))
	var totalBytes int64
	skippedCount := 0
	var lastErr error

	for _, item := range items {
		if r.Context().Err() != nil {
			writeError(w, http.StatusRequestTimeout, "请求已取消")
			return
		}
		att, err := s.store.GetAttachment(item.MessageID, item.AttachmentID)
		if err != nil {
			skippedCount++
			lastErr = err
			continue
		}
		localPath, err := s.manager.FetchAttachmentOnDemand(r.Context(), att)
		if err != nil {
			if r.Context().Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				writeError(w, http.StatusRequestTimeout, "请求已取消")
				return
			}
			if errors.Is(err, mail.ErrAttachmentPathOutsideDir) {
				writeError(w, http.StatusForbidden, "附件路径超出受控目录边界")
				return
			}
			if errors.Is(err, mail.ErrAttachmentTooLarge) {
				writeError(w, http.StatusRequestEntityTooLarge, err.Error())
				return
			}
			skippedCount++
			lastErr = err
			continue
		}
		if !s.isAttachmentPathAllowed(localPath) {
			writeError(w, http.StatusForbidden, "附件路径超出受控目录边界")
			return
		}
		info, err := os.Stat(localPath)
		if err != nil || !info.Mode().IsRegular() {
			skippedCount++
			if err != nil {
				lastErr = err
			}
			continue
		}
		if totalBytes+info.Size() > maxBatchDownloadTotalBytes {
			writeError(w, http.StatusRequestEntityTooLarge, "所选附件总大小超过 256MB 打包上限，请分批下载")
			return
		}
		totalBytes += info.Size()

		fallback := fmt.Sprintf("attachment-%d-%d.bin", item.MessageID, item.AttachmentID)
		cleanName := sanitizeBatchAttachmentFilename(att.Filename, fallback)
		uniqueName := dedupeBatchFilename(cleanName, usedNames)
		resolved = append(resolved, resolvedBatchFile{
			zipName:   uniqueName,
			localPath: localPath,
			modTime:   info.ModTime(),
			size:      info.Size(),
		})
	}

	if len(resolved) == 0 {
		msg := "未找到可下载的有效附件"
		if lastErr != nil {
			msg = lastErr.Error()
		}
		writeError(w, http.StatusNotFound, msg)
		return
	}

	archiveName := sanitizeBatchArchiveName(req.ArchiveName, len(resolved))
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{
		"filename": archiveName,
	}))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Batch-Included-Count", strconv.Itoa(len(resolved)))
	w.Header().Set("X-Batch-Skipped-Count", strconv.Itoa(skippedCount))
	w.WriteHeader(http.StatusOK)

	zw := zip.NewWriter(w)
	for _, entry := range resolved {
		if r.Context().Err() != nil {
			return
		}
		f, err := os.Open(entry.localPath)
		if err != nil {
			continue
		}
		hdr := &zip.FileHeader{
			Name:     entry.zipName,
			Modified: entry.modTime,
			Method:   zip.Deflate,
		}
		if shouldStoreUncompressedInZip(entry.zipName) {
			hdr.Method = zip.Store
		}
		entryWriter, err := zw.CreateHeader(hdr)
		if err != nil {
			_ = f.Close()
			return
		}
		written, copyErr := io.Copy(entryWriter, io.LimitReader(f, entry.size+1))
		_ = f.Close()
		if copyErr != nil || written > entry.size {
			return
		}
	}
	_ = zw.Close()
}

// handleBatchExportMessagesEML 按邮件 ID 列表批量导出 .eml 文件为 ZIP 压缩包
func (s *Server) handleBatchExportMessagesEML(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IDs         []int64 `json:"ids"`
		ArchiveName string  `json:"archive_name"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数错误") {
		return
	}
	ids := dedupePositiveInt64s(req.IDs)
	if len(ids) == 0 {
		writeError(w, http.StatusBadRequest, "请至少选择一封有效邮件")
		return
	}
	if len(ids) > maxBatchExportEMLs {
		writeError(w, http.StatusBadRequest, "单次最多批量导出 100 封邮件")
		return
	}
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "服务存储未就绪")
		return
	}

	type batchedEML struct {
		name string
		data []byte
	}
	usedNames := make(map[string]int, len(ids))
	resolved := make([]batchedEML, 0, len(ids))
	var totalBytes int64
	skippedCount := 0
	var lastErr error

	for _, id := range ids {
		if r.Context().Err() != nil {
			writeError(w, http.StatusRequestTimeout, "请求已取消")
			return
		}
		filename, rawEML, err := s.buildMessageEMLBytes(r.Context(), id)
		if err != nil {
			if r.Context().Err() != nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				writeError(w, http.StatusRequestTimeout, "请求已取消")
				return
			}
			skippedCount++
			lastErr = err
			continue
		}
		if totalBytes+int64(len(rawEML)) > maxBatchDownloadTotalBytes {
			writeError(w, http.StatusRequestEntityTooLarge, "所选邮件总大小超过 256MB 打包上限，请分批导出")
			return
		}
		totalBytes += int64(len(rawEML))

		fallback := fmt.Sprintf("maillite-%d.eml", id)
		cleanName := sanitizeBatchAttachmentFilename(filename, fallback)
		if !strings.HasSuffix(strings.ToLower(cleanName), ".eml") {
			cleanName += ".eml"
		}
		uniqueName := dedupeBatchFilename(cleanName, usedNames)
		resolved = append(resolved, batchedEML{name: uniqueName, data: rawEML})
	}
	if len(resolved) == 0 {
		msg := "未找到可导出的有效邮件"
		if lastErr != nil {
			msg = lastErr.Error()
		}
		writeError(w, http.StatusNotFound, msg)
		return
	}

	rawArchiveName := strings.TrimSpace(req.ArchiveName)
	if rawArchiveName == "" {
		rawArchiveName = fmt.Sprintf("maillite-emails-%d.zip", len(resolved))
	}
	archiveName := sanitizeBatchArchiveName(rawArchiveName, len(resolved))
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{
		"filename": archiveName,
	}))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Batch-Included-Count", strconv.Itoa(len(resolved)))
	w.Header().Set("X-Batch-Skipped-Count", strconv.Itoa(skippedCount))
	w.WriteHeader(http.StatusOK)

	zw := zip.NewWriter(w)
	now := time.Now()
	for _, entry := range resolved {
		if r.Context().Err() != nil {
			return
		}
		hdr := &zip.FileHeader{
			Name:     entry.name,
			Modified: now,
			Method:   zip.Deflate,
		}
		entryWriter, err := zw.CreateHeader(hdr)
		if err != nil {
			return
		}
		if _, err := entryWriter.Write(entry.data); err != nil {
			return
		}
	}
	_ = zw.Close()
}

func (s *Server) handleMessageActions(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Action     string   `json:"action"`
		IDs        []int64  `json:"ids"`
		AccountID  int64    `json:"account_id"`
		SenderKey  string   `json:"sender_key"`
		SenderKeys []string `json:"sender_keys"`
		FolderID   int64    `json:"folder_id"`
		Filter     string   `json:"filter"`
		Search     string   `json:"search"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数错误") {
		return
	}

	var (
		targets []store.MessageFlagTarget
		flag    imap.Flag
		addFlag bool
		err     error
	)

	switch req.Action {
	case "mark_read":
		targets, err = s.store.SetMessagesRead(req.IDs, true)
		flag, addFlag = imap.FlagSeen, true
	case "mark_unread":
		targets, err = s.store.SetMessagesRead(req.IDs, false)
		flag, addFlag = imap.FlagSeen, false
	case "star":
		targets, err = s.store.SetMessagesStarred(req.IDs, true)
		flag, addFlag = imap.FlagFlagged, true
	case "unstar":
		targets, err = s.store.SetMessagesStarred(req.IDs, false)
		flag, addFlag = imap.FlagFlagged, false
	case "delete":
		targets, err = s.store.SoftDeleteMessages(req.IDs)
		flag, addFlag = imap.FlagDeleted, true
	case "restore":
		targets, err = s.store.RestoreMessages(req.IDs)
		flag, addFlag = imap.FlagDeleted, false
	case "mark_all_read":
		targets, err = s.store.MarkAllRead(req.AccountID)
		flag, addFlag = imap.FlagSeen, true
	case "mark_spam_read":
		targets, err = s.store.MarkSpamRead(req.AccountID)
		flag, addFlag = imap.FlagSeen, true
	case "mark_sender_read":
		targets, err = s.store.MarkSenderRead(req.SenderKey, req.AccountID)
		flag, addFlag = imap.FlagSeen, true
	case "mark_senders_read":
		targets, err = s.store.MarkSendersRead(req.SenderKeys, req.AccountID)
		flag, addFlag = imap.FlagSeen, true
	case "mark_otp_read":
		targets, err = s.store.MarkOTPRead(req.AccountID)
		flag, addFlag = imap.FlagSeen, true
	case "mark_view_read":
		targets, err = s.store.MarkQueryRead(store.MessageQuery{
			AccountID: req.AccountID,
			FolderID:  req.FolderID,
			SenderKey: req.SenderKey,
			Filter:    req.Filter,
			Search:    req.Search,
		})
		flag, addFlag = imap.FlagSeen, true
	default:
		writeError(w, http.StatusBadRequest, "不支持的操作类型")
		return
	}

	if err != nil {
		if errors.Is(err, store.ErrInvalidSearchQuery) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	if s.manager != nil && len(targets) > 0 {
		s.manager.QueueFlagUpdate(targets, flag, addFlag)
	}

	affectedAccounts := make(map[int64]bool)
	for _, t := range targets {
		affectedAccounts[t.AccountID] = true
	}
	if s.hub != nil {
		for accID := range affectedAccounts {
			if acc, aErr := s.store.GetAccount(accID); aErr == nil {
				if s.manager != nil {
					s.manager.DecorateAccount(acc)
				}
				s.hub.Broadcast("account_updated", acc)
			}
		}
		if counts, cErr := s.store.GetOverviewCounts(); cErr == nil {
			s.hub.Broadcast("overview_counts", counts)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"affected": len(targets),
	})
}
