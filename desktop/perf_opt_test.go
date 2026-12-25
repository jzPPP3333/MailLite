package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"mailbox-hub/internal/mail"
)

func waitForCondition(cond func() bool, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return true
		}
		time.Sleep(2 * time.Millisecond)
	}
	return cond()
}

func newPerfTrayController(t *testing.T, debounce time.Duration) (*DesktopController, *trayRuntimeState) {
	t.Helper()
	c := &DesktopController{cfg: DesktopConfig{Language: "zh"}}
	st := trayStateFor(c)
	st.mu.Lock()
	st.debounceDelay = debounce
	st.mu.Unlock()
	t.Cleanup(func() {
		cancelTrayDebounce(st)
		if !waitForCondition(func() bool {
			st.badgeMu.Lock()
			running := st.badgeRunning
			st.badgeMu.Unlock()
			return !running
		}, 2*time.Second) {
			t.Errorf("Dock 角标工作协程未能在清理时限内退出")
		}
		trayStates.Delete(c)
	})
	return c, st
}

func listTempAttachmentFiles(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".maillite-att-") && strings.HasSuffix(e.Name(), ".tmp") {
			out = append(out, e.Name())
		}
	}
	return out
}

func TestTrayRefreshDebounceCoalesces(t *testing.T) {
	c, st := newPerfTrayController(t, 40*time.Millisecond)
	var mu sync.Mutex
	var runs []bool
	var icons []bool
	var tooltips []string
	menus := 0

	st.refreshHook = func(full bool) {
		mu.Lock()
		runs = append(runs, full)
		mu.Unlock()
	}
	st.iconHook = func(hasUnread bool) {
		mu.Lock()
		icons = append(icons, hasUnread)
		mu.Unlock()
	}
	st.tooltipHook = func(tooltip string) {
		mu.Lock()
		tooltips = append(tooltips, tooltip)
		mu.Unlock()
	}
	st.menuHook = func() {
		mu.Lock()
		menus++
		mu.Unlock()
	}
	st.autostartIsEnabledFn = func() (bool, error) { return false, nil }

	c.mu.Lock()
	c.unreadCount = 3
	c.mu.Unlock()
	c.refreshTrayAndBadge()
	for i := range 8 {
		c.mu.Lock()
		c.unreadCount = 9
		c.mu.Unlock()
		if i%2 == 0 {
			c.refreshTrayMenu()
		} else {
			c.refreshTrayAndBadge()
		}
	}

	if !waitForCondition(func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(runs) == 1 && menus == 1 && len(tooltips) == 1 && len(icons) == 1
	}, 2*time.Second) {
		t.Fatalf("防抖窗口内未合并为单次完整刷新")
	}
	time.Sleep(90 * time.Millisecond)

	mu.Lock()
	if len(runs) != 1 || !runs[0] {
		t.Fatalf("期望合并为 1 次完整刷新，实际 runs=%v", runs)
	}
	if menus != 1 || len(icons) != 1 || !icons[0] {
		t.Fatalf("期望 1 次菜单刷新与 1 次有未读图标翻转，实际 menus=%d icons=%v", menus, icons)
	}
	if len(tooltips) != 1 || !strings.Contains(tooltips[0], "9") {
		t.Fatalf("期望反映最终未读数 9 的 tooltip，实际 %v", tooltips)
	}
	mu.Unlock()

	// 单独验证 menu-only 防抖合并，且不触发图标脏检查
	for range 6 {
		c.refreshTrayMenu()
	}
	if !waitForCondition(func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(runs) == 2 && menus == 2
	}, 2*time.Second) {
		t.Fatalf("菜单刷新防抖未合并为单次执行")
	}
	mu.Lock()
	defer mu.Unlock()
	if runs[1] {
		t.Fatalf("仅菜单刷新时不应标记为完整刷新: runs=%v", runs)
	}
	if len(icons) != 1 {
		t.Fatalf("仅菜单刷新不应触发图标设置: icons=%v", icons)
	}
}

