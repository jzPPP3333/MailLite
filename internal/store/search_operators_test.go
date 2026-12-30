package store

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"mailbox-hub/internal/crypto"
)

func newSearchTestStore(t *testing.T) (*Store, *Account) {
	t.Helper()
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("初始化 Vault 失败: %v", err)
	}
	st, err := Open(filepath.Join(dir, "search.db"), vault)
	if err != nil {
		t.Fatalf("打开测试库失败: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	acc, err := st.CreateAccount(AccountInput{
		Email:       "search@example.com",
		DisplayName: "Search Test",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "password123",
	})
	if err != nil {
		t.Fatalf("创建测试账号失败: %v", err)
	}
	return st, acc
}

func mustSaveSearchMessage(t *testing.T, st *Store, in MessageInsert) int64 {
	t.Helper()
	id, _, err := st.SaveMessage(in)
	if err != nil {
		t.Fatalf("保存测试邮件失败: %v", err)
	}
	return id
}

func TestSearchOperatorsAndAttachmentsFTS(t *testing.T) {
	st, acc := newSearchTestStore(t)

	invoiceID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:   acc.ID,
		UID:         1001,
		Subject:     "Monthly invoice for January",
		FromName:    "Stripe Billing",
		FromAddress: "billing@stripe.com",
		ToAddress:   "search@example.com",
		CcAddress:   "finance@example.com",
		DeliveredTo: "alias@example.com",
		ReceivedAt:  time.Date(2026, 1, 15, 8, 0, 0, 0, time.UTC),
		TextBody:    "Your order-1234 is ready.",
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "2", Filename: "invoice_2026.pdf", ContentType: "application/pdf"},
		},
	})
	sheetID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:       acc.ID,
		UID:             1002,
		Subject:         "月度对账文件",
		FromName:        "财务助手",
		FromAddress:     "finance@vendor.cn",
		ToAddress:       "search@example.com",
		ReceivedAt:      time.Date(2026, 2, 3, 9, 30, 0, 0, time.UTC),
		TextBody:        "附件为结算单与发票，请查收。",
		OTPCode:         "778899",
		HasAttachments:  true,
		Attachments: []Attachment{
			{PartID: "2", Filename: "结算单明细.xlsx", ContentType: "application/vnd.ms-excel"},
		},
	})
	invoiceShortID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:      acc.ID,
		UID:            1003,
		Subject:        "报销凭证",
		FromName:       "报销系统",
		FromAddress:    "expense@vendor.cn",
		ToAddress:      "search@example.com",
		ReceivedAt:     time.Date(2026, 2, 4, 10, 0, 0, 0, time.UTC),
		TextBody:       "电子发票请查收。",
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "2", Filename: "发票.pdf", ContentType: "application/pdf"},
			{PartID: "3", Filename: "archive.gz", ContentType: "application/gzip"},
		},
	})
	contractID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:      acc.ID,
		UID:            1004,
		Subject:        "合同归档",
		FromName:       "法务部",
		FromAddress:    "legal@vendor.cn",
		ToAddress:      "search@example.com",
		ReceivedAt:     time.Date(2026, 2, 5, 11, 0, 0, 0, time.UTC),
		TextBody:       "请查收合同扫描件。",
		IsRead:         true,
		IsStarred:      true,
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "2", Filename: "合同扫描件.pdf", ContentType: "application/pdf"},
		},
	})
	inlineID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:      acc.ID,
		UID:            1005,
		Subject:        "内联图片不应进入附件搜索",
		FromName:       "Inline Sender",
		FromAddress:    "inline@vendor.cn",
		ToAddress:      "search@example.com",
		ReceivedAt:     time.Date(2026, 2, 6, 12, 0, 0, 0, time.UTC),
		TextBody:       "仅包含内联小图。",
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "2", Filename: "invoice_2026.pdf", ContentType: "image/png", IsInline: true},
			{PartID: "3", Filename: "发票_inline.png", ContentType: "image/png", IsInline: true},
		},
	})
	regexAttachmentID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:      acc.ID,
		UID:            1006,
		Subject:        "Regex attachment only",
		FromName:       "Automation",
		FromAddress:    "auto@vendor.cn",
		ToAddress:      "search@example.com",
		ReceivedAt:     time.Date(2026, 2, 7, 13, 0, 0, 0, time.UTC),
		TextBody:       "No matching body token here.",
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "2", Filename: "ORDER-2026.pdf", ContentType: "application/pdf"},
		},
	})
	redosID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:  acc.ID,
		UID:        1007,
		Subject:    "Long body",
		FromName:   "Long",
		FromAddress: "long@vendor.cn",
		ToAddress:  "search@example.com",
		ReceivedAt: time.Date(2026, 2, 8, 14, 0, 0, 0, time.UTC),
		TextBody:   strings.Repeat("a", 20000) + "!",
	})
	_ = inlineID

	assertSearchIDs := func(name, search string, want ...int64) {
		t.Helper()
		list, total, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: search, Limit: 50})
		if err != nil {
			t.Fatalf("%s: 搜索 %q 失败: %v", name, search, err)
		}
		if total != len(want) {
			gotIDs := make([]int64, 0, len(list))
			for _, item := range list {
				gotIDs = append(gotIDs, item.ID)
			}
			t.Fatalf("%s: 搜索 %q total=%d want=%d ids=%v wantIDs=%v", name, search, total, len(want), gotIDs, want)
		}
		got := make(map[int64]bool, len(list))
		for _, item := range list {
			got[item.ID] = true
		}
		for _, id := range want {
			if !got[id] {
				t.Fatalf("%s: 搜索 %q 缺少邮件 #%d，实际 ids=%v", name, search, id, list)
			}
		}
	}

	// >=3 字符走 attachments_fts trigram 索引，并排除 is_inline=1 的内联图片。
	assertSearchIDs("附件长文件名 FTS", "filename:invoice_2026.pdf", invoiceID)
	assertSearchIDs("中文长文件名 FTS", "filename:结算单明细", sheetID)
	// <3 字符走 LIKE 兜底，确保 2 字中文与短扩展名不漏搜且排除内联附件。
	assertSearchIDs("两字中文附件 LIKE", "filename:发票", invoiceShortID)
	assertSearchIDs("两字中文合同 LIKE", "filename:合同", contractID)
	assertSearchIDs("短扩展名 LIKE", "att:gz", invoiceShortID)
	// 自由词也并入附件索引/短词 LIKE，并排除内联附件。
	assertSearchIDs("自由词附件 FTS", "invoice_2026", invoiceID)
	assertSearchIDs("自由词中文短附件", "发票", invoiceShortID, sheetID)
	assertSearchIDs("内联图片关键词不命中", "inline.png")

	// 结构化算子 + shlex 引号短语 + 日期 + @ 邮箱地址。
	assertSearchIDs(
		"组合算子",
		`from:billing@stripe.com "monthly invoice" has:attachment after:2026-01-01`,
		invoiceID,
	)
	assertSearchIDs("to 算子覆盖 cc", "to:finance@example.com", invoiceID)
	assertSearchIDs("to 算子覆盖 delivered_to", "to:alias@example.com", invoiceID)
	assertSearchIDs("subject 算子", "subject:合同", contractID)
	assertSearchIDs("otp 算子", "has:otp", sheetID)
	assertSearchIDs("read 算子", "is:read", contractID)
	assertSearchIDs("starred 算子", "is:starred", contractID)
	assertSearchIDs("unread 取反算子", "-is:unread", contractID)

	parsed, err := ParseSearchQuery(`from:billing@stripe.com "monthly invoice" has:attachment after:2026-01-01`)
	if err != nil {
		t.Fatalf("ParseSearchQuery 失败: %v", err)
	}
	if len(parsed.From) != 1 || parsed.From[0] != "billing@stripe.com" {
		t.Fatalf("from 算子应保留 @ 邮箱: %+v", parsed.From)
	}
	if len(parsed.Terms) != 1 || parsed.Terms[0] != "monthly invoice" {
		t.Fatalf("shlex 应保留带空格引号短语: %+v", parsed.Terms)
	}
	if !parsed.HasAttachment || parsed.After == nil || !parsed.After.Equal(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("算子结构化字段解析异常: %+v", parsed)
	}

	// 未闭合引号不得报错，应优雅降级继续返回结果（不崩溃）。
	halfParsed, err := ParseSearchQuery(`"half quote`)
	if err != nil {
		t.Fatalf("未闭合引号应优雅降级而非报错: %v", err)
	}
	if len(halfParsed.Terms) != 2 {
		t.Fatalf("未闭合引号降级分词结果异常: %+v", halfParsed.Terms)
	}
	if _, _, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: `"half quote`}); err != nil {
		t.Fatalf("未闭合引号查询不应报错: %v", err)
	}

	// RE2 正则同时命中正文与附件名（不区分大小写标志由 (?i) 控制）。
	assertSearchIDs("RE2 正则正文与附件名", "re:(?i)order-[0-9]{4}", invoiceID, regexAttachmentID)

	// 超长正则必须被拦截并返回明确参数错误。
	tooLong := "re:" + strings.Repeat("a", 257)
	if _, _, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: tooLong}); !errors.Is(err, ErrInvalidSearchQuery) {
		t.Fatalf("超长正则应返回 ErrInvalidSearchQuery，实际: %v", err)
	}
	if _, _, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "regex:("}); !errors.Is(err, ErrInvalidSearchQuery) {
		t.Fatalf("非法正则应返回 ErrInvalidSearchQuery，实际: %v", err)
	}

	// 复杂重复分组在 RE2 下线性完成，不出现指数级回溯卡死；同时放宽 CI -race 环境下的单次查询调度抖动阈值
	start := time.Now()
	if _, _, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: `re:(a+)+$`, Limit: 50}); err != nil {
		t.Fatalf("RE2 线性正则查询失败: %v", err)
	}
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("RE2 复杂重复分组耗时过长（疑似非 RE2 回溯）: %v", elapsed)
	}
	_ = redosID

	// 64 KiB 截断必须回退到合法 UTF-8 rune 边界。
	longChinese := strings.Repeat("发", 30000)
	cut := truncateUTF8AtBoundary(longChinese, sqliteRegexpMaxTextBytes)
	if len(cut) > sqliteRegexpMaxTextBytes || !utf8.ValidString(cut) {
		t.Fatalf("UTF-8 截断边界非法: len=%d valid=%v", len(cut), utf8.ValidString(cut))
	}

	var matched int64
	if err := st.readDB.QueryRow(`SELECT regexp(?, ?)`, `(?i)order-[0-9]{4}`, "prefix ORDER-9876 suffix").Scan(&matched); err != nil {
		t.Fatalf("SQLite regexp 标量函数调用失败: %v", err)
	}
	if matched != 1 {
		t.Fatalf("SQLite regexp 应匹配，实际=%d", matched)
	}
	if err := st.readDB.QueryRow(`SELECT regexp(?, ?)`, nil, "x").Scan(&matched); err != nil || matched != 0 {
		t.Fatalf("regexp nil 参数应安全返回 0: matched=%d err=%v", matched, err)
	}
	if err := st.readDB.QueryRow(`SELECT regexp(?, ?)`, "", "x").Scan(&matched); err != nil || matched != 0 {
		t.Fatalf("regexp 空模式应安全返回 0: matched=%d err=%v", matched, err)
	}
}

