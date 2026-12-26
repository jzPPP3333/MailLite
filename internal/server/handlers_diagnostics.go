package server

import (
	"net/http"
	"strings"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/updater"
)

// handleSystemDiagnosticsLog 返回本地生成、二次脱敏的诊断日志包，供用户附带至官方反馈邮箱。
func (s *Server) handleSystemDiagnosticsLog(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "查看诊断日志") {
		return
	}
	version := updater.NormalizeTag(config.Version)
	dataDir := ""
	if s.cfg != nil {
		dataDir = s.cfg.DataDir
	}
	accountCount := 0
	if s.store != nil {
		if accs, err := s.store.ListAccounts(); err == nil {
			accountCount = len(accs)
		}
	}
	mode := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("mode")))
	switch mode {
	case "", "recent", "errors", "selected":
	default:
		mode = "recent"
	}
	eventsRaw := strings.TrimSpace(r.URL.Query().Get("events"))
	var eventIDs []string
	if eventsRaw != "" {
		for _, part := range strings.Split(eventsRaw, ",") {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				eventIDs = append(eventIDs, trimmed)
			}
		}
	}
	requestID := strings.TrimSpace(r.URL.Query().Get("request_id"))
	bundle := obs.BuildDiagnosticBundle(obs.DiagnosticOptions{
		DataDir:      dataDir,
		Version:      strings.TrimSpace(version),
		AccountCount: accountCount,
		Mode:         mode,
		EventIDs:     eventIDs,
		RequestID:    requestID,
	})
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, bundle)
}
