package otp

import "testing"

func TestExtractOTP(t *testing.T) {
	cases := []struct {
		name    string
		subject string
		text    string
		html    string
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
			name:    "中文 163/QQ 服务验证码与色值年份抗干扰",
			subject: "【网易帐号中心】安全验证",
			html:    `<html><head><style>.box{color:#163888;padding:20px;}</style></head><body><div>亲爱的 user123456@163.com，您的安全码为：</div><div style="font-size:28px;color:#336699"><b>904217</b></div><footer>网易公司版权所有 1997-2026</footer></body></html>`,
			want:    "904217",
		},
		{
			name:    "字母数字混合验证码",
			subject: "Your Steam Guard confirmation",
			text:    "Here is the Steam Guard login code you need to login: 8K4M9",
			want:    "8K4M9",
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
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Extract(tc.subject, tc.text, tc.html)
			if got != tc.want {
				t.Fatalf("Extract() = %q, want %q", got, tc.want)
			}
		})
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
