package store

import (
	"database/sql"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

func appendSearchCondition(where *[]string, args *[]any, rawSearch string) {
	kw := strings.TrimSpace(rawSearch)
	if kw == "" {
		return
	}
	if utf8.RuneCountInString(kw) >= 3 {
		escaped := `"` + strings.ReplaceAll(kw, `"`, `""`) + `"`
		*where = append(*where, "(m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?) OR a.email LIKE ?)")
		*args = append(*args, escaped, "%"+kw+"%")
	} else {
		like := "%" + kw + "%"
		*where = append(*where, "(m.subject LIKE ? OR m.from_name LIKE ? OR m.from_address LIKE ? OR m.to_address LIKE ? OR m.text_body LIKE ? OR m.otp_code LIKE ? OR a.email LIKE ?)")
		*args = append(*args, like, like, like, like, like, like, like)
	}
}

// ListChatMessages 查询单个会话/频道内的聊天气泡消息流及联系人透视数据（含收发双向、历史 OTP 与往来非内联附件）
func (s *Store) ListChatMessages(q ChatMessageQuery) ([]ChatBubbleMessage, int, error) {
	if q.Limit <= 0 || q.Limit > 150 {
		q.Limit = 40
	}
	if q.Offset < 0 {
		q.Offset = 0
	}

	where := []string{"m.is_deleted = 0"}
	var args []any

	if strings.TrimSpace(q.SenderKey) != "" {
		where = append(where, fmt.Sprintf("(%s) = ?", SenderKeyExpr))
		args = append(args, strings.ToLower(strings.TrimSpace(q.SenderKey)))
	}
	if q.AccountID > 0 {
		where = append(where, "m.account_id = ?")
		args = append(args, q.AccountID)
	}
	switch q.Filter {
	case "unread":
		where = append(where, "m.is_read = 0")
	case "otp":
		where = append(where, "m.otp_code != ''")
	case "otp_all":
		where = append(where, "(m.otp_code != '' OR m.verify_url != '')")
	case "otp_fresh":
		where = append(where, "(m.otp_code != '' OR m.verify_url != '')")
		where = append(where, "m.received_at >= ?")
		args = append(args, time.Now().Add(-24*time.Hour).UTC())
		where = append(where, "(CAST(strftime('%s','now') AS INTEGER) - CAST(strftime('%s', SUBSTR(m.received_at, 1, 19)) AS INTEGER)) <= (CASE WHEN m.otp_ttl_sec > 0 THEN m.otp_ttl_sec ELSE 600 END)")
	case "otp_unconsumed":
		where = append(where, "(m.otp_code != '' OR m.verify_url != '')")
		where = append(where, "m.otp_consumed_at = 0")
	case "starred":
		where = append(where, "m.is_starred = 1")
	}
	appendSearchCondition(&where, &args, q.Search)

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
	if total == 0 {
		return []ChatBubbleMessage{}, 0, nil
	}

	listSQL := fmt.Sprintf(`
		SELECT
			%s,
			m.text_body, m.html_body,
			m.translated_subject,
			m.translated_body,
			m.translated_html
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE %s
		ORDER BY m.received_at DESC, m.id DESC
		LIMIT ? OFFSET ?
	`, messageSummaryColumns("m", "a"), whereSQL)

	listArgs := append(append([]any{}, args...), q.Limit, q.Offset)
	rows, err := s.readDB.Query(listSQL, listArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	items := make([]ChatBubbleMessage, 0)
	var msgIDs []any
	var placeholders []string
	idxByID := make(map[int64]int)

	for rows.Next() {
		var item ChatBubbleMessage
		var rawHTML, rawTransHTML string
		summary, err := scanMessageSummary(
			rows,
			&item.TextBody, &rawHTML, &item.TranslatedSubject, &item.TranslatedBody, &rawTransHTML,
		)
		if err != nil {
			return nil, 0, err
		}
		item.MessageSummary = summary
		trimmedHTML := strings.TrimSpace(rawHTML)
		trimmedTransHTML := strings.TrimSpace(rawTransHTML)
		item.HasHTML = trimmedHTML != ""
		item.HasRemoteImages = DetectRemoteImages(rawHTML)
		item.HasTranslatedHTML = trimmedTransHTML != ""
		if item.HasHTML {
			if len(rawHTML) <= maxBubbleHTMLBytes {
				item.HTMLBody = rawHTML
			} else {
				item.HTMLTruncated = true
			}
		}
		if item.HasTranslatedHTML && len(rawTransHTML) <= maxBubbleHTMLBytes {
			item.TranslatedHTML = rawTransHTML
		}
		item.SenderKey = ComputeConversationKey(item.Direction, item.FromAddress, item.FromName, item.ToAddress)
		item.Attachments = []Attachment{}

		if utf8.RuneCountInString(item.TextBody) > maxBubbleTextRunes {
			runes := []rune(item.TextBody)
			item.TextBody = string(runes[:maxBubbleTextRunes])
			item.TextTruncated = true
		}

		idxByID[item.ID] = len(items)
		items = append(items, item)
		needsAttLookup := item.HasAttachments ||
			strings.Contains(strings.ToLower(item.HTMLBody), "cid:") ||
			strings.Contains(strings.ToLower(item.TranslatedHTML), "cid:")
		if needsAttLookup {
			msgIDs = append(msgIDs, item.ID)
			placeholders = append(placeholders, "?")
		}
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	if len(msgIDs) > 0 {
		attSQL := fmt.Sprintf(`
			SELECT id, message_id, part_id, encoding, filename, content_type, content_id, is_inline, size, local_path
			FROM attachments
			WHERE message_id IN (%s)
			ORDER BY id ASC
		`, strings.Join(placeholders, ","))
		attRows, attErr := s.readDB.Query(attSQL, msgIDs...)
		if attErr == nil {
			allAttsByMsg := make(map[int64][]Attachment, len(msgIDs))
			for attRows.Next() {
				var a Attachment
				var inline int
				if scanErr := attRows.Scan(
					&a.ID, &a.MessageID, &a.PartID, &a.Encoding, &a.Filename,
					&a.ContentType, &a.ContentID, &inline, &a.Size, &a.LocalPath,
				); scanErr == nil {
					a.IsInline = inline != 0
					a.Cached = a.LocalPath != ""
					if idx, ok := idxByID[a.MessageID]; ok {
						a.AccountID = items[idx].AccountID
						a.MessageUID = items[idx].UID
						allAttsByMsg[a.MessageID] = append(allAttsByMsg[a.MessageID], a)
						if !a.IsInline {
							items[idx].Attachments = append(items[idx].Attachments, a)
						}
					}
				}
			}
			_ = attRows.Close()
			for msgID, atts := range allAttsByMsg {
				if idx, ok := idxByID[msgID]; ok {
					if items[idx].HTMLBody != "" {
						items[idx].HTMLBody = RewriteCIDReferences(msgID, items[idx].HTMLBody, atts)
					}
					if items[idx].TranslatedHTML != "" {
						items[idx].TranslatedHTML = RewriteCIDReferences(msgID, items[idx].TranslatedHTML, atts)
					}
				}
			}
		}
	}

	return items, total, nil
}

// MarkSenderRead 将指定发件人会话内的全部未读邮件标为已读
func (s *Store) MarkSenderRead(senderKey string, accountID int64) ([]MessageFlagTarget, error) {
	key := strings.ToLower(strings.TrimSpace(senderKey))
	if key == "" {
		return nil, nil
	}

	query := fmt.Sprintf(`
		SELECT m.id
		FROM messages m
		WHERE m.is_deleted = 0 AND m.is_read = 0 AND (%s) = ?
	`, SenderKeyExpr)
	args := []any{key}
	if accountID > 0 {
		query += " AND m.account_id = ?"
		args = append(args, accountID)
	}

	rows, err := s.readDB.Query(query, args...)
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

// MarkOTPRead 将未读验证码邮件一键标为已读
func (s *Store) MarkOTPRead(accountID int64) ([]MessageFlagTarget, error) {
	var rows *sql.Rows
	var err error
	if accountID > 0 {
		rows, err = s.readDB.Query(`SELECT id FROM messages WHERE account_id = ? AND is_deleted = 0 AND is_read = 0 AND otp_code != ''`, accountID)
	} else {
		rows, err = s.readDB.Query(`SELECT id FROM messages WHERE is_deleted = 0 AND is_read = 0 AND otp_code != ''`)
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

// QueryAutomationMessages 供外部脚本 Token API 按收件号、发件人关键字与时间窗口检索最新验证码/确认链接邮件
func (s *Store) QueryAutomationMessages(toEmail, senderKw string, since time.Time, onlyOTPOrVerify, onlyUnread bool, limit int) ([]MessageSummary, error) {
	return s.QueryAutomationMessagesAfter(toEmail, senderKw, since, 0, onlyOTPOrVerify, onlyUnread, limit)
}

// QueryAutomationMessagesAfter 支持通过 afterID 过滤旧邮件，配合长轮询 wait 精准捕获新到达的验证码
func (s *Store) QueryAutomationMessagesAfter(toEmail, senderKw string, since time.Time, afterID int64, onlyOTPOrVerify, onlyUnread bool, limit int) ([]MessageSummary, error) {
	if limit <= 0 || limit > 50 {
		limit = 10
	}
	where := []string{"m.is_deleted = 0", "m.direction != 'outbound'"}
	var args []any

	if afterID > 0 {
		where = append(where, "m.id > ?")
		args = append(args, afterID)
	}
	if to := strings.ToLower(strings.TrimSpace(toEmail)); to != "" {
		if at := strings.IndexByte(to, '@'); at > 0 && at < len(to)-1 && !strings.ContainsAny(to, " %*,;<>") {
			// 完整邮箱地址按独立收件项边界精确匹配（INSTR 无通配符歧义，杜绝 1@d.com 误命中 21@d.com 串码）
			where = append(where, "(LOWER(a.email) = ? OR INSTR(',' || REPLACE(REPLACE(REPLACE(REPLACE(LOWER(m.to_address), '<', ','), '>', ','), ';', ','), ' ', '') || ',', ',' || ? || ',') > 0)")
			args = append(args, to, to)
		} else {
			like := "%" + to + "%"
			where = append(where, "(LOWER(a.email) LIKE ? OR LOWER(m.to_address) LIKE ?)")
			args = append(args, like, like)
		}
	}
	if sk := strings.ToLower(strings.TrimSpace(senderKw)); sk != "" {
		like := "%" + sk + "%"
		where = append(where, "(LOWER(m.from_address) LIKE ? OR LOWER(m.from_name) LIKE ? OR LOWER(m.subject) LIKE ?)")
		args = append(args, like, like, like)
	}
	if !since.IsZero() {
		where = append(where, "m.received_at >= ?")
		args = append(args, since.UTC())
	}
	if onlyOTPOrVerify {
		where = append(where, "(m.otp_code != '' OR m.verify_url != '')")
	}
	if onlyUnread {
		where = append(where, "m.is_read = 0")
	}

	args = append(args, limit)
	sqlStr := fmt.Sprintf(`
		SELECT %s
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE %s
		ORDER BY m.received_at DESC, m.id DESC
		LIMIT ?
	`, messageSummaryColumns("m", "a"), strings.Join(where, " AND "))

	rows, err := s.readDB.Query(sqlStr, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]MessageSummary, 0)
	for rows.Next() {
		item, err := scanMessageSummary(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}
