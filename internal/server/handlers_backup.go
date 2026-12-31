package server

import (
	"crypto/subtle"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/updater"
)

const maxBackupImportBodyBytes = 8 << 20 // 8MB，足以承载数千邮箱与分组加密备份包并防止超大请求体耗尽内存

type backupGuardStatus struct {
	IsLoopback     bool   `json:"is_loopback"`
	ExportAllowed  bool   `json:"export_allowed"`
	ImportAllowed  bool   `json:"import_allowed"`
	ReauthRequired bool   `json:"reauth_required"`
	NeedPIN        bool   `json:"need_pin"`
	NeedTOTP       bool   `json:"need_totp"`
	DenyReason     string `json:"deny_reason,omitempty"`
}

func (s *Server) isPureLoopbackBackupRequest(r *http.Request) bool {
	if s.cfg != nil && s.cfg.RequireAuth {
		return false
	}
	if !isLoopbackRequest(r) {
		return false
	}
	return r.Host == "" || isAllowedLoopbackHost(r.Host)
}

func (s *Server) inspectBackupGuard(r *http.Request) (backupGuardStatus, store.SystemSettings, error) {
	if s.store == nil {
		return backupGuardStatus{}, store.SystemSettings{}, errors.New("数据存储尚未就绪")
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		return backupGuardStatus{}, store.SystemSettings{}, err
	}
	if s.isPureLoopbackBackupRequest(r) {
		return backupGuardStatus{
			IsLoopback:     true,
			ExportAllowed:  true,
			ImportAllowed:  true,
			ReauthRequired: false,
			NeedPIN:        false,
			NeedTOTP:       false,
		}, cfg, nil
	}

	hasPIN := strings.TrimSpace(cfg.AccessPIN) != ""
	needTOTP := isTOTPRequired(cfg)
	isSSO := s.isForwardAuthAuthenticated(r)
	if isSSO && !hasPIN && !needTOTP {
		return backupGuardStatus{
			IsLoopback:     false,
			ExportAllowed:  true,
			ImportAllowed:  true,
			ReauthRequired: false,
			NeedPIN:        false,
			NeedTOTP:       false,
		}, cfg, nil
	}
	if !hasPIN && !needTOTP {
		return backupGuardStatus{
			IsLoopback:     false,
			ExportAllowed:  false,
			ImportAllowed:  false,
			ReauthRequired: true,
			NeedPIN:        false,
			NeedTOTP:       false,
			DenyReason:     "局域网免密访问模式下禁止导出或导入邮箱加密备份包，请在本机客户端操作或先在「设置 → 安全与 API」中配置访问口令 / 2FA",
		}, cfg, nil
	}

	return backupGuardStatus{
		IsLoopback:     false,
		ExportAllowed:  true,
		ImportAllowed:  hasPIN || s.cfg.RequireAuth || isSSO || s.hasValidAuthCookie(r, cfg),
		ReauthRequired: true,
		NeedPIN:        hasPIN,
		NeedTOTP:       needTOTP,
	}, cfg, nil
}

func (s *Server) handleBackupGuard(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	guard, _, err := s.inspectBackupGuard(r)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取安全配置失败")
		return
	}
	writeJSON(w, http.StatusOK, guard)
}

func (s *Server) verifyBackupExportAuth(w http.ResponseWriter, r *http.Request, inputPIN, inputTOTP string) bool {
	guard, cfg, err := s.inspectBackupGuard(r)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取安全配置失败")
		return false
	}
	if guard.IsLoopback {
		return true
	}
	if !guard.ExportAllowed {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error":          guard.DenyReason,
			"export_allowed": false,
		})
		return false
	}
	if !s.hasValidAuthCookie(r, cfg) && !s.isForwardAuthAuthenticated(r) {
		writeError(w, http.StatusUnauthorized, "未登录或会话已过期，请先重新登录")
		return false
	}
	if !guard.ReauthRequired {
		return true
	}

	ip := s.clientIP(r)
	if ok, wait := s.checkAuthRateLimit(ip); !ok {
		writeError(w, http.StatusTooManyRequests, fmt.Sprintf("验证连续错误过多，请 %d 分钟后再试（也可在本机「设置」中解除冷却）", int(wait.Minutes())+1))
		return false
	}

	if guard.NeedPIN {
		expectedPIN := strings.TrimSpace(cfg.AccessPIN)
		trimmedPIN := strings.TrimSpace(inputPIN)
		if trimmedPIN == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error":           "导出敏感凭证需二次验证访问口令",
				"reauth_required": true,
				"need_pin":        guard.NeedPIN,
				"need_totp":       guard.NeedTOTP,
			})
			return false
		}
		if subtle.ConstantTimeCompare([]byte(trimmedPIN), []byte(expectedPIN)) != 1 {
			locked, remaining, wait := s.recordAuthFailure(ip, "backup-pin:"+trimmedPIN)
			if locked {
				writeError(w, http.StatusTooManyRequests, fmt.Sprintf("验证连续错误已达 5 次，请 %d 分钟后再试", int(wait.Minutes())))
				return false
			}
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error":           fmt.Sprintf("访问口令不正确（还可尝试 %d 次）", remaining),
				"reauth_required": true,
				"need_pin":        guard.NeedPIN,
				"need_totp":       guard.NeedTOTP,
			})
			return false
		}
	}

	if guard.NeedTOTP {
		trimmedTOTP := strings.TrimSpace(inputTOTP)
		if trimmedTOTP == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error":           "导出敏感凭证需输入 6 位 2FA 动态验证码",
				"reauth_required": true,
				"need_pin":        guard.NeedPIN,
				"need_totp":       guard.NeedTOTP,
			})
			return false
		}
		if !crypto.VerifyTOTP(cfg.TOTPSecret, trimmedTOTP, time.Now()) {
			locked, remaining, wait := s.recordAuthFailure(ip, "backup-totp:"+trimmedTOTP)
			if locked {
				writeError(w, http.StatusTooManyRequests, fmt.Sprintf("动态验证码连续错误已达 5 次，请 %d 分钟后再试", int(wait.Minutes())))
				return false
			}
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error":           fmt.Sprintf("6 位动态验证码不正确或已过期（还可尝试 %d 次）", remaining),
				"reauth_required": true,
				"need_pin":        guard.NeedPIN,
				"need_totp":       guard.NeedTOTP,
			})
			return false
		}
	}

	s.recordAuthSuccess(ip)
	return true
}

