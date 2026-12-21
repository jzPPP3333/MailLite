package store

import (
	"database/sql"
	"errors"
	"fmt"
	netmail "net/mail"
	"strings"
	"time"
)

// AccountIdentity 表示某邮箱账号下可用的发件身份（主号别名 / 自定义发件地址）
type AccountIdentity struct {
	ID          int64     `json:"id"`
	AccountID   int64     `json:"account_id"`
	Email       string    `json:"email"`
	DisplayName string    `json:"display_name"`
	ReplyTo     string    `json:"reply_to"`
	Signature   string    `json:"signature"`
	IsDefault   bool      `json:"is_default"`
	SortOrder   int       `json:"sort_order"`
	CreatedAt   time.Time `json:"created_at"`
}

// AccountIdentityInput 创建或更新发件身份参数
type AccountIdentityInput struct {
	Email       string `json:"email"`
	DisplayName string `json:"display_name"`
	ReplyTo     string `json:"reply_to"`
	Signature   string `json:"signature"`
	IsDefault   bool   `json:"is_default"`
	SortOrder   *int   `json:"sort_order,omitempty"`
}

func normalizeIdentityEmail(raw string) (string, error) {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || strings.ContainsAny(s, "\r\n") {
		return "", errors.New("请输入有效的发件邮箱地址")
	}
	addr, err := netmail.ParseAddress(s)
	if err != nil || !strings.EqualFold(addr.Address, s) || !strings.Contains(addr.Address, "@") {
		return "", fmt.Errorf("发件邮箱地址格式无效: %q", strings.TrimSpace(raw))
	}
	return s, nil
}

func normalizeIdentityReplyTo(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	return normalizeIdentityEmail(s)
}

func scanAccountIdentity(r rowScanner) (*AccountIdentity, error) {
	var it AccountIdentity
	var isDefault int
	var createdAt any
	if err := r.Scan(&it.ID, &it.AccountID, &it.Email, &it.DisplayName, &it.ReplyTo, &it.Signature, &isDefault, &it.SortOrder, &createdAt); err != nil {
		if err == sql.ErrNoRows {
			return nil, errors.New("未找到该发件身份")
		}
		return nil, err
	}
	it.IsDefault = isDefault != 0
	if t, ok := createdAt.(time.Time); ok {
		it.CreatedAt = t
	} else if s, ok := createdAt.(string); ok {
		if t, pErr := time.Parse("2006-01-02 15:04:05", s); pErr == nil {
			it.CreatedAt = t
		}
	}
	return &it, nil
}

// ListAccountIdentities 查询指定账号下的全部发件身份
func (s *Store) ListAccountIdentities(accountID int64) ([]AccountIdentity, error) {
	rows, err := s.readDB.Query(`
		SELECT id, account_id, email, display_name, reply_to, signature, is_default, sort_order, created_at
		FROM account_identities
		WHERE account_id = ?
		ORDER BY sort_order ASC, id ASC
	`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]AccountIdentity, 0)
	for rows.Next() {
		it, err := scanAccountIdentity(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *it)
	}
	return list, rows.Err()
}

