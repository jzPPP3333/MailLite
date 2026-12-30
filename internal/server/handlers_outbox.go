//go:build !lite

package server

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/store"
)

func (s *Server) handleEnqueueOutbox(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "发送外部邮件") {
		return
	}
	var in mail.EnqueueOutboxInput
	if !decodeJSONRequest(w, r, 30*1024*1024, &in, false, "发信参数解析失败或附件超出限制") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	summary, err := s.manager.EnqueueOutbox(r.Context(), in)
	if err != nil {
		writeError(w, http.StatusBadRequest, mail.SanitizeSensitiveError(err))
		return
	}
	writeJSON(w, http.StatusAccepted, summary)
}

func (s *Server) handleCancelOutbox(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "撤回待发邮件") {
		return
	}
	id, err := strconv.ParseInt(strings.TrimSpace(r.PathValue("id")), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的待发邮件 ID")
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	canceled, currentStatus, err := s.manager.CancelOutbox(id)
	if err != nil {
		if errors.Is(err, store.ErrOutboxNotFound) {
			writeError(w, http.StatusNotFound, "待发邮件不存在")
			return
		}
		writeError(w, http.StatusInternalServerError, mail.SanitizeSensitiveError(err))
		return
	}
	if canceled {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": "canceled"})
		return
	}
	writeJSON(w, http.StatusConflict, map[string]any{
		"ok":     false,
		"status": currentStatus,
		"error":  "邮件已投递或正在投递，无法撤回",
	})
}

func (s *Server) handleListOutbox(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "数据库尚未就绪")
		return
	}
	statusFilter := strings.TrimSpace(r.URL.Query().Get("status"))
	if statusFilter == "" {
		statusFilter = "pending,failed"
	}
	limit := 100
	if rawLimit := strings.TrimSpace(r.URL.Query().Get("limit")); rawLimit != "" {
		if parsed, err := strconv.Atoi(rawLimit); err == nil && parsed > 0 {
			limit = parsed
		}
	}
	list, err := s.store.ListOutboxItems(statusFilter, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, mail.SanitizeSensitiveError(err))
		return
	}
	if list == nil {
		list = []store.OutboxItemSummary{}
	}
	writeJSON(w, http.StatusOK, list)
}
