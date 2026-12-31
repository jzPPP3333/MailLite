package mail

import (
	"strings"
	"testing"
	"time"
)

func buildEnvelopeTestRaw(headers ...string) []byte {
	lines := append(append([]string(nil), headers...), []string{
		"From: Service <noreply@example.com>",
		"Subject: Your verification code",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"Your verification code is 482913.",
	}...)
	return []byte(strings.Join(lines, "\r\n"))
}

func TestParseEnvelopeRecipientsStripTerminalMaster(t *testing.T) {
	cases := []struct {
		name     string
		headers  []string
		hint     string
		wantAddr string
	}{
		{
			name: "undisclosed-recipients + X-Forwarded-To + Delivered-To master",
			headers: []string{
				"To: undisclosed-recipients:;",
				"X-Forwarded-To: alias@catchall.example",
				"Delivered-To: master@gmail.com",
			},
			hint:     "master@gmail.com",
			wantAddr: "alias@catchall.example",
		},
		{
			name: "non-empty To merges Delivered-To subalias and strips master",
			headers: []string{
				"To: support@example.com",
				"X-Original-To: sub09@catchall.example",
				"Delivered-To: master@gmail.com",
			},
			hint:     "master@gmail.com",
			wantAddr: "support@example.com, sub09@catchall.example",
		},
		{
			name: "only terminal master is preserved",
			headers: []string{
				"To: undisclosed-recipients:;",
				"Delivered-To: master@gmail.com",
			},
			hint:     "master@gmail.com",
			wantAddr: "master@gmail.com",
		},
		{
			name: "Received for alias extracted and multi-hop master stripped",
			headers: []string{
				"To: undisclosed-recipients:;",
				"Received: from mx1 by mx2 for <master@gmail.com>; Sat, 26 Dec 2026 10:00:00 +0800",
				"Received: from mx2 by mx3 for <alias@catchall.example>; Sat, 26 Dec 2026 10:00:01 +0800",
				"Received: from mx3 by mx4 for alias2@catchall.example; Sat, 26 Dec 2026 10:00:02 +0800",
				"Delivered-To: master@gmail.com",
			},
			hint:     "master@gmail.com",
			wantAddr: "alias@catchall.example, alias2@catchall.example",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw := buildEnvelopeTestRaw(tc.headers...)
			parsed, err := ParseRawMessage(raw, t.TempDir(), 1, 310, time.Now(), tc.hint)
			if err != nil {
				t.Fatalf("ParseRawMessage failed: %v", err)
			}
			if parsed.ToAddress != tc.wantAddr {
				t.Fatalf("ToAddress = %q, want %q", parsed.ToAddress, tc.wantAddr)
			}
			headerParsed := ParseMessageHeader(raw, time.Now(), tc.hint)
			if headerParsed.ToAddress != tc.wantAddr {
				t.Fatalf("ParseMessageHeader ToAddress = %q, want %q", headerParsed.ToAddress, tc.wantAddr)
			}
			loose := &ParsedMessage{ReceivedAt: time.Now()}
			populateLooseHeaderLines(loose, raw[:strings.Index(string(raw), "\r\n\r\n")], tc.hint)
			if loose.ToAddress != tc.wantAddr {
				t.Fatalf("populateLooseHeaderLines ToAddress = %q, want %q", loose.ToAddress, tc.wantAddr)
			}
		})
	}
}

func TestMailingListReceivedForNotTreatedAsAlias(t *testing.T) {
	raw := buildEnvelopeTestRaw(
		"To: undisclosed-recipients:;",
		"Received: from mx1 by mx2 for <list@googlegroups.com>; Sat, 26 Dec 2026 10:00:00 +0800",
		"Delivered-To: master@gmail.com",
		"List-Id: Example Group <example.googlegroups.com>",
		"List-Unsubscribe: <mailto:unsub@googlegroups.com>",
	)
	parsed, err := ParseRawMessage(raw, t.TempDir(), 1, 320, time.Now(), "master@gmail.com")
	if err != nil {
		t.Fatalf("ParseRawMessage failed: %v", err)
	}
	if parsed.ToAddress != "master@gmail.com" {
		t.Fatalf("mailing list Received-for polluted ToAddress: got %q, want master@gmail.com", parsed.ToAddress)
	}
	headerParsed := ParseMessageHeader(raw, time.Now(), "master@gmail.com")
	if headerParsed.ToAddress != "master@gmail.com" {
		t.Fatalf("ParseMessageHeader ToAddress = %q, want master@gmail.com", headerParsed.ToAddress)
	}
	// 非列表邮件仍保留 Received for 别名恢复能力
	normal := buildEnvelopeTestRaw(
		"To: undisclosed-recipients:;",
		"Received: from mx1 by mx2 for <alias@catchall.example>; Sat, 26 Dec 2026 10:00:00 +0800",
		"Delivered-To: master@gmail.com",
	)
	parsedNormal, err := ParseRawMessage(normal, t.TempDir(), 1, 321, time.Now(), "master@gmail.com")
	if err != nil {
		t.Fatalf("ParseRawMessage normal failed: %v", err)
	}
	if parsedNormal.ToAddress != "alias@catchall.example" {
		t.Fatalf("normal Received-for alias lost: got %q", parsedNormal.ToAddress)
	}
}
