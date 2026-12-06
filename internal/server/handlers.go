package server

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/service"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/translate"
	"mailbox-hub/internal/updater"
)

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": "mailbox-hub",
		"edition": config.Edition,
		"version": updater.NormalizeTag(config.Version),
		"time":    time.Now(),
	})
}

func (s *Server) handleSystemVersion(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, updater.DetectRuntimeEnv())
}

func (s *Server) handlePresets(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, mail.AllPresets())
}

func (s *Server) handleOverview(w http.ResponseWriter, _ *http.Request) {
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
	writeJSON(w, http.StatusOK, map[string]any{
		"counts":   counts,
		"accounts": accounts,
	})
}

func (s *Server) handleSSE(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "当前连接不支持流式推送")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	ch, unsubscribe := s.hub.Subscribe()
	defer unsubscribe()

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
	// 轻量级数据库新邮件水位自愈巡检（防止多实例共享同一 SQLite 抢占游标导致当前实例漏推 SSE）
	dbSyncTicker := time.NewTicker(1500 * time.Millisecond)
	defer dbSyncTicker.Stop()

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
		case <-dbSyncTicker.C:
			s.reconcileExternalNewMessages()
		case <-pingTicker.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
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

func maskAPIToken(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if len(s) > 10 {
		return s[:6] + "****" + s[len(s)-4:]
	}
	return "****"
}

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	barkMasked := notify.MaskBarkTarget(cfg.BarkURL)
	tgMasked := notify.MaskBotToken(cfg.TGBotToken)
	apiMasked := maskAPIToken(cfg.APIToken)
	// 脱敏敏感口令与推送/API/TOTP Key，留空不修改
	cfg.BarkURL = ""
	cfg.TGBotToken = ""
	cfg.APIToken = ""
	cfg.TOTPSecret = ""
	dataDir := s.cfg.DataDir
	if s.cfg.RequireAuth || !isLoopbackRequest(r) {
		cfg.AccessPIN = ""
		dataDir = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"settings":            cfg,
		"bark_url_masked":     barkMasked,
		"tg_bot_token_masked": tgMasked,
		"api_token_masked":    apiMasked,
		"system_proxy":        mail.ReadSystemProxy(),
		"data_dir":            dataDir,
		"lan_urls":            discoverLANURLs(s.cfg.Port),
		"is_loopback":         isLoopbackRequest(r) && !s.cfg.RequireAuth,
		"require_auth":        s.cfg.RequireAuth,
		"locked_auth_ips":     s.LockedAuthIPCount(),
		"platform":            runtime.GOOS,
		"edition":             config.Edition,
	})
}

