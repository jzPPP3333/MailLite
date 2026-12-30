package mail

import (
	"errors"
	"fmt"
	"net/netip"
	"strings"

	"github.com/emersion/go-imap/v2"
)

// ProviderPreset 定义主流邮箱服务商的 IMAP 连接参数、推荐认证方式与官方授权码获取直达链接
type ProviderPreset struct {
	Provider            string `json:"provider"`
	Label               string `json:"label"`
	DomainDesc          string `json:"domain_desc"`
	Category            string `json:"category"`
	Badge               string `json:"badge"`
	IMAPHost            string `json:"imap_host"`
	IMAPPort            int    `json:"imap_port"`
	DefaultProxyMode    string `json:"default_proxy_mode"`
	NeedsIMAPID         bool   `json:"needs_imap_id"`
	RecommendedAuthType string `json:"recommended_auth_type,omitempty"`
	PersonalMicrosoft   bool   `json:"personal_microsoft,omitempty"`
	DetectedViaMX       bool   `json:"detected_via_mx,omitempty"`
	MXHost              string `json:"mx_host,omitempty"`
	ForwardingOnlyHint  string `json:"forwarding_only_hint,omitempty"`
	AuthHint            string `json:"auth_hint"`
	AuthURL             string `json:"auth_url"`
	AuthButtonLabel     string `json:"auth_button_label"`
	SecondaryURL        string `json:"secondary_url,omitempty"`
	SecondaryLabel      string `json:"secondary_label,omitempty"`
}

