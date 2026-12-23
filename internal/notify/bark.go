//go:build !lite

package notify

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"mailbox-hub/internal/httputil"
	"mailbox-hub/internal/store"
)

const (
	defaultBarkServer       = "https://api.day.app"
	maxBarkErrorBodyBytes   = 512
	maxBarkSuccessBodyBytes = 8 * 1024
)

var (
	newBarkHTTPClient = buildBarkHTTPClient
	lookupBarkIPAddr  = func(ctx context.Context, host string) ([]net.IPAddr, error) {
		return net.DefaultResolver.LookupIPAddr(ctx, host)
	}
)

// BarkConfig 封装 Bark 推送所需的运行参数
type BarkConfig struct {
	Enabled     bool
	ServerOrKey string
	OnlyOTP     bool
	AutoCopy    bool
	PublicURL   string
	ProxyURL    string
}

type barkPushPayload struct {
	DeviceKey string `json:"device_key"`
	Title     string `json:"title"`
	Subtitle  string `json:"subtitle,omitempty"`
	Body      string `json:"body"`
	Group     string `json:"group,omitempty"`
	Copy      string `json:"copy,omitempty"`
	AutoCopy  string `json:"autoCopy,omitempty"`
	URL       string `json:"url,omitempty"`
	IsArchive string `json:"isArchive,omitempty"`
}

// ParseBarkTarget 兼容用户填写纯 DeviceKey 或完整 Bark URL（如 https://api.day.app/Key/）
func ParseBarkTarget(raw string) (pushEndpoint string, deviceKey string, err error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", "", errors.New("请填写 Bark 推送地址或 Device Key")
	}

	if !strings.Contains(s, "://") && !strings.Contains(s, "/") {
		if strings.ContainsAny(s, " \t\r\n:?#@\\") {
			return "", "", errors.New("Bark Device Key 或地址格式无效，示例: https://api.day.app/你的Key")
		}
		return defaultBarkServer + "/push", s, nil
	}

	if !strings.Contains(s, "://") && !hasExplicitSchemePrefix(s) {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil {
		return "", "", errors.New("Bark 地址格式无效，示例: https://api.day.app/你的Key")
	}

	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	if scheme != "http" && scheme != "https" {
		return "", "", errors.New("Bark 地址仅支持 http 或 https 协议")
	}
	if strings.TrimSpace(u.Host) == "" || strings.TrimSpace(u.Hostname()) == "" {
		return "", "", errors.New("Bark 地址缺少有效主机名，示例: https://api.day.app/你的Key")
	}
	if err := validateBarkHost(u.Hostname()); err != nil {
		return "", "", err
	}

	segs := strings.Split(strings.Trim(u.Path, "/"), "/")
	var cleanSegs []string
	for _, seg := range segs {
		if seg != "" && !strings.EqualFold(seg, "push") {
			cleanSegs = append(cleanSegs, seg)
		}
	}
	if len(cleanSegs) == 0 {
		return "", "", errors.New("Bark URL 中缺少 Device Key（例如 https://api.day.app/你的Key）")
	}

	deviceKey = cleanSegs[0]
	base := fmt.Sprintf("%s://%s", scheme, u.Host)
	return base + "/push", deviceKey, nil
}

// hasExplicitSchemePrefix 判断形如 "file:/etc/passwd" 或 "javascript:alert(1)/x" 是否显式带非端口协议头
func hasExplicitSchemePrefix(s string) bool {
	slashIdx := strings.IndexByte(s, '/')
	head := s
	if slashIdx >= 0 {
		head = s[:slashIdx]
	}
	colonIdx := strings.IndexByte(head, ':')
	if colonIdx <= 0 {
		return false
	}
	// IPv6 字面量（如 [fd00::1]:8080/key）不是 scheme 前缀
	if strings.HasPrefix(head, "[") {
		return false
	}
	// host:port 形态（如 127.0.0.1:8080/key）冒号后全为数字，属于端口而非 scheme
	rest := head[colonIdx+1:]
	if rest != "" {
		allDigits := true
		for i := 0; i < len(rest); i++ {
			if rest[i] < '0' || rest[i] > '9' {
				allDigits = false
				break
			}
		}
		if allDigits {
			return false
		}
	}
	scheme := head[:colonIdx]
	for i := 0; i < len(scheme); i++ {
		c := scheme[i]
		isLetter := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
		isDigit := c >= '0' && c <= '9'
		if i == 0 && !isLetter {
			return false
		}
		if !isLetter && !isDigit && c != '+' && c != '-' && c != '.' {
			return false
		}
	}
	return true
}

// validateBarkHost 阻断回环地址与常见云元数据主机名，同时允许普通内网自建 Bark（如 192.168.x.x / 10.x.x.x / 172.16-31.x.x）
func validateBarkHost(hostname string) error {
	h := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(hostname)), ".")
	if h == "" {
		return errors.New("Bark 地址缺少有效主机名")
	}
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return errors.New("禁止将 Bark 推送指向本机回环地址")
	}
	if h == "metadata.google.internal" || strings.HasSuffix(h, ".metadata.google.internal") ||
		h == "metadata.goog" || strings.HasSuffix(h, ".metadata.goog") ||
		h == "instance-data.ec2.internal" {
		return errors.New("禁止将 Bark 推送指向云元数据地址")
	}
	if ip := net.ParseIP(h); ip != nil {
		return validateBarkIP(ip)
	}
	return nil
}

