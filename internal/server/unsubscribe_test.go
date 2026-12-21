package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/emersion/go-msgauth/dkim"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/store"
)

func TestExtractTrustedDKIMStatusTopHeaderOnly(t *testing.T) {
	passHeader := "mx.example.net; dkim=pass header.i=@brand.co.uk header.s=sel"
	failHeader := "mx.example.net; dkim=fail header.i=@brand.co.uk header.s=sel"
	softHeader := "mx.example.net; dkim=temperror header.i=@brand.co.uk"

	if got := mail.ExtractTrustedDKIMStatus([]string{passHeader, failHeader}, nil); got != "pass" {
		t.Fatalf("top pass = %q, want pass", got)
	}
	if got := mail.ExtractTrustedDKIMStatus([]string{failHeader, passHeader}, nil); got != "fail" {
		t.Fatalf("top fail with forged second pass = %q, want fail", got)
	}
	if got := mail.ExtractTrustedDKIMStatus([]string{"   ", failHeader, passHeader}, nil); got != "fail" {
		t.Fatalf("first non-empty is fail = %q, want fail", got)
	}
	if got := mail.ExtractTrustedDKIMStatus([]string{softHeader}, nil); got != "fail" {
		t.Fatalf("temperror = %q, want fail", got)
	}
	if got := mail.ExtractTrustedDKIMStatus([]string{"not a valid authres header !!!"}, nil); got != "" {
		t.Fatalf("malformed header = %q, want empty", got)
	}
	if got := mail.ExtractTrustedDKIMStatus(nil, []byte("DKIM-Signature: v=1; dkim=pass")); got != "" {
		t.Fatalf("no authentication-results should not trust raw strings: %q", got)
	}

	// 同头双签名攻击：原品牌 dkim=fail + 攻击者自签无关域名 dkim=pass + dmarc=fail 必须被拒绝
	misalignedDual := "mx.example.net; dkim=fail header.i=@bank.com; dkim=pass header.i=@spam-tracker.xyz; dmarc=fail"
	if got := mail.ExtractTrustedDKIMStatus([]string{misalignedDual}, nil, "security@bank.com", "<https://spam-tracker.xyz/u>"); got != "fail" {
		t.Fatalf("dmarc=fail must reject even if attacker domain matches list-unsubscribe: %q", got)
	}
	misalignedOnly := "mx.example.net; dkim=pass header.i=@unrelated-signer.xyz"
	if got := mail.ExtractTrustedDKIMStatus([]string{misalignedOnly}, nil, "news@brand.co.uk", "<https://mail.brand.co.uk/u>"); got != "fail" {
		t.Fatalf("unaligned dkim=pass domain must return fail, got %q", got)
	}
	alignedPass := "mx.example.net; dkim=pass header.i=@sub.brand.co.uk; dmarc=pass"
	if got := mail.ExtractTrustedDKIMStatus([]string{alignedPass}, nil, "news@brand.co.uk"); got != "pass" {
		t.Fatalf("aligned dkim=pass subdomain must pass, got %q", got)
	}

	// 无 Authentication-Results 头时，真实调用 VerifyRawMessageDKIM 进行 RSA-SHA256 密码学验签与主域对齐检查
	privKey, kErr := rsa.GenerateKey(rand.Reader, 2048)
	if kErr != nil {
		t.Fatalf("generate rsa key: %v", kErr)
	}
	pubDER, kErr := x509.MarshalPKIXPublicKey(&privKey.PublicKey)
	if kErr != nil {
		t.Fatalf("marshal public key: %v", kErr)
	}
	txtRecord := "v=DKIM1; k=rsa; p=" + base64.StdEncoding.EncodeToString(pubDER)
	origTXT := mail.DKIMLookupTXT
	mail.DKIMLookupTXT = func(domain string) ([]string, error) {
		if strings.EqualFold(domain, "sel1._domainkey.brand.co.uk") {
			return []string{txtRecord}, nil
		}
		return nil, net.UnknownNetworkError("not found")
	}
	defer func() { mail.DKIMLookupTXT = origTXT }()

	unsignedRaw := "From: News <news@brand.co.uk>\r\n" +
		"To: user@shop.test\r\n" +
		"Subject: Weekly Update\r\n" +
		"List-Unsubscribe: <https://news.brand.co.uk/unsub?id=1>\r\n" +
		"List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n" +
		"\r\n" +
		"Hello subscriber!\r\n"
	var signedBuf bytes.Buffer
	if sErr := dkim.Sign(&signedBuf, strings.NewReader(unsignedRaw), &dkim.SignOptions{
		Domain:   "brand.co.uk",
		Selector: "sel1",
		Signer:   privKey,
	}); sErr != nil {
		t.Fatalf("dkim.Sign failed: %v", sErr)
	}
	signedBytes := signedBuf.Bytes()
	if got := mail.ExtractTrustedDKIMStatus(nil, signedBytes, "news@brand.co.uk"); got != "pass" {
		t.Fatalf("valid cryptographic DKIM signature should verify as pass, got %q", got)
	}
	tampered := bytes.Replace(signedBytes, []byte("Hello subscriber!"), []byte("Tampered body!!"), 1)
	if got := mail.ExtractTrustedDKIMStatus(nil, tampered, "news@brand.co.uk"); got != "fail" {
		t.Fatalf("tampered DKIM body must fail verification, got %q", got)
	}
}