var builtinPresets = map[string]ProviderPreset{
	"gmail": {
		Provider:            "gmail",
		Label:               "Gmail",
		DomainDesc:          "gmail.com · Google 账户",
		Category:            "personal",
		Badge:               "16位应用密码",
		IMAPHost:            "imap.gmail.com",
		IMAPPort:            993,
		DefaultProxyMode:    "auto_proxy",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "先确认账号已开启「两步验证」，再点击下方按钮直达生成 16 位「应用专用密码」（粘贴时自带空格会自动去除）。",
		AuthURL:             "https://myaccount.google.com/apppasswords",
		AuthButtonLabel:     "直达生成 Google 应用专用密码",
		SecondaryURL:        "https://myaccount.google.com/signinoptions/two-step-verification",
		SecondaryLabel:      "开启两步验证",
	},
	"qq": {
		Provider:            "qq",
		Label:               "QQ 邮箱",
		DomainDesc:          "qq.com / foxmail.com",
		Category:            "personal",
		Badge:               "16位授权码",
		IMAPHost:            "imap.qq.com",
		IMAPPort:            993,
		DefaultProxyMode:    "direct",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "点击下方按钮进入 QQ 邮箱账号与安全页，开启「POP3/IMAP 服务」后点击「生成授权码」获取 16 位纯字母授权码。",
		AuthURL:             "https://wx.mail.qq.com/account",
		AuthButtonLabel:     "直达 QQ 邮箱开启与生成授权码",
	},
	"163": {
		Provider:            "163",
		Label:               "网易 163 邮箱",
		DomainDesc:          "163.com / yeah.net",
		Category:            "personal",
		Badge:               "客户端授权码",
		IMAPHost:            "imap.163.com",
		IMAPPort:            993,
		DefaultProxyMode:    "direct",
		NeedsIMAPID:         true,
		RecommendedAuthType: "password",
		AuthHint:            "登录网页版后点击顶部「设置 -> POP3/SMTP/IMAP」，开启「IMAP/SMTP 服务」并新增客户端授权密码（内置 RFC 2971 防拦截）。",
		AuthURL:             "https://mail.163.com/",
		AuthButtonLabel:     "直达 163 邮箱设置开启授权码",
	},
	"126": {
		Provider:            "126",
		Label:               "网易 126 邮箱",
		DomainDesc:          "126.com · 网易通行证",
		Category:            "personal",
		Badge:               "客户端授权码",
		IMAPHost:            "imap.126.com",
		IMAPPort:            993,
		DefaultProxyMode:    "direct",
		NeedsIMAPID:         true,
		RecommendedAuthType: "password",
		AuthHint:            "登录 126 网页版后点击顶部「设置 -> POP3/SMTP/IMAP」，开启 IMAP 服务并新增授权密码。",
		AuthURL:             "https://mail.126.com/",
		AuthButtonLabel:     "直达 126 邮箱设置开启授权码",
	},
	"icloud": {
		Provider:            "icloud",
		Label:               "iCloud Mail",
		DomainDesc:          "icloud.com / me.com",
		Category:            "personal",
		Badge:               "App 专用密码",
		IMAPHost:            "imap.mail.me.com",
		IMAPPort:            993,
		DefaultProxyMode:    "auto_proxy",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "点击下方按钮登录 Apple 账户管理页，在「登录与安全 -> App 专用密码」中生成 xxxx-xxxx-xxxx-xxxx 专用密码接入。",
		AuthURL:             "https://account.apple.com/account/manage",
		AuthButtonLabel:     "直达 Apple 账户生成专用密码",
	},
	"outlook": {
		Provider:            "outlook",
		Label:               "Outlook / Hotmail",
		DomainDesc:          "outlook.com / hotmail.com",
		Category:            "personal",
		Badge:               "OAuth2 登录",
		IMAPHost:            "outlook.office365.com",
		IMAPPort:            993,
		DefaultProxyMode:    "auto_proxy",
		NeedsIMAPID:         false,
		RecommendedAuthType: "oauth2",
		AuthHint:            "支持全球个人 Outlook / Hotmail / Live 及 Microsoft 365 邮箱通过原生 OAuth2 (XOAUTH2) 免密码登录，个人号支持免注册公共兼容配置或自建 Entra 应用；仍开放基本认证的企业 Exchange 也可切为密码模式。",
		AuthURL:             "https://outlook.live.com/mail/0/options/mail/forwarding",
		AuthButtonLabel:     "检查 Outlook IMAP 开关",
		SecondaryURL:        "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade",
		SecondaryLabel:      "Entra 应用注册（需已有目录）",
	},
	"linuxdo": {
		Provider:            "linuxdo",
		Label:               "LINUX DO 邮箱",
		DomainDesc:          "linux.do · 社区专属邮箱",
		Category:            "personal",
		Badge:               "认证令牌",
		IMAPHost:            "mail.linux.do",
		IMAPPort:            993,
		DefaultProxyMode:    "auto_proxy",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "推荐使用在 LINUX DO Mail 后台生成的专用「认证令牌」作为密码接入（也可使用邮箱密码，切勿填写论坛主站密码）；IMAP 与 SMTP 服务器均为 mail.linux.do（993 / 465 TLS）。",
		AuthURL:             "https://webmail.linux.do/admin/token/list",
		AuthButtonLabel:     "直达生成认证令牌",
		SecondaryURL:        "https://webmail.linux.do/admin/client",
		SecondaryLabel:      "客户端配置页",
	},
	"yahoo": {
		Provider:            "yahoo",
		Label:               "Yahoo Mail",
		DomainDesc:          "yahoo.com · 雅虎邮箱",
		Category:            "personal",
		Badge:               "应用密码",
		IMAPHost:            "imap.mail.yahoo.com",
		IMAPPort:            993,
		DefaultProxyMode:    "auto_proxy",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "进入 Yahoo 账户安全设置页，点击底部「Generate app password（生成应用密码）」获取专用密码。",
		AuthURL:             "https://login.yahoo.com/account/security",
		AuthButtonLabel:     "直达 Yahoo 安全页生成密码",
	},
	"yandex": {
		Provider:            "yandex",
		Label:               "Yandex Mail",
		DomainDesc:          "yandex.com / yandex.ru",
		Category:            "personal",
		Badge:               "应用密码",
		IMAPHost:            "imap.yandex.com",
		IMAPPort:            993,
		DefaultProxyMode:    "auto_proxy",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "请先在 Yandex Mail 设置中勾选启用 IMAP 协议，再点击下方按钮直达生成邮件应用专用密码。",
		AuthURL:             "https://id.yandex.com/security/app-passwords",
		AuthButtonLabel:     "直达 Yandex 生成应用密码",
	},
	"exmail_qq": {
		Provider:            "exmail_qq",
		Label:               "腾讯企业邮箱",
		DomainDesc:          "exmail.qq.com · 微信企业邮",
		Category:            "enterprise",
		Badge:               "客户端密码",
		IMAPHost:            "imap.exmail.qq.com",
		IMAPPort:            993,
		DefaultProxyMode:    "direct",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "登录腾讯企业邮网页版，在「设置 -> 客户端设置」中开启客户端登录并生成客户端专用密码。",
		AuthURL:             "https://exmail.qq.com/login",
		AuthButtonLabel:     "打开腾讯企业邮箱后台",
	},
	"aliyun_qiye": {
		Provider:            "aliyun_qiye",
		Label:               "阿里企业邮箱",
		DomainDesc:          "qiye.aliyun.com · 钉钉企业邮",
		Category:            "enterprise",
		Badge:               "三方客户端密码",
		IMAPHost:            "imap.qiye.aliyun.com",
		IMAPPort:            993,
		DefaultProxyMode:    "direct",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "登录阿里企业邮箱网页端，在「设置 -> 账户与安全」中开启 IMAP 并生成三方客户端安全密码。",
		AuthURL:             "https://qiye.aliyun.com/",
		AuthButtonLabel:     "打开阿里企业邮箱后台",
	},
	"feishu": {
		Provider:            "feishu",
		Label:               "飞书企业邮箱",
		DomainDesc:          "feishu.cn / larksuite.com",
		Category:            "enterprise",
		Badge:               "三方客户端专用密码",
		IMAPHost:            "imap.feishu.cn",
		IMAPPort:            993,
		DefaultProxyMode:    "direct",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "在飞书邮箱「设置 -> 第三方客户端登录」中生成专用密码接入。",
		AuthURL:             "https://www.feishu.cn/hc/zh-CN/articles/360049067853",
		AuthButtonLabel:     "查看飞书专用密码指引",
	},
	"fastmail": {
		Provider:            "fastmail",
		Label:               "Fastmail",
		DomainDesc:          "fastmail.com · 极客隐私邮箱",
		Category:            "personal",
		Badge:               "App Password",
		IMAPHost:            "imap.fastmail.com",
		IMAPPort:            993,
		DefaultProxyMode:    "auto_proxy",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "进入 Fastmail「Settings -> Privacy & Security -> Integrations」创建 IMAP App Password。",
		AuthURL:             "https://app.fastmail.com/settings/security/devicekeys",
		AuthButtonLabel:     "打开 Fastmail 生成密码",
	},
	"zoho": {
		Provider:            "zoho",
		Label:               "Zoho Mail",
		DomainDesc:          "zoho.com / zohomail.cn",
		Category:            "enterprise",
		Badge:               "应用专用密码",
		IMAPHost:            "imap.zoho.com",
		IMAPPort:            993,
		DefaultProxyMode:    "auto_proxy",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "先在 Zoho Mail 设置中启用 IMAP 访问，再在账户安全页生成应用专用密码（国区账号自动使用 imap.zoho.com.cn）。",
		AuthURL:             "https://accounts.zoho.com/home#security/security_pwd",
		AuthButtonLabel:     "打开 Zoho 安全设置",
	},
	"custom": {
		Provider:            "custom",
		Label:               "其他自定义邮箱",
		DomainDesc:          "自建邮局 / 任意标准 IMAP",
		Category:            "enterprise",
		Badge:               "标准协议",
		IMAPHost:            "",
		IMAPPort:            993,
		DefaultProxyMode:    "direct",
		NeedsIMAPID:         false,
		RecommendedAuthType: "password",
		AuthHint:            "支持任意标准 IMAP SSL/TLS（993）或 STARTTLS（143）邮局及本地桥接（如 Proton Mail Bridge 127.0.0.1:1143）；企业域名将自动通过 MX 记录探测托管服务商。",
	},
}

// AllPresets 返回前端向导展示用的有序邮箱服务商预设列表
func AllPresets() []ProviderPreset {
	order := []string{
		"gmail", "qq", "163", "126",
		"icloud", "outlook", "linuxdo", "fastmail", "yahoo", "yandex",
		"exmail_qq", "aliyun_qiye", "feishu", "zoho", "custom",
	}
	out := make([]ProviderPreset, 0, len(order))
	for _, k := range order {
		out = append(out, builtinPresets[k])
	}
	return out
}

func extractEmailDomain(email string) string {
	cleaned := strings.ToLower(strings.TrimSpace(email))
	at := strings.LastIndexByte(cleaned, '@')
	if at < 0 || at+1 >= len(cleaned) {
		return ""
	}
	return strings.TrimSuffix(strings.TrimSpace(cleaned[at+1:]), ".")
}

