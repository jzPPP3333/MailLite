package mail

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestPresetsAndProxyRouting(t *testing.T) {
	gmail := InferPreset("my.sub.acc@gmail.com")
	if gmail.Provider != "gmail" || gmail.DefaultProxyMode != "auto_proxy" || gmail.IMAPHost != "imap.gmail.com" {
		t.Fatalf("Gmail 预设异常: %+v", gmail)
	}

	qq := InferPreset("123456@qq.com")
	if qq.Provider != "qq" || qq.DefaultProxyMode != "direct" || qq.IMAPHost != "imap.qq.com" {
		t.Fatalf("QQ 预设异常: %+v", qq)
	}

	n163 := InferPreset("hello@163.com")
	if n163.Provider != "163" || !n163.NeedsIMAPID || n163.DefaultProxyMode != "direct" {
		t.Fatalf("163 预设异常: %+v", n163)
	}

	// 验证 QQ/163 默认 direct 策略下绝不误走全局海外代理
	if got := ResolveEffectiveProxy("direct", "", "http://127.0.0.1:7890"); got != "" {
		t.Fatalf("direct 模式不应返回代理地址: got %q", got)
	}

	// 验证 Gmail auto_proxy 策略自动使用全局代理并规范化协议头
	if got := ResolveEffectiveProxy("auto_proxy", "", "127.0.0.1:7890"); got != "http://127.0.0.1:7890" {
		t.Fatalf("auto_proxy 解析异常: got %q", got)
	}

	// 验证 UIDRange 通配符生成 "101:*"
	var uSet imap.UIDSet
	uSet.AddRange(101, 0)
	if uSet.String() != "101:*" {
		t.Fatalf("UIDSet 通配符格式不匹配: got %q", uSet.String())
	}

	// 验证鉴权熔断错误识别
	if !IsAuthFailure(errors.New("imap: NO [AUTHENTICATIONFAILED] Login fail")) {
		t.Fatalf("未能识别 QQ AUTHENTICATIONFAILED 错误")
	}
	if IsAuthFailure(errors.New("dial tcp: i/o timeout")) {
		t.Fatalf("网络超时不应被误判为永久鉴权错误")
	}

	validProxies := map[string]string{
		"":                                      "",
		"  ":                                    "",
		"127.0.0.1:7890":                        "http://127.0.0.1:7890",
		"[::1]:7890":                            "http://[::1]:7890",
		"HTTPS://proxy.example.com:8443":        "https://proxy.example.com:8443",
		"socks5h://u:p@127.0.0.1:1080":          "socks5h://u:p@127.0.0.1:1080",
		"1.2.3.4:1080:resuser:pa#ss":            "http://resuser:pa%23ss@1.2.3.4:1080",
		"socks5://1.2.3.4:1080:resuser:pa?ss/1": "socks5://resuser:pa%3Fss%2F1@1.2.3.4:1080",
	}
	for raw, want := range validProxies {
		got, err := ValidateProxyURL(raw)
		if err != nil || got != want {
			t.Fatalf("ValidateProxyURL(%q) = (%q, %v), want (%q, nil)", raw, got, err, want)
		}
	}

	invalidProxies := []string{
		"ftp://127.0.0.1:21",
		"javascript:alert(1)",
		"file:///tmp/proxy.sock",
		"http://",
		"socks5://:1080",
		"127.0.0.1",
		"http://127.0.0.1",
		"socks5://proxy.example.com",
		"http://127.0.0.1:",
		"http://127.0.0.1:0",
		"http://127.0.0.1:99999",
		"http://bad host:7890",
	}
	for _, raw := range invalidProxies {
		if got, err := ValidateProxyURL(raw); err == nil {
			t.Fatalf("ValidateProxyURL(%q) expected error, got %q", raw, got)
		}
	}
}

