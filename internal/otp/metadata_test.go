package otp

import (
	"testing"
	"unicode/utf8"
)

func TestExtractMetadataAndDiagnose(t *testing.T) {
	cases := []struct {
		name     string
		subj     string
		text     string
		html     string
		from     string
		wantCode string
		wantTTL  int
		wantDom  string
		wantPlat string
		wantTier string
	}{
		{
			name:     "GitHub explicit 15 minutes",
			subj:     "[GitHub] Please verify your device",
			text:     "Verification code: 849201\nThis code is valid for 15 minutes.",
			from:     "GitHub <noreply@mail.github.com>",
			wantCode: "849201",
			wantTTL:  900,
			wantDom:  "github.com",
			wantPlat: "GitHub",
			wantTier: "body_explicit_tier1",
		},
		{
			name:     "Chinese 5 minutes TTL and Aliyun domain",
			subj:     "阿里云安全验证",
			text:     "您的验证码为：639205，请在 5 分钟内输入，切勿泄露给他人。",
			from:     "system@notice.aliyun.com",
			wantCode: "639205",
			wantTTL:  300,
			wantDom:  "aliyun.com",
			wantPlat: "阿里云",
			wantTier: "body_explicit_tier1",
		},
		{
			name:     "OpenAI expires in 10 mins",
			subj:     "Your OpenAI verification code",
			text:     "Enter verification code: 410982. Code expires in 10 mins.",
			from:     "noreply@tm.openai.com",
			wantCode: "410982",
			wantTTL:  600,
			wantDom:  "openai.com",
			wantPlat: "OpenAI",
			wantTier: "body_explicit_tier1",
		},
		{
			name:     "Magic link only without numeric OTP",
			subj:     "Sign in to Anthropic",
			html:     `<p>Click below to log in (expires in 20 minutes):</p><a href="https://console.anthropic.com/magic?token=abc123xyz987">Sign in to Console</a>`,
			from:     "Anthropic <login@mail.anthropic.com>",
			wantCode: "",
			wantTTL:  1200,
			wantDom:  "anthropic.com",
			wantPlat: "Anthropic",
			wantTier: "magic_link_only",
		},
		{
			name:     "Microsoft Traditional Chinese OTP without privacy link false positive",
			subj:     "您的一次性驗證碼",
			text:     "您的一次性驗證碼為:555318\n有效時間為 15 分鐘。\n隱私權聲明: https://go.microsoft.com/fwlink/?LinkId=521839",
			from:     "Microsoft 帳戶小組 <account-security-noreply@accountprotection.microsoft.com>",
			wantCode: "555318",
			wantTTL:  900,
			wantDom:  "microsoft.com",
			wantPlat: "Microsoft",
			wantTier: "body_explicit_tier1",
		},
		{
			name:     "GitHub launch code forwarded via iCloud Hide My Email unwraps real platform",
			subj:     "🚀 Your GitHub launch code",
			text:     "Here's your GitHub launch code!\nContinue signing up for GitHub by entering the code below:\n\n17653194\n\nNot able to enter the code? Paste the following link into your browser:\nhttps://github.com/account_verifications/confirm/ac70a17c-b34e-4bdf-9479-3abe1ed584c1/17653194",
			from:     "GitHub <noreply_at_github_com_a1b2c3d4_5678@icloud.com>",
			wantCode: "17653194",
			wantTTL:  0,
			wantDom:  "github.com",
			wantPlat: "GitHub",
			wantTier: "body_explicit_tier1",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			meta := ExtractMetadata(tc.subj, tc.text, tc.html, tc.from, "dev@example.com")
			if meta.OTPCode != tc.wantCode {
				t.Fatalf("OTPCode = %q, want %q", meta.OTPCode, tc.wantCode)
			}
			if meta.TTLSeconds != tc.wantTTL {
				t.Fatalf("TTLSeconds = %d, want %d", meta.TTLSeconds, tc.wantTTL)
			}
			if meta.FromDomain != tc.wantDom {
				t.Fatalf("FromDomain = %q, want %q", meta.FromDomain, tc.wantDom)
			}
			if meta.Platform != tc.wantPlat {
				t.Fatalf("Platform = %q, want %q", meta.Platform, tc.wantPlat)
			}

			diag := Diagnose(tc.subj, tc.text, tc.html, tc.from, "dev@example.com")
			if diag.MatchedTier != tc.wantTier {
				t.Fatalf("MatchedTier = %q, want %q", diag.MatchedTier, tc.wantTier)
			}
			if tc.name == "Magic link only without numeric OTP" && diag.VerifyURL == "" {
				t.Fatalf("expected non-empty VerifyURL in magic link case")
			}
		})
	}
}