func (s *Store) listAllAccountIdentities() (map[int64][]AccountIdentity, error) {
	rows, err := s.readDB.Query(`
		SELECT id, account_id, email, display_name, reply_to, signature, is_default, sort_order, created_at
		FROM account_identities
		ORDER BY account_id ASC, sort_order ASC, id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[int64][]AccountIdentity)
	for rows.Next() {
		it, err := scanAccountIdentity(rows)
		if err != nil {
			return nil, err
		}
		out[it.AccountID] = append(out[it.AccountID], *it)
	}
	return out, rows.Err()
}

// GetAccountIdentity 查询账号下的单个发件身份
func (s *Store) GetAccountIdentity(accountID, identityID int64) (*AccountIdentity, error) {
	row := s.readDB.QueryRow(`
		SELECT id, account_id, email, display_name, reply_to, signature, is_default, sort_order, created_at
		FROM account_identities
		WHERE account_id = ? AND id = ?
	`, accountID, identityID)
	return scanAccountIdentity(row)
}

// CreateAccountIdentity 新增账号发件身份（is_default 时自动清除同账号其他默认标记）
func (s *Store) CreateAccountIdentity(accountID int64, in AccountIdentityInput) (*AccountIdentity, error) {
	if accountID <= 0 {
		return nil, errors.New("无效的账号 ID")
	}
	email, err := normalizeIdentityEmail(in.Email)
	if err != nil {
		return nil, err
	}
	replyTo, err := normalizeIdentityReplyTo(in.ReplyTo)
	if err != nil {
		return nil, fmt.Errorf("Reply-To 无效: %w", err)
	}
	if _, err := s.GetAccount(accountID); err != nil {
		return nil, errors.New("未找到该邮箱账号")
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	sortOrder := 0
	if in.SortOrder != nil {
		sortOrder = *in.SortOrder
	} else {
		_ = tx.QueryRow(`SELECT COALESCE(MAX(sort_order), 0) + 1 FROM account_identities WHERE account_id = ?`, accountID).Scan(&sortOrder)
	}
	if in.IsDefault {
		if _, err := tx.Exec(`UPDATE account_identities SET is_default = 0 WHERE account_id = ?`, accountID); err != nil {
			return nil, err
		}
	}
	res, err := tx.Exec(`
		INSERT INTO account_identities (account_id, email, display_name, reply_to, signature, is_default, sort_order, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`, accountID, email, strings.TrimSpace(in.DisplayName), replyTo, in.Signature, boolToInt(in.IsDefault), sortOrder, time.Now().UTC())
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			return nil, fmt.Errorf("该发件身份 %s 已存在", email)
		}
		return nil, fmt.Errorf("保存发件身份失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return s.GetAccountIdentity(accountID, id)
}

// UpdateAccountIdentity 更新账号发件身份
func (s *Store) UpdateAccountIdentity(accountID, identityID int64, in AccountIdentityInput) (*AccountIdentity, error) {
	email, err := normalizeIdentityEmail(in.Email)
	if err != nil {
		return nil, err
	}
	replyTo, err := normalizeIdentityReplyTo(in.ReplyTo)
	if err != nil {
		return nil, fmt.Errorf("Reply-To 无效: %w", err)
	}
	existing, err := s.GetAccountIdentity(accountID, identityID)
	if err != nil {
		return nil, err
	}
	sortOrder := existing.SortOrder
	if in.SortOrder != nil {
		sortOrder = *in.SortOrder
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if in.IsDefault {
		if _, err := tx.Exec(`UPDATE account_identities SET is_default = 0 WHERE account_id = ?`, accountID); err != nil {
			return nil, err
		}
	}
	if _, err := tx.Exec(`
		UPDATE account_identities
		SET email = ?, display_name = ?, reply_to = ?, signature = ?, is_default = ?, sort_order = ?
		WHERE id = ? AND account_id = ?
	`, email, strings.TrimSpace(in.DisplayName), replyTo, in.Signature, boolToInt(in.IsDefault), sortOrder, identityID, accountID); err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			return nil, fmt.Errorf("该发件身份 %s 已存在", email)
		}
		return nil, fmt.Errorf("更新发件身份失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetAccountIdentity(accountID, identityID)
}

// DeleteAccountIdentity 删除账号发件身份
func (s *Store) DeleteAccountIdentity(accountID, identityID int64) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.writeDB.Exec(`DELETE FROM account_identities WHERE id = ? AND account_id = ?`, identityID, accountID)
	if err != nil {
		return fmt.Errorf("删除发件身份失败: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return errors.New("未找到该发件身份")
	}
	return nil
}

// ListOwnedAddressesAndCatchalls 聚合本机全部自有邮箱（账号主邮箱 + 全部 identities 别名）及 Catch-All 域名
func (s *Store) ListOwnedAddressesAndCatchalls() (emails map[string]struct{}, catchallDomains map[string]struct{}, err error) {
	emails = make(map[string]struct{})
	catchallDomains = make(map[string]struct{})
	rows, err := s.readDB.Query(`SELECT email, catchall_domain FROM accounts`)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var email, catchall string
		if scanErr := rows.Scan(&email, &catchall); scanErr != nil {
			_ = rows.Close()
			return nil, nil, scanErr
		}
		if e := strings.ToLower(strings.TrimSpace(email)); e != "" {
			emails[e] = struct{}{}
		}
		if d := normalizeCatchallDomain(catchall); d != "" {
			catchallDomains[d] = struct{}{}
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, nil, err
	}
	_ = rows.Close()

	idRows, err := s.readDB.Query(`SELECT email FROM account_identities`)
	if err != nil {
		return nil, nil, err
	}
	defer idRows.Close()
	for idRows.Next() {
		var email string
		if scanErr := idRows.Scan(&email); scanErr != nil {
			return nil, nil, scanErr
		}
		if e := strings.ToLower(strings.TrimSpace(email)); e != "" {
			emails[e] = struct{}{}
		}
	}
	return emails, catchallDomains, idRows.Err()
}
