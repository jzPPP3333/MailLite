package mail

import "sync"

// fullSyncGate 控制全局全量历史回填并发上限，未抢到槽位的账号保持在线实时收信并按 FIFO 顺序自动接力唤醒
type fullSyncGate struct {
	mu       sync.Mutex
	limit    int
	active   map[int64]struct{}
	queue    []int64
	queued   map[int64]struct{}
	onWakeup func(accountID int64)
}

func newFullSyncGate(limit int, onWakeup func(accountID int64)) *fullSyncGate {
	if limit <= 0 {
		limit = maxConcurrentFullSync
	}
	return &fullSyncGate{
		limit:    limit,
		active:   make(map[int64]struct{}, limit),
		queued:   make(map[int64]struct{}),
		onWakeup: onWakeup,
	}
}

func (g *fullSyncGate) tryAcquire(accountID int64) bool {
	if g == nil || accountID <= 0 {
		return true
	}
	var wakeTarget int64
	var cb func(int64)

	g.mu.Lock()
	if _, ok := g.active[accountID]; ok {
		g.removeQueuedLocked(accountID)
		g.mu.Unlock()
		return true
	}

	freeSlots := g.limit - len(g.active)
	if freeSlots > 0 {
		canTake := len(g.queue) == 0
		if !canTake {
			bound := freeSlots
			if bound > len(g.queue) {
				bound = len(g.queue)
			}
			for i := 0; i < bound; i++ {
				if g.queue[i] == accountID {
					canTake = true
					break
				}
			}
		}
		if canTake {
			g.removeQueuedLocked(accountID)
			g.active[accountID] = struct{}{}
			g.mu.Unlock()
			return true
		}
		// 槽位预留给排在更前面的等待账号，顺手再次唤醒队首防止唤醒信号丢失
		if len(g.queue) > 0 && g.onWakeup != nil {
			wakeTarget = g.queue[0]
			cb = g.onWakeup
		}
	}

	if _, exists := g.queued[accountID]; !exists {
		g.queued[accountID] = struct{}{}
		g.queue = append(g.queue, accountID)
	}
	g.mu.Unlock()

	if cb != nil && wakeTarget > 0 && wakeTarget != accountID {
		cb(wakeTarget)
	}
	return false
}

func (g *fullSyncGate) release(accountID int64) {
	if g == nil || accountID <= 0 {
		return
	}
	var wakeTargets []int64
	var cb func(int64)

	g.mu.Lock()
	_, wasActive := g.active[accountID]
	_, wasQueued := g.queued[accountID]
	delete(g.active, accountID)
	g.removeQueuedLocked(accountID)

	if (wasActive || wasQueued) && g.onWakeup != nil && len(g.queue) > 0 && len(g.active) < g.limit {
		freeSlots := g.limit - len(g.active)
		if freeSlots > len(g.queue) {
			freeSlots = len(g.queue)
		}
		if freeSlots > 0 {
			wakeTargets = make([]int64, freeSlots)
			copy(wakeTargets, g.queue[:freeSlots])
			cb = g.onWakeup
		}
	}
	g.mu.Unlock()

	if cb != nil {
		for _, nextID := range wakeTargets {
			cb(nextID)
		}
	}
}

func (g *fullSyncGate) removeQueuedLocked(accountID int64) {
	if _, ok := g.queued[accountID]; !ok {
		return
	}
	delete(g.queued, accountID)
	for i, id := range g.queue {
		if id == accountID {
			g.queue = append(g.queue[:i], g.queue[i+1:]...)
			break
		}
	}
}