func TestCustomProxyFailClosedBlocksDirectConnection(t *testing.T) {
	// 启动本地目标 TCP 监听探针：一旦发生意外直连回退，directAccepts 将大于 0
	var directAccepts atomic.Int32
	targetLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动目标监听探针失败: %v", err)
	}
	defer targetLn.Close()
	go func() {
		for {
			c, aErr := targetLn.Accept()
			if aErr != nil {
				return
			}
			directAccepts.Add(1)
			_ = c.Close()
		}
	}()

	targetAddr := targetLn.Addr().String()
	targetHost, targetPortStr, _ := net.SplitHostPort(targetAddr)
	targetPort, _ := strconv.Atoi(targetPortStr)

	// 1. custom 模式下空代理必须返回阻断哨兵，绝不返回空串或回退全局代理
	effEmpty := ResolveEffectiveProxy("custom", "   ", "http://127.0.0.1:7890")
	if effEmpty != MissingCustomProxySentinel {
		t.Fatalf("ResolveEffectiveProxy(custom, empty) = %q, want %q", effEmpty, MissingCustomProxySentinel)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	if conn, dErr := dialRawOrProxy(ctx, targetAddr, effEmpty); dErr == nil {
		_ = conn.Close()
		t.Fatalf("空 custom 代理应被阻断，却成功建立连接")
	} else if !strings.Contains(dErr.Error(), "已阻断直连以防暴露真实 IP") {
		t.Fatalf("空 custom 代理阻断错误信息不预期: %v", dErr)
	}

	if cli, conn, iErr := DialIMAPTLS(ctx, targetHost, targetPort, effEmpty, nil); iErr == nil {
		_ = cli.Close()
		_ = conn.Close()
		t.Fatalf("DialIMAPTLS 空 custom 代理应被阻断")
	}

	// 2. custom 模式下非法格式代理（例如缺少端口号）也必须阻断且不触发直连
	effInvalid := ResolveEffectiveProxy("custom", "http://127.0.0.1", "http://127.0.0.1:7890")
	if effInvalid == "" {
		t.Fatalf("非法 custom 代理绝不能返回空串退化为直连")
	}
	if conn, dErr := dialRawOrProxy(ctx, targetAddr, effInvalid); dErr == nil {
		_ = conn.Close()
		t.Fatalf("非法 custom 代理应被阻断")
	}

	// 3. custom 模式下四段格式代理应自动规范化为标准带鉴权 URL
	effFour := ResolveEffectiveProxy("custom", "socks5://198.51.100.9:1080:u1:p#1", "")
	if effFour != "socks5://u1:p%231@198.51.100.9:1080" {
		t.Fatalf("四段 custom 代理规范化不符: got %q", effFour)
	}

	// 4. Manager.TestConnection 在拨号前拦截空/非法 custom 代理与非法 proxy_mode
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("初始化 Vault 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "mgr_proxy.db"), vault)
	if err != nil {
		t.Fatalf("打开测试库失败: %v", err)
	}
	defer st.Close()

	mgr := NewManager(st, notify.NewHub(), dir)
	defer mgr.Stop()

	resMissing := mgr.TestConnection(ctx, TestConnectionInput{
		Email:       "user@example.com",
		Provider:    "custom",
		IMAPHost:    targetHost,
		IMAPPort:    targetPort,
		Password:    "secret123",
		ProxyMode:   "custom",
		CustomProxy: "  ",
	})
	if resMissing.Success || !strings.Contains(resMissing.Error, "单独指定代理模式下必须填写自定义代理地址") {
		t.Fatalf("TestConnection 未拦截空 custom 代理: %+v", resMissing)
	}

	resNoPort := mgr.TestConnection(ctx, TestConnectionInput{
		Email:       "user@example.com",
		Provider:    "custom",
		IMAPHost:    targetHost,
		IMAPPort:    targetPort,
		Password:    "secret123",
		ProxyMode:   "custom",
		CustomProxy: "http://127.0.0.1",
	})
	if resNoPort.Success || !strings.Contains(resNoPort.Error, "缺少端口号") {
		t.Fatalf("TestConnection 未拦截无端口 custom 代理: %+v", resNoPort)
	}

	resBadMode := mgr.TestConnection(ctx, TestConnectionInput{
		Email:     "user@example.com",
		Provider:  "custom",
		IMAPHost:  targetHost,
		IMAPPort:  targetPort,
		Password:  "secret123",
		ProxyMode: "unknown_mode",
	})
	if resBadMode.Success || !strings.Contains(resBadMode.Error, "不支持的代理模式") {
		t.Fatalf("TestConnection 未拦截非法 proxy_mode: %+v", resBadMode)
	}

	time.Sleep(30 * time.Millisecond)
	if hits := directAccepts.Load(); hits != 0 {
		t.Fatalf("Fail-Closed 阻断测试期间检测到 %d 次意外直连目标服务器!", hits)
	}
}

func TestHTTPSForwardProxyConnectTunnel(t *testing.T) {
	// 1. 启动目标回显 TCP 服务
	targetLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动目标服务失败: %v", err)
	}
	defer targetLn.Close()
	go func() {
		for {
			c, aErr := targetLn.Accept()
			if aErr != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
				line, rErr := bufio.NewReader(conn).ReadString('\n')
				if rErr != nil {
					return
				}
				_, _ = conn.Write([]byte("ECHO:" + line))
			}(c)
		}
	}()

	// 2. 动态签发绑定 127.0.0.1 SAN 的本地自签 TLS 证书并启动 HTTPS 加密正向代理
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("生成测试密钥失败: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	derBytes, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("签发测试证书失败: %v", err)
	}
	leafCert, err := x509.ParseCertificate(derBytes)
	if err != nil {
		t.Fatalf("解析测试证书失败: %v", err)
	}
	tlsCert := tls.Certificate{
		Certificate: [][]byte{derBytes},
		PrivateKey:  priv,
	}

	const wantUser = "httpsuser"
	const wantPass = "pa#ss:tls?"
	wantAuthHeader := "Basic " + base64.StdEncoding.EncodeToString([]byte(wantUser+":"+wantPass))

	var tlsHandshakes atomic.Int32
	proxyRawLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("启动 HTTPS 代理监听失败: %v", err)
	}
	defer proxyRawLn.Close()

	proxyTLSLn := tls.NewListener(proxyRawLn, &tls.Config{
		Certificates: []tls.Certificate{tlsCert},
		MinVersion:   tls.VersionTLS12,
	})
	go func() {
		for {
			c, aErr := proxyTLSLn.Accept()
			if aErr != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
				tlsC, ok := conn.(*tls.Conn)
				if !ok {
					return
				}
				if err := tlsC.Handshake(); err != nil {
					return
				}
				tlsHandshakes.Add(1)

				br := bufio.NewReader(tlsC)
				req, rErr := http.ReadRequest(br)
				if rErr != nil || req.Method != http.MethodConnect {
					return
				}
				if req.Header.Get("Proxy-Authorization") != wantAuthHeader {
					_, _ = tlsC.Write([]byte("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n"))
					return
				}
				up, dErr := net.DialTimeout("tcp", req.Host, 3*time.Second)
				if dErr != nil {
					_, _ = tlsC.Write([]byte("HTTP/1.1 502 Bad Gateway\r\n\r\n"))
					return
				}
				defer up.Close()

				if _, wErr := tlsC.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n")); wErr != nil {
					return
				}
				_ = conn.SetDeadline(time.Time{})
				go func() { _, _ = io.Copy(up, br) }()
				_, _ = io.Copy(tlsC, up)
			}(c)
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// 使用带特殊字符密码的 URL 校验 HTTPS 代理连接
	proxyURL := fmt.Sprintf("https://%s:%s@%s", wantUser, "pa%23ss%3Atls%3F", proxyRawLn.Addr().String())

	// 3. 未信任自签根证书时（默认生产态），HTTPS 代理 TLS 握手必须失败拦截，绝不明文退化
	if conn, dErr := dialRawOrProxy(ctx, targetLn.Addr().String(), proxyURL); dErr == nil {
		_ = conn.Close()
		t.Fatalf("未信任自签证书时 HTTPS 代理 TLS 握手应当失败")
	}

	// 4. 注入测试根证书池后，验证 TLS 握手 + CONNECT 鉴权 + 双向数据隧道完全打通（同时验证四段格式 https://host:port:user:pass）
	pool := x509.NewCertPool()
	pool.AddCert(leafCert)
	testHTTPSProxyRootCAs = pool
	t.Cleanup(func() { testHTTPSProxyRootCAs = nil })

	fourSegHTTPS := fmt.Sprintf("https://%s:%s:%s", proxyRawLn.Addr().String(), wantUser, "pa#ss?ok")
	normFourSeg := ResolveEffectiveProxy("custom", fourSegHTTPS, "")
	if normFourSeg != fmt.Sprintf("https://%s:pa%%23ss%%3Fok@%s", wantUser, proxyRawLn.Addr().String()) {
		t.Fatalf("HTTPS 四段代理规范化不符: got %q", normFourSeg)
	}

	tunConn, err := dialRawOrProxy(ctx, targetLn.Addr().String(), proxyURL)
	if err != nil {
		t.Fatalf("通过 HTTPS 正向代理建立 CONNECT 隧道失败: %v", err)
	}
	defer tunConn.Close()

	if tlsHandshakes.Load() == 0 {
		t.Fatalf("期望与 HTTPS 代理完成 TLS 握手，实际握手计数为 0")
	}

	_ = tunConn.SetDeadline(time.Now().Add(3 * time.Second))
	if _, err := tunConn.Write([]byte("hello-over-https-proxy\n")); err != nil {
		t.Fatalf("向 HTTPS 代理隧道写入失败: %v", err)
	}
	reply, err := bufio.NewReader(tunConn).ReadString('\n')
	if err != nil {
		t.Fatalf("从 HTTPS 代理隧道读取响应失败: %v", err)
	}
	if reply != "ECHO:hello-over-https-proxy\n" {
		t.Fatalf("HTTPS 代理隧道回显不匹配: got %q", reply)
	}
}

