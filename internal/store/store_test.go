package store

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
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
		PRAGMA user_version = 0;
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
		Email:    "1234567890@qq.com",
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
		Subject:     "[示例服务站] 邮箱验证码",
		FromName:    "示例服务站",
		FromAddress: "noreply@service.example.com",
		ToAddress:   "1234567890@qq.com",
		ReceivedAt:  time.Now(),
		Snippet:     `body { margin: 0; padding: 24px; background: #f4f4f5; }`,
		TextBody:    `body { margin: 0; padding: 24px; background: #f4f4f5; } 邮箱验证码 1234567890，您好： 您的验证码是： 271099 验证码将在 15 分钟后失效。`,
		HTMLBody:    `<!DOCTYPE html><html><head><style>body { margin: 0; padding: 24px; background: #f4f4f5; }</style></head><body><div><h1>邮箱验证码</h1><p>1234567890，您好：</p><p>您的验证码是：</p><p>271099</p><p>验证码将在 15 分钟后失效。</p></div></body></html>`,
		OTPCode:     "12345678",
	})
	if err != nil {
		t.Fatalf("插入污染测试邮件失败: %v", err)
	}
	_ = st.Close()

	// 模拟升级前状态：仅存在旧版 migration_otp_v6='1' 标记且尚未写入新版 otpBackfillMigrationKey 时，重新打开应自动增量回填（包括小写混合验证码 6634f0、繁体中文一次性验证码 555318、Qoder 跨行邮箱验证码 704509、Steam 5 位纯字母令牌 NFPCH、GitHub launch code 17653194 与 iCloud Hide My Email 平台纠偏）
	spaceshipID, msTradID, qoderID, steamID, ghLaunchID, err := func() (int64, int64, int64, int64, int64, error) {
		tmpSt, oErr := Open(dbFile, vault)
		if oErr != nil {
			return 0, 0, 0, 0, 0, oErr
		}
		defer tmpSt.Close()
		spID, _, spErr := tmpSt.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         568,
			Subject:     "安全警报：检测到新设备或新位置登录尝试",
			FromName:    "Spaceship",
			FromAddress: "alert@spaceship.com",
			ToAddress:   "1234567890@qq.com",
			ReceivedAt:  time.Now(),
			Snippet:     "只需将临时验证码复制并粘贴到 Spaceship 网站上的验证表单中。",
			TextBody:    "只需将临时验证码复制并粘贴到 Spaceship 网站上的验证表单中。\n\n6634f0\n\n该代码将在发出请求后三十分钟失效。\n\n用户名：\n\nUser3333",
			OTPCode:     "",
		})
		if spErr != nil {
			return 0, 0, 0, 0, 0, spErr
		}
		tradID, _, tradErr := tmpSt.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         569,
			Subject:     "您的一次性驗證碼",
			FromName:    "Microsoft 帳戶小組",
			FromAddress: "account-security-noreply@accountprotection.microsoft.com",
			ToAddress:   "demo.user@example.com",
			ReceivedAt:  time.Now(),
			Snippet:     "您的一次性驗證碼為:555318",
			TextBody:    "您的一次性驗證碼為:555318\n\n隱私權聲明: https://go.microsoft.com/fwlink/?LinkId=521839",
			OTPCode:     "",
			VerifyURL:   "https://go.microsoft.com/fwlink/?LinkId=521839",
		})
		if tradErr != nil {
			return 0, 0, 0, 0, 0, tradErr
		}
		qdID, _, qdErr := tmpSt.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         570,
			Subject:     "你的邮箱验证码",
			FromName:    "Qoder",
			FromAddress: "noreply@qoder.com",
			ToAddress:   "ilikegeminiai+qszuu0xd2@gmail.com",
			ReceivedAt:  time.Now(),
			Snippet:     "请使用以下验证码登录 Qoder 账号 ilikegeminiai+qszuu0xd2@gmail.com： 704509",
			TextBody:    "你的邮箱验证码\n\n请使用以下验证码登录 Qoder 账号 ilikegeminiai+qszuu0xd2@gmail.com：\n\n704509\n\n验证码有效期 10 分钟。",
			OTPCode:     "",
		})
		if qdErr != nil {
			return 0, 0, 0, 0, 0, qdErr
		}
		stID, _, stErr := tmpSt.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         571,
			Subject:     "您的 Steam 帐户：从新电脑访问",
			FromName:    "Steam Support",
			FromAddress: "noreply@steampowered.com",
			ToAddress:   "1234567890@qq.com",
			ReceivedAt:  time.Now(),
			Snippet:     "登录代码 NFPCH",
			TextBody:    "czjcyr，您好！\n\n看起来您正在尝试使用新设备登录。此处是您访问帐户所需的\nSteam 令牌验证码：\n\n请求来自\n中国\n\n登录代码\nNFPCH\n\n不是您？",
			OTPCode:     "",
		})
		if stErr != nil {
			return 0, 0, 0, 0, 0, stErr
		}
		ghID, _, ghErr := tmpSt.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         572,
			Subject:     "🚀 Your GitHub launch code",
			FromName:    "GitHub",
			FromAddress: "noreply_at_github_com_a1b2c3d4_5678@icloud.com",
			ToAddress:   "chenzijie0511@163.com",
			ReceivedAt:  time.Now(),
			Snippet:     "Here's your GitHub launch code!",
			TextBody:    "Here's your GitHub launch code!\n\nContinue signing up for GitHub by entering the code below:\n\n17653194\n\nNot able to enter the code? Paste the following link into your browser:\nhttps://github.com/account_verifications/confirm/ac70a17c-b34e-4bdf-9479-3abe1ed584c1/17653194",
			OTPCode:     "",
			VerifyURL:   "https://github.com/account_verifications/confirm/ac70a17c-b34e-4bdf-9479-3abe1ed584c1/17653194",
		})
		var opaqueRelayID int64
		if ghErr == nil {
			_, _ = tmpSt.writeDB.Exec(`UPDATE messages SET otp_platform = 'Apple' WHERE id = ?`, ghID)
			opaqueRelayID, _, ghErr = tmpSt.SaveMessage(MessageInsert{
				AccountID:   acc.ID,
				UID:         573,
				Subject:     "2FA 设置代码",
				FromName:    "HeroSMS",
				FromAddress: "opaque123@private.icloud.com",
				ToAddress:   "chenzijie0511@163.com",
				ReceivedAt:  time.Now(),
				Snippet:     "您的 HeroSMS 账户 2FA 设置代码为：394812",
				TextBody:    "您好，您的 HeroSMS 账户 2FA 设置代码为：\n\n394812\n\n请在 10 分钟内完成绑定。",
				OTPCode:     "",
			})
			if ghErr == nil {
				_, _ = tmpSt.writeDB.Exec(`UPDATE messages SET otp_platform = 'Apple' WHERE id = ?`, opaqueRelayID)
			}
		}
		_ = opaqueRelayID
		return spID, tradID, qdID, stID, ghID, ghErr
	}()
	if err != nil {
		t.Fatalf("插入待回填邮件失败: %v", err)
	}

	rawConn, err := sqlOpenForTest(dbFile)
	if err != nil {
		t.Fatalf("打开测试连接失败: %v", err)
	}
	_, _ = rawConn.Exec(`INSERT OR REPLACE INTO settings(key, value) VALUES('migration_otp_v6', '1')`)
	_, _ = rawConn.Exec(`DELETE FROM settings WHERE key = ?`, otpBackfillMigrationKey)
	_, _ = rawConn.Exec(`DELETE FROM settings WHERE key = ?`, otpMetaBackfillKey)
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

	fixedSpaceship, err := reopened.GetMessage(spaceshipID)
	if err != nil {
		t.Fatalf("读取回填后 Spaceship 邮件失败: %v", err)
	}
	if fixedSpaceship.OTPCode != "6634f0" {
		t.Fatalf("期望旧库升级自动回填小写混合验证码 6634f0, 实际得到 %q", fixedSpaceship.OTPCode)
	}

	fixedMSTrad, err := reopened.GetMessage(msTradID)
	if err != nil {
		t.Fatalf("读取回填后 Microsoft 繁体验证码邮件失败: %v", err)
	}
	if fixedMSTrad.OTPCode != "555318" {
		t.Fatalf("期望旧库升级自动回填繁体验证码 555318, 实际得到 %q", fixedMSTrad.OTPCode)
	}
	if fixedMSTrad.VerifyURL != "" {
		t.Fatalf("期望旧库升级自动清除误判的微软隐私声明链接, 实际得到 %q", fixedMSTrad.VerifyURL)
	}
	if fixedMSTrad.OTPPlatform != "Microsoft" {
		t.Fatalf("期望旧库升级自动补齐 OTPPlatform=Microsoft, 实际得到 %q", fixedMSTrad.OTPPlatform)
	}

	fixedQoder, err := reopened.GetMessage(qoderID)
	if err != nil {
		t.Fatalf("读取回填后 Qoder 邮件失败: %v", err)
	}
	if fixedQoder.OTPCode != "704509" {
		t.Fatalf("期望旧库升级自动回填 Qoder 验证码 704509, 实际得到 %q", fixedQoder.OTPCode)
	}
	if fixedQoder.OTPTTLSec != 600 {
		t.Fatalf("期望旧库升级自动补齐 Qoder 有效期 600 秒, 实际得到 %d", fixedQoder.OTPTTLSec)
	}

	fixedSteam, err := reopened.GetMessage(steamID)
	if err != nil {
		t.Fatalf("读取回填后 Steam 邮件失败: %v", err)
	}
	if fixedSteam.OTPCode != "NFPCH" {
		t.Fatalf("期望旧库升级自动回填 Steam 5 位纯字母令牌 NFPCH, 实际得到 %q", fixedSteam.OTPCode)
	}

	fixedGHLaunch, err := reopened.GetMessage(ghLaunchID)
	if err != nil {
		t.Fatalf("读取回填后 GitHub launch code 邮件失败: %v", err)
	}
	if fixedGHLaunch.OTPCode != "17653194" {
		t.Fatalf("期望旧库升级自动回填 GitHub launch code 17653194, 实际得到 %q", fixedGHLaunch.OTPCode)
	}
	if fixedGHLaunch.OTPPlatform != "GitHub" {
		t.Fatalf("期望旧库升级自动将 iCloud 转发的 GitHub 邮件平台从 Apple 纠偏为 GitHub, 实际得到 %q", fixedGHLaunch.OTPPlatform)
	}

	var opaquePlat, opaqueCode string
	if err := reopened.readDB.QueryRow(`SELECT otp_code, otp_platform FROM messages WHERE account_id = ? AND uid = 573`, acc.ID).Scan(&opaqueCode, &opaquePlat); err != nil {
		t.Fatalf("读取不透明中继回填邮件失败: %v", err)
	}
	if opaqueCode != "394812" || opaquePlat != "" {
		t.Fatalf("期望不透明中继邮件自动回填验证码 394812 且清除误标的 Apple 平台, 实际 code=%q plat=%q", opaqueCode, opaquePlat)
	}

	// 验证二次同步自愈、归档发件人收到新验证码自动出档、以及会话摘要未读鲜码不被后续通知冲空
	healID, _, err := reopened.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         901,
		Subject:     "Temp mail",
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "me@gmail.com",
		ReceivedAt:  time.Now().Add(-2 * time.Minute),
		OTPCode:     "",
	})
	if err != nil {
		t.Fatalf("插入初始无码记录失败: %v", err)
	}
	_, _, err = reopened.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         901,
		Subject:     "Temp mail",
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "me@gmail.com",
		ReceivedAt:  time.Now().Add(-2 * time.Minute),
		OTPCode:     "654321",
	})
	if err != nil {
		t.Fatalf("二次同步补写失败: %v", err)
	}
	healedMsg, _ := reopened.GetMessage(healID)
	if healedMsg.OTPCode != "654321" {
		t.Fatalf("期望二次同步自动补齐 OTPCode=654321, 实际得到 %q", healedMsg.OTPCode)
	}

	if err := reopened.UpdateSenderPref("noreply@github.com", "archive"); err != nil {
		t.Fatalf("归档发件人失败: %v", err)
	}
	_, _, _ = reopened.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         902,
		Subject:     "Your GitHub launch code",
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "me@gmail.com",
		ReceivedAt:  time.Now().Add(-1 * time.Minute),
		OTPCode:     "17653194",
		IsRead:      false,
	})
	_, _, _ = reopened.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         903,
		Subject:     "[GitHub] A new device signed in",
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "me@gmail.com",
		ReceivedAt:  time.Now(),
		OTPCode:     "",
		IsRead:      false,
	})
	threadsAfterFollowup, _, _, err := reopened.ListSenderThreadsWithCounts(ThreadQuery{AccountID: acc.ID, Category: "all"})
	if err != nil {
		t.Fatalf("查询跟进通知后的会话列表失败: %v", err)
	}
	foundGH := false
	for _, th := range threadsAfterFollowup {
		if th.SenderKey == "noreply@github.com" {
			foundGH = true
			if th.IsArchived {
				t.Fatalf("收到新验证码后发件人应自动解除归档状态")
			}
			if th.LastOTPCode != "17653194" {
				t.Fatalf("未读鲜码不应被紧随其后的安全提醒冲空: got=%q, want=17653194", th.LastOTPCode)
			}
		}
	}
	if !foundGH {
		t.Fatalf("主会话列表中未找到自动出档的 noreply@github.com")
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
	_, _ = rawConn.Exec(`PRAGMA user_version = 0; UPDATE messages SET sender_key = ''`)
	_ = rawConn.Close()

	reopened, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("重新打开并迁移 sender_key 失败: %v", err)
	}
	defer reopened.Close()

	threads, totalThreads, err := reopened.ListSenderThreads(ThreadQuery{AccountID: fullAcc.ID})
	if err != nil || totalThreads != 1 || threads[0].SenderKey != "billing@stripe.com" {
		t.Fatalf("sender_key 索引回填后默认主列表聚合会话异常（应隔离纯 Spam）: total=%d, threads=%+v, err=%v", totalThreads, threads, err)
	}
	spamThreads, spamTotal, err := reopened.ListSenderThreads(ThreadQuery{AccountID: fullAcc.ID, Search: "Spam 303"})
	if err != nil || spamTotal != 1 || spamThreads[0].SenderKey != "spam@bad.example" {
		t.Fatalf("sender_key 索引回填后全局搜索 Spam 会话异常: total=%d, threads=%+v, err=%v", spamTotal, spamThreads, err)
	}
	chatItems, chatTotal, err := reopened.ListChatMessages(ChatMessageQuery{
		AccountID: fullAcc.ID,
		SenderKey: "billing@stripe.com",
	})
	if err != nil || chatTotal != 2 || len(chatItems) != 2 {
		t.Fatalf("双向对话归并查询异常: total=%d, err=%v", chatTotal, err)
	}
}

