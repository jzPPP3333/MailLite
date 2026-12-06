package store

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxBubbleTextRunes = 8000
	maxBubbleHTMLBytes = 512 * 1024
)

// SenderKeyExpr SQL 层双向对话对象索引列：写入与迁移阶段已按收发方向归一化至 m.sender_key
const SenderKeyExpr = `m.sender_key`

// ComputeSenderKey 计算收件场景的发件人会话标识
func ComputeSenderKey(fromAddress, fromName string) string {
	return ComputeConversationKey("inbound", fromAddress, fromName, "")
}

// ComputeConversationKey 计算与 SQL 表达式严格一致的双向对话唯一标识
func ComputeConversationKey(direction, fromAddress, fromName, toAddress string) string {
	if strings.EqualFold(strings.TrimSpace(direction), "outbound") {
		to := strings.ToLower(strings.TrimSpace(toAddress))
		if to != "" {
			return to
		}
	}
	addr := strings.ToLower(strings.TrimSpace(fromAddress))
	if addr != "" {
		return addr
	}
	name := strings.ToLower(strings.TrimSpace(fromName))
	if name != "" {
		return "name:" + name
	}
	return "unknown"
}

// CategoryCounts 统计当前筛选条件下全部、人物与通知/订阅会话数量
type CategoryCounts struct {
	All    int `json:"all"`
	People int `json:"people"`
	Feeds  int `json:"feeds"`
}

// SenderThread 表示 Telegram「对话模式」下按往来联系人聚合的单个会话（支持置顶、静音、归档夹与人物/通知分流）
type SenderThread struct {
	SenderKey           string    `json:"sender_key"`
	SenderName          string    `json:"sender_name"`
	SenderAddress       string    `json:"sender_address"`
	Category            string    `json:"category"`          // "people" | "feeds"
	CategoryOverride    string    `json:"category_override"` // "" | "people" | "feeds"
	Scene               string    `json:"scene"`             // "security" | "people" | "billing" | "dev" | "promo"
	SceneOverride       string    `json:"scene_override"`    // "" | "security" | "people" | "billing" | "dev" | "promo"
	FolderIDs           []int64   `json:"folder_ids"`
	OutboundCount       int       `json:"outbound_count"`
	IsPinned            bool      `json:"is_pinned"`
	IsMuted             bool      `json:"is_muted"`
	IsArchived          bool      `json:"is_archived"`
	TotalCount          int       `json:"total_count"`
	UnreadCount         int       `json:"unread_count"`
	OTPCount            int       `json:"otp_count"`
	StarredCount        int       `json:"starred_count"`
	AccountCount        int       `json:"account_count"`
	LastMessageID       int64     `json:"last_message_id"`
	LastAccountID       int64     `json:"last_account_id"`
	LastAccountEmail    string    `json:"last_account_email"`
	LastAccountName     string    `json:"last_account_name"`
	LastAccountProvider string    `json:"last_account_provider"`
	LastDirection       string    `json:"last_direction"`
	LastSubject         string    `json:"last_subject"`
	LastSnippet         string    `json:"last_snippet"`
	LastOTPCode         string    `json:"last_otp_code"`
	LastVerifyURL       string    `json:"last_verify_url"`
	LastReceivedAt      time.Time `json:"last_received_at"`
	LastIsRead          bool      `json:"last_is_read"`
	LastIsStarred       bool      `json:"last_is_starred"`
	LastHasAttachments  bool      `json:"last_has_attachments"`
}

// TriageSenderCandidate 表示待一键归档的通知/订阅类发件人候选
type TriageSenderCandidate struct {
	SenderKey      string    `json:"sender_key"`
	SenderName     string    `json:"sender_name"`
	SenderAddress  string    `json:"sender_address"`
	TotalCount     int       `json:"total_count"`
	UnreadCount    int       `json:"unread_count"`
	OTPCount       int       `json:"otp_count"`
	LastSubject    string    `json:"last_subject"`
	LastReceivedAt time.Time `json:"last_received_at"`
}

// TGTriagePlan 表示 TeleMail 一分钟快速分拣计划
type TGTriagePlan struct {
	UnreadOTPIDs        []int64                 `json:"unread_otp_ids"`
	UnreadOTPCount      int                     `json:"unread_otp_count"`
	StaleUnreadOTPCount int                     `json:"stale_unread_otp_count"`
	FeedSenders         []TriageSenderCandidate `json:"feed_senders"`
	TotalCleanable      int                     `json:"total_cleanable"`
}

// ChannelThread 表示 Telegram「频道模式」下按收件邮箱账号聚合的频道会话
type ChannelThread struct {
	AccountID          int64      `json:"account_id"`
	Email              string     `json:"email"`
	DisplayName        string     `json:"display_name"`
	Provider           string     `json:"provider"`
	Status             string     `json:"status"`
	LastError          string     `json:"last_error"`
	Enabled            bool       `json:"enabled"`
	TotalCount         int        `json:"total_count"`
	UnreadCount        int        `json:"unread_count"`
	OTPCount           int        `json:"otp_count"`
	StarredCount       int        `json:"starred_count"`
	LastMessageID      int64      `json:"last_message_id"`
	LastDirection      string     `json:"last_direction"`
	LastFromName       string     `json:"last_from_name"`
	LastFromAddress    string     `json:"last_from_address"`
	LastSubject        string     `json:"last_subject"`
	LastSnippet        string     `json:"last_snippet"`
	LastOTPCode        string     `json:"last_otp_code"`
	LastVerifyURL      string     `json:"last_verify_url"`
	LastReceivedAt     *time.Time `json:"last_received_at,omitempty"`
	LastIsRead         bool       `json:"last_is_read"`
	LastIsStarred      bool       `json:"last_is_starred"`
	LastHasAttachments bool       `json:"last_has_attachments"`
}

