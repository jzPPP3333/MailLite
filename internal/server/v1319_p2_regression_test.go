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
