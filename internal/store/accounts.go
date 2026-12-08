package store

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/httputil"
)

const FullSyncFetchLimit = -1

func normalizeInitialFetchLimit(v int, defaultVal int) int {
	if v < 0 {
		return FullSyncFetchLimit
	}
	if v == 0 {
		return defaultVal
	}
	return v
}

func validateAndNormalizeAccountProxy(rawMode, defaultMode, rawCustomProxy string) (string, string, error) {
	proxyMode := strings.ToLower(strings.TrimSpace(rawMode))
	if proxyMode == "" {
		proxyMode = strings.ToLower(strings.TrimSpace(defaultMode))
		if proxyMode == "" {
			proxyMode = "auto_proxy"
		}
	}
	switch proxyMode {
	case "auto_proxy", "direct", "custom":
	default:
		return "", "", fmt.Errorf("不支持的代理模式 %q（仅支持 auto_proxy / direct / custom）", rawMode)
	}

	trimmedCustom := strings.TrimSpace(rawCustomProxy)
	if proxyMode == "custom" && trimmedCustom == "" {
		return "", "", errors.New("单独指定代理模式下必须填写自定义代理地址")
	}

	normalizedCustom := ""
	if trimmedCustom != "" {
		var err error
		normalizedCustom, err = httputil.ValidateProxyURL(trimmedCustom)
		if err != nil {
			return "", "", err
		}
	}
	return proxyMode, normalizedCustom, nil
}

// Account 表示单个邮箱账号元数据及运行期统计（密码全程脱敏）
type Account struct {
	ID                int64      `json:"id"`
	Email             string     `json:"email"`
	DisplayName       string     `json:"display_name"`
	Provider          string     `json:"provider"`
	IMAPHost          string     `json:"imap_host"`
	IMAPPort          int        `json:"imap_port"`
	SMTPHost          string     `json:"smtp_host"`
	SMTPPort          int        `json:"smtp_port"`
	EncryptedPassword string     `json:"-"`
	ProxyMode         string     `json:"proxy_mode"`
	CustomProxy       string     `json:"custom_proxy"`
	InitialFetchLimit int        `json:"initial_fetch_limit"`
	FullSyncDone      bool       `json:"full_sync_done"`
	SortOrder         int        `json:"sort_order"`
	Enabled           bool       `json:"enabled"`
	UIDValidity       uint32     `json:"uid_validity"`
	LastSyncedUID     uint32     `json:"last_synced_uid"`
	Status            string     `json:"status"`
	LastError         string     `json:"last_error"`
	LastSyncAt        *time.Time `json:"last_sync_at"`
	CreatedAt         time.Time  `json:"created_at"`
	UnreadCount       int        `json:"unread_count"`
	TotalCount        int        `json:"total_count"`
	HasPassword       bool       `json:"has_password"`
	SyncingFull       bool       `json:"syncing_full,omitempty"`
	SyncQueued        bool       `json:"sync_queued,omitempty"`
	SyncSynced        int        `json:"sync_synced,omitempty"`
	SyncTotal         int        `json:"sync_total,omitempty"`
}

// AccountInput 创建或更新账号参数
type AccountInput struct {
	Email             string `json:"email"`
	DisplayName       string `json:"display_name"`
	Provider          string `json:"provider"`
	IMAPHost          string `json:"imap_host"`
	IMAPPort          int    `json:"imap_port"`
	SMTPHost          string `json:"smtp_host"`
	SMTPPort          int    `json:"smtp_port"`
	Password          string `json:"password"`
	ProxyMode         string `json:"proxy_mode"`
	CustomProxy       string `json:"custom_proxy"`
	InitialFetchLimit int    `json:"initial_fetch_limit"`
	Enabled           *bool  `json:"enabled"`
}

