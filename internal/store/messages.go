package store

import (
	"database/sql"
	"errors"
	"fmt"
	"hash/fnv"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	reRemoteImageRef = regexp.MustCompile(`(?is)(?:<(?:img|source|video|image)\b[^>]*\b(?:src|srcset|poster|xlink:href|href)\s*=\s*["']?\s*(?:https?:)?//|(?:url|(?:-webkit-)?image-set)\s*\(\s*["']?\s*(?:https?:)?//|<link\b[^>]*\bhref\s*=\s*["']?\s*(?:https?:)?//)`)
	reInlineCIDQuoted = regexp.MustCompile(`(?i)(\bsrc\s*=\s*["'])cid:([^"'>\s]+)(["'])`)
	reInlineCIDBare   = regexp.MustCompile(`(?i)(\bsrc\s*=\s*)cid:([^"'>\s]+)`)
	reInlineCIDCSS    = regexp.MustCompile(`(?i)(url\(\s*["']?)cid:([^)"'\s]+)(["']?\s*\))`)
)

// DetectRemoteImages 检测邮件 HTML 是否引用外部 HTTP/HTTPS 图片、追踪像素或样式资源
func DetectRemoteImages(htmlBody string) bool {
	return strings.TrimSpace(htmlBody) != "" && reRemoteImageRef.MatchString(htmlBody)
}

// RewriteCIDReferences 将邮件 HTML 中的 cid: 内联资源引用重写为受控附件内联访问路径
func RewriteCIDReferences(messageID int64, htmlBody string, attachments []Attachment) string {
	if messageID <= 0 || strings.TrimSpace(htmlBody) == "" || len(attachments) == 0 {
		return htmlBody
	}
	if !strings.Contains(strings.ToLower(htmlBody), "cid:") {
		return htmlBody
	}
	cidMap := make(map[string]int64, len(attachments))
	for _, att := range attachments {
		if att.ContentID != "" && att.ID > 0 {
			cidMap[strings.ToLower(strings.Trim(att.ContentID, "<> \t\r\n"))] = att.ID
		}
	}
	if len(cidMap) == 0 {
		return htmlBody
	}
	out := reInlineCIDQuoted.ReplaceAllStringFunc(htmlBody, func(m string) string {
		sub := reInlineCIDQuoted.FindStringSubmatch(m)
		if len(sub) != 4 {
			return m
		}
		cidKey := strings.ToLower(strings.Trim(sub[2], "<> \t\r\n"))
		if attID, ok := cidMap[cidKey]; ok {
			return fmt.Sprintf(`%s/api/messages/%d/attachments/%d?inline=1%s`, sub[1], messageID, attID, sub[3])
		}
		return m
	})
	out = reInlineCIDBare.ReplaceAllStringFunc(out, func(m string) string {
		sub := reInlineCIDBare.FindStringSubmatch(m)
		if len(sub) != 3 {
			return m
		}
		cidKey := strings.ToLower(strings.Trim(sub[2], "<> \t\r\n"))
		if attID, ok := cidMap[cidKey]; ok {
			return fmt.Sprintf(`%s"/api/messages/%d/attachments/%d?inline=1"`, sub[1], messageID, attID)
		}
		return m
	})
	out = reInlineCIDCSS.ReplaceAllStringFunc(out, func(m string) string {
		sub := reInlineCIDCSS.FindStringSubmatch(m)
		if len(sub) != 4 {
			return m
		}
		cidKey := strings.ToLower(strings.Trim(sub[2], "<> \t\r\n"))
		if attID, ok := cidMap[cidKey]; ok {
			return fmt.Sprintf(`%s/api/messages/%d/attachments/%d?inline=1%s`, sub[1], messageID, attID, sub[3])
		}
		return m
	})
	return out
}

func computeStorageUID(mailbox string, remoteUID uint32) int64 {
	mb := strings.TrimSpace(mailbox)
	if mb == "" || strings.EqualFold(mb, "INBOX") {
		return int64(remoteUID)
	}
	h := fnv.New32a()
	_, _ = h.Write([]byte(strings.ToLower(mb)))
	ns := int64((h.Sum32() & 0x7fff) + 1)
	return (ns << 32) | int64(remoteUID)
}

func resolveEffectiveUID(storageUID, remoteUID int64) uint32 {
	if remoteUID > 0 {
		return uint32(remoteUID)
	}
	if storageUID > 0 {
		return uint32(storageUID & 0xffffffff)
	}
	return 0
}

