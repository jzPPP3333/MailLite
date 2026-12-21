package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestForwardAuthTrustedProxyAndSSO(t *testing.T) {
	t.Setenv("MAILLITE_TRUSTED_PROXY_CIDRS", "")
	t.Setenv("MAILLITE_PROXY_SECRET", "")
	t.Setenv("MAILLITE_SSO_USER_HEADER", "")

	srvAuth, stAuth := newBackupTestServer(t, true)
	settings, err := stAuth.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	settings.AccessPIN = "pin-123456"
	if err := stAuth.SaveSettings(settings); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	srvOpen, _ := newBackupTestServer(t, false)
	authHandler := srvAuth.Handler()
	openHandler := srvOpen.Handler()

	makeReq := func(remoteAddr, user, secret string) *http.Request {
		req := httptest.NewRequest(http.MethodGet, "/api/settings", nil)
		req.RemoteAddr = remoteAddr
		req.Host = "127.0.0.1:18891"
		if user != "" {
			req.Header.Set("Remote-User", user)
		}
		if secret != "" {
			req.Header.Set("X-MailLite-Proxy-Secret", secret)
		}
		return req
	}
	serve := func(h http.Handler, req *http.Request) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// 0. 默认零信任（未配置任何受信代理 CIDR）：即使带 Remote-User 也绝不生效
	if rec := serve(authHandler, makeReq("172.18.0.10:44321", "alice", "")); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unconfigured forward auth should be rejected: status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := serve(openHandler, makeReq("172.18.0.10:44321", "alice", "")); rec.Code != http.StatusForbidden {
		t.Fatalf("open mode non-loopback should stay forbidden without trusted proxy: status=%d", rec.Code)
	}

	// 配置受信反代 CIDR（含 IPv4 与 IPv4-mapped IPv6 规范化）+ 代理共享密钥
	t.Setenv("MAILLITE_TRUSTED_PROXY_CIDRS", "172.18.0.10/32, ::ffff:172.18.0.20/128")
	t.Setenv("MAILLITE_PROXY_SECRET", "proxy-shared-secret")

	// 1. RequireAuth 云端模式：受信反代 + 正确密钥 + SSO 用户 -> 放行管理 API
	rec := serve(authHandler, makeReq("172.18.0.10:44321", "alice@corp.example.com", "proxy-shared-secret"))
	if rec.Code != http.StatusOK {
		t.Fatalf("trusted forward auth should pass RequireAuth: status=%d body=%s", rec.Code, rec.Body.String())
	}
	// 2. IPv4-mapped IPv6 来源同样归属受信 Prefix
	rec = serve(authHandler, makeReq("[::ffff:172.18.0.20]:44321", "bob", "proxy-shared-secret"))
	if rec.Code != http.StatusOK {
		t.Fatalf("IPv4-mapped IPv6 trusted peer should pass: status=%d body=%s", rec.Code, rec.Body.String())
	}
	// 3. 非受信来源 IP -> 拒绝
	if rec = serve(authHandler, makeReq("172.18.0.11:44321", "alice", "proxy-shared-secret")); rec.Code != http.StatusUnauthorized {
		t.Fatalf("untrusted peer IP must be rejected: status=%d", rec.Code)
	}
	// 4. 代理密钥错误 / 缺失 -> 拒绝
	if rec = serve(authHandler, makeReq("172.18.0.10:44321", "alice", "wrong-secret")); rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong proxy secret must be rejected: status=%d", rec.Code)
	}
	if rec = serve(authHandler, makeReq("172.18.0.10:44321", "alice", "")); rec.Code != http.StatusUnauthorized {
		t.Fatalf("missing proxy secret must be rejected: status=%d", rec.Code)
	}
	// 5. 缺少 SSO 用户头 / 控制字符 -> 拒绝
	if rec = serve(authHandler, makeReq("172.18.0.10:44321", "", "proxy-shared-secret")); rec.Code != http.StatusUnauthorized {
		t.Fatalf("missing Remote-User must be rejected: status=%d", rec.Code)
	}
	if rec = serve(authHandler, makeReq("172.18.0.10:44321", "alice\r\nX-Injected: 1", "proxy-shared-secret")); rec.Code != http.StatusUnauthorized {
		t.Fatalf("control chars in SSO user must be rejected: status=%d", rec.Code)
	}

	// 6. 非 RequireAuth 的 LAN 模式：ForwardAuth 等同管理员身份，绕过 AllowLAN=false 与 PIN 门槛
	req := makeReq("172.18.0.10:44321", "alice", "proxy-shared-secret")
	rec = serve(openHandler, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("trusted forward auth should pass non-RequireAuth LAN gate: status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !srvOpen.isAdminAuthorizedRequest(req) {
		t.Fatalf("isAdminAuthorizedRequest should accept trusted forward-auth request")
	}
	if srvOpen.isAdminAuthorizedRequest(makeReq("172.18.0.11:44321", "alice", "proxy-shared-secret")) {
		t.Fatalf("isAdminAuthorizedRequest must reject untrusted source")
	}

	// 7. 其他 RemoteAddr 文本格式（裸 IP 无端口）也能解析
	rec = serve(authHandler, makeReq("172.18.0.10", "carol", "proxy-shared-secret"))
	if rec.Code != http.StatusOK {
		t.Fatalf("bare-IP RemoteAddr should be accepted: status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 8. 未配置代理密钥时仅依赖受信 CIDR + SSO 头
	t.Setenv("MAILLITE_PROXY_SECRET", "")
	rec = serve(authHandler, makeReq("172.18.0.10:44321", "alice", ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("empty configured proxy secret should rely on trusted CIDR+user: status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 9. 自定义 SSO 用户头生效，旧的默认头不再被信任
	t.Setenv("MAILLITE_SSO_USER_HEADER", "X-Forwarded-User")
	customReq := httptest.NewRequest(http.MethodGet, "/api/settings", nil)
	customReq.RemoteAddr = "172.18.0.10:44321"
	customReq.Host = "127.0.0.1:18891"
	customReq.Header.Set("X-Forwarded-User", "dave")
	if rec = serve(authHandler, customReq); rec.Code != http.StatusOK {
		t.Fatalf("custom SSO user header should pass: status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec = serve(authHandler, makeReq("172.18.0.10:44321", "old-header-user", "")); rec.Code != http.StatusUnauthorized {
		t.Fatalf("default Remote-User should not pass when custom header configured: status=%d", rec.Code)
	}

}
