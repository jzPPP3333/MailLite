package server

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapserver"
	"github.com/emersion/go-imap/v2/imapserver/imapmemserver"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/store"
)

type testIMAPLiteral struct {
	*bytes.Reader
}

func (r *testIMAPLiteral) Size() int64 {
	return r.Reader.Size()
}

func newTestLoopbackTLSConfig(t *testing.T) (*tls.Config, *x509.CertPool) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("生成测试 TLS 私钥失败: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2001),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    time.Now().Add(-1 * time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames:     []string{"localhost"},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("签发测试 TLS 证书失败: %v", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("解析测试 TLS 证书失败: %v", err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	srvCfg := &tls.Config{
		Certificates: []tls.Certificate{{
			Certificate: [][]byte{der},
			PrivateKey:  priv,
		}},
		MinVersion: tls.VersionTLS12,
	}
	return srvCfg, pool
}

// startTLSIMAPStub 启动本地隐式 TLS IMAP 桩（imapmemserver），并注入测试根证书池
func startTLSIMAPStub(t *testing.T, listenAddr string, users map[string]string) (map[string]*imapmemserver.User, int) {
	t.Helper()
	srvCfg, pool := newTestLoopbackTLSConfig(t)
	restoreCAs := mail.SetIMAPTLSRootCAsForTest(pool)
	t.Cleanup(restoreCAs)
	ln, err := tls.Listen("tcp", listenAddr, srvCfg)
	if err != nil {
		t.Fatalf("监听本地 TLS IMAP 桩 %s 失败: %v", listenAddr, err)
	}
	return serveIMAPStub(t, ln, srvCfg, nil, users)
}

// startStartTLSIMAPStub 启动本地 STARTTLS IMAP 桩（127.0.0.1:1143 等显式加密升级端口）
func startStartTLSIMAPStub(t *testing.T, listenAddr string, users map[string]string) (map[string]*imapmemserver.User, int) {
	t.Helper()
	srvCfg, pool := newTestLoopbackTLSConfig(t)
	restoreCAs := mail.SetIMAPTLSRootCAsForTest(pool)
	t.Cleanup(restoreCAs)
	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		t.Fatalf("监听本地 STARTTLS IMAP 桩 %s 失败: %v", listenAddr, err)
	}
	return serveIMAPStub(t, ln, srvCfg, srvCfg, users)
}

func serveIMAPStub(t *testing.T, ln net.Listener, srvCfg, startTLSCfg *tls.Config, users map[string]string) (map[string]*imapmemserver.User, int) {
	t.Helper()
	_ = srvCfg
	mem := imapmemserver.New()
	userMap := make(map[string]*imapmemserver.User, len(users))
	for username, password := range users {
		u := imapmemserver.NewUser(username, password)
		if err := u.Create("INBOX", nil); err != nil {
			t.Fatalf("创建测试邮箱 %s 失败: %v", username, err)
		}
		mem.AddUser(u)
		userMap[username] = u
	}

	srv := imapserver.New(&imapserver.Options{
		NewSession: func(_ *imapserver.Conn) (imapserver.Session, *imapserver.GreetingData, error) {
			return mem.NewSession(), nil, nil
		},
		InsecureAuth: true,
		TLSConfig:    startTLSCfg,
	})
	go func() {
		_ = srv.Serve(ln)
	}()
	t.Cleanup(func() {
		_ = srv.Close()
	})
	addr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		t.Fatalf("无法获取测试 IMAP 监听端口")
	}
	return userMap, addr.Port
}

