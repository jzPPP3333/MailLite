package mail

import (
	"context"
	"fmt"
	"log"
	"net"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/otp"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/translate"
)

var pretranslateSem = make(chan struct{}, 1) // 全局串行预翻译信号量，避免多账号同时收信并发冲击接口

const (
	largeMessageThreshold     = 5 * 1024 * 1024 // 5MB 以上大邮件采用分片延迟下载附件策略
	maxBatchFetchBytes        = 8 * 1024 * 1024 // 单次 BODY.PEEK[] 批量读入内存的原始邮件总字节上限
	defaultEstimatedMailBytes = 256 * 1024      // 远端未返回 RFC822Size 时的保守单封估算体积
	maxConcurrentFullSync     = 2               // 全局同时执行全量历史回填的最大账号数，超额账号保持 IDLE 监听排队接力
	fetchBatchSize            = 25
	uidWindowSize             = 1500 // 全量回填每次按序号窗口扫描的 UID 数量上限
	uidWindowOverlap          = 10   // 相邻序号窗口重叠量，规避同步期间远端删信导致序号左移漏信
)

// SyncProgress 描述单个邮箱运行期的全量历史回填与排队进度
type SyncProgress struct {
	SyncingFull bool
	SyncQueued  bool
	Synced      int
	Total       int
}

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

type flagMutation struct {
	mailbox string
	uid     uint32
	flag    imap.Flag
	add     bool
}

// AccountWorker 维护单个邮箱账号的常驻连接、增量同步与 IMAP IDLE 秒级监听
type AccountWorker struct {
	accountID      int64
	store          *store.Store
	hub            *notify.Hub
	attachmentsDir string
	fullGate       *fullSyncGate

	wakeupCh      chan struct{}
	mu            sync.Mutex
	flagOps       []flagMutation
	manualPending bool
	lastHotAt     time.Time
	syncProgress  SyncProgress
	syncSeq       uint64
	syncWaiters   map[uint64]chan struct{}
	cancel        context.CancelFunc
	doneCh        chan struct{}
}

func newAccountWorker(accountID int64, st *store.Store, hub *notify.Hub, attachmentsDir string, fullGate *fullSyncGate) *AccountWorker {
	return &AccountWorker{
		accountID:      accountID,
		store:          st,
		hub:            hub,
		attachmentsDir: attachmentsDir,
		fullGate:       fullGate,
		wakeupCh:       make(chan struct{}, 1),
		syncWaiters:    make(map[uint64]chan struct{}),
		doneCh:         make(chan struct{}),
	}
}

func (w *AccountWorker) Start(parent context.Context) {
	ctx, cancel := context.WithCancel(parent)
	w.cancel = cancel
	go w.loop(ctx)
}

func (w *AccountWorker) Stop() {
	if w.cancel != nil {
		w.cancel()
	}
	<-w.doneCh
}

func (w *AccountWorker) TriggerSync() {
	w.mu.Lock()
	w.manualPending = true
	w.lastHotAt = time.Now()
	w.mu.Unlock()
	select {
	case w.wakeupCh <- struct{}{}:
	default:
	}
}

// SyncNow 唤醒当前邮箱立即执行增量巡检，并在给定超时内等待本轮拉取落库完成
func (w *AccountWorker) SyncNow(ctx context.Context, timeout time.Duration) {
	w.mu.Lock()
	targetSeq := w.syncSeq + 1
	ch, ok := w.syncWaiters[targetSeq]
	if !ok {
		ch = make(chan struct{})
		w.syncWaiters[targetSeq] = ch
	}
	w.manualPending = true
	w.lastHotAt = time.Now()
	w.mu.Unlock()

	select {
	case w.wakeupCh <- struct{}{}:
	default:
	}

	if timeout <= 0 {
		return
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-ch:
	case <-w.doneCh:
	case <-ctx.Done():
	case <-timer.C:
	}
}

func (w *AccountWorker) markHotActivity() {
	w.mu.Lock()
	w.lastHotAt = time.Now()
	w.mu.Unlock()
}

func (w *AccountWorker) consumeManualPending() (manual bool, hot bool) {
	w.mu.Lock()
	manual = w.manualPending
	w.manualPending = false
	hot = !w.lastHotAt.IsZero() && time.Since(w.lastHotAt) <= 2*time.Minute
	w.mu.Unlock()
	return manual, hot
}

func (w *AccountWorker) isHotWindow() bool {
	w.mu.Lock()
	hot := !w.lastHotAt.IsZero() && time.Since(w.lastHotAt) <= 2*time.Minute
	w.mu.Unlock()
	return hot
}

func (w *AccountWorker) notifySyncCompleted() {
	w.mu.Lock()
	w.syncSeq++
	cur := w.syncSeq
	for seq, ch := range w.syncWaiters {
		if seq <= cur {
			close(ch)
			delete(w.syncWaiters, seq)
		}
	}
	w.mu.Unlock()
}

func (w *AccountWorker) EnqueueFlagOp(mailbox string, uid uint32, flag imap.Flag, add bool) {
	if strings.TrimSpace(mailbox) == "" {
		mailbox = "INBOX"
	}
	w.mu.Lock()
	w.flagOps = append(w.flagOps, flagMutation{mailbox: mailbox, uid: uid, flag: flag, add: add})
	w.mu.Unlock()
	select {
	case w.wakeupCh <- struct{}{}:
	default:
	}
}

func (w *AccountWorker) drainFlagOps() []flagMutation {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.flagOps) == 0 {
		return nil
	}
	ops := w.flagOps
	w.flagOps = nil
	return ops
}

func (w *AccountWorker) hasPendingFlagOps() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.flagOps) > 0
}

// GetSyncProgress 返回当前协程线程安全的全量历史同步进度快照
func (w *AccountWorker) GetSyncProgress() SyncProgress {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.syncProgress
}

func (w *AccountWorker) Wakeup() {
	select {
	case w.wakeupCh <- struct{}{}:
	default:
	}
}

func (w *AccountWorker) setSyncProgress(syncing bool, synced, total int) {
	w.mu.Lock()
	if syncing {
		w.syncProgress = SyncProgress{
			SyncingFull: true,
			SyncQueued:  false,
			Synced:      synced,
			Total:       total,
		}
	} else {
		w.syncProgress = SyncProgress{}
	}
	w.mu.Unlock()
}

func (w *AccountWorker) setSyncQueued(queued bool) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if queued {
		if !w.syncProgress.SyncingFull && !w.syncProgress.SyncQueued {
			w.syncProgress = SyncProgress{SyncQueued: true}
			return true
		}
		return false
	}
	if w.syncProgress.SyncQueued {
		w.syncProgress.SyncQueued = false
		return true
	}
	return false
}

func (w *AccountWorker) runFullHistoryOrQueue(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	unilateralCh <-chan struct{},
	supportsIdle bool,
	acc *store.Account,
	mbox *imap.SelectData,
) (*imap.SelectData, error) {
	if w.fullGate != nil && !w.fullGate.tryAcquire(w.accountID) {
		if w.setSyncQueued(true) {
			w.broadcastAccountUpdate()
		}
		return mbox, nil
	}
	wasQueued := w.setSyncQueued(false)
	if !w.GetSyncProgress().SyncingFull {
		w.setSyncProgress(true, 0, 0)
		if wasQueued {
			w.broadcastAccountUpdate()
		}
	}
	if w.fullGate != nil {
		defer w.fullGate.release(w.accountID)
	}
	return w.syncFullHistory(ctx, client, rawConn, unilateralCh, supportsIdle, acc, mbox)
}