func TestParseRFC8058OneClickURLValidation(t *testing.T) {
	post := "List-Unsubscribe=One-Click"
	valid, err := mail.ParseRFC8058OneClickURL("<mailto:unsub@brand.co.uk>, <https://news.brand.co.uk/u?id=abc>", post)
	if err != nil {
		t.Fatalf("valid parse failed: %v", err)
	}
	if valid != "https://news.brand.co.uk/u?id=abc" {
		t.Fatalf("valid url = %q", valid)
	}
	if _, err := mail.ParseRFC8058OneClickURL("<http://news.brand.co.uk/u>", post); err == nil {
		t.Fatalf("http:// should be rejected")
	}
	if _, err := mail.ParseRFC8058OneClickURL("<https://news.brand.co.uk:8443/u>", post); err == nil {
		t.Fatalf("non-443 port should be rejected")
	}
	if _, err := mail.ParseRFC8058OneClickURL("<https://user:pass@news.brand.co.uk/u>", post); err == nil {
		t.Fatalf("userinfo should be rejected")
	}
	if _, err := mail.ParseRFC8058OneClickURL("<https://news.brand.co.uk/u>", ""); err == nil {
		t.Fatalf("missing List-Unsubscribe-Post should be rejected")
	}
	if _, err := mail.ParseRFC8058OneClickURL("<https://news.brand.co.uk/u>", "List-Unsubscribe=no"); err == nil {
		t.Fatalf("non One-Click post should be rejected")
	}
	if _, err := mail.ParseRFC8058OneClickURL("https://news.brand.co.uk/u", post); err == nil {
		t.Fatalf("bare url without angle brackets should be rejected")
	}
}

type unsubscribeRoundTripFunc func(*http.Request) (*http.Response, error)

