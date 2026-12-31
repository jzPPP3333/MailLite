package server

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

type fakeHostBridge struct {
	mu                     sync.Mutex
	mode                   string
	autostart              bool
	openedURLs             []string
	copiedText             string
	allowedPaths           map[string]bool
	dataDirOpen            int
	dataDirPick            int
	lastPrefsUpdate        *HostPrefsUpdate
	lastSwitchInHTTP       bool
	lastPickInHTTP         bool
	testNotifyCalls        int
	lastTestNotifySound    bool
	testNotifyErr          error
	openNotifSettingsCalls int
	openNotifSettingsErr   error
	takeoverCalls          int
	lastTakeoverInHTTP     bool
	takeoverErr            error
}

func (f *fakeHostBridge) GetHostState(_ context.Context) (HostState, error) {
	f.mu.Lock()
	mode := f.mode
	auto := f.autostart
	f.mu.Unlock()
	if mode == "" {
		mode = "local"
	}
	return HostState{IsHost: true, Platform: "macos", Mode: mode, Autostart: auto}, nil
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
func (f *fakeHostBridge) UpdateHostPrefs(_ context.Context, req HostPrefsUpdate) (HostState, error) {
	f.mu.Lock()
	cp := req
	f.lastPrefsUpdate = &cp
	auto := f.autostart
	if req.Autostart != nil {
		auto = *req.Autostart
		f.autostart = auto
	}
	mode := f.mode
	f.mu.Unlock()
	return HostState{IsHost: true, Platform: "macos", Mode: mode, Autostart: auto}, nil
}
func (f *fakeHostBridge) PickAndMigrateDataDir(ctx context.Context) (HostState, bool, error) {
	f.mu.Lock()
	f.dataDirPick++
	f.lastPickInHTTP = IsHostHTTPInFlight(ctx)
	f.mu.Unlock()
	return HostState{IsHost: true, Platform: "macos"}, true, nil
}
func (f *fakeHostBridge) OpenDataDir() error {
	f.mu.Lock()
	f.dataDirOpen++
	f.mu.Unlock()
	return nil
}
func (f *fakeHostBridge) SwitchConnectionMode(ctx context.Context, req ConnectionSwitchReq) (HostState, error) {
	f.mu.Lock()
	f.lastSwitchInHTTP = IsHostHTTPInFlight(ctx)
	f.mode = strings.ToLower(strings.TrimSpace(req.Mode))
	mode := f.mode
	f.mu.Unlock()
	return HostState{IsHost: true, Platform: "macos", Mode: mode}, nil
}
func (f *fakeHostBridge) DispatchDesktopNotify(_ notify.DesktopNotifyPayload) {}
func (f *fakeHostBridge) SendTestNotification(_ context.Context, sound bool) error {
	f.mu.Lock()
	f.testNotifyCalls++
	f.lastTestNotifySound = sound
	err := f.testNotifyErr
	f.mu.Unlock()
	return err
}
func (f *fakeHostBridge) OpenNotificationSettings() error {
	f.mu.Lock()
	f.openNotifSettingsCalls++
	err := f.openNotifSettingsErr
	f.mu.Unlock()
	return err
}
func (f *fakeHostBridge) TakeoverCLIService(ctx context.Context) (HostState, error) {
	f.mu.Lock()
	f.takeoverCalls++
	f.lastTakeoverInHTTP = IsHostHTTPInFlight(ctx)
	err := f.takeoverErr
	if err == nil {
		f.mode = "local"
	}
	mode := f.mode
	f.mu.Unlock()
	if err != nil {
		return HostState{}, err
	}
	return HostState{IsHost: true, Platform: "macos", Mode: mode, CLIAutostartWarn: false}, nil
}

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
	otpReq.Host = "127.0.0.1:18888"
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

func TestSanitizeExternalURLControlCharsAndWindowsQuoteEscaping(t *testing.T) {
	// 1. 任何控制字符（C0 <0x20, DEL 0x7f, C1 0x80..0x9f）均必须被直接拒绝
	rejected := []string{
		"https://example.com/ok\x00evil",
		"https://example.com/\r\nSet-Header:1",
		"https://example.com/\tpath",
		"https://example.com/\x1fpath",
		"https://example.com/\x7fpath",
		"https://example.com/\u0085path",
		"https://example.com/\u009fpath",
		"mailto:user@example.com\n--flag",
	}
	for _, raw := range rejected {
		if got, ok := SanitizeExternalURL(raw); ok {
			t.Fatalf("含控制字符的 URL %q 必须被拒绝，实际放行=%q", raw, got)
		}
	}

	// 2. Windows 协议处理器参数逃逸字符（空格、"、'、\、`、<、>）统一替换为标准百分号编码
	rawMailto := "mailto:sec@example.com?subject=\" --calc ' \\ ` <tag>"
	cleanedMailto, ok := SanitizeExternalURL(rawMailto)
	if !ok {
		t.Fatalf("合法 mailto 应通过清洗: %q", rawMailto)
	}
	for _, forbidden := range []string{" ", `"`, `'`, `\`, "`", "<", ">"} {
		if strings.Contains(cleanedMailto, forbidden) {
			t.Fatalf("清洗后的 mailto 仍残留未编码危险字符 %q: %s", forbidden, cleanedMailto)
		}
	}
	for _, expectedEnc := range []string{"%20", "%22", "%27", "%5C", "%60", "%3C", "%3E"} {
		if !strings.Contains(cleanedMailto, expectedEnc) {
			t.Fatalf("清洗后的 mailto 缺少预期百分号编码 %s: %s", expectedEnc, cleanedMailto)
		}
	}

	// 3. 经 RedirectSigner 签名与 VerifyQuery 二次校验保持幂等，不发生双重编码
	signer := NewRedirectSigner()
	signed := signer.SignURL(rawMailto)
	u, err := url.Parse(signed)
	if err != nil {
		t.Fatalf("解析签名跳转 URL 失败: %v", err)
	}
	verified, ok := signer.VerifyQuery(u.Query().Get("u"), u.Query().Get("sig"))
	if !ok || verified != cleanedMailto {
		t.Fatalf("SignURL/VerifyQuery 往返不一致: ok=%v got=%q want=%q", ok, verified, cleanedMailto)
	}
}

func TestRemoteModeHostPrefsAutostartLockConnectionGuardAndAutomationAudit(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("init vault: %v", err)
	}
	st, err := store.Open(dir+"/audit.db", vault)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	cfg := &config.Config{Host: "127.0.0.1", Port: 18888, DataDir: dir, DesktopManaged: true}
	hub := notify.NewHub()
	srv := New(cfg, st, nil, hub)
	fb := &fakeHostBridge{mode: "remote", autostart: false}
	srv.SetHostBridge(fb)

	// 1. remote 模式下 PUT /api/host/prefs 试图开启 Autostart 必须被强制锁定为原值 false
	prefsReq := httptest.NewRequest(http.MethodPut, "/api/host/prefs", strings.NewReader(`{"autostart":true,"theme":"dark"}`))
	prefsReq.RemoteAddr = "127.0.0.1:53001"
	prefsReq.Host = "127.0.0.1:18888"
	prefsReq.Header.Set("Content-Type", "application/json")
	prefsReq.Header.Set("Origin", "http://127.0.0.1:18888")
	prefsReq.Header.Set("Sec-Fetch-Site", "same-origin")
	prefsRR := httptest.NewRecorder()
	srv.Handler().ServeHTTP(prefsRR, prefsReq)
	if prefsRR.Code != http.StatusOK {
		t.Fatalf("PUT /api/host/prefs 预期 200，实际=%d body=%s", prefsRR.Code, prefsRR.Body.String())
	}
	fb.mu.Lock()
	gotAuto := fb.autostart
	lastPrefs := fb.lastPrefsUpdate
	fb.mu.Unlock()
	if gotAuto || lastPrefs == nil || lastPrefs.Autostart == nil || *lastPrefs.Autostart {
		t.Fatalf("remote 模式下必须锁定 Autostart=false 防止远程网页篡改自启: gotAuto=%v lastPrefs=%+v", gotAuto, lastPrefs)
	}

	// 2. remote 模式下 POST /api/host/connection 禁止切向另一远程服务器 (403)，仅允许切回 local (200) 且携带 in-flight 标记
	hijackReq := httptest.NewRequest(http.MethodPost, "/api/host/connection", strings.NewReader(`{"mode":"remote","remote_url":"https://evil.example"}`))
	hijackReq.RemoteAddr = "127.0.0.1:53002"
	hijackReq.Host = "127.0.0.1:18888"
	hijackReq.Header.Set("Content-Type", "application/json")
	hijackReq.Header.Set("Origin", "http://127.0.0.1:18888")
	hijackReq.Header.Set("Sec-Fetch-Site", "same-origin")
	hijackRR := httptest.NewRecorder()
	srv.Handler().ServeHTTP(hijackRR, hijackReq)
	if hijackRR.Code != http.StatusForbidden {
		t.Fatalf("remote 模式下篡改其他远程地址必须返回 403，实际=%d", hijackRR.Code)
	}

	backLocalReq := httptest.NewRequest(http.MethodPost, "/api/host/connection", strings.NewReader(`{"mode":"local"}`))
	backLocalReq.RemoteAddr = "127.0.0.1:53003"
	backLocalReq.Host = "127.0.0.1:18888"
	backLocalReq.Header.Set("Content-Type", "application/json")
	backLocalReq.Header.Set("Origin", "http://127.0.0.1:18888")
	backLocalReq.Header.Set("Sec-Fetch-Site", "same-origin")
	backLocalRR := httptest.NewRecorder()
	srv.Handler().ServeHTTP(backLocalRR, backLocalReq)
	if backLocalRR.Code != http.StatusOK || !fb.lastSwitchInHTTP {
		t.Fatalf("remote 模式切回 local 预期 200 且标记 WithHostHTTPInFlight: code=%d inFlight=%v", backLocalRR.Code, fb.lastSwitchInHTTP)
	}

	// 3. 验证 /api/v1/messages 支持 ?redact=1 隐藏 snippet、兼容 from 过滤、记录审计日志，且超长中文 User-Agent 按 80 rune 安全截断不破坏 UTF-8
	settings, _ := st.GetSettings()
	settings.APIToken = "mht_list_audit_token"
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
		Subject:     "OpenAI Verification Code",
		FromName:    "OpenAI",
		FromAddress: "noreply@openai.com",
		ToAddress:   "dev@example.com",
		ReceivedAt:  time.Now(),
		Snippet:     "TOP_SECRET_BODY_SNIPPET 654321",
		OTPCode:     "654321",
	})
	if err != nil {
		t.Fatalf("insert message: %v", err)
	}

	longChineseUA := strings.Repeat("接码客户端测试", 20) // 140 runes
	listReq := httptest.NewRequest(http.MethodGet, "/api/v1/messages?to=dev@example.com&limit=5", nil)
	listReq.Header.Set("Authorization", "Bearer mht_list_audit_token")
	listReq.Header.Set("User-Agent", longChineseUA)
	listReq.RemoteAddr = "127.0.0.1:53004"
	listReq.Host = "127.0.0.1:18888"
	listRR := httptest.NewRecorder()
	srv.Handler().ServeHTTP(listRR, listReq)
	if listRR.Code != http.StatusOK || !strings.Contains(listRR.Body.String(), "TOP_SECRET_BODY_SNIPPET") {
		t.Fatalf("/api/v1/messages 默认模式预期 200 且保留 snippet: code=%d body=%s", listRR.Code, listRR.Body.String())
	}

	redactedListReq := httptest.NewRequest(http.MethodGet, "/api/v1/messages?to=dev@example.com&from=openai&redact=1&limit=5", nil)
	redactedListReq.Header.Set("Authorization", "Bearer mht_list_audit_token")
	redactedListReq.RemoteAddr = "127.0.0.1:53004"
	redactedListReq.Host = "127.0.0.1:18888"
	redactedListRR := httptest.NewRecorder()
	srv.Handler().ServeHTTP(redactedListRR, redactedListReq)
	if redactedListRR.Code != http.StatusOK {
		t.Fatalf("/api/v1/messages?redact=1 预期 200，实际=%d", redactedListRR.Code)
	}
	if strings.Contains(redactedListRR.Body.String(), "TOP_SECRET_BODY_SNIPPET") {
		t.Fatalf("/api/v1/messages?redact=1 绝不能泄漏隐私摘要内容: %s", redactedListRR.Body.String())
	}
	var redactedListResp struct {
		Count int              `json:"count"`
		Items []map[string]any `json:"items"`
	}
	if err := json.Unmarshal(redactedListRR.Body.Bytes(), &redactedListResp); err != nil {
		t.Fatalf("解析脱敏列表响应失败: %v", err)
	}
	if redactedListResp.Count != 1 {
		t.Fatalf("预期命中 1 条消息，实际=%d", redactedListResp.Count)
	}
	if _, hasSnippet := redactedListResp.Items[0]["snippet"]; hasSnippet {
		t.Fatalf("/api/v1/messages?redact=1 绝不能返回 snippet 字段: %+v", redactedListResp.Items[0])
	}
	if redactedListResp.Items[0]["otp_code"] != "654321" {
		t.Fatalf("预期保留 otp_code=654321，实际=%+v", redactedListResp.Items[0])
	}

	auditReq := httptest.NewRequest(http.MethodGet, "/api/tg/otp-bot/audit", nil)
	auditReq.RemoteAddr = "127.0.0.1:53005"
	auditReq.Host = "127.0.0.1:18888"
	auditRR := httptest.NewRecorder()
	srv.Handler().ServeHTTP(auditRR, auditReq)
	var auditResp struct {
		Count int             `json:"count"`
		Items []OTPAuditEntry `json:"items"`
	}
	if err := json.Unmarshal(auditRR.Body.Bytes(), &auditResp); err != nil {
		t.Fatalf("解析审计响应失败: %v", err)
	}
	if auditResp.Count != 2 {
		t.Fatalf("/api/v1/messages 应记录 2 条接码审计（含普通与脱敏），实际=%d", auditResp.Count)
	}
	if !auditResp.Items[0].Redacted || !auditResp.Items[0].Found || !auditResp.Items[0].HasOTP || auditResp.Items[0].Sender != "openai" {
		t.Fatalf("最新一条脱敏列表审计记录异常: %+v", auditResp.Items[0])
	}
	if auditResp.Items[1].Redacted {
		t.Fatalf("普通列表审计记录不应标记 Redacted: %+v", auditResp.Items[1])
	}
	gotUA := auditResp.Items[1].UserAgent
	if !utf8.ValidString(gotUA) || len([]rune(gotUA)) != 80 {
		t.Fatalf("User-Agent 应按 80 rune 安全截断且保持合法 UTF-8: valid=%v runes=%d ua=%q", utf8.ValidString(gotUA), len([]rune(gotUA)), gotUA)
	}

	// 4. 验证 /api/events?client=desktop_host 仅在回环请求时登记 Hub.HasDesktopClient()
	sseCtx, cancelSSE := context.WithCancel(context.Background())
	sseReq := httptest.NewRequest(http.MethodGet, "/api/events?client=desktop_host", nil).WithContext(sseCtx)
	sseReq.RemoteAddr = "127.0.0.1:53006"
	sseReq.Host = "127.0.0.1:18888"
	sseDone := make(chan struct{})
	go func() {
		defer close(sseDone)
		srv.Handler().ServeHTTP(httptest.NewRecorder(), sseReq)
	}()
	deadline := time.Now().Add(2 * time.Second)
	for !hub.HasDesktopClient() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !hub.HasDesktopClient() {
		cancelSSE()
		<-sseDone
		t.Fatal("回环 desktop_host SSE 连接建立后 hub.HasDesktopClient() 应为 true")
	}
	cancelSSE()
	<-sseDone
	if hub.HasDesktopClient() {
		t.Fatal("desktop_host SSE 断开后 hub.HasDesktopClient() 应立即归零为 false")
	}
}

