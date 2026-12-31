package mail

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-sasl"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

const (
	// 单附件按需拉取体积硬上限（64 MB），防止极端超大视频/归档引发内存暴涨或 OOM
	maxOnDemandAttachmentBytes int64 = 64 * 1024 * 1024
	// 远端整封邮件原始体积上限（按 64 MB 附件经过 base64 ~4/3 编码膨胀并预留正文/头余量）
	maxOnDemandRFC822Bytes int64 = maxOnDemandAttachmentBytes*4/3 + 4*1024*1024
	// 全局并发 IMAP 附件按需拉取槽位上限，防止并发 Range/视频请求挤占内存与连接池
	maxConcurrentAttachmentFetch = 3
	// 全局与单 Host IMAP 拨号（建连+登录握手）并发上限，避免突发 OTP 重连风暴触发邮局并发连接封禁
	maxConcurrentGlobalDials  = 6
	maxConcurrentPerHostDials = 3
)

const (
	PowerModeForeground = "foreground"
	PowerModeBackground = "background"
)

var (
	// ErrAttachmentPathOutsideDir 表示附件本地路径超出受控缓存目录或经符号链接逃逸
	ErrAttachmentPathOutsideDir = errors.New("附件本地路径超出受控缓存目录")
	// ErrAttachmentTooLarge 表示附件或远端邮件体积超过按需拉取安全上限
	ErrAttachmentTooLarge = errors.New("附件体积超过按需拉取上限")
)

type attachmentFetchFlight struct {
	done chan struct{}
	path string
	err  error
}

// Manager 协调所有邮箱账号的实时监听协程、连接测试与大附件按需回源下载
type Manager struct {
	store          *store.Store
	hub            *notify.Hub
	attachmentsDir string

	mu             sync.RWMutex
	stopped        bool
	ctx            context.Context
	cancel         context.CancelFunc
	workers        map[int64]*AccountWorker
	fullGate       *fullSyncGate
	paused         bool
	powerMode      string
	freeMemTimer   *time.Timer
	freeMemDelay   time.Duration
	freeMemFn      func()
	strictReadonly atomic.Int32 // 0 is the zero-value default, which means enabled
	desktopManaged bool
	notifyFn       func(notify.DesktopNotifyPayload)
	graphFlagQueue GraphFlagQueue
	outboxWorker   *outboxWorker
	actionWorker   *actionWorker
	bgWG           sync.WaitGroup

	oauthMu           sync.Mutex
	oauthAccountLocks map[int64]*sync.Mutex
	oauthFlowMu       sync.Mutex
	oauthFlows        map[string]*outlookOAuthFlow
	oauthTickets      map[string]*outlookOAuthTicket

	attFetchMu  sync.Mutex
	attInFlight map[int64]*attachmentFetchFlight
	attFetchSem chan struct{}

	dialMu           sync.Mutex
	dialGlobalSem    chan struct{}
	dialHostSems     map[string]chan struct{}
	dialGlobalLimit  int // 测试覆盖钩子，零值取 maxConcurrentGlobalDials
	dialPerHostLimit int // 测试覆盖钩子，零值取 maxConcurrentPerHostDials

	syncStatsMu sync.Mutex
	syncStats   map[int64]*accountSyncStats
}

// SetDesktopNotifier 配置桌面宿主通知回调；当 desktopManaged 为 true 时，由宿主接管系统通知与自动拷码，跳过旧版 osascript
func (m *Manager) SetDesktopNotifier(desktopManaged bool, fn func(notify.DesktopNotifyPayload)) {
	m.mu.Lock()
	m.desktopManaged = desktopManaged
	m.notifyFn = fn
	workers := make([]*AccountWorker, 0, len(m.workers))
	for _, wk := range m.workers {
		workers = append(workers, wk)
	}
	m.mu.Unlock()

	for _, wk := range workers {
		wk.SetDesktopNotifier(desktopManaged, fn)
	}
}

// Pause 在系统即将休眠或未来移动端退入后台时优雅暂停全部 IMAP 长连接，避免留下半开死连接
func (m *Manager) Pause() {
	m.mu.Lock()
	if m.paused {
		m.mu.Unlock()
		return
	}
	m.paused = true
	workers := make([]*AccountWorker, 0, len(m.workers))
	for _, wk := range m.workers {
		workers = append(workers, wk)
	}
	m.mu.Unlock()

	for _, wk := range workers {
		wk.Pause()
	}
}

// Resume 在系统唤醒或未来移动端回到前台时立即恢复全部 IMAP 监听并触发增量补拉
func (m *Manager) Resume() {
	m.mu.Lock()
	wasPaused := m.paused
	m.paused = false
	workers := make([]*AccountWorker, 0, len(m.workers))
	for _, wk := range m.workers {
		workers = append(workers, wk)
	}
	m.mu.Unlock()

	for _, wk := range workers {
		if wasPaused {
			wk.Resume()
		} else {
			// 即便未曾 Pause（如桌面端仅从锁屏/断网恢复），也主动重置可能半开的连接并触发同步
			wk.ReconnectNow()
		}
	}
}

// IsPaused 返回当前协程池是否处于休眠暂停态
func (m *Manager) IsPaused() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.paused
}

// NormalizePowerMode 规范化运行模式字符串，仅接受 foreground 与 background
func NormalizePowerMode(mode string) (string, error) {
	normalized := strings.ToLower(strings.TrimSpace(mode))
	switch normalized {
	case PowerModeForeground, PowerModeBackground:
		return normalized, nil
	default:
		return "", fmt.Errorf("无效的运行模式 %q：仅支持 %s（前台）或 %s（后台）", mode, PowerModeForeground, PowerModeBackground)
	}
}

// PowerMode 返回当前系统运行模式（未初始化时默认前台）
func (m *Manager) PowerMode() string {
	if m == nil {
		return PowerModeForeground
	}
	m.mu.RLock()
	mode := m.powerMode
	m.mu.RUnlock()
	if mode == "" {
		return PowerModeForeground
	}
	return mode
}

// SetPowerMode 切换前台/后台运行模式：
// 切入后台时延迟释放一次 OS 内存并降频后台巡检；切回前台时取消待释放定时器并唤醒全部活跃协程补拉。
func (m *Manager) SetPowerMode(mode string) error {
	normalized, err := NormalizePowerMode(mode)
	if err != nil {
		return err
	}
	if normalized == PowerModeBackground {
		m.mu.Lock()
		if m.powerMode == PowerModeBackground {
			m.mu.Unlock()
			return nil
		}
		m.powerMode = PowerModeBackground
		if m.freeMemTimer != nil {
			m.freeMemTimer.Stop()
			m.freeMemTimer = nil
		}
		delay := m.freeMemDelay
		if delay <= 0 {
			delay = 15 * time.Second
		}
		freeFn := m.freeMemFn
		if freeFn == nil {
			freeFn = debug.FreeOSMemory
		}
		var timer *time.Timer
		timer = time.AfterFunc(delay, func() {
			m.mu.Lock()
			shouldFree := !m.stopped && m.powerMode == PowerModeBackground && m.freeMemTimer == timer
			if shouldFree {
				m.freeMemTimer = nil
			}
			m.mu.Unlock()
			if shouldFree {
				freeFn()
			}
		})
		m.freeMemTimer = timer
		m.mu.Unlock()
		return nil
	}

	m.mu.Lock()
	wasBackground := m.powerMode == PowerModeBackground
	if m.freeMemTimer != nil {
		m.freeMemTimer.Stop()
		m.freeMemTimer = nil
	}
	m.powerMode = PowerModeForeground
	var workers []*AccountWorker
	if wasBackground {
		workers = make([]*AccountWorker, 0, len(m.workers))
		for _, wk := range m.workers {
			workers = append(workers, wk)
		}
	}
	m.mu.Unlock()

	if wasBackground {
		for _, wk := range workers {
			wk.WakeForForegroundRefresh()
		}
	}
	return nil
}

// NewManager 创建多邮箱协程池管理器
func NewManager(st *store.Store, hub *notify.Hub, attachmentsDir string) *Manager {
	ctx, cancel := context.WithCancel(context.Background())
	m := &Manager{
		store:          st,
		hub:            hub,
		attachmentsDir: attachmentsDir,
		ctx:            ctx,
		cancel:         cancel,
		workers:        make(map[int64]*AccountWorker),
		powerMode:      PowerModeForeground,
		freeMemDelay:   15 * time.Second,
		freeMemFn:      debug.FreeOSMemory,
		attFetchSem:    make(chan struct{}, maxConcurrentAttachmentFetch),
		syncStats:      make(map[int64]*accountSyncStats),
	}
	if config.IsLite {
		m.strictReadonly.Store(1)
	} else {
		m.strictReadonly.Store(-1)
	}
	m.fullGate = newFullSyncGate(maxConcurrentFullSync, func(nextAccountID int64) {
		m.mu.RLock()
		wk := m.workers[nextAccountID]
		m.mu.RUnlock()
		if wk != nil {
			wk.Wakeup()
		}
	})
	m.graphFlagQueue = newGraphFlagQueue(m)
	m.outboxWorker = newOutboxWorker(m)
	m.actionWorker = newActionWorker(m)
	return m
}

