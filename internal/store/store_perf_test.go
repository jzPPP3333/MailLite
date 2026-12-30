package store

import (
	"net/url"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"
)

var planMessagesAccessRe = regexp.MustCompile(`(?i)\b(?:SCAN|SEARCH)\s+m\b`)

func explainQueryPlanForTest(t *testing.T, st *Store, label, query string, args ...any) []string {
	t.Helper()
	rows, err := st.readDB.Query("EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatalf("%s: EXPLAIN QUERY PLAN 失败: %v", label, err)
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		t.Fatalf("%s: 读取查询计划列失败: %v", label, err)
	}
	var details []string
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		var detail string
		ptrs[len(ptrs)-1] = &detail
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatalf("%s: 扫描查询计划行失败: %v", label, err)
		}
		details = append(details, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("%s: 遍历查询计划失败: %v", label, err)
	}
	if len(details) == 0 {
		t.Fatalf("%s: EXPLAIN QUERY PLAN 未返回任何计划行", label)
	}
	return details
}

func assertCoveringMessagesPlan(t *testing.T, label string, details []string) {
	t.Helper()
	hits := 0
	for _, d := range details {
		if strings.Contains(d, "messages") || planMessagesAccessRe.MatchString(d) {
			hits++
			if !strings.Contains(d, "USING COVERING INDEX idx_messages_stats_cover") {
				t.Fatalf("%s: messages 访问未命中覆盖索引 idx_messages_stats_cover，计划=%v", label, details)
			}
			if strings.Contains(d, "SCAN m") && !strings.Contains(d, "USING COVERING INDEX") {
				t.Fatalf("%s: 存在对 messages 的 SCAN m 全表扫描，计划=%v", label, details)
			}
		}
	}
	if hits == 0 {
		t.Fatalf("%s: 查询计划中未发现 messages 表访问，计划=%v", label, details)
	}
}

func TestStorePerfCoveringIndexQueryPlans(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "perf_plan.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:       "perf@example.com",
		DisplayName: "性能测试账号",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "perfpassword123456",
		ProxyMode:   "direct",
	})
	if err != nil {
		t.Fatalf("创建账号失败: %v", err)
	}

	largeHTML := "<html><body>" + strings.Repeat("<div>large html body block</div>", 8000) + "</body></html>"
	base := time.Now().UTC()
	rows := []MessageInsert{
		{
			AccountID:   acc.ID,
			Mailbox:     "INBOX",
			UID:         1,
			Subject:     "大体积正文未读邮件",
			FromAddress: "sender1@example.com",
			ToAddress:   acc.Email,
			ReceivedAt:  base,
			HTMLBody:    largeHTML,
			Direction:   "inbound",
		},
		{
			AccountID:   acc.ID,
			Mailbox:     "INBOX",
			UID:         2,
			Subject:     "已读邮件",
			FromAddress: "sender2@example.com",
			ToAddress:   acc.Email,
			ReceivedAt:  base.Add(time.Second),
			HTMLBody:    largeHTML,
			Direction:   "inbound",
			IsRead:      true,
		},
		{
			AccountID:   acc.ID,
			Mailbox:     "Junk",
			UID:         3,
			Subject:     "垃圾邮件",
			FromAddress: "spam@example.com",
			ToAddress:   acc.Email,
			ReceivedAt:  base.Add(2 * time.Second),
			HTMLBody:    largeHTML,
			Direction:   "inbound",
		},
		{
			AccountID:   acc.ID,
			Mailbox:     "Sent",
			UID:         4,
			Subject:     "已发送邮件",
			FromAddress: acc.Email,
			ToAddress:   "dest@example.com",
			ReceivedAt:  base.Add(3 * time.Second),
			HTMLBody:    largeHTML,
			Direction:   "outbound",
			IsRead:      true,
		},
	}
	for _, in := range rows {
		if _, _, err := st.SaveMessage(in); err != nil {
			t.Fatalf("写入测试邮件失败: %v", err)
		}
	}

	query, args := buildOverviewCountsByAccountSQL(0)
	plan := explainQueryPlanForTest(t, st, "GetOverviewCountsByAccount(0)", query, args...)
	assertCoveringMessagesPlan(t, "GetOverviewCountsByAccount(0)", plan)

	query, args = buildOverviewCountsByAccountSQL(acc.ID)
	plan = explainQueryPlanForTest(t, st, "GetOverviewCountsByAccount(acc.ID)", query, args...)
	assertCoveringMessagesPlan(t, "GetOverviewCountsByAccount(acc.ID)", plan)

	plan = explainQueryPlanForTest(t, st, "GetAccount", buildGetAccountSQL(), acc.ID)
	assertCoveringMessagesPlan(t, "GetAccount", plan)

	plan = explainQueryPlanForTest(t, st, "ListAccounts", buildListAccountsSQL())
	assertCoveringMessagesPlan(t, "ListAccounts", plan)
}

