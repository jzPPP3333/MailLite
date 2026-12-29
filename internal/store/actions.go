package store

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

var (
	// ErrMessageNotFound 表示邮件不存在或已删除
	ErrMessageNotFound = errors.New("邮件不存在或已删除")
	// ErrTaskNotFound 表示待办不存在
	ErrTaskNotFound = errors.New("待办不存在或已删除")
)

// Task 描述一条行动待办，可关联邮件自动带入账号与联系人
type Task struct {
	ID          int64  `json:"id"`
	MessageID   int64  `json:"message_id,omitempty"`
	AccountID   int64  `json:"account_id"`
	SenderKey   string `json:"sender_key,omitempty"`
	Title       string `json:"title"`
	Notes       string `json:"notes,omitempty"`
	Priority    int    `json:"priority"`
	Status      string `json:"status"`
	DueAt       int64  `json:"due_at,omitempty"`
	RemindAt    int64  `json:"remind_at,omitempty"`
	RemindedAt  int64  `json:"reminded_at,omitempty"`
	Source      string `json:"source"`
	CreatedAt   int64  `json:"created_at"`
	UpdatedAt   int64  `json:"updated_at"`
	CompletedAt int64  `json:"completed_at,omitempty"`
}

// TaskInput 创建待办参数
type TaskInput struct {
	MessageID int64  `json:"message_id,omitempty"`
	AccountID int64  `json:"account_id,omitempty"`
	SenderKey string `json:"sender_key,omitempty"`
	Title     string `json:"title"`
	Notes     string `json:"notes,omitempty"`
	Priority  int    `json:"priority,omitempty"`
	Status    string `json:"status,omitempty"`
	DueAt     int64  `json:"due_at,omitempty"`
	RemindAt  int64  `json:"remind_at,omitempty"`
	Source    string `json:"source,omitempty"`
}

// TaskPatch 局部更新待办字段
type TaskPatch struct {
	Title    *string `json:"title,omitempty"`
	Notes    *string `json:"notes,omitempty"`
	Priority *int    `json:"priority,omitempty"`
	Status   *string `json:"status,omitempty"`
	DueAt    *int64  `json:"due_at,omitempty"`
	RemindAt *int64  `json:"remind_at,omitempty"`
}

// TaskQuery 待办列表筛选条件
type TaskQuery struct {
	AccountID int64
	MessageID int64
	SenderKey string
	Status    string // all/"" | open | done
	Limit     int
	Offset    int
}

const taskSelectColumns = `id, COALESCE(message_id, 0), account_id, sender_key, title, notes, priority, status,
	due_at, remind_at, reminded_at, source, created_at, updated_at, completed_at`

func scanTask(sc rowScanner) (Task, error) {
	var t Task
	err := sc.Scan(
		&t.ID, &t.MessageID, &t.AccountID, &t.SenderKey, &t.Title, &t.Notes, &t.Priority, &t.Status,
		&t.DueAt, &t.RemindAt, &t.RemindedAt, &t.Source, &t.CreatedAt, &t.UpdatedAt, &t.CompletedAt,
	)
	if err != nil {
		return Task{}, err
	}
	if strings.TrimSpace(t.Status) == "" {
		t.Status = "open"
	}
	if t.Priority <= 0 {
		t.Priority = 1
	}
	if strings.TrimSpace(t.Source) == "" {
		t.Source = "manual"
	}
	return t, nil
}

func normalizeTaskStatus(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "open", "todo", "pending":
		return "open", nil
	case "done", "completed", "complete":
		return "done", nil
	default:
		return "", fmt.Errorf("无效的待办状态: %s", raw)
	}
}

