package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"hash/fnv"
	"regexp"
	"sort"
	"strings"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/otp"
)

// sqlOTPMatchCond 返回验证码视图/统计的 SQL 命中条件：
// OnlyIn 纯收件轨道包含纯确认链接（verify_url），Full 完整版保持仅匹配显式验证码（otp_code）。
func sqlOTPMatchCond(alias string) string {
	prefix := ""
	if strings.TrimSpace(alias) != "" {
		prefix = alias + "."
	}
	if config.IsLite {
		return fmt.Sprintf("(%sotp_code != '' OR %sverify_url != '')", prefix, prefix)
	}
	return fmt.Sprintf("%sotp_code != ''", prefix)
}

var (
	reRemoteImageRef  = regexp.MustCompile(`(?is)(?:<(?:img|source|video|image)\b[^>]*\b(?:src|srcset|poster|xlink:href|href)\s*=\s*["']?\s*(?:https?:)?//|(?:url|(?:-webkit-)?image-set)\s*\(\s*["']?\s*(?:https?:)?//|<link\b[^>]*\bhref\s*=\s*["']?\s*(?:https?:)?//)`)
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

// normalizeMailbox 规范化邮件所属文件夹：空白统一落为 INBOX，INBOX 大小写变体统一为大写 INBOX，
// 其他非 INBOX 文件夹保留去空白后的原始大小写（IMAP 非 INBOX 文件夹名大小写敏感）。
func normalizeMailbox(raw string) string {
	mb := strings.TrimSpace(raw)
	if mb == "" || strings.EqualFold(mb, "INBOX") {
		return "INBOX"
	}
	return mb
}

// normalizeMailboxWithDefault 用于发件箱默认文件夹场景（空返回 defaultMailbox，INBOX 变体统一为 INBOX，其他去前后空白）。
func normalizeMailboxWithDefault(raw, defaultMailbox string) string {
	mb := strings.TrimSpace(raw)
	if mb == "" {
		return defaultMailbox
	}
	if strings.EqualFold(mb, "INBOX") {
		return "INBOX"
	}
	return mb
}

// normalizeSenderKey 统一 sender_key 为小写去前后空白，保证索引等值匹配命中。
func normalizeSenderKey(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

func isSpamMailbox(mailbox string) bool {
	mb := strings.TrimSpace(mailbox)
	return mb != "" && !strings.EqualFold(mb, "INBOX")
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

func sqlBlockedSenderCondition(alias string) string {
	p := ""
	if alias != "" {
		p = alias + "."
	}
	return fmt.Sprintf("EXISTS (SELECT 1 FROM sender_prefs sp_blk WHERE sp_blk.sender_key = %[1]ssender_key AND sp_blk.is_blocked = 1)", p)
}

func sqlInboxCondition(alias string) string {
	p := ""
	if alias != "" {
		p = alias + "."
	}
	return fmt.Sprintf("%[1]sdirection != 'outbound' AND %[1]smailbox = 'INBOX' AND NOT %[2]s", p, sqlBlockedSenderCondition(alias))
}

func sqlSpamCondition(alias string) string {
	p := ""
	if alias != "" {
		p = alias + "."
	}
	return fmt.Sprintf("%[1]sdirection != 'outbound' AND (%[1]smailbox != 'INBOX' OR %[2]s)", p, sqlBlockedSenderCondition(alias))
}

// sqlTGDefaultVisibleCondition 定义 TeleMail (/tg) 默认主视图（未携带搜索词时）的可见邮件范围：
// 保留收件箱邮件、已发送往来邮件，以及垃圾箱中含有验证码、确认链接或已加星标的跨箱兜底邮件，
// 默认隔离 Spam/Junk 中的普通推广与垃圾邮件，确保与经典三栏及顶栏未读统计口径一致。
func sqlTGDefaultVisibleCondition(alias string) string {
	p := ""
	if alias != "" {
		p = alias + "."
	}
	return fmt.Sprintf(
		"(%[1]sdirection = 'outbound' OR %[1]smailbox = 'INBOX' OR %[1]sotp_code != '' OR %[1]sverify_url != '' OR %[1]sis_starred = 1)",
		p,
	)
}

// Attachment 邮件附件或内联图片元数据
type Attachment struct {
	ID              int64  `json:"id"`
	MessageID       int64  `json:"message_id"`
	AccountID       int64  `json:"account_id,omitempty"`
	Mailbox         string `json:"mailbox,omitempty"`
	MessageUID      uint32 `json:"message_uid,omitempty"`
	PartID          string `json:"part_id"`
	Encoding        string `json:"encoding,omitempty"`
	Filename        string `json:"filename"`
	ContentType     string `json:"content_type"`
	ContentID       string `json:"content_id,omitempty"`
	IsInline        bool   `json:"is_inline"`
	Size            int64  `json:"size"`
	LocalPath       string `json:"-"`
	Cached          bool   `json:"cached"`
	Transport       string `json:"transport,omitempty"`
	MessageRemoteID string `json:"message_remote_id,omitempty"`
	RemoteAttID     string `json:"remote_att_id,omitempty"`
}

// MessageSummary 用于列表高速渲染的轻量邮件摘要
type MessageSummary struct {
	ID                        int64     `json:"id"`
	AccountID                 int64     `json:"account_id"`
	AccountEmail              string    `json:"account_email"`
	AccountName               string    `json:"account_name"`
	AccountProvider           string    `json:"account_provider"`
	Mailbox                   string    `json:"mailbox,omitempty"`
	UID                       uint32    `json:"uid"`
	MessageID                 string    `json:"message_id"`
	Subject                   string    `json:"subject"`
	FromName                  string    `json:"from_name"`
	FromAddress               string    `json:"from_address"`
	ToAddress                 string    `json:"to_address"`
	CcAddress                 string    `json:"cc_address,omitempty"`
	ReplyTo                   string    `json:"reply_to,omitempty"`
	ReceivedAt                time.Time `json:"received_at"`
	Snippet                   string    `json:"snippet"`
	OTPCode                   string    `json:"otp_code"`
	VerifyURL                 string    `json:"verify_url"`
	OTPTTLSec                 int       `json:"otp_ttl_sec,omitempty"`
	OTPPlatform               string    `json:"otp_platform,omitempty"`
	OTPConsumedAt             int64     `json:"otp_consumed_at,omitempty"`
	OTPConsumedBy             string    `json:"otp_consumed_by,omitempty"`
	Direction                 string    `json:"direction"`
	SenderKey                 string    `json:"sender_key,omitempty"`
	SenderBlocked             bool      `json:"sender_blocked,omitempty"`
	IsRead                    bool      `json:"is_read"`
	IsStarred                 bool      `json:"is_starred"`
	HasAttachments            bool      `json:"has_attachments"`
	RawSize                   int64     `json:"raw_size"`
	Transport                 string    `json:"transport,omitempty"`
	RemoteID                  string    `json:"remote_id,omitempty"`
	DeliveredTo               string    `json:"delivered_to,omitempty"`
	SnoozedUntil              int64     `json:"snoozed_until,omitempty"`
	SnoozeNote                string    `json:"snooze_note,omitempty"`
	SnoozedBackAt             int64     `json:"snoozed_back_at,omitempty"`
	AccountExcludeFromUnified bool      `json:"exclude_from_unified,omitempty"`
	AccountProxyMode          string    `json:"account_proxy_mode,omitempty"`
	SearchSnippet             string    `json:"search_snippet,omitempty"`
	SearchMatches             []string  `json:"search_matches,omitempty"`
}

// MessageDetail 完整邮件详情（含正文与附件清单）
type MessageDetail struct {
	MessageSummary
	InReplyTo           string       `json:"in_reply_to,omitempty"`
	References          string       `json:"references,omitempty"`
	TextBody            string       `json:"text_body"`
	HTMLBody            string       `json:"html_body"`
	HasRemoteImages     bool         `json:"has_remote_images"`
	TranslatedSubject   string       `json:"translated_subject"`
	TranslatedBody      string       `json:"translated_body"`
	TranslatedHTML      string       `json:"translated_html,omitempty"`
	HasTranslatedHTML   bool         `json:"has_translated_html"`
	ListUnsubscribe     string       `json:"list_unsubscribe,omitempty"`
	ListUnsubscribePost string       `json:"list_unsubscribe_post,omitempty"`
	DKIMStatus          string       `json:"dkim_status,omitempty"`
	Attachments         []Attachment `json:"attachments"`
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
	CcAddress      string
	ReplyTo        string
	InReplyTo      string
	References     string
	ReceivedAt     time.Time
	Snippet        string
	TextBody       string
	HTMLBody       string
	OTPCode        string
	VerifyURL      string
	OTPTTLSec      int
	OTPPlatform    string
	Direction      string
	IsRead         bool
	IsStarred      bool
	HasAttachments bool
	// HasAttachmentsKnown 表示远端本次明确给出了 hasAttachments 字段；局部 delta 未携带该字段时不得覆盖既有 has_attachments
	HasAttachmentsKnown bool
	RawSize             int64
	Attachments         []Attachment
	Transport           string
	RemoteID            string
	DeliveredTo         string
	ListUnsubscribe     string
	ListUnsubscribePost string
	DKIMStatus          string
	CalendarEvents      []CalendarEventInput
}

// MessageQuery 邮件筛选与全文搜索条件
type MessageQuery struct {
	AccountID int64
	FolderID  int64  // > 0 时按自定义文件夹规则过滤
	SenderKey string // 非空时查询指定联系人的全部往来邮件（含收发）
	Filter    string // all | unread | otp | starred | sent | spam | feedback
	Search    string
	SortBy    string // date (默认) | relevance
	Limit     int
	Offset    int
}

// OverviewCounts 顶部聚合文件夹统计数
type OverviewCounts struct {
	Total            int `json:"total"`             // 主收件箱邮件数（不含垃圾箱与已发送）
	Unread           int `json:"unread"`            // 主收件箱未读数（不含垃圾箱与已发送）
	OTP              int `json:"otp"`               // 全库（含垃圾箱兜底）验证码邮件数
	Starred          int `json:"starred"`           // 星标总数
	Sent             int `json:"sent"`              // 已发送邮件数
	Spam             int `json:"spam"`              // 垃圾邮件总数
	SpamUnread       int `json:"spam_unread"`       // 垃圾邮件未读数
	Feedback         int `json:"feedback"`          // 与 MailLite 官方反馈邮箱的往来邮件数
	FeedbackUnread   int `json:"feedback_unread"`   // 来自 MailLite 官方反馈邮箱的未读回信数
	TasksOpen        int `json:"tasks_open"`        // 未完成待办数
	Snoozed          int `json:"snoozed"`           // 稍后处理挂起中的邮件数
	UpcomingEvents   int `json:"upcoming_events"`   // 未来 7 天非取消日程数
	UpcomingMeetings int `json:"upcoming_meetings"` // 未来 7 天非取消会议数
}

func sqlOfficialFeedbackCondition(msgAlias, accAlias string) string {
	mp := ""
	if msgAlias != "" {
		mp = msgAlias + "."
	}
	cond := fmt.Sprintf(
		"%[1]ssender_key IN ('feedback@maillite.dev', 'support@maillite.dev', 'hi@maillite.dev')",
		mp,
	)
	if accAlias != "" {
		cond += fmt.Sprintf(
			" AND LOWER(TRIM(COALESCE(%s.email, ''))) NOT IN ('feedback@maillite.dev', 'support@maillite.dev', 'hi@maillite.dev')",
			accAlias,
		)
	}
	return "(" + cond + ")"
}

// NormalizeMessageID 去除 Message-ID 头两侧空白与尖括号，统一为纯规范标识符
func NormalizeMessageID(raw string) string {
	return strings.Trim(strings.TrimSpace(raw), "<> \t\r\n")
}

func escapeSQLLike(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

func stripMessageIDServerPrefix(cleanID string) string {
	idx := strings.IndexByte(cleanID, '+')
	if idx <= 0 || idx+1 >= len(cleanID) {
		return ""
	}
	suffix := strings.TrimSpace(cleanID[idx+1:])
	if len(suffix) < 8 || !strings.Contains(suffix, "@") {
		return ""
	}
	return suffix
}

// MessageIDsMatchOutbound 判断两条出站邮件的 Message-ID 是否指向同一封邮件，
// 兼容腾讯企业邮等服务端在 SMTP 自动归档时于客户端原 Message-ID 前拼接 "<HEX>+" 前缀的改写场景
func MessageIDsMatchOutbound(a, b string) bool {
	la := strings.ToLower(NormalizeMessageID(a))
	lb := strings.ToLower(NormalizeMessageID(b))
	if la == "" || lb == "" {
		return false
	}
	if la == lb {
		return true
	}
	if len(lb) >= 8 && strings.Contains(lb, "@") && strings.HasSuffix(la, "+"+lb) {
		return true
	}
	if len(la) >= 8 && strings.Contains(la, "@") && strings.HasSuffix(lb, "+"+la) {
		return true
	}
	return false
}

func normalizeOutboundBodyForMatch(body string) string {
	s := strings.ReplaceAll(body, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	return strings.TrimSpace(s)
}

func findMatchingOutboundRecordTx(
	tx *sql.Tx,
	accountID int64,
	cleanMsgID string,
	remoteUID uint32,
	remoteID string,
	senderKey string,
	subject string,
	textBody string,
	hasAttachments bool,
	receivedAt time.Time,
) (matchID, matchUID, matchRemoteUID int64, matchRemoteID string, matchHasAtt int, found bool) {
	// 1. 强匹配：同账号出站邮件按 Message-ID 精确等值（忽略大小写/尖括号）或服务端 "<prefix>+<orig>" 前缀改写匹配
	if cleanMsgID != "" {
		lowerID := strings.ToLower(cleanMsgID)
		stripped := strings.ToLower(stripMessageIDServerPrefix(cleanMsgID))
		suffixPattern := "%+" + escapeSQLLike(lowerID)

		var rows *sql.Rows
		var err error
		if stripped != "" {
			rows, err = tx.Query(`
				SELECT id, uid, remote_uid, COALESCE(remote_id, ''), has_attachments, message_id
				FROM messages
				WHERE account_id = ? AND direction = 'outbound'
				  AND (
				    LOWER(TRIM(message_id, '<> ')) = ?
				    OR LOWER(TRIM(message_id, '<> ')) = ?
				    OR LOWER(TRIM(message_id, '<> ')) LIKE ? ESCAPE '\'
				  )
				ORDER BY CASE WHEN (uid < 0 OR remote_uid <= 0) AND COALESCE(remote_id, '') = '' THEN 0 ELSE 1 END ASC, id ASC
				LIMIT 16
			`, accountID, lowerID, stripped, suffixPattern)
		} else {
			rows, err = tx.Query(`
				SELECT id, uid, remote_uid, COALESCE(remote_id, ''), has_attachments, message_id
				FROM messages
				WHERE account_id = ? AND direction = 'outbound'
				  AND (
				    LOWER(TRIM(message_id, '<> ')) = ?
				    OR LOWER(TRIM(message_id, '<> ')) LIKE ? ESCAPE '\'
				  )
				ORDER BY CASE WHEN (uid < 0 OR remote_uid <= 0) AND COALESCE(remote_id, '') = '' THEN 0 ELSE 1 END ASC, id ASC
				LIMIT 16
			`, accountID, lowerID, suffixPattern)
		}
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var id, uid, rUID int64
				var rRemoteID string
				var hasAtt int
				var existingMsgID string
				if sErr := rows.Scan(&id, &uid, &rUID, &rRemoteID, &hasAtt, &existingMsgID); sErr == nil {
					if MessageIDsMatchOutbound(cleanMsgID, existingMsgID) {
						return id, uid, rUID, rRemoteID, hasAtt, true
					}
				}
			}
		}
	}

	// 2. 兜底匹配：针对会彻底重写 Message-ID 的 SMTP 邮局，仅在“尚未绑定远端 UID/RemoteID 的本地临时出站记录”
	//    中按收件人 + 主题 + 正文 + 附件标记 + 3 分钟时间窗执行 1-to-1 原地消费升级（绝不误吞已绑定记录或连发多封相同邮件）
	if (remoteUID == 0 && strings.TrimSpace(remoteID) == "") || strings.TrimSpace(senderKey) == "" {
		return 0, 0, 0, "", 0, false
	}
	rows, err := tx.Query(`
		SELECT id, uid, remote_uid, COALESCE(remote_id, ''), has_attachments, subject, text_body, received_at
		FROM messages
		WHERE account_id = ? AND direction = 'outbound'
		  AND (uid < 0 OR remote_uid <= 0)
		  AND COALESCE(remote_id, '') = ''
		  AND sender_key = ?
		ORDER BY id DESC
		LIMIT 32
	`, accountID, senderKey)
	if err != nil {
		return 0, 0, 0, "", 0, false
	}
	defer rows.Close()

	wantSubject := strings.TrimSpace(subject)
	wantBody := normalizeOutboundBodyForMatch(textBody)
	wantHasAtt := boolToInt(hasAttachments)
	const maxDrift = 3 * time.Minute

	bestDelta := maxDrift + time.Second
	for rows.Next() {
		var id, uid, rUID int64
		var rRemoteID string
		var hasAtt int
		var candSubj, candBody string
		var candTime time.Time
		if sErr := rows.Scan(&id, &uid, &rUID, &rRemoteID, &hasAtt, &candSubj, &candBody, &candTime); sErr != nil {
			continue
		}
		if hasAtt != wantHasAtt {
			continue
		}
		if strings.TrimSpace(candSubj) != wantSubject {
			continue
		}
		if normalizeOutboundBodyForMatch(candBody) != wantBody {
			continue
		}
		delta := candTime.UTC().Sub(receivedAt.UTC())
		if delta < 0 {
			delta = -delta
		}
		if delta > maxDrift {
			continue
		}
		if !found || delta < bestDelta || (delta == bestDelta && id < matchID) {
			matchID = id
			matchUID = uid
			matchRemoteUID = rUID
			matchRemoteID = rRemoteID
			matchHasAtt = hasAtt
			bestDelta = delta
			found = true
		}
	}
	return matchID, matchUID, matchRemoteUID, matchRemoteID, matchHasAtt, found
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

	msgID, inserted, err := s.saveMessageTx(tx, in)
	if err != nil {
		return 0, false, err
	}
	if err := tx.Commit(); err != nil {
		return 0, false, err
	}
	return msgID, inserted, nil
}

// SaveMessagesBatch 在单个写锁与单个 SQL 事务内批量保存多封邮件（去重/原地绑定/附件写入全量原子），返回真正新插入的消息 ID 与摘要
func (s *Store) SaveMessagesBatch(items []MessageInsert) ([]int64, []MessageSummary, error) {
	if len(items) == 0 {
		return []int64{}, []MessageSummary{}, nil
	}
	var insertedIDs []int64
	err := func() error {
		s.writeMu.Lock()
		defer s.writeMu.Unlock()

		tx, err := s.writeDB.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		insertedIDs = make([]int64, 0, len(items))
		for _, in := range items {
			id, inserted, sErr := s.saveMessageTx(tx, in)
			if sErr != nil {
				return sErr
			}
			if inserted {
				insertedIDs = append(insertedIDs, id)
			}
		}
		return tx.Commit()
	}()
	if err != nil {
		return nil, nil, err
	}
	summaries := make([]MessageSummary, 0, len(insertedIDs))
	for _, id := range insertedIDs {
		row := s.readDB.QueryRow(fmt.Sprintf(`
			SELECT %s
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE m.id = ?
		`, messageSummaryColumns("m", "a")), id)
		summary, err := scanMessageSummary(row)
		if err != nil {
			return nil, nil, err
		}
		summaries = append(summaries, summary)
	}
	return insertedIDs, summaries, nil
}

func (s *Store) saveMessageTx(tx *sql.Tx, in MessageInsert) (int64, bool, error) {
	mbox := normalizeMailbox(in.Mailbox)
	transport := strings.ToLower(strings.TrimSpace(in.Transport))
	if transport == "" {
		transport = "imap"
	}
	remoteID := strings.TrimSpace(in.RemoteID)
	deliveredTo := strings.TrimSpace(in.DeliveredTo)
	cleanMsgID := NormalizeMessageID(in.MessageID)
	direction := strings.ToLower(strings.TrimSpace(in.Direction))
	if direction == "" {
		direction = "inbound"
	}

	var storageUID int64
	if transport == "graph" && remoteID != "" {
		// a) Graph 外部唯一 ID 幂等命中：不重复插邮件，但补齐或刷新附件元数据（支持修复历史缺失与后续新增附件）
		var existingID int64
		err := tx.QueryRow(`SELECT id FROM messages WHERE account_id = ? AND remote_id = ?`, in.AccountID, remoteID).Scan(&existingID)
		if err == nil {
			// 本轮拉到了完整远端附件列表时，以远端为准对账并清理孤儿附件；
			// 列表为空时不做破坏性清理（批量去重项或元数据拉取失败都可能是空列表），等待下次同步补齐。
			authoritative := len(in.Attachments) > 0
			if aErr := reconcileGraphAttachmentsTx(tx, existingID, in.Attachments, authoritative); aErr != nil {
				return 0, false, aErr
			}
			// Graph ImmutableId 跨文件夹移动（INBOX <-> Junk）后 remote_id 不变：恢复软删状态并同步归属文件夹/已读/星标
			if _, uErr := tx.Exec(`
				UPDATE messages
				SET is_deleted = 0,
					mailbox = ?,
					is_read = ?,
					is_starred = ?
				WHERE id = ?
			`, mbox, boolToInt(in.IsRead || direction == "outbound"), boolToInt(in.IsStarred), existingID); uErr != nil {
				return 0, false, fmt.Errorf("恢复 Graph 邮件归属与状态失败: %w", uErr)
			}
			// 仅在远端明确返回 hasAttachments 字段时更新标记，避免局部 delta 缺字段时把 has_attachments 误清为 0
			if in.HasAttachmentsKnown || in.HasAttachments {
				if _, hErr := tx.Exec(`UPDATE messages SET has_attachments = ? WHERE id = ?`, boolToInt(in.HasAttachments), existingID); hErr != nil {
					return 0, false, fmt.Errorf("更新 Graph 邮件附件标记失败: %w", hErr)
				}
			}
			return existingID, false, nil
		}
		if err != sql.ErrNoRows {
			return 0, false, err
		}
		// b) 同账号同方向历史 IMAP 记录按 Internet-Message-ID 原地绑定升级为 Graph，阻断重复入库且不误吞自发自收对端副本
		if cleanMsgID != "" {
			var legacyID int64
			qErr := tx.QueryRow(`
				SELECT id FROM messages
				WHERE account_id = ? AND remote_id = ''
				  AND COALESCE(LOWER(TRIM(direction)), 'inbound') = ?
				  AND LOWER(TRIM(message_id, '<> ')) = LOWER(?)
				ORDER BY id ASC LIMIT 1
			`, in.AccountID, direction, cleanMsgID).Scan(&legacyID)
			if qErr == nil {
				if _, uErr := tx.Exec(`
					UPDATE messages
					SET transport = 'graph',
						remote_id = ?,
						delivered_to = CASE WHEN TRIM(delivered_to) = '' AND ? != '' THEN ? ELSE delivered_to END,
						has_attachments = ?
					WHERE id = ?
				`, remoteID, deliveredTo, deliveredTo, boolToInt(in.HasAttachments), legacyID); uErr != nil {
					return 0, false, fmt.Errorf("原地升级存量 IMAP 邮件为 Graph 记录失败: %w", uErr)
				}
				// 以 Graph 远端附件列表为准做一次完整对账：绑定远端 ID、补齐新增附件、清理已不存在的孤儿附件，
				// 避免旧版按 filename+size 弱匹配造成的重复、漏绑与孤儿记录。附件元数据拉取失败（HasAttachments=true 但列表为空）时保留存量。
				authoritative := len(in.Attachments) > 0 || !in.HasAttachments
				if aErr := reconcileGraphAttachmentsTx(tx, legacyID, in.Attachments, authoritative); aErr != nil {
					return 0, false, fmt.Errorf("原地升级存量 IMAP 邮件附件失败: %w", aErr)
				}
				return legacyID, false, nil
			}
			if qErr != sql.ErrNoRows {
				return 0, false, qErr
			}
		}
		// c) 全新 Graph 邮件且无 UID 时分配账号专属递减负数 UID，避免与 IMAP 正数 UID 冲突
		if in.UID == 0 {
			if err := tx.QueryRow(`SELECT COALESCE(MIN(uid), 0) - 1 FROM messages WHERE account_id = ? AND uid < 0`, in.AccountID).Scan(&storageUID); err != nil {
				return 0, false, fmt.Errorf("分配 Graph 负数 UID 失败: %w", err)
			}
		} else {
			storageUID = computeStorageUID(mbox, in.UID)
		}
	} else if transport == CFInboundProvider && remoteID != "" {
		// Cloudflare Email Routing 实时入站按 128 位 remote_id 精确去重，避免 32 位哈希截断碰撞
		var existingID int64
		if err := tx.QueryRow(`SELECT id FROM messages WHERE account_id = ? AND remote_id = ?`, in.AccountID, remoteID).Scan(&existingID); err == nil {
			return existingID, false, nil
		} else if err != sql.ErrNoRows {
			return 0, false, err
		}
		if err := tx.QueryRow(`SELECT COALESCE(MIN(uid), 0) - 1 FROM messages WHERE account_id = ? AND uid < 0`, in.AccountID).Scan(&storageUID); err != nil {
			return 0, false, fmt.Errorf("分配 Cloudflare 入站负数 UID 失败: %w", err)
		}
	} else {
		storageUID = computeStorageUID(mbox, in.UID)
	}

	var existingID int64
	var existingOTP, existingVerify string
	err := tx.QueryRow(`SELECT id, otp_code, verify_url FROM messages WHERE account_id = ? AND uid = ?`, in.AccountID, storageUID).Scan(&existingID, &existingOTP, &existingVerify)
	if err == nil {
		// 二次同步自愈：若历史入库时未提取出验证码/确认链接而本次同步已识别，原地补写
		if (existingOTP == "" && in.OTPCode != "") || (existingVerify == "" && in.VerifyURL != "") {
			healTTL := in.OTPTTLSec
			if healTTL <= 0 {
				healTTL = otp.ExtractTTLSeconds(in.Subject, in.TextBody, in.HTMLBody)
			}
			healPlat := strings.TrimSpace(in.OTPPlatform)
			if healPlat == "" && strings.TrimSpace(in.FromAddress) != "" {
				healPlat, _ = otp.InferPlatformAndDomain(in.FromAddress)
			}
			if _, uErr := tx.Exec(`
				UPDATE messages
				SET otp_code = CASE WHEN otp_code = '' AND ? != '' THEN ? ELSE otp_code END,
					verify_url = CASE WHEN verify_url = '' AND ? != '' THEN ? ELSE verify_url END,
					otp_ttl_sec = CASE WHEN otp_ttl_sec <= 0 AND ? > 0 THEN ? ELSE otp_ttl_sec END,
					otp_platform = CASE WHEN TRIM(otp_platform) = '' AND ? != '' THEN ? ELSE otp_platform END
				WHERE id = ?
			`, in.OTPCode, in.OTPCode, in.VerifyURL, in.VerifyURL, healTTL, healTTL, healPlat, healPlat, existingID); uErr != nil {
				return 0, false, fmt.Errorf("补写邮件验证码元数据失败: %w", uErr)
			}
		}
		return existingID, false, nil
	}
	if err != sql.ErrNoRows {
		return 0, false, err
	}

	receivedAt := in.ReceivedAt.UTC()
	if receivedAt.IsZero() {
		receivedAt = time.Now().UTC()
	}
	senderKey := normalizeSenderKey(ComputeConversationKey(direction, in.FromAddress, in.FromName, in.ToAddress))

	// 出站邮件（Sent 同步回拉）按同账号 + direction='outbound' 去重合并：
	// 1. 支持精确 Message-ID、服务端加前缀改写（如腾讯企业邮 "<HEX>+<orig>"）及彻底重写 Message-ID 时的未绑定临时记录 1-to-1 指纹兜底；
	// 2. 若命中本地刚通过 SMTP 发送的负数临时 UID 记录，原地升级绑定远端文件夹、真实 UID 与远端最终 Message-ID，保留原主键 ID、软删状态与本地附件；
	// 3. 严格限定 direction='outbound'，确保“自己给自己发邮件”时 INBOX 收件副本不会被误吞。
	if strings.EqualFold(direction, "outbound") {
		matchID, matchUID, matchRemoteUID, matchRemoteID, matchHasAtt, matched := findMatchingOutboundRecordTx(
			tx,
			in.AccountID,
			cleanMsgID,
			in.UID,
			remoteID,
			senderKey,
			in.Subject,
			in.TextBody,
			in.HasAttachments,
			receivedAt,
		)
		if matched && matchID > 0 {
			if (matchUID < 0 || matchRemoteUID <= 0) && matchRemoteID == "" {
				if _, uErr := tx.Exec(`
					UPDATE messages
					SET mailbox = ?,
						uid = ?,
						remote_uid = ?,
						message_id = CASE WHEN ? != '' THEN ? ELSE message_id END,
						sender_key = ?,
						is_starred = CASE WHEN is_starred = 1 OR ? = 1 THEN 1 ELSE 0 END,
						html_body = CASE WHEN TRIM(html_body) = '' AND ? != '' THEN ? ELSE html_body END,
						cc_address = CASE WHEN TRIM(cc_address) = '' AND ? != '' THEN ? ELSE cc_address END,
						reply_to = CASE WHEN TRIM(reply_to) = '' AND ? != '' THEN ? ELSE reply_to END,
						in_reply_to = CASE WHEN TRIM(in_reply_to) = '' AND ? != '' THEN ? ELSE in_reply_to END,
						references_header = CASE WHEN TRIM(references_header) = '' AND ? != '' THEN ? ELSE references_header END,
						transport = CASE WHEN ? = 'graph' THEN 'graph' ELSE transport END,
						remote_id = CASE WHEN ? != '' THEN ? ELSE remote_id END,
						delivered_to = CASE WHEN TRIM(delivered_to) = '' AND ? != '' THEN ? ELSE delivered_to END
					WHERE id = ?
				`,
					mbox,
					storageUID,
					int64(in.UID),
					cleanMsgID,
					cleanMsgID,
					senderKey,
					boolToInt(in.IsStarred),
					in.HTMLBody,
					in.HTMLBody,
					strings.TrimSpace(in.CcAddress),
					strings.TrimSpace(in.CcAddress),
					strings.TrimSpace(in.ReplyTo),
					strings.TrimSpace(in.ReplyTo),
					strings.TrimSpace(in.InReplyTo),
					strings.TrimSpace(in.InReplyTo),
					strings.TrimSpace(in.References),
					strings.TrimSpace(in.References),
					transport,
					remoteID,
					remoteID,
					deliveredTo,
					deliveredTo,
					matchID,
				); uErr != nil {
					return 0, false, fmt.Errorf("升级绑定已发送邮件远端 UID 失败: %w", uErr)
				}
				if transport == "graph" && remoteID != "" {
					// 本地 SMTP 发件记录或存量 IMAP 已发送记录升级为 Graph 时，统一按远端附件列表对账，
					// 既补绑本地已有附件的 remote_att_id，也补齐远端新增附件并清理孤儿记录。
					authoritative := len(in.Attachments) > 0 || !in.HasAttachments
					if aErr := reconcileGraphAttachmentsTx(tx, matchID, in.Attachments, authoritative); aErr != nil {
						return 0, false, fmt.Errorf("补齐已发送邮件附件元数据失败: %w", aErr)
					}
					if _, hErr := tx.Exec(`UPDATE messages SET has_attachments = ? WHERE id = ?`, boolToInt(in.HasAttachments), matchID); hErr != nil {
						return 0, false, fmt.Errorf("更新已发送邮件附件标记失败: %w", hErr)
					}
				} else if matchHasAtt == 0 && len(in.Attachments) > 0 {
					for _, att := range in.Attachments {
						if _, aErr := tx.Exec(`
							INSERT INTO attachments (
								message_id, part_id, encoding, filename, content_type,
								content_id, is_inline, size, local_path, remote_att_id
							) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
						`,
							matchID,
							att.PartID,
							att.Encoding,
							att.Filename,
							att.ContentType,
							strings.Trim(att.ContentID, "<> "),
							boolToInt(att.IsInline),
							att.Size,
							att.LocalPath,
							strings.TrimSpace(att.RemoteAttID),
						); aErr != nil {
							return 0, false, fmt.Errorf("补齐已发送邮件附件元数据失败: %w", aErr)
						}
					}
					if in.HasAttachments {
						if _, hErr := tx.Exec(`UPDATE messages SET has_attachments = 1 WHERE id = ?`, matchID); hErr != nil {
							return 0, false, fmt.Errorf("更新已发送邮件附件标记失败: %w", hErr)
						}
					}
				}
			}
			return matchID, false, nil
		}
	}

	otpTTL := in.OTPTTLSec
	otpPlatform := strings.TrimSpace(in.OTPPlatform)
	if !strings.EqualFold(direction, "outbound") && (in.OTPCode != "" || in.VerifyURL != "") {
		if otpTTL <= 0 {
			otpTTL = otp.ExtractTTLSeconds(in.Subject, in.TextBody, in.HTMLBody)
		}
		if otpPlatform == "" && strings.TrimSpace(in.FromAddress) != "" {
			otpPlatform, _ = otp.InferPlatformAndDomain(in.FromAddress)
		}
		// 若该接码平台此前曾被一键分拣归档，仅当主收件箱收到 30 分钟内的全新未读验证码/确认链接时自动移出归档夹确保主列表可见，
		// 避免扩容拉取数月前的历史已读老验证码或同步垃圾箱时把用户已归档联系人误弹回主列表
		if senderKey != "" && !in.IsRead && !isSpamMailbox(mbox) && time.Since(receivedAt) <= 30*time.Minute {
			if _, uErr := tx.Exec(`UPDATE sender_prefs SET is_archived = 0, updated_at = ? WHERE sender_key = ? AND is_archived = 1`, time.Now().UTC(), senderKey); uErr != nil {
				return 0, false, fmt.Errorf("自动解除发件人归档状态失败: %w", uErr)
			}
		}
	}

	res, err := tx.Exec(`
		INSERT INTO messages (
			account_id, mailbox, uid, remote_uid, message_id, subject, from_name, from_address,
			to_address, cc_address, reply_to, in_reply_to, references_header, sender_key, received_at,
			snippet, text_body, html_body, otp_code, verify_url, otp_ttl_sec, otp_platform, direction, is_read, is_starred,
			is_deleted, has_attachments, raw_size, created_at, transport, remote_id, delivered_to,
			list_unsubscribe, list_unsubscribe_post, dkim_status
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		in.AccountID,
		mbox,
		storageUID,
		int64(in.UID),
		cleanMsgID,
		in.Subject,
		in.FromName,
		in.FromAddress,
		in.ToAddress,
		strings.TrimSpace(in.CcAddress),
		strings.TrimSpace(in.ReplyTo),
		strings.TrimSpace(in.InReplyTo),
		strings.TrimSpace(in.References),
		senderKey,
		receivedAt,
		in.Snippet,
		in.TextBody,
		in.HTMLBody,
		in.OTPCode,
		in.VerifyURL,
		otpTTL,
		otpPlatform,
		direction,
		boolToInt(in.IsRead),
		boolToInt(in.IsStarred),
		boolToInt(in.HasAttachments),
		in.RawSize,
		time.Now().UTC(),
		transport,
		remoteID,
		deliveredTo,
		strings.TrimSpace(in.ListUnsubscribe),
		strings.TrimSpace(in.ListUnsubscribePost),
		strings.TrimSpace(in.DKIMStatus),
	)
	if err != nil {
		return 0, false, fmt.Errorf("插入邮件失败: %w", err)
	}
	msgID, _ := res.LastInsertId()

	for _, att := range in.Attachments {
		_, err := tx.Exec(`
			INSERT INTO attachments (
				message_id, part_id, encoding, filename, content_type,
				content_id, is_inline, size, local_path, remote_att_id
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
			strings.TrimSpace(att.RemoteAttID),
		)
		if err != nil {
			return 0, false, fmt.Errorf("插入附件元数据失败: %w", err)
		}
	}

	if len(in.CalendarEvents) > 0 {
		for idx, ev := range in.CalendarEvents {
			ev.MessageID = msgID
			ev.AccountID = in.AccountID
			ev.SenderKey = senderKey
			if strings.TrimSpace(ev.Source) == "" {
				ev.Source = "ics"
			}
			if _, cErr := upsertParsedCalendarEventTx(tx, ev, idx); cErr != nil {
				return 0, false, fmt.Errorf("写入邮件关联日程失败: %w", cErr)
			}
		}
	}

	return msgID, true, nil
}

// upsertGraphAttachmentsTx 按 remote_att_id 幂等补齐/刷新 Graph 邮件附件元数据。
// 用于已有 Graph 邮件再次出现在 delta 同步中时补回附件（包括修复旧版本因集合 $select 失败导致的附件缺失），
// 同时保留用户已下载缓存到本地的 local_path，并尽量复用尚未绑定远端 ID 的存量 IMAP 附件行避免重复插入。
func upsertGraphAttachmentsTx(tx *sql.Tx, messageID int64, attachments []Attachment) error {
	return reconcileGraphAttachmentsTx(tx, messageID, attachments, false)
}

type existingAttachmentRow struct {
	id          int64
	partID      string
	encoding    string
	filename    string
	contentType string
	contentID   string
	isInline    bool
	size        int64
	localPath   string
	remoteAttID string
}

func normalizeAttachmentFilenameKey(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func normalizeAttachmentContentID(s string) string {
	return strings.ToLower(strings.Trim(strings.TrimSpace(s), "<> "))
}

// scoreLegacyAttachmentMatch 为尚未绑定 remote_att_id 的存量 IMAP 附件与 Graph 远端附件估算匹配分：
// Content-ID 一致优先，其次文件名+大小，再到文件名相近与类型+大小兜底。
func scoreLegacyAttachmentMatch(ex existingAttachmentRow, in Attachment) int {
	score := 0
	inCID := normalizeAttachmentContentID(in.ContentID)
	exCID := normalizeAttachmentContentID(ex.contentID)
	if inCID != "" && inCID == exCID {
		score += 100
	}
	inName := normalizeAttachmentFilenameKey(in.Filename)
	exName := normalizeAttachmentFilenameKey(ex.filename)
	nameEqual := inName != "" && inName == exName
	sizeEqual := in.Size > 0 && ex.size > 0 && in.Size == ex.size
	switch {
	case nameEqual && sizeEqual:
		score += 80
	case nameEqual && (in.Size <= 0 || ex.size <= 0):
		score += 50
	case nameEqual:
		score += 30
	}
	if sizeEqual && strings.EqualFold(strings.TrimSpace(in.ContentType), strings.TrimSpace(ex.contentType)) && strings.TrimSpace(in.ContentType) != "" {
		score += 15
	}
	return score
}

// reconcileGraphAttachmentsTx 以 Graph 远端附件列表为准对账本地附件：
//  1. 先按 remote_att_id 精确匹配已绑定附件；
//  2. 再对存量未绑定行（remote_att_id=”）按内容特征启发式匹配并补绑远端 ID，避免同附件重复插入；
//  3. 未能匹配的远端附件插入新行；
//  4. deleteUnmatched=true 时删除远端已不存在的本地孤儿附件。
func reconcileGraphAttachmentsTx(tx *sql.Tx, messageID int64, attachments []Attachment, deleteUnmatched bool) error {
	if messageID <= 0 {
		return nil
	}
	if len(attachments) == 0 && !deleteUnmatched {
		return nil
	}
	rows, err := tx.Query(`
		SELECT id, COALESCE(part_id, ''), COALESCE(encoding, ''), COALESCE(filename, ''), COALESCE(content_type, ''),
		       COALESCE(content_id, ''), COALESCE(is_inline, 0), COALESCE(size, 0), COALESCE(local_path, ''), COALESCE(remote_att_id, '')
		FROM attachments
		WHERE message_id = ?
		ORDER BY id ASC
	`, messageID)
	if err != nil {
		return fmt.Errorf("读取已有 Graph 附件失败: %w", err)
	}
	existing := make([]existingAttachmentRow, 0, 4)
	for rows.Next() {
		var row existingAttachmentRow
		var inline int
		if sErr := rows.Scan(&row.id, &row.partID, &row.encoding, &row.filename, &row.contentType,
			&row.contentID, &inline, &row.size, &row.localPath, &row.remoteAttID); sErr != nil {
			_ = rows.Close()
			return fmt.Errorf("扫描已有 Graph 附件失败: %w", sErr)
		}
		row.isInline = inline != 0
		row.remoteAttID = strings.TrimSpace(row.remoteAttID)
		existing = append(existing, row)
	}
	if rErr := rows.Err(); rErr != nil {
		_ = rows.Close()
		return fmt.Errorf("遍历已有 Graph 附件失败: %w", rErr)
	}
	_ = rows.Close()

	used := make([]bool, len(existing))
	byRemote := make(map[string]int, len(existing))
	for idx := range existing {
		if rid := existing[idx].remoteAttID; rid != "" {
			if _, exists := byRemote[rid]; !exists {
				byRemote[rid] = idx
			}
		}
	}
	seenIncoming := make(map[string]bool, len(attachments))
	for _, att := range attachments {
		rid := strings.TrimSpace(att.RemoteAttID)
		if rid == "" || seenIncoming[rid] {
			continue
		}
		seenIncoming[rid] = true
		cleanContentID := strings.Trim(att.ContentID, "<> ")
		incomingLocalPath := strings.TrimSpace(att.LocalPath)

		matchIdx := -1
		if idx, ok := byRemote[rid]; ok && !used[idx] {
			matchIdx = idx
		}
		if matchIdx < 0 {
			bestScore := 0
			for idx := range existing {
				if used[idx] || existing[idx].remoteAttID != "" {
					continue
				}
				score := scoreLegacyAttachmentMatch(existing[idx], att)
				if score > bestScore {
					bestScore = score
					matchIdx = idx
				}
			}
		}

		if matchIdx >= 0 {
			row := existing[matchIdx]
			used[matchIdx] = true
			nextLocal := row.localPath
			if nextLocal == "" && incomingLocalPath != "" {
				nextLocal = incomingLocalPath
			}
			nextPartID := att.PartID
			if strings.TrimSpace(nextPartID) == "" {
				nextPartID = row.partID
			}
			nextEncoding := att.Encoding
			if strings.TrimSpace(nextEncoding) == "" && strings.TrimSpace(row.encoding) != "" {
				nextEncoding = row.encoding
			}
			if _, uErr := tx.Exec(`
				UPDATE attachments
				SET part_id = ?, encoding = ?, filename = ?, content_type = ?,
					content_id = ?, is_inline = ?, size = ?, local_path = ?, remote_att_id = ?
				WHERE id = ?
			`, nextPartID, nextEncoding, att.Filename, att.ContentType,
				cleanContentID, boolToInt(att.IsInline), att.Size, nextLocal, rid, row.id); uErr != nil {
				return fmt.Errorf("刷新 Graph 附件元数据失败: %w", uErr)
			}
			continue
		}
		if _, iErr := tx.Exec(`
			INSERT INTO attachments (
				message_id, part_id, encoding, filename, content_type,
				content_id, is_inline, size, local_path, remote_att_id
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, messageID, att.PartID, att.Encoding, att.Filename, att.ContentType,
			cleanContentID, boolToInt(att.IsInline), att.Size, incomingLocalPath, rid); iErr != nil {
			return fmt.Errorf("补齐 Graph 附件元数据失败: %w", iErr)
		}
	}

	if deleteUnmatched {
		for idx := range existing {
			if used[idx] {
				continue
			}
			if _, dErr := tx.Exec(`DELETE FROM attachments WHERE id = ?`, existing[idx].id); dErr != nil {
				return fmt.Errorf("清理孤儿附件失败: %w", dErr)
			}
		}
	}
	return nil
}

// SaveOutboundMessage 将本地通过 SMTP 发出的邮件写入数据库（分配负数递增本地 UID 避免与远端 IMAP UID 冲突）
func (s *Store) SaveOutboundMessage(in MessageInsert) (*MessageSummary, error) {
	var msgID int64
	err := func() error {
		s.writeMu.Lock()
		defer s.writeMu.Unlock()

		tx, err := s.writeDB.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()

		var minUID sql.NullInt64
		if err := tx.QueryRow(`SELECT MIN(uid) FROM messages WHERE account_id = ?`, in.AccountID).Scan(&minUID); err != nil {
			return fmt.Errorf("查询最小本地 UID 失败: %w", err)
		}
		localUID := int64(-1)
		if minUID.Valid && minUID.Int64 <= 0 {
			localUID = minUID.Int64 - 1
		}

		mbox := normalizeMailboxWithDefault(in.Mailbox, "Sent")
		cleanMsgID := NormalizeMessageID(in.MessageID)
		receivedAt := in.ReceivedAt.UTC()
		if receivedAt.IsZero() {
			receivedAt = time.Now().UTC()
		}
		outSenderKey := normalizeSenderKey(ComputeConversationKey("outbound", in.FromAddress, in.FromName, in.ToAddress))

		res, err := tx.Exec(`
			INSERT INTO messages (
				account_id, mailbox, uid, message_id, subject, from_name, from_address,
				to_address, cc_address, reply_to, in_reply_to, references_header, sender_key, received_at,
				snippet, text_body, html_body, otp_code, verify_url, direction, is_read, is_starred,
				is_deleted, has_attachments, raw_size, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', 'outbound', 1, 0, 0, ?, ?, ?)
		`,
			in.AccountID,
			mbox,
			localUID,
			cleanMsgID,
			in.Subject,
			in.FromName,
			in.FromAddress,
			in.ToAddress,
			strings.TrimSpace(in.CcAddress),
			strings.TrimSpace(in.ReplyTo),
			strings.TrimSpace(in.InReplyTo),
			strings.TrimSpace(in.References),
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
			return fmt.Errorf("记录已发送邮件失败: %w", err)
		}
		msgID, _ = res.LastInsertId()

		for _, att := range in.Attachments {
			if _, err := tx.Exec(`
				INSERT INTO attachments (
					message_id, part_id, encoding, filename, content_type,
					content_id, is_inline, size, local_path
				) VALUES (?, ?, ?, ?, ?, '', 0, ?, ?)
			`, msgID, att.PartID, att.Encoding, att.Filename, att.ContentType, att.Size, att.LocalPath); err != nil {
				return fmt.Errorf("记录已发送邮件附件元数据失败: %w", err)
			}
		}

		return tx.Commit()
	}()
	if err != nil {
		return nil, err
	}

	d, err := s.GetMessage(msgID)
	if err != nil {
		return nil, err
	}
	return &d.MessageSummary, nil
}

// IsAttachmentPathReferenced 判断给定本地附件路径是否仍被全库任意一封邮件记录引用（防止跨文件夹同 UID 附件被误删）
func (s *Store) IsAttachmentPathReferenced(localPath string) (bool, error) {
	p := strings.TrimSpace(localPath)
	if p == "" {
		return false, nil
	}
	var one int
	err := s.readDB.QueryRow(`SELECT 1 FROM attachments WHERE local_path = ? LIMIT 1`, p).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// HasRemoteOutboundByMessageID 判断指定账号是否已同步到具备真实远端 UID 的同 Message-ID 出站邮件（兼容服务端 "<prefix>+<orig>" 改写，用于防重复 APPEND）
func (s *Store) HasRemoteOutboundByMessageID(accountID int64, messageID string) bool {
	cleanID := NormalizeMessageID(messageID)
	if accountID <= 0 || cleanID == "" {
		return false
	}
	lowerID := strings.ToLower(cleanID)
	stripped := strings.ToLower(stripMessageIDServerPrefix(cleanID))
	suffixPattern := "%+" + escapeSQLLike(lowerID)

	var rows *sql.Rows
	var err error
	if stripped != "" {
		rows, err = s.readDB.Query(`
			SELECT message_id
			FROM messages
			WHERE account_id = ? AND direction = 'outbound'
			  AND remote_uid > 0
			  AND (
			    LOWER(TRIM(message_id, '<> ')) = ?
			    OR LOWER(TRIM(message_id, '<> ')) = ?
			    OR LOWER(TRIM(message_id, '<> ')) LIKE ? ESCAPE '\'
			  )
			LIMIT 8
		`, accountID, lowerID, stripped, suffixPattern)
	} else {
		rows, err = s.readDB.Query(`
			SELECT message_id
			FROM messages
			WHERE account_id = ? AND direction = 'outbound'
			  AND remote_uid > 0
			  AND (
			    LOWER(TRIM(message_id, '<> ')) = ?
			    OR LOWER(TRIM(message_id, '<> ')) LIKE ? ESCAPE '\'
			  )
			LIMIT 8
		`, accountID, lowerID, suffixPattern)
	}
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var existingMsgID string
		if sErr := rows.Scan(&existingMsgID); sErr == nil && MessageIDsMatchOutbound(cleanID, existingMsgID) {
			return true
		}
	}
	return false
}

// IsMessageBoundToRemoteUID 判断指定本地出站邮件是否已通过前置同步或 UIDPLUS 绑定真实远端 UID（彻底封堵改写 Message-ID 后的重复 APPEND）
func (s *Store) IsMessageBoundToRemoteUID(msgID int64) bool {
	if msgID <= 0 {
		return false
	}
	var remoteUID int64
	err := s.readDB.QueryRow(`
		SELECT remote_uid
		FROM messages
		WHERE id = ? AND direction = 'outbound'
		LIMIT 1
	`, msgID).Scan(&remoteUID)
	return err == nil && remoteUID > 0
}

// BindOutboundRemoteUID 在 IMAP APPEND 返回 UIDPLUS 新分配的远端 UID 时，将本地负数 UID 发件记录原地升级绑定
func (s *Store) BindOutboundRemoteUID(msgID int64, mailbox string, remoteUID uint32) error {
	if msgID <= 0 || remoteUID == 0 {
		return nil
	}
	mbox := normalizeMailboxWithDefault(mailbox, "Sent")
	storageUID := computeStorageUID(mbox, remoteUID)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var accountID int64
	var curRemoteUID int64
	if err := tx.QueryRow(`SELECT account_id, remote_uid FROM messages WHERE id = ? AND direction = 'outbound'`, msgID).Scan(&accountID, &curRemoteUID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	if curRemoteUID > 0 {
		return nil
	}

	var occupiedID int64
	if err := tx.QueryRow(`SELECT id FROM messages WHERE account_id = ? AND uid = ?`, accountID, storageUID).Scan(&occupiedID); err == nil && occupiedID != msgID {
		return nil
	}

	if _, err := tx.Exec(`
		UPDATE messages
		SET mailbox = ?, sender_key = LOWER(TRIM(sender_key)), uid = ?, remote_uid = ?
		WHERE id = ?
	`, mbox, storageUID, int64(remoteUID), msgID); err != nil {
		return err
	}
	return tx.Commit()
}

func messageSummaryColumns(msgAlias, accAlias string) string {
	return fmt.Sprintf(
		"%[1]s.id, %[1]s.account_id, %[2]s.email, %[2]s.display_name, %[2]s.provider, COALESCE(%[2]s.proxy_mode, 'auto_proxy'), "+
			"%[1]s.mailbox, %[1]s.uid, %[1]s.remote_uid, %[1]s.message_id, %[1]s.subject, %[1]s.from_name, %[1]s.from_address, "+
			"%[1]s.to_address, %[1]s.cc_address, %[1]s.reply_to, %[1]s.received_at, %[1]s.snippet, %[1]s.otp_code, %[1]s.verify_url, "+
			"%[1]s.otp_ttl_sec, %[1]s.otp_platform, %[1]s.otp_consumed_at, %[1]s.otp_consumed_by, %[1]s.direction, "+
			"%[1]s.sender_key, CASE WHEN EXISTS (SELECT 1 FROM sender_prefs sp_blk WHERE sp_blk.sender_key = %[1]s.sender_key AND sp_blk.is_blocked = 1) THEN 1 ELSE 0 END, "+
			"%[1]s.is_read, %[1]s.is_starred, %[1]s.has_attachments, %[1]s.raw_size, "+
			"COALESCE(%[1]s.transport, 'imap'), COALESCE(%[1]s.remote_id, ''), COALESCE(%[1]s.delivered_to, ''), "+
			"COALESCE(%[1]s.snoozed_until, 0), COALESCE(%[1]s.snooze_note, ''), COALESCE(%[1]s.snoozed_back_at, 0), COALESCE(%[2]s.exclude_from_unified, 0)",
		msgAlias, accAlias,
	)
}

func scanMessageSummary(sc rowScanner, extraDest ...any) (MessageSummary, error) {
	var item MessageSummary
	var uid, remoteUID int64
	var isBlocked, isRead, isStarred, hasAtt, excludeFromUnified int
	dest := make([]any, 0, 38+len(extraDest))
	dest = append(dest,
		&item.ID, &item.AccountID, &item.AccountEmail, &item.AccountName, &item.AccountProvider, &item.AccountProxyMode,
		&item.Mailbox, &uid, &remoteUID, &item.MessageID, &item.Subject, &item.FromName, &item.FromAddress,
		&item.ToAddress, &item.CcAddress, &item.ReplyTo, &item.ReceivedAt, &item.Snippet, &item.OTPCode, &item.VerifyURL,
		&item.OTPTTLSec, &item.OTPPlatform, &item.OTPConsumedAt, &item.OTPConsumedBy, &item.Direction,
		&item.SenderKey, &isBlocked,
		&isRead, &isStarred, &hasAtt, &item.RawSize,
		&item.Transport, &item.RemoteID, &item.DeliveredTo,
		&item.SnoozedUntil, &item.SnoozeNote, &item.SnoozedBackAt, &excludeFromUnified,
	)
	dest = append(dest, extraDest...)
	if err := sc.Scan(dest...); err != nil {
		return MessageSummary{}, err
	}
	item.UID = resolveEffectiveUID(uid, remoteUID)
	if item.Mailbox == "" {
		item.Mailbox = "INBOX"
	}
	if item.Direction == "" {
		item.Direction = "inbound"
	}
	if strings.TrimSpace(item.SenderKey) == "" {
		item.SenderKey = ComputeConversationKey(item.Direction, item.FromAddress, item.FromName, item.ToAddress)
	}
	item.SenderBlocked = isBlocked != 0
	item.IsRead = isRead != 0
	item.IsStarred = isStarred != 0
	item.HasAttachments = hasAtt != 0
	if strings.TrimSpace(item.Transport) == "" {
		item.Transport = "imap"
	}
	item.AccountExcludeFromUnified = excludeFromUnified != 0
	return item, nil
}

// buildMessageQueryWhere 根据视图筛选条件构建共享 WHERE 子句与参数，供列表查询与精准一键已读共用
func (s *Store) buildMessageQueryWhere(q MessageQuery) (whereSQL string, args []any, parsed ParsedSearchQuery, empty bool, err error) {
	var folderKeys []string
	if q.FolderID > 0 {
		matchedKeys, foundFolder, fErr := s.resolveFolderMatchedSenderKeys(q.FolderID, q.AccountID)
		if fErr != nil {
			return "", nil, parsed, false, fErr
		}
		if !foundFolder || len(matchedKeys) == 0 {
			return "", nil, parsed, true, nil
		}
		folderKeys = matchedKeys
	}
	whereSQL, args, parsed, err = buildMessageQueryWhereWithFolderKeys(q, folderKeys)
	return whereSQL, args, parsed, false, err
}

func buildMessageQueryWhereWithFolderKeys(q MessageQuery, folderKeys []string) (whereSQL string, args []any, parsed ParsedSearchQuery, err error) {
	var where []string

	where = append(where, "m.is_deleted = 0")
	if q.AccountID > 0 {
		where = append(where, "m.account_id = ?")
		args = append(args, q.AccountID)
	} else if q.FolderID <= 0 {
		where = append(where, "a.exclude_from_unified = 0")
	}

	senderKeyNorm := strings.ToLower(strings.TrimSpace(q.SenderKey))
	if senderKeyNorm != "" {
		where = append(where, fmt.Sprintf("(%s) = ?", SenderKeyExpr))
		args = append(args, senderKeyNorm)
	}

	if q.FolderID > 0 && len(folderKeys) > 0 {
		placeholders := make([]string, len(folderKeys))
		for i, k := range folderKeys {
			placeholders[i] = "?"
			args = append(args, k)
		}
		where = append(where, fmt.Sprintf("(%s) IN (%s)", SenderKeyExpr, strings.Join(placeholders, ",")))
	}

	kw := strings.TrimSpace(q.Search)
	// 先解析搜索语句：分词后没有任何有效过滤项（如仅输入空算子）时不得视为"已搜索"而跳过收件箱与屏蔽发件人隔离
	var searchConds []string
	var searchArgs []any
	hasSearch := false
	if kw != "" {
		conds, sArgs, parsedQuery, searchErr := buildSearchConditions(kw)
		if searchErr != nil {
			return "", nil, parsedQuery, searchErr
		}
		parsed = parsedQuery
		searchConds, searchArgs = conds, sArgs
		hasSearch = len(conds) > 0
	}
	filterNorm := strings.ToLower(strings.TrimSpace(q.Filter))
	nowUnix := time.Now().Unix()
	if filterNorm == "snoozed" {
		where = append(where, "m.snoozed_until > ?")
		args = append(args, nowUnix)
	} else if senderKeyNorm != "" {
		// 指定联系人钻取视图默认包含与该联系人的全部收发往来，仅按轻量子筛过滤
		switch filterNorm {
		case "sent":
			where = append(where, "m.direction = 'outbound'")
		case "spam":
			where = append(where, sqlSpamCondition("m"))
		case "otp":
			where = append(where, sqlOTPMatchCond("m"))
		case "starred":
			where = append(where, "m.is_starred = 1")
		case "unread":
			where = append(where, "m.is_read = 0")
		}
	} else if q.FolderID > 0 {
		// 自定义文件夹视图包含文件夹内联系人的收发往来与正常可见邮件，排除已屏蔽发件人
		where = append(where, sqlTGDefaultVisibleCondition("m"), "NOT "+sqlBlockedSenderCondition("m"))
		switch filterNorm {
		case "sent":
			where = append(where, "m.direction = 'outbound'")
		case "otp":
			where = append(where, sqlOTPMatchCond("m"))
		case "starred":
			where = append(where, "m.is_starred = 1")
		case "unread":
			where = append(where, "m.is_read = 0")
		}
	} else {
		switch filterNorm {
		case "sent":
			where = append(where, "m.direction = 'outbound'")
		case "spam":
			where = append(where, sqlSpamCondition("m"))
		case "otp":
			where = append(where, sqlOTPMatchCond("m"))
		case "starred":
			where = append(where, "m.is_starred = 1")
		case "unread":
			where = append(where, "m.is_read = 0", sqlInboxCondition("m"))
			if !hasSearch {
				where = append(where, "COALESCE(m.snoozed_until, 0) <= ?")
				args = append(args, nowUnix)
			}
		case "feedback":
			where = append(where, sqlOfficialFeedbackCondition("m", "a"))
		default:
			if !hasSearch {
				where = append(where, sqlInboxCondition("m"), "COALESCE(m.snoozed_until, 0) <= ?")
				args = append(args, nowUnix)
			}
		}
	}

	if hasSearch {
		where = append(where, searchConds...)
		args = append(args, searchArgs...)
	}

	whereSQL = strings.Join(where, " AND ")
	return whereSQL, args, parsed, nil
}

// MarkQueryRead 将符合指定视图筛选条件（账号、文件夹、发件人、过滤条件、搜索关键词）的未读邮件一键标为已读
func (s *Store) MarkQueryRead(q MessageQuery) ([]MessageFlagTarget, error) {
	collectUnreadIDs := func(whereSQL string, args []any, idSeen map[int64]struct{}, ids *[]int64) error {
		qCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		query := fmt.Sprintf(`
			SELECT m.id
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s AND m.is_read = 0 AND m.direction != 'outbound'
		`, whereSQL)
		rows, err := s.readDB.QueryContext(qCtx, query, args...)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id int64
			if scanErr := rows.Scan(&id); scanErr != nil {
				_ = rows.Close()
				return scanErr
			}
			if _, ok := idSeen[id]; !ok {
				idSeen[id] = struct{}{}
				*ids = append(*ids, id)
			}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		_ = rows.Close()
		return nil
	}

	idSeen := make(map[int64]struct{})
	var ids []int64

	if q.FolderID > 0 {
		matchedKeys, foundFolder, fErr := s.resolveFolderMatchedSenderKeys(q.FolderID, q.AccountID)
		if fErr != nil {
			return nil, fErr
		}
		if !foundFolder || len(matchedKeys) == 0 {
			return nil, nil
		}
		for start := 0; start < len(matchedKeys); start += sqliteMaxIDChunk {
			end := start + sqliteMaxIDChunk
			if end > len(matchedKeys) {
				end = len(matchedKeys)
			}
			whereSQL, args, _, buildErr := buildMessageQueryWhereWithFolderKeys(q, matchedKeys[start:end])
			if buildErr != nil {
				return nil, buildErr
			}
			if err := collectUnreadIDs(whereSQL, args, idSeen, &ids); err != nil {
				return nil, err
			}
		}
	} else {
		whereSQL, args, _, empty, err := s.buildMessageQueryWhere(q)
		if err != nil {
			return nil, err
		}
		if empty {
			return nil, nil
		}
		if err := collectUnreadIDs(whereSQL, args, idSeen, &ids); err != nil {
			return nil, err
		}
	}

	if len(ids) == 0 {
		return nil, nil
	}
	return s.SetMessagesRead(ids, true)
}

// ListMessages 按条件与全文索引查询邮件摘要列表及匹配总数
func (s *Store) ListMessages(q MessageQuery) ([]MessageSummary, int, error) {
	if q.Limit <= 0 || q.Limit > 200 {
		q.Limit = 60
	}
	if q.Offset < 0 {
		q.Offset = 0
	}

	whereSQL, args, parsedSearch, empty, wErr := s.buildMessageQueryWhere(q)
	if wErr != nil {
		return nil, 0, wErr
	}
	if empty {
		return []MessageSummary{}, 0, nil
	}

	queryCtx := context.Background()
	var cancel context.CancelFunc
	if strings.TrimSpace(q.Search) != "" || parsedSearch.HasRegex {
		queryCtx, cancel = context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
	}

	var total int
	countSQL := fmt.Sprintf(`
		SELECT COUNT(*)
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE %s
	`, whereSQL)
	if err := s.readDB.QueryRowContext(queryCtx, countSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	orderBy := "m.received_at DESC, m.id DESC"
	var orderArgs []any
	if strings.EqualFold(strings.TrimSpace(q.Filter), "snoozed") {
		orderBy = "m.snoozed_until ASC, m.id DESC"
	} else if strings.EqualFold(strings.TrimSpace(q.SortBy), "relevance") && strings.TrimSpace(q.Search) != "" {
		if scoreSQL, sArgs := buildRelevanceScoreSQL(parsedSearch); scoreSQL != "" {
			orderBy = scoreSQL + " DESC, m.received_at DESC, m.id DESC"
			orderArgs = sArgs
		}
	}
	listSQL := fmt.Sprintf(`
		SELECT %s
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE %s
		ORDER BY %s
		LIMIT ? OFFSET ?
	`, messageSummaryColumns("m", "a"), whereSQL, orderBy)

	listArgs := make([]any, 0, len(args)+len(orderArgs)+2)
	listArgs = append(listArgs, args...)
	listArgs = append(listArgs, orderArgs...)
	listArgs = append(listArgs, q.Limit, q.Offset)
	rows, err := s.readDB.QueryContext(queryCtx, listSQL, listArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	list := make([]MessageSummary, 0)
	for rows.Next() {
		item, err := scanMessageSummary(rows)
		if err != nil {
			return nil, 0, err
		}
		list = append(list, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	if len(list) > 0 && strings.TrimSpace(q.Search) != "" {
		s.hydrateSearchMatchContexts(queryCtx, list, parsedSearch)
	}
	return list, total, nil
}

// hydrateSearchMatchContexts 针对当前页命中的少量邮件批量补全命中位置标记与精准上下文摘要窗口，零额外全表扫描。
func (s *Store) hydrateSearchMatchContexts(ctx context.Context, list []MessageSummary, parsed ParsedSearchQuery) {
	terms := parsed.collectSnippetTerms()
	var compiledRegexps []*regexp.Regexp
	for _, pat := range parsed.Regexps {
		if re, err := compileCachedSQLiteRegexp(pat); err == nil {
			compiledRegexps = append(compiledRegexps, re)
		}
	}
	if len(terms) == 0 && len(parsed.From) == 0 && len(compiledRegexps) == 0 {
		return
	}

	placeholders := make([]string, len(list))
	idArgs := make([]any, len(list))
	idxByID := make(map[int64]int, len(list))
	senderKeySet := make(map[string]struct{}, len(list))
	for i := range list {
		placeholders[i] = "?"
		idArgs[i] = list[i].ID
		idxByID[list[i].ID] = i
		sk := strings.ToLower(strings.TrimSpace(list[i].SenderKey))
		if sk != "" {
			senderKeySet[sk] = struct{}{}
		}
	}

	type extraRow struct {
		textBody          string
		translatedSubject string
		translatedBody    string
	}
	extras := make(map[int64]extraRow, len(list))
	bodySQL := fmt.Sprintf(`
		SELECT id, SUBSTR(text_body, 1, 65536), translated_subject, SUBSTR(translated_body, 1, 65536)
		FROM messages
		WHERE id IN (%s)
	`, strings.Join(placeholders, ","))
	if rows, err := s.readDB.QueryContext(ctx, bodySQL, idArgs...); err == nil {
		for rows.Next() {
			var id int64
			var ex extraRow
			if scanErr := rows.Scan(&id, &ex.textBody, &ex.translatedSubject, &ex.translatedBody); scanErr == nil {
				extras[id] = ex
			}
		}
		_ = rows.Close()
	}

	attsByMsg := make(map[int64][]string)
	attSQL := fmt.Sprintf(`
		SELECT message_id, filename
		FROM attachments
		WHERE is_inline = 0 AND message_id IN (%s)
		ORDER BY id ASC
	`, strings.Join(placeholders, ","))
	if attRows, err := s.readDB.QueryContext(ctx, attSQL, idArgs...); err == nil {
		for attRows.Next() {
			var mid int64
			var fn string
			if scanErr := attRows.Scan(&mid, &fn); scanErr == nil && strings.TrimSpace(fn) != "" {
				attsByMsg[mid] = append(attsByMsg[mid], fn)
			}
		}
		_ = attRows.Close()
	}

	aliasByKey := make(map[string]string)
	if len(senderKeySet) > 0 {
		skPlaceholders := make([]string, 0, len(senderKeySet))
		skArgs := make([]any, 0, len(senderKeySet))
		for sk := range senderKeySet {
			skPlaceholders = append(skPlaceholders, "?")
			skArgs = append(skArgs, sk)
		}
		aliasSQL := fmt.Sprintf(`
			SELECT sender_key, custom_name
			FROM sender_prefs
			WHERE custom_name != '' AND sender_key IN (%s)
		`, strings.Join(skPlaceholders, ","))
		if aRows, err := s.readDB.QueryContext(ctx, aliasSQL, skArgs...); err == nil {
			for aRows.Next() {
				var sk, name string
				if scanErr := aRows.Scan(&sk, &name); scanErr == nil {
					aliasByKey[strings.ToLower(strings.TrimSpace(sk))] = name
				}
			}
			_ = aRows.Close()
		}
	}

	matchesAny := func(haystack string, checkTerms []string) bool {
		if strings.TrimSpace(haystack) == "" {
			return false
		}
		low := strings.ToLower(haystack)
		for _, t := range checkTerms {
			lt := strings.ToLower(strings.TrimSpace(t))
			if lt != "" && strings.Contains(low, lt) {
				return true
			}
		}
		for _, re := range compiledRegexps {
			if re.MatchString(haystack) {
				return true
			}
		}
		return false
	}

	fromCheckTerms := append(append([]string{}, terms...), parsed.From...)

	for i := range list {
		item := &list[i]
		ex := extras[item.ID]
		var fields []string
		addField := func(f string) {
			for _, existing := range fields {
				if existing == f {
					return
				}
			}
			fields = append(fields, f)
		}

		if matchesAny(item.OTPCode, terms) {
			addField("otp")
		}
		if matchesAny(item.Subject, terms) {
			addField("subject")
		}
		if matchesAny(item.FromName, fromCheckTerms) || matchesAny(item.FromAddress, fromCheckTerms) {
			addField("from")
		}
		if alias := aliasByKey[strings.ToLower(strings.TrimSpace(item.SenderKey))]; alias != "" && matchesAny(alias, fromCheckTerms) {
			addField("alias")
		}

		var matchedAtt string
		for _, fn := range attsByMsg[item.ID] {
			if matchesAny(fn, terms) {
				matchedAtt = fn
				addField("attachment")
				break
			}
		}

		var translatedSnippet string
		if ex.translatedSubject != "" && matchesAny(ex.translatedSubject, terms) {
			addField("translated")
			translatedSnippet = ex.translatedSubject
		}
		if ex.translatedBody != "" {
			if snip, ok := extractSearchContextSnippet(ex.translatedBody, terms, compiledRegexps, 132); ok {
				addField("translated")
				if translatedSnippet == "" {
					translatedSnippet = snip
				}
			}
		}

		var bodySnippet string
		if ex.textBody != "" {
			if snip, ok := extractSearchContextSnippet(ex.textBody, terms, compiledRegexps, 132); ok {
				addField("body")
				bodySnippet = snip
			}
		}

		if bodySnippet != "" {
			item.SearchSnippet = bodySnippet
		} else if translatedSnippet != "" {
			item.SearchSnippet = translatedSnippet
		} else if matchedAtt != "" {
			item.SearchSnippet = matchedAtt
		}

		if len(fields) > 0 {
			item.SearchMatches = fields
		}
	}
}

// GetMessage 获取单封邮件完整详情与附件清单
func (s *Store) GetMessage(id int64) (*MessageDetail, error) {
	var d MessageDetail
	query := fmt.Sprintf(`
		SELECT
			%s,
			m.in_reply_to, m.references_header,
			m.text_body, m.html_body, m.translated_subject, m.translated_body, m.translated_html,
			COALESCE(m.list_unsubscribe, ''), COALESCE(m.list_unsubscribe_post, ''), COALESCE(m.dkim_status, '')
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.id = ? AND m.is_deleted = 0
	`, messageSummaryColumns("m", "a"))

	summary, err := scanMessageSummary(
		s.readDB.QueryRow(query, id),
		&d.InReplyTo, &d.References,
		&d.TextBody, &d.HTMLBody, &d.TranslatedSubject, &d.TranslatedBody, &d.TranslatedHTML,
		&d.ListUnsubscribe, &d.ListUnsubscribePost, &d.DKIMStatus,
	)
	if err == sql.ErrNoRows {
		return nil, errors.New("邮件不存在或已删除")
	}
	if err != nil {
		return nil, err
	}
	d.MessageSummary = summary
	d.HasRemoteImages = DetectRemoteImages(d.HTMLBody)
	d.HasTranslatedHTML = strings.TrimSpace(d.TranslatedHTML) != ""

	attRows, err := s.readDB.Query(`
		SELECT att.id, att.message_id, COALESCE(m.transport, 'imap'), COALESCE(m.remote_id, ''), COALESCE(att.remote_att_id, ''),
			att.part_id, att.encoding, att.filename, att.content_type, att.content_id, att.is_inline, att.size, att.local_path
		FROM attachments att
		JOIN messages m ON m.id = att.message_id
		WHERE att.message_id = ?
		ORDER BY att.id ASC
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
			&a.ID, &a.MessageID, &a.Transport, &a.MessageRemoteID, &a.RemoteAttID,
			&a.PartID, &a.Encoding, &a.Filename,
			&a.ContentType, &a.ContentID, &inline, &a.Size, &a.LocalPath,
		); err != nil {
			return nil, err
		}
		if strings.TrimSpace(a.Transport) == "" {
			a.Transport = d.Transport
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
			COALESCE(m.transport, 'imap'), COALESCE(m.remote_id, ''), COALESCE(att.remote_att_id, ''),
			att.part_id, att.encoding, att.filename, att.content_type,
			att.content_id, att.is_inline, att.size, att.local_path
		FROM attachments att
		JOIN messages m ON m.id = att.message_id
		WHERE att.message_id = ? AND att.id = ? AND m.is_deleted = 0
	`, messageID, attID).Scan(
		&a.ID, &a.MessageID, &a.AccountID, &a.Mailbox, &uid, &remoteUID,
		&a.Transport, &a.MessageRemoteID, &a.RemoteAttID,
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

// ListAttachmentsByMessageIDs 按邮件 ID 列表查询全部非内联真实附件（去重过滤无效 ID，按 sqliteMaxIDChunk 分块）
func (s *Store) ListAttachmentsByMessageIDs(messageIDs []int64) ([]Attachment, error) {
	seen := make(map[int64]struct{}, len(messageIDs))
	uniqIDs := make([]int64, 0, len(messageIDs))
	for _, id := range messageIDs {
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
		return []Attachment{}, nil
	}
	sort.Slice(uniqIDs, func(i, j int) bool { return uniqIDs[i] < uniqIDs[j] })

	out := make([]Attachment, 0)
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
		rows, err := s.readDB.Query(fmt.Sprintf(`
			SELECT
				att.id, att.message_id, m.account_id, m.mailbox, m.uid, m.remote_uid,
				COALESCE(m.transport, 'imap'), COALESCE(m.remote_id, ''), COALESCE(att.remote_att_id, ''),
				att.part_id, att.encoding, att.filename, att.content_type,
				att.content_id, att.is_inline, att.size, att.local_path
			FROM attachments att
			JOIN messages m ON m.id = att.message_id
			WHERE att.message_id IN (%s) AND m.is_deleted = 0 AND att.is_inline = 0
			ORDER BY att.message_id ASC, att.id ASC
		`, strings.Join(placeholders, ",")), idArgs...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var a Attachment
			var uid, remoteUID int64
			var inline int
			if err := rows.Scan(
				&a.ID, &a.MessageID, &a.AccountID, &a.Mailbox, &uid, &remoteUID,
				&a.Transport, &a.MessageRemoteID, &a.RemoteAttID,
				&a.PartID, &a.Encoding, &a.Filename, &a.ContentType,
				&a.ContentID, &inline, &a.Size, &a.LocalPath,
			); err != nil {
				_ = rows.Close()
				return nil, err
			}
			if a.Mailbox == "" {
				a.Mailbox = "INBOX"
			}
			a.MessageUID = resolveEffectiveUID(uid, remoteUID)
			a.IsInline = inline != 0
			a.Cached = a.LocalPath != ""
			out = append(out, a)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
	}
	return out, nil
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

// MessageFlagTarget 返回需要同步回远端服务器（IMAP 或 Graph）的多态定位目标
type MessageFlagTarget struct {
	AccountID int64
	Transport string
	Mailbox   string
	UID       uint32
	RemoteID  string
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

// FindMessageIDByRemoteID 按 (account_id, remote_id) 查询已有邮件 ID，用于入站前置去重。
func (s *Store) FindMessageIDByRemoteID(accountID int64, remoteID string) (int64, bool, error) {
	rid := strings.TrimSpace(remoteID)
	if rid == "" {
		return 0, false, nil
	}
	var id int64
	err := s.readDB.QueryRow("SELECT id FROM messages WHERE account_id = ? AND remote_id = ?", accountID, rid).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return id, true, nil
}

// SoftDeleteMessageByRemoteID 利用部分唯一索引 idx_messages_remote_id 按 (account_id, remote_id) 单点定位并软删除邮件；
// mailbox 非空时限定归属文件夹，避免 Graph 跨箱移动后旧文件夹的 @removed 误删已落入新文件夹的同 remote_id 邮件。
func (s *Store) SoftDeleteMessageByRemoteID(accountID int64, mailbox, remoteID string) (bool, error) {
	rid := strings.TrimSpace(remoteID)
	mb := strings.TrimSpace(mailbox)
	if accountID <= 0 || rid == "" {
		return false, nil
	}
	var msgID int64
	var err error
	if mb == "" {
		err = s.readDB.QueryRow(
			`SELECT id FROM messages WHERE account_id = ? AND remote_id = ? AND is_deleted = 0 LIMIT 1`,
			accountID, rid,
		).Scan(&msgID)
	} else {
		err = s.readDB.QueryRow(
			`SELECT id FROM messages WHERE account_id = ? AND remote_id = ? AND is_deleted = 0 AND LOWER(TRIM(COALESCE(mailbox, 'INBOX'))) = LOWER(?) LIMIT 1`,
			accountID, rid, mb,
		).Scan(&msgID)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	targets, err := s.SoftDeleteMessages([]int64{msgID})
	return len(targets) > 0, err
}

// RestoreMessages 将已软删除的邮件无损恢复（供 5 秒 Undo 撤销删除使用）并返回对应的远端同步目标
func (s *Store) RestoreMessages(ids []int64) ([]MessageFlagTarget, error) {
	return s.updateMessageBoolColumn(ids, "is_deleted", false)
}

// MarkAllRead 将指定账号（0 代表全部账号）主收件箱的所有未读邮件一键标为已读（不误标垃圾箱）
func (s *Store) MarkAllRead(accountID int64) ([]MessageFlagTarget, error) {
	return s.markConditionRead(accountID, sqlInboxCondition("m"))
}

// MarkSpamRead 将指定账号（0 代表全部账号）垃圾邮件箱内的所有未读邮件一键标为已读
func (s *Store) MarkSpamRead(accountID int64) ([]MessageFlagTarget, error) {
	return s.markConditionRead(accountID, sqlSpamCondition("m"))
}

func (s *Store) markConditionRead(accountID int64, condSQL string) ([]MessageFlagTarget, error) {
	var rows *sql.Rows
	var err error
	if accountID > 0 {
		rows, err = s.readDB.Query(fmt.Sprintf(`SELECT m.id FROM messages m WHERE m.account_id = ? AND m.is_deleted = 0 AND m.is_read = 0 AND (%s)`, condSQL), accountID)
	} else {
		rows, err = s.readDB.Query(fmt.Sprintf(`SELECT m.id FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.is_deleted = 0 AND m.is_read = 0 AND a.exclude_from_unified = 0 AND (%s)`, condSQL))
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

		rows, err := s.readDB.Query(fmt.Sprintf(`SELECT account_id, COALESCE(transport, 'imap'), mailbox, uid, remote_uid, COALESCE(remote_id, '') FROM messages WHERE id IN (%s)`, inClause), idArgs...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var t MessageFlagTarget
			var transport string
			var uid, remoteUID int64
			if err := rows.Scan(&t.AccountID, &transport, &t.Mailbox, &uid, &remoteUID, &t.RemoteID); err == nil {
				transport = strings.ToLower(strings.TrimSpace(transport))
				if transport == "graph" {
					t.RemoteID = strings.TrimSpace(t.RemoteID)
					if t.RemoteID != "" {
						if t.Mailbox == "" {
							t.Mailbox = "INBOX"
						}
						t.Transport = "graph"
						targets = append(targets, t)
					}
					continue
				}
				effUID := resolveEffectiveUID(uid, remoteUID)
				if effUID > 0 {
					if t.Mailbox == "" {
						t.Mailbox = "INBOX"
					}
					t.Transport = "imap"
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

// GetOverviewCounts 返回侧边栏全局统计角标（主收件箱隔离垃圾箱与已发送，OTP 跨箱兜底）
func (s *Store) GetOverviewCounts() (OverviewCounts, error) {
	return s.GetOverviewCountsByAccount(0)
}

// buildOverviewCountsByAccountSQL 构造全局（accountID <= 0）或指定单账号（accountID > 0）的侧边栏统计查询。
func buildOverviewCountsByAccountSQL(accountID int64) (string, []any) {
	inboxCond := sqlInboxCondition("m")
	spamCond := sqlSpamCondition("m")
	feedbackCond := sqlOfficialFeedbackCondition("m", "a")
	otpCond := sqlOTPMatchCond("m")
	whereClause := "WHERE m.is_deleted = 0"
	var args []any
	if accountID > 0 {
		whereClause += " AND m.account_id = ?"
		args = append(args, accountID)
	} else {
		whereClause += " AND a.exclude_from_unified = 0"
	}
	query := fmt.Sprintf(`
		SELECT
			COALESCE(SUM(CASE WHEN %[1]s THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN m.is_read = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN %[5]s THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN m.is_starred = 1 THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN m.direction = 'outbound' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN %[2]s THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN m.is_read = 0 AND (%[2]s) THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN %[3]s THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN m.is_read = 0 AND COALESCE(m.direction, 'inbound') != 'outbound' AND (%[3]s) THEN 1 ELSE 0 END), 0)
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		%[4]s
	`, inboxCond, spamCond, feedbackCond, whereClause, otpCond)
	return query, args
}

// GetOverviewCountsByAccount 返回全局（accountID <= 0）或指定单账号（accountID > 0）的侧边栏统计角标
func (s *Store) GetOverviewCountsByAccount(accountID int64) (OverviewCounts, error) {
	var c OverviewCounts
	query, args := buildOverviewCountsByAccountSQL(accountID)
	err := s.readDB.QueryRow(query, args...).Scan(
		&c.Total, &c.Unread, &c.OTP, &c.Starred, &c.Sent, &c.Spam, &c.SpamUnread,
		&c.Feedback, &c.FeedbackUnread,
	)
	if err != nil {
		return c, err
	}
	nowUnix := time.Now().Unix()
	// 主收件箱 total/unread 需排除挂起中的稍后处理邮件（单独扣除，保持统计主查询命中覆盖索引）
	if snoozedTotal, snoozedUnread, sErr := s.countSnoozedInbox(accountID, nowUnix); sErr == nil {
		c.Total -= snoozedTotal
		if c.Total < 0 {
			c.Total = 0
		}
		c.Unread -= snoozedUnread
		if c.Unread < 0 {
			c.Unread = 0
		}
	} else {
		return c, sErr
	}
	actionSQL, actionArgs := buildActionOverviewCountsSQL(accountID, nowUnix)
	if err := s.readDB.QueryRow(actionSQL, actionArgs...).Scan(
		&c.TasksOpen, &c.Snoozed, &c.UpcomingEvents, &c.UpcomingMeetings,
	); err != nil {
		return c, err
	}
	return c, nil
}

// countSnoozedInbox 统计当前仍处于挂起状态且属于主收件箱的邮件总数与未读数
func (s *Store) countSnoozedInbox(accountID, nowUnix int64) (int, int, error) {
	query := fmt.Sprintf(`
		SELECT
			COALESCE(SUM(CASE WHEN (%[1]s) THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN m.is_read = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0)
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.is_deleted = 0 AND COALESCE(m.snoozed_until, 0) > ?`, sqlInboxCondition("m"))
	var args []any
	args = append(args, nowUnix)
	if accountID > 0 {
		query += " AND m.account_id = ?"
		args = append(args, accountID)
	} else {
		query += " AND a.exclude_from_unified = 0"
	}
	var total, unread int
	if err := s.readDB.QueryRow(query, args...).Scan(&total, &unread); err != nil {
		return 0, 0, err
	}
	return total, unread, nil
}

// buildActionOverviewCountsSQL 构造行动中心聚合计数查询：未完成待办、稍后处理挂起中邮件、未来 7 天日程与会议。
func buildActionOverviewCountsSQL(accountID, nowUnix int64) (string, []any) {
	var taskWhere, snoozeWhere, eventWhere string
	var args []any
	if accountID > 0 {
		taskWhere = " AND account_id = ?"
		snoozeWhere = " AND m.account_id = ?"
		eventWhere = " AND account_id = ?"
		args = []any{accountID, nowUnix, accountID, nowUnix, nowUnix + 7*86400, accountID, nowUnix, nowUnix + 7*86400, accountID}
	} else {
		snoozeWhere = " AND a.exclude_from_unified = 0"
		args = []any{nowUnix, nowUnix, nowUnix + 7*86400, nowUnix, nowUnix + 7*86400}
	}
	query := fmt.Sprintf(`
		SELECT
			(SELECT COUNT(*) FROM tasks t WHERE t.status = 'open'%s),
			(SELECT COUNT(*) FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.is_deleted = 0 AND m.snoozed_until > ?%s),
			(SELECT COUNT(*) FROM calendar_events ce WHERE ce.start_at >= ? AND ce.start_at <= ? AND LOWER(COALESCE(ce.rsvp_status, '')) != 'cancelled' AND UPPER(COALESCE(ce.method, '')) != 'CANCEL'%s),
			(SELECT COUNT(*) FROM calendar_events ce WHERE ce.start_at >= ? AND ce.start_at <= ? AND LOWER(COALESCE(ce.rsvp_status, '')) != 'cancelled' AND UPPER(COALESCE(ce.method, '')) != 'CANCEL' AND (ce.meeting_url != '' OR UPPER(COALESCE(ce.method, '')) = 'REQUEST')%s)
	`, taskWhere, snoozeWhere, eventWhere, eventWhere)
	return query, args
}

// MaxMessageID 返回当前数据库中最大的邮件主键 ID（用于跨进程共享数据库时的实时增量观测）
func (s *Store) MaxMessageID() (int64, error) {
	var maxID int64
	err := s.readDB.QueryRow(`SELECT COALESCE(MAX(id), 0) FROM messages`).Scan(&maxID)
	return maxID, err
}

// ResetAccountUIDsForValidityChange 在主收件箱 INBOX 的 IMAP UIDVALIDITY 变更时，
// 将本地既有正数 UID 历史邮件原子迁入负数归档槽位并清零 remote_uid，保留用户历史邮件/星标并释放正数 UID 空间
func (s *Store) ResetAccountUIDsForValidityChange(accountID int64, newValidity uint32) (int64, error) {
	return s.ResetMailboxUIDsForValidityChange(accountID, "INBOX", newValidity)
}

// ResetMailboxUIDsForValidityChange 在指定文件夹（INBOX 或 Spam 等附属目录）的 UIDVALIDITY 变更时，
// 原子归档该文件夹下的历史正数 UID 邮件至严格唯一的负数槽位并重置对应同步游标，避免新 UID 与旧记录碰撞丢信或误回写远端 Flag
func (s *Store) ResetMailboxUIDsForValidityChange(accountID int64, mailbox string, newValidity uint32) (int64, error) {
	if accountID <= 0 {
		return 0, errors.New("无效的账号 ID")
	}
	mbox := strings.TrimSpace(mailbox)
	if mbox == "" {
		mbox = "INBOX"
	}
	isInbox := strings.EqualFold(mbox, "INBOX")

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback() }()

	var minUID sql.NullInt64
	if err := tx.QueryRow(`SELECT MIN(uid) FROM messages WHERE account_id = ? AND uid <= 0`, accountID).Scan(&minUID); err != nil {
		return 0, fmt.Errorf("查询账号最小归档 UID 失败: %w", err)
	}
	baseNeg := int64(0)
	if minUID.Valid && minUID.Int64 < 0 {
		baseNeg = minUID.Int64
	}

	var res sql.Result
	if isInbox {
		res, err = tx.Exec(`
			UPDATE messages
			SET uid = ? - id, remote_uid = 0
			WHERE account_id = ? AND uid > 0 AND (LOWER(mailbox) = 'inbox' OR mailbox = '')
		`, baseNeg, accountID)
	} else {
		res, err = tx.Exec(`
			UPDATE messages
			SET uid = ? - id, remote_uid = 0
			WHERE account_id = ? AND uid > 0 AND LOWER(mailbox) = LOWER(?)
		`, baseNeg, accountID, mbox)
	}
	if err != nil {
		return 0, fmt.Errorf("迁移旧 UIDValidity 历史邮件槽位失败: %w", err)
	}
	migrated, _ := res.RowsAffected()

	now := time.Now().UTC()
	if isInbox {
		if _, err := tx.Exec(`
			UPDATE accounts
			SET uid_validity = ?,
				last_synced_uid = 0,
				full_sync_done = CASE WHEN initial_fetch_limit = ? THEN 0 ELSE full_sync_done END,
				last_sync_at = ?
			WHERE id = ?
		`, newValidity, FullSyncFetchLimit, now, accountID); err != nil {
			return 0, fmt.Errorf("更新账号新 UIDValidity 游标失败: %w", err)
		}
	} else {
		if _, err := tx.Exec(`
			INSERT INTO account_folder_cursors(account_id, mailbox, uid_validity, last_synced_uid, full_sync_done, updated_at)
			VALUES(?, ?, ?, 0, 0, ?)
			ON CONFLICT(account_id, mailbox) DO UPDATE SET
				uid_validity = excluded.uid_validity,
				last_synced_uid = 0,
				full_sync_done = 0,
				updated_at = excluded.updated_at
		`, accountID, mbox, newValidity, now); err != nil {
			return 0, fmt.Errorf("更新文件夹新 UIDValidity 游标失败: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("提交 UIDValidity 迁移事务失败: %w", err)
	}
	return migrated, nil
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
	query := fmt.Sprintf(`
		SELECT %s
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.id > ? AND m.is_deleted = 0
		ORDER BY m.id ASC
		LIMIT ?
	`, messageSummaryColumns("m", "a"))

	rows, err := s.readDB.Query(query, afterID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []MessageSummary
	for rows.Next() {
		item, err := scanMessageSummary(rows)
		if err != nil {
			return nil, err
		}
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
