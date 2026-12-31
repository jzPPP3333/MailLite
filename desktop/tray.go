package main

import (
	"fmt"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/dock"

	"mailbox-hub/desktop/assets"
	"mailbox-hub/internal/config"
)

const defaultTrayDebounceDelay = 250 * time.Millisecond

// trayRuntimeState 按 *DesktopController 实例隔离托盘刷新防抖、图标脏检查、自启缓存与 Dock 角标串行化状态。
// 因 DesktopController 结构体定义位于不可修改的 controller.go，这里以外部状态表维护，兼容并发单测与 -race。
type trayRuntimeState struct {
	// applyMu 串行化托盘图标/文案/菜单的实际应用，避免防抖回调与初始化同步刷新交错
	applyMu sync.Mutex
	mu      sync.Mutex

	debounceDelay time.Duration
	timer         *time.Timer
	debounceSeq   uint64
	pendingFull   bool
	pendingMenu   bool

	iconInitialized bool
	lastHasUnread   bool
	lastLabel       string
	lastTooltip     string

	autostartLoaded    bool
	autostartSupported bool
	autostartEnabled   bool

	// dock 角标单协程串行化：只保留最新 count，由唯一工作协程按序落定
	badgeMu      sync.Mutex
	badgeLatest  int
	badgeDirty   bool
	badgeRunning bool
	badgeSvc     *dock.DockService
	badgeApplyFn func(count int)

	// 仅用于 perf_opt_test.go 的内部测试钩子；默认 nil 时全部走真实 Wails 逻辑
	refreshHook           func(full bool)
	iconHook              func(hasUnread bool)
	labelHook             func(label string)
	tooltipHook           func(tooltip string)
	menuHook              func()
	autostartIsEnabledFn  func() (bool, error)
	autostartSetHook      func(enable bool) error
}

var trayStates sync.Map // map[*DesktopController]*trayRuntimeState

func trayStateFor(c *DesktopController) *trayRuntimeState {
	if c == nil {
		return nil
	}
	if v, ok := trayStates.Load(c); ok {
		return v.(*trayRuntimeState)
	}
	st := &trayRuntimeState{debounceDelay: defaultTrayDebounceDelay}
	actual, _ := trayStates.LoadOrStore(c, st)
	return actual.(*trayRuntimeState)
}

func cancelTrayDebounce(state *trayRuntimeState) {
	if state == nil {
		return
	}
	state.mu.Lock()
	if state.timer != nil {
		state.timer.Stop()
		state.timer = nil
	}
	state.debounceSeq++
	state.pendingFull = false
	state.pendingMenu = false
	state.mu.Unlock()
}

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

	// 首次初始化同步执行一次完整刷新，不等待 250ms 防抖窗口，避免启动时托盘空白
	cancelTrayDebounce(trayStateFor(c))
	c.applyTrayRefresh(true)
}

// refreshTrayAndBadge 标记需要完整刷新（角标 + 托盘图标/文案 + 菜单），在 250ms 防抖窗口内合并重复触发
func (c *DesktopController) refreshTrayAndBadge() {
	c.scheduleTrayRefresh(true)
}

// refreshTrayMenu 标记仅需重建菜单，在 250ms 防抖窗口内合并重复触发
func (c *DesktopController) refreshTrayMenu() {
	c.scheduleTrayRefresh(false)
}

func (c *DesktopController) scheduleTrayRefresh(full bool) {
	c.mu.RLock()
	quitting := c.quitting
	c.mu.RUnlock()
	state := trayStateFor(c)
	if state == nil {
		return
	}

	state.mu.Lock()
	if quitting {
		if state.timer != nil {
			state.timer.Stop()
			state.timer = nil
		}
		state.debounceSeq++
		state.pendingFull = false
		state.pendingMenu = false
		state.mu.Unlock()
		return
	}
	if full {
		state.pendingFull = true
	} else {
		state.pendingMenu = true
	}
	delay := state.debounceDelay
	if delay <= 0 {
		delay = defaultTrayDebounceDelay
	}
	if state.timer != nil {
		state.timer.Stop()
	}
	state.debounceSeq++
	seq := state.debounceSeq
	state.timer = time.AfterFunc(delay, func() {
		c.executeScheduledTrayRefresh(seq)
	})
	state.mu.Unlock()
}

