//go:build !lite

package mail

import (
	"context"
	"encoding/base64"
	"io"
	"net"
	"net/textproto"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestSanitizeAttachmentContentTypeAndMIMEHeaderInjectionGuard(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{"", "application/octet-stream"},
		{"application/pdf", "application/pdf"},
		{"IMAGE/PNG; charset=utf-8", "image/png"},
		{"text/plain\r\nBcc: evil@attacker.com", "application/octet-stream"},
		{"application/pdf\nX-Injected: yes", "application/octet-stream"},
		{"application/pdf;\r\nX-Injected: yes", "application/octet-stream"},
		{"image/jpeg\r\n", "image/jpeg"},
		{"not-a-valid-mime-type", "application/octet-stream"},
	}
	for _, tc := range cases {
		if got := sanitizeAttachmentContentType(tc.raw); got != tc.want {
			t.Fatalf("sanitizeAttachmentContentType(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}

	rawMIME, err := buildOutgoingMIME(
		"Sender\r\nX-Fake: 1",
		"sender@example.com",
		"receiver@example.com",
		"cc1@example.com\r\nX-Cc-Inject: 1",
		"测试主题\r\nBcc: leak@attacker.com",
		"Hello body",
		"<msg-1@example.com>",
		"",
		"",
		time.Now(),
		[]smtpAttachment{
			{
				filename:    "report.pdf\r\nX-Evil: 1",
				contentType: "application/pdf\r\nBcc: evil@attacker.com\r\nX-Injected: yes",
				raw:         []byte("%PDF-1.4 payload"),
			},
		},
	)
	if err != nil {
		t.Fatalf("buildOutgoingMIME 失败: %v", err)
	}

	mimeStr := string(rawMIME)
	lower := strings.ToLower(mimeStr)
	if strings.Contains(lower, "\nbcc:") || strings.Contains(lower, "\nx-injected:") ||
		strings.Contains(lower, "\nx-evil:") || strings.Contains(lower, "\nx-fake:") ||
		strings.Contains(lower, "\nx-cc-inject:") {
		t.Fatalf("构建的 MIME 存在 Header 注入残留:\n%s", mimeStr)
	}
	if !strings.Contains(mimeStr, "Content-Type: application/octet-stream;") {
		t.Fatalf("含换行注入的附件 ContentType 应安全兜底为 application/octet-stream:\n%s", mimeStr)
	}
}

func TestSendMailNoOrphanAttachmentOnSMTPFailure(t *testing.T) {
	dir := t.TempDir()
	attDir := filepath.Join(dir, "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "smtp_test.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	// 申请一个立即关闭的本地端口，确保直连 SMTP 快速失败而不产生外网依赖
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("监听临时端口失败: %v", err)
	}
	_ = ln.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:     "sender@127.0.0.1",
		Provider:  "custom",
		IMAPHost:  "127.0.0.1",
		IMAPPort:  993,
		Password:  "secret-pass",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	mgr := NewManager(st, notify.NewHub(), attDir)
	defer mgr.Stop()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	// 1. 验证收件人含 CRLF 直接被拒绝
	if _, err := mgr.SendMail(ctx, SendMailInput{
		AccountID: acc.ID,
		To:        "victim@example.com\r\nRCPT TO:<evil@attacker.com>",
		TextBody:  "hi",
	}); err == nil {
		t.Fatalf("含换行的收件人地址应被拒绝")
	}

	// 2. 验证 SMTP 发送失败时不会在 attachmentsDir 下遗留任何孤儿附件文件
	_, sendErr := mgr.SendMail(ctx, SendMailInput{
		AccountID: acc.ID,
		To:        "receiver@example.com",
		Subject:   "带附件发送失败测试",
		TextBody:  "body",
		Attachments: []OutgoingAttachment{
			{
				Filename:    "invoice.pdf",
				ContentType: "application/pdf\r\nX-Injected: bad",
				DataBase64:  base64.StdEncoding.EncodeToString([]byte("dummy pdf bytes")),
			},
		},
	})
	if sendErr == nil {
		t.Fatalf("指向不可达本地地址的 SendMail 应当失败")
	}

	var leftoverFiles []string
	_ = filepath.Walk(attDir, func(path string, info os.FileInfo, walkErr error) error {
		if walkErr == nil && info != nil && !info.IsDir() {
			leftoverFiles = append(leftoverFiles, path)
		}
		return nil
	})
	if len(leftoverFiles) != 0 {
		t.Fatalf("SMTP 发送失败后遗留了孤儿附件文件: %v", leftoverFiles)
	}
}

func TestResolveAccountSMTPTargetOverrides(t *testing.T) {
	cases := []struct {
		name     string
		acc      store.Account
		wantHost string
		wantPort int
		wantTLS  bool
	}{
		{
			name:     "zero-config gmail inference",
			acc:      store.Account{Provider: "gmail", Email: "u@gmail.com", IMAPHost: "imap.gmail.com"},
			wantHost: "smtp.gmail.com",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "zero-config outlook inference",
			acc:      store.Account{Provider: "outlook", Email: "u@outlook.com", IMAPHost: "outlook.office365.com"},
			wantHost: "smtp-mail.outlook.com",
			wantPort: 587,
			wantTLS:  false,
		},
		{
			name:     "custom host with default port 465 implicit TLS",
			acc:      store.Account{Provider: "gmail", Email: "u@gmail.com", SMTPHost: " smtp.corp.local ", SMTPPort: 0},
			wantHost: "smtp.corp.local",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "custom host with port 587 STARTTLS",
			acc:      store.Account{Provider: "qq", Email: "u@qq.com", SMTPHost: "smtp.office365.com", SMTPPort: 587},
			wantHost: "smtp.office365.com",
			wantPort: 587,
			wantTLS:  false,
		},
		{
			name:     "empty custom host but custom port 587 overrides implicitTLS",
			acc:      store.Account{Provider: "gmail", Email: "u@gmail.com", SMTPHost: "", SMTPPort: 587},
			wantHost: "smtp.gmail.com",
			wantPort: 587,
			wantTLS:  false,
		},
		{
			name:     "empty custom host but custom port 465 forces implicitTLS",
			acc:      store.Account{Provider: "outlook", Email: "u@outlook.com", SMTPHost: "", SMTPPort: 465},
			wantHost: "smtp-mail.outlook.com",
			wantPort: 465,
			wantTLS:  true,
		},
	}

	for _, tc := range cases {
		accCopy := tc.acc
		h, p, tlsFlag := ResolveAccountSMTPTarget(&accCopy)
		if h != tc.wantHost || p != tc.wantPort || tlsFlag != tc.wantTLS {
			t.Fatalf("%s: got (%q, %d, %v), want (%q, %d, %v)",
				tc.name, h, p, tlsFlag, tc.wantHost, tc.wantPort, tc.wantTLS)
		}
	}
}

func TestSendMailCcBccNoHeaderLeakCustomSMTPAndForwardAttachmentReuse(t *testing.T) {
	dir := t.TempDir()
	attDir := filepath.Join(dir, "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "send_full.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// 启动本地回环轻量 Mock SMTP 服务，捕获真实 MAIL FROM、RCPT TO 信封与 DATA 原文
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动本地 Mock SMTP 监听失败: %v", err)
	}
	defer ln.Close()
	mockPort := ln.Addr().(*net.TCPAddr).Port

	type capturedSMTP struct {
		mailFrom string
		rcptTo   []string
		rawData  string
	}
	capturedCh := make(chan capturedSMTP, 1)

	go func() {
		conn, aErr := ln.Accept()
		if aErr != nil {
			return
		}
		defer conn.Close()
		tp := textproto.NewConn(conn)
		_ = tp.PrintfLine("220 127.0.0.1 ESMTP MockMailLite")

		var capData capturedSMTP
		for {
			line, rErr := tp.ReadLine()
			if rErr != nil {
				return
			}
			upper := strings.ToUpper(line)
			switch {
			case strings.HasPrefix(upper, "EHLO") || strings.HasPrefix(upper, "HELO"):
				_ = tp.PrintfLine("250-127.0.0.1 Hello")
				_ = tp.PrintfLine("250 AUTH PLAIN LOGIN")
			case strings.HasPrefix(upper, "AUTH "):
				_ = tp.PrintfLine("235 2.7.0 Authentication successful")
			case strings.HasPrefix(upper, "MAIL FROM:"):
				capData.mailFrom = strings.TrimSpace(line[len("MAIL FROM:"):])
				_ = tp.PrintfLine("250 2.1.0 OK")
			case strings.HasPrefix(upper, "RCPT TO:"):
				rcpt := strings.Trim(strings.TrimSpace(line[len("RCPT TO:"):]), "<>")
				capData.rcptTo = append(capData.rcptTo, rcpt)
				_ = tp.PrintfLine("250 2.1.5 OK")
			case upper == "DATA":
				_ = tp.PrintfLine("354 End data with <CR><LF>.<CR><LF>")
				dataBytes, dErr := io.ReadAll(tp.DotReader())
				if dErr != nil {
					return
				}
				capData.rawData = string(dataBytes)
				_ = tp.PrintfLine("250 2.0.0 Queued")
			case upper == "QUIT":
				_ = tp.PrintfLine("221 2.0.0 Bye")
				capturedCh <- capData
				return
			default:
				_ = tp.PrintfLine("250 OK")
			}
		}
	}()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:       "sender@company.test",
		DisplayName: "Sender Pro",
		Provider:    "gmail", // 故意设为 gmail，验证 SMTPHost/SMTPPort 优先覆盖默认 smtp.gmail.com:465
		IMAPHost:    "imap.gmail.com",
		IMAPPort:    993,
		SMTPHost:    "127.0.0.1",
		SMTPPort:    mockPort,
		Password:    "abcd efgh ijkl mnop",
		ProxyMode:   "direct",
		Enabled:     &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	// 准备待转发的原邮件：1 个非内联 PDF（应自动复用）、1 个同名附件（前端已传新版不应重复）、1 个内联图片（应跳过）
	origPDFPath := filepath.Join(attDir, "orig_contract.pdf")
	origNotesPath := filepath.Join(attDir, "orig_notes.txt")
	origLogoPath := filepath.Join(attDir, "orig_logo.png")
	_ = os.WriteFile(origPDFPath, []byte("%PDF-1.5 original contract content"), 0o600)
	_ = os.WriteFile(origNotesPath, []byte("old notes"), 0o600)
	_ = os.WriteFile(origLogoPath, []byte("inline logo bytes"), 0o600)

	origMsgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "INBOX",
		UID:            77,
		Subject:        "Q4 Partner Contract",
		FromAddress:    "legal@partner.test",
		ToAddress:      "sender@company.test",
		ReceivedAt:     time.Now().Add(-time.Hour),
		TextBody:       "Please see attached contract.",
		HasAttachments: true,
		Attachments: []store.Attachment{
			{
				PartID:      "2",
				Filename:    "contract.pdf",
				ContentType: "application/pdf",
				IsInline:    false,
				Size:        34,
				LocalPath:   origPDFPath,
			},
			{
				PartID:      "3",
				Filename:    "notes.txt",
				ContentType: "text/plain",
				IsInline:    false,
				Size:        9,
				LocalPath:   origNotesPath,
			},
			{
				PartID:      "4",
				Filename:    "logo.png",
				ContentType: "image/png",
				ContentID:   "cid-logo",
				IsInline:    true,
				Size:        17,
				LocalPath:   origLogoPath,
			},
		},
	})
	if err != nil {
		t.Fatalf("SaveMessage 原信失败: %v", err)
	}

	mgr := NewManager(st, notify.NewHub(), attDir)
	defer mgr.Stop()

	summary, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID:        acc.ID,
		To:               `"Alice" <alice@example.com>; bob@example.com;`,
		Cc:               `Carol <carol@example.com>, BOB@example.com`,
		Bcc:              `auditor1@secret.example; Auditor2@secret.example; carol@example.com`,
		Subject:          "", // 验证转发自动推导 "Fwd: Q4 Partner Contract"
		TextBody:         "FYI, forwarding with updated notes.",
		ForwardFromMsgID: origMsgID,
		Attachments: []OutgoingAttachment{
			{
				Filename:    "NOTES.txt", // 大小写不同同名覆盖，应跳过原信旧 notes.txt
				ContentType: "text/plain",
				DataBase64:  base64.StdEncoding.EncodeToString([]byte("updated fresh notes")),
			},
		},
	})
	if err != nil {
		t.Fatalf("SendMail 失败: %v", err)
	}

	var got capturedSMTP
	select {
	case got = <-capturedCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("等待本地 Mock SMTP 接收完成超时")
	}

	// 1. 验证 SMTP 信封 RCPT TO 等于 To + Cc + Bcc 按小写邮箱去重后的完整集合
	wantRcpts := []string{
		"alice@example.com",
		"bob@example.com",
		"carol@example.com",
		"auditor1@secret.example",
		"Auditor2@secret.example",
	}
	if !reflect.DeepEqual(got.rcptTo, wantRcpts) {
		t.Fatalf("SMTP RCPT TO 去重集合不符:\ngot =%v\nwant=%v", got.rcptTo, wantRcpts)
	}

	// 2. 验证严禁将任何 Bcc 头或 Bcc 密送地址写入 MIME 数据流！
	lowerRaw := strings.ToLower(got.rawData)
	if strings.Contains(lowerRaw, "\nbcc:") || strings.HasPrefix(lowerRaw, "bcc:") ||
		strings.Contains(lowerRaw, "auditor1@secret.example") ||
		strings.Contains(lowerRaw, "auditor2@secret.example") {
		t.Fatalf("严重隐私泄漏：MIME 数据流中出现了 Bcc 密送信息:\n%s", got.rawData)
	}

	// 3. 解析实际发出的 MIME 数据流，验证 To、Cc、主题与转发附件复用
	parsedOut, err := ParseRawMessage([]byte(got.rawData), t.TempDir(), acc.ID, 900, time.Now())
	if err != nil {
		t.Fatalf("解析发出的 MIME 邮件失败: %v", err)
	}
	if parsedOut.Subject != "Fwd: Q4 Partner Contract" {
		t.Fatalf("转发默认主题不符: got=%q", parsedOut.Subject)
	}
	if parsedOut.ToAddress != "alice@example.com, bob@example.com" {
		t.Fatalf("MIME To 头解析不符: got=%q", parsedOut.ToAddress)
	}
	if parsedOut.CcAddress != "carol@example.com, BOB@example.com" {
		t.Fatalf("MIME Cc 头解析不符: got=%q", parsedOut.CcAddress)
	}
	if len(parsedOut.Attachments) != 2 {
		t.Fatalf("转发附件数量不符（期望 NOTES.txt + 复用的 contract.pdf 共 2 个，跳过内联图与旧同名附件）: got=%d", len(parsedOut.Attachments))
	}
	gotAttNames := map[string]string{}
	for _, a := range parsedOut.Attachments {
		b, _ := os.ReadFile(a.LocalPath)
		gotAttNames[a.Filename] = string(b)
	}
	if gotAttNames["NOTES.txt"] != "updated fresh notes" {
		t.Fatalf("前端显式上传的同名附件内容不符: %q", gotAttNames["NOTES.txt"])
	}
	if gotAttNames["contract.pdf"] != "%PDF-1.5 original contract content" {
		t.Fatalf("转发自动复用的原信 PDF 内容不符: %q", gotAttNames["contract.pdf"])
	}

	// 4. 验证已发邮件落库回显 CcAddress 与信箱计数隔离
	if summary.Direction != "outbound" || summary.CcAddress != "carol@example.com, BOB@example.com" {
		t.Fatalf("落库摘要 CcAddress 不符: %+v", summary)
	}
	counts, err := st.GetOverviewCounts()
	if err != nil || counts.Sent != 1 || counts.Total != 1 {
		t.Fatalf("发送后 OverviewCounts 异常（期望 Total=1 仅算原信，Sent=1 独立统计）: %+v, err=%v", counts, err)
	}
}
