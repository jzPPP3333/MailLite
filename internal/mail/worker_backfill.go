package mail

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"sort"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

func (w *AccountWorker) reconcileInboxUIDValidity(acc *store.Account, mbox *imap.SelectData, localSet map[uint32]struct{}) error {
	if acc == nil || mbox == nil {
		return nil
	}
	if acc.UIDValidity != 0 && mbox.UIDValidity != 0 && acc.UIDValidity != mbox.UIDValidity {
		if _, err := w.store.ResetAccountUIDsForValidityChange(acc.ID, mbox.UIDValidity); err != nil {
			return fmt.Errorf("重置账号 UIDValidity 游标失败: %w", err)
		}
		acc.UIDValidity = mbox.UIDValidity
		acc.LastSyncedUID = 0
		for k := range localSet {
			delete(localSet, k)
		}
	}
	return nil
}

// syncFullHistory 以滑动序号窗口 + UID 差集倒序分批方式补齐收件箱全部历史邮件，支持新邮件实时插队、静默防轰炸与断网重启断点续传
// knownAllMailFolderNames 为不支持 RFC 6154 SPECIAL-USE 扩展的邮局准备的 \All 聚合视图字面量兜底名单
var knownAllMailFolderNames = map[string]bool{
	"[gmail]/all mail": true,
	"[gmail]/所有邮件":     true,
	"all mail":         true,
}

func mailboxHasAttr(attrs []imap.MailboxAttr, target imap.MailboxAttr) bool {
	for _, attr := range attrs {
		if strings.EqualFold(string(attr), string(target)) {
			return true
		}
	}
	return false
}

func mailboxHasSpecialUseAttr(attrs []imap.MailboxAttr) bool {
	specialAttrs := []imap.MailboxAttr{
		imap.MailboxAttrAll, imap.MailboxAttrArchive, imap.MailboxAttrDrafts, imap.MailboxAttrFlagged,
		imap.MailboxAttrJunk, imap.MailboxAttrSent, imap.MailboxAttrTrash, imap.MailboxAttrImportant,
	}
	for _, attr := range attrs {
		for _, special := range specialAttrs {
			if strings.EqualFold(strings.TrimSpace(string(attr)), string(special)) {
				return true
			}
		}
	}
	return false
}

// isAllMailFolderAttrs 判定目录是否为 \All（Gmail 所有邮件/All Mail）聚合视图：优先信任 Special-Use \All 属性，
// 仅当服务端完全未返回任何 Special-Use 属性时才以目录字面量兜底
func isAllMailFolderAttrs(mailbox string, attrs []imap.MailboxAttr) bool {
	if mailboxHasAttr(attrs, imap.MailboxAttrAll) {
		return true
	}
	if mailboxHasSpecialUseAttr(attrs) {
		return false
	}
	return knownAllMailFolderNames[strings.ToLower(strings.TrimSpace(mailbox))]
}

func isAllMailFolder(b *imap.ListData) bool {
	if b == nil {
		return false
	}
	return isAllMailFolderAttrs(b.Mailbox, b.Attrs)
}

// isLiteralAllMailFolder 无属性信息时仅按字面量拦截标准 All Mail 目录名（防止 [Gmail]/All Mail 与 INBOX 双倍重复入库）
func isLiteralAllMailFolder(mailbox string) bool {
	return knownAllMailFolderNames[strings.ToLower(strings.TrimSpace(mailbox))]
}

// searchAllowedUIDsSince 通过 UID SEARCH SINCE 获取同步天数窗口内允许入库的 UID 集合
func (w *AccountWorker) searchAllowedUIDsSince(ctx context.Context, client *imapclient.Client, rawConn net.Conn, since time.Time) (map[uint32]struct{}, error) {
	var searchData *imap.SearchData
	searchErr := runWithConnTimeout(ctx, rawConn, 20*time.Second, func() error {
		var e error
		searchData, e = client.UIDSearch(buildUIDSearchCriteria(nil, since), nil).Wait()
		return e
	})
	if searchErr != nil {
		return nil, searchErr
	}
	allowed := make(map[uint32]struct{})
	for _, u := range searchData.AllUIDs() {
		if u32 := uint32(u); u32 > 0 {
			allowed[u32] = struct{}{}
		}
	}
	return allowed, nil
}

