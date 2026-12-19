package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"mailbox-hub/internal/crypto"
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
	UpdateSourceID         string               `json:"update_source_id,omitempty"`
	CustomUpdateSources    []CustomUpdateSource `json:"custom_update_sources,omitempty"`
	AutoUpdate             bool                 `json:"auto_update"`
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
	}
}

// Store 封装读写分离的 SQLite WAL 连接池与凭证保险箱
type Store struct {
	writeDB *sql.DB
	readDB  *sql.DB
	vault   *crypto.Vault
	writeMu sync.Mutex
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

	readDB, err := openSQLiteDB(dbPath)
	if err != nil {
		_ = writeDB.Close()
		return nil, fmt.Errorf("打开读数据库连接失败: %w", err)
	}
	readDB.SetMaxOpenConns(8)
	readDB.SetMaxIdleConns(4)

	s := &Store{
		writeDB: writeDB,
		readDB:  readDB,
		vault:   vault,
	}
	if err := s.migrate(); err != nil {
		_ = s.Close()
		return nil, err
	}
	if err := s.backfillOTPAndVerifyURLsOnce(); err != nil {
		_ = s.Close()
		return nil, err
	}
	if err := s.backfillOTPMetadataOnce(); err != nil {
		_ = s.Close()
		return nil, err
	}
	return s, nil
}

// Close 安全关闭读写数据库连接池
func (s *Store) Close() error {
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

func (s *Store) migrate() error {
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
	return nil
}

const (
	otpBackfillBatchSize    = 200
	otpBackfillMigrationKey = "migration_otp_v7"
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
		rows, qErr := s.readDB.Query(`
			SELECT m.id, COALESCE(a.email, ''), m.from_address, m.to_address, m.subject, m.snippet, m.text_body, m.html_body, m.otp_code, m.verify_url, m.otp_ttl_sec, m.otp_platform
			FROM messages m
			LEFT JOIN accounts a ON a.id = m.account_id
			WHERE m.id > ? AND m.is_deleted = 0 AND m.direction != 'outbound'
			ORDER BY m.id ASC
			LIMIT ?
		`, lastID, otpBackfillBatchSize)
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
		if rowCount < otpBackfillBatchSize {
			break
		}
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
		rows, qErr := s.readDB.Query(`
			SELECT id, from_address, subject, text_body, html_body, otp_ttl_sec, otp_platform
			FROM messages
			WHERE id > ? AND is_deleted = 0 AND direction != 'outbound'
			  AND (otp_code != '' OR verify_url != '')
			ORDER BY id ASC
			LIMIT ?
		`, lastID, otpBackfillBatchSize)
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
		if count < otpBackfillBatchSize {
			break
		}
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

// dedupeRewrittenOutboundDuplicates 在持 writeMu 锁的启动迁移期清理存量重复的未绑定本地出站记录：
// 当邮局服务端（如腾讯企业邮）改写客户端 Message-ID 为 "<HEX>+<orig>" 且已同步回具备真实 remote_uid > 0 的远端已发送记录时，
// 将本地临时记录独有的星标、线程头或附件无损合并进远端记录并移除冗余本地行。
func (s *Store) dedupeRewrittenOutboundDuplicates() error {
	rows, err := s.writeDB.Query(`
		SELECT id, account_id, message_id, is_starred, has_attachments, cc_address, reply_to, in_reply_to, references_header
		FROM messages
		WHERE direction = 'outbound'
		  AND uid < 0
		  AND remote_uid <= 0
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