// SetStrictReadonly controls whether local flag changes may be sent back to IMAP.
// A zero-value Manager follows config.IsLite until this method is called.
func (m *Manager) SetStrictReadonly(enabled bool) {
	if m == nil {
		return
	}
	if enabled {
		m.strictReadonly.Store(1)
	} else {
		m.strictReadonly.Store(-1)
	}
}

func (m *Manager) strictReadonlyEnabled() bool {
	if m == nil {
		return config.IsLite
	}
	v := m.strictReadonly.Load()
	if v == 0 {
		return config.IsLite
	}
	return v > 0
}

// AttachmentsDir 返回当前管理器受控的本地附件缓存根目录
func (m *Manager) AttachmentsDir() string {
	if m == nil {
		return ""
	}
	return m.attachmentsDir
}

// Start 启动所有已启用邮箱账号的后台监听协程，并恢复 outbox 待发投递引擎
func (m *Manager) Start() error {
	accounts, err := m.store.ListAccounts()
	if err != nil {
		return err
	}
	if err := m.resetAndStartOutboxWorker(); err != nil {
		return err
	}
	if m.actionWorker != nil {
		m.actionWorker.Start()
	}
	for _, acc := range accounts {
		if acc.Enabled {
			m.startWorker(acc.ID)
		}
	}
	return nil
}

// Stop 优雅停止所有活跃的 IMAP 监听协程
func (m *Manager) Stop() {
	m.mu.Lock()
	m.stopped = true
	m.cancel()
	if m.freeMemTimer != nil {
		m.freeMemTimer.Stop()
		m.freeMemTimer = nil
	}
	list := make([]*AccountWorker, 0, len(m.workers))
	for _, w := range m.workers {
		list = append(list, w)
	}
	m.workers = make(map[int64]*AccountWorker)
	m.mu.Unlock()

	if m.actionWorker != nil {
		m.actionWorker.Stop()
	}
	if m.outboxWorker != nil {
		m.outboxWorker.Stop()
	}

	var wg sync.WaitGroup
	for _, w := range list {
		wg.Add(1)
		wk := w
		obs.Go(nil, "worker_stop", func() {
			defer wg.Done()
			wk.Stop()
		})
	}
	wg.Wait()
	m.bgWG.Wait()

	m.oauthFlowMu.Lock()
	flows := make([]*outlookOAuthFlow, 0, len(m.oauthFlows))
	for _, fl := range m.oauthFlows {
		flows = append(flows, fl)
	}
	m.oauthFlows = nil
	m.oauthTickets = nil
	m.oauthFlowMu.Unlock()
	for _, fl := range flows {
		fl.stop()
	}
}

// ReloadAccount 在新增、修改账号配置或切换开关后无缝重启对应账号的协程
func (m *Manager) ReloadAccount(accountID int64) {
	m.RemoveAccount(accountID)
	m.mu.RLock()
	stopped := m.stopped || m.ctx.Err() != nil
	m.mu.RUnlock()
	if stopped {
		return
	}
	acc, err := m.store.GetAccount(accountID)
	if err != nil || !acc.Enabled {
		return
	}
	m.startWorker(accountID)
}

// ReloadAll 在修改全局代理等系统级配置后平滑热重启所有启用账号
func (m *Manager) ReloadAll() {
	m.mu.RLock()
	stopped := m.stopped || m.ctx.Err() != nil
	m.mu.RUnlock()
	if stopped {
		return
	}
	accounts, err := m.store.ListAccounts()
	if err != nil {
		return
	}
	for _, acc := range accounts {
		m.ReloadAccount(acc.ID)
	}
}

// RemoveAccount 停止并移除指定账号的后台监听协程
func (m *Manager) RemoveAccount(accountID int64) {
	m.mu.Lock()
	wk, exists := m.workers[accountID]
	if exists {
		delete(m.workers, accountID)
	}
	m.mu.Unlock()

	if exists {
		wk.Stop()
	}
	if m.fullGate != nil {
		m.mu.RLock()
		_, occupied := m.workers[accountID]
		m.mu.RUnlock()
		if !occupied {
			m.fullGate.release(accountID)
		}
	}
}

// TriggerSync 立即唤醒指定账号执行增量拉取
func (m *Manager) TriggerSync(accountID int64) {
	m.mu.RLock()
	wk := m.workers[accountID]
	m.mu.RUnlock()

	if wk != nil {
		wk.TriggerSync()
		return
	}
	// 若之前处于未启动态但账号已启用，重新拉起
	if acc, err := m.store.GetAccount(accountID); err == nil && acc.Enabled {
		if store.IsCFInboundProvider(acc.Provider) {
			return
		}
		m.startWorker(accountID)
	}
}

// SyncAccountNow 立即唤醒指定账号并在给定超时内等待本轮拉取完成
func (m *Manager) SyncAccountNow(ctx context.Context, accountID int64, timeout time.Duration) {
	m.mu.RLock()
	wk := m.workers[accountID]
	m.mu.RUnlock()

	if wk == nil {
		if acc, err := m.store.GetAccount(accountID); err == nil && acc.Enabled {
			if store.IsCFInboundProvider(acc.Provider) {
				return
			}
			m.startWorker(accountID)
			m.mu.RLock()
			wk = m.workers[accountID]
			m.mu.RUnlock()
		}
	}
	if wk != nil {
		wk.SyncNow(ctx, timeout)
	}
}

// TriggerSyncAll 立即唤醒所有在线邮箱执行同步刷新
func (m *Manager) TriggerSyncAll() {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, wk := range m.workers {
		wk.TriggerSync()
	}
}

// TriggerFullSync 标记指定邮箱拉取全部收件箱历史邮件（支持存量老账号一键补拉与断点续传）并立即唤醒协程
func (m *Manager) TriggerFullSync(accountID int64) (*store.Account, error) {
	current, err := m.store.GetAccount(accountID)
	if err != nil {
		return nil, err
	}
	if store.IsCFInboundProvider(current.Provider) {
		// 纯入站逻辑账号没有远端文件夹游标，跳过全量回填请求直接返回当前状态
		m.DecorateAccount(current)
		return current, nil
	}
	acc, err := m.store.RequestAccountFullSync(accountID)
	if err != nil {
		return nil, err
	}
	if acc.Enabled {
		m.TriggerSync(accountID)
	}
	m.DecorateAccount(acc)
	return acc, nil
}

// DecorateAccount 将后台协程实时的全量回填进度注入单个账号视图对象
func (m *Manager) DecorateAccount(acc *store.Account) {
	if acc == nil {
		return
	}
	m.mu.RLock()
	wk := m.workers[acc.ID]
	m.mu.RUnlock()
	if wk == nil {
		return
	}
	prog := wk.GetSyncProgress()
	acc.SyncingFull = prog.SyncingFull
	acc.SyncQueued = prog.SyncQueued
	acc.SyncSynced = prog.Synced
	acc.SyncTotal = prog.Total
}

