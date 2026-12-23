//go:build !lite

package notify

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/store"
)

type roundTripperFunc func(*http.Request) (*http.Response, error)

func (f roundTripperFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestBarkSSRFBlockingAndPrivateSelfHostAllowed(t *testing.T) {
	blocked := []string{
		"",
		"file:///etc/passwd",
		"file:/etc/passwd",
		"gopher://127.0.0.1:6379/_INFO",
		"ftp://api.day.app/MyKey",
		"javascript:alert(1)/x",
		"https:///MyKey",
		"http:///MyKey",
		"http://localhost/MyKey",
		"http://localhost:8080/MyKey",
		"https://sub.localhost/MyKey",
		"http://localhost./MyKey",
		"http://127.0.0.1/MyKey",
		"http://127.0.0.1:8080/MyKey",
		"http://127.9.8.7:8080/MyKey",
		"http://[::1]:8080/MyKey",
		"http://[::ffff:127.0.0.1]:8080/MyKey",
		"http://0.0.0.0:8080/MyKey",
		"http://[::]:8080/MyKey",
		"http://169.254.169.254/latest/meta-data",
		"http://[::ffff:169.254.169.254]/MyKey",
		"http://[fe80::1]/MyKey",
		"http://metadata.google.internal/computeMetadata/v1",
		"https://metadata.google.internal./Key",
		"http://metadata.goog/Key",
	}
	for _, raw := range blocked {
		ep, key, err := ParseBarkTarget(raw)
		if err == nil {
			t.Fatalf("ParseBarkTarget(%q) should have been rejected, got ep=%q key=%q", raw, ep, key)
		}
	}

	allowed := []struct {
		raw     string
		wantEP  string
		wantKey string
	}{
		{"AbCdEf123456", "https://api.day.app/push", "AbCdEf123456"},
		{"https://api.day.app/MyDeviceKey888/", "https://api.day.app/push", "MyDeviceKey888"},
		{"HTTP://192.168.1.50:8080/SelfHostKey1", "http://192.168.1.50:8080/push", "SelfHostKey1"},
		{"http://10.0.0.12:8080/SelfHostKey2", "http://10.0.0.12:8080/push", "SelfHostKey2"},
		{"http://172.16.8.20:8080/SelfHostKey3", "http://172.16.8.20:8080/push", "SelfHostKey3"},
		{"192.168.50.9:8080/SelfHostKey4", "https://192.168.50.9:8080/push", "SelfHostKey4"},
		{"https://bark.myhome.example/SelfHostKey5", "https://bark.myhome.example/push", "SelfHostKey5"},
	}
	for _, tc := range allowed {
		ep, key, err := ParseBarkTarget(tc.raw)
		if err != nil {
			t.Fatalf("ParseBarkTarget(%q) unexpectedly failed: %v", tc.raw, err)
		}
		if ep != tc.wantEP || key != tc.wantKey {
			t.Fatalf("ParseBarkTarget(%q) = (%q, %q), want (%q, %q)", tc.raw, ep, key, tc.wantEP, tc.wantKey)
		}
	}
}

func TestBarkDialContextBlocksDNSRebindingAndTruncatesErrorBody(t *testing.T) {
	// 1. 模拟 DNS Rebinding：看似合法的外网域名解析到回环/云元数据/未指定 IP，必须被自定义 DialContext 拦截
	rebindTargets := []string{"127.0.0.1", "::1", "169.254.169.254", "0.0.0.0", "fe80::1"}
	origLookup := lookupBarkIPAddr
	t.Cleanup(func() { lookupBarkIPAddr = origLookup })

	cli, err := buildBarkHTTPClient("")
	if err != nil {
		t.Fatalf("buildBarkHTTPClient failed: %v", err)
	}
	defer closeHTTPClientIdle(cli)

	for _, badIP := range rebindTargets {
		lookupBarkIPAddr = func(_ context.Context, _ string) ([]net.IPAddr, error) {
			return []net.IPAddr{{IP: net.ParseIP(badIP)}}, nil
		}
		req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, "http://rebind.example.test:8080/push", strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		resp, doErr := cli.Do(req)
		if resp != nil {
			_ = resp.Body.Close()
		}
		if doErr == nil {
			t.Fatalf("expected DNS rebinding to %s to be blocked, but succeeded", badIP)
		}
		if !strings.Contains(doErr.Error(), "禁止访问受限目标地址") {
			t.Fatalf("expected SSRF block error for %s, got: %v", badIP, doErr)
		}
	}

	// 普通内网自建 Bark IP 应通过 validateBarkIP 校验
	for _, privateIP := range []string{"192.168.1.25", "10.20.30.40", "172.16.0.9", "172.31.255.1"} {
		if err := validateBarkIP(net.ParseIP(privateIP)); err != nil {
			t.Fatalf("private LAN Bark IP %s should be allowed, got error: %v", privateIP, err)
		}
	}

	// 2. 验证非 200 响应体读取上限最多 512 字节且报错截断，不向前端回显海量原始响应
	hugeBody := strings.Repeat("A", 32*1024) + "TAIL_SECRET_MARKER"
	var readCount atomic.Int64
	mockCli := &http.Client{
		Transport: roundTripFunc(func(_ *http.Request) (*http.Response, error) {
			rc := &countingReadCloser{
				r:     strings.NewReader(hugeBody),
				count: &readCount,
			}
			return &http.Response{
				StatusCode: http.StatusInternalServerError,
				Body:       rc,
				Header:     make(http.Header),
			}, nil
		}),
	}
	postErr := postBarkJSON(context.Background(), mockCli, "https://bark.example.test/push", barkPushPayload{
		DeviceKey: "Key123",
		Title:     "Test",
		Body:      "Body",
	})
	if postErr == nil {
		t.Fatalf("expected HTTP 500 error from postBarkJSON")
	}
	if readCount.Load() > maxBarkErrorBodyBytes {
		t.Fatalf("non-200 response read %d bytes, expected <= %d", readCount.Load(), maxBarkErrorBodyBytes)
	}
	if strings.Contains(postErr.Error(), "TAIL_SECRET_MARKER") || len(postErr.Error()) > 320 {
		t.Fatalf("error message was not properly truncated: len=%d msg=%q", len(postErr.Error()), postErr.Error())
	}
}

type countingReadCloser struct {
	r     io.Reader
	count *atomic.Int64
}

func (c *countingReadCloser) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.count.Add(int64(n))
	return n, err
}

