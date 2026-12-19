package store

import (
	"strings"
	"unicode/utf8"
)

// SenderKeyExpr SQL 层双向对话对象索引列：写入与迁移阶段已按收发方向归一化至 m.sender_key
const SenderKeyExpr = `m.sender_key`

// OfficialFeedbackBotName 官方反馈会话的统一规范化 Bot 名称
const OfficialFeedbackBotName = "MailLite 官方反馈 Bot"

// IsOfficialFeedbackAddress 判断邮箱或会话标识是否属于 MailLite 官方反馈 Bot 地址集
func IsOfficialFeedbackAddress(raw string) bool {
	primary := ExtractPrimaryEmail(raw)
	if primary == "" {
		primary = strings.ToLower(strings.Trim(strings.TrimSpace(raw), " \t\r\n\"'<>"))
	}
	switch primary {
	case "feedback@maillite.dev", "support@maillite.dev", "hi@maillite.dev":
		return true
	default:
		return false
	}
}

// ComputeSenderKey 计算收件场景的发件人会话标识
func ComputeSenderKey(fromAddress, fromName string) string {
	return ComputeConversationKey("inbound", fromAddress, fromName, "")
}

// ExtractPrimaryEmail 从可能包含多个收件人或 "显示名 <addr>" 的邮件地址串中提取首个规范化小写邮箱
func ExtractPrimaryEmail(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	parts := strings.FieldsFunc(s, func(r rune) bool {
		return r == ',' || r == ';' || r == '；'
	})
	for _, part := range parts {
		p := strings.TrimSpace(part)
		if p == "" {
			continue
		}
		if lt := strings.LastIndexByte(p, '<'); lt >= 0 {
			if gt := strings.IndexByte(p[lt+1:], '>'); gt >= 0 {
				candidate := strings.ToLower(strings.TrimSpace(p[lt+1 : lt+1+gt]))
				if strings.Contains(candidate, "@") {
					return candidate
				}
			}
		}
		cleaned := strings.ToLower(strings.Trim(p, " \t\r\n\"'<>"))
		if strings.Contains(cleaned, "@") && !strings.ContainsAny(cleaned, " \t") {
			return cleaned
		}
	}
	return ""
}

// ComputeConversationKey 计算与 SQL 表达式严格一致的双向对话唯一标识
func ComputeConversationKey(direction, fromAddress, fromName, toAddress string) string {
	if strings.EqualFold(strings.TrimSpace(direction), "outbound") {
		if primary := ExtractPrimaryEmail(toAddress); primary != "" {
			return primary
		}
		to := strings.ToLower(strings.TrimSpace(toAddress))
		if to != "" {
			return to
		}
	}
	if primary := ExtractPrimaryEmail(fromAddress); primary != "" {
		return primary
	}
	addr := strings.ToLower(strings.TrimSpace(fromAddress))
	if addr != "" {
		return addr
	}
	name := strings.ToLower(strings.TrimSpace(fromName))
	if name != "" {
		return "name:" + name
	}
	return "unknown"
}

var hardNoReplySubstrings = []string{
	"noreply",
	"no-reply",
	"no_reply",
	"donotreply",
	"do-not-reply",
	"do_not_reply",
	"mailer-daemon",
	"postmaster",
}

var feedLocalSubstrings = []string{
	"notification",
	"notifications",
	"notify",
	"alert",
	"alerts",
	"billing",
	"invoice",
	"receipt",
	"receipts",
	"newsletter",
	"digest",
	"updates",
	"update",
	"security",
	"verify",
	"verification",
	"account",
	"accounts",
	"automated",
	"system",
	"daemon",
	"bounce",
	"robot",
}

var feedExactGenericLocals = map[string]struct{}{
	"info":    {},
	"service": {},
	"support": {},
	"team":    {},
	"hello":   {},
}

func trimTrailingDigits(s string) string {
	return strings.TrimRight(s, "0123456789")
}

func splitLocalTokens(local string) []string {
	return strings.FieldsFunc(local, func(r rune) bool {
		return r == '.' || r == '-' || r == '_' || r == '+' || r == ' '
	})
}

func isAutomatedFeedDomain(domain string) bool {
	if domain == "" {
		return false
	}
	if strings.HasPrefix(domain, "notifications.") ||
		strings.HasPrefix(domain, "mail.") ||
		strings.HasPrefix(domain, "em.") ||
		strings.Contains(domain, ".notifications.") ||
		strings.Contains(domain, ".mail.") ||
		strings.Contains(domain, ".em.") {
		return true
	}
	for _, suffix := range []string{"amazonses.com", "sendgrid.net", "mailgun.org"} {
		if domain == suffix || strings.HasSuffix(domain, "."+suffix) {
			return true
		}
	}
	return false
}

