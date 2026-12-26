package mail

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2/imapclient"
	"golang.org/x/net/proxy"

	"mailbox-hub/internal/httputil"
	"mailbox-hub/internal/obs"
)

// MissingCustomProxySentinel 表示账号已设为单独指定代理但未配置代理地址的阻断哨兵，严禁静默退化为本机直连
const MissingCustomProxySentinel = "invalid://missing-custom-proxy"

// InvalidCustomProxySentinel 表示账号已设为单独指定代理但代理地址格式非法的阻断哨兵，严禁静默退化为本机直连
const InvalidCustomProxySentinel = "invalid://invalid-custom-proxy"

// testHTTPSProxyRootCAs 仅供同包单测注入本地自签 HTTPS 代理根证书池，生产运行态恒为 nil（使用系统根证书池）
var testHTTPSProxyRootCAs *x509.CertPool

// testIMAPTLSRootCAs 仅供同包单测注入本地自签 IMAP TLS 测试证书池，生产运行态恒为 nil
var testIMAPTLSRootCAs *x509.CertPool

// SetIMAPTLSRootCAsForTest 仅供跨包自动化测试注入本地自签 IMAP TLS 测试根证书池，返回恢复函数
func SetIMAPTLSRootCAsForTest(pool *x509.CertPool) func() {
	prev := testIMAPTLSRootCAs
	testIMAPTLSRootCAs = pool
	return func() {
		testIMAPTLSRootCAs = prev
	}
}

// bufferedConn 保证 HTTP CONNECT 握手期间 bufio.Reader 预读的字节不丢失
type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) {
	return c.r.Read(p)
}

// NormalizeProxyURL 规范化用户输入的代理地址（如填 127.0.0.1:7890 或 host:port:user:pass 自动转为标准代理 URL）
func NormalizeProxyURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if norm, err := ValidateProxyURL(s); err == nil {
		return norm
	}
	if !strings.Contains(s, "://") {
		s = "http://" + s
	}
	return s
}

// ValidateProxyURL 校验并规范化代理地址，仅放行空串或合法的 http/https/socks5/socks5h 代理格式（复用 httputil 纯标准库逻辑）
func ValidateProxyURL(raw string) (string, error) {
	return httputil.ValidateProxyURL(raw)
}

// RedactProxyURL 对含账号密码的代理地址进行密码脱敏展示
func RedactProxyURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || s == MissingCustomProxySentinel || s == InvalidCustomProxySentinel {
		return s
	}
	if norm, err := ValidateProxyURL(s); err == nil && norm != "" {
		if u, pErr := url.Parse(norm); pErr == nil && u.User != nil {
			return u.Redacted()
		}
		return norm
	}
	if u, err := url.Parse(s); err == nil && u.User != nil {
		return u.Redacted()
	}
	return s
}

// ResolveEffectiveProxy 按账号代理策略（direct / custom / auto_proxy）计算本次连接使用的代理地址。
// 当 proxyMode == "custom" 时严格执行 Fail-Closed：空配置或非法格式均返回阻断哨兵，绝不返回空串触发本机直连。
func ResolveEffectiveProxy(proxyMode, customProxy, globalProxy string) string {
	switch strings.ToLower(strings.TrimSpace(proxyMode)) {
	case "direct":
		return ""
	case "custom":
		trimmed := strings.TrimSpace(customProxy)
		if trimmed == "" {
			return MissingCustomProxySentinel
		}
		norm, err := ValidateProxyURL(trimmed)
		if err != nil || norm == "" {
			if strings.HasPrefix(strings.ToLower(trimmed), "invalid://") {
				return trimmed
			}
			return InvalidCustomProxySentinel
		}
		return norm
	default: // auto_proxy
		if gp := NormalizeProxyURL(globalProxy); gp != "" {
			return gp
		}
		if sysProxy := ReadSystemProxy(); sysProxy != "" {
			return sysProxy
		}
		return ""
	}
}

func isLoopbackDialHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	return h == "127.0.0.1" || h == "::1" || h == "localhost"
}

// DialIMAPTLS 按指定的代理路由建立底层 TCP/代理隧道、完成隐式 SSL/TLS（993）或显式 STARTTLS（143 / 本地桥接 1143）加密握手并等待 IMAP Greeting
func DialIMAPTLS(ctx context.Context, host string, port int, proxyURL string, unilateral *imapclient.UnilateralDataHandler) (*imapclient.Client, net.Conn, error) {
	targetAddr := net.JoinHostPort(host, strconv.Itoa(port))
	dialCtx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()

	tlsCfg := &tls.Config{
		ServerName: host,
		MinVersion: tls.VersionTLS12,
		NextProtos: []string{"imap"},
		RootCAs:    testIMAPTLSRootCAs,
	}

	// 标准 STARTTLS 明文升级端口（143）及本地桥接端口（Proton Mail Bridge / DavMail 默认 1143）
	if port == 143 || port == 1143 {
		return dialIMAPStartTLS(dialCtx, host, port, targetAddr, proxyURL, tlsCfg, unilateral)
	}

	rawConn, err := dialRawOrProxy(dialCtx, targetAddr, proxyURL)
	if err != nil {
		return nil, nil, err
	}
	if tcpC, ok := rawConn.(*net.TCPConn); ok {
		_ = tcpC.SetKeepAlive(true)
		_ = tcpC.SetKeepAlivePeriod(30 * time.Second)
	}
	_ = rawConn.SetDeadline(time.Now().Add(12 * time.Second))

	tlsConn := tls.Client(rawConn, tlsCfg)
	if err := tlsConn.HandshakeContext(dialCtx); err != nil {
		_ = rawConn.Close()
		// 若用户在非 993 自定义端口上遇到明文 IMAP Greeting（"first record does not look like a TLS handshake"），自动尝试一次强制加密的 STARTTLS 升级
		if port != 993 && strings.Contains(strings.ToLower(err.Error()), "first record does not look like a tls handshake") && dialCtx.Err() == nil {
			if stCli, stConn, stErr := dialIMAPStartTLS(dialCtx, host, port, targetAddr, proxyURL, tlsCfg, unilateral); stErr == nil {
				return stCli, stConn, nil
			}
		}
		return nil, nil, fmt.Errorf("TLS 握手失败: %w", err)
	}

	opts := &imapclient.Options{
		TLSConfig:             tlsCfg,
		WordDecoder:           NewWordDecoder(),
		UnilateralDataHandler: unilateral,
	}
	client := imapclient.New(newIMAPWireNormalizerConn(tlsConn), opts)
	stopCancelWatch := context.AfterFunc(dialCtx, func() {
		_ = tlsConn.Close()
	})
	greetErr := client.WaitGreeting()
	stopCancelWatch()
	if greetErr != nil {
		_ = tlsConn.Close()
		if dialCtx.Err() != nil {
			return nil, nil, fmt.Errorf("等待 IMAP 服务器响应已取消: %w", dialCtx.Err())
		}
		return nil, nil, fmt.Errorf("等待 IMAP 服务器响应失败: %w", greetErr)
	}

	// 清除握手期超时，后续交由各命令单独控制与 IDLE 心跳管理
	_ = tlsConn.SetDeadline(time.Time{})
	return client, tlsConn, nil
}

