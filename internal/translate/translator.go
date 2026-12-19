//go:build !lite

package translate

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	nethtml "golang.org/x/net/html"

	"mailbox-hub/internal/httputil"
)

var (
	reIgnoreBlocks   = regexp.MustCompile(`(?is)<(script|style|head|svg)[^>]*>.*?</(script|style|head|svg)>`)
	reBlockEndTags   = regexp.MustCompile(`(?i)</(p|div|tr|li|h[1-6]|blockquote|section|article)>|<br\s*/?>`)
	reAnyTag         = regexp.MustCompile(`(?s)<[^>]+>`)
	reBlankLines     = regexp.MustCompile(`\n{3,}`)
	reInlineSpaces   = regexp.MustCompile(`\s+`)
	reCombinedSep    = regexp.MustCompile(`\s*\[\[\[\s*948201\s*\]\]\]\s*`)
	reNodeMarker     = regexp.MustCompile(`\[\[\s*#\s*(\d+)\s*#\s*\]\]`)
	reSensitiveSubj  = regexp.MustCompile(`(?i)(verification|security\s*code|launch\s*code|setup\s*code|sign-up\s*code|signup\s*code|passcode|one-time|\botp\b|two-factor|\b2fa\b|reset\s+password|recovery\s+code|backup\s+code|secret\s+key|private\s+key|验证码|安全码|动态码|设置代码|重置密码|两步验证|恢复代码|驗證碼|安全碼|動態碼|設置代碼|設定代碼|重設密碼|重置密碼|兩步驗證|兩步驟驗證|恢復代碼|復原碼|認証コード|確認コード|ワンタイムパスワード|인증번호|인증코드)`)
	reSensitiveURL   = regexp.MustCompile(`(?i)https?://[^\s<>"')\]}]+`)
	reEmailNoise     = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
	reSensitiveToken = regexp.MustCompile(`\b(?:[Gg]-\d{6}|\d{4,8}|[A-Z0-9]{4}-[A-Z0-9]{4}|(?:sk|pk|rk|ghp|gho|mht)_[A-Za-z0-9_\-]{12,})\b`)
)

// IsSensitiveAuthMail 判断邮件是否包含验证码、激活链接或账户恢复密钥（用于后台静默预翻译硬拦截）
func IsSensitiveAuthMail(subject, otpCode, verifyURL string) bool {
	if strings.TrimSpace(otpCode) != "" || strings.TrimSpace(verifyURL) != "" {
		return true
	}
	return reSensitiveSubj.MatchString(subject)
}

type secretRedactor struct {
	tokens []string
}

func newSecretRedactor(explicitSecrets ...string) *secretRedactor {
	r := &secretRedactor{}
	for _, s := range explicitSecrets {
		trimmed := strings.TrimSpace(s)
		if len(trimmed) >= 4 {
			r.register(trimmed)
		}
	}
	return r
}

func (r *secretRedactor) register(val string) string {
	for i, existing := range r.tokens {
		if existing == val {
			return fmt.Sprintf("[[MHS_%d]]", i)
		}
	}
	idx := len(r.tokens)
	r.tokens = append(r.tokens, val)
	return fmt.Sprintf("[[MHS_%d]]", idx)
}

// mask 将文本中的显式验证码、验证链接、带参 URL 与高敏令牌替换为不可翻译占位符，防止敏感凭据外泄至第三方翻译服务
func (r *secretRedactor) mask(s string) string {
	if s == "" {
		return ""
	}
	out := s
	for i, tok := range r.tokens {
		if tok != "" && strings.Contains(out, tok) {
			out = strings.ReplaceAll(out, tok, fmt.Sprintf("[[MHS_%d]]", i))
		}
	}
	out = reSensitiveURL.ReplaceAllStringFunc(out, func(u string) string {
		return r.register(u)
	})
	out = reSensitiveToken.ReplaceAllStringFunc(out, func(m string) string {
		// 保留普通公历年份（如 2025 / 2026）可读性，其余 4~8 位数字验证码与 API 密钥一律本地脱敏占位
		if len(m) == 4 && (strings.HasPrefix(m, "19") || strings.HasPrefix(m, "20")) {
			return m
		}
		return r.register(m)
	})
	return out
}

