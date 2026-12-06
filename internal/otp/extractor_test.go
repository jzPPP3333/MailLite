package otp

import (
	"strings"
	"testing"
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
