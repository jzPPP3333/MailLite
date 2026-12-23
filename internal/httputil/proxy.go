package httputil

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"syscall"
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
		IdleConnTimeout:       30 * time.Second,
		MaxIdleConns:          16,
		MaxIdleConnsPerHost:   4,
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
	// 该构造器服务于短生命周期请求：关闭 Keep-Alive 并兜底空闲超时，
	// 避免一次性 Transport 把空闲连接与读协程长期滞留在进程内（Go 中 IdleConnTimeout==0 表示永不过期）
	tr.DisableKeepAlives = true
	if tr.IdleConnTimeout <= 0 {
		tr.IdleConnTimeout = 10 * time.Second
	}
	return &http.Client{
		Transport: tr,
		Timeout:   timeout,
	}, nil
}

type bufferedConn struct {
	net.Conn
	r io.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) {
	return c.r.Read(p)
}

func dialViaProxyPinnedAddr(ctx context.Context, proxyURL *url.URL, pinnedAddr string) (net.Conn, error) {
	baseDialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 15 * time.Second,
	}
	switch proxyURL.Scheme {
	case "socks5", "socks5h":
		var auth *proxy.Auth
		if proxyURL.User != nil {
			pwd, _ := proxyURL.User.Password()
			auth = &proxy.Auth{
				User:     proxyURL.User.Username(),
				Password: pwd,
			}
		}
		sd, err := proxy.SOCKS5("tcp", proxyURL.Host, auth, baseDialer)
		if err != nil {
			return nil, fmt.Errorf("初始化 SOCKS5 代理失败: %w", err)
		}
		// pinnedAddr 为字面量 IP:Port，x/net/proxy 发送 ATYP=0x01/0x04 纯 IP 帧，代理端零 DNS 解析
		if cd, ok := sd.(proxy.ContextDialer); ok {
			return cd.DialContext(ctx, "tcp", pinnedAddr)
		}
		return sd.Dial("tcp", pinnedAddr)

	case "http", "https":
		rawConn, err := baseDialer.DialContext(ctx, "tcp", proxyURL.Host)
		if err != nil {
			return nil, fmt.Errorf("连接 HTTP 代理失败: %w", err)
		}
		conn := rawConn
		if proxyURL.Scheme == "https" {
			tlsProxy := tls.Client(rawConn, &tls.Config{
				ServerName: proxyURL.Hostname(),
				MinVersion: tls.VersionTLS12,
			})
			if err := tlsProxy.HandshakeContext(ctx); err != nil {
				_ = rawConn.Close()
				return nil, fmt.Errorf("HTTPS 代理 TLS 握手失败: %w", err)
			}
			conn = tlsProxy
		}
		if deadline, ok := ctx.Deadline(); ok {
			_ = conn.SetDeadline(deadline)
		} else {
			_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
		}
		var reqBuf strings.Builder
		reqBuf.WriteString("CONNECT ")
		reqBuf.WriteString(pinnedAddr)
		reqBuf.WriteString(" HTTP/1.1\r\nHost: ")
		reqBuf.WriteString(pinnedAddr)
		reqBuf.WriteString("\r\n")
		if proxyURL.User != nil {
			pwd, _ := proxyURL.User.Password()
			cred := base64.StdEncoding.EncodeToString([]byte(proxyURL.User.Username() + ":" + pwd))
			reqBuf.WriteString("Proxy-Authorization: Basic ")
			reqBuf.WriteString(cred)
			reqBuf.WriteString("\r\n")
		}
		reqBuf.WriteString("\r\n")
		if _, err := io.WriteString(conn, reqBuf.String()); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("发送代理 CONNECT 失败: %w", err)
		}
		br := bufio.NewReader(conn)
		resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
		if err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("读取代理 CONNECT 响应失败: %w", err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			_ = conn.Close()
			return nil, fmt.Errorf("代理拒绝 CONNECT 隧道: HTTP %d", resp.StatusCode)
		}
		_ = conn.SetDeadline(time.Time{})
		if br.Buffered() > 0 {
			return &bufferedConn{Conn: conn, r: io.MultiReader(io.LimitReader(br, int64(br.Buffered())), conn)}, nil
		}
		return conn, nil
	default:
		return nil, fmt.Errorf("不支持的代理协议: %s", proxyURL.Scheme)
	}
}

type connClosingBody struct {
	io.ReadCloser
	conn net.Conn
}

func (b *connClosingBody) Close() error {
	err := b.ReadCloser.Close()
	_ = b.conn.Close()
	return err
}

type pinnedHTTPProxyRoundTripper struct {
	base          *http.Transport
	proxyURL      *url.URL
	resolvePinned func(host string) (netip.AddrPort, error)
}

