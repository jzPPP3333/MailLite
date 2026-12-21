package notify

import (
	"fmt"
	"strings"

	"mailbox-hub/internal/store"
)

// DesktopNotifyPayload 描述供桌面壳（Wails v3 原生通知 / 托盘红点 / 自动拷码）及 SSE 消费的结构化通知事件
type DesktopNotifyPayload struct {
	Title       string `json:"title"`
	Subtitle    string `json:"subtitle"`
	Body        string `json:"body"`
	Sound       bool   `json:"sound"`
	AutoCopyOTP bool   `json:"auto_copy_otp"`
	OTPCode     string `json:"otp_code,omitempty"`
	VerifyURL   string `json:"verify_url,omitempty"`
	SenderName  string `json:"sender_name,omitempty"`
	SenderKey   string `json:"sender_key,omitempty"`
	MessageID   int64  `json:"message_id,omitempty"`
	AccountID   int64  `json:"account_id,omitempty"`
	Count       int    `json:"count"`
}

// BuildDesktopNotifyPayloads 将本批到达的新邮件汇总为跨平台一致的通知列表（>3 封自动合并防刷屏）
func BuildDesktopNotifyPayloads(msgs []store.MessageSummary, sound bool, autoCopyOTP bool) []DesktopNotifyPayload {
	if len(msgs) == 0 {
		return nil
	}

	var latestOTP string
	var latestOTPVerify string
	var latestOTPSender string
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].OTPCode != "" {
			latestOTP = msgs[i].OTPCode
			latestOTPVerify = msgs[i].VerifyURL
			latestOTPSender = resolveSenderDisplay(msgs[i])
			break
		}
	}

	if len(msgs) > 3 {
		otpCount := 0
		latestMsg := msgs[len(msgs)-1]
		for i := len(msgs) - 1; i >= 0; i-- {
			if msgs[i].OTPCode != "" {
				otpCount++
				if latestMsg.OTPCode == "" {
					latestMsg = msgs[i]
				}
			}
		}
		title := fmt.Sprintf("收到 %d 封新邮件", len(msgs))
		subtitle := latestMsg.AccountEmail
		if tag := FormatAccountShortTag(latestMsg.AccountEmail, latestMsg.AccountName); tag != "" {
			subtitle = tag + " " + subtitle
		}
		if latestOTP != "" {
			title = fmt.Sprintf("最新验证码 %s（共 %d 封新邮件）", latestOTP, len(msgs))
		} else if otpCount > 0 {
			subtitle = fmt.Sprintf("其中包含 %d 封验证码邮件", otpCount)
		}
		body := strings.TrimSpace(latestMsg.Subject)
		if body == "" {
			body = strings.TrimSpace(latestMsg.Snippet)
		}
		if body == "" {
			body = "（无主题）"
		}
		sender := latestOTPSender
		if sender == "" {
			sender = resolveSenderDisplay(latestMsg)
		}
		return []DesktopNotifyPayload{
			{
				Title:       truncateNotifyRunes(title, 60),
				Subtitle:    truncateNotifyRunes(subtitle, 60),
				Body:        truncateNotifyRunes(body, 120),
				Sound:       sound,
				AutoCopyOTP: autoCopyOTP && latestOTP != "",
				OTPCode:     latestOTP,
				VerifyURL:   latestOTPVerify,
				SenderName:  sender,
				SenderKey:   store.ComputeSenderKey(latestMsg.FromAddress, latestMsg.FromName),
				MessageID:   latestMsg.ID,
				AccountID:   latestMsg.AccountID,
				Count:       len(msgs),
			},
		}
	}

	out := make([]DesktopNotifyPayload, 0, len(msgs))
	for i, m := range msgs {
		sender := resolveSenderDisplay(m)
		title := sender
		if m.OTPCode != "" {
			title = fmt.Sprintf("验证码 %s · %s", m.OTPCode, sender)
		}
		subtitle := fmt.Sprintf("收件号: %s", m.AccountEmail)
		if tag := FormatAccountShortTag(m.AccountEmail, m.AccountName); tag != "" {
			subtitle = tag + " " + subtitle
		}
		body := strings.TrimSpace(m.Subject)
		if body == "" {
			body = strings.TrimSpace(m.Snippet)
		}
		if body == "" {
			body = "（无主题）"
		}
		shouldCopy := autoCopyOTP && m.OTPCode != "" && m.OTPCode == latestOTP && i == lastOTPIndex(msgs)
		out = append(out, DesktopNotifyPayload{
			Title:       truncateNotifyRunes(title, 60),
			Subtitle:    truncateNotifyRunes(subtitle, 60),
			Body:        truncateNotifyRunes(body, 120),
			Sound:       sound,
			AutoCopyOTP: shouldCopy,
			OTPCode:     m.OTPCode,
			VerifyURL:   m.VerifyURL,
			SenderName:  sender,
			SenderKey:   store.ComputeSenderKey(m.FromAddress, m.FromName),
			MessageID:   m.ID,
			AccountID:   m.AccountID,
			Count:       1,
		})
	}
	return out
}

func lastOTPIndex(msgs []store.MessageSummary) int {
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].OTPCode != "" {
			return i
		}
	}
	return -1
}

func resolveSenderDisplay(m store.MessageSummary) string {
	sender := strings.TrimSpace(m.FromName)
	if sender == "" {
		sender = strings.TrimSpace(m.FromAddress)
	}
	if sender == "" {
		return "新邮件"
	}
	return sender
}

func truncateNotifyRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > max {
		return string(r[:max]) + "…"
	}
	return string(r)
}
