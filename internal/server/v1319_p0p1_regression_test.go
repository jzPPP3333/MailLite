package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/store"
)

func newForwardAuthRegressionReq(method, path, body, remote string, trusted bool) *http.Request {
	var r *http.Request
	if body != "" {
		r = httptest.NewRequest(method, "https://mail.homelab.test"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
	} else {
		r = httptest.NewRequest(method, "https://mail.homelab.test"+path, nil)
	}
	r.RemoteAddr = remote
	r.Host = "mail.homelab.test"
	r.Header.Set("Origin", "https://mail.homelab.test")
	if trusted {
		r.Header.Set("Remote-User", "admin@corp.example.com")
		r.Header.Set("X-MailLite-Proxy-Secret", "proxy-shared-secret")
	}
	return r
}

func TestForwardAuthProtectsManagementEndpoints(t *testing.T) {
	t.Setenv("MAILLITE_TRUSTED_PROXY_CIDRS", "172.18.0.10/32")
	t.Setenv("MAILLITE_PROXY_SECRET", "proxy-shared-secret")
	t.Setenv("MAILLITE_SSO_USER_HEADER", "")

	srv, st := newBackupTestServer(t, false)
	cfg, err := st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	cfg.AccessPIN = "654321"
	cfg.AllowLAN = true
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name    string
		handler http.HandlerFunc
		path    string
		body    string
		trusted int
	}{
		{"revoke-sessions", srv.handleRevokeSessions, "/api/settings/revoke-sessions", "", http.StatusOK},
		{"unlock-auth", srv.handleUnlockAuth, "/api/settings/unlock-auth", "", http.StatusOK},
		{"totp-setup", srv.handleTOTPSetup, "/api/settings/totp/setup", "", http.StatusOK},
		{"totp-enable", srv.handleTOTPEnable, "/api/settings/totp/enable", `{"secret":"JBSWY3DPEHPK3PXP","code":"000000"}`, http.StatusBadRequest},
		{"totp-disable", srv.handleTOTPDisable, "/api/settings/totp/disable", "", http.StatusOK},
	}
	for _, tc := range cases {
		// 非受信来源即便伪造 SSO 头也必须 403
		rec := httptest.NewRecorder()
		tc.handler(rec, newForwardAuthRegressionReq(http.MethodPost, tc.path, tc.body, "172.18.0.11:44321", true))
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s 非受信来源期望 403，实际 %d: %s", tc.name, rec.Code, rec.Body.String())
		}
		// 受信反代 + SSO 用户必须通过端点级管理门控
		rec = httptest.NewRecorder()
		tc.handler(rec, newForwardAuthRegressionReq(http.MethodPost, tc.path, tc.body, "172.18.0.10:44321", true))
		if rec.Code != tc.trusted {
			t.Fatalf("%s 受信 ForwardAuth 期望 %d，实际 %d: %s", tc.name, tc.trusted, rec.Code, rec.Body.String())
		}
	}

	// 走完整路由：受信 ForwardAuth 调用 revoke-sessions 应 200
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, newForwardAuthRegressionReq(http.MethodPost, "/api/settings/revoke-sessions", "", "172.18.0.10:44321", true))
	if rec.Code != http.StatusOK {
		t.Fatalf("HTTP 路由 ForwardAuth revoke-sessions 期望 200，实际 %d: %s", rec.Code, rec.Body.String())
	}
}

func TestRequireRemoteAdminAuthWithTOTPOnlyChecksCookie(t *testing.T) {
	if config.IsLite {
		t.Skip("Lite 纯收件版不启用 TOTP 动态口令鉴权")
	}
	t.Setenv("MAILLITE_TRUSTED_PROXY_CIDRS", "")
	t.Setenv("MAILLITE_PROXY_SECRET", "")
	t.Setenv("MAILLITE_SSO_USER_HEADER", "")

	srv, st := newBackupTestServer(t, false)
	cfg, err := st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	cfg.AccessPIN = ""
	cfg.AllowLAN = true
	cfg.TOTPEnabled = true
	cfg.TOTPSecret = "JBSWY3DPEHPK3PXP"
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatal(err)
	}

	// 非回环、无 Cookie：远端管理写接口应提示需要登录（401），而不是误判为免密直接 403
	body := `{"name":"2fa-only","query":"from:test"}`
	rec := httptest.NewRecorder()
	srv.handleCreateSavedSearch(rec, newForwardAuthRegressionReq(http.MethodPost, "/api/saved-searches", body, "203.0.113.9:50001", false))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("仅 2FA 无 PIN 且无 Cookie 期望 401，实际 %d: %s", rec.Code, rec.Body.String())
	}

	// 携带有效登录 Cookie：与主路由口径一致，应放行
	req := newForwardAuthRegressionReq(http.MethodPost, "/api/saved-searches", body, "203.0.113.9:50001", false)
	req.AddCookie(&http.Cookie{Name: "mh_lan_auth", Value: srv.computeAuthCookieToken(cfg)})
	rec = httptest.NewRecorder()
	srv.handleCreateSavedSearch(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("仅 2FA 无 PIN 携带有效 Cookie 期望 201，实际 %d: %s", rec.Code, rec.Body.String())
	}
}

