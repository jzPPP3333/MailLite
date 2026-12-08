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
}
