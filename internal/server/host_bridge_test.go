package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

type fakeHostBridge struct {
	mu           sync.Mutex
	mode         string
	openedURLs   []string
	copiedText   string
	allowedPaths map[string]bool
	dataDirOpen  int
	dataDirPick  int
}

func (f *fakeHostBridge) GetHostState(_ context.Context) (HostState, error) {
	f.mu.Lock()
	mode := f.mode
	f.mu.Unlock()
	if mode == "" {
		mode = "local"
	}
	return HostState{IsHost: true, Platform: "macos", Mode: mode}, nil
}
func (f *fakeHostBridge) OpenExternal(rawURL string) error {
	f.mu.Lock()
	f.openedURLs = append(f.openedURLs, rawURL)
	f.mu.Unlock()
	return nil
}
func (f *fakeHostBridge) CopyText(text string) error {
	f.mu.Lock()
	f.copiedText = text
	f.mu.Unlock()
	return nil
}
func (f *fakeHostBridge) SaveAttachment(_ context.Context, name string, _ []byte) (string, bool, error) {
	saved := "/tmp/" + name
	f.mu.Lock()
	if f.allowedPaths == nil {
		f.allowedPaths = make(map[string]bool)
	}
	f.allowedPaths[saved] = true
	f.mu.Unlock()
	return saved, false, nil
}
func (f *fakeHostBridge) RevealPath(p string) error {
	f.mu.Lock()
	ok := f.allowedPaths[p]
	f.mu.Unlock()
	if !ok {
		return fmt.Errorf("%w: 未授权路径 %s", ErrHostPermissionDenied, p)
	}
	return nil
}
func (f *fakeHostBridge) UpdateHostPrefs(_ context.Context, _ HostPrefsUpdate) (HostState, error) {
	return HostState{IsHost: true, Platform: "macos"}, nil
}
func (f *fakeHostBridge) PickAndMigrateDataDir(_ context.Context) (HostState, bool, error) {
	f.mu.Lock()
	f.dataDirPick++
	f.mu.Unlock()
	return HostState{IsHost: true, Platform: "macos"}, true, nil
}
func (f *fakeHostBridge) OpenDataDir() error {
	f.mu.Lock()
	f.dataDirOpen++
	f.mu.Unlock()
	return nil
}
func (f *fakeHostBridge) SwitchConnectionMode(_ context.Context, _ ConnectionSwitchReq) (HostState, error) {
	return HostState{IsHost: true, Platform: "macos"}, nil
}
func (f *fakeHostBridge) DispatchDesktopNotify(_ notify.DesktopNotifyPayload) {}

func TestRewriteExternalLinksAndHMACRedirect(t *testing.T) {
	signer := NewRedirectSigner()
	input := `<!doctype html><html><head><base target="_blank"></head><body><a href="https://github.com/login?x=1&y=2" target="_blank">Verify</a><a href="javascript:alert(1)">Bad</a><a href="mailto:hi@example.com">Mail</a></body></html>`

	out := RewriteExternalLinksForHostRedirect(input, signer.SignURL)
	if strings.Contains(out, `target="_blank"`) {
		t.Fatalf("应移除 <base target=_blank> 并将合法外链 target 设为 _self: %s", out)
	}
	if !strings.Contains(out, "/api/host/redirect?u=") {
		t.Fatalf("预期外部链接被改写为 HMAC 跳转器: %s", out)
	}
	if strings.Contains(out, "javascript%3A") {
		t.Fatalf("危险协议 javascript: 不应被签名放行: %s", out)
	}

	signed := signer.SignURL("https://github.com/login?x=1")
	u, err := url.Parse(signed)
	if err != nil {
		t.Fatalf("解析签名 URL 失败: %v", err)
	}
	got, ok := signer.VerifyQuery(u.Query().Get("u"), u.Query().Get("sig"))
	if !ok || got != "https://github.com/login?x=1" {
		t.Fatalf("合法签名校验失败: ok=%v got=%q", ok, got)
	}
	if _, ok := signer.VerifyQuery(u.Query().Get("u"), "0000tampered"); ok {
		t.Fatal("篡改签名必须被拒绝")
	}
}

