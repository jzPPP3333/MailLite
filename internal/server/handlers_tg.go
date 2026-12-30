//go:build !lite

package server

import (
	"net/http"
	"strconv"
	"strings"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/translate"
)

func (s *Server) registerFullEditionRoutes() {
	s.mux.HandleFunc("POST /api/notify/test-bark", s.handleTestBark)
	s.mux.HandleFunc("POST /api/notify/test-tg", s.handleTestTelegramBot)
	s.mux.HandleFunc("POST /api/notify/test-ntfy", s.handleTestNtfy)
	s.mux.HandleFunc("POST /api/notify/test-webhook", s.handleTestWebhook)
	s.mux.HandleFunc("POST /api/messages/{id}/translate", s.handleTranslateMessage)
	s.mux.HandleFunc("POST /api/tg/send", s.handleTGSendMail)
	s.mux.HandleFunc("POST /api/messages/send", s.handleTGSendMail)
	s.mux.HandleFunc("POST /api/outbox", s.handleEnqueueOutbox)
	s.mux.HandleFunc("GET /api/outbox", s.handleListOutbox)
	s.mux.HandleFunc("POST /api/outbox/{id}/cancel", s.handleCancelOutbox)
	s.mux.HandleFunc("POST /api/system/update/check", s.handleCheckUpdate)
	s.mux.HandleFunc("POST /api/system/update/stage", s.handleStageUpdate)
	s.mux.HandleFunc("POST /api/system/update/apply", s.handleApplyUpdate)
}

