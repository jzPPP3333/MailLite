package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/dock"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"mailbox-hub/internal/app"
	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/server"
	"mailbox-hub/internal/service"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/updater"
)

type latestOTPCache struct {
	Code       string
	Sender     string
	VerifyURL  string
	MessageID  int64
	ReceivedAt time.Time
}

// DesktopController 统筹 Wails v3 窗口、系统托盘、原生通知与 MailLite 三态内核（单进程托管 / 同目录附着 / 远程反代）
type DesktopController struct {
	// lifecycleMu 严格串行化后端启动、关闭、连接模式切换与数据目录停机迁移（禁止在已持 mu 时重入获取 lifecycleMu）
	lifecycleMu sync.Mutex
	// windowMu 串行化主窗口延迟创建与唤醒，防止托盘/通知/Activate 并发触发重复建窗（禁止在已持 mu 时获取 windowMu）
	windowMu sync.Mutex

	mu         sync.RWMutex
	wailsApp   *application.App
	dockSvc    *dock.DockService
	notifySvc  *notifications.NotificationService
	tray       *application.SystemTray
	mainWin    *application.WebviewWindow
	paths      DesktopPaths
	cliDataDir string
	cliPort    int
	cfg        DesktopConfig

	// 运行时后端态
	activeMode     string // local | attach | remote
	engine         *app.Engine
	proxy          *localHostProxy
	uiBaseURL      string
	backendBaseURL string
	activePort     int
	activeDataDir  string
	attachedNotice string
	cancelWatcher  context.CancelFunc
	sseWakeCh      chan struct{}
	sseIdleTimeout time.Duration

	// 实时状态（供托盘红点、Dock 角标与托盘一键拷码使用）
	appStarted  bool
	unreadCount int
	latestOTP   latestOTPCache
	recentOTPs  []latestOTPCache
	dndUntil    time.Time
	quitting    bool

	// 隐匿剪贴板写入与序列号安全自动清空（仅 OnlyIn 启用，Full 下为空结构体）
	otpClipboardState

	// 本地通知点击目标缓存（notifID -> payload）
	notifTargets map[string]notify.DesktopNotifyPayload

	// 会话级已通过原生保存对话框落盘的文件绝对路径白名单（防止任意路径/协议 RCE）
	allowedRevealPaths    map[string]struct{}
	execStarter           func(cmd *exec.Cmd) error
	notifyBackendOverride desktopNotificationBackend
	serviceUninstaller    func() error
	serviceStatusGetter   func() service.Status
	quitAppFn                 func()
	forceExitFn               func(int)
	postQuitForceExitOverride time.Duration

	// 窗口可见性与两级渐进休眠状态（均受 c.mu 保护）
	windowVisible               bool
	windowVisibilityKnown       bool
	hasUnsavedDraft             bool
	idleReleaseTimer            *time.Timer
	idleTimerGen                uint64
	freeOSMemTimer              *time.Timer
	idleReleasingWin            *application.WebviewWindow
	closingAfterRelease         *application.WebviewWindow
	mainWinBlank                bool
	mainWinTargetURL            string
	releaseGen                  uint64
	configWriteMu               sync.Mutex
	execJSFn                    func(win *application.WebviewWindow, js string)
	setURLFn                    func(win *application.WebviewWindow, url string)
	showWinFn                   func(win *application.WebviewWindow)
	hideWinFn                   func(win *application.WebviewWindow)
	isWinVisibleFn              func(win *application.WebviewWindow) bool
	isWinMinimisedFn            func(win *application.WebviewWindow) bool
	unminimiseWinFn             func(win *application.WebviewWindow)
	releaseStageDelayOverride   time.Duration
	releaseBlankDelayOverride   time.Duration
	releaseFreeDelayOverride    time.Duration
	emitMemoryReleaseFn         func()
	idleReleaseDurationOverride time.Duration
	freeOSMemoryDelayOverride   time.Duration
	emitVisibilityFn            func(visible bool)
	powerModeNotifyFn           func(mode string)
	releaseMainWindowFn         func() bool
	freeOSMemoryFn              func()
}

func (c *DesktopController) markAppStarted() {
	c.mu.Lock()
	c.appStarted = true
	c.mu.Unlock()
	c.setupNotificationCallbacks()
	c.refreshTrayAndBadge()
}

func newDesktopController(paths DesktopPaths, cliDataDir string) *DesktopController {
	cfg := loadDesktopConfig(paths)
	ctrl := &DesktopController{
		paths:              paths,
		cliDataDir:         cliDataDir,
		cfg:                cfg,
		sseWakeCh:          make(chan struct{}, 1),
		notifTargets:       make(map[string]notify.DesktopNotifyPayload),
		allowedRevealPaths: make(map[string]struct{}),
		execStarter:        startAndReap,
	}
	ctrl.initClipboard()
	return ctrl
}

// CurrentBaseURL 返回当前前端 WebView 与本机回环调用的同源基准 URL
func (c *DesktopController) CurrentBaseURL() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.uiBaseURL
}

func (c *DesktopController) attachWailsServices(wailsApp *application.App, dockSvc *dock.DockService, notifySvc *notifications.NotificationService) {
	c.mu.Lock()
	c.wailsApp = wailsApp
	c.dockSvc = dockSvc
	c.notifySvc = notifySvc
	c.mu.Unlock()
}

// startBackend 按三态策略启动或连接 MailLite 后端，保证绝不与同目录已有后台服务重复建立两套 IMAP 连接
func (c *DesktopController) startBackend() error {
	c.lifecycleMu.Lock()
	defer c.lifecycleMu.Unlock()
	return c.startBackendLocked()
}

func (c *DesktopController) startBackendLocked() error {
	c.mu.RLock()
	cfg := c.cfg
	paths := c.paths
	cliOverride := c.cliDataDir
	cliPort := c.cliPort
	c.mu.RUnlock()

	localPort := cfg.LocalPort
	if cliPort > 0 && cliPort <= 65535 {
		localPort = cliPort
	}

	if cfg.Mode == connModeRemote && strings.TrimSpace(cfg.RemoteURL) != "" {
		return c.startRemoteBackend(strings.TrimSpace(cfg.RemoteURL))
	}

	targetDir := effectiveDataDir(cliOverride, paths, cfg)
	if err := os.MkdirAll(targetDir, 0o700); err != nil {
		return fmt.Errorf("创建数据目录失败: %w", err)
	}

	// 1. 先探测目标端口是否已有同目录 MailLite 后台服务（如 brew services / LaunchAgent / CLI）
	legacyOnPort := false
	probeURL := fmt.Sprintf("http://127.0.0.1:%d", localPort)
	if info, ok := probeLocalMailLiteHealth(probeURL); ok {
		if sameCanonicalDir(info.DataDir, targetDir) {
			log.Printf("[desktop] 检测到同目录 MailLite 服务已在 :%d 运行 (version=%s)，自动进入「本地附着模式」避免双 IMAP 与 SQLite 争锁", localPort, info.Version)
			return c.startAttachBackend(probeURL, localPort, targetDir, info.Version)
		}
		if strings.TrimSpace(info.DataDir) == "" {
			legacyOnPort = true
		}
	}

	// 2. 端口空闲或被非同目录/旧版程序占用 -> 进程内启动独占单进程 Engine（必要时自动回退 :0 空闲端口）
	return c.startInProcessBackend(localPort, targetDir, legacyOnPort)
}