func TestHostBridgeEndpointsAndOTPRedactAudit(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("init vault: %v", err)
	}
	st, err := store.Open(dir+"/test.db", vault)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	cfg := &config.Config{Host: "127.0.0.1", Port: 18888, DataDir: dir, DesktopManaged: true}
	hub := notify.NewHub()
	srv := New(cfg, st, nil, hub)
	fb := &fakeHostBridge{}
	srv.SetHostBridge(fb)

	// 1. 回环调用 /api/host/redirect 验证 204 并调用 OpenExternal
	signed := srv.RedirectSigner().SignURL("https://example.com/verify?code=123")
	req := httptest.NewRequest(http.MethodGet, signed, nil)
	req.RemoteAddr = "127.0.0.1:54321"
	req.Host = "127.0.0.1:18888"
	rr := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rr, req)
	if rr.Code != http.StatusNoContent {
		t.Fatalf("预期 204，得到 %d: %s", rr.Code, rr.Body.String())
	}
	if len(fb.openedURLs) != 1 || fb.openedURLs[0] != "https://example.com/verify?code=123" {
		t.Fatalf("未调用 OpenExternal: %+v", fb.openedURLs)
	}

	// 2. 非回环禁止访问 /api/host/state
	reqLAN := httptest.NewRequest(http.MethodGet, "/api/host/state", nil)
	reqLAN.RemoteAddr = "192.168.1.55:12345"
	reqLAN.Host = "192.168.1.2:18888"
	rrLAN := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rrLAN, reqLAN)
	if rrLAN.Code != http.StatusForbidden {
		t.Fatalf("非回环访问 /api/host/state 必须被拒绝 403，实际=%d", rrLAN.Code)
	}

	// 3. 验证 /api/v1/otp/latest?redact=1 隐藏 snippet 并记录审计日志
	settings, _ := st.GetSettings()
	settings.APIToken = "mht_test_token_123456"
	_ = st.SaveSettings(settings)

	enabled := true
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "dev@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret",
		Enabled:  &enabled,
	})
	if err != nil {
		t.Fatalf("create account: %v", err)
	}
	_, _, err = st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         1,
		Mailbox:     "INBOX",
		Subject:     "GitHub Login Code",
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "dev@example.com",
		ReceivedAt:  time.Now(),
		Snippet:     "PRIVATE_SNIPPET_SHOULD_BE_REDACTED 849201",
		OTPCode:     "849201",
		VerifyURL:   "https://github.com/verify",
	})
	if err != nil {
		t.Fatalf("insert message: %v", err)
	}

	otpReq := httptest.NewRequest(http.MethodGet, "/api/v1/otp/latest?to=dev@example.com&redact=1", nil)
	otpReq.Header.Set("Authorization", "Bearer mht_test_token_123456")
	otpReq.RemoteAddr = "127.0.0.1:50001"
	otpRR := httptest.NewRecorder()
	srv.Handler().ServeHTTP(otpRR, otpReq)
	if otpRR.Code != http.StatusOK {
		t.Fatalf("预期 200，得到 %d: %s", otpRR.Code, otpRR.Body.String())
	}
	var otpResp map[string]any
	if err := json.Unmarshal(otpRR.Body.Bytes(), &otpResp); err != nil {
		t.Fatalf("解析 OTP 响应失败: %v", err)
	}
	if otpResp["otp_code"] != "849201" {
		t.Fatalf("预期 otp_code=849201，实际=%+v", otpResp)
	}
	if _, hasSnippet := otpResp["snippet"]; hasSnippet {
		t.Fatalf("redact=1 模式下绝不能返回 snippet: %+v", otpResp)
	}

	// 验证审计记录可被本机管理端查询
	auditReq := httptest.NewRequest(http.MethodGet, "/api/tg/otp-bot/audit", nil)
	auditReq.RemoteAddr = "127.0.0.1:50002"
	auditReq.Host = "127.0.0.1:18888"
	auditRR := httptest.NewRecorder()
	srv.Handler().ServeHTTP(auditRR, auditReq)
	if auditRR.Code != http.StatusOK {
		t.Fatalf("审计接口预期 200，得到 %d", auditRR.Code)
	}
	var auditResp struct {
		Count int             `json:"count"`
		Items []OTPAuditEntry `json:"items"`
	}
	if err := json.Unmarshal(auditRR.Body.Bytes(), &auditResp); err != nil {
		t.Fatalf("解析审计响应失败: %v", err)
	}
	if auditResp.Count != 1 || !auditResp.Items[0].Redacted || !auditResp.Items[0].Found {
		t.Fatalf("审计记录异常: %+v", auditResp)
	}
}

