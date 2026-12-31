package mail

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

var knownSpamMailboxNames = map[string]bool{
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
	"inbox.junk":   true,
	"inbox.spam":   true,
	"inbox/junk":   true,
	"inbox/spam":   true,
	"垃圾邮件":         true,
	"垃圾箱":          true,
}

var knownSentMailboxNames = map[string]bool{
	"sent":              true,
	"sent messages":     true,
	"sent items":        true,
	"sent mail":         true,
	"sent-mail":         true,
	"[gmail]/sent mail": true,
	"[gmail]/已发邮件":      true,
	"[gmail]/已发送邮件":     true,
	"inbox.sent":        true,
	"inbox/sent":        true,
	"outbox.sent":       true,
	"已发送":               true,
	"已发邮件":              true,
	"已发送邮件":             true,
}

func (w *AccountWorker) setSentMailbox(name string) {
	w.mu.Lock()
	w.sentMailbox = strings.TrimSpace(name)
	w.mu.Unlock()
}

func (w *AccountWorker) getSentMailbox() string {
	w.mu.Lock()
	v := w.sentMailbox
	w.mu.Unlock()
	return v
}

func (w *AccountWorker) isSentMailbox(mailbox string) bool {
	mb := strings.TrimSpace(mailbox)
	if mb == "" || strings.EqualFold(mb, "INBOX") {
		return false
	}
	w.mu.Lock()
	cur := w.sentMailbox
	w.mu.Unlock()
	if cur != "" && strings.EqualFold(mb, cur) {
		return true
	}
	return knownSentMailboxNames[strings.ToLower(mb)]
}

func matchSpecialBoxesFromList(boxes []*imap.ListData, curSpam, curSent string) (spam string, sent string) {
	spam = curSpam
	sent = curSent

	// 1. 优先按 RFC 6154 SPECIAL-USE 标准属性 (\Junk / \Sent) 精准识别
	for _, b := range boxes {
		if b == nil || strings.EqualFold(strings.TrimSpace(b.Mailbox), "INBOX") {
			continue
		}
		for _, attr := range b.Attrs {
			if spam == "" && attr == imap.MailboxAttrJunk {
				spam = b.Mailbox
			}
			if sent == "" && attr == imap.MailboxAttrSent && !strings.EqualFold(b.Mailbox, spam) {
				sent = b.Mailbox
			}
		}
	}

	// 2. 回退已知主流邮局目录名称字典匹配
	for _, b := range boxes {
		if b == nil {
			continue
		}
		rawName := strings.TrimSpace(b.Mailbox)
		lower := strings.ToLower(rawName)
		if lower == "" || lower == "inbox" {
			continue
		}
		if spam == "" && knownSpamMailboxNames[lower] {
			spam = b.Mailbox
			continue
		}
		if sent == "" && !strings.EqualFold(rawName, spam) && knownSentMailboxNames[lower] {
			sent = b.Mailbox
		}
	}
	return spam, sent
}

