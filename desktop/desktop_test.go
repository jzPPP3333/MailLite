package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"mailbox-hub/internal/app"
	"mailbox-hub/internal/config"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/server"
	"mailbox-hub/internal/service"
)

type mockDesktopHostBridge struct {
	mu                     sync.Mutex
	mode                   string
	opened                 []string
	savedName              string
	savedBytes             int
	allowedFile            string
	testNotifyCalls        int
	lastTestNotifySound    bool
	testNotifyErr          error
	openNotifSettingsCalls int
	openNotifSettingsErr   error
}

func (m *mockDesktopHostBridge) GetHostState(_ context.Context) (server.HostState, error) {
	m.mu.Lock()
	mode := m.mode
	m.mu.Unlock()
	if mode == "" {
		mode = "attach"
	}
	return server.HostState{IsHost: true, Platform: "macos", Mode: mode}, nil
}
func (m *mockDesktopHostBridge) OpenExternal(rawURL string) error {
	m.mu.Lock()
	m.opened = append(m.opened, rawURL)
	m.mu.Unlock()
	return nil
}
func (m *mockDesktopHostBridge) CopyText(_ string) error { return nil }
func (m *mockDesktopHostBridge) SaveAttachment(_ context.Context, name string, data []byte) (string, bool, error) {
	m.mu.Lock()
	m.savedName = name
	m.savedBytes = len(data)
	saved := "/tmp/" + filepath.Base(name)
	m.allowedFile = saved
	m.mu.Unlock()
	return saved, false, nil
}
func (m *mockDesktopHostBridge) RevealPath(p string) error {
	m.mu.Lock()
	allowed := m.allowedFile
	m.mu.Unlock()
	if p == "" || p != allowed {
		return fmt.Errorf("%w: not allowed", server.ErrHostPermissionDenied)
	}
	return nil
}
func (m *mockDesktopHostBridge) UpdateHostPrefs(_ context.Context, _ server.HostPrefsUpdate) (server.HostState, error) {
	return server.HostState{IsHost: true}, nil
}
func (m *mockDesktopHostBridge) PickAndMigrateDataDir(_ context.Context) (server.HostState, bool, error) {
	return server.HostState{IsHost: true}, true, nil
}
func (m *mockDesktopHostBridge) OpenDataDir() error { return nil }
func (m *mockDesktopHostBridge) SwitchConnectionMode(_ context.Context, _ server.ConnectionSwitchReq) (server.HostState, error) {
	return server.HostState{IsHost: true}, nil
}
func (m *mockDesktopHostBridge) DispatchDesktopNotify(_ notify.DesktopNotifyPayload) {}
func (m *mockDesktopHostBridge) SendTestNotification(_ context.Context, sound bool) error {
	m.mu.Lock()
	m.testNotifyCalls++
	m.lastTestNotifySound = sound
	err := m.testNotifyErr
	m.mu.Unlock()
	return err
}
func (m *mockDesktopHostBridge) OpenNotificationSettings() error {
	m.mu.Lock()
	m.openNotifSettingsCalls++
	err := m.openNotifSettingsErr
	m.mu.Unlock()
	return err
}
func (m *mockDesktopHostBridge) TakeoverCLIService(_ context.Context) (server.HostState, error) {
	return server.HostState{IsHost: true, Mode: "local"}, nil
}

func TestPortableModeDetection(t *testing.T) {
	tmp := t.TempDir()
	fakeExe := filepath.Join(tmp, "MailLite.exe")
	if err := os.WriteFile(fakeExe, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "maillite.portable"), []byte(""), 0o600); err != nil {
		t.Fatal(err)
	}

	paths, err := detectDesktopPaths(fakeExe)
	if err != nil {
		t.Fatalf("detectDesktopPaths 失败: %v", err)
	}
	if !paths.Portable {
		t.Fatal("存在 maillite.portable 标记时应进入便携模式")
	}
	wantData := filepath.Join(tmp, "data")
	if !sameCanonicalDir(paths.PortableDataDir, wantData) {
		t.Fatalf("便携数据目录异常: got=%s want=%s", paths.PortableDataDir, wantData)
	}
}