type localHealthProbe struct {
	OK             bool   `json:"ok"`
	App            string `json:"app"`
	Service        string `json:"service"`
	Edition        string `json:"edition"`
	Version        string `json:"version"`
	Port           int    `json:"port"`
	DataDir        string `json:"data_dir"`
	DesktopManaged bool   `json:"desktop_managed"`
}

func probeLocalMailLiteHealth(baseURL string) (localHealthProbe, bool) {
	client := &http.Client{Timeout: 900 * time.Millisecond}
	resp, err := client.Get(strings.TrimRight(baseURL, "/") + "/api/health")
	if err != nil {
		return localHealthProbe{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return localHealthProbe{}, false
	}
	var out localHealthProbe
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return localHealthProbe{}, false
	}
	if !out.OK || (out.App != "maillite" && out.Service != "mailbox-hub") {
		return localHealthProbe{}, false
	}
	return out, true
}

func (c *DesktopController) startInProcessBackend(preferredPort int, dataDir string, legacyOnPort bool) error {
	c.mu.RLock()
	portable := c.paths.Portable
	c.mu.RUnlock()

	coreCfg, err := config.Default()
	if err != nil {
		return err
	}
	coreCfg.Host = "0.0.0.0"
	coreCfg.Port = preferredPort
	coreCfg.DataDir = dataDir
	coreCfg.DesktopManaged = true
	coreCfg.PreferKeyfile = true // 根治 macOS ad-hoc 签名反复弹 Keychain 授权框，且 100% 兼容老用户 Keychain 数据
	coreCfg.AutoPortFallback = true
	// 绿色便携模式强制隔离在便携目录 .master.key 内，绝不读写宿主机系统 Keychain
	if portable || strings.TrimSpace(os.Getenv("MAILBOX_DISABLE_KEYCHAIN")) == "1" {
		coreCfg.DisableKey = true
	}

	eng, err := app.Start(app.Options{
		Config:           coreCfg,
		AutoPortFallback: true,
		VaultOptions: crypto.VaultOptions{
			PreferKeyfile: true,
			SkipKeychain:  coreCfg.DisableKey,
		},
		HostBridge:      c,
		OnDesktopNotify: c.DispatchDesktopNotify,
		OnRestartRequest: func() {
			// 自动更新退出必须在后台协程先完成 SQLite/IMAP/HTTP 停机再调 wailsApp.Quit()，
			// 彻底避免 Wails Windows Quit() 在 Win32 UI 主线程内同步执行 OnShutdown 引发 5s 假死或 InvokeSync AB-BA 死锁
			c.requestGracefulQuit(350*time.Millisecond, 4*time.Second, 2500*time.Millisecond)
		},
	})
	if err != nil {
		return err
	}

	// 启动内存事件订阅，实时刷新托盘未读角标与最新 OTP（即使窗口销毁释放 WebView 也始终在线）
	cancelSub := c.startInProcessHubWatcher(eng)

	notice := ""
	if eng.PortFallback() {
		if legacyOnPort {
			notice = fmt.Sprintf("检测到旧版 MailLite 后台服务占用了端口 %d，桌面端已在 127.0.0.1:%d 启动新版内置内核；建议停止旧版服务以避免重复同步 IMAP", preferredPort, eng.Port())
		} else {
			notice = fmt.Sprintf("默认端口 %d 已被其他程序占用，桌面内核已自动切换至 127.0.0.1:%d", preferredPort, eng.Port())
		}
	}

	c.mu.Lock()
	c.activeMode = "local"
	c.engine = eng
	c.proxy = nil
	c.uiBaseURL = eng.BaseURL()
	c.backendBaseURL = eng.BaseURL()
	c.activePort = eng.Port()
	c.activeDataDir = eng.DataDir()
	c.attachedNotice = notice
	c.cancelWatcher = cancelSub
	c.mu.Unlock()

	// 初始化读取当前未读数与最近 OTP 填满托盘
	c.seedInitialTrayCountersFromStore(eng.Store())
	return nil
}

func (c *DesktopController) startAttachBackend(upstreamURL string, port int, dataDir string, upstreamVersion ...string) error {
	px, err := startLocalHostProxy(upstreamURL, c, false)
	if err != nil {
		return err
	}
	cancelWatcher := c.startBackgroundSSEWatcher(upstreamURL, px)

	upVer := ""
	if len(upstreamVersion) > 0 {
		upVer = updater.NormalizeTag(strings.TrimSpace(upstreamVersion[0]))
	}
	curVer := updater.NormalizeTag(config.Version)
	notice := fmt.Sprintf("已智能附着到本机已有后台 MailLite 服务 (127.0.0.1:%d)，避免重复建立 IMAP 连接与数据库锁竞争", port)
	if upVer != "" && curVer != "" && upVer != "dev" && curVer != "dev" && upVer != "v0.0.0" && curVer != "v0.0.0" && upVer != curVer {
		notice = fmt.Sprintf("检测到本机后台服务版本 (%s) 与当前桌面端 (%s) 不一致，收信与验证码提取实际由 :%d 后台服务执行；建议重启后台守护服务以应用最新规则", upVer, curVer, port)
	}

	c.mu.Lock()
	c.activeMode = "attach"
	c.engine = nil
	c.proxy = px
	c.uiBaseURL = px.BaseURL()
	c.backendBaseURL = upstreamURL
	c.activePort = port
	c.activeDataDir = dataDir
	c.attachedNotice = notice
	c.cancelWatcher = cancelWatcher
	c.mu.Unlock()

	go c.seedInitialTrayCountersFromUpstream(upstreamURL, px)
	return nil
}

func (c *DesktopController) startRemoteBackend(remoteURL string) error {
	px, err := startLocalHostProxy(remoteURL, c, true)
	if err != nil {
		return err
	}
	cancelWatcher := c.startBackgroundSSEWatcher(remoteURL, px)

	c.mu.Lock()
	c.activeMode = "remote"
	c.engine = nil
	c.proxy = px
	c.uiBaseURL = px.BaseURL()
	c.backendBaseURL = remoteURL
	c.activePort = 0
	c.activeDataDir = effectiveDataDir(c.cliDataDir, c.paths, c.cfg)
	c.attachedNotice = fmt.Sprintf("当前连接远程 MailLite 服务器：%s", remoteURL)
	c.cancelWatcher = cancelWatcher
	c.mu.Unlock()

	go c.seedInitialTrayCountersFromUpstream(remoteURL, px)
	return nil
}

func (c *DesktopController) markQuitting() {
	c.mu.Lock()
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
	c.mu.Unlock()
	c.cancelClipboardClearTimer()
}

// SetHasUnsavedDraft 同步前端是否存在未保存草稿（供空闲释放前保护判断）
func (c *DesktopController) SetHasUnsavedDraft(hasDraft bool) {
	c.mu.Lock()
	c.hasUnsavedDraft = hasDraft
	c.mu.Unlock()
}

func (c *DesktopController) HasUnsavedDraft() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.hasUnsavedDraft
}

func normalizeLastRoute(route string) string {
	r := strings.TrimSpace(route)
	if r == "" || !strings.HasPrefix(r, "/") || strings.HasPrefix(r, "//") {
		return ""
	}
	return r
}

