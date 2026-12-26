//go:build !lite

package mail

import (
	"context"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"net"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

type sentAppendOp struct {
	localMsgID int64
	messageID  string
	rawMIME    []byte
	sentAt     time.Time
	tries      int
}

func (w *AccountWorker) enqueueSentAppend(op sentAppendOp) {
	if len(op.rawMIME) == 0 {
		return
	}
	w.mu.Lock()
	w.sentAppendOps = append(w.sentAppendOps, op)
	w.lastHotAt = time.Now()
	w.mu.Unlock()
	select {
	case w.wakeupCh <- struct{}{}:
	default:
	}
}

func (w *AccountWorker) drainSentAppendOps() []sentAppendOp {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.sentAppendOps) == 0 {
		return nil
	}
	ops := w.sentAppendOps
	w.sentAppendOps = nil
	return ops
}

func (w *AccountWorker) prependSentAppendOps(ops []sentAppendOp) {
	if len(ops) == 0 {
		return
	}
	w.mu.Lock()
	merged := make([]sentAppendOp, 0, len(ops)+len(w.sentAppendOps))
	merged = append(merged, ops...)
	merged = append(merged, w.sentAppendOps...)
	w.sentAppendOps = merged
	w.mu.Unlock()
}

func (w *AccountWorker) hasPendingSentAppends() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.sentAppendOps) > 0
}

func isAlwaysAutoSavedSMTP(acc *store.Account, smtpHost string) bool {
	h := strings.ToLower(strings.TrimSpace(smtpHost))
	if h == "smtp.gmail.com" {
		return true
	}
	if acc != nil && strings.EqualFold(strings.TrimSpace(acc.Provider), "gmail") && strings.Contains(h, "gmail") {
		return true
	}
	return false
}

func needsDeferredRemoteSaveCheck(acc *store.Account, smtpHost string) bool {
	h := strings.ToLower(strings.TrimSpace(smtpHost))
	if h == "localhost" || h == "127.0.0.1" || h == "::1" {
		return false
	}
	if strings.Contains(h, "qq.com") || strings.Contains(h, "outlook.com") || strings.Contains(h, "office365.com") {
		return true
	}
	if acc == nil {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(acc.Provider)) {
	case "qq", "exmail_qq", "outlook":
		return true
	default:
		return false
	}
}

func isAlreadySavedByServerError(err error) bool {
	if err == nil {
		return false
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "saved by smtp") ||
		strings.Contains(lower, "already saved") ||
		strings.Contains(lower, "alreadyexists") ||
		strings.Contains(lower, "already exists") ||
		strings.Contains(lower, "duplicate")
}

func appendMessageToMailbox(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	sentMailbox string,
	rawMIME []byte,
	sentAt time.Time,
) (*imap.AppendData, error) {
	if sentAt.IsZero() {
		sentAt = time.Now()
	}
	var data *imap.AppendData
	err := runWithConnTimeout(ctx, rawConn, 35*time.Second, func() error {
		cmd := client.Append(sentMailbox, int64(len(rawMIME)), &imap.AppendOptions{
			Flags: []imap.Flag{imap.FlagSeen},
			Time:  sentAt,
		})
		if _, wErr := cmd.Write(rawMIME); wErr != nil {
			_ = cmd.Close()
			return wErr
		}
		if cErr := cmd.Close(); cErr != nil {
			return cErr
		}
		var waitErr error
		data, waitErr = cmd.Wait()
		return waitErr
	})
	return data, err
}

func remoteMailboxHasMessageID(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	messageID string,
) bool {
	cleanID := store.NormalizeMessageID(messageID)
	if cleanID == "" {
		return false
	}
	var searchData *imap.SearchData
	err := runWithConnTimeout(ctx, rawConn, 10*time.Second, func() error {
		var e error
		searchData, e = client.UIDSearch(&imap.SearchCriteria{
			Header: []imap.SearchCriteriaHeaderField{
				{Key: "Message-ID", Value: cleanID},
			},
		}, nil).Wait()
		return e
	})
	if err != nil || searchData == nil {
		return false
	}
	return len(searchData.AllUIDs()) > 0
}