func TestSenderCategoriesBatchPrefsAndTriagePlan(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "triage.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	defer st.Close()

	// 空库分拣计划应返回非 nil 空切片，避免 JSON 序列化为 null
	emptyPlan, err := st.GetTGTriagePlan(0)
	if err != nil {
		t.Fatalf("空库 GetTGTriagePlan 失败: %v", err)
	}
	if emptyPlan.UnreadOTPIDs == nil || emptyPlan.FeedSenders == nil || emptyPlan.TotalCleanable != 0 {
		t.Fatalf("空库分拣计划返回值异常: %+v", emptyPlan)
	}

	acc, err := st.CreateAccount(AccountInput{
		Email:    "me@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "abcd efgh ijkl mnop",
	})
	if err != nil {
		t.Fatalf("创建测试账号失败: %v", err)
	}

	now := time.Now()
	// 1. 人物联系人：普通个人邮箱（含易混淆字母名 abbott）
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         1,
		FromName:    "Alice Abbott",
		FromAddress: "abbott@gmail.com",
		ToAddress:   "me@gmail.com",
		Subject:     "Weekend dinner?",
		ReceivedAt:  now.Add(-2 * time.Hour),
		IsRead:      false,
	})
	// 2. 原本是 support@ 通知邮箱，但因我方主动回复过（outboundCount > 0），应自动归为 people
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         2,
		FromName:    "Partner Support",
		FromAddress: "support@partner.io",
		ToAddress:   "me@gmail.com",
		Subject:     "Contract question",
		ReceivedAt:  now.Add(-3 * time.Hour),
		IsRead:      true,
	})
	_, _ = st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		FromAddress: "me@gmail.com",
		ToAddress:   "support@partner.io",
		Subject:     "Re: Contract question",
		TextBody:    "Signed and attached.",
		ReceivedAt:  now.Add(-90 * time.Minute),
	})
	// 3. 通知/订阅会话 A：超 24 小时的未读验证码邮件（feeds）
	oldOTPID, _, _ := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         3,
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "me@gmail.com",
		Subject:     "Your GitHub launch code",
		OTPCode:     "819203",
		ReceivedAt:  now.Add(-30 * time.Hour),
		IsRead:      false,
	})
	// 即使给 noreply 发过信，明显的 noreply 仍应保持为 feeds
	_, _ = st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		FromAddress: "me@gmail.com",
		ToAddress:   "noreply@github.com",
		Subject:     "accidental reply",
		ReceivedAt:  now.Add(-29 * time.Hour),
	})
	// 4. 通知/订阅会话 B：24 小时内的新鲜未读验证码（feeds）
	freshOTPID, _, _ := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         4,
		FromName:    "Vercel",
		FromAddress: "system@notifications.vercel.com",
		ToAddress:   "me@gmail.com",
		Subject:     "Login verification",
		OTPCode:     "445566",
		ReceivedAt:  now.Add(-10 * time.Minute),
		IsRead:      false,
	})
	// 5. 通知/订阅会话 C：带星标的账单邮件（feeds，但因含星标不应进入一键归档候选）
	starredMsgID, _, _ := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         5,
		FromName:    "Stripe",
		FromAddress: "receipts@stripe.com",
		ToAddress:   "me@gmail.com",
		Subject:     "Invoice paid",
		ReceivedAt:  now.Add(-20 * time.Minute),
		IsRead:      true,
	})
	_, _ = st.SetMessagesStarred([]int64{starredMsgID}, true)

	// 验证全部、people、feeds 过滤时 CategoryCounts 始终稳定为 {All:5, People:2, Feeds:3}
	allList, allTotal, countsAll, err := st.ListSenderThreadsWithCounts(ThreadQuery{AccountID: acc.ID, Category: "all"})
	if err != nil || allTotal != 5 || len(allList) != 5 {
		t.Fatalf("查询全部会话失败: total=%d, len=%d, err=%v", allTotal, len(allList), err)
	}
	wantCounts := CategoryCounts{All: 5, People: 2, Feeds: 3}
	if countsAll != wantCounts {
		t.Fatalf("CategoryCounts(all) 不预期: got=%+v, want=%+v", countsAll, wantCounts)
	}

	peopleList, peopleTotal, countsWhenPeople, err := st.ListSenderThreadsWithCounts(ThreadQuery{AccountID: acc.ID, Category: "people"})
	if err != nil || peopleTotal != 2 || len(peopleList) != 2 || countsWhenPeople != wantCounts {
		t.Fatalf("people 过滤或跨 Tab 计数异常: total=%d, counts=%+v, err=%v", peopleTotal, countsWhenPeople, err)
	}

	feedsList, feedsTotal, countsWhenFeeds, err := st.ListSenderThreadsWithCounts(ThreadQuery{AccountID: acc.ID, Category: "feeds"})
	if err != nil || feedsTotal != 3 || len(feedsList) != 3 || countsWhenFeeds != wantCounts {
		t.Fatalf("feeds 过滤或跨 Tab 计数异常: total=%d, counts=%+v, err=%v", feedsTotal, countsWhenFeeds, err)
	}

	// 验证手动覆盖 set_people / set_feeds / clear_category
	if affected, err := st.UpdateSenderPrefsBatch([]string{"noreply@github.com"}, "set_people"); err != nil || affected != 1 {
		t.Fatalf("set_people 失败: affected=%d, err=%v", affected, err)
	}
	_, _, countsAfterSetPeople, _ := st.ListSenderThreadsWithCounts(ThreadQuery{AccountID: acc.ID, Category: "feeds"})
	if countsAfterSetPeople != (CategoryCounts{All: 5, People: 3, Feeds: 2}) {
		t.Fatalf("set_people 后计数异常: %+v", countsAfterSetPeople)
	}

	if _, err := st.UpdateSenderPrefsBatch([]string{"abbott@gmail.com"}, "set_feeds"); err != nil {
		t.Fatalf("set_feeds 失败: %v", err)
	}
	_, _, countsAfterSetFeeds, _ := st.ListSenderThreadsWithCounts(ThreadQuery{AccountID: acc.ID})
	if countsAfterSetFeeds != (CategoryCounts{All: 5, People: 2, Feeds: 3}) {
		t.Fatalf("set_feeds 后计数异常: %+v", countsAfterSetFeeds)
	}

	if _, err := st.UpdateSenderPrefsBatch([]string{"noreply@github.com", "abbott@gmail.com"}, "clear_category"); err != nil {
		t.Fatalf("批量 clear_category 失败: %v", err)
	}
	_, _, countsRestored, _ := st.ListSenderThreadsWithCounts(ThreadQuery{AccountID: acc.ID})
	if countsRestored != wantCounts {
		t.Fatalf("clear_category 后未恢复自动分类计数: %+v", countsRestored)
	}

	// 验证一分钟快速分拣计划：2 封未读 OTP（其中 1 封超 24h）+ 2 个可归档 feeds（排除星标 Stripe）
	plan, err := st.GetTGTriagePlan(acc.ID)
	if err != nil {
		t.Fatalf("GetTGTriagePlan 失败: %v", err)
	}
	if plan.UnreadOTPCount != 2 || plan.StaleUnreadOTPCount != 1 || len(plan.UnreadOTPIDs) != 2 {
		t.Fatalf("未读验证码分拣统计异常: %+v", plan)
	}
	if plan.UnreadOTPIDs[0] != freshOTPID || plan.UnreadOTPIDs[1] != oldOTPID {
		t.Fatalf("UnreadOTPIDs 排序异常: got=%v, want=[%d,%d]", plan.UnreadOTPIDs, freshOTPID, oldOTPID)
	}
	if len(plan.FeedSenders) != 2 || plan.TotalCleanable != 4 {
		t.Fatalf("可归档订阅源候选统计异常（应排除星标会话）: %+v", plan)
	}

	// 验证批量去重归档与取消归档
	affected, err := st.UpdateSenderPrefsBatch([]string{"  noreply@github.com ", "", "SYSTEM@notifications.vercel.com", "noreply@github.com"}, "archive")
	if err != nil || affected != 2 {
		t.Fatalf("批量归档失败: affected=%d, err=%v", affected, err)
	}
	archSummary, _ := st.GetArchivedSummary(acc.ID)
	if archSummary.ThreadCount != 2 {
		t.Fatalf("批量归档后归档夹会话数异常: %+v", archSummary)
	}
	if affected, err := st.UpdateSenderPrefsBatch([]string{"noreply@github.com", "system@notifications.vercel.com"}, "unarchive"); err != nil || affected != 2 {
		t.Fatalf("批量取消归档失败: affected=%d, err=%v", affected, err)
	}

	// 验证不含 category_override 列的旧版 sender_prefs 表平滑升级无损保留置顶/静音状态
	_ = st.Close()
	legacyConn, err := sqlOpenForTest(dbFile)
	if err != nil {
		t.Fatalf("打开旧表测试连接失败: %v", err)
	}
	_, err = legacyConn.Exec(`
		PRAGMA user_version = 0;
		DROP TABLE sender_prefs;
		CREATE TABLE sender_prefs (
			sender_key TEXT PRIMARY KEY,
			is_pinned INTEGER NOT NULL DEFAULT 0,
			pinned_at DATETIME,
			is_muted INTEGER NOT NULL DEFAULT 0,
			is_archived INTEGER NOT NULL DEFAULT 0,
			updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		INSERT INTO sender_prefs(sender_key, is_pinned, is_muted, is_archived) VALUES ('abbott@gmail.com', 1, 1, 0);
	`)
	_ = legacyConn.Close()
	if err != nil {
		t.Fatalf("模拟旧版 sender_prefs 表失败: %v", err)
	}

	reopened, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("旧版 sender_prefs 平滑迁移失败: %v", err)
	}
	defer reopened.Close()
	if !reopened.IsSenderMuted("abbott@gmail.com") {
		t.Fatalf("迁移后旧有静音状态丢失")
	}
	if _, err := reopened.UpdateSenderPrefsBatch([]string{"abbott@gmail.com"}, "set_feeds"); err != nil {
		t.Fatalf("迁移后写入 category_override 失败: %v", err)
	}
}

func TestBulkMessageBoolColumnChunking(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "bulk_chunk.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:    "bulk@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret",
	})
	if err != nil {
		t.Fatalf("创建测试账号失败: %v", err)
	}

	const totalMsgs = 1250
	ids := make([]int64, 0, totalMsgs+5)
	now := time.Now()
	for i := 1; i <= totalMsgs; i++ {
		id, inserted, err := st.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         uint32(i),
			FromName:    "Service Bot",
			FromAddress: "noreply@example.com",
			ToAddress:   "bulk@example.com",
			Subject:     fmt.Sprintf("Code #%d", i),
			OTPCode:     "123456",
			ReceivedAt:  now.Add(-time.Duration(i) * time.Second),
			IsRead:      false,
		})
		if err != nil || !inserted {
			t.Fatalf("插入第 %d 封邮件失败: inserted=%v, err=%v", i, inserted, err)
		}
		ids = append(ids, id)
	}
	// 混入重复 ID 与非法 0 值，验证去重与超千条 SQLite 参数分片更新
	ids = append(ids, ids[0], ids[totalMsgs-1], 0, -5)

	targets, err := st.SetMessagesRead(ids, true)
	if err != nil {
		t.Fatalf("超千封邮件分片标为已读失败: %v", err)
	}
	if len(targets) != totalMsgs {
		t.Fatalf("返回 Flag 回写目标数异常: got=%d, want=%d", len(targets), totalMsgs)
	}
	counts, err := st.GetOverviewCounts()
	if err != nil || counts.Unread != 0 {
		t.Fatalf("批量标已读后未读计数异常: counts=%+v, err=%v", counts, err)
	}

	undoTargets, err := st.SetMessagesRead(ids, false)
	if err != nil || len(undoTargets) != totalMsgs {
		t.Fatalf("超千封邮件分片撤销未读失败: len=%d, err=%v", len(undoTargets), err)
	}
	countsAfterUndo, _ := st.GetOverviewCounts()
	if countsAfterUndo.Unread != totalMsgs {
		t.Fatalf("撤销后未读计数未恢复: got=%d, want=%d", countsAfterUndo.Unread, totalMsgs)
	}
}

func TestTGScenesSortingAndCustomFolders(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "folders_scenes.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	defer st.Close()

	accWork, err := st.CreateAccount(AccountInput{
		Email:    "work@company.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "work pass 1234",
	})
	if err != nil {
		t.Fatal(err)
	}
	accPersonal, err := st.CreateAccount(AccountInput{
		Email:    "personal@qq.com",
		Provider: "qq",
		IMAPHost: "imap.qq.com",
		IMAPPort: 993,
		Password: "personal pass 5678",
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now()
	// 1. security 场景：验证码邮件 (total=1, unread=0)
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   accPersonal.ID,
		UID:         1,
		FromName:    "OpenAI Security",
		FromAddress: "noreply@tm.openai.com",
		ToAddress:   "personal@qq.com",
		Subject:     "Your login code is 998877",
		OTPCode:     "998877",
		ReceivedAt:  now.Add(-5 * time.Minute),
		IsRead:      true,
	})
	// 2. billing 场景：账单收据 + 星标 (total=2, unread=0, starred=1)
	billMsg1, _, _ := st.SaveMessage(MessageInsert{
		AccountID:   accWork.ID,
		UID:         2,
		FromName:    "Stripe Billing",
		FromAddress: "receipts@stripe.com",
		ToAddress:   "work@company.com",
		Subject:     "Invoice #1024 receipt",
		ReceivedAt:  now.Add(-30 * time.Minute),
		IsRead:      true,
	})
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   accWork.ID,
		UID:         3,
		FromName:    "Stripe Billing",
		FromAddress: "receipts@stripe.com",
		ToAddress:   "work@company.com",
		Subject:     "Invoice #1025 receipt",
		ReceivedAt:  now.Add(-20 * time.Minute),
		IsRead:      true,
	})
	_, _ = st.SetMessagesStarred([]int64{billMsg1}, true)

	// 3. dev 场景：Cloudflare 告警，高频 3 封全部已读 (total=3, unread=0)
	for i := 0; i < 3; i++ {
		_, _, _ = st.SaveMessage(MessageInsert{
			AccountID:   accWork.ID,
			UID:         uint32(10 + i),
			FromName:    "Cloudflare",
			FromAddress: "noreply@notify.cloudflare.com",
			ToAddress:   "work@company.com",
			Subject:     "Worker deploy alert",
			ReceivedAt:  now.Add(-time.Duration(40-i) * time.Minute),
			IsRead:      true,
		})
	}

	// 4. people 场景：真人客户来信，未读 (total=1, unread=1)
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   accPersonal.ID,
		UID:         20,
		FromName:    "Linus",
		FromAddress: "linus@kernel.org",
		ToAddress:   "personal@qq.com",
		Subject:     "Patch review",
		ReceivedAt:  now.Add(-2 * time.Hour),
		IsRead:      false,
	})

	// 5. promo 场景：普通周刊订阅 (total=1, unread=0)
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   accPersonal.ID,
		UID:         21,
		FromName:    "Design Weekly",
		FromAddress: "newsletter@mail.designweekly.io",
		ToAddress:   "personal@qq.com",
		Subject:     "Issue #88",
		ReceivedAt:  now.Add(-3 * time.Hour),
		IsRead:      true,
	})

	// 验证 5 大智能场景确定性推断
	allThreads, total, _, err := st.ListSenderThreadsWithCounts(ThreadQuery{})
	if err != nil || total != 5 {
		t.Fatalf("ListSenderThreadsWithCounts 异常: total=%d, err=%v", total, err)
	}
	sceneBySender := make(map[string]string)
	for _, th := range allThreads {
		sceneBySender[th.SenderKey] = th.Scene
	}
	wantScenes := map[string]string{
		"noreply@tm.openai.com":           "security",
		"receipts@stripe.com":             "billing",
		"noreply@notify.cloudflare.com":   "dev",
		"linus@kernel.org":                "people",
		"newsletter@mail.designweekly.io": "promo",
	}
	for sk, want := range wantScenes {
		if sceneBySender[sk] != want {
			t.Fatalf("联系人 %s 场景推断不符: got=%q, want=%q", sk, sceneBySender[sk], want)
		}
	}

	// 验证手动场景覆盖 set_scene:billing 与 clear_scene
	if _, err := st.UpdateSenderPrefsBatch([]string{"newsletter@mail.designweekly.io"}, "set_scene:billing"); err != nil {
		t.Fatalf("set_scene:billing 失败: %v", err)
	}
	afterOv, _, _, _ := st.ListSenderThreadsWithCounts(ThreadQuery{})
	for _, th := range afterOv {
		if th.SenderKey == "newsletter@mail.designweekly.io" && (th.Scene != "billing" || th.SceneOverride != "billing") {
			t.Fatalf("手动覆盖场景未生效: %+v", th)
		}
	}
	_, _ = st.UpdateSenderPrefsBatch([]string{"newsletter@mail.designweekly.io"}, "clear_scene")

	// 验证 unread_first 排序：未读 Linus 排第 1，星标已读 Stripe 排第 2
	unreadSorted, _, _, err := st.ListSenderThreadsWithCounts(ThreadQuery{SortBy: "unread_first"})
	if err != nil || len(unreadSorted) != 5 {
		t.Fatalf("unread_first 查询失败: %v", err)
	}
	if unreadSorted[0].SenderKey != "linus@kernel.org" || unreadSorted[1].SenderKey != "receipts@stripe.com" {
		t.Fatalf("unread_first 排序结果不符: [0]=%s, [1]=%s", unreadSorted[0].SenderKey, unreadSorted[1].SenderKey)
	}

	// 验证 volume 排序：3 封 Cloudflare 排第 1，2 封 Stripe 排第 2
	volSorted, _, _, err := st.ListSenderThreadsWithCounts(ThreadQuery{SortBy: "volume"})
	if err != nil || len(volSorted) != 5 {
		t.Fatalf("volume 查询失败: %v", err)
	}
	if volSorted[0].SenderKey != "noreply@notify.cloudflare.com" || volSorted[1].SenderKey != "receipts@stripe.com" {
		t.Fatalf("volume 排序结果不符: [0]=%s(%d), [1]=%s(%d)", volSorted[0].SenderKey, volSorted[0].TotalCount, volSorted[1].SenderKey, volSorted[1].TotalCount)
	}

	// 验证自定义文件夹：整箱绑定 accWork (Stripe + Cloudflare) + 显式绑定联系人 linus@kernel.org -> 共 3 个会话、1 封未读
	createdFolder, err := st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "核心工作台",
		Icon:       "briefcase",
		Color:      "emerald",
		SenderKeys: []string{"linus@kernel.org"},
		AccountIDs: []int64{accWork.ID},
	})
	if err != nil {
		t.Fatalf("CreateTGCustomFolder 失败: %v", err)
	}
	if createdFolder.ThreadCount != 3 || createdFolder.UnreadCount != 1 {
		t.Fatalf("自定义文件夹统计不预期: %+v", createdFolder)
	}

	folderThreads, fTotal, fCatCounts, err := st.ListSenderThreadsWithCounts(ThreadQuery{FolderID: createdFolder.ID})
	if err != nil || fTotal != 3 || len(folderThreads) != 3 {
		t.Fatalf("按 FolderID 过滤异常: total=%d, len=%d, err=%v", fTotal, len(folderThreads), err)
	}
	if fCatCounts != (CategoryCounts{All: 3, People: 1, Feeds: 2}) {
		t.Fatalf("自定义文件夹内 CategoryCounts 异常: %+v", fCatCounts)
	}

	// 验证快捷成员切换 UpdateTGFolderMembership（加入/移出 OpenAI）
	inFolder, err := st.UpdateTGFolderMembership(createdFolder.ID, "noreply@tm.openai.com", "toggle")
	if err != nil || !inFolder {
		t.Fatalf("toggle 加入文件夹失败: inFolder=%v, err=%v", inFolder, err)
	}
	foldersAfterAdd, _ := st.ListTGCustomFolders()
	if len(foldersAfterAdd) != 1 || foldersAfterAdd[0].ThreadCount != 4 {
		t.Fatalf("加入联系人后文件夹会话数异常: %+v", foldersAfterAdd)
	}
	inFolder, err = st.UpdateTGFolderMembership(createdFolder.ID, "noreply@tm.openai.com", "toggle")
	if err != nil || inFolder {
		t.Fatalf("toggle 移出文件夹失败: inFolder=%v, err=%v", inFolder, err)
	}

	// 验证删除自定义文件夹
	if err := st.DeleteTGCustomFolder(createdFolder.ID); err != nil {
		t.Fatalf("DeleteTGCustomFolder 失败: %v", err)
	}
	emptyAfterDel, _, _, _ := st.ListSenderThreadsWithCounts(ThreadQuery{FolderID: createdFolder.ID})
	if len(emptyAfterDel) != 0 {
		t.Fatalf("已删除文件夹过滤应返回空切片: %+v", emptyAfterDel)
	}

	// 验证发件人域名后缀/通配规则自动归入（子域名命中、点号边界防误杀、拦截全匹配脏串）及文件夹拖拽重排
	if NormalizeFolderPattern("*") != "" || NormalizeFolderPattern("*@*") != "" {
		t.Fatalf("全匹配脏通配串应被拦截")
	}
	if !MatchFolderPattern("*@*.edu.cn", "dean@cs.tsinghua.edu.cn") || MatchFolderPattern("*@*.edu.cn", "spam@fakeedu.cn") {
		t.Fatalf("*.edu.cn 域名后缀点号边界匹配异常")
	}
	if !MatchFolderPattern("openai.com", "noreply@tm.openai.com") || MatchFolderPattern("openai.com", "phish@myopenai.com") {
		t.Fatalf("根域名简写对子域名匹配或防钓鱼边界异常")
	}

	// 新增一封高校来信，验证还未在文件夹显式勾选时即可凭 *@*.edu.cn 自动归入
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   accPersonal.ID,
		UID:         30,
		FromName:    "PKU Lab",
		FromAddress: "notice@pku.edu.cn",
		ToAddress:   "personal@qq.com",
		Subject:     "学术讲座通知",
		ReceivedAt:  now.Add(-1 * time.Minute),
		IsRead:      false,
	})

	eduAndAI, err := st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:     "学术与AI",
		Icon:     "code",
		Color:    "violet",
		Patterns: []string{"*.edu.cn", "@openai.com", "*"}, // "*" 应被静默过滤，其余两条规范化为 *@*.edu.cn 与 *@openai.com
	})
	if err != nil {
		t.Fatalf("创建通配规则文件夹失败: %v", err)
	}
	if len(eduAndAI.Patterns) != 2 || eduAndAI.ThreadCount != 2 || eduAndAI.UnreadCount != 1 {
		t.Fatalf("通配规则文件夹统计异常 (期望命中 OpenAI + PKU 共2会话1未读): %+v", eduAndAI)
	}

	billingAuto, err := st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:     "自动账单夹",
		Icon:     "receipt",
		Color:    "amber",
		Patterns: []string{"stripe.com", "noreply@notify.cloudflare.com"},
	})
	if err != nil || billingAuto.ThreadCount != 2 {
		t.Fatalf("创建第二个通配文件夹异常: %+v, err=%v", billingAuto, err)
	}

	// 验证拖拽重排：将 billingAuto 排在 eduAndAI 前面，且会话 FolderIDs 同步跟随新顺序
	reordered, err := st.ReorderTGCustomFolders([]int64{billingAuto.ID, eduAndAI.ID})
	if err != nil || len(reordered) != 2 || reordered[0].ID != billingAuto.ID || reordered[1].ID != eduAndAI.ID {
		t.Fatalf("ReorderTGCustomFolders 结果不符: %+v, err=%v", reordered, err)
	}

	patFiltered, patTotal, _, err := st.ListSenderThreadsWithCounts(ThreadQuery{FolderID: eduAndAI.ID})
	if err != nil || patTotal != 2 || len(patFiltered) != 2 {
		t.Fatalf("按通配规则文件夹过滤结果异常: total=%d, list=%+v, err=%v", patTotal, patFiltered, err)
	}
}

