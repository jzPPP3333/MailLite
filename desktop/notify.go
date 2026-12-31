package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/server"
	"mailbox-hub/internal/store"
)

type desktopNotificationBackend interface {
	CheckNotificationAuthorization() (bool, error)
	RequestNotificationAuthorization() (bool, error)
	SendNotification(options notifications.NotificationOptions) error
}

type hostPermissionError struct {
	msg string
}

func (e hostPermissionError) Error() string {
	return e.msg
}

func (e hostPermissionError) Unwrap() error {
	return server.ErrHostPermissionDenied
}

func (c *DesktopController) activeNotifyBackend() desktopNotificationBackend {
	c.mu.RLock()
	override := c.notifyBackendOverride
	svc := c.notifySvc
	c.mu.RUnlock()
	if override != nil {
		return override
	}
	if svc != nil {
		return svc
	}
	return nil
}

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
		c.handleNotificationClick(result.Response.ID)
	})
}

// mainWindowReadyForNotificationLocked 判断主窗口当前是否是可复用的已加载窗口（调用方须持有 c.mu）。
// 已卸载成空白页或正在释放流程中的窗口都会在 ensureMainWindow 里整页重载，不能视作「已有窗口」。
func (c *DesktopController) mainWindowReadyForNotificationLocked() bool {
	win := c.mainWin
	return win != nil && !c.mainWinBlank && c.closingAfterRelease != win && c.idleReleasingWin != win
}

// handleNotificationClick 处理点击原生系统通知：立即唤醒或重建主窗，并通过带参路由 + 事件双通道直达对应邮件/会话/验证码速递 Bot
func (c *DesktopController) handleNotificationClick(notifID string) {
	c.mu.Lock()
	payload, ok := c.notifTargets[notifID]
	delete(c.notifTargets, notifID)
	lastRoute := c.cfg.LastRoute
	hasExistingWin := c.mainWindowReadyForNotificationLocked()
	c.mu.Unlock()

	if !ok {
		c.ensureMainWindow("")
		return
	}
	prefRoute := effectiveWindowRoute(lastRoute)
	initRoute := ""
	nav := map[string]any{}
	if payload.OTPCode != "" {
		nav["chat"] = "otp_bot"
		nav["route"] = "/tg"
		if payload.MessageID > 0 {
			initRoute = fmt.Sprintf("/tg?chat=otp&message_id=%d", payload.MessageID)
		} else {
			initRoute = "/tg?chat=otp"
		}
	} else if payload.MessageID > 0 || payload.SenderKey != "" {
		nav["route"] = prefRoute
		if !hasExistingWin {
			if prefRoute == "/tg" {
				q := url.Values{}
				if strings.TrimSpace(payload.SenderKey) != "" {
					q.Set("sender", strings.TrimSpace(payload.SenderKey))
				}
				if payload.MessageID > 0 {
					q.Set("message_id", fmt.Sprintf("%d", payload.MessageID))
				}
				if enc := q.Encode(); enc != "" {
					initRoute = "/tg?" + enc
				} else {
					initRoute = "/tg"
				}
			} else if payload.MessageID > 0 {
				initRoute = fmt.Sprintf("/?ui=classic&message_id=%d", payload.MessageID)
			}
		}
	}
	if payload.MessageID > 0 {
		nav["message_id"] = payload.MessageID
	}
	if payload.SenderKey != "" {
		nav["sender_key"] = payload.SenderKey
	}
	c.ensureMainWindow(initRoute)
	if len(nav) > 0 {
		go func() {
			// 若是从省内存销毁状态刚重建或跨视图切换的窗口，留出短暂挂载缓冲后再派发定位
			time.Sleep(350 * time.Millisecond)
			c.emitHostNavigate(nav)
		}()
	}
}

func buildDesktopNotificationOptions(goos string, notifID string, payload notify.DesktopNotifyPayload) notifications.NotificationOptions {
	title := strings.TrimSpace(payload.Title)
	sub := strings.TrimSpace(payload.Subtitle)
	body := strings.TrimSpace(payload.Body)

	opts := notifications.NotificationOptions{
		ID:       notifID,
		Title:    title,
		Subtitle: sub,
		Body:     body,
		ThreadID: "maillite-inbox",
	}

	switch goos {
	case "windows":
		// Wails v3.1.0 在 Windows 下为非空 ThreadID 生成的 <header> 缺少必填的 arguments 属性，
		// 会导致 Windows 11 Toast XML 校验失败并降级为「新通知」；同时 Windows 忽略 Subtitle，需合并入 Body。
		opts.ThreadID = ""
		opts.Subtitle = ""
		if sub != "" && body != "" {
			if !strings.HasPrefix(body, sub) {
				opts.Body = sub + "\n" + body
			} else {
				opts.Body = body
			}
		} else if sub != "" {
			opts.Body = sub
		} else {
			opts.Body = body
		}
	case "linux":
		// Wails Linux 端原生拼接 Subtitle + "\n" + Body，并将 ThreadID 作为 freedesktop category hint
		opts.ThreadID = "email.arrived"
	}

	if !payload.Sound {
		opts.Sound = &notifications.NotificationSound{Silent: true}
	}
	return opts
}

func (c *DesktopController) sendDesktopNotificationPayload(svc desktopNotificationBackend, payload notify.DesktopNotifyPayload) error {
	notifID := fmt.Sprintf("maillite-%d-%d", payload.MessageID, time.Now().UnixNano())
	c.mu.Lock()
	if c.notifTargets == nil || len(c.notifTargets) > 64 {
		c.notifTargets = make(map[string]notify.DesktopNotifyPayload)
	}
	c.notifTargets[notifID] = payload
	c.mu.Unlock()

	opts := buildDesktopNotificationOptions(runtime.GOOS, notifID, payload)
	return svc.SendNotification(opts)
}

