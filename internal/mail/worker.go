package mail

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

const (
	largeMessageThreshold      = 5 * 1024 * 1024  // 5MB 以上大邮件采用分片延迟下载附件策略
	maxFallbackWholeLargeBytes = 20 * 1024 * 1024 // 大邮件 BODYSTRUCTURE 畸形时允许回退整封拉取的体积上限
	largeFallbackPreviewBytes  = 512 * 1024       // 超巨型邮件 BODYSTRUCTURE 畸形时按需截断拉取的前缀字节数
	maxLargeTextPartBytes      = 16 * 1024 * 1024 // 大邮件单个文本分片读入内存保护上限
	maxBatchFetchBytes         = 8 * 1024 * 1024  // 单次 BODY.PEEK[] 批量读入内存的原始邮件总字节上限
	defaultEstimatedMailBytes  = 256 * 1024       // 远端未返回 RFC822Size 时的保守单封估算体积
	maxConcurrentFullSync      = 2                // 全局同时执行全量历史回填的最大账号数，超额账号保持 IDLE 监听排队接力
	fetchBatchSize             = 25
	uidWindowSize              = 1500 // 全量回填每次按序号窗口扫描的 UID 数量上限
	uidWindowOverlap           = 10   // 相邻序号窗口重叠量，规避同步期间远端删信导致序号左移漏信
	fullSyncRetryBaseCooldown  = 30 * time.Second
	fullSyncRetryMaxCooldown   = 15 * time.Minute
	flagStoreBatchSize         = 500
	defaultIdleKeepaliveSec    = 180
	statusPersistMinInterval   = 5 * time.Minute
)

var (
	errRetryWithoutBodyStructure = errors.New("imap protocol parse failed, retry with fallback")
	errAccountDisabled           = errors.New("account disabled during session")
)

// SyncProgress 描述单个邮箱运行期的全量历史回填与排队进度
type SyncProgress struct {
	SyncingFull bool
	SyncQueued  bool
	Synced      int
	Total       int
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
	manager        *Manager
	store          *store.Store
	hub            *notify.Hub
	attachmentsDir string
	fullGate       *fullSyncGate

	wakeupCh           chan struct{}
	resumeCh           chan struct{}
	mu                 sync.Mutex
	activeConn         net.Conn
	flagOps            []flagMutation
	sentMailbox        string
	sentAppendOps      []sentAppendOp
	brokenBodyStruct   map[string]struct{}
	bodyStructTries    map[string]int
	minimalFetchUIDs   map[string]struct{}
	minimalTries       map[string]int
	poisonSkipUIDs     map[string]struct{}
	skipSpamList       bool
	preferUIDSearch    bool
	manualPending      bool
	fgRefreshPending   bool
	lastHotAt          time.Time
	burstUntil         time.Time
	lastFlagReconcile  time.Time
	remoteFlagSnapshot map[uint32]uint8

	lastPersistedStatus   string
	lastPersistedErr      string
	lastPersistedSyncedAt time.Time
	lastPersistedAt       time.Time

	verifiedEmptyUIDValidity uint32
	verifiedEmptyUIDNext     imap.UID
	verifiedEmptyNumMessages uint32
	verifiedEmptyStreak      int

	syncProgress   SyncProgress
	syncSeq        uint64
	syncWaiters    map[uint64]chan struct{}
	paused         bool
	reconnectReq   bool
	sessionCancel  context.CancelFunc
	desktopManaged bool
	notifyFn       func(notify.DesktopNotifyPayload)
	cancel         context.CancelFunc
	doneCh         chan struct{}
	bgWG           sync.WaitGroup
}

func newAccountWorker(accountID int64, st *store.Store, hub *notify.Hub, attachmentsDir string, fullGate *fullSyncGate) *AccountWorker {
	return &AccountWorker{
		accountID:          accountID,
		store:              st,
		hub:                hub,
		attachmentsDir:     attachmentsDir,
		fullGate:           fullGate,
		wakeupCh:           make(chan struct{}, 1),
		resumeCh:           make(chan struct{}, 1),
		brokenBodyStruct:   make(map[string]struct{}),
		bodyStructTries:    make(map[string]int),
		minimalFetchUIDs:   make(map[string]struct{}),
		minimalTries:       make(map[string]int),
		poisonSkipUIDs:     make(map[string]struct{}),
		remoteFlagSnapshot: make(map[uint32]uint8),
		syncWaiters:        make(map[uint64]chan struct{}),
		doneCh:             make(chan struct{}),
	}
}

func (w *AccountWorker) SetDesktopNotifier(desktopManaged bool, fn func(notify.DesktopNotifyPayload)) {
	w.mu.Lock()
	w.desktopManaged = desktopManaged
	w.notifyFn = fn
	w.mu.Unlock()
}

// Pause 暂停本账号的长连接监听并立即中断当前活跃会话（用于系统休眠或移动端切后台）
func (w *AccountWorker) Pause() {
	w.mu.Lock()
	w.paused = true
	sc := w.sessionCancel
	conn := w.activeConn
	w.mu.Unlock()
	if sc != nil {
		sc()
	}
	if conn != nil {
		_ = conn.Close()
	}
}

// Resume 结束暂停态并立即唤醒重建新鲜 IMAP 连接与增量巡检
func (w *AccountWorker) Resume() {
	w.mu.Lock()
	w.paused = false
	w.manualPending = true
	w.lastHotAt = time.Now()
	w.mu.Unlock()

	select {
	case w.resumeCh <- struct{}{}:
	default:
	}
	select {
	case w.wakeupCh <- struct{}{}:
	default:
	}
}

// ReconnectNow 主动关闭可能半开的旧 TCP 会话并立即发起新一轮新鲜重连与同步（无报错红点闪烁）
func (w *AccountWorker) ReconnectNow() {
	w.mu.Lock()
	w.reconnectReq = true
	w.manualPending = true
	w.lastHotAt = time.Now()
	sc := w.sessionCancel
	conn := w.activeConn
	w.mu.Unlock()
	if sc != nil {
		sc()
	}
	if conn != nil {
		_ = conn.Close()
	}
	select {
	case w.wakeupCh <- struct{}{}:
	default:
	}
}

func (w *AccountWorker) isPaused() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.paused
}

func (w *AccountWorker) consumeReconnectReq() bool {
	w.mu.Lock()
	req := w.reconnectReq
	w.reconnectReq = false
	w.mu.Unlock()
	return req
}

