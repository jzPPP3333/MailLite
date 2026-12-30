//go:build !lite

package mail

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

type outboxWorker struct {
	m       *Manager
	mu      sync.Mutex
	started bool
	stopped bool
	wakeCh  chan struct{}
	stopCh  chan struct{}
	doneCh  chan struct{}
}

var reOutboxStagingFile = regexp.MustCompile(`^q_(\d+)_(\d+)\.enc$`)

func newOutboxWorker(m *Manager) *outboxWorker {
	return &outboxWorker{
		m:      m,
		wakeCh: make(chan struct{}, 1),
	}
}

// Start 幂等启动后台待发投递循环
func (w *outboxWorker) Start() bool {
	if w == nil {
		return false
	}
	w.mu.Lock()
	if w.started || w.stopped {
		w.mu.Unlock()
		return false
	}
	w.started = true
	w.stopCh = make(chan struct{})
	w.doneCh = make(chan struct{})
	w.mu.Unlock()
	obs.GoCritical(nil, "outbox_loop", func() { w.loop() })
	return true
}

// Stop 安全停止后台循环并等待协程退出
func (w *outboxWorker) Stop() {
	if w == nil {
		return
	}
	w.mu.Lock()
	if w.stopped {
		w.mu.Unlock()
		return
	}
	w.stopped = true
	started := w.started
	if started {
		close(w.stopCh)
	}
	done := w.doneCh
	w.mu.Unlock()
	if started && done != nil {
		<-done
	}
}

func (w *outboxWorker) isStopped() bool {
	select {
	case <-w.stopCh:
		return true
	default:
		return false
	}
}

func (w *outboxWorker) waitBrief(d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-w.stopCh:
		return false
	case <-w.wakeCh:
		return true
	case <-timer.C:
		return true
	}
}

func (w *outboxWorker) loop() {
	defer close(w.doneCh)
	for {
		if w.isStopped() {
			return
		}
		for {
			if w.isStopped() {
				return
			}
			item, err := w.m.store.ClaimNextDueOutboxItem(time.Now().UTC())
			if err != nil {
				if !w.waitBrief(200 * time.Millisecond) {
					return
				}
				break
			}
			if item == nil {
				break
			}
			ctx := w.m.ctx
			if ctx == nil {
				ctx = context.Background()
			}
			_ = w.m.deliverOutboxItem(ctx, item)
		}
		if w.isStopped() {
			return
		}
		next, ok, err := w.m.store.NextPendingOutboxDeliverAt()
		if err != nil {
			if !w.waitBrief(200 * time.Millisecond) {
				return
			}
			continue
		}
		if !ok {
			select {
			case <-w.stopCh:
				return
			case <-w.wakeCh:
			}
			continue
		}
		delay := time.Until(next)
		if delay <= 0 {
			continue
		}
		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-w.wakeCh:
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
		case <-w.stopCh:
			timer.Stop()
			return
		}
	}
}

// WakeupOutboxWorker 非阻塞唤醒投递调度器以重新计算最近到期时间
func (m *Manager) WakeupOutboxWorker() {
	if m == nil || m.outboxWorker == nil {
		return
	}
	select {
	case m.outboxWorker.wakeCh <- struct{}{}:
	default:
	}
}

func (m *Manager) ensureOutboxWorkerStarted() {
	if m == nil || m.outboxWorker == nil {
		return
	}
	m.mu.RLock()
	stopped := m.stopped || (m.ctx != nil && m.ctx.Err() != nil)
	m.mu.RUnlock()
	if stopped {
		return
	}
	m.outboxWorker.Start()
}

func (m *Manager) cleanupOrphanOutboxStagingFiles(terminal []store.OutboxItem) {
	stagingDir := m.outboxStagingDir()
	if stagingDir == "" {
		return
	}
	for i := range terminal {
		m.removeOutboxFiles(outboxMetaPaths(terminal[i].Attachments))
	}
	entries, err := os.ReadDir(stagingDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry == nil || entry.IsDir() {
			continue
		}
		matches := reOutboxStagingFile.FindStringSubmatch(entry.Name())
		if len(matches) != 3 {
			continue
		}
		id, pErr := strconv.ParseInt(matches[1], 10, 64)
		if pErr != nil || id <= 0 {
			continue
		}
		sum, sErr := m.store.GetOutboxItemSummary(id)
		if sErr == nil && sum != nil {
			status := strings.ToLower(strings.TrimSpace(sum.Status))
			if status == "pending" || status == "staging" || status == "sending" {
				continue
			}
			_ = os.Remove(filepath.Join(stagingDir, entry.Name()))
			continue
		}
		if errors.Is(sErr, store.ErrOutboxNotFound) {
			_ = os.Remove(filepath.Join(stagingDir, entry.Name()))
		}
	}
}

// purgeStaleStagingOutbox 运行期清理超时未激活的 staging 记录并删除其对应的 q_<id>_*.enc 暂存密文
func (m *Manager) purgeStaleStagingOutbox(maxAge time.Duration) {
	if m == nil || m.store == nil {
		return
	}
	ids, err := m.store.PurgeStaleStagingOutbox(maxAge)
	if err != nil || len(ids) == 0 {
		return
	}
	idSet := make(map[int64]struct{}, len(ids))
	for _, id := range ids {
		idSet[id] = struct{}{}
	}
	stagingDir := m.outboxStagingDir()
	if stagingDir == "" {
		return
	}
	entries, err := os.ReadDir(stagingDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry == nil || entry.IsDir() {
			continue
		}
		matches := reOutboxStagingFile.FindStringSubmatch(entry.Name())
		if len(matches) != 3 {
			continue
		}
		id, pErr := strconv.ParseInt(matches[1], 10, 64)
		if pErr != nil || id <= 0 {
			continue
		}
		if _, ok := idSet[id]; ok {
			_ = os.Remove(filepath.Join(stagingDir, entry.Name()))
		}
	}
}

func (m *Manager) resetAndStartOutboxWorker() error {
	if m == nil || m.outboxWorker == nil || m.store == nil {
		return nil
	}
	terminal, err := m.store.ResetStaleOutboxOnStartup()
	if err != nil {
		return err
	}
	m.cleanupOrphanOutboxStagingFiles(terminal)
	m.ensureOutboxWorkerStarted()
	return nil
}
