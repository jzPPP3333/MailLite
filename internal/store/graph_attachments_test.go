package store

import (
	"path/filepath"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
)

func TestSaveMessagesBatchGraphExistingBackfillsAttachments(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := Open(filepath.Join(dir, "graph_att_backfill.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	disabled := false
	acc, err := st.CreateAccount(AccountInput{
		Email:     "graph.resync@example.com",
		Provider:  "custom",
		IMAPHost:  "imap.example.com",
		IMAPPort:  993,
		Password:  "secret-pass",
		ProxyMode: "direct",
		Enabled:   &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}

	base := MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "INBOX",
		MessageID:      "<graph-resync-att@example.com>",
		Subject:        "Graph resync attachment backfill",
		FromAddress:    "sender@example.com",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now().UTC(),
		Direction:      "inbound",
		Transport:      "graph",
		RemoteID:       "remote-msg-resync-1",
		HasAttachments: true,
	}
	ids, inserted, err := st.SaveMessagesBatch([]MessageInsert{base})
	if err != nil {
		t.Fatalf("首次写入 Graph 邮件失败: %v", err)
	}
	if len(ids) != 1 || len(inserted) != 1 {
		t.Fatalf("首次写入应新建 1 封邮件: ids=%v inserted=%v", ids, inserted)
	}
	msgID := ids[0]
	first, err := st.GetMessage(msgID)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Attachments) != 0 {
		t.Fatalf("首次模拟历史缺失场景不应有附件: %+v", first.Attachments)
	}

	// 再次同步同一 remote_id：不应新增邮件，但应补回附件元数据
	withAtt := base
	withAtt.Attachments = []Attachment{{
		PartID:      "remote-att-1",
		Encoding:    "base64",
		Filename:    "graph-e2e.txt",
		ContentType: "text/plain",
		ContentID:   "<cid-graph-1>",
		IsInline:    true,
		Size:        334,
		LocalPath:   "/tmp/graph-inline-cache.txt",
		Transport:   "graph",
		RemoteAttID: "remote-att-1",
	}}
	ids2, inserted2, err := st.SaveMessagesBatch([]MessageInsert{withAtt})
	if err != nil {
		t.Fatalf("再次同步已有 Graph 邮件失败: %v", err)
	}
	if len(ids2) != 0 || len(inserted2) != 0 {
		t.Fatalf("同 remote_id 不应重复插入: ids=%v inserted=%v", ids2, inserted2)
	}
	after, err := st.GetMessage(msgID)
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Attachments) != 1 {
		t.Fatalf("再次同步应补回 1 个附件，实际 %+v", after.Attachments)
	}
	att := after.Attachments[0]
	if att.Filename != "graph-e2e.txt" || att.Size != 334 || att.ContentID != "cid-graph-1" || !att.IsInline ||
		att.RemoteAttID != "remote-att-1" || att.LocalPath != "/tmp/graph-inline-cache.txt" {
		t.Fatalf("补回的 Graph 附件元数据异常: %+v", att)
	}

	// 第三次同步同一附件但不再携带本地缓存路径：应刷新元数据且不重复插入，同时保留已有本地缓存路径
	withAtt.Attachments[0].ContentID = "cid-graph-2"
	withAtt.Attachments[0].LocalPath = ""
	withAtt.Attachments[0].Size = 335
	_, _, err = st.SaveMessagesBatch([]MessageInsert{withAtt})
	if err != nil {
		t.Fatalf("第三次同步已有 Graph 邮件失败: %v", err)
	}
	final, err := st.GetMessage(msgID)
	if err != nil {
		t.Fatal(err)
	}
	if len(final.Attachments) != 1 {
		t.Fatalf("重复同步不应产生重复附件: %+v", final.Attachments)
	}
	if final.Attachments[0].ContentID != "cid-graph-2" || final.Attachments[0].Size != 335 ||
		final.Attachments[0].LocalPath != "/tmp/graph-inline-cache.txt" {
		t.Fatalf("重复同步应刷新附件元数据并保留本地缓存路径: %+v", final.Attachments[0])
	}
}

func TestRequestAccountFullSyncClearsGraphCursorTokens(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := Open(filepath.Join(dir, "graph_full_sync_cursor.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	disabled := false
	acc, err := st.CreateAccount(AccountInput{
		Email:     "graph.fullsync@example.com",
		Provider:  "custom",
		IMAPHost:  "imap.example.com",
		IMAPPort:  993,
		Password:  "secret-pass",
		ProxyMode: "direct",
		Enabled:   &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateFolderCursor(acc.ID, "INBOX", 777, 88); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveGraphFolderCursor(acc.ID, "INBOX", "delta-token-old", "https://graph.next/old", true); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RequestAccountFullSync(acc.ID); err != nil {
		t.Fatalf("RequestAccountFullSync 失败: %v", err)
	}
	cur, ok := st.GetFolderCursorState(acc.ID, "INBOX")
	if !ok {
		t.Fatalf("全量同步后游标记录不应丢失")
	}
	if cur.DeltaToken != "" || cur.NextLink != "" || cur.FullSyncDone {
		t.Fatalf("全量同步必须清空 Graph deltaToken/nextLink 并重置完成标记: %+v", cur)
	}
	if cur.UIDValidity != 777 || cur.LastSyncedUID != 88 {
		t.Fatalf("全量同步不应破坏 IMAP UID 游标: %+v", cur)
	}
}
