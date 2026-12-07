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

func TestParseRawMessageNonStandardTransferEncodingAndBrokenHeaderFallback(t *testing.T) {
	b64Body := base64.StdEncoding.EncodeToString([]byte("尊敬的用户，您的验证码为 492817，5 分钟内有效。"))
	rawNonStd := strings.Join([]string{
		"From: Service <bot@example.cn>",
		"To: user@qq.com",
		"Subject: 非标编码历史邮件",
		"MIME-Version: 1.0",
		"Content-Type: multipart/mixed; boundary=\"BOUND_1\"",
		"",
		"--BOUND_1",
		"Content-Type: text/plain; charset=utf-8",
		"Content-Transfer-Encoding: \"base64\"",
		"",
		b64Body,
		"--BOUND_1--",
	}, "\r\n")

	parsed, err := ParseRawMessage([]byte(rawNonStd), t.TempDir(), 1, 201, time.Now(), "user@qq.com")
	if err != nil {
		t.Fatalf("非标 Content-Transfer-Encoding 解析失败: %v", err)
	}
	if parsed.OTPCode != "492817" || !strings.Contains(parsed.TextBody, "492817") {
		t.Fatalf("非标 base64 正文或验证码解码异常: body=%q, otp=%q", parsed.TextBody, parsed.OTPCode)
	}

	// 模拟老旧系统损坏邮件头（首行含非键值对噪声导致标准 MIME 头读取器失败），验证兜底解析不丢信
	rawBroken := strings.Join([]string{
		"From mailer-daemon Mon Jan  1 00:00:00 2024",
		"Subject: 历史系统退信通知",
		"From: postmaster@qq.com",
		"To: 1815974036@qq.com",
		"",
		"<div>退信详情：动态码为 816205</div>",
	}, "\r\n")
	fallbackParsed, err := ParseRawMessage([]byte(rawBroken), t.TempDir(), 1, 202, time.Now(), "1815974036@qq.com")
	if err != nil {
		t.Fatalf("损坏邮件头兜底解析失败: %v", err)
	}
	if fallbackParsed.Subject != "历史系统退信通知" || fallbackParsed.OTPCode != "816205" {
		t.Fatalf("兜底解析结果不预期: subj=%q, otp=%q", fallbackParsed.Subject, fallbackParsed.OTPCode)
	}
}

func TestParseAppleMailInlinePDFNestedRFC822AndUnpaddedBase64(t *testing.T) {
	// 故意去掉末尾 '=' padding 的 Base64 文本
	unpaddedB64 := strings.TrimRight(base64.StdEncoding.EncodeToString([]byte("Apple 账单通知正文")), "=")
	b64PDF := base64.StdEncoding.EncodeToString([]byte("%PDF-1.7 inline invoice"))
	nestedEML := strings.Join([]string{
		"From: Sender <code@service.io>",
		"To: user@icloud.com",
		"Subject: Forwarded Security Code",
		"Content-Type: text/plain; charset=\"utf-8;\"",
		"",
		"Your security code is 640291.",
	}, "\r\n")

	raw := strings.Join([]string{
		"From: Apple Mail <sender@icloud.com>",
		"To: user@icloud.com",
		"Subject: Fwd: 电子发票与安全码",
		"MIME-Version: 1.0",
		"Content-Type: multipart/mixed; boundary=\"APPLE_MIX\"",
		"",
		"--APPLE_MIX",
		"Content-Type: text/plain; charset=\"utf-8;\"",
		"Content-Transfer-Encoding: base64 (Apple-Mail)",
		"",
		unpaddedB64,
		"--APPLE_MIX",
		"Content-Type: application/pdf; name=\"invoice.pdf\"",
		"Content-Disposition: inline; filename=\"invoice.pdf\"",
		"Content-Transfer-Encoding: base64",
		"",
		b64PDF,
		"--APPLE_MIX",
		"Content-Type: message/rfc822",
		"Content-Disposition: inline",
		"",
		nestedEML,
		"--APPLE_MIX--",
	}, "\r\n")

	attDir := t.TempDir()
	parsed, err := ParseRawMessage([]byte(raw), attDir, 2, 88, time.Now(), "user@icloud.com")
	if err != nil {
		t.Fatalf("ParseRawMessage 失败: %v", err)
	}
	if !strings.Contains(parsed.TextBody, "Apple 账单通知正文") {
		t.Fatalf("缺 '=' padding 的 Base64 正文未正确解码: got=%q", parsed.TextBody)
	}
	if parsed.OTPCode != "640291" {
		t.Fatalf("嵌套 message/rfc822 验证码提取失败: got=%q, want=640291", parsed.OTPCode)
	}
	if !parsed.HasAttachments || len(parsed.Attachments) != 2 {
		t.Fatalf("Apple Mail inline PDF 与转发 .eml 附件应完整保留: has=%v, count=%d", parsed.HasAttachments, len(parsed.Attachments))
	}
}

