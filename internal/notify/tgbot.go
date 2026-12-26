//go:build !lite

package notify

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

var (
	tgAPIBase        = "https://api.telegram.org"
	newTGHTTPClient  = buildBarkHTTPClient
	reTGBotToken     = regexp.MustCompile(`^[0-9]+:[A-Za-z0-9_-]+$`)
	reTGBotPathToken = regexp.MustCompile(`/bot[0-9]+:[A-Za-z0-9_-]+`)
)

// validateBotToken 严格校验 Telegram Bot Token 格式，防止 URL 路径/查询参数注入
func validateBotToken(token string) error {
	s := strings.TrimSpace(token)
	if s == "" || len(s) > 256 || !reTGBotToken.MatchString(s) {
		return errors.New("Telegram Bot Token 格式无效（应为 数字:字母数字下划线短横线）")
	}
	return nil
}

// sanitizeTGError 脱敏任何报错中的 Telegram Bot Token，严禁将 bot<token> 明文写入日志或返回前端
func sanitizeTGError(err error, token string) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	tok := strings.TrimSpace(token)
	if tok != "" {
		msg = strings.ReplaceAll(msg, "bot"+tok, "bot<redacted>")
		if esc := url.PathEscape(tok); esc != "" && esc != tok {
			msg = strings.ReplaceAll(msg, "bot"+esc, "bot<redacted>")
			msg = strings.ReplaceAll(msg, esc, "<redacted>")
		}
		if qEsc := url.QueryEscape(tok); qEsc != "" && qEsc != tok {
			msg = strings.ReplaceAll(msg, qEsc, "<redacted>")
		}
		msg = strings.ReplaceAll(msg, tok, "<redacted>")
	}
	msg = reTGBotPathToken.ReplaceAllString(msg, "/bot<redacted>")
	return errors.New(msg)
}

// TGBotConfig 封装真实 Telegram Bot 推送与交互轮询配置
type TGBotConfig struct {
	Enabled   bool
	BotToken  string
	ChatID    string
	OnlyOTP   bool
	PublicURL string
	ProxyURL  string
}

// MaskBotToken 对 Telegram Bot Token 进行安全脱敏展示（如 123456:****x8zQ）
func MaskBotToken(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if colon := strings.IndexByte(s, ':'); colon > 0 {
		prefix := s[:colon]
		secret := s[colon+1:]
		if len(secret) > 4 {
			return prefix + ":****" + secret[len(secret)-4:]
		}
		return prefix + ":****"
	}
	if len(s) > 6 {
		return s[:3] + "****" + s[len(s)-3:]
	}
	return "****"
}

// SyncTelegramBotCommands 向 Telegram 注册左下角蓝色 Menu 指令列表（仅在测试连接或配置变更时按需调用，避免轮询重连触发 429 限流）
func SyncTelegramBotCommands(ctx context.Context, cfg TGBotConfig) error {
	token := strings.TrimSpace(cfg.BotToken)
	if token == "" {
		return nil
	}
	if err := validateBotToken(token); err != nil {
		return err
	}
	cli, err := newTGHTTPClient(cfg.ProxyURL)
	if err != nil {
		return sanitizeTGError(err, token)
	}
	defer closeHTTPClientIdle(cli)
	cli.Timeout = 10 * time.Second
	return postTGAPIMethod(ctx, cli, token, "setMyCommands", map[string]any{
		"commands": []map[string]string{
			{"command": "otp", "description": "查看最近 5 条验证码与一键复制"},
			{"command": "latest", "description": "查看最新 5 封收件摘要"},
			{"command": "status", "description": "查看全部邮箱在线监听状态"},
			{"command": "help", "description": "查看指令说明"},
		},
	})
}

