package store

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// ErrInvalidSearchQuery 标识用户搜索算子中的无效参数（如语法错误或超长的正则表达式）。
var ErrInvalidSearchQuery = errors.New("查询参数错误")

// ParsedSearchQuery 保存搜索算子解析后的结构化过滤项与自由关键词。
type ParsedSearchQuery struct {
	Raw           string
	Terms         []string
	ExcludedTerms []string
	From          []string
	To            []string
	Subject       []string
	Body          []string
	Accounts      []string
	In            []string
	Filenames     []string
	Regexps       []string
	After         *time.Time
	Before        *time.Time
	HasAttachment bool
	HasOTP        bool
	HasVerify     bool
	IsRead        *bool
	IsStarred     *bool
	HasRegex      bool
	HasOR         bool
}

type searchClause struct {
	sql  string
	args []any
}

type searchToken struct {
	value         string
	quoted        bool
	negatedQuoted bool
}

type searchTermBuilder func(term string) (string, []any)

func isQuoteOpenRune(r rune) (closeRune rune, ok bool) {
	switch r {
	case '"':
		return '"', true
	case '\'':
		return '\'', true
	case '“':
		return '”', true
	case '‘':
		return '’', true
	default:
		return 0, false
	}
}

func canStartQuotedSegment(cur string) bool {
	if cur == "" {
		return true
	}
	if cur == "-" {
		return true
	}
	last, _ := utf8.DecodeLastRuneInString(cur)
	return last == ':' || last == '：'
}

// splitSearchTokensDetailed 按引号感知规则切分搜索词：
// - 支持英文 "..." / '...' 与中文 “...” / ‘...’
// - 仅在词首、负号后或算子冒号后开启引号，避免 O'Brien / don't 被误判为未闭合引号
// - 不把反斜杠当转义符、也不把 # 当注释起始（保留 re:\d{6} 与 #1234）
func splitSearchTokensDetailed(raw string) ([]searchToken, error) {
	var tokens []searchToken
	var cur strings.Builder
	inToken := false
	tokenQuoted := false
	tokenNegatedQuoted := false
	var closeQuote rune

	flush := func() {
		if inToken {
			tokens = append(tokens, searchToken{
				value:         cur.String(),
				quoted:        tokenQuoted,
				negatedQuoted: tokenNegatedQuoted,
			})
			cur.Reset()
			inToken = false
			tokenQuoted = false
			tokenNegatedQuoted = false
		}
	}

	for _, r := range raw {
		switch {
		case closeQuote != 0:
			if r == closeQuote || (closeQuote == '”' && r == '"') || (closeQuote == '’' && r == '\'') {
				closeQuote = 0
			} else {
				cur.WriteRune(r)
			}
		default:
			if cq, isQ := isQuoteOpenRune(r); isQ && canStartQuotedSegment(cur.String()) {
				closeQuote = cq
				inToken = true
				if cur.Len() == 0 {
					tokenQuoted = true
				} else if cur.String() == "-" {
					tokenNegatedQuoted = true
				}
				continue
			}
			if r == ' ' || r == '\t' || r == '\r' || r == '\n' || r == '\u3000' {
				flush()
			} else {
				cur.WriteRune(r)
				inToken = true
			}
		}
	}
	if closeQuote != 0 {
		return nil, errors.New("unclosed quote")
	}
	flush()
	return tokens, nil
}

// splitSearchTokens 保留纯字符串切片签名，供内部单测兼容调用。
func splitSearchTokens(raw string) ([]string, error) {
	detailed, err := splitSearchTokensDetailed(raw)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(detailed))
	for _, tk := range detailed {
		out = append(out, tk.value)
	}
	return out, nil
}

// ParseSearchQuery 按引号感知规则解析搜索串，未闭合引号时优雅降级为空白分词。
func ParseSearchQuery(raw string) (ParsedSearchQuery, error) {
	parsed, _, err := parseSearchQuery(raw, nil)
	return parsed, err
}

const (
	maxSearchQueryRawBytes = 512
	maxSearchRegexClauses  = 3
)

