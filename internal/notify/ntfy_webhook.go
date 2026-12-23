package notify

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"mailbox-hub/internal/httputil"
	"mailbox-hub/internal/store"
)

// NtfyConfig 封装自托管 NTFY 推送参数。
type NtfyConfig struct {
	Enabled  bool
	URL      string
	Token    string
	OnlyOTP  bool
	ProxyURL string
}

// WebhookConfig 封装 HMAC-SHA256 Webhook 推送参数。
type WebhookConfig struct {
	Enabled  bool
	URL      string
	Secret   string
	OnlyOTP  bool
	ProxyURL string
}

var notifyLookupNetIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

// newNtfyHTTPClient / newWebhookHTTPClient 允许单元测试注入传输层；生产默认均为带 DNS Rebinding 防护的安全客户端。
var newNtfyHTTPClient = buildSafeNotifyHTTPClient
var newWebhookHTTPClient = buildSafeNotifyHTTPClient

// FormatAccountShortTag 生成简洁的接收账号标识前缀，如 [shop01@outlook.com]，超长时保留主特征截断。
func FormatAccountShortTag(email, displayName string) string {
	label := strings.TrimSpace(email)
	if label == "" {
		label = strings.TrimSpace(displayName)
	}
	if label == "" {
		return ""
	}
	label = strings.Join(strings.Fields(label), " ")
	if idx := strings.LastIndex(label, "@"); idx > 0 {
		local := label[:idx]
		domain := label[idx:]
		if utf8.RuneCountInString(local) > 20 {
			local = string([]rune(local)[:20]) + "…"
		}
		label = local + domain
	}
	if utf8.RuneCountInString(label) > 40 {
		label = string([]rune(label)[:40]) + "…"
	}
	return "[" + label + "]"
}

func parseHHMM(raw string) (int, string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, "", errors.New("时间不能为空")
	}
	parts := strings.Split(s, ":")
	if len(parts) != 2 {
		return 0, "", fmt.Errorf("时间格式无效 %q（应为 HH:MM）", raw)
	}
	hStr, mStr := strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
	if hStr == "" || mStr == "" || len(hStr) > 2 || len(mStr) > 2 {
		return 0, "", fmt.Errorf("时间格式无效 %q（应为 HH:MM）", raw)
	}
	for _, ch := range hStr + mStr {
		if ch < '0' || ch > '9' {
			return 0, "", fmt.Errorf("时间格式无效 %q（应为 HH:MM）", raw)
		}
	}
	h, errH := strconv.Atoi(hStr)
	m, errM := strconv.Atoi(mStr)
	if errH != nil || errM != nil || h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, "", fmt.Errorf("时间超出有效范围 %q（00:00~23:59）", raw)
	}
	return h*60 + m, fmt.Sprintf("%02d:%02d", h, m), nil
}

// NormalizeHHMM 校验并规范化 "HH:MM" 时间字符串。
func NormalizeHHMM(raw string) (string, error) {
	_, norm, err := parseHHMM(raw)
	return norm, err
}

// IsInQuietHours 判断给定时刻是否处于免打扰时段，精确支持同日与跨午夜区间。
func IsInQuietHours(now time.Time, enabled bool, startHHMM, endHHMM string) bool {
	if !enabled {
		return false
	}
	startMin, _, errS := parseHHMM(startHHMM)
	endMin, _, errE := parseHHMM(endHHMM)
	if errS != nil || errE != nil || startMin == endMin {
		return false
	}
	cur := now.Hour()*60 + now.Minute()
	if startMin < endMin {
		return cur >= startMin && cur < endMin
	}
	return cur >= startMin || cur < endMin
}

func isBlockedNotifyAddr(ip netip.Addr) bool {
	if !ip.IsValid() {
		return true
	}
	a := ip.Unmap()
	if a.IsLoopback() || a.IsUnspecified() || a.IsLinkLocalUnicast() || a.IsLinkLocalMulticast() || a.IsMulticast() {
		return true
	}
	if a.Is4() {
		b := a.As4()
		if b[0] == 0 {
			return true
		}
		// 阿里云 IMDS：100.100.100.200
		if b == [4]byte{100, 100, 100, 200} {
			return true
		}
	}
	if a.Is6() {
		// NAT64 映射到内网/回环地址的潜在绕过路径，以及 AWS EC2 IPv6 IMDS fd00:ec2::254
		nat64 := netip.MustParsePrefix("64:ff9b::/96")
		if nat64.Contains(a) || a == netip.MustParseAddr("fd00:ec2::254") {
			return true
		}
	}
	return false
}