func TestCopyDataDirSafelySkipsShmAndClearsStaleTargetWal(t *testing.T) {
	src := t.TempDir()
	dst := t.TempDir()

	_ = os.WriteFile(filepath.Join(src, ".master.key"), []byte("0123456789abcdef\n"), 0o600)
	_ = os.WriteFile(filepath.Join(src, "mailbox.db"), []byte("clean-checkpointed-db"), 0o600)
	_ = os.WriteFile(filepath.Join(src, "mailbox.db-shm"), []byte("volatile-shared-mem"), 0o600)
	_ = os.MkdirAll(filepath.Join(src, "attachments"), 0o700)
	_ = os.WriteFile(filepath.Join(src, "attachments", "a.txt"), []byte("hello"), 0o600)

	// 模拟目标目录曾残留旧实例的陈旧 WAL/SHM（而源目录已完成 checkpoint 无 -wal）
	_ = os.WriteFile(filepath.Join(dst, "mailbox.db-wal"), []byte("stale-corrupting-wal"), 0o600)
	_ = os.WriteFile(filepath.Join(dst, "mailbox.db-shm"), []byte("stale-shm"), 0o600)

	// 拒绝迁移至子目录
	if err := copyDataDirSafely(src, filepath.Join(src, "nested")); err == nil {
		t.Fatal("预期拒绝将子目录设为迁移目标")
	}

	if err := copyDataDirSafely(src, dst); err != nil {
		t.Fatalf("安全复制失败: %v", err)
	}

	// 验证附件迁移成功
	raw, err := os.ReadFile(filepath.Join(dst, "attachments", "a.txt"))
	if err != nil || string(raw) != "hello" {
		t.Fatalf("附件未完整迁移: %q err=%v", string(raw), err)
	}

	// 验证绝不拷贝 mailbox.db-shm，且目标目录残留的旧 mailbox.db-wal 已被移除不会混用致损
	if _, err := os.Stat(filepath.Join(dst, "mailbox.db-shm")); !os.IsNotExist(err) {
		t.Fatalf("严禁复制或保留目标目录 mailbox.db-shm，err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(dst, "mailbox.db-wal")); !os.IsNotExist(err) {
		t.Fatalf("源目录无 WAL 时目标目录残留的旧 mailbox.db-wal 必须被清理隔离，err=%v", err)
	}
}

func TestAttachProbeAvoidsDuplicateEngineAndBlocksHotMigrate(t *testing.T) {
	dir := t.TempDir()
	eng, err := app.Start(app.Options{
		Config: &config.Config{
			Host:       "127.0.0.1",
			Port:       0,
			DataDir:    dir,
			DisableKey: true,
		},
		SkipRuntimeFile: true,
	})
	if err != nil {
		t.Fatalf("启动基线引擎失败: %v", err)
	}
	defer eng.Close(context.Background())

	paths := DesktopPaths{
		ConfigFile:     filepath.Join(dir, "desktop.json"),
		DefaultDataDir: dir,
	}
	ctrl := newDesktopController(paths, dir)
	ctrl.cfg.LocalPort = eng.Port()

	if err := ctrl.startBackend(); err != nil {
		t.Fatalf("桌面启动失败: %v", err)
	}
	defer ctrl.stopBackend(context.Background())

	if ctrl.activeMode != "attach" {
		t.Fatalf("检测到同目录已运行 MailLite 实例应自动进入 attach 模式，实际=%s", ctrl.activeMode)
	}
	if ctrl.engine != nil {
		t.Fatal("attach 模式下绝不应再创建第二个进程内 Engine")
	}

	// attach 模式下严禁直接热拷贝活跃 SQLite WAL，必须立即返回清晰可读错误提示（兼容 zh/en 双语系统环境）
	_, _, migErr := ctrl.PickAndMigrateDataDir(context.Background())
	if migErr == nil || (!strings.Contains(migErr.Error(), "后台常驻服务") && !strings.Contains(migErr.Error(), "running background service")) {
		t.Fatalf("attach 模式下 PickAndMigrateDataDir 必须拒绝热迁移并提示暂停后台服务，got=%v", migErr)
	}
}

func TestLocalHostProxyRewritesHTMLAndFallbackPage(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/html") {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<html><head><base target="_blank"></head><body><a href="https://example.org/confirm">Confirm</a></body></html>`))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}))
	defer upstream.Close()

	bridge := &mockDesktopHostBridge{mode: "remote"}
	px, err := startLocalHostProxy(upstream.URL, bridge, true)
	if err != nil {
		t.Fatalf("启动本地反代失败: %v", err)
	}
	defer px.Close(context.Background())

	resp, err := http.Get(px.BaseURL() + "/api/messages/1/html?desktop_host=1")
	if err != nil {
		t.Fatalf("请求反代 HTML 失败: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if !strings.Contains(string(body), "/api/host/redirect?u=") {
		t.Fatalf("反代未为桌面沙箱 HTML 重写外链: %s", string(body))
	}

	// 关闭上游验证断网兜底页（含一键切回本地按钮，绝不白屏）
	upstream.Close()
	respDown, err := http.Get(px.BaseURL() + "/")
	if err != nil {
		t.Fatalf("请求断网兜底页失败: %v", err)
	}
	downBody, _ := io.ReadAll(respDown.Body)
	_ = respDown.Body.Close()
	if respDown.StatusCode != http.StatusBadGateway || !strings.Contains(string(downBody), "切回本机内置内核") {
		t.Fatalf("远程不可达时应返回带切回本地按钮的兜底页，code=%d body=%s", respDown.StatusCode, string(downBody))
	}
}

func TestLocalHostProxyDNSRebindingCSRFAndRemoteIsolation(t *testing.T) {
	var upstreamPostHits atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			upstreamPostHits.Add(1)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()

	bridge := &mockDesktopHostBridge{mode: "remote"}
	px, err := startLocalHostProxy(upstream.URL, bridge, true)
	if err != nil {
		t.Fatalf("启动反代失败: %v", err)
	}
	defer px.Close(context.Background())

	pxURL, _ := url.Parse(px.BaseURL())
	client := &http.Client{Timeout: 5 * time.Second}

	// 1. DNS Rebinding 攻击：伪造 Host 头访问反代顶层必须 403
	rebindReq, _ := http.NewRequest(http.MethodGet, px.BaseURL()+"/api/host/state", nil)
	rebindReq.Host = "rebind.evil.example:" + pxURL.Port()
	rebindResp, err := client.Do(rebindReq)
	if err != nil {
		t.Fatalf("请求失败: %v", err)
	}
	_ = rebindResp.Body.Close()
	if rebindResp.StatusCode != http.StatusForbidden {
		t.Fatalf("DNS Rebinding Host 头必须被 403 拦截，实际=%d", rebindResp.StatusCode)
	}

	// 2. 外部跨站 POST 打向业务路径与 /api/host/* 均必须 403，不得转发到上游或洗白 Origin
	crossBizReq, _ := http.NewRequest(http.MethodPost, px.BaseURL()+"/api/accounts/sync-all", strings.NewReader("{}"))
	crossBizReq.Header.Set("Content-Type", "application/json")
	crossBizReq.Header.Set("Origin", "https://evil.example")
	crossBizReq.Header.Set("Sec-Fetch-Site", "cross-site")
	crossBizResp, err := client.Do(crossBizReq)
	if err != nil {
		t.Fatalf("跨站请求失败: %v", err)
	}
	_ = crossBizResp.Body.Close()
	if crossBizResp.StatusCode != http.StatusForbidden || upstreamPostHits.Load() != 0 {
		t.Fatalf("跨站 POST 必须在反代顶层被拦截，status=%d hits=%d", crossBizResp.StatusCode, upstreamPostHits.Load())
	}

	// no-cors 简单请求盲打 /api/host/clipboard 必须 403
	noCorsReq, _ := http.NewRequest(http.MethodPost, px.BaseURL()+"/api/host/clipboard", strings.NewReader(`{"text":"pwn"}`))
	noCorsReq.Header.Set("Content-Type", "text/plain")
	noCorsReq.Header.Set("Origin", px.BaseURL())
	noCorsReq.Header.Set("Sec-Fetch-Site", "same-origin")
	noCorsResp, err := client.Do(noCorsReq)
	if err != nil {
		t.Fatalf("no-cors 请求失败: %v", err)
	}
	_ = noCorsResp.Body.Close()
	if noCorsResp.StatusCode != http.StatusForbidden {
		t.Fatalf("非 application/json 请求必须返回 403，实际=%d", noCorsResp.StatusCode)
	}

	// 3. remote 模式下即使同源 JSON 请求调用 data-dir/* 也必须返回 403
	for _, ep := range []string{"/api/host/data-dir/pick", "/api/host/data-dir/migrate", "/api/host/data-dir/open"} {
		req, _ := http.NewRequest(http.MethodPost, px.BaseURL()+ep, strings.NewReader("{}"))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", px.BaseURL())
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		resp, dErr := client.Do(req)
		if dErr != nil {
			t.Fatalf("请求 %s 失败: %v", ep, dErr)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("remote 模式下 %s 预期 403，实际=%d", ep, resp.StatusCode)
		}
	}
}

func TestRevealPathAllowlistBlocksAppBundlesProtocolsAndReaps(t *testing.T) {
	tmp := t.TempDir()
	dataDir := filepath.Join(tmp, "local-data")
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		t.Fatal(err)
	}
	unallowedFile := filepath.Join(tmp, "secret.txt")
	_ = os.WriteFile(unallowedFile, []byte("secret"), 0o600)
	savedFile := filepath.Join(tmp, "report,final.pdf")
	_ = os.WriteFile(savedFile, []byte("pdf"), 0o644)
	fakeAppBundle := filepath.Join(tmp, "Evil.app")
	_ = os.MkdirAll(fakeAppBundle, 0o755)

	paths := DesktopPaths{
		ConfigFile:     filepath.Join(tmp, "desktop.json"),
		DefaultDataDir: dataDir,
	}
	ctrl := newDesktopController(paths, dataDir)
	ctrl.activeMode = "local"
	ctrl.activeDataDir = dataDir

	var launched []*exec.Cmd
	ctrl.execStarter = func(cmd *exec.Cmd) error {
		launched = append(launched, cmd)
		return nil
	}

	// 1. 协议、UNC 路径、相对路径、.app 包与未授权本地文件全部必须被拒绝
	blockedInputs := []string{
		"ssh://attacker.example.com",
		"smb://10.0.0.1/share/payload",
		"file:///etc/passwd",
		"mailto:test@example.com",
		`\\10.0.0.1\share\evil.exe`,
		"//10.0.0.1/share/evil.exe",
		"relative/file.txt",
		fakeAppBundle,
		unallowedFile,
		savedFile, // 尚未经 SaveAttachment 登记白名单前也必须拒绝
	}
	for _, bad := range blockedInputs {
		err := ctrl.RevealPath(bad)
		if err == nil || !errors.Is(err, server.ErrHostPermissionDenied) {
			t.Fatalf("危险或未授权路径 %q 必须返回 ErrHostPermissionDenied，got=%v", bad, err)
		}
	}
	if len(launched) != 0 {
		t.Fatalf("被拦截调用绝不能启动任何外部进程，launched=%d", len(launched))
	}

	// 2. 经白名单登记的已保存文件允许揭示
	ctrl.allowRevealPath(savedFile)
	if err := ctrl.RevealPath(savedFile); err != nil {
		t.Fatalf("白名单内普通文件 RevealPath 应成功: %v", err)
	}
	if len(launched) != 1 {
		t.Fatalf("预期触发 1 次定位命令，实际=%d", len(launched))
	}

	// 3. 本地模式下允许 OpenDataDir，切换为 remote 模式后禁止揭示本地 activeDataDir
	if err := ctrl.OpenDataDir(); err != nil {
		t.Fatalf("local 模式下 OpenDataDir 应成功: %v", err)
	}
	ctrl.mu.Lock()
	ctrl.activeMode = "remote"
	ctrl.mu.Unlock()
	if err := ctrl.OpenDataDir(); err == nil || !errors.Is(err, server.ErrHostPermissionDenied) {
		t.Fatalf("remote 模式下 OpenDataDir 必须被拒绝: %v", err)
	}
	if err := ctrl.RevealPath(dataDir); err == nil || !errors.Is(err, server.ErrHostPermissionDenied) {
		t.Fatalf("remote 模式下直接传入本地 activeDataDir 也必须被拒绝: %v", err)
	}

	// 4. 跨平台命令构造断言（macOS -R -- 防参数注入、Windows 单参数 /select,<path> 防逗号截断）
	macFileCmd := buildRevealCommand("darwin", "/Users/u/Downloads/-a", false)
	wantMacArgs := []string{"/usr/bin/open", "-R", "--", "/Users/u/Downloads/-a"}
	if strings.Join(macFileCmd.Args, "|") != strings.Join(wantMacArgs, "|") {
		t.Fatalf("macOS 文件定位参数异常: got=%v want=%v", macFileCmd.Args, wantMacArgs)
	}
	winFileCmd := buildRevealCommand("windows", `C:\Users\u\Downloads\a,b.pdf`, false)
	wantWinArgs := []string{"explorer.exe", `/select,C:\Users\u\Downloads\a,b.pdf`}
	if len(winFileCmd.Args) != 2 || winFileCmd.Args[1] != wantWinArgs[1] {
		t.Fatalf("Windows 文件定位必须使用单参数 /select,<path> 防止逗号截断: got=%v", winFileCmd.Args)
	}

	// 5. 验证 startAndReap 启动并回收真实子进程不报错
	if err := startAndReap(exec.Command("go", "version")); err != nil {
		t.Fatalf("startAndReap 执行失败: %v", err)
	}
}

func TestProxyUpstreamAuthCookiePropagationAndOversizedAttachmentGuard(t *testing.T) {
	const validToken = "secret_session_cookie_v3"
	var syncOrigin string
	var syncCookie string
	var sseAuthed atomic.Bool

	var upstreamURL string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/lan-auth" && r.Method == http.MethodPost {
			http.SetCookie(w, &http.Cookie{
				Name:     "mh_lan_auth",
				Value:    validToken,
				Path:     "/",
				HttpOnly: true,
				Secure:   true,
			})
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}

		// 其余端点均强制要求携带 mh_lan_auth Cookie
		ck, err := r.Cookie("mh_lan_auth")
		if err != nil || ck.Value != validToken {
			http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
			return
		}

		switch r.URL.Path {
		case "/api/messages/10/attachments/1":
			w.Header().Set("Content-Disposition", `attachment; filename="invoice-2026.pdf"`)
			_, _ = w.Write([]byte("authenticated-pdf-content"))
		case "/api/messages/10/attachments/2":
			// 写出超过 64MiB 上限的数据验证防静默截断
			w.Header().Set("Content-Disposition", `attachment; filename="huge.zip"`)
			chunk := bytes.Repeat([]byte("A"), 1024*1024)
			for i := 0; i < 65; i++ {
				if _, wErr := w.Write(chunk); wErr != nil {
					return
				}
			}
		case "/api/events":
			sseAuthed.Store(true)
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: {\"type\":\"overview_counts\",\"payload\":{\"unread\":7}}\n\n"))
		case "/api/accounts/sync-all":
			syncOrigin = r.Header.Get("Origin")
			syncCookie = ck.Value
			if syncOrigin != upstreamURL {
				http.Error(w, `{"error":"csrf blocked"}`, http.StatusForbidden)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()
	upstreamURL = upstream.URL

	bridge := &mockDesktopHostBridge{mode: "remote"}
	px, err := startLocalHostProxy(upstream.URL, bridge, true)
	if err != nil {
		t.Fatalf("启动反代失败: %v", err)
	}
	defer px.Close(context.Background())

	client := &http.Client{Timeout: 15 * time.Second}

	// 1. 经过反代登录，ModifyResponse 应自动捕获上游下发的 mh_lan_auth Cookie
	loginReq, _ := http.NewRequest(http.MethodPost, px.BaseURL()+"/api/lan-auth", strings.NewReader(`{"pin":"1234"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("Origin", px.BaseURL())
	loginReq.Header.Set("Sec-Fetch-Site", "same-origin")
	loginResp, err := client.Do(loginReq)
	if err != nil || loginResp.StatusCode != http.StatusOK {
		t.Fatalf("反代登录失败: status=%v err=%v", loginResp, err)
	}
	_ = loginResp.Body.Close()

	cached := px.UpstreamAuthCookie()
	if cached == nil || cached.Value != validToken {
		t.Fatalf("反代未捕获上游 mh_lan_auth Cookie: %+v", cached)
	}

	// 2. 验证附件另存为复用认证 Cookie 并解析 Content-Disposition 文件名（即使前端请求未带 Cookie 也能靠代理缓存成功下载）
	saveReq, _ := http.NewRequest(http.MethodPost, px.BaseURL()+"/api/host/save-attachment", strings.NewReader(`{"message_id":10,"attachment_id":1,"filename":""}`))
	saveReq.Header.Set("Content-Type", "application/json")
	saveReq.Header.Set("Origin", px.BaseURL())
	saveReq.Header.Set("Sec-Fetch-Site", "same-origin")
	saveResp, err := client.Do(saveReq)
	if err != nil {
		t.Fatalf("save-attachment 请求失败: %v", err)
	}
	_ = saveResp.Body.Close()
	if saveResp.StatusCode != http.StatusOK || bridge.savedName != "invoice-2026.pdf" || bridge.savedBytes != len("authenticated-pdf-content") {
		t.Fatalf("附件另存为异常: status=%d name=%q bytes=%d", saveResp.StatusCode, bridge.savedName, bridge.savedBytes)
	}

	// 3. 验证 >64MiB 附件返回明确超限错误，绝不静默截断落盘
	hugeReq, _ := http.NewRequest(http.MethodPost, px.BaseURL()+"/api/host/save-attachment", strings.NewReader(`{"message_id":10,"attachment_id":2,"filename":"huge.zip"}`))
	hugeReq.Header.Set("Content-Type", "application/json")
	hugeReq.Header.Set("Origin", px.BaseURL())
	hugeReq.Header.Set("Sec-Fetch-Site", "same-origin")
	hugeResp, err := client.Do(hugeReq)
	if err != nil {
		t.Fatalf("超大附件请求异常: %v", err)
	}
	hugeBody, _ := io.ReadAll(hugeResp.Body)
	_ = hugeResp.Body.Close()
	if hugeResp.StatusCode == http.StatusOK || !strings.Contains(string(hugeBody), "64MB") {
		t.Fatalf("超过 64MB 附件必须报错阻断而非静默截断，status=%d body=%s", hugeResp.StatusCode, string(hugeBody))
	}

	// 4. 验证 SSE Watcher 与托盘同步均自动注入 mh_lan_auth Cookie 及同源 Origin
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{
		ConfigFile:     filepath.Join(tmp, "desktop.json"),
		DefaultDataDir: tmp,
	}, tmp)
	if ok := ctrl.consumeSSEOnce(context.Background(), client, upstream.URL+"/api/events", px); !ok || !sseAuthed.Load() {
		t.Fatal("consumeSSEOnce 未携带 mh_lan_auth 通过上游鉴权")
	}
	ctrl.mu.RLock()
	gotUnread := ctrl.unreadCount
	ctrl.mu.RUnlock()
	if gotUnread != 7 {
		t.Fatalf("SSE 未读数更新失败: got=%d want=7", gotUnread)
	}

	if err := triggerUpstreamSyncAll(context.Background(), upstream.URL, px); err != nil {
		t.Fatalf("triggerUpstreamSyncAll 失败: %v", err)
	}
	if syncCookie != validToken || syncOrigin != upstream.URL {
		t.Fatalf("托盘同步缺少 Cookie 或同源 Origin: cookie=%q origin=%q", syncCookie, syncOrigin)
	}
}

func TestLifecycleSerializationAndPortableKeyfileIsolation(t *testing.T) {
	tmp := t.TempDir()
	portableDir := filepath.Join(tmp, "portable-data")
	_ = os.MkdirAll(portableDir, 0o700)

	remoteSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer remoteSrv.Close()

	paths := DesktopPaths{
		ConfigFile:      filepath.Join(portableDir, "desktop.json"),
		Portable:        true,
		PortableDataDir: portableDir,
		DefaultDataDir:  portableDir,
	}
	ctrl := newDesktopController(paths, "")
	ctrl.cfg.LocalPort = 0

	// 本地进程内启动便携版（Port=0 动态端口，SkipKeychain=true 写入便携目录 .master.key）
	// 注意 normalizeDesktopConfig 会将 <=0 端口归一为 18888，测试中通过 AutoPortFallback 自动回退空闲端口，
	// 但为避免探测本机 18888 进入 attach，先指定一个临时空闲端口：
	freePort := reserveEphemeralPort(t)
	ctrl.cfg.LocalPort = freePort

	if err := ctrl.startBackend(); err != nil {
		t.Fatalf("便携模式启动失败: %v", err)
	}
	defer ctrl.stopBackend(context.Background())

	if _, err := os.Stat(filepath.Join(portableDir, ".master.key")); err != nil {
		t.Fatalf("便携模式应在便携数据目录独立生成 .master.key: %v", err)
	}

	// 并发切换 remote / local 模式，验证 lifecycleMu 全程互斥无数据竞争
	localPorts := make([]int, 6)
	for i := range localPorts {
		localPorts[i] = reserveEphemeralPort(t)
	}
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(idx int, lp int) {
			defer wg.Done()
			if idx%2 == 0 {
				_, _ = ctrl.SwitchConnectionMode(context.Background(), server.ConnectionSwitchReq{
					Mode:      "remote",
					RemoteURL: remoteSrv.URL,
				})
			} else {
				_, _ = ctrl.SwitchConnectionMode(context.Background(), server.ConnectionSwitchReq{
					Mode:      "local",
					LocalPort: lp,
				})
			}
		}(i, localPorts[i])
	}
	wg.Wait()
}

func reserveEphemeralPort(t *testing.T) int {
	t.Helper()
	srv := httptest.NewServer(http.NotFoundHandler())
	u, err := url.Parse(srv.URL)
	srv.Close()
	if err != nil {
		t.Fatal(err)
	}
	var p int
	_, _ = fmt.Sscanf(u.Port(), "%d", &p)
	return p
}

func TestHTTPConnectionModeSwitchRoundTripNoDeadlock(t *testing.T) {
	tmp := t.TempDir()
	dataDir := filepath.Join(tmp, "local-data")
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		t.Fatal(err)
	}

	remoteSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/events" {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte(": ping\n\n"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer remoteSrv.Close()

	localPort := reserveEphemeralPort(t)
	paths := DesktopPaths{
		ConfigFile:     filepath.Join(tmp, "desktop.json"),
		DefaultDataDir: dataDir,
	}
	ctrl := newDesktopController(paths, dataDir)
	ctrl.cfg.LocalPort = localPort

	if err := ctrl.startBackend(); err != nil {
		t.Fatalf("启动本地桌面内核失败: %v", err)
	}
	defer ctrl.stopBackend(context.Background())

	initialBase := ctrl.CurrentBaseURL()
	if initialBase == "" || ctrl.activeMode != "local" {
		t.Fatalf("初始应处于 local 模式: mode=%s base=%s", ctrl.activeMode, initialBase)
	}

	postConnectionSwitch := func(baseURL, bodyJSON string) (*http.Response, []byte) {
		t.Helper()
		type resPair struct {
			resp *http.Response
			body []byte
			err  error
		}
		done := make(chan resPair, 1)
		go func() {
			client := &http.Client{Timeout: 3 * time.Second}
			req, err := http.NewRequest(http.MethodPost, baseURL+"/api/host/connection", strings.NewReader(bodyJSON))
			if err != nil {
				done <- resPair{err: err}
				return
			}
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", baseURL)
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			resp, err := client.Do(req)
			if err != nil {
				done <- resPair{err: err}
				return
			}
			raw, rErr := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			done <- resPair{resp: resp, body: raw, err: rErr}
		}()

		select {
		case out := <-done:
			if out.err != nil {
				t.Fatalf("POST %s/api/host/connection 请求失败: %v", baseURL, out.err)
			}
			return out.resp, out.body
		case <-time.After(3 * time.Second):
			t.Fatalf("死锁回归失败：POST %s/api/host/connection 超过 3 秒未返回（httpServer.Shutdown 自锁）", baseURL)
			return nil, nil
		}
	}

	// 1. 通过真实 HTTP POST 从 local 切换到 remote（在 Engine 的 httpServer Handler 内触发 Engine.Close）
	resp1, body1 := postConnectionSwitch(initialBase, fmt.Sprintf(`{"mode":"remote","remote_url":%q}`, remoteSrv.URL))
	if resp1.StatusCode != http.StatusOK {
		t.Fatalf("local -> remote 预期 200，实际=%d body=%s", resp1.StatusCode, string(body1))
	}
	var st1 server.HostState
	if err := json.Unmarshal(body1, &st1); err != nil || st1.Mode != "remote" {
		t.Fatalf("切换至 remote 返回状态异常: st=%+v err=%v body=%s", st1, err, string(body1))
	}

	remoteProxyBase := ctrl.CurrentBaseURL()
	if remoteProxyBase == "" || remoteProxyBase == initialBase {
		t.Fatalf("切换 remote 后 CurrentBaseURL 应更新为本地反代地址: initial=%s now=%s", initialBase, remoteProxyBase)
	}

	// 2. remote 模式下拒绝经 HTTP 切往其他恶意远程地址（403）
	respHijack, _ := postConnectionSwitch(remoteProxyBase, `{"mode":"remote","remote_url":"https://evil.example"}`)
	if respHijack.StatusCode != http.StatusForbidden {
		t.Fatalf("remote 模式下重定向至其他远程服务器必须返回 403，实际=%d", respHijack.StatusCode)
	}

	// 3. 通过真实 HTTP POST 从 remote 切回 local（在 localHostProxy 的 httpServer Handler 内触发 px.Close 并重绑原端口）
	resp2, body2 := postConnectionSwitch(remoteProxyBase, fmt.Sprintf(`{"mode":"local","local_port":%d}`, localPort))
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("remote -> local 预期 200，实际=%d body=%s", resp2.StatusCode, string(body2))
	}
	var st2 server.HostState
	if err := json.Unmarshal(body2, &st2); err != nil || st2.Mode != "local" {
		t.Fatalf("切回 local 返回状态异常: st=%+v err=%v body=%s", st2, err, string(body2))
	}

	backLocalBase := ctrl.CurrentBaseURL()
	healthClient := &http.Client{Timeout: 2 * time.Second}
	hResp, err := healthClient.Get(backLocalBase + "/api/health")
	if err != nil {
		t.Fatalf("切回 local 后请求新内核 /api/health 失败: %v", err)
	}
	_ = hResp.Body.Close()
	if hResp.StatusCode != http.StatusOK {
		t.Fatalf("切回 local 后 /api/health 状态异常: %d", hResp.StatusCode)
	}
}

func TestProxyGzipHTMLRewriteCookieIsolationPortableGuardAndSSEWatchdog(t *testing.T) {
	// 1. 验证上游启用 gzip 压缩时，反代对 /html?desktop_host=1 自动解压并正常重写外链不乱码，且拒绝入站未验证 Cookie 污染缓存、401 清空缓存
	const goodCookie = "verified_upstream_token"
	var acceptAllCookies atomic.Bool
	var forceUnauthorized atomic.Bool

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if forceUnauthorized.Load() {
			http.Error(w, `{"error":"expired"}`, http.StatusUnauthorized)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/html") {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
				w.Header().Set("Content-Encoding", "gzip")
				gz := gzip.NewWriter(w)
				_, _ = gz.Write([]byte(`<html><body><a href="https://example.com/verify">Verify</a></body></html>`))
				_ = gz.Close()
				return
			}
			_, _ = w.Write([]byte(`<html><body><a href="https://example.com/verify">Verify</a></body></html>`))
			return
		}
		if r.URL.Path == "/api/check" {
			ck, err := r.Cookie("mh_lan_auth")
			if err != nil || (!acceptAllCookies.Load() && ck.Value != goodCookie) {
				http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	bridge := &mockDesktopHostBridge{mode: "remote"}
	px, err := startLocalHostProxy(upstream.URL, bridge, true)
	if err != nil {
		t.Fatalf("启动反代失败: %v", err)
	}
	defer px.Close(context.Background())

	client := &http.Client{Timeout: 5 * time.Second}

	// 客户端显式携带 Accept-Encoding: gzip, br 请求沙箱邮件 HTML，反代必须先让 Transport 解压再重写外链
	htmlReq, _ := http.NewRequest(http.MethodGet, px.BaseURL()+"/api/messages/9/html?desktop_host=1", nil)
	htmlReq.Header.Set("Accept-Encoding", "gzip, deflate, br")
	htmlResp, err := client.Do(htmlReq)
	if err != nil {
		t.Fatalf("请求反代 gzip HTML 失败: %v", err)
	}
	htmlBody, _ := io.ReadAll(htmlResp.Body)
	_ = htmlResp.Body.Close()
	if !strings.Contains(string(htmlBody), "/api/host/redirect?u=") {
		t.Fatalf("上游 gzip 响应下反代未能正确解压并重写外链: %q", string(htmlBody))
	}

	// 入站携带无效伪造 Cookie 访问被上游 401 拒绝时，绝不能污染 px.UpstreamAuthCookie()
	badReq, _ := http.NewRequest(http.MethodGet, px.BaseURL()+"/api/check", nil)
	badReq.AddCookie(&http.Cookie{Name: "mh_lan_auth", Value: "forged_bad_token"})
	badResp, err := client.Do(badReq)
	if err != nil {
		t.Fatalf("请求 /api/check 失败: %v", err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusUnauthorized || px.UpstreamAuthCookie() != nil {
		t.Fatalf("未通过上游验证的入站 Cookie 绝不能写入代理缓存: status=%d cached=%+v", badResp.StatusCode, px.UpstreamAuthCookie())
	}

	// 携带合法持久化 Cookie 获上游 200 确认后，反代应自动同步缓存；随后若上游会话失效返回 401，反代应立即清空缓存
	goodReq, _ := http.NewRequest(http.MethodGet, px.BaseURL()+"/api/check", nil)
	goodReq.AddCookie(&http.Cookie{Name: "mh_lan_auth", Value: goodCookie})
	goodResp, err := client.Do(goodReq)
	if err != nil {
		t.Fatalf("合法 Cookie 请求失败: %v", err)
	}
	_ = goodResp.Body.Close()
	if got := px.UpstreamAuthCookie(); got == nil || got.Value != goodCookie {
		t.Fatalf("经上游 200 确认的 mh_lan_auth 应被缓存: got=%+v", got)
	}

	forceUnauthorized.Store(true)
	expResp, err := client.Do(goodReq)
	if err != nil {
		t.Fatalf("过期校验请求失败: %v", err)
	}
	_ = expResp.Body.Close()
	if px.UpstreamAuthCookie() != nil {
		t.Fatalf("上游返回 401 后反代必须立即清空失效的 authCookie: got=%+v", px.UpstreamAuthCookie())
	}

	// 2. 验证便携模式防误判：仅有无关空 data/ 目录时不进入便携模式；存在 data/mailbox.db 时进入便携模式
	dlDir := t.TempDir()
	fakeExe := filepath.Join(dlDir, "MailLite.exe")
	_ = os.WriteFile(fakeExe, []byte("bin"), 0o755)
	_ = os.MkdirAll(filepath.Join(dlDir, "data"), 0o755)
	_ = os.WriteFile(filepath.Join(dlDir, "data", "unrelated.csv"), []byte("1,2,3"), 0o644)

	nonPortablePaths, err := detectDesktopPaths(fakeExe)
	if err != nil {
		t.Fatalf("detectDesktopPaths 失败: %v", err)
	}
	if nonPortablePaths.Portable {
		t.Fatal("仅存在无关 data/ 文件夹（无 maillite.portable 及核心库文件）时严禁误入便携模式")
	}

	_ = os.WriteFile(filepath.Join(dlDir, "data", "mailbox.db"), []byte("sqlite"), 0o600)
	sigPortablePaths, err := detectDesktopPaths(fakeExe)
	if err != nil || !sigPortablePaths.Portable {
		t.Fatalf("data/ 内已存在 mailbox.db 时应识别为便携模式: paths=%+v err=%v", sigPortablePaths, err)
	}

	// 3. 验证显式 --data-dir 重定向 ConfigFile 与 SingleInstance.UniqueID 隔离
	customDir := filepath.Join(t.TempDir(), "isolated-dev")
	isoPaths, isoID := applyCLIDataDirIsolation(sigPortablePaths, desktopSingleInstID, customDir)
	if isoPaths.ConfigFile != filepath.Join(cleanAbsPath(customDir), desktopConfigName) {
		t.Fatalf("--data-dir 未将 ConfigFile 重定向至隔离目录: got=%s", isoPaths.ConfigFile)
	}
	if isoID == desktopSingleInstID || !strings.HasPrefix(isoID, desktopSingleInstID+".d") {
		t.Fatalf("--data-dir 未为 SingleInstance.UniqueID 附加隔离哈希后缀: got=%s", isoID)
	}

	// 4. 验证 sse_watcher 空闲看门狗超时与 Resume() 唤醒自动重连
	var sseConnects atomic.Int32
	hangSSE := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("client") != "desktop_host" {
			http.Error(w, "missing client=desktop_host", http.StatusBadRequest)
			return
		}
		flusher, ok := w.(http.Flusher)
		if !ok {
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		n := sseConnects.Add(1)
		_, _ = fmt.Fprintf(w, "data: {\"type\":\"overview_counts\",\"payload\":{\"unread\":%d}}\n\n", n)
		flusher.Flush()
		<-r.Context().Done()
	}))
	defer hangSSE.Close()

	wDir := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{
		ConfigFile:     filepath.Join(wDir, "desktop.json"),
		DefaultDataDir: wDir,
	}, wDir)
	ctrl.activeMode = "remote"
	ctrl.sseIdleTimeout = 120 * time.Millisecond
	cancelW := ctrl.startBackgroundSSEWatcher(hangSSE.URL, nil)
	defer cancelW()

	deadline := time.Now().Add(3 * time.Second)
	for sseConnects.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if sseConnects.Load() < 2 {
		t.Fatalf("SSE 空闲看门狗未在静默超时后触发重连: connects=%d", sseConnects.Load())
	}

	// 调高看门狗超时并立即调用 ctrl.Resume()，验证唤醒信号主动打断当前流并立刻重连
	beforeResume := sseConnects.Load()
	ctrl.Resume()
	deadline = time.Now().Add(3 * time.Second)
	for sseConnects.Load() <= beforeResume && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if sseConnects.Load() <= beforeResume {
		t.Fatalf("DesktopController.Resume() 未能唤醒重连后台 SSE: before=%d after=%d", beforeResume, sseConnects.Load())
	}
}

func TestSwitchConnectionModeRollbackOnFailure(t *testing.T) {
	tmp := t.TempDir()
	remoteSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/health" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"app":"maillite"}`))
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer remoteSrv.Close()

	// 创建一个普通文件充当非法 DataDir，使切换到 local 模式时 EnsureDirs 必然失败
	badDataFile := filepath.Join(tmp, "not-a-dir")
	if err := os.WriteFile(badDataFile, []byte("block"), 0o600); err != nil {
		t.Fatal(err)
	}

	paths := DesktopPaths{
		ConfigFile:     filepath.Join(tmp, "desktop.json"),
		DefaultDataDir: badDataFile,
	}
	ctrl := newDesktopController(paths, "")
	ctrl.cfg.Mode = connModeRemote
	ctrl.cfg.RemoteURL = remoteSrv.URL
	ctrl.cfg.DataDir = badDataFile
	if err := saveDesktopConfig(paths, ctrl.cfg); err != nil {
		t.Fatal(err)
	}
	if err := ctrl.startBackend(); err != nil {
		t.Fatalf("初始 remote 模式启动失败: %v", err)
	}
	defer ctrl.stopBackend(context.Background())

	// 切换到 local 模式预期因非法 DataDir 失败并自动回滚至原 remote 模式
	_, err := ctrl.SwitchConnectionMode(context.Background(), server.ConnectionSwitchReq{
		Mode:      connModeLocal,
		LocalPort: reserveEphemeralPort(t),
	})
	if err == nil {
		t.Fatal("切换到损坏 DataDir 的 local 模式预期报错，实际成功")
	}

	st, stErr := ctrl.GetHostState(context.Background())
	if stErr != nil {
		t.Fatalf("回滚后读取 HostState 失败: %v", stErr)
	}
	if st.Mode != connModeRemote || ctrl.cfg.Mode != connModeRemote {
		t.Fatalf("切换失败后未回滚至 remote 模式: active=%s configured=%s", st.Mode, ctrl.cfg.Mode)
	}

	persisted := loadDesktopConfig(paths)
	if persisted.Mode != connModeRemote {
		t.Fatalf("切换失败不应污染持久化 desktop.json: got=%s want=%s", persisted.Mode, connModeRemote)
	}
}

func TestMacTrafficLightCoordsAndRouteSync(t *testing.T) {
	paperLeft, paperY := resolveMacTrafficLightCoords("/", "floating-paper")
	if paperLeft != 16.0 || paperY != 28.0 {
		t.Fatalf("悬浮信纸三栏模式交通灯坐标不匹配: got=(%.1f, %.1f) want=(16.0, 28.0)", paperLeft, paperY)
	}
	triLeft, triY := resolveMacTrafficLightCoords("/", "tri-islands")
	if triLeft != 22.0 || triY != 38.0 {
		t.Fatalf("经典三岛模式交通灯坐标不匹配: got=(%.1f, %.1f) want=(22.0, 38.0)", triLeft, triY)
	}
	tgLeft, tgY := resolveMacTrafficLightCoords("/tg", "tri-islands")
	if tgLeft != 16.0 || tgY != 27.0 {
		t.Fatalf("TeleMail 分栏模式交通灯坐标不匹配: got=(%.1f, %.1f) want=(16.0, 27.0)", tgLeft, tgY)
	}
	defLeft, defY := resolveMacTrafficLightCoords("", "")
	if config.IsLite {
		if defLeft != 16.0 || defY != 27.0 {
			t.Fatalf("Lite 版默认空路由应命中 /tg 交通灯坐标: got=(%.1f, %.1f)", defLeft, defY)
		}
	} else if defLeft != 16.0 || defY != 28.0 {
		t.Fatalf("Full 版默认空路由应命中悬浮信纸交通灯坐标: got=(%.1f, %.1f)", defLeft, defY)
	}

	tmp := t.TempDir()
	paths := DesktopPaths{
		ConfigFile:     filepath.Join(tmp, "desktop.json"),
		DefaultDataDir: tmp,
	}
	ctrl := newDesktopController(paths, tmp)
	routeTG := "/tg"
	layoutTri := "tri-islands"
	if _, err := ctrl.UpdateHostPrefs(context.Background(), server.HostPrefsUpdate{
		Route:         &routeTG,
		ClassicLayout: &layoutTri,
	}); err != nil {
		t.Fatalf("UpdateHostPrefs 同步 /tg 路由与经典布局失败: %v", err)
	}
	diskCfg := loadDesktopConfig(paths)
	if ctrl.cfg.LastRoute != "/tg" || diskCfg.LastRoute != "/tg" {
		t.Fatalf("前端切换 /tg 后未持久化同步 LastRoute: mem=%q disk=%q", ctrl.cfg.LastRoute, diskCfg.LastRoute)
	}
	if ctrl.cfg.ClassicLayout != "tri-islands" || diskCfg.ClassicLayout != "tri-islands" {
		t.Fatalf("前端切换经典布局后未持久化同步 ClassicLayout: mem=%q disk=%q", ctrl.cfg.ClassicLayout, diskCfg.ClassicLayout)
	}
}

type fakeDesktopNotifyBackend struct {
	mu           sync.Mutex
	checkAuth    bool
	checkErr     error
	reqAuth      bool
	reqErr       error
	sendErr      error
	checkCalls   int
	reqCalls     int
	sentPayloads []notifications.NotificationOptions
}

func (f *fakeDesktopNotifyBackend) CheckNotificationAuthorization() (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.checkCalls++
	return f.checkAuth, f.checkErr
}

func (f *fakeDesktopNotifyBackend) RequestNotificationAuthorization() (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reqCalls++
	return f.reqAuth, f.reqErr
}

func (f *fakeDesktopNotifyBackend) SendNotification(opts notifications.NotificationOptions) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.sendErr != nil {
		return f.sendErr
	}
	f.sentPayloads = append(f.sentPayloads, opts)
	return nil
}

