package store

import (
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestQueryTGThreadsViewEquivalence(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "tg_view_eq.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	accA, err := st.CreateAccount(AccountInput{
		Email:    "alpha@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "abcd efgh ijkl mnop",
	})
	if err != nil {
		t.Fatal(err)
	}
	accB, err := st.CreateAccount(AccountInput{
		Email:    "beta@qq.com",
		Provider: "qq",
		IMAPHost: "imap.qq.com",
		IMAPPort: 993,
		Password: "qqauthpassword88",
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC().Truncate(time.Second)

	// 1. 活跃验证码通知会话（随后被一封我方普通出站邮件覆盖为会话最新消息，验证 OTPBot 仍能精准取到上一封最新 OTP）
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   accA.ID,
		UID:         1,
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "alpha@gmail.com",
		Subject:     "GitHub verification code",
		Snippet:     "Code 314159",
		TextBody:    "Your GitHub verification code is 314159",
		OTPCode:     "314159",
		ReceivedAt:  now.Add(-10 * time.Minute),
		IsRead:      false,
	})
	_, _ = st.SaveOutboundMessage(MessageInsert{
		AccountID:   accA.ID,
		FromAddress: "alpha@gmail.com",
		ToAddress:   "noreply@github.com",
		Subject:     "Re: GitHub verification code",
		TextBody:    "Archived note",
		ReceivedAt:  now.Add(-9 * time.Minute),
	})

	// 2. 跨邮箱真人会话 + 星标
	msgBob, _, _ := st.SaveMessage(MessageInsert{
		AccountID:   accB.ID,
		UID:         2,
		FromName:    "Bob",
		FromAddress: "bob@partner.org",
		ToAddress:   "beta@qq.com",
		Subject:     "Architecture review",
		TextBody:    "Let's review the single-pass SQL refactor.",
		ReceivedAt:  now.Add(-5 * time.Minute),
		IsRead:      false,
	})
	_, _ = st.SetMessagesStarred([]int64{msgBob}, true)

	// 3. 已归档且含未读 OTP 的会话
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   accA.ID,
		UID:         3,
		FromName:    "Old Promo",
		FromAddress: "news@promo.example",
		ToAddress:   "alpha@gmail.com",
		Subject:     "Promo coupon 889900",
		OTPCode:     "889900",
		ReceivedAt:  now.Add(-20 * time.Minute),
		IsRead:      false,
	})
	if _, err := st.UpdateSenderPrefsBatch([]string{"news@promo.example"}, "archive"); err != nil {
		t.Fatal(err)
	}

	folder1, err := st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "重要伙伴",
		Icon:       "star",
		Color:      "amber",
		SenderKeys: []string{"bob@partner.org"},
		Patterns:   []string{"@github.com"},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "QQ 专箱",
		Icon:       "folder",
		Color:      "blue",
		AccountIDs: []int64{accB.ID},
	})
	if err != nil {
		t.Fatal(err)
	}

	queries := []ThreadQuery{
		{},
		{AccountID: accA.ID},
		{AccountID: accB.ID},
		{FolderID: folder1.ID, SortBy: "volume"},
		{FolderID: 999999}, // 不存在的文件夹 ID：会话为空，侧栏统计仍保持完整
		{Archived: true},
		{Filter: "unread", SortBy: "unread_first"},
		{Filter: "otp"},
		{Filter: "starred"},
		{Category: "people"},
		{Category: "feeds"},
		{Search: "refactor"},
		{Search: "Promo"}, // 搜索词可跨归档检出联系人，但侧栏 custom_folders / archived 保持原口径
	}

	for idx, q := range queries {
		got, err := st.QueryTGThreadsView("sender", q)
		if err != nil {
			t.Fatalf("case #%d QueryTGThreadsView(sender) error: %v", idx, err)
		}
		wantSenders, wantTotal, wantCat, err := st.ListSenderThreadsWithCounts(q)
		if err != nil {
			t.Fatalf("case #%d ListSenderThreadsWithCounts error: %v", idx, err)
		}
		wantOTP, _ := st.GetOTPBotSummary(q.AccountID)
		wantArch, _ := st.GetArchivedSummary(q.AccountID)
		wantFolders, _ := st.ListTGCustomFoldersForAccount(q.AccountID)

		if got.Total != wantTotal || !reflect.DeepEqual(got.Senders, wantSenders) {
			t.Fatalf("case #%d senders mismatch:\ngot =(%d) %+v\nwant=(%d) %+v", idx, got.Total, got.Senders, wantTotal, wantSenders)
		}
		if got.CategoryCounts != wantCat {
			t.Fatalf("case #%d category_counts mismatch: got=%+v want=%+v", idx, got.CategoryCounts, wantCat)
		}
		if !reflect.DeepEqual(got.OTPBot, wantOTP) {
			t.Fatalf("case #%d otp_bot mismatch: got=%+v want=%+v", idx, got.OTPBot, wantOTP)
		}
		if got.Archived != wantArch {
			t.Fatalf("case #%d archived mismatch: got=%+v want=%+v", idx, got.Archived, wantArch)
		}
		if !reflect.DeepEqual(got.CustomFolders, wantFolders) {
			t.Fatalf("case #%d custom_folders mismatch:\ngot =%+v\nwant=%+v", idx, got.CustomFolders, wantFolders)
		}
	}

	chBundle, err := st.QueryTGThreadsView("channel", ThreadQuery{AccountID: accA.ID, Filter: "unread"})
	if err != nil {
		t.Fatalf("QueryTGThreadsView(channel) error: %v", err)
	}
	wantCh, _ := st.ListChannelThreads("unread", "")
	wantOTP, _ := st.GetOTPBotSummary(accA.ID)
	if !reflect.DeepEqual(chBundle.Channels, wantCh) || !reflect.DeepEqual(chBundle.OTPBot, wantOTP) {
		t.Fatalf("channel bundle mismatch: got=%+v", chBundle)
	}
}

