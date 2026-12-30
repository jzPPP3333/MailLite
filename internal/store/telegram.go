package store

import (
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	maxBubbleTextRunes = 8000
	maxBubbleHTMLBytes = 512 * 1024
)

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
	CustomName          string    `json:"custom_name,omitempty"`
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
	IsBlocked           bool      `json:"is_blocked,omitempty"`
	TotalCount          int       `json:"total_count"`
	UnreadCount         int       `json:"unread_count"`
	OTPCount            int       `json:"otp_count"`
	StarredCount        int       `json:"starred_count"`
	AccountCount        int       `json:"account_count"`
	AccountIDs          []int64   `json:"account_ids,omitempty"`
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
	SearchSnippet       string    `json:"search_snippet,omitempty"`
	SearchMatches       []string  `json:"search_matches,omitempty"`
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
	TotalCount      int        `json:"total_count"`
	UnreadCount     int        `json:"unread_count"`
	FreshCount      int        `json:"fresh_count,omitempty"`
	VerifyOnlyCount int        `json:"verify_only_count,omitempty"`
	ActiveBotCount  int        `json:"active_bot_count,omitempty"`
	LastMessageID   int64      `json:"last_message_id"`
	LastSenderName  string     `json:"last_sender_name"`
	LastAccount     string     `json:"last_account"`
	LastSubject     string     `json:"last_subject"`
	LastOTPCode     string     `json:"last_otp_code"`
	LastVerifyURL   string     `json:"last_verify_url"`
	LastReceivedAt  *time.Time `json:"last_received_at,omitempty"`
}

// ArchivedSummary 统计归档夹内的会话总数与未读总数
type ArchivedSummary struct {
	ThreadCount int `json:"thread_count"`
	UnreadCount int `json:"unread_count"`
}

// ChatReplyPreview 表示气泡回信所指向的原邮件轻量摘要（支持跨分页直显与点击定位高亮）
type ChatReplyPreview struct {
	ID           int64        `json:"id"`
	Direction    string       `json:"direction"`
	FromName     string       `json:"from_name"`
	FromAddress  string       `json:"from_address"`
	AccountName  string       `json:"account_name"`
	AccountEmail string       `json:"account_email"`
	Subject      string       `json:"subject"`
	Snippet      string       `json:"snippet"`
	ReceivedAt   time.Time    `json:"received_at"`
	Attachments  []Attachment `json:"attachments,omitempty"`
}