// isCountryOrGenericTLD 校验诸如 "com"、"jp"、"co.uk"、"com.au" 等 1~2 段纯字母顶级域名后缀，
// 用于精准匹配 outlook.<tld> / hotmail.<tld> / live.<tld> / yahoo.<tld> 多国个人邮箱域名，排除 office365.com 等服务器主机名。
func isCountryOrGenericTLD(suffix string) bool {
	if suffix == "" {
		return false
	}
	switch suffix {
	case "office.com", "office365.com", "microsoft.com", "mschina.cn", "onmschina.cn", "onmicrosoft.com":
		return false
	}
	parts := strings.Split(suffix, ".")
	if len(parts) == 0 || len(parts) > 2 {
		return false
	}
	for _, p := range parts {
		if len(p) < 2 || len(p) > 6 {
			return false
		}
		for i := 0; i < len(p); i++ {
			if p[i] < 'a' || p[i] > 'z' {
				return false
			}
		}
	}
	if len(parts) == 2 {
		switch parts[0] {
		case "co", "com", "net", "org", "ne", "or", "ac", "gov", "edu":
		default:
			return false
		}
	}
	return true
}

// IsPersonalMicrosoftDomain 判断邮箱域名是否属于微软全球个人账户体系（Outlook / Hotmail / Live / MSN 含多国后缀）
// 微软已对全部个人账户永久停用 IMAP/SMTP 基本身份验证（密码及旧版应用密码均不可用，必须使用 Microsoft OAuth2）。
func IsPersonalMicrosoftDomain(domainOrEmail string) bool {
	d := strings.ToLower(strings.TrimSpace(domainOrEmail))
	if strings.Contains(d, "@") {
		d = extractEmailDomain(d)
	}
	if d == "" {
		return false
	}
	switch d {
	case "outlook.com", "hotmail.com", "live.com", "msn.com", "live.cn", "msn.cn", "passport.com":
		return true
	case "outlook.cn", "partner.outlook.cn":
		// partner.outlook.cn / outlook.cn 为世纪互联企业版常见域名，不归入全球个人 MSA 强制锁死
		return false
	}
	for _, prefix := range []string{"outlook.", "hotmail.", "live.", "msn."} {
		if strings.HasPrefix(d, prefix) {
			rest := strings.TrimPrefix(d, prefix)
			if isCountryOrGenericTLD(rest) {
				return true
			}
		}
	}
	return false
}

var mailComDomains = map[string]bool{
	"mail.com": true, "email.com": true, "usa.com": true, "myself.com": true,
	"consultant.com": true, "post.com": true, "europe.com": true, "asia.com": true,
	"iname.com": true, "writeme.com": true, "dr.com": true, "engineer.com": true,
	"cheerful.com": true, "accountant.com": true, "techie.com": true, "linuxmail.org": true,
	"uymail.com": true,
}

