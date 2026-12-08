package server

import (
	"net/http"

	"mailbox-hub/internal/mail"
)

func (s *Server) handleStartOutlookOAuth(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "发起 Outlook OAuth2 授权") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	var in mail.StartOutlookAuthInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	snap, err := s.manager.StartOutlookOAuthFlow(r.Context(), in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleGetOutlookOAuthFlow(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "查询 Outlook OAuth2 授权状态") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	snap, err := s.manager.GetOutlookOAuthFlow(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleCompleteOutlookOAuthCallback(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "提交 Outlook OAuth2 授权回调") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	var body struct {
		CallbackURLOrCode string `json:"callback_url_or_code"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &body, false, "请求参数格式错误") {
		return
	}
	snap, err := s.manager.CompleteOutlookAuthCodeCallback(r.Context(), r.PathValue("id"), body.CallbackURLOrCode)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleCancelOutlookOAuthFlow(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "取消 Outlook OAuth2 授权") {
		return
	}
	if s.manager != nil {
		s.manager.CancelOutlookOAuthFlow(r.PathValue("id"))
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