// ChatBubbleMessage 用于 Telegram 右侧气泡流一次渲染正文、原生富文本、译文、验证链接、回复引用与附件的富摘要对象
type ChatBubbleMessage struct {
	MessageSummary
	InReplyTo         string            `json:"in_reply_to,omitempty"`
	References        string            `json:"references,omitempty"`
	ReplyToPreview    *ChatReplyPreview `json:"reply_to_preview,omitempty"`
	TextBody          string            `json:"text_body"`
	TextTruncated     bool              `json:"text_truncated"`
	HTMLBody          string            `json:"html_body,omitempty"`
	HTMLTruncated     bool              `json:"html_truncated,omitempty"`
	HasHTML           bool              `json:"has_html"`
	HasRemoteImages   bool              `json:"has_remote_images"`
	TranslatedSubject string            `json:"translated_subject"`
	TranslatedBody    string            `json:"translated_body"`
	TranslatedHTML      string            `json:"translated_html,omitempty"`
	HasTranslatedHTML   bool              `json:"has_translated_html"`
	ListUnsubscribe     string            `json:"list_unsubscribe,omitempty"`
	ListUnsubscribePost string            `json:"list_unsubscribe_post,omitempty"`
	DKIMStatus          string            `json:"dkim_status,omitempty"`
	Attachments         []Attachment      `json:"attachments"`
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

// ChatMessageQuery 单个会话/频道内的聊天气泡流分页查询参数
type ChatMessageQuery struct {
	SenderKey string
	AccountID int64
	Filter    string // all | unread | otp | starred
	Search    string
	Limit     int
	Offset    int
}

// TGThreadsBundle 封装 GET /api/tg/threads 所需的完整聚合视图结果
type TGThreadsBundle struct {
	Mode            string           `json:"mode"`
	Senders         []SenderThread   `json:"senders,omitempty"`
	Channels        []ChannelThread  `json:"channels,omitempty"`
	Total           int              `json:"total"`
	OTPBot          OTPBotSummary    `json:"otp_bot"`
	Archived        ArchivedSummary  `json:"archived"`
	CategoryCounts  CategoryCounts   `json:"category_counts"`
	CustomFolders   []TGCustomFolder `json:"custom_folders"`
	TriageCleanable *int             `json:"triage_cleanable,omitempty"`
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
		case "pin", "unpin", "mute", "unmute", "archive", "unarchive", "block", "unblock", "set_people", "set_feeds", "clear_category", "clear_scene":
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
		case "block":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, is_blocked, is_pinned, updated_at)
				VALUES(?, 1, 0, ?)
				ON CONFLICT(sender_key) DO UPDATE SET is_blocked = 1, is_pinned = 0, pinned_at = NULL, updated_at = excluded.updated_at
			`, key, now)
		case "unblock":
			_, execErr = tx.Exec(`
				INSERT INTO sender_prefs(sender_key, is_blocked, updated_at)
				VALUES(?, 0, ?)
				ON CONFLICT(sender_key) DO UPDATE SET is_blocked = 0, updated_at = excluded.updated_at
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

func isBidiControlRune(r rune) bool {
	return (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069)
}

// NormalizeSenderAlias 规范化联系人自定义备注名（将换行/制表符转为空格、过滤控制字符与 Bidi 双向控制符并限制最大长度）
func NormalizeSenderAlias(raw string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r == '\r' || r == '\n' || r == '\t' {
			return ' '
		}
		if unicode.IsControl(r) || isBidiControlRune(r) {
			return -1
		}
		return r
	}, raw)
	cleaned = strings.TrimSpace(cleaned)
	if utf8.RuneCountInString(cleaned) > 80 {
		runes := []rune(cleaned)
		cleaned = strings.TrimSpace(string(runes[:80]))
	}
	return cleaned
}

// ResolveSenderOriginalName 查询指定联系人最新有效入站邮件的非空发件人姓名，找不到时返回空串
func (s *Store) ResolveSenderOriginalName(senderKey string) string {
	key := strings.ToLower(strings.TrimSpace(senderKey))
	if key == "" {
		return ""
	}
	var fromName string
	err := s.readDB.QueryRow(`
		SELECT m.from_name
		FROM messages m
		WHERE m.is_deleted = 0
		  AND m.direction != 'outbound'
		  AND `+SenderKeyExpr+` = ?
		  AND TRIM(m.from_name) != ''
		ORDER BY m.received_at DESC, m.id DESC
		LIMIT 1
	`, key).Scan(&fromName)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(fromName)
}

// UpdateSenderAlias 更新或清空单个联系人的本地自定义备注名（空字符串表示清除备注恢复默认发件人名）
func (s *Store) UpdateSenderAlias(senderKey, customName string) (string, error) {
	key := strings.ToLower(strings.TrimSpace(senderKey))
	if key == "" {
		return "", errors.New("缺少有效的会话标识")
	}
	if IsOfficialFeedbackAddress(key) {
		return "", errors.New("官方反馈 Bot 不支持修改备注名")
	}
	cleanName := NormalizeSenderAlias(customName)
	now := time.Now().UTC()

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err := s.writeDB.Exec(`
		INSERT INTO sender_prefs(sender_key, custom_name, updated_at)
		VALUES(?, ?, ?)
		ON CONFLICT(sender_key) DO UPDATE SET custom_name = excluded.custom_name, updated_at = excluded.updated_at
	`, key, cleanName, now)
	if err != nil {
		return "", err
	}
	return cleanName, nil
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

// IsSenderBlocked 判断指定发件人是否已被用户屏蔽拉黑
func (s *Store) IsSenderBlocked(senderKey string) bool {
	key := strings.ToLower(strings.TrimSpace(senderKey))
	if key == "" {
		return false
	}
	var blocked int
	err := s.readDB.QueryRow(`SELECT is_blocked FROM sender_prefs WHERE sender_key = ?`, key).Scan(&blocked)
	return err == nil && blocked != 0
}
