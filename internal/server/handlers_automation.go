package server

import (
	"crypto/subtle"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/store"
)

func (s *Server) checkAutomationToken(w http.ResponseWriter, r *http.Request) bool {
	ip := s.clientIP(r)
	if ok, wait := s.checkAuthRateLimit(ip); !ok {
		writeError(w, http.StatusTooManyRequests, fmt.Sprintf("鉴权失败过多，请 %d 分钟后再试", int(wait.Minutes())+1))
		return false
	}

	if queryToken := strings.TrimSpace(r.URL.Query().Get("token")); queryToken != "" {
		s.recordAuthFailure(ip, "token-query:"+queryToken)
		writeError(w, http.StatusUnauthorized, "禁止在 URL 查询参数中传递令牌，请通过 Authorization: Bearer 或 X-API-Token 请求头传递")
		return false
	}

	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return false
	}
	expected := strings.TrimSpace(cfg.APIToken)
	if expected == "" {
		writeError(w, http.StatusForbidden, "尚未在设置中生成自动化接码 API Token")
		return false
	}

	provided := ""
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
		provided = strings.TrimSpace(authHeader[7:])
	}
	if provided == "" {
		provided = strings.TrimSpace(r.Header.Get("X-API-Token"))
	}

	if provided == "" || subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) != 1 {
		s.recordAuthFailure(ip, "token:"+provided)
		writeError(w, http.StatusUnauthorized, "无效的 API Token")
		return false
	}
	s.recordAuthSuccess(ip)
	return true
}

func parseWithinDuration(raw string, defaultDur time.Duration) time.Time {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "0" || s == "all" || s == "none" {
		return time.Time{}
	}
	if s == "" {
		if defaultDur <= 0 {
			return time.Time{}
		}
		return time.Now().Add(-defaultDur)
	}
	if sec, err := strconv.Atoi(s); err == nil && sec > 0 {
		return time.Now().Add(-time.Duration(sec) * time.Second)
	}
	if d, err := time.ParseDuration(s); err == nil && d > 0 {
		return time.Now().Add(-d)
	}
	return time.Now().Add(-defaultDur)
}

func parseWaitDuration(raw string) time.Duration {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || s == "0" {
		return 0
	}
	var d time.Duration
	if sec, err := strconv.Atoi(s); err == nil && sec > 0 {
		d = time.Duration(sec) * time.Second
	} else if parsed, err := time.ParseDuration(s); err == nil && parsed > 0 {
		d = parsed
	}
	if d > 60*time.Second {
		d = 60 * time.Second
	}
	return d
}

// OTPAuditEntry 记录一次通过验证码速递 Bot 接码 API 发起的只读查询审计条目（仅驻留内存，重启清空）
type OTPAuditEntry struct {
	Time      time.Time `json:"time"`
	ClientIP  string    `json:"client_ip"`
	UserAgent string    `json:"user_agent,omitempty"`
	ToFilter  string    `json:"to_filter,omitempty"`
	Sender    string    `json:"sender,omitempty"`
	Redacted  bool      `json:"redacted"`
	Found     bool      `json:"found"`
	MessageID int64     `json:"message_id,omitempty"`
	MatchedTo string    `json:"matched_to,omitempty"`
	HasOTP    bool      `json:"has_otp"`
	HasVerify bool      `json:"has_verify"`
}

func (s *Server) recordOTPAudit(entry OTPAuditEntry) {
	ua := strings.TrimSpace(entry.UserAgent)
	if runes := []rune(ua); len(runes) > 80 {
		ua = string(runes[:80])
	}
	entry.UserAgent = ua

	s.otpAuditMu.Lock()
	defer s.otpAuditMu.Unlock()
	const maxAuditEntries = 50
	s.otpAuditLogs = append(s.otpAuditLogs, entry)
	if len(s.otpAuditLogs) > maxAuditEntries {
		s.otpAuditLogs = append([]OTPAuditEntry(nil), s.otpAuditLogs[len(s.otpAuditLogs)-maxAuditEntries:]...)
	}
}