// waitWhileBackgroundPollPaused 后台免打扰静默待机：不主动发起远端连接也不报错，
// 阻塞等待显式手动立即同步信号（TriggerSync / SyncNow / ReconnectNow / Resume）后返回 true 执行一次同步
func (w *AccountWorker) waitWhileBackgroundPollPaused(ctx context.Context, acc *store.Account) bool {
	if acc == nil || !acc.PauseBackgroundPoll {
		return true
	}
	recheck := time.NewTicker(15 * time.Second)
	defer recheck.Stop()
	for {
		if ctx.Err() != nil {
			return false
		}
		latest, err := w.store.GetAccountConfig(w.accountID)
		if err != nil {
			return false
		}
		if !latest.Enabled {
			return true
		}
		if !latest.PauseBackgroundPoll {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-w.wakeupCh:
			if manual, _ := w.consumeManualPending(); manual {
				return true
			}
		case <-w.resumeCh:
			// Resume() 会同时置位 manualPending 并发送 resumeCh；必须走 isPaused() 加锁读取避免数据竞态
			if w.isPaused() {
				continue
			}
			_, _ = w.consumeManualPending()
			return true
		case <-recheck.C:
		}
	}
}

func (w *AccountWorker) waitWhilePaused(ctx context.Context) bool {
	for w.isPaused() {
		select {
		case <-ctx.Done():
			return false
		case <-w.resumeCh:
		}
	}
	return ctx.Err() == nil
}

func normalizeBodyStructKey(mailbox string, uid imap.UID) string {
	mb := strings.ToUpper(strings.TrimSpace(mailbox))
	if mb == "" {
		mb = "INBOX"
	}
	return fmt.Sprintf("%s:%d", mb, uint32(uid))
}

func (w *AccountWorker) markBrokenBodyStructure(mailbox string, uid imap.UID) {
	if uid == 0 {
		return
	}
	key := normalizeBodyStructKey(mailbox, uid)
	w.mu.Lock()
	if w.brokenBodyStruct == nil {
		w.brokenBodyStruct = make(map[string]struct{})
	}
	w.brokenBodyStruct[key] = struct{}{}
	w.mu.Unlock()
}

func (w *AccountWorker) hasBrokenBodyStructure(mailbox string, uid imap.UID) bool {
	if uid == 0 {
		return false
	}
	key := normalizeBodyStructKey(mailbox, uid)
	w.mu.Lock()
	_, ok := w.brokenBodyStruct[key]
	w.mu.Unlock()
	return ok
}

func (w *AccountWorker) incBodyStructureTry(mailbox string, uid imap.UID) int {
	if uid == 0 {
		return 0
	}
	key := normalizeBodyStructKey(mailbox, uid)
	w.mu.Lock()
	if w.bodyStructTries == nil {
		w.bodyStructTries = make(map[string]int)
	}
	w.bodyStructTries[key]++
	n := w.bodyStructTries[key]
	w.mu.Unlock()
	return n
}

func (w *AccountWorker) markMinimalFetchUIDs(mailbox string, uids ...imap.UID) {
	w.mu.Lock()
	if w.minimalFetchUIDs == nil {
		w.minimalFetchUIDs = make(map[string]struct{})
	}
	for _, uid := range uids {
		if uid == 0 {
			continue
		}
		w.minimalFetchUIDs[normalizeBodyStructKey(mailbox, uid)] = struct{}{}
	}
	w.mu.Unlock()
}

func (w *AccountWorker) hasMinimalFetchUID(mailbox string, uid imap.UID) bool {
	if uid == 0 {
		return false
	}
	key := normalizeBodyStructKey(mailbox, uid)
	w.mu.Lock()
	_, ok := w.minimalFetchUIDs[key]
	w.mu.Unlock()
	return ok
}

func (w *AccountWorker) incMinimalFetchTry(mailbox string, uid imap.UID) int {
	if uid == 0 {
		return 0
	}
	key := normalizeBodyStructKey(mailbox, uid)
	w.mu.Lock()
	if w.minimalTries == nil {
		w.minimalTries = make(map[string]int)
	}
	w.minimalTries[key]++
	n := w.minimalTries[key]
	w.mu.Unlock()
	return n
}

func (w *AccountWorker) markPoisonSkipUID(mailbox string, uid imap.UID) {
	if uid == 0 {
		return
	}
	key := normalizeBodyStructKey(mailbox, uid)
	w.mu.Lock()
	if w.poisonSkipUIDs == nil {
		w.poisonSkipUIDs = make(map[string]struct{})
	}
	w.poisonSkipUIDs[key] = struct{}{}
	w.mu.Unlock()
}

func (w *AccountWorker) isPoisonSkipUID(mailbox string, uid imap.UID) bool {
	if uid == 0 {
		return false
	}
	key := normalizeBodyStructKey(mailbox, uid)
	w.mu.Lock()
	_, ok := w.poisonSkipUIDs[key]
	w.mu.Unlock()
	return ok
}

func (w *AccountWorker) markSkipSpamList() {
	w.mu.Lock()
	w.skipSpamList = true
	w.mu.Unlock()
}

func (w *AccountWorker) shouldSkipSpamList() bool {
	w.mu.Lock()
	v := w.skipSpamList
	w.mu.Unlock()
	return v
}

func (w *AccountWorker) markPreferUIDSearch() {
	w.mu.Lock()
	w.preferUIDSearch = true
	w.mu.Unlock()
}

func (w *AccountWorker) shouldPreferUIDSearch() bool {
	w.mu.Lock()
	v := w.preferUIDSearch
	w.mu.Unlock()
	return v
}

func (w *AccountWorker) resetVerifiedEmptyPoll() {
	w.mu.Lock()
	w.verifiedEmptyUIDValidity = 0
	w.verifiedEmptyUIDNext = 0
	w.verifiedEmptyNumMessages = 0
	w.verifiedEmptyStreak = 0
	w.mu.Unlock()
}

func (w *AccountWorker) recordVerifiedEmptyPoll(mbox *imap.SelectData) {
	if mbox == nil || mbox.UIDValidity == 0 || mbox.UIDNext <= 1 {
		return
	}
	w.mu.Lock()
	if w.verifiedEmptyUIDValidity == mbox.UIDValidity &&
		w.verifiedEmptyUIDNext == mbox.UIDNext &&
		w.verifiedEmptyNumMessages == mbox.NumMessages {
		w.verifiedEmptyStreak++
	} else {
		w.verifiedEmptyUIDValidity = mbox.UIDValidity
		w.verifiedEmptyUIDNext = mbox.UIDNext
		w.verifiedEmptyNumMessages = mbox.NumMessages
		w.verifiedEmptyStreak = 1
	}
	w.mu.Unlock()
}

func (w *AccountWorker) canSkipIdlelessEmptyPoll(mbox *imap.SelectData) bool {
	if mbox == nil || mbox.UIDValidity == 0 || mbox.UIDNext <= 1 {
		return false
	}
	w.mu.Lock()
	ok := w.verifiedEmptyStreak >= 2 &&
		w.verifiedEmptyUIDValidity == mbox.UIDValidity &&
		w.verifiedEmptyUIDNext == mbox.UIDNext &&
		w.verifiedEmptyNumMessages == mbox.NumMessages
	w.mu.Unlock()
	return ok
}

