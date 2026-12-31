package otp

import (
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Metadata 封装离线确定性规则提取的验证码、确认链接、有效期（秒）与发件平台元数据
type Metadata struct {
	OTPCode    string `json:"otp_code"`
	VerifyURL  string `json:"verify_url"`
	TTLSeconds int    `json:"ttl_sec"`
	FromDomain string `json:"from_domain"`
	Platform   string `json:"platform"`
}

// Diagnosis 返回离线提码引擎的分层命中诊断详情（供 /tg 站内 /test 指令自测规则，零大模型参与）
type Diagnosis struct {
	OTPCode        string   `json:"otp_code"`
	VerifyURL      string   `json:"verify_url"`
	TTLSeconds     int      `json:"ttl_sec"`
	EffectiveTTL   int      `json:"effective_ttl_sec"`
	FromDomain     string   `json:"from_domain"`
	Platform       string   `json:"platform"`
	MatchedTier    string   `json:"matched_tier"`
	CleanedLength  int      `json:"cleaned_length"`
	ExcludedTokens []string `json:"excluded_tokens"`
}

// DefaultOTPTTLSeconds 当邮件未显式声明有效期时的默认新鲜度判定窗口（10 分钟）
const DefaultOTPTTLSeconds = 600

var (
	reTTLPatterns = []*regexp.Regexp{
		// 中文（简/繁）句式：5分钟内有效 / 10 分鐘後失效 / 有效期為 15 分鐘 / 有效时间：30分钟 / 24小時內有效
		regexp.MustCompile(`(?i)(?:有效期(?:为|為|是)?|有效时间(?:为|是)?|有效時間(?:為|是)?|请在|請在|在)?\s*(\d{1,3})\s*(秒钟?|秒鐘?|分钟|分鐘|分|小时|小時|个小时|個小時)\s*(?:之?[内內])?(?:有效|[内內]输入|[内內]輸入|[内內]完成|[内內]使用|后失效|後失效|后过期|後過期|失效|过期|過期)`),
		regexp.MustCompile(`(?i)(?:有效期|有效时间|有效時間)\s*(?:为|為|是|:|：)?\s*(\d{1,3})\s*(秒钟?|秒鐘?|分钟|分鐘|分|小时|小時|个小时|個小時)`),
		// 英文句式：valid for 15 minutes / expires in 10 mins / expire in 30 minutes / within 5 minutes / good for 1 hour
		regexp.MustCompile(`(?i)\b(?:valid\s+for|expires?\s+in|expiring\s+in|good\s+for|active\s+for|within|lasts?\s+for)\s+(\d{1,3})\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b`),
		regexp.MustCompile(`(?i)\b(\d{1,3})[-\s]*(second|sec|minute|min|hour|hr)\s+(?:expiration|validity|window)\b`),
		// 日文句式：10分間有効 / 有効期限は15分 / 15分以内（必须带前缀或后缀，避免误匹配中文时间戳与重发冷却秒数）
		regexp.MustCompile(`(?i)(\d{1,3})\s*(秒|分間?|時間)\s*(?:以内|有効)`),
		regexp.MustCompile(`(?i)有効期限\s*(?:は|:|：)?\s*(\d{1,3})\s*(秒|分間?|時間)`),
		// 韩文句式：10분 이내 / 5분 동안 유효 / 유효시간 5분
		regexp.MustCompile(`(?i)(\d{1,3})\s*(분|초)\s*(?:이내|동안|간)`),
		regexp.MustCompile(`(?i)유효\s*시간\s*(?:은|는|:|：)?\s*(\d{1,3})\s*(분|초|시간)`),
		// 法/德/西语有效期声明：valable 15 minutes / gültig für 10 Minuten / válido por 10 minutos / expire dans 10 minutes / läuft in 15 Minuten ab / expira en 15 minutos
		regexp.MustCompile(`(?i)\b(?:valable|gültig\s+für|válido\s+por)\s+(\d{1,3})\s*(secondes?|sekunden?|segundos?|minutes?|minuten?|minutos?|heures?|stunden?|horas?)\b`),
		regexp.MustCompile(`(?i)\b(?:expire(?:nt)?\s+dans|läuft\s+in|expira\s+en)\s+(\d{1,3})\s*(secondes?|sekunden?|segundos?|minutes?|minuten?|minutos?|heures?|stunden?|horas?)(?:\s+ab)?\b`),
	}

	multiPartTLDs = map[string]bool{
		"co.uk": true, "org.uk": true, "ac.uk": true,
		"com.cn": true, "net.cn": true, "org.cn": true, "gov.cn": true, "edu.cn": true,
		"co.jp": true, "ne.jp": true, "or.jp": true,
		"com.hk": true, "com.tw": true, "com.sg": true, "com.au": true,
	}

	knownPlatformByDomain = map[string]string{
		"github.com":        "GitHub",
		"gitlab.com":        "GitLab",
		"google.com":        "Google",
		"youtube.com":       "YouTube",
		"openai.com":        "OpenAI",
		"chatgpt.com":       "OpenAI",
		"anthropic.com":     "Anthropic",
		"claude.ai":         "Claude",
		"cursor.sh":         "Cursor",
		"cursor.com":        "Cursor",
		"vercel.com":        "Vercel",
		"cloudflare.com":    "Cloudflare",
		"stripe.com":        "Stripe",
		"apple.com":         "Apple",
		"icloud.com":        "Apple",
		"microsoft.com":     "Microsoft",
		"live.com":          "Microsoft",
		"outlook.com":       "Outlook",
		"office.com":        "Microsoft",
		"discord.com":       "Discord",
		"discordapp.com":    "Discord",
		"telegram.org":      "Telegram",
		"steampowered.com":  "Steam",
		"steamcommunity.com": "Steam",
		"linux.do":          "LINUX DO",
		"spaceship.com":     "Spaceship",
		"namecheap.com":     "Namecheap",
		"namesilo.com":      "NameSilo",
		"porkbun.com":       "Porkbun",
		"notion.so":         "Notion",
		"figma.com":         "Figma",
		"linear.app":        "Linear",
		"slack.com":         "Slack",
		"zoom.us":           "Zoom",
		"x.com":             "X",
		"twitter.com":       "X",
		"amazon.com":        "Amazon",
		"amazonaws.com":     "AWS",
		"aws.amazon.com":    "AWS",
		"digitalocean.com":  "DigitalOcean",
		"tailscale.com":     "Tailscale",
		"proton.me":         "Proton",
		"protonmail.com":    "Proton",
		"fastmail.com":      "Fastmail",
		"zoho.com":          "Zoho",
		"zoho.com.cn":       "Zoho",
		"qq.com":            "QQ",
		"foxmail.com":       "Foxmail",
		"exmail.qq.com":     "腾讯企业邮",
		"weixin.qq.com":     "微信",
		"163.com":           "网易 163",
		"126.com":           "网易 126",
		"yeah.net":          "网易 Yeah",
		"aliyun.com":        "阿里云",
		"alibabacloud.com":  "阿里云",
		"tencent.com":       "腾讯云",
		"qcloud.com":        "腾讯云",
		"feishu.cn":         "飞书",
		"larksuite.com":     "Lark",
		"bilibili.com":      "Bilibili",
		"paypal.com":        "PayPal",
		"wise.com":          "Wise",
		"huggingface.co":    "Hugging Face",
		"supabase.io":       "Supabase",
		"supabase.com":      "Supabase",
		"neon.tech":         "Neon",
		"fly.io":            "Fly.io",
		"railway.app":       "Railway",
		"maillite.dev":      "MailLite",
	}
)

// ExtractMetadata 一次提取验证码、确认链接、显式 TTL 时效与可信注册域名平台标识
func ExtractMetadata(subject, textBody, htmlBody, fromAddr string, recipientHints ...string) Metadata {
	code := ExtractWithHints(subject, textBody, htmlBody, recipientHints...)
	verifyURL := ExtractVerifyURL(subject, textBody, htmlBody)
	ttl := 0
	if code != "" || verifyURL != "" {
		ttl = ExtractTTLSeconds(subject, textBody, htmlBody)
	}
	platform, domain := InferPlatformAndDomain(fromAddr)
	return Metadata{
		OTPCode:    code,
		VerifyURL:  verifyURL,
		TTLSeconds: ttl,
		FromDomain: domain,
		Platform:   platform,
	}
}

// ExtractTTLSeconds 解析邮件文本中声明的验证码/链接有效期秒数（范围 [60, 86400]，未声明返回 0）
func ExtractTTLSeconds(subject, textBody, htmlBody string) int {
	subject = truncateUTF8Bytes(subject, 4*1024)
	textBody = truncateUTF8Bytes(textBody, maxOTPTextScanBytes)
	htmlBody = truncateUTF8Bytes(htmlBody, maxOTPHTMLScanBytes)

	cleanSubj := sanitizeText(subject)
	effectiveText := textBody
	if strings.TrimSpace(htmlBody) != "" && IsCSSPollutedText(effectiveText) {
		effectiveText = ""
	}
	cleanText := sanitizeText(effectiveText)
	if strings.TrimSpace(htmlBody) != "" {
		cleanHTML := sanitizeHTML(htmlBody)
		if cleanText == "" {
			cleanText = cleanHTML
		} else if cleanHTML != "" && cleanHTML != cleanText {
			cleanText = cleanText + "\n" + cleanHTML
		}
	}
	combined := cleanSubj + "\n" + cleanText

	for _, re := range reTTLPatterns {
		matches := re.FindAllStringSubmatch(combined, 4)
		for _, m := range matches {
			if len(m) < 3 {
				continue
			}
			val, err := strconv.Atoi(strings.TrimSpace(m[1]))
			if err != nil || val <= 0 {
				continue
			}
			unit := strings.ToLower(strings.TrimSpace(m[2]))
			sec := 0
			switch {
			case strings.HasPrefix(unit, "sec") || strings.HasPrefix(unit, "秒") ||
				strings.HasPrefix(unit, "초") || strings.HasPrefix(unit, "sek") || strings.HasPrefix(unit, "seg"):
				sec = val
			case strings.HasPrefix(unit, "min") || strings.HasPrefix(unit, "分") ||
				strings.HasPrefix(unit, "분"):
				sec = val * 60
			case strings.HasPrefix(unit, "hour") || strings.HasPrefix(unit, "hr") ||
				strings.Contains(unit, "时") || strings.Contains(unit, "時") ||
				strings.HasPrefix(unit, "heure") || strings.HasPrefix(unit, "stunde") ||
				strings.HasPrefix(unit, "hora") || strings.HasPrefix(unit, "시간"):
				sec = val * 3600
			}
			if sec >= 60 && sec <= 86400 {
				return sec
			}
		}
	}
	return 0
}

var (
	reSRSForwardHost = regexp.MustCompile(`(?i)^srs[01]=.*=([a-z0-9-]+(?:\.[a-z0-9-]+)+)=[^=@]+$`)
	reValidHostChars = regexp.MustCompile(`^[a-z0-9-]+(?:\.[a-z0-9-]+)+$`)

	pureRelayHosts = map[string]bool{
		"privaterelay.appleid.com": true,
		"private.icloud.com":       true,
		"duck.com":                 true,
		"mozmail.com":              true,
		"simplelogin.co":           true,
		"simplelogin.com":          true,
		"addy.io":                  true,
		"anonaddy.com":             true,
	}

	relayKnownTLDs = map[string]bool{
		"com": true, "org": true, "net": true, "io": true, "dev": true, "ai": true,
		"app": true, "co": true, "cn": true, "me": true, "sh": true, "so": true,
		"us": true, "gg": true, "uk": true, "jp": true, "hk": true, "tw": true,
		"sg": true, "au": true, "de": true, "fr": true, "eu": true, "ca": true,
		"kr": true, "in": true, "nl": true, "ch": true, "se": true, "no": true,
		"fi": true, "es": true, "it": true, "br": true, "pl": true, "cz": true,
		"at": true, "be": true, "nz": true, "za": true, "il": true, "ae": true,
		"id": true, "my": true, "ph": true, "th": true, "vn": true, "edu": true,
		"gov": true, "info": true, "biz": true, "xyz": true, "tech": true, "cloud": true,
		"online": true, "site": true, "store": true, "shop": true, "pro": true, "cc": true,
		"tv": true, "fm": true, "ly": true, "to": true, "ac": true, "vc": true,
		"club": true, "top": true, "icu": true, "work": true, "link": true, "live": true,
		"email": true, "mail": true, "team": true, "chat": true, "zone": true, "plus": true,
		"one": true, "run": true, "page": true, "tools": true, "codes": true, "world": true,
		"global": true, "group": true, "studio": true, "design": true, "media": true, "games": true,
		"news": true, "social": true, "community": true, "foundation": true,
	}
)

func registrableFromCleanHost(host string) string {
	host = strings.Trim(strings.ToLower(host), ". ")
	if host == "" || !strings.Contains(host, ".") || strings.ContainsAny(host, " \t/\\") {
		return ""
	}
	parts := strings.Split(host, ".")
	if len(parts) <= 2 {
		return host
	}
	lastTwo := parts[len(parts)-2] + "." + parts[len(parts)-1]
	if multiPartTLDs[lastTwo] && len(parts) >= 3 {
		return parts[len(parts)-3] + "." + lastTwo
	}
	return lastTwo
}

func isPureRelayHost(host string) bool {
	if pureRelayHosts[host] {
		return true
	}
	for rh := range pureRelayHosts {
		if strings.HasSuffix(host, "."+rh) {
			return true
		}
	}
	return false
}

// IsPureRelayAddress 判断发件地址是否属于不透明隐私中继域名且未能解包出真实第三方发件域
func IsPureRelayAddress(rawAddr string) bool {
	localPart, host := splitCleanEmailParts(rawAddr)
	origHost, pureRelay := unwrapRelaySenderHost(localPart, host)
	return pureRelay && origHost == ""
}

func isRelayCapableHost(host string) bool {
	if isPureRelayHost(host) {
		return true
	}
	return host == "icloud.com" || strings.HasSuffix(host, ".icloud.com") ||
		host == "me.com" || strings.HasSuffix(host, ".me.com")
}

func hasASCIIAlphaAndDigitOrDigitOnly(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= '0' && s[i] <= '9' {
			return true
		}
	}
	return false
}

