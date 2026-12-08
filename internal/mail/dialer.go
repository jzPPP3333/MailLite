package mail

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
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
)

// bufferedConn 保证 HTTP CONNECT 握手期间 bufio.Reader 预读的字节不丢失
type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) {
	return c.r.Read(p)
}

// NormalizeProxyURL 规范化用户输入的代理地址（如填 127.0.0.1:7890 自动补全为 http://127.0.0.1:7890）
func NormalizeProxyURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if !strings.Contains(s, "://") {
		s = "http://" + s
	}
	return s
}

// ValidateProxyURL 校验并规范化代理地址，仅放行空串或合法的 http/https/socks5/socks5h 代理格式（纯标准库，兼容 Lite 与 Full）
func ValidateProxyURL(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	if strings.ContainsAny(s, " \t\r\n") {
		return "", fmt.Errorf("代理地址包含非法空白字符")
	}
	if !strings.Contains(s, "://") {
		if hasNonPortProxySchemePrefix(s) {
			return "", fmt.Errorf("不支持的代理协议格式: %q（仅支持 http/https/socks5/socks5h）", raw)
		}
		s = "http://" + s
	}
	u, err := url.Parse(s)
	if err != nil {
		return "", fmt.Errorf("无效的代理地址 %q: %w", raw, err)
	}
	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	switch scheme {
	case "http", "https", "socks5", "socks5h":
	default:
		return "", fmt.Errorf("不支持的代理协议 %q（仅支持 http/https/socks5/socks5h）", u.Scheme)
	}
	if strings.TrimSpace(u.Host) == "" || strings.TrimSpace(u.Hostname()) == "" || strings.HasSuffix(u.Host, ":") {
		return "", fmt.Errorf("代理地址 %q 缺少有效主机名或端口", raw)
	}
	if portStr := u.Port(); portStr != "" {
		p, pErr := strconv.Atoi(portStr)
		if pErr != nil || p <= 0 || p > 65535 {
			return "", fmt.Errorf("代理地址 %q 端口号超出有效范围 (1-65535)", raw)
		}
	}
	u.Scheme = scheme
	return u.String(), nil
}

func hasNonPortProxySchemePrefix(s string) bool {
	if strings.HasPrefix(s, "[") {
		return false
	}
	head := s
	if slashIdx := strings.IndexByte(s, '/'); slashIdx >= 0 {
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

// ResolveEffectiveProxy 按账号代理策略（direct / custom / auto_proxy）计算本次连接使用的代理地址
func ResolveEffectiveProxy(proxyMode, customProxy, globalProxy string) string {
	switch strings.ToLower(strings.TrimSpace(proxyMode)) {
	case "direct":
		return ""
	case "custom":
		return NormalizeProxyURL(customProxy)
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

// DialIMAPTLS 按指定的代理路由建立底层 TCP/代理隧道、完成 TLS 握手并等待 IMAP Greeting
func DialIMAPTLS(ctx context.Context, host string, port int, proxyURL string, unilateral *imapclient.UnilateralDataHandler) (*imapclient.Client, net.Conn, error) {
	targetAddr := net.JoinHostPort(host, strconv.Itoa(port))
	dialCtx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()

	rawConn, err := dialRawOrProxy(dialCtx, targetAddr, proxyURL)
	if err != nil {
		return nil, nil, err
	}

	if tcpC, ok := rawConn.(*net.TCPConn); ok {
		_ = tcpC.SetKeepAlive(true)
		_ = tcpC.SetKeepAlivePeriod(30 * time.Second)
	}

	_ = rawConn.SetDeadline(time.Now().Add(12 * time.Second))

	tlsCfg := &tls.Config{
		ServerName: host,
		MinVersion: tls.VersionTLS12,
		NextProtos: []string{"imap"},
	}
	tlsConn := tls.Client(rawConn, tlsCfg)
	if err := tlsConn.HandshakeContext(dialCtx); err != nil {
		_ = rawConn.Close()
		return nil, nil, fmt.Errorf("TLS 握手失败: %w", err)
	}

	opts := &imapclient.Options{
		TLSConfig:             tlsCfg,
		WordDecoder:           NewWordDecoder(),
		UnilateralDataHandler: unilateral,
	}
	client := imapclient.New(newIMAPWireNormalizerConn(tlsConn), opts)
	if err := client.WaitGreeting(); err != nil {
		_ = tlsConn.Close()
		return nil, nil, fmt.Errorf("等待 IMAP 服务器响应失败: %w", err)
	}

	// 清除握手期超时，后续交由各命令单独控制与 IDLE 心跳管理
	_ = tlsConn.SetDeadline(time.Time{})
	return client, tlsConn, nil
}

func dialRawOrProxy(ctx context.Context, targetAddr, proxyURL string) (net.Conn, error) {
	baseDialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	if strings.TrimSpace(proxyURL) == "" {
		return baseDialer.DialContext(ctx, "tcp", targetAddr)
	}

	u, err := url.Parse(NormalizeProxyURL(proxyURL))
	if err != nil {
		return nil, fmt.Errorf("代理地址格式错误 (%s): %w", proxyURL, err)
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
		proxyConn, err := baseDialer.DialContext(ctx, "tcp", u.Host)
		if err != nil {
			return nil, fmt.Errorf("连接本地 HTTP 代理 %s 失败: %w", u.Host, err)
		}
		if tcpC, ok := proxyConn.(*net.TCPConn); ok {
			_ = tcpC.SetKeepAlive(true)
			_ = tcpC.SetKeepAlivePeriod(30 * time.Second)
		}
		_ = proxyConn.SetDeadline(time.Now().Add(10 * time.Second))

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
		return &bufferedConn{Conn: proxyConn, r: br}, nil

	default:
		return nil, errors.New("不支持的代理协议（仅支持 http:// 或 socks5://）")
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
		go func(idx int, c ProxyCandidate) {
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
		}(i, cand)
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
