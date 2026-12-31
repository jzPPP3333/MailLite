package mail

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-message"
	gomail "github.com/emersion/go-message/mail"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"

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
	if !strings.Contains(darkPlainHTML, "background: #1e1e20") || strings.Contains(darkPlainHTML, "mh-mail-canvas") {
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
	// Catch-All 终端主邮箱剥离：DeliveredTo 保留栈顶终端主号，ToAddress 还原原始子地址便于接码匹配
	if parsed.ToAddress != "dev-sub09@catchall.example" {
		t.Fatalf("expected Catch-All sub-address dev-sub09@catchall.example in ToAddress, got %q", parsed.ToAddress)
	}
	if parsed.DeliveredTo != "master@gmail.com" {
		t.Fatalf("expected trusted DeliveredTo master@gmail.com, got %q", parsed.DeliveredTo)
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
		"To: 1234567890@qq.com",
		"",
		"<div>退信详情：动态码为 816205</div>",
	}, "\r\n")
	fallbackParsed, err := ParseRawMessage([]byte(rawBroken), t.TempDir(), 1, 202, time.Now(), "1234567890@qq.com")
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
		if !darkMode && !strings.Contains(rendered, ".apple-card { background-color: #ffffff; color: #213547; }") {
			t.Fatalf("darkMode=%v: prefers-color-scheme: light 规则应被解包保留:\n%s", darkMode, rendered)
		}
		if darkMode && !strings.Contains(rendered, ".apple-card") {
			t.Fatalf("darkMode=%v: prefers-color-scheme: light 解包后应自适应为暗色样式:\n%s", darkMode, rendered)
		}
		if !strings.Contains(rendered, "@media only screen and (max-width: 600px)") {
			t.Fatalf("darkMode=%v: 复合查询应保留视口宽度条件:\n%s", darkMode, rendered)
		}
		if !darkMode && !strings.Contains(rendered, ".light-fallback { border-color: #e2e8f0; }") {
			t.Fatalf("darkMode=%v: not all and (prefers-color-scheme: dark) 在浅色基准下应求值为真:\n%s", darkMode, rendered)
		}
		if !strings.Contains(rendered, ".mobile-pad { padding: 8px !important; }") {
			t.Fatalf("darkMode=%v: 普通响应式 @media 查询应原样保留:\n%s", darkMode, rendered)
		}
	}
}