// normalizeHostResumeRoute 校验并归一化前端上报的完整恢复路由（允许 / 与 /tg 携带查询参数）。
func normalizeHostResumeRoute(route string) (string, bool) {
	r := normalizeLastRoute(route)
	if r == "" || len(r) > 1024 {
		return "", false
	}
	for _, ch := range r {
		if ch < 32 || ch == 127 || ch == '\\' {
			return "", false
		}
	}
	base := r
	if i := strings.IndexAny(base, "?#"); i >= 0 {
		base = base[:i]
	}
	if base != "/" && base != "/tg" {
		return "", false
	}
	if i := strings.IndexByte(r, '#'); i >= 0 {
		r = r[:i]
	}
	return r, true
}

// SetLastRoute 记录并持久化前端最近访问的站内路由（保留查询参数）
func (c *DesktopController) SetLastRoute(route string) {
	r := normalizeLastRoute(route)
	if r == "" {
		return
	}
	c.configWriteMu.Lock()
	defer c.configWriteMu.Unlock()
	c.mu.Lock()
	c.cfg.LastRoute = r
	cfgCopy := c.cfg
	paths := c.paths
	c.mu.Unlock()
	if paths.ConfigFile != "" {
		_ = saveDesktopConfig(paths, cfgCopy)
	}
}

func (c *DesktopController) LastRoute() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return strings.TrimSpace(c.cfg.LastRoute)
}

// onWindowVisibilityChanged 统一收敛窗口前后台状态：去重广播、管理空闲释放定时器与延迟释放 Go 堆内存
func (c *DesktopController) onWindowVisibilityChanged(visible bool) {
	c.mu.Lock()
	if c.windowVisibilityKnown && c.windowVisible == visible {
		c.mu.Unlock()
		return
	}
	c.windowVisible = visible
	c.windowVisibilityKnown = true

	if visible {
		c.idleTimerGen++
		if c.idleReleaseTimer != nil {
			c.idleReleaseTimer.Stop()
			c.idleReleaseTimer = nil
		}
		if c.freeOSMemTimer != nil {
			c.freeOSMemTimer.Stop()
			c.freeOSMemTimer = nil
		}
	} else if !c.quitting {
		if c.cfg.CloseAction == closeActionHide {
			delay := time.Duration(0)
			if c.idleReleaseDurationOverride > 0 {
				delay = c.idleReleaseDurationOverride
			} else if c.cfg.IdleReleaseMinutes > 0 {
				delay = time.Duration(c.cfg.IdleReleaseMinutes) * time.Minute
			}
			if delay > 0 {
				if c.idleReleaseTimer != nil {
					c.idleReleaseTimer.Stop()
				}
				c.idleTimerGen++
				gen := c.idleTimerGen
				c.idleReleaseTimer = time.AfterFunc(delay, func() {
					c.handleIdleReleaseTimer(gen)
				})
			} else {
				if c.idleReleaseTimer != nil {
					c.idleReleaseTimer.Stop()
					c.idleReleaseTimer = nil
				}
				c.idleTimerGen++
			}
		}

		freeDelay := 2 * time.Second
		if c.freeOSMemoryDelayOverride > 0 {
			freeDelay = c.freeOSMemoryDelayOverride
		}
		if c.freeOSMemTimer != nil {
			c.freeOSMemTimer.Stop()
		}
		c.freeOSMemTimer = time.AfterFunc(freeDelay, func() {
			c.mu.Lock()
			shouldFree := !c.quitting && !c.windowVisible
			freeFn := c.freeOSMemoryFn
			c.mu.Unlock()
			if shouldFree {
				if freeFn != nil {
					freeFn()
				} else {
					debug.FreeOSMemory()
				}
			}
		})
	}
	c.mu.Unlock()

	c.emitHostVisibility(visible)
	c.notifyBackendPowerMode(visible)
}

func (c *DesktopController) emitHostVisibility(visible bool) {
	c.mu.RLock()
	emitFn := c.emitVisibilityFn
	win := c.mainWin
	eng := c.engine
	c.mu.RUnlock()

	if emitFn != nil {
		emitFn(visible)
		return
	}
	if eng != nil && eng.Hub() != nil {
		eng.Hub().Broadcast("host_visibility", map[string]any{"visible": visible})
	}
	if win != nil {
		if raw, err := json.Marshal(map[string]bool{"visible": visible}); err == nil {
			win.ExecJS(fmt.Sprintf(`window.dispatchEvent(new CustomEvent("maillite:host-visibility", { detail: %s }));`, string(raw)))
		}
	}
}