// InferPreset 根据邮箱地址域名静态推断最佳服务商配置与网络分流策略（零网络请求、微秒级返回）
func InferPreset(email string) ProviderPreset {
	domain := extractEmailDomain(email)

	// 1. 微软全球个人邮箱（outlook.* / hotmail.* / live.* / msn.*）及世纪互联 / M365 云后缀
	if IsPersonalMicrosoftDomain(domain) {
		p := builtinPresets["outlook"]
		p.PersonalMicrosoft = true
		p.RecommendedAuthType = "oauth2"
		return p
	}
	if domain == "partner.outlook.cn" || strings.HasSuffix(domain, ".partner.onmschina.cn") {
		p := builtinPresets["outlook"]
		p.IMAPHost = "partner.outlook.cn"
		p.DefaultProxyMode = "direct"
		p.AuthHint = "检测到世纪互联运营的 Microsoft 365 中国区邮箱（IMAP: partner.outlook.cn），支持企业密码或自建世纪互联 Azure AD OAuth2 接入。"
		return p
	}
	if strings.HasSuffix(domain, ".onmicrosoft.com") {
		p := builtinPresets["outlook"]
		p.RecommendedAuthType = "oauth2"
		return p
	}

	switch domain {
	case "gmail.com", "googlemail.com":
		return builtinPresets["gmail"]

	case "qq.com", "foxmail.com", "vip.qq.com":
		return builtinPresets["qq"]

	case "163.com":
		return builtinPresets["163"]
	case "vip.163.com":
		p := builtinPresets["163"]
		p.IMAPHost = "imap.vip.163.com"
		return p
	case "126.com":
		return builtinPresets["126"]
	case "vip.126.com":
		p := builtinPresets["126"]
		p.IMAPHost = "imap.vip.126.com"
		return p
	case "188.com":
		p := builtinPresets["163"]
		p.IMAPHost = "imap.188.com"
		return p
	case "yeah.net":
		p := builtinPresets["163"]
		p.IMAPHost = "imap.yeah.net"
		return p
	case "qiye.163.com":
		p := builtinPresets["163"]
		p.Label = "网易企业邮箱"
		p.Category = "enterprise"
		p.IMAPHost = "imap.qiye.163.com"
		p.AuthHint = "登录网易企业邮网页版，在「设置 -> 客户端设置」中开启 IMAP/SMTP 并生成客户端授权密码。"
		p.AuthURL = "https://qiye.163.com/login/"
		p.AuthButtonLabel = "打开网易企业邮箱后台"
		return p
	case "ym.163.com":
		p := builtinPresets["163"]
		p.Label = "网易免费企业邮"
		p.Category = "enterprise"
		p.IMAPHost = "imap.ym.163.com"
		return p

	case "icloud.com", "me.com", "mac.com":
		return builtinPresets["icloud"]

	case "linux.do":
		return builtinPresets["linuxdo"]

	case "yahoo.co.jp", "ymail.ne.jp":
		p := builtinPresets["yahoo"]
		p.Label = "Yahoo! JAPAN メール"
		p.IMAPHost = "imap.mail.yahoo.co.jp"
		p.AuthHint = "Yahoo! JAPAN 与国际版 Yahoo 独立运营：请在 Yahoo! JAPAN 账户安全设置中确认开启 IMAP/POP 访问并使用对应密码。"
		p.AuthURL = "https://mail.yahoo.co.jp/"
		p.AuthButtonLabel = "打开 Yahoo! JAPAN 邮箱"
		return p
	case "yahoo.com", "ymail.com", "rocketmail.com", "myyahoo.com":
		return builtinPresets["yahoo"]

	case "aol.com", "aim.com":
		p := builtinPresets["yahoo"]
		p.Label = "AOL Mail"
		p.DomainDesc = "aol.com · AOL 邮箱"
		p.IMAPHost = "imap.aol.com"
		p.AuthHint = "登录 AOL 账户安全页，开启两步验证并生成 App Password（应用专用密码）填入下方。"
		p.AuthURL = "https://login.aol.com/account/security"
		p.AuthButtonLabel = "直达 AOL 安全页生成应用密码"
		return p

	case "yandex.com", "yandex.ru", "yandex.by", "yandex.kz", "yandex.uz", "ya.ru":
		return builtinPresets["yandex"]

	case "fastmail.com", "fastmail.fm", "fastmail.cn", "fastmail.co.uk", "fastmail.de",
		"fastmail.es", "fastmail.fr", "fastmail.im", "fastmail.in", "fastmail.jp",
		"fastmail.mx", "fastmail.net", "fastmail.nl", "fastmail.org", "fastmail.se",
		"fastmail.to", "fastmail.tw", "fastmail.uk", "fastmail.us", "messagingengine.com":
		return builtinPresets["fastmail"]

	case "zoho.com", "zohomail.com":
		return builtinPresets["zoho"]
	case "zoho.eu", "zohomail.eu":
		p := builtinPresets["zoho"]
		p.IMAPHost = "imap.zoho.eu"
		return p
	case "zoho.in", "zohomail.in":
		p := builtinPresets["zoho"]
		p.IMAPHost = "imap.zoho.in"
		return p
	case "zoho.com.au", "zohomail.com.au":
		p := builtinPresets["zoho"]
		p.IMAPHost = "imap.zoho.com.au"
		return p
	case "zoho.jp", "zohomail.jp":
		p := builtinPresets["zoho"]
		p.IMAPHost = "imap.zoho.jp"
		return p
	case "zoho.com.cn", "zohomail.cn":
		p := builtinPresets["zoho"]
		p.IMAPHost = "imap.zoho.com.cn"
		p.DefaultProxyMode = "direct"
		p.AuthURL = "https://accounts.zoho.com.cn/home#security/security_pwd"
		return p

	case "feishu.cn":
		return builtinPresets["feishu"]
	case "larksuite.com":
		p := builtinPresets["feishu"]
		p.Label = "Lark Mail"
		p.IMAPHost = "imap.larksuite.com"
		p.DefaultProxyMode = "auto_proxy"
		p.AuthHint = "在 Lark Mail「Settings -> Third-party Client Login」中生成专用密码接入。"
		p.AuthURL = "https://www.larksuite.com/hc/en-US/articles/360049067853"
		p.AuthButtonLabel = "查看 Lark 专用密码指引"
		return p

	case "exmail.qq.com":
		return builtinPresets["exmail_qq"]

	case "qiye.aliyun.com":
		return builtinPresets["aliyun_qiye"]
	case "aliyun.com":
		// 阿里云个人免费邮箱使用 imap.aliyun.com（不可误映射为阿里企业邮 imap.qiye.aliyun.com）
		p := builtinPresets["custom"]
		p.Label = "阿里云个人邮箱"
		p.DomainDesc = "aliyun.com"
		p.Category = "personal"
		p.IMAPHost = "imap.aliyun.com"
		p.IMAPPort = 993
		p.DefaultProxyMode = "direct"
		p.AuthHint = "登录 mail.aliyun.com 网页版，在「设置 -> 账户与安全 / POP3/IMAP」中确认开启 IMAP 服务并填写密码或三方客户端安全密码。"
		p.AuthURL = "https://mail.aliyun.com/"
		p.AuthButtonLabel = "打开阿里云个人邮箱"
		return p

	// 国内主流门户与运营商个人/企业邮箱
	case "sina.com":
		p := builtinPresets["custom"]
		p.Label = "新浪邮箱"
		p.IMAPHost = "imap.sina.com"
		p.DefaultProxyMode = "direct"
		p.AuthHint = "登录新浪邮箱网页版「设置 -> 客户端 pop/imap/smtp」，开启 IMAP/SMTP 服务并生成客户端授权码。"
		p.AuthURL = "https://mail.sina.com.cn/"
		p.AuthButtonLabel = "打开新浪邮箱开启授权码"
		return p
	case "sina.cn":
		p := builtinPresets["custom"]
		p.Label = "新浪邮箱 (sina.cn)"
		p.IMAPHost = "imap.sina.cn"
		p.DefaultProxyMode = "direct"
		p.AuthHint = "登录新浪邮箱网页版「设置 -> 客户端 pop/imap/smtp」，开启 IMAP/SMTP 服务并生成客户端授权码。"
		p.AuthURL = "https://mail.sina.com.cn/"
		p.AuthButtonLabel = "打开新浪邮箱开启授权码"
		return p
	case "vip.sina.com", "vip.sina.com.cn":
		p := builtinPresets["custom"]
		p.Label = "新浪 VIP 邮箱"
		p.IMAPHost = "imap.vip.sina.com"
		p.DefaultProxyMode = "direct"
		p.AuthHint = "登录新浪 VIP 邮箱网页版开启 IMAP 服务并使用客户端授权码。"
		p.AuthURL = "https://vip.sina.com.cn/"
		p.AuthButtonLabel = "打开新浪 VIP 邮箱"
		return p
	case "sohu.com":
		p := builtinPresets["custom"]
		p.Label = "搜狐邮箱"
		p.IMAPHost = "imap.sohu.com"
		p.DefaultProxyMode = "direct"
		p.AuthHint = "登录搜狐邮箱网页版「设置 -> POP3/SMTP/IMAP」，开启 IMAP 服务并生成独立密码/授权码。"
		p.AuthURL = "https://mail.sohu.com/"
		p.AuthButtonLabel = "打开搜狐邮箱设置"
		return p
	case "vip.sohu.com":
		p := builtinPresets["custom"]
		p.Label = "搜狐 VIP 邮箱"
		p.IMAPHost = "imap.vip.sohu.com"
		p.DefaultProxyMode = "direct"
		return p
	case "139.com":
		p := builtinPresets["custom"]
		p.Label = "中国移动 139 邮箱"
		p.IMAPHost = "imap.139.com"
		p.DefaultProxyMode = "direct"
		p.AuthHint = "登录 139 邮箱网页版「设置 -> 账户与安全 -> 客户端授权码」，开启 POP/IMAP 服务并获取专用授权码。"
		p.AuthURL = "https://mail.10086.cn/"
		p.AuthButtonLabel = "打开 139 邮箱获取授权码"
		return p
	case "189.cn":
		p := builtinPresets["custom"]
		p.Label = "中国电信 189 邮箱"
		p.IMAPHost = "imap.189.cn"
		p.DefaultProxyMode = "direct"
		p.AuthHint = "登录 189 邮箱网页版「设置 -> 客户端授权密码」，开启 IMAP 并生成授权密码。"
		p.AuthURL = "https://mail.189.cn/"
		p.AuthButtonLabel = "打开 189 邮箱设置"
		return p
	case "wo.cn":
		p := builtinPresets["custom"]
		p.Label = "中国联通沃邮箱"
		p.IMAPHost = "imap.wo.cn"
		p.DefaultProxyMode = "direct"
		p.AuthURL = "https://mail.wo.cn/"
		p.AuthButtonLabel = "打开联通沃邮箱"
		return p
	case "21cn.com":
		p := builtinPresets["custom"]
		p.Label = "21CN 邮箱"
		p.IMAPHost = "imap.21cn.com"
		p.DefaultProxyMode = "direct"
		p.AuthURL = "https://mail.21cn.com/"
		p.AuthButtonLabel = "打开 21CN 邮箱"
		return p
	case "tom.com":
		p := builtinPresets["custom"]
		p.Label = "TOM 邮箱"
		p.IMAPHost = "imap.tom.com"
		p.DefaultProxyMode = "direct"
		p.AuthURL = "https://mail.tom.com/"
		p.AuthButtonLabel = "打开 TOM 邮箱"
		return p
	case "263.net", "263.net.cn":
		p := builtinPresets["custom"]
		p.Label = "263 企业邮箱"
		p.IMAPHost = "imap.263.net"
		p.DefaultProxyMode = "direct"
		p.AuthHint = "登录 263 云通信网页版「个人设置 -> 客户端授权码」获取客户端专用密码。"
		p.AuthURL = "https://mail.263.net/"
		p.AuthButtonLabel = "打开 263 邮箱后台"
		return p
	case "88.com":
		p := builtinPresets["custom"]
		p.Label = "88 完美邮箱"
		p.IMAPHost = "imap.88.com"
		p.DefaultProxyMode = "direct"
		p.AuthHint = "登录 88.com 网页端，在设置中开启 IMAP/SMTP 并生成客户端专用密码。"
		p.AuthURL = "https://www.88.com/"
		p.AuthButtonLabel = "打开 88 邮箱"
		return p
	case "email.cn":
		p := builtinPresets["custom"]
		p.Label = "email.cn 邮箱"
		p.IMAPHost = "imap.email.cn"
		p.DefaultProxyMode = "direct"
		return p

	// 海外地区常见个人与隐私邮箱（Mail.ru / Rambler / GMX / Web.de / Naver / Daum / Kakao / Purelymail / Migadu / Proton Bridge）
	case "mail.ru", "bk.ru", "inbox.ru", "list.ru", "internet.ru":
		p := builtinPresets["custom"]
		p.Label = "Mail.ru"
		p.IMAPHost = "imap.mail.ru"
		p.DefaultProxyMode = "auto_proxy"
		p.AuthHint = "在 Mail.ru 账户安全设置「Passwords for external applications」中生成外部应用专用密码接入。"
		p.AuthURL = "https://account.mail.ru/user/2-step-auth/passwords/"
		p.AuthButtonLabel = "生成 Mail.ru 外部应用密码"
		return p
	case "rambler.ru", "lenta.ru", "autorambler.ru", "myrambler.ru", "ro.ru":
		p := builtinPresets["custom"]
		p.Label = "Rambler Mail"
		p.IMAPHost = "imap.rambler.ru"
		p.DefaultProxyMode = "auto_proxy"
		p.AuthHint = "请先在 Rambler Mail 网页版「Настройки -> Почтовые программы」中勾选启用 IMAP 访问。"
		p.AuthURL = "https://mail.rambler.ru/settings/mailapps"
		p.AuthButtonLabel = "打开 Rambler IMAP 设置"
		return p
	case "gmx.com", "gmx.us", "gmx.co.uk", "gmx.fr", "gmx.es":
		p := builtinPresets["custom"]
		p.Label = "GMX Mail"
		p.IMAPHost = "imap.gmx.com"
		p.DefaultProxyMode = "auto_proxy"
		p.AuthHint = "请先在 GMX Webmail「Settings -> POP3 & IMAP」中勾选「Enable access to this account via POP3 and IMAP」。"
		return p
	case "gmx.de", "gmx.net", "gmx.at", "gmx.ch":
		p := builtinPresets["custom"]
		p.Label = "GMX (DACH)"
		p.IMAPHost = "imap.gmx.net"
		p.DefaultProxyMode = "auto_proxy"
		p.AuthHint = "请先在 GMX 网页版「Einstellungen -> POP3/IMAP Abruf」中勾选启用 IMAP 访问。"
		return p
	case "web.de":
		p := builtinPresets["custom"]
		p.Label = "WEB.DE"
		p.IMAPHost = "imap.web.de"
		p.DefaultProxyMode = "auto_proxy"
		p.AuthHint = "请先在 WEB.DE 网页版「Einstellungen -> POP3/IMAP Abruf」中启用 IMAP 访问。"
		return p
	case "naver.com":
		p := builtinPresets["custom"]
		p.Label = "Naver Mail"
		p.IMAPHost = "imap.naver.com"
		p.DefaultProxyMode = "auto_proxy"
		p.AuthHint = "登录 Naver Mail 网页版，在「환경설정 -> POP3/IMAP 설정」中启用 IMAP/SMTP（开启两步验证时需生成应用密码）。"
		p.AuthURL = "https://mail.naver.com/"
		p.AuthButtonLabel = "打开 Naver Mail 设置"
		return p
	case "daum.net", "hanmail.net":
		p := builtinPresets["custom"]
		p.Label = "Daum / Hanmail"
		p.IMAPHost = "imap.daum.net"
		p.DefaultProxyMode = "auto_proxy"
		return p
	case "kakao.com":
		p := builtinPresets["custom"]
		p.Label = "Kakao Mail"
		p.IMAPHost = "imap.kakao.com"
		p.DefaultProxyMode = "auto_proxy"
		return p
	case "purelymail.com":
		p := builtinPresets["custom"]
		p.Label = "Purelymail"
		p.IMAPHost = "imap.purelymail.com"
		p.DefaultProxyMode = "auto_proxy"
		return p
	case "migadu.com":
		p := builtinPresets["custom"]
		p.Label = "Migadu"
		p.IMAPHost = "imap.migadu.com"
		p.DefaultProxyMode = "auto_proxy"
		return p
	case "proton.me", "protonmail.com", "protonmail.ch", "pm.me":
		p := builtinPresets["custom"]
		p.Label = "Proton Mail (Bridge)"
		p.IMAPHost = "127.0.0.1"
		p.IMAPPort = 1143
		p.DefaultProxyMode = "direct"
		p.AuthHint = "Proton Mail 端到端加密不开放公网直连 IMAP：请先在本机运行官方 Proton Mail Bridge，使用本地桥接地址（默认 127.0.0.1:1143）及 Bridge 生成的专用密码接入。"
		p.AuthURL = "https://proton.me/mail/bridge"
		p.AuthButtonLabel = "下载 Proton Mail Bridge"
		return p
	}

	// 2. 多国国际版 Yahoo 后缀（如 yahoo.co.uk / yahoo.fr / yahoo.ca / yahoo.com.hk / yahoo.com.tw 等，排除上面已单独处理的 yahoo.co.jp）
	if strings.HasPrefix(domain, "yahoo.") && isCountryOrGenericTLD(strings.TrimPrefix(domain, "yahoo.")) {
		return builtinPresets["yahoo"]
	}
	// 3. Mail.com 旗下多后缀别名域
	if mailComDomains[domain] {
		p := builtinPresets["custom"]
		p.Label = "mail.com"
		p.IMAPHost = "imap.mail.com"
		p.DefaultProxyMode = "auto_proxy"
		p.AuthHint = "请确认 mail.com 账号已在网页设置「POP3 & IMAP」中开通客户端访问权限。"
		return p
	}

	p := builtinPresets["custom"]
	if domain != "" {
		p.IMAPHost = "imap." + domain
	}
	return p
}