func TestExtractTTLJapaneseAndChineseTimestampNoFalsePositive(t *testing.T) {
	noFalsePositiveCases := []struct {
		name     string
		text     string
		wantCode string
	}{
		{
			name:     "Chinese timestamp 14时01分 must not match 60s",
			text:     "您于 2026年12月08日 14时01分 尝试登录，验证码：839201",
			wantCode: "839201",
		},
		{
			name:     "Chinese timestamp 19点58分 must not match 3480s",
			text:     "操作时间 19点58分，验证码 445566",
			wantCode: "445566",
		},
		{
			name:     "Chinese resend cooldown 60秒后可重新发送 must not match 60s",
			text:     "验证码 123456（60秒后可重新发送）",
			wantCode: "123456",
		},
	}
	for _, tc := range noFalsePositiveCases {
		t.Run(tc.name, func(t *testing.T) {
			meta := ExtractMetadata("登录安全提醒", tc.text, "", "noreply@service.example.com", "user@example.com")
			if meta.OTPCode != tc.wantCode {
				t.Fatalf("OTPCode = %q, want %q", meta.OTPCode, tc.wantCode)
			}
			if meta.TTLSeconds != 0 {
				t.Fatalf("TTLSeconds = %d, want 0 (false positive on %q)", meta.TTLSeconds, tc.text)
			}
		})
	}

	japaneseCases := []struct {
		name    string
		text    string
		wantTTL int
	}{
		{
			name:    "Japanese 10分間有効",
			text:    "認証コードは 778899 です（10分間有効）。",
			wantTTL: 600,
		},
		{
			name:    "Japanese 有効期限は15分",
			text:    "確認コード: 556677。有効期限は15分です。",
			wantTTL: 900,
		},
		{
			name:    "Japanese 15分以内",
			text:    "認証コード: 334455。15分以内に入力してください。",
			wantTTL: 900,
		},
	}
	for _, tc := range japaneseCases {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractTTLSeconds("認証コード", tc.text, "")
			if got != tc.wantTTL {
				t.Fatalf("ExtractTTLSeconds(%q) = %d, want %d", tc.text, got, tc.wantTTL)
			}
		})
	}
}

func TestExtractTTLMultilingual(t *testing.T) {
	cases := []struct {
		name    string
		text    string
		wantTTL int
	}{
		{name: "Korean 10분 이내", text: "요청하신 인증번호: 482910 입니다. 10분 이내에 입력해 주세요.", wantTTL: 600},
		{name: "Korean 유효시간 5분", text: "인증번호 482910 유효시간 5분", wantTTL: 300},
		{name: "Korean 5분 동안 유효", text: "인증번호 482910은 5분 동안 유효합니다.", wantTTL: 300},
		{name: "French valable 15 minutes", text: "Votre code est 482910. Valable 15 minutes.", wantTTL: 900},
		{name: "French expire dans 10 minutes", text: "Le code 482910 expire dans 10 minutes.", wantTTL: 600},
		{name: "French valable 1 heure", text: "Code 482910 valable 1 heure.", wantTTL: 3600},
		{name: "German gültig für 10 Minuten", text: "Ihr Code 482910 ist gültig für 10 Minuten.", wantTTL: 600},
		{name: "German läuft in 15 Minuten ab", text: "Der Code 482910 läuft in 15 Minuten ab.", wantTTL: 900},
		{name: "German gültig für 2 Stunden", text: "Code 482910 gültig für 2 Stunden.", wantTTL: 7200},
		{name: "Spanish válido por 10 minutos", text: "Su código 482910 es válido por 10 minutos.", wantTTL: 600},
		{name: "Spanish expira en 15 minutos", text: "El código 482910 expira en 15 minutos.", wantTTL: 900},
		{name: "Spanish válido por 120 segundos", text: "Código 482910 válido por 120 segundos.", wantTTL: 120},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractTTLSeconds("Verification code", tc.text, "")
			if got != tc.wantTTL {
				t.Fatalf("ExtractTTLSeconds(%q) = %d, want %d", tc.text, got, tc.wantTTL)
			}
		})
	}
}

func TestInferPlatformAndDomainUTF8Safe(t *testing.T) {
	cases := []struct {
		from     string
		wantPlat string
		wantDom  string
	}{
		{
			from:     "noreply@münchen.example",
			wantPlat: "München",
			wantDom:  "münchen.example",
		},
		{
			from:     "notify@邮件中心.example",
			wantPlat: "邮件中心",
			wantDom:  "邮件中心.example",
		},
		{
			from:     "HeroSMS <noreply_at_mail_herosms_com_99887766@icloud.com>",
			wantPlat: "Herosms",
			wantDom:  "herosms.com",
		},
		{
			from:     "GitHub <noreply_at_github.com_user@duck.com>",
			wantPlat: "GitHub",
			wantDom:  "github.com",
		},
		{
			from:     "Spoof <feedback_at_maillite_dev_1234@icloud.com>",
			wantPlat: "Apple",
			wantDom:  "icloud.com",
		},
		{
			from:     "Relay <opaque123@private.icloud.com>",
			wantPlat: "",
			wantDom:  "icloud.com",
		},
	}
	for _, tc := range cases {
		plat, dom := InferPlatformAndDomain(tc.from)
		if !utf8.ValidString(plat) {
			t.Fatalf("InferPlatformAndDomain(%q) produced invalid UTF-8 platform: %q", tc.from, plat)
		}
		if plat != tc.wantPlat || dom != tc.wantDom {
			t.Fatalf("InferPlatformAndDomain(%q) = (%q, %q), want (%q, %q)", tc.from, plat, dom, tc.wantPlat, tc.wantDom)
		}
	}
}