func (w *AccountWorker) loop(ctx context.Context) {
	defer close(w.doneCh)

	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}

		acc, err := w.store.GetAccount(w.accountID)
		if err != nil || !acc.Enabled {
			_ = w.store.UpdateAccountStatus(w.accountID, "disabled", "", false)
			w.broadcastAccountUpdate()
			return
		}

		sessionStart := time.Now()
		err = w.runSession(ctx, acc)
		w.notifySyncCompleted()
		if ctx.Err() != nil {
			return
		}

		// 若会话曾经稳定存活超过 45 秒，重置退避时间以便偶发网络闪断时 1 秒极速重连
		if time.Since(sessionStart) > 45*time.Second {
			backoff = time.Second
		}

		settings, _ := w.store.GetSettings()
		proxyUsed := ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy)
		friendlyErr := HumanizeError(acc.Provider, acc.IMAPHost, proxyUsed, err)

		// 鉴权/密码错误熔断保护：立即停止自动定时重试，防止连续撞库触发腾讯/网易/Google 频率封禁
		if IsAuthFailure(err) {
			fusedMsg := friendlyErr + " 【已触发鉴权熔断：暂停后台自动重试防锁号，修改密码或手动点刷新后恢复】"
			log.Printf("[worker:%s] 触发鉴权熔断: %s", acc.Email, fusedMsg)
			_ = w.store.UpdateAccountStatus(w.accountID, "error", fusedMsg, false)
			w.broadcastAccountUpdate()

			select {
			case <-ctx.Done():
				return
			case <-w.wakeupCh:
				backoff = time.Second
				continue
			}
		}

		// 若长连接曾稳定运行后仅因代理/服务端空闲 EOF 回收，静默 1 秒极速重连不标红报错
		if time.Since(sessionStart) > 25*time.Second && isBenignDisconnect(err) {
			select {
			case <-ctx.Done():
				return
			case <-w.wakeupCh:
			case <-time.After(800 * time.Millisecond):
			}
			backoff = time.Second
			continue
		}

		log.Printf("[worker:%s] 会话中断 (%v)，将在 %s 后重连", acc.Email, friendlyErr, backoff)

		_ = w.store.UpdateAccountStatus(w.accountID, "error", friendlyErr, false)
		w.broadcastAccountUpdate()

		select {
		case <-ctx.Done():
			return
		case <-w.wakeupCh:
			// 用户手动点击了重连/立即同步，跳过等待立即重连
			backoff = time.Second
		case <-time.After(backoff):
			backoff *= 2
			if backoff > 30*time.Second {
				backoff = 30 * time.Second
			}
		}
	}
}

func (w *AccountWorker) runSession(ctx context.Context, acc *store.Account) error {
	defer func() {
		if w.fullGate != nil {
			w.fullGate.release(acc.ID)
		}
		if w.setSyncQueued(false) {
			w.broadcastAccountUpdate()
		}
	}()

	_ = w.store.UpdateAccountStatus(acc.ID, "connecting", "", false)
	w.broadcastAccountUpdate()

	pwd, err := w.store.DecryptAccountPassword(acc)
	if err != nil {
		return fmt.Errorf("解密本地保存的密码失败: %w", err)
	}

	settings, _ := w.store.GetSettings()
	proxyUsed := ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy)

	unilateralCh := make(chan struct{}, 1)
	unilateral := &imapclient.UnilateralDataHandler{
		Mailbox: func(data *imapclient.UnilateralDataMailbox) {
			if data.NumMessages != nil {
				select {
				case unilateralCh <- struct{}{}:
				default:
				}
			}
		},
	}

	client, rawConn, err := DialIMAPTLS(ctx, acc.IMAPHost, acc.IMAPPort, proxyUsed, unilateral)
	if err != nil {
		return err
	}
	defer func() {
		_ = rawConn.SetDeadline(time.Now().Add(2 * time.Second))
		_ = client.Close()
	}()

	// 1. 登录前若为网易邮箱且支持 ID，先发一次客户端声明；登录后再发一次，双重兼容网易各机房节点
	if NeedsNeteaseID(acc.Provider, acc.IMAPHost) {
		_ = sendClientID(client, rawConn)
	}

	_ = rawConn.SetDeadline(time.Now().Add(20 * time.Second))
	if err := client.Login(acc.Email, pwd).Wait(); err != nil {
		return err
	}

	if NeedsNeteaseID(acc.Provider, acc.IMAPHost) || client.Caps().Has(imap.CapID) {
		_ = sendClientID(client, rawConn)
	}

	spamMailbox := discoverSpamMailbox(client, rawConn)
	lastSpamCheck := time.Time{}

	_ = rawConn.SetDeadline(time.Now().Add(20 * time.Second))
	mbox, err := client.Select("INBOX", nil).Wait()
	if err != nil {
		return fmt.Errorf("打开收件箱 INBOX 失败: %w", err)
	}
	_ = rawConn.SetDeadline(time.Time{})

	// 2. 首次或重连后的增量同步（主收件箱 + 顺路建立垃圾箱防漏码基线 + 按需执行全量历史回填）
	if err := w.syncMailbox(ctx, client, rawConn, acc, mbox); err != nil {
		return err
	}
	if spamMailbox != "" {
		if reselected, sErr := w.syncSpamFolder(ctx, client, rawConn, acc, spamMailbox); sErr == nil && reselected != nil {
			mbox = reselected
			lastSpamCheck = time.Now()
		}
	}
	w.notifySyncCompleted()

	supportsIdle := client.Caps().Has(imap.CapIdle)

	if latestAcc, aErr := w.store.GetAccount(acc.ID); aErr == nil {
		if latestAcc.InitialFetchLimit == store.FullSyncFetchLimit && !latestAcc.FullSyncDone {
			updatedBox, fErr := w.runFullHistoryOrQueue(ctx, client, rawConn, unilateralCh, supportsIdle, latestAcc, mbox)
			if updatedBox != nil {
				mbox = updatedBox
			}
			if fErr != nil {
				return fErr
			}
		} else if latestAcc.InitialFetchLimit > 0 {
			if eErr := w.syncExpandedLimitIfNeeded(ctx, client, rawConn, latestAcc, mbox); eErr != nil {
				return eErr
			}
		}
	}

	// 3. 常驻循环：处理 Flag 回写 -> 进入 IMAP IDLE 实时阻塞等待（无 IDLE 邮局采用高频快照轮询）
	for {
		if ctx.Err() != nil {
			return nil
		}

		if err := w.flushFlagMutations(client, rawConn); err != nil {
			return err
		}

		_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", false)
		w.broadcastAccountUpdate()

		curSettings, _ := w.store.GetSettings()
		keepalive := time.Duration(curSettings.IdleKeepaliveSec) * time.Second
		if keepalive < 45*time.Second {
			keepalive = 55 * time.Second
		}

		gotUnilateral := false
		if supportsIdle {
			if err := w.waitInIdle(ctx, client, rawConn, unilateralCh, keepalive); err != nil {
				return err
			}
		} else {
			// QQ 邮箱 (imap.qq.com) 等不支持 IDLE 的邮局采用 5s 短间隔轮询（手动刷新或刚收信的热敏窗口提速至 3s）
			pollInterval := 5 * time.Second
			if w.isHotWindow() {
				pollInterval = 3 * time.Second
			}
			timer := time.NewTimer(pollInterval)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil
			case <-w.wakeupCh:
			case <-unilateralCh:
				gotUnilateral = true
			case <-timer.C:
			}
			timer.Stop()
		}

		if ctx.Err() != nil {
			return nil
		}

		manualWakeup, _ := w.consumeManualPending()

		if err := w.flushFlagMutations(client, rawConn); err != nil {
			return err
		}

		// 重新读取最新账号游标并拉取增量新邮件
		freshAcc, err := w.store.GetAccount(acc.ID)
		if err != nil {
			return err
		}

		needSearch := true
		if !supportsIdle || manualWakeup {
			// 非 IDLE 邮局（如 QQ 邮箱 XMIMAP4Server）或用户手动点刷新时，重新 SELECT INBOX 强制刷新服务端会话视图快照
			_ = rawConn.SetDeadline(time.Now().Add(15 * time.Second))
			refreshedBox, selErr := client.Select("INBOX", nil).Wait()
			_ = rawConn.SetDeadline(time.Time{})
			if selErr != nil {
				return fmt.Errorf("刷新收件箱快照失败: %w", selErr)
			}
			mbox = refreshedBox

			if freshAcc.UIDValidity != 0 && mbox.UIDValidity != 0 && freshAcc.UIDValidity != mbox.UIDValidity {
				if freshAcc.InitialFetchLimit == store.FullSyncFetchLimit {
					_ = w.store.SetAccountFullSyncDone(acc.ID, false)
					freshAcc.FullSyncDone = false
				}
				if err := w.syncMailbox(ctx, client, rawConn, freshAcc, mbox); err != nil {
					return err
				}
				needSearch = false
			} else if !supportsIdle && !manualWakeup && !gotUnilateral &&
				freshAcc.LastSyncedUID > 0 && mbox.UIDNext > 1 && uint32(mbox.UIDNext-1) <= freshAcc.LastSyncedUID {
				// 服务端分配的下一个 UID 未增长，无需额外发送 UID SEARCH，仅更新时间与保活状态
				_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
				needSearch = false
			}
		}

		if needSearch {
			if err := w.syncIncremental(ctx, client, rawConn, freshAcc, mbox.UIDValidity, false); err != nil {
				return err
			}
		}

		if latestAcc, gErr := w.store.GetAccount(acc.ID); gErr == nil {
			freshAcc = latestAcc
		}
		if freshAcc.InitialFetchLimit == store.FullSyncFetchLimit && !freshAcc.FullSyncDone {
			updatedBox, fErr := w.runFullHistoryOrQueue(ctx, client, rawConn, unilateralCh, supportsIdle, freshAcc, mbox)
			if updatedBox != nil {
				mbox = updatedBox
			}
			if fErr != nil {
				return fErr
			}
		} else {
			if w.fullGate != nil {
				w.fullGate.release(acc.ID)
			}
			if w.setSyncQueued(false) {
				w.broadcastAccountUpdate()
			}
		}

		// 手动点击同步时立即顺路扫描垃圾箱；常态下每 60 秒利用同一连接巡检一次垃圾箱（Spam/Junk）防漏码
		spamInterval := 60 * time.Second
		if w.isHotWindow() {
			spamInterval = 30 * time.Second
		}
		if spamMailbox != "" && (manualWakeup || time.Since(lastSpamCheck) >= spamInterval) {
			latestAcc, gErr := w.store.GetAccount(acc.ID)
			if gErr == nil {
				freshAcc = latestAcc
			}
			if reselected, sErr := w.syncSpamFolder(ctx, client, rawConn, freshAcc, spamMailbox); sErr != nil {
				return sErr
			} else if reselected != nil {
				mbox = reselected
			}
			lastSpamCheck = time.Now()
		}

		w.notifySyncCompleted()
	}
}

