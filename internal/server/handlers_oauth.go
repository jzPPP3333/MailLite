package server

import (
	"net/http"
	"strings"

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
	flowID := strings.TrimSpace(r.PathValue("id"))
	if flowID == "" {
		writeError(w, http.StatusBadRequest, "缺少授权会话 ID")
		return
	}
	var body struct {
		CallbackURLOrCode string `json:"callback_url_or_code"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &body, false, "请求参数格式错误") {
		return
	}
	if strings.TrimSpace(body.CallbackURLOrCode) == "" {
		writeError(w, http.StatusBadRequest, "请粘贴浏览器回调地址或授权码")
		return
	}
	snap, err := s.manager.CompleteOutlookAuthCodeCallback(r.Context(), flowID, body.CallbackURLOrCode)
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

func (s *Server) handleStartGoogleOAuth(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "发起 Google OAuth2 授权") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	var in mail.StartGoogleAuthInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	snap, err := s.manager.StartGoogleOAuthFlow(r.Context(), in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleGetGoogleOAuthFlow(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "查询 Google OAuth2 授权状态") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	snap, err := s.manager.GetGoogleOAuthFlow(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleCompleteGoogleOAuthCallback(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "提交 Google OAuth2 授权回调") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	flowID := strings.TrimSpace(r.PathValue("id"))
	if flowID == "" {
		writeError(w, http.StatusBadRequest, "缺少授权会话 ID")
		return
	}
	var body struct {
		CallbackURLOrCode string `json:"callback_url_or_code"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &body, false, "请求参数格式错误") {
		return
	}
	if strings.TrimSpace(body.CallbackURLOrCode) == "" {
		writeError(w, http.StatusBadRequest, "请粘贴浏览器回调地址或授权码")
		return
	}
	snap, err := s.manager.CompleteGoogleAuthCodeCallback(r.Context(), flowID, body.CallbackURLOrCode)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleCancelGoogleOAuthFlow(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "取消 Google OAuth2 授权") {
		return
	}
	if s.manager != nil {
		s.manager.CancelGoogleOAuthFlow(r.PathValue("id"))
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
