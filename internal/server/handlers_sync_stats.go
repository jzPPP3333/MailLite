//go:build lite

package server

import (
	"net/http"

	"mailbox-hub/internal/mail"
)

// handleSystemSyncStats 返回各账号同步健康指标（仅本机回环或管理员会话可读）
func (s *Server) handleSystemSyncStats(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "需要本机回环或管理员鉴权后才能查看同步指标")
		return
	}
	accounts := []mail.AccountSyncStats{}
	if s.manager != nil {
		accounts = s.manager.Stats()
		if accounts == nil {
			accounts = []mail.AccountSyncStats{}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"accounts": accounts,
	})
}