func isAutomatedLocalPart(localPart string) bool {
	if localPart == "" {
		return false
	}
	baseLocal := localPart
	if plusIdx := strings.IndexByte(baseLocal, '+'); plusIdx > 0 {
		baseLocal = baseLocal[:plusIdx]
	}
	baseNoDigits := trimTrailingDigits(baseLocal)
	if _, ok := feedExactGenericLocals[baseLocal]; ok {
		return true
	}
	if _, ok := feedExactGenericLocals[baseNoDigits]; ok {
		return true
	}
	for _, kw := range feedLocalSubstrings {
		if strings.Contains(localPart, kw) {
			return true
		}
	}
	for _, tok := range splitLocalTokens(localPart) {
		switch trimTrailingDigits(tok) {
		case "news", "auth", "auto", "bot", "admin", "marketing", "promo":
			return true
		}
	}
	for _, kw := range []string{"news", "auth", "auto"} {
		if strings.HasPrefix(baseNoDigits, kw) || strings.HasSuffix(baseNoDigits, kw) {
			return true
		}
	}
	if strings.HasPrefix(baseNoDigits, "bot") && baseNoDigits != "both" {
		return true
	}
	if strings.HasSuffix(baseNoDigits, "bot") &&
		!strings.HasSuffix(baseNoDigits, "abbot") &&
		!strings.HasSuffix(baseNoDigits, "talbot") {
		return true
	}
	return false
}

// InferSenderCategory 纯本地确定性推断联系人分类（"people" | "feeds"），手动覆盖优先
func InferSenderCategory(senderKey, peerAddr, categoryOverride string, otpCount, verifyCount, outboundCount int) string {
	switch strings.ToLower(strings.TrimSpace(categoryOverride)) {
	case "people":
		return "people"
	case "feeds":
		return "feeds"
	}

	addr := strings.ToLower(strings.TrimSpace(peerAddr))
	if addr == "" {
		addr = strings.ToLower(strings.TrimSpace(senderKey))
	}
	localPart := strings.TrimPrefix(addr, "name:")
	domain := ""
	if at := strings.LastIndex(addr, "@"); at >= 0 {
		localPart = addr[:at]
		domain = addr[at+1:]
	}

	for _, kw := range hardNoReplySubstrings {
		if strings.Contains(localPart, kw) {
			return "feeds"
		}
	}
	if outboundCount > 0 {
		return "people"
	}
	if otpCount > 0 || verifyCount > 0 {
		return "feeds"
	}
	if isAutomatedLocalPart(localPart) || isAutomatedFeedDomain(domain) {
		return "feeds"
	}
	return "people"
}

var sceneSecurityKeywords = []string{
	"verify", "verification", "security", "2fa", "passcode", "login code", "launch code", "setup code",
	"验证码", "设置代码", "安全中心", "安全提醒", "安全团队", "登录验证", "身份验证", "密保",
	"驗證碼", "設置代碼", "設定代碼", "安全團隊", "登入驗證", "登錄驗證", "身份驗證",
}

var sceneBillingKeywords = []string{
	"billing", "invoice", "receipt", "payment", "stripe", "paypal", "paddle",
	"subscription", "statement", "发票", "账单", "收据", "订单", "支付", "扣款", "续费", "报销", "财务",
}

var sceneDevKeywords = []string{
	"github", "gitlab", "bitbucket", "cloudflare", "vercel", "netlify", "heroku",
	"amazonaws", "aliyun", "qcloud", "tencentcloud", "腾讯云", "阿里云", "sentry",
	"datadog", "grafana", "docker", "ci/cd", "pipeline", "deploy", "buildbot",
	"webhook", "ssl", "告警", "监控", "部署", "流水线", "证书",
}

// IsValidScene 判断是否为合法的 5 大智能场景标识
func IsValidScene(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "security", "people", "billing", "dev", "promo":
		return true
	default:
		return false
	}
}

// InferSenderScene 纯本地确定性推断会话所属 5 大智能场景（手动 sceneOverride 优先）
func InferSenderScene(senderKey, peerName, peerAddr, lastSubject, category, sceneOverride string, otpCount, verifyCount int) string {
	ov := strings.ToLower(strings.TrimSpace(sceneOverride))
	if IsValidScene(ov) {
		return ov
	}

	// 真人双向对话默认归入「真人往来 (people)」，避免因聊天主题提及合同/部署词被误归为通知组
	if category == "people" {
		return "people"
	}

	haystack := strings.ToLower(peerAddr + " " + peerName + " " + lastSubject + " " + senderKey)
	if otpCount > 0 || verifyCount > 0 {
		return "security"
	}
	for _, kw := range sceneSecurityKeywords {
		if strings.Contains(haystack, kw) {
			return "security"
		}
	}
	for _, kw := range sceneBillingKeywords {
		if strings.Contains(haystack, kw) {
			return "billing"
		}
	}
	for _, kw := range sceneDevKeywords {
		if strings.Contains(haystack, kw) {
			return "dev"
		}
	}
	return "promo"
}

