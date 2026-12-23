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

func TestGraphCursorStaleSaveRejectedAfterFullSyncAndReset(t *testing.T) {
	st := newIsolatedTestStore(t)
	disabled := false
	acc, err := st.CreateAccount(AccountInput{
		Email:     "cursor.epoch@example.com",
		Provider:  "outlook",
		IMAPHost:  "outlook.office365.com",
		IMAPPort:  993,
		AuthType:  AuthTypePassword,
		Password:  "secret-pass",
		ProxyMode: "direct",
		Enabled:   &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount failed: %v", err)
	}
	cur0, ok := st.GetFolderCursorState(acc.ID, "INBOX")
	if ok {
		t.Fatalf("初始不应存在游标: %+v", cur0)
	}
	epoch0 := cur0.SyncEpoch
	saved, err := st.SaveGraphFolderCursorIfEpoch(acc.ID, "INBOX", "old-token", "", true, epoch0)
	if err != nil || !saved {
		t.Fatalf("首轮代次写游标应成功: saved=%v err=%v", saved, err)
	}

	// 全量同步清空游标并递增代次：旧代次的滞后写回必须被拒绝，且不能覆盖刚清空的游标
	if _, err := st.RequestAccountFullSync(acc.ID); err != nil {
		t.Fatalf("RequestAccountFullSync failed: %v", err)
	}
	cur, ok := st.GetFolderCursorState(acc.ID, "INBOX")
	if !ok || cur.DeltaToken != "" || cur.NextLink != "" || cur.FullSyncDone || cur.SyncEpoch <= epoch0 {
		t.Fatalf("全量同步后游标未清空或代次未递增: cur=%+v ok=%v epoch0=%d", cur, ok, epoch0)
	}
	saved, err = st.SaveGraphFolderCursorIfEpoch(acc.ID, "INBOX", "stale-token", "", true, epoch0)
	if err != nil {
		t.Fatalf("滞后写回返回错误: %v", err)
	}
	if saved {
		t.Fatalf("滞后代次写回应被拒绝")
	}
	afterStale, _ := st.GetFolderCursorState(acc.ID, "INBOX")
	if afterStale.DeltaToken != "" || afterStale.NextLink != "" || afterStale.FullSyncDone {
		t.Fatalf("滞后写回污染了已清空游标: %+v", afterStale)
	}
	saved, err = st.SaveGraphFolderCursorIfEpoch(acc.ID, "INBOX", "fresh-token", "", true, cur.SyncEpoch)
	if err != nil || !saved {
		t.Fatalf("新代次写游标应成功: saved=%v err=%v", saved, err)
	}

	// 410 重置同样递增代次并拒绝旧会话写回
	epochBeforeReset := cur.SyncEpoch
	if err := st.ResetGraphFolderCursor(acc.ID, "INBOX"); err != nil {
		t.Fatalf("ResetGraphFolderCursor failed: %v", err)
	}
	resetCur, _ := st.GetFolderCursorState(acc.ID, "INBOX")
	if resetCur.DeltaToken != "" || resetCur.NextLink != "" || resetCur.FullSyncDone || resetCur.SyncEpoch <= epochBeforeReset {
		t.Fatalf("重置后游标/代次异常: %+v", resetCur)
	}
	saved, err = st.SaveGraphFolderCursorIfEpoch(acc.ID, "INBOX", "stale-after-reset", "", true, epochBeforeReset)
	if err != nil || saved {
		t.Fatalf("重置前代次的滞后写回应被拒绝: saved=%v err=%v", saved, err)
	}
	saved, err = st.SaveGraphFolderCursorIfEpoch(acc.ID, "INBOX", "reset-fresh", "", true, resetCur.SyncEpoch)
	if err != nil || !saved {
		t.Fatalf("重置后新代次写游标应成功: saved=%v err=%v", saved, err)
	}
}

func TestUpgradeIMAPAttachmentsToGraphReconcilesWithoutDuplicatesOrOrphans(t *testing.T) {
	st := newIsolatedTestStore(t)
	disabled := false
	acc, err := st.CreateAccount(AccountInput{
		Email:     "attach.upgrade@example.com",
		Provider:  "custom",
		IMAPHost:  "imap.example.com",
		IMAPPort:  993,
		Password:  "secret-pass",
		ProxyMode: "direct",
		Enabled:   &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount failed: %v", err)
	}

	legacyID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "INBOX",
		UID:            88,
		MessageID:      "<attach-upgrade@example.com>",
		Subject:        "IMAP attachment upgrade",
		FromAddress:    "sender@example.com",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now().Add(-time.Hour),
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "2", Encoding: "base64", Filename: "invoice.pdf", ContentType: "application/pdf", Size: 2048, LocalPath: "/tmp/cached-invoice.pdf"},
			{PartID: "3", Encoding: "base64", Filename: "Logo.PNG", ContentType: "image/png", ContentID: "<cid-logo>", IsInline: true, Size: 100},
			{PartID: "4", Encoding: "base64", Filename: "orphan.txt", ContentType: "text/plain", Size: 12},
		},
	})
	if err != nil || !inserted {
		t.Fatalf("保存历史 IMAP 邮件失败: id=%d inserted=%v err=%v", legacyID, inserted, err)
	}

	// Graph 回拉同一 Message-ID：文件名大小不同的内联图靠 Content-ID 匹配，额外附件补入，孤儿附件清理
	upgradedID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "Inbox",
		UID:            0,
		Transport:      "graph",
		RemoteID:       "AAMk-attach-upgrade-0001",
		MessageID:      "<ATTACH-UPGRADE@example.com>",
		Subject:        "IMAP attachment upgrade",
		FromAddress:    "sender@example.com",
		ToAddress:      acc.Email,
		DeliveredTo:    "alias@example.com",
		ReceivedAt:     time.Now().Add(-time.Hour),
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "remote-att-1", Filename: "invoice.pdf", ContentType: "application/pdf", Size: 2048, RemoteAttID: "remote-att-1"},
			{PartID: "remote-att-2", Filename: "image001.png", ContentType: "image/png", ContentID: "<cid-logo>", IsInline: true, Size: 120, RemoteAttID: "remote-att-2"},
			{PartID: "remote-att-3", Filename: "extra.pdf", ContentType: "application/pdf", Size: 999, RemoteAttID: "remote-att-3"},
		},
	})
	if err != nil || inserted || upgradedID != legacyID {
		t.Fatalf("Graph 原地升级异常: id=%d want=%d inserted=%v err=%v", upgradedID, legacyID, inserted, err)
	}
	detail, err := st.GetMessage(legacyID)
	if err != nil {
		t.Fatalf("GetMessage failed: %v", err)
	}
	if detail.Transport != "graph" || detail.RemoteID != "AAMk-attach-upgrade-0001" || !detail.HasAttachments {
		t.Fatalf("原地升级字段异常: %+v", detail.MessageSummary)
	}
	if len(detail.Attachments) != 3 {
		t.Fatalf("附件对账后应为 3 个（无重复/无孤儿），实际 %d: %+v", len(detail.Attachments), detail.Attachments)
	}
	byRemote := map[string]Attachment{}
	for _, a := range detail.Attachments {
		byRemote[a.RemoteAttID] = a
	}
	if inv, ok := byRemote["remote-att-1"]; !ok || inv.Filename != "invoice.pdf" || inv.LocalPath != "/tmp/cached-invoice.pdf" {
		t.Fatalf("已匹配的 invoice 附件未保留本地缓存或远端关联: %+v", inv)
	}
	if cidAtt, ok := byRemote["remote-att-2"]; !ok || cidAtt.Filename != "image001.png" || cidAtt.ContentID != "cid-logo" || !cidAtt.IsInline {
		t.Fatalf("内联附件未通过 Content-ID 匹配并刷新元数据: %+v", cidAtt)
	}
	if _, ok := byRemote["remote-att-3"]; !ok {
		t.Fatalf("远端新增附件未补入: %+v", detail.Attachments)
	}
	for _, a := range detail.Attachments {
		if a.Filename == "orphan.txt" {
			t.Fatalf("远端已不存在的孤儿附件仍残留: %+v", detail.Attachments)
		}
		if a.RemoteAttID == "" {
			t.Fatalf("存在未绑定远端 ID 的附件: %+v", a)
		}
	}

	// 同一 Graph 邮件再次同步仍保持幂等，不产生重复附件
	if _, inserted, err := st.SaveMessage(MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "Inbox",
		UID:            0,
		Transport:      "graph",
		RemoteID:       "AAMk-attach-upgrade-0001",
		MessageID:      "<ATTACH-UPGRADE@example.com>",
		Subject:        "IMAP attachment upgrade",
		FromAddress:    "sender@example.com",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now().Add(-time.Hour),
		HasAttachments: true,
		Attachments: []Attachment{
			{PartID: "remote-att-1", Filename: "invoice.pdf", ContentType: "application/pdf", Size: 2048, RemoteAttID: "remote-att-1"},
			{PartID: "remote-att-2", Filename: "image001.png", ContentType: "image/png", ContentID: "<cid-logo>", IsInline: true, Size: 120, RemoteAttID: "remote-att-2"},
			{PartID: "remote-att-3", Filename: "extra.pdf", ContentType: "application/pdf", Size: 999, RemoteAttID: "remote-att-3"},
		},
	}); err != nil || inserted {
		t.Fatalf("Graph 二次同步应幂等: inserted=%v err=%v", inserted, err)
	}
	again, _ := st.GetMessage(legacyID)
	if len(again.Attachments) != 3 {
		t.Fatalf("Graph 二次同步后附件数量漂移: %d", len(again.Attachments))
	}
	// Graph 明确声明无附件时，存量 IMAP 附件不能作为孤儿留下
	noAttLegacyID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "INBOX",
		UID:            89,
		MessageID:      "<no-att-after-upgrade@example.com>",
		Subject:        "No attachment after upgrade",
		FromAddress:    "sender@example.com",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now().Add(-time.Hour),
		HasAttachments: true,
		Attachments:    []Attachment{{PartID: "2", Filename: "old.pdf", ContentType: "application/pdf", Size: 32}},
	})
	if err != nil || !inserted {
		t.Fatalf("保存无附件升级样本失败: %v", err)
	}
	if _, inserted, err := st.SaveMessage(MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "Inbox",
		UID:            0,
		Transport:      "graph",
		RemoteID:       "AAMk-attach-upgrade-0002",
		MessageID:      "<no-att-after-upgrade@example.com>",
		Subject:        "No attachment after upgrade",
		FromAddress:    "sender@example.com",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now().Add(-time.Hour),
		HasAttachments: false,
	}); err != nil || inserted {
		t.Fatalf("无附件 Graph 升级异常: inserted=%v err=%v", inserted, err)
	}
	noAttDetail, _ := st.GetMessage(noAttLegacyID)
	if len(noAttDetail.Attachments) != 0 || noAttDetail.HasAttachments {
		t.Fatalf("Graph 声明无附件后仍残留孤儿附件: hasAtt=%v atts=%+v", noAttDetail.HasAttachments, noAttDetail.Attachments)
	}

	// 本地 SMTP 已发送记录升级为 Graph 时，已有附件也必须补齐远端 ID，不能因已有附件而跳过
	outSummary, err := st.SaveOutboundMessage(MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "Sent",
		MessageID:      "<sent-upgrade-att@example.com>",
		Subject:        "Sent with attachment",
		FromAddress:    acc.Email,
		ToAddress:      "peer@example.com",
		ReceivedAt:     time.Now().Add(-time.Hour),
		TextBody:       "hello",
		HasAttachments: true,
		Attachments:    []Attachment{{PartID: "1", Filename: "report.pdf", ContentType: "application/pdf", Size: 500, LocalPath: "/tmp/report.pdf"}},
	})
	if err != nil {
		t.Fatalf("SaveOutboundMessage failed: %v", err)
	}
	sentUpgradedID, inserted, err := st.SaveMessage(MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "Sent",
		UID:            0,
		Transport:      "graph",
		RemoteID:       "AAMk-sent-upgrade-0001",
		MessageID:      "<sent-upgrade-att@example.com>",
		Subject:        "Sent with attachment",
		FromAddress:    acc.Email,
		ToAddress:      "peer@example.com",
		ReceivedAt:     time.Now().Add(-time.Hour),
		Direction:      "outbound",
		HasAttachments: true,
		Attachments:    []Attachment{{PartID: "remote-att-sent", Filename: "report.pdf", ContentType: "application/pdf", Size: 500, RemoteAttID: "remote-att-sent"}},
	})
	if err != nil || inserted || sentUpgradedID != outSummary.ID {
		t.Fatalf("已发送记录升级异常: id=%d want=%d inserted=%v err=%v", sentUpgradedID, outSummary.ID, inserted, err)
	}
	sentDetail, _ := st.GetMessage(outSummary.ID)
	if len(sentDetail.Attachments) != 1 || sentDetail.Attachments[0].RemoteAttID != "remote-att-sent" ||
		sentDetail.Attachments[0].LocalPath != "/tmp/report.pdf" || sentDetail.Transport != "graph" {
		t.Fatalf("已发送记录升级后附件未补绑远端 ID 或丢失本地缓存: %+v", sentDetail)
	}
}