func TestSecretBytesAndSanitizeSensitiveError(t *testing.T) {
	secret := mail.SecretBytes([]byte("super-secret-password-123"))
	if got := secret.String(); got != "[REDACTED]" {
		t.Fatalf("SecretBytes.String() = %q, want [REDACTED]", got)
	}
	if got := secret.GoString(); got != "[REDACTED]" {
		t.Fatalf("SecretBytes.GoString() = %q, want [REDACTED]", got)
	}
	if got := secret.LogValue().String(); got != "[REDACTED]" {
		t.Fatalf("SecretBytes.LogValue() = %q, want [REDACTED]", got)
	}
	if got := fmt.Sprintf("%s %v %#v", secret, secret, secret); strings.Contains(got, "super-secret") || !strings.Contains(got, "[REDACTED]") {
		t.Fatalf("SecretBytes 格式化泄漏明文: %q", got)
	}
	if b, err := json.Marshal(secret); err != nil || string(b) != `"[REDACTED]"` {
		t.Fatalf("SecretBytes.MarshalJSON() = %q, err=%v", string(b), err)
	}
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logBuf, nil))
	logger.Info("auth", "secret", secret)
	if strings.Contains(logBuf.String(), "super-secret") || !strings.Contains(logBuf.String(), "[REDACTED]") {
		t.Fatalf("SecretBytes slog 泄漏明文: %s", logBuf.String())
	}
	if secret.UnsafeString() != "super-secret-password-123" {
		t.Fatalf("SecretBytes.UnsafeString() 返回内容异常")
	}
	secret.Wipe()
	for i, b := range secret {
		if b != 0 {
			t.Fatalf("SecretBytes.Wipe() 第 %d 字节未清零: %d", i, b)
		}
	}

	jwt := "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl"
	msRefresh := "M.C501_BAY.0.U.-CgAAAAsecretToken1234567890"
	legacyRefresh := "0.AYAAAAsecretLegacyRefreshToken1234567890"
	googleRefresh := "1//0gGoogleSecretRefreshToken1234567890"
	googleSecret := "GOCSPX-GoogleClientSecret123456"
	innerErr := fmt.Errorf(
		"token endpoint failed: refresh_token=%s&client_secret=%s Authorization: Bearer %s extra %s %s %s",
		msRefresh, googleSecret, jwt, legacyRefresh, googleRefresh, googleSecret,
	)
	urlErr := &url.Error{
		Op:  "Post",
		URL: "https://login.microsoftonline.com/common/oauth2/v2.0/token?refresh_token=" + msRefresh + "&client_secret=" + googleSecret,
		Err: innerErr,
	}
	sanitized := mail.SanitizeSensitiveError(fmt.Errorf("换票失败: %w", urlErr))
	for _, leaked := range []string{
		msRefresh, legacyRefresh, googleRefresh, googleSecret, jwt,
		"login.microsoftonline.com/common/oauth2",
		"refresh_token=" + msRefresh,
	} {
		if strings.Contains(sanitized, leaked) {
			t.Fatalf("SanitizeSensitiveError 泄漏敏感片段 %q: %s", leaked, sanitized)
		}
	}
	if !strings.Contains(sanitized, "[REDACTED]") {
		t.Fatalf("SanitizeSensitiveError 未输出 [REDACTED]: %s", sanitized)
	}
	if got := mail.SanitizeSensitiveError(nil); got != "" {
		t.Fatalf("SanitizeSensitiveError(nil) = %q, want empty", got)
	}
}