func TestQueryTGThreadsViewPaginationOver160(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "tg_pagination.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:    "owner@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secretpassword",
	})
	if err != nil {
		t.Fatal(err)
	}

	baseTime := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	const totalSenders = 210
	var uid uint32 = 1

	for i := 1; i <= totalSenders; i++ {
		addr := fmt.Sprintf("contact-%03d@sender.example", i)
		if _, _, err := st.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         uid,
			FromName:    fmt.Sprintf("Contact %03d", i),
			FromAddress: addr,
			ToAddress:   "owner@example.com",
			Subject:     fmt.Sprintf("Hello from %03d", i),
			TextBody:    "Initial thread message",
			ReceivedAt:  baseTime.Add(time.Duration(i) * time.Minute),
			IsRead:      i%3 != 0,
		}); err != nil {
			t.Fatalf("SaveMessage #%d failed: %v", i, err)
		}
		uid++
	}

	// 为第 210 号联系人额外灌入 94 封历史邮件（共 95 封），验证对话流每页 40 封多页上滑不重不漏
	heavySender := "contact-210@sender.example"
	for m := 1; m <= 94; m++ {
		if _, _, err := st.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         uid,
			FromName:    "Contact 210",
			FromAddress: heavySender,
			ToAddress:   "owner@example.com",
			Subject:     fmt.Sprintf("History #%02d", m),
			TextBody:    fmt.Sprintf("Body #%02d", m),
			ReceivedAt:  baseTime.Add(time.Duration(totalSenders+m) * time.Minute),
			IsRead:      true,
		}); err != nil {
			t.Fatalf("SaveMessage heavy #%d failed: %v", m, err)
		}
		uid++
	}

	page1, err := st.QueryTGThreadsView("sender", ThreadQuery{Limit: 160, Offset: 0})
	if err != nil {
		t.Fatalf("page1 QueryTGThreadsView failed: %v", err)
	}
	if page1.Total != totalSenders || len(page1.Senders) != 160 {
		t.Fatalf("unexpected page1 count: total=%d len=%d", page1.Total, len(page1.Senders))
	}

	page2, err := st.QueryTGThreadsView("sender", ThreadQuery{Limit: 160, Offset: 160})
	if err != nil {
		t.Fatalf("page2 QueryTGThreadsView failed: %v", err)
	}
	if page2.Total != totalSenders || len(page2.Senders) != 50 {
		t.Fatalf("unexpected page2 count: total=%d len=%d", page2.Total, len(page2.Senders))
	}

	seenSenders := make(map[string]struct{}, totalSenders)
	for _, s := range append(append([]SenderThread{}, page1.Senders...), page2.Senders...) {
		if _, dup := seenSenders[s.SenderKey]; dup {
			t.Fatalf("duplicate sender across pages: %s", s.SenderKey)
		}
		seenSenders[s.SenderKey] = struct{}{}
	}
	if len(seenSenders) != totalSenders {
		t.Fatalf("merged senders mismatch: got %d want %d", len(seenSenders), totalSenders)
	}

	// 验证单会话 95 封邮件分 3 页（40 + 40 + 15）按时间倒序无重无漏
	var allChatMsgs []ChatBubbleMessage
	for offset := 0; offset < 95; offset += 40 {
		items, total, err := st.ListChatMessages(ChatMessageQuery{
			SenderKey: heavySender,
			Limit:     40,
			Offset:    offset,
		})
		if err != nil {
			t.Fatalf("ListChatMessages offset=%d failed: %v", offset, err)
		}
		if total != 95 {
			t.Fatalf("unexpected total messages: got %d want 95", total)
		}
		allChatMsgs = append(allChatMsgs, items...)
	}
	if len(allChatMsgs) != 95 {
		t.Fatalf("merged chat messages count mismatch: got %d want 95", len(allChatMsgs))
	}
	seenMsgIDs := make(map[int64]struct{}, 95)
	for i, m := range allChatMsgs {
		if _, dup := seenMsgIDs[m.ID]; dup {
			t.Fatalf("duplicate message ID %d", m.ID)
		}
		seenMsgIDs[m.ID] = struct{}{}
		if i > 0 && allChatMsgs[i-1].ReceivedAt.Before(m.ReceivedAt) {
			t.Fatalf("chat messages out of descending order at index %d", i)
		}
	}
}