func parseSearchQuery(raw string, termBuilder searchTermBuilder) (ParsedSearchQuery, []searchClause, error) {
	return parseSearchQueryAt(raw, termBuilder, time.Now().UTC())
}

func parseSearchQueryAt(raw string, termBuilder searchTermBuilder, now time.Time) (ParsedSearchQuery, []searchClause, error) {
	cleaned := strings.ReplaceAll(raw, "\x00", "")
	parsed := ParsedSearchQuery{Raw: cleaned}
	trimmed := strings.TrimSpace(cleaned)
	if trimmed == "" {
		return parsed, nil, nil
	}
	if len(trimmed) > maxSearchQueryRawBytes {
		return parsed, nil, fmt.Errorf("%w: 搜索语句长度超出 %d 字节上限", ErrInvalidSearchQuery, maxSearchQueryRawBytes)
	}

	tokens, err := splitSearchTokensDetailed(trimmed)
	if err != nil {
		// 用户仍在输入未闭合引号时，不让搜索接口直接报错，回退至普通空白分词。
		fields := strings.Fields(trimmed)
		tokens = make([]searchToken, 0, len(fields))
		for _, f := range fields {
			tokens = append(tokens, searchToken{value: f})
		}
	}

	// 按顶层独立未加引号的 OR 切分分支（分支内为 AND，分支间为 OR）
	var groups [][]searchToken
	var curGroup []searchToken
	for _, tk := range tokens {
		v := strings.TrimSpace(tk.value)
		if v == "" {
			continue
		}
		if !tk.quoted && v == "OR" {
			if len(curGroup) > 0 {
				groups = append(groups, curGroup)
				curGroup = nil
			}
			continue
		}
		curGroup = append(curGroup, searchToken{
			value:         v,
			quoted:        tk.quoted,
			negatedQuoted: tk.negatedQuoted,
		})
	}
	if len(curGroup) > 0 {
		groups = append(groups, curGroup)
	}
	if len(groups) == 0 {
		return parsed, nil, nil
	}

	regexClauseCount := 0
	buildGroupClauses := func(group []searchToken) ([]searchClause, error) {
		var groupClauses []searchClause
		for _, tk := range group {
			token := tk.value
			negated := false
			body := token
			if !tk.quoted && strings.HasPrefix(body, "-") && len(body) > 1 {
				rest := strings.TrimSpace(body[1:])
				if rest != "" && !isAllDashes(rest) {
					negated = true
					body = rest
				}
			}

			if !tk.quoted && !tk.negatedQuoted {
				op, val, ok := splitKnownSearchOperator(body)
				if ok {
					cond, condArgs, hasCond, opErr := buildSearchOperatorClause(op, val, negated, &parsed, &regexClauseCount, now)
					if opErr != nil {
						return nil, opErr
					}
					if hasCond {
						if negated {
							cond = "NOT (" + cond + ")"
						}
						groupClauses = append(groupClauses, searchClause{sql: cond, args: condArgs})
					}
					continue
				}
			}

			term := body
			if negated {
				parsed.ExcludedTerms = append(parsed.ExcludedTerms, term)
			} else {
				parsed.Terms = append(parsed.Terms, term)
			}
			var cond string
			var condArgs []any
			if termBuilder != nil {
				cond, condArgs = termBuilder(term)
			} else {
				cond, condArgs = defaultSearchTermClause(term)
			}
			if cond != "" {
				if negated {
					cond = "NOT (" + cond + ")"
				}
				groupClauses = append(groupClauses, searchClause{sql: cond, args: condArgs})
			}
		}
		return groupClauses, nil
	}

	if len(groups) == 1 {
		clauses, gErr := buildGroupClauses(groups[0])
		if gErr != nil {
			return parsed, nil, gErr
		}
		return parsed, clauses, nil
	}

	var orParts []string
	var orArgs []any
	for _, g := range groups {
		gClauses, gErr := buildGroupClauses(g)
		if gErr != nil {
			return parsed, nil, gErr
		}
		if len(gClauses) == 0 {
			continue
		}
		andParts := make([]string, 0, len(gClauses))
		for _, c := range gClauses {
			andParts = append(andParts, c.sql)
			orArgs = append(orArgs, c.args...)
		}
		if len(andParts) == 1 {
			orParts = append(orParts, andParts[0])
		} else {
			orParts = append(orParts, "("+strings.Join(andParts, " AND ")+")")
		}
	}
	if len(orParts) == 0 {
		return parsed, nil, nil
	}
	if len(orParts) == 1 {
		return parsed, []searchClause{{sql: orParts[0], args: orArgs}}, nil
	}
	parsed.HasOR = true
	return parsed, []searchClause{{
		sql:  "(" + strings.Join(orParts, " OR ") + ")",
		args: orArgs,
	}}, nil
}

