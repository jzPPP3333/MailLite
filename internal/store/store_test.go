package store

import (
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
)

func mustTestVault(t *testing.T, dir string) *crypto.Vault {
	t.Helper()
	v, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	return v
}

func sqlOpenForTest(dbPath string) (*sql.DB, error) {
	return sql.Open("sqlite", buildSQLiteDSN(dbPath))
}

func TestStoreAccountsMessagesAndFTS(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("初始化 Vault 失败: %v", err)
	}
	st, err := Open(filepath.Join(dir, "test.db"), vault)
	if err != nil {
		t.Fatalf("打开 SQLite 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:       "alpha@gmail.com",
		DisplayName: "主号 Gmail",
		Provider:    "gmail",
		IMAPHost:    "imap.gmail.com",
		IMAPPort:    993,
		Password:    "abcd efgh ijkl mnop",
		ProxyMode:   "auto_proxy",
	})
	if err != nil {
		t.Fatalf("创建账号失败: %v", err)
	}
	plain, err := st.DecryptAccountPassword(acc)
	if err != nil || plain != "abcdefghijklmnop" {
		t.Fatalf("密码解密结果不预期: %q, err=%v", plain, err)
	}

	msgID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         1001,
		Subject:     "您的 Google 登录验证码",
		FromName:    "Google",
		FromAddress: "no-reply@accounts.google.com",
		ToAddress:   "alpha@gmail.com",
		ReceivedAt:  time.Now(),
		Snippet:     "您的单次验证码为 G-592041",
		TextBody:    "您好，您的 Google 验证代码为 G-592041，请勿泄露。",
		OTPCode:     "592041",
		IsRead:      false,
	})
	if err != nil || !inserted || msgID <= 0 {
		t.Fatalf("首次保存邮件失败: id=%d, inserted=%v, err=%v", msgID, inserted, err)
	}

	// 验证同账号同 UID 幂等防重
	_, insertedAgain, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID,
		UID:       1001,
		Subject:   "重复拉取",
	})
	if err != nil || insertedAgain {
		t.Fatalf("同 UID 邮件应当幂等跳过: inserted=%v, err=%v", insertedAgain, err)
	}

	// 验证 FTS5 trigram 搜索中文与验证码
	list, total, err := st.ListMessages(MessageQuery{Search: "验证代码"})
	if err != nil || total != 1 || len(list) != 1 {
		t.Fatalf("FTS5 中文搜索失败: total=%d, err=%v", total, err)
	}

	listOTP, totalOTP, err := st.ListMessages(MessageQuery{Search: "592041"})
	if err != nil || totalOTP != 1 || len(listOTP) != 1 {
		t.Fatalf("FTS5 验证码搜索失败: total=%d, err=%v", totalOTP, err)
	}

	// 验证短词（< 3 字符）LIKE 兜底搜索
	listShort, totalShort, err := st.ListMessages(MessageQuery{Search: "验证"})
	if err != nil || totalShort != 1 || len(listShort) != 1 {
		t.Fatalf("短词搜索失败: total=%d, err=%v", totalShort, err)
	}

	counts, err := st.GetOverviewCounts()
	if err != nil || counts.Total != 1 || counts.Unread != 1 || counts.OTP != 1 {
		t.Fatalf("聚合统计异常: %+v, err=%v", counts, err)
	}

	// 验证多账号排序持久化、部分 ID 容错补全及新增/更新保序
	acc2, err := st.CreateAccount(AccountInput{
		Email:    "beta@qq.com",
		Provider: "qq",
		IMAPHost: "imap.qq.com",
		IMAPPort: 993,
		Password: "qqpassword123456",
	})
	if err != nil {
		t.Fatalf("创建账号2失败: %v", err)
	}
	acc3, err := st.CreateAccount(AccountInput{
		Email:    "gamma@163.com",
		Provider: "163",
		IMAPHost: "imap.163.com",
		IMAPPort: 993,
		Password: "wy163password123",
	})
	if err != nil {
		t.Fatalf("创建账号3失败: %v", err)
	}

	initialList, err := st.ListAccounts()
	if err != nil || len(initialList) != 3 {
		t.Fatalf("初始账号列表异常: len=%d, err=%v", len(initialList), err)
	}
	if initialList[0].ID != acc.ID || initialList[1].ID != acc2.ID || initialList[2].ID != acc3.ID {
		t.Fatalf("初始顺序异常: %+v", []int64{initialList[0].ID, initialList[1].ID, initialList[2].ID})
	}

	// 传入含重复与无效 ID 的部分序列，未出现的 acc2 应自动排到末尾
	reordered, err := st.ReorderAccounts([]int64{acc3.ID, 999999, acc.ID, acc3.ID})
	if err != nil || len(reordered) != 3 {
		t.Fatalf("ReorderAccounts 失败: len=%d, err=%v", len(reordered), err)
	}
	if reordered[0].ID != acc3.ID || reordered[1].ID != acc.ID || reordered[2].ID != acc2.ID {
		t.Fatalf("重排后顺序不预期: got=[%d,%d,%d]", reordered[0].ID, reordered[1].ID, reordered[2].ID)
	}
	if reordered[0].SortOrder != 1 || reordered[1].SortOrder != 2 || reordered[2].SortOrder != 3 {
		t.Fatalf("重排后 SortOrder 不连续: [%d,%d,%d]", reordered[0].SortOrder, reordered[1].SortOrder, reordered[2].SortOrder)
	}

	// 编辑账号属性不应冲掉已有排序位置
	if _, err := st.UpdateAccount(acc.ID, AccountInput{DisplayName: "改名主号"}); err != nil {
		t.Fatalf("UpdateAccount 失败: %v", err)
	}
	// 新建第 4 个账号应追加至列表末尾
	acc4, err := st.CreateAccount(AccountInput{
		Email:    "delta@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "zzzz xxxx cccc vvvv",
	})
	if err != nil {
		t.Fatalf("创建账号4失败: %v", err)
	}
	afterAdd, err := st.ListAccounts()
	if err != nil || len(afterAdd) != 4 {
		t.Fatalf("新增后账号列表异常: len=%d, err=%v", len(afterAdd), err)
	}
	if afterAdd[0].ID != acc3.ID || afterAdd[1].ID != acc.ID || afterAdd[2].ID != acc2.ID || afterAdd[3].ID != acc4.ID {
		t.Fatalf("更新及新增后顺序异常: [%d,%d,%d,%d]", afterAdd[0].ID, afterAdd[1].ID, afterAdd[2].ID, afterAdd[3].ID)
	}
}

