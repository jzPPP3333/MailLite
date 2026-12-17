package store

import (
	"errors"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// TGCustomFolder 表示用户自建的 Telegram 风格会话标签文件夹（支持指定联系人、整箱收件邮箱与发件域名后缀/通配规则）
type TGCustomFolder struct {
	ID          int64    `json:"id"`
	Name        string   `json:"name"`
	Icon        string   `json:"icon"`
	Color       string   `json:"color"`
	SortOrder   int      `json:"sort_order"`
	SenderKeys  []string `json:"sender_keys"`
	AccountIDs  []int64  `json:"account_ids"`
	Patterns    []string `json:"patterns"`
	ThreadCount int      `json:"thread_count"`
	UnreadCount int      `json:"unread_count"`
}

// TGCustomFolderInput 创建或更新自定义文件夹的输入参数
type TGCustomFolderInput struct {
	Name       string   `json:"name"`
	Icon       string   `json:"icon"`
	Color      string   `json:"color"`
	SenderKeys []string `json:"sender_keys"`
	AccountIDs []int64  `json:"account_ids"`
	Patterns   []string `json:"patterns"`
}

var validFolderIcons = map[string]bool{
	"folder":    true,
	"briefcase": true,
	"receipt":   true,
	"code":      true,
	"key":       true,
	"star":      true,
	"users":     true,
	"flame":     true,
}

var validFolderColors = map[string]bool{
	"blue":    true,
	"emerald": true,
	"amber":   true,
	"violet":  true,
	"rose":    true,
	"cyan":    true,
}

func parseAccountIDsCSV(csv string) []int64 {
	if strings.TrimSpace(csv) == "" {
		return nil
	}
	parts := strings.Split(csv, ",")
	out := make([]int64, 0, len(parts))
	for _, p := range parts {
		if id, err := strconv.ParseInt(strings.TrimSpace(p), 10, 64); err == nil && id > 0 {
			out = append(out, id)
		}
	}
	return out
}

// folderRuleSnapshot 统一承载自定义文件夹元数据、预去重规则列表与高速哈希索引
type folderRuleSnapshot struct {
	folder   TGCustomFolder
	senders  map[string]bool
	accounts map[int64]bool
}

func (f *folderRuleSnapshot) matches(skNorm, peerAddr string, accIDs []int64) bool {
	if f.senders[skNorm] {
		return true
	}
	for _, aid := range accIDs {
		if f.accounts[aid] {
			return true
		}
	}
	if len(f.folder.Patterns) > 0 {
		if MatchAnyFolderPattern(f.folder.Patterns, skNorm) {
			return true
		}
		if peerAddr != "" && !strings.EqualFold(peerAddr, skNorm) && MatchAnyFolderPattern(f.folder.Patterns, peerAddr) {
			return true
		}
	}
	return false
}

func exportCustomFoldersFromSnapshots(snaps []folderRuleSnapshot) []TGCustomFolder {
	if len(snaps) == 0 {
		return []TGCustomFolder{}
	}
	out := make([]TGCustomFolder, len(snaps))
	for i := range snaps {
		out[i] = snaps[i].folder
	}
	return out
}

// loadOrderedFolderRuleSnapshots 按用户自定义排序（sort_order ASC, id ASC）一次性加载全部文件夹元数据与匹配规则快照
func (s *Store) loadOrderedFolderRuleSnapshots() ([]folderRuleSnapshot, map[int64]bool, error) {
	rows, err := s.readDB.Query(`
		SELECT id, name, icon, color, sort_order
		FROM tg_folders
		ORDER BY sort_order ASC, id ASC
	`)
	if err != nil {
		return nil, map[int64]bool{}, err
	}
	defer rows.Close()

	snaps := make([]folderRuleSnapshot, 0)
	existsMap := make(map[int64]bool)
	idxByID := make(map[int64]int)
	for rows.Next() {
		var f TGCustomFolder
		if scanErr := rows.Scan(&f.ID, &f.Name, &f.Icon, &f.Color, &f.SortOrder); scanErr != nil {
			return nil, existsMap, scanErr
		}
		if f.ID <= 0 {
			continue
		}
		f.SenderKeys = []string{}
		f.AccountIDs = []int64{}
		f.Patterns = []string{}
		existsMap[f.ID] = true
		idxByID[f.ID] = len(snaps)
		snaps = append(snaps, folderRuleSnapshot{
			folder:   f,
			senders:  make(map[string]bool),
			accounts: make(map[int64]bool),
		})
	}
	if err := rows.Err(); err != nil || len(snaps) == 0 {
		return snaps, existsMap, err
	}

	sRows, sErr := s.readDB.Query(`SELECT folder_id, sender_key FROM tg_folder_senders ORDER BY sender_key ASC`)
	if sErr == nil {
		for sRows.Next() {
			var fid int64
			var sk string
			if sRows.Scan(&fid, &sk) == nil {
				if idx, ok := idxByID[fid]; ok {
					clean := strings.ToLower(strings.TrimSpace(sk))
					if clean != "" && !snaps[idx].senders[clean] {
						snaps[idx].senders[clean] = true
						snaps[idx].folder.SenderKeys = append(snaps[idx].folder.SenderKeys, clean)
					}
				}
			}
		}
		_ = sRows.Close()
	}

	aRows, aErr := s.readDB.Query(`SELECT folder_id, account_id FROM tg_folder_accounts ORDER BY account_id ASC`)
	if aErr == nil {
		for aRows.Next() {
			var fid, aid int64
			if aRows.Scan(&fid, &aid) == nil && aid > 0 {
				if idx, ok := idxByID[fid]; ok && !snaps[idx].accounts[aid] {
					snaps[idx].accounts[aid] = true
					snaps[idx].folder.AccountIDs = append(snaps[idx].folder.AccountIDs, aid)
				}
			}
		}
		_ = aRows.Close()
	}

	patternSeen := make(map[int64]map[string]bool, len(snaps))
	for i := range snaps {
		patternSeen[snaps[i].folder.ID] = make(map[string]bool)
	}
	pRows, pErr := s.readDB.Query(`SELECT folder_id, pattern FROM tg_folder_patterns ORDER BY pattern ASC`)
	if pErr == nil {
		for pRows.Next() {
			var fid int64
			var rawPat string
			if pRows.Scan(&fid, &rawPat) == nil {
				if idx, ok := idxByID[fid]; ok {
					clean := NormalizeFolderPattern(rawPat)
					if clean != "" && !patternSeen[fid][clean] {
						patternSeen[fid][clean] = true
						snaps[idx].folder.Patterns = append(snaps[idx].folder.Patterns, clean)
					}
				}
			}
		}
		_ = pRows.Close()
	}

	return snaps, existsMap, nil
}

// ListTGCustomFolders 查询全部自定义会话文件夹并实时计算各文件夹内的会话数与未读邮件数
func (s *Store) ListTGCustomFolders() ([]TGCustomFolder, error) {
	return s.ListTGCustomFoldersForAccount(0)
}

// ListTGCustomFoldersForAccount 按指定邮箱范围（accountID <= 0 表示全部邮箱）查询自定义会话文件夹及会话/未读计数
func (s *Store) ListTGCustomFoldersForAccount(accountID int64) ([]TGCustomFolder, error) {
	snaps, _, err := s.loadOrderedFolderRuleSnapshots()
	if err != nil {
		return []TGCustomFolder{}, err
	}
	if len(snaps) == 0 {
		return []TGCustomFolder{}, nil
	}
	_, _, folders, _ := s.computeTGSidebarMeta(accountID, snaps)
	return folders, nil
}

// resolveFolderMatchedSenderKeys 返回当前匹配指定自定义文件夹（含手工指定联系人、绑定的邮箱账号与域名通配规则）的 sender_key 集合
func (s *Store) resolveFolderMatchedSenderKeys(folderID, accountID int64) ([]string, bool, error) {
	snaps, existsMap, err := s.loadOrderedFolderRuleSnapshots()
	if err != nil {
		return nil, false, err
	}
	if !existsMap[folderID] {
		return nil, false, nil
	}
	var target *folderRuleSnapshot
	for i := range snaps {
		if snaps[i].folder.ID == folderID {
			target = &snaps[i]
			break
		}
	}
	if target == nil {
		return nil, false, nil
	}

	rows, err := s.readDB.Query(`
		SELECT
			m.sender_key,
			COALESCE(GROUP_CONCAT(DISTINCT m.account_id), '') AS acc_ids_csv,
			MAX(CASE WHEN m.direction != 'outbound' AND TRIM(m.from_address) != '' THEN LOWER(TRIM(m.from_address)) ELSE '' END) AS peer_addr
		FROM messages m
		WHERE m.is_deleted = 0 AND (? <= 0 OR m.account_id = ?)
		GROUP BY m.sender_key
	`, accountID, accountID)
	if err != nil {
		return nil, true, err
	}
	defer rows.Close()

	matched := make([]string, 0)
	for rows.Next() {
		var sk, accCSV, peerAddr string
		if scanErr := rows.Scan(&sk, &accCSV, &peerAddr); scanErr != nil {
			continue
		}
		skNorm := strings.ToLower(strings.TrimSpace(sk))
		if skNorm == "" {
			continue
		}
		accIDs := parseAccountIDsCSV(accCSV)
		if target.matches(skNorm, peerAddr, accIDs) {
			matched = append(matched, skNorm)
		}
	}
	return matched, true, rows.Err()
}

// computeTGSidebarMeta 通过单次 sender_key 聚合扫描同时计算 OTP Bot 计数、归档夹摘要与自定义文件夹会话/未读统计
func (s *Store) computeTGSidebarMeta(accountID int64, baseSnaps []folderRuleSnapshot) (OTPBotSummary, ArchivedSummary, []TGCustomFolder, error) {
	snaps := make([]folderRuleSnapshot, len(baseSnaps))
	for i := range baseSnaps {
		snaps[i] = baseSnaps[i]
		snaps[i].folder.ThreadCount = 0
		snaps[i].folder.UnreadCount = 0
	}

	var otpBot OTPBotSummary
	var arch ArchivedSummary

	rows, err := s.readDB.Query(`
		SELECT
			m.sender_key,
			COALESCE(GROUP_CONCAT(DISTINCT m.account_id), '') AS acc_ids_csv,
			MAX(CASE WHEN m.direction != 'outbound' AND TRIM(m.from_address) != '' THEN LOWER(TRIM(m.from_address)) ELSE '' END) AS peer_addr,
			COALESCE(sp.is_archived, 0) AS is_archived,
			COALESCE(sp.is_blocked, 0) AS is_blocked,
			COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_cnt,
			COALESCE(SUM(CASE WHEN m.otp_code != '' THEN 1 ELSE 0 END), 0) AS otp_cnt,
			COALESCE(SUM(CASE WHEN m.otp_code != '' AND m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_otp_cnt
		FROM messages m
		LEFT JOIN sender_prefs sp ON sp.sender_key = m.sender_key
		WHERE m.is_deleted = 0 AND (? <= 0 OR m.account_id = ?) AND `+sqlTGDefaultVisibleCondition("m")+`
		GROUP BY m.sender_key
	`, accountID, accountID)
	if err != nil {
		return otpBot, arch, exportCustomFoldersFromSnapshots(snaps), err
	}
	defer rows.Close()

	for rows.Next() {
		var sk, accCSV, peerAddr string
		var isArchived, isBlocked, unreadCnt, otpCnt, unreadOTPCnt int
		if rows.Scan(&sk, &accCSV, &peerAddr, &isArchived, &isBlocked, &unreadCnt, &otpCnt, &unreadOTPCnt) != nil {
			continue
		}
		otpBot.TotalCount += otpCnt
		otpBot.UnreadCount += unreadOTPCnt

		if isBlocked != 0 {
			continue
		}
		if isArchived != 0 {
			arch.ThreadCount++
			arch.UnreadCount += unreadCnt
			continue
		}
		if len(snaps) > 0 {
			skNorm := strings.ToLower(strings.TrimSpace(sk))
			accIDs := parseAccountIDsCSV(accCSV)
			for i := range snaps {
				if snaps[i].matches(skNorm, peerAddr, accIDs) {
					snaps[i].folder.ThreadCount++
					snaps[i].folder.UnreadCount += unreadCnt
				}
			}
		}
	}
	if err := rows.Err(); err != nil {
		return otpBot, arch, exportCustomFoldersFromSnapshots(snaps), err
	}

	s.fillLatestOTPBotFields(accountID, &otpBot)
	return otpBot, arch, exportCustomFoldersFromSnapshots(snaps), nil
}

func normalizeFolderMeta(in TGCustomFolderInput) (name, icon, color string, err error) {
	name = strings.TrimSpace(in.Name)
	if name == "" {
		return "", "", "", errors.New("文件夹名称不能为空")
	}
	if utf8.RuneCountInString(name) > 24 {
		runes := []rune(name)
		name = string(runes[:24])
	}
	icon = strings.ToLower(strings.TrimSpace(in.Icon))
	if !validFolderIcons[icon] {
		icon = "folder"
	}
	color = strings.ToLower(strings.TrimSpace(in.Color))
	if !validFolderColors[color] {
		color = "blue"
	}
	return name, icon, color, nil
}

// CreateTGCustomFolder 新建自定义会话文件夹
func (s *Store) CreateTGCustomFolder(in TGCustomFolderInput) (*TGCustomFolder, error) {
	name, icon, color, err := normalizeFolderMeta(in)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	var folderID int64
	err = func() error {
		s.writeMu.Lock()
		defer s.writeMu.Unlock()

		tx, err := s.writeDB.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()

		var maxOrder int
		if err := tx.QueryRow(`SELECT COALESCE(MAX(sort_order), 0) FROM tg_folders`).Scan(&maxOrder); err != nil {
			return err
		}

		res, err := tx.Exec(`
			INSERT INTO tg_folders(name, icon, color, sort_order, created_at, updated_at)
			VALUES(?, ?, ?, ?, ?, ?)
		`, name, icon, color, maxOrder+1, now, now)
		if err != nil {
			return err
		}
		folderID, err = res.LastInsertId()
		if err != nil {
			return err
		}

		for _, rawSK := range in.SenderKeys {
			sk := strings.ToLower(strings.TrimSpace(rawSK))
			if sk != "" {
				if _, err := tx.Exec(`INSERT OR IGNORE INTO tg_folder_senders(folder_id, sender_key, created_at) VALUES(?, ?, ?)`, folderID, sk, now); err != nil {
					return err
				}
			}
		}
		for _, aid := range in.AccountIDs {
			if aid > 0 {
				if _, err := tx.Exec(`INSERT OR IGNORE INTO tg_folder_accounts(folder_id, account_id, created_at) VALUES(?, ?, ?)`, folderID, aid, now); err != nil {
					return err
				}
			}
		}
		for _, rawPat := range in.Patterns {
			pat := NormalizeFolderPattern(rawPat)
			if pat != "" {
				if _, err := tx.Exec(`INSERT OR IGNORE INTO tg_folder_patterns(folder_id, pattern, created_at) VALUES(?, ?, ?)`, folderID, pat, now); err != nil {
					return err
				}
			}
		}

		return tx.Commit()
	}()
	if err != nil {
		return nil, err
	}

	all, err := s.ListTGCustomFolders()
	if err != nil {
		return nil, err
	}
	for i := range all {
		if all[i].ID == folderID {
			return &all[i], nil
		}
	}
	return nil, errors.New("读取新建文件夹失败")
}

// UpdateTGCustomFolder 更新自定义会话文件夹名称、图标、颜色及关联规则
func (s *Store) UpdateTGCustomFolder(id int64, in TGCustomFolderInput) (*TGCustomFolder, error) {
	if id <= 0 {
		return nil, errors.New("无效的文件夹 ID")
	}
	name, icon, color, err := normalizeFolderMeta(in)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	err = func() error {
		s.writeMu.Lock()
		defer s.writeMu.Unlock()

		tx, err := s.writeDB.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()

		res, err := tx.Exec(`
			UPDATE tg_folders SET name = ?, icon = ?, color = ?, updated_at = ? WHERE id = ?
		`, name, icon, color, now, id)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return errors.New("目标文件夹不存在")
		}

		if in.SenderKeys != nil {
			if _, err := tx.Exec(`DELETE FROM tg_folder_senders WHERE folder_id = ?`, id); err != nil {
				return err
			}
			for _, rawSK := range in.SenderKeys {
				sk := strings.ToLower(strings.TrimSpace(rawSK))
				if sk != "" {
					if _, err := tx.Exec(`INSERT OR IGNORE INTO tg_folder_senders(folder_id, sender_key, created_at) VALUES(?, ?, ?)`, id, sk, now); err != nil {
						return err
					}
				}
			}
		}
		if in.AccountIDs != nil {
			if _, err := tx.Exec(`DELETE FROM tg_folder_accounts WHERE folder_id = ?`, id); err != nil {
				return err
			}
			for _, aid := range in.AccountIDs {
				if aid > 0 {
					if _, err := tx.Exec(`INSERT OR IGNORE INTO tg_folder_accounts(folder_id, account_id, created_at) VALUES(?, ?, ?)`, id, aid, now); err != nil {
						return err
					}
				}
			}
		}
		if in.Patterns != nil {
			if _, err := tx.Exec(`DELETE FROM tg_folder_patterns WHERE folder_id = ?`, id); err != nil {
				return err
			}
			for _, rawPat := range in.Patterns {
				pat := NormalizeFolderPattern(rawPat)
				if pat != "" {
					if _, err := tx.Exec(`INSERT OR IGNORE INTO tg_folder_patterns(folder_id, pattern, created_at) VALUES(?, ?, ?)`, id, pat, now); err != nil {
						return err
					}
				}
			}
		}

		return tx.Commit()
	}()
	if err != nil {
		return nil, err
	}

	all, err := s.ListTGCustomFolders()
	if err != nil {
		return nil, err
	}
	for i := range all {
		if all[i].ID == id {
			return &all[i], nil
		}
	}
	return nil, errors.New("目标文件夹不存在")
}

