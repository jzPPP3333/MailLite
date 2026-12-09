package mail

import (
	"html"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"

	nethtml "golang.org/x/net/html"
)

const (
	// darkCtxBaseCanvasLum 对应暗色画布 #1e1e20 的感知相对亮度（对齐 TeleMail / macOS 石墨灰深色画布）
	darkCtxBaseCanvasLum = 0.119
	// darkCtxLightSurfaceThreshold 用于判定节点是否位于高亮度彩色/浅色背景（如 #c6ff00 荧光黄绿按钮）之上
	darkCtxLightSurfaceThreshold = 0.55
)

var (
	reDarkCtxColorToken          = regexp.MustCompile(`(?i)#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\(\s*[^)]+\)|\b[a-z]{3,20}\b`)
	reDarkCtxAvatarMeta          = regexp.MustCompile(`(?i)\b(?:avatar|user_avatar|portrait|headshot)\b`)
	reDarkCtxLogoMeta            = regexp.MustCompile(`(?i)(?:logo|brand|wordmark|lockup)`)
	reDarkCtxURLIntrinsicDim     = regexp.MustCompile(`(?i)(?:[-_/]w([0-9]{2,4})(?:px)?[-_x]h([0-9]{2,4})(?:px)?|(?:^|[-_/])([0-9]{2,4})x([0-9]{2,4})(?:px)?(?:[-_.]|$))`)
	reDarkCtxStyleW              = regexp.MustCompile(`(?i)(?:^|[;\s])width\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*(px|%|\b)`)
	reDarkCtxStyleH              = regexp.MustCompile(`(?i)(?:^|[;\s])height\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*(px|%|\b)`)
	reDarkCtxLightPaperBgURL     = regexp.MustCompile(`(?i)(?:^|[/#?_-])(?:(?:email|mail|paper|card|box|shadow|border|frame)[_-]?(?:top|mid|middle|bottom|cap|slice)\.(?:png|gif|jpe?g|webp)(?:$|[?#&])|(?:white|light)[_-]?(?:bg|background|tile|pixel|spacer|fill)(?:[_.\-0-9x]|$)|(?:bg|background)[_-]?(?:white|light)(?:[_.\-0-9x]|$))`)
	reDarkCtxLightPaperBottomURL = regexp.MustCompile(`(?i)(?:^|[/#?_-])(?:email|mail|paper|card|box|shadow|border|frame)[_-]?(?:bottom|cap)\.(?:png|gif|jpe?g|webp)(?:$|[?#&])`)
	reDarkCtxNoRepeatWord        = regexp.MustCompile(`(?i)\bno-repeat\b`)
	reDarkCtxCoverContainWord    = regexp.MustCompile(`(?i)\b(?:cover|contain)\b`)
)

var darkCtxVoidElements = map[string]bool{
	"area":   true,
	"base":   true,
	"br":     true,
	"col":    true,
	"embed":  true,
	"hr":     true,
	"img":    true,
	"input":  true,
	"link":   true,
	"meta":   true,
	"param":  true,
	"source": true,
	"track":  true,
	"wbr":    true,
}

var darkCtxExtendedNamedColors = map[string][3]int{
	"white":         {255, 255, 255},
	"whitesmoke":    {245, 245, 245},
	"snow":          {255, 250, 250},
	"ivory":         {255, 255, 240},
	"ghostwhite":    {248, 248, 255},
	"aliceblue":     {240, 248, 255},
	"floralwhite":   {255, 250, 240},
	"linen":         {250, 240, 230},
	"oldlace":       {253, 245, 230},
	"seashell":      {255, 245, 238},
	"mintcream":     {245, 255, 250},
	"azure":         {240, 255, 255},
	"honeydew":      {240, 255, 240},
	"lavenderblush": {255, 240, 245},
	"beige":         {245, 245, 220},
	"antiquewhite":  {250, 235, 215},
	"cornsilk":      {255, 248, 220},
	"gainsboro":     {220, 220, 220},
	"lightgray":     {211, 211, 211},
	"lightgrey":     {211, 211, 211},
	"silver":        {192, 192, 192},
	"black":         {0, 0, 0},
	"dimgray":       {105, 105, 105},
	"dimgrey":       {105, 105, 105},
	"gray":          {128, 128, 128},
	"grey":          {128, 128, 128},
	"darkgray":      {80, 80, 80},
	"darkslategray": {47, 79, 79},
	"darkslategrey": {47, 79, 79},
	"midnightblue":  {25, 25, 112},
	"darkslateblue": {72, 61, 139},
	"indigo":        {75, 0, 130},
	"maroon":        {128, 0, 0},
	"darkred":       {139, 0, 0},
	"darkgreen":     {0, 100, 0},
	"navy":          {0, 0, 128},
	"darkblue":      {0, 0, 139},
	"mediumblue":    {0, 0, 205},
	"blue":          {0, 0, 255},
	"yellow":        {255, 255, 0},
	"gold":          {255, 215, 0},
	"orange":        {255, 165, 0},
	"lime":          {0, 255, 0},
	"greenyellow":   {173, 255, 47},
	"chartreuse":    {127, 255, 0},
	"cyan":          {0, 255, 255},
	"aqua":          {0, 255, 255},
	"lightyellow":   {255, 255, 224},
	"lemonchiffon":  {255, 250, 205},
	"papayawhip":    {255, 239, 213},
	"moccasin":      {255, 228, 181},
	"peachpuff":     {255, 218, 185},
	"palegoldenrod": {238, 232, 170},
	"khaki":         {240, 230, 140},
	"aquamarine":    {127, 255, 212},
	"palegreen":     {152, 251, 152},
	"lightgreen":    {144, 238, 144},
	"lightblue":     {173, 216, 230},
	"lightskyblue":  {135, 206, 250},
	"lightcyan":     {224, 255, 255},
	"pink":          {255, 192, 203},
	"lightpink":     {255, 182, 193},
}

type darkCtxBgFrame struct {
	tag string
	lum float64
}

type darkCtxAttrSpan struct {
	nameLower string
	valStart  int
	valEnd    int
	quote     byte
	rawVal    string
	newVal    string
	changed   bool
}

