//go:build !lite

package server

import (
	"bufio"
	"context"
	"encoding/base64"
	stdhtml "html"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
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

func TestProxyImageStripsTrackingParamsEndToEnd(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{Host: "127.0.0.1", Port: 18933, DataDir: dir, DisableKey: true}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "m4_strip.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")

	var (
		proxyMu  sync.Mutex
		seenURIs []string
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
				req, rErr := http.ReadRequest(bufio.NewReader(strings.NewReader(rawHdr.String())))
				if rErr != nil {
					return
				}
				if req.Method == http.MethodConnect {
					_, _ = c.Write([]byte("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"))
					return
				}
				proxyMu.Lock()
				seenURIs = append(seenURIs, req.RequestURI)
				proxyMu.Unlock()
				if req.URL != nil && req.URL.Path == "/redirect.png" {
					_, _ = c.Write([]byte("HTTP/1.1 302 Found\r\nLocation: http://img.brand.test/banner.png?utm_source=hop&keep=3&fbclid=hop\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"))
					return
				}
				header := "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: " + strconv.Itoa(len(pngBytes)) + "\r\nConnection: close\r\n\r\n"
				_, _ = c.Write([]byte(header))
				_, _ = c.Write(pngBytes)
			}(conn)
		}
	}()

	enabled := true
	acc, err := st.CreateAccount(store.AccountInput{
		Email:       "shop3@isolated.test",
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
	const (
		rawTracked   = "http://img.brand.test/banner.png?utm_source=mail&keep=1&fbclid=abc"
		rawRedirect  = "http://img.brand.test/redirect.png?utm_source=start&keep=0"
		cleanedTrack = "http://img.brand.test/banner.png?keep=1"
	)
	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         3,
		Subject:     "Tracking Strip",
		FromAddress: "news@brand.test",
		ToAddress:   "shop3@isolated.test",
		ReceivedAt:  time.Now(),
		HTMLBody:    `<img src="` + rawTracked + `" width="400" height="120"><img src="` + rawRedirect + `" width="400" height="120">`,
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
	takeSeen := func() []string {
		proxyMu.Lock()
		defer proxyMu.Unlock()
		out := append([]string(nil), seenURIs...)
		seenURIs = nil
		return out
	}
	doProxyGet := func(path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18933"+path, nil)
		req.RemoteAddr = "127.0.0.1:52020"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		return rec
	}

	// 1. 后端 HTML 改写生成的签名代理 URL 中，u 载荷必须已剥离追踪参数且保留业务参数顺序
	reqHTML := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18933/api/messages/"+jsonInt64(msgID)+"/html?remote_img=proxy", nil)
	reqHTML.RemoteAddr = "127.0.0.1:52019"
	recHTML := httptest.NewRecorder()
	srv.Handler().ServeHTTP(recHTML, reqHTML)
	if recHTML.Code != http.StatusOK {
		t.Fatalf("GET proxy html status=%d body=%s", recHTML.Code, recHTML.Body.String())
	}
	reSrc := regexp.MustCompile(`src="([^"]*proxy-image[^"]*)"`)
	matches := reSrc.FindAllStringSubmatch(recHTML.Body.String(), -1)
	if len(matches) != 2 {
		t.Fatalf("expected 2 signed proxy image URLs, got %d: %s", len(matches), recHTML.Body.String())
	}
	decodeSignedTarget := func(rawSrc string) string {
		t.Helper()
		u, pErr := url.Parse(stdhtml.UnescapeString(rawSrc))
		if pErr != nil {
			t.Fatalf("parse signed proxy url failed: %v", pErr)
		}
		raw, dErr := base64.RawURLEncoding.DecodeString(u.Query().Get("u"))
		if dErr != nil {
			t.Fatalf("decode signed target failed: %v", dErr)
		}
		return string(raw)
	}
	if got := decodeSignedTarget(matches[0][1]); got != cleanedTrack {
		t.Fatalf("signed banner target should be stripped, got %q want %q", got, cleanedTrack)
	}
	if got := decodeSignedTarget(matches[1][1]); got != "http://img.brand.test/redirect.png?keep=0" {
		t.Fatalf("signed redirect target should be stripped, got %q", got)
	}

	// 2. 拉取签名横幅图：上游代理看到的请求不得携带 utm_source/fbclid
	recBanner := doProxyGet(stdhtml.UnescapeString(matches[0][1]))
	if recBanner.Code != http.StatusOK {
		t.Fatalf("fetch signed banner status=%d body=%s", recBanner.Code, recBanner.Body.String())
	}
	if got := takeSeen(); len(got) != 1 || got[0] != "http://93.184.216.34:80/banner.png?keep=1" {
		t.Fatalf("upstream banner request should strip tracking params, saw %v", got)
	}

	// 3. 302 重定向跳转同样剥离追踪参数
	recRedirect := doProxyGet(stdhtml.UnescapeString(matches[1][1]))
	if recRedirect.Code != http.StatusOK {
		t.Fatalf("fetch signed redirect status=%d body=%s", recRedirect.Code, recRedirect.Body.String())
	}
	wantRedirectSeen := []string{
		"http://93.184.216.34:80/redirect.png?keep=0",
		"http://93.184.216.34:80/banner.png?keep=3",
	}
	if got := takeSeen(); len(got) != 2 || got[0] != wantRedirectSeen[0] || got[1] != wantRedirectSeen[1] {
		t.Fatalf("redirect hop should also strip tracking params, saw %v want %v", got, wantRedirectSeen)
	}

	// 4. 兼容旧版已签发但载荷仍含追踪参数的代理 URL：验签通过后拉取前剥离
	legacyRaw := "http://img.brand.test/banner.png?utm_source=legacy&keep=2&fbclid=old"
	encodedLegacy := base64.RawURLEncoding.EncodeToString([]byte(legacyRaw))
	expLegacy := strconv.FormatInt(time.Now().Add(5*time.Minute).Unix(), 10)
	sigLegacy := srv.RedirectSigner().computeProxyImageMAC(msgID, encodedLegacy, expLegacy)
	legacyPath := "/api/messages/" + jsonInt64(msgID) + "/proxy-image?u=" + encodedLegacy + "&exp=" + expLegacy + "&sig=" + sigLegacy
	recLegacy := doProxyGet(legacyPath)
	if recLegacy.Code != http.StatusOK {
		t.Fatalf("legacy signed proxy status=%d body=%s", recLegacy.Code, recLegacy.Body.String())
	}
	if got := takeSeen(); len(got) != 1 || got[0] != "http://93.184.216.34:80/banner.png?keep=2" {
		t.Fatalf("legacy signed URL should strip tracking params before fetch, saw %v", got)
	}

	// 5. 同源无签名 ?url= 路径：原文含追踪参数与前端已剥离后的 URL 均应通过正文归属校验，上游请求同样剥离
	for _, target := range []string{rawTracked, cleanedTrack} {
		unsignedPath := "/api/messages/" + jsonInt64(msgID) + "/proxy-image?url=" + url.QueryEscape(target)
		recUnsigned := doProxyGet(unsignedPath)
		if recUnsigned.Code != http.StatusOK {
			t.Fatalf("unsigned proxy for %q status=%d body=%s", target, recUnsigned.Code, recUnsigned.Body.String())
		}
		if got := takeSeen(); len(got) != 1 || got[0] != "http://93.184.216.34:80/banner.png?keep=1" {
			t.Fatalf("unsigned proxy for %q should strip tracking params before fetch, saw %v", target, got)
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

func TestMediaContainsImageURLStyleAndUnclosedCSS(t *testing.T) {
	html := `<html><head><style>body { background-image: url("https://tracker.example/pixel.png"); }</style></head><body>x</body></html>`
	if !messageContainsImageURL(html, "https://tracker.example/pixel.png") {
		t.Fatalf("<style> 中的 url() 应被识别为图片引用")
	}
	if got := extractCSSURLsForMatch(`a { background: url(https://x.example/a.png); b { c: url(`); len(got) != 1 || got[0] != "https://x.example/a.png" {
		t.Fatalf("未闭合 url( 不应把残余样式当成 URL，got=%v", got)
	}
	if got := messageContainsImageURL(`<style>body{background:url(https://x.example/a.png)}</style>`, "https://evil.example/other.png"); got {
		t.Fatalf("不应误匹配其他 URL")
	}
}

func TestUnsignedProxyImageAuthorizationRule(t *testing.T) {
	srv, st := newBackupTestServer(t, false)
	srv.cfg.RequireAuth = false
	cfg, err := st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	cfg.AllowLAN = true
	cfg.AccessPIN = ""
	cfg.TOTPEnabled = false
	cfg.TOTPSecret = ""
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatal(err)
	}
	mk := func(remote string, headers map[string]string) *http.Request {
		r := httptest.NewRequest(http.MethodGet, "/api/media/proxy-image?url=https://x.example/a.png", nil)
		r.RemoteAddr = remote
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		return r
	}
	if !srv.isUnsignedProxyImageAuthorized(mk("192.168.1.20:5555", nil)) {
		t.Fatalf("LAN 免密模式应放行无签名图片代理")
	}
	if srv.isUnsignedProxyImageAuthorized(mk("192.168.1.20:5555", map[string]string{"X-Forwarded-For": "1.2.3.4"})) {
		t.Fatalf("带反向代理头的请求不应按 LAN 免密放行")
	}
	if !srv.isUnsignedProxyImageAuthorized(mk("127.0.0.1:5555", nil)) {
		t.Fatalf("回环地址始终应放行")
	}
	cfg.AccessPIN = "1234"
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatal(err)
	}
	if srv.isUnsignedProxyImageAuthorized(mk("192.168.1.20:5555", nil)) {
		t.Fatalf("设置访问 PIN 后 LAN 免密应关闭")
	}
}
