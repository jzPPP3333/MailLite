package server

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"runtime"
	"strconv"
	"strings"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/service"
	"mailbox-hub/internal/store"
)

// normalizeAccountGroupsMap 清理空白账号分组键值，限制分组名长度 <= 40 runes、条目数 <= 500，防止恶意超大 map
func normalizeAccountGroupsMap(groups map[string]string) map[string]string {
	if len(groups) == 0 {
		return nil
	}
	cleaned := make(map[string]string, len(groups))
	for rawKey, rawVal := range groups {
		if len(cleaned) >= 500 {
			break
		}
		key := strings.TrimSpace(rawKey)
		val := strings.TrimSpace(rawVal)
		if key == "" || val == "" {
			continue
		}
		if runes := []rune(val); len(runes) > 40 {
			val = string(runes[:40])
		}
		cleaned[key] = val
	}
	if len(cleaned) == 0 {
		return nil
	}
	return cleaned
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

func maskPushSecret(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if len(s) > 8 {
		return s[:3] + "****" + s[len(s)-4:]
	}
	return "****"
}

func validatePushEndpointURL(fieldLabel, raw string) error {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	if strings.ContainsAny(s, " \t\r\n") {
		return fmt.Errorf("%s 包含非法空白字符", fieldLabel)
	}
	u, err := url.Parse(s)
	if err != nil || u == nil || (!strings.EqualFold(u.Scheme, "http") && !strings.EqualFold(u.Scheme, "https")) || strings.TrimSpace(u.Hostname()) == "" {
		return fmt.Errorf("%s 必须为合法的 http:// 或 https:// 地址且包含有效主机名", fieldLabel)
	}
	return nil
}

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	hasPIN := strings.TrimSpace(cfg.AccessPIN) != ""
	totpReq := isTOTPRequired(cfg)
	barkMasked := notify.MaskBarkTarget(cfg.BarkURL)
	tgMasked := notify.MaskBotToken(cfg.TGBotToken)
	apiMasked := maskAPIToken(cfg.APIToken)
	ntfyMasked := maskPushSecret(cfg.NtfyToken)
	webhookMasked := maskPushSecret(cfg.WebhookSecret)
	// 脱敏敏感口令与推送/API/TOTP Key，留空不修改
	googleSecretMasked := strings.TrimSpace(cfg.GoogleClientSecret) != ""
	hasNtfyToken := strings.TrimSpace(cfg.NtfyToken) != ""
	hasWebhookSecret := strings.TrimSpace(cfg.WebhookSecret) != ""
	hasCFInboundSecret := strings.TrimSpace(cfg.CFInboundSecret) != ""
	hasCalendarFeedToken := strings.TrimSpace(cfg.CalendarFeedToken) != ""
	cfg.BarkURL = ""
	cfg.TGBotToken = ""
	cfg.APIToken = ""
	cfg.TOTPSecret = ""
	cfg.GoogleClientSecret = ""
	cfg.NtfyToken = ""
	cfg.WebhookSecret = ""
	cfg.CFInboundSecret = ""
	cfg.CalendarFeedToken = ""
	cfg.HasCFInboundSecret = hasCFInboundSecret
	cfg.HasCalendarFeedToken = hasCalendarFeedToken
	cfg.HasNtfyToken = hasNtfyToken
	cfg.HasWebhookSecret = hasWebhookSecret
	cfg.HasGoogleClientSecret = googleSecretMasked
	if config.IsLite {
		cfg.TOTPEnabled = false
	} else {
		// 严格单向功能流：OnlyIn 专属设置项不在 MailLite Full 版中对外暴露
		cfg.AccountGroups = nil
		cfg.ClipboardClearSec = 0
	}
	if strings.TrimSpace(cfg.OutlookClientID) == "" {
		cfg.OutlookClientID = mail.DefaultOutlookClientID()
	}
	if strings.TrimSpace(cfg.OutlookTenant) == "" {
		cfg.OutlookTenant = "common"
	}
	dataDir := s.cfg.DataDir
	if s.cfg.RequireAuth || !isLoopbackRequest(r) {
		cfg.AccessPIN = ""
		dataDir = ""
	}
	var settingsPayload any = cfg
	if !config.IsLite {
		if raw, mErr := json.Marshal(cfg); mErr == nil {
			var m map[string]any
			if uErr := json.Unmarshal(raw, &m); uErr == nil {
				delete(m, "account_groups")
				delete(m, "clipboard_clear_sec")
				settingsPayload = m
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"settings":              settingsPayload,
		"bark_url_masked":       barkMasked,
		"tg_bot_token_masked":   tgMasked,
		"api_token_masked":      apiMasked,
		"ntfy_token_masked":     ntfyMasked,
		"webhook_secret_masked": webhookMasked,
		"system_proxy":          mail.ReadSystemProxy(),
		"data_dir":              dataDir,
		"lan_urls":              discoverLANURLs(s.cfg.Port),
		"is_loopback":           isLoopbackRequest(r) && !s.cfg.RequireAuth,
		"require_auth":          s.cfg.RequireAuth || hasPIN || totpReq,
		"locked_auth_ips":       s.LockedAuthIPCount(),
		"platform":              runtime.GOOS,
		"edition":               config.Edition,
	})
}

func (s *Server) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "修改系统设置") {
		return
	}
	oldCfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}

	var payload struct {
		store.SystemSettings
		ClipboardClearSec *int `json:"clipboard_clear_sec"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &payload, false, "无效的配置 JSON") {
		return
	}
	next := payload.SystemSettings
	if config.IsLite {
		if payload.ClipboardClearSec != nil {
			next.ClipboardClearSec = *payload.ClipboardClearSec
		} else {
			// 局部更新未携带该字段时保留原值，显式传 0（关闭自动清空）仍会生效
			next.ClipboardClearSec = oldCfg.ClipboardClearSec
		}
		if next.ClipboardClearSec < 0 {
			next.ClipboardClearSec = 0
		} else if next.ClipboardClearSec > 600 {
			next.ClipboardClearSec = 600
		}
		if next.AccountGroups == nil {
			next.AccountGroups = oldCfg.AccountGroups
		} else {
			next.AccountGroups = normalizeAccountGroupsMap(next.AccountGroups)
		}
	} else {
		// Full 完整版忽略 OnlyIn 专属的剪贴板清理与账号分组设置字段，保持原值不生效
		next.ClipboardClearSec = oldCfg.ClipboardClearSec
		next.AccountGroups = oldCfg.AccountGroups
	}
	next.AccessPIN = strings.TrimSpace(next.AccessPIN)
	next.BarkURL = strings.TrimSpace(next.BarkURL)
	next.PublicURL = strings.TrimSpace(next.PublicURL)
	next.TGBotToken = strings.TrimSpace(next.TGBotToken)
	next.TGChatID = strings.TrimSpace(next.TGChatID)
	next.OutlookClientID = strings.TrimSpace(next.OutlookClientID)
	next.GoogleClientID = strings.TrimSpace(next.GoogleClientID)
	next.GoogleClientSecret = strings.TrimSpace(next.GoogleClientSecret)
	next.NtfyURL = strings.TrimSpace(next.NtfyURL)
	next.NtfyToken = strings.TrimSpace(next.NtfyToken)
	next.WebhookURL = strings.TrimSpace(next.WebhookURL)
	next.WebhookSecret = strings.TrimSpace(next.WebhookSecret)
	next.CFInboundSecret = strings.TrimSpace(next.CFInboundSecret)
	next.DNDStart = strings.TrimSpace(next.DNDStart)
	next.DNDEnd = strings.TrimSpace(next.DNDEnd)
	if err := validatePushEndpointURL("NTFY Topic URL", next.NtfyURL); err != nil && next.NtfyURL != "CLEAR" {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := validatePushEndpointURL("Webhook Endpoint URL", next.WebhookURL); err != nil && next.WebhookURL != "CLEAR" {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if next.NtfyURL == "CLEAR" {
		next.NtfyURL = ""
	}
	if next.WebhookURL == "CLEAR" {
		next.WebhookURL = ""
	}
	if next.NtfyToken == "" {
		next.NtfyToken = oldCfg.NtfyToken
	} else if next.NtfyToken == "CLEAR" {
		next.NtfyToken = ""
	}
	if next.WebhookSecret == "" {
		next.WebhookSecret = oldCfg.WebhookSecret
	} else if next.WebhookSecret == "CLEAR" {
		next.WebhookSecret = ""
	}
	if next.CFInboundSecret == "" {
		next.CFInboundSecret = oldCfg.CFInboundSecret
	} else if next.CFInboundSecret == "CLEAR" {
		next.CFInboundSecret = ""
	}
	if next.CFInboundAccountID <= 0 {
		next.CFInboundAccountID = oldCfg.CFInboundAccountID
	}
	// 日历订阅令牌只通过独立轮换端点变更，设置页往返保存时保持原值且不回显明文
	next.CalendarFeedToken = oldCfg.CalendarFeedToken
	next.HasCalendarFeedToken = strings.TrimSpace(oldCfg.CalendarFeedToken) != ""
	if next.DNDStart == "" {
		next.DNDStart = oldCfg.DNDStart
		if strings.TrimSpace(next.DNDStart) == "" {
			next.DNDStart = "22:00"
		}
	} else {
		norm, dndErr := notify.NormalizeHHMM(next.DNDStart)
		if dndErr != nil {
			writeError(w, http.StatusBadRequest, "免打扰开始时间格式无效: "+dndErr.Error())
			return
		}
		next.DNDStart = norm
	}
	if next.DNDEnd == "" {
		next.DNDEnd = oldCfg.DNDEnd
		if strings.TrimSpace(next.DNDEnd) == "" {
			next.DNDEnd = "08:00"
		}
	} else {
		norm, dndErr := notify.NormalizeHHMM(next.DNDEnd)
		if dndErr != nil {
			writeError(w, http.StatusBadRequest, "免打扰结束时间格式无效: "+dndErr.Error())
			return
		}
		next.DNDEnd = norm
	}
	if next.GoogleClientSecret == "" {
		next.GoogleClientSecret = oldCfg.GoogleClientSecret
	} else if next.GoogleClientSecret == "CLEAR" {
		next.GoogleClientSecret = ""
	}
	normTenant, tenantErr := store.ValidateOAuthTenant(next.OutlookTenant)
	if tenantErr != nil {
		writeError(w, http.StatusBadRequest, tenantErr.Error())
		return
	}
	next.OutlookTenant = normTenant

	if next.PublicURL != "" {
		if strings.ContainsAny(next.PublicURL, " \t\r\n") {
			writeError(w, http.StatusBadRequest, "外部公网访问地址 (Public URL) 包含非法空白字符")
			return
		}
		pubU, pErr := url.Parse(next.PublicURL)
		if pErr != nil || (!strings.EqualFold(pubU.Scheme, "http") && !strings.EqualFold(pubU.Scheme, "https")) || strings.TrimSpace(pubU.Host) == "" || strings.TrimSpace(pubU.Hostname()) == "" {
			writeError(w, http.StatusBadRequest, "外部公网访问地址 (Public URL) 必须为合法的 http:// 或 https:// 地址且包含有效主机名")
			return
		}
	}

	normalizedProxy, proxyErr := mail.ValidateProxyURL(next.GlobalProxy)
	if proxyErr != nil {
		writeError(w, http.StatusBadRequest, proxyErr.Error())
		return
	}
	next.GlobalProxy = normalizedProxy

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
	// APIToken、TOTP、会话纪元及软件更新配置仅通过各自独立的校验端点变更，此处保持原值（共享数据目录往返切换不丢失 Full 版 2FA 与自定义更新源）
	next.APIToken = oldCfg.APIToken
	next.TOTPEnabled = oldCfg.TOTPEnabled
	next.TOTPSecret = oldCfg.TOTPSecret
	next.SessionEpoch = oldCfg.SessionEpoch
	next.UpdateSourceID = oldCfg.UpdateSourceID
	next.CustomUpdateSources = oldCfg.CustomUpdateSources
	next.AutoUpdate = oldCfg.AutoUpdate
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
		if !s.isForwardAuthAuthenticated(r) {
			next.AllowLAN = oldCfg.AllowLAN
			next.AccessPIN = oldCfg.AccessPIN
			if strings.TrimSpace(oldCfg.AccessPIN) == "" {
				next.GlobalProxy = oldCfg.GlobalProxy
				next.BarkURL = oldCfg.BarkURL
				next.BarkEnabled = oldCfg.BarkEnabled
				next.TGBotToken = oldCfg.TGBotToken
				next.TGChatID = oldCfg.TGChatID
				next.TGBotEnabled = oldCfg.TGBotEnabled
				next.NtfyEnabled = oldCfg.NtfyEnabled
				next.NtfyURL = oldCfg.NtfyURL
				next.NtfyToken = oldCfg.NtfyToken
				next.WebhookEnabled = oldCfg.WebhookEnabled
				next.WebhookURL = oldCfg.WebhookURL
				next.WebhookSecret = oldCfg.WebhookSecret
				next.CFInboundEnabled = oldCfg.CFInboundEnabled
				next.CFInboundSecret = oldCfg.CFInboundSecret
				next.CFInboundAccountID = oldCfg.CFInboundAccountID
				next.CalendarFeedToken = oldCfg.CalendarFeedToken
				next.HasCalendarFeedToken = strings.TrimSpace(oldCfg.CalendarFeedToken) != ""
				next.DNDEnabled = oldCfg.DNDEnabled
				next.DNDStart = oldCfg.DNDStart
				next.DNDEnd = oldCfg.DNDEnd
				next.OutlookClientID = oldCfg.OutlookClientID
				next.OutlookTenant = oldCfg.OutlookTenant
				next.GoogleClientID = oldCfg.GoogleClientID
				next.GoogleClientSecret = oldCfg.GoogleClientSecret
			}
		} else {
			// ForwardAuth 等非回环会话在 GET /api/settings 中脱敏隐藏了 AccessPIN，留空时保留原口令防误清空（显式传 CLEAR 才清空）
			if next.AccessPIN == "" {
				next.AccessPIN = oldCfg.AccessPIN
			} else if next.AccessPIN == "CLEAR" {
				next.AccessPIN = ""
				if oldCfg.AccessPIN != "" {
					next.SessionEpoch++
				}
			} else if next.AccessPIN != oldCfg.AccessPIN {
				next.SessionEpoch++
			}
		}
	} else if next.AccessPIN != oldCfg.AccessPIN {
		next.SessionEpoch++
	}
	if err := s.store.SaveSettings(next); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if isLoopbackRequest(r) || s.cfg.RequireAuth {
		s.ClearAuthLocks()
	}

	if oldCfg.GlobalProxy != next.GlobalProxy && s.manager != nil {
		obs.Go(nil, "settings_reload_all", func() { s.manager.ReloadAll() })
	}
	if s.tgPoller != nil && (oldCfg.TGBotEnabled != next.TGBotEnabled ||
		oldCfg.TGBotToken != next.TGBotToken ||
		oldCfg.TGChatID != next.TGChatID ||
		oldCfg.GlobalProxy != next.GlobalProxy) {
		obs.Go(nil, "settings_tg_poller_reload", func() { s.tgPoller.Reload() })
	}

	barkMasked := notify.MaskBarkTarget(next.BarkURL)
	tgMasked := notify.MaskBotToken(next.TGBotToken)
	apiMasked := maskAPIToken(next.APIToken)
	ntfyMasked := maskPushSecret(next.NtfyToken)
	webhookMasked := maskPushSecret(next.WebhookSecret)
	totpReq := isTOTPRequired(next)
	hasPIN := strings.TrimSpace(next.AccessPIN) != ""
	respCfg := next
	hasGoogleSecret := strings.TrimSpace(next.GoogleClientSecret) != ""
	hasNtfyToken := strings.TrimSpace(next.NtfyToken) != ""
	hasWebhookSecret := strings.TrimSpace(next.WebhookSecret) != ""
	hasCFInboundSecret := strings.TrimSpace(next.CFInboundSecret) != ""
	hasCalendarFeedToken := strings.TrimSpace(next.CalendarFeedToken) != ""
	respCfg.BarkURL = ""
	respCfg.TGBotToken = ""
	respCfg.APIToken = ""
	respCfg.TOTPSecret = ""
	respCfg.GoogleClientSecret = ""
	respCfg.NtfyToken = ""
	respCfg.WebhookSecret = ""
	respCfg.CFInboundSecret = ""
	respCfg.CalendarFeedToken = ""
	respCfg.HasCFInboundSecret = hasCFInboundSecret
	respCfg.HasCalendarFeedToken = hasCalendarFeedToken
	respCfg.HasNtfyToken = hasNtfyToken
	respCfg.HasWebhookSecret = hasWebhookSecret
	respCfg.HasGoogleClientSecret = hasGoogleSecret
	if config.IsLite {
		respCfg.TOTPEnabled = false
	}
	if s.cfg.RequireAuth || !isLoopbackRequest(r) {
		respCfg.AccessPIN = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"settings":              respCfg,
		"bark_url_masked":       barkMasked,
		"tg_bot_token_masked":   tgMasked,
		"api_token_masked":      apiMasked,
		"ntfy_token_masked":     ntfyMasked,
		"webhook_secret_masked": webhookMasked,
		"require_auth":          s.cfg.RequireAuth || hasPIN || totpReq,
		"locked_auth_ips":       s.LockedAuthIPCount(),
		"lan_urls":              discoverLANURLs(s.cfg.Port),
	})
}

func (s *Server) handleUnlockAuth(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth && !s.isForwardAuthAuthenticated(r) {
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

	var body struct {
		PIN      string `json:"pin"`
		TOTPCode string `json:"totp_code"`
	}
	if !decodeJSONRequest(w, r, 8<<10, &body, false, "参数错误") {
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取安全配置失败")
		return
	}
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
	totpReq := isTOTPRequired(cfg)
	if totpReq {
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
	if pin != "" || totpReq {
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

func (s *Server) handleGenerateAPIToken(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "局域网免密访问模式下禁止重置自动化 API 令牌")
		return
	}
	var req struct {
		Clear bool `json:"clear"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, true, "请求参数格式错误") {
		return
	}

	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	if req.Clear {
		cfg.APIToken = ""
		if err := s.store.SaveSettings(cfg); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":               true,
			"token":            "",
			"api_token_masked": "",
		})
		return
	}

	var raw [20]byte
	if _, err := rand.Read(raw[:]); err != nil {
		writeError(w, http.StatusInternalServerError, "生成随机令牌失败")
		return
	}
	newToken := "mht_" + hex.EncodeToString(raw[:])
	cfg.APIToken = newToken
	if err := s.store.SaveSettings(cfg); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"token":            newToken,
		"api_token_masked": maskAPIToken(newToken),
	})
}