func TestParseCcHeaderRecipientListAndBuildEMLRoundTrip(t *testing.T) {
	// 1. 验证多分隔符收件人列表解析（分号、中文分号、尾随分号、中文显示名及 CRLF 注入拦截）
	addrs, err := ParseRecipientAddresses(`"张三" <zhangsan@example.com>; lisi@example.com； "Dept; Finance" <fin@example.com>;`)
	if err != nil || len(addrs) != 3 {
		t.Fatalf("ParseRecipientAddresses 失败: len=%d, addrs=%+v, err=%v", len(addrs), addrs, err)
	}
	if ExtractPlainEmails(addrs) != "zhangsan@example.com, lisi@example.com, fin@example.com" {
		t.Fatalf("ExtractPlainEmails 结果不符: %q", ExtractPlainEmails(addrs))
	}
	if _, err := ParseRecipientAddresses("ok@example.com\r\nBcc: evil@example.com"); err == nil {
		t.Fatalf("含 CRLF 换行符的收件人串必须被拒绝")
	}
	if _, err := ParseRecipientAddresses("not-an-email"); err == nil {
		t.Fatalf("非法邮箱格式必须被拒绝")
	}

	// 2. 验证 BuildEML 合成标准 RFC 5322 .eml（含中文 Q 编码、Cc、内联图片 cid 逆向还原与 PDF 附件）并无损 Round-Trip 解析
	sentTime := time.Date(2026, 12, 7, 9, 30, 0, 0, time.FixedZone("CST", 8*3600))
	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{
			ID:          88,
			MessageID:   "msg-88@maillite.dev",
			Subject:     "年度财务报表与架构评审 🚀",
			FromName:    "李雷 (研发部)",
			FromAddress: "lilei@maillite.dev",
			ToAddress:   "hanmeimei@maillite.dev, boss@maillite.dev",
			CcAddress:   "audit@maillite.dev, archive@maillite.dev",
			ReceivedAt:  sentTime,
		},
		TextBody: "您好，请查收附件中的 PDF 报表，验证码 904512。",
		HTMLBody: `<html><body><p>您好，请查收附件中的 <b>PDF 报表</b>，验证码 904512。</p><img src="/api/messages/88/attachments/501?inline=1"></body></html>`,
		Attachments: []store.Attachment{
			{
				ID:          501,
				Filename:    "badge.png",
				ContentType: "image/png",
				ContentID:   "badge-cid-501",
				IsInline:    true,
			},
			{
				ID:          502,
				Filename:    "财务报表_2026.pdf",
				ContentType: "application/pdf",
				IsInline:    false,
			},
		},
	}

	pdfPayload := []byte("%PDF-1.7 sample financial report payload bytes")
	pngPayload := []byte("\x89PNG\r\n\x1a\ninline-badge")
	emlBytes, err := BuildEML(detail, []EMLAttachment{
		{
			Filename:    "badge.png",
			ContentType: "image/png",
			ContentID:   "badge-cid-501",
			IsInline:    true,
			Data:        pngPayload,
		},
		{
			Filename:    "财务报表_2026.pdf",
			ContentType: "application/pdf",
			IsInline:    false,
			Data:        pdfPayload,
		},
	})
	if err != nil {
		t.Fatalf("BuildEML 合成失败: %v", err)
	}

	emlText := string(emlBytes)
	if !strings.Contains(emlText, "=?utf-8?q?") {
		t.Fatalf("BuildEML 应使用 mime.QEncoding UTF-8 编码非 ASCII 邮件头:\n%s", emlText)
	}
	if strings.Contains(emlText, "/api/messages/88/attachments/501") {
		t.Fatalf("BuildEML 未将内部附件预览 URL 逆向还原为标准 cid: 引用")
	}

	roundTrip, err := ParseRawMessage(emlBytes, t.TempDir(), 1, 300, time.Time{})
	if err != nil {
		t.Fatalf("ParseRawMessage 解析导出的 .eml 失败: %v", err)
	}
	if roundTrip.Subject != detail.Subject {
		t.Fatalf("Round-Trip Subject 不符: got=%q, want=%q", roundTrip.Subject, detail.Subject)
	}
	if roundTrip.FromName != detail.FromName || roundTrip.FromAddress != detail.FromAddress {
		t.Fatalf("Round-Trip From 不符: got=%q <%s>", roundTrip.FromName, roundTrip.FromAddress)
	}
	if roundTrip.ToAddress != detail.ToAddress {
		t.Fatalf("Round-Trip ToAddress 不符: got=%q, want=%q", roundTrip.ToAddress, detail.ToAddress)
	}
	if roundTrip.CcAddress != detail.CcAddress {
		t.Fatalf("Round-Trip CcAddress 不符: got=%q, want=%q", roundTrip.CcAddress, detail.CcAddress)
	}
	if !strings.Contains(roundTrip.TextBody, "904512") || !strings.Contains(roundTrip.HTMLBody, "cid:badge-cid-501") {
		t.Fatalf("Round-Trip 正文或 cid 还原异常: text=%q, html=%q", roundTrip.TextBody, roundTrip.HTMLBody)
	}
	if len(roundTrip.Attachments) != 2 {
		t.Fatalf("Round-Trip 附件数异常: got=%d, want=2", len(roundTrip.Attachments))
	}
}

func TestBuildSafeHTMLNoFOITAndZeroFilterDarkMode(t *testing.T) {
	raw := `<!DOCTYPE html><html><head>
<link href="https://fonts.googleapis.com/css?family=Roboto:400,700" rel="stylesheet"/>
<style>
@import url('https://fonts.googleapis.com/css?family=Open+Sans');
@font-face { font-family: 'Google Sans'; src: url(https://fonts.gstatic.com/s/test.ttf); }
.card { background-color: #ffffff; color: #3C4043; }
.cta { background-color: #1a73e8; color: #ffffff; }
</style>
</head><body bgcolor="#FFFFFF">
<div class="card" style="background:#f8f9fa; color:#202124;">Hello MailLite</div>
<div class="rgb-box" style="background: rgb(255, 255, 255) !important; color: #111111 !important;">RGB Box</div>
<a class="cta" style="background-color:#1a73e8; color:#ffffff;" href="https://example.com">Open</a>
<img src="https://cdn.example.com/1.png"><img src="https://cdn.example.com/2.png">
<img src="https://cdn.example.com/3.png"><img src="https://cdn.example.com/4.png">
<img src="https://cdn.example.com/5.png">
</body></html>`

	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 99},
		HTMLBody:       raw,
	}
	darkDoc := BuildSafeHTMLWithOptions(detail, true, true)
	if strings.Contains(darkDoc, "fonts.googleapis.com") || strings.Contains(darkDoc, "fonts.gstatic.com") {
		t.Fatalf("夜间 HTML 未剥离阻塞渲染的远程样式表或远程字体: %s", darkDoc)
	}
	if strings.Contains(darkDoc, "filter: invert(") {
		t.Fatalf("夜间 HTML 不应再使用易致 WKWebView 黑屏的 GPU filter:invert")
	}
	if !strings.Contains(darkDoc, "background-color: #1e1e20") || !strings.Contains(darkDoc, "color: #f2f2f7") {
		t.Fatalf("夜间 HTML 未正确自适应浅背景与暗文字: %s", darkDoc)
	}
	if !strings.Contains(darkDoc, "background: #1e1e20 !important") || !strings.Contains(darkDoc, "color: #f2f2f7 !important") {
		t.Fatalf("夜间 HTML 未正确保留 !important 或未正确解析含空格的 rgb(...) 背景色: %s", darkDoc)
	}
	if !strings.Contains(darkDoc, "#1a73e8") {
		t.Fatalf("夜间 HTML 应保留彩色品牌按钮原色: %s", darkDoc)
	}
	if !strings.Contains(darkDoc, `decoding="async"`) || !strings.Contains(darkDoc, `loading="lazy"`) {
		t.Fatalf("多图邮件应自动补充 decoding=async 与靠后图片 loading=lazy: %s", darkDoc)
	}
	if strings.Count(strings.ToLower(darkDoc), "<body") != 1 {
		t.Fatalf("嵌套邮件壳标签未剥离干净，出现多个 <body>: %s", darkDoc)
	}
}

