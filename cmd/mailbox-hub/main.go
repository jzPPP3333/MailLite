package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"mailbox-hub/internal/app"
	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/service"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/updater"
)

var version = "v1.3.21"

var startupExePath string

const (
	defaultGoMemLimitBytes int64 = 192 << 20 // 192 MiB
	defaultGoGCPercent           = 75
)

// applyDefaultRuntimeMemoryLimits 在未显式配置环境变量时施加保守的 Go 运行时内存软上限与 GC 目标
func applyDefaultRuntimeMemoryLimits(getenv func(string) string, setMemLimit func(int64) int64, setGCPercent func(int) int) {
	if strings.TrimSpace(getenv("GOMEMLIMIT")) == "" {
		setMemLimit(defaultGoMemLimitBytes)
	}
	if strings.TrimSpace(getenv("GOGC")) == "" {
		setGCPercent(defaultGoGCPercent)
	}
}

func main() {
	applyDefaultRuntimeMemoryLimits(os.Getenv, debug.SetMemoryLimit, debug.SetGCPercent)
	config.Version = version
	if rawExe, err := os.Executable(); err == nil {
		if resolved, rErr := filepath.EvalSymlinks(rawExe); rErr == nil && resolved != "" {
			startupExePath = resolved
		} else {
			startupExePath = rawExe
		}
	}

	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version", "--version", "-v":
			fmt.Printf("mailbox-hub %s [%s] (%s/%s)\n", version, config.Edition, runtime.GOOS, runtime.GOARCH)
			return
		case "service":
			runServiceCmd(os.Args[2:])
			return
		case "seed-demo":
			runSeedDemoCmd(os.Args[2:])
			return
		case "update", "upgrade":
			runUpdateCmd(os.Args[2:])
			return
		default:
			if !strings.HasPrefix(os.Args[1], "-") && os.Args[1] != "serve" {
				if runCustomSubcommand(os.Args[1], os.Args[2:]) {
					return
				}
			}
		}
	}

	args := os.Args[1:]
	if len(args) > 0 && args[0] == "serve" {
		args = args[1:]
	}
	runServeCmd(args)
}