func TestSavedSearchStoreCRUDAndLimits(t *testing.T) {
	st, _ := newSearchTestStore(t)

	if list, err := st.ListSavedSearches(); err != nil || len(list) != 0 {
		t.Fatalf("初始已保存搜索应为空: list=%+v err=%v", list, err)
	}

	created, err := st.CreateSavedSearch(SavedSearchInput{
		Name:      "Stripe 账单",
		Query:     "from:billing@stripe.com has:attachment",
		AccountID: 7,
		Filter:    "unread",
		Pinned:    true,
		SortOrder: 2,
	})
	if err != nil {
		t.Fatalf("创建已保存搜索失败: %v", err)
	}
	if created.ID <= 0 || created.Name != "Stripe 账单" || created.Query == "" || created.Filter != "unread" || !created.Pinned {
		t.Fatalf("创建结果异常: %+v", created)
	}

	second, err := st.CreateSavedSearch(SavedSearchInput{Name: "全部附件", Query: "has:attachment"})
	if err != nil {
		t.Fatalf("创建第二条已保存搜索失败: %v", err)
	}
	if second.Filter != "all" {
		t.Fatalf("默认 filter 应为 all: %+v", second)
	}

	list, err := st.ListSavedSearches()
	if err != nil || len(list) != 2 {
		t.Fatalf("列表查询异常: len=%d err=%v", len(list), err)
	}
	if list[0].ID != created.ID {
		t.Fatalf("置顶搜索应排在首位: %+v", list)
	}

	updated, err := st.UpdateSavedSearch(created.ID, SavedSearchInput{
		Name:      "Stripe 发票",
		Query:     "from:billing@stripe.com filename:invoice",
		AccountID: 0,
		Filter:    "all",
		Pinned:    false,
		SortOrder: 1,
	})
	if err != nil {
		t.Fatalf("更新已保存搜索失败: %v", err)
	}
	if updated.Name != "Stripe 发票" || updated.Query != "from:billing@stripe.com filename:invoice" || updated.Pinned {
		t.Fatalf("更新结果异常: %+v", updated)
	}

	if _, err := st.CreateSavedSearch(SavedSearchInput{Name: "", Query: "x"}); err == nil {
		t.Fatal("空名称应校验失败")
	}
	if _, err := st.CreateSavedSearch(SavedSearchInput{Name: strings.Repeat("名", 65), Query: "x"}); err == nil {
		t.Fatal("超长名称应校验失败")
	}
	if _, err := st.CreateSavedSearch(SavedSearchInput{Name: "ok", Query: strings.Repeat("q", 513)}); err == nil {
		t.Fatal("超长关键词应校验失败")
	}

	if err := st.DeleteSavedSearch(created.ID); err != nil {
		t.Fatalf("删除已保存搜索失败: %v", err)
	}
	if err := st.DeleteSavedSearch(created.ID); !errors.Is(err, ErrSavedSearchNotFound) {
		t.Fatalf("重复删除应返回 ErrSavedSearchNotFound，实际: %v", err)
	}
	list, err = st.ListSavedSearches()
	if err != nil || len(list) != 1 || list[0].ID != second.ID {
		t.Fatalf("删除后列表异常: list=%+v err=%v", list, err)
	}

	// 直接预置至 100 条验证最多保存 100 条上限。
	for i := 0; i < maxSavedSearches-1; i++ {
		if _, err := st.CreateSavedSearch(SavedSearchInput{Name: "bulk", Query: "has:attachment"}); err != nil {
			t.Fatalf("批量创建第 %d 条失败: %v", i, err)
		}
	}
	if _, err := st.CreateSavedSearch(SavedSearchInput{Name: "overflow", Query: "x"}); err == nil {
		t.Fatal("超过 100 条上限应返回错误")
	}

	// 验证 %00 NUL 空字节剥离（防 FTS5 MATCH 截断语法错误）与单次查询最多 3 个 re: 算子护栏
	if items, _, nErr := st.ListMessages(MessageQuery{Search: "invoice\x002026", Limit: 10}); nErr != nil {
		t.Fatalf("NUL byte in search must be safely stripped without FTS5 syntax error, got %v (items=%d)", nErr, len(items))
	}
	if _, _, rErr := st.ListMessages(MessageQuery{Search: "re:a re:b re:c re:d", Limit: 10}); !errors.Is(rErr, ErrInvalidSearchQuery) {
		t.Fatalf("more than 3 regex clauses must return ErrInvalidSearchQuery, got %v", rErr)
	}
}

