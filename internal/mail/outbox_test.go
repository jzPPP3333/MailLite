//go:build !lite

package mail_test

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/minio/sio"
	_ "modernc.org/sqlite"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/server"
	"mailbox-hub/internal/store"
)

func newOutboxTLSCert(t *testing.T) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("生成测试私钥失败: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2026122101),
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

type outboxMockSMTP struct {
	ln   net.Listener
	port int
	cert tls.Certificate

	mu    sync.Mutex
	raws  [][]byte
	conns map[net.Conn]struct{}
}

func newOutboxMockSMTP(t *testing.T) *outboxMockSMTP {
	t.Helper()
	cert, pool := newOutboxTLSCert(t)
	restore := mail.SetSMTPTestTLSRootCAs(pool)
	t.Cleanup(restore)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动本地 TLS Mock SMTP 失败: %v", err)
	}
	m := &outboxMockSMTP{
		ln:    ln,
		port:  ln.Addr().(*net.TCPAddr).Port,
		cert:  cert,
		conns: make(map[net.Conn]struct{}),
	}
	go m.acceptLoop()
	t.Cleanup(func() {
		_ = ln.Close()
		m.mu.Lock()
		for c := range m.conns {
			_ = c.Close()
		}
		m.mu.Unlock()
	})
	return m
}

func (m *outboxMockSMTP) acceptLoop() {
	for {
		conn, err := m.ln.Accept()
		if err != nil {
			return
		}
		m.mu.Lock()
		m.conns[conn] = struct{}{}
		m.mu.Unlock()
		go m.serveConn(conn)
	}
}

func (m *outboxMockSMTP) serveConn(conn net.Conn) {
	defer conn.Close()
	tp := textproto.NewConn(conn)
	if err := tp.PrintfLine("220 127.0.0.1 ESMTP MockMailLite"); err != nil {
		return
	}
	readAuthPlain := func(tp *textproto.Conn, line string) {
		payload := strings.TrimSpace(line[len("AUTH PLAIN"):])
		if payload == "" {
			if err := tp.PrintfLine("334 "); err != nil {
				return
			}
			next, err := tp.ReadLine()
			if err != nil {
				return
			}
			payload = strings.TrimSpace(next)
		}
		_, _ = base64.StdEncoding.DecodeString(payload)
		_ = tp.PrintfLine("235 2.7.0 Authentication successful")
	}
	for {
		line, err := tp.ReadLine()
		if err != nil {
			return
		}
		upper := strings.ToUpper(line)
		switch {
		case strings.HasPrefix(upper, "EHLO") || strings.HasPrefix(upper, "HELO"):
			_ = tp.PrintfLine("250-127.0.0.1 Hello")
			_ = tp.PrintfLine("250-STARTTLS")
			_ = tp.PrintfLine("250 AUTH PLAIN LOGIN")
		case upper == "STARTTLS":
			_ = tp.PrintfLine("220 2.0.0 Ready to start TLS")
			_ = tp.W.Flush()
			tlsConn := tls.Server(conn, &tls.Config{
				Certificates: []tls.Certificate{m.cert},
				MinVersion:   tls.VersionTLS12,
			})
			if hErr := tlsConn.Handshake(); hErr != nil {
				return
			}
			tp = textproto.NewConn(tlsConn)
		case strings.HasPrefix(upper, "AUTH PLAIN"):
			readAuthPlain(tp, line)
		case strings.HasPrefix(upper, "MAIL FROM:"):
			_ = tp.PrintfLine("250 2.1.0 OK")
		case strings.HasPrefix(upper, "RCPT TO:"):
			_ = tp.PrintfLine("250 2.1.5 OK")
		case upper == "DATA":
			_ = tp.PrintfLine("354 End data with <CR><LF>.<CR><LF>")
			data, dErr := io.ReadAll(tp.DotReader())
			if dErr != nil {
				return
			}
			m.mu.Lock()
			m.raws = append(m.raws, append([]byte(nil), data...))
			m.mu.Unlock()
			_ = tp.PrintfLine("250 2.0.0 Queued")
		case upper == "QUIT":
			_ = tp.PrintfLine("221 2.0.0 Bye")
			return
		default:
			_ = tp.PrintfLine("250 OK")
		}
	}
}