func checkNotifyAddr(ip netip.Addr) error {
	if isBlockedNotifyAddr(ip) {
		return fmt.Errorf("拒绝访问本机回环/链路本地/云元数据地址 %s", ip.String())
	}
	return nil
}

func validateNotifyTargetURL(ctx context.Context, raw string) (*url.URL, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, errors.New("推送地址不能为空")
	}
	if strings.ContainsAny(s, " \t\r\n") {
		return nil, errors.New("推送地址包含非法空白字符")
	}
	u, err := url.Parse(s)
	if err != nil || u == nil {
		return nil, errors.New("推送地址格式无效")
	}
	if !strings.EqualFold(u.Scheme, "http") && !strings.EqualFold(u.Scheme, "https") {
		return nil, errors.New("推送地址仅支持 http:// 或 https://")
	}
	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return nil, errors.New("推送地址缺少有效主机名")
	}
	if u.User != nil {
		return nil, errors.New("推送地址不允许内嵌账号密码")
	}
	lowerHost := strings.ToLower(strings.TrimSuffix(host, "."))
	if lowerHost == "localhost" || strings.HasSuffix(lowerHost, ".localhost") {
		return nil, errors.New("禁止向 localhost 推送")
	}
	if addr, parseErr := netip.ParseAddr(strings.Trim(host, "[]")); parseErr == nil {
		if err := checkNotifyAddr(addr); err != nil {
			return nil, err
		}
		return u, nil
	}
	lookupCtx, cancel := context.WithTimeout(ctxOrBackground(ctx), 5*time.Second)
	defer cancel()
	ips, err := notifyLookupNetIP(lookupCtx, host)
	if err != nil {
		return nil, fmt.Errorf("解析推送目标主机失败: %w", err)
	}
	if len(ips) == 0 {
		return nil, errors.New("推送目标主机未解析到任何 IP")
	}
	for _, ip := range ips {
		if err := checkNotifyAddr(ip); err != nil {
			return nil, err
		}
	}
	return u, nil
}

func ctxOrBackground(ctx context.Context) context.Context {
	if ctx == nil {
		return context.Background()
	}
	return ctx
}

func buildSafeNotifyHTTPClient() *http.Client {
	baseDialer := &net.Dialer{
		Timeout:   8 * time.Second,
		KeepAlive: 30 * time.Second,
		Control: func(network, address string, _ syscall.RawConn) error {
			ap, err := netip.ParseAddrPort(address)
			if err != nil {
				return err
			}
			return checkNotifyAddr(ap.Addr())
		},
	}
	safeDial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		h := strings.Trim(host, "[]")
		var addrs []netip.Addr
		if ip, pErr := netip.ParseAddr(h); pErr == nil {
			addrs = []netip.Addr{ip.Unmap()}
		} else {
			ips, lErr := notifyLookupNetIP(ctx, h)
			if lErr != nil {
				return nil, lErr
			}
			for _, ip := range ips {
				addrs = append(addrs, ip.Unmap())
			}
		}
		if len(addrs) == 0 {
			return nil, fmt.Errorf("无法解析目标主机: %s", host)
		}
		for _, ip := range addrs {
			if err := checkNotifyAddr(ip); err != nil {
				return nil, err
			}
		}
		var lastErr error
		for _, ip := range addrs {
			conn, dErr := baseDialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if dErr == nil {
				return conn, nil
			}
			lastErr = dErr
		}
		return nil, lastErr
	}
	tr := &http.Transport{
		Proxy:                 nil,
		DialContext:           safeDial,
		ForceAttemptHTTP2:     true,
		DisableKeepAlives:     true,
		TLSHandshakeTimeout:   10 * time.Second,
		IdleConnTimeout:       10 * time.Second,
		MaxIdleConns:          8,
		MaxIdleConnsPerHost:   4,
		ExpectContinueTimeout: 2 * time.Second,
	}
	return &http.Client{
		Transport: tr,
		Timeout:   12 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			// 推送 POST 禁用自动跟随重定向，防止外部公网端点通过 307/308 跳入局域网 NAS 私网地址
			return http.ErrUseLastResponse
		},
	}
}

