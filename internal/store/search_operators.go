package store

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// ErrInvalidSearchQuery 标识用户搜索算子中的无效参数（如语法错误或超长的正则表达式）。
var ErrInvalidSearchQuery = errors.New("查询参数错误")

// ParsedSearchQuery 保存搜索算子解析后的结构化过滤项与自由关键词。
type ParsedSearchQuery struct {
	Raw           string
	Terms         []string
	From          []string
	To            []string
	Subject       []string
	Filenames     []string
	Regexps       []string
	After         *time.Time
	Before        *time.Time
	HasAttachment bool
	HasOTP        bool
	IsRead        *bool
	IsStarred     *bool
	HasRegex      bool
}

type searchClause struct {
	sql  string
	args []any
}

type searchTermBuilder func(term string) (string, []any)

// splitSearchTokens 按引号感知规则切分搜索词：双引号/单引号包裹的短语保留内部空格，
// 但不把反斜杠当转义符、也不把 # 当注释起始（这两点是 google/shlex 的默认行为，
// 会静默吞掉 re:\d{6} 里的反斜杠并让 #1234 整句分词为空）。
func splitSearchTokens(raw string) ([]string, error) {
	var tokens []string
	var cur strings.Builder
	inToken := false
	var quote rune
	flush := func() {
		if inToken {
			tokens = append(tokens, cur.String())
			cur.Reset()
			inToken = false
		}
	}
	for _, r := range raw {
		switch {
		case quote != 0:
			if r == quote {
				quote = 0
			} else {
				cur.WriteRune(r)
			}
		case r == '"' || r == '\'':
			quote = r
			inToken = true
		case r == ' ' || r == '\t' || r == '\r' || r == '\n' || r == '\u3000':
			flush()
		default:
			cur.WriteRune(r)
			inToken = true
		}
	}
	if quote != 0 {
		return nil, errors.New("unclosed quote")
	}
	flush()
	return tokens, nil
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
	cleaned := strings.ReplaceAll(raw, "\x00", "")
	parsed := ParsedSearchQuery{Raw: cleaned}
	trimmed := strings.TrimSpace(cleaned)
	if trimmed == "" {
		return parsed, nil, nil
	}
	if len(trimmed) > maxSearchQueryRawBytes {
		return parsed, nil, fmt.Errorf("%w: 搜索语句长度超出 %d 字节上限", ErrInvalidSearchQuery, maxSearchQueryRawBytes)
	}

	tokens, err := splitSearchTokens(trimmed)
	if err != nil {
		// 用户仍在输入未闭合引号时，不让搜索接口直接报错，回退至普通空白分词。
		tokens = strings.Fields(trimmed)
	}

	var clauses []searchClause
	for _, rawToken := range tokens {
		token := strings.TrimSpace(rawToken)
		if token == "" {
			continue
		}

		negated := false
		body := token
		if strings.HasPrefix(body, "-") && len(body) > 1 {
			if _, _, ok := splitKnownSearchOperator(body[1:]); ok {
				negated = true
				body = body[1:]
			}
		}

		op, val, ok := splitKnownSearchOperator(body)
		if ok {
			cond, condArgs, hasCond, opErr := buildSearchOperatorClause(op, val, negated, &parsed)
			if opErr != nil {
				return parsed, nil, opErr
			}
			if hasCond {
				if negated {
					cond = "NOT (" + cond + ")"
				}
				clauses = append(clauses, searchClause{sql: cond, args: condArgs})
			}
			continue
		}

		parsed.Terms = append(parsed.Terms, token)
		if termBuilder != nil {
			cond, condArgs := termBuilder(token)
			if cond != "" {
				clauses = append(clauses, searchClause{sql: cond, args: condArgs})
			}
			continue
		}
		cond, condArgs := defaultSearchTermClause(token)
		clauses = append(clauses, searchClause{sql: cond, args: condArgs})
	}
	return parsed, clauses, nil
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
	idx := strings.IndexByte(token, ':')
	if idx <= 0 {
		return "", "", false
	}
	op = strings.ToLower(token[:idx])
	val = token[idx+1:]
	switch op {
	case "from", "to", "subject",
		"has", "is",
		"after", "since", "before", "until",
		"filename", "att",
		"re", "regex":
		return op, val, true
	default:
		return "", "", false
	}
}