// OTPBotSummary 表示置顶虚拟会话「验证码速递 Bot」的聚合预览
type OTPBotSummary struct {
	TotalCount     int        `json:"total_count"`
	UnreadCount    int        `json:"unread_count"`
	LastMessageID  int64      `json:"last_message_id"`
	LastSenderName string     `json:"last_sender_name"`
	LastAccount    string     `json:"last_account"`
	LastSubject    string     `json:"last_subject"`
	LastOTPCode    string     `json:"last_otp_code"`
	LastVerifyURL  string     `json:"last_verify_url"`
	LastReceivedAt *time.Time `json:"last_received_at,omitempty"`
}

// ArchivedSummary 统计归档夹内的会话总数与未读总数
type ArchivedSummary struct {
	ThreadCount int `json:"thread_count"`
	UnreadCount int `json:"unread_count"`
}

// ChatBubbleMessage 用于 Telegram 右侧气泡流一次渲染正文、原生富文本、译文、验证链接与附件的富摘要对象
type ChatBubbleMessage struct {
	MessageSummary
	SenderKey         string       `json:"sender_key"`
	TextBody          string       `json:"text_body"`
	TextTruncated     bool         `json:"text_truncated"`
	HTMLBody          string       `json:"html_body,omitempty"`
	HTMLTruncated     bool         `json:"html_truncated,omitempty"`
	HasHTML           bool         `json:"has_html"`
	HasRemoteImages   bool         `json:"has_remote_images"`
	TranslatedSubject string       `json:"translated_subject"`
	TranslatedBody    string       `json:"translated_body"`
	TranslatedHTML    string       `json:"translated_html,omitempty"`
	HasTranslatedHTML bool         `json:"has_translated_html"`
	Attachments       []Attachment `json:"attachments"`
}

// ThreadQuery 发件人会话聚合查询参数
type ThreadQuery struct {
	AccountID int64
	FolderID  int64  // > 0 时仅筛选属于该自定义文件夹的会话
	Filter    string // all | unread | otp | starred
	Category  string // "" | "all" | "people" | "feeds"
	SortBy    string // "" | "time" | "unread_first" | "volume"
	Archived  bool   // true 时专查归档夹会话；false 时只查主列表未归档会话（但若带全局搜索词则不隐藏归档）
	Search    string
	Limit     int
	Offset    int
}

var hardNoReplySubstrings = []string{
	"noreply",
	"no-reply",
	"no_reply",
	"donotreply",
	"do-not-reply",
	"do_not_reply",
	"mailer-daemon",
	"postmaster",
}

var feedLocalSubstrings = []string{
	"notification",
	"notifications",
	"notify",
	"alert",
	"alerts",
	"billing",
	"invoice",
	"receipt",
	"receipts",
	"newsletter",
	"digest",
	"updates",
	"update",
	"security",
	"verify",
	"verification",
	"account",
	"accounts",
	"automated",
	"system",
	"daemon",
	"bounce",
	"robot",
}

var feedExactGenericLocals = map[string]struct{}{
	"info":    {},
	"service": {},
	"support": {},
	"team":    {},
	"hello":   {},
}

func trimTrailingDigits(s string) string {
	return strings.TrimRight(s, "0123456789")
}

func splitLocalTokens(local string) []string {
	return strings.FieldsFunc(local, func(r rune) bool {
		return r == '.' || r == '-' || r == '_' || r == '+' || r == ' '
	})
}

func isAutomatedFeedDomain(domain string) bool {
	if domain == "" {
		return false
	}
	if strings.HasPrefix(domain, "notifications.") ||
		strings.HasPrefix(domain, "mail.") ||
		strings.HasPrefix(domain, "em.") ||
		strings.Contains(domain, ".notifications.") ||
		strings.Contains(domain, ".mail.") ||
		strings.Contains(domain, ".em.") {
		return true
	}
	for _, suffix := range []string{"amazonses.com", "sendgrid.net", "mailgun.org"} {
		if domain == suffix || strings.HasSuffix(domain, "."+suffix) {
			return true
		}
	}
	return false
}

