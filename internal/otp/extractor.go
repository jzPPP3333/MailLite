package otp

import (
	"html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var (
	reScriptStyle = regexp.MustCompile(`(?is)<(script|style|head|svg)[^>]*>.*?</(script|style|head|svg)>`)
	reHTMLTags    = regexp.MustCompile(`(?s)<[^>]+>`)
	reURLs        = regexp.MustCompile(`(?i)https?://[^\s"'<>]+`)
	reEmails      = regexp.MustCompile(`[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}`)
	reHexColor    = regexp.MustCompile(`#[0-9a-fA-F]{3,8}\b`)
	reFullDate    = regexp.MustCompile(`\b20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?`)
	reClockTime   = regexp.MustCompile(`\b\d{1,2}:\d{2}(:\d{2})?\b`)
	reSpaces      = regexp.MustCompile(`\s+`)

	// 过滤美国/加拿大页脚地址邮编（如 Mountain View, CA 94043 / Cupertino, CA 95014）及常见英文街道门牌号
	reUSStateZip  = regexp.MustCompile(`\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|ON|BC|QC)\s+\d{5}(?:-\d{4})?\b`)
	reStreetAddr  = regexp.MustCompile(`(?i)\b\d{3,5}\s+[A-Z][a-zA-Z]+\s+(?:Parkway|Pkwy|Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Way|Drive|Dr|Lane|Ln|Suite|Ste)\b`)
	reCopyrightLn = regexp.MustCompile(`(?i)(?:©|Copyright\s*\(c\)|All\s+rights\s+reserved)[^\n]{0,200}`)

	// Google 专属 G-123456 格式，返回后面的 6 位纯数字方便直接粘贴至输入框
	reGooglePrefixed = regexp.MustCompile(`\b[Gg]-(\d{6})\b`)

	// 强上下文直连匹配（高置信度）
	reDirectPatterns = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(?:验证码|校验码|动态码|确认码|安全码|认证码|验证代码|登录代码|激活码)(?:\s*(?:为|是|:|：|is))?\s*[\[【(（"']?\s*([0-9]{4,8}|[A-Z0-9]{2,4}-[A-Z0-9]{2,4})\s*[\]】)）"']?`),
		regexp.MustCompile(`(?i)(?:verification|security|confirmation|login|access|auth|authentication|one-time|single-use)\s+(?:code|passcode|password)(?:\s*(?:is|:))?\s*["'\[]?\s*([0-9]{4,8}|[A-Z0-9]{5,8}|[A-Z0-9]{3,4}-[A-Z0-9]{3,4})\b`),
		regexp.MustCompile(`(?i)\b(?:code|passcode|otp)\s*(?:is|:|：)\s*["'\[]?\s*([0-9]{4,8}|[A-Z0-9]{5,8})\b`),
		regexp.MustCompile(`(?i)\b([0-9]{4,8})\s+is\s+your\b[^.!\n]{0,45}\b(?:code|otp|passcode|pin)\b`),
		regexp.MustCompile(`(?i)\b([0-9]{4,8})\s*(?:是您的|为您的|是你的)[^。！\n]{0,20}(?:验证码|校验码|动态码|安全码|代码)`),
	}

	reKeywordsGate = regexp.MustCompile(`(?i)(验证码|校验码|动态码|确认码|安全码|认证码|验证代码|登录代码|一次性密码|激活码|verification\s*code|security\s*code|confirmation\s*code|login\s*code|access\s*code|auth\s*code|authentication\s*code|one-time\s*(?:code|password)|single-use\s*code|passcode|\botp\b|your\s+code\s+is)`)

	reAnchorLoc  = regexp.MustCompile(`(?i)(验证码|校验码|动态码|确认码|安全码|认证码|验证代码|登录代码|verification|security|confirmation|passcode|\botp\b|code)`)
	reDigitsCand = regexp.MustCompile(`\b(\d{4,8})\b`)
	reAlphaCand  = regexp.MustCompile(`\b([A-Z0-9]{5,8})\b`)

	// Magic Link / 验证激活确认链接匹配规则
	reAnchorTag      = regexp.MustCompile(`(?is)<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>(.*?)</a>`)
	reRawHTTPURL     = regexp.MustCompile(`(?i)https?://[^\s<>"')\]}，。；！]+`)
	reBadURLKeywords = regexp.MustCompile(`(?i)(unsubscribe|optout|opt-out|preferences|notification-settings|privacy|terms|legal|policy|helpcenter|support\.|careers|about|twitter\.com|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|play\.google\.com|apps\.apple\.com|\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js|woff|woff2|ttf|pdf)(?:\?|$))`)
	reBadAnchorLabel = regexp.MustCompile(`(?i)(退订|取消订阅|隐私|条款|帮助|支持|联系我们|了解详情|unsubscribe|privacy|terms|help|support|learn\s+more|view\s+in\s+browser|manage\s+preferences)`)
	reGoodAnchorText = regexp.MustCompile(`(?i)(验证|确认|激活|校验|绑定|完成注册|立即登录|授权登录|重置密码|批准|verify|confirm|activate|validate|authorize|approve|magic\s*link|sign\s*in|log\s*in|complete\s+registration|reset\s+password)`)
	reGoodURLPath    = regexp.MustCompile(`(?i)(verify|confirm|activate|validation|validate|bind|magic|authorize|approve|reset[-_]?password|safe/mail|token=|ticket=|code=|key=|auth[-_]?token|email[-_]?confirm|LinkID=)`)
	reTextLinkCtx    = regexp.MustCompile(`(?i)(点击|链接|验证|确认|激活|校验|绑定|重置|click|verify|confirm|activate|follow\s+this\s+link)`)
)

// Extract 从邮件主题、纯文本正文与 HTML 正文中提取最高置信度的验证码（无匹配则返回空字符串）
func Extract(subject, textBody, htmlBody string) string {
	cleanSubj := sanitizeText(subject)
	cleanText := sanitizeText(textBody)
	if cleanText == "" && htmlBody != "" {
		cleanText = sanitizeHTML(htmlBody)
	} else if htmlBody != "" {
		cleanText = cleanText + "\n" + sanitizeHTML(htmlBody)
	}

	combined := cleanSubj + "\n" + cleanText
	if !reKeywordsGate.MatchString(combined) && !reGooglePrefixed.MatchString(combined) {
		return ""
	}

	// 1. 优先从主题中直接匹配（许多平台标题直接带验证码，噪声最低）
	if code := matchHighConfidence(cleanSubj); code != "" {
		return code
	}

	// 2. 正文高置信模板匹配
	if code := matchHighConfidence(cleanText); code != "" {
		return code
	}

	// 3. 锚点邻近窗口评分匹配（处理换行、表格排版把“验证码”和“数字”拆开的情况）
	if code := scoreWindowCandidates(cleanSubj, true); code != "" {
		return code
	}
	return scoreWindowCandidates(cleanText, false)
}

// ExtractVerifyURL 智能提取邮件中的激活、邮箱绑定、魔法登录或安全确认链接（严格过滤退订、隐私政策与静态资源）
func ExtractVerifyURL(subject, textBody, htmlBody string) string {
	bestURL := ""
	bestScore := 0

	subjHasIntent := reGoodAnchorText.MatchString(subject)

	// 1. 优先扫描 HTML <a href="...">按钮文字</a>
	if strings.TrimSpace(htmlBody) != "" {
		matches := reAnchorTag.FindAllStringSubmatch(htmlBody, -1)
		for _, m := range matches {
			if len(m) < 3 {
				continue
			}
			rawHref := cleanExtractedURL(m[1])
			if !isCandidateHTTPURL(rawHref) {
				continue
			}
			label := strings.TrimSpace(html.UnescapeString(reHTMLTags.ReplaceAllString(m[2], " ")))
			if reBadAnchorLabel.MatchString(label) {
				continue
			}

			score := 0
			if reGoodAnchorText.MatchString(label) {
				score += 65
			}
			if reGoodURLPath.MatchString(rawHref) {
				score += 45
			}
			if subjHasIntent && score > 0 {
				score += 15
			}
			if len(rawHref) > 48 && strings.Contains(rawHref, "?") {
				score += 8
			}

			if score > bestScore {
				bestScore = score
				bestURL = rawHref
			}
		}
	}

	// 2. 扫描纯文本正文中的裸链接及上下文提示
	if strings.TrimSpace(textBody) != "" {
		unescaped := html.UnescapeString(textBody)
		idxs := reRawHTTPURL.FindAllStringIndex(unescaped, -1)
		for _, loc := range idxs {
			rawHref := cleanExtractedURL(unescaped[loc[0]:loc[1]])
			if !isCandidateHTTPURL(rawHref) {
				continue
			}
			ctxStart := loc[0] - 80
			if ctxStart < 0 {
				ctxStart = 0
			}
			beforeCtx := unescaped[ctxStart:loc[0]]
			if reBadAnchorLabel.MatchString(beforeCtx) {
				continue
			}

			score := 0
			if reGoodURLPath.MatchString(rawHref) {
				score += 50
			}
			if reTextLinkCtx.MatchString(beforeCtx) {
				score += 35
			}
			if subjHasIntent && score > 0 {
				score += 15
			}

			if score > bestScore {
				bestScore = score
				bestURL = rawHref
			}
		}
	}

	if bestScore >= 50 {
		return bestURL
	}
	return ""
}

func cleanExtractedURL(raw string) string {
	s := strings.TrimSpace(html.UnescapeString(raw))
	s = strings.TrimRight(s, ".,;!?'\">)]}，。；！）】")
	return s
}

func isCandidateHTTPURL(raw string) bool {
	if raw == "" || len(raw) > 2048 {
		return false
	}
	lower := strings.ToLower(raw)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		return false
	}
	if reBadURLKeywords.MatchString(raw) {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return false
	}
	// 纯域名根路径（如 https://account.apple.com 或 https://portal.example.com/）通常是官网入口而非一次性验证链接
	cleanPath := strings.Trim(u.Path, "/")
	if cleanPath == "" && u.RawQuery == "" {
		return false
	}
	return true
}

func matchHighConfidence(text string) string {
	if text == "" {
		return ""
	}
	if m := reGooglePrefixed.FindStringSubmatch(text); len(m) == 2 {
		return m[1]
	}
	for _, re := range reDirectPatterns {
		matches := re.FindAllStringSubmatch(text, -1)
		for _, m := range matches {
			if len(m) < 2 {
				continue
			}
			cand := strings.TrimSpace(m[1])
			if isValidCodeCandidate(cand, true) {
				return cand
			}
		}
	}
	return ""
}

func scoreWindowCandidates(text string, inSubject bool) string {
	if text == "" {
		return ""
	}
	anchors := reAnchorLoc.FindAllStringIndex(text, -1)
	if len(anchors) == 0 {
		return ""
	}

	type candidate struct {
		val   string
		start int
		end   int
		score int
	}

	var cands []candidate

	for _, idx := range reDigitsCand.FindAllStringSubmatchIndex(text, -1) {
		val := text[idx[2]:idx[3]]
		if !isBoundaryClean(text, idx[2], idx[3]) || !isValidCodeCandidate(val, false) {
			continue
		}
		base := 30
		if len(val) == 6 {
			base += 20
		} else if len(val) == 4 || len(val) == 5 || len(val) == 8 {
			base += 10
		}
		cands = append(cands, candidate{val: val, start: idx[2], end: idx[3], score: base})
	}

	for _, idx := range reAlphaCand.FindAllStringSubmatchIndex(text, -1) {
		val := text[idx[2]:idx[3]]
		if !isBoundaryClean(text, idx[2], idx[3]) || !hasBothAlphaAndDigit(val) {
			continue
		}
		cands = append(cands, candidate{val: val, start: idx[2], end: idx[3], score: 35})
	}

	bestCode := ""
	bestScore := 0

	for _, c := range cands {
		minDist := 999999
		afterAnchor := false
		for _, a := range anchors {
			var dist int
			if c.start >= a[1] {
				dist = c.start - a[1]
				if dist < minDist {
					minDist = dist
					afterAnchor = true
				}
			} else if a[0] >= c.end {
				dist = a[0] - c.end
				if dist < minDist {
					minDist = dist
					afterAnchor = false
				}
			}
		}

		maxRange := 95
		if inSubject {
			maxRange = 60
		}
		if minDist > maxRange {
			continue
		}

		total := c.score + (maxRange - minDist)
		if afterAnchor {
			total += 15
		}
		if inSubject {
			total += 25
		}
		if total > bestScore {
			bestScore = total
			bestCode = c.val
		}
	}

	if bestScore >= 65 {
		return bestCode
	}
	return ""
}

func isValidCodeCandidate(s string, nearDirectAnchor bool) bool {
	clean := strings.ReplaceAll(s, "-", "")
	if len(clean) < 4 || len(clean) > 8 {
		return false
	}
	allDigits := true
	for i := 0; i < len(clean); i++ {
		ch := clean[i]
		if ch < '0' || ch > '9' {
			allDigits = false
			break
		}
	}
	if allDigits {
		// 避免把常见公历年份（如页脚 © 2026）误判成 4 位验证码
		if len(clean) == 4 && !nearDirectAnchor {
			if yr, err := strconv.Atoi(clean); err == nil && yr >= 1990 && yr <= 2035 {
				return false
			}
		}
		return true
	}
	return hasBothAlphaAndDigit(clean)
}

func hasBothAlphaAndDigit(s string) bool {
	hasA, hasD := false, false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= '0' && c <= '9':
			hasD = true
		case c >= 'A' && c <= 'Z':
			hasA = true
		default:
			return false
		}
	}
	return hasA && hasD
}

