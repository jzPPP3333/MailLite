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
		{"traditional chinese otp subject", "您的一次性驗證碼", "", "", true},
		{"japanese otp subject", "認証コードのお知らせ", "", "", true},
		{"korean otp subject", "로그인 인증번호 안내", "", "", true},
		{"github launch code subject", "Your GitHub launch code", "", "", true},
		{"chinese 2fa setup code subject", "2FA 设置代码", "", "", true},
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

	// 模拟翻译服务返回译文并在占位符中插入额外空格或小写转换
	simulatedTranslated := strings.ReplaceAll(masked, "[[MHS_0]]", "[[ mhs_0 ]]")
	simulatedTranslated = strings.ReplaceAll(simulatedTranslated, "Hello!", "你好！")

	restored := r.restore(simulatedTranslated)
	for _, secret := range []string{otp, verifyURL, apiKey, backupCode, "G-654321"} {
		if !strings.Contains(restored, secret) {
			t.Fatalf("expected secret %q to be restored locally, got: %s", secret, restored)
		}
	}
	if strings.Contains(strings.ToUpper(restored), "MHS_") {
		t.Fatalf("expected no residual MHS placeholder after restore, got: %s", restored)
	}
}

func TestDetectTargetLanguageAndStaleCache(t *testing.T) {
	cases := []struct {
		name     string
		subj     string
		text     string
		html     string
		wantLang string
		wantNeed bool
	}{
		{
			name:     "pure Chinese mail -> en",
			subj:     "您的家人群组已更改",
			text:     "您的家庭共享成员列表已更新。",
			wantLang: "en",
			wantNeed: false,
		},
		{
			name:     "Chinese mail with English brand & long URL -> en",
			subj:     "别忘了分享您的 Spaceship 使用体验",
			text:     "简单几句 Spaceship 使用分享，就能让其他用户安心做选择 https://www.trustpilot.com/evaluate/spaceship.com?utm_source=email_campaign_long_param",
			wantLang: "en",
			wantNeed: false,
		},
		{
			name:     "Chinese mail with English username prefix -> en",
			subj:     "kkmap已不再是您的家人群组成员",
			text:     "",
			wantLang: "en",
			wantNeed: false,
		},
		{
			name:     "English mail with Chinese recipient nickname -> zh-CN",
			subj:     "太阳, it’s been a while. Check out what’s new with Gemini",
			text:     "Let’s get back together. Since you’ve been gone, we’ve launched Gemini Live.",
			wantLang: "zh-CN",
			wantNeed: true,
		},
		{
			name:     "English mail with single-char Chinese greeting -> zh-CN",
			subj:     "Introducing the Privatemode Management API",
			text:     "Hi 伞, The Privatemode Management API is now available for Enterprise tier customers.",
			wantLang: "zh-CN",
			wantNeed: true,
		},
		{
			name:     "Japanese mail with Kanji and Kana -> zh-CN",
			subj:     "ご注文の確認",
			text:     "Amazon.co.jp をご利用いただきありがとうございます。商品の発送が完了しました。",
			wantLang: "zh-CN",
			wantNeed: true,
		},
	}

	for _, tc := range cases {
		gotLang := DetectTargetLanguage(tc.subj, tc.text, tc.html)
		if gotLang != tc.wantLang {
			t.Errorf("%s: DetectTargetLanguage = %q, want %q", tc.name, gotLang, tc.wantLang)
		}
		gotNeed := NeedsTranslation(tc.subj, tc.text, tc.html)
		if gotNeed != tc.wantNeed {
			t.Errorf("%s: NeedsTranslation = %v, want %v", tc.name, gotNeed, tc.wantNeed)
		}
	}

	// 验证旧版固定 tl=zh-CN 留下的“中译中”脏缓存能被精准识别自愈
	if !IsStaleSameLanguageCache("您的家人群组已更改", "设置已更新", "", "您的家人群组已更改", "设置已更新", "") {
		t.Fatalf("expected legacy Chinese->Chinese cache to be detected as stale")
	}
	if IsStaleSameLanguageCache("您的家人群组已更改", "设置已更新", "", "Your family group has changed", "Settings updated", "") {
		t.Fatalf("expected valid Chinese->English cache not to be marked stale")
	}
	if IsStaleSameLanguageCache("Welcome aboard", "Hello world", "", "欢迎加入", "你好世界", "") {
		t.Fatalf("expected valid English->Chinese cache not to be marked stale")
	}
}