func TestLegacyAccountsMigrationBackfillsSortOrder(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "legacy.db")

	// 模拟升级前不含 sort_order 列的旧版 accounts 表
	rawDB, err := Open(dbFile, mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	_ = rawDB.Close()

	// 重建无 sort_order 列的旧版 accounts 表并插入存量记录
	legacyConn, err := sqlOpenForTest(dbFile)
	if err != nil {
		t.Fatalf("打开测试连接失败: %v", err)
	}
	_, err = legacyConn.Exec(`
		PRAGMA foreign_keys = OFF;
		DROP TABLE accounts;
		CREATE TABLE accounts (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			email TEXT NOT NULL UNIQUE,
			display_name TEXT NOT NULL DEFAULT '',
			provider TEXT NOT NULL,
			imap_host TEXT NOT NULL,
			imap_port INTEGER NOT NULL DEFAULT 993,
			encrypted_password TEXT NOT NULL,
			proxy_mode TEXT NOT NULL DEFAULT 'auto_proxy',
			custom_proxy TEXT NOT NULL DEFAULT '',
			initial_fetch_limit INTEGER NOT NULL DEFAULT 50,
			enabled INTEGER NOT NULL DEFAULT 0,
			uid_validity INTEGER NOT NULL DEFAULT 0,
			last_synced_uid INTEGER NOT NULL DEFAULT 0,
			status TEXT NOT NULL DEFAULT 'disabled',
			last_error TEXT NOT NULL DEFAULT '',
			last_sync_at DATETIME,
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		INSERT INTO accounts (id, email, provider, imap_host, encrypted_password) VALUES
			(10, 'old10@gmail.com', 'gmail', 'imap.gmail.com', 'enc'),
			(25, 'old25@qq.com', 'qq', 'imap.qq.com', 'enc');
	`)
	_ = legacyConn.Close()
	if err != nil {
		t.Fatalf("构造旧版表结构失败: %v", err)
	}

	upgraded, err := Open(dbFile, mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("旧版数据库平滑迁移失败: %v", err)
	}
	defer upgraded.Close()

	accs, err := upgraded.ListAccounts()
	if err != nil || len(accs) != 2 {
		t.Fatalf("迁移后查询账号失败: len=%d, err=%v", len(accs), err)
	}
	if accs[0].ID != 10 || accs[0].SortOrder != 10 || accs[1].ID != 25 || accs[1].SortOrder != 25 {
		t.Fatalf("迁移后 sort_order 回填异常: %+v", accs)
	}
}