func TestGetSettingsErrorPropagation(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "settings.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	defer st.Close()

	// 1. sql.ErrNoRows 时返回默认配置且无错误
	defCfg, err := st.GetSettings()
	if err != nil {
		t.Fatalf("空库 GetSettings 不应报错: %v", err)
	}
	if defCfg.SessionEpoch != 1 || defCfg.IdleKeepaliveSec != 55 {
		t.Fatalf("默认配置异常: %+v", defCfg)
	}

	// 2. 正常保存敏感凭证并透明解密
	saved := defCfg
	saved.AccessPIN = "654321"
	saved.BarkURL = "https://api.day.app/secretkey"
	saved.TGBotToken = "123456:ABCDEF"
	saved.APIToken = "tok_live_secret"
	saved.TOTPSecret = "JBSWY3DPEHPK3PXP"
	if err := st.SaveSettings(saved); err != nil {
		t.Fatalf("SaveSettings 失败: %v", err)
	}
	got, err := st.GetSettings()
	if err != nil {
		t.Fatalf("读取已保存配置失败: %v", err)
	}
	if got.AccessPIN != saved.AccessPIN || got.BarkURL != saved.BarkURL ||
		got.TGBotToken != saved.TGBotToken || got.APIToken != saved.APIToken ||
		got.TOTPSecret != saved.TOTPSecret {
		t.Fatalf("解密后的配置与原文不符: got=%+v", got)
	}

	// 3. 当 settings.value 损坏为非法 JSON 时必须返回错误，绝不静默退回空默认配置
	if _, err := st.writeDB.Exec(`UPDATE settings SET value = '{invalid-json' WHERE key = 'system'`); err != nil {
		t.Fatalf("构造损坏 JSON 失败: %v", err)
	}
	if _, err := st.GetSettings(); err == nil {
		t.Fatalf("损坏 JSON 应返回明确错误，而非静默吞错")
	}

	// 4. 当加密字段损坏或主密钥不匹配时必须返回解密错误，绝不将 enc:v1: 密文当明文返回
	if err := st.SaveSettings(saved); err != nil {
		t.Fatalf("重新保存配置失败: %v", err)
	}
	otherVault := mustTestVault(t, t.TempDir())
	reopenedWrongKey, err := Open(dbFile, otherVault)
	if err != nil {
		t.Fatalf("使用其他主密钥打开库失败: %v", err)
	}
	defer reopenedWrongKey.Close()

	badCfg, err := reopenedWrongKey.GetSettings()
	if err == nil {
		t.Fatalf("主密钥不匹配解密 enc:v1: 字段应返回错误，而非返回密文: %+v", badCfg)
	}
	if strings.HasPrefix(badCfg.AccessPIN, "enc:v1:") || strings.HasPrefix(badCfg.APIToken, "enc:v1:") {
		t.Fatalf("失败返回结果不应夹带 enc:v1: 密文: %+v", badCfg)
	}
}

func TestBackfillOTPBatchedPagination(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "backfill_batch.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	acc, err := st.CreateAccount(AccountInput{
		Email:    "1234567890@qq.com",
		Provider: "qq",
		IMAPHost: "imap.qq.com",
		IMAPPort: 993,
		Password: "qqpassword123456",
	})
	if err != nil {
		t.Fatalf("创建测试账号失败: %v", err)
	}

	// 插入超过单批 200 封（245 封）受 CSS 与错误 OTP 污染的邮件，验证游标翻页覆盖所有批次
	const totalCount = 245
	ids := make([]int64, 0, totalCount)
	now := time.Now()
	for i := 1; i <= totalCount; i++ {
		code := fmt.Sprintf("%06d", 300000+i)
		msgID, _, err := st.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         uint32(i),
			Subject:     fmt.Sprintf("验证码 #%d", i),
			FromName:    "VerifyBot",
			FromAddress: "noreply@verify.example",
			ToAddress:   "1234567890@qq.com",
			ReceivedAt:  now.Add(-time.Duration(i) * time.Second),
			Snippet:     `body { margin: 0; padding: 12px; }`,
			TextBody:    fmt.Sprintf(`body { margin: 0; padding: 12px; } 1234567890 您好，验证码是 %s`, code),
			HTMLBody:    fmt.Sprintf(`<html><head><style>body { margin: 0; padding: 12px; }</style></head><body><p>1234567890，您好：</p><p>您的验证码是：%s</p></body></html>`, code),
			OTPCode:     "12345678",
		})
		if err != nil {
			t.Fatalf("插入第 %d 封测试邮件失败: %v", i, err)
		}
		ids = append(ids, msgID)
	}
	_ = st.Close()

	// 清除 migration_otp_v3 标记并重新打开，触发分批回填
	rawConn, err := sqlOpenForTest(dbFile)
	if err != nil {
		t.Fatalf("打开测试连接失败: %v", err)
	}
	_, _ = rawConn.Exec(`DELETE FROM settings WHERE key = ?`, otpBackfillMigrationKey)
	_ = rawConn.Close()

	reopened, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("重新打开并分批回填失败: %v", err)
	}
	defer reopened.Close()
	reopened.StartBackgroundBackfill()

	// 大表（>200 行）由后台休眠协程渐进回填，等待其全部完成后再校验
	deadline := time.Now().Add(10 * time.Second)
	for {
		ready := true
		for _, idx := range []int{0, 199, 200, totalCount - 1} {
			got, gErr := reopened.GetMessage(ids[idx])
			if gErr != nil || got.OTPCode != fmt.Sprintf("%06d", 300000+idx+1) {
				ready = false
				break
			}
		}
		if ready {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("后台分批回填超时未完成")
		}
		time.Sleep(15 * time.Millisecond)
	}

	// 抽查首批、跨批边界（第 200、201 封）及尾批邮件均已修复
	for _, idx := range []int{0, 199, 200, totalCount - 1} {
		wantCode := fmt.Sprintf("%06d", 300000+idx+1)
		got, err := reopened.GetMessage(ids[idx])
		if err != nil {
			t.Fatalf("读取第 %d 封邮件失败: %v", idx+1, err)
		}
		if got.OTPCode != wantCode {
			t.Fatalf("第 %d 封邮件 OTP 回填异常: got=%q, want=%q", idx+1, got.OTPCode, wantCode)
		}
		if strings.HasPrefix(got.Snippet, "body") {
			t.Fatalf("第 %d 封邮件摘要未清洗 CSS: %q", idx+1, got.Snippet)
		}
	}
}

func TestUIDValidityChangeResetPreservesHistoryAndPreventsCollision(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "uidvalidity.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:             "rotate@example.com",
		Provider:          "custom",
		IMAPHost:          "imap.example.com",
		IMAPPort:          993,
		Password:          "secret123",
		InitialFetchLimit: FullSyncFetchLimit,
	})
	if err != nil {
		t.Fatalf("创建账号失败: %v", err)
	}
	if err := st.UpdateAccountCursor(acc.ID, 100, 30); err != nil {
		t.Fatalf("更新初始游标失败: %v", err)
	}
	if err := st.SetAccountFullSyncDone(acc.ID, true); err != nil {
		t.Fatalf("设置全量完成态失败: %v", err)
	}

	now := time.Now()
	// 旧 UIDValidity=100 下的 3 封 INBOX 邮件（含星标、软删除、未读）、1 封 Spam 邮件及 1 封本地发件（占用 uid=-1）
	oldStarredID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         1,
		Subject:     "重要历史账单 AlphaKeep",
		FromAddress: "billing@old.example",
		ToAddress:   "rotate@example.com",
		ReceivedAt:  now.Add(-3 * time.Hour),
		TextBody:    "旧时代星标账单正文",
		IsRead:      true,
		IsStarred:   true,
	})
	if err != nil {
		t.Fatalf("保存旧邮件1失败: %v", err)
	}
	oldDeletedID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         2,
		Subject:     "旧软删除邮件",
		FromAddress: "trash@old.example",
		ToAddress:   "rotate@example.com",
		ReceivedAt:  now.Add(-2 * time.Hour),
	})
	if err != nil {
		t.Fatalf("保存旧邮件2失败: %v", err)
	}
	if _, err := st.SoftDeleteMessages([]int64{oldDeletedID}); err != nil {
		t.Fatalf("软删除旧邮件2失败: %v", err)
	}
	oldUnreadID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         3,
		Subject:     "旧未读邮件",
		FromAddress: "friend@old.example",
		ToAddress:   "rotate@example.com",
		ReceivedAt:  now.Add(-1 * time.Hour),
		IsRead:      false,
	})
	if err != nil {
		t.Fatalf("保存旧邮件3失败: %v", err)
	}
	spamOldID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Spam",
		UID:         1,
		Subject:     "旧垃圾邮件",
		FromAddress: "spam@old.example",
		ToAddress:   "rotate@example.com",
		ReceivedAt:  now.Add(-50 * time.Minute),
	})
	if err != nil {
		t.Fatalf("保存旧垃圾邮件失败: %v", err)
	}
	if err := st.UpdateFolderCursor(acc.ID, "Spam", 500, 1); err != nil {
		t.Fatalf("更新垃圾箱游标失败: %v", err)
	}
	if _, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		FromAddress: "rotate@example.com",
		ToAddress:   "friend@old.example",
		Subject:     "旧已发送邮件",
		TextBody:    "占用负数 uid=-1",
		ReceivedAt:  now.Add(-40 * time.Minute),
	}); err != nil {
		t.Fatalf("保存本地发件失败: %v", err)
	}

	// 触发 INBOX UIDValidity 从 100 变更为 200
	migrated, err := st.ResetAccountUIDsForValidityChange(acc.ID, 200)
	if err != nil {
		t.Fatalf("ResetAccountUIDsForValidityChange 失败: %v", err)
	}
	if migrated != 3 {
		t.Fatalf("期望迁移 3 封旧 INBOX 邮件（含已软删除），实际 %d", migrated)
	}

	// 验证账号游标与全量状态已原子重置
	afterAcc, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatalf("读取账号失败: %v", err)
	}
	if afterAcc.UIDValidity != 200 || afterAcc.LastSyncedUID != 0 || afterAcc.FullSyncDone {
		t.Fatalf("重置后账号游标异常: validity=%d, lastUID=%d, fullDone=%v", afterAcc.UIDValidity, afterAcc.LastSyncedUID, afterAcc.FullSyncDone)
	}

	// 验证历史星标邮件完好保留且 FTS5 搜索正常，且 UID 已解绑为 0
	histStarred, err := st.GetMessage(oldStarredID)
	if err != nil || !histStarred.IsStarred || histStarred.UID != 0 {
		t.Fatalf("历史星标邮件应保留且解绑远端 UID: detail=%+v, err=%v", histStarred, err)
	}
	ftsList, ftsTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "AlphaKeep"})
	if err != nil || ftsTotal != 1 || len(ftsList) != 1 || ftsList[0].ID != oldStarredID {
		t.Fatalf("归档历史邮件 FTS5 检索异常: total=%d, err=%v", ftsTotal, err)
	}

	// 验证 ListSyncedRemoteUIDs(INBOX) 已清空旧时代 UID，但 Spam 仍保留 UID=1
	inboxUIDs, err := st.ListSyncedRemoteUIDs(acc.ID, "INBOX")
	if err != nil || len(inboxUIDs) != 0 {
		t.Fatalf("重置后 INBOX 已同步集合应为空: %v, err=%v", inboxUIDs, err)
	}
	spamUIDs, err := st.ListSyncedRemoteUIDs(acc.ID, "Spam")
	if err != nil || len(spamUIDs) != 1 {
		t.Fatalf("INBOX 重置不应影响 Spam 已同步集合: %v, err=%v", spamUIDs, err)
	}

	// 验证新 UIDValidity=200 下复用同号 UID=1, 2, 3 可无冲突入库
	newMsg1ID, inserted1, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         1,
		Subject:     "新时代 UID=1 邮件",
		FromAddress: "fresh@new.example",
		ToAddress:   "rotate@example.com",
		ReceivedAt:  now,
	})
	if err != nil || !inserted1 || newMsg1ID == oldStarredID {
		t.Fatalf("新 UIDValidity 下 UID=1 入库失败或发生碰撞: id=%d, inserted=%v, err=%v", newMsg1ID, inserted1, err)
	}
	_, inserted2, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         2,
		Subject:     "新时代 UID=2 邮件",
		FromAddress: "fresh@new.example",
		ToAddress:   "rotate@example.com",
		ReceivedAt:  now.Add(time.Second),
	})
	if err != nil || !inserted2 {
		t.Fatalf("新 UIDValidity 下 UID=2（原软删除槽位）入库失败: inserted=%v, err=%v", inserted2, err)
	}

	// 验证对已归档历史邮件执行已读/星标操作：本地生效但绝不返回远端 IMAP Flag 同步目标
	oldTargets, err := st.SetMessagesRead([]int64{oldUnreadID}, true)
	if err != nil {
		t.Fatalf("标记旧归档邮件已读失败: %v", err)
	}
	if len(oldTargets) != 0 {
		t.Fatalf("已归档历史邮件不应生成远端 IMAP Flag 同步目标: %+v", oldTargets)
	}
	checkedOld, _ := st.GetMessage(oldUnreadID)
	if !checkedOld.IsRead {
		t.Fatalf("旧归档邮件本地已读状态未更新")
	}

	// 验证对新 UIDValidity=200 邮件执行已读操作正常返回远端目标 UID=1
	newTargets, err := st.SetMessagesRead([]int64{newMsg1ID}, true)
	if err != nil || len(newTargets) != 1 || newTargets[0].UID != 1 || newTargets[0].Mailbox != "INBOX" {
		t.Fatalf("新邮件应正常返回远端 Flag 同步目标: targets=%+v, err=%v", newTargets, err)
	}

	// 验证 Spam 独立 UIDValidity 重置后可复用 Spam UID=1
	spamMigrated, err := st.ResetMailboxUIDsForValidityChange(acc.ID, "Spam", 600)
	if err != nil || spamMigrated != 1 {
		t.Fatalf("ResetMailboxUIDsForValidityChange(Spam) 异常: migrated=%d, err=%v", spamMigrated, err)
	}
	newSpamID, insertedSpam, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Spam",
		UID:         1,
		Subject:     "新时代 Spam UID=1",
		FromAddress: "spam@new.example",
		ToAddress:   "rotate@example.com",
		ReceivedAt:  now.Add(2 * time.Second),
	})
	if err != nil || !insertedSpam || newSpamID == spamOldID {
		t.Fatalf("重置 Spam UIDValidity 后新 UID=1 入库失败: id=%d, inserted=%v, err=%v", newSpamID, insertedSpam, err)
	}

	// 验证迁移后继续发送本地出站邮件分配负数 UID 不会与归档槽位冲突
	if _, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		FromAddress: "rotate@example.com",
		ToAddress:   "fresh@new.example",
		Subject:     "重置后的新发件",
		TextBody:    "验证负数 UID 空间连续安全",
		ReceivedAt:  now.Add(3 * time.Second),
	}); err != nil {
		t.Fatalf("重置后 SaveOutboundMessage 冲突失败: %v", err)
	}
}

func TestListChannelThreadsSorting(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "channels_sort.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	defer st.Close()

	accA, _ := st.CreateAccount(AccountInput{Email: "a@example.com", Provider: "custom", IMAPHost: "imap.example.com", Password: "p1"})
	accB, _ := st.CreateAccount(AccountInput{Email: "b@example.com", Provider: "custom", IMAPHost: "imap.example.com", Password: "p2"})
	accC, _ := st.CreateAccount(AccountInput{Email: "c@example.com", Provider: "custom", IMAPHost: "imap.example.com", Password: "p3"})
	accD, _ := st.CreateAccount(AccountInput{Email: "d@example.com", Provider: "custom", IMAPHost: "imap.example.com", Password: "p4"})

	now := time.Now()
	// accA 无邮件，accB 有旧邮件，accC 有最新邮件，accD 无邮件
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   accB.ID,
		UID:         1,
		FromAddress: "s@example.com",
		ToAddress:   "b@example.com",
		Subject:     "older",
		ReceivedAt:  now.Add(-10 * time.Minute),
	})
	_, _, _ = st.SaveMessage(MessageInsert{
		AccountID:   accC.ID,
		UID:         1,
		FromAddress: "s@example.com",
		ToAddress:   "c@example.com",
		Subject:     "newest",
		ReceivedAt:  now.Add(-1 * time.Minute),
	})

	channels, err := st.ListChannelThreads("all", "")
	if err != nil || len(channels) != 4 {
		t.Fatalf("ListChannelThreads 异常: len=%d, err=%v", len(channels), err)
	}
	// 期望顺序：accC（最新） -> accB（较旧） -> accA（无邮件，sort_order 靠前） -> accD（无邮件，sort_order 靠后）
	if channels[0].AccountID != accC.ID || channels[1].AccountID != accB.ID ||
		channels[2].AccountID != accA.ID || channels[3].AccountID != accD.ID {
		t.Fatalf("频道排序结果异常: got=[%d,%d,%d,%d], want=[%d,%d,%d,%d]",
			channels[0].AccountID, channels[1].AccountID, channels[2].AccountID, channels[3].AccountID,
			accC.ID, accB.ID, accA.ID, accD.ID)
	}
}

