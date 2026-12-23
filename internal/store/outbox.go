package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

const maxOutboxEnvelopeBytes = 256 * 1024

// ErrOutboxNotFound 表示待发队列中不存在指定记录
var ErrOutboxNotFound = errors.New("待发邮件不存在")

// OutboxEnvelope 是加密存入 outbox_queue.encrypted_envelope 的待发邮件明文信封
type OutboxEnvelope struct {
	AccountID int64 `json:"account_id"`
	// IdentityID 仅用于兼容旧版待发记录；新入队记录统一固化 FromEmail/FromName/ReplyTo 快照。
	IdentityID       int64  `json:"identity_id,omitempty"`
	FromEmail        string `json:"from_email,omitempty"`
	FromName         string `json:"from_name,omitempty"`
	ReplyTo          string `json:"reply_to,omitempty"`
	ExcludeSelf      bool   `json:"exclude_self,omitempty"`
	To               string `json:"to"`
	Cc               string `json:"cc"`
	Bcc              string `json:"bcc"`
	Subject          string `json:"subject"`
	TextBody         string `json:"text_body"`
	ReplyToMsgID     int64  `json:"reply_to_msg_id"`
	ForwardFromMsgID int64  `json:"forward_from_msg_id"`
}

// OutboxAttachmentMeta 描述暂存加密附件（明文永不入库，仅保存元数据与密文路径）
type OutboxAttachmentMeta struct {
	Index       int    `json:"index"`
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	PlainSize   int64  `json:"plain_size"`
	StagingPath string `json:"staging_path"`
}

