//go:build !lite

package server

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"code.dny.dev/ssrf"
	nethtml "golang.org/x/net/html"

	"mailbox-hub/internal/httputil"
	"mailbox-hub/internal/mail"
)

const (
	mediaProxyMaxBytes    = 10 << 20
	mediaProxyMaxRedirect = 3
	mediaProxySigTTL      = 15 * time.Minute
)

// mediaProxyLookupNetIP 预留包级可注入 DNS 解析器，便于单元测试模拟恶意解析与重绑定
var mediaProxyLookupNetIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

func (s *Server) registerMediaProxyRoutes() {
	s.mux.HandleFunc("GET /api/messages/{id}/proxy-image", s.handleProxyImage)
}

func (rs *RedirectSigner) computeProxyImageMAC(messageID int64, encoded, expStr string) string {
	mac := hmac.New(sha256.New, rs.secret)
	_, _ = mac.Write([]byte("maillite-proxy-image-v2:"))
	_, _ = mac.Write([]byte(strconv.FormatInt(messageID, 10)))
	_, _ = mac.Write([]byte(":"))
	_, _ = mac.Write([]byte(expStr))
	_, _ = mac.Write([]byte(":"))
	_, _ = mac.Write([]byte(encoded))
	return hex.EncodeToString(mac.Sum(nil))
}

// SignProxyImageURL 为指定邮件的合法 http/https 外链图片生成绑定 messageID 与短期过期时间的同源代理签名 URL
func (rs *RedirectSigner) SignProxyImageURL(messageID int64, rawImageURL string) string {
	if rs == nil || messageID <= 0 {
		return ""
	}
	cleaned, ok := sanitizeProxyImageTarget(rawImageURL)
	if !ok {
		return ""
	}
	cleaned = StripTrackingParamsPreservingOrder(cleaned)
	encoded := base64.RawURLEncoding.EncodeToString([]byte(cleaned))
	expStr := strconv.FormatInt(time.Now().Add(mediaProxySigTTL).Unix(), 10)
	sig := rs.computeProxyImageMAC(messageID, encoded, expStr)
	return fmt.Sprintf("/api/messages/%d/proxy-image?u=%s&exp=%s&sig=%s", messageID, encoded, expStr, sig)
}

// VerifyProxyImageQuery 校验绑定 messageID 与过期时间的图片代理签名并返回还原后的目标 URL
func (rs *RedirectSigner) VerifyProxyImageQuery(messageID int64, encoded, expStr, sig string) (string, bool) {
	if rs == nil || messageID <= 0 || encoded == "" || expStr == "" || sig == "" {
		return "", false
	}
	expUnix, err := strconv.ParseInt(strings.TrimSpace(expStr), 10, 64)
	if err != nil || time.Now().Unix() > expUnix {
		return "", false
	}
	expected := rs.computeProxyImageMAC(messageID, encoded, strings.TrimSpace(expStr))
	if subtle.ConstantTimeCompare([]byte(sig), []byte(expected)) != 1 {
		return "", false
	}
	rawBytes, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return "", false
	}
	cleaned, ok := sanitizeProxyImageTarget(string(rawBytes))
	if !ok {
		return "", false
	}
	// 兼容已签发的旧代理 URL：签名校验通过后再剥离追踪参数，确保上游请求不含追踪键
	return StripTrackingParamsPreservingOrder(cleaned), true
}

func sanitizeProxyImageTarget(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 8192 {
		return "", false
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f) {
			return "", false
		}
	}
	u, err := url.Parse(s)
	if err != nil {
		return "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	if strings.TrimSpace(u.Host) == "" {
		return "", false
	}
	return u.String(), true
}

// isUnsignedProxyImageAuthorized 判定无签名 ?url= 图片代理请求是否具备访问资格：
// 管理员会话/ForwardAuth、本机回环，或与主路由一致的局域网免密模式（AllowLAN 且无 PIN/2FA、非反代来源）
func (s *Server) isUnsignedProxyImageAuthorized(r *http.Request) bool {
	if s.isAdminAuthorizedRequest(r) || isLoopbackRequest(r) {
		return true
	}
	if s.cfg != nil && s.cfg.RequireAuth {
		return false
	}
	if s.store == nil {
		return false
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		return false
	}
	if !cfg.AllowLAN || strings.TrimSpace(cfg.AccessPIN) != "" || isTOTPRequired(cfg) {
		return false
	}
	if isTailscalePeer(r) || hasProxyForwardHeaders(r) {
		return false
	}
	return true
}

func isSameOriginReadRequest(r *http.Request) bool {
	if secSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); secSite != "" && secSite != "same-origin" && secSite != "none" {
		return false
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}