func isAutomatedLocalPart(localPart string) bool {
	if localPart == "" {
		return false
	}
	baseLocal := localPart
	if plusIdx := strings.IndexByte(baseLocal, '+'); plusIdx > 0 {
		baseLocal = baseLocal[:plusIdx]
	}
	baseNoDigits := trimTrailingDigits(baseLocal)
	if _, ok := feedExactGenericLocals[baseLocal]; ok {
		return true
	}
	if _, ok := feedExactGenericLocals[baseNoDigits]; ok {
		return true
	}
	for _, kw := range feedLocalSubstrings {
		if strings.Contains(localPart, kw) {
			return true
		}
	}
	for _, tok := range splitLocalTokens(localPart) {
		switch trimTrailingDigits(tok) {
		case "news", "auth", "auto", "bot", "admin", "marketing", "promo":
			return true
		}
	}
	for _, kw := range []string{"news", "auth", "auto"} {
		if strings.HasPrefix(baseNoDigits, kw) || strings.HasSuffix(baseNoDigits, kw) {
			return true
		}
	}
	if strings.HasPrefix(baseNoDigits, "bot") && baseNoDigits != "both" {
		return true
	}
	if strings.HasSuffix(baseNoDigits, "bot") &&
		!strings.HasSuffix(baseNoDigits, "abbot") &&
		!strings.HasSuffix(baseNoDigits, "talbot") {
		return true
	}
	return false
}

// InferSenderCategory 纯本地确定性推断联系人分类（"people" | "feeds"），手动覆盖优先
func InferSenderCategory(senderKey, peerAddr, categoryOverride string, otpCount, verifyCount, outboundCount int) string {
	switch strings.ToLower(strings.TrimSpace(categoryOverride)) {
	case "people":
		return "people"
	case "feeds":
		return "feeds"
	}

	addr := strings.ToLower(strings.TrimSpace(peerAddr))
	if addr == "" {
		addr = strings.ToLower(strings.TrimSpace(senderKey))
	}
	localPart := strings.TrimPrefix(addr, "name:")
	domain := ""
	if at := strings.LastIndex(addr, "@"); at >= 0 {
		localPart = addr[:at]
		domain = addr[at+1:]
	}

	for _, kw := range hardNoReplySubstrings {
		if strings.Contains(localPart, kw) {
			return "feeds"
		}
	}
	if outboundCount > 0 {
		return "people"
	}
	if otpCount > 0 || verifyCount > 0 {
		return "feeds"
	}
	if isAutomatedLocalPart(localPart) || isAutomatedFeedDomain(domain) {
		return "feeds"
	}
	return "people"
}

// ChatMessageQuery 单个会话/频道内的聊天气泡流分页查询参数
type ChatMessageQuery struct {
	SenderKey string
	AccountID int64
	Filter    string // all | unread | otp | starred
	Search    string
	Limit     int
	Offset    int
}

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

// UpdateSenderPrefsBatch 批量更新联系人的置顶、静音、归档或手动分类覆盖状态
func (s *Store) UpdateSenderPrefsBatch(senderKeys []string, action string) (int, error) {
	seen := make(map[string]struct{}, len(senderKeys))
	keys := make([]string, 0, len(senderKeys))
	for _, raw := range senderKeys {
		k := strings.ToLower(strings.TrimSpace(raw))
		if k == "" {
			continue
		}
		if _, exists := seen[k]; exists {
			continue
		}
		seen[k] = struct{}{}
		keys = append(keys, k)
	}
	if len(keys) == 0 {
		return 0, errors.New("缺少有效的会话标识")
	}

	act := strings.ToLower(strings.TrimSpace(action))
	var sceneTarget string
	if strings.HasPrefix(act, "set_scene:") {
		sceneTarget = strings.TrimPrefix(act, "set_scene:")
		if !IsValidScene(sceneTarget) {
			return 0, errors.New("不支持的场景分类标识")
		}
	} else {
		switch act {
		case "pin", "unpin", "mute", "unmute", "archive", "unarchive", "set_people", "set_feeds", "clear_category", "clear_scene":
		default:
			return 0, errors.New("不支持的会话偏好操作")
		}
	}

	now := time.Now().UTC()

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return 0, err
	}

	for _, key := range keys {
		var execErr error
		switch act {
		case "pin":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, is_pinned, pinned_at, is_archived, updated_at)
				VALUES(?, 1, ?, 0, ?)
				ON CONFLICT(sender_key) DO UPDATE SET is_pinned = 1, pinned_at = excluded.pinned_at, is_archived = 0, updated_at = excluded.updated_at
			`, key, now, now)
		case "unpin":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, is_pinned, updated_at)
				VALUES(?, 0, ?)
				ON CONFLICT(sender_key) DO UPDATE SET is_pinned = 0, pinned_at = NULL, updated_at = excluded.updated_at
			`, key, now)
		case "mute":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, is_muted, updated_at)
				VALUES(?, 1, ?)
				ON CONFLICT(sender_key) DO UPDATE SET is_muted = 1, updated_at = excluded.updated_at
			`, key, now)
		case "unmute":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, is_muted, updated_at)
				VALUES(?, 0, ?)
				ON CONFLICT(sender_key) DO UPDATE SET is_muted = 0, updated_at = excluded.updated_at
			`, key, now)
		case "archive":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, is_archived, is_pinned, updated_at)
				VALUES(?, 1, 0, ?)
				ON CONFLICT(sender_key) DO UPDATE SET is_archived = 1, is_pinned = 0, pinned_at = NULL, updated_at = excluded.updated_at
			`, key, now)
		case "unarchive":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, is_archived, updated_at)
				VALUES(?, 0, ?)
				ON CONFLICT(sender_key) DO UPDATE SET is_archived = 0, updated_at = excluded.updated_at
			`, key, now)
		case "set_people":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, category_override, scene_override, updated_at)
				VALUES(?, 'people', 'people', ?)
				ON CONFLICT(sender_key) DO UPDATE SET category_override = 'people', scene_override = 'people', updated_at = excluded.updated_at
			`, key, now)
		case "set_feeds":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, category_override, scene_override, updated_at)
				VALUES(?, 'feeds', '', ?)
				ON CONFLICT(sender_key) DO UPDATE SET
					category_override = 'feeds',
					scene_override = CASE WHEN sender_prefs.scene_override = 'people' THEN '' ELSE sender_prefs.scene_override END,
					updated_at = excluded.updated_at
			`, key, now)
		case "clear_category":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, category_override, scene_override, updated_at)
				VALUES(?, '', '', ?)
				ON CONFLICT(sender_key) DO UPDATE SET category_override = '', scene_override = '', updated_at = excluded.updated_at
			`, key, now)
		case "clear_scene":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, scene_override, updated_at)
				VALUES(?, '', ?)
				ON CONFLICT(sender_key) DO UPDATE SET scene_override = '', updated_at = excluded.updated_at
			`, key, now)
		default:
			if sceneTarget != "" {
				catSync := "feeds"
				if sceneTarget == "people" {
					catSync = "people"
				}
				_, execErr = tx.Exec(`
					INSERT INTO sender_prefs(sender_key, category_override, scene_override, updated_at)
					VALUES(?, ?, ?, ?)
					ON CONFLICT(sender_key) DO UPDATE SET category_override = excluded.category_override, scene_override = excluded.scene_override, updated_at = excluded.updated_at
				`, key, catSync, sceneTarget, now)
			}
		}
		if execErr != nil {
			_ = tx.Rollback()
			return 0, execErr
		}
	}

	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(keys), nil
}