// adaptHTMLColorsWithBgContext 使用原位流式 HTML Tokenizer 维护父子背景亮度栈：
// 1. 未涉及颜色改动的标签与文本 100% 字节级原样保留（不改变自闭合斜杠或实体编码）；
// 2. 将浅灰白背景重映射为中性石墨暗色（#1e1e20 / #262628），将暗底上的深色文字提亮为 #f2f2f7 / #d1d1d6；
// 3. 在未被压暗的高亮度彩色按钮/卡片（如 #c6ff00 荧光绿）子树内，原样保留深色按钮文字（如 #0b0d0a），
//    并为无显式 color 的亮色容器自动补齐深色文字兜底，根治“亮色按钮文字被误翻白消失”问题。
func adaptHTMLColorsWithBgContext(rawHTML string) string {
	if strings.TrimSpace(rawHTML) == "" {
		return rawHTML
	}

	z := nethtml.NewTokenizer(strings.NewReader(rawHTML))
	var out strings.Builder
	out.Grow(len(rawHTML) + 128)

	stack := make([]darkCtxBgFrame, 1, 32)
	stack[0] = darkCtxBgFrame{tag: "", lum: darkCtxBaseCanvasLum}
	inStyleTag := false

	for {
		tt := z.Next()
		if tt == nethtml.ErrorToken {
			if z.Err() == io.EOF {
				break
			}
			return adaptHTMLColorsRegexFallback(rawHTML)
		}

		rawBytes := z.Raw()
		rawStr := string(rawBytes)

		switch tt {
		case nethtml.StartTagToken, nethtml.SelfClosingTagToken:
			tagNameBytes, _ := z.TagName()
			tagLower := strings.ToLower(string(tagNameBytes))
			if tagLower == "style" {
				out.WriteString(rawStr)
				if tt == nethtml.StartTagToken {
					inStyleTag = true
				}
				continue
			}
			inheritedLum := stack[len(stack)-1].lum
			rewritten, nextLum := darkCtxRewriteStartTag(rawStr, tagLower, inheritedLum)
			out.WriteString(rewritten)
			if tt == nethtml.StartTagToken && !darkCtxVoidElements[tagLower] {
				stack = append(stack, darkCtxBgFrame{tag: tagLower, lum: nextLum})
			}

		case nethtml.EndTagToken:
			tagNameBytes, _ := z.TagName()
			tagLower := strings.ToLower(string(tagNameBytes))
			if tagLower == "style" {
				inStyleTag = false
				out.WriteString(rawStr)
				continue
			}
			for idx := len(stack) - 1; idx >= 1; idx-- {
				if stack[idx].tag == tagLower {
					stack = stack[:idx]
					break
				}
			}
			out.WriteString(rawStr)

		case nethtml.TextToken:
			if inStyleTag && strings.TrimSpace(rawStr) != "" {
				out.WriteString(darkCtxTransformStyleSheet(rawStr))
			} else {
				out.WriteString(rawStr)
			}

		default:
			out.WriteString(rawStr)
		}
	}

	return out.String()
}

func darkCtxParseStartTagAttrs(rawTag string) ([]darkCtxAttrSpan, int) {
	n := len(rawTag)
	if n < 3 || rawTag[0] != '<' {
		return nil, -1
	}
	// 跳过 `<tagName`
	i := 1
	for i < n && !isASCIIWhitespace(rawTag[i]) && rawTag[i] != '>' && rawTag[i] != '/' {
		i++
	}

	var spans []darkCtxAttrSpan
	closePos := -1

	for i < n {
		for i < n && isASCIIWhitespace(rawTag[i]) {
			i++
		}
		if i >= n {
			break
		}
		if rawTag[i] == '>' {
			closePos = i
			break
		}
		if rawTag[i] == '/' && i+1 < n && rawTag[i+1] == '>' {
			closePos = i
			break
		}

		nameStart := i
		for i < n && !isASCIIWhitespace(rawTag[i]) && rawTag[i] != '=' && rawTag[i] != '>' && !(rawTag[i] == '/' && i+1 < n && rawTag[i+1] == '>') {
			i++
		}
		if i == nameStart {
			i++
			continue
		}
		nameLower := strings.ToLower(rawTag[nameStart:i])

		wsAfterName := i
		for wsAfterName < n && isASCIIWhitespace(rawTag[wsAfterName]) {
			wsAfterName++
		}
		if wsAfterName >= n || rawTag[wsAfterName] != '=' {
			i = wsAfterName
			continue
		}

		i = wsAfterName + 1
		for i < n && isASCIIWhitespace(rawTag[i]) {
			i++
		}
		if i >= n {
			break
		}

		var quote byte
		var valStart, valEnd int
		if rawTag[i] == '"' || rawTag[i] == '\'' {
			quote = rawTag[i]
			i++
			valStart = i
			for i < n && rawTag[i] != quote {
				i++
			}
			valEnd = i
			if i < n && rawTag[i] == quote {
				i++
			}
		} else {
			valStart = i
			for i < n && !isASCIIWhitespace(rawTag[i]) && rawTag[i] != '>' && !(rawTag[i] == '/' && i+1 < n && rawTag[i+1] == '>') {
				i++
			}
			valEnd = i
		}

		spans = append(spans, darkCtxAttrSpan{
			nameLower: nameLower,
			valStart:  valStart,
			valEnd:    valEnd,
			quote:     quote,
			rawVal:    rawTag[valStart:valEnd],
		})
	}

	return spans, closePos
}

func darkCtxParsePixelDim(raw string) (float64, bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || s == "auto" || strings.Contains(s, "%") {
		return 0, false
	}
	s = strings.TrimSuffix(s, "px")
	v, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil || v <= 0 {
		return 0, false
	}
	return v, true
}