func TestTrayIconDirtyCheckAutostartCacheAndDockBadge(t *testing.T) {
	c, st := newPerfTrayController(t, 3*time.Millisecond)
	var mu sync.Mutex
	var icons []bool
	var labels []string
	var tooltips []string
	menus := 0
	autostartReads := 0
	var autostartWrites []bool

	st.iconHook = func(hasUnread bool) {
		mu.Lock()
		icons = append(icons, hasUnread)
		mu.Unlock()
	}
	st.labelHook = func(label string) {
		mu.Lock()
		labels = append(labels, label)
		mu.Unlock()
	}
	st.tooltipHook = func(tooltip string) {
		mu.Lock()
		tooltips = append(tooltips, tooltip)
		mu.Unlock()
	}
	st.menuHook = func() {
		mu.Lock()
		menus++
		mu.Unlock()
	}
	st.autostartIsEnabledFn = func() (bool, error) {
		mu.Lock()
		autostartReads++
		mu.Unlock()
		return false, nil
	}
	st.autostartSetHook = func(enable bool) error {
		mu.Lock()
		autostartWrites = append(autostartWrites, enable)
		mu.Unlock()
		return nil
	}

	applyUnread := func(unread int, wantIcons int) {
		t.Helper()
		mu.Lock()
		beforeMenus := menus
		mu.Unlock()
		c.mu.Lock()
		c.unreadCount = unread
		c.mu.Unlock()
		c.refreshTrayAndBadge()
		if !waitForCondition(func() bool {
			mu.Lock()
			defer mu.Unlock()
			return menus > beforeMenus && len(icons) >= wantIcons
		}, 2*time.Second) {
			t.Fatalf("未读数 %d 的托盘刷新未完成", unread)
		}
		mu.Lock()
		defer mu.Unlock()
		if len(icons) != wantIcons {
			t.Fatalf("未读数 %d 期望图标翻转 %d 次，实际 %d 次: %v", unread, wantIcons, len(icons), icons)
		}
	}

	// 0 -> 1 -> 5 -> 10 -> 10 -> 0：只在 hasUnread 翻转与首次初始化时设置图标
	applyUnread(0, 1)
	applyUnread(0, 1)
	applyUnread(1, 2)
	applyUnread(5, 2)
	applyUnread(10, 2)
	applyUnread(10, 2)
	applyUnread(0, 3)

	mu.Lock()
	wantIcons := []bool{false, true, false}
	if len(icons) != len(wantIcons) {
		t.Fatalf("图标翻转序列异常: got=%v want=%v", icons, wantIcons)
	}
	for i := range wantIcons {
		if icons[i] != wantIcons[i] {
			t.Fatalf("图标翻转序列异常: got=%v want=%v", icons, wantIcons)
		}
	}
	// 未读文字标签/tooltip 在每个不同未读数下都应正常更新
	wantTooltipCount := 5 // 0,1,5,10,0
	if len(tooltips) != wantTooltipCount {
		t.Fatalf("期望 %d 次 tooltip 更新，实际 %d 次: %v", wantTooltipCount, len(tooltips), tooltips)
	}
	if read := autostartReads; read != 1 {
		t.Fatalf("多次重建菜单时自启状态应只查询一次，实际 %d 次", read)
	}
	mu.Unlock()

	// 切换自启：按缓存值反转，成功后更新缓存并刷新菜单，不重复触发系统查询
	c.toggleTrayAutostart()
	mu.Lock()
	beforeMenus := menus
	mu.Unlock()
	c.refreshTrayMenu()
	if !waitForCondition(func() bool {
		mu.Lock()
		defer mu.Unlock()
		return menus > beforeMenus
	}, 2*time.Second) {
		t.Fatalf("自启切换后的菜单刷新未完成")
	}
	st.mu.Lock()
	cachedAfterEnable := st.autostartEnabled
	st.mu.Unlock()
	if !cachedAfterEnable {
		t.Fatalf("自启开启后缓存未更新")
	}
	c.toggleTrayAutostart()
	st.mu.Lock()
	cachedAfterDisable := st.autostartEnabled
	st.mu.Unlock()
	if cachedAfterDisable {
		t.Fatalf("自启关闭后缓存未更新")
	}
	mu.Lock()
	defer mu.Unlock()
	if autostartReads != 1 {
		t.Fatalf("自启缓存失效，额外触发了系统查询: reads=%d", autostartReads)
	}
	if len(autostartWrites) != 2 || !autostartWrites[0] || autostartWrites[1] {
		t.Fatalf("自启切换序列异常: %v", autostartWrites)
	}
}

