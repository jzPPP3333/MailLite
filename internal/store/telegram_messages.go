package store

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

// appendSearchCondition 追加搜索条件并返回是否真正命中了有效过滤项；
// 分词后为空（如仅输入空算子）时调用方仍需维持默认可见范围隔离。
func appendSearchCondition(where *[]string, args *[]any, rawSearch string) (bool, error) {
	kw := strings.TrimSpace(rawSearch)
	if kw == "" {
		return false, nil
	}
	conds, condArgs, _, err := buildSearchConditions(kw)
	if err != nil {
		return false, err
	}
	if len(conds) == 0 {
		return false, nil
	}
	*where = append(*where, conds...)
	*args = append(*args, condArgs...)
	return true, nil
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
	} else {
		where = append(where, "a.exclude_from_unified = 0")
	}
	filterNorm := strings.ToLower(strings.TrimSpace(q.Filter))
	switch filterNorm {
	case "unread":
		where = append(where, "m.is_read = 0")
	case "otp":
		where = append(where, "(m.otp_code != '' OR m.verify_url != '')")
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
	case "spam":
		where = append(where, sqlSpamCondition("m"))
	}
	hasSearch, err := appendSearchCondition(&where, &args, q.Search)
	if err != nil {
		return nil, 0, err
	}

	baseWhereSQL := strings.Join(where, " AND ")
	whereSQL := baseWhereSQL
	if !hasSearch && filterNorm != "spam" {
		whereSQL = baseWhereSQL + " AND " + sqlTGDefaultVisibleCondition("m")
	}

	queryCtx := context.Background()
	var cancel context.CancelFunc
	if hasSearch {
		queryCtx, cancel = context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
	}

	var total int
	queryCount := func(condSQL string) error {
		countSQL := fmt.Sprintf(`
			SELECT COUNT(*)
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s
		`, condSQL)
		return s.readDB.QueryRowContext(queryCtx, countSQL, args...).Scan(&total)
	}
	if err := queryCount(whereSQL); err != nil {
		return nil, 0, err
	}
	// 若用户通过全局搜索点进了仅含普通 Spam 邮件的发件人对话，自动穿透回退展示该会话内容，避免空白聊天室
	if total == 0 && !hasSearch && strings.TrimSpace(q.SenderKey) != "" && whereSQL != baseWhereSQL {
		whereSQL = baseWhereSQL
		if err := queryCount(whereSQL); err != nil {
			return nil, 0, err
		}
	}
	if total == 0 {
		return []ChatBubbleMessage{}, 0, nil
	}

	listSQL := fmt.Sprintf(`
		SELECT
			%s,
			m.in_reply_to, m.references_header,
			m.text_body, m.html_body,
			m.translated_subject,
			m.translated_body,
			m.translated_html,
			COALESCE(m.list_unsubscribe, ''),
			COALESCE(m.list_unsubscribe_post, ''),
			COALESCE(m.dkim_status, '')
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE %s
		ORDER BY m.received_at DESC, m.id DESC
		LIMIT ? OFFSET ?
	`, messageSummaryColumns("m", "a"), whereSQL)

	listArgs := append(append([]any{}, args...), q.Limit, q.Offset)
	rows, err := s.readDB.QueryContext(queryCtx, listSQL, listArgs...)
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
			&item.InReplyTo, &item.References,
			&item.TextBody, &rawHTML, &item.TranslatedSubject, &item.TranslatedBody, &rawTransHTML,
			&item.ListUnsubscribe, &item.ListUnsubscribePost, &item.DKIMStatus,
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
			SELECT id, message_id, remote_att_id, part_id, encoding, filename, content_type, content_id, is_inline, size, local_path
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
					&a.ID, &a.MessageID, &a.RemoteAttID, &a.PartID, &a.Encoding, &a.Filename,
					&a.ContentType, &a.ContentID, &inline, &a.Size, &a.LocalPath,
				); scanErr == nil {
					a.IsInline = inline != 0
					a.Cached = a.LocalPath != ""
					if idx, ok := idxByID[a.MessageID]; ok {
						a.AccountID = items[idx].AccountID
						a.MessageUID = items[idx].UID
						a.Transport = items[idx].Transport
						a.MessageRemoteID = items[idx].RemoteID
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

	s.populateChatReplyPreviews(items)

	return items, total, nil
}

type replyCandidate struct {
	ID             int64
	AccountID      int64
	UID            uint32
	MessageID      string
	SenderKey      string
	Direction      string
	FromName       string
	FromAddress    string
	AccountName    string
	AccountEmail   string
	Subject        string
	Snippet        string
	ReceivedAt     time.Time
	HasAttachments bool
	Attachments    []Attachment
	Transport      string
	RemoteID       string
}

func parseHeaderMessageIDTokens(raw string) []string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	var out []string
	// 优先提取标准 <...> 包裹的 Message-ID，同时兼容无尖括号的空格/逗号分隔格式
	i := 0
	for i < len(s) {
		for i < len(s) && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n' || s[i] == ',') {
			i++
		}
		if i >= len(s) {
			break
		}
		if s[i] == '<' {
			end := strings.IndexByte(s[i+1:], '>')
			if end >= 0 {
				tok := strings.ToLower(NormalizeMessageID(s[i+1 : i+1+end]))
				if tok != "" {
					out = append(out, tok)
				}
				i = i + 1 + end + 1
				continue
			}
		}
		start := i
		for i < len(s) && s[i] != ' ' && s[i] != '\t' && s[i] != '\r' && s[i] != '\n' && s[i] != ',' && s[i] != '<' && s[i] != '>' {
			i++
		}
		tok := strings.ToLower(NormalizeMessageID(s[start:i]))
		if tok != "" {
			out = append(out, tok)
		}
		if i < len(s) && s[i] == '>' {
			i++
		}
	}
	return out
}

