package mail

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"log/slog"
	"math"
	"net"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/otp"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/translate"
)

var pretranslateSem = make(chan struct{}, 1) // 全局串行预翻译信号量，避免多账号同时收信并发冲击接口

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
		w.mu.Lock()
		w.remoteFlagSnapshot = make(map[uint32]uint8)
		w.mu.Unlock()
		if _, err := w.store.ResetAccountUIDsForValidityChange(acc.ID, mbox.UIDValidity); err != nil {
			return fmt.Errorf("重置账号 UIDValidity 游标失败: %w", err)
		}
		acc.UIDValidity = mbox.UIDValidity
		acc.LastSyncedUID = 0
		lastUID = 0
		if acc.InitialFetchLimit == store.FullSyncFetchLimit {
			acc.FullSyncDone = false
		}
	}

	// 首次接入该账号：先拉取末尾最新邮件秒级呈现（全量模式先拉最新 50 封建立实时游标，随后由 syncFullHistory 倒序回填全部历史），静默入库不弹系统通知
	if lastUID == 0 {
		if since := syncWindowSince(acc, time.Now()); !since.IsZero() {
			// 已配置 sync_days_limit：通过 UID SEARCH SINCE 仅拉取同步天数窗口内的邮件，避免陈年旧邮件入库
			windowUIDs, err := w.searchUIDsSince(ctx, client, rawConn, since)
			if err != nil {
				return fmt.Errorf("按同步天数窗口检索收件箱失败: %w", err)
			}
			if len(windowUIDs) == 0 {
				var initUID uint32
				if mbox.UIDNext > 1 {
					initUID = uint32(mbox.UIDNext - 1)
				}
				return w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, initUID)
			}
			limit := 50
			if acc.InitialFetchLimit > 0 {
				limit = acc.InitialFetchLimit
			}
			if len(windowUIDs) > limit {
				windowUIDs = windowUIDs[len(windowUIDs)-limit:]
			}
			return w.fetchAndSaveUIDs(ctx, client, rawConn, acc, mbox.UIDValidity, windowUIDs, true)
		}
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

		uids, err := fetchUIDsBySeqSet(ctx, client, rawConn, seqSet)
		if err != nil {
			return err
		}
		if len(uids) == 0 {
			return w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, 0)
		}
		return w.fetchAndSaveUIDs(ctx, client, rawConn, acc, mbox.UIDValidity, uids, true)
	}

	return w.syncIncremental(ctx, client, rawConn, acc, mbox, false)
}

func (w *AccountWorker) syncIncremental(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	mbox *imap.SelectData,
	isInitial bool,
) error {
	uidValidity := acc.UIDValidity
	if mbox != nil && mbox.UIDValidity != 0 {
		uidValidity = mbox.UIDValidity
	}

	newUIDs, err := w.fetchNewUIDsAfterWithSince(ctx, client, rawConn, acc.LastSyncedUID, mbox, syncWindowSince(acc, time.Now()))
	if err != nil {
		if errors.Is(err, errRetryWithoutBodyStructure) {
			return err
		}
		return fmt.Errorf("检索增量新邮件 UID 失败: %w", err)
	}
	if w.strictReadonlyEnabled() {
		if err := w.reconcileRemoteFlags(ctx, client, rawConn, acc.ID); err != nil {
			// Flag 对账是严格只读模式增量同步的轻量补充，单次对账失败不应丢失新邮件同步机会。
			log.Printf("[worker:%d] 远端 Flag 对账失败: %v", w.accountID, err)
		}
	}

	if len(newUIDs) == 0 {
		w.recordVerifiedEmptyPoll(mbox)
		_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
		return nil
	}
	w.resetVerifiedEmptyPoll()

	_ = w.store.UpdateAccountStatus(acc.ID, "syncing", "", false)
	w.broadcastAccountUpdate()

	return w.fetchAndSaveUIDs(ctx, client, rawConn, acc, uidValidity, newUIDs, isInitial)
}

// syncWindowSince 根据账号 sync_days_limit 计算 IMAP SINCE 同步窗口下界；未配置时返回零值表示不限制
func syncWindowSince(acc *store.Account, now time.Time) time.Time {
	if acc == nil || acc.SyncDaysLimit <= 0 {
		return time.Time{}
	}
	return now.AddDate(0, 0, -acc.SyncDaysLimit)
}

// buildUIDSearchCriteria 构造带 UIDSet 与可选 SINCE 同步天数窗口的 UID SEARCH 条件
func buildUIDSearchCriteria(uidSet imap.UIDSet, since time.Time) *imap.SearchCriteria {
	crit := &imap.SearchCriteria{}
	if len(uidSet) > 0 {
		crit.UID = []imap.UIDSet{uidSet}
	}
	if !since.IsZero() {
		crit.Since = since
	}
	return crit
}

func (w *AccountWorker) searchUIDsSince(ctx context.Context, client *imapclient.Client, rawConn net.Conn, since time.Time) ([]imap.UID, error) {
	var searchData *imap.SearchData
	searchErr := runWithConnTimeout(ctx, rawConn, 20*time.Second, func() error {
		var e error
		searchData, e = client.UIDSearch(buildUIDSearchCriteria(nil, since), nil).Wait()
		return e
	})
	if searchErr != nil {
		return nil, searchErr
	}
	return dedupeAndSortUIDsAsc(searchData.AllUIDs()), nil
}

const (
	flagReconcileInterval = 30 * time.Second
	flagReconcileLimit    = 200
	remoteSeenBit         = uint8(1 << iota)
	remoteFlaggedBit
)

func (w *AccountWorker) shouldReconcileFlags(now time.Time) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.lastFlagReconcile.IsZero() && now.Sub(w.lastFlagReconcile) < flagReconcileInterval {
		return false
	}
	w.lastFlagReconcile = now
	return true
}