func (w *AccountWorker) setActiveConn(conn net.Conn) {
	w.mu.Lock()
	w.activeConn = conn
	w.mu.Unlock()
}

func (w *AccountWorker) clearActiveConn(conn net.Conn) {
	w.mu.Lock()
	if w.activeConn == conn {
		w.activeConn = nil
	}
	w.mu.Unlock()
}

func (w *AccountWorker) closeActiveConn() {
	w.mu.Lock()
	conn := w.activeConn
	w.mu.Unlock()
	if conn != nil {
		_ = conn.Close()
	}
}

// runWithConnTimeout 使用独立看门狗定时器守护阻塞型 IMAP 命令，规避 go-imap/v2 在每行响应后重置 ReadDeadline 导致代理半开断流永久挂死
func runWithConnTimeout(ctx context.Context, rawConn net.Conn, timeout time.Duration, fn func() error) error {
	if rawConn == nil {
		return fn()
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if timeout <= 0 {
		timeout = 30 * time.Second
	}

	var timedOut atomic.Bool
	done := make(chan struct{})
	timer := time.AfterFunc(timeout, func() {
		timedOut.Store(true)
		_ = rawConn.Close()
	})
	obs.Go(nil, "imap_conn_close_watch", func() {
		select {
		case <-done:
		case <-ctx.Done():
			_ = rawConn.Close()
		}
	})

	_ = rawConn.SetDeadline(time.Now().Add(timeout))
	err := fn()
	close(done)
	timer.Stop()
	if !timedOut.Load() && ctx.Err() == nil {
		_ = rawConn.SetDeadline(time.Time{})
	}
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var ne net.Error
		if timedOut.Load() || (errors.As(err, &ne) && ne.Timeout()) {
			_ = rawConn.Close()
			return fmt.Errorf("IMAP 命令响应超时 (%s): %w", timeout, err)
		}
	}
	return err
}

func (w *AccountWorker) Start(parent context.Context) {
	ctx, cancel := context.WithCancel(parent)
	w.cancel = cancel
	obs.GoCritical(nil, "account_worker_loop", func() { w.loop(ctx) })
}

func (w *AccountWorker) Stop() {
	if w.cancel == nil {
		w.closeActiveConn()
		return
	}
	w.cancel()
	w.closeActiveConn()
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

// ActivateOTPBurst 进入 OTP 突发热窗（仅 OnlyIn 轨道生效），缩短 IDLE 心跳与垃圾箱只读巡检间隔，加速验证码邮件到达感知
func (w *AccountWorker) ActivateOTPBurst(d time.Duration) {
	if !config.IsLite {
		return
	}
	if d <= 0 {
		d = 90 * time.Second
	}
	if d > 3*time.Minute {
		d = 3 * time.Minute
	}
	now := time.Now()
	w.mu.Lock()
	w.lastHotAt = now
	if until := now.Add(d); until.After(w.burstUntil) {
		w.burstUntil = until
	}
	w.mu.Unlock()

	select {
	case w.wakeupCh <- struct{}{}:
	default:
	}
}

func (w *AccountWorker) isBurstWindow() bool {
	if !config.IsLite {
		return false
	}
	w.mu.Lock()
	active := !w.burstUntil.IsZero() && time.Now().Before(w.burstUntil)
	w.mu.Unlock()
	return active
}

// spamFolderUnchangedByStatus 在保持当前 INBOX 选中态不切箱的前提下，通过 STATUS 探测垃圾箱 UIDValidity/UIDNext 是否无新信
func (w *AccountWorker) spamFolderUnchangedByStatus(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	spamMailbox string,
) bool {
	savedValidity, lastUID, exists := w.store.GetFolderCursor(acc.ID, spamMailbox)
	if !exists || savedValidity == 0 {
		return false
	}
	var statusData *imap.StatusData
	statusErr := runWithConnTimeout(ctx, rawConn, 10*time.Second, func() error {
		var e error
		statusData, e = client.Status(spamMailbox, &imap.StatusOptions{UIDNext: true, UIDValidity: true}).Wait()
		return e
	})
	if statusErr != nil || statusData == nil {
		return false
	}
	return statusData.UIDValidity == savedValidity &&
		statusData.UIDNext > 0 &&
		uint32(statusData.UIDNext-1) <= lastUID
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
	if w.strictReadonlyEnabled() {
		return
	}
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

func (w *AccountWorker) prependFlagOps(ops []flagMutation) {
	if len(ops) == 0 {
		return
	}
	w.mu.Lock()
	merged := make([]flagMutation, 0, len(ops)+len(w.flagOps))
	merged = append(merged, ops...)
	merged = append(merged, w.flagOps...)
	w.flagOps = merged
	w.mu.Unlock()
}

func (w *AccountWorker) hasPendingFlagOps() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.flagOps) > 0
}

func (w *AccountWorker) strictReadonlyEnabled() bool {
	if w == nil || w.manager == nil {
		return config.IsLite
	}
	return w.manager.strictReadonlyEnabled()
}