// IsBasicAuthDisabled 判断报错是否因邮局已关闭基本认证（如微软 Outlook / Exchange 强制 OAuth2 导致应用密码失效）
func IsBasicAuthDisabled(err error) bool {
	if err == nil {
		return false
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "basic authentication is disabled") ||
		strings.Contains(lower, "basic auth is disabled") ||
		strings.Contains(lower, "basicauthdisabled") ||
		strings.Contains(lower, "smtpclientauthentication is disabled") ||
		strings.Contains(lower, "modern authentication is required") ||
		strings.Contains(lower, "requires modern authentication") ||
		strings.Contains(lower, "must use modern authentication") ||
		strings.Contains(lower, "modern authentication required")
}

// IsOutlookMailboxNotConnected 判断报错是否属于微软 Exchange IMAP 认证已通过但邮箱会话被拒绝
// （常见于个人 Outlook.com / Hotmail 未在网页版开启「允许设备和应用使用 IMAP」开关，或新账号未初始化网页邮箱）
func IsOutlookMailboxNotConnected(err error) bool {
	if err == nil {
		return false
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "user is authenticated but not connected")
}

// IsUnsafeLoginNeedID 判断报错是否属于网易或 Coremail 系邮局未收到 RFC 2971 IMAP ID 触发的客户端拦截
func IsUnsafeLoginNeedID(err error) bool {
	if err == nil {
		return false
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "unsafe login") ||
		strings.Contains(lower, "kefu@188.com") ||
		strings.Contains(lower, "select unsafe")
}

