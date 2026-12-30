package server

import (
	"net/http"
	"strings"
	"time"

	"mailbox-hub/internal/store"
	"mailbox-hub/internal/updater"
)

func toUpdaterCustomSources(saved []store.CustomUpdateSource) []updater.UpdateSource {
	if len(saved) == 0 {
		return nil
	}
	out := make([]updater.UpdateSource, 0, len(saved))
	for _, s := range saved {
		out = append(out, updater.UpdateSource{
			ID:      s.ID,
			Name:    s.Name,
			BaseURL: s.BaseURL,
			Builtin: false,
		})
	}
	return out
}

func toStoreCustomSources(cleaned []updater.UpdateSource) []store.CustomUpdateSource {
	if len(cleaned) == 0 {
		return nil
	}
	out := make([]store.CustomUpdateSource, 0, len(cleaned))
	for _, s := range cleaned {
		out = append(out, store.CustomUpdateSource{
			ID:      s.ID,
			Name:    s.Name,
			BaseURL: s.BaseURL,
		})
	}
	return out
}

func (s *Server) currentUpdateProgress() updater.UpdateProgress {
	s.updateProgressMu.RLock()
	p := s.updateProgress
	s.updateProgressMu.RUnlock()
	if p.Phase == "" {
		p.Phase = "idle"
	}
	return p
}

func (s *Server) publishUpdateProgress(p updater.UpdateProgress) {
	if p.UpdatedAt == "" {
		p.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	s.updateProgressMu.Lock()
	s.updateProgress = p
	s.updateProgressMu.Unlock()
	if s.hub != nil {
		s.hub.Broadcast("update_progress", p)
	}
}

func (s *Server) handleGetUpdateProgress(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.currentUpdateProgress())
}

func (s *Server) buildUpdateConfigPayload(r *http.Request, cfg store.SystemSettings) map[string]any {
	rt := updater.DetectRuntimeEnv()
	custom := toUpdaterCustomSources(cfg.CustomUpdateSources)
	sources := updater.MergeUpdateSources(custom)
	activeSrc := updater.ResolveUpdateSource(cfg.UpdateSourceID, custom)

	autoUpdate := cfg.AutoUpdate

	var staged *updater.StagedUpdateInfo
	if s.cfg != nil && strings.TrimSpace(s.cfg.DataDir) != "" {
		if st := updater.ReadStagedUpdate(s.cfg.DataDir); st != nil {
			if strings.EqualFold(st.Edition, rt.Edition) && updater.CompareSemVer(rt.CurrentVersion, st.Version) < 0 {
				copySt := *st
				if r != nil && !isLoopbackRequest(r) {
					copySt.AssetPath = ""
				}
				staged = &copySt
			}
		}
	}

	if r != nil && !isLoopbackRequest(r) {
		rt.AppBundlePath = ""
		rt.ExecutablePath = ""
	}

	return map[string]any{
		"runtime":         rt,
		"source_id":       activeSrc.ID,
		"sources":         sources,
		"auto_update":     autoUpdate,
		"can_auto_update": rt.CanSelfUpdate,
		"staged_update":   staged,
		"progress":        s.currentUpdateProgress(),
	}
}

func (s *Server) handleGetUpdateConfig(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取软件更新配置失败")
		return
	}
	writeJSON(w, http.StatusOK, s.buildUpdateConfigPayload(r, cfg))
}

func (s *Server) handleSaveUpdateConfig(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "修改软件更新与下载源配置") {
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}

	var req struct {
		SourceID      *string                 `json:"source_id,omitempty"`
		CustomSources *[]updater.UpdateSource `json:"custom_sources,omitempty"`
		AutoUpdate    *bool                   `json:"auto_update,omitempty"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "无效的更新配置 JSON") {
		return
	}

	if req.CustomSources != nil {
		cleaned, vErr := updater.SanitizeCustomSources(*req.CustomSources, false)
		if vErr != nil {
			writeError(w, http.StatusBadRequest, vErr.Error())
			return
		}
		cfg.CustomUpdateSources = toStoreCustomSources(cleaned)
	}

	merged := updater.MergeUpdateSources(toUpdaterCustomSources(cfg.CustomUpdateSources))
	if req.SourceID != nil {
		wantID := strings.TrimSpace(*req.SourceID)
		if wantID == "" {
			wantID = updater.SourceIDGitHub
		}
		found := false
		for _, src := range merged {
			if src.ID == wantID {
				found = true
				break
			}
		}
		if !found {
			writeError(w, http.StatusBadRequest, "所选下载源不存在，请重新选择")
			return
		}
		cfg.UpdateSourceID = wantID
	} else {
		// 若删除了当前正在使用的自定义源，自动回退至 GitHub 官方源
		active := updater.ResolveUpdateSource(cfg.UpdateSourceID, toUpdaterCustomSources(cfg.CustomUpdateSources))
		cfg.UpdateSourceID = active.ID
	}

	if req.AutoUpdate != nil {
		cfg.AutoUpdate = *req.AutoUpdate
	}

	if err := s.store.SaveSettings(cfg); err != nil {
		writeError(w, http.StatusInternalServerError, "保存软件更新配置失败: "+err.Error())
		return
	}

	s.reloadAutoUpdater()
	writeJSON(w, http.StatusOK, s.buildUpdateConfigPayload(r, cfg))
}
