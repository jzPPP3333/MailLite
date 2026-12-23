package mail

import (
	"bytes"
	stdhtml "html"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/microcosm-cc/bluemonday"
	nethtml "golang.org/x/net/html"

	"mailbox-hub/internal/store"
)

// RemoteImageMode 定义邮件外链图片的三级/代理安全策略
type RemoteImageMode string

const (
	RemoteImageStrict RemoteImageMode = "strict" // 全拦外部媒体（零外联）
	RemoteImageSmart  RemoteImageMode = "smart"  // 拦截 1x1/隐藏追踪像素，放行正常外链图片
	RemoteImageAlways RemoteImageMode = "always" // 放行所有合法外链图片
	RemoteImageProxy  RemoteImageMode = "proxy"  // 将外链图片改写为后端单号代理安全拉取路径（浏览器零直连外部主机）
)

// SafeHTMLOptions 安全 HTML 渲染策略选项
type SafeHTMLOptions struct {
	DarkMode      bool
	Mode          RemoteImageMode
	ProxyImageURL func(rawURL string) string // Mode == RemoteImageProxy 时将 https?:// 图片改写为同源代理路径
}

// RemoteMediaStats 外链图片统计信息
type RemoteMediaStats struct {
	ExternalTotal   int  `json:"external_total"`
	ExternalLoaded  int  `json:"external_loaded"`
	TrackersBlocked int  `json:"trackers_blocked"`
	ViaAccountProxy bool `json:"via_account_proxy"`
}

var (
	reSanitizeStyleImport     = regexp.MustCompile(`(?is)@import\s+(?:url\s*\([^)]*\)|["'][^"']*["'])[^;]*;?`)
	reSanitizeStyleRemoteFont = regexp.MustCompile(`(?is)@font-face\s*\{[^}]*(?:https?:)?//[^}]*\}`)
	reSanitizeStyleExpr       = regexp.MustCompile(`(?is)expression\s*\([^)]*\)`)
	reSanitizeStyleImageSet   = regexp.MustCompile(`(?is)(?:-\w+-)?image-set\s*\([^)]*\)`)
	reSanitizeStyleURLFunc    = regexp.MustCompile(`(?is)url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)`)
	reSanitizeStyleJS         = regexp.MustCompile(`(?i)(?:javascript|vbscript)\s*:`)

	reStyleDisplayNone      = regexp.MustCompile(`(?i)display\s*:\s*none\b`)
	reStyleVisibilityHidden = regexp.MustCompile(`(?i)visibility\s*:\s*hidden\b`)
	reStyleOpacityZero      = regexp.MustCompile(`(?i)opacity\s*:\s*0(?:\.0+)?(?:\s*(?:;|!|$))`)
	reStyleSmallWidth       = regexp.MustCompile(`(?i)(?:^|[;\s])width\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*(px)?(?:\s*(?:;|!|$))`)
	reStyleSmallHeight      = regexp.MustCompile(`(?i)(?:^|[;\s])height\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*(px)?(?:\s*(?:;|!|$))`)
	reDataSafeImage         = regexp.MustCompile(`(?i)^data:image/(png|jpeg|jpg|gif|webp|bmp|x-icon);base64,`)
	reURLSchemePrefix       = regexp.MustCompile(`^([a-z][a-z0-9+.\-]*):`)
	reVoidSelfClosingTag    = regexp.MustCompile(`(?is)<(img|br|hr|col|source|meta|link|base|input|area|embed|param|track|wbr)(\b[^>]*?)\s*/>`)
)

var (
	emailPolicyOnce sync.Once
	emailPolicyInst *bluemonday.Policy
)