// UpdateSenderPref 更新单个联系人的置顶（pin/unpin）、静音（mute/unmute）、归档（archive/unarchive）或分类覆盖状态
func (s *Store) UpdateSenderPref(senderKey, action string) error {
	_, err := s.UpdateSenderPrefsBatch([]string{senderKey}, action)
	return err
}

// IsSenderMuted 判断指定发件人是否已被用户设为静音免打扰
func (s *Store) IsSenderMuted(senderKey string) bool {
	key := strings.ToLower(strings.TrimSpace(senderKey))
	if key == "" {
		return false
	}
	var muted int
	err := s.readDB.QueryRow(`SELECT is_muted FROM sender_prefs WHERE sender_key = ?`, key).Scan(&muted)
	return err == nil && muted != 0
}

// GetArchivedSummary 统计当前归档夹内的会话总数与未读邮件数
func (s *Store) GetArchivedSummary(accountID int64) (ArchivedSummary, error) {
	var out ArchivedSummary
	accCond := ""
	var args []any
	if accountID > 0 {
		accCond = " AND m.account_id = ?"
		args = append(args, accountID)
	}
	sqlStr := fmt.Sprintf(`
		WITH base AS (
			SELECT
				%s AS sender_key,
				m.is_read
			FROM messages m
			WHERE m.is_deleted = 0%s
		),
		agg AS (
			SELECT
				b.sender_key,
				COALESCE(SUM(CASE WHEN b.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count
			FROM base b
			JOIN sender_prefs sp ON sp.sender_key = b.sender_key AND sp.is_archived = 1
			GROUP BY b.sender_key
		)
		SELECT COUNT(*), COALESCE(SUM(unread_count), 0) FROM agg
	`, SenderKeyExpr, accCond)
	err := s.readDB.QueryRow(sqlStr, args...).Scan(&out.ThreadCount, &out.UnreadCount)
	return out, err
}

// GetOTPBotSummary 返回置顶「验证码速递 Bot」的实时统计与最新验证码摘要
func (s *Store) GetOTPBotSummary(accountID int64) (OTPBotSummary, error) {
	var out OTPBotSummary
	var accFilter string
	var args []any
	if accountID > 0 {
		accFilter = " AND m.account_id = ?"
		args = append(args, accountID)
	}

	err := s.readDB.QueryRow(fmt.Sprintf(`
		SELECT
			COUNT(*),
			COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0)
		FROM messages m
		WHERE m.is_deleted = 0 AND m.otp_code != ''%s
	`, accFilter), args...).Scan(&out.TotalCount, &out.UnreadCount)
	if err != nil || out.TotalCount == 0 {
		return out, err
	}

	var recvAt time.Time
	var fromName, fromAddr string
	err = s.readDB.QueryRow(fmt.Sprintf(`
		SELECT
			m.id, m.from_name, m.from_address, a.email, m.subject, m.otp_code, m.verify_url, m.received_at
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.is_deleted = 0 AND m.otp_code != ''%s
		ORDER BY m.received_at DESC, m.id DESC
		LIMIT 1
	`, accFilter), args...).Scan(
		&out.LastMessageID, &fromName, &fromAddr, &out.LastAccount, &out.LastSubject, &out.LastOTPCode, &out.LastVerifyURL, &recvAt,
	)
	if err == nil {
		out.LastSenderName = strings.TrimSpace(fromName)
		if out.LastSenderName == "" {
			out.LastSenderName = strings.TrimSpace(fromAddr)
		}
		out.LastReceivedAt = &recvAt
	}
	return out, nil
}

