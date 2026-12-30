//go:build !lite

package notify

import (
	"context"
	"mime"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"mailbox-hub/internal/store"
)

func TestSendNtfyTitleHeaderSanitizesControlsAndEncodesUTF8(t *testing.T) {
	var mu sync.Mutex
	var titles []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		titles = append(titles, r.Header.Get("Title"))
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	oldFactory := newNtfyHTTPClient
	newNtfyHTTPClient = func() *http.Client { return newRewriteClient(srv.URL) }
	defer func() { newNtfyHTTPClient = oldFactory }()

	msgs := []store.MessageSummary{{
		ID:           21,
		AccountEmail: "victim@example.com",
		FromName:     "银行\r\nBcc:evil@example.com",
		FromAddress:  "noreply@bank.example",
		Subject:      "尾号8888 验证码\r\n123456",
		OTPCode:      "123456",
		Snippet:      "验证码 123456",
	}}
	cfg := NtfyConfig{Enabled: true, URL: "http://203.0.113.10/mail-lite", OnlyOTP: true}
	if err := SendNtfyNotifications(context.Background(), msgs, cfg); err != nil {
		t.Fatalf("SendNtfyNotifications: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(titles) != 1 {
		t.Fatalf("expected 1 notification, got %d", len(titles))
	}
	raw := titles[0]
	if strings.ContainsAny(raw, "\r\n") {
		t.Fatalf("Title 头不得包含 CR/LF 控制字符: %q", raw)
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] >= 0x80 {
			t.Fatalf("Title 头必须为纯 ASCII（非 ASCII 应走 RFC 2047）: %q", raw)
		}
	}
	decoded, err := new(mime.WordDecoder).DecodeHeader(raw)
	if err != nil {
		t.Fatalf("Title RFC 2047 解码失败: %v (%q)", err, raw)
	}
	if !strings.Contains(decoded, "验证码") || !strings.Contains(decoded, "123456") {
		t.Fatalf("解码后的中文标题缺失内容: %q", decoded)
	}
	if strings.Contains(decoded, "\r") || strings.Contains(decoded, "\n") {
		t.Fatalf("解码后仍含控制字符: %q", decoded)
	}
}

func TestNtfyTargetValidationAcceptsIPv6AndRejectsMalformedBrackets(t *testing.T) {
	// 修复前 SOCKS5 校验把裸 IPv6 直接拼 "https://" + host，缺少方括号导致合法 IPv6 推送 100% 报地址无效
	validIPv6 := "https://" + net.JoinHostPort("2606:4700:4700::1111", "443")
	if _, err := validateNotifyTargetURL(context.Background(), validIPv6); err != nil {
		t.Fatalf("合法公网 IPv6 目标应通过校验: %v", err)
	}
	// 旧拼接方式（无方括号）应判为无效地址
	if _, err := validateNotifyTargetURL(context.Background(), "https://2606:4700:4700::1111"); err == nil {
		t.Fatal("缺少方括号的 IPv6 URL 应被校验拒绝")
	}
}