func TestStorePerfGetAccountConfigLightweight(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "perf_config.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	falseVal := false
	transport := "imap"
	syncDays := 30
	excludeUnified := true
	pausePoll := true
	group := "工作"
	accent := "#3366ff"
	catchall := "@Example.COM"
	sig := "默认签名"
	acc, err := st.CreateAccount(AccountInput{
		Email:               "config@example.com",
		DisplayName:         "配置账号",
		Provider:            "custom",
		IMAPHost:            "imap.example.com",
		IMAPPort:            993,
		SMTPHost:            "smtp.example.com",
		SMTPPort:            465,
		SMTPUsername:        "config@example.com",
		AuthType:            AuthTypePassword,
		Password:            "configpassword123",
		ProxyMode:           "custom",
		CustomProxy:         "http://127.0.0.1:8080",
		InitialFetchLimit:   20,
		Enabled:             &falseVal,
		PreferredTransport:  &transport,
		SyncDaysLimit:       &syncDays,
		ExcludeFromUnified:  &excludeUnified,
		PauseBackgroundPoll: &pausePoll,
		GroupName:           &group,
		AccentColor:         &accent,
		CatchallDomain:      &catchall,
		DefaultSignature:    &sig,
	})
	if err != nil {
		t.Fatalf("创建账号失败: %v", err)
	}

	// 写入未读邮件，确保 GetAccount 统计非零而 GetAccountConfig 始终为 0
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         10,
		Subject:     "未读邮件",
		FromAddress: "someone@example.com",
		ToAddress:   acc.Email,
		ReceivedAt:  time.Now().UTC(),
		Direction:   "inbound",
	}); err != nil {
		t.Fatalf("写入邮件失败: %v", err)
	}

	full, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatalf("GetAccount 失败: %v", err)
	}
	if full.UnreadCount == 0 || full.TotalCount == 0 {
		t.Fatalf("测试前置条件异常：GetAccount 统计应非零: %+v", full)
	}
	cfg, err := st.GetAccountConfig(acc.ID)
	if err != nil {
		t.Fatalf("GetAccountConfig 失败: %v", err)
	}
	if cfg.UnreadCount != 0 || cfg.TotalCount != 0 {
		t.Fatalf("GetAccountConfig 不应做统计聚合: unread=%d total=%d", cfg.UnreadCount, cfg.TotalCount)
	}
	if cfg.Email != "config@example.com" || cfg.DisplayName != "配置账号" ||
		cfg.IMAPHost != "imap.example.com" || cfg.SMTPHost != "smtp.example.com" ||
		cfg.AuthType != AuthTypePassword || cfg.ProxyMode != "custom" ||
		cfg.Enabled || cfg.SyncDaysLimit != 30 {
		t.Fatalf("GetAccountConfig 关键配置字段异常: %+v", cfg)
	}

	cfgCmp := *cfg
	cfgCmp.UnreadCount = full.UnreadCount
	cfgCmp.TotalCount = full.TotalCount
	if !reflect.DeepEqual(&cfgCmp, full) {
		t.Fatalf("GetAccountConfig 与 GetAccount 配置字段不一致:\nconfig=%+v\nfull=%+v", cfgCmp, *full)
	}

	if _, err := st.GetAccountConfig(999999); err == nil || err.Error() != "未找到该邮箱账号" {
		t.Fatalf("不存在的账号应返回统一未找到错误，实际 err=%v", err)
	}
	if _, err := st.GetAccount(999999); err == nil || err.Error() != "未找到该邮箱账号" {
		t.Fatalf("GetAccount 不存在的账号错误基线异常: %v", err)
	}

	plan := explainQueryPlanForTest(t, st, "GetAccountConfig", buildGetAccountConfigSQL(), acc.ID)
	for _, d := range plan {
		if strings.Contains(strings.ToLower(d), "messages") {
			t.Fatalf("GetAccountConfig 查询计划不应涉及 messages 表: %v", plan)
		}
	}
}