// resolveNotifyPinnedTarget 预解析并校验推送目标公网 IP:Port，用于代理模式连接层 IP 钉死
func resolveNotifyPinnedTarget(ctx context.Context, target *url.URL) (netip.AddrPort, string, error) {
	if target == nil {
		return netip.AddrPort{}, "", errors.New("缺少推送目标地址")
	}
	host := strings.Trim(strings.TrimSpace(target.Hostname()), "[]")
	if host == "" {
		return netip.AddrPort{}, "", errors.New("推送地址缺少有效主机名")
	}
	portStr := strings.TrimSpace(target.Port())
	if portStr == "" {
		if strings.EqualFold(target.Scheme, "https") {
			portStr = "443"
		} else {
			portStr = "80"
		}
	}
	portNum, pErr := strconv.Atoi(portStr)
	if pErr != nil || portNum < 1 || portNum > 65535 {
		return netip.AddrPort{}, "", fmt.Errorf("推送地址端口无效: %s", portStr)
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		ip = ip.Unmap()
		if cErr := checkNotifyAddr(ip); cErr != nil {
			return netip.AddrPort{}, "", cErr
		}
		return netip.AddrPortFrom(ip, uint16(portNum)), strings.ToLower(host), nil
	}
	lookupCtx, cancel := context.WithTimeout(ctxOrBackground(ctx), 5*time.Second)
	defer cancel()
	ips, err := notifyLookupNetIP(lookupCtx, host)
	if err != nil {
		return netip.AddrPort{}, "", fmt.Errorf("解析推送目标主机失败: %w", err)
	}
	if len(ips) == 0 {
		return netip.AddrPort{}, "", errors.New("推送目标主机未解析到任何 IP")
	}
	var pinned netip.Addr
	for _, ip := range ips {
		ip = ip.Unmap()
		if cErr := checkNotifyAddr(ip); cErr != nil {
			return netip.AddrPort{}, "", cErr
		}
		if !pinned.IsValid() {
			pinned = ip
		}
	}
	return netip.AddrPortFrom(pinned, uint16(portNum)), strings.ToLower(host), nil
}

// buildSafeNotifyHTTPClientWithProxy 构造经代理推送的客户端：直连与代理（HTTP/HTTPS/SOCKS5）均在连接层
// 钉死预验证的公网 IP:Port 并在本机完成 TLS SNI 校验，消除代理侧二次 DNS 解析与私网 SSRF 风险。
// target 为本次推送经 validateNotifyTargetURL 预校验过的目标地址。
func buildSafeNotifyHTTPClientWithProxy(proxyURL string, target *url.URL) (*http.Client, error) {
	p := strings.TrimSpace(proxyURL)
	if p == "" {
		return nil, nil
	}
	ap, pinnedHost, err := resolveNotifyPinnedTarget(context.Background(), target)
	if err != nil {
		return nil, err
	}
	resolvePinned := func(host string) (netip.AddrPort, error) {
		if strings.ToLower(strings.Trim(strings.TrimSpace(host), "[]")) != pinnedHost {
			return netip.AddrPort{}, fmt.Errorf("主机 %s 未通过推送公网 IP 预检", host)
		}
		if cErr := checkNotifyAddr(ap.Addr()); cErr != nil {
			return netip.AddrPort{}, cErr
		}
		return ap, nil
	}
	directControl := func(network, address string, _ syscall.RawConn) error {
		addrPort, parseErr := netip.ParseAddrPort(address)
		if parseErr != nil {
			return parseErr
		}
		return checkNotifyAddr(addrPort.Addr())
	}
	rt, err := httputil.NewPinnedPublicTransport(p, resolvePinned, directControl)
	if err != nil {
		return nil, err
	}
	cli := &http.Client{
		Transport: rt,
		Timeout:   12 * time.Second,
	}
	cli.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}
	return cli, nil
}