var reRestoreSecret = regexp.MustCompile(`(?i)\[\[\s*MHS_(\d+)\s*\]\]`)

// restore 在本地将翻译返回文本中的占位符无损还原为原始验证码与链接
func (r *secretRedactor) restore(s string) string {
	if s == "" || len(r.tokens) == 0 {
		return s
	}
	return reRestoreSecret.ReplaceAllStringFunc(s, func(m string) string {
		sub := reRestoreSecret.FindStringSubmatch(m)
		if len(sub) == 2 {
			if idx, err := strconv.Atoi(sub[1]); err == nil && idx >= 0 && idx < len(r.tokens) {
				return r.tokens[idx]
			}
		}
		return m
	})
}

const combinedMarker = "\n\n[[[948201]]]\n\n"

// Result 表示单封邮件的主题、纯文本与原位富文本 HTML 双向自动翻译结果
type Result struct {
	TranslatedSubject string `json:"translated_subject"`
	TranslatedBody    string `json:"translated_body"`
	TranslatedHTML    string `json:"translated_html,omitempty"`
	HasTranslatedHTML bool   `json:"has_translated_html"`
	SourceLang        string `json:"source_lang"`
	TargetLang        string `json:"target_lang,omitempty"`
}

type dj1Response struct {
	Sentences []struct {
		Trans string `json:"trans"`
	} `json:"sentences"`
	Src string `json:"src"`
}

func cleanLanguageSample(subject, textBody, htmlBody string, maxRunes int) []rune {
	sample := subject + "\n" + ExtractReadableText(textBody, htmlBody)
	sample = reSensitiveURL.ReplaceAllString(sample, " ")
	sample = reEmailNoise.ReplaceAllString(sample, " ")
	runes := []rune(sample)
	if maxRunes > 0 && len(runes) > maxRunes {
		runes = runes[:maxRunes]
	}
	return runes
}

// DetectTargetLanguage 自动识别邮件原文语种并决定翻译目标语言：
//   - 中文为主（含夹杂英文品牌词、用户名或链接）-> 译为英文 ("en")
//   - 英文、日文、韩文及其他外文为主（含开头带中文收件人昵称的外文邮件）-> 译为简体中文 ("zh-CN")
func DetectTargetLanguage(subject, textBody, htmlBody string) string {
	runes := cleanLanguageSample(subject, textBody, htmlBody, 1500)
	var hanCount, kanaCount, hangulCount, otherLetterCount int
	for _, r := range runes {
		switch {
		case unicode.Is(unicode.Han, r):
			hanCount++
		case unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r):
			kanaCount++
		case unicode.Is(unicode.Hangul, r):
			hangulCount++
		case unicode.IsLetter(r):
			otherLetterCount++
		}
	}
	if hanCount == 0 {
		return "zh-CN"
	}
	if kanaCount >= 3 && float64(kanaCount)/float64(hanCount+kanaCount) >= 0.12 {
		return "zh-CN"
	}
	if hangulCount > hanCount {
		return "zh-CN"
	}
	if otherLetterCount == 0 {
		return "en"
	}
	if hanCount == 1 && otherLetterCount >= 3 {
		return "zh-CN"
	}
	if float64(hanCount)*3.5 >= float64(otherLetterCount) {
		return "en"
	}
	return "zh-CN"
}

// IsStaleSameLanguageCache 检测历史数据库缓存是否为旧版固定 tl=zh-CN 留下的“中译中”同语种无效缓存
func IsStaleSameLanguageCache(origSubject, origText, origHTML, transSubject, transBody, transHTML string) bool {
	if DetectTargetLanguage(origSubject, origText, origHTML) != "en" {
		return false
	}
	if strings.TrimSpace(transSubject) == "" && strings.TrimSpace(transBody) == "" && strings.TrimSpace(transHTML) == "" {
		return false
	}
	return DetectTargetLanguage(transSubject, transBody, transHTML) == "en"
}

