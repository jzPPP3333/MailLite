package mail

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"code.dny.dev/ssrf"
	"github.com/emersion/go-msgauth/authres"
	"github.com/emersion/go-msgauth/dkim"
	"golang.org/x/net/publicsuffix"

	"mailbox-hub/internal/httputil"
)

// UnsubscribeLookupNetIP 为包级可注入的 DNS 解析钩子，便于单元测试模拟解析结果。
var UnsubscribeLookupNetIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

// DKIMLookupTXT 允许单元测试注入自定义 DNS TXT 查询以执行离线 RSA-SHA256 DKIM 验签验证（nil 时使用系统 DNS）。
var DKIMLookupTXT func(domain string) ([]string, error)

// UnsubscribeTransportFactory 仅供测试注入自定义传输层（保持 CheckRedirect 与 SSRF 预检逻辑不变）。
var UnsubscribeTransportFactory func(proxyURL string, directDial func(context.Context, string, string) (net.Conn, error)) (http.RoundTripper, error)

var reAngleBracketURI = regexp.MustCompile(`(?s)<([^<>]+)>`)

// ExtractTrustedDKIMStatus 使用 go-msgauth/authres 解析栈顶首条非空 Authentication-Results 头，
// 拦截 dmarc=fail 并校验 dkim=pass 签名标识符与发件人/退订主域（eTLD+1）对齐；
// 当栈顶不存在 Authentication-Results 且持有完整原始 RFC822 报文时，调用 VerifyRawMessageDKIM 执行密码学验签。
func ExtractTrustedDKIMStatus(authResultsHeaders []string, rawMessage []byte, alignmentCandidates ...string) string {
	allowedETLD1 := collectAlignmentETLD1Set(alignmentCandidates...)

	top := ""
	for _, h := range authResultsHeaders {
		if s := strings.TrimSpace(h); s != "" {
			top = s
			break
		}
	}
	if top != "" {
		_, results, err := authres.Parse(top)
		if err != nil {
			return ""
		}
		sawFail := false
		sawAlignedPass := false
		for _, r := range results {
			switch typed := r.(type) {
			case *authres.DMARCResult:
				if typed.Value == authres.ResultFail || typed.Value == authres.ResultPermError {
					return "fail"
				}
			case *authres.DKIMResult:
				switch typed.Value {
				case authres.ResultPass:
					// 部分邮局（Exchange/Outlook/Yahoo/OpenDKIM）只回传 header.d= 而不带 header.i=，
					// 需同时识别两者；两者都存在时要求全部对齐，避免用对齐的 i= 掩盖不对齐的 d=
					if dkimAuthresDomainsAligned(typed.Domain, typed.Identifier, allowedETLD1) {
						sawAlignedPass = true
					} else {
						sawFail = true
					}
				case authres.ResultFail, authres.ResultPermError, authres.ResultTempError:
					sawFail = true
				}
			}
		}
		if sawAlignedPass {
			return "pass"
		}
		if sawFail {
			return "fail"
		}
		return ""
	}

	if hasFullRFC822BodyAndDKIMHeader(rawMessage) {
		return VerifyRawMessageDKIM(rawMessage, alignmentCandidates...)
	}
	return ""
}

// VerifyRawMessageDKIM 使用 go-msgauth/dkim 对完整 RFC822 原始邮件执行密码学 DKIM 验签并校验主域对齐。
func VerifyRawMessageDKIM(rawMessage []byte, alignmentCandidates ...string) string {
	if len(bytes.TrimSpace(rawMessage)) == 0 {
		return ""
	}
	allowedETLD1 := collectAlignmentETLD1Set(alignmentCandidates...)
	verifs, err := dkim.VerifyWithOptions(bytes.NewReader(rawMessage), &dkim.VerifyOptions{
		LookupTXT:        DKIMLookupTXT,
		MaxVerifications: 5,
	})
	if err != nil || len(verifs) == 0 {
		return ""
	}
	sawAlignedPass := false
	sawFail := false
	for _, v := range verifs {
		if v == nil {
			continue
		}
		if v.Err != nil {
			sawFail = true
			continue
		}
		// h= 未覆盖 List-Unsubscribe 的签名不能为退订头背书：否则中继可在原签名邮件上注入退订头绕过门控
		if !dkimHeaderKeysCoverUnsubscribe(v.HeaderKeys) {
			continue
		}
		if dkimIdentifierAligned(v.Domain, allowedETLD1) {
			sawAlignedPass = true
		} else {
			sawFail = true
		}
	}
	if sawAlignedPass {
		return "pass"
	}
	if sawFail {
		return "fail"
	}
	return ""
}