func (c *DesktopController) notifyBackendPowerMode(visible bool) {
	mode := "background"
	if visible {
		mode = "foreground"
	}

	c.mu.RLock()
	notifyFn := c.powerModeNotifyFn
	eng := c.engine
	baseURL := strings.TrimRight(strings.TrimSpace(c.backendBaseURL), "/")
	px := c.proxy
	c.mu.RUnlock()

	if notifyFn != nil {
		notifyFn(mode)
		return
	}
	if eng != nil {
		_ = eng.SetPowerMode(mode)
		return
	}
	if baseURL == "" {
		return
	}

	go func() {
		body, err := json.Marshal(map[string]string{"mode": mode})
		if err != nil {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/api/system/power-mode", bytes.NewReader(body))
		if err != nil {
			return
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", baseURL)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		if px != nil {
			if ck := px.UpstreamAuthCookie(); ck != nil {
				req.AddCookie(ck)
			}
		}
		client := &http.Client{Timeout: 2 * time.Second}
		resp, err := client.Do(req)
		if err != nil {
			return
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	}()
}

func (c *DesktopController) handleIdleReleaseTimer(gen uint64) {
	c.mu.Lock()
	if c.quitting || c.idleTimerGen != gen || c.windowVisible || c.cfg.CloseAction != closeActionHide {
		c.mu.Unlock()
		return
	}
	if c.hasUnsavedDraft {
		c.idleReleaseTimer = nil
		c.mu.Unlock()
		log.Println("[desktop] 窗口隐藏到期但存在未保存草稿，跳过本次 WebView 空闲释放")
		return
	}
	c.idleReleaseTimer = nil
	releaseFn := c.releaseMainWindowFn
	freeFn := c.freeOSMemoryFn
	c.mu.Unlock()

	released := false
	if releaseFn != nil {
		released = releaseFn()
	} else {
		released = c.releaseMainWindowForIdle()
	}
	if released {
		if freeFn != nil {
			freeFn()
		} else {
			debug.FreeOSMemory()
		}
	}
}

// releaseMainWindowForIdle 主动释放当前主窗口 WebView 页面并隐藏保留复用（不触发用户关闭策略）
func (c *DesktopController) releaseMainWindowForIdle() bool {
	c.windowMu.Lock()
	defer c.windowMu.Unlock()

	c.mu.Lock()
	if c.quitting || c.windowVisible || c.hasUnsavedDraft || c.mainWin == nil {
		c.mu.Unlock()
		return false
	}
	win := c.mainWin
	c.idleReleasingWin = win
	c.idleReleaseTimer = nil
	c.mu.Unlock()

	c.unloadMainWindowToReuse(win, "idle")
	log.Println("[desktop] 窗口长时间隐藏且无未保存草稿，已主动卸载 WebView 页面降低内存占用")
	return true
}

func (c *DesktopController) hasActiveBackend() bool {
	c.mu.RLock()
	active := c.engine != nil || c.proxy != nil || c.cancelWatcher != nil
	c.mu.RUnlock()
	return active
}

func (c *DesktopController) stopBackendBounded(timeout time.Duration) {
	if !c.hasActiveBackend() {
		return
	}
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		c.stopBackend(ctx)
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
		log.Printf("[desktop] 后端停机超过 %v，已放行主线程退出避免窗口未响应", timeout)
	}
}

func (c *DesktopController) stopBackend(ctx context.Context) {
	c.lifecycleMu.Lock()
	defer c.lifecycleMu.Unlock()
	c.stopBackendLocked(ctx)
}

func (c *DesktopController) stopBackendLocked(ctx context.Context) {
	c.mu.Lock()
	eng := c.engine
	px := c.proxy
	cancelW := c.cancelWatcher
	c.engine = nil
	c.proxy = nil
	c.cancelWatcher = nil
	c.mu.Unlock()

	if cancelW != nil {
		cancelW()
	}
	if px != nil {
		_ = px.Close(ctx)
	}
	if eng != nil {
		_ = eng.Close(ctx)
	}
}

func (c *DesktopController) startInProcessHubWatcher(eng *app.Engine) context.CancelFunc {
	ctx, cancel := context.WithCancel(context.Background())
	ch, unsub := eng.Hub().Subscribe()
	go func() {
		defer unsub()
		for {
			select {
			case <-ctx.Done():
				return
			case raw, ok := <-ch:
				if !ok {
					return
				}
				var env struct {
					Type    string          `json:"type"`
					Payload json.RawMessage `json:"payload"`
				}
				if json.Unmarshal(raw, &env) != nil {
					continue
				}
				switch env.Type {
				case "overview_counts":
					var counts store.OverviewCounts
					if json.Unmarshal(env.Payload, &counts) == nil {
						c.updateUnreadCount(counts.Unread)
					}
				case "new_message":
					var msg store.MessageSummary
					if json.Unmarshal(env.Payload, &msg) == nil && (msg.OTPCode != "" || (config.IsLite && msg.VerifyURL != "")) {
						sender := msg.FromName
						if sender == "" {
							sender = msg.FromAddress
						}
						c.recordLatestOTP(msg.OTPCode, sender, msg.VerifyURL, msg.ID)
					}
				}
			}
		}
	}()
	return cancel
}

func (c *DesktopController) seedInitialTrayCountersFromStore(st *store.Store) {
	if st == nil {
		return
	}
	if counts, err := st.GetOverviewCounts(); err == nil {
		c.updateUnreadCount(counts.Unread)
	}
	if otpSummary, err := st.GetOTPBotSummary(0); err == nil && (otpSummary.LastOTPCode != "" || (config.IsLite && otpSummary.LastVerifyURL != "")) && otpSummary.LastReceivedAt != nil {
		if time.Since(*otpSummary.LastReceivedAt) <= 30*time.Minute {
			c.recordLatestOTPAt(otpSummary.LastOTPCode, otpSummary.LastSenderName, otpSummary.LastVerifyURL, otpSummary.LastMessageID, *otpSummary.LastReceivedAt)
		}
	}
}

func (c *DesktopController) seedInitialTrayCountersFromUpstream(baseURL string, px *localHostProxy) {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		return
	}
	client := &http.Client{Timeout: 4 * time.Second}

	doGet := func(path string, dst any) bool {
		req, err := http.NewRequest(http.MethodGet, base+path, nil)
		if err != nil {
			return false
		}
		if px != nil {
			if ck := px.UpstreamAuthCookie(); ck != nil {
				req.AddCookie(ck)
			}
		}
		resp, err := client.Do(req)
		if err != nil {
			return false
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return false
		}
		return json.NewDecoder(resp.Body).Decode(dst) == nil
	}

	var ov struct {
		Counts store.OverviewCounts `json:"counts"`
	}
	if doGet("/api/overview", &ov) {
		c.updateUnreadCount(ov.Counts.Unread)
	}

	var tgResp struct {
		OTPBot store.OTPBotSummary `json:"otp_bot"`
	}
	if doGet("/api/tg/threads?limit=1", &tgResp) && (tgResp.OTPBot.LastOTPCode != "" || (config.IsLite && tgResp.OTPBot.LastVerifyURL != "")) && tgResp.OTPBot.LastReceivedAt != nil {
		if time.Since(*tgResp.OTPBot.LastReceivedAt) <= 30*time.Minute {
			c.recordLatestOTPAt(tgResp.OTPBot.LastOTPCode, tgResp.OTPBot.LastSenderName, tgResp.OTPBot.LastVerifyURL, tgResp.OTPBot.LastMessageID, *tgResp.OTPBot.LastReceivedAt)
		}
	}
}

func (c *DesktopController) Pause() {
	c.mu.RLock()
	eng := c.engine
	c.mu.RUnlock()
	if eng != nil {
		log.Println("[desktop] 系统即将休眠，暂停 IMAP 长连接释放半开 Socket")
		eng.Pause()
	}
}

func (c *DesktopController) Resume() {
	c.mu.RLock()
	eng := c.engine
	mode := c.activeMode
	wakeCh := c.sseWakeCh
	c.mu.RUnlock()
	if eng != nil {
		log.Println("[desktop] 系统唤醒，立即重建新鲜 IMAP 连接并同步新邮件")
		eng.Resume()
		return
	}
	if (mode == "attach" || mode == "remote" || wakeCh != nil) && wakeCh != nil {
		log.Println("[desktop] 系统唤醒，立即唤醒重连后台 SSE 事件监听")
		select {
		case wakeCh <- struct{}{}:
		default:
		}
	}
}

func (c *DesktopController) triggerSyncAll() {
	c.mu.RLock()
	eng := c.engine
	backendURL := c.backendBaseURL
	px := c.proxy
	c.mu.RUnlock()

	if eng != nil {
		eng.Manager().TriggerSyncAll()
		return
	}
	if backendURL != "" {
		go func() {
			_ = triggerUpstreamSyncAll(context.Background(), backendURL, px)
		}()
	}
}

func triggerUpstreamSyncAll(ctx context.Context, backendURL string, px *localHostProxy) error {
	parsed, err := url.Parse(strings.TrimSpace(backendURL))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return fmt.Errorf("无效的上游地址: %q", backendURL)
	}
	target := strings.TrimRight(parsed.String(), "/") + "/api/accounts/sync-all"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, strings.NewReader("{}"))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", parsed.Scheme+"://"+parsed.Host)
	if ck := px.UpstreamAuthCookie(); ck != nil {
		req.AddCookie(ck)
	}
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return fmt.Errorf("上游同步返回状态 %d", resp.StatusCode)
	}
	return nil
}

func (c *DesktopController) updateUnreadCount(unread int) {
	if unread < 0 {
		unread = 0
	}
	c.mu.Lock()
	changed := c.unreadCount != unread
	c.unreadCount = unread
	c.mu.Unlock()
	if changed {
		c.refreshTrayAndBadge()
	}
}

func (c *DesktopController) recordLatestOTP(code, sender, verifyURL string, msgID int64) {
	c.recordLatestOTPAt(code, sender, verifyURL, msgID, time.Now())
}