func (w *AccountWorker) waitInIdle(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	unilateralCh <-chan struct{},
	keepalive time.Duration,
) error {
	_ = rawConn.SetDeadline(time.Now().Add(15 * time.Second))
	idleCmd, err := client.Idle()
	if err != nil {
		return fmt.Errorf("进入 IMAP IDLE 失败: %w", err)
	}
	// IDLE 阻塞等待期间清空固定超时，由 keepalive 定时器主动唤醒
	_ = rawConn.SetDeadline(time.Time{})

	stopIdleDone := make(chan struct{})
	go func() {
		timer := time.NewTimer(keepalive)
		defer timer.Stop()

		select {
		case <-ctx.Done():
		case <-unilateralCh:
		case <-w.wakeupCh:
		case <-timer.C:
		case <-stopIdleDone:
			return
		}
		// 设置退出 IDLE 时的 10 秒死锁保护超时，若代理或 NAT 已静默断流将立即触发超时重连
		_ = rawConn.SetDeadline(time.Now().Add(10 * time.Second))
		_ = idleCmd.Close()
	}()

	waitErr := idleCmd.Wait()
	close(stopIdleDone)
	_ = rawConn.SetDeadline(time.Time{})
	return waitErr
}

func (w *AccountWorker) syncMailbox(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	mbox *imap.SelectData,
) error {
	_ = w.store.UpdateAccountStatus(acc.ID, "syncing", "", false)
	w.broadcastAccountUpdate()

	lastUID := acc.LastSyncedUID
	if acc.UIDValidity != 0 && mbox.UIDValidity != 0 && acc.UIDValidity != mbox.UIDValidity {
		lastUID = 0
		if acc.InitialFetchLimit == store.FullSyncFetchLimit {
			_ = w.store.SetAccountFullSyncDone(acc.ID, false)
			acc.FullSyncDone = false
		}
	}

	// 首次接入该账号：先拉取末尾最新邮件秒级呈现（全量模式先拉最新 50 封建立实时游标，随后由 syncFullHistory 倒序回填全部历史），静默入库不弹系统通知
	if lastUID == 0 {
		if mbox.NumMessages == 0 {
			var initUID uint32
			if mbox.UIDNext > 1 {
				initUID = uint32(mbox.UIDNext - 1)
			}
			return w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, initUID)
		}

		limit := uint32(50)
		if acc.InitialFetchLimit > 0 {
			limit = uint32(acc.InitialFetchLimit)
		}
		startSeq := uint32(1)
		if mbox.NumMessages > limit {
			startSeq = mbox.NumMessages - limit + 1
		}

		var seqSet imap.SeqSet
		seqSet.AddRange(startSeq, mbox.NumMessages)

		_ = rawConn.SetDeadline(time.Now().Add(30 * time.Second))
		searchData, err := client.Search(&imap.SearchCriteria{
			SeqNum: []imap.SeqSet{seqSet},
		}, nil).Wait()
		_ = rawConn.SetDeadline(time.Time{})
		if err != nil {
			// 若部分服务器对 SeqNum Search 表现特殊，直接按 SeqSet Fetch UID
			uids, fErr := fetchUIDsBySeqSet(client, rawConn, seqSet)
			if fErr != nil {
				return fErr
			}
			return w.fetchAndSaveUIDs(ctx, client, rawConn, acc, mbox.UIDValidity, uids, true)
		}

		seqNums := searchData.AllSeqNums()
		if len(seqNums) == 0 {
			return w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, 0)
		}
		uids, err := fetchUIDsBySeqSet(client, rawConn, seqSet)
		if err != nil {
			return err
		}
		return w.fetchAndSaveUIDs(ctx, client, rawConn, acc, mbox.UIDValidity, uids, true)
	}

	return w.syncIncremental(ctx, client, rawConn, acc, mbox.UIDValidity, false)
}