func (f unsubscribeRoundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestExecuteOneClickUnsubscribeSSRFAndRedirectGuards(t *testing.T) {
	oldLookup := mail.UnsubscribeLookupNetIP
	oldFactory := mail.UnsubscribeTransportFactory
	t.Cleanup(func() {
		mail.UnsubscribeLookupNetIP = oldLookup
		mail.UnsubscribeTransportFactory = oldFactory
	})

	var lookups int32
	mail.UnsubscribeLookupNetIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
		atomic.AddInt32(&lookups, 1)
		return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
	}
	var transportCalls int32
	mail.UnsubscribeTransportFactory = func(proxyURL string, directDial func(context.Context, string, string) (net.Conn, error)) (http.RoundTripper, error) {
		atomic.AddInt32(&transportCalls, 1)
		return unsubscribeRoundTripFunc(func(req *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("ok")), Request: req}, nil
		}), nil
	}

	// 非 https / 非 443 / 字面量 IP / 内嵌凭据全部在预检阶段拒绝
	for _, target := range []string{
		"http://news.brand.co.uk/u",
		"https://news.brand.co.uk:8443/u",
		"https://93.184.216.34/u",
		"https://user:pass@news.brand.co.uk/u",
	} {
		if _, err := mail.ExecuteOneClickUnsubscribe(context.Background(), target, ""); err == nil {
			t.Fatalf("target %q expected rejection", target)
		}
	}
	if atomic.LoadInt32(&transportCalls) != 0 {
		t.Fatalf("transport should not be invoked for invalid targets")
	}

	// SSRF 地址（回环、私网、CGNAT、链路本地、IMDS、NAT64）拒绝
	for _, ip := range []string{
		"127.0.0.1",
		"192.168.1.10",
		"10.0.0.5",
		"100.64.0.1",
		"169.254.169.254",
		"100.100.100.200",
		"64:ff9b::c0a8:0101",
	} {
		badIP := netip.MustParseAddr(ip)
		mail.UnsubscribeLookupNetIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
			return []netip.Addr{badIP}, nil
		}
		mail.UnsubscribeTransportFactory = func(proxyURL string, directDial func(context.Context, string, string) (net.Conn, error)) (http.RoundTripper, error) {
			t.Fatalf("transport factory must not be reached for blocked IP %s", ip)
			return nil, nil
		}
		if _, err := mail.ExecuteOneClickUnsubscribe(context.Background(), "https://news.brand.co.uk/u", ""); err == nil {
			t.Fatalf("SSRF IP %s expected rejection", ip)
		}
	}

	// 恢复公共公网解析
	mail.UnsubscribeLookupNetIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
	}

	// 跨 eTLD（news.brand.co.uk -> evil.co.uk）302 必须拒绝，且不得发第二次请求
	var crossCalls int32
	mail.UnsubscribeTransportFactory = func(proxyURL string, directDial func(context.Context, string, string) (net.Conn, error)) (http.RoundTripper, error) {
		return unsubscribeRoundTripFunc(func(req *http.Request) (*http.Response, error) {
			atomic.AddInt32(&crossCalls, 1)
			h := make(http.Header)
			h.Set("Location", "https://evil.co.uk/unsubscribe")
			return &http.Response{StatusCode: 302, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
		}), nil
	}
	if _, err := mail.ExecuteOneClickUnsubscribe(context.Background(), "https://news.brand.co.uk/u", ""); err == nil {
		t.Fatalf("cross-eTLD redirect expected rejection")
	}
	if atomic.LoadInt32(&crossCalls) != 1 {
		t.Fatalf("cross-eTLD redirect should stop after first response, calls=%d", crossCalls)
	}

	// 同注册主域（news.brand.co.uk -> sub.brand.co.uk）重定向允许，且保持受控 POST One-Click 表单
	var sameCalls int32
	mail.UnsubscribeTransportFactory = func(proxyURL string, directDial func(context.Context, string, string) (net.Conn, error)) (http.RoundTripper, error) {
		return unsubscribeRoundTripFunc(func(req *http.Request) (*http.Response, error) {
			n := atomic.AddInt32(&sameCalls, 1)
			if n == 1 {
				h := make(http.Header)
				h.Set("Location", "https://sub.brand.co.uk/u")
				return &http.Response{StatusCode: 307, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
			}
			body, _ := io.ReadAll(req.Body)
			if req.Method != http.MethodPost || string(body) != "List-Unsubscribe=One-Click" {
				t.Errorf("redirected request method=%s body=%q", req.Method, string(body))
			}
			if req.Header.Get("Content-Type") != "application/x-www-form-urlencoded" {
				t.Errorf("redirected content-type=%q", req.Header.Get("Content-Type"))
			}
			if req.Header.Get("Cookie") != "" || req.Header.Get("Referer") != "" {
				t.Errorf("redirect leaked cookie/referer: cookie=%q referer=%q", req.Header.Get("Cookie"), req.Header.Get("Referer"))
			}
			return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("ok")), Request: req}, nil
		}), nil
	}
	status, err := mail.ExecuteOneClickUnsubscribe(context.Background(), "https://news.brand.co.uk/u", "")
	if err != nil || status != 200 {
		t.Fatalf("same-eTLD redirect status=%d err=%v", status, err)
	}
	if atomic.LoadInt32(&sameCalls) != 2 {
		t.Fatalf("same-eTLD redirect calls=%d, want 2", sameCalls)
	}

	// 代理模式同样先做预检：字面量/回环目标被拒绝，跨 eTLD 跳转同样被拒绝
	mail.UnsubscribeTransportFactory = func(proxyURL string, directDial func(context.Context, string, string) (net.Conn, error)) (http.RoundTripper, error) {
		h := make(http.Header)
		h.Set("Location", "https://evil.co.uk/unsubscribe")
		return unsubscribeRoundTripFunc(func(req *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 302, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
		}), nil
	}
	if _, err := mail.ExecuteOneClickUnsubscribe(context.Background(), "https://news.brand.co.uk/u", "http://127.0.0.1:7890"); err == nil {
		t.Fatalf("proxy mode cross-eTLD redirect expected rejection")
	}
	mail.UnsubscribeLookupNetIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("100.100.100.200")}, nil
	}
	if _, err := mail.ExecuteOneClickUnsubscribe(context.Background(), "https://news.brand.co.uk/u", "http://127.0.0.1:7890"); err == nil {
		t.Fatalf("proxy mode IMDS preflight expected rejection")
	}
}