func TestImgQuoteAwareRegexAndDataAttrDarkModePreservation(t *testing.T) {
	raw := `<html><body>` +
		`<div data-bgcolor="#ffffff" data-style="background:#ffffff;color:#000000" bgcolor="#ffffff" style="background:#ffffff; color:#111111;">Box</div>` +
		`<img alt="score 5 > 3" src="https://cdn.example.com/chart.png">` +
		`</body></html>`
	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 105},
		HTMLBody:       raw,
	}
	darkDoc := BuildSafeHTMLWithOptions(detail, true, true)
	if !strings.Contains(darkDoc, `data-bgcolor="#ffffff"`) {
		t.Fatalf("data-bgcolor 不应被误当作 HTML bgcolor 属性重映射: %s", darkDoc)
	}
	if !strings.Contains(darkDoc, `data-style="background:#ffffff;color:#000000"`) {
		t.Fatalf("data-style 不应被误当作内联 style 属性重映射: %s", darkDoc)
	}
	if !strings.Contains(darkDoc, ` bgcolor="#1e1e20"`) || !strings.Contains(darkDoc, ` style="background: #1e1e20; color: #f2f2f7;"`) {
		t.Fatalf("真实 bgcolor 与 style 应正常完成夜间重映射且保留前导空白: %s", darkDoc)
	}
	if !strings.Contains(darkDoc, `<img alt="score 5 > 3" src="https://cdn.example.com/chart.png" decoding="async">`) &&
		!strings.Contains(darkDoc, `<img alt="score 5 &gt; 3" src="https://cdn.example.com/chart.png" decoding="async">`) {
		t.Fatalf("引号内含 > 的 <img> 不应被提前截断: %s", darkDoc)
	}
}

func TestDarkModeFontColorLightGradientAndBorderRemap(t *testing.T) {
	raw := `<html><body>` +
		`<div style="background-image: linear-gradient(#ffffff, #f8fafc); border: 1px solid #eeeeee;">` +
		`<font color="#222222">Legacy Font Dark Text</font>` +
		`</div>` +
		`<div style="background: linear-gradient(90deg, #2563eb, #7c3aed); color: #ffffff;">Brand Banner</div>` +
		`</body></html>`
	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 106},
		HTMLBody:       raw,
	}
	darkDoc := BuildSafeHTMLWithOptions(detail, true, true)
	if !strings.Contains(darkDoc, `color="#f2f2f7"`) {
		t.Fatalf("<font color> 深色文字未在暗色沙箱中提亮: %s", darkDoc)
	}
	if !strings.Contains(darkDoc, `linear-gradient(#1e1e20, #1e1e20)`) {
		t.Fatalf("纯浅色防反色 linear-gradient 未在暗色沙箱中压暗: %s", darkDoc)
	}
	if !strings.Contains(darkDoc, `rgba(148, 163, 184, 0.24)`) {
		t.Fatalf("刺眼高亮浅白边框未在暗色沙箱中柔和化: %s", darkDoc)
	}
	if !strings.Contains(darkDoc, `#2563eb`) || !strings.Contains(darkDoc, `#7c3aed`) {
		t.Fatalf("彩色品牌渐变不应被误重映射: %s", darkDoc)
	}
}

