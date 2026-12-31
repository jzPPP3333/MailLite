package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/otp"
)

// CustomUpdateSource 表示用户自定义的软件更新镜像源
type CustomUpdateSource struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	BaseURL string `json:"base_url"`
}

// SystemSettings 保存全局网络代理、隐私保护与系统通知偏好
type SystemSettings struct {
	GlobalProxy            string               `json:"global_proxy"`
	DesktopNotify          bool                 `json:"desktop_notify"`
	NotifySound            bool                 `json:"notify_sound"`
	AutoCopyOTP            bool                 `json:"auto_copy_otp"`
	IdleKeepaliveSec       int                  `json:"idle_keepalive_sec"`
	AllowLAN               bool                 `json:"allow_lan"`
	AccessPIN              string               `json:"access_pin"`
	BarkEnabled            bool                 `json:"bark_enabled"`
	BarkURL                string               `json:"bark_url"`
	BarkOnlyOTP            bool                 `json:"bark_only_otp"`
	BarkAutoCopy           bool                 `json:"bark_auto_copy"`
	PublicURL              string               `json:"public_url"`
	AutoPretranslate       bool                 `json:"auto_pretranslate"`
	DisableOnlineTranslate bool                 `json:"disable_online_translate"`
	TGBotEnabled           bool                 `json:"tg_bot_enabled"`
	TGBotToken             string               `json:"tg_bot_token"`
	TGChatID               string               `json:"tg_chat_id"`
	TGOnlyOTP              bool                 `json:"tg_only_otp"`
	APIToken               string               `json:"api_token"`
	TOTPEnabled            bool                 `json:"totp_enabled"`
	TOTPSecret             string               `json:"totp_secret,omitempty"`
	SessionEpoch           int                  `json:"session_epoch"`
	OutlookClientID        string               `json:"outlook_client_id"`
	OutlookTenant          string               `json:"outlook_tenant"`
	GoogleClientID         string               `json:"google_client_id,omitempty"`
	GoogleClientSecret     string               `json:"google_client_secret,omitempty"`
	HasGoogleClientSecret  bool                 `json:"has_google_client_secret,omitempty"`
	UpdateSourceID         string               `json:"update_source_id,omitempty"`
	CustomUpdateSources    []CustomUpdateSource `json:"custom_update_sources,omitempty"`
	AutoUpdate             bool                 `json:"auto_update"`
	NtfyEnabled            bool                 `json:"ntfy_enabled"`
	NtfyURL                string               `json:"ntfy_url,omitempty"`
	NtfyToken              string               `json:"ntfy_token,omitempty"`
	HasNtfyToken           bool                 `json:"has_ntfy_token,omitempty"`
	NtfyOnlyOTP            bool                 `json:"ntfy_only_otp"`
	WebhookEnabled         bool                 `json:"webhook_enabled"`
	WebhookURL             string               `json:"webhook_url,omitempty"`
	WebhookSecret          string               `json:"webhook_secret,omitempty"`
	HasWebhookSecret       bool                 `json:"has_webhook_secret,omitempty"`
	WebhookOnlyOTP         bool                 `json:"webhook_only_otp"`
	DNDEnabled             bool                 `json:"dnd_enabled"`
	DNDStart               string               `json:"dnd_start,omitempty"`
	DNDEnd                 string               `json:"dnd_end,omitempty"`
	CFInboundEnabled       bool                 `json:"cf_inbound_enabled"`
	CFInboundSecret        string               `json:"cf_inbound_secret,omitempty"`
	HasCFInboundSecret     bool                 `json:"has_cf_inbound_secret,omitempty"`
	CFInboundAccountID     int64                `json:"cf_inbound_account_id,omitempty"`
	CalendarFeedToken      string               `json:"calendar_feed_token,omitempty"`
	HasCalendarFeedToken   bool                 `json:"has_calendar_feed_token,omitempty"`
	AccountGroups          map[string]string    `json:"account_groups,omitempty"`
	ClipboardClearSec      int                  `json:"clipboard_clear_sec"`
}

// DefaultSettings 返回开箱即用的默认系统配置（默认零正文外传：关闭后台静默预翻译与自动更新）
func DefaultSettings() SystemSettings {
	return SystemSettings{
		GlobalProxy:            "",
		DesktopNotify:          true,
		NotifySound:            true,
		AutoCopyOTP:            false,
		IdleKeepaliveSec:       55,
		AllowLAN:               false,
		AccessPIN:              strings.TrimSpace(os.Getenv("MAILBOX_ACCESS_PIN")),
		BarkEnabled:            false,
		BarkURL:                "",
		BarkOnlyOTP:            false,
		BarkAutoCopy:           true,
		PublicURL:              "",
		AutoPretranslate:       false,
		DisableOnlineTranslate: false,
		TGOnlyOTP:              false,
		SessionEpoch:           1,
		OutlookClientID:        strings.TrimSpace(os.Getenv("MAILBOX_OUTLOOK_CLIENT_ID")),
		OutlookTenant:          "common",
		UpdateSourceID:         "github",
		AutoUpdate:             false,
		DNDStart:               "22:00",
		DNDEnd:                 "08:00",
		ClipboardClearSec:      60,
	}
}

// Store 封装读写分离的 SQLite WAL 连接池与凭证保险箱
type Store struct {
	writeDB *sql.DB
	readDB  *sql.DB
	vault   *crypto.Vault
	writeMu sync.Mutex

	bgCtx     context.Context
	bgCancel  context.CancelFunc
	bgMu      sync.Mutex
	bgClosed  bool
	bgWg      sync.WaitGroup
	bgOnce    sync.Once
	bgPending atomic.Bool
}

// Open 打开或初始化 SQLite 数据库并执行 Schema 迁移
func Open(dbPath string, vault *crypto.Vault) (*Store, error) {
	writeDB, err := openSQLiteDB(dbPath)
	if err != nil {
		return nil, fmt.Errorf("打开写数据库连接失败: %w", err)
	}
	writeDB.SetMaxOpenConns(1)
	writeDB.SetMaxIdleConns(1)
	writeDB.SetConnMaxLifetime(0)

	readDB, err := openReadOnlySQLiteDB(dbPath)
	if err != nil {
		_ = writeDB.Close()
		return nil, fmt.Errorf("打开读数据库连接失败: %w", err)
	}
	readDB.SetMaxOpenConns(8)
	readDB.SetMaxIdleConns(2)
	readDB.SetConnMaxIdleTime(3 * time.Minute)

	bgCtx, bgCancel := context.WithCancel(context.Background())
	s := &Store{
		writeDB:  writeDB,
		readDB:   readDB,
		vault:    vault,
		bgCtx:    bgCtx,
		bgCancel: bgCancel,
	}
	if err := s.migrate(); err != nil {
		_ = s.Close()
		return nil, err
	}
	tgVisiblePred := sqlTGDefaultVisibleCondition("")
	if _, err := s.writeDB.Exec(fmt.Sprintf(`
		CREATE INDEX IF NOT EXISTS idx_messages_unread_otp ON messages(is_deleted, is_read, received_at DESC, id DESC) WHERE is_deleted = 0 AND is_read = 0 AND otp_code != '';
		CREATE INDEX IF NOT EXISTS idx_messages_tg_agg_cover ON messages(
			is_deleted, sender_key, received_at DESC, id DESC,
			account_id, direction, mailbox, is_read, is_starred,
			otp_code, verify_url, from_name, from_address
		) WHERE is_deleted = 0 AND %s;
		CREATE INDEX IF NOT EXISTS idx_messages_ch_agg_cover ON messages(
			is_deleted, account_id, received_at DESC, id DESC,
			direction, mailbox, is_read, is_starred, otp_code, verify_url
		) WHERE is_deleted = 0 AND %s;
	`, tgVisiblePred, tgVisiblePred)); err != nil {
		_ = s.Close()
		return nil, fmt.Errorf("创建会话聚合覆盖索引失败: %w", err)
	}
	var totalMessages int64
	if err := s.readDB.QueryRow(`SELECT COUNT(*) FROM messages`).Scan(&totalMessages); err != nil {
		_ = s.Close()
		return nil, err
	}
	if totalMessages <= otpBackfillBatchSize {
		if err := s.backfillOTPAndVerifyURLsOnce(); err != nil {
			_ = s.Close()
			return nil, err
		}
		if err := s.backfillOTPMetadataOnce(); err != nil {
			_ = s.Close()
			return nil, err
		}
	} else {
		s.bgPending.Store(true)
	}
	return s, nil
}

// StartBackgroundBackfill 幂等启动后台渐进式历史回填协程（每批 100 条 + 批间 30ms 休眠，可被 Close 随时中断）
func (s *Store) StartBackgroundBackfill() {
	if s == nil {
		return
	}
	s.bgOnce.Do(func() {
		if !s.bgPending.Load() {
			return
		}
		s.bgMu.Lock()
		if s.bgClosed || s.bgCtx == nil {
			s.bgMu.Unlock()
			return
		}
		s.bgWg.Add(1)
		s.bgMu.Unlock()
		obs.GoCritical(nil, "store_background_backfill", func() {
			defer s.bgWg.Done()
			ctx := s.bgCtx
			_ = s.backfillOTPAndVerifyURLs(ctx, backgroundBackfillBatchSize, backgroundBackfillPause)
			if ctx.Err() != nil {
				return
			}
			_ = s.backfillOTPMetadata(ctx, backgroundBackfillBatchSize, backgroundBackfillPause)
		})
	})
}