// SetMessageSnooze 设置或清除邮件稍后处理挂起状态（untilUnix <= 0 清除挂起与备注）。
func (s *Store) SetMessageSnooze(msgID int64, untilUnix int64, note string) (*MessageSummary, error) {
	if msgID <= 0 {
		return nil, ErrMessageNotFound
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var res sql.Result
	if untilUnix <= 0 {
		res, err = tx.Exec(`UPDATE messages SET snoozed_until = 0, snooze_note = '' WHERE id = ? AND is_deleted = 0`, msgID)
	} else {
		res, err = tx.Exec(`UPDATE messages SET snoozed_until = ?, snooze_note = ?, snoozed_back_at = 0 WHERE id = ? AND is_deleted = 0`, untilUnix, strings.TrimSpace(note), msgID)
	}
	if err != nil {
		return nil, err
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return nil, ErrMessageNotFound
	}
	row := tx.QueryRow(fmt.Sprintf(`
		SELECT %s
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.id = ? AND m.is_deleted = 0
	`, messageSummaryColumns("m", "a")), msgID)
	summary, err := scanMessageSummary(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrMessageNotFound
		}
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &summary, nil
}

// WakeDueSnoozedMessages 在写锁事务内将到期的稍后处理邮件自动回流：清空 snoozed_until、记录 snoozed_back_at 并标记未读。
func (s *Store) WakeDueSnoozedMessages(nowUnix int64) ([]MessageSummary, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.Query(`
		SELECT id FROM messages
		WHERE is_deleted = 0 AND snoozed_until > 0 AND snoozed_until <= ?
		ORDER BY snoozed_until ASC, id ASC
	`, nowUnix)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, 0)
	for rows.Next() {
		var id int64
		if sErr := rows.Scan(&id); sErr != nil {
			_ = rows.Close()
			return nil, sErr
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()
	if len(ids) == 0 {
		return []MessageSummary{}, nil
	}
	for _, id := range ids {
		if _, err := tx.Exec(`
			UPDATE messages
			SET snoozed_until = 0, snoozed_back_at = ?, is_read = 0
			WHERE id = ? AND is_deleted = 0
		`, nowUnix, id); err != nil {
			return nil, err
		}
	}
	summaries := make([]MessageSummary, 0, len(ids))
	for start := 0; start < len(ids); start += sqliteMaxIDChunk {
		end := start + sqliteMaxIDChunk
		if end > len(ids) {
			end = len(ids)
		}
		chunk := ids[start:end]
		placeholders := make([]string, len(chunk))
		args := make([]any, len(chunk))
		for i, id := range chunk {
			placeholders[i] = "?"
			args[i] = id
		}
		q := fmt.Sprintf(`
			SELECT %s
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE m.id IN (%s)
			ORDER BY m.id ASC
		`, messageSummaryColumns("m", "a"), strings.Join(placeholders, ","))
		sRows, qErr := tx.Query(q, args...)
		if qErr != nil {
			return nil, qErr
		}
		for sRows.Next() {
			item, scanErr := scanMessageSummary(sRows)
			if scanErr != nil {
				_ = sRows.Close()
				return nil, scanErr
			}
			summaries = append(summaries, item)
		}
		if rErr := sRows.Err(); rErr != nil {
			_ = sRows.Close()
			return nil, rErr
		}
		_ = sRows.Close()
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return summaries, nil
}

// ListTasks 按状态、账号、关联邮件、联系人查询待办列表；未完成优先并按到期时间/优先级排序。
func (s *Store) ListTasks(q TaskQuery) ([]Task, error) {
	if q.Limit <= 0 {
		q.Limit = 200
	}
	if q.Limit > 1000 {
		q.Limit = 1000
	}
	if q.Offset < 0 {
		q.Offset = 0
	}
	var where []string
	var args []any
	if q.AccountID > 0 {
		where = append(where, "account_id = ?")
		args = append(args, q.AccountID)
	}
	if q.MessageID > 0 {
		where = append(where, "message_id = ?")
		args = append(args, q.MessageID)
	}
	if sk := normalizeSenderKey(q.SenderKey); sk != "" {
		where = append(where, "sender_key = ?")
		args = append(args, sk)
	}
	switch strings.ToLower(strings.TrimSpace(q.Status)) {
	case "", "all":
	case "open", "todo", "pending":
		where = append(where, "status = 'open'")
	case "done", "completed", "complete":
		where = append(where, "status = 'done'")
	default:
		return nil, fmt.Errorf("无效的待办状态筛选: %s", q.Status)
	}
	whereSQL := ""
	if len(where) > 0 {
		whereSQL = "WHERE " + strings.Join(where, " AND ")
	}
	query := fmt.Sprintf(`
		SELECT %s
		FROM tasks
		%s
		ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END,
			CASE WHEN due_at > 0 THEN 0 ELSE 1 END,
			due_at ASC, priority DESC, id DESC
		LIMIT ? OFFSET ?
	`, taskSelectColumns, whereSQL)
	args = append(args, q.Limit, q.Offset)
	rows, err := s.readDB.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]Task, 0)
	for rows.Next() {
		t, sErr := scanTask(rows)
		if sErr != nil {
			return nil, sErr
		}
		list = append(list, t)
	}
	return list, rows.Err()
}

// GetTask 读取单条待办。
func (s *Store) GetTask(id int64) (*Task, error) {
	row := s.readDB.QueryRow(fmt.Sprintf(`SELECT %s FROM tasks WHERE id = ?`, taskSelectColumns), id)
	t, err := scanTask(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrTaskNotFound
		}
		return nil, err
	}
	return &t, nil
}