// emailBluemondayPolicy 返回预构建的邮件 HTML 白名单净化策略单例
func emailBluemondayPolicy() *bluemonday.Policy {
	emailPolicyOnce.Do(func() {
		p := bluemonday.UGCPolicy()
		// style 标签内容已在 AST 阶段完成 @import / 远程 @font-face / expression() / javascript: 与远程 url 策略处理
		p.AllowUnsafe(true)
		p.AllowElements(
			"style",
			"table", "thead", "tbody", "tfoot", "tr", "th", "td", "colgroup", "col", "caption",
			"div", "span", "p", "br", "hr", "center", "font",
			"section", "article", "header", "footer", "figure", "figcaption", "details", "summary",
			"blockquote", "pre", "code", "h1", "h2", "h3", "h4", "h5", "h6",
			"ul", "ol", "li", "dl", "dt", "dd",
			"img", "picture", "a",
			"b", "strong", "i", "em", "u", "s", "del", "ins", "sub", "sup", "small", "mark", "abbr", "time",
		)
		p.AllowAttrs(
			"style", "class", "id", "align", "valign", "width", "height", "bgcolor", "color", "face", "size",
			"border", "cellpadding", "cellspacing", "colspan", "rowspan", "dir", "lang", "title", "alt", "role", "open",
		).Globally()
		p.AllowAttrs("src", "srcset", "loading", "decoding", "referrerpolicy").OnElements("img")
		p.AllowAttrs("srcset").OnElements("source")
		p.AllowAttrs("href", "target", "rel").OnElements("a")
		p.AllowAttrs("poster").OnElements("video")
		p.AllowDataAttributes()
		p.AllowURLSchemes("http", "https", "mailto", "tel", "data")
		p.AllowRelativeURLs(true)
		p.AddTargetBlankToFullyQualifiedLinks(true)
		p.RequireNoReferrerOnLinks(true)
		emailPolicyInst = p
	})
	return emailPolicyInst
}

// BuildSafeHTMLWithPolicy 按三级/代理远程图片策略生成安全隔离的邮件 HTML 文档与统计信息
func BuildSafeHTMLWithPolicy(detail *store.MessageDetail, opts SafeHTMLOptions) (string, RemoteMediaStats) {
	return buildSafeHTMLWithPolicy(detail, opts, true)
}

func buildSafeHTMLWithPolicy(detail *store.MessageDetail, opts SafeHTMLOptions, addImgReferrerPolicy bool) (string, RemoteMediaStats) {
	var stats RemoteMediaStats
	if detail == nil {
		return "", stats
	}
	mode := opts.Mode
	if mode == "" {
		mode = RemoteImageSmart
	}
	rawHTML := detail.HTMLBody
	isPlainOnly := strings.TrimSpace(rawHTML) == ""
	if isPlainOnly {
		escaped := stdhtml.EscapeString(detail.TextBody)
		rawHTML = `<pre style="white-space:pre-wrap;word-break:break-word;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',sans-serif;font-size:14px;line-height:1.65;margin:0;">` + escaped + `</pre>`
		return wrapSafeHTMLDocument(rawHTML, opts.DarkMode, true), stats
	}

	rawHTML = store.RewriteCIDReferences(detail.ID, rawHTML, detail.Attachments)
	rawHTML = normalizeHTMLStyleBlocksForLightBase(rawHTML)
	fragment, stats := sanitizeEmailHTMLFragment(rawHTML, detail.ID, mode, opts.ProxyImageURL, addImgReferrerPolicy)
	return wrapSafeHTMLDocument(fragment, opts.DarkMode, false), stats
}

