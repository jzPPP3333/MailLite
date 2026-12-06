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

	"golang.org/x/net/proxy"

	"mailbox-hub/internal/store"
)

const defaultBarkServer = "https://api.day.app"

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
		return defaultBarkServer + "/push", s, nil
	}

	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil || u.Host == "" {
		return "", "", errors.New("Bark 地址格式无效，示例: https://api.day.app/你的Key")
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
	base := fmt.Sprintf("%s://%s", u.Scheme, u.Host)
	return base + "/push", deviceKey, nil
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

	cli, err := buildBarkHTTPClient(cfg.ProxyURL)
	if err != nil {
		return err
	}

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
		payload := barkPushPayload{
			DeviceKey: deviceKey,
			Title:     title,
			Subtitle:  fmt.Sprintf("收件号: %s", effectiveBarkRecipient(latestMsg)),
			Body:      nonEmpty(latestMsg.Subject, latestMsg.Snippet, "点击查看聚合收件箱"),
			Group:     "MailLite",
			Copy:      latestOTP,
			IsArchive: "1",
			URL:       strings.TrimSpace(cfg.PublicURL),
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
		recipient := effectiveBarkRecipient(m)
		subtitle := fmt.Sprintf("收件号: %s", recipient)
		if m.OTPCode != "" {
			title = fmt.Sprintf("验证码 %s · %s", m.OTPCode, sender)
			subtitle = fmt.Sprintf("%s（长按或点击复制验证码）", recipient)
		}

		bodyText := strings.TrimSpace(m.Subject)
		if m.Snippet != "" && m.Snippet != m.Subject {
			if bodyText != "" {
				bodyText = bodyText + "\n" + truncateBarkRunes(m.Snippet, 90)
			} else {
				bodyText = truncateBarkRunes(m.Snippet, 110)
			}
		}
		if bodyText == "" {
			bodyText = "（无主题）"
		}

		payload := barkPushPayload{
			DeviceKey: deviceKey,
			Title:     truncateBarkRunes(title, 60),
			Subtitle:  truncateBarkRunes(subtitle, 60),
			Body:      bodyText,
			Group:     "MailLite",
			Copy:      m.OTPCode,
			IsArchive: "1",
			URL:       strings.TrimSpace(cfg.PublicURL),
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

	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("Bark 返回 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(respBytes)))
	}

	var apiResp struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	}
	if json.Unmarshal(respBytes, &apiResp) == nil && apiResp.Code != 0 && apiResp.Code != 200 {
		return fmt.Errorf("Bark 推送异常 (%d): %s", apiResp.Code, apiResp.Message)
	}
	return nil
}

func buildBarkHTTPClient(proxyURL string) (*http.Client, error) {
	baseDialer := &net.Dialer{
		Timeout:   8 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	tr := &http.Transport{
		DialContext:         baseDialer.DialContext,
		TLSHandshakeTimeout: 8 * time.Second,
	}
	p := strings.TrimSpace(proxyURL)
	if p != "" {
		if !strings.Contains(p, "://") {
			p = "http://" + p
		}
		if u, err := url.Parse(p); err == nil {
			switch strings.ToLower(u.Scheme) {
			case "http", "https":
				tr.Proxy = http.ProxyURL(u)
			case "socks5", "socks5h":
				var auth *proxy.Auth
				if u.User != nil {
					pwd, _ := u.User.Password()
					auth = &proxy.Auth{User: u.User.Username(), Password: pwd}
				}
				if sd, sErr := proxy.SOCKS5("tcp", u.Host, auth, baseDialer); sErr == nil {
					if cd, ok := sd.(proxy.ContextDialer); ok {
						tr.DialContext = cd.DialContext
					}
				}
			}
		}
	}
	return &http.Client{
		Transport: tr,
		Timeout:   12 * time.Second,
	}, nil
}

func truncateBarkRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > max {
		return string(r[:max]) + "…"
	}
	return string(r)
}

func nonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func effectiveBarkRecipient(m store.MessageSummary) string {
	if to := strings.TrimSpace(m.ToAddress); to != "" {
		return to
	}
	return m.AccountEmail
}