// NeedsTranslation 判断邮件是否主要为非中文外文内容（用于后台静默自动预翻译过滤，中文邮件不静默预翻）
func NeedsTranslation(subject, textBody, htmlBody string) bool {
	if DetectTargetLanguage(subject, textBody, htmlBody) == "en" {
		return false
	}
	runes := cleanLanguageSample(subject, textBody, htmlBody, 800)
	var hanCount, kanaHangulCount, foreignLetterCount int
	for _, r := range runes {
		switch {
		case unicode.Is(unicode.Han, r):
			hanCount++
		case unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r) || unicode.Is(unicode.Hangul, r):
			kanaHangulCount++
			foreignLetterCount++
		case unicode.IsLetter(r):
			foreignLetterCount++
		}
	}
	if kanaHangulCount >= 4 {
		return true
	}
	if foreignLetterCount < 12 {
		return false
	}
	totalLetters := hanCount + foreignLetterCount
	return float64(hanCount)/float64(totalLetters) < 0.22
}

// MergeBilingualHTML 基于原始 HTML 与译后 HTML 生成保留完整排版的沉浸式双语对照 HTML
func MergeBilingualHTML(origHTML, transHTML string) string {
	if strings.TrimSpace(origHTML) == "" || strings.TrimSpace(transHTML) == "" {
		return transHTML
	}
	origDoc, err1 := nethtml.Parse(strings.NewReader(origHTML))
	zhDoc, err2 := nethtml.Parse(strings.NewReader(transHTML))
	if err1 != nil || err2 != nil {
		return transHTML
	}

	origNodes := collectTranslatableNodes(origDoc)
	zhNodes := collectTranslatableNodes(zhDoc)
	limit := len(origNodes)
	if len(zhNodes) < limit {
		limit = len(zhNodes)
	}

	for i := 0; i < limit; i++ {
		oText := strings.TrimSpace(reInlineSpaces.ReplaceAllString(origNodes[i].Data, " "))
		zLead, zCore, zTrail := splitSurroundingSpace(zhNodes[i].Data)
		if oText == "" || zCore == "" || strings.EqualFold(oText, zCore) {
			continue
		}
		// 按钮或超短链接文字保持单译文或简短并排，避免撑破圆角按钮；普通正文采用上下双语对照
		if insideInteractiveButton(zhNodes[i]) || utf8.RuneCountInString(oText) <= 14 {
			zhNodes[i].Data = zLead + zCore + " (" + oText + ")" + zTrail
			continue
		}
		parent := zhNodes[i].Parent
		if parent == nil {
			continue
		}
		// 将原单文本节点替换为：原文 + <br> + 继承原文字色的中文译文 span
		zhNodes[i].Data = zLead + oText
		brNode := &nethtml.Node{Type: nethtml.ElementNode, Data: "br"}
		spanNode := &nethtml.Node{
			Type: nethtml.ElementNode,
			Data: "span",
			Attr: []nethtml.Attribute{
				{Key: "style", Val: "display:inline-block;margin-top:4px;color:inherit;opacity:0.92;font-weight:500;"},
			},
		}
		spanNode.AppendChild(&nethtml.Node{
			Type: nethtml.TextNode,
			Data: zCore + zTrail,
		})
		nextSib := zhNodes[i].NextSibling
		parent.InsertBefore(brNode, nextSib)
		parent.InsertBefore(spanNode, nextSib)
	}

	var buf bytes.Buffer
	if err := nethtml.Render(&buf, zhDoc); err != nil {
		return transHTML
	}
	return buf.String()
}