func TestStorePerfMigrateV9NormalizesLegacyData(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "perf_v9.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbPath, vault)
	if err != nil {
		t.Fatalf("首次打开失败: %v", err)
	}
	acc, err := st.CreateAccount(AccountInput{
		Email:       "legacy@example.com",
		DisplayName: "旧库账号",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "legacypassword123",
		ProxyMode:   "direct",
	})
	if err != nil {
		t.Fatalf("创建旧库测试账号失败: %v", err)
	}
	_ = st.Close()

	raw, err := sqlOpenForTest(dbPath)
	if err != nil {
		t.Fatalf("打开原始连接失败: %v", err)
	}
	now := time.Now().UTC()
	_, err = raw.Exec(`
		PRAGMA user_version = 8;
		INSERT INTO messages (
			account_id, mailbox, uid, message_id, subject, from_name, from_address,
			to_address, sender_key, received_at, snippet, text_body, html_body,
			direction, is_read, is_starred, is_deleted, has_attachments, raw_size
		) VALUES
		(?, ' inbox ', 101, 'm101@example.com', '规范收件箱', '', 'feedback@maillite.dev', ?, '  Feedback@MailLite.DEV  ', ?, '', 'legacy body', '', 'inbound', 0, 0, 0, 0, 100),
		(?, '', 102, 'm102@example.com', '空邮箱归 INBOX', '', 'user@example.com', ?, 'User@Example.COM', ?, '', 'legacy body', '', ' inbound ', 0, 0, 0, 0, 100),
		(?, 'Inbox', 103, 'm103@example.com', '大小写归 INBOX', '', 'foo@bar.com', ?, ' Foo@Bar.COM ', ?, '', 'legacy body', '', '', 1, 0, 0, 0, 100),
		(?, ' Junk ', 104, 'm104@example.com', '垃圾箱去空格', '', 'spam@bad.example', ?, 'Spam@Bad.Example', ?, '', 'legacy body', '', 'inbound', 0, 0, 0, 0, 100),
		(?, 'Sent', 105, 'm105@example.com', '已发送', '', ?, 'dest@example.com', 'dest@example.com', ?, '', 'legacy body', '', 'OUTBOUND', 1, 0, 0, 0, 100)
	`,
		acc.ID, acc.Email, now,
		acc.ID, acc.Email, now,
		acc.ID, acc.Email, now,
		acc.ID, acc.Email, now,
		acc.ID, acc.Email, acc.Email, now,
	)
	_ = raw.Close()
	if err != nil {
		t.Fatalf("写入不规范旧库数据失败: %v", err)
	}

	reopened, err := Open(dbPath, vault)
	if err != nil {
		t.Fatalf("重新打开触发 v9 迁移失败: %v", err)
	}
	var uv int
	if err := reopened.writeDB.QueryRow(`PRAGMA user_version`).Scan(&uv); err != nil || uv != currentSchemaVersion {
		t.Fatalf("迁移后 user_version 应为 currentSchemaVersion(%d)，实际=%d err=%v", currentSchemaVersion, uv, err)
	}
	var idxCount int
	if err := reopened.readDB.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_messages_stats_cover'`).Scan(&idxCount); err != nil || idxCount != 1 {
		t.Fatalf("v9 覆盖索引未创建: count=%d err=%v", idxCount, err)
	}

	type rowState struct {
		mailbox, senderKey, direction string
	}
	expected := map[int64]rowState{
		101: {"INBOX", "feedback@maillite.dev", "inbound"},
		102: {"INBOX", "user@example.com", "inbound"},
		103: {"INBOX", "foo@bar.com", "inbound"},
		104: {"Junk", "spam@bad.example", "inbound"},
		105: {"Sent", "dest@example.com", "outbound"},
	}
	for uid, want := range expected {
		var got rowState
		if err := reopened.readDB.QueryRow(`SELECT mailbox, sender_key, direction FROM messages WHERE account_id = ? AND uid = ?`, acc.ID, uid).
			Scan(&got.mailbox, &got.senderKey, &got.direction); err != nil {
			t.Fatalf("读取迁移后行 uid=%d 失败: %v", uid, err)
		}
		if got != want {
			t.Fatalf("uid=%d 迁移结果异常: got=%+v want=%+v", uid, got, want)
		}
	}

	counts, err := reopened.GetOverviewCountsByAccount(acc.ID)
	if err != nil {
		t.Fatalf("GetOverviewCountsByAccount 失败: %v", err)
	}
	wantCounts := OverviewCounts{Total: 3, Unread: 2, Sent: 1, Spam: 1, SpamUnread: 1, Feedback: 1, FeedbackUnread: 1}
	if counts != wantCounts {
		t.Fatalf("迁移后统计口径异常: got=%+v want=%+v", counts, wantCounts)
	}
	globalCounts, err := reopened.GetOverviewCounts()
	if err != nil || globalCounts != wantCounts {
		t.Fatalf("迁移后全局统计口径异常: got=%+v want=%+v err=%v", globalCounts, wantCounts, err)
	}

	full, err := reopened.GetAccount(acc.ID)
	if err != nil || full.UnreadCount != 2 || full.TotalCount != 3 {
		t.Fatalf("迁移后 GetAccount 统计异常: acc=%+v err=%v", full, err)
	}
	list, err := reopened.ListAccounts()
	if err != nil || len(list) != 1 || list[0].ID != acc.ID || list[0].UnreadCount != 2 || list[0].TotalCount != 3 {
		t.Fatalf("迁移后 ListAccounts 统计异常: list=%+v err=%v", list, err)
	}
	_ = reopened.Close()

	// 幂等性：再次 Open 无报错且版本与数据保持不变
	again, err := Open(dbPath, vault)
	if err != nil {
		t.Fatalf("再次 Open 幂等性校验失败: %v", err)
	}
	defer again.Close()
	if err := again.writeDB.QueryRow(`PRAGMA user_version`).Scan(&uv); err != nil || uv != currentSchemaVersion {
		t.Fatalf("二次打开 user_version 漂移: got=%d want=%d err=%v", uv, currentSchemaVersion, err)
	}
	countsAgain, err := again.GetOverviewCountsByAccount(acc.ID)
	if err != nil || countsAgain != wantCounts {
		t.Fatalf("二次打开统计口径漂移: got=%+v want=%+v err=%v", countsAgain, wantCounts, err)
	}
}

