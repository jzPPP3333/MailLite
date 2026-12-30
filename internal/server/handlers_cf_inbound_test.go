package server

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

type cfInboundTestEnv struct {
	ts     *httptest.Server
	st     *store.Store
	mgr    *mail.Manager
	srv    *Server
	dbPath string
	dir    string
}

func newCFInboundTestEnv(t *testing.T) *cfInboundTestEnv {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18888,
		DataDir:    dir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs 失败: %v", err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	dbPath := filepath.Join(dir, "mailbox.db")
	st, err := store.Open(dbPath, vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(func() {
		ts.Close()
		mgr.Stop()
		_ = st.Close()
	})
	return &cfInboundTestEnv{ts: ts, st: st, mgr: mgr, srv: srv, dbPath: dbPath, dir: dir}
}

func (e *cfInboundTestEnv) rotateSecret(t *testing.T) string {
	t.Helper()
	resp, err := http.Post(e.ts.URL+"/api/settings/cf-inbound/rotate-secret", "application/json", nil)
	if err != nil {
		t.Fatalf("轮换密钥请求失败: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("轮换密钥状态码 = %d, body = %s", resp.StatusCode, string(body))
	}
	var out struct {
		OK      bool   `json:"ok"`
		Secret  string `json:"secret"`
		HasFlag bool   `json:"has_cf_inbound_secret"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("解析轮换密钥响应失败: %v", err)
	}
	if !out.OK || !out.HasFlag || len(out.Secret) != 64 {
		t.Fatalf("轮换密钥响应异常: %+v", out)
	}
	if _, err := hex.DecodeString(out.Secret); err != nil {
		t.Fatalf("密钥不是合法十六进制: %v", err)
	}
	return out.Secret
}

func (e *cfInboundTestEnv) bindAccount(t *testing.T, email, display string) (int64, map[string]any) {
	t.Helper()
	payload := map[string]string{"email": email}
	if display != "" {
		payload["display_name"] = display
	}
	raw, _ := json.Marshal(payload)
	resp, err := http.Post(e.ts.URL+"/api/settings/cf-inbound/account", "application/json", bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("绑定入站账号请求失败: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("绑定入站账号状态码 = %d, body = %s", resp.StatusCode, string(body))
	}
	var out struct {
		OK      bool           `json:"ok"`
		Account map[string]any `json:"account"`
		ID      int64          `json:"cf_inbound_account_id"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("解析绑定账号响应失败: %v", err)
	}
	if !out.OK || out.ID <= 0 || out.Account == nil {
		t.Fatalf("绑定账号响应异常: %s", string(body))
	}
	return out.ID, out.Account
}

func (e *cfInboundTestEnv) enableCFInbound(t *testing.T) {
	t.Helper()
	raw := []byte(`{"cf_inbound_enabled":true}`)
	req, _ := http.NewRequest(http.MethodPut, e.ts.URL+"/api/settings", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("启用 CF 入站请求失败: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("启用 CF 入站状态码 = %d, body = %s", resp.StatusCode, string(body))
	}
	cfg, err := e.st.GetSettings()
	if err != nil {
		t.Fatalf("读取设置失败: %v", err)
	}
	if !cfg.CFInboundEnabled {
		t.Fatalf("CFInboundEnabled 未开启")
	}
}

func signCFInboundTest(secret string, timestamp int64, rawBody []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	tsStr := strconv.FormatInt(timestamp, 10)
	mac.Write([]byte(tsStr + "."))
	mac.Write(rawBody)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

func cfInboundPost(t *testing.T, url, secret string, ts time.Time, rcpt, mailFrom string, body []byte) (*http.Response, []byte) {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		t.Fatalf("构造请求失败: %v", err)
	}
	tsStr := strconv.FormatInt(ts.Unix(), 10)
	req.Header.Set("Content-Type", "message/rfc822")
	req.Header.Set("X-MailLite-Timestamp", tsStr)
	req.Header.Set("X-MailLite-Signature", signCFInboundTest(secret, ts.Unix(), body))
	if rcpt != "" {
		req.Header.Set("X-MailLite-Rcpt-To", rcpt)
	}
	if mailFrom != "" {
		req.Header.Set("X-MailLite-Mail-From", mailFrom)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("发送入站请求失败: %v", err)
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(resp.Body)
	return resp, respBody
}

func cfInboundPostRawSig(t *testing.T, url, secret string, ts time.Time, signature, rcpt, mailFrom string, body []byte) (*http.Response, []byte) {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		t.Fatalf("构造请求失败: %v", err)
	}
	req.Header.Set("Content-Type", "message/rfc822")
	req.Header.Set("X-MailLite-Timestamp", strconv.FormatInt(ts.Unix(), 10))
	req.Header.Set("X-MailLite-Signature", signature)
	if rcpt != "" {
		req.Header.Set("X-MailLite-Rcpt-To", rcpt)
	}
	if mailFrom != "" {
		req.Header.Set("X-MailLite-Mail-From", mailFrom)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("发送入站请求失败: %v", err)
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(resp.Body)
	return resp, respBody
}

func buildTestRawMail(messageID, subject, body string, extraHeaders ...string) []byte {
	var b strings.Builder
	b.WriteString("From: GitHub Security <noreply@github.com>\r\n")
	b.WriteString("To: catchall@example.com\r\n")
	b.WriteString("Delivered-To: catchall@example.com\r\n")
	b.WriteString("Subject: " + subject + "\r\n")
	b.WriteString("Message-ID: <" + messageID + ">\r\n")
	b.WriteString("Date: Wed, 30 Dec 2026 10:00:00 +0800\r\n")
	for _, h := range extraHeaders {
		b.WriteString(h + "\r\n")
	}
	b.WriteString("MIME-Version: 1.0\r\n")
	b.WriteString("Content-Type: text/plain; charset=utf-8\r\n")
	b.WriteString("Content-Transfer-Encoding: 8bit\r\n")
	b.WriteString("\r\n")
	b.WriteString(body)
	return []byte(b.String())
}

func buildCFInboundRawMailWithAttachment(messageID, subject, filename string, content []byte) []byte {
	const boundary = "maillite-cf-test-boundary"
	var b strings.Builder
	b.WriteString("From: Sender <sender@example.com>\r\n")
	b.WriteString("To: catchall@example.com\r\n")
	b.WriteString("Delivered-To: catchall@example.com\r\n")
	b.WriteString("Subject: " + subject + "\r\n")
	b.WriteString("Message-ID: <" + messageID + ">\r\n")
	b.WriteString("Date: Wed, 30 Dec 2026 10:00:00 +0800\r\n")
	b.WriteString("MIME-Version: 1.0\r\n")
	b.WriteString("Content-Type: multipart/mixed; boundary=\"" + boundary + "\"\r\n")
	b.WriteString("\r\n")
	b.WriteString("--" + boundary + "\r\n")
	b.WriteString("Content-Type: text/plain; charset=utf-8\r\n")
	b.WriteString("\r\n")
	b.WriteString("Attachment test body.\r\n")
	b.WriteString("--" + boundary + "\r\n")
	b.WriteString("Content-Type: application/octet-stream\r\n")
	b.WriteString("Content-Transfer-Encoding: base64\r\n")
	b.WriteString("Content-Disposition: attachment; filename=\"" + filename + "\"\r\n")
	b.WriteString("\r\n")
	b.WriteString(base64.StdEncoding.EncodeToString(content))
	b.WriteString("\r\n--" + boundary + "--\r\n")
	return []byte(b.String())
}

func parseCFInboundResponse(t *testing.T, body []byte) (int64, bool) {
	t.Helper()
	var out struct {
		OK        bool  `json:"ok"`
		MessageID int64 `json:"message_id"`
		Duplicate bool  `json:"duplicate"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("解析入站响应失败: %v body=%s", err, string(body))
	}
	return out.MessageID, out.Duplicate
}

func TestCFInboundDisabledReturns403(t *testing.T) {
	env := newCFInboundTestEnv(t)
	raw := buildTestRawMail("disabled@example.com", "Test", "hello")
	resp, body := cfInboundPost(t, env.ts.URL+"/api/v1/inbound/cf-email", "unused-secret", time.Now(), "catchall@example.com", "sender@example.com", raw)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("未启用时应返回 403，实际 %d body=%s", resp.StatusCode, string(body))
	}
}

func TestCFInboundSignatureAndTimestampRejection(t *testing.T) {
	env := newCFInboundTestEnv(t)
	secret := env.rotateSecret(t)
	env.bindAccount(t, "catchall@example.com", "")
	env.enableCFInbound(t)
	url := env.ts.URL + "/api/v1/inbound/cf-email"
	now := time.Now()

	// 1. 签名后篡改一个字节必须返回 401
	raw := buildTestRawMail("tamper@example.com", "Security code", "Your verification code is 112233.")
	tampered := append([]byte(nil), raw...)
	tampered[len(tampered)-2] ^= 0x01
	sigForOriginal := signCFInboundTest(secret, now.Unix(), raw)
	resp, body := cfInboundPostRawSig(t, url, secret, now, sigForOriginal, "catchall@example.com", "sender@example.com", tampered)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("签名篡改应返回 401，实际 %d body=%s", resp.StatusCode, string(body))
	}

	// 2. 使用错误密钥也必须返回 401
	wrongSecret := strings.Repeat("ab", 32)
	resp, body = cfInboundPost(t, url, wrongSecret, now, "catchall@example.com", "sender@example.com", raw)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("错误密钥应返回 401，实际 %d body=%s", resp.StatusCode, string(body))
	}

	// 3. 过期时间戳（超过 300 秒）重放必须返回 401
	resp, body = cfInboundPost(t, url, secret, now.Add(-301*time.Second), "catchall@example.com", "sender@example.com", raw)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("过期时间戳应返回 401，实际 %d body=%s", resp.StatusCode, string(body))
	}
	// 4. 超前时间戳同样拒绝
	resp, body = cfInboundPost(t, url, secret, now.Add(301*time.Second), "catchall@example.com", "sender@example.com", raw)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("超前时间戳应返回 401，实际 %d body=%s", resp.StatusCode, string(body))
	}
	// 5. 缺失签名头返回 401
	req, _ := http.NewRequest(http.MethodPost, url, bytes.NewReader(raw))
	req.Header.Set("X-MailLite-Timestamp", strconv.FormatInt(now.Unix(), 10))
	noSigResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("缺失签名请求失败: %v", err)
	}
	defer noSigResp.Body.Close()
	if noSigResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("缺失签名应返回 401，实际 %d", noSigResp.StatusCode)
	}
}

func TestCFInboundBinaryBodyHMACConsistency(t *testing.T) {
	env := newCFInboundTestEnv(t)
	secret := env.rotateSecret(t)
	env.bindAccount(t, "catchall@example.com", "")
	env.enableCFInbound(t)

	header := "From: sender@example.com\r\n" +
		"To: catchall@example.com\r\n" +
		"Subject: Binary body test\r\n" +
		"Message-ID: <binary-001@example.com>\r\n" +
		"Date: Wed, 30 Dec 2026 10:00:00 +0800\r\n" +
		"MIME-Version: 1.0\r\n" +
		"Content-Type: multipart/mixed; boundary=\"b1\"\r\n\r\n" +
		"--b1\r\n" +
		"Content-Type: text/plain; charset=utf-8\r\n\r\n" +
		"Your verification code is 908172.\r\n" +
		"--b1\r\n" +
		"Content-Type: application/octet-stream\r\n" +
		"Content-Transfer-Encoding: binary\r\n" +
		"Content-Disposition: attachment; filename=\"blob.bin\"\r\n\r\n"
	raw := append([]byte(header), []byte{0x00, 0xff, 0xfe, 0x80, 0x7f, 0x01, 0x02}...)
	raw = append(raw, []byte("\r\n--b1--\r\n")...)

	resp, body := cfInboundPost(t, env.ts.URL+"/api/v1/inbound/cf-email", secret, time.Now(), "catchall@example.com", "sender@example.com", raw)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("二进制原始邮件验签/入库失败: %d body=%s", resp.StatusCode, string(body))
	}
	msgID, dup := parseCFInboundResponse(t, body)
	if dup || msgID <= 0 {
		t.Fatalf("二进制邮件应首次入库: id=%d dup=%v", msgID, dup)
	}
	// 改动二进制体中一个非 UTF-8 字节后使用原签名必须失败，证明签名按原始字节而非字符串计算
	tampered := append([]byte(nil), raw...)
	tampered[len(header)+2] ^= 0x55
	signedAt := time.Now()
	sigForRaw := signCFInboundTest(secret, signedAt.Unix(), raw)
	badResp, badBody := cfInboundPostRawSig(t, env.ts.URL+"/api/v1/inbound/cf-email", secret, signedAt, sigForRaw, "catchall@example.com", "sender@example.com", tampered)
	if badResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("二进制字节篡改应返回 401，实际 %d body=%s", badResp.StatusCode, string(badBody))
	}
}

func TestCFInboundIngestOTPAndRcptHint(t *testing.T) {
	env := newCFInboundTestEnv(t)
	secret := env.rotateSecret(t)
	accID, _ := env.bindAccount(t, "catchall@example.com", "")
	env.enableCFInbound(t)

	raw := buildTestRawMail("otp-001@example.com", "Your verification code", "Your verification code is 482913, valid for 10 minutes.")
	resp, body := cfInboundPost(t, env.ts.URL+"/api/v1/inbound/cf-email", secret, time.Now(), "catchall@example.com", "noreply@github.com", raw)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("正常入站失败: %d body=%s", resp.StatusCode, string(body))
	}
	msgID, dup := parseCFInboundResponse(t, body)
	if dup || msgID <= 0 {
		t.Fatalf("应首次入库: id=%d dup=%v", msgID, dup)
	}
	detail, err := env.st.GetMessage(msgID)
	if err != nil {
		t.Fatalf("读取入库邮件失败: %v", err)
	}
	if detail.AccountID != accID {
		t.Fatalf("邮件账号 ID = %d, want %d", detail.AccountID, accID)
	}
	if detail.OTPCode != "482913" {
		t.Fatalf("验证码提取 = %q, want 482913", detail.OTPCode)
	}
	if detail.DeliveredTo != "catchall@example.com" {
		t.Fatalf("DeliveredTo = %q, want catchall@example.com", detail.DeliveredTo)
	}
	if detail.Transport != "cf_inbound" || !strings.HasPrefix(detail.RemoteID, "cf:") || len(detail.RemoteID) != len("cf:")+32 {
		t.Fatalf("Transport/RemoteID 异常: transport=%q remoteID=%q", detail.Transport, detail.RemoteID)
	}
	if detail.Direction != "inbound" || detail.Mailbox != "INBOX" {
		t.Fatalf("Direction/Mailbox 异常: %q / %q", detail.Direction, detail.Mailbox)
	}
	if detail.Subject != "Your verification code" || detail.FromAddress != "noreply@github.com" {
		t.Fatalf("邮件头解析异常: subject=%q from=%q", detail.Subject, detail.FromAddress)
	}

	// 证明 X-MailLite-Rcpt-To 作为 extraRecipientHints 生效：
	// 邮件头伪造 Delivered-To 为公共邮局他人地址时，可信提示仅包含 catchall@example.com，应拒绝该伪造投递地址
	spoof := []byte(strings.Replace(string(buildTestRawMail("spoof-001@example.com", "Spoof test", "Hello")),
		"Delivered-To: catchall@example.com", "Delivered-To: victim@gmail.com", 1))
	resp2, body2 := cfInboundPost(t, env.ts.URL+"/api/v1/inbound/cf-email", secret, time.Now(), "catchall@example.com", "sender@example.com", spoof)
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("伪造 Delivered-To 邮件入库失败: %d body=%s", resp2.StatusCode, string(body2))
	}
	spoofID, _ := parseCFInboundResponse(t, body2)
	spoofDetail, err := env.st.GetMessage(spoofID)
	if err != nil {
		t.Fatalf("读取伪造邮件失败: %v", err)
	}
	if spoofDetail.DeliveredTo != "" {
		t.Fatalf("X-MailLite-Rcpt-To 提示未生效，伪造 Delivered-To 被接受: %q", spoofDetail.DeliveredTo)
	}
}

func TestCFInboundDuplicateDeliveryIsIdempotent(t *testing.T) {
	env := newCFInboundTestEnv(t)
	secret := env.rotateSecret(t)
	env.bindAccount(t, "catchall@example.com", "")
	env.enableCFInbound(t)

	raw := buildTestRawMail("dup-001@example.com", "Duplicate test", "Your verification code is 334455.")
	now := time.Now()
	resp1, body1 := cfInboundPost(t, env.ts.URL+"/api/v1/inbound/cf-email", secret, now, "catchall@example.com", "sender@example.com", raw)
	if resp1.StatusCode != http.StatusOK {
		t.Fatalf("首次投递失败: %d %s", resp1.StatusCode, string(body1))
	}
	id1, dup1 := parseCFInboundResponse(t, body1)
	if dup1 {
		t.Fatalf("首次投递不应标记 duplicate")
	}
	resp2, body2 := cfInboundPost(t, env.ts.URL+"/api/v1/inbound/cf-email", secret, now, "catchall@example.com", "sender@example.com", raw)
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("重复投递状态码 = %d body=%s", resp2.StatusCode, string(body2))
	}
	id2, dup2 := parseCFInboundResponse(t, body2)
	if !dup2 || id2 != id1 {
		t.Fatalf("重复投递应返回同一 ID 且 duplicate=true: id1=%d id2=%d dup2=%v", id1, id2, dup2)
	}
	_, total, err := env.st.ListMessages(store.MessageQuery{Limit: 50})
	if err != nil {
		t.Fatalf("查询邮件列表失败: %v", err)
	}
	if total != 1 {
		t.Fatalf("重复投递后应仅 1 封邮件，实际 %d", total)
	}
}

func TestCFInboundDuplicateDeliveryKeepsStoredAttachment(t *testing.T) {
	env := newCFInboundTestEnv(t)
	secret := env.rotateSecret(t)
	env.bindAccount(t, "catchall@example.com", "")
	env.enableCFInbound(t)

	content := []byte("attachment-content-that-must-survive-duplicate-delivery")
	raw := buildCFInboundRawMailWithAttachment("dup-att-001@example.com", "Duplicate attachment test", "report.txt", content)
	url := env.ts.URL + "/api/v1/inbound/cf-email"
	resp1, body1 := cfInboundPost(t, url, secret, time.Now(), "catchall@example.com", "sender@example.com", raw)
	if resp1.StatusCode != http.StatusOK {
		t.Fatalf("首次附件邮件投递失败: %d %s", resp1.StatusCode, string(body1))
	}
	id1, dup1 := parseCFInboundResponse(t, body1)
	if dup1 || id1 <= 0 {
		t.Fatalf("首次附件邮件应入库: id=%d dup=%v", id1, dup1)
	}
	detail, err := env.st.GetMessage(id1)
	if err != nil {
		t.Fatalf("读取首封邮件详情失败: %v", err)
	}
	if len(detail.Attachments) != 1 || strings.TrimSpace(detail.Attachments[0].LocalPath) == "" {
		t.Fatalf("首封邮件附件未落盘: %+v", detail.Attachments)
	}
	attPath := detail.Attachments[0].LocalPath
	stored, err := os.ReadFile(attPath)
	if err != nil || !bytes.Equal(stored, content) {
		t.Fatalf("首封邮件附件内容异常: err=%v content=%q", err, string(stored))
	}

	resp2, body2 := cfInboundPost(t, url, secret, time.Now(), "catchall@example.com", "sender@example.com", raw)
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("重复附件邮件投递状态码 = %d body=%s", resp2.StatusCode, string(body2))
	}
	id2, dup2 := parseCFInboundResponse(t, body2)
	if !dup2 || id2 != id1 {
		t.Fatalf("重复投递应返回同一 ID 且 duplicate=true: id1=%d id2=%d dup2=%v", id1, id2, dup2)
	}
	afterDup, err := os.ReadFile(attPath)
	if err != nil || !bytes.Equal(afterDup, content) {
		t.Fatalf("重复投递破坏了首封邮件附件: err=%v content=%q", err, string(afterDup))
	}
}

func TestCFInboundDifferentMessagesIsolateAttachmentDirs(t *testing.T) {
	env := newCFInboundTestEnv(t)
	secret := env.rotateSecret(t)
	env.bindAccount(t, "catchall@example.com", "")
	env.enableCFInbound(t)
	url := env.ts.URL + "/api/v1/inbound/cf-email"

	content := []byte("identical-attachment-content")
	raw1 := buildCFInboundRawMailWithAttachment("iso-001@example.com", "Isolation first", "same.txt", content)
	raw2 := buildCFInboundRawMailWithAttachment("iso-002@example.com", "Isolation second", "same.txt", content)

	resp1, body1 := cfInboundPost(t, url, secret, time.Now(), "catchall@example.com", "sender@example.com", raw1)
	if resp1.StatusCode != http.StatusOK {
		t.Fatalf("第一封邮件投递失败: %d %s", resp1.StatusCode, string(body1))
	}
	id1, dup1 := parseCFInboundResponse(t, body1)
	resp2, body2 := cfInboundPost(t, url, secret, time.Now(), "catchall@example.com", "sender@example.com", raw2)
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("第二封邮件投递失败: %d %s", resp2.StatusCode, string(body2))
	}
	id2, dup2 := parseCFInboundResponse(t, body2)
	if dup1 || dup2 || id1 <= 0 || id2 <= 0 || id1 == id2 {
		t.Fatalf("两封不同邮件入库异常: id1=%d dup1=%v id2=%d dup2=%v", id1, dup1, id2, dup2)
	}

	detail1, err := env.st.GetMessage(id1)
	if err != nil || len(detail1.Attachments) != 1 {
		t.Fatalf("读取第一封附件失败: detail=%+v err=%v", detail1, err)
	}
	detail2, err := env.st.GetMessage(id2)
	if err != nil || len(detail2.Attachments) != 1 {
		t.Fatalf("读取第二封附件失败: detail=%+v err=%v", detail2, err)
	}
	path1 := detail1.Attachments[0].LocalPath
	path2 := detail2.Attachments[0].LocalPath
	if path1 == "" || path2 == "" || path1 == path2 {
		t.Fatalf("两封邮件附件落盘路径应各自独立: path1=%q path2=%q", path1, path2)
	}
	dir1 := filepath.Dir(path1)
	dir2 := filepath.Dir(path2)
	if dir1 == dir2 {
		t.Fatalf("两封邮件应位于独立附件目录: dir=%q", dir1)
	}
	if err := os.RemoveAll(dir1); err != nil {
		t.Fatalf("删除第一封附件目录失败: %v", err)
	}
	if _, err := os.Stat(path1); !os.IsNotExist(err) {
		t.Fatalf("第一封附件应随其目录删除: err=%v", err)
	}
	stored2, err := os.ReadFile(path2)
	if err != nil || !bytes.Equal(stored2, content) {
		t.Fatalf("删除第一封附件目录影响了第二封附件: err=%v content=%q", err, string(stored2))
	}
}

func TestCFInboundBodyOver25MiBReturn413(t *testing.T) {
	env := newCFInboundTestEnv(t)
	secret := env.rotateSecret(t)
	env.bindAccount(t, "catchall@example.com", "")
	env.enableCFInbound(t)

	raw := bytes.Repeat([]byte("A"), cfInboundMaxBodyBytes+1)
	ts := time.Now()
	tsStr := strconv.FormatInt(ts.Unix(), 10)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/inbound/cf-email", bytes.NewReader(raw))
	req.RemoteAddr = "192.0.2.10:12345"
	req.Header.Set("Content-Type", "message/rfc822")
	req.Header.Set("X-MailLite-Timestamp", tsStr)
	req.Header.Set("X-MailLite-Signature", signCFInboundTest(secret, ts.Unix(), raw))
	rec := httptest.NewRecorder()
	env.srv.handleCFInboundEmail(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("超过 25 MiB 应返回 413，实际 %d body=%s", rec.Code, rec.Body.String())
	}
}

func TestCFInboundRotateSecretNotEchoedAndBlankPutPreserves(t *testing.T) {
	env := newCFInboundTestEnv(t)
	secret := env.rotateSecret(t)

	resp, err := http.Get(env.ts.URL + "/api/settings")
	if err != nil {
		t.Fatalf("GET /api/settings 失败: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/settings 状态码 = %d", resp.StatusCode)
	}
	if strings.Contains(string(body), secret) {
		t.Fatalf("GET /api/settings 泄漏了 CF 入站密钥明文")
	}
	var parsed struct {
		Settings store.SystemSettings `json:"settings"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		t.Fatalf("解析 settings 响应失败: %v", err)
	}
	if parsed.Settings.CFInboundSecret != "" || !parsed.Settings.HasCFInboundSecret {
		t.Fatalf("脱敏标记异常: secret=%q has=%v", parsed.Settings.CFInboundSecret, parsed.Settings.HasCFInboundSecret)
	}

	// 数据库中必须为密文存储
	db, err := sql.Open("sqlite", env.dbPath)
	if err != nil {
		t.Fatalf("打开数据库校验密文失败: %v", err)
	}
	defer db.Close()
	var rawSetting string
	if err := db.QueryRow(`SELECT value FROM settings WHERE key = 'system'`).Scan(&rawSetting); err != nil {
		t.Fatalf("读取 settings 原始值失败: %v", err)
	}
	if strings.Contains(rawSetting, secret) {
		t.Fatalf("settings 表以明文保存了 CF 入站密钥")
	}

	// PUT 传入空字符串且未显式清空时必须保留原密钥
	req, _ := http.NewRequest(http.MethodPut, env.ts.URL+"/api/settings", strings.NewReader(`{"cf_inbound_enabled":true,"cf_inbound_secret":""}`))
	req.Header.Set("Content-Type", "application/json")
	putResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("PUT /api/settings 失败: %v", err)
	}
	putBody, _ := io.ReadAll(putResp.Body)
	_ = putResp.Body.Close()
	if putResp.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/settings 状态码 = %d body=%s", putResp.StatusCode, string(putBody))
	}
	if strings.Contains(string(putBody), secret) {
		t.Fatalf("PUT /api/settings 响应泄漏了 CF 入站密钥明文")
	}
	cfg, err := env.st.GetSettings()
	if err != nil {
		t.Fatalf("读取设置失败: %v", err)
	}
	if cfg.CFInboundSecret != secret || !cfg.HasCFInboundSecret {
		t.Fatalf("空字符串 PUT 未保留原有密钥: got=%q want=%q", cfg.CFInboundSecret, secret)
	}
}

func TestCFInboundLogicalAccountReusesAndSkipsIMAPSync(t *testing.T) {
	env := newCFInboundTestEnv(t)
	accID, acc := env.bindAccount(t, "catchall@example.com", "")
	if acc["provider"] != "cf_inbound" {
		t.Fatalf("provider = %v, want cf_inbound", acc["provider"])
	}
	if acc["imap_host"] != "cf-inbound.local" {
		t.Fatalf("imap_host = %v, want cf-inbound.local", acc["imap_host"])
	}
	if int64(acc["imap_port"].(float64)) != 993 {
		t.Fatalf("imap_port = %v, want 993", acc["imap_port"])
	}
	if paused, _ := acc["pause_background_poll"].(bool); !paused {
		t.Fatalf("pause_background_poll 应为 true")
	}
	if acc["display_name"] != "Cloudflare Email Routing" {
		t.Fatalf("默认 display_name = %v", acc["display_name"])
	}
	cfg, err := env.st.GetSettings()
	if err != nil {
		t.Fatalf("读取设置失败: %v", err)
	}
	if cfg.CFInboundAccountID != accID {
		t.Fatalf("CFInboundAccountID = %d, want %d", cfg.CFInboundAccountID, accID)
	}

	// 同一邮箱再次绑定应复用同一逻辑账号
	accID2, _ := env.bindAccount(t, "catchall@example.com", "另一个名称")
	if accID2 != accID {
		t.Fatalf("重复绑定应复用账号: first=%d second=%d", accID, accID2)
	}
	accounts, err := env.st.ListAccounts()
	if err != nil {
		t.Fatalf("ListAccounts 失败: %v", err)
	}
	if len(accounts) != 1 {
		t.Fatalf("应仅有 1 个逻辑账号，实际 %d", len(accounts))
	}

	// 启动、重载、触发同步与同步等待均不应创建 IMAP worker 或尝试连接不存在的服务器
	if err := env.mgr.Start(); err != nil {
		t.Fatalf("Manager.Start 失败: %v", err)
	}
	env.mgr.ReloadAccount(accID)
	env.mgr.TriggerSync(accID)
	start := time.Now()
	env.mgr.SyncAccountNow(context.Background(), accID, 1500*time.Millisecond)
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("cf_inbound 账号不应等待 IMAP 同步超时，耗时 %v", elapsed)
	}
	time.Sleep(120 * time.Millisecond)
	latest, err := env.st.GetAccountConfig(accID)
	if err != nil {
		t.Fatalf("读取逻辑账号失败: %v", err)
	}
	if latest.Status == "error" || strings.TrimSpace(latest.LastError) != "" {
		t.Fatalf("逻辑账号不应报错: status=%q last_error=%q", latest.Status, latest.LastError)
	}
	if latest.Status != "idle" {
		t.Fatalf("逻辑账号状态应保持 idle，实际 %q", latest.Status)
	}
	if _, err := env.mgr.TriggerFullSync(accID); err != nil {
		t.Fatalf("逻辑账号 TriggerFullSync 不应报错: %v", err)
	}
}