// sanitizeEmailHTMLFragment 使用 x/net/html DOM AST + bluemonday 流水线净化邮件正文片段
func sanitizeEmailHTMLFragment(rawHTML string, messageID int64, mode RemoteImageMode, proxyFn func(string) string, addImgReferrerPolicy bool) (string, RemoteMediaStats) {
	var stats RemoteMediaStats
	if strings.TrimSpace(rawHTML) == "" {
		return "", stats
	}
	doc, err := nethtml.Parse(strings.NewReader(rawHTML))
	if err != nil {
		return bluemonday.UGCPolicy().Sanitize(rawHTML), stats
	}

	imgIndex := 0
	var walk func(n *nethtml.Node)
	walk = func(n *nethtml.Node) {
		for c := n.FirstChild; c != nil; {
			next := c.NextSibling
			if c.Type == nethtml.ElementNode {
				tag := strings.ToLower(c.Data)
				switch tag {
				case "script", "iframe", "frame", "frameset", "object", "embed", "applet", "title":
					n.RemoveChild(c)
					c = next
					continue
				case "base", "meta", "link":
					n.RemoveChild(c)
					c = next
					continue
				case "form":
					// 移除表单壳标签但保留内部排版内容：先摘除再挪到 <form> 原位置，避免对已附着节点调用 InsertBefore 直接 panic，
					// 且游标回到被提升的首个子节点继续净化，防止 <form> 内的 <script> 与外链追踪图绕过净化
					firstMoved := c.FirstChild
					for c.FirstChild != nil {
						child := c.FirstChild
						c.RemoveChild(child)
						n.InsertBefore(child, c)
					}
					n.RemoveChild(c)
					if firstMoved != nil {
						c = firstMoved
						continue
					}
					c = next
					continue
				case "style":
					sanitizeStyleElementNode(c, mode, proxyFn)
					c = next
					continue
				}
				if tag == "img" {
					imgIndex++
				}
				sanitizeElementAttrs(c, tag, messageID, mode, proxyFn, &stats, imgIndex, addImgReferrerPolicy)
				// 移除事件属性与危险属性
				filterDangerousAttrs(c)
				walk(c)
			}
			c = next
		}
	}
	walk(doc)

	var buf bytes.Buffer
	renderDocumentFragment(&buf, doc)
	sanitized := emailBluemondayPolicy().Sanitize(buf.String())
	// 仅还原 void 标签尾斜杠与 <style> 块内 CSS 子选择器符号 ">"，严禁全局反转义正文/属性中的 &gt;
	sanitized = reVoidSelfClosingTag.ReplaceAllString(sanitized, "<$1$2>")
	sanitized = reStyleBlock.ReplaceAllStringFunc(sanitized, func(block string) string {
		return strings.ReplaceAll(block, "&gt;", ">")
	})
	return sanitized, stats
}

// renderDocumentFragment 仅序列化 <head> 下已净化的 <style> 与 <body> 正文，丢弃外层文档壳
func renderDocumentFragment(buf *bytes.Buffer, doc *nethtml.Node) {
	// 直接 Render 子节点可保留单个节点完整子树，逐个输出 head 样式与 body 子节点
	var emit func(node *nethtml.Node)
	emit = func(node *nethtml.Node) {
		if node.Type == nethtml.ElementNode {
			_ = nethtml.Render(buf, node)
		} else if node.Type == nethtml.TextNode {
			_ = nethtml.Render(buf, node)
		}
	}
	for c := doc.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == nethtml.ElementNode && strings.EqualFold(c.Data, "html") {
			for hc := c.FirstChild; hc != nil; hc = hc.NextSibling {
				if hc.Type != nethtml.ElementNode {
					continue
				}
				switch strings.ToLower(hc.Data) {
				case "head":
					for sc := hc.FirstChild; sc != nil; sc = sc.NextSibling {
						if sc.Type == nethtml.ElementNode && strings.EqualFold(sc.Data, "style") {
							emit(sc)
						}
					}
				case "body":
					for bc := hc.FirstChild; bc != nil; bc = bc.NextSibling {
						emit(bc)
					}
				}
			}
		} else if c.Type == nethtml.ElementNode {
			emit(c)
		}
	}
}

func sanitizeStyleElementNode(n *nethtml.Node, mode RemoteImageMode, proxyFn func(string) string) {
	var cssBuilder strings.Builder
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == nethtml.TextNode {
			cssBuilder.WriteString(c.Data)
		}
	}
	clean := sanitizeStyleCSS(cssBuilder.String(), mode, proxyFn)
	for c := n.FirstChild; c != nil; {
		next := c.NextSibling
		c.Parent = nil
		c.PrevSibling = nil
		c.NextSibling = nil
		c = next
	}
	n.FirstChild = nil
	n.LastChild = nil
	if strings.TrimSpace(clean) != "" {
		n.AppendChild(&nethtml.Node{Type: nethtml.TextNode, Data: clean})
	}
}

