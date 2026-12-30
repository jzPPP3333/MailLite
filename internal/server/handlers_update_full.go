package server

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/updater"
)

func (s *Server) resolveUpdaterContext(overrideSourceID string) (proxyURL string, src updater.UpdateSource, dataDir string, autoUpdate bool) {
	if s.cfg != nil {
		dataDir = s.cfg.DataDir
	}
	src = updater.BuiltinUpdateSources()[0]
	if s.store == nil {
		return "", src, dataDir, false
	}
	saved, err := s.store.GetSettings()
	if err != nil {
		return "", src, dataDir, false
	}
	proxyURL = mail.ResolveEffectiveProxy("auto_proxy", "", saved.GlobalProxy)
	wantID := strings.TrimSpace(overrideSourceID)
	if wantID == "" {
		wantID = saved.UpdateSourceID
	}
	src = updater.ResolveUpdateSource(wantID, toUpdaterCustomSources(saved.CustomUpdateSources))
	return proxyURL, src, dataDir, saved.AutoUpdate
}

func (s *Server) sanitizeReleaseCheckForClient(r *http.Request, res *updater.ReleaseCheckResult) {
	if res == nil || r == nil || isLoopbackRequest(r) {
		return
	}
	res.AppBundlePath = ""
	res.ExecutablePath = ""
	if res.StagedUpdate != nil {
		copySt := *res.StagedUpdate
		copySt.AssetPath = ""
		res.StagedUpdate = &copySt
	}
}