// enqueueOrRunSentAppend 在 SMTP 投递并写入本地数据库后，将已发邮件幂等同步至远端 IMAP「已发送」文件夹
func (m *Manager) enqueueOrRunSentAppend(
	acc *store.Account,
	localMsgID int64,
	messageID string,
	rawMIME []byte,
	sentAt time.Time,
	smtpHost string,
) {
	if acc == nil || len(rawMIME) == 0 {
		return
	}
	// Gmail SMTP 服务端 100% 自动将发出邮件归入 [Gmail]/Sent Mail，直接唤醒常驻协程增量对齐远端 UID 即可
	if isAlwaysAutoSavedSMTP(acc, smtpHost) {
		m.TriggerSync(acc.ID)
		return
	}

	op := sentAppendOp{
		localMsgID: localMsgID,
		messageID:  store.NormalizeMessageID(messageID),
		rawMIME:    append([]byte(nil), rawMIME...),
		sentAt:     sentAt,
	}

	deferCheck := needsDeferredRemoteSaveCheck(acc, smtpHost)

	m.mu.RLock()
	if m.stopped || m.ctx.Err() != nil {
		m.mu.RUnlock()
		return
	}
	wk := m.workers[acc.ID]
	if wk != nil && !deferCheck {
		m.mu.RUnlock()
		wk.enqueueSentAppend(op)
		return
	}
	// 在持 m.mu.RLock() 临界区内完成 bgWG.Add(1)，与 Manager.Stop() 的 m.mu.Lock() -> m.bgWG.Wait() 建立严格内存屏障
	m.bgWG.Add(1)
	parentCtx := m.ctx
	m.mu.RUnlock()

	if wk != nil {
		accountID, delayedOp := acc.ID, op
		obs.Go(nil, "smtp_sent_append_delayed", func() {
			defer m.bgWG.Done()
			timer := time.NewTimer(2500 * time.Millisecond)
			defer timer.Stop()
			select {
			case <-parentCtx.Done():
				return
			case <-timer.C:
			}
			m.mu.RLock()
			curWk := m.workers[accountID]
			isStopped := m.stopped || m.ctx.Err() != nil
			m.mu.RUnlock()
			if isStopped {
				return
			}
			if curWk != nil {
				curWk.enqueueSentAppend(delayedOp)
			} else if latestAcc, err := m.store.GetAccount(accountID); err == nil {
				m.appendSentViaShortConn(parentCtx, latestAcc, delayedOp)
			}
		})
		return
	}

	// 账号当前未启用常驻监听协程时，通过独立后台短连接回写远端已发送文件夹
	accCopy := *acc
	delay := time.Duration(0)
	if deferCheck {
		delay = 2500 * time.Millisecond
	}
	obs.Go(nil, "smtp_sent_append_short_conn", func() {
		defer m.bgWG.Done()
		if delay > 0 {
			timer := time.NewTimer(delay)
			defer timer.Stop()
			select {
			case <-parentCtx.Done():
				return
			case <-timer.C:
			}
		}
		if parentCtx.Err() != nil {
			return
		}
		m.appendSentViaShortConn(parentCtx, &accCopy, op)
	})
}

// flushSentAppendOps 复用常驻 IMAP 连接先增量查重远端 Sent，确认服务端未自动代存后再执行 APPEND \Seen 并原地绑定真实 UID
func (w *AccountWorker) flushSentAppendOps(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	acc *store.Account,
	sentMailbox string,
) (*imap.SelectData, string, error) {
	ops := w.drainSentAppendOps()
	if len(ops) == 0 {
		return nil, sentMailbox, nil
	}

	if strings.TrimSpace(sentMailbox) == "" && !w.shouldSkipSpamList() {
		_, discoveredSent, dErr := w.discoverSpecialMailboxes(ctx, client, rawConn, acc)
		if dErr != nil {
			var retryOps []sentAppendOp
			for _, op := range ops {
				if op.tries < 2 {
					op.tries++
					retryOps = append(retryOps, op)
				}
			}
			w.prependSentAppendOps(retryOps)
			return nil, sentMailbox, dErr
		}
		sentMailbox = discoveredSent
	}
	if strings.TrimSpace(sentMailbox) == "" {
		return nil, "", nil
	}

	// 1. 先做一次轻量 Sent 增量同步：若服务端（如开启自动保存的 QQ 邮箱 / Outlook）已自动代存该邮件，
	// SaveMessage 会通过 Message-ID 原地升级将本地负数 UID 记录绑定上 remote_uid > 0
	if sErr := w.syncSentFolderKeepSelected(ctx, client, rawConn, acc, sentMailbox); sErr != nil {
		if errors.Is(sErr, errRetryWithoutBodyStructure) || isClientClosed(client) || ctx.Err() != nil {
			var retryOps []sentAppendOp
			for _, op := range ops {
				if op.tries < 2 {
					op.tries++
					retryOps = append(retryOps, op)
				}
			}
			w.prependSentAppendOps(retryOps)
			return nil, sentMailbox, sErr
		}
	}

	needPostSync := false
	for idx, op := range ops {
		if ctx.Err() != nil {
			w.prependSentAppendOps(ops[idx:])
			return nil, sentMailbox, ctx.Err()
		}
		if op.localMsgID > 0 && w.store.IsMessageBoundToRemoteUID(op.localMsgID) {
			continue
		}
		if op.messageID != "" && w.store.HasRemoteOutboundByMessageID(acc.ID, op.messageID) {
			continue
		}
		if op.messageID != "" && remoteMailboxHasMessageID(ctx, client, rawConn, op.messageID) {
			needPostSync = true
			continue
		}

		appendData, aErr := appendMessageToMailbox(ctx, client, rawConn, sentMailbox, op.rawMIME, op.sentAt)
		if aErr != nil {
			if isAlreadySavedByServerError(aErr) {
				needPostSync = true
				continue
			}
			slog.Warn("worker_append_sent_mailbox_failed", "account_id", acc.ID, "account", obs.MaskEmail(acc.Email), "mailbox", sentMailbox, "err", aErr)
			if isClientClosed(client) || ctx.Err() != nil {
				var retryOps []sentAppendOp
				if op.tries < 2 {
					op.tries++
					retryOps = append(retryOps, op)
				}
				for _, rem := range ops[idx+1:] {
					if rem.tries < 2 {
						rem.tries++
						retryOps = append(retryOps, rem)
					}
				}
				w.prependSentAppendOps(retryOps)
				return nil, sentMailbox, aErr
			}
			continue
		}

		if appendData != nil && appendData.UID > 0 && op.localMsgID > 0 {
			_ = w.store.BindOutboundRemoteUID(op.localMsgID, sentMailbox, uint32(appendData.UID))
		}
		needPostSync = true
	}

	if needPostSync {
		if sErr := w.syncSentFolderKeepSelected(ctx, client, rawConn, acc, sentMailbox); sErr != nil {
			if errors.Is(sErr, errRetryWithoutBodyStructure) || isClientClosed(client) || ctx.Err() != nil {
				return nil, sentMailbox, sErr
			}
		}
	}

	var inboxData *imap.SelectData
	if err := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
		var e error
		inboxData, e = client.Select("INBOX", nil).Wait()
		return e
	}); err != nil {
		return nil, sentMailbox, fmt.Errorf("回写已发送后恢复选中收件箱 INBOX 失败: %w", err)
	}
	return inboxData, sentMailbox, nil
}

