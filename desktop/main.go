package main

import (
	"flag"
	"log"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	"github.com/wailsapp/wails/v3/pkg/services/dock"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"mailbox-hub/desktop/assets"
	"mailbox-hub/internal/config"
	"mailbox-hub/internal/updater"
)

var version = "v1.3.20"

func configureDesktopRuntimeMemory() {
	if strings.TrimSpace(os.Getenv("GOMEMLIMIT")) == "" {
		debug.SetMemoryLimit(192 << 20)
	}
	if strings.TrimSpace(os.Getenv("GOGC")) == "" {
		debug.SetGCPercent(75)
	}
}

func main() {
	// Windows 原生自更新接力子模式必须在 application.New() 抢占 SingleInstance 锁之前执行，
	// 零 Wails/WebView2/SQLite 开销且不占用安装目录可执行文件句柄。
	if updater.MaybeRunWindowsUpdateHelper(os.Args[1:]) {
		return
	}
	configureDesktopRuntimeMemory()
	config.Version = version
	_ = os.Setenv("MAILLITE_DESKTOP_MANAGED", "1")

	var cliDataDir string
	var cliPort int
	var startHidden bool
	if rawEnvPort := strings.TrimSpace(os.Getenv("MAILLITE_DESKTOP_LOCAL_PORT")); rawEnvPort != "" {
		if p, err := strconv.Atoi(rawEnvPort); err == nil && p > 0 && p <= 65535 {
			cliPort = p
		}
	}
	fs := flag.NewFlagSet("maillite-desktop", flag.ContinueOnError)
	fs.StringVar(&cliDataDir, "data-dir", "", "覆盖默认或便携数据存储目录")
	fs.IntVar(&cliPort, "port", cliPort, "覆盖本地托管或附着探测端口（开发隔离调试使用）")
	fs.BoolVar(&startHidden, "hidden", false, "静默启动至系统托盘（适用于开机自启）")
	_ = fs.Parse(os.Args[1:])

	paths, err := detectDesktopPaths("")
	if err != nil {
		log.Fatalf("初始化桌面配置路径失败: %v", err)
	}
	singleInstID := desktopSingleInstID
	if strings.TrimSpace(cliDataDir) != "" {
		paths, singleInstID = applyCLIDataDirIsolation(paths, desktopSingleInstID, cliDataDir)
	}

	ctrl := newDesktopController(paths, cliDataDir)
	if cliPort > 0 && cliPort <= 65535 {
		ctrl.cliPort = cliPort
	}

	dockSvc := dock.New()
	notifySvc := notifications.New()

	// 必须先执行 application.New 完成 SingleInstance 抢占检查，再启动 SQLite/IMAP 后端，
	// 防止二次双击启动时误覆盖主实例 runtime.json 或短暂建立重复 IMAP 连接。
	wailsApp := application.New(application.Options{
		Name:        desktopAppName,
		Description: "轻量多邮箱实时对话看信与隐私接码桌面端",
		Icon:        assets.AppIconPNG,
		Services: []application.Service{
			application.NewService(dockSvc),
			application.NewService(notifySvc),
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: singleInstID,
			OnSecondInstanceLaunch: func(_ application.SecondInstanceData) {
				ctrl.ensureMainWindow("")
			},
		},
		// 必须三端显式禁止“关闭最后一个窗口自动退出”，支持托盘常驻与销毁 WebView 省内存模式
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		Windows: application.WindowsOptions{
			DisableQuitOnLastWindowClosed: true,
		},
		Linux: application.LinuxOptions{
			DisableQuitOnLastWindowClosed: true,
			ProgramName:                   desktopBundleID,
		},
		OnShutdown: func() {
			ctrl.markQuitting()
			// 若由 requestGracefulQuit 发起退出，后端已于非 UI 线程提前停机，此处命中 0ms 快路径；
			// 若由系统关机/Cmd+Q 外部触发，则在 2.5s 内有界收敛，严守 Windows 5s 窗口未响应红线。
			ctrl.stopBackendBounded(2500 * time.Millisecond)
		},
	})

	ctrl.attachWailsServices(wailsApp, dockSvc, notifySvc)
	if !config.IsLite && ctrl.cfg.Mode != connModeRemote {
		targetDir := effectiveDataDir(cliDataDir, paths, ctrl.cfg)
		updater.CleanupWindowsUpdateHelpers(targetDir)
		if relaunching, stageErr := updater.ApplyStagedOnStartup(targetDir); stageErr != nil {
			log.Printf("[desktop] 启动时应用暂存更新失败（将继续运行当前版本）: %v", stageErr)
		} else if relaunching {
			log.Printf("[desktop] 检测到已验签新版本暂存包，正在平滑替换并重新启动...")
			finishDesktopProcessExit(0)
			return
		}
	}
	if err := ctrl.startBackend(); err != nil {
		log.Fatalf("启动 MailLite 桌面后端失败: %v", err)
	}
	ctrl.installAppMenu()
	ctrl.initSystemTray()

	// 等 Cocoa / Win32 / GTK 主消息循环就绪后再初始化原生通知权限、Dock 角标与首窗展示，
	// 避免主线程 dispatch_sync 死锁，并确保以 Hidden:true 创建的主窗能由显式 showWindow 稳定展示。
	wailsApp.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(_ *application.ApplicationEvent) {
		ctrl.markAppStarted()
		if !startHidden {
			ctrl.ensureMainWindow("")
		}
	})

	// 系统休眠/唤醒联动 IMAP Pause/Resume，彻底根治合盖开盖后的 TCP 半开死连接
	wailsApp.Event.OnApplicationEvent(events.Common.SystemWillSleep, func(_ *application.ApplicationEvent) {
		ctrl.Pause()
	})
	wailsApp.Event.OnApplicationEvent(events.Common.SystemDidWake, func(_ *application.ApplicationEvent) {
		ctrl.Resume()
	})
	// 系统深浅色切换时同步窗口原生底层背景色，消除跟随系统模式下的黑白闪烁
	wailsApp.Event.OnApplicationEvent(events.Common.ThemeChanged, func(_ *application.ApplicationEvent) {
		ctrl.mu.RLock()
		theme := ctrl.cfg.Theme
		ctrl.mu.RUnlock()
		if theme == "" || theme == "system" {
			ctrl.applyWindowTheme("system")
		}
	})
	// macOS 点击 Dock 图标时重新显示或重建主窗
	wailsApp.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(_ *application.ApplicationEvent) {
		ctrl.ensureMainWindow("")
	})

	if err := wailsApp.Run(); err != nil {
		log.Fatalf("MailLite 桌面端运行异常: %v", err)
	}
	ctrl.markQuitting()
	ctrl.stopBackendBounded(2500 * time.Millisecond)
	finishDesktopProcessExit(0)
}