// ReorderTGCustomFolders 按前端传入的文件夹 ID 顺序持久化更新 sort_order（未包含的存量文件夹自动保序追加在末尾）
func (s *Store) ReorderTGCustomFolders(orderedIDs []int64) ([]TGCustomFolder, error) {
	s.writeMu.Lock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		s.writeMu.Unlock()
		return nil, err
	}

	rows, qErr := tx.Query(`SELECT id FROM tg_folders ORDER BY sort_order ASC, id ASC`)
	if qErr != nil {
		_ = tx.Rollback()
		s.writeMu.Unlock()
		return nil, qErr
	}
	existingOrder := make([]int64, 0)
	existingSet := make(map[int64]bool)
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil && id > 0 {
			existingOrder = append(existingOrder, id)
			existingSet[id] = true
		}
	}
	_ = rows.Close()

	finalOrder := make([]int64, 0, len(existingOrder))
	seen := make(map[int64]bool, len(existingOrder))
	for _, id := range orderedIDs {
		if existingSet[id] && !seen[id] {
			seen[id] = true
			finalOrder = append(finalOrder, id)
		}
	}
	for _, id := range existingOrder {
		if !seen[id] {
			seen[id] = true
			finalOrder = append(finalOrder, id)
		}
	}

	now := time.Now().UTC()
	for idx, id := range finalOrder {
		if _, uErr := tx.Exec(`UPDATE tg_folders SET sort_order = ?, updated_at = ? WHERE id = ?`, idx+1, now, id); uErr != nil {
			_ = tx.Rollback()
			s.writeMu.Unlock()
			return nil, uErr
		}
	}

	if err := tx.Commit(); err != nil {
		s.writeMu.Unlock()
		return nil, err
	}
	s.writeMu.Unlock()

	return s.ListTGCustomFolders()
}

