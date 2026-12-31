package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

const (
	tokenAPITestHost         = "127.0.0.1:18892"
	tokenAPITestLANHost      = "192.168.1.10:18892"
	tokenAPITestLoopbackAddr = "127.0.0.1:51001"
	tokenAPITestLANAddr      = "192.168.1.50:51001"
	tokenAPITestAPIToken     = "mht_token_api_auth_test_123456"
	tokenAPITestOTPCode      = "864209"
)

type tokenAPITestEnv struct {
	srv      *Server
	st       *store.Store
	hub      *notify.Hub
	apiToken string
	botToken string
	bot      store.AgentBot
	account  store.Account
	msgID    int64
}

func newTokenAPITestEnv(t *testing.T, requireAuth, allowLAN bool) *tokenAPITestEnv {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		Host:        "127.0.0.1",
		Port:        18892,
		DataDir:     dir,
		DisableKey:  true,
		RequireAuth: requireAuth,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	if err := st.SaveSettings(store.SystemSettings{
		AllowLAN:         allowLAN,
		AccessPIN:        "246810",
		APIToken:         tokenAPITestAPIToken,
		IdleKeepaliveSec: 55,
	}); err != nil {
		t.Fatal(err)
	}

	hub := notify.NewHub()
	srv := New(cfg, st, nil, hub)

	enabled := true
	account, err := st.CreateAccount(store.AccountInput{
		Email:    "owner@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret",
		Enabled:  &enabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   account.ID,
		UID:         1,
		FromAddress: "bank@example.com",
		ToAddress:   "owner@example.com",
		Subject:     "Sensitive Subject " + tokenAPITestOTPCode,
		Snippet:     "TOP_SECRET_SNIPPET " + tokenAPITestOTPCode,
		TextBody:    "Your verification code is " + tokenAPITestOTPCode + ".",
		OTPCode:     tokenAPITestOTPCode,
		ReceivedAt:  time.Now(),
	})
	if err != nil {
		t.Fatal(err)
	}
	bot, botToken, err := st.CreateAgentBot(store.AgentBotCreateInput{
		Name:           "Token API Test Bot",
		Username:       "token_api_test_bot",
		AllowedTargets: "*@example.com",
	})
	if err != nil {
		t.Fatal(err)
	}
	return &tokenAPITestEnv{
		srv:      srv,
		st:       st,
		hub:      hub,
		apiToken: tokenAPITestAPIToken,
		botToken: botToken,
		bot:      bot,
		account:  *account,
		msgID:    msgID,
	}
}

func performServerRequest(srv *Server, req *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	return rec
}

func newTokenAPIRequest(method, target, remoteAddr, host string) *http.Request {
	req := httptest.NewRequest(method, target, nil)
	req.RemoteAddr = remoteAddr
	req.Host = host
	return req
}

func assertNoTokenAPIMetadata(t *testing.T, body string) {
	t.Helper()
	for _, secret := range []string{
		tokenAPITestOTPCode,
		"Sensitive Subject",
		"bank@example.com",
		"TOP_SECRET_SNIPPET",
		"owner@example.com",
	} {
		if strings.Contains(body, secret) {
			t.Fatalf("令牌 API 拒绝响应泄漏了邮件元数据 %q: %s", secret, body)
		}
	}
}

func TestTokenAPIsRequireLANMatrix(t *testing.T) {
	for _, requireAuth := range []bool{false, true} {
		for _, allowLAN := range []bool{false, true} {
			name := fmt.Sprintf("RequireAuth=%t_AllowLAN=%t", requireAuth, allowLAN)
			t.Run(name, func(t *testing.T) {
				env := newTokenAPITestEnv(t, requireAuth, allowLAN)
				endpoints := []struct {
					name  string
					path  string
					token string
				}{
					{name: "mht", path: "/api/v1/otp/latest?to=owner@example.com", token: env.apiToken},
					{name: "mhb", path: "/api/bot/v1/getMe", token: env.botToken},
				}
				for _, endpoint := range endpoints {
					req := newTokenAPIRequest(http.MethodGet, endpoint.path, tokenAPITestLANAddr, tokenAPITestLANHost)
					req.Header.Set("Authorization", "Bearer "+endpoint.token)
					rec := performServerRequest(env.srv, req)
					if allowLAN {
						if rec.Code != http.StatusOK {
							t.Fatalf("%s %s AllowLAN=true direct LAN with valid header token expected 200, got %d (%s)", name, endpoint.name, rec.Code, rec.Body.String())
						}
						continue
					}
					if rec.Code != http.StatusForbidden {
						t.Fatalf("%s %s AllowLAN=false direct LAN with valid header token expected 403, got %d (%s)", name, endpoint.name, rec.Code, rec.Body.String())
					}
					assertNoTokenAPIMetadata(t, rec.Body.String())
				}
				if !allowLAN {
					req := newTokenAPIRequest(http.MethodGet, "/api/v1/otp/latest?to=owner@example.com", tokenAPITestLoopbackAddr, tokenAPITestHost)
					req.Header.Set("Authorization", "Bearer "+env.apiToken)
					rec := performServerRequest(env.srv, req)
					if rec.Code != http.StatusOK {
						t.Fatalf("%s loopback direct with valid Bearer must remain allowed, got %d (%s)", name, rec.Code, rec.Body.String())
					}
				}
			})
		}
	}
}

