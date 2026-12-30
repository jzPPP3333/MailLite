//go:build !lite

package mail

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"io"
	"math/big"
	"net"
	netmail "net/mail"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func createIsolatedTestStore(t *testing.T) *store.Store {
	t.Helper()
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "test.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func newLocalTLSSMTPTestCert(t *testing.T) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("生成测试私钥失败: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(20261221),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames:     []string{"localhost"},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("签发测试证书失败: %v", err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("解析测试证书失败: %v", err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(leaf)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: priv}, pool
}

func TestWriteOutgoingMIMERoundTripStreaming(t *testing.T) {
	attachmentA := []byte("%PDF-1.5\n" + "\x00\x01\x02\xff\xfe binary attachment A 内容\n" + strings.Repeat("A", 4096))
	attachmentB := append([]byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x7f, 0x80, 'B', ' '}, []byte("附件")...)

	body := "Hello,\r\nBcc: leak@evil.example\r\n第二行正文：请查收附件。\n\n-- \nBest,\n王小明"
	opts := outgoingMIMEOptions{
		fromName:  "王小明",
		fromEmail: "wang@startup.io",
		to:        []*netmail.Address{{Name: "Alice", Address: "alice@example.com"}},
		cc:        []*netmail.Address{{Name: "Bob", Address: "bob@example.com"}},
		replyTo:   []*netmail.Address{{Name: "Support", Address: "support@startup.io"}},
		subject:   "中文主题：季度报告 & 附件",
		textBody:  body,
		messageID: "<mime-roundtrip@startup.io>",
		date:      time.Date(2026, 12, 21, 10, 30, 0, 0, time.UTC),
		attachments: []smtpAttachment{
			{
				filename:    "报告.pdf",
				contentType: "application/pdf",
				raw:         attachmentA,
				size:        int64(len(attachmentA)),
			},
			{
				filename:    "data.bin",
				contentType: "application/octet-stream",
				raw:         attachmentB,
				size:        int64(len(attachmentB)),
			},
		},
	}

	var buf bytes.Buffer
	if err := writeOutgoingMIME(&buf, opts); err != nil {
		t.Fatalf("writeOutgoingMIME 失败: %v", err)
	}
	raw := buf.Bytes()

	headerEnd := bytes.Index(raw, []byte("\r\n\r\n"))
	if headerEnd < 0 {
		headerEnd = bytes.Index(raw, []byte("\n\n"))
	}
	if headerEnd <= 0 {
		t.Fatalf("未能定位 MIME 头部边界")
	}
	headerBlock := strings.ToLower(string(raw[:headerEnd]))
	if strings.Contains(headerBlock, "\nbcc:") || strings.HasPrefix(headerBlock, "bcc:") {
		t.Fatalf("出站 MIME 头部泄漏了 Bcc 头:\n%s", string(raw[:headerEnd]))
	}
	if strings.Contains(headerBlock, "leak@evil.example") {
		t.Fatalf("正文中的注入文本不应出现在 MIME 头部:\n%s", string(raw[:headerEnd]))
	}

	parsed, err := ParseRawMessage(raw, t.TempDir(), 1, 1, time.Now())
	if err != nil {
		t.Fatalf("ParseRawMessage 失败: %v", err)
	}
	if parsed.FromName != "王小明" || parsed.FromAddress != "wang@startup.io" {
		t.Fatalf("From 解析不符: name=%q addr=%q", parsed.FromName, parsed.FromAddress)
	}
	if parsed.Subject != opts.subject {
		t.Fatalf("Subject 解析不符: got %q want %q", parsed.Subject, opts.subject)
	}
	if parsed.ReplyTo != "support@startup.io" {
		t.Fatalf("Reply-To 解析不符: got %q", parsed.ReplyTo)
	}
	if parsed.ToAddress != "alice@example.com" || parsed.CcAddress != "bob@example.com" {
		t.Fatalf("To/Cc 解析不符: to=%q cc=%q", parsed.ToAddress, parsed.CcAddress)
	}

	wantBody := strings.ReplaceAll(strings.ReplaceAll(body, "\r\n", "\n"), "\n", "\r\n")
	if parsed.TextBody != wantBody {
		t.Fatalf("正文还原不一致:\n got: %q\nwant: %q", parsed.TextBody, wantBody)
	}
	if strings.ReplaceAll(parsed.TextBody, "\r\n", "\n") != strings.ReplaceAll(body, "\r\n", "\n") {
		t.Fatalf("正文归一化内容不一致:\n got: %q\nwant: %q", parsed.TextBody, body)
	}

	if len(parsed.Attachments) != 2 {
		t.Fatalf("附件数量不符: got %d want 2", len(parsed.Attachments))
	}
	wantAtts := map[string][]byte{
		"报告.pdf": attachmentA,
		"data.bin": attachmentB,
	}
	for _, att := range parsed.Attachments {
		want, ok := wantAtts[att.Filename]
		if !ok {
			t.Fatalf("出现未预期附件: %q", att.Filename)
		}
		got, rErr := os.ReadFile(att.LocalPath)
		if rErr != nil {
			t.Fatalf("读取附件 %q 失败: %v", att.Filename, rErr)
		}
		if !bytes.Equal(got, want) {
			t.Fatalf("附件 %q 内容不一致: got %d bytes want %d bytes", att.Filename, len(got), len(want))
		}
	}
}

