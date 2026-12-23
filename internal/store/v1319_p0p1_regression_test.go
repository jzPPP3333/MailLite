package store

import (
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
)

func TestSoftDeleteMessageByRemoteIDMailboxScopedAndCrossFolderRestore(t *testing.T) {
	st := newIsolatedTestStore(t)
	acc, err := st.CreateAccount(AccountInput{
		Email:    "graph.mover@example.com",
		Provider: "outlook",
		IMAPHost: "outlook.office365.com",
		IMAPPort: 993,
		Password: "secret-pass",
	})
	if err != nil {
		t.Fatal(err)
	}
	id, inserted, err := st.SaveMessage(MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "INBOX",
		MessageID:      "<move@example.com>",
		Subject:        "Move me",
		FromAddress:    "sender@example.com",
		ToAddress:      "graph.mover@example.com",
		ReceivedAt:     time.Now().UTC(),
		HasAttachments: true,
		RemoteID:       "immutable-remote-1",
		Transport:      "graph",
		Direction:      "inbound",
	})
	if err != nil || !inserted {
		t.Fatalf("seed message: id=%d inserted=%v err=%v", id, inserted, err)
	}

	// 旧文件夹之外的 @removed 不得软删已落入其他文件夹的同 remote_id 邮件
	if deleted, err := st.SoftDeleteMessageByRemoteID(acc.ID, "Junk", "immutable-remote-1"); err != nil || deleted {
		t.Fatalf("Junk 文件夹软删不应命中 INBOX 邮件: deleted=%v err=%v", deleted, err)
	}
	if deleted, err := st.SoftDeleteMessageByRemoteID(acc.ID, "INBOX", "immutable-remote-1"); err != nil || !deleted {
		t.Fatalf("INBOX 文件夹软删应命中邮件: deleted=%v err=%v", deleted, err)
	}

	// Graph 跨文件夹移动：remote_id 不变，新文件夹的 delta 到来后应恢复软删状态并同步归属文件夹与附件标记
	restoredID, insertedAgain, err := st.SaveMessage(MessageInsert{
		AccountID:           acc.ID,
		Mailbox:             "Junk",
		MessageID:           "<move@example.com>",
		Subject:             "Move me",
		FromAddress:         "sender@example.com",
		ToAddress:           "graph.mover@example.com",
		ReceivedAt:          time.Now().UTC(),
		IsRead:              true,
		IsStarred:           true,
		HasAttachments:      true,
		HasAttachmentsKnown: true,
		RemoteID:            "immutable-remote-1",
		Transport:           "graph",
		Direction:           "inbound",
	})
	if err != nil {
		t.Fatalf("restore moved message: %v", err)
	}
	if insertedAgain || restoredID != id {
		t.Fatalf("跨文件夹移动应复用原记录: id=%d/%d insertedAgain=%v", restoredID, id, insertedAgain)
	}
	var isDeleted, isRead, isStarred, hasAtt int
	var mailbox string
	if err := st.readDB.QueryRow(`SELECT is_deleted, mailbox, is_read, is_starred, has_attachments FROM messages WHERE id = ?`, id).
		Scan(&isDeleted, &mailbox, &isRead, &isStarred, &hasAtt); err != nil {
		t.Fatal(err)
	}
	if isDeleted != 0 || mailbox != "Junk" || isRead != 1 || isStarred != 1 || hasAtt != 1 {
		t.Fatalf("跨文件夹移动恢复状态异常: deleted=%d mailbox=%q read=%d starred=%d hasAtt=%d", isDeleted, mailbox, isRead, isStarred, hasAtt)
	}

	// 局部 delta 未携带 hasAttachments 字段时不得把已有附件标记误清为 0
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:           acc.ID,
		Mailbox:             "Junk",
		MessageID:           "<move@example.com>",
		FromAddress:         "sender@example.com",
		ToAddress:           "graph.mover@example.com",
		ReceivedAt:          time.Now().UTC(),
		HasAttachments:      false,
		HasAttachmentsKnown: false,
		RemoteID:            "immutable-remote-1",
		Transport:           "graph",
		Direction:           "inbound",
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.readDB.QueryRow(`SELECT has_attachments FROM messages WHERE id = ?`, id).Scan(&hasAtt); err != nil {
		t.Fatal(err)
	}
	if hasAtt != 1 {
		t.Fatalf("局部 delta 缺 hasAttachments 字段不应覆盖既有标记: hasAtt=%d", hasAtt)
	}
}

