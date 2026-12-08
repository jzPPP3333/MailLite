package mail

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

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
	desktopManaged bool
	notifyFn       func(notify.DesktopNotifyPayload)
	bgWG           sync.WaitGroup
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
	}
	m.fullGate = newFullSyncGate(maxConcurrentFullSync, func(nextAccountID int64) {
		m.mu.RLock()
		wk := m.workers[nextAccountID]
		m.mu.RUnlock()
		if wk != nil {
			wk.Wakeup()
		}
	})
	return m
}

// Start 启动所有已启用邮箱账号的后台监听协程
func (m *Manager) Start() error {
	accounts, err := m.store.ListAccounts()
	if err != nil {
		return err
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
	list := make([]*AccountWorker, 0, len(m.workers))
	for _, w := range m.workers {
		list = append(list, w)
	}
	m.workers = make(map[int64]*AccountWorker)
	m.mu.Unlock()

	var wg sync.WaitGroup
	for _, w := range list {
		wg.Add(1)
		go func(wk *AccountWorker) {
			defer wg.Done()
			wk.Stop()
		}(w)
	}
	wg.Wait()
	m.bgWG.Wait()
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
		go func(w *AccountWorker) {
			defer wg.Done()
			w.SyncNow(ctx, timeout)
		}(wk)
	}
	wg.Wait()
}

// QueueFlagUpdate 将本地已读/未读、星标或删除变更异步回写至远端 IMAP 服务器
func (m *Manager) QueueFlagUpdate(targets []store.MessageFlagTarget, flag imap.Flag, add bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, t := range targets {
		if wk, ok := m.workers[t.AccountID]; ok {
			wk.EnqueueFlagOp(t.Mailbox, t.UID, flag, add)
		}
	}
}

func (m *Manager) startWorker(accountID int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.stopped || m.ctx.Err() != nil {
		return
	}
	if _, exists := m.workers[accountID]; exists {
		return
	}
	wk := newAccountWorker(accountID, m.store, m.hub, m.attachmentsDir, m.fullGate)
	wk.SetDesktopNotifier(m.desktopManaged, m.notifyFn)
	if m.paused {
		wk.Pause()
	}
	m.workers[accountID] = wk
	wk.Start(m.ctx)
}

// TestConnectionInput 保存前连接测试请求参数
type TestConnectionInput struct {
	AccountID   int64  `json:"account_id"`
	Email       string `json:"email"`
	Provider    string `json:"provider"`
	IMAPHost    string `json:"imap_host"`
	IMAPPort    int    `json:"imap_port"`
	Password    string `json:"password"`
	ProxyMode   string `json:"proxy_mode"`
	CustomProxy string `json:"custom_proxy"`
}

// TestConnectionResult 连接测试实测诊断结果
type TestConnectionResult struct {
	Success       bool   `json:"success"`
	MessageCount  uint32 `json:"message_count"`
	LatencyMs     int64  `json:"latency_ms"`
	EffectiveRoute string `json:"effective_route"`
	SupportsIdle  bool   `json:"supports_idle"`
	Error         string `json:"error,omitempty"`
}