func TestHostBridgeTestNotifyAndOpenSettingsEndpoints(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("init vault: %v", err)
	}
	st, err := store.Open(dir+"/notify.db", vault)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	cfg := &config.Config{Host: "127.0.0.1", Port: 18888, DataDir: dir, DesktopManaged: true}
	srv := New(cfg, st, nil, notify.NewHub())
	fb := &fakeHostBridge{mode: "remote"}
	srv.SetHostBridge(fb)

	postHostJSON := func(path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:54001"
		req.Host = "127.0.0.1:18888"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:18888")
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		rr := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rr, req)
		return rr
	}

	// 1. 默认空对象 {} 时 sound 默认 true，且 remote 模式下同样允许触发本机宿主通知测试
	rr1 := postHostJSON("/api/host/test-notify", `{}`)
	if rr1.Code != http.StatusOK || fb.testNotifyCalls != 1 || !fb.lastTestNotifySound {
		t.Fatalf("默认 test-notify 预期 200 且 sound=true: code=%d calls=%d sound=%v body=%s", rr1.Code, fb.testNotifyCalls, fb.lastTestNotifySound, rr1.Body.String())
	}

	// 2. 显式传入 {"sound":false}
	rr2 := postHostJSON("/api/host/test-notify", `{"sound":false}`)
	if rr2.Code != http.StatusOK || fb.testNotifyCalls != 2 || fb.lastTestNotifySound {
		t.Fatalf("显式 sound=false 预期 200 且 sound=false: code=%d sound=%v", rr2.Code, fb.lastTestNotifySound)
	}

	// 3. 宿主通知权限未开启返回 ErrHostPermissionDenied 时，HTTP 返回 403 与 permission_denied=true
	fb.mu.Lock()
	fb.testNotifyErr = fmt.Errorf("%w: 系统通知权限未开启", ErrHostPermissionDenied)
	fb.mu.Unlock()
	rrDenied := postHostJSON("/api/host/test-notify", `{"sound":true}`)
	if rrDenied.Code != http.StatusForbidden {
		t.Fatalf("权限未开启预期 403，实际=%d body=%s", rrDenied.Code, rrDenied.Body.String())
	}
	var deniedResp map[string]any
	if err := json.Unmarshal(rrDenied.Body.Bytes(), &deniedResp); err != nil {
		t.Fatalf("解析 403 JSON 失败: %v", err)
	}
	if deniedResp["permission_denied"] != true || !strings.Contains(fmt.Sprint(deniedResp["error"]), "系统通知权限未开启") {
		t.Fatalf("403 JSON 缺少 permission_denied=true 或清晰错误: %+v", deniedResp)
	}

	// 4. 其他宿主异常返回 500
	fb.mu.Lock()
	fb.testNotifyErr = errors.New("notif service unavailable")
	fb.mu.Unlock()
	rrErr := postHostJSON("/api/host/test-notify", `{}`)
	if rrErr.Code != http.StatusInternalServerError {
		t.Fatalf("非权限异常预期 500，实际=%d", rrErr.Code)
	}

	// 5. 打开宿主系统通知设置面板
	rrOpen := postHostJSON("/api/host/notification-settings/open", `{}`)
	if rrOpen.Code != http.StatusOK || fb.openNotifSettingsCalls != 1 {
		t.Fatalf("打开宿主通知设置预期 200 且调用 1 次: code=%d calls=%d body=%s", rrOpen.Code, fb.openNotifSettingsCalls, rrOpen.Body.String())
	}

	// 5b. takeover-cli-service 在 remote 模式下必须 403 拒绝；在 attach/local 模式下放行并传入 WithHostHTTPInFlight
	rrTakeoverRemote := postHostJSON("/api/host/takeover-cli-service", `{}`)
	if rrTakeoverRemote.Code != http.StatusForbidden || fb.takeoverCalls != 0 {
		t.Fatalf("remote 模式下 takeover-cli-service 预期 403，实际=%d calls=%d", rrTakeoverRemote.Code, fb.takeoverCalls)
	}
	fb.mu.Lock()
	fb.mode = "attach"
	fb.mu.Unlock()
	rrTakeoverOK := postHostJSON("/api/host/takeover-cli-service", `{}`)
	if rrTakeoverOK.Code != http.StatusOK || fb.takeoverCalls != 1 || !fb.lastTakeoverInHTTP {
		t.Fatalf("attach 模式下 takeover-cli-service 预期 200 且 inFlight=true: code=%d calls=%d inFlight=%v body=%s", rrTakeoverOK.Code, fb.takeoverCalls, fb.lastTakeoverInHTTP, rrTakeoverOK.Body.String())
	}

	// 6. 独立后台模式 /api/notify/open-settings 必须拦截非回环请求
	settings, _ := st.GetSettings()
	settings.AllowLAN = true
	_ = st.SaveSettings(settings)
	cfgStandalone := &config.Config{Host: "0.0.0.0", Port: 18888, DataDir: dir, DesktopManaged: false}
	srvStandalone := New(cfgStandalone, st, nil, notify.NewHub())

	lanReq := httptest.NewRequest(http.MethodPost, "/api/notify/open-settings", strings.NewReader(`{}`))
	lanReq.RemoteAddr = "192.168.1.66:54002"
	lanReq.Host = "192.168.1.2:18888"
	lanReq.Header.Set("Content-Type", "application/json")
	lanReq.Header.Set("Origin", "http://192.168.1.2:18888")
	lanRR := httptest.NewRecorder()
	srvStandalone.Handler().ServeHTTP(lanRR, lanReq)
	if lanRR.Code != http.StatusForbidden {
		t.Fatalf("局域网非回环请求 /api/notify/open-settings 必须返回 403，实际=%d", lanRR.Code)
	}
}

