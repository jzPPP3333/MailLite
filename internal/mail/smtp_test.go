//go:build !lite

package mail

import (
	"bufio"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	netmail "net/mail"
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

func buildOutgoingMIMEForTest(
	fromName, fromEmail, toHeader, ccHeader, subject, textBody, msgID, inReplyTo, references string,
	sentAt time.Time,
	atts []smtpAttachment,
) ([]byte, error) {
	parseLoose := func(headers string) []*netmail.Address {
		if strings.TrimSpace(headers) == "" {
			return nil
		}
		var out []*netmail.Address
		for _, part := range strings.Split(headers, ",") {
			p := strings.TrimSpace(part)
			if p == "" {
				continue
			}
			if addr, err := netmail.ParseAddress(p); err == nil {
				out = append(out, addr)
				continue
			}
			out = append(out, &netmail.Address{Address: p})
		}
		return out
	}
	return renderOutgoingMIME(outgoingMIMEOptions{
		fromName:    fromName,
		fromEmail:   fromEmail,
		to:          parseLoose(toHeader),
		cc:          parseLoose(ccHeader),
		subject:     subject,
		textBody:    textBody,
		messageID:   msgID,
		inReplyTo:   inReplyTo,
		references:  references,
		date:        sentAt,
		attachments: atts,
	})
}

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

	rawMIME, err := buildOutgoingMIMEForTest(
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
		t.Fatalf("buildOutgoingMIMEForTest 失败: %v", err)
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

func TestFlushSentAppendOpsIdempotentWithServerAutoSaveAndUIDPlus(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "sent_append.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:     "alex.demo@foxmail.com",
		Provider:  "qq",
		IMAPHost:  "imap.qq.com",
		IMAPPort:  993,
		Password:  "secret-pass",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 场景 1：服务端未自动保存（如未勾选“SMTP 发信后保存到服务器”或 163/iCloud/自建邮局） -> 执行 APPEND \Seen 并通过 UIDPLUS 原地绑定远端 UID
	local1, err := st.SaveOutboundMessage(store.MessageInsert{
		AccountID:   acc.ID,
		MessageID:   "msg-append-1@foxmail.com",
		Subject:     "Need client APPEND",
		FromAddress: acc.Email,
		ToAddress:   "support@example.org",
		ReceivedAt:  time.Now(),
		TextBody:    "Hello via TeleMail",
	})
	if err != nil {
		t.Fatal(err)
	}
	raw1, err := buildOutgoingMIMEForTest("Alex", acc.Email, "support@example.org", "", "Need client APPEND", "Hello via TeleMail", "<msg-append-1@foxmail.com>", "", "", time.Now(), nil)
	if err != nil {
		t.Fatal(err)
	}

	// 场景 2：服务端已在 SMTP 阶段自动保存了副本到 "Sent Messages" -> 前置增量同步识别同 Message-ID 后自动跳过 APPEND，零双份
	local2, err := st.SaveOutboundMessage(store.MessageInsert{
		AccountID:   acc.ID,
		MessageID:   "msg-autosaved-2@foxmail.com",
		Subject:     "Already saved by QQ SMTP",
		FromAddress: acc.Email,
		ToAddress:   "support@example.org",
		ReceivedAt:  time.Now(),
		TextBody:    "Server saved copy",
	})
	if err != nil {
		t.Fatal(err)
	}
	raw2, err := buildOutgoingMIMEForTest("Alex", acc.Email, "support@example.org", "", "Already saved by QQ SMTP", "Server saved copy", "<msg-autosaved-2@foxmail.com>", "", "", time.Now(), nil)
	if err != nil {
		t.Fatal(err)
	}

	var appendCalls int
	var appendedBytes []byte

	serveAppendIMAP := func(conn net.Conn) {
		_, _ = conn.Write([]byte("* OK [CAPABILITY IMAP4rev1 UIDPLUS SPECIAL-USE] Mock ready\r\n"))
		br := textproto.NewReader(newBufioReader(conn))
		for {
			line, rErr := br.ReadLine()
			if rErr != nil {
				return
			}
			parts := strings.SplitN(line, " ", 2)
			if len(parts) < 2 {
				continue
			}
			tag, rest := parts[0], parts[1]
			upper := strings.ToUpper(rest)
			switch {
			case (strings.HasPrefix(upper, "SELECT ") || strings.HasPrefix(upper, "EXAMINE ")) && strings.Contains(upper, "SENT MESSAGES"):
				// 远端 Sent Messages 中已预置了服务端自动保存的 raw2 (UID=702)
				_, _ = conn.Write([]byte("* 1 EXISTS\r\n* OK [UIDVALIDITY 55] ok\r\n* OK [UIDNEXT 703] ok\r\n" + tag + " OK [READ-ONLY] SELECT completed\r\n"))
			case (strings.HasPrefix(upper, "SELECT ") || strings.HasPrefix(upper, "EXAMINE ")) && strings.Contains(upper, "INBOX"):
				_, _ = conn.Write([]byte("* 0 EXISTS\r\n* OK [UIDVALIDITY 11] ok\r\n* OK [UIDNEXT 1] ok\r\n" + tag + " OK [READ-WRITE] SELECT completed\r\n"))
			case strings.HasPrefix(upper, "FETCH "):
				if strings.Contains(upper, "BODY.PEEK[]") {
					_, _ = conn.Write([]byte(
						"* 1 FETCH (UID 702 FLAGS (\\Seen) RFC822.SIZE " + itoaInt(len(raw2)) + " BODY[] {" + itoaInt(len(raw2)) + "}\r\n" +
							string(raw2) + ")\r\n" + tag + " OK FETCH completed\r\n",
					))
				} else {
					_, _ = conn.Write([]byte("* 1 FETCH (UID 702)\r\n" + tag + " OK FETCH completed\r\n"))
				}
			case strings.HasPrefix(upper, "UID FETCH ") && strings.Contains(upper, "RFC822.SIZE"):
				if strings.Contains(upper, "702") {
					_, _ = conn.Write([]byte(itoaFetchSizeLine(1, 702, len(raw2)) + tag + " OK UID FETCH completed\r\n"))
				} else {
					_, _ = conn.Write([]byte(tag + " OK UID FETCH completed\r\n"))
				}
			case strings.HasPrefix(upper, "APPEND \"SENT MESSAGES\""):
				appendCalls++
				// 解析末尾 {N} literal 长度并读取客户端上传的 MIME 正文
				lb := strings.LastIndexByte(rest, '{')
				rb := strings.LastIndexByte(rest, '}')
				litLen := parseDecInt(rest[lb+1 : rb])
				_, _ = conn.Write([]byte("+ Ready for literal data\r\n"))
				buf := make([]byte, litLen+2) // +2 吸收命令结尾 CRLF
				_, _ = io.ReadFull(br.R, buf)
				appendedBytes = append([]byte(nil), buf[:litLen]...)
				_, _ = conn.Write([]byte(tag + " OK [APPENDUID 55 703] APPEND completed\r\n"))
			default:
				_, _ = conn.Write([]byte(tag + " OK completed\r\n"))
			}
		}
	}

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)
	wk.enqueueSentAppend(sentAppendOp{
		localMsgID: local1.ID,
		messageID:  local1.MessageID,
		rawMIME:    raw1,
		sentAt:     time.Now(),
	})
	wk.enqueueSentAppend(sentAppendOp{
		localMsgID: local2.ID,
		messageID:  local2.MessageID,
		rawMIME:    raw2,
		sentAt:     time.Now(),
	})

	cli, rawConn := dialMockIMAPSession(t, serveAppendIMAP)
	defer cli.Close()

	if _, _, err := wk.flushSentAppendOps(context.Background(), cli, rawConn, acc, "Sent Messages"); err != nil {
		t.Fatalf("flushSentAppendOps 失败: %v", err)
	}

	// 验证：仅对未保存的 raw1 执行了 1 次 APPEND，服务端已代存的 raw2 被前置同步精准识别并跳过 APPEND！
	if appendCalls != 1 {
		t.Fatalf("期望仅对未代存邮件执行 1 次 APPEND，实际 appendCalls=%d", appendCalls)
	}
	if !strings.Contains(string(appendedBytes), "msg-append-1@foxmail.com") {
		t.Fatalf("APPEND 上传的邮件内容不符: %s", string(appendedBytes))
	}

	// 验证两封本地记录均已原地升级绑定远端真实 UID（703 与 702），且数据库已发送总数严格为 2 零重复
	d1, err := st.GetMessage(local1.ID)
	if err != nil || d1.Mailbox != "Sent Messages" || d1.UID != 703 {
		t.Fatalf("APPEND UIDPLUS 绑定结果不符: %+v, err=%v", d1, err)
	}
	d2, err := st.GetMessage(local2.ID)
	if err != nil || d2.Mailbox != "Sent Messages" || d2.UID != 702 {
		t.Fatalf("服务端代存邮件原地合并绑定结果不符: %+v, err=%v", d2, err)
	}
	_, sentTotal, err := st.ListMessages(store.MessageQuery{AccountID: acc.ID, Filter: "sent"})
	if err != nil || sentTotal != 2 {
		t.Fatalf("已发送邮件总数应严格为 2（零重复），实际 got=%d, err=%v", sentTotal, err)
	}
}

func TestSendMailSubjectOnlyOptionalBodyAndValidation(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "subject_only.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动本地 Mock SMTP 监听失败: %v", err)
	}
	defer ln.Close()
	mockPort := ln.Addr().(*net.TCPAddr).Port

	rawCh := make(chan string, 1)
	go func() {
		conn, aErr := ln.Accept()
		if aErr != nil {
			return
		}
		defer conn.Close()
		tp := textproto.NewConn(conn)
		_ = tp.PrintfLine("220 127.0.0.1 ESMTP MockMailLite")
		var rawData string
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
			case strings.HasPrefix(upper, "MAIL FROM:"), strings.HasPrefix(upper, "RCPT TO:"):
				_ = tp.PrintfLine("250 OK")
			case upper == "DATA":
				_ = tp.PrintfLine("354 End data with <CR><LF>.<CR><LF>")
				dataBytes, dErr := io.ReadAll(tp.DotReader())
				if dErr != nil {
					return
				}
				rawData = string(dataBytes)
				_ = tp.PrintfLine("250 2.0.0 Queued")
			case upper == "QUIT":
				_ = tp.PrintfLine("221 2.0.0 Bye")
				rawCh <- rawData
				return
			default:
				_ = tp.PrintfLine("250 OK")
			}
		}
	}()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:     "sender@company.test",
		Provider:  "custom",
		IMAPHost:  "127.0.0.1",
		IMAPPort:  993,
		SMTPHost:  "127.0.0.1",
		SMTPPort:  mockPort,
		Password:  "secret-pass",
		ProxyMode: "direct",
		Enabled:   &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}

	mgr := NewManager(st, notify.NewHub(), filepath.Join(dir, "atts"))
	defer mgr.Stop()

	// 1. 主题、正文与附件全部为空时，必须拒绝发送
	if _, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID: acc.ID,
		To:        "peer@example.com",
		Subject:   "   ",
		TextBody:  "   ",
	}); err == nil {
		t.Fatalf("主题与正文均为空且无附件时应当拒绝发送")
	}

	// 2. 仅填写主题、正文完全留空（内容可选）时，应当正常发送并落库
	summary, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID: acc.ID,
		To:        "peer@example.com",
		Subject:   "已确认收到，无需额外正文",
		TextBody:  "",
	})
	if err != nil {
		t.Fatalf("仅填写主题、空正文发信应当成功，实际失败: %v", err)
	}
	if summary.Subject != "已确认收到，无需额外正文" || summary.Direction != "outbound" {
		t.Fatalf("落库邮件摘要不符: %+v", summary)
	}

	select {
	case rawMIME := <-rawCh:
		parsed, pErr := ParseRawMessage([]byte(rawMIME), t.TempDir(), acc.ID, 901, time.Now())
		if pErr != nil {
			t.Fatalf("解析空正文 MIME 邮件失败: %v", pErr)
		}
		if parsed.Subject != "已确认收到，无需额外正文" {
			t.Fatalf("解析出的主题不符: got=%q", parsed.Subject)
		}
		if strings.TrimSpace(parsed.TextBody) != "" {
			t.Fatalf("空正文邮件解析后应保持空正文，实际 got=%q", parsed.TextBody)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("等待本地 Mock SMTP 接收超时")
	}
}