func (m *outboxMockSMTP) count() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.raws)
}

func (m *outboxMockSMTP) message(i int) []byte {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i < 0 || i >= len(m.raws) {
		return nil
	}
	return append([]byte(nil), m.raws[i]...)
}

type outboxTestEnv struct {
	dir    string
	dbPath string
	attDir string
	st     *store.Store
	mgr    *mail.Manager
	hub    *notify.Hub
	rawDB  *sql.DB
	smtp   *outboxMockSMTP
	accID  int64
}

func openRawOutboxDB(t *testing.T, dbPath string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(dbPath)+"?_pragma=busy_timeout(10000)")
	if err != nil {
		t.Fatalf("打开原始测试数据库失败: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func newOutboxTestEnv(t *testing.T) *outboxTestEnv {
	t.Helper()
	dir := t.TempDir()
	attDir := filepath.Join(dir, "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	dbPath := filepath.Join(dir, "outbox_test.db")
	st, err := store.Open(dbPath, vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	smtpMock := newOutboxMockSMTP(t)
	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:     "sender@company.test",
		Provider:  "custom",
		IMAPHost:  "127.0.0.1",
		IMAPPort:  993,
		SMTPHost:  "127.0.0.1",
		SMTPPort:  smtpMock.port,
		Password:  "secret-pass-123",
		ProxyMode: "direct",
		Enabled:   &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, attDir)
	t.Cleanup(func() { mgr.Stop() })
	return &outboxTestEnv{
		dir:    dir,
		dbPath: dbPath,
		attDir: attDir,
		st:     st,
		mgr:    mgr,
		hub:    hub,
		rawDB:  openRawOutboxDB(t, dbPath),
		smtp:   smtpMock,
		accID:  acc.ID,
	}
}

func waitOutboxStatus(t *testing.T, st *store.Store, id int64, want string, timeout time.Duration) *store.OutboxItemSummary {
	t.Helper()
	deadline := time.Now().Add(timeout)
	var last *store.OutboxItemSummary
	for time.Now().Before(deadline) {
		sum, err := st.GetOutboxItemSummary(id)
		if err == nil && sum != nil {
			last = sum
			if strings.EqualFold(sum.Status, want) {
				return sum
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	got := ""
	if last != nil {
		got = last.Status
	}
	t.Fatalf("等待 outbox #%d 状态变为 %q 超时，当前状态=%q", id, want, got)
	return nil
}

func waitSMTPCount(t *testing.T, smtp *outboxMockSMTP, want int, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if smtp.count() == want {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("等待 Mock SMTP 收到 %d 封邮件超时，当前=%d", want, smtp.count())
}

func TestOutboxSioStreamingEncryptDecryptAndTamperReject(t *testing.T) {
	env := newOutboxTestEnv(t)
	const attSize = 4 * 1024 * 1024
	raw := make([]byte, attSize)
	if _, err := rand.Read(raw); err != nil {
		t.Fatalf("生成随机附件失败: %v", err)
	}
	b64 := base64.StdEncoding.EncodeToString(raw)

	undo := 10
	sum, err := env.mgr.EnqueueOutbox(context.Background(), mail.EnqueueOutboxInput{
		SendMailInput: mail.SendMailInput{
			AccountID: env.accID,
			To:        "receiver@example.com",
			Subject:   "4MB 流式加密暂存",
			TextBody:  "hello encrypted outbox",
			Attachments: []mail.OutgoingAttachment{
				{
					Filename:    "big.bin",
					ContentType: "application/octet-stream",
					DataBase64:  "data:application/octet-stream;base64," + b64,
				},
			},
		},
		UndoWindowSec: &undo,
	})
	if err != nil {
		t.Fatalf("EnqueueOutbox 失败: %v", err)
	}
	if sum.ID <= 0 || sum.Status != "pending" {
		t.Fatalf("入队结果异常: %+v", sum)
	}

	var envLen int
	if err := env.rawDB.QueryRow(`SELECT LENGTH(encrypted_envelope) FROM outbox_queue WHERE id = ?`, sum.ID).Scan(&envLen); err != nil {
		t.Fatalf("读取 encrypted_envelope 长度失败: %v", err)
	}
	if envLen >= 4096 {
		t.Fatalf("附件字节疑似进入 SQLite 信封: encrypted_envelope 长度=%d", envLen)
	}

	stagingPath := filepath.Join(env.attDir, "outbox_staging", fmt.Sprintf("q_%d_0.enc", sum.ID))
	info, err := os.Stat(stagingPath)
	if err != nil {
		t.Fatalf("暂存密文文件不存在: %v", err)
	}
	expectedEnc, err := sio.EncryptedSize(uint64(attSize))
	if err != nil {
		t.Fatalf("计算 sio.EncryptedSize 失败: %v", err)
	}
	if info.Size() != int64(expectedEnc) {
		t.Fatalf(".enc 文件大小不符: got=%d want=%d", info.Size(), expectedEnc)
	}

	// 翻转中间 1 字节模拟篡改
	f, err := os.OpenFile(stagingPath, os.O_RDWR, 0)
	if err != nil {
		t.Fatalf("打开 .enc 文件失败: %v", err)
	}
	mid := info.Size() / 2
	one := make([]byte, 1)
	if _, err := f.ReadAt(one, mid); err != nil {
		_ = f.Close()
		t.Fatalf("读取 .enc 中间字节失败: %v", err)
	}
	one[0] ^= 0x01
	if _, err := f.WriteAt(one, mid); err != nil {
		_ = f.Close()
		t.Fatalf("篡改 .enc 字节失败: %v", err)
	}
	_ = f.Close()

	if _, err := env.rawDB.Exec(`UPDATE outbox_queue SET deliver_at = ? WHERE id = ?`, time.Now().Add(-time.Second).UTC(), sum.ID); err != nil {
		t.Fatalf("提前触发到期时间失败: %v", err)
	}
	env.mgr.WakeupOutboxWorker()

	failed := waitOutboxStatus(t, env.st, sum.ID, "failed", 8*time.Second)
	if strings.TrimSpace(failed.LastError) == "" {
		t.Fatalf("篡改后失败原因不应为空")
	}
	time.Sleep(150 * time.Millisecond)
	if env.smtp.count() != 0 {
		t.Fatalf("篡改密文触发的伪造邮件不应被 Mock SMTP 接收，当前收到 %d 封", env.smtp.count())
	}

	// 正常 4MB 附件流式加密入队 -> 到期解密投递
	zero := 0
	okSum, err := env.mgr.EnqueueOutbox(context.Background(), mail.EnqueueOutboxInput{
		SendMailInput: mail.SendMailInput{
			AccountID: env.accID,
			To:        "receiver@example.com",
			Subject:   "4MB 正常投递",
			TextBody:  "hello ok",
			Attachments: []mail.OutgoingAttachment{
				{
					Filename:    "big-ok.bin",
					ContentType: "application/octet-stream",
					DataBase64:  b64,
				},
			},
		},
		UndoWindowSec: &zero,
	})
	if err != nil {
		t.Fatalf("第二次 EnqueueOutbox 失败: %v", err)
	}
	sentSum := waitOutboxStatus(t, env.st, okSum.ID, "sent", 15*time.Second)
	waitSMTPCount(t, env.smtp, 1, 5*time.Second)
	if sentSum.SentMessageID <= 0 {
		t.Fatalf("已发送待发记录缺少 sent_message_id")
	}

	rawMsg := env.smtp.message(0)
	parsed, err := mail.ParseRawMessage(rawMsg, t.TempDir(), env.accID, 1, time.Now())
	if err != nil {
		t.Fatalf("解析 Mock SMTP 收到的 MIME 失败: %v", err)
	}
	if len(parsed.Attachments) != 1 {
		t.Fatalf("Mock SMTP 收到的附件数量不符: got=%d want=1", len(parsed.Attachments))
	}
	gotBytes, err := os.ReadFile(parsed.Attachments[0].LocalPath)
	if err != nil {
		t.Fatalf("读取解码后的附件失败: %v", err)
	}
	if !bytes.Equal(gotBytes, raw) {
		t.Fatalf("Mock SMTP 收到的附件字节与原始 4MB 不一致: got=%d want=%d", len(gotBytes), len(raw))
	}

	matches, _ := filepath.Glob(filepath.Join(env.attDir, "outbox_staging", fmt.Sprintf("q_%d_*.enc", okSum.ID)))
	if len(matches) != 0 {
		t.Fatalf("投递成功后暂存 .enc 未清理: %v", matches)
	}
	sentDetail, err := env.st.GetMessage(sentSum.SentMessageID)
	if err != nil {
		t.Fatalf("正式已发邮件未入库: %v", err)
	}
	if len(sentDetail.Attachments) != 1 {
		t.Fatalf("正式已发邮件附件记录数不符: got=%d want=1", len(sentDetail.Attachments))
	}
	if stInfo, stErr := os.Stat(sentDetail.Attachments[0].LocalPath); stErr != nil || stInfo.Size() != attSize {
		t.Fatalf("正式已发附件文件未完整落盘: err=%v", stErr)
	}
}

func TestOutboxAtomicCancelVsClaimRace(t *testing.T) {
	env := newOutboxTestEnv(t)
	smallB64 := base64.StdEncoding.EncodeToString([]byte("race-attachment-payload"))
	for round := 0; round < 20; round++ {
		base := env.smtp.count()
		zero := 0
		sum, err := env.mgr.EnqueueOutbox(context.Background(), mail.EnqueueOutboxInput{
			SendMailInput: mail.SendMailInput{
				AccountID: env.accID,
				To:        "receiver@example.com",
				Subject:   fmt.Sprintf("race %d", round),
				TextBody:  "race body",
				Attachments: []mail.OutgoingAttachment{
					{Filename: "race.txt", ContentType: "text/plain", DataBase64: smallB64},
				},
			},
			UndoWindowSec: &zero,
		})
		if err != nil {
			t.Fatalf("第 %d 轮 EnqueueOutbox 失败: %v", round, err)
		}
		stagingGlob := filepath.Join(env.attDir, "outbox_staging", fmt.Sprintf("q_%d_*.enc", sum.ID))
		if matches, _ := filepath.Glob(stagingGlob); len(matches) == 0 {
			t.Fatalf("第 %d 轮入队后应有暂存 .enc 文件", round)
		}

		var (
			canceled  bool
			status    string
			cancelErr error
			wg        sync.WaitGroup
		)
		wg.Add(1)
		go func() {
			defer wg.Done()
			canceled, status, cancelErr = env.mgr.CancelOutbox(sum.ID)
		}()
		env.mgr.WakeupOutboxWorker()
		wg.Wait()
		if cancelErr != nil {
			t.Fatalf("第 %d 轮 CancelOutbox 报错: %v", round, cancelErr)
		}

		if canceled {
			time.Sleep(120 * time.Millisecond)
			if env.smtp.count() != base {
				t.Fatalf("第 %d 轮撤回成功但 Mock SMTP 收到邮件: base=%d now=%d", round, base, env.smtp.count())
			}
			if matches, _ := filepath.Glob(stagingGlob); len(matches) != 0 {
				t.Fatalf("第 %d 轮撤回成功后暂存 .enc 未删除: %v", round, matches)
			}
		} else {
			if status != "sending" && status != "sent" {
				t.Fatalf("第 %d 轮撤回失败但状态非 sending/sent: %q", round, status)
			}
			waitOutboxStatus(t, env.st, sum.ID, "sent", 8*time.Second)
			waitSMTPCount(t, env.smtp, base+1, 5*time.Second)
			time.Sleep(20 * time.Millisecond)
			if env.smtp.count() != base+1 {
				t.Fatalf("第 %d 轮已抢占投递但 Mock SMTP 收到邮件数不为 1: base=%d now=%d", round, base, env.smtp.count())
			}
		}
	}
}

func TestOutboxStartupResetsStaleSending(t *testing.T) {
	env := newOutboxTestEnv(t)
	hour := 3600
	sum, err := env.mgr.EnqueueOutbox(context.Background(), mail.EnqueueOutboxInput{
		SendMailInput: mail.SendMailInput{
			AccountID: env.accID,
			To:        "receiver@example.com",
			Subject:   "stale sending",
			TextBody:  "will be reset",
		},
		UndoWindowSec: &hour,
	})
	if err != nil {
		t.Fatalf("EnqueueOutbox 失败: %v", err)
	}
	if _, err := env.rawDB.Exec(`UPDATE outbox_queue SET status = 'sending' WHERE id = ?`, sum.ID); err != nil {
		t.Fatalf("手工置为 sending 失败: %v", err)
	}
	terminal, err := env.st.ResetStaleOutboxOnStartup()
	if err != nil {
		t.Fatalf("ResetStaleOutboxOnStartup 失败: %v", err)
	}
	got, err := env.st.GetOutboxItemSummary(sum.ID)
	if err != nil {
		t.Fatalf("读取重置后的队列项失败: %v", err)
	}
	if got.Status != "failed" {
		t.Fatalf("重启后遗留 sending 应安全转为 failed，实际=%q", got.Status)
	}
	if got.LastError != "服务重启中断投递" {
		t.Fatalf("失败原因不符: %q", got.LastError)
	}
	foundTerminal := false
	for i := range terminal {
		if terminal[i].ID == sum.ID && terminal[i].Status == "failed" {
			foundTerminal = true
		}
	}
	if !foundTerminal {
		t.Fatalf("ResetStaleOutboxOnStartup 返回值应包含已转 failed 的终态记录")
	}
	time.Sleep(150 * time.Millisecond)
	if env.smtp.count() != 0 {
		t.Fatalf("重启重置后的记录不应被重复投递，Mock SMTP 收到 %d 封", env.smtp.count())
	}
}

func TestOutboxSummaryResolvesAndPinsSenderIdentity(t *testing.T) {
	env := newOutboxTestEnv(t)
	const aliasEmail = "alias@company.test"
	const replyEmail = "reply@company.test"
	if _, err := env.st.CreateAccountIdentity(env.accID, store.AccountIdentityInput{
		Email:       aliasEmail,
		DisplayName: "Alias Sender",
		ReplyTo:     replyEmail,
		IsDefault:   true,
	}); err != nil {
		t.Fatalf("CreateAccountIdentity 失败: %v", err)
	}

	future := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	sum, err := env.mgr.EnqueueOutbox(context.Background(), mail.EnqueueOutboxInput{
		SendMailInput: mail.SendMailInput{
			AccountID: env.accID,
			To:        "receiver@example.com",
			Subject:   "定时发件摘要发件人",
			TextBody:  "scheduled body",
		},
		DeliverAt: future,
	})
	if err != nil {
		t.Fatalf("EnqueueOutbox 失败: %v", err)
	}
	if sum.FromEmail != aliasEmail {
		t.Fatalf("入队摘要 from_email 应为解析后的默认身份 %q，实际 %q", aliasEmail, sum.FromEmail)
	}
	got, err := env.st.GetOutboxItemSummary(sum.ID)
	if err != nil {
		t.Fatalf("GetOutboxItemSummary 失败: %v", err)
	}
	if got.FromEmail != aliasEmail {
		t.Fatalf("查询摘要 from_email 应为 %q，实际 %q", aliasEmail, got.FromEmail)
	}
	pending, err := env.st.ListOutboxItems("pending", 20)
	if err != nil {
		t.Fatalf("ListOutboxItems 失败: %v", err)
	}
	found := false
	for i := range pending {
		if pending[i].ID == sum.ID {
			found = true
			if pending[i].FromEmail != aliasEmail {
				t.Fatalf("待发列表 from_email 应为 %q，实际 %q", aliasEmail, pending[i].FromEmail)
			}
		}
	}
	if !found {
		t.Fatalf("待发列表中未找到队列项 #%d", sum.ID)
	}
	if _, _, err := env.mgr.CancelOutbox(sum.ID); err != nil {
		t.Fatalf("取消定时任务失败: %v", err)
	}

	// 使用已固化的默认身份投递一封定时邮件，验证实际 SMTP 发件人同样是该身份
	deliverAt := time.Now().Add(150 * time.Millisecond).UTC().Format(time.RFC3339Nano)
	deliverSum, err := env.mgr.EnqueueOutbox(context.Background(), mail.EnqueueOutboxInput{
		SendMailInput: mail.SendMailInput{
			AccountID: env.accID,
			To:        "receiver@example.com",
			Subject:   "定时发件身份投递",
			TextBody:  "scheduled delivery body",
		},
		DeliverAt: deliverAt,
	})
	if err != nil {
		t.Fatalf("EnqueueOutbox 定时投递失败: %v", err)
	}
	if deliverSum.FromEmail != aliasEmail {
		t.Fatalf("定时投递摘要 from_email 应为 %q，实际 %q", aliasEmail, deliverSum.FromEmail)
	}
	waitOutboxStatus(t, env.st, deliverSum.ID, "sent", 8*time.Second)
	waitSMTPCount(t, env.smtp, 1, 5*time.Second)
	raw := string(env.smtp.message(0))
	if !strings.Contains(raw, aliasEmail) {
		t.Fatalf("投递邮件 From 头应使用解析后的别名身份 %q，实际原始邮件: %s", aliasEmail, raw)
	}
	if !strings.Contains(raw, replyEmail) {
		t.Fatalf("投递邮件应保留入队时解析的 Reply-To %q，实际原始邮件: %s", replyEmail, raw)
	}
}

func TestOutboxHTTP409WhenAlreadySent(t *testing.T) {
	env := newOutboxTestEnv(t)
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18888,
		DataDir:    env.dir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs 失败: %v", err)
	}
	srv := server.New(cfg, env.st, env.mgr, env.hub)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)

	postJSON := func(path string, payload map[string]any) (int, []byte) {
		t.Helper()
		body, _ := json.Marshal(payload)
		req, err := http.NewRequest(http.MethodPost, ts.URL+path, bytes.NewReader(body))
		if err != nil {
			t.Fatalf("构造请求失败: %v", err)
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("请求 %s 失败: %v", path, err)
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, data
	}

	status1, body1 := postJSON("/api/outbox", map[string]any{
		"account_id":      env.accID,
		"to":              "receiver@example.com",
		"subject":         "undo 5s",
		"text_body":       "hello",
		"undo_window_sec": 5,
	})
	if status1 != http.StatusAccepted {
		t.Fatalf("POST /api/outbox 状态码=%d body=%s", status1, string(body1))
	}
	var sum1 store.OutboxItemSummary
	if err := json.Unmarshal(body1, &sum1); err != nil || sum1.ID <= 0 {
		t.Fatalf("解析入队响应失败: %v body=%s", err, string(body1))
	}
	status2, body2 := postJSON(fmt.Sprintf("/api/outbox/%d/cancel", sum1.ID), map[string]any{})
	if status2 != http.StatusOK {
		t.Fatalf("pending 撤回应返回 200，实际=%d body=%s", status2, string(body2))
	}

	status3, body3 := postJSON("/api/outbox", map[string]any{
		"account_id":      env.accID,
		"to":              "receiver@example.com",
		"subject":         "already sent",
		"text_body":       "hello immediate",
		"undo_window_sec": 0,
	})
	if status3 != http.StatusAccepted {
		t.Fatalf("POST /api/outbox (立即) 状态码=%d body=%s", status3, string(body3))
	}
	var sum2 store.OutboxItemSummary
	if err := json.Unmarshal(body3, &sum2); err != nil || sum2.ID <= 0 {
		t.Fatalf("解析立即入队响应失败: %v body=%s", err, string(body3))
	}
	waitOutboxStatus(t, env.st, sum2.ID, "sent", 10*time.Second)
	status4, body4 := postJSON(fmt.Sprintf("/api/outbox/%d/cancel", sum2.ID), map[string]any{})
	if status4 != http.StatusConflict {
		t.Fatalf("已发送邮件撤回必须返回 409 Conflict，实际=%d body=%s", status4, string(body4))
	}
	if !strings.Contains(string(body4), "sent") {
		t.Fatalf("409 响应应如实携带当前 status=sent: %s", string(body4))
	}
}

func TestOutboxScheduledSenderSnapshotSurvivesIdentityEditAndDelete(t *testing.T) {
	env := newOutboxTestEnv(t)
	it1, err := env.st.CreateAccountIdentity(env.accID, store.AccountIdentityInput{
		Email:       "alias-one@company.test",
		DisplayName: "Alias One",
		ReplyTo:     "reply-one@company.test",
	})
	if err != nil {
		t.Fatalf("CreateAccountIdentity #1 failed: %v", err)
	}
	it2, err := env.st.CreateAccountIdentity(env.accID, store.AccountIdentityInput{
		Email:       "alias-two@company.test",
		DisplayName: "Alias Two",
		ReplyTo:     "reply-two@company.test",
	})
	if err != nil {
		t.Fatalf("CreateAccountIdentity #2 failed: %v", err)
	}
	deliverAt := time.Now().Add(450 * time.Millisecond).UTC().Format(time.RFC3339Nano)
	enqueue := func(fromEmail, fromName, replyTo, subject string) *store.OutboxItemSummary {
		t.Helper()
		sum, qErr := env.mgr.EnqueueOutbox(context.Background(), mail.EnqueueOutboxInput{
			SendMailInput: mail.SendMailInput{
				AccountID: env.accID,
				FromEmail: fromEmail,
				FromName:  fromName,
				ReplyTo:   replyTo,
				To:        "receiver@example.com",
				Subject:   subject,
				TextBody:  "scheduled snapshot body",
			},
			DeliverAt: deliverAt,
		})
		if qErr != nil {
			t.Fatalf("EnqueueOutbox(%s) failed: %v", subject, qErr)
		}
		return sum
	}
	sum1 := enqueue("alias-one@company.test", "Alias One", "reply-one@company.test", "edited identity delivery")
	sum2 := enqueue("alias-two@company.test", "Alias Two", "reply-two@company.test", "deleted identity delivery")

	// 入队后立即修改第一个身份（邮箱/显示名/Reply-To 全改），并彻底删除第二个身份
	if _, err := env.st.UpdateAccountIdentity(env.accID, it1.ID, store.AccountIdentityInput{
		Email:       "drifted@company.test",
		DisplayName: "Drifted Name",
		ReplyTo:     "drifted-reply@company.test",
		IsDefault:   true,
	}); err != nil {
		t.Fatalf("UpdateAccountIdentity failed: %v", err)
	}
	if err := env.st.DeleteAccountIdentity(env.accID, it2.ID); err != nil {
		t.Fatalf("DeleteAccountIdentity failed: %v", err)
	}

	waitOutboxStatus(t, env.st, sum1.ID, "sent", 8*time.Second)
	waitOutboxStatus(t, env.st, sum2.ID, "sent", 8*time.Second)
	waitSMTPCount(t, env.smtp, 2, 5*time.Second)

	var raw1, raw2 string
	for i := 0; i < 2; i++ {
		raw := string(env.smtp.message(i))
		switch {
		case strings.Contains(raw, "alias-one@company.test"):
			raw1 = raw
		case strings.Contains(raw, "alias-two@company.test"):
			raw2 = raw
		default:
			t.Fatalf("SMTP 邮件既未使用入队时固化的原始别名，可能发生发件人漂移: %s", raw)
		}
		if strings.Contains(strings.ToLower(raw), "drifted@company.test") || strings.Contains(strings.ToLower(raw), "drifted-reply@company.test") {
			t.Fatalf("已修改身份的漂移地址不应出现在定时投递邮件中: %s", raw)
		}
	}
	if raw1 == "" || !strings.Contains(raw1, "reply-one@company.test") {
		t.Fatalf("身份被修改后定时邮件应仍使用入队时固化的别名与 Reply-To: %s", raw1)
	}
	if raw2 == "" || !strings.Contains(raw2, "reply-two@company.test") {
		t.Fatalf("身份被删除后定时邮件应仍能使用入队时固化的别名与 Reply-To 成功投递: %s", raw2)
	}
}