// DeleteTGCustomFolder 删除自定义文件夹（关联表由外键 ON DELETE CASCADE 自动级联清理）
func (s *Store) DeleteTGCustomFolder(id int64) error {
	if id <= 0 {
		return errors.New("无效的文件夹 ID")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.writeDB.Exec(`DELETE FROM tg_folders WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errors.New("目标文件夹不存在")
	}
	return nil
}

// UpdateTGFolderMembershipBatch 批量将多个联系人加入或移出指定自定义文件夹（仅支持 add | remove）
func (s *Store) UpdateTGFolderMembershipBatch(folderID int64, senderKeys []string, action string) (int, error) {
	if folderID <= 0 {
		return 0, errors.New("无效的文件夹 ID")
	}
	act := strings.ToLower(strings.TrimSpace(action))
	if act == "" {
		act = "add"
	}
	if act != "add" && act != "remove" {
		return 0, errors.New("不支持的文件夹成员操作")
	}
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
		s.writeMu.Lock()
		var fid int64
		err := s.writeDB.QueryRow(`SELECT id FROM tg_folders WHERE id = ?`, folderID).Scan(&fid)
		s.writeMu.Unlock()
		if err != nil {
			return 0, errors.New("目标文件夹不存在")
		}
		return 0, nil
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return 0, err
	}
	var fid int64
	if err := tx.QueryRow(`SELECT id FROM tg_folders WHERE id = ?`, folderID).Scan(&fid); err != nil {
		_ = tx.Rollback()
		return 0, errors.New("目标文件夹不存在")
	}
	now := time.Now().UTC()
	for _, key := range keys {
		if act == "add" {
			if _, err := tx.Exec(`
				INSERT OR IGNORE INTO tg_folder_senders(folder_id, sender_key, created_at)
				VALUES(?, ?, ?)
			`, folderID, key, now); err != nil {
				_ = tx.Rollback()
				return 0, err
			}
		} else {
			if _, err := tx.Exec(`DELETE FROM tg_folder_senders WHERE folder_id = ? AND sender_key = ?`, folderID, key); err != nil {
				_ = tx.Rollback()
				return 0, err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(keys), nil
}

// UpdateTGFolderMembership 快捷将单个联系人加入或移出指定自定义文件夹
func (s *Store) UpdateTGFolderMembership(folderID int64, senderKey, action string) (bool, error) {
	if folderID <= 0 {
		return false, errors.New("无效的文件夹 ID")
	}
	sk := strings.ToLower(strings.TrimSpace(senderKey))
	if sk == "" {
		return false, errors.New("缺少联系人会话标识")
	}
	act := strings.ToLower(strings.TrimSpace(action))
	if act == "" {
		act = "toggle"
	}
	if act != "add" && act != "remove" && act != "toggle" {
		return false, errors.New("不支持的文件夹成员操作")
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	var fid int64
	if err := s.writeDB.QueryRow(`SELECT id FROM tg_folders WHERE id = ?`, folderID).Scan(&fid); err != nil {
		return false, errors.New("目标文件夹不存在")
	}

	var exists int
	_ = s.writeDB.QueryRow(`SELECT COUNT(*) FROM tg_folder_senders WHERE folder_id = ? AND sender_key = ?`, folderID, sk).Scan(&exists)

	shouldAdd := act == "add" || (act == "toggle" && exists == 0)
	if shouldAdd {
		_, err := s.writeDB.Exec(`
			INSERT OR IGNORE INTO tg_folder_senders(folder_id, sender_key, created_at)
			VALUES(?, ?, ?)
		`, folderID, sk, time.Now().UTC())
		return true, err
	}

	_, err := s.writeDB.Exec(`DELETE FROM tg_folder_senders WHERE folder_id = ? AND sender_key = ?`, folderID, sk)
	return false, err
}