func TestHostBridgeDNSRebindingStrictCSRFAndRemoteIsolation(t *testing.T) {
	mux := http.NewServeMux()
	fb := &fakeHostBridge{mode: "local"}
	signer := NewRedirectSigner()
	var capturedAuthHeader string
	ServeHostBridgeRoutes(mux, fb, signer, func(_ context.Context, srcReq *http.Request, _, _ int64) (string, []byte, error) {
		if srcReq != nil {
			capturedAuthHeader = srcReq.Header.Get("Cookie")
		}
		return "report.pdf", []byte("pdf-bytes"), nil
	})

	// 1. DNS Rebinding 防护：裸 ServeMux 也必须拒绝非 127.0.0.1/localhost/[::1] 的 Host 头
	for _, badHost := range []string{"evil.com", "rebind.attacker.org:18888", "sub.localhost:18888", "127.0.0.1:99999"} {
		r := httptest.NewRequest(http.MethodGet, "/api/host/state", nil)
		r.RemoteAddr = "127.0.0.1:51000"
		r.Host = badHost
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Fatalf("Host=%q 预期被 DNS Rebinding 守卫 403 拦截，实际=%d", badHost, w.Code)
		}
	}
	for _, goodHost := range []string{"127.0.0.1:18888", "localhost:18888", "[::1]:18888", "localhost"} {
		r := httptest.NewRequest(http.MethodGet, "/api/host/state", nil)
		r.RemoteAddr = "127.0.0.1:51000"
		r.Host = goodHost
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("合法回环 Host=%q 应返回 200，实际=%d", goodHost, w.Code)
		}
	}

	// 2. 严格同源 CSRF 守卫：拒绝 no-cors (text/plain / 空 Content-Type)、Origin: null、Sec-Fetch-Site: cross-site / same-site
	csrfCases := []struct {
		name         string
		contentType  string
		origin       string
		secFetchSite string
		wantCode     int
	}{
		{name: "no-cors text/plain", contentType: "text/plain", origin: "http://127.0.0.1:18888", secFetchSite: "same-origin", wantCode: http.StatusForbidden},
		{name: "empty content-type", contentType: "", origin: "http://127.0.0.1:18888", secFetchSite: "same-origin", wantCode: http.StatusForbidden},
		{name: "null origin", contentType: "application/json", origin: "null", secFetchSite: "same-origin", wantCode: http.StatusForbidden},
		{name: "cross-site fetch", contentType: "application/json", origin: "https://evil.com", secFetchSite: "cross-site", wantCode: http.StatusForbidden},
		{name: "same-site subdomain fetch", contentType: "application/json", origin: "http://127.0.0.1:18888", secFetchSite: "same-site", wantCode: http.StatusForbidden},
		{name: "missing both origin and sec-fetch-site", contentType: "application/json", origin: "", secFetchSite: "", wantCode: http.StatusForbidden},
		{name: "valid same-origin with header", contentType: "application/json; charset=utf-8", origin: "http://127.0.0.1:18888", secFetchSite: "same-origin", wantCode: http.StatusOK},
		{name: "valid same-origin without sec-fetch-site", contentType: "application/json", origin: "http://127.0.0.1:18888", secFetchSite: "", wantCode: http.StatusOK},
	}
	for _, tc := range csrfCases {
		r := httptest.NewRequest(http.MethodPost, "/api/host/clipboard", strings.NewReader(`{"text":"123456"}`))
		r.RemoteAddr = "127.0.0.1:51001"
		r.Host = "127.0.0.1:18888"
		if tc.contentType != "" {
			r.Header.Set("Content-Type", tc.contentType)
		}
		if tc.origin != "" {
			r.Header.Set("Origin", tc.origin)
		}
		if tc.secFetchSite != "" {
			r.Header.Set("Sec-Fetch-Site", tc.secFetchSite)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != tc.wantCode {
			t.Fatalf("[%s] 预期状态码 %d，实际=%d body=%s", tc.name, tc.wantCode, w.Code, w.Body.String())
		}
	}

	// 3. remote 模式下禁用宿主机敏感目录端点并仅允许揭示经原生对话框保存的白名单文件
	fb.mu.Lock()
	fb.mode = "remote"
	fb.mu.Unlock()

	for _, ep := range []string{"/api/host/data-dir/pick", "/api/host/data-dir/migrate", "/api/host/data-dir/open"} {
		r := httptest.NewRequest(http.MethodPost, ep, strings.NewReader(`{}`))
		r.RemoteAddr = "127.0.0.1:51002"
		r.Host = "127.0.0.1:18888"
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", "http://127.0.0.1:18888")
		r.Header.Set("Sec-Fetch-Site", "same-origin")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Fatalf("remote 模式下 %s 必须返回 403，实际=%d", ep, w.Code)
		}
	}
	if fb.dataDirOpen != 0 || fb.dataDirPick != 0 {
		t.Fatalf("remote 模式下不应调用底层数据目录方法: open=%d pick=%d", fb.dataDirOpen, fb.dataDirPick)
	}

	// 未经保存对话框授权的任意路径调用 reveal-path 必须返回 403
	revDenied := httptest.NewRequest(http.MethodPost, "/api/host/reveal-path", strings.NewReader(`{"path":"/System/Applications/Calculator.app"}`))
	revDenied.RemoteAddr = "127.0.0.1:51003"
	revDenied.Host = "127.0.0.1:18888"
	revDenied.Header.Set("Content-Type", "application/json")
	revDenied.Header.Set("Sec-Fetch-Site", "same-origin")
	wDenied := httptest.NewRecorder()
	mux.ServeHTTP(wDenied, revDenied)
	if wDenied.Code != http.StatusForbidden {
		t.Fatalf("reveal-path 非白名单路径预期 403，实际=%d", wDenied.Code)
	}

	// 经 save-attachment 保存后，Cookie 被透传且返回的白名单路径允许被 reveal-path 定位
	saveReq := httptest.NewRequest(http.MethodPost, "/api/host/save-attachment", strings.NewReader(`{"message_id":1,"attachment_id":2,"filename":"invoice.pdf"}`))
	saveReq.RemoteAddr = "127.0.0.1:51004"
	saveReq.Host = "127.0.0.1:18888"
	saveReq.Header.Set("Content-Type", "application/json")
	saveReq.Header.Set("Sec-Fetch-Site", "same-origin")
	saveReq.Header.Set("Cookie", "mh_lan_auth=token_abc")
	wSave := httptest.NewRecorder()
	mux.ServeHTTP(wSave, saveReq)
	if wSave.Code != http.StatusOK || capturedAuthHeader != "mh_lan_auth=token_abc" {
		t.Fatalf("save-attachment 失败或未透传 Cookie: code=%d cookie=%q body=%s", wSave.Code, capturedAuthHeader, wSave.Body.String())
	}

	revOK := httptest.NewRequest(http.MethodPost, "/api/host/reveal-path", strings.NewReader(`{"path":"/tmp/invoice.pdf"}`))
	revOK.RemoteAddr = "127.0.0.1:51005"
	revOK.Host = "127.0.0.1:18888"
	revOK.Header.Set("Content-Type", "application/json")
	revOK.Header.Set("Sec-Fetch-Site", "same-origin")
	wOK := httptest.NewRecorder()
	mux.ServeHTTP(wOK, revOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("reveal-path 白名单文件预期 200，实际=%d body=%s", wOK.Code, wOK.Body.String())
	}
}

func TestServerHostBridgeConcurrentAccessRaceSafe(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("init vault: %v", err)
	}
	st, err := store.Open(dir+"/race.db", vault)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	cfg := &config.Config{Host: "127.0.0.1", Port: 18888, DataDir: dir, DesktopManaged: true}
	srv := New(cfg, st, nil, notify.NewHub())
	fb := &fakeHostBridge{}

	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(2)
		go func(idx int) {
			defer wg.Done()
			if idx%2 == 0 {
				srv.SetHostBridge(fb)
			} else {
				srv.SetHostBridge(nil)
			}
		}(i)
		go func() {
			defer wg.Done()
			r := httptest.NewRequest(http.MethodGet, "/api/host/state", nil)
			r.RemoteAddr = "127.0.0.1:52000"
			r.Host = "127.0.0.1:18888"
			w := httptest.NewRecorder()
			srv.Handler().ServeHTTP(w, r)
			_ = srv.HostBridge()
		}()
	}
	wg.Wait()
}