func discoverSpecialMailboxesOnClient(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	onWireErr func(),
) (spamMailbox string, sentMailbox string, err error) {
	handleListErr := func(lErr error) error {
		if lErr == nil {
			return nil
		}
		if isIMAPWireError(lErr) || isClientClosed(client) {
			if onWireErr != nil {
				onWireErr()
			}
			return errRetryWithoutBodyStructure
		}
		return nil
	}

	// 1. 支持 RFC 6154 SPECIAL-USE 时优先一次请求拿齐 \Junk 与 \Sent
	if client.Caps().Has(imap.CapSpecialUse) {
		var specialBoxes []*imap.ListData
		lErr := runWithConnTimeout(ctx, rawConn, 10*time.Second, func() error {
			var e error
			specialBoxes, e = client.List("", "*", &imap.ListOptions{SelectSpecialUse: true}).Collect()
			return e
		})
		if retryErr := handleListErr(lErr); retryErr != nil {
			return "", "", retryErr
		}
		spamMailbox, sentMailbox = matchSpecialBoxesFromList(specialBoxes, spamMailbox, sentMailbox)
		if spamMailbox != "" && sentMailbox != "" {
			return spamMailbox, sentMailbox, nil
		}
	}

	// 2. 回退浅层目录列表 "%"（Gmail 追加 "[Gmail]/%"；若顶层使用 INBOX. 命名空间则在未命中时补查一层）
	patterns := []string{"%"}
	isGmail := acc != nil && (strings.EqualFold(acc.Provider, "gmail") || strings.Contains(strings.ToLower(acc.IMAPHost), "gmail"))
	if isGmail {
		patterns = append(patterns, "[Gmail]/%")
	}

	var topDelims []string
	for _, pat := range patterns {
		var boxes []*imap.ListData
		lErr := runWithConnTimeout(ctx, rawConn, 10*time.Second, func() error {
			var e error
			boxes, e = client.List("", pat, nil).Collect()
			return e
		})
		if retryErr := handleListErr(lErr); retryErr != nil {
			return "", "", retryErr
		}
		if pat == "%" {
			for _, b := range boxes {
				if b != nil && strings.EqualFold(strings.TrimSpace(b.Mailbox), "INBOX") && b.Delim != 0 {
					topDelims = append(topDelims, fmt.Sprintf("INBOX%c%%", b.Delim))
				}
			}
		}
		spamMailbox, sentMailbox = matchSpecialBoxesFromList(boxes, spamMailbox, sentMailbox)
		if spamMailbox != "" && sentMailbox != "" {
			return spamMailbox, sentMailbox, nil
		}
	}

	// 兼容 Dovecot / cPanel 等将 Sent 或 Junk/Spam 置于 INBOX.* 子命名空间的自建邮局
	if (sentMailbox == "" || spamMailbox == "") && len(topDelims) > 0 {
		for _, subPat := range topDelims {
			var subBoxes []*imap.ListData
			lErr := runWithConnTimeout(ctx, rawConn, 10*time.Second, func() error {
				var e error
				subBoxes, e = client.List("", subPat, nil).Collect()
				return e
			})
			if retryErr := handleListErr(lErr); retryErr != nil {
				return spamMailbox, sentMailbox, retryErr
			}
			spamMailbox, sentMailbox = matchSpecialBoxesFromList(subBoxes, spamMailbox, sentMailbox)
			if sentMailbox != "" && spamMailbox != "" {
				break
			}
		}
	}

	return spamMailbox, sentMailbox, nil
}

// discoverSpecialMailboxes 单次会话同时自动发现垃圾邮件文件夹与“已发送”文件夹
func (w *AccountWorker) discoverSpecialMailboxes(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
) (spamMailbox string, sentMailbox string, err error) {
	if w.shouldSkipSpamList() {
		return "", "", nil
	}
	spam, sent, dErr := discoverSpecialMailboxesOnClient(ctx, client, rawConn, acc, w.markSkipSpamList)
	if dErr != nil {
		return "", "", dErr
	}
	w.setSentMailbox(sent)
	return spam, sent, nil
}