// DecorateAccounts 批量注入所有在线协程的全量回填实时进度
func (m *Manager) DecorateAccounts(list []store.Account) {
	if len(list) == 0 {
		return
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	for i := range list {
		if wk := m.workers[list[i].ID]; wk != nil {
			prog := wk.GetSyncProgress()
			list[i].SyncingFull = prog.SyncingFull
			list[i].SyncQueued = prog.SyncQueued
			list[i].SyncSynced = prog.Synced
			list[i].SyncTotal = prog.Total
		}
	}
}

// SyncAllNow 并发唤醒所有在线邮箱并在给定超时内等待本轮增量巡检完成
func (m *Manager) SyncAllNow(ctx context.Context, timeout time.Duration) {
	m.mu.RLock()
	list := make([]*AccountWorker, 0, len(m.workers))
	for _, wk := range m.workers {
		list = append(list, wk)
	}
	m.mu.RUnlock()

	if len(list) == 0 {
		return
	}
	var wg sync.WaitGroup
	for _, wk := range list {
		wg.Add(1)
		wkCopy := wk
		obs.Go(nil, "worker_sync_now", func() {
			defer wg.Done()
			wkCopy.SyncNow(ctx, timeout)
		})
	}
	wg.Wait()
}

// runNotifyAsync 在管理器未停止期间登记后台通知任务，确保 Stop 能等待推送协程收尾且不与 Wait 并发竞态
func (m *Manager) runNotifyAsync(name string, fn func()) bool {
	if m == nil || fn == nil {
		return false
	}
	m.mu.Lock()
	if m.stopped || m.ctx.Err() != nil {
		m.mu.Unlock()
		return false
	}
	m.bgWG.Add(1)
	m.mu.Unlock()
	obs.Go(nil, name, func() {
		defer m.bgWG.Done()
		fn()
	})
	return true
}

// NotifyInboundMessages 广播 Cloudflare Email Routing 等外部实时推送新入库的邮件，
// 并复用与 IMAP 增量收件完全一致的多渠道通知流程（严格遵循免打扰、发件人静音/屏蔽与各渠道开关）。
func (m *Manager) NotifyInboundMessages(ctx context.Context, acc store.Account, inserted []store.MessageSummary) {
	if m == nil || m.store == nil || len(inserted) == 0 {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if m.hub != nil {
		for _, item := range inserted {
			m.hub.Broadcast("new_message", item)
		}
	}
	if ctx.Err() != nil {
		return
	}

	var inboundArrived []store.MessageSummary
	var unmuted []store.MessageSummary
	for _, item := range inserted {
		if strings.EqualFold(item.Direction, "outbound") {
			continue
		}
		inboundArrived = append(inboundArrived, item)
		sKey := store.ComputeSenderKey(item.FromAddress, item.FromName)
		if !m.store.IsSenderMuted(sKey) && !m.store.IsSenderBlocked(sKey) {
			unmuted = append(unmuted, item)
		}
	}
	if len(inboundArrived) == 0 {
		return
	}

	settings, err := m.store.GetSettings()
	if err != nil {
		return
	}
	proxyForPush := ResolveEffectiveProxy("auto_proxy", "", settings.GlobalProxy)
	quietNow := notify.IsInQuietHours(time.Now(), settings.DNDEnabled, settings.DNDStart, settings.DNDEnd)
	if len(unmuted) > 0 && !quietNow {
		if settings.DesktopNotify {
			m.mu.Lock()
			desktopManaged := m.desktopManaged
			notifyFn := m.notifyFn
			m.mu.Unlock()

			payloads := notify.BuildDesktopNotifyPayloads(unmuted, settings.NotifySound, settings.AutoCopyOTP)
			for _, p := range payloads {
				if m.hub != nil {
					m.hub.Broadcast("desktop_notify", p)
				}
				if notifyFn != nil {
					notifyFn(p)
				}
			}
			if !desktopManaged && (m.hub == nil || !m.hub.HasDesktopClient()) {
				notify.SendDesktopNotifications(unmuted, settings.NotifySound, settings.AutoCopyOTP)
			}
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
			m.runNotifyAsync("push_bark_notifications", func() {
				pushCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
				defer cancel()
				if bErr := notify.SendBarkNotifications(pushCtx, barkMsgs, barkCfg); bErr != nil && ctx.Err() == nil {
					log.Printf("[bark] 推送失败: %v", bErr)
				}
			})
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
			m.runNotifyAsync("push_tgbot_notifications", func() {
				pushCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
				defer cancel()
				if tErr := notify.SendTelegramBotNotifications(pushCtx, tgMsgs, tgCfg); tErr != nil && ctx.Err() == nil {
					log.Printf("[tgbot] 推送失败: %v", tErr)
				}
			})
		}
		if settings.NtfyEnabled && strings.TrimSpace(settings.NtfyURL) != "" {
			ntfyMsgs := append([]store.MessageSummary(nil), unmuted...)
			ntfyCfg := notify.NtfyConfig{
				Enabled:  settings.NtfyEnabled,
				URL:      settings.NtfyURL,
				Token:    settings.NtfyToken,
				OnlyOTP:  settings.NtfyOnlyOTP,
				ProxyURL: proxyForPush,
			}
			m.runNotifyAsync("push_ntfy_notifications", func() {
				pushCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
				defer cancel()
				if nErr := notify.SendNtfyNotifications(pushCtx, ntfyMsgs, ntfyCfg); nErr != nil && ctx.Err() == nil {
					log.Printf("[ntfy] 推送失败: %v", nErr)
				}
			})
		}
		if settings.WebhookEnabled && strings.TrimSpace(settings.WebhookURL) != "" {
			hookMsgs := append([]store.MessageSummary(nil), unmuted...)
			hookCfg := notify.WebhookConfig{
				Enabled:  settings.WebhookEnabled,
				URL:      settings.WebhookURL,
				Secret:   settings.WebhookSecret,
				OnlyOTP:  settings.WebhookOnlyOTP,
				ProxyURL: proxyForPush,
			}
			m.runNotifyAsync("push_webhook_notifications", func() {
				pushCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
				defer cancel()
				if hErr := notify.SendWebhookNotifications(pushCtx, hookMsgs, hookCfg); hErr != nil && ctx.Err() == nil {
					log.Printf("[webhook] 推送失败: %v", hErr)
				}
			})
		}
	}
}

// QueueFlagUpdate 将本地已读/未读、星标或删除变更异步回写至远端 IMAP 服务器
// GraphFlagQueue 预留 Graph 远端 Flag 回写队列钩子：M2 接入 Microsoft Graph 后实现托管账号的远端已读/星标同步
type GraphFlagQueue interface {
	EnqueueFlagUpdate(targets []store.MessageFlagTarget, flag imap.Flag, add bool)
}

// SetGraphFlagQueue 注册 Microsoft Graph 远端 Flag 回写队列钩子（M2 接入）
func (m *Manager) SetGraphFlagQueue(q GraphFlagQueue) {
	m.mu.Lock()
	m.graphFlagQueue = q
	m.mu.Unlock()
}

// QueueFlagUpdate 将本地 Flag 变更分发到对应账号的 IMAP 回写队列；
// Transport 为 graph 的远端邮件绝不交给 IMAP Worker（不产生无效 UID 操作），统一转交预留的 Graph 队列钩子
func (m *Manager) QueueFlagUpdate(targets []store.MessageFlagTarget, flag imap.Flag, add bool) {
	if m == nil || m.strictReadonlyEnabled() {
		return
	}
	var graphTargets []store.MessageFlagTarget
	m.mu.RLock()
	if m.strictReadonlyEnabled() {
		m.mu.RUnlock()
		return
	}
	for _, t := range targets {
		if strings.EqualFold(strings.TrimSpace(t.Transport), "graph") {
			graphTargets = append(graphTargets, t)
			continue
		}
		if t.UID == 0 {
			// 无远端 IMAP UID 的条目（无效占位/未同步）不得误发给 IMAP Worker
			continue
		}
		if wk, ok := m.workers[t.AccountID]; ok {
			wk.EnqueueFlagOp(t.Mailbox, t.UID, flag, add)
		}
	}
	graphHook := m.graphFlagQueue
	m.mu.RUnlock()

	if len(graphTargets) > 0 {
		if graphHook == nil && m.store != nil {
			m.mu.Lock()
			if m.graphFlagQueue == nil {
				m.graphFlagQueue = newGraphFlagQueue(m)
			}
			graphHook = m.graphFlagQueue
			m.mu.Unlock()
		}
		if graphHook != nil {
			graphHook.EnqueueFlagUpdate(graphTargets, flag, add)
		}
	}
}

func (m *Manager) startWorker(accountID int64) {
	if m.store != nil {
		if acc, err := m.store.GetAccountConfig(accountID); err == nil && acc != nil && store.IsCFInboundProvider(acc.Provider) {
			// cf_inbound 为纯推送入库逻辑账号，不存在 IMAP/Graph 服务器，绝不启动监听协程
			return
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.stopped || m.ctx.Err() != nil {
		return
	}
	if _, exists := m.workers[accountID]; exists {
		return
	}
	wk := newAccountWorker(accountID, m.store, m.hub, m.attachmentsDir, m.fullGate)
	wk.manager = m
	wk.SetDesktopNotifier(m.desktopManaged, m.notifyFn)
	if m.paused {
		wk.Pause()
	}
	m.workers[accountID] = wk
	wk.Start(m.ctx)
}

// TestConnectionInput 保存前连接测试请求参数
type TestConnectionInput struct {
	AccountID          int64  `json:"account_id"`
	Email              string `json:"email"`
	Provider           string `json:"provider"`
	IMAPHost           string `json:"imap_host"`
	IMAPPort           int    `json:"imap_port"`
	AuthType           string `json:"auth_type"`
	Password           string `json:"password"`
	OAuthTicket        string `json:"oauth_ticket,omitempty"`
	OAuthProvider      string `json:"oauth_provider,omitempty"`
	OAuthClientID      string `json:"oauth_client_id,omitempty"`
	OAuthClientSecret  string `json:"oauth_client_secret,omitempty"`
	OAuthTenant        string `json:"oauth_tenant,omitempty"`
	OAuthRefreshToken  string `json:"oauth_refresh_token,omitempty"`
	OAuthAccessToken   string `json:"oauth_access_token,omitempty"`
	OAuthScope         string `json:"oauth_scope,omitempty"`
	OAuthExpiresAt     string `json:"oauth_expires_at,omitempty"`
	ProxyMode          string `json:"proxy_mode"`
	CustomProxy        string `json:"custom_proxy"`
	PreferredTransport string `json:"preferred_transport,omitempty"`
}

// TestConnectionResult 连接测试实测诊断结果
type TestConnectionResult struct {
	Success        bool   `json:"success"`
	MessageCount   uint32 `json:"message_count"`
	LatencyMs      int64  `json:"latency_ms"`
	EffectiveRoute string `json:"effective_route"`
	SupportsIdle   bool   `json:"supports_idle"`
	AuthType       string `json:"auth_type,omitempty"`
	TransportUsed  string `json:"transport_used,omitempty"`
	Error          string `json:"error,omitempty"`
}

func isLoginCommandRejectedForSASLFallback(err error) bool {
	if err == nil {
		return false
	}
	var imapErr *imap.Error
	if errors.As(err, &imapErr) {
		if imapErr.Type == imap.StatusResponseTypeBad {
			return true
		}
		if imapErr.Code == imap.ResponseCodePrivacyRequired {
			return true
		}
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "logindisabled") ||
		strings.Contains(lower, "login is disabled") ||
		strings.Contains(lower, "login disabled") ||
		strings.Contains(lower, "login command disabled") ||
		strings.Contains(lower, "privacyrequired") ||
		strings.Contains(lower, "use authenticate") ||
		strings.Contains(lower, "command not supported") ||
		strings.Contains(lower, "unknown command")
}

// authenticateIMAPWithPassword 兼容标准 LOGIN 命令与禁用 LOGIN 强制要求 SASL AUTHENTICATE PLAIN 的加固邮局（如 Dovecot / Cyrus / Proton Bridge）
func authenticateIMAPWithPassword(
	ctx context.Context,
	rawConn net.Conn,
	client *imapclient.Client,
	email string,
	password string,
	timeout time.Duration,
) error {
	caps := client.Caps()
	capAuthPlain := imap.AuthCap(sasl.Plain)
	if caps.Has(imap.CapLoginDisabled) && caps.Has(capAuthPlain) {
		return runWithConnTimeout(ctx, rawConn, timeout, func() error {
			return client.Authenticate(sasl.NewPlainClient("", email, password))
		})
	}

	loginErr := runWithConnTimeout(ctx, rawConn, timeout, func() error {
		return client.Login(email, password).Wait()
	})
	if loginErr == nil {
		return nil
	}
	if ctx.Err() == nil && !isClientClosed(client) && isLoginCommandRejectedForSASLFallback(loginErr) {
		if len(caps) == 0 || caps.Has(capAuthPlain) {
			if authErr := runWithConnTimeout(ctx, rawConn, timeout, func() error {
				return client.Authenticate(sasl.NewPlainClient("", email, password))
			}); authErr == nil {
				return nil
			}
		}
	}
	return loginErr
}

func authenticateIMAPWithToken(ctx context.Context, rawConn net.Conn, client *imapclient.Client, email, accessToken string) error {
	saslCli := NewXOAuth2Client(email, accessToken)
	err := runWithConnTimeout(ctx, rawConn, 20*time.Second, func() error {
		return client.Authenticate(saslCli)
	})
	if err != nil {
		if ch := saslCli.LastChallenge(); ch != "" {
			return fmt.Errorf("%w (XOAUTH2: %s)", err, ch)
		}
		return err
	}
	return nil
}

// TestConnection 执行真实的 TLS 握手、代理验证、163 ID 声明、密码或 XOAUTH2 登录与收件箱打开测试
func (m *Manager) TestConnection(ctx context.Context, in TestConnectionInput) TestConnectionResult {
	email := strings.ToLower(strings.TrimSpace(in.Email))
	var existingAcc *store.Account
	if in.AccountID > 0 {
		existingAcc, _ = m.store.GetAccount(in.AccountID)
		if email == "" && existingAcc != nil {
			email = existingAcc.Email
		}
	}

	rawAuthType := strings.TrimSpace(in.AuthType)
	if rawAuthType == "" {
		if strings.TrimSpace(in.OAuthTicket) != "" || strings.TrimSpace(in.OAuthRefreshToken) != "" {
			rawAuthType = store.AuthTypeOAuth2
		} else if existingAcc != nil && strings.TrimSpace(in.Password) == "" && existingAcc.AuthType == store.AuthTypeOAuth2 {
			rawAuthType = store.AuthTypeOAuth2
		} else {
			rawAuthType = store.AuthTypePassword
		}
	}
	authType, authErr := store.NormalizeAuthType(rawAuthType)
	if authErr != nil {
		return TestConnectionResult{
			Success: false,
			Error:   authErr.Error(),
		}
	}

	// 读取 OAuth 临时票据解析出的实际登录邮箱；若尚未填写邮箱则优先回填，便于准确推导服务商与排障
	ticketResolvedEmail := ""
	if strings.TrimSpace(in.OAuthTicket) != "" {
		if _, resolvedEmail, tErr := m.PeekOAuthTicket(in.OAuthTicket); tErr == nil && resolvedEmail != "" {
			ticketResolvedEmail = resolvedEmail
			if email == "" {
				email = resolvedEmail
			}
		}
	}

	preset := InferPreset(email)
	inIMAPHost := strings.TrimSpace(in.IMAPHost)
	defaultBlindCustomHost := ""
	if dom := extractEmailDomain(email); dom != "" {
		defaultBlindCustomHost = "imap." + dom
	}
	// 新建测试未知自定义域名（未手动指定特殊主机，或仅带前端默认拼出的 imap.<domain>）时，通过 DNS MX 智能解析真实托管服务商
	if existingAcc == nil && preset.Provider == "custom" &&
		(inIMAPHost == "" || (defaultBlindCustomHost != "" && strings.EqualFold(inIMAPHost, defaultBlindCustomHost))) {
		mxPreset := ResolvePresetWithMX(ctx, email)
		if mxPreset.DetectedViaMX && mxPreset.ForwardingOnlyHint != "" && inIMAPHost == "" {
			return TestConnectionResult{
				Success:  false,
				AuthType: authType,
				Error:    mxPreset.ForwardingOnlyHint,
			}
		}
		if mxPreset.DetectedViaMX && mxPreset.IMAPHost != "" && !strings.EqualFold(mxPreset.IMAPHost, defaultBlindCustomHost) {
			preset = mxPreset
			if strings.EqualFold(inIMAPHost, defaultBlindCustomHost) {
				inIMAPHost = ""
			}
		}
	}
	provider := strings.TrimSpace(in.Provider)
	if provider == "" || (existingAcc == nil && provider == "custom" && preset.DetectedViaMX && preset.Provider != "custom") {
		if existingAcc != nil && existingAcc.Provider != "" && provider == "" {
			provider = existingAcc.Provider
		} else {
			provider = preset.Provider
		}
	}
	host := inIMAPHost
	if host == "" {
		if existingAcc != nil && existingAcc.IMAPHost != "" {
			host = existingAcc.IMAPHost
		} else {
			host = preset.IMAPHost
		}
	}
	canReuseStoredCreds := existingAcc != nil
	if canReuseStoredCreds && inIMAPHost != "" && !strings.EqualFold(inIMAPHost, strings.TrimSpace(existingAcc.IMAPHost)) {
		if !isMicrosoftOfficialIMAPHost(inIMAPHost) {
			canReuseStoredCreds = false
		}
	}
	port := in.IMAPPort
	if port <= 0 {
		if existingAcc != nil && existingAcc.IMAPPort > 0 {
			port = existingAcc.IMAPPort
		} else {
			port = preset.IMAPPort
		}
	}
	proxyMode := strings.ToLower(strings.TrimSpace(in.ProxyMode))
	if proxyMode == "" {
		if existingAcc != nil && existingAcc.ProxyMode != "" {
			proxyMode = existingAcc.ProxyMode
		} else {
			proxyMode = preset.DefaultProxyMode
		}
	}
	switch proxyMode {
	case "auto_proxy", "direct", "custom":
	default:
		return TestConnectionResult{
			Success: false,
			Error:   fmt.Sprintf("不支持的代理模式 %q（仅支持 auto_proxy / direct / custom）", in.ProxyMode),
		}
	}
	customProxy := strings.TrimSpace(in.CustomProxy)
	if proxyMode == "custom" && customProxy == "" {
		return TestConnectionResult{
			Success: false,
			Error:   "单独指定代理模式下必须填写自定义代理地址",
		}
	}
	if customProxy != "" {
		normProxy, err := ValidateProxyURL(customProxy)
		if err != nil {
			return TestConnectionResult{
				Success: false,
				Error:   err.Error(),
			}
		}
		customProxy = normProxy
	}

	settings, _ := m.store.GetSettings()
	proxyUsed := ResolveEffectiveProxy(proxyMode, customProxy, settings.GlobalProxy)
	routeDesc := "本机直连 (DIRECT)"
	if proxyUsed != "" {
		routeDesc = fmt.Sprintf("代理隧道 (%s)", RedactProxyURL(proxyUsed))
	}

	var secret string
	var oauthToken string
	var hasInlineOAuth = strings.TrimSpace(in.OAuthTicket) != "" || strings.TrimSpace(in.OAuthRefreshToken) != ""

	resolveOAuthToken := func(forceRefresh bool) (string, error) {
		if hasInlineOAuth {
			tmpIn := store.AccountInput{
				Email:             email,
				Provider:          provider,
				ProxyMode:         proxyMode,
				CustomProxy:       customProxy,
				AuthType:          store.AuthTypeOAuth2,
				OAuthTicket:       in.OAuthTicket,
				OAuthProvider:     in.OAuthProvider,
				OAuthClientID:     in.OAuthClientID,
				OAuthClientSecret: in.OAuthClientSecret,
				OAuthTenant:       in.OAuthTenant,
				OAuthRefreshToken: in.OAuthRefreshToken,
				OAuthAccessToken:  in.OAuthAccessToken,
				OAuthScope:        in.OAuthScope,
				OAuthExpiresAt:    in.OAuthExpiresAt,
			}
			cred, rErr := m.ResolveOAuthCredentialsFromInput(ctx, &tmpIn, forceRefresh)
			if rErr != nil {
				return "", rErr
			}
			if email == "" && strings.TrimSpace(tmpIn.Email) != "" {
				email = strings.ToLower(strings.TrimSpace(tmpIn.Email))
			}
			return cred.AccessToken, nil
		}
		if existingAcc != nil && existingAcc.EncryptedOAuth != "" {
			if !canReuseStoredCreds {
				return "", errors.New("修改了 IMAP 服务器地址，为防止凭据外泄请重新完成 OAuth2 授权或显式填写 Refresh Token 后再测试连接")
			}
			inClientID := strings.TrimSpace(in.OAuthClientID)
			inTenant := strings.TrimSpace(in.OAuthTenant)
			inClientSecret := strings.TrimSpace(in.OAuthClientSecret)

			existingClientID := strings.TrimSpace(existingAcc.OAuthClientID)
			existingTenant := strings.TrimSpace(existingAcc.OAuthTenant)
			if existingTenant == "" {
				existingTenant = "common"
			}
			normInTenant := ""
			if inTenant != "" {
				var tErr error
				normInTenant, tErr = store.ValidateOAuthTenant(inTenant)
				if tErr != nil {
					return "", tErr
				}
			}
			clientIDChanged := inClientID != "" && inClientID != existingClientID
			tenantChanged := normInTenant != "" && !strings.EqualFold(normInTenant, existingTenant)
			if clientIDChanged || tenantChanged || inClientSecret != "" {
				mu := m.accountOAuthLock(existingAcc.ID)
				mu.Lock()
				defer mu.Unlock()

				freshAcc, gErr := m.store.GetAccount(existingAcc.ID)
				if gErr != nil {
					return "", gErr
				}
				cred, dErr := m.store.DecryptAccountOAuth(freshAcc)
				if dErr != nil {
					return "", dErr
				}
				overrideCred := *cred
				if inClientID != "" {
					overrideCred.ClientID = inClientID
				}
				if normInTenant != "" {
					overrideCred.Tenant = normInTenant
				}
				if inClientSecret != "" {
					overrideCred.ClientSecret = inClientSecret
				}
				httpCli, _, hErr := newOAuthHTTPClient(proxyMode, customProxy, settings.GlobalProxy, 20*time.Second)
				if hErr != nil {
					return "", hErr
				}
				cid, ten := resolveEffectiveOutlookClientAndTenant("", "", &overrideCred, settings)
				updated, uErr := refreshOutlookCredentialsWithClient(ctx, httpCli, &overrideCred, cid, ten)
				if uErr != nil {
					return "", uErr
				}
				storedCID := strings.TrimSpace(cred.ClientID)
				if storedCID == "" {
					storedCID = existingClientID
				}
				// 同一 ClientID 下若发生 RefreshToken 轮换，必须立即持久化，防止旧 RefreshToken 作废后丢票
				if cid == storedCID && strings.TrimSpace(updated.RefreshToken) != "" && updated.RefreshToken != cred.RefreshToken {
					persistCred := *cred
					persistCred.RefreshToken = updated.RefreshToken
					persistCred.AccessToken = updated.AccessToken
					persistCred.TokenType = updated.TokenType
					if strings.TrimSpace(updated.Scope) != "" {
						persistCred.Scope = updated.Scope
					}
					persistCred.ExpiresAt = updated.ExpiresAt
					persistCred.UpdatedAt = updated.UpdatedAt
					if sErr := m.store.SaveAccountOAuth(freshAcc.ID, &persistCred); sErr != nil {
						return "", fmt.Errorf("保存轮换后的 OAuth2 令牌失败: %w", sErr)
					}
				}
				return updated.AccessToken, nil
			}
			tok, _, tErr := m.GetValidOAuthAccessToken(ctx, existingAcc, forceRefresh)
			return tok, tErr
		}
		return "", errors.New("请先完成 Microsoft OAuth2 授权登录或填写 Refresh Token")
	}

	// 识别 Microsoft OAuth2 上下文与显式 Graph 传输偏好，用于 443 端口 Graph 探活回退
	preferredTransport := strings.ToLower(strings.TrimSpace(in.PreferredTransport))
	if preferredTransport == "" && existingAcc != nil {
		preferredTransport = strings.ToLower(strings.TrimSpace(existingAcc.PreferredTransport))
	}
	isMSContext := false
	if existingAcc != nil {
		isMSContext = isMicrosoftOAuthAccount(existingAcc)
	} else {
		inProvider := strings.ToLower(strings.TrimSpace(provider))
		inOAuthProvider := strings.ToLower(strings.TrimSpace(in.OAuthProvider))
		domain := extractEmailDomain(email)
		isMSContext = inProvider == "outlook" || inOAuthProvider == "microsoft" || inOAuthProvider == "outlook" ||
			IsPersonalMicrosoftDomain(domain) ||
			strings.HasSuffix(domain, ".onmicrosoft.com") ||
			strings.HasSuffix(domain, ".partner.onmschina.cn") ||
			domain == "partner.outlook.cn" ||
			isMicrosoftOfficialIMAPHost(host)
	}
	start := time.Now()
	graphProbeFailure := func(gErr error) TestConnectionResult {
		return TestConnectionResult{
			Success:        false,
			EffectiveRoute: routeDesc,
			AuthType:       authType,
			TransportUsed:  "graph_api",
			LatencyMs:      time.Since(start).Milliseconds(),
			Error:          "Microsoft Graph 连接失败: " + gErr.Error(),
		}
	}
	graphProbe := func() (TestConnectionResult, bool) {
		if authType != store.AuthTypeOAuth2 || !isMSContext {
			return TestConnectionResult{}, false
		}
		// 仅显式 preferred_transport=graph 时把 Graph 探活失败当作最终结果（绝不静默跌落 IMAP）；
		// 普通 OAuth 账号仍沿用原回退策略，Graph 探活失败时交由后续 IMAP/OAuth 流程给出更贴合账号情况的错误。
		hardFail := preferredTransport == "graph"
		if existingAcc != nil {
			res, ok, gErr := m.probeMicrosoftGraphInbox(ctx, existingAcc, routeDesc, authType, time.Now())
			if !ok {
				if hardFail {
					return graphProbeFailure(errors.New("当前账号不满足 Microsoft Graph 探活条件")), true
				}
				return TestConnectionResult{}, false
			}
			if gErr != nil {
				if !hardFail {
					return TestConnectionResult{}, false
				}
				return graphProbeFailure(gErr), true
			}
			return res, true
		}
		if !hasInlineOAuth {
			if hardFail {
				return graphProbeFailure(errors.New("缺少 OAuth 授权凭据，无法完成 Microsoft Graph 探活")), true
			}
			return TestConnectionResult{}, false
		}
		// 未入库行内 OAuth2：使用内存态临时凭据完成 Graph 受众换票与收件箱探活，绝不写数据库
		tmpIn := store.AccountInput{
			Email:             email,
			Provider:          provider,
			IMAPHost:          host,
			IMAPPort:          port,
			ProxyMode:         proxyMode,
			CustomProxy:       customProxy,
			AuthType:          store.AuthTypeOAuth2,
			OAuthTicket:       in.OAuthTicket,
			OAuthProvider:     in.OAuthProvider,
			OAuthClientID:     in.OAuthClientID,
			OAuthClientSecret: in.OAuthClientSecret,
			OAuthTenant:       in.OAuthTenant,
			OAuthRefreshToken: in.OAuthRefreshToken,
			OAuthAccessToken:  in.OAuthAccessToken,
			OAuthScope:        in.OAuthScope,
			OAuthExpiresAt:    in.OAuthExpiresAt,
		}
		cred, cErr := m.ResolveInlineMicrosoftGraphCredentials(ctx, &tmpIn)
		if cErr != nil {
			if hardFail {
				return graphProbeFailure(cErr), true
			}
			return TestConnectionResult{}, false
		}
		if cred == nil || strings.TrimSpace(cred.GraphAccessToken) == "" {
			if hardFail {
				return graphProbeFailure(errors.New("未能获取 Microsoft Graph 访问令牌，请重新完成授权")), true
			}
			return TestConnectionResult{}, false
		}
		virtualAcc := &store.Account{
			Email:         email,
			Provider:      provider,
			IMAPHost:      host,
			IMAPPort:      port,
			AuthType:      store.AuthTypeOAuth2,
			OAuthProvider: "microsoft",
			ProxyMode:     proxyMode,
			CustomProxy:   customProxy,
		}
		res, ok, gErr := m.probeMicrosoftGraphInboxWithToken(ctx, virtualAcc, cred.GraphAccessToken, routeDesc, authType, time.Now())
		if !ok {
			if hardFail {
				return graphProbeFailure(errors.New("当前账号不满足 Microsoft Graph 探活条件")), true
			}
			return TestConnectionResult{}, false
		}
		if gErr != nil {
			if !hardFail {
				return TestConnectionResult{}, false
			}
			return graphProbeFailure(gErr), true
		}
		return res, true
	}

	if authType == store.AuthTypeOAuth2 && isMSContext && preferredTransport == "graph" {
		// 显式 preferred_transport=graph 账号只走 Graph 探活：失败时直接返回 Graph 错误，绝不静默跌落 IMAP
		if res, ok := graphProbe(); ok {
			res.LatencyMs = time.Since(start).Milliseconds()
			return res
		}
	}
	if authType == store.AuthTypeOAuth2 {
		var tErr error
		oauthToken, tErr = resolveOAuthToken(false)
		if tErr == nil && !isTokenSuitableForOutlookIMAP(oauthToken, "") {
			if freshTok, fErr := resolveOAuthToken(true); fErr == nil && freshTok != "" {
				oauthToken = freshTok
			}
		}
		if tErr != nil {
			if IsOAuthAudienceOrIMAPBlockedError(tErr) {
				if res, ok := graphProbe(); ok {
					return res
				}
			}
			return TestConnectionResult{
				Success:        false,
				EffectiveRoute: routeDesc,
				AuthType:       authType,
				Error:          HumanizeError(provider, host, proxyUsed, tErr),
			}
		}
	} else {
		secret = crypto.NormalizeSecret(provider, in.Password)
		if secret == "" && existingAcc != nil && existingAcc.EncryptedPassword != "" {
			if !canReuseStoredCreds {
				return TestConnectionResult{
					Success:  false,
					AuthType: authType,
					Error:    "修改了 IMAP 服务器地址，为防止凭据外泄请重新输入密码或授权码后再测试连接",
				}
			}
			secret, _ = m.store.DecryptAccountPassword(existingAcc)
		}
		if secret == "" {
			return TestConnectionResult{
				Success:  false,
				AuthType: authType,
				Error:    "请填写应用专用密码或客户端授权码",
			}
		}
	}

	if email == "" {
		return TestConnectionResult{
			Success:  false,
			AuthType: authType,
			Error:    "请填写邮箱地址",
		}
	}

	dialAndAuth := func(token string) (*imapclient.Client, net.Conn, error) {
		c, raw, dErr := DialIMAPTLS(ctx, host, port, proxyUsed, nil)
		if dErr != nil {
			return nil, nil, dErr
		}
		if NeedsNeteaseID(provider, host) {
			_ = sendClientID(ctx, c, raw)
		}
		var loginErr error
		if authType == store.AuthTypeOAuth2 {
			loginErr = authenticateIMAPWithToken(ctx, raw, c, email, token)
		} else {
			loginErr = authenticateIMAPWithPassword(ctx, raw, c, email, secret, 15*time.Second)
		}
		if loginErr != nil {
			_ = raw.SetDeadline(time.Now().Add(2 * time.Second))
			_ = c.Close()
			return nil, nil, loginErr
		}
		return c, raw, nil
	}

	client, rawConn, err := dialAndAuth(oauthToken)
	if err != nil && authType == store.AuthTypeOAuth2 && ctx.Err() == nil && isLikelyOAuthIMAPRejection(err) {
		if freshTok, fErr := resolveOAuthToken(true); fErr == nil && freshTok != "" {
			oauthToken = freshTok
			client, rawConn, err = dialAndAuth(freshTok)
		}
	}
	if err != nil {
		if authType == store.AuthTypeOAuth2 && isMSContext && ctx.Err() == nil &&
			(IsOAuthAudienceOrIMAPBlockedError(err) || IsBasicAuthDisabled(err) || isLikelyOAuthIMAPRejection(err)) {
			if res, ok := graphProbe(); ok {
				res.LatencyMs = time.Since(start).Milliseconds()
				return res
			}
		}
		errText := HumanizeError(provider, host, proxyUsed, err)
		if authType == store.AuthTypeOAuth2 &&
			ticketResolvedEmail != "" &&
			!strings.EqualFold(email, ticketResolvedEmail) &&
			isLikelyOAuthIMAPRejection(err) {
			errText = fmt.Sprintf(
				"当前填写的邮箱（%s）与浏览器实际授权登录的 Microsoft 账号（%s）不一致，请将邮箱地址改为 %s 或使用对应账号重新授权（原始信息: %s）",
				email, ticketResolvedEmail, ticketResolvedEmail, err.Error(),
			)
		}
		return TestConnectionResult{
			Success:        false,
			EffectiveRoute: routeDesc,
			AuthType:       authType,
			Error:          errText,
		}
	}
	closeClient := func(c *imapclient.Client, r net.Conn) {
		if r != nil {
			_ = r.SetDeadline(time.Now().Add(2 * time.Second))
		}
		if c != nil {
			_ = c.Close()
		}
	}
	defer func() {
		closeClient(client, rawConn)
	}()

	if NeedsNeteaseID(provider, host) {
		_ = sendClientID(ctx, client, rawConn)
	}

	selectInbox := func(c *imapclient.Client, r net.Conn) (*imap.SelectData, error) {
		var box *imap.SelectData
		sErr := runWithConnTimeout(ctx, r, 15*time.Second, func() error {
			var innerErr error
			box, innerErr = c.Select("INBOX", &imap.SelectOptions{ReadOnly: true}).Wait()
			return innerErr
		})
		if sErr != nil && IsUnsafeLoginNeedID(sErr) && !isClientClosed(c) {
			_ = sendClientID(ctx, c, r)
			sErr = runWithConnTimeout(ctx, r, 15*time.Second, func() error {
				var innerErr error
				box, innerErr = c.Select("INBOX", &imap.SelectOptions{ReadOnly: true}).Wait()
				return innerErr
			})
		}
		return box, sErr
	}

	mbox, selectErr := selectInbox(client, rawConn)
	if selectErr != nil && authType == store.AuthTypeOAuth2 && ctx.Err() == nil && IsOutlookMailboxNotConnected(selectErr) {
		// 微软 Exchange 个人号前端负载节点偶发出现 "User is authenticated but not connected"，
		// 重建一条干净连接快速重试 1 次，排除单节点瞬时抽风。
		closeClient(client, rawConn)
		client, rawConn = nil, nil
		retryTimer := time.NewTimer(350 * time.Millisecond)
		select {
		case <-ctx.Done():
			retryTimer.Stop()
		case <-retryTimer.C:
			if c2, r2, dErr2 := dialAndAuth(oauthToken); dErr2 == nil {
				client, rawConn = c2, r2
				if mbox2, sErr2 := selectInbox(client, rawConn); sErr2 == nil {
					mbox = mbox2
					selectErr = nil
				} else {
					selectErr = sErr2
				}
			}
		}
	}
	if selectErr != nil {
		if authType == store.AuthTypeOAuth2 && isMSContext && ctx.Err() == nil &&
			(IsOAuthAudienceOrIMAPBlockedError(selectErr) || IsOutlookMailboxNotConnected(selectErr) || IsBasicAuthDisabled(selectErr)) {
			if res, ok := graphProbe(); ok {
				res.LatencyMs = time.Since(start).Milliseconds()
				return res
			}
		}
		return TestConnectionResult{
			Success:        false,
			EffectiveRoute: routeDesc,
			AuthType:       authType,
			Error:          HumanizeError(provider, host, proxyUsed, selectErr),
		}
	}

	transportUsed := "imap_tls"
	if authType == store.AuthTypeOAuth2 {
		transportUsed = "imap_oauth2"
	}
	return TestConnectionResult{
		Success:        true,
		MessageCount:   mbox.NumMessages,
		LatencyMs:      time.Since(start).Milliseconds(),
		EffectiveRoute: routeDesc,
		SupportsIdle:   client.Caps().Has(imap.CapIdle),
		AuthType:       authType,
		TransportUsed:  transportUsed,
	}
}

func isMicrosoftOfficialIMAPHost(host string) bool {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "outlook.office365.com", "imap-mail.outlook.com", "outlook.office.com", "partner.outlook.cn":
		return true
	default:
		return false
	}
}

func isLikelyOAuthIMAPRejection(err error) bool {
	if err == nil {
		return false
	}
	var imapErr *imap.Error
	if errors.As(err, &imapErr) {
		return imapErr.Type == imap.StatusResponseTypeNo || imapErr.Type == imap.StatusResponseTypeBad
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "authenticate") ||
		strings.Contains(lower, "xoauth2") ||
		strings.Contains(lower, "invalid credentials") ||
		strings.Contains(lower, "unauthorized") ||
		strings.Contains(lower, "401")
}

// resolvePathForContainment 将路径转为绝对路径并尽力解析符号链接；
// 若目标尚未创建则沿父目录向上解析存在的最近祖先，同时拒绝悬空符号链接。
func resolvePathForContainment(p string) (string, bool) {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" {
		return "", false
	}
	absPath, err := filepath.Abs(trimmed)
	if err != nil {
		return "", false
	}
	absPath = filepath.Clean(absPath)

	if resolved, err := filepath.EvalSymlinks(absPath); err == nil {
		return filepath.Clean(resolved), true
	}

	// 若目标本身是悬空符号链接，无法确认其最终落点，直接拒绝
	if fi, lErr := os.Lstat(absPath); lErr == nil && fi.Mode()&os.ModeSymlink != 0 {
		return "", false
	}

	// 目标尚未存在时，向上定位最近的已存在祖先并解析其符号链接（兼容 macOS /var -> /private/var）
	cur := absPath
	var tail []string
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			return absPath, true
		}
		tail = append([]string{filepath.Base(cur)}, tail...)
		cur = parent
		if resolvedAncestor, rErr := filepath.EvalSymlinks(cur); rErr == nil {
			parts := append([]string{resolvedAncestor}, tail...)
			return filepath.Clean(filepath.Join(parts...)), true
		}
	}
}