// CloseIdleConnections 让 http.Client.CloseIdleConnections 能穿透到内层 Transport 清理空闲连接
func (p *pinnedHTTPProxyRoundTripper) CloseIdleConnections() {
	if p != nil && p.base != nil {
		p.base.CloseIdleConnections()
	}
}

func (p *pinnedHTTPProxyRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	if req == nil || req.URL == nil || !strings.EqualFold(req.URL.Scheme, "http") {
		return p.base.RoundTrip(req)
	}
	origHost := req.URL.Hostname()
	if origHost == "" {
		return nil, fmt.Errorf("明文 HTTP 请求缺少主机名")
	}
	ap, err := p.resolvePinned(origHost)
	if err != nil || !ap.IsValid() {
		return nil, fmt.Errorf("目标主机未通过公网 IP 预检: %w", err)
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 15 * time.Second}
	rawConn, err := dialer.DialContext(req.Context(), "tcp", p.proxyURL.Host)
	if err != nil {
		return nil, fmt.Errorf("连接 HTTP 代理失败: %w", err)
	}
	conn := rawConn
	if p.proxyURL.Scheme == "https" {
		tlsProxy := tls.Client(rawConn, &tls.Config{
			ServerName: p.proxyURL.Hostname(),
			MinVersion: tls.VersionTLS12,
		})
		if hErr := tlsProxy.HandshakeContext(req.Context()); hErr != nil {
			_ = rawConn.Close()
			return nil, fmt.Errorf("HTTPS 代理 TLS 握手失败: %w", hErr)
		}
		conn = tlsProxy
	}
	if deadline, ok := req.Context().Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(15 * time.Second))
	}

	// Host 头必须保留原始虚拟主机名与非默认端口（req.URL.Host 含 :Port），不能只写 Hostname() 丢掉非 80 端口
	hostHeader := strings.TrimSpace(req.Host)
	if hostHeader == "" {
		hostHeader = req.URL.Host
	}
	if hostHeader == "" {
		hostHeader = origHost
	}
	if strings.ContainsAny(hostHeader, "\r\n\t ") {
		_ = conn.Close()
		return nil, fmt.Errorf("非法 Host 请求头")
	}

	// 请求体：已知长度直接流式透传并补 Content-Length；长度未知时先完整读入内存再显式声明字节数，
	// 不能像旧实现那样只写请求头而丢弃 req.Body（否则经 HTTP 代理的 POST/OAuth/推送请求全部丢载荷）
	var bodyBytes []byte
	hasStreamBody := false
	if req.Body != nil && req.Body != http.NoBody {
		if req.ContentLength > 0 {
			hasStreamBody = true
		} else {
			buf, bErr := io.ReadAll(io.LimitReader(req.Body, 8<<20))
			if bErr != nil {
				_ = conn.Close()
				return nil, bErr
			}
			bodyBytes = buf
		}
	}

	// RFC 9112 absolute-form：Request-Line 固定使用预验证字面量公网 IP:Port 消除代理端二次 DNS 解析，Host 头保留原始虚拟主机名与端口
	var wire strings.Builder
	method := req.Method
	if method == "" {
		method = http.MethodGet
	}
	wire.WriteString(method)
	wire.WriteString(" http://")
	wire.WriteString(ap.String())
	wire.WriteString(req.URL.RequestURI())
	wire.WriteString(" HTTP/1.1\r\nHost: ")
	wire.WriteString(hostHeader)
	wire.WriteString("\r\nConnection: close\r\n")
	if hasStreamBody {
		wire.WriteString("Content-Length: ")
		wire.WriteString(strconv.FormatInt(req.ContentLength, 10))
		wire.WriteString("\r\n")
	} else if bodyBytes != nil {
		wire.WriteString("Content-Length: ")
		wire.WriteString(strconv.Itoa(len(bodyBytes)))
		wire.WriteString("\r\n")
	}
	if p.proxyURL.User != nil {
		pwd, _ := p.proxyURL.User.Password()
		cred := base64.StdEncoding.EncodeToString([]byte(p.proxyURL.User.Username() + ":" + pwd))
		wire.WriteString("Proxy-Authorization: Basic ")
		wire.WriteString(cred)
		wire.WriteString("\r\n")
	}
	for k, vals := range req.Header {
		if strings.EqualFold(k, "Host") || strings.EqualFold(k, "Connection") || strings.EqualFold(k, "Proxy-Authorization") ||
			strings.EqualFold(k, "Content-Length") || strings.EqualFold(k, "Transfer-Encoding") {
			continue
		}
		for _, v := range vals {
			if strings.ContainsAny(k+v, "\r\n") {
				continue
			}
			wire.WriteString(k)
			wire.WriteString(": ")
			wire.WriteString(v)
			wire.WriteString("\r\n")
		}
	}
	wire.WriteString("\r\n")
	if _, wErr := io.WriteString(conn, wire.String()); wErr != nil {
		_ = conn.Close()
		return nil, wErr
	}
	if hasStreamBody {
		if _, cErr := io.CopyN(conn, req.Body, req.ContentLength); cErr != nil {
			_ = conn.Close()
			return nil, cErr
		}
	} else if bodyBytes != nil {
		if _, cErr := conn.Write(bodyBytes); cErr != nil {
			_ = conn.Close()
			return nil, cErr
		}
	}
	if req.Body != nil && req.Body != http.NoBody {
		_ = req.Body.Close()
	}
	resp, rErr := http.ReadResponse(bufio.NewReader(conn), req)
	if rErr != nil {
		_ = conn.Close()
		return nil, rErr
	}
	resp.Body = &connClosingBody{ReadCloser: resp.Body, conn: conn}
	return resp, nil
}