func TestMailboxIsolationSentSpamCountsRestoreAndAccountSMTP(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "isolation.db")
	vault := mustTestVault(t, dir)

	// 1. 验证自定义 SMTPHost / SMTPPort 持久化、修改与清空重置
	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:       "owner@custom.dev",
		DisplayName: "Owner",
		Provider:    "custom",
		IMAPHost:    "imap.custom.dev",
		IMAPPort:    993,
		SMTPHost:    "smtp.relay.dev",
		SMTPPort:    587,
		Password:    "pass123456",
	})
	if err != nil {
		t.Fatalf("创建带自定义 SMTP 的账号失败: %v", err)
	}
	if acc.SMTPHost != "smtp.relay.dev" || acc.SMTPPort != 587 {
		t.Fatalf("账号自定义 SMTP 字段读取不符: host=%q, port=%d", acc.SMTPHost, acc.SMTPPort)
	}
	accCleared, err := st.UpdateAccount(acc.ID, AccountInput{
		DisplayName: "Owner",
		SMTPHost:    "",
		SMTPPort:    0,
	})
	if err != nil || accCleared.SMTPHost != "" || accCleared.SMTPPort != 0 {
		t.Fatalf("清空自定义 SMTP 恢复默认推导失败: %+v, err=%v", accCleared, err)
	}

	now := time.Now()
	// 主收件箱邮件 #1：未读
	inboxUnreadID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         11,
		Subject:     "Project Milestone Review",
		FromName:    "PM",
		FromAddress: "pm@company.com",
		ToAddress:   "owner@custom.dev",
		CcAddress:   "lead@company.com, qa@company.com",
		TextBody:    "Please review the milestone doc.",
		ReceivedAt:  now.Add(-4 * time.Minute),
		IsRead:      false,
	})
	if err != nil {
		t.Fatalf("插入主收件箱未读邮件失败: %v", err)
	}
	// 主收件箱邮件 #2：已读 + 星标（空 mailbox 兼容为 INBOX）
	_, _, err = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "",
		UID:         12,
		Subject:     "Starred Architecture Note",
		FromAddress: "arch@company.com",
		ToAddress:   "owner@custom.dev",
		TextBody:    "Key design decisions.",
		ReceivedAt:  now.Add(-3 * time.Minute),
		IsRead:      true,
		IsStarred:   true,
	})
	if err != nil {
		t.Fatalf("插入主收件箱已读星标邮件失败: %v", err)
	}
	// 垃圾箱邮件 #1：误入垃圾箱的未读验证码邮件
	spamOTPID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "[Gmail]/Spam",
		UID:         21,
		Subject:     "Your emergency login code",
		FromAddress: "auth@service.io",
		ToAddress:   "owner@custom.dev",
		TextBody:    "Your code is 739182",
		OTPCode:     "739182",
		ReceivedAt:  now.Add(-2 * time.Minute),
		IsRead:      false,
	})
	if err != nil {
		t.Fatalf("插入垃圾箱 OTP 邮件失败: %v", err)
	}
	// 垃圾箱邮件 #2：未读营销垃圾广告
	_, _, err = st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Junk",
		UID:         22,
		Subject:     "Win a free yacht!",
		FromAddress: "promo@spammer.biz",
		ToAddress:   "owner@custom.dev",
		TextBody:    "Click now for prize",
		ReceivedAt:  now.Add(-1 * time.Minute),
		IsRead:      false,
	})
	if err != nil {
		t.Fatalf("插入垃圾箱广告邮件失败: %v", err)
	}
	// 本地已发送邮件：outbound + CcAddress
	sentSummary, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		Subject:     "Re: Project Milestone Review",
		FromName:    "Owner",
		FromAddress: "owner@custom.dev",
		ToAddress:   "pm@company.com",
		CcAddress:   "cto@company.com",
		TextBody:    "Approved and shipped.",
		ReceivedAt:  now,
	})
	if err != nil {
		t.Fatalf("保存已发送邮件失败: %v", err)
	}
	if sentSummary.CcAddress != "cto@company.com" {
		t.Fatalf("SaveOutboundMessage 未回显 CcAddress: got=%q", sentSummary.CcAddress)
	}

	// 2. 验证 OverviewCounts 与单账号统计严格一致（主收件箱隔离 Spam 与 Sent，OTP 跨箱兜底）
	counts, err := st.GetOverviewCounts()
	if err != nil {
		t.Fatalf("GetOverviewCounts 失败: %v", err)
	}
	wantCounts := OverviewCounts{
		Total:      2,
		Unread:     1,
		OTP:        1,
		Starred:    1,
		Sent:       1,
		Spam:       2,
		SpamUnread: 2,
	}
	if counts != wantCounts {
		t.Fatalf("OverviewCounts 不符: got=%+v, want=%+v", counts, wantCounts)
	}

	accReload, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatalf("GetAccount 失败: %v", err)
	}
	if accReload.TotalCount != counts.Total || accReload.UnreadCount != counts.Unread {
		t.Fatalf("单账号统计未与主收件箱口径对齐: acc=(total=%d, unread=%d), overview=(total=%d, unread=%d)",
			accReload.TotalCount, accReload.UnreadCount, counts.Total, counts.Unread)
	}

	scopedCounts, err := st.GetOverviewCountsByAccount(acc.ID)
	if err != nil {
		t.Fatalf("GetOverviewCountsByAccount 失败: %v", err)
	}
	if scopedCounts != wantCounts {
		t.Fatalf("单账号 GetOverviewCountsByAccount 不符: got=%+v, want=%+v", scopedCounts, wantCounts)
	}
	otherScoped, err := st.GetOverviewCountsByAccount(acc.ID + 999)
	if err != nil {
		t.Fatalf("不存在账号的 GetOverviewCountsByAccount 失败: %v", err)
	}
	if otherScoped != (OverviewCounts{}) {
		t.Fatalf("不存在账号应返回全零统计: got=%+v", otherScoped)
	}

	// 3. 验证 ListMessages 各 filter 与关键词搜索穿透语义
	inboxList, inboxTotal, err := st.ListMessages(MessageQuery{Filter: "all"})
	if err != nil || inboxTotal != 2 || len(inboxList) != 2 {
		t.Fatalf("默认 all 浏览应仅返回 2 封主收件箱邮件: total=%d, list=%+v, err=%v", inboxTotal, inboxList, err)
	}
	unreadList, unreadTotal, err := st.ListMessages(MessageQuery{Filter: "unread"})
	if err != nil || unreadTotal != 1 || len(unreadList) != 1 || unreadList[0].ID != inboxUnreadID {
		t.Fatalf("unread 过滤不应混入垃圾箱未读广告: total=%d, list=%+v, err=%v", unreadTotal, unreadList, err)
	}
	if unreadList[0].CcAddress != "lead@company.com, qa@company.com" {
		t.Fatalf("入站邮件 CcAddress 回显不符: got=%q", unreadList[0].CcAddress)
	}
	spamList, spamTotal, err := st.ListMessages(MessageQuery{Filter: "spam"})
	if err != nil || spamTotal != 2 || len(spamList) != 2 {
		t.Fatalf("spam 过滤异常: total=%d, err=%v", spamTotal, err)
	}
	sentList, sentTotal, err := st.ListMessages(MessageQuery{Filter: "sent"})
	if err != nil || sentTotal != 1 || len(sentList) != 1 || sentList[0].ID != sentSummary.ID {
		t.Fatalf("sent 过滤异常: total=%d, err=%v", sentTotal, err)
	}
	otpList, otpTotal, err := st.ListMessages(MessageQuery{Filter: "otp"})
	if err != nil || otpTotal != 1 || len(otpList) != 1 || otpList[0].ID != spamOTPID {
		t.Fatalf("otp 过滤必须跨 INBOX+Spam 兜底命中垃圾箱验证码: total=%d, list=%+v, err=%v", otpTotal, otpList, err)
	}

	// 主动搜索关键词时（Filter="all", Search!=""）跨全库检索已发送、垃圾箱及抄送地址
	if _, yachtTotal, err := st.ListMessages(MessageQuery{Filter: "all", Search: "yacht"}); err != nil || yachtTotal != 1 {
		t.Fatalf("主动搜索应能命中垃圾箱邮件: total=%d, err=%v", yachtTotal, err)
	}
	if _, shippedTotal, err := st.ListMessages(MessageQuery{Filter: "all", Search: "shipped"}); err != nil || shippedTotal != 1 {
		t.Fatalf("主动搜索应能命中已发送邮件: total=%d, err=%v", shippedTotal, err)
	}
	if _, ccSearchTotal, err := st.ListMessages(MessageQuery{Filter: "all", Search: "cto@company.com"}); err != nil || ccSearchTotal != 1 {
		t.Fatalf("主动搜索应能命中 Cc 抄送邮箱: total=%d, err=%v", ccSearchTotal, err)
	}

	// 4. 验证 MarkAllRead 仅清理主收件箱未读，MarkSpamRead 独立清理垃圾箱未读
	if targets, err := st.MarkAllRead(acc.ID); err != nil || len(targets) != 1 {
		t.Fatalf("MarkAllRead 应仅标记 1 封主收件箱未读: targets=%+v, err=%v", targets, err)
	}
	countsAfterInboxRead, _ := st.GetOverviewCounts()
	if countsAfterInboxRead.Unread != 0 || countsAfterInboxRead.SpamUnread != 2 {
		t.Fatalf("MarkAllRead 后统计异常（不应误清垃圾箱未读）: %+v", countsAfterInboxRead)
	}
	if spamTargets, err := st.MarkSpamRead(acc.ID); err != nil || len(spamTargets) != 2 {
		t.Fatalf("MarkSpamRead 应标记 2 封垃圾箱未读: targets=%+v, err=%v", spamTargets, err)
	}
	countsAfterSpamRead, _ := st.GetOverviewCounts()
	if countsAfterSpamRead.SpamUnread != 0 {
		t.Fatalf("MarkSpamRead 后 SpamUnread 应清零: %+v", countsAfterSpamRead)
	}

	// 5. 验证删除与 5 秒 Undo 数据库级无损恢复（RestoreMessages）
	delTargets, err := st.SoftDeleteMessages([]int64{inboxUnreadID, sentSummary.ID})
	if err != nil || len(delTargets) != 1 || delTargets[0].UID != 11 {
		t.Fatalf("SoftDeleteMessages 返回异常: targets=%+v, err=%v", delTargets, err)
	}
	if _, err := st.GetMessage(inboxUnreadID); err == nil {
		t.Fatalf("软删除后的邮件不应被 GetMessage 返回")
	}
	countsAfterDel, _ := st.GetOverviewCounts()
	if countsAfterDel.Total != 1 || countsAfterDel.Sent != 0 {
		t.Fatalf("删除后计数未扣减: %+v", countsAfterDel)
	}

	resTargets, err := st.RestoreMessages([]int64{inboxUnreadID, sentSummary.ID})
	if err != nil || len(resTargets) != 1 || resTargets[0].UID != 11 || resTargets[0].Mailbox != "INBOX" {
		t.Fatalf("RestoreMessages 返回远端回撤目标异常: targets=%+v, err=%v", resTargets, err)
	}
	restoredDetail, err := st.GetMessage(inboxUnreadID)
	if err != nil || restoredDetail.CcAddress != "lead@company.com, qa@company.com" {
		t.Fatalf("RestoreMessages 恢复后详情异常: detail=%+v, err=%v", restoredDetail, err)
	}
	countsAfterRestore, _ := st.GetOverviewCounts()
	if countsAfterRestore.Total != 2 || countsAfterRestore.Sent != 1 {
		t.Fatalf("RestoreMessages 恢复后统计未无损还原: %+v", countsAfterRestore)
	}
}

func TestSentSyncConversationMergeAndMessageIDDedupe(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "sent_merge.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:       "alex.demo@foxmail.com",
		DisplayName: "Alex",
		Provider:    "qq",
		IMAPHost:    "imap.qq.com",
		IMAPPort:    993,
		Password:    "qq-auth-code-1234",
		ProxyMode:   "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	sentTime := time.Date(2026, 8, 1, 15, 58, 0, 0, time.UTC)
	replyTime := time.Date(2026, 8, 3, 2, 15, 0, 0, time.UTC)

	// 1. 复刻用户反馈：远端 QQ 邮箱 "Sent Messages" 同步下来的 8/1 发件（故意与 INBOX 使用相同文件夹内 UID=12 验证零碰撞）
	remoteSentID, insertedSent, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent Messages",
		UID:         12,
		MessageID:   "<sent-aug01@foxmail.com>",
		Subject:     "【功能建议】希望标注工具支持带引线/指针的卡片文本框",
		FromName:    "",
		FromAddress: "alex.demo@foxmail.com",
		ToAddress:   `"support" <support@example.org>`,
		ReceivedAt:  sentTime,
		Snippet:     "在做软件教程、产品需求文档、UI 设计反馈时用的引线卡片标注",
		TextBody:    "在做软件教程、产品需求文档、UI 设计反馈时用的引线卡片标注",
		Direction:   "outbound",
		IsRead:      true,
	})
	if err != nil || !insertedSent || remoteSentID <= 0 {
		t.Fatalf("同步远端 Sent Messages 邮件入库失败: id=%d, inserted=%v, err=%v", remoteSentID, insertedSent, err)
	}

	// 2. 远端 INBOX 同步下来的 8/3 对方回复邮件（同样 UID=12）
	inboxReplyID, insertedReply, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         12,
		MessageID:   "<reply-aug03@example.org>",
		Subject:     "回复：【功能建议】希望标注工具支持带引线/指针的卡片文本框",
		FromName:    "示例产品反馈与建议",
		FromAddress: "support@example.org",
		ToAddress:   "alex.demo@foxmail.com",
		ReceivedAt:  replyTime,
		Snippet:     "感谢反馈，这个功能需求我们已经记录下来",
		TextBody:    "感谢反馈，这个功能需求我们已经记录下来，后续会结合整体规划持续评估。",
		Direction:   "inbound",
		IsRead:      true,
	})
	if err != nil || !insertedReply || inboxReplyID <= 0 || inboxReplyID == remoteSentID {
		t.Fatalf("同步 INBOX 回复入库异常: id=%d, inserted=%v, err=%v", inboxReplyID, insertedReply, err)
	}

	// 验证 TeleMail 对话视图：自动合并为同一个 support@example.org 会话，共 2 封往来，且联系人显示对方名字而非自己
	bundle, err := st.QueryTGThreadsView("sender", ThreadQuery{AccountID: acc.ID})
	if err != nil {
		t.Fatalf("QueryTGThreadsView 失败: %v", err)
	}
	if len(bundle.Senders) != 1 {
		t.Fatalf("期望收发合并为 1 个联系人对话，实际 got=%d (%+v)", len(bundle.Senders), bundle.Senders)
	}
	th := bundle.Senders[0]
	if th.SenderKey != "support@example.org" || th.SenderName != "示例产品反馈与建议" || th.TotalCount != 2 || th.OutboundCount != 1 {
		t.Fatalf("会话聚合元数据不预期: %+v", th)
	}

	bubbles, chatTotal, err := st.ListChatMessages(ChatMessageQuery{
		AccountID: acc.ID,
		SenderKey: "support@example.org",
	})
	if err != nil || chatTotal != 2 || len(bubbles) != 2 {
		t.Fatalf("ListChatMessages 往来气泡数量不符: total=%d, len=%d, err=%v", chatTotal, len(bubbles), err)
	}
	if bubbles[0].Direction != "inbound" || bubbles[1].Direction != "outbound" {
		t.Fatalf("往来消息方向不符: [0]=%s, [1]=%s", bubbles[0].Direction, bubbles[1].Direction)
	}

	// 验证经典三栏视图隔离：Sent Messages 的 outbound 邮件进入 sent 视图，不污染主收件箱，更绝不误入 spam 垃圾箱
	_, inboxTotal, _ := st.ListMessages(MessageQuery{AccountID: acc.ID, Filter: "all"})
	_, sentTotal, _ := st.ListMessages(MessageQuery{AccountID: acc.ID, Filter: "sent"})
	_, spamTotal, _ := st.ListMessages(MessageQuery{AccountID: acc.ID, Filter: "spam"})
	if inboxTotal != 1 || sentTotal != 1 || spamTotal != 0 {
		t.Fatalf("三栏视图隔离计数异常: inbox=%d(want 1), sent=%d(want 1), spam=%d(want 0)", inboxTotal, sentTotal, spamTotal)
	}

	// 3. 验证本地通过 SMTP 发信（多收件人）后，远端 Sent 同步拉回同 Message-ID 时原地升级绑定 UID 而绝不产生双份
	localSent, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		MessageID:   "smtp-local-99@foxmail.com",
		Subject:     "追加补充使用场景",
		FromName:    "Alex",
		FromAddress: "alex.demo@foxmail.com",
		ToAddress:   "support@example.org, pm@example.org",
		ReceivedAt:  replyTime.Add(10 * time.Minute),
		Snippet:     "补充一张示意图",
		TextBody:    "补充一张示意图",
	})
	if err != nil {
		t.Fatalf("SaveOutboundMessage 失败: %v", err)
	}
	if st.HasRemoteOutboundByMessageID(acc.ID, "smtp-local-99@foxmail.com") {
		t.Fatalf("尚未同步远端 UID 时 HasRemoteOutboundByMessageID 应为 false")
	}

	mergedID, insertedDup, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent Messages",
		UID:         89,
		MessageID:   "<smtp-local-99@foxmail.com>",
		Subject:     "追加补充使用场景",
		FromName:    "Alex",
		FromAddress: "alex.demo@foxmail.com",
		ToAddress:   "support@example.org, pm@example.org",
		ReceivedAt:  replyTime.Add(10 * time.Minute),
		Snippet:     "补充一张示意图",
		TextBody:    "补充一张示意图",
		Direction:   "outbound",
		IsRead:      true,
	})
	if err != nil || insertedDup || mergedID != localSent.ID {
		t.Fatalf("远端 Sent 拉回同 Message-ID 应原地合并: mergedID=%d(want %d), insertedDup=%v, err=%v", mergedID, localSent.ID, insertedDup, err)
	}
	if !st.HasRemoteOutboundByMessageID(acc.ID, "<smtp-local-99@foxmail.com>") {
		t.Fatalf("原地升级绑定后 HasRemoteOutboundByMessageID 应为 true")
	}
	upgradedDetail, err := st.GetMessage(localSent.ID)
	if err != nil || upgradedDetail.Mailbox != "Sent Messages" || upgradedDetail.UID != 89 {
		t.Fatalf("原地升级后的 Mailbox/UID 不符: %+v, err=%v", upgradedDetail, err)
	}
	_, sentAfterMerge, _ := st.ListMessages(MessageQuery{AccountID: acc.ID, Filter: "sent"})
	if sentAfterMerge != 2 {
		t.Fatalf("合并后已发送总数应为 2（无重复双份），实际 got=%d", sentAfterMerge)
	}

	// 多收件人发信同样提取主收件人 support@example.org 并入原会话，此时往来总数升至 3
	_, chatTotalAfter, _ := st.ListChatMessages(ChatMessageQuery{
		AccountID: acc.ID,
		SenderKey: "support@example.org",
	})
	if chatTotalAfter != 3 {
		t.Fatalf("多收件人已发邮件应并入主收件人对话 (want 3), got=%d", chatTotalAfter)
	}

	// 4. 边界保护：自己给自己发信时，INBOX 收件副本（同 Message-ID 但 direction='inbound'）绝不能被 outbound 去重误吞
	selfOut, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		MessageID:   "self-note-1@foxmail.com",
		Subject:     "备忘录",
		FromAddress: "alex.demo@foxmail.com",
		ToAddress:   "alex.demo@foxmail.com",
		ReceivedAt:  replyTime.Add(20 * time.Minute),
		TextBody:    "发给自己的备忘",
	})
	if err != nil {
		t.Fatalf("保存自发邮件失败: %v", err)
	}
	selfInID, selfInInserted, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         99,
		MessageID:   "self-note-1@foxmail.com",
		Subject:     "备忘录",
		FromAddress: "alex.demo@foxmail.com",
		ToAddress:   "alex.demo@foxmail.com",
		ReceivedAt:  replyTime.Add(20 * time.Minute),
		TextBody:    "发给自己的备忘",
		Direction:   "inbound",
		IsRead:      false,
	})
	if err != nil || !selfInInserted || selfInID == selfOut.ID {
		t.Fatalf("自发自收的 INBOX 收件副本不应被误吞: id=%d, inserted=%v, err=%v", selfInID, selfInInserted, err)
	}

	// 5. 边界保护：发信后用户在后台回写完成前立即软删除，后续远端 Sent 拉回同 Message-ID 时原地对齐 UID 且绝不“复活”已删邮件
	deletedOut, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		MessageID:   "quick-delete-1@foxmail.com",
		Subject:     "发错秒删测试",
		FromAddress: "alex.demo@foxmail.com",
		ToAddress:   "support@example.org",
		ReceivedAt:  replyTime.Add(25 * time.Minute),
		TextBody:    "秒删不应复活",
		Attachments: []Attachment{
			{PartID: "2", Filename: "shared.pdf", ContentType: "application/pdf", Size: 12, LocalPath: "/tmp/shared_uid1.pdf"},
		},
		HasAttachments: true,
	})
	if err != nil {
		t.Fatalf("保存待秒删邮件失败: %v", err)
	}
	if _, err := st.SoftDeleteMessages([]int64{deletedOut.ID}); err != nil {
		t.Fatalf("软删除已发邮件失败: %v", err)
	}
	resyncedID, resyncedInserted, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent Messages",
		UID:         105,
		MessageID:   "quick-delete-1@foxmail.com",
		Subject:     "发错秒删测试",
		FromAddress: "alex.demo@foxmail.com",
		ToAddress:   "support@example.org",
		ReceivedAt:  replyTime.Add(25 * time.Minute),
		TextBody:    "秒删不应复活",
		Direction:   "outbound",
		IsRead:      true,
	})
	if err != nil || resyncedInserted || resyncedID != deletedOut.ID {
		t.Fatalf("已软删的出站邮件同 Message-ID 回拉应静默合并而不新增: id=%d(want %d), inserted=%v, err=%v", resyncedID, deletedOut.ID, resyncedInserted, err)
	}
	if _, err := st.GetMessage(deletedOut.ID); err == nil {
		t.Fatalf("已软删的出站邮件在远端 UID 对齐后不应复活")
	}
	if !st.HasRemoteOutboundByMessageID(acc.ID, "quick-delete-1@foxmail.com") {
		t.Fatalf("已软删且完成远端 UID 绑定的出站邮件仍应被 HasRemoteOutboundByMessageID 命中以防重复 APPEND")
	}

	// 6. 验证全局附件路径引用检查 IsAttachmentPathReferenced（防跨文件夹同 UID 附件误删）
	if used, err := st.IsAttachmentPathReferenced("/tmp/shared_uid1.pdf"); err != nil || !used {
		t.Fatalf("被记录引用的本地附件路径应返回 used=true: used=%v, err=%v", used, err)
	}
	if used, err := st.IsAttachmentPathReferenced("/tmp/non_existent_orphan.pdf"); err != nil || used {
		t.Fatalf("未被引用的孤儿附件路径应返回 used=false: used=%v, err=%v", used, err)
	}
}