// isPathWithinDir 校验 targetPath 在绝对路径与符号链接解析后是否严格位于 baseDir 目录之内
func isPathWithinDir(targetPath, baseDir string) bool {
	baseResolved, ok := resolvePathForContainment(baseDir)
	if !ok {
		return false
	}
	targetResolved, ok := resolvePathForContainment(targetPath)
	if !ok {
		return false
	}
	rel, err := filepath.Rel(baseResolved, targetResolved)
	if err != nil {
		return false
	}
	if rel == "." || rel == ".." || filepath.IsAbs(rel) {
		return false
	}
	if strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return false
	}
	return true
}

// IsPathWithinDir 导出受控目录边界校验，供 HTTP 附件与 EML 读取路径复用
func IsPathWithinDir(targetPath, baseDir string) bool {
	return isPathWithinDir(targetPath, baseDir)
}

// ActivateOTPBurst 激活指定账号的 OTP 突发热窗（仅 OnlyIn 轨道生效）；账号未在线但已启用时自动拉起 Worker
func (m *Manager) ActivateOTPBurst(accountID int64, d time.Duration) bool {
	if !config.IsLite || m == nil {
		return false
	}
	m.mu.Lock()
	if m.stopped {
		m.mu.Unlock()
		return false
	}
	wk := m.workers[accountID]
	ctxReady := m.ctx != nil
	m.mu.Unlock()

	if wk == nil {
		if m.store == nil || !ctxReady {
			return false
		}
		acc, err := m.store.GetAccount(accountID)
		if err != nil || acc == nil || !acc.Enabled {
			return false
		}
		m.startWorker(accountID)
		m.mu.Lock()
		wk = m.workers[accountID]
		m.mu.Unlock()
	}
	if wk == nil {
		return false
	}
	wk.ActivateOTPBurst(d)
	return true
}