type fakeBatchDirHostBridge struct {
	fakeHostBridge
	savedDirFiles []HostAttachmentFile
}

func (f *fakeBatchDirHostBridge) SaveAttachmentsToDir(_ context.Context, files []HostAttachmentFile) (string, string, int, bool, error) {
	f.mu.Lock()
	f.savedDirFiles = append([]HostAttachmentFile(nil), files...)
	f.mu.Unlock()
	return "/tmp/export/a.png", "/tmp/export", len(files), false, nil
}

func TestHostSaveAttachmentsBatchDirAndZipFallback(t *testing.T) {
	fetchStub := func(_ context.Context, _ *http.Request, msgID, attID int64) (string, []byte, error) {
		switch fmt.Sprintf("%d:%d", msgID, attID) {
		case "1:1":
			return "photo.jpg", []byte("JPG-1"), nil
		case "1:2":
			return "photo.jpg", []byte("JPG-2"), nil
		default:
			return "", nil, errors.New("not found")
		}
	}

	postReq := func(mux *http.ServeMux, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888/api/host/save-attachments", strings.NewReader(body))
		req.Host = "127.0.0.1:18888"
		req.RemoteAddr = "127.0.0.1:56111"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:18888")
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		rr := httptest.NewRecorder()
		mux.ServeHTTP(rr, req)
		return rr
	}

	// 1. 宿主实现 HostBatchAttachmentSaver -> 走原文件目录保存 (mode=dir)
	dirBridge := &fakeBatchDirHostBridge{}
	muxDir := http.NewServeMux()
	ServeHostBridgeRoutes(muxDir, dirBridge, NewRedirectSigner(), fetchStub)
	rrDir := postReq(muxDir, `{"items":[{"message_id":1,"attachment_id":1},{"message_id":1,"attachment_id":2},{"message_id":9,"attachment_id":9}]}`)
	if rrDir.Code != http.StatusOK {
		t.Fatalf("dir batch save failed: %d %s", rrDir.Code, rrDir.Body.String())
	}
	var dirResp map[string]any
	_ = json.Unmarshal(rrDir.Body.Bytes(), &dirResp)
	if dirResp["mode"] != "dir" || int(dirResp["saved_count"].(float64)) != 2 || int(dirResp["skipped_count"].(float64)) != 1 || dirResp["saved_dir"] != "/tmp/export" {
		t.Fatalf("unexpected dir batch response: %+v", dirResp)
	}
	if len(dirBridge.savedDirFiles) != 2 {
		t.Fatalf("expected 2 files passed to SaveAttachmentsToDir, got %d", len(dirBridge.savedDirFiles))
	}

	// 2. 仅 1 个项时直接单文件另存为 (mode=single)
	rrSingle := postReq(muxDir, `{"items":[{"message_id":1,"attachment_id":1}]}`)
	if rrSingle.Code != http.StatusOK {
		t.Fatalf("single save failed: %d %s", rrSingle.Code, rrSingle.Body.String())
	}
	var singleResp map[string]any
	_ = json.Unmarshal(rrSingle.Body.Bytes(), &singleResp)
	if singleResp["mode"] != "single" || int(singleResp["saved_count"].(float64)) != 1 {
		t.Fatalf("unexpected single mode response: %+v", singleResp)
	}

	// 3. 宿主未实现 HostBatchAttachmentSaver -> 自动降级打包 ZIP (mode=zip)
	var capturedZip []byte
	var capturedZipName string
	zipOnlyBridge := &zipCapturingHostBridge{
		onSave: func(name string, data []byte) {
			capturedZipName = name
			capturedZip = append([]byte(nil), data...)
		},
	}
	muxZip := http.NewServeMux()
	ServeHostBridgeRoutes(muxZip, zipOnlyBridge, NewRedirectSigner(), fetchStub)
	rrZip := postReq(muxZip, `{"archive_name":"trip-pics","items":[{"message_id":1,"attachment_id":1},{"message_id":1,"attachment_id":2}]}`)
	if rrZip.Code != http.StatusOK {
		t.Fatalf("zip fallback failed: %d %s", rrZip.Code, rrZip.Body.String())
	}
	if capturedZipName != "trip-pics.zip" {
		t.Fatalf("expected trip-pics.zip, got %q", capturedZipName)
	}
	zr, err := zip.NewReader(bytes.NewReader(capturedZip), int64(len(capturedZip)))
	if err != nil || len(zr.File) != 2 {
		t.Fatalf("invalid fallback zip: err=%v len=%d", err, len(zr.File))
	}
	names := map[string]string{}
	for _, zf := range zr.File {
		rc, _ := zf.Open()
		raw, _ := io.ReadAll(rc)
		_ = rc.Close()
		names[zf.Name] = string(raw)
	}
	if names["photo.jpg"] != "JPG-1" || names["photo (2).jpg"] != "JPG-2" {
		t.Fatalf("unexpected deduped zip files: %+v", names)
	}
}