// SendTelegramBotNotifications 将新到达邮件推送到真实的手机/桌面 Telegram Bot 会话
func SendTelegramBotNotifications(ctx context.Context, msgs []store.MessageSummary, cfg TGBotConfig) error {
	token := strings.TrimSpace(cfg.BotToken)
	chatID := strings.TrimSpace(cfg.ChatID)
	if !cfg.Enabled || token == "" || chatID == "" || len(msgs) == 0 {
		return nil
	}
	if err := validateBotToken(token); err != nil {
		return err
	}

	filtered := make([]store.MessageSummary, 0, len(msgs))
	for _, m := range msgs {
		if cfg.OnlyOTP && m.OTPCode == "" && m.VerifyURL == "" {
			continue
		}
		filtered = append(filtered, m)
	}
	if len(filtered) == 0 {
		return nil
	}

	cli, err := newTGHTTPClient(cfg.ProxyURL)
	if err != nil {
		return sanitizeTGError(err, token)
	}
	defer closeHTTPClientIdle(cli)
	cli.Timeout = 12 * time.Second

	// filtered 按 UID 升序（从旧到新）排列，超出 4 封时优先逐条推送最新的 4 封防止漏掉最新验证码
	limit := len(filtered)
	startIdx := 0
	if limit > 4 {
		startIdx = len(filtered) - 4
		limit = 4
	}
	var firstErr error
	for i := startIdx; i < len(filtered); i++ {
		text, markup := formatTGIncomingMessage(filtered[i], cfg.PublicURL)
		if err := postTGSendMessage(ctx, cli, token, chatID, text, markup); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if startIdx > 0 {
		moreText := fmt.Sprintf("📬 另有 <b>%d</b> 封较早同时到达的新邮件，请打开 TeleMail 面板查看。", startIdx)
		_ = postTGSendMessage(ctx, cli, token, chatID, moreText, nil)
	}
	return sanitizeTGError(firstErr, token)
}

func formatTGIncomingMessage(m store.MessageSummary, publicURL string) (string, any) {
	var sb strings.Builder
	sender := strings.TrimSpace(m.FromName)
	if sender == "" {
		sender = strings.TrimSpace(m.FromAddress)
	}

	if m.OTPCode != "" {
		sb.WriteString(fmt.Sprintf("🔑 <b>验证码:</b> <code>%s</code>\n", html.EscapeString(m.OTPCode)))
	} else if m.VerifyURL != "" {
		sb.WriteString("🔗 <b>收到验证/确认链接邮件</b>\n")
	} else {
		sb.WriteString("📩 <b>新邮件到达</b>\n")
	}

	sb.WriteString(fmt.Sprintf("<b>发件人:</b> %s", html.EscapeString(sender)))
	if m.FromName != "" && m.FromAddress != "" {
		sb.WriteString(fmt.Sprintf(" &lt;%s&gt;", html.EscapeString(m.FromAddress)))
	}
	sb.WriteString("\n")
	if tag := FormatAccountShortTag(m.AccountEmail, m.AccountName); tag != "" {
		sb.WriteString(fmt.Sprintf("<b>收件号:</b> %s %s\n", html.EscapeString(tag), formatTGRecipientHTML(m)))
	} else {
		sb.WriteString(fmt.Sprintf("<b>收件号:</b> %s\n", formatTGRecipientHTML(m)))
	}
	sb.WriteString(fmt.Sprintf("<b>主　题:</b> %s", html.EscapeString(m.Subject)))

	if m.Snippet != "" && m.OTPCode == "" {
		sb.WriteString(fmt.Sprintf("\n\n<i>%s</i>", html.EscapeString(truncateRunes(m.Snippet, 120))))
	}

	var rows [][]map[string]any
	if m.OTPCode != "" {
		// Telegram Bot API 7.11 原生 CopyTextButton：手机/桌面端点击零延迟写入系统剪贴板
		rows = append(rows, []map[string]any{
			{
				"text":      "📋 一键复制 " + m.OTPCode,
				"copy_text": map[string]string{"text": m.OTPCode},
			},
		})
	}
	var linkRow []map[string]any
	if strings.HasPrefix(strings.ToLower(m.VerifyURL), "http") {
		linkRow = append(linkRow, map[string]any{
			"text": "🔗 打开确认/验证链接",
			"url":  m.VerifyURL,
		})
	}
	pub := strings.TrimRight(strings.TrimSpace(publicURL), "/")
	if strings.HasPrefix(strings.ToLower(pub), "http") {
		linkRow = append(linkRow, map[string]any{
			"text": "💬 打开 TeleMail",
			"url":  pub + "/tg",
		})
	}
	if len(linkRow) > 0 {
		rows = append(rows, linkRow)
	}
	if len(rows) == 0 {
		return sb.String(), nil
	}
	return sb.String(), map[string]any{
		"inline_keyboard": rows,
	}
}

func postTGSendMessage(ctx context.Context, cli *http.Client, token, chatID, htmlText string, replyMarkup any) error {
	if err := validateBotToken(token); err != nil {
		return err
	}
	payload := map[string]any{
		"chat_id":                  chatID,
		"text":                     htmlText,
		"parse_mode":               "HTML",
		"disable_web_page_preview": true,
	}
	if replyMarkup != nil {
		payload["reply_markup"] = replyMarkup
	}
	bodyBytes, _ := json.Marshal(payload)

	endpoint := fmt.Sprintf("%s/bot%s/sendMessage", tgAPIBase, token)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return sanitizeTGError(err, token)
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := cli.Do(req)
	if err != nil {
		return sanitizeTGError(fmt.Errorf("连接 Telegram API 失败（若在国内网络请先配置本地代理）: %w", err), token)
	}
	defer resp.Body.Close()

	rawResp, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
	var parsed struct {
		OK          bool   `json:"ok"`
		Description string `json:"description"`
	}
	_ = json.Unmarshal(rawResp, &parsed)
	if resp.StatusCode != http.StatusOK || !parsed.OK {
		desc := parsed.Description
		if desc == "" {
			desc = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
		return sanitizeTGError(fmt.Errorf("Telegram Bot 响应错误: %s", truncateRunes(desc, 200)), token)
	}
	return nil
}

// TGBotPoller 守护协程：监听主人发给 Telegram Bot 的查码指令（/otp /latest /status /help）
type TGBotPoller struct {
	store         *store.Store
	resolveProxy  func(globalProxy string) string
	mu            sync.Mutex
	cancelCurrent context.CancelFunc
	doneCurrent   chan struct{}
	closed        bool
}

// NewTGBotPoller 创建 Telegram Bot 指令轮询守护器
func NewTGBotPoller(st *store.Store, resolveProxy func(globalProxy string) string) *TGBotPoller {
	return &TGBotPoller{
		store:        st,
		resolveProxy: resolveProxy,
	}
}

func (p *TGBotPoller) stopCurrentLocked() {
	if p.cancelCurrent != nil {
		p.cancelCurrent()
		p.cancelCurrent = nil
	}
	if p.doneCurrent != nil {
		<-p.doneCurrent
		p.doneCurrent = nil
	}
}

// Reload 根据最新数据库设置热启动或停止 Telegram Bot 轮询协程
func (p *TGBotPoller) Reload() {
	p.mu.Lock()
	defer p.mu.Unlock()

	p.stopCurrentLocked()
	if p.closed || p.store == nil {
		return
	}

	cfg, err := p.store.GetSettings()
	if err != nil || !cfg.TGBotEnabled {
		return
	}
	token := strings.TrimSpace(cfg.TGBotToken)
	chatID := strings.TrimSpace(cfg.TGChatID)
	if token == "" || chatID == "" {
		return
	}
	if err := validateBotToken(token); err != nil {
		log.Printf("[tgbot] 忽略格式无效的 Bot Token: %v", sanitizeTGError(err, token))
		return
	}

	proxyURL := ""
	if p.resolveProxy != nil {
		proxyURL = p.resolveProxy(cfg.GlobalProxy)
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	p.cancelCurrent = cancel
	p.doneCurrent = done
	obs.GoCritical(nil, "tg_bot_poller", func() {
		defer close(done)
		p.loop(ctx, token, chatID, proxyURL)
	})
}

// Stop 优雅停止 Bot 轮询协程并等待旧轮询循环彻底退出，避免停机后访问已关闭数据库
func (p *TGBotPoller) Stop() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.closed = true
	p.stopCurrentLocked()
}

type tgUpdate struct {
	UpdateID int64 `json:"update_id"`
	Message  *struct {
		MessageID int64  `json:"message_id"`
		Text      string `json:"text"`
		Chat      struct {
			ID int64 `json:"id"`
		} `json:"chat"`
	} `json:"message"`
	CallbackQuery *struct {
		ID      string `json:"id"`
		Data    string `json:"data"`
		Message *struct {
			MessageID int64 `json:"message_id"`
			Chat      struct {
				ID int64 `json:"id"`
			} `json:"chat"`
		} `json:"message"`
	} `json:"callback_query"`
}

const tgLastUpdateKVKeyPrefix = "tg_last_update_id:"

func tgUpdateOffsetKVKey(token string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(token)))
	return tgLastUpdateKVKeyPrefix + hex.EncodeToString(sum[:])[:16]
}