func TestBuildSQLiteDSNEscapesPercentHashAndQuestionMark(t *testing.T) {
	dsn := buildSQLiteDSN("/tmp/dir%1#2?3/mailbox.db")
	if !strings.HasPrefix(dsn, "file:/tmp/dir%251%232%3F3/mailbox.db?") {
		t.Fatalf("buildSQLiteDSN 未正确转义 %% / # / ?: got=%s", dsn)
	}

	specialDir := filepath.Join(t.TempDir(), "acct%20#tag?v1")
	if err := os.MkdirAll(specialDir, 0o700); err != nil {
		t.Fatalf("创建特殊字符目录失败: %v", err)
	}
	dbFile := filepath.Join(specialDir, "mailbox.db")
	st, err := Open(dbFile, mustTestVault(t, specialDir))
	if err != nil {
		t.Fatalf("在含 %%/#/？ 路径下打开 SQLite 失败: %v", err)
	}
	defer st.Close()

	if _, err := os.Stat(dbFile); err != nil {
		t.Fatalf("SQLite 数据库未在预期特殊字符路径落盘（可能被 URI #/? 截断）: %v", err)
	}
	if _, err := st.GetSettings(); err != nil {
		t.Fatalf("读取特殊字符路径数据库配置失败: %v", err)
	}
}

func TestUpdateAccountClearsStaleErrorOnReauthOrDisable(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "reauth.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("初始化数据库失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:    "demo.reader@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "old-wrong-password",
	})
	if err != nil {
		t.Fatalf("创建测试账号失败: %v", err)
	}

	fusedErr := "Gmail 认证失败：请确认账号已开启两步验证，并填写 16 位「应用专用密码」而非普通登录密码（Invalid credentials） 【已触发鉴权熔断：暂停后台自动重试防锁号，修改密码或手动点刷新后恢复】"
	if err := st.UpdateAccountStatus(acc.ID, "error", fusedErr, false); err != nil {
		t.Fatalf("写入错误状态失败: %v", err)
	}

	updated, err := st.UpdateAccount(acc.ID, AccountInput{
		Email:    acc.Email,
		Provider: acc.Provider,
		IMAPHost: acc.IMAPHost,
		IMAPPort: acc.IMAPPort,
		Password: "abcd efgh ijkl mnop",
	})
	if err != nil {
		t.Fatalf("重新认证更新账号失败: %v", err)
	}
	if updated.Status != "idle" || updated.LastError != "" {
		t.Fatalf("重新认证保存后应立即清除旧 error 状态与 last_error: status=%q, last_error=%q", updated.Status, updated.LastError)
	}
	dec, err := st.DecryptAccountPassword(updated)
	if err != nil || dec != "abcdefghijklmnop" {
		t.Fatalf("Gmail 新应用专用密码去空格解密不匹配: got=%q, err=%v", dec, err)
	}

	// 再次模拟报错后手动停用账号，也应清空残留 last_error
	if err := st.UpdateAccountStatus(acc.ID, "error", "连接超时", false); err != nil {
		t.Fatalf("二次写入错误状态失败: %v", err)
	}
	disabled := false
	disabledAcc, err := st.UpdateAccount(acc.ID, AccountInput{
		Email:   acc.Email,
		Enabled: &disabled,
	})
	if err != nil {
		t.Fatalf("停用账号失败: %v", err)
	}
	if disabledAcc.Status != "disabled" || disabledAcc.LastError != "" {
		t.Fatalf("停用账号后应为 disabled 且清空 last_error: status=%q, last_error=%q", disabledAcc.Status, disabledAcc.LastError)
	}
}

func TestAccountProxyValidationAndNormalization(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "proxy_validation.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("初始化数据库失败: %v", err)
	}
	defer st.Close()

	// 1. CreateAccount 拒绝非法 proxy_mode
	if _, err := st.CreateAccount(AccountInput{
		Email:     "badmode@gmail.com",
		Provider:  "gmail",
		IMAPHost:  "imap.gmail.com",
		IMAPPort:  993,
		Password:  "abcd efgh ijkl mnop",
		ProxyMode: "tunnel_only",
	}); err == nil || !strings.Contains(err.Error(), "不支持的代理模式") {
		t.Fatalf("期望拒绝非法 proxy_mode, 实际 err=%v", err)
	}

	// 2. CreateAccount 在 custom 模式下拒绝空 custom_proxy
	if _, err := st.CreateAccount(AccountInput{
		Email:       "emptycustom@gmail.com",
		Provider:    "gmail",
		IMAPHost:    "imap.gmail.com",
		IMAPPort:    993,
		Password:    "abcd efgh ijkl mnop",
		ProxyMode:   "custom",
		CustomProxy: "   ",
	}); err == nil || !strings.Contains(err.Error(), "单独指定代理模式下必须填写自定义代理地址") {
		t.Fatalf("期望拦截空 custom 代理, 实际 err=%v", err)
	}

	// 3. CreateAccount 拒绝缺少端口号或非法协议的 custom_proxy（含非 custom 模式附带的脏代理串）
	for _, badProxy := range []string{"http://127.0.0.1", "127.0.0.1", "ftp://1.2.3.4:21", "socks5://1.2.3.4:70000"} {
		if _, err := st.CreateAccount(AccountInput{
			Email:       "badproxy@gmail.com",
			Provider:    "gmail",
			IMAPHost:    "imap.gmail.com",
			IMAPPort:    993,
			Password:    "abcd efgh ijkl mnop",
			ProxyMode:   "custom",
			CustomProxy: badProxy,
		}); err == nil {
			t.Fatalf("期望拒绝非法 custom_proxy %q", badProxy)
		}
	}

	// 4. CreateAccount 支持静态住宅四段格式 host:port:user:pass 并规范化落库
	acc, err := st.CreateAccount(AccountInput{
		Email:       "residential@gmail.com",
		Provider:    "gmail",
		IMAPHost:    "imap.gmail.com",
		IMAPPort:    993,
		Password:    "abcd efgh ijkl mnop",
		ProxyMode:   "CUSTOM",
		CustomProxy: "socks5://198.51.100.25:1080:ispuser:pa#ss?1",
	})
	if err != nil {
		t.Fatalf("创建四段自定义代理账号失败: %v", err)
	}
	const wantNormProxy = "socks5://ispuser:pa%23ss%3F1@198.51.100.25:1080"
	if acc.ProxyMode != "custom" || acc.CustomProxy != wantNormProxy {
		t.Fatalf("落库代理字段规范化不符: mode=%q, proxy=%q, want %q", acc.ProxyMode, acc.CustomProxy, wantNormProxy)
	}

	// 5. UpdateAccount 显式传 custom 且清空 custom_proxy 必须报错且不污染已存代理配置
	if _, err := st.UpdateAccount(acc.ID, AccountInput{
		Email:       acc.Email,
		Provider:    acc.Provider,
		IMAPHost:    acc.IMAPHost,
		IMAPPort:    acc.IMAPPort,
		ProxyMode:   "custom",
		CustomProxy: "",
	}); err == nil || !strings.Contains(err.Error(), "单独指定代理模式下必须填写自定义代理地址") {
		t.Fatalf("UpdateAccount 未拦截置空 custom_proxy: %v", err)
	}
	reloaded, err := st.GetAccount(acc.ID)
	if err != nil || reloaded.CustomProxy != wantNormProxy {
		t.Fatalf("拦截失败的更新不应覆盖原 custom_proxy: got %+v, err=%v", reloaded, err)
	}

	// 6. UpdateAccount 拒绝非法 proxy_mode 与无端口 custom_proxy
	if _, err := st.UpdateAccount(acc.ID, AccountInput{
		ProxyMode: "invalid",
	}); err == nil {
		t.Fatalf("UpdateAccount 应拒绝非法 proxy_mode")
	}
	if _, err := st.UpdateAccount(acc.ID, AccountInput{
		ProxyMode:   "custom",
		CustomProxy: "127.0.0.1",
	}); err == nil || !strings.Contains(err.Error(), "缺少端口号") {
		t.Fatalf("UpdateAccount 应拒绝无端口 custom_proxy, err=%v", err)
	}

	// 7. UpdateAccount 局部更新非网络属性（未传 ProxyMode/CustomProxy）时保留原合法 custom 代理
	renamed, err := st.UpdateAccount(acc.ID, AccountInput{
		DisplayName: "美区独立住宅 IP",
	})
	if err != nil || renamed.ProxyMode != "custom" || renamed.CustomProxy != wantNormProxy {
		t.Fatalf("局部更新 DisplayName 不应丢失原 custom 代理: %+v, err=%v", renamed, err)
	}

	// 8. UpdateAccount 切换为 direct 并清空 custom_proxy 应正常生效
	directAcc, err := st.UpdateAccount(acc.ID, AccountInput{
		ProxyMode:   "direct",
		CustomProxy: "",
	})
	if err != nil || directAcc.ProxyMode != "direct" || directAcc.CustomProxy != "" {
		t.Fatalf("切换回 direct 模式并清空代理失败: %+v, err=%v", directAcc, err)
	}
}

func TestStoreReplyToAndMultiTurnReferencesPersistence(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "reply_thread_migrate.db")

	// 先模拟升级前不含 reply_to / in_reply_to / references_header 列的存量旧版 messages 表，验证 ensureColumn 无损迁移
	legacyDB, err := sqlOpenForTest(dbPath)
	if err != nil {
		t.Fatalf("打开模拟旧库失败: %v", err)
	}
	if _, err := legacyDB.Exec(`
		CREATE TABLE messages (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			account_id INTEGER NOT NULL,
			uid INTEGER NOT NULL,
			message_id TEXT NOT NULL DEFAULT '',
			subject TEXT NOT NULL DEFAULT '',
			from_name TEXT NOT NULL DEFAULT '',
			from_address TEXT NOT NULL DEFAULT '',
			to_address TEXT NOT NULL DEFAULT '',
			cc_address TEXT NOT NULL DEFAULT '',
			sender_key TEXT NOT NULL DEFAULT '',
			received_at DATETIME NOT NULL,
			snippet TEXT NOT NULL DEFAULT '',
			text_body TEXT NOT NULL DEFAULT '',
			html_body TEXT NOT NULL DEFAULT '',
			otp_code TEXT NOT NULL DEFAULT '',
			is_read INTEGER NOT NULL DEFAULT 0,
			is_starred INTEGER NOT NULL DEFAULT 0,
			is_deleted INTEGER NOT NULL DEFAULT 0,
			has_attachments INTEGER NOT NULL DEFAULT 0,
			raw_size INTEGER NOT NULL DEFAULT 0,
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			UNIQUE(account_id, uid)
		);
	`); err != nil {
		_ = legacyDB.Close()
		t.Fatalf("创建模拟旧表失败: %v", err)
	}
	_ = legacyDB.Close()

	vault := mustTestVault(t, dir)
	st, err := Open(dbPath, vault)
	if err != nil {
		t.Fatalf("存量旧库 ensureColumn 迁移打开失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:     "agent@company.test",
		Provider:  "custom",
		IMAPHost:  "imap.company.test",
		IMAPPort:  993,
		Password:  "secret",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Second)
	inID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         11,
		MessageID:   "<ticket-100-r2@helpdesk.test>",
		Subject:     "Ticket #100 Follow-up",
		FromName:    "Helpdesk Bot",
		FromAddress: "noreply@helpdesk.test",
		ToAddress:   "agent@company.test",
		ReplyTo:     "customer@buyer.test, manager@buyer.test",
		InReplyTo:   "<ticket-100-r1@company.test>",
		References:  "<ticket-100-root@buyer.test> <ticket-100-r1@company.test>",
		ReceivedAt:  now,
		Snippet:     "Customer replied",
		TextBody:    "Customer replied with details.",
	})
	if err != nil || !inserted {
		t.Fatalf("SaveMessage 失败: inserted=%v, err=%v", inserted, err)
	}

	detail, err := st.GetMessage(inID)
	if err != nil {
		t.Fatalf("GetMessage 失败: %v", err)
	}
	if detail.ReplyTo != "customer@buyer.test, manager@buyer.test" {
		t.Fatalf("GetMessage ReplyTo 不符: got=%q", detail.ReplyTo)
	}
	if detail.InReplyTo != "<ticket-100-r1@company.test>" {
		t.Fatalf("GetMessage InReplyTo 不符: got=%q", detail.InReplyTo)
	}
	if detail.References != "<ticket-100-root@buyer.test> <ticket-100-r1@company.test>" {
		t.Fatalf("GetMessage References 不符: got=%q", detail.References)
	}

	list, total, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Limit: 10})
	if err != nil || total != 1 || list[0].ReplyTo != detail.ReplyTo {
		t.Fatalf("ListMessages 未携带 ReplyTo: total=%d, list=%+v, err=%v", total, list, err)
	}

	bubbles, chatTotal, err := st.ListChatMessages(ChatMessageQuery{
		AccountID: acc.ID,
		SenderKey: "noreply@helpdesk.test",
	})
	if err != nil || chatTotal != 1 || bubbles[0].ReplyTo != detail.ReplyTo {
		t.Fatalf("ListChatMessages 气泡未携带 ReplyTo: total=%d, bubbles=%+v, err=%v", chatTotal, bubbles, err)
	}

	// 验证 SaveOutboundMessage 落库保存 InReplyTo 与多轮 References，且远端 Sent 同 Message-ID 合并时不丢失
	outSummary, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		MessageID:   "ticket-100-r3@company.test",
		Subject:     "Re: Ticket #100 Follow-up",
		FromName:    "Support Agent",
		FromAddress: acc.Email,
		ToAddress:   "customer@buyer.test",
		InReplyTo:   "<ticket-100-r2@helpdesk.test>",
		References:  "<ticket-100-root@buyer.test> <ticket-100-r1@company.test> <ticket-100-r2@helpdesk.test>",
		ReceivedAt:  now.Add(time.Minute),
		Snippet:     "Resolved",
		TextBody:    "We have resolved the issue.",
	})
	if err != nil {
		t.Fatalf("SaveOutboundMessage 失败: %v", err)
	}

	outDetail, err := st.GetMessage(outSummary.ID)
	if err != nil {
		t.Fatalf("GetMessage 读取出站邮件失败: %v", err)
	}
	wantOutRefs := "<ticket-100-root@buyer.test> <ticket-100-r1@company.test> <ticket-100-r2@helpdesk.test>"
	if outDetail.InReplyTo != "<ticket-100-r2@helpdesk.test>" || outDetail.References != wantOutRefs {
		t.Fatalf("SaveOutboundMessage 未完整持久化线程头: inReplyTo=%q, refs=%q", outDetail.InReplyTo, outDetail.References)
	}

	mergedID, dupInserted, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent",
		UID:         305,
		MessageID:   "ticket-100-r3@company.test",
		Subject:     "Re: Ticket #100 Follow-up",
		FromAddress: acc.Email,
		ToAddress:   "customer@buyer.test",
		Direction:   "outbound",
		ReceivedAt:  now.Add(time.Minute),
		TextBody:    "We have resolved the issue.",
	})
	if err != nil || dupInserted || mergedID != outSummary.ID {
		t.Fatalf("远端 Sent 回拉合并异常: id=%d, inserted=%v, err=%v", mergedID, dupInserted, err)
	}
	afterMerge, err := st.GetMessage(outSummary.ID)
	if err != nil || afterMerge.References != wantOutRefs || afterMerge.InReplyTo != "<ticket-100-r2@helpdesk.test>" {
		t.Fatalf("远端 Sent 合并后不应丢失本地已存 References 链: %+v, err=%v", afterMerge, err)
	}
}

