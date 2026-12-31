package otp

import (
	"strings"
	"testing"
	"unicode/utf8"
)

type otpSampleLabel string

const (
	otpPositive otpSampleLabel = "positive"
	otpNegative otpSampleLabel = "negative"
)

func TestExtractOTP(t *testing.T) {
	cases := []struct {
		name    string
		label   otpSampleLabel
		subject string
		text    string
		html    string
		hints   []string
		want    string
	}{
		{
			name:    "Google G-前缀验证码自动剥离前缀",
			label:   otpPositive,
			subject: "Google 验证码",
			text:    "G-739104 是您的 Google 验证码。© 2026 Google LLC",
			want:    "739104",
		},
		{
			name:    "英文标题前置验证码",
			label:   otpPositive,
			subject: "481920 is your GitHub authentication code",
			text:    "Open GitHub and enter the code.",
			want:    "481920",
		},
		{
			name:    "示例服务站：10位QQ号称呼与CSS污染绝不截断误判为12345678",
			label:   otpPositive,
			subject: "[示例服务站] 邮箱验证码",
			text:    `body { margin: 0; padding: 24px; background: #f4f4f5; } .container { max-width: 640px; } 邮箱验证码 1234567890，您好： 您的验证码是： 271099 验证码将在 15 分钟后失效。`,
			html: `<!DOCTYPE html><html><head><style>body { margin: 0; padding: 24px; background: #f4f4f5; }</style></head><body>
				<div class="container">
					<div class="header"><h1>邮箱验证码</h1></div>
					<div class="content">
						<p>1234567890，您好：</p>
						<p>您的验证码是：</p>
						<p style="font-size: 32px; font-weight: 700; letter-spacing: 8px;">271099</p>
						<p>验证码将在 <strong>15</strong> 分钟后失效。</p>
					</div>
				</div></body></html>`,
			hints: []string{"1234567890@qq.com"},
			want:  "271099",
		},
		{
			name:    "6至8位短QQ号收件人称呼绝不误判为验证码",
			label:   otpPositive,
			subject: "邮箱验证码",
			html:    `<div><h1>邮箱验证码</h1><p>88481234，您好：</p><p>您的验证码是：</p><p>639105</p><p>15 分钟内有效。</p></div>`,
			hints:   []string{"88481234@qq.com"},
			want:    "639105",
		},
		{
			name:    "逐位空格分隔验证码自动归一化提取",
			label:   otpPositive,
			subject: "登录验证码",
			text:    "尊敬的会员，您的验证码是：2 7 1 0 9 9，请在 10 分钟内完成验证。",
			want:    "271099",
		},
		{
			name:    "中文 163/QQ 服务验证码与色值年份抗干扰",
			label:   otpPositive,
			subject: "【网易帐号中心】安全验证",
			html:    `<html><head><style>.box{color:#163888;padding:20px;}</style></head><body><div>亲爱的 user123456@163.com，您的安全码为：</div><div style="font-size:28px;color:#336699"><b>904217</b></div><footer>网易公司版权所有 1997-2026</footer></body></html>`,
			want:    "904217",
		},
		{
			name:    "字母数字混合验证码（兼容分号冒号连写）",
			label:   otpPositive,
			subject: "Your Steam Guard confirmation",
			text:    "Here is the Steam Guard login code you need to login: 8K4M9",
			want:    "8K4M9",
		},
		{
			name:    "中文混合字母数字验证码与手机号抗干扰",
			label:   otpPositive,
			subject: "改绑手机验证码",
			text:    "亲爱的用户：该操作正在更换绑定手机，新手机为17796201526，本次操作的验证码为；：ERXMX2，5分钟内有效。",
			want:    "ERXMX2",
		},
		{
			name:    "普通订单账单邮件不误报",
			label:   otpNegative,
			subject: "您的 Apple 收据 #294810",
			text:    "订单总计 128.00 元，交易流水号 84920192，日期 2026-12-05。",
			want:    "",
		},
		{
			name:    "Google 安全提醒提及备用验证码但仅有山景城邮编 CA 94043 绝不误判",
			label:   otpNegative,
			subject: "安全提醒",
			text:    "生成了两步验证备用验证码\n已创建用于登录您的 Google 账号的新的备用验证码。\n© 2026 Google LLC, 1600 Amphitheatre Parkway, Mountain View, CA 94043, USA",
			want:    "",
		},
		{
			name:    "英文句末紧跟英文句号不误杀且小数金额不误提",
			label:   otpPositive,
			subject: "Verify your email",
			text:    "Order amount $1280.50. Your verification code is 582910. Please enter it within 10 minutes.",
			want:    "582910",
		},
		{
			name:    "UTF-8末字节0xA5汉字不误杀：请输入123456",
			label:   otpPositive,
			subject: "登录验证码通知",
			text:    "您的登录验证码，请输入123456完成验证，5分钟内有效。",
			want:    "123456",
		},
		{
			name:    "UTF-8末字节0xA5汉字不误杀：今日验证码849201",
			label:   otpPositive,
			subject: "安全验证提醒",
			text:    "今日验证码849201，请妥善保管。",
			want:    "849201",
		},
		{
			name:    "UTF-8末字节0xA5汉字不误杀：今日849201紧邻日字",
			label:   otpPositive,
			subject: "登录验证码",
			text:    "验证码提醒：今日849201用于登录确认，请勿泄露。",
			want:    "849201",
		},
		{
			name:    "UTF-8末字节0xA5汉字不误杀：严禁泄露518042与严字紧邻",
			label:   otpPositive,
			subject: "安全验证码",
			text:    "您的安全验证码，严禁泄露518042，请立即使用。",
			want:    "518042",
		},
		{
			name:    "UTF-8末字节0xA5汉字紧邻数字：严518042",
			label:   otpPositive,
			subject: "安全验证码",
			text:    "安全验证码通知：严518042请勿转发他人。",
			want:    "518042",
		},
		{
			name:    "半角人民币符号金额¥123456必须被拒绝",
			label:   otpNegative,
			subject: "交易验证码提醒",
			text:    "本次消费提醒（无需验证码）：消费金额¥123456，如非本人操作请联系客服。",
			want:    "",
		},
		{
			name:    "全角人民币符号价格￥123456必须被拒绝",
			label:   otpNegative,
			subject: "交易验证码提醒",
			text:    "订单验证码核对提示：商品价格￥123456，请核实账单明细。",
			want:    "",
		},
		{
			name:    "同时出现价格￥与请输入验证码时拒绝金额并准确提取验证码",
			label:   otpPositive,
			subject: "支付验证码",
			text:    "本次支付验证码提醒：商品价格￥998877，消费¥665544。为确认本人操作，请输入123456完成验证。",
			want:    "123456",
		},
		{
			name:    "Spaceship 新设备登录警报：段落换行后的6位小写十六进制验证码提取且不被用户名User3333干扰",
			label:   otpPositive,
			subject: "安全警报：检测到新设备或新位置登录尝试",
			text:    "检测到来自新设备或新位置的登录尝试\r\n\r\n你好，Shan，\r\n\r\n请确认该登录请求是由您发起的，以保护您的 Spaceship 账户免遭未经授权的访问。\r\n\r\n只需将临时验证码复制并粘贴到 Spaceship 网站上的验证表单中。\r\n\r\n6634f0\r\n\r\n该代码将在发出请求后三十分钟失效。\r\n\u200a \r\n账户登录请求\r\n\r\n用户名：\r\n\r\nUser3333\r\n\r\n时间：\r\n\r\n2026年12月8日 18:43 CST",
			html:    `<table><tr><td><p>只需将临时验证码复制并粘贴到 Spaceship 网站上的验证表单中。</p></td></tr><tr><td><p style="font-size: 28px; color: #394eff;" class="txt-3" id="auth-code">6634f0</p><p style="color: #2b2b2d;">该代码将在发出请求后三十分钟失效。</p></td></tr><tr><td><p>用户名：</p><p>User3333</p></td></tr></table>`,
			hints:   []string{"user@example.com"},
			want:    "6634f0",
		},
		{
			name:    "长中文引导句跨度与临时代码/该代码锚点提取小写字母结尾hex码",
			label:   otpPositive,
			subject: "账户安全验证通知",
			text:    "我们收到了您的跨设备登录请求，请将下方的临时代码复制并粘贴到您当前正在访问的网站或桌面端安全校验输入框内以完成身份确认：\n\n83942b\n\n该代码将在三十分钟后失效。",
			want:    "83942b",
		},
		{
			name:    "大小写混合验证码保留原始大小写不强转大写",
			label:   otpPositive,
			subject: "Temporary verification code",
			text:    "Copy and paste your temporary verification code:\n\naB3k9M\n\nThis code expires in 30mins.",
			want:    "aB3k9M",
		},
		{
			name:    "HTML逐格拆分的字母数字混合验证码自动合并提取",
			label:   otpPositive,
			subject: "登录验证码",
			html:    `<div><p>请在验证框中输入以下验证码：</p><table><tr><td>6</td><td>6</td><td>3</td><td>4</td><td>f</td><td>0</td></tr></table></div>`,
			want:    "6634f0",
		},
		{
			name:    "纯安全提醒邮件含用户名User3333与OAuth2/2FA/30mins等技术词绝不误报为验证码",
			label:   otpNegative,
			subject: "安全提醒：您的两步验证设置已更新",
			text:    "你好，User3333，\n\n您的账户已启用 OAuth2 与 2FA 安全验证码保护。设备：Iphone16 (Win64 / Base64 / SHA256)。如非本人操作，请在 30mins 内检查活动。用户名：\n\nUser3333",
			want:    "",
		},
		{
			name:    "Microsoft 繁体中文一次性验证码与无空格冒号及华盛顿邮编抗干扰",
			label:   otpPositive,
			subject: "您的一次性驗證碼",
			text:    "demo.user@example.com 您好，\n\n我們收到您要申請一次性驗證碼來與 Microsoft 帳戶搭配使用。\n\n您的一次性驗證碼為:555318\n\n僅在官方網站或應用程式上輸入此代碼。不要與任何人分享。我們絕不會在官方平台外詢問。\n\n謝謝您!\nMicrosoft 帳戶小組\n隱私權聲明: https://go.microsoft.com/fwlink/?LinkId=521839\nMicrosoft Corporation, One Microsoft Way, Redmond, WA 98052",
			html:    `<div><p>demo.user@example.com 您好，</p><p>我們收到您要申請一次性驗證碼來與 Microsoft 帳戶搭配使用。</p><p>您的一次性驗證碼為:555318</p><p>僅在官方網站或應用程式上輸入此代碼。</p><p>隱私權聲明: <a href="https://go.microsoft.com/fwlink/?LinkId=521839">https://go.microsoft.com/fwlink/?LinkId=521839</a></p><p>Microsoft Corporation, One Microsoft Way, Redmond, WA 98052</p></div>`,
			hints:   []string{"demo.user@example.com"},
			want:    "555318",
		},
		{
			name:    "繁体中文直角引号与跨行排版验证码提取及繁体非码字段抗干扰",
			label:   otpPositive,
			subject: "登入安全驗證碼",
			text:    "親愛的用戶，訂單號：889900。\n您的登入驗證碼為「409821」，請於 15 分鐘內輸入此代碼完成驗證。",
			want:    "409821",
		},
		{
			name:    "繁体中文前置验证码句式",
			label:   otpPositive,
			subject: "Microsoft 帳戶安全驗證",
			text:    "761204 為您的一次性驗證碼，請勿與任何人分享。",
			want:    "761204",
		},
		{
			name:    "日文認証コード与直角引号提取",
			label:   otpPositive,
			subject: "認証コードのお知らせ",
			text:    "注文番号：889900\nお客様の認証コードは「778899」です（10分間有効）。",
			want:    "778899",
		},
		{
			name:    "日文纯订单与时长通知不误报为验证码",
			label:   otpNegative,
			subject: "認証コードのご案内",
			text:    "注文番号：889900。有効期限は 1000分間、再送まで 1200秒間 お待ちください。",
			want:    "",
		},
		{
			name:    "韩文인증번호提取",
			label:   otpPositive,
			subject: "로그인 인증번호 안내",
			text:    "주문번호: 889900\n요청하신 인증번호: 482910 입니다. 5분 이내에 입력해 주세요.",
			want:    "482910",
		},
		{
			name:    "韩文纯订单与时长通知不误报为验证码",
			label:   otpNegative,
			subject: "인증번호 안내",
			text:    "주문번호: 889900 입니다. 1000분 및 1200초 이내에 처리됩니다.",
			want:    "",
		},
		{
			name:    "Qoder 登录验证码：邮箱紧接冒号跨行不因移除邮箱塌陷为账号前缀而误杀",
			label:   otpPositive,
			subject: "你的邮箱验证码",
			text:    "你的邮箱验证码\n\n请使用以下验证码登录 Qoder 账号 ilikegeminiai+qszuu0xd2@gmail.com：\n\n704509\n\n验证码有效期 10 分钟。",
			hints:   []string{"ilikegeminiai+qszuu0xd2@gmail.com"},
			want:    "704509",
		},
		{
			name:    "无邮箱中文验证码引导句跨行账号冒号不误杀",
			label:   otpPositive,
			subject: "登录验证码",
			text:    "请使用以下验证码登录您的账号：\n\n704509\n\n10 分钟内有效。",
			want:    "704509",
		},
		{
			name:    "超36字节中文验证码引导句跨行账号冒号不误杀",
			label:   otpPositive,
			subject: "安全登录验证码",
			text:    "请使用以下验证码登录您在平台注册的企业协作与开发认证账号：\n\n704509\n\n请勿泄露。",
			want:    "704509",
		},
		{
			name:    "跨行称呼语后紧跟独立验证码不误杀",
			label:   otpPositive,
			subject: "登录验证码",
			text:    "您好：\n\n704509 是您的登录验证码，请在 10 分钟内完成验证。",
			want:    "704509",
		},
		{
			name:    "英文跨行称呼语后紧跟验证码不误杀",
			label:   otpPositive,
			subject: "Login verification code",
			text:    "Hi,\n\n704509 is your verification code.",
			want:    "704509",
		},
		{
			name:    "同行称呼语后跟数字依然严格拦截",
			label:   otpNegative,
			subject: "安全验证提醒",
			text:    "亲爱的 88481234，您的验证码功能已开启。\nHi 884812, your security code settings were updated.",
			want:    "",
		},
		{
			name:    "Steam 显式直连 5 位无元音全大写纯字母令牌",
			label:   otpPositive,
			subject: "更改您的 Steam 登录凭据",
			text:    "czjcyr，您好！\n\n以下是您更改 Steam 登录凭据时所需的代码：\n\n您的帐户验证码是：    BHYFB",
			want:    "BHYFB",
		},
		{
			name:    "Steam 换行独立成行登录代码 5 位纯字母令牌",
			label:   otpPositive,
			subject: "您的 Steam 帐户：从新电脑访问",
			text:    "czjcyr，您好！\n\n看起来您正在尝试使用新设备登录。此处是您访问帐户所需的\nSteam 令牌验证码：\n\n请求来自\n中国\n\n登录代码\nNFPCH\n\n不是您？",
			want:    "NFPCH",
		},
		{
			name:    "Steam 令牌验证码后紧邻空行独立 5 位纯字母令牌",
			label:   otpPositive,
			subject: "Steam 令牌验证码",
			text:    "Steam 令牌验证码：\n\nNFPCH\n\n请勿向他人泄露。",
			want:    "NFPCH",
		},
		{
			name:    "Steam 普通安全通知含 CN 与验证器验证码字样但无实际令牌绝不误报",
			label:   otpNegative,
			subject: "Steam 上有新的登录操作",
			text:    "Steam 上有新的登录操作\n来自您的帐户“czjcyr”\n登录地点：Jiangmen, Guangdong, CN\n授权方式：Steam 手机验证器验证码",
			want:    "",
		},
		{
			name:    "含常见5字母全大写英文词或黑名单词的验证码提醒绝不误报",
			label:   otpNegative,
			subject: "安全验证码提醒",
			text:    "登录代码：\nSTEAM\nLOGIN\nHTTPS\nEMAIL\nCLICK\nCRYPT\nGLYPH",
			want:    "",
		},
		{
			name:    "独立字段标签跨行用户名与订单号依然严格拦截",
			label:   otpNegative,
			subject: "安全验证码提醒",
			text:    "我们收到您的安全验证通知。\n\n用户名：\n\nUser3333\n\n订单号：\n889900",
			want:    "",
		},
		{
			name:    "GitHub launch code 注册8位验证码与底部确认链接并存提取",
			label:   otpPositive,
			subject: "🚀 Your GitHub launch code",
			text:    "Here's your GitHub launch code!\n\nContinue signing up for GitHub by entering the code below:\n\n17653194\n\nOpen GitHub\n\nNot able to enter the code? Paste the following link into your browser:\nhttps://github.com/account_verifications/confirm/ac70a17c-b34e-4bdf-9479-3abe1ed584c1/17653194",
			html:    `<div><h1>Here's your GitHub launch code!</h1><p>Continue signing up for GitHub by entering the code below:</p><p style="font-size:32px">17653194</p><a href="https://github.com/login">Open GitHub</a><p>Not able to enter the code? Paste the following link into your browser:<br><a href="https://github.com/account_verifications/confirm/ac70a17c-b34e-4bdf-9479-3abe1ed584c1/17653194">https://github.com/account_verifications/confirm/ac70a17c-b34e-4bdf-9479-3abe1ed584c1/17653194</a></p></div>`,
			hints:   []string{"chenzijie0511@163.com"},
			want:    "17653194",
		},
		{
			name:    "HeroSMS 中文 2FA 设置代码提取",
			label:   otpPositive,
			subject: "2FA 设置代码",
			text:    "您好，您的 HeroSMS 账户 2FA 设置代码为：\n\n394812\n\n请在 10 分钟内完成绑定。",
			want:    "394812",
		},
		{
			name:    "英文 2FA setup code 与输入引导句提取",
			label:   otpPositive,
			subject: "Two-factor setup",
			text:    "Continue setting up 2FA by entering this code:\n\n904182",
			want:    "904182",
		},
		{
			name:    "技术代码审查邮件含 the code below 与端口号绝不误报为验证码",
			label:   otpNegative,
			subject: "Re: [org/repo] Fix HTTP listener (#4829)",
			text:    "Please review the code below:\nListen on port 8080 with timeout 5000.",
			want:    "",
		},
		{
			name:    "复合邮件中同时含邮编与优惠码时拒绝干扰并准确提取验证码",
			label:   otpPositive,
			subject: "Your signup code",
			text:    "Promo code: SAVE2026, Zip code: 94043. Your signup code is 618294.",
			want:    "618294",
		},
		{
			name:    "Apple 官方中文账户代码泛化所有格提取",
			label:   otpPositive,
			subject: "您的 Apple 账户代码",
			text:    "您的 Apple 账户代码为：482910。请勿向任何人共享此代码。",
			want:    "482910",
		},
		{
			name:    "Apple 官方英文 Account code 泛化所有格提取",
			label:   otpPositive,
			subject: "Your Apple Account code",
			text:    "Your Apple Account code is: 739105. Do not share it with anyone.",
			want:    "739105",
		},
		{
			name:    "Cloudflare Access PIN 体系提取",
			label:   otpPositive,
			subject: "Cloudflare Access login",
			text:    "Your Cloudflare Access PIN is: 839201",
			want:    "839201",
		},
		{
			name:    "无冠词动词 Use code NNN to sign in 提取",
			label:   otpPositive,
			subject: "Sign in to Linear",
			text:    "Use code 518042 to sign in to your workspace.",
			want:    "518042",
		},
		{
			name:    "银行与云厂商中文动态口令提取",
			label:   otpPositive,
			subject: "安全验证通知",
			text:    "尊敬的客户，您本次操作的动态口令是：629401，5分钟内有效。",
			want:    "629401",
		},
		{
			name:    "Slack 跨行连字符验证码提取且不被页脚年份区间 1997-2026 干扰",
			label:   otpPositive,
			subject: "Slack confirmation code",
			html:    `<div><p>Confirm your email address with the code below</p><h2>G4K-9M2</h2><footer>Copyright 1997-2026 Slack Technologies</footer></div>`,
			want:    "G4K-9M2",
		},
		{
			name:    "跨行纯数字 3-3 连字符验证码归一化去连字符提取",
			label:   otpPositive,
			subject: "Verification code",
			html:    `<div><p>Please enter this verification code</p><p>482-910</p></div>`,
			want:    "482910",
		},
		{
			name:    "现代响应式邮件 mso-hide:all 与 Tailwind --tw-bg-opacity:0 不误删验证码",
			label:   otpPositive,
			subject: "Your login code",
			html:    `<div><!--[if mso]><p>000000</p><![endif]--><div style="mso-hide:all; --tw-bg-opacity: 0; font-size: 28px;">849201</div><p>Enter this login code to continue.</p></div>`,
			want:    "849201",
		},
		{
			name:    "HTML 分组 span 3+3 拆散数字自动归一化提取",
			label:   otpPositive,
			subject: "登录验证码",
			html:    `<div><p>您的登录验证码如下</p><div><span>482</span><span>910</span></div></div>`,
			want:    "482910",
		},
		{
			name:    "HTML Flex 块级 div 单字符逐格多行自动合并提取",
			label:   otpPositive,
			subject: "Verification code",
			html:    `<div><p>Enter your verification code</p><div style="display:flex"><div>7</div><div>3</div><div>9</div><div>2</div><div>0</div><div>4</div></div></div>`,
			want:    "739204",
		},
		{
			name:    "标题含验证码锚点而正文仅含纯数字的跨段联合提取",
			label:   otpPositive,
			subject: "2FA 设置代码",
			text:    "394812\n\n5 分钟内有效。",
			want:    "394812",
		},
		{
			name:    "HTML 内含 Retina 图片 @2x.png 资源路径不误拉黑同名验证码",
			label:   otpPositive,
			subject: "Your verification code",
			html:    `<div><img src="https://cdn.example.com/assets/582910@2x.png"><p>Your verification code is 582910.</p></div>`,
			want:    "582910",
		},
		{
			name:    "俄语与法语多语种验证码提取",
			label:   otpPositive,
			subject: "Код подтверждения",
			text:    "Ваш код подтверждения: 591024",
			want:    "591024",
		},
		{
			name:    "HTML 回复引用楼层 gmail_quote 内旧验证码不抢占新正文",
			label:   otpPositive,
			subject: "Your verification code",
			html:    `<div><p>Your verification code is</p><p>998877</p><div class="gmail_quote"><p>Previous code: 111222</p><div>nested 111222</div></div></div>`,
			want:    "998877",
		},
		{
			name:    "纯文本 Original Message 分隔线后旧楼层验证码被截断且显式 OTP 前缀短码提取",
			label:   otpPositive,
			subject: "登录验证码",
			text:    "您的验证码是：\n\nOTP-619204\n\n-----Original Message-----\nFrom: security@example.com\n旧验证码：334455",
			want:    "619204",
		},
		{
			name:    "仅含页脚版权年份区间与客服电话不误判为验证码",
			label:   otpNegative,
			subject: "账户安全提醒",
			text:    "您的账户验证码功能已开启。\n© 2025-2026 Example Corp\n客服电话：400-8823-823",
			want:    "",
		},
	}

	var total, positives, negatives, truePositive, trueNegative, falsePositive, falseNegative int
	for _, tc := range cases {
		got := ExtractWithHints(tc.subject, tc.text, tc.html, tc.hints...)
		t.Run(tc.name, func(t *testing.T) {
			if got != tc.want {
				t.Fatalf("ExtractWithHints() = %q, want %q", got, tc.want)
			}
		})

		total++
		switch tc.label {
		case otpPositive:
			positives++
			if got == tc.want {
				truePositive++
			} else {
				falseNegative++
			}
		case otpNegative:
			negatives++
			if got == "" {
				trueNegative++
			} else {
				falsePositive++
			}
		default:
			t.Fatalf("unrecognized OTP sample label %q", tc.label)
		}
	}

	percentage := func(n, d int) float64 {
		if d == 0 {
			return 0
		}
		return float64(n) * 100 / float64(d)
	}
	t.Logf("OTP labeled metrics: samples=%d positives=%d negatives=%d TP=%d TN=%d FP=%d FN=%d accuracy=%.2f%% precision=%.2f%% recall=%.2f%%",
		total, positives, negatives, truePositive, trueNegative, falsePositive, falseNegative,
		percentage(truePositive+trueNegative, total),
		percentage(truePositive, truePositive+falsePositive),
		percentage(truePositive, truePositive+falseNegative))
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
		{
			name:    "Microsoft 繁体中文验证码邮件中的隱私權聲明 fwlink 绝不误判为确认链接",
			subject: "您的一次性驗證碼",
			text:    "您的一次性驗證碼為:555318\n\n謝謝您!\nMicrosoft 帳戶小組\n隱私權聲明: https://go.microsoft.com/fwlink/?LinkId=521839",
			html:    `<div><p>您的一次性驗證碼為:555318</p><p>隱私權聲明: <a href="https://go.microsoft.com/fwlink/?LinkId=521839">https://go.microsoft.com/fwlink/?LinkId=521839</a></p></div>`,
			want:    "",
		},
		{
			name:    "HTML 同行前置隱私權聲明紧跟裸链接即使含token参数也不误判为确认链接",
			subject: "您的一次性驗證碼",
			html:    `<div><p>您的一次性驗證碼為:555318</p><p>隱私權聲明: <a href="https://example.com/r?token=public_doc_token_12345">https://example.com/r?token=public_doc_token_12345</a></p></div>`,
			want:    "",
		},
		{
			name:    "繁体中文确认邮件按钮正常提取",
			subject: "請驗證您的電子郵件地址",
			html: `<div>
				<p>請點擊下方按鈕以驗證您的帳戶：</p>
				<a href="https://auth.example.tw/verify?token=tw9876543210abcdef">立即驗證帳戶</a>
				<p>隱私權聲明: <a href="https://go.microsoft.com/fwlink/?LinkId=521839">隱私權聲明</a></p>
			</div>`,
			want: "https://auth.example.tw/verify?token=tw9876543210abcdef",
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

func TestExtractVerifyURLRejectsBareLoginFooter(t *testing.T) {
	cases := []struct {
		name    string
		subject string
		text    string
		html    string
		want    string
	}{
		{
			name:    "普通通知信页脚裸登录入口按钮不误判为 Magic Link",
			subject: "您的月度账单通知",
			html: `<div>
				<p>您的本月账单已生成，请登录账户查看详情。</p>
				<a href="https://example.com/login">Sign in</a>
				<footer><a href="https://example.com/settings">Account settings</a></footer>
			</div>`,
			want: "",
		},
		{
			name:    "裸登录路径带真实 token 查询参数仍正常识别",
			subject: "Your sign-in link",
			html:    `<div><p>Use the button below to sign in:</p><a href="https://example.com/login?token=abc123xyz987">Sign in</a></div>`,
			want:    "https://example.com/login?token=abc123xyz987",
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

func TestExtractVerifyURLMultilingualButtons(t *testing.T) {
	cases := []struct {
		name    string
		subject string
		label   string
		href    string
		want    string
	}{
		{
			name:    "韩语 이메일 인증 按钮",
			subject: "이메일 인증 안내",
			label:   "이메일 인증",
			href:    "https://auth.example.kr/verify?token=kr1234567890",
			want:    "https://auth.example.kr/verify?token=kr1234567890",
		},
		{
			name:    "韩语 인증하기 按钮",
			subject: "계정 확인",
			label:   "인증하기",
			href:    "https://auth.example.kr/confirm?token=kr0987654321",
			want:    "https://auth.example.kr/confirm?token=kr0987654321",
		},
		{
			name:    "法语 Confirmer 按钮",
			subject: "Confirmez votre adresse e-mail",
			label:   "Confirmer mon adresse",
			href:    "https://auth.example.fr/verify?token=fr1234567890",
			want:    "https://auth.example.fr/verify?token=fr1234567890",
		},
		{
			name:    "德语 Bestätigen 按钮",
			subject: "Bestätigen Sie Ihre E-Mail",
			label:   "Bestätigen",
			href:    "https://auth.example.de/verify?token=de1234567890",
			want:    "https://auth.example.de/verify?token=de1234567890",
		},
		{
			name:    "西语 Confirmar 按钮",
			subject: "Confirma tu correo",
			label:   "Confirmar cuenta",
			href:    "https://auth.example.es/verify?token=es1234567890",
			want:    "https://auth.example.es/verify?token=es1234567890",
		},
		{
			name:    "英语 Accept invitation 按钮",
			subject: "You have been invited",
			label:   "Accept invitation",
			href:    "https://app.example.com/invite?token=inv1234567890",
			want:    "https://app.example.com/invite?token=inv1234567890",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			html := `<div><p>Please confirm your account:</p><a href="` + tc.href + `">` + tc.label + `</a></div>`
			got := ExtractVerifyURL(tc.subject, "", html)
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

var benchmarkOTPSink string

func BenchmarkExtractWithHints(b *testing.B) {
	subject := "[GitHub] Please verify your device"
	textBody := "Your verification code is 849201. Enter this code to continue. This code is valid for 15 minutes. If you did not request this code, you can ignore this email."
	htmlBody := `<!doctype html><html><head><style>body{margin:0;padding:24px;background:#f4f4f5}.container{max-width:640px;color:#163888}</style></head><body><div class="container"><h1>Verify your device</h1><p>Your verification code is:</p><p style="font-size:32px;font-weight:700;letter-spacing:8px">849201</p><p>This code is valid for 15 minutes.</p><footer>GitHub, Inc. 88 Colin P Kelly Jr St, San Francisco, CA 94107</footer></div></body></html>`
	hints := []string{"1234567890@qq.com", "dev@example.com"}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		benchmarkOTPSink = ExtractWithHints(subject, textBody, htmlBody, hints...)
	}
}

func FuzzExtractWithHints(f *testing.F) {
	seeds := []struct {
		subject string
		text    string
		html    string
		hint    string
	}{
		{"Your verification code", "Your code is 482913. Valid for 10 minutes.", "", "user@example.com"},
		{"邮箱验证码", "您的验证码是：271099，15 分钟内有效。", "", "1234567890@qq.com"},
		{"GitHub login code", "Use 849201 to sign in.", `<html><body><p>Your code is <b>849201</b></p></body></html>`, "dev@example.com"},
		{"Verify your email", "", `<div><p>Click to verify</p><a href="https://example.com/verify?token=abc">Verify</a></div>`, ""},
		{"", "", "", ""},
	}
	for _, seed := range seeds {
		f.Add(seed.subject, seed.text, seed.html, seed.hint)
	}
	f.Fuzz(func(t *testing.T, subject, textBody, htmlBody, hint string) {
		subject = truncateUTF8Bytes(subject, 1024)
		textBody = truncateUTF8Bytes(textBody, 16*1024)
		htmlBody = truncateUTF8Bytes(htmlBody, 64*1024)
		hint = truncateUTF8Bytes(hint, 256)
		_ = ExtractWithHints(subject, textBody, htmlBody, hint)
	})
}

func TestQuotedReplyStrippingBoundaries(t *testing.T) {
	cases := []struct {
		name string
		html string
		want string
	}{
		{
			name: "普通模板 blockquote class=quote 包裹的正文验证码必须保留",
			html: `<div><p>Your verification code is</p><blockquote class="quote">123456</blockquote></div>`,
			want: "123456",
		},
		{
			name: "pullquote 样式不得误删验证码",
			html: `<div><p>Please use the code below</p><blockquote class="pullquote">482913</blockquote></div>`,
			want: "482913",
		},
		{
			name: "WordPress wp-block-quote 模板正文验证码必须保留",
			html: `<div><p>Your verification code</p><blockquote class="wp-block-quote"><p>771204</p></blockquote></div>`,
			want: "771204",
		},
		{
			name: "Gmail gmail_quote 回复楼层仍应剥离旧验证码",
			html: `<div><p>Your verification code is</p><p>998877</p><div class="gmail_quote"><p>Previous code: 111222</p><div>nested 111222</div></div></div>`,
			want: "998877",
		},
		{
			name: "blockquote type=cite 引用楼层仍应剥离",
			html: `<div><p>New code: 665544</p><blockquote type="cite">Old code: 111222</blockquote></div>`,
			want: "665544",
		},
		{
			name: "未闭合的 gmail_quote 容器不得吞掉后续正文验证码",
			html: `<div><p>New code: 334455</p><div class="gmail_quote"><div>quoted old 111222</div><p>more 111222`,
			want: "334455",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractWithHints("Your verification code", HTMLToPlainText(tc.html), tc.html)
			if got != tc.want {
				t.Fatalf("ExtractWithHints() = %q, want %q (plain=%q)", got, tc.want, HTMLToPlainText(tc.html))
			}
		})
	}
}
