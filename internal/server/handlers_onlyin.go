//go:build lite

package server

import (
	"fmt"
	"net/http"
	"strconv"
	"time"

	"mailbox-hub/internal/otp"
)

// registerOnlyInRoutes 注册仅 MailLite OnlyIn 纯收件轨道提供的接口（Full 完整版编译期不注册、不暴露）
func (s *Server) registerOnlyInRoutes() {
	s.mux.HandleFunc("GET /api/system/sync-stats", s.handleSystemSyncStats)
	s.mux.HandleFunc("POST /api/accounts/backup/export-plaintext", s.handleExportAccountsPlaintext)
	s.mux.HandleFunc("POST /api/accounts/{id}/otp-burst", s.handleAccountOTPBurst)
	s.mux.HandleFunc("GET /api/messages/{id}/otp-diagnose", s.handleDiagnoseMessageOTP)
}

// handleAccountOTPBurst 为指定账号手动激活 OTP 突发热窗，加速垃圾箱探活与 IDLE 心跳感知验证码到达
func (s *Server) handleAccountOTPBurst(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	if !s.requireRemoteAdminAuth(w, r, "激活接码快巡") {
		return
	}
	var req struct {
		DurationSec int `json:"duration_sec,omitempty"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, true, "请求参数格式错误") {
		return
	}
	const (
		defaultBurstSec = 90
		minBurstSec     = 15
		maxBurstSec     = 180
	)
	durSec := defaultBurstSec
	if req.DurationSec > 0 {
		durSec = req.DurationSec
		if durSec < minBurstSec {
			durSec = minBurstSec
		} else if durSec > maxBurstSec {
			durSec = maxBurstSec
		}
	}
	acc, gErr := s.store.GetAccount(id)
	if gErr != nil || acc == nil {
		writeError(w, http.StatusNotFound, "账号不存在")
		return
	}
	dur := time.Duration(durSec) * time.Second
	activated := false
	if s.manager != nil {
		activated = s.manager.ActivateOTPBurst(id, dur)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"account_id":   id,
		"duration_sec": int(dur.Seconds()),
		"activated":    activated,
	})
}

// handleExportAccountsPlaintext 受控导出明文账号凭据（仅本机回环直连或原生 TLS 连接，且复用既有 BackupGuard 二次鉴权）
func (s *Server) handleExportAccountsPlaintext(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	if !(r.TLS != nil || (isLoopbackRequest(r) && !hasProxyForwardHeaders(r))) {
		writeError(w, http.StatusForbidden, "局域网明文 HTTP 禁止导出明文账号凭据，请在本机客户端操作或改用加密备份包")
		return
	}
	var req struct {
		AccountIDs []int64 `json:"account_ids,omitempty"`
		AuthPIN    string  `json:"auth_pin,omitempty"`
		TOTPCode   string  `json:"totp_code,omitempty"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, true, "请求参数格式错误") {
		return
	}
	if !s.verifyBackupExportAuth(w, r, req.AuthPIN, req.TOTPCode) {
		return
	}
	content, count, err := s.store.ExportPlaintextAccounts(req.AccountIDs)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	filename := fmt.Sprintf("maillite-accounts-%s.txt", time.Now().Format("20060102-150405"))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"filename":      filename,
		"format":        "email----password----refresh_token----client_id",
		"account_count": count,
		"content":       content,
	})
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