// unwrapRelaySenderHost 还原 iCloud Hide My Email / DuckDuckGo (_at_) 与 SRS 转发地址中的真实发件域名（防伪造排除 maillite.dev）
func unwrapRelaySenderHost(localPart, host string) (origHost string, pureRelay bool) {
	pureRelay = isPureRelayHost(host)
	if localPart == "" || !isRelayCapableHost(host) {
		return "", pureRelay
	}

	if m := reSRSForwardHost.FindStringSubmatch(localPart); len(m) == 2 {
		cand := strings.ToLower(m[1])
		if reValidHostChars.MatchString(cand) && registrableFromCleanHost(cand) != "maillite.dev" {
			return cand, pureRelay
		}
	}

	atPos := strings.LastIndex(localPart, "_at_")
	if atPos < 0 {
		return "", pureRelay
	}
	rest := localPart[atPos+4:]
	if rest == "" {
		return "", pureRelay
	}

	// 变体 1：保留点号域名（如 noreply_at_github.com_a1b2c3d4）
	if strings.Contains(rest, ".") {
		cand := rest
		if u := strings.IndexByte(rest, '_'); u > 0 {
			cand = rest[:u]
		}
		if reValidHostChars.MatchString(cand) && registrableFromCleanHost(cand) != "maillite.dev" {
			return cand, pureRelay
		}
	}

	// 变体 2：点号被转为下划线并附带随机路由后缀（如 noreply_at_github_com_a1b2c3d4_5678）
	rawParts := strings.Split(rest, "_")
	tokens := make([]string, 0, len(rawParts))
	for _, p := range rawParts {
		if p != "" {
			tokens = append(tokens, p)
		}
	}
	for len(tokens) > 2 {
		tail := tokens[len(tokens)-1]
		if hasASCIIAlphaAndDigitOrDigitOnly(tail) || !relayKnownTLDs[tail] {
			tokens = tokens[:len(tokens)-1]
			continue
		}
		break
	}
	if len(tokens) >= 2 && relayKnownTLDs[tokens[len(tokens)-1]] {
		cand := strings.Join(tokens, ".")
		if reValidHostChars.MatchString(cand) && registrableFromCleanHost(cand) != "maillite.dev" {
			return cand, pureRelay
		}
	}
	return "", pureRelay
}

