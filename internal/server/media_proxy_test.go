package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestMediaProxySSRFGuardAndCustomProxyAntiCorrelation(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{Host: "127.0.0.1", Port: 18931, DataDir: dir, DisableKey: true}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "m4.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	enabled := true
	customAcc, err := st.CreateAccount(store.AccountInput{
		Email:       "shop1@isolated.test",
		Provider:    "custom",
		IMAPHost:    "imap.isolated.test",
		IMAPPort:    993,
		Password:    "secret",
		ProxyMode:   "custom",
		CustomProxy: "socks5://127.0.0.1:19999",
		Enabled:     &enabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   customAcc.ID,
		UID:         1,
		Subject:     "Shop Banner",
		FromAddress: "news@brand.test",
		ToAddress:   "shop1@isolated.test",
		ReceivedAt:  time.Now(),
		HTMLBody:    `<img src="https://img.brand.test/banner.png" width="400" height="120">`,
	})
	if err != nil {
		t.Fatal(err)
	}

	srv := New(cfg, st, nil, notify.NewHub())

	// 1. 独立代理账号即使请求 remote_img=1 或 force_direct_img=1，也必须强制锁定 strict + CSP img-src 'self' data:
	for _, qs := range []string{"", "?remote_img=1", "?remote_img=smart", "?remote_img=always&force_direct_img=1"} {
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18931/api/messages/"+jsonInt64(msgID)+"/html"+qs, nil)
		req.RemoteAddr = "127.0.0.1:52000"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET html%s status=%d", qs, rec.Code)
		}
		if strings.Contains(rec.Body.String(), "https://img.brand.test/banner.png") {
			t.Fatalf("custom proxy account leaked direct external image URL on query %q: %s", qs, rec.Body.String())
		}
		if csp := rec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "img-src 'self' data:;") {
			t.Fatalf("custom proxy account must enforce strict CSP without https:, got %q", csp)
		}
	}

	// 2. 显式请求 ?remote_img=proxy 时，改写为同源签名路径，CSP 依然保持 img-src 'self' data:;
	reqProxyHTML := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18931/api/messages/"+jsonInt64(msgID)+"/html?remote_img=proxy", nil)
	reqProxyHTML.RemoteAddr = "127.0.0.1:52001"
	recProxyHTML := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recProxyHTML, reqProxyHTML)
	if recProxyHTML.Code != http.StatusOK {
		t.Fatalf("proxy html status=%d", recProxyHTML.Code)
	}
	if !strings.Contains(recProxyHTML.Body.String(), "/api/messages/"+jsonInt64(msgID)+"/proxy-image?u=") {
		t.Fatalf("expected signed proxy-image URL in body: %s", recProxyHTML.Body.String())
	}
	if recProxyHTML.Header().Get("X-MailLite-Via-Proxy") != "1" {
		t.Fatalf("expected X-MailLite-Via-Proxy=1, got %q", recProxyHTML.Header().Get("X-MailLite-Via-Proxy"))
	}
	if csp := recProxyHTML.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "img-src 'self' data:;") {
		t.Fatalf("proxy mode must still lock CSP to 'self' data:, got %q", csp)
	}

	// 2b. /api/tg/messages 与 /api/messages 列表摘要均须携带 account_proxy_mode="custom"，保障 /tg 气泡流与经典聚合流防关联
	reqTGMessages := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18931/api/tg/messages?account_id="+jsonInt64(customAcc.ID), nil)
	reqTGMessages.RemoteAddr = "127.0.0.1:52009"
	recTGMessages := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recTGMessages, reqTGMessages)
	if recTGMessages.Code != http.StatusOK || !strings.Contains(recTGMessages.Body.String(), `"account_proxy_mode":"custom"`) {
		t.Fatalf("/api/tg/messages must include account_proxy_mode=custom, got status=%d body=%s", recTGMessages.Code, recTGMessages.Body.String())
	}

	// 3. SSRF 全网段拦截测试（回环、RFC1918、CGNAT/Tailscale、阿里云 IMDS 100.100.100.200、NAT64 64:ff9b::/96）
	origLookup := mediaProxyLookupNetIP
	defer func() { mediaProxyLookupNetIP = origLookup }()

	blockedIPs := []string{
		"127.0.0.1",
		"10.0.0.8",
		"192.168.1.1",
		"100.64.0.5",
		"100.100.100.200",
		"169.254.169.254",
		"::1",
		"64:ff9b::c0a8:0101",
	}
	for _, badIP := range blockedIPs {
		mediaProxyLookupNetIP = func(_ context.Context, _ string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr(badIP)}, nil
		}
		signedURL := srv.RedirectSigner().SignProxyImageURL(msgID, "https://img.brand.test/banner.png")
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18931"+signedURL, nil)
		req.RemoteAddr = "127.0.0.1:52002"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected SSRF block (400) for resolved IP %s, got %d (%s)", badIP, rec.Code, rec.Body.String())
		}
	}
}

func jsonInt64(v int64) string {
	var buf [24]byte
	i := len(buf)
	if v == 0 {
		return "0"
	}
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}