func TestSearchTokenizerHashAndRegexAndEmptyOperatorIsolation(t *testing.T) {
	parsedRegex, err := ParseSearchQuery(`re:\d{6}`)
	if err != nil {
		t.Fatalf("正则搜索解析失败: %v", err)
	}
	if len(parsedRegex.Regexps) != 1 || parsedRegex.Regexps[0] != `\d{6}` {
		t.Fatalf("正则反斜杠被吞: %+v", parsedRegex)
	}
	parsedHash, err := ParseSearchQuery(`#1234`)
	if err != nil {
		t.Fatal(err)
	}
	if len(parsedHash.Terms) != 1 || parsedHash.Terms[0] != "#1234" {
		t.Fatalf("# 编号被当注释吞掉: %+v", parsedHash)
	}
	parsedPhrase, err := ParseSearchQuery(`"hello world" from:boss@example.com`)
	if err != nil {
		t.Fatal(err)
	}
	if len(parsedPhrase.Terms) != 1 || parsedPhrase.Terms[0] != "hello world" || len(parsedPhrase.From) != 1 {
		t.Fatalf("引号短语解析异常: %+v", parsedPhrase)
	}
	parsedUnclosed, err := ParseSearchQuery(`"half quote`)
	if err != nil {
		t.Fatalf("未闭合引号应优雅降级: %v", err)
	}
	if len(parsedUnclosed.Terms) != 2 || parsedUnclosed.Terms[0] != `"half` {
		t.Fatalf("未闭合引号回退异常: %+v", parsedUnclosed)
	}

	st := newIsolatedTestStore(t)
	acc, err := st.CreateAccount(AccountInput{Email: "search@example.com", Provider: "gmail", IMAPHost: "imap.gmail.com", IMAPPort: 993, Password: "secret"})
	if err != nil {
		t.Fatal(err)
	}
	inboxID, _, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, Mailbox: "INBOX", UID: 1, MessageID: "<inbox@example.com>",
		Subject: "Inbox normal", FromAddress: "friend@example.com", ToAddress: "search@example.com",
		ReceivedAt: time.Now().UTC(), TextBody: "normal body", Direction: "inbound",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, Mailbox: "Junk", UID: 2, MessageID: "<junk@example.com>",
		Subject: "Junk spam", FromAddress: "spam@example.com", ToAddress: "search@example.com",
		ReceivedAt: time.Now().UTC(), TextBody: "spam body", Direction: "inbound",
	}); err != nil {
		t.Fatal(err)
	}
	// 仅输入空算子（from:）分词后无有效条件，不得因此跳过收件箱隔离而泄出垃圾箱邮件
	items, _, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "from:", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].ID != inboxID {
		t.Fatalf("空算子搜索泄露垃圾邮件或结果异常: %+v", items)
	}
	// 合法 #编号 与正则搜索应能正常命中
	for _, kw := range []string{"#1234", `re:\d{6}`} {
		if _, _, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: kw}); err != nil {
			t.Fatalf("搜索 %q 不应报错: %v", kw, err)
		}
	}
	hashSubject, _, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, Mailbox: "INBOX", UID: 3, MessageID: "<hash@example.com>",
		Subject: "Ticket #1234", FromAddress: "support@example.com", ToAddress: "search@example.com",
		ReceivedAt: time.Now().UTC(), TextBody: "your ticket #1234", Direction: "inbound",
	})
	if err != nil {
		t.Fatal(err)
	}
	hashItems, _, err := st.ListMessages(MessageQuery{AccountID: acc.ID, Search: "#1234"})
	if err != nil {
		t.Fatal(err)
	}
	foundHash := false
	for _, it := range hashItems {
		if it.ID == hashSubject {
			foundHash = true
		}
	}
	if !foundHash {
		t.Fatalf("#1234 搜索未命中目标邮件: %+v", hashItems)
	}
}