func TestParseReplyToInReplyToAndFoldedReferencesHeaders(t *testing.T) {
	raw := strings.Join([]string{
		"From: \"GitHub Notifications\" <noreply@github.com>",
		"Reply-To: =?UTF-8?B?5bel5Y2V5Zue5aSN?= <reply+ticket-42@reply.github.com>, Support <support@github.com>, REPLY+ticket-42@reply.github.com",
		"To: dev@corp.test",
		"Cc: team@corp.test",
		"Subject: [org/repo] Issue #42 multi-turn thread",
		"Date: Tue, 08 Dec 2026 10:15:00 +0800",
		"Message-ID: <issue-42-turn-3@github.com>",
		"In-Reply-To: <issue-42-turn-2@corp.test> (previous reply)",
		"References: <issue-42-root@github.com>",
		" <issue-42-turn-1@corp.test>\t<issue-42-turn-2@corp.test>",
		"Content-Type: text/plain; charset=UTF-8",
		"",
		"Please reply directly to update the ticket.",
	}, "\r\n")

	parsed, err := ParseRawMessage([]byte(raw), t.TempDir(), 1, 501, time.Time{})
	if err != nil {
		t.Fatalf("ParseRawMessage 失败: %v", err)
	}
	wantReplyTo := "reply+ticket-42@reply.github.com, support@github.com"
	if parsed.ReplyTo != wantReplyTo {
		t.Fatalf("ReplyTo 解析不符: got=%q, want=%q", parsed.ReplyTo, wantReplyTo)
	}
	if parsed.InReplyTo != "<issue-42-turn-2@corp.test>" {
		t.Fatalf("InReplyTo 解析不符: got=%q", parsed.InReplyTo)
	}
	wantRefs := "<issue-42-root@github.com> <issue-42-turn-1@corp.test> <issue-42-turn-2@corp.test>"
	if parsed.References != wantRefs {
		t.Fatalf("多行折叠 References 解析不符:\ngot =%q\nwant=%q", parsed.References, wantRefs)
	}

	// 验证超大邮件仅拉取头部的 ParseMessageHeader 路径
	hdrOnly := ParseMessageHeader([]byte(raw[:strings.Index(raw, "\r\n\r\n")]), time.Time{})
	if hdrOnly.ReplyTo != wantReplyTo || hdrOnly.InReplyTo != "<issue-42-turn-2@corp.test>" || hdrOnly.References != wantRefs {
		t.Fatalf("ParseMessageHeader 解析结果不符: %+v", hdrOnly)
	}

	// 验证非标裸 Message-ID（不带尖括号）与宽松头部回退解析路径
	looseRaw := "From: System <noreply@form.local>\r\n" +
		"Reply-To: customer@client.org\r\n" +
		"To: ops@form.local\r\n" +
		"Message-ID: bare-msg-3@form.local\r\n" +
		"In-Reply-To: bare-msg-2@form.local\r\n" +
		"References: bare-msg-1@form.local\r\n\tbare-msg-2@form.local\r\n" +
		"Content-Type: text/plain;;; broken-param\r\n\r\n" +
		"Loose fallback body"
	looseParsed := parseFallbackRawMessage([]byte(looseRaw), time.Now())
	if looseParsed.ReplyTo != "customer@client.org" {
		t.Fatalf("宽松解析 ReplyTo 不符: got=%q", looseParsed.ReplyTo)
	}
	if looseParsed.InReplyTo != "<bare-msg-2@form.local>" {
		t.Fatalf("宽松解析非标裸 InReplyTo 不符: got=%q", looseParsed.InReplyTo)
	}
	if looseParsed.References != "<bare-msg-1@form.local> <bare-msg-2@form.local>" {
		t.Fatalf("宽松解析非标折叠 References 不符: got=%q", looseParsed.References)
	}

	// 验证 BuildEML 导出 .eml 原信完整保留 Reply-To / In-Reply-To / References
	emlBytes, err := BuildEML(&store.MessageDetail{
		MessageSummary: store.MessageSummary{
			ID:          501,
			MessageID:   parsed.MessageID,
			Subject:     parsed.Subject,
			FromName:    parsed.FromName,
			FromAddress: parsed.FromAddress,
			ToAddress:   parsed.ToAddress,
			CcAddress:   parsed.CcAddress,
			ReplyTo:     parsed.ReplyTo,
			ReceivedAt:  parsed.ReceivedAt,
		},
		InReplyTo:  parsed.InReplyTo,
		References: parsed.References,
		TextBody:   parsed.TextBody,
	}, nil)
	if err != nil {
		t.Fatalf("BuildEML 失败: %v", err)
	}
	roundTrip, err := ParseRawMessage(emlBytes, t.TempDir(), 1, 502, time.Time{})
	if err != nil {
		t.Fatalf("解析导出的 .eml 失败: %v", err)
	}
	if roundTrip.ReplyTo != wantReplyTo || roundTrip.InReplyTo != parsed.InReplyTo || roundTrip.References != wantRefs {
		t.Fatalf("BuildEML Round-Trip 头丢失: replyTo=%q, inReplyTo=%q, refs=%q", roundTrip.ReplyTo, roundTrip.InReplyTo, roundTrip.References)
	}

	// 验证 BuildReplyThreadHeaders 的 In-Reply-To 回退续链、保序去重与 >25 节点防超限裁剪
	irtFallback, refsFallback := BuildReplyThreadHeaders("turn-2@a.test", "<turn-1@a.test>", "")
	if irtFallback != "<turn-2@a.test>" || refsFallback != "<turn-1@a.test> <turn-2@a.test>" {
		t.Fatalf("原邮件无 References 时应以 In-Reply-To 为基础续链: irt=%q, refs=%q", irtFallback, refsFallback)
	}
	var longChain []string
	for i := 1; i <= 28; i++ {
		longChain = append(longChain, fmt.Sprintf("<m%d@thread.test>", i))
	}
	irtTrim, refsTrim := BuildReplyThreadHeaders("m29@thread.test", "", strings.Join(longChain, " "))
	if irtTrim != "<m29@thread.test>" {
		t.Fatalf("超长链 In-Reply-To 不符: %q", irtTrim)
	}
	gotTokens := strings.Fields(refsTrim)
	if len(gotTokens) != 25 || gotTokens[0] != "<m1@thread.test>" || gotTokens[1] != "<m6@thread.test>" || gotTokens[24] != "<m29@thread.test>" {
		t.Fatalf("超长 References 应裁剪为首根 ID + 最近 24 个 ID (共 25 个), 实际 len=%d, tokens=%v", len(gotTokens), gotTokens)
	}
}