func isOutlookEndpoint(provider, host string) bool {
	p := strings.ToLower(strings.TrimSpace(provider))
	h := strings.ToLower(strings.TrimSpace(host))
	return p == "outlook" ||
		strings.Contains(h, "outlook.") ||
		strings.Contains(h, "office365.") ||
		strings.Contains(h, "office.com") ||
		strings.Contains(h, "hotmail.") ||
		strings.Contains(h, "live.com")
}

func isOverseasMailEndpoint(provider, host string) bool {
	p := strings.ToLower(strings.TrimSpace(provider))
	h := strings.ToLower(strings.TrimSpace(host))
	if strings.HasSuffix(h, ".cn") || h == "127.0.0.1" || h == "localhost" || h == "::1" {
		return false
	}
	switch p {
	case "gmail", "outlook", "icloud", "linuxdo", "yahoo", "yandex", "fastmail":
		return true
	case "zoho":
		return !strings.HasSuffix(h, ".cn")
	}
	for _, kw := range []string{
		"gmail.", "googlemail.", "outlook.", "office365.", "hotmail.", "live.com",
		"mail.me.com", "icloud.com", "mail.linux.do", "linuxdo.org", "yahoo.", "aol.com", "yandex.", "fastmail.",
		"zoho.com", "zoho.eu", "zoho.in", "zoho.jp", "mail.ru", "rambler.ru",
		"gmx.", "web.de", "mail.com", "larksuite.com", "naver.com", "daum.net",
		"kakao.com", "purelymail.com", "migadu.com",
	} {
		if strings.Contains(h, kw) {
			return true
		}
	}
	return false
}

// IsAuthFailure 判断错误是否属于明确的密码/授权码/服务未开启鉴权错误（触发熔断暂停自动重试防锁号）；
// 严格排除全量回填高负载下的并发连接数超限、系统繁忙、带宽频控等临时性拒绝，避免误熔断停机
func IsAuthFailure(err error) bool {
	if err == nil {
		return false
	}
	var oauthErr *OAuthError
	if errors.As(err, &oauthErr) {
		return oauthErr.ReauthRequired
	}
	var imapErr *imap.Error
	if errors.As(err, &imapErr) {
		switch imapErr.Code {
		case imap.ResponseCodeUnavailable,
			imap.ResponseCodeInUse,
			imap.ResponseCodeOverQuota,
			imap.ResponseCodeLimit,
			imap.ResponseCodeServerBug,
			imap.ResponseCodeClientBug:
			return false
		case imap.ResponseCodeAuthenticationFailed,
			imap.ResponseCodeAuthorizationFailed:
			// 仍继续向下核对文本是否带有并发连接数超限或临时繁忙提示
		}
	}
	lower := strings.ToLower(err.Error())
	for _, transient := range []string{
		"too many", "systembusy", "busy", "temporar", "try again",
		"later", "frequency", "rate", "overquota", "bandwidth", "inuse",
	} {
		if strings.Contains(lower, transient) {
			return false
		}
	}
	if IsBasicAuthDisabled(err) || IsOAuthReauthRequired(err) {
		return true
	}
	return strings.Contains(lower, "authenticationfailed") ||
		strings.Contains(lower, "invalid credentials") ||
		strings.Contains(lower, "application-specific password") ||
		strings.Contains(lower, "unsafe login") ||
		strings.Contains(lower, "imap service is closed") ||
		strings.Contains(lower, "using authorized code") ||
		strings.Contains(lower, "login fail") ||
		strings.Contains(lower, "auth fail") ||
		strings.Contains(lower, "authenticate fail") ||
		strings.Contains(lower, "err.login") ||
		strings.Contains(lower, "username and password not accepted")
}

// NeedsNeteaseID 判断是否需要主动发送 RFC 2971 IMAP ID 扩展以绕过网易系邮局 Unsafe Login 拦截
func NeedsNeteaseID(provider, host string) bool {
	p := strings.ToLower(strings.TrimSpace(provider))
	h := strings.ToLower(strings.TrimSpace(host))
	return p == "163" || p == "126" ||
		strings.Contains(h, "163.com") ||
		strings.Contains(h, "126.com") ||
		strings.Contains(h, "126.net") ||
		strings.Contains(h, "188.com") ||
		strings.Contains(h, "yeah.net") ||
		strings.Contains(h, "netease.com")
}

