package main

import (
	"log"
	"runtime"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"mailbox-hub/internal/config"
)

func effectiveWindowRoute(route string) string {
	r := strings.TrimSpace(route)
	if r == "/tg" || r == "/" {
		return r
	}
	if config.IsLite {
		return "/tg"
	}
	return "/"
}

func effectiveClassicLayout(layout string) string {
	if strings.TrimSpace(layout) == "tri-islands" {
		return "tri-islands"
	}
	return "floating-paper"
}

func (c *DesktopController) ensureMainWindow(initialRoute string) *application.WebviewWindow {
	c.windowMu.Lock()
	defer c.windowMu.Unlock()

	c.mu.Lock()
	existing := c.mainWin
	wailsApp := c.wailsApp
	uiBase := c.uiBaseURL
	cfg := c.cfg
	c.mu.Unlock()

	if existing != nil {
		existing.Show()
		existing.Focus()
		if initialRoute != "" {
			c.navigateWindowRoute(existing, initialRoute)
		}
		return existing
	}
	if wailsApp == nil {
		return nil
	}

	targetURL := strings.TrimRight(uiBase, "/")
	route := strings.TrimSpace(initialRoute)
	if route == "" {
		route = strings.TrimSpace(cfg.LastRoute)
	}
	baseRoute := route
	if qIdx := strings.IndexByte(baseRoute, '?'); qIdx >= 0 {
		baseRoute = baseRoute[:qIdx]
	}
	if baseRoute == "/tg" || baseRoute == "/" {
		targetURL += route
	}

	bg := c.resolveWindowBackgroundColour(cfg.Theme)

	opts := application.WebviewWindowOptions{
		Name:             "main",
		Title:            desktopAppName,
		Width:            cfg.Bounds.Width,
		Height:           cfg.Bounds.Height,
		MinWidth:         960,
		MinHeight:        640,
		URL:              targetURL,
		BackgroundColour: bg,
		Mac: application.MacWindow{
			TitleBar:                application.MacTitleBarHidden,
			InvisibleTitleBarHeight: 0,
		},
	}
	if cfg.Bounds.HasPos {
		opts.InitialPosition = application.WindowXY
		opts.X = cfg.Bounds.X
		opts.Y = cfg.Bounds.Y
	} else {
		opts.InitialPosition = application.WindowCentered
	}

	win := wailsApp.Window.NewWithOptions(opts)

	// 兜底监听 macOS WKWebView WebContent 进程崩溃/休眠 Jetsam 回收，自动按当前最新地址恢复界面防止黑屏/白屏死页
	win.OnWindowEvent(events.Mac.WebViewWebContentProcessDidTerminate, func(_ *application.WindowEvent) {
		log.Println("[desktop] 检测到 WKWebView WebContent 进程异常终止，正在自动重载恢复界面...")
		c.reloadMainWindowToCurrentBaseURL()
	})

	// 监听全屏进入/退出：全屏时通知前端收拢左上角交通灯预留区，退出全屏时恢复并重申交通灯像素对齐
	notifyFullscreen := func(fs bool) {
		c.emitHostNavigate(map[string]any{"fullscreen": fs})
		if !fs {
			c.refreshWindowTrafficLights()
		}
	}
	win.OnWindowEvent(events.Mac.WindowWillEnterFullScreen, func(_ *application.WindowEvent) {
		notifyFullscreen(true)
	})
	win.OnWindowEvent(events.Common.WindowFullscreen, func(_ *application.WindowEvent) {
		notifyFullscreen(true)
	})
	win.OnWindowEvent(events.Mac.WindowWillExitFullScreen, func(_ *application.WindowEvent) {
		notifyFullscreen(false)
	})
	win.OnWindowEvent(events.Common.WindowUnFullscreen, func(_ *application.WindowEvent) {
		notifyFullscreen(false)
	})

	// 注册关闭拦截钩子：支持「隐藏秒开」「销毁 WebView 仅留内核省内存挂机」「直接退出」三态策略
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		c.saveWindowBounds(win)

		c.mu.RLock()
		quitting := c.quitting
		action := c.cfg.CloseAction
		c.mu.RUnlock()

		if quitting || action == closeActionQuit {
			if !quitting {
				go c.quitApplication()
			}
			return
		}

		if action == closeActionDestroyWebview {
			// 允许关闭并销毁当前 WebView 释放前端渲染内存，仅保留进程内 Go 邮箱引擎后台驻留
			c.mu.Lock()
			if c.mainWin == win {
				c.mainWin = nil
			}
			c.mu.Unlock()
			log.Println("[desktop] 已关闭界面释放 WebView 内存，MailLite 邮箱内核继续在托盘后台低耗电驻留")
			return
		}

		// 默认 hide 模式：隐藏窗口秒开
		e.Cancel()
		win.Hide()
	})

	c.mu.Lock()
	c.mainWin = win
	c.mu.Unlock()

	syncMacTrafficLights(win, baseRoute, cfg.ClassicLayout)
	win.Show()
	win.Focus()
	syncMacTrafficLights(win, baseRoute, cfg.ClassicLayout)
	return win
}