func runServeCmd(args []string) {
	cfg, err := config.Default()
	if err != nil {
		log.Fatalf("加载默认配置失败: %v", err)
	}

	if strings.TrimSpace(os.Getenv("MAILBOX_DISABLE_KEYCHAIN")) == "1" {
		cfg.DisableKey = true
	}
	if strings.TrimSpace(os.Getenv("MAILLITE_PREFER_KEYFILE")) == "1" {
		cfg.PreferKeyfile = true
	}
	if strings.TrimSpace(os.Getenv("MAILLITE_DESKTOP_MANAGED")) == "1" {
		cfg.DesktopManaged = true
	}

	defaultDataDir := cfg.DataDir
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	fs.StringVar(&cfg.Host, "host", cfg.Host, "HTTP 监听主机")
	fs.IntVar(&cfg.Port, "port", cfg.Port, "HTTP 监听端口（传 0 表示自动分配空闲端口）")
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "加密数据库与附件缓存目录")
	fs.BoolVar(&cfg.OpenWeb, "open", false, "启动后自动在默认浏览器打开聚合面板")
	fs.BoolVar(&cfg.RequireAuth, "require-auth", false, "公网云端模式：强制全部请求校验访问口令")
	fs.BoolVar(&cfg.DisableKey, "disable-keychain", cfg.DisableKey, "跳过 macOS 系统钥匙串，仅使用数据目录 0600 密钥文件")
	fs.BoolVar(&cfg.AutoPortFallback, "auto-port-fallback", cfg.AutoPortFallback, "默认端口被占用时自动回退至空闲端口")
	fs.BoolVar(&cfg.SeedDemo, "seed-demo", false, "在隔离预览目录中幂等预置可交互示例邮箱与模板邮件")
	_ = fs.Parse(args)

	if cfg.SeedDemo && config.IsSameDirPath(cfg.DataDir, defaultDataDir) {
		log.Fatalf("拒绝在默认生产数据目录 (%s) 自动预置示例数据，请通过 --data-dir 指定隔离预览目录", cfg.DataDir)
	}

	if relaunching, stageErr := updater.ApplyStagedOnStartup(cfg.DataDir); stageErr != nil {
		log.Printf("启动时应用已暂存更新失败（将继续运行当前版本）: %v", stageErr)
	} else if relaunching {
		os.Exit(0)
	}

	var restartRequested atomic.Bool
	restartCh := make(chan struct{}, 1)

	eng, err := app.Start(app.Options{
		Config:           cfg,
		AutoPortFallback: cfg.AutoPortFallback,
		OnRestartRequest: func() {
			select {
			case restartCh <- struct{}{}:
			default:
			}
		},
	})
	if err != nil {
		log.Fatalf("启动 MailLite 服务失败: %v", err)
	}

	localURL := eng.BaseURL()
	log.Printf("MailLite [%s · %s] %s 已启动 -> %s （数据目录: %s）", config.Edition, config.EditionLabel, version, localURL, eng.DataDir())

	if cfg.OpenWeb {
		obs.Go(nil, "open_browser", func() {
			time.Sleep(250 * time.Millisecond)
			openBrowser(localURL)
		})
	}

	sigCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	obs.GoCritical(nil, "main_signal_handler", func() {
		select {
		case <-sigCtx.Done():
			log.Println("收到停止信号，正在安全关闭连接池与 HTTP 服务...")
		case <-restartCh:
			restartRequested.Store(true)
			time.Sleep(350 * time.Millisecond)
			log.Println("新版本校验安装完毕，正在平滑释放句柄并热重启至新版本...")
		}
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		_ = eng.Close(shutdownCtx)
	})

	serveErr := eng.WaitServe()
	_ = eng.Close(context.Background())

	if serveErr != nil {
		log.Fatalf("HTTP 服务异常退出: %v", serveErr)
	}

	if restartRequested.Load() {
		exePath := startupExePath
		if exePath == "" {
			if curExe, eErr := os.Executable(); eErr == nil {
				exePath = curExe
			}
		}
		if exePath != "" {
			if execErr := updater.ExecReplaceProcess(exePath, os.Args, os.Environ()); execErr != nil {
				log.Printf("原位热重启失败（将退出交由守护进程拉起）: %v", execErr)
			}
		}
		os.Exit(0)
	}
}