func TestTokenAPIsRejectInvalidHost(t *testing.T) {
	env := newTokenAPITestEnv(t, false, false)
	invalidHosts := []string{
		"evil.example:18892",
		"127.0.0.1.evil.example",
		"127.0.0.1:99999",
	}
	endpoints := []struct {
		name  string
		path  string
		token string
	}{
		{name: "mht", path: "/api/v1/otp/latest?to=owner@example.com", token: env.apiToken},
		{name: "mhb", path: "/api/bot/v1/getMe", token: env.botToken},
	}
	for _, invalidHost := range invalidHosts {
		for _, endpoint := range endpoints {
			req := newTokenAPIRequest(http.MethodGet, endpoint.path, tokenAPITestLoopbackAddr, invalidHost)
			req.Header.Set("Authorization", "Bearer "+endpoint.token)
			rec := performServerRequest(env.srv, req)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("%s loopback with invalid Host %q expected 403, got %d (%s)", endpoint.name, invalidHost, rec.Code, rec.Body.String())
			}
			assertNoTokenAPIMetadata(t, rec.Body.String())
		}
	}
}

func TestTokenAPIsRejectProxyForwardHeaders(t *testing.T) {
	env := newTokenAPITestEnv(t, false, true)
	proxyHeaders := []struct {
		name  string
		value string
	}{
		{name: "X-Forwarded-For", value: "203.0.113.9"},
		{name: "X-Real-IP", value: "203.0.113.9"},
		{name: "CF-Connecting-IP", value: "203.0.113.9"},
		{name: "Forwarded", value: "for=203.0.113.9"},
		{name: "X-Forwarded-Proto", value: "https"},
	}
	endpoints := []struct {
		name  string
		path  string
		token string
	}{
		{name: "mht", path: "/api/v1/otp/latest?to=owner@example.com", token: env.apiToken},
		{name: "mhb", path: "/api/bot/v1/getMe", token: env.botToken},
	}
	for _, header := range proxyHeaders {
		for _, endpoint := range endpoints {
			for _, source := range []struct {
				label  string
				remote string
				host   string
			}{
				{label: "loopback-peer", remote: tokenAPITestLoopbackAddr, host: tokenAPITestHost},
				{label: "lan-peer", remote: tokenAPITestLANAddr, host: tokenAPITestLANHost},
			} {
				req := newTokenAPIRequest(http.MethodGet, endpoint.path, source.remote, source.host)
				req.Header.Set("Authorization", "Bearer "+endpoint.token)
				req.Header.Set(header.name, header.value)
				rec := performServerRequest(env.srv, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("%s %s %s with proxy header %s expected 403, got %d (%s)", endpoint.name, source.label, header.name, header.name, rec.Code, rec.Body.String())
				}
				assertNoTokenAPIMetadata(t, rec.Body.String())
			}
		}
	}
}

func TestTokenAPIsRejectTailscalePeer(t *testing.T) {
	for _, requireAuth := range []bool{false, true} {
		env := newTokenAPITestEnv(t, requireAuth, true)
		for _, remoteAddr := range []string{"100.64.0.10:51001", "100.77.25.117:44321", "[fd7a:115c:a1e0::10]:51001"} {
			endpoints := []struct {
				name  string
				path  string
				token string
			}{
				{name: "mht", path: "/api/v1/otp/latest?to=owner@example.com", token: env.apiToken},
				{name: "mhb", path: "/api/bot/v1/getMe", token: env.botToken},
			}
			for _, endpoint := range endpoints {
				req := newTokenAPIRequest(http.MethodGet, endpoint.path, remoteAddr, "100.64.0.10:18892")
				req.Header.Set("Authorization", "Bearer "+endpoint.token)
				rec := performServerRequest(env.srv, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("RequireAuth=%t %s Tailscale peer %s expected 403, got %d (%s)", requireAuth, endpoint.name, remoteAddr, rec.Code, rec.Body.String())
				}
				assertNoTokenAPIMetadata(t, rec.Body.String())
			}
		}
	}
}