func newBufioReader(r io.Reader) *bufio.Reader {
	return bufio.NewReader(r)
}

func itoaInt(n int) string {
	return fmt.Sprintf("%d", n)
}

func itoaFetchSizeLine(seq, uid, sz int) string {
	return fmt.Sprintf("* %d FETCH (UID %d RFC822.SIZE %d)\r\n", seq, uid, sz)
}

func parseDecInt(s string) int {
	var n int
	_, _ = fmt.Sscanf(strings.TrimSpace(s), "%d", &n)
	return n
}

func TestSendMailMultiTurnReplyPreservesReferencesChain(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "multiturn_smtp.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动本地 Mock SMTP 失败: %v", err)
	}
	defer ln.Close()
	mockPort := ln.Addr().(*net.TCPAddr).Port

	rawPayloads := make(chan string, 4)
	go func() {
		for {
			conn, aErr := ln.Accept()
			if aErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				tp := textproto.NewConn(c)
				_ = tp.PrintfLine("220 127.0.0.1 ESMTP MockMultiTurn")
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
						_ = tp.PrintfLine("235 2.7.0 OK")
					case strings.HasPrefix(upper, "MAIL FROM:"), strings.HasPrefix(upper, "RCPT TO:"):
						_ = tp.PrintfLine("250 OK")
					case upper == "DATA":
						_ = tp.PrintfLine("354 End data with <CR><LF>.<CR><LF>")
						b, dErr := io.ReadAll(tp.DotReader())
						if dErr != nil {
							return
						}
						rawPayloads <- string(b)
						_ = tp.PrintfLine("250 2.0.0 Queued")
					case upper == "QUIT":
						_ = tp.PrintfLine("221 Bye")
						return
					default:
						_ = tp.PrintfLine("250 OK")
					}
				}
			}(conn)
		}
	}()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:       "me@studio.test",
		DisplayName: "Studio Dev",
		Provider:    "custom",
		IMAPHost:    "127.0.0.1",
		IMAPPort:    993,
		SMTPHost:    "127.0.0.1",
		SMTPPort:    mockPort,
		Password:    "pass-123",
		ProxyMode:   "direct",
		Enabled:     &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}

	mgr := NewManager(st, notify.NewHub(), filepath.Join(dir, "atts"))
	defer mgr.Stop()

	// 第 1 轮：A 发起首封入站邮件 (root)
	msgAID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         1,
		MessageID:   "turn1-root@partner.test",
		Subject:     "Architecture Proposal",
		FromAddress: "alice@partner.test",
		ToAddress:   acc.Email,
		ReceivedAt:  time.Now().Add(-30 * time.Minute),
		TextBody:    "Initial proposal.",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 第 2 轮：B 本地回复 A
	sentB, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID:    acc.ID,
		To:           "alice@partner.test",
		TextBody:     "Looks good, one question.",
		ReplyToMsgID: msgAID,
	})
	if err != nil {
		t.Fatalf("第 2 轮回复发送失败: %v", err)
	}
	rawB := <-rawPayloads
	parsedB, err := ParseRawMessage([]byte(rawB), t.TempDir(), acc.ID, 901, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if parsedB.InReplyTo != "<turn1-root@partner.test>" || parsedB.References != "<turn1-root@partner.test>" {
		t.Fatalf("第 2 轮 MIME 线程头异常: inReplyTo=%q, refs=%q", parsedB.InReplyTo, parsedB.References)
	}
	storedB, err := st.GetMessage(sentB.ID)
	if err != nil || storedB.InReplyTo != "<turn1-root@partner.test>" || storedB.References != "<turn1-root@partner.test>" {
		t.Fatalf("第 2 轮落库线程头异常: %+v, err=%v", storedB, err)
	}

	// 第 3 轮：C 对方回复 B（携带两代 References）
	msgBToken := "<" + sentB.MessageID + ">"
	msgCID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         2,
		MessageID:   "turn3-answer@partner.test",
		Subject:     "Re: Architecture Proposal",
		FromAddress: "alice@partner.test",
		ToAddress:   acc.Email,
		InReplyTo:   msgBToken,
		References:  "<turn1-root@partner.test> " + msgBToken,
		ReceivedAt:  time.Now().Add(-10 * time.Minute),
		TextBody:    "Here is the answer.",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 第 4 轮：D 本地再回复 C（应完整保留 <turn1> <turn2> <turn3> 3 代祖先链）
	sentD, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID:    acc.ID,
		To:           "alice@partner.test",
		TextBody:     "Thanks, approved!",
		ReplyToMsgID: msgCID,
	})
	if err != nil {
		t.Fatalf("第 4 轮回复发送失败: %v", err)
	}
	rawD := <-rawPayloads
	parsedD, err := ParseRawMessage([]byte(rawD), t.TempDir(), acc.ID, 902, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	wantRefsD := "<turn1-root@partner.test> " + msgBToken + " <turn3-answer@partner.test>"
	if parsedD.InReplyTo != "<turn3-answer@partner.test>" || parsedD.References != wantRefsD {
		t.Fatalf("第 4 轮 MIME References 断链:\ngot irt =%q\ngot refs=%q\nwant    =%q", parsedD.InReplyTo, parsedD.References, wantRefsD)
	}
	storedD, err := st.GetMessage(sentD.ID)
	if err != nil || storedD.References != wantRefsD || storedD.InReplyTo != "<turn3-answer@partner.test>" {
		t.Fatalf("第 4 轮落库 References 不完整: %+v, err=%v", storedD, err)
	}

	// 第 5 轮：E 本地接着自己刚发出的 D 继续补充回复（验证本地 SaveOutboundMessage 落库链可直接续接第 4 代）
	sentE, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID:    acc.ID,
		To:           "alice@partner.test",
		TextBody:     "P.S. Attached timeline tomorrow.",
		ReplyToMsgID: sentD.ID,
	})
	if err != nil {
		t.Fatalf("第 5 轮连续追回发送失败: %v", err)
	}
	rawE := <-rawPayloads
	parsedE, err := ParseRawMessage([]byte(rawE), t.TempDir(), acc.ID, 903, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	msgDToken := "<" + sentD.MessageID + ">"
	wantRefsE := wantRefsD + " " + msgDToken
	if parsedE.InReplyTo != msgDToken || parsedE.References != wantRefsE {
		t.Fatalf("第 5 轮本地追回 References 断链:\ngot irt =%q\ngot refs=%q\nwant    =%q", parsedE.InReplyTo, parsedE.References, wantRefsE)
	}
	storedE, err := st.GetMessage(sentE.ID)
	if err != nil || storedE.References != wantRefsE {
		t.Fatalf("第 5 轮落库 References 不符: %+v, err=%v", storedE, err)
	}
}