func sanitizeStyleCSS(css string, mode RemoteImageMode, proxyFn func(string) string) string {
	out := reSanitizeStyleImport.ReplaceAllString(css, "")
	out = reSanitizeStyleRemoteFont.ReplaceAllString(out, "")
	out = reSanitizeStyleExpr.ReplaceAllString(out, "none")
	if mode == RemoteImageStrict || mode == RemoteImageProxy {
		out = reSanitizeStyleImageSet.ReplaceAllString(out, "none")
	}
	out = reSanitizeStyleURLFunc.ReplaceAllStringFunc(out, func(match string) string {
		sub := reSanitizeStyleURLFunc.FindStringSubmatch(match)
		if len(sub) < 4 {
			return match
		}
		raw := sub[1]
		if raw == "" {
			raw = sub[2]
		}
		if raw == "" {
			raw = sub[3]
		}
		trimmed := strings.TrimSpace(raw)
		lower := strings.ToLower(trimmed)
		if strings.HasPrefix(lower, "javascript:") || strings.HasPrefix(lower, "vbscript:") || strings.HasPrefix(lower, "data:text/html") {
			return "none"
		}
		isRemote := strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(trimmed, "//")
		if !isRemote {
			return match
		}
		normalized := trimmed
		if strings.HasPrefix(trimmed, "//") {
			normalized = "https:" + trimmed
		}
		switch mode {
		case RemoteImageStrict:
			return "none"
		case RemoteImageProxy:
			if proxyFn != nil {
				// 代理拉取前保序剥离追踪参数，避免上游图片服务器借此回传打开记录
				proxyTarget := StripTrackingParamsPreservingOrder(normalized)
				if proxied := strings.TrimSpace(proxyFn(proxyTarget)); proxied != "" {
					proxied = strings.ReplaceAll(proxied, `"`, "%22")
					proxied = strings.ReplaceAll(proxied, ")", "%29")
					return `url("` + proxied + `")`
				}
			}
			return "none"
		default:
			return match
		}
	})
	out = reSanitizeStyleJS.ReplaceAllString(out, "")
	return out
}

func sanitizeElementAttrs(n *nethtml.Node, tag string, messageID int64, mode RemoteImageMode, proxyFn func(string) string, stats *RemoteMediaStats, imgIndex int, addImgReferrerPolicy bool) {
	// 内联 style：按模式处理 CSS 远程 url
	if idx := attrIndex(n, "style"); idx >= 0 {
		cleaned := sanitizeStyleCSS(n.Attr[idx].Val, mode, proxyFn)
		if strings.TrimSpace(cleaned) == "" {
			n.Attr = append(n.Attr[:idx], n.Attr[idx+1:]...)
		} else {
			n.Attr[idx].Val = cleaned
		}
	}

	// 链接 href 协议白名单（防 javascript:/data:text/html 等）并保序剥离外部追踪参数
	if tag == "a" {
		if idx := attrIndex(n, "href"); idx >= 0 {
			if !isSafeHrefForSanitize(n.Attr[idx].Val) {
				removeAttrByIndex(n, idx)
			} else {
				n.Attr[idx].Val = StripTrackingParamsPreservingOrder(strings.TrimSpace(n.Attr[idx].Val))
			}
		}
	}

	// 媒体元素：img / source / video poster
	if tag == "img" || tag == "source" {
		if idx := attrIndex(n, "src"); idx >= 0 {
			handleMediaURLAttr(n, idx, tag, messageID, mode, proxyFn, stats, true, addImgReferrerPolicy)
		}
		if idx := attrIndex(n, "srcset"); idx >= 0 {
			if mode == RemoteImageStrict || mode == RemoteImageProxy {
				removeAttrByIndex(n, idx)
			} else {
				cleaned := sanitizeSrcsetAttrValue(n.Attr[idx].Val)
				if cleaned == "" {
					removeAttrByIndex(n, idx)
				} else {
					n.Attr[idx].Val = cleaned
				}
			}
		}
		// 仅含 srcset 无 src、或 srcset 排在 src 之前时，1x1 追踪像素同样要清掉 srcset，避免浏览器直接请求追踪 URL
		if tag == "img" && mode == RemoteImageSmart && isLikelyTrackingPixelNode(n) && attrIndex(n, "srcset") >= 0 {
			clearSrcsetAttr(n)
			stats.TrackersBlocked++
		}
	}
	if tag == "video" {
		if idx := attrIndex(n, "poster"); idx >= 0 {
			handleMediaURLAttr(n, idx, tag, messageID, mode, proxyFn, stats, false, addImgReferrerPolicy)
		}
	}
	if tag == "img" {
		if attrIndex(n, "decoding") < 0 {
			setAttrVal(n, "decoding", "async")
		}
		if imgIndex > 4 && attrIndex(n, "loading") < 0 {
			setAttrVal(n, "loading", "lazy")
		}
	}
}