func TestDesktopNotifyPermissionCheckAndOpenSettings(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{
		ConfigFile:     filepath.Join(tmp, "desktop.json"),
		DefaultDataDir: tmp,
	}, tmp)

	// 1. 权限处于 Denied（Check=false, Request=false）时必须返回包装了 ErrHostPermissionDenied 的清晰提示，绝不静默假成功
	mockBackend := &fakeDesktopNotifyBackend{
		checkAuth: false,
		reqAuth:   false,
	}
	ctrl.notifyBackendOverride = mockBackend
	ctrl.cfg.Language = "zh"

	err := ctrl.SendTestNotification(context.Background(), true)
	if err == nil || !errors.Is(err, server.ErrHostPermissionDenied) {
		t.Fatalf("权限被拒绝时预期返回 ErrHostPermissionDenied，实际=%v", err)
	}
	if !strings.Contains(err.Error(), "系统通知权限未开启") {
		t.Fatalf("中文错误提示不符合预期: %v", err)
	}
	if mockBackend.checkCalls != 1 || mockBackend.reqCalls != 1 || len(mockBackend.sentPayloads) != 0 {
		t.Fatalf("未授权时应先 Check 再 Request 且不发送通知: check=%d req=%d sent=%d", mockBackend.checkCalls, mockBackend.reqCalls, len(mockBackend.sentPayloads))
	}

	// 英文界面也应返回干净英文提示且满足 errors.Is
	ctrl.cfg.Language = "en"
	errEn := ctrl.SendTestNotification(context.Background(), false)
	if errEn == nil || !errors.Is(errEn, server.ErrHostPermissionDenied) || !strings.Contains(errEn.Error(), "System notification permission") {
		t.Fatalf("英文权限拒绝提示不符合预期: %v", errEn)
	}

	// 2. 首次 Check=false 但 Request=true 获用户即时授权后，应成功发送测试通知
	ctrl.cfg.Language = "zh"
	mockBackend.reqAuth = true
	if err := ctrl.SendTestNotification(context.Background(), false); err != nil {
		t.Fatalf("授权通过后 SendTestNotification 应成功: %v", err)
	}
	if len(mockBackend.sentPayloads) != 1 {
		t.Fatalf("预期发送 1 条测试通知，实际=%d", len(mockBackend.sentPayloads))
	}
	got := mockBackend.sentPayloads[0]
	if got.Title != "验证码 884820 · MailLite" || got.Sound == nil || !got.Sound.Silent {
		t.Fatalf("测试通知载荷或静音参数异常: %+v", got)
	}

	// 3. 校验 macOS / Windows / Linux 打开系统通知设置命令构造与 OpenNotificationSettings 执行钩子
	macCmd, err := buildOpenNotificationSettingsCommand("darwin", "zh", nil)
	if err != nil || strings.Join(macCmd.Args, "|") != "/usr/bin/open|x-apple.systempreferences:com.apple.Notifications-Settings.extension" {
		t.Fatalf("macOS 通知设置命令异常: cmd=%v err=%v", macCmd, err)
	}
	winCmd, err := buildOpenNotificationSettingsCommand("windows", "zh", nil)
	if err != nil || strings.Join(winCmd.Args, "|") != "rundll32|url.dll,FileProtocolHandler|ms-settings:notifications" {
		t.Fatalf("Windows 通知设置命令异常: cmd=%v err=%v", winCmd, err)
	}
	linuxCmd, err := buildOpenNotificationSettingsCommand("linux", "zh", func(bin string) (string, error) {
		if bin == "gnome-control-center" {
			return "/usr/bin/gnome-control-center", nil
		}
		return "", errors.New("not found")
	})
	if err != nil || strings.Join(linuxCmd.Args, "|") != "/usr/bin/gnome-control-center|notifications" {
		t.Fatalf("Linux GNOME 通知设置命令异常: cmd=%v err=%v", linuxCmd, err)
	}
	if _, err := buildOpenNotificationSettingsCommand("linux", "en", func(string) (string, error) {
		return "", errors.New("not found")
	}); err == nil {
		t.Fatal("无桌面控制面板命令的 Linux 环境应返回友好提示错误")
	}

	var openedCmd *exec.Cmd
	ctrl.execStarter = func(cmd *exec.Cmd) error {
		openedCmd = cmd
		return nil
	}
	if err := ctrl.OpenNotificationSettings(); err != nil {
		t.Fatalf("OpenNotificationSettings 执行失败: %v", err)
	}
	if openedCmd == nil {
		t.Fatal("预期调用 execStarter 打开系统通知设置")
	}
}