func runUpdateCmd(args []string) {
	cfg, err := config.Default()
	if err != nil {
		log.Fatalf("加载默认配置失败: %v", err)
	}
	var checkOnly bool
	var customProxy string
	fs := flag.NewFlagSet("update", flag.ExitOnError)
	fs.BoolVar(&checkOnly, "check", false, "仅检查是否有新版本，不执行下载替换")
	fs.StringVar(&customProxy, "proxy", "", "可选 HTTP/SOCKS5 代理地址（留空自动读取已保存的海外代理或环境变量）")
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "数据目录（用于读取已保存的海外代理配置）")
	_ = fs.Parse(args)

	rt := updater.DetectRuntimeEnv()
	if config.IsLite {
		fmt.Printf("当前版本: %s [lite] (%s/%s)\n", rt.CurrentVersion, rt.OS, rt.Arch)
		fmt.Printf("Lite 纯收件版保持零外联设计，请运行以下命令验签更新:\n  %s\n", rt.UpgradeCommand)
		return
	}

	proxyURL := customProxy
	if proxyURL == "" {
		if vault, vErr := crypto.NewVaultFromDir(cfg.DataDir, false); vErr == nil {
			if st, sErr := store.Open(cfg.DBPath(), vault); sErr == nil {
				if saved, gErr := st.GetSettings(); gErr == nil {
					proxyURL = mail.ResolveEffectiveProxy("auto_proxy", "", saved.GlobalProxy)
				}
				_ = st.Close()
			}
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()

	if checkOnly || !rt.CanSelfUpdate {
		res, cErr := updater.CheckLatestRelease(ctx, updater.CheckOptions{ProxyURL: proxyURL})
		if cErr != nil {
			log.Fatalf("检查更新失败: %v", cErr)
		}
		fmt.Printf("当前版本: %s [%s] (%s/%s)\n最新版本: %s\n", res.CurrentVersion, res.Edition, res.OS, res.Arch, res.LatestVersion)
		if !res.HasUpdate {
			fmt.Println("当前已是最新版本。")
			return
		}
		fmt.Printf("发现新版本 %s！发布页: %s\n", res.LatestVersion, res.ReleaseURL)
		if summary := formatCLIReleaseNotes(res.ReleaseNotes); summary != "" {
			fmt.Printf("\n%s\n\n", summary)
		}
		if !checkOnly && !rt.CanSelfUpdate {
			fmt.Printf("当前安装方式为 %s，请执行以下命令完成升级:\n  %s\n", rt.InstallMethod, rt.UpgradeCommand)
		}
		return
	}

	fmt.Printf("正在检查官方更新（当前 %s [%s] %s/%s）...\n", rt.CurrentVersion, rt.Edition, rt.OS, rt.Arch)
	res, uErr := updater.ApplySelfUpdate(ctx, updater.ApplyOptions{
		CheckOptions: updater.CheckOptions{ProxyURL: proxyURL},
	})
	if uErr != nil {
		log.Fatalf("更新失败: %v", uErr)
	}
	if !res.HasUpdate {
		fmt.Printf("当前 %s 已是最新版本。\n", res.CurrentVersion)
		return
	}
	if summary := formatCLIReleaseNotes(res.ReleaseNotes); summary != "" {
		fmt.Printf("\n%s\n\n", summary)
	}
	fmt.Printf("已完成 SHA-256 验签并升级至 %s！如后台常驻服务正在运行，请重启服务使其生效。\n", res.LatestVersion)
}

func formatCLIReleaseNotes(raw string) string {
	s := strings.TrimSpace(strings.ReplaceAll(raw, "\r\n", "\n"))
	if s == "" {
		return ""
	}
	if idx := strings.Index(s, "<details>"); idx >= 0 {
		s = strings.TrimSpace(s[:idx])
	}
	// 终端输出默认优先截取简体中文段；若系统环境明确为英文 locale 则截取英文段（兼容纯文字标题与历史旧版标签）
	zhIdx := findHeadingIndex(s, "### 更新说明", "### 🇨🇳")
	enIdx := findHeadingIndex(s, "### What's New", "### 🌐")
	if zhIdx >= 0 && enIdx >= 0 {
		preferEn := false
		for _, envKey := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
			if v := strings.ToLower(strings.TrimSpace(os.Getenv(envKey))); v != "" {
				if strings.HasPrefix(v, "en") {
					preferEn = true
				}
				break
			}
		}
		if preferEn {
			if enIdx > zhIdx {
				return strings.TrimSpace(s[enIdx:])
			}
			return strings.TrimSpace(s[enIdx:zhIdx])
		}
		if zhIdx < enIdx {
			return strings.TrimSpace(s[zhIdx:enIdx])
		}
		return strings.TrimSpace(s[zhIdx:])
	}
	return s
}

func findHeadingIndex(s string, prefixes ...string) int {
	for _, p := range prefixes {
		if idx := strings.Index(s, p); idx >= 0 {
			return idx
		}
	}
	return -1
}

func runServiceCmd(args []string) {
	cfg, err := config.Default()
	if err != nil {
		log.Fatalf("加载默认配置失败: %v", err)
	}

	sub := "status"
	if len(args) > 0 {
		sub = args[0]
		args = args[1:]
	}

	fs := flag.NewFlagSet("service", flag.ExitOnError)
	fs.IntVar(&cfg.Port, "port", cfg.Port, "后台常驻端口")
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "后台常驻数据目录")
	_ = fs.Parse(args)

	switch sub {
	case "install":
		if err := service.Install(cfg.Port, cfg.DataDir); err != nil {
			log.Fatalf("安装开机自启失败: %v", err)
		}
		st := service.GetStatus()
		fmt.Printf("已启用 macOS 开机后台自启: %s\n面板地址: http://127.0.0.1:%d\n", st.PlistPath, cfg.Port)
	case "uninstall":
		if err := service.Uninstall(); err != nil {
			log.Fatalf("移除开机自启失败: %v", err)
		}
		fmt.Println("已关闭 macOS 开机后台自启（原 plist 已移入废纸篓）")
	case "status":
		st := service.GetStatus()
		fmt.Printf("Supported: %v\nInstalled: %v\nPlist: %s\n", st.Supported, st.Installed, st.PlistPath)
	default:
		log.Fatalf("未知 service 子命令 %q（可选: install | uninstall | status）", sub)
	}
}