func (w *AccountWorker) inboxSelectOptions() *imap.SelectOptions {
	// Standalone workers are used by legacy unit tests and helper flows that do
	// not belong to a Manager session. Their select behavior remains unchanged.
	if w == nil || w.manager == nil {
		return nil
	}
	if w.strictReadonlyEnabled() {
		return &imap.SelectOptions{ReadOnly: true}
	}
	return nil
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

// WakeForForegroundRefresh 在系统从后台切回前台时唤醒协程执行一次补拉；
// 仅置位前台补拉标记而不置 manualPending，避免打破后台免打扰账号的静默待机。
func (w *AccountWorker) WakeForForegroundRefresh() {
	w.mu.Lock()
	w.fgRefreshPending = true
	w.mu.Unlock()
	select {
	case w.wakeupCh <- struct{}{}:
	default:
	}
}

// consumeForegroundRefreshPending 原子读取并清除前台补拉标记
func (w *AccountWorker) consumeForegroundRefreshPending() bool {
	w.mu.Lock()
	pending := w.fgRefreshPending
	w.fgRefreshPending = false
	w.mu.Unlock()
	return pending
}

// isBackgroundMode 返回当前管理器是否处于后台低功耗运行模式
func (w *AccountWorker) isBackgroundMode() bool {
	return w.manager != nil && w.manager.PowerMode() == PowerModeBackground
}

// updateStatusIfChanged 仅在状态实质变化、有新邮件入库、首次落库或超过最小间隔时才写库并广播账号状态
func (w *AccountWorker) updateStatusIfChanged(status, lastErr string, synced bool, hasNewMail bool) bool {
	return w.updateStatusIfChangedAt(time.Now(), status, lastErr, synced, hasNewMail)
}

// updateStatusIfChangedAt 与 updateStatusIfChanged 行为一致，允许单测注入时间以验证最小写库间隔
func (w *AccountWorker) updateStatusIfChangedAt(now time.Time, status, lastErr string, synced bool, hasNewMail bool) bool {
	w.mu.Lock()
	firstPersist := w.lastPersistedAt.IsZero()
	stateChanged := status != w.lastPersistedStatus || lastErr != w.lastPersistedErr
	intervalDue := !firstPersist && now.Sub(w.lastPersistedAt) >= statusPersistMinInterval
	if !firstPersist && !stateChanged && !hasNewMail && !intervalDue {
		w.mu.Unlock()
		return false
	}
	w.lastPersistedStatus = status
	w.lastPersistedErr = lastErr
	w.lastPersistedAt = now
	if synced {
		w.lastPersistedSyncedAt = now
	}
	w.mu.Unlock()

	if w.store != nil {
		_ = w.store.UpdateAccountStatus(w.accountID, status, lastErr, synced)
	}
	if w.hub != nil {
		w.broadcastAccountUpdate()
	}
	return true
}

// effectiveIdleKeepalive 返回实际使用的 IDLE keepalive 时长；旧版 store 默认的 55 秒及非法小值统一回退到 180 秒
func (w *AccountWorker) effectiveIdleKeepalive(configuredSec int) time.Duration {
	if configuredSec <= 0 || configuredSec < 45 || configuredSec == 55 {
		return time.Duration(defaultIdleKeepaliveSec) * time.Second
	}
	return time.Duration(configuredSec) * time.Second
}

// idlelessPollInterval 返回不支持 IDLE 的邮局（如 QQ 邮箱）的快照轮询间隔。
// 前后台统一保持 5 秒：复用已建立的 TLS 长连接做轻量轮询，无新邮件时零写库、零正文解析。
func (w *AccountWorker) idlelessPollInterval() time.Duration {
	return 5 * time.Second
}

// spamCheckInterval 返回垃圾箱（防漏码）巡检间隔；后台永不暂停，与前台一致，热窗口进一步收紧。
func (w *AccountWorker) spamCheckInterval() time.Duration {
	if w.isHotWindow() {
		return 15 * time.Second
	}
	return 20 * time.Second
}

// sentCheckInterval 返回“已发送”文件夹巡检间隔；后台降频到 120 秒，回前台后立即补拉。
func (w *AccountWorker) sentCheckInterval() time.Duration {
	if w.isHotWindow() {
		return 15 * time.Second
	}
	if w.isBackgroundMode() {
		return 120 * time.Second
	}
	return 45 * time.Second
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
	defer func() {
		w.bgWG.Wait()
		close(w.doneCh)
	}()

	backoff := time.Second
	for {
		if ctx.Err() != nil {
			return
		}
		if !w.waitWhilePaused(ctx) {
			return
		}

		acc, err := w.store.GetAccount(w.accountID)
		if err != nil || !acc.Enabled {
			w.updateStatusIfChanged("disabled", "", false, false)
			return
		}

		if acc.PauseBackgroundPoll {
			// 后台免打扰：静默待机不主动拨号/定时轮询，仅等待显式手动立即同步信号后执行单次会话
			if !w.waitWhileBackgroundPollPaused(ctx, acc) {
				return
			}
			_, _ = w.consumeManualPending()
			if latest, gErr := w.store.GetAccountConfig(w.accountID); gErr == nil {
				if !latest.Enabled {
					w.updateStatusIfChanged("disabled", "", false, false)
					return
				}
				acc = latest
			}
		}

		sessionCtx, sessionCancel := context.WithCancel(ctx)
		w.mu.Lock()
		w.sessionCancel = sessionCancel
		pausedNow := w.paused
		w.mu.Unlock()
		if pausedNow {
			sessionCancel()
			continue
		}

		sessionStart := time.Now()
		err = w.runSession(sessionCtx, acc)
		sessionCancel()
		w.mu.Lock()
		w.sessionCancel = nil
		w.mu.Unlock()

		w.notifySyncCompleted()
		if ctx.Err() != nil {
			return
		}
		if err == nil {
			bgPaused := acc.PauseBackgroundPoll
			if !bgPaused {
				if latest, gErr := w.store.GetAccountConfig(w.accountID); gErr == nil && latest.PauseBackgroundPoll {
					bgPaused = true
				}
			}
			if bgPaused {
				// 后台免打扰账号完成一次手动同步后立即回到静默待机，不进入常驻监听/周期轮询
				backoff = time.Second
				continue
			}
		}
		// 若因系统休眠 Pause() 主动断开，保持静默等待 Resume()，不标红报错也不累加退避
		if w.isPaused() {
			backoff = time.Second
			continue
		}
		// 若因唤醒 ReconnectNow() 主动换新连接，零延迟立即重建新鲜会话
		if w.consumeReconnectReq() {
			backoff = time.Second
			continue
		}
		if errors.Is(err, errAccountDisabled) {
			w.updateStatusIfChanged("disabled", "", false, false)
			return
		}
		if errors.Is(err, errRetryWithoutBodyStructure) {
			slog.Warn("worker_nonstandard_imap_structure_fallback", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email))
			backoff = time.Second
			continue
		}

		// 若会话曾经稳定存活超过 45 秒且非频控断开，重置退避时间以便偶发网络闪断时 1 秒极速重连
		if time.Since(sessionStart) > 45*time.Second && !isThrottleOrQuotaError(err) {
			backoff = time.Second
		}

		settings, _ := w.store.GetSettings()
		proxyUsed := ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy)
		friendlyErr := HumanizeError(acc.Provider, acc.IMAPHost, proxyUsed, err)

		// 鉴权/密码错误熔断保护：立即停止自动定时重试，防止连续撞库触发腾讯/网易/Google 频率封禁
		if IsAuthFailure(err) {
			fusedMsg := friendlyErr + " 【已触发鉴权熔断：暂停后台自动重试防锁号，修改密码或手动点刷新后恢复】"
			slog.Error("worker_auth_circuit_breaker_triggered", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "err", fusedMsg)
			w.updateStatusIfChanged("error", fusedMsg, false, false)

			select {
			case <-ctx.Done():
				return
			case <-w.wakeupCh:
				backoff = time.Second
				continue
			}
		}

		// 若长连接曾稳定运行后仅因代理/服务端空闲 EOF 回收或休眠唤醒半开死连接保活超时（排除协议语法错误与频控拒绝），静默极速重连不标红报错
		if time.Since(sessionStart) > 25*time.Second && (isBenignDisconnect(err) || isEstablishedSessionIdleTimeout(err)) && !isThrottleOrQuotaError(err) {
			slog.Debug("worker_idle_session_recycled", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "err", err.Error())
			select {
			case <-ctx.Done():
				return
			case <-w.wakeupCh:
			case <-time.After(800 * time.Millisecond):
			}
			backoff = time.Second
			continue
		}

		maxBackoff := 30 * time.Second
		if isThrottleOrQuotaError(err) {
			maxBackoff = 120 * time.Second
			if backoff < 45*time.Second {
				backoff = 45 * time.Second
			}
		}

		slog.Warn("worker_session_interrupted", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "err", friendlyErr, "backoff", backoff.String())

		w.updateStatusIfChanged("error", friendlyErr, false, false)

		select {
		case <-ctx.Done():
			return
		case <-w.wakeupCh:
			// 用户手动点击了重连/立即同步，跳过等待立即重连
			backoff = time.Second
		case <-time.After(backoff):
			backoff *= 2
			if backoff > maxBackoff {
				backoff = maxBackoff
			}
		}
	}
}