func TestFlushSentAppendOpsSkipsAppendWhenServerRewritesMessageID(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "sent_append_rewrite.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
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
		t.Fatal(err)
	}

	sentAt := time.Now().UTC().Truncate(time.Second)
	origID1 := "1796734068894534000.76305d6605b661a61fb7@maillite.dev"
	prefixedID1 := "84AEE79770A6DF24+" + origID1
	local1, err := st.SaveOutboundMessage(store.MessageInsert{
		AccountID:   acc.ID,
		MessageID:   origID1,
		Subject:     "已收到反馈",
		FromName:    acc.DisplayName,
		FromAddress: acc.Email,
		ToAddress:   "reporter@example.com",
		ReceivedAt:  sentAt,
		TextBody:    "马上修复",
	})
	if err != nil {
		t.Fatal(err)
	}
	rawLocal1, err := buildOutgoingMIMEForTest(acc.DisplayName, acc.Email, "reporter@example.com", "", "已收到反馈", "马上修复", "<"+origID1+">", "", "", sentAt, nil)
	if err != nil {
		t.Fatal(err)
	}
	rawServer1, err := buildOutgoingMIMEForTest(acc.DisplayName, acc.Email, "reporter@example.com", "", "已收到反馈", "马上修复", "<"+prefixedID1+">", "", "", sentAt, nil)
	if err != nil {
		t.Fatal(err)
	}

	var appendCalls int
	serveRewrittenSentIMAP := func(conn net.Conn) {
		_, _ = conn.Write([]byte("* OK [CAPABILITY IMAP4rev1 UIDPLUS SPECIAL-USE] Mock ready\r\n"))
		br := textproto.NewReader(newBufioReader(conn))
		for {
			line, rErr := br.ReadLine()
			if rErr != nil {
				return
			}
			parts := strings.SplitN(line, " ", 2)
			if len(parts) < 2 {
				continue
			}
			tag, rest := parts[0], parts[1]
			upper := strings.ToUpper(rest)
			switch {
			case (strings.HasPrefix(upper, "SELECT ") || strings.HasPrefix(upper, "EXAMINE ")) && strings.Contains(upper, "SENT MESSAGES"):
				_, _ = conn.Write([]byte("* 1 EXISTS\r\n* OK [UIDVALIDITY 88] ok\r\n* OK [UIDNEXT 2] ok\r\n" + tag + " OK [READ-ONLY] SELECT completed\r\n"))
			case (strings.HasPrefix(upper, "SELECT ") || strings.HasPrefix(upper, "EXAMINE ")) && strings.Contains(upper, "INBOX"):
				_, _ = conn.Write([]byte("* 0 EXISTS\r\n* OK [UIDVALIDITY 11] ok\r\n* OK [UIDNEXT 1] ok\r\n" + tag + " OK [READ-WRITE] SELECT completed\r\n"))
			case strings.HasPrefix(upper, "FETCH "):
				if strings.Contains(upper, "BODY.PEEK[]") {
					_, _ = conn.Write([]byte(
						"* 1 FETCH (UID 1 FLAGS (\\Seen) RFC822.SIZE " + itoaInt(len(rawServer1)) + " BODY[] {" + itoaInt(len(rawServer1)) + "}\r\n" +
							string(rawServer1) + ")\r\n" + tag + " OK FETCH completed\r\n",
					))
				} else {
					_, _ = conn.Write([]byte("* 1 FETCH (UID 1)\r\n" + tag + " OK FETCH completed\r\n"))
				}
			case strings.HasPrefix(upper, "UID FETCH ") && strings.Contains(upper, "RFC822.SIZE"):
				_, _ = conn.Write([]byte(itoaFetchSizeLine(1, 1, len(rawServer1)) + tag + " OK UID FETCH completed\r\n"))
			case strings.HasPrefix(upper, "APPEND "):
				appendCalls++
				lb := strings.LastIndexByte(rest, '{')
				rb := strings.LastIndexByte(rest, '}')
				litLen := parseDecInt(rest[lb+1 : rb])
				_, _ = conn.Write([]byte("+ Ready\r\n"))
				buf := make([]byte, litLen+2)
				_, _ = io.ReadFull(br.R, buf)
				_, _ = conn.Write([]byte(tag + " OK [APPENDUID 88 2] APPEND completed\r\n"))
			default:
				_, _ = conn.Write([]byte(tag + " OK completed\r\n"))
			}
		}
	}

	wk := newAccountWorker(acc.ID, st, notify.NewHub(), dir, nil)
	wk.enqueueSentAppend(sentAppendOp{
		localMsgID: local1.ID,
		messageID:  local1.MessageID,
		rawMIME:    rawLocal1,
		sentAt:     sentAt,
	})

	cli, rawConn := dialMockIMAPSession(t, serveRewrittenSentIMAP)
	defer cli.Close()

	if _, _, err := wk.flushSentAppendOps(context.Background(), cli, rawConn, acc, "Sent Messages"); err != nil {
		t.Fatalf("flushSentAppendOps 失败: %v", err)
	}
	if appendCalls != 0 {
		t.Fatalf("服务端已自动保存改写 Message-ID 的邮件后不应再次 APPEND，实际 appendCalls=%d", appendCalls)
	}

	_, sentTotal, err := st.ListMessages(store.MessageQuery{AccountID: acc.ID, Filter: "sent"})
	if err != nil || sentTotal != 1 {
		t.Fatalf("本地已发送列表应严格去重为 1 条，实际 got=%d, err=%v", sentTotal, err)
	}
	detail, err := st.GetMessage(local1.ID)
	if err != nil || detail.Mailbox != "Sent Messages" || detail.UID != 1 || detail.MessageID != prefixedID1 {
		t.Fatalf("本地记录应原地升级绑定 UID=1 与远端改写 Message-ID: %+v, err=%v", detail, err)
	}
}

