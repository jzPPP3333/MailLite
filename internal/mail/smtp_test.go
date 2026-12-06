//go:build !lite

package mail

import (
	"context"
	"encoding/base64"
	"net"
	"os"
	"path/filepath"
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
		strings.Contains(lower, "\nx-evil:") || strings.Contains(lower, "\nx-fake:") {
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
