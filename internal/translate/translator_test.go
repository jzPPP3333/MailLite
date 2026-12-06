//go:build !lite

package translate

import (
	"strings"
	"testing"
)

func TestIsSensitiveAuthMail(t *testing.T) {
	cases := []struct {
		name      string
		subject   string
		otp       string
		verifyURL string
		want      bool
	}{
		{"explicit otp", "Welcome aboard", "839201", "", true},
		{"explicit verify url", "Hello", "", "https://example.com/verify?token=abc", true},
		{"english reset password", "Instructions to reset password for your account", "", "", true},
		{"chinese verification subject", "您的登录安全码提醒", "", "", true},
		{"normal newsletter", "Weekly Go Weekly Issue #512", "", "", false},
	}

	for _, tc := range cases {
		got := IsSensitiveAuthMail(tc.subject, tc.otp, tc.verifyURL)
		if got != tc.want {
			t.Errorf("%s: IsSensitiveAuthMail(%q, %q, %q) = %v, want %v",
				tc.name, tc.subject, tc.otp, tc.verifyURL, got, tc.want)
		}
	}
}

func TestSecretRedactorMaskAndRestore(t *testing.T) {
	otp := "2048" // 边界情况：以 20 开头的 4 位显式验证码也必须被强制遮罩
	verifyURL := "https://auth.example.com/confirm?token=sec_987654321&uid=42"
	apiKey := "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234"
	backupCode := "9F4A-7C2B"

	r := newSecretRedactor(otp, verifyURL)
	raw := "Hello! In 2026, your login code is 2048 (or G-654321), backup code 9F4A-7C2B, key " + apiKey + ", click " + verifyURL + " to continue."

	masked := r.mask(raw)

	for _, secret := range []string{otp, verifyURL, apiKey, backupCode, "G-654321"} {
		if strings.Contains(masked, secret) {
			t.Fatalf("expected secret %q to be masked out of outbound payload, got: %s", secret, masked)
		}
	}
	if !strings.Contains(masked, "2026") {
		t.Fatalf("expected ordinary calendar year 2026 to remain readable, got: %s", masked)
	}

	// 模拟翻译服务返回中文并在占位符中插入额外空格
	simulatedTranslated := strings.ReplaceAll(masked, "[[MHS_0]]", "[[ MHS_0 ]]")
	simulatedTranslated = strings.ReplaceAll(simulatedTranslated, "Hello!", "你好！")

	restored := r.restore(simulatedTranslated)
	for _, secret := range []string{otp, verifyURL, apiKey, backupCode, "G-654321"} {
		if !strings.Contains(restored, secret) {
			t.Fatalf("expected secret %q to be restored locally, got: %s", secret, restored)
		}
	}
	if strings.Contains(restored, "MHS_") {
		t.Fatalf("expected no residual MHS placeholder after restore, got: %s", restored)
	}
}