// HumanizeError 将底层网络、TLS、OAuth2 或 IMAP 报错转换为可操作的中文排障指引
func HumanizeError(provider, host, proxyUsed string, err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	lower := strings.ToLower(msg)
	p := strings.ToLower(strings.TrimSpace(provider))
	h := strings.ToLower(strings.TrimSpace(host))

	if IsUnsafeLoginNeedID(err) {
		return fmt.Sprintf("网易安全拦截（Unsafe Login）：请登录网页端确认已开启 IMAP/SMTP 服务并使用客户端授权密码而非登录密码（原始信息: %s）", msg)
	}
	if IsOutlookMailboxNotConnected(err) {
		return fmt.Sprintf("Outlook OAuth2 身份验证已通过，但微软服务器拒绝连接邮箱：请登录网页版 Outlook（设置 → 邮件 → 转发和 IMAP）开启「允许设备和应用使用 IMAP」开关并保存；若为新注册或首次使用账号，请先访问 outlook.live.com 完成网页邮箱初始化后再重试（原始信息: %s）", msg)
	}
	if IsOAuthReauthRequired(err) {
		switch {
		case strings.Contains(lower, "missing_client_id"):
			return fmt.Sprintf("Outlook OAuth2 缺少 Microsoft Entra 应用 Client ID：请点击编辑账号填入签发该令牌的 Client ID 或改用浏览器免注册登录（原始信息: %s）", msg)
		case strings.Contains(lower, "unauthorized_client") || strings.Contains(lower, "invalid_client") || strings.Contains(lower, "aadsts700016"):
			return fmt.Sprintf("Outlook OAuth2 客户端应用不匹配：当前填写的 Client ID 与签发该 Refresh Token 的应用不一致（或自建 Entra 应用未开启公共客户端流），请核对 Client ID 或直接通过浏览器重新授权登录（原始信息: %s）", msg)
		case strings.Contains(lower, "aadsts7000218"):
			return fmt.Sprintf("Outlook OAuth2 自建应用未启用公共客户端流（AADSTS7000218）：请在 Entra 应用「身份验证 → 高级设置」中开启「允许公共客户端流 = 是」，或填写 Client Secret（原始信息: %s）", msg)
		case strings.Contains(lower, "aadsts50011"):
			return fmt.Sprintf("Outlook OAuth2 回调地址不匹配（AADSTS50011）：请在 Entra 应用「身份验证 → 移动和桌面应用程序」中添加 http://localhost 重定向 URI（原始信息: %s）", msg)
		case strings.Contains(lower, "aadsts50020"):
			return fmt.Sprintf("Outlook OAuth2 租户类型限制（AADSTS50020）：个人 Outlook/Hotmail 账号请将 Tenant 设为 common 或 consumers，并确认自建应用支持个人 Microsoft 账户（原始信息: %s）", msg)
		case strings.Contains(lower, "aadsts53003"):
			return fmt.Sprintf("Outlook OAuth2 被组织条件访问策略拦截（AADSTS53003）：该企业/学校目录限制了第三方客户端或当前网络地区登录，请联系组织管理员或切换合规代理（原始信息: %s）", msg)
		default:
			return fmt.Sprintf("Outlook OAuth2 授权已过期或被撤销：请点击编辑账号重新完成 Microsoft 授权登录或更新 Refresh Token（原始信息: %s）", msg)
		}
	}
	if IsBasicAuthDisabled(err) {
		if isOutlookEndpoint(provider, host) {
			return fmt.Sprintf("Outlook / Microsoft 邮箱已停用基本认证（应用密码不可用）：请点击编辑账号切换为「Microsoft OAuth2」登录或导入 Refresh Token；仅仍开放基本认证的企业 Exchange 可继续使用密码模式（原始信息: %s）", msg)
		}
		return fmt.Sprintf("邮件服务器已停用基本认证（Basic Auth / 应用密码不可用）：该邮箱当前强制要求 OAuth2 或已由管理员关闭 IMAP 基本登录，请检查邮局安全策略或改用 OAuth2 接入（原始信息: %s）", msg)
	}
	if IsAuthFailure(err) {
		switch {
		case p == "gmail" || strings.Contains(h, "gmail"):
			return fmt.Sprintf("Gmail 认证失败：请确认账号已开启两步验证，并填写 16 位「应用专用密码」而非普通登录密码（%s）", msg)
		case isOutlookEndpoint(provider, host):
			return fmt.Sprintf("Outlook / Microsoft 认证失败：个人 Outlook / Hotmail / Live 邮箱必须使用「Microsoft OAuth2 (XOAUTH2)」登录并开启网页端 IMAP 开关；若已用 OAuth2 仍报错，请确认填写的邮箱地址与微软账户主登录别名一致后重新授权（%s）", msg)
		case p == "qq" || strings.Contains(h, "qq.com"):
			if strings.Contains(lower, "imap service is closed") || strings.Contains(lower, "service is closed") {
				return fmt.Sprintf("QQ 邮箱尚未开启 IMAP 服务：请登录网页版 QQ 邮箱「设置 → 账号与安全 → 安全设置」开启「POP3/IMAP/SMTP 服务」并生成 16 位授权码（%s）", msg)
			}
			return fmt.Sprintf("QQ / 腾讯邮箱认证失败：请确认已在网页端开启 IMAP 服务，并填写 16 位「客户端授权码」而非 QQ 登录密码（%s）", msg)
		case p == "icloud" || strings.Contains(h, "mail.me.com") || strings.Contains(h, "icloud.com"):
			return fmt.Sprintf("iCloud 邮箱认证失败：Apple 强制要求开启双重认证并在 account.apple.com「登录与安全 → App 专用密码」中生成 xxxx-xxxx-xxxx-xxxx 专用密码，不能使用 Apple ID 登录密码（%s）", msg)
		case p == "yahoo" || strings.Contains(h, "yahoo.") || strings.Contains(h, "aol.com"):
			if strings.Contains(h, "yahoo.co.jp") {
				return fmt.Sprintf("Yahoo! JAPAN 邮箱认证失败：请确认已在 Yahoo! JAPAN 邮件设置中启用 IMAP/POP 访问并核对账户密码（%s）", msg)
			}
			return fmt.Sprintf("Yahoo / AOL 邮箱认证失败：请进入账户安全设置页生成「应用专用密码 (App Password)」而非网页登录密码（%s）", msg)
		case p == "fastmail" || strings.Contains(h, "fastmail."):
			return fmt.Sprintf("Fastmail 认证失败：请在 Fastmail「Settings → Privacy & Security → Integrations」创建包含 IMAP 权限的 App Password 填入（%s）", msg)
		case p == "linuxdo" || strings.Contains(h, "mail.linux.do") || strings.Contains(h, "linuxdo.org"):
			return fmt.Sprintf("LINUX DO 邮箱认证失败：请确认填写完整 @linux.do 邮箱地址，并使用在 webmail.linux.do/admin/token/list 生成的专用认证令牌或邮箱密码（切勿填写论坛主站密码）（%s）", msg)
		default:
			return fmt.Sprintf("邮箱认证失败：请确认已在网页端开启 IMAP 服务，并填写「客户端授权码/应用专用密码」而非网页登录密码（%s）", msg)
		}
	}

	// DNS 域名不存在（常见于自定义企业域名被默认填为不存在的 imap.<domain>）
	if strings.Contains(lower, "no such host") || strings.Contains(lower, "server misbehaving") {
		return fmt.Sprintf("无法解析邮件服务器域名 %s：请检查邮箱后缀拼写；若为企业或自定义域名邮箱，请在「高级选项」中将 IMAP 服务器改为实际托管商地址（如腾讯企业邮 imap.exmail.qq.com、阿里企业邮 imap.qiye.aliyun.com、Microsoft 365 outlook.office365.com）（原始信息: %s）", host, msg)
	}

	// TLS / STARTTLS 端口错配或证书域名不匹配
	if strings.Contains(lower, "first record does not look like a tls handshake") {
		if proxyUsed != "" {
			return fmt.Sprintf("TLS 握手协议异常：端口 %s 返回了非 SSL 明文数据，请检查本地代理 %s 是否正常工作，或确认该邮局应使用 143 STARTTLS 端口而非 993 SSL 端口（原始信息: %s）", host, RedactProxyURL(proxyUsed), msg)
		}
		return fmt.Sprintf("端口加密协议不匹配（%s 返回了明文而非直接 SSL/TLS）：若该自建邮局使用 STARTTLS 明文升级加密，请将端口改为 143（或 Proton Bridge 1143），标准 SSL 加密请使用 993（原始信息: %s）", host, msg)
	}
	if strings.Contains(lower, "x509:") || strings.Contains(lower, "certificate") {
		return fmt.Sprintf("服务器 %s TLS 证书校验失败：若为托管在腾讯/阿里/Google/M365 的企业域名邮箱，请在「高级选项」中填写服务商官方 IMAP 域名（而非未绑定有效证书的 imap.自家域名）（原始信息: %s）", host, msg)
	}

	// 网络超时、连接被墙重置 (RST / EOF) 与本地代理不可用
	if strings.Contains(lower, "connection refused") && proxyUsed != "" {
		return fmt.Sprintf("无法连接到本地代理 %s（连接被拒绝），请确认代理软件正在运行且端口一致（原始信息: %s）", RedactProxyURL(proxyUsed), msg)
	}
	if strings.Contains(lower, "timeout") || strings.Contains(lower, "deadline exceeded") {
		if isEstablishedIMAPCommandTimeoutLower(lower) {
			return fmt.Sprintf("邮件服务器 %s 长连接保活响应超时（常见于休眠唤醒、网络切换或空闲连接断开），正在自动重建连接（原始信息: %s）", host, msg)
		}
		if proxyUsed == "" && isOverseasMailEndpoint(provider, host) {
			if hasLocalTUNSourceIP(msg) {
				return fmt.Sprintf("连接海外邮件服务器 %s 超时（检测到流量已由本机 TUN 虚拟网卡接管）：请检查代理节点是否可用且放行了 TCP 993 邮件端口，或在左上角「设置」中显式配置本地代理端口（原始信息: %s）", host, msg)
			}
			return fmt.Sprintf("直连海外邮件服务器 %s 超时：请点击左上角「设置」一键检测并配置本地代理端口，或在账号「高级选项」中检查代理分流策略（原始信息: %s）", host, msg)
		}
		if proxyUsed != "" {
			return fmt.Sprintf("通过代理 %s 连接 %s 超时：请检查代理节点是否可用且放行了 TCP 993 / 443 邮件端口（原始信息: %s）", RedactProxyURL(proxyUsed), host, msg)
		}
		return fmt.Sprintf("连接邮件服务器 %s 超时，请检查网络连接或服务器端口是否正确（原始信息: %s）", host, msg)
	}
	if proxyUsed == "" && isOverseasMailEndpoint(provider, host) &&
		(strings.Contains(lower, "connection reset") || strings.Contains(lower, "tls 握手失败: eof") || strings.Contains(lower, "tls handshake") && strings.Contains(lower, "eof")) {
		if hasLocalTUNSourceIP(msg) {
			return fmt.Sprintf("连接海外邮件服务器 %s 被网络中断（检测到流量已由本机 TUN 虚拟网卡接管）：请检查当前代理节点是否稳定放行 TCP 993 端口（原始信息: %s）", host, msg)
		}
		return fmt.Sprintf("直连海外邮件服务器 %s 被网络中断（Connection Reset / EOF）：建议在左上角「设置」中开启并配置本地代理后再试（原始信息: %s）", host, msg)
	}
	return msg
}