func TestIsTailscaleIP(t *testing.T) {
	cases := []struct {
		name string
		ip   string
		want bool
	}{
		{name: "ipv4-cgnat-first", ip: "100.64.0.1", want: true},
		{name: "ipv4-cgnat-last", ip: "100.127.255.254", want: true},
		{name: "ipv6-ula", ip: "fd7a:115c:a1e0:1234::1", want: true},
		{name: "ipv6-ula-boundary", ip: "fd7a:115c:a1e0:ffff:ffff:ffff:ffff:ffff", want: true},
		{name: "ipv6-outside-ula", ip: "fd7a:115c:a1e1::1", want: false},
		{name: "private-ipv4", ip: "192.168.1.1", want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isTailscaleIP(net.ParseIP(tc.ip)); got != tc.want {
				t.Fatalf("isTailscaleIP(%q) = %t, want %t", tc.ip, got, tc.want)
			}
		})
	}
}

func TestTokenAPIsRejectQueryToken(t *testing.T) {
	env := newTokenAPITestEnv(t, false, true)
	cases := []struct {
		name        string
		path        string
		headerToken string
		remoteAddr  string
		host        string
	}{
		{name: "mht-loopback-query-only", path: "/api/v1/otp/latest?to=owner@example.com&token=" + env.apiToken, remoteAddr: tokenAPITestLoopbackAddr, host: tokenAPITestHost},
		{name: "mht-loopback-header-and-query", path: "/api/v1/otp/latest?to=owner@example.com&token=" + env.apiToken, headerToken: env.apiToken, remoteAddr: tokenAPITestLoopbackAddr, host: tokenAPITestHost},
		{name: "mht-lan-query-only", path: "/api/v1/otp/latest?to=owner@example.com&token=" + env.apiToken, remoteAddr: tokenAPITestLANAddr, host: tokenAPITestLANHost},
		{name: "mht-lan-header-and-query", path: "/api/v1/otp/latest?to=owner@example.com&token=" + env.apiToken, headerToken: env.apiToken, remoteAddr: tokenAPITestLANAddr, host: tokenAPITestLANHost},
		{name: "mhb-loopback-query-only", path: "/api/bot/v1/getMe?token=" + env.botToken, remoteAddr: tokenAPITestLoopbackAddr, host: tokenAPITestHost},
		{name: "mhb-loopback-header-and-query", path: "/api/bot/v1/getMe?token=" + env.botToken, headerToken: env.botToken, remoteAddr: tokenAPITestLoopbackAddr, host: tokenAPITestHost},
		{name: "mhb-lan-query-only", path: "/api/bot/v1/getMe?token=" + env.botToken, remoteAddr: tokenAPITestLANAddr, host: tokenAPITestLANHost},
		{name: "mhb-lan-header-and-query", path: "/api/bot/v1/getMe?token=" + env.botToken, headerToken: env.botToken, remoteAddr: tokenAPITestLANAddr, host: tokenAPITestLANHost},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env.srv.ClearAuthLocks()
			req := newTokenAPIRequest(http.MethodGet, tc.path, tc.remoteAddr, tc.host)
			if tc.headerToken != "" {
				req.Header.Set("Authorization", "Bearer "+tc.headerToken)
			}
			rec := performServerRequest(env.srv, req)
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("expected 401 rejecting query token on %s, got %d (%s)", tc.name, rec.Code, rec.Body.String())
			}
			assertNoTokenAPIMetadata(t, rec.Body.String())
		})
	}
}