// ListSenderThreads 按联系人聚合并支持置顶优先、静音标识与归档夹过滤
func (s *Store) ListSenderThreads(q ThreadQuery) ([]SenderThread, int, error) {
	threads, total, _, err := s.ListSenderThreadsWithCounts(q)
	return threads, total, err
}

// ListSenderThreadsWithCounts 按联系人聚合会话，同时返回不受 Category 过滤影响的跨分类准确计数
func (s *Store) ListSenderThreadsWithCounts(q ThreadQuery) ([]SenderThread, int, CategoryCounts, error) {
	if q.Limit <= 0 || q.Limit > 300 {
		q.Limit = 150
	}
	if q.Offset < 0 {
		q.Offset = 0
	}

	where := []string{"m.is_deleted = 0"}
	var args []any
	if q.AccountID > 0 {
		where = append(where, "m.account_id = ?")
		args = append(args, q.AccountID)
	}
	appendSearchCondition(&where, &args, q.Search)
	whereSQL := strings.Join(where, " AND ")

	var filterConds []string
	switch q.Filter {
	case "unread":
		filterConds = append(filterConds, "agg.unread_count > 0")
	case "otp":
		filterConds = append(filterConds, "agg.otp_count > 0")
	case "starred":
		filterConds = append(filterConds, "agg.starred_count > 0")
	}

	// 无搜索词时严格区分主列表（未归档）与归档夹；有搜索词时允许全局搜出归档联系人
	if strings.TrimSpace(q.Search) == "" {
		if q.Archived {
			filterConds = append(filterConds, "COALESCE(sp.is_archived, 0) = 1")
		} else {
			filterConds = append(filterConds, "COALESCE(sp.is_archived, 0) = 0")
		}
	}

	filterSQL := ""
	if len(filterConds) > 0 {
		filterSQL = " AND " + strings.Join(filterConds, " AND ")
	}

	folderSnaps, folderExists, fErr := s.loadOrderedFolderRuleSnapshots()
	if fErr != nil && q.FolderID > 0 {
		return nil, 0, CategoryCounts{}, fErr
	}
	if q.FolderID > 0 && !folderExists[q.FolderID] {
		return []SenderThread{}, 0, CategoryCounts{}, nil
	}

	listSQL := fmt.Sprintf(`
		WITH base AS (
			SELECT
				m.id,
				m.account_id,
				a.email AS account_email,
				a.display_name AS account_name,
				a.provider AS account_provider,
				%s AS sender_key,
				m.direction,
				m.from_name,
				m.from_address,
				m.to_address,
				m.subject,
				m.snippet,
				m.otp_code,
				m.verify_url,
				m.received_at,
				m.is_read,
				m.is_starred,
				m.has_attachments
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s
		),
		agg AS (
			SELECT
				sender_key,
				COUNT(*) AS total_count,
				COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
				COALESCE(SUM(CASE WHEN otp_code != '' THEN 1 ELSE 0 END), 0) AS otp_count,
				COALESCE(SUM(CASE WHEN verify_url != '' THEN 1 ELSE 0 END), 0) AS verify_count,
				COALESCE(SUM(CASE WHEN direction = 'outbound' THEN 1 ELSE 0 END), 0) AS outbound_count,
				COALESCE(SUM(CASE WHEN is_starred = 1 THEN 1 ELSE 0 END), 0) AS starred_count,
				COUNT(DISTINCT account_id) AS account_count,
				GROUP_CONCAT(DISTINCT account_id) AS account_ids_csv,
				MAX(CASE WHEN direction != 'outbound' AND TRIM(from_name) != '' THEN from_name ELSE '' END) AS peer_name,
				MAX(CASE WHEN direction != 'outbound' AND TRIM(from_address) != '' THEN from_address ELSE '' END) AS peer_addr
			FROM base
			GROUP BY sender_key
		),
		latest AS (
			SELECT
				base.*,
				ROW_NUMBER() OVER (PARTITION BY sender_key ORDER BY received_at DESC, id DESC) AS rn
			FROM base
		)
		SELECT
			agg.sender_key,
			agg.peer_name,
			agg.peer_addr,
			COALESCE(sp.is_pinned, 0),
			COALESCE(sp.is_muted, 0),
			COALESCE(sp.is_archived, 0),
			COALESCE(sp.category_override, ''),
			COALESCE(sp.scene_override, ''),
			agg.total_count,
			agg.unread_count,
			agg.otp_count,
			agg.verify_count,
			agg.outbound_count,
			agg.starred_count,
			agg.account_count,
			COALESCE(agg.account_ids_csv, ''),
			latest.id,
			latest.account_id,
			latest.account_email,
			latest.account_name,
			latest.account_provider,
			latest.direction,
			latest.from_name,
			latest.from_address,
			latest.to_address,
			latest.subject,
			latest.snippet,
			latest.otp_code,
			latest.verify_url,
			latest.received_at,
			latest.is_read,
			latest.is_starred,
			latest.has_attachments
		FROM agg
		JOIN latest ON latest.sender_key = agg.sender_key AND latest.rn = 1
		LEFT JOIN sender_prefs sp ON sp.sender_key = agg.sender_key
		WHERE 1=1%s
		ORDER BY COALESCE(sp.is_pinned, 0) DESC, sp.pinned_at DESC, latest.received_at DESC, latest.id DESC
	`, SenderKeyExpr, whereSQL, filterSQL)

	rows, err := s.readDB.Query(listSQL, args...)
	if err != nil {
		return nil, 0, CategoryCounts{}, err
	}
	defer rows.Close()

	var counts CategoryCounts
	catFilter := strings.ToLower(strings.TrimSpace(q.Category))
	filtered := make([]SenderThread, 0)

	for rows.Next() {
		var t SenderThread
		var peerName, peerAddr, rawOverride, rawSceneOverride, accCSV, latestFromName, latestFromAddr, latestToAddr string
		var pinned, muted, archived, verifyCount, isRead, isStarred, hasAtt int
		if err := rows.Scan(
			&t.SenderKey,
			&peerName,
			&peerAddr,
			&pinned,
			&muted,
			&archived,
			&rawOverride,
			&rawSceneOverride,
			&t.TotalCount,
			&t.UnreadCount,
			&t.OTPCount,
			&verifyCount,
			&t.OutboundCount,
			&t.StarredCount,
			&t.AccountCount,
			&accCSV,
			&t.LastMessageID,
			&t.LastAccountID,
			&t.LastAccountEmail,
			&t.LastAccountName,
			&t.LastAccountProvider,
			&t.LastDirection,
			&latestFromName,
			&latestFromAddr,
			&latestToAddr,
			&t.LastSubject,
			&t.LastSnippet,
			&t.LastOTPCode,
			&t.LastVerifyURL,
			&t.LastReceivedAt,
			&isRead,
			&isStarred,
			&hasAtt,
		); err != nil {
			return nil, 0, CategoryCounts{}, err
		}

		skNorm := strings.ToLower(strings.TrimSpace(t.SenderKey))
		accIDs := parseAccountIDsCSV(accCSV)

		if t.LastDirection == "" {
			t.LastDirection = "inbound"
		}
		if t.LastDirection == "outbound" {
			t.SenderAddress = strings.TrimSpace(peerAddr)
			if t.SenderAddress == "" {
				t.SenderAddress = strings.TrimSpace(latestToAddr)
			}
			t.SenderName = strings.TrimSpace(peerName)
			if t.SenderName == "" {
				t.SenderName = t.SenderAddress
			}
		} else {
			t.SenderName = strings.TrimSpace(latestFromName)
			t.SenderAddress = strings.TrimSpace(latestFromAddr)
			if t.SenderName == "" {
				t.SenderName = strings.TrimSpace(peerName)
			}
			if t.SenderName == "" {
				t.SenderName = t.SenderAddress
			}
		}
		if t.SenderName == "" {
			t.SenderName = "未知联系人"
		}

		addrForInfer := t.SenderAddress
		if addrForInfer == "" {
			addrForInfer = peerAddr
		}

		folderIDs := make([]int64, 0)
		inTargetFolder := q.FolderID <= 0
		for i := range folderSnaps {
			if folderSnaps[i].matches(skNorm, addrForInfer, accIDs) {
				fid := folderSnaps[i].id
				folderIDs = append(folderIDs, fid)
				if fid == q.FolderID {
					inTargetFolder = true
				}
			}
		}
		if !inTargetFolder {
			continue
		}
		t.FolderIDs = folderIDs

		normOverride := strings.ToLower(strings.TrimSpace(rawOverride))
		if normOverride == "people" || normOverride == "feeds" {
			t.CategoryOverride = normOverride
		}
		normSceneOv := strings.ToLower(strings.TrimSpace(rawSceneOverride))
		if IsValidScene(normSceneOv) {
			t.SceneOverride = normSceneOv
		}

		t.Category = InferSenderCategory(t.SenderKey, addrForInfer, t.CategoryOverride, t.OTPCount, verifyCount, t.OutboundCount)
		t.Scene = InferSenderScene(t.SenderKey, t.SenderName, addrForInfer, t.LastSubject, t.Category, t.SceneOverride, t.OTPCount, verifyCount)

		t.IsPinned = pinned != 0
		t.IsMuted = muted != 0
		t.IsArchived = archived != 0
		t.LastIsRead = isRead != 0
		t.LastIsStarred = isStarred != 0
		t.LastHasAttachments = hasAtt != 0

		counts.All++
		if t.Category == "feeds" {
			counts.Feeds++
		} else {
			counts.People++
		}

		if catFilter == "people" || catFilter == "feeds" {
			if t.Category != catFilter {
				continue
			}
		}
		filtered = append(filtered, t)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, CategoryCounts{}, err
	}

	sortSenderThreads(filtered, nil, q.SortBy)

	total := len(filtered)
	if total == 0 || q.Offset >= total {
		return []SenderThread{}, total, counts, nil
	}
	end := q.Offset + q.Limit
	if end > total {
		end = total
	}
	return filtered[q.Offset:end], total, counts, nil
}

