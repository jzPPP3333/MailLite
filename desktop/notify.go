package main

import (
	"fmt"
	"log"
	"time"

	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"mailbox-hub/internal/notify"
)

func (c *DesktopController) setupNotificationCallbacks() {
	c.mu.RLock()
	svc := c.notifySvc
	c.mu.RUnlock()
	if svc == nil {
		return
	}

	// 仅在首次需要时异步请求系统通知权限，不阻塞冷启动窗口呈现
	go func() {
		authorized, err := svc.CheckNotificationAuthorization()
		if err == nil && !authorized {
			_, _ = svc.RequestNotificationAuthorization()
		}
	}()

	svc.OnNotificationResponse(func(result notifications.NotificationResult) {
		if result.Error != nil {
			return
		}
		notifID := result.Response.ID
		c.mu.Lock()
		payload, ok := c.notifTargets[notifID]
		delete(c.notifTargets, notifID)
		c.mu.Unlock()

		// 点击原生系统通知：立即唤醒或重建主窗，并直达对应邮件/会话/验证码速递 Bot
		c.ensureMainWindow("")
		if !ok {
			return
		}
		nav := map[string]any{}
		if payload.OTPCode != "" {
			nav["chat"] = "otp_bot"
			nav["route"] = "/tg"
		}
		if payload.MessageID > 0 {
			nav["message_id"] = payload.MessageID
		}
		if payload.SenderKey != "" {
			nav["sender_key"] = payload.SenderKey
		}
		if len(nav) > 0 {
			go func() {
				// 若是从省内存销毁状态刚重建的窗口，留出短暂挂载缓冲后再派发定位
				time.Sleep(350 * time.Millisecond)
				c.emitHostNavigate(nav)
			}()
		}
	})
}

// DispatchDesktopNotify 统一承接单进程内存回调或 SSE 事件：自动拷码 + 刷新托盘最新 OTP + 发送跨平台原生系统通知
func (c *DesktopController) DispatchDesktopNotify(payload notify.DesktopNotifyPayload) {
	if payload.OTPCode != "" {
		c.recordLatestOTP(payload.OTPCode, payload.SenderName, payload.VerifyURL, payload.MessageID)
		if payload.AutoCopyOTP {
			_ = c.CopyText(payload.OTPCode)
		}
	}

	c.mu.RLock()
	svc := c.notifySvc
	c.mu.RUnlock()
	if svc == nil {
		return
	}

	notifID := fmt.Sprintf("maillite-%d-%d", payload.MessageID, time.Now().UnixNano())
	c.mu.Lock()
	if len(c.notifTargets) > 64 {
		c.notifTargets = make(map[string]notify.DesktopNotifyPayload)
	}
	c.notifTargets[notifID] = payload
	c.mu.Unlock()

	opts := notifications.NotificationOptions{
		ID:       notifID,
		Title:    payload.Title,
		Subtitle: payload.Subtitle,
		Body:     payload.Body,
		ThreadID: "maillite-inbox",
	}
	if !payload.Sound {
		opts.Sound = &notifications.NotificationSound{Silent: true}
	}
	if err := svc.SendNotification(opts); err != nil {
		log.Printf("[desktop-notify] 原生通知发送警告: %v", err)
	}
}