func (s *Server) handleTOTPSetup(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth && !s.isForwardAuthAuthenticated(r) {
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
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth && !s.isForwardAuthAuthenticated(r) {
		writeError(w, http.StatusForbidden, "仅允许在管理端开启两步验证")
		return
	}
	var req struct {
		Secret string `json:"secret"`
		Code   string `json:"code"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "参数错误") {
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
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth && !s.isForwardAuthAuthenticated(r) {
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

func (s *Server) handleTestNotification(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "触发本机桌面测试通知") {
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	var latestID int64
	if s.store != nil {
		if items, _, qErr := s.store.ListMessages(store.MessageQuery{Limit: 1, Offset: 0}); qErr == nil && len(items) > 0 {
			latestID = items[0].ID
		}
	}
	sample := []store.MessageSummary{
		{
			ID:           latestID,
			AccountEmail: "demo@gmail.com",
			FromName:     "MailLite",
			Subject:      "原生桌面通知与验证码提醒已就绪（点击可定位邮件）",
			OTPCode:      "884820",
		},
	}
	payloads := notify.BuildDesktopNotifyPayloads(sample, cfg.NotifySound, false)
	for _, p := range payloads {
		if s.hub != nil {
			s.hub.Broadcast("desktop_notify", p)
		}
		if hb := s.HostBridge(); hb != nil {
			hb.DispatchDesktopNotify(p)
		}
	}
	if (s.cfg == nil || !s.cfg.DesktopManaged) && (s.hub == nil || !s.hub.HasDesktopClient()) {
		if err := notify.SendDesktopNotificationsChecked(sample, cfg.NotifySound, false); err != nil {
			if errors.Is(err, notify.ErrNotificationPermissionDenied) {
				writeJSON(w, http.StatusForbidden, map[string]any{
					"error":             "macOS 系统通知权限未开启，请在「系统设置 → 通知 → MailLite」中开启允许通知",
					"permission_denied": true,
				})
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleOpenNotifySettings(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) || !isAllowedLoopbackHost(r.Host) {
		writeError(w, http.StatusForbidden, "仅允许在本机回环打开系统通知设置")
		return
	}
	if err := notify.OpenSystemNotificationSettings(); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleNotifyOpen(w http.ResponseWriter, r *http.Request) {
	rawMsg := strings.TrimSpace(r.URL.Query().Get("msg"))
	var targetID int64
	if rawMsg != "" && !strings.EqualFold(rawMsg, "latest") {
		if parsed, err := strconv.ParseInt(rawMsg, 10, 64); err == nil && parsed > 0 {
			targetID = parsed
		}
	}
	if targetID <= 0 && s.store != nil {
		if items, _, err := s.store.ListMessages(store.MessageQuery{Limit: 1, Offset: 0}); err == nil && len(items) > 0 {
			targetID = items[0].ID
		}
	}

	if isLoopbackRequest(r) && notify.VerifyLocalNotifyOpenToken(r.URL.Query().Get("token")) {
		if s.hub != nil && targetID > 0 {
			s.hub.Broadcast("focus_message", map[string]any{
				"message_id": targetID,
			})
		}
	}

	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	if targetID > 0 {
		http.Redirect(w, r, fmt.Sprintf("/?msg=%d", targetID), http.StatusFound)
		return
	}
	http.Redirect(w, r, "/", http.StatusFound)
}

func (s *Server) handleServiceStatus(w http.ResponseWriter, r *http.Request) {
	st := service.GetStatus()
	if !isLoopbackRequest(r) {
		st.PlistPath = ""
		st.BinaryPath = ""
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) handleServiceToggle(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) || !isAllowedLoopbackHost(r.Host) {
		writeError(w, http.StatusForbidden, "仅允许在本机回环管理后台常驻服务")
		return
	}
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "局域网免密访问模式下禁止修改本机后台常驻服务")
		return
	}
	var body struct {
		Enable bool `json:"enable"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &body, false, "请求参数错误") {
		return
	}
	if s.cfg != nil && s.cfg.DesktopManaged && body.Enable {
		writeError(w, http.StatusConflict, "当前由桌面客户端托管运行，无需重复注册 CLI 后台服务")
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
			// 过滤代理虚拟网卡 198.18.x.x / 127.0.0.1 网关网段，只保留真实局域网与 Tailscale (100.x)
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