// OutboxItem 表示一条已解密的待发队列记录（仅供内部投递引擎使用）
type OutboxItem struct {
	ID            int64
	AccountID     int64
	Status        string
	DeliverAt     time.Time
	Envelope      OutboxEnvelope
	Attachments   []OutboxAttachmentMeta
	SentMessageID int64
	LastError     string
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// OutboxItemSummary 是对外暴露的待发队列摘要（不包含正文与密文）
type OutboxItemSummary struct {
	ID              int64     `json:"id"`
	AccountID       int64     `json:"account_id"`
	Status          string    `json:"status"`
	DeliverAt       time.Time `json:"deliver_at"`
	FromEmail       string    `json:"from_email"`
	To              string    `json:"to"`
	Cc              string    `json:"cc,omitempty"`
	Bcc             string    `json:"bcc,omitempty"`
	Subject         string    `json:"subject"`
	AttachmentCount int       `json:"attachment_count"`
	SentMessageID   int64     `json:"sent_message_id,omitempty"`
	LastError       string    `json:"last_error,omitempty"`
	Error           string    `json:"error,omitempty"`
	CreatedAt       time.Time `json:"created_at"`
	UpdatedAt       time.Time `json:"updated_at"`
}

type outboxRawRow struct {
	id                 int64
	accountID          int64
	status             string
	deliverAt          time.Time
	encryptedEnvelope  string
	attachmentMetaJSON string
	sentMessageID      int64
	lastError          string
	createdAt          time.Time
	updatedAt          time.Time
}

// DeriveOutboxAttachmentKey 基于账号 ID 与队列 ID 派生 32 字节流式加密子密钥
func (s *Store) DeriveOutboxAttachmentKey(accountID, queueID int64) []byte {
	return s.vault.DeriveSubKey(fmt.Sprintf("outbox:%d:%d", accountID, queueID))
}

func (s *Store) encryptOutboxEnvelope(env OutboxEnvelope) (string, error) {
	if s.vault == nil {
		return "", errors.New("凭证保险箱尚未初始化")
	}
	raw, err := json.Marshal(env)
	if err != nil {
		return "", fmt.Errorf("序列化待发信封失败: %w", err)
	}
	if len(raw) >= maxOutboxEnvelopeBytes {
		return "", errors.New("待发邮件正文过大（超过 256KB），请缩减内容后重试")
	}
	enc, err := s.vault.Encrypt(string(raw))
	if err != nil {
		return "", fmt.Errorf("加密待发信封失败: %w", err)
	}
	if len(enc) >= maxOutboxEnvelopeBytes {
		return "", errors.New("加密后的待发邮件信封超过 256KB 限制")
	}
	return enc, nil
}

func (s *Store) decryptOutboxEnvelope(encrypted string, accountID int64) (OutboxEnvelope, error) {
	var env OutboxEnvelope
	plain, err := s.vault.Decrypt(encrypted)
	if err != nil {
		return env, fmt.Errorf("解密待发信封失败: %w", err)
	}
	if err := json.Unmarshal([]byte(plain), &env); err != nil {
		return env, fmt.Errorf("解析待发信封失败: %w", err)
	}
	if env.AccountID != accountID {
		return env, errors.New("待发信封账号归属校验失败")
	}
	return env, nil
}

// EncryptOutboxEnvelope 将信封序列化并加密（供上层入队前预加密使用）
func (s *Store) EncryptOutboxEnvelope(env OutboxEnvelope) (string, error) {
	if env.AccountID <= 0 {
		return "", errors.New("待发信封缺少账号归属")
	}
	return s.encryptOutboxEnvelope(env)
}

func parseOutboxAttachmentMeta(raw string) ([]OutboxAttachmentMeta, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "null" {
		return []OutboxAttachmentMeta{}, nil
	}
	var metas []OutboxAttachmentMeta
	if err := json.Unmarshal([]byte(trimmed), &metas); err != nil {
		return nil, fmt.Errorf("解析暂存附件元数据失败: %w", err)
	}
	if metas == nil {
		metas = []OutboxAttachmentMeta{}
	}
	return metas, nil
}

func scanOutboxRawRow(scan func(dest ...any) error) (*outboxRawRow, error) {
	var row outboxRawRow
	if err := scan(
		&row.id,
		&row.accountID,
		&row.status,
		&row.deliverAt,
		&row.encryptedEnvelope,
		&row.attachmentMetaJSON,
		&row.sentMessageID,
		&row.lastError,
		&row.createdAt,
		&row.updatedAt,
	); err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *Store) outboxItemFromRaw(row *outboxRawRow) (*OutboxItem, error) {
	env, err := s.decryptOutboxEnvelope(row.encryptedEnvelope, row.accountID)
	if err != nil {
		return nil, err
	}
	metas, err := parseOutboxAttachmentMeta(row.attachmentMetaJSON)
	if err != nil {
		return nil, err
	}
	return &OutboxItem{
		ID:            row.id,
		AccountID:     row.accountID,
		Status:        row.status,
		DeliverAt:     row.deliverAt,
		Envelope:      env,
		Attachments:   metas,
		SentMessageID: row.sentMessageID,
		LastError:     row.lastError,
		CreatedAt:     row.createdAt,
		UpdatedAt:     row.updatedAt,
	}, nil
}

// OutboxItemSummaryFromItem 将内部队列记录投影为对外摘要
func OutboxItemSummaryFromItem(item *OutboxItem) OutboxItemSummary {
	if item == nil {
		return OutboxItemSummary{}
	}
	sum := OutboxItemSummary{
		ID:              item.ID,
		AccountID:       item.AccountID,
		Status:          item.Status,
		DeliverAt:       item.DeliverAt,
		FromEmail:       item.Envelope.FromEmail,
		To:              item.Envelope.To,
		Cc:              item.Envelope.Cc,
		Bcc:             item.Envelope.Bcc,
		Subject:         item.Envelope.Subject,
		AttachmentCount: len(item.Attachments),
		SentMessageID:   item.SentMessageID,
		LastError:       item.LastError,
		CreatedAt:       item.CreatedAt,
		UpdatedAt:       item.UpdatedAt,
	}
	if strings.EqualFold(item.Status, "failed") && item.LastError != "" {
		sum.Error = item.LastError
	}
	return sum
}

const outboxSelectColumns = `id, account_id, status, deliver_at, encrypted_envelope, attachment_meta, sent_message_id, last_error, created_at, updated_at`

// CreateStagingOutboxItem 插入一条 staging 半成品记录以获取自增 queueID（尚未对 Worker 与 Cancel 可见）
func (s *Store) CreateStagingOutboxItem(accountID int64, deliverAt time.Time, envelope OutboxEnvelope) (int64, string, error) {
	if accountID <= 0 {
		return 0, "", errors.New("待发邮件缺少发件账号")
	}
	if deliverAt.IsZero() {
		deliverAt = time.Now().UTC()
	}
	env := envelope
	env.AccountID = accountID
	encrypted, err := s.encryptOutboxEnvelope(env)
	if err != nil {
		return 0, "", err
	}
	now := time.Now().UTC()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.writeDB.Exec(`
		INSERT INTO outbox_queue (account_id, status, deliver_at, encrypted_envelope, attachment_meta, created_at, updated_at)
		VALUES (?, 'staging', ?, ?, '[]', ?, ?)
	`, accountID, deliverAt.UTC(), encrypted, now, now)
	if err != nil {
		return 0, "", fmt.Errorf("写入待发队列暂存记录失败: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, "", fmt.Errorf("读取待发队列记录 ID 失败: %w", err)
	}
	return id, encrypted, nil
}

// ActivateOutboxItem 原子将 staging 记录翻转为 pending 并写入附件元数据
func (s *Store) ActivateOutboxItem(queueID int64, deliverAt time.Time, metas []OutboxAttachmentMeta) error {
	if metas == nil {
		metas = []OutboxAttachmentMeta{}
	}
	metaJSON, err := json.Marshal(metas)
	if err != nil {
		return fmt.Errorf("序列化暂存附件元数据失败: %w", err)
	}
	if deliverAt.IsZero() {
		deliverAt = time.Now().UTC()
	}
	now := time.Now().UTC()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.writeDB.Exec(`
		UPDATE outbox_queue
		SET status = 'pending', deliver_at = ?, attachment_meta = ?, updated_at = ?
		WHERE id = ? AND status = 'staging'
	`, deliverAt.UTC(), string(metaJSON), now, queueID)
	if err != nil {
		return fmt.Errorf("激活待发队列记录失败: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return fmt.Errorf("待发队列记录 %d 不存在或状态已变化", queueID)
	}
	return nil
}

// DeleteOutboxItem 彻底清理 staging 半成品记录（入队失败回滚专用）
func (s *Store) DeleteOutboxItem(queueID int64) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.Exec(`DELETE FROM outbox_queue WHERE id = ? AND status = 'staging'`, queueID)
	if err != nil {
		return fmt.Errorf("清理待发暂存记录失败: %w", err)
	}
	return nil
}

// ResetStaleOutboxOnStartup 启动时修复中断的 sending 记录、清理超时 staging 半成品，并返回终态记录供清理孤儿附件密文
func (s *Store) ResetStaleOutboxOnStartup() ([]OutboxItem, error) {
	now := time.Now().UTC()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	var terminal []OutboxItem
	sendingRows, err := s.writeDB.Query(`SELECT ` + outboxSelectColumns + ` FROM outbox_queue WHERE status = 'sending' ORDER BY id ASC`)
	if err != nil {
		return nil, fmt.Errorf("查询中断待发记录失败: %w", err)
	}
	for sendingRows.Next() {
		row, sErr := scanOutboxRawRow(sendingRows.Scan)
		if sErr != nil {
			_ = sendingRows.Close()
			return nil, sErr
		}
		if item, iErr := s.outboxItemFromRaw(row); iErr == nil {
			item.Status = "failed"
			item.LastError = "服务重启中断投递"
			item.UpdatedAt = now
			terminal = append(terminal, *item)
		}
	}
	if err := sendingRows.Err(); err != nil {
		_ = sendingRows.Close()
		return nil, err
	}
	_ = sendingRows.Close()

	if _, err := s.writeDB.Exec(`
		UPDATE outbox_queue SET status = 'failed', last_error = ?, updated_at = ?
		WHERE status = 'sending'
	`, "服务重启中断投递", now); err != nil {
		return nil, fmt.Errorf("重置中断待发记录失败: %w", err)
	}

	// 进程刚启动时不存在任何在途入队请求，库中所有 staging 记录必为上次进程异常退出遗留的半成品；
	// 旧实现仅清理超过 10 分钟的记录，会让刚崩溃留下的 staging 密文永久滞留，这里一律清理
	var staleIDs []int64
	rows, err := s.writeDB.Query(`SELECT id FROM outbox_queue WHERE status = 'staging'`)
	if err != nil {
		return nil, fmt.Errorf("查询暂存半成品失败: %w", err)
	}
	for rows.Next() {
		var id int64
		if scanErr := rows.Scan(&id); scanErr != nil {
			_ = rows.Close()
			return nil, scanErr
		}
		staleIDs = append(staleIDs, id)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()

	for _, id := range staleIDs {
		row, rErr := scanOutboxRawRow(s.writeDB.QueryRow(`SELECT `+outboxSelectColumns+` FROM outbox_queue WHERE id = ?`, id).Scan)
		if rErr == nil && row != nil {
			if item, iErr := s.outboxItemFromRaw(row); iErr == nil {
				terminal = append(terminal, *item)
			}
		}
		if _, dErr := s.writeDB.Exec(`DELETE FROM outbox_queue WHERE id = ? AND status = 'staging'`, id); dErr != nil {
			return nil, fmt.Errorf("删除遗留暂存半成品失败: %w", dErr)
		}
	}

	tRows, err := s.writeDB.Query(`SELECT ` + outboxSelectColumns + ` FROM outbox_queue WHERE status IN ('failed', 'canceled', 'sent') AND attachment_meta != '[]' ORDER BY id ASC`)
	if err != nil {
		return nil, fmt.Errorf("查询终态待发记录失败: %w", err)
	}
	defer tRows.Close()
	for tRows.Next() {
		row, sErr := scanOutboxRawRow(tRows.Scan)
		if sErr != nil {
			return nil, sErr
		}
		if item, iErr := s.outboxItemFromRaw(row); iErr == nil {
			terminal = append(terminal, *item)
		}
	}
	if err := tRows.Err(); err != nil {
		return nil, err
	}
	return terminal, nil
}

// PurgeStaleStagingOutbox 运行期清理超过 maxAge 仍未激活的 staging 半成品记录，返回被删除的队列 ID 供上层清理对应暂存附件密文
func (s *Store) PurgeStaleStagingOutbox(maxAge time.Duration) ([]int64, error) {
	if maxAge <= 0 {
		return nil, nil
	}
	cutoff := time.Now().UTC().Add(-maxAge)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	rows, err := s.writeDB.Query(`SELECT id FROM outbox_queue WHERE status = 'staging' AND updated_at < ?`, cutoff)
	if err != nil {
		return nil, fmt.Errorf("查询超时暂存半成品失败: %w", err)
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if scanErr := rows.Scan(&id); scanErr != nil {
			_ = rows.Close()
			return nil, scanErr
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()
	for _, id := range ids {
		if _, dErr := s.writeDB.Exec(`DELETE FROM outbox_queue WHERE id = ? AND status = 'staging'`, id); dErr != nil {
			return nil, fmt.Errorf("运行期清理超时暂存半成品失败: %w", dErr)
		}
	}
	return ids, nil
}

// NextPendingOutboxDeliverAt 查询最早一条 pending 记录的投递时间，供 Worker 精准休眠
func (s *Store) NextPendingOutboxDeliverAt() (time.Time, bool, error) {
	var deliverAt time.Time
	err := s.readDB.QueryRow(`SELECT deliver_at FROM outbox_queue WHERE status = 'pending' ORDER BY deliver_at ASC, id ASC LIMIT 1`).Scan(&deliverAt)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, fmt.Errorf("查询下一次待发时间失败: %w", err)
	}
	return deliverAt, true, nil
}

// ClaimNextDueOutboxItem 以单语句原子 CAS 抢占一条已到期 pending 记录并解密信封
func (s *Store) ClaimNextDueOutboxItem(now time.Time) (*OutboxItem, error) {
	nowUTC := now.UTC()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	row, err := scanOutboxRawRow(s.writeDB.QueryRow(`
		SELECT `+outboxSelectColumns+`
		FROM outbox_queue
		WHERE status = 'pending' AND deliver_at <= ?
		ORDER BY deliver_at ASC, id ASC
		LIMIT 1
	`, nowUTC).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("查询到期待发记录失败: %w", err)
	}
	res, err := s.writeDB.Exec(`
		UPDATE outbox_queue SET status = 'sending', updated_at = ?
		WHERE id = ? AND status = 'pending' AND deliver_at <= ?
	`, nowUTC, row.id, nowUTC)
	if err != nil {
		return nil, fmt.Errorf("抢占待发投递权失败: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return nil, err
	}
	if affected != 1 {
		return nil, nil
	}
	item, err := s.outboxItemFromRaw(row)
	if err != nil {
		_, _ = s.writeDB.Exec(`
			UPDATE outbox_queue SET status = 'failed', last_error = ?, updated_at = ?
			WHERE id = ? AND status = 'sending'
		`, err.Error(), nowUTC, row.id)
		return nil, err
	}
	item.Status = "sending"
	item.UpdatedAt = nowUTC
	return item, nil
}

// CancelOutboxItem 以单语句原子 CAS 撤回一条 pending 记录；若已进入 sending/sent 则如实返回当前状态
func (s *Store) CancelOutboxItem(id int64) (canceled bool, currentStatus string, item *OutboxItem, err error) {
	now := time.Now().UTC()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.writeDB.Exec(`
		UPDATE outbox_queue SET status = 'canceled', updated_at = ?
		WHERE id = ? AND status = 'pending'
	`, now, id)
	if err != nil {
		return false, "", nil, fmt.Errorf("撤回待发邮件失败: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return false, "", nil, err
	}
	row, scanErr := scanOutboxRawRow(s.writeDB.QueryRow(`SELECT `+outboxSelectColumns+` FROM outbox_queue WHERE id = ?`, id).Scan)
	if errors.Is(scanErr, sql.ErrNoRows) {
		return false, "", nil, ErrOutboxNotFound
	}
	if scanErr != nil {
		return false, "", nil, fmt.Errorf("读取待发记录状态失败: %w", scanErr)
	}
	loaded, iErr := s.outboxItemFromRaw(row)
	if iErr != nil {
		return false, row.status, nil, iErr
	}
	if affected == 1 {
		loaded.Status = "canceled"
		loaded.UpdatedAt = now
		return true, "canceled", loaded, nil
	}
	return false, row.status, loaded, nil
}

// MarkOutboxItemSent 标记队列项已成功投递并记录生成的本地已发邮件 ID
func (s *Store) MarkOutboxItemSent(id, sentMessageID int64) error {
	now := time.Now().UTC()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.Exec(`
		UPDATE outbox_queue SET status = 'sent', sent_message_id = ?, last_error = '', updated_at = ?
		WHERE id = ?
	`, sentMessageID, now, id)
	if err != nil {
		return fmt.Errorf("更新待发队列已发送状态失败: %w", err)
	}
	return nil
}

// MarkOutboxItemFailed 标记队列项投递失败并记录脱敏后的错误原因
func (s *Store) MarkOutboxItemFailed(id int64, lastErr string) error {
	now := time.Now().UTC()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.Exec(`
		UPDATE outbox_queue SET status = 'failed', last_error = ?, updated_at = ?
		WHERE id = ?
	`, lastErr, now, id)
	if err != nil {
		return fmt.Errorf("更新待发队列失败状态失败: %w", err)
	}
	return nil
}

// GetOutboxItemSummary 读取单条待发队列摘要
func (s *Store) GetOutboxItemSummary(id int64) (*OutboxItemSummary, error) {
	row, err := scanOutboxRawRow(s.readDB.QueryRow(`SELECT `+outboxSelectColumns+` FROM outbox_queue WHERE id = ?`, id).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrOutboxNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("读取待发队列记录失败: %w", err)
	}
	item, err := s.outboxItemFromRaw(row)
	if err != nil {
		return nil, err
	}
	sum := OutboxItemSummaryFromItem(item)
	return &sum, nil
}

// ListOutboxItems 按状态筛选（支持逗号分隔多状态）列出待发队列摘要
func (s *Store) ListOutboxItems(statusFilter string, limit int) ([]OutboxItemSummary, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}
	var args []any
	where := ""
	statuses := make([]string, 0, 4)
	for _, part := range strings.Split(statusFilter, ",") {
		st := strings.ToLower(strings.TrimSpace(part))
		switch st {
		case "pending", "failed", "sent", "canceled", "sending", "staging":
			statuses = append(statuses, st)
		}
	}
	if len(statuses) > 0 {
		placeholders := make([]string, len(statuses))
		for i, st := range statuses {
			placeholders[i] = "?"
			args = append(args, st)
		}
		where = " WHERE status IN (" + strings.Join(placeholders, ",") + ")"
	}
	orderBy := " ORDER BY updated_at DESC, id DESC"
	if len(statuses) == 1 && statuses[0] == "pending" {
		orderBy = " ORDER BY deliver_at ASC, id ASC"
	}
	args = append(args, limit)
	rows, err := s.readDB.Query(`SELECT `+outboxSelectColumns+` FROM outbox_queue`+where+orderBy+` LIMIT ?`, args...)
	if err != nil {
		return nil, fmt.Errorf("查询待发队列列表失败: %w", err)
	}
	defer rows.Close()
	out := make([]OutboxItemSummary, 0)
	for rows.Next() {
		row, sErr := scanOutboxRawRow(rows.Scan)
		if sErr != nil {
			return nil, sErr
		}
		item, iErr := s.outboxItemFromRaw(row)
		if iErr != nil {
			continue
		}
		out = append(out, OutboxItemSummaryFromItem(item))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}