// CreateAccount 新增加密存储的邮箱账号
func (s *Store) CreateAccount(in AccountInput) (*Account, error) {
	email := strings.ToLower(strings.TrimSpace(in.Email))
	if email == "" || !strings.Contains(email, "@") {
		return nil, errors.New("请输入有效的邮箱地址")
	}
	secret := crypto.NormalizeSecret(in.Provider, in.Password)
	if secret == "" {
		return nil, errors.New("请输入应用专用密码或客户端授权码")
	}
	encrypted, err := s.vault.Encrypt(secret)
	if err != nil {
		return nil, err
	}
	if in.IMAPPort <= 0 {
		in.IMAPPort = 993
	}
	smtpHost := strings.TrimSpace(in.SMTPHost)
	smtpPort := in.SMTPPort
	if smtpPort < 0 {
		smtpPort = 0
	}
	in.InitialFetchLimit = normalizeInitialFetchLimit(in.InitialFetchLimit, 50)
	proxyMode, customProxy, err := validateAndNormalizeAccountProxy(in.ProxyMode, "auto_proxy", in.CustomProxy)
	if err != nil {
		return nil, err
	}
	enabled := 1
	if in.Enabled != nil && !*in.Enabled {
		enabled = 0
	}
	status := "idle"
	if enabled == 0 {
		status = "disabled"
	}

	s.writeMu.Lock()
	var nextSortOrder int
	_ = s.writeDB.QueryRow(`SELECT COALESCE(MAX(sort_order), 0) + 1 FROM accounts`).Scan(&nextSortOrder)
	if nextSortOrder <= 0 {
		nextSortOrder = 1
	}
	res, err := s.writeDB.Exec(`
		INSERT INTO accounts (
			email, display_name, provider, imap_host, imap_port, smtp_host, smtp_port,
			encrypted_password, proxy_mode, custom_proxy, initial_fetch_limit,
			sort_order, enabled, status, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		email,
		strings.TrimSpace(in.DisplayName),
		strings.ToLower(strings.TrimSpace(in.Provider)),
		strings.TrimSpace(in.IMAPHost),
		in.IMAPPort,
		smtpHost,
		smtpPort,
		encrypted,
		proxyMode,
		customProxy,
		in.InitialFetchLimit,
		nextSortOrder,
		enabled,
		status,
		time.Now().UTC(),
	)
	s.writeMu.Unlock()
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			return nil, fmt.Errorf("邮箱账号 %s 已存在", email)
		}
		return nil, fmt.Errorf("保存邮箱账号失败: %w", err)
	}
	id, _ := res.LastInsertId()
	return s.GetAccount(id)
}

// UpdateAccount 更新账号信息（若 Password 为空则保留原加密密码）
func (s *Store) UpdateAccount(id int64, in AccountInput) (*Account, error) {
	existing, err := s.GetAccount(id)
	if err != nil {
		return nil, err
	}

	encrypted := existing.EncryptedPassword
	if strings.TrimSpace(in.Password) != "" {
		provider := in.Provider
		if provider == "" {
			provider = existing.Provider
		}
		secret := crypto.NormalizeSecret(provider, in.Password)
		encrypted, err = s.vault.Encrypt(secret)
		if err != nil {
			return nil, err
		}
	}

	email := strings.ToLower(strings.TrimSpace(in.Email))
	if email == "" {
		email = existing.Email
	}
	host := strings.TrimSpace(in.IMAPHost)
	if host == "" {
		host = existing.IMAPHost
	}
	port := in.IMAPPort
	if port <= 0 {
		port = existing.IMAPPort
	}
	smtpHost := strings.TrimSpace(in.SMTPHost)
	smtpPort := in.SMTPPort
	if smtpPort < 0 {
		smtpPort = 0
	}
	provider := strings.ToLower(strings.TrimSpace(in.Provider))
	if provider == "" {
		provider = existing.Provider
	}
	rawCustomProxy := strings.TrimSpace(in.CustomProxy)
	if strings.TrimSpace(in.ProxyMode) == "" && rawCustomProxy == "" && strings.EqualFold(strings.TrimSpace(existing.ProxyMode), "custom") {
		rawCustomProxy = strings.TrimSpace(existing.CustomProxy)
	}
	proxyMode, customProxy, err := validateAndNormalizeAccountProxy(in.ProxyMode, existing.ProxyMode, rawCustomProxy)
	if err != nil {
		return nil, err
	}
	fetchLimit := normalizeInitialFetchLimit(in.InitialFetchLimit, existing.InitialFetchLimit)
	fullSyncDoneInt := boolToInt(existing.FullSyncDone)
	if fetchLimit != FullSyncFetchLimit {
		fullSyncDoneInt = 0
	} else if existing.InitialFetchLimit != FullSyncFetchLimit {
		fullSyncDoneInt = 0
	}
	enabledBool := existing.Enabled
	if in.Enabled != nil {
		enabledBool = *in.Enabled
	}
	passwordChanged := strings.TrimSpace(in.Password) != ""
	connChanged := passwordChanged ||
		email != existing.Email ||
		provider != existing.Provider ||
		host != existing.IMAPHost ||
		port != existing.IMAPPort ||
		proxyMode != existing.ProxyMode ||
		customProxy != existing.CustomProxy

	enabledInt := 0
	status := "disabled"
	lastError := ""
	if enabledBool {
		enabledInt = 1
		status = existing.Status
		lastError = existing.LastError
		if status == "disabled" || status == "error" || connChanged {
			status = "idle"
			lastError = ""
		}
	}

	s.writeMu.Lock()
	_, err = s.writeDB.Exec(`
		UPDATE accounts SET
			email = ?, display_name = ?, provider = ?, imap_host = ?, imap_port = ?,
			smtp_host = ?, smtp_port = ?,
			encrypted_password = ?, proxy_mode = ?, custom_proxy = ?,
			initial_fetch_limit = ?, full_sync_done = ?, enabled = ?, status = ?, last_error = ?
		WHERE id = ?
	`,
		email,
		strings.TrimSpace(in.DisplayName),
		provider,
		host,
		port,
		smtpHost,
		smtpPort,
		encrypted,
		proxyMode,
		customProxy,
		fetchLimit,
		fullSyncDoneInt,
		enabledInt,
		status,
		lastError,
		id,
	)
	if err == nil && fullSyncDoneInt == 0 {
		_, _ = s.writeDB.Exec(`UPDATE account_folder_cursors SET full_sync_done = 0 WHERE account_id = ?`, id)
	}
	s.writeMu.Unlock()
	if err != nil {
		return nil, fmt.Errorf("更新邮箱账号失败: %w", err)
	}
	return s.GetAccount(id)
}

// DeleteAccount 删除邮箱账号及级联关联的邮件和附件记录，返回待清理的本地附件路径列表
func (s *Store) DeleteAccount(id int64) ([]string, error) {
	rows, err := s.readDB.Query(`
		SELECT a.local_path FROM attachments a
		JOIN messages m ON m.id = a.message_id
		WHERE m.account_id = ? AND a.local_path != ''
	`, id)
	var paths []string
	if err == nil {
		for rows.Next() {
			var p string
			if scanErr := rows.Scan(&p); scanErr == nil && p != "" {
				paths = append(paths, p)
			}
		}
		_ = rows.Close()
	}

	s.writeMu.Lock()
	_, err = s.writeDB.Exec(`DELETE FROM accounts WHERE id = ?`, id)
	s.writeMu.Unlock()
	if err != nil {
		return nil, fmt.Errorf("删除账号失败: %w", err)
	}
	return paths, nil
}

// GetAccount 查询单个邮箱账号及主收件箱未读统计（排除垃圾箱与已发送）
func (s *Store) GetAccount(id int64) (*Account, error) {
	inboxCond := sqlInboxCondition("m")
	query := fmt.Sprintf(`
		SELECT
			a.id, a.email, a.display_name, a.provider, a.imap_host, a.imap_port, a.smtp_host, a.smtp_port,
			a.encrypted_password, a.proxy_mode, a.custom_proxy, a.initial_fetch_limit, a.full_sync_done,
			a.sort_order, a.enabled, a.uid_validity, a.last_synced_uid, a.status, a.last_error,
			a.last_sync_at, a.created_at,
			COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.is_deleted = 0 AND m.is_read = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0) AS unread_count,
			COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.is_deleted = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0) AS total_count
		FROM accounts a
		LEFT JOIN messages m ON m.account_id = a.id
		WHERE a.id = ?
		GROUP BY a.id
	`, inboxCond)
	row := s.readDB.QueryRow(query, id)
	return scanAccount(row)
}

// ListAccounts 查询所有邮箱账号及各自的主收件箱未读/总数统计（按用户自定义 sort_order 升序返回）
func (s *Store) ListAccounts() ([]Account, error) {
	inboxCond := sqlInboxCondition("m")
	query := fmt.Sprintf(`
		SELECT
			a.id, a.email, a.display_name, a.provider, a.imap_host, a.imap_port, a.smtp_host, a.smtp_port,
			a.encrypted_password, a.proxy_mode, a.custom_proxy, a.initial_fetch_limit, a.full_sync_done,
			a.sort_order, a.enabled, a.uid_validity, a.last_synced_uid, a.status, a.last_error,
			a.last_sync_at, a.created_at,
			COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.is_deleted = 0 AND m.is_read = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0) AS unread_count,
			COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.is_deleted = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0) AS total_count
		FROM accounts a
		LEFT JOIN messages m ON m.account_id = a.id
		GROUP BY a.id
		ORDER BY a.sort_order ASC, a.id ASC
	`, inboxCond)
	rows, err := s.readDB.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var list []Account
	for rows.Next() {
		acc, err := scanAccount(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *acc)
	}
	return list, rows.Err()
}

// ReorderAccounts 按传入的账号 ID 顺序原子重排邮箱列表，未包含的存量账号按原相对顺序追加至末尾
func (s *Store) ReorderAccounts(orderedIDs []int64) ([]Account, error) {
	err := func() error {
		s.writeMu.Lock()
		defer s.writeMu.Unlock()

		rows, err := s.writeDB.Query(`SELECT id FROM accounts ORDER BY sort_order ASC, id ASC`)
		if err != nil {
			return fmt.Errorf("查询存量账号顺序失败: %w", err)
		}
		var existingOrder []int64
		existingSet := make(map[int64]bool)
		for rows.Next() {
			var id int64
			if scanErr := rows.Scan(&id); scanErr == nil && id > 0 {
				existingOrder = append(existingOrder, id)
				existingSet[id] = true
			}
		}
		_ = rows.Close()
		if err := rows.Err(); err != nil {
			return fmt.Errorf("读取存量账号顺序失败: %w", err)
		}
		if len(existingOrder) == 0 {
			return nil
		}

		finalIDs := make([]int64, 0, len(existingOrder))
		seen := make(map[int64]bool, len(existingOrder))
		for _, id := range orderedIDs {
			if id > 0 && existingSet[id] && !seen[id] {
				seen[id] = true
				finalIDs = append(finalIDs, id)
			}
		}
		for _, id := range existingOrder {
			if !seen[id] {
				seen[id] = true
				finalIDs = append(finalIDs, id)
			}
		}

		tx, err := s.writeDB.Begin()
		if err != nil {
			return fmt.Errorf("开启排序事务失败: %w", err)
		}
		stmt, err := tx.Prepare(`UPDATE accounts SET sort_order = ? WHERE id = ?`)
		if err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("准备排序更新语句失败: %w", err)
		}
		for idx, id := range finalIDs {
			if _, execErr := stmt.Exec(idx+1, id); execErr != nil {
				_ = stmt.Close()
				_ = tx.Rollback()
				return fmt.Errorf("更新账号排序失败: %w", execErr)
			}
		}
		_ = stmt.Close()
		if err := tx.Commit(); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("提交账号排序失败: %w", err)
		}
		return nil
	}()
	if err != nil {
		return nil, err
	}
	return s.ListAccounts()
}

// DecryptAccountPassword 仅供后台 IMAP Worker 在内存中解密密码建立连接，禁止对外输出
func (s *Store) DecryptAccountPassword(acc *Account) (string, error) {
	return s.vault.Decrypt(acc.EncryptedPassword)
}

// UpdateAccountStatus 更新账号运行期状态与最近错误信息
func (s *Store) UpdateAccountStatus(id int64, status, lastErr string, synced bool) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	if synced {
		now := time.Now().UTC()
		_, err := s.writeDB.Exec(`
			UPDATE accounts SET status = ?, last_error = ?, last_sync_at = ? WHERE id = ?
		`, status, lastErr, now, id)
		return err
	}
	_, err := s.writeDB.Exec(`
		UPDATE accounts SET status = ?, last_error = ? WHERE id = ?
	`, status, lastErr, id)
	return err
}

// UpdateAccountCursor 更新 IMAP 文件夹 UIDVALIDITY 与最高已同步 UID
func (s *Store) UpdateAccountCursor(id int64, uidValidity, lastUID uint32) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	now := time.Now().UTC()
	_, err := s.writeDB.Exec(`
		UPDATE accounts
		SET uid_validity = ?, last_synced_uid = ?, last_sync_at = ?
		WHERE id = ?
	`, uidValidity, lastUID, now, id)
	return err
}

// RequestAccountFullSync 标记指定邮箱进入全量历史邮件回填模式（持久化支持断网与重启断点续传）
func (s *Store) RequestAccountFullSync(id int64) (*Account, error) {
	if _, err := s.GetAccount(id); err != nil {
		return nil, err
	}
	s.writeMu.Lock()
	_, err := s.writeDB.Exec(`
		UPDATE accounts
		SET initial_fetch_limit = ?, full_sync_done = 0
		WHERE id = ?
	`, FullSyncFetchLimit, id)
	if err == nil {
		_, _ = s.writeDB.Exec(`UPDATE account_folder_cursors SET full_sync_done = 0 WHERE account_id = ?`, id)
	}
	s.writeMu.Unlock()
	if err != nil {
		return nil, fmt.Errorf("标记全量同步失败: %w", err)
	}
	return s.GetAccount(id)
}

// SetAccountFullSyncDone 更新指定邮箱是否已完成全量历史收件箱回填
func (s *Store) SetAccountFullSyncDone(id int64, done bool) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	_, err := s.writeDB.Exec(`UPDATE accounts SET full_sync_done = ? WHERE id = ?`, boolToInt(done), id)
	return err
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanAccount(r rowScanner) (*Account, error) {
	var a Account
	var fullSyncDone, enabled int
	var uidValidity, lastUID int64
	var lastSync sql.NullTime

	err := r.Scan(
		&a.ID, &a.Email, &a.DisplayName, &a.Provider, &a.IMAPHost, &a.IMAPPort, &a.SMTPHost, &a.SMTPPort,
		&a.EncryptedPassword, &a.ProxyMode, &a.CustomProxy, &a.InitialFetchLimit, &fullSyncDone,
		&a.SortOrder, &enabled, &uidValidity, &lastUID, &a.Status, &a.LastError,
		&lastSync, &a.CreatedAt, &a.UnreadCount, &a.TotalCount,
	)
	if err == sql.ErrNoRows {
		return nil, errors.New("未找到该邮箱账号")
	}
	if err != nil {
		return nil, err
	}
	a.FullSyncDone = fullSyncDone != 0
	a.Enabled = enabled != 0
	a.UIDValidity = uint32(uidValidity)
	a.LastSyncedUID = uint32(lastUID)
	a.HasPassword = a.EncryptedPassword != ""
	if lastSync.Valid {
		t := lastSync.Time
		a.LastSyncAt = &t
	}
	return &a, nil
}
