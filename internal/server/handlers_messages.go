package server

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/emersion/go-imap/v2"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/translate"
)

const maxEMLOnDemandAttachmentBytes = 15 * 1024 * 1024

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
		Limit:     limit,
		Offset:    offset,
	})
	if err != nil {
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
	// 默认放行外链图片与字体渲染；仅在显式请求 ?remote_img=0 或 ?block_remote_img=1 时拦截
	allowRemoteImg := r.URL.Query().Get("remote_img") != "0" && r.URL.Query().Get("block_remote_img") != "1"
	safeDoc := mail.BuildSafeHTMLWithOptions(renderTarget, darkMode, allowRemoteImg)
	if r.URL.Query().Get("desktop_host") == "1" && s.HostBridge() != nil && isLoopbackRequest(r) {
		safeDoc = RewriteExternalLinksForHostRedirect(safeDoc, s.redirectSigner.SignURL)
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if allowRemoteImg {
		// 始终锁定 font-src 为本机与 data:，禁止外链字体下载引发 WKWebView 3 秒 FOIT 黑屏
		w.Header().Set("Content-Security-Policy", "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self' data: https: http:; style-src 'unsafe-inline'; font-src 'self' data:;")
	} else {
		// 按需阻断外链追踪像素与远程字体加载
		w.Header().Set("Content-Security-Policy", "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:;")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(safeDoc))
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
		writeError(w, http.StatusBadGateway, err.Error())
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

func (s *Server) handleMessageActions(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Action    string  `json:"action"`
		IDs       []int64 `json:"ids"`
		AccountID int64   `json:"account_id"`
		SenderKey string  `json:"sender_key"`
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
	case "mark_otp_read":
		targets, err = s.store.MarkOTPRead(req.AccountID)
		flag, addFlag = imap.FlagSeen, true
	default:
		writeError(w, http.StatusBadRequest, "不支持的操作类型")
		return
	}

	if err != nil {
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