func TestMigrationOTPV3CleansCSSAndFixesFalsePositiveQQ(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "otp_v3.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	acc, err := st.CreateAccount(AccountInput{
		Email:    "1815974036@qq.com",
		Provider: "qq",
		IMAPHost: "imap.qq.com",
		IMAPPort: 993,
		Password: "qqpassword123456",
	})
	if err != nil {
		t.Fatalf("创建 QQ 账号失败: %v", err)
	}
	msgID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         567,
		Subject:     "[OpenMinds 公益站] 邮箱验证码",
		FromName:    "OpenMinds 公益站",
		FromAddress: "noreply@openminds.one",
		ToAddress:   "1815974036@qq.com",
		ReceivedAt:  time.Now(),
		Snippet:     `body { margin: 0; padding: 24px; background: #f4f4f5; }`,
		TextBody:    `body { margin: 0; padding: 24px; background: #f4f4f5; } 邮箱验证码 1815974036，您好： 您的验证码是： 271099 验证码将在 15 分钟后失效。`,
		HTMLBody:    `<!DOCTYPE html><html><head><style>body { margin: 0; padding: 24px; background: #f4f4f5; }</style></head><body><div><h1>邮箱验证码</h1><p>1815974036，您好：</p><p>您的验证码是：</p><p>271099</p><p>验证码将在 15 分钟后失效。</p></div></body></html>`,
		OTPCode:     "18159740",
	})
	if err != nil {
		t.Fatalf("插入污染测试邮件失败: %v", err)
	}
	_ = st.Close()

	// 模拟升级前状态：清除 migration_otp_v3 标记后重新打开触发自动修复
	rawConn, err := sqlOpenForTest(dbFile)
	if err != nil {
		t.Fatalf("打开测试连接失败: %v", err)
	}
	_, _ = rawConn.Exec(`DELETE FROM settings WHERE key = 'migration_otp_v3'`)
	_ = rawConn.Close()

	reopened, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("重新打开数据库失败: %v", err)
	}
	defer reopened.Close()

	fixed, err := reopened.GetMessage(msgID)
	if err != nil {
		t.Fatalf("读取修复后邮件失败: %v", err)
	}
	if fixed.OTPCode != "271099" {
		t.Fatalf("期望修复后验证码为 271099, 实际得到 %q", fixed.OTPCode)
	}
	if fixed.Snippet == "" || fixed.Snippet[:4] == "body" {
		t.Fatalf("期望修复后摘要已剥离 CSS, 实际得到 %q", fixed.Snippet)
	}
}