// syncSentFolderKeepSelected 在当前连接上同步“已发送”文件夹的历史基线或增量邮件（调用方决定后续是否切回 INBOX）
func (w *AccountWorker) syncSentFolderKeepSelected(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	sentMailbox string,
) error {
	if strings.TrimSpace(sentMailbox) == "" {
		return nil
	}
	w.setSentMailbox(sentMailbox)

	var sentData *imap.SelectData
	err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		var e error
		sentData, e = client.Select(sentMailbox, &imap.SelectOptions{ReadOnly: true}).Wait()
		return e
	})
	if err != nil {
		if isClientClosed(client) {
			return err
		}
		return nil
	}

	savedValidity, lastUID, exists := w.store.GetFolderCursor(acc.ID, sentMailbox)
	if exists && savedValidity != 0 && sentData.UIDValidity != 0 && savedValidity != sentData.UIDValidity {
		if _, rErr := w.store.ResetMailboxUIDsForValidityChange(acc.ID, sentMailbox, sentData.UIDValidity); rErr != nil {
			slog.Warn("worker_reset_sent_uidvalidity_failed", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "mailbox", sentMailbox, "err", rErr)
			return nil
		}
		exists = false
		lastUID = 0
	}

	if !exists {
		if sentData.NumMessages == 0 {
			var initUID uint32
			if sentData.UIDNext > 1 {
				initUID = uint32(sentData.UIDNext - 1)
			}
			_ = w.store.UpdateFolderCursor(acc.ID, sentMailbox, sentData.UIDValidity, initUID)
			if acc.InitialFetchLimit == store.FullSyncFetchLimit {
				_ = w.store.SetFolderFullSyncDone(acc.ID, sentMailbox, true)
			}
			return nil
		}

		// 首次接入已发送文件夹：对齐账号配置的初始拉取上限（默认最新 50 封；全量模式先拉最新 50 封秒级呈现，再由 syncSentFullHistory 回填全部历史）
		limit := uint32(50)
		if acc.InitialFetchLimit > 0 {
			limit = uint32(acc.InitialFetchLimit)
		}
		startSeq := uint32(1)
		if sentData.NumMessages > limit {
			startSeq = sentData.NumMessages - limit + 1
		}
		var seqSet imap.SeqSet
		seqSet.AddRange(startSeq, sentData.NumMessages)
		uids, fErr := fetchUIDsBySeqSet(ctx, client, rawConn, seqSet)
		if fErr != nil {
			if isClientClosed(client) {
				return fErr
			}
			return nil
		}
		if len(uids) == 0 {
			_ = w.store.UpdateFolderCursor(acc.ID, sentMailbox, sentData.UIDValidity, 0)
			return nil
		}
		if saveErr := w.fetchAndSaveUIDsInMailbox(ctx, client, rawConn, acc, sentMailbox, sentData.UIDValidity, 0, uids, true); saveErr != nil {
			if errors.Is(saveErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
				return saveErr
			}
			return nil
		}
		if acc.InitialFetchLimit == store.FullSyncFetchLimit && startSeq == 1 {
			if localSet, lErr := w.store.ListSyncedRemoteUIDs(acc.ID, sentMailbox); lErr == nil && len(filterAndSortMissingUIDs(uids, localSet)) == 0 {
				_ = w.store.SetFolderFullSyncDone(acc.ID, sentMailbox, true)
			}
		}
		return nil
	}

	if sentData.NumMessages == 0 || (sentData.UIDNext > 1 && uint32(sentData.UIDNext-1) <= lastUID) {
		return nil
	}

	newUIDs, sErr := w.fetchNewUIDsAfter(ctx, client, rawConn, lastUID, sentData)
	if sErr != nil {
		if errors.Is(sErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
			return sErr
		}
		return nil
	}
	if len(newUIDs) == 0 {
		return nil
	}

	// 过滤已通过 IMAP APPEND (UIDPLUS) 在本地提前绑定过 remote_uid 的已发送邮件，避免重复拉取正文流量
	if syncedSet, lErr := w.store.ListSyncedRemoteUIDs(acc.ID, sentMailbox); lErr == nil && len(syncedSet) > 0 {
		var unknown []imap.UID
		maxKnown := lastUID
		for _, u := range newUIDs {
			u32 := uint32(u)
			if _, ok := syncedSet[u32]; ok {
				if u32 > maxKnown {
					maxKnown = u32
				}
			} else {
				unknown = append(unknown, u)
			}
		}
		if len(unknown) == 0 {
			if maxKnown > lastUID {
				_ = w.store.UpdateFolderCursor(acc.ID, sentMailbox, sentData.UIDValidity, maxKnown)
			}
			return nil
		}
		newUIDs = unknown
	}

	if saveErr := w.fetchAndSaveUIDsInMailbox(ctx, client, rawConn, acc, sentMailbox, sentData.UIDValidity, lastUID, newUIDs, false); saveErr != nil {
		if errors.Is(saveErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
			return saveErr
		}
	}
	return nil
}