func darkCtxRewriteImgTag(rawTag string, spans []darkCtxAttrSpan, closePos int, inheritedBgLum float64) string {
	if inheritedBgLum >= 0.35 {
		return rawTag
	}
	var srcVal, altVal, clsVal, styleVal, widthAttr, heightAttr, bgAttr string
	classIdx := -1
	for idx := range spans {
		switch spans[idx].nameLower {
		case "src":
			srcVal = strings.TrimSpace(spans[idx].rawVal)
		case "alt":
			altVal = spans[idx].rawVal
		case "class":
			clsVal = spans[idx].rawVal
			classIdx = idx
		case "style":
			styleVal = spans[idx].rawVal
		case "width":
			widthAttr = spans[idx].rawVal
		case "height":
			heightAttr = spans[idx].rawVal
		case "bgcolor":
			bgAttr = strings.TrimSpace(spans[idx].rawVal)
		}
	}

	if srcVal == "" || srcVal == blankPixelDataURI {
		return rawTag
	}
	cleanPath := strings.ToLower(srcVal)
	if qIdx := strings.IndexAny(cleanPath, "?#"); qIdx >= 0 {
		cleanPath = cleanPath[:qIdx]
	}
	if strings.HasSuffix(cleanPath, ".jpg") || strings.HasSuffix(cleanPath, ".jpeg") || strings.HasSuffix(cleanPath, ".bmp") {
		return rawTag
	}

	// 若 <img> 已自备浅色衬底（如 ChatGPT 官方邮件 Logo background-color:#ffffff），完整保留原浅底，不叠加滤镜
	if bgAttr != "" {
		if r, g, b, a, ok := darkCtxParseColor(bgAttr, true); ok && a >= 0.2 && darkCtxLuminance(r, g, b) >= 0.45 {
			return rawTag
		}
	}
	if styleVal != "" {
		lowerStyle := strings.ToLower(styleVal)
		if strings.Contains(lowerStyle, "border-radius") && (strings.Contains(lowerStyle, "50%") || strings.Contains(lowerStyle, "999")) {
			return rawTag
		}
		for _, seg := range darkCtxSplitDecls(styleVal) {
			colon := strings.IndexByte(seg, ':')
			if colon <= 0 {
				continue
			}
			prop := strings.ToLower(strings.TrimSpace(seg[:colon]))
			val := strings.TrimSpace(seg[colon+1:])
			if prop == "background" || prop == "background-color" {
				if r, g, b, a, ok := darkCtxParseColor(val, false); ok && a >= 0.2 && darkCtxLuminance(r, g, b) >= 0.45 {
					return rawTag
				}
			}
		}
	}

	metaText := cleanPath + " " + altVal + " " + clsVal
	if reDarkCtxAvatarMeta.MatchString(metaText) {
		return rawTag
	}

	var w, h float64
	hasPercentW := strings.Contains(widthAttr, "%")
	if styleVal != "" {
		if m := reDarkCtxStyleW.FindStringSubmatch(styleVal); len(m) == 3 {
			if m[2] == "%" {
				hasPercentW = true
			} else if v, err := strconv.ParseFloat(m[1], 64); err == nil && v > 0 {
				w = v
			}
		}
		if m := reDarkCtxStyleH.FindStringSubmatch(styleVal); len(m) == 3 && m[2] != "%" {
			if v, err := strconv.ParseFloat(m[1], 64); err == nil && v > 0 {
				h = v
			}
		}
	}
	if hasPercentW {
		return rawTag
	}
	if w == 0 {
		if v, ok := darkCtxParsePixelDim(widthAttr); ok {
			w = v
		}
	}
	if h == 0 {
		if v, ok := darkCtxParsePixelDim(heightAttr); ok {
			h = v
		}
	}
	// 对仅声明了 width 而省略 height 的 2x 响应式品牌标志（如 w688px-h140px），从文件名尺寸标记推导渲染高度
	if w > 0 && h == 0 {
		if m := reDarkCtxURLIntrinsicDim.FindStringSubmatch(cleanPath); len(m) == 5 {
			wRaw, hRaw := m[1], m[2]
			if wRaw == "" {
				wRaw, hRaw = m[3], m[4]
			}
			iw, e1 := strconv.ParseFloat(wRaw, 64)
			ih, e2 := strconv.ParseFloat(hRaw, 64)
			if e1 == nil && e2 == nil && iw > 0 && ih > 0 {
				h = (w * ih) / iw
			}
		}
	}

	hasLogoHint := reDarkCtxLogoMeta.MatchString(metaText)
	shouldLift := false
	if h >= 12 && h <= 56 {
		if w >= 24 && w <= 340 && (w/h >= 1.55 || (hasLogoHint && w/h >= 0.85)) {
			shouldLift = true
		} else if w == 0 && hasLogoHint {
			shouldLift = true
		}
	} else if h == 0 && w >= 40 && w <= 240 && hasLogoHint {
		shouldLift = true
	}

	if !shouldLift || strings.Contains(clsVal, "mh-dark-logo") {
		return rawTag
	}

	if classIdx >= 0 {
		nextCls := strings.TrimSpace(clsVal + " mh-dark-logo")
		if spans[classIdx].quote == 0 {
			nextCls = `"` + nextCls + `"`
		}
		return rawTag[:spans[classIdx].valStart] + nextCls + rawTag[spans[classIdx].valEnd:]
	}
	return rawTag[:closePos] + ` class="mh-dark-logo"` + rawTag[closePos:]
}

func darkCtxCleanCSSURLInner(raw string) string {
	u := strings.TrimSpace(html.UnescapeString(raw))
	if len(u) >= 5 && strings.EqualFold(u[:4], "url(") && strings.HasSuffix(u, ")") {
		u = strings.TrimSpace(u[4 : len(u)-1])
	}
	u = strings.Trim(u, " \t\r\n\"'")
	return strings.TrimSpace(u)
}

func darkCtxIsLightPaperBgURL(raw string) bool {
	u := darkCtxCleanCSSURLInner(raw)
	if u == "" || strings.HasPrefix(strings.ToLower(u), "data:") {
		return false
	}
	return reDarkCtxLightPaperBgURL.MatchString(u)
}

func darkCtxIsLightPaperBottomURL(raw string) bool {
	u := darkCtxCleanCSSURLInner(raw)
	if u == "" || strings.HasPrefix(strings.ToLower(u), "data:") {
		return false
	}
	return reDarkCtxLightPaperBottomURL.MatchString(u)
}