// handleOTPBotAudit 向本机/已鉴权管理界面提供最近的验证码速递 Bot 接码审计记录（按时间倒序）
func (s *Server) handleOTPBotAudit(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "需要本机或口令鉴权后才能查看接码审计日志")
		return
	}
	s.otpAuditMu.Lock()
	items := make([]OTPAuditEntry, 0, len(s.otpAuditLogs))
	for i := len(s.otpAuditLogs) - 1; i >= 0; i-- {
		items = append(items, s.otpAuditLogs[i])
	}
	s.otpAuditMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"count": len(items),
		"items": items,
	})
}

// handleAutomationLatestOTP 供外部注册机、浏览器脚本或本地自建扩展按收件号与发件人秒取最新验证码/确认链接（支持 ?wait=25s 事件驱动零延迟阻塞等码与 ?redact=1 最小脱敏零摘要模式）
func (s *Server) handleAutomationLatestOTP(w http.ResponseWriter, r *http.Request) {
	if !s.checkAutomationToken(w, r) {
		return
	}
	q := r.URL.Query()
	toEmail := q.Get("to")
	if toEmail == "" {
		toEmail = q.Get("email")
	}
	sender := q.Get("sender")
	if sender == "" {
		sender = q.Get("from")
	}
	since := parseWithinDuration(q.Get("within"), 30*time.Minute)
	unreadOnly := q.Get("unread_only") == "1"
	redact := q.Get("redact") == "1" || strings.EqualFold(q.Get("redact"), "true")
	afterID, _ := strconv.ParseInt(q.Get("after_id"), 10, 64)
	waitDur := parseWaitDuration(q.Get("wait"))

	queryOnce := func() ([]store.MessageSummary, error) {
		return s.store.QueryAutomationMessagesAfter(toEmail, sender, since, afterID, true, unreadOnly, 1)
	}

	items, err := queryOnce()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	if len(items) == 0 && waitDur > 0 {
		if s.manager != nil && s.shouldTriggerBotSyncAll(time.Now()) {
			if config.IsLite {
				// OnlyIn 轨道：精准唤醒匹配收件人或 Catch-All 候选账号的 OTP 突发热窗
				s.manager.ActivateOTPBurstForRecipient(toEmail, waitDur+15*time.Second)
			} else {
				s.manager.TriggerSyncAll()
			}
		}
		ch, unsubscribe := s.hub.Subscribe()
		defer unsubscribe()

		// 订阅完成后再做一次双检，消除订阅瞬间的竞态窗口
		items, err = queryOnce()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		if len(items) == 0 {
			timer := time.NewTimer(waitDur)
			defer timer.Stop()
		waitLoop:
			for {
				select {
				case <-r.Context().Done():
					return
				case <-timer.C:
					break waitLoop
				case _, open := <-ch:
					if !open {
						break waitLoop
					}
					items, err = queryOnce()
					if err != nil {
						writeError(w, http.StatusInternalServerError, err.Error())
						return
					}
					if len(items) > 0 {
						break waitLoop
					}
				}
			}
		}
	}

	ua := r.UserAgent()

	if len(items) == 0 {
		s.recordOTPAudit(OTPAuditEntry{
			Time:      time.Now(),
			ClientIP:  s.clientIP(r),
			UserAgent: ua,
			ToFilter:  toEmail,
			Sender:    sender,
			Redacted:  redact,
			Found:     false,
		})
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"found":      false,
			"otp_code":   "",
			"verify_url": "",
		})
		return
	}
	m := items[0]
	matchedTo := resolveAutomationToAddress(m.ToAddress, m.AccountEmail, toEmail)
	s.recordOTPAudit(OTPAuditEntry{
		Time:      time.Now(),
		ClientIP:  s.clientIP(r),
		UserAgent: ua,
		ToFilter:  toEmail,
		Sender:    sender,
		Redacted:  redact,
		Found:     true,
		MessageID: m.ID,
		MatchedTo: matchedTo,
		HasOTP:    m.OTPCode != "",
		HasVerify: m.VerifyURL != "",
	})
	resp := map[string]any{
		"ok":            true,
		"found":         true,
		"id":            m.ID,
		"mailbox":       m.Mailbox,
		"otp_code":      m.OTPCode,
		"verify_url":    m.VerifyURL,
		"subject":       m.Subject,
		"from_name":     m.FromName,
		"from_address":  m.FromAddress,
		"account_email": m.AccountEmail,
		"to_address":    matchedTo,
		"received_at":   m.ReceivedAt,
	}
	// redact=1 最小脱敏模式：不回传任何邮件摘要文本与正文，仅返回验证码/验证链接与收发元数据
	if !redact {
		resp["snippet"] = m.Snippet
	}
	writeJSON(w, http.StatusOK, resp)
}