func TestParseUnpaddedBase64AndLongQuotedPrintableOTP(t *testing.T) {
	// 1. 缺少 '=' padding 的 Base64 multipart 邮件（"Your login code is: 482910" 26 字节，无 '==' 时标准库在 24 字节处截断为 "4829"）
	unpaddedB64 := strings.TrimRight(base64.StdEncoding.EncodeToString([]byte("Your login code is: 482910")), "=")
	rawB64Mail := strings.Join([]string{
		"From: Service <noreply@example.com>",
		"To: user@example.com",
		"Delivered-To: 88481234@qq.com",
		"Subject: Sign in",
		"MIME-Version: 1.0",
		`Content-Type: multipart/alternative; boundary="b64bound"`,
		"",
		"--b64bound",
		"Content-Type: text/plain; charset=utf-8",
		"Content-Transfer-Encoding: base64",
		"",
		unpaddedB64,
		"--b64bound--",
		"",
	}, "\r\n")

	parsedB64, err := ParseRawMessage([]byte(rawB64Mail), t.TempDir(), 1, 601, time.Now(), "user@example.com")
	if err != nil {
		t.Fatalf("解析无 padding Base64 邮件失败: %v", err)
	}
	if parsedB64.OTPCode != "482910" {
		t.Fatalf("无 padding Base64 尾部验证码被截断: got=%q, want=482910 (text=%q)", parsedB64.OTPCode, parsedB64.TextBody)
	}

	// 2. 单行超过 8KB 的压缩 HTML Quoted-Printable 邮件（标准库 bufio.Reader 4096 字节上限会报 ErrBufferFull 截断）
	longPadding := strings.Repeat("<span>welcome </span>", 450) // > 9000 bytes single line
	rawQPMail := strings.Join([]string{
		"From: SaaS <noreply@saas.example>",
		"To: user@example.com",
		"Subject: Security verification",
		"MIME-Version: 1.0",
		"Content-Type: text/html; charset=utf-8",
		"Content-Transfer-Encoding: quoted-printable",
		"",
		"<html><body>" + longPadding + "<p>Your verification code is=3A 918273</p></body></html>",
	}, "\r\n")

	parsedQP, err := ParseRawMessage([]byte(rawQPMail), t.TempDir(), 1, 602, time.Now(), "user@example.com")
	if err != nil {
		t.Fatalf("解析超长单行 Quoted-Printable 邮件失败: %v", err)
	}
	if parsedQP.OTPCode != "918273" {
		t.Fatalf("超长单行 Quoted-Printable 尾部验证码丢失: got=%q, want=918273", parsedQP.OTPCode)
	}

	// 3. 带 PDF 附件、首字母大写 Quoted-Printable、CSS '--' 变量行与裸 '=' 链接参数的混合邮件，正文与尾部验证码不得丢失
	pdfB64 := base64.StdEncoding.EncodeToString([]byte("%PDF-1.4 dummy receipt"))
	rawMixedQPMail := strings.Join([]string{
		"From: Billing <noreply@billing.example>",
		"To: user@example.com",
		"Subject: Verify your account",
		"MIME-Version: 1.0",
		`Content-Type: multipart/mixed; boundary="mixbound_42"`,
		"",
		"--mixbound_42",
		"Content-Type: text/html; charset=utf-8",
		"Content-Transfer-Encoding: Quoted-Printable",
		"",
		"<html><head><style>",
		"--tw-bg-opacity: 1;",
		"</style></head><body>",
		`<a href="https://billing.example/track?utm_source=email&id=9">Open</a>`,
		"<!-- comment end on next line",
		"-->",
		longPadding + "<p>Your verification code is: 736451</p></body></html>",
		"--mixbound_42",
		"Content-Type: application/pdf; name=\"receipt.pdf\"",
		"Content-Disposition: attachment; filename=\"receipt.pdf\"",
		"Content-Transfer-Encoding: base64",
		"",
		pdfB64,
		"--mixbound_42--",
		"",
	}, "\r\n")

	parsedMixed, err := ParseRawMessage([]byte(rawMixedQPMail), t.TempDir(), 1, 603, time.Now(), "user@example.com")
	if err != nil {
		t.Fatalf("解析含裸 '=' 与 CSS '--' 及附件的 Quoted-Printable 邮件失败: %v", err)
	}
	if !parsedMixed.HasAttachments || len(parsedMixed.Attachments) != 1 {
		t.Fatalf("附件解析异常: has=%v len=%d", parsedMixed.HasAttachments, len(parsedMixed.Attachments))
	}
	if !strings.Contains(parsedMixed.HTMLBody, "736451") {
		t.Fatalf("含裸 '=' 的 Quoted-Printable 正文被截断或丢弃: html=%q", parsedMixed.HTMLBody)
	}
	if parsedMixed.OTPCode != "736451" {
		t.Fatalf("含裸 '=' 与附件的邮件尾部验证码丢失: got=%q, want=736451", parsedMixed.OTPCode)
	}
}