func (s *Server) handleCheckUpdate(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "检查软件更新") {
		return
	}
	var body struct {
		SourceID string `json:"source_id,omitempty"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &body, true, "无效的检查更新参数") {
		return
	}
	proxyURL, src, dataDir, _ := s.resolveUpdaterContext(body.SourceID)
	res, err := updater.CheckLatestRelease(r.Context(), updater.CheckOptions{
		ProxyURL: proxyURL,
		Source:   src,
		DataDir:  dataDir,
	})
	if err != nil {
		writeUpstreamError(w, r, err.Error(), err)
		return
	}
	s.sanitizeReleaseCheckForClient(r, res)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) makeProgressCallback(mode string, taskToken uint64) func(updater.UpdateProgress) {
	return func(p updater.UpdateProgress) {
		if taskToken != 0 && s.wasUpdateTaskCancelled(taskToken) {
			return
		}
		p.Mode = mode
		p.Active = true
		s.publishUpdateProgress(p)
	}
}

func (s *Server) handleStageUpdate(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "局域网免密访问模式下禁止下载更新包")
		return
	}
	if !s.updating.CompareAndSwap(false, true) {
		writeError(w, http.StatusConflict, "已有更新任务正在进行中，请稍候")
		return
	}
	defer s.updating.Store(false)
	const mode = "stage"
	s.publishUpdateProgress(updater.UpdateProgress{Phase: "checking", Active: true, Mode: mode, Percent: -1})

	var body struct {
		Version  string `json:"version,omitempty"`
		SourceID string `json:"source_id,omitempty"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &body, true, "无效的预下载参数") {
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "error", Active: false, Mode: mode, Error: "无效的预下载参数"})
		return
	}
	if strings.TrimSpace(body.Version) != "" {
		writeError(w, http.StatusBadRequest, "已移除版本回退与指定版本安装，仅支持升级至最新正式版")
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "error", Active: false, Mode: mode, Error: "已移除版本回退与指定版本安装，仅支持升级至最新正式版"})
		return
	}
	proxyURL, src, dataDir, _ := s.resolveUpdaterContext(body.SourceID)
	taskCtx, taskToken, cleanupTask := s.beginUpdateTask(r.Context())
	defer cleanupTask()
	staged, checkRes, err := updater.StageUpdate(taskCtx, updater.ApplyOptions{
		CheckOptions: updater.CheckOptions{
			ProxyURL: proxyURL,
			Source:   src,
			DataDir:  dataDir,
		},
		OnProgress: s.makeProgressCallback(mode, taskToken),
	})
	if err != nil {
		if s.wasUpdateTaskCancelled(taskToken) || errors.Is(err, context.Canceled) {
			s.publishUpdateProgress(updater.UpdateProgress{Phase: "cancelled", Active: false, Cancellable: false, Mode: mode})
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":        true,
				"staged":    false,
				"cancelled": true,
			})
			return
		}
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "error", Active: false, Mode: mode, Error: err.Error()})
		writeUpstreamError(w, r, err.Error(), err)
		return
	}
	if staged != nil {
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "done", Active: false, Mode: mode, Version: staged.Version, Percent: 100})
	} else {
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "idle", Active: false, Mode: mode})
	}
	if staged != nil && s.hub != nil {
		pubStaged := *staged
		pubStaged.AssetPath = ""
		s.hub.Broadcast("update_staged", &pubStaged)
	}
	respStaged := staged
	if respStaged != nil && !isLoopbackRequest(r) {
		cp := *respStaged
		cp.AssetPath = ""
		respStaged = &cp
	}
	latestVer := ""
	if checkRes != nil {
		latestVer = checkRes.LatestVersion
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"staged":         respStaged != nil,
		"latest_version": latestVer,
		"staged_update":  respStaged,
	})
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
	const mode = "apply"
	s.publishUpdateProgress(updater.UpdateProgress{Phase: "checking", Active: true, Mode: mode, Percent: -1})

	var body struct {
		Version  string `json:"version,omitempty"`
		SourceID string `json:"source_id,omitempty"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &body, true, "无效的升级参数") {
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "error", Active: false, Mode: mode, Error: "无效的升级参数"})
		return
	}
	if strings.TrimSpace(body.Version) != "" {
		writeError(w, http.StatusBadRequest, "已移除版本回退与指定版本安装，仅支持升级至最新正式版")
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "error", Active: false, Mode: mode, Error: "已移除版本回退与指定版本安装，仅支持升级至最新正式版"})
		return
	}
	proxyURL, src, dataDir, _ := s.resolveUpdaterContext(body.SourceID)
	taskCtx, taskToken, cleanupTask := s.beginUpdateTask(r.Context())
	defer cleanupTask()

	res, err := updater.ApplySelfUpdate(taskCtx, updater.ApplyOptions{
		CheckOptions: updater.CheckOptions{
			ProxyURL: proxyURL,
			Source:   src,
			DataDir:  dataDir,
		},
		OnProgress: s.makeProgressCallback(mode, taskToken),
	})
	if err != nil {
		if s.wasUpdateTaskCancelled(taskToken) || errors.Is(err, context.Canceled) {
			s.publishUpdateProgress(updater.UpdateProgress{Phase: "cancelled", Active: false, Cancellable: false, Mode: mode})
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":         true,
				"updated":    false,
				"cancelled":  true,
				"restarting": false,
			})
			return
		}
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "error", Active: false, Mode: mode, Error: err.Error()})
		writeUpstreamError(w, r, err.Error(), err)
		return
	}

	restarting := res.HasUpdate && s.restartFn != nil
	if restarting {
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "restarting", Active: true, Mode: mode, Version: res.LatestVersion, Percent: 100})
	} else {
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "done", Active: false, Mode: mode, Version: res.LatestVersion, Percent: 100})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"updated":        res.HasUpdate,
		"latest_version": res.LatestVersion,
		"restarting":     restarting,
		"install_method": res.InstallMethod,
	})
	if flusher, ok := w.(http.Flusher); ok {
		flusher.Flush()
	}

	if restarting {
		s.restartFn()
	}
}

// StartAutoUpdater 按用户持久化开关决定是否启动后台自动检查与预下载守护（默认关闭，绝不静默联网）
func (s *Server) StartAutoUpdater() {
	s.autoUpdateMu.Lock()
	s.autoUpdateStopped = false
	s.autoUpdateMu.Unlock()
	s.startAutoUpdaterWithDelay(45 * time.Second)
}

func (s *Server) reloadAutoUpdater() {
	s.startAutoUpdaterWithDelay(10 * time.Second)
}

// StopAutoUpdater 停止后台自动更新检查协程
func (s *Server) StopAutoUpdater() {
	s.autoUpdateMu.Lock()
	s.autoUpdateStopped = true
	cancel := s.autoUpdateCancel
	s.autoUpdateCancel = nil
	s.autoUpdateMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

const (
	autoUpdateCheckInterval = 1 * time.Hour
	autoUpdateRetryInterval = 10 * time.Minute
)

func (s *Server) startAutoUpdaterWithDelay(initialDelay time.Duration) {
	if s.store == nil || s.cfg == nil || strings.TrimSpace(s.cfg.DataDir) == "" {
		s.autoUpdateMu.Lock()
		oldCancel := s.autoUpdateCancel
		s.autoUpdateCancel = nil
		s.autoUpdateMu.Unlock()
		if oldCancel != nil {
			oldCancel()
		}
		return
	}
	_, _, _, enabled := s.resolveUpdaterContext("")
	rt := updater.DetectRuntimeEnv()

	s.autoUpdateMu.Lock()
	oldCancel := s.autoUpdateCancel
	s.autoUpdateCancel = nil
	if s.autoUpdateStopped || !enabled || !rt.CanSelfUpdate {
		s.autoUpdateMu.Unlock()
		if oldCancel != nil {
			oldCancel()
		}
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.autoUpdateCancel = cancel
	s.autoUpdateMu.Unlock()

	if oldCancel != nil {
		oldCancel()
	}

	obs.GoCritical(nil, "auto_update_loop", func() {
		timer := time.NewTimer(initialDelay)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
				if s.runAutoUpdateCycle(ctx) {
					timer.Reset(autoUpdateCheckInterval)
				} else {
					timer.Reset(autoUpdateRetryInterval)
				}
			}
		}
	})
}

func (s *Server) runAutoUpdateCycle(ctx context.Context) bool {
	proxyURL, src, dataDir, enabled := s.resolveUpdaterContext("")
	if !enabled || strings.TrimSpace(dataDir) == "" {
		return true
	}
	if !s.updating.CompareAndSwap(false, true) {
		return true
	}
	defer s.updating.Store(false)
	const mode = "auto"
	s.publishUpdateProgress(updater.UpdateProgress{Phase: "checking", Active: true, Mode: mode, Percent: -1})

	taskCtx, taskToken, cleanupTask := s.beginUpdateTask(ctx)
	defer cleanupTask()
	staged, checkRes, err := updater.StageUpdate(taskCtx, updater.ApplyOptions{
		CheckOptions: updater.CheckOptions{
			ProxyURL: proxyURL,
			Source:   src,
			DataDir:  dataDir,
		},
		OnProgress: s.makeProgressCallback(mode, taskToken),
	})
	if err != nil {
		if s.wasUpdateTaskCancelled(taskToken) || errors.Is(err, context.Canceled) {
			s.publishUpdateProgress(updater.UpdateProgress{Phase: "cancelled", Active: false, Cancellable: false, Mode: mode})
			return ctx.Err() == nil
		}
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "error", Active: false, Mode: mode, Error: err.Error()})
		log.Printf("[updater] 后台自动检查/预下载更新失败（源: %s），%v 后重试: %v", src.Name, autoUpdateRetryInterval, err)
		return false
	}
	if staged != nil && checkRes != nil && checkRes.HasUpdate {
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "done", Active: false, Mode: mode, Version: staged.Version, Percent: 100})
		log.Printf("[updater] 已后台下载并验签新版本 %s（源: %s），将在下次启动时自动安装", staged.Version, src.Name)
		if s.hub != nil {
			pubStaged := *staged
			pubStaged.AssetPath = ""
			s.hub.Broadcast("update_staged", &pubStaged)
		}
	} else {
		s.publishUpdateProgress(updater.UpdateProgress{Phase: "idle", Active: false, Mode: mode})
	}
	return true
}