func darkCtxExtractCSSURLs(val string) []string {
	var urls []string
	lower := strings.ToLower(val)
	cursor := 0
	n := len(val)
	for cursor < n {
		idx := strings.Index(lower[cursor:], "url(")
		if idx < 0 {
			break
		}
		absIdx := cursor + idx
		if absIdx > 0 {
			prev := lower[absIdx-1]
			if (prev >= 'a' && prev <= 'z') || (prev >= '0' && prev <= '9') || prev == '-' || prev == '_' {
				cursor = absIdx + 4
				continue
			}
		}
		openEnd := absIdx + 4
		depth := 1
		i := openEnd
		var quote byte
		for i < n && depth > 0 {
			ch := val[i]
			if quote != 0 {
				if ch == '\\' && i+1 < n {
					i += 2
					continue
				}
				if ch == quote {
					quote = 0
				}
			} else if ch == '"' || ch == '\'' {
				quote = ch
			} else if ch == '(' {
				depth++
			} else if ch == ')' {
				depth--
			}
			i++
		}
		innerEnd := n
		if depth == 0 {
			innerEnd = i - 1
		}
		urls = append(urls, val[openEnd:innerEnd])
		cursor = i
	}
	return urls
}

func darkCtxRemapBgTokensOutsideURLs(val string, inheritedLum float64) (rebuilt string, changed bool, lastMapped string, latestLum float64, hasColor bool) {
	latestLum = inheritedLum
	lower := strings.ToLower(val)
	var b strings.Builder
	b.Grow(len(val))
	cursor := 0
	n := len(val)

	remapSegment := func(seg string) string {
		return reDarkCtxColorToken.ReplaceAllStringFunc(seg, func(tok string) string {
			if mapped, newLum, ok := darkCtxRemapBgToken(tok, false); ok {
				changed = true
				hasColor = true
				lastMapped = mapped
				latestLum = newLum
				return mapped
			}
			if r, g, bl, a, pOk := darkCtxParseColor(tok, false); pOk && a >= 0.05 {
				hasColor = true
				lum := darkCtxLuminance(r, g, bl)
				latestLum = lum*a + inheritedLum*(1.0-a)
			}
			return tok
		})
	}

	for cursor < n {
		idx := strings.Index(lower[cursor:], "url(")
		if idx < 0 {
			b.WriteString(remapSegment(val[cursor:]))
			break
		}
		absIdx := cursor + idx
		if absIdx > 0 {
			prev := lower[absIdx-1]
			if (prev >= 'a' && prev <= 'z') || (prev >= '0' && prev <= '9') || prev == '-' || prev == '_' {
				b.WriteString(remapSegment(val[cursor : absIdx+4]))
				cursor = absIdx + 4
				continue
			}
		}
		if absIdx > cursor {
			b.WriteString(remapSegment(val[cursor:absIdx]))
		}
		depth := 1
		i := absIdx + 4
		var quote byte
		for i < n && depth > 0 {
			ch := val[i]
			if quote != 0 {
				if ch == '\\' && i+1 < n {
					i += 2
					continue
				}
				if ch == quote {
					quote = 0
				}
			} else if ch == '"' || ch == '\'' {
				quote = ch
			} else if ch == '(' {
				depth++
			} else if ch == ')' {
				depth--
			}
			i++
		}
		b.WriteString(val[absIdx:i])
		cursor = i
	}
	return b.String(), changed, lastMapped, latestLum, hasColor
}