func TestSendMailExternalSMTPAuthUsernameDecoupledFromEnvelope(t *testing.T) {
	cert, pool := newLocalTLSSMTPTestCert(t)
	origRootCAs := testSMTPTLSRootCAs
	testSMTPTLSRootCAs = pool
	t.Cleanup(func() { testSMTPTLSRootCAs = origRootCAs })

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动本地 TLS SMTP 桩监听失败: %v", err)
	}
	defer ln.Close()
	smtpPort := ln.Addr().(*net.TCPAddr).Port

	type capturedSMTP struct {
		authUsername string
		authPassword string
		usedTLS      bool
		mailFrom     string
		rcptTo       []string
		rawData      string
	}
	capturedCh := make(chan capturedSMTP, 1)

	go func() {
		conn, aErr := ln.Accept()
		if aErr != nil {
			return
		}
		defer conn.Close()

		var capData capturedSMTP
		writeLines := func(tp *textproto.Conn, lines ...string) {
			for _, l := range lines {
				_ = tp.PrintfLine("%s", l)
			}
		}
		readAuthPlain := func(tp *textproto.Conn, line string) {
			payload := strings.TrimSpace(line[len("AUTH PLAIN"):])
			if payload == "" {
				if err := tp.PrintfLine("334 "); err != nil {
					return
				}
				nextLine, nErr := tp.ReadLine()
				if nErr != nil {
					return
				}
				payload = strings.TrimSpace(nextLine)
			}
			if decoded, dErr := base64.StdEncoding.DecodeString(payload); dErr == nil {
				parts := strings.Split(string(decoded), "\x00")
				if len(parts) >= 3 {
					capData.authUsername = parts[len(parts)-2]
					capData.authPassword = parts[len(parts)-1]
				}
			}
			_ = tp.PrintfLine("235 2.7.0 Authentication successful")
		}

		tp := textproto.NewConn(conn)
		_ = tp.PrintfLine("220 127.0.0.1 ESMTP TLS MockMailLite")
		for {
			line, rErr := tp.ReadLine()
			if rErr != nil {
				return
			}
			upper := strings.ToUpper(line)
			switch {
			case strings.HasPrefix(upper, "EHLO") || strings.HasPrefix(upper, "HELO"):
				writeLines(tp, "250-127.0.0.1 Hello", "250-STARTTLS", "250 AUTH PLAIN LOGIN")
			case upper == "STARTTLS":
				_ = tp.PrintfLine("220 2.0.0 Ready to start TLS")
				_ = tp.W.Flush()
				tlsConn := tls.Server(conn, &tls.Config{
					Certificates: []tls.Certificate{cert},
					MinVersion:   tls.VersionTLS12,
				})
				if hErr := tlsConn.Handshake(); hErr != nil {
					return
				}
				capData.usedTLS = true
				tlsTP := textproto.NewConn(tlsConn)
				defer tlsTP.Close()
				for {
					tLine, tErr := tlsTP.ReadLine()
					if tErr != nil {
						return
					}
					tUpper := strings.ToUpper(tLine)
					switch {
					case strings.HasPrefix(tUpper, "EHLO") || strings.HasPrefix(tUpper, "HELO"):
						writeLines(tlsTP, "250-127.0.0.1 Hello", "250 AUTH PLAIN LOGIN")
					case strings.HasPrefix(tUpper, "AUTH PLAIN"):
						readAuthPlain(tlsTP, tLine)
					case strings.HasPrefix(tUpper, "MAIL FROM:"):
						capData.mailFrom = strings.TrimSpace(tLine[len("MAIL FROM:"):])
						_ = tlsTP.PrintfLine("250 2.1.0 OK")
					case strings.HasPrefix(tUpper, "RCPT TO:"):
						capData.rcptTo = append(capData.rcptTo, strings.Trim(strings.TrimSpace(tLine[len("RCPT TO:"):]), "<>"))
						_ = tlsTP.PrintfLine("250 2.1.5 OK")
					case tUpper == "DATA":
						_ = tlsTP.PrintfLine("354 End data with <CR><LF>.<CR><LF>")
						data, dErr := io.ReadAll(tlsTP.DotReader())
						if dErr != nil {
							return
						}
						capData.rawData = string(data)
						_ = tlsTP.PrintfLine("250 2.0.0 Queued")
					case tUpper == "QUIT":
						_ = tlsTP.PrintfLine("221 2.0.0 Bye")
						capturedCh <- capData
						return
					default:
						_ = tlsTP.PrintfLine("250 OK")
					}
				}
			default:
				_ = tp.PrintfLine("250 OK")
			}
		}
	}()

	st := createIsolatedTestStore(t)
	closedLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedPort := closedLn.Addr().(*net.TCPAddr).Port
	_ = closedLn.Close()

	disabled := false
	catchall := "@startup.io"
	acc, err := st.CreateAccount(store.AccountInput{
		Email:          "founder@startup.io",
		DisplayName:    "Founder",
		Provider:       "custom",
		IMAPHost:       "127.0.0.1",
		IMAPPort:       closedPort,
		SMTPHost:       "127.0.0.1",
		SMTPPort:       smtpPort,
		SMTPUsername:   "resend",
		CatchallDomain: &catchall,
		Password:       "re_apikey_123",
		ProxyMode:      "direct",
		Enabled:        &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	attDir := filepath.Join(t.TempDir(), "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}
	mgr := NewManager(st, notify.NewHub(), attDir)
	defer mgr.Stop()

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	summary, err := mgr.SendMail(ctx, SendMailInput{
		AccountID: acc.ID,
		FromEmail: "billing@startup.io",
		FromName:  "Billing",
		To:        "customer@example.com",
		Subject:   "Invoice 2026",
		TextBody:  "Please find the invoice details in this message.",
	})
	if err != nil {
		t.Fatalf("SendMail 失败: %v", err)
	}

	var capData capturedSMTP
	select {
	case capData = <-capturedCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("等待本地 TLS SMTP 桩捕获数据超时")
	}

	if !capData.usedTLS {
		t.Fatalf("期望通过 STARTTLS 加密投递，实际未完成 TLS 握手")
	}
	if capData.authUsername != "resend" || capData.authPassword != "re_apikey_123" {
		t.Fatalf("SMTP AUTH 凭证未使用账号 SMTPUsername: user=%q pass=%q", capData.authUsername, capData.authPassword)
	}
	if capData.mailFrom != "<billing@startup.io>" {
		t.Fatalf("信封 MAIL FROM 应使用动态 Catch-All 发件地址，实际: %q", capData.mailFrom)
	}
	if len(capData.rcptTo) != 1 || capData.rcptTo[0] != "customer@example.com" {
		t.Fatalf("RCPT TO 不符: %v", capData.rcptTo)
	}
	rawMsg, rErr := netmail.ReadMessage(strings.NewReader(capData.rawData))
	if rErr != nil {
		t.Fatalf("解析捕获的 RFC822 报文失败: %v", rErr)
	}
	fromHeader, _ := netmail.ParseAddress(rawMsg.Header.Get("From"))
	if fromHeader == nil || strings.ToLower(fromHeader.Address) != "billing@startup.io" || fromHeader.Name != "Billing" {
		t.Fatalf("MIME From 头不符: %q", rawMsg.Header.Get("From"))
	}

	if summary.FromAddress != "billing@startup.io" || summary.FromName != "Billing" {
		t.Fatalf("已发邮件落库发件人不符: %+v", summary)
	}
	saved, err := st.GetMessage(summary.ID)
	if err != nil {
		t.Fatalf("GetMessage 失败: %v", err)
	}
	if saved.FromAddress != "billing@startup.io" || saved.FromName != "Billing" || saved.Subject != "Invoice 2026" {
		t.Fatalf("已发邮件数据库记录不符: from=%q/%q subject=%q", saved.FromName, saved.FromAddress, saved.Subject)
	}
}

func TestResolveOutboundIdentityBoundaries(t *testing.T) {
	acc := &store.Account{
		ID:             7,
		Email:          "founder@startup.io",
		DisplayName:    "Founder",
		CatchallDomain: "startup.io",
		Identities: []store.AccountIdentity{
			{
				ID:          10,
				AccountID:   7,
				Email:       "sales@startup.io",
				DisplayName: "Sales",
				ReplyTo:     "Support@Startup.io",
			},
		},
	}

	// 1. 仅存在非默认别名时，空白发信参数必须回退到主邮箱，绝不误用首个别名
	resolved, err := ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID})
	if err != nil {
		t.Fatalf("默认回退解析失败: %v", err)
	}
	if resolved.IdentityID != 0 || resolved.Email != "founder@startup.io" || resolved.DisplayName != "Founder" {
		t.Fatalf("非默认别名存在时不应被选为默认发件身份: %+v", resolved)
	}

	// 2. 标记默认身份后空白参数应命中默认别名并透传 ReplyTo
	withDefault := *acc
	withDefault.Identities = []store.AccountIdentity{acc.Identities[0]}
	withDefault.Identities[0].IsDefault = true
	resolved, err = ResolveOutboundIdentity(&withDefault, SendMailInput{AccountID: acc.ID})
	if err != nil {
		t.Fatalf("默认身份解析失败: %v", err)
	}
	if resolved.IdentityID != 10 || resolved.Email != "sales@startup.io" || resolved.DisplayName != "Sales" || resolved.ReplyTo != "support@startup.io" {
		t.Fatalf("默认身份解析结果不符: %+v", resolved)
	}

	// 3. identity_id 优先且必须属于当前账号
	resolved, err = ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID, IdentityID: 10, FromEmail: "billing@startup.io"})
	if err != nil {
		t.Fatalf("identity_id 解析失败: %v", err)
	}
	if resolved.IdentityID != 10 || resolved.Email != "sales@startup.io" || resolved.ReplyTo != "support@startup.io" {
		t.Fatalf("identity_id 应优先于 from_email: %+v", resolved)
	}
	if _, err := ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID, IdentityID: 999}); err == nil {
		t.Fatalf("传入不存在或不属于当前账号的 identity_id 应报错")
	}

	// 4. from_email 命中主邮箱
	resolved, err = ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID, FromEmail: "FOUNDER@startup.io"})
	if err != nil {
		t.Fatalf("主邮箱 from_email 解析失败: %v", err)
	}
	if resolved.IdentityID != 0 || resolved.Email != "founder@startup.io" || resolved.DisplayName != "Founder" {
		t.Fatalf("主邮箱解析结果不符: %+v", resolved)
	}

	// 5. from_email 命中已登记别名
	resolved, err = ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID, FromEmail: "SALES@startup.io"})
	if err != nil {
		t.Fatalf("别名 from_email 解析失败: %v", err)
	}
	if resolved.IdentityID != 10 || resolved.Email != "sales@startup.io" || resolved.ReplyTo != "support@startup.io" {
		t.Fatalf("别名字段解析结果不符: %+v", resolved)
	}

	// 6. from_email 命中 Catch-All 域名动态子地址
	resolved, err = ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID, FromEmail: "Billing@Startup.IO"})
	if err != nil {
		t.Fatalf("Catch-All 动态子地址解析失败: %v", err)
	}
	if resolved.IdentityID != 0 || resolved.Email != "billing@startup.io" || resolved.DisplayName != "Founder" || resolved.ReplyTo != "" {
		t.Fatalf("Catch-All 解析结果不符: %+v", resolved)
	}

	// 7. 非自有域名必须拒绝
	if _, err := ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID, FromEmail: "evil@other.example"}); err == nil {
		t.Fatalf("未授权的第三方 from_email 应被拒绝")
	}
	if _, err := ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID, FromEmail: "not-an-email"}); err == nil {
		t.Fatalf("非法 from_email 应被拒绝")
	}

	// 8. ReplyTo 显式覆盖与非法值校验
	resolved, err = ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID, FromEmail: "billing@startup.io", ReplyTo: "Ops <Ops@Startup.IO>"})
	if err != nil {
		t.Fatalf("显式 ReplyTo 解析失败: %v", err)
	}
	if resolved.ReplyTo != "ops@startup.io" {
		t.Fatalf("显式 ReplyTo 应归一化为小写地址，实际: %q", resolved.ReplyTo)
	}
	if _, err := ResolveOutboundIdentity(acc, SendMailInput{AccountID: acc.ID, ReplyTo: "bad\r\nBcc: x@y.com"}); err == nil {
		t.Fatalf("含换行的 ReplyTo 应被拒绝")
	}
}

