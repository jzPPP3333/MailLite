package httputil

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/proxy"
)

// DialContextFunc 定义底层 TCP 连接拨号函数签名
type DialContextFunc func(ctx context.Context, network, addr string) (net.Conn, error)

// ValidateProxyURL 校验并规范化代理地址（纯标准库解析逻辑，兼容 Lite 与 Full）：
//   - 空串或纯空白返回 ("", nil)
//   - 拒绝包含空白字符（空格/Tab/换行）的输入
//   - 无协议头时自动补全 "http://"，并拦截非端口协议前缀（如 ftp:... / javascript:... / file:...）
//   - 兼容静态住宅代理商常见的四段导出格式 host:port:user:pass（及 scheme://host:port:user:pass）
//   - 仅允许 http / https / socks5 / socks5h 协议，且必须包含有效主机名与 1~65535 端口号
func ValidateProxyURL(raw string) (string, error) {
	u, err := parseAndValidateProxyURL(raw)
	if err != nil {
		return "", err
	}
	if u == nil {
		return "", nil
	}
	return u.String(), nil
}

// NormalizeProxyURL 规范化用户输入的代理地址：
//   - 空字符串返回 (nil, nil)
//   - 省略协议头（如 "127.0.0.1:7890"、"[::1]:7890" 或 "1.2.3.4:1080:user:pass"）自动补全 "http://"
//   - 仅放行 http / https / socks5 / socks5h 四类代理协议并强制校验有效主机名与端口号
func NormalizeProxyURL(raw string) (*url.URL, error) {
	return parseAndValidateProxyURL(raw)
}

func parseAndValidateProxyURL(raw string) (*url.URL, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, nil
	}
	if strings.ContainsAny(s, " \t\r\n") {
		return nil, fmt.Errorf("代理地址包含非法空白字符")
	}

	scheme := "http"
	rest := s
	hasExplicitScheme := false

	if idx := strings.Index(s, "://"); idx >= 0 {
		firstDelim := strings.IndexAny(s, "/?#")
		if firstDelim < 0 || idx < firstDelim {
			if idx == 0 {
				return nil, fmt.Errorf("无效的代理地址 %q", raw)
			}
			hasExplicitScheme = true
			rawScheme := s[:idx]
			scheme = strings.ToLower(strings.TrimSpace(rawScheme))
			switch scheme {
			case "http", "https", "socks5", "socks5h":
			default:
				return nil, fmt.Errorf("不支持的代理协议 %q（仅支持 http/https/socks5/socks5h）", rawScheme)
			}
			rest = s[idx+3:]
		}
	}

	var u *url.URL
	if fourSegURL, ok := tryParseFourSegmentProxy(scheme, rest); ok {
		u = fourSegURL
	} else {
		parseTarget := s
		if !hasExplicitScheme {
			if hasNonPortSchemePrefix(s) {
				return nil, fmt.Errorf("不支持的代理协议格式: %q（仅支持 http/https/socks5/socks5h）", raw)
			}
			parseTarget = "http://" + s
		}
		parsed, err := url.Parse(parseTarget)
		if err != nil {
			return nil, fmt.Errorf("无效的代理地址 %q: %w", raw, err)
		}
		u = parsed
	}

	scheme = strings.ToLower(strings.TrimSpace(u.Scheme))
	switch scheme {
	case "http", "https", "socks5", "socks5h":
	default:
		return nil, fmt.Errorf("不支持的代理协议 %q（仅支持 http/https/socks5/socks5h）", u.Scheme)
	}
	if strings.TrimSpace(u.Host) == "" || strings.TrimSpace(u.Hostname()) == "" {
		return nil, fmt.Errorf("代理地址 %q 缺少有效主机名", raw)
	}
	portStr := u.Port()
	if portStr == "" || strings.HasSuffix(u.Host, ":") {
		return nil, fmt.Errorf("代理地址缺少端口号（示例：http://127.0.0.1:7890 或 socks5://1.2.3.4:1080）")
	}
	p, pErr := strconv.Atoi(portStr)
	if pErr != nil || p <= 0 || p > 65535 {
		return nil, fmt.Errorf("代理地址 %q 端口号超出有效范围 (1-65535)", raw)
	}
	u.Scheme = scheme
	return u, nil
}