func (c *DesktopController) recordLatestOTPAt(code, sender, verifyURL string, msgID int64, receivedAt time.Time) {
	code = strings.TrimSpace(code)
	verifyURL = strings.TrimSpace(verifyURL)
	if !config.IsLite {
		if code == "" {
			return
		}
	} else if code == "" && verifyURL == "" {
		return
	}
	if receivedAt.IsZero() {
		receivedAt = time.Now()
	}
	entry := latestOTPCache{
		Code:       code,
		Sender:     strings.TrimSpace(sender),
		VerifyURL:  verifyURL,
		MessageID:  msgID,
		ReceivedAt: receivedAt,
	}
	c.mu.Lock()
	if config.IsLite {
		next := make([]latestOTPCache, 0, len(c.recentOTPs)+1)
		next = append(next, entry)
		for _, prev := range c.recentOTPs {
			if msgID > 0 {
				if prev.MessageID == msgID {
					continue
				}
			} else if prev.Code == code && prev.VerifyURL == verifyURL {
				continue
			}
			next = append(next, prev)
		}
		if len(next) > 5 {
			next = next[:5]
		}
		c.recentOTPs = next
		c.latestOTP = next[0]
	} else {
		c.latestOTP = entry
	}
	c.mu.Unlock()
	c.refreshTrayMenu()
}

// IsAutoCopyDNDActive 返回当前是否处于「暂停自动拷码与弹窗」的 30 分钟免打扰窗口内
func (c *DesktopController) IsAutoCopyDNDActive() bool {
	if !config.IsLite {
		return false
	}
	c.mu.RLock()
	until := c.dndUntil
	c.mu.RUnlock()
	return !until.IsZero() && time.Now().Before(until)
}

// SetAutoCopyDND 开启（d > 0）或取消（d <= 0）自动拷码与系统弹窗免打扰，并刷新托盘勾选状态
func (c *DesktopController) SetAutoCopyDND(d time.Duration) {
	if !config.IsLite {
		return
	}
	c.mu.Lock()
	if d <= 0 {
		c.dndUntil = time.Time{}
	} else {
		c.dndUntil = time.Now().Add(d)
	}
	c.mu.Unlock()
	c.refreshTrayMenu()
}

func (c *DesktopController) emitHostNavigate(target map[string]any) {
	c.mu.RLock()
	eng := c.engine
	win := c.mainWin
	c.mu.RUnlock()

	if eng != nil && eng.Hub() != nil {
		eng.Hub().Broadcast("host_navigate", target)
	}
	// 同时兼容附着/远程模式与新创建窗口：安全通过 JS CustomEvent 通知页面
	if win != nil {
		if raw, err := json.Marshal(target); err == nil {
			c.execJSInWindow(win, fmt.Sprintf(`window.dispatchEvent(new CustomEvent("maillite:host-navigate", { detail: %s }));`, string(raw)))
		}
	}
}

// ---------- server.HostBridge 完整实现 ----------

func (c *DesktopController) GetHostState(_ context.Context) (server.HostState, error) {
	c.mu.RLock()
	cfg := c.cfg
	paths := c.paths
	mode := c.activeMode
	port := c.activePort
	backendURL := c.backendBaseURL
	dataDir := c.activeDataDir
	notice := c.attachedNotice
	wailsApp := c.wailsApp
	win := c.mainWin
	quitting := c.quitting
	statusGetter := c.serviceStatusGetter
	c.mu.RUnlock()

	isFullscreen := false
	if win != nil && !quitting {
		isFullscreen = win.IsFullscreen()
	}

	autostartEnabled := false
	autostartSupported := true
	if wailsApp != nil && wailsApp.Autostart != nil {
		if enabled, err := wailsApp.Autostart.IsEnabled(); err == nil {
			autostartEnabled = enabled
		} else {
			autostartSupported = false
		}
	}
	cliWarn := false
	if statusGetter != nil {
		if st := statusGetter(); st.Supported && st.Installed {
			cliWarn = true
		}
	} else if runtime.GOOS == "darwin" {
		if st := service.GetStatus(); st.Supported && st.Installed {
			cliWarn = true
		}
	}

	return server.HostState{
		IsHost:           true,
		Platform:         currentPlatformKey(),
		Mode:             mode,
		Edition:          config.Edition,
		Version:          updater.NormalizeTag(config.Version),
		Port:             port,
		BackendURL:       backendURL,
		RemoteURL:        cfg.RemoteURL,
		DataDir:          dataDir,
		Portable:         paths.Portable,
		CloseAction:      cfg.CloseAction,
		Autostart:        autostartEnabled,
		AutostartSupport: autostartSupported,
		Language:         cfg.Language,
		Theme:            cfg.Theme,
		Fullscreen:       isFullscreen,
		AttachedNotice:   notice,
		CLIAutostartWarn: cliWarn,
	}, nil
}

func (c *DesktopController) OpenExternal(rawURL string) error {
	cleaned, ok := server.SanitizeExternalURL(rawURL)
	if !ok {
		return errors.New("仅允许打开 http / https / mailto 链接")
	}
	c.mu.RLock()
	wailsApp := c.wailsApp
	starter := c.execStarter
	c.mu.RUnlock()
	if wailsApp != nil && wailsApp.Browser != nil {
		return wailsApp.Browser.OpenURL(cleaned)
	}
	if starter != nil {
		return starter(buildOpenTargetCommand(runtime.GOOS, cleaned))
	}
	return openOSPathOrURL(cleaned)
}

// OpenVerifyURL 供托盘直接打开邮件中的确认链接，严格限定仅允许 http / https 协议（显式拒绝 mailto: 等）
func (c *DesktopController) OpenVerifyURL(rawURL string) error {
	cleaned, ok := server.SanitizeExternalURL(rawURL)
	if !ok {
		return errors.New("仅允许打开 http / https 确认链接")
	}
	parsed, err := url.Parse(cleaned)
	if err != nil || strings.TrimSpace(parsed.Host) == "" {
		return errors.New("无效的确认链接")
	}
	switch strings.ToLower(parsed.Scheme) {
	case "http", "https":
	default:
		return errors.New("仅允许打开 http / https 确认链接")
	}
	return c.OpenExternal(cleaned)
}

func (c *DesktopController) CopyText(text string) error {
	c.mu.RLock()
	wailsApp := c.wailsApp
	c.mu.RUnlock()
	if wailsApp != nil && wailsApp.Clipboard != nil {
		if wailsApp.Clipboard.SetText(text) {
			return nil
		}
	}
	return errors.New("写入系统剪贴板失败")
}

func (c *DesktopController) allowRevealPath(target string) {
	clean := cleanAbsPath(target)
	if clean == "" {
		return
	}
	c.mu.Lock()
	if c.allowedRevealPaths == nil {
		c.allowedRevealPaths = make(map[string]struct{})
	}
	c.allowedRevealPaths[clean] = struct{}{}
	c.mu.Unlock()
}

func (c *DesktopController) isAllowedSavedPathLocked(clean string) bool {
	if clean == "" || len(c.allowedRevealPaths) == 0 {
		return false
	}
	if _, ok := c.allowedRevealPaths[clean]; ok {
		return true
	}
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		for k := range c.allowedRevealPaths {
			if strings.EqualFold(k, clean) {
				return true
			}
		}
	}
	return false
}

