package store

import (
	"errors"
	"sort"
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

var sceneSecurityKeywords = []string{
	"verify", "verification", "security", "2fa", "passcode", "login code",
	"验证码", "安全中心", "安全提醒", "安全团队", "登录验证", "身份验证", "密保",
}

var sceneBillingKeywords = []string{
	"billing", "invoice", "receipt", "payment", "stripe", "paypal", "paddle",
	"subscription", "statement", "发票", "账单", "收据", "订单", "支付", "扣款", "续费", "报销", "财务",
}

var sceneDevKeywords = []string{
	"github", "gitlab", "bitbucket", "cloudflare", "vercel", "netlify", "heroku",
	"amazonaws", "aliyun", "qcloud", "tencentcloud", "腾讯云", "阿里云", "sentry",
	"datadog", "grafana", "docker", "ci/cd", "pipeline", "deploy", "buildbot",
	"webhook", "ssl", "告警", "监控", "部署", "流水线", "证书",
}

// IsValidScene 判断是否为合法的 5 大智能场景标识
func IsValidScene(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "security", "people", "billing", "dev", "promo":
		return true
	default:
		return false
	}
}

// InferSenderScene 纯本地确定性推断会话所属 5 大智能场景（手动 sceneOverride 优先）
func InferSenderScene(senderKey, peerName, peerAddr, lastSubject, category, sceneOverride string, otpCount, verifyCount int) string {
	ov := strings.ToLower(strings.TrimSpace(sceneOverride))
	if IsValidScene(ov) {
		return ov
	}

	// 真人双向对话默认归入「真人往来 (people)」，避免因聊天主题提及合同/部署词被误归为通知组
	if category == "people" {
		return "people"
	}

	haystack := strings.ToLower(peerAddr + " " + peerName + " " + lastSubject + " " + senderKey)
	if otpCount > 0 || verifyCount > 0 {
		return "security"
	}
	for _, kw := range sceneSecurityKeywords {
		if strings.Contains(haystack, kw) {
			return "security"
		}
	}
	for _, kw := range sceneBillingKeywords {
		if strings.Contains(haystack, kw) {
			return "billing"
		}
	}
	for _, kw := range sceneDevKeywords {
		if strings.Contains(haystack, kw) {
			return "dev"
		}
	}
	return "promo"
}

// NormalizeFolderPattern 规范化域名后缀或发件邮箱通配规则；对全匹配脏串（如 * / *@*）返回空字符串拦截
func NormalizeFolderPattern(raw string) string {
	p := strings.ToLower(strings.TrimSpace(raw))
	p = strings.Trim(p, "\"'<> ")
	if p == "" {
		return ""
	}
	if strings.ContainsAny(p, " \t\r\n,;") {
		return ""
	}

	// 拒绝仅包含通配符与分隔符的全匹配串（防止误吞全库会话）
	strippedMeta := strings.NewReplacer("*", "", "@", "", ".", "").Replace(p)
	if strippedMeta == "" {
		return ""
	}

	if strings.HasPrefix(p, "@") {
		p = "*" + p
	} else if !strings.Contains(p, "@") {
		if strings.HasPrefix(p, "*.") {
			p = "*@" + p
		} else if strings.HasPrefix(p, ".") {
			p = "*@*" + p
		} else if !strings.Contains(p, "*") && strings.Contains(p, ".") {
			// 纯域名简写（如 stripe.com / edu.cn）统一规范为 *@domain
			p = "*@" + p
		}
	}

	// 合并连续星号避免冗余
	for strings.Contains(p, "**") {
		p = strings.ReplaceAll(p, "**", "*")
	}
	if utf8.RuneCountInString(p) > 120 {
		runes := []rune(p)
		p = string(runes[:120])
	}
	return p
}

