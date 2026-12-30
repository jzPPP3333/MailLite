//go:build !lite

package mail

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/minio/sio"

	"mailbox-hub/internal/store"
)

const (
	defaultOutboxUndoWindowSec = 5
	maxOutboxScheduleAhead     = 365 * 24 * time.Hour
	outboxStagingSubdir        = "outbox_staging"
)

// EnqueueOutboxInput 是 POST /api/outbox 的入队参数（兼容 SendMailInput 全部字段）
type EnqueueOutboxInput struct {
	SendMailInput
	UndoWindowSec *int   `json:"undo_window_sec,omitempty"`
	DeliverAt     string `json:"deliver_at,omitempty"`
}

func (m *Manager) outboxStagingDir() string {
	if strings.TrimSpace(m.attachmentsDir) == "" {
		return ""
	}
	return filepath.Join(m.attachmentsDir, outboxStagingSubdir)
}

func newOutboxSIOConfig(key []byte) sio.Config {
	return sio.Config{
		MinVersion: sio.Version20,
		MaxVersion: sio.Version20,
		Key:        key,
	}
}

type sioDecryptReadCloser struct {
	r   io.Reader
	f   *os.File
	key []byte
}

func (c *sioDecryptReadCloser) Read(p []byte) (int, error) {
	return c.r.Read(p)
}

func (c *sioDecryptReadCloser) Close() error {
	var err error
	if c.f != nil {
		err = c.f.Close()
	}
	clear(c.key)
	return err
}

type sioDecryptCloser struct {
	f   *os.File
	key []byte
}

func (c *sioDecryptCloser) Close() error {
	var err error
	if c.f != nil {
		err = c.f.Close()
	}
	clear(c.key)
	return err
}

func (m *Manager) removeOutboxFiles(paths []string) {
	stagingDir := m.outboxStagingDir()
	if stagingDir == "" {
		return
	}
	for _, p := range paths {
		if strings.TrimSpace(p) == "" || !isPathWithinDir(p, stagingDir) {
			continue
		}
		_ = os.Remove(p)
	}
}

func (m *Manager) resolveOutboxDeliverAt(now time.Time, in EnqueueOutboxInput) (time.Time, error) {
	nowUTC := now.UTC()
	if raw := strings.TrimSpace(in.DeliverAt); raw != "" {
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			parsed, err = time.Parse(time.RFC3339, raw)
		}
		if err != nil {
			return time.Time{}, errors.New("定时发送时间格式无效（需要 RFC3339）")
		}
		if parsed.After(nowUTC.Add(maxOutboxScheduleAhead)) {
			return time.Time{}, errors.New("定时发送时间最远不能超过 365 天后")
		}
		if parsed.Before(nowUTC) {
			parsed = nowUTC
		}
		return parsed.UTC(), nil
	}
	windowSec := defaultOutboxUndoWindowSec
	if in.UndoWindowSec != nil {
		windowSec = *in.UndoWindowSec
	}
	if windowSec < 0 {
		windowSec = 0
	}
	window := time.Duration(windowSec) * time.Second
	if window > maxOutboxScheduleAhead {
		return time.Time{}, errors.New("撤销延迟窗口最远不能超过 365 天")
	}
	return nowUTC.Add(window), nil
}

// writeEncryptedStagingFile 将 src 以 DARE 2.0 64KB 分块 AEAD 流式加密写入 .enc 文件，严禁整块读入内存
func writeEncryptedStagingFile(path string, src io.Reader, maxPlainBytes int64, subKey []byte) (int64, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return 0, fmt.Errorf("创建待发附件暂存目录失败: %w", err)
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, fmt.Errorf("创建待发附件暂存文件失败: %w", err)
	}
	// sio.EncryptWriter 的 Close 会关闭底层 io.Closer，这里仅暴露 Write 由本函数统一管理文件关闭顺序
	encWriter, err := sio.EncryptWriter(struct{ io.Writer }{f}, newOutboxSIOConfig(subKey))
	if err != nil {
		_ = f.Close()
		_ = os.Remove(path)
		return 0, fmt.Errorf("初始化流式加密写入器失败: %w", err)
	}
	n, copyErr := io.Copy(encWriter, io.LimitReader(src, maxPlainBytes+1))
	closeEncErr := encWriter.Close()
	closeFileErr := f.Close()
	if copyErr != nil {
		_ = os.Remove(path)
		return 0, fmt.Errorf("流式加密附件失败: %w", copyErr)
	}
	if closeEncErr != nil {
		_ = os.Remove(path)
		return 0, fmt.Errorf("完成流式加密附件失败: %w", closeEncErr)
	}
	if closeFileErr != nil {
		_ = os.Remove(path)
		return 0, fmt.Errorf("关闭待发附件暂存文件失败: %w", closeFileErr)
	}
	if n > maxPlainBytes {
		_ = os.Remove(path)
		return 0, errors.New("邮件附件大小超过 20MB 限制")
	}
	return n, nil
}

