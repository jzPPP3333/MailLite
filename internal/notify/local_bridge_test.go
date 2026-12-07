package notify

import (
	"net/url"
	"strings"
	"testing"
)

func TestLocalNotifyOpenURLAndTokenVerification(t *testing.T) {
	origPort := LocalServerPort()
	t.Cleanup(func() {
		ConfigureLocalServer(origPort, nil)
	})

	ConfigureLocalServer(18892, []byte{0x89, 0x50, 0x4e, 0x47})
	if got := LocalServerPort(); got != 18892 {
		t.Fatalf("expected port 18892, got %d", got)
	}
	if icon := LocalAppIconPNG(); len(icon) != 4 {
		t.Fatalf("expected 4 icon bytes, got %d", len(icon))
	}

	openURL := BuildLocalNotifyOpenURL(428)
	u, err := url.Parse(openURL)
	if err != nil {
		t.Fatalf("invalid open url %q: %v", openURL, err)
	}
	if u.Host != "127.0.0.1:18892" || u.Path != "/api/notify/open" {
		t.Fatalf("unexpected url host/path: %s", openURL)
	}
	if u.Query().Get("msg") != "428" {
		t.Fatalf("expected msg=428, got %q", u.Query().Get("msg"))
	}
	tok := u.Query().Get("token")
	if !VerifyLocalNotifyOpenToken(tok) {
		t.Fatalf("expected generated token to pass verification")
	}
	if VerifyLocalNotifyOpenToken("") || VerifyLocalNotifyOpenToken("forged-token") || VerifyLocalNotifyOpenToken(tok+"x") {
		t.Fatalf("forged token should be rejected")
	}

	latestURL := BuildLocalNotifyOpenURL(0)
	if !strings.Contains(latestURL, "msg=latest") {
		t.Fatalf("expected msg=latest for zero id, got %q", latestURL)
	}
}

func TestAppendMessageQueryParam(t *testing.T) {
	if got := AppendMessageQueryParam("", 123); got != "" {
		t.Fatalf("empty base should stay empty, got %q", got)
	}
	if got := AppendMessageQueryParam("https://mail.example.com", 0); got != "https://mail.example.com" {
		t.Fatalf("zero msgID should keep base url unchanged, got %q", got)
	}
	if got := AppendMessageQueryParam("https://mail.example.com/tg", 95); got != "https://mail.example.com/tg?msg=95" {
		t.Fatalf("unexpected appended url: %q", got)
	}
	if got := AppendMessageQueryParam("https://mail.example.com/?ui=tg", 95); got != "https://mail.example.com/?msg=95&ui=tg" {
		t.Fatalf("unexpected merged query url: %q", got)
	}
	if got := AppendMessageQueryParam("https://mail.example.com/?msg=11", 95); got != "https://mail.example.com/?msg=11" {
		t.Fatalf("existing msg param should not be overwritten, got %q", got)
	}
}