func (c *DesktopController) executeScheduledTrayRefresh(seq uint64) {
	c.mu.RLock()
	quitting := c.quitting
	c.mu.RUnlock()
	state := trayStateFor(c)
	if state == nil || quitting {
		return
	}

	state.mu.Lock()
	if state.debounceSeq != seq || (!state.pendingFull && !state.pendingMenu) {
		state.mu.Unlock()
		return
	}
	state.timer = nil
	full := state.pendingFull
	state.pendingFull = false
	state.pendingMenu = false
	hook := state.refreshHook
	state.mu.Unlock()

	if hook != nil {
		hook(full)
	}
	c.applyTrayRefresh(full)
}

func (c *DesktopController) applyTrayRefresh(full bool) {
	state := trayStateFor(c)
	if state == nil {
		return
	}
	state.applyMu.Lock()
	defer state.applyMu.Unlock()

	c.mu.RLock()
	quitting := c.quitting
	tray := c.tray
	dockSvc := c.dockSvc
	appStarted := c.appStarted
	unread := c.unreadCount
	lang := c.cfg.Language
	wailsApp := c.wailsApp
	c.mu.RUnlock()

	if quitting {
		return
	}

	// 仅需菜单刷新时，跳过角标与图标/文案脏检查，直接重建菜单
	if !full {
		c.buildTrayMenu(state, tray, wailsApp, lang, unread)
		return
	}

	// 注意：Wails v3 macOS dock.setBadge 内部调用 dispatch_sync(dispatch_get_main_queue())，
	// 必须在 RunLoop 已启动（appStarted==true）且在非主线程协程中异步调用，否则会触发 libdispatch SIGTRAP
	if dockSvc != nil && appStarted {
		c.queueDockBadge(dockSvc, unread)
	}

	state.mu.Lock()
	hasHooks := state.iconHook != nil || state.labelHook != nil || state.tooltipHook != nil || state.menuHook != nil
	iconHook := state.iconHook
	labelHook := state.labelHook
	tooltipHook := state.tooltipHook
	iconInitialized := state.iconInitialized
	lastHasUnread := state.lastHasUnread
	lastLabel := state.lastLabel
	lastTooltip := state.lastTooltip
	state.mu.Unlock()

	if tray == nil && !hasHooks {
		return
	}

	hasUnread := unread > 0
	label := ""
	if runtime.GOOS == "darwin" {
		if unread > 0 {
			if unread > 99 {
				label = " 99+"
			} else {
				label = " " + strconv.Itoa(unread)
			}
		}
	}

	tooltip := desktopAppName
	if unread > 0 {
		if lang == "en" {
			tooltip = fmt.Sprintf("%s · %d unread", desktopAppName, unread)
		} else {
			tooltip = fmt.Sprintf("%s · %d 封未读", desktopAppName, unread)
		}
	}

	// 仅在图标状态翻转（或首次初始化）时调用 SetIcon / SetTemplateIcon，避免大量冗余原生调用
	iconChanged := !iconInitialized || lastHasUnread != hasUnread
	if iconChanged {
		if iconHook != nil {
			iconHook(hasUnread)
		} else if tray != nil {
			switch runtime.GOOS {
			case "darwin":
				if hasUnread {
					tray.SetIcon(assets.TrayMacUnreadPNG)
				} else {
					tray.SetTemplateIcon(assets.TrayMacTemplatePNG)
				}
			case "windows":
				if hasUnread {
					tray.SetIcon(assets.TrayColorUnreadICO)
				} else {
					tray.SetIcon(assets.TrayColorICO)
				}
			default:
				if hasUnread {
					tray.SetIcon(assets.TrayColorUnreadPNG)
				} else {
					tray.SetIcon(assets.TrayColorPNG)
				}
			}
		}
		state.mu.Lock()
		state.iconInitialized = true
		state.lastHasUnread = hasUnread
		state.mu.Unlock()
	}

	if runtime.GOOS == "darwin" && (!iconInitialized || lastLabel != label) {
		if labelHook != nil {
			labelHook(label)
		} else if tray != nil {
			tray.SetLabel(label)
		}
		state.mu.Lock()
		state.lastLabel = label
		state.mu.Unlock()
	}

	if !iconInitialized || lastTooltip != tooltip {
		if tooltipHook != nil {
			tooltipHook(tooltip)
		} else if tray != nil {
			tray.SetTooltip(tooltip)
		}
		state.mu.Lock()
		state.lastTooltip = tooltip
		state.mu.Unlock()
	}

	c.buildTrayMenu(state, tray, wailsApp, lang, unread)
}