func darkCtxRewriteStartTag(rawTag, tagLower string, inheritedBgLum float64) (string, float64) {
	lowerTag := strings.ToLower(rawTag)
	if tagLower != "img" &&
		!strings.Contains(lowerTag, "style") &&
		!strings.Contains(lowerTag, "bgcolor") &&
		!strings.Contains(lowerTag, "background") &&
		!strings.Contains(lowerTag, "color") &&
		!strings.Contains(lowerTag, "text") {
		return rawTag, inheritedBgLum
	}

	spans, closePos := darkCtxParseStartTagAttrs(rawTag)
	if closePos < 0 || len(spans) == 0 {
		return rawTag, inheritedBgLum
	}

	if tagLower == "img" {
		return darkCtxRewriteImgTag(rawTag, spans, closePos, inheritedBgLum), inheritedBgLum
	}

	currentBgLum := inheritedBgLum
	styleIdx := -1
	bgImgAttrIdx := -1
	hasRemappedLightBgAttr := false
	var legacyColorIdxs []int

	for idx := range spans {
		switch spans[idx].nameLower {
		case "bgcolor":
			trimmed := strings.TrimSpace(spans[idx].rawVal)
			if mapped, newLum, ok := darkCtxRemapBgToken(trimmed, true); ok {
				spans[idx].newVal = mapped
				spans[idx].changed = true
				currentBgLum = newLum
				hasRemappedLightBgAttr = true
			} else if r, g, b, a, pOk := darkCtxParseColor(trimmed, true); pOk && a >= 0.05 {
				lum := darkCtxLuminance(r, g, b)
				currentBgLum = lum*a + currentBgLum*(1.0-a)
			}
		case "background":
			if tagLower == "table" || tagLower == "tr" || tagLower == "td" || tagLower == "th" || tagLower == "body" || tagLower == "div" {
				bgImgAttrIdx = idx
			}
		case "style":
			styleIdx = idx
		case "color":
			if tagLower == "font" || tagLower == "hr" || tagLower == "basefont" {
				legacyColorIdxs = append(legacyColorIdxs, idx)
			}
		case "text":
			if tagLower == "body" {
				legacyColorIdxs = append(legacyColorIdxs, idx)
			}
		}
	}

	injectStyleAttr := false
	hasExplicitColor := false
	isHidden := false
	hasRemappedLightStyleBg := false
	hasNoRepeatOrCover := false

	if styleIdx >= 0 {
		var adaptedStyle string
		var styleChanged bool
		adaptedStyle, currentBgLum, hasExplicitColor, isHidden, hasRemappedLightStyleBg, hasNoRepeatOrCover, styleChanged = darkCtxAdaptInlineDecls(
			spans[styleIdx].rawVal,
			currentBgLum,
			hasRemappedLightBgAttr,
		)
		if !isHidden &&
			inheritedBgLum < darkCtxLightSurfaceThreshold &&
			currentBgLum >= 0.62 &&
			!hasExplicitColor &&
			len(legacyColorIdxs) == 0 {
			trimmed := strings.TrimRight(strings.TrimSpace(adaptedStyle), ";")
			if trimmed != "" {
				adaptedStyle = trimmed + "; color: #0f172a"
			} else {
				adaptedStyle = "color: #0f172a"
			}
			styleChanged = true
		}
		if styleChanged {
			// 若原本无引号但新值含空格，自动包裹双引号确保有效 HTML
			if spans[styleIdx].quote == 0 && strings.ContainsAny(adaptedStyle, " \t;") {
				spans[styleIdx].newVal = `"` + adaptedStyle + `"`
			} else {
				spans[styleIdx].newVal = adaptedStyle
			}
			spans[styleIdx].changed = true
		}
	} else if !darkCtxVoidElements[tagLower] &&
		inheritedBgLum < darkCtxLightSurfaceThreshold &&
		currentBgLum >= 0.62 &&
		len(legacyColorIdxs) == 0 {
		injectStyleAttr = true
	}

	if bgImgAttrIdx >= 0 {
		rawBgImg := strings.TrimSpace(spans[bgImgAttrIdx].rawVal)
		if rawBgImg != "" &&
			(darkCtxIsLightPaperBgURL(rawBgImg) ||
				((hasRemappedLightBgAttr || hasRemappedLightStyleBg) && !hasNoRepeatOrCover)) {
			if spans[bgImgAttrIdx].quote == 0 {
				spans[bgImgAttrIdx].newVal = `""`
			} else {
				spans[bgImgAttrIdx].newVal = ""
			}
			spans[bgImgAttrIdx].changed = true
		}
	}

	onLightSurface := currentBgLum >= darkCtxLightSurfaceThreshold
	if !onLightSurface {
		for _, idx := range legacyColorIdxs {
			trimmed := strings.TrimSpace(spans[idx].rawVal)
			if mapped, ok := darkCtxRemapFgToken(trimmed, true); ok {
				spans[idx].newVal = mapped
				spans[idx].changed = true
			}
		}
	}

	anyChanged := injectStyleAttr
	if !anyChanged {
		for idx := range spans {
			if spans[idx].changed {
				anyChanged = true
				break
			}
		}
	}
	if !anyChanged {
		return rawTag, currentBgLum
	}

	var b strings.Builder
	b.Grow(len(rawTag) + 32)
	cursor := 0
	for idx := range spans {
		if !spans[idx].changed {
			continue
		}
		b.WriteString(rawTag[cursor:spans[idx].valStart])
		b.WriteString(spans[idx].newVal)
		cursor = spans[idx].valEnd
	}
	if injectStyleAttr {
		b.WriteString(rawTag[cursor:closePos])
		b.WriteString(` style="color: #0f172a"`)
		b.WriteString(rawTag[closePos:])
	} else {
		b.WriteString(rawTag[cursor:])
	}
	return b.String(), currentBgLum
}

func darkCtxTransformStyleSheet(css string) string {
	var out strings.Builder
	out.Grow(len(css))
	cursor := 0
	n := len(css)

	for cursor < n {
		i := cursor
		var quote byte
		parenDepth := 0
		for i < n {
			ch := css[i]
			if quote != 0 {
				if ch == '\\' && i+1 < n {
					i += 2
					continue
				}
				if ch == quote {
					quote = 0
				}
				i++
				continue
			}
			if ch == '/' && i+1 < n && css[i+1] == '*' {
				i += 2
				for i+1 < n && !(css[i] == '*' && css[i+1] == '/') {
					i++
				}
				if i+1 < n {
					i += 2
				} else {
					i = n
				}
				continue
			}
			if ch == '"' || ch == '\'' {
				quote = ch
				i++
				continue
			}
			if ch == '(' {
				parenDepth++
				i++
				continue
			}
			if ch == ')' {
				if parenDepth > 0 {
					parenDepth--
				}
				i++
				continue
			}
			if parenDepth == 0 && (ch == '{' || ch == ';') {
				break
			}
			i++
		}

		if i >= n {
			out.WriteString(css[cursor:])
			break
		}
		if css[i] == ';' {
			out.WriteString(css[cursor : i+1])
			cursor = i + 1
			continue
		}

		prelude := css[cursor:i]
		bodyStart := i + 1
		depth := 1
		j := bodyStart
		var bodyQuote byte
		for j < n && depth > 0 {
			ch := css[j]
			if bodyQuote != 0 {
				if ch == '\\' && j+1 < n {
					j += 2
					continue
				}
				if ch == bodyQuote {
					bodyQuote = 0
				}
				j++
				continue
			}
			if ch == '/' && j+1 < n && css[j+1] == '*' {
				j += 2
				for j+1 < n && !(css[j] == '*' && css[j+1] == '/') {
					j++
				}
				if j+1 < n {
					j += 2
				} else {
					j = n
				}
				continue
			}
			if ch == '"' || ch == '\'' {
				bodyQuote = ch
			} else if ch == '{' {
				depth++
			} else if ch == '}' {
				depth--
			}
			j++
		}

		innerEnd := n
		if depth == 0 {
			innerEnd = j - 1
		}
		innerBody := css[bodyStart:innerEnd]
		cursor = j

		trimmedPrelude := strings.TrimSpace(prelude)
		lowerPrelude := strings.ToLower(trimmedPrelude)
		out.WriteString(prelude)
		out.WriteByte('{')

		switch {
		case hasAtRulePrefix(lowerPrelude, "@media") ||
			hasAtRulePrefix(lowerPrelude, "@supports") ||
			hasAtRulePrefix(lowerPrelude, "@layer") ||
			hasAtRulePrefix(lowerPrelude, "@container") ||
			hasAtRulePrefix(lowerPrelude, "@document"):
			out.WriteString(darkCtxTransformStyleSheet(innerBody))
		case strings.HasPrefix(lowerPrelude, "@"):
			out.WriteString(innerBody)
		default:
			adaptedDecls, _, _, _, _, _, _ := darkCtxAdaptInlineDecls(innerBody, darkCtxBaseCanvasLum, false)
			out.WriteString(adaptedDecls)
		}

		if depth == 0 {
			out.WriteByte('}')
		}
	}

	return out.String()
}