// EnqueueOutbox 同步校验并发信参数，将信封加密入库、附件流式加密暂存后原子激活为 pending
func (m *Manager) EnqueueOutbox(ctx context.Context, in EnqueueOutboxInput) (*store.OutboxItemSummary, error) {
	if in.AccountID <= 0 {
		return nil, errors.New("请选择发件邮箱账号")
	}
	toList, err := ParseRecipientAddresses(in.To)
	if err != nil || len(toList) == 0 {
		return nil, errors.New("请输入有效的收件人邮箱地址")
	}
	if _, err := ParseRecipientAddresses(in.Cc); err != nil {
		return nil, errors.New("请输入有效的抄送 (Cc) 邮箱地址")
	}
	if _, err := ParseRecipientAddresses(in.Bcc); err != nil {
		return nil, errors.New("请输入有效的密送 (Bcc) 邮箱地址")
	}
	acc, err := m.store.GetAccount(in.AccountID)
	if err != nil {
		return nil, err
	}
	resolvedIdentity, err := ResolveOutboundIdentity(acc, in.SendMailInput)
	if err != nil {
		return nil, err
	}

	var forwardOrig *store.MessageDetail
	if in.ForwardFromMsgID > 0 {
		forwardOrig, err = m.store.GetMessage(in.ForwardFromMsgID)
		if err != nil {
			return nil, fmt.Errorf("读取待转发原邮件失败: %w", err)
		}
	}

	if len(in.Attachments) > maxOutgoingAttachmentCount {
		return nil, fmt.Errorf("单封邮件最多允许添加 %d 个附件", maxOutgoingAttachmentCount)
	}
	seenFilenames := make(map[string]bool)
	for idx, att := range in.Attachments {
		fn := cleanMIMEHeaderValue(sanitizeFilename(att.Filename))
		if fn == "" {
			fn = fmt.Sprintf("file_%d.bin", idx+1)
		}
		seenFilenames[strings.ToLower(fn)] = true
	}
	type forwardAttachmentPlan struct {
		origIdx int
		att     store.Attachment
		fn      string
	}
	var forwardPlans []forwardAttachmentPlan
	if forwardOrig != nil {
		for idx, origAtt := range forwardOrig.Attachments {
			if origAtt.IsInline {
				continue
			}
			fn := cleanMIMEHeaderValue(sanitizeFilename(origAtt.Filename))
			if fn == "" {
				fn = fmt.Sprintf("forwarded_%d.bin", idx+1)
			}
			if seenFilenames[strings.ToLower(fn)] {
				continue
			}
			if len(in.Attachments)+len(forwardPlans) >= maxOutgoingAttachmentCount {
				return nil, fmt.Errorf("单封邮件最多允许添加 %d 个附件", maxOutgoingAttachmentCount)
			}
			if origAtt.Size > maxOutgoingAttachmentBytes {
				return nil, errors.New("邮件附件总大小超过 20MB 限制")
			}
			seenFilenames[strings.ToLower(fn)] = true
			forwardPlans = append(forwardPlans, forwardAttachmentPlan{origIdx: idx, att: origAtt, fn: fn})
		}
	}

	bodyText := strings.TrimSpace(in.TextBody)
	subject := strings.TrimSpace(in.Subject)
	totalAttCount := len(in.Attachments) + len(forwardPlans)
	if subject == "" && bodyText == "" && totalAttCount == 0 && in.ForwardFromMsgID <= 0 && in.ReplyToMsgID <= 0 {
		return nil, errors.New("请填写邮件主题")
	}
	if subject == "" && in.ReplyToMsgID > 0 {
		if orig, gErr := m.store.GetMessage(in.ReplyToMsgID); gErr == nil && orig != nil && strings.TrimSpace(orig.Subject) != "" {
			if strings.HasPrefix(strings.ToLower(orig.Subject), "re:") {
				subject = orig.Subject
			} else {
				subject = "Re: " + orig.Subject
			}
		}
	}
	if subject == "" && forwardOrig != nil && strings.TrimSpace(forwardOrig.Subject) != "" {
		lowerOrigSubj := strings.ToLower(strings.TrimSpace(forwardOrig.Subject))
		if strings.HasPrefix(lowerOrigSubj, "fwd:") || strings.HasPrefix(lowerOrigSubj, "fw:") {
			subject = forwardOrig.Subject
		} else {
			subject = "Fwd: " + forwardOrig.Subject
		}
	}
	if subject == "" && bodyText == "" && totalAttCount == 0 {
		return nil, errors.New("请填写邮件主题")
	}
	if subject == "" {
		runes := []rune(strings.ReplaceAll(bodyText, "\n", " "))
		if len(runes) > 28 {
			subject = string(runes[:28]) + "…"
		} else if len(runes) > 0 {
			subject = string(runes)
		} else {
			subject = "来自 TeleMail 的消息"
		}
	}

	now := time.Now().UTC()
	deliverAt, err := m.resolveOutboxDeliverAt(now, in)
	if err != nil {
		return nil, err
	}

	stagingDir := m.outboxStagingDir()
	if stagingDir == "" {
		return nil, errors.New("附件暂存目录尚未配置")
	}
	if err := os.MkdirAll(stagingDir, 0o700); err != nil {
		return nil, fmt.Errorf("创建待发附件暂存目录失败: %w", err)
	}
	// 运行期顺带清理超过 10 分钟仍停留在 staging 的半成品记录及其暂存附件密文（如请求中途进程异常）
	m.purgeStaleStagingOutbox(10 * time.Minute)

	// 入队时固化解析后的发件人快照（含默认身份/主邮箱），不持久化可变的 IdentityID；
	// 避免身份后续被修改或删除时造成发件人漂移或定时投递失败。
	envelope := store.OutboxEnvelope{
		AccountID:        in.AccountID,
		FromEmail:        resolvedIdentity.Email,
		FromName:         resolvedIdentity.DisplayName,
		ReplyTo:          resolvedIdentity.ReplyTo,
		ExcludeSelf:      in.ExcludeSelf,
		To:               in.To,
		Cc:               in.Cc,
		Bcc:              in.Bcc,
		Subject:          subject,
		TextBody:         in.TextBody,
		ReplyToMsgID:     in.ReplyToMsgID,
		ForwardFromMsgID: in.ForwardFromMsgID,
	}
	queueID, _, err := m.store.CreateStagingOutboxItem(in.AccountID, deliverAt, envelope)
	if err != nil {
		return nil, err
	}

	subKey := m.store.DeriveOutboxAttachmentKey(in.AccountID, queueID)
	defer clear(subKey)

	var writtenPaths []string
	var metas []store.OutboxAttachmentMeta
	rollback := func() {
		m.removeOutboxFiles(writtenPaths)
		_ = m.store.DeleteOutboxItem(queueID)
	}

	var totalPlain int64
	for idx, att := range in.Attachments {
		b64 := strings.TrimSpace(att.DataBase64)
		if comma := strings.IndexByte(b64, ','); comma >= 0 && strings.Contains(b64[:comma], "base64") {
			b64 = b64[comma+1:]
		}
		remaining := int64(maxOutgoingAttachmentBytes) - totalPlain
		if remaining <= 0 {
			rollback()
			return nil, errors.New("邮件附件总大小超过 20MB 限制")
		}
		fileLimit := remaining
		if fileLimit > maxOutgoingAttachmentBytes {
			fileLimit = maxOutgoingAttachmentBytes
		}
		stagingPath := filepath.Join(stagingDir, fmt.Sprintf("q_%d_%d.enc", queueID, idx))
		b64Reader := base64.NewDecoder(base64.StdEncoding, strings.NewReader(b64))
		plainSize, wErr := writeEncryptedStagingFile(stagingPath, b64Reader, fileLimit, subKey)
		if wErr != nil {
			rollback()
			if strings.Contains(wErr.Error(), "20MB") {
				if len(in.Attachments) > 0 && fileLimit == maxOutgoingAttachmentBytes && totalPlain > 0 {
					return nil, errors.New("邮件附件总大小超过 20MB 限制")
				}
				return nil, fmt.Errorf("附件 %q 超过 20MB 限制: %w", att.Filename, wErr)
			}
			return nil, fmt.Errorf("解析附件 %q 失败: %w", att.Filename, wErr)
		}
		writtenPaths = append(writtenPaths, stagingPath)
		totalPlain += plainSize
		fn := cleanMIMEHeaderValue(sanitizeFilename(att.Filename))
		if fn == "" {
			fn = fmt.Sprintf("file_%d.bin", idx+1)
		}
		metas = append(metas, store.OutboxAttachmentMeta{
			Index:       idx,
			Filename:    fn,
			ContentType: sanitizeAttachmentContentType(att.ContentType),
			PlainSize:   plainSize,
			StagingPath: stagingPath,
		})
	}

	for _, plan := range forwardPlans {
		remaining := int64(maxOutgoingAttachmentBytes) - totalPlain
		if remaining <= 0 {
			rollback()
			return nil, errors.New("邮件附件总大小超过 20MB 限制")
		}
		attCopy := plan.att
		localPath, fErr := m.FetchAttachmentOnDemand(ctx, &attCopy)
		if fErr != nil {
			rollback()
			return nil, fmt.Errorf("读取转发原信附件 %q 失败: %w", plan.fn, fErr)
		}
		srcFile, oErr := os.Open(localPath)
		if oErr != nil {
			rollback()
			return nil, fmt.Errorf("读取转发原信附件 %q 本地文件失败: %w", plan.fn, oErr)
		}
		info, sErr := srcFile.Stat()
		if sErr != nil {
			_ = srcFile.Close()
			rollback()
			return nil, fmt.Errorf("读取转发原信附件 %q 本地文件信息失败: %w", plan.fn, sErr)
		}
		if info.Size() > remaining {
			_ = srcFile.Close()
			rollback()
			return nil, errors.New("邮件附件总大小超过 20MB 限制")
		}
		idx := len(metas)
		stagingPath := filepath.Join(stagingDir, fmt.Sprintf("q_%d_%d.enc", queueID, idx))
		plainSize, wErr := writeEncryptedStagingFile(stagingPath, srcFile, remaining, subKey)
		_ = srcFile.Close()
		if wErr != nil {
			rollback()
			return nil, fmt.Errorf("流式加密转发原信附件 %q 失败: %w", plan.fn, wErr)
		}
		writtenPaths = append(writtenPaths, stagingPath)
		totalPlain += plainSize
		metas = append(metas, store.OutboxAttachmentMeta{
			Index:       idx,
			Filename:    plan.fn,
			ContentType: sanitizeAttachmentContentType(plan.att.ContentType),
			PlainSize:   plainSize,
			StagingPath: stagingPath,
		})
	}

	if err := m.store.ActivateOutboxItem(queueID, deliverAt, metas); err != nil {
		rollback()
		return nil, err
	}

	summary, err := m.store.GetOutboxItemSummary(queueID)
	if err != nil {
		return nil, err
	}
	m.hub.Broadcast("outbox_updated", *summary)
	m.ensureOutboxWorkerStarted()
	m.WakeupOutboxWorker()
	return summary, nil
}