// Attachment 邮件附件或内联图片元数据
type Attachment struct {
	ID          int64  `json:"id"`
	MessageID   int64  `json:"message_id"`
	AccountID   int64  `json:"account_id,omitempty"`
	Mailbox     string `json:"mailbox,omitempty"`
	MessageUID  uint32 `json:"message_uid,omitempty"`
	PartID      string `json:"part_id"`
	Encoding    string `json:"encoding,omitempty"`
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	ContentID   string `json:"content_id,omitempty"`
	IsInline    bool   `json:"is_inline"`
	Size        int64  `json:"size"`
	LocalPath   string `json:"-"`
	Cached      bool   `json:"cached"`
}

// MessageSummary 用于列表高速渲染的轻量邮件摘要
type MessageSummary struct {
	ID              int64     `json:"id"`
	AccountID       int64     `json:"account_id"`
	AccountEmail    string    `json:"account_email"`
	AccountName     string    `json:"account_name"`
	AccountProvider string    `json:"account_provider"`
	Mailbox         string    `json:"mailbox,omitempty"`
	UID             uint32    `json:"uid"`
	MessageID       string    `json:"message_id"`
	Subject         string    `json:"subject"`
	FromName        string    `json:"from_name"`
	FromAddress     string    `json:"from_address"`
	ToAddress       string    `json:"to_address"`
	ReceivedAt      time.Time `json:"received_at"`
	Snippet         string    `json:"snippet"`
	OTPCode         string    `json:"otp_code"`
	VerifyURL       string    `json:"verify_url"`
	Direction       string    `json:"direction"`
	IsRead          bool      `json:"is_read"`
	IsStarred       bool      `json:"is_starred"`
	HasAttachments  bool      `json:"has_attachments"`
	RawSize         int64     `json:"raw_size"`
}

// MessageDetail 完整邮件详情（含正文与附件清单）
type MessageDetail struct {
	MessageSummary
	TextBody          string       `json:"text_body"`
	HTMLBody          string       `json:"html_body"`
	HasRemoteImages   bool         `json:"has_remote_images"`
	TranslatedSubject string       `json:"translated_subject"`
	TranslatedBody    string       `json:"translated_body"`
	TranslatedHTML    string       `json:"translated_html,omitempty"`
	HasTranslatedHTML bool         `json:"has_translated_html"`
	Attachments       []Attachment `json:"attachments"`
}

// MessageInsert 新邮件入库参数
type MessageInsert struct {
	AccountID      int64
	Mailbox        string
	UID            uint32
	MessageID      string
	Subject        string
	FromName       string
	FromAddress    string
	ToAddress      string
	ReceivedAt     time.Time
	Snippet        string
	TextBody       string
	HTMLBody       string
	OTPCode        string
	VerifyURL      string
	Direction      string
	IsRead         bool
	IsStarred      bool
	HasAttachments bool
	RawSize        int64
	Attachments    []Attachment
}

// MessageQuery 邮件筛选与全文搜索条件
type MessageQuery struct {
	AccountID int64
	Filter    string // all | unread | otp | starred
	Search    string
	Limit     int
	Offset    int
}

// OverviewCounts 顶部聚合文件夹统计数
type OverviewCounts struct {
	Total   int `json:"total"`
	Unread  int `json:"unread"`
	OTP     int `json:"otp"`
	Starred int `json:"starred"`
}