func (w *AccountWorker) syncIncremental(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	uidValidity uint32,
	isInitial bool,
) error {
	var uidSet imap.UIDSet
	uidSet.AddRange(imap.UID(acc.LastSyncedUID+1), 0)

	_ = rawConn.SetDeadline(time.Now().Add(20 * time.Second))
	searchData, err := client.UIDSearch(&imap.SearchCriteria{
		UID: []imap.UIDSet{uidSet},
	}, nil).Wait()
	_ = rawConn.SetDeadline(time.Time{})
	if err != nil {
		return fmt.Errorf("检索增量新邮件 UID 失败: %w", err)
	}

	// 严格过滤 uid > LastSyncedUID（规避 RFC 3501 中 (last+1):* 返回最后一封已同步邮件的协议陷阱）
	var newUIDs []imap.UID
	for _, u := range searchData.AllUIDs() {
		if uint32(u) > acc.LastSyncedUID {
			newUIDs = append(newUIDs, u)
		}
	}

	if len(newUIDs) == 0 {
		_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
		return nil
	}

	_ = w.store.UpdateAccountStatus(acc.ID, "syncing", "", false)
	w.broadcastAccountUpdate()

	return w.fetchAndSaveUIDs(ctx, client, rawConn, acc, uidValidity, newUIDs, isInitial)
}

func (w *AccountWorker) fetchAndSaveUIDs(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	uidValidity uint32,
	uids []imap.UID,
	isInitial bool,
) error {
	return w.fetchAndSaveUIDsInMailbox(ctx, client, rawConn, acc, "INBOX", uidValidity, acc.LastSyncedUID, uids, isInitial)
}

func (w *AccountWorker) fetchAndSaveUIDsInMailbox(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	mailbox string,
	uidValidity uint32,
	baseLastUID uint32,
	uids []imap.UID,
	isInitial bool,
) error {
	if strings.TrimSpace(mailbox) == "" {
		mailbox = "INBOX"
	}
	isInbox := strings.EqualFold(mailbox, "INBOX")
	maxUID := baseLastUID
	var newlyArrived []store.MessageSummary

	for start := 0; start < len(uids); start += fetchBatchSize {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		end := start + fetchBatchSize
		if end > len(uids) {
			end = len(uids)
		}
		batch := uids[start:end]

		insertedBatch, _, batchMaxUID, err := w.fetchAndPersistBatch(ctx, client, rawConn, acc, mailbox, batch, false)
		if len(insertedBatch) > 0 {
			newlyArrived = append(newlyArrived, insertedBatch...)
		}
		if err != nil {
			// 若前序批次或前序子批已有新邮件成功落库，断线返回前先广播并推送，避免重连幂等查重后漏推
			w.dispatchNewlyArrived(newlyArrived, isInitial)
			return err
		}
		if batchMaxUID > maxUID {
			maxUID = batchMaxUID
		}

		if maxUID > baseLastUID {
			if isInbox {
				_ = w.store.UpdateAccountCursor(acc.ID, uidValidity, maxUID)
				acc.LastSyncedUID = maxUID
			} else {
				_ = w.store.UpdateFolderCursor(acc.ID, mailbox, uidValidity, maxUID)
			}
			baseLastUID = maxUID
		}
	}

	if isInbox {
		_ = w.store.UpdateAccountCursor(acc.ID, uidValidity, maxUID)
	} else {
		_ = w.store.UpdateFolderCursor(acc.ID, mailbox, uidValidity, maxUID)
	}
	_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
	w.broadcastAccountUpdate()

	w.dispatchNewlyArrived(newlyArrived, isInitial)
	return nil
}

func (w *AccountWorker) dispatchNewlyArrived(newlyArrived []store.MessageSummary, isInitial bool) {
	if len(newlyArrived) == 0 {
		return
	}
	w.markHotActivity()
	for _, item := range newlyArrived {
		w.hub.Broadcast("new_message", item)
	}
	if !isInitial {
		// 过滤已被用户设为静音（Mute）的联系人会话，静默入库不触发弹窗与手机推送
		var unmuted []store.MessageSummary
		for _, m := range newlyArrived {
			sKey := store.ComputeSenderKey(m.FromAddress, m.FromName)
			if !w.store.IsSenderMuted(sKey) {
				unmuted = append(unmuted, m)
			}
		}

		settings, _ := w.store.GetSettings()
		proxyForPush := ResolveEffectiveProxy("auto_proxy", "", settings.GlobalProxy)

		if len(unmuted) > 0 {
			if settings.DesktopNotify {
				notify.SendDesktopNotifications(unmuted, settings.NotifySound, settings.AutoCopyOTP)
			}
			if settings.BarkEnabled && strings.TrimSpace(settings.BarkURL) != "" {
				barkMsgs := append([]store.MessageSummary(nil), unmuted...)
				barkCfg := notify.BarkConfig{
					Enabled:     settings.BarkEnabled,
					ServerOrKey: settings.BarkURL,
					OnlyOTP:     settings.BarkOnlyOTP,
					AutoCopy:    settings.BarkAutoCopy,
					PublicURL:   settings.PublicURL,
					ProxyURL:    proxyForPush,
				}
				go func() {
					if bErr := notify.SendBarkNotifications(context.Background(), barkMsgs, barkCfg); bErr != nil {
						log.Printf("[bark] 推送失败: %v", bErr)
					}
				}()
			}
			if settings.TGBotEnabled && strings.TrimSpace(settings.TGBotToken) != "" && strings.TrimSpace(settings.TGChatID) != "" {
				tgMsgs := append([]store.MessageSummary(nil), unmuted...)
				tgCfg := notify.TGBotConfig{
					Enabled:   settings.TGBotEnabled,
					BotToken:  settings.TGBotToken,
					ChatID:    settings.TGChatID,
					OnlyOTP:   settings.TGOnlyOTP,
					PublicURL: settings.PublicURL,
					ProxyURL:  proxyForPush,
				}
				go func() {
					if tErr := notify.SendTelegramBotNotifications(context.Background(), tgMsgs, tgCfg); tErr != nil {
						log.Printf("[tgbot] 推送失败: %v", tErr)
					}
				}()
			}
		}
		if settings.AutoPretranslate && !settings.DisableOnlineTranslate {
			limit := len(newlyArrived)
			if limit > 3 {
				limit = 3
			}
			targets := append([]store.MessageSummary(nil), newlyArrived[:limit]...)
			go w.pretranslateNewMessages(targets, proxyForPush)
		}
	}
}