func dialIMAPStartTLS(
	dialCtx context.Context,
	host string,
	port int,
	targetAddr string,
	proxyURL string,
	baseTLSCfg *tls.Config,
	unilateral *imapclient.UnilateralDataHandler,
) (*imapclient.Client, net.Conn, error) {
	tryStartTLS := func(cfg *tls.Config) (*imapclient.Client, net.Conn, error) {
		rawConn, err := dialRawOrProxy(dialCtx, targetAddr, proxyURL)
		if err != nil {
			return nil, nil, err
		}
		if tcpC, ok := rawConn.(*net.TCPConn); ok {
			_ = tcpC.SetKeepAlive(true)
			_ = tcpC.SetKeepAlivePeriod(30 * time.Second)
		}
		_ = rawConn.SetDeadline(time.Now().Add(12 * time.Second))

		opts := &imapclient.Options{
			TLSConfig:             cfg,
			WordDecoder:           NewWordDecoder(),
			UnilateralDataHandler: unilateral,
		}
		stopCancelWatch := context.AfterFunc(dialCtx, func() {
			_ = rawConn.Close()
		})
		client, sErr := imapclient.NewStartTLS(rawConn, opts)
		stopCancelWatch()
		if sErr != nil {
			_ = rawConn.Close()
			return nil, nil, sErr
		}
		_ = rawConn.SetDeadline(time.Time{})
		return client, rawConn, nil
	}

	client, conn, err := tryStartTLS(baseTLSCfg)
	if err == nil {
		return client, conn, nil
	}

	// 仅对严格本机回环桥接（如 Proton Mail Bridge 127.0.0.1:1143）兼容本机随机自签证书或本地纯回环无 TLS 模式；
	// 任何非回环外部/局域网服务器严禁跳过证书校验或明文连接。
	if isLoopbackDialHost(host) && port == 1143 && dialCtx.Err() == nil {
		lowerErr := strings.ToLower(err.Error())
		if testIMAPTLSRootCAs == nil && (strings.Contains(lowerErr, "x509:") || strings.Contains(lowerErr, "certificate")) {
			loopbackBridgeTLS := baseTLSCfg.Clone()
			loopbackBridgeTLS.InsecureSkipVerify = true //nolint:gosec // 严格限定 127.0.0.1/::1/localhost:1143 本地邮件桥接进程
			if c2, conn2, err2 := tryStartTLS(loopbackBridgeTLS); err2 == nil {
				return c2, conn2, nil
			}
		}
		if strings.Contains(lowerErr, "starttls") {
			rawConn, dErr := dialRawOrProxy(dialCtx, targetAddr, "")
			if dErr == nil {
				_ = rawConn.SetDeadline(time.Now().Add(10 * time.Second))
				opts := &imapclient.Options{
					WordDecoder:           NewWordDecoder(),
					UnilateralDataHandler: unilateral,
				}
				plainCli := imapclient.New(newIMAPWireNormalizerConn(rawConn), opts)
				if gErr := plainCli.WaitGreeting(); gErr == nil {
					_ = rawConn.SetDeadline(time.Time{})
					return plainCli, rawConn, nil
				}
				_ = rawConn.Close()
			}
		}
	}

	return nil, nil, fmt.Errorf("IMAP STARTTLS 加密升级失败: %w", err)
}