func splitCleanEmailParts(rawAddr string) (localPart, host string) {
	s := strings.TrimSpace(rawAddr)
	if s == "" {
		return "", ""
	}
	if lt := strings.LastIndexByte(s, '<'); lt >= 0 {
		if gt := strings.IndexByte(s[lt+1:], '>'); gt >= 0 {
			s = s[lt+1 : lt+1+gt]
		}
	}
	s = strings.ToLower(strings.Trim(s, " \t\r\n\"'<>"))
	if at := strings.LastIndexByte(s, '@'); at >= 0 {
		return strings.TrimSpace(s[:at]), strings.Trim(s[at+1:], ". ")
	}
	return "", strings.Trim(s, ". ")
}

// ExtractRegistrableDomain 从发件地址（如 "GitHub <noreply@mail.github.com>"）提取主注册域名（如 "github.com"）
func ExtractRegistrableDomain(rawAddr string) string {
	localPart, host := splitCleanEmailParts(rawAddr)
	if origHost, _ := unwrapRelaySenderHost(localPart, host); origHost != "" {
		return registrableFromCleanHost(origHost)
	}
	return registrableFromCleanHost(host)
}

// InferPlatformAndDomain 基于纯净发件域名映射规范化平台名称（摆脱对可伪造 FromName 的依赖）
func InferPlatformAndDomain(fromAddr string) (platform, domain string) {
	localPart, fullHost := splitCleanEmailParts(fromAddr)
	origHost, pureRelay := unwrapRelaySenderHost(localPart, fullHost)
	if origHost != "" {
		fullHost = origHost
	} else if pureRelay {
		return "", registrableFromCleanHost(fullHost)
	}
	domain = registrableFromCleanHost(fullHost)
	if fullHost != "" {
		if p, ok := knownPlatformByDomain[fullHost]; ok {
			return p, domain
		}
	}
	if domain == "" {
		return "", ""
	}
	if p, ok := knownPlatformByDomain[domain]; ok {
		return p, domain
	}
	base := strings.Split(domain, ".")[0]
	runeCount := utf8.RuneCountInString(base)
	if runeCount >= 2 && runeCount <= 24 {
		firstRune, size := utf8.DecodeRuneInString(base)
		if firstRune != utf8.RuneError && size > 0 {
			return string(unicode.ToUpper(firstRune)) + base[size:], domain
		}
	}
	return domain, domain
}