func TestTokenAPIsAllowLoopbackWithBearer(t *testing.T) {
	env := newTokenAPITestEnv(t, true, false)
	for _, host := range []string{"127.0.0.1:18892", "localhost:18892", "[::1]:18892"} {
		req := newTokenAPIRequest(http.MethodGet, "/api/v1/otp/latest?to=owner@example.com", tokenAPITestLoopbackAddr, host)
		req.Header.Set("Authorization", "Bearer "+env.apiToken)
		rec := performServerRequest(env.srv, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("loopback Bearer with Host %q expected 200, got %d (%s)", host, rec.Code, rec.Body.String())
		}
		var payload struct {
			Found   bool   `json:"found"`
			OTPCode string `json:"otp_code"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
			t.Fatal(err)
		}
		if !payload.Found || payload.OTPCode != tokenAPITestOTPCode {
			t.Fatalf("loopback Bearer with Host %q unexpected payload: %+v", host, payload)
		}
	}

	headerCases := []struct {
		name   string
		path   string
		header string
		value  string
	}{
		{name: "mht-x-api-token", path: "/api/v1/otp/latest?to=owner@example.com", header: "X-API-Token", value: env.apiToken},
		{name: "mhb-bearer", path: "/api/bot/v1/getMe", header: "Authorization", value: "Bearer " + env.botToken},
		{name: "mhb-x-bot-token", path: "/api/bot/v1/getMe", header: "X-Bot-Token", value: env.botToken},
		{name: "mhb-x-api-token", path: "/api/bot/v1/getMe", header: "X-API-Token", value: env.botToken},
	}
	for _, tc := range headerCases {
		req := newTokenAPIRequest(http.MethodGet, tc.path, tokenAPITestLoopbackAddr, tokenAPITestHost)
		req.Header.Set(tc.header, tc.value)
		rec := performServerRequest(env.srv, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("loopback %s expected 200, got %d (%s)", tc.name, rec.Code, rec.Body.String())
		}
	}
}

func TestAutomationLatestOTPWaitAndIdempotent(t *testing.T) {
	env := newTokenAPITestEnv(t, false, false)
	request := func(path string) (int, map[string]any, time.Duration) {
		req := newTokenAPIRequest(http.MethodGet, path, tokenAPITestLoopbackAddr, tokenAPITestHost)
		req.Header.Set("Authorization", "Bearer "+env.apiToken)
		started := time.Now()
		rec := performServerRequest(env.srv, req)
		var payload map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
			t.Fatalf("decode OTP response: %v, body=%s", err, rec.Body.String())
		}
		return rec.Code, payload, time.Since(started)
	}

	firstCode, first, firstElapsed := request("/api/v1/otp/latest?to=owner@example.com&wait=1s")
	if firstCode != http.StatusOK || first["found"] != true || first["id"] != float64(env.msgID) || first["otp_code"] != tokenAPITestOTPCode {
		t.Fatalf("first OTP lookup unexpected: code=%d payload=%v", firstCode, first)
	}
	secondCode, second, secondElapsed := request("/api/v1/otp/latest?to=owner@example.com&wait=1s")
	if secondCode != http.StatusOK || second["found"] != true || second["id"] != float64(env.msgID) || second["otp_code"] != tokenAPITestOTPCode {
		t.Fatalf("repeated OTP lookup must be idempotent: code=%d payload=%v", secondCode, second)
	}
	if firstElapsed > 500*time.Millisecond || secondElapsed > 500*time.Millisecond {
		t.Fatalf("existing OTP must bypass wait, elapsed=%v and %v", firstElapsed, secondElapsed)
	}

	lastCode, last, lastElapsed := request(fmt.Sprintf("/api/v1/otp/latest?to=owner@example.com&after_id=%d&wait=20ms", env.msgID))
	if lastCode != http.StatusOK || last["found"] != false || last["otp_code"] != "" {
		t.Fatalf("after_id wait should return an empty result without consuming the prior OTP: code=%d payload=%v", lastCode, last)
	}
	if lastElapsed < 10*time.Millisecond || lastElapsed > 500*time.Millisecond {
		t.Fatalf("after_id wait duration outside expected range: %v", lastElapsed)
	}
}

func TestTokenAPIsBadTokenStillCountsWithWait(t *testing.T) {
	cases := []struct {
		name      string
		path      string
		badPrefix string
		goodToken func(env *tokenAPITestEnv) string
	}{
		{name: "mht", path: "/api/v1/otp/latest?wait=2s", badPrefix: "mht_bad_token_", goodToken: func(env *tokenAPITestEnv) string { return env.apiToken }},
		{name: "mhb", path: "/api/bot/v1/otp/wait?wait=2s", badPrefix: "mhb_bad_token_", goodToken: func(env *tokenAPITestEnv) string { return env.botToken }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newTokenAPITestEnv(t, false, false)
			started := time.Now()
			for attempt := 0; attempt < 5; attempt++ {
				req := newTokenAPIRequest(http.MethodGet, tc.path, tokenAPITestLoopbackAddr, tokenAPITestHost)
				req.Header.Set("Authorization", fmt.Sprintf("Bearer %s%d", tc.badPrefix, attempt))
				rec := performServerRequest(env.srv, req)
				if rec.Code != http.StatusUnauthorized {
					t.Fatalf("bad token attempt %d with wait expected 401, got %d (%s)", attempt+1, rec.Code, rec.Body.String())
				}
			}
			if elapsed := time.Since(started); elapsed > time.Second {
				t.Fatalf("bad token with wait must fail fast without entering long poll, took %v", elapsed)
			}
			if env.srv.LockedAuthIPCount() != 1 {
				t.Fatalf("5 bad tokens with wait must lock the IP, locked=%d", env.srv.LockedAuthIPCount())
			}
			lockedReq := newTokenAPIRequest(http.MethodGet, tc.path, tokenAPITestLoopbackAddr, tokenAPITestHost)
			lockedReq.Header.Set("Authorization", "Bearer "+tc.goodToken(env))
			lockedRec := performServerRequest(env.srv, lockedReq)
			if lockedRec.Code != http.StatusTooManyRequests {
				t.Fatalf("locked IP must return 429 even with valid token, got %d (%s)", lockedRec.Code, lockedRec.Body.String())
			}

			env.srv.ClearAuthLocks()
			missingReq := newTokenAPIRequest(http.MethodGet, tc.path, "127.0.0.2:51002", tokenAPITestHost)
			missingRec := performServerRequest(env.srv, missingReq)
			if missingRec.Code != http.StatusUnauthorized {
				t.Fatalf("missing token with wait expected 401, got %d (%s)", missingRec.Code, missingRec.Body.String())
			}
			env.srv.authMu.Lock()
			missingRecord := env.srv.authFails["127.0.0.2"]
			missingCount := 0
			if missingRecord != nil {
				missingCount = missingRecord.count
			}
			env.srv.authMu.Unlock()
			if missingCount == 0 {
				t.Fatalf("missing token with wait must still count as an auth failure")
			}
		})
	}
}

func TestBotLongPollNotThrottled(t *testing.T) {
	env := newTokenAPITestEnv(t, false, false)

	for attempt := 0; attempt < 12; attempt++ {
		req := newTokenAPIRequest(http.MethodGet, "/api/bot/v1/otp/wait?to=nobody@example.com&wait=1ms", tokenAPITestLoopbackAddr, tokenAPITestHost)
		req.Header.Set("Authorization", "Bearer "+env.botToken)
		rec := performServerRequest(env.srv, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("valid long poll attempt %d expected 200, got %d (%s)", attempt+1, rec.Code, rec.Body.String())
		}
	}
	if env.srv.LockedAuthIPCount() != 0 {
		t.Fatalf("valid long polls must not trigger auth throttling, locked=%d", env.srv.LockedAuthIPCount())
	}

	pollCtx, cancelPolls := context.WithCancel(context.Background())
	var waitGroup sync.WaitGroup
	for slot := 0; slot < maxBotConcurrentLongPolls; slot++ {
		waitGroup.Add(1)
		go func() {
			defer waitGroup.Done()
			req := newTokenAPIRequest(http.MethodGet, "/api/bot/v1/otp/wait?to=nobody@example.com&wait=5s", tokenAPITestLoopbackAddr, tokenAPITestHost).WithContext(pollCtx)
			req.Header.Set("Authorization", "Bearer "+env.botToken)
			rec := httptest.NewRecorder()
			env.srv.Handler().ServeHTTP(rec, req)
		}()
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		env.srv.botPollMu.Lock()
		active := env.srv.botActivePolls[env.bot.ID]
		env.srv.botPollMu.Unlock()
		if active == maxBotConcurrentLongPolls {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	ninthReq := newTokenAPIRequest(http.MethodGet, "/api/bot/v1/otp/wait?to=nobody@example.com&wait=5s", tokenAPITestLoopbackAddr, tokenAPITestHost)
	ninthReq.Header.Set("Authorization", "Bearer "+env.botToken)
	ninthRec := performServerRequest(env.srv, ninthReq)
	if ninthRec.Code != http.StatusTooManyRequests {
		cancelPolls()
		waitGroup.Wait()
		t.Fatalf("expected 429 on 9th concurrent long poll, got %d (%s)", ninthRec.Code, ninthRec.Body.String())
	}
	if env.srv.LockedAuthIPCount() != 0 {
		cancelPolls()
		waitGroup.Wait()
		t.Fatalf("per-bot long-poll concurrency limit must not lock auth, locked=%d", env.srv.LockedAuthIPCount())
	}

	cancelPolls()
	waitGroup.Wait()

	afterCtx, cancelAfter := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancelAfter()
	afterReq := newTokenAPIRequest(http.MethodGet, "/api/bot/v1/otp/wait?to=nobody@example.com&wait=1s", tokenAPITestLoopbackAddr, tokenAPITestHost).WithContext(afterCtx)
	afterReq.Header.Set("Authorization", "Bearer "+env.botToken)
	afterRec := performServerRequest(env.srv, afterReq)
	if afterRec.Code == http.StatusTooManyRequests {
		t.Fatalf("long-poll slot was not released after cancellation: %d (%s)", afterRec.Code, afterRec.Body.String())
	}
	if env.srv.LockedAuthIPCount() != 0 {
		t.Fatalf("valid long poll after slot release must not lock auth, locked=%d", env.srv.LockedAuthIPCount())
	}
}

func TestSyncStatsEndpointLoopbackOnly(t *testing.T) {
	env := newTokenAPITestEnv(t, false, true)
	manager := mail.NewManager(env.st, env.hub, env.srv.cfg.AttachmentsDir())
	defer manager.Stop()
	env.srv.manager = manager

	if err := env.st.SaveSettings(store.SystemSettings{AllowLAN: true, AccessPIN: ""}); err != nil {
		t.Fatal(err)
	}

	loopbackReq := newTokenAPIRequest(http.MethodGet, "/api/system/sync-stats", tokenAPITestLoopbackAddr, tokenAPITestHost)
	loopbackRec := performServerRequest(env.srv, loopbackReq)
	if loopbackRec.Code != http.StatusOK {
		t.Fatalf("loopback GET /api/system/sync-stats expected 200, got %d (%s)", loopbackRec.Code, loopbackRec.Body.String())
	}
	var statsPayload struct {
		OK       bool             `json:"ok"`
		Accounts []map[string]any `json:"accounts"`
	}
	if err := json.Unmarshal(loopbackRec.Body.Bytes(), &statsPayload); err != nil {
		t.Fatal(err)
	}
	if !statsPayload.OK || statsPayload.Accounts == nil {
		t.Fatalf("unexpected sync stats payload: %s", loopbackRec.Body.String())
	}

	invalidHostReq := newTokenAPIRequest(http.MethodGet, "/api/system/sync-stats", tokenAPITestLoopbackAddr, "evil.example:18892")
	invalidHostRec := performServerRequest(env.srv, invalidHostReq)
	if invalidHostRec.Code != http.StatusForbidden {
		t.Fatalf("loopback invalid Host on sync stats expected 403, got %d (%s)", invalidHostRec.Code, invalidHostRec.Body.String())
	}

	lanGuestReq := newTokenAPIRequest(http.MethodGet, "/api/system/sync-stats", tokenAPITestLANAddr, tokenAPITestLANHost)
	lanGuestRec := performServerRequest(env.srv, lanGuestReq)
	if lanGuestRec.Code != http.StatusForbidden {
		t.Fatalf("AllowLAN guest without admin auth on sync stats expected 403, got %d (%s)", lanGuestRec.Code, lanGuestRec.Body.String())
	}

	if err := env.st.SaveSettings(store.SystemSettings{AllowLAN: true, AccessPIN: "246810"}); err != nil {
		t.Fatal(err)
	}
	sysCfg, err := env.st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	adminReq := newTokenAPIRequest(http.MethodGet, "/api/system/sync-stats", tokenAPITestLANAddr, tokenAPITestLANHost)
	adminReq.AddCookie(&http.Cookie{Name: "mh_lan_auth", Value: env.srv.computeAuthCookieToken(sysCfg)})
	adminRec := performServerRequest(env.srv, adminReq)
	if adminRec.Code != http.StatusOK {
		t.Fatalf("admin cookie on LAN sync stats expected 200, got %d (%s)", adminRec.Code, adminRec.Body.String())
	}
}