func (p *TGBotPoller) loop(ctx context.Context, token, allowedChatID, proxyURL string) {
	cli, err := newTGHTTPClient(proxyURL)
	if err != nil {
		log.Printf("[tgbot] 初始化代理客户端失败: %v", sanitizeTGError(err, token))
		return
	}
	defer closeHTTPClientIdle(cli)
	cli.Timeout = 35 * time.Second

	offsetKVKey := tgUpdateOffsetKVKey(token)
	var offset int64
	if p.store != nil {
		if saved := p.store.GetRuntimeKV(offsetKVKey); saved != "" {
			if parsed, pErr := strconv.ParseInt(saved, 10, 64); pErr == nil && parsed > 0 {
				offset = parsed
			}
		}
	}

	backoff := 2 * time.Second

	for {
		if ctx.Err() != nil {
			return
		}
		updates, pollErr := fetchTGUpdates(ctx, cli, token, offset)
		if pollErr != nil {
			if ctx.Err() != nil {
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
				if backoff < 30*time.Second {
					backoff *= 2
				}
			}
			continue
		}
		backoff = 2 * time.Second

		for _, u := range updates {
			if ctx.Err() != nil {
				return
			}
			if u.UpdateID >= offset {
				offset = u.UpdateID + 1
				if p.store != nil {
					_ = p.store.SetRuntimeKV(offsetKVKey, strconv.FormatInt(offset, 10))
				}
			}
			if u.CallbackQuery != nil && u.CallbackQuery.Message != nil {
				cbChatID := strconv.FormatInt(u.CallbackQuery.Message.Chat.ID, 10)
				if cbChatID == allowedChatID && strings.HasPrefix(u.CallbackQuery.Data, "otp:refresh") {
					arg := strings.TrimPrefix(u.CallbackQuery.Data, "otp:refresh:")
					if arg == "otp:refresh" {
						arg = ""
					}
					text, markup := p.handleCommandWithMarkup("/otp " + arg)
					_ = postTGAPIMethod(ctx, cli, token, "answerCallbackQuery", map[string]any{
						"callback_query_id": u.CallbackQuery.ID,
						"text":              "已刷新最新验证码",
					})
					if text != "" && ctx.Err() == nil {
						editPayload := map[string]any{
							"chat_id":                  allowedChatID,
							"message_id":               u.CallbackQuery.Message.MessageID,
							"text":                     text + fmt.Sprintf("\n<i>已刷新 %s</i>", time.Now().Local().Format("15:04:05")),
							"parse_mode":               "HTML",
							"disable_web_page_preview": true,
						}
						if markup != nil {
							editPayload["reply_markup"] = markup
						}
						_ = postTGAPIMethod(ctx, cli, token, "editMessageText", editPayload)
					}
				}
				continue
			}
			if u.Message == nil {
				continue
			}
			incomingChatID := strconv.FormatInt(u.Message.Chat.ID, 10)
			// 严格校验仅响应主人绑定的 Chat ID
			if incomingChatID != allowedChatID {
				continue
			}
			text := strings.TrimSpace(u.Message.Text)
			if !strings.HasPrefix(text, "/") {
				continue
			}
			reply, markup := p.handleCommandWithMarkup(text)
			if reply != "" && ctx.Err() == nil {
				_ = postTGSendMessage(ctx, cli, token, allowedChatID, reply, markup)
			}
		}
	}
}