func filterUIDsByAllowedSet(uids []imap.UID, allowed map[uint32]struct{}) []imap.UID {
	if allowed == nil {
		return uids
	}
	out := make([]imap.UID, 0, len(uids))
	for _, u := range uids {
		if _, ok := allowed[uint32(u)]; ok {
			out = append(out, u)
		}
	}
	return out
}

func (w *AccountWorker) syncFullHistory(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	unilateralCh <-chan struct{},
	supportsIdle bool,
	acc *store.Account,
	mbox *imap.SelectData,
) (*imap.SelectData, error) {
	var refreshed *imap.SelectData
	if err := runWithConnTimeout(ctx, rawConn, 20*time.Second, func() error {
		var sErr error
		refreshed, sErr = client.Select("INBOX", w.inboxSelectOptions()).Wait()
		return sErr
	}); err != nil {
		return mbox, fmt.Errorf("全量同步打开收件箱失败: %w", err)
	}
	mbox = refreshed

	if err := w.reconcileInboxUIDValidity(acc, mbox, nil); err != nil {
		return mbox, err
	}

	if mbox.NumMessages == 0 {
		if acc.LastSyncedUID == 0 && mbox.UIDNext > 1 {
			_ = w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, uint32(mbox.UIDNext-1))
		} else if acc.UIDValidity == 0 && mbox.UIDValidity != 0 {
			_ = w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, acc.LastSyncedUID)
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

	// 配置 sync_days_limit 时：以 UID SEARCH SINCE 获取窗口内允许入库的 UID 集合，窗口外陈年旧邮件不拉取
	var allowedUIDs map[uint32]struct{}
	if since := syncWindowSince(acc, time.Now()); !since.IsZero() {
		allowed, sErr := w.searchAllowedUIDsSince(ctx, client, rawConn, since)
		if sErr != nil {
			return mbox, fmt.Errorf("按同步天数窗口检索历史邮件失败: %w", sErr)
		}
		allowedUIDs = allowed
		if len(allowedUIDs) == 0 {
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
	}

	totalTarget := int(mbox.NumMessages)
	if allowedUIDs != nil {
		totalTarget = len(allowedUIDs)
	}
	remoteConfirmed := make(map[uint32]struct{}, totalTarget)
	w.setSyncProgress(true, 0, totalTarget)
	_ = w.store.UpdateAccountStatus(acc.ID, "syncing", "", false)
	w.broadcastAccountUpdate()
	defer w.setSyncProgress(false, 0, 0)

	windowHigh := mbox.NumMessages
	batchesSinceNewCheck := 0
	emptyBatchesSinceBroadcast := 0
	hadSkippedFailure := false

	for windowHigh >= 1 {
		if ctx.Err() != nil {
			return mbox, ctx.Err()
		}
		curAcc, aErr := w.store.GetAccount(acc.ID)
		if aErr != nil {
			return mbox, aErr
		}
		if !curAcc.Enabled {
			return mbox, errAccountDisabled
		}
		if curAcc.InitialFetchLimit != store.FullSyncFetchLimit {
			return mbox, nil
		}
		acc = curAcc

		var windowLow uint32 = 1
		if windowHigh > uidWindowSize {
			windowLow = windowHigh - uidWindowSize + 1
		}

		var seqSet imap.SeqSet
		seqSet.AddRange(windowLow, windowHigh)
		windowUIDs, fErr := fetchUIDsBySeqSet(ctx, client, rawConn, seqSet)
		if fErr != nil {
			// 若同步期间远端有邮件被外部客户端删除导致 windowHigh 超出最新 NumMessages，刷新快照后自适应校准
			var reBox *imap.SelectData
			selErr := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
				var e error
				reBox, e = client.Select("INBOX", w.inboxSelectOptions()).Wait()
				return e
			})
			if selErr != nil {
				return mbox, fErr
			}
			mbox = reBox
			if vErr := w.reconcileInboxUIDValidity(acc, mbox, localSet); vErr != nil {
				return mbox, vErr
			}
			if mbox.NumMessages == 0 {
				break
			}
			if int(mbox.NumMessages) > totalTarget {
				totalTarget = int(mbox.NumMessages)
			}
			if windowHigh > mbox.NumMessages {
				windowHigh = mbox.NumMessages
				continue
			}
			return mbox, fErr
		}
		if allowedUIDs != nil {
			windowUIDs = filterUIDsByAllowedSet(windowUIDs, allowedUIDs)
		}

		for _, u := range windowUIDs {
			u32 := uint32(u)
			if u32 == 0 {
				continue
			}
			if _, ok := localSet[u32]; ok {
				remoteConfirmed[u32] = struct{}{}
			}
		}

		missingUIDs := filterAndSortMissingUIDs(windowUIDs, localSet)
		if len(missingUIDs) == 0 {
			syncedCount := len(remoteConfirmed)
			if syncedCount > totalTarget {
				totalTarget = syncedCount
			}
			w.setSyncProgress(true, syncedCount, totalTarget)
			w.broadcastAccountProgressOnly()
		}

		for start := 0; start < len(missingUIDs); start += fetchBatchSize {
			if ctx.Err() != nil {
				return mbox, ctx.Err()
			}
			end := start + fetchBatchSize
			if end > len(missingUIDs) {
				end = len(missingUIDs)
			}
			batch := missingUIDs[start:end]

			insertedBatch, resolvedUIDs, batchMaxUID, minFailedUID, bErr := w.fetchAndPersistBatch(ctx, client, rawConn, acc, "INBOX", batch, true)
			for _, u := range resolvedUIDs {
				localSet[u] = struct{}{}
				remoteConfirmed[u] = struct{}{}
			}
			if minFailedUID > 0 {
				hadSkippedFailure = true
			}
			if batchMaxUID > acc.LastSyncedUID {
				_ = w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, batchMaxUID)
				acc.LastSyncedUID = batchMaxUID
			}
			if bErr != nil {
				return mbox, bErr
			}

			syncedCount := len(remoteConfirmed)
			if syncedCount > totalTarget {
				totalTarget = syncedCount
			}
			w.setSyncProgress(true, syncedCount, totalTarget)
			if len(insertedBatch) > 0 {
				emptyBatchesSinceBroadcast = 0
				w.broadcastAccountUpdate()
				w.hub.Broadcast("history_sync_progress", map[string]any{
					"account_id": acc.ID,
					"synced":     syncedCount,
					"total":      totalTarget,
					"inserted":   len(insertedBatch),
					"done":       false,
				})
			} else {
				emptyBatchesSinceBroadcast++
				if emptyBatchesSinceBroadcast >= 4 {
					emptyBatchesSinceBroadcast = 0
					w.broadcastAccountProgressOnly()
				}
			}

			// 实时抢占：处理挂起的本地已读/星标回写，并检测新到达邮件插队拉取（保障全量同步期间验证码秒到）
			if w.hasPendingFlagOps() {
				if reBox, flErr := w.flushFlagMutations(ctx, client, rawConn); flErr != nil {
					return mbox, flErr
				} else if reBox != nil {
					mbox = reBox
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
				var liveBox *imap.SelectData
				if sErr := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
					var e error
					liveBox, e = client.Select("INBOX", w.inboxSelectOptions()).Wait()
					return e
				}); sErr == nil && liveBox != nil {
					mbox = liveBox
					if vErr := w.reconcileInboxUIDValidity(acc, mbox, localSet); vErr != nil {
						return mbox, vErr
					}
					if int(mbox.NumMessages) > totalTarget {
						totalTarget = int(mbox.NumMessages)
					}
				}
				// 仅在已建立有效游标（LastSyncedUID > 0）时按实时增量推送新信，规避游标刚归零时触发历史邮件通知轰炸
				if acc.LastSyncedUID > 0 {
					if incErr := w.syncIncremental(ctx, client, rawConn, acc, mbox, false); incErr != nil {
						return mbox, incErr
					}
				} else if mbox != nil && mbox.NumMessages > 0 {
					if mErr := w.syncMailbox(ctx, client, rawConn, acc, mbox); mErr != nil {
						return mbox, mErr
					}
				}
				_ = w.store.UpdateAccountStatus(acc.ID, "syncing", "", false)
				if refreshedSet, lErr := w.store.ListSyncedRemoteUIDs(acc.ID, "INBOX"); lErr == nil {
					for k := range refreshedSet {
						localSet[k] = struct{}{}
						remoteConfirmed[k] = struct{}{}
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
	finalSynced := len(remoteConfirmed)
	if finalSynced > totalTarget {
		totalTarget = finalSynced
	}
	w.setSyncProgress(false, 0, 0)
	_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
	w.broadcastAccountUpdate()
	w.hub.Broadcast("history_sync_progress", map[string]any{
		"account_id": acc.ID,
		"synced":     finalSynced,
		"total":      totalTarget,
		"done":       !hadSkippedFailure,
	})
	return mbox, nil
}

// syncExpandedLimitIfNeeded 当存量账号将定量拉取上限调大（如 50 -> 200/500）时，按末尾窗口真实远端差集倒序静默补齐缺失邮件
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
	startSeq := uint32(1)
	if mbox.NumMessages > limit {
		startSeq = mbox.NumMessages - limit + 1
	}
	var seqSet imap.SeqSet
	seqSet.AddRange(startSeq, mbox.NumMessages)
	windowUIDs, fErr := fetchUIDsBySeqSet(ctx, client, rawConn, seqSet)
	if fErr != nil {
		return nil
	}
	if since := syncWindowSince(acc, time.Now()); !since.IsZero() {
		allowed, sErr := w.searchAllowedUIDsSince(ctx, client, rawConn, since)
		if sErr != nil {
			return nil
		}
		windowUIDs = filterUIDsByAllowedSet(windowUIDs, allowed)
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
		insertedBatch, _, batchMaxUID, _, bErr := w.fetchAndPersistBatch(ctx, client, rawConn, acc, "INBOX", missingUIDs[start:end], true)
		if batchMaxUID > acc.LastSyncedUID {
			_ = w.store.UpdateAccountCursor(acc.ID, mbox.UIDValidity, batchMaxUID)
			acc.LastSyncedUID = batchMaxUID
		}
		totalInserted += len(insertedBatch)
		if bErr != nil {
			return bErr
		}
	}
	_ = w.store.UpdateAccountStatus(acc.ID, "listening", "", true)
	w.broadcastAccountUpdate()
	if totalInserted > 0 && w.hub != nil {
		w.hub.Broadcast("history_sync_progress", map[string]any{
			"account_id": acc.ID,
			"synced":     int(targetCount),
			"total":      int(targetCount),
			"inserted":   totalInserted,
			"done":       true,
		})
	}
	return nil
}

type flagBatchKey struct {
	mailbox string
	flag    imap.Flag
	add     bool
}

func (w *AccountWorker) flushFlagMutations(ctx context.Context, client *imapclient.Client, rawConn net.Conn) (*imap.SelectData, error) {
	if w.strictReadonlyEnabled() {
		// Drop stale in-memory operations as well as newly queued ones. This keeps
		// switching the mode on from ever replaying a STORE command.
		_ = w.drainFlagOps()
		return nil, nil
	}
	ops := w.drainFlagOps()
	if len(ops) == 0 {
		return nil, nil
	}

	// 按 (mailbox, flag, add) 聚合并保留组序，批量构造 UIDSet 单条命令回写，避免“全部标为已读”逐封串行阻塞数分钟
	var groupOrder []flagBatchKey
	grouped := make(map[flagBatchKey][]uint32)
	seenInGroup := make(map[flagBatchKey]map[uint32]struct{})
	for _, op := range ops {
		if op.uid == 0 {
			continue
		}
		targetBox := strings.TrimSpace(op.mailbox)
		if targetBox == "" {
			targetBox = "INBOX"
		}
		key := flagBatchKey{
			mailbox: targetBox,
			flag:    op.flag,
			add:     op.add,
		}
		if _, ok := grouped[key]; !ok {
			groupOrder = append(groupOrder, key)
			seenInGroup[key] = make(map[uint32]struct{})
		}
		if _, dup := seenInGroup[key][op.uid]; !dup {
			seenInGroup[key][op.uid] = struct{}{}
			grouped[key] = append(grouped[key], op.uid)
		}
	}

	currentBox := "INBOX"
	var inboxData *imap.SelectData
	var failedOps []flagMutation

	for gIdx, key := range groupOrder {
		uids := grouped[key]
		if !strings.EqualFold(key.mailbox, currentBox) {
			selErr := runWithConnTimeout(ctx, rawConn, 12*time.Second, func() error {
				_, e := client.Select(key.mailbox, nil).Wait()
				return e
			})
			if selErr != nil {
				if isClientClosed(client) || ctx.Err() != nil {
					for _, remKey := range groupOrder[gIdx:] {
						for _, u := range grouped[remKey] {
							failedOps = append(failedOps, flagMutation{mailbox: remKey.mailbox, uid: u, flag: remKey.flag, add: remKey.add})
						}
					}
					w.prependFlagOps(failedOps)
					return nil, selErr
				}
				continue
			}
			currentBox = key.mailbox
		}

		storeOp := imap.StoreFlagsDel
		if key.add {
			storeOp = imap.StoreFlagsAdd
		}
		sort.Slice(uids, func(i, j int) bool { return uids[i] < uids[j] })

		for start := 0; start < len(uids); start += flagStoreBatchSize {
			end := start + flagStoreBatchSize
			if end > len(uids) {
				end = len(uids)
			}
			chunk := uids[start:end]
			var uSet imap.UIDSet
			for _, u := range chunk {
				uSet.AddNum(imap.UID(u))
			}

			err := runWithConnTimeout(ctx, rawConn, 20*time.Second, func() error {
				return client.Store(uSet, &imap.StoreFlags{
					Op:     storeOp,
					Silent: true,
					Flags:  []imap.Flag{key.flag},
				}, nil).Close()
			})
			if err != nil {
				accountLabel := ""
				if acc, aErr := w.store.GetAccount(w.accountID); aErr == nil && acc != nil {
					accountLabel = obs.MaskEmail(acc.Email)
				}
				slog.Warn("worker_batch_flag_sync_failed", "account_id", w.accountID, "account", accountLabel, "mailbox", key.mailbox, "flag", key.flag, "count", len(chunk), "err", err)
				if isClientClosed(client) || ctx.Err() != nil {
					for _, u := range uids[start:] {
						failedOps = append(failedOps, flagMutation{mailbox: key.mailbox, uid: u, flag: key.flag, add: key.add})
					}
					for _, remKey := range groupOrder[gIdx+1:] {
						for _, u := range grouped[remKey] {
							failedOps = append(failedOps, flagMutation{mailbox: remKey.mailbox, uid: u, flag: remKey.flag, add: remKey.add})
						}
					}
					w.prependFlagOps(failedOps)
					return nil, err
				}
			}
		}
	}

	if !strings.EqualFold(currentBox, "INBOX") {
		err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
			var e error
			inboxData, e = client.Select("INBOX", w.inboxSelectOptions()).Wait()
			return e
		})
		if err != nil {
			return nil, fmt.Errorf("恢复选中收件箱 INBOX 失败: %w", err)
		}
	}
	return inboxData, nil
}