func (s *Server) handleProxyImage(w http.ResponseWriter, r *http.Request) {
	messageID, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || messageID <= 0 {
		writeError(w, http.StatusBadRequest, "无效的邮件 ID")
		return
	}
	q := r.URL.Query()

	var target string
	var detailMessageID int64
	encodedU := strings.TrimSpace(q.Get("u"))
	expStr := strings.TrimSpace(q.Get("exp"))
	sig := strings.TrimSpace(q.Get("sig"))

	if encodedU != "" || sig != "" || expStr != "" {
		verified, ok := s.redirectSigner.VerifyProxyImageQuery(messageID, encodedU, expStr, sig)
		if !ok {
			writeError(w, http.StatusForbidden, "图片代理签名无效或已过期")
			return
		}
		target = verified
		detailMessageID = messageID
	} else if rawURLParam := strings.TrimSpace(q.Get("url")); rawURLParam != "" {
		// 兼容前端 NativeRichMailBody 同源会话直接携带 ?url=：要求有效同源鉴权且目标 URL 确属该邮件正文；
		// 局域网免密模式（AllowLAN 且未设置 PIN/2FA 且非反代）与主路由口径一致放行，避免 /tg 外链图片全量 403
		if !isSameOriginReadRequest(r) || !s.isUnsignedProxyImageAuthorized(r) {
			writeError(w, http.StatusForbidden, "未授权访问图片代理")
			return
		}
		checked, ok := sanitizeProxyImageTarget(rawURLParam)
		if !ok {
			writeError(w, http.StatusBadRequest, "非法的目标图片地址")
			return
		}
		target = checked
		detailMessageID = messageID
	} else {
		writeError(w, http.StatusBadRequest, "缺少图片代理参数")
		return
	}

	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "服务存储未就绪")
		return
	}
	detail, err := s.store.GetMessage(detailMessageID)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if encodedU == "" && sig == "" {
		// 仅无签名同源会话路径需要二次确认目标 URL 出现在该邮件 HTMLBody 中，防任意 SSRF 代理
		if !messageContainsImageURL(detail.HTMLBody, target) {
			writeError(w, http.StatusForbidden, "目标地址不在该邮件正文中")
			return
		}
	}
	// 所有路径在真正发起上游请求前统一剥离追踪参数（云预签名 URL 由剥离函数整串豁免）
	target = StripTrackingParamsPreservingOrder(target)

	acc, err := s.store.GetAccount(detail.AccountID)
	if err != nil || acc == nil {
		writeError(w, http.StatusBadGateway, "无法读取邮件所属账号配置")
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "读取系统设置失败")
		return
	}

	var effectiveProxy string
	if strings.EqualFold(strings.TrimSpace(acc.ProxyMode), "custom") {
		if strings.TrimSpace(acc.CustomProxy) == "" {
			// 独立代理邮箱缺代理地址时严禁静默回退本机直连
			writeError(w, http.StatusBadGateway, "独立代理账号未配置代理地址，拒绝回退直连")
			return
		}
		effectiveProxy = mail.ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, cfg.GlobalProxy)
		if effectiveProxy == "" || effectiveProxy == mail.MissingCustomProxySentinel || effectiveProxy == mail.InvalidCustomProxySentinel || strings.HasPrefix(strings.ToLower(effectiveProxy), "invalid://") {
			writeError(w, http.StatusBadGateway, "独立代理账号代理地址无效，拒绝回退直连")
			return
		}
	} else {
		effectiveProxy = mail.ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, cfg.GlobalProxy)
		if strings.HasPrefix(strings.ToLower(strings.TrimSpace(effectiveProxy)), "invalid://") {
			writeError(w, http.StatusBadGateway, "账号代理配置无效")
			return
		}
	}

	guardian := ssrf.New(
		ssrf.WithPorts(80, 443),
		ssrf.WithDeniedV4Prefixes(netip.MustParsePrefix("100.100.100.200/32")),
		ssrf.WithDeniedV6Prefixes(netip.MustParsePrefix("64:ff9b::/96")),
	)

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	firstAddrPort, err := validateTargetURLPublicIP(ctx, target, guardian)
	if err != nil {
		writeError(w, http.StatusBadRequest, "目标地址被 SSRF 安全策略拒绝: "+err.Error())
		return
	}

	initHost := strings.ToLower(extractHostForPin(target))
	var (
		pinnedMu     sync.Mutex
		pinnedByHost = map[string]netip.AddrPort{initHost: firstAddrPort}
	)
	resolvePinned := func(host string) (netip.AddrPort, error) {
		h := strings.ToLower(strings.Trim(host, "[]"))
		pinnedMu.Lock()
		ap, ok := pinnedByHost[h]
		pinnedMu.Unlock()
		if ok && ap.IsValid() {
			if safeErr := guardian.SafeAddrPort(ap); safeErr != nil {
				return netip.AddrPort{}, safeErr
			}
			return ap, nil
		}
		if ip, pErr := netip.ParseAddr(h); pErr == nil {
			fallbackAP := netip.AddrPortFrom(ip.Unmap(), 80)
			if safeErr := guardian.SafeAddrPort(fallbackAP); safeErr != nil {
				return netip.AddrPort{}, safeErr
			}
			return fallbackAP, nil
		}
		return netip.AddrPort{}, fmt.Errorf("主机 %s 未通过公网 IP 预检", host)
	}

	transport, err := httputil.NewPinnedPublicTransport(effectiveProxy, resolvePinned, guardian.Safe)
	if err != nil {
		writeError(w, http.StatusBadGateway, "初始化图片代理传输失败")
		return
	}

	client := &http.Client{
		Transport: transport,
		Timeout:   15 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > mediaProxyMaxRedirect {
				return errors.New("重定向次数超过上限")
			}
			if req.URL == nil {
				return errors.New("非法重定向")
			}
			if cleaned := StripTrackingParamsPreservingOrder(req.URL.String()); cleaned != req.URL.String() {
				nextURL, parseErr := url.Parse(cleaned)
				if parseErr != nil || nextURL.Host == "" {
					return errors.New("非法重定向")
				}
				*req.URL = *nextURL
			}
			ap, vErr := validateTargetURLPublicIP(req.Context(), req.URL.String(), guardian)
			if vErr != nil {
				return vErr
			}
			pinnedMu.Lock()
			pinnedByHost[strings.ToLower(req.URL.Hostname())] = ap
			pinnedMu.Unlock()
			return nil
		},
	}

	defer client.CloseIdleConnections()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		writeError(w, http.StatusBadRequest, "构造上游图片请求失败")
		return
	}
	// 不转发客户端任何 Cookie / Authorization / Referer 等敏感身份头
	req.Header.Set("Accept", "image/avif,image/webp,image/apng,image/png,image/jpeg,image/gif,image/bmp,image/x-icon,*/*;q=0.1")
	req.Header.Set("User-Agent", "MailLite-ImageProxy/1.0")

	resp, err := client.Do(req)
	if err != nil {
		writeUpstreamError(w, r, "代拉取上游图片失败", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		writeError(w, http.StatusBadGateway, "上游图片响应异常")
		return
	}

	peek := make([]byte, 512)
	n, readErr := io.ReadFull(resp.Body, peek)
	if readErr != nil && readErr != io.EOF && readErr != io.ErrUnexpectedEOF {
		writeUpstreamError(w, r, "读取上游图片失败", readErr)
		return
	}
	peek = peek[:n]

	headerMIME := ""
	if ct := strings.TrimSpace(resp.Header.Get("Content-Type")); ct != "" {
		if mediaType, _, parseErr := mime.ParseMediaType(ct); parseErr == nil {
			headerMIME = strings.ToLower(mediaType)
		}
	}
	effectiveMIME := headerMIME
	if !isAllowedProxyImageMIME(effectiveMIME) {
		if effectiveMIME != "" && effectiveMIME != "application/octet-stream" {
			writeError(w, http.StatusUnsupportedMediaType, "不支持的图片 MIME 类型")
			return
		}
		sniffed := strings.ToLower(strings.TrimSpace(strings.Split(http.DetectContentType(peek), ";")[0]))
		if !isAllowedProxyImageMIME(sniffed) {
			writeError(w, http.StatusUnsupportedMediaType, "上游响应不是安全光栅图片")
			return
		}
		effectiveMIME = sniffed
	}

	remainingLimit := int64(mediaProxyMaxBytes+1) - int64(len(peek))
	if remainingLimit < 0 {
		remainingLimit = 0
	}
	rest, err := io.ReadAll(io.LimitReader(resp.Body, remainingLimit))
	if err != nil {
		writeUpstreamError(w, r, "读取上游图片流失败", err)
		return
	}
	body := append(peek, rest...)
	if len(body) > mediaProxyMaxBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "图片超过大小上限")
		return
	}

	w.Header().Set("Content-Type", effectiveMIME)
	w.Header().Set("Content-Security-Policy", "default-src 'none'")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "private, max-age=600")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