func (c *countingReadCloser) Close() error { return nil }

func TestTelegramBotTokenValidationAndErrorSanitization(t *testing.T) {
	invalidTokens := []string{
		"",
		"not-a-valid-token",
		":missingBotID",
		"123456:",
		"abc:DEF_123",
		"123456:abc/../../getMe",
		"123456:abc?chat_id=1",
		"123456:abc#frag",
		"123456:abc def",
		"123456:abc\nxyz",
	}
	for _, tok := range invalidTokens {
		if err := validateBotToken(tok); err == nil {
			t.Fatalf("validateBotToken(%q) should fail", tok)
		}
	}

	secretToken := "987654321:AAHSuperSecret_Token-999"
	if err := validateBotToken(secretToken); err != nil {
		t.Fatalf("valid token rejected: %v", err)
	}

	// 验证 SendTelegramBotNotifications 对非法 token 立即拒绝，不发起任何网络请求
	err := SendTelegramBotNotifications(context.Background(), []store.MessageSummary{
		{Subject: "Hi", OTPCode: "123456"},
	}, TGBotConfig{
		Enabled:  true,
		BotToken: "123456:bad/../../inject",
		ChatID:   "10001",
	})
	if err == nil {
		t.Fatalf("expected error for path-injection bot token")
	}
	if strings.Contains(err.Error(), "bad/../../inject") {
		t.Fatalf("validation error leaked raw token: %v", err)
	}

	// 验证网络层 *url.Error 返回的错误与日志经 sanitizeTGError 彻底脱敏，不含原 token
	origFactory := newTGHTTPClient
	t.Cleanup(func() { newTGHTTPClient = origFactory })
	newTGHTTPClient = func(_ string) (*http.Client, error) {
		return &http.Client{
			Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				// 触发 net/http 构造包含完整请求 URL（含 /bot<token>/sendMessage）的 *url.Error
				return nil, errors.New("dial tcp: connection refused for " + req.URL.String())
			}),
		}, nil
	}

	sendErr := SendTelegramBotNotifications(context.Background(), []store.MessageSummary{
		{Subject: "OTP", OTPCode: "654321"},
	}, TGBotConfig{
		Enabled:  true,
		BotToken: secretToken,
		ChatID:   "10001",
	})
	if sendErr == nil {
		t.Fatalf("expected SendTelegramBotNotifications network failure")
	}
	if strings.Contains(sendErr.Error(), secretToken) || strings.Contains(sendErr.Error(), "AAHSuperSecret") {
		t.Fatalf("SendTelegramBotNotifications leaked bot token in error: %v", sendErr)
	}
	if !strings.Contains(sendErr.Error(), "bot<redacted>") {
		t.Fatalf("expected bot<redacted> placeholder in sanitized error, got: %v", sendErr)
	}

	// 验证 fetchTGUpdates 同样脱敏
	cli, _ := newTGHTTPClient("")
	_, pollErr := fetchTGUpdates(context.Background(), cli, secretToken, 0)
	if pollErr == nil {
		t.Fatalf("expected fetchTGUpdates network failure")
	}
	if strings.Contains(pollErr.Error(), secretToken) || !strings.Contains(pollErr.Error(), "bot<redacted>") {
		t.Fatalf("fetchTGUpdates leaked or failed to redact token: %v", pollErr)
	}
}