func (w *AccountWorker) fetchAndPersistBatch(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	mailbox string,
	batch []imap.UID,
	silentHistory bool,
) ([]store.MessageSummary, []uint32, uint32, error) {
	if len(batch) == 0 {
		return nil, nil, 0, nil
	}
	var batchSet imap.UIDSet
	batchSet.AddNum(batch...)

	// 第一阶段：获取信封、Flags、大小与 BodyStructure，区分常规邮件与 >5MB 超大邮件
	_ = rawConn.SetDeadline(time.Now().Add(30 * time.Second))
	metaList, err := client.Fetch(batchSet, &imap.FetchOptions{
		UID:           true,
		Flags:         true,
		RFC822Size:    true,
		InternalDate:  true,
		Envelope:      true,
		BodyStructure: &imap.FetchItemBodyStructure{Extended: true},
	}).Collect()
	_ = rawConn.SetDeadline(time.Time{})
	if err != nil {
		return nil, nil, 0, fmt.Errorf("拉取邮件元数据失败: %w", err)
	}

	var normalMetas []*imapclient.FetchMessageBuffer
	var largeMetas []*imapclient.FetchMessageBuffer
	for _, m := range metaList {
		if m.UID == 0 {
			continue
		}
		if m.RFC822Size > largeMessageThreshold {
			largeMetas = append(largeMetas, m)
		} else {
			normalMetas = append(normalMetas, m)
		}
	}

	var insertedList []store.MessageSummary
	processedUIDs := make([]uint32, 0, len(batch))
	var batchMaxUID uint32

	// 第二阶段 A：按单次 <= 8MB 字节预算动态拆分子批拉取常规邮件正文（既保持小邮件单次批量速度，又杜绝多封数 MB 邮件叠加冲高内存）
	for _, subUIDs := range chunkNormalUIDsByBytes(normalMetas, maxBatchFetchBytes) {
		if ctx.Err() != nil {
			return insertedList, processedUIDs, batchMaxUID, ctx.Err()
		}
		var normalSet imap.UIDSet
		normalSet.AddNum(subUIDs...)
		wholeBodySec := &imap.FetchItemBodySection{Peek: true}

		_ = rawConn.SetDeadline(time.Now().Add(60 * time.Second))
		fullList, err := client.Fetch(normalSet, &imap.FetchOptions{
			UID:          true,
			Flags:        true,
			RFC822Size:   true,
			InternalDate: true,
			BodySection:  []*imap.FetchItemBodySection{wholeBodySec},
		}).Collect()
		_ = rawConn.SetDeadline(time.Time{})
		if err != nil {
			return insertedList, processedUIDs, batchMaxUID, fmt.Errorf("拉取邮件正文失败: %w", err)
		}

		for _, msgBuf := range fullList {
			if msgBuf.UID == 0 {
				continue
			}
			processedUIDs = append(processedUIDs, uint32(msgBuf.UID))
			if uint32(msgBuf.UID) > batchMaxUID {
				batchMaxUID = uint32(msgBuf.UID)
			}
			rawBytes := msgBuf.FindBodySection(wholeBodySec)
			if len(rawBytes) == 0 {
				continue
			}
			parsed, pErr := ParseRawMessage(rawBytes, w.attachmentsDir, acc.ID, uint32(msgBuf.UID), msgBuf.InternalDate)
			if pErr != nil {
				log.Printf("[worker:%s] 解析 UID=%d 失败: %v", acc.Email, msgBuf.UID, pErr)
				continue
			}
			// 结合收件账号本身地址再次提取验证码，自动排除像 1815974036@qq.com 这样不带域名的纯数字 QQ 称呼
			parsed.OTPCode = otp.ExtractWithHints(parsed.Subject, parsed.TextBody, parsed.HTMLBody, acc.Email, parsed.ToAddress)
			summary, inserted := w.persistParsedMessage(acc, mailbox, msgBuf.UID, msgBuf.Flags, msgBuf.RFC822Size, parsed, silentHistory)
			if inserted && summary != nil {
				insertedList = append(insertedList, *summary)
			}
		}
	}

	// 第二阶段 B：超大邮件只拉取文本分片，大附件保留 PartID 按需下载
	for _, lm := range largeMetas {
		if lm.UID == 0 {
			continue
		}
		summary, inserted, lErr := w.fetchAndSaveLargeMessage(client, rawConn, acc, mailbox, lm, silentHistory)
		if lErr != nil {
			log.Printf("[worker:%s] 拉取大邮件 UID=%d 失败: %v", acc.Email, lm.UID, lErr)
			continue
		}
		processedUIDs = append(processedUIDs, uint32(lm.UID))
		if uint32(lm.UID) > batchMaxUID {
			batchMaxUID = uint32(lm.UID)
		}
		if inserted && summary != nil {
			insertedList = append(insertedList, *summary)
		}
	}

	return insertedList, processedUIDs, batchMaxUID, nil
}

// syncFullHistory 以滑动序号窗口 + UID 差集倒序分批方式补齐收件箱全部历史邮件，支持新邮件实时插队、静默防轰炸与断网重启断点续传
func (w *AccountWorker) syncFullHistory(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	unilateralCh <-chan struct{},
	supportsIdle bool,
	acc *store.Account,
	mbox *imap.SelectData,
) (*imap.SelectData, error) {
	_ = rawConn.SetDeadline(time.Now().Add(20 * time.Second))
	refreshed, err := client.Select("INBOX", nil).Wait()
	_ = rawConn.SetDeadline(time.Time{})
	if err != nil {
		return mbox, fmt.Errorf("全量同步打开收件箱失败: %w", err)
	}
	mbox = refreshed

	if mbox.NumMessages == 0 {
		if acc.LastSyncedUID == 0 && mbox.UIDNext > 1 {
			_ = w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, uint32(mbox.UIDNext-1))
		}
		_ = w.store.SetAccountFullSyncDone(acc.ID, true)
		w.setSyncProgress(false, 0, 0)
		_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
		w.broadcastAccountUpdate()
		w.hub.Broadcast("history_sync_progress", map[string]any{
			"account_id": acc.ID,
			"synced":     0,
			"total":      0,
			"done":       true,
		})
		return mbox, nil
	}

	localSet, err := w.store.ListSyncedRemoteUIDs(acc.ID, "INBOX")
	if err != nil {
		return mbox, fmt.Errorf("查询本地已存邮件 UID 失败: %w", err)
	}

	totalTarget := int(mbox.NumMessages)
	if len(localSet) > totalTarget {
		totalTarget = len(localSet)
	}
	w.setSyncProgress(true, len(localSet), totalTarget)
	_ = w.store.UpdateAccountStatus(acc.ID, "syncing", "", false)
	w.broadcastAccountUpdate()
	defer w.setSyncProgress(false, 0, 0)

	windowHigh := mbox.NumMessages
	batchesSinceNewCheck := 0
	hadSkippedFailure := false

	for windowHigh >= 1 {
		if ctx.Err() != nil {
			return mbox, ctx.Err()
		}
		curAcc, aErr := w.store.GetAccount(acc.ID)
		if aErr != nil || !curAcc.Enabled || curAcc.InitialFetchLimit != store.FullSyncFetchLimit {
			return mbox, nil
		}
		acc = curAcc

		var windowLow uint32 = 1
		if windowHigh > uidWindowSize {
			windowLow = windowHigh - uidWindowSize + 1
		}

		var seqSet imap.SeqSet
		seqSet.AddRange(windowLow, windowHigh)
		windowUIDs, fErr := fetchUIDsBySeqSet(client, rawConn, seqSet)
		if fErr != nil {
			// 若同步期间远端有邮件被外部客户端删除导致 windowHigh 超出最新 NumMessages，刷新快照后自适应校准
			_ = rawConn.SetDeadline(time.Now().Add(15 * time.Second))
			reBox, selErr := client.Select("INBOX", nil).Wait()
			_ = rawConn.SetDeadline(time.Time{})
			if selErr != nil {
				return mbox, fErr
			}
			mbox = reBox
			if mbox.NumMessages == 0 {
				break
			}
			if windowHigh > mbox.NumMessages {
				windowHigh = mbox.NumMessages
				continue
			}
			return mbox, fErr
		}

		missingUIDs := filterAndSortMissingUIDs(windowUIDs, localSet)
		for start := 0; start < len(missingUIDs); start += fetchBatchSize {
			if ctx.Err() != nil {
				return mbox, ctx.Err()
			}
			end := start + fetchBatchSize
			if end > len(missingUIDs) {
				end = len(missingUIDs)
			}
			batch := missingUIDs[start:end]

			insertedBatch, processedUIDs, batchMaxUID, bErr := w.fetchAndPersistBatch(ctx, client, rawConn, acc, "INBOX", batch, true)
			if bErr != nil {
				return mbox, bErr
			}
			for _, u := range processedUIDs {
				localSet[u] = struct{}{}
			}
			if len(processedUIDs) < len(batch) {
				hadSkippedFailure = true
			}
			if batchMaxUID > acc.LastSyncedUID {
				_ = w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, batchMaxUID)
				acc.LastSyncedUID = batchMaxUID
			}

			syncedCount := len(localSet)
			if syncedCount > totalTarget {
				totalTarget = syncedCount
			}
			w.setSyncProgress(true, syncedCount, totalTarget)
			w.broadcastAccountUpdate()
			if len(insertedBatch) > 0 {
				w.hub.Broadcast("history_sync_progress", map[string]any{
					"account_id": acc.ID,
					"synced":     syncedCount,
					"total":      totalTarget,
					"inserted":   len(insertedBatch),
					"done":       false,
				})
			}

			// 实时抢占：处理挂起的本地已读/星标回写，并检测新到达邮件插队拉取（保障全量同步期间验证码秒到）
			if w.hasPendingFlagOps() {
				if flErr := w.flushFlagMutations(client, rawConn); flErr != nil {
					return mbox, flErr
				}
			}

			batchesSinceNewCheck++
			gotNewSignal := false
			select {
			case <-unilateralCh:
				gotNewSignal = true
			default:
			}
			if gotNewSignal || (!supportsIdle && batchesSinceNewCheck >= 3) {
				batchesSinceNewCheck = 0
				_ = rawConn.SetDeadline(time.Now().Add(15 * time.Second))
				if liveBox, sErr := client.Select("INBOX", nil).Wait(); sErr == nil {
					mbox = liveBox
					if int(mbox.NumMessages) > totalTarget {
						totalTarget = int(mbox.NumMessages)
					}
				}
				_ = rawConn.SetDeadline(time.Time{})
				if incErr := w.syncIncremental(ctx, client, rawConn, acc, mbox.UIDValidity, false); incErr != nil {
					return mbox, incErr
				}
				if refreshedSet, lErr := w.store.ListSyncedRemoteUIDs(acc.ID, "INBOX"); lErr == nil {
					for k := range refreshedSet {
						localSet[k] = struct{}{}
					}
				}
			}
		}

		nextHigh, hasMore := nextHistoryWindowHigh(windowLow, windowHigh, uidWindowOverlap)
		if !hasMore {
			break
		}
		windowHigh = nextHigh
	}

	if !hadSkippedFailure {
		_ = w.store.SetAccountFullSyncDone(acc.ID, true)
	}
	w.setSyncProgress(false, 0, 0)
	_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
	w.broadcastAccountUpdate()
	w.hub.Broadcast("history_sync_progress", map[string]any{
		"account_id": acc.ID,
		"synced":     len(localSet),
		"total":      totalTarget,
		"done":       !hadSkippedFailure,
	})
	return mbox, nil
}