// extractReplyParentMessageIDs 按优先级提取回复所指向的父邮件规范 Message-ID 列表：
// In-Reply-To（倒序优先） > References（按 RFC 5322 倒序优先最近父邮件），并附带兼容腾讯企业邮 <HEX>+ 前缀剥离后的后缀。
func extractReplyParentMessageIDs(inReplyTo, references string) []string {
	seen := make(map[string]struct{}, 6)
	var ordered []string
	push := func(clean string) {
		if clean == "" {
			return
		}
		if _, ok := seen[clean]; !ok {
			seen[clean] = struct{}{}
			ordered = append(ordered, clean)
		}
		if stripped := strings.ToLower(stripMessageIDServerPrefix(clean)); stripped != "" {
			if _, ok := seen[stripped]; !ok {
				seen[stripped] = struct{}{}
				ordered = append(ordered, stripped)
			}
		}
	}

	irtTokens := parseHeaderMessageIDTokens(inReplyTo)
	for i := len(irtTokens) - 1; i >= 0; i-- {
		push(irtTokens[i])
	}
	refTokens := parseHeaderMessageIDTokens(references)
	for i := len(refTokens) - 1; i >= 0; i-- {
		push(refTokens[i])
	}
	return ordered
}

func registerReplyCandidate(byKey map[string][]*replyCandidate, cand *replyCandidate) {
	if cand == nil {
		return
	}
	clean := strings.ToLower(NormalizeMessageID(cand.MessageID))
	if clean == "" {
		return
	}
	appendUnique := func(key string) {
		if key == "" {
			return
		}
		for _, existing := range byKey[key] {
			if existing.ID == cand.ID {
				return
			}
		}
		byKey[key] = append(byKey[key], cand)
	}
	appendUnique(clean)
	if stripped := strings.ToLower(stripMessageIDServerPrefix(clean)); stripped != "" {
		appendUnique(stripped)
	}
}