func (w *AccountWorker) getOAuthAccessToken(ctx context.Context, acc *store.Account, forceRefresh bool) (string, error) {
	if w.manager != nil {
		tok, _, err := w.manager.GetValidOAuthAccessToken(ctx, acc, forceRefresh)
		return tok, err
	}
	cred, err := w.store.DecryptAccountOAuth(acc)
	if err != nil {
		return "", err
	}
	if !forceRefresh && strings.TrimSpace(cred.AccessToken) != "" &&
		!cred.ExpiresAt.IsZero() && time.Now().UTC().Add(oauthTokenRefreshLeadTime).Before(cred.ExpiresAt) &&
		isTokenSuitableForOutlookIMAP(cred.AccessToken, cred.Scope) {
		return cred.AccessToken, nil
	}
	settings, _ := w.store.GetSettings()
	cid, tenant := resolveEffectiveOutlookClientAndTenant("", "", cred, settings)
	httpCli, _, err := newOAuthHTTPClient(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy, 20*time.Second)
	if err != nil {
		return "", err
	}
	updated, err := refreshOutlookCredentialsWithClient(ctx, httpCli, cred, cid, tenant)
	if err != nil {
		return "", err
	}
	if sErr := w.store.SaveAccountOAuth(acc.ID, updated); sErr != nil {
		return "", sErr
	}
	return updated.AccessToken, nil
}

func (w *AccountWorker) dialAndAuthenticateSession(
	ctx context.Context,
	acc *store.Account,
	proxyUsed string,
	unilateral *imapclient.UnilateralDataHandler,
) (*imapclient.Client, net.Conn, func(), error) {
	isOAuth := acc.AuthType == store.AuthTypeOAuth2
	var pwd string
	var err error
	if !isOAuth {
		pwd, err = w.store.DecryptAccountPassword(acc)
		if err != nil {
			return nil, nil, nil, fmt.Errorf("解密本地保存的密码失败: %w", err)
		}
	}

	attempt := func(forceRefresh bool) (*imapclient.Client, net.Conn, func(), error) {
		var oauthToken string
		if isOAuth {
			oauthToken, err = w.getOAuthAccessToken(ctx, acc, forceRefresh)
			if err != nil {
				return nil, nil, nil, err
			}
		}

		// 仅在真正建连+登录握手期间占用拨号槽位；OAuth 令牌刷新走 HTTP，不占用 IMAP 并发拨号配额
		if w.manager != nil {
			releaseDial, slotErr := w.manager.acquireDialSlot(ctx, acc.IMAPHost)
			if slotErr != nil {
				return nil, nil, nil, slotErr
			}
			defer releaseDial()
		}

		client, rawConn, dErr := DialIMAPTLS(ctx, acc.IMAPHost, acc.IMAPPort, proxyUsed, unilateral)
		if dErr != nil {
			return nil, nil, nil, dErr
		}
		w.setActiveConn(rawConn)
		sessionDone := make(chan struct{})
		obs.Go(nil, "imap_session_close_watch", func() {
			select {
			case <-sessionDone:
			case <-ctx.Done():
				_ = rawConn.Close()
			}
		})
		cleanup := func() {
			close(sessionDone)
			w.clearActiveConn(rawConn)
			_ = rawConn.SetDeadline(time.Now().Add(2 * time.Second))
			_ = client.Close()
		}

		// 1. 登录前若为网易邮箱且支持 ID，先发一次客户端声明；登录后再发一次，双重兼容网易各机房节点
		if NeedsNeteaseID(acc.Provider, acc.IMAPHost) {
			_ = sendClientID(ctx, client, rawConn)
		}

		var loginErr error
		if isOAuth {
			loginErr = authenticateIMAPWithToken(ctx, rawConn, client, acc.Email, oauthToken)
		} else {
			loginErr = authenticateIMAPWithPassword(ctx, rawConn, client, acc.Email, pwd, 20*time.Second)
		}
		if loginErr != nil {
			cleanup()
			return nil, nil, nil, loginErr
		}
		return client, rawConn, cleanup, nil
	}

	client, rawConn, cleanup, err := attempt(false)
	if err != nil && isOAuth && ctx.Err() == nil && isLikelyOAuthIMAPRejection(err) {
		client, rawConn, cleanup, err = attempt(true)
	}
	return client, rawConn, cleanup, err
}