// discoverSpamMailbox 自动发现账号的垃圾邮件文件夹（优先 SPECIAL-USE 精准查询，回退浅层目录匹配；遇非法 UTF-7 目录名断流时自动隔离跳过）
func (w *AccountWorker) discoverSpamMailbox(ctx context.Context, client *imapclient.Client, rawConn net.Conn, acc *store.Account) (string, error) {
	if w.shouldSkipSpamList() {
		return "", nil
	}

	matchBoxes := func(boxes []*imap.ListData) string {
		for _, b := range boxes {
			if isAllMailFolder(b) {
				// 命中 \All 属性（如 [Gmail]/All Mail / [Gmail]/所有邮件）的聚合视图直接跳过，防止与 INBOX 双倍重复入库
				continue
			}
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
			"junk email":   true,
			"junk e-mail":  true,
			"junk mail":    true,
			"spam mail":    true,
			"bulk":         true,
			"bulk mail":    true,
			"垃圾邮件":         true,
			"垃圾箱":          true,
		}
		for _, b := range boxes {
			if isAllMailFolder(b) {
				continue
			}
			lower := strings.ToLower(strings.TrimSpace(b.Mailbox))
			if lower != "inbox" && knownNames[lower] {
				return b.Mailbox
			}
		}
		return ""
	}

	handleListErr := func(err error) error {
		if err == nil {
			return nil
		}
		if isIMAPWireError(err) || isClientClosed(client) {
			w.markSkipSpamList()
			if isClientClosed(client) || isIMAPWireError(err) {
				return errRetryWithoutBodyStructure
			}
		}
		return nil
	}

	// 1. 支持 RFC 6154 SPECIAL-USE 时仅请求特殊用途文件夹，彻底避开用户自定义非法命名文件夹与庞大目录树
	if client.Caps().Has(imap.CapSpecialUse) {
		var specialBoxes []*imap.ListData
		err := runWithConnTimeout(ctx, rawConn, 10*time.Second, func() error {
			var e error
			specialBoxes, e = client.List("", "*", &imap.ListOptions{SelectSpecialUse: true}).Collect()
			return e
		})
		if retryErr := handleListErr(err); retryErr != nil {
			return "", retryErr
		}
		if found := matchBoxes(specialBoxes); found != "" {
			return found, nil
		}
	}

	// 2. 回退浅层顶层列表 "%"（Gmail 额外查 "[Gmail]/%"），不执行递归全量 "*" 扫描
	patterns := []string{"%"}
	if acc != nil && (strings.EqualFold(acc.Provider, "gmail") || strings.Contains(strings.ToLower(acc.IMAPHost), "gmail")) {
		patterns = append(patterns, "[Gmail]/%")
	}
	for _, pat := range patterns {
		var boxes []*imap.ListData
		err := runWithConnTimeout(ctx, rawConn, 10*time.Second, func() error {
			var e error
			boxes, e = client.List("", pat, nil).Collect()
			return e
		})
		if retryErr := handleListErr(err); retryErr != nil {
			return "", retryErr
		}
		if found := matchBoxes(boxes); found != "" {
			return found, nil
		}
	}
	return "", nil
}

