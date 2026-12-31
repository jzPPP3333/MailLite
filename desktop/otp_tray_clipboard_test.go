//go:build lite

package main

import (
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"mailbox-hub/internal/notify"
)

type fakeConcealedClipboard struct {
	mu            sync.Mutex
	seq           int64
	text          string
	setCalls      []string
	clearAttempts []int64
	clearCount    int
	cleared       bool
}

func (f *fakeConcealedClipboard) SetConcealedText(text string) (int64, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seq++
	f.text = text
	f.cleared = false
	f.setCalls = append(f.setCalls, text)
	return f.seq, true
}

func (f *fakeConcealedClipboard) ClearIfSequenceUnchanged(expectedSeq int64) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.clearAttempts = append(f.clearAttempts, expectedSeq)
	if f.seq != expectedSeq {
		return false
	}
	f.seq++
	f.text = ""
	f.cleared = true
	f.clearCount++
	return true
}

func (f *fakeConcealedClipboard) bumpExternal(text string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seq++
	f.text = text
}

func (f *fakeConcealedClipboard) snapshot() (text string, setCalls []string, clearAttempts []int64, clearCount int, cleared bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.text, append([]string(nil), f.setCalls...), append([]int64(nil), f.clearAttempts...), f.clearCount, f.cleared
}

func newOTPClipboardTestController(t *testing.T) *DesktopController {
	t.Helper()
	tmp := t.TempDir()
	return newDesktopController(DesktopPaths{
		ConfigFile:     filepath.Join(tmp, "desktop.json"),
		DefaultDataDir: tmp,
	}, tmp)
}

func waitUntil(t *testing.T, timeout time.Duration, cond func() bool) bool {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return true
		}
		time.Sleep(5 * time.Millisecond)
	}
	return cond()
}

func TestCopyConcealedOTPAutoClearsWhenSequenceUnchanged(t *testing.T) {
	ctrl := newOTPClipboardTestController(t)
	mock := &fakeConcealedClipboard{}
	ctrl.clipBackend = mock
	ctrl.clipClearDelayOverride = 25 * time.Millisecond

	if err := ctrl.CopyConcealedOTP("123456"); err != nil {
		t.Fatalf("CopyConcealedOTP 失败: %v", err)
	}
	text, setCalls, _, _, _ := mock.snapshot()
	if text != "123456" || len(setCalls) != 1 || setCalls[0] != "123456" {
		t.Fatalf("应写入隐匿剪贴板: text=%q calls=%v", text, setCalls)
	}
	ok := waitUntil(t, time.Second, func() bool {
		_, _, _, clearCount, _ := mock.snapshot()
		return clearCount == 1
	})
	if !ok {
		t.Fatalf("到期且序列号未变时应自动清空剪贴板")
	}
	text, _, _, clearCount, cleared := mock.snapshot()
	if text != "" || !cleared || clearCount != 1 {
		t.Fatalf("自动清空状态异常: text=%q cleared=%v clearCount=%d", text, cleared, clearCount)
	}
}

func TestCopyConcealedOTPDoesNotClearAfterExternalClipboardChange(t *testing.T) {
	ctrl := newOTPClipboardTestController(t)
	mock := &fakeConcealedClipboard{}
	ctrl.clipBackend = mock
	ctrl.clipClearDelayOverride = 25 * time.Millisecond

	if err := ctrl.CopyConcealedOTP("654321"); err != nil {
		t.Fatalf("CopyConcealedOTP 失败: %v", err)
	}
	mock.bumpExternal("user-copied-later")

	ok := waitUntil(t, time.Second, func() bool {
		_, _, attempts, _, _ := mock.snapshot()
		return len(attempts) >= 1
	})
	if !ok {
		t.Fatalf("到期定时器应触发一次序列号比对")
	}
	time.Sleep(20 * time.Millisecond)
	text, _, _, clearCount, cleared := mock.snapshot()
	if text != "user-copied-later" || cleared || clearCount != 0 {
		t.Fatalf("外部修改剪贴板后到期绝不能误清: text=%q cleared=%v clearCount=%d", text, cleared, clearCount)
	}
}