func (w *AccountWorker) runSession(ctx context.Context, acc *store.Account) (sessionErr error) {
	sessionStarted := time.Now()
	defer func() {
		if w.manager != nil && acc != nil {
			w.manager.recordSyncResult(acc.ID, time.Since(sessionStarted), sessionErr)
		}
	}()
	defer func() {
		if w.fullGate != nil {
			w.fullGate.release(acc.ID)
		}
		if w.setSyncQueued(false) {
			w.broadcastAccountUpdate()
		}
	}()

	if acc != nil && acc.AuthType == store.AuthTypeOAuth2 &&
		strings.EqualFold(strings.TrimSpace(acc.PreferredTransport), "graph") &&
		isMicrosoftOAuthAccount(acc) {
		return w.runGraphSyncSession(ctx, acc)
	}

	w.updateStatusIfChanged("connecting", "", false, false)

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

	client, rawConn, cleanupSession, err := w.dialAndAuthenticateSession(ctx, acc, proxyUsed, unilateral)
	if err != nil {
		if isMicrosoftOAuthAccount(acc) && IsOAuthAudienceOrIMAPBlockedError(err) {
			return w.runGraphSyncSession(ctx, acc)
		}
		return err
	}
	defer func() {
		if cleanupSession != nil {
			cleanupSession()
		}
	}()

	if NeedsNeteaseID(acc.Provider, acc.IMAPHost) {
		_ = sendClientID(ctx, client, rawConn)
	}

	spamMailbox, sentMailbox, specialListErr := w.discoverSpecialMailboxes(ctx, client, rawConn, acc)
	if specialListErr != nil {
		return specialListErr
	}
	lastSpamCheck := time.Time{}
	lastSentCheck := time.Time{}

	selectInboxRW := func(c *imapclient.Client, r net.Conn) (*imap.SelectData, error) {
		var box *imap.SelectData
		sErr := runWithConnTimeout(ctx, r, 20*time.Second, func() error {
			var innerErr error
			box, innerErr = c.Select("INBOX", w.inboxSelectOptions()).Wait()
			return innerErr
		})
		if sErr != nil && IsUnsafeLoginNeedID(sErr) && !isClientClosed(c) {
			_ = sendClientID(ctx, c, r)
			sErr = runWithConnTimeout(ctx, r, 20*time.Second, func() error {
				var innerErr error
				box, innerErr = c.Select("INBOX", w.inboxSelectOptions()).Wait()
				return innerErr
			})
		}
		return box, sErr
	}

	mbox, selectErr := selectInboxRW(client, rawConn)
	if selectErr != nil && acc.AuthType == store.AuthTypeOAuth2 && ctx.Err() == nil && IsOutlookMailboxNotConnected(selectErr) {
		// 微软个人号前端节点偶发瞬时返回 "User is authenticated but not connected"，重建一次干净连接过滤单节点瞬态故障
		cleanupSession()
		cleanupSession = nil
		retryTimer := time.NewTimer(350 * time.Millisecond)
		select {
		case <-ctx.Done():
			retryTimer.Stop()
		case <-retryTimer.C:
			if c2, r2, cl2, dErr2 := w.dialAndAuthenticateSession(ctx, acc, proxyUsed, unilateral); dErr2 == nil {
				client, rawConn, cleanupSession = c2, r2, cl2
				if mbox2, sErr2 := selectInboxRW(client, rawConn); sErr2 == nil {
					mbox = mbox2
					selectErr = nil
				} else {
					selectErr = sErr2
				}
			}
		}
	}
	if selectErr != nil {
		if isMicrosoftOAuthAccount(acc) && IsOAuthAudienceOrIMAPBlockedError(selectErr) {
			if cleanupSession != nil {
				cleanupSession()
				cleanupSession = nil
			}
			return w.runGraphSyncSession(ctx, acc)
		}
		return fmt.Errorf("打开收件箱 INBOX 失败: %w", selectErr)
	}

	// 2. 首次或重连后的增量同步（主收件箱 + 垃圾箱防漏码基线 + 已发送文件夹同步 + 按需执行全量历史回填）
	beforeInboxUID := acc.LastSyncedUID
	syncStarted := time.Now()
	if err := w.syncMailbox(ctx, client, rawConn, acc, mbox); err != nil {
		return err
	}
	if w.manager != nil {
		w.manager.recordSyncHeartbeat(acc.ID, time.Since(syncStarted))
	}
	initialHasNewMail := acc.LastSyncedUID != beforeInboxUID
	if spamMailbox != "" {
		reselected, sErr := w.syncSpamFolder(ctx, client, rawConn, acc, spamMailbox)
		if sErr != nil {
			return sErr
		}
		if reselected != nil {
			mbox = reselected
		}
		lastSpamCheck = time.Now()
	}
	if sentMailbox != "" {
		reselected, sErr := w.syncSentFolder(ctx, client, rawConn, acc, sentMailbox)
		if sErr != nil {
			return sErr
		}
		if reselected != nil {
			mbox = reselected
		}
		lastSentCheck = time.Now()
	}
	if w.hasPendingSentAppends() {
		reselected, nextSent, aErr := w.flushSentAppendOps(ctx, client, rawConn, acc, sentMailbox)
		if nextSent != "" {
			sentMailbox = nextSent
		}
		if aErr != nil {
			return aErr
		} else if reselected != nil {
			mbox = reselected
			lastSentCheck = time.Now()
		}
	}
	w.notifySyncCompleted()

	// 后台免打扰账号：手动单次同步（主收件箱 + 垃圾箱 + 已发送 + 按需窗口历史）完成后立即断开并回到静默待机，
	// 不进入 IDLE 常驻监听与定时轮询，避免后台自动拉信
	if acc.PauseBackgroundPoll {
		w.updateStatusIfChanged("listening", "", true, initialHasNewMail)
		return nil
	}

	supportsIdle := client.Caps().Has(imap.CapIdle)
	lastFullSyncAttempt := time.Time{}
	fullSyncCooldown := fullSyncRetryBaseCooldown

	if latestAcc, aErr := w.store.GetAccount(acc.ID); aErr == nil {
		if !latestAcc.Enabled {
			return errAccountDisabled
		}
		if latestAcc.InitialFetchLimit == store.FullSyncFetchLimit {
			if !latestAcc.FullSyncDone {
				updatedBox, fErr := w.runFullHistoryOrQueue(ctx, client, rawConn, unilateralCh, supportsIdle, latestAcc, mbox)
				if updatedBox != nil {
					mbox = updatedBox
				}
				if fErr != nil {
					return fErr
				}
				if !w.GetSyncProgress().SyncQueued {
					lastFullSyncAttempt = time.Now()
				}
			}
			if sentMailbox != "" && !w.GetSyncProgress().SyncQueued && !w.store.IsFolderFullSyncDone(latestAcc.ID, sentMailbox) {
				updatedBox, sfErr := w.syncSentFullHistory(ctx, client, rawConn, latestAcc, sentMailbox)
				if updatedBox != nil {
					mbox = updatedBox
				}
				if sfErr != nil {
					return sfErr
				}
				lastFullSyncAttempt = time.Now()
			}
		} else if latestAcc.InitialFetchLimit > 0 {
			if eErr := w.syncExpandedLimitIfNeeded(ctx, client, rawConn, latestAcc, mbox); eErr != nil {
				return eErr
			}
			if sentMailbox != "" {
				if reselected, seErr := w.syncExpandedSentLimitIfNeeded(ctx, client, rawConn, latestAcc, sentMailbox); seErr != nil {
					return seErr
				} else if reselected != nil {
					mbox = reselected
				}
			}
		}
	}

	w.updateStatusIfChanged("listening", "", true, initialHasNewMail)

	// 3. 常驻循环：处理 Flag 回写 -> 进入 IMAP IDLE 实时阻塞等待（无 IDLE 邮局采用高频快照轮询）
	for {
		if ctx.Err() != nil {
			return nil
		}

		if reBox, err := w.flushFlagMutations(ctx, client, rawConn); err != nil {
			return err
		} else if reBox != nil {
			mbox = reBox
		}
		if w.hasPendingSentAppends() {
			if reBox, nextSent, aErr := w.flushSentAppendOps(ctx, client, rawConn, acc, sentMailbox); aErr != nil {
				return aErr
			} else {
				if nextSent != "" {
					sentMailbox = nextSent
				}
				if reBox != nil {
					mbox = reBox
				}
				lastSentCheck = time.Now()
			}
		}

		w.updateStatusIfChanged("listening", "", false, false)

		curSettings, _ := w.store.GetSettings()
		keepalive := w.effectiveIdleKeepalive(curSettings.IdleKeepaliveSec)
		burstWindow := w.isBurstWindow()
		if burstWindow && keepalive > 6*time.Second {
			keepalive = 6 * time.Second
		}

		gotUnilateral := false
		if supportsIdle {
			idleWait := keepalive
			if spamMailbox != "" {
				// 缩短本次 IDLE 阻塞上限，确保到期后能退出 IDLE 做一次垃圾箱防漏码巡检
				if remain := w.spamCheckInterval() - time.Since(lastSpamCheck); remain < idleWait {
					if remain < time.Second {
						remain = time.Second
					}
					idleWait = remain
				}
			}
			if err := w.waitInIdle(ctx, client, rawConn, unilateralCh, idleWait); err != nil {
				return err
			}
		} else {
			// QQ 邮箱 (imap.qq.com) 等不支持 IDLE 的邮局采用 5s 短间隔轮询（手动刷新、刚收信热敏窗口或 OTP Burst 窗口提速至 3s）
			pollInterval := w.idlelessPollInterval()
			if burstWindow && pollInterval > 3*time.Second {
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
		fgRefresh := w.consumeForegroundRefreshPending()

		if reBox, err := w.flushFlagMutations(ctx, client, rawConn); err != nil {
			return err
		} else if reBox != nil {
			mbox = reBox
		}

		// 重新读取最新账号游标并拉取增量新邮件
		freshAcc, err := w.store.GetAccount(acc.ID)
		if err != nil {
			return err
		}
		if !freshAcc.Enabled {
			return errAccountDisabled
		}
		if freshAcc.PauseBackgroundPoll {
			// 账号在常驻监听期间被切换为后台免打扰：主动退出常驻循环回到静默待机
			w.updateStatusIfChanged("listening", "", true, false)
			return nil
		}
		if freshAcc.AuthType == store.AuthTypeOAuth2 && w.manager != nil {
			w.manager.RefreshAccountOAuthIfNeeded(ctx, freshAcc.ID)
		}

		if w.hasPendingSentAppends() {
			if reBox, nextSent, aErr := w.flushSentAppendOps(ctx, client, rawConn, freshAcc, sentMailbox); aErr != nil {
				return aErr
			} else {
				if nextSent != "" {
					sentMailbox = nextSent
				}
				if reBox != nil {
					mbox = reBox
				}
				lastSentCheck = time.Now()
			}
		}

		needSearch := true
		beforeRoundUID := freshAcc.LastSyncedUID
		didSyncInbox := false
		if !supportsIdle || manualWakeup || fgRefresh {
			// 非 IDLE 邮局（如 QQ 邮箱 XMIMAP4Server）、用户手动刷新或从后台切回前台补拉时，重新 SELECT INBOX 强制刷新服务端会话视图快照
			var refreshedBox *imap.SelectData
			if selErr := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
				var e error
				refreshedBox, e = client.Select("INBOX", w.inboxSelectOptions()).Wait()
				return e
			}); selErr != nil {
				return fmt.Errorf("刷新收件箱快照失败: %w", selErr)
			}
			mbox = refreshedBox

			if freshAcc.UIDValidity != 0 && mbox.UIDValidity != 0 && freshAcc.UIDValidity != mbox.UIDValidity {
				if err := w.syncMailbox(ctx, client, rawConn, freshAcc, mbox); err != nil {
					return err
				}
				didSyncInbox = true
				needSearch = false
			} else if !supportsIdle && !manualWakeup && !fgRefresh && !gotUnilateral &&
				freshAcc.LastSyncedUID > 0 && mbox.UIDNext > 1 &&
				(uint32(mbox.UIDNext-1) <= freshAcc.LastSyncedUID || w.canSkipIdlelessEmptyPoll(mbox)) {
				// 服务端分配的下一个 UID 未增长（或跨文件夹 SMTP 发信引起的 UIDNext 空跳变已连续核实无新收件），无需重复发送增量扫描
				needSearch = false
			}
		}

		if needSearch {
			syncStarted = time.Now()
			if err := w.syncIncremental(ctx, client, rawConn, freshAcc, mbox, false); err != nil {
				return err
			}
			didSyncInbox = true
			if w.manager != nil {
				w.manager.recordSyncHeartbeat(freshAcc.ID, time.Since(syncStarted))
			}
		}

		if latestAcc, gErr := w.store.GetAccount(acc.ID); gErr == nil {
			freshAcc = latestAcc
		}
		roundHasNewMail := didSyncInbox && freshAcc.LastSyncedUID != beforeRoundUID
		w.updateStatusIfChanged("listening", "", true, roundHasNewMail)
		if !freshAcc.Enabled {
			return errAccountDisabled
		}
		needSentFull := sentMailbox != "" && !w.store.IsFolderFullSyncDone(freshAcc.ID, sentMailbox)
		if freshAcc.InitialFetchLimit == store.FullSyncFetchLimit && (!freshAcc.FullSyncDone || needSentFull) {
			if manualWakeup {
				fullSyncCooldown = fullSyncRetryBaseCooldown
			}
			if manualWakeup || w.GetSyncProgress().SyncQueued || lastFullSyncAttempt.IsZero() || time.Since(lastFullSyncAttempt) >= fullSyncCooldown {
				if !freshAcc.FullSyncDone {
					updatedBox, fErr := w.runFullHistoryOrQueue(ctx, client, rawConn, unilateralCh, supportsIdle, freshAcc, mbox)
					if updatedBox != nil {
						mbox = updatedBox
					}
					if fErr != nil {
						return fErr
					}
				}
				if sentMailbox != "" && !w.GetSyncProgress().SyncQueued && !w.store.IsFolderFullSyncDone(freshAcc.ID, sentMailbox) {
					updatedBox, sfErr := w.syncSentFullHistory(ctx, client, rawConn, freshAcc, sentMailbox)
					if updatedBox != nil {
						mbox = updatedBox
					}
					if sfErr != nil {
						return sfErr
					}
				}
				if !w.GetSyncProgress().SyncQueued {
					lastFullSyncAttempt = time.Now()
					stillPendingSent := sentMailbox != "" && !w.store.IsFolderFullSyncDone(acc.ID, sentMailbox)
					if recheck, rErr := w.store.GetAccount(acc.ID); rErr == nil && (!recheck.FullSyncDone || stillPendingSent) {
						fullSyncCooldown *= 2
						if fullSyncCooldown > fullSyncRetryMaxCooldown {
							fullSyncCooldown = fullSyncRetryMaxCooldown
						}
					} else {
						fullSyncCooldown = fullSyncRetryBaseCooldown
					}
				}
			}
		} else {
			fullSyncCooldown = fullSyncRetryBaseCooldown
			if w.fullGate != nil {
				w.fullGate.release(acc.ID)
			}
			if w.setSyncQueued(false) {
				w.broadcastAccountUpdate()
			}
		}

		// 垃圾箱（防漏码）后台永不暂停：常态由 power-mode 控制间隔，OTP Burst 窗口提速至 5s（先用 STATUS 轻量探测，有新邮件才切箱）；
		// 已发送（同步跨端发件）：后台降频到 120 秒，手动同步或回前台补拉时立即执行。
		spamInterval := w.spamCheckInterval()
		if w.isBurstWindow() && spamInterval > 5*time.Second {
			spamInterval = 5 * time.Second
		}
		sentInterval := w.sentCheckInterval()
		if spamMailbox != "" && (manualWakeup || fgRefresh || time.Since(lastSpamCheck) >= spamInterval) {
			latestAcc, gErr := w.store.GetAccount(acc.ID)
			if gErr == nil {
				freshAcc = latestAcc
			}
			if !freshAcc.Enabled {
				return errAccountDisabled
			}
			skipSpamSync := false
			if !manualWakeup && w.spamFolderUnchangedByStatus(ctx, client, rawConn, freshAcc, spamMailbox) {
				// 保持 INBOX 选中态零切箱快巡：STATUS 确认 UIDValidity 未变且 UIDNext 未增长，无需 EXAMINE 垃圾箱
				skipSpamSync = true
			}
			if !skipSpamSync {
				if reselected, sErr := w.syncSpamFolder(ctx, client, rawConn, freshAcc, spamMailbox); sErr != nil {
					return sErr
				} else if reselected != nil {
					mbox = reselected
				}
			}
			lastSpamCheck = time.Now()
		}
		if sentMailbox != "" && (manualWakeup || fgRefresh || time.Since(lastSentCheck) >= sentInterval) {
			latestAcc, gErr := w.store.GetAccount(acc.ID)
			if gErr == nil {
				freshAcc = latestAcc
			}
			if !freshAcc.Enabled {
				return errAccountDisabled
			}
			if reselected, sErr := w.syncSentFolder(ctx, client, rawConn, freshAcc, sentMailbox); sErr != nil {
				return sErr
			} else if reselected != nil {
				mbox = reselected
			}
			lastSentCheck = time.Now()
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
	var idleCmd *imapclient.IdleCommand
	if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		var iErr error
		idleCmd, iErr = client.Idle()
		return iErr
	}); err != nil {
		return fmt.Errorf("进入 IMAP IDLE 失败: %w", err)
	}
	if w.manager != nil {
		w.manager.recordIdleHit(w.accountID)
	}
	// IDLE 阻塞等待期间清空固定超时，由 keepalive 定时器主动唤醒
	_ = rawConn.SetDeadline(time.Time{})

	stopIdleDone := make(chan struct{})
	helperDone := make(chan struct{})
	obs.Go(nil, "imap_idle_keepalive", func() {
		defer close(helperDone)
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
		// 退出 IDLE 时挂载 10 秒硬看门狗，若代理或 NAT 半开静默断流将直接关闭底层连接唤醒 Wait
		watchdog := time.AfterFunc(10*time.Second, func() {
			_ = rawConn.Close()
		})
		_ = rawConn.SetDeadline(time.Now().Add(10 * time.Second))
		_ = idleCmd.Close()
		select {
		case <-stopIdleDone:
		case <-time.After(10 * time.Second):
		}
		watchdog.Stop()
	})

	waitErr := idleCmd.Wait()
	close(stopIdleDone)
	<-helperDone
	_ = rawConn.SetDeadline(time.Time{})
	return waitErr
}

