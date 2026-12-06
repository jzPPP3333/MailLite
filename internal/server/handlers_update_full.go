//go:build !lite

package server

import (
	"net/http"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/updater"
)

func (s *Server) resolveUpdaterProxy() string {
	if s.store == nil {
		return ""
	}
	saved, err := s.store.GetSettings()
	if err != nil {
		return ""
	}
	return mail.ResolveEffectiveProxy("auto_proxy", "", saved.GlobalProxy)
}

func (s *Server) handleCheckUpdate(w http.ResponseWriter, r *http.Request) {
	res, err := updater.CheckLatestRelease(r.Context(), updater.CheckOptions{
		ProxyURL: s.resolveUpdaterProxy(),
	})
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleApplyUpdate(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "局域网免密访问模式下禁止执行系统级自更新")
		return
	}
	if !s.updating.CompareAndSwap(false, true) {
		writeError(w, http.StatusConflict, "已有更新任务正在进行中，请稍候")
		return
	}
	defer s.updating.Store(false)

	res, err := updater.ApplySelfUpdate(r.Context(), updater.ApplyOptions{
		CheckOptions: updater.CheckOptions{
			ProxyURL: s.resolveUpdaterProxy(),
		},
	})
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}

	restarting := res.HasUpdate && s.restartFn != nil
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"updated":        res.HasUpdate,
		"latest_version": res.LatestVersion,
		"restarting":     restarting,
	})
	if flusher, ok := w.(http.Flusher); ok {
		flusher.Flush()
	}

	if restarting {
		s.restartFn()
	}
}