// validateBarkIP 二次校验实际 IP，拦截回环、链路本地/云元数据与未指定地址，放行公网与普通内网自建地址
func validateBarkIP(ip net.IP) error {
	if ip == nil {
		return errors.New("无效的目标 IP 地址")
	}
	if ip4 := ip.To4(); ip4 != nil {
		ip = ip4
	}
	if ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() {
		return fmt.Errorf("禁止访问受限目标地址 (%s)", ip.String())
	}
	return nil
}

// MaskBarkTarget 对已保存的 Bark Key 进行脱敏展示（如 https://api.day.app/****x9a2）
func MaskBarkTarget(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	endpoint, key, err := ParseBarkTarget(s)
	if err != nil {
		return "****"
	}
	base := strings.TrimSuffix(endpoint, "/push")
	suffix := key
	if len(key) > 4 {
		suffix = "****" + key[len(key)-4:]
	} else {
		suffix = "****"
	}
	return base + "/" + suffix
}

// SendBarkNotifications 将新到达的邮件通过 Bark v2 JSON POST 推送至 iPhone 锁屏
func SendBarkNotifications(ctx context.Context, msgs []store.MessageSummary, cfg BarkConfig) error {
	if !cfg.Enabled || strings.TrimSpace(cfg.ServerOrKey) == "" || len(msgs) == 0 {
		return nil
	}

	filtered := make([]store.MessageSummary, 0, len(msgs))
	for _, m := range msgs {
		if cfg.OnlyOTP && m.OTPCode == "" {
			continue
		}
		filtered = append(filtered, m)
	}
	if len(filtered) == 0 {
		return nil
	}

	endpoint, deviceKey, err := ParseBarkTarget(cfg.ServerOrKey)
	if err != nil {
		return err
	}

	cli, err := newBarkHTTPClient(cfg.ProxyURL)
	if err != nil {
		return err
	}
	defer closeHTTPClientIdle(cli)

	// 单批超过 3 封时合并推送防止连响轰炸，filtered 按 UID 从旧到新排列，倒序优先突出最新一枚验证码
	if len(filtered) > 3 {
		var latestOTP string
		latestMsg := filtered[len(filtered)-1]
		for i := len(filtered) - 1; i >= 0; i-- {
			if filtered[i].OTPCode != "" {
				latestOTP = filtered[i].OTPCode
				latestMsg = filtered[i]
				break
			}
		}
		title := fmt.Sprintf("收到 %d 封新邮件", len(filtered))
		if latestOTP != "" {
			title = fmt.Sprintf("验证码 %s（及另外 %d 封新邮件）", latestOTP, len(filtered)-1)
		}
		batchSubtitle := fmt.Sprintf("收件号: %s", effectiveRecipient(latestMsg))
		if tag := FormatAccountShortTag(latestMsg.AccountEmail, latestMsg.AccountName); tag != "" {
			batchSubtitle = tag + " " + batchSubtitle
		}
		payload := barkPushPayload{
			DeviceKey: deviceKey,
			Title:     title,
			Subtitle:  batchSubtitle,
			Body:      nonEmpty(latestMsg.Subject, latestMsg.Snippet, "点击查看聚合收件箱"),
			Group:     "MailLite",
			Copy:      latestOTP,
			IsArchive: "1",
			URL:       AppendMessageQueryParam(cfg.PublicURL, latestMsg.ID),
		}
		if latestOTP != "" && cfg.AutoCopy {
			payload.AutoCopy = "1"
		}
		return postBarkJSON(ctx, cli, endpoint, payload)
	}

	var firstErr error
	for _, m := range filtered {
		sender := m.FromName
		if sender == "" {
			sender = m.FromAddress
		}
		if sender == "" {
			sender = "新邮件"
		}

		title := sender
		recipient := effectiveRecipient(m)
		subtitle := fmt.Sprintf("收件号: %s", recipient)
		if m.OTPCode != "" {
			title = fmt.Sprintf("验证码 %s · %s", m.OTPCode, sender)
			subtitle = fmt.Sprintf("%s（长按或点击复制验证码）", recipient)
		}
		if tag := FormatAccountShortTag(m.AccountEmail, m.AccountName); tag != "" {
			subtitle = tag + " " + subtitle
		}

		bodyText := strings.TrimSpace(m.Subject)
		if m.Snippet != "" && m.Snippet != m.Subject {
			if bodyText != "" {
				bodyText = bodyText + "\n" + truncateRunes(m.Snippet, 90)
			} else {
				bodyText = truncateRunes(m.Snippet, 110)
			}
		}
		if bodyText == "" {
			bodyText = "（无主题）"
		}

		payload := barkPushPayload{
			DeviceKey: deviceKey,
			Title:     truncateRunes(title, 60),
			Subtitle:  truncateRunes(subtitle, 60),
			Body:      bodyText,
			Group:     "MailLite",
			Copy:      m.OTPCode,
			IsArchive: "1",
			URL:       AppendMessageQueryParam(cfg.PublicURL, m.ID),
		}
		if m.OTPCode != "" && cfg.AutoCopy {
			payload.AutoCopy = "1"
		}
		if err := postBarkJSON(ctx, cli, endpoint, payload); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func postBarkJSON(ctx context.Context, cli *http.Client, endpoint string, payload barkPushPayload) error {
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	req.Header.Set("User-Agent", "MailLite/1.0")

	resp, err := cli.Do(req)
	if err != nil {
		return fmt.Errorf("连接 Bark 服务器失败: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		errBytes, _ := io.ReadAll(io.LimitReader(resp.Body, maxBarkErrorBodyBytes))
		snippet := sanitizeErrorSnippet(errBytes)
		if snippet == "" {
			return fmt.Errorf("Bark 返回 HTTP %d", resp.StatusCode)
		}
		return fmt.Errorf("Bark 返回 HTTP %d: %s", resp.StatusCode, snippet)
	}

	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, maxBarkSuccessBodyBytes))
	var apiResp struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	}
	if json.Unmarshal(respBytes, &apiResp) == nil && apiResp.Code != 0 && apiResp.Code != 200 {
		return fmt.Errorf("Bark 推送异常 (%d): %s", apiResp.Code, truncateRunes(apiResp.Message, 200))
	}
	return nil
}