// sanitizeNotifyHeaderValue 去除 CR/LF/TAB 等控制字符并折叠空白，防止邮件发件人/主题注入非法 HTTP 头
func sanitizeNotifyHeaderValue(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f) {
			b.WriteByte(' ')
			continue
		}
		b.WriteRune(r)
	}
	return strings.Join(strings.Fields(b.String()), " ")
}

// encodeNotifyHeaderValue 对含非 ASCII 字符的头值做 RFC 2047 UTF-8 Q 编码，纯 ASCII 原样返回
func encodeNotifyHeaderValue(raw string) string {
	hasNonASCII := false
	for i := 0; i < len(raw); i++ {
		if raw[i] >= 0x80 {
			hasNonASCII = true
			break
		}
	}
	if !hasNonASCII {
		return raw
	}
	return mime.QEncoding.Encode("utf-8", raw)
}

func filterNotifyMessages(msgs []store.MessageSummary, onlyOTP bool) []store.MessageSummary {
	out := make([]store.MessageSummary, 0, len(msgs))
	for _, m := range msgs {
		if onlyOTP && m.OTPCode == "" && m.VerifyURL == "" {
			continue
		}
		out = append(out, m)
	}
	return out
}

func notifyMessageBody(m store.MessageSummary) string {
	subj := strings.TrimSpace(m.Subject)
	snippet := strings.TrimSpace(m.Snippet)
	if subj != "" && snippet != "" && snippet != subj {
		return subj + "\n" + truncateRunes(snippet, 160)
	}
	if subj != "" {
		return subj
	}
	if snippet != "" {
		return truncateRunes(snippet, 200)
	}
	if m.OTPCode != "" {
		return "验证码: " + m.OTPCode
	}
	return "（无主题）"
}

// SendNtfyNotifications 向自托管 NTFY Topic URL 逐封推送新邮件通知。
func SendNtfyNotifications(ctx context.Context, msgs []store.MessageSummary, cfg NtfyConfig) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if !cfg.Enabled || strings.TrimSpace(cfg.URL) == "" || len(msgs) == 0 {
		return nil
	}
	target, err := validateNotifyTargetURL(ctx, cfg.URL)
	if err != nil {
		return err
	}
	filtered := filterNotifyMessages(msgs, cfg.OnlyOTP)
	if len(filtered) == 0 {
		return nil
	}
	var cli *http.Client
	if strings.TrimSpace(cfg.ProxyURL) != "" {
		pCli, pErr := buildSafeNotifyHTTPClientWithProxy(cfg.ProxyURL, target)
		if pErr != nil {
			return fmt.Errorf("初始化 NTFY 代理客户端失败: %w", pErr)
		}
		cli = pCli
	} else {
		cli = newNtfyHTTPClient()
	}
	if cli == nil {
		return errors.New("NTFY 推送客户端初始化失败")
	}
	defer closeHTTPClientIdle(cli)
	token := strings.TrimSpace(cfg.Token)

	var errs []error
	for _, m := range filtered {
		tag := FormatAccountShortTag(m.AccountEmail, m.AccountName)
		sender := resolveSenderDisplay(m)
		title := sender
		if m.OTPCode != "" {
			title = fmt.Sprintf("验证码 %s · %s", m.OTPCode, sender)
		} else if strings.TrimSpace(m.Subject) != "" {
			title = fmt.Sprintf("%s · %s", sender, strings.TrimSpace(m.Subject))
		}
		if tag != "" {
			title = tag + " " + title
		}
		title = truncateRunes(title, 90)
		// HTTP 头禁止控制字符，非 ASCII 标题按 RFC 2047 编码后再放入 Title 头，避免发件人/主题含换行或中文被拒收
		title = encodeNotifyHeaderValue(sanitizeNotifyHeaderValue(title))

		req, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), strings.NewReader(notifyMessageBody(m)))
		if reqErr != nil {
			errs = append(errs, fmt.Errorf("构造 NTFY 请求失败: %w", reqErr))
			continue
		}
		req.Header.Set("Title", title)
		priority := "default"
		if m.OTPCode != "" {
			priority = "high"
		}
		req.Header.Set("Priority", priority)
		req.Header.Set("Content-Type", "text/plain; charset=utf-8")
		req.Header.Set("User-Agent", "MailLite/1.0")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, doErr := cli.Do(req)
		if doErr != nil {
			errs = append(errs, fmt.Errorf("NTFY 推送失败: %w", doErr))
			continue
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			errs = append(errs, fmt.Errorf("NTFY 返回 HTTP %d", resp.StatusCode))
		}
	}
	return errors.Join(errs...)
}