func (c *DesktopController) SaveAttachment(_ context.Context, filename string, data []byte) (string, bool, error) {
	c.mu.RLock()
	wailsApp := c.wailsApp
	win := c.mainWin
	lang := c.cfg.Language
	c.mu.RUnlock()

	if wailsApp == nil || wailsApp.Dialog == nil {
		return "", false, errors.New("桌面保存对话框未就绪")
	}

	safeName := filepath.Base(strings.TrimSpace(filename))
	if safeName == "" || safeName == "." {
		safeName = "attachment.bin"
	}
	isBackup := strings.HasSuffix(strings.ToLower(safeName), ".mlbak")
	title := "保存附件"
	if isBackup {
		title = "保存加密备份包"
	}
	if lang == "en" {
		title = "Save Attachment"
		if isBackup {
			title = "Save Encrypted Backup"
		}
	}

	dlg := wailsApp.Dialog.SaveFile().
		SetMessage(title).
		SetFilename(safeName).
		CanCreateDirectories(true)
	if win != nil {
		dlg.AttachToWindow(win)
	}
	target, err := dlg.PromptForSingleSelection()
	if err != nil {
		return "", false, err
	}
	if strings.TrimSpace(target) == "" {
		return "", true, nil
	}
	filePerm := os.FileMode(0o644)
	if isBackup {
		filePerm = 0o600
	}
	if err := os.WriteFile(target, data, filePerm); err != nil {
		return "", false, fmt.Errorf("写入文件失败: %w", err)
	}
	c.allowRevealPath(target)
	return target, false, nil
}

func sanitizeDesktopBatchFilename(raw string, fallback string) string {
	return server.SanitizeBatchAttachmentFilename(raw, fallback)
}

// writeUniqueAttachmentFile 将单个附件以原子排他方式写入目标目录，若遇同名文件自动追加 (1)/(2) 避免静默覆盖。
func writeUniqueAttachmentFile(targetDir, filename string, data []byte) (string, error) {
	safeName := sanitizeDesktopBatchFilename(filename, "attachment.bin")
	ext := filepath.Ext(safeName)
	base := strings.TrimSuffix(safeName, ext)

	for seq := 0; seq < 10000; seq++ {
		candName := safeName
		if seq > 0 {
			candName = fmt.Sprintf("%s (%d)%s", base, seq, ext)
		}
		dest := filepath.Join(targetDir, candName)
		f, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if err != nil {
			if errors.Is(err, os.ErrExist) {
				continue
			}
			return "", err
		}
		_, writeErr := f.Write(data)
		closeErr := f.Close()
		if writeErr != nil {
			_ = os.Remove(dest)
			return "", writeErr
		}
		if closeErr != nil {
			_ = os.Remove(dest)
			return "", closeErr
		}
		return dest, nil
	}
	return "", fmt.Errorf("目标目录中同名文件过多: %s", safeName)
}

func (c *DesktopController) saveAttachmentsIntoDir(ctx context.Context, targetDir string, files []server.HostAttachmentFile) (string, int, error) {
	return c.saveAttachmentsIntoDirWithWriter(ctx, targetDir, files, writeUniqueAttachmentFile)
}

func (c *DesktopController) saveAttachmentsIntoDirWithWriter(
	ctx context.Context,
	targetDir string,
	files []server.HostAttachmentFile,
	writeFn func(dir, name string, data []byte) (string, error),
) (string, int, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return "", 0, err
	}
	info, err := os.Stat(targetDir)
	if err != nil {
		return "", 0, fmt.Errorf("目标保存目录不可访问: %w", err)
	}
	if !info.IsDir() {
		return "", 0, errors.New("目标保存路径不是有效目录")
	}

	writtenPaths := make([]string, 0, len(files))
	cleanup := func() {
		for _, p := range writtenPaths {
			_ = os.Remove(p)
		}
	}

	for idx, item := range files {
		if err := ctx.Err(); err != nil {
			cleanup()
			return "", 0, err
		}
		fallback := fmt.Sprintf("attachment-%d.bin", idx+1)
		name := sanitizeDesktopBatchFilename(item.Filename, fallback)
		savedPath, wErr := writeFn(targetDir, name, item.Data)
		if wErr != nil {
			cleanup()
			return "", 0, fmt.Errorf("写入文件 %s 失败: %w", name, wErr)
		}
		writtenPaths = append(writtenPaths, savedPath)
	}

	firstSaved := ""
	if len(writtenPaths) > 0 {
		firstSaved = writtenPaths[0]
		c.allowRevealPath(firstSaved)
	}
	return firstSaved, len(writtenPaths), nil
}

func (c *DesktopController) SaveAttachmentsToDir(ctx context.Context, files []server.HostAttachmentFile) (string, string, int, bool, error) {
	if len(files) == 0 {
		return "", "", 0, false, errors.New("没有可保存的附件")
	}
	if ctx != nil && ctx.Err() != nil {
		return "", "", 0, false, ctx.Err()
	}

	c.mu.RLock()
	wailsApp := c.wailsApp
	win := c.mainWin
	lang := c.cfg.Language
	c.mu.RUnlock()

	if wailsApp == nil || wailsApp.Dialog == nil {
		return "", "", 0, false, errors.New("桌面保存对话框未就绪")
	}

	title := fmt.Sprintf("选择附件保存文件夹（共 %d 个文件）", len(files))
	if lang == "en" {
		title = fmt.Sprintf("Choose Folder to Save %d Attachments", len(files))
	}

	dlg := wailsApp.Dialog.OpenFile().
		SetTitle(title).
		CanChooseFiles(false).
		CanChooseDirectories(true).
		CanCreateDirectories(true)
	if win != nil {
		dlg.AttachToWindow(win)
	}
	selectedDir, err := dlg.PromptForSingleSelection()
	if err != nil {
		return "", "", 0, false, err
	}
	targetDir := strings.TrimSpace(selectedDir)
	if targetDir == "" {
		return "", "", 0, true, nil
	}

	firstSaved, written, wErr := c.saveAttachmentsIntoDir(ctx, targetDir, files)
	if wErr != nil {
		return "", "", 0, false, wErr
	}
	return firstSaved, targetDir, written, false, nil
}

func hasUnsafeSchemeOrUNCPrefix(p string) bool {
	if strings.Contains(p, "://") || strings.HasPrefix(p, `\\`) || strings.HasPrefix(p, "//") {
		return true
	}
	// 排除 Windows 盘符 (如 C:\ 或 C:/) 后拦截任何 scheme:... 协议串（如 file:/, mailto:, ssh:）
	if idx := strings.IndexByte(p, ':'); idx > 0 {
		if idx == 1 && ((p[0] >= 'a' && p[0] <= 'z') || (p[0] >= 'A' && p[0] <= 'Z')) && len(p) > 2 && (p[2] == '\\' || p[2] == '/') {
			return false
		}
		if runtime.GOOS == "windows" {
			return true
		}
		if !strings.HasPrefix(p, "/") {
			return true
		}
	}
	return false
}