// Close 安全关闭读写数据库连接池
func (s *Store) Close() error {
	s.bgMu.Lock()
	s.bgClosed = true
	s.bgMu.Unlock()
	if s.bgCancel != nil {
		s.bgCancel()
	}
	s.bgWg.Wait()
	var firstErr error
	if s.readDB != nil {
		if err := s.readDB.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if s.writeDB != nil {
		if err := s.writeDB.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

const currentSchemaVersion = 10

type schemaMigration struct {
	version int
	name    string
	up      func(*Store) error
}

// schemaMigrations 定义按 PRAGMA user_version 严格有序执行的单向版本迁移序列
var schemaMigrations = []schemaMigration{
	{version: 1, name: "v1 baseline schema and legacy compatibility", up: (*Store).migrateV1},
	{version: 2, name: "v1.4.0-M1 dual-track remote id and account settings", up: (*Store).migrateV2},
	{version: 3, name: "v1.4.0-M3 account identities and smtp_username", up: (*Store).migrateV3},
	{version: 4, name: "v1.4.0-M3 outbox_queue for undo send and send later", up: (*Store).migrateV4},
	{version: 5, name: "v1.4.0-M6 account_shares for read-only temporary links", up: (*Store).migrateV5},
	{version: 6, name: "v1.4.0-M5-M7 attachments_fts saved_searches and unsubscribe columns", up: (*Store).migrateV6},
	{version: 7, name: "v1.3.19 encrypted_smtp_password for decoupled external SMTP", up: (*Store).migrateV7},
	{version: 8, name: "v1.3.19 account sync_epoch for stale Graph cursor protection", up: (*Store).migrateV8},
	{version: 9, name: "normalized mailbox sender_key direction and covering stats index", up: (*Store).migrateV9},
	{version: 10, name: "v1.4 actions snooze tasks and calendar events", up: (*Store).migrateV10},
}

func (s *Store) migrate() error {
	var userVersion int
	if err := s.writeDB.QueryRow(`PRAGMA user_version`).Scan(&userVersion); err != nil {
		return fmt.Errorf("读取数据库版本号失败: %w", err)
	}
	if userVersion >= currentSchemaVersion {
		return nil
	}
	for _, m := range schemaMigrations {
		if userVersion >= m.version {
			continue
		}
		if err := m.up(s); err != nil {
			return fmt.Errorf("数据库迁移 %s 失败: %w", m.name, err)
		}
		userVersion = m.version
	}
	return nil
}

func ensureColumnTx(tx *sql.Tx, table, col, def string) error {
	rows, err := tx.Query(fmt.Sprintf(`PRAGMA table_info(%s)`, table))
	if err != nil {
		return err
	}
	exists := false
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt any
		var pk int
		if scanErr := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); scanErr == nil && name == col {
			exists = true
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()
	if exists {
		return nil
	}
	_, err = tx.Exec(fmt.Sprintf(`ALTER TABLE %s ADD COLUMN %s %s`, table, col, def))
	return err
}

// migrateV2 在单个事务内幂等补齐 v1.4.0-M1 新增 Schema 并提交 PRAGMA user_version = 2
func (s *Store) migrateV2() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 v2 迁移事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	cols := []struct {
		table string
		col   string
		def   string
	}{
		{"messages", "transport", "TEXT NOT NULL DEFAULT 'imap'"},
		{"messages", "remote_id", "TEXT NOT NULL DEFAULT ''"},
		{"messages", "delivered_to", "TEXT NOT NULL DEFAULT ''"},
		{"account_folder_cursors", "delta_token", "TEXT NOT NULL DEFAULT ''"},
		{"account_folder_cursors", "next_link", "TEXT NOT NULL DEFAULT ''"},
		{"attachments", "remote_att_id", "TEXT NOT NULL DEFAULT ''"},
		{"accounts", "preferred_transport", "TEXT NOT NULL DEFAULT 'auto'"},
		{"accounts", "sync_days_limit", "INTEGER NOT NULL DEFAULT 0"},
		{"accounts", "exclude_from_unified", "INTEGER NOT NULL DEFAULT 0"},
		{"accounts", "pause_background_poll", "INTEGER NOT NULL DEFAULT 0"},
		{"accounts", "group_name", "TEXT NOT NULL DEFAULT ''"},
		{"accounts", "accent_color", "TEXT NOT NULL DEFAULT ''"},
		{"accounts", "catchall_domain", "TEXT NOT NULL DEFAULT ''"},
		{"accounts", "default_signature", "TEXT NOT NULL DEFAULT ''"},
	}
	for _, c := range cols {
		if err := ensureColumnTx(tx, c.table, c.col, c.def); err != nil {
			return fmt.Errorf("补充列 %s.%s 失败: %w", c.table, c.col, err)
		}
	}
	if _, err := tx.Exec(`
		CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_remote_id ON messages(account_id, remote_id) WHERE remote_id != '';
		CREATE INDEX IF NOT EXISTS idx_messages_delivered_to ON messages(delivered_to);
	`); err != nil {
		return fmt.Errorf("创建双轨外部 ID 索引失败: %w", err)
	}
	if _, err := tx.Exec(`PRAGMA user_version = 2`); err != nil {
		return fmt.Errorf("写入 v2 迁移版本号失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 v2 迁移事务失败: %w", err)
	}
	return nil
}

// migrateV3 在单个事务内幂等补齐 v1.4.0-M3 新增 Schema 并提交 PRAGMA user_version = 3
func (s *Store) migrateV3() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 v3 迁移事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := ensureColumnTx(tx, "accounts", "smtp_username", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return fmt.Errorf("补充列 accounts.smtp_username 失败: %w", err)
	}
	if _, err := tx.Exec(`
		CREATE TABLE IF NOT EXISTS account_identities (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			account_id INTEGER NOT NULL,
			email TEXT NOT NULL,
			display_name TEXT NOT NULL DEFAULT '',
			reply_to TEXT NOT NULL DEFAULT '',
			signature TEXT NOT NULL DEFAULT '',
			is_default INTEGER NOT NULL DEFAULT 0,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE,
			UNIQUE(account_id, email)
		);
		CREATE INDEX IF NOT EXISTS idx_identities_account ON account_identities(account_id, sort_order, id);
	`); err != nil {
		return fmt.Errorf("创建 account_identities 表失败: %w", err)
	}
	if _, err := tx.Exec(`PRAGMA user_version = 3`); err != nil {
		return fmt.Errorf("写入 v3 迁移版本号失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 v3 迁移事务失败: %w", err)
	}
	return nil
}

// migrateV4 在单个事务内幂等创建 outbox_queue 与待发索引并提交 PRAGMA user_version = 4
func (s *Store) migrateV4() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 v4 迁移事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`
		CREATE TABLE IF NOT EXISTS outbox_queue (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			account_id INTEGER NOT NULL,
			status TEXT NOT NULL DEFAULT 'pending',
			deliver_at DATETIME NOT NULL,
			encrypted_envelope TEXT NOT NULL,
			attachment_meta TEXT NOT NULL DEFAULT '[]',
			sent_message_id INTEGER NOT NULL DEFAULT 0,
			last_error TEXT NOT NULL DEFAULT '',
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE
		);
		CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_queue(deliver_at, id) WHERE status = 'pending';
	`); err != nil {
		return fmt.Errorf("创建 outbox_queue 表失败: %w", err)
	}
	if _, err := tx.Exec(`PRAGMA user_version = 4`); err != nil {
		return fmt.Errorf("写入 v4 迁移版本号失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 v4 迁移事务失败: %w", err)
	}
	return nil
}

// migrateV5 在单个事务内幂等创建 account_shares 临时只读分享表并提交 PRAGMA user_version = 5
func (s *Store) migrateV5() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 v5 迁移事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := EnsureAccountSharesSchemaTx(tx); err != nil {
		return fmt.Errorf("创建 account_shares 表失败: %w", err)
	}
	if _, err := tx.Exec(`PRAGMA user_version = 5`); err != nil {
		return fmt.Errorf("写入 v5 迁移版本号失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 v5 迁移事务失败: %w", err)
	}
	return nil
}

