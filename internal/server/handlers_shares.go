package server

import (
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sync/semaphore"
	"golang.org/x/time/rate"

	"mailbox-hub/internal/store"
)

const (
	shareLimiterRatePerSec    = 2
	shareLimiterBurst         = 8
	shareLimiterMaxBuckets    = 2048
	sharePollConcurrencyLimit = 3
	sharePollMaxWaitSec       = 25
	sharePollFallbackSec      = 2
	shareFeedDefaultLimit     = 50
	shareFeedMaxLimit         = 100
)

//go:embed templates/share_view.html
var shareViewHTMLBytes []byte

var (
	shareViewScriptHash = func() string {
		raw := string(shareViewHTMLBytes)
		start := strings.Index(raw, "<script>")
		end := strings.LastIndex(raw, "</script>")
		if start < 0 || end <= start+len("<script>") {
			panic("share_view.html missing inline <script>...</script> block")
		}
		scriptBody := raw[start+len("<script>") : end]
		sum := sha256.Sum256([]byte(scriptBody))
		return base64.StdEncoding.EncodeToString(sum[:])
	}()
	shareTokenPattern = regexp.MustCompile(`^mhs_[0-9a-fA-F]{64}$`)
)

type shareIPBucket struct {
	limiter  *rate.Limiter
	lastSeen time.Time
}

type createShareRequest struct {
	AccountID         int64    `json:"account_id"`
	Label             string   `json:"label"`
	AllowedRecipients []string `json:"allowed_recipients"`
	OTPOnly           bool     `json:"otp_only"`
	TTLSeconds        int      `json:"ttl_seconds"`
}

type shareFeedResponse struct {
	Messages         []store.SharedMessageView `json:"messages"`
	Count            int                       `json:"count"`
	ExpiresAt        time.Time                 `json:"expires_at"`
	WaitSec          int                       `json:"wait_sec"`
	SuggestedPollSec int                       `json:"suggested_poll_sec,omitempty"`
}

func (s *Server) initShareGate() {
	s.shareLimitMu.Lock()
	if s.shareLimiters == nil {
		s.shareLimiters = make(map[string]*shareIPBucket)
	}
	s.shareLimitMu.Unlock()
	if s.sharePollSem == nil {
		s.sharePollSem = semaphore.NewWeighted(sharePollConcurrencyLimit)
	}
}

func (s *Server) registerShareRoutes() {
	s.mux.HandleFunc("GET /s", s.handleSharePage)
	s.mux.HandleFunc("GET /s/{token}", s.handleShareRedirect)
	s.mux.HandleFunc("GET /api/share/v1/feed", s.handleShareFeed)
	s.mux.HandleFunc("GET /api/shares", s.handleListShares)
	s.mux.HandleFunc("POST /api/shares", s.handleCreateShare)
	s.mux.HandleFunc("POST /api/shares/{id}/revoke", s.handleRevokeShare)
	s.mux.HandleFunc("DELETE /api/shares/{id}", s.handleDeleteShare)
}

func sharePageCSP() string {
	return "default-src 'none'; script-src 'sha256-" + shareViewScriptHash + "'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
}

func (s *Server) handleSharePage(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", sharePageCSP())
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Cache-Control", "no-store, no-cache, must-revalidate")
	h.Set("X-Frame-Options", "DENY")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(shareViewHTMLBytes)
}

func (s *Server) handleShareRedirect(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	if !shareTokenPattern.MatchString(token) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Location", "/s#"+strings.ToLower(token))
	w.WriteHeader(http.StatusSeeOther)
}

func (s *Server) allowShareRequest(ip string) bool {
	s.initShareGate()
	s.shareLimitMu.Lock()
	defer s.shareLimitMu.Unlock()
	now := time.Now()
	bucket, ok := s.shareLimiters[ip]
	if !ok {
		if len(s.shareLimiters) >= shareLimiterMaxBuckets {
			var (
				expiredVictim string
				expiredSeen   time.Time
				oldestVictim  string
				oldestSeen    time.Time
			)
			for key, item := range s.shareLimiters {
				if now.Sub(item.lastSeen) > 30*time.Second {
					if expiredVictim == "" || item.lastSeen.Before(expiredSeen) {
						expiredVictim = key
						expiredSeen = item.lastSeen
					}
				}
				if oldestVictim == "" || item.lastSeen.Before(oldestSeen) {
					oldestVictim = key
					oldestSeen = item.lastSeen
				}
			}
			victim := expiredVictim
			if victim == "" {
				victim = oldestVictim
			}
			if victim != "" {
				delete(s.shareLimiters, victim)
			}
		}
		bucket = &shareIPBucket{limiter: rate.NewLimiter(rate.Limit(shareLimiterRatePerSec), shareLimiterBurst)}
		s.shareLimiters[ip] = bucket
	}
	bucket.lastSeen = now
	return bucket.limiter.Allow()
}

func extractShareBearerToken(header string) string {
	raw := strings.TrimSpace(header)
	if len(raw) < 7 || !strings.EqualFold(raw[:7], "bearer ") {
		return ""
	}
	return strings.TrimSpace(raw[7:])
}

func parseNonNegInt(raw string) int64 {
	v, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || v < 0 {
		return 0
	}
	return v
}

func parseWaitSec(raw string) int {
	v, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || v < 0 {
		return 0
	}
	if v > sharePollMaxWaitSec {
		return sharePollMaxWaitSec
	}
	return v
}