func TestParseSystemProxyFormats(t *testing.T) {
	winCases := []struct {
		name string
		raw  string
		want string
	}{
		{"empty", "   ", ""},
		{"bare_host_port", "127.0.0.1:7890", "http://127.0.0.1:7890"},
		{"bare_ipv6", "[::1]:7890", "http://[::1]:7890"},
		{"bare_with_trailing_semicolon", "127.0.0.1:7890; ", "http://127.0.0.1:7890"},
		{"http_scheme", "http://127.0.0.1:7890", "http://127.0.0.1:7890"},
		{"https_scheme", "HTTPS://proxy.example.com:8443", "https://proxy.example.com:8443"},
		{"socks_legacy_scheme", "SOCKS://127.0.0.1:10808", "socks5://127.0.0.1:10808"},
		{"socks5_scheme", "socks5://127.0.0.1:10808", "socks5://127.0.0.1:10808"},
		{"url_with_equals_in_auth", "http://user:pa=ss@127.0.0.1:7890", "http://user:pa=ss@127.0.0.1:7890"},
		{"per_proto_prefers_https", "http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:1080", "http://127.0.0.1:7891"},
		{"per_proto_http_only", "ftp=127.0.0.1:2121;http=127.0.0.1:7890", "http://127.0.0.1:7890"},
		{"per_proto_socks_only", "socks=127.0.0.1:10808", "socks5://127.0.0.1:10808"},
		{"per_proto_socks_with_scheme", "socks=socks5h://127.0.0.1:10808", "socks5h://127.0.0.1:10808"},
		{"per_proto_unsupported_only", "ftp=127.0.0.1:2121", ""},
		{"per_proto_empty_values", "http= ; https= ;", ""},
	}
	for _, tc := range winCases {
		if got := parseWindowsProxyServer(tc.raw); got != tc.want {
			t.Fatalf("parseWindowsProxyServer[%s](%q) = %q, want %q", tc.name, tc.raw, got, tc.want)
		}
	}

	scutilSocks := `<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7891
  SOCKSProxy : 127.0.0.1
}`
	if got := parseDarwinScutilProxy(scutilSocks); got != "socks5://127.0.0.1:7891" {
		t.Fatalf("parseDarwinScutilProxy(socks) = %q, want socks5://127.0.0.1:7891", got)
	}

	scutilDisabled := `<dictionary> {
  HTTPEnable : 0
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
}`
	if got := parseDarwinScutilProxy(scutilDisabled); got != "" {
		t.Fatalf("parseDarwinScutilProxy(disabled) = %q, want empty", got)
	}
}