func parseMailHeaderForTest(t *testing.T, raw string) gomail.Header {
	t.Helper()
	ent, err := message.Read(strings.NewReader(raw))
	if err != nil {
		t.Fatalf("message.Read 失败: %v", err)
	}
	mr := gomail.NewReader(ent)
	return mr.Header
}

func TestExtractTrustedDeliveredTo_AntiSpoofing(t *testing.T) {
	// 1. 栈顶真 MTA Delivered-To 优先，忽略底部伪造 Delivered-To 与更高优先级 X-Original-To
	hdr := parseMailHeaderForTest(t, strings.Join([]string{
		"From: Shop <notice@mybrand.io>",
		"X-Original-To: admin@mybrand.io",
		"Delivered-To: shop+us@mybrand.io",
		"Delivered-To: ceo@mybrand.io",
		"Subject: order",
		"",
		"body",
	}, "\r\n"))
	if got := ExtractTrustedDeliveredTo(hdr, "shop@mybrand.io", "mybrand.io"); got != "shop+us@mybrand.io" {
		t.Fatalf("栈顶 Delivered-To 提取错误: got=%q want=shop+us@mybrand.io", got)
	}
	if got := ExtractTrustedDeliveredTo(hdr); got != "shop+us@mybrand.io" {
		t.Fatalf("无 hints 时也应取首个栈顶结构化地址: got=%q", got)
	}

	// 2. 攻击者伪造引号显示名：绝不回退正则提取 vip@mybrand.io
	spoofHdr := parseMailHeaderForTest(t, "Delivered-To: \"vip@mybrand.io\" <attacker@evil.com> (bad\x80)\r\nSubject: hi\r\n\r\nbody")
	got := ExtractTrustedDeliveredTo(spoofHdr, "shop@mybrand.io", "mybrand.io")
	if got == "vip@mybrand.io" || strings.Contains(got, "vip@mybrand.io") {
		t.Fatalf("伪造显示名不应被回退提取: got=%q", got)
	}
	if got != "" {
		t.Fatalf("恶意域外地址应被归属校验拒绝: got=%q", got)
	}

	// 2b. 显示名中伪造 catch-all 子地址并携带畸形字节时，同样仅结构化解析 .Address
	aliasSpoof := parseMailHeaderForTest(t, "Delivered-To: \"alias@catchall.dev\" <evil@attacker.com> (bad\x80)\r\nSubject: hi\r\n\r\nbody")
	if got := ExtractTrustedDeliveredTo(aliasSpoof, "alias@catchall.dev", "@catchall.dev"); got == "alias@catchall.dev" || strings.Contains(got, "alias@catchall.dev") {
		t.Fatalf("不得从伪造显示名提取 alias@catchall.dev: got=%q", got)
	}

	// 3. Gmail 等公共邮局：仅允许 user+tag 匹配同一 local-part 前缀，拒绝他人同邮局账号
	pmHdr := parseMailHeaderForTest(t, "Delivered-To: alice+alias@gmail.com\r\nSubject: hi\r\n\r\nbody")
	if got := ExtractTrustedDeliveredTo(pmHdr, "alice@gmail.com"); got != "alice+alias@gmail.com" {
		t.Fatalf("Gmail 加号子地址应归属 alice@gmail.com: got=%q", got)
	}
	bobHdr := parseMailHeaderForTest(t, "Delivered-To: bob@gmail.com\r\nSubject: hi\r\n\r\nbody")
	if got := ExtractTrustedDeliveredTo(bobHdr, "alice@gmail.com"); got != "" {
		t.Fatalf("公共邮局不得跨账号匹配 bob@gmail.com: got=%q", got)
	}

	// 4. 显式 catchall_domain 及其子域归属
	catchSubHdr := parseMailHeaderForTest(t, "Delivered-To: devsub@mx.catchall.dev\r\nSubject: hi\r\n\r\nbody")
	if got := ExtractTrustedDeliveredTo(catchSubHdr, "alias@catchall.dev", "catchall.dev"); got != "devsub@mx.catchall.dev" {
		t.Fatalf("显式 catchall_domain 子域应被采信: got=%q", got)
	}

	// 5. 国际化域名经 idna.Lookup.ToASCII 归一化
	idnHdr := parseMailHeaderForTest(t, "Delivered-To: user@münchen.example\r\nSubject: hi\r\n\r\nbody")
	if got := ExtractTrustedDeliveredTo(idnHdr, "user@xn--mnchen-3ya.example"); got != "user@xn--mnchen-3ya.example" {
		t.Fatalf("IDN 域名应归一化为 punycode: got=%q", got)
	}

	// 6. 信封头优先级 Delivered-To > Envelope-To > X-Forwarded-To > X-Original-To
	orderHdr := parseMailHeaderForTest(t, strings.Join([]string{
		"X-Original-To: xorig@mybrand.io",
		"X-Forwarded-To: xfwd@mybrand.io",
		"Envelope-To: env@mybrand.io",
		"Subject: hi",
		"",
		"body",
	}, "\r\n"))
	if got := ExtractTrustedDeliveredTo(orderHdr, "shop@mybrand.io"); got != "env@mybrand.io" {
		t.Fatalf("Envelope-To 应优先于 X-Forwarded-To/X-Original-To: got=%q", got)
	}
}