func (m *Manager) openOutboxAttachmentDecryptReader(accountID, queueID int64, meta store.OutboxAttachmentMeta) (io.ReadCloser, error) {
	stagingDir := m.outboxStagingDir()
	if stagingDir == "" || !isPathWithinDir(meta.StagingPath, stagingDir) {
		return nil, errors.New("待发附件暂存路径非法")
	}
	f, err := os.Open(meta.StagingPath)
	if err != nil {
		return nil, fmt.Errorf("打开待发附件暂存文件失败: %w", err)
	}
	key := m.store.DeriveOutboxAttachmentKey(accountID, queueID)
	decReader, err := sio.DecryptReader(f, newOutboxSIOConfig(key))
	if err != nil {
		_ = f.Close()
		clear(key)
		return nil, fmt.Errorf("初始化解密读取器失败: %w", err)
	}
	return &sioDecryptReadCloser{r: decReader, f: f, key: key}, nil
}

func (m *Manager) openOutboxAttachmentDecryptReaderAt(accountID, queueID int64, meta store.OutboxAttachmentMeta) (io.ReaderAt, io.Closer, int64, error) {
	stagingDir := m.outboxStagingDir()
	if stagingDir == "" || !isPathWithinDir(meta.StagingPath, stagingDir) {
		return nil, nil, 0, errors.New("待发附件暂存路径非法")
	}
	f, err := os.Open(meta.StagingPath)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("打开待发附件暂存文件失败: %w", err)
	}
	key := m.store.DeriveOutboxAttachmentKey(accountID, queueID)
	decAt, err := sio.DecryptReaderAt(f, newOutboxSIOConfig(key))
	if err != nil {
		_ = f.Close()
		clear(key)
		return nil, nil, 0, fmt.Errorf("初始化解密随机读取器失败: %w", err)
	}
	return decAt, &sioDecryptCloser{f: f, key: key}, meta.PlainSize, nil
}