func collectTranslatableNodes(doc *nethtml.Node) []*nethtml.Node {
	var list []*nethtml.Node
	var walk func(*nethtml.Node, bool)
	walk = func(n *nethtml.Node, skip bool) {
		if n.Type == nethtml.ElementNode {
			switch strings.ToLower(n.Data) {
			case "script", "style", "head", "title", "noscript", "code", "pre", "svg", "textarea":
				skip = true
			}
		}
		if !skip && n.Type == nethtml.TextNode {
			_, core, _ := splitSurroundingSpace(n.Data)
			if shouldTranslateSegment(core) {
				list = append(list, n)
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c, skip)
		}
	}
	walk(doc, false)
	return list
}

func insideInteractiveButton(n *nethtml.Node) bool {
	for p := n.Parent; p != nil; p = p.Parent {
		if p.Type == nethtml.ElementNode {
			tag := strings.ToLower(p.Data)
			if tag == "a" || tag == "button" {
				return true
			}
		}
	}
	return false
}

// ExtractReadableText 从纯文本或 HTML 正文中提取保留段落换行的可读文本
func ExtractReadableText(textBody, htmlBody string) string {
	src := strings.TrimSpace(textBody)
	if src == "" && strings.TrimSpace(htmlBody) != "" {
		s := reIgnoreBlocks.ReplaceAllString(htmlBody, "")
		s = reBlockEndTags.ReplaceAllString(s, "\n")
		s = reAnyTag.ReplaceAllString(s, " ")
		s = html.UnescapeString(s)
		lines := strings.Split(s, "\n")
		cleaned := make([]string, 0, len(lines))
		for _, line := range lines {
			line = strings.TrimSpace(reInlineSpaces.ReplaceAllString(line, " "))
			cleaned = append(cleaned, line)
		}
		src = strings.Join(cleaned, "\n")
	}
	src = strings.ReplaceAll(src, "\r\n", "\n")
	src = reBlankLines.ReplaceAllString(src, "\n\n")
	return strings.TrimSpace(src)
}

// AutoTranslate 自动识别邮件原文语种（中文译英文 en，英文及其他外文译简体中文 zh-CN）并保留富文本排版
func AutoTranslate(ctx context.Context, subject, textBody, htmlBody, proxyURL string, explicitSecrets ...string) (*Result, error) {
	targetLang := DetectTargetLanguage(subject, textBody, htmlBody)
	return TranslateTo(ctx, targetLang, subject, textBody, htmlBody, proxyURL, explicitSecrets...)
}

// ToSimplifiedChinese 翻译邮件标题、纯文本及原位保留排版的富文本 HTML 至简体中文（供后台外文预翻译等场景使用）
func ToSimplifiedChinese(ctx context.Context, subject, textBody, htmlBody, proxyURL string, explicitSecrets ...string) (*Result, error) {
	return TranslateTo(ctx, "zh-CN", subject, textBody, htmlBody, proxyURL, explicitSecrets...)
}

func normalizeTargetLang(targetLang string) string {
	trimmed := strings.TrimSpace(targetLang)
	if trimmed == "" || strings.EqualFold(trimmed, "auto") {
		return "zh-CN"
	}
	if strings.EqualFold(trimmed, "en") || strings.HasPrefix(strings.ToLower(trimmed), "en-") {
		return "en"
	}
	if strings.EqualFold(trimmed, "zh") || strings.EqualFold(trimmed, "zh-cn") || strings.EqualFold(trimmed, "zh_cn") {
		return "zh-CN"
	}
	return trimmed
}