func isBoundaryClean(text string, start, end int) bool {
	if start > 0 {
		prev := text[start-1]
		if prev == '#' || prev == '$' || prev == '¥' || prev == '.' || prev == '/' || prev == '-' {
			return false
		}
	}
	if end < len(text) {
		next := text[end]
		if next == '%' || next == '.' || next == '/' {
			return false
		}
	}
	return true
}

func sanitizeHTML(rawHTML string) string {
	s := reScriptStyle.ReplaceAllString(rawHTML, " ")
	s = reHTMLTags.ReplaceAllString(s, " ")
	s = html.UnescapeString(s)
	return sanitizeText(s)
}

func sanitizeText(raw string) string {
	if raw == "" {
		return ""
	}
	s := html.UnescapeString(raw)
	s = reCopyrightLn.ReplaceAllString(s, " ")
	s = reUSStateZip.ReplaceAllString(s, " ")
	s = reStreetAddr.ReplaceAllString(s, " ")
	s = reURLs.ReplaceAllString(s, " ")
	s = reEmails.ReplaceAllString(s, " ")
	s = reHexColor.ReplaceAllString(s, " ")
	s = reFullDate.ReplaceAllString(s, " ")
	s = reClockTime.ReplaceAllString(s, " ")
	s = reSpaces.ReplaceAllString(s, " ")
	return strings.TrimSpace(s)
}
