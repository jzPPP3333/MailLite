package server

import (
	"bufio"
	"context"
	"encoding/base64"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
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

func TestMediaProxyPlainHTTPViaHTTPProxyAndLiteralHTTPSPort443(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{Host: "127.0.0.1", Port: 18932, DataDir: dir, DisableKey: true}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "m4_proxy.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// 1x1 合法 PNG 字节
	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")

	var (
		proxyMu         sync.Mutex
		httpProxyHits   int32
		lastProxyReqURI string
		lastRawWire     string
		lastConnectAddr string
	)
	proxyLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer proxyLn.Close()

	go func() {
		for {
			conn, aErr := proxyLn.Accept()
			if aErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				var rawHdr strings.Builder
				br := bufio.NewReader(c)
				for {
					line, lErr := br.ReadString('\n')
					if len(line) > 0 {
						rawHdr.WriteString(line)
					}
					if lErr != nil || line == "\r\n" || line == "\n" {
						break
					}
				}
				wireText := rawHdr.String()
				req, rErr := http.ReadRequest(bufio.NewReader(strings.NewReader(wireText)))
				if rErr != nil {
					return
				}
				if req.Method == http.MethodConnect {
					proxyMu.Lock()
					lastConnectAddr = req.Host
					proxyMu.Unlock()
					_, _ = c.Write([]byte("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n"))
					return
				}
				atomic.AddInt32(&httpProxyHits, 1)
				proxyMu.Lock()
				lastProxyReqURI = req.RequestURI
				lastRawWire = wireText
				proxyMu.Unlock()
				_, _ = c.Write([]byte("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n\r\n"))
				_, _ = c.Write(pngBytes)
			}(conn)
		}
	}()

	enabled := true
	proxyAcc, err := st.CreateAccount(store.AccountInput{
		Email:       "shop2@isolated.test",
		Provider:    "custom",
		IMAPHost:    "imap.isolated.test",
		IMAPPort:    993,
		Password:    "secret",
		ProxyMode:   "custom",
		CustomProxy: "http://" + proxyLn.Addr().String(),
		Enabled:     &enabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   proxyAcc.ID,
		UID:         2,
		Subject:     "HTTP Proxy Image",
		FromAddress: "news@brand.test",
		ToAddress:   "shop2@isolated.test",
		ReceivedAt:  time.Now(),
		HTMLBody:    `<img src="http://img.brand.test/banner.png"><img src="https://1.1.1.1/logo.png">`,
	})
	if err != nil {
		t.Fatal(err)
	}

	origLookup := mediaProxyLookupNetIP
	mediaProxyLookupNetIP = func(_ context.Context, _ string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
	}
	defer func() { mediaProxyLookupNetIP = origLookup }()

	srv := New(cfg, st, nil, notify.NewHub())

	// A. 明文 http:// 图片经本机 HTTP 代理应成功代拉取 200 OK，且发往代理的请求目标 IP 已钉死为 93.184.216.34:80、Host 保留 img.brand.test
	signedHTTP := srv.RedirectSigner().SignProxyImageURL(msgID, "http://img.brand.test/banner.png")
	req1 := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18932"+signedHTTP, nil)
	req1.RemoteAddr = "127.0.0.1:52010"
	rec1 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for http:// image via HTTP proxy, got %d body=%s", rec1.Code, rec1.Body.String())
	}
	if atomic.LoadInt32(&httpProxyHits) != 1 {
		t.Fatalf("expected HTTP proxy to be hit once, got %d", atomic.LoadInt32(&httpProxyHits))
	}
	proxyMu.Lock()
	gotURI, gotWire := lastProxyReqURI, lastRawWire
	proxyMu.Unlock()
	if gotURI != "http://93.184.216.34:80/banner.png" || !strings.Contains(gotWire, "Host: img.brand.test\r\n") {
		t.Fatalf("expected pinned public IP in proxy request URI and original Host header on wire, got uri=%q wire=%q", gotURI, gotWire)
	}

	// B. 字面量公网 IP 的 https://1.1.1.1/logo.png 经代理发起 CONNECT 时端口必须为 1.1.1.1:443 而非 :80
	signedLiteralHTTPS := srv.RedirectSigner().SignProxyImageURL(msgID, "https://1.1.1.1/logo.png")
	req2 := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18932"+signedLiteralHTTPS, nil)
	req2.RemoteAddr = "127.0.0.1:52011"
	rec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec2, req2)
	proxyMu.Lock()
	gotConnect := lastConnectAddr
	proxyMu.Unlock()
	if gotConnect != "1.1.1.1:443" {
		t.Fatalf("literal public IP https target must CONNECT to 1.1.1.1:443, got %q", gotConnect)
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