// TestConnection 执行真实的 TLS 握手、代理验证、163 ID 声明、密码登录与收件箱打开测试
func (m *Manager) TestConnection(ctx context.Context, in TestConnectionInput) TestConnectionResult {
	email := strings.ToLower(strings.TrimSpace(in.Email))
	preset := InferPreset(email)

	provider := strings.TrimSpace(in.Provider)
	if provider == "" {
		provider = preset.Provider
	}
	host := strings.TrimSpace(in.IMAPHost)
	if host == "" {
		host = preset.IMAPHost
	}
	port := in.IMAPPort
	if port <= 0 {
		port = preset.IMAPPort
	}
	proxyMode := strings.ToLower(strings.TrimSpace(in.ProxyMode))
	if proxyMode == "" {
		proxyMode = preset.DefaultProxyMode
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

	secret := crypto.NormalizeSecret(provider, in.Password)
	if secret == "" && in.AccountID > 0 {
		if existing, err := m.store.GetAccount(in.AccountID); err == nil {
			secret, _ = m.store.DecryptAccountPassword(existing)
		}
	}
	if secret == "" {
		return TestConnectionResult{
			Success: false,
			Error:   "请填写应用专用密码或客户端授权码",
		}
	}

	settings, _ := m.store.GetSettings()
	proxyUsed := ResolveEffectiveProxy(proxyMode, customProxy, settings.GlobalProxy)
	routeDesc := "本机直连 (DIRECT)"
	if proxyUsed != "" {
		routeDesc = fmt.Sprintf("代理隧道 (%s)", RedactProxyURL(proxyUsed))
	}

	start := time.Now()
	client, rawConn, err := DialIMAPTLS(ctx, host, port, proxyUsed, nil)
	if err != nil {
		return TestConnectionResult{
			Success:       false,
			EffectiveRoute: routeDesc,
			Error:         HumanizeError(provider, host, proxyUsed, err),
		}
	}
	defer func() {
		_ = rawConn.SetDeadline(time.Now().Add(2 * time.Second))
		_ = client.Close()
	}()

	if NeedsNeteaseID(provider, host) {
		_ = sendClientID(ctx, client, rawConn)
	}

	if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		return client.Login(email, secret).Wait()
	}); err != nil {
		return TestConnectionResult{
			Success:       false,
			EffectiveRoute: routeDesc,
			Error:         HumanizeError(provider, host, proxyUsed, err),
		}
	}

	if NeedsNeteaseID(provider, host) || client.Caps().Has(imap.CapID) {
		_ = sendClientID(ctx, client, rawConn)
	}

	var mbox *imap.SelectData
	if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		var sErr error
		mbox, sErr = client.Select("INBOX", &imap.SelectOptions{ReadOnly: true}).Wait()
		return sErr
	}); err != nil {
		return TestConnectionResult{
			Success:       false,
			EffectiveRoute: routeDesc,
			Error:         HumanizeError(provider, host, proxyUsed, err),
		}
	}

	return TestConnectionResult{
		Success:       true,
		MessageCount:  mbox.NumMessages,
		LatencyMs:     time.Since(start).Milliseconds(),
		EffectiveRoute: routeDesc,
		SupportsIdle:  client.Caps().Has(imap.CapIdle),
	}
}

// FetchAttachmentOnDemand 按需通过只读短连接从 IMAP 下载未缓存的大附件并落盘
func (m *Manager) FetchAttachmentOnDemand(ctx context.Context, att *store.Attachment) (string, error) {
	if att.LocalPath != "" {
		if _, err := os.Stat(att.LocalPath); err == nil {
			return att.LocalPath, nil
		}
	}
	if att.PartID == "" || att.MessageUID == 0 {
		return "", fmt.Errorf("附件缺少远端分片定位信息")
	}

	partPath, err := ParsePartPath(att.PartID)
	if err != nil {
		return "", err
	}

	acc, err := m.store.GetAccount(att.AccountID)
	if err != nil {
		return "", err
	}
	pwd, err := m.store.DecryptAccountPassword(acc)
	if err != nil {
		return "", err
	}
	settings, _ := m.store.GetSettings()
	proxyUsed := ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy)

	client, rawConn, err := DialIMAPTLS(ctx, acc.IMAPHost, acc.IMAPPort, proxyUsed, nil)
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
	if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		return client.Login(acc.Email, pwd).Wait()
	}); err != nil {
		return "", err
	}
	if NeedsNeteaseID(acc.Provider, acc.IMAPHost) || client.Caps().Has(imap.CapID) {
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
		return "", err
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

	decoded, err := DecodePartBytes(rawBytes, att.Encoding, "")
	if err != nil {
		return "", fmt.Errorf("解码附件内容失败: %w", err)
	}

	safeName := sanitizeFilename(att.Filename)
	fullPath := filepath.Join(m.attachmentsDir, fmt.Sprintf("%d_%d_part_%d_%s", acc.ID, att.MessageUID, att.ID, safeName))
	if err := os.WriteFile(fullPath, decoded, 0o600); err != nil {
		return "", fmt.Errorf("写入附件缓存文件失败: %w", err)
	}

	_ = m.store.UpdateAttachmentLocalPath(att.ID, fullPath, int64(len(decoded)))
	return fullPath, nil
}