func newUnsubscribeTestServer(t *testing.T) (*Server, *store.Store, int64) {
	t.Helper()
	dir := t.TempDir()
	v, err := crypto.NewVaultFromDirWithOptions(dir, crypto.VaultOptions{SkipKeychain: true, PreferKeyfile: true})
	if err != nil {
		t.Fatalf("NewVault: %v", err)
	}
	st, err := store.Open(dir+"/unsub.db", v)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	cfg := &config.Config{Host: "127.0.0.1", Port: 18897, DataDir: dir}
	srv := New(cfg, st, nil, nil)
	acc, err := st.CreateAccount(store.AccountInput{
		Email:       "unsub@outlook.com",
		DisplayName: "Unsub",
		Provider:    "outlook",
		IMAPHost:    "outlook.office365.com",
		IMAPPort:    993,
		AuthType:    store.AuthTypePassword,
		Password:    "password-123456",
		ProxyMode:   "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	return srv, st, acc.ID
}

func seedUnsubscribeMessage(t *testing.T, st *store.Store, accID int64, uid uint32, dkim string) int64 {
	t.Helper()
	id, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:           accID,
		UID:                 uid,
		Subject:             "Newsletter",
		FromName:            "Brand",
		FromAddress:         "news@brand.co.uk",
		ToAddress:           "unsub@outlook.com",
		ReceivedAt:          time.Now(),
		TextBody:            "hello",
		ListUnsubscribe:     "<mailto:unsub@brand.co.uk>, <https://news.brand.co.uk/u?id=1>",
		ListUnsubscribePost: "List-Unsubscribe=One-Click",
		DKIMStatus:          dkim,
	})
	if err != nil {
		t.Fatalf("SaveMessage: %v", err)
	}
	return id
}