// deliverOutboxItem 解密信封与流式附件，复用 SMTP / Graph 投递核心完成发送并落库
func (m *Manager) deliverOutboxItem(ctx context.Context, item *store.OutboxItem) error {
	env := item.Envelope
	in := SendMailInput{
		AccountID:        item.AccountID,
		FromEmail:        env.FromEmail,
		FromName:         env.FromName,
		ReplyTo:          env.ReplyTo,
		ExcludeSelf:      env.ExcludeSelf,
		To:               env.To,
		Cc:               env.Cc,
		Bcc:              env.Bcc,
		Subject:          env.Subject,
		TextBody:         env.TextBody,
		ReplyToMsgID:     env.ReplyToMsgID,
		ForwardFromMsgID: env.ForwardFromMsgID,
	}
	prepared := make([]smtpAttachment, 0, len(item.Attachments))
	for _, meta := range item.Attachments {
		metaCopy := meta
		prepared = append(prepared, smtpAttachment{
			filename:    metaCopy.Filename,
			contentType: metaCopy.ContentType,
			size:        metaCopy.PlainSize,
			openReader: func() (io.ReadCloser, error) {
				return m.openOutboxAttachmentDecryptReader(item.AccountID, item.ID, metaCopy)
			},
			openReaderAt: func() (io.ReaderAt, io.Closer, int64, error) {
				return m.openOutboxAttachmentDecryptReaderAt(item.AccountID, item.ID, metaCopy)
			},
		})
	}

	fail := func(cause error) error {
		msg := SanitizeSensitiveError(cause)
		m.removeOutboxFiles(outboxMetaPaths(item.Attachments))
		_ = m.store.MarkOutboxItemFailed(item.ID, msg)
		sum := store.OutboxItemSummaryFromItem(item)
		sum.Status = "failed"
		sum.LastError = msg
		sum.Error = msg
		m.hub.Broadcast("outbox_updated", sum)
		return cause
	}

	// 定时待发投递时使用入队固化的发件人快照，不再按可变 IdentityID 重新解析；
	// 旧版仅记录 IdentityID 的存量待发项保持兼容回退。
	var frozenIdentity *ResolvedOutboundIdentity
	if strings.TrimSpace(env.FromEmail) != "" {
		var fErr error
		frozenIdentity, fErr = ResolveFrozenOutboundIdentity(env.FromEmail, env.FromName, env.ReplyTo)
		if fErr != nil {
			return fail(fErr)
		}
		in.IdentityID = 0
		in.FromEmail = frozenIdentity.Email
		in.FromName = frozenIdentity.DisplayName
		in.ReplyTo = frozenIdentity.ReplyTo
	} else {
		in.IdentityID = env.IdentityID
	}

	p, err := m.prepareOutgoingMail(ctx, in, prepared, true, frozenIdentity)
	if err != nil {
		return fail(err)
	}
	summary, err := m.dispatchPreparedMail(ctx, p, in)
	if err != nil {
		return fail(err)
	}
	m.removeOutboxFiles(outboxMetaPaths(item.Attachments))
	if err := m.store.MarkOutboxItemSent(item.ID, summary.ID); err != nil {
		return err
	}
	sum := store.OutboxItemSummaryFromItem(item)
	sum.Status = "sent"
	sum.SentMessageID = summary.ID
	sum.LastError = ""
	sum.Error = ""
	m.hub.Broadcast("outbox_updated", sum)
	return nil
}

