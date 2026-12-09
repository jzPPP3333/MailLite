package mail

import (
	"errors"
	"fmt"
	"strings"

	"github.com/emersion/go-imap/v2"
)

// ProviderPreset 定义主流邮箱服务商的 IMAP 连接参数与官方授权码获取直达链接
type ProviderPreset struct {
	Provider         string `json:"provider"`
	Label            string `json:"label"`
	DomainDesc       string `json:"domain_desc"`
	Category         string `json:"category"`
	Badge            string `json:"badge"`
	IMAPHost         string `json:"imap_host"`
	IMAPPort         int    `json:"imap_port"`
	DefaultProxyMode string `json:"default_proxy_mode"`
	NeedsIMAPID      bool   `json:"needs_imap_id"`
	AuthHint         string `json:"auth_hint"`
	AuthURL          string `json:"auth_url"`
	AuthButtonLabel  string `json:"auth_button_label"`
	SecondaryURL     string `json:"secondary_url,omitempty"`
	SecondaryLabel   string `json:"secondary_label,omitempty"`
}

var builtinPresets = map[string]ProviderPreset{
	"gmail": {
		Provider:         "gmail",
		Label:            "Gmail",
		DomainDesc:       "gmail.com · Google 账户",
		Category:         "personal",
		Badge:            "16位应用密码",
		IMAPHost:         "imap.gmail.com",
		IMAPPort:         993,
		DefaultProxyMode: "auto_proxy",
		NeedsIMAPID:      false,
		AuthHint:         "先确认账号已开启「两步验证」，再点击下方按钮直达生成 16 位「应用专用密码」（粘贴时自带空格会自动去除）。",
		AuthURL:          "https://myaccount.google.com/apppasswords",
		AuthButtonLabel:  "直达生成 Google 应用专用密码",
		SecondaryURL:     "https://myaccount.google.com/signinoptions/two-step-verification",
		SecondaryLabel:   "开启两步验证",
	},
	"qq": {
		Provider:         "qq",
		Label:            "QQ 邮箱",
		DomainDesc:       "qq.com / foxmail.com",
		Category:         "personal",
		Badge:            "16位授权码",
		IMAPHost:         "imap.qq.com",
		IMAPPort:         993,
		DefaultProxyMode: "direct",
		NeedsIMAPID:      false,
		AuthHint:         "点击下方按钮进入 QQ 邮箱账号与安全页，开启「POP3/IMAP 服务」后点击「生成授权码」获取 16 位纯字母授权码。",
		AuthURL:          "https://wx.mail.qq.com/account",
		AuthButtonLabel:  "直达 QQ 邮箱开启与生成授权码",
	},
	"163": {
		Provider:         "163",
		Label:            "网易 163 邮箱",
		DomainDesc:       "163.com / yeah.net",
		Category:         "personal",
		Badge:            "客户端授权码",
		IMAPHost:         "imap.163.com",
		IMAPPort:         993,
		DefaultProxyMode: "direct",
		NeedsIMAPID:      true,
		AuthHint:         "登录网页版后点击顶部「设置 -> POP3/SMTP/IMAP」，开启「IMAP/SMTP 服务」并新增客户端授权密码（内置 RFC 2971 防拦截）。",
		AuthURL:          "https://mail.163.com/",
		AuthButtonLabel:  "直达 163 邮箱设置开启授权码",
	},
	"126": {
		Provider:         "126",
		Label:            "网易 126 邮箱",
		DomainDesc:       "126.com · 网易通行证",
		Category:         "personal",
		Badge:            "客户端授权码",
		IMAPHost:         "imap.126.com",
		IMAPPort:         993,
		DefaultProxyMode: "direct",
		NeedsIMAPID:      true,
		AuthHint:         "登录 126 网页版后点击顶部「设置 -> POP3/SMTP/IMAP」，开启 IMAP 服务并新增授权密码。",
		AuthURL:          "https://mail.126.com/",
		AuthButtonLabel:  "直达 126 邮箱设置开启授权码",
	},
	"icloud": {
		Provider:         "icloud",
		Label:            "iCloud Mail",
		DomainDesc:       "icloud.com / me.com",
		Category:         "personal",
		Badge:            "App 专用密码",
		IMAPHost:         "imap.mail.me.com",
		IMAPPort:         993,
		DefaultProxyMode: "auto_proxy",
		NeedsIMAPID:      false,
		AuthHint:         "点击下方按钮登录 Apple 账户管理页，在「登录与安全 -> App 专用密码」中生成专用密码接入。",
		AuthURL:          "https://account.apple.com/account/manage",
		AuthButtonLabel:  "直达 Apple 账户生成专用密码",
	},
	"outlook": {
		Provider:         "outlook",
		Label:            "Outlook / Hotmail",
		DomainDesc:       "outlook.com / hotmail.com",
		Category:         "personal",
		Badge:            "OAuth2 登录",
		IMAPHost:         "outlook.office365.com",
		IMAPPort:         993,
		DefaultProxyMode: "auto_proxy",
		NeedsIMAPID:      false,
		AuthHint:         "支持个人 Outlook / Hotmail 及 Microsoft 365 邮箱通过原生 OAuth2 (XOAUTH2) 免密码登录，个人号支持免注册公共兼容配置或自建 Entra 应用；仍开放基本认证的企业 Exchange 也可切为密码模式。",
		AuthURL:          "https://outlook.live.com/mail/0/options/mail/forwarding",
		AuthButtonLabel:  "检查 Outlook IMAP 开关",
		SecondaryURL:     "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade",
		SecondaryLabel:   "Entra 应用注册（需已有目录）",
	},
	"yahoo": {
		Provider:         "yahoo",
		Label:            "Yahoo Mail",
		DomainDesc:       "yahoo.com · 雅虎邮箱",
		Category:         "personal",
		Badge:            "应用密码",
		IMAPHost:         "imap.mail.yahoo.com",
		IMAPPort:         993,
		DefaultProxyMode: "auto_proxy",
		NeedsIMAPID:      false,
		AuthHint:         "进入 Yahoo 账户安全设置页，点击底部「Generate app password（生成应用密码）」获取专用密码。",
		AuthURL:          "https://login.yahoo.com/account/security",
		AuthButtonLabel:  "直达 Yahoo 安全页生成密码",
	},
	"yandex": {
		Provider:         "yandex",
		Label:            "Yandex Mail",
		DomainDesc:       "yandex.com / yandex.ru",
		Category:         "personal",
		Badge:            "应用密码",
		IMAPHost:         "imap.yandex.com",
		IMAPPort:         993,
		DefaultProxyMode: "auto_proxy",
		NeedsIMAPID:      false,
		AuthHint:         "请先在 Yandex Mail 设置中勾选启用 IMAP 协议，再点击下方按钮直达生成邮件应用专用密码。",
		AuthURL:          "https://id.yandex.com/security/app-passwords",
		AuthButtonLabel:  "直达 Yandex 生成应用密码",
	},
	"exmail_qq": {
		Provider:         "exmail_qq",
		Label:            "腾讯企业邮箱",
		DomainDesc:       "exmail.qq.com · 微信企业邮",
		Category:         "enterprise",
		Badge:            "客户端密码",
		IMAPHost:         "imap.exmail.qq.com",
		IMAPPort:         993,
		DefaultProxyMode: "direct",
		NeedsIMAPID:      false,
		AuthHint:         "登录腾讯企业邮网页版，在「设置 -> 客户端设置」中开启微信绑定安全登录并生成客户端专用密码。",
		AuthURL:          "https://exmail.qq.com/login",
		AuthButtonLabel:  "打开腾讯企业邮箱后台",
	},
	"aliyun_qiye": {
		Provider:         "aliyun_qiye",
		Label:            "阿里企业邮箱",
		DomainDesc:       "qiye.aliyun.com · 钉钉企业邮",
		Category:         "enterprise",
		Badge:            "三方客户端密码",
		IMAPHost:         "imap.qiye.aliyun.com",
		IMAPPort:         993,
		DefaultProxyMode: "direct",
		NeedsIMAPID:      false,
		AuthHint:         "登录阿里企业邮箱网页端，在「设置 -> 账户与安全」中生成三方客户端安全密码。",
		AuthURL:          "https://qiye.aliyun.com/",
		AuthButtonLabel:  "打开阿里企业邮箱后台",
	},
	"feishu": {
		Provider:         "feishu",
		Label:            "飞书企业邮箱",
		DomainDesc:       "feishu.cn / larksuite.com",
		Category:         "enterprise",
		Badge:            "三方客户端专用密码",
		IMAPHost:         "imap.feishu.cn",
		IMAPPort:         993,
		DefaultProxyMode: "direct",
		NeedsIMAPID:      false,
		AuthHint:         "在飞书邮箱「设置 -> 第三方客户端登录」中生成专用密码接入。",
		AuthURL:          "https://www.feishu.cn/hc/zh-CN/articles/360049067853",
		AuthButtonLabel:  "查看飞书专用密码指引",
	},
	"fastmail": {
		Provider:         "fastmail",
		Label:            "Fastmail",
		DomainDesc:       "fastmail.com · 极客隐私邮箱",
		Category:         "personal",
		Badge:            "App Password",
		IMAPHost:         "imap.fastmail.com",
		IMAPPort:         993,
		DefaultProxyMode: "auto_proxy",
		NeedsIMAPID:      false,
		AuthHint:         "进入 Fastmail「Settings -> Privacy & Security -> Integrations」创建 IMAP App Password。",
		AuthURL:          "https://app.fastmail.com/settings/security/devicekeys",
		AuthButtonLabel:  "打开 Fastmail 生成密码",
	},
	"zoho": {
		Provider:         "zoho",
		Label:            "Zoho Mail",
		DomainDesc:       "zoho.com / zohomail.cn",
		Category:         "enterprise",
		Badge:            "应用专用密码",
		IMAPHost:         "imap.zoho.com",
		IMAPPort:         993,
		DefaultProxyMode: "auto_proxy",
		NeedsIMAPID:      false,
		AuthHint:         "先在 Zoho Mail 设置中启用 IMAP 访问，再在账户安全页生成应用专用密码（国区账号将主机改为 imap.zoho.com.cn）。",
		AuthURL:          "https://accounts.zoho.com/home#security/security_pwd",
		AuthButtonLabel:  "打开 Zoho 安全设置",
	},
	"custom": {
		Provider:         "custom",
		Label:            "其他自定义邮箱",
		DomainDesc:       "自建邮局 / 任意标准 IMAP",
		Category:         "enterprise",
		Badge:            "标准协议",
		IMAPHost:         "",
		IMAPPort:         993,
		DefaultProxyMode: "direct",
		NeedsIMAPID:      false,
		AuthHint:         "手动填写标准 IMAP SSL/TLS 主机地址与端口（通常为 993）以及对应邮箱密码或专用令牌。",
	},
}