func isEstablishedIMAPCommandTimeoutLower(lower string) bool {
	if !strings.Contains(lower, "timeout") && !strings.Contains(lower, "deadline exceeded") {
		return false
	}
	return strings.Contains(lower, "cannot read tag") ||
		strings.Contains(lower, "进入 imap idle") ||
		strings.Contains(lower, "退出 imap idle") ||
		strings.Contains(lower, "imap 命令响应超时")
}

// hasLocalTUNSourceIP 检测 Go net.OpError（如 "read tcp 172.18.0.1:56490->52.96.42.66:993"）中的本地源 IP
// 是否属于本机 TUN 透明代理虚拟网卡常见地址段（198.18.0.0/15 Fake-IP/TUN 段，或 Mihomo/Clash/Sing-box 常见 utun 点对点主机地址）。
func hasLocalTUNSourceIP(msg string) bool {
	idx := strings.Index(msg, "->")
	if idx <= 0 {
		return false
	}
	left := strings.TrimSpace(msg[:idx])
	if sp := strings.LastIndexByte(left, ' '); sp >= 0 {
		left = left[sp+1:]
	}
	ap, err := netip.ParseAddrPort(left)
	if err != nil {
		return false
	}
	ip := ap.Addr().Unmap()
	if !ip.Is4() {
		return false
	}
	b := ip.As4()
	// RFC 2544 / 主流代理软件标准 TUN 网段 198.18.0.0/15
	if b[0] == 198 && (b[1] == 18 || b[1] == 19) {
		return true
	}
	// Clash Verge / Mihomo / Surge 常用自定义 TUN IPv4 宿主机点对点首地址（172.18.0.1/30、172.19.0.1/30、28.0.0.1/8）
	// 注：Docker 容器内源地址通常为 .0.2+（.0.1 为宿主机网桥），仅精确匹配 .0.1 避免容器内直连误判。
	if (b[0] == 172 && (b[1] == 18 || b[1] == 19) && b[2] == 0 && b[3] == 1) ||
		(b[0] == 28 && b[1] == 0 && b[2] == 0 && b[3] == 1) {
		return true
	}
	return false
}