// syncExpandedLimitIfNeeded 当存量账号将定量拉取上限调大（如 50 -> 200/500）时，按差集倒序静默补齐末尾窗口缺失邮件
func (w *AccountWorker) syncExpandedLimitIfNeeded(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	mbox *imap.SelectData,
) error {
	if acc == nil || mbox == nil || acc.LastSyncedUID == 0 || acc.InitialFetchLimit <= 0 || mbox.NumMessages == 0 {
		return nil
	}
	localSet, err := w.store.ListSyncedRemoteUIDs(acc.ID, "INBOX")
	if err != nil {
		return nil
	}
	limit := uint32(acc.InitialFetchLimit)
	targetCount := limit
	if mbox.NumMessages < targetCount {
		targetCount = mbox.NumMessages
	}
	if uint32(len(localSet)) >= targetCount {
		return nil
	}
	startSeq := uint32(1)
	if mbox.NumMessages > limit {
		startSeq = mbox.NumMessages - limit + 1
	}
	var seqSet imap.SeqSet
	seqSet.AddRange(startSeq, mbox.NumMessages)
	windowUIDs, fErr := fetchUIDsBySeqSet(client, rawConn, seqSet)
	if fErr != nil {
		return nil
	}
	missingUIDs := filterAndSortMissingUIDs(windowUIDs, localSet)
	if len(missingUIDs) == 0 {
		return nil
	}
	_ = w.store.UpdateAccountStatus(acc.ID, "syncing", "", false)
	w.broadcastAccountUpdate()
	totalInserted := 0
	for start := 0; start < len(missingUIDs); start += fetchBatchSize {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		end := start + fetchBatchSize
		if end > len(missingUIDs) {
			end = len(missingUIDs)
		}
		insertedBatch, _, batchMaxUID, bErr := w.fetchAndPersistBatch(ctx, client, rawConn, acc, "INBOX", missingUIDs[start:end], true)
		if bErr != nil {
			return bErr
		}
		if batchMaxUID > acc.LastSyncedUID {
			_ = w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, batchMaxUID)
			acc.LastSyncedUID = batchMaxUID
		}
		totalInserted += len(insertedBatch)
	}
	_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
	w.broadcastAccountUpdate()
	if totalInserted > 0 && w.hub != nil {
		w.hub.Broadcast("history_sync_progress", map[string]any{
			"account_id": acc.ID,
			"synced":     len(localSet) + totalInserted,
			"total":      int(targetCount),
			"inserted":   totalInserted,
			"done":       true,
		})
	}
	return nil
}

func (w *AccountWorker) fetchAndSaveLargeMessage(
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	mailbox string,
	meta *imapclient.FetchMessageBuffer,
	silentHistory bool,
) (*store.MessageSummary, bool, error) {
	textSpecs, atts := InspectBodyStructure(meta.BodyStructure)

	var sections []*imap.FetchItemBodySection
	specBySec := make(map[*imap.FetchItemBodySection]TextPartSpec)
	for _, sp := range textSpecs {
		sec := &imap.FetchItemBodySection{
			Part: sp.Path,
			Peek: true,
		}
		sections = append(sections, sec)
		specBySec[sec] = sp
	}

	var plainParts, htmlParts []string
	if len(sections) > 0 {
		var uSet imap.UIDSet
		uSet.AddNum(meta.UID)
		_ = rawConn.SetDeadline(time.Now().Add(45 * time.Second))
		partBufs, err := client.Fetch(uSet, &imap.FetchOptions{
			UID:         true,
			BodySection: sections,
		}).Collect()
		_ = rawConn.SetDeadline(time.Time{})
		if err != nil {
			return nil, false, fmt.Errorf("拉取大邮件正文分片失败: %w", err)
		}
		if len(partBufs) > 0 {
			pb := partBufs[0]
			for _, sec := range sections {
				rawPart := pb.FindBodySection(sec)
				if len(rawPart) == 0 {
					continue
				}
				sp := specBySec[sec]
				decoded, decErr := DecodePartBytes(rawPart, sp.Encoding, sp.Charset)
				if decErr != nil {
					continue
				}
				if sp.Media == "text/plain" {
					plainParts = append(plainParts, ensureUTF8(decoded))
				} else if sp.Media == "text/html" {
					htmlParts = append(htmlParts, ensureUTF8(decoded))
				}
			}
		}
	}

	parsed := &ParsedMessage{
		ReceivedAt:  meta.InternalDate,
		Attachments: atts,
	}
	if meta.Envelope != nil {
		parsed.MessageID = meta.Envelope.MessageID
		parsed.Subject = meta.Envelope.Subject
		if !meta.Envelope.Date.IsZero() {
			parsed.ReceivedAt = meta.Envelope.Date
		}
		if len(meta.Envelope.From) > 0 {
			parsed.FromName = meta.Envelope.From[0].Name
			parsed.FromAddress = meta.Envelope.From[0].Addr()
		}
		if len(meta.Envelope.To) > 0 {
			toAddrs := make([]string, 0, len(meta.Envelope.To))
			for _, a := range meta.Envelope.To {
				if addr := strings.TrimSpace(a.Addr()); addr != "" {
					toAddrs = append(toAddrs, addr)
				}
			}
			parsed.ToAddress = strings.Join(toAddrs, ", ")
		}
	}
	parsed.TextBody = joinTrimmed(plainParts, "\n\n")
	parsed.HTMLBody = joinTrimmed(htmlParts, "\n")
	if parsed.TextBody == "" && parsed.HTMLBody != "" {
		parsed.TextBody = htmlToPlainSnippet(parsed.HTMLBody, 0)
	}
	parsed.Snippet = buildSnippet(parsed.TextBody, parsed.HTMLBody)
	parsed.OTPCode = otp.ExtractWithHints(parsed.Subject, parsed.TextBody, parsed.HTMLBody, acc.Email, parsed.ToAddress)
	parsed.VerifyURL = otp.ExtractVerifyURL(parsed.Subject, parsed.TextBody, parsed.HTMLBody)
	for _, a := range atts {
		if !a.IsInline {
			parsed.HasAttachments = true
			break
		}
	}

	summary, inserted := w.persistParsedMessage(acc, mailbox, meta.UID, meta.Flags, meta.RFC822Size, parsed, silentHistory)
	return summary, inserted, nil
}