func TestUnsubscribeHandlersRequireDKIMAndEnforceBatchLimit(t *testing.T) {
	srv, st, accID := newUnsubscribeTestServer(t)
	handler := srv.Handler()
	unverifiedID := seedUnsubscribeMessage(t, st, accID, 101, "fail")
	passInvalidURLID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:           accID,
		UID:                 102,
		Subject:             "Bad link",
		FromName:            "Brand",
		FromAddress:         "news@brand.co.uk",
		ToAddress:           "unsub@outlook.com",
		ReceivedAt:          time.Now(),
		TextBody:            "hello",
		ListUnsubscribe:     "<http://news.brand.co.uk/u>",
		ListUnsubscribePost: "List-Unsubscribe=One-Click",
		DKIMStatus:          "pass",
	})
	if err != nil {
		t.Fatalf("SaveMessage bad link: %v", err)
	}
	unverifiedBadLinkID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:           accID,
		UID:                 103,
		Subject:             "Unverified bad link",
		FromName:            "Brand",
		FromAddress:         "news@brand.co.uk",
		ToAddress:           "unsub@outlook.com",
		ReceivedAt:          time.Now(),
		TextBody:            "hello",
		ListUnsubscribe:     "<http://news.brand.co.uk/u>",
		ListUnsubscribePost: "List-Unsubscribe=One-Click",
		DKIMStatus:          "fail",
	})
	if err != nil {
		t.Fatalf("SaveMessage unverified bad link: %v", err)
	}

	// 1. 非 pass 且未显式确认 -> 409，绝不触发任何出站请求
	req := httptest.NewRequest(http.MethodPost, "/api/messages/"+itoa(unverifiedID)+"/unsubscribe", strings.NewReader(`{}`))
	req.RemoteAddr = "127.0.0.1:12345"
	req.Host = "127.0.0.1:18897"
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("unverified unsubscribe status=%d body=%s, want 409", rec.Code, rec.Body.String())
	}

	// 2. 显式确认后越过 DKIM 门槛，但仍校验 Link 合法性（无 https 生效链接 -> 400，且不发起网络请求）
	req = httptest.NewRequest(http.MethodPost, "/api/messages/"+itoa(unverifiedBadLinkID)+"/unsubscribe", strings.NewReader(`{"confirm_unverified":true}`))
	req.RemoteAddr = "127.0.0.1:12345"
	req.Host = "127.0.0.1:18897"
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("confirmed unverified with bad link status=%d body=%s, want 400", rec.Code, rec.Body.String())
	}
	// 不确认时同一封邮件仍被 409 拦截
	req = httptest.NewRequest(http.MethodPost, "/api/messages/"+itoa(unverifiedBadLinkID)+"/unsubscribe", strings.NewReader(`{}`))
	req.RemoteAddr = "127.0.0.1:12345"
	req.Host = "127.0.0.1:18897"
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("unconfirmed bad-link status=%d body=%s, want 409", rec.Code, rec.Body.String())
	}

	// 3. pass 但 Link 非 https -> 400，绝不发起请求
	req = httptest.NewRequest(http.MethodPost, "/api/messages/"+itoa(passInvalidURLID)+"/unsubscribe", strings.NewReader(`{}`))
	req.RemoteAddr = "127.0.0.1:12345"
	req.Host = "127.0.0.1:18897"
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("pass + invalid link status=%d body=%s, want 400", rec.Code, rec.Body.String())
	}

	// 4. 批量：非 pass 邮件一律跳过，不发起请求；不存在的 ID 记为 failed
	batchBody, _ := json.Marshal(map[string]any{"ids": []int64{unverifiedID, 999999}})
	req = httptest.NewRequest(http.MethodPost, "/api/messages/unsubscribe-batch", bytes.NewReader(batchBody))
	req.RemoteAddr = "127.0.0.1:12345"
	req.Host = "127.0.0.1:18897"
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("batch status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Succeeded int `json:"succeeded"`
		Failed    int `json:"failed"`
		Skipped   int `json:"skipped_unverified"`
		Results   []struct {
			ID     int64  `json:"id"`
			Status string `json:"status"`
		} `json:"results"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode batch: %v", err)
	}
	if resp.Succeeded != 0 || resp.Failed != 1 || resp.Skipped != 1 {
		t.Fatalf("unexpected batch summary: %+v body=%s", resp, rec.Body.String())
	}

	// 5. 批量上限 20 与空数组校验
	tooMany := make([]int64, unsubscribeBatchMaxSize+1)
	for i := range tooMany {
		tooMany[i] = int64(i + 1)
	}
	overBody, _ := json.Marshal(map[string]any{"ids": tooMany})
	req = httptest.NewRequest(http.MethodPost, "/api/messages/unsubscribe-batch", bytes.NewReader(overBody))
	req.RemoteAddr = "127.0.0.1:12345"
	req.Host = "127.0.0.1:18897"
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("oversized batch status=%d, want 400", rec.Code)
	}
	req = httptest.NewRequest(http.MethodPost, "/api/messages/unsubscribe-batch", strings.NewReader(`{"ids":[]}`))
	req.RemoteAddr = "127.0.0.1:12345"
	req.Host = "127.0.0.1:18897"
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("empty batch status=%d, want 400", rec.Code)
	}
}

func itoa(v int64) string {
	b, _ := json.Marshal(v)
	return string(b)
}