// SaveMessage 幂等保存单封邮件及其附件，返回 (messageID, insertedNew, error)
func (s *Store) SaveMessage(in MessageInsert) (int64, bool, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return 0, false, err
	}
	defer func() { _ = tx.Rollback() }()

	mbox := strings.TrimSpace(in.Mailbox)
	if mbox == "" {
		mbox = "INBOX"
	}
	storageUID := computeStorageUID(mbox, in.UID)

	var existingID int64
	err = tx.QueryRow(`SELECT id FROM messages WHERE account_id = ? AND uid = ?`, in.AccountID, storageUID).Scan(&existingID)
	if err == nil {
		return existingID, false, nil
	}
	if err != sql.ErrNoRows {
		return 0, false, err
	}

	receivedAt := in.ReceivedAt.UTC()
	if receivedAt.IsZero() {
		receivedAt = time.Now().UTC()
	}
	direction := strings.TrimSpace(in.Direction)
	if direction == "" {
		direction = "inbound"
	}
	senderKey := ComputeConversationKey(direction, in.FromAddress, in.FromName, in.ToAddress)

	res, err := tx.Exec(`
		INSERT INTO messages (
			account_id, mailbox, uid, remote_uid, message_id, subject, from_name, from_address,
			to_address, sender_key, received_at, snippet, text_body, html_body, otp_code,
			verify_url, direction, is_read, is_starred, is_deleted, has_attachments, raw_size, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
	`,
		in.AccountID,
		mbox,
		storageUID,
		int64(in.UID),
		in.MessageID,
		in.Subject,
		in.FromName,
		in.FromAddress,
		in.ToAddress,
		senderKey,
		receivedAt,
		in.Snippet,
		in.TextBody,
		in.HTMLBody,
		in.OTPCode,
		in.VerifyURL,
		direction,
		boolToInt(in.IsRead),
		boolToInt(in.IsStarred),
		boolToInt(in.HasAttachments),
		in.RawSize,
		time.Now().UTC(),
	)
	if err != nil {
		return 0, false, fmt.Errorf("插入邮件失败: %w", err)
	}
	msgID, _ := res.LastInsertId()

	for _, att := range in.Attachments {
		_, err := tx.Exec(`
			INSERT INTO attachments (
				message_id, part_id, encoding, filename, content_type,
				content_id, is_inline, size, local_path
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			msgID,
			att.PartID,
			att.Encoding,
			att.Filename,
			att.ContentType,
			strings.Trim(att.ContentID, "<> "),
			boolToInt(att.IsInline),
			att.Size,
			att.LocalPath,
		)
		if err != nil {
			return 0, false, fmt.Errorf("插入附件元数据失败: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return 0, false, err
	}
	return msgID, true, nil
}

// SaveOutboundMessage 将本地通过 SMTP 发出的邮件写入数据库（分配负数递增本地 UID 避免与远端 IMAP UID 冲突）
func (s *Store) SaveOutboundMessage(in MessageInsert) (*MessageSummary, error) {
	s.writeMu.Lock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		s.writeMu.Unlock()
		return nil, err
	}

	var minUID sql.NullInt64
	_ = tx.QueryRow(`SELECT MIN(uid) FROM messages WHERE account_id = ?`, in.AccountID).Scan(&minUID)
	localUID := int64(-1)
	if minUID.Valid && minUID.Int64 <= 0 {
		localUID = minUID.Int64 - 1
	}

	receivedAt := in.ReceivedAt.UTC()
	if receivedAt.IsZero() {
		receivedAt = time.Now().UTC()
	}
	outSenderKey := ComputeConversationKey("outbound", in.FromAddress, in.FromName, in.ToAddress)

	res, err := tx.Exec(`
		INSERT INTO messages (
			account_id, uid, message_id, subject, from_name, from_address,
			to_address, sender_key, received_at, snippet, text_body, html_body, otp_code,
			verify_url, direction, is_read, is_starred, is_deleted, has_attachments, raw_size, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', 'outbound', 1, 0, 0, ?, ?, ?)
	`,
		in.AccountID,
		localUID,
		in.MessageID,
		in.Subject,
		in.FromName,
		in.FromAddress,
		in.ToAddress,
		outSenderKey,
		receivedAt,
		in.Snippet,
		in.TextBody,
		in.HTMLBody,
		boolToInt(in.HasAttachments),
		in.RawSize,
		time.Now().UTC(),
	)
	if err != nil {
		_ = tx.Rollback()
		s.writeMu.Unlock()
		return nil, fmt.Errorf("记录已发送邮件失败: %w", err)
	}
	msgID, _ := res.LastInsertId()

	for _, att := range in.Attachments {
		_, _ = tx.Exec(`
			INSERT INTO attachments (
				message_id, part_id, encoding, filename, content_type,
				content_id, is_inline, size, local_path
			) VALUES (?, ?, ?, ?, ?, '', 0, ?, ?)
		`, msgID, att.PartID, att.Encoding, att.Filename, att.ContentType, att.Size, att.LocalPath)
	}

	err = tx.Commit()
	s.writeMu.Unlock()
	if err != nil {
		return nil, err
	}

	d, err := s.GetMessage(msgID)
	if err != nil {
		return nil, err
	}
	return &d.MessageSummary, nil
}

// ListMessages 按条件与全文索引查询邮件摘要列表及匹配总数
func (s *Store) ListMessages(q MessageQuery) ([]MessageSummary, int, error) {
	if q.Limit <= 0 || q.Limit > 200 {
		q.Limit = 60
	}
	if q.Offset < 0 {
		q.Offset = 0
	}

	var where []string
	var args []any

	where = append(where, "m.is_deleted = 0")
	if q.AccountID > 0 {
		where = append(where, "m.account_id = ?")
		args = append(args, q.AccountID)
	}

	switch q.Filter {
	case "unread":
		where = append(where, "m.is_read = 0")
	case "otp":
		where = append(where, "m.otp_code != ''")
	case "starred":
		where = append(where, "m.is_starred = 1")
	}

	kw := strings.TrimSpace(q.Search)
	if kw != "" {
		// SQLite trigram FTS5 在字符数 >= 3 时走倒排索引，短于 3 字符走 LIKE 精确子串匹配
		if utf8.RuneCountInString(kw) >= 3 {
			escaped := `"` + strings.ReplaceAll(kw, `"`, `""`) + `"`
			where = append(where, "(m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?) OR a.email LIKE ?)")
			args = append(args, escaped, "%"+kw+"%")
		} else {
			like := "%" + kw + "%"
			where = append(where, "(m.subject LIKE ? OR m.from_name LIKE ? OR m.from_address LIKE ? OR m.text_body LIKE ? OR m.otp_code LIKE ? OR a.email LIKE ?)")
			args = append(args, like, like, like, like, like, like)
		}
	}

	whereSQL := strings.Join(where, " AND ")

	var total int
	countSQL := fmt.Sprintf(`
		SELECT COUNT(*)
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE %s
	`, whereSQL)
	if err := s.readDB.QueryRow(countSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	listSQL := fmt.Sprintf(`
		SELECT
			m.id, m.account_id, a.email, a.display_name, a.provider,
			m.mailbox, m.uid, m.remote_uid, m.message_id, m.subject, m.from_name, m.from_address,
			m.to_address, m.received_at, m.snippet, m.otp_code, m.verify_url, m.direction,
			m.is_read, m.is_starred, m.has_attachments, m.raw_size
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE %s
		ORDER BY m.received_at DESC, m.id DESC
		LIMIT ? OFFSET ?
	`, whereSQL)

	listArgs := append(append([]any{}, args...), q.Limit, q.Offset)
	rows, err := s.readDB.Query(listSQL, listArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	list := make([]MessageSummary, 0)
	for rows.Next() {
		var item MessageSummary
		var uid, remoteUID int64
		var isRead, isStarred, hasAtt int
		if err := rows.Scan(
			&item.ID, &item.AccountID, &item.AccountEmail, &item.AccountName, &item.AccountProvider,
			&item.Mailbox, &uid, &remoteUID, &item.MessageID, &item.Subject, &item.FromName, &item.FromAddress,
			&item.ToAddress, &item.ReceivedAt, &item.Snippet, &item.OTPCode, &item.VerifyURL, &item.Direction,
			&isRead, &isStarred, &hasAtt, &item.RawSize,
		); err != nil {
			return nil, 0, err
		}
		item.UID = resolveEffectiveUID(uid, remoteUID)
		if item.Mailbox == "" {
			item.Mailbox = "INBOX"
		}
		if item.Direction == "" {
			item.Direction = "inbound"
		}
		item.IsRead = isRead != 0
		item.IsStarred = isStarred != 0
		item.HasAttachments = hasAtt != 0
		list = append(list, item)
	}
	return list, total, rows.Err()
}

// GetMessage 获取单封邮件完整详情与附件清单
func (s *Store) GetMessage(id int64) (*MessageDetail, error) {
	var d MessageDetail
	var uid, remoteUID int64
	var isRead, isStarred, hasAtt int

	err := s.readDB.QueryRow(`
		SELECT
			m.id, m.account_id, a.email, a.display_name, a.provider,
			m.mailbox, m.uid, m.remote_uid, m.message_id, m.subject, m.from_name, m.from_address,
			m.to_address, m.received_at, m.snippet, m.otp_code, m.verify_url, m.direction,
			m.is_read, m.is_starred, m.has_attachments, m.raw_size,
			m.text_body, m.html_body, m.translated_subject, m.translated_body, m.translated_html
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.id = ? AND m.is_deleted = 0
	`, id).Scan(
		&d.ID, &d.AccountID, &d.AccountEmail, &d.AccountName, &d.AccountProvider,
		&d.Mailbox, &uid, &remoteUID, &d.MessageID, &d.Subject, &d.FromName, &d.FromAddress,
		&d.ToAddress, &d.ReceivedAt, &d.Snippet, &d.OTPCode, &d.VerifyURL, &d.Direction,
		&isRead, &isStarred, &hasAtt, &d.RawSize,
		&d.TextBody, &d.HTMLBody, &d.TranslatedSubject, &d.TranslatedBody, &d.TranslatedHTML,
	)
	if err == sql.ErrNoRows {
		return nil, errors.New("邮件不存在或已删除")
	}
	if err != nil {
		return nil, err
	}
	d.UID = resolveEffectiveUID(uid, remoteUID)
	if d.Mailbox == "" {
		d.Mailbox = "INBOX"
	}
	if d.Direction == "" {
		d.Direction = "inbound"
	}
	d.IsRead = isRead != 0
	d.IsStarred = isStarred != 0
	d.HasAttachments = hasAtt != 0
	d.HasRemoteImages = DetectRemoteImages(d.HTMLBody)
	d.HasTranslatedHTML = strings.TrimSpace(d.TranslatedHTML) != ""

	attRows, err := s.readDB.Query(`
		SELECT id, message_id, part_id, encoding, filename, content_type, content_id, is_inline, size, local_path
		FROM attachments
		WHERE message_id = ?
		ORDER BY id ASC
	`, id)
	if err != nil {
		return nil, err
	}
	defer attRows.Close()

	d.Attachments = make([]Attachment, 0)
	for attRows.Next() {
		var a Attachment
		var inline int
		if err := attRows.Scan(
			&a.ID, &a.MessageID, &a.PartID, &a.Encoding, &a.Filename,
			&a.ContentType, &a.ContentID, &inline, &a.Size, &a.LocalPath,
		); err != nil {
			return nil, err
		}
		a.AccountID = d.AccountID
		a.Mailbox = d.Mailbox
		a.MessageUID = d.UID
		a.IsInline = inline != 0
		a.Cached = a.LocalPath != ""
		d.Attachments = append(d.Attachments, a)
	}
	if err := attRows.Err(); err != nil {
		return nil, err
	}
	d.HTMLBody = RewriteCIDReferences(d.ID, d.HTMLBody, d.Attachments)
	d.TranslatedHTML = RewriteCIDReferences(d.ID, d.TranslatedHTML, d.Attachments)
	return &d, nil
}

// GetAttachment 查询单个附件详情及所属账号、文件夹和邮件 UID（用于按需回源下载）
func (s *Store) GetAttachment(messageID, attID int64) (*Attachment, error) {
	var a Attachment
	var uid, remoteUID int64
	var inline int
	err := s.readDB.QueryRow(`
		SELECT
			att.id, att.message_id, m.account_id, m.mailbox, m.uid, m.remote_uid,
			att.part_id, att.encoding, att.filename, att.content_type,
			att.content_id, att.is_inline, att.size, att.local_path
		FROM attachments att
		JOIN messages m ON m.id = att.message_id
		WHERE att.message_id = ? AND att.id = ? AND m.is_deleted = 0
	`, messageID, attID).Scan(
		&a.ID, &a.MessageID, &a.AccountID, &a.Mailbox, &uid, &remoteUID,
		&a.PartID, &a.Encoding, &a.Filename, &a.ContentType,
		&a.ContentID, &inline, &a.Size, &a.LocalPath,
	)
	if err == sql.ErrNoRows {
		return nil, errors.New("附件不存在")
	}
	if err != nil {
		return nil, err
	}
	if a.Mailbox == "" {
		a.Mailbox = "INBOX"
	}
	a.MessageUID = resolveEffectiveUID(uid, remoteUID)
	a.IsInline = inline != 0
	a.Cached = a.LocalPath != ""
	return &a, nil
}

// UpdateAttachmentLocalPath 记录按需拉取后的本地附件缓存文件路径
func (s *Store) UpdateAttachmentLocalPath(attID int64, localPath string, size int64) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err := s.writeDB.Exec(`
		UPDATE attachments SET local_path = ?, size = CASE WHEN ? > 0 THEN ? ELSE size END WHERE id = ?
	`, localPath, size, size, attID)
	return err
}

// SaveMessageTranslation 持久化保存单封邮件的中文标题、纯文本与富文本 HTML 译文缓存
func (s *Store) SaveMessageTranslation(messageID int64, translatedSubject, translatedBody, translatedHTML string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err := s.writeDB.Exec(`
		UPDATE messages SET translated_subject = ?, translated_body = ?, translated_html = ? WHERE id = ?
	`, translatedSubject, translatedBody, translatedHTML, messageID)
	return err
}

// MessageFlagTarget 返回需要同步回远端 IMAP 服务器的账号、文件夹与真实 UID
type MessageFlagTarget struct {
	AccountID int64
	Mailbox   string
	UID       uint32
}

// SetMessagesRead 批量修改邮件已读/未读状态并返回对应的远端同步目标
func (s *Store) SetMessagesRead(ids []int64, read bool) ([]MessageFlagTarget, error) {
	return s.updateMessageBoolColumn(ids, "is_read", read)
}

// SetMessagesStarred 批量修改邮件星标状态并返回对应的远端同步目标
func (s *Store) SetMessagesStarred(ids []int64, starred bool) ([]MessageFlagTarget, error) {
	return s.updateMessageBoolColumn(ids, "is_starred", starred)
}

// SoftDeleteMessages 将邮件标为已删除（保留 UID 防止下次增量同步重复拉回，也可同步远端删除标记）
func (s *Store) SoftDeleteMessages(ids []int64) ([]MessageFlagTarget, error) {
	return s.updateMessageBoolColumn(ids, "is_deleted", true)
}

// MarkAllRead 将指定账号（0 代表全部账号）的所有未读邮件一键标为已读
func (s *Store) MarkAllRead(accountID int64) ([]MessageFlagTarget, error) {
	var rows *sql.Rows
	var err error
	if accountID > 0 {
		rows, err = s.readDB.Query(`SELECT id FROM messages WHERE account_id = ? AND is_deleted = 0 AND is_read = 0`, accountID)
	} else {
		rows, err = s.readDB.Query(`SELECT id FROM messages WHERE is_deleted = 0 AND is_read = 0`)
	}
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if scanErr := rows.Scan(&id); scanErr == nil {
			ids = append(ids, id)
		}
	}
	_ = rows.Close()
	if len(ids) == 0 {
		return nil, nil
	}
	return s.SetMessagesRead(ids, true)
}