func dialRawOrProxy(ctx context.Context, targetAddr, proxyURL string) (net.Conn, error) {
	baseDialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	trimmedProxy := strings.TrimSpace(proxyURL)
	if trimmedProxy == "" {
		return baseDialer.DialContext(ctx, "tcp", targetAddr)
	}
	if trimmedProxy == MissingCustomProxySentinel {
		return nil, errors.New("该账号已设为单独指定代理，但未配置自定义代理地址，已阻断直连以防暴露真实 IP")
	}
	if trimmedProxy == InvalidCustomProxySentinel {
		return nil, errors.New("该账号配置的自定义代理地址格式无效，已阻断直连以防暴露真实 IP")
	}

	normProxy, err := ValidateProxyURL(trimmedProxy)
	if err != nil {
		return nil, fmt.Errorf("代理地址格式错误 (%s): %w", RedactProxyURL(trimmedProxy), err)
	}
	u, err := url.Parse(normProxy)
	if err != nil {
		return nil, fmt.Errorf("代理地址格式错误 (%s): %w", RedactProxyURL(trimmedProxy), err)
	}

	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "socks5", "socks5h":
		var auth *proxy.Auth
		if u.User != nil {
			pwd, _ := u.User.Password()
			auth = &proxy.Auth{
				User:     u.User.Username(),
				Password: pwd,
			}
		}
		socksDialer, err := proxy.SOCKS5("tcp", u.Host, auth, baseDialer)
		if err != nil {
			return nil, fmt.Errorf("初始化 SOCKS5 代理失败: %w", err)
		}
		if cd, ok := socksDialer.(proxy.ContextDialer); ok {
			return cd.DialContext(ctx, "tcp", targetAddr)
		}
		return socksDialer.Dial("tcp", targetAddr)

	case "http", "https":
		rawProxyConn, err := baseDialer.DialContext(ctx, "tcp", u.Host)
		if err != nil {
			return nil, fmt.Errorf("连接 %s 代理 %s 失败: %w", strings.ToUpper(scheme), u.Host, err)
		}
		if tcpC, ok := rawProxyConn.(*net.TCPConn); ok {
			_ = tcpC.SetKeepAlive(true)
			_ = tcpC.SetKeepAlivePeriod(30 * time.Second)
		}
		_ = rawProxyConn.SetDeadline(time.Now().Add(10 * time.Second))

		proxyConn := rawProxyConn
		if scheme == "https" {
			tlsProxyConn := tls.Client(rawProxyConn, &tls.Config{
				ServerName: u.Hostname(),
				MinVersion: tls.VersionTLS12,
				RootCAs:    testHTTPSProxyRootCAs,
			})
			if err := tlsProxyConn.HandshakeContext(ctx); err != nil {
				_ = rawProxyConn.Close()
				return nil, fmt.Errorf("连接 HTTPS 代理 %s TLS 握手失败: %w", u.Host, err)
			}
			proxyConn = tlsProxyConn
		}

		var reqBuf bytes.Buffer
		fmt.Fprintf(&reqBuf, "CONNECT %s HTTP/1.1\r\nHost: %s\r\nUser-Agent: MailLite/1.0\r\n", targetAddr, targetAddr)
		if u.User != nil {
			pwd, _ := u.User.Password()
			cred := base64.StdEncoding.EncodeToString([]byte(u.User.Username() + ":" + pwd))
			fmt.Fprintf(&reqBuf, "Proxy-Authorization: Basic %s\r\n", cred)
		}
		reqBuf.WriteString("\r\n")

		if _, err := proxyConn.Write(reqBuf.Bytes()); err != nil {
			_ = proxyConn.Close()
			return nil, fmt.Errorf("发送 HTTP CONNECT 请求失败: %w", err)
		}

		br := bufio.NewReader(proxyConn)
		resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
		if err != nil {
			_ = proxyConn.Close()
			return nil, fmt.Errorf("读取代理响应失败: %w", err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			_ = proxyConn.Close()
			return nil, fmt.Errorf("代理拒绝隧道连接: HTTP %s", resp.Status)
		}
		_ = proxyConn.SetDeadline(time.Time{})
		return &bufferedConn{Conn: proxyConn, r: br}, nil

	default:
		return nil, errors.New("不支持的代理协议（仅支持 http/https/socks5/socks5h）")
	}
}

var (
	reScutilKV = regexp.MustCompile(`^\s*([A-Za-z0-9]+)\s*:\s*(.+?)\s*$`)
)

// ReadSystemProxy 读取当前操作系统（macOS / Windows / 环境变量）网络代理（未启用时返回空字符串）
func ReadSystemProxy() string {
	if p := readOSProxy(); p != "" {
		return p
	}
	for _, envName := range []string{"ALL_PROXY", "all_proxy", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"} {
		if v := strings.TrimSpace(os.Getenv(envName)); v != "" {
			return NormalizeProxyURL(v)
		}
	}
	return ""
}