// syncSentFolder 同步“已发送”文件夹并在完成后恢复选中主收件箱 INBOX
func (w *AccountWorker) syncSentFolder(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	sentMailbox string,
) (*imap.SelectData, error) {
	if strings.TrimSpace(sentMailbox) == "" {
		return nil, nil
	}
	if err := w.syncSentFolderKeepSelected(ctx, client, rawConn, acc, sentMailbox); err != nil {
		return nil, err
	}
	var inboxData *imap.SelectData
	if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		var e error
		inboxData, e = client.Select("INBOX", w.inboxSelectOptions()).Wait()
		return e
	}); err != nil {
		return nil, fmt.Errorf("从已发送文件夹切回收件箱 INBOX 失败: %w", err)
	}
	return inboxData, nil
}

// syncExpandedSentLimitIfNeeded 当存量账号调大定量拉取上限（如 50 -> 200/500）时，同步补齐“已发送”末尾窗口差集
func (w *AccountWorker) syncExpandedSentLimitIfNeeded(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	sentMailbox string,
) (*imap.SelectData, error) {
	if acc == nil || strings.TrimSpace(sentMailbox) == "" || acc.InitialFetchLimit <= 0 {
		return nil, nil
	}
	localSet, err := w.store.ListSyncedRemoteUIDs(acc.ID, sentMailbox)
	if err != nil || len(localSet) >= acc.InitialFetchLimit {
		return nil, nil
	}
	w.setSentMailbox(sentMailbox)

	reselectInbox := func() (*imap.SelectData, error) {
		var inboxData *imap.SelectData
		if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
			var e error
			inboxData, e = client.Select("INBOX", w.inboxSelectOptions()).Wait()
			return e
		}); err != nil {
			return nil, fmt.Errorf("恢复选中收件箱 INBOX 失败: %w", err)
		}
		return inboxData, nil
	}

	var sentData *imap.SelectData
	if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		var e error
		sentData, e = client.Select(sentMailbox, &imap.SelectOptions{ReadOnly: true}).Wait()
		return e
	}); err != nil {
		if isClientClosed(client) {
			return nil, err
		}
		return reselectInbox()
	}
	if sentData.NumMessages == 0 {
		return reselectInbox()
	}

	limit := uint32(acc.InitialFetchLimit)
	startSeq := uint32(1)
	if sentData.NumMessages > limit {
		startSeq = sentData.NumMessages - limit + 1
	}
	var seqSet imap.SeqSet
	seqSet.AddRange(startSeq, sentData.NumMessages)
	windowUIDs, fErr := fetchUIDsBySeqSet(ctx, client, rawConn, seqSet)
	if fErr != nil {
		if isClientClosed(client) {
			return nil, fErr
		}
		return reselectInbox()
	}
	missingUIDs := filterAndSortMissingUIDs(windowUIDs, localSet)
	if len(missingUIDs) == 0 {
		return reselectInbox()
	}

	_, curLastUID, _ := w.store.GetFolderCursor(acc.ID, sentMailbox)
	for start := 0; start < len(missingUIDs); start += fetchBatchSize {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		end := start + fetchBatchSize
		if end > len(missingUIDs) {
			end = len(missingUIDs)
		}
		_, _, batchMaxUID, _, bErr := w.fetchAndPersistBatch(ctx, client, rawConn, acc, sentMailbox, missingUIDs[start:end], true)
		if batchMaxUID > curLastUID {
			_ = w.store.UpdateFolderCursor(acc.ID, sentMailbox, sentData.UIDValidity, batchMaxUID)
			curLastUID = batchMaxUID
		}
		if bErr != nil {
			if errors.Is(bErr, errRetryWithoutBodyStructure) || isClientClosed(client) {
				return nil, bErr
			}
			break
		}
	}
	return reselectInbox()
}