func (w *AccountWorker) broadcastAccountUpdate() {
	if w.hub == nil || w.store == nil {
		return
	}
	if acc, err := w.store.GetAccount(w.accountID); err == nil {
		prog := w.GetSyncProgress()
		if acc.Enabled && acc.InitialFetchLimit == store.FullSyncFetchLimit {
			acc.SyncingFull = prog.SyncingFull
			acc.SyncQueued = prog.SyncQueued
			acc.SyncSynced = prog.Synced
			acc.SyncTotal = prog.Total
		}
		w.hub.Broadcast("account_updated", acc)
	}
	if counts, err := w.store.GetOverviewCounts(); err == nil {
		w.hub.Broadcast("overview_counts", counts)
	}
}

func (w *AccountWorker) broadcastAccountProgressOnly() {
	if acc, err := w.store.GetAccount(w.accountID); err == nil {
		prog := w.GetSyncProgress()
		if acc.Enabled && acc.InitialFetchLimit == store.FullSyncFetchLimit {
			acc.SyncingFull = prog.SyncingFull
			acc.SyncQueued = prog.SyncQueued
			acc.SyncSynced = prog.Synced
			acc.SyncTotal = prog.Total
		}
		w.hub.Broadcast("account_updated", acc)
	}
}

func sendClientID(ctx context.Context, client *imapclient.Client, rawConn net.Conn) error {
	return runWithConnTimeout(ctx, rawConn, 10*time.Second, func() error {
		_, err := client.ID(&imap.IDData{
			Name:       "MailLite",
			Version:    "1.0.0",
			Vendor:     "MailLiteClient",
			SupportURL: "https://mail.163.com",
		}).Wait()
		return err
	})
}