func TestSendMailDemoSandboxLoopbackSkipsExternalSMTP(t *testing.T) {
	dir := t.TempDir()
	attDir := filepath.Join(dir, "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "sandbox.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	seedRes, err := st.SeedDemoData(store.DemoSeedOptions{AttachmentsDir: attDir})
	if err != nil || seedRes.AccountsCreated == 0 {
		t.Fatalf("预置示例账号失败: res=%+v, err=%v", seedRes, err)
	}
	accounts, err := st.ListAccounts()
	if err != nil || len(accounts) == 0 {
		t.Fatalf("读取示例账号失败: %v", err)
	}

	mgr := NewManager(st, notify.NewHub(), attDir)
	defer mgr.Stop()

	summary, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID: accounts[0].ID,
		To:        "linnea.chen@studio-nord.io",
		Subject:   "沙箱预览回信测试",
		TextBody:  "这是一条在隔离预览沙箱中发送的带附件测试消息。",
		Attachments: []OutgoingAttachment{
			{
				Filename:    "shot.png",
				ContentType: "image/png",
				DataBase64:  base64.StdEncoding.EncodeToString([]byte("png-demo-payload")),
			},
		},
	})
	if err != nil {
		t.Fatalf("示例沙箱账号本地回环发信不应失败: %v", err)
	}
	if summary == nil || summary.Direction != "outbound" || !summary.HasAttachments {
		t.Fatalf("沙箱发信落库摘要异常: %+v", summary)
	}
	detail, err := st.GetMessage(summary.ID)
	if err != nil || len(detail.Attachments) != 1 || detail.Attachments[0].LocalPath == "" {
		t.Fatalf("沙箱发信附件应已缓存落盘: detail=%+v, err=%v", detail, err)
	}
}