func TestDockBadgeSerializationCoalescesLatest(t *testing.T) {
	c, st := newPerfTrayController(t, 5*time.Millisecond)
	gate := make(chan struct{})
	started := make(chan struct{}, 1)
	var active, maxActive atomic.Int32
	var mu sync.Mutex
	var applied []int

	st.badgeMu.Lock()
	st.badgeApplyFn = func(count int) {
		cur := active.Add(1)
		for {
			old := maxActive.Load()
			if cur <= old || maxActive.CompareAndSwap(old, cur) {
				break
			}
		}
		select {
		case started <- struct{}{}:
		default:
		}
		<-gate
		mu.Lock()
		applied = append(applied, count)
		mu.Unlock()
		active.Add(-1)
	}
	st.badgeMu.Unlock()

	c.queueDockBadge(nil, 1)
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("Dock 角标工作协程未启动")
	}
	for i := 2; i <= 100; i++ {
		c.queueDockBadge(nil, i)
	}
	close(gate)

	if !waitForCondition(func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(applied) >= 2
	}, 2*time.Second) {
		t.Fatal("Dock 角标未落定最新值")
	}
	time.Sleep(25 * time.Millisecond)
	mu.Lock()
	got := append([]int(nil), applied...)
	mu.Unlock()
	if len(got) != 2 || got[0] != 1 || got[1] != 100 {
		t.Fatalf("期望仅执行首值与合并后的最新值 [1 100]，实际 %v", got)
	}
	if maxActive.Load() != 1 {
		t.Fatalf("Dock 角标存在并发执行: maxActive=%d", maxActive.Load())
	}

	// 高频并发写入场景：无竞态，且最终落定值等于最后一次写入的最新值
	var lastApplied atomic.Int32
	var concurrent atomic.Int32
	st.badgeMu.Lock()
	st.badgeApplyFn = func(count int) {
		if concurrent.Add(1) != 1 {
			t.Errorf("Dock 角标工作协程并发重入")
		}
		time.Sleep(100 * time.Microsecond)
		lastApplied.Store(int32(count))
		concurrent.Add(-1)
	}
	st.badgeMu.Unlock()

	var wg sync.WaitGroup
	for g := range 12 {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 1; i <= 80; i++ {
				c.queueDockBadge(nil, g*80+i)
			}
		}(g)
	}
	wg.Wait()
	if !waitForCondition(func() bool {
		st.badgeMu.Lock()
		dirty, running := st.badgeDirty, st.badgeRunning
		st.badgeMu.Unlock()
		return !dirty && !running
	}, 3*time.Second) {
		t.Fatal("高频并发更新后角标工作协程未收敛")
	}
	st.badgeMu.Lock()
	want := st.badgeLatest
	st.badgeMu.Unlock()
	if int(lastApplied.Load()) != want {
		t.Fatalf("Dock 角标最终落定值不是最新值: got=%d want=%d", lastApplied.Load(), want)
	}
}

func TestSSEBackoffDefaults(t *testing.T) {
	if sseInitialBackoff != time.Second || sseMaxBackoff != 30*time.Second || sseStableConnDuration != 10*time.Second {
		t.Fatalf("SSE 退避默认值不符合要求: initial=%v max=%v stable=%v",
			sseInitialBackoff, sseMaxBackoff, sseStableConnDuration)
	}
}

func overrideSSEBackoffForTest(t *testing.T, initial, maxBackoff, stable time.Duration) <-chan struct{} {
	t.Helper()
	origInitial, origMax, origStable, origHook := sseInitialBackoff, sseMaxBackoff, sseStableConnDuration, sseWatcherExitHook
	exited := make(chan struct{})
	var once sync.Once
	restore := func() {
		once.Do(func() {
			sseInitialBackoff = origInitial
			sseMaxBackoff = origMax
			sseStableConnDuration = origStable
			sseWatcherExitHook = origHook
		})
	}
	t.Cleanup(restore)
	sseInitialBackoff = initial
	sseMaxBackoff = maxBackoff
	sseStableConnDuration = stable
	sseWatcherExitHook = func() { close(exited) }
	return exited
}