func TestSearchEnhancedOperatorsRelevanceAndSnippets(t *testing.T) {
	st, acc := newSearchTestStore(t)

	now := time.Now().UTC()
	recentID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:   acc.ID,
		UID:         2001,
		Subject:     "Weekly digest",
		FromName:    "Alice Dev",
		FromAddress: "alice@example.org",
		ToAddress:   "search@example.com",
		ReceivedAt:  now.Add(-2 * time.Hour),
		Snippet:     "Opening intro paragraph without target word",
		TextBody:    strings.Repeat("intro filler text ", 40) + "CRITICAL_TOKEN_9981 appears deep inside the body for snippet verification." + strings.Repeat(" trailing text", 20),
		VerifyURL:   "https://example.org/verify?token=abc",
	})
	subjectHitID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:   acc.ID,
		UID:         2002,
		Subject:     "CRITICAL_TOKEN_9981 urgent notice",
		FromName:    "Bob Ops",
		FromAddress: "bob@example.org",
		ToAddress:   "search@example.com",
		ReceivedAt:  now.Add(-48 * time.Hour),
		Snippet:     "Short notice",
		TextBody:    "Please review soon.",
	})
	oldSentID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:   acc.ID,
		UID:         2003,
		Mailbox:     "Sent",
		Direction:   "outbound",
		Subject:     "Quarterly report sent",
		FromName:    "Search Test",
		FromAddress: "search@example.com",
		ToAddress:   "partner@vendor.io",
		ReceivedAt:  now.AddDate(0, 0, -40),
		TextBody:    "Here is the quarterly summary.",
	})

	// 写入译文与联系人自定义备注名，验证全字段召回
	if _, err := st.writeDB.Exec(`UPDATE messages SET translated_subject = ?, translated_body = ? WHERE id = ?`, "每周精选摘要", "正文译文包含量子计算专有名词", recentID); err != nil {
		t.Fatalf("写入测试译文失败: %v", err)
	}
	if _, err := st.UpdateSenderAlias("alice@example.org", "大房东备注"); err != nil {
		t.Fatalf("设置测试联系人备注失败: %v", err)
	}

	// 1. 译文主题/正文与联系人备注名召回
	transList, transTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "量子计算", Limit: 20})
	if err != nil || transTotal != 1 || transList[0].ID != recentID {
		t.Fatalf("译文正文应被搜出: total=%d err=%v list=%+v", transTotal, err, transList)
	}
	if !strings.Contains(transList[0].SearchSnippet, "量子计算") {
		t.Fatalf("译文命中应返回包含关键词的 SearchSnippet，实际: %q", transList[0].SearchSnippet)
	}
	aliasList, aliasTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "大房东备注", Limit: 20})
	if err != nil || aliasTotal != 1 || aliasList[0].ID != recentID {
		t.Fatalf("联系人备注名应被搜出: total=%d err=%v", aliasTotal, err)
	}
	aliasFromList, aliasFromTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "from：大房东备注", Limit: 20})
	if err != nil || aliasFromTotal != 1 || aliasFromList[0].ID != recentID {
		t.Fatalf("全角冒号 from：备注名 应被搜出: total=%d err=%v", aliasFromTotal, err)
	}

	// 2. 普通关键词排除 (-term) 与 OR 组合
	exclList, exclTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "CRITICAL_TOKEN_9981 -urgent", Limit: 20})
	if err != nil || exclTotal != 1 || exclList[0].ID != recentID {
		t.Fatalf("普通词排除 -urgent 异常: total=%d err=%v list=%+v", exclTotal, err, exclList)
	}
	orList, orTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "from:alice@example.org OR from:bob@example.org", Limit: 20})
	if err != nil || orTotal != 2 || len(orList) != 2 {
		t.Fatalf("OR 组合搜索异常: total=%d err=%v", orTotal, err)
	}

	// 3. 相对时间与新增状态/位置算子
	newerList, newerTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "newer_than:7d", Limit: 20})
	if err != nil || newerTotal != 2 || len(newerList) != 2 {
		t.Fatalf("newer_than:7d 应命中 2 封近期邮件: total=%d err=%v", newerTotal, err)
	}
	olderList, olderTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "older_than:30d", Limit: 20})
	if err != nil || olderTotal != 1 || olderList[0].ID != oldSentID {
		t.Fatalf("older_than:30d 应命中 1 封历史邮件: total=%d err=%v", olderTotal, err)
	}
	sentList, sentTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "in:sent", Limit: 20})
	if err != nil || sentTotal != 1 || sentList[0].ID != oldSentID {
		t.Fatalf("in:sent 应命中已发送邮件: total=%d err=%v", sentTotal, err)
	}
	verifyList, verifyTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "has:verify", Limit: 20})
	if err != nil || verifyTotal != 1 || verifyList[0].ID != recentID {
		t.Fatalf("has:verify 应命中含验证链接邮件: total=%d err=%v", verifyTotal, err)
	}

	// 4. 相关性排序：主题命中（即使时间更旧）应排在纯正文命中之前，且正文命中返回精准上下文摘要
	relList, relTotal, err := st.ListMessages(MessageQuery{
		AccountID: acc.ID,
		Search:    "CRITICAL_TOKEN_9981",
		SortBy:    "relevance",
		Limit:     20,
	})
	if err != nil || relTotal != 2 || len(relList) != 2 {
		t.Fatalf("相关性排序查询失败: total=%d err=%v", relTotal, err)
	}
	if relList[0].ID != subjectHitID || relList[1].ID != recentID {
		t.Fatalf("相关性排序应优先主题命中 #%d 再正文命中 #%d，实际顺序: [%d, %d]", subjectHitID, recentID, relList[0].ID, relList[1].ID)
	}
	if !strings.Contains(relList[1].SearchSnippet, "CRITICAL_TOKEN_9981") {
		t.Fatalf("深层正文命中应截取含关键词的上下文摘要，实际: %q", relList[1].SearchSnippet)
	}
}