func handleMediaURLAttr(n *nethtml.Node, attrIdx int, tag string, messageID int64, mode RemoteImageMode, proxyFn func(string) string, stats *RemoteMediaStats, allowSrcsetClear bool, addImgReferrerPolicy bool) {
	raw := strings.TrimSpace(n.Attr[attrIdx].Val)
	kind, normalized := classifyMediaURL(raw, messageID)
	switch kind {
	case "own", "data_ok":
		return
	case "external":
		stats.ExternalTotal++
		isTracker := isLikelyTrackingPixelNode(n)
		switch mode {
		case RemoteImageStrict:
			n.Attr[attrIdx].Val = blankPixelDataURI
			clearSrcsetAttr(n)
			if isTracker {
				stats.TrackersBlocked++
			}
		case RemoteImageSmart:
			if isTracker {
				n.Attr[attrIdx].Val = blankPixelDataURI
				clearSrcsetAttr(n)
				stats.TrackersBlocked++
				return
			}
			if addImgReferrerPolicy {
				prependAttrIfMissing(n, "referrerpolicy", "no-referrer")
			}
			ensureAttrVal(n, "decoding", "async")
			stats.ExternalLoaded++
		case RemoteImageAlways:
			if addImgReferrerPolicy {
				prependAttrIfMissing(n, "referrerpolicy", "no-referrer")
			}
			ensureAttrVal(n, "decoding", "async")
			stats.ExternalLoaded++
		case RemoteImageProxy:
			if isTracker {
				n.Attr[attrIdx].Val = blankPixelDataURI
				clearSrcsetAttr(n)
				stats.TrackersBlocked++
				return
			}
			if allowSrcsetClear {
				clearSrcsetAttr(n)
			}
			if proxyFn != nil {
				// 代理拉取前保序剥离追踪参数，避免上游图片服务器借此回传打开记录
				proxyTarget := StripTrackingParamsPreservingOrder(normalized)
				if proxied := strings.TrimSpace(proxyFn(proxyTarget)); proxied != "" {
					n.Attr[attrIdx].Val = proxied
					stats.ViaAccountProxy = true
					stats.ExternalLoaded++
					ensureAttrVal(n, "decoding", "async")
					return
				}
			}
			n.Attr[attrIdx].Val = blankPixelDataURI
		default:
			n.Attr[attrIdx].Val = blankPixelDataURI
			clearSrcsetAttr(n)
		}
	default:
		if tag == "img" {
			n.Attr[attrIdx].Val = blankPixelDataURI
		} else {
			removeAttrByIndex(n, attrIdx)
		}
	}
}

func classifyMediaURL(raw string, messageID int64) (string, string) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "unsafe", ""
	}
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, "cid:") {
		return "unsafe", ""
	}
	if isOwnAttachmentURL(s, messageID) {
		return "own", s
	}
	if reDataSafeImage.MatchString(s) {
		return "data_ok", s
	}
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		if _, err := url.Parse(s); err != nil {
			return "unsafe", ""
		}
		return "external", s
	}
	if strings.HasPrefix(s, "//") {
		normalized := "https:" + s
		if _, err := url.Parse(normalized); err != nil {
			return "unsafe", ""
		}
		return "external", normalized
	}
	return "unsafe", ""
}

