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
			case strings.HasPrefix(unit, "sec") || strings.HasPrefix(unit, "秒"):
				sec = val
			case strings.HasPrefix(unit, "min") || strings.HasPrefix(unit, "分"):
				sec = val * 60
			case strings.HasPrefix(unit, "hour") || strings.HasPrefix(unit, "hr") || strings.Contains(unit, "时") || strings.Contains(unit, "時"):
				sec = val * 3600
			}
			if sec >= 60 && sec <= 86400 {
				return sec
			}
		}
	}
	return 0
}

// ExtractRegistrableDomain 从发件地址（如 "GitHub <noreply@mail.github.com>"）提取主注册域名（如 "github.com"）
func ExtractRegistrableDomain(rawAddr string) string {
	s := strings.TrimSpace(rawAddr)
	if s == "" {
		return ""
	}
	if lt := strings.LastIndexByte(s, '<'); lt >= 0 {
		if gt := strings.IndexByte(s[lt+1:], '>'); gt >= 0 {
			s = s[lt+1 : lt+1+gt]
		}
	}
	s = strings.ToLower(strings.Trim(s, " \t\r\n\"'<>"))
	at := strings.LastIndexByte(s, '@')
	host := s
	if at >= 0 {
		host = s[at+1:]
	}
	host = strings.Trim(host, ". ")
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

// InferPlatformAndDomain 基于纯净发件域名映射规范化平台名称（摆脱对可伪造 FromName 的依赖）
func InferPlatformAndDomain(fromAddr string) (platform, domain string) {
	s := strings.ToLower(strings.TrimSpace(fromAddr))
	if lt := strings.LastIndexByte(s, '<'); lt >= 0 {
		if gt := strings.IndexByte(s[lt+1:], '>'); gt >= 0 {
			s = s[lt+1 : lt+1+gt]
		}
	}
	fullHost := ""
	if at := strings.LastIndexByte(s, '@'); at >= 0 {
		fullHost = strings.Trim(s[at+1:], ". \"'<>")
	}
	domain = ExtractRegistrableDomain(fromAddr)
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
	excludedMap := collectExcludedTokens(subject, textBody, htmlBody, recipientHints...)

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