// Diagnose 执行离线规则分层诊断，返回命中的规则梯队、排除干扰词与 TTL 解析结果
func Diagnose(subject, textBody, htmlBody, fromAddr string, recipientHints ...string) Diagnosis {
	subject = truncateUTF8Bytes(subject, 4*1024)
	textBody = truncateUTF8Bytes(textBody, maxOTPTextScanBytes)
	htmlBody = truncateUTF8Bytes(htmlBody, maxOTPHTMLScanBytes)
	plainFromHTML := ""
	if strings.TrimSpace(htmlBody) != "" {
		plainFromHTML = truncateUTF8Bytes(HTMLToPlainText(htmlBody), maxOTPTextScanBytes)
	}
	excludedMap := collectExcludedTokens(subject, textBody, plainFromHTML, recipientHints...)

	excludedList := make([]string, 0, len(excludedMap))
	for k := range excludedMap {
		excludedList = append(excludedList, k)
	}
	sort.Strings(excludedList)

	cleanSubj := sanitizeText(subject)
	effectiveText := textBody
	if strings.TrimSpace(htmlBody) != "" && IsCSSPollutedText(effectiveText) {
		effectiveText = ""
	}
	effectiveText = stripQuotedReplyPlainText(effectiveText)
	cleanText := sanitizeText(effectiveText)
	if plainFromHTML != "" {
		cleanHTML := sanitizeText(plainFromHTML)
		if cleanText == "" {
			cleanText = cleanHTML
		} else if cleanHTML != "" && cleanHTML != cleanText {
			cleanText = cleanText + "\n" + cleanHTML
		}
	}
	combined := cleanSubj + "\n" + cleanText

	tier := "no_match"
	code := ""
	if reKeywordsGate.MatchString(combined) || reGooglePrefixed.MatchString(combined) {
		if m := reGooglePrefixed.FindStringSubmatchIndex(combined); len(m) >= 4 {
			val := combined[m[2]:m[3]]
			if isTokenIsolated(combined, m[0], m[3]) && !excludedMap[canonicalExcludeKey(val)] {
				code = val
				tier = "google_g_prefix"
			}
		}
		if code == "" {
			if c := matchDirectPatterns(cleanSubj, reExplicitDirectPatterns, excludedMap); c != "" {
				code = c
				tier = "subject_explicit_tier1"
			} else if c := matchDirectPatterns(cleanText, reExplicitDirectPatterns, excludedMap); c != "" {
				code = c
				tier = "body_explicit_tier1"
			} else if c := matchDirectPatterns(cleanSubj, reLooseDirectPatterns, excludedMap); c != "" {
				code = c
				tier = "subject_loose_tier2"
			} else if c := matchDirectPatterns(cleanText, reLooseDirectPatterns, excludedMap); c != "" {
				code = c
				tier = "body_loose_tier2"
			} else if c := scoreWindowCandidates(cleanSubj, true, excludedMap); c != "" {
				code = c
				tier = "subject_window_tier3"
			} else if c := scoreWindowCandidates(cleanText, false, excludedMap); c != "" {
				code = c
				tier = "body_window_tier3"
			} else if cleanSubj != "" && cleanText != "" && reKeywordsGate.MatchString(cleanSubj) {
				headCombined := cleanSubj + "\n" + truncateUTF8Runes(cleanText, 160)
				if c := scoreWindowCandidates(headCombined, false, excludedMap); c != "" {
					code = c
					tier = "subject_body_cross_window_tier4"
				}
			}
		}
	}

	verifyURL := ExtractVerifyURL(subject, textBody, htmlBody)
	if code == "" && verifyURL != "" {
		tier = "magic_link_only"
	}

	ttl := ExtractTTLSeconds(subject, textBody, htmlBody)
	effTTL := ttl
	if effTTL <= 0 {
		effTTL = DefaultOTPTTLSeconds
	}
	platform, domain := InferPlatformAndDomain(fromAddr)

	return Diagnosis{
		OTPCode:        code,
		VerifyURL:      verifyURL,
		TTLSeconds:     ttl,
		EffectiveTTL:   effTTL,
		FromDomain:     domain,
		Platform:       platform,
		MatchedTier:    tier,
		CleanedLength:  len(strings.TrimSpace(combined)),
		ExcludedTokens: excludedList,
	}
}