func TestSSE200EOFBackoffEscalatesAndCaps(t *testing.T) {
	exited := overrideSSEBackoffForTest(t, 20*time.Millisecond, 80*time.Millisecond, 5*time.Second)
	var mu sync.Mutex
	var connects []time.Time
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		connects = append(connects, time.Now())
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		// 200 OK 后立即 EOF（0ms）
	}))
	defer srv.Close()

	c := &DesktopController{sseWakeCh: make(chan struct{}, 1)}
	cancel := c.startBackgroundSSEWatcher(srv.URL, nil)
	if !waitForCondition(func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(connects) >= 8
	}, 4*time.Second) {
		mu.Lock()
		got := len(connects)
		mu.Unlock()
		cancel()
		<-exited
		t.Fatalf("200-EOF 重连次数不足: %d", got)
	}
	cancel()
	<-exited

	mu.Lock()
	times := append([]time.Time(nil), connects[:8]...)
	mu.Unlock()
	gaps := make([]time.Duration, 0, len(times)-1)
	for i := 1; i < len(times); i++ {
		gaps = append(gaps, times[i].Sub(times[i-1]))
	}
	if float64(gaps[1]) <= float64(gaps[0])*1.4 || float64(gaps[2]) <= float64(gaps[1])*1.4 {
		t.Fatalf("200-EOF 后退避未递增: gaps=%v", gaps)
	}
	for i := 4; i < len(gaps); i++ {
		if gaps[i] < 60*time.Millisecond || gaps[i] > 180*time.Millisecond {
			t.Fatalf("退避未封顶在 80ms 附近或被错误重置: gaps=%v", gaps)
		}
	}
}

func TestSSEStableConnectionResetsBackoff(t *testing.T) {
	exited := overrideSSEBackoffForTest(t, 20*time.Millisecond, 160*time.Millisecond, 60*time.Millisecond)
	var mu sync.Mutex
	var connects []time.Time
	var stableClosed time.Time
	var counter atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := counter.Add(1)
		mu.Lock()
		connects = append(connects, time.Now())
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		if n == 3 {
			// 稳定连接超过 sseStableConnDuration 后主动断开
			time.Sleep(100 * time.Millisecond)
			mu.Lock()
			stableClosed = time.Now()
			mu.Unlock()
		}
	}))
	defer srv.Close()

	c := &DesktopController{sseWakeCh: make(chan struct{}, 1)}
	cancel := c.startBackgroundSSEWatcher(srv.URL, nil)
	if !waitForCondition(func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(connects) >= 6 && !stableClosed.IsZero()
	}, 4*time.Second) {
		cancel()
		<-exited
		t.Fatal("稳定连接后的重连未完成")
	}
	cancel()
	<-exited

	mu.Lock()
	times := append([]time.Time(nil), connects[:6]...)
	closed := stableClosed
	mu.Unlock()
	gapAfterStable := times[3].Sub(closed)  // 稳定断开后应重置为 initial=20ms（而非 80ms）
	gapFollowing := times[4].Sub(times[3])  // 随后短连接应按 40ms 继续递增
	if gapAfterStable < 0 || gapAfterStable > 55*time.Millisecond {
		t.Fatalf("稳定连接断开后未将退避重置为初始值 20ms: gap=%v", gapAfterStable)
	}
	if gapFollowing < 28*time.Millisecond || float64(gapFollowing) <= float64(gapAfterStable)*1.2 {
		t.Fatalf("重置后未从初始值继续退避递增: afterStable=%v following=%v", gapAfterStable, gapFollowing)
	}
}