func TestOutboundDedupeForRewrittenMessageIDAndStartupMigration(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "outbound_rewrite_dedupe.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbPath, vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:       "feedback@maillite.dev",
		DisplayName: "MailLite 官方反馈",
		Provider:    "exmail_qq",
		IMAPHost:    "imap.exmail.qq.com",
		IMAPPort:    993,
		SMTPHost:    "smtp.exmail.qq.com",
		SMTPPort:    465,
		Password:    "secret-pass",
		ProxyMode:   "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	now := time.Now().UTC().Truncate(time.Second)

	// 场景 1：腾讯企业邮在自动保存至 Sent Messages 时，为客户端 Message-ID 拼接 16 位十六进制前缀 + "+"
	origMsgID := "1796734068894534000.76305d6605b661a61fb7@maillite.dev"
	rewrittenMsgID := "84AEE79770A6DF24+" + origMsgID
	local1, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		MessageID:   origMsgID,
		Subject:     "已收到反馈",
		FromName:    acc.DisplayName,
		FromAddress: acc.Email,
		ToAddress:   "reporter@example.com",
		ReceivedAt:  now,
		Snippet:     "马上修复",
		TextBody:    "马上修复",
	})
	if err != nil {
		t.Fatalf("SaveOutboundMessage 失败: %v", err)
	}
	if st.IsMessageBoundToRemoteUID(local1.ID) {
		t.Fatalf("未绑定远端 UID 时 IsMessageBoundToRemoteUID 应为 false")
	}

	mergedID, insertedNew, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent Messages",
		UID:         1,
		MessageID:   rewrittenMsgID,
		Subject:     "已收到反馈",
		FromName:    acc.DisplayName,
		FromAddress: acc.Email,
		ToAddress:   "reporter@example.com",
		ReceivedAt:  now,
		Snippet:     "马上修复",
		TextBody:    "马上修复",
		Direction:   "outbound",
		IsRead:      true,
	})
	if err != nil || insertedNew || mergedID != local1.ID {
		t.Fatalf("腾讯企业邮前缀改写 Message-ID 应原地合并: mergedID=%d(want %d), insertedNew=%v, err=%v", mergedID, local1.ID, insertedNew, err)
	}
	if !st.IsMessageBoundToRemoteUID(local1.ID) {
		t.Fatalf("原地升级后 IsMessageBoundToRemoteUID 应为 true")
	}
	if !st.HasRemoteOutboundByMessageID(acc.ID, origMsgID) || !st.HasRemoteOutboundByMessageID(acc.ID, rewrittenMsgID) {
		t.Fatalf("HasRemoteOutboundByMessageID 应对原 Message-ID 与前缀改写后 ID 均返回 true")
	}
	upgraded1, err := st.GetMessage(local1.ID)
	if err != nil || upgraded1.Mailbox != "Sent Messages" || upgraded1.UID != 1 || upgraded1.MessageID != rewrittenMsgID {
		t.Fatalf("原地升级结果不符: %+v, err=%v", upgraded1, err)
	}

	// 场景 2：服务端彻底重写 Message-ID，同时验证连续发出两封相同内容的邮件执行 1-to-1 消费绝不误吞第二封
	t2 := now.Add(2 * time.Minute)
	dupA, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		MessageID:   "client-dup-a@maillite.dev",
		Subject:     "Re: 已收到反馈",
		FromAddress: acc.Email,
		ToAddress:   "reporter@example.com",
		ReceivedAt:  t2,
		TextBody:    "收到",
	})
	if err != nil {
		t.Fatal(err)
	}
	dupB, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:   acc.ID,
		MessageID:   "client-dup-b@maillite.dev",
		Subject:     "Re: 已收到反馈",
		FromAddress: acc.Email,
		ToAddress:   "reporter@example.com",
		ReceivedAt:  t2.Add(5 * time.Second),
		TextBody:    "收到",
	})
	if err != nil {
		t.Fatal(err)
	}

	mA, insA, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent Messages",
		UID:         2,
		MessageID:   "tencent_completely_new_001@qq.com",
		Subject:     "Re: 已收到反馈",
		FromAddress: acc.Email,
		ToAddress:   "reporter@example.com",
		ReceivedAt:  t2.Add(1 * time.Second),
		TextBody:    "收到\r\n",
		Direction:   "outbound",
		IsRead:      true,
	})
	if err != nil || insA || mA != dupA.ID {
		t.Fatalf("第 1 封完全重写 Message-ID 应 1-to-1 绑定 dupA: id=%d(want %d), ins=%v, err=%v", mA, dupA.ID, insA, err)
	}
	mB, insB, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Sent Messages",
		UID:         3,
		MessageID:   "tencent_completely_new_002@qq.com",
		Subject:     "Re: 已收到反馈",
		FromAddress: acc.Email,
		ToAddress:   "reporter@example.com",
		ReceivedAt:  t2.Add(6 * time.Second),
		TextBody:    "收到",
		Direction:   "outbound",
		IsRead:      true,
	})
	if err != nil || insB || mB != dupB.ID {
		t.Fatalf("第 2 封完全重写 Message-ID 应 1-to-1 绑定 dupB: id=%d(want %d), ins=%v, err=%v", mB, dupB.ID, insB, err)
	}

	_, sentTotal, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Filter: "sent"})
	if err != nil || sentTotal != 3 {
		t.Fatalf("期望已发送总数严格为 3（1 封前缀改写 + 2 封连发同内容），实际 got=%d, err=%v", sentTotal, err)
	}

	// 场景 3：模拟升级前旧版数据库已遗留的两条重复记录（本地未绑定 uid<0 + 远端带前缀 remote_uid>0），重启 Open 自动自愈合并
	_ = st.Close()
	rawDB, err := sqlOpenForTest(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	legacyOrigID := "1796739999000000000.abcdef0123456789abcd@maillite.dev"
	legacyPrefixedID := "99BBCCDD11223344+" + legacyOrigID
	legacyTime := now.Add(10 * time.Minute)
	_, err = rawDB.Exec(`
		PRAGMA user_version = 0;
		INSERT INTO messages (
			account_id, mailbox, uid, remote_uid, message_id, subject, from_name, from_address,
			to_address, in_reply_to, references_header, sender_key, received_at, snippet, text_body,
			direction, is_read, is_starred, is_deleted, has_attachments, raw_size
		) VALUES
		(?, 'Sent', -99, 0, ?, '历史重复气泡', 'MailLite', 'feedback@maillite.dev', 'reporter@example.com', '<root@example.com>', '<root@example.com>', 'reporter@example.com', ?, '马上修复', '马上修复', 'outbound', 1, 1, 0, 0, 364),
		(?, 'Sent Messages', ?, 44, ?, '历史重复气泡', 'MailLite', 'feedback@maillite.dev', 'reporter@example.com', '', '', 'reporter@example.com', ?, '马上修复', '马上修复', 'outbound', 1, 0, 0, 0, 744)
	`, acc.ID, legacyOrigID, legacyTime, acc.ID, computeStorageUID("Sent Messages", 44), legacyPrefixedID, legacyTime)
	_ = rawDB.Close()
	if err != nil {
		t.Fatalf("写入历史重复记录失败: %v", err)
	}

	reopened, err := Open(dbPath, vault)
	if err != nil {
		t.Fatalf("重新打开并自愈存量重复记录失败: %v", err)
	}
	defer reopened.Close()

	sentList, sentAfterHeal, err := reopened.ListMessages(MessageQuery{AccountID: acc.ID, Filter: "sent", Limit: 20})
	if err != nil || sentAfterHeal != 4 {
		t.Fatalf("重启自愈后已发送总数应收敛为 4（消除 1 条冗余本地临时行），实际 got=%d, err=%v", sentAfterHeal, err)
	}
	var healedID int64
	for _, item := range sentList {
		if item.Subject == "历史重复气泡" {
			healedID = item.ID
			if item.UID != 44 || !item.IsStarred {
				t.Fatalf("自愈保留的远端记录应保留 UID=44 并继承星标: %+v", item)
			}
		}
	}
	if healedID == 0 {
		t.Fatalf("未找到自愈保留的远端记录")
	}
	healedDetail, err := reopened.GetMessage(healedID)
	if err != nil || healedDetail.InReplyTo != "<root@example.com>" || healedDetail.References != "<root@example.com>" {
		t.Fatalf("自愈后应无损继承原本地临时记录的线程头: %+v, err=%v", healedDetail, err)
	}
}

func TestMarkQueryReadScopes(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "mark_view_read.db"), vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	defer st.Close()

	disabled := false
	acc, err := st.CreateAccount(AccountInput{
		Email:    "owner@example.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "owner pass 1234",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatalf("创建账号失败: %v", err)
	}

	uidCounter := uint32(0)
	save := func(in MessageInsert) int64 {
		t.Helper()
		uidCounter++
		in.AccountID = acc.ID
		if in.UID == 0 {
			in.UID = uidCounter
		}
		if in.ToAddress == "" {
			in.ToAddress = acc.Email
		}
		if in.ReceivedAt.IsZero() {
			in.ReceivedAt = time.Now()
		}
		if in.Direction == "" {
			in.Direction = "inbound"
		}
		id, _, sErr := st.SaveMessage(in)
		if sErr != nil {
			t.Fatalf("保存邮件失败: %v", sErr)
		}
		return id
	}
	isRead := func(id int64) bool {
		t.Helper()
		d, gErr := st.GetMessage(id)
		if gErr != nil {
			t.Fatalf("读取邮件 %d 失败: %v", id, gErr)
		}
		return d.IsRead
	}

	// 1. 默认收件箱：只标收件箱未读，不误标垃圾箱与已发送
	aliceInbox := save(MessageInsert{Mailbox: "INBOX", FromName: "Alice", FromAddress: "alice@example.com", Subject: "Daily sync notes", IsRead: false})
	otpInbox := save(MessageInsert{Mailbox: "INBOX", FromName: "OTP", FromAddress: "otp@service.dev", Subject: "登录验证码", OTPCode: "123456", IsRead: false})
	starredInbox := save(MessageInsert{Mailbox: "INBOX", FromName: "Star", FromAddress: "star@example.com", Subject: "星标报告", IsStarred: true, IsRead: false})
	spamUnread := save(MessageInsert{Mailbox: "Spam", FromName: "Promo", FromAddress: "promo@spam.dev", Subject: "Spam promo", IsRead: false})
	sentUnread := save(MessageInsert{Mailbox: "Sent", Direction: "outbound", FromAddress: acc.Email, ToAddress: "alice@example.com", Subject: "Sent item", IsRead: false})

	targets, err := st.MarkQueryRead(MessageQuery{AccountID: acc.ID})
	if err != nil {
		t.Fatalf("默认收件箱 MarkQueryRead 失败: %v", err)
	}
	if len(targets) != 3 {
		t.Fatalf("默认收件箱应标记 3 封未读, got=%d", len(targets))
	}
	if !isRead(aliceInbox) || !isRead(otpInbox) || !isRead(starredInbox) {
		t.Fatalf("默认收件箱未读邮件未被标为已读")
	}
	if isRead(spamUnread) {
		t.Fatalf("默认收件箱不应误标垃圾箱邮件")
	}
	if isRead(sentUnread) {
		t.Fatalf("默认收件箱不应误标已发送邮件")
	}

	// 2. 垃圾箱筛选：只标垃圾箱未读
	spamExtra := save(MessageInsert{Mailbox: "Spam", FromName: "Promo2", FromAddress: "promo2@spam.dev", Subject: "Another spam", IsRead: false})
	targets, err = st.MarkQueryRead(MessageQuery{AccountID: acc.ID, Filter: "spam"})
	if err != nil || len(targets) != 2 {
		t.Fatalf("垃圾箱筛选 MarkQueryRead 异常: targets=%d, err=%v", len(targets), err)
	}
	if !isRead(spamUnread) || !isRead(spamExtra) {
		t.Fatalf("垃圾箱筛选未标未读垃圾邮件")
	}

	// 3. 搜索关键词筛选：只标命中搜索结果的未读
	searchHit := save(MessageInsert{Mailbox: "INBOX", FromName: "Bob", FromAddress: "bob@example.com", Subject: "Alpha needle report", IsRead: false})
	searchMiss := save(MessageInsert{Mailbox: "INBOX", FromName: "Bob", FromAddress: "bob@example.com", Subject: "Beta haystack report", IsRead: false})
	targets, err = st.MarkQueryRead(MessageQuery{AccountID: acc.ID, Search: "needle"})
	if err != nil || len(targets) != 1 {
		t.Fatalf("搜索筛选 MarkQueryRead 异常: targets=%d, err=%v", len(targets), err)
	}
	if !isRead(searchHit) || isRead(searchMiss) {
		t.Fatalf("搜索筛选应仅标记命中搜索结果的未读邮件")
	}

	// 4. 发件人筛选
	daveUnread := save(MessageInsert{Mailbox: "INBOX", FromName: "Dave", FromAddress: "dave@example.com", Subject: "Dave mail", IsRead: false})
	erinUnread := save(MessageInsert{Mailbox: "INBOX", FromName: "Erin", FromAddress: "erin@example.com", Subject: "Erin mail", IsRead: false})
	targets, err = st.MarkQueryRead(MessageQuery{AccountID: acc.ID, SenderKey: "dave@example.com"})
	if err != nil || len(targets) != 1 {
		t.Fatalf("发件人筛选 MarkQueryRead 异常: targets=%d, err=%v", len(targets), err)
	}
	if !isRead(daveUnread) || isRead(erinUnread) {
		t.Fatalf("发件人筛选应仅标记指定联系人的未读邮件")
	}

	// 5. 星标 / 验证码筛选
	starredFilterHit := save(MessageInsert{Mailbox: "INBOX", FromName: "Star2", FromAddress: "star2@example.com", Subject: "Starred filter item", IsStarred: true, IsRead: false})
	starredFilterMiss := save(MessageInsert{Mailbox: "INBOX", FromName: "Plain", FromAddress: "plain@example.com", Subject: "Plain item", IsRead: false})
	targets, err = st.MarkQueryRead(MessageQuery{AccountID: acc.ID, Filter: "starred"})
	if err != nil || len(targets) != 1 {
		t.Fatalf("星标筛选 MarkQueryRead 异常: targets=%d, err=%v", len(targets), err)
	}
	if !isRead(starredFilterHit) || isRead(starredFilterMiss) {
		t.Fatalf("星标筛选应仅标记星标未读邮件")
	}

	otpFilterHit := save(MessageInsert{Mailbox: "INBOX", FromName: "OTP2", FromAddress: "otp2@service.dev", Subject: "Code 999111", OTPCode: "999111", IsRead: false})
	otpFilterMiss := save(MessageInsert{Mailbox: "INBOX", FromName: "NoOTP", FromAddress: "nootp@example.com", Subject: "Normal mail", IsRead: false})
	targets, err = st.MarkQueryRead(MessageQuery{AccountID: acc.ID, Filter: "otp"})
	if err != nil || len(targets) != 1 {
		t.Fatalf("验证码筛选 MarkQueryRead 异常: targets=%d, err=%v", len(targets), err)
	}
	if !isRead(otpFilterHit) || isRead(otpFilterMiss) {
		t.Fatalf("验证码筛选应仅标记验证码未读邮件")
	}

	// 6. 自定义文件夹：只标文件夹内联系人的未读邮件（不标外部的 frank）
	carolUnread := save(MessageInsert{Mailbox: "INBOX", FromName: "Carol", FromAddress: "carol@partner.dev", Subject: "Partner update", IsRead: false})
	frankUnread := save(MessageInsert{Mailbox: "INBOX", FromName: "Frank", FromAddress: "frank@example.com", Subject: "Unrelated mail", IsRead: false})
	folder, err := st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "合作伙伴",
		Icon:       "briefcase",
		Color:      "emerald",
		SenderKeys: []string{"carol@partner.dev"},
	})
	if err != nil {
		t.Fatalf("创建自定义文件夹失败: %v", err)
	}
	targets, err = st.MarkQueryRead(MessageQuery{AccountID: acc.ID, FolderID: folder.ID})
	if err != nil || len(targets) != 1 {
		t.Fatalf("自定义文件夹 MarkQueryRead 异常: targets=%d, err=%v", len(targets), err)
	}
	if !isRead(carolUnread) || isRead(frankUnread) {
		t.Fatalf("自定义文件夹应仅标记文件夹内联系人的未读邮件")
	}

	// 不存在的文件夹返回空且不报错
	emptyTargets, err := st.MarkQueryRead(MessageQuery{AccountID: acc.ID, FolderID: 999999})
	if err != nil || len(emptyTargets) != 0 {
		t.Fatalf("不存在文件夹应返回空: targets=%d, err=%v", len(emptyTargets), err)
	}
}