func isOwnAttachmentURL(raw string, messageID int64) bool {
	if messageID <= 0 {
		return false
	}
	prefix := "/api/messages/" + strconv.FormatInt(messageID, 10) + "/attachments/"
	return strings.HasPrefix(strings.ToLower(raw), strings.ToLower(prefix))
}

func isLikelyTrackingPixelNode(n *nethtml.Node) bool {
	if n == nil {
		return false
	}
	if w, ok := getAttrVal(n, "width"); ok && isTinyDimensionValue(w) {
		return true
	}
	if h, ok := getAttrVal(n, "height"); ok && isTinyDimensionValue(h) {
		return true
	}
	if st, ok := getAttrVal(n, "style"); ok && isLikelyTrackingPixelStyle(st) {
		return true
	}
	return false
}

func isTinyDimensionValue(raw string) bool {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return false
	}
	if strings.HasSuffix(s, "px") {
		s = strings.TrimSpace(strings.TrimSuffix(s, "px"))
	}
	if strings.ContainsAny(s, "%abcdefghijklmnopqrstuvwxyz") {
		return false
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || v < 0 {
		return false
	}
	return v <= 2
}

func isLikelyTrackingPixelStyle(style string) bool {
	if strings.TrimSpace(style) == "" {
		return false
	}
	if reStyleDisplayNone.MatchString(style) || reStyleVisibilityHidden.MatchString(style) || reStyleOpacityZero.MatchString(style) {
		return true
	}
	for _, re := range []*regexp.Regexp{reStyleSmallWidth, reStyleSmallHeight} {
		if m := re.FindStringSubmatch(style); len(m) >= 2 {
			v, err := strconv.ParseFloat(m[1], 64)
			if err == nil && v >= 0 && v <= 2 {
				return true
			}
		}
	}
	return false
}

func isSafeHrefForSanitize(raw string) bool {
	s := strings.TrimSpace(raw)
	if s == "" {
		return false
	}
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, "#") || strings.HasPrefix(lower, "/") || strings.HasPrefix(lower, "?") || strings.HasPrefix(lower, "./") || strings.HasPrefix(lower, "../") {
		return true
	}
	if m := reURLSchemePrefix.FindStringSubmatch(lower); len(m) == 2 {
		switch m[1] {
		case "http", "https", "mailto", "tel":
			return true
		default:
			return false
		}
	}
	return true
}

func sanitizeSrcsetAttrValue(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return ""
	}
	parts := strings.Split(raw, ",")
	kept := make([]string, 0, len(parts))
	for _, part := range parts {
		p := strings.TrimSpace(part)
		if p == "" {
			continue
		}
		fields := strings.Fields(p)
		if len(fields) == 0 {
			continue
		}
		u := strings.TrimSpace(fields[0])
		lower := strings.ToLower(u)
		ok := false
		if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(u, "//") {
			ok = true
		} else if reDataSafeImage.MatchString(u) {
			ok = true
		} else if strings.HasPrefix(u, "/api/messages/") {
			ok = true
		}
		if !ok {
			continue
		}
		kept = append(kept, p)
	}
	return strings.Join(kept, ", ")
}

func filterDangerousAttrs(n *nethtml.Node) {
	for i := len(n.Attr) - 1; i >= 0; i-- {
		key := strings.ToLower(n.Attr[i].Key)
		if strings.HasPrefix(key, "on") || key == "srcdoc" || key == "formaction" || key == "action" {
			n.Attr = append(n.Attr[:i], n.Attr[i+1:]...)
		}
	}
}

func attrIndex(n *nethtml.Node, key string) int {
	key = strings.ToLower(key)
	for i, a := range n.Attr {
		if strings.ToLower(a.Key) == key {
			return i
		}
	}
	return -1
}