func parseDarwinScutilProxy(out string) string {
	kv := make(map[string]string)
	for _, line := range strings.Split(out, "\n") {
		if m := reScutilKV.FindStringSubmatch(line); len(m) == 3 {
			kv[m[1]] = m[2]
		}
	}
	if kv["SOCKSEnable"] == "1" && kv["SOCKSProxy"] != "" && kv["SOCKSPort"] != "" {
		return fmt.Sprintf("socks5://%s:%s", kv["SOCKSProxy"], kv["SOCKSPort"])
	}
	if kv["HTTPSEnable"] == "1" && kv["HTTPSProxy"] != "" && kv["HTTPSPort"] != "" {
		return fmt.Sprintf("http://%s:%s", kv["HTTPSProxy"], kv["HTTPSPort"])
	}
	if kv["HTTPEnable"] == "1" && kv["HTTPProxy"] != "" && kv["HTTPPort"] != "" {
		return fmt.Sprintf("http://%s:%s", kv["HTTPProxy"], kv["HTTPPort"])
	}
	return ""
}

func normalizeWindowsProxyAddr(addr, defaultScheme string) string {
	v := strings.TrimSpace(addr)
	if v == "" {
		return ""
	}
	if idx := strings.Index(v, "://"); idx > 0 {
		scheme := strings.ToLower(strings.TrimSpace(v[:idx]))
		rest := strings.TrimSpace(v[idx+3:])
		if rest == "" {
			return ""
		}
		if scheme == "socks" {
			scheme = "socks5"
		}
		switch scheme {
		case "http", "https", "socks5", "socks5h":
			return scheme + "://" + rest
		default:
			return ""
		}
	}
	if defaultScheme == "" {
		defaultScheme = "http"
	}
	return defaultScheme + "://" + v
}

// parseWindowsProxyServer 解析 Windows 注册表 Internet Settings 下的 ProxyServer 字符串，
// 兼容单一地址（如 "127.0.0.1:7890"、"socks5://127.0.0.1:10808"、"socks://127.0.0.1:1080"）
// 以及 WinINet 分协议键值列表（如 "http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:1080"）。
func parseWindowsProxyServer(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	firstEq := strings.IndexByte(s, '=')
	firstScheme := strings.Index(s, "://")
	hasKV := strings.Contains(s, ";") || (firstEq > 0 && (firstScheme < 0 || firstEq < firstScheme))
	if !hasKV {
		return normalizeWindowsProxyAddr(s, "http")
	}

	byProto := make(map[string]string)
	var bareFallback string
	for _, part := range strings.Split(s, ";") {
		item := strings.TrimSpace(part)
		if item == "" {
			continue
		}
		schemeIdx := strings.Index(item, "://")
		eqIdx := strings.IndexByte(item, '=')
		if eqIdx > 0 && (schemeIdx < 0 || eqIdx < schemeIdx) {
			k := strings.ToLower(strings.TrimSpace(item[:eqIdx]))
			v := strings.TrimSpace(item[eqIdx+1:])
			if k != "" && v != "" {
				if _, exists := byProto[k]; !exists {
					byProto[k] = v
				}
			}
			continue
		}
		if bareFallback == "" {
			bareFallback = item
		}
	}

	for _, cand := range []struct {
		key           string
		defaultScheme string
	}{
		{"https", "http"},
		{"http", "http"},
		{"socks5", "socks5"},
		{"socks5h", "socks5h"},
		{"socks", "socks5"},
	} {
		if v, ok := byProto[cand.key]; ok {
			if norm := normalizeWindowsProxyAddr(v, cand.defaultScheme); norm != "" {
				return norm
			}
		}
	}
	if bareFallback != "" {
		return normalizeWindowsProxyAddr(bareFallback, "http")
	}
	return ""
}