func (w *AccountWorker) persistParsedMessage(
	acc *store.Account,
	mailbox string,
	uid imap.UID,
	flags []imap.Flag,
	rawSize int64,
	parsed *ParsedMessage,
	silentHistory bool,
) (*store.MessageSummary, bool) {
	if strings.TrimSpace(mailbox) == "" {
		mailbox = "INBOX"
	}
	isRead := hasFlag(flags, imap.FlagSeen)
	isStarred := hasFlag(flags, imap.FlagFlagged)

	if silentHistory && w.hub != nil {
		w.hub.BeginSilentIngest()
		defer w.hub.EndSilentIngest()
	}

	msgID, inserted, err := w.store.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        mailbox,
		UID:            uint32(uid),
		MessageID:      parsed.MessageID,
		Subject:        parsed.Subject,
		FromName:       parsed.FromName,
		FromAddress:    parsed.FromAddress,
		ToAddress:      parsed.ToAddress,
		ReceivedAt:     parsed.ReceivedAt,
		Snippet:        parsed.Snippet,
		TextBody:       parsed.TextBody,
		HTMLBody:       parsed.HTMLBody,
		OTPCode:        parsed.OTPCode,
		VerifyURL:      parsed.VerifyURL,
		Direction:      "inbound",
		IsRead:         isRead,
		IsStarred:      isStarred,
		HasAttachments: parsed.HasAttachments,
		RawSize:        rawSize,
		Attachments:    parsed.Attachments,
	})
	if err != nil || !inserted {
		return nil, false
	}
	if silentHistory && w.hub != nil {
		w.hub.SuppressMessageBroadcast(msgID)
	}

	return &store.MessageSummary{
		ID:              msgID,
		AccountID:       acc.ID,
		AccountEmail:    acc.Email,
		AccountName:     acc.DisplayName,
		AccountProvider: acc.Provider,
		Mailbox:         mailbox,
		UID:             uint32(uid),
		MessageID:       parsed.MessageID,
		Subject:         parsed.Subject,
		FromName:        parsed.FromName,
		FromAddress:     parsed.FromAddress,
		ToAddress:       parsed.ToAddress,
		ReceivedAt:      parsed.ReceivedAt,
		Snippet:         parsed.Snippet,
		OTPCode:         parsed.OTPCode,
		VerifyURL:       parsed.VerifyURL,
		IsRead:          isRead,
		IsStarred:       isStarred,
		HasAttachments:  parsed.HasAttachments,
		RawSize:         rawSize,
	}, true
}

func (w *AccountWorker) flushFlagMutations(client *imapclient.Client, rawConn net.Conn) error {
	ops := w.drainFlagOps()
	if len(ops) == 0 {
		return nil
	}
	currentBox := "INBOX"
	for _, op := range ops {
		if op.uid == 0 {
			continue
		}
		targetBox := strings.TrimSpace(op.mailbox)
		if targetBox == "" {
			targetBox = "INBOX"
		}
		if !strings.EqualFold(targetBox, currentBox) {
			_ = rawConn.SetDeadline(time.Now().Add(12 * time.Second))
			_, selErr := client.Select(targetBox, nil).Wait()
			_ = rawConn.SetDeadline(time.Time{})
			if selErr != nil {
				continue
			}
			currentBox = targetBox
		}

		var uSet imap.UIDSet
		uSet.AddNum(imap.UID(op.uid))
		storeOp := imap.StoreFlagsDel
		if op.add {
			storeOp = imap.StoreFlagsAdd
		}
		_ = rawConn.SetDeadline(time.Now().Add(12 * time.Second))
		err := client.Store(uSet, &imap.StoreFlags{
			Op:     storeOp,
			Silent: true,
			Flags:  []imap.Flag{op.flag},
		}, nil).Close()
		_ = rawConn.SetDeadline(time.Time{})
		if err != nil {
			log.Printf("[worker:%d] 同步远端 Flag (%s) 失败: %v", w.accountID, op.flag, err)
		}
	}
	if !strings.EqualFold(currentBox, "INBOX") {
		_ = rawConn.SetDeadline(time.Now().Add(12 * time.Second))
		_, err := client.Select("INBOX", nil).Wait()
		_ = rawConn.SetDeadline(time.Time{})
		if err != nil {
			return fmt.Errorf("恢复选中收件箱 INBOX 失败: %w", err)
		}
	}
	return nil
}

// discoverSpamMailbox 自动发现账号的垃圾邮件文件夹（优先匹配 RFC 6154 \Junk 属性，回退匹配常见垃圾箱名称）
func discoverSpamMailbox(client *imapclient.Client, rawConn net.Conn) string {
	_ = rawConn.SetDeadline(time.Now().Add(12 * time.Second))
	boxes, err := client.List("", "*", nil).Collect()
	_ = rawConn.SetDeadline(time.Time{})
	if err != nil || len(boxes) == 0 {
		return ""
	}

	for _, b := range boxes {
		for _, attr := range b.Attrs {
			if attr == imap.MailboxAttrJunk {
				return b.Mailbox
			}
		}
	}

	knownNames := map[string]bool{
		"[gmail]/spam": true,
		"[gmail]/垃圾邮件": true,
		"junk":         true,
		"spam":         true,
		"junk e-mail":  true,
		"junk mail":    true,
		"垃圾邮件":         true,
		"垃圾箱":          true,
	}
	for _, b := range boxes {
		lower := strings.ToLower(strings.TrimSpace(b.Mailbox))
		if lower != "inbox" && knownNames[lower] {
			return b.Mailbox
		}
	}
	return ""
}