func TestSenderAliasAndCrossAccountIDsPreserved(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "tg_alias_scope.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	accA, err := st.CreateAccount(AccountInput{
		Email:       "alpha@example.com",
		DisplayName: "工作主箱",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "secretpassword",
	})
	if err != nil {
		t.Fatal(err)
	}
	accB, err := st.CreateAccount(AccountInput{
		Email:       "beta@example.com",
		DisplayName: "个人副箱",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "secretpassword",
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   accA.ID,
		UID:         1,
		FromName:    "",
		FromAddress: "peer@foxmail.com",
		ToAddress:   accA.Email,
		Subject:     "Hello A",
		TextBody:    "Message in A",
		ReceivedAt:  now.Add(-2 * time.Minute),
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   accB.ID,
		UID:         2,
		FromName:    "",
		FromAddress: "peer@foxmail.com",
		ToAddress:   accB.Email,
		Subject:     "Hello B",
		TextBody:    "Message in B",
		ReceivedAt:  now.Add(-1 * time.Minute),
	}); err != nil {
		t.Fatal(err)
	}

	// 1. 单账号查询时，跨邮箱联系人的 AccountIDs 仍应保留全部关联账号 [accA.ID, accB.ID]
	scopedA, err := st.QueryTGThreadsView("sender", ThreadQuery{AccountID: accA.ID, Limit: 50})
	if err != nil {
		t.Fatalf("scopedA query failed: %v", err)
	}
	if len(scopedA.Senders) != 1 {
		t.Fatalf("expected 1 sender in accA, got %d", len(scopedA.Senders))
	}
	wantIDs := []int64{accA.ID, accB.ID}
	if !reflect.DeepEqual(scopedA.Senders[0].AccountIDs, wantIDs) {
		t.Fatalf("expected full cross-account IDs %v under scoped query, got %v", wantIDs, scopedA.Senders[0].AccountIDs)
	}
	if scopedA.Senders[0].AccountCount != len(wantIDs) {
		t.Fatalf("expected hydrated AccountCount=%d under scoped query, got %d", len(wantIDs), scopedA.Senders[0].AccountCount)
	}
	if scopedA.Senders[0].SenderName != "peer@foxmail.com" || scopedA.Senders[0].CustomName != "" {
		t.Fatalf("unexpected default name before alias: name=%q custom=%q", scopedA.Senders[0].SenderName, scopedA.Senders[0].CustomName)
	}

	// 2. 设置自定义备注名后：SenderName 与 CustomName 生效，且可用备注名搜索命中
	saved, err := st.UpdateSenderAlias("peer@foxmail.com", "  设计合作方\n老王  ")
	if err != nil {
		t.Fatalf("UpdateSenderAlias failed: %v", err)
	}
	if saved != "设计合作方 老王" {
		t.Fatalf("unexpected normalized alias: %q", saved)
	}
	bySearch, err := st.QueryTGThreadsView("sender", ThreadQuery{Search: "老王", Limit: 50})
	if err != nil {
		t.Fatalf("search by alias failed: %v", err)
	}
	if len(bySearch.Senders) != 1 || bySearch.Senders[0].SenderName != "设计合作方 老王" || bySearch.Senders[0].CustomName != "设计合作方 老王" {
		t.Fatalf("expected alias hit in search, got %+v", bySearch.Senders)
	}

	// 3. 清空备注后自动恢复原始发件人名称
	if _, err := st.UpdateSenderAlias("peer@foxmail.com", "   "); err != nil {
		t.Fatalf("clear alias failed: %v", err)
	}
	afterClear, err := st.QueryTGThreadsView("sender", ThreadQuery{Limit: 50})
	if err != nil {
		t.Fatalf("query after clear failed: %v", err)
	}
	if len(afterClear.Senders) != 1 || afterClear.Senders[0].SenderName != "peer@foxmail.com" || afterClear.Senders[0].CustomName != "" {
		t.Fatalf("expected restored original name, got %+v", afterClear.Senders)
	}

	// 4. 官方反馈 Bot 禁止修改备注名
	if _, err := st.UpdateSenderAlias("feedback@maillite.dev", "自定义"); err == nil {
		t.Fatalf("expected error when setting alias for official feedback bot")
	}
}

func TestNormalizeSenderAliasAndResolveOriginalName(t *testing.T) {
	// 1. NormalizeSenderAlias 应过滤控制字符与 Bidi 双向控制符，并保留换行/制表符转空格与长度截断
	cases := []struct {
		in   string
		want string
	}{
		{"  设计合作方\n老王\tA  ", "设计合作方 老王 A"},
		{"Alice\x00\x07\x1b\x7fBob", "AliceBob"},
		{"Safe\u202A\u202B\u202C\u202D\u202EName", "SafeName"},
		{"Iso\u2066\u2067\u2068\u2069Label", "IsoLabel"},
		{"\u202E\x00\x1f  ", ""},
	}
	for _, tc := range cases {
		if got := NormalizeSenderAlias(tc.in); got != tc.want {
			t.Fatalf("NormalizeSenderAlias(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "tg_resolve_name.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:    "owner@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secretpassword",
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	// 旧入站邮件：原名 "Alice Old"
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         1,
		FromName:    "Alice Old",
		FromAddress: "alice@example.com",
		ToAddress:   acc.Email,
		Subject:     "First",
		ReceivedAt:  now.Add(-3 * time.Minute),
	}); err != nil {
		t.Fatal(err)
	}
	// 最新有效入站邮件：原名 "Alice Latest"
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         2,
		FromName:    "  Alice Latest  ",
		FromAddress: "alice@example.com",
		ToAddress:   acc.Email,
		Subject:     "Second",
		ReceivedAt:  now.Add(-2 * time.Minute),
	}); err != nil {
		t.Fatal(err)
	}
	// 随后有一封我方出站回复（不应覆盖对方原名）
	if _, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		FromName:    "Me",
		FromAddress: acc.Email,
		ToAddress:   "alice@example.com",
		Subject:     "Re: Second",
		ReceivedAt:  now.Add(-1 * time.Minute),
	}); err != nil {
		t.Fatal(err)
	}
	// 一封已删除的更新入站邮件（不应被选用）
	delID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         3,
		FromName:    "Alice Deleted",
		FromAddress: "alice@example.com",
		ToAddress:   acc.Email,
		Subject:     "Deleted",
		ReceivedAt:  now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.SoftDeleteMessages([]int64{delID}); err != nil {
		t.Fatal(err)
	}

	if got := st.ResolveSenderOriginalName("ALICE@EXAMPLE.COM"); got != "Alice Latest" {
		t.Fatalf("ResolveSenderOriginalName mismatch: got %q want %q", got, "Alice Latest")
	}
	if got := st.ResolveSenderOriginalName("unknown@example.com"); got != "" {
		t.Fatalf("expected empty original name for unknown sender, got %q", got)
	}
}

