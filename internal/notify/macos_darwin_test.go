//go:build darwin

package notify

import (
	"os"
	"os/exec"
	"path/filepath"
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
	for _, token := range []string{
		`use framework "UserNotifications"`,
		`UNUserNotificationCenter's currentNotificationCenter()`,
		`UNMutableNotificationContent`,
		`ML_RESULT_PATH`,
		`"DENIED"`,
		`openURL:`,
	} {
		if !strings.Contains(script, token) {
			t.Fatalf("applescript missing expected token %q", token)
		}
	}

	// 验证 LaunchServices (/usr/bin/open) 参数构造与换行清洗
	openArgs := buildMacNotifierOpenArgs(
		"/Users/test/Library/Application Support/MailLite/notifiers/MailLite-18892.app",
		"maillite-101-999",
		desktopNotificationItem{
			Title:     "验证码 884820\nMailLite",
			Subtitle:  "收件号: dev@example.com",
			Body:      "测试正文\r\n第二行",
			MessageID: 101,
		},
		"1",
		"http://127.0.0.1:18892/api/notify/open?msg=101&token=abc",
		"/Users/test/Library/Application Support/MailLite/notifiers/notify-result-18892.txt",
	)
	joinedArgs := strings.Join(openArgs, "|")
	for _, want := range []string{
		"-n|-g|-j|-W|-a|/Users/test/Library/Application Support/MailLite/notifiers/MailLite-18892.app",
		"--env|ML_MODE=post",
		"--env|ML_TITLE=验证码 884820 MailLite",
		"--env|ML_BODY=测试正文  第二行",
		"--env|ML_TARGET_URL=http://127.0.0.1:18892/api/notify/open?msg=101&token=abc",
		"--env|ML_RESULT_PATH=/Users/test/Library/Application Support/MailLite/notifiers/notify-result-18892.txt",
	} {
		if !strings.Contains(joinedArgs, want) {
			t.Fatalf("openArgs missing %q, got=%s", want, joinedArgs)
		}
	}

	// 实机调用 /usr/bin/osacompile 验证生成的 AppleScript 100% 无保留字冲突且可正常编译出 .app Bundle
	if _, err := os.Stat("/usr/bin/osacompile"); err == nil {
		tmpDir := t.TempDir()
		srcFile := filepath.Join(tmpDir, "notifier.applescript")
		outApp := filepath.Join(tmpDir, "MailLiteTest.app")
		if err := os.WriteFile(srcFile, []byte(script), 0o600); err != nil {
			t.Fatalf("write temp applescript: %v", err)
		}
		if out, err := exec.Command("/usr/bin/osacompile", "-o", outApp, srcFile).CombinedOutput(); err != nil {
			t.Fatalf("osacompile failed: %v, output=%s", err, string(out))
		}
		if _, err := os.Stat(filepath.Join(outApp, "Contents", "MacOS", "applet")); err != nil {
			t.Fatalf("compiled applet binary missing: %v", err)
		}
	}
}
