//go:build !lite

package server

import (
	"encoding/json"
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
	s.mux.HandleFunc("POST /api/messages/{id}/translate", s.handleTranslateMessage)
	s.mux.HandleFunc("GET /api/tg/threads", s.handleTGThreads)
	s.mux.HandleFunc("GET /api/tg/messages", s.handleTGMessages)
	s.mux.HandleFunc("POST /api/tg/prefs", s.handleUpdateTGPref)
	s.mux.HandleFunc("POST /api/tg/send", s.handleTGSendMail)
}

func (s *Server) handleTestBark(w http.ResponseWriter, r *http.Request) {
	var req struct {
		BarkURL      string `json:"bark_url"`
		BarkAutoCopy bool   `json:"bark_auto_copy"`
		PublicURL    string `json:"public_url"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	saved, _ := s.store.GetSettings()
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

	err := notify.SendBarkNotifications(r.Context(), []store.MessageSummary{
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
		writeError(w, http.StatusBadGateway, err.Error())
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

	settings, _ := s.store.GetSettings()
	if settings.DisableOnlineTranslate {
		writeError(w, http.StatusForbidden, "当前已在隐私设置中彻底禁用外部在线翻译")
		return
	}

	force := r.URL.Query().Get("force") == "1"
	// 若原邮件含富文本 HTML，但旧缓存尚未生成 translated_html，则自动升级重译富文本版本
	needsHTMLUpgrade := strings.TrimSpace(detail.HTMLBody) != "" && strings.TrimSpace(detail.TranslatedHTML) == ""

	if !force && !needsHTMLUpgrade && (detail.TranslatedBody != "" || detail.TranslatedSubject != "" || detail.TranslatedHTML != "") {
		writeJSON(w, http.StatusOK, translate.Result{
			TranslatedSubject: detail.TranslatedSubject,
			TranslatedBody:    detail.TranslatedBody,
			HasTranslatedHTML: detail.HasTranslatedHTML,
			SourceLang:        "cached",
		})
		return
	}

	proxyUsed := mail.ResolveEffectiveProxy("auto_proxy", "", settings.GlobalProxy)

	res, err := translate.ToSimplifiedChinese(r.Context(), detail.Subject, detail.TextBody, detail.HTMLBody, proxyUsed, detail.OTPCode, detail.VerifyURL)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}

	_ = s.store.SaveMessageTranslation(id, res.TranslatedSubject, res.TranslatedBody, res.TranslatedHTML)
	// 大体积 HTML 经由 /api/messages/{id}/html?translated=1 沙箱加载，JSON 响应保持轻量
	res.TranslatedHTML = ""
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleTGThreads(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mode := strings.ToLower(strings.TrimSpace(q.Get("mode")))
	if mode != "channel" {
		mode = "sender"
	}
	accID, _ := strconv.ParseInt(q.Get("account_id"), 10, 64)
	filter := strings.TrimSpace(q.Get("filter"))
	archived := q.Get("archived") == "1"
	search := strings.TrimSpace(q.Get("search"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	otpBot, _ := s.store.GetOTPBotSummary(accID)
	archivedSummary, _ := s.store.GetArchivedSummary(accID)

	if mode == "channel" {
		channels, err := s.store.ListChannelThreads(filter, search)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"mode":     "channel",
			"channels": channels,
			"total":    len(channels),
			"otp_bot":  otpBot,
			"archived": archivedSummary,
		})
		return
	}

	senders, total, err := s.store.ListSenderThreads(store.ThreadQuery{
		AccountID: accID,
		Filter:    filter,
		Archived:  archived,
		Search:    search,
		Limit:     limit,
		Offset:    offset,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"mode":     "sender",
		"senders":  senders,
		"total":    total,
		"otp_bot":  otpBot,
		"archived": archivedSummary,
	})
}

func (s *Server) handleTGMessages(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	accID, _ := strconv.ParseInt(q.Get("account_id"), 10, 64)
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	items, total, err := s.store.ListChatMessages(store.ChatMessageQuery{
		SenderKey: q.Get("sender_key"),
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

func (s *Server) handleUpdateTGPref(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SenderKey string `json:"sender_key"`
		Action    string `json:"action"` // pin | unpin | mute | unmute | archive | unarchive
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数错误")
		return
	}
	if err := s.store.UpdateSenderPref(req.SenderKey, req.Action); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTGSendMail(w http.ResponseWriter, r *http.Request) {
	// 允许最多 28MB 请求体以支持 Base64 附件上传
	r.Body = http.MaxBytesReader(w, r.Body, 28*1024*1024)
	var in mail.SendMailInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "发信参数解析失败或附件超出限制")
		return
	}
	summary, err := s.manager.SendMail(r.Context(), in)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) handleTestTelegramBot(w http.ResponseWriter, r *http.Request) {
	var req struct {
		BotToken  string `json:"tg_bot_token"`
		ChatID    string `json:"tg_chat_id"`
		PublicURL string `json:"public_url"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	saved, _ := s.store.GetSettings()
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

	err := notify.SendTelegramBotNotifications(r.Context(), []store.MessageSummary{
		{
			AccountEmail: "demo@gmail.com",
			FromName:     "TeleMail Bot",
			FromAddress:  "bot@mailbox.local",
			Subject:      "Telegram Bot 实时推送与查码通道已打通（支持发送 /otp 随时查码）",
			OTPCode:      "886420",
			VerifyURL:    "https://example.com/verify?token=demo",
		},
	}, notify.TGBotConfig{
		Enabled:   true,
		BotToken:  token,
		ChatID:    chatID,
		OnlyOTP:   false,
		PublicURL: pubURL,
		ProxyURL:  mail.ResolveEffectiveProxy("auto_proxy", "", saved.GlobalProxy),
	})
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