// NewPinnedPublicTransport 构造在直连与代理双模式下均强制锁定预验证公网 IP:Port 的安全传输层：
//   - 直连模式（proxyRaw == ""）：显式禁用环境变量代理（Proxy = nil），拨号至 resolvePinned 返回的公网 IP:Port 并附加内核级 Control 校验；
//   - 代理模式（HTTP/HTTPS/SOCKS5）：HTTPS 通过 CONNECT/SOCKS5 直接隧道连接字面量公网 IP:Port 并在本机完成原始主机名 TLS SNI 校验；
//     明文 HTTP 经 HTTP/HTTPS 代理时以字面量公网 IP:80 构造 absolute-form Request-URI 并保留原始 Host 头，彻底消除代理侧二次 DNS 解析引发的 DNS Rebinding。
func NewPinnedPublicTransport(
	proxyRaw string,
	resolvePinned func(host string) (netip.AddrPort, error),
	directControl func(network, address string, c syscall.RawConn) error,
) (http.RoundTripper, error) {
	u, err := NormalizeProxyURL(proxyRaw)
	if err != nil {
		return nil, err
	}

	extractHost := func(addr string) string {
		if h, _, splitErr := net.SplitHostPort(addr); splitErr == nil {
			return strings.Trim(h, "[]")
		}
		return strings.Trim(addr, "[]")
	}

	if u == nil {
		rawDialer := &net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 15 * time.Second,
			Control:   directControl,
		}
		return &http.Transport{
			Proxy:                 nil, // 显式禁用环境变量代理，防止 direct 绕过本地 Control 守护
			TLSHandshakeTimeout:   10 * time.Second,
			ResponseHeaderTimeout: 15 * time.Second,
			DisableKeepAlives:     true,
			IdleConnTimeout:       10 * time.Second,
			DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
				ap, rErr := resolvePinned(extractHost(addr))
				if rErr != nil || !ap.IsValid() {
					return nil, fmt.Errorf("目标主机未通过公网 IP 预检: %w", rErr)
				}
				return rawDialer.DialContext(ctx, network, ap.String())
			},
		}, nil
	}

	tr := &http.Transport{
		Proxy:                 nil,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
		DisableKeepAlives:     true,
		IdleConnTimeout:       10 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			ap, rErr := resolvePinned(extractHost(addr))
			if rErr != nil || !ap.IsValid() {
				return nil, fmt.Errorf("目标主机未通过公网 IP 预检: %w", rErr)
			}
			return dialViaProxyPinnedAddr(ctx, u, ap.String())
		},
		DialTLSContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			origHost := extractHost(addr)
			ap, rErr := resolvePinned(origHost)
			if rErr != nil || !ap.IsValid() {
				return nil, fmt.Errorf("目标主机未通过公网 IP 预检: %w", rErr)
			}
			tunnelConn, dErr := dialViaProxyPinnedAddr(ctx, u, ap.String())
			if dErr != nil {
				return nil, dErr
			}
			tlsConn := tls.Client(tunnelConn, &tls.Config{
				ServerName: origHost,
				MinVersion: tls.VersionTLS12,
			})
			if hErr := tlsConn.HandshakeContext(ctx); hErr != nil {
				_ = tunnelConn.Close()
				return nil, hErr
			}
			return tlsConn, nil
		},
	}
	if u.Scheme == "http" || u.Scheme == "https" {
		return &pinnedHTTPProxyRoundTripper{
			base:          tr,
			proxyURL:      u,
			resolvePinned: resolvePinned,
		}, nil
	}
	return tr, nil
}
