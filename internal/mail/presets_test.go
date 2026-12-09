package mail

import (
	"errors"
	"strings"
	"testing"

	"github.com/emersion/go-imap/v2"
)

func TestOutlookBasicAuthDisabledDetectionAndHumanize(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{
			name: "microsoft imap basic auth disabled",
			err:  errors.New("imap: NO Basic authentication is disabled."),
			want: true,
		},
		{
			name: "microsoft imap error struct",
			err:  &imap.Error{Type: imap.StatusResponseTypeNo, Text: "Basic authentication is disabled."},
			want: true,
		},
		{
			name: "smtp client auth disabled",
			err:  errors.New("535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant"),
			want: true,
		},
		{
			name: "regular invalid credentials",
			err:  errors.New("imap: NO [AUTHENTICATIONFAILED] Invalid credentials"),
			want: false,
		},
		{
			name: "transient rate limit",
			err:  errors.New("NO Login fail. Too many connections from your IP"),
			want: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsBasicAuthDisabled(tc.err); got != tc.want {
				t.Fatalf("IsBasicAuthDisabled(%v) = %v, want %v", tc.err, got, tc.want)
			}
			if tc.want && !IsAuthFailure(tc.err) {
				t.Fatalf("IsAuthFailure(%v) must be true when basic auth is disabled so worker fuses", tc.err)
			}
		})
	}

	if !IsAuthFailure(errors.New("imap: NO AUTHENTICATE failed.")) {
		t.Fatalf("expected AUTHENTICATE failed to be classified as auth failure")
	}

	rawErr := errors.New("imap: NO Basic authentication is disabled.")
	msg := HumanizeError("outlook", "outlook.office365.com", "", rawErr)
	if !strings.Contains(msg, "OAuth2") || !strings.Contains(msg, "应用密码不可用") || !strings.Contains(msg, "Basic authentication is disabled") {
		t.Fatalf("unexpected humanized outlook basic auth error: %s", msg)
	}

	loginErr := errors.New("imap: NO LOGIN failed.")
	loginMsg := HumanizeError("outlook", "outlook.office365.com", "", loginErr)
	if !strings.Contains(loginMsg, "OAuth2") || !strings.Contains(loginMsg, "LOGIN failed") {
		t.Fatalf("unexpected humanized outlook login error: %s", loginMsg)
	}
}

func TestOutlookPresetReflectsOAuth2Policy(t *testing.T) {
	p := InferPreset("user@outlook.com")
	if p.Provider != "outlook" {
		t.Fatalf("expected outlook preset, got %q", p.Provider)
	}
	if strings.Contains(p.AuthURL, "account.live.com/proofs/manage/additional") {
		t.Fatalf("outlook preset must not point personal users to deprecated app password page: %s", p.AuthURL)
	}
	if !strings.Contains(p.Badge, "OAuth2") {
		t.Fatalf("expected outlook badge to mention OAuth2, got %q", p.Badge)
	}
	if !strings.Contains(p.AuthHint, "OAuth2") || p.SecondaryURL == "" {
		t.Fatalf("expected outlook hint and Microsoft policy secondary URL, got hint=%q secondary=%q", p.AuthHint, p.SecondaryURL)
	}
	if strings.Contains(strings.ToLower(p.SecondaryURL), "ismsaapp") {
		t.Fatalf("outlook preset secondary URL must not use deprecated isMSAApp deep link: %s", p.SecondaryURL)
	}
}

func TestPresetsBasicAuthAndTransientNoFalseFuse(t *testing.T) {
	// 宽泛出现 "modern authentication" 但未明确要求/拒绝时不应误判为基本认证禁用
	if IsBasicAuthDisabled(errors.New("notice: see docs about modern authentication rollout")) {
		t.Fatalf("generic mention of modern authentication must not trigger IsBasicAuthDisabled")
	}

	// 明确要求现代认证的短语应准确识别并触发认证失败熔断
	for _, msg := range []string{
		"imap: NO Modern authentication is required for this tenant",
		"imap: NO Account requires modern authentication",
		"imap: NO Modern authentication required.",
	} {
		err := errors.New(msg)
		if !IsBasicAuthDisabled(err) {
			t.Fatalf("expected IsBasicAuthDisabled=true for %q", msg)
		}
		if !IsAuthFailure(err) {
			t.Fatalf("expected IsAuthFailure=true for %q", msg)
		}
	}

	// imap.Error 临时状态码与 transient 关键词优先于 IsBasicAuthDisabled，防止误熔断
	transientCases := []error{
		&imap.Error{
			Type: imap.StatusResponseTypeNo,
			Code: imap.ResponseCodeUnavailable,
			Text: "Basic authentication is disabled temporarily",
		},
		errors.New("imap: NO temporarily unavailable: modern authentication is required, please try again later"),
		errors.New("imap: NO Server busy, Basic authentication is disabled check failed"),
	}
	for _, err := range transientCases {
		if IsAuthFailure(err) {
			t.Fatalf("transient error must not fuse worker: %v", err)
		}
	}

	// 强类型 OAuthError(ReauthRequired=true) 即使描述中含 "federated"/"corporate"（包含子串 "rate"），仍须准确熔断
	revoked := &OAuthError{
		Code:           "invalid_grant",
		Description:    "AADSTS70008: federated corporate user refresh token revoked",
		HTTPStatus:     400,
		ReauthRequired: true,
	}
	if !IsAuthFailure(revoked) {
		t.Fatalf("expected structured OAuthError(ReauthRequired=true) to classify as auth failure")
	}
	// 5xx/429 临时 OAuthError(ReauthRequired=false) 不得误熔断
	tempOAuth := &OAuthError{
		Code:           "temporarily_unavailable",
		Description:    "HTTP 503 service busy",
		HTTPStatus:     503,
		ReauthRequired: false,
	}
	if IsAuthFailure(tempOAuth) {
		t.Fatalf("expected transient OAuthError(ReauthRequired=false) not to classify as auth failure")
	}
}

func TestOutlookUserAuthenticatedButNotConnectedHumanize(t *testing.T) {
	rawErr := errors.New("imap: NO User is authenticated but not connected.")
	if !IsOutlookMailboxNotConnected(rawErr) {
		t.Fatalf("expected IsOutlookMailboxNotConnected=true")
	}
	msg := HumanizeError("outlook", "outlook.office365.com", "", rawErr)
	if !strings.Contains(msg, "允许设备和应用使用 IMAP") || !strings.Contains(msg, "User is authenticated but not connected") {
		t.Fatalf("unexpected humanized message: %s", msg)
	}
}