func TestStorePerfDSNPragmas(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "perf dsn.db")
	dsn := buildSQLiteDSN(dbPath)
	parts := strings.SplitN(dsn, "?", 2)
	if len(parts) != 2 {
		t.Fatalf("buildSQLiteDSN 缺少查询参数: %s", dsn)
	}
	values, err := url.ParseQuery(parts[1])
	if err != nil {
		t.Fatalf("解析 DSN 查询参数失败: %v (dsn=%s)", err, dsn)
	}
	pragmas := values["_pragma"]
	pragmaSet := make(map[string]bool, len(pragmas))
	for _, p := range pragmas {
		pragmaSet[p] = true
	}
	for _, want := range []string{
		"journal_mode(WAL)",
		"busy_timeout(10000)",
		"foreign_keys(ON)",
		"synchronous(NORMAL)",
		"cache_size(-2000)",
		"wal_autocheckpoint(1000)",
	} {
		if !pragmaSet[want] {
			t.Fatalf("DSN 缺少 _pragma=%s，实际=%v", want, pragmas)
		}
	}

	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "perf_dsn_conn.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()
	var cacheSize, walAutoCheckpoint int
	if err := st.writeDB.QueryRow(`PRAGMA cache_size`).Scan(&cacheSize); err != nil || cacheSize != -2000 {
		t.Fatalf("连接 cache_size PRAGMA 未生效: got=%d err=%v", cacheSize, err)
	}
	if err := st.writeDB.QueryRow(`PRAGMA wal_autocheckpoint`).Scan(&walAutoCheckpoint); err != nil || walAutoCheckpoint != 1000 {
		t.Fatalf("连接 wal_autocheckpoint PRAGMA 未生效: got=%d err=%v", walAutoCheckpoint, err)
	}
}