func TestListChatMessagesResolvesReplyToPreview(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "tg_reply_preview.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:       "me@example.com",
		DisplayName: "我",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "secretpassword",
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	// 1. 原邮件（带一张非内联图片附件与一张内联 cid 图片）
	rootID, _, err := st.SaveMessage(MessageInsert{
		AccountID:      acc.ID,
		UID:            101,
		MessageID:      "<root-1@partner.test>",
		FromName:       "HF",
		FromAddress:    "hf@partner.test",
		ToAddress:      acc.Email,
		Subject:        "[v1.3.3] 图片把气泡撑得很高",
		Snippet:        "左边是现在的版本，图片直接把气泡撑得很高",
		TextBody:       "左边是现在的版本，图片直接把气泡撑得很高",
		ReceivedAt:     now.Add(-40 * time.Minute),
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "2", Filename: "screenshot.png", ContentType: "image/png", Size: 27200, IsInline: false},
			{PartID: "3", Filename: "cid.png", ContentType: "image/png", Size: 1200, IsInline: true, ContentID: "cid-1"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// 2. 我发出的回复（带腾讯企业邮改写风格的 <HEX>+ 前缀 MessageID）
	outSummary, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		MessageID:   "9a8b7c6d+reply-2@example.com",
		FromName:    acc.DisplayName,
		FromAddress: acc.Email,
		ToAddress:   "hf@partner.test",
		Subject:     "Re: [v1.3.3] 图片把气泡撑得很高",
		InReplyTo:   "<root-1@partner.test>",
		References:  "<root-1@partner.test>",
		Snippet:     "第二个是哪个没改到嘛？",
		TextBody:    "第二个是哪个没改到嘛？",
		ReceivedAt:  now.Add(-20 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}

	// 3. 对方回复我（仅通过 References 末尾指向原始未加前缀的 reply-2@example.com）
	inReplyID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         102,
		MessageID:   "<reply-3@partner.test>",
		FromName:    "HF",
		FromAddress: "hf@partner.test",
		ToAddress:   acc.Email,
		Subject:     "Re: [v1.3.3] 图片把气泡撑得很高",
		References:  "<root-1@partner.test> <reply-2@example.com>",
		Snippet:     "就是设置页那个多图网格预览",
		TextBody:    "就是设置页那个多图网格预览",
		ReceivedAt:  now.Add(-10 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}

	// 4. 自引用异常数据防护（InReplyTo 指向自身不得生成 ReplyToPreview）
	selfID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         103,
		MessageID:   "<self-loop@partner.test>",
		FromName:    "HF",
		FromAddress: "hf@partner.test",
		ToAddress:   acc.Email,
		Subject:     "独立新话题",
		InReplyTo:   "<self-loop@partner.test>",
		Snippet:     "新话题内容",
		ReceivedAt:  now.Add(-5 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}

	// 验证同页全量拉取：双向回复均精准解析出 ReplyToPreview
	allItems, total, err := st.ListChatMessages(ChatMessageQuery{
		SenderKey: "hf@partner.test",
		Limit:     20,
	})
	if err != nil {
		t.Fatalf("ListChatMessages 失败: %v", err)
	}
	if total != 4 || len(allItems) != 4 {
		t.Fatalf("unexpected count: total=%d len=%d", total, len(allItems))
	}
	byID := make(map[int64]ChatBubbleMessage, len(allItems))
	for _, it := range allItems {
		byID[it.ID] = it
	}

	if byID[rootID].ReplyToPreview != nil {
		t.Fatalf("根邮件不应有 ReplyToPreview, got %+v", byID[rootID].ReplyToPreview)
	}
	outPrev := byID[outSummary.ID].ReplyToPreview
	if outPrev == nil || outPrev.ID != rootID || outPrev.FromName != "HF" {
		t.Fatalf("发件回复未命中原邮件: got %+v", outPrev)
	}
	if len(outPrev.Attachments) != 1 || outPrev.Attachments[0].Filename != "screenshot.png" {
		t.Fatalf("发件回复预览应仅携带非内联附件: got %+v", outPrev.Attachments)
	}
	inPrev := byID[inReplyID].ReplyToPreview
	if inPrev == nil || inPrev.ID != outSummary.ID || inPrev.Direction != "outbound" {
		t.Fatalf("收件回复应通过 References 倒序并兼容 <HEX>+ 前缀命中我方出站消息: got %+v", inPrev)
	}
	if byID[selfID].ReplyToPreview != nil {
		t.Fatalf("自引用消息不得生成 ReplyToPreview: got %+v", byID[selfID].ReplyToPreview)
	}

	// 验证跨分页解析：只拉取第 2 条（outSummary，Limit=1, Offset=2）时，rootID 不在当前页仍应查出原邮件与非内联图片附件
	pagedItems, _, err := st.ListChatMessages(ChatMessageQuery{
		SenderKey: "hf@partner.test",
		Limit:     1,
		Offset:    2,
	})
	if err != nil {
		t.Fatalf("跨分页 ListChatMessages 失败: %v", err)
	}
	if len(pagedItems) != 1 || pagedItems[0].ID != outSummary.ID {
		t.Fatalf("跨分页目标消息不符: got %+v", pagedItems)
	}
	crossPrev := pagedItems[0].ReplyToPreview
	if crossPrev == nil || crossPrev.ID != rootID {
		t.Fatalf("跨分页未解析出父邮件: got %+v", crossPrev)
	}
	if len(crossPrev.Attachments) != 1 || crossPrev.Attachments[0].Filename != "screenshot.png" {
		t.Fatalf("跨分页父邮件未附带非内联附件: got %+v", crossPrev.Attachments)
	}

	// 验证跨分页兼容腾讯企业邮 <HEX>+ 前缀（仅拉取 reply-3，outSummary 不在当前页）
	pagedIn, _, err := st.ListChatMessages(ChatMessageQuery{
		SenderKey: "hf@partner.test",
		Limit:     1,
		Offset:    1,
	})
	if err != nil {
		t.Fatalf("跨分页前缀兼容 ListChatMessages 失败: %v", err)
	}
	if len(pagedIn) != 1 || pagedIn[0].ID != inReplyID || pagedIn[0].ReplyToPreview == nil || pagedIn[0].ReplyToPreview.ID != outSummary.ID {
		t.Fatalf("跨分页未通过前缀剥离命中出站父邮件: got %+v", pagedIn)
	}
}

func TestTelegramViewIsolatesSpamPromoWhileKeepingOTPFallback(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "tg_spam_isolation.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:    "user@example.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "app-password-1234",
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC().Truncate(time.Second)

	// 1. INBOX 正常邮件
	_, _, err = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         101,
		MessageID:   "<inbox-1@partner.dev>",
		Subject:     "Sprint Sync",
		FromName:    "Partner",
		FromAddress: "alice@partner.dev",
		ToAddress:   acc.Email,
		ReceivedAt:  now.Add(-10 * time.Minute),
		TextBody:    "Normal inbox message",
		Direction:   "inbound",
		IsRead:      false,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 2. Sent 已发送往来邮件（Mailbox 非 INBOX，但 direction = outbound，必须保留）
	_, _, err = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent Messages",
		UID:         201,
		MessageID:   "<sent-1@example.com>",
		Subject:     "Re: Sprint Sync",
		FromName:    "User",
		FromAddress: acc.Email,
		ToAddress:   "alice@partner.dev",
		ReceivedAt:  now.Add(-8 * time.Minute),
		TextBody:    "Outbound reply",
		Direction:   "outbound",
		IsRead:      true,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 3. Spam 中的验证码邮件（跨箱接码兜底，必须保留）
	_, _, err = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "[Gmail]/Spam",
		UID:         301,
		MessageID:   "<spam-otp@service.io>",
		Subject:     "Login code 618204",
		FromName:    "Service Auth",
		FromAddress: "auth@service.io",
		ToAddress:   acc.Email,
		ReceivedAt:  now.Add(-5 * time.Minute),
		TextBody:    "Your code is 618204",
		OTPCode:     "618204",
		Direction:   "inbound",
		IsRead:      false,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 4. Junk 中的纯推广垃圾邮件（无 OTP/验证链接/星标，默认主视图必须隔离）
	_, _, err = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Junk",
		UID:         401,
		MessageID:   "<junk-ad@spammer.biz>",
		Subject:     "90% OFF Cheap Casino Deal",
		FromName:    "Spammer Ad",
		FromAddress: "promo@spammer.biz",
		ToAddress:   acc.Email,
		ReceivedAt:  now.Add(-1 * time.Minute),
		TextBody:    "Pure spam advertisement",
		Direction:   "inbound",
		IsRead:      false,
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "Account Scope",
		AccountIDs: []int64{acc.ID},
	}); err != nil {
		t.Fatal(err)
	}

	// 验证联系人聚合视图与自定义文件夹计数（不含纯垃圾邮件）
	senderBundle, err := st.QueryTGThreadsView("sender", ThreadQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if senderBundle.Total != 2 || len(senderBundle.Senders) != 2 {
		t.Fatalf("期望 2 个有效会话 (alice + auth)，实际 total=%d, senders=%+v", senderBundle.Total, senderBundle.Senders)
	}
	for _, s := range senderBundle.Senders {
		if s.SenderKey == "promo@spammer.biz" {
			t.Fatalf("纯垃圾邮件不应混入默认会话列表: %+v", s)
		}
		if s.SenderKey == "alice@partner.dev" && s.TotalCount != 2 {
			t.Fatalf("alice 会话应包含收发共 2 封邮件，实际: %+v", s)
		}
	}
	if len(senderBundle.CustomFolders) != 1 || senderBundle.CustomFolders[0].ThreadCount != 2 || senderBundle.CustomFolders[0].UnreadCount != 2 {
		t.Fatalf("自定义文件夹计数不应被纯垃圾邮件虚增: %+v", senderBundle.CustomFolders)
	}

	// 验证携带搜索词时侧栏自定义文件夹计数与无搜索词严格一致，且搜索列表可命中垃圾箱邮件
	searchBundle, err := st.QueryTGThreadsView("sender", ThreadQuery{Search: "Casino", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if searchBundle.Total != 1 || searchBundle.Senders[0].SenderKey != "promo@spammer.biz" {
		t.Fatalf("全局搜索应能搜出垃圾箱邮件: %+v", searchBundle.Senders)
	}
	if len(searchBundle.CustomFolders) != 1 || searchBundle.CustomFolders[0].ThreadCount != 2 || searchBundle.CustomFolders[0].UnreadCount != 2 {
		t.Fatalf("搜索态侧栏文件夹统计与默认态不一致: %+v", searchBundle.CustomFolders)
	}

	// 验证 /tg 垃圾箱筛选：展示被默认视图隔离的普通垃圾邮件，同时保留跨箱验证码，且不混入普通收件箱联系人
	spamBundle, err := st.QueryTGThreadsView("sender", ThreadQuery{Filter: "spam", Limit: 50})
	if err != nil {
		t.Fatalf("垃圾箱筛选查询失败: %v", err)
	}
	if spamBundle.Total != 2 || len(spamBundle.Senders) != 2 {
		t.Fatalf("垃圾箱筛选应返回 2 个联系人会话，实际 total=%d, senders=%+v", spamBundle.Total, spamBundle.Senders)
	}
	spamCounts := make(map[string]int, len(spamBundle.Senders))
	for _, s := range spamBundle.Senders {
		spamCounts[s.SenderKey] = s.TotalCount
	}
	if spamCounts["promo@spammer.biz"] != 1 || spamCounts["auth@service.io"] != 1 {
		t.Fatalf("垃圾箱筛选会话计数异常: %+v", spamCounts)
	}
	if spamBundle.OTPBot.TotalCount != 1 {
		t.Fatalf("垃圾箱筛选不应污染侧栏 OTP 统计: %+v", spamBundle.OTPBot)
	}
	spamMsgs, spamTotal, err := st.ListChatMessages(ChatMessageQuery{
		SenderKey: "promo@spammer.biz",
		Filter:    "spam",
		Limit:     50,
	})
	if err != nil || spamTotal != 1 || len(spamMsgs) != 1 || spamMsgs[0].Subject != "90% OFF Cheap Casino Deal" {
		t.Fatalf("垃圾箱会话消息流应只见垃圾邮件: total=%d len=%d err=%v", spamTotal, len(spamMsgs), err)
	}
	allMsgs, allTotal, err := st.ListChatMessages(ChatMessageQuery{
		SenderKey: "alice@partner.dev",
		Filter:    "spam",
		Limit:     50,
	})
	if err != nil || allTotal != 0 || len(allMsgs) != 0 {
		t.Fatalf("普通联系人不应出现在垃圾箱消息流中: total=%d len=%d err=%v", allTotal, len(allMsgs), err)
	}

	// 验证邮箱频道聚合视图与频道内消息列表同样隔离纯垃圾邮件
	chBundle, err := st.QueryTGThreadsView("channel", ThreadQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(chBundle.Channels) != 1 || chBundle.Channels[0].TotalCount != 3 || chBundle.Channels[0].UnreadCount != 2 {
		t.Fatalf("频道视图应统计 3 封有效邮件与 2 封未读（排除纯垃圾邮件），实际: %+v", chBundle.Channels)
	}
	chMsgs, chTotal, err := st.ListChatMessages(ChatMessageQuery{AccountID: acc.ID, Limit: 50})
	if err != nil || chTotal != 3 || len(chMsgs) != 3 {
		t.Fatalf("频道消息流数量应与频道卡片 TotalCount=3 对齐: total=%d, len=%d, err=%v", chTotal, len(chMsgs), err)
	}
}

func TestClassicContactFolderAndBlockSender(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "classic_contact_block.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:       "me@example.com",
		DisplayName: "主号",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "secretpassword",
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         1,
		FromName:    "Read Frog",
		FromAddress: "updates@mail.readfrog.app",
		ToAddress:   acc.Email,
		Subject:     "Release #1",
		TextBody:    "First update",
		ReceivedAt:  now.Add(-3 * time.Minute),
		IsRead:      false,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent",
		MessageID:   "<out-rf-1@example.com>",
		FromName:    "Me",
		FromAddress: acc.Email,
		ToAddress:   "updates@mail.readfrog.app",
		Subject:     "Re: Release #1",
		TextBody:    "Nice release!",
		ReceivedAt:  now.Add(-2 * time.Minute),
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         2,
		FromName:    "Noisy Promo",
		FromAddress: "ads@noisy.shop",
		ToAddress:   acc.Email,
		Subject:     "Flash Sale 90% OFF",
		TextBody:    "Buy now",
		ReceivedAt:  now.Add(-1 * time.Minute),
		IsRead:      false,
	}); err != nil {
		t.Fatal(err)
	}

	// 1. 按 sender_key 查询该联系人全部往来邮件（含收发）
	rfMsgs, rfTotal, err := st.ListMessages(MessageQuery{
		SenderKey: "updates@mail.readfrog.app",
		Limit:     20,
	})
	if err != nil || rfTotal != 2 || len(rfMsgs) != 2 {
		t.Fatalf("按联系人查询应返回收发共 2 封邮件: total=%d len=%d err=%v", rfTotal, len(rfMsgs), err)
	}
	if rfMsgs[0].SenderKey != "updates@mail.readfrog.app" {
		t.Fatalf("MessageSummary 应携带权威 SenderKey, got=%q", rfMsgs[0].SenderKey)
	}

	// 2. 按自定义文件夹（域名规则 + 指定联系人）查询经典三栏邮件流
	folder, err := st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:     "阅读工具",
		Icon:     "folder",
		Color:    "blue",
		Patterns: []string{"*@*.readfrog.app"},
	})
	if err != nil {
		t.Fatal(err)
	}
	folderMsgs, folderTotal, err := st.ListMessages(MessageQuery{
		FolderID: folder.ID,
		Limit:    20,
	})
	if err != nil || folderTotal != 2 || len(folderMsgs) != 2 {
		t.Fatalf("按自定义文件夹查询应命中 2 封往来邮件: total=%d len=%d err=%v", folderTotal, len(folderMsgs), err)
	}

	// 3. 屏蔽发件人后：主收件箱、未读统计、TG 列表均自动隐藏，垃圾邮件箱可见并带 SenderBlocked 标记
	if err := st.UpdateSenderPref("ads@noisy.shop", "block"); err != nil {
		t.Fatalf("block 失败: %v", err)
	}
	if !st.IsSenderBlocked("ads@noisy.shop") {
		t.Fatalf("IsSenderBlocked 应返回 true")
	}

	inboxMsgs, inboxTotal, err := st.ListMessages(MessageQuery{Filter: "all", Limit: 20})
	if err != nil || inboxTotal != 1 || len(inboxMsgs) != 1 || inboxMsgs[0].FromAddress != "updates@mail.readfrog.app" {
		t.Fatalf("屏蔽后主收件箱应仅剩 1 封 Read Frog: total=%d items=%+v err=%v", inboxTotal, inboxMsgs, err)
	}

	spamMsgs, spamTotal, err := st.ListMessages(MessageQuery{Filter: "spam", Limit: 20})
	if err != nil || spamTotal != 1 || len(spamMsgs) != 1 || !spamMsgs[0].SenderBlocked {
		t.Fatalf("屏蔽发件人邮件应落入垃圾箱并标记 SenderBlocked=true: total=%d items=%+v err=%v", spamTotal, spamMsgs, err)
	}

	counts, err := st.GetOverviewCounts()
	if err != nil {
		t.Fatal(err)
	}
	if counts.Total != 1 || counts.Unread != 1 || counts.Spam != 1 || counts.SpamUnread != 1 {
		t.Fatalf("屏蔽后的概览计数不符预期: %+v", counts)
	}

	tgBundle, err := st.QueryTGThreadsView("sender", ThreadQuery{Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	if tgBundle.Total != 1 || tgBundle.Senders[0].SenderKey != "updates@mail.readfrog.app" {
		t.Fatalf("屏蔽后 TG 默认列表应自动隐藏被屏蔽发件人: total=%d senders=%+v", tgBundle.Total, tgBundle.Senders)
	}

	// 4. 取消屏蔽后立即恢复回主收件箱
	if err := st.UpdateSenderPref("ads@noisy.shop", "unblock"); err != nil {
		t.Fatalf("unblock 失败: %v", err)
	}
	if st.IsSenderBlocked("ads@noisy.shop") {
		t.Fatalf("unblock 后 IsSenderBlocked 应为 false")
	}
	inboxAfter, totalAfter, err := st.ListMessages(MessageQuery{Filter: "all", Limit: 20})
	if err != nil || totalAfter != 2 || len(inboxAfter) != 2 {
		t.Fatalf("取消屏蔽后主收件箱应恢复为 2 封邮件: total=%d len=%d err=%v", totalAfter, len(inboxAfter), err)
	}
}

func TestTGSpamNormalizationChannelSearchAndArchivedBlockedVisibility(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "tg_spam_edge.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	accSpam, err := st.CreateAccount(AccountInput{
		Email:       "spam-box@example.com",
		DisplayName: "含垃圾箱账号",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "secret123",
	})
	if err != nil {
		t.Fatal(err)
	}
	accClean, err := st.CreateAccount(AccountInput{
		Email:       "clean-box@example.com",
		DisplayName: "干净账号",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "secret123",
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	// accSpam：1 封正常收件箱邮件（含关键字 "KEYWORDXYZ"），1 封 Spam 邮件（含关键字 "KEYWORDXYZ"），1 封被同时归档+屏蔽发件人的未读邮件
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   accSpam.ID,
		Mailbox:     "INBOX",
		UID:         1,
		FromName:    "Normal Friend",
		FromAddress: "friend@good.dev",
		ToAddress:   accSpam.Email,
		Subject:     "Normal KEYWORDXYZ message",
		TextBody:    "normal inbox KEYWORDXYZ",
		ReceivedAt:  now.Add(-5 * time.Minute),
		IsRead:      true,
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   accSpam.ID,
		Mailbox:     "Spam",
		UID:         2,
		FromName:    "Spammer",
		FromAddress: "promo@junk.biz",
		ToAddress:   accSpam.Email,
		Subject:     "Junk KEYWORDXYZ promo",
		TextBody:    "spam body KEYWORDXYZ",
		ReceivedAt:  now.Add(-4 * time.Minute),
		IsRead:      false,
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   accSpam.ID,
		Mailbox:     "INBOX",
		UID:         3,
		FromName:    "Ghost Blocked",
		FromAddress: "ghost@blocked.biz",
		ToAddress:   accSpam.Email,
		Subject:     "Archived and blocked unread",
		TextBody:    "should remain visible in spam view",
		ReceivedAt:  now.Add(-3 * time.Minute),
		IsRead:      false,
	}); err != nil {
		t.Fatal(err)
	}
	// accClean：只有正常收件箱邮件（含关键字 "KEYWORDXYZ"），没有任何垃圾邮件
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   accClean.ID,
		Mailbox:     "INBOX",
		UID:         1,
		FromName:    "Clean Sender",
		FromAddress: "clean@good.dev",
		ToAddress:   accClean.Email,
		Subject:     "Clean KEYWORDXYZ mail",
		TextBody:    "clean body KEYWORDXYZ",
		ReceivedAt:  now.Add(-2 * time.Minute),
		IsRead:      false,
	}); err != nil {
		t.Fatal(err)
	}

	// 将 ghost@blocked.biz 同时设为已归档 + 已屏蔽
	if err := st.UpdateSenderPref("ghost@blocked.biz", "archive"); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateSenderPref("ghost@blocked.biz", "block"); err != nil {
		t.Fatal(err)
	}

	// 1. ListChatMessages 传入大写/带空白 Filter=" SPAM " 必须生效，普通发件人返回 0 条且不穿透回退
	upperSpamNormal, totalNormal, err := st.ListChatMessages(ChatMessageQuery{
		SenderKey: "friend@good.dev",
		Filter:    " SPAM ",
		Limit:     20,
	})
	if err != nil || totalNormal != 0 || len(upperSpamNormal) != 0 {
		t.Fatalf("Filter=\" SPAM \" 不应返回普通收件箱邮件: total=%d len=%d err=%v", totalNormal, len(upperSpamNormal), err)
	}
	upperSpamHit, totalHit, err := st.ListChatMessages(ChatMessageQuery{
		SenderKey: "promo@junk.biz",
		Filter:    "SPAM",
		Limit:     20,
	})
	if err != nil || totalHit != 1 || len(upperSpamHit) != 1 || upperSpamHit[0].Subject != "Junk KEYWORDXYZ promo" {
		t.Fatalf("Filter=\"SPAM\" 应精确命中垃圾邮件: total=%d len=%d err=%v", totalHit, len(upperSpamHit), err)
	}

	// 2. mode=channel & filter=spam & search=KEYWORDXYZ：仅返回有命中垃圾邮件的 accSpam（1 条），不混入正常邮件，也不返回无垃圾邮件的 accClean
	chBundle, err := st.QueryTGThreadsView("channel", ThreadQuery{
		Filter: "SPAM",
		Search: "KEYWORDXYZ",
	})
	if err != nil {
		t.Fatalf("channel spam+search 查询失败: %v", err)
	}
	if len(chBundle.Channels) != 1 || chBundle.Channels[0].AccountID != accSpam.ID || chBundle.Channels[0].TotalCount != 1 {
		t.Fatalf("channel filter=spam&search 应仅返回含命中垃圾邮件的频道: %+v", chBundle.Channels)
	}

	// 无搜索词时 mode=channel & filter=spam 同样应过滤掉 TotalCount==0 的 accClean
	chSpamNoSearch, err := st.ListChannelThreads("spam", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(chSpamNoSearch) != 1 || chSpamNoSearch[0].AccountID != accSpam.ID || chSpamNoSearch[0].TotalCount != 2 {
		t.Fatalf("channel filter=spam 应仅返回有垃圾邮件的频道(2封): %+v", chSpamNoSearch)
	}

	// 3. 已归档 + 已屏蔽发件人在垃圾箱视图可见（消除幽灵未读），在主视图与归档夹仍隐藏
	spamSenderBundle, err := st.QueryTGThreadsView("sender", ThreadQuery{Filter: "spam", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	foundGhost := false
	for _, s := range spamSenderBundle.Senders {
		if s.SenderKey == "ghost@blocked.biz" && s.IsArchived && s.IsBlocked && s.UnreadCount == 1 {
			foundGhost = true
		}
	}
	if !foundGhost {
		t.Fatalf("同时已归档+已屏蔽的发件人必须在垃圾箱视图可见: senders=%+v", spamSenderBundle.Senders)
	}

	mainBundle, err := st.QueryTGThreadsView("sender", ThreadQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range mainBundle.Senders {
		if s.SenderKey == "ghost@blocked.biz" {
			t.Fatalf("已屏蔽发件人不应出现在主视图: %+v", s)
		}
	}
	archBundle, err := st.QueryTGThreadsView("sender", ThreadQuery{Archived: true, Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range archBundle.Senders {
		if s.SenderKey == "ghost@blocked.biz" {
			t.Fatalf("已屏蔽发件人不应出现在普通归档夹: %+v", s)
		}
	}
}

func TestUnreadOTPPartialIndexInitialized(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "unread_otp_index.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	var indexSQL string
	if err := st.readDB.QueryRow(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_messages_unread_otp'`).Scan(&indexSQL); err != nil {
		t.Fatalf("未读验证码部分索引未创建: %v", err)
	}
	upperSQL := strings.ToUpper(indexSQL)
	if !strings.Contains(upperSQL, "WHERE") || !strings.Contains(upperSQL, "OTP_CODE != ''") || !strings.Contains(upperSQL, "IS_READ = 0") {
		t.Fatalf("未读验证码索引应为部分索引，实际 SQL: %s", indexSQL)
	}
}

func TestSenderAndChannelThreadsKeepLatestDisplayFieldsWithFreshOTPFallback(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "tg_latest_otp.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:    "latest@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secretpassword",
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         1,
		FromName:    "Login Bot",
		FromAddress: "login@example.com",
		ToAddress:   acc.Email,
		Subject:     "Your login code",
		Snippet:     "Code 654321",
		TextBody:    "login code 654321",
		OTPCode:     "654321",
		ReceivedAt:  now.Add(-5 * time.Minute),
		IsRead:      false,
	}); err != nil {
		t.Fatal(err)
	}
	outMsg, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		FromAddress: acc.Email,
		ToAddress:   "login@example.com",
		Subject:     "Re: Your login code",
		Snippet:     "latest reply snippet",
		TextBody:    "latest reply body",
		ReceivedAt:  now.Add(-1 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}
	outboundID := outMsg.ID

	threads, total, _, err := st.ListSenderThreadsWithCounts(ThreadQuery{AccountID: acc.ID, Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	if total != 1 || len(threads) != 1 {
		t.Fatalf("sender threads = total %d len %d, want 1", total, len(threads))
	}
	th := threads[0]
	if th.LastMessageID != outboundID || th.LastSubject != "Re: Your login code" || th.LastSnippet != "latest reply snippet" || th.LastOTPCode != "654321" {
		t.Fatalf("sender latest fields/OTP fallback mismatch: %+v", th)
	}

	channels, err := st.ListChannelThreads("", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(channels) != 1 {
		t.Fatalf("channels len = %d, want 1", len(channels))
	}
	ch := channels[0]
	if ch.LastMessageID != outboundID || ch.LastSubject != "Re: Your login code" || ch.LastSnippet != "latest reply snippet" || ch.LastOTPCode != "654321" {
		t.Fatalf("channel latest fields/OTP fallback mismatch: %+v", ch)
	}
}

func TestLatestKeyTieBreaksByIdDescOnSameReceivedAt(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "tg_latest_tie.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	accA, err := st.CreateAccount(AccountInput{
		Email:    "tie-a@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secretpassword",
	})
	if err != nil {
		t.Fatal(err)
	}
	accB, err := st.CreateAccount(AccountInput{
		Email:    "tie-b@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secretpassword",
	})
	if err != nil {
		t.Fatal(err)
	}

	sameTS := time.Now().UTC().Truncate(time.Second).Add(-3 * time.Minute)
	var maxSenderID, maxChannelID int64
	for i, acc := range []*Account{accA, accB} {
		var maxID int64
		for j := 1; j <= 3; j++ {
			msgID, _, saveErr := st.SaveMessage(MessageInsert{
				AccountID:   acc.ID,
				UID:         uint32(100 + i*10 + j),
				FromName:    "Tie Sender",
				FromAddress: "tie@example.com",
				ToAddress:   acc.Email,
				Subject:     fmt.Sprintf("same-ts-%d", j),
				Snippet:     fmt.Sprintf("snippet-%d", j),
				TextBody:    fmt.Sprintf("body-%d", j),
				ReceivedAt:  sameTS,
			})
			if saveErr != nil {
				t.Fatal(saveErr)
			}
			if msgID > maxID {
				maxID = msgID
			}
		}
		if i == 0 {
			maxSenderID = maxID
		}
		if maxID > maxChannelID {
			maxChannelID = maxID
		}
	}

	threads, total, _, err := st.ListSenderThreadsWithCounts(ThreadQuery{Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	if total != 1 || len(threads) != 1 {
		t.Fatalf("sender threads = total %d len %d, want 1", total, len(threads))
	}
	if threads[0].LastMessageID != maxChannelID || threads[0].LastSubject != "same-ts-3" {
		t.Fatalf("sender latest tie-break mismatch: got id=%d subject=%q, want id=%d subject=%q",
			threads[0].LastMessageID, threads[0].LastSubject, maxChannelID, "same-ts-3")
	}

	channels, err := st.ListChannelThreads("", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(channels) != 2 {
		t.Fatalf("channels len = %d, want 2", len(channels))
	}
	seen := 0
	for _, ch := range channels {
		if ch.AccountID == accA.ID {
			seen++
			if ch.LastMessageID != maxSenderID || ch.LastSubject != "same-ts-3" {
				t.Fatalf("channel A latest tie-break mismatch: got id=%d subject=%q, want id=%d subject=%q",
					ch.LastMessageID, ch.LastSubject, maxSenderID, "same-ts-3")
			}
		}
		if ch.AccountID == accB.ID {
			seen++
			if ch.LastMessageID != maxChannelID || ch.LastSubject != "same-ts-3" {
				t.Fatalf("channel B latest tie-break mismatch: got id=%d subject=%q, want id=%d subject=%q",
					ch.LastMessageID, ch.LastSubject, maxChannelID, "same-ts-3")
			}
		}
	}
	if seen != 2 {
		t.Fatalf("expected both accounts in channels, got %d matched", seen)
	}
}