func (s *Server) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	oldCfg, _ := s.store.GetSettings()

	var next store.SystemSettings
	if err := json.NewDecoder(r.Body).Decode(&next); err != nil {
		writeError(w, http.StatusBadRequest, "无效的配置 JSON")
		return
	}
	next.AccessPIN = strings.TrimSpace(next.AccessPIN)
	next.BarkURL = strings.TrimSpace(next.BarkURL)
	next.PublicURL = strings.TrimSpace(next.PublicURL)
	next.TGBotToken = strings.TrimSpace(next.TGBotToken)
	next.TGChatID = strings.TrimSpace(next.TGChatID)

	if config.IsLite {
		next.BarkEnabled = false
		next.BarkURL = ""
		next.TGBotEnabled = false
		next.TGBotToken = ""
		next.AutoPretranslate = false
		next.DisableOnlineTranslate = true
	} else {
		if next.BarkURL == "" {
			next.BarkURL = oldCfg.BarkURL
		} else if next.BarkURL == "CLEAR" {
			next.BarkURL = ""
		} else {
			if _, _, bErr := notify.ParseBarkTarget(next.BarkURL); bErr != nil {
				writeError(w, http.StatusBadRequest, bErr.Error())
				return
			}
		}

		if next.TGBotToken == "" {
			next.TGBotToken = oldCfg.TGBotToken
		} else if next.TGBotToken == "CLEAR" {
			next.TGBotToken = ""
		}
	}
	// APIToken、TOTP 与会话纪元仅通过各自独立的校验端点变更，此处保持原值
	next.APIToken = oldCfg.APIToken
	next.TOTPEnabled = oldCfg.TOTPEnabled
	next.TOTPSecret = oldCfg.TOTPSecret
	next.SessionEpoch = oldCfg.SessionEpoch
	if next.SessionEpoch <= 0 {
		next.SessionEpoch = 1
	}

	if s.cfg.RequireAuth {
		if next.AccessPIN == "" {
			next.AccessPIN = oldCfg.AccessPIN
		} else if next.AccessPIN != oldCfg.AccessPIN {
			next.SessionEpoch++
			s.issueAuthCookie(w, r, next)
		}
	} else if !isLoopbackRequest(r) {
		next.AllowLAN = oldCfg.AllowLAN
		next.AccessPIN = oldCfg.AccessPIN
		if strings.TrimSpace(oldCfg.AccessPIN) == "" {
			next.GlobalProxy = oldCfg.GlobalProxy
			next.BarkURL = oldCfg.BarkURL
			next.BarkEnabled = oldCfg.BarkEnabled
			next.TGBotToken = oldCfg.TGBotToken
			next.TGChatID = oldCfg.TGChatID
			next.TGBotEnabled = oldCfg.TGBotEnabled
		}
	} else if next.AccessPIN != oldCfg.AccessPIN {
		next.SessionEpoch++
	}
	next.GlobalProxy = mail.NormalizeProxyURL(next.GlobalProxy)
	if err := s.store.SaveSettings(next); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if isLoopbackRequest(r) || s.cfg.RequireAuth {
		s.ClearAuthLocks()
	}

	if oldCfg.GlobalProxy != next.GlobalProxy {
		go s.manager.ReloadAll()
	}
	if s.tgPoller != nil && (oldCfg.TGBotEnabled != next.TGBotEnabled ||
		oldCfg.TGBotToken != next.TGBotToken ||
		oldCfg.TGChatID != next.TGChatID ||
		oldCfg.GlobalProxy != next.GlobalProxy) {
		go s.tgPoller.Reload()
	}

	barkMasked := notify.MaskBarkTarget(next.BarkURL)
	tgMasked := notify.MaskBotToken(next.TGBotToken)
	apiMasked := maskAPIToken(next.APIToken)
	respCfg := next
	respCfg.BarkURL = ""
	respCfg.TGBotToken = ""
	respCfg.APIToken = ""
	respCfg.TOTPSecret = ""
	if s.cfg.RequireAuth || !isLoopbackRequest(r) {
		respCfg.AccessPIN = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"settings":            respCfg,
		"bark_url_masked":     barkMasked,
		"tg_bot_token_masked": tgMasked,
		"api_token_masked":    apiMasked,
		"locked_auth_ips":     s.LockedAuthIPCount(),
		"lan_urls":            discoverLANURLs(s.cfg.Port),
	})
}

func (s *Server) handleUnlockAuth(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth {
		writeError(w, http.StatusForbidden, "仅允许在管理端解除登录冷却锁定")
		return
	}
	cleared := s.ClearAuthLocks()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"cleared":         cleared,
		"locked_auth_ips": 0,
	})
}

