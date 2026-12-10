package store

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
)

func newIsolatedTestStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	v, err := crypto.NewVaultFromDirWithOptions(dir, crypto.VaultOptions{
		SkipKeychain:  true,
		PreferKeyfile: true,
	})
	if err != nil {
		t.Fatalf("NewVaultFromDirWithOptions: %v", err)
	}
	st, err := Open(filepath.Join(dir, "mailbox.db"), v)
	if err != nil {
		t.Fatalf("Open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestEncryptedBackupExportAndImportAcrossVaults(t *testing.T) {
	src := newIsolatedTestStore(t)

	// 1. 创建带自定义 IMAP/SMTP、独立代理、停用状态的授权码邮箱
	disabled := false
	accPwd, err := src.CreateAccount(AccountInput{
		Email:             "custom@corp.example.com",
		DisplayName:       "Corp Mail",
		Provider:          "custom",
		IMAPHost:          "imap.corp.example.com",
		IMAPPort:          1993,
		SMTPHost:          "smtp.corp.example.com",
		SMTPPort:          1465,
		AuthType:          AuthTypePassword,
		Password:          "my-custom-auth-secret-99",
		ProxyMode:         "custom",
		CustomProxy:       "socks5://pxuser:pxpass@127.0.0.1:1080",
		InitialFetchLimit: 100,
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatalf("create password account: %v", err)
	}

	// 2. 创建带 Outlook OAuth2 刷新令牌、自定义 ClientID/Secret/Tenant/Scope 的邮箱
	accOAuth, err := src.CreateAccount(AccountInput{
		Email:             "dev@outlook.com",
		DisplayName:       "Outlook Dev",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		SMTPHost:          "smtp.office365.com",
		SMTPPort:          587,
		AuthType:          AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     "11111111-2222-3333-4444-555555555555",
		OAuthClientSecret: "entra-client-secret-xyz",
		OAuthTenant:       "consumers",
		OAuthRefreshToken: "M.C510_BAY.2.U.refresh_token_secret_value_123456",
		OAuthScope:        "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access",
		ProxyMode:         "direct",
		InitialFetchLimit: FullSyncFetchLimit,
	})
	if err != nil {
		t.Fatalf("create oauth account: %v", err)
	}

	// 3. 创建绑定整箱邮箱、联系人与域名通配的 /tg 分组
	_, err = src.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "开发警报",
		Icon:       "code",
		Color:      "emerald",
		AccountIDs: []int64{accPwd.ID, accOAuth.ID},
		SenderKeys: []string{"noreply@github.com"},
		Patterns:   []string{"@alerts.example.com"},
	})
	if err != nil {
		t.Fatalf("create tg folder: %v", err)
	}

	backupPass := "Backup#Passphrase#2026"
	envelope, summary, err := src.exportEncryptedBackupWithIter(backupPass, "v1.3.9", nil, crypto.MinBackupKDFIter)
	if err != nil {
		t.Fatalf("export backup: %v", err)
	}
	if summary.AccountCount != 2 || summary.FolderCount != 1 {
		t.Fatalf("unexpected export summary: %+v", summary)
	}
	rawStr := string(envelope)
	for _, secret := range []string{
		"custom@corp.example.com",
		"my-custom-auth-secret-99",
		"M.C510_BAY.2.U.refresh_token_secret_value_123456",
		"entra-client-secret-xyz",
		"pxpass",
		"开发警报",
	} {
		if strings.Contains(rawStr, secret) {
			t.Fatalf("backup envelope leaked sensitive data %q", secret)
		}
	}

	// 在拥有全新随机主密钥的目标实例中导入（先插一条无关邮箱使自增 account_id 错位，验证跨实例 ID 重映射）
	dst := newIsolatedTestStore(t)
	dummy, err := dst.CreateAccount(AccountInput{
		Email:    "first-local@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "abcdefghijklmnop",
	})
	if err != nil {
		t.Fatalf("create dummy account: %v", err)
	}

	// 先跑一次 DryRun 预览，确保零写入
	previewRes, err := dst.ImportEncryptedBackup(envelope, backupPass, BackupImportOptions{
		ConflictMode:     BackupConflictSkip,
		IncludeTGFolders: true,
		DryRun:           true,
	})
	if err != nil {
		t.Fatalf("dry run import: %v", err)
	}
	if !previewRes.DryRun || previewRes.TotalAccounts != 2 || previewRes.CreatedCount != 2 || previewRes.FoldersCreated != 1 {
		t.Fatalf("unexpected dry run result: %+v", previewRes)
	}
	if listAfterDryRun, _ := dst.ListAccounts(); len(listAfterDryRun) != 1 {
		t.Fatalf("dry run modified accounts count: got %d, want 1", len(listAfterDryRun))
	}

	// 正式导入到新库
	impRes, err := dst.ImportEncryptedBackup(envelope, backupPass, BackupImportOptions{
		ConflictMode:     BackupConflictSkip,
		IncludeTGFolders: true,
	})
	if err != nil {
		t.Fatalf("import backup: %v", err)
	}
	if impRes.CreatedCount != 2 || impRes.FoldersCreated != 1 || impRes.FailedCount != 0 {
		t.Fatalf("unexpected import result: %+v", impRes)
	}

	dstAccounts, err := dst.ListAccounts()
	if err != nil || len(dstAccounts) != 3 {
		t.Fatalf("list dst accounts: len=%d err=%v", len(dstAccounts), err)
	}

	byEmail := make(map[string]Account)
	for _, a := range dstAccounts {
		byEmail[a.Email] = a
	}

	restoredPwdAcc := byEmail["custom@corp.example.com"]
	if restoredPwdAcc.ID == accPwd.ID && dummy.ID == 1 {
		// dummy 占了 ID=1，故新导入的 ID 必然错位为 2 和 3
	}
	if restoredPwdAcc.IMAPHost != "imap.corp.example.com" || restoredPwdAcc.IMAPPort != 1993 ||
		restoredPwdAcc.SMTPHost != "smtp.corp.example.com" || restoredPwdAcc.SMTPPort != 1465 ||
		restoredPwdAcc.ProxyMode != "custom" || restoredPwdAcc.CustomProxy != "socks5://pxuser:pxpass@127.0.0.1:1080" ||
		restoredPwdAcc.InitialFetchLimit != 100 || restoredPwdAcc.Enabled {
		t.Fatalf("restored password account config mismatch: %+v", restoredPwdAcc)
	}
	decPwd, err := dst.DecryptAccountPassword(&restoredPwdAcc)
	if err != nil || decPwd != "my-custom-auth-secret-99" {
		t.Fatalf("restored password mismatch: got %q, err=%v", decPwd, err)
	}

	restoredOAuthAcc := byEmail["dev@outlook.com"]
	if restoredOAuthAcc.AuthType != AuthTypeOAuth2 || restoredOAuthAcc.ProxyMode != "direct" ||
		restoredOAuthAcc.InitialFetchLimit != FullSyncFetchLimit || !restoredOAuthAcc.Enabled {
		t.Fatalf("restored oauth account metadata mismatch: %+v", restoredOAuthAcc)
	}
	decOAuth, err := dst.DecryptAccountOAuth(&restoredOAuthAcc)
	if err != nil {
		t.Fatalf("decrypt restored oauth: %v", err)
	}
	if decOAuth.RefreshToken != "M.C510_BAY.2.U.refresh_token_secret_value_123456" ||
		decOAuth.ClientID != "11111111-2222-3333-4444-555555555555" ||
		decOAuth.ClientSecret != "entra-client-secret-xyz" ||
		decOAuth.Tenant != "consumers" ||
		!strings.Contains(decOAuth.Scope, "SMTP.Send") {
		t.Fatalf("restored oauth credential mismatch: %+v", decOAuth)
	}

	// 验证 /tg 分组已精准映射到目标库新分配的 AccountIDs（2 和 3）
	folders, err := dst.ListTGCustomFolders()
	if err != nil || len(folders) != 1 {
		t.Fatalf("list restored folders: len=%d err=%v", len(folders), err)
	}
	f := folders[0]
	if f.Name != "开发警报" || f.Icon != "code" || f.Color != "emerald" {
		t.Fatalf("restored folder meta mismatch: %+v", f)
	}
	if len(f.AccountIDs) != 2 ||
		!((f.AccountIDs[0] == restoredPwdAcc.ID && f.AccountIDs[1] == restoredOAuthAcc.ID) ||
			(f.AccountIDs[0] == restoredOAuthAcc.ID && f.AccountIDs[1] == restoredPwdAcc.ID)) {
		t.Fatalf("restored folder account_ids not remapped to new IDs (%d, %d): got %v", restoredPwdAcc.ID, restoredOAuthAcc.ID, f.AccountIDs)
	}
	if len(f.SenderKeys) != 1 || f.SenderKeys[0] != "noreply@github.com" || len(f.Patterns) != 1 || f.Patterns[0] != "*@alerts.example.com" {
		t.Fatalf("restored folder rules mismatch: %+v", f)
	}
}

