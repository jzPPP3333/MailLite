package mail

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"
	"time"

	"golang.org/x/text/encoding/simplifiedchinese"

	"mailbox-hub/internal/store"
)

func TestParseGBKMultipartMessageAndCIDRewrite(t *testing.T) {
	gbkEncoder := simplifiedchinese.GBK.NewEncoder()
	gbkSubjBytes, _ := gbkEncoder.Bytes([]byte("您的网易邮箱验证码"))
	encodedSubj := fmt.Sprintf("=?GBK?B?%s?=", base64.StdEncoding.EncodeToString(gbkSubjBytes))

	gbkHTMLBytes, _ := gbkEncoder.Bytes([]byte(`<html><body><p>您好，您的登录安全码是：<b>638192</b></p><img src="cid:logo123"><script>alert(1)</script></body></html>`))
	b64HTML := base64.StdEncoding.EncodeToString(gbkHTMLBytes)
	b64Img := base64.StdEncoding.EncodeToString([]byte("FAKE_PNG_DATA"))
	b64Pdf := base64.StdEncoding.EncodeToString([]byte("%PDF-1.4 dummy"))

	var raw bytes.Buffer
	raw.WriteString("From: =?UTF-8?B?572R5piT566h55CG?= <notice@163.com>\r\n")
	raw.WriteString("To: tester@163.com\r\n")
	raw.WriteString("Subject: " + encodedSubj + "\r\n")
	raw.WriteString("Date: Sat, 05 Dec 2026 02:10:00 +0800\r\n")
	raw.WriteString("MIME-Version: 1.0\r\n")
	raw.WriteString("Content-Type: multipart/mixed; boundary=\"MIXED_BOUND\"\r\n\r\n")

	raw.WriteString("--MIXED_BOUND\r\n")
	raw.WriteString("Content-Type: multipart/related; boundary=\"REL_BOUND\"\r\n\r\n")

	raw.WriteString("--REL_BOUND\r\n")
	raw.WriteString("Content-Type: text/html; charset=\"GBK\"\r\n")
	raw.WriteString("Content-Transfer-Encoding: base64\r\n\r\n")
	raw.WriteString(b64HTML + "\r\n")

	raw.WriteString("--REL_BOUND\r\n")
	raw.WriteString("Content-Type: image/png; name=\"logo.png\"\r\n")
	raw.WriteString("Content-ID: <logo123>\r\n")
	raw.WriteString("Content-Transfer-Encoding: base64\r\n\r\n")
	raw.WriteString(b64Img + "\r\n")
	raw.WriteString("--REL_BOUND--\r\n")

	raw.WriteString("--MIXED_BOUND\r\n")
	raw.WriteString("Content-Type: application/pdf\r\n")
	raw.WriteString("Content-Disposition: attachment; filename=\"statement.pdf\"\r\n")
	raw.WriteString("Content-Transfer-Encoding: base64\r\n\r\n")
	raw.WriteString(b64Pdf + "\r\n")
	raw.WriteString("--MIXED_BOUND--\r\n")

	attDir := t.TempDir()
	parsed, err := ParseRawMessage(raw.Bytes(), attDir, 1, 99, time.Now())
	if err != nil {
		t.Fatalf("ParseRawMessage 失败: %v", err)
	}
	if parsed.Subject != "您的网易邮箱验证码" {
		t.Fatalf("GBK 主题解码异常: got %q", parsed.Subject)
	}
	if parsed.FromName != "网易管理" {
		t.Fatalf("发件人姓名解码异常: got %q", parsed.FromName)
	}
	if parsed.OTPCode != "638192" {
		t.Fatalf("验证码提取异常: got %q", parsed.OTPCode)
	}
	if !parsed.HasAttachments || len(parsed.Attachments) != 2 {
		t.Fatalf("附件数量不预期: has=%v, count=%d", parsed.HasAttachments, len(parsed.Attachments))
	}

	// 验证 CID 路径重写与 <script> 剥离
	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 42},
		HTMLBody:       parsed.HTMLBody,
		Attachments: []store.Attachment{
			{ID: 7, ContentID: "logo123", IsInline: true},
		},
	}
	safeHTML := BuildSafeHTML(detail)
	if strings.Contains(strings.ToLower(safeHTML), "<script") {
		t.Fatalf("BuildSafeHTML 未移除恶意脚本标签")
	}
	if !strings.Contains(safeHTML, "/api/messages/42/attachments/7?inline=1") {
		t.Fatalf("BuildSafeHTML 未正确重写 cid 图片引用: %s", safeHTML)
	}

	// 验证夜间模式下富文本与纯文本邮件的安全暗色样式输出
	darkRichHTML := BuildSafeHTMLWithTheme(detail, true)
	if !strings.Contains(darkRichHTML, "mh-mail-canvas") || !strings.Contains(darkRichHTML, "color-scheme: dark") {
		t.Fatalf("BuildSafeHTMLWithTheme(rich, true) 缺少暗色画布容器")
	}
	plainDetail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 43},
		TextBody:       "Plain OTP: 123456",
	}
	darkPlainHTML := BuildSafeHTMLWithTheme(plainDetail, true)
	if !strings.Contains(darkPlainHTML, "background: #0f172a") || strings.Contains(darkPlainHTML, "mh-mail-canvas") {
		t.Fatalf("BuildSafeHTMLWithTheme(plain, true) 应输出原生深色背景而不加反色滤镜")
	}
}

func TestParseCatchAllFallbackRecipientHeaders(t *testing.T) {
	raw := strings.Join([]string{
		"From: GitHub <noreply@github.com>",
		"To: undisclosed-recipients:;",
		"X-Original-To: dev-sub09@catchall.example",
		"Delivered-To: master@gmail.com",
		"Subject: Your verification code",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"Your verification code is 582910.",
	}, "\r\n")

	parsed, err := ParseRawMessage([]byte(raw), t.TempDir(), 1, 100, time.Now())
	if err != nil {
		t.Fatalf("ParseRawMessage failed: %v", err)
	}
	if parsed.ToAddress != "dev-sub09@catchall.example" {
		t.Fatalf("expected X-Original-To fallback sub-address dev-sub09@catchall.example, got %q", parsed.ToAddress)
	}
	if parsed.OTPCode != "582910" {
		t.Fatalf("expected OTP 582910, got %q", parsed.OTPCode)
	}
}