func (s *Server) handleLANAuth(w http.ResponseWriter, r *http.Request) {
	ip := s.clientIP(r)
	if ok, wait := s.checkAuthRateLimit(ip); !ok {
		writeError(w, http.StatusTooManyRequests, fmt.Sprintf("验证连续错误过多，请 %d 分钟后再试（也可在管理端本机「设置」中一键解除冷却）", int(wait.Minutes())+1))
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	var body struct {
		PIN      string `json:"pin"`
		TOTPCode string `json:"totp_code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	cfg, _ := s.store.GetSettings()
	pin := strings.TrimSpace(cfg.AccessPIN)
	inputPIN := strings.TrimSpace(body.PIN)
	if pin != "" && subtle.ConstantTimeCompare([]byte(inputPIN), []byte(pin)) != 1 {
		locked, remaining, wait := s.recordAuthFailure(ip, "pin:"+inputPIN)
		if locked {
			writeError(w, http.StatusTooManyRequests, fmt.Sprintf("验证连续错误已达 5 次，请 %d 分钟后再试（也可在管理端本机「设置」中一键解除冷却）", int(wait.Minutes())))
			return
		}
		writeError(w, http.StatusUnauthorized, fmt.Sprintf("访问口令不正确（还可尝试 %d 次，可点右侧「显示」核对输入）", remaining))
		return
	}
	if cfg.TOTPEnabled && cfg.TOTPSecret != "" {
		inputTOTP := strings.TrimSpace(body.TOTPCode)
		if !crypto.VerifyTOTP(cfg.TOTPSecret, inputTOTP, time.Now()) {
			locked, remaining, wait := s.recordAuthFailure(ip, "totp:"+inputTOTP)
			if locked {
				writeError(w, http.StatusTooManyRequests, fmt.Sprintf("动态验证码连续错误已达 5 次，请 %d 分钟后再试（也可在管理端本机「设置」中一键解除冷却）", int(wait.Minutes())))
				return
			}
			writeError(w, http.StatusUnauthorized, fmt.Sprintf("6 位动态验证码不正确或已过期（还可尝试 %d 次）", remaining))
			return
		}
	}
	s.recordAuthSuccess(ip)
	if pin != "" || cfg.TOTPEnabled {
		s.issueAuthCookie(w, r, cfg)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) issueAuthCookie(w http.ResponseWriter, r *http.Request, cfg store.SystemSettings) {
	isHTTPS := isForwardedHTTPS(r)
	http.SetCookie(w, &http.Cookie{
		Name:     "mh_lan_auth",
		Value:    s.computeAuthCookieToken(cfg),
		Path:     "/",
		MaxAge:   30 * 86400,
		HttpOnly: true,
		Secure:   isHTTPS,
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) handleTOTPSetup(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth {
		writeError(w, http.StatusForbidden, "仅允许在管理端配置两步验证")
		return
	}
	secret, err := crypto.GenerateTOTPSecret()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	label := strings.TrimSpace(r.Host)
	if h, _, splitErr := net.SplitHostPort(label); splitErr == nil && h != "" {
		label = h
	}
	if label == "" || label == "127.0.0.1" || label == "localhost" {
		label = "Admin"
	}
	uri := crypto.BuildOTPAuthURI(secret, label)
	qrSVG, _ := RenderQRSVG(uri)
	writeJSON(w, http.StatusOK, map[string]any{
		"secret":      secret,
		"otpauth_uri": uri,
		"qr_svg":      qrSVG,
	})
}

func (s *Server) handleTOTPEnable(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth {
		writeError(w, http.StatusForbidden, "仅允许在管理端开启两步验证")
		return
	}
	var req struct {
		Secret string `json:"secret"`
		Code   string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "参数错误")
		return
	}
	secret := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(req.Secret), " ", ""))
	if !crypto.VerifyTOTP(secret, req.Code, time.Now()) {
		writeError(w, http.StatusBadRequest, "6 位动态验证码不匹配，请核对手机验证器上的最新数字")
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	cfg.TOTPSecret = secret
	cfg.TOTPEnabled = true
	cfg.SessionEpoch++
	if err := s.store.SaveSettings(cfg); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if s.cfg.RequireAuth {
		s.issueAuthCookie(w, r, cfg)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "totp_enabled": true})
}

func (s *Server) handleTOTPDisable(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth {
		writeError(w, http.StatusForbidden, "仅允许在管理端关闭两步验证")
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	cfg.TOTPEnabled = false
	cfg.TOTPSecret = ""
	cfg.SessionEpoch++
	if err := s.store.SaveSettings(cfg); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if s.cfg.RequireAuth && strings.TrimSpace(cfg.AccessPIN) != "" {
		s.issueAuthCookie(w, r, cfg)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "totp_enabled": false})
}

func (s *Server) handleDetectProxies(w http.ResponseWriter, r *http.Request) {
	candidates := mail.DetectLocalProxies(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"candidates": candidates,
	})
}

func (s *Server) handleTestNotification(w http.ResponseWriter, _ *http.Request) {
	cfg, _ := s.store.GetSettings()
	notify.SendDesktopNotifications([]store.MessageSummary{
		{
			AccountEmail: "demo@gmail.com",
			FromName:     "MailLite",
			Subject:      "macOS 原生桌面通知与验证码提醒已就绪",
			OTPCode:      "884820",
		},
	}, cfg.NotifySound, false)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleServiceStatus(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, service.GetStatus())
}

func (s *Server) handleServiceToggle(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "局域网免密访问模式下禁止修改本机后台常驻服务")
		return
	}
	var body struct {
		Enable bool `json:"enable"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数错误")
		return
	}
	var err error
	if body.Enable {
		err = service.Install(s.cfg.Port, s.cfg.DataDir)
	} else {
		err = service.Uninstall()
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, service.GetStatus())
}

func (s *Server) handleListAccounts(w http.ResponseWriter, _ *http.Request) {
	list, err := s.store.ListAccounts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.Account{}
	}
	if s.manager != nil {
		s.manager.DecorateAccounts(list)
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateAccount(w http.ResponseWriter, r *http.Request) {
	var in store.AccountInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数格式错误")
		return
	}
	applyPresetDefaults(&in)

	acc, err := s.store.CreateAccount(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	go s.manager.ReloadAccount(acc.ID)
	s.hub.Broadcast("account_updated", acc)
	writeJSON(w, http.StatusCreated, acc)
}

var reBatchSplit = regexp.MustCompile(`(?:\s*----\s*|\s*\|\s*|\s*,\s*|\t+|\s{2,})`)

func (s *Server) handleBatchImportAccounts(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Lines             string `json:"lines"`
		InitialFetchLimit int    `json:"initial_fetch_limit"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数格式错误")
		return
	}
	if req.InitialFetchLimit == 0 {
		req.InitialFetchLimit = 50
	} else if req.InitialFetchLimit < 0 {
		req.InitialFetchLimit = store.FullSyncFetchLimit
	}

	type itemFailure struct {
		Line  string `json:"line"`
		Error string `json:"error"`
	}
	var created []store.Account
	var failed []itemFailure

	for _, rawLine := range strings.Split(req.Lines, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}

		email, secret := parseBatchLine(line)
		if email == "" || secret == "" {
			failed = append(failed, itemFailure{
				Line:  maskBatchLine(line),
				Error: "无法识别「邮箱 + 密码/授权码」格式",
			})
			continue
		}

		in := store.AccountInput{
			Email:             email,
			Password:          secret,
			InitialFetchLimit: req.InitialFetchLimit,
		}
		applyPresetDefaults(&in)

		acc, err := s.store.CreateAccount(in)
		if err != nil {
			failed = append(failed, itemFailure{
				Line:  email,
				Error: err.Error(),
			})
			continue
		}
		created = append(created, *acc)
		go s.manager.ReloadAccount(acc.ID)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"created_count": len(created),
		"failed_count":  len(failed),
		"created":       created,
		"failed":        failed,
	})
}

func (s *Server) handleTestAccount(w http.ResponseWriter, r *http.Request) {
	var in mail.TestConnectionInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数格式错误")
		return
	}
	res := s.manager.TestConnection(r.Context(), in)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleReorderAccounts(w http.ResponseWriter, r *http.Request) {
	var req struct {
		OrderedIDs []int64 `json:"ordered_ids"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数格式错误")
		return
	}
	if len(req.OrderedIDs) == 0 {
		writeError(w, http.StatusBadRequest, "账号排序列表不能为空")
		return
	}
	list, err := s.store.ReorderAccounts(req.OrderedIDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.Account{}
	}
	ordered := make([]int64, 0, len(list))
	for _, acc := range list {
		ordered = append(ordered, acc.ID)
	}
	if s.manager != nil {
		s.manager.DecorateAccounts(list)
	}
	s.hub.Broadcast("accounts_reordered", map[string]any{
		"ordered_ids": ordered,
	})
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleUpdateAccount(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	var in store.AccountInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数格式错误")
		return
	}
	acc, err := s.store.UpdateAccount(id, in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.manager != nil {
		s.manager.DecorateAccount(acc)
		go s.manager.ReloadAccount(acc.ID)
	}
	s.hub.Broadcast("account_updated", acc)
	writeJSON(w, http.StatusOK, acc)
}

func (s *Server) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	s.manager.RemoveAccount(id)
	attPaths, err := s.store.DeleteAccount(id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	for _, p := range attPaths {
		_ = service.MoveFileToTrash(p)
	}
	if counts, cErr := s.store.GetOverviewCounts(); cErr == nil {
		s.hub.Broadcast("overview_counts", counts)
	}
	s.hub.Broadcast("account_deleted", map[string]int64{"id": id})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSyncAccount(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	s.manager.SyncAccountNow(r.Context(), id, 1800*time.Millisecond)
	s.reconcileExternalNewMessages()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleFullSyncAccount(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	var acc *store.Account
	if s.manager != nil {
		acc, err = s.manager.TriggerFullSync(id)
	} else {
		acc, err = s.store.RequestAccountFullSync(id)
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.hub.Broadcast("account_updated", acc)
	writeJSON(w, http.StatusOK, acc)
}

func (s *Server) handleSyncAll(w http.ResponseWriter, r *http.Request) {
	s.manager.SyncAllNow(r.Context(), 1800*time.Millisecond)
	s.reconcileExternalNewMessages()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListMessages(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	accID, _ := strconv.ParseInt(q.Get("account_id"), 10, 64)
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	items, total, err := s.store.ListMessages(store.MessageQuery{
		AccountID: accID,
		Filter:    q.Get("filter"),
		Search:    q.Get("search"),
		Limit:     limit,
		Offset:    offset,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
		"total": total,
	})
}

func (s *Server) handleGetMessage(w http.ResponseWriter, r *http.Request) {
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

	if r.URL.Query().Get("mark_read") == "1" && !detail.IsRead {
		if targets, mErr := s.store.SetMessagesRead([]int64{id}, true); mErr == nil {
			detail.IsRead = true
			s.manager.QueueFlagUpdate(targets, imap.FlagSeen, true)
			s.broadcastCountsAndAccount(detail.AccountID)
		}
	}
	writeJSON(w, http.StatusOK, detail)
}

func discoverLANURLs(port int) []string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var urls []string
	seen := make(map[string]bool)
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, aErr := iface.Addrs()
		if aErr != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			ip4 := ip.To4()
			if ip4 == nil || ip4.IsLoopback() {
				continue
			}
			// 过滤代理虚拟网卡 198.18.x.x / 172.18.0.1 网关网段，只保留真实局域网与 Tailscale (100.x)
			if ip4[0] == 198 && ip4[1] == 18 {
				continue
			}
			if strings.HasPrefix(iface.Name, "utun") && !(ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127) {
				continue
			}
			u := fmt.Sprintf("http://%s:%d", ip4.String(), port)
			if !seen[u] {
				seen[u] = true
				urls = append(urls, u)
			}
		}
	}
	return urls
}

func (s *Server) handleGetMessageHTML(w http.ResponseWriter, r *http.Request) {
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

	renderTarget := detail
	tMode := r.URL.Query().Get("translated")
	if tMode == "1" || tMode == "bilingual" {
		copied := *detail
		if strings.TrimSpace(detail.TranslatedHTML) != "" {
			if tMode == "bilingual" && strings.TrimSpace(detail.HTMLBody) != "" {
				copied.HTMLBody = translate.MergeBilingualHTML(detail.HTMLBody, detail.TranslatedHTML)
			} else {
				copied.HTMLBody = detail.TranslatedHTML
			}
		} else if strings.TrimSpace(detail.TranslatedBody) != "" {
			copied.HTMLBody = ""
			if tMode == "bilingual" && strings.TrimSpace(detail.TextBody) != "" {
				copied.TextBody = detail.TextBody + "\n\n──────── 中文译文 ────────\n\n" + detail.TranslatedBody
			} else {
				copied.TextBody = detail.TranslatedBody
			}
		}
		renderTarget = &copied
	}

	darkMode := r.URL.Query().Get("theme") == "dark"
	// 默认放行外链图片与字体渲染；仅在显式请求 ?remote_img=0 或 ?block_remote_img=1 时拦截
	allowRemoteImg := r.URL.Query().Get("remote_img") != "0" && r.URL.Query().Get("block_remote_img") != "1"
	safeDoc := mail.BuildSafeHTMLWithOptions(renderTarget, darkMode, allowRemoteImg)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if allowRemoteImg {
		w.Header().Set("Content-Security-Policy", "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self' data: https: http:; style-src 'unsafe-inline'; font-src 'self' data: https:;")
	} else {
		// 按需阻断外链追踪像素与远程字体加载
		w.Header().Set("Content-Security-Policy", "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:;")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(safeDoc))
}

func (s *Server) handleDownloadAttachment(w http.ResponseWriter, r *http.Request) {
	msgID, err1 := strconv.ParseInt(r.PathValue("id"), 10, 64)
	attID, err2 := strconv.ParseInt(r.PathValue("attId"), 10, 64)
	if err1 != nil || err2 != nil || msgID <= 0 || attID <= 0 {
		writeError(w, http.StatusBadRequest, "无效的附件参数")
		return
	}

	att, err := s.store.GetAttachment(msgID, attID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}

	localPath, err := s.manager.FetchAttachmentOnDemand(r.Context(), att)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}

	f, err := os.Open(localPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "本地附件文件读取失败")
		return
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	rawCT := strings.ToLower(strings.TrimSpace(att.ContentType))
	if semi := strings.IndexByte(rawCT, ';'); semi >= 0 {
		rawCT = strings.TrimSpace(rawCT[:semi])
	}

	safeInlineImage := false
	switch rawCT {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon":
		safeInlineImage = true
	}

	dispType := "attachment"
	outCT := "application/octet-stream"
	if safeInlineImage {
		outCT = rawCT
		if r.URL.Query().Get("inline") == "1" || att.IsInline {
			dispType = "inline"
		}
	} else if rawCT != "" &&
		!strings.Contains(rawCT, "html") &&
		!strings.Contains(rawCT, "svg") &&
		!strings.Contains(rawCT, "xml") &&
		!strings.Contains(rawCT, "script") {
		outCT = att.ContentType
	}

	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline';")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", outCT)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(dispType, map[string]string{
		"filename": filepath.Base(att.Filename),
	}))
	http.ServeContent(w, r, att.Filename, info.ModTime(), f)
}

