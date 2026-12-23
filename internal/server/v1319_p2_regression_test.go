package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRequestAcceptsGzipQWeights(t *testing.T) {
	cases := []struct {
		header string
		want   bool
	}{
		{"gzip", true},
		{"gzip, deflate, br", true},
		{"gzip;q=0.8", true},
		{"gzip;q=0", false},
		{"gzip;q=0.000", false},
		{"gzip; q=0.0", false},
		{"br, gzip;q=0.5", true},
		{"*;q=0", false},
		{"*", true},
		{"", false},
		{"identity", false},
		{"gzip;q=2", true},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		if tc.header != "" {
			req.Header.Set("Accept-Encoding", tc.header)
		}
		if got := requestAcceptsGzip(req); got != tc.want {
			t.Fatalf("requestAcceptsGzip(%q) = %v, want %v", tc.header, got, tc.want)
		}
	}
	// 多个 Accept-Encoding 头时任一接受即接受
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Add("Accept-Encoding", "gzip;q=0")
	req.Header.Add("Accept-Encoding", "br, gzip;q=0.4")
	if !requestAcceptsGzip(req) {
		t.Fatalf("多 Accept-Encoding 头时 gzip;q=0.4 应被接受")
	}
}

func TestEphemeralPreviewRejectsOver50Lines(t *testing.T) {
	_, ts, _ := setupOAuthServerTest(t)
	lines := make([]string, 0, 51)
	for i := 0; i < 51; i++ {
		lines = append(lines, "user"+strings.Repeat("x", i%3)+"@example.com----pass123456")
	}
	body, _ := json.Marshal(map[string]any{"lines": strings.Join(lines, "\n")})
	resp, err := http.Post(ts.URL+"/api/ephemeral/preview", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("POST ephemeral preview: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("超过 50 行应返回 400，实际 %d: %s", resp.StatusCode, string(raw))
	}
	if !strings.Contains(string(raw), "50 行") {
		t.Fatalf("错误提示应说明 50 行上限，实际: %s", string(raw))
	}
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