// tryParseFourSegmentProxy 识别静态住宅 IP 代理商常见四段格式 host:port:user:pass（非 IPv6 方括号主机、不含 @、port 为 1~65535 纯数字）
func tryParseFourSegmentProxy(scheme, rest string) (*url.URL, bool) {
	if rest == "" || strings.HasPrefix(rest, "[") || strings.Contains(rest, "@") {
		return nil, false
	}
	parts := strings.Split(rest, ":")
	if len(parts) != 4 {
		return nil, false
	}
	hostPart, portPart, userPart, passPart := parts[0], parts[1], parts[2], parts[3]
	if hostPart == "" || strings.ContainsAny(hostPart, "/?#") || portPart == "" || userPart == "" || passPart == "" {
		return nil, false
	}
	for i := 0; i < len(portPart); i++ {
		if portPart[i] < '0' || portPart[i] > '9' {
			return nil, false
		}
	}
	p, err := strconv.Atoi(portPart)
	if err != nil || p <= 0 || p > 65535 {
		return nil, false
	}
	hostPort := net.JoinHostPort(hostPart, strconv.Itoa(p))
	if _, err := url.Parse(scheme + "://" + hostPort); err != nil {
		return nil, false
	}
	return &url.URL{
		Scheme: scheme,
		User:   url.UserPassword(userPart, passPart),
		Host:   hostPort,
	}, true
}

// hasNonPortSchemePrefix 拦截形如 "ftp:127.0.0.1"、"javascript:alert(1)" 或 "file:/tmp/sock" 的非 host:port 无双斜杠协议串
func hasNonPortSchemePrefix(s string) bool {
	if strings.HasPrefix(s, "[") {
		return false
	}
	slashIdx := strings.IndexByte(s, '/')
	head := s
	if slashIdx >= 0 {
		head = s[:slashIdx]
	}
	if strings.Contains(head, "@") {
		return false
	}
	colonIdx := strings.IndexByte(head, ':')
	if colonIdx <= 0 {
		return false
	}
	portPart := head[colonIdx+1:]
	if portPart == "" {
		return true
	}
	for i := 0; i < len(portPart); i++ {
		if portPart[i] < '0' || portPart[i] > '9' {
			return true
		}
	}
	return false
}

// NewProxyTransport 构造支持环境变量代理、显式 HTTP(S) 代理及带可选认证 SOCKS5 代理的 *http.Transport。
// 当 proxyRaw 为空时启用 http.ProxyFromEnvironment，并使用可选的 directDialer（传 nil 时使用默认超时 net.Dialer）。
func NewProxyTransport(proxyRaw string, directDialer DialContextFunc) (*http.Transport, error) {
	baseDialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	dialDirect := DialContextFunc(baseDialer.DialContext)
	if directDialer != nil {
		dialDirect = directDialer
	}

	u, err := NormalizeProxyURL(proxyRaw)
	if err != nil {
		return nil, err
	}

	tr := &http.Transport{
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
	}

	if u == nil {
		tr.Proxy = http.ProxyFromEnvironment
		tr.DialContext = dialDirect
		return tr, nil
	}

	switch u.Scheme {
	case "http", "https":
		tr.Proxy = http.ProxyURL(u)
		tr.DialContext = baseDialer.DialContext
	case "socks5", "socks5h":
		var auth *proxy.Auth
		if u.User != nil {
			pwd, _ := u.User.Password()
			auth = &proxy.Auth{
				User:     u.User.Username(),
				Password: pwd,
			}
		}
		sd, err := proxy.SOCKS5("tcp", u.Host, auth, baseDialer)
		if err != nil {
			return nil, fmt.Errorf("初始化 SOCKS5 代理失败: %w", err)
		}
		if cd, ok := sd.(proxy.ContextDialer); ok {
			tr.DialContext = cd.DialContext
		} else {
			tr.DialContext = func(_ context.Context, network, addr string) (net.Conn, error) {
				return sd.Dial(network, addr)
			}
		}
	}

	return tr, nil
}

// NewProxyClient 基于统一代理 Transport 构造指定超时时间的 *http.Client
func NewProxyClient(proxyRaw string, timeout time.Duration, directDialer DialContextFunc) (*http.Client, error) {
	tr, err := NewProxyTransport(proxyRaw, directDialer)
	if err != nil {
		return nil, err
	}
	return &http.Client{
		Transport: tr,
		Timeout:   timeout,
	}, nil
}