// TranslateTo 按指定目标语言（如 "zh-CN" 或 "en"）翻译邮件标题、纯文本及原位富文本 HTML（自动在本地剥离验证码与敏感链接占位）
func TranslateTo(ctx context.Context, targetLang, subject, textBody, htmlBody, proxyURL string, explicitSecrets ...string) (*Result, error) {
	tl := normalizeTargetLang(targetLang)
	subj := strings.TrimSpace(subject)
	rawHTML := strings.TrimSpace(htmlBody)
	readable := ExtractReadableText(textBody, rawHTML)

	if subj == "" && readable == "" && rawHTML == "" {
		return nil, errors.New("邮件无可翻译的文本内容")
	}

	httpClient, err := httputil.NewProxyClient(proxyURL, 18*time.Second, nil)
	if err != nil {
		return nil, err
	}
	if tr, ok := httpClient.Transport.(*http.Transport); ok && tr != nil {
		defer tr.CloseIdleConnections()
	}

	redactor := newSecretRedactor(explicitSecrets...)
	maskedSubj := redactor.mask(subj)

	out := &Result{
		TargetLang: tl,
	}

	// 1. 若邮件包含富文本 HTML，优先执行 DOM 树原位文本节点替换，100% 保留图片、卡片与按钮样式
	if rawHTML != "" {
		tSubj, tHTML, plainFromDOM, lang, hErr := translateHTMLDocument(ctx, httpClient, tl, maskedSubj, rawHTML, redactor)
		if hErr == nil && tHTML != "" {
			out.TranslatedSubject = redactor.restore(tSubj)
			out.TranslatedHTML = tHTML
			out.HasTranslatedHTML = true
			out.TranslatedBody = redactor.restore(plainFromDOM)
			out.SourceLang = lang
			if out.TranslatedSubject == "" && maskedSubj != "" {
				if sTrans, sLang, sErr := translateWithFailover(ctx, httpClient, tl, maskedSubj); sErr == nil {
					out.TranslatedSubject = redactor.restore(sTrans)
					if out.SourceLang == "" {
						out.SourceLang = sLang
					}
				}
			}
			if out.TranslatedBody == "" {
				out.TranslatedBody = ExtractReadableText("", tHTML)
			}
			return out, nil
		}
	}

	// 2. 纯文本邮件（或极端畸形 HTML 回退）走纯文本分段脱敏翻译
	if utf8.RuneCountInString(readable) > 8000 {
		runes := []rune(readable)
		readable = string(runes[:8000]) + "\n\n[长邮件已截断后续部分]"
	}
	maskedReadable := redactor.mask(readable)

	if maskedSubj != "" && maskedReadable != "" && utf8.RuneCountInString(maskedSubj)+utf8.RuneCountInString(maskedReadable) <= 3200 {
		merged := maskedSubj + combinedMarker + maskedReadable
		if tMerged, lang, mErr := translateWithFailover(ctx, httpClient, tl, merged); mErr == nil {
			parts := reCombinedSep.Split(tMerged, 2)
			if len(parts) == 2 {
				out.TranslatedSubject = redactor.restore(strings.TrimSpace(parts[0]))
				out.TranslatedBody = redactor.restore(strings.TrimSpace(parts[1]))
				out.SourceLang = lang
				return out, nil
			}
		}
	}

	if maskedSubj != "" {
		tSubj, lang, sErr := translateWithFailover(ctx, httpClient, tl, maskedSubj)
		if sErr != nil {
			return nil, sErr
		}
		out.TranslatedSubject = redactor.restore(tSubj)
		out.SourceLang = lang
	}

	if maskedReadable != "" {
		chunks := splitIntoChunks(maskedReadable, 2400)
		translatedParts := make([]string, 0, len(chunks))
		for _, ch := range chunks {
			tPart, lang, cErr := translateWithFailover(ctx, httpClient, tl, ch)
			if cErr != nil {
				return nil, cErr
			}
			if out.SourceLang == "" {
				out.SourceLang = lang
			}
			translatedParts = append(translatedParts, redactor.restore(tPart))
		}
		out.TranslatedBody = strings.TrimSpace(strings.Join(translatedParts, "\n\n"))
	}

	return out, nil
}

type domTextSlot struct {
	node  *nethtml.Node
	lead  string
	core  string
	trail string
}