type parsedCSSDecl struct {
	raw       string
	hasSep    bool
	leadingWS string
	prop      string
	propLower string
	val       string
	impSuffix string
	changed   bool
}

func darkCtxSplitDecls(styleText string) []string {
	var parts []string
	start := 0
	var quote byte
	parenDepth := 0
	n := len(styleText)

	for i := 0; i < n; i++ {
		ch := styleText[i]
		if quote != 0 {
			if ch == '\\' && i+1 < n {
				i++
				continue
			}
			if ch == quote {
				quote = 0
			}
			continue
		}
		if ch == '/' && i+1 < n && styleText[i+1] == '*' {
			i += 2
			for i+1 < n && !(styleText[i] == '*' && styleText[i+1] == '/') {
				i++
			}
			if i+1 < n {
				i++
			}
			continue
		}
		if ch == '"' || ch == '\'' {
			quote = ch
		} else if ch == '(' {
			parenDepth++
		} else if ch == ')' {
			if parenDepth > 0 {
				parenDepth--
			}
		} else if parenDepth == 0 && ch == ';' {
			parts = append(parts, styleText[start:i])
			start = i + 1
		}
	}
	parts = append(parts, styleText[start:])
	return parts
}

func darkCtxAdaptInlineDecls(styleText string, inheritedBgLum float64, hasLightBgContext bool) (string, float64, bool, bool, bool, bool, bool) {
	rawSegments := darkCtxSplitDecls(styleText)
	decls := make([]parsedCSSDecl, len(rawSegments))

	for i, seg := range rawSegments {
		colon := strings.IndexByte(seg, ':')
		if colon <= 0 {
			decls[i] = parsedCSSDecl{raw: seg}
			continue
		}
		left := seg[:colon]
		prop := strings.TrimSpace(left)
		if prop == "" {
			decls[i] = parsedCSSDecl{raw: seg}
			continue
		}
		leadingLen := len(left) - len(strings.TrimLeft(left, " \t\r\n"))
		leadingWS := left[:leadingLen]

		val := strings.TrimSpace(seg[colon+1:])
		imp := ""
		if len(val) >= len("!important") && strings.EqualFold(val[len(val)-len("!important"):], "!important") {
			imp = " !important"
			val = strings.TrimSpace(val[:len(val)-len("!important")])
		}

		decls[i] = parsedCSSDecl{
			raw:       seg,
			hasSep:    true,
			leadingWS: leadingWS,
			prop:      prop,
			propLower: strings.ToLower(prop),
			val:       val,
			impSuffix: imp,
		}
	}

	currentBgLum := inheritedBgLum
	isHidden := false
	anyChanged := false
	hasRemappedLightBg := hasLightBgContext
	hasNoRepeatOrCover := false
	strippedBottomCap := false

	// 预扫描同一声明块：识别是否带有浅白底色与 no-repeat / cover / contain 非平铺修饰
	for i := range decls {
		d := &decls[i]
		if !d.hasSep || d.val == "" {
			continue
		}
		lowerVal := strings.ToLower(d.val)
		switch d.propLower {
		case "background-repeat":
			if strings.Contains(lowerVal, "no-repeat") {
				hasNoRepeatOrCover = true
			}
		case "background-size":
			if reDarkCtxCoverContainWord.MatchString(lowerVal) {
				hasNoRepeatOrCover = true
			}
		case "background", "background-color":
			if reDarkCtxNoRepeatWord.MatchString(lowerVal) {
				hasNoRepeatOrCover = true
			}
			if !strings.Contains(lowerVal, "url(") {
				if _, _, ok := darkCtxRemapBgToken(d.val, false); ok {
					hasRemappedLightBg = true
				} else if d.propLower == "background" {
					if _, chg, _, _, _ := darkCtxRemapBgTokensOutsideURLs(d.val, currentBgLum); chg {
						hasRemappedLightBg = true
					}
				}
			} else if d.propLower == "background" {
				if _, chg, _, _, _ := darkCtxRemapBgTokensOutsideURLs(d.val, currentBgLum); chg {
					hasRemappedLightBg = true
				}
			}
		}
	}

	// Pass 1: 解析隐藏态，并优先处理所有背景属性以确立当前节点最终背景亮度
	for i := range decls {
		d := &decls[i]
		if !d.hasSep || d.val == "" {
			continue
		}
		lowerVal := strings.ToLower(d.val)
		switch d.propLower {
		case "display":
			if lowerVal == "none" {
				isHidden = true
			}
		case "visibility":
			if lowerVal == "hidden" {
				isHidden = true
			}
		case "opacity":
			if op, err := strconv.ParseFloat(lowerVal, 64); err == nil && op <= 0.05 {
				isHidden = true
			}
		case "background", "background-color", "background-image":
			if strings.Contains(lowerVal, "url(") {
				if d.propLower == "background" || d.propLower == "background-image" {
					urls := darkCtxExtractCSSURLs(d.val)
					hasPaperURL := false
					for _, u := range urls {
						if darkCtxIsLightPaperBgURL(u) {
							hasPaperURL = true
						}
						if darkCtxIsLightPaperBottomURL(u) {
							strippedBottomCap = true
						}
					}
					localNoRepeat := hasNoRepeatOrCover || reDarkCtxNoRepeatWord.MatchString(lowerVal)
					shouldStripTileOnLightBg := len(urls) > 0 && hasRemappedLightBg && !localNoRepeat

					if hasPaperURL || shouldStripTileOnLightBg {
						if d.propLower == "background-image" {
							d.val = "none"
						} else {
							_, _, lastMapped, latestLum, hasColor := darkCtxRemapBgTokensOutsideURLs(d.val, currentBgLum)
							if lastMapped != "" {
								d.val = lastMapped
								currentBgLum = latestLum
							} else {
								d.val = "none"
								if hasColor {
									currentBgLum = latestLum
								}
							}
						}
						d.changed = true
						anyChanged = true
						continue
					}

					if d.propLower == "background" {
						rebuilt, chg, _, latestLum, hasColor := darkCtxRemapBgTokensOutsideURLs(d.val, currentBgLum)
						if chg {
							d.val = rebuilt
							d.changed = true
							anyChanged = true
						}
						if hasColor {
							currentBgLum = latestLum
						}
					}
				}
				continue
			}
			if strings.Contains(lowerVal, "gradient(") {
				if d.propLower == "background" || d.propLower == "background-image" {
					if mappedGrad, gradLum, remapped, hasLum := darkCtxInspectGradient(d.val); remapped {
						d.val = mappedGrad
						d.changed = true
						anyChanged = true
						currentBgLum = gradLum
					} else if hasLum {
						currentBgLum = gradLum
					}
				}
				continue
			}
			if d.propLower == "background-image" {
				continue
			}
			if mappedBg, newLum, ok := darkCtxRemapBgToken(d.val, false); ok {
				d.val = mappedBg
				d.changed = true
				anyChanged = true
				currentBgLum = newLum
				continue
			}
			if r, g, b, a, pOk := darkCtxParseColor(d.val, false); pOk && a >= 0.05 {
				lum := darkCtxLuminance(r, g, b)
				currentBgLum = lum*a + currentBgLum*(1.0-a)
				continue
			}
			if d.propLower == "background" {
				changed := false
				latestLum := currentBgLum
				hasTokenColor := false
				rebuilt := reDarkCtxColorToken.ReplaceAllStringFunc(d.val, func(tok string) string {
					if mapped, newLum, ok := darkCtxRemapBgToken(tok, false); ok {
						changed = true
						hasTokenColor = true
						latestLum = newLum
						return mapped
					}
					if r, g, b, a, pOk := darkCtxParseColor(tok, false); pOk && a >= 0.05 {
						hasTokenColor = true
						lum := darkCtxLuminance(r, g, b)
						latestLum = lum*a + currentBgLum*(1.0-a)
					}
					return tok
				})
				if changed {
					d.val = rebuilt
					d.changed = true
					anyChanged = true
				}
				if hasTokenColor {
					currentBgLum = latestLum
				}
			}
		}
	}

	// Pass 2: 基于最终背景亮度决定前景文字与边框重映射
	onLightSurface := currentBgLum >= darkCtxLightSurfaceThreshold
	hasExplicitColor := false

	for i := range decls {
		d := &decls[i]
		if !d.hasSep || d.val == "" {
			continue
		}
		if d.propLower == "color" {
			if _, _, _, _, pOk := darkCtxParseColor(d.val, false); pOk ||
				strings.EqualFold(d.val, "inherit") ||
				strings.EqualFold(d.val, "currentcolor") {
				hasExplicitColor = true
			}
			if !onLightSurface {
				if mappedFg, ok := darkCtxRemapFgToken(d.val, false); ok {
					d.val = mappedFg
					d.changed = true
					anyChanged = true
				}
			}
			continue
		}

		if !onLightSurface && strings.HasPrefix(d.propLower, "border") && !strings.Contains(strings.ToLower(d.val), "url(") {
			if mappedBorder, ok := darkCtxRemapBorderToken(d.val); ok {
				d.val = mappedBorder
				d.changed = true
				anyChanged = true
				continue
			}
			changed := false
			rebuilt := reDarkCtxColorToken.ReplaceAllStringFunc(d.val, func(tok string) string {
				if m, ok := darkCtxRemapBorderToken(tok); ok {
					changed = true
					return m
				}
				return tok
			})
			if changed {
				d.val = rebuilt
				d.changed = true
				anyChanged = true
			}
		}
	}

	// 若剥离了底部信纸封边切图（如 email_bottom.png），同步折叠该空封边装饰块的 ≤80px 死高度，消除底部多余空白
	if strippedBottomCap {
		for i := range decls {
			d := &decls[i]
			if !d.hasSep || d.propLower != "height" {
				continue
			}
			if hPx, ok := darkCtxParsePixelDim(d.val); ok && hPx <= 80 {
				d.val = "0px"
				d.changed = true
				anyChanged = true
			}
		}
	}

	if !anyChanged {
		return styleText, currentBgLum, hasExplicitColor, isHidden, hasRemappedLightBg, hasNoRepeatOrCover, false
	}

	var out strings.Builder
	out.Grow(len(styleText) + 16)
	for i, d := range decls {
		if i > 0 {
			out.WriteByte(';')
		}
		if !d.changed {
			out.WriteString(d.raw)
			continue
		}
		out.WriteString(d.leadingWS)
		out.WriteString(d.prop)
		out.WriteString(": ")
		out.WriteString(d.val)
		out.WriteString(d.impSuffix)
	}

	return out.String(), currentBgLum, hasExplicitColor, isHidden, hasRemappedLightBg, hasNoRepeatOrCover, true
}

