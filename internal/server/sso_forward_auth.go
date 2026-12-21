package server

import (
	"crypto/subtle"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"unicode"
)

const (
	forwardAuthTrustedProxyCIDRsEnv = "MAILLITE_TRUSTED_PROXY_CIDRS"
	forwardAuthProxySecretEnv       = "MAILLITE_PROXY_SECRET"
	forwardAuthUserHeaderEnv        = "MAILLITE_SSO_USER_HEADER"
	forwardAuthProxySecretHeader    = "X-MailLite-Proxy-Secret"
	defaultForwardAuthUserHeader    = "Remote-User"
)

type forwardAuthConfig struct {
	trustedPrefixes []netip.Prefix
	proxySecret     string
	userHeader      string
}

func normalizeForwardAuthPrefix(raw string) (netip.Prefix, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return netip.Prefix{}, false
	}
	var (
		p   netip.Prefix
		err error
	)
	if strings.Contains(s, "/") {
		p, err = netip.ParsePrefix(s)
	} else {
		var addr netip.Addr
		addr, err = netip.ParseAddr(s)
		if err == nil {
			if addr.Is4In6() {
				addr = addr.Unmap()
			}
			p = netip.PrefixFrom(addr, addr.BitLen())
		}
	}
	if err != nil || !p.IsValid() {
		return netip.Prefix{}, false
	}
	addr := p.Addr()
	bits := p.Bits()
	if addr.Is4In6() {
		bits -= 96
		if bits < 0 {
			bits = 0
		}
		if bits > 32 {
			bits = 32
		}
		addr = addr.Unmap()
		p = netip.PrefixFrom(addr, bits)
	}
	return p.Masked(), true
}

func parseForwardAuthTrustedPrefixes(raw string) []netip.Prefix {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	out := make([]netip.Prefix, 0, 4)
	for _, token := range strings.Split(raw, ",") {
		if p, ok := normalizeForwardAuthPrefix(token); ok {
			out = append(out, p)
		}
	}
	return out
}

func isValidForwardAuthHeaderName(name string) bool {
	if name == "" {
		return false
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		isAlpha := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
		isDigit := c >= '0' && c <= '9'
		if !isAlpha && !isDigit && c != '-' && c != '_' {
			return false
		}
	}
	return true
}

func loadForwardAuthConfigFromEnv() forwardAuthConfig {
	cfg := forwardAuthConfig{
		trustedPrefixes: parseForwardAuthTrustedPrefixes(os.Getenv(forwardAuthTrustedProxyCIDRsEnv)),
		proxySecret:     os.Getenv(forwardAuthProxySecretEnv),
		userHeader:      strings.TrimSpace(os.Getenv(forwardAuthUserHeaderEnv)),
	}
	if cfg.userHeader == "" {
		cfg.userHeader = defaultForwardAuthUserHeader
	}
	if !isValidForwardAuthHeaderName(cfg.userHeader) {
		cfg.userHeader = ""
	}
	return cfg
}

func parseForwardAuthPeerAddr(remoteAddr string) (netip.Addr, bool) {
	s := strings.TrimSpace(remoteAddr)
	if s == "" {
		return netip.Addr{}, false
	}
	if ap, err := netip.ParseAddrPort(s); err == nil {
		return ap.Addr().Unmap(), true
	}
	if addr, err := netip.ParseAddr(s); err == nil {
		return addr.Unmap(), true
	}
	return netip.Addr{}, false
}

// isForwardAuthAuthenticated 使用 net/netip 独立校验受信反代来源与 SSO 身份头，默认完全不信任任何来源。
func (s *Server) isForwardAuthAuthenticated(r *http.Request) bool {
	if r == nil {
		return false
	}
	cfg := loadForwardAuthConfigFromEnv()
	if len(cfg.trustedPrefixes) == 0 || cfg.userHeader == "" {
		return false
	}
	peerAddr, ok := parseForwardAuthPeerAddr(r.RemoteAddr)
	if !ok || !peerAddr.IsValid() {
		return false
	}
	matched := false
	for _, prefix := range cfg.trustedPrefixes {
		if prefix.Contains(peerAddr) {
			matched = true
			break
		}
	}
	if !matched {
		return false
	}
	// 当启用 --require-auth 且受信反代包含同机回环地址时，强制要求配置非空共享密钥，防止同机非特权进程伪造 Remote-User
	if s != nil && s.cfg != nil && s.cfg.RequireAuth && peerAddr.IsLoopback() && cfg.proxySecret == "" {
		return false
	}
	if cfg.proxySecret != "" {
		got := r.Header.Get(forwardAuthProxySecretHeader)
		if subtle.ConstantTimeCompare([]byte(got), []byte(cfg.proxySecret)) != 1 {
			return false
		}
	}
	ssoUser := strings.TrimSpace(r.Header.Get(cfg.userHeader))
	if ssoUser == "" {
		return false
	}
	for _, ch := range ssoUser {
		if unicode.IsControl(ch) {
			return false
		}
	}
	return true
}