func (s *Server) handleMessageActions(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Action    string  `json:"action"`
		IDs       []int64 `json:"ids"`
		AccountID int64   `json:"account_id"`
		SenderKey string  `json:"sender_key"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数错误")
		return
	}

	var (
		targets []store.MessageFlagTarget
		err     error
	)

	switch req.Action {
	case "mark_read":
		targets, err = s.store.SetMessagesRead(req.IDs, true)
		s.manager.QueueFlagUpdate(targets, imap.FlagSeen, true)
	case "mark_unread":
		targets, err = s.store.SetMessagesRead(req.IDs, false)
		s.manager.QueueFlagUpdate(targets, imap.FlagSeen, false)
	case "star":
		targets, err = s.store.SetMessagesStarred(req.IDs, true)
		s.manager.QueueFlagUpdate(targets, imap.FlagFlagged, true)
	case "unstar":
		targets, err = s.store.SetMessagesStarred(req.IDs, false)
		s.manager.QueueFlagUpdate(targets, imap.FlagFlagged, false)
	case "delete":
		targets, err = s.store.SoftDeleteMessages(req.IDs)
		s.manager.QueueFlagUpdate(targets, imap.FlagDeleted, true)
	case "mark_all_read":
		targets, err = s.store.MarkAllRead(req.AccountID)
		s.manager.QueueFlagUpdate(targets, imap.FlagSeen, true)
	case "mark_sender_read":
		targets, err = s.store.MarkSenderRead(req.SenderKey, req.AccountID)
		s.manager.QueueFlagUpdate(targets, imap.FlagSeen, true)
	case "mark_otp_read":
		targets, err = s.store.MarkOTPRead(req.AccountID)
		s.manager.QueueFlagUpdate(targets, imap.FlagSeen, true)
	default:
		writeError(w, http.StatusBadRequest, "不支持的操作类型")
		return
	}

	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	affectedAccounts := make(map[int64]bool)
	for _, t := range targets {
		affectedAccounts[t.AccountID] = true
	}
	for accID := range affectedAccounts {
		if acc, aErr := s.store.GetAccount(accID); aErr == nil {
			if s.manager != nil {
				s.manager.DecorateAccount(acc)
			}
			s.hub.Broadcast("account_updated", acc)
		}
	}
	if counts, cErr := s.store.GetOverviewCounts(); cErr == nil {
		s.hub.Broadcast("overview_counts", counts)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"affected": len(targets),
	})
}

func (s *Server) broadcastCountsAndAccount(accountID int64) {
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

func applyPresetDefaults(in *store.AccountInput) {
	preset := mail.InferPreset(in.Email)
	if strings.TrimSpace(in.Provider) == "" {
		in.Provider = preset.Provider
	}
	if strings.TrimSpace(in.IMAPHost) == "" {
		in.IMAPHost = preset.IMAPHost
	}
	if in.IMAPPort <= 0 {
		in.IMAPPort = preset.IMAPPort
	}
	if strings.TrimSpace(in.ProxyMode) == "" {
		in.ProxyMode = preset.DefaultProxyMode
	}
	if in.InitialFetchLimit == 0 {
		in.InitialFetchLimit = 50
	} else if in.InitialFetchLimit < 0 {
		in.InitialFetchLimit = store.FullSyncFetchLimit
	}
}

func parseBatchLine(line string) (email, secret string) {
	if parts := reBatchSplit.Split(line, 2); len(parts) == 2 {
		return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
	}
	// 处理单个空格或冒号分隔，例如 "foo@gmail.com abcd efgh ijkl mnop" 或 "foo@gmail.com:abcdefghijklmnop"
	idxSpace := strings.IndexByte(line, ' ')
	idxColon := strings.IndexByte(line, ':')
	splitPos := -1
	if idxColon > 0 && (idxSpace < 0 || idxColon < idxSpace) && strings.Contains(line[:idxColon], "@") {
		splitPos = idxColon
	} else if idxSpace > 0 && strings.Contains(line[:idxSpace], "@") {
		splitPos = idxSpace
	}
	if splitPos > 0 {
		return strings.TrimSpace(line[:splitPos]), strings.TrimSpace(line[splitPos+1:])
	}
	return "", ""
}

func maskBatchLine(line string) string {
	if idx := strings.Index(line, "@"); idx > 0 {
		end := idx + 12
		if end > len(line) {
			end = len(line)
		}
		return line[:end] + "***"
	}
	if len(line) > 8 {
		return line[:8] + "***"
	}
	return "***"
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{
		"error": msg,
	})
}