func TestUpdateAccountSMTPPasswordClearingSafety(t *testing.T) {
	st := createIsolatedTestStore(t)

	// 1. 密码认证账号仅修改 SMTP 主机/用户名而未提供新密码时必须报错且不落库
	pwdAcc, err := st.CreateAccount(store.AccountInput{
		Email:        "pwd@example.com",
		DisplayName:  "Pwd User",
		Provider:     "custom",
		IMAPHost:     "imap.example.com",
		IMAPPort:     993,
		SMTPHost:     "smtp.old.example",
		SMTPPort:     465,
		SMTPUsername: "old-smtp-user",
		Password:     "old-secret",
		ProxyMode:    "direct",
	})
	if err != nil {
		t.Fatalf("创建密码账号失败: %v", err)
	}
	if _, err := st.UpdateAccount(pwdAcc.ID, store.AccountInput{
		Email:        "pwd@example.com",
		DisplayName:  "Pwd User",
		Provider:     "custom",
		IMAPHost:     "imap.example.com",
		IMAPPort:     993,
		SMTPHost:     "smtp.new.example",
		SMTPPort:     465,
		SMTPUsername: "old-smtp-user",
		ProxyMode:    "direct",
	}); err == nil || !strings.Contains(err.Error(), "请重新输入邮箱密码") {
		t.Fatalf("修改 SMTPHost 未提供新密码应报错，实际: %v", err)
	}
	if _, err := st.UpdateAccount(pwdAcc.ID, store.AccountInput{
		Email:        "pwd@example.com",
		DisplayName:  "Pwd User",
		Provider:     "custom",
		IMAPHost:     "imap.example.com",
		IMAPPort:     993,
		SMTPHost:     "smtp.old.example",
		SMTPPort:     465,
		SMTPUsername: "new-smtp-user",
		ProxyMode:    "direct",
	}); err == nil || !strings.Contains(err.Error(), "请重新输入邮箱密码") {
		t.Fatalf("修改 SMTPUsername 未提供新密码应报错，实际: %v", err)
	}
	unchanged, err := st.GetAccount(pwdAcc.ID)
	if err != nil {
		t.Fatal(err)
	}
	if unchanged.SMTPHost != "smtp.old.example" || unchanged.SMTPUsername != "old-smtp-user" {
		t.Fatalf("失败更新不应改写账号字段: host=%q user=%q", unchanged.SMTPHost, unchanged.SMTPUsername)
	}
	if pwd, dErr := st.DecryptAccountPassword(unchanged); dErr != nil || pwd != "old-secret" {
		t.Fatalf("失败更新后原密码应保持不变: pwd=%q err=%v", pwd, dErr)
	}

	// 提供新密码时允许变更 SMTP 主机与用户名
	updatedPwd, err := st.UpdateAccount(pwdAcc.ID, store.AccountInput{
		Email:        "pwd@example.com",
		DisplayName:  "Pwd User",
		Provider:     "custom",
		IMAPHost:     "imap.example.com",
		IMAPPort:     993,
		SMTPHost:     "smtp.new.example",
		SMTPPort:     587,
		SMTPUsername: "new-smtp-user",
		Password:     "new-secret",
		ProxyMode:    "direct",
	})
	if err != nil {
		t.Fatalf("携带新密码的更新应成功: %v", err)
	}
	if updatedPwd.SMTPHost != "smtp.new.example" || updatedPwd.SMTPUsername != "new-smtp-user" {
		t.Fatalf("更新后的 SMTP 配置不符: %+v", updatedPwd)
	}
	if pwd, dErr := st.DecryptAccountPassword(updatedPwd); dErr != nil || pwd != "new-secret" {
		t.Fatalf("新密码解密不符: pwd=%q err=%v", pwd, dErr)
	}

	// 2. OAuth2 账号修改 SMTP 主机/用户名且未提供新密码时：允许保存并强制清空旧 SMTP 密码，OAuth 凭证保持完整
	oauthAcc, err := st.CreateAccount(store.AccountInput{
		Email:             "oauth@outlook.com",
		DisplayName:       "OAuth User",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		SMTPHost:          "smtp.old.example",
		SMTPPort:          587,
		SMTPUsername:      "legacy-user",
		Password:          "legacy-smtp-secret",
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     "11111111-2222-3333-4444-555555555555",
		OAuthRefreshToken: "refresh-token-v1",
		OAuthScope:        "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access",
		ProxyMode:         "direct",
	})
	if err != nil {
		t.Fatalf("创建 OAuth2 账号失败: %v", err)
	}
	if !oauthAcc.HasPassword {
		t.Fatalf("OAuth2 账号初始应携带旧 SMTP 密码")
	}
	if pwd, dErr := st.DecryptAccountPassword(oauthAcc); dErr != nil || pwd != "legacy-smtp-secret" {
		t.Fatalf("初始旧 SMTP 密码解密不符: pwd=%q err=%v", pwd, dErr)
	}

	// 仅修改 SMTP 端口不清空旧 SMTP 密码
	portOnly, err := st.UpdateAccount(oauthAcc.ID, store.AccountInput{
		Email:        oauthAcc.Email,
		DisplayName:  oauthAcc.DisplayName,
		Provider:     "outlook",
		IMAPHost:     "outlook.office365.com",
		IMAPPort:     993,
		SMTPHost:     "smtp.old.example",
		SMTPPort:     465,
		SMTPUsername: "legacy-user",
		ProxyMode:    "direct",
	})
	if err != nil {
		t.Fatalf("仅改端口应成功: %v", err)
	}
	if pwd, dErr := st.DecryptAccountPassword(portOnly); dErr != nil || pwd != "legacy-smtp-secret" {
		t.Fatalf("仅改端口不应清空 SMTP 密码: pwd=%q err=%v", pwd, dErr)
	}

	updatedOAuth, err := st.UpdateAccount(oauthAcc.ID, store.AccountInput{
		Email:        oauthAcc.Email,
		DisplayName:  oauthAcc.DisplayName,
		Provider:     "outlook",
		IMAPHost:     "outlook.office365.com",
		IMAPPort:     993,
		SMTPHost:     "smtp.resend.com",
		SMTPPort:     465,
		SMTPUsername: "resend",
		ProxyMode:    "direct",
	})
	if err != nil {
		t.Fatalf("OAuth2 账号变更 SMTP 配置应允许保存并清理旧密码: %v", err)
	}
	if updatedOAuth.EncryptedPassword != "" || updatedOAuth.HasPassword {
		t.Fatalf("OAuth2 账号变更 SMTP 配置后应清空旧 SMTP 密码，has_password=%v", updatedOAuth.HasPassword)
	}
	if _, dErr := st.DecryptAccountPassword(updatedOAuth); dErr == nil {
		t.Fatalf("清空旧 SMTP 密码后 DecryptAccountPassword 应返回错误")
	}
	if updatedOAuth.SMTPHost != "smtp.resend.com" || updatedOAuth.SMTPUsername != "resend" {
		t.Fatalf("更新后的 SMTP 配置不符: host=%q user=%q", updatedOAuth.SMTPHost, updatedOAuth.SMTPUsername)
	}
	oauthCred, err := st.DecryptAccountOAuth(updatedOAuth)
	if err != nil {
		t.Fatalf("OAuth 凭证应保持可解密: %v", err)
	}
	if oauthCred.RefreshToken != "refresh-token-v1" {
		t.Fatalf("OAuth RefreshToken 不应被 SMTP 密码清理影响: %q", oauthCred.RefreshToken)
	}
}