func darkCtxInspectGradient(val string) (mapped string, lum float64, remapped bool, hasLum bool) {
	colorCount := 0
	allLightNeutral := true
	lumSum := 0.0

	replaced := reDarkCtxColorToken.ReplaceAllStringFunc(val, func(tok string) string {
		r, g, b, a, ok := darkCtxParseColor(tok, false)
		if !ok || a < 0.15 {
			return tok
		}
		colorCount++
		lumSum += darkCtxLuminance(r, g, b)
		if m, _, mOk := darkCtxRemapBgToken(tok, false); mOk {
			return m
		}
		allLightNeutral = false
		return tok
	})

	if colorCount == 0 {
		return val, 0, false, false
	}
	if allLightNeutral {
		return replaced, 0.130, true, true
	}
	return val, lumSum / float64(colorCount), false, true
}

func darkCtxExtractCompositeBgLum(val string, inheritedLum float64) (float64, bool) {
	stripped := reRemoteCSSURL.ReplaceAllString(val, " ")
	tokens := reDarkCtxColorToken.FindAllString(stripped, -1)
	for _, tok := range tokens {
		if r, g, b, a, ok := darkCtxParseColor(tok, false); ok && a >= 0.05 {
			lum := darkCtxLuminance(r, g, b)
			return lum*a + inheritedLum*(1.0-a), true
		}
	}
	return inheritedLum, false
}