// reconcileRemoteFlags fetches only FLAGS for already persisted INBOX UIDs and
// merges remote Seen/Flagged state into SQLite through the existing local update
// paths. Those paths update only the boolean columns and never enqueue IMAP STORE.
func (w *AccountWorker) reconcileRemoteFlags(ctx context.Context, client *imapclient.Client, rawConn net.Conn, accountID int64) error {
	if w == nil || client == nil || rawConn == nil || accountID <= 0 || !w.shouldReconcileFlags(time.Now()) {
		return nil
	}
	items, _, err := w.store.ListMessages(store.MessageQuery{AccountID: accountID, Limit: flagReconcileLimit})
	if err != nil {
		return err
	}
	localByUID := make(map[uint32]store.MessageSummary, len(items))
	for _, item := range items {
		if item.UID == 0 || !strings.EqualFold(strings.TrimSpace(item.Mailbox), "INBOX") {
			continue
		}
		localByUID[item.UID] = item
	}
	if len(localByUID) == 0 {
		w.pruneRemoteFlagSnapshot(localByUID)
		return nil
	}

	var uidSet imap.UIDSet
	uids := make([]uint32, 0, len(localByUID))
	for uid := range localByUID {
		uids = append(uids, uid)
	}
	sort.Slice(uids, func(i, j int) bool { return uids[i] < uids[j] })
	rangeStart, rangeEnd := uids[0], uids[0]
	for _, uid := range uids[1:] {
		if uid == rangeEnd+1 {
			rangeEnd = uid
			continue
		}
		uidSet.AddRange(imap.UID(rangeStart), imap.UID(rangeEnd))
		rangeStart, rangeEnd = uid, uid
	}
	uidSet.AddRange(imap.UID(rangeStart), imap.UID(rangeEnd))
	var fetched []*imapclient.FetchMessageBuffer
	err = runWithConnTimeout(ctx, rawConn, 20*time.Second, func() error {
		var fetchErr error
		fetched, fetchErr = client.Fetch(uidSet, &imap.FetchOptions{UID: true, Flags: true}).Collect()
		return fetchErr
	})
	if err != nil {
		return err
	}
	w.pruneRemoteFlagSnapshot(localByUID)
	var readIDs, starredIDs []int64
	for _, item := range fetched {
		local, ok := localByUID[uint32(item.UID)]
		if !ok {
			continue
		}
		remoteRead := hasFlag(item.Flags, imap.FlagSeen)
		remoteStarred := hasFlag(item.Flags, imap.FlagFlagged)
		var remoteMask uint8
		if remoteRead {
			remoteMask |= remoteSeenBit
		}
		if remoteStarred {
			remoteMask |= remoteFlaggedBit
		}
		w.mu.Lock()
		previousMask, hadPrevious := w.remoteFlagSnapshot[uint32(item.UID)]
		if w.remoteFlagSnapshot == nil {
			w.remoteFlagSnapshot = make(map[uint32]uint8)
		}
		w.remoteFlagSnapshot[uint32(item.UID)] = remoteMask
		w.mu.Unlock()
		// Strict readonly reconciliation is intentionally one-way. On the first
		// observation, remote positive flags seed the local mirror. Later passes
		// merge only genuine remote additions, preserving local explicit changes
		// while the remote state remains unchanged.
		seenAdded := remoteRead && (!hadPrevious || previousMask&remoteSeenBit == 0)
		flaggedAdded := remoteStarred && (!hadPrevious || previousMask&remoteFlaggedBit == 0)
		if seenAdded && !local.IsRead {
			readIDs = append(readIDs, local.ID)
		}
		if flaggedAdded && !local.IsStarred {
			starredIDs = append(starredIDs, local.ID)
		}
	}
	if len(readIDs) > 0 {
		if _, err := w.store.SetMessagesRead(readIDs, true); err != nil {
			return err
		}
	}
	if len(starredIDs) > 0 {
		if _, err := w.store.SetMessagesStarred(starredIDs, true); err != nil {
			return err
		}
	}
	return nil
}

func (w *AccountWorker) pruneRemoteFlagSnapshot(visible map[uint32]store.MessageSummary) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.remoteFlagSnapshot == nil {
		return
	}
	for uid := range w.remoteFlagSnapshot {
		if _, ok := visible[uid]; !ok {
			delete(w.remoteFlagSnapshot, uid)
		}
	}
}

// fetchNewUIDsAfter 使用轻量无 literal 的 UID FETCH <last+1>:* (UID RFC822.SIZE) 扫描增量邮件（避免大收件箱 UID SEARCH 超时或报 LIMIT，
// 同时携带 RFC822.SIZE 规避腾讯 XMIMAP4Server 单属性 UID FETCH (UID) 尾随空格拼接缺陷），在特殊非标服务端上自动记忆并回退 UID SEARCH
func (w *AccountWorker) fetchNewUIDsAfter(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	lastUID uint32,
	mbox *imap.SelectData,
) ([]imap.UID, error) {
	return w.fetchNewUIDsAfterWithSince(ctx, client, rawConn, lastUID, mbox, time.Time{})
}