func postTGAPIMethod(ctx context.Context, cli *http.Client, token, method string, payload any) error {
	if err := validateBotToken(token); err != nil {
		return err
	}
	bodyBytes, _ := json.Marshal(payload)
	endpoint := fmt.Sprintf("%s/bot%s/%s", tgAPIBase, token, method)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return sanitizeTGError(err, token)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := cli.Do(req)
	if err != nil {
		return sanitizeTGError(err, token)
	}
	defer resp.Body.Close()
	rawResp, readErr := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if readErr != nil {
		return sanitizeTGError(readErr, token)
	}
	var parsed struct {
		OK          bool   `json:"ok"`
		Description string `json:"description"`
	}
	_ = json.Unmarshal(rawResp, &parsed)
	if resp.StatusCode != http.StatusOK || !parsed.OK {
		desc := strings.TrimSpace(parsed.Description)
		if desc == "" {
			desc = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
		return sanitizeTGError(fmt.Errorf("Telegram Bot %s 响应错误: %s", method, truncateRunes(desc, 200)), token)
	}
	return nil
}

func fetchTGUpdates(ctx context.Context, cli *http.Client, token string, offset int64) ([]tgUpdate, error) {
	if err := validateBotToken(token); err != nil {
		return nil, err
	}
	endpoint := fmt.Sprintf("%s/bot%s/getUpdates?timeout=25&allowed_updates=%%5B%%22message%%22,%%22callback_query%%22%%5D", tgAPIBase, token)
	if offset > 0 {
		endpoint += fmt.Sprintf("&offset=%d", offset)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, sanitizeTGError(err, token)
	}
	resp, err := cli.Do(req)
	if err != nil {
		return nil, sanitizeTGError(err, token)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return nil, sanitizeTGError(err, token)
	}
	var parsed struct {
		OK     bool       `json:"ok"`
		Result []tgUpdate `json:"result"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || !parsed.OK {
		return nil, errors.New("getUpdates 响应异常")
	}
	return parsed.Result, nil
}

func (p *TGBotPoller) handleCommand(rawText string) string {
	text, _ := p.handleCommandWithMarkup(rawText)
	return text
}

func (p *TGBotPoller) handleCommandWithMarkup(rawText string) (string, any) {
	fields := strings.Fields(rawText)
	if len(fields) == 0 {
		return "", nil
	}
	cmd := strings.ToLower(fields[0])
	if at := strings.IndexByte(cmd, '@'); at > 0 {
		cmd = cmd[:at]
	}
	arg := ""
	if len(fields) > 1 {
		arg = strings.TrimSpace(fields[1])
	}

	switch cmd {
	case "/otp", "/code":
		items, err := p.store.QueryAutomationMessages(arg, "", time.Time{}, true, false, 5)
		cbData := "otp:refresh"
		if arg != "" && len(arg) <= 48 {
			cbData = "otp:refresh:" + arg
		}
		if err != nil || len(items) == 0 {
			return "📭 暂无匹配的验证码或验证链接记录。", map[string]any{
				"inline_keyboard": [][]map[string]any{
					{{"text": "🔄 原地刷新", "callback_data": cbData}},
				},
			}
		}
		var sb strings.Builder
		sb.WriteString("🔑 <b>最近验证码与验证信</b>\n\n")
		var rows [][]map[string]any
		topCode := ""
		topURL := ""
		for i, m := range items {
			if i == 0 {
				topCode = m.OTPCode
				topURL = m.VerifyURL
			}
			sender := m.FromName
			if sender == "" {
				sender = m.FromAddress
			}
			sb.WriteString(fmt.Sprintf("%d. ", i+1))
			if m.OTPCode != "" {
				sb.WriteString(fmt.Sprintf("<code>%s</code> · ", html.EscapeString(m.OTPCode)))
			}
			sb.WriteString(fmt.Sprintf("<b>%s</b> → <code>%s</code>\n", html.EscapeString(sender), html.EscapeString(effectiveRecipient(m))))
			sb.WriteString(fmt.Sprintf("   %s (%s)\n", html.EscapeString(m.Subject), m.ReceivedAt.Local().Format("01-02 15:04")))
			if m.VerifyURL != "" {
				sb.WriteString(fmt.Sprintf("   <a href=\"%s\">打开验证链接</a>\n", html.EscapeString(m.VerifyURL)))
			}
		}
		if topCode != "" {
			rows = append(rows, []map[string]any{
				{
					"text":      "📋 一键复制最新码 " + topCode,
					"copy_text": map[string]string{"text": topCode},
				},
			})
		}
		var bottomRow []map[string]any
		if strings.HasPrefix(strings.ToLower(topURL), "http") {
			bottomRow = append(bottomRow, map[string]any{
				"text": "🔗 确认链接",
				"url":  topURL,
			})
		}
		bottomRow = append(bottomRow, map[string]any{
			"text":          "🔄 原地刷新",
			"callback_data": cbData,
		})
		rows = append(rows, bottomRow)
		return sb.String(), map[string]any{
			"inline_keyboard": rows,
		}

	case "/latest":
		items, err := p.store.QueryAutomationMessages(arg, "", time.Time{}, false, false, 5)
		if err != nil || len(items) == 0 {
			return "📭 暂无最近收件记录。", nil
		}
		var sb strings.Builder
		sb.WriteString("📬 <b>最新 5 封收件</b>\n\n")
		for i, m := range items {
			sender := m.FromName
			if sender == "" {
				sender = m.FromAddress
			}
			sb.WriteString(fmt.Sprintf("%d. <b>%s</b> → <code>%s</code>\n   %s (%s)\n",
				i+1,
				html.EscapeString(sender),
				html.EscapeString(effectiveRecipient(m)),
				html.EscapeString(m.Subject),
				m.ReceivedAt.Local().Format("01-02 15:04"),
			))
		}
		return sb.String(), nil

	case "/status", "/accounts":
		accs, err := p.store.ListAccounts()
		if err != nil || len(accs) == 0 {
			return "尚未绑定任何邮箱账号。", nil
		}
		counts, _ := p.store.GetOverviewCounts()
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("📡 <b>MailLite 在线状态</b>\n总邮件 %d · 未读 %d · 验证码 %d\n\n", counts.Total, counts.Unread, counts.OTP))
		for _, a := range accs {
			dot := "🟢"
			if !a.Enabled {
				dot = "⚪️"
			} else if a.Status == "error" {
				dot = "🔴"
			} else if a.Status != "listening" {
				dot = "🟡"
			}
			sb.WriteString(fmt.Sprintf("%s <code>%s</code> (未读 %d)\n", dot, html.EscapeString(a.Email), a.UnreadCount))
		}
		return sb.String(), nil

	case "/start", "/help":
		return "🤖 <b>TeleMail 接码助手已连接</b>\n\n可用指令：\n• <code>/otp</code> — 查看最近 5 条验证码/验证链接（可加邮箱过滤如 <code>/otp foo@example.com</code>）\n• <code>/latest</code> — 查看最新 5 封邮件摘要\n• <code>/status</code> — 查看全部挂载邮箱在线监听状态", nil
	}
	return "", nil
}

func formatTGRecipientHTML(m store.MessageSummary) string {
	to := strings.TrimSpace(m.ToAddress)
	acc := strings.TrimSpace(m.AccountEmail)
	if to != "" && acc != "" && !strings.EqualFold(to, acc) {
		return fmt.Sprintf("<code>%s</code> (<code>%s</code>)", html.EscapeString(to), html.EscapeString(acc))
	}
	if to != "" {
		return fmt.Sprintf("<code>%s</code>", html.EscapeString(to))
	}
	return fmt.Sprintf("<code>%s</code>", html.EscapeString(acc))
}