// translateHTMLDocument 解析 HTML AST，仅提取可见自然语言文本节点脱敏批量翻译并原位还原写回 DOM
func translateHTMLDocument(ctx context.Context, cli *http.Client, targetLang, maskedSubject, rawHTML string, redactor *secretRedactor) (string, string, string, string, error) {
	doc, err := nethtml.Parse(strings.NewReader(rawHTML))
	if err != nil {
		return "", "", "", "", err
	}

	var slots []domTextSlot
	var walk func(*nethtml.Node, bool)
	walk = func(n *nethtml.Node, skip bool) {
		if n.Type == nethtml.ElementNode {
			switch strings.ToLower(n.Data) {
			case "script", "style", "head", "title", "noscript", "code", "pre", "svg", "textarea":
				skip = true
			}
		}
		if !skip && n.Type == nethtml.TextNode {
			lead, core, trail := splitSurroundingSpace(n.Data)
			if shouldTranslateSegment(core) {
				normalizedCore := redactor.mask(reInlineSpaces.ReplaceAllString(core, " "))
				slots = append(slots, domTextSlot{
					node:  n,
					lead:  lead,
					core:  normalizedCore,
					trail: trail,
				})
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c, skip)
		}
	}
	walk(doc, false)

	// 构建待译条目列表（下标 0 固定放邮件主题，若有）
	hasSubj := maskedSubject != ""
	items := make([]string, 0, len(slots)+1)
	if hasSubj {
		items = append(items, reInlineSpaces.ReplaceAllString(maskedSubject, " "))
	}
	// 限制最多翻译前 240 个文本节点防超长广告信卡顿
	maxSlots := len(slots)
	if maxSlots > 240 {
		maxSlots = 240
	}
	for i := 0; i < maxSlots; i++ {
		items = append(items, slots[i].core)
	}

	if len(items) == 0 {
		return "", rawHTML, "", "", nil
	}

	translatedMap := make(map[int]string, len(items))
	detectedLang := ""

	// 按每批总字数 <= 2600、最多 65 个节点打包发送，带 [[#idx#]] 强锚点精准回填
	batchStart := 0
	for batchStart < len(items) {
		var sb strings.Builder
		curChars := 0
		count := 0
		idx := batchStart

		for idx < len(items) && count < 65 {
			line := fmt.Sprintf("[[#%d#]] %s", idx, items[idx])
			lineLen := utf8.RuneCountInString(line)
			if count > 0 && curChars+lineLen+1 > 2600 {
				break
			}
			if count > 0 {
				sb.WriteByte('\n')
				curChars++
			}
			sb.WriteString(line)
			curChars += lineLen
			count++
			idx++
		}

		respText, lang, bErr := translateWithFailover(ctx, cli, targetLang, sb.String())
		if bErr != nil {
			return "", "", "", "", bErr
		}
		if detectedLang == "" && lang != "" {
			detectedLang = lang
		}
		extractAnchoredTranslations(respText, translatedMap)
		batchStart = idx
	}

	translatedSubject := ""
	offset := 0
	if hasSubj {
		offset = 1
		if v, ok := translatedMap[0]; ok && v != "" {
			translatedSubject = v
		}
	}

	var plainLines []string
	for i := 0; i < maxSlots; i++ {
		if v, ok := translatedMap[i+offset]; ok && v != "" {
			restored := redactor.restore(v)
			slots[i].node.Data = slots[i].lead + restored + slots[i].trail
			plainLines = append(plainLines, restored)
		} else {
			restoredCore := redactor.restore(slots[i].core)
			slots[i].node.Data = slots[i].lead + restoredCore + slots[i].trail
			plainLines = append(plainLines, restoredCore)
		}
	}

	var outBuf bytes.Buffer
	if err := nethtml.Render(&outBuf, doc); err != nil {
		return "", "", "", "", err
	}
	renderedHTML := outBuf.String()
	cleanPlain := ExtractReadableText("", renderedHTML)
	if cleanPlain == "" {
		cleanPlain = strings.Join(plainLines, "\n")
	}
	return translatedSubject, renderedHTML, cleanPlain, detectedLang, nil
}