// ProxyCandidate 描述探测到的可用代理通道及连接 Gmail IMAP 的实测延迟
type ProxyCandidate struct {
	URL            string `json:"url"`
	Label          string `json:"label"`
	ReachableGmail bool   `json:"reachable_gmail"`
	LatencyMs      int64  `json:"latency_ms"`
	Error          string `json:"error,omitempty"`
}

// DetectLocalProxies 并发探测本机常见代理软件端口与系统 TUN 连通性并实测 imap.gmail.com:993 延迟
func DetectLocalProxies(ctx context.Context) []ProxyCandidate {
	type probeSpec struct {
		port   int
		scheme string
		label  string
	}
	commonPorts := []probeSpec{
		{7890, "http", "Clash / Mihomo 混合端口 (7890)"},
		{7897, "http", "Clash Verge Rev 端口 (7897)"},
		{7891, "socks5", "Clash SOCKS5 端口 (7891)"},
		{6152, "http", "Surge HTTP 代理 (6152)"},
		{6153, "socks5", "Surge SOCKS5 代理 (6153)"},
		{10808, "socks5", "v2ray / Xray SOCKS5 (10808)"},
		{1080, "socks5", "本地通用 SOCKS5 (1080)"},
		{1087, "http", "Shadowsocks HTTP (1087)"},
	}

	var candidates []ProxyCandidate
	seen := make(map[string]bool)

	if sys := ReadSystemProxy(); sys != "" {
		seen[sys] = true
		sysLabel := "系统环境变量代理"
		switch runtime.GOOS {
		case "darwin":
			sysLabel = "macOS 系统代理"
		case "windows":
			sysLabel = "Windows 系统代理"
		}
		candidates = append(candidates, ProxyCandidate{
			URL:   sys,
			Label: fmt.Sprintf("%s (%s)", sysLabel, sys),
		})
	}

	// 先用 200ms 极速筛出本机真正处于监听状态的代理端口
	for _, sp := range commonPorts {
		addr := fmt.Sprintf("127.0.0.1:%d", sp.port)
		conn, err := net.DialTimeout("tcp", addr, 200*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			u := fmt.Sprintf("%s://%s", sp.scheme, addr)
			if !seen[u] {
				seen[u] = true
				candidates = append(candidates, ProxyCandidate{
					URL:   u,
					Label: sp.label,
				})
			}
		}
	}

	// 追加一项本机无显式代理直连测试（验证是否已开启 Clash/Surge TUN 增强模式）
	candidates = append(candidates, ProxyCandidate{
		URL:   "",
		Label: "系统直连 / TUN 虚拟网卡模式（免填端口）",
	})

	var wg sync.WaitGroup
	results := make([]ProxyCandidate, len(candidates))

	for i, cand := range candidates {
		wg.Add(1)
		idx, c := i, cand
		obs.Go(nil, "proxy_probe_gmail", func() {
			defer wg.Done()
			probeCtx, cancel := context.WithTimeout(ctx, 4500*time.Millisecond)
			defer cancel()

			start := time.Now()
			imapCli, rawConn, err := DialIMAPTLS(probeCtx, "imap.gmail.com", 993, c.URL, nil)
			if err != nil {
				c.ReachableGmail = false
				c.Error = err.Error()
				results[idx] = c
				return
			}
			c.LatencyMs = time.Since(start).Milliseconds()
			c.ReachableGmail = true
			_ = rawConn.SetDeadline(time.Now().Add(1 * time.Second))
			_ = imapCli.Close()
			results[idx] = c
		})
	}
	wg.Wait()

	// 优先保留能连通 Gmail 或本地已监听的端口，并按可用性 + 低延迟排序
	filtered := make([]ProxyCandidate, 0, len(results))
	for _, r := range results {
		if r.URL == "" && !r.ReachableGmail {
			continue
		}
		filtered = append(filtered, r)
	}
	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].ReachableGmail != filtered[j].ReachableGmail {
			return filtered[i].ReachableGmail
		}
		return filtered[i].LatencyMs < filtered[j].LatencyMs
	})
	return filtered
}