func TestCopyConcealedOTPCancelsPreviousTimer(t *testing.T) {
	ctrl := newOTPClipboardTestController(t)
	mock := &fakeConcealedClipboard{}
	ctrl.clipBackend = mock

	ctrl.clipClearDelayOverride = 30 * time.Millisecond
	if err := ctrl.CopyConcealedOTP("111111"); err != nil {
		t.Fatalf("第一次 CopyConcealedOTP 失败: %v", err)
	}

	ctrl.clipClearDelayOverride = 250 * time.Millisecond
	if err := ctrl.CopyConcealedOTP("222222"); err != nil {
		t.Fatalf("第二次 CopyConcealedOTP 失败: %v", err)
	}

	// 越过第一次定时器原定到期点：旧定时器必须已被取消，绝不触发任何清空尝试
	time.Sleep(90 * time.Millisecond)
	text, _, attempts, clearCount, cleared := mock.snapshot()
	if text != "222222" || cleared || clearCount != 0 || len(attempts) != 0 {
		t.Fatalf("第一次定时器未取消误清第二次验证码: text=%q cleared=%v attempts=%v", text, cleared, attempts)
	}

	ok := waitUntil(t, time.Second, func() bool {
		_, _, _, cc, _ := mock.snapshot()
		return cc == 1
	})
	if !ok {
		t.Fatalf("第二次定时器到期后应正常清空剪贴板")
	}
	text, _, attempts, clearCount, cleared = mock.snapshot()
	if text != "" || !cleared || clearCount != 1 || len(attempts) != 1 {
		t.Fatalf("第二次自动清空状态异常: text=%q cleared=%v clearCount=%d attempts=%v", text, cleared, clearCount, attempts)
	}
}

func TestRecentOTPsQueueRecordsPureMagicLinkDedupesAndCapsAtFive(t *testing.T) {
	ctrl := newOTPClipboardTestController(t)
	now := time.Now()

	// 纯 Magic Link（无短码）也必须进入最近历史
	ctrl.recordLatestOTPAt("", "GitHub", "https://example.com/verify?token=magic", 9001, now)
	ctrl.mu.RLock()
	if len(ctrl.recentOTPs) != 1 {
		ctrl.mu.RUnlock()
		t.Fatalf("纯 Magic Link 应入队最近历史, got %d", len(ctrl.recentOTPs))
	}
	entry := ctrl.recentOTPs[0]
	ctrl.mu.RUnlock()
	if entry.Code != "" || entry.VerifyURL != "https://example.com/verify?token=magic" || entry.Sender != "GitHub" || entry.MessageID != 9001 {
		t.Fatalf("纯 Magic Link 入队字段异常: %+v", entry)
	}

	// 同一 MessageID 去重（更新后仍只保留 1 条，且同步为队头）
	ctrl.recordLatestOTPAt("111111", "GitHub", "https://example.com/verify?token=magic", 9001, now)
	ctrl.mu.RLock()
	if len(ctrl.recentOTPs) != 1 || ctrl.recentOTPs[0].Code != "111111" {
		ctrl.mu.RUnlock()
		t.Fatalf("按 MessageID 去重异常: %+v", ctrl.recentOTPs)
	}
	ctrl.mu.RUnlock()

	// MessageID 为 0 时按 (code, verifyURL) 去重
	ctrl.recordLatestOTPAt("222222", "Bank", "", 0, now)
	ctrl.recordLatestOTPAt("222222", "Bank", "", 0, now)
	ctrl.mu.RLock()
	if len(ctrl.recentOTPs) != 2 {
		ctrl.mu.RUnlock()
		t.Fatalf("msgID=0 应按 (code, verifyURL) 去重, got %d", len(ctrl.recentOTPs))
	}
	ctrl.mu.RUnlock()

	// 继续追加超过 5 条，仅保留最新 5 条
	for i := int64(1); i <= 6; i++ {
		ctrl.recordLatestOTPAt("33333"+string(rune('0'+i)), "Sender", "", 9100+i, now)
	}
	ctrl.mu.RLock()
	defer ctrl.mu.RUnlock()
	if len(ctrl.recentOTPs) != 5 {
		t.Fatalf("最近历史最多保留 5 条, got %d", len(ctrl.recentOTPs))
	}
	if ctrl.recentOTPs[0].MessageID != 9106 {
		t.Fatalf("队头应为最新记录: %+v", ctrl.recentOTPs[0])
	}
	if ctrl.latestOTP != ctrl.recentOTPs[0] {
		t.Fatalf("latestOTP 必须与 recentOTPs[0] 保持同步: latest=%+v head=%+v", ctrl.latestOTP, ctrl.recentOTPs[0])
	}
}

