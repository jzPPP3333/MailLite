package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"syscall"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/server"
	"mailbox-hub/internal/service"
	"mailbox-hub/internal/store"
)

var version = "v1.0.0"

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version", "--version", "-v":
			fmt.Printf("mailbox-hub %s [%s] (%s/%s)\n", version, config.Edition, runtime.GOOS, runtime.GOARCH)
			return
		case "service":
			runServiceCmd(os.Args[2:])
			return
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

	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	fs.StringVar(&cfg.Host, "host", cfg.Host, "HTTP 监听主机")
	fs.IntVar(&cfg.Port, "port", cfg.Port, "HTTP 监听端口")
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "加密数据库与附件缓存目录")
	fs.BoolVar(&cfg.OpenWeb, "open", false, "启动后自动在默认浏览器打开聚合面板")
	fs.BoolVar(&cfg.RequireAuth, "require-auth", false, "公网云端模式：强制全部请求校验访问口令")
	_ = fs.Parse(args)

	if err := cfg.EnsureDirs(); err != nil {
		log.Fatalf("初始化数据目录失败: %v", err)
	}

	vault, err := crypto.NewVaultFromDir(cfg.DataDir, cfg.DisableKey)
	if err != nil {
		log.Fatalf("初始化密钥保险箱失败: %v", err)
	}

	st, err := store.Open(cfg.DBPath(), vault)
	if err != nil {
		log.Fatalf("初始化 SQLite 存储失败: %v", err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	if err := mgr.Start(); err != nil {
		log.Printf("启动邮箱监听协程警告: %v", err)
	}
	defer mgr.Stop()

	srv := server.New(cfg, st, mgr, hub)
	if !config.IsLite {
		tgPoller := notify.NewTGBotPoller(st, func(globalProxy string) string {
			return mail.ResolveEffectiveProxy("auto_proxy", "", globalProxy)
		})
		tgPoller.Reload()
		defer tgPoller.Stop()
		srv.SetTGBotPoller(tgPoller)
	}
	ln, err := net.Listen("tcp", cfg.ListenAddr())
	if err != nil {
		log.Fatalf("无法监听 %s（端口可能已被后台常驻服务或另一实例占用，请改用 --port 指定其它端口）: %v", cfg.ListenAddr(), err)
	}

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr(),
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	localURL := fmt.Sprintf("http://127.0.0.1:%d", cfg.Port)
	log.Printf("MailLite [%s] 已启动 -> %s （数据目录: %s）", config.Edition, localURL, cfg.DataDir)

	if cfg.OpenWeb {
		go func() {
			time.Sleep(250 * time.Millisecond)
			openBrowser(localURL)
		}()
	}

	sigCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		<-sigCtx.Done()
		log.Println("收到停止信号，正在安全关闭连接池与 HTTP 服务...")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(shutdownCtx)
	}()

	if err := httpServer.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("HTTP 服务异常退出: %v", err)
	}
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
