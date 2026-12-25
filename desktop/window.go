package main

import (
	"log"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"mailbox-hub/internal/config"
)

func effectiveWindowRoute(route string) string {
	r := strings.TrimSpace(route)
	if i := strings.IndexAny(r, "?#"); i >= 0 {
		r = r[:i]
	}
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

// mainWindowTargetURL 计算主窗口打开或从空白页恢复时应加载的完整地址与基础路由。
// initialRoute 为空（点 Dock 图标、托盘「打开」等无特定目标）时回退到最近记录的路由（含会话/邮件参数）。
func mainWindowTargetURL(uiBase, lastRoute, initialRoute string) (targetURL, baseRoute string) {
	route := strings.TrimSpace(initialRoute)
	if route == "" {
		route = strings.TrimSpace(lastRoute)
	}
	if !strings.HasPrefix(route, "/") || strings.HasPrefix(route, "//") {
		route = ""
	}
	baseRoute = route
	if i := strings.IndexAny(baseRoute, "?#"); i >= 0 {
		baseRoute = baseRoute[:i]
	}
	return strings.TrimRight(uiBase, "/") + route, baseRoute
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

	targetURL, baseRoute := mainWindowTargetURL(uiBase, cfg.LastRoute, initialRoute)

	if existing != nil {
		c.mu.Lock()
		blank := c.mainWinBlank
		c.mainWinBlank = false
		c.mu.Unlock()
		if blank {
			// 上次关闭时已卸载成空白页：按目标地址整页重新加载回应用界面
			existing.SetURL(targetURL)
			log.Printf("[desktop] 从已释放状态重开窗口，重新加载地址：%s", targetURL)
		}
		existing.Show()
		existing.Focus()
		c.onWindowVisibilityChanged(true)
		if initialRoute != "" && !blank {
			c.navigateWindowRoute(existing, initialRoute)
		}
		return existing
	}
	if wailsApp == nil {
		return nil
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

	// 窗口可见性桥接：隐藏/最小化进入后台并调度渐进休眠，显示/恢复/聚焦回到前台
	win.OnWindowEvent(events.Common.WindowHide, func(_ *application.WindowEvent) {
		c.onWindowVisibilityChanged(false)
	})
	win.OnWindowEvent(events.Common.WindowMinimise, func(_ *application.WindowEvent) {
		c.onWindowVisibilityChanged(false)
	})
	win.OnWindowEvent(events.Common.WindowShow, func(_ *application.WindowEvent) {
		c.onWindowVisibilityChanged(true)
	})
	win.OnWindowEvent(events.Common.WindowRestore, func(_ *application.WindowEvent) {
		c.onWindowVisibilityChanged(true)
	})
	win.OnWindowEvent(events.Common.WindowFocus, func(_ *application.WindowEvent) {
		c.onWindowVisibilityChanged(true)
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
		c.mu.RLock()
		quitting := c.quitting
		action := c.cfg.CloseAction
		idleReleasing := c.idleReleasingWin == win
		c.mu.RUnlock()

		if idleReleasing {
			// 两级渐进休眠主动释放 WebView：放行关闭，不取消、不重新隐藏
			c.mu.Lock()
			if c.idleReleasingWin == win {
				c.idleReleasingWin = nil
			}
			if c.mainWin == win {
				c.mainWin = nil
			}
			c.mu.Unlock()
			return
		}

		if quitting {
			return
		}
		c.saveWindowBounds(win)

		if action == closeActionQuit {
			go c.quitApplication()
			return
		}

		if action == closeActionDestroyWebview {
			// 关闭即释放 WebView 页面内存：卸载到空白页并隐藏窗口保留复用（不能直接 Close，
			// Wails 的 Close 不会销毁 WKWebView，页面会留在常驻进程里白占内存）。
			c.mu.Lock()
			alreadyReleasing := c.closingAfterRelease == win
			if !alreadyReleasing {
				c.closingAfterRelease = win
			}
			c.mu.Unlock()
			e.Cancel()
			if !alreadyReleasing {
				c.unloadMainWindowToReuse(win, "close")
			}
			return
		}

		// 默认 hide 模式：隐藏窗口秒开
		e.Cancel()
		win.Hide()
		c.onWindowVisibilityChanged(false)
	})

	c.mu.Lock()
	c.mainWin = win
	c.mu.Unlock()

	syncMacTrafficLights(win, baseRoute, cfg.ClassicLayout)
	win.Show()
	win.Focus()
	syncMacTrafficLights(win, baseRoute, cfg.ClassicLayout)
	c.onWindowVisibilityChanged(true)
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
		c.onWindowVisibilityChanged(false)
		return
	}
	c.mu.RLock()
	blank := c.mainWinBlank
	c.mu.RUnlock()
	if blank {
		c.ensureMainWindow("")
		return
	}
	win.Show()
	win.Focus()
	c.onWindowVisibilityChanged(true)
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
	c.requestGracefulQuit(0, 4*time.Second, 2500*time.Millisecond)
}

// requestGracefulQuit 在非 UI 主线程的后台协程中先完成后端优雅停机（SQLite WAL 落盘、关闭 IMAP 与 HTTP），
// 再通知 Wails 退出主消息循环，并附带退出看门狗兜底防止 WebView2/COM 卸载卡住导致 Windows 出现「未响应」灰窗。
func (c *DesktopController) requestGracefulQuit(delay, stopTimeout, forceExitAfter time.Duration) {
	c.mu.Lock()
	if c.quitting {
		c.mu.Unlock()
		return
	}
	c.quitting = true
	wailsApp := c.wailsApp
	quitFn := c.quitAppFn
	exitFn := c.forceExitFn
	c.mu.Unlock()

	if exitFn == nil {
		exitFn = os.Exit
	}

	go func() {
		if delay > 0 {
			time.Sleep(delay)
		}
		// 脱离 UI 主线程停机：此时主消息循环持续响应，既杜绝 InvokeSync AB-BA 死锁，
		// 也让后续 Wails OnShutdown 命中 0ms 快路径。
		c.stopBackendBounded(stopTimeout)

		if quitFn == nil && wailsApp != nil {
			quitFn = wailsApp.Quit
		}
		if quitFn == nil {
			exitFn(0)
			return
		}

		quitDone := make(chan struct{})
		go func() {
			defer close(quitDone)
			quitFn()
		}()

		if forceExitAfter <= 0 {
			<-quitDone
			return
		}
		timer := time.NewTimer(forceExitAfter)
		defer timer.Stop()
		select {
		case <-quitDone:
		case <-timer.C:
			log.Printf("[desktop] Wails 窗口卸载超过 %v 仍未返回，后端已安全落盘关闭，触发兜底退出", forceExitAfter)
			exitFn(0)
		}
	}()
}