func TestBatchMailExtrasStore(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "batch_extras.db"), vault)
	if err != nil {
		t.Fatalf("初始化库失败: %v", err)
	}
	defer st.Close()

	acc1, err := st.CreateAccount(AccountInput{
		Email:    "batch1@example.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "batch1 secret",
	})
	if err != nil {
		t.Fatalf("创建账号 1 失败: %v", err)
	}
	acc2, err := st.CreateAccount(AccountInput{
		Email:    "batch2@example.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "batch2 secret",
	})
	if err != nil {
		t.Fatalf("创建账号 2 失败: %v", err)
	}

	uid := uint32(0)
	saveMsg := func(in MessageInsert) int64 {
		t.Helper()
		uid++
		in.AccountID = acc1.ID
		if in.UID == 0 {
			in.UID = uid
		}
		if in.ReceivedAt.IsZero() {
			in.ReceivedAt = time.Now()
		}
		id, _, sErr := st.SaveMessage(in)
		if sErr != nil {
			t.Fatalf("保存邮件失败: %v", sErr)
		}
		return id
	}

	// 1. ListAttachmentsByMessageIDs 忽略内联附件与已软删邮件
	msg1 := saveMsg(MessageInsert{
		FromAddress:    "alice@example.com",
		ToAddress:      acc1.Email,
		Subject:        "with real and inline",
		IsRead:         true,
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "1", Filename: "logo.png", ContentType: "image/png", IsInline: true, Size: 3},
			{PartID: "2", Filename: "real1.pdf", ContentType: "application/pdf", Size: 10, LocalPath: "/tmp/real1.pdf"},
		},
	})
	msg2 := saveMsg(MessageInsert{
		FromAddress:    "alice@example.com",
		ToAddress:      acc1.Email,
		Subject:        "with real two",
		IsRead:         true,
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "3", Filename: "real2.txt", ContentType: "text/plain", Size: 5},
		},
	})
	msgDeleted := saveMsg(MessageInsert{
		FromAddress:    "alice@example.com",
		ToAddress:      acc1.Email,
		Subject:        "deleted with attachment",
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "4", Filename: "deleted.txt", ContentType: "text/plain", Size: 5},
		},
	})
	if _, err := st.SoftDeleteMessages([]int64{msgDeleted}); err != nil {
		t.Fatalf("软删邮件失败: %v", err)
	}

	atts, err := st.ListAttachmentsByMessageIDs([]int64{msg2, msg1, msgDeleted, msg2, 0, -3})
	if err != nil {
		t.Fatalf("ListAttachmentsByMessageIDs 失败: %v", err)
	}
	if len(atts) != 2 {
		t.Fatalf("应返回 2 个真实非内联附件，got=%d (%+v)", len(atts), atts)
	}
	if atts[0].MessageID != msg1 || atts[0].Filename != "real1.pdf" || atts[1].MessageID != msg2 || atts[1].Filename != "real2.txt" {
		t.Fatalf("附件排序或过滤不符合预期: %+v", atts)
	}
	if atts[0].IsInline || !atts[0].Cached || atts[0].Mailbox != "INBOX" || atts[0].MessageUID != 1 {
		t.Fatalf("附件字段映射不符合预期: %+v", atts[0])
	}
	if atts[1].Cached {
		t.Fatalf("无本地路径附件 Cached 应为 false: %+v", atts[1])
	}
	emptyAtts, err := st.ListAttachmentsByMessageIDs([]int64{0, -1})
	if err != nil || len(emptyAtts) != 0 {
		t.Fatalf("无效 ID 应返回空列表: len=%d err=%v", len(emptyAtts), err)
	}

	// 2. MarkSendersRead 多发件人 / 账号过滤 / 排除出站
	aliceUnread1 := saveMsg(MessageInsert{FromAddress: "alice@example.com", ToAddress: acc1.Email, Subject: "alice unread 1", IsRead: false})
	aliceUnread2 := saveMsg(MessageInsert{FromAddress: "alice@example.com", ToAddress: acc1.Email, Subject: "alice unread 2", IsRead: false})
	aliceRead := saveMsg(MessageInsert{FromAddress: "alice@example.com", ToAddress: acc1.Email, Subject: "alice already read", IsRead: true})
	bobUnread := saveMsg(MessageInsert{FromAddress: "bob@example.com", ToAddress: acc1.Email, Subject: "bob unread", IsRead: false})
	aliceOutbound := saveMsg(MessageInsert{Direction: "outbound", FromAddress: acc1.Email, ToAddress: "alice@example.com", Subject: "outbound to alice", IsRead: false})
	acc2AliceUnread := func() int64 {
		id, _, sErr := st.SaveMessage(MessageInsert{AccountID: acc2.ID, UID: 9001, FromAddress: "alice@example.com", ToAddress: acc2.Email, Subject: "acc2 alice unread", IsRead: false, ReceivedAt: time.Now()})
		if sErr != nil {
			t.Fatalf("保存账号 2 邮件失败: %v", sErr)
		}
		return id
	}()

	readState := func(id int64) bool {
		t.Helper()
		d, gErr := st.GetMessage(id)
		if gErr != nil {
			t.Fatalf("读取邮件 %d 失败: %v", id, gErr)
		}
		return d.IsRead
	}

	targets, err := st.MarkSendersRead([]string{" ALICE@example.com ", "alice@example.com", "bob@example.com", ""}, acc1.ID)
	if err != nil {
		t.Fatalf("MarkSendersRead 失败: %v", err)
	}
	if len(targets) != 3 {
		t.Fatalf("账号 1 应标记 3 封未读入站邮件，got=%d", len(targets))
	}
	if !readState(aliceUnread1) || !readState(aliceUnread2) || !readState(bobUnread) {
		t.Fatalf("目标发件人的未读入站邮件应被标为已读")
	}
	if !readState(aliceRead) {
		t.Fatalf("已读邮件状态不应被破坏")
	}
	if readState(aliceOutbound) {
		t.Fatalf("出站邮件不应被 MarkSendersRead 标为已读")
	}
	if readState(acc2AliceUnread) {
		t.Fatalf("限定账号时不应影响其他账号邮件")
	}
	// 不限账号时跨账号标记，且仍排除出站
	targets, err = st.MarkSendersRead([]string{"alice@example.com"}, 0)
	if err != nil || len(targets) != 1 {
		t.Fatalf("跨账号 MarkSendersRead 异常: targets=%d err=%v", len(targets), err)
	}
	if !readState(acc2AliceUnread) || readState(aliceOutbound) {
		t.Fatalf("跨账号标记结果不符合预期")
	}
	emptyTargets, err := st.MarkSendersRead([]string{"  ", ""}, acc1.ID)
	if err != nil || len(emptyTargets) != 0 {
		t.Fatalf("空发件人列表应返回空: targets=%d err=%v", len(emptyTargets), err)
	}

	// 3. UpdateTGFolderMembershipBatch 批量 add/remove 与幂等性
	folder, err := st.CreateTGCustomFolder(TGCustomFolderInput{Name: "批量文件夹", Icon: "folder", Color: "blue"})
	if err != nil {
		t.Fatalf("创建自定义文件夹失败: %v", err)
	}
	folderKeys := func() []string {
		t.Helper()
		rows, qErr := st.writeDB.Query(`SELECT sender_key FROM tg_folder_senders WHERE folder_id = ? ORDER BY sender_key ASC`, folder.ID)
		if qErr != nil {
			t.Fatalf("查询文件夹成员失败: %v", qErr)
		}
		defer rows.Close()
		var keys []string
		for rows.Next() {
			var k string
			if sErr := rows.Scan(&k); sErr != nil {
				t.Fatalf("扫描文件夹成员失败: %v", sErr)
			}
			keys = append(keys, k)
		}
		return keys
	}

	affected, err := st.UpdateTGFolderMembershipBatch(folder.ID, []string{"Alice@Example.com", " bob@example.com ", "alice@example.com", ""}, "add")
	if err != nil || affected != 2 {
		t.Fatalf("批量 add 失败: affected=%d err=%v", affected, err)
	}
	affected, err = st.UpdateTGFolderMembershipBatch(folder.ID, []string{"alice@example.com", "bob@example.com"}, "add")
	if err != nil || affected != 2 {
		t.Fatalf("重复批量 add 应幂等: affected=%d err=%v", affected, err)
	}
	if got := folderKeys(); len(got) != 2 || got[0] != "alice@example.com" || got[1] != "bob@example.com" {
		t.Fatalf("批量 add 成员不符合预期: %v", got)
	}
	affected, err = st.UpdateTGFolderMembershipBatch(folder.ID, []string{"alice@example.com"}, "remove")
	if err != nil || affected != 1 {
		t.Fatalf("批量 remove 失败: affected=%d err=%v", affected, err)
	}
	if got := folderKeys(); len(got) != 1 || got[0] != "bob@example.com" {
		t.Fatalf("批量 remove 后成员不符合预期: %v", got)
	}
	if n, err := st.UpdateTGFolderMembershipBatch(folder.ID, []string{"", "   "}, "add"); err != nil || n != 0 {
		t.Fatalf("空列表批量操作应返回 0: n=%d err=%v", n, err)
	}
	if _, err := st.UpdateTGFolderMembershipBatch(folder.ID, []string{"carol@example.com"}, "toggle"); err == nil {
		t.Fatalf("批量操作不支持 toggle，应报错")
	}
	if _, err := st.UpdateTGFolderMembershipBatch(999999, []string{"carol@example.com"}, "add"); err == nil || !strings.Contains(err.Error(), "不存在") {
		t.Fatalf("不存在的文件夹应报错: %v", err)
	}
	if _, err := st.UpdateTGFolderMembershipBatch(999999, []string{"", "   "}, "add"); err == nil || !strings.Contains(err.Error(), "不存在") {
		t.Fatalf("不存在的文件夹即便 keys 为空也必须先报文件夹不存在: %v", err)
	}
}

func TestMarkQueryReadLargeCustomFolderChunking(t *testing.T) {
	dir := t.TempDir()
	vault := mustTestVault(t, dir)
	st, err := Open(filepath.Join(dir, "mark_query_chunk.db"), vault)
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email:    "chunk@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secret",
	})
	if err != nil {
		t.Fatal(err)
	}

	folder, err := st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:     "超大通配分组",
		Icon:     "folder",
		Color:    "blue",
		Patterns: []string{"*@*.bulk.test"},
	})
	if err != nil {
		t.Fatal(err)
	}

	const totalSenders = sqliteMaxIDChunk + 40
	now := time.Now().UTC()
	for i := 0; i < totalSenders; i++ {
		if _, _, err := st.SaveMessage(MessageInsert{
			AccountID:   acc.ID,
			UID:         uint32(i + 1),
			FromAddress: fmt.Sprintf("u%d@s%d.bulk.test", i, i),
			ToAddress:   acc.Email,
			Subject:     fmt.Sprintf("Bulk #%d", i),
			TextBody:    "unread bulk message",
			ReceivedAt:  now.Add(-time.Duration(i) * time.Second),
			IsRead:      false,
		}); err != nil {
			t.Fatalf("插入第 %d 封邮件失败: %v", i, err)
		}
	}
	// 额外插入 1 封不在该分组内的未读邮件，确认不被误标
	outsideID, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         uint32(totalSenders + 10),
		FromAddress: "keep@other.org",
		ToAddress:   acc.Email,
		Subject:     "Keep Unread",
		ReceivedAt:  now,
		IsRead:      false,
	})
	if err != nil {
		t.Fatal(err)
	}

	targets, err := st.MarkQueryRead(MessageQuery{
		AccountID: acc.ID,
		FolderID:  folder.ID,
	})
	if err != nil {
		t.Fatalf("MarkQueryRead 分块处理超过 %d 个联系人失败: %v", sqliteMaxIDChunk, err)
	}
	if len(targets) != totalSenders {
		t.Fatalf("预期标记 %d 封未读邮件，实际=%d", totalSenders, len(targets))
	}
	outsideMsg, err := st.GetMessage(outsideID)
	if err != nil || outsideMsg.IsRead {
		t.Fatalf("分组外邮件不应被误标为已读: msg=%+v err=%v", outsideMsg, err)
	}
}

func TestSchemaMigrationV2IdempotentFastPath(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "migration_v2.db")
	vault := mustTestVault(t, dir)

	st, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("首次打开失败: %v", err)
	}

	var uv int
	if err := st.writeDB.QueryRow(`PRAGMA user_version`).Scan(&uv); err != nil || uv != currentSchemaVersion {
		t.Fatalf("迁移后 user_version 应为 %d，实际 %d err=%v", currentSchemaVersion, uv, err)
	}
	checkCol := func(table, col string) {
		t.Helper()
		rows, qErr := st.readDB.Query(`PRAGMA table_info(` + table + `)`)
		if qErr != nil {
			t.Fatalf("读取表 %s 结构失败: %v", table, qErr)
		}
		defer rows.Close()
		found := false
		for rows.Next() {
			var cid, notnull, pk int
			var name, ctype string
			var dflt any
			if rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk) == nil && name == col {
				found = true
			}
		}
		if !found {
			t.Fatalf("缺少列 %s.%s", table, col)
		}
	}
	for _, c := range [][2]string{
		{"messages", "transport"}, {"messages", "remote_id"}, {"messages", "delivered_to"},
		{"attachments", "remote_att_id"},
		{"account_folder_cursors", "delta_token"}, {"account_folder_cursors", "next_link"},
		{"accounts", "preferred_transport"}, {"accounts", "sync_days_limit"},
		{"accounts", "exclude_from_unified"}, {"accounts", "pause_background_poll"},
		{"accounts", "group_name"}, {"accounts", "accent_color"},
		{"accounts", "catchall_domain"}, {"accounts", "default_signature"},
	} {
		checkCol(c[0], c[1])
	}
	var idxCnt int
	if err := st.readDB.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_messages_remote_id','idx_messages_delivered_to')`).Scan(&idxCnt); err != nil || idxCnt != 2 {
		t.Fatalf("双轨索引未完整创建: idxCnt=%d err=%v", idxCnt, err)
	}
	_ = st.Close()

	// 已升级库再次冷启动直接命中 user_version 快速返回，不重复执行 v1 全量 ensureColumn
	started := time.Now()
	reopened, err := Open(dbFile, vault)
	if err != nil {
		t.Fatalf("已升级库二次打开失败: %v", err)
	}
	defer reopened.Close()
	if elapsed := time.Since(started); elapsed > 150*time.Millisecond {
		t.Fatalf("已升级库冷启动迁移探针过慢: %v", elapsed)
	}
	if err := reopened.writeDB.QueryRow(`PRAGMA user_version`).Scan(&uv); err != nil || uv != currentSchemaVersion {
		t.Fatalf("二次打开 user_version 漂移: %d err=%v", uv, err)
	}
}

func TestGraphDualTrackIdsAndPolymorphicFlagTargets(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "graph_dual.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(AccountInput{
		Email: "dual@example.com", Provider: "custom", IMAPHost: "imap.example.com", IMAPPort: 993, Password: "password123456",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	imapID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, Mailbox: "INBOX", UID: 42,
		MessageID: "<legacy-graph@example.com>", Subject: "历史 IMAP 邮件",
		FromAddress: "billing@example.com", ToAddress: "dual@example.com",
		ReceivedAt: time.Now().Add(-time.Hour),
		Attachments: []Attachment{
			{PartID: "2", Encoding: "base64", Filename: "invoice.pdf", ContentType: "application/pdf", Size: 2048},
		},
	})
	if err != nil || !inserted {
		t.Fatalf("保存历史 IMAP 邮件失败: id=%d inserted=%v err=%v", imapID, inserted, err)
	}

	// 同账号 Graph 同步回拉相同 Internet-Message-ID：应原地绑定升级而非新增重复行，并补绑附件 remote_att_id
	upgradedID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, Mailbox: "Inbox", UID: 0, Transport: "graph",
		RemoteID: "AAMk-remote-0001", MessageID: "<LEGACY-GRAPH@example.com>",
		Subject: "历史 IMAP 邮件", FromAddress: "billing@example.com", ToAddress: "dual@example.com",
		DeliveredTo: "alias@example.com", ReceivedAt: time.Now().Add(-time.Hour),
		Attachments: []Attachment{
			{PartID: "2", Encoding: "base64", Filename: "invoice.pdf", ContentType: "application/pdf", Size: 2048, RemoteAttID: "att-remote-0001"},
		},
	})
	if err != nil || inserted || upgradedID != imapID {
		t.Fatalf("Graph 原地升级异常: id=%d want=%d inserted=%v err=%v", upgradedID, imapID, inserted, err)
	}
	detail, err := st.GetMessage(imapID)
	if err != nil {
		t.Fatalf("GetMessage 失败: %v", err)
	}
	if detail.Transport != "graph" || detail.RemoteID != "AAMk-remote-0001" || detail.DeliveredTo != "alias@example.com" {
		t.Fatalf("原地升级字段异常: %+v", detail.MessageSummary)
	}
	if len(detail.Attachments) != 1 || detail.Attachments[0].RemoteAttID != "att-remote-0001" ||
		detail.Attachments[0].Transport != "graph" || detail.Attachments[0].MessageRemoteID != "AAMk-remote-0001" {
		t.Fatalf("附件双轨字段未补齐: %+v", detail.Attachments)
	}

	// 全新 Graph 邮件 UID=0 自动分配账号专属负数 UID；同 remote_id 再次写入幂等跳过
	g1ID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, UID: 0, Transport: "graph", RemoteID: "AAMk-remote-0002",
		MessageID: "<graph-new-2@example.com>", Subject: "Graph 新邮件", FromAddress: "sender@graph.example",
		ToAddress: "dual@example.com", DeliveredTo: "dual-alias@example.com", ReceivedAt: time.Now(),
		Attachments: []Attachment{{PartID: "1", Encoding: "base64", Filename: "doc.pdf", ContentType: "application/pdf", Size: 99, RemoteAttID: "att-remote-0002"}},
	})
	if err != nil || !inserted || g1ID <= 0 {
		t.Fatalf("保存全新 Graph 邮件失败: id=%d inserted=%v err=%v", g1ID, inserted, err)
	}
	g1Detail, err := st.GetMessage(g1ID)
	if err != nil || g1Detail.Transport != "graph" || g1Detail.RemoteID != "AAMk-remote-0002" || g1Detail.DeliveredTo != "dual-alias@example.com" {
		t.Fatalf("全新 Graph 邮件字段异常: %+v err=%v", g1Detail, err)
	}
	var g1RawUID int64
	_ = st.readDB.QueryRow(`SELECT uid FROM messages WHERE id = ?`, g1ID).Scan(&g1RawUID)
	if g1RawUID >= 0 {
		t.Fatalf("全新 Graph 邮件应分配负数 UID，实际 %d", g1RawUID)
	}
	if _, insertedAgain, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, UID: 0, Transport: "graph", RemoteID: "AAMk-remote-0002",
		MessageID: "<graph-new-2@example.com>", Subject: "Graph 新邮件", ReceivedAt: time.Now(),
	}); err != nil || insertedAgain {
		t.Fatalf("相同 remote_id 重复写入应幂等跳过: inserted=%v err=%v", insertedAgain, err)
	}
	g2ID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, UID: 0, Transport: "graph", RemoteID: "AAMk-remote-0003",
		MessageID: "<graph-new-3@example.com>", Subject: "Graph 新邮件 3", FromAddress: "sender@graph.example",
		ToAddress: "dual@example.com", ReceivedAt: time.Now(),
	})
	if err != nil || !inserted {
		t.Fatalf("保存第二封 Graph 邮件失败: %v", err)
	}
	g2Detail, _ := st.GetMessage(g2ID)
	var g2RawUID int64
	_ = st.readDB.QueryRow(`SELECT uid FROM messages WHERE id = ?`, g2ID).Scan(&g2RawUID)
	if g2RawUID >= 0 || g2RawUID >= g1RawUID || g2Detail.RemoteID != "AAMk-remote-0003" {
		t.Fatalf("Graph 递减负数 UID 分配异常: g1=%d g2=%d", g1RawUID, g2RawUID)
	}

	// IMAP 邮件 + Graph 邮件混合批量标已读，返回多态 MessageFlagTarget
	imapOnlyID, _, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, Mailbox: "INBOX", UID: 77, MessageID: "<imap-only@example.com>",
		Subject: "IMAP 普通邮件", FromAddress: "imap@example.com", ToAddress: "dual@example.com", ReceivedAt: time.Now(),
	})
	if err != nil {
		t.Fatalf("保存 IMAP 普通邮件失败: %v", err)
	}
	targets, err := st.SetMessagesRead([]int64{g1ID, imapOnlyID}, true)
	if err != nil || len(targets) != 2 {
		t.Fatalf("SetMessagesRead 多态目标异常: targets=%+v err=%v", targets, err)
	}
	var sawGraph, sawIMAP bool
	for _, tg := range targets {
		if tg.Transport == "graph" && tg.RemoteID == "AAMk-remote-0002" && tg.AccountID == acc.ID && tg.Mailbox == "INBOX" {
			sawGraph = true
		}
		if tg.Transport == "imap" && tg.UID == 77 && tg.RemoteID == "" && tg.AccountID == acc.ID {
			sawIMAP = true
		}
	}
	if !sawGraph || !sawIMAP {
		t.Fatalf("多态目标未同时覆盖 Graph 与 IMAP: %+v", targets)
	}
}