func TestShareFeedScansPastOtherAliasesAndOTPOnlyFilters(t *testing.T) {
	st := newIsolatedTestStore(t)
	catchallDomain := "example.com"
	acc, err := st.CreateAccount(AccountInput{
		Email:          "shared@example.com",
		Provider:       "custom",
		IMAPHost:       "imap.example.com",
		IMAPPort:       993,
		Password:       "secret",
		CatchallDomain: &catchallDomain,
	})
	if err != nil {
		t.Fatal(err)
	}
	share, _, err := st.CreateAccountShare(acc.ID, "target alias", []string{"target@example.com"}, false, 3600)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	// 先写入超过一页上限的其他别名邮件，复现 SQL 先 LIMIT 导致目标别名饿死
	for i := 0; i < 60; i++ {
		if _, _, err := st.SaveMessage(MessageInsert{
			AccountID: acc.ID, Mailbox: "INBOX", UID: uint32(1000 + i), MessageID: "<other-" + string(rune('a'+i%26)) + "-" + time.Now().Format("150405.000000") + "@example.com>",
			Subject: "Other alias private mail", FromAddress: "bank@example.com", ToAddress: "other@example.com",
			DeliveredTo: "other@example.com", ReceivedAt: now,
			TextBody: "other alias body", Direction: "inbound",
		}); err != nil {
			t.Fatal(err)
		}
	}
	targetID, _, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, Mailbox: "INBOX", UID: 9999, MessageID: "<target@example.com>",
		Subject: "Target alias mail", FromAddress: "bank@example.com", ToAddress: "target@example.com",
		DeliveredTo: "target@example.com", ReceivedAt: now, TextBody: "target body", Direction: "inbound",
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := st.ListMessagesForShare(share, 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].ID != targetID {
		t.Fatalf("目标别名邮件不应被其他别名 LIMIT 饿死: got=%+v", got)
	}

	// OTPOnly 分享：普通邮件连发件人与主题都不能暴露
	otpShare, _, err := st.CreateAccountShare(acc.ID, "otp only", []string{"target@example.com"}, true, 3600)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, Mailbox: "INBOX", UID: 10001, MessageID: "<plain@example.com>",
		Subject: "Secret private subject", FromAddress: "private@example.com", ToAddress: "target@example.com",
		DeliveredTo: "target@example.com", ReceivedAt: time.Now().UTC(), TextBody: "plain body", Direction: "inbound",
	}); err != nil {
		t.Fatal(err)
	}
	otpID, _, err := st.SaveMessage(MessageInsert{
		AccountID: acc.ID, Mailbox: "INBOX", UID: 10002, MessageID: "<otp@example.com>",
		Subject: "Your code", FromAddress: "noreply@example.com", ToAddress: "target@example.com",
		DeliveredTo: "target@example.com", ReceivedAt: time.Now().UTC(), TextBody: "code 123456",
		OTPCode: "123456", Direction: "inbound",
	})
	if err != nil {
		t.Fatal(err)
	}
	otpGot, err := st.ListMessagesForShare(otpShare, 0, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(otpGot) != 1 || otpGot[0].ID != otpID {
		t.Fatalf("OTPOnly 分享泄露了普通邮件: %+v", otpGot)
	}
	for _, item := range otpGot {
		if strings.Contains(item.Subject, "Secret private subject") || strings.Contains(item.FromAddress, "private@example.com") {
			t.Fatalf("OTPOnly 不得暴露普通邮件头: %+v", item)
		}
	}
}

func TestBackupOverwriteClearsStaleSMTPPasswordAndExportFailsOnDecryptError(t *testing.T) {
	src := newIsolatedTestStore(t)
	if _, err := src.CreateAccount(AccountInput{
		Email:     "sync@example.com",
		Provider:  "custom",
		IMAPHost:  "imap.example.com",
		IMAPPort:  993,
		SMTPHost:  "smtp.example.com",
		SMTPPort:  587,
		AuthType:  AuthTypePassword,
		Password:  "main-secret",
		ProxyMode: "direct",
	}); err != nil {
		t.Fatal(err)
	}
	pass := "Backup#SMTP#Key"
	envelope, _, err := src.exportEncryptedBackupWithIter(pass, "v1.3.19", nil, crypto.MinBackupKDFIter)
	if err != nil {
		t.Fatal(err)
	}

	dst := newIsolatedTestStore(t)
	local, err := dst.CreateAccount(AccountInput{
		Email:        "sync@example.com",
		Provider:     "custom",
		IMAPHost:     "imap.example.com",
		IMAPPort:     993,
		SMTPHost:     "smtp.example.com",
		SMTPPort:     587,
		AuthType:     AuthTypePassword,
		Password:     "old-main",
		SMTPPassword: "old-dedicated-smtp-secret",
		ProxyMode:    "direct",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !local.HasSMTPPassword {
		t.Fatal("前置条件失败：本机账号应存在独立 SMTP 密码")
	}
	if _, err := dst.ImportEncryptedBackup(envelope, pass, BackupImportOptions{ConflictMode: BackupConflictOverwrite}); err != nil {
		t.Fatalf("overwrite import: %v", err)
	}
	after, err := dst.GetAccount(local.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after.HasSMTPPassword || strings.TrimSpace(after.EncryptedSMTPPassword) != "" {
		t.Fatalf("覆盖导入应清空备份中不存在的残留独立 SMTP 密码: %+v", after)
	}

	// 导出时独立 SMTP 密码密文损坏必须显式报错，而不是静默导出缺凭据的备份
	if _, err := dst.writeDB.Exec(`UPDATE accounts SET encrypted_smtp_password = 'corrupted-ciphertext' WHERE id = ?`, local.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := dst.exportEncryptedBackupWithIter(pass, "v1.3.19", nil, crypto.MinBackupKDFIter); err == nil {
		t.Fatal("独立 SMTP 密码解密失败时导出必须返回错误")
	}
}