func outboxMetaPaths(metas []store.OutboxAttachmentMeta) []string {
	out := make([]string, 0, len(metas))
	for _, meta := range metas {
		if strings.TrimSpace(meta.StagingPath) != "" {
			out = append(out, meta.StagingPath)
		}
	}
	return out
}

func (m *Manager) removeOutboxStagingFilesForID(queueID int64) {
	stagingDir := m.outboxStagingDir()
	if stagingDir == "" {
		return
	}
	matches, err := filepath.Glob(filepath.Join(stagingDir, fmt.Sprintf("q_%d_*.enc", queueID)))
	if err == nil {
		m.removeOutboxFiles(matches)
	}
}

// CancelOutbox 原子撤回 pending 队列项并立即清理暂存密文；若已进入 sending/sent 则如实返回当前状态
func (m *Manager) CancelOutbox(id int64) (canceled bool, currentStatus string, err error) {
	canceled, status, item, err := m.store.CancelOutboxItem(id)
	if err != nil {
		return false, "", err
	}
	if canceled && item != nil {
		m.removeOutboxFiles(outboxMetaPaths(item.Attachments))
		m.removeOutboxStagingFilesForID(item.ID)
		sum := store.OutboxItemSummaryFromItem(item)
		sum.Status = "canceled"
		m.hub.Broadcast("outbox_updated", sum)
	}
	return canceled, status, nil
}
