//go:build darwin

package notify

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"time"

	"mailbox-hub/internal/store"
)

// SendDesktopNotifications 在收到增量新邮件时触发 macOS 原生通知横幅（批量到达自动合并防刷屏）
func SendDesktopNotifications(msgs []store.MessageSummary, sound bool, autoCopyOTP bool) {
	if len(msgs) == 0 {
		return
	}

	// msgs 按 IMAP UID 升序（从旧到新）排列，倒序遍历提取最新一封带验证码的邮件写入系统剪贴板
	if autoCopyOTP {
		for i := len(msgs) - 1; i >= 0; i-- {
			if msgs[i].OTPCode != "" {
				_ = copyToClipboard(msgs[i].OTPCode)
				break
			}
		}
	}

	if len(msgs) > 3 {
		otpCount := 0
		var latestOTP string
		latestMsg := msgs[len(msgs)-1]
		for i := len(msgs) - 1; i >= 0; i-- {
			if msgs[i].OTPCode != "" {
				otpCount++
				if latestOTP == "" {
					latestOTP = msgs[i].OTPCode
					latestMsg = msgs[i]
				}
			}
		}
		title := fmt.Sprintf("收到 %d 封新邮件", len(msgs))
		subtitle := latestMsg.AccountEmail
		if latestOTP != "" {
			title = fmt.Sprintf("最新验证码 %s（共 %d 封新邮件）", latestOTP, len(msgs))
		} else if otpCount > 0 {
			subtitle = fmt.Sprintf("其中包含 %d 封验证码邮件", otpCount)
		}
		body := latestMsg.Subject
		if body == "" {
			body = latestMsg.Snippet
		}
		_ = triggerOSAScriptNotification(title, subtitle, body, sound)
		return
	}

	for _, m := range msgs {
		sender := m.FromName
		if sender == "" {
			sender = m.FromAddress
		}
		if sender == "" {
			sender = "新邮件"
		}

		title := sender
		if m.OTPCode != "" {
			title = fmt.Sprintf("验证码 %s · %s", m.OTPCode, sender)
		}
		subtitle := fmt.Sprintf("收件号: %s", m.AccountEmail)
		body := m.Subject
		if strings.TrimSpace(body) == "" {
			body = m.Snippet
		}
		if strings.TrimSpace(body) == "" {
			body = "（无主题）"
		}
		_ = triggerOSAScriptNotification(title, subtitle, body, sound)
	}
}

func triggerOSAScriptNotification(title, subtitle, body string, sound bool) error {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()

	script := fmt.Sprintf(
		`display notification %s with title %s subtitle %s`,
		appleScriptQuote(truncateRunes(body, 120)),
		appleScriptQuote(truncateRunes(title, 60)),
		appleScriptQuote(truncateRunes(subtitle, 60)),
	)
	if sound {
		script += ` sound name "Glass"`
	}
	return exec.CommandContext(ctx, "/usr/bin/osascript", "-e", script).Run()
}

func copyToClipboard(text string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "/usr/bin/pbcopy")
	cmd.Stdin = strings.NewReader(text)
	return cmd.Run()
}

func appleScriptQuote(s string) string {
	clean := strings.NewReplacer(
		`\`, `\\`,
		`"`, `\"`,
		"\r", " ",
		"\n", " ",
	).Replace(s)
	return `"` + clean + `"`
}

func truncateRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > max {
		return string(r[:max]) + "…"
	}
	return string(r)
}