type zipCapturingHostBridge struct {
	fakeHostBridge
	onSave func(name string, data []byte)
}

func (z *zipCapturingHostBridge) SaveAttachment(_ context.Context, name string, data []byte) (string, bool, error) {
	if z.onSave != nil {
		z.onSave(name, data)
	}
	return "/tmp/" + name, false, nil
}

func TestHostSaveAttachmentsSecurityFilenameBoundaryAndMessageIDs(t *testing.T) {
	// 1. 越界路径返回 403、超大附件返回 413、客户端 filename 不可覆写服务端扩展名、context 取消立即中止
	t.Run("stub-security-and-filename", func(t *testing.T) {
		var fetched []string
		fetchStub := func(_ context.Context, _ *http.Request, msgID, attID int64) (string, []byte, error) {
			key := fmt.Sprintf("%d:%d", msgID, attID)
			fetched = append(fetched, key)
			switch key {
			case "1:1":
				return "photo.jpg", []byte("REAL-JPG"), nil
			case "1:2":
				return "", []byte("FALLBACK-TXT"), nil
			case "2:1":
				return "", nil, fmt.Errorf("%w: escape", mail.ErrAttachmentPathOutsideDir)
			case "3:1":
				return "", nil, fmt.Errorf("%w: too big", mail.ErrAttachmentTooLarge)
			default:
				return "", nil, errors.New("not found")
			}
		}

		dirBridge := &fakeBatchDirHostBridge{}
		mux := http.NewServeMux()
		ServeHostBridgeRoutes(mux, dirBridge, NewRedirectSigner(), fetchStub)

		post := func(ctx context.Context, body string) *httptest.ResponseRecorder {
			req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888/api/host/save-attachments", strings.NewReader(body))
			if ctx != nil {
				req = req.WithContext(ctx)
			}
			req.Host = "127.0.0.1:18888"
			req.RemoteAddr = "127.0.0.1:56201"
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", "http://127.0.0.1:18888")
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			rr := httptest.NewRecorder()
			mux.ServeHTTP(rr, req)
			return rr
		}

		// 客户端企图用 evil.exe 覆盖服务端 photo.jpg -> 必须保留 photo.jpg；服务端空名时才回退客户端 hint.txt
		rrSafe := post(nil, `{"items":[{"message_id":1,"attachment_id":1,"filename":"evil.exe"},{"message_id":1,"attachment_id":2,"filename":"hint.txt"}]}`)
		if rrSafe.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d: %s", rrSafe.Code, rrSafe.Body.String())
		}
		if len(dirBridge.savedDirFiles) != 2 {
			t.Fatalf("expected 2 files, got %d", len(dirBridge.savedDirFiles))
		}
		if dirBridge.savedDirFiles[0].Filename != "photo.jpg" {
			t.Fatalf("客户端 filename 绝不能覆写服务端真实文件名: got=%q want=photo.jpg", dirBridge.savedDirFiles[0].Filename)
		}
		if dirBridge.savedDirFiles[1].Filename != "hint.txt" {
			t.Fatalf("服务端文件名为空时应回退 item.Filename: got=%q want=hint.txt", dirBridge.savedDirFiles[1].Filename)
		}

		// 路径越界必须立即返回 403 Forbidden
		rrOutside := post(nil, `{"items":[{"message_id":2,"attachment_id":1},{"message_id":1,"attachment_id":1}]}`)
		if rrOutside.Code != http.StatusForbidden {
			t.Fatalf("路径越界预期 403，实际=%d body=%s", rrOutside.Code, rrOutside.Body.String())
		}

		// 单附件超限必须立即返回 413 Request Entity Too Large
		rrLarge := post(nil, `{"items":[{"message_id":3,"attachment_id":1}]}`)
		if rrLarge.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("附件超限预期 413，实际=%d body=%s", rrLarge.Code, rrLarge.Body.String())
		}

		// 请求 context 已取消时应立即中止循环，不再调用 fetchStub
		fetched = nil
		canceledCtx, cancel := context.WithCancel(context.Background())
		cancel()
		rrCancel := post(canceledCtx, `{"items":[{"message_id":1,"attachment_id":1}]}`)
		if rrCancel.Code != http.StatusRequestTimeout || len(fetched) != 0 {
			t.Fatalf("已取消请求应立即中止且不拉取附件: code=%d fetched=%v", rrCancel.Code, fetched)
		}
	})

	// 2. 完整 Server 链路验证：message_ids 展开（忽略内联）、真实越界文件 403 与 /api/host/save-messages-eml
	t.Run("server-message-ids-outside-and-save-eml", func(t *testing.T) {
		dir := t.TempDir()
		cfg := &config.Config{Host: "127.0.0.1", Port: 18888, DataDir: dir, DisableKey: true, DesktopManaged: true}
		if err := cfg.EnsureDirs(); err != nil {
			t.Fatal(err)
		}
		vault, err := crypto.NewVaultFromDir(dir, true)
		if err != nil {
			t.Fatal(err)
		}
		st, err := store.Open(filepath.Join(dir, "host_batch.db"), vault)
		if err != nil {
			t.Fatal(err)
		}
		defer st.Close()

		hub := notify.NewHub()
		mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
		defer mgr.Stop()
		srv := New(cfg, st, mgr, hub)

		var savedName string
		var savedData []byte
		zipBridge := &zipCapturingHostBridge{
			onSave: func(name string, data []byte) {
				savedName = name
				savedData = append([]byte(nil), data...)
			},
		}
		srv.SetHostBridge(zipBridge)

		acc, err := st.CreateAccount(store.AccountInput{
			Email:    "host@example.com",
			Provider: "custom",
			IMAPHost: "imap.example.com",
			IMAPPort: 993,
			Password: "secret",
		})
		if err != nil {
			t.Fatal(err)
		}

		fA := filepath.Join(cfg.AttachmentsDir(), "a.pdf")
		fB := filepath.Join(cfg.AttachmentsDir(), "b.txt")
		fInline := filepath.Join(cfg.AttachmentsDir(), "inline.png")
		outsideFile := filepath.Join(t.TempDir(), "escape.txt")
		_ = os.WriteFile(fA, []byte("PDF-A"), 0o600)
		_ = os.WriteFile(fB, []byte("TXT-B"), 0o600)
		_ = os.WriteFile(fInline, []byte("PNG"), 0o600)
		_ = os.WriteFile(outsideFile, []byte("SECRET"), 0o600)

		msg1, _, err := st.SaveMessage(store.MessageInsert{
			AccountID:      acc.ID,
			UID:            1,
			Subject:        "Host Batch 1",
			FromAddress:    "alice@example.com",
			ToAddress:      acc.Email,
			ReceivedAt:     time.Now(),
			TextBody:       "Body 1",
			HasAttachments: true,
			Attachments: []store.Attachment{
				{PartID: "2", Filename: "doc.pdf", ContentType: "application/pdf", Size: 5, LocalPath: fA},
				{PartID: "3", Filename: "logo.png", ContentType: "image/png", Size: 3, IsInline: true, LocalPath: fInline},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		msg2, _, err := st.SaveMessage(store.MessageInsert{
			AccountID:      acc.ID,
			UID:            2,
			Subject:        "Host Batch 2",
			FromAddress:    "bob@example.com",
			ToAddress:      acc.Email,
			ReceivedAt:     time.Now(),
			TextBody:       "Body 2",
			HasAttachments: true,
			Attachments: []store.Attachment{
				{PartID: "2", Filename: "notes.txt", ContentType: "text/plain", Size: 5, LocalPath: fB},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		msgOutside, _, err := st.SaveMessage(store.MessageInsert{
			AccountID:      acc.ID,
			UID:            3,
			Subject:        "Outside Att",
			FromAddress:    "eve@example.com",
			ToAddress:      acc.Email,
			ReceivedAt:     time.Now(),
			HasAttachments: true,
			Attachments: []store.Attachment{
				{PartID: "2", Filename: "escape.txt", ContentType: "text/plain", Size: 6, LocalPath: outsideFile},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		msgNoAtt, _, err := st.SaveMessage(store.MessageInsert{
			AccountID:   acc.ID,
			UID:         4,
			Subject:     "No Att",
			FromAddress: "carol@example.com",
			ToAddress:   acc.Email,
			ReceivedAt:  time.Now(),
			TextBody:    "Only text",
		})
		if err != nil {
			t.Fatal(err)
		}

		postHost := func(path, body string) *httptest.ResponseRecorder {
			req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888"+path, strings.NewReader(body))
			req.Host = "127.0.0.1:18888"
			req.RemoteAddr = "127.0.0.1:56202"
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", "http://127.0.0.1:18888")
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			rr := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rr, req)
			return rr
		}

		// 2a. /api/host/save-attachments 使用 message_ids 展开（单封仅 1 真实附件走 single 模式，忽略内联）
		rrSingleMsg := postHost("/api/host/save-attachments", fmt.Sprintf(`{"message_ids":[%d,%d]}`, msg1, msg1))
		if rrSingleMsg.Code != http.StatusOK {
			t.Fatalf("message_ids single failed: %d %s", rrSingleMsg.Code, rrSingleMsg.Body.String())
		}
		var singleResp map[string]any
		_ = json.Unmarshal(rrSingleMsg.Body.Bytes(), &singleResp)
		if singleResp["mode"] != "single" || int(singleResp["saved_count"].(float64)) != 1 || savedName != "doc.pdf" || string(savedData) != "PDF-A" {
			t.Fatalf("unexpected message_ids single result: resp=%+v name=%q data=%q", singleResp, savedName, string(savedData))
		}

		// 2b. message_ids 多封展开走 ZIP 降级（因 zipBridge 未实现 HostBatchAttachmentSaver）
		rrMultiMsg := postHost("/api/host/save-attachments", fmt.Sprintf(`{"message_ids":[%d,%d],"archive_name":"msgs-bundle"}`, msg1, msg2))
		if rrMultiMsg.Code != http.StatusOK {
			t.Fatalf("message_ids multi failed: %d %s", rrMultiMsg.Code, rrMultiMsg.Body.String())
		}
		var multiResp map[string]any
		_ = json.Unmarshal(rrMultiMsg.Body.Bytes(), &multiResp)
		if multiResp["mode"] != "zip" || int(multiResp["saved_count"].(float64)) != 2 || savedName != "msgs-bundle.zip" {
			t.Fatalf("unexpected message_ids zip result: resp=%+v name=%q", multiResp, savedName)
		}
		zr, err := zip.NewReader(bytes.NewReader(savedData), int64(len(savedData)))
		if err != nil || len(zr.File) != 2 {
			t.Fatalf("invalid zip from message_ids: err=%v len=%d", err, len(zr.File))
		}

		// 2c. message_ids 指向目录外真实附件 -> 403 Forbidden
		rrEsc := postHost("/api/host/save-attachments", fmt.Sprintf(`{"message_ids":[%d]}`, msgOutside))
		if rrEsc.Code != http.StatusForbidden {
			t.Fatalf("受控目录外附件应返回 403，实际=%d body=%s", rrEsc.Code, rrEsc.Body.String())
		}

		// 2d. message_ids 无附件 -> 404；>200 封 -> 400
		if rr := postHost("/api/host/save-attachments", fmt.Sprintf(`{"message_ids":[%d]}`, msgNoAtt)); rr.Code != http.StatusNotFound {
			t.Fatalf("无附件邮件应返回 404，实际=%d", rr.Code)
		}
		over200 := make([]int64, 201)
		for i := range over200 {
			over200[i] = int64(i + 1)
		}
		over200Body, _ := json.Marshal(map[string]any{"message_ids": over200})
		if rr := postHost("/api/host/save-attachments", string(over200Body)); rr.Code != http.StatusBadRequest {
			t.Fatalf(">200 message_ids 应返回 400，实际=%d", rr.Code)
		}

		// 2e. POST /api/host/save-messages-eml：跨站/非 JSON 鉴权阻断 (403)
		badEMLReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888/api/host/save-messages-eml", strings.NewReader(fmt.Sprintf(`{"ids":[%d]}`, msg1)))
		badEMLReq.Host = "127.0.0.1:18888"
		badEMLReq.RemoteAddr = "127.0.0.1:56203"
		badEMLReq.Header.Set("Content-Type", "text/plain")
		badEMLReq.Header.Set("Origin", "http://127.0.0.1:18888")
		badEMLReq.Header.Set("Sec-Fetch-Site", "same-origin")
		badEMLRR := httptest.NewRecorder()
		srv.Handler().ServeHTTP(badEMLRR, badEMLReq)
		if badEMLRR.Code != http.StatusForbidden {
			t.Fatalf("非 JSON save-messages-eml 应返回 403，实际=%d", badEMLRR.Code)
		}

		// 2f. POST /api/host/save-messages-eml 单封 -> mode="single" 直接保存 .eml
		rrEMLSingle := postHost("/api/host/save-messages-eml", fmt.Sprintf(`{"ids":[%d,%d]}`, msg1, msg1))
		if rrEMLSingle.Code != http.StatusOK {
			t.Fatalf("save-messages-eml single failed: %d %s", rrEMLSingle.Code, rrEMLSingle.Body.String())
		}
		var emlSingleResp map[string]any
		_ = json.Unmarshal(rrEMLSingle.Body.Bytes(), &emlSingleResp)
		wantEMLName := fmt.Sprintf("maillite-%d.eml", msg1)
		if emlSingleResp["mode"] != "single" || int(emlSingleResp["saved_count"].(float64)) != 1 || int(emlSingleResp["skipped_count"].(float64)) != 0 || savedName != wantEMLName || !strings.Contains(string(savedData), "Host Batch 1") {
			t.Fatalf("unexpected save-messages-eml single: resp=%+v name=%q", emlSingleResp, savedName)
		}

		// 2g. POST /api/host/save-messages-eml 多封（含不存在 ID 跳过）-> mode="zip" 打包保存
		rrEMLZip := postHost("/api/host/save-messages-eml", fmt.Sprintf(`{"ids":[%d,%d,999999],"archive_name":"exported-mails"}`, msg1, msg2))
		if rrEMLZip.Code != http.StatusOK {
			t.Fatalf("save-messages-eml zip failed: %d %s", rrEMLZip.Code, rrEMLZip.Body.String())
		}
		var emlZipResp map[string]any
		_ = json.Unmarshal(rrEMLZip.Body.Bytes(), &emlZipResp)
		if emlZipResp["mode"] != "zip" || int(emlZipResp["saved_count"].(float64)) != 2 || int(emlZipResp["skipped_count"].(float64)) != 1 || savedName != "exported-mails.zip" {
			t.Fatalf("unexpected save-messages-eml zip: resp=%+v name=%q", emlZipResp, savedName)
		}
		emlZR, err := zip.NewReader(bytes.NewReader(savedData), int64(len(savedData)))
		if err != nil || len(emlZR.File) != 2 {
			t.Fatalf("invalid EML zip: err=%v len=%d", err, len(emlZR.File))
		}

		// 2h. 空 ids -> 400、>100 ids -> 400、全部不存在 -> 404
		if rr := postHost("/api/host/save-messages-eml", `{"ids":[0,-5]}`); rr.Code != http.StatusBadRequest {
			t.Fatalf("empty ids expected 400, got %d", rr.Code)
		}
		over100 := make([]int64, 101)
		for i := range over100 {
			over100[i] = int64(i + 1)
		}
		over100Body, _ := json.Marshal(map[string]any{"ids": over100})
		if rr := postHost("/api/host/save-messages-eml", string(over100Body)); rr.Code != http.StatusBadRequest {
			t.Fatalf(">100 ids expected 400, got %d", rr.Code)
		}
		if rr := postHost("/api/host/save-messages-eml", `{"ids":[999999]}`); rr.Code != http.StatusNotFound {
			t.Fatalf("all missing ids expected 404, got %d", rr.Code)
		}
	})
}
