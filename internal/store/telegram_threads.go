package store

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
)

func sortSenderThreads(list []SenderThread, sortBy string) {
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
	}
}

func (s *Store) fillLatestOTPBotFields(accountID int64, out *OTPBotSummary) {
	if out == nil {
		return
	}
	var accFilter string
	var args []any
	if accountID > 0 {
		accFilter = " AND m.account_id = ?"
		args = append(args, accountID)
	} else {
		accFilter = " AND a.exclude_from_unified = 0"
	}

	_ = s.readDB.QueryRow(`SELECT COUNT(*) FROM agent_bots WHERE enabled = 1`).Scan(&out.ActiveBotCount)
	_ = s.readDB.QueryRow(fmt.Sprintf(`
		SELECT COUNT(*)
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.is_deleted = 0 AND m.otp_code = '' AND m.verify_url != ''%s
	`, accFilter), args...).Scan(&out.VerifyOnlyCount)

	if out.TotalCount <= 0 && out.VerifyOnlyCount <= 0 {
		return
	}

	// 统计当前仍处于有效期内的验证码与确认链接条数（默认未声明按 600s 计算，仅扫描最近 24 小时避免全表时间换算）
	cutoff24h := time.Now().Add(-24 * time.Hour).UTC()
	freshArgs := append([]any{cutoff24h}, args...)
	freshRows, fErr := s.readDB.Query(fmt.Sprintf(`
		SELECT m.received_at, m.otp_ttl_sec
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.is_deleted = 0 AND (m.otp_code != '' OR m.verify_url != '') AND m.received_at >= ?%s
	`, accFilter), freshArgs...)
	if fErr == nil {
		now := time.Now()
		fresh := 0
		for freshRows.Next() {
			var rAt time.Time
			var ttl int
			if freshRows.Scan(&rAt, &ttl) == nil {
				if _, _, ok := ComputeMessageFreshness(rAt, ttl, now); ok {
					fresh++
				}
			}
		}
		_ = freshRows.Close()
		out.FreshCount = fresh
	}

	var recvAt time.Time
	var fromName, fromAddr string
	whereClause := "m.is_deleted = 0 AND m.otp_code != ''"
	if out.TotalCount <= 0 {
		whereClause = "m.is_deleted = 0 AND m.verify_url != ''"
	}
	err := s.readDB.QueryRow(fmt.Sprintf(`
		SELECT m.id, m.from_name, m.from_address, a.email, m.subject, m.otp_code, m.verify_url, m.received_at
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE %s%s
		ORDER BY m.received_at DESC, m.id DESC
		LIMIT 1
	`, whereClause, accFilter), args...).Scan(
		&out.LastMessageID, &fromName, &fromAddr, &out.LastAccount, &out.LastSubject, &out.LastOTPCode, &out.LastVerifyURL, &recvAt,
	)
	if err == nil {
		out.LastSenderName = strings.TrimSpace(fromName)
		if out.LastSenderName == "" {
			out.LastSenderName = strings.TrimSpace(fromAddr)
		}
		out.LastReceivedAt = &recvAt
	}
}

// GetArchivedSummary 统计当前归档夹内的会话总数与未读邮件数
func (s *Store) GetArchivedSummary(accountID int64) (ArchivedSummary, error) {
	_, arch, _, err := s.computeTGSidebarMetaScoped(accountID, nil)
	return arch, err
}