func buildRevealCommand(goos, clean string, isDir bool) *exec.Cmd {
	switch goos {
	case "darwin":
		if !isDir {
			return exec.Command("/usr/bin/open", "-R", "--", clean)
		}
		return exec.Command("/usr/bin/open", "--", clean)
	case "windows":
		if !isDir {
			return exec.Command("explorer.exe", "/select,"+clean)
		}
		return exec.Command("explorer.exe", clean)
	default:
		dir := clean
		if !isDir {
			dir = filepath.Dir(clean)
		}
		return exec.Command("xdg-open", dir)
	}
}

func (c *DesktopController) RevealPath(target string) error {
	p := strings.TrimSpace(target)
	if p == "" {
		return errors.New("路径为空")
	}
	if hasUnsafeSchemeOrUNCPrefix(p) {
		return fmt.Errorf("%w: 拒绝包含 URL 协议或网络共享前缀的路径", server.ErrHostPermissionDenied)
	}
	if !filepath.IsAbs(p) {
		return fmt.Errorf("%w: 仅接受本机绝对路径", server.ErrHostPermissionDenied)
	}

	clean := cleanAbsPath(p)
	if clean == "" || !filepath.IsAbs(clean) || hasUnsafeSchemeOrUNCPrefix(clean) {
		return fmt.Errorf("%w: 无效的规范路径", server.ErrHostPermissionDenied)
	}
	if strings.HasSuffix(strings.ToLower(clean), ".app") {
		return fmt.Errorf("%w: 禁止直接打开或揭示 .app 应用包", server.ErrHostPermissionDenied)
	}

	c.mu.RLock()
	inSaved := c.isAllowedSavedPathLocked(clean)
	isLocalDataDir := c.activeMode != "remote" && strings.TrimSpace(c.activeDataDir) != "" && sameCanonicalDir(clean, c.activeDataDir)
	starter := c.execStarter
	c.mu.RUnlock()

	if !inSaved && !isLocalDataDir {
		return fmt.Errorf("%w: 拒绝访问未授权的宿主机路径", server.ErrHostPermissionDenied)
	}

	info, err := os.Stat(clean)
	if err != nil {
		return fmt.Errorf("目标路径不存在: %w", err)
	}
	if info.IsDir() {
		if !isLocalDataDir {
			return fmt.Errorf("%w: 已保存附件路径不允许指向目录", server.ErrHostPermissionDenied)
		}
	} else if !info.Mode().IsRegular() {
		return fmt.Errorf("%w: 仅允许定位普通文件", server.ErrHostPermissionDenied)
	}

	if starter == nil {
		starter = startAndReap
	}
	return starter(buildRevealCommand(runtime.GOOS, clean, info.IsDir()))
}

func (c *DesktopController) UpdateHostPrefs(ctx context.Context, req server.HostPrefsUpdate) (server.HostState, error) {
	c.configWriteMu.Lock()
	defer c.configWriteMu.Unlock()
	if req.HasUnsavedDraft != nil {
		c.SetHasUnsavedDraft(*req.HasUnsavedDraft)
		if req.CloseAction == nil && req.Autostart == nil && req.Language == nil && req.Theme == nil && req.Route == nil && req.ClassicLayout == nil {
			return c.GetHostState(ctx)
		}
	}

	c.mu.Lock()
	langChanged := false
	routeChanged := false
	classicLayoutChanged := false
	if req.CloseAction != nil {
		switch *req.CloseAction {
		case closeActionHide, closeActionDestroyWebview, closeActionQuit:
			c.cfg.CloseAction = *req.CloseAction
		}
	}
	if req.Language != nil && (*req.Language == "zh" || *req.Language == "en") {
		if c.cfg.Language != *req.Language {
			c.cfg.Language = *req.Language
			langChanged = true
		}
	}
	if req.Theme != nil && (*req.Theme == "light" || *req.Theme == "dark" || *req.Theme == "system") {
		c.cfg.Theme = *req.Theme
	}
	if req.Route != nil {
		full, ok := normalizeHostResumeRoute(*req.Route)
		if ok && c.cfg.LastRoute != full {
			baseChanged := effectiveWindowRoute(c.cfg.LastRoute) != effectiveWindowRoute(full)
			c.cfg.LastRoute = full
			routeChanged = baseChanged
		}
	}
	if req.ClassicLayout != nil && (*req.ClassicLayout == "floating-paper" || *req.ClassicLayout == "tri-islands") {
		if c.cfg.ClassicLayout != *req.ClassicLayout {
			c.cfg.ClassicLayout = *req.ClassicLayout
			classicLayoutChanged = true
		}
	}
	cfgCopy := c.cfg
	paths := c.paths
	wailsApp := c.wailsApp
	win := c.mainWin
	c.mu.Unlock()

	if err := saveDesktopConfig(paths, cfgCopy); err != nil {
		return server.HostState{}, err
	}

	if req.Autostart != nil && wailsApp != nil && wailsApp.Autostart != nil {
		curEnabled, curErr := wailsApp.Autostart.IsEnabled()
		if curErr != nil || curEnabled != *req.Autostart {
			if *req.Autostart {
				if err := wailsApp.Autostart.Enable(); err != nil {
					return server.HostState{}, fmt.Errorf("启用开机自启失败: %w", err)
				}
			} else if curErr == nil {
				if err := wailsApp.Autostart.Disable(); err != nil {
					return server.HostState{}, fmt.Errorf("关闭开机自启失败: %w", err)
				}
			}
			c.refreshTrayMenu()
		}
	}

	if langChanged {
		c.refreshTrayMenu()
		c.installAppMenu()
	}
	if req.Theme != nil || routeChanged {
		c.applyWindowTheme(cfgCopy.Theme)
	}
	if (req.Route != nil || classicLayoutChanged) && win != nil {
		targetRoute := cfgCopy.LastRoute
		syncMacTrafficLights(win, targetRoute, cfgCopy.ClassicLayout)
	}

	return c.GetHostState(ctx)
}

