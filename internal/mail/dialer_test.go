package mail

import (
	"errors"
	"testing"

	"github.com/emersion/go-imap/v2"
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
		"":                                     "",
		"  ":                                   "",
		"127.0.0.1:7890":                       "http://127.0.0.1:7890",
		"[::1]:7890":                           "http://[::1]:7890",
		"HTTPS://proxy.example.com:8443":       "https://proxy.example.com:8443",
		"socks5h://u:p@127.0.0.1:1080":         "socks5h://u:p@127.0.0.1:1080",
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
		"http://127.0.0.1:",
		"http://127.0.0.1:99999",
		"http://bad host:7890",
	}
	for _, raw := range invalidProxies {
		if got, err := ValidateProxyURL(raw); err == nil {
			t.Fatalf("ValidateProxyURL(%q) expected error, got %q", raw, got)
		}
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