func TestEncryptedBackupConflictSkipAndOverwritePreservesMessages(t *testing.T) {
	src := newIsolatedTestStore(t)
	_, err := src.CreateAccount(AccountInput{
		Email:       "same@example.com",
		DisplayName: "New Backup Name",
		Provider:    "custom",
		IMAPHost:    "imap.new-server.com",
		IMAPPort:    993,
		AuthType:    AuthTypePassword,
		Password:    "brand-new-secret-2026",
		ProxyMode:   "custom",
		CustomProxy: "http://127.0.0.1:7890",
	})
	if err != nil {
		t.Fatalf("src create: %v", err)
	}
	_, _ = src.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "工作箱",
		Icon:       "briefcase",
		Color:      "amber",
		SenderKeys: []string{"boss@company.com"},
	})

	pass := "Migrate#Secret#88"
	envelope, _, err := src.exportEncryptedBackupWithIter(pass, "v1.3.9", nil, crypto.MinBackupKDFIter)
	if err != nil {
		t.Fatalf("export: %v", err)
	}

	dst := newIsolatedTestStore(t)
	origAcc, err := dst.CreateAccount(AccountInput{
		Email:             "same@example.com",
		DisplayName:       "Old Local Name",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		AuthType:          AuthTypeOAuth2,
		OAuthClientID:     "99999999-8888-7777-6666-555555555555",
		OAuthTenant:       "common",
		OAuthRefreshToken: "M.C500_OLD_REFRESH_TOKEN",
		ProxyMode:         "direct",
	})
	if err != nil {
		t.Fatalf("dst create orig: %v", err)
	}
	// 写入一封本地存量邮件，确认覆盖更新不会误删历史邮件
	if _, _, err := dst.SaveMessage(MessageInsert{
		AccountID:   origAcc.ID,
		UID:         101,
		Mailbox:     "INBOX",
		MessageID:   "<keep-me@example.com>",
		Subject:     "Important History",
		FromName:    "HR",
		FromAddress: "hr@company.com",
		ToAddress:   "same@example.com",
		ReceivedAt:  time.Now().UTC(),
		TextBody:    "Do not lose this message on overwrite.",
	}); err != nil {
		t.Fatalf("seed message: %v", err)
	}
	_, _ = dst.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "工作箱",
		Icon:       "folder",
		Color:      "blue",
		SenderKeys: []string{"local-colleague@company.com"},
	})

	// 1. skip 模式：保留旧账号不变
	skipRes, err := dst.ImportEncryptedBackup(envelope, pass, BackupImportOptions{
		ConflictMode:     BackupConflictSkip,
		IncludeTGFolders: true,
	})
	if err != nil {
		t.Fatalf("skip import: %v", err)
	}
	if skipRes.SkippedCount != 1 || skipRes.UpdatedCount != 0 || skipRes.FoldersMerged != 1 {
		t.Fatalf("unexpected skip result: %+v", skipRes)
	}
	afterSkip, _ := dst.GetAccount(origAcc.ID)
	if afterSkip.DisplayName != "Old Local Name" || afterSkip.AuthType != AuthTypeOAuth2 {
		t.Fatalf("skip mode mutated existing account: %+v", afterSkip)
	}

	// 2. overwrite 模式：原地更新账号配置、切换为 password 并清理旧 OAuth 密文，且原 ID 与历史邮件完好无损
	owRes, err := dst.ImportEncryptedBackup(envelope, pass, BackupImportOptions{
		ConflictMode:     BackupConflictOverwrite,
		IncludeTGFolders: true,
	})
	if err != nil {
		t.Fatalf("overwrite import: %v", err)
	}
	if owRes.UpdatedCount != 1 || owRes.SkippedCount != 0 || owRes.FoldersMerged != 1 {
		t.Fatalf("unexpected overwrite result: %+v", owRes)
	}
	afterOW, err := dst.GetAccount(origAcc.ID)
	if err != nil {
		t.Fatalf("get overwritten account: %v", err)
	}
	if afterOW.DisplayName != "New Backup Name" || afterOW.IMAPHost != "imap.new-server.com" ||
		afterOW.AuthType != AuthTypePassword || afterOW.HasOAuthToken ||
		afterOW.ProxyMode != "custom" || afterOW.CustomProxy != "http://127.0.0.1:7890" ||
		afterOW.TotalCount != 1 {
		t.Fatalf("overwritten account mismatch or lost messages: %+v", afterOW)
	}
	pwd, err := dst.DecryptAccountPassword(afterOW)
	if err != nil || pwd != "brand-new-secret-2026" {
		t.Fatalf("overwritten password mismatch: got %q err=%v", pwd, err)
	}

	// 同名分组在 overwrite 下更新了图标配色并合并了本地与备份包的两个联系人
	folders, _ := dst.ListTGCustomFolders()
	if len(folders) != 1 || folders[0].Icon != "briefcase" || folders[0].Color != "amber" || len(folders[0].SenderKeys) != 2 {
		t.Fatalf("merged folder mismatch: %+v", folders)
	}
}
