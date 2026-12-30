package mail

import (
	"context"
	"sync"
	"time"

	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

const (
	actionWorkerPollInterval = 30 * time.Second
	eventReminderLeadSeconds = 15 * 60
)

// actionWorker 负责行动中心的定时任务：稍后处理邮件到期回流、待办到点提醒与会议提前 15 分钟提醒。
type actionWorker struct {
	m       *Manager
	mu      sync.Mutex
	started bool
	stopped bool
	stopCh  chan struct{}
	wakeCh  chan struct{}
	doneCh  chan struct{}
}

func newActionWorker(m *Manager) *actionWorker {
	return &actionWorker{
		m:      m,
		stopCh: make(chan struct{}),
		wakeCh: make(chan struct{}, 1),
		doneCh: make(chan struct{}),
	}
}

func (w *actionWorker) Start() {
	if w == nil || w.m == nil {
		return
	}
	w.mu.Lock()
	if w.started || w.stopped {
		w.mu.Unlock()
		return
	}
	w.started = true
	w.mu.Unlock()
	obs.Go(nil, "action_worker", w.loop)
}

func (w *actionWorker) Stop() {
	if w == nil {
		return
	}
	w.mu.Lock()
	if w.stopped {
		w.mu.Unlock()
		return
	}
	wasStarted := w.started
	w.stopped = true
	close(w.stopCh)
	w.mu.Unlock()
	if wasStarted {
		<-w.doneCh
	}
}

func (w *actionWorker) wake() {
	if w == nil {
		return
	}
	select {
	case w.wakeCh <- struct{}{}:
	default:
	}
}

func (w *actionWorker) loop() {
	defer close(w.doneCh)
	for {
		select {
		case <-w.stopCh:
			return
		default:
		}
		w.processOnce()
		timer := time.NewTimer(actionWorkerPollInterval)
		select {
		case <-w.stopCh:
			timer.Stop()
			return
		case <-w.wakeCh:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (w *actionWorker) processOnce() {
	m := w.m
	if m == nil || m.store == nil {
		return
	}
	ctx := m.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return
	}
	now := time.Now().Unix()
	w.processSnoozedWake(ctx, now)
	w.processTaskReminders(now)
	w.processEventReminders(now)
}

func (w *actionWorker) processSnoozedWake(ctx context.Context, now int64) {
	m := w.m
	returned, err := m.store.WakeDueSnoozedMessages(now)
	if err != nil || len(returned) == 0 {
		return
	}
	byAccount := make(map[int64][]store.MessageSummary)
	accountOrder := make([]int64, 0)
	for _, item := range returned {
		if m.hub != nil {
			m.hub.Broadcast("actions_changed", map[string]any{
				"action":     "snoozed_returned",
				"message_id": item.ID,
				"message":    item,
				"at":         now,
			})
		}
		if _, ok := byAccount[item.AccountID]; !ok {
			accountOrder = append(accountOrder, item.AccountID)
		}
		byAccount[item.AccountID] = append(byAccount[item.AccountID], item)
	}
	for _, accountID := range accountOrder {
		items := byAccount[accountID]
		acc, aErr := m.store.GetAccount(accountID)
		if aErr == nil && acc != nil {
			m.NotifyInboundMessages(ctx, *acc, items)
			continue
		}
		if m.hub != nil {
			for _, item := range items {
				m.hub.Broadcast("new_message", item)
			}
		}
	}
}

func (w *actionWorker) processTaskReminders(now int64) {
	m := w.m
	tasks, err := m.store.ClaimDueTaskReminders(now)
	if err != nil {
		return
	}
	if m.hub == nil {
		return
	}
	for _, t := range tasks {
		taskCopy := t
		m.hub.Broadcast("actions_changed", map[string]any{
			"action": "task_reminder",
			"task":   taskCopy,
			"at":     now,
		})
	}
}

func (w *actionWorker) processEventReminders(now int64) {
	m := w.m
	events, err := m.store.ClaimDueEventReminders(now, eventReminderLeadSeconds)
	if err != nil {
		return
	}
	if m.hub == nil {
		return
	}
	for _, ev := range events {
		eventCopy := ev
		m.hub.Broadcast("actions_changed", map[string]any{
			"action": "event_reminder",
			"event":  eventCopy,
			"at":     now,
		})
	}
}

// WakeActionWorker 立即唤醒行动中心后台协程处理到期稍后处理/待办/会议提醒。
func (m *Manager) WakeActionWorker() {
	if m == nil || m.actionWorker == nil {
		return
	}
	m.actionWorker.wake()
}