func (w *AccountWorker) fetchNewUIDsAfterWithSince(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	lastUID uint32,
	mbox *imap.SelectData,
	since time.Time,
) ([]imap.UID, error) {
	if lastUID == math.MaxUint32 {
		return nil, nil
	}
	if mbox != nil && mbox.NumMessages == 0 {
		return nil, nil
	}

	var uidSet imap.UIDSet
	uidSet.AddRange(imap.UID(lastUID+1), 0)

	if since.IsZero() && !w.shouldPreferUIDSearch() {
		var fetchList []*imapclient.FetchMessageBuffer
		fetchErr := runWithConnTimeout(ctx, rawConn, 20*time.Second, func() error {
			var e error
			fetchList, e = client.Fetch(uidSet, &imap.FetchOptions{
				UID:        true,
				RFC822Size: true,
			}).Collect()
			return e
		})
		if fetchErr == nil {
			seen := make(map[uint32]struct{}, len(fetchList))
			out := make([]imap.UID, 0, len(fetchList))
			for _, item := range fetchList {
				u32 := uint32(item.UID)
				if u32 > lastUID {
					if _, dup := seen[u32]; !dup {
						seen[u32] = struct{}{}
						out = append(out, item.UID)
					}
				}
			}
			sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
			return out, nil
		}

		if isIMAPWireError(fetchErr) {
			// imapwire 协议流一旦失步，go-imap 读协程将异步关闭当前连接，直接标记偏好并交由上层重连后走 UID SEARCH
			w.markPreferUIDSearch()
			return nil, errRetryWithoutBodyStructure
		} else {
			var imapErr *imap.Error
			if !errors.As(fetchErr, &imapErr) || isClientClosed(client) {
				return nil, fetchErr
			}
			w.markPreferUIDSearch()
		}
	}

	var searchData *imap.SearchData
	searchErr := runWithConnTimeout(ctx, rawConn, 20*time.Second, func() error {
		var e error
		searchData, e = client.UIDSearch(buildUIDSearchCriteria(uidSet, since), nil).Wait()
		return e
	})
	if searchErr != nil {
		return nil, searchErr
	}
	var out []imap.UID
	seen := make(map[uint32]struct{})
	for _, u := range searchData.AllUIDs() {
		u32 := uint32(u)
		if u32 > lastUID {
			if _, dup := seen[u32]; !dup {
				seen[u32] = struct{}{}
				out = append(out, u)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out, nil
}

func dedupeAndSortUIDsAsc(uids []imap.UID) []imap.UID {
	if len(uids) == 0 {
		return nil
	}
	seen := make(map[uint32]struct{}, len(uids))
	out := make([]imap.UID, 0, len(uids))
	for _, u := range uids {
		u32 := uint32(u)
		if u32 == 0 {
			continue
		}
		if _, dup := seen[u32]; !dup {
			seen[u32] = struct{}{}
			out = append(out, u)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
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
	if isLiteralAllMailFolder(mailbox) {
		// \All 聚合视图（如 [Gmail]/All Mail）仅作无 Special-Use 扩展邮局的兜底跳过，避免与 INBOX 双倍重复入库
		return nil
	}
	sortedUIDs := dedupeAndSortUIDsAsc(uids)
	isInbox := strings.EqualFold(mailbox, "INBOX")
	maxUID := baseLastUID
	var newlyArrived []store.MessageSummary
	var globalMinFailed uint32

	advanceSafeCursor := func(resolved []uint32, minFailed uint32) {
		if minFailed > 0 && (globalMinFailed == 0 || minFailed < globalMinFailed) {
			globalMinFailed = minFailed
		}
		for _, u := range resolved {
			if globalMinFailed > 0 && u >= globalMinFailed {
				continue
			}
			if u > maxUID {
				maxUID = u
			}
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

	for start := 0; start < len(sortedUIDs); start += fetchBatchSize {
		if ctx.Err() != nil {
			w.dispatchNewlyArrived(ctx, newlyArrived, isInitial)
			return ctx.Err()
		}
		end := start + fetchBatchSize
		if end > len(sortedUIDs) {
			end = len(sortedUIDs)
		}
		batch := sortedUIDs[start:end]

		insertedBatch, resolvedUIDs, _, minFailedUID, err := w.fetchAndPersistBatch(ctx, client, rawConn, acc, mailbox, batch, false)
		if len(insertedBatch) > 0 {
			newlyArrived = append(newlyArrived, insertedBatch...)
		}
		advanceSafeCursor(resolvedUIDs, minFailedUID)
		if err != nil {
			// 若前序批次或前序子批已有新邮件成功落库，断线返回前先广播并推送，避免重连幂等查重后漏推
			w.dispatchNewlyArrived(ctx, newlyArrived, isInitial)
			return err
		}
		if globalMinFailed > 0 {
			// 存在未收敛邮件时停止继续向更高 UID 推进游标，留待下一轮重试补拉
			break
		}
	}

	if maxUID > baseLastUID {
		if isInbox {
			_ = w.store.UpdateAccountCursor(acc.ID, uidValidity, maxUID)
		} else {
			_ = w.store.UpdateFolderCursor(acc.ID, mailbox, uidValidity, maxUID)
		}
	}
	_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
	w.broadcastAccountUpdate()

	w.dispatchNewlyArrived(ctx, newlyArrived, isInitial)
	return nil
}

func (w *AccountWorker) dispatchNewlyArrived(ctx context.Context, newlyArrived []store.MessageSummary, isInitial bool) {
	if len(newlyArrived) == 0 {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	w.markHotActivity()
	for _, item := range newlyArrived {
		w.hub.Broadcast("new_message", item)
	}
	if !isInitial && ctx.Err() == nil {
		// 仅对真正的入站新收件触发系统桌面/手机推送与自动预翻译（跨端同步回来的已发送邮件仅推 SSE 刷新气泡，绝不误弹通知）
		var inboundArrived []store.MessageSummary
		var unmuted []store.MessageSummary
		for _, m := range newlyArrived {
			if strings.EqualFold(m.Direction, "outbound") {
				continue
			}
			inboundArrived = append(inboundArrived, m)
			sKey := store.ComputeSenderKey(m.FromAddress, m.FromName)
			if !w.store.IsSenderMuted(sKey) && !w.store.IsSenderBlocked(sKey) {
				unmuted = append(unmuted, m)
			}
		}

		settings, _ := w.store.GetSettings()
		proxyForPush := ResolveEffectiveProxy("auto_proxy", "", settings.GlobalProxy)

		quietNow := notify.IsInQuietHours(time.Now(), settings.DNDEnabled, settings.DNDStart, settings.DNDEnd)
		if len(unmuted) > 0 && !quietNow {
			if settings.DesktopNotify {
				w.mu.Lock()
				desktopManaged := w.desktopManaged
				notifyFn := w.notifyFn
				w.mu.Unlock()

				payloads := notify.BuildDesktopNotifyPayloads(unmuted, settings.NotifySound, settings.AutoCopyOTP)
				for _, p := range payloads {
					if w.hub != nil {
						w.hub.Broadcast("desktop_notify", p)
					}
					if notifyFn != nil {
						notifyFn(p)
					}
				}
				if !desktopManaged && (w.hub == nil || !w.hub.HasDesktopClient()) {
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
				w.bgWG.Add(1)
				obs.Go(nil, "push_bark_notifications", func() {
					defer w.bgWG.Done()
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
				w.bgWG.Add(1)
				obs.Go(nil, "push_tgbot_notifications", func() {
					defer w.bgWG.Done()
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
				w.bgWG.Add(1)
				obs.Go(nil, "push_ntfy_notifications", func() {
					defer w.bgWG.Done()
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
				w.bgWG.Add(1)
				obs.Go(nil, "push_webhook_notifications", func() {
					defer w.bgWG.Done()
					pushCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
					defer cancel()
					if hErr := notify.SendWebhookNotifications(pushCtx, hookMsgs, hookCfg); hErr != nil && ctx.Err() == nil {
						log.Printf("[webhook] 推送失败: %v", hErr)
					}
				})
			}
		}
		if len(inboundArrived) > 0 && settings.AutoPretranslate && !settings.DisableOnlineTranslate {
			limit := len(inboundArrived)
			if limit > 3 {
				limit = 3
			}
			targets := append([]store.MessageSummary(nil), inboundArrived[:limit]...)
			w.bgWG.Add(1)
			obs.Go(nil, "pretranslate_new_messages", func() {
				defer w.bgWG.Done()
				w.pretranslateNewMessages(ctx, targets, proxyForPush)
			})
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
) ([]store.MessageSummary, []uint32, uint32, uint32, error) {
	if len(batch) == 0 {
		return nil, nil, 0, 0, nil
	}

	var insertedList []store.MessageSummary
	resolvedSet := make(map[uint32]struct{}, len(batch))
	resolvedUIDs := make([]uint32, 0, len(batch))
	var batchMaxUID uint32
	var minFailedUID uint32

	markResolved := func(u32 uint32, updateMax bool) {
		if u32 == 0 {
			return
		}
		if _, exists := resolvedSet[u32]; !exists {
			resolvedSet[u32] = struct{}{}
			resolvedUIDs = append(resolvedUIDs, u32)
		}
		if updateMax && u32 > batchMaxUID {
			batchMaxUID = u32
		}
	}
	markFailed := func(u32 uint32) {
		if u32 == 0 {
			return
		}
		if minFailedUID == 0 || u32 < minFailedUID {
			minFailedUID = u32
		}
	}

	activeBatch := make([]imap.UID, 0, len(batch))
	for _, u := range batch {
		if u == 0 {
			continue
		}
		if w.isPoisonSkipUID(mailbox, u) {
			markResolved(uint32(u), false)
			continue
		}
		activeBatch = append(activeBatch, u)
	}
	if len(activeBatch) == 0 {
		return nil, resolvedUIDs, batchMaxUID, 0, nil
	}

	var batchSet imap.UIDSet
	batchSet.AddNum(activeBatch...)

	// 第一阶段：仅请求纯数值属性（UID + RFC822Size），完全不携带 Flags / InternalDate / Envelope / BodyStructure / Literal，
	// 100% 规避各类邮局非标时间、非标中文 Flag、畸形结构及 literal-before-UID 顺序陷阱，同时拿到当前快照的 SeqNum 映射
	var metaList []*imapclient.FetchMessageBuffer
	err := runWithConnTimeout(ctx, rawConn, 30*time.Second, func() error {
		var e error
		metaList, e = client.Fetch(batchSet, &imap.FetchOptions{
			UID:        true,
			RFC822Size: true,
		}).Collect()
		return e
	})
	if err != nil {
		var imapErr *imap.Error
		if isIMAPWireError(err) {
			w.markMinimalFetchUIDs(mailbox, activeBatch...)
			return nil, resolvedUIDs, batchMaxUID, 0, errRetryWithoutBodyStructure
		}
		if errors.As(err, &imapErr) && !isClientClosed(client) {
			w.markMinimalFetchUIDs(mailbox, activeBatch...)
			for _, u := range activeBatch {
				summary, inserted, expunged, sErr := w.fetchSingleMinimalMessage(ctx, client, rawConn, acc, mailbox, u, 0, silentHistory)
				if sErr != nil {
					if errors.Is(sErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
						return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, sErr
					}
					markFailed(uint32(u))
					continue
				}
				markResolved(uint32(u), !expunged)
				if inserted && summary != nil {
					insertedList = append(insertedList, *summary)
				}
			}
			return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, nil
		}
		return nil, resolvedUIDs, batchMaxUID, 0, fmt.Errorf("拉取邮件元数据失败: %w", err)
	}

	var normalMetas []*imapclient.FetchMessageBuffer
	var minimalMetas []*imapclient.FetchMessageBuffer
	var largeMetas []*imapclient.FetchMessageBuffer
	seqByUID := make(map[uint32]uint32, len(metaList))
	seenMetaUIDs := make(map[uint32]struct{}, len(metaList))

	for _, m := range metaList {
		if m.UID == 0 {
			continue
		}
		u32 := uint32(m.UID)
		seenMetaUIDs[u32] = struct{}{}
		if m.SeqNum > 0 {
			seqByUID[u32] = m.SeqNum
		}
		if m.RFC822Size > largeMessageThreshold {
			largeMetas = append(largeMetas, m)
		} else if w.hasMinimalFetchUID(mailbox, m.UID) {
			minimalMetas = append(minimalMetas, m)
		} else {
			normalMetas = append(normalMetas, m)
		}
	}

	// 纯标量无 literal 的 UID FETCH 正常 OK 返回但未出现的 UID，确认已被远端 EXPUNGE 删除
	for _, reqUID := range activeBatch {
		u32 := uint32(reqUID)
		if _, ok := seenMetaUIDs[u32]; !ok {
			markResolved(u32, false)
		}
	}

	// 第二阶段 A1：按 <= 8MB 字节预算拆分子批拉取常规邮件正文；
	// 优先基于阶段 1 新鲜 SeqNum 使用 imap.SeqSet 并发起 UID 归属校验，根治 Zoho/Exchange/Yahoo 将 UID 置于 BODY[] 之后被 go-imap/v2 丢弃的缺陷
	for _, subUIDs := range chunkNormalUIDsByBytes(normalMetas, maxBatchFetchBytes) {
		if ctx.Err() != nil {
			return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, ctx.Err()
		}

		targetSet := make(map[uint32]struct{}, len(subUIDs))
		var seqSet imap.SeqSet
		var uidSet imap.UIDSet
		useSeqSet := true
		for _, u := range subUIDs {
			u32 := uint32(u)
			targetSet[u32] = struct{}{}
			uidSet.AddNum(u)
			if seq := seqByUID[u32]; seq > 0 {
				seqSet.AddNum(seq)
			} else {
				useSeqSet = false
			}
		}

		wholeBodySec := &imap.FetchItemBodySection{Peek: true}
		fetchOpts := &imap.FetchOptions{
			UID:          true,
			Flags:        true,
			RFC822Size:   true,
			InternalDate: true,
			BodySection:  []*imap.FetchItemBodySection{wholeBodySec},
		}

		var fullList []*imapclient.FetchMessageBuffer
		subErr := runWithConnTimeout(ctx, rawConn, 75*time.Second, func() error {
			var e error
			if useSeqSet {
				fullList, e = client.Fetch(seqSet, fetchOpts).Collect()
			} else {
				fullList, e = client.Fetch(uidSet, fetchOpts).Collect()
			}
			return e
		})

		// 即使半批中断返回错误，也优先把已完整接收到的邮件落库推进断点，杜绝重复重拉消耗带宽配额
		handledSub := make(map[uint32]struct{}, len(fullList))
		subParsedEntries := make([]parsedPersistEntry, 0, len(fullList))
		for _, msgBuf := range fullList {
			if msgBuf.UID == 0 {
				continue
			}
			u32 := uint32(msgBuf.UID)
			if _, wanted := targetSet[u32]; !wanted {
				continue
			}

			rawBytes := msgBuf.FindBodySection(wholeBodySec)
			if len(rawBytes) == 0 {
				if subErr != nil {
					// 半途断流或协议解码报错时 defer handleMsg() 吐出的半截残缺帧（尚未读到 BODY[]），留入 remainingSub 走降级重拉
					continue
				}
				handledSub[u32] = struct{}{}
				markResolved(u32, true)
				continue
			}
			if isLiteralAllMailFolder(mailbox) {
				// 兜底拦截字面量 [Gmail]/All Mail 等聚合视图，避免与 INBOX 重复入库
				handledSub[u32] = struct{}{}
				markResolved(u32, true)
				continue
			}
			handledSub[u32] = struct{}{}
			parsed, pErr := ParseRawMessage(rawBytes, w.attachmentsDir, acc.ID, u32, msgBuf.InternalDate, accountRecipientHints(acc)...)
			if pErr != nil {
				slog.Warn("worker_parse_message_failed", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "uid", msgBuf.UID, "err", pErr)
				markResolved(u32, true)
				continue
			}
			subParsedEntries = append(subParsedEntries, parsedPersistEntry{
				uid:     msgBuf.UID,
				flags:   msgBuf.Flags,
				rawSize: msgBuf.RFC822Size,
				parsed:  parsed,
			})
		}
		if len(subParsedEntries) > 0 {
			batchSummaries, failedUIDs := w.persistParsedBatch(acc, mailbox, subParsedEntries, silentHistory)
			for _, entry := range subParsedEntries {
				u32 := uint32(entry.uid)
				if failedUIDs[u32] {
					slog.Warn("worker_batch_persist_message_failed", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "uid", entry.uid)
					markFailed(u32)
					continue
				}
				markResolved(u32, true)
			}
			insertedList = append(insertedList, batchSummaries...)
		}

		var remainingSub []imap.UID
		for _, u := range subUIDs {
			u32 := uint32(u)
			if _, done := handledSub[u32]; !done {
				remainingSub = append(remainingSub, u)
			}
		}

		if subErr != nil {
			var imapErr *imap.Error
			if isIMAPWireError(subErr) {
				w.markMinimalFetchUIDs(mailbox, remainingSub...)
				return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, errRetryWithoutBodyStructure
			}
			if errors.As(subErr, &imapErr) && !isClientClosed(client) {
				w.markMinimalFetchUIDs(mailbox, remainingSub...)
				for _, u := range remainingSub {
					minimalMetas = append(minimalMetas, &imapclient.FetchMessageBuffer{UID: u, SeqNum: seqByUID[uint32(u)]})
				}
				continue
			}
			return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, fmt.Errorf("拉取邮件正文失败: %w", subErr)
		}

		// 若子批无报错但仍有未命中 UID（如并发 EXPUNGE 导致序号偏移或刚被删除），经纯标量查询二次核实并按需单封补拉
		for _, u := range remainingSub {
			summary, inserted, expunged, sErr := w.fetchSingleMinimalMessage(ctx, client, rawConn, acc, mailbox, u, 0, silentHistory)
			if sErr != nil {
				if errors.Is(sErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
					return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, sErr
				}
				markFailed(uint32(u))
				continue
			}
			markResolved(uint32(u), !expunged)
			if inserted && summary != nil {
				insertedList = append(insertedList, *summary)
			}
		}
	}

	// 第二阶段 A2：曾触发协议畸形的常规邮件逐封最小化隔离拉取（仅请求 UID + BODY.PEEK[]，不携带易畸形的 Flags / InternalDate）
	for _, mm := range minimalMetas {
		if mm.UID == 0 {
			continue
		}
		if ctx.Err() != nil {
			return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, ctx.Err()
		}
		summary, inserted, expunged, sErr := w.fetchSingleMinimalMessage(ctx, client, rawConn, acc, mailbox, mm.UID, mm.SeqNum, silentHistory)
		if sErr != nil {
			if errors.Is(sErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
				return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, sErr
			}
			markFailed(uint32(mm.UID))
			continue
		}
		markResolved(uint32(mm.UID), !expunged)
		if inserted && summary != nil {
			insertedList = append(insertedList, *summary)
		}
	}

	// 第二阶段 B：超大邮件优先按需探测结构只拉取文本分片；若远端 BODYSTRUCTURE 非标损坏则自动降级原始流/前缀拉取
	for _, lm := range largeMetas {
		if lm.UID == 0 {
			continue
		}
		if ctx.Err() != nil {
			return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, ctx.Err()
		}
		summary, inserted, expunged, lErr := w.fetchAndSaveLargeMessage(ctx, client, rawConn, acc, mailbox, lm, silentHistory)
		if lErr != nil {
			if errors.Is(lErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
				return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, lErr
			}
			slog.Warn("worker_fetch_large_message_failed", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "uid", lm.UID, "err", lErr)
			markFailed(uint32(lm.UID))
			continue
		}
		markResolved(uint32(lm.UID), !expunged)
		if inserted && summary != nil {
			insertedList = append(insertedList, *summary)
		}
	}

	return insertedList, resolvedUIDs, batchMaxUID, minFailedUID, nil
}

// fetchSingleByUIDSafe 安全拉取单封含 literal 的邮件数据（通过 SeqSet + UID 核对规避 go-imap/v2 在 UID 位于 literal 之后时的丢弃问题）
func fetchSingleByUIDSafe(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	uid imap.UID,
	seqHint uint32,
	opts *imap.FetchOptions,
	timeout time.Duration,
) (*imapclient.FetchMessageBuffer, bool, error) {
	resolveSeq := func() (uint32, bool, error) {
		var uSet imap.UIDSet
		uSet.AddNum(uid)
		var list []*imapclient.FetchMessageBuffer
		err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
			var e error
			list, e = client.Fetch(uSet, &imap.FetchOptions{
				UID:        true,
				RFC822Size: true,
			}).Collect()
			return e
		})
		if err != nil {
			return 0, false, err
		}
		for _, item := range list {
			if item.UID == uid && item.SeqNum > 0 {
				return item.SeqNum, false, nil
			}
		}
		return 0, true, nil
	}

	seq := seqHint
	if seq == 0 {
		var expunged bool
		var err error
		seq, expunged, err = resolveSeq()
		if err != nil || expunged {
			return nil, expunged, err
		}
	}

	fetchOpts := *opts
	fetchOpts.UID = true

	for attempt := 0; attempt < 2; attempt++ {
		var sSet imap.SeqSet
		sSet.AddNum(seq)
		var list []*imapclient.FetchMessageBuffer
		err := runWithConnTimeout(ctx, rawConn, timeout, func() error {
			var e error
			list, e = client.Fetch(sSet, &fetchOpts).Collect()
			return e
		})
		if err != nil {
			return nil, false, err
		}
		for _, item := range list {
			if item.UID == uid || item.UID == 0 {
				item.UID = uid
				return item, false, nil
			}
		}
		// 若并发 EXPUNGE 导致序号漂移拉到了邻近邮件，重新解析最新 SeqNum 再试一次
		var expunged bool
		seq, expunged, err = resolveSeq()
		if err != nil || expunged {
			return nil, expunged, err
		}
	}
	return nil, true, nil
}

func (w *AccountWorker) fetchSingleMinimalMessage(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	mailbox string,
	uid imap.UID,
	seqHint uint32,
	silentHistory bool,
) (*store.MessageSummary, bool, bool, error) {
	if w.isPoisonSkipUID(mailbox, uid) {
		return nil, false, true, nil
	}
	wholeSec := &imap.FetchItemBodySection{Peek: true}
	buf, expunged, err := fetchSingleByUIDSafe(ctx, client, rawConn, uid, seqHint, &imap.FetchOptions{
		BodySection: []*imap.FetchItemBodySection{wholeSec},
	}, 60*time.Second)
	if err != nil {
		tries := w.incMinimalFetchTry(mailbox, uid)
		var imapErr *imap.Error
		if errors.As(err, &imapErr) {
			slog.Warn("worker_poison_message_skipped", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "uid", uid, "err", err)
			w.markPoisonSkipUID(mailbox, uid)
			return nil, false, true, nil
		}
		if isIMAPWireError(err) {
			if tries >= 2 {
				slog.Warn("worker_imap_syntax_poison_skipped", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "uid", uid, "err", err)
				w.markPoisonSkipUID(mailbox, uid)
			}
			return nil, false, false, errRetryWithoutBodyStructure
		}
		return nil, false, false, err
	}
	if expunged || buf == nil {
		return nil, false, true, nil
	}
	rawBytes := buf.FindBodySection(wholeSec)
	if len(rawBytes) == 0 {
		return nil, false, false, nil
	}
	parsed, pErr := ParseRawMessage(rawBytes, w.attachmentsDir, acc.ID, uint32(uid), time.Time{}, accountRecipientHints(acc)...)
	if pErr != nil {
		slog.Warn("worker_minimal_parse_failed", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "uid", uid, "err", pErr)
		return nil, false, false, nil
	}
	summary, inserted, dbErr := w.persistParsedMessage(acc, mailbox, uid, nil, int64(len(rawBytes)), parsed, silentHistory)
	if dbErr != nil {
		return nil, false, false, dbErr
	}
	return summary, inserted, false, nil
}

func (w *AccountWorker) fetchAndSaveLargeMessage(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	mailbox string,
	meta *imapclient.FetchMessageBuffer,
	silentHistory bool,
) (*store.MessageSummary, bool, bool, error) {
	if w.hasBrokenBodyStructure(mailbox, meta.UID) {
		return w.fetchAndSaveLargeMessageFallback(ctx, client, rawConn, acc, mailbox, meta, nil, silentHistory)
	}

	tries := w.incBodyStructureTry(mailbox, meta.UID)
	headerSec := &imap.FetchItemBodySection{
		Specifier: imap.PartSpecifierHeader,
		Peek:      true,
	}
	sb, expunged, err := fetchSingleByUIDSafe(ctx, client, rawConn, meta.UID, meta.SeqNum, &imap.FetchOptions{
		Flags:         true,
		InternalDate:  true,
		BodyStructure: &imap.FetchItemBodyStructure{Extended: true},
		BodySection:   []*imap.FetchItemBodySection{headerSec},
	}, 35*time.Second)
	if err != nil {
		var imapErr *imap.Error
		if isIMAPWireError(err) {
			w.markBrokenBodyStructure(mailbox, meta.UID)
			return nil, false, false, errRetryWithoutBodyStructure
		}
		if errors.As(err, &imapErr) && !isClientClosed(client) {
			w.markBrokenBodyStructure(mailbox, meta.UID)
			return w.fetchAndSaveLargeMessageFallback(ctx, client, rawConn, acc, mailbox, meta, nil, silentHistory)
		}
		if tries >= 2 {
			w.markBrokenBodyStructure(mailbox, meta.UID)
		}
		return nil, false, false, fmt.Errorf("拉取大邮件结构元数据失败: %w", err)
	}
	if expunged || sb == nil {
		return nil, false, true, nil
	}

	flags := sb.Flags
	internalDate := sb.InternalDate
	if internalDate.IsZero() {
		internalDate = meta.InternalDate
	}
	headerBytes := sb.FindBodySection(headerSec)
	if sb.BodyStructure == nil {
		w.markBrokenBodyStructure(mailbox, meta.UID)
		return w.fetchAndSaveLargeMessageFallback(ctx, client, rawConn, acc, mailbox, meta, headerBytes, silentHistory)
	}

	textSpecs, atts := InspectBodyStructure(sb.BodyStructure)

	var sections []*imap.FetchItemBodySection
	specBySec := make(map[*imap.FetchItemBodySection]TextPartSpec)
	for _, sp := range textSpecs {
		sec := &imap.FetchItemBodySection{
			Part: sp.Path,
			Peek: true,
			Partial: &imap.SectionPartial{
				Offset: 0,
				Size:   maxLargeTextPartBytes,
			},
		}
		sections = append(sections, sec)
		specBySec[sec] = sp
	}

	var plainParts, htmlParts []string
	if len(sections) > 0 {
		pb, partExpunged, pErr := fetchSingleByUIDSafe(ctx, client, rawConn, meta.UID, sb.SeqNum, &imap.FetchOptions{
			BodySection: sections,
		}, 60*time.Second)
		if pErr != nil {
			var imapErr *imap.Error
			if isIMAPWireError(pErr) {
				w.markBrokenBodyStructure(mailbox, meta.UID)
				return nil, false, false, errRetryWithoutBodyStructure
			}
			if errors.As(pErr, &imapErr) && !isClientClosed(client) {
				w.markBrokenBodyStructure(mailbox, meta.UID)
				return w.fetchAndSaveLargeMessageFallback(ctx, client, rawConn, acc, mailbox, meta, headerBytes, silentHistory)
			}
			return nil, false, false, fmt.Errorf("拉取大邮件正文分片失败: %w", pErr)
		}
		if partExpunged || pb == nil {
			return nil, false, true, nil
		}
		for _, sec := range sections {
			rawPart := findMatchingPartSection(pb, sec)
			if len(rawPart) == 0 {
				continue
			}
			sp := specBySec[sec]
			decoded, decErr := DecodePartBytes(rawPart, sp.Encoding, sp.Charset)
			if decErr != nil {
				continue
			}
			if sp.Media == "text/plain" {
				plainParts = append(plainParts, decodeBytesWithCharsetHint(decoded, sp.Charset))
			} else if sp.Media == "text/html" {
				htmlParts = append(htmlParts, decodeBytesWithCharsetHint(decoded, sp.Charset))
			}
		}
	}

	parsed := ParseMessageHeader(headerBytes, internalDate, accountRecipientHints(acc)...)
	parsed.Attachments = atts
	parsed.TextBody = joinTrimmed(plainParts, "\n\n")
	parsed.HTMLBody = joinTrimmed(htmlParts, "\n")
	if parsed.TextBody == "" && parsed.HTMLBody != "" {
		parsed.TextBody = htmlToPlainSnippet(parsed.HTMLBody, 0)
	}
	parsed.Snippet = buildSnippet(parsed.TextBody, parsed.HTMLBody)
	parsed.OTPCode = otp.ExtractWithHints(parsed.Subject, parsed.TextBody, parsed.HTMLBody, append(accountRecipientHints(acc), parsed.ToAddress, parsed.DeliveredTo)...)
	parsed.VerifyURL = otp.ExtractVerifyURL(parsed.Subject, parsed.TextBody, parsed.HTMLBody)
	for _, a := range atts {
		if !a.IsInline {
			parsed.HasAttachments = true
			break
		}
	}

	summary, inserted, dbErr := w.persistParsedMessage(acc, mailbox, meta.UID, flags, meta.RFC822Size, parsed, silentHistory)
	if dbErr != nil {
		return nil, false, false, dbErr
	}
	return summary, inserted, false, nil
}

func findMatchingPartSection(pb *imapclient.FetchMessageBuffer, target *imap.FetchItemBodySection) []byte {
	if raw := pb.FindBodySection(target); len(raw) > 0 {
		return raw
	}
	// 部分邮局对小于 Partial.Size 的分片不回显 <0> 偏移，兼容无 Partial 回显匹配
	noPartial := &imap.FetchItemBodySection{
		Specifier: target.Specifier,
		Part:      target.Part,
		Peek:      true,
	}
	return pb.FindBodySection(noPartial)
}

func (w *AccountWorker) fetchAndSaveLargeMessageFallback(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	mailbox string,
	meta *imapclient.FetchMessageBuffer,
	prefetchedHeader []byte,
	silentHistory bool,
) (*store.MessageSummary, bool, bool, error) {
	if ctx.Err() != nil {
		return nil, false, false, ctx.Err()
	}

	// 体积在安全阈值内（<= 20MB）的大邮件直接拉取完整原始 RFC822 流解析，保留正文与附件
	if meta.RFC822Size > 0 && meta.RFC822Size <= maxFallbackWholeLargeBytes {
		wholeSec := &imap.FetchItemBodySection{Peek: true}
		buf, expunged, err := fetchSingleByUIDSafe(ctx, client, rawConn, meta.UID, meta.SeqNum, &imap.FetchOptions{
			BodySection: []*imap.FetchItemBodySection{wholeSec},
		}, 95*time.Second)
		if err != nil {
			var imapErr *imap.Error
			if errors.As(err, &imapErr) {
				slog.Warn("worker_large_poison_message_skipped", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "uid", meta.UID, "err", err)
				w.markPoisonSkipUID(mailbox, meta.UID)
				return nil, false, true, nil
			}
			return nil, false, false, fmt.Errorf("降级拉取大邮件全文失败: %w", err)
		}
		if expunged || buf == nil {
			return nil, false, true, nil
		}
		rawBytes := buf.FindBodySection(wholeSec)
		if len(rawBytes) == 0 {
			return nil, false, false, nil
		}
		parsed, pErr := ParseRawMessage(rawBytes, w.attachmentsDir, acc.ID, uint32(meta.UID), meta.InternalDate, accountRecipientHints(acc)...)
		if pErr != nil {
			return nil, false, false, fmt.Errorf("降级解析大邮件全文失败: %w", pErr)
		}
		summary, inserted, dbErr := w.persistParsedMessage(acc, mailbox, meta.UID, meta.Flags, meta.RFC822Size, parsed, silentHistory)
		if dbErr != nil {
			return nil, false, false, dbErr
		}
		return summary, inserted, false, nil
	}

	// 超巨型（> 20MB）且服务端 BODYSTRUCTURE 畸形的邮件：仅拉取邮件头与前 512KB 原始前缀提取摘要与正文，严控内存占用
	headerSec := &imap.FetchItemBodySection{
		Specifier: imap.PartSpecifierHeader,
		Peek:      true,
	}
	previewSec := &imap.FetchItemBodySection{
		Peek: true,
		Partial: &imap.SectionPartial{
			Offset: 0,
			Size:   largeFallbackPreviewBytes,
		},
	}
	sections := []*imap.FetchItemBodySection{previewSec}
	if len(prefetchedHeader) == 0 {
		sections = append(sections, headerSec)
	}

	buf, expunged, err := fetchSingleByUIDSafe(ctx, client, rawConn, meta.UID, meta.SeqNum, &imap.FetchOptions{
		BodySection: sections,
	}, 60*time.Second)
	if err != nil {
		var imapErr *imap.Error
		if errors.As(err, &imapErr) {
			slog.Warn("worker_oversized_poison_message_skipped", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "uid", meta.UID, "err", err)
			w.markPoisonSkipUID(mailbox, meta.UID)
			return nil, false, true, nil
		}
		return nil, false, false, fmt.Errorf("降级拉取超大邮件前缀失败: %w", err)
	}
	if expunged || buf == nil {
		return nil, false, true, nil
	}
	previewBytes := findMatchingPartSection(buf, previewSec)
	if len(prefetchedHeader) == 0 {
		prefetchedHeader = buf.FindBodySection(headerSec)
	}

	var parsed *ParsedMessage
	if len(previewBytes) > 0 {
		if p, pErr := ParseRawMessage(previewBytes, "", acc.ID, uint32(meta.UID), meta.InternalDate, accountRecipientHints(acc)...); pErr == nil {
			parsed = p
			parsed.Attachments = nil
			parsed.HasAttachments = false
		}
	}
	if parsed == nil {
		parsed = ParseMessageHeader(prefetchedHeader, meta.InternalDate, accountRecipientHints(acc)...)
	}
	summary, inserted, dbErr := w.persistParsedMessage(acc, mailbox, meta.UID, meta.Flags, meta.RFC822Size, parsed, silentHistory)
	if dbErr != nil {
		return nil, false, false, dbErr
	}
	return summary, inserted, false, nil
}

func isIMAPWireError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, net.ErrClosed) {
		return false
	}
	lower := strings.ToLower(err.Error())
	if strings.Contains(lower, "unexpected eof") || strings.HasSuffix(lower, ": eof") {
		return false
	}
	return strings.Contains(lower, "imapwire:") ||
		strings.Contains(lower, "in body-type-") ||
		strings.Contains(lower, "in body-ext-") ||
		strings.Contains(lower, "in body-fld-") ||
		strings.Contains(lower, "in envelope:") ||
		strings.Contains(lower, "in address:") ||
		strings.Contains(lower, "in date-time:") ||
		strings.Contains(lower, "in flag:")
}

func isClientClosed(client *imapclient.Client) bool {
	if client == nil {
		return true
	}
	select {
	case <-client.Closed():
		return true
	default:
		return false
	}
}

// accountRecipientHints 组装本账号归属校验提示：主邮箱 + 显式 catchall_domain（用于提取可信 Delivered-To 防伪造）
func accountRecipientHints(acc *store.Account) []string {
	if acc == nil {
		return nil
	}
	hints := make([]string, 0, 2+len(acc.Identities))
	if email := strings.TrimSpace(acc.Email); email != "" {
		hints = append(hints, email)
	}
	for _, ident := range acc.Identities {
		if identEmail := strings.TrimSpace(ident.Email); identEmail != "" {
			hints = append(hints, identEmail)
		}
	}
	if dom := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(acc.CatchallDomain), "@")); dom != "" {
		hints = append(hints, "@"+dom)
	}
	return hints
}

type parsedPersistEntry struct {
	uid     imap.UID
	flags   []imap.Flag
	rawSize int64
	parsed  *ParsedMessage
}

type parsedInsertMeta struct {
	otpCode   string
	verifyURL string
	direction string
	isRead    bool
	isStarred bool
}

func (w *AccountWorker) buildMessageInsert(
	acc *store.Account,
	mailbox string,
	uid imap.UID,
	flags []imap.Flag,
	rawSize int64,
	parsed *ParsedMessage,
) (store.MessageInsert, parsedInsertMeta) {
	if strings.TrimSpace(mailbox) == "" {
		mailbox = "INBOX"
	}
	isSent := w.isSentMailbox(mailbox)
	meta := parsedInsertMeta{
		otpCode:   parsed.OTPCode,
		verifyURL: parsed.VerifyURL,
		direction: "inbound",
		isRead:    hasFlag(flags, imap.FlagSeen),
		isStarred: hasFlag(flags, imap.FlagFlagged),
	}
	if isSent {
		meta.direction = "outbound"
		meta.isRead = true
		meta.otpCode = ""
		meta.verifyURL = ""
	}
	ins := store.MessageInsert{
		AccountID:           acc.ID,
		Mailbox:             mailbox,
		UID:                 uint32(uid),
		MessageID:           parsed.MessageID,
		Subject:             parsed.Subject,
		FromName:            parsed.FromName,
		FromAddress:         parsed.FromAddress,
		ToAddress:           parsed.ToAddress,
		CcAddress:           parsed.CcAddress,
		ReplyTo:             parsed.ReplyTo,
		InReplyTo:           parsed.InReplyTo,
		References:          parsed.References,
		DeliveredTo:         parsed.DeliveredTo,
		ReceivedAt:          parsed.ReceivedAt,
		Snippet:             parsed.Snippet,
		TextBody:            parsed.TextBody,
		HTMLBody:            parsed.HTMLBody,
		OTPCode:             meta.otpCode,
		VerifyURL:           meta.verifyURL,
		Direction:           meta.direction,
		IsRead:              meta.isRead,
		IsStarred:           meta.isStarred,
		HasAttachments:      parsed.HasAttachments,
		RawSize:             rawSize,
		ListUnsubscribe:     parsed.ListUnsubscribe,
		ListUnsubscribePost: parsed.ListUnsubscribePost,
		DKIMStatus:          parsed.DKIMStatus,
		Attachments:         parsed.Attachments,
		CalendarEvents:      parsed.CalendarEvents,
	}
	return ins, meta
}

func buildSummaryFromInsert(msgID int64, acc *store.Account, ins store.MessageInsert, meta parsedInsertMeta) store.MessageSummary {
	return store.MessageSummary{
		ID:               msgID,
		AccountID:        acc.ID,
		AccountEmail:     acc.Email,
		AccountName:      acc.DisplayName,
		AccountProvider:  acc.Provider,
		AccountProxyMode: acc.ProxyMode,
		Mailbox:          ins.Mailbox,
		UID:              ins.UID,
		MessageID:        ins.MessageID,
		Subject:          ins.Subject,
		FromName:         ins.FromName,
		FromAddress:      ins.FromAddress,
		ToAddress:        ins.ToAddress,
		CcAddress:        ins.CcAddress,
		ReplyTo:          ins.ReplyTo,
		DeliveredTo:      ins.DeliveredTo,
		ReceivedAt:       ins.ReceivedAt,
		Snippet:          ins.Snippet,
		OTPCode:          meta.otpCode,
		VerifyURL:        meta.verifyURL,
		Direction:        meta.direction,
		IsRead:           meta.isRead,
		IsStarred:        meta.isStarred,
		HasAttachments:   ins.HasAttachments,
		RawSize:          ins.RawSize,
	}
}

func (w *AccountWorker) cleanupUnreferencedAttachments(parsed *ParsedMessage) {
	if parsed == nil || len(parsed.Attachments) == 0 {
		return
	}
	// 若命中本地已发邮件按 Message-ID 原地合并且原记录已有缓存附件，仅在确认全库零任何邮件引用该路径时清理冗余临时附件文件
	for _, att := range parsed.Attachments {
		if att.LocalPath != "" {
			if used, rErr := w.store.IsAttachmentPathReferenced(att.LocalPath); rErr == nil && !used {
				_ = os.Remove(att.LocalPath)
			}
		}
	}
}

// persistParsedBatch 批量持久化回填批次：优先单事务调用 store.SaveMessagesBatch，显著减少逐封 SaveMessage 的 writeMu 锁争用与提交开销
func (w *AccountWorker) persistParsedBatch(
	acc *store.Account,
	mailbox string,
	entries []parsedPersistEntry,
	silentHistory bool,
) ([]store.MessageSummary, map[uint32]bool) {
	insertedSummaries := make([]store.MessageSummary, 0, len(entries))
	failedUIDs := make(map[uint32]bool)
	if len(entries) == 0 {
		return insertedSummaries, failedUIDs
	}
	inserts := make([]store.MessageInsert, len(entries))
	metas := make([]parsedInsertMeta, len(entries))
	for i, entry := range entries {
		inserts[i], metas[i] = w.buildMessageInsert(acc, mailbox, entry.uid, entry.flags, entry.rawSize, entry.parsed)
	}
	if silentHistory && w.hub != nil {
		w.hub.BeginSilentIngest()
		defer w.hub.EndSilentIngest()
	}
	_, summaries, err := w.store.SaveMessagesBatch(inserts)
	if err != nil {
		// 批量事务异常时逐封回退落库，隔离单封失败并保留其余邮件
		for _, entry := range entries {
			summary, inserted, sErr := w.persistParsedMessage(acc, mailbox, entry.uid, entry.flags, entry.rawSize, entry.parsed, silentHistory)
			if sErr != nil {
				failedUIDs[uint32(entry.uid)] = true
				continue
			}
			if inserted && summary != nil {
				insertedSummaries = append(insertedSummaries, *summary)
			}
		}
		return insertedSummaries, failedUIDs
	}
	byUID := make(map[uint32]store.MessageSummary, len(summaries))
	for _, s := range summaries {
		byUID[s.UID] = s
	}
	if silentHistory && w.hub != nil {
		for _, s := range summaries {
			w.hub.SuppressMessageBroadcast(s.ID)
		}
	}
	for _, entry := range entries {
		if s, ok := byUID[uint32(entry.uid)]; ok {
			insertedSummaries = append(insertedSummaries, s)
			continue
		}
		w.cleanupUnreferencedAttachments(entry.parsed)
	}
	return insertedSummaries, failedUIDs
}

func (w *AccountWorker) persistParsedMessage(
	acc *store.Account,
	mailbox string,
	uid imap.UID,
	flags []imap.Flag,
	rawSize int64,
	parsed *ParsedMessage,
	silentHistory bool,
) (*store.MessageSummary, bool, error) {
	ins, meta := w.buildMessageInsert(acc, mailbox, uid, flags, rawSize, parsed)

	if silentHistory && w.hub != nil {
		w.hub.BeginSilentIngest()
		defer w.hub.EndSilentIngest()
	}

	msgID, inserted, err := w.store.SaveMessage(ins)
	if err != nil {
		return nil, false, err
	}
	if !inserted {
		w.cleanupUnreferencedAttachments(parsed)
		return nil, false, nil
	}
	if silentHistory && w.hub != nil {
		w.hub.SuppressMessageBroadcast(msgID)
	}

	summary := buildSummaryFromInsert(msgID, acc, ins, meta)
	return &summary, true, nil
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

func fetchUIDsBySeqSet(ctx context.Context, client *imapclient.Client, rawConn net.Conn, seqSet imap.SeqSet) ([]imap.UID, error) {
	var list []*imapclient.FetchMessageBuffer
	err := runWithConnTimeout(ctx, rawConn, 25*time.Second, func() error {
		var e error
		list, e = client.Fetch(seqSet, &imap.FetchOptions{UID: true}).Collect()
		return e
	})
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

func (w *AccountWorker) pretranslateNewMessages(ctx context.Context, items []store.MessageSummary, proxyURL string) {
	select {
	case pretranslateSem <- struct{}{}:
		defer func() { <-pretranslateSem }()
	case <-ctx.Done():
		return
	}

	if ctx.Err() != nil {
		return
	}
	settings, err := w.store.GetSettings()
	if err != nil || settings.DisableOnlineTranslate {
		return
	}

	for _, summary := range items {
		if ctx.Err() != nil {
			return
		}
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
		reqCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		res, tErr := translate.ToSimplifiedChinese(reqCtx, detail.Subject, detail.TextBody, detail.HTMLBody, proxyURL, detail.OTPCode, detail.VerifyURL)
		cancel()
		if ctx.Err() != nil {
			return
		}
		if tErr == nil && res != nil {
			_ = w.store.SaveMessageTranslation(detail.ID, res.TranslatedSubject, res.TranslatedBody, res.TranslatedHTML)
		}
		timer := time.NewTimer(500 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}