func hasFullRFC822BodyAndDKIMHeader(raw []byte) bool {
	if len(raw) == 0 {
		return false
	}
	sepIdx := bytes.Index(raw, []byte("\r\n\r\n"))
	if sepIdx < 0 {
		sepIdx = bytes.Index(raw, []byte("\n\n"))
	}
	if sepIdx <= 0 {
		return false
	}
	hdrLower := bytes.ToLower(raw[:sepIdx])
	return bytes.HasPrefix(hdrLower, []byte("dkim-signature:")) ||
		bytes.Contains(hdrLower, []byte("\ndkim-signature:"))
}

func extractDomainETLD1(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// 支持从 List-Unsubscribe 头中提取 <https://...> 主机
	if strings.Contains(s, "<") && strings.Contains(s, "https://") {
		for _, m := range reAngleBracketURI.FindAllStringSubmatch(s, -1) {
			uStr := strings.TrimSpace(m[1])
			if strings.HasPrefix(strings.ToLower(uStr), "https://") {
				if u, err := url.Parse(uStr); err == nil && u != nil && u.Hostname() != "" {
					if etld, eErr := publicsuffix.EffectiveTLDPlusOne(strings.ToLower(u.Hostname())); eErr == nil {
						return strings.ToLower(etld)
					}
				}
			}
		}
		return ""
	}
	if strings.HasPrefix(strings.ToLower(s), "https://") || strings.HasPrefix(strings.ToLower(s), "http://") {
		if u, err := url.Parse(s); err == nil && u != nil && u.Hostname() != "" {
			s = u.Hostname()
		}
	} else if at := strings.LastIndexByte(s, '@'); at >= 0 {
		s = strings.Trim(s[at+1:], "> \"'\t\r\n")
	}
	s = strings.ToLower(strings.Trim(s, ". \t\r\n"))
	if s == "" || isLiteralIPHost(s) {
		return ""
	}
	etld, err := publicsuffix.EffectiveTLDPlusOne(s)
	if err != nil {
		return ""
	}
	return strings.ToLower(etld)
}

func collectAlignmentETLD1Set(candidates ...string) map[string]struct{} {
	set := make(map[string]struct{})
	for _, c := range candidates {
		if d := extractDomainETLD1(c); d != "" {
			set[d] = struct{}{}
		}
	}
	return set
}

// dkimAuthresDomainsAligned 校验 Authentication-Results 中 dkim=pass 的 header.d 与 header.i 是否均与可信发件主域对齐。
func dkimAuthresDomainsAligned(domain, identifier string, allowedETLD1 map[string]struct{}) bool {
	if len(allowedETLD1) == 0 {
		return true
	}
	d := strings.TrimSpace(domain)
	i := strings.TrimSpace(identifier)
	if d == "" && i == "" {
		return false
	}
	if d != "" && !dkimIdentifierAligned(d, allowedETLD1) {
		return false
	}
	if i != "" && !dkimIdentifierAligned(i, allowedETLD1) {
		return false
	}
	return true
}

// dkimHeaderKeysCoverUnsubscribe 校验 DKIM 签名的 h= 列表是否覆盖 List-Unsubscribe。
func dkimHeaderKeysCoverUnsubscribe(keys []string) bool {
	for _, k := range keys {
		if strings.EqualFold(strings.TrimSpace(k), "list-unsubscribe") {
			return true
		}
	}
	return false
}

func dkimIdentifierAligned(identifier string, allowedETLD1 map[string]struct{}) bool {
	if len(allowedETLD1) == 0 {
		return true
	}
	idETLD1 := extractDomainETLD1(identifier)
	if idETLD1 == "" {
		return false
	}
	_, ok := allowedETLD1[idETLD1]
	return ok
}

func hasOneClickUnsubscribePost(header string) bool {
	for _, seg := range strings.Split(header, ";") {
		kv := strings.SplitN(seg, "=", 2)
		if len(kv) != 2 {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(kv[0]), "List-Unsubscribe") &&
			strings.EqualFold(strings.TrimSpace(kv[1]), "One-Click") {
			return true
		}
	}
	return false
}

func validateUnsubscribeURLBasic(u *url.URL) error {
	if u == nil {
		return errors.New("退订目标地址为空")
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return errors.New("一键退订仅允许 https:// 目标")
	}
	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return errors.New("退订目标缺少有效主机名")
	}
	if u.User != nil {
		return errors.New("退订目标不允许内嵌账号密码")
	}
	if strings.HasSuffix(u.Host, ":") {
		return errors.New("退订目标端口格式无效")
	}
	if port := u.Port(); port != "" && port != "443" {
		return fmt.Errorf("一键退订仅允许 443 端口（拒绝端口 %s）", port)
	}
	return nil
}

