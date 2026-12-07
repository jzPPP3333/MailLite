package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestHandleNotifyOpenBroadcastsFocusAndRedirects(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18892,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "notify@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret-password-123",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         12,
		Subject:     "Click notification jump test",
		FromName:    "Linear",
		FromAddress: "notifications@linear.app",
		ToAddress:   "notify@example.com",
		ReceivedAt:  time.Now(),
		TextBody:    "Issue assigned to you",
	})
	if err != nil {
		t.Fatalf("SaveMessage 失败: %v", err)
	}

	eventCh, unsub := hub.Subscribe()
	defer unsub()
	if hub.ClientCount() != 1 {
		t.Fatalf("expected 1 subscribed client, got %d", hub.ClientCount())
	}

	// 1. 携带有效本机 token 请求 /api/notify/open：应广播 focus_message 并 302 重定向到 /?msg=<msgID>
	validOpenURL := notify.BuildLocalNotifyOpenURL(msgID)
	parsedValid, err := url.Parse(validOpenURL)
	if err != nil {
		t.Fatalf("parse open url failed: %v", err)
	}
	noRedirectCli := &http.Client{
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	resp, err := noRedirectCli.Get(ts.URL + parsedValid.RequestURI())
	if err != nil {
		t.Fatalf("GET /api/notify/open failed: %v", err)
	}
	_ = resp.Body.Close()

	expectedLoc := fmt.Sprintf("/?msg=%d", msgID)
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != expectedLoc {
		t.Fatalf("expected 302 -> %q, got status=%d loc=%q", expectedLoc, resp.StatusCode, resp.Header.Get("Location"))
	}

	select {
	case rawEvt := <-eventCh:
		evtStr := string(rawEvt)
		if !strings.Contains(evtStr, `"focus_message"`) || !strings.Contains(evtStr, fmt.Sprintf(`"message_id":%d`, msgID)) {
			t.Fatalf("unexpected focus_message payload: %s", evtStr)
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for focus_message SSE broadcast")
	}

	// 2. 伪造 token 请求 /api/notify/open：仍安全重定向到前端视图，但绝不向已打开会话乱发 SSE focus_message
	respForged, err := noRedirectCli.Get(fmt.Sprintf("%s/api/notify/open?msg=%d&token=forged", ts.URL, msgID))
	if err != nil {
		t.Fatalf("GET forged /api/notify/open failed: %v", err)
	}
	_ = respForged.Body.Close()
	if respForged.StatusCode != http.StatusFound {
		t.Fatalf("expected 302 on forged token, got %d", respForged.StatusCode)
	}
	select {
	case unexpectedEvt := <-eventCh:
		t.Fatalf("forged token must not broadcast focus_message, got: %s", string(unexpectedEvt))
	case <-time.After(80 * time.Millisecond):
	}

	// 3. msg=latest（如测试通知）应自动解析到库中最新一封邮件 ID
	latestOpenURL := notify.BuildLocalNotifyOpenURL(0)
	parsedLatest, _ := url.Parse(latestOpenURL)
	respLatest, err := noRedirectCli.Get(ts.URL + parsedLatest.RequestURI())
	if err != nil {
		t.Fatalf("GET latest /api/notify/open failed: %v", err)
	}
	_ = respLatest.Body.Close()
	if respLatest.StatusCode != http.StatusFound || respLatest.Header.Get("Location") != expectedLoc {
		t.Fatalf("expected latest 302 -> %q, got status=%d loc=%q", expectedLoc, respLatest.StatusCode, respLatest.Header.Get("Location"))
	}
}