// NormalizeFolderPattern 规范化域名后缀或发件邮箱通配规则；对全匹配脏串（如 * / *@*）返回空字符串拦截
func NormalizeFolderPattern(raw string) string {
	p := strings.ToLower(strings.TrimSpace(raw))
	p = strings.Trim(p, "\"'<> ")
	if p == "" {
		return ""
	}
	if strings.ContainsAny(p, " \t\r\n,;") {
		return ""
	}

	// 拒绝仅包含通配符与分隔符的全匹配串（防止误吞全库会话）
	strippedMeta := strings.NewReplacer("*", "", "@", "", ".", "").Replace(p)
	if strippedMeta == "" {
		return ""
	}

	if strings.HasPrefix(p, "@") {
		p = "*" + p
	} else if !strings.Contains(p, "@") {
		if strings.HasPrefix(p, "*.") {
			p = "*@" + p
		} else if strings.HasPrefix(p, ".") {
			p = "*@*" + p
		} else if !strings.Contains(p, "*") && strings.Contains(p, ".") {
			// 纯域名简写（如 stripe.com / edu.cn）统一规范为 *@domain
			p = "*@" + p
		}
	}

	// 合并连续星号避免冗余
	for strings.Contains(p, "**") {
		p = strings.ReplaceAll(p, "**", "*")
	}
	if utf8.RuneCountInString(p) > 120 {
		runes := []rune(p)
		p = string(runes[:120])
	}
	return p
}

// wildcardLinearMatch O(N) 双指针线性通配匹配，彻底杜绝正则回溯复杂度风险
func wildcardLinearMatch(pattern, target string) bool {
	pi, ti := 0, 0
	starIdx, matchIdx := -1, 0
	pLen, tLen := len(pattern), len(target)

	for ti < tLen {
		if pi < pLen && pattern[pi] == target[ti] {
			pi++
			ti++
		} else if pi < pLen && pattern[pi] == '*' {
			starIdx = pi
			matchIdx = ti
			pi++
		} else if starIdx != -1 {
			pi = starIdx + 1
			matchIdx++
			ti = matchIdx
		} else {
			return false
		}
	}
	for pi < pLen && pattern[pi] == '*' {
		pi++
	}
	return pi == pLen
}

// MatchFolderPattern 判断发件人邮箱/会话标识是否命中规范化后的自定义文件夹通配规则
func MatchFolderPattern(rawPattern, senderEmailOrKey string) bool {
	pat := NormalizeFolderPattern(rawPattern)
	if pat == "" {
		return false
	}
	target := strings.ToLower(strings.TrimSpace(senderEmailOrKey))
	if target == "" {
		return false
	}
	if strings.HasPrefix(target, "name:") {
		if strings.Contains(pat, "@") {
			return false
		}
		target = strings.TrimPrefix(target, "name:")
	}

	// 针对高频域名规则（*@*.edu.cn 或 *@stripe.com）做严格点号边界与子域名友好匹配
	if strings.HasPrefix(pat, "*@") {
		at := strings.LastIndexByte(target, '@')
		if at <= 0 || at >= len(target)-1 {
			return false
		}
		domain := target[at+1:]
		domPat := pat[2:]
		if strings.HasPrefix(domPat, "*.") && !strings.Contains(domPat[2:], "*") {
			suffix := domPat[2:]
			return domain == suffix || strings.HasSuffix(domain, "."+suffix)
		}
		if !strings.Contains(domPat, "*") {
			return domain == domPat || strings.HasSuffix(domain, "."+domPat)
		}
	}

	if !strings.Contains(pat, "*") {
		return target == pat
	}
	return wildcardLinearMatch(pat, target)
}

// MatchAnyFolderPattern 判断发件人是否命中任意一条文件夹通配规则
func MatchAnyFolderPattern(patterns []string, senderEmailOrKey string) bool {
	if len(patterns) == 0 || strings.TrimSpace(senderEmailOrKey) == "" {
		return false
	}
	for _, p := range patterns {
		if MatchFolderPattern(p, senderEmailOrKey) {
			return true
		}
	}
	return false
}
