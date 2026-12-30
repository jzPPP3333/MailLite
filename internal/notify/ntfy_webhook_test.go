//go:build !lite

package notify

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"mailbox-hub/internal/store"
)

func TestIsInQuietHours(t *testing.T) {
	at := func(h, m int) time.Time {
		return time.Date(2026, 12, 21, h, m, 0, 0, time.Local)
	}
	cases := []struct {
		name      string
		now       time.Time
		enabled   bool
		start     string
		end       string
		want      bool
	}{
		{"same-day inside", at(13, 0), true, "12:00", "14:00", true},
		{"same-day start inclusive", at(12, 0), true, "12:00", "14:00", true},
		{"same-day end exclusive", at(14, 0), true, "12:00", "14:00", false},
		{"same-day before", at(11, 59), true, "12:00", "14:00", false},
		{"cross-midnight late", at(23, 0), true, "22:30", "07:30", true},
		{"cross-midnight early", at(3, 0), true, "22:30", "07:30", true},
		{"cross-midnight end exclusive", at(7, 30), true, "22:30", "07:30", false},
		{"cross-midnight outside", at(15, 0), true, "22:30", "07:30", false},
		{"disabled", at(23, 0), false, "22:30", "07:30", false},
		{"invalid time", at(23, 0), true, "25:00", "07:30", false},
		{"equal start end", at(23, 0), true, "22:00", "22:00", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsInQuietHours(tc.now, tc.enabled, tc.start, tc.end); got != tc.want {
				t.Fatalf("IsInQuietHours(%v, %v, %q, %q) = %v, want %v", tc.now, tc.enabled, tc.start, tc.end, got, tc.want)
			}
		})
	}
}

func TestNormalizeHHMM(t *testing.T) {
	norm, err := NormalizeHHMM("7:5")
	if err != nil || norm != "07:05" {
		t.Fatalf("NormalizeHHMM(7:5) = %q, %v", norm, err)
	}
	for _, bad := range []string{"", "24:00", "12:60", "12", "ab:cd", "1:2:3"} {
		if _, err := NormalizeHHMM(bad); err == nil {
			t.Fatalf("NormalizeHHMM(%q) expected error", bad)
		}
	}
}

func TestFormatAccountShortTag(t *testing.T) {
	if got := FormatAccountShortTag("shop01@outlook.com", "Shop"); got != "[shop01@outlook.com]" {
		t.Fatalf("short tag = %q", got)
	}
	longLocal := strings.Repeat("a", 30)
	got := FormatAccountShortTag(longLocal+"@outlook.com", "")
	if !strings.HasPrefix(got, "["+strings.Repeat("a", 20)+"…@outlook.com") || !strings.HasSuffix(got, "]") {
		t.Fatalf("long tag = %q", got)
	}
	if got := FormatAccountShortTag("", "Display Name"); got != "[Display Name]" {
		t.Fatalf("display fallback tag = %q", got)
	}
	if got := FormatAccountShortTag("", ""); got != "" {
		t.Fatalf("empty tag = %q", got)
	}
}

type rewriteRoundTripper struct {
	target *url.URL
	base   http.RoundTripper
}

func (rt *rewriteRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	clone := req.Clone(req.Context())
	clone.URL.Scheme = rt.target.Scheme
	clone.URL.Host = rt.target.Host
	clone.Host = rt.target.Host
	return rt.base.RoundTrip(clone)
}

func newRewriteClient(serverURL string) *http.Client {
	u, _ := url.Parse(serverURL)
	return &http.Client{Transport: &rewriteRoundTripper{target: u, base: http.DefaultTransport}}
}

