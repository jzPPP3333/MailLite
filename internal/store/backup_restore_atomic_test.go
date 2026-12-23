package store

import (
	"encoding/json"
	"strings"
	"testing"

	"mailbox-hub/internal/crypto"
)

func sealTestBackup(t *testing.T, payload BackupPayload, pass string) []byte {
	t.Helper()
	plain, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal backup payload: %v", err)
	}
	sealed, err := crypto.SealBackupJSONWithIter(plain, pass, crypto.MinBackupKDFIter)
	if err != nil {
		t.Fatalf("seal backup payload: %v", err)
	}
	return sealed
}

func TestBackupImportInvalidIdentityKeepsExistingIdentitiesAndReportsError(t *testing.T) {
	dst := newIsolatedTestStore(t)
	disabled := false
	acc, err := dst.CreateAccount(AccountInput{
		Email:       "keep.identity@example.com",
		DisplayName: "Original Name",
		Provider:    "custom",
		IMAPHost:    "imap.original.example.com",
		IMAPPort:    993,
		AuthType:    AuthTypePassword,
		Password:    "original-pass",
		ProxyMode:   "direct",
		Enabled:     &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount failed: %v", err)
	}
	origIdentity, err := dst.CreateAccountIdentity(acc.ID, AccountIdentityInput{
		Email:       "original-alias@example.com",
		DisplayName: "Original Alias",
		ReplyTo:     "reply@example.com",
		IsDefault:   true,
	})
	if err != nil {
		t.Fatalf("CreateAccountIdentity failed: %v", err)
	}

	const pass = "Backup#Atomic#Pass1"
	badPayload := BackupPayload{
		ExportedAt: "2026-12-24T00:00:00Z",
		Accounts: []BackupAccountEntry{{
			Email:       "keep.identity@example.com",
			DisplayName: "Backup Overwrite Name",
			Provider:    "custom",
			IMAPHost:    "imap.backup.example.com",
			IMAPPort:    993,
			AuthType:    AuthTypePassword,
			Password:    "backup-pass",
			ProxyMode:   "direct",
			Enabled:     true,
			Identities: []BackupIdentityEntry{
				{Email: "new-alias@example.com", DisplayName: "New Alias", IsDefault: true},
				{Email: "NEW-ALIAS@example.com", DisplayName: "Duplicate Alias"},
			},
		}},
	}
	sealed := sealTestBackup(t, badPayload, pass)
	res, err := dst.ImportEncryptedBackup(sealed, pass, BackupImportOptions{ConflictMode: BackupConflictOverwrite})
	if err != nil {
		t.Fatalf("import should surface per-account failure in result, not abort: %v", err)
	}
	if res.FailedCount != 1 || res.UpdatedCount != 0 || len(res.Failed) != 1 {
		t.Fatalf("重复发件身份备份必须明确失败而不能静默成功: %+v", res)
	}
	if !strings.Contains(res.Failed[0].Error, "重复") {
		t.Fatalf("失败原因应说明发件身份重复，实际: %q", res.Failed[0].Error)
	}
	identities, err := dst.ListAccountIdentities(acc.ID)
	if err != nil || len(identities) != 1 || identities[0].ID != origIdentity.ID || identities[0].Email != "original-alias@example.com" {
		t.Fatalf("覆盖导入失败不得删除或污染原发件身份: %+v err=%v", identities, err)
	}
	afterAcc, err := dst.GetAccount(acc.ID)
	if err != nil || afterAcc.DisplayName != "Original Name" || afterAcc.IMAPHost != "imap.original.example.com" {
		t.Fatalf("身份校验失败应在更新账号前中止，实际账号被修改: %+v err=%v", afterAcc, err)
	}

	// 创建分支遇到非法身份同样必须失败且不留下半导入账号
	fresh := newIsolatedTestStore(t)
	badCreate := BackupPayload{
		ExportedAt: "2026-12-24T00:00:00Z",
		Accounts: []BackupAccountEntry{{
			Email:     "brand.new@example.com",
			Provider:  "custom",
			IMAPHost:  "imap.example.com",
			IMAPPort:  993,
			AuthType:  AuthTypePassword,
			Password:  "secret-pass",
			ProxyMode: "direct",
			Enabled:   true,
			Identities: []BackupIdentityEntry{
				{Email: "ok@example.com"},
				{Email: "not-an-email"},
			},
		}},
	}
	res2, err := fresh.ImportEncryptedBackup(sealTestBackup(t, badCreate, pass), pass, BackupImportOptions{ConflictMode: BackupConflictSkip})
	if err != nil {
		t.Fatalf("create import returned fatal error: %v", err)
	}
	if res2.FailedCount != 1 || res2.CreatedCount != 0 {
		t.Fatalf("非法身份创建分支应失败并上报: %+v", res2)
	}
	accounts, _ := fresh.ListAccounts()
	if len(accounts) != 0 {
		t.Fatalf("非法身份创建失败后不应留下残缺账号: %+v", accounts)
	}

	// 合法备份仍能完整替换发件身份
	goodPayload := badPayload
	goodPayload.Accounts = []BackupAccountEntry{badPayload.Accounts[0]}
	goodPayload.Accounts[0].Identities = []BackupIdentityEntry{
		{Email: "new-alias@example.com", DisplayName: "New Alias", ReplyTo: "new-reply@example.com", IsDefault: true},
		{Email: "second-alias@example.com", DisplayName: "Second Alias"},
	}
	res3, err := dst.ImportEncryptedBackup(sealTestBackup(t, goodPayload, pass), pass, BackupImportOptions{ConflictMode: BackupConflictOverwrite})
	if err != nil || res3.UpdatedCount != 1 || res3.FailedCount != 0 {
		t.Fatalf("合法备份覆盖导入失败: res=%+v err=%v", res3, err)
	}
	identities3, err := dst.ListAccountIdentities(acc.ID)
	if err != nil || len(identities3) != 2 {
		t.Fatalf("合法备份应完整替换发件身份: %+v err=%v", identities3, err)
	}
	if identities3[0].Email != "new-alias@example.com" || !identities3[0].IsDefault || identities3[0].ReplyTo != "new-reply@example.com" {
		t.Fatalf("恢复后的默认身份字段异常: %+v", identities3[0])
	}
	if identities3[1].Email != "second-alias@example.com" || identities3[1].IsDefault {
		t.Fatalf("恢复后的第二身份字段异常: %+v", identities3[1])
	}
}

func TestBackupFolderRestoreFailureRollsBackWholeGroup(t *testing.T) {
	st := newIsolatedTestStore(t)
	existing, err := st.CreateTGCustomFolder(TGCustomFolderInput{
		Name:       "已有分组",
		Icon:       "folder",
		Color:      "blue",
		SenderKeys: []string{"old@example.com"},
	})
	if err != nil {
		t.Fatalf("create existing folder failed: %v", err)
	}
	// 注入第二/第三个分组写入失败：前一个新建分组与已有分组的部分合并都必须整体回滚
	if _, err := st.writeDB.Exec(`
		CREATE TRIGGER fail_bad_folder BEFORE INSERT ON tg_folders
		WHEN NEW.name = '坏分组'
		BEGIN
			SELECT RAISE(ABORT, 'injected folder failure');
		END
	`); err != nil {
		t.Fatalf("create failure trigger failed: %v", err)
	}
	created, merged, err := st.importTGFoldersFromBackup([]BackupTGFolderEntry{
		{Name: "新建分组", Icon: "code", Color: "emerald", SenderKeys: []string{"new@example.com"}},
		{Name: "已有分组", Icon: "briefcase", Color: "amber", SenderKeys: []string{"merged@example.com"}},
		{Name: "坏分组", Icon: "folder", Color: "blue"},
	}, BackupConflictOverwrite, false)
	if err == nil {
		t.Fatalf("注入失败后分组恢复应返回错误")
	}
	if created != 0 || merged != 0 {
		t.Fatalf("回滚后不应报告已创建/已合并数量: created=%d merged=%d", created, merged)
	}
	folders, err := st.ListTGCustomFolders()
	if err != nil {
		t.Fatalf("ListTGCustomFolders failed: %v", err)
	}
	if len(folders) != 1 || folders[0].ID != existing.ID || folders[0].Name != "已有分组" {
		t.Fatalf("失败恢复不应留下新建分组: %+v", folders)
	}
	got := folders[0]
	if got.Icon != "folder" || got.Color != "blue" {
		t.Fatalf("失败恢复不应部分更新已有分组样式: %+v", got)
	}
	if len(got.SenderKeys) != 1 || got.SenderKeys[0] != "old@example.com" {
		t.Fatalf("失败恢复不应部分合并已有分组规则: %+v", got.SenderKeys)
	}
}