func TestStorePerfNormalizationWritePaths(t *testing.T) {
	if got := normalizeMailbox("  inbox  "); got != "INBOX" {
		t.Fatalf("normalizeMailbox 空白变体异常: %q", got)
	}
	if got := normalizeMailbox(""); got != "INBOX" {
		t.Fatalf("normalizeMailbox 空值异常: %q", got)
	}
	if got := normalizeMailbox("   "); got != "INBOX" {
		t.Fatalf("normalizeMailbox 纯空白异常: %q", got)
	}
	if got := normalizeMailbox("InBoX"); got != "INBOX" {
		t.Fatalf("normalizeMailbox 大小写变体异常: %q", got)
	}
	if got := normalizeMailbox(" Junk "); got != "Junk" {
		t.Fatalf("normalizeMailbox 非 INBOX 不应改大小写: %q", got)
	}
	if got := normalizeMailbox("Sent Messages"); got != "Sent Messages" {
		t.Fatalf("normalizeMailbox 不应修改非 INBOX 文件夹大小写: %q", got)
	}
	if got := normalizeMailboxWithDefault("  ", "Sent"); got != "Sent" {
		t.Fatalf("normalizeMailboxWithDefault 空白应返回默认值: %q", got)
	}
	if got := normalizeMailboxWithDefault(" inbox ", "Sent"); got != "INBOX" {
		t.Fatalf("normalizeMailboxWithDefault INBOX 变体异常: %q", got)
	}
	if got := normalizeMailboxWithDefault(" Sent Messages ", "Sent"); got != "Sent Messages" {
		t.Fatalf("normalizeMailboxWithDefault 非 INBOX 去空白异常: %q", got)
	}
	if got := normalizeSenderKey("  Feedback@MailLite.DEV  "); got != "feedback@maillite.dev" {
		t.Fatalf("normalizeSenderKey 异常: %q", got)
	}

	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "perf_norm.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()
	acc, err := st.CreateAccount(AccountInput{
		Email: "norm@example.com", Provider: "custom", IMAPHost: "imap.example.com",
		IMAPPort: 993, Password: "normpassword123456", ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("创建账号失败: %v", err)
	}

	msgID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     " inbox ",
		UID:         501,
		Subject:     "规范化写入",
		FromAddress: "Sender@Example.COM",
		ToAddress:   acc.Email,
		ReceivedAt:  time.Now().UTC(),
		Direction:   " INBOUND ",
	})
	if err != nil {
		t.Fatalf("SaveMessage 失败: %v", err)
	}
	var mailbox, senderKey, direction string
	if err := st.readDB.QueryRow(`SELECT mailbox, sender_key, direction FROM messages WHERE id = ?`, msgID).Scan(&mailbox, &senderKey, &direction); err != nil {
		t.Fatalf("读取规范化写入结果失败: %v", err)
	}
	if mailbox != "INBOX" || direction != "inbound" || senderKey != "sender@example.com" {
		t.Fatalf("saveMessageTx 规范化异常: mailbox=%q sender_key=%q direction=%q", mailbox, senderKey, direction)
	}

	out, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "   ",
		FromAddress: acc.Email,
		ToAddress:   "Dest@Example.COM",
		ReceivedAt:  time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("SaveOutboundMessage 失败: %v", err)
	}
	if err := st.readDB.QueryRow(`SELECT mailbox, sender_key, direction FROM messages WHERE id = ?`, out.ID).Scan(&mailbox, &senderKey, &direction); err != nil {
		t.Fatalf("读取发件规范化结果失败: %v", err)
	}
	if mailbox != "Sent" || direction != "outbound" || senderKey != "dest@example.com" {
		t.Fatalf("SaveOutboundMessage 规范化异常: mailbox=%q sender_key=%q direction=%q", mailbox, senderKey, direction)
	}
	if err := st.BindOutboundRemoteUID(out.ID, "  Sent Messages  ", 88); err != nil {
		t.Fatalf("BindOutboundRemoteUID 失败: %v", err)
	}
	if err := st.readDB.QueryRow(`SELECT mailbox, sender_key, direction FROM messages WHERE id = ?`, out.ID).Scan(&mailbox, &senderKey, &direction); err != nil {
		t.Fatalf("读取绑定后规范化结果失败: %v", err)
	}
	if mailbox != "Sent Messages" || direction != "outbound" || senderKey != "dest@example.com" {
		t.Fatalf("BindOutboundRemoteUID 规范化异常: mailbox=%q sender_key=%q direction=%q", mailbox, senderKey, direction)
	}
	keptID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent Messages",
		UID:         3,
		Subject:     "保留大小写",
		FromAddress: acc.Email,
		ToAddress:   "otherdest@example.com",
		ReceivedAt:  time.Now().UTC(),
		Direction:   "outbound",
	})
	if err != nil {
		t.Fatalf("保存非 INBOX 文件夹大小写邮件失败: %v", err)
	}
	var kept string
	if err := st.readDB.QueryRow(`SELECT mailbox FROM messages WHERE id = ?`, keptID).Scan(&kept); err != nil || kept != "Sent Messages" {
		t.Fatalf("非 INBOX 文件夹大小写应保留: got=%q err=%v", kept, err)
	}
}