const sqliteMaxIDChunk = 500

func (s *Store) updateMessageBoolColumn(ids []int64, col string, val bool) ([]MessageFlagTarget, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	switch col {
	case "is_read", "is_starred", "is_deleted":
	default:
		return nil, errors.New("非法的邮件状态字段")
	}

	seen := make(map[int64]struct{}, len(ids))
	uniqIDs := make([]int64, 0, len(ids))
	for _, id := range ids {
		if id <= 0 {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		uniqIDs = append(uniqIDs, id)
	}
	if len(uniqIDs) == 0 {
		return nil, nil
	}

	var targets []MessageFlagTarget
	for start := 0; start < len(uniqIDs); start += sqliteMaxIDChunk {
		end := start + sqliteMaxIDChunk
		if end > len(uniqIDs) {
			end = len(uniqIDs)
		}
		chunk := uniqIDs[start:end]
		placeholders := make([]string, len(chunk))
		idArgs := make([]any, len(chunk))
		for i, id := range chunk {
			placeholders[i] = "?"
			idArgs[i] = id
		}
		inClause := strings.Join(placeholders, ",")

		rows, err := s.readDB.Query(fmt.Sprintf(`SELECT account_id, mailbox, uid, remote_uid FROM messages WHERE id IN (%s)`, inClause), idArgs...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var t MessageFlagTarget
			var uid, remoteUID int64
			if err := rows.Scan(&t.AccountID, &t.Mailbox, &uid, &remoteUID); err == nil {
				effUID := resolveEffectiveUID(uid, remoteUID)
				if effUID > 0 {
					if t.Mailbox == "" {
						t.Mailbox = "INBOX"
					}
					t.UID = effUID
					targets = append(targets, t)
				}
			}
		}
		_ = rows.Close()
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	valInt := boolToInt(val)
	for start := 0; start < len(uniqIDs); start += sqliteMaxIDChunk {
		end := start + sqliteMaxIDChunk
		if end > len(uniqIDs) {
			end = len(uniqIDs)
		}
		chunk := uniqIDs[start:end]
		placeholders := make([]string, len(chunk))
		args := make([]any, 0, len(chunk)+1)
		args = append(args, valInt)
		for i, id := range chunk {
			placeholders[i] = "?"
			args = append(args, id)
		}
		inClause := strings.Join(placeholders, ",")
		if _, err := tx.Exec(fmt.Sprintf(`UPDATE messages SET %s = ? WHERE id IN (%s)`, col, inClause), args...); err != nil {
			_ = tx.Rollback()
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return targets, nil
}

// GetOverviewCounts 返回侧边栏全局统计角标
func (s *Store) GetOverviewCounts() (OverviewCounts, error) {
	var c OverviewCounts
	err := s.readDB.QueryRow(`
		SELECT
			COUNT(*),
			COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN otp_code != '' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN is_starred = 1 THEN 1 ELSE 0 END), 0)
		FROM messages
		WHERE is_deleted = 0
	`).Scan(&c.Total, &c.Unread, &c.OTP, &c.Starred)
	return c, err
}

// MaxMessageID 返回当前数据库中最大的邮件主键 ID（用于跨进程共享数据库时的实时增量观测）
func (s *Store) MaxMessageID() (int64, error) {
	var maxID int64
	err := s.readDB.QueryRow(`SELECT COALESCE(MAX(id), 0) FROM messages`).Scan(&maxID)
	return maxID, err
}

// ListSyncedRemoteUIDs 返回指定账号在指定文件夹下本地已存（含已软删除）的全部有效远端正数 UID 集合，用于全量历史差集回填去重
func (s *Store) ListSyncedRemoteUIDs(accountID int64, mailbox string) (map[uint32]struct{}, error) {
	mbox := strings.TrimSpace(mailbox)
	if mbox == "" {
		mbox = "INBOX"
	}
	rows, err := s.readDB.Query(`
		SELECT uid, remote_uid
		FROM messages
		WHERE account_id = ? AND (LOWER(mailbox) = LOWER(?) OR (? = 'INBOX' AND mailbox = ''))
	`, accountID, mbox, strings.ToUpper(mbox))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	set := make(map[uint32]struct{})
	for rows.Next() {
		var uid, remoteUID int64
		if err := rows.Scan(&uid, &remoteUID); err != nil {
			return nil, err
		}
		if uid < 0 && remoteUID <= 0 {
			continue
		}
		eff := resolveEffectiveUID(uid, remoteUID)
		if eff > 0 {
			set[eff] = struct{}{}
		}
	}
	return set, rows.Err()
}

// ListMessagesAfterID 按主键升序返回 id > afterID 的新入库邮件（供 SSE 水位补齐使用）
func (s *Store) ListMessagesAfterID(afterID int64, limit int) ([]MessageSummary, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	rows, err := s.readDB.Query(`
		SELECT
			m.id, m.account_id, a.email, a.display_name, a.provider,
			m.mailbox, m.uid, m.remote_uid, m.message_id, m.subject, m.from_name, m.from_address,
			m.to_address, m.received_at, m.snippet, m.otp_code, m.verify_url, m.direction,
			m.is_read, m.is_starred, m.has_attachments, m.raw_size
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.id > ? AND m.is_deleted = 0
		ORDER BY m.id ASC
		LIMIT ?
	`, afterID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []MessageSummary
	for rows.Next() {
		var item MessageSummary
		var uid, remoteUID int64
		var isRead, isStarred, hasAtt int
		if err := rows.Scan(
			&item.ID, &item.AccountID, &item.AccountEmail, &item.AccountName, &item.AccountProvider,
			&item.Mailbox, &uid, &remoteUID, &item.MessageID, &item.Subject, &item.FromName, &item.FromAddress,
			&item.ToAddress, &item.ReceivedAt, &item.Snippet, &item.OTPCode, &item.VerifyURL, &item.Direction,
			&isRead, &isStarred, &hasAtt, &item.RawSize,
		); err != nil {
			return nil, err
		}
		item.UID = resolveEffectiveUID(uid, remoteUID)
		if item.Mailbox == "" {
			item.Mailbox = "INBOX"
		}
		if item.Direction == "" {
			item.Direction = "inbound"
		}
		item.IsRead = isRead != 0
		item.IsStarred = isStarred != 0
		item.HasAttachments = hasAtt != 0
		list = append(list, item)
	}
	return list, rows.Err()
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