func (c *DesktopController) refreshWindowTrafficLights() {
	c.mu.RLock()
	win := c.mainWin
	route := strings.TrimSpace(c.cfg.LastRoute)
	classicLayout := strings.TrimSpace(c.cfg.ClassicLayout)
	c.mu.RUnlock()
	if win != nil {
		syncMacTrafficLights(win, route, classicLayout)
	}
}

func (c *DesktopController) toggleMainWindow() {
	c.mu.RLock()
	win := c.mainWin
	c.mu.RUnlock()

	if win == nil {
		c.ensureMainWindow("")
		return
	}
	if win.IsVisible() {
		c.saveWindowBounds(win)
		win.Hide()
		return
	}
	win.Show()
	win.Focus()
}

func (c *DesktopController) openMainWindowAtRoute(route string) {
	win := c.ensureMainWindow(route)
	if win == nil {
		return
	}
	baseRoute := strings.TrimSpace(route)
	if qIdx := strings.IndexByte(baseRoute, '?'); qIdx >= 0 {
		baseRoute = baseRoute[:qIdx]
	}
	if baseRoute == "/" || baseRoute == "/tg" {
		c.mu.Lock()
		c.cfg.LastRoute = baseRoute
		cfgCopy := c.cfg
		paths := c.paths
		c.mu.Unlock()
		_ = saveDesktopConfig(paths, cfgCopy)
		c.applyWindowTheme(cfgCopy.Theme)
		syncMacTrafficLights(win, baseRoute, cfgCopy.ClassicLayout)
	}
}

func (c *DesktopController) navigateWindowRoute(win *application.WebviewWindow, route string) {
	if win == nil || route == "" {
		return
	}
	c.emitHostNavigate(map[string]any{"route": route})
}

func (c *DesktopController) reloadMainWindowToCurrentBaseURL() {
	c.mu.RLock()
	win := c.mainWin
	base := c.uiBaseURL
	c.mu.RUnlock()
	if win != nil && base != "" {
		win.SetURL(base)
	}
}

func (c *DesktopController) saveWindowBounds(win *application.WebviewWindow) {
	if win == nil {
		return
	}
	w, h := win.Size()
	x, y := win.Position()
	if w < 960 || h < 640 {
		return
	}
	c.mu.Lock()
	c.cfg.Bounds = WindowBounds{
		X:      x,
		Y:      y,
		Width:  w,
		Height: h,
		HasPos: true,
	}
	cfgCopy := c.cfg
	paths := c.paths
	c.mu.Unlock()
	_ = saveDesktopConfig(paths, cfgCopy)
}

func (c *DesktopController) resolveWindowBackgroundColour(theme string) application.RGBA {
	c.mu.RLock()
	wailsApp := c.wailsApp
	lastRoute := strings.TrimSpace(c.cfg.LastRoute)
	c.mu.RUnlock()

	isDark := theme == "dark"
	if theme != "dark" && theme != "light" && wailsApp != nil && wailsApp.Env != nil {
		isDark = wailsApp.Env.IsDarkMode()
	}
	if effectiveWindowRoute(lastRoute) == "/tg" {
		if isDark {
			return application.NewRGB(30, 30, 32) // ChatInbox dark canvas (#1e1e20)
		}
		return application.NewRGB(246, 246, 248) // ChatInbox light sidebar (#f6f6f8)
	}
	if isDark {
		return application.NewRGB(17, 17, 19) // 悬浮三岛深石墨衬底 (#111113)
	}
	return application.NewRGB(235, 238, 243) // 悬浮三岛冷石微灰衬底 (#ebeef3)
}

func (c *DesktopController) applyWindowTheme(theme string) {
	c.mu.RLock()
	win := c.mainWin
	c.mu.RUnlock()
	if win == nil {
		return
	}
	win.SetBackgroundColour(c.resolveWindowBackgroundColour(theme))
	_ = runtime.GOOS
}

func (c *DesktopController) quitApplication() {
	c.mu.Lock()
	if c.quitting {
		c.mu.Unlock()
		return
	}
	c.quitting = true
	wailsApp := c.wailsApp
	c.mu.Unlock()

	if wailsApp != nil {
		wailsApp.Quit()
	}
}