func TestTGBotPollerReloadAndStopRaceFree(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "tg.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	validToken := "112233445:AAHTestPollerToken_01"
	if err := st.SaveSettings(store.SystemSettings{
		TGBotEnabled: true,
		TGBotToken:   validToken,
		TGChatID:     "424242",
	}); err != nil {
		t.Fatal(err)
	}

	var (
		inFlight     atomic.Int32
		maxInFlight  atomic.Int32
		totalPolls   atomic.Int32
		firstPollHit = make(chan struct{}, 1)
	)

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 模拟长轮询阻塞，直到客户端取消 context 或短暂超时
		select {
		case <-r.Context().Done():
			return
		case <-time.After(150 * time.Millisecond):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"result":[]}`))
		}
	}))
	t.Cleanup(ts.Close)

	origBase := tgAPIBase
	origFactory := newTGHTTPClient
	tgAPIBase = ts.URL
	newTGHTTPClient = func(_ string) (*http.Client, error) {
		baseTr := &http.Transport{}
		return &http.Client{
			Transport: roundTripperFunc(func(req *http.Request) (*http.Response, error) {
				cur := inFlight.Add(1)
				defer inFlight.Add(-1)
				for {
					prev := maxInFlight.Load()
					if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
						break
					}
				}
				if totalPolls.Add(1) == 1 {
					select {
					case firstPollHit <- struct{}{}:
					default:
					}
				}
				resp, rtErr := baseTr.RoundTrip(req)
				if rtErr != nil {
					baseTr.CloseIdleConnections()
				}
				return resp, rtErr
			}),
		}, nil
	}
	t.Cleanup(func() {
		tgAPIBase = origBase
		newTGHTTPClient = origFactory
	})

	poller := NewTGBotPoller(st, nil)
	t.Cleanup(poller.Stop)
	poller.Reload()

	select {
	case <-firstPollHit:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for first getUpdates poll")
	}

	// 并发高频 Reload，验证旧循环退出后新循环才启动（任意时刻最多 1 个活跃 getUpdates，无 409 冲突）
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			poller.Reload()
		}()
	}
	wg.Wait()

	if got := maxInFlight.Load(); got > 1 {
		t.Fatalf("detected overlapping getUpdates poll loops (max concurrent = %d > 1)", got)
	}

	// Stop 必须等待当前轮询完全退出；之后关闭 DB 不得产生任何竞态或后续访问
	poller.Stop()
	if cur := inFlight.Load(); cur != 0 {
		t.Fatalf("expected 0 in-flight getUpdates after Stop(), got %d", cur)
	}
	pollsAtStop := totalPolls.Load()

	// Stop 后再次 Reload 必须为空操作，不启动新协程
	poller.Reload()
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	if totalPolls.Load() != pollsAtStop {
		t.Fatalf("unexpected getUpdates calls after Stop(): before=%d after=%d", pollsAtStop, totalPolls.Load())
	}
}

func TestTelegramCopyTextButtonMarkup(t *testing.T) {
	text, markup := formatTGIncomingMessage(store.MessageSummary{
		AccountEmail: "dev@example.com",
		FromName:     "GitHub",
		FromAddress:  "noreply@github.com",
		ToAddress:    "dev@example.com",
		Subject:      "GitHub Code",
		OTPCode:      "849201",
		VerifyURL:    "https://github.com/login/device",
	}, "https://mail.example.com")
	if !strings.Contains(text, "849201") || markup == nil {
		t.Fatalf("expected OTP text and inline markup, got text=%q markup=%v", text, markup)
	}
	mMap, ok := markup.(map[string]any)
	if !ok {
		t.Fatalf("unexpected markup type: %T", markup)
	}
	kb, ok := mMap["inline_keyboard"].([][]map[string]any)
	if !ok || len(kb) < 2 {
		t.Fatalf("expected 2 rows in inline_keyboard, got %+v", mMap)
	}
	copyObj, ok := kb[0][0]["copy_text"].(map[string]string)
	if !ok || copyObj["text"] != "849201" {
		t.Fatalf("expected Bot API 7.11 copy_text=849201 in row 0, got %+v", kb[0][0])
	}
}

func TestTGBotOffsetTokenIsolationAndPostMethodCheck(t *testing.T) {
	tokA := "111111111:AAHFirstBotSecret_TokenA"
	tokB := "222222222:AAHSecondBotSecret_TokenB"

	keyA := tgUpdateOffsetKVKey(tokA)
	keyB := tgUpdateOffsetKVKey(tokB)
	if !strings.HasPrefix(keyA, "tg_last_update_id:") || len(keyA) != len("tg_last_update_id:")+16 {
		t.Fatalf("unexpected offset kv key format: %q", keyA)
	}
	if keyA == keyB || strings.Contains(keyA, "AAHFirst") {
		t.Fatalf("expected distinct hashed offset keys without raw secret: keyA=%q keyB=%q", keyA, keyB)
	}

	var statusToReturn atomic.Int32
	var bodyToReturn atomic.Value
	statusToReturn.Store(http.StatusUnauthorized)
	bodyToReturn.Store(`{"ok":false,"description":"Unauthorized: bad token 111111111:AAHFirstBotSecret_TokenA"}`)

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(int(statusToReturn.Load()))
		_, _ = w.Write([]byte(bodyToReturn.Load().(string)))
	}))
	defer ts.Close()

	origBase := tgAPIBase
	origFactory := newTGHTTPClient
	tgAPIBase = ts.URL
	newTGHTTPClient = func(_ string) (*http.Client, error) {
		return &http.Client{Transport: &http.Transport{}}, nil
	}
	t.Cleanup(func() {
		tgAPIBase = origBase
		newTGHTTPClient = origFactory
	})

	// 1. HTTP 401 或 ok=false 必须返回经 sanitizeTGError 脱敏的错误
	err := SyncTelegramBotCommands(context.Background(), TGBotConfig{
		Enabled:  true,
		BotToken: tokA,
		ChatID:   "10001",
	})
	if err == nil {
		t.Fatalf("expected SyncTelegramBotCommands to fail on 401/ok=false")
	}
	if strings.Contains(err.Error(), tokA) || strings.Contains(err.Error(), "AAHFirstBotSecret") {
		t.Fatalf("postTGAPIMethod leaked raw bot token in error: %v", err)
	}

	// 2. HTTP 200 但 ok=false 同样必须返回错误
	statusToReturn.Store(http.StatusOK)
	bodyToReturn.Store(`{"ok":false,"description":"Bad Request: commands invalid"}`)
	if err := SyncTelegramBotCommands(context.Background(), TGBotConfig{
		Enabled:  true,
		BotToken: tokA,
		ChatID:   "10001",
	}); err == nil {
		t.Fatalf("expected SyncTelegramBotCommands to fail on HTTP 200 with ok=false")
	}

	// 3. HTTP 200 且 ok=true 正常成功
	bodyToReturn.Store(`{"ok":true,"result":true}`)
	if err := SyncTelegramBotCommands(context.Background(), TGBotConfig{
		Enabled:  true,
		BotToken: tokA,
		ChatID:   "10001",
	}); err != nil {
		t.Fatalf("expected SyncTelegramBotCommands to succeed on ok=true, got: %v", err)
	}
}