func isLiteralIPHost(host string) bool {
	h := strings.TrimSpace(host)
	if h == "" {
		return false
	}
	if _, err := netip.ParseAddr(h); err == nil {
		return true
	}
	return net.ParseIP(strings.Trim(h, "[]")) != nil
}

// ParseRFC8058OneClickURL 校验 List-Unsubscribe-Post 是否声明 One-Click，并从 List-Unsubscribe 中挑选首个 https:// 链接。
func ParseRFC8058OneClickURL(listUnsubHeader, listUnsubPostHeader string) (string, error) {
	if !hasOneClickUnsubscribePost(listUnsubPostHeader) {
		return "", errors.New("该邮件未声明 RFC 8058 List-Unsubscribe=One-Click")
	}
	matches := reAngleBracketURI.FindAllStringSubmatch(listUnsubHeader, -1)
	for _, m := range matches {
		raw := strings.TrimSpace(m[1])
		if !strings.HasPrefix(strings.ToLower(raw), "https://") {
			continue
		}
		u, err := url.Parse(raw)
		if err != nil || u == nil {
			return "", errors.New("List-Unsubscribe 中的 https:// 链接格式无效")
		}
		if err := validateUnsubscribeURLBasic(u); err != nil {
			return "", err
		}
		return raw, nil
	}
	return "", errors.New("List-Unsubscribe 中未找到可用的 https:// 退订链接")
}