func TestDispatchDesktopNotifyDuringDNDQueuesButSkipsClipboardAndNotification(t *testing.T) {
	ctrl := newOTPClipboardTestController(t)
	mockClip := &fakeConcealedClipboard{}
	ctrl.clipBackend = mockClip
	ctrl.clipClearDelayOverride = 20 * time.Millisecond
	mockNotify := &fakeDesktopNotifyBackend{}
	ctrl.notifyBackendOverride = mockNotify

	ctrl.SetAutoCopyDND(30 * time.Minute)
	if !ctrl.IsAutoCopyDNDActive() {
		t.Fatal("SetAutoCopyDND(30m) 后应处于免打扰状态")
	}

	ctrl.DispatchDesktopNotify(notify.DesktopNotifyPayload{
		Title:       "验证码 777777 · GitHub",
		OTPCode:     "777777",
		VerifyURL:   "https://example.com/verify?token=777",
		SenderName:  "GitHub",
		MessageID:   5150,
		AutoCopyOTP: true,
		Count:       1,
	})

	text, setCalls, _, _, _ := mockClip.snapshot()
	if text != "" || len(setCalls) != 0 {
		t.Fatalf("免打扰期间严禁覆写剪贴板: text=%q calls=%v", text, setCalls)
	}
	mockNotify.mu.Lock()
	sentCount := len(mockNotify.sentPayloads)
	mockNotify.mu.Unlock()
	if sentCount != 0 {
		t.Fatalf("免打扰期间严禁发送系统通知: sent=%d", sentCount)
	}
	ctrl.mu.RLock()
	if len(ctrl.recentOTPs) != 1 || ctrl.recentOTPs[0].Code != "777777" || ctrl.recentOTPs[0].VerifyURL != "https://example.com/verify?token=777" {
		recent := append([]latestOTPCache(nil), ctrl.recentOTPs...)
		ctrl.mu.RUnlock()
		t.Fatalf("免打扰期间仍应静默入队 recentOTPs: %+v", recent)
	}
	ctrl.mu.RUnlock()

	// 纯 Magic Link 载荷在免打扰期间也应入队
	ctrl.DispatchDesktopNotify(notify.DesktopNotifyPayload{
		Title:      "确认链接 · Vercel",
		VerifyURL:  "https://example.com/confirm?token=abc",
		SenderName: "Vercel",
		MessageID:  5151,
		Count:      1,
	})
	ctrl.mu.RLock()
	if len(ctrl.recentOTPs) != 2 || ctrl.recentOTPs[0].VerifyURL != "https://example.com/confirm?token=abc" {
		recent := append([]latestOTPCache(nil), ctrl.recentOTPs...)
		ctrl.mu.RUnlock()
		t.Fatalf("免打扰期间纯确认链接应入队: %+v", recent)
	}
	ctrl.mu.RUnlock()

	// 恢复后自动拷码与通知应重新生效
	ctrl.SetAutoCopyDND(0)
	if ctrl.IsAutoCopyDNDActive() {
		t.Fatal("SetAutoCopyDND(0) 应取消免打扰")
	}
	ctrl.DispatchDesktopNotify(notify.DesktopNotifyPayload{
		Title:       "验证码 888888 · GitHub",
		OTPCode:     "888888",
		SenderName:  "GitHub",
		MessageID:   5152,
		AutoCopyOTP: true,
		Count:       1,
	})
	text, setCalls, _, _, _ = mockClip.snapshot()
	if text != "888888" || len(setCalls) != 1 {
		t.Fatalf("恢复后应写入隐匿剪贴板: text=%q calls=%v", text, setCalls)
	}
	mockNotify.mu.Lock()
	sentCount = len(mockNotify.sentPayloads)
	mockNotify.mu.Unlock()
	if sentCount != 1 {
		t.Fatalf("恢复后应发送系统通知: sent=%d", sentCount)
	}
	waitUntil(t, time.Second, func() bool {
		_, _, _, cc, _ := mockClip.snapshot()
		return cc == 1
	})
}

func TestOpenVerifyURLRejectsNonHTTPProtocols(t *testing.T) {
	ctrl := newOTPClipboardTestController(t)
	var launched []*exec.Cmd
	ctrl.execStarter = func(cmd *exec.Cmd) error {
		launched = append(launched, cmd)
		return nil
	}

	for _, bad := range []string{
		"mailto:a@b.com",
		"javascript:alert(1)",
		"file:///etc/passwd",
		"data:text/html,<script>alert(1)</script>",
	} {
		if err := ctrl.OpenVerifyURL(bad); err == nil {
			t.Fatalf("OpenVerifyURL 必须拒绝 %q", bad)
		}
	}
	if len(launched) != 0 {
		t.Fatalf("被拒绝协议不应触发任何外部打开: %d", len(launched))
	}

	target := "https://example.com/verify?token=1"
	if err := ctrl.OpenVerifyURL(target); err != nil {
		t.Fatalf("OpenVerifyURL 应放行 https 链接: %v", err)
	}
	if len(launched) != 1 {
		t.Fatalf("放行 https 链接应调用一次外部打开, got %d", len(launched))
	}
	found := false
	for _, arg := range launched[0].Args {
		if arg == target {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("外部打开命令未携带原始 https 链接: %v", launched[0].Args)
	}
}