func TestEphemeralPreviewZeroDiskAndReadOnlyIMAP(t *testing.T) {
	srv, ts, st := setupOAuthServerTest(t)

	userMap, _ := startStartTLSIMAPStub(t, "127.0.0.1:1143", map[string]string{
		"user@proton.me": "pass123456",
	})
	user := userMap["user@proton.me"]

	longBody := "Your verification code is 839201. Verify: https://example.com/verify?token=abc123 " +
		strings.Repeat("LONG-BODY-SEGMENT-", 6000)
	rawMsg := []byte(
		"From: Sender Name <sender@example.com>\r\n" +
			"To: user@proton.me\r\n" +
			"Subject: Account verification code\r\n" +
			"Date: Mon, 21 Dec 2026 10:00:00 +0800\r\n" +
			"MIME-Version: 1.0\r\n" +
			"Content-Type: multipart/mixed; boundary=\"b1\"\r\n" +
			"\r\n" +
			"--b1\r\n" +
			"Content-Type: multipart/alternative; boundary=\"b2\"\r\n" +
			"\r\n" +
			"--b2\r\n" +
			"Content-Type: text/plain; charset=utf-8\r\n" +
			"Content-Transfer-Encoding: 8bit\r\n" +
			"\r\n" +
			longBody + "\r\n" +
			"--b2\r\n" +
			"Content-Type: text/html; charset=utf-8\r\n" +
			"Content-Transfer-Encoding: 8bit\r\n" +
			"\r\n" +
			"<html><body><p>Your verification code is <b>839201</b>.</p>" +
			"<a href=\"https://example.com/verify?token=abc123\">Verify</a></body></html>\r\n" +
			"--b2--\r\n" +
			"--b1\r\n" +
			"Content-Type: application/octet-stream; name=\"report.bin\"\r\n" +
			"Content-Transfer-Encoding: base64\r\n" +
			"Content-Disposition: attachment; filename=\"report.bin\"\r\n" +
			"\r\n" +
			"AQIDBAUG\r\n" +
			"--b1--\r\n",
	)
	if _, err := user.Append("INBOX", &testIMAPLiteral{bytes.NewReader(rawMsg)}, &imap.AppendOptions{Time: time.Now().Add(-time.Minute)}); err != nil {
		t.Fatalf("写入测试邮件失败: %v", err)
	}

	// 预热 SQLite 读路径（避免 WAL/SHM 首次惰性创建干扰文件计数），确保零落盘断言严格成立
	_, _ = st.GetSettings()
	filesBefore := countFilesRecursive(t, srv.cfg.DataDir) + countFilesRecursive(t, srv.cfg.AttachmentsDir())
	accountsBefore, _ := st.ListAccounts()

	statusBefore, err := user.Status("INBOX", &imap.StatusOptions{NumUnseen: true})
	if err != nil || statusBefore.NumUnseen == nil || *statusBefore.NumUnseen != 1 {
		t.Fatalf("初始未读状态异常: status=%+v err=%v", statusBefore, err)
	}

	reqBody, _ := json.Marshal(map[string]any{
		"lines":             "user@proton.me----pass123456----direct",
		"per_account_limit": 5,
	})
	resp, err := http.Post(ts.URL+"/api/ephemeral/preview", "application/json", bytes.NewReader(reqBody))
	if err != nil {
		t.Fatalf("调用无痕快查接口失败: %v", err)
	}
	defer resp.Body.Close()
	rawResp, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("无痕快查 HTTP 状态 = %d, body=%s", resp.StatusCode, string(rawResp))
	}
	var out EphemeralPreviewResponse
	if err := json.Unmarshal(rawResp, &out); err != nil {
		t.Fatalf("解析无痕快查响应失败: %v body=%s", err, string(rawResp))
	}
	if out.Total != 1 || out.SuccessCount != 1 || out.FailedCount != 0 || len(out.Results) != 1 {
		t.Fatalf("无痕快查汇总异常: %s", string(rawResp))
	}
	acc := out.Results[0]
	if !acc.Success || acc.TransportUsed != "imap_tls" || acc.InboxTotal != 1 {
		t.Fatalf("账号快查结果异常: %+v", acc)
	}
	if len(acc.Messages) != 1 {
		t.Fatalf("期望 1 封邮件，got %d", len(acc.Messages))
	}
	msg := acc.Messages[0]
	if msg.Subject != "Account verification code" || msg.FromAddress != "sender@example.com" || msg.ToAddress != "user@proton.me" {
		t.Fatalf("邮件头字段解析异常: %+v", msg)
	}
	if msg.OTPCode != "839201" {
		t.Fatalf("OTP 提取异常: got %q", msg.OTPCode)
	}
	if msg.VerifyURL != "https://example.com/verify?token=abc123" {
		t.Fatalf("验证链接提取异常: got %q", msg.VerifyURL)
	}
	if !msg.HasAttachments || len(msg.AttachmentNames) != 1 || msg.AttachmentNames[0] != "report.bin" {
		t.Fatalf("附件元数据异常: %+v", msg)
	}
	if len(msg.TextBody) > 64*1024 {
		t.Fatalf("正文未截断至 64KiB: %d", len(msg.TextBody))
	}
	if !strings.Contains(msg.TextBody, "839201") || msg.IsRead {
		t.Fatalf("正文内容或未读标记异常: isRead=%v len=%d", msg.IsRead, len(msg.TextBody))
	}

	filesAfter := countFilesRecursive(t, srv.cfg.DataDir) + countFilesRecursive(t, srv.cfg.AttachmentsDir())
	if filesAfter != filesBefore {
		t.Fatalf("无痕快查发生了落盘: before=%d after=%d", filesBefore, filesAfter)
	}
	accountsAfter, _ := st.ListAccounts()
	if len(accountsAfter) != len(accountsBefore) {
		t.Fatalf("无痕快查写入了账号记录: before=%d after=%d", len(accountsBefore), len(accountsAfter))
	}
	if maxID, err := st.MaxMessageID(); err != nil || maxID != 0 {
		t.Fatalf("无痕快查写入了邮件记录: maxID=%d err=%v", maxID, err)
	}
	statusAfter, err := user.Status("INBOX", &imap.StatusOptions{NumUnseen: true})
	if err != nil || statusAfter.NumUnseen == nil || *statusAfter.NumUnseen != 1 {
		t.Fatalf("无痕快查修改了远端 \\Seen 状态: status=%+v err=%v", statusAfter, err)
	}
}