func TestBuildSafeHTMLNormalizesColorSchemeMediaQueries(t *testing.T) {
	discourseAndMixedHTML := `<!DOCTYPE html><html><head>
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<style>
  /* @media (prefers-color-scheme: dark) { fake comment } */
  body { color: #222222; }
  @media (prefers-color-scheme: light) {
    .apple-card { background-color: #ffffff; color: #213547; }
  }
  @media only screen and (max-width: 600px) and (prefers-color-scheme: light) {
    .apple-card { padding: 12px; }
  }
  @media not all and (prefers-color-scheme: dark) {
    .light-fallback { border-color: #e2e8f0; }
  }
  @media (prefers-color-scheme: dark ) {
    html { background: #151515 !important; }
    p, span, td { color: inherit !important; }
    [dm='body'] { background: #222222 !important; color: #dddddd !important; }
  }
  @media screen and (max-width: 480px) {
    .mobile-pad { padding: 8px !important; }
  }
</style>
</head><body><div dm="body"><p>提了一个issue</p></div></body></html>`

	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 1803},
		HTMLBody:       discourseAndMixedHTML,
	}

	for _, darkMode := range []bool{false, true} {
		rendered := BuildSafeHTMLWithOptions(detail, darkMode, true)
		if strings.Contains(strings.ToLower(rendered), "supported-color-schemes") {
			t.Fatalf("darkMode=%v: 应剥离邮件内嵌 supported-color-schemes meta 标签", darkMode)
		}
		if strings.Contains(rendered, "#151515") || strings.Contains(rendered, "#222222 !important") {
			t.Fatalf("darkMode=%v: 不应残留误触发黑底黑字或双重反色的 prefers-color-scheme: dark 样式块:\n%s", darkMode, rendered)
		}
		if strings.Contains(strings.ToLower(rendered), "prefers-color-scheme") {
			t.Fatalf("darkMode=%v: 所有 prefers-color-scheme 条件均应完成静态化简:\n%s", darkMode, rendered)
		}
		if !strings.Contains(rendered, ".apple-card { background-color: #ffffff; color: #213547; }") {
			t.Fatalf("darkMode=%v: prefers-color-scheme: light 规则应被解包保留:\n%s", darkMode, rendered)
		}
		if !strings.Contains(rendered, "@media only screen and (max-width: 600px)") {
			t.Fatalf("darkMode=%v: 复合查询应保留视口宽度条件:\n%s", darkMode, rendered)
		}
		if !strings.Contains(rendered, ".light-fallback { border-color: #e2e8f0; }") {
			t.Fatalf("darkMode=%v: not all and (prefers-color-scheme: dark) 在浅色基准下应求值为真:\n%s", darkMode, rendered)
		}
		if !strings.Contains(rendered, ".mobile-pad { padding: 8px !important; }") {
			t.Fatalf("darkMode=%v: 普通响应式 @media 查询应原样保留:\n%s", darkMode, rendered)
		}
	}
}