func TestFullSyncStateSyncedUIDSetAndSenderKeyBackfill(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "fullsync.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}

	// 1. 新建全量拉取账号应保留 InitialFetchLimit = -1 且 FullSyncDone = false
	fullAcc, err := st.CreateAccount(AccountInput{
		Email:             "archive@gmail.com",
		Provider:          "gmail",
		IMAPHost:          "imap.gmail.com",
		IMAPPort:          993,
		Password:          "abcd efgh ijkl mnop",
		InitialFetchLimit: FullSyncFetchLimit,
	})
	if err != nil {
		t.Fatalf("创建全量账号失败: %v", err)
	}
	if fullAcc.InitialFetchLimit != FullSyncFetchLimit || fullAcc.FullSyncDone {
		t.Fatalf("全量账号初始状态异常: limit=%d, done=%v", fullAcc.InitialFetchLimit, fullAcc.FullSyncDone)
	}

	// 2. 存量普通账号一键切换为全量同步及完成态标记
	normAcc, err := st.CreateAccount(AccountInput{
		Email:    "normal@qq.com",
		Provider: "qq",
		IMAPHost: "imap.qq.com",
		IMAPPort: 993,
		Password: "qqpassword123456",
	})
	if err != nil || normAcc.InitialFetchLimit != 50 {
		t.Fatalf("创建默认50封账号异常: %+v, err=%v", normAcc, err)
	}
	reqAcc, err := st.RequestAccountFullSync(normAcc.ID)
	if err != nil || reqAcc.InitialFetchLimit != FullSyncFetchLimit || reqAcc.FullSyncDone {
		t.Fatalf("RequestAccountFullSync 异常: %+v, err=%v", reqAcc, err)
	}
	if err := st.SetAccountFullSyncDone(normAcc.ID, true); err != nil {
		t.Fatalf("SetAccountFullSyncDone 失败: %v", err)
	}
	doneAcc, _ := st.GetAccount(normAcc.ID)
	if !doneAcc.FullSyncDone {
		t.Fatalf("期望 FullSyncDone=true, 实际 false")
	}

	// 3. 验证 ListSyncedRemoteUIDs 包含已软删除邮件、排除垃圾箱其它目录与本地发件负数 UID
	m1, _, _ := st.SaveMessage(MessageInsert{
		AccountID:   fullAcc.ID,
		Mailbox:     "INBOX",
		UID:         101,
		FromAddress: "billing@stripe.com",
		ToAddress:   "archive@gmail.com",
		Subject:     "Invoice 101",
		ReceivedAt:  time.Now(),
	})
	m2, _, _ := st.SaveMessage(MessageInsert{
		AccountID:   fullAcc.ID,
		Mailbox:     "INBOX",
		UID:         202,
		FromAddress: "billing@stripe.com",
		ToAddress:   "archive@gmail.com",
		Subject:     "Deleted 202",
		ReceivedAt:  time.Now(),
	})
	_, _ = st.SoftDeleteMessages([]int64{m2})
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   fullAcc.ID,
		Mailbox:     "Spam",
		UID:         303,
		FromAddress: "spam@bad.example",
		ToAddress:   "archive@gmail.com",
		Subject:     "Spam 303",
		ReceivedAt:  time.Now(),
	})
	_, _ = st.SaveOutboundMessage(MessageInsert{
		AccountID:   fullAcc.ID,
		FromAddress: "archive@gmail.com",
		ToAddress:   "Billing@Stripe.com",
		Subject:     "Re: Invoice 101",
		TextBody:    "Paid!",
		ReceivedAt:  time.Now().Add(time.Second),
	})

	uidSet, err := st.ListSyncedRemoteUIDs(fullAcc.ID, "INBOX")
	if err != nil {
		t.Fatalf("ListSyncedRemoteUIDs 失败: %v", err)
	}
	if _, ok := uidSet[101]; !ok {
		t.Fatalf("缺少正常邮件 UID 101: %v", uidSet)
	}
	if _, ok := uidSet[202]; !ok {
		t.Fatalf("已软删除邮件 UID 202 必须保留在已同步集合防重复拉回: %v", uidSet)
	}
	if _, ok := uidSet[303]; ok || len(uidSet) != 2 {
		t.Fatalf("不应混入 Spam 目录或本地发件 UID: %v (m1=%d)", uidSet, m1)
	}

	// 4. 模拟旧版数据库 sender_key 为空，重新打开后应自动回填并命中索引聚合会话
	_ = st.Close()
	rawConn, err := sqlOpenForTest(dbFile)
	if err != nil {
		t.Fatalf("打开测试连接失败: %v", err)
	}
	_, _ = rawConn.Exec(`UPDATE messages SET sender_key = ''`)
	_ = rawConn.Close()

	reopened, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("重新打开并迁移 sender_key 失败: %v", err)
	}
	defer reopened.Close()

	threads, totalThreads, err := reopened.ListSenderThreads(ThreadQuery{AccountID: fullAcc.ID})
	if err != nil || totalThreads != 2 {
		t.Fatalf("sender_key 索引回填后聚合会话异常: total=%d, threads=%+v, err=%v", totalThreads, threads, err)
	}
	chatItems, chatTotal, err := reopened.ListChatMessages(ChatMessageQuery{
		AccountID: fullAcc.ID,
		SenderKey: "billing@stripe.com",
	})
	if err != nil || chatTotal != 2 || len(chatItems) != 2 {
		t.Fatalf("双向对话归并查询异常: total=%d, err=%v", chatTotal, err)
	}
}
