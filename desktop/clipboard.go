//go:build lite

package main

import (
	"errors"
	"strings"
	"sync"
	"time"
)

// concealedClipboardBackend 抽象各平台「隐匿剪贴板」写入与按序列号安全清空能力。
// 写入后记录系统剪贴板序列号（macOS changeCount / Windows GetClipboardSequenceNumber），
// 定时清空时仅在序列号未变化（用户未复制新内容）时才清空，避免误删用户后续复制的内容。
type concealedClipboardBackend interface {
	SetConcealedText(text string) (seq int64, ok bool)
	ClearIfSequenceUnchanged(expectedSeq int64) bool
}

// otpClipboardState 封装 OnlyIn 专属的隐匿剪贴板写入与序列号安全自动清空状态。
type otpClipboardState struct {
	clipBackend            concealedClipboardBackend
	clipClearTimer         *time.Timer
	clipClearGen           uint64
	clipClearDelayOverride time.Duration
}

// concealedClipboardMu 串行化跨线程剪贴板访问（避免在无 NSRunLoop 的 go test 环境中依赖主队列派发）。
var concealedClipboardMu sync.Mutex

func (c *DesktopController) initClipboard() {
	c.mu.Lock()
	c.clipBackend = defaultConcealedClipboardBackend()
	c.mu.Unlock()
}

func (c *DesktopController) cancelClipboardClearTimer() {
	c.mu.Lock()
	c.clipClearGen++
	if c.clipClearTimer != nil {
		c.clipClearTimer.Stop()
		c.clipClearTimer = nil
	}
	c.mu.Unlock()
}

func (c *DesktopController) clipboardClearDelay() time.Duration {
	c.mu.RLock()
	override := c.clipClearDelayOverride
	eng := c.engine
	c.mu.RUnlock()

	if override > 0 {
		return override
	}
	sec := 60
	if eng != nil && eng.Store() != nil {
		if settings, err := eng.Store().GetSettings(); err == nil {
			sec = settings.ClipboardClearSec
		}
	}
	if sec <= 0 {
		return 0
	}
	return time.Duration(sec) * time.Second
}

// CopyConcealedOTP 以隐匿标记写入验证码（不触发 macOS 剪贴板隐私提示与历史记录），
// 并在用户配置的清理秒数到期且剪贴板序列号未被外部改变时自动清空。
func (c *DesktopController) CopyConcealedOTP(text string) error {
	if strings.TrimSpace(text) == "" {
		return errors.New("验证码为空")
	}

	c.mu.Lock()
	backend := c.clipBackend
	if backend == nil {
		backend = defaultConcealedClipboardBackend()
		c.clipBackend = backend
	}
	c.mu.Unlock()

	seq, seqOk := backend.SetConcealedText(text)
	if !seqOk {
		return c.CopyText(text)
	}

	clearDelay := c.clipboardClearDelay()

	c.mu.Lock()
	c.clipClearGen++
	gen := c.clipClearGen
	if c.clipClearTimer != nil {
		c.clipClearTimer.Stop()
		c.clipClearTimer = nil
	}
	if clearDelay > 0 {
		c.clipClearTimer = time.AfterFunc(clearDelay, func() {
			c.mu.RLock()
			currentGen := c.clipClearGen
			c.mu.RUnlock()
			if currentGen != gen {
				return
			}
			backend.ClearIfSequenceUnchanged(seq)
		})
	}
	c.mu.Unlock()
	return nil
}