// syncSpamFolder 复用当前 IMAP 连接巡检垃圾箱增量新邮件（防验证码误入垃圾箱漏收）。
// 已有游标时先发 STATUS 在保持 INBOX 选中状态下轻量探测；仅当 UIDValidity 变化或 UIDNext 增长时才 SELECT 切箱拉取。
func (w *AccountWorker) syncSpamFolder(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	spamMailbox string,
) (*imap.SelectData, error) {
	reselectInbox := func() (*imap.SelectData, error) {
		var inboxData *imap.SelectData
		err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
			var e error
			inboxData, e = client.Select("INBOX", w.inboxSelectOptions()).Wait()
			return e
		})
		if err != nil {
			return nil, fmt.Errorf("从垃圾箱切回收件箱 INBOX 失败: %w", err)
		}
		return inboxData, nil
	}

	savedValidity, lastUID, exists := w.store.GetFolderCursor(acc.ID, spamMailbox)
	if exists {
		var statusData *imap.StatusData
		probeErr := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
			var e error
			statusData, e = client.Status(spamMailbox, &imap.StatusOptions{
				NumMessages: true,
				UIDNext:     true,
				UIDValidity: true,
			}).Wait()
			return e
		})
		if probeErr == nil && statusData != nil &&
			savedValidity != 0 && statusData.UIDValidity != 0 && savedValidity == statusData.UIDValidity &&
			statusData.UIDNext > 0 && uint32(statusData.UIDNext-1) <= lastUID {
			// 无新垃圾邮件：零切箱、零写库直接返回，INBOX 保持选中（UIDNext == 0 表示服务器未返回该字段，回退 SELECT）
			return nil, nil
		}
		// UIDValidity 变化、UIDNext 增长或服务器不支持 STATUS 时，回退到原有 SELECT 增量流程
	}

	var spamData *imap.SelectData
	err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		var e error
		spamData, e = client.Select(spamMailbox, &imap.SelectOptions{ReadOnly: true}).Wait()
		return e
	})
	if err != nil {
		if isClientClosed(client) {
			return nil, err
		}
		return reselectInbox()
	}

	savedValidity, lastUID, exists = w.store.GetFolderCursor(acc.ID, spamMailbox)
	if exists && savedValidity != 0 && spamData.UIDValidity != 0 && savedValidity != spamData.UIDValidity {
		if _, rErr := w.store.ResetMailboxUIDsForValidityChange(acc.ID, spamMailbox, spamData.UIDValidity); rErr != nil {
			slog.Warn("worker_reset_spam_uidvalidity_failed", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "mailbox", spamMailbox, "err", rErr)
			return reselectInbox()
		}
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
		if uids, fErr := fetchUIDsBySeqSet(ctx, client, rawConn, seqSet); fErr == nil && len(uids) > 0 {
			if saveErr := w.fetchAndSaveUIDsInMailbox(ctx, client, rawConn, acc, spamMailbox, spamData.UIDValidity, 0, uids, true); saveErr != nil {
				if errors.Is(saveErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
					return nil, saveErr
				}
			}
		} else if fErr != nil && isClientClosed(client) {
			return nil, fErr
		}
		return reselectInbox()
	}

	if spamData.NumMessages == 0 || (spamData.UIDNext > 1 && uint32(spamData.UIDNext-1) <= lastUID) {
		return reselectInbox()
	}

	// 垃圾箱增量同样受 sync_days_limit 约束：注入 SINCE 条件仅检索同步天数窗口内新邮件
	newUIDs, sErr := w.fetchNewUIDsAfterWithSince(ctx, client, rawConn, lastUID, spamData, syncWindowSince(acc, time.Now()))
	if sErr != nil {
		if errors.Is(sErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
			return nil, sErr
		}
		return reselectInbox()
	}
	if len(newUIDs) > 0 {
		if saveErr := w.fetchAndSaveUIDsInMailbox(ctx, client, rawConn, acc, spamMailbox, spamData.UIDValidity, lastUID, newUIDs, false); saveErr != nil {
			if errors.Is(saveErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
				return nil, saveErr
			}
		}
	}

	return reselectInbox()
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