func validateUnsubscribeHop(ctx context.Context, u *url.URL, origETLD1 string, guardian *ssrf.Guardian) (netip.AddrPort, error) {
	if guardian == nil {
		return netip.AddrPort{}, errors.New("缺少 SSRF 安全守护器")
	}
	if err := validateUnsubscribeURLBasic(u); err != nil {
		return netip.AddrPort{}, err
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if isLiteralIPHost(host) {
		return netip.AddrPort{}, errors.New("拒绝字面量 IP 作为退订目标")
	}
	hopETLD1, err := publicsuffix.EffectiveTLDPlusOne(host)
	if err != nil || hopETLD1 == "" {
		return netip.AddrPort{}, errors.New("无法解析退订目标的可注册主域")
	}
	if !strings.EqualFold(hopETLD1, origETLD1) {
		return netip.AddrPort{}, fmt.Errorf("拒绝跨注册主域退订跳转（%s ≠ %s）", hopETLD1, origETLD1)
	}
	ips, err := UnsubscribeLookupNetIP(ctx, host)
	if err != nil {
		return netip.AddrPort{}, fmt.Errorf("解析退订目标主机失败: %w", err)
	}
	if len(ips) == 0 {
		return netip.AddrPort{}, errors.New("退订目标主机未解析到任何 IP")
	}
	var first netip.AddrPort
	for _, ip := range ips {
		if !ip.IsValid() {
			return netip.AddrPort{}, errors.New("退订目标解析到无效 IP")
		}
		ap := netip.AddrPortFrom(ip.Unmap(), 443)
		if err := guardian.SafeAddrPort(ap); err != nil {
			return netip.AddrPort{}, fmt.Errorf("退订目标 IP 被 SSRF 安全策略拒绝: %w", err)
		}
		if !first.IsValid() {
			first = ap
		}
	}
	return first, nil
}

// ExecuteOneClickUnsubscribe 按 RFC 8058 向 List-Unsubscribe 目标发送 POST List-Unsubscribe=One-Click。
func ExecuteOneClickUnsubscribe(ctx context.Context, targetURL string, proxyURL string) (statusCode int, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	rawTarget := strings.TrimSpace(targetURL)
	initU, err := url.Parse(rawTarget)
	if err != nil || initU == nil {
		return 0, errors.New("退订目标地址无效")
	}
	if err := validateUnsubscribeURLBasic(initU); err != nil {
		return 0, err
	}
	initHost := strings.ToLower(strings.TrimSpace(initU.Hostname()))
	if isLiteralIPHost(initHost) {
		return 0, errors.New("拒绝字面量 IP 作为退订目标")
	}
	origETLD1, err := publicsuffix.EffectiveTLDPlusOne(initHost)
	if err != nil || origETLD1 == "" {
		return 0, errors.New("无法提取退订目标的可注册主域")
	}

	guardian := ssrf.New(
		ssrf.WithPorts(443),
		ssrf.WithDeniedV4Prefixes(netip.MustParsePrefix("100.100.100.200/32")),
		ssrf.WithDeniedV6Prefixes(netip.MustParsePrefix("64:ff9b::/96")),
	)
	firstAP, err := validateUnsubscribeHop(ctx, initU, origETLD1, guardian)
	if err != nil {
		return 0, err
	}

	proxyURL = strings.TrimSpace(proxyURL)
	if proxyURL != "" {
		if proxyURL == MissingCustomProxySentinel || proxyURL == InvalidCustomProxySentinel || strings.HasPrefix(strings.ToLower(proxyURL), "invalid://") {
			return 0, errors.New("账号代理配置无效，拒绝回退直连执行退订")
		}
		if _, pErr := httputil.ValidateProxyURL(proxyURL); pErr != nil {
			return 0, fmt.Errorf("退订请求代理地址无效: %w", pErr)
		}
	}

	var pinnedMu sync.Mutex
	pinnedByHost := map[string]netip.AddrPort{initHost: firstAP}
	resolvePinned := func(host string) (netip.AddrPort, error) {
		h := strings.ToLower(strings.Trim(host, "[]"))
		pinnedMu.Lock()
		ap, ok := pinnedByHost[h]
		pinnedMu.Unlock()
		if !ok || !ap.IsValid() {
			return netip.AddrPort{}, fmt.Errorf("目标主机 %s 未通过退订预检", host)
		}
		if safeErr := guardian.SafeAddrPort(ap); safeErr != nil {
			return netip.AddrPort{}, safeErr
		}
		return ap, nil
	}

	var rt http.RoundTripper
	if UnsubscribeTransportFactory != nil {
		rawDialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 15 * time.Second, Control: guardian.Safe}
		directDial := func(dialCtx context.Context, network, addr string) (net.Conn, error) {
			h := addr
			if host, _, splitErr := net.SplitHostPort(addr); splitErr == nil {
				h = host
			}
			ap, rErr := resolvePinned(h)
			if rErr != nil {
				return nil, rErr
			}
			return rawDialer.DialContext(dialCtx, network, ap.String())
		}
		rt, err = UnsubscribeTransportFactory(proxyURL, directDial)
	} else {
		// 直连与代理双模式均在连接层钉死预验证公网 IP:443 并本机完成 TLS SNI 校验，根除代理侧二次 DNS 解析 Rebinding
		rt, err = httputil.NewPinnedPublicTransport(proxyURL, resolvePinned, guardian.Safe)
	}
	if err != nil {
		return 0, fmt.Errorf("初始化退订请求传输失败: %w", err)
	}

	reqCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()

	const oneClickBody = "List-Unsubscribe=One-Click"
	client := &http.Client{
		Transport: rt,
		Timeout:   12 * time.Second,
	}
	defer client.CloseIdleConnections()
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > 3 {
			return errors.New("一键退订重定向次数超过上限 (3)")
		}
		if req == nil || req.URL == nil {
			return errors.New("非法退订重定向目标")
		}
		ap, vErr := validateUnsubscribeHop(req.Context(), req.URL, origETLD1, guardian)
		if vErr != nil {
			return fmt.Errorf("拒绝退订重定向: %w", vErr)
		}
		pinnedMu.Lock()
		pinnedByHost[strings.ToLower(strings.TrimSpace(req.URL.Hostname()))] = ap
		pinnedMu.Unlock()
		// 无论 301/302/303 或 307/308，统一以受控 POST 重发 One-Click 表单，剥离任何敏感头
		req.Method = http.MethodPost
		req.Body = io.NopCloser(strings.NewReader(oneClickBody))
		req.ContentLength = int64(len(oneClickBody))
		req.GetBody = func() (io.ReadCloser, error) {
			return io.NopCloser(strings.NewReader(oneClickBody)), nil
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Del("Cookie")
		req.Header.Del("Referer")
		req.Header.Del("Authorization")
		req.Host = ""
		return nil
	}

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, initU.String(), strings.NewReader(oneClickBody))
	if err != nil {
		return 0, fmt.Errorf("构造退订请求失败: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", "MailLite-Unsubscribe/1.0")

	resp, err := client.Do(req)
	if err != nil {
		return 0, fmt.Errorf("一键退订请求失败: %w", err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return resp.StatusCode, fmt.Errorf("退订服务返回异常状态码 HTTP %d", resp.StatusCode)
	}
	return resp.StatusCode, nil
}