func getAttrVal(n *nethtml.Node, key string) (string, bool) {
	if i := attrIndex(n, key); i >= 0 {
		return n.Attr[i].Val, true
	}
	return "", false
}

func removeAttrByIndex(n *nethtml.Node, idx int) {
	if idx >= 0 && idx < len(n.Attr) {
		n.Attr = append(n.Attr[:idx], n.Attr[idx+1:]...)
	}
}

func setAttrVal(n *nethtml.Node, key, val string) {
	if idx := attrIndex(n, key); idx >= 0 {
		n.Attr[idx].Val = val
		return
	}
	n.Attr = append(n.Attr, nethtml.Attribute{Key: key, Val: val})
}

func ensureAttrVal(n *nethtml.Node, key, val string) {
	if idx := attrIndex(n, key); idx >= 0 {
		n.Attr[idx].Val = val
		return
	}
	n.Attr = append(n.Attr, nethtml.Attribute{Key: key, Val: val})
}

func prependAttrIfMissing(n *nethtml.Node, key, val string) {
	if idx := attrIndex(n, key); idx >= 0 {
		n.Attr[idx].Val = val
		return
	}
	n.Attr = append([]nethtml.Attribute{{Key: key, Val: val}}, n.Attr...)
}

func clearSrcsetAttr(n *nethtml.Node) {
	for {
		idx := attrIndex(n, "srcset")
		if idx < 0 {
			return
		}
		removeAttrByIndex(n, idx)
	}
}