// extractAnchoredTranslations 从带 [[#idx#]] 标记的译文中按编号精确提取每段译文
func extractAnchoredTranslations(text string, dest map[int]string) {
	locs := reNodeMarker.FindAllStringSubmatchIndex(text, -1)
	for i, loc := range locs {
		idxStr := text[loc[2]:loc[3]]
		itemIdx, err := strconv.Atoi(idxStr)
		if err != nil {
			continue
		}
		valStart := loc[1]
		valEnd := len(text)
		if i+1 < len(locs) {
			valEnd = locs[i+1][0]
		}
		val := strings.TrimSpace(text[valStart:valEnd])
		if val != "" {
			dest[itemIdx] = val
		}
	}
}

func splitSurroundingSpace(s string) (lead, core, trail string) {
	trimmedLeft := strings.TrimLeftFunc(s, unicode.IsSpace)
	if trimmedLeft == "" {
		return s, "", ""
	}
	leadLen := len(s) - len(trimmedLeft)
	core = strings.TrimRightFunc(trimmedLeft, unicode.IsSpace)
	trail = trimmedLeft[len(core):]
	if leadLen > 0 {
		lead = " "
	}
	if len(trail) > 0 {
		trail = " "
	}
	return lead, core, trail
}

func shouldTranslateSegment(s string) bool {
	if s == "" {
		return false
	}
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		return false
	}
	if !strings.Contains(s, " ") && strings.Contains(s, "@") && strings.Contains(s, ".") {
		return false
	}
	// 必须包含至少一个字母或文字（跳过纯数字验证码、纯符号、纯日期）
	for _, r := range s {
		if unicode.IsLetter(r) {
			return true
		}
	}
	return false
}

// translateWithFailover 依次尝试：1) Android client=at POST -> 2) Chrome clients5 dict-chrome-ex POST -> 3) gtx POST
func translateWithFailover(ctx context.Context, cli *http.Client, targetLang, text string) (string, string, error) {
	tl := normalizeTargetLang(targetLang)
	if res, lang, err := translateViaAndroidAT(ctx, cli, tl, text); err == nil && res != "" {
		return res, lang, nil
	}
	if res, lang, err := translateViaClients5(ctx, cli, tl, text); err == nil && res != "" {
		return res, lang, nil
	}
	return translateViaGTXPost(ctx, cli, tl, text)
}

const (
	endpointAndroidATBase = "https://translate.google.com/translate_a/single?client=at&dt=t&dj=1&sl=auto&tl="
	uaAndroidAT           = "GoogleTranslate/6.29.0.05.421483610 (Linux; U; Android 13; Pixel 7)"
	endpointClients5Base  = "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl="
	uaClients5            = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/" + "131" + ".0.0.0 Safari/537.36"
	endpointGTXBase       = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&tl="
	uaGTX                 = "Mozilla/5.0"
)