func isAllowedProxyImageMIME(m string) bool {
	switch strings.ToLower(strings.TrimSpace(m)) {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp",
		"image/x-icon", "image/vnd.microsoft.icon", "image/avif":
		return true
	default:
		return false
	}
}

func extractHostForPin(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u == nil {
		return ""
	}
	return u.Hostname()
}

func validateTargetURLPublicIP(ctx context.Context, targetURL string, guardian *ssrf.Guardian) (netip.AddrPort, error) {
	if guardian == nil {
		return netip.AddrPort{}, errors.New("缺少 SSRF 守护器")
	}
	u, err := url.Parse(strings.TrimSpace(targetURL))
	if err != nil {
		return netip.AddrPort{}, errors.New("目标 URL 无法解析")
	}
	scheme := strings.ToLower(u.Scheme)
	var defaultPort uint16
	switch scheme {
	case "http":
		defaultPort = 80
	case "https":
		defaultPort = 443
	default:
		return netip.AddrPort{}, errors.New("仅允许 http/https 协议")
	}
	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return netip.AddrPort{}, errors.New("缺少主机名")
	}
	portNum := defaultPort
	if p := strings.TrimSpace(u.Port()); p != "" {
		parsedPort, convErr := strconv.Atoi(p)
		if convErr != nil || parsedPort <= 0 || parsedPort > 65535 {
			return netip.AddrPort{}, errors.New("非法端口")
		}
		portNum = uint16(parsedPort)
	}
	if scheme == "http" && portNum != 80 {
		return netip.AddrPort{}, errors.New("http 仅允许 80 端口")
	}
	if scheme == "https" && portNum != 443 {
		return netip.AddrPort{}, errors.New("https 仅允许 443 端口")
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		ap := netip.AddrPortFrom(ip.Unmap(), portNum)
		if err := guardian.SafeAddrPort(ap); err != nil {
			return netip.AddrPort{}, fmt.Errorf("目标 IP 被禁止: %w", err)
		}
		return ap, nil
	}
	ips, err := mediaProxyLookupNetIP(ctx, host)
	if err != nil || len(ips) == 0 {
		return netip.AddrPort{}, errors.New("域名解析失败或无可用地址")
	}
	var firstValid netip.AddrPort
	for _, ip := range ips {
		ap := netip.AddrPortFrom(ip.Unmap(), portNum)
		if err := guardian.SafeAddrPort(ap); err != nil {
			return netip.AddrPort{}, fmt.Errorf("解析地址被禁止: %w", err)
		}
		if !firstValid.IsValid() {
			firstValid = ap
		}
	}
	return firstValid, nil
}