func TestProxySharedClientAndStreamingAtomicAttachmentSave(t *testing.T) {
	const content = "streamed-attachment-content-2026"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/messages/10/attachments/1":
			w.Header().Set("Content-Disposition", `attachment; filename="report.txt"`)
			_, _ = w.Write([]byte(content))
		case "/api/messages/10/attachments/2":
			w.Header().Set("Content-Disposition", `attachment; filename="huge.bin"`)
			chunk := bytes.Repeat([]byte("Z"), 64*1024)
			remaining := int64(maxAttachmentSaveBytes + 1)
			for remaining > 0 {
				n := int64(len(chunk))
				if n > remaining {
					n = remaining
				}
				if _, err := w.Write(chunk[:n]); err != nil {
					return
				}
				remaining -= n
			}
		case "/api/messages/10":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"attachments":[{"id":1,"message_id":10,"filename":"report.txt","size":32,"is_inline":false}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	px, err := startLocalHostProxy(upstream.URL, nil, true)
	if err != nil {
		t.Fatalf("启动本地代理失败: %v", err)
	}
	defer px.Close(context.Background())

	// 1. 共享 Transport 与 Client 已正确初始化
	if px.upstreamTransport == nil || px.upstreamClient == nil || px.probeClient == nil {
		t.Fatalf("共享 http.Transport / upstreamClient / probeClient 未初始化")
	}
	if px.upstreamClient.Transport != px.upstreamTransport || px.probeClient.Transport != px.upstreamTransport {
		t.Fatalf("probeClient / upstreamClient 未复用共享 Transport")
	}
	if px.probeClient.Timeout != 1500*time.Millisecond {
		t.Fatalf("probeClient 超时不是 1500ms: %v", px.probeClient.Timeout)
	}
	if px.upstreamTransport.MaxIdleConns != 32 || px.upstreamTransport.MaxIdleConnsPerHost != 16 ||
		px.upstreamTransport.IdleConnTimeout != 90*time.Second || px.upstreamTransport.Proxy == nil {
		t.Fatalf("共享 Transport 配置不符合要求: %+v", px.upstreamTransport)
	}

	// 2. 正常附件流式下载并原子落盘
	dir := t.TempDir()
	dest := filepath.Join(dir, "report.txt")
	filename, written, err := px.saveUpstreamAttachmentToFile(context.Background(), nil, 10, 1, dest, 0o600)
	if err != nil {
		t.Fatalf("流式保存附件失败: %v", err)
	}
	if filename != "report.txt" || written != int64(len(content)) {
		t.Fatalf("流式保存附件返回异常: filename=%q written=%d", filename, written)
	}
	got, err := os.ReadFile(dest)
	if err != nil || string(got) != content {
		t.Fatalf("落盘内容异常: got=%q err=%v", string(got), err)
	}
	info, err := os.Stat(dest)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("落盘权限异常: info=%v err=%v", info, err)
	}
	if leftovers := listTempAttachmentFiles(dir); len(leftovers) != 0 {
		t.Fatalf("同目录残留临时文件: %v", leftovers)
	}

	// 3. 兼容接口 fetchUpstreamAttachment 与消息附件列表同样复用共享连接池
	compatName, compatData, err := px.fetchUpstreamAttachment(context.Background(), nil, 10, 1)
	if err != nil || compatName != "report.txt" || string(compatData) != content {
		t.Fatalf("fetchUpstreamAttachment 异常: name=%q data=%q err=%v", compatName, compatData, err)
	}
	atts, err := px.fetchUpstreamMessageAttachments(context.Background(), nil, []int64{10})
	if err != nil || len(atts) != 1 || atts[0].Filename != "report.txt" {
		t.Fatalf("fetchUpstreamMessageAttachments 异常: atts=%+v err=%v", atts, err)
	}

	// 4. 超出上限：直接校验 streamCopyAtomicToFile 的小上限路径，不破坏已有目标、不留临时文件
	existing := "existing-target-content"
	guardDest := filepath.Join(dir, "existing.txt")
	if err := os.WriteFile(guardDest, []byte(existing), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = streamCopyAtomicToFile(strings.NewReader("0123456789"), guardDest, 0o600, 5)
	if !errors.Is(err, mail.ErrAttachmentTooLarge) {
		t.Fatalf("超限未返回 ErrAttachmentTooLarge: %v", err)
	}
	got, err = os.ReadFile(guardDest)
	if err != nil || string(got) != existing {
		t.Fatalf("超限后已有目标文件被破坏: got=%q err=%v", string(got), err)
	}
	if leftovers := listTempAttachmentFiles(dir); len(leftovers) != 0 {
		t.Fatalf("超限后残留临时文件: %v", leftovers)
	}

	// 5. 端到端超限（>64MB）：报错、保留已有目标、无临时残留
	if err := os.WriteFile(dest, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	_, _, err = px.saveUpstreamAttachmentToFile(context.Background(), nil, 10, 2, dest, 0o600)
	if !errors.Is(err, mail.ErrAttachmentTooLarge) {
		t.Fatalf("端到端超限未返回 ErrAttachmentTooLarge: %v", err)
	}
	got, err = os.ReadFile(dest)
	if err != nil || string(got) != content {
		t.Fatalf("端到端超限后目标文件被破坏: got=%q err=%v", fmt.Sprintf("%.32q", string(got)), err)
	}
	if leftovers := listTempAttachmentFiles(dir); len(leftovers) != 0 {
		t.Fatalf("端到端超限后残留临时文件: %v", leftovers)
	}
}
