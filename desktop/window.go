package main

import (
	"log"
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
		// 取消尚未完成的关窗/休眠释放：旧定时器不得再清空或隐藏本次重开的窗口
		c.cancelInFlightReleaseLocked(existing)
		c.mainWinBlank = false
		c.mainWinTargetURL = targetURL
		c.mu.Unlock()
		if blank {
			// 上次关闭时已卸载成空白页：按目标地址整页重新加载回应用界面
			c.setWindowURL(existing, targetURL)
			log.Printf("[desktop] 从已释放状态重开窗口，重新加载地址：%s", targetURL)
		}
		if c.isWindowMinimised(existing) {
			c.unminimiseWindow(existing)
		}
		c.showWindow(existing)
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
		// 必须以 Hidden: true 创建窗口：Wails v3.1.0 macOS 的 WebViewDidFinishNavigation
		// 闭包捕获了创建时的 options.Hidden 值拷贝，若为 false，后台导航 about:blank
		// 释放内存完成后会被 Wails 强行 w.show() 弹回屏幕。后续由显式 showWindow 控制展示。
		Hidden: true,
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

	// 窗口可见性桥接：隐藏/最小化进入后台并调度渐进休眠，显示/恢复/聚焦回到前台（若已休眠为空白页则自动重载，防止系统原生唤醒出现白屏）
	win.OnWindowEvent(events.Common.WindowHide, func(_ *application.WindowEvent) {
		c.onWindowVisibilityChanged(false)
	})
	win.OnWindowEvent(events.Common.WindowMinimise, func(_ *application.WindowEvent) {
		c.onWindowVisibilityChanged(false)
	})
	win.OnWindowEvent(events.Common.WindowShow, func(_ *application.WindowEvent) {
		c.handleMainWindowShown(win)
	})
	win.OnWindowEvent(events.Common.WindowRestore, func(_ *application.WindowEvent) {
		c.handleMainWindowShown(win)
	})
	win.OnWindowEvent(events.Common.WindowFocus, func(_ *application.WindowEvent) {
		c.handleMainWindowShown(win)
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
			e.Cancel()
			c.hideWindow(win)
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
		c.hideWindow(win)
		c.onWindowVisibilityChanged(false)
	})

	c.mu.Lock()
	c.mainWin = win
	c.mainWinBlank = false
	c.mainWinTargetURL = targetURL
	c.mu.Unlock()

	// 首次 Show 触发 Wails w.Run() 完成原生窗口创建（以 Hidden:true 锁定内部回调闭包），
	// 第二次 Show 将窗口显式展示到前台。
	c.showWindow(win)
	c.showWindow(win)
	win.Focus()
	syncMacTrafficLights(win, baseRoute, cfg.ClassicLayout)
	c.onWindowVisibilityChanged(true)
	return win
}

func (c *DesktopController) handleMainWindowShown(win *application.WebviewWindow) {
	if win == nil {
		return
	}
	// 过滤滞后到达的系统原生 WindowShow/WindowFocus 事件：窗口已处于隐藏态或最小化态时不得误判为唤醒重载
	if !c.isWindowVisible(win) || c.isWindowMinimised(win) {
		return
	}
	c.mu.Lock()
	isMain := c.mainWin == win
	// 用户刚点关闭触发关窗释放期间，忽略滞后的原生聚焦/显示事件（主动重开会走 ensureMainWindow 先清除 closingAfterRelease）
	if isMain && c.closingAfterRelease == win {
		c.mu.Unlock()
		return
	}
	blank := isMain && c.mainWinBlank
	if isMain {
		c.cancelInFlightReleaseLocked(win)
		c.mainWinBlank = false
	}
	uiBase := c.uiBaseURL
	lastRoute := c.cfg.LastRoute
	c.mu.Unlock()

	if blank && uiBase != "" {
		targetURL, _ := mainWindowTargetURL(uiBase, lastRoute, "")
		c.mu.Lock()
		c.mainWinTargetURL = targetURL
		c.mu.Unlock()
		c.setWindowURL(win, targetURL)
		log.Printf("[desktop] 窗口由系统原生唤醒（从已释放状态），自动重载地址：%s", targetURL)
	}
	c.onWindowVisibilityChanged(true)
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
	// Windows 最小化窗口的 WS_VISIBLE 仍为 1，必须同时排除最小化态，避免被误判为“可见”而隐藏
	if c.isWindowVisible(win) && !c.isWindowMinimised(win) {
		c.saveWindowBounds(win)
		c.hideWindow(win)
		c.onWindowVisibilityChanged(false)
		return
	}
	c.mu.Lock()
	blank := c.mainWinBlank
	releasing := c.cancelInFlightReleaseLocked(win)
	c.mu.Unlock()
	if blank || releasing {
		c.ensureMainWindow("")
		return
	}
	if c.isWindowMinimised(win) {
		c.unminimiseWindow(win)
	}
	c.showWindow(win)
	win.Focus()
	c.onWindowVisibilityChanged(true)
}