func isBenignDisconnect(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, net.ErrClosed) {
		return true
	}
	s := strings.ToLower(err.Error())
	if strings.Contains(s, "imapwire:") {
		// 仅将纯空闲 EOF 类 wire 错误视为良性断开，排除协议语法解析错误避免 800ms 死循环刷命令
		return strings.Contains(s, "eof")
	}
	return strings.Contains(s, "eof") ||
		strings.Contains(s, "connection reset") ||
		strings.Contains(s, "broken pipe") ||
		strings.Contains(s, "closed network connection")
}

// isEstablishedSessionIdleTimeout 判断已稳定建立的 IMAP 会话是否因休眠唤醒、网络切换或 NAT 半开回收触发保活读超时。
func isEstablishedSessionIdleTimeout(err error) bool {
	if err == nil {
		return false
	}
	return isEstablishedIMAPCommandTimeoutLower(strings.ToLower(err.Error()))
}

func isThrottleOrQuotaError(err error) bool {
	if err == nil {
		return false
	}
	var imapErr *imap.Error
	if errors.As(err, &imapErr) {
		switch imapErr.Code {
		case imap.ResponseCodeOverQuota, imap.ResponseCodeLimit, imap.ResponseCodeUnavailable, imap.ResponseCodeInUse:
			return true
		}
	}
	s := strings.ToLower(err.Error())
	for _, kw := range []string{
		"overquota", "throttl", "bandwidth", "too many",
		"systembusy", "frequency", "rate limit", "exceeded",
	} {
		if strings.Contains(s, kw) {
			return true
		}
	}
	return false
}