func TestSendMailAttachmentCountLimit(t *testing.T) {
	dir := t.TempDir()
	attDir := filepath.Join(dir, "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "att_limit.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动本地 Mock SMTP 失败: %v", err)
	}
	defer ln.Close()
	mockPort := ln.Addr().(*net.TCPAddr).Port

	go func() {
		for {
			conn, aErr := ln.Accept()
			if aErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				tp := textproto.NewConn(c)
				_ = tp.PrintfLine("220 127.0.0.1 ESMTP MockAttLimit")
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
						_ = tp.PrintfLine("235 2.7.0 OK")
					case strings.HasPrefix(upper, "MAIL FROM:"), strings.HasPrefix(upper, "RCPT TO:"):
						_ = tp.PrintfLine("250 OK")
					case upper == "DATA":
						_ = tp.PrintfLine("354 End data with <CR><LF>.<CR><LF>")
						_, _ = io.ReadAll(tp.DotReader())
						_ = tp.PrintfLine("250 2.0.0 Queued")
					case upper == "QUIT":
						_ = tp.PrintfLine("221 Bye")
						return
					default:
						_ = tp.PrintfLine("250 OK")
					}
				}
			}(conn)
		}
	}()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:     "sender@limit.test",
		Provider:  "custom",
		IMAPHost:  "127.0.0.1",
		IMAPPort:  993,
		SMTPHost:  "127.0.0.1",
		SMTPPort:  mockPort,
		Password:  "secret-pass",
		ProxyMode: "direct",
		Enabled:   &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}

	mgr := NewManager(st, notify.NewHub(), attDir)
	defer mgr.Stop()

	smallB64 := base64.StdEncoding.EncodeToString([]byte("ok"))

	// 1. 直接上传 51 个附件应被立即拒绝
	tooMany := make([]OutgoingAttachment, maxOutgoingAttachmentCount+1)
	for i := range tooMany {
		tooMany[i] = OutgoingAttachment{
			Filename:    fmt.Sprintf("file_%d.txt", i+1),
			ContentType: "text/plain",
			DataBase64:  smallB64,
		}
	}
	if _, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID:   acc.ID,
		To:          "peer@limit.test",
		Subject:     "too many attachments",
		TextBody:    "body",
		Attachments: tooMany,
	}); err == nil || !strings.Contains(err.Error(), fmt.Sprintf("%d", maxOutgoingAttachmentCount)) {
		t.Fatalf("超过 %d 个附件应当被拒绝并返回明确上限提示，实际 err=%v", maxOutgoingAttachmentCount, err)
	}

	// 2. 转发原信带 48 个非内联附件 + 1 个内联图：前端再附 4 个（含 1 个同名覆盖）总计 51 个应被拒绝；
	//    若前端仅附 3 个（含 1 个同名覆盖）总计正好 50 个应允许发送成功。
	samplePath := filepath.Join(attDir, "orig_sample.txt")
	if err := os.WriteFile(samplePath, []byte("hi"), 0o600); err != nil {
		t.Fatal(err)
	}
	origAtts := make([]store.Attachment, 0, 49)
	for i := 1; i <= 48; i++ {
		origAtts = append(origAtts, store.Attachment{
			PartID:      fmt.Sprintf("%d", i+1),
			Filename:    fmt.Sprintf("orig_%d.txt", i),
			ContentType: "text/plain",
			IsInline:    false,
			Size:        2,
			LocalPath:   samplePath,
		})
	}
	origAtts = append(origAtts, store.Attachment{
		PartID:      "99",
		Filename:    "inline.png",
		ContentType: "image/png",
		ContentID:   "cid-inline",
		IsInline:    true,
		Size:        2,
		LocalPath:   samplePath,
	})
	origMsgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "INBOX",
		UID:            501,
		Subject:        "Many Original Attachments",
		FromAddress:    "partner@limit.test",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now().Add(-time.Minute),
		TextBody:       "forwarded source",
		HasAttachments: true,
		Attachments:    origAtts,
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID:        acc.ID,
		To:               "peer@limit.test",
		Subject:          "Fwd: overflow",
		TextBody:         "forwarding",
		ForwardFromMsgID: origMsgID,
		Attachments: []OutgoingAttachment{
			{Filename: "ORIG_1.txt", ContentType: "text/plain", DataBase64: smallB64}, // 覆盖 orig_1.txt
			{Filename: "extra_1.txt", ContentType: "text/plain", DataBase64: smallB64},
			{Filename: "extra_2.txt", ContentType: "text/plain", DataBase64: smallB64},
			{Filename: "extra_3.txt", ContentType: "text/plain", DataBase64: smallB64}, // 总计 48-1+4 = 51
		},
	}); err == nil || !strings.Contains(err.Error(), fmt.Sprintf("%d", maxOutgoingAttachmentCount)) {
		t.Fatalf("转发合并后超 %d 个附件应当被拒绝，实际 err=%v", maxOutgoingAttachmentCount, err)
	}

	sent50, err := mgr.SendMail(context.Background(), SendMailInput{
		AccountID:        acc.ID,
		To:               "peer@limit.test",
		Subject:          "Fwd: exact 50",
		TextBody:         "forwarding",
		ForwardFromMsgID: origMsgID,
		Attachments: []OutgoingAttachment{
			{Filename: "ORIG_1.txt", ContentType: "text/plain", DataBase64: smallB64}, // 覆盖 orig_1.txt
			{Filename: "extra_1.txt", ContentType: "text/plain", DataBase64: smallB64},
			{Filename: "extra_2.txt", ContentType: "text/plain", DataBase64: smallB64}, // 总计 48-1+3 = 50
		},
	})
	if err != nil {
		t.Fatalf("转发合并后恰好 %d 个附件应当允许发送，实际失败: %v", maxOutgoingAttachmentCount, err)
	}
	if sent50 == nil || !sent50.HasAttachments {
		t.Fatalf("发送 50 个附件后摘要异常: %+v", sent50)
	}
}