func relativeTrayAge(t, now time.Time, lang string) string {
	if t.IsZero() {
		return ""
	}
	d := now.Sub(t)
	if d < 0 {
		d = 0
	}
	if d < time.Minute {
		sec := int(d.Seconds())
		if lang == "en" {
			return fmt.Sprintf("%ds ago", sec)
		}
		return fmt.Sprintf("%ds 前", sec)
	}
	if d < time.Hour {
		min := int(d.Minutes())
		if lang == "en" {
			return fmt.Sprintf("%dm ago", min)
		}
		return fmt.Sprintf("%d 分钟前", min)
	}
	hr := int(d.Hours())
	if lang == "en" {
		return fmt.Sprintf("%dh ago", hr)
	}
	return fmt.Sprintf("%d 小时前", hr)
}

func (c *DesktopController) trayAutostartState(state *trayRuntimeState, wailsApp *application.App) (bool, bool) {
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.autostartLoaded {
		return state.autostartEnabled, state.autostartSupported
	}
	state.autostartLoaded = true

	isEnabledFn := state.autostartIsEnabledFn
	if isEnabledFn == nil {
		if wailsApp == nil || wailsApp.Autostart == nil {
			state.autostartSupported = false
			return false, false
		}
		isEnabledFn = wailsApp.Autostart.IsEnabled
	}
	enabled, err := isEnabledFn()
	if err != nil {
		state.autostartSupported = false
		return false, false
	}
	state.autostartSupported = true
	state.autostartEnabled = enabled
	return enabled, true
}

func (c *DesktopController) toggleTrayAutostart() {
	state := trayStateFor(c)
	if state == nil {
		return
	}
	c.mu.RLock()
	wailsApp := c.wailsApp
	quitting := c.quitting
	c.mu.RUnlock()
	if quitting {
		return
	}
	enabled, supported := c.trayAutostartState(state, wailsApp)
	if !supported {
		return
	}

	target := !enabled
	state.mu.Lock()
	setFn := state.autostartSetHook
	state.mu.Unlock()

	var err error
	if setFn != nil {
		err = setFn(target)
	} else if wailsApp != nil && wailsApp.Autostart != nil {
		if target {
			err = wailsApp.Autostart.Enable()
		} else {
			err = wailsApp.Autostart.Disable()
		}
	}
	if err != nil {
		return
	}

	state.mu.Lock()
	state.autostartEnabled = target
	state.mu.Unlock()
	c.refreshTrayMenu()
}