func TestExtractFallbackRecipientStrictEnvelopeParsing(t *testing.T) {
	hdr := parseMailHeaderForTest(t, "Delivered-To: \"alias@catchall.dev\" <evil@attacker.com> (bad\x80)\r\nEnvelope-To: real@envelope.example\r\nSubject: hi\r\n\r\nbody")
	got := extractFallbackRecipient(hdr)
	if strings.Contains(got, "alias@catchall.dev") {
		t.Fatalf("信封头不得回退正则提取显示名: got=%q", got)
	}
	if got != "evil@attacker.com" {
		t.Fatalf("应使用 net/mail 结构化 .Address 提取: got=%q", got)
	}
	// Delivered-To 缺失时按顺序回退 Envelope-To
	hdr2 := parseMailHeaderForTest(t, "X-Original-To: xorig@example.com\r\nEnvelope-To: real@envelope.example\r\nSubject: hi\r\n\r\nbody")
	if got := extractFallbackRecipient(hdr2); got != "real@envelope.example" {
		t.Fatalf("Envelope-To 应优先于 X-Original-To: got=%q", got)
	}
}

func TestBare8BitChineseHeaders_ChardetGB18030AndBig5(t *testing.T) {
	gbSubject := "欢迎登录您的账户查看最新账单通知"
	b5Subject := "繁體中文電子帳單與驗證碼通知"
	b5ShortSubject := "繁體中文測試郵件通知"

	gbBytes, err := simplifiedchinese.GB18030.NewEncoder().Bytes([]byte(gbSubject))
	if err != nil {
		t.Fatalf("GB18030 编码失败: %v", err)
	}
	b5Bytes, err := traditionalchinese.Big5.NewEncoder().Bytes([]byte(b5Subject))
	if err != nil {
		t.Fatalf("Big5 编码失败: %v", err)
	}
	b5ShortBytes, err := traditionalchinese.Big5.NewEncoder().Bytes([]byte(b5ShortSubject))
	if err != nil {
		t.Fatalf("Big5 短句编码失败: %v", err)
	}

	cases := []struct {
		name string
		raw  []byte
		want string
	}{
		{"GB18030裸主题", gbBytes, gbSubject},
		{"Big5裸主题", b5Bytes, b5Subject},
		{"Big5极短裸主题", b5ShortBytes, b5ShortSubject},
	}
	for _, tc := range cases {
		if got := decodeBytesWithCharsetHint(tc.raw, ""); got != tc.want {
			t.Fatalf("[%s] decodeBytesWithCharsetHint 解码错误: got=%q want=%q", tc.name, got, tc.want)
		}
		if got := ensureUTF8(tc.raw); got != tc.want {
			t.Fatalf("[%s] ensureUTF8 解码错误: got=%q want=%q", tc.name, got, tc.want)
		}
		if got := decodeFallbackHeader(string(tc.raw)); got != tc.want {
			t.Fatalf("[%s] decodeFallbackHeader 解码错误: got=%q want=%q", tc.name, got, tc.want)
		}
		rawMsg := "From: Service <notice@example.com>\r\nSubject: " + string(tc.raw) + "\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n您的验证码是 482913。\r\n"
		parsed, pErr := ParseRawMessage([]byte(rawMsg), t.TempDir(), 1, 9, time.Now())
		if pErr != nil {
			t.Fatalf("[%s] ParseRawMessage 失败: %v", tc.name, pErr)
		}
		if parsed.Subject != tc.want {
			t.Fatalf("[%s] 裸 8-bit 主题解析错误: got=%q want=%q", tc.name, parsed.Subject, tc.want)
		}
	}
}

