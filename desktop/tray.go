package main

import (
	"fmt"
	"runtime"
	"strconv"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/dock"

	"mailbox-hub/desktop/assets"
	"mailbox-hub/internal/config"
)

func (c *DesktopController) initSystemTray() {
	c.mu.RLock()
	wailsApp := c.wailsApp
	c.mu.RUnlock()
	if wailsApp == nil || wailsApp.SystemTray == nil {
		return
	}

	tray := wailsApp.SystemTray.New()
	c.mu.Lock()
	c.tray = tray
	c.mu.Unlock()

	tray.OnClick(func() {
		if runtime.GOOS == "darwin" {
			tray.OpenMenu()
			return
		}
		c.toggleMainWindow()
	})
	tray.OnDoubleClick(func() {
		c.ensureMainWindow("")
	})

	c.refreshTrayAndBadge()
}

func (c *DesktopController) refreshTrayAndBadge() {
	c.mu.RLock()
	quitting := c.quitting
	tray := c.tray
	dockSvc := c.dockSvc
	appStarted := c.appStarted
	unread := c.unreadCount
	lang := c.cfg.Language
	c.mu.RUnlock()

	if quitting {
		return
	}

	// 注意：Wails v3 macOS dock.setBadge 内部调用 dispatch_sync(dispatch_get_main_queue())，
	// 必须在 RunLoop 已启动（appStarted==true）且在非主线程协程中异步调用，否则会触发 libdispatch SIGTRAP
	if dockSvc != nil && appStarted {
		go func(svc *dock.DockService, count int) {
			if count > 0 {
				label := strconv.Itoa(count)
				if count > 99 {
					label = "99+"
				}
				_ = svc.SetBadge(label)
			} else {
				_ = svc.RemoveBadge()
			}
		}(dockSvc, unread)
	}

	if tray == nil {
		return
	}

	switch runtime.GOOS {
	case "darwin":
		if unread > 0 {
			tray.SetIcon(assets.TrayMacUnreadPNG)
			if unread > 99 {
				tray.SetLabel(" 99+")
			} else {
				tray.SetLabel(" " + strconv.Itoa(unread))
			}
		} else {
			tray.SetTemplateIcon(assets.TrayMacTemplatePNG)
			tray.SetLabel("")
		}
	case "windows":
		if unread > 0 {
			tray.SetIcon(assets.TrayColorUnreadICO)
		} else {
			tray.SetIcon(assets.TrayColorICO)
		}
	default:
		if unread > 0 {
			tray.SetIcon(assets.TrayColorUnreadPNG)
		} else {
			tray.SetIcon(assets.TrayColorPNG)
		}
	}

	if unread > 0 {
		if lang == "en" {
			tray.SetTooltip(fmt.Sprintf("%s · %d unread", desktopAppName, unread))
		} else {
			tray.SetTooltip(fmt.Sprintf("%s · %d 封未读", desktopAppName, unread))
		}
	} else {
		tray.SetTooltip(desktopAppName)
	}

	c.refreshTrayMenu()
}

func (c *DesktopController) refreshTrayMenu() {
	c.mu.RLock()
	quitting := c.quitting
	tray := c.tray
	wailsApp := c.wailsApp
	lang := c.cfg.Language
	unread := c.unreadCount
	otp := c.latestOTP
	mode := c.activeMode
	port := c.activePort
	c.mu.RUnlock()

	if quitting || tray == nil || wailsApp == nil {
		return
	}

	tr := func(zh, en string) string {
		if lang == "en" {
			return en
		}
		return zh
	}

	menu := wailsApp.NewMenu()

	openLabel := tr("打开 "+desktopAppName, "Open "+desktopAppName)
	if unread > 0 {
		openLabel = tr(fmt.Sprintf("打开 %s (%d 未读)", desktopAppName, unread), fmt.Sprintf("Open %s (%d unread)", desktopAppName, unread))
	}
	menu.Add(openLabel).OnClick(func(_ *application.Context) {
		c.ensureMainWindow("")
	})

	// 托盘独门高频项：15 分钟内的新验证码直接显示在托盘菜单，点一下秒复制无需开窗
	if otp.Code != "" && (otp.ReceivedAt.IsZero() || time.Since(otp.ReceivedAt) <= 30*time.Minute) {
		senderTag := otp.Sender
		if senderTag != "" {
			senderTag = " · " + senderTag
		}
		codeCopy := otp.Code
		menu.Add(tr(
			fmt.Sprintf("复制最新验证码：%s%s", codeCopy, senderTag),
			fmt.Sprintf("Copy Latest OTP: %s%s", codeCopy, senderTag),
		)).OnClick(func(_ *application.Context) {
			_ = c.CopyText(codeCopy)
		})
	}

	if !config.IsLite {
		menu.Add(tr("撰写新邮件", "Compose New Email")).OnClick(func(_ *application.Context) {
			c.ensureMainWindow("")
			c.emitHostNavigate(map[string]any{"compose": true})
		})
	}

	menu.Add(tr("打开「验证码速递 Bot」", "Open OTP Express Bot")).OnClick(func(_ *application.Context) {
		c.openMainWindowAtRoute("/tg?chat=otp")
		go func() {
			time.Sleep(250 * time.Millisecond)
			c.emitHostNavigate(map[string]any{"route": "/tg", "chat": "otp_bot"})
		}()
	})

	menu.Add(tr("立即同步全部邮箱", "Sync All Mailboxes Now")).OnClick(func(_ *application.Context) {
		c.triggerSyncAll()
	})

	menu.AddSeparator()

	menu.Add(tr("TeleMail 对话视图 (/tg)", "TeleMail Chat View (/tg)")).OnClick(func(_ *application.Context) {
		c.openMainWindowAtRoute("/tg")
	})
	menu.Add(tr("三岛收件工作台 (/)", "3-Island Workbench (/)")).OnClick(func(_ *application.Context) {
		c.openMainWindowAtRoute("/")
	})

	menu.AddSeparator()

	statusText := tr(fmt.Sprintf("模式：本地托管 (:%d)", port), fmt.Sprintf("Mode: Local Kernel (:%d)", port))
	switch mode {
	case "attach":
		statusText = tr(fmt.Sprintf("模式：已附着后台服务 (:%d)", port), fmt.Sprintf("Mode: Attached Service (:%d)", port))
	case "remote":
		statusText = tr("模式：连接远程服务器", "Mode: Remote Server")
	}
	menu.Add(statusText).SetEnabled(false)

	if wailsApp.Autostart != nil {
		enabled, err := wailsApp.Autostart.IsEnabled()
		if err == nil {
			item := menu.AddCheckbox(tr("开机自动启动", "Launch at Login"), enabled)
			item.OnClick(func(_ *application.Context) {
				cur, _ := wailsApp.Autostart.IsEnabled()
				if cur {
					_ = wailsApp.Autostart.Disable()
				} else {
					_ = wailsApp.Autostart.Enable()
				}
				c.refreshTrayMenu()
			})
		}
	}

	menu.AddSeparator()

	menu.Add(tr("退出 "+desktopAppName, "Quit "+desktopAppName)).OnClick(func(_ *application.Context) {
		c.quitApplication()
	})

	tray.SetMenu(menu)
}
