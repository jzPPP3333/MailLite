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

// UnsubscribeTransportFactory 仅供测试注入自定义传输层（保持 CheckRedirect 与 SSRF 预检逻辑不变）。
var UnsubscribeTransportFactory func(proxyURL string, directDial func(context.Context, string, string) (net.Conn, error)) (http.RoundTripper, error)

var reAngleBracketURI = regexp.MustCompile(`(?s)<([^<>]+)>`)

// ExtractTrustedDKIMStatus 使用 go-msgauth/authres 解析栈顶首条非空 Authentication-Results 头，
// 仅信任栈顶结果，防止攻击者伪造第二条第 Authentication-Results 头绕过。
func ExtractTrustedDKIMStatus(authResultsHeaders []string, rawMessage []byte) string {
	top := ""
	for _, h := range authResultsHeaders {
		if s := strings.TrimSpace(h); s != "" {
			top = s
			break
		}
	}
	if top == "" {
		// 栈顶无 Authentication-Results 时不盲目信任正文/原始字节中的裸字符串，交由上层零信任策略处理
		return ""
	}
	_, results, err := authres.Parse(top)
	if err != nil {
		return ""
	}
	sawFail := false
	for _, r := range results {
		dk, ok := r.(*authres.DKIMResult)
		if !ok {
			continue
		}
		switch dk.Value {
		case authres.ResultPass:
			return "pass"
		case authres.ResultFail, authres.ResultPermError, authres.ResultTempError:
			sawFail = true
		}
	}
	if sawFail {
		return "fail"
	}
	return ""
}

// VerifyRawMessageDKIM 使用 go-msgauth/dkim 对完整 RFC822 原始邮件执行二次 DKIM 验签。
func VerifyRawMessageDKIM(rawMessage []byte) string {
	if len(bytes.TrimSpace(rawMessage)) == 0 {
		return ""
	}
	verifs, err := dkim.Verify(bytes.NewReader(rawMessage))
	if err != nil || len(verifs) == 0 {
		if err != nil {
			return ""
		}
		return ""
	}
	passed := false
	for _, v := range verifs {
		if v == nil {
			continue
		}
		if v.Err != nil {
			return "fail"
		}
		passed = true
	}
	if passed {
		return "pass"
	}
	return ""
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
	rawDialer := &net.Dialer{
		Timeout:   8 * time.Second,
		KeepAlive: 15 * time.Second,
		Control:   guardian.Safe,
	}
	directDial := func(dialCtx context.Context, network, addr string) (net.Conn, error) {
		host, _, splitErr := net.SplitHostPort(addr)
		if splitErr != nil {
			host = addr
		}
		h := strings.ToLower(strings.Trim(host, "[]"))
		pinnedMu.Lock()
		ap, ok := pinnedByHost[h]
		pinnedMu.Unlock()
		if !ok || !ap.IsValid() {
			return nil, fmt.Errorf("目标主机 %s 未通过退订预检", host)
		}
		if safeErr := guardian.SafeAddrPort(ap); safeErr != nil {
			return nil, safeErr
		}
		return rawDialer.DialContext(dialCtx, network, ap.String())
	}

	var rt http.RoundTripper
	if UnsubscribeTransportFactory != nil {
		rt, err = UnsubscribeTransportFactory(proxyURL, directDial)
	} else if proxyURL == "" {
		rt, err = httputil.NewProxyTransport("", directDial)
	} else {
		rt, err = httputil.NewProxyTransport(proxyURL, nil)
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