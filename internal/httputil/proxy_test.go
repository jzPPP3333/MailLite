package httputil

import (
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

func TestNormalizeProxyURL(t *testing.T) {
	uEmpty, err := NormalizeProxyURL("   ")
	if err != nil || uEmpty != nil {
		t.Fatalf("empty proxy expected (nil, nil), got (%v, %v)", uEmpty, err)
	}

	cases := []struct {
		raw        string
		wantScheme string
		wantHost   string
		wantUser   string
		wantPass   string
	}{
		{"127.0.0.1:7890", "http", "127.0.0.1:7890", "", ""},
		{"[::1]:7890", "http", "[::1]:7890", "", ""},
		{"alice:sec@127.0.0.1:7890", "http", "127.0.0.1:7890", "alice", "sec"},
		{"alice:12345:secret@127.0.0.1:7890", "http", "127.0.0.1:7890", "alice", "12345:secret"},
		{"HTTP://proxy.local:8080", "http", "proxy.local:8080", "", ""},
		{"https://proxy.local:8443", "https", "proxy.local:8443", "", ""},
		{"SOCKS5://u:p@127.0.0.1:1080", "socks5", "127.0.0.1:1080", "u", "p"},
		{"socks5h://127.0.0.1:10808", "socks5h", "127.0.0.1:10808", "", ""},
		{"198.51.100.12:1080:resuser:respass", "http", "198.51.100.12:1080", "resuser", "respass"},
		{"http://198.51.100.12:8080:resuser:pa#ss?1/2%3", "http", "198.51.100.12:8080", "resuser", "pa#ss?1/2%3"},
		{"SOCKS5://gate.isp.example:7000:u01:p!ss=word", "socks5", "gate.isp.example:7000", "u01", "p!ss=word"},
	}
	for _, tc := range cases {
		u, err := NormalizeProxyURL(tc.raw)
		if err != nil {
			t.Fatalf("NormalizeProxyURL(%q) unexpected error: %v", tc.raw, err)
		}
		if u == nil || u.Scheme != tc.wantScheme || u.Host != tc.wantHost {
			t.Fatalf("NormalizeProxyURL(%q) = %+v, want scheme=%q host=%q", tc.raw, u, tc.wantScheme, tc.wantHost)
		}
		gotUser := ""
		gotPass := ""
		if u.User != nil {
			gotUser = u.User.Username()
			gotPass, _ = u.User.Password()
		}
		if gotUser != tc.wantUser || gotPass != tc.wantPass {
			t.Fatalf("NormalizeProxyURL(%q) auth=(%q,%q), want (%q,%q)", tc.raw, gotUser, gotPass, tc.wantUser, tc.wantPass)
		}
	}

	invalid := []string{
		"ftp://127.0.0.1:21",
		"ftp:127.0.0.1:21",
		"javascript:alert(1)",
		"socks4://127.0.0.1:1080",
		"file:/etc/passwd",
		"http://",
		"socks5://",
		"://broken",
		"127.0.0.1",
		"http://127.0.0.1",
		"socks5://proxy.local",
		"http://[::1]",
		"http://127.0.0.1:",
		"http://127.0.0.1:0",
		"http://127.0.0.1:65536",
		"1.2.3.4:70000:user:pass",
		"1.2.3.4:0:user:pass",
		"2001:4860::8888",
		"http://127.0.0.1: 7890",
		"127.0.0.1:7890\textra",
	}
	for _, raw := range invalid {
		if u, err := NormalizeProxyURL(raw); err == nil {
			t.Fatalf("NormalizeProxyURL(%q) expected error, got %v", raw, u)
		}
		if s, err := ValidateProxyURL(raw); err == nil {
			t.Fatalf("ValidateProxyURL(%q) expected error, got %q", raw, s)
		}
	}

	if normEmpty, err := ValidateProxyURL(" \t\n "); err != nil || normEmpty != "" {
		t.Fatalf("ValidateProxyURL(whitespace) = (%q, %v), want (\"\", nil)", normEmpty, err)
	}
	if normFour, err := ValidateProxyURL("socks5://1.2.3.4:1080:myuser:my#pass?"); err != nil || normFour != "socks5://myuser:my%23pass%3F@1.2.3.4:1080" {
		t.Fatalf("ValidateProxyURL(four-segment) = (%q, %v), want socks5://myuser:my%%23pass%%3F@1.2.3.4:1080", normFour, err)
	}
}

func TestNewProxyClientDirectHTTPAndSOCKS5(t *testing.T) {
	targetSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("pong"))
	}))
	defer targetSrv.Close()

	// 1. 无代理 + 自定义直连 DialContext
	t.Setenv("HTTP_PROXY", "")
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("ALL_PROXY", "")
	t.Setenv("http_proxy", "")
	t.Setenv("https_proxy", "")
	t.Setenv("all_proxy", "")

	var customDialHits atomic.Int32
	baseDialer := &net.Dialer{Timeout: 5 * time.Second}
	directCli, err := NewProxyClient("", 5*time.Second, func(ctx context.Context, network, addr string) (net.Conn, error) {
		customDialHits.Add(1)
		return baseDialer.DialContext(ctx, network, addr)
	})
	if err != nil {
		t.Fatalf("NewProxyClient direct failed: %v", err)
	}
	resp, err := directCli.Get(targetSrv.URL)
	if err != nil {
		t.Fatalf("direct GET failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if string(body) != "pong" || customDialHits.Load() == 0 {
		t.Fatalf("unexpected direct result body=%q dialHits=%d", string(body), customDialHits.Load())
	}

	// 2. 省略协议头的 HTTP 代理（如 "127.0.0.1:port"）自动补全 http:// 并生效
	var httpProxyHits atomic.Int32
	httpProxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		httpProxyHits.Add(1)
		_, _ = w.Write([]byte("via-http-proxy"))
	}))
	defer httpProxySrv.Close()

	bareHostPort := httpProxySrv.Listener.Addr().String()
	httpProxyCli, err := NewProxyClient(bareHostPort, 5*time.Second, nil)
	if err != nil {
		t.Fatalf("NewProxyClient(%q) failed: %v", bareHostPort, err)
	}
	pResp, err := httpProxyCli.Get("http://example.invalid/check")
	if err != nil {
		t.Fatalf("HTTP proxy GET failed: %v", err)
	}
	pBody, _ := io.ReadAll(pResp.Body)
	_ = pResp.Body.Close()
	if string(pBody) != "via-http-proxy" || httpProxyHits.Load() != 1 {
		t.Fatalf("expected request routed via bare host:port HTTP proxy, got body=%q hits=%d", string(pBody), httpProxyHits.Load())
	}

	// 3. 带账号密码认证的 SOCKS5 代理端到端转发
	socksAddr, closeSocks := startMinimalSOCKS5Server(t, "proxyuser", "proxypass")
	defer closeSocks()

	socksCli, err := NewProxyClient("socks5://proxyuser:proxypass@"+socksAddr, 5*time.Second, nil)
	if err != nil {
		t.Fatalf("NewProxyClient SOCKS5 failed: %v", err)
	}
	sResp, err := socksCli.Get(targetSrv.URL)
	if err != nil {
		t.Fatalf("SOCKS5 GET failed: %v", err)
	}
	sBody, _ := io.ReadAll(sResp.Body)
	_ = sResp.Body.Close()
	if string(sBody) != "pong" {
		t.Fatalf("SOCKS5 body=%q, want pong", string(sBody))
	}
}