// DispatchDesktopNotify 统一承接单进程内存回调或 SSE 事件：自动拷码 + 刷新托盘最近 OTP/确认链接 + 发送跨平台原生系统通知
func (c *DesktopController) DispatchDesktopNotify(payload notify.DesktopNotifyPayload) {
	c.mu.RLock()
	quitting := c.quitting
	c.mu.RUnlock()
	if quitting {
		return
	}

	if config.IsLite {
		if payload.OTPCode != "" || payload.VerifyURL != "" {
			c.recordLatestOTP(payload.OTPCode, payload.SenderName, payload.VerifyURL, payload.MessageID)
		}
		// 免打扰期间仅静默入队最近历史并刷新托盘，绝不顶替剪贴板也不弹系统通知
		if c.IsAutoCopyDNDActive() {
			return
		}
		if payload.AutoCopyOTP && payload.OTPCode != "" {
			_ = c.CopyConcealedOTP(payload.OTPCode)
		}
	} else if payload.OTPCode != "" {
		c.recordLatestOTP(payload.OTPCode, payload.SenderName, "", payload.MessageID)
		if payload.AutoCopyOTP {
			_ = c.CopyText(payload.OTPCode)
		}
	}

	svc := c.activeNotifyBackend()
	if svc == nil {
		return
	}
	if err := c.sendDesktopNotificationPayload(svc, payload); err != nil {
		log.Printf("[desktop-notify] 原生通知发送警告: %v", err)
	}
}

// SendTestNotification 主动核验或请求宿主系统通知权限并发送原生测试横幅；未授权时返回包装了 server.ErrHostPermissionDenied 的明确提示
func (c *DesktopController) SendTestNotification(_ context.Context, sound bool) error {
	c.mu.RLock()
	lang := c.cfg.Language
	eng := c.engine
	c.mu.RUnlock()

	svc := c.activeNotifyBackend()
	if svc == nil {
		if lang == "en" {
			return errors.New("Native notification service is not ready")
		}
		return errors.New("原生通知服务尚未就绪")
	}

	authorized, err := svc.CheckNotificationAuthorization()
	if err == nil && !authorized {
		authorized, err = svc.RequestNotificationAuthorization()
	}
	if err != nil || !authorized {
		if lang == "en" {
			return hostPermissionError{
				msg: "System notification permission is disabled. Please allow notifications for MailLite in System Notification Settings.",
			}
		}
		return hostPermissionError{
			msg: "系统通知权限未开启，请在系统通知设置中允许 MailLite 发送通知",
		}
	}

	var latestID int64
	if eng != nil && eng.Store() != nil {
		if items, _, qErr := eng.Store().ListMessages(store.MessageQuery{Limit: 1, Offset: 0}); qErr == nil && len(items) > 0 {
			latestID = items[0].ID
		}
	}

	payload := notify.DesktopNotifyPayload{
		Title:      "验证码 884820 · MailLite",
		Subtitle:   "系统原生通知测试",
		Body:       "原生桌面通知与验证码提醒已就绪（点击可定位邮件）",
		Sound:      sound,
		OTPCode:    "884820",
		SenderName: "MailLite",
		MessageID:  latestID,
		Count:      1,
	}
	if lang == "en" {
		payload.Title = "Code 884820 · MailLite"
		payload.Subtitle = "Native Notification Test"
		payload.Body = "Native desktop notifications and OTP alerts are ready (click to locate mail)"
	}

	return c.sendDesktopNotificationPayload(svc, payload)
}

func buildOpenNotificationSettingsCommand(goos, lang string, lookPath func(string) (string, error)) (*exec.Cmd, error) {
	switch goos {
	case "darwin":
		return exec.Command("/usr/bin/open", "x-apple.systempreferences:com.apple.Notifications-Settings.extension"), nil
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", "ms-settings:notifications"), nil
	default:
		if lookPath == nil {
			lookPath = exec.LookPath
		}
		type linuxCandidate struct {
			bin  string
			args []string
		}
		for _, cand := range []linuxCandidate{
			{bin: "gnome-control-center", args: []string{"notifications"}},
			{bin: "systemsettings", args: []string{"kcm_notifications"}},
			{bin: "systemsettings5", args: []string{"kcm_notifications"}},
			{bin: "xfce4-notifyd-config", args: nil},
		} {
			if p, err := lookPath(cand.bin); err == nil && p != "" {
				return exec.Command(p, cand.args...), nil
			}
		}
		if lang == "en" {
			return nil, errors.New("Automatic opening of notification settings is not supported on this desktop environment. Please open System Settings manually.")
		}
		return nil, errors.New("当前桌面环境暂不支持自动打开通知设置，请在系统设置中手动开启通知权限")
	}
}

// OpenNotificationSettings 打开当前操作系统的应用通知权限设置面板
func (c *DesktopController) OpenNotificationSettings() error {
	c.mu.RLock()
	starter := c.execStarter
	lang := c.cfg.Language
	c.mu.RUnlock()

	if runtime.GOOS == "windows" && starter == nil {
		return openOSPathOrURL("ms-settings:notifications")
	}
	cmd, err := buildOpenNotificationSettingsCommand(runtime.GOOS, lang, exec.LookPath)
	if err != nil {
		return err
	}
	if starter == nil {
		starter = startAndReap
	}
	return starter(cmd)
}