func TestBackupExportImportPreservesSMTPUsernameAndIdentities(t *testing.T) {
	src := createIsolatedTestStore(t)
	disabled := false
	catchall := "@startup.io"
	srcAcc, err := src.CreateAccount(store.AccountInput{
		Email:          "founder@startup.io",
		DisplayName:    "Founder",
		Provider:       "custom",
		IMAPHost:       "imap.startup.io",
		IMAPPort:       993,
		SMTPHost:       "smtp.resend.com",
		SMTPPort:       465,
		SMTPUsername:   "resend",
		CatchallDomain: &catchall,
		Password:       "backup-secret-pass",
		ProxyMode:      "direct",
		Enabled:        &disabled,
	})
	if err != nil {
		t.Fatalf("创建源账号失败: %v", err)
	}
	sort1 := 1
	sort2 := 2
	if _, err := src.CreateAccountIdentity(srcAcc.ID, store.AccountIdentityInput{
		Email:       "sales@startup.io",
		DisplayName: "Sales Team",
		ReplyTo:     "Support@Startup.io",
		Signature:   "Best regards,\nSales Team",
		IsDefault:   false,
		SortOrder:   &sort2,
	}); err != nil {
		t.Fatalf("创建别名身份 1 失败: %v", err)
	}
	if _, err := src.CreateAccountIdentity(srcAcc.ID, store.AccountIdentityInput{
		Email:       "hello@startup.io",
		DisplayName: "Hello Desk",
		ReplyTo:     "",
		Signature:   "Cheers,\nHello Desk",
		IsDefault:   true,
		SortOrder:   &sort1,
	}); err != nil {
		t.Fatalf("创建别名身份 2 失败: %v", err)
	}
	origIdentities, err := src.ListAccountIdentities(srcAcc.ID)
	if err != nil {
		t.Fatalf("读取源身份列表失败: %v", err)
	}
	if len(origIdentities) != 2 {
		t.Fatalf("源账号身份数量不符: %d", len(origIdentities))
	}

	const pass = "StrongPass#2026"
	envelope, summary, err := src.ExportEncryptedBackup(pass, "v1.4.0-m3", nil)
	if err != nil {
		t.Fatalf("ExportEncryptedBackup 失败: %v", err)
	}
	if summary.AccountCount != 1 {
		t.Fatalf("导出账号数量不符: %+v", summary)
	}

	dst := createIsolatedTestStore(t)
	imported, err := dst.ImportEncryptedBackup(envelope, pass, store.BackupImportOptions{
		ConflictMode:     store.BackupConflictSkip,
		IncludeTGFolders: false,
	})
	if err != nil {
		t.Fatalf("ImportEncryptedBackup 失败: %v", err)
	}
	if imported.CreatedCount != 1 || imported.FailedCount != 0 || imported.SkippedCount != 0 {
		t.Fatalf("导入结果不符: %+v", imported)
	}

	accounts, err := dst.ListAccounts()
	if err != nil || len(accounts) != 1 {
		t.Fatalf("导入后账号列表不符: len=%d err=%v", len(accounts), err)
	}
	gotAcc, err := dst.GetAccount(accounts[0].ID)
	if err != nil {
		t.Fatalf("读取导入账号失败: %v", err)
	}
	if gotAcc.SMTPUsername != "resend" {
		t.Fatalf("SMTPUsername 未完整还原: got %q want %q", gotAcc.SMTPUsername, "resend")
	}
	if !gotAcc.HasPassword {
		t.Fatalf("导入账号应保留密码密文")
	}
	if pwd, dErr := dst.DecryptAccountPassword(gotAcc); dErr != nil || pwd != "backup-secret-pass" {
		t.Fatalf("导入账号密码解密不符: pwd=%q err=%v", pwd, dErr)
	}
	if gotAcc.CatchallDomain != "startup.io" {
		t.Fatalf("CatchallDomain 未完整还原: got %q", gotAcc.CatchallDomain)
	}

	gotIdentities, err := dst.ListAccountIdentities(gotAcc.ID)
	if err != nil {
		t.Fatalf("读取导入身份列表失败: %v", err)
	}
	if len(gotIdentities) != len(origIdentities) {
		t.Fatalf("导入身份数量不符: got %d want %d", len(gotIdentities), len(origIdentities))
	}
	type identityKey struct {
		email       string
		displayName string
		replyTo     string
		signature   string
		isDefault   bool
		sortOrder   int
	}
	toKey := func(it store.AccountIdentity) identityKey {
		return identityKey{it.Email, it.DisplayName, it.ReplyTo, it.Signature, it.IsDefault, it.SortOrder}
	}
	gotMap := make(map[string]identityKey, len(gotIdentities))
	for _, it := range gotIdentities {
		gotMap[it.Email] = toKey(it)
		if it.AccountID != gotAcc.ID {
			t.Fatalf("导入身份 account_id 不符: got %d want %d", it.AccountID, gotAcc.ID)
		}
		if it.CreatedAt.IsZero() {
			t.Fatalf("导入身份缺少 CreatedAt: %+v", it)
		}
	}
	for _, want := range origIdentities {
		got, ok := gotMap[want.Email]
		if !ok {
			t.Fatalf("导入后缺少身份 %q", want.Email)
		}
		if got != toKey(want) {
			t.Fatalf("身份 %q 还原不一致:\n got: %+v\nwant: %+v", want.Email, got, toKey(want))
		}
	}
	defaultCount := 0
	for _, it := range gotIdentities {
		if it.IsDefault {
			defaultCount++
		}
	}
	if defaultCount != 1 {
		t.Fatalf("导入后默认身份数量应为 1，实际: %d", defaultCount)
	}
}