// wrapSafeHTMLDocument 将已净化的正文片段包装为带 CSP 友好样式与日夜色画布的隔离文档
func wrapSafeHTMLDocument(rawHTML string, darkMode bool, plainOnly bool) string {
	if darkMode && plainOnly {
		return `<!DOCTYPE html>
<html style="color-scheme: dark; background: #1e1e20;">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
  html {
    margin: 0;
    padding: 0;
    height: auto !important;
    background: #1e1e20;
    overflow-x: auto;
    overflow-y: auto;
  }
  body {
    margin: 0;
    padding: 16px 20px;
    height: auto !important;
    min-height: 100%;
    box-sizing: border-box;
    background: #1e1e20;
    color: #f2f2f7;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.65;
    word-wrap: break-word;
    overflow: visible !important;
  }
  a { color: #4da3ff; }
  pre, code { white-space: pre-wrap; word-break: break-word; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.22); border-radius: 9999px; }
</style>
</head>
<body>` + rawHTML + `</body>
</html>`
	}

	if darkMode {
		// 使用零 GPU filter 的语义颜色亮度自适应，彻底根治 macOS WKWebView 大面积 filter:invert 超出离屏纹理上限导致的数秒黑屏/闪黑，同时保持图片与品牌色真实不反相
		darkAdapted := adaptHTMLColorsForDarkMode(rawHTML)
		return `<!DOCTYPE html>
<html style="color-scheme: dark; background: #1e1e20;">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
  html {
    margin: 0;
    padding: 0;
    height: auto !important;
    background: #1e1e20 !important;
    color: #f2f2f7 !important;
    overflow-x: auto;
    overflow-y: auto;
  }
  body {
    margin: 0;
    padding: 0;
    height: auto !important;
    min-height: 100%;
    background: #1e1e20 !important;
    color: #f2f2f7 !important;
    overflow: visible !important;
  }
  .mh-mail-canvas {
    min-height: 100vh;
    box-sizing: border-box;
    padding: 16px 20px;
    background: #1e1e20;
    color: #f2f2f7;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    word-wrap: break-word;
  }
  .mh-mail-canvas img,
  .mh-mail-canvas video,
  .mh-mail-canvas picture,
  .mh-mail-canvas canvas {
    max-width: 100%;
    height: auto;
  }
  .mh-mail-canvas tr > td:not(:only-child) img,
  .mh-mail-canvas tr > th:not(:only-child) img {
    max-width: none;
  }
  .mh-mail-canvas img.mh-dark-logo { filter: url(#mh-dark-logo-lift); }
  .mh-mail-canvas a { color: #4da3ff; }
  .mh-mail-canvas hr { border-color: rgba(148, 163, 184, 0.25); }
  .mh-mail-canvas blockquote { border-left: 3px solid rgba(148, 163, 184, 0.35); color: #d1d1d6; }
  .mh-mail-canvas pre, .mh-mail-canvas code { white-space: pre-wrap; word-break: break-word; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.22); border-radius: 9999px; }
</style>
</head>
<body><svg aria-hidden="true" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none"><defs><filter id="mh-dark-logo-lift" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="1 -1 0 0 0 0 1 -1 0 0 -1 0 1 0 0 0 0 0 0 1" result="chromaParts"/><feColorMatrix in="chromaParts" type="matrix" values="5.5 5.5 5.5 0 -0.66 5.5 5.5 5.5 0 -0.66 5.5 5.5 5.5 0 -0.66 0 0 0 0 1" result="chromaGate"/><feColorMatrix in="SourceGraphic" type="matrix" values="-0.42 -0.42 -0.42 0 0.95 -0.42 -0.42 -0.42 0 0.96 -0.42 -0.42 -0.42 0 0.98 0 0 0 0 1" result="baseLift"/><feComposite in="baseLift" in2="chromaGate" operator="arithmetic" k1="0" k2="1" k3="-1" k4="0" result="darkLift"/><feComponentTransfer in="SourceGraphic" result="opaqueSrc"><feFuncA type="discrete" tableValues="1"/></feComponentTransfer><feComposite in="opaqueSrc" in2="darkLift" operator="arithmetic" k1="0" k2="1" k3="1" k4="0" result="liftedRgb"/><feComposite in="liftedRgb" in2="SourceGraphic" operator="in"/></filter></defs></svg><div class="mh-mail-canvas">` + darkAdapted + `</div></body>
</html>`
	}

	return `<!DOCTYPE html>
<html style="color-scheme: light; background: #ffffff;">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="referrer" content="no-referrer">
<base target="_blank">
<style>
  html {
    margin: 0;
    padding: 0;
    height: auto !important;
    background: #ffffff;
    overflow-x: auto;
    overflow-y: auto;
  }
  body {
    margin: 0;
    padding: 16px 20px;
    height: auto !important;
    min-height: 100%;
    box-sizing: border-box;
    background: #ffffff;
    color: #1e293b;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.6;
    word-wrap: break-word;
    overflow: visible !important;
  }
  img { max-width: 100%; height: auto; }
  tr > td:not(:only-child) img, tr > th:not(:only-child) img { max-width: none; }
  a { color: #2563eb; }
  pre, code { white-space: pre-wrap; word-break: break-word; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.45); border-radius: 9999px; }
</style>
</head>
<body>` + rawHTML + `</body>
</html>`
}

// BuildSafeHTML 为沙箱 iframe 清洗邮件 HTML、重写 cid 内联图片地址并注入基础可读排版样式（默认浅色并加载外链图片）
func BuildSafeHTML(detail *store.MessageDetail) string {
	return BuildSafeHTMLWithOptions(detail, false, true)
}

// BuildSafeHTMLWithTheme 根据日间/夜间主题生成安全隔离的邮件 HTML 文档（默认允许外链图片，可通过 BuildSafeHTMLWithOptions 按需屏蔽）
func BuildSafeHTMLWithTheme(detail *store.MessageDetail, darkMode bool) string {
	return BuildSafeHTMLWithOptions(detail, darkMode, true)
}

// BuildSafeHTMLWithOptions 根据日夜主题与远程图片放行标志生成隔离渲染文档（保持旧调用兼容）
func BuildSafeHTMLWithOptions(detail *store.MessageDetail, darkMode bool, allowRemoteImages bool) string {
	mode := RemoteImageStrict
	if allowRemoteImages {
		mode = RemoteImageAlways
	}
	doc, _ := buildSafeHTMLWithPolicy(detail, SafeHTMLOptions{DarkMode: darkMode, Mode: mode}, false)
	return doc
}