func buildSearchOperatorClause(op, val string, negated bool, parsed *ParsedSearchQuery) (string, []any, bool, error) {
	val = strings.TrimSpace(val)
	switch op {
	case "from":
		if val == "" {
			return "", nil, false, nil
		}
		if !negated {
			parsed.From = append(parsed.From, val)
		}
		like := "%" + strings.ToLower(val) + "%"
		return "(LOWER(m.from_address) LIKE ? OR LOWER(m.from_name) LIKE ?)", []any{like, like}, true, nil
	case "to":
		if val == "" {
			return "", nil, false, nil
		}
		if !negated {
			parsed.To = append(parsed.To, val)
		}
		like := "%" + strings.ToLower(val) + "%"
		return "(LOWER(m.to_address) LIKE ? OR LOWER(m.cc_address) LIKE ? OR LOWER(COALESCE(m.delivered_to, '')) LIKE ?)", []any{like, like, like}, true, nil
	case "subject":
		if val == "" {
			return "", nil, false, nil
		}
		if !negated {
			parsed.Subject = append(parsed.Subject, val)
		}
		return "LOWER(m.subject) LIKE ?", []any{"%" + strings.ToLower(val) + "%"}, true, nil
	case "has":
		switch strings.ToLower(val) {
		case "attachment", "att":
			parsed.HasAttachment = !negated
			return "m.has_attachments = 1", nil, true, nil
		case "otp", "code":
			parsed.HasOTP = !negated
			return "m.otp_code != ''", nil, true, nil
		default:
			return "", nil, false, nil
		}
	case "is":
		switch strings.ToLower(val) {
		case "unread":
			isRead := negated
			parsed.IsRead = &isRead
			return "m.is_read = 0", nil, true, nil
		case "read":
			isRead := !negated
			parsed.IsRead = &isRead
			return "m.is_read = 1", nil, true, nil
		case "starred":
			v := !negated
			parsed.IsStarred = &v
			return "m.is_starred = 1", nil, true, nil
		default:
			return "", nil, false, nil
		}
	case "after", "since", "before", "until":
		parsedDate, pErr := time.Parse("2006-01-02", val)
		if pErr != nil {
			// 日期输入到一半时不阻塞整条搜索，跳过该算子即可。
			return "", nil, false, nil
		}
		parsedDate = parsedDate.UTC()
		if op == "after" || op == "since" {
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
		return "EXISTS (SELECT 1 FROM attachments att WHERE att.message_id = m.id AND att.is_inline = 0 AND att.filename LIKE ?)",
			[]any{"%" + val + "%"}, true, nil
	case "re", "regex":
		if len(val) == 0 {
			return "", nil, false, fmt.Errorf("%w: 正则表达式不能为空", ErrInvalidSearchQuery)
		}
		if len(val) > 256 {
			return "", nil, false, fmt.Errorf("%w: 正则表达式长度超出 256 字符上限", ErrInvalidSearchQuery)
		}
		if len(parsed.Regexps) >= maxSearchRegexClauses {
			return "", nil, false, fmt.Errorf("%w: 单次查询最多允许 %d 个正则算子", ErrInvalidSearchQuery, maxSearchRegexClauses)
		}
		if _, compileErr := regexp.Compile(val); compileErr != nil {
			return "", nil, false, fmt.Errorf("%w: 无效的正则表达式: %v", ErrInvalidSearchQuery, compileErr)
		}
		parsed.HasRegex = true
		parsed.Regexps = append(parsed.Regexps, val)
		return "(regexp(?, m.subject) = 1 OR regexp(?, SUBSTR(m.text_body, 1, 65536)) = 1 OR regexp(?, m.from_address) = 1 OR EXISTS (SELECT 1 FROM attachments att WHERE att.message_id = m.id AND att.is_inline = 0 AND regexp(?, att.filename) = 1))",
			[]any{val, val, val, val}, true, nil
	default:
		return "", nil, false, nil
	}
}

func ftsPhraseQuery(term string) string {
	clean := strings.ReplaceAll(term, "\x00", "")
	return `"` + strings.ReplaceAll(clean, `"`, `""`) + `"`
}

func defaultSearchTermClause(term string) (string, []any) {
	if utf8.RuneCountInString(term) >= 3 {
		escaped := ftsPhraseQuery(term)
		like := "%" + term + "%"
		return "(m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?) OR a.email LIKE ? OR m.cc_address LIKE ? OR EXISTS (SELECT 1 FROM attachments att JOIN attachments_fts fts ON fts.rowid = att.id WHERE att.message_id = m.id AND att.is_inline = 0 AND attachments_fts MATCH ?))",
			[]any{escaped, like, like, escaped}
	}
	like := "%" + term + "%"
	return "(m.subject LIKE ? OR m.from_name LIKE ? OR m.from_address LIKE ? OR m.to_address LIKE ? OR m.cc_address LIKE ? OR m.text_body LIKE ? OR m.otp_code LIKE ? OR a.email LIKE ? OR EXISTS (SELECT 1 FROM attachments att WHERE att.message_id = m.id AND att.is_inline = 0 AND att.filename LIKE ?))",
		[]any{like, like, like, like, like, like, like, like, like}
}