func TestAttachProxyServesDesktopEmbeddedFrontendAndRespectsRequireAuth(t *testing.T) {
	var requireAuth atomic.Bool
	const validToken = "desktop_attach_token_ok"

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/lan-auth" && r.Method == http.MethodPost {
			http.SetCookie(w, &http.Cookie{
				Name:     "mh_lan_auth",
				Value:    validToken,
				Path:     "/",
				HttpOnly: true,
			})
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		if requireAuth.Load() {
			ck, err := r.Cookie("mh_lan_auth")
			if err != nil || ck.Value != validToken {
				if strings.HasPrefix(r.URL.Path, "/api/") {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusUnauthorized)
					_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
					return
				}
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				_, _ = w.Write([]byte("UPSTREAM_PIN_LOGIN_PAGE"))
				return
			}
		}
		switch r.URL.Path {
		case "/api/settings":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"settings":{}}`))
		case "/api/overview":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"from_upstream":true}`))
		default:
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte("OLD_UPSTREAM_FRONTEND_V1"))
		}
	}))
	defer upstream.Close()

	embeddedUI := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/assets/index-new.js" {
			w.Header().Set("Content-Type", "application/javascript")
			_, _ = w.Write([]byte("console.log('NEW_DESKTOP_BUNDLE');"))
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte("NEW_DESKTOP_EMBEDDED_FRONTEND_V2"))
	})

	bridge := &mockDesktopHostBridge{mode: "attach"}
	px, err := startLocalHostProxyWithFrontend(upstream.URL, bridge, false, embeddedUI)
	if err != nil {
		t.Fatalf("启动 attach 反代失败: %v", err)
	}
	defer px.Close(context.Background())

	client := &http.Client{Timeout: 4 * time.Second}

	// 1. 常规免密附着模式：/ 与 /assets/* 必须优先返回桌面内置最新前端，/api/* 正常反代至上游
	for _, route := range []string{"/", "/tg"} {
		resp, gErr := client.Get(px.BaseURL() + route)
		if gErr != nil {
			t.Fatalf("GET %s 失败: %v", route, gErr)
		}
		raw, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if string(raw) != "NEW_DESKTOP_EMBEDDED_FRONTEND_V2" {
			t.Fatalf("attach 模式 %s 应返回桌面内置最新前端而非旧版上游页面，实际=%q", route, string(raw))
		}
	}

	jsResp, err := client.Get(px.BaseURL() + "/assets/index-new.js")
	if err != nil {
		t.Fatalf("GET /assets/index-new.js 失败: %v", err)
	}
	jsBody, _ := io.ReadAll(jsResp.Body)
	_ = jsResp.Body.Close()
	if !strings.Contains(string(jsBody), "NEW_DESKTOP_BUNDLE") {
		t.Fatalf("attach 模式静态资源未走内置前端: %q", string(jsBody))
	}

	apiResp, err := client.Get(px.BaseURL() + "/api/overview")
	if err != nil {
		t.Fatalf("GET /api/overview 失败: %v", err)
	}
	apiBody, _ := io.ReadAll(apiResp.Body)
	_ = apiResp.Body.Close()
	if !strings.Contains(string(apiBody), `"from_upstream":true`) {
		t.Fatalf("/api/overview 未正常转发至上游后台服务: %q", string(apiBody))
	}

	// 2. 上游开启 --require-auth 且尚未登录时，/ 应回退展示上游 PIN 登录页；登录成功后恢复返回桌面内置最新前端
	requireAuth.Store(true)
	unauthResp, err := client.Get(px.BaseURL() + "/")
	if err != nil {
		t.Fatalf("未登录请求 / 失败: %v", err)
	}
	unauthBody, _ := io.ReadAll(unauthResp.Body)
	_ = unauthResp.Body.Close()
	if string(unauthBody) != "UPSTREAM_PIN_LOGIN_PAGE" {
		t.Fatalf("--require-auth 未登录时应回退展示上游 PIN 登录页，实际=%q", string(unauthBody))
	}

	loginReq, _ := http.NewRequest(http.MethodPost, px.BaseURL()+"/api/lan-auth", strings.NewReader(`{"pin":"1234"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("Origin", px.BaseURL())
	loginReq.Header.Set("Sec-Fetch-Site", "same-origin")
	loginResp, err := client.Do(loginReq)
	if err != nil || loginResp.StatusCode != http.StatusOK {
		t.Fatalf("反代登录失败: resp=%v err=%v", loginResp, err)
	}
	_ = loginResp.Body.Close()

	authedResp, err := client.Get(px.BaseURL() + "/")
	if err != nil {
		t.Fatalf("登录后请求 / 失败: %v", err)
	}
	authedBody, _ := io.ReadAll(authedResp.Body)
	_ = authedResp.Body.Close()
	if string(authedBody) != "NEW_DESKTOP_EMBEDDED_FRONTEND_V2" {
		t.Fatalf("--require-auth 登录后应立即恢复加载桌面内置最新前端，实际=%q", string(authedBody))
	}
}

func TestTakeoverCLIServiceFromAttachViaHTTPNoDeadlock(t *testing.T) {
	dir := t.TempDir()
	legacyEng, err := app.Start(app.Options{
		Config: &config.Config{
			Host:       "127.0.0.1",
			Port:       0,
			DataDir:    dir,
			DisableKey: true,
		},
		SkipRuntimeFile: true,
	})
	if err != nil {
		t.Fatalf("启动模拟旧版后台服务失败: %v", err)
	}
	defer legacyEng.Close(context.Background())

	legacyPort := legacyEng.Port()
	paths := DesktopPaths{
		ConfigFile:     filepath.Join(dir, "desktop.json"),
		DefaultDataDir: dir,
	}
	ctrl := newDesktopController(paths, dir)
	ctrl.cfg.LocalPort = legacyPort

	var legacyInstalled atomic.Bool
	legacyInstalled.Store(true)
	ctrl.serviceStatusGetter = func() service.Status {
		return service.Status{
			Supported: true,
			Installed: legacyInstalled.Load(),
		}
	}
	ctrl.serviceUninstaller = func() error {
		legacyInstalled.Store(false)
		// 模拟 launchctl unload 触发旧版后台服务异步退出释放端口
		go func() {
			time.Sleep(80 * time.Millisecond)
			_ = legacyEng.Close(context.Background())
		}()
		return nil
	}

	if err := ctrl.startBackend(); err != nil {
		t.Fatalf("桌面控制器启动失败: %v", err)
	}
	defer ctrl.stopBackend(context.Background())

	if ctrl.activeMode != "attach" {
		t.Fatalf("初始应进入 attach 模式，实际=%s", ctrl.activeMode)
	}
	attachBase := ctrl.CurrentBaseURL()

	type httpRes struct {
		code int
		body []byte
		err  error
	}
	done := make(chan httpRes, 1)
	go func() {
		client := &http.Client{Timeout: 4 * time.Second}
		req, rErr := http.NewRequest(http.MethodPost, attachBase+"/api/host/takeover-cli-service", strings.NewReader(`{}`))
		if rErr != nil {
			done <- httpRes{err: rErr}
			return
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", attachBase)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		resp, dErr := client.Do(req)
		if dErr != nil {
			done <- httpRes{err: dErr}
			return
		}
		raw, rErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		done <- httpRes{code: resp.StatusCode, body: raw, err: rErr}
	}()

	var res httpRes
	select {
	case res = <-done:
	case <-time.After(4 * time.Second):
		t.Fatal("死锁回归失败：POST /api/host/takeover-cli-service 超过 4 秒未返回")
	}
	if res.err != nil || res.code != http.StatusOK {
		t.Fatalf("一键接管请求失败: code=%d err=%v body=%s", res.code, res.err, string(res.body))
	}

	var st server.HostState
	if err := json.Unmarshal(res.body, &st); err != nil {
		t.Fatalf("解析接管后 HostState 失败: %v", err)
	}
	if st.Mode != "local" || st.CLIAutostartWarn {
		t.Fatalf("接管后应切至 local 模式且消除 CLIAutostartWarn: %+v", st)
	}

	localBase := ctrl.CurrentBaseURL()
	hResp, err := http.Get(localBase + "/api/health")
	if err != nil {
		t.Fatalf("接管后请求新桌面单进程内核 /api/health 失败: %v", err)
	}
	_ = hResp.Body.Close()
	if hResp.StatusCode != http.StatusOK {
		t.Fatalf("接管后新内核 /api/health 状态异常: %d", hResp.StatusCode)
	}
}

func TestBuildDesktopNotificationOptionsCrossPlatform(t *testing.T) {
	basePayload := notify.DesktopNotifyPayload{
		Title:    "验证码 884820 · GitHub",
		Subtitle: "收件号: dev@example.com",
		Body:     "Sign in verification code",
		Sound:    true,
	}

	// 1. Windows: 必须清空 ThreadID 防止非法 <header> 触发「新通知」降级，并将 Subtitle 合并进 Body、清空 Subtitle
	winOpts := buildDesktopNotificationOptions("windows", "notif-win-1", basePayload)
	if winOpts.ID != "notif-win-1" || winOpts.Title != basePayload.Title {
		t.Fatalf("Windows 基础字段异常: %+v", winOpts)
	}
	if winOpts.ThreadID != "" {
		t.Fatalf("Windows ThreadID 必须为空以规避无 arguments 的非法 <header>，实际=%q", winOpts.ThreadID)
	}
	if winOpts.Subtitle != "" {
		t.Fatalf("Windows Subtitle 应清空避免激活载荷冗余，实际=%q", winOpts.Subtitle)
	}
	wantWinBody := "收件号: dev@example.com\nSign in verification code"
	if winOpts.Body != wantWinBody {
		t.Fatalf("Windows Body 应合并 Subtitle 与 Body: got=%q want=%q", winOpts.Body, wantWinBody)
	}
	if winOpts.Sound != nil {
		t.Fatalf("Sound=true 时不应设置 Silent，实际=%+v", winOpts.Sound)
	}

	// Windows 边界场景：仅 Subtitle、仅 Body、Body 已包含 Subtitle 前缀防重、以及静音透传
	winOnlySub := buildDesktopNotificationOptions("windows", "notif-win-2", notify.DesktopNotifyPayload{
		Title:    "新邮件",
		Subtitle: "  收件号: only-sub@example.com  ",
		Body:     "   ",
		Sound:    false,
	})
	if winOnlySub.Body != "收件号: only-sub@example.com" || winOnlySub.Subtitle != "" {
		t.Fatalf("Windows 仅 Subtitle 边界异常: %+v", winOnlySub)
	}
	if winOnlySub.Sound == nil || !winOnlySub.Sound.Silent {
		t.Fatalf("Sound=false 时必须透传 Silent=true，实际=%+v", winOnlySub.Sound)
	}

	winOnlyBody := buildDesktopNotificationOptions("windows", "notif-win-3", notify.DesktopNotifyPayload{
		Title: "新邮件",
		Body:  "仅正文通知",
		Sound: true,
	})
	if winOnlyBody.Body != "仅正文通知" || winOnlyBody.Subtitle != "" {
		t.Fatalf("Windows 仅 Body 边界异常: %+v", winOnlyBody)
	}

	winAlreadyPrefixed := buildDesktopNotificationOptions("windows", "notif-win-4", notify.DesktopNotifyPayload{
		Title:    "新邮件",
		Subtitle: "收件号: dev@example.com",
		Body:     "收件号: dev@example.com\n已有前缀正文",
		Sound:    true,
	})
	if winAlreadyPrefixed.Body != "收件号: dev@example.com\n已有前缀正文" {
		t.Fatalf("Windows Body 已含 Subtitle 前缀时不应重复拼接: %q", winAlreadyPrefixed.Body)
	}

	// 2. macOS (darwin): 保留三层原生字段与 maillite-inbox 分组聚合标识
	macOpts := buildDesktopNotificationOptions("darwin", "notif-mac-1", basePayload)
	if macOpts.ThreadID != "maillite-inbox" || macOpts.Subtitle != basePayload.Subtitle || macOpts.Body != basePayload.Body {
		t.Fatalf("macOS 应保留独立 Subtitle/Body 与 maillite-inbox ThreadID: %+v", macOpts)
	}

	// 3. Linux: 保留独立 Subtitle/Body 交由 Wails D-Bus 层拼接，并将 ThreadID 设为 freedesktop 标准 email.arrived
	linuxOpts := buildDesktopNotificationOptions("linux", "notif-linux-1", basePayload)
	if linuxOpts.ThreadID != "email.arrived" || linuxOpts.Subtitle != basePayload.Subtitle || linuxOpts.Body != basePayload.Body {
		t.Fatalf("Linux 应保留独立 Subtitle/Body 与 email.arrived ThreadID: %+v", linuxOpts)
	}
}

func TestWriteUniqueAttachmentFileNoOverwrite(t *testing.T) {
	dir := t.TempDir()
	// 预先存在同名文件，验证绝不覆盖原有文件
	existing := filepath.Join(dir, "photo.jpg")
	if err := os.WriteFile(existing, []byte("ORIGINAL"), 0o644); err != nil {
		t.Fatal(err)
	}

	p1, err := writeUniqueAttachmentFile(dir, "../photo.jpg", []byte("COPY-1"))
	if err != nil {
		t.Fatalf("first write failed: %v", err)
	}
	p2, err := writeUniqueAttachmentFile(dir, "photo.jpg", []byte("COPY-2"))
	if err != nil {
		t.Fatalf("second write failed: %v", err)
	}
	if filepath.Base(p1) != "photo (1).jpg" || filepath.Base(p2) != "photo (2).jpg" {
		t.Fatalf("unexpected unique filenames: p1=%q p2=%q", p1, p2)
	}

	origRaw, _ := os.ReadFile(existing)
	raw1, _ := os.ReadFile(p1)
	raw2, _ := os.ReadFile(p2)
	if string(origRaw) != "ORIGINAL" || string(raw1) != "COPY-1" || string(raw2) != "COPY-2" {
		t.Fatalf("unexpected file contents: orig=%q c1=%q c2=%q", string(origRaw), string(raw1), string(raw2))
	}
}

func TestDesktopSanitizeFilenameAndSaveAttachmentsIntoDirGuards(t *testing.T) {
	// 1. 桌面端文件名清洗：UTF-8 汉字超长截断 <= 180 字节、Windows 保留名加 _ 前缀、不产生隐藏名
	longName := strings.Repeat("桌面批量附件", 20) + ".pdf"
	cleaned := sanitizeDesktopBatchFilename(longName, "fallback.bin")
	if len(cleaned) > 180 || !utf8.ValidString(cleaned) || !strings.HasSuffix(cleaned, ".pdf") {
		t.Fatalf("桌面端 UTF-8 截断异常: len=%d got=%q", len(cleaned), cleaned)
	}
	for _, tc := range []struct {
		in   string
		want string
	}{
		{"CON", "_CON"},
		{"con.txt", "_con.txt"},
		{"NUL.pdf", "_NUL.pdf"},
		{"COM1.zip", "_COM1.zip"},
		{"LPT9.png", "_LPT9.png"},
	} {
		if got := sanitizeDesktopBatchFilename(tc.in, "fallback.bin"); got != tc.want {
			t.Fatalf("桌面端保留名 %q 清洗异常: got=%q want=%q", tc.in, got, tc.want)
		}
	}

	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{
		ConfigFile:     filepath.Join(tmp, "desktop.json"),
		DefaultDataDir: tmp,
	}, tmp)

	// 2. 目标路径不是目录（普通文件）或不存在 -> 必须失败且不注册 allowRevealPath
	plainFile := filepath.Join(tmp, "not-a-dir.txt")
	if err := os.WriteFile(plainFile, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ctrl.saveAttachmentsIntoDir(context.Background(), plainFile, []server.HostAttachmentFile{
		{Filename: "a.txt", Data: []byte("A")},
	}); err == nil {
		t.Fatal("目标路径为普通文件时应拒绝写入")
	}
	if _, _, err := ctrl.saveAttachmentsIntoDir(context.Background(), filepath.Join(tmp, "missing-dir"), []server.HostAttachmentFile{
		{Filename: "a.txt", Data: []byte("A")},
	}); err == nil {
		t.Fatal("目标目录不存在时应拒绝写入")
	}

	// 3. 中途 context 取消 / 写入失败：清理已写入半成品文件，不误删原有文件，且绝不提前注册 allowRevealPath
	failDir := filepath.Join(tmp, "fail-dir")
	if err := os.MkdirAll(failDir, 0o755); err != nil {
		t.Fatal(err)
	}
	preExisting := filepath.Join(failDir, "keep.txt")
	if err := os.WriteFile(preExisting, []byte("KEEP"), 0o644); err != nil {
		t.Fatal(err)
	}

	// 构造已取消 context 测试
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, err := ctrl.saveAttachmentsIntoDir(canceledCtx, failDir, []server.HostAttachmentFile{
		{Filename: "first.txt", Data: []byte("1")},
	}); !errors.Is(err, context.Canceled) {
		t.Fatalf("已取消 context 预期返回 context.Canceled，实际=%v", err)
	}

	// 构造中途第二个文件写入失败：验证第一个已写入文件被自动清理、原有 keep.txt 完好、且未注册 allowRevealPath
	callIdx := 0
	var firstTempPath string
	_, _, midErr := ctrl.saveAttachmentsIntoDirWithWriter(context.Background(), failDir, []server.HostAttachmentFile{
		{Filename: "part1.pdf", Data: []byte("PART-1")},
		{Filename: "part2.pdf", Data: []byte("PART-2")},
	}, func(dir, name string, data []byte) (string, error) {
		callIdx++
		if callIdx == 1 {
			p, wErr := writeUniqueAttachmentFile(dir, name, data)
			firstTempPath = p
			return p, wErr
		}
		return "", errors.New("disk full")
	})
	if midErr == nil || !strings.Contains(midErr.Error(), "disk full") {
		t.Fatalf("中途写入失败预期返回错误，实际=%v", midErr)
	}
	if firstTempPath == "" {
		t.Fatal("首个文件预期先真实落盘")
	}
	if _, statErr := os.Stat(firstTempPath); !os.IsNotExist(statErr) {
		t.Fatalf("中途失败后必须清理已写入半成品文件 %q，statErr=%v", firstTempPath, statErr)
	}
	ctrl.mu.RLock()
	midAllowed := ctrl.isAllowedSavedPathLocked(cleanAbsPath(firstTempPath))
	ctrl.mu.RUnlock()
	if midAllowed {
		t.Fatalf("中途失败时绝不能将已清理文件注册进 allowRevealPath: %q", firstTempPath)
	}

	// 验证正常全部写入成功后才注册 allowRevealPath(firstSaved)
	okDir := filepath.Join(tmp, "ok-dir")
	if err := os.MkdirAll(okDir, 0o755); err != nil {
		t.Fatal(err)
	}
	firstPath, count, err := ctrl.saveAttachmentsIntoDir(context.Background(), okDir, []server.HostAttachmentFile{
		{Filename: "first.pdf", Data: []byte("PDF-1")},
		{Filename: "CON.txt", Data: []byte("RESERVED-2")},
	})
	if err != nil || count != 2 {
		t.Fatalf("正常批量写入目录失败: count=%d err=%v", count, err)
	}
	if filepath.Base(firstPath) != "first.pdf" {
		t.Fatalf("firstSaved 异常: %q", firstPath)
	}
	if _, err := os.Stat(filepath.Join(okDir, "_CON.txt")); err != nil {
		t.Fatalf("保留名文件应落盘为 _CON.txt: %v", err)
	}
	// 验证已登记 allowRevealPath
	ctrl.mu.RLock()
	allowed := ctrl.isAllowedSavedPathLocked(cleanAbsPath(firstPath))
	ctrl.mu.RUnlock()
	if !allowed {
		t.Fatalf("全部写入成功后应将 firstSaved 注册进 allowRevealPath: %q", firstPath)
	}

	// 验证只读目录写入失败不注册 allowRevealPath（非 root 下生效）
	if os.Geteuid() != 0 {
		roDir := filepath.Join(tmp, "ro-dir")
		if err := os.MkdirAll(roDir, 0o555); err != nil {
			t.Fatal(err)
		}
		defer os.Chmod(roDir, 0o755)
		_, _, roErr := ctrl.saveAttachmentsIntoDir(context.Background(), roDir, []server.HostAttachmentFile{
			{Filename: "denied.txt", Data: []byte("NO")},
		})
		if roErr == nil {
			t.Fatal("只读目录写入应失败")
		}
		ctrl.mu.RLock()
		roAllowed := ctrl.isAllowedSavedPathLocked(cleanAbsPath(filepath.Join(roDir, "denied.txt")))
		ctrl.mu.RUnlock()
		if roAllowed {
			t.Fatal("写入失败时绝不能注册 allowRevealPath")
		}
	}
	// 原有文件完好无损
	if raw, err := os.ReadFile(preExisting); err != nil || string(raw) != "KEEP" {
		t.Fatalf("目录原有文件不应受影响: %q err=%v", string(raw), err)
	}
}

func TestMacOSBuildScriptAllowsWebContentHTTPImages(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "scripts", "build-desktop-macos.sh"))
	if err != nil {
		t.Fatalf("读取 macOS 构建脚本失败: %v", err)
	}
	script := string(raw)

	const atsKey = "<key>NSAppTransportSecurity</key>"
	start := strings.Index(script, atsKey)
	if start < 0 {
		t.Fatalf("构建脚本缺少 %s", atsKey)
	}
	rest := script[start+len(atsKey):]
	dictStart := strings.Index(rest, "<dict>")
	dictEnd := strings.Index(rest, "</dict>")
	if dictStart < 0 || dictEnd < 0 || dictEnd < dictStart {
		t.Fatalf("NSAppTransportSecurity 缺少有效的 <dict> 段")
	}
	section := rest[dictStart : dictEnd+len("</dict>")]

	idxLocal := strings.Index(section, "<key>NSAllowsLocalNetworking</key>")
	if idxLocal < 0 {
		t.Fatalf("NSAppTransportSecurity 缺少 NSAllowsLocalNetworking")
	}
	afterLocal := section[idxLocal+len("<key>NSAllowsLocalNetworking</key>"):]
	if !strings.HasPrefix(strings.TrimSpace(afterLocal), "<true/>") {
		t.Fatalf("NSAllowsLocalNetworking 后必须紧跟 <true/>")
	}

	idxWeb := strings.Index(section, "<key>NSAllowsArbitraryLoadsInWebContent</key>")
	if idxWeb < 0 {
		t.Fatalf("NSAppTransportSecurity 缺少 NSAllowsArbitraryLoadsInWebContent")
	}
	afterWeb := section[idxWeb+len("<key>NSAllowsArbitraryLoadsInWebContent</key>"):]
	if !strings.HasPrefix(strings.TrimSpace(afterWeb), "<true/>") {
		t.Fatalf("NSAllowsArbitraryLoadsInWebContent 后必须紧跟 <true/>")
	}

	if strings.Contains(section, "<key>NSAllowsArbitraryLoads</key>") {
		t.Fatalf("NSAppTransportSecurity 不得包含 NSAllowsArbitraryLoads")
	}
}

func TestRequestGracefulQuitStopsBackendBeforeWailsQuitAndGuardsHungQuit(t *testing.T) {
	dir := t.TempDir()
	paths := DesktopPaths{
		ConfigFile:     filepath.Join(dir, "desktop.json"),
		DefaultDataDir: dir,
	}
	ctrl := newDesktopController(paths, dir)
	ctrl.cfg.LocalPort = 0

	// 1. 启动真实内置后端，验证 requestGracefulQuit 在触发 quitAppFn 前已先完成停机，
	//    使 Wails OnShutdown 阶段命中 0ms 快路径而绝不阻塞 Windows UI 主线程。
	if err := ctrl.startInProcessBackend(0, dir, false); err != nil {
		t.Fatalf("启动内置后端失败: %v", err)
	}
	if !ctrl.hasActiveBackend() {
		t.Fatal("启动内置后端后 hasActiveBackend 应为 true")
	}

	var activeDuringQuit atomic.Bool
	quitCalled := make(chan struct{}, 1)
	ctrl.quitAppFn = func() {
		activeDuringQuit.Store(ctrl.hasActiveBackend())
		// 模拟 OnShutdown 再次触发 stopBackendBounded 应瞬时返回
		start := time.Now()
		ctrl.stopBackendBounded(2500 * time.Millisecond)
		if time.Since(start) > 200*time.Millisecond {
			t.Errorf("后端已提前停机，OnShutdown 快路径耗时过长: %v", time.Since(start))
		}
		quitCalled <- struct{}{}
	}
	var forceExitCalls atomic.Int32
	ctrl.forceExitFn = func(int) {
		forceExitCalls.Add(1)
	}

	ctrl.requestGracefulQuit(0, 3*time.Second, 500*time.Millisecond)

	select {
	case <-quitCalled:
	case <-time.After(4 * time.Second):
		t.Fatal("requestGracefulQuit 未在预期时间内调用 quitAppFn")
	}
	if activeDuringQuit.Load() {
		t.Fatal("调用 Wails Quit 时后端必须已完成停机，避免 UI 线程同步等待停机卡死")
	}
	if forceExitCalls.Load() != 0 {
		t.Fatalf("正常退出不应触发硬退出看门狗，实际=%d", forceExitCalls.Load())
	}

	// 退出态下 DispatchDesktopNotify 必须短路，避免再向 UI 线程派发 InvokeSync
	var notifySent atomic.Int32
	ctrl.notifyBackendOverride = &stubNotifyBackend{onSend: func() { notifySent.Add(1) }}
	ctrl.DispatchDesktopNotify(notify.DesktopNotifyPayload{Title: "should-skip", OTPCode: "123456"})
	if notifySent.Load() != 0 {
		t.Fatal("quitting 状态下的 DispatchDesktopNotify 必须短路跳过")
	}

	// 2. 验证当 Wails Quit() 底层卸载卡住时，硬退出看门狗按时触发 forceExitFn(0)
	ctrlHung := newDesktopController(paths, dir)
	blockCh := make(chan struct{})
	defer close(blockCh)
	exitCodeCh := make(chan int, 1)
	ctrlHung.quitAppFn = func() { <-blockCh }
	ctrlHung.forceExitFn = func(code int) { exitCodeCh <- code }

	ctrlHung.requestGracefulQuit(0, 500*time.Millisecond, 80*time.Millisecond)
	select {
	case code := <-exitCodeCh:
		if code != 0 {
			t.Fatalf("兜底退出码应为 0，实际=%d", code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("当 Wails Quit 卡住时硬退出看门狗未触发")
	}
}

func TestRequestGracefulQuitHidesWindowOnDelayedUpdateAndGuardsPostQuitHang(t *testing.T) {
	dir := t.TempDir()
	paths := DesktopPaths{
		ConfigFile:     filepath.Join(dir, "desktop.json"),
		DefaultDataDir: dir,
	}

	// 1. 验证 delay > 0（自动更新重启）在停机前会先有界隐藏主窗；
	//    且当 Wails Quit() 像 Windows 一样投递 WM_QUIT 立即返回后，若主循环仍未结束，
	//    收尾看门狗会按时触发 forceExitFn(0)，杜绝「未响应」灰窗滞留阻塞更新替换。
	ctrl := newDesktopController(paths, dir)
	ctrl.mainWin = &application.WebviewWindow{}
	ctrl.postQuitForceExitOverride = 60 * time.Millisecond

	var hideCalls atomic.Int32
	ctrl.hideWinFn = func(_ *application.WebviewWindow) {
		hideCalls.Add(1)
	}
	quitCalled := make(chan struct{}, 1)
	ctrl.quitAppFn = func() {
		// 模拟 Windows Wails Quit() 投递 WM_QUIT 后立刻返回，但主消息循环/ExitProcess 滞留
		quitCalled <- struct{}{}
	}
	exitCodeCh := make(chan int, 1)
	ctrl.forceExitFn = func(code int) {
		exitCodeCh <- code
	}

	ctrl.requestGracefulQuit(25*time.Millisecond, 500*time.Millisecond, 500*time.Millisecond)

	select {
	case <-quitCalled:
	case <-time.After(2 * time.Second):
		t.Fatal("延迟退出未触发 quitAppFn")
	}
	if hideCalls.Load() != 1 {
		t.Fatalf("自动更新延迟退出时必须在停机前隐藏主窗一次，实际=%d", hideCalls.Load())
	}
	select {
	case code := <-exitCodeCh:
		if code != 0 {
			t.Fatalf("Quit 返回后滞留兜底退出码应为 0，实际=%d", code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("当 Wails Quit() 立即返回但进程滞留时，收尾硬退出看门狗未触发")
	}

	// 2. 验证即使 hideWinFn 阻塞卡死，hideWindowBounded 也能在有界超时内放行，绝不阻塞退出流程
	ctrlBlockedHide := newDesktopController(paths, dir)
	ctrlBlockedHide.mainWin = &application.WebviewWindow{}
	hideBlockCh := make(chan struct{})
	defer close(hideBlockCh)
	ctrlBlockedHide.hideWinFn = func(_ *application.WebviewWindow) {
		<-hideBlockCh
	}
	start := time.Now()
	ctrlBlockedHide.hideWindowBounded(ctrlBlockedHide.mainWin, 40*time.Millisecond)
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("hideWindowBounded 超时放行过慢: %v", elapsed)
	}
}

type stubNotifyBackend struct {
	onSend func()
}

func (s *stubNotifyBackend) CheckNotificationAuthorization() (bool, error)   { return true, nil }
func (s *stubNotifyBackend) RequestNotificationAuthorization() (bool, error) { return true, nil }
func (s *stubNotifyBackend) SendNotification(_ notifications.NotificationOptions) error {
	if s.onSend != nil {
		s.onSend()
	}
	return nil
}

func TestWindowsNSISScriptAvoidsProcessTreeSelfKill(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("build", "windows", "maillite.nsi"))
	if err != nil {
		t.Fatalf("读取 Windows NSIS 脚本失败: %v", err)
	}
	script := string(raw)
	if strings.Contains(script, "taskkill /F /T") {
		t.Fatal("NSIS 脚本严禁使用 taskkill /F /T，否则旧版直接拉起安装包时会误杀安装程序自身")
	}
	if !strings.Contains(script, `taskkill /F /IM "${EXEC_NAME}"`) {
		t.Fatal("NSIS 脚本应使用仅针对主进程的 taskkill /F /IM \"${EXEC_NAME}\"")
	}
	if !strings.Contains(script, `Rename "$INSTDIR\${EXEC_NAME}" "$INSTDIR\${EXEC_NAME}.old"`) {
		t.Fatal("NSIS 脚本覆盖前应先 Rename 旧二进制腾位防止 Windows 映像锁写失败")
	}
}

func TestWindowVisibilityDedupAndBroadcast(t *testing.T) {
	// 1. 验证生产路径对后端 404 的静默兼容（不 panic、不阻塞，正常发出 POST 请求）
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/system/power-mode" {
			hits.Add(1)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	tmp := t.TempDir()
	prodCtrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "prod.json")}, tmp)
	prodCtrl.backendBaseURL = srv.URL
	t.Cleanup(prodCtrl.markQuitting)

	prodCtrl.onWindowVisibilityChanged(false)
	prodCtrl.onWindowVisibilityChanged(true)
	deadline := time.Now().Add(2 * time.Second)
	for hits.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := hits.Load(); got != 2 {
		t.Fatalf("生产电源模式通知应向后端发送 background/foreground 请求，实际命中次数=%d", got)
	}
	prodCtrl.markQuitting()

	// 2. 验证注入钩子下的去重与 foreground/background 事件广播
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "hook.json")}, tmp)
	ctrl.cfg.CloseAction = closeActionHide
	t.Cleanup(ctrl.markQuitting)

	var mu sync.Mutex
	var visEvents []bool
	var modes []string
	ctrl.emitVisibilityFn = func(visible bool) {
		mu.Lock()
		visEvents = append(visEvents, visible)
		mu.Unlock()
	}
	ctrl.powerModeNotifyFn = func(mode string) {
		mu.Lock()
		modes = append(modes, mode)
		mu.Unlock()
	}

	// 并发读写下草稿标记，检验 c.mu 保护无竞态
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				ctrl.SetHasUnsavedDraft((i+j)%2 == 0)
				_ = ctrl.HasUnsavedDraft()
			}
		}(i)
	}
	wg.Wait()
	ctrl.SetHasUnsavedDraft(false)

	// 初始状态 windowVisible=false 但 windowVisibilityKnown=false，首次 false 仍需广播一次
	ctrl.onWindowVisibilityChanged(false)
	ctrl.onWindowVisibilityChanged(false)
	ctrl.onWindowVisibilityChanged(false)
	ctrl.onWindowVisibilityChanged(true)
	ctrl.onWindowVisibilityChanged(true)
	ctrl.onWindowVisibilityChanged(false)
	ctrl.onWindowVisibilityChanged(false)

	mu.Lock()
	gotVis := append([]bool(nil), visEvents...)
	gotModes := append([]string(nil), modes...)
	mu.Unlock()

	wantVis := []bool{false, true, false}
	if len(gotVis) != len(wantVis) {
		t.Fatalf("可见性事件去重失败: got=%v want=%v", gotVis, wantVis)
	}
	for i := range wantVis {
		if gotVis[i] != wantVis[i] {
			t.Fatalf("可见性事件序列不匹配: got=%v want=%v", gotVis, wantVis)
		}
	}
	wantModes := []string{"background", "foreground", "background"}
	if len(gotModes) != len(wantModes) {
		t.Fatalf("电源模式通知去重失败: got=%v want=%v", gotModes, wantModes)
	}
	for i := range wantModes {
		if gotModes[i] != wantModes[i] {
			t.Fatalf("电源模式通知序列不匹配: got=%v want=%v", gotModes, wantModes)
		}
	}
}

func TestIdleReleaseTimerDestroysWebviewWhenHiddenWithoutDraft(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.cfg.CloseAction = closeActionHide
	ctrl.cfg.IdleReleaseMinutes = 5
	ctrl.idleReleaseDurationOverride = 60 * time.Millisecond
	ctrl.freeOSMemoryDelayOverride = 5 * time.Second // 隔离后台 2s FreeOSMemory 定时器干扰
	t.Cleanup(ctrl.markQuitting)

	var releases atomic.Int32
	var frees atomic.Int32
	ctrl.releaseMainWindowFn = func() bool {
		releases.Add(1)
		return true
	}
	ctrl.freeOSMemoryFn = func() {
		frees.Add(1)
	}

	ctrl.onWindowVisibilityChanged(false)
	deadline := time.Now().Add(2 * time.Second)
	for (releases.Load() < 1 || frees.Load() < 1) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if releases.Load() != 1 {
		t.Fatalf("hide 模式隐藏到期应触发一次 WebView 释放，实际 releases=%d", releases.Load())
	}
	if frees.Load() < 1 {
		t.Fatalf("WebView 释放成功后应触发 FreeOSMemory，实际 frees=%d", frees.Load())
	}

	// 验证 IdleReleaseMinutes <= 0 时禁用自动释放定时器
	for _, disabledVal := range []int{0, -3} {
		ctrlDisabled := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "disabled.json")}, tmp)
		ctrlDisabled.cfg.CloseAction = closeActionHide
		ctrlDisabled.cfg.IdleReleaseMinutes = disabledVal
		ctrlDisabled.freeOSMemoryDelayOverride = 5 * time.Second
		var disabledReleases atomic.Int32
		ctrlDisabled.releaseMainWindowFn = func() bool {
			disabledReleases.Add(1)
			return true
		}
		ctrlDisabled.onWindowVisibilityChanged(false)
		ctrlDisabled.mu.RLock()
		timer := ctrlDisabled.idleReleaseTimer
		ctrlDisabled.mu.RUnlock()
		if timer != nil {
			t.Fatalf("IdleReleaseMinutes=%d 时不应启动 idleReleaseTimer", disabledVal)
		}
		time.Sleep(100 * time.Millisecond)
		ctrlDisabled.markQuitting()
		if disabledReleases.Load() != 0 {
			t.Fatalf("IdleReleaseMinutes=%d 禁用时不应触发释放，实际=%d", disabledVal, disabledReleases.Load())
		}
	}
}

func TestIdleReleaseTimerSkipsWhenUnsavedDraftPresent(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.cfg.CloseAction = closeActionHide
	ctrl.idleReleaseDurationOverride = 50 * time.Millisecond
	ctrl.freeOSMemoryDelayOverride = 5 * time.Second
	t.Cleanup(ctrl.markQuitting)

	var releases atomic.Int32
	ctrl.releaseMainWindowFn = func() bool {
		releases.Add(1)
		return true
	}

	ctrl.SetHasUnsavedDraft(true)
	if !ctrl.HasUnsavedDraft() {
		t.Fatal("SetHasUnsavedDraft(true) 后 HasUnsavedDraft() 应返回 true")
	}

	ctrl.onWindowVisibilityChanged(false)
	time.Sleep(200 * time.Millisecond)

	if got := releases.Load(); got != 0 {
		t.Fatalf("存在未保存草稿时必须跳过 WebView 释放，实际触发 %d 次", got)
	}
	ctrl.mu.RLock()
	timer := ctrl.idleReleaseTimer
	ctrl.mu.RUnlock()
	if timer != nil {
		t.Fatal("跳过本次空闲释放后应清空 idleReleaseTimer 引用")
	}
}

func TestIdleReleaseTimerCancelledWhenWindowShownAgain(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.cfg.CloseAction = closeActionHide
	ctrl.idleReleaseDurationOverride = 200 * time.Millisecond
	ctrl.freeOSMemoryDelayOverride = 5 * time.Second

	var releases atomic.Int32
	ctrl.releaseMainWindowFn = func() bool {
		releases.Add(1)
		return true
	}

	ctrl.onWindowVisibilityChanged(false)
	ctrl.mu.RLock()
	scheduled := ctrl.idleReleaseTimer != nil
	ctrl.mu.RUnlock()
	if !scheduled {
		t.Fatal("窗口隐藏后应成功调度空闲释放定时器")
	}

	time.Sleep(40 * time.Millisecond)
	ctrl.onWindowVisibilityChanged(true)
	ctrl.mu.RLock()
	cancelled := ctrl.idleReleaseTimer == nil
	ctrl.mu.RUnlock()
	if !cancelled {
		t.Fatal("窗口恢复可见后应立即取消空闲释放定时器")
	}

	time.Sleep(260 * time.Millisecond)
	if got := releases.Load(); got != 0 {
		t.Fatalf("恢复可见后原定时器不应再触发释放，实际触发 %d 次", got)
	}

	// 再次隐藏后退出应用：markQuitting 必须取消所有挂起定时器
	ctrl.onWindowVisibilityChanged(false)
	ctrl.markQuitting()
	ctrl.mu.RLock()
	idleNil := ctrl.idleReleaseTimer == nil
	freeNil := ctrl.freeOSMemTimer == nil
	ctrl.mu.RUnlock()
	if !idleNil || !freeNil {
		t.Fatalf("markQuitting 后所有定时器均应停止并置 nil: idleNil=%v freeNil=%v", idleNil, freeNil)
	}
	time.Sleep(250 * time.Millisecond)
	if got := releases.Load(); got != 0 {
		t.Fatalf("markQuitting 后不应触发释放，实际触发 %d 次", got)
	}
}

func TestLastRoutePersistenceAndRuntimeMemoryDefaults(t *testing.T) {
	tmp := t.TempDir()
	paths := DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json"), DefaultDataDir: tmp}
	ctrl := newDesktopController(paths, tmp)

	if def := defaultDesktopConfig(); def.IdleReleaseMinutes != 5 {
		t.Fatalf("默认 IdleReleaseMinutes 应为 5，实际=%d", def.IdleReleaseMinutes)
	}
	if ctrl.cfg.IdleReleaseMinutes != 5 {
		t.Fatalf("新控制器默认 IdleReleaseMinutes 应为 5，实际=%d", ctrl.cfg.IdleReleaseMinutes)
	}

	ctrl.SetLastRoute("  /tg?thread=123  ")
	if got := ctrl.LastRoute(); got != "/tg?thread=123" {
		t.Fatalf("LastRoute() 规范化不符: got=%q want=%q", got, "/tg?thread=123")
	}
	if disk := loadDesktopConfig(paths); disk.LastRoute != "/tg?thread=123" {
		t.Fatalf("LastRoute 未持久化到磁盘: got=%q", disk.LastRoute)
	}

	// 非法路由（非 / 开头或 // 协议相对地址）应被拒绝且不影响原内存值
	for _, bad := range []string{"", "   ", "//evil.example", "https://evil.example", "tg"} {
		ctrl.SetLastRoute(bad)
		if got := ctrl.LastRoute(); got != "/tg?thread=123" {
			t.Fatalf("非法路由 %q 不应覆盖 LastRoute，当前=%q", bad, got)
		}
	}

	// IdleReleaseMinutes <= 0 必须原样持久化（不加 omitempty，不被 normalize 改回 5）
	for _, val := range []int{0, -5} {
		cfg := defaultDesktopConfig()
		cfg.IdleReleaseMinutes = val
		if err := saveDesktopConfig(paths, cfg); err != nil {
			t.Fatalf("保存 IdleReleaseMinutes=%d 失败: %v", val, err)
		}
		raw, err := os.ReadFile(paths.ConfigFile)
		if err != nil {
			t.Fatal(err)
		}
		var fields map[string]any
		if err := json.Unmarshal(raw, &fields); err != nil {
			t.Fatal(err)
		}
		if _, ok := fields["idle_release_minutes"]; !ok {
			t.Fatalf("持久化 JSON 必须显式包含 idle_release_minutes 字段（含 0）: %s", string(raw))
		}
		if loaded := loadDesktopConfig(paths); loaded.IdleReleaseMinutes != val {
			t.Fatalf("IdleReleaseMinutes=%d 持久化回读错误: got=%d", val, loaded.IdleReleaseMinutes)
		}
	}

	// 旧配置文件缺少该字段时保留默认值 5
	legacyJSON := `{"mode":"local","local_port":18888,"close_action":"hide","theme":"system","language":"zh"}`
	if err := os.WriteFile(paths.ConfigFile, []byte(legacyJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	if loaded := loadDesktopConfig(paths); loaded.IdleReleaseMinutes != 5 {
		t.Fatalf("旧配置缺少 idle_release_minutes 字段时应回退默认 5，实际=%d", loaded.IdleReleaseMinutes)
	}

	// configureDesktopRuntimeMemory：环境变量未设置时应用默认上限与 GOGC
	prevMem := debug.SetMemoryLimit(300 << 20)
	defer debug.SetMemoryLimit(prevMem)
	prevGC := debug.SetGCPercent(100)
	defer debug.SetGCPercent(prevGC)

	t.Setenv("GOMEMLIMIT", "")
	t.Setenv("GOGC", "")
	debug.SetMemoryLimit(300 << 20)
	debug.SetGCPercent(100)
	configureDesktopRuntimeMemory()
	if got := debug.SetMemoryLimit(-1); got != 192<<20 {
		t.Fatalf("未设置 GOMEMLIMIT 时应将内存上限设为 192MiB，实际=%d", got)
	}
	if got := debug.SetGCPercent(75); got != 75 {
		t.Fatalf("未设置 GOGC 时应将 GC 百分比设为 75，实际=%d", got)
	}

	// 用户显式设置环境变量时不得覆盖
	t.Setenv("GOMEMLIMIT", "256MiB")
	t.Setenv("GOGC", "120")
	debug.SetMemoryLimit(150 << 20)
	debug.SetGCPercent(90)
	configureDesktopRuntimeMemory()
	if got := debug.SetMemoryLimit(-1); got != 150<<20 {
		t.Fatalf("显式设置 GOMEMLIMIT 时不应覆盖运行时内存上限，实际=%d", got)
	}
	if got := debug.SetGCPercent(90); got != 90 {
		t.Fatalf("显式设置 GOGC 时不应覆盖 GC 百分比，实际=%d", got)
	}
}

// 「关闭即销毁 WebView」与「释放内存」共用的两阶段释放：先让页面卸载正文，再换成空白页，最后关闭窗口。
func TestBeginWebviewReleaseUnloadsFrontendThenBlanksPage(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.releaseStageDelayOverride = 10 * time.Millisecond
	ctrl.releaseBlankDelayOverride = 10 * time.Millisecond

	var mu sync.Mutex
	var steps []string
	ctrl.execJSFn = func(_ *application.WebviewWindow, js string) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case strings.Contains(js, "release_memory"):
			steps = append(steps, "unload")
		case strings.Contains(js, "replaceChildren"):
			steps = append(steps, "strip")
		default:
			t.Errorf("释放流程注入了未预期的脚本，实际=%s", js)
		}
	}
	ctrl.setURLFn = func(_ *application.WebviewWindow, content string) {
		mu.Lock()
		defer mu.Unlock()
		if content != blankWindowURL {
			t.Errorf("释放流程应把页面换成空白页，实际=%s", content)
		}
		steps = append(steps, "blank")
	}

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.mu.Unlock()
	done := make(chan struct{})
	ctrl.beginWebviewRelease(win, "close", func() {
		mu.Lock()
		steps = append(steps, "close")
		mu.Unlock()
		close(done)
	})

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("两阶段释放未在预期时间内完成")
	}

	mu.Lock()
	defer mu.Unlock()
	if got := strings.Join(steps, ","); got != "unload,strip,blank,close" {
		t.Fatalf("释放顺序应为 unload→strip→blank→close，实际=%s", got)
	}
}

// 菜单「释放内存」：通知页面释放正文与缓存，随后触发一次 Go 堆回收，且不重新加载界面。
func TestReleaseMainWindowMemoryNowEmitsReleaseAndFreesHeap(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.mainWin = &application.WebviewWindow{}
	ctrl.releaseFreeDelayOverride = 10 * time.Millisecond
	t.Cleanup(ctrl.markQuitting)

	var emits atomic.Int32
	var frees atomic.Int32
	ctrl.emitMemoryReleaseFn = func() { emits.Add(1) }
	ctrl.freeOSMemoryFn = func() { frees.Add(1) }

	ctrl.releaseMainWindowMemoryNow()
	deadline := time.Now().Add(2 * time.Second)
	for frees.Load() < 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if emits.Load() != 1 {
		t.Fatalf("释放内存应向前端广播一次 release_memory，实际=%d", emits.Load())
	}
	if frees.Load() != 1 {
		t.Fatalf("释放内存应触发一次 Go 堆回收，实际=%d", frees.Load())
	}
}

// 没有主窗口时（仅托盘驻留）也应完成一次堆回收，不得因缺少窗口而跳过。
func TestReleaseMainWindowMemoryNowWithoutWindowStillFrees(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.releaseFreeDelayOverride = 10 * time.Millisecond
	t.Cleanup(ctrl.markQuitting)

	var frees atomic.Int32
	ctrl.freeOSMemoryFn = func() { frees.Add(1) }

	ctrl.releaseMainWindowMemoryNow()
	deadline := time.Now().Add(2 * time.Second)
	for frees.Load() < 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if frees.Load() != 1 {
		t.Fatalf("无窗口时也应触发一次 Go 堆回收，实际=%d", frees.Load())
	}
}

func TestUnloadMainWindowToReuseKeepsWindowForReload(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.releaseStageDelayOverride = 5 * time.Millisecond
	ctrl.releaseBlankDelayOverride = 5 * time.Millisecond

	var mu sync.Mutex
	var steps []string
	ctrl.hideWinFn = func(_ *application.WebviewWindow) {
		mu.Lock()
		defer mu.Unlock()
		steps = append(steps, "hide")
	}
	ctrl.execJSFn = func(_ *application.WebviewWindow, js string) {
		mu.Lock()
		defer mu.Unlock()
		if strings.Contains(js, "release_memory") {
			steps = append(steps, "release")
		}
	}
	ctrl.setURLFn = func(_ *application.WebviewWindow, target string) {
		mu.Lock()
		defer mu.Unlock()
		if target == blankWindowURL {
			steps = append(steps, "blank")
		}
	}

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.closingAfterRelease = win
	ctrl.mu.Unlock()
	ctrl.unloadMainWindowToReuse(win, "close")

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		ctrl.mu.RLock()
		finished := ctrl.mainWinBlank && ctrl.closingAfterRelease == nil
		ctrl.mu.RUnlock()
		if finished {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	ctrl.mu.Lock()
	kept := ctrl.mainWin == win
	blank := ctrl.mainWinBlank
	busy := ctrl.closingAfterRelease != nil
	ctrl.mu.Unlock()
	if !kept || !blank || busy {
		t.Fatalf("关闭后应保留窗口句柄并标记待重载：kept=%v blank=%v busy=%v", kept, blank, busy)
	}
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(steps, ",") != "hide,release,blank" {
		t.Fatalf("关闭释放应先立即隐藏窗口再释放正文并换空白页（防闪白），实际步骤=%s", strings.Join(steps, ","))
	}
}

func TestNormalizeHostResumeRouteAndEffectiveWindowRoute(t *testing.T) {
	defaultFallbackRoute := "/"
	if config.IsLite {
		defaultFallbackRoute = "/tg"
	}
	cases := []struct {
		in      string
		want    string
		wantOK  bool
		wantEff string
	}{
		{"/tg", "/tg", true, "/tg"},
		{"/tg?sender=no-reply%40accounts.google.com", "/tg?sender=no-reply%40accounts.google.com", true, "/tg"},
		{"/?ui=classic&message_id=123", "/?ui=classic&message_id=123", true, "/"},
		{"/?ui=classic&message_id=123#frag", "/?ui=classic&message_id=123", true, "/"},
		{"//evil.example.com/tg", "", false, defaultFallbackRoute},
		{"/admin?x=1", "", false, defaultFallbackRoute},
		{"/tg\nSet-Cookie:x", "", false, defaultFallbackRoute},
	}
	for _, tc := range cases {
		got, ok := normalizeHostResumeRoute(tc.in)
		if got != tc.want || ok != tc.wantOK {
			t.Fatalf("normalizeHostResumeRoute(%q)=(%q,%v)，期望(%q,%v)", tc.in, got, ok, tc.want, tc.wantOK)
		}
		if gotEff := effectiveWindowRoute(tc.in); gotEff != tc.wantEff {
			t.Fatalf("effectiveWindowRoute(%q)=%q，期望 %q", tc.in, gotEff, tc.wantEff)
		}
	}
	longRoute := "/tg?sender=" + strings.Repeat("a", 1100)
	if _, ok := normalizeHostResumeRoute(longRoute); ok {
		t.Fatal("超长恢复路由应被拒绝")
	}
}

func TestUpdateHostPrefsStoresFullResumeRoute(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctx := context.Background()

	full := "/tg?sender=no-reply%40accounts.google.com"
	if _, err := ctrl.UpdateHostPrefs(ctx, server.HostPrefsUpdate{Route: &full}); err != nil {
		t.Fatalf("UpdateHostPrefs 带参 /tg 路由失败: %v", err)
	}
	if got := ctrl.LastRoute(); got != full {
		t.Fatalf("LastRoute 应保留完整会话参数，实际=%q", got)
	}

	bad := "/admin?x=1"
	if _, err := ctrl.UpdateHostPrefs(ctx, server.HostPrefsUpdate{Route: &bad}); err != nil {
		t.Fatalf("非法路由返回错误但不应写入配置: %v", err)
	}
	if got := ctrl.LastRoute(); got != full {
		t.Fatalf("非法路由不得覆盖已有 LastRoute，实际=%q", got)
	}
}

func TestMainWindowTargetURLRestoresLastFullRoute(t *testing.T) {
	base := "http://127.0.0.1:18892"
	u, br := mainWindowTargetURL(base, "/tg?sender=apple%40apple.com", "")
	if u != "http://127.0.0.1:18892/tg?sender=apple%40apple.com" || br != "/tg" {
		t.Fatalf("无特定初始路由时应恢复完整会话地址，实际 targetURL=%q base=%q", u, br)
	}
	u, br = mainWindowTargetURL(base, "/tg?sender=apple%40apple.com", "/")
	if u != "http://127.0.0.1:18892/" || br != "/" {
		t.Fatalf("显式指定路由时应尊重显式目标，实际 targetURL=%q base=%q", u, br)
	}
	u, br = mainWindowTargetURL(base+"/", "//evil.example", "//evil.example")
	if strings.Contains(u, "evil.example") {
		t.Fatalf("非法双斜杠路由不得拼入目标地址，实际=%q", u)
	}
}

// 关窗释放的 580ms 窗口期内重开窗口：必须取消在途释放，旧定时器不得再清空或隐藏刚打开的窗口。
func TestReopenCancelsInFlightWebviewReleaseBeforeStage(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.releaseStageDelayOverride = 40 * time.Millisecond
	ctrl.releaseBlankDelayOverride = 40 * time.Millisecond
	ctrl.uiBaseURL = "http://127.0.0.1:18892"

	var mu sync.Mutex
	var steps []string
	record := func(step string) {
		mu.Lock()
		steps = append(steps, step)
		mu.Unlock()
	}
	ctrl.execJSFn = func(_ *application.WebviewWindow, js string) {
		switch {
		case strings.Contains(js, "release_memory"):
			record("release")
		case strings.Contains(js, "replaceChildren"):
			record("strip")
		}
	}
	ctrl.setURLFn = func(_ *application.WebviewWindow, target string) {
		record("url:" + target)
	}
	ctrl.showWinFn = func(_ *application.WebviewWindow) { record("show") }
	ctrl.hideWinFn = func(_ *application.WebviewWindow) { record("hide") }

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.closingAfterRelease = win
	ctrl.mu.Unlock()

	ctrl.unloadMainWindowToReuse(win, "close")
	// 180ms 尚未到点就重新打开窗口
	ctrl.ensureMainWindow("")
	time.Sleep(200 * time.Millisecond)

	mu.Lock()
	got := strings.Join(steps, ",")
	mu.Unlock()
	if got != "hide,release,show" {
		t.Fatalf("关闭时应先隐藏并发释放广播，重开后仅显示窗口且不得继续清页或二次隐藏，实际步骤=%s", got)
	}
	ctrl.mu.Lock()
	blank := ctrl.mainWinBlank
	busy := ctrl.closingAfterRelease != nil
	ctrl.mu.Unlock()
	if blank || busy {
		t.Fatalf("重开后应复位空白标记与释放繁忙态：blank=%v busy=%v", blank, busy)
	}
}

// 页面已被清空（180ms 阶段已执行）但尚未隐藏（400ms 阶段未到）时重开：应取消隐藏并按完整路由重新加载。
func TestReopenBetweenStageAndHideRestoresWindow(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.releaseStageDelayOverride = 20 * time.Millisecond
	ctrl.releaseBlankDelayOverride = 150 * time.Millisecond
	ctrl.uiBaseURL = "http://127.0.0.1:18892"
	ctrl.cfg.LastRoute = "/tg?sender=linnea.chen%40studio-nord.io"

	var mu sync.Mutex
	var steps []string
	record := func(step string) {
		mu.Lock()
		steps = append(steps, step)
		mu.Unlock()
	}
	ctrl.execJSFn = func(_ *application.WebviewWindow, js string) {
		switch {
		case strings.Contains(js, "release_memory"):
			record("release")
		case strings.Contains(js, "replaceChildren"):
			record("strip")
		}
	}
	ctrl.setURLFn = func(_ *application.WebviewWindow, target string) {
		record("url:" + target)
	}
	ctrl.showWinFn = func(_ *application.WebviewWindow) { record("show") }
	ctrl.hideWinFn = func(_ *application.WebviewWindow) { record("hide") }

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.idleReleasingWin = win
	ctrl.windowVisible = false
	ctrl.windowVisibilityKnown = true
	ctrl.mu.Unlock()

	ctrl.unloadMainWindowToReuse(win, "idle")
	if !waitForCondition(func() bool {
		ctrl.mu.RLock()
		defer ctrl.mu.RUnlock()
		return ctrl.mainWinBlank
	}, time.Second) {
		t.Fatal("清空 DOM 前应先把窗口标记为空白页")
	}

	// 隐藏定时器到点前重新打开窗口
	ctrl.ensureMainWindow("")
	time.Sleep(260 * time.Millisecond)

	mu.Lock()
	got := strings.Join(steps, ",")
	mu.Unlock()
	if strings.Contains(got, "hide") {
		t.Fatalf("重开后旧定时器不得隐藏窗口，实际步骤=%s", got)
	}
	if !strings.Contains(got, "url:http://127.0.0.1:18892/tg?sender=linnea.chen%40studio-nord.io") {
		t.Fatalf("重开空白窗口应按最近路由整页重载，实际步骤=%s", got)
	}
	if !strings.HasSuffix(got, "show") {
		t.Fatalf("重开窗口应以显示收尾，实际步骤=%s", got)
	}
	ctrl.mu.Lock()
	blank := ctrl.mainWinBlank
	busy := ctrl.idleReleasingWin != nil
	visible := ctrl.windowVisible
	ctrl.mu.Unlock()
	if blank || busy || !visible {
		t.Fatalf("重开后状态应恢复为可见且非释放中：blank=%v busy=%v visible=%v", blank, busy, visible)
	}
}

// 窗口已卸载成空白页时点击普通新邮件通知：应按 ui=classic 目标地址整页重载并派发定位事件，而不是回到旧路由。
func TestNotificationClickFromBlankWindowLoadsClassicMessageRoute(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.uiBaseURL = "http://127.0.0.1:18892"
	ctrl.cfg.LastRoute = "/?ui=classic&message_id=3"

	var mu sync.Mutex
	var urls []string
	var jsLog []string
	ctrl.showWinFn = func(_ *application.WebviewWindow) {}
	ctrl.setURLFn = func(_ *application.WebviewWindow, target string) {
		mu.Lock()
		urls = append(urls, target)
		mu.Unlock()
	}
	ctrl.execJSFn = func(_ *application.WebviewWindow, js string) {
		mu.Lock()
		jsLog = append(jsLog, js)
		mu.Unlock()
	}

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.mainWinBlank = true
	ctrl.notifTargets["n-blank"] = notify.DesktopNotifyPayload{MessageID: 8, Title: "new mail"}
	ctrl.mu.Unlock()

	ctrl.handleNotificationClick("n-blank")

	ctrl.mu.RLock()
	blank := ctrl.mainWinBlank
	ctrl.mu.RUnlock()
	if blank {
		t.Fatal("重载后应清除空白页标记")
	}
	mu.Lock()
	gotURLs := append([]string(nil), urls...)
	mu.Unlock()
	wantURL := "http://127.0.0.1:18892/?ui=classic&message_id=8"
	if len(gotURLs) == 0 || gotURLs[len(gotURLs)-1] != wantURL {
		t.Fatalf("空白窗口通知点击应整页重载到 %q，实际=%v", wantURL, gotURLs)
	}
	if !waitForCondition(func() bool {
		mu.Lock()
		defer mu.Unlock()
		for _, js := range jsLog {
			if strings.Contains(js, "maillite:host-navigate") && strings.Contains(js, `"message_id":8`) {
				return true
			}
		}
		return false
	}, 2*time.Second) {
		t.Fatal("应派发携带 message_id 的宿主定位事件")
	}
}

// 休眠释放进行中点击普通新邮件通知：视作无可用窗口，按带参路由导航且取消在途释放。
func TestNotificationClickDuringIdleReleaseNavigatesWithRoute(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.uiBaseURL = "http://127.0.0.1:18892"
	ctrl.cfg.LastRoute = "/tg?sender=old%40example.com"
	ctrl.releaseStageDelayOverride = 30 * time.Millisecond
	ctrl.releaseBlankDelayOverride = 30 * time.Millisecond

	var mu sync.Mutex
	var jsLog []string
	ctrl.showWinFn = func(_ *application.WebviewWindow) {}
	ctrl.hideWinFn = func(_ *application.WebviewWindow) {}
	ctrl.setURLFn = func(_ *application.WebviewWindow, _ string) {}
	ctrl.execJSFn = func(_ *application.WebviewWindow, js string) {
		mu.Lock()
		jsLog = append(jsLog, js)
		mu.Unlock()
	}

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.idleReleasingWin = win
	ctrl.notifTargets["n-release"] = notify.DesktopNotifyPayload{SenderKey: "new@example.com", MessageID: 9}
	ctrl.mu.Unlock()

	ctrl.handleNotificationClick("n-release")
	time.Sleep(120 * time.Millisecond)

	mu.Lock()
	copied := append([]string(nil), jsLog...)
	mu.Unlock()
	joined := strings.Join(copied, "\n")
	if strings.Contains(joined, "replaceChildren") || strings.Contains(joined, "about:blank") {
		t.Fatalf("通知唤醒后不得继续执行释放清页，实际 JS=%s", joined)
	}
	routes := collectHostNavigateRoutes(copied)
	found := false
	for _, route := range routes {
		if route == "/tg?message_id=9&sender=new%40example.com" {
			found = true
		}
	}
	if !found {
		t.Fatalf("应通过带参路由直达新邮件所在会话，实际路由=%v JS=%s", routes, joined)
	}
	ctrl.mu.Lock()
	busy := ctrl.idleReleasingWin != nil
	ctrl.mu.Unlock()
	if busy {
		t.Fatal("通知唤醒应取消在途休眠释放")
	}
}

// 菜单/托盘按带参路由打开窗口：LastRoute 必须完整保留参数并落盘，不能截断成基础路由。
func TestOpenMainWindowAtRouteKeepsFullRouteAndPersists(t *testing.T) {
	tmp := t.TempDir()
	cfgFile := filepath.Join(tmp, "desktop.json")
	ctrl := newDesktopController(DesktopPaths{ConfigFile: cfgFile}, tmp)
	ctrl.uiBaseURL = "http://127.0.0.1:18892"
	ctrl.showWinFn = func(_ *application.WebviewWindow) {}
	ctrl.execJSFn = func(_ *application.WebviewWindow, _ string) {}

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.mu.Unlock()

	ctrl.openMainWindowAtRoute("/tg?chat=otp")
	if got := ctrl.LastRoute(); got != "/tg?chat=otp" {
		t.Fatalf("按带参路由打开后 LastRoute 不应被截断，实际=%q", got)
	}
	raw, err := os.ReadFile(cfgFile)
	if err != nil {
		t.Fatalf("应持久化桌面配置: %v", err)
	}
	var saved map[string]any
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatalf("解析桌面配置失败: %v", err)
	}
	if saved["last_route"] != "/tg?chat=otp" {
		t.Fatalf("落盘配置应保留完整带参路由，实际=%v", saved["last_route"])
	}
}

// WebContent 崩溃重载 / 切换后端后重载：必须按 LastRoute 恢复完整参数，而不是只回到基础地址。
func TestReloadMainWindowRestoresLastRouteParams(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.uiBaseURL = "http://127.0.0.1:18892"
	ctrl.cfg.LastRoute = "/tg?chat=otp"

	var mu sync.Mutex
	var urls []string
	ctrl.setURLFn = func(_ *application.WebviewWindow, target string) {
		mu.Lock()
		urls = append(urls, target)
		mu.Unlock()
	}
	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.mu.Unlock()

	ctrl.reloadMainWindowToCurrentBaseURL()

	mu.Lock()
	defer mu.Unlock()
	if len(urls) != 1 || urls[0] != "http://127.0.0.1:18892/tg?chat=otp" {
		t.Fatalf("重载应恢复 LastRoute 的完整参数，实际=%v", urls)
	}
}

// 空白窗口 + 最近路由为 TeleMail：普通新邮件通知应整页重载到带 sender/message_id 的 /tg 地址。
func TestNotificationClickFromBlankWindowBuildsTGInitRoute(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.uiBaseURL = "http://127.0.0.1:18892"
	ctrl.cfg.LastRoute = "/tg?sender=old%40example.com"

	var mu sync.Mutex
	var urls []string
	ctrl.showWinFn = func(_ *application.WebviewWindow) {}
	ctrl.setURLFn = func(_ *application.WebviewWindow, target string) {
		mu.Lock()
		urls = append(urls, target)
		mu.Unlock()
	}
	ctrl.execJSFn = func(_ *application.WebviewWindow, _ string) {}

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.mainWinBlank = true
	ctrl.notifTargets["n-tg"] = notify.DesktopNotifyPayload{SenderKey: "new@example.com", MessageID: 9}
	ctrl.mu.Unlock()

	ctrl.handleNotificationClick("n-tg")

	mu.Lock()
	defer mu.Unlock()
	want := "http://127.0.0.1:18892/tg?message_id=9&sender=new%40example.com"
	if len(urls) == 0 || urls[len(urls)-1] != want {
		t.Fatalf("空白窗口通知点击应整页重载到 %q，实际=%v", want, urls)
	}
}

// collectHostNavigateRoutes 从记录下来的注入脚本中解析 host-navigate 事件的 route 字段。
func collectHostNavigateRoutes(jsLog []string) []string {
	var routes []string
	for _, js := range jsLog {
		const marker = "{ detail: "
		idx := strings.Index(js, marker)
		if idx < 0 || !strings.Contains(js, "maillite:host-navigate") {
			continue
		}
		rest := js[idx+len(marker):]
		if end := strings.LastIndex(rest, " }));"); end >= 0 {
			rest = rest[:end]
		}
		var detail map[string]any
		if err := json.Unmarshal([]byte(rest), &detail); err != nil {
			continue
		}
		if r, ok := detail["route"].(string); ok {
			routes = append(routes, r)
		}
	}
	return routes
}

// 系统原生唤醒（Windows/Linux 任务栏恢复、Alt+Tab / Cmd+Tab）触发 WindowShow/WindowRestore/WindowFocus 时：
// 若窗口已休眠卸载成空白页，必须自动按 LastRoute 重载并取消任何在途释放，防止三端白屏。
func TestHandleMainWindowShownReloadsBlankAndCancelsRelease(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.uiBaseURL = "http://127.0.0.1:18892"
	ctrl.cfg.LastRoute = "/tg?sender=linnea.chen%40studio-nord.io"

	var reloadedURLs []string
	ctrl.setURLFn = func(_ *application.WebviewWindow, u string) {
		reloadedURLs = append(reloadedURLs, u)
	}
	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.mainWinBlank = true
	ctrl.idleReleasingWin = win
	ctrl.mu.Unlock()

	ctrl.handleMainWindowShown(win)

	if len(reloadedURLs) != 1 || reloadedURLs[0] != "http://127.0.0.1:18892/tg?sender=linnea.chen%40studio-nord.io" {
		t.Fatalf("系统原生唤醒空白窗口应自动按 LastRoute 重载，实际=%v", reloadedURLs)
	}
	ctrl.mu.RLock()
	stillBlank := ctrl.mainWinBlank
	stillIdleReleasing := ctrl.idleReleasingWin != nil
	ctrl.mu.RUnlock()
	if stillBlank || stillIdleReleasing {
		t.Fatalf("原生唤醒后应清除空白标记并取消在途释放，stillBlank=%v stillIdleReleasing=%v", stillBlank, stillIdleReleasing)
	}

	// 再次收到 WindowFocus 时（已非空白）不得重复重载
	ctrl.handleMainWindowShown(win)
	if len(reloadedURLs) != 1 {
		t.Fatalf("非空白窗口再次聚焦不应重复 SetURL，实际=%v", reloadedURLs)
	}
}

// 点击关闭按钮后窗口已隐藏或正处于关窗释放期时，滞后到达的 WindowFocus/WindowShow 不得误判为唤醒重载。
func TestHandleMainWindowShownIgnoresHiddenOrClosingWindow(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.uiBaseURL = "http://127.0.0.1:18892"
	ctrl.cfg.LastRoute = "/tg"

	var reloadedURLs []string
	ctrl.setURLFn = func(_ *application.WebviewWindow, u string) {
		reloadedURLs = append(reloadedURLs, u)
	}
	visible := false
	ctrl.isWinVisibleFn = func(_ *application.WebviewWindow) bool { return visible }

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.mainWinBlank = true
	ctrl.closingAfterRelease = win
	ctrl.mu.Unlock()

	// 1. 窗口已隐藏时，滞后的聚焦/显示事件必须被忽略
	ctrl.handleMainWindowShown(win)
	if len(reloadedURLs) != 0 {
		t.Fatalf("隐藏态收到滞后显示事件不得重载页面，实际=%v", reloadedURLs)
	}
	ctrl.mu.RLock()
	stillBlank := ctrl.mainWinBlank
	stillClosing := ctrl.closingAfterRelease == win
	ctrl.mu.RUnlock()
	if !stillBlank || !stillClosing {
		t.Fatalf("隐藏态滞后事件不得清除空白或关窗释放标记：blank=%v closing=%v", stillBlank, stillClosing)
	}

	// 2. 即使可见性回调尚未刷新，关窗释放进行中也不得被原生事件抢断重载
	visible = true
	ctrl.handleMainWindowShown(win)
	if len(reloadedURLs) != 0 {
		t.Fatalf("关窗释放期收到滞后原生事件不得重载页面，实际=%v", reloadedURLs)
	}
}

// Windows 最小化窗口仍带 WS_VISIBLE（IsVisible 返回 true）：
// 最小化态收到滞后 WindowShow/WindowFocus 不得误判唤醒；真正从任务栏还原为非最小化态时应放行重载并取消空闲释放。
func TestHandleMainWindowShownIgnoresMinimisedWindowAndReloadsOnRestore(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	ctrl.uiBaseURL = "http://127.0.0.1:18892"
	ctrl.cfg.LastRoute = "/tg"

	var reloadedURLs []string
	ctrl.setURLFn = func(_ *application.WebviewWindow, u string) {
		reloadedURLs = append(reloadedURLs, u)
	}
	minimised := true
	ctrl.isWinVisibleFn = func(_ *application.WebviewWindow) bool { return true }
	ctrl.isWinMinimisedFn = func(_ *application.WebviewWindow) bool { return minimised }

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.mainWinBlank = true
	ctrl.idleReleasingWin = win
	ctrl.mu.Unlock()

	// 1. 最小化态：即使窗口可见也不得当作原生唤醒
	ctrl.handleMainWindowShown(win)
	if len(reloadedURLs) != 0 {
		t.Fatalf("最小化窗口收到滞后显示事件不得重载页面，实际=%v", reloadedURLs)
	}
	ctrl.mu.RLock()
	stillBlank := ctrl.mainWinBlank
	stillIdleReleasing := ctrl.idleReleasingWin == win
	ctrl.mu.RUnlock()
	if !stillBlank || !stillIdleReleasing {
		t.Fatalf("最小化态滞后事件不得清除空白或空闲释放标记：blank=%v idleReleasing=%v", stillBlank, stillIdleReleasing)
	}

	// 2. 用户从任务栏真实还原（非最小化且可见）：应放行重载并取消空闲释放
	minimised = false
	ctrl.handleMainWindowShown(win)
	if len(reloadedURLs) != 1 || reloadedURLs[0] != "http://127.0.0.1:18892/tg" {
		t.Fatalf("从最小化真实还原空白窗口应重载回目标地址，实际=%v", reloadedURLs)
	}
	ctrl.mu.RLock()
	stillBlank = ctrl.mainWinBlank
	stillIdleReleasing = ctrl.idleReleasingWin != nil
	ctrl.mu.RUnlock()
	if stillBlank || stillIdleReleasing {
		t.Fatalf("真实还原后应清除空白与空闲释放标记：blank=%v idleReleasing=%v", stillBlank, stillIdleReleasing)
	}
}

// Windows 最小化到任务栏后点击托盘图标：最小化窗口仍报告可见，必须恢复窗口而不是调用 hideWindow。
func TestToggleMainWindowRestoresMinimisedWindowInsteadOfHiding(t *testing.T) {
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	t.Cleanup(ctrl.markQuitting)
	ctrl.emitVisibilityFn = func(bool) {}
	ctrl.powerModeNotifyFn = func(string) {}

	var mu sync.Mutex
	var steps []string
	record := func(step string) {
		mu.Lock()
		defer mu.Unlock()
		steps = append(steps, step)
	}
	visible := true
	minimised := true
	ctrl.isWinVisibleFn = func(_ *application.WebviewWindow) bool { return visible }
	ctrl.isWinMinimisedFn = func(_ *application.WebviewWindow) bool { return minimised }
	ctrl.unminimiseWinFn = func(_ *application.WebviewWindow) {
		record("unminimise")
		minimised = false
	}
	ctrl.showWinFn = func(_ *application.WebviewWindow) { record("show") }
	ctrl.hideWinFn = func(_ *application.WebviewWindow) { record("hide") }

	win := &application.WebviewWindow{}
	ctrl.mu.Lock()
	ctrl.mainWin = win
	ctrl.mu.Unlock()

	ctrl.toggleMainWindow()
	mu.Lock()
	first := strings.Join(steps, ",")
	mu.Unlock()
	if first != "unminimise,show" {
		t.Fatalf("最小化窗口点击托盘应先取消最小化再显示而非隐藏，实际步骤=%s", first)
	}
	ctrl.mu.RLock()
	vis := ctrl.windowVisible
	ctrl.mu.RUnlock()
	if !vis {
		t.Fatal("恢复最小化窗口后应标记为主窗口可见")
	}

	// 已恢复且非最小化时再次切换应正常隐藏
	visible = true
	minimised = false
	record("|")
	ctrl.toggleMainWindow()
	mu.Lock()
	second := strings.Join(steps, ",")
	mu.Unlock()
	if second != "unminimise,show,|,hide" {
		t.Fatalf("非最小化可见窗口再次切换应执行隐藏，实际步骤=%s", second)
	}
}

// 最小化窗口的坐标在 Windows 上为异常值（如 -32000），保存边界前必须提前跳过。
func TestSaveWindowBoundsSkipsMinimisedWindow(t *testing.T) {
	tmp := t.TempDir()
	cfgFile := filepath.Join(tmp, "desktop.json")
	ctrl := newDesktopController(DesktopPaths{ConfigFile: cfgFile}, tmp)
	preset := WindowBounds{X: 100, Y: 120, Width: 1280, Height: 800, HasPos: true}
	ctrl.cfg.Bounds = preset
	minimisedCalls := 0
	ctrl.isWinMinimisedFn = func(_ *application.WebviewWindow) bool {
		minimisedCalls++
		return true
	}

	win := &application.WebviewWindow{}
	ctrl.saveWindowBounds(win)

	if minimisedCalls != 1 {
		t.Fatalf("saveWindowBounds 应查询最小化状态并提前返回，查询次数=%d", minimisedCalls)
	}
	ctrl.mu.RLock()
	got := ctrl.cfg.Bounds
	ctrl.mu.RUnlock()
	if got != preset {
		t.Fatalf("最小化窗口不应覆盖已保存窗口边界，期望=%+v 实际=%+v", preset, got)
	}
	if _, err := os.Stat(cfgFile); !os.IsNotExist(err) {
		t.Fatalf("最小化窗口不应触发配置落盘，stat err=%v", err)
	}
}

func TestFullEditionIsolatesOnlyInDNDAndVerifyURL(t *testing.T) {
	if config.IsLite {
		t.Skip("仅在 Full (!lite) 版本验证 OnlyIn 功能隔离")
	}
	tmp := t.TempDir()
	ctrl := newDesktopController(DesktopPaths{ConfigFile: filepath.Join(tmp, "desktop.json")}, tmp)
	t.Cleanup(ctrl.markQuitting)
	mockNotify := &fakeDesktopNotifyBackend{}
	ctrl.notifyBackendOverride = mockNotify

	// Full 版中 30 分钟免打扰不可开启，IsAutoCopyDNDActive 恒返回 false
	ctrl.SetAutoCopyDND(30 * time.Minute)
	if ctrl.IsAutoCopyDNDActive() {
		t.Fatal("Full 版 SetAutoCopyDND 不应生效，IsAutoCopyDNDActive() 必须恒为 false")
	}

	// 纯 VerifyURL（无短码）不得写入 latestOTP 或 recentOTPs
	ctrl.recordLatestOTP("", "GitHub", "https://example.com/verify?token=magic", 9001)
	ctrl.mu.RLock()
	if ctrl.latestOTP.Code != "" || ctrl.latestOTP.VerifyURL != "" || len(ctrl.recentOTPs) != 0 {
		gotLatest := ctrl.latestOTP
		gotRecent := len(ctrl.recentOTPs)
		ctrl.mu.RUnlock()
		t.Fatalf("Full 版纯 VerifyURL 不应写入 latestOTP/recentOTPs: latest=%+v recentLen=%d", gotLatest, gotRecent)
	}
	ctrl.mu.RUnlock()

	// DispatchDesktopNotify 携带纯 VerifyURL 时不写入 latestOTP，且不受 SetAutoCopyDND 拦截照常发送系统通知
	ctrl.DispatchDesktopNotify(notify.DesktopNotifyPayload{
		Title:      "确认链接 · Vercel",
		VerifyURL:  "https://example.com/confirm?token=abc",
		SenderName: "Vercel",
		MessageID:  5201,
		Count:      1,
	})
	ctrl.mu.RLock()
	if ctrl.latestOTP.Code != "" || ctrl.latestOTP.VerifyURL != "" {
		gotLatest := ctrl.latestOTP
		ctrl.mu.RUnlock()
		t.Fatalf("Full 版 DispatchDesktopNotify 纯 VerifyURL 不应写入 latestOTP: %+v", gotLatest)
	}
	ctrl.mu.RUnlock()
	mockNotify.mu.Lock()
	sentAfterVerify := len(mockNotify.sentPayloads)
	mockNotify.mu.Unlock()
	if sentAfterVerify != 1 {
		t.Fatalf("Full 版系统通知不应被 SetAutoCopyDND 拦截: sent=%d", sentAfterVerify)
	}

	// 携带真实 OTPCode 时正常写入 latestOTP 且不附带 VerifyURL
	ctrl.DispatchDesktopNotify(notify.DesktopNotifyPayload{
		Title:      "验证码 654321 · GitHub",
		OTPCode:    "654321",
		VerifyURL:  "https://example.com/verify?token=ignored",
		SenderName: "GitHub",
		MessageID:  5202,
		Count:      1,
	})
	ctrl.mu.RLock()
	gotOTP := ctrl.latestOTP
	ctrl.mu.RUnlock()
	if gotOTP.Code != "654321" || gotOTP.VerifyURL != "" || gotOTP.MessageID != 5202 {
		t.Fatalf("Full 版有短码时应正常记录 latestOTP 且不带 VerifyURL: %+v", gotOTP)
	}
}