func TestPairingClaimWorksUnderPureSSORequireAuthWithoutPIN(t *testing.T) {
	t.Setenv("MAILLITE_TRUSTED_PROXY_CIDRS", "172.18.0.10/32")
	t.Setenv("MAILLITE_PROXY_SECRET", "proxy-shared-secret")
	t.Setenv("MAILLITE_SSO_USER_HEADER", "")

	srv, st := newBackupTestServer(t, true)
	cfg, err := st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	cfg.AccessPIN = ""
	cfg.TOTPEnabled = false
	cfg.TOTPSecret = ""
	cfg.PublicURL = "https://mail.homelab.test"
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatal(err)
	}

	// 1. 纯 SSO（无 PIN）管理员经受信反代生成手机配对码应成功，而不是 503
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, newForwardAuthRegressionReq(http.MethodPost, "/api/settings/pairing", `{"target":"/tg"}`, "172.18.0.10:44321", true))
	if rec.Code != http.StatusOK {
		t.Fatalf("纯 SSO 无 PIN 生成配对码期望 200，实际 %d: %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Ticket  string `json:"ticket"`
		PairURL string `json:"pair_url"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || created.Ticket == "" {
		t.Fatalf("解析配对响应失败: %v body=%s", err, rec.Body.String())
	}

	// 2. 手机端无需 SSO/口令即可认领并拿到会话 Cookie
	claimReq := httptest.NewRequest(http.MethodGet, "/api/pairing/claim?t="+url.QueryEscape(created.Ticket)+"&to=/tg", nil)
	claimReq.RemoteAddr = "203.0.113.9:50002"
	claimRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(claimRec, claimReq)
	if claimRec.Code != http.StatusFound {
		t.Fatalf("手机认领配对期望 302，实际 %d: %s", claimRec.Code, claimRec.Body.String())
	}
	cookies := claimRec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatal("配对认领未签发会话 Cookie")
	}

	// 3. 使用认领 Cookie 访问受 RequireAuth 保护的管理 API 应 200，不得再 503
	settingsReq := httptest.NewRequest(http.MethodGet, "/api/settings", nil)
	settingsReq.RemoteAddr = "203.0.113.9:50003"
	for _, c := range cookies {
		settingsReq.AddCookie(c)
	}
	settingsRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(settingsRec, settingsReq)
	if settingsRec.Code != http.StatusOK {
		t.Fatalf("纯 SSO 配对认领 Cookie 访问 /api/settings 期望 200，实际 %d: %s", settingsRec.Code, settingsRec.Body.String())
	}
}

func TestShareLongPollRevokedDuringWaitDoesNotLeakMessages(t *testing.T) {
	env := newShareTestEnv(t)
	share, token, err := env.st.CreateAccountShare(env.acc.ID, "revoke-during-wait", []string{"alias1@shop.test"}, false, 3600)
	if err != nil {
		t.Fatal(err)
	}

	type result struct {
		code int
		body string
	}
	done := make(chan result, 1)
	go func() {
		req := httptest.NewRequest(http.MethodGet, "https://mail.example.test/api/share/v1/feed?after_id=0&wait_sec=10", nil)
		req.RemoteAddr = "203.0.113.60:55001"
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		env.srv.Handler().ServeHTTP(rec, req)
		done <- result{code: rec.Code, body: rec.Body.String()}
	}()

	// 等待长轮询挂起后再吊销分享并写入新邮件
	waitForShareLongPollSubscriber(t, env)
	if err := env.st.RevokeAccountShare(share.ID); err != nil {
		t.Fatalf("吊销分享失败: %v", err)
	}
	if _, _, err := env.st.SaveMessage(store.MessageInsert{
		AccountID:   env.acc.ID,
		Mailbox:     "INBOX",
		UID:         9001,
		MessageID:   "<late-secret@shop.test>",
		Subject:     "Late secret after revoke",
		FromAddress: "bank@shop.test",
		ToAddress:   "alias1@shop.test",
		DeliveredTo: "alias1@shop.test",
		ReceivedAt:  time.Now().UTC(),
		TextBody:    "secret body",
		Direction:   "inbound",
	}); err != nil {
		t.Fatalf("写入新邮件失败: %v", err)
	}
	// 直接广播 new_message 唤醒长轮询，确保无需等待真实收信协程
	env.hub.Broadcast("new_message", map[string]any{"id": 999999})

	select {
	case res := <-done:
		if res.code != http.StatusUnauthorized {
			t.Fatalf("长轮询期间吊销分享后应返回 401，实际 %d: %s", res.code, res.body)
		}
		if strings.Contains(res.body, "Late secret after revoke") || strings.Contains(res.body, "secret body") {
			t.Fatalf("吊销后仍泄露了邮件内容: %s", res.body)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("长轮询未在被吊销后的唤醒中及时返回")
	}
}

func waitForShareLongPollSubscriber(t *testing.T, env *shareTestEnv) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for env.hub.ClientCount() == 0 {
		if time.Now().After(deadline) {
			t.Fatalf("分享长轮询未在预期时间内订阅 Hub（clients=%d）", env.hub.ClientCount())
		}
		time.Sleep(10 * time.Millisecond)
	}
}