func TestInferSMTPTargetGlobalProvidersMatrix(t *testing.T) {
	cases := []struct {
		name     string
		provider string
		email    string
		imapHost string
		wantHost string
		wantPort int
		wantTLS  bool
	}{
		{
			name:     "Yahoo Japan uses dedicated co.jp SMTP",
			provider: "yahoo",
			email:    "tanaka@yahoo.co.jp",
			imapHost: "imap.mail.yahoo.co.jp",
			wantHost: "smtp.mail.yahoo.co.jp",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "AOL uses smtp.aol.com",
			provider: "yahoo",
			email:    "user@aol.com",
			imapHost: "imap.aol.com",
			wantHost: "smtp.aol.com",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "Aliyun personal mail uses smtp.aliyun.com instead of qiye",
			provider: "custom",
			email:    "dev@aliyun.com",
			imapHost: "imap.aliyun.com",
			wantHost: "smtp.aliyun.com",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "Aliyun enterprise mail uses smtp.qiye.aliyun.com",
			provider: "aliyun_qiye",
			email:    "staff@corp.cn",
			imapHost: "imap.qiye.aliyun.com",
			wantHost: "smtp.qiye.aliyun.com",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "Zoho custom domain pro IMAP maps to smtppro",
			provider: "zoho",
			email:    "ceo@brand.io",
			imapHost: "imappro.zoho.eu",
			wantHost: "smtppro.zoho.eu",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "Zoho China maps to smtp.zoho.com.cn",
			provider: "zoho",
			email:    "cn@zoho.com.cn",
			imapHost: "imap.zoho.com.cn",
			wantHost: "smtp.zoho.com.cn",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "21Vianet Microsoft China maps to smtp.partner.outlook.cn",
			provider: "outlook",
			email:    "ops@corp.partner.onmschina.cn",
			imapHost: "partner.outlook.cn",
			wantHost: "smtp.partner.outlook.cn",
			wantPort: 587,
			wantTLS:  false,
		},
		{
			name:     "Personal Outlook regional domain maps to smtp-mail.outlook.com",
			provider: "outlook",
			email:    "ken@outlook.jp",
			imapHost: "outlook.office365.com",
			wantHost: "smtp-mail.outlook.com",
			wantPort: 587,
			wantTLS:  false,
		},
		{
			name:     "M365 tenant domain maps to smtp.office365.com",
			provider: "outlook",
			email:    "admin@contoso.onmicrosoft.com",
			imapHost: "outlook.office365.com",
			wantHost: "smtp.office365.com",
			wantPort: 587,
			wantTLS:  false,
		},
		{
			name:     "Proton Mail Bridge maps to local 127.0.0.1:1025 STARTTLS",
			provider: "custom",
			email:    "privacy@proton.me",
			imapHost: "127.0.0.1",
			wantHost: "127.0.0.1",
			wantPort: 1025,
			wantTLS:  false,
		},
		{
			name:     "WEB.DE maps to smtp.web.de:587 STARTTLS",
			provider: "custom",
			email:    "hans@web.de",
			imapHost: "imap.web.de",
			wantHost: "smtp.web.de",
			wantPort: 587,
			wantTLS:  false,
		},
		{
			name:     "Lark international maps to smtp.larksuite.com",
			provider: "feishu",
			email:    "team@larksuite.com",
			imapHost: "imap.larksuite.com",
			wantHost: "smtp.larksuite.com",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "LINUX DO Mail maps to mail.linux.do:465 TLS",
			provider: "linuxdo",
			email:    "neo@linux.do",
			imapHost: "mail.linux.do",
			wantHost: "mail.linux.do",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "LINUX DO Mail domain infers mail.linux.do even under custom provider",
			provider: "custom",
			email:    "neo@linux.do",
			imapHost: "",
			wantHost: "mail.linux.do",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "Unrelated domain containing linux.do substring must not match LINUX DO Mail",
			provider: "custom",
			email:    "ops@linux.domain.com",
			imapHost: "imap.linux.domain.com",
			wantHost: "smtp.linux.domain.com",
			wantPort: 465,
			wantTLS:  true,
		},
		{
			name:     "Unrelated host containing linuxdo.org substring must not match LINUX DO Mail",
			provider: "custom",
			email:    "ops@notlinuxdo.org",
			imapHost: "imap.notlinuxdo.org",
			wantHost: "smtp.notlinuxdo.org",
			wantPort: 465,
			wantTLS:  true,
		},
	}

	for _, tc := range cases {
		gotHost, gotPort, gotTLS := InferSMTPTarget(tc.provider, tc.email, tc.imapHost)
		if gotHost != tc.wantHost || gotPort != tc.wantPort || gotTLS != tc.wantTLS {
			t.Fatalf("%s: got (%q, %d, %v), want (%q, %d, %v)",
				tc.name, gotHost, gotPort, gotTLS, tc.wantHost, tc.wantPort, tc.wantTLS)
		}
	}
}