func sanitizeErrorSnippet(raw []byte) string {
	// 若按字节截断落在多字节 UTF-8 中间，回退剔除尾部不完整字节
	for len(raw) > 0 && !utf8.Valid(raw) {
		raw = raw[:len(raw)-1]
	}
	s := strings.TrimSpace(string(raw))
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	return truncateRunes(s, 200)
}

func buildBarkHTTPClient(proxyURL string) (*http.Client, error) {
	if strings.TrimSpace(proxyURL) != "" {
		proxyU, err := httputil.NormalizeProxyURL(proxyURL)
		if err != nil {
			return nil, err
		}
		if proxyU != nil {
			proxyHost := proxyU.Hostname()
			if zoneIdx := strings.IndexByte(proxyHost, '%'); zoneIdx >= 0 {
				proxyHost = proxyHost[:zoneIdx]
			}
			if ip := net.ParseIP(proxyHost); ip != nil {
				if ip4 := ip.To4(); ip4 != nil {
					ip = ip4
				}
				if ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
					return nil, fmt.Errorf("禁止使用链路本地地址作为 Bark 代理 (%s)", ip.String())
				}
			}
		}
	}

	baseDialer := &net.Dialer{
		Timeout:   8 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	safeDialContext := func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, fmt.Errorf("无效的目标地址: %w", err)
		}
		if err := validateBarkHost(host); err != nil {
			return nil, err
		}
		var ips []net.IP
		if ip := net.ParseIP(strings.Trim(host, "[]")); ip != nil {
			ips = []net.IP{ip}
		} else {
			resolved, lookupErr := lookupBarkIPAddr(ctx, host)
			if lookupErr != nil {
				return nil, lookupErr
			}
			for _, item := range resolved {
				ips = append(ips, item.IP)
			}
		}
		if len(ips) == 0 {
			return nil, fmt.Errorf("无法解析目标主机: %s", host)
		}
		for _, ip := range ips {
			if err := validateBarkIP(ip); err != nil {
				return nil, err
			}
		}
		var lastErr error
		for _, ip := range ips {
			conn, dialErr := baseDialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if dialErr == nil {
				return conn, nil
			}
			lastErr = dialErr
		}
		return nil, lastErr
	}

	cli, err := httputil.NewProxyClient(proxyURL, 12*time.Second, safeDialContext)
	if err != nil {
		return nil, err
	}
	if tr, ok := cli.Transport.(*http.Transport); ok && tr != nil {
		if strings.TrimSpace(proxyURL) == "" {
			// 无显式代理直连时严格走 safeDialContext 防 DNS Rebinding SSRF，不受进程环境变量本地代理干扰
			tr.Proxy = nil
		} else if tr.Proxy == nil && tr.DialContext != nil {
			// SOCKS5 代理模式下对传入隧道的最终目标主机名执行 SSRF 守卫校验
			socksDial := tr.DialContext
			tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
				host, _, splitErr := net.SplitHostPort(addr)
				if splitErr != nil {
					return nil, splitErr
				}
				if err := validateBarkHost(host); err != nil {
					return nil, err
				}
				return socksDial(ctx, network, addr)
			}
		}
	}
	cli.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return errors.New("重定向次数过多")
		}
		scheme := strings.ToLower(strings.TrimSpace(req.URL.Scheme))
		if scheme != "http" && scheme != "https" {
			return errors.New("拒绝重定向至非 HTTP(S) 协议")
		}
		if err := validateBarkHost(req.URL.Hostname()); err != nil {
			return fmt.Errorf("拒绝重定向至受限目标: %w", err)
		}
		return nil
	}
	return cli, nil
}

func nonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