// wildcardLinearMatch O(N) 双指针线性通配匹配，彻底杜绝正则回溯复杂度风险
func wildcardLinearMatch(pattern, target string) bool {
	pi, ti := 0, 0
	starIdx, matchIdx := -1, 0
	pLen, tLen := len(pattern), len(target)

	for ti < tLen {
		if pi < pLen && pattern[pi] == target[ti] {
			pi++
			ti++
		} else if pi < pLen && pattern[pi] == '*' {
			starIdx = pi
			matchIdx = ti
			pi++
		} else if starIdx != -1 {
			pi = starIdx + 1
			matchIdx++
			ti = matchIdx
		} else {
			return false
		}
	}
	for pi < pLen && pattern[pi] == '*' {
		pi++
	}
	return pi == pLen
}

// MatchFolderPattern 判断发件人邮箱/会话标识是否命中规范化后的自定义文件夹通配规则
func MatchFolderPattern(rawPattern, senderEmailOrKey string) bool {
	pat := NormalizeFolderPattern(rawPattern)
	if pat == "" {
		return false
	}
	target := strings.ToLower(strings.TrimSpace(senderEmailOrKey))
	if target == "" {
		return false
	}
	if strings.HasPrefix(target, "name:") {
		if strings.Contains(pat, "@") {
			return false
		}
		target = strings.TrimPrefix(target, "name:")
	}

	// 针对高频域名规则（*@*.edu.cn 或 *@stripe.com）做严格点号边界与子域名友好匹配
	if strings.HasPrefix(pat, "*@") {
		at := strings.LastIndexByte(target, '@')
		if at <= 0 || at >= len(target)-1 {
			return false
		}
		domain := target[at+1:]
		domPat := pat[2:]
		if strings.HasPrefix(domPat, "*.") && !strings.Contains(domPat[2:], "*") {
			suffix := domPat[2:]
			return domain == suffix || strings.HasSuffix(domain, "."+suffix)
		}
		if !strings.Contains(domPat, "*") {
			return domain == domPat || strings.HasSuffix(domain, "."+domPat)
		}
	}

	if !strings.Contains(pat, "*") {
		return target == pat
	}
	return wildcardLinearMatch(pat, target)
}