func (s *Server) handleTestBark(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "测试 Bark 推送") {
		return
	}
	var req struct {
		BarkURL      string `json:"bark_url"`
		BarkAutoCopy bool   `json:"bark_auto_copy"`
		PublicURL    string `json:"public_url"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, true, "请求参数格式错误") {
		return
	}

	saved, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	target := strings.TrimSpace(req.BarkURL)
	if target == "" {
		target = saved.BarkURL
	}
	if target == "" {
		writeError(w, http.StatusBadRequest, "请先输入 Bark 推送地址或 Device Key")
		return
	}

	pubURL := strings.TrimSpace(req.PublicURL)
	if pubURL == "" {
		pubURL = saved.PublicURL
	}

	err = notify.SendBarkNotifications(r.Context(), []store.MessageSummary{
		{
			AccountEmail: "demo@example.com",
			FromName:     "MailLite",
			Subject:      "iOS Bark 锁屏秒推测试成功！点击或下拉通知可直接复制验证码。",
			OTPCode:      "668899",
		},
	}, notify.BarkConfig{
		Enabled:     true,
		ServerOrKey: target,
		OnlyOTP:     false,
		AutoCopy:    req.BarkAutoCopy,
		PublicURL:   pubURL,
		ProxyURL:    mail.ResolveEffectiveProxy("auto_proxy", "", saved.GlobalProxy),
	})
	if err != nil {
		writeUpstreamError(w, r, err.Error(), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTestNtfy(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "测试 NTFY 推送") {
		return
	}
	var req struct {
		NtfyURL   string `json:"ntfy_url"`
		NtfyToken string `json:"ntfy_token"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, true, "请求参数格式错误") {
		return
	}
	saved, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	target := strings.TrimSpace(req.NtfyURL)
	if target == "" {
		target = strings.TrimSpace(saved.NtfyURL)
	}
	if target == "" {
		writeError(w, http.StatusBadRequest, "请先输入 NTFY Topic URL")
		return
	}
	token := strings.TrimSpace(req.NtfyToken)
	if token == "" {
		token = saved.NtfyToken
	} else if token == "CLEAR" {
		token = ""
	}
	err = notify.SendNtfyNotifications(r.Context(), []store.MessageSummary{
		{
			AccountEmail: "demo@example.com",
			FromName:     "MailLite",
			FromAddress:  "notify@mailbox.local",
			Subject:      "NTFY 实时推送通道测试成功",
			Snippet:      "当前 NTFY Topic URL 与访问令牌配置正常，新邮件到达时将实时推送。",
			OTPCode:      "886420",
		},
	}, notify.NtfyConfig{
		Enabled:  true,
		URL:      target,
		Token:    token,
		OnlyOTP:  false,
		ProxyURL: mail.ResolveEffectiveProxy("auto_proxy", "", saved.GlobalProxy),
	})
	if err != nil {
		writeUpstreamError(w, r, err.Error(), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTestWebhook(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "测试 Webhook 推送") {
		return
	}
	var req struct {
		WebhookURL    string `json:"webhook_url"`
		WebhookSecret string `json:"webhook_secret"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, true, "请求参数格式错误") {
		return
	}
	saved, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	target := strings.TrimSpace(req.WebhookURL)
	if target == "" {
		target = strings.TrimSpace(saved.WebhookURL)
	}
	if target == "" {
		writeError(w, http.StatusBadRequest, "请先输入 Webhook Endpoint URL")
		return
	}
	secret := strings.TrimSpace(req.WebhookSecret)
	if secret == "" {
		secret = saved.WebhookSecret
	} else if secret == "CLEAR" {
		secret = ""
	}
	err = notify.SendWebhookNotifications(r.Context(), []store.MessageSummary{
		{
			ID:           1,
			AccountEmail: "demo@example.com",
			FromName:     "MailLite",
			FromAddress:  "notify@mailbox.local",
			Subject:      "Webhook HMAC-SHA256 推送测试成功",
			Snippet:      "X-MailLite-Signature-256 签名与载荷推送验证通过。",
			OTPCode:      "886420",
			VerifyURL:    "https://example.com/verify?token=demo",
		},
	}, notify.WebhookConfig{
		Enabled:  true,
		URL:      target,
		Secret:   secret,
		OnlyOTP:  false,
		ProxyURL: mail.ResolveEffectiveProxy("auto_proxy", "", saved.GlobalProxy),
	})
	if err != nil {
		writeUpstreamError(w, r, err.Error(), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTranslateMessage(w http.ResponseWriter, r *http.Request) {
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

	settings, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	if settings.DisableOnlineTranslate {
		writeError(w, http.StatusForbidden, "当前已在隐私设置中彻底禁用外部在线翻译")
		return
	}

	force := r.URL.Query().Get("force") == "1"
	requestedTarget := strings.TrimSpace(r.URL.Query().Get("target"))
	targetLang := requestedTarget
	if targetLang == "" || strings.EqualFold(targetLang, "auto") {
		targetLang = translate.DetectTargetLanguage(detail.Subject, detail.TextBody, detail.HTMLBody)
	}

	// 若原邮件含富文本 HTML，但旧缓存尚未生成 translated_html，则自动升级重译富文本版本
	needsHTMLUpgrade := strings.TrimSpace(detail.HTMLBody) != "" && strings.TrimSpace(detail.TranslatedHTML) == ""
	// 若历史缓存是旧版固定 tl=zh-CN 留下的“中译中”同语种脏缓存，自动失效重译为英文
	staleSameLang := requestedTarget == "" && translate.IsStaleSameLanguageCache(
		detail.Subject, detail.TextBody, detail.HTMLBody,
		detail.TranslatedSubject, detail.TranslatedBody, detail.TranslatedHTML,
	)

	if !force && !needsHTMLUpgrade && !staleSameLang && (detail.TranslatedBody != "" || detail.TranslatedSubject != "" || detail.TranslatedHTML != "") {
		writeJSON(w, http.StatusOK, translate.Result{
			TranslatedSubject: detail.TranslatedSubject,
			TranslatedBody:    detail.TranslatedBody,
			TranslatedHTML:    detail.TranslatedHTML,
			HasTranslatedHTML: detail.HasTranslatedHTML,
			SourceLang:        "cached",
			TargetLang:        targetLang,
		})
		return
	}

	proxyUsed := mail.ResolveEffectiveProxy("auto_proxy", "", settings.GlobalProxy)

	res, err := translate.TranslateTo(r.Context(), targetLang, detail.Subject, detail.TextBody, detail.HTMLBody, proxyUsed, detail.OTPCode, detail.VerifyURL)
	if err != nil {
		writeUpstreamError(w, r, err.Error(), err)
		return
	}

	_ = s.store.SaveMessageTranslation(id, res.TranslatedSubject, res.TranslatedBody, res.TranslatedHTML)
	res.TranslatedHTML = store.RewriteCIDReferences(id, res.TranslatedHTML, detail.Attachments)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleTGSendMail(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "发送外部邮件") {
		return
	}
	// 允许最多 30MB 请求体以支持 20MB 附件（含录屏视频）经 Base64 编码及正文/邮件头开销后的完整上传
	var in mail.SendMailInput
	if !decodeJSONRequest(w, r, 30*1024*1024, &in, false, "发信参数解析失败或附件超出限制") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	summary, err := s.manager.SendMail(r.Context(), in)
	if err != nil {
		writeUpstreamError(w, r, err.Error(), err)
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) handleTestTelegramBot(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "测试 Telegram Bot 推送") {
		return
	}
	var req struct {
		BotToken  string `json:"tg_bot_token"`
		ChatID    string `json:"tg_chat_id"`
		PublicURL string `json:"public_url"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, true, "请求参数格式错误") {
		return
	}

	saved, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	token := strings.TrimSpace(req.BotToken)
	if token == "" {
		token = saved.TGBotToken
	}
	chatID := strings.TrimSpace(req.ChatID)
	if chatID == "" {
		chatID = saved.TGChatID
	}
	if token == "" || chatID == "" {
		writeError(w, http.StatusBadRequest, "请填写 Telegram Bot Token 与接收人的 Chat ID")
		return
	}
	pubURL := strings.TrimSpace(req.PublicURL)
	if pubURL == "" {
		pubURL = saved.PublicURL
	}

	tgCfg := notify.TGBotConfig{
		Enabled:   true,
		BotToken:  token,
		ChatID:    chatID,
		OnlyOTP:   false,
		PublicURL: pubURL,
		ProxyURL:  mail.ResolveEffectiveProxy("auto_proxy", "", saved.GlobalProxy),
	}
	_ = notify.SyncTelegramBotCommands(r.Context(), tgCfg)
	err = notify.SendTelegramBotNotifications(r.Context(), []store.MessageSummary{
		{
			AccountEmail: "demo@example.com",
			FromName:     "TeleMail Bot",
			FromAddress:  "bot@mailbox.local",
			Subject:      "Telegram Bot 实时推送与查码通道已打通（支持发送 /otp 随时查码与一键复制）",
			OTPCode:      "886420",
			VerifyURL:    "https://example.com/verify?token=demo",
		},
	}, tgCfg)
	if err != nil {
		writeUpstreamError(w, r, err.Error(), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