func pickBestReplyCandidate(child ChatBubbleMessage, candKeys []string, byKey map[string][]*replyCandidate) *replyCandidate {
	childCleanID := strings.ToLower(NormalizeMessageID(child.MessageID))
	for _, key := range candKeys {
		cands := byKey[key]
		if len(cands) == 0 {
			continue
		}
		var best *replyCandidate
		bestScore := -1 << 30
		for _, cand := range cands {
			if cand.ID == child.ID {
				continue
			}
			candCleanID := strings.ToLower(NormalizeMessageID(cand.MessageID))
			if childCleanID != "" && candCleanID == childCleanID {
				continue
			}
			score := 0
			if cand.SenderKey != "" && cand.SenderKey == child.SenderKey {
				score += 100
			}
			if cand.AccountID == child.AccountID {
				score += 40
			}
			if !cand.ReceivedAt.After(child.ReceivedAt.Add(5 * time.Minute)) {
				score += 20
			}
			if best == nil || score > bestScore || (score == bestScore && cand.ReceivedAt.After(best.ReceivedAt)) {
				best = cand
				bestScore = score
			}
		}
		if best != nil {
			return best
		}
	}
	return nil
}

func (s *Store) populateChatReplyPreviews(items []ChatBubbleMessage) {
	if len(items) == 0 {
		return
	}

	byKey := make(map[string][]*replyCandidate, len(items))
	for i := range items {
		it := &items[i]
		if strings.TrimSpace(it.MessageID) == "" {
			continue
		}
		registerReplyCandidate(byKey, &replyCandidate{
			ID:             it.ID,
			AccountID:      it.AccountID,
			UID:            it.UID,
			MessageID:      it.MessageID,
			SenderKey:      it.SenderKey,
			Direction:      it.Direction,
			FromName:       it.FromName,
			FromAddress:    it.FromAddress,
			AccountName:    it.AccountName,
			AccountEmail:   it.AccountEmail,
			Subject:        it.Subject,
			Snippet:        it.Snippet,
			ReceivedAt:     it.ReceivedAt,
			HasAttachments: it.HasAttachments,
			Attachments:    it.Attachments,
		})
	}

	candKeysByIdx := make([][]string, len(items))
	missingSet := make(map[string]struct{})
	var missingKeys []string
	for i := range items {
		keys := extractReplyParentMessageIDs(items[i].InReplyTo, items[i].References)
		if len(keys) == 0 {
			continue
		}
		candKeysByIdx[i] = keys
		if pickBestReplyCandidate(items[i], keys, byKey) != nil {
			continue
		}
		for _, k := range keys {
			if _, seen := missingSet[k]; !seen {
				missingSet[k] = struct{}{}
				missingKeys = append(missingKeys, k)
			}
		}
	}

	remoteByID := make(map[int64]*replyCandidate)
	scanRemoteRows := func(rows *sql.Rows) {
		defer rows.Close()
		for rows.Next() {
			var c replyCandidate
			var uid, remoteUID int64
			var hasAtt int
			var toAddr string
			if err := rows.Scan(
				&c.ID, &c.AccountID, &c.AccountEmail, &c.AccountName,
				&uid, &remoteUID, &c.MessageID, &c.Subject,
				&c.FromName, &c.FromAddress, &toAddr, &c.Direction,
				&c.Snippet, &c.ReceivedAt, &hasAtt, &c.Transport, &c.RemoteID,
			); err != nil {
				continue
			}
			c.UID = resolveEffectiveUID(uid, remoteUID)
			if c.Direction == "" {
				c.Direction = "inbound"
			}
			c.HasAttachments = hasAtt != 0
			c.SenderKey = ComputeConversationKey(c.Direction, c.FromAddress, c.FromName, toAddr)
			if existing, ok := remoteByID[c.ID]; ok {
				registerReplyCandidate(byKey, existing)
				continue
			}
			candCopy := c
			remoteByID[c.ID] = &candCopy
			registerReplyCandidate(byKey, &candCopy)
		}
	}

	if len(missingKeys) > 0 {
		placeholders := make([]string, len(missingKeys))
		args := make([]any, len(missingKeys))
		for i, k := range missingKeys {
			placeholders[i] = "?"
			args[i] = k
		}
		sqlStr := fmt.Sprintf(`
			SELECT
				m.id, m.account_id, a.email, a.display_name,
				m.uid, m.remote_uid, m.message_id, m.subject,
				m.from_name, m.from_address, m.to_address, m.direction,
				m.snippet, m.received_at, m.has_attachments, COALESCE(m.transport, 'imap'), COALESCE(m.remote_id, '')
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE m.is_deleted = 0
			  AND LOWER(TRIM(m.message_id, '<> ')) IN (%s)
			ORDER BY m.received_at DESC, m.id DESC
		`, strings.Join(placeholders, ","))
		if rows, err := s.readDB.Query(sqlStr, args...); err == nil {
			scanRemoteRows(rows)
		}

		// 兼容远端已发送归档改写带 "<HEX>+" 前缀的跨页父邮件
		var stillMissing []string
		for _, k := range missingKeys {
			if len(byKey[k]) == 0 && strings.Contains(k, "@") && len(k) >= 8 {
				stillMissing = append(stillMissing, k)
				if len(stillMissing) >= 24 {
					break
				}
			}
		}
		if len(stillMissing) > 0 {
			likeConds := make([]string, len(stillMissing))
			likeArgs := make([]any, len(stillMissing))
			for i, k := range stillMissing {
				likeConds[i] = `LOWER(TRIM(m.message_id, '<> ')) LIKE ? ESCAPE '\'`
				likeArgs[i] = "%+" + escapeSQLLike(k)
			}
			likeSQL := fmt.Sprintf(`
				SELECT
					m.id, m.account_id, a.email, a.display_name,
					m.uid, m.remote_uid, m.message_id, m.subject,
					m.from_name, m.from_address, m.to_address, m.direction,
					m.snippet, m.received_at, m.has_attachments, COALESCE(m.transport, 'imap'), COALESCE(m.remote_id, '')
				FROM messages m
				JOIN accounts a ON a.id = m.account_id
				WHERE m.is_deleted = 0
				  AND (%s)
				ORDER BY m.received_at DESC, m.id DESC
			`, strings.Join(likeConds, " OR "))
			if rows, err := s.readDB.Query(likeSQL, likeArgs...); err == nil {
				scanRemoteRows(rows)
			}
		}
	}

	// 批量补齐跨分页父邮件的非内联附件，确保引用条右侧媒体缩略图同样可见
	var remoteAttMsgIDs []any
	var remoteAttPlaceholders []string
	seenRemoteAtt := make(map[int64]struct{})
	matchedByIdx := make([]*replyCandidate, len(items))
	for i := range items {
		if len(candKeysByIdx[i]) == 0 {
			continue
		}
		matched := pickBestReplyCandidate(items[i], candKeysByIdx[i], byKey)
		if matched == nil {
			continue
		}
		matchedByIdx[i] = matched
		if rc, isRemote := remoteByID[matched.ID]; isRemote && rc.HasAttachments {
			if _, ok := seenRemoteAtt[rc.ID]; !ok {
				seenRemoteAtt[rc.ID] = struct{}{}
				remoteAttMsgIDs = append(remoteAttMsgIDs, rc.ID)
				remoteAttPlaceholders = append(remoteAttPlaceholders, "?")
			}
		}
	}

	if len(remoteAttMsgIDs) > 0 {
		attSQL := fmt.Sprintf(`
			SELECT id, message_id, remote_att_id, part_id, encoding, filename, content_type, content_id, is_inline, size, local_path
			FROM attachments
			WHERE message_id IN (%s) AND is_inline = 0
			ORDER BY id ASC
		`, strings.Join(remoteAttPlaceholders, ","))
		if attRows, err := s.readDB.Query(attSQL, remoteAttMsgIDs...); err == nil {
			for attRows.Next() {
				var a Attachment
				var inline int
				if scanErr := attRows.Scan(
					&a.ID, &a.MessageID, &a.RemoteAttID, &a.PartID, &a.Encoding, &a.Filename,
					&a.ContentType, &a.ContentID, &inline, &a.Size, &a.LocalPath,
				); scanErr == nil {
					a.IsInline = inline != 0
					a.Cached = a.LocalPath != ""
					if rc, ok := remoteByID[a.MessageID]; ok {
						a.AccountID = rc.AccountID
						a.MessageUID = rc.UID
						a.Transport = rc.Transport
						a.MessageRemoteID = rc.RemoteID
						rc.Attachments = append(rc.Attachments, a)
					}
				}
			}
			_ = attRows.Close()
		}
	}

	for i := range items {
		matched := matchedByIdx[i]
		if matched == nil {
			continue
		}
		items[i].ReplyToPreview = &ChatReplyPreview{
			ID:           matched.ID,
			Direction:    matched.Direction,
			FromName:     matched.FromName,
			FromAddress:  matched.FromAddress,
			AccountName:  matched.AccountName,
			AccountEmail: matched.AccountEmail,
			Subject:      matched.Subject,
			Snippet:      matched.Snippet,
			ReceivedAt:   matched.ReceivedAt,
			Attachments:  matched.Attachments,
		}
	}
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
		JOIN accounts a ON a.id = m.account_id
		WHERE m.is_deleted = 0 AND m.is_read = 0 AND (%s) = ?
	`, SenderKeyExpr)
	args := []any{key}
	if accountID > 0 {
		query += " AND m.account_id = ?"
		args = append(args, accountID)
	} else {
		query += " AND a.exclude_from_unified = 0"
	}

	rows, err := s.readDB.Query(query, args...)
	if err != nil {
		return nil, err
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
	if len(ids) == 0 {
		return nil, nil
	}
	return s.SetMessagesRead(ids, true)
}

// MarkSendersRead 批量将多个发件人会话内的全部未读入站邮件标为已读
func (s *Store) MarkSendersRead(senderKeys []string, accountID int64) ([]MessageFlagTarget, error) {
	seen := make(map[string]struct{}, len(senderKeys))
	keys := make([]string, 0, len(senderKeys))
	for _, raw := range senderKeys {
		key := strings.ToLower(strings.TrimSpace(raw))
		if key == "" {
			continue
		}
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		keys = append(keys, key)
	}
	if len(keys) == 0 {
		return nil, nil
	}

	idSeen := make(map[int64]struct{})
	var ids []int64
	const chunkSize = 400
	for start := 0; start < len(keys); start += chunkSize {
		end := start + chunkSize
		if end > len(keys) {
			end = len(keys)
		}
		chunk := keys[start:end]
		placeholders := make([]string, len(chunk))
		args := make([]any, 0, len(chunk)+1)
		for i, key := range chunk {
			placeholders[i] = "?"
			args = append(args, key)
		}
		query := fmt.Sprintf(`
			SELECT m.id
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE m.is_deleted = 0 AND m.is_read = 0 AND m.direction != 'outbound' AND (%s) IN (%s)
		`, SenderKeyExpr, strings.Join(placeholders, ","))
		if accountID > 0 {
			query += " AND m.account_id = ?"
			args = append(args, accountID)
		} else {
			query += " AND a.exclude_from_unified = 0"
		}
		rows, err := s.readDB.Query(query, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id int64
			if scanErr := rows.Scan(&id); scanErr != nil {
				_ = rows.Close()
				return nil, scanErr
			}
			if _, ok := idSeen[id]; !ok {
				idSeen[id] = struct{}{}
				ids = append(ids, id)
			}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
	}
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
		rows, err = s.readDB.Query(`SELECT id FROM messages WHERE account_id = ? AND is_deleted = 0 AND is_read = 0 AND (otp_code != '' OR verify_url != '')`, accountID)
	} else {
		rows, err = s.readDB.Query(`SELECT m.id FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.is_deleted = 0 AND m.is_read = 0 AND (m.otp_code != '' OR m.verify_url != '') AND a.exclude_from_unified = 0`)
	}
	if err != nil {
		return nil, err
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
	exactTo := ""
	if to := strings.ToLower(strings.TrimSpace(toEmail)); to != "" {
		if at := strings.IndexByte(to, '@'); at > 0 && at < len(to)-1 && !strings.ContainsAny(to, " %*,;<>") {
			// 完整邮箱地址：SQL 层先用宽松子串粗筛候选（避免 1sub@x 挤掉 sub@x），Go 层再按独立收件项边界精确匹配；
			// 粗筛命中不等于精确命中，必须按游标分批向后扫描直至凑齐 limit 或扫完，不能用固定上限截断导致真目标被假阳性饿死。
			exactTo = to
			where = append(where, "(LOWER(a.email) = ? OR LOWER(m.to_address) LIKE ?)")
			args = append(args, to, "%"+to+"%")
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

	if exactTo == "" {
		queryArgs := append(append([]any(nil), args...), limit)
		sqlStr := fmt.Sprintf(`
			SELECT %s
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s
			ORDER BY m.received_at DESC, m.id DESC
			LIMIT ?
		`, messageSummaryColumns("m", "a"), strings.Join(where, " AND "))
		rows, err := s.readDB.Query(sqlStr, queryArgs...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := make([]MessageSummary, 0, limit)
		for rows.Next() {
			item, err := scanMessageSummary(rows)
			if err != nil {
				return nil, err
			}
			out = append(out, item)
		}
		return out, rows.Err()
	}

	const (
		automationExactBatchSize = 200
		automationExactScanCap   = 5000
	)
	out := make([]MessageSummary, 0, limit)
	scanned := 0
	var cursorTime time.Time
	var cursorID int64
	hasCursor := false
	for len(out) < limit && scanned < automationExactScanCap {
		batchWhere := append([]string(nil), where...)
		batchArgs := append([]any(nil), args...)
		if hasCursor {
			batchWhere = append(batchWhere, "(m.received_at < ? OR (m.received_at = ? AND m.id < ?))")
			batchArgs = append(batchArgs, cursorTime.UTC(), cursorTime.UTC(), cursorID)
		}
		batchSize := automationExactBatchSize
		if remain := automationExactScanCap - scanned; batchSize > remain {
			batchSize = remain
		}
		batchArgs = append(batchArgs, batchSize)
		sqlStr := fmt.Sprintf(`
			SELECT %s
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s
			ORDER BY m.received_at DESC, m.id DESC
			LIMIT ?
		`, messageSummaryColumns("m", "a"), strings.Join(batchWhere, " AND "))
		rows, err := s.readDB.Query(sqlStr, batchArgs...)
		if err != nil {
			return nil, err
		}
		inBatch := 0
		for rows.Next() {
			item, err := scanMessageSummary(rows)
			if err != nil {
				_ = rows.Close()
				return nil, err
			}
			inBatch++
			scanned++
			cursorTime = item.ReceivedAt
			cursorID = item.ID
			hasCursor = true
			if !automationMessageMatchesExactRecipient(item, exactTo) {
				if scanned >= automationExactScanCap {
					break
				}
				continue
			}
			out = append(out, item)
			if len(out) >= limit || scanned >= automationExactScanCap {
				break
			}
		}
		rowsErr := rows.Err()
		_ = rows.Close()
		if rowsErr != nil {
			return nil, rowsErr
		}
		if inBatch < batchSize || len(out) >= limit || scanned >= automationExactScanCap {
			break
		}
	}
	return out, nil
}

// automationMessageMatchesExactRecipient 校验候选邮件是否真正投递给完整邮箱地址（账号地址或独立收件项精确相等）
func automationMessageMatchesExactRecipient(item MessageSummary, exactTo string) bool {
	if strings.EqualFold(strings.TrimSpace(item.AccountEmail), exactTo) {
		return true
	}
	for _, rec := range parseHeaderRecipientEmails(item.ToAddress) {
		if strings.EqualFold(rec, exactTo) {
			return true
		}
	}
	return false
}
