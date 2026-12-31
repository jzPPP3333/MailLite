package app

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/server"
	"mailbox-hub/internal/store"
)

// Options 配置可复用的 MailLite 内核引擎启动参数（同时面向 CLI / Wails v3 桌面端 / 未来 gomobile 移动端）
type Options struct {
	Config           *config.Config
	VaultOptions     crypto.VaultOptions
	AutoPortFallback bool
	HostBridge       server.HostBridge
	OnDesktopNotify  func(notify.DesktopNotifyPayload)
	OnRestartRequest func()
	// SkipRuntimeFile 为 true 时不写 dataDir/runtime.json（适用于单元测试）
	SkipRuntimeFile bool
}

// Engine 封装完整的本地邮箱同步、加密存储、SSE 广播与 HTTP 服务端实例。
// 严禁在库层调用 log.Fatalf / os.Exit，所有异常均以 error 返回由宿主决定处理策略。
type Engine struct {
	cfg          *config.Config
	vault        *crypto.Vault
	store        *store.Store
	hub          *notify.Hub
	manager      *mail.Manager
	server       *server.Server
	tgPoller     *notify.TGBotPoller
	ln           net.Listener
	httpServer   *http.Server
	portFallback bool
	runtimeFile  string
	closeLog     func()

	serveDone chan error
	closing   atomic.Bool
	closeOnce sync.Once
	closeErr  error
}

