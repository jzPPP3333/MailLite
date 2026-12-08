package store

import (
	"path/filepath"
	"testing"
	"time"
)

func TestOfficialFeedbackFilterAndCounts(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "feedback_test.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open store failed: %v", err)
	}
	defer st.Close()

	userAcc, err := st.CreateAccount(AccountInput{
		Email:    "user@example.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "secret-user-pass",
	})
	if err != nil {
		t.Fatalf("CreateAccount user failed: %v", err)
	}

	officialAcc, err := st.CreateAccount(AccountInput{
		Email:    "feedback@maillite.dev",
		Provider: "exmail_qq",
		IMAPHost: "imap.exmail.qq.com",
		IMAPPort: 993,
		Password: "secret-official-pass",
	})
	if err != nil {
		t.Fatalf("CreateAccount official failed: %v", err)
	}

	now := time.Now()

	// 1. 普通用户发给官方的反馈邮件（outbound）
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   userAcc.ID,
		UID:         1,
		Direction:   "outbound",
		Subject:     "[Bug] 反馈测试",
		FromAddress: "user@example.com",
		ToAddress:   "MailLite 官方反馈 <feedback@maillite.dev>",
		ReceivedAt:  now.Add(-2 * time.Minute),
		IsRead:      true,
	}); err != nil {
		t.Fatalf("SaveMessage outbound feedback failed: %v", err)
	}

	// 2. 普通用户收到的官方未读回信（inbound）
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   userAcc.ID,
		UID:         2,
		Direction:   "inbound",
		Mailbox:     "INBOX",
		Subject:     "Re: [Bug] 反馈测试",
		FromName:    "MailLite 官方反馈",
		FromAddress: "feedback@maillite.dev",
		ToAddress:   "user@example.com",
		ReceivedAt:  now.Add(-1 * time.Minute),
		IsRead:      false,
	}); err != nil {
		t.Fatalf("SaveMessage inbound feedback reply failed: %v", err)
	}

	// 3. 普通用户的无关日常邮件（不应出现在 feedback 过滤中）
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   userAcc.ID,
		UID:         3,
		Direction:   "inbound",
		Mailbox:     "INBOX",
		Subject:     "GitHub Notification",
		FromAddress: "notifications@github.com",
		ToAddress:   "user@example.com",
		ReceivedAt:  now,
		IsRead:      false,
	}); err != nil {
		t.Fatalf("SaveMessage normal mail failed: %v", err)
	}

	// 4. 官方客服邮箱自身收到的外部用户反馈（不应混入普通视角的 counts.Feedback）
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   officialAcc.ID,
		UID:         10,
		Direction:   "inbound",
		Mailbox:     "INBOX",
		Subject:     "[建议] 外部用户的建议",
		FromAddress: "another@domain.com",
		ToAddress:   "feedback@maillite.dev",
		ReceivedAt:  now,
		IsRead:      false,
	}); err != nil {
		t.Fatalf("SaveMessage official inbox failed: %v", err)
	}

	counts, err := st.GetOverviewCounts()
	if err != nil {
		t.Fatalf("GetOverviewCounts failed: %v", err)
	}
	if counts.Feedback != 2 {
		t.Fatalf("expected counts.Feedback = 2, got %d", counts.Feedback)
	}
	if counts.FeedbackUnread != 1 {
		t.Fatalf("expected counts.FeedbackUnread = 1, got %d", counts.FeedbackUnread)
	}

	items, total, err := st.ListMessages(MessageQuery{Filter: "feedback", Limit: 20})
	if err != nil {
		t.Fatalf("ListMessages(filter=feedback) failed: %v", err)
	}
	if total != 2 || len(items) != 2 {
		t.Fatalf("expected 2 feedback messages, got total=%d len=%d", total, len(items))
	}
	if items[0].Direction != "inbound" || items[1].Direction != "outbound" {
		t.Fatalf("unexpected order or directions: %+v", items)
	}
}
