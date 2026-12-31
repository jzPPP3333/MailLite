//go:build lite

package store

import (
	"strings"
	"testing"
	"time"
)

func TestSettingsZeroMigrationAccountGroupsAndClipboardClearSec(t *testing.T) {
	st := newIsolatedTestStore(t)

	cfg, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings default failed: %v", err)
	}
	if cfg.ClipboardClearSec != 60 {
		t.Fatalf("default ClipboardClearSec = %d, want 60", cfg.ClipboardClearSec)
	}

	cfg.AccountGroups = map[string]string{
		"1":                  "常用主号",
		"boss@example.com":   "Catch-All 域名",
	}
	cfg.ClipboardClearSec = 0
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatalf("SaveSettings failed: %v", err)
	}
	got, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings failed: %v", err)
	}
	if got.ClipboardClearSec != 0 {
		t.Fatalf("explicit 0 ClipboardClearSec = %d, want 0", got.ClipboardClearSec)
	}
	if got.AccountGroups["1"] != "常用主号" || got.AccountGroups["boss@example.com"] != "Catch-All 域名" {
		t.Fatalf("AccountGroups roundtrip mismatch: %+v", got.AccountGroups)
	}

	// 历史老 JSON 缺失 clipboard_clear_sec 字段时应保持默认 60
	st.writeMu.Lock()
	_, err = st.writeDB.Exec(`INSERT INTO settings(key, value, updated_at) VALUES('system', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, `{"auto_copy_otp":true}`, time.Now().UTC())
	st.writeMu.Unlock()
	if err != nil {
		t.Fatalf("write legacy settings failed: %v", err)
	}
	legacy, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings legacy failed: %v", err)
	}
	if legacy.ClipboardClearSec != 60 {
		t.Fatalf("legacy JSON default ClipboardClearSec = %d, want 60", legacy.ClipboardClearSec)
	}

	// 越界钳位
	legacy.ClipboardClearSec = -5
	if err := st.SaveSettings(legacy); err != nil {
		t.Fatalf("SaveSettings negative failed: %v", err)
	}
	if gotNeg, _ := st.GetSettings(); gotNeg.ClipboardClearSec != 0 {
		t.Fatalf("negative ClipboardClearSec clamped = %d, want 0", gotNeg.ClipboardClearSec)
	}
	legacy.ClipboardClearSec = 999
	if err := st.SaveSettings(legacy); err != nil {
		t.Fatalf("SaveSettings over max failed: %v", err)
	}
	if gotOver, _ := st.GetSettings(); gotOver.ClipboardClearSec != 600 {
		t.Fatalf("over max ClipboardClearSec clamped = %d, want 600", gotOver.ClipboardClearSec)
	}
}

func TestCatchAllFinalHopMasterNotWhitelistedDoesNotLock(t *testing.T) {
	// 1. 纯函数并列收件人防御对称性
	matched, allowed := matchMessageRecipientForBot("*@shop.example", "reg01@shop.example, master@gmail.com", "master@gmail.com", "")
	if !allowed || matched != "reg01@shop.example" {
		t.Fatalf("catch-all final hop should be allowed, got matched=%q allowed=%v", matched, allowed)
	}
	if _, allowed := matchMessageRecipientForBot("*@shop.example", "reg01@shop.example, other@private.com", "master@gmail.com", ""); allowed {
		t.Fatalf("multi external recipient with non-whitelisted address must be blocked")
	}
	if _, allowed := matchMessageRecipientForBot("*@shop.example", "reg01@shop.example, master@gmail.com, other@private.com", "master@gmail.com", ""); allowed {
		t.Fatalf("external non-whitelisted address alongside master must still be blocked")
	}

	// 2. QueryAirlockOTPItems 端到端
	st := newIsolatedTestStore(t)
	master, err := st.CreateAccount(AccountInput{
		Email:    "master@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "master-secret",
	})
	if err != nil {
		t.Fatalf("CreateAccount master failed: %v", err)
	}
	bot, tok, err := st.CreateAgentBot(AgentBotCreateInput{
		Name:           "Catch-All 注册助手",
		Username:       "catchall_helper",
		AllowedTargets: "*@shop.example",
	})
	if err != nil {
		t.Fatalf("CreateAgentBot failed: %v", err)
	}
	if bot.ID <= 0 || !strings.HasPrefix(tok, "mhb_") {
		t.Fatalf("unexpected bot/token: %+v", bot)
	}
	authBot, err := st.AuthenticateAgentBot(tok)
	if err != nil {
		t.Fatalf("AuthenticateAgentBot failed: %v", err)
	}

	now := time.Now()
	okID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   master.ID,
		UID:         5001,
		FromName:    "Shop",
		FromAddress: "noreply@shop.example",
		ToAddress:   "reg01@shop.example, master@gmail.com",
		Subject:     "Your verification code",
		TextBody:    "Your verification code is 111222.",
		OTPCode:     "111222",
		ReceivedAt:  now.Add(-2 * time.Minute),
	})
	if err != nil {
		t.Fatalf("SaveMessage ok failed: %v", err)
	}
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   master.ID,
		UID:         5002,
		FromName:    "Shop",
		FromAddress: "noreply@shop.example",
		ToAddress:   "reg01@shop.example, other@private.com",
		Subject:     "Your verification code",
		TextBody:    "Your verification code is 333444.",
		OTPCode:     "333444",
		ReceivedAt:  now.Add(-1 * time.Minute),
	}); err != nil {
		t.Fatalf("SaveMessage blocked failed: %v", err)
	}

	items, _, err := st.QueryAirlockOTPItems(AirlockOTPQuery{Bot: authBot, Limit: 10})
	if err != nil {
		t.Fatalf("QueryAirlockOTPItems failed: %v", err)
	}
	if len(items) != 1 || items[0].UpdateID != okID || items[0].OTPCode != "111222" {
		t.Fatalf("unexpected airlock items: %+v", items)
	}
}

func TestMagicLinkOnlyEmailIncludedAcrossClassicAndTGViews(t *testing.T) {
	st := newIsolatedTestStore(t)
	acc, err := st.CreateAccount(AccountInput{
		Email:    "magic@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "magic-secret",
	})
	if err != nil {
		t.Fatalf("CreateAccount failed: %v", err)
	}
	msgID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         6001,
		FromName:    "Anthropic",
		FromAddress: "noreply@example.com",
		ToAddress:   "magic@example.com",
		Subject:     "Sign in to Console",
		TextBody:    "Click the magic link to sign in.",
		VerifyURL:   "https://console.example.com/magic?token=abc123xyz987",
		ReceivedAt:  time.Now().Add(-1 * time.Minute),
		IsRead:      false,
	})
	if err != nil {
		t.Fatalf("SaveMessage magic link failed: %v", err)
	}

	list, total, err := st.ListMessages(MessageQuery{Filter: "otp", Limit: 20})
	if err != nil || total != 1 || len(list) != 1 || list[0].ID != msgID {
		t.Fatalf("ListMessages otp filter missed magic link: total=%d len=%d err=%v", total, len(list), err)
	}
	counts, err := st.GetOverviewCounts()
	if err != nil || counts.OTP != 1 {
		t.Fatalf("GetOverviewCounts OTP=%d want 1, err=%v", counts.OTP, err)
	}
	bubbles, chatTotal, err := st.ListChatMessages(ChatMessageQuery{Filter: "otp", AccountID: acc.ID, Limit: 20})
	if err != nil || chatTotal != 1 || len(bubbles) != 1 {
		t.Fatalf("ListChatMessages otp filter missed magic link: total=%d len=%d err=%v", chatTotal, len(bubbles), err)
	}
	threads, _, err := st.ListSenderThreads(ThreadQuery{AccountID: acc.ID, Filter: "otp", Limit: 20})
	if err != nil || len(threads) != 1 || threads[0].OTPCount != 1 {
		t.Fatalf("ListSenderThreads otp filter missed magic link: %+v err=%v", threads, err)
	}
	channels, err := st.ListChannelThreads("otp", "")
	if err != nil || len(channels) != 1 || channels[0].OTPCount != 1 {
		t.Fatalf("ListChannelThreads otp filter missed magic link: %+v err=%v", channels, err)
	}
	plan, err := st.GetTGTriagePlan(acc.ID)
	if err != nil {
		t.Fatalf("GetTGTriagePlan failed: %v", err)
	}
	foundInPlan := false
	for _, id := range plan.UnreadOTPIDs {
		if id == msgID {
			foundInPlan = true
			break
		}
	}
	if !foundInPlan || plan.UnreadOTPCount != 1 {
		t.Fatalf("GetTGTriagePlan missed unread magic link: %+v", plan)
	}

	marked, err := st.MarkOTPRead(acc.ID)
	if err != nil || len(marked) != 1 || marked[0].UID != 6001 {
		t.Fatalf("MarkOTPRead missed magic link: %+v err=%v", marked, err)
	}
	detail, err := st.GetMessage(msgID)
	if err != nil || !detail.IsRead {
		t.Fatalf("magic link message not marked read: %+v err=%v", detail, err)
	}
	planAfter, err := st.GetTGTriagePlan(acc.ID)
	if err != nil || planAfter.UnreadOTPCount != 0 {
		t.Fatalf("GetTGTriagePlan after read: %+v err=%v", planAfter, err)
	}
}

func TestQueryAutomationMessagesAfterExactRecipientMatching(t *testing.T) {
	st := newIsolatedTestStore(t)
	acc, err := st.CreateAccount(AccountInput{
		Email:    "master@catchall.dev",
		Provider: "custom",
		IMAPHost: "imap.catchall.dev",
		IMAPPort: 993,
		Password: "catchall-secret",
	})
	if err != nil {
		t.Fatalf("CreateAccount failed: %v", err)
	}
	now := time.Now()
	targetID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         7001,
		FromName:    "Service",
		FromAddress: "noreply@service.example",
		ToAddress:   "master@catchall.dev, sub@catchall.dev",
		Subject:     "Your code",
		TextBody:    "Your code is 654321.",
		OTPCode:     "654321",
		ReceivedAt:  now.Add(-5 * time.Minute),
	})
	if err != nil {
		t.Fatalf("SaveMessage target failed: %v", err)
	}
	// 更新的相似子地址邮件（1sub@catchall.dev）不得在 limit=1 时挤掉真目标 sub@catchall.dev
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         7002,
		FromName:    "Service",
		FromAddress: "noreply@service.example",
		ToAddress:   "1sub@catchall.dev",
		Subject:     "Your code",
		TextBody:    "Your code is 999888.",
		OTPCode:     "999888",
		ReceivedAt:  now.Add(-1 * time.Minute),
	}); err != nil {
		t.Fatalf("SaveMessage decoy failed: %v", err)
	}

	msgs, err := st.QueryAutomationMessagesAfter("sub@catchall.dev", "", time.Time{}, 0, false, false, 1)
	if err != nil {
		t.Fatalf("QueryAutomationMessagesAfter failed: %v", err)
	}
	if len(msgs) != 1 || msgs[0].ID != targetID || msgs[0].OTPCode != "654321" {
		t.Fatalf("exact recipient match failed: %+v", msgs)
	}
}

func TestExportPlaintextAccounts(t *testing.T) {
	st := newIsolatedTestStore(t)
	_, err := st.CreateAccount(AccountInput{
		Email:    "alpha@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		AuthType: AuthTypePassword,
		Password: "pwd-secret-123",
	})
	if err != nil {
		t.Fatalf("CreateAccount password failed: %v", err)
	}
	oauthAcc, err := st.CreateAccount(AccountInput{
		Email:             "beta@outlook.com",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		AuthType:          AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     "cid_xxx",
		OAuthClientSecret: "secret_zzz",
		OAuthRefreshToken: "rt_xxx",
	})
	if err != nil {
		t.Fatalf("CreateAccount oauth failed: %v", err)
	}

	text, count, err := st.ExportPlaintextAccounts(nil)
	if err != nil {
		t.Fatalf("ExportPlaintextAccounts failed: %v", err)
	}
	if count != 2 {
		t.Fatalf("ExportPlaintextAccounts count = %d, want 2", count)
	}
	lines := strings.Split(text, "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 lines, got %q", text)
	}
	foundPwd := false
	foundOAuth := false
	for _, ln := range lines {
		switch ln {
		case "alpha@example.com----pwd-secret-123--------":
			foundPwd = true
		case "beta@outlook.com--------rt_xxx----cid_xxx":
			foundOAuth = true
		}
	}
	if !foundPwd || !foundOAuth {
		t.Fatalf("unexpected export lines: %q", text)
	}

	onlyOAuth, oneCount, err := st.ExportPlaintextAccounts([]int64{oauthAcc.ID})
	if err != nil || oneCount != 1 || onlyOAuth != "beta@outlook.com--------rt_xxx----cid_xxx" {
		t.Fatalf("filtered export failed: text=%q count=%d err=%v", onlyOAuth, oneCount, err)
	}
	if _, _, err := st.ExportPlaintextAccounts([]int64{999999}); err == nil {
		t.Fatalf("expected error for no matching accounts")
	}
}