func darkCtxLuminance(r, g, b int) float64 {
	return (0.299*float64(r) + 0.587*float64(g) + 0.114*float64(b)) / 255.0
}

func darkCtxSaturation(r, g, b int) float64 {
	maxC := maxInt(r, maxInt(g, b))
	minC := minInt(r, minInt(g, b))
	if maxC <= 0 {
		return 0
	}
	return float64(maxC-minC) / float64(maxC)
}

func darkCtxRemapBgToken(raw string, allowBareHex bool) (string, float64, bool) {
	r, g, b, a, ok := darkCtxParseColor(raw, allowBareHex)
	if !ok || a < 0.15 {
		return "", 0, false
	}
	sat := darkCtxSaturation(r, g, b)
	lum := darkCtxLuminance(r, g, b)
	if lum >= 0.78 && sat <= 0.25 {
		if lum >= 0.93 {
			return "#1e1e20", darkCtxBaseCanvasLum, true
		}
		return "#262628", 0.150, true
	}
	return "", 0, false
}

func darkCtxRemapFgToken(raw string, allowBareHex bool) (string, bool) {
	r, g, b, a, ok := darkCtxParseColor(raw, allowBareHex)
	if !ok || a < 0.15 {
		return "", false
	}
	chroma := maxInt(r, maxInt(g, b)) - minInt(r, minInt(g, b))
	sat := darkCtxSaturation(r, g, b)
	lum := darkCtxLuminance(r, g, b)
	if lum <= 0.48 {
		// 兼顾低 HSV 饱和度灰黑与极暗低色差冷/暖炭黑（如 Tailwind gray-900 #111827、slate-900 #0f172a、slate-800 #1e293b）
		if sat <= 0.24 || (lum <= 0.24 && chroma <= 36) {
			if lum <= 0.28 {
				return "#f2f2f7", true
			}
			return "#d1d1d6", true
		}
		if b > r+25 && b > g+10 && lum <= 0.45 {
			return "#4da3ff", true
		}
	}
	return "", false
}

func darkCtxRemapBorderToken(raw string) (string, bool) {
	r, g, b, a, ok := darkCtxParseColor(raw, false)
	if !ok || a < 0.18 {
		return "", false
	}
	sat := darkCtxSaturation(r, g, b)
	lum := darkCtxLuminance(r, g, b)
	if lum >= 0.75 && sat <= 0.25 {
		return "rgba(148, 163, 184, 0.24)", true
	}
	return "", false
}

func darkCtxHSLToRGB(h, s, l float64) (int, int, int) {
	normH := math.Mod(math.Mod(h, 360)+360, 360) / 360.0
	c := (1.0 - math.Abs(2.0*l-1.0)) * s
	x := c * (1.0 - math.Abs(math.Mod(normH*6.0, 2.0)-1.0))
	m := l - c/2.0
	var r1, g1, b1 float64
	switch int(math.Floor(normH * 6.0)) {
	case 0:
		r1, g1, b1 = c, x, 0
	case 1:
		r1, g1, b1 = x, c, 0
	case 2:
		r1, g1, b1 = 0, c, x
	case 3:
		r1, g1, b1 = 0, x, c
	case 4:
		r1, g1, b1 = x, 0, c
	default:
		r1, g1, b1 = c, 0, x
	}
	return int(math.Round((r1 + m) * 255.0)), int(math.Round((g1 + m) * 255.0)), int(math.Round((b1 + m) * 255.0))
}

func darkCtxParseColor(raw string, allowBareHex bool) (r, g, b int, a float64, ok bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.TrimSuffix(s, "!important")
	s = strings.TrimSpace(s)
	if s == "" || s == "transparent" || s == "inherit" || s == "initial" || s == "unset" || s == "none" || s == "currentcolor" {
		return 0, 0, 0, 0, false
	}
	if rgb, hit := darkCtxExtendedNamedColors[s]; hit {
		return rgb[0], rgb[1], rgb[2], 1.0, true
	}
	if allowBareHex && !strings.HasPrefix(s, "#") && (len(s) == 3 || len(s) == 6) && darkCtxIsHex(s) {
		return parseSimpleCSSColor("#" + s)
	}
	if (strings.HasPrefix(s, "hsl(") || strings.HasPrefix(s, "hsla(")) && strings.HasSuffix(s, ")") {
		inner := s[strings.IndexByte(s, '(')+1 : len(s)-1]
		inner = strings.ReplaceAll(inner, "/", ",")
		var parts []string
		if strings.Contains(inner, ",") {
			parts = strings.Split(inner, ",")
		} else {
			parts = strings.Fields(inner)
		}
		if len(parts) < 3 {
			return 0, 0, 0, 0, false
		}
		hueStr := strings.TrimSuffix(strings.TrimSpace(parts[0]), "deg")
		satStr := strings.TrimSuffix(strings.TrimSpace(parts[1]), "%")
		ligStr := strings.TrimSuffix(strings.TrimSpace(parts[2]), "%")
		hv, e1 := strconv.ParseFloat(hueStr, 64)
		sv, e2 := strconv.ParseFloat(satStr, 64)
		lv, e3 := strconv.ParseFloat(ligStr, 64)
		if e1 != nil || e2 != nil || e3 != nil {
			return 0, 0, 0, 0, false
		}
		alpha := 1.0
		if len(parts) >= 4 {
			at := strings.TrimSpace(parts[3])
			if strings.HasSuffix(at, "%") {
				if av, e4 := strconv.ParseFloat(strings.TrimSuffix(at, "%"), 64); e4 == nil {
					alpha = av / 100.0
				}
			} else if av, e4 := strconv.ParseFloat(at, 64); e4 == nil {
				alpha = av
			}
		}
		clamp01 := func(v float64) float64 {
			if v < 0 {
				return 0
			}
			if v > 1 {
				return 1
			}
			return v
		}
		rr, gg, bb := darkCtxHSLToRGB(hv, clamp01(sv/100.0), clamp01(lv/100.0))
		return rr, gg, bb, clamp01(alpha), true
	}
	return parseSimpleCSSColor(s)
}

func darkCtxIsHex(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return len(s) > 0
}