func TestSaveMessagesBatchAtomicSingleTransaction(t *testing.T) {
	dir := t.TempDir()
	dbFile := filepath.Join(dir, "batch.db")
	st, err := Open(dbFile, mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()
	acc, err := st.CreateAccount(AccountInput{Email: "batch@example.com", Provider: "gmail", IMAPHost: "imap.gmail.com", IMAPPort: 993, Password: "password123456"})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	now := time.Now()
	items := []MessageInsert{
		{AccountID: acc.ID, UID: 0, Transport: "graph", RemoteID: "batch-r1", MessageID: "<batch-r1@example.com>", Subject: "一", FromAddress: "a@example.com", ToAddress: "batch@example.com", DeliveredTo: "alias@example.com", ReceivedAt: now,
			Attachments: []Attachment{{PartID: "1", Filename: "a.txt", Size: 1, RemoteAttID: "att-r1"}}},
		{AccountID: acc.ID, UID: 0, Transport: "graph", RemoteID: "batch-r1", MessageID: "<batch-r1@example.com>", Subject: "一（重复）", FromAddress: "a@example.com", ToAddress: "batch@example.com", ReceivedAt: now},
		{AccountID: acc.ID, UID: 0, Transport: "graph", RemoteID: "batch-r2", MessageID: "<batch-r2@example.com>", Subject: "二", FromAddress: "b@example.com", ToAddress: "batch@example.com", ReceivedAt: now},
		{AccountID: acc.ID, UID: 100, Mailbox: "INBOX", MessageID: "<batch-imap-100@example.com>", Subject: "三", FromAddress: "c@example.com", ToAddress: "batch@example.com", ReceivedAt: now},
		{AccountID: acc.ID, UID: 100, Mailbox: "INBOX", MessageID: "<batch-imap-100@example.com>", Subject: "三（重复）", FromAddress: "c@example.com", ToAddress: "batch@example.com", ReceivedAt: now},
	}
	ids, summaries, err := st.SaveMessagesBatch(items)
	if err != nil {
		t.Fatalf("SaveMessagesBatch 失败: %v", err)
	}
	if len(ids) != 3 || len(summaries) != 3 {
		t.Fatalf("批量保存应只返回 3 条真正新插入结果: ids=%v summaries=%d", ids, len(summaries))
	}
	for i := range ids {
		if summaries[i].ID != ids[i] {
			t.Fatalf("摘要顺序/ID 不匹配: idx=%d id=%d summary=%d", i, ids[i], summaries[i].ID)
		}
	}
	if summaries[0].Transport != "graph" || summaries[0].RemoteID != "batch-r1" || summaries[0].DeliveredTo != "alias@example.com" {
		t.Fatalf("Graph 批次摘要字段异常: %+v", summaries[0])
	}
	if summaries[2].Transport != "imap" || summaries[2].RemoteID != "" || summaries[2].UID != 100 {
		t.Fatalf("IMAP 批次摘要字段异常: %+v", summaries[2])
	}
	d0, err := st.GetMessage(ids[0])
	if err != nil || len(d0.Attachments) != 1 || d0.Attachments[0].RemoteAttID != "att-r1" {
		t.Fatalf("批量保存附件单事务写入异常: %+v err=%v", d0, err)
	}
	var count int
	_ = st.readDB.QueryRow(`SELECT COUNT(*) FROM messages`).Scan(&count)
	if count != 3 {
		t.Fatalf("批内重复项未去重: count=%d", count)
	}

	// 任一子项附件写入失败时整个事务必须回滚，不留半截邮件记录
	triggerConn, err := sqlOpenForTest(dbFile)
	if err != nil {
		t.Fatalf("打开失败: %v", err)
	}
	if _, err := triggerConn.Exec(`CREATE TRIGGER fail_boom_att BEFORE INSERT ON attachments WHEN NEW.filename = 'boom.txt' BEGIN SELECT RAISE(ABORT, 'boom'); END;`); err != nil {
		_ = triggerConn.Close()
		t.Fatalf("创建失败触发器失败: %v", err)
	}
	_ = triggerConn.Close()
	_, _, err = st.SaveMessagesBatch([]MessageInsert{
		{AccountID: acc.ID, UID: 201, Subject: "应回滚-1", FromAddress: "x@example.com", ToAddress: "batch@example.com", ReceivedAt: now},
		{AccountID: acc.ID, UID: 202, Subject: "应回滚-2", FromAddress: "x@example.com", ToAddress: "batch@example.com", ReceivedAt: now,
			Attachments: []Attachment{{PartID: "1", Filename: "boom.txt", Size: 1}}},
	})
	if err == nil {
		t.Fatalf("预期触发事务回滚错误")
	}
	_ = st.readDB.QueryRow(`SELECT COUNT(*) FROM messages`).Scan(&count)
	if count != 3 {
		t.Fatalf("批量事务未原子回滚: count=%d", count)
	}
}

func TestExcludeFromUnifiedAcrossGlobalViews(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "exclude_global.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	accA, err := st.CreateAccount(AccountInput{Email: "a@example.com", Provider: "gmail", IMAPHost: "imap.gmail.com", IMAPPort: 993, Password: "password123456"})
	if err != nil {
		t.Fatalf("创建账号 A 失败: %v", err)
	}
	exclude := true
	accB, err := st.CreateAccount(AccountInput{
		Email: "b@example.com", Provider: "gmail", IMAPHost: "imap.gmail.com", IMAPPort: 993, Password: "password123456",
		ExcludeFromUnified: &exclude,
	})
	if err != nil {
		t.Fatalf("创建账号 B 失败: %v", err)
	}

	// 账号 A：alice 发来未读 OTP 邮件；账号 B：alice 发来普通未读、bob 发来未读 OTP（已归档）、carol 发来普通未读
	a1, _, err := st.SaveMessage(MessageInsert{AccountID: accA.ID, UID: 1, Subject: "A 的 OTP", FromAddress: "alice@example.com", FromName: "Alice", ToAddress: "a@example.com", OTPCode: "111111", ReceivedAt: time.Now()})
	if err != nil {
		t.Fatalf("保存 A1 失败: %v", err)
	}
	b1, _, _ := st.SaveMessage(MessageInsert{AccountID: accB.ID, UID: 1, Subject: "B 的普通邮件", FromAddress: "alice@example.com", FromName: "Alice", ToAddress: "b@example.com", ReceivedAt: time.Now()})
	b2, _, _ := st.SaveMessage(MessageInsert{AccountID: accB.ID, UID: 2, Subject: "B 的已归档 OTP", FromAddress: "bob@example.com", FromName: "Bob", ToAddress: "b@example.com", OTPCode: "222222", ReceivedAt: time.Now()})
	b3, _, _ := st.SaveMessage(MessageInsert{AccountID: accB.ID, UID: 3, Subject: "B 的 carol", FromAddress: "carol@example.com", FromName: "Carol", ToAddress: "b@example.com", ReceivedAt: time.Now()})
	if b1 == 0 || b2 == 0 || b3 == 0 {
		t.Fatalf("保存 B 侧邮件失败")
	}
	if _, err := st.UpdateSenderPrefsBatch([]string{"bob@example.com"}, "archive"); err != nil {
		t.Fatalf("归档 bob 失败: %v", err)
	}

	// 1. 全局邮件列表 / 概览角标排除 B，显式查看 B 仍可见
	globalList, globalTotal, err := st.ListMessages(MessageQuery{Limit: 50})
	if err != nil || globalTotal != 1 || len(globalList) != 1 || globalList[0].ID != a1 || globalList[0].AccountExcludeFromUnified {
		t.Fatalf("全局 ListMessages 未排除 exclude 账号: total=%d list=%+v err=%v", globalTotal, globalList, err)
	}
	bList, bTotal, err := st.ListMessages(MessageQuery{AccountID: accB.ID, Limit: 50})
	if err != nil || bTotal != 3 || len(bList) != 3 {
		t.Fatalf("显式查看 B 账号应返回 3 封: total=%d err=%v", bTotal, err)
	}
	for _, it := range bList {
		if !it.AccountExcludeFromUnified {
			t.Fatalf("单账号列表应带 AccountExcludeFromUnified=true: %+v", it)
		}
	}
	aList, _, _ := st.ListMessages(MessageQuery{AccountID: accA.ID, Limit: 50})
	if len(aList) != 1 || aList[0].AccountExcludeFromUnified {
		t.Fatalf("A 账号标记异常: %+v", aList)
	}
	ovGlobal, err := st.GetOverviewCountsByAccount(0)
	if err != nil || ovGlobal.Total != 1 || ovGlobal.Unread != 1 || ovGlobal.OTP != 1 {
		t.Fatalf("全局概览角标未排除 B: %+v err=%v", ovGlobal, err)
	}
	ovB, err := st.GetOverviewCountsByAccount(accB.ID)
	if err != nil || ovB.Total != 3 || ovB.Unread != 3 || ovB.OTP != 1 {
		t.Fatalf("B 账号概览应独立可见: %+v err=%v", ovB, err)
	}

	// 2. /tg 会话列表、归档摘要、OTP 摘要、快速分拣计划排除 B
	globalThreads, globalThreadTotal, err := st.ListSenderThreads(ThreadQuery{Limit: 50})
	if err != nil || globalThreadTotal != 1 || len(globalThreads) != 1 || globalThreads[0].SenderAddress != "alice@example.com" || globalThreads[0].AccountCount != 1 {
		t.Fatalf("全局 /tg 会话未排除 B: total=%d threads=%+v err=%v", globalThreadTotal, globalThreads, err)
	}
	bThreads, bThreadTotal, _ := st.ListSenderThreads(ThreadQuery{AccountID: accB.ID, Archived: true, Limit: 50})
	if bThreadTotal != 1 || len(bThreads) != 1 || bThreads[0].SenderAddress != "bob@example.com" {
		t.Fatalf("归档查询未隔离 B 账号: %+v", bThreads)
	}
	bAllThreads, bAllTotal, _ := st.ListSenderThreads(ThreadQuery{AccountID: accB.ID, Limit: 50})
	if bAllTotal != 2 || len(bAllThreads) != 2 {
		t.Fatalf("B 主列表应有 alice/carol 两个会话: total=%d %+v", bAllTotal, bAllThreads)
	}
	archGlobal, _ := st.GetArchivedSummary(0)
	if archGlobal.ThreadCount != 0 || archGlobal.UnreadCount != 0 {
		t.Fatalf("全局归档摘要未排除 B: %+v", archGlobal)
	}
	archB, _ := st.GetArchivedSummary(accB.ID)
	if archB.ThreadCount != 1 {
		t.Fatalf("B 归档摘要异常: %+v", archB)
	}
	otpGlobal, _ := st.GetOTPBotSummary(0)
	if otpGlobal.TotalCount != 1 || otpGlobal.UnreadCount != 1 {
		t.Fatalf("全局 OTP 摘要未排除 B: %+v", otpGlobal)
	}
	otpB, _ := st.GetOTPBotSummary(accB.ID)
	if otpB.TotalCount != 1 || otpB.UnreadCount != 1 {
		t.Fatalf("B OTP 摘要异常: %+v", otpB)
	}
	triageGlobal, err := st.GetTGTriagePlan(0)
	if err != nil || len(triageGlobal.UnreadOTPIDs) != 1 || triageGlobal.UnreadOTPIDs[0] != a1 {
		t.Fatalf("全局快速分拣计划未排除 B: %+v err=%v", triageGlobal, err)
	}
	triageB, err := st.GetTGTriagePlan(accB.ID)
	if err != nil || len(triageB.UnreadOTPIDs) != 1 || triageB.UnreadOTPIDs[0] != b2 {
		t.Fatalf("B 快速分拣计划异常: %+v err=%v", triageB, err)
	}
	viewGlobal, err := st.QueryTGThreadsView("sender", ThreadQuery{Limit: 50})
	if err != nil || len(viewGlobal.Senders) != 1 || viewGlobal.OTPBot.TotalCount != 1 || viewGlobal.Archived.ThreadCount != 0 {
		t.Fatalf("QueryTGThreadsView 全局视图未排除 B: %+v err=%v", viewGlobal, err)
	}

	// 3. 全局聊天流 / 批量已读排除 B
	globalChat, chatTotal, err := st.ListChatMessages(ChatMessageQuery{Limit: 50})
	if err != nil || chatTotal != 1 || len(globalChat) != 1 || globalChat[0].ID != a1 {
		t.Fatalf("全局聊天流未排除 B: total=%d items=%+v err=%v", chatTotal, globalChat, err)
	}
	bChat, bChatTotal, _ := st.ListChatMessages(ChatMessageQuery{AccountID: accB.ID, Limit: 50})
	if bChatTotal != 3 || len(bChat) != 3 {
		t.Fatalf("B 账号聊天流异常: total=%d", bChatTotal)
	}
	if _, err := st.MarkSenderRead("alice@example.com", 0); err != nil {
		t.Fatalf("全局 MarkSenderRead 失败: %v", err)
	}
	if d, _ := st.GetMessage(b1); d.IsRead {
		t.Fatalf("全局 MarkSenderRead 不应误标 exclude 账号 B 的邮件")
	}
	if _, err := st.MarkOTPRead(0); err != nil {
		t.Fatalf("全局 MarkOTPRead 失败: %v", err)
	}
	if d, _ := st.GetMessage(b2); d.IsRead {
		t.Fatalf("全局 MarkOTPRead 不应误标 exclude 账号 B 的 OTP")
	}
	if _, err := st.MarkAllRead(0); err != nil {
		t.Fatalf("全局 MarkAllRead 失败: %v", err)
	}
	for _, id := range []int64{b1, b2, b3} {
		if d, _ := st.GetMessage(id); d.IsRead {
			t.Fatalf("全局 MarkAllRead 不应误标 exclude 账号 B 邮件 id=%d", id)
		}
	}
	if d, _ := st.GetMessage(a1); !d.IsRead {
		t.Fatalf("全局批量已读应正常标记 A 账号邮件")
	}
}

func TestAccountSettingsNormalizationBackupAndFolderCursor(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "settings_backup.db"), mustTestVault(t, dir))
	if err != nil {
		t.Fatalf("Open 失败: %v", err)
	}
	defer st.Close()

	pref := " GRAPH "
	syncDays := -7
	exclude := true
	pause := true
	group := "  工作邮箱  "
	accent := " #336699 "
	catchall := " @Corp.Example.COM "
	sig := "Best regards,\nTeam"
	acc, err := st.CreateAccount(AccountInput{
		Email: "settings@example.com", Provider: "custom", IMAPHost: "imap.example.com", IMAPPort: 993, Password: "password123456",
		PreferredTransport: &pref, SyncDaysLimit: &syncDays, ExcludeFromUnified: &exclude, PauseBackgroundPoll: &pause,
		GroupName: &group, AccentColor: &accent, CatchallDomain: &catchall, DefaultSignature: &sig,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	if acc.PreferredTransport != "graph" || acc.SyncDaysLimit != 0 || !acc.ExcludeFromUnified || !acc.PauseBackgroundPoll ||
		acc.GroupName != "工作邮箱" || acc.AccentColor != "#336699" || acc.CatchallDomain != "corp.example.com" || acc.DefaultSignature != sig {
		t.Fatalf("账号设置规范化异常: %+v", acc)
	}

	// 局部更新保留未传字段；非法值归一化为 auto / 0 / 去 @ 小写
	badPref := "pop3"
	newCatchall := "@Mail.Example.ORG"
	newSig := "New Sign"
	updated, err := st.UpdateAccount(acc.ID, AccountInput{PreferredTransport: &badPref, CatchallDomain: &newCatchall, DefaultSignature: &newSig})
	if err != nil {
		t.Fatalf("UpdateAccount 失败: %v", err)
	}
	if updated.PreferredTransport != "auto" || updated.CatchallDomain != "mail.example.org" || updated.DefaultSignature != newSig ||
		!updated.ExcludeFromUnified || !updated.PauseBackgroundPoll || updated.GroupName != "工作邮箱" || updated.AccentColor != "#336699" {
		t.Fatalf("局部更新/非法归一化异常: %+v", updated)
	}

	// 备份导出与跨实例还原完整保留 8 个新字段
	pass := "BackupPass#2026"
	envelope, _, err := st.exportEncryptedBackupWithIter(pass, "v1.4.0-m1", nil, crypto.MinBackupKDFIter)
	if err != nil {
		t.Fatalf("导出备份失败: %v", err)
	}
	dst := newIsolatedTestStore(t)
	if _, err := dst.ImportEncryptedBackup(envelope, pass, BackupImportOptions{ConflictMode: BackupConflictSkip}); err != nil {
		t.Fatalf("导入备份失败: %v", err)
	}
	dstAccounts, err := dst.ListAccounts()
	if err != nil || len(dstAccounts) != 1 {
		t.Fatalf("导入后账号数异常: len=%d err=%v", len(dstAccounts), err)
	}
	got := dstAccounts[0]
	if got.PreferredTransport != "auto" || got.SyncDaysLimit != 0 || !got.ExcludeFromUnified || !got.PauseBackgroundPoll ||
		got.GroupName != "工作邮箱" || got.AccentColor != "#336699" || got.CatchallDomain != "mail.example.org" || got.DefaultSignature != newSig {
		t.Fatalf("备份还原账号设置不一致: %+v", got)
	}

	// 读写游标：IMAP UID 游标与 Graph deltaToken/nextLink 共存互不覆盖，Reset 只清 Graph 字段
	if _, ok := st.GetFolderCursorState(acc.ID, "INBOX"); ok {
		t.Fatalf("初始不应存在文件夹游标")
	}
	if err := st.UpdateFolderCursor(acc.ID, "INBOX", 777, 88); err != nil {
		t.Fatalf("UpdateFolderCursor 失败: %v", err)
	}
	if err := st.SaveGraphFolderCursor(acc.ID, "INBOX", "delta-token-1", "https://graph.next/1", true); err != nil {
		t.Fatalf("SaveGraphFolderCursor 失败: %v", err)
	}
	cur, ok := st.GetFolderCursorState(acc.ID, "INBOX")
	if !ok || cur.AccountID != acc.ID || cur.Mailbox != "INBOX" || cur.UIDValidity != 777 || cur.LastSyncedUID != 88 ||
		cur.DeltaToken != "delta-token-1" || cur.NextLink != "https://graph.next/1" || !cur.FullSyncDone {
		t.Fatalf("多态游标共存读取异常: %+v ok=%v", cur, ok)
	}
	// IMAP 更新 UID 游标不应覆盖 Graph 字段
	if err := st.UpdateFolderCursor(acc.ID, "INBOX", 777, 99); err != nil {
		t.Fatalf("二次 UpdateFolderCursor 失败: %v", err)
	}
	cur, _ = st.GetFolderCursorState(acc.ID, "INBOX")
	if cur.LastSyncedUID != 99 || cur.DeltaToken != "delta-token-1" || cur.NextLink != "https://graph.next/1" || !cur.FullSyncDone {
		t.Fatalf("IMAP 游标更新覆盖了 Graph 字段: %+v", cur)
	}
	if err := st.ResetGraphFolderCursor(acc.ID, "INBOX"); err != nil {
		t.Fatalf("ResetGraphFolderCursor 失败: %v", err)
	}
	cur, ok = st.GetFolderCursorState(acc.ID, "INBOX")
	if !ok || cur.DeltaToken != "" || cur.NextLink != "" || cur.FullSyncDone || cur.UIDValidity != 777 || cur.LastSyncedUID != 99 {
		t.Fatalf("Reset Graph 游标异常: %+v ok=%v", cur, ok)
	}
}