func (m *Manager) activateBurstForAllOnlineWorkers(d time.Duration) int {
	if m == nil {
		return 0
	}
	m.mu.RLock()
	workers := make([]*AccountWorker, 0, len(m.workers))
	for _, wk := range m.workers {
		if wk != nil {
			workers = append(workers, wk)
		}
	}
	m.mu.RUnlock()
	for _, wk := range workers {
		wk.ActivateOTPBurst(d)
	}
	return len(workers)
}

// ActivateOTPBurstForRecipient 根据收件人地址定位目标账号并激活 OTP 突发热窗（仅 OnlyIn 轨道生效），兼容 +tag 子地址、同域多账号与外部域名转发兜底
func (m *Manager) ActivateOTPBurstForRecipient(toEmail string, d time.Duration) int {
	if !config.IsLite || m == nil {
		return 0
	}
	if strings.TrimSpace(toEmail) == "" {
		return m.activateBurstForAllOnlineWorkers(d)
	}
	q := strings.ToLower(strings.Trim(strings.TrimSpace(toEmail), "\"'<> "))
	qDom := ""
	baseEmail := q
	if at := strings.LastIndex(q, "@"); at >= 0 {
		qDom = q[at+1:]
		local := q[:at]
		if plus := strings.Index(local, "+"); plus >= 0 {
			baseEmail = local[:plus] + q[at:]
		}
	}
	if m.store == nil {
		return 0
	}
	accounts, err := m.store.ListAccounts()
	if err != nil {
		return 0
	}
	matched := make(map[int64]struct{})
	for _, acc := range accounts {
		if !acc.Enabled {
			continue
		}
		ae := strings.ToLower(strings.TrimSpace(acc.Email))
		if ae == q || ae == baseEmail {
			matched[acc.ID] = struct{}{}
		}
	}
	if len(matched) == 0 && qDom != "" {
		for _, acc := range accounts {
			if !acc.Enabled {
				continue
			}
			ae := strings.ToLower(strings.TrimSpace(acc.Email))
			at := strings.LastIndex(ae, "@")
			if at >= 0 && ae[at+1:] == qDom {
				matched[acc.ID] = struct{}{}
			}
		}
	}
	if len(matched) == 0 {
		return m.activateBurstForAllOnlineWorkers(d)
	}
	activated := 0
	for id := range matched {
		if m.ActivateOTPBurst(id, d) {
			activated++
		}
	}
	return activated
}