func messageContainsImageURL(rawHTML, target string) bool {
	if strings.TrimSpace(rawHTML) == "" {
		return false
	}
	targetNorm := normalizeComparableImageURL(target)
	if targetNorm == "" {
		return false
	}
	doc, err := nethtml.Parse(strings.NewReader(rawHTML))
	if err != nil {
		return strings.Contains(rawHTML, target)
	}
	found := false
	var inspectURL func(u string)
	inspectURL = func(u string) {
		if found {
			return
		}
		normalized := normalizeComparableImageURL(u)
		if normalized != "" && normalized == targetNorm {
			found = true
		}
	}
	var walk func(n *nethtml.Node)
	walk = func(n *nethtml.Node) {
		if found {
			return
		}
		if n.Type == nethtml.ElementNode {
			tag := strings.ToLower(n.Data)
			// <style> 块内的 url(...) 背景图同样是邮件正文声明，旧实现只查 style 属性会误拒这类外链图片
			if tag == "style" {
				for c := n.FirstChild; c != nil; c = c.NextSibling {
					if c.Type == nethtml.TextNode {
						for _, u := range extractCSSURLsForMatch(c.Data) {
							inspectURL(u)
						}
					}
				}
			}
			for _, a := range n.Attr {
				key := strings.ToLower(a.Key)
				val := strings.TrimSpace(a.Val)
				switch {
				case key == "src" && (tag == "img" || tag == "source"):
					inspectURL(val)
				case key == "poster" && tag == "video":
					inspectURL(val)
				case key == "srcset" && (tag == "img" || tag == "source"):
					for _, part := range strings.Split(val, ",") {
						fields := strings.Fields(strings.TrimSpace(part))
						if len(fields) > 0 {
							inspectURL(fields[0])
						}
					}
				case key == "style":
					for _, u := range extractCSSURLsForMatch(val) {
						inspectURL(u)
					}
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	return found
}

func normalizeComparableImageURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(s, "//") {
		s = "https:" + s
	}
	return StripTrackingParamsPreservingOrder(s)
}

func extractCSSURLsForMatch(css string) []string {
	lower := strings.ToLower(css)
	var out []string
	cursor := 0
	for cursor < len(css) {
		idx := strings.Index(lower[cursor:], "url(")
		if idx < 0 {
			break
		}
		start := cursor + idx + 4
		end := start
		for end < len(css) && css[end] != ')' {
			end++
		}
		if end >= len(css) {
			// 未闭合的 url( 属于残缺 CSS，直接终止，避免把剩余整段样式文本误当成 URL 候选
			break
		}
		raw := strings.TrimSpace(css[start:end])
		raw = strings.Trim(raw, `"'`)
		if raw != "" {
			out = append(out, raw)
		}
		cursor = end + 1
	}
	return out
}