// Start 组装并启动整套 MailLite 内核，成功返回运行中的 Engine；任何步骤失败均安全释放已分配资源并返回 error。
func Start(opts Options) (*Engine, error) {
	cfg := opts.Config
	if cfg == nil {
		var err error
		cfg, err = config.Default()
		if err != nil {
			return nil, fmt.Errorf("加载默认配置失败: %w", err)
		}
	}
	if cfg.Host == "" {
		cfg.Host = "127.0.0.1"
	}
	if err := cfg.EnsureDirs(); err != nil {
		return nil, fmt.Errorf("初始化数据目录失败: %w", err)
	}
	closeLog := obs.Init(obs.Options{DataDir: cfg.DataDir})

	vaultOpts := opts.VaultOptions
	if cfg.DisableKey {
		vaultOpts.SkipKeychain = true
	}
	if cfg.PreferKeyfile {
		vaultOpts.PreferKeyfile = true
	}

	vault, err := crypto.NewVaultFromDirWithOptions(cfg.DataDir, vaultOpts)
	if err != nil {
		return nil, fmt.Errorf("初始化密钥保险箱失败: %w", err)
	}

	st, err := store.Open(cfg.DBPath(), vault)
	if err != nil {
		return nil, fmt.Errorf("初始化 SQLite 存储失败: %w", err)
	}
	if cfg.SeedDemo {
		if config.IsDefaultProductionDataDir(cfg.DataDir) {
			_ = st.Close()
			return nil, fmt.Errorf("拒绝向默认生产数据目录 (%s) 自动预置示例数据", cfg.DataDir)
		}
		seedRes, sErr := st.SeedDemoData(store.DemoSeedOptions{
			AttachmentsDir: cfg.AttachmentsDir(),
		})
		if sErr != nil {
			_ = st.Close()
			return nil, fmt.Errorf("预置示例预览数据失败: %w", sErr)
		}
		if seedRes.Skipped {
			log.Printf("示例模板预置已跳过: %s", seedRes.SkipReason)
		} else if seedRes.AccountsCreated > 0 || seedRes.MessagesCreated > 0 || seedRes.FoldersCreated > 0 {
			log.Printf("已预置隔离预览示例模板（账号 +%d / 邮件 +%d / 文件夹 +%d）",
				seedRes.AccountsCreated, seedRes.MessagesCreated, seedRes.FoldersCreated)
		}
	}
	st.StartBackgroundBackfill()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	mgr.SetStrictReadonly(cfg.StrictReadonly)

	notifyCb := opts.OnDesktopNotify
	if notifyCb == nil && opts.HostBridge != nil {
		notifyCb = opts.HostBridge.DispatchDesktopNotify
	}
	if cfg.DesktopManaged || notifyCb != nil {
		mgr.SetDesktopNotifier(cfg.DesktopManaged, notifyCb)
	}

	srv := server.New(cfg, st, mgr, hub)
	if opts.HostBridge != nil {
		srv.SetHostBridge(opts.HostBridge)
	}
	if opts.OnRestartRequest != nil {
		srv.SetRestartTrigger(opts.OnRestartRequest)
	}

	var tgPoller *notify.TGBotPoller
	if !config.IsLite {
		tgPoller = notify.NewTGBotPoller(st, func(globalProxy string) string {
			return mail.ResolveEffectiveProxy("auto_proxy", "", globalProxy)
		})
		srv.SetTGBotPoller(tgPoller)
	}

	autoFallback := opts.AutoPortFallback || cfg.AutoPortFallback
	ln, portFallback, err := listenWithOptionalFallback(cfg.Host, cfg.Port, autoFallback)
	if err != nil {
		_ = st.Close()
		return nil, fmt.Errorf("无法监听 %s（端口可能已被后台常驻服务或另一实例占用）: %w", cfg.ListenAddr(), err)
	}

	if tcpAddr, ok := ln.Addr().(*net.TCPAddr); ok && tcpAddr.Port > 0 {
		cfg.Port = tcpAddr.Port
		notify.ConfigureLocalServer(cfg.Port, nil)
	}

	if err := mgr.Start(); err != nil {
		log.Printf("启动邮箱监听协程警告: %v", err)
	}
	if tgPoller != nil {
		tgPoller.Reload()
	}

	httpServer := &http.Server{
		Addr:              ln.Addr().String(),
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	eng := &Engine{
		cfg:          cfg,
		vault:        vault,
		store:        st,
		hub:          hub,
		manager:      mgr,
		server:       srv,
		tgPoller:     tgPoller,
		ln:           ln,
		httpServer:   httpServer,
		portFallback: portFallback,
		closeLog:     closeLog,
		serveDone:    make(chan error, 1),
	}

	if !opts.SkipRuntimeFile {
		if path, wErr := writeRuntimeFile(cfg); wErr == nil {
			eng.runtimeFile = path
		}
		srv.StartAutoUpdater()
	}

	obs.GoCritical(nil, "http_server_serve", func() {
		err := httpServer.Serve(ln)
		if err != nil && !errors.Is(err, http.ErrServerClosed) && !(eng.closing.Load() && errors.Is(err, net.ErrClosed)) {
			eng.serveDone <- err
		} else {
			eng.serveDone <- nil
		}
		close(eng.serveDone)
	})

	return eng, nil
}

func listenWithOptionalFallback(host string, port int, fallback bool) (net.Listener, bool, error) {
	addr := fmt.Sprintf("%s:%d", host, port)
	ln, err := net.Listen("tcp", addr)
	if err == nil {
		return ln, false, nil
	}
	if !fallback || port == 0 {
		return nil, false, err
	}
	fallbackAddr := fmt.Sprintf("%s:0", host)
	ln2, err2 := net.Listen("tcp", fallbackAddr)
	if err2 != nil {
		return nil, false, err
	}
	return ln2, true, nil
}

// Addr 返回实际监听的 TCP 地址（host:port）
func (e *Engine) Addr() string {
	if e == nil || e.ln == nil {
		return ""
	}
	return e.ln.Addr().String()
}

// Port 返回实际绑定的监听端口（包含 :0 随机分配或冲突回退后的真实端口）
func (e *Engine) Port() int {
	if e == nil || e.cfg == nil {
		return 0
	}
	return e.cfg.Port
}

// BaseURL 返回面向本机 WebView 与本地回环调用的完整基准 URL
func (e *Engine) BaseURL() string {
	return fmt.Sprintf("http://127.0.0.1:%d", e.Port())
}

// DataDir 返回当前运行的数据目录路径
func (e *Engine) DataDir() string {
	if e == nil || e.cfg == nil {
		return ""
	}
	return e.cfg.DataDir
}

// PortFallback 返回本次启动是否因默认端口被占用而自动回退到了空闲端口
func (e *Engine) PortFallback() bool {
	if e == nil {
		return false
	}
	return e.portFallback
}

// Config 返回引擎绑定的运行期配置快照
func (e *Engine) Config() *config.Config {
	if e == nil {
		return nil
	}
	return e.cfg
}

// Server 返回内部 HTTP 路由封装实例
func (e *Engine) Server() *server.Server {
	if e == nil {
		return nil
	}
	return e.server
}

// Manager 返回多邮箱 IMAP 协程池管理器
func (e *Engine) Manager() *mail.Manager {
	if e == nil {
		return nil
	}
	return e.manager
}

// Hub 返回实时 SSE 广播中心
func (e *Engine) Hub() *notify.Hub {
	if e == nil {
		return nil
	}
	return e.hub
}

// Store 返回本地加密 SQLite 存储实例
func (e *Engine) Store() *store.Store {
	if e == nil {
		return nil
	}
	return e.store
}

// Pause 在系统休眠或移动端切后台时优雅暂停全部 IMAP 长连接，释放半开 Socket 与电量
func (e *Engine) Pause() {
	if e != nil && e.manager != nil {
		e.manager.Pause()
	}
}

// Resume 在系统唤醒或移动端回到前台时立即重建新鲜连接并触发增量收信
func (e *Engine) Resume() {
	if e != nil && e.manager != nil {
		e.manager.Resume()
	}
}

// SetPowerMode 切换前台/后台运行模式并通知 SSE 巡检协程即时调整水位补偿频率
func (e *Engine) SetPowerMode(mode string) error {
	if e == nil || e.manager == nil {
		return errors.New("邮箱管理器尚未初始化，无法切换运行模式")
	}
	if err := e.manager.SetPowerMode(mode); err != nil {
		return err
	}
	if e.server != nil {
		e.server.NotifyPowerModeChanged()
	}
	return nil
}

// PowerMode 返回当前系统运行模式（未初始化时默认前台）
func (e *Engine) PowerMode() string {
	if e == nil || e.manager == nil {
		return mail.PowerModeForeground
	}
	return e.manager.PowerMode()
}

// WaitServe 阻塞直到 HTTP 服务停止或发生非正常退出错误
func (e *Engine) WaitServe() error {
	if e == nil || e.serveDone == nil {
		return nil
	}
	return <-e.serveDone
}

// Close 幂等优雅关闭 HTTP 服务、SSE 长连接、IMAP 协程池、SQLite 连接池并清理 runtime.json
func (e *Engine) Close(ctx context.Context) error {
	if e == nil {
		return nil
	}
	e.closeOnce.Do(func() {
		e.closing.Store(true)
		inFlightHTTP := server.IsHostHTTPInFlight(ctx)
		if inFlightHTTP {
			// 由当前 httpServer 活跃 Handler 内部触发切换/迁移：先立即关闭监听套接字释放端口，
			// 再于独立后台协程等待当前 Handler 写完 200 JSON 响应后优雅收敛，杜绝自锁。
			if e.ln != nil {
				_ = e.ln.Close()
			}
		}
		if e.hub != nil {
			e.hub.CloseAll()
		}
		if e.httpServer != nil {
			if inFlightHTTP {
				srv := e.httpServer
				obs.Go(nil, "http_server_shutdown", func() {
					shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
					defer cancel()
					_ = srv.Shutdown(shutCtx)
				})
			} else {
				shutdownCtx := ctx
				var cancel context.CancelFunc
				if shutdownCtx == nil {
					shutdownCtx, cancel = context.WithTimeout(context.Background(), 6*time.Second)
				} else if _, hasDeadline := shutdownCtx.Deadline(); !hasDeadline {
					shutdownCtx, cancel = context.WithTimeout(shutdownCtx, 6*time.Second)
				}
				if cancel != nil {
					defer cancel()
				}
				if err := e.httpServer.Shutdown(shutdownCtx); err != nil && !errors.Is(err, http.ErrServerClosed) {
					_ = e.httpServer.Close()
					e.closeErr = err
				}
			}
		}
		if e.server != nil {
			e.server.StopAutoUpdater()
			e.server.StopSSEWatermarkWatcher()
		}
		if e.tgPoller != nil {
			e.tgPoller.Stop()
		}
		if e.manager != nil {
			e.manager.Stop()
		}
		if e.store != nil {
			if err := e.store.Close(); err != nil && e.closeErr == nil {
				e.closeErr = err
			}
		}
		if e.runtimeFile != "" {
			removeRuntimeFileIfOwned(e.runtimeFile)
		}
		if e.closeLog != nil {
			e.closeLog()
		}
	})
	return e.closeErr
}