func (c *DesktopController) buildTrayMenu(state *trayRuntimeState, tray *application.SystemTray, wailsApp *application.App, lang string, unread int) {
	// 首次构建菜单读取一次自启状态并缓存；后续菜单重建不再同步触发系统 IO
	c.trayAutostartState(state, wailsApp)
	state.mu.Lock()
	enabled, supported := state.autostartEnabled, state.autostartSupported
	menuHook := state.menuHook
	state.mu.Unlock()
	if menuHook != nil {
		menuHook()
		return
	}
	if tray == nil || wailsApp == nil {
		return
	}

	tr := func(zh, en string) string {
		if lang == "en" {
			return en
		}
		return zh
	}
	now := time.Now()
	isFresh30m := func(t time.Time) bool {
		return t.IsZero() || now.Sub(t) <= 30*time.Minute
	}

	menu := wailsApp.NewMenu()

	openLabel := tr("打开 "+desktopAppName, "Open "+desktopAppName)
	if unread > 0 {
		openLabel = tr(fmt.Sprintf("打开 %s (%d 未读)", desktopAppName, unread), fmt.Sprintf("Open %s (%d unread)", desktopAppName, unread))
	}
	menu.Add(openLabel).OnClick(func(_ *application.Context) {
		c.ensureMainWindow("")
	})

	c.mu.RLock()
	otp := c.latestOTP
	var recentOTPs []latestOTPCache
	if config.IsLite {
		recentOTPs = append([]latestOTPCache(nil), c.recentOTPs...)
	}
	mode := c.activeMode
	port := c.activePort
	c.mu.RUnlock()

	if config.IsLite {
		// OnlyIn 专属托盘工作台：30 分钟内的最新验证码或纯确认链接直接显示在托盘首屏，
		// 配 30 分钟免打扰勾选框与最近 5 条验证码/确认链接子菜单，点击均走隐匿剪贴板或安全协议打开。
		if isFresh30m(otp.ReceivedAt) {
			age := relativeTrayAge(otp.ReceivedAt, now, lang)
			if strings.TrimSpace(otp.Code) != "" {
				codeCopy := strings.TrimSpace(otp.Code)
				var parts []string
				if age != "" {
					parts = append(parts, age)
				}
				if senderTag := strings.TrimSpace(otp.Sender); senderTag != "" {
					parts = append(parts, senderTag)
				}
				suffix := ""
				if len(parts) > 0 {
					suffix = " · " + strings.Join(parts, " · ")
				}
				menu.Add(tr(
					fmt.Sprintf("复制最新验证码：%s%s", codeCopy, suffix),
					fmt.Sprintf("Copy Latest OTP: %s%s", codeCopy, suffix),
				)).OnClick(func(_ *application.Context) {
					_ = c.CopyConcealedOTP(codeCopy)
				})
			} else if strings.TrimSpace(otp.VerifyURL) != "" {
				verifyURL := strings.TrimSpace(otp.VerifyURL)
				sender := strings.TrimSpace(otp.Sender)
				if sender == "" {
					sender = tr("新邮件", "Mail")
				}
				menu.Add(tr(
					fmt.Sprintf("打开最新确认链接 · %s", sender),
					fmt.Sprintf("Open Latest Confirmation Link · %s", sender),
				)).OnClick(func(_ *application.Context) {
					_ = c.OpenVerifyURL(verifyURL)
				})
			}
		}

		menu.AddCheckbox(tr("暂停自动拷码与弹窗（30 分钟）", "Pause Auto-Copy & Alerts (30m)"), c.IsAutoCopyDNDActive()).OnClick(func(_ *application.Context) {
			if c.IsAutoCopyDNDActive() {
				c.SetAutoCopyDND(0)
			} else {
				c.SetAutoCopyDND(30 * time.Minute)
			}
		})

		freshRecent := make([]latestOTPCache, 0, 5)
		for _, item := range recentOTPs {
			if !isFresh30m(item.ReceivedAt) {
				continue
			}
			if strings.TrimSpace(item.Code) == "" && strings.TrimSpace(item.VerifyURL) == "" {
				continue
			}
			freshRecent = append(freshRecent, item)
			if len(freshRecent) >= 5 {
				break
			}
		}
		if len(freshRecent) > 0 {
			sub := menu.AddSubmenu(tr("最近验证码与确认链接", "Recent OTPs & Confirmation Links"))
			for _, entry := range freshRecent {
				item := entry
				age := relativeTrayAge(item.ReceivedAt, now, lang)
				tagParts := make([]string, 0, 2)
				if age != "" {
					tagParts = append(tagParts, age)
				}
				if sender := strings.TrimSpace(item.Sender); sender != "" {
					tagParts = append(tagParts, sender)
				}
				tag := ""
				if len(tagParts) > 0 {
					tag = " · " + strings.Join(tagParts, " · ")
				}
				if code := strings.TrimSpace(item.Code); code != "" {
					sub.Add(tr(
						fmt.Sprintf("复制验证码：%s%s", code, tag),
						fmt.Sprintf("Copy OTP: %s%s", code, tag),
					)).OnClick(func(_ *application.Context) {
						_ = c.CopyConcealedOTP(code)
					})
				} else {
					link := strings.TrimSpace(item.VerifyURL)
					sub.Add(tr(
						fmt.Sprintf("打开确认链接%s", tag),
						fmt.Sprintf("Open Confirmation Link%s", tag),
					)).OnClick(func(_ *application.Context) {
						_ = c.OpenVerifyURL(link)
					})
				}
			}
		}
	} else {
		// Full 版简洁单条最新验证码展示（不含纯确认链接、30 分钟免打扰或最近 5 条子菜单）
		if codeCopy := strings.TrimSpace(otp.Code); codeCopy != "" && isFresh30m(otp.ReceivedAt) {
			senderTag := strings.TrimSpace(otp.Sender)
			if senderTag != "" {
				senderTag = " · " + senderTag
			}
			menu.Add(tr(
				fmt.Sprintf("复制最新验证码：%s%s", codeCopy, senderTag),
				fmt.Sprintf("Copy Latest OTP: %s%s", codeCopy, senderTag),
			)).OnClick(func(_ *application.Context) {
				_ = c.CopyText(codeCopy)
			})
		}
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

	if supported {
		item := menu.AddCheckbox(tr("开机自动启动", "Launch at Login"), enabled)
		item.OnClick(func(_ *application.Context) {
			c.toggleTrayAutostart()
		})
	}

	menu.AddSeparator()

	menu.Add(tr("退出 "+desktopAppName, "Quit "+desktopAppName)).OnClick(func(_ *application.Context) {
		c.quitApplication()
	})

	tray.SetMenu(menu)
}

// queueDockBadge 仅写入最新未读数，并保证同时只有一个工作协程串行执行 SetBadge / RemoveBadge
func (c *DesktopController) queueDockBadge(svc *dock.DockService, count int) {
	state := trayStateFor(c)
	if state == nil {
		return
	}
	state.badgeMu.Lock()
	state.badgeSvc = svc
	state.badgeLatest = count
	state.badgeDirty = true
	if state.badgeRunning {
		state.badgeMu.Unlock()
		return
	}
	state.badgeRunning = true
	state.badgeMu.Unlock()

	go c.runDockBadgeWorker(state)
}

func (c *DesktopController) runDockBadgeWorker(state *trayRuntimeState) {
	for {
		state.badgeMu.Lock()
		if !state.badgeDirty {
			state.badgeRunning = false
			state.badgeMu.Unlock()
			return
		}
		count := state.badgeLatest
		svc := state.badgeSvc
		applyFn := state.badgeApplyFn
		state.badgeDirty = false
		state.badgeMu.Unlock()

		if applyFn != nil {
			applyFn(count)
		} else if svc != nil {
			applyDockBadgeToService(svc, count)
		}
	}
}

func applyDockBadgeToService(svc *dock.DockService, count int) {
	if count > 0 {
		label := strconv.Itoa(count)
		if count > 99 {
			label = "99+"
		}
		_ = svc.SetBadge(label)
	} else {
		_ = svc.RemoveBadge()
	}
}