type webhookPayload struct {
	Event        string `json:"event"`
	Timestamp    int64  `json:"timestamp"`
	AccountEmail string `json:"account_email"`
	AccountTag   string `json:"account_tag,omitempty"`
	MessageID    int64  `json:"message_id"`
	FromAddress  string `json:"from_address"`
	Subject      string `json:"subject"`
	OTPCode      string `json:"otp_code"`
	VerifyURL    string `json:"verify_url"`
	Snippet      string `json:"snippet"`
}

// SendWebhookNotifications 向配置的 Webhook Endpoint 推送结构化 JSON，并附带可选 HMAC-SHA256 签名头。
func SendWebhookNotifications(ctx context.Context, msgs []store.MessageSummary, cfg WebhookConfig) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if !cfg.Enabled || strings.TrimSpace(cfg.URL) == "" || len(msgs) == 0 {
		return nil
	}
	target, err := validateNotifyTargetURL(ctx, cfg.URL)
	if err != nil {
		return err
	}
	filtered := filterNotifyMessages(msgs, cfg.OnlyOTP)
	if len(filtered) == 0 {
		return nil
	}
	var cli *http.Client
	if strings.TrimSpace(cfg.ProxyURL) != "" {
		pCli, pErr := buildSafeNotifyHTTPClientWithProxy(cfg.ProxyURL, target)
		if pErr != nil {
			return fmt.Errorf("初始化 Webhook 代理客户端失败: %w", pErr)
		}
		cli = pCli
	} else {
		cli = newWebhookHTTPClient()
	}
	if cli == nil {
		return errors.New("Webhook 推送客户端初始化失败")
	}
	defer closeHTTPClientIdle(cli)

	secret := strings.TrimSpace(cfg.Secret)
	ts := time.Now().Unix()
	var errs []error
	for _, m := range filtered {
		payload := webhookPayload{
			Event:        "new_message",
			Timestamp:    ts,
			AccountEmail: m.AccountEmail,
			AccountTag:   FormatAccountShortTag(m.AccountEmail, m.AccountName),
			MessageID:    m.ID,
			FromAddress:  strings.TrimSpace(m.FromAddress),
			Subject:      strings.TrimSpace(m.Subject),
			OTPCode:      strings.TrimSpace(m.OTPCode),
			VerifyURL:    strings.TrimSpace(m.VerifyURL),
			Snippet:      strings.TrimSpace(m.Snippet),
		}
		raw, mErr := json.Marshal(payload)
		if mErr != nil {
			errs = append(errs, fmt.Errorf("编码 Webhook 载荷失败: %w", mErr))
			continue
		}
		req, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), bytes.NewReader(raw))
		if reqErr != nil {
			errs = append(errs, fmt.Errorf("构造 Webhook 请求失败: %w", reqErr))
			continue
		}
		req.Header.Set("Content-Type", "application/json; charset=utf-8")
		req.Header.Set("User-Agent", "MailLite/1.0")
		req.Header.Set("X-MailLite-Event", "new_message")
		req.Header.Set("X-MailLite-Timestamp", strconv.FormatInt(ts, 10))
		if secret != "" {
			mac := hmac.New(sha256.New, []byte(secret))
			_, _ = mac.Write(raw)
			req.Header.Set("X-MailLite-Signature-256", "sha256="+hex.EncodeToString(mac.Sum(nil)))
		}
		resp, doErr := cli.Do(req)
		if doErr != nil {
			errs = append(errs, fmt.Errorf("Webhook 推送失败: %w", doErr))
			continue
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			errs = append(errs, fmt.Errorf("Webhook 返回 HTTP %d", resp.StatusCode))
		}
	}
	return errors.Join(errs...)
}