func TestIMAPStartTLSSASLFallbackAndAdaptiveUnsafeLoginID(t *testing.T) {
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "compat_imap.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	mgr := NewManager(st, notify.NewHub(), dir)
	defer mgr.Stop()

	srvTLSCfg, certPool := generateLoopbackTLSConfig(t)
	origRootCAs := testIMAPTLSRootCAs
	testIMAPTLSRootCAs = certPool
	defer func() { testIMAPTLSRootCAs = origRootCAs }()

	// 场景 1：自定义端口明文 Greeting + STARTTLS 升级 + LOGINDISABLED 强制 SASL AUTHENTICATE PLAIN + 非网易邮局不盲发 ID
	startTLSLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer startTLSLn.Close()
	startTLSPort := startTLSLn.Addr().(*net.TCPAddr).Port

	var plainAuthUsed atomic.Int32
	var nonNeteaseIDCalls atomic.Int32
	go func() {
		for {
			rawC, aErr := startTLSLn.Accept()
			if aErr != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				r := bufio.NewReader(conn)
				// 先检查首字节：若客户端尝试 Implicit TLS ClientHello (0x16)，故意吐出明文 Greeting 触发客户端 STARTTLS 自动回退！
				peek, pErr := r.Peek(1)
				if pErr == nil && len(peek) == 1 && peek[0] == 0x16 {
					_, _ = io.WriteString(conn, "* OK Plaintext IMAP server use STARTTLS\r\n")
					return
				}
				_, _ = io.WriteString(conn, "* OK [CAPABILITY IMAP4rev1 STARTTLS LOGINDISABLED] Dovecot ready\r\n")
				var c net.Conn = conn
				for {
					line, rErr := r.ReadString('\n')
					if rErr != nil {
						return
					}
					parts := strings.Fields(strings.TrimSpace(line))
					if len(parts) < 2 {
						continue
					}
					tag, cmd := parts[0], strings.ToUpper(parts[1])
					switch cmd {
					case "STARTTLS":
						_, _ = io.WriteString(c, tag+" OK Begin TLS negotiation now.\r\n")
						tlsSrv := tls.Server(c, srvTLSCfg)
						if hErr := tlsSrv.Handshake(); hErr != nil {
							return
						}
						c = tlsSrv
						r = bufio.NewReader(c)
					case "CAPABILITY":
						_, _ = io.WriteString(c, "* CAPABILITY IMAP4rev1 LOGINDISABLED AUTH=PLAIN ID IDLE\r\n"+tag+" OK CAPABILITY completed\r\n")
					case "ID":
						nonNeteaseIDCalls.Add(1)
						_, _ = io.WriteString(c, tag+" OK ID completed\r\n")
					case "LOGIN":
						_, _ = io.WriteString(c, tag+" BAD [PRIVACYREQUIRED] LOGIN is disabled, use AUTHENTICATE PLAIN\r\n")
					case "AUTHENTICATE":
						plainAuthUsed.Add(1)
						var b64 string
						if len(parts) >= 4 {
							b64 = parts[3]
						} else {
							_, _ = io.WriteString(c, "+ \r\n")
							resp, _ := r.ReadString('\n')
							b64 = strings.TrimSpace(resp)
						}
						rawAuth, _ := base64.StdEncoding.DecodeString(b64)
						if string(rawAuth) == "\x00dovecot@corp.test\x00s3cr3t!" {
							_, _ = io.WriteString(c, tag+" OK Logged in via SASL PLAIN\r\n")
						} else {
							_, _ = io.WriteString(c, tag+" NO [AUTHENTICATIONFAILED] Bad credentials\r\n")
						}
					case "SELECT", "EXAMINE":
						_, _ = io.WriteString(c, "* 12 EXISTS\r\n"+tag+" OK [READ-ONLY] EXAMINE completed\r\n")
					case "LOGOUT":
						_, _ = io.WriteString(c, "* BYE\r\n"+tag+" OK LOGOUT\r\n")
						return
					default:
						_, _ = io.WriteString(c, tag+" OK\r\n")
					}
				}
			}(rawC)
		}
	}()

	resStartTLS := mgr.TestConnection(context.Background(), TestConnectionInput{
		Email:     "dovecot@corp.test",
		Provider:  "custom",
		IMAPHost:  "127.0.0.1",
		IMAPPort:  startTLSPort,
		Password:  "s3cr3t!",
		ProxyMode: "direct",
	})
	if !resStartTLS.Success || resStartTLS.MessageCount != 12 {
		t.Fatalf("STARTTLS + AUTHENTICATE PLAIN 自动升级测试失败: %+v", resStartTLS)
	}
	if plainAuthUsed.Load() == 0 {
		t.Fatalf("预期 LOGINDISABLED 时自动使用 SASL AUTHENTICATE PLAIN")
	}
	if nonNeteaseIDCalls.Load() != 0 {
		t.Fatalf("非网易邮局不应盲目发送 IMAP ID，实际发送了 %d 次", nonNeteaseIDCalls.Load())
	}

	// 场景 2：自定义域名反代 Coremail/网易邮局（主机名不含 163.com），SELECT INBOX 首次报 Unsafe Login 时自动补发 RFC 2971 ID 并重连成功
	idLn, err := tls.Listen("tcp", "127.0.0.1:0", srvTLSCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer idLn.Close()
	idPort := idLn.Addr().(*net.TCPAddr).Port

	var adaptiveIDSent atomic.Bool
	go func() {
		for {
			conn, aErr := idLn.Accept()
			if aErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.WriteString(c, "* OK [CAPABILITY IMAP4rev1 ID] Coremail proxy ready\r\n")
				r := bufio.NewReader(c)
				gotID := false
				for {
					line, rErr := r.ReadString('\n')
					if rErr != nil {
						return
					}
					parts := strings.Fields(strings.TrimSpace(line))
					if len(parts) < 2 {
						continue
					}
					tag, cmd := parts[0], strings.ToUpper(parts[1])
					switch cmd {
					case "LOGIN":
						_, _ = io.WriteString(c, tag+" OK LOGIN completed\r\n")
					case "ID":
						gotID = true
						adaptiveIDSent.Store(true)
						_, _ = io.WriteString(c, "* ID (\"name\" \"Coremail\")\r\n"+tag+" OK ID completed\r\n")
					case "SELECT", "EXAMINE":
						if !gotID {
							_, _ = io.WriteString(c, tag+" NO SELECT Unsafe Login. Please contact kefu@188.com for help\r\n")
						} else {
							_, _ = io.WriteString(c, "* 5 EXISTS\r\n"+tag+" OK [READ-ONLY] EXAMINE completed\r\n")
						}
					case "LOGOUT":
						_, _ = io.WriteString(c, "* BYE\r\n"+tag+" OK\r\n")
						return
					default:
						_, _ = io.WriteString(c, tag+" OK\r\n")
					}
				}
			}(conn)
		}
	}()

	resAdaptiveID := mgr.TestConnection(context.Background(), TestConnectionInput{
		Email:     "staff@custom-netease-proxy.test",
		Provider:  "custom",
		IMAPHost:  "127.0.0.1",
		IMAPPort:  idPort,
		Password:  "authcode888",
		ProxyMode: "direct",
	})
	if !resAdaptiveID.Success || !adaptiveIDSent.Load() || resAdaptiveID.MessageCount != 5 {
		t.Fatalf("未知域名遇到 Unsafe Login 时应自动补发 IMAP ID 并成功打开收件箱，实际: %+v (idSent=%v)", resAdaptiveID, adaptiveIDSent.Load())
	}
}
