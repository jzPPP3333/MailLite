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
	maxSavedSearches    = 100
	maxSavedSearchName  = 64
	maxSavedSearchQuery = 512
)

// ErrSavedSearchNotFound 表示目标已保存搜索不存在。
var ErrSavedSearchNotFound = errors.New("已保存搜索不存在")

// SavedSearch 表示一条持久化的搜索条件（关键词、账号范围与视图过滤）。
type SavedSearch struct {
	ID        int64     `json:"id"`
	Name      string    `json:"name"`
	Query     string    `json:"query"`
	AccountID int64     `json:"account_id"`
	Filter    string    `json:"filter"`
	Pinned    bool      `json:"pinned"`
	SortOrder int       `json:"sort_order"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// SavedSearchInput 是创建或更新已保存搜索的输入参数。
type SavedSearchInput struct {
	Name      string `json:"name"`
	Query     string `json:"query"`
	AccountID int64  `json:"account_id"`
	Filter    string `json:"filter"`
	Pinned    bool   `json:"pinned"`
	SortOrder int    `json:"sort_order"`
}

func normalizeSavedSearchInput(in SavedSearchInput) (SavedSearchInput, error) {
	in.Name = strings.TrimSpace(in.Name)
	in.Query = strings.TrimSpace(in.Query)
	in.Filter = strings.ToLower(strings.TrimSpace(in.Filter))
	if in.Filter == "" {
		in.Filter = "all"
	}
	if nameLen := utf8.RuneCountInString(in.Name); nameLen < 1 || nameLen > maxSavedSearchName {
		return in, fmt.Errorf("已保存搜索名称长度需为 1-%d 个字符", maxSavedSearchName)
	}
	if queryLen := utf8.RuneCountInString(in.Query); queryLen < 1 || queryLen > maxSavedSearchQuery {
		return in, fmt.Errorf("已保存搜索关键词长度需为 1-%d 个字符", maxSavedSearchQuery)
	}
	if in.AccountID < 0 {
		return in, errors.New("无效的账号 ID")
	}
	if in.SortOrder < 0 {
		in.SortOrder = 0
	}
	return in, nil
}

func scanSavedSearch(scanner interface{ Scan(dest ...any) error }) (SavedSearch, error) {
	var item SavedSearch
	var pinned int
	if err := scanner.Scan(
		&item.ID,
		&item.Name,
		&item.Query,
		&item.AccountID,
		&item.Filter,
		&pinned,
		&item.SortOrder,
		&item.CreatedAt,
		&item.UpdatedAt,
	); err != nil {
		return SavedSearch{}, err
	}
	item.Pinned = pinned != 0
	return item, nil
}

// ListSavedSearches 按置顶优先、自定义顺序与主键返回全部已保存搜索。
func (s *Store) ListSavedSearches() ([]SavedSearch, error) {
	rows, err := s.readDB.Query(`
		SELECT id, name, query, account_id, filter, pinned, sort_order, created_at, updated_at
		FROM saved_searches
		ORDER BY pinned DESC, sort_order ASC, id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]SavedSearch, 0)
	for rows.Next() {
		item, scanErr := scanSavedSearch(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

// CreateSavedSearch 校验并新增一条已保存搜索（全库最多 100 条）。
func (s *Store) CreateSavedSearch(in SavedSearchInput) (*SavedSearch, error) {
	normalized, err := normalizeSavedSearchInput(in)
	if err != nil {
		return nil, err
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	var count int
	if err := s.writeDB.QueryRow(`SELECT COUNT(*) FROM saved_searches`).Scan(&count); err != nil {
		return nil, err
	}
	if count >= maxSavedSearches {
		return nil, fmt.Errorf("最多保存 %d 条搜索条件", maxSavedSearches)
	}

	now := time.Now().UTC()
	res, err := s.writeDB.Exec(`
		INSERT INTO saved_searches(name, query, account_id, filter, pinned, sort_order, created_at, updated_at)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?)
	`, normalized.Name, normalized.Query, normalized.AccountID, normalized.Filter, boolToInt(normalized.Pinned), normalized.SortOrder, now, now)
	if err != nil {
		return nil, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	return &SavedSearch{
		ID:        id,
		Name:      normalized.Name,
		Query:     normalized.Query,
		AccountID: normalized.AccountID,
		Filter:    normalized.Filter,
		Pinned:    normalized.Pinned,
		SortOrder: normalized.SortOrder,
		CreatedAt: now,
		UpdatedAt: now,
	}, nil
}

// UpdateSavedSearch 校验并更新指定已保存搜索。
func (s *Store) UpdateSavedSearch(id int64, in SavedSearchInput) (*SavedSearch, error) {
	if id <= 0 {
		return nil, ErrSavedSearchNotFound
	}
	normalized, err := normalizeSavedSearchInput(in)
	if err != nil {
		return nil, err
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	now := time.Now().UTC()
	res, err := s.writeDB.Exec(`
		UPDATE saved_searches
		SET name = ?, query = ?, account_id = ?, filter = ?, pinned = ?, sort_order = ?, updated_at = ?
		WHERE id = ?
	`, normalized.Name, normalized.Query, normalized.AccountID, normalized.Filter, boolToInt(normalized.Pinned), normalized.SortOrder, now, id)
	if err != nil {
		return nil, err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return nil, err
	}
	if affected == 0 {
		return nil, ErrSavedSearchNotFound
	}

	item, err := scanSavedSearch(s.writeDB.QueryRow(`
		SELECT id, name, query, account_id, filter, pinned, sort_order, created_at, updated_at
		FROM saved_searches
		WHERE id = ?
	`, id))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrSavedSearchNotFound
		}
		return nil, err
	}
	return &item, nil
}

// DeleteSavedSearch 删除指定已保存搜索。
func (s *Store) DeleteSavedSearch(id int64) error {
	if id <= 0 {
		return ErrSavedSearchNotFound
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.writeDB.Exec(`DELETE FROM saved_searches WHERE id = ?`, id)
	if err != nil {
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrSavedSearchNotFound
	}
	return nil
}