// startMinimalSOCKS5Server 启动支持 RFC 1928 + RFC 1929 用户名密码鉴权的本地测试 SOCKS5 服务端
func startMinimalSOCKS5Server(t *testing.T, wantUser, wantPass string) (string, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go handleSOCKS5Conn(conn, wantUser, wantPass)
		}
	}()
	return ln.Addr().String(), func() { _ = ln.Close() }
}

func handleSOCKS5Conn(c net.Conn, wantUser, wantPass string) {
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(5 * time.Second))

	hdr := make([]byte, 2)
	if _, err := io.ReadFull(c, hdr); err != nil || hdr[0] != 0x05 {
		return
	}
	methods := make([]byte, int(hdr[1]))
	if _, err := io.ReadFull(c, methods); err != nil {
		return
	}
	// 要求 0x02 用户名/密码认证
	if _, err := c.Write([]byte{0x05, 0x02}); err != nil {
		return
	}

	authHdr := make([]byte, 2)
	if _, err := io.ReadFull(c, authHdr); err != nil || authHdr[0] != 0x01 {
		return
	}
	uBytes := make([]byte, int(authHdr[1]))
	if _, err := io.ReadFull(c, uBytes); err != nil {
		return
	}
	pLen := make([]byte, 1)
	if _, err := io.ReadFull(c, pLen); err != nil {
		return
	}
	pBytes := make([]byte, int(pLen[0]))
	if _, err := io.ReadFull(c, pBytes); err != nil {
		return
	}
	if string(uBytes) != wantUser || string(pBytes) != wantPass {
		_, _ = c.Write([]byte{0x01, 0x01})
		return
	}
	if _, err := c.Write([]byte{0x01, 0x00}); err != nil {
		return
	}

	reqHdr := make([]byte, 4)
	if _, err := io.ReadFull(c, reqHdr); err != nil || reqHdr[1] != 0x01 {
		return
	}
	var host string
	switch reqHdr[3] {
	case 0x01:
		ip4 := make([]byte, 4)
		if _, err := io.ReadFull(c, ip4); err != nil {
			return
		}
		host = net.IP(ip4).String()
	case 0x03:
		dLen := make([]byte, 1)
		if _, err := io.ReadFull(c, dLen); err != nil {
			return
		}
		dom := make([]byte, int(dLen[0]))
		if _, err := io.ReadFull(c, dom); err != nil {
			return
		}
		host = string(dom)
	case 0x04:
		ip6 := make([]byte, 16)
		if _, err := io.ReadFull(c, ip6); err != nil {
			return
		}
		host = net.IP(ip6).String()
	default:
		return
	}
	portBuf := make([]byte, 2)
	if _, err := io.ReadFull(c, portBuf); err != nil {
		return
	}
	port := int(binary.BigEndian.Uint16(portBuf))

	up, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(port)), 3*time.Second)
	if err != nil {
		_, _ = c.Write([]byte{0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
		return
	}
	defer up.Close()

	if _, err := c.Write([]byte{0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0}); err != nil {
		return
	}
	_ = c.SetDeadline(time.Time{})
	go func() { _, _ = io.Copy(up, c) }()
	_, _ = io.Copy(c, up)
}