// CreateTask 创建待办；若关联邮件则自动补齐 AccountID、SenderKey，标题为空时默认取邮件主题。
func (s *Store) CreateTask(in TaskInput) (*Task, error) {
	in.Title = strings.TrimSpace(in.Title)
	in.Notes = strings.TrimSpace(in.Notes)
	in.SenderKey = strings.TrimSpace(in.SenderKey)
	if in.MessageID > 0 {
		var accID int64
		var senderKey, subject string
		err := s.readDB.QueryRow(`SELECT account_id, sender_key, subject FROM messages WHERE id = ? AND is_deleted = 0`, in.MessageID).Scan(&accID, &senderKey, &subject)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrMessageNotFound
			}
			return nil, err
		}
		if in.AccountID <= 0 {
			in.AccountID = accID
		}
		if in.SenderKey == "" {
			in.SenderKey = senderKey
		}
		if in.Title == "" {
			in.Title = strings.TrimSpace(subject)
		}
	}
	if in.Title == "" {
		return nil, errors.New("待办标题不能为空")
	}
	status, err := normalizeTaskStatus(in.Status)
	if err != nil {
		return nil, err
	}
	if in.Priority <= 0 {
		in.Priority = 1
	}
	if in.DueAt < 0 {
		in.DueAt = 0
	}
	if in.RemindAt < 0 {
		in.RemindAt = 0
	}
	source := strings.TrimSpace(in.Source)
	if source == "" {
		source = "manual"
	}
	now := time.Now().Unix()
	completedAt := int64(0)
	if status == "done" {
		completedAt = now
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.writeDB.Exec(`
		INSERT INTO tasks (
			message_id, account_id, sender_key, title, notes, priority, status,
			due_at, remind_at, reminded_at, source, created_at, updated_at, completed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
	`,
		nullIfZero(in.MessageID),
		in.AccountID,
		normalizeSenderKey(in.SenderKey),
		in.Title,
		in.Notes,
		in.Priority,
		status,
		in.DueAt,
		in.RemindAt,
		source,
		now,
		now,
		completedAt,
	)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return s.GetTask(id)
}

// UpdateTask 局部更新待办；完成/重开自动维护 completed_at 并重置提醒状态。
func (s *Store) UpdateTask(id int64, patch TaskPatch) (*Task, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	row := tx.QueryRow(fmt.Sprintf(`SELECT %s FROM tasks WHERE id = ?`, taskSelectColumns), id)
	t, err := scanTask(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrTaskNotFound
		}
		return nil, err
	}
	now := time.Now().Unix()
	oldStatus := t.Status
	if patch.Title != nil {
		title := strings.TrimSpace(*patch.Title)
		if title == "" {
			return nil, errors.New("待办标题不能为空")
		}
		t.Title = title
	}
	if patch.Notes != nil {
		t.Notes = strings.TrimSpace(*patch.Notes)
	}
	if patch.Priority != nil {
		p := *patch.Priority
		if p <= 0 {
			p = 1
		}
		t.Priority = p
	}
	if patch.DueAt != nil {
		d := *patch.DueAt
		if d < 0 {
			d = 0
		}
		t.DueAt = d
	}
	if patch.RemindAt != nil {
		r := *patch.RemindAt
		if r < 0 {
			r = 0
		}
		if r != t.RemindAt {
			t.RemindedAt = 0
		}
		t.RemindAt = r
	}
	if patch.Status != nil {
		status, nErr := normalizeTaskStatus(*patch.Status)
		if nErr != nil {
			return nil, nErr
		}
		t.Status = status
	}
	if t.Status == "done" {
		if oldStatus != "done" || t.CompletedAt == 0 {
			t.CompletedAt = now
		}
	} else {
		if oldStatus == "done" {
			t.RemindedAt = 0
		}
		t.CompletedAt = 0
	}
	if _, err := tx.Exec(`
		UPDATE tasks
		SET title = ?, notes = ?, priority = ?, status = ?, due_at = ?, remind_at = ?,
			reminded_at = ?, updated_at = ?, completed_at = ?
		WHERE id = ?
	`, t.Title, t.Notes, t.Priority, t.Status, t.DueAt, t.RemindAt,
		t.RemindedAt, now, t.CompletedAt, id); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetTask(id)
}

// DeleteTask 删除待办。
func (s *Store) DeleteTask(id int64) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.writeDB.Exec(`DELETE FROM tasks WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return ErrTaskNotFound
	}
	return nil
}

// ClaimDueTaskReminders 原子认领到期待办提醒并写入 reminded_at，避免重复推送。
func (s *Store) ClaimDueTaskReminders(nowUnix int64) ([]Task, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := tx.Query(fmt.Sprintf(`
		SELECT %s
		FROM tasks
		WHERE status = 'open' AND remind_at > 0 AND remind_at <= ? AND reminded_at = 0
		ORDER BY remind_at ASC, id ASC
	`, taskSelectColumns), nowUnix)
	if err != nil {
		return nil, err
	}
	list := make([]Task, 0)
	for rows.Next() {
		t, sErr := scanTask(rows)
		if sErr != nil {
			_ = rows.Close()
			return nil, sErr
		}
		list = append(list, t)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()
	for i := range list {
		if _, err := tx.Exec(`UPDATE tasks SET reminded_at = ?, updated_at = ? WHERE id = ?`, nowUnix, nowUnix, list[i].ID); err != nil {
			return nil, err
		}
		list[i].RemindedAt = nowUnix
		list[i].UpdatedAt = nowUnix
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return list, nil
}