func parseShareLimit(raw string) int {
	v, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || v <= 0 {
		return shareFeedDefaultLimit
	}
	if v > shareFeedMaxLimit {
		return shareFeedMaxLimit
	}
	return v
}

func isNewMessageEvent(raw []byte) bool {
	var evt struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(raw, &evt); err != nil {
		return false
	}
	return evt.Type == "new_message"
}

func (s *Server) handleShareFeed(w http.ResponseWriter, r *http.Request) {
	s.initShareGate()
	if !s.allowShareRequest(s.clientIP(r)) {
		writeError(w, http.StatusTooManyRequests, "请求过于频繁，请稍后再试")
		return
	}
	// 仅接受 Authorization: Bearer 头传递令牌，协议层拒绝 URL Query 令牌以防访问日志/Referer 泄漏
	if _, hasQueryToken := r.URL.Query()["token"]; hasQueryToken {
		writeError(w, http.StatusUnauthorized, "分享令牌无效")
		return
	}
	token := extractShareBearerToken(r.Header.Get("Authorization"))
	if token == "" || !store.IsValidShareToken(token) {
		writeError(w, http.StatusUnauthorized, "分享令牌无效")
		return
	}
	share, err := s.store.LookupActiveShareByToken(token)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "分享链接已失效或已过期")
		return
	}

	q := r.URL.Query()
	afterID := parseNonNegInt(q.Get("after_id"))
	waitSec := parseWaitSec(q.Get("wait_sec"))
	limit := parseShareLimit(q.Get("limit"))
	if afterID == 0 {
		_ = s.store.TouchShareAccess(share.ID)
	}

	messages, err := s.store.ListMessagesForShare(share, afterID, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	suggestedPollSec := 0
	if len(messages) == 0 && waitSec > 0 && s.hub != nil {
		if s.sharePollSem != nil && s.sharePollSem.TryAcquire(1) {
			ch, unsubscribe := s.hub.Subscribe()
			timer := time.NewTimer(time.Duration(waitSec) * time.Second)
		waitLoop:
			for {
				select {
				case <-r.Context().Done():
					break waitLoop
				case <-timer.C:
					break waitLoop
				case raw, open := <-ch:
					if !open {
						break waitLoop
					}
					if !isNewMessageEvent(raw) {
						continue
					}
					// 长轮询阻塞期间分享链接可能已被吊销或过期：收到唤醒后必须重新校验令牌有效，禁止继续吐出新邮件
					if _, vErr := s.store.LookupActiveShareByToken(token); vErr != nil {
						unsubscribe()
						timer.Stop()
						s.sharePollSem.Release(1)
						writeError(w, http.StatusUnauthorized, "分享链接已失效或已过期")
						return
					}
					refreshed, qErr := s.store.ListMessagesForShare(share, afterID, limit)
					if qErr != nil {
						unsubscribe()
						timer.Stop()
						s.sharePollSem.Release(1)
						writeError(w, http.StatusInternalServerError, qErr.Error())
						return
					}
					if len(refreshed) > 0 {
						messages = refreshed
						break waitLoop
					}
				}
			}
			timer.Stop()
			unsubscribe()
			s.sharePollSem.Release(1)
		} else {
			// 长轮询槽位已满时不阻塞，直接返回空列表与建议轮询间隔
			suggestedPollSec = sharePollFallbackSec
		}
	}
	if messages == nil {
		messages = []store.SharedMessageView{}
	}
	writeJSON(w, http.StatusOK, shareFeedResponse{
		Messages:         messages,
		Count:            len(messages),
		ExpiresAt:        share.ExpiresAt,
		WaitSec:          waitSec,
		SuggestedPollSec: suggestedPollSec,
	})
}

func (s *Server) handleListShares(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusUnauthorized, "需要管理员权限")
		return
	}
	var accountID int64
	if raw := strings.TrimSpace(r.URL.Query().Get("account_id")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed <= 0 {
			writeError(w, http.StatusBadRequest, "无效的账号 ID")
			return
		}
		accountID = parsed
	}
	list, err := s.store.ListAccountShares(accountID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.AccountShare{}
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateShare(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusUnauthorized, "需要管理员权限")
		return
	}
	var req createShareRequest
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数格式错误") {
		return
	}
	if req.AccountID <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	share, rawToken, err := s.store.CreateAccountShare(req.AccountID, req.Label, req.AllowedRecipients, req.OTPOnly, req.TTLSeconds)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"share":      share,
		"token":      rawToken,
		"share_path": "/s#" + rawToken,
	})
}

func parseSharePathID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(strings.TrimSpace(r.PathValue("id")), 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func (s *Server) handleRevokeShare(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusUnauthorized, "需要管理员权限")
		return
	}
	id, ok := parseSharePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的分享 ID")
		return
	}
	if err := s.store.RevokeAccountShare(id); err != nil {
		if err == store.ErrShareNotFound {
			writeError(w, http.StatusNotFound, "未找到该分享记录")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDeleteShare(w http.ResponseWriter, r *http.Request) {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusUnauthorized, "需要管理员权限")
		return
	}
	id, ok := parseSharePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的分享 ID")
		return
	}
	if err := s.store.DeleteAccountShare(id); err != nil {
		if err == store.ErrShareNotFound {
			writeError(w, http.StatusNotFound, "未找到该分享记录")
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