func (c *DesktopController) openMainWindowAtRoute(route string) {
	normalized, ok := normalizeHostResumeRoute(route)
	if !ok {
		normalized = ""
	}
	win := c.ensureMainWindow(normalized)
	if win == nil || normalized == "" {
		return
	}
	// 完整保留带参路由（如 /tg?chat=otp），并在写锁内落盘，避免与前端随后的 UpdateHostPrefs 乱序互相覆盖
	c.configWriteMu.Lock()
	c.mu.Lock()
	if c.cfg.LastRoute != normalized {
		c.cfg.LastRoute = normalized
	}
	cfgCopy := c.cfg
	paths := c.paths
	c.mu.Unlock()
	if paths.ConfigFile != "" {
		_ = saveDesktopConfig(paths, cfgCopy)
	}
	c.configWriteMu.Unlock()

	c.applyWindowTheme(cfgCopy.Theme)
	syncMacTrafficLights(win, normalized, cfgCopy.ClassicLayout)
}

func (c *DesktopController) navigateWindowRoute(win *application.WebviewWindow, route string) {
	if win == nil || route == "" {
		return
	}
	c.emitHostNavigate(map[string]any{"route": route})
}

// mainWindowReloadTarget 返回主窗口应恢复的完整地址：优先使用最近一次显式打开时记录的目标，
// 否则按 uiBaseURL + LastRoute 重新拼装（保留会话/邮件参数）。
func (c *DesktopController) mainWindowReloadTarget() string {
	c.mu.RLock()
	target := strings.TrimSpace(c.mainWinTargetURL)
	base := c.uiBaseURL
	lastRoute := c.cfg.LastRoute
	c.mu.RUnlock()
	if target != "" {
		return target
	}
	if base == "" {
		return ""
	}
	target, _ = mainWindowTargetURL(base, lastRoute, "")
	return target
}

func (c *DesktopController) reloadMainWindowTargetURL() {
	c.mu.RLock()
	win := c.mainWin
	c.mu.RUnlock()
	target := c.mainWindowReloadTarget()
	if win != nil && target != "" {
		c.setWindowURL(win, target)
	}
}

func (c *DesktopController) reloadMainWindowToCurrentBaseURL() {
	c.mu.RLock()
	win := c.mainWin
	base := c.uiBaseURL
	lastRoute := c.cfg.LastRoute
	c.mu.RUnlock()
	if win != nil && base != "" {
		targetURL, _ := mainWindowTargetURL(base, lastRoute, "")
		c.setWindowURL(win, targetURL)
	}
}