func TestBatchTestStaggeredRateLimit(t *testing.T) {
	srv, ts, st := setupOAuthServerTest(t)
	_ = srv

	emails := []string{"stagger1@test.local", "stagger2@test.local", "stagger3@test.local"}
	users := make(map[string]string, len(emails))
	for _, email := range emails {
		users[email] = "pass123456"
	}
	_, port := startTLSIMAPStub(t, "127.0.0.1:0", users)

	ids := make([]int64, 0, len(emails))
	for _, email := range emails {
		acc, err := st.CreateAccount(store.AccountInput{
			Email:     email,
			Provider:  "custom",
			IMAPHost:  "127.0.0.1",
			IMAPPort:  port,
			AuthType:  store.AuthTypePassword,
			Password:  "pass123456",
			ProxyMode: "direct",
		})
		if err != nil {
			t.Fatalf("创建测试账号 %s 失败: %v", email, err)
		}
		ids = append(ids, acc.ID)
	}

	reqBody, _ := json.Marshal(map[string]any{"account_ids": ids})
	start := time.Now()
	resp, err := http.Post(ts.URL+"/api/accounts/batch-test", "application/json", bytes.NewReader(reqBody))
	if err != nil {
		t.Fatalf("调用批量验活接口失败: %v", err)
	}
	defer resp.Body.Close()
	rawResp, _ := io.ReadAll(resp.Body)
	elapsed := time.Since(start)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("批量验活 HTTP 状态 = %d, body=%s", resp.StatusCode, string(rawResp))
	}
	if elapsed < 450*time.Millisecond {
		t.Fatalf("同 host/proxy 3 个探活未受 250ms 节流: elapsed=%v", elapsed)
	}
	var out BatchTestResponse
	if err := json.Unmarshal(rawResp, &out); err != nil {
		t.Fatalf("解析批量验活响应失败: %v body=%s", err, string(rawResp))
	}
	if out.Total != 3 || out.SuccessCount != 3 || out.FailedCount != 0 || len(out.Results) != 3 {
		t.Fatalf("批量验活汇总异常: %s", string(rawResp))
	}
	for i, item := range out.Results {
		if !item.Success || item.TransportUsed != "imap_tls" || item.Email != emails[i] || item.MessageCount != 0 {
			t.Fatalf("批量验活第 %d 项异常: %+v", i, item)
		}
	}
}

func TestEphemeralPreviewSingleConcurrencyGate(t *testing.T) {
	srv, ts, _ := setupOAuthServerTest(t)

	if !srv.ephemeralSem.TryAcquire(1) {
		t.Fatalf("测试前置占用无痕快查门控失败")
	}
	body := []byte(`{"lines":"gate@proton.me----pass----direct","per_account_limit":5}`)
	resp1, err := http.Post(ts.URL+"/api/ephemeral/preview", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("门控占用时调用失败: %v", err)
	}
	raw1, _ := io.ReadAll(resp1.Body)
	resp1.Body.Close()
	if resp1.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("并发门控应返回 429，got %d body=%s", resp1.StatusCode, string(raw1))
	}

	srv.ephemeralSem.Release(1)
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, ts.URL+"/api/ephemeral/preview", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("构造请求失败: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp2, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("释放门控后调用失败: %v", err)
	}
	raw2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("释放门控后应恢复 200，got %d body=%s", resp2.StatusCode, string(raw2))
	}
	var out EphemeralPreviewResponse
	if err := json.Unmarshal(raw2, &out); err != nil {
		t.Fatalf("解析响应失败: %v body=%s", err, string(raw2))
	}
	if out.Total != 1 {
		t.Fatalf("释放门控后响应条数异常: %s", string(raw2))
	}
	var leakedErr error
	if out.Results[0].Error != "" {
		leakedErr = errors.New(out.Results[0].Error)
	}
	if leakedErr != nil && (strings.Contains(leakedErr.Error(), "pass") && !strings.Contains(leakedErr.Error(), "password")) {
		t.Fatalf("错误信息不应包含行内明文密码: %s", leakedErr.Error())
	}
}

func countFilesRecursive(t *testing.T, root string) int {
	t.Helper()
	if strings.TrimSpace(root) == "" {
		return 0
	}
	if _, err := os.Stat(root); os.IsNotExist(err) {
		return 0
	}
	count := 0
	err := filepath.WalkDir(root, func(_ string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if os.IsNotExist(walkErr) {
				return nil
			}
			return walkErr
		}
		if !d.IsDir() {
			count++
		}
		return nil
	})
	if err != nil {
		t.Fatalf("统计目录文件数失败 %s: %v", root, err)
	}
	return count
}