// syncSentFullHistory 以滑动窗口 + UID 差集倒序静默补齐“已发送”文件夹全部历史邮件
func (w *AccountWorker) syncSentFullHistory(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	sentMailbox string,
) (*imap.SelectData, error) {
	if acc == nil || strings.TrimSpace(sentMailbox) == "" {
		return nil, nil
	}
	w.setSentMailbox(sentMailbox)

	reselectInbox := func() (*imap.SelectData, error) {
		var inboxData *imap.SelectData
		if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
			var e error
			inboxData, e = client.Select("INBOX", w.inboxSelectOptions()).Wait()
			return e
		}); err != nil {
			return nil, fmt.Errorf("全量同步已发送后切回 INBOX 失败: %w", err)
		}
		return inboxData, nil
	}

	var sentData *imap.SelectData
	if err := runWithConnTimeout(ctx, rawConn, 20*time.Second, func() error {
		var e error
		sentData, e = client.Select(sentMailbox, &imap.SelectOptions{ReadOnly: true}).Wait()
		return e
	}); err != nil {
		if isClientClosed(client) {
			return nil, err
		}
		return reselectInbox()
	}

	savedValidity, curLastUID, exists := w.store.GetFolderCursor(acc.ID, sentMailbox)
	if exists && savedValidity != 0 && sentData.UIDValidity != 0 && savedValidity != sentData.UIDValidity {
		if _, rErr := w.store.ResetMailboxUIDsForValidityChange(acc.ID, sentMailbox, sentData.UIDValidity); rErr != nil {
			return reselectInbox()
		}
		curLastUID = 0
	}

	if sentData.NumMessages == 0 {
		var initUID uint32
		if sentData.UIDNext > 1 {
			initUID = uint32(sentData.UIDNext - 1)
		}
		_ = w.store.UpdateFolderCursor(acc.ID, sentMailbox, sentData.UIDValidity, initUID)
		_ = w.store.SetFolderFullSyncDone(acc.ID, sentMailbox, true)
		return reselectInbox()
	}

	localSet, err := w.store.ListSyncedRemoteUIDs(acc.ID, sentMailbox)
	if err != nil {
		return reselectInbox()
	}

	windowHigh := sentData.NumMessages
	hadSkippedFailure := false
	totalInserted := 0

	for windowHigh >= 1 {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		curAcc, aErr := w.store.GetAccount(acc.ID)
		if aErr != nil {
			return nil, aErr
		}
		if !curAcc.Enabled {
			return nil, errAccountDisabled
		}
		if curAcc.InitialFetchLimit != store.FullSyncFetchLimit {
			return reselectInbox()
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
			if isClientClosed(client) {
				return nil, fErr
			}
			var reSent *imap.SelectData
			if selErr := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
				var e error
				reSent, e = client.Select(sentMailbox, &imap.SelectOptions{ReadOnly: true}).Wait()
				return e
			}); selErr != nil {
				return nil, fErr
			}
			sentData = reSent
			if sentData.NumMessages == 0 {
				break
			}
			if windowHigh > sentData.NumMessages {
				windowHigh = sentData.NumMessages
				continue
			}
			return reselectInbox()
		}

		missingUIDs := filterAndSortMissingUIDs(windowUIDs, localSet)
		for start := 0; start < len(missingUIDs); start += fetchBatchSize {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			end := start + fetchBatchSize
			if end > len(missingUIDs) {
				end = len(missingUIDs)
			}
			insertedBatch, resolvedUIDs, batchMaxUID, minFailedUID, bErr := w.fetchAndPersistBatch(ctx, client, rawConn, acc, sentMailbox, missingUIDs[start:end], true)
			for _, u := range resolvedUIDs {
				localSet[u] = struct{}{}
			}
			if minFailedUID > 0 {
				hadSkippedFailure = true
			}
			if batchMaxUID > curLastUID {
				_ = w.store.UpdateFolderCursor(acc.ID, sentMailbox, sentData.UIDValidity, batchMaxUID)
				curLastUID = batchMaxUID
			}
			totalInserted += len(insertedBatch)
			if bErr != nil {
				return nil, bErr
			}
		}

		nextHigh, hasMore := nextHistoryWindowHigh(windowLow, windowHigh, uidWindowOverlap)
		if !hasMore {
			break
		}
		windowHigh = nextHigh
	}

	if !hadSkippedFailure {
		_ = w.store.SetFolderFullSyncDone(acc.ID, sentMailbox, true)
	}
	if totalInserted > 0 {
		w.broadcastAccountUpdate()
	}
	return reselectInbox()
}