func (m *Manager) acquireDialSlot(ctx context.Context, imapHost string) (func(), error) {
	if ctx == nil {
		ctx = context.Background()
	}
	m.dialMu.Lock()
	if m.dialGlobalSem == nil {
		limit := m.dialGlobalLimit
		if limit <= 0 {
			limit = maxConcurrentGlobalDials
		}
		m.dialGlobalSem = make(chan struct{}, limit)
	}
	globalSem := m.dialGlobalSem
	m.dialMu.Unlock()

	select {
	case globalSem <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}

	hostKey := strings.ToLower(strings.TrimSpace(imapHost))
	m.dialMu.Lock()
	if m.dialHostSems == nil {
		m.dialHostSems = make(map[string]chan struct{})
	}
	hostSem := m.dialHostSems[hostKey]
	if hostSem == nil {
		limit := m.dialPerHostLimit
		if limit <= 0 {
			limit = maxConcurrentPerHostDials
		}
		hostSem = make(chan struct{}, limit)
		m.dialHostSems[hostKey] = hostSem
	}
	m.dialMu.Unlock()

	select {
	case hostSem <- struct{}{}:
	case <-ctx.Done():
		<-globalSem
		return nil, ctx.Err()
	}

	var once sync.Once
	release := func() {
		once.Do(func() {
			<-hostSem
			<-globalSem
		})
	}
	return release, nil
}