func doTranslateFormPost(ctx context.Context, cli *http.Client, endpoint, userAgent, label, text string) ([]byte, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()

	form := url.Values{}
	form.Set("q", text)

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded;charset=utf-8")
	req.Header.Set("User-Agent", userAgent)

	resp, err := cli.Do(req)
	if err != nil {
		return nil, fmt.Errorf("连接翻译服务 (%s) 失败: %w", label, err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, fmt.Errorf("翻译接口 (%s) 触发频率限制 (HTTP 429)", label)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("翻译接口 (%s) 返回状态异常: HTTP %d", label, resp.StatusCode)
	}
	return body, nil
}

func translateViaAndroidAT(ctx context.Context, cli *http.Client, targetLang, text string) (string, string, error) {
	body, err := doTranslateFormPost(ctx, cli, endpointAndroidATBase+url.QueryEscape(targetLang), uaAndroidAT, "AT", text)
	if err != nil {
		return "", "", err
	}
	return parseDJ1Response(body)
}

func translateViaClients5(ctx context.Context, cli *http.Client, targetLang, text string) (string, string, error) {
	body, err := doTranslateFormPost(ctx, cli, endpointClients5Base+url.QueryEscape(targetLang), uaClients5, "Clients5", text)
	if err != nil {
		return "", "", err
	}
	return parseClients5Response(body)
}

func translateViaGTXPost(ctx context.Context, cli *http.Client, targetLang, text string) (string, string, error) {
	body, err := doTranslateFormPost(ctx, cli, endpointGTXBase+url.QueryEscape(targetLang), uaGTX, "GTX", text)
	if err != nil {
		return "", "", err
	}
	return parseGTXResponse(body)
}

func parseDJ1Response(body []byte) (string, string, error) {
	var parsed dj1Response
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", "", err
	}
	var sb strings.Builder
	for _, s := range parsed.Sentences {
		sb.WriteString(s.Trans)
	}
	res := strings.TrimSpace(sb.String())
	if res == "" {
		return "", parsed.Src, errors.New("AT 译文为空")
	}
	return res, parsed.Src, nil
}

func parseClients5Response(body []byte) (string, string, error) {
	var nested [][]string
	if err := json.Unmarshal(body, &nested); err == nil && len(nested) > 0 && len(nested[0]) > 0 {
		lang := ""
		if len(nested[0]) > 1 {
			lang = nested[0][1]
		}
		var sb strings.Builder
		for _, item := range nested {
			if len(item) > 0 {
				sb.WriteString(item[0])
			}
		}
		return strings.TrimSpace(sb.String()), lang, nil
	}

	var flat []string
	if err := json.Unmarshal(body, &flat); err == nil && len(flat) > 0 {
		return strings.TrimSpace(strings.Join(flat, "")), "", nil
	}
	return "", "", errors.New("解析 Clients5 响应失败")
}

func parseGTXResponse(body []byte) (string, string, error) {
	var root []any
	if err := json.Unmarshal(body, &root); err != nil || len(root) == 0 {
		return "", "", errors.New("解析翻译响应格式失败")
	}

	var sb strings.Builder
	if sentences, ok := root[0].([]any); ok {
		for _, item := range sentences {
			if seg, ok := item.([]any); ok && len(seg) > 0 {
				if str, ok := seg[0].(string); ok {
					sb.WriteString(str)
				}
			}
		}
	}

	detectedLang := ""
	if len(root) > 2 {
		if l, ok := root[2].(string); ok {
			detectedLang = l
		}
	}
	res := strings.TrimSpace(sb.String())
	if res == "" {
		return "", detectedLang, errors.New("翻译结果为空")
	}
	return res, detectedLang, nil
}

func splitIntoChunks(text string, maxRunes int) []string {
	if utf8.RuneCountInString(text) <= maxRunes {
		return []string{text}
	}
	paragraphs := strings.Split(text, "\n")
	var chunks []string
	var cur strings.Builder
	curLen := 0

	for _, p := range paragraphs {
		pLen := utf8.RuneCountInString(p)
		if pLen > maxRunes {
			if curLen > 0 {
				chunks = append(chunks, cur.String())
				cur.Reset()
				curLen = 0
			}
			runes := []rune(p)
			for i := 0; i < len(runes); i += maxRunes {
				end := i + maxRunes
				if end > len(runes) {
					end = len(runes)
				}
				chunks = append(chunks, string(runes[i:end]))
			}
			continue
		}
		if curLen+pLen+1 > maxRunes && curLen > 0 {
			chunks = append(chunks, cur.String())
			cur.Reset()
			curLen = 0
		}
		if curLen > 0 {
			cur.WriteByte('\n')
			curLen++
		}
		cur.WriteString(p)
		curLen += pLen
	}
	if curLen > 0 {
		chunks = append(chunks, cur.String())
	}
	return chunks
}