// MatchAnyFolderPattern 判断发件人是否命中任意一条文件夹通配规则
func MatchAnyFolderPattern(patterns []string, senderEmailOrKey string) bool {
	if len(patterns) == 0 || strings.TrimSpace(senderEmailOrKey) == "" {
		return false
	}
	for _, p := range patterns {
		if MatchFolderPattern(p, senderEmailOrKey) {
			return true
		}
	}
	return false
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

type folderRuleSnapshot struct {
	id       int64
	senders  map[string]bool
	accounts map[int64]bool
	patterns []string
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
	if len(f.patterns) > 0 {
		if MatchAnyFolderPattern(f.patterns, skNorm) {
			return true
		}
		if peerAddr != "" && !strings.EqualFold(peerAddr, skNorm) && MatchAnyFolderPattern(f.patterns, peerAddr) {
			return true
		}
	}
	return false
}

// loadOrderedFolderRuleSnapshots 按用户自定义排序（sort_order ASC, id ASC）一次性加载全部文件夹匹配规则
func (s *Store) loadOrderedFolderRuleSnapshots() ([]folderRuleSnapshot, map[int64]bool, error) {
	rows, err := s.readDB.Query(`SELECT id FROM tg_folders ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		return nil, map[int64]bool{}, err
	}
	defer rows.Close()

	snaps := make([]folderRuleSnapshot, 0)
	existsMap := make(map[int64]bool)
	idxByID := make(map[int64]int)
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil && id > 0 {
			existsMap[id] = true
			idxByID[id] = len(snaps)
			snaps = append(snaps, folderRuleSnapshot{
				id:       id,
				senders:  make(map[string]bool),
				accounts: make(map[int64]bool),
				patterns: nil,
			})
		}
	}
	if err := rows.Err(); err != nil || len(snaps) == 0 {
		return snaps, existsMap, err
	}

	sRows, sErr := s.readDB.Query(`SELECT folder_id, sender_key FROM tg_folder_senders`)
	if sErr == nil {
		for sRows.Next() {
			var fid int64
			var sk string
			if sRows.Scan(&fid, &sk) == nil {
				if idx, ok := idxByID[fid]; ok {
					clean := strings.ToLower(strings.TrimSpace(sk))
					if clean != "" {
						snaps[idx].senders[clean] = true
					}
				}
			}
		}
		_ = sRows.Close()
	}

	aRows, aErr := s.readDB.Query(`SELECT folder_id, account_id FROM tg_folder_accounts`)
	if aErr == nil {
		for aRows.Next() {
			var fid, aid int64
			if aRows.Scan(&fid, &aid) == nil && aid > 0 {
				if idx, ok := idxByID[fid]; ok {
					snaps[idx].accounts[aid] = true
				}
			}
		}
		_ = aRows.Close()
	}

	pRows, pErr := s.readDB.Query(`SELECT folder_id, pattern FROM tg_folder_patterns ORDER BY pattern ASC`)
	if pErr == nil {
		for pRows.Next() {
			var fid int64
			var rawPat string
			if pRows.Scan(&fid, &rawPat) == nil {
				if idx, ok := idxByID[fid]; ok {
					pat := NormalizeFolderPattern(rawPat)
					if pat != "" {
						snaps[idx].patterns = append(snaps[idx].patterns, pat)
					}
				}
			}
		}
		_ = pRows.Close()
	}

	return snaps, existsMap, nil
}

func sortSenderThreads(list []SenderThread, pinnedAtByKey map[string]time.Time, sortBy string) {
	mode := strings.ToLower(strings.TrimSpace(sortBy))
	switch mode {
	case "unread_first":
		sort.SliceStable(list, func(i, j int) bool {
			a, b := list[i], list[j]
			rank := func(t SenderThread) int {
				if t.UnreadCount > 0 {
					return 0
				}
				if t.StarredCount > 0 {
					return 1
				}
				return 2
			}
			ra, rb := rank(a), rank(b)
			if ra != rb {
				return ra < rb
			}
			if a.IsPinned != b.IsPinned {
				return a.IsPinned
			}
			if !a.LastReceivedAt.Equal(b.LastReceivedAt) {
				return a.LastReceivedAt.After(b.LastReceivedAt)
			}
			return a.LastMessageID > b.LastMessageID
		})
	case "volume":
		sort.SliceStable(list, func(i, j int) bool {
			a, b := list[i], list[j]
			if a.TotalCount != b.TotalCount {
				return a.TotalCount > b.TotalCount
			}
			if a.UnreadCount != b.UnreadCount {
				return a.UnreadCount > b.UnreadCount
			}
			if !a.LastReceivedAt.Equal(b.LastReceivedAt) {
				return a.LastReceivedAt.After(b.LastReceivedAt)
			}
			return a.LastMessageID > b.LastMessageID
		})
	default:
		// 默认 "time" 已由 SQL ORDER BY (is_pinned DESC, pinned_at DESC, received_at DESC, id DESC) 保序
		_ = pinnedAtByKey
	}
}

// ListTGCustomFolders 查询全部自定义会话文件夹并实时计算各文件夹内的会话数与未读邮件数
func (s *Store) ListTGCustomFolders() ([]TGCustomFolder, error) {
	return s.ListTGCustomFoldersForAccount(0)
}

// ListTGCustomFoldersForAccount 按指定邮箱范围（accountID <= 0 表示全部邮箱）查询自定义会话文件夹及会话/未读计数
func (s *Store) ListTGCustomFoldersForAccount(accountID int64) ([]TGCustomFolder, error) {
	rows, err := s.readDB.Query(`
		SELECT id, name, icon, color, sort_order
		FROM tg_folders
		ORDER BY sort_order ASC, id ASC
	`)
	if err != nil {
		return []TGCustomFolder{}, err
	}
	defer rows.Close()

	folders := make([]TGCustomFolder, 0)
	idxByID := make(map[int64]int)
	for rows.Next() {
		var f TGCustomFolder
		if scanErr := rows.Scan(&f.ID, &f.Name, &f.Icon, &f.Color, &f.SortOrder); scanErr != nil {
			return nil, scanErr
		}
		f.SenderKeys = []string{}
		f.AccountIDs = []int64{}
		f.Patterns = []string{}
		idxByID[f.ID] = len(folders)
		folders = append(folders, f)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(folders) == 0 {
		return folders, nil
	}

	senderSetByFolder := make(map[int64]map[string]bool, len(folders))
	accountSetByFolder := make(map[int64]map[int64]bool, len(folders))
	patternSetByFolder := make(map[int64]map[string]bool, len(folders))
	for _, f := range folders {
		senderSetByFolder[f.ID] = make(map[string]bool)
		accountSetByFolder[f.ID] = make(map[int64]bool)
		patternSetByFolder[f.ID] = make(map[string]bool)
	}

	sRows, sErr := s.readDB.Query(`SELECT folder_id, sender_key FROM tg_folder_senders ORDER BY sender_key ASC`)
	if sErr == nil {
		for sRows.Next() {
			var fid int64
			var sk string
			if sRows.Scan(&fid, &sk) == nil {
				if idx, ok := idxByID[fid]; ok {
					clean := strings.ToLower(strings.TrimSpace(sk))
					if clean != "" && !senderSetByFolder[fid][clean] {
						senderSetByFolder[fid][clean] = true
						folders[idx].SenderKeys = append(folders[idx].SenderKeys, clean)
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
				if idx, ok := idxByID[fid]; ok && !accountSetByFolder[fid][aid] {
					accountSetByFolder[fid][aid] = true
					folders[idx].AccountIDs = append(folders[idx].AccountIDs, aid)
				}
			}
		}
		_ = aRows.Close()
	}

	pRows, pErr := s.readDB.Query(`SELECT folder_id, pattern FROM tg_folder_patterns ORDER BY pattern ASC`)
	if pErr == nil {
		for pRows.Next() {
			var fid int64
			var rawPat string
			if pRows.Scan(&fid, &rawPat) == nil {
				if idx, ok := idxByID[fid]; ok {
					clean := NormalizeFolderPattern(rawPat)
					if clean != "" && !patternSetByFolder[fid][clean] {
						patternSetByFolder[fid][clean] = true
						folders[idx].Patterns = append(folders[idx].Patterns, clean)
					}
				}
			}
		}
		_ = pRows.Close()
	}

	// 按 sender_key 聚合活跃（未删除、未归档）会话，严格对齐 ListSenderThreadsWithCounts 的单邮箱过滤与跨邮箱未读数口径
	statRows, statErr := s.readDB.Query(`
		SELECT
			m.sender_key,
			GROUP_CONCAT(DISTINCT m.account_id) AS acc_ids_csv,
			MAX(CASE WHEN m.direction != 'outbound' AND TRIM(m.from_address) != '' THEN LOWER(TRIM(m.from_address)) ELSE '' END) AS peer_addr,
			COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_cnt
		FROM messages m
		LEFT JOIN sender_prefs sp ON sp.sender_key = m.sender_key
		WHERE m.is_deleted = 0 AND COALESCE(sp.is_archived, 0) = 0
		  AND (? <= 0 OR m.account_id = ?)
		GROUP BY m.sender_key
	`, accountID, accountID)
	if statErr == nil {
		for statRows.Next() {
			var sk, accCSV, peerAddr string
			var unread int
			if statRows.Scan(&sk, &accCSV, &peerAddr, &unread) != nil {
				continue
			}
			skNorm := strings.ToLower(strings.TrimSpace(sk))
			accIDs := parseAccountIDsCSV(accCSV)
			for i := range folders {
				fid := folders[i].ID
				matched := senderSetByFolder[fid][skNorm]
				if !matched {
					for _, aid := range accIDs {
						if accountSetByFolder[fid][aid] {
							matched = true
							break
						}
					}
				}
				if !matched && len(folders[i].Patterns) > 0 {
					matched = MatchAnyFolderPattern(folders[i].Patterns, skNorm) ||
						(peerAddr != "" && MatchAnyFolderPattern(folders[i].Patterns, peerAddr))
				}
				if matched {
					folders[i].ThreadCount++
					folders[i].UnreadCount += unread
				}
			}
		}
		_ = statRows.Close()
	}

	return folders, nil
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
	s.writeMu.Lock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		s.writeMu.Unlock()
		return nil, err
	}

	var maxOrder int
	_ = tx.QueryRow(`SELECT COALESCE(MAX(sort_order), 0) FROM tg_folders`).Scan(&maxOrder)

	res, err := tx.Exec(`
		INSERT INTO tg_folders(name, icon, color, sort_order, created_at, updated_at)
		VALUES(?, ?, ?, ?, ?, ?)
	`, name, icon, color, maxOrder+1, now, now)
	if err != nil {
		_ = tx.Rollback()
		s.writeMu.Unlock()
		return nil, err
	}
	folderID, _ := res.LastInsertId()

	for _, rawSK := range in.SenderKeys {
		sk := strings.ToLower(strings.TrimSpace(rawSK))
		if sk != "" {
			_, _ = tx.Exec(`INSERT OR IGNORE INTO tg_folder_senders(folder_id, sender_key, created_at) VALUES(?, ?, ?)`, folderID, sk, now)
		}
	}
	for _, aid := range in.AccountIDs {
		if aid > 0 {
			_, _ = tx.Exec(`INSERT OR IGNORE INTO tg_folder_accounts(folder_id, account_id, created_at) VALUES(?, ?, ?)`, folderID, aid, now)
		}
	}
	for _, rawPat := range in.Patterns {
		pat := NormalizeFolderPattern(rawPat)
		if pat != "" {
			_, _ = tx.Exec(`INSERT OR IGNORE INTO tg_folder_patterns(folder_id, pattern, created_at) VALUES(?, ?, ?)`, folderID, pat, now)
		}
	}

	if err := tx.Commit(); err != nil {
		s.writeMu.Unlock()
		return nil, err
	}
	s.writeMu.Unlock()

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
	s.writeMu.Lock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		s.writeMu.Unlock()
		return nil, err
	}

	res, err := tx.Exec(`
		UPDATE tg_folders SET name = ?, icon = ?, color = ?, updated_at = ? WHERE id = ?
	`, name, icon, color, now, id)
	if err != nil {
		_ = tx.Rollback()
		s.writeMu.Unlock()
		return nil, err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		_ = tx.Rollback()
		s.writeMu.Unlock()
		return nil, errors.New("目标文件夹不存在")
	}

	if in.SenderKeys != nil {
		_, _ = tx.Exec(`DELETE FROM tg_folder_senders WHERE folder_id = ?`, id)
		for _, rawSK := range in.SenderKeys {
			sk := strings.ToLower(strings.TrimSpace(rawSK))
			if sk != "" {
				_, _ = tx.Exec(`INSERT OR IGNORE INTO tg_folder_senders(folder_id, sender_key, created_at) VALUES(?, ?, ?)`, id, sk, now)
			}
		}
	}
	if in.AccountIDs != nil {
		_, _ = tx.Exec(`DELETE FROM tg_folder_accounts WHERE folder_id = ?`, id)
		for _, aid := range in.AccountIDs {
			if aid > 0 {
				_, _ = tx.Exec(`INSERT OR IGNORE INTO tg_folder_accounts(folder_id, account_id, created_at) VALUES(?, ?, ?)`, id, aid, now)
			}
		}
	}
	if in.Patterns != nil {
		_, _ = tx.Exec(`DELETE FROM tg_folder_patterns WHERE folder_id = ?`, id)
		for _, rawPat := range in.Patterns {
			pat := NormalizeFolderPattern(rawPat)
			if pat != "" {
				_, _ = tx.Exec(`INSERT OR IGNORE INTO tg_folder_patterns(folder_id, pattern, created_at) VALUES(?, ?, ?)`, id, pat, now)
			}
		}
	}

	if err := tx.Commit(); err != nil {
		s.writeMu.Unlock()
		return nil, err
	}
	s.writeMu.Unlock()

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