func (m *Manager) acquireAttachmentFetchSlot(ctx context.Context) (func(), error) {
	if ctx == nil {
		ctx = context.Background()
	}
	m.attFetchMu.Lock()
	if m.attFetchSem == nil {
		m.attFetchSem = make(chan struct{}, maxConcurrentAttachmentFetch)
	}
	sem := m.attFetchSem
	m.attFetchMu.Unlock()

	select {
	case sem <- struct{}{}:
		var once sync.Once
		return func() {
			once.Do(func() {
				<-sem
			})
		}, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// FetchAttachmentOnDemand 按需通过只读短连接从 IMAP 下载未缓存的大附件并落盘
func (m *Manager) FetchAttachmentOnDemand(ctx context.Context, att *store.Attachment) (string, error) {
	if att == nil {
		return "", fmt.Errorf("附件参数不能为空")
	}
	isGraph := strings.EqualFold(strings.TrimSpace(att.Transport), "graph")
	hasRemoteLocator := att.PartID != "" && att.MessageUID != 0
	if isGraph {
		hasRemoteLocator = strings.TrimSpace(att.MessageRemoteID) != "" && strings.TrimSpace(att.RemoteAttID) != ""
	}
	if att.LocalPath != "" {
		if !isPathWithinDir(att.LocalPath, m.attachmentsDir) {
			// 若越界路径在磁盘上真实存在（含符号链接）或缺少远端回源定位，直接拒绝读取；
			// 仅当旧路径已不存在且具备完整远端定位信息时，视为迁移后的失效缓存重新安全拉取。
			if _, lErr := os.Lstat(att.LocalPath); lErr == nil || !hasRemoteLocator {
				return "", fmt.Errorf("%w: %s", ErrAttachmentPathOutsideDir, filepath.Base(att.LocalPath))
			}
		} else if st, err := os.Stat(att.LocalPath); err == nil && st.Mode().IsRegular() {
			return att.LocalPath, nil
		}
	}
	if !hasRemoteLocator {
		if isGraph {
			return "", fmt.Errorf("附件缺少 Graph 远端定位信息")
		}
		return "", fmt.Errorf("附件缺少远端分片定位信息")
	}
	if att.Size > maxOnDemandAttachmentBytes {
		return "", fmt.Errorf("%w（%d 字节，上限 %d MB）", ErrAttachmentTooLarge, att.Size, maxOnDemandAttachmentBytes/(1024*1024))
	}

	fetchFn := m.fetchAttachmentFromIMAP
	if isGraph {
		fetchFn = m.fetchAttachmentFromGraph
	}

	// 按 att.ID 单飞去重：视频预览时浏览器/WKWebView 会并发或连续发起多个 Range 请求，
	// 共享同一趟远端下载并原子落盘，避免重复建立连接与竞态写坏本地缓存文件。
	if att.ID > 0 {
		m.attFetchMu.Lock()
		if m.attInFlight == nil {
			m.attInFlight = make(map[int64]*attachmentFetchFlight)
		}
		if existing, ok := m.attInFlight[att.ID]; ok {
			m.attFetchMu.Unlock()
			select {
			case <-existing.done:
				return existing.path, existing.err
			case <-ctx.Done():
				return "", ctx.Err()
			}
		}
		flight := &attachmentFetchFlight{done: make(chan struct{})}
		m.attInFlight[att.ID] = flight
		m.attFetchMu.Unlock()

		// 使用独立于单个 HTTP Range 探测请求的超时上下文（仅跟随 Manager 生命周期终止），
		// 避免 WKWebView 取消首个 bytes=0-1 探测请求时连带掐断正在进行的附件拉取。
		baseCtx := m.ctx
		if baseCtx == nil {
			baseCtx = context.Background()
		}
		fetchCtx, cancel := context.WithTimeout(baseCtx, 150*time.Second)
		obs.Go(nil, "attachment_fetch", func() {
			defer cancel()
			defer func() {
				m.attFetchMu.Lock()
				delete(m.attInFlight, att.ID)
				m.attFetchMu.Unlock()
				close(flight.done)
			}()
			// 二次确认数据库是否已由刚刚完成的并发请求写入受控目录内的有效缓存路径
			if att.MessageID > 0 && m.store != nil {
				if latest, gErr := m.store.GetAttachment(att.MessageID, att.ID); gErr == nil && latest.LocalPath != "" {
					if isPathWithinDir(latest.LocalPath, m.attachmentsDir) {
						if st, sErr := os.Stat(latest.LocalPath); sErr == nil && st.Mode().IsRegular() {
							flight.path = latest.LocalPath
							return
						}
					}
				}
			}
			flight.path, flight.err = fetchFn(fetchCtx, att)
		})

		select {
		case <-flight.done:
			return flight.path, flight.err
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}

	return fetchFn(ctx, att)
}

func (m *Manager) fetchAttachmentFromIMAP(ctx context.Context, att *store.Attachment) (string, error) {
	if att == nil {
		return "", fmt.Errorf("附件参数不能为空")
	}
	if att.Size > maxOnDemandAttachmentBytes {
		return "", fmt.Errorf("%w（%d 字节，上限 %d MB）", ErrAttachmentTooLarge, att.Size, maxOnDemandAttachmentBytes/(1024*1024))
	}

	partPath, err := ParsePartPath(att.PartID)
	if err != nil {
		return "", err
	}

	releaseSlot, err := m.acquireAttachmentFetchSlot(ctx)
	if err != nil {
		return "", err
	}
	defer releaseSlot()

	acc, err := m.store.GetAccount(att.AccountID)
	if err != nil {
		return "", err
	}
	var pwd, oauthToken string
	if acc.AuthType == store.AuthTypeOAuth2 {
		oauthToken, _, err = m.GetValidOAuthAccessToken(ctx, acc, false)
		if err != nil {
			return "", err
		}
	} else {
		pwd, err = m.store.DecryptAccountPassword(acc)
		if err != nil {
			return "", err
		}
	}
	settings, _ := m.store.GetSettings()
	proxyUsed := ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy)

	dialAndLogin := func(token string) (*imapclient.Client, net.Conn, error) {
		c, raw, dErr := DialIMAPTLS(ctx, acc.IMAPHost, acc.IMAPPort, proxyUsed, nil)
		if dErr != nil {
			return nil, nil, dErr
		}
		if NeedsNeteaseID(acc.Provider, acc.IMAPHost) {
			_ = sendClientID(ctx, c, raw)
		}
		var loginErr error
		if acc.AuthType == store.AuthTypeOAuth2 {
			loginErr = authenticateIMAPWithToken(ctx, raw, c, acc.Email, token)
		} else {
			loginErr = authenticateIMAPWithPassword(ctx, raw, c, acc.Email, pwd, 15*time.Second)
		}
		if loginErr != nil {
			_ = raw.SetDeadline(time.Now().Add(2 * time.Second))
			_ = c.Close()
			return nil, nil, loginErr
		}
		return c, raw, nil
	}

	client, rawConn, err := dialAndLogin(oauthToken)
	if err != nil && acc.AuthType == store.AuthTypeOAuth2 && ctx.Err() == nil && isLikelyOAuthIMAPRejection(err) {
		if freshTok, _, fErr := m.GetValidOAuthAccessToken(ctx, acc, true); fErr == nil && freshTok != "" {
			client, rawConn, err = dialAndLogin(freshTok)
		}
	}
	if err != nil {
		return "", fmt.Errorf("连接邮件服务器下载附件失败: %s", HumanizeError(acc.Provider, acc.IMAPHost, proxyUsed, err))
	}
	defer func() {
		_ = rawConn.SetDeadline(time.Now().Add(2 * time.Second))
		_ = client.Close()
	}()
	if NeedsNeteaseID(acc.Provider, acc.IMAPHost) {
		_ = sendClientID(ctx, client, rawConn)
	}
	targetBox := strings.TrimSpace(att.Mailbox)
	if targetBox == "" {
		targetBox = "INBOX"
	}
	if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		_, sErr := client.Select(targetBox, &imap.SelectOptions{ReadOnly: true}).Wait()
		return sErr
	}); err != nil {
		if IsUnsafeLoginNeedID(err) && !isClientClosed(client) {
			_ = sendClientID(ctx, client, rawConn)
			err = runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
				_, sErr := client.Select(targetBox, &imap.SelectOptions{ReadOnly: true}).Wait()
				return sErr
			})
		}
		if err != nil {
			return "", err
		}
	}

	var uSet imap.UIDSet
	uSet.AddNum(imap.UID(att.MessageUID))
	sec := &imap.FetchItemBodySection{
		Part: partPath,
		Peek: true,
	}

	// 先通过无 literal 的标量 UID FETCH 定位最新 SeqNum，再用 SeqSet 拉取大附件分片并核对 UID，
	// 规避 Zoho / Exchange / Yahoo 等邮局将 UID 置于 BODY[part] literal 之后被 go-imap/v2 丢弃的问题
	var uidBufs []*imapclient.FetchMessageBuffer
	if uErr := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		var fErr error
		uidBufs, fErr = client.Fetch(uSet, &imap.FetchOptions{
			UID:        true,
			RFC822Size: true,
		}).Collect()
		return fErr
	}); uErr != nil {
		return "", fmt.Errorf("定位远端邮件 UID 失败: %w", uErr)
	}
	if len(uidBufs) > 0 && uidBufs[0].RFC822Size > maxOnDemandRFC822Bytes {
		return "", fmt.Errorf("%w（远端邮件体积 %d 字节，超过安全拉取上限）", ErrAttachmentTooLarge, uidBufs[0].RFC822Size)
	}

	var bufs []*imapclient.FetchMessageBuffer
	if len(uidBufs) > 0 && uidBufs[0].SeqNum > 0 {
		var sSet imap.SeqSet
		sSet.AddNum(uidBufs[0].SeqNum)
		var seqBufs []*imapclient.FetchMessageBuffer
		if fErr := runWithConnTimeout(ctx, rawConn, 120*time.Second, func() error {
			var err error
			seqBufs, err = client.Fetch(sSet, &imap.FetchOptions{
				UID:         true,
				BodySection: []*imap.FetchItemBodySection{sec},
			}).Collect()
			return err
		}); fErr != nil {
			return "", fmt.Errorf("从 IMAP 拉取附件数据失败: %w", fErr)
		}
		for _, b := range seqBufs {
			if b.UID == 0 || uint32(b.UID) == att.MessageUID {
				bufs = append(bufs, b)
				break
			}
		}
	}
	if len(bufs) == 0 {
		var fallbackBufs []*imapclient.FetchMessageBuffer
		if fErr := runWithConnTimeout(ctx, rawConn, 120*time.Second, func() error {
			var err error
			fallbackBufs, err = client.Fetch(uSet, &imap.FetchOptions{
				UID:         true,
				BodySection: []*imap.FetchItemBodySection{sec},
			}).Collect()
			return err
		}); fErr != nil {
			return "", fmt.Errorf("从 IMAP 拉取附件数据失败: %w", fErr)
		}
		bufs = fallbackBufs
	}
	if len(bufs) == 0 {
		return "", fmt.Errorf("远端未找到对应邮件或附件已被删除 (UID=%d)", att.MessageUID)
	}

	rawBytes := bufs[0].FindBodySection(sec)
	if len(rawBytes) == 0 {
		return "", fmt.Errorf("远端返回的附件内容为空")
	}
	if int64(len(rawBytes)) > maxOnDemandRFC822Bytes {
		return "", fmt.Errorf("%w（编码分片体积 %d 字节，超过安全拉取上限）", ErrAttachmentTooLarge, len(rawBytes))
	}

	decoded, err := DecodePartBytes(rawBytes, att.Encoding, "")
	if err != nil {
		return "", fmt.Errorf("解码附件内容失败: %w", err)
	}
	if int64(len(decoded)) > maxOnDemandAttachmentBytes {
		return "", fmt.Errorf("%w（解码后体积 %d 字节，上限 %d MB）", ErrAttachmentTooLarge, len(decoded), maxOnDemandAttachmentBytes/(1024*1024))
	}

	if err := os.MkdirAll(m.attachmentsDir, 0o700); err != nil {
		return "", fmt.Errorf("创建附件缓存目录失败: %w", err)
	}
	safeName := sanitizeFilename(att.Filename)
	fullPath := filepath.Join(m.attachmentsDir, fmt.Sprintf("%d_%d_part_%d_%s", acc.ID, att.MessageUID, att.ID, safeName))
	if !isPathWithinDir(fullPath, m.attachmentsDir) {
		return "", fmt.Errorf("%w: %s", ErrAttachmentPathOutsideDir, safeName)
	}
	tmpFile, err := os.CreateTemp(m.attachmentsDir, fmt.Sprintf(".att-%d-*.tmp", att.ID))
	if err != nil {
		return "", fmt.Errorf("创建附件临时缓存文件失败: %w", err)
	}
	tmpPath := tmpFile.Name()
	if _, err := tmpFile.Write(decoded); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return "", fmt.Errorf("写入附件缓存文件失败: %w", err)
	}
	if err := tmpFile.Chmod(0o600); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return "", fmt.Errorf("设置附件缓存权限失败: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", fmt.Errorf("关闭附件临时缓存文件失败: %w", err)
	}
	if err := os.Rename(tmpPath, fullPath); err != nil {
		_ = os.Remove(tmpPath)
		return "", fmt.Errorf("提交附件缓存文件失败: %w", err)
	}

	_ = m.store.UpdateAttachmentLocalPath(att.ID, fullPath, int64(len(decoded)))
	return fullPath, nil
}