func TestSearchSecurityAndEdgeCases(t *testing.T) {
	st, acc := newSearchTestStore(t)
	now := time.Now().UTC()

	// 1. 嵌套有界重复量词 RE2 必须被 NFA 指令上限拦截返回 ErrInvalidSearchQuery，避免内存膨胀 DoS
	for _, evil := range []string{
		`re:(a{50}){50}`,
		`re:((a{20}){20}){20}`,
		`re:a{1000}{10}`,
	} {
		if _, _, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: evil}); !errors.Is(err, ErrInvalidSearchQuery) {
			t.Fatalf("嵌套量词正则 %q 应返回 ErrInvalidSearchQuery，实际: %v", evil, err)
		}
	}

	// 2. 否定正则 -re: 计入 3 条正则配额，但不应写入正向 ParsedSearchQuery.Regexps 泄露到摘录高亮
	parsedNegRe, err := ParseSearchQuery(`from:alice -re:promo`)
	if err != nil {
		t.Fatalf("解析 -re: 失败: %v", err)
	}
	if !parsedNegRe.HasRegex || len(parsedNegRe.Regexps) != 0 {
		t.Fatalf("-re: 不应进入正向 Regexps，实际: HasRegex=%v Regexps=%+v", parsedNegRe.HasRegex, parsedNegRe.Regexps)
	}
	if _, _, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: `-re:a -re:b -re:c -re:d`}); !errors.Is(err, ErrInvalidSearchQuery) {
		t.Fatalf("超过 3 条否定正则也应受配额拦截，实际: %v", err)
	}

	// 3. 否定引号短语 -"from:alice" 必须视为排除字面短语而非 -from:alice 算子
	parsedNegQuoted, err := ParseSearchQuery(`-"from:alice"`)
	if err != nil {
		t.Fatalf("解析 -\"from:alice\" 失败: %v", err)
	}
	if len(parsedNegQuoted.ExcludedTerms) != 1 || parsedNegQuoted.ExcludedTerms[0] != "from:alice" {
		t.Fatalf("-\"from:alice\" 应进入 ExcludedTerms，实际: %+v", parsedNegQuoted)
	}

	// 4. 非 ASCII 大写字符精确搜索必须与 SQLite ASCII LOWER() 同口径，不能因 Go Unicode ToLower 失配
	nonASCIIID := mustSaveSearchMessage(t, st, MessageInsert{
		AccountID:   acc.ID,
		UID:         910,
		FromName:    "Élodie Müller",
		FromAddress: "elodie@example.org",
		ToAddress:   acc.Email,
		Subject:     "Überweisung МОСКВА 2026",
		Snippet:     "Überweisung details",
		TextBody:    "Überweisung confirmed",
		ReceivedAt:  now.Add(-1 * time.Hour),
	})
	for _, q := range []string{`subject:Überweisung`, `from:Élodie`, `subject:МОСКВА`} {
		list, total, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: q, Limit: 20})
		if err != nil || total != 1 || list[0].ID != nonASCIIID {
			t.Fatalf("非 ASCII 大写搜索 %q 应命中 #%d: total=%d err=%v", q, nonASCIIID, total, err)
		}
	}
}