func (s *Server) handleExportAccountsBackup(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	var req struct {
		Passphrase string  `json:"passphrase"`
		AccountIDs []int64 `json:"account_ids,omitempty"`
		AuthPIN    string  `json:"auth_pin,omitempty"`
		TOTPCode   string  `json:"totp_code,omitempty"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数格式错误") {
		return
	}
	if !s.verifyBackupExportAuth(w, r, req.AuthPIN, req.TOTPCode) {
		return
	}

	appVer := updater.NormalizeTag(config.Version)
	envelopeBytes, summary, err := s.store.ExportEncryptedBackup(req.Passphrase, appVer, req.AccountIDs)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	filename := fmt.Sprintf("maillite-backup-%s.mlbak", time.Now().Format("20060102-150405"))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"filename":      filename,
		"account_count": summary.AccountCount,
		"folder_count":  summary.FolderCount,
		"exported_at":   summary.ExportedAt,
		"backup_data":   string(envelopeBytes),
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

func (s *Server) requireBackupImportAuth(w http.ResponseWriter, r *http.Request) bool {
	if s.isPureLoopbackBackupRequest(r) {
		return true
	}
	if s.isForwardAuthAuthenticated(r) {
		return true
	}
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "数据存储尚未就绪")
		return false
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取安全配置失败")
		return false
	}
	hasPIN := strings.TrimSpace(cfg.AccessPIN) != ""
	needTOTP := isTOTPRequired(cfg)
	if !hasPIN && !needTOTP {
		writeError(w, http.StatusForbidden, "局域网免密访问模式下禁止导入邮箱加密备份包，请先在本机「设置」中设置访问口令或启用 2FA")
		return false
	}
	if !s.hasValidAuthCookie(r, cfg) {
		writeError(w, http.StatusUnauthorized, "需要登录验证后才可导入加密备份包")
		return false
	}
	return true
}

func (s *Server) handleImportAccountsBackup(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	if !s.requireBackupImportAuth(w, r) {
		return
	}

	var req struct {
		BackupData       string `json:"backup_data"`
		Passphrase       string `json:"passphrase"`
		ConflictMode     string `json:"conflict_mode"`
		IncludeTGFolders *bool  `json:"include_tg_folders,omitempty"`
		DryRun           bool   `json:"dry_run,omitempty"`
	}
	if !decodeJSONRequest(w, r, maxBackupImportBodyBytes, &req, false, "请求参数格式错误") {
		return
	}
	if strings.TrimSpace(req.BackupData) == "" {
		writeError(w, http.StatusBadRequest, "请选择有效的加密备份包文件 (.mlbak)")
		return
	}

	includeFolders := true
	if req.IncludeTGFolders != nil {
		includeFolders = *req.IncludeTGFolders
	}

	result, err := s.store.ImportEncryptedBackup([]byte(req.BackupData), req.Passphrase, store.BackupImportOptions{
		ConflictMode:     req.ConflictMode,
		IncludeTGFolders: includeFolders,
		DryRun:           req.DryRun,
	})

	if !req.DryRun && result != nil && len(result.TouchedAccountIDs) > 0 {
		var reloadIDs []int64
		for _, accID := range result.TouchedAccountIDs {
			if acc, gErr := s.store.GetAccount(accID); gErr == nil && acc != nil {
				if s.manager != nil {
					s.manager.DecorateAccount(acc)
					reloadIDs = append(reloadIDs, acc.ID)
				}
				if s.hub != nil {
					s.hub.Broadcast("account_updated", acc)
				}
			}
		}
		if s.manager != nil && len(reloadIDs) > 0 {
			mgr := s.manager
			ids := reloadIDs
			obs.Go(nil, "backup_reload_accounts", func() {
				sem := make(chan struct{}, 4)
				for _, id := range ids {
					sem <- struct{}{}
					targetID := id
					obs.Go(nil, "backup_reload_account", func() {
						defer func() { <-sem }()
						mgr.ReloadAccount(targetID)
					})
				}
			})
		}
		if s.hub != nil {
			if counts, cErr := s.store.GetOverviewCounts(); cErr == nil {
				s.hub.Broadcast("overview_counts", counts)
			}
		}
	}

	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	writeJSON(w, http.StatusOK, result)
}