// migrateV6 在单个事务内幂等补齐 v1.4.0-M5 附件全文索引与已存搜索表，以及 v1.4.0-M7 RFC 8058 退订与 DKIM 校验列
func (s *Store) migrateV6() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 v6 迁移事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for _, c := range []struct {
		col string
		def string
	}{
		{"list_unsubscribe", "TEXT NOT NULL DEFAULT ''"},
		{"list_unsubscribe_post", "TEXT NOT NULL DEFAULT ''"},
		{"dkim_status", "TEXT NOT NULL DEFAULT ''"},
	} {
		if err := ensureColumnTx(tx, "messages", c.col, c.def); err != nil {
			return fmt.Errorf("补充列 messages.%s 失败: %w", c.col, err)
		}
	}

	if _, err := tx.Exec(`
		CREATE VIRTUAL TABLE IF NOT EXISTS attachments_fts USING fts5(
			filename,
			content='attachments',
			content_rowid='id',
			tokenize='trigram'
		);
		CREATE TRIGGER IF NOT EXISTS attachments_ai AFTER INSERT ON attachments BEGIN
			INSERT INTO attachments_fts(rowid, filename) VALUES (new.id, new.filename);
		END;
		CREATE TRIGGER IF NOT EXISTS attachments_ad AFTER DELETE ON attachments BEGIN
			INSERT INTO attachments_fts(attachments_fts, rowid, filename) VALUES ('delete', old.id, old.filename);
		END;
		CREATE TRIGGER IF NOT EXISTS attachments_au AFTER UPDATE OF filename ON attachments BEGIN
			INSERT INTO attachments_fts(attachments_fts, rowid, filename) VALUES ('delete', old.id, old.filename);
			INSERT INTO attachments_fts(rowid, filename) VALUES (new.id, new.filename);
		END;
		INSERT INTO attachments_fts(attachments_fts) VALUES('rebuild');

		CREATE TABLE IF NOT EXISTS saved_searches (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			query TEXT NOT NULL,
			account_id INTEGER NOT NULL DEFAULT 0,
			filter TEXT NOT NULL DEFAULT 'all',
			pinned INTEGER NOT NULL DEFAULT 0,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		CREATE INDEX IF NOT EXISTS idx_saved_searches_order ON saved_searches(pinned DESC, sort_order ASC, id ASC);
	`); err != nil {
		return fmt.Errorf("创建 v6 附件全文索引与 saved_searches 表失败: %w", err)
	}

	if _, err := tx.Exec(`PRAGMA user_version = 6`); err != nil {
		return fmt.Errorf("写入 v6 迁移版本号失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 v6 迁移事务失败: %w", err)
	}
	return nil
}

// migrateV7 在单个事务内幂等补齐 accounts.encrypted_smtp_password，实现外部独立 SMTP 密码与收信凭据/OAuth2 解耦
func (s *Store) migrateV7() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 v7 迁移事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := ensureColumnTx(tx, "accounts", "encrypted_smtp_password", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return fmt.Errorf("补充列 accounts.encrypted_smtp_password 失败: %w", err)
	}
	if _, err := tx.Exec(`PRAGMA user_version = 7`); err != nil {
		return fmt.Errorf("写入 v7 迁移版本号失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 v7 迁移事务失败: %w", err)
	}
	return nil
}

// migrateV8 在单个事务内幂等补齐 accounts.sync_epoch，用于在全量同步重置游标时递增代次，
// 阻止旧同步会话的延迟结果覆盖刚刚清空的 Graph 游标。
func (s *Store) migrateV8() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 v8 迁移事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := ensureColumnTx(tx, "accounts", "sync_epoch", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return fmt.Errorf("补充列 accounts.sync_epoch 失败: %w", err)
	}
	if _, err := tx.Exec(`PRAGMA user_version = 8`); err != nil {
		return fmt.Errorf("写入 v8 迁移版本号失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 v8 迁移事务失败: %w", err)
	}
	return nil
}

// migrateV9 在单个事务内幂等清洗存量 messages 的 mailbox/sender_key/direction 规范化数据，
// 并创建覆盖统计查询的窄索引 idx_messages_stats_cover 后提交 PRAGMA user_version = 9。
func (s *Store) migrateV9() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 v9 迁移事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`
		UPDATE messages
		SET mailbox = 'INBOX'
		WHERE mailbox IS NULL
		   OR (mailbox != 'INBOX' AND (TRIM(mailbox) = '' OR UPPER(TRIM(mailbox)) = 'INBOX'));
		UPDATE messages
		SET mailbox = TRIM(mailbox)
		WHERE mailbox IS NOT NULL
		  AND mailbox != TRIM(mailbox)
		  AND UPPER(TRIM(mailbox)) != 'INBOX';

		UPDATE messages
		SET sender_key = LOWER(TRIM(COALESCE(sender_key, '')))
		WHERE sender_key IS NULL
		   OR sender_key != LOWER(TRIM(COALESCE(sender_key, '')));

		UPDATE messages
		SET direction = 'inbound'
		WHERE direction IS NULL OR TRIM(direction) = '';
		UPDATE messages
		SET direction = LOWER(TRIM(direction))
		WHERE direction IS NOT NULL AND direction != LOWER(TRIM(direction));

		CREATE INDEX IF NOT EXISTS idx_messages_stats_cover
		ON messages(is_deleted, account_id, direction, mailbox, is_read, is_starred, otp_code, verify_url, sender_key);
	`); err != nil {
		return fmt.Errorf("清洗 v9 规范化数据或创建统计覆盖索引失败: %w", err)
	}
	if _, err := tx.Exec(`PRAGMA user_version = 9`); err != nil {
		return fmt.Errorf("写入 v9 迁移版本号失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 v9 迁移事务失败: %w", err)
	}
	return nil
}

// migrateV10 在单个事务内幂等补齐稍后处理列、tasks 表、calendar_events 表，并提交 PRAGMA user_version = 10。
func (s *Store) migrateV10() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 v10 迁移事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for _, c := range []struct {
		col string
		def string
	}{
		{"snoozed_until", "INTEGER NOT NULL DEFAULT 0"},
		{"snooze_note", "TEXT NOT NULL DEFAULT ''"},
		{"snoozed_back_at", "INTEGER NOT NULL DEFAULT 0"},
	} {
		if err := ensureColumnTx(tx, "messages", c.col, c.def); err != nil {
			return fmt.Errorf("补充列 messages.%s 失败: %w", c.col, err)
		}
	}

	if _, err := tx.Exec(`
		CREATE INDEX IF NOT EXISTS idx_messages_snoozed ON messages(is_deleted, snoozed_until) WHERE is_deleted = 0 AND snoozed_until > 0;

		CREATE TABLE IF NOT EXISTS tasks (
			id           INTEGER PRIMARY KEY AUTOINCREMENT,
			message_id   INTEGER DEFAULT NULL REFERENCES messages(id) ON DELETE SET NULL,
			account_id   INTEGER NOT NULL DEFAULT 0,
			sender_key   TEXT    NOT NULL DEFAULT '',
			title        TEXT    NOT NULL,
			notes        TEXT    NOT NULL DEFAULT '',
			priority     INTEGER NOT NULL DEFAULT 1,
			status       TEXT    NOT NULL DEFAULT 'open',
			due_at       INTEGER NOT NULL DEFAULT 0,
			remind_at    INTEGER NOT NULL DEFAULT 0,
			reminded_at  INTEGER NOT NULL DEFAULT 0,
			source       TEXT    NOT NULL DEFAULT 'manual',
			created_at   INTEGER NOT NULL,
			updated_at   INTEGER NOT NULL,
			completed_at INTEGER NOT NULL DEFAULT 0
		);
		CREATE INDEX IF NOT EXISTS idx_tasks_status_due ON tasks(status, due_at, priority DESC, id DESC);
		CREATE INDEX IF NOT EXISTS idx_tasks_message ON tasks(message_id) WHERE message_id IS NOT NULL;
		CREATE INDEX IF NOT EXISTS idx_tasks_sender ON tasks(sender_key, status) WHERE sender_key != '';

		CREATE TABLE IF NOT EXISTS calendar_events (
			id              INTEGER PRIMARY KEY AUTOINCREMENT,
			message_id      INTEGER DEFAULT NULL REFERENCES messages(id) ON DELETE SET NULL,
			account_id      INTEGER NOT NULL DEFAULT 0,
			sender_key      TEXT    NOT NULL DEFAULT '',
			ics_uid         TEXT    NOT NULL DEFAULT '',
			sequence        INTEGER NOT NULL DEFAULT 0,
			method          TEXT    NOT NULL DEFAULT '',
			title           TEXT    NOT NULL,
			description     TEXT    NOT NULL DEFAULT '',
			start_at        INTEGER NOT NULL,
			end_at          INTEGER NOT NULL DEFAULT 0,
			all_day         INTEGER NOT NULL DEFAULT 0,
			timezone        TEXT    NOT NULL DEFAULT '',
			location        TEXT    NOT NULL DEFAULT '',
			meeting_url     TEXT    NOT NULL DEFAULT '',
			meeting_vendor  TEXT    NOT NULL DEFAULT '',
			organizer_name  TEXT    NOT NULL DEFAULT '',
			organizer_email TEXT    NOT NULL DEFAULT '',
			attendees_json  TEXT    NOT NULL DEFAULT '[]',
			rsvp_status     TEXT    NOT NULL DEFAULT 'none',
			source          TEXT    NOT NULL DEFAULT 'ics',
			raw_ics         TEXT    NOT NULL DEFAULT '',
			reminded_at     INTEGER NOT NULL DEFAULT 0,
			created_at      INTEGER NOT NULL,
			updated_at      INTEGER NOT NULL
		);
		CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_account_uid ON calendar_events(account_id, ics_uid) WHERE ics_uid != '';
		CREATE INDEX IF NOT EXISTS idx_calendar_time ON calendar_events(start_at, end_at);
		CREATE INDEX IF NOT EXISTS idx_calendar_message ON calendar_events(message_id) WHERE message_id IS NOT NULL;
	`); err != nil {
		return fmt.Errorf("创建 v10 稍后处理/待办/日程 Schema 失败: %w", err)
	}
	if _, err := tx.Exec(`PRAGMA user_version = 10`); err != nil {
		return fmt.Errorf("写入 v10 迁移版本号失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 v10 迁移事务失败: %w", err)
	}
	return nil
}

