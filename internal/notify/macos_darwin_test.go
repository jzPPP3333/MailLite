//go:build darwin

package notify

import (
	"strings"
	"testing"

	"mailbox-hub/internal/store"
)

func TestBuildDesktopNotificationItemsAndScript(t *testing.T) {
	items, otp := buildDesktopNotificationItems([]store.MessageSummary{
		{
			ID:           101,
			AccountEmail: "dev@example.com",
			FromName:     "GitHub",
			Subject:      "Sign in verification",
			OTPCode:      "334455",
		},
		{
			ID:           102,
			AccountEmail: "dev@example.com",
			FromAddress:  "alerts@cloudflare.com",
			Snippet:      "Deployment succeeded",
		},
	})
	if otp != "334455" {
		t.Fatalf("expected latest otp 334455, got %q", otp)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(items))
	}
	if items[0].MessageID != 101 || !strings.Contains(items[0].Title, "334455") {
		t.Fatalf("unexpected first item: %+v", items[0])
	}
	if items[1].MessageID != 102 || items[1].Body != "Deployment succeeded" {
		t.Fatalf("unexpected second item: %+v", items[1])
	}

	// 验证超过 3 封自动合并时，定位目标绑定到最新一封带验证码的邮件 ID
	merged, mergedOTP := buildDesktopNotificationItems([]store.MessageSummary{
		{ID: 201, AccountEmail: "dev@example.com", Subject: "Old OTP", OTPCode: "111111"},
		{ID: 202, AccountEmail: "dev@example.com", Subject: "Notice A"},
		{ID: 203, AccountEmail: "dev@example.com", Subject: "Latest OTP", OTPCode: "889900"},
		{ID: 204, AccountEmail: "dev@example.com", Subject: "Notice B"},
	})
	if mergedOTP != "889900" || len(merged) != 1 || merged[0].MessageID != 203 {
		t.Fatalf("expected merged item targeting msg 203 with otp 889900, got otp=%q items=%+v", mergedOTP, merged)
	}

	script := buildMacNotifierAppleScript("/Users/test/Library/Application Support/MailLite/notifiers/last_target_18892.url", "http://127.0.0.1:18892/")
	if strings.Contains(script, "\nproperty ") {
		t.Fatalf("applescript should not declare top-level persistent properties that mutate main.scpt signature")
	}
	if !strings.Contains(script, "didActivateNotification:") || !strings.Contains(script, "openURL:") {
		t.Fatalf("applescript missing notification click activation or openURL handler")
	}
}