func TestSendNtfyNotificationsHeadersAndOnlyOTP(t *testing.T) {
	var mu sync.Mutex
	type captured struct {
		title string
		prio  string
		auth  string
		body  string
	}
	var got []captured
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		got = append(got, captured{
			title: r.Header.Get("Title"),
			prio:  r.Header.Get("Priority"),
			auth:  r.Header.Get("Authorization"),
			body:  string(body),
		})
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	oldFactory := newNtfyHTTPClient
	newNtfyHTTPClient = func() *http.Client { return newRewriteClient(srv.URL) }
	defer func() { newNtfyHTTPClient = oldFactory }()

	msgs := []store.MessageSummary{
		{
			ID:           10,
			AccountEmail: "shop01@outlook.com",
			FromName:     "Shop",
			FromAddress:  "noreply@shop.example",
			Subject:      "你的登录验证码",
			OTPCode:      "123456",
			Snippet:      "验证码 123456，五分钟内有效",
		},
		{
			ID:           11,
			AccountEmail: "promo@outlook.com",
			FromName:     "Promo",
			FromAddress:  "promo@example.com",
			Subject:      "Weekly newsletter",
			Snippet:      "no otp here",
		},
	}
	cfg := NtfyConfig{Enabled: true, URL: "http://203.0.113.10/mail-lite", Token: "ntfy-secret-token", OnlyOTP: true}
	if err := SendNtfyNotifications(context.Background(), msgs, cfg); err != nil {
		t.Fatalf("SendNtfyNotifications: %v", err)
	}
	mu.Lock()
	if len(got) != 1 {
		mu.Unlock()
		t.Fatalf("expected 1 OTP notification, got %d", len(got))
	}
	first := got[0]
	got = nil
	mu.Unlock()

	if first.auth != "Bearer ntfy-secret-token" {
		t.Fatalf("Authorization = %q", first.auth)
	}
	if !strings.Contains(first.title, "[shop01@outlook.com]") || !strings.Contains(first.title, "123456") {
		t.Fatalf("Title = %q", first.title)
	}
	if first.prio != "high" {
		t.Fatalf("Priority = %q", first.prio)
	}
	if !strings.Contains(first.body, "登录验证码") {
		t.Fatalf("body = %q", first.body)
	}

	cfg.OnlyOTP = false
	if err := SendNtfyNotifications(context.Background(), msgs, cfg); err != nil {
		t.Fatalf("SendNtfyNotifications(all): %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(got) != 2 {
		t.Fatalf("expected 2 notifications, got %d", len(got))
	}
	if !strings.Contains(got[1].title, "[promo@outlook.com]") {
		t.Fatalf("second Title = %q", got[1].title)
	}
}

func TestSendWebhookHMACAndPayload(t *testing.T) {
	var mu sync.Mutex
	var bodies [][]byte
	var sigs, timestamps, events []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, body)
		sigs = append(sigs, r.Header.Get("X-MailLite-Signature-256"))
		timestamps = append(timestamps, r.Header.Get("X-MailLite-Timestamp"))
		events = append(events, r.Header.Get("X-MailLite-Event"))
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	oldFactory := newWebhookHTTPClient
	newWebhookHTTPClient = func() *http.Client { return newRewriteClient(srv.URL) }
	defer func() { newWebhookHTTPClient = oldFactory }()

	msgs := []store.MessageSummary{
		{
			ID:           77,
			AccountEmail: "shop01@outlook.com",
			FromName:     "GitHub",
			FromAddress:  "noreply@github.com",
			Subject:      "Your verification code",
			OTPCode:      "654321",
			VerifyURL:    "https://github.com/verify",
			Snippet:      "Use code 654321",
		},
	}
	secret := "webhook-super-secret"
	cfg := WebhookConfig{Enabled: true, URL: "https://203.0.113.10/hooks/mail", Secret: secret, OnlyOTP: true}
	if err := SendWebhookNotifications(context.Background(), msgs, cfg); err != nil {
		t.Fatalf("SendWebhookNotifications: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(bodies) != 1 {
		t.Fatalf("expected 1 webhook request, got %d", len(bodies))
	}
	var payload map[string]any
	if err := json.Unmarshal(bodies[0], &payload); err != nil {
		t.Fatalf("invalid json payload: %v", err)
	}
	for _, key := range []string{"event", "timestamp", "account_email", "message_id", "from_address", "subject", "otp_code", "verify_url", "snippet"} {
		if _, ok := payload[key]; !ok {
			t.Fatalf("payload missing key %q: %s", key, string(bodies[0]))
		}
	}
	if payload["event"] != "new_message" || payload["account_email"] != "shop01@outlook.com" ||
		payload["otp_code"] != "654321" || payload["from_address"] != "noreply@github.com" {
		t.Fatalf("unexpected payload: %v", payload)
	}
	if _, ok := payload["timestamp"].(float64); !ok {
		t.Fatalf("timestamp not numeric: %v", payload["timestamp"])
	}
	if tag, _ := payload["account_tag"].(string); !strings.Contains(tag, "[shop01@outlook.com]") {
		t.Fatalf("account_tag = %q", tag)
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(bodies[0])
	wantSig := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	if sigs[0] != wantSig {
		t.Fatalf("signature = %q, want %q", sigs[0], wantSig)
	}
	if timestamps[0] == "" || events[0] != "new_message" {
		t.Fatalf("headers missing: ts=%q event=%q", timestamps[0], events[0])
	}
}

func TestNotifyURLBlocksLocalhostLoopbackAndIMDS(t *testing.T) {
	msg := []store.MessageSummary{{ID: 1, AccountEmail: "a@b.com", Subject: "x", OTPCode: "1"}}
	badURLs := []string{
		"http://localhost:8080/topic",
		"http://sub.localhost/topic",
		"http://127.0.0.1/topic",
		"http://127.1.2.3:9000/topic",
		"http://[::1]/topic",
		"http://169.254.169.254/latest/meta-data",
		"http://[fe80::1]/topic",
		"http://100.100.100.200/latest/meta-data",
		"ftp://example.com/topic",
		"https://user:pass@203.0.113.10/topic",
	}
	for _, raw := range badURLs {
		if err := SendNtfyNotifications(context.Background(), msg, NtfyConfig{Enabled: true, URL: raw}); err == nil {
			t.Fatalf("SendNtfyNotifications(%q) expected error", raw)
		}
		if err := SendWebhookNotifications(context.Background(), msg, WebhookConfig{Enabled: true, URL: raw}); err == nil {
			t.Fatalf("SendWebhookNotifications(%q) expected error", raw)
		}
	}

	// 域名解析到回环/云元数据地址时同样必须阻断
	oldLookup := notifyLookupNetIP
	defer func() { notifyLookupNetIP = oldLookup }()
	for _, badIP := range []string{"127.0.0.1", "100.100.100.200", "169.254.169.254"} {
		notifyLookupNetIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr(badIP)}, nil
		}
		if err := SendNtfyNotifications(context.Background(), msg, NtfyConfig{Enabled: true, URL: "http://rebind.example/topic"}); err == nil {
			t.Fatalf("expected DNS rebinding to %s to be blocked", badIP)
		}
	}

	// 局域网自建 NAS 地址应允许通过校验
	if isBlockedNotifyAddr(netip.MustParseAddr("192.168.1.20")) {
		t.Fatalf("private LAN NAS IP should be allowed")
	}
	if !isBlockedNotifyAddr(netip.MustParseAddr("100.100.100.200")) {
		t.Fatalf("IMDS IP must be blocked")
	}
	if !isBlockedNotifyAddr(netip.MustParseAddr("64:ff9b::a9fe:a9fe")) {
		t.Fatalf("NAT64 mapped address must be blocked")
	}
}