// computeTGSidebarMetaScoped 与 computeTGSidebarMeta 同口径，但在全局账号查询（accountID <= 0）时强制执行 a.exclude_from_unified = 0 隔离
func (s *Store) computeTGSidebarMetaScoped(accountID int64, baseSnaps []folderRuleSnapshot) (OTPBotSummary, ArchivedSummary, []TGCustomFolder, error) {
	snaps := make([]folderRuleSnapshot, len(baseSnaps))
	for i := range baseSnaps {
		snaps[i] = baseSnaps[i]
		snaps[i].folder.ThreadCount = 0
		snaps[i].folder.UnreadCount = 0
	}

	var otpBot OTPBotSummary
	var arch ArchivedSummary

	scopeCond := "a.exclude_from_unified = 0"
	var scopeArgs []any
	if accountID > 0 {
		scopeCond = "m.account_id = ?"
		scopeArgs = append(scopeArgs, accountID)
	}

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
		JOIN accounts a ON a.id = m.account_id
		LEFT JOIN sender_prefs sp ON sp.sender_key = m.sender_key
		WHERE m.is_deleted = 0 AND `+scopeCond+` AND `+sqlTGDefaultVisibleCondition("m")+`
		GROUP BY m.sender_key
	`, scopeArgs...)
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

// GetOTPBotSummary 返回置顶「验证码速递 Bot」的实时统计与最新验证码摘要
func (s *Store) GetOTPBotSummary(accountID int64) (OTPBotSummary, error) {
	var out OTPBotSummary
	var accFilter string
	var args []any
	if accountID > 0 {
		accFilter = " AND m.account_id = ?"
		args = append(args, accountID)
	} else {
		accFilter = " AND a.exclude_from_unified = 0"
	}

	err := s.readDB.QueryRow(fmt.Sprintf(`
		SELECT COUNT(*), COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0)
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.is_deleted = 0 AND m.otp_code != ''%s
	`, accFilter), args...).Scan(&out.TotalCount, &out.UnreadCount)
	if err != nil {
		return out, err
	}

	s.fillLatestOTPBotFields(accountID, &out)
	return out, nil
}

// QueryTGThreadsView 供 GET /api/tg/threads 使用：单次加载文件夹快照并复用单遍 messages 聚合消除多重全表扫描
func (s *Store) QueryTGThreadsView(mode string, q ThreadQuery) (*TGThreadsBundle, error) {
	normMode := strings.ToLower(strings.TrimSpace(mode))
	if normMode != "channel" {
		normMode = "sender"
	}

	folderSnaps, folderExists, fErr := s.loadOrderedFolderRuleSnapshots()
	if normMode == "channel" {
		otpBot, arch, folders, _ := s.computeTGSidebarMetaScoped(q.AccountID, folderSnaps)
		channels, err := s.ListChannelThreads(q.Filter, q.Search)
		if err != nil {
			return nil, err
		}
		return &TGThreadsBundle{
			Mode:           "channel",
			Channels:       channels,
			Total:          len(channels),
			OTPBot:         otpBot,
			Archived:       arch,
			CategoryCounts: CategoryCounts{},
			CustomFolders:  folders,
		}, nil
	}

	if fErr != nil && q.FolderID > 0 {
		return nil, fErr
	}

	// 无全文搜索词时（最核心高频路径）：1 次 messages 聚合扫描同时算出全部会话列表、分类计数、自定义文件夹统计、归档摘要与 OTP Bot 计数
	// 垃圾箱筛选需展示默认主视图隔离的普通垃圾邮件，同时侧栏角标仍需维持不受筛选影响的全局统计
	isSpamFilter := strings.EqualFold(strings.TrimSpace(q.Filter), "spam")
	if strings.TrimSpace(q.Search) == "" && !isSpamFilter {
		return s.scanSenderThreads(q, folderSnaps, folderExists, true)
	}

	// 携带全文搜索词时：复用同一份文件夹快照，分别统计不受搜索词影响的侧栏角标与受搜索词过滤的会话列表
	otpBot, arch, folders, _ := s.computeTGSidebarMetaScoped(q.AccountID, folderSnaps)
	bundle, err := s.scanSenderThreads(q, folderSnaps, folderExists, false)
	if err != nil {
		return nil, err
	}
	bundle.OTPBot = otpBot
	bundle.Archived = arch
	bundle.CustomFolders = folders
	return bundle, nil
}

// ListSenderThreads 按联系人聚合并支持置顶优先、静音标识与归档夹过滤
func (s *Store) ListSenderThreads(q ThreadQuery) ([]SenderThread, int, error) {
	threads, total, _, err := s.ListSenderThreadsWithCounts(q)
	return threads, total, err
}

// ListSenderThreadsWithCounts 按联系人聚合会话，同时返回不受 Category 过滤影响的跨分类准确计数
func (s *Store) ListSenderThreadsWithCounts(q ThreadQuery) ([]SenderThread, int, CategoryCounts, error) {
	folderSnaps, folderExists, fErr := s.loadOrderedFolderRuleSnapshots()
	if fErr != nil && q.FolderID > 0 {
		return nil, 0, CategoryCounts{}, fErr
	}
	bundle, err := s.scanSenderThreads(q, folderSnaps, folderExists, false)
	if err != nil {
		return nil, 0, CategoryCounts{}, err
	}
	return bundle.Senders, bundle.Total, bundle.CategoryCounts, nil
}

func normalizeSenderPeerFields(t *SenderThread, peerName, peerAddr, latestFromName, latestFromAddr, latestToAddr string) string {
	if t.LastDirection == "" {
		t.LastDirection = "inbound"
	}
	if t.LastDirection == "outbound" {
		t.SenderAddress = strings.TrimSpace(peerAddr)
		if t.SenderAddress == "" {
			if primary := ExtractPrimaryEmail(latestToAddr); primary != "" {
				t.SenderAddress = primary
			} else {
				t.SenderAddress = strings.TrimSpace(latestToAddr)
			}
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
	if IsOfficialFeedbackAddress(t.SenderKey) || IsOfficialFeedbackAddress(t.SenderAddress) {
		t.SenderName = OfficialFeedbackBotName
	}
	if t.SenderName == "" {
		t.SenderName = "未知联系人"
	}
	if t.SenderAddress != "" {
		return t.SenderAddress
	}
	return peerAddr
}

func appendSenderThreadSearchCondition(where *[]string, args *[]any, rawSearch string) (bool, ParsedSearchQuery, error) {
	kw := strings.TrimSpace(rawSearch)
	if kw == "" {
		return false, ParsedSearchQuery{}, nil
	}
	conds, condArgs, parsed, err := buildSearchConditions(kw)
	if err != nil {
		return false, parsed, err
	}
	if len(conds) == 0 {
		return false, parsed, nil
	}
	*where = append(*where, conds...)
	*args = append(*args, condArgs...)
	return true, parsed, nil
}

func sortUniqueAccountIDs(ids []int64) []int64 {
	if len(ids) == 0 {
		return nil
	}
	cp := make([]int64, len(ids))
	copy(cp, ids)
	sort.Slice(cp, func(i, j int) bool { return cp[i] < cp[j] })
	out := cp[:0]
	for _, id := range cp {
		if id <= 0 {
			continue
		}
		if len(out) == 0 || out[len(out)-1] != id {
			out = append(out, id)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (s *Store) hydrateCrossAccountIDs(threads []SenderThread, visibleCond string, accountID ...int64) {
	if len(threads) == 0 {
		return
	}
	scopeAccountID := int64(0)
	if len(accountID) > 0 {
		scopeAccountID = accountID[0]
	}
	globalScopeCond := ""
	if scopeAccountID <= 0 {
		globalScopeCond = " AND a.exclude_from_unified = 0"
	}
	if strings.TrimSpace(visibleCond) == "" {
		visibleCond = sqlTGDefaultVisibleCondition("m")
	}
	placeholders := make([]string, 0, len(threads))
	args := make([]any, 0, len(threads))
	seen := make(map[string]struct{}, len(threads))
	for i := range threads {
		k := strings.ToLower(strings.TrimSpace(threads[i].SenderKey))
		if k == "" {
			continue
		}
		if _, ok := seen[k]; ok {
			continue
		}
		seen[k] = struct{}{}
		placeholders = append(placeholders, "?")
		args = append(args, k)
	}
	if len(args) == 0 {
		return
	}
	query := fmt.Sprintf(`
		SELECT %s AS sender_key, GROUP_CONCAT(DISTINCT m.account_id) AS account_ids_csv
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.is_deleted = 0 AND %s%s AND (%s) IN (%s)
		GROUP BY sender_key
	`, SenderKeyExpr, visibleCond, globalScopeCond, SenderKeyExpr, strings.Join(placeholders, ","))
	rows, err := s.readDB.Query(query, args...)
	if err != nil {
		return
	}
	defer rows.Close()

	byKey := make(map[string][]int64, len(seen))
	for rows.Next() {
		var sk, csv string
		if scanErr := rows.Scan(&sk, &csv); scanErr == nil {
			byKey[strings.ToLower(strings.TrimSpace(sk))] = sortUniqueAccountIDs(parseAccountIDsCSV(csv))
		}
	}
	for i := range threads {
		k := strings.ToLower(strings.TrimSpace(threads[i].SenderKey))
		if fullIDs, ok := byKey[k]; ok && len(fullIDs) > 0 {
			threads[i].AccountIDs = fullIDs
			if len(fullIDs) > threads[i].AccountCount {
				threads[i].AccountCount = len(fullIDs)
			}
		}
	}
}

func (s *Store) scanSenderThreads(
	q ThreadQuery,
	baseSnaps []folderRuleSnapshot,
	folderExists map[int64]bool,
	collectSidebar bool,
) (*TGThreadsBundle, error) {
	if q.Limit <= 0 || q.Limit > 300 {
		q.Limit = 150
	}
	if q.Offset < 0 {
		q.Offset = 0
	}
	targetFolderMissing := q.FolderID > 0 && !folderExists[q.FolderID]
	if !collectSidebar && targetFolderMissing {
		return &TGThreadsBundle{
			Mode:          "sender",
			Senders:       []SenderThread{},
			CustomFolders: []TGCustomFolder{},
		}, nil
	}

	snaps := make([]folderRuleSnapshot, len(baseSnaps))
	for i := range baseSnaps {
		snaps[i] = baseSnaps[i]
		snaps[i].folder.ThreadCount = 0
		snaps[i].folder.UnreadCount = 0
	}

	where := []string{"m.is_deleted = 0"}
	var args []any
	if q.AccountID > 0 {
		where = append(where, "m.account_id = ?")
		args = append(args, q.AccountID)
	} else {
		where = append(where, "a.exclude_from_unified = 0")
	}

	filterNorm := strings.ToLower(strings.TrimSpace(q.Filter))
	isSpamFilter := filterNorm == "spam"
	filterSQL := ""
	hasSearch := false
	var parsedSearch ParsedSearchQuery
	if !collectSidebar {
		applied, parsed, sErr := appendSenderThreadSearchCondition(&where, &args, q.Search)
		if sErr != nil {
			return nil, sErr
		}
		hasSearch = applied
		parsedSearch = parsed
	}
	if isSpamFilter && !collectSidebar {
		// 垃圾箱视图只聚合垃圾箱内邮件，计数与消息流口径保持一致
		where = append(where, sqlSpamCondition("m"))
	} else if !hasSearch {
		where = append(where, sqlTGDefaultVisibleCondition("m"))
	}
	if !collectSidebar {
		var filterConds []string
		switch filterNorm {
		case "unread":
			filterConds = append(filterConds, "agg.unread_count > 0")
		case "otp":
			filterConds = append(filterConds, "agg.otp_count > 0")
		case "starred":
			filterConds = append(filterConds, "agg.starred_count > 0")
		}
		// 无搜索词时严格区分主列表（未归档未屏蔽）与归档夹；有搜索词时允许全局搜出归档/已屏蔽联系人
		if !hasSearch {
			// 已屏蔽发件人会被归入垃圾邮件语义，在垃圾箱视图中保留展示并豁免 is_archived 隐藏，避免已归档+已屏蔽产生幽灵未读
			if !isSpamFilter {
				filterConds = append(filterConds, "COALESCE(sp.is_blocked, 0) = 0")
				if q.Archived {
					filterConds = append(filterConds, "COALESCE(sp.is_archived, 0) = 1")
				} else {
					filterConds = append(filterConds, "COALESCE(sp.is_archived, 0) = 0")
				}
			}
		}
		if len(filterConds) > 0 {
			filterSQL = " AND " + strings.Join(filterConds, " AND ")
		}
	}

	listSQL := fmt.Sprintf(`
		WITH agg AS (
			SELECT
				%s AS sender_key,
				COUNT(*) AS total_count,
				COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
				COALESCE(SUM(CASE WHEN (m.otp_code != '' OR m.verify_url != '') THEN 1 ELSE 0 END), 0) AS otp_count,
				COALESCE(SUM(CASE WHEN (m.otp_code != '' OR m.verify_url != '') AND m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_otp_count,
				COALESCE(SUM(CASE WHEN m.verify_url != '' THEN 1 ELSE 0 END), 0) AS verify_count,
				COALESCE(SUM(CASE WHEN m.direction = 'outbound' THEN 1 ELSE 0 END), 0) AS outbound_count,
				COALESCE(SUM(CASE WHEN m.is_starred = 1 THEN 1 ELSE 0 END), 0) AS starred_count,
				COUNT(DISTINCT m.account_id) AS account_count,
				GROUP_CONCAT(DISTINCT m.account_id) AS account_ids_csv,
				MAX(CASE WHEN m.direction != 'outbound' AND TRIM(m.from_name) != '' THEN m.from_name ELSE '' END) AS peer_name,
				MAX(CASE WHEN m.direction != 'outbound' AND TRIM(m.from_address) != '' THEN m.from_address ELSE '' END) AS peer_addr,
				MAX(printf('%%s|%%020d', COALESCE(m.received_at, ''), m.id)) AS latest_key,
				MAX(CASE WHEN m.is_read = 0 AND m.otp_code != '' AND m.received_at >= ? THEN printf('%%s|%%020d|%%s', COALESCE(m.received_at, ''), m.id, m.otp_code) ELSE '' END) AS fresh_otp_key
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s
			GROUP BY %s
		)
		SELECT
			agg.sender_key, agg.peer_name, agg.peer_addr,
			COALESCE(sp.is_pinned, 0), COALESCE(sp.is_muted, 0), COALESCE(sp.is_archived, 0), COALESCE(sp.is_blocked, 0),
			COALESCE(sp.category_override, ''), COALESCE(sp.scene_override, ''), COALESCE(sp.custom_name, ''),
			agg.total_count, agg.unread_count, agg.otp_count, agg.unread_otp_count,
			agg.verify_count, agg.outbound_count, agg.starred_count, agg.account_count,
			COALESCE(agg.account_ids_csv, ''),
			lm.id, lm.account_id, la.email, la.display_name,
			la.provider, lm.direction, lm.from_name, lm.from_address,
			lm.to_address, lm.subject, lm.snippet,
			lm.otp_code,
			COALESCE(agg.fresh_otp_key, ''),
			lm.verify_url,
			lm.received_at, lm.is_read, lm.is_starred, lm.has_attachments
		FROM agg
		JOIN messages lm ON lm.id = CAST(SUBSTR(agg.latest_key, -20) AS INTEGER)
		JOIN accounts la ON la.id = lm.account_id
		LEFT JOIN sender_prefs sp ON sp.sender_key = agg.sender_key
		WHERE 1=1%s
		ORDER BY COALESCE(sp.is_pinned, 0) DESC, sp.pinned_at DESC, lm.received_at DESC, lm.id DESC
	`, SenderKeyExpr, strings.Join(where, " AND "), SenderKeyExpr, filterSQL)

	freshCutoff := time.Now().Add(-15 * time.Minute).UTC()
	queryArgs := make([]any, 0, len(args)+1)
	queryArgs = append(queryArgs, freshCutoff)
	queryArgs = append(queryArgs, args...)

	queryCtx := context.Background()
	var cancel context.CancelFunc
	if strings.TrimSpace(q.Search) != "" {
		queryCtx, cancel = context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
	}
	rows, err := s.readDB.QueryContext(queryCtx, listSQL, queryArgs...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var otpBot OTPBotSummary
	var arch ArchivedSummary
	var counts CategoryCounts
	seenFeedsTotal := 0
	triageFeedCount := 0
	catFilter := strings.ToLower(strings.TrimSpace(q.Category))
	filtered := make([]SenderThread, 0)

	for rows.Next() {
		var t SenderThread
		var peerName, peerAddr, rawOverride, rawSceneOverride, rawCustomName, accCSV, latestFromName, latestFromAddr, latestToAddr, freshOTPKey string
		var pinned, muted, archived, blocked, unreadOTPCount, verifyCount, isRead, isStarred, hasAtt int
		if err := rows.Scan(
			&t.SenderKey, &peerName, &peerAddr, &pinned, &muted, &archived, &blocked, &rawOverride, &rawSceneOverride, &rawCustomName,
			&t.TotalCount, &t.UnreadCount, &t.OTPCount, &unreadOTPCount, &verifyCount, &t.OutboundCount,
			&t.StarredCount, &t.AccountCount, &accCSV,
			&t.LastMessageID, &t.LastAccountID, &t.LastAccountEmail, &t.LastAccountName, &t.LastAccountProvider,
			&t.LastDirection, &latestFromName, &latestFromAddr, &latestToAddr, &t.LastSubject, &t.LastSnippet,
			&t.LastOTPCode, &freshOTPKey, &t.LastVerifyURL, &t.LastReceivedAt, &isRead, &isStarred, &hasAtt,
		); err != nil {
			return nil, err
		}
		if t.LastOTPCode == "" && freshOTPKey != "" {
			if lastSep := strings.LastIndexByte(freshOTPKey, '|'); lastSep >= 0 && lastSep+1 < len(freshOTPKey) {
				t.LastOTPCode = freshOTPKey[lastSep+1:]
			}
		}

		isArchived := archived != 0
		isBlocked := blocked != 0
		if collectSidebar {
			otpBot.TotalCount += t.OTPCount
			otpBot.UnreadCount += unreadOTPCount
			if !isBlocked && isArchived {
				arch.ThreadCount++
				arch.UnreadCount += t.UnreadCount
			}
		}

		skNorm := strings.ToLower(strings.TrimSpace(t.SenderKey))
		accIDs := sortUniqueAccountIDs(parseAccountIDsCSV(accCSV))
		t.AccountIDs = accIDs
		addrForInfer := normalizeSenderPeerFields(&t, peerName, peerAddr, latestFromName, latestFromAddr, latestToAddr)
		if customName := NormalizeSenderAlias(rawCustomName); customName != "" &&
			!IsOfficialFeedbackAddress(t.SenderKey) &&
			!IsOfficialFeedbackAddress(t.SenderAddress) {
			t.CustomName = customName
			t.SenderName = customName
		}

		normOverride := strings.ToLower(strings.TrimSpace(rawOverride))
		if normOverride != "people" && normOverride != "feeds" {
			normOverride = ""
		}
		cat := InferSenderCategory(t.SenderKey, addrForInfer, normOverride, t.OTPCount, verifyCount, t.OutboundCount)
		if collectSidebar && !isBlocked && !isArchived && cat == "feeds" {
			seenFeedsTotal++
			if seenFeedsTotal <= 300 && pinned == 0 && t.StarredCount == 0 && triageFeedCount < 50 {
				triageFeedCount++
			}
		}

		folderIDs := make([]int64, 0)
		inTargetFolder := q.FolderID <= 0
		for i := range snaps {
			if snaps[i].matches(skNorm, addrForInfer, accIDs) {
				fid := snaps[i].folder.ID
				folderIDs = append(folderIDs, fid)
				if fid == q.FolderID {
					inTargetFolder = true
				}
				if collectSidebar && !isArchived && !isBlocked {
					snaps[i].folder.ThreadCount++
					snaps[i].folder.UnreadCount += t.UnreadCount
				}
			}
		}

		if targetFolderMissing || !inTargetFolder {
			continue
		}
		if !hasSearch && !isSpamFilter && (isBlocked || q.Archived != isArchived) {
			continue
		}
		switch filterNorm {
		case "unread":
			if t.UnreadCount <= 0 {
				continue
			}
		case "otp":
			if t.OTPCount <= 0 {
				continue
			}
		case "starred":
			if t.StarredCount <= 0 {
				continue
			}
		case "spam":
			// 垃圾箱条件下 base 已限定为垃圾邮件，无需二次过滤
		}

		t.FolderIDs = folderIDs
		t.CategoryOverride = normOverride
		normSceneOv := strings.ToLower(strings.TrimSpace(rawSceneOverride))
		if IsValidScene(normSceneOv) {
			t.SceneOverride = normSceneOv
		}

		t.Category = cat
		t.Scene = InferSenderScene(t.SenderKey, t.SenderName, addrForInfer, t.LastSubject, t.Category, t.SceneOverride, t.OTPCount, verifyCount)
		t.IsPinned = pinned != 0
		t.IsMuted = muted != 0
		t.IsArchived = isArchived
		t.IsBlocked = isBlocked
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
		return nil, err
	}

	if collectSidebar {
		s.fillLatestOTPBotFields(q.AccountID, &otpBot)
	}
	sortSenderThreads(filtered, q.SortBy)

	total := len(filtered)
	paged := []SenderThread{}
	if total > 0 && q.Offset < total {
		end := q.Offset + q.Limit
		if end > total {
			end = total
		}
		paged = filtered[q.Offset:end]
	}
	if q.AccountID > 0 && len(paged) > 0 {
		cond := sqlTGDefaultVisibleCondition("m")
		if isSpamFilter {
			cond = sqlSpamCondition("m")
		}
		s.hydrateCrossAccountIDs(paged, cond, q.AccountID)
	}
	if hasSearch && len(paged) > 0 {
		s.hydrateSenderThreadSearchContexts(queryCtx, paged, parsedSearch)
	}

	var triageCleanable *int
	if collectSidebar {
		cleanable := otpBot.UnreadCount + triageFeedCount
		triageCleanable = &cleanable
	}

	return &TGThreadsBundle{
		Mode:            "sender",
		Senders:         paged,
		Total:           total,
		OTPBot:          otpBot,
		Archived:        arch,
		CategoryCounts:  counts,
		CustomFolders:   exportCustomFoldersFromSnapshots(snaps),
		TriageCleanable: triageCleanable,
	}, nil
}

// hydrateSenderThreadSearchContexts 为搜索命中的当前页联系人会话补齐命中上下文摘要与命中来源标签（仅查询本页 LastMessageID，零全表开销）。
func (s *Store) hydrateSenderThreadSearchContexts(ctx context.Context, list []SenderThread, parsed ParsedSearchQuery) {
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

	placeholders := make([]string, 0, len(list))
	idArgs := make([]any, 0, len(list))
	for i := range list {
		if list[i].LastMessageID > 0 {
			placeholders = append(placeholders, "?")
			idArgs = append(idArgs, list[i].LastMessageID)
		}
	}
	if len(idArgs) == 0 {
		return
	}

	type extraRow struct {
		textBody          string
		translatedSubject string
		translatedBody    string
	}
	extras := make(map[int64]extraRow, len(idArgs))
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
		ex := extras[item.LastMessageID]
		var fields []string
		addField := func(f string) {
			for _, existing := range fields {
				if existing == f {
					return
				}
			}
			fields = append(fields, f)
		}

		if matchesAny(item.LastOTPCode, terms) {
			addField("otp")
		}
		if matchesAny(item.LastSubject, terms) {
			addField("subject")
		}
		if matchesAny(item.SenderName, fromCheckTerms) || matchesAny(item.SenderAddress, fromCheckTerms) {
			addField("from")
		}
		if item.CustomName != "" && matchesAny(item.CustomName, fromCheckTerms) {
			addField("alias")
		}

		var matchedAtt string
		for _, fn := range attsByMsg[item.LastMessageID] {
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
			if snip, ok := extractSearchContextSnippet(ex.translatedBody, terms, compiledRegexps, 120); ok {
				addField("translated")
				if translatedSnippet == "" {
					translatedSnippet = snip
				}
			}
		}

		var bodySnippet string
		if ex.textBody != "" {
			if snip, ok := extractSearchContextSnippet(ex.textBody, terms, compiledRegexps, 120); ok {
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

// GetTGTriagePlan 生成 TeleMail 一分钟快速分拣计划（未读验证码 + 未置顶未星标未归档通知订阅源）
func (s *Store) GetTGTriagePlan(accountID int64) (TGTriagePlan, error) {
	plan := TGTriagePlan{
		UnreadOTPIDs: []int64{},
		FeedSenders:  []TriageSenderCandidate{},
	}

	otpSQL := `
		SELECT m.id, m.received_at
		FROM messages m
		JOIN accounts a ON a.id = m.account_id
		WHERE m.is_deleted = 0 AND m.is_read = 0 AND (m.otp_code != '' OR m.verify_url != '')
	`
	var args []any
	if accountID > 0 {
		otpSQL += " AND m.account_id = ?"
		args = append(args, accountID)
	} else {
		otpSQL += " AND a.exclude_from_unified = 0"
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

	filterNorm := strings.ToLower(strings.TrimSpace(filter))
	isSpam := filterNorm == "spam"
	where := []string{"m.is_deleted = 0"}
	var args []any
	searchApplied, err := appendSearchCondition(&where, &args, search)
	if err != nil {
		return nil, err
	}
	if isSpam {
		where = append(where, sqlSpamCondition("m"))
	} else if !searchApplied {
		where = append(where, sqlTGDefaultVisibleCondition("m"))
	}
	if err != nil {
		return nil, err
	}
	whereSQL := strings.Join(where, " AND ")

	msgQuery := fmt.Sprintf(`
		WITH agg AS (
			SELECT
				m.account_id,
				COUNT(*) AS total_count,
				COALESCE(SUM(CASE WHEN m.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread_count,
				COALESCE(SUM(CASE WHEN (m.otp_code != '' OR m.verify_url != '') THEN 1 ELSE 0 END), 0) AS otp_count,
				COALESCE(SUM(CASE WHEN m.is_starred = 1 THEN 1 ELSE 0 END), 0) AS starred_count,
				MAX(printf('%%s|%%020d', COALESCE(m.received_at, ''), m.id)) AS latest_key
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s
			GROUP BY m.account_id
		),
		fresh_otp AS (
			SELECT m.account_id, m.otp_code, ROW_NUMBER() OVER (PARTITION BY m.account_id ORDER BY m.received_at DESC, m.id DESC) AS rn
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s AND m.is_read = 0 AND m.otp_code != '' AND m.received_at >= ?
		)
		SELECT
			agg.account_id, agg.total_count, agg.unread_count, agg.otp_count, agg.starred_count,
			lm.id, lm.direction, lm.from_name, lm.from_address, lm.subject,
			lm.snippet,
			COALESCE(NULLIF(lm.otp_code, ''), fresh_otp.otp_code, ''),
			lm.verify_url, lm.received_at,
			lm.is_read, lm.is_starred, lm.has_attachments
		FROM agg
		JOIN messages lm ON lm.id = CAST(SUBSTR(agg.latest_key, -20) AS INTEGER)
		LEFT JOIN fresh_otp ON fresh_otp.account_id = agg.account_id AND fresh_otp.rn = 1
	`, whereSQL, whereSQL)

	chFreshCutoff := time.Now().Add(-15 * time.Minute).UTC()
	chArgs := make([]any, 0, len(args)*2+1)
	chArgs = append(chArgs, args...)
	chArgs = append(chArgs, args...)
	chArgs = append(chArgs, chFreshCutoff)

	chCtx := context.Background()
	var chCancel context.CancelFunc
	if strings.TrimSpace(search) != "" {
		chCtx, chCancel = context.WithTimeout(context.Background(), 5*time.Second)
		defer chCancel()
	}
	rows, err := s.readDB.QueryContext(chCtx, msgQuery, chArgs...)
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

		switch filterNorm {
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
		case "spam":
			if ch.TotalCount == 0 {
				continue
			}
		}
		out = append(out, ch)
	}

	sort.SliceStable(out, func(i, j int) bool {
		ti := out[i].LastReceivedAt
		tj := out[j].LastReceivedAt
		if ti == nil {
			return false
		}
		if tj == nil {
			return true
		}
		return ti.After(*tj)
	})
	return out, nil
}