func (m *Manager) appendSentViaShortConn(parentCtx context.Context, acc *store.Account, op sentAppendOp) {
	if acc == nil || strings.TrimSpace(acc.IMAPHost) == "" {
		return
	}
	if op.localMsgID > 0 && m.store.IsMessageBoundToRemoteUID(op.localMsgID) {
		return
	}
	if op.messageID != "" && m.store.HasRemoteOutboundByMessageID(acc.ID, op.messageID) {
		return
	}
	ctx, cancel := context.WithTimeout(parentCtx, 35*time.Second)
	defer cancel()

	var pwd, oauthToken string
	var err error
	if acc.AuthType == store.AuthTypeOAuth2 {
		oauthToken, _, err = m.GetValidOAuthAccessToken(ctx, acc, false)
	} else {
		pwd, err = m.store.DecryptAccountPassword(acc)
	}
	if err != nil {
		return
	}
	settings, _ := m.store.GetSettings()
	proxyUsed := ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy)

	dialAndAuth := func(token string) (*imapclient.Client, net.Conn, error) {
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

	client, rawConn, err := dialAndAuth(oauthToken)
	if err != nil && acc.AuthType == store.AuthTypeOAuth2 && ctx.Err() == nil && isLikelyOAuthIMAPRejection(err) {
		if freshTok, _, fErr := m.GetValidOAuthAccessToken(ctx, acc, true); fErr == nil && freshTok != "" {
			client, rawConn, err = dialAndAuth(freshTok)
		}
	}
	if err != nil {
		return
	}
	defer func() {
		_ = rawConn.SetDeadline(time.Now().Add(2 * time.Second))
		_ = client.Close()
	}()
	if NeedsNeteaseID(acc.Provider, acc.IMAPHost) {
		_ = sendClientID(ctx, client, rawConn)
	}

	_, sentMailbox, err := discoverSpecialMailboxesOnClient(ctx, client, rawConn, acc, nil)
	if err != nil || strings.TrimSpace(sentMailbox) == "" {
		return
	}

	// 选中只读检查是否已由服务端代存
	if selErr := runWithConnTimeout(ctx, rawConn, 12*time.Second, func() error {
		_, e := client.Select(sentMailbox, &imap.SelectOptions{ReadOnly: true}).Wait()
		return e
	}); selErr == nil {
		if op.messageID != "" && remoteMailboxHasMessageID(ctx, client, rawConn, op.messageID) {
			return
		}
	}

	appendData, aErr := appendMessageToMailbox(ctx, client, rawConn, sentMailbox, op.rawMIME, op.sentAt)
	if aErr != nil {
		if !isAlreadySavedByServerError(aErr) {
			log.Printf("[smtp-append:%s] 短连接同步已发送文件夹 (%s) 失败: %v", acc.Email, sentMailbox, aErr)
		}
		return
	}
	if appendData != nil && appendData.UID > 0 && op.localMsgID > 0 {
		_ = m.store.BindOutboundRemoteUID(op.localMsgID, sentMailbox, uint32(appendData.UID))
	}
}