func (c *DesktopController) saveWindowBounds(win *application.WebviewWindow) {
	if win == nil {
		return
	}
	if c.isWindowMinimised(win) {
		return
	}
	w, h := win.Size()
	x, y := win.Position()
	if w < 960 || h < 640 {
		return
	}
	c.configWriteMu.Lock()
	defer c.configWriteMu.Unlock()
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

// hideWindowBounded 在有界超时内隐藏主窗口，防止退出期间 UI 线程繁忙时反向阻塞停机流程。
func (c *DesktopController) hideWindowBounded(win *application.WebviewWindow, timeout time.Duration) {
	if win == nil {
		return
	}
	if timeout <= 0 {
		c.hideWindow(win)
		return
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.hideWindow(win)
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
		log.Printf("[desktop] 退出前隐藏主窗口超过 %v，已跳过等待继续停机", timeout)
	}
}

// requestGracefulQuit 在非 UI 主线程的后台协程中先完成后端优雅停机（SQLite WAL 落盘、关闭 IMAP 与 HTTP），
// 再通知 Wails 退出主消息循环，并附带全程硬退出看门狗兜底：
//  1. 无论 delay 是否为 0，在后端停机前均先有界隐藏主窗，避免 Windows 残留「未响应」灰窗；
//  2. Wails Windows 的 Quit() 仅投递 WM_QUIT 即立即返回，因此 quitDone 返回后仍保持短暂收尾看门狗，
//     防止主消息循环未退出或退出后滞留导致进程僵死、阻塞自动更新替换；
//  3. 硬退出在 Windows 下直接调用内核 TerminateProcess，彻底规避 ExitProcess 与 WebView2/COM DllMain 死锁。
func (c *DesktopController) requestGracefulQuit(delay, stopTimeout, forceExitAfter time.Duration) {
	c.mu.Lock()
	if c.quitting {
		c.mu.Unlock()
		return
	}
	c.quitting = true
	c.idleTimerGen++
	if c.idleReleaseTimer != nil {
		c.idleReleaseTimer.Stop()
		c.idleReleaseTimer = nil
	}
	if c.freeOSMemTimer != nil {
		c.freeOSMemTimer.Stop()
		c.freeOSMemTimer = nil
	}
	mainWin := c.mainWin
	wailsApp := c.wailsApp
	quitFn := c.quitAppFn
	exitFn := c.forceExitFn
	postQuitOverride := c.postQuitForceExitOverride
	c.mu.Unlock()

	customQuit := quitFn != nil
	if delay == 0 && mainWin != nil {
		// 立即退出时立刻藏窗，避免停机断连或卸载 WebView 期间闪白/残留窗口
		c.hideWindowBounded(mainWin, 400*time.Millisecond)
	}

	if exitFn == nil {
		exitFn = terminateProcessHard
	}

	go func() {
		if delay > 0 {
			time.Sleep(delay)
			if mainWin != nil {
				// 自动更新等延迟退出场景：先给前端短暂窗口展示重启提示，随后立即藏窗防残留「未响应」窗口
				c.hideWindowBounded(mainWin, 400*time.Millisecond)
			}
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
			// Wails Windows Quit() 仅投递 WM_QUIT 即返回，返回并不代表进程已真正结束；
			// 若在真实宿主中主循环/销毁滞留超过收尾宽限期，仍须触发硬退出放行自动更新助手。
			postQuitWait := postQuitOverride
			if postQuitWait <= 0 && !customQuit {
				postQuitWait = 1500 * time.Millisecond
				if forceExitAfter < postQuitWait {
					postQuitWait = forceExitAfter
				}
			}
			if postQuitWait > 0 {
				postTimer := time.NewTimer(postQuitWait)
				defer postTimer.Stop()
				<-postTimer.C
				log.Printf("[desktop] Wails Quit() 返回后 %v 进程仍未结束，后端已安全落盘关闭，触发兜底退出", postQuitWait)
				exitFn(0)
			}
		case <-timer.C:
			log.Printf("[desktop] Wails 窗口卸载超过 %v 仍未返回，后端已安全落盘关闭，触发兜底退出", forceExitAfter)
			exitFn(0)
		}
	}()
}
