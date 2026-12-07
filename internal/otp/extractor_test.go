package otp

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestExtractOTP(t *testing.T) {
	cases := []struct {
		name    string
		subject string
		text    string
		html    string
		hints   []string
		want    string
	}{
		{
			name:    "Google G-前缀验证码自动剥离前缀",
			subject: "Google 验证码",
			text:    "G-739104 是您的 Google 验证码。© 2026 Google LLC",
			want:    "739104",
		},
		{
			name:    "英文标题前置验证码",
			subject: "481920 is your GitHub authentication code",
			text:    "Open GitHub and enter the code.",
			want:    "481920",
		},
		{
			name:    "OpenMinds 公益站：10位QQ号称呼与CSS污染绝不截断误判为18159740",
			subject: "[OpenMinds 公益站] 邮箱验证码",
			text:    `body { margin: 0; padding: 24px; background: #f4f4f5; } .container { max-width: 640px; } 邮箱验证码 1815974036，您好： 您的验证码是： 271099 验证码将在 15 分钟后失效。`,
			html: `<!DOCTYPE html><html><head><style>body { margin: 0; padding: 24px; background: #f4f4f5; }</style></head><body>
				<div class="container">
					<div class="header"><h1>邮箱验证码</h1></div>
					<div class="content">
						<p>1815974036，您好：</p>
						<p>您的验证码是：</p>
						<p style="font-size: 32px; font-weight: 700; letter-spacing: 8px;">271099</p>
						<p>验证码将在 <strong>15</strong> 分钟后失效。</p>
					</div>
				</div></body></html>`,
			hints: []string{"1815974036@qq.com"},
			want:  "271099",
		},
		{
			name:    "6至8位短QQ号收件人称呼绝不误判为验证码",
			subject: "邮箱验证码",
			html:    `<div><h1>邮箱验证码</h1><p>88481234，您好：</p><p>您的验证码是：</p><p>639105</p><p>15 分钟内有效。</p></div>`,
			hints:   []string{"88481234@qq.com"},
			want:    "639105",
		},
		{
			name:    "逐位空格分隔验证码自动归一化提取",
			subject: "登录验证码",
			text:    "尊敬的会员，您的验证码是：2 7 1 0 9 9，请在 10 分钟内完成验证。",
			want:    "271099",
		},
		{
			name:    "中文 163/QQ 服务验证码与色值年份抗干扰",
			subject: "【网易帐号中心】安全验证",
			html:    `<html><head><style>.box{color:#163888;padding:20px;}</style></head><body><div>亲爱的 user123456@163.com，您的安全码为：</div><div style="font-size:28px;color:#336699"><b>904217</b></div><footer>网易公司版权所有 1997-2026</footer></body></html>`,
			want:    "904217",
		},
		{
			name:    "字母数字混合验证码（兼容分号冒号连写）",
			subject: "Your Steam Guard confirmation",
			text:    "Here is the Steam Guard login code you need to login: 8K4M9",
			want:    "8K4M9",
		},
		{
			name:    "中文混合字母数字验证码与手机号抗干扰",
			subject: "改绑手机验证码",
			text:    "亲爱的用户：该操作正在更换绑定手机，新手机为17796201526，本次操作的验证码为；：ERXMX2，5分钟内有效。",
			want:    "ERXMX2",
		},
		{
			name:    "普通订单账单邮件不误报",
			subject: "您的 Apple 收据 #294810",
			text:    "订单总计 128.00 元，交易流水号 84920192，日期 2026-12-05。",
			want:    "",
		},
		{
			name:    "Google 安全提醒提及备用验证码但仅有山景城邮编 CA 94043 绝不误判",
			subject: "安全提醒",
			text:    "生成了两步验证备用验证码\n已创建用于登录您的 Google 账号的新的备用验证码。\n© 2026 Google LLC, 1600 Amphitheatre Parkway, Mountain View, CA 94043, USA",
			want:    "",
		},
		{
			name:    "英文句末紧跟英文句号不误杀且小数金额不误提",
			subject: "Verify your email",
			text:    "Order amount $1280.50. Your verification code is 582910. Please enter it within 10 minutes.",
			want:    "582910",
		},
		{
			name:    "UTF-8末字节0xA5汉字不误杀：请输入123456",
			subject: "登录验证码通知",
			text:    "您的登录验证码，请输入123456完成验证，5分钟内有效。",
			want:    "123456",
		},
		{
			name:    "UTF-8末字节0xA5汉字不误杀：今日验证码849201",
			subject: "安全验证提醒",
			text:    "今日验证码849201，请妥善保管。",
			want:    "849201",
		},
		{
			name:    "UTF-8末字节0xA5汉字不误杀：今日849201紧邻日字",
			subject: "登录验证码",
			text:    "验证码提醒：今日849201用于登录确认，请勿泄露。",
			want:    "849201",
		},
		{
			name:    "UTF-8末字节0xA5汉字不误杀：严禁泄露518042与严字紧邻",
			subject: "安全验证码",
			text:    "您的安全验证码，严禁泄露518042，请立即使用。",
			want:    "518042",
		},
		{
			name:    "UTF-8末字节0xA5汉字紧邻数字：严518042",
			subject: "安全验证码",
			text:    "安全验证码通知：严518042请勿转发他人。",
			want:    "518042",
		},
		{
			name:    "半角人民币符号金额¥123456必须被拒绝",
			subject: "交易验证码提醒",
			text:    "本次消费提醒（无需验证码）：消费金额¥123456，如非本人操作请联系客服。",
			want:    "",
		},
		{
			name:    "全角人民币符号价格￥123456必须被拒绝",
			subject: "交易验证码提醒",
			text:    "订单验证码核对提示：商品价格￥123456，请核实账单明细。",
			want:    "",
		},
		{
			name:    "同时出现价格￥与请输入验证码时拒绝金额并准确提取验证码",
			subject: "支付验证码",
			text:    "本次支付验证码提醒：商品价格￥998877，消费¥665544。为确认本人操作，请输入123456完成验证。",
			want:    "123456",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractWithHints(tc.subject, tc.text, tc.html, tc.hints...)
			if got != tc.want {
				t.Fatalf("ExtractWithHints() = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestHTMLToPlainTextStripsStyleAndComments(t *testing.T) {
	rawHTML := `<!DOCTYPE html><html><head><title>Coursera</title><style>
		body { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
		#backgroundTable { width: 100% !important; }
		.ExternalClass { line-height: 100%; }
	</style></head><body>
		<!--[if mso]><style>.mso-only { display: block; }</style><![endif]-->
		<div style="display:none;max-height:0px;overflow:hidden;">Hidden preheader&#847;&zwnj;</div>
		<div><h1>Get 25% off Coursera Plus</h1><p>Start learning today.</p></div>
	</body></html>`

	plain := HTMLToPlainText(rawHTML)
	if strings.Contains(plain, "-webkit-text-size-adjust") || strings.Contains(plain, "ExternalClass") || strings.Contains(plain, "Hidden preheader") {
		t.Fatalf("HTMLToPlainText leaked CSS or hidden preheader: %q", plain)
	}
	if !strings.Contains(plain, "Get 25% off Coursera Plus") || !strings.Contains(plain, "Start learning today.") {
		t.Fatalf("HTMLToPlainText lost body text: %q", plain)
	}
	if !IsCSSPollutedText(`body { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; } #backgroundTable { width: 100% !important; }`) {
		t.Fatalf("expected IsCSSPollutedText to detect CSS-polluted text")
	}
}

func TestExtractVerifyURL(t *testing.T) {
	cases := []struct {
		name    string
		subject string
		text    string
		html    string
		want    string
	}{
		{
			name:    "HTML 确认按钮提取并忽略底部退订与隐私政策",
			subject: "Verify your email address",
			html: `<div>
				<p>Welcome! Click below to confirm your account:</p>
				<a href="https://auth.example.com/verify?token=abc123xyz&amp;uid=9">Verify Email Address</a>
				<footer>
					<a href="https://example.com/privacy">Privacy Policy</a>
					<a href="https://example.com/unsubscribe?id=9">Unsubscribe</a>
				</footer>
			</div>`,
			want: "https://auth.example.com/verify?token=abc123xyz&uid=9",
		},
		{
			name:    "中文纯文本绑定激活链接提取",
			subject: "[开发者社区]--绑定邮箱激活",
			text:    "欢迎加入，请点击链接激活： https://passport.example.org/BindUserEmail.aspx?LinkID=160206111238417x9b&AppID=14 。（3天内有效）",
			want:    "https://passport.example.org/BindUserEmail.aspx?LinkID=160206111238417x9b&AppID=14",
		},
		{
			name:    "纯官网首页或支持页不误判为验证链接",
			subject: "云服务订阅到期提醒",
			text:    "您的账户已到期。登录续费：https://portal.example.com 隐私政策 https://www.apple.com/legal/privacy",
			want:    "",
		},
		{
			name:    "账号安全告警邮件中的恢复账号与检查活动按钮提取",
			subject: "安全提醒",
			html: `<div>
				<p>我们检测到您的 Google 账号有新的登录活动。</p>
				<a href="https://accounts.google.com/RecoverAccount?fpOnly=1&amp;continue=https://myaccount.google.com">恢复账号</a>
				<a href="https://myaccount.google.com/privacy">隐私权</a>
			</div>`,
			want: "https://accounts.google.com/RecoverAccount?fpOnly=1&continue=https://myaccount.google.com",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractVerifyURL(tc.subject, tc.text, tc.html)
			if got != tc.want {
				t.Fatalf("ExtractVerifyURL() = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestIsTokenIsolatedUTF8AndSliceAround(t *testing.T) {
	isoCases := []struct {
		text  string
		token string
		want  bool
	}{
		{"请输入123456", "123456", true},
		{"今日849201", "849201", true},
		{"严518042", "518042", true},
		{"金额¥123456", "123456", false},
		{"价格￥123456", "123456", false},
		{"total $123456", "123456", false},
		{"code is 582910.", "582910", true},
		{"version 1280.50", "1280", false},
	}
	for _, tc := range isoCases {
		start := strings.Index(tc.text, tc.token)
		if start < 0 {
			t.Fatalf("token %q not found in %q", tc.token, tc.text)
		}
		got := isTokenIsolated(tc.text, start, start+len(tc.token))
		if got != tc.want {
			t.Fatalf("isTokenIsolated(%q, %q) = %v, want %v", tc.text, tc.token, got, tc.want)
		}
	}

	// 验证 sliceAroundUTF8 在任意字节预算下都不会在多字节中文或四字节表情符号中间截断
	sample := "尊敬的中文用户您好，您的安全验证码是123456，请在十分钟内输入🎉完成登录验证。"
	start := strings.Index(sample, "123456")
	end := start + len("123456")
	for budget := 1; budget <= 40; budget++ {
		before, after := sliceAroundUTF8(sample, start, end, budget, budget)
		if !utf8.ValidString(before) {
			t.Fatalf("budget=%d: invalid UTF-8 in before slice: %x", budget, before)
		}
		if !utf8.ValidString(after) {
			t.Fatalf("budget=%d: invalid UTF-8 in after slice: %x", budget, after)
		}
		if len(before) > budget || len(after) > budget {
			t.Fatalf("budget=%d: slice exceeded byte budget: len(before)=%d len(after)=%d", budget, len(before), len(after))
		}
	}
}
