package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"mailbox-hub/internal/app"
	"mailbox-hub/internal/config"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/server"
)

type mockDesktopHostBridge struct {
	mu          sync.Mutex
	mode        string
	opened      []string
	savedName   string
	savedBytes  int
	allowedFile string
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

	// attach 模式下严禁直接热拷贝活跃 SQLite WAL，必须立即返回清晰可读错误提示
	_, _, migErr := ctrl.PickAndMigrateDataDir(context.Background())
	if migErr == nil || !strings.Contains(migErr.Error(), "后台常驻服务") {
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
