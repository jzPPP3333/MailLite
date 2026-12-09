package store

import (
	"fmt"
	"path/filepath"
	"reflect"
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
