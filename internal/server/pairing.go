package server

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"time"
)

type pairTicket struct {
	expiresAt time.Time
}

const pairTicketTTL = 120 * time.Second

func (s *Server) handleCreatePairing(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth && !s.isForwardAuthAuthenticated(r) {
		cfg, err := s.store.GetSettings()
		if err != nil {
			writeError(w, http.StatusInternalServerError, "读取安全配置失败")
			return
		}
		if !s.hasValidAuthCookie(r, cfg) {
			writeError(w, http.StatusForbidden, "仅允许已认证管理端生成手机配对码")
			return
		}
	}

	var req struct {
		BaseURL string `json:"base_url"`
		Target  string `json:"target"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, true, "请求参数格式错误") {
		return
	}

	base := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if base == "" {
		base = s.resolveDefaultPairingBaseURL(r)
	}

	target := strings.TrimSpace(req.Target)
	if target != "/" && target != "/tg" {
		target = "/tg"
	}

	var raw [12]byte
	if _, err := rand.Read(raw[:]); err != nil {
		writeError(w, http.StatusInternalServerError, "生成随机配对票据失败")
		return
	}
	ticket := hex.EncodeToString(raw[:])
	now := time.Now()

	s.pairMu.Lock()
	for k, v := range s.pairTickets {
		if now.After(v.expiresAt) {
			delete(s.pairTickets, k)
		}
	}
	// 控制最大并发活跃票据数，防止内存膨胀
	if len(s.pairTickets) >= 24 {
		for k := range s.pairTickets {
			delete(s.pairTickets, k)
			break
		}
	}
	s.pairTickets[ticket] = pairTicket{expiresAt: now.Add(pairTicketTTL)}
	s.pairMu.Unlock()

	pairURL := fmt.Sprintf("%s/api/pairing/claim?t=%s&to=%s", base, ticket, target)
	svg, err := RenderQRSVG(pairURL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"ticket":     ticket,
		"pair_url":   pairURL,
		"claim_url":  pairURL,
		"qr_svg":     svg,
		"expires_in": int(pairTicketTTL.Seconds()),
	})
}

func (s *Server) resolveDefaultPairingBaseURL(r *http.Request) string {
	if s.store != nil {
		if cfg, err := s.store.GetSettings(); err == nil {
			if pub := strings.TrimRight(strings.TrimSpace(cfg.PublicURL), "/"); pub != "" {
				return pub
			}
		}
	}
	scheme := "http"
	if isForwardedHTTPS(r) {
		scheme = "https"
	}
	host := strings.TrimSpace(r.Host)
	if !isLoopbackRequest(r) && host != "" && !isAllowedLoopbackHost(host) && isSafeHostHeader(host) {
		return fmt.Sprintf("%s://%s", scheme, host)
	}
	if urls := discoverLANURLs(s.cfg.Port); len(urls) > 0 {
		return urls[0]
	}
	if isSafeHostHeader(host) && host != "" {
		return fmt.Sprintf("%s://%s", scheme, host)
	}
	return fmt.Sprintf("http://127.0.0.1:%d", s.cfg.Port)
}

func isSafeHostHeader(host string) bool {
	if host == "" || len(host) > 255 {
		return false
	}
	for i := 0; i < len(host); i++ {
		c := host[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
			c == '.' || c == '-' || c == ':' || c == '[' || c == ']' {
			continue
		}
		return false
	}
	return true
}
func (s *Server) handleClaimPairing(w http.ResponseWriter, r *http.Request) {
	ip := s.clientIP(r)
	if ok, wait := s.checkAuthRateLimit(ip); !ok {
		http.Error(w, fmt.Sprintf("尝试过于频繁，请 %d 分钟后再试", int(wait.Minutes())+1), http.StatusTooManyRequests)
		return
	}

	ticket := strings.TrimSpace(r.URL.Query().Get("t"))
	target := strings.TrimSpace(r.URL.Query().Get("to"))
	if target != "/" && target != "/tg" {
		target = "/tg"
	}

	now := time.Now()
	valid := false
	s.pairMu.Lock()
	if entry, ok := s.pairTickets[ticket]; ok {
		delete(s.pairTickets, ticket) // 阅后即焚，单次有效
		if now.Before(entry.expiresAt) {
			valid = true
		}
	}
	s.pairMu.Unlock()

	if !valid {
		s.recordAuthFailure(ip, "pair:"+ticket)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>配对码已失效</title><style>body{margin:0;font-family:-apple-system,sans-serif;padding:48px 24px;text-align:center;background:#f8fafc;color:#334155}@media(prefers-color-scheme:dark){body{background:#020617;color:#e2e8f0}}</style></head><body><h3>配对二维码已过期或已被使用</h3><p>请在电脑端「设置 → 手机与推送」中点击刷新二维码后重新扫描。</p></body></html>`))
		return
	}

	s.recordAuthSuccess(ip)
	cfg, err := s.store.GetSettings()
	if err != nil {
		http.Error(w, "读取安全配置失败", http.StatusInternalServerError)
		return
	}
	s.issueAuthCookie(w, r, cfg)
	http.Redirect(w, r, target, http.StatusFound)
}

func (s *Server) handleRevokeSessions(w http.ResponseWriter, r *http.Request) {
	if !isLoopbackRequest(r) && !s.cfg.RequireAuth && !s.isForwardAuthAuthenticated(r) {
		writeError(w, http.StatusForbidden, "仅允许在管理端吊销外部设备会话")
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	cfg.SessionEpoch++
	if err := s.store.SaveSettings(cfg); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	// 清空未使用的配对票据；若当前为云端管理员自身操作，为其同步续签新纪元 Cookie
	s.pairMu.Lock()
	s.pairTickets = make(map[string]pairTicket)
	s.pairMu.Unlock()
	if s.cfg.RequireAuth {
		s.issueAuthCookie(w, r, cfg)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"session_epoch": cfg.SessionEpoch,
	})
}
