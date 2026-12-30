//go:build !lite

package mail

import (
	"net/mail"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/store"
)

func TestGraphMIMERenderIncludesBccOnlyForGraphCopy(t *testing.T) {
	base := outgoingMIMEOptions{
		fromName:  "Sender",
		fromEmail: "sender@example.com",
		to:        []*mail.Address{{Address: "to@example.com"}},
		cc:        []*mail.Address{{Address: "cc@example.com"}},
		bcc:       []*mail.Address{{Address: "secret-bcc@example.com"}},
		subject:   "bcc test",
		textBody:  "hello",
		date:      time.Now(),
	}
	smtpRaw, err := renderOutgoingMIME(base)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.ToLower(string(smtpRaw)), "secret-bcc@example.com") {
		t.Fatal("SMTP 默认路径不得输出 Bcc 收件人")
	}
	graphOpts := base
	graphOpts.includeBcc = true
	graphRaw, err := renderOutgoingMIME(graphOpts)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.ToLower(string(graphRaw)), "secret-bcc@example.com") ||
		!strings.Contains(string(graphRaw), "Bcc:") {
		t.Fatalf("Graph MIME 提交副本必须包含 Bcc 头: %s", string(graphRaw))
	}
}

func TestAccountHasExternalSMTPConfig(t *testing.T) {
	official := &store.Account{SMTPHost: "smtp.office365.com"}
	if accountHasExternalSMTPConfig(official) {
		t.Fatal("微软官方 SMTP 端点不应视为外部 SMTP")
	}
	if accountHasExternalSMTPConfig(&store.Account{}) {
		t.Fatal("未配置 SMTPHost 的账号不应视为外部 SMTP")
	}
	thirdParty := &store.Account{SMTPHost: "smtp.custom-mail.example"}
	if !accountHasExternalSMTPConfig(thirdParty) {
		t.Fatal("第三方 SMTPHost 必须视为外部 SMTP，禁止被 Graph 绕过")
	}
	dedicatedPwd := &store.Account{SMTPHost: "smtp.office365.com", EncryptedSMTPPassword: "cipher"}
	if !accountHasExternalSMTPConfig(dedicatedPwd) {
		t.Fatal("配置了独立 SMTP 密码时必须视为外部 SMTP")
	}
}