// redactedAutomationMessageSummary 在 ?redact=1 最小脱敏模式下覆盖并省略内层 MessageSummary.Snippet 字段
type redactedAutomationMessageSummary struct {
	store.MessageSummary
	Snippet string `json:"snippet,omitempty"`
}

// handleAutomationListMessages 供外部脚本批量拉取最近收件 JSON 列表（支持 ?redact=1 最小脱敏零摘要模式）
func (s *Server) handleAutomationListMessages(w http.ResponseWriter, r *http.Request) {
	if !s.checkAutomationToken(w, r) {
		return
	}
	q := r.URL.Query()
	toEmail := q.Get("to")
	if toEmail == "" {
		toEmail = q.Get("email")
	}
	sender := q.Get("sender")
	if sender == "" {
		sender = q.Get("from")
	}
	since := parseWithinDuration(q.Get("within"), 0)
	onlyOTP := q.Get("only_otp") == "1"
	unreadOnly := q.Get("unread_only") == "1"
	redact := q.Get("redact") == "1" || strings.EqualFold(q.Get("redact"), "true")
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 {
		limit = 10
	}

	items, err := s.store.QueryAutomationMessages(toEmail, sender, since, onlyOTP, unreadOnly, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	hasOTP := false
	hasVerify := false
	for i := range items {
		items[i].ToAddress = resolveAutomationToAddress(items[i].ToAddress, items[i].AccountEmail, toEmail)
		if items[i].OTPCode != "" {
			hasOTP = true
		}
		if items[i].VerifyURL != "" {
			hasVerify = true
		}
	}
	auditEntry := OTPAuditEntry{
		Time:      time.Now(),
		ClientIP:  s.clientIP(r),
		UserAgent: r.UserAgent(),
		ToFilter:  toEmail,
		Sender:    sender,
		Redacted:  redact,
		Found:     len(items) > 0,
		HasOTP:    hasOTP,
		HasVerify: hasVerify,
	}
	if len(items) > 0 {
		auditEntry.MessageID = items[0].ID
		auditEntry.MatchedTo = items[0].ToAddress
	}
	s.recordOTPAudit(auditEntry)

	var outItems any = items
	if redact {
		redactedItems := make([]redactedAutomationMessageSummary, len(items))
		for i := range items {
			items[i].Snippet = ""
			redactedItems[i] = redactedAutomationMessageSummary{MessageSummary: items[i]}
		}
		outItems = redactedItems
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"count": len(items),
		"items": outItems,
	})
}

func resolveAutomationToAddress(toAddr, accountEmail, queryTo string) string {
	trimmed := strings.TrimSpace(toAddr)
	if trimmed == "" {
		return accountEmail
	}
	target := strings.ToLower(strings.TrimSpace(queryTo))
	if target != "" && strings.Contains(trimmed, ",") {
		for _, part := range strings.Split(trimmed, ",") {
			candidate := strings.Trim(strings.TrimSpace(part), "<> ")
			if strings.EqualFold(candidate, target) {
				return candidate
			}
		}
	}
	return trimmed
}
