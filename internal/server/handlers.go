package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/updater"
)

const (
	defaultMaxJSONBodyBytes = 1 << 20 // 1MB，防止超大 JSON 请求体内存耗尽
	maxBatchImportLines     = 200     // 单次批量导入账号最大有效行数
)

// decodeJSONRequest 为 JSON 请求体施加大小限制并解码；失败时已自动写入对应 HTTP 错误响应
func decodeJSONRequest(w http.ResponseWriter, r *http.Request, maxBytes int64, dst any, allowEmpty bool, badReqMsg string) bool {
	if r.Body == nil {
		if allowEmpty {
			return true
		}
		writeError(w, http.StatusBadRequest, badReqMsg)
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	err := json.NewDecoder(r.Body).Decode(dst)
	if err == nil {
		return true
	}
	if allowEmpty && errors.Is(err, io.EOF) {
		return true
	}
	var maxErr *http.MaxBytesError
	if errors.As(err, &maxErr) {
		writeError(w, http.StatusRequestEntityTooLarge, "请求体超出大小限制")
		return false
	}
	writeError(w, http.StatusBadRequest, badReqMsg)
	return false
}

// requireRemoteAdminAuth 在 AllowLAN 未设置访问口令 PIN 的模式下，拒绝非回环来源的高危管理/探测写操作
func (s *Server) requireRemoteAdminAuth(w http.ResponseWriter, r *http.Request, actionDesc string) bool {
	if s.cfg.RequireAuth || isLoopbackRequest(r) || s.isForwardAuthAuthenticated(r) {
		return true
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取安全配置失败")
		return false
	}
	// 与主路由鉴权口径保持一致：仅开启 2FA（无 PIN）时也应校验已登录 Cookie，而不是误判为局域网免密直接 403
	if strings.TrimSpace(cfg.AccessPIN) == "" && !isTOTPRequired(cfg) {
		writeError(w, http.StatusForbidden, fmt.Sprintf("局域网免密访问模式下禁止%s，请先在本机「设置」中设置访问口令 (PIN)", actionDesc))
		return false
	}
	if !s.hasValidAuthCookie(r, cfg) {
		writeError(w, http.StatusUnauthorized, "需要输入访问口令")
		return false
	}
	return true
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	resp := map[string]any{
		"ok":      true,
		"app":     "maillite",
		"service": "mailbox-hub",
		"edition": config.Edition,
		"version": updater.NormalizeTag(config.Version),
		"time":    time.Now(),
	}
	// 仅对本机回环请求暴露数据目录、端口与宿主状态，供桌面端启动前执行「同目录智能附着探测」
	if isLoopbackRequest(r) && s.cfg != nil {
		resp["port"] = s.cfg.Port
		resp["data_dir"] = s.cfg.DataDir
		resp["desktop_managed"] = s.cfg.DesktopManaged
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleSystemVersion(w http.ResponseWriter, r *http.Request) {
	rt := updater.DetectRuntimeEnv()
	if r != nil && !isLoopbackRequest(r) {
		rt.AppBundlePath = ""
		rt.ExecutablePath = ""
	}
	writeJSON(w, http.StatusOK, rt)
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	counts, err := s.store.GetOverviewCounts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	accounts, err := s.store.ListAccounts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if accounts == nil {
		accounts = []store.Account{}
	}
	if s.manager != nil {
		s.manager.DecorateAccounts(accounts)
	}
	resp := map[string]any{
		"counts":   counts,
		"accounts": accounts,
	}
	if r != nil {
		if rawAccID := strings.TrimSpace(r.URL.Query().Get("account_id")); rawAccID != "" {
			if parsedAccID, parseErr := strconv.ParseInt(rawAccID, 10, 64); parseErr == nil && parsedAccID > 0 {
				if scopedCounts, scopedErr := s.store.GetOverviewCountsByAccount(parsedAccID); scopedErr == nil {
					resp["scoped_counts"] = scopedCounts
					resp["scoped_account_id"] = parsedAccID
				}
			}
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleSSE(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "当前连接不支持流式推送")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	ch, unsubscribe := s.hub.Subscribe()
	defer unsubscribe()
	releaseWatcher := s.acquireSSEWatermarkWatcher()
	defer releaseWatcher()
	if r.URL.Query().Get("client") == "desktop_host" && isLoopbackRequest(r) {
		untrack := s.hub.TrackDesktopClient()
		defer untrack()
	}

	// 连接建立时同步已知最高邮件 ID 水位并发送一次全局统计快照
	if maxID, mErr := s.store.MaxMessageID(); mErr == nil {
		s.hub.SeedMaxMessageID(maxID)
	}
	if counts, err := s.store.GetOverviewCounts(); err == nil {
		initBytes, _ := json.Marshal(notify.Event{Type: "overview_counts", Payload: counts})
		_, _ = fmt.Fprintf(w, "data: %s\n\n", initBytes)
		flusher.Flush()
	}

	pingTicker := time.NewTicker(20 * time.Second)
	defer pingTicker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case msg, open := <-ch:
			if !open {
				return
			}
			_, _ = fmt.Fprintf(w, "data: %s\n\n", msg)
			flusher.Flush()
		case <-pingTicker.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) handleSetPowerMode(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "切换系统运行模式") {
		return
	}
	var req struct {
		Mode string `json:"mode"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求体格式错误，需提供 mode 字段") {
		return
	}
	mode, err := mail.NormalizePowerMode(req.Mode)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.manager != nil {
		if err := s.manager.SetPowerMode(mode); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	s.NotifyPowerModeChanged()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"mode": mode,
	})
}

func (s *Server) reconcileExternalNewMessages() {
	if s.store == nil || s.hub == nil || s.hub.IsSilentIngestActive() {
		return
	}
	curMax, err := s.store.MaxMessageID()
	if err != nil {
		return
	}
	seenMax := s.hub.LastBroadcastMessageID()
	if curMax <= seenMax {
		return
	}
	items, err := s.store.ListMessagesAfterID(seenMax, 50)
	if s.hub.IsSilentIngestActive() {
		return
	}
	if err != nil || len(items) == 0 {
		s.hub.SeedMaxMessageID(curMax)
		return
	}
	touchedAccounts := make(map[int64]struct{})
	for _, item := range items {
		s.hub.Broadcast("new_message", item)
		if item.AccountID > 0 {
			touchedAccounts[item.AccountID] = struct{}{}
		}
	}
	if counts, cErr := s.store.GetOverviewCounts(); cErr == nil {
		s.hub.Broadcast("overview_counts", counts)
	}
	for accID := range touchedAccounts {
		if acc, aErr := s.store.GetAccount(accID); aErr == nil {
			if s.manager != nil {
				s.manager.DecorateAccount(acc)
			}
			s.hub.Broadcast("account_updated", acc)
		}
	}
}

func (s *Server) broadcastCountsAndAccount(accountID int64) {
	if s.hub == nil {
		return
	}
	if acc, err := s.store.GetAccount(accountID); err == nil {
		if s.manager != nil {
			s.manager.DecorateAccount(acc)
		}
		s.hub.Broadcast("account_updated", acc)
	}
	if counts, err := s.store.GetOverviewCounts(); err == nil {
		s.hub.Broadcast("overview_counts", counts)
	}
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

const statusClientClosedRequest = 499

func isClientCanceledRequest(r *http.Request, err error) bool {
	return r != nil && err != nil && errors.Is(r.Context().Err(), context.Canceled)
}

// writeUpstreamError 在客户端主动关闭/卸载窗口取消请求时返回 499，避免误判为 502 服务端错误污染诊断日志。
func writeUpstreamError(w http.ResponseWriter, r *http.Request, msg string, err error) {
	if isClientCanceledRequest(r, err) {
		writeError(w, statusClientClosedRequest, "客户端已取消请求")
		return
	}
	writeError(w, http.StatusBadGateway, msg)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	if status >= http.StatusInternalServerError {
		obs.RecordServerError(w, status, msg)
		payload := map[string]any{"error": msg}
		if reqID := obs.RequestIDFromWriter(w); reqID != "" {
			payload["request_id"] = reqID
		}
		writeJSON(w, status, payload)
		return
	}
	writeJSON(w, status, map[string]any{
		"error": msg,
	})
}