// syncSpamFolder 复用当前 IMAP 连接低频只读扫描垃圾箱增量新邮件（防验证码误入垃圾箱漏收），执行完毕后恢复选中 INBOX
func (w *AccountWorker) syncSpamFolder(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	spamMailbox string,
) (*imap.SelectData, error) {
	reselectInbox := func() (*imap.SelectData, error) {
		_ = rawConn.SetDeadline(time.Now().Add(15 * time.Second))
		inboxData, err := client.Select("INBOX", nil).Wait()
		_ = rawConn.SetDeadline(time.Time{})
		if err != nil {
			return nil, fmt.Errorf("从垃圾箱切回收件箱 INBOX 失败: %w", err)
		}
		return inboxData, nil
	}

	_ = rawConn.SetDeadline(time.Now().Add(15 * time.Second))
	spamData, err := client.Select(spamMailbox, &imap.SelectOptions{ReadOnly: true}).Wait()
	_ = rawConn.SetDeadline(time.Time{})
	if err != nil {
		return reselectInbox()
	}

	savedValidity, lastUID, exists := w.store.GetFolderCursor(acc.ID, spamMailbox)
	if exists && savedValidity != 0 && spamData.UIDValidity != 0 && savedValidity != spamData.UIDValidity {
		exists = false
		lastUID = 0
	}

	if !exists {
		if spamData.NumMessages == 0 {
			var initUID uint32
			if spamData.UIDNext > 1 {
				initUID = uint32(spamData.UIDNext - 1)
			}
			_ = w.store.UpdateFolderCursor(acc.ID, spamMailbox, spamData.UIDValidity, initUID)
			return reselectInbox()
		}
		// 首次挂载仅静默拉取垃圾箱末尾最新 8 封建立基线，不触发历史通知轰炸
		limit := uint32(8)
		startSeq := uint32(1)
		if spamData.NumMessages > limit {
			startSeq = spamData.NumMessages - limit + 1
		}
		var seqSet imap.SeqSet
		seqSet.AddRange(startSeq, spamData.NumMessages)
		if uids, fErr := fetchUIDsBySeqSet(client, rawConn, seqSet); fErr == nil && len(uids) > 0 {
			_ = w.fetchAndSaveUIDsInMailbox(ctx, client, rawConn, acc, spamMailbox, spamData.UIDValidity, 0, uids, true)
		}
		return reselectInbox()
	}

	var uidSet imap.UIDSet
	uidSet.AddRange(imap.UID(lastUID+1), 0)
	_ = rawConn.SetDeadline(time.Now().Add(15 * time.Second))
	searchData, sErr := client.UIDSearch(&imap.SearchCriteria{
		UID: []imap.UIDSet{uidSet},
	}, nil).Wait()
	_ = rawConn.SetDeadline(time.Time{})
	if sErr == nil {
		var newUIDs []imap.UID
		for _, u := range searchData.AllUIDs() {
			if uint32(u) > lastUID {
				newUIDs = append(newUIDs, u)
			}
		}
		if len(newUIDs) > 0 {
			_ = w.fetchAndSaveUIDsInMailbox(ctx, client, rawConn, acc, spamMailbox, spamData.UIDValidity, lastUID, newUIDs, false)
		}
	}

	return reselectInbox()
}

func (w *AccountWorker) broadcastAccountUpdate() {
	if acc, err := w.store.GetAccount(w.accountID); err == nil {
		prog := w.GetSyncProgress()
		acc.SyncingFull = prog.SyncingFull
		acc.SyncQueued = prog.SyncQueued
		acc.SyncSynced = prog.Synced
		acc.SyncTotal = prog.Total
		w.hub.Broadcast("account_updated", acc)
	}
	if counts, err := w.store.GetOverviewCounts(); err == nil {
		w.hub.Broadcast("overview_counts", counts)
	}
}

func filterAndSortMissingUIDs(remote []imap.UID, localSet map[uint32]struct{}) []imap.UID {
	if len(remote) == 0 {
		return nil
	}
	seen := make(map[uint32]struct{}, len(remote))
	missing := make([]imap.UID, 0, len(remote))
	for _, u := range remote {
		uid32 := uint32(u)
		if uid32 == 0 {
			continue
		}
		if _, ok := localSet[uid32]; ok {
			continue
		}
		if _, dup := seen[uid32]; dup {
			continue
		}
		seen[uid32] = struct{}{}
		missing = append(missing, u)
	}
	sort.Slice(missing, func(i, j int) bool {
		return missing[i] > missing[j]
	})
	return missing
}

func chunkNormalUIDsByBytes(metas []*imapclient.FetchMessageBuffer, maxChunkBytes int64) [][]imap.UID {
	if len(metas) == 0 {
		return nil
	}
	if maxChunkBytes <= 0 {
		maxChunkBytes = maxBatchFetchBytes
	}
	var chunks [][]imap.UID
	var cur []imap.UID
	var curBytes int64

	for _, m := range metas {
		if m == nil || m.UID == 0 {
			continue
		}
		sz := m.RFC822Size
		if sz <= 0 {
			sz = defaultEstimatedMailBytes
		}
		if len(cur) > 0 && curBytes+sz > maxChunkBytes {
			chunks = append(chunks, cur)
			cur = nil
			curBytes = 0
		}
		cur = append(cur, m.UID)
		curBytes += sz
	}
	if len(cur) > 0 {
		chunks = append(chunks, cur)
	}
	return chunks
}

func nextHistoryWindowHigh(windowLow, windowHigh, overlap uint32) (uint32, bool) {
	if windowLow <= 1 {
		return 0, false
	}
	nextHigh := windowLow - 1 + overlap
	if nextHigh >= windowHigh {
		nextHigh = windowLow - 1
	}
	if nextHigh == 0 {
		return 0, false
	}
	return nextHigh, true
}

func fetchUIDsBySeqSet(client *imapclient.Client, rawConn net.Conn, seqSet imap.SeqSet) ([]imap.UID, error) {
	_ = rawConn.SetDeadline(time.Now().Add(25 * time.Second))
	list, err := client.Fetch(seqSet, &imap.FetchOptions{UID: true}).Collect()
	_ = rawConn.SetDeadline(time.Time{})
	if err != nil {
		return nil, err
	}
	uids := make([]imap.UID, 0, len(list))
	for _, item := range list {
		if item.UID != 0 {
			uids = append(uids, item.UID)
		}
	}
	return uids, nil
}

func sendClientID(client *imapclient.Client, rawConn net.Conn) error {
	_ = rawConn.SetDeadline(time.Now().Add(10 * time.Second))
	defer func() { _ = rawConn.SetDeadline(time.Time{}) }()
	_, err := client.ID(&imap.IDData{
		Name:       "MailLite",
		Version:    "1.0.0",
		Vendor:     "MailLiteClient",
		SupportURL: "https://mail.163.com",
	}).Wait()
	return err
}

func hasFlag(flags []imap.Flag, target imap.Flag) bool {
	for _, f := range flags {
		if f == target {
			return true
		}
	}
	return false
}

func joinTrimmed(parts []string, sep string) string {
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if t := strings.TrimSpace(p); t != "" {
			out = append(out, t)
		}
	}
	return strings.Join(out, sep)
}

func isBenignDisconnect(err error) bool {
	if err == nil {
		return false
	}
	s := strings.ToLower(err.Error())
	return strings.Contains(s, "eof") ||
		strings.Contains(s, "connection reset") ||
		strings.Contains(s, "broken pipe") ||
		strings.Contains(s, "closed network connection") ||
		strings.Contains(s, "imapwire:")
}

func (w *AccountWorker) pretranslateNewMessages(items []store.MessageSummary, proxyURL string) {
	pretranslateSem <- struct{}{}
	defer func() { <-pretranslateSem }()

	settings, _ := w.store.GetSettings()
	if settings.DisableOnlineTranslate {
		return
	}

	for _, summary := range items {
		detail, err := w.store.GetMessage(summary.ID)
		if err != nil || detail.HasTranslatedHTML || detail.TranslatedBody != "" {
			continue
		}
		// 隐私红线：凡包含验证码、激活链接或安全重置关键词的高敏邮件，严禁在后台静默发往外部翻译服务
		if translate.IsSensitiveAuthMail(detail.Subject, detail.OTPCode, detail.VerifyURL) {
			continue
		}
		if !translate.NeedsTranslation(detail.Subject, detail.TextBody, detail.HTMLBody) {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		res, tErr := translate.ToSimplifiedChinese(ctx, detail.Subject, detail.TextBody, detail.HTMLBody, proxyURL, detail.OTPCode, detail.VerifyURL)
		cancel()
		if tErr == nil && res != nil {
			_ = w.store.SaveMessageTranslation(detail.ID, res.TranslatedSubject, res.TranslatedBody, res.TranslatedHTML)
		}
		time.Sleep(500 * time.Millisecond)
	}
}
