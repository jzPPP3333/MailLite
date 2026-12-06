package server

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"mailbox-hub/internal/store"
)

func (s *Server) handleGenerateAPIToken(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "局域网免密访问模式下禁止重置自动化 API 令牌")
		return
	}
	var req struct {
		Clear bool `json:"clear"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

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

func (s *Server) checkAutomationToken(w http.ResponseWriter, r *http.Request) bool {
	ip := s.clientIP(r)
	if ok, wait := s.checkAuthRateLimit(ip); !ok {
		writeError(w, http.StatusTooManyRequests, fmt.Sprintf("鉴权失败过多，请 %d 分钟后再试", int(wait.Minutes())+1))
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
	if provided == "" {
		provided = strings.TrimSpace(r.URL.Query().Get("token"))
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

// handleAutomationLatestOTP 供外部注册机、浏览器脚本或 CLI 按收件号与发件人秒取最新验证码/确认链接（支持 ?wait=25s 事件驱动零延迟阻塞等码）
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
		if s.manager != nil {
			s.manager.TriggerSyncAll()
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

	if len(items) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"found":      false,
			"otp_code":   "",
			"verify_url": "",
		})
		return
	}
	m := items[0]
	writeJSON(w, http.StatusOK, map[string]any{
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
		"to_address":    resolveAutomationToAddress(m.ToAddress, m.AccountEmail, toEmail),
		"received_at":   m.ReceivedAt,
		"snippet":       m.Snippet,
	})
}

// handleAutomationListMessages 供外部脚本批量拉取最近收件 JSON 列表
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
	since := parseWithinDuration(q.Get("within"), 0)
	onlyOTP := q.Get("only_otp") == "1"
	unreadOnly := q.Get("unread_only") == "1"
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 {
		limit = 10
	}

	items, err := s.store.QueryAutomationMessages(toEmail, sender, since, onlyOTP, unreadOnly, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	for i := range items {
		items[i].ToAddress = resolveAutomationToAddress(items[i].ToAddress, items[i].AccountEmail, toEmail)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"count": len(items),
		"items": items,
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