func TestDecodeHTMLMetaCharsetAndWesternWindows1252Fallback(t *testing.T) {
	gbHTML := `<html><head><meta charset="gbk"></head><body>您的账单已出，请及时处理。</body></html>`
	gbBytes, _ := simplifiedchinese.GBK.NewEncoder().Bytes([]byte(gbHTML))
	got := decodeBytesWithCharsetHint(gbBytes, "")
	if !strings.Contains(got, "您的账单已出，请及时处理。") {
		t.Fatalf("无 charset 声明的 HTML 应按 <meta charset=gbk> 解码: got=%q", got)
	}
	b5HTML := `<html><head><meta http-equiv="Content-Type" content="text/html; charset=big5"></head><body>繁體中文電子帳單與驗證碼通知</body></html>`
	b5Bytes, _ := traditionalchinese.Big5.NewEncoder().Bytes([]byte(b5HTML))
	gotB5 := decodeBytesWithCharsetHint(b5Bytes, "")
	if !strings.Contains(gotB5, "繁體中文電子帳單與驗證碼通知") {
		t.Fatalf("无 Content-Type 声明的 Big5 HTML 应按 meta 解码: got=%q", gotB5)
	}

	latin := []byte("Caf\xe9 r\xe9sum\xe9 \xa9 2024 \x80100")
	wantLatin := "Café résumé © 2024 €100"
	if got := ensureUTF8(latin); got != wantLatin {
		t.Fatalf("西欧单字节应回退 Windows-1252 保留 ©/€/é: got=%q want=%q", got, wantLatin)
	}
	if got := decodeBytesWithCharsetHint(latin, ""); got != wantLatin {
		t.Fatalf("decodeBytesWithCharsetHint 西欧回退错误: got=%q want=%q", got, wantLatin)
	}
}

func TestParseRawMessagePopulatesTrustedDeliveredTo(t *testing.T) {
	raw := strings.Join([]string{
		"From: Shop <notice@mybrand.io>",
		"To: undisclosed-recipients:;",
		"Delivered-To: \"vip@mybrand.io\" <attacker@evil.com>",
		"Delivered-To: shop+us@mybrand.io",
		"X-Original-To: shop+us@mybrand.io",
		"Subject: 您的账单",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"账单正文",
	}, "\r\n")
	parsed, err := ParseRawMessage([]byte(raw), t.TempDir(), 1, 12, time.Now(), "shop@mybrand.io", "mybrand.io")
	if err != nil {
		t.Fatalf("ParseRawMessage 失败: %v", err)
	}
	if parsed.DeliveredTo != "shop+us@mybrand.io" {
		t.Fatalf("DeliveredTo 应取栈顶可信记录: got=%q", parsed.DeliveredTo)
	}
	// 恶意栈顶 + 可信 X-Original-To 时回落到 X-Original-To
	raw2 := strings.Join([]string{
		"From: Evil <attacker@evil.com>",
		"Delivered-To: \"vip@mybrand.io\" <attacker@evil.com>",
		"X-Original-To: shop+us@mybrand.io",
		"Subject: hi",
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"body",
	}, "\r\n")
	parsed2, err := ParseRawMessage([]byte(raw2), t.TempDir(), 1, 13, time.Now(), "shop@mybrand.io", "mybrand.io")
	if err != nil {
		t.Fatalf("ParseRawMessage #2 失败: %v", err)
	}
	if parsed2.DeliveredTo != "shop+us@mybrand.io" {
		t.Fatalf("恶意栈顶应被拒绝并回落可信 X-Original-To: got=%q", parsed2.DeliveredTo)
	}
}