func isAllDashes(s string) bool {
	for _, r := range s {
		if r != '-' {
			return false
		}
	}
	return true
}

func buildSearchConditions(raw string) (conds []string, args []any, parsed ParsedSearchQuery, err error) {
	parsed, clauses, err := parseSearchQuery(raw, nil)
	if err != nil {
		return nil, nil, parsed, err
	}
	conds = make([]string, 0, len(clauses))
	for _, clause := range clauses {
		conds = append(conds, clause.sql)
		args = append(args, clause.args...)
	}
	return conds, args, parsed, nil
}

func buildSearchConditionsWithTermBuilder(raw string, termBuilder searchTermBuilder) ([]string, []any, error) {
	_, clauses, err := parseSearchQuery(raw, termBuilder)
	if err != nil {
		return nil, nil, err
	}
	conds := make([]string, 0, len(clauses))
	var args []any
	for _, clause := range clauses {
		conds = append(conds, clause.sql)
		args = append(args, clause.args...)
	}
	return conds, args, nil
}

func splitKnownSearchOperator(token string) (op, val string, ok bool) {
	// 兼容英文冒号 ':' 与中文全角冒号 '：'
	idx := -1
	sepLen := 1
	for i, r := range token {
		if r == ':' {
			idx = i
			sepLen = 1
			break
		}
		if r == '：' {
			idx = i
			sepLen = len("：")
			break
		}
	}
	if idx <= 0 {
		return "", "", false
	}
	op = strings.ToLower(strings.TrimSpace(token[:idx]))
	val = token[idx+sepLen:]
	switch op {
	case "from", "to", "subject", "subj",
		"body", "text",
		"account", "acc",
		"in", "folder",
		"has", "is",
		"after", "since", "before", "until",
		"newer_than", "older_than",
		"filename", "att",
		"re", "regex":
		return op, val, true
	default:
		return "", "", false
	}
}