func (s *Store) migrateV1() error {
	schema := `
CREATE TABLE IF NOT EXISTS settings (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS accounts (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	email TEXT NOT NULL UNIQUE,
	display_name TEXT NOT NULL DEFAULT '',
	provider TEXT NOT NULL,
	imap_host TEXT NOT NULL,
	imap_port INTEGER NOT NULL DEFAULT 993,
	smtp_host TEXT NOT NULL DEFAULT '',
	smtp_port INTEGER NOT NULL DEFAULT 0,
	auth_type TEXT NOT NULL DEFAULT 'password',
	encrypted_password TEXT NOT NULL DEFAULT '',
	encrypted_oauth TEXT NOT NULL DEFAULT '',
	oauth_meta TEXT NOT NULL DEFAULT '',
	proxy_mode TEXT NOT NULL DEFAULT 'auto_proxy',
	custom_proxy TEXT NOT NULL DEFAULT '',
	initial_fetch_limit INTEGER NOT NULL DEFAULT 50,
	full_sync_done INTEGER NOT NULL DEFAULT 0,
	sort_order INTEGER NOT NULL DEFAULT 0,
	enabled INTEGER NOT NULL DEFAULT 1,
	uid_validity INTEGER NOT NULL DEFAULT 0,
	last_synced_uid INTEGER NOT NULL DEFAULT 0,
	status TEXT NOT NULL DEFAULT 'idle',
	last_error TEXT NOT NULL DEFAULT '',
	last_sync_at DATETIME,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS messages (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
	uid INTEGER NOT NULL,
	message_id TEXT NOT NULL DEFAULT '',
	subject TEXT NOT NULL DEFAULT '',
	from_name TEXT NOT NULL DEFAULT '',
	from_address TEXT NOT NULL DEFAULT '',
	to_address TEXT NOT NULL DEFAULT '',
	cc_address TEXT NOT NULL DEFAULT '',
	reply_to TEXT NOT NULL DEFAULT '',
	in_reply_to TEXT NOT NULL DEFAULT '',
	references_header TEXT NOT NULL DEFAULT '',
	sender_key TEXT NOT NULL DEFAULT '',
	received_at DATETIME NOT NULL,
	snippet TEXT NOT NULL DEFAULT '',
	text_body TEXT NOT NULL DEFAULT '',
	html_body TEXT NOT NULL DEFAULT '',
	otp_code TEXT NOT NULL DEFAULT '',
	is_read INTEGER NOT NULL DEFAULT 0,
	is_starred INTEGER NOT NULL DEFAULT 0,
	is_deleted INTEGER NOT NULL DEFAULT 0,
	has_attachments INTEGER NOT NULL DEFAULT 0,
	raw_size INTEGER NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	UNIQUE(account_id, uid)
);

CREATE INDEX IF NOT EXISTS idx_messages_timeline ON messages(is_deleted, received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_messages_account ON messages(account_id, is_deleted, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages(is_deleted, is_read, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_starred ON messages(is_deleted, is_starred, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_otp ON messages(is_deleted, otp_code, received_at DESC);

CREATE TABLE IF NOT EXISTS attachments (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	part_id TEXT NOT NULL DEFAULT '',
	encoding TEXT NOT NULL DEFAULT '',
	filename TEXT NOT NULL DEFAULT '',
	content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
	content_id TEXT NOT NULL DEFAULT '',
	is_inline INTEGER NOT NULL DEFAULT 0,
	size INTEGER NOT NULL DEFAULT 0,
	local_path TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_attachments_msg ON attachments(message_id);
CREATE INDEX IF NOT EXISTS idx_attachments_cid ON attachments(message_id, content_id);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
	subject,
	from_name,
	from_address,
	to_address,
	text_body,
	otp_code,
	content='messages',
	content_rowid='id',
	tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS trg_messages_ai AFTER INSERT ON messages BEGIN
	INSERT INTO messages_fts(rowid, subject, from_name, from_address, to_address, text_body, otp_code)
	VALUES (new.id, new.subject, new.from_name, new.from_address, new.to_address, new.text_body, new.otp_code);
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_ad AFTER DELETE ON messages BEGIN
	INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_address, to_address, text_body, otp_code)
	VALUES ('delete', old.id, old.subject, old.from_name, old.from_address, old.to_address, old.text_body, old.otp_code);
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_au AFTER UPDATE OF subject, from_name, from_address, to_address, text_body, otp_code ON messages BEGIN
	INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_address, to_address, text_body, otp_code)
	VALUES ('delete', old.id, old.subject, old.from_name, old.from_address, old.to_address, old.text_body, old.otp_code);
	INSERT INTO messages_fts(rowid, subject, from_name, from_address, to_address, text_body, otp_code)
	VALUES (new.id, new.subject, new.from_name, new.from_address, new.to_address, new.text_body, new.otp_code);
END;
`
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	if _, err := s.writeDB.Exec(schema); err != nil {
		return fmt.Errorf("数据库表结构初始化失败: %w", err)
	}
	if err := s.ensureColumn("accounts", "full_sync_done", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "translated_subject", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "translated_body", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "translated_html", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "verify_url", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "direction", "TEXT NOT NULL DEFAULT 'inbound'"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "mailbox", "TEXT NOT NULL DEFAULT 'INBOX'"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "remote_uid", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "sender_key", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("accounts", "sort_order", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := s.ensureColumn("accounts", "smtp_host", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("accounts", "smtp_port", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := s.ensureColumn("accounts", "auth_type", "TEXT NOT NULL DEFAULT 'password'"); err != nil {
		return err
	}
	if err := s.ensureColumn("accounts", "encrypted_oauth", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("accounts", "oauth_meta", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "cc_address", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "reply_to", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "in_reply_to", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "references_header", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "otp_ttl_sec", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "otp_platform", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "otp_consumed_at", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := s.ensureColumn("messages", "otp_consumed_by", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if _, err := s.writeDB.Exec(`
		UPDATE accounts SET sort_order = id WHERE sort_order = 0;
		CREATE INDEX IF NOT EXISTS idx_accounts_sort ON accounts(sort_order ASC, id ASC);
		UPDATE messages
		SET sender_key = CASE
			WHEN direction = 'outbound' AND TRIM(to_address) != '' THEN LOWER(TRIM(to_address))
			WHEN TRIM(from_address) != '' THEN LOWER(TRIM(from_address))
			WHEN TRIM(from_name) != '' THEN 'name:' || LOWER(TRIM(from_name))
			ELSE 'unknown'
		END
		WHERE sender_key = '';
		CREATE INDEX IF NOT EXISTS idx_messages_sender_key ON messages(is_deleted, sender_key, received_at DESC, id DESC);
		CREATE INDEX IF NOT EXISTS idx_messages_account_sender ON messages(account_id, is_deleted, sender_key, received_at DESC, id DESC);
		CREATE INDEX IF NOT EXISTS idx_messages_outbound_msgid ON messages(account_id, direction, message_id);
	`); err != nil {
		return fmt.Errorf("初始化账号排序与会话索引失败: %w", err)
	}
	if _, err := s.writeDB.Exec(`
		CREATE TABLE IF NOT EXISTS sender_prefs (
			sender_key TEXT PRIMARY KEY,
			is_pinned INTEGER NOT NULL DEFAULT 0,
			pinned_at DATETIME,
			is_muted INTEGER NOT NULL DEFAULT 0,
			is_archived INTEGER NOT NULL DEFAULT 0,
			is_blocked INTEGER NOT NULL DEFAULT 0,
			category_override TEXT NOT NULL DEFAULT '',
			scene_override TEXT NOT NULL DEFAULT '',
			custom_name TEXT NOT NULL DEFAULT '',
			updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		CREATE TABLE IF NOT EXISTS tg_folders (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			icon TEXT NOT NULL DEFAULT 'folder',
			color TEXT NOT NULL DEFAULT 'blue',
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		CREATE TABLE IF NOT EXISTS tg_folder_senders (
			folder_id INTEGER NOT NULL REFERENCES tg_folders(id) ON DELETE CASCADE,
			sender_key TEXT NOT NULL,
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (folder_id, sender_key)
		);
		CREATE TABLE IF NOT EXISTS tg_folder_accounts (
			folder_id INTEGER NOT NULL REFERENCES tg_folders(id) ON DELETE CASCADE,
			account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (folder_id, account_id)
		);
		CREATE TABLE IF NOT EXISTS tg_folder_patterns (
			folder_id INTEGER NOT NULL REFERENCES tg_folders(id) ON DELETE CASCADE,
			pattern TEXT NOT NULL,
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (folder_id, pattern)
		);
		CREATE TABLE IF NOT EXISTS account_folder_cursors (
			account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
			mailbox TEXT NOT NULL,
			uid_validity INTEGER NOT NULL DEFAULT 0,
			last_synced_uid INTEGER NOT NULL DEFAULT 0,
			full_sync_done INTEGER NOT NULL DEFAULT 0,
			updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (account_id, mailbox)
		);
		CREATE TABLE IF NOT EXISTS agent_bots (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			username TEXT NOT NULL UNIQUE,
			token_hash TEXT NOT NULL UNIQUE,
			token_masked TEXT NOT NULL,
			allowed_targets TEXT NOT NULL DEFAULT '*',
			enabled INTEGER NOT NULL DEFAULT 1,
			last_offset INTEGER NOT NULL DEFAULT 0,
			extract_count INTEGER NOT NULL DEFAULT 0,
			last_used_at INTEGER NOT NULL DEFAULT 0,
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
			updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		CREATE TABLE IF NOT EXISTS bot_audit_logs (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			bot_id INTEGER NOT NULL DEFAULT 0,
			bot_username TEXT NOT NULL DEFAULT '',
			action TEXT NOT NULL DEFAULT 'wait',
			client_ip TEXT NOT NULL DEFAULT '',
			target_filter TEXT NOT NULL DEFAULT '',
			domain_filter TEXT NOT NULL DEFAULT '',
			matched_to TEXT NOT NULL DEFAULT '',
			platform TEXT NOT NULL DEFAULT '',
			message_id INTEGER NOT NULL DEFAULT 0,
			found INTEGER NOT NULL DEFAULT 0,
			consumed INTEGER NOT NULL DEFAULT 0,
			blocked INTEGER NOT NULL DEFAULT 0,
			block_reason TEXT NOT NULL DEFAULT '',
			created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
		);
		CREATE INDEX IF NOT EXISTS idx_bot_audit_created ON bot_audit_logs(id DESC);
	`); err != nil {
		return fmt.Errorf("创建辅助表失败: %w", err)
	}
	if err := s.ensureColumn("account_folder_cursors", "full_sync_done", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := s.ensureColumn("sender_prefs", "category_override", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("sender_prefs", "scene_override", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("sender_prefs", "custom_name", "TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := s.ensureColumn("sender_prefs", "is_blocked", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if _, err := s.writeDB.Exec(`CREATE INDEX IF NOT EXISTS idx_sender_prefs_blocked ON sender_prefs(is_blocked, sender_key);`); err != nil {
		return fmt.Errorf("创建屏蔽联系人索引失败: %w", err)
	}
	if err := s.normalizeOutboundMultiRecipientSenderKeys(); err != nil {
		return err
	}
	if err := s.dedupeRewrittenOutboundDuplicates(); err != nil {
		return err
	}
	if _, err := s.writeDB.Exec(`PRAGMA user_version = 1`); err != nil {
		return fmt.Errorf("写入 v1 迁移版本号失败: %w", err)
	}
	return nil
}

const (
	otpBackfillBatchSize        = 200
	backgroundBackfillBatchSize = 100
	backgroundBackfillPause     = 30 * time.Millisecond
	otpBackfillMigrationKey     = "migration_otp_v8"
)

type otpBackfillPatch struct {
	id          int64
	snippet     string
	textBody    string
	otpCode     string
	verifyURL   string
	otpTTLSec   int
	otpPlatform string
}

// backfillOTPAndVerifyURLsOnce 在升级 OTP 规则、HTML 样式剥离器与 Magic Link 提取器后对存量邮件做分批幂等校准，防止大邮箱全表加载引发 OOM
func (s *Store) backfillOTPAndVerifyURLsOnce() error {
	return s.backfillOTPAndVerifyURLs(context.Background(), otpBackfillBatchSize, 0)
}

func (s *Store) backfillOTPAndVerifyURLs(ctx context.Context, batchSize int, batchPause time.Duration) error {
	if batchSize <= 0 {
		batchSize = otpBackfillBatchSize
	}
	var done string
	err := s.readDB.QueryRow(`SELECT value FROM settings WHERE key = ?`, otpBackfillMigrationKey).Scan(&done)
	if err == nil && done == "1" {
		return nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("检查存量邮件回填标记失败: %w", err)
	}

	var lastID int64
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		rows, qErr := s.readDB.Query(`
			SELECT m.id, COALESCE(a.email, ''), m.from_address, m.to_address, m.subject, m.snippet, m.text_body, m.html_body, m.otp_code, m.verify_url, m.otp_ttl_sec, m.otp_platform
			FROM messages m
			LEFT JOIN accounts a ON a.id = m.account_id
			WHERE m.id > ? AND m.is_deleted = 0 AND m.direction != 'outbound'
			ORDER BY m.id ASC
			LIMIT ?
		`, lastID, batchSize)
		if qErr != nil {
			return fmt.Errorf("查询存量邮件回填批次失败: %w", qErr)
		}

		var patches []otpBackfillPatch
		rowCount := 0
		for rows.Next() {
			var id int64
			var accEmail, fromAddr, toAddr, subj, oldSnippet, textB, htmlB, oldOTP, oldVerify, oldPlat string
			var oldTTL int
			if scanErr := rows.Scan(&id, &accEmail, &fromAddr, &toAddr, &subj, &oldSnippet, &textB, &htmlB, &oldOTP, &oldVerify, &oldTTL, &oldPlat); scanErr != nil {
				_ = rows.Close()
				return fmt.Errorf("扫描待回填邮件行失败: %w", scanErr)
			}
			rowCount++
			lastID = id

			nextText := textB
			nextSnippet := oldSnippet
			if strings.TrimSpace(htmlB) != "" {
				if strings.TrimSpace(nextText) == "" || otp.IsCSSPollutedText(nextText) {
					if cleaned := otp.HTMLToPlainText(htmlB); cleaned != "" {
						nextText = cleaned
					}
				}
				if strings.TrimSpace(nextSnippet) == "" || otp.IsCSSPollutedText(nextSnippet) || nextText != textB {
					nextSnippet = otp.CleanSnippet(nextText, htmlB, 140)
				}
			}

			newOTP := otp.ExtractWithHints(subj, nextText, htmlB, accEmail, toAddr)
			newVerify := otp.ExtractVerifyURL(subj, nextText, htmlB)
			nextTTL := oldTTL
			nextPlat := oldPlat
			if (newOTP != oldOTP || newVerify != oldVerify) && (newOTP != "" || newVerify != "") {
				if nextTTL <= 0 {
					nextTTL = otp.ExtractTTLSeconds(subj, nextText, htmlB)
				}
				if strings.TrimSpace(nextPlat) == "" && strings.TrimSpace(fromAddr) != "" {
					nextPlat, _ = otp.InferPlatformAndDomain(fromAddr)
				}
			}
			if nextText != textB || nextSnippet != oldSnippet || newOTP != oldOTP || newVerify != oldVerify || nextTTL != oldTTL || nextPlat != oldPlat {
				patches = append(patches, otpBackfillPatch{
					id:          id,
					snippet:     nextSnippet,
					textBody:    nextText,
					otpCode:     newOTP,
					verifyURL:   newVerify,
					otpTTLSec:   nextTTL,
					otpPlatform: nextPlat,
				})
			}
		}
		rowsErr := rows.Err()
		_ = rows.Close()
		if rowsErr != nil {
			return fmt.Errorf("遍历存量邮件回填批次失败: %w", rowsErr)
		}

		if len(patches) > 0 {
			if err := s.applyOTPBackfillBatch(patches); err != nil {
				return err
			}
		}
		if rowCount < batchSize {
			break
		}
		if batchPause > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(batchPause):
			}
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启回填完成标记事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`
		INSERT INTO settings(key, value, updated_at)
		VALUES(?, '1', ?)
		ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at
	`, otpBackfillMigrationKey, time.Now().UTC()); err != nil {
		return fmt.Errorf("写入回填完成标记失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交回填完成标记事务失败: %w", err)
	}
	return nil
}

func (s *Store) applyOTPBackfillBatch(patches []otpBackfillPatch) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启邮件回填批次事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for _, p := range patches {
		if _, err := tx.Exec(
			`UPDATE messages SET snippet = ?, text_body = ?, otp_code = ?, verify_url = ?, otp_ttl_sec = ?, otp_platform = ? WHERE id = ?`,
			p.snippet, p.textBody, p.otpCode, p.verifyURL, p.otpTTLSec, p.otpPlatform, p.id,
		); err != nil {
			return fmt.Errorf("更新回填邮件 #%d 失败: %w", p.id, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交邮件回填批次事务失败: %w", err)
	}
	return nil
}

const otpMetaBackfillKey = "migration_otp_meta_v4"

type otpMetaPatch struct {
	id       int64
	ttl      int
	platform string
}

func (s *Store) applyOTPMetaBackfillBatch(patches []otpMetaPatch) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return fmt.Errorf("开启 OTP 元数据回填批次事务失败: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for _, p := range patches {
		if _, err := tx.Exec(
			`UPDATE messages SET otp_ttl_sec = ?, otp_platform = ? WHERE id = ?`,
			p.ttl, p.platform, p.id,
		); err != nil {
			return fmt.Errorf("更新邮件 #%d OTP 元数据失败: %w", p.id, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("提交 OTP 元数据回填批次事务失败: %w", err)
	}
	return nil
}

// backfillOTPMetadataOnce 为存量验证码与确认链接邮件一次性重算补齐/纠偏 otp_ttl_sec 与 otp_platform 字段
func (s *Store) backfillOTPMetadataOnce() error {
	return s.backfillOTPMetadata(context.Background(), otpBackfillBatchSize, 0)
}

func (s *Store) backfillOTPMetadata(ctx context.Context, batchSize int, batchPause time.Duration) error {
	if batchSize <= 0 {
		batchSize = otpBackfillBatchSize
	}
	var done string
	err := s.readDB.QueryRow(`SELECT value FROM settings WHERE key = ?`, otpMetaBackfillKey).Scan(&done)
	if err == nil && done == "1" {
		return nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	var lastID int64
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		rows, qErr := s.readDB.Query(`
			SELECT id, from_address, subject, text_body, html_body, otp_ttl_sec, otp_platform
			FROM messages
			WHERE id > ? AND is_deleted = 0 AND direction != 'outbound'
			  AND (otp_code != '' OR verify_url != '')
			ORDER BY id ASC
			LIMIT ?
		`, lastID, batchSize)
		if qErr != nil {
			return qErr
		}
		var patches []otpMetaPatch
		count := 0
		for rows.Next() {
			var id int64
			var fromAddr, subj, textB, htmlB, curPlat string
			var curTTL int
			if scanErr := rows.Scan(&id, &fromAddr, &subj, &textB, &htmlB, &curTTL, &curPlat); scanErr != nil {
				_ = rows.Close()
				return scanErr
			}
			count++
			lastID = id
			ttl := otp.ExtractTTLSeconds(subj, textB, htmlB)
			plat, _ := otp.InferPlatformAndDomain(fromAddr)
			if plat == "" && !otp.IsPureRelayAddress(fromAddr) {
				plat = curPlat
			}
			if ttl != curTTL || plat != curPlat {
				patches = append(patches, otpMetaPatch{id: id, ttl: ttl, platform: plat})
			}
		}
		rowsErr := rows.Err()
		_ = rows.Close()
		if rowsErr != nil {
			return rowsErr
		}

		if len(patches) > 0 {
			if err := s.applyOTPMetaBackfillBatch(patches); err != nil {
				return err
			}
		}
		if count < batchSize {
			break
		}
		if batchPause > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(batchPause):
			}
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err = s.writeDB.Exec(`
		INSERT INTO settings(key, value, updated_at)
		VALUES(?, '1', ?)
		ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at
	`, otpMetaBackfillKey, time.Now().UTC())
	return err
}

func (s *Store) ensureColumn(table, col, def string) error {
	rows, err := s.writeDB.Query(fmt.Sprintf(`PRAGMA table_info(%s)`, table))
	if err != nil {
		return err
	}
	exists := false
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt any
		var pk int
		if scanErr := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); scanErr == nil && name == col {
			exists = true
		}
	}
	_ = rows.Close()
	if exists {
		return nil
	}
	_, err = s.writeDB.Exec(fmt.Sprintf(`ALTER TABLE %s ADD COLUMN %s %s`, table, col, def))
	return err
}

// DeriveSessionSecret 派生供 HTTP 鉴权 Cookie 与扫码配对使用的独立服务端 HMAC 密钥
func (s *Store) DeriveSessionSecret() []byte {
	return s.vault.DeriveSubKey("http-auth-session-v2")
}

// normalizeOutboundMultiRecipientSenderKeys 在锁内将存量多收件人或含尖括号的出站邮件 sender_key 归一化为主收件人纯邮箱
func (s *Store) normalizeOutboundMultiRecipientSenderKeys() error {
	rows, err := s.writeDB.Query(`
		SELECT id, from_address, from_name, to_address, sender_key
		FROM messages
		WHERE direction = 'outbound'
		  AND (INSTR(sender_key, ',') > 0 OR INSTR(sender_key, ';') > 0 OR INSTR(sender_key, '<') > 0 OR sender_key = '')
	`)
	if err != nil {
		return err
	}
	type patch struct {
		id  int64
		key string
	}
	var patches []patch
	for rows.Next() {
		var id int64
		var fromAddr, fromName, toAddr, curKey string
		if scanErr := rows.Scan(&id, &fromAddr, &fromName, &toAddr, &curKey); scanErr == nil {
			nextKey := ComputeConversationKey("outbound", fromAddr, fromName, toAddr)
			if nextKey != "" && nextKey != curKey {
				patches = append(patches, patch{id: id, key: nextKey})
			}
		}
	}
	_ = rows.Close()
	for _, p := range patches {
		if _, err := s.writeDB.Exec(`UPDATE messages SET sender_key = ? WHERE id = ?`, p.key, p.id); err != nil {
			return err
		}
	}
	return nil
}

func hasMessagesColumn(db *sql.DB, col string) bool {
	rows, err := db.Query(`PRAGMA table_info(messages)`)
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt any
		var pk int
		if rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk) == nil && name == col {
			return true
		}
	}
	return false
}

// dedupeRewrittenOutboundDuplicates 在持 writeMu 锁的启动迁移期清理存量重复的未绑定本地出站记录：
// 当邮局服务端（如腾讯企业邮）改写客户端 Message-ID 为 "<HEX>+<orig>" 且已同步回具备真实 remote_uid > 0 的远端已发送记录时，
// 将本地临时记录独有的星标、线程头或附件无损合并进远端记录并移除冗余本地行。
func (s *Store) dedupeRewrittenOutboundDuplicates() error {
	remoteIDCond := ""
	if hasMessagesColumn(s.writeDB, "remote_id") {
		remoteIDCond = " AND remote_id = ''"
	}
	rows, err := s.writeDB.Query(`
		SELECT id, account_id, message_id, is_starred, has_attachments, cc_address, reply_to, in_reply_to, references_header
		FROM messages
		WHERE direction = 'outbound'
		  AND uid < 0
		  AND remote_uid <= 0` + remoteIDCond + `
		  AND TRIM(message_id) != ''
		ORDER BY id ASC
	`)
	if err != nil {
		return err
	}
	type localPending struct {
		id         int64
		accountID  int64
		messageID  string
		isStarred  int
		hasAtt     int
		cc         string
		replyTo    string
		inReplyTo  string
		references string
	}
	var locals []localPending
	for rows.Next() {
		var lp localPending
		if sErr := rows.Scan(
			&lp.id, &lp.accountID, &lp.messageID, &lp.isStarred, &lp.hasAtt,
			&lp.cc, &lp.replyTo, &lp.inReplyTo, &lp.references,
		); sErr == nil {
			locals = append(locals, lp)
		}
	}
	if rErr := rows.Err(); rErr != nil {
		_ = rows.Close()
		return rErr
	}
	_ = rows.Close()
	if len(locals) == 0 {
		return nil
	}

	for _, lp := range locals {
		cleanID := NormalizeMessageID(lp.messageID)
		if cleanID == "" {
			continue
		}
		lowerID := strings.ToLower(cleanID)
		suffixPattern := "%+" + escapeSQLLike(lowerID)

		candRows, qErr := s.writeDB.Query(`
			SELECT id, message_id, has_attachments
			FROM messages
			WHERE account_id = ?
			  AND direction = 'outbound'
			  AND remote_uid > 0
			  AND is_deleted = 0
			  AND id != ?
			  AND (
			    LOWER(TRIM(message_id, '<> ')) = ?
			    OR LOWER(TRIM(message_id, '<> ')) LIKE ? ESCAPE '\'
			  )
			ORDER BY id ASC
			LIMIT 8
		`, lp.accountID, lp.id, lowerID, suffixPattern)
		if qErr != nil {
			return qErr
		}
		var remoteID int64
		var remoteHasAtt int
		for candRows.Next() {
			var rid int64
			var rMsgID string
			var rHasAtt int
			if sErr := candRows.Scan(&rid, &rMsgID, &rHasAtt); sErr == nil && MessageIDsMatchOutbound(cleanID, rMsgID) {
				remoteID = rid
				remoteHasAtt = rHasAtt
				break
			}
		}
		_ = candRows.Close()
		if remoteID <= 0 {
			continue
		}

		tx, bErr := s.writeDB.Begin()
		if bErr != nil {
			return bErr
		}
		if _, uErr := tx.Exec(`
			UPDATE messages
			SET is_starred = CASE WHEN is_starred = 1 OR ? = 1 THEN 1 ELSE 0 END,
				cc_address = CASE WHEN TRIM(cc_address) = '' AND ? != '' THEN ? ELSE cc_address END,
				reply_to = CASE WHEN TRIM(reply_to) = '' AND ? != '' THEN ? ELSE reply_to END,
				in_reply_to = CASE WHEN TRIM(in_reply_to) = '' AND ? != '' THEN ? ELSE in_reply_to END,
				references_header = CASE WHEN TRIM(references_header) = '' AND ? != '' THEN ? ELSE references_header END
			WHERE id = ?
		`,
			lp.isStarred,
			strings.TrimSpace(lp.cc), strings.TrimSpace(lp.cc),
			strings.TrimSpace(lp.replyTo), strings.TrimSpace(lp.replyTo),
			strings.TrimSpace(lp.inReplyTo), strings.TrimSpace(lp.inReplyTo),
			strings.TrimSpace(lp.references), strings.TrimSpace(lp.references),
			remoteID,
		); uErr != nil {
			_ = tx.Rollback()
			return uErr
		}
		if remoteHasAtt == 0 && lp.hasAtt != 0 {
			if _, aErr := tx.Exec(`UPDATE attachments SET message_id = ? WHERE message_id = ?`, remoteID, lp.id); aErr != nil {
				_ = tx.Rollback()
				return aErr
			}
			if _, hErr := tx.Exec(`UPDATE messages SET has_attachments = 1 WHERE id = ?`, remoteID); hErr != nil {
				_ = tx.Rollback()
				return hErr
			}
		}
		if _, dErr := tx.Exec(`DELETE FROM messages WHERE id = ?`, lp.id); dErr != nil {
			_ = tx.Rollback()
			return dErr
		}
		if cErr := tx.Commit(); cErr != nil {
			return cErr
		}
	}
	return nil
}

// GetFolderCursor 查询指定账号在附属文件夹（如 Spam/Junk、Sent）的同步游标
func (s *Store) GetFolderCursor(accountID int64, mailbox string) (uidValidity uint32, lastUID uint32, exists bool) {
	var uv, lu int64
	err := s.readDB.QueryRow(`
		SELECT uid_validity, last_synced_uid
		FROM account_folder_cursors
		WHERE account_id = ? AND mailbox = ?
	`, accountID, mailbox).Scan(&uv, &lu)
	if err != nil {
		return 0, 0, false
	}
	return uint32(uv), uint32(lu), true
}

// UpdateFolderCursor 更新指定账号在附属文件夹（如 Spam/Junk、Sent）的最高已同步 UID
func (s *Store) UpdateFolderCursor(accountID int64, mailbox string, uidValidity, lastUID uint32) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err := s.writeDB.Exec(`
		INSERT INTO account_folder_cursors(account_id, mailbox, uid_validity, last_synced_uid, updated_at)
		VALUES(?, ?, ?, ?, ?)
		ON CONFLICT(account_id, mailbox) DO UPDATE SET
			uid_validity = excluded.uid_validity,
			last_synced_uid = excluded.last_synced_uid,
			updated_at = excluded.updated_at
	`, accountID, mailbox, uidValidity, lastUID, time.Now().UTC())
	return err
}

// FolderCursor 结构化多态文件夹同步游标（兼容 IMAP UIDVALIDITY/UID 与 Graph deltaToken/nextLink）
type FolderCursor struct {
	AccountID     int64
	Mailbox       string
	UIDValidity   uint32
	LastSyncedUID uint32
	FullSyncDone  bool
	DeltaToken    string
	NextLink      string
	// SyncEpoch 为所属账号当前的同步代次；全量同步/游标重置会递增它，用于拒绝旧同步会话的滞后写入。
	SyncEpoch int64
}

// GetAccountSyncEpoch 读取账号当前同步代次（全量同步或游标重置时递增）
func (s *Store) GetAccountSyncEpoch(accountID int64) (int64, error) {
	var epoch int64
	err := s.readDB.QueryRow(`SELECT COALESCE(sync_epoch, 0) FROM accounts WHERE id = ?`, accountID).Scan(&epoch)
	return epoch, err
}

// GetFolderCursorState 查询指定账号在指定文件夹的结构化多态同步游标（附带账号当前同步代次）
func (s *Store) GetFolderCursorState(accountID int64, mailbox string) (FolderCursor, bool) {
	mbox := strings.TrimSpace(mailbox)
	if mbox == "" {
		mbox = "INBOX"
	}
	var cur FolderCursor
	var uv, lu, fullDone int64
	err := s.readDB.QueryRow(`
		SELECT c.account_id, c.mailbox, c.uid_validity, c.last_synced_uid, c.full_sync_done, c.delta_token, c.next_link,
		       COALESCE((SELECT a.sync_epoch FROM accounts a WHERE a.id = c.account_id), 0)
		FROM account_folder_cursors c
		WHERE c.account_id = ? AND c.mailbox = ?
	`, accountID, mbox).Scan(&cur.AccountID, &cur.Mailbox, &uv, &lu, &fullDone, &cur.DeltaToken, &cur.NextLink, &cur.SyncEpoch)
	if err != nil {
		epoch, _ := s.GetAccountSyncEpoch(accountID)
		return FolderCursor{AccountID: accountID, Mailbox: mbox, SyncEpoch: epoch}, false
	}
	cur.UIDValidity = uint32(uv)
	cur.LastSyncedUID = uint32(lu)
	cur.FullSyncDone = fullDone != 0
	return cur, true
}

// SaveGraphFolderCursor 持久化 Graph 增量同步 deltaToken / nextLink 与全量同步完成标记
func (s *Store) SaveGraphFolderCursor(accountID int64, mailbox, deltaToken, nextLink string, fullSyncDone bool) error {
	mbox := strings.TrimSpace(mailbox)
	if accountID <= 0 || mbox == "" {
		return errors.New("无效的账号或文件夹标识")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.Exec(`
		INSERT INTO account_folder_cursors(account_id, mailbox, uid_validity, last_synced_uid, full_sync_done, delta_token, next_link, updated_at)
		VALUES(?, ?, 0, 0, ?, ?, ?, ?)
		ON CONFLICT(account_id, mailbox) DO UPDATE SET
			delta_token = excluded.delta_token,
			next_link = excluded.next_link,
			full_sync_done = excluded.full_sync_done,
			updated_at = excluded.updated_at
	`, accountID, mbox, boolToInt(fullSyncDone), strings.TrimSpace(deltaToken), strings.TrimSpace(nextLink), time.Now().UTC())
	return err
}

// SaveGraphFolderCursorIfEpoch 仅当账号仍处于 expectedEpoch 同步代次时才写入 Graph 游标；
// 若期间发生过全量同步或游标重置（代次已递增），返回 saved=false 且不修改游标，避免滞后结果覆盖新游标。
func (s *Store) SaveGraphFolderCursorIfEpoch(accountID int64, mailbox, deltaToken, nextLink string, fullSyncDone bool, expectedEpoch int64) (bool, error) {
	mbox := strings.TrimSpace(mailbox)
	if accountID <= 0 || mbox == "" {
		return false, errors.New("无效的账号或文件夹标识")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	var currentEpoch int64
	if err := tx.QueryRow(`SELECT COALESCE(sync_epoch, 0) FROM accounts WHERE id = ?`, accountID).Scan(&currentEpoch); err != nil {
		if err == sql.ErrNoRows {
			return false, nil
		}
		return false, err
	}
	if currentEpoch != expectedEpoch {
		return false, nil
	}
	if _, err := tx.Exec(`
		INSERT INTO account_folder_cursors(account_id, mailbox, uid_validity, last_synced_uid, full_sync_done, delta_token, next_link, updated_at)
		VALUES(?, ?, 0, 0, ?, ?, ?, ?)
		ON CONFLICT(account_id, mailbox) DO UPDATE SET
			delta_token = excluded.delta_token,
			next_link = excluded.next_link,
			full_sync_done = excluded.full_sync_done,
			updated_at = excluded.updated_at
	`, accountID, mbox, boolToInt(fullSyncDone), strings.TrimSpace(deltaToken), strings.TrimSpace(nextLink), time.Now().UTC()); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

// ResetGraphFolderCursor 清空指定账号文件夹的 Graph deltaToken / nextLink 并重置全量完成标记（不回退 IMAP UID 游标），
// 同时递增账号同步代次，使此前在途的旧同步会话无法再写回已清空的游标。
func (s *Store) ResetGraphFolderCursor(accountID int64, mailbox string) error {
	mbox := strings.TrimSpace(mailbox)
	if accountID <= 0 || mbox == "" {
		return errors.New("无效的账号或文件夹标识")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`UPDATE accounts SET sync_epoch = COALESCE(sync_epoch, 0) + 1 WHERE id = ?`, accountID); err != nil {
		return err
	}
	if _, err := tx.Exec(`
		INSERT INTO account_folder_cursors(account_id, mailbox, uid_validity, last_synced_uid, full_sync_done, delta_token, next_link, updated_at)
		VALUES(?, ?, 0, 0, 0, '', '', ?)
		ON CONFLICT(account_id, mailbox) DO UPDATE SET
			delta_token = '',
			next_link = '',
			full_sync_done = 0,
			updated_at = excluded.updated_at
	`, accountID, mbox, time.Now().UTC()); err != nil {
		return err
	}
	return tx.Commit()
}

// IsFolderFullSyncDone 查询指定账号在附属文件夹（如 Sent）是否已完成全量历史回填
func (s *Store) IsFolderFullSyncDone(accountID int64, mailbox string) bool {
	mbox := strings.TrimSpace(mailbox)
	if accountID <= 0 || mbox == "" {
		return false
	}
	var done int
	err := s.readDB.QueryRow(`
		SELECT full_sync_done
		FROM account_folder_cursors
		WHERE account_id = ? AND mailbox = ?
	`, accountID, mbox).Scan(&done)
	return err == nil && done != 0
}

// SetFolderFullSyncDone 更新指定账号在附属文件夹（如 Sent）的全量历史回填完成标记
func (s *Store) SetFolderFullSyncDone(accountID int64, mailbox string, done bool) error {
	mbox := strings.TrimSpace(mailbox)
	if accountID <= 0 || mbox == "" {
		return nil
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err := s.writeDB.Exec(`
		INSERT INTO account_folder_cursors(account_id, mailbox, uid_validity, last_synced_uid, full_sync_done, updated_at)
		VALUES(?, ?, 0, 0, ?, ?)
		ON CONFLICT(account_id, mailbox) DO UPDATE SET
			full_sync_done = excluded.full_sync_done,
			updated_at = excluded.updated_at
	`, accountID, mbox, boolToInt(done), time.Now().UTC())
	return err
}

// GetSettings 读取全局配置并透明解密敏感凭证，若尚未保存则返回默认值；
// 读库错误、JSON 损坏或密文解密失败均明确返回真实错误，绝不静默返回空默认配置覆盖安全策略
func (s *Store) GetSettings() (SystemSettings, error) {
	cfg := DefaultSettings()
	var raw string
	err := s.readDB.QueryRow(`SELECT value FROM settings WHERE key = 'system'`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return cfg, nil
	}
	if err != nil {
		return DefaultSettings(), fmt.Errorf("读取配置失败: %w", err)
	}
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return DefaultSettings(), fmt.Errorf("解析系统配置失败: %w", err)
	}
	decryptField := func(name, stored string) (string, error) {
		dec, dErr := s.vault.DecryptOptional(stored)
		if dErr != nil {
			return "", fmt.Errorf("解密系统配置字段 %s 失败: %w", name, dErr)
		}
		return dec, nil
	}
	if cfg.AccessPIN, err = decryptField("access_pin", cfg.AccessPIN); err != nil {
		return DefaultSettings(), err
	}
	if cfg.AccessPIN == "" {
		if envPIN := strings.TrimSpace(os.Getenv("MAILBOX_ACCESS_PIN")); envPIN != "" {
			cfg.AccessPIN = envPIN
		}
	}
	if cfg.BarkURL, err = decryptField("bark_url", cfg.BarkURL); err != nil {
		return DefaultSettings(), err
	}
	if cfg.TGBotToken, err = decryptField("tg_bot_token", cfg.TGBotToken); err != nil {
		return DefaultSettings(), err
	}
	if cfg.APIToken, err = decryptField("api_token", cfg.APIToken); err != nil {
		return DefaultSettings(), err
	}
	if cfg.TOTPSecret, err = decryptField("totp_secret", cfg.TOTPSecret); err != nil {
		return DefaultSettings(), err
	}
	if cfg.GoogleClientSecret, err = decryptField("google_client_secret", cfg.GoogleClientSecret); err != nil {
		return DefaultSettings(), err
	}
	if cfg.NtfyToken, err = decryptField("ntfy_token", cfg.NtfyToken); err != nil {
		return DefaultSettings(), err
	}
	if cfg.WebhookSecret, err = decryptField("webhook_secret", cfg.WebhookSecret); err != nil {
		return DefaultSettings(), err
	}
	if cfg.CFInboundSecret, err = decryptField("cf_inbound_secret", cfg.CFInboundSecret); err != nil {
		return DefaultSettings(), err
	}
	if cfg.CalendarFeedToken, err = decryptField("calendar_feed_token", cfg.CalendarFeedToken); err != nil {
		return DefaultSettings(), err
	}
	cfg.GoogleClientID = strings.TrimSpace(cfg.GoogleClientID)
	cfg.HasGoogleClientSecret = strings.TrimSpace(cfg.GoogleClientSecret) != ""
	cfg.HasNtfyToken = strings.TrimSpace(cfg.NtfyToken) != ""
	cfg.HasWebhookSecret = strings.TrimSpace(cfg.WebhookSecret) != ""
	cfg.HasCFInboundSecret = strings.TrimSpace(cfg.CFInboundSecret) != ""
	cfg.HasCalendarFeedToken = strings.TrimSpace(cfg.CalendarFeedToken) != ""
	if cfg.IdleKeepaliveSec < 45 {
		cfg.IdleKeepaliveSec = 55
	}
	if cfg.SessionEpoch <= 0 {
		cfg.SessionEpoch = 1
	}
	if strings.TrimSpace(cfg.OutlookClientID) == "" {
		if envCID := strings.TrimSpace(os.Getenv("MAILBOX_OUTLOOK_CLIENT_ID")); envCID != "" {
			cfg.OutlookClientID = envCID
		}
	}
	if strings.TrimSpace(cfg.OutlookTenant) == "" {
		cfg.OutlookTenant = "common"
	}
	if strings.TrimSpace(cfg.UpdateSourceID) == "" {
		cfg.UpdateSourceID = "github"
	}
	if strings.TrimSpace(cfg.DNDStart) == "" {
		cfg.DNDStart = "22:00"
	}
	if strings.TrimSpace(cfg.DNDEnd) == "" {
		cfg.DNDEnd = "08:00"
	}
	// 老 JSON 缺失 clipboard_clear_sec 时保留 DefaultSettings 的 60；显式存 0（关闭自动清空）必须保持 0
	if cfg.ClipboardClearSec < 0 {
		cfg.ClipboardClearSec = 0
	} else if cfg.ClipboardClearSec > 600 {
		cfg.ClipboardClearSec = 600
	}
	return cfg, nil
}

// SaveSettings 对敏感凭证字段执行 AES-256-GCM 加密后持久化保存全局配置
func (s *Store) SaveSettings(cfg SystemSettings) error {
	if cfg.IdleKeepaliveSec < 45 {
		cfg.IdleKeepaliveSec = 55
	}
	if cfg.SessionEpoch <= 0 {
		cfg.SessionEpoch = 1
	}
	toStore := cfg
	var err error
	if toStore.AccessPIN, err = s.vault.EncryptOptional(cfg.AccessPIN); err != nil {
		return err
	}
	if toStore.BarkURL, err = s.vault.EncryptOptional(cfg.BarkURL); err != nil {
		return err
	}
	if toStore.TGBotToken, err = s.vault.EncryptOptional(cfg.TGBotToken); err != nil {
		return err
	}
	if toStore.APIToken, err = s.vault.EncryptOptional(cfg.APIToken); err != nil {
		return err
	}
	if toStore.TOTPSecret, err = s.vault.EncryptOptional(cfg.TOTPSecret); err != nil {
		return err
	}
	if toStore.GoogleClientSecret, err = s.vault.EncryptOptional(cfg.GoogleClientSecret); err != nil {
		return err
	}
	if toStore.NtfyToken, err = s.vault.EncryptOptional(cfg.NtfyToken); err != nil {
		return err
	}
	if toStore.WebhookSecret, err = s.vault.EncryptOptional(cfg.WebhookSecret); err != nil {
		return err
	}
	if toStore.CFInboundSecret, err = s.vault.EncryptOptional(cfg.CFInboundSecret); err != nil {
		return err
	}
	if toStore.CalendarFeedToken, err = s.vault.EncryptOptional(cfg.CalendarFeedToken); err != nil {
		return err
	}
	toStore.GoogleClientID = strings.TrimSpace(cfg.GoogleClientID)
	toStore.HasGoogleClientSecret = strings.TrimSpace(cfg.GoogleClientSecret) != ""
	toStore.HasNtfyToken = strings.TrimSpace(cfg.NtfyToken) != ""
	toStore.HasWebhookSecret = strings.TrimSpace(cfg.WebhookSecret) != ""
	toStore.HasCFInboundSecret = strings.TrimSpace(cfg.CFInboundSecret) != ""
	toStore.HasCalendarFeedToken = strings.TrimSpace(cfg.CalendarFeedToken) != ""

	raw, err := json.Marshal(toStore)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err = s.writeDB.Exec(`
		INSERT INTO settings(key, value, updated_at)
		VALUES('system', ?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
	`, string(raw), time.Now().UTC())
	return err
}
