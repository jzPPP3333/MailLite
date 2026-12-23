package store

import (
	"testing"
	"time"
)

func createP2TestAccount(t *testing.T, st *Store) *Account {
	t.Helper()
	acc, err := st.CreateAccount(AccountInput{
		Email:             "p2@example.com",
		DisplayName:       "P2 User",
		Provider:          "custom",
		IMAPHost:          "imap.example.com",
		IMAPPort:          993,
		AuthType:          AuthTypePassword,
		Password:          "secret-pass-123",
		ProxyMode:         "direct",
		InitialFetchLimit: 50,
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	return acc
}

func TestUpdateAccountSwitchToFullSyncAdvancesEpochAndClearsGraphCursor(t *testing.T) {
	st := newIsolatedTestStore(t)
	acc := createP2TestAccount(t, st)
	now := time.Now().UTC()
	if _, err := st.writeDB.Exec(`
		INSERT INTO account_folder_cursors(account_id, mailbox, uid_validity, last_synced_uid, full_sync_done, delta_token, next_link, updated_at)
		VALUES (?, 'INBOX', 1, 10, 1, 'delta-token-old', 'next-link-old', ?)
	`, acc.ID, now); err != nil {
		t.Fatalf("insert cursor: %v", err)
	}
	var epochBefore int
	if err := st.readDB.QueryRow(`SELECT COALESCE(sync_epoch, 0) FROM accounts WHERE id = ?`, acc.ID).Scan(&epochBefore); err != nil {
		epochBefore = -1
	}

	updated, err := st.UpdateAccount(acc.ID, AccountInput{
		Email:             acc.Email,
		Provider:          acc.Provider,
		IMAPHost:          acc.IMAPHost,
		IMAPPort:          acc.IMAPPort,
		AuthType:          acc.AuthType,
		ProxyMode:         acc.ProxyMode,
		InitialFetchLimit: FullSyncFetchLimit,
	})
	if err != nil {
		t.Fatalf("UpdateAccount: %v", err)
	}
	if updated.InitialFetchLimit != FullSyncFetchLimit {
		t.Fatalf("initial_fetch_limit = %d, want %d", updated.InitialFetchLimit, FullSyncFetchLimit)
	}
	var delta, next string
	var fullDone int
	if err := st.readDB.QueryRow(`SELECT full_sync_done, delta_token, next_link FROM account_folder_cursors WHERE account_id = ?`, acc.ID).Scan(&fullDone, &delta, &next); err != nil {
		t.Fatalf("query cursor: %v", err)
	}
	if fullDone != 0 || delta != "" || next != "" {
		t.Fatalf("切换全量同步后游标未清空: full=%d delta=%q next=%q", fullDone, delta, next)
	}
	var epochAfter int
	if err := st.readDB.QueryRow(`SELECT COALESCE(sync_epoch, 0) FROM accounts WHERE id = ?`, acc.ID).Scan(&epochAfter); err == nil && epochBefore >= 0 {
		if epochAfter <= epochBefore {
			t.Fatalf("sync_epoch 应递增: before=%d after=%d", epochBefore, epochAfter)
		}
	}
}

func TestOutboxStagingStartupClearsFreshAndRuntimePurgesStale(t *testing.T) {
	st := newIsolatedTestStore(t)
	acc := createP2TestAccount(t, st)
	env := OutboxEnvelope{To: "to@example.com", Subject: "hi", TextBody: "body"}

	freshID, _, err := st.CreateStagingOutboxItem(acc.ID, time.Now().UTC(), env)
	if err != nil {
		t.Fatalf("create fresh staging: %v", err)
	}
	// 启动清理：即使是刚写入的 staging 也必须清掉
	terminal, err := st.ResetStaleOutboxOnStartup()
	if err != nil {
		t.Fatalf("ResetStaleOutboxOnStartup: %v", err)
	}
	found := false
	for _, item := range terminal {
		if item.ID == freshID {
			found = true
		}
	}
	if !found {
		t.Fatalf("启动清理未返回新建 staging 记录: %+v", terminal)
	}
	if _, err := st.GetOutboxItemSummary(freshID); err == nil {
		t.Fatalf("staging 记录应已被启动清理删除")
	}

	// 运行期清理：新鲜记录保留，超时记录删除
	keepID, _, err := st.CreateStagingOutboxItem(acc.ID, time.Now().UTC(), env)
	if err != nil {
		t.Fatalf("create keep staging: %v", err)
	}
	staleID, _, err := st.CreateStagingOutboxItem(acc.ID, time.Now().UTC(), env)
	if err != nil {
		t.Fatalf("create stale staging: %v", err)
	}
	old := time.Now().UTC().Add(-time.Hour)
	if _, err := st.writeDB.Exec(`UPDATE outbox_queue SET updated_at = ? WHERE id = ?`, old, staleID); err != nil {
		t.Fatalf("age staging: %v", err)
	}
	ids, err := st.PurgeStaleStagingOutbox(10 * time.Minute)
	if err != nil {
		t.Fatalf("PurgeStaleStagingOutbox: %v", err)
	}
	if len(ids) != 1 || ids[0] != staleID {
		t.Fatalf("运行期清理 ID 异常: %v want [%d]", ids, staleID)
	}
	if _, err := st.GetOutboxItemSummary(keepID); err != nil {
		t.Fatalf("新鲜 staging 不应被清理: %v", err)
	}
	if _, err := st.GetOutboxItemSummary(staleID); err == nil {
		t.Fatalf("超时 staging 应被清理")
	}
}

func TestBackupAccountSnapshotRestore(t *testing.T) {
	st := newIsolatedTestStore(t)
	acc := createP2TestAccount(t, st)
	if _, err := st.CreateAccountIdentity(acc.ID, AccountIdentityInput{
		Email:       "alias@example.com",
		DisplayName: "Alias",
		IsDefault:   true,
	}); err != nil {
		t.Fatalf("AddIdentity: %v", err)
	}
	acctSnap, err := st.snapshotAccountRow(acc.ID)
	if err != nil {
		t.Fatalf("snapshotAccountRow: %v", err)
	}
	identSnap, err := st.snapshotAccountIdentities(acc.ID)
	if err != nil {
		t.Fatalf("snapshotAccountIdentities: %v", err)
	}
	// 模拟覆盖导入进行到一半的中间态：账号字段与身份表均被改写
	if _, err := st.writeDB.Exec(`UPDATE accounts SET display_name = '半更新', imap_host = 'broken.example.com' WHERE id = ?`, acc.ID); err != nil {
		t.Fatalf("mutate account: %v", err)
	}
	if _, err := st.writeDB.Exec(`DELETE FROM account_identities WHERE account_id = ?`, acc.ID); err != nil {
		t.Fatalf("wipe identities: %v", err)
	}
	if err := st.restoreAccountBackupState(acc.ID, acctSnap, identSnap); err != nil {
		t.Fatalf("restoreAccountBackupState: %v", err)
	}
	restored, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatalf("GetAccount: %v", err)
	}
	if restored.DisplayName != "P2 User" || restored.IMAPHost != "imap.example.com" {
		t.Fatalf("账号旧状态未恢复: %+v", restored)
	}
	if len(restored.Identities) != 1 || restored.Identities[0].Email != "alias@example.com" {
		t.Fatalf("发件身份旧状态未恢复: %+v", restored.Identities)
	}
}