func TestReadOnlyDSNCoveringIndexAndTriageBundle(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ro_dsn.db")
	roDSN := buildReadOnlySQLiteDSN(dbPath)
	parts := strings.SplitN(roDSN, "?", 2)
	if len(parts) != 2 {
		t.Fatalf("buildReadOnlySQLiteDSN 缺少查询参数: %s", roDSN)
	}
	values, err := url.ParseQuery(parts[1])
	if err != nil {
		t.Fatalf("解析只读 DSN 失败: %v", err)
	}
	pragmaSet := make(map[string]bool)
	for _, p := range values["_pragma"] {
		pragmaSet[p] = true
	}
	if !pragmaSet["query_only(ON)"] {
		t.Fatalf("只读 DSN 应启用 query_only(ON)，实际=%v", values["_pragma"])
	}
	for _, forbidden := range []string{"journal_mode(WAL)", "wal_autocheckpoint(1000)"} {
		if pragmaSet[forbidden] {
			t.Fatalf("只读 DSN 不应包含写锁初始化 PRAGMA %s，实际=%v", forbidden, values["_pragma"])
		}
	}

	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "tg_cover.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:    "cover@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	now := time.Now().UTC()
	_, _, err = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         1,
		Subject:     "Your login code is 492817",
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   acc.Email,
		ReceivedAt:  now,
		TextBody:    "Your GitHub verification code is 492817",
		OTPCode:     "492817",
	})
	if err != nil {
		t.Fatalf("SaveMessage OTP 失败: %v", err)
	}
	_, _, err = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         2,
		Subject:     "Weekly Digest Newsletter",
		FromName:    "CrowdSec News",
		FromAddress: "newsletter@mktg.crowdsec.net",
		ToAddress:   acc.Email,
		ReceivedAt:  now.Add(-time.Minute),
		TextBody:    strings.Repeat("large newsletter body ", 500),
		IsRead:      true,
	})
	if err != nil {
		t.Fatalf("SaveMessage Feed 失败: %v", err)
	}

	rows, err := st.readDB.Query(`
		EXPLAIN QUERY PLAN
		WITH agg AS (
			SELECT m.sender_key, COUNT(*),
				COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN m.otp_code != '' THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN m.verify_url != '' THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN m.direction = 'outbound' THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN m.is_starred = 1 THEN 1 ELSE 0 END), 0),
				MAX(CASE WHEN m.direction != 'outbound' AND TRIM(m.from_name) != '' THEN m.from_name ELSE '' END),
				MAX(CASE WHEN m.direction != 'outbound' AND TRIM(m.from_address) != '' THEN m.from_address ELSE '' END),
				MAX(printf('%s|%020d', COALESCE(m.received_at, ''), m.id))
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE m.is_deleted = 0 AND a.exclude_from_unified = 0 AND ` + sqlTGDefaultVisibleCondition("m") + `
			GROUP BY m.sender_key
		)
		SELECT * FROM agg
	`)
	if err != nil {
		t.Fatalf("EXPLAIN QUERY PLAN 失败: %v", err)
	}
	defer rows.Close()
	usedCovering := false
	var planDetails []string
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			t.Fatalf("扫描执行计划失败: %v", err)
		}
		planDetails = append(planDetails, detail)
		if strings.Contains(detail, "USING COVERING INDEX idx_messages_tg_agg_cover") {
			usedCovering = true
		}
	}
	if !usedCovering {
		t.Fatalf("期望命中覆盖索引 idx_messages_tg_agg_cover，实际计划: %v", planDetails)
	}

	bundle, err := st.QueryTGThreadsView("sender", ThreadQuery{Limit: 50})
	if err != nil {
		t.Fatalf("QueryTGThreadsView 失败: %v", err)
	}
	plan, err := st.GetTGTriagePlan(0)
	if err != nil {
		t.Fatalf("GetTGTriagePlan 失败: %v", err)
	}
	if bundle.TriageCleanable == nil || *bundle.TriageCleanable != plan.TotalCleanable {
		t.Fatalf("bundle.TriageCleanable=%v 应严格等于 plan.TotalCleanable=%d", bundle.TriageCleanable, plan.TotalCleanable)
	}
}