// parseSearchDateExpr 支持绝对日期 (2026-01-15 / 2026-1-5 / 2026/01/15 / 2026-01) 与相对日期 (today / yesterday / 7d / 2w / 3m / 1y)。
func parseSearchDateExpr(val string, now time.Time) (time.Time, bool) {
	v := strings.ToLower(strings.TrimSpace(val))
	if v == "" {
		return time.Time{}, false
	}
	nowUTC := now.UTC()
	todayUTC := time.Date(nowUTC.Year(), nowUTC.Month(), nowUTC.Day(), 0, 0, 0, 0, time.UTC)

	switch v {
	case "today", "今天":
		return todayUTC, true
	case "yesterday", "昨天":
		return todayUTC.AddDate(0, 0, -1), true
	}

	// 相对时长：如 24h / 7d / 2w / 3m / 1y
	if len(v) >= 2 {
		unit := v[len(v)-1]
		numStr := v[:len(v)-1]
		if n, err := strconv.Atoi(numStr); err == nil && n > 0 && n <= 3650 {
			switch unit {
			case 'h':
				return nowUTC.Add(-time.Duration(n) * time.Hour), true
			case 'd':
				return nowUTC.AddDate(0, 0, -n), true
			case 'w':
				return nowUTC.AddDate(0, 0, -n*7), true
			case 'm':
				return nowUTC.AddDate(0, -n, 0), true
			case 'y':
				return nowUTC.AddDate(-n, 0, 0), true
			}
		}
	}

	norm := strings.ReplaceAll(v, "/", "-")
	for _, layout := range []string{"2006-01-02", "2006-1-2", "2006-01", "2006-1"} {
		if t, err := time.Parse(layout, norm); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

// asciiToLower 仅将 ASCII A-Z 转为小写，与 SQLite 内置 LOWER() 保持严格一致，
// 避免非 ASCII 大写字母（如 Überweisung、Élodie、МОСКВА）经 Go Unicode ToLower 后与 SQLite LOWER() 失配。
func asciiToLower(s string) string {
	hasUpper := false
	for i := 0; i < len(s); i++ {
		if s[i] >= 'A' && s[i] <= 'Z' {
			hasUpper = true
			break
		}
	}
	if !hasUpper {
		return s
	}
	buf := make([]byte, len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		buf[i] = c
	}
	return string(buf)
}

func likePatternLower(val string) string {
	return "%" + escapeSQLLike(asciiToLower(val)) + "%"
}

func likePatternRaw(val string) string {
	return "%" + escapeSQLLike(val) + "%"
}

func buildSearchOperatorClause(op, val string, negated bool, parsed *ParsedSearchQuery, regexClauseCount *int, now time.Time) (string, []any, bool, error) {
	val = strings.TrimSpace(val)
	switch op {
	case "from":
		if val == "" {
			return "", nil, false, nil
		}
		if !negated {
			parsed.From = append(parsed.From, val)
		}
		like := likePatternLower(val)
		aliasSub := fmt.Sprintf("(%s) IN (SELECT sender_key FROM sender_prefs WHERE custom_name != '' AND LOWER(custom_name) LIKE ? ESCAPE '\\')", SenderKeyExpr)
		return "(LOWER(m.from_address) LIKE ? ESCAPE '\\' OR LOWER(m.from_name) LIKE ? ESCAPE '\\' OR " + aliasSub + ")", []any{like, like, like}, true, nil
	case "to":
		if val == "" {
			return "", nil, false, nil
		}
		if !negated {
			parsed.To = append(parsed.To, val)
		}
		like := likePatternLower(val)
		return "(LOWER(m.to_address) LIKE ? ESCAPE '\\' OR LOWER(m.cc_address) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(m.delivered_to, '')) LIKE ? ESCAPE '\\')", []any{like, like, like}, true, nil
	case "subject", "subj":
		if val == "" {
			return "", nil, false, nil
		}
		if !negated {
			parsed.Subject = append(parsed.Subject, val)
		}
		like := likePatternLower(val)
		return "(LOWER(m.subject) LIKE ? ESCAPE '\\' OR (m.translated_subject != '' AND LOWER(m.translated_subject) LIKE ? ESCAPE '\\'))", []any{like, like}, true, nil
	case "body", "text":
		if val == "" {
			return "", nil, false, nil
		}
		if !negated {
			parsed.Body = append(parsed.Body, val)
		}
		like := likePatternLower(val)
		if utf8.RuneCountInString(val) >= 3 {
			escaped := "text_body : " + ftsPhraseQuery(val)
			return "(m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?) OR (m.translated_body != '' AND LOWER(m.translated_body) LIKE ? ESCAPE '\\') OR LOWER(m.snippet) LIKE ? ESCAPE '\\')",
				[]any{escaped, like, like}, true, nil
		}
		return "(LOWER(m.text_body) LIKE ? ESCAPE '\\' OR (m.translated_body != '' AND LOWER(m.translated_body) LIKE ? ESCAPE '\\') OR LOWER(m.snippet) LIKE ? ESCAPE '\\')",
			[]any{like, like, like}, true, nil
	case "account", "acc":
		if val == "" {
			return "", nil, false, nil
		}
		if !negated {
			parsed.Accounts = append(parsed.Accounts, val)
		}
		like := likePatternLower(val)
		return "(LOWER(a.email) LIKE ? ESCAPE '\\' OR LOWER(a.display_name) LIKE ? ESCAPE '\\')", []any{like, like}, true, nil
	case "in", "folder":
		v := strings.ToLower(val)
		switch v {
		case "inbox", "收件箱":
			if !negated {
				parsed.In = append(parsed.In, "inbox")
			}
			return "(" + sqlInboxCondition("m") + ")", nil, true, nil
		case "sent", "已发送", "发件箱":
			if !negated {
				parsed.In = append(parsed.In, "sent")
			}
			return "m.direction = 'outbound'", nil, true, nil
		case "spam", "junk", "垃圾", "垃圾箱":
			if !negated {
				parsed.In = append(parsed.In, "spam")
			}
			return "(" + sqlSpamCondition("m") + ")", nil, true, nil
		case "snoozed", "稍后", "稍后处理":
			if !negated {
				parsed.In = append(parsed.In, "snoozed")
			}
			return "m.snoozed_until > ?", []any{now.Unix()}, true, nil
		case "all", "anywhere", "全部":
			if !negated {
				parsed.In = append(parsed.In, "all")
			}
			return "1=1", nil, true, nil
		default:
			return "", nil, false, nil
		}
	case "has":
		switch strings.ToLower(val) {
		case "attachment", "att", "附件":
			parsed.HasAttachment = !negated
			return "m.has_attachments = 1", nil, true, nil
		case "otp", "code", "验证码":
			parsed.HasOTP = !negated
			return "m.otp_code != ''", nil, true, nil
		case "verify", "link", "链接", "确认链接":
			parsed.HasVerify = !negated
			return "m.verify_url != ''", nil, true, nil
		default:
			return "", nil, false, nil
		}
	case "is":
		switch strings.ToLower(val) {
		case "unread", "未读":
			isRead := negated
			parsed.IsRead = &isRead
			return "m.is_read = 0", nil, true, nil
		case "read", "已读":
			isRead := !negated
			parsed.IsRead = &isRead
			return "m.is_read = 1", nil, true, nil
		case "starred", "star", "星标":
			v := !negated
			parsed.IsStarred = &v
			return "m.is_starred = 1", nil, true, nil
		case "sent", "已发送":
			if !negated {
				parsed.In = append(parsed.In, "sent")
			}
			return "m.direction = 'outbound'", nil, true, nil
		case "spam", "junk", "垃圾":
			if !negated {
				parsed.In = append(parsed.In, "spam")
			}
			return "(" + sqlSpamCondition("m") + ")", nil, true, nil
		case "snoozed", "稍后":
			if !negated {
				parsed.In = append(parsed.In, "snoozed")
			}
			return "m.snoozed_until > ?", []any{now.Unix()}, true, nil
		default:
			return "", nil, false, nil
		}
	case "after", "since", "newer_than", "before", "until", "older_than":
		parsedDate, ok := parseSearchDateExpr(val, now)
		if !ok {
			// 日期输入到一半时不阻塞整条搜索，跳过该算子即可。
			return "", nil, false, nil
		}
		if op == "after" || op == "since" || op == "newer_than" {
			if !negated {
				t := parsedDate
				parsed.After = &t
			}
			return "m.received_at >= ?", []any{parsedDate}, true, nil
		}
		if !negated {
			t := parsedDate
			parsed.Before = &t
		}
		return "m.received_at < ?", []any{parsedDate}, true, nil
	case "filename", "att":
		if val == "" {
			return "", nil, false, nil
		}
		if !negated {
			parsed.Filenames = append(parsed.Filenames, val)
		}
		if utf8.RuneCountInString(val) >= 3 {
			return "EXISTS (SELECT 1 FROM attachments att JOIN attachments_fts fts ON fts.rowid = att.id WHERE att.message_id = m.id AND att.is_inline = 0 AND attachments_fts MATCH ?)",
				[]any{ftsPhraseQuery(val)}, true, nil
		}
		return "EXISTS (SELECT 1 FROM attachments att WHERE att.message_id = m.id AND att.is_inline = 0 AND LOWER(att.filename) LIKE ? ESCAPE '\\')",
			[]any{likePatternLower(val)}, true, nil
	case "re", "regex":
		if len(val) == 0 {
			return "", nil, false, fmt.Errorf("%w: 正则表达式不能为空", ErrInvalidSearchQuery)
		}
		if len(val) > sqliteRegexpMaxPatternBytes {
			return "", nil, false, fmt.Errorf("%w: 正则表达式长度超出 %d 字符上限", ErrInvalidSearchQuery, sqliteRegexpMaxPatternBytes)
		}
		if *regexClauseCount >= maxSearchRegexClauses {
			return "", nil, false, fmt.Errorf("%w: 单次查询最多允许 %d 个正则算子", ErrInvalidSearchQuery, maxSearchRegexClauses)
		}
		if _, compileErr := compileCachedSQLiteRegexp(val); compileErr != nil {
			return "", nil, false, compileErr
		}
		*regexClauseCount++
		parsed.HasRegex = true
		if !negated {
			parsed.Regexps = append(parsed.Regexps, val)
		}
		return "(regexp(?, m.subject) = 1 OR regexp(?, SUBSTR(m.text_body, 1, 65536)) = 1 OR (m.translated_subject != '' AND regexp(?, m.translated_subject) = 1) OR (m.translated_body != '' AND regexp(?, SUBSTR(m.translated_body, 1, 65536)) = 1) OR regexp(?, m.from_address) = 1 OR EXISTS (SELECT 1 FROM attachments att WHERE att.message_id = m.id AND att.is_inline = 0 AND regexp(?, att.filename) = 1))",
			[]any{val, val, val, val, val, val}, true, nil
	default:
		return "", nil, false, nil
	}
}

func ftsPhraseQuery(term string) string {
	clean := strings.ReplaceAll(term, "\x00", "")
	return `"` + strings.ReplaceAll(clean, `"`, `""`) + `"`
}

func defaultSearchTermClause(term string) (string, []any) {
	likeLower := likePatternLower(term)
	aliasSub := fmt.Sprintf("(%s) IN (SELECT sender_key FROM sender_prefs WHERE custom_name != '' AND LOWER(custom_name) LIKE ? ESCAPE '\\')", SenderKeyExpr)
	if utf8.RuneCountInString(term) >= 3 {
		escaped := ftsPhraseQuery(term)
		return "(m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?) OR LOWER(a.email) LIKE ? ESCAPE '\\' OR (m.cc_address != '' AND LOWER(m.cc_address) LIKE ? ESCAPE '\\') OR (COALESCE(m.delivered_to, '') != '' AND LOWER(m.delivered_to) LIKE ? ESCAPE '\\') OR (m.translated_subject != '' AND LOWER(m.translated_subject) LIKE ? ESCAPE '\\') OR (m.translated_body != '' AND LOWER(m.translated_body) LIKE ? ESCAPE '\\') OR " + aliasSub + " OR EXISTS (SELECT 1 FROM attachments att JOIN attachments_fts fts ON fts.rowid = att.id WHERE att.message_id = m.id AND att.is_inline = 0 AND attachments_fts MATCH ?))",
			[]any{escaped, likeLower, likeLower, likeLower, likeLower, likeLower, likeLower, escaped}
	}
	return "(LOWER(m.subject) LIKE ? ESCAPE '\\' OR LOWER(m.from_name) LIKE ? ESCAPE '\\' OR LOWER(m.from_address) LIKE ? ESCAPE '\\' OR LOWER(m.to_address) LIKE ? ESCAPE '\\' OR (m.cc_address != '' AND LOWER(m.cc_address) LIKE ? ESCAPE '\\') OR (COALESCE(m.delivered_to, '') != '' AND LOWER(m.delivered_to) LIKE ? ESCAPE '\\') OR LOWER(m.text_body) LIKE ? ESCAPE '\\' OR (m.translated_subject != '' AND LOWER(m.translated_subject) LIKE ? ESCAPE '\\') OR (m.translated_body != '' AND LOWER(m.translated_body) LIKE ? ESCAPE '\\') OR LOWER(m.snippet) LIKE ? ESCAPE '\\' OR m.otp_code LIKE ? ESCAPE '\\' OR LOWER(a.email) LIKE ? ESCAPE '\\' OR " + aliasSub + " OR EXISTS (SELECT 1 FROM attachments att WHERE att.message_id = m.id AND att.is_inline = 0 AND LOWER(att.filename) LIKE ? ESCAPE '\\'))",
		[]any{likeLower, likeLower, likeLower, likeLower, likeLower, likeLower, likeLower, likeLower, likeLower, likeLower, likePatternRaw(term), likeLower, likeLower, likeLower}
}

// buildRelevanceScoreSQL 根据解析出的关键词与算子生成 SQLite 相关性打分表达式（高分优先）。
func buildRelevanceScoreSQL(parsed ParsedSearchQuery) (string, []any) {
	var scoreTerms []string
	var scoreArgs []any

	seen := make(map[string]struct{})
	addWeighted := func(term string, weight int, colExpr string) {
		scoreTerms = append(scoreTerms, fmt.Sprintf("(CASE WHEN %s THEN %d ELSE 0 END)", colExpr, weight))
	}

	// 自由词权重：验证码精确(120) > 主题/译文主题(85) > 发件人/备注(70) > 摘要/正文(30) > 附件名(45)
	for _, t := range parsed.Terms {
		norm := asciiToLower(strings.TrimSpace(t))
		if norm == "" {
			continue
		}
		if _, dup := seen["term:"+norm]; dup {
			continue
		}
		seen["term:"+norm] = struct{}{}
		if len(seen) > 8 {
			break
		}
		like := likePatternLower(norm)
		addWeighted(norm, 120, "m.otp_code != '' AND LOWER(m.otp_code) = ?")
		scoreArgs = append(scoreArgs, norm)

		addWeighted(norm, 85, "LOWER(m.subject) LIKE ? ESCAPE '\\' OR (m.translated_subject != '' AND LOWER(m.translated_subject) LIKE ? ESCAPE '\\')")
		scoreArgs = append(scoreArgs, like, like)

		addWeighted(norm, 70, "LOWER(m.from_name) LIKE ? ESCAPE '\\' OR LOWER(m.from_address) LIKE ? ESCAPE '\\'")
		scoreArgs = append(scoreArgs, like, like)

		addWeighted(norm, 45, "EXISTS (SELECT 1 FROM attachments att WHERE att.message_id = m.id AND att.is_inline = 0 AND LOWER(att.filename) LIKE ? ESCAPE '\\')")
		scoreArgs = append(scoreArgs, like)

		addWeighted(norm, 30, "LOWER(m.snippet) LIKE ? ESCAPE '\\'")
		scoreArgs = append(scoreArgs, like)
	}

	subjectScored := 0
	for _, s := range parsed.Subject {
		norm := asciiToLower(strings.TrimSpace(s))
		if norm == "" {
			continue
		}
		if _, dup := seen["subject:"+norm]; dup {
			continue
		}
		seen["subject:"+norm] = struct{}{}
		subjectScored++
		if subjectScored > 6 {
			break
		}
		like := likePatternLower(norm)
		addWeighted(norm, 90, "LOWER(m.subject) LIKE ? ESCAPE '\\' OR (m.translated_subject != '' AND LOWER(m.translated_subject) LIKE ? ESCAPE '\\')")
		scoreArgs = append(scoreArgs, like, like)
	}

	fromScored := 0
	for _, f := range parsed.From {
		norm := asciiToLower(strings.TrimSpace(f))
		if norm == "" {
			continue
		}
		if _, dup := seen["from:"+norm]; dup {
			continue
		}
		seen["from:"+norm] = struct{}{}
		fromScored++
		if fromScored > 6 {
			break
		}
		like := likePatternLower(norm)
		addWeighted(norm, 80, "LOWER(m.from_address) LIKE ? ESCAPE '\\' OR LOWER(m.from_name) LIKE ? ESCAPE '\\'")
		scoreArgs = append(scoreArgs, like, like)
	}

	if len(scoreTerms) == 0 {
		return "", nil
	}
	return "(" + strings.Join(scoreTerms, " + ") + ")", scoreArgs
}

// collectHighlightTermsForSnippet 汇总用于提取命中上下文窗口的检索词（含自由词、主题、正文、发件人、附件名）。
func (p ParsedSearchQuery) collectSnippetTerms() []string {
	raw := make([]string, 0, len(p.Terms)+len(p.Subject)+len(p.Body)+len(p.Filenames))
	raw = append(raw, p.Terms...)
	raw = append(raw, p.Subject...)
	raw = append(raw, p.Body...)
	raw = append(raw, p.Filenames...)
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, t := range raw {
		clean := strings.TrimSpace(t)
		if clean == "" {
			continue
		}
		k := strings.ToLower(clean)
		if _, ok := seen[k]; ok {
			continue
		}
		seen[k] = struct{}{}
		out = append(out, clean)
	}
	return out
}

// extractSearchContextSnippet 从长文本中精准截取包含首个命中词或正则的上下文摘要窗口（按 rune 边界安全截断）。
func extractSearchContextSnippet(text string, terms []string, regexps []*regexp.Regexp, maxRunes int) (string, bool) {
	cleaned := collapseWhitespaceForSnippet(text)
	if cleaned == "" {
		return "", false
	}
	lowerText := strings.ToLower(cleaned)
	matchByteStart := -1
	matchByteEnd := -1

	for _, term := range terms {
		lt := strings.ToLower(strings.TrimSpace(term))
		if lt == "" {
			continue
		}
		if idx := strings.Index(lowerText, lt); idx >= 0 {
			if matchByteStart < 0 || idx < matchByteStart {
				matchByteStart = idx
				matchByteEnd = idx + len(lt)
			}
		}
	}
	if matchByteStart < 0 {
		for _, re := range regexps {
			if loc := re.FindStringIndex(cleaned); loc != nil {
				if matchByteStart < 0 || loc[0] < matchByteStart {
					matchByteStart = loc[0]
					matchByteEnd = loc[1]
				}
			}
		}
	}
	if matchByteStart < 0 {
		return "", false
	}

	// 将字节偏移映射为 rune 偏移（注意 strings.ToLower 对某些特殊字符长度可能微变，先用安全夹紧）
	if matchByteStart > len(cleaned) {
		matchByteStart = len(cleaned)
	}
	if matchByteEnd > len(cleaned) {
		matchByteEnd = len(cleaned)
	}
	startRune := utf8.RuneCountInString(cleaned[:matchByteStart])
	endRune := utf8.RuneCountInString(cleaned[:matchByteEnd])
	runes := []rune(cleaned)
	total := len(runes)
	if maxRunes <= 24 {
		maxRunes = 132
	}
	if total <= maxRunes {
		return cleaned, true
	}

	lead := 34
	winStart := startRune - lead
	if winStart < 0 {
		winStart = 0
	}
	winEnd := winStart + maxRunes
	if winEnd < endRune+12 {
		winEnd = endRune + 12
		if winEnd-winStart > maxRunes {
			winStart = winEnd - maxRunes
			if winStart < 0 {
				winStart = 0
			}
		}
	}
	if winEnd > total {
		winEnd = total
		winStart = total - maxRunes
		if winStart < 0 {
			winStart = 0
		}
	}

	// 尝试在左侧空格/标点边界微调，避免把英文单词从中间劈开
	if winStart > 0 && winStart < startRune {
		for shift := 0; shift < 12 && winStart+shift < startRune; shift++ {
			r := runes[winStart+shift]
			if unicode.IsSpace(r) {
				winStart = winStart + shift + 1
				break
			}
		}
	}

	snippet := strings.TrimSpace(string(runes[winStart:winEnd]))
	if winStart > 0 {
		snippet = "…" + snippet
	}
	if winEnd < total {
		snippet = snippet + "…"
	}
	return snippet, true
}

func collapseWhitespaceForSnippet(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(min(len(raw), 2048))
	lastSpace := true
	// 只扫描前 64 KiB，避免超大纯文本邮件阻塞摘要提取
	limit := len(raw)
	if limit > 65536 {
		limit = 65536
		for limit > 0 && !utf8.RuneStart(raw[limit]) {
			limit--
		}
	}
	for _, r := range raw[:limit] {
		if unicode.IsSpace(r) || r == '\u200b' || r == '\ufeff' {
			if !lastSpace {
				b.WriteByte(' ')
				lastSpace = true
			}
			continue
		}
		b.WriteRune(r)
		lastSpace = false
	}
	return strings.TrimSpace(b.String())
}