func runSeedDemoCmd(args []string) {
	cfg, err := config.Default()
	if err != nil {
		log.Fatalf("加载默认配置失败: %v", err)
	}
	defaultDataDir := cfg.DataDir
	var force bool
	var stressSenders int
	var stressRichMsgs int
	fs := flag.NewFlagSet("seed-demo", flag.ExitOnError)
	fs.StringVar(&cfg.DataDir, "data-dir", "", "隔离预览或测试数据目录（必填，禁止指向生产默认目录）")
	fs.BoolVar(&cfg.DisableKey, "disable-keychain", true, "跳过 macOS 系统钥匙串，仅使用数据目录 0600 密钥文件")
	fs.BoolVar(&force, "force", false, "即使目录内已存在其他账号也补充预置示例邮箱与模板邮件")
	fs.IntVar(&stressSenders, "stress-senders", 0, "额外幂等生成生产级压测发件人数量（如 220，用于验证 200+ 发件人大列表流畅度）")
	fs.IntVar(&stressRichMsgs, "stress-rich-msgs", 0, "额外幂等生成重型多栏 HTML 富文本压测对话封数（如 36，用于验证长对话流下侧栏开合帧率）")
	_ = fs.Parse(args)

	if strings.TrimSpace(cfg.DataDir) == "" {
		log.Fatalf("请通过 --data-dir 指定隔离预览或测试数据目录（例如 --data-dir /tmp/maillite-ui-dev）")
	}
	if config.IsSameDirPath(cfg.DataDir, defaultDataDir) {
		log.Fatalf("拒绝向默认生产数据目录 (%s) 预置示例数据，请指定隔离目录", cfg.DataDir)
	}
	if stressSenders < 0 || stressSenders > store.MaxDemoStressSenders {
		log.Fatalf("--stress-senders 超出允许范围 (0..%d): %d", store.MaxDemoStressSenders, stressSenders)
	}
	if stressRichMsgs < 0 || stressRichMsgs > store.MaxDemoStressRichMsgs {
		log.Fatalf("--stress-rich-msgs 超出允许范围 (0..%d): %d", store.MaxDemoStressRichMsgs, stressRichMsgs)
	}
	if err := cfg.EnsureDirs(); err != nil {
		log.Fatalf("初始化数据目录失败: %v", err)
	}
	vault, err := crypto.NewVaultFromDirWithOptions(cfg.DataDir, crypto.VaultOptions{
		SkipKeychain:  cfg.DisableKey,
		PreferKeyfile: true,
	})
	if err != nil {
		log.Fatalf("初始化密钥保险箱失败: %v", err)
	}
	st, err := store.Open(cfg.DBPath(), vault)
	if err != nil {
		log.Fatalf("打开数据库失败: %v", err)
	}
	defer st.Close()

	res, err := st.SeedDemoData(store.DemoSeedOptions{
		AttachmentsDir:       cfg.AttachmentsDir(),
		Force:                force,
		StressSenders:        stressSenders,
		StressRichThreadMsgs: stressRichMsgs,
	})
	if err != nil {
		log.Fatalf("预置示例模板失败: %v", err)
	}
	if res.Skipped {
		fmt.Printf("已跳过预置 (%s): %s\n", cfg.DataDir, res.SkipReason)
		return
	}
	fmt.Printf("已完成隔离预览示例模板预置 (%s): 账号 +%d, 邮件 +%d, 文件夹 +%d\n",
		cfg.DataDir, res.AccountsCreated, res.MessagesCreated, res.FoldersCreated)
}

func openBrowser(url string) {
	switch runtime.GOOS {
	case "darwin":
		_ = exec.Command("/usr/bin/open", url).Start()
	case "windows":
		_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	default:
		_ = exec.Command("xdg-open", url).Start()
	}
}
