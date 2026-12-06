package httputil

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/proxy"
)

// DialContextFunc 定义底层 TCP 连接拨号函数签名
type DialContextFunc func(ctx context.Context, network, addr string) (net.Conn, error)

// NormalizeProxyURL 规范化用户输入的代理地址：
//   - 空字符串返回 (nil, nil)
//   - 省略协议头（如 "127.0.0.1:7890" 或 "[::1]:7890"）自动补全 "http://"
//   - 仅放行 http / https / socks5 / socks5h 四类代理协议并校验有效主机名
func NormalizeProxyURL(raw string) (*url.URL, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, nil
	}
	if !strings.Contains(s, "://") {
		if hasNonPortSchemePrefix(s) {
			return nil, fmt.Errorf("不支持的代理协议格式: %q", s)
		}
		s = "http://" + s
	}
	u, err := url.Parse(s)
	if err != nil {
		return nil, fmt.Errorf("无效的代理地址 %q: %w", raw, err)
	}
	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	switch scheme {
	case "http", "https", "socks5", "socks5h":
	default:
		return nil, fmt.Errorf("不支持的代理协议 %q（仅支持 http/https/socks5/socks5h）", u.Scheme)
	}
	if strings.TrimSpace(u.Host) == "" || strings.TrimSpace(u.Hostname()) == "" || strings.HasSuffix(u.Host, ":") {
		return nil, fmt.Errorf("代理地址 %q 缺少有效主机名或端口", raw)
	}
	u.Scheme = scheme
	return u, nil
}

// hasNonPortSchemePrefix 拦截形如 "ftp:127.0.0.1" 或 "file:/tmp/sock" 的非 host:port 无双斜杠协议串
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
