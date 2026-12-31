package main

import (
	"runtime"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"mailbox-hub/internal/config"
)

// installAppMenu 配置 macOS 原生顶部菜单（必须包含 EditMenu 以确保 WKWebView 中 Cmd+C/V/X/A/Z 100% 原生工作）
func (c *DesktopController) installAppMenu() {
	if runtime.GOOS != "darwin" {
		return
	}
	c.mu.RLock()
	wailsApp := c.wailsApp
	lang := c.cfg.Language
	c.mu.RUnlock()
	if wailsApp == nil {
		return
	}

	tr := func(zh, en string) string {
		if lang == "en" {
			return en
		}
		return zh
	}

	menu := wailsApp.NewMenu()
	menu.AddRole(application.AppMenu)
	menu.AddRole(application.EditMenu)

	viewMenu := menu.AddSubmenu(tr("视图", "View"))
	if !config.IsLite {
		viewMenu.Add(tr("撰写新邮件...", "New Message...")).SetAccelerator("CmdOrCtrl+N").OnClick(func(_ *application.Context) {
			c.ensureMainWindow("")
			c.emitHostNavigate(map[string]any{"compose": true})
		})
		viewMenu.AddSeparator()
	}
	viewMenu.Add(tr("全局搜索与命令面板...", "Command Palette...")).SetAccelerator("CmdOrCtrl+K").OnClick(func(_ *application.Context) {
		c.ensureMainWindow("")
		c.emitHostNavigate(map[string]any{"open_palette": true})
	})
	viewMenu.AddSeparator()
	viewMenu.Add(tr("TeleMail 对话视图", "TeleMail Chat View")).SetAccelerator("CmdOrCtrl+1").OnClick(func(_ *application.Context) {
		c.openMainWindowAtRoute("/tg")
	})
	viewMenu.Add(tr("三岛收件工作台", "3-Island Workbench")).SetAccelerator("CmdOrCtrl+2").OnClick(func(_ *application.Context) {
		c.openMainWindowAtRoute("/")
	})
	viewMenu.Add(tr("验证码速递 Bot", "OTP Express Bot")).SetAccelerator("CmdOrCtrl+3").OnClick(func(_ *application.Context) {
		c.openMainWindowAtRoute("/tg?chat=otp")
		go func() {
			time.Sleep(250 * time.Millisecond)
			c.emitHostNavigate(map[string]any{"route": "/tg", "chat": "otp_bot"})
		}()
	})
	viewMenu.AddSeparator()
	viewMenu.Add(tr("立即同步全部邮箱", "Sync All Mailboxes")).SetAccelerator("CmdOrCtrl+Shift+S").OnClick(func(_ *application.Context) {
		c.triggerSyncAll()
	})
	viewMenu.Add(tr("重新加载界面", "Reload Window")).SetAccelerator("CmdOrCtrl+R").OnClick(func(_ *application.Context) {
		c.mu.RLock()
		win := c.mainWin
		c.mu.RUnlock()
		if win != nil {
			win.ForceReload()
		}
	})
	viewMenu.Add(tr("释放内存", "Release Memory")).SetAccelerator("CmdOrCtrl+Shift+M").OnClick(func(_ *application.Context) {
		c.releaseMainWindowMemoryNow()
	})
	viewMenu.AddSeparator()
	viewMenu.Add(tr("打开偏好设置", "Settings...")).SetAccelerator("CmdOrCtrl+,").OnClick(func(_ *application.Context) {
		c.ensureMainWindow("")
		c.emitHostNavigate(map[string]any{"open_settings": true})
	})

	windowMenu := menu.AddSubmenu(tr("窗口", "Window"))
	windowMenu.Add(tr("最小化", "Minimize")).SetAccelerator("CmdOrCtrl+M").OnClick(func(_ *application.Context) {
		c.mu.RLock()
		win := c.mainWin
		c.mu.RUnlock()
		if win != nil {
			win.Minimise()
		}
	})
	windowMenu.Add(tr("关闭到托盘", "Hide to Tray")).SetAccelerator("CmdOrCtrl+W").OnClick(func(_ *application.Context) {
		c.mu.RLock()
		win := c.mainWin
		c.mu.RUnlock()
		if win != nil {
			win.Close()
		}
	})

	repoBaseURL := "https://github.com/" + config.OfficialRepo
	helpMenu := menu.AddSubmenu(tr("帮助", "Help"))
	if config.IsLite {
		helpMenu.Add(desktopAppName + " " + config.Version).SetEnabled(false)
	}
	helpMenu.Add(tr("检查软件更新...", "Check for Updates...")).OnClick(func(_ *application.Context) {
		c.ensureMainWindow("")
		c.emitHostNavigate(map[string]any{"open_updates": true})
	})
	helpMenu.AddSeparator()
	helpMenu.Add(tr(desktopAppName+" GitHub 开源仓库", desktopAppName+" on GitHub")).OnClick(func(_ *application.Context) {
		go func() { _ = c.OpenExternal(repoBaseURL) }()
	})
	helpMenu.Add(tr("提交问题与建议 (GitHub Issues)", "Report an Issue on GitHub...")).OnClick(func(_ *application.Context) {
		go func() { _ = c.OpenExternal(repoBaseURL + "/issues") }()
	})
	helpMenu.AddSeparator()
	helpMenu.Add(tr("查看版本发布记录 (Releases)", "Release Notes...")).OnClick(func(_ *application.Context) {
		go func() { _ = c.OpenExternal(repoBaseURL + "/releases") }()
	})

	wailsApp.Menu.SetApplicationMenu(menu)
}
