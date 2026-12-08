package otp

import "testing"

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