func (c *DesktopController) PickAndMigrateDataDir(ctx context.Context) (server.HostState, bool, error) {
	c.lifecycleMu.Lock()
	defer c.lifecycleMu.Unlock()

	c.mu.RLock()
	wailsApp := c.wailsApp
	win := c.mainWin
	paths := c.paths
	curDir := c.activeDataDir
	mode := c.activeMode
	lang := c.cfg.Language
	c.mu.RUnlock()

	if paths.Portable {
		return server.HostState{}, false, errors.New("当前处于绿色便携模式，数据目录固定位于软件同级 data/ 文件夹")
	}
	if mode == "remote" {
		return server.HostState{}, false, fmt.Errorf("%w: 当前连接远程服务器，请先切回本地托管模式后再迁移数据目录", server.ErrHostPermissionDenied)
	}
	if mode == "attach" {
		if lang == "en" {
			return server.HostState{}, false, errors.New("Cannot hot-copy active SQLite WAL while attached to a running background service; please pause or stop the background service in Settings (or terminal) before migrating the data directory")
		}
		return server.HostState{}, false, errors.New("当前已附着到正在运行的后台常驻服务，禁止直接热拷贝活跃 SQLite 数据库；请先在「设置」或终端暂停后台常驻服务后再迁移数据目录")
	}
	if wailsApp == nil || wailsApp.Dialog == nil {
		return server.HostState{}, false, errors.New("系统目录选择器未就绪")
	}

	title := "选择新的 MailLite 数据存储目录"
	if lang == "en" {
		title = "Choose MailLite Data Directory"
	}
	dlg := wailsApp.Dialog.OpenFile().
		SetTitle(title).
		CanChooseFiles(false).
		CanChooseDirectories(true).
		CanCreateDirectories(true).
		SetDirectory(filepath.Dir(curDir))
	if win != nil {
		dlg.AttachToWindow(win)
	}
	selected, err := dlg.PromptForSingleSelection()
	if err != nil {
		return server.HostState{}, false, err
	}
	selected = strings.TrimSpace(selected)
	if selected == "" {
		st, _ := c.GetHostState(ctx)
		return st, true, nil
	}

	// 先暂停并安全关闭当前内核（确保 SQLite WAL 完全刷盘再复制，防损坏；透传 ctx 以支持 HTTP Handler 内触发）
	c.stopBackendLocked(ctx)

	if err := copyDataDirSafely(curDir, selected); err != nil {
		// 迁移失败立即恢复原目录内核
		_ = c.startBackendLocked()
		return server.HostState{}, false, err
	}

	c.mu.Lock()
	c.cfg.DataDir = cleanAbsPath(selected)
	c.cfg.Mode = connModeLocal
	c.cliDataDir = ""
	cfgCopy := c.cfg
	c.mu.Unlock()

	if err := saveDesktopConfig(paths, cfgCopy); err != nil {
		return server.HostState{}, false, err
	}
	if err := c.startBackendLocked(); err != nil {
		return server.HostState{}, false, fmt.Errorf("迁移完成但重启内核失败: %w", err)
	}
	c.reloadMainWindowToCurrentBaseURL()
	c.refreshTrayMenu()
	st, err := c.GetHostState(ctx)
	return st, false, err
}

func (c *DesktopController) OpenDataDir() error {
	c.mu.RLock()
	mode := c.activeMode
	dir := c.activeDataDir
	c.mu.RUnlock()
	if mode == "remote" {
		return fmt.Errorf("%w: 远程连接模式下不支持打开本机数据目录", server.ErrHostPermissionDenied)
	}
	if strings.TrimSpace(dir) == "" {
		return errors.New("数据目录未初始化")
	}
	return c.RevealPath(dir)
}

func (c *DesktopController) SwitchConnectionMode(ctx context.Context, req server.ConnectionSwitchReq) (server.HostState, error) {
	mode := strings.TrimSpace(strings.ToLower(req.Mode))
	if mode != connModeLocal && mode != connModeRemote {
		return server.HostState{}, errors.New("无效的连接模式（仅支持 local 或 remote）")
	}
	remoteURL := strings.TrimSpace(req.RemoteURL)
	if mode == connModeRemote {
		u, err := url.Parse(remoteURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return server.HostState{}, errors.New("请填写有效的远程服务器地址（例如 https://mail.example.com）")
		}
		remoteURL = strings.TrimRight(u.String(), "/")
	}

	c.lifecycleMu.Lock()
	defer c.lifecycleMu.Unlock()

	c.mu.Lock()
	prevCfg := c.cfg
	c.cfg.Mode = mode
	if mode == connModeRemote {
		c.cfg.RemoteURL = remoteURL
	}
	if req.LocalPort > 0 && req.LocalPort <= 65535 {
		c.cfg.LocalPort = req.LocalPort
	}
	cfgCopy := c.cfg
	paths := c.paths
	c.mu.Unlock()

	c.stopBackendLocked(ctx)
	if err := c.startBackendLocked(); err != nil {
		c.mu.Lock()
		c.cfg = prevCfg
		c.mu.Unlock()
		if rbErr := c.startBackendLocked(); rbErr != nil {
			log.Printf("[desktop] 切换连接模式失败且回滚原模式启动异常: %v", rbErr)
			return server.HostState{}, fmt.Errorf("%w（回滚原模式亦失败: %v）", err, rbErr)
		}
		c.reloadMainWindowToCurrentBaseURL()
		c.refreshTrayMenu()
		return server.HostState{}, err
	}

	if err := saveDesktopConfig(paths, cfgCopy); err != nil {
		log.Printf("[desktop] 连接模式已切换但持久化配置写入失败: %v", err)
	}
	c.reloadMainWindowToCurrentBaseURL()
	c.refreshTrayMenu()
	return c.GetHostState(ctx)
}

// TakeoverCLIService 卸载旧版命令行 LaunchAgent 后台服务并在端口释放后无缝切换至桌面端单进程托管模式
func (c *DesktopController) TakeoverCLIService(ctx context.Context) (server.HostState, error) {
	c.lifecycleMu.Lock()
	defer c.lifecycleMu.Unlock()

	c.mu.RLock()
	mode := c.activeMode
	lang := c.cfg.Language
	localPort := c.cfg.LocalPort
	cliPort := c.cliPort
	prevBase := c.uiBaseURL
	uninstallFn := c.serviceUninstaller
	c.mu.RUnlock()

	if runtime.GOOS != "darwin" && uninstallFn == nil {
		if lang == "en" {
			return server.HostState{}, errors.New("Legacy LaunchAgent takeover is only supported on macOS")
		}
		return server.HostState{}, errors.New("仅 macOS 平台支持卸载旧版 LaunchAgent 后台服务")
	}
	if mode == connModeRemote {
		return server.HostState{}, fmt.Errorf("%w: 远程连接模式下不支持停用或接管本机后台服务", server.ErrHostPermissionDenied)
	}

	if cliPort > 0 && cliPort <= 65535 {
		localPort = cliPort
	}
	if uninstallFn == nil {
		uninstallFn = service.Uninstall
	}
	if err := uninstallFn(); err != nil {
		return server.HostState{}, err
	}

	// 等待旧后台服务收到 launchctl unload 后优雅退出并释放端口（最长约 1.5s）
	if localPort > 0 && localPort <= 65535 {
		probeURL := fmt.Sprintf("http://127.0.0.1:%d", localPort)
		deadline := time.Now().Add(1500 * time.Millisecond)
		for time.Now().Before(deadline) {
			if _, alive := probeLocalMailLiteHealth(probeURL); !alive {
				break
			}
			time.Sleep(60 * time.Millisecond)
		}
	}

	c.stopBackendLocked(ctx)
	if err := c.startBackendLocked(); err != nil {
		return server.HostState{}, fmt.Errorf("旧服务已卸载，但启动桌面端内置内核失败: %w", err)
	}

	c.refreshTrayMenu()
	newBase := c.CurrentBaseURL()
	if newBase != "" && newBase != prevBase {
		if server.IsHostHTTPInFlight(ctx) {
			go func() {
				time.Sleep(220 * time.Millisecond)
				c.reloadMainWindowToCurrentBaseURL()
			}()
		} else {
			c.reloadMainWindowToCurrentBaseURL()
		}
	}
	return c.GetHostState(ctx)
}

func startAndReap(cmd *exec.Cmd) error {
	if cmd == nil {
		return errors.New("空命令")
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() {
		_ = cmd.Wait()
	}()
	return nil
}

func buildOpenTargetCommand(goos, target string) *exec.Cmd {
	switch goos {
	case "darwin":
		return exec.Command("/usr/bin/open", "--", target)
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", target)
	default:
		return exec.Command("xdg-open", target)
	}
}

func openOSPathOrURL(target string) error {
	return startAndReap(buildOpenTargetCommand(runtime.GOOS, target))
}