// GetTGTriagePlan 生成 TeleMail 一分钟快速分拣计划（未读验证码 + 未置顶未星标未归档通知订阅源）
func (s *Store) GetTGTriagePlan(accountID int64) (TGTriagePlan, error) {
	plan := TGTriagePlan{
		UnreadOTPIDs: []int64{},
		FeedSenders:  []TriageSenderCandidate{},
	}

	otpSQL := `
		SELECT m.id, m.received_at
		FROM messages m
		WHERE m.is_deleted = 0 AND m.is_read = 0 AND m.otp_code != ''
	`
	var args []any
	if accountID > 0 {
		otpSQL += " AND m.account_id = ?"
		args = append(args, accountID)
	}
	otpSQL += " ORDER BY m.received_at DESC, m.id DESC"

	rows, err := s.readDB.Query(otpSQL, args...)
	if err != nil {
		return plan, err
	}
	staleCutoff := time.Now().Add(-24 * time.Hour)
	for rows.Next() {
		var id int64
		var recvAt time.Time
		if scanErr := rows.Scan(&id, &recvAt); scanErr != nil {
			_ = rows.Close()
			return plan, scanErr
		}
		plan.UnreadOTPIDs = append(plan.UnreadOTPIDs, id)
		if recvAt.Before(staleCutoff) {
			plan.StaleUnreadOTPCount++
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return plan, err
	}
	_ = rows.Close()
	plan.UnreadOTPCount = len(plan.UnreadOTPIDs)

	feedThreads, _, _, err := s.ListSenderThreadsWithCounts(ThreadQuery{
		AccountID: accountID,
		Category:  "feeds",
		Archived:  false,
		Limit:     300,
	})
	if err != nil {
		return plan, err
	}
	for _, t := range feedThreads {
		if t.IsPinned || t.IsArchived || t.StarredCount > 0 {
			continue
		}
		plan.FeedSenders = append(plan.FeedSenders, TriageSenderCandidate{
			SenderKey:      t.SenderKey,
			SenderName:     t.SenderName,
			SenderAddress:  t.SenderAddress,
			TotalCount:     t.TotalCount,
			UnreadCount:    t.UnreadCount,
			OTPCount:       t.OTPCount,
			LastSubject:    t.LastSubject,
			LastReceivedAt: t.LastReceivedAt,
		})
		if len(plan.FeedSenders) >= 50 {
			break
		}
	}
	plan.TotalCleanable = plan.UnreadOTPCount + len(plan.FeedSenders)
	return plan, nil
}

// ListChannelThreads 按收件邮箱账号聚合频道列表
func (s *Store) ListChannelThreads(filter, search string) ([]ChannelThread, error) {
	accounts, err := s.ListAccounts()
	if err != nil {
		return nil, err
	}
	if len(accounts) == 0 {
		return []ChannelThread{}, nil
	}

	where := []string{"m.is_deleted = 0"}
	var args []any
	appendSearchCondition(&where, &args, search)
	whereSQL := strings.Join(where, " AND ")

	msgQuery := fmt.Sprintf(`
		WITH base AS (
			SELECT
				m.id,
				m.account_id,
				m.direction,
				m.from_name,
				m.from_address,
				m.subject,
				m.snippet,
				m.otp_code,
				m.verify_url,
				m.received_at,
				m.is_read,
				m.is_starred,
				m.has_attachments
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s
		),
		agg AS (
			SELECT
				account_id,
				COUNT(*) AS total_count,
				COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
				COALESCE(SUM(CASE WHEN otp_code != '' THEN 1 ELSE 0 END), 0) AS otp_count,
				COALESCE(SUM(CASE WHEN is_starred = 1 THEN 1 ELSE 0 END), 0) AS starred_count
			FROM base
			GROUP BY account_id
		),
		latest AS (
			SELECT
				base.*,
				ROW_NUMBER() OVER (PARTITION BY account_id ORDER BY received_at DESC, id DESC) AS rn
			FROM base
		)
		SELECT
			agg.account_id,
			agg.total_count,
			agg.unread_count,
			agg.otp_count,
			agg.starred_count,
			latest.id,
			latest.direction,
			latest.from_name,
			latest.from_address,
			latest.subject,
			latest.snippet,
			latest.otp_code,
			latest.verify_url,
			latest.received_at,
			latest.is_read,
			latest.is_starred,
			latest.has_attachments
		FROM agg
		JOIN latest ON latest.account_id = agg.account_id AND latest.rn = 1
	`, whereSQL)

	rows, err := s.readDB.Query(msgQuery, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type accStats struct {
		total, unread, otp, starred      int
		lastID                           int64
		direction, fromName, fromAddr    string
		subject, snippet, otpCode, vLink string
		receivedAt                       time.Time
		isRead, isStarred, hasAtt        bool
	}
	statsByAcc := make(map[int64]accStats)
	for rows.Next() {
		var accID int64
		var st accStats
		var isRead, isStarred, hasAtt int
		if scanErr := rows.Scan(
			&accID, &st.total, &st.unread, &st.otp, &st.starred,
			&st.lastID, &st.direction, &st.fromName, &st.fromAddr, &st.subject, &st.snippet, &st.otpCode, &st.vLink,
			&st.receivedAt, &isRead, &isStarred, &hasAtt,
		); scanErr != nil {
			return nil, scanErr
		}
		st.isRead = isRead != 0
		st.isStarred = isStarred != 0
		st.hasAtt = hasAtt != 0
		statsByAcc[accID] = st
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	kwLower := strings.ToLower(strings.TrimSpace(search))
	out := make([]ChannelThread, 0, len(accounts))
	for _, acc := range accounts {
		st, hasMatchedMsgs := statsByAcc[acc.ID]
		if kwLower != "" && !hasMatchedMsgs {
			if !strings.Contains(strings.ToLower(acc.Email), kwLower) &&
				!strings.Contains(strings.ToLower(acc.DisplayName), kwLower) {
				continue
			}
		}

		ch := ChannelThread{
			AccountID:   acc.ID,
			Email:       acc.Email,
			DisplayName: acc.DisplayName,
			Provider:    acc.Provider,
			Status:      acc.Status,
			LastError:   acc.LastError,
			Enabled:     acc.Enabled,
		}
		if hasMatchedMsgs {
			ch.TotalCount = st.total
			ch.UnreadCount = st.unread
			ch.OTPCount = st.otp
			ch.StarredCount = st.starred
			ch.LastMessageID = st.lastID
			ch.LastDirection = st.direction
			ch.LastFromName = strings.TrimSpace(st.fromName)
			ch.LastFromAddress = strings.TrimSpace(st.fromAddr)
			ch.LastSubject = st.subject
			ch.LastSnippet = st.snippet
			ch.LastOTPCode = st.otpCode
			ch.LastVerifyURL = st.vLink
			t := st.receivedAt
			ch.LastReceivedAt = &t
			ch.LastIsRead = st.isRead
			ch.LastIsStarred = st.isStarred
			ch.LastHasAttachments = st.hasAtt
		}

		switch filter {
		case "unread":
			if ch.UnreadCount == 0 {
				continue
			}
		case "otp":
			if ch.OTPCount == 0 {
				continue
			}
		case "starred":
			if ch.StarredCount == 0 {
				continue
			}
		}
		out = append(out, ch)
	}

	for i := 0; i < len(out); i++ {
		for j := i + 1; j < len(out); j++ {
			ti := out[i].LastReceivedAt
			tj := out[j].LastReceivedAt
			swap := false
			if ti == nil && tj != nil {
				swap = true
			} else if ti != nil && tj != nil && tj.After(*ti) {
				swap = true
			}
			if swap {
				out[i], out[j] = out[j], out[i]
			}
		}
	}
	return out, nil
}

// ListChatMessages 查询单个会话/频道内的聊天气泡消息（含收发双向与非内联附件）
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
			m.id, m.account_id, a.email, a.display_name, a.provider,
			m.mailbox, m.uid, m.remote_uid, m.message_id, m.subject, m.from_name, m.from_address,
			m.to_address, m.received_at, m.snippet, m.otp_code, m.verify_url, m.direction,
			m.is_read, m.is_starred, m.has_attachments, m.raw_size,
			m.text_body, m.html_body,
			m.translated_subject,
			m.translated_body,
			m.translated_html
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

	items := make([]ChatBubbleMessage, 0)
	var msgIDs []any
	var placeholders []string
	idxByID := make(map[int64]int)

	for rows.Next() {
		var item ChatBubbleMessage
		var uid, remoteUID int64
		var rawHTML, rawTransHTML string
		var isRead, isStarred, hasAtt int
		if err := rows.Scan(
			&item.ID, &item.AccountID, &item.AccountEmail, &item.AccountName, &item.AccountProvider,
			&item.Mailbox, &uid, &remoteUID, &item.MessageID, &item.Subject, &item.FromName, &item.FromAddress,
			&item.ToAddress, &item.ReceivedAt, &item.Snippet, &item.OTPCode, &item.VerifyURL, &item.Direction,
			&isRead, &isStarred, &hasAtt, &item.RawSize,
			&item.TextBody, &rawHTML, &item.TranslatedSubject, &item.TranslatedBody, &rawTransHTML,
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
		SELECT
			m.id, m.account_id, a.email, a.display_name, a.provider,
			m.mailbox, m.uid, m.remote_uid, m.message_id, m.subject, m.from_name, m.from_address,
			m.to_address, m.received_at, m.snippet, m.otp_code, m.verify_url, m.direction,
			m.is_read, m.is_starred, m.has_attachments, m.raw_size
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE %s
		ORDER BY m.received_at DESC, m.id DESC
		LIMIT ?
	`, strings.Join(where, " AND "))

	rows, err := s.readDB.Query(sqlStr, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]MessageSummary, 0)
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
		item.IsRead = isRead != 0
		item.IsStarred = isStarred != 0
		item.HasAttachments = hasAtt != 0
		out = append(out, item)
	}
	return out, rows.Err()
}
