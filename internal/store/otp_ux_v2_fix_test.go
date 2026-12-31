//go:build lite

package store

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestQueryAutomationExactRecipientNotStarvedByManySubstringDecoys(t *testing.T) {
	st := newIsolatedTestStore(t)
	acc, err := st.CreateAccount(AccountInput{
		Email: "owner@example.com", Provider: "custom", IMAPHost: "imap.example.com", IMAPPort: 993, Password: "pw",
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	now := time.Now()
	// 130 封更新的 data@x.com 邮件仅作为 a@x.com 的子串假阳性，必须跨多批粗筛仍能找到真目标
	for i := 0; i < 130; i++ {
		if _, _, err := st.SaveMessage(MessageInsert{
			AccountID: acc.ID, UID: uint32(1000 + i), FromAddress: "noreply@svc.example",
			ToAddress: "data@x.com", Subject: "decoy", ReceivedAt: now.Add(-time.Duration(i) * time.Second),
		}); err != nil {
			t.Fatalf("save decoy %d: %v", i, err)
		}
	}
	targetID, _, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, UID: 5000, FromAddress: "noreply@svc.example",
		ToAddress: "a@x.com", Subject: "real target", OTPCode: "123456", ReceivedAt: now.Add(-3 * time.Hour),
	})
	if err != nil {
		t.Fatalf("save target: %v", err)
	}
	msgs, err := st.QueryAutomationMessagesAfter("a@x.com", "", time.Time{}, 0, true, false, 1)
	if err != nil {
		t.Fatalf("query: %v", err)
	}
	if len(msgs) != 1 || msgs[0].ID != targetID || msgs[0].OTPCode != "123456" {
		t.Fatalf("exact recipient starved by coarse LIKE decoys: %+v", msgs)
	}
	// 多封精确命中按 received_at DESC 分批返回，且 limit 生效
	for i := 0; i < 3; i++ {
		if _, _, err := st.SaveMessage(MessageInsert{
			AccountID: acc.ID, UID: uint32(6000 + i), FromAddress: "noreply@svc.example",
			ToAddress: "a@x.com", Subject: fmt.Sprintf("recent %d", i), OTPCode: fmt.Sprintf("22233%d", i),
			ReceivedAt: now.Add(time.Duration(i+1) * time.Minute),
		}); err != nil {
			t.Fatalf("save recent %d: %v", i, err)
		}
	}
	recent, err := st.QueryAutomationMessagesAfter("a@x.com", "", time.Time{}, 0, true, false, 2)
	if err != nil {
		t.Fatalf("query recent: %v", err)
	}
	if len(recent) != 2 || recent[0].Subject != "recent 2" || recent[1].Subject != "recent 1" {
		t.Fatalf("recent exact matches order/limit mismatch: %+v", recent)
	}
}

func TestExportPlaintextAccountsRejectsInvalidFilterAndDelimiter(t *testing.T) {
	st := newIsolatedTestStore(t)
	if _, err := st.CreateAccount(AccountInput{
		Email: "safe@example.com", Provider: "custom", IMAPHost: "imap.example.com", IMAPPort: 993, Password: "plain-password",
	}); err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	for _, ids := range [][]int64{{0}, {-1}, {0, -7}} {
		text, count, err := st.ExportPlaintextAccounts(ids)
		if err == nil {
			t.Fatalf("invalid filter %v must fail closed, got count=%d text=%q", ids, count, text)
		}
	}
	// nil / 空切片仍表示导出全部
	if text, count, err := st.ExportPlaintextAccounts(nil); err != nil || count != 1 || !strings.Contains(text, "safe@example.com----plain-password----") {
		t.Fatalf("nil filter export failed: count=%d text=%q err=%v", count, text, err)
	}
	// 含 ---- 分隔符的密码无法无损写入固定四段格式，必须明确报错而不是生成歧义行
	if _, err := st.CreateAccount(AccountInput{
		Email: "ambiguous@example.com", Provider: "custom", IMAPHost: "imap.example.com", IMAPPort: 993, Password: "pass----word",
	}); err != nil {
		t.Fatalf("CreateAccount ambiguous: %v", err)
	}
	if text, count, err := st.ExportPlaintextAccounts(nil); err == nil {
		t.Fatalf("password containing ---- must be rejected, got count=%d text=%q", count, text)
	}
}