// AllPresets 返回前端向导展示用的有序邮箱服务商预设列表
func AllPresets() []ProviderPreset {
	order := []string{
		"gmail", "qq", "163", "126",
		"icloud", "outlook", "fastmail", "yahoo", "yandex",
		"exmail_qq", "aliyun_qiye", "feishu", "zoho", "custom",
	}
	out := make([]ProviderPreset, 0, len(order))
	for _, k := range order {
		out = append(out, builtinPresets[k])
	}
	return out
}

// InferPreset 根据邮箱地址域名自动推断最佳服务商配置与网络分流策略
func InferPreset(email string) ProviderPreset {
	at := strings.LastIndex(strings.ToLower(strings.TrimSpace(email)), "@")
	domain := ""
	if at >= 0 {
		domain = strings.ToLower(strings.TrimSpace(email[at+1:]))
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
	case "icloud.com", "me.com", "mac.com":
		return builtinPresets["icloud"]
	case "outlook.com", "hotmail.com", "live.com", "msn.com":
		return builtinPresets["outlook"]
	case "yahoo.com", "ymail.com":
		return builtinPresets["yahoo"]
	case "yahoo.co.jp":
		p := builtinPresets["yahoo"]
		p.IMAPHost = "imap.mail.yahoo.co.jp"
		return p
	case "yandex.com", "yandex.ru":
		return builtinPresets["yandex"]
	case "fastmail.com", "fastmail.fm":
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
	case "zoho.com.cn", "zohomail.cn":
		p := builtinPresets["zoho"]
		p.IMAPHost = "imap.zoho.com.cn"
		p.DefaultProxyMode = "direct"
		return p
	case "feishu.cn":
		return builtinPresets["feishu"]
	case "exmail.qq.com":
		return builtinPresets["exmail_qq"]
	case "qiye.aliyun.com":
		return builtinPresets["aliyun_qiye"]
	default:
		p := builtinPresets["custom"]
		if domain != "" {
			p.IMAPHost = "imap." + domain
		}
		return p
	}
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

func isOutlookEndpoint(provider, host string) bool {
	p := strings.ToLower(strings.TrimSpace(provider))
	h := strings.ToLower(strings.TrimSpace(host))
	return p == "outlook" ||
		strings.Contains(h, "outlook.") ||
		strings.Contains(h, "office365.") ||
		strings.Contains(h, "hotmail.") ||
		strings.Contains(h, "live.com")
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
		strings.Contains(lower, "login fail") ||
		strings.Contains(lower, "auth fail") ||
		strings.Contains(lower, "authenticate fail") ||
		strings.Contains(lower, "err.login") ||
		strings.Contains(lower, "username and password not accepted")
}

// NeedsNeteaseID 判断是否需要强制发送 RFC 2971 IMAP ID 扩展以绕过 Unsafe Login
func NeedsNeteaseID(provider, host string) bool {
	p := strings.ToLower(provider)
	h := strings.ToLower(host)
	return p == "163" || p == "126" ||
		strings.Contains(h, "163.com") ||
		strings.Contains(h, "126.com") ||
		strings.Contains(h, "188.com") ||
		strings.Contains(h, "yeah.net") ||
		strings.Contains(h, "netease.com")
}

// HumanizeError 将底层网络或 IMAP 报错转换为可操作的中文排障指引
func HumanizeError(provider, host, proxyUsed string, err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	lower := strings.ToLower(msg)

	if strings.Contains(lower, "unsafe login") {
		return fmt.Sprintf("网易安全拦截（Unsafe Login）：请登录网页端确认已开启 IMAP 服务并使用客户端授权码（原始信息: %s）", msg)
	}
	if IsOutlookMailboxNotConnected(err) {
		return fmt.Sprintf("Outlook OAuth2 身份验证已通过，但微软服务器拒绝连接邮箱：请登录网页版 Outlook（设置 → 邮件 → 转发和 IMAP）开启「允许设备和应用使用 IMAP」开关并保存；若为新注册或首次使用账号，请先访问 outlook.live.com 完成网页邮箱初始化后再重试（原始信息: %s）", msg)
	}
	if IsOAuthReauthRequired(err) {
		if strings.Contains(lower, "missing_client_id") {
			return fmt.Sprintf("Outlook OAuth2 缺少 Microsoft Entra 应用 Client ID：请点击编辑账号或在「设置」中填入 Client ID 后重新授权（原始信息: %s）", msg)
		}
		return fmt.Sprintf("Outlook OAuth2 授权已过期或被撤销：请点击编辑账号重新完成 Microsoft 授权登录或更新 Refresh Token（原始信息: %s）", msg)
	}
	if IsBasicAuthDisabled(err) {
		if isOutlookEndpoint(provider, host) {
			return fmt.Sprintf("Outlook / Microsoft 邮箱已停用基本认证（应用密码不可用）：请点击编辑账号切换为「Microsoft OAuth2」登录或导入 Refresh Token；仅仍开放基本认证的企业 Exchange 可继续使用密码模式（原始信息: %s）", msg)
		}
		return fmt.Sprintf("邮件服务器已停用基本认证（Basic Auth / 应用密码不可用）：该邮箱当前强制要求 OAuth2 或已由管理员关闭 IMAP 基本登录，请检查邮局安全策略或改用 OAuth2 接入（原始信息: %s）", msg)
	}
	if IsAuthFailure(err) {
		if strings.ToLower(provider) == "gmail" || strings.Contains(strings.ToLower(host), "gmail") {
			return fmt.Sprintf("Gmail 认证失败：请确认账号已开启两步验证，并填写 16 位「应用专用密码」而非普通登录密码（%s）", msg)
		}
		if isOutlookEndpoint(provider, host) {
			return fmt.Sprintf("Outlook / Microsoft 认证失败：若使用个人 Outlook / Hotmail 邮箱请切换为「Microsoft OAuth2 (XOAUTH2)」登录并确认网页端已开启 IMAP 权限；若为 OAuth2 账号请重新授权或检查邮箱地址是否一致（%s）", msg)
		}
		return fmt.Sprintf("邮箱认证失败：请确认已在网页端开启 IMAP 服务，并填写「客户端授权码/应用专用密码」而非登录密码（%s）", msg)
	}
	if strings.Contains(lower, "timeout") || strings.Contains(lower, "deadline exceeded") {
		if proxyUsed == "" && (strings.ToLower(provider) == "gmail" || strings.Contains(strings.ToLower(host), "gmail")) {
			return fmt.Sprintf("直连 %s 超时：请点击左上角「设置」一键检测并配置本地代理端口", host)
		}
		if proxyUsed != "" {
			return fmt.Sprintf("通过代理 %s 连接 %s 超时：请检查代理节点是否可用且支持 TCP 993 端口", proxyUsed, host)
		}
		return fmt.Sprintf("连接邮件服务器 %s 超时，请检查网络连接", host)
	}
	if strings.Contains(lower, "connection refused") && proxyUsed != "" {
		return fmt.Sprintf("无法连接到本地代理 %s（连接被拒绝），请确认代理软件正在运行且端口一致", proxyUsed)
	}
	return msg
}
