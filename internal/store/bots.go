package store

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/mail"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"mailbox-hub/internal/otp"
)

var reBotUsername = regexp.MustCompile(`^[a-z0-9_]{3,32}$`)

// AgentBot 表示在 /tg 站内通过 @BotFather 交互或侧栏创建的零正文隔离子 Bot 令牌配置
type AgentBot struct {
	ID             int64     `json:"id"`
	Name           string    `json:"name"`
	Username       string    `json:"username"` // 不含 @ 前缀的小写唯一标识，如 claude_code_bot
	TokenMasked    string    `json:"token_masked"`
	AllowedTargets string    `json:"allowed_targets"` // "*" 或逗号分隔的邮箱/通配符列表（如 "*@catchall.dev, dev@example.com"）
	Enabled        bool      `json:"enabled"`
	LastOffset     int64     `json:"last_offset"`
	ExtractCount   int64     `json:"extract_count"`
	LastUsedAt     int64     `json:"last_used_at,omitempty"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}

// AgentBotCreateInput 创建子 Bot 的请求参数
type AgentBotCreateInput struct {
	Name           string `json:"name"`
	Username       string `json:"username"`
	AllowedTargets string `json:"allowed_targets"`
}

// BotAuditLog 记录一次子 Bot 经零信件内容隔离舱（Zero-Content Airlock）发起的接码或越权拦截审计记录
type BotAuditLog struct {
	ID           int64     `json:"id"`
	BotID        int64     `json:"bot_id"`
	BotUsername  string    `json:"bot_username"`
	Action       string    `json:"action"` // wait | list | getUpdates | getMe
	ClientIP     string    `json:"client_ip"`
	TargetFilter string    `json:"target_filter,omitempty"`
	DomainFilter string    `json:"domain_filter,omitempty"`
	MatchedTo    string    `json:"matched_to,omitempty"`
	Platform     string    `json:"platform,omitempty"`
	MessageID    int64     `json:"message_id,omitempty"`
	Found        bool      `json:"found"`
	Consumed     bool      `json:"consumed"`
	Blocked      bool      `json:"blocked"`
	BlockReason  string    `json:"block_reason,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
}

// AirlockOTPQuery 零正文隔离舱的确定性凭据查询条件（禁止按主题/正文自由文本模糊搜索）
type AirlockOTPQuery struct {
	Bot        AgentBot
	ToEmail    string
	Domain     string
	Platform   string
	AfterID    int64
	Since      time.Time
	FreshOnly  bool
	Unconsumed bool
	Consume    bool
	Limit      int
	Ascending  bool // getUpdates 按 update_id 升序返回以便客户端推进 offset
}

// AirlockOTPItem 零信件内容隔离舱输出结构：硬编码物理剥离 subject / from_name / snippet / body / attachments
type AirlockOTPItem struct {
	UpdateID   int64     `json:"update_id"`
	OTPCode    string    `json:"otp_code"`
	VerifyURL  string    `json:"verify_url,omitempty"`
	Platform   string    `json:"platform,omitempty"`
	FromDomain string    `json:"from_domain,omitempty"`
	ToAddress  string    `json:"to_address"`
	ReceivedAt time.Time `json:"received_at"`
	TTLSeconds int       `json:"ttl_sec"`
	IsFresh    bool      `json:"is_fresh"`
	Consumed   bool      `json:"consumed"`
	ConsumedBy string    `json:"consumed_by,omitempty"`
}

func hashBotToken(raw string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(raw)))
	return hex.EncodeToString(sum[:])
}

func generateBotSecret(botID int64) (plainToken, tokenHash, tokenMasked string, err error) {
	buf := make([]byte, 18)
	if _, err := rand.Read(buf); err != nil {
		return "", "", "", fmt.Errorf("生成安全随机令牌失败: %w", err)
	}
	secretHex := hex.EncodeToString(buf)
	plainToken = fmt.Sprintf("mhb_%d_%s", botID, secretHex)
	tokenHash = hashBotToken(plainToken)
	tokenMasked = fmt.Sprintf("mhb_%d_%s••••••••%s", botID, secretHex[:4], secretHex[len(secretHex)-4:])
	return plainToken, tokenHash, tokenMasked, nil
}

// NormalizeBotUsername 规范化并校验子 Bot 用户名（自动去除前导 @，补齐 _bot 后缀）
func NormalizeBotUsername(rawName, rawUsername string) (string, error) {
	u := strings.ToLower(strings.TrimSpace(rawUsername))
	u = strings.TrimPrefix(u, "@")
	if u == "" {
		// 若未显式传 username，从名称中的 ASCII 字母数字派生或生成通用前缀
		var sb strings.Builder
		lastUnderscore := false
		for _, r := range strings.ToLower(strings.TrimSpace(rawName)) {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
				sb.WriteRune(r)
				lastUnderscore = false
			} else if !lastUnderscore && sb.Len() > 0 {
				sb.WriteByte('_')
				lastUnderscore = true
			}
		}
		u = strings.Trim(sb.String(), "_")
		if len(u) < 3 {
			b := make([]byte, 3)
			_, _ = rand.Read(b)
			u = "agent_" + hex.EncodeToString(b)
		}
	}
	u = strings.ReplaceAll(u, "-", "_")
	if !strings.HasSuffix(u, "_bot") && !strings.HasSuffix(u, "bot") {
		if len(u) > 28 {
			u = u[:28]
		}
		u = strings.TrimRight(u, "_") + "_bot"
	}
	if !reBotUsername.MatchString(u) {
		return "", errors.New("Bot 用户名须由 3～32 位小写字母、数字或下划线组成（如 claude_code_bot）")
	}
	if u == "otp_bot" || u == "feedback_bot" || u == "botfather" {
		return "", errors.New("该用户名属于系统内置保留标识，请换一个名称")
	}
	return u, nil
}

// NormalizeAllowedTargets 规范化子 Bot 允许接码的邮箱白名单（空串或 * 视为全部邮箱）
func NormalizeAllowedTargets(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "*" || strings.EqualFold(trimmed, "all") {
		return "*"
	}
	parts := strings.FieldsFunc(trimmed, func(r rune) bool {
		return r == ',' || r == ';' || r == '；' || r == '\n'
	})
	seen := make(map[string]struct{}, len(parts))
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		item := strings.ToLower(strings.Trim(strings.TrimSpace(p), "\"'<> "))
		if item == "" {
			continue
		}
		if item == "*" || item == "all" {
			return "*"
		}
		if strings.HasPrefix(item, "@") {
			item = "*" + item
		}
		if !strings.Contains(item, "@") && strings.Contains(item, ".") {
			item = "*@" + item
		}
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		out = append(out, item)
	}
	if len(out) == 0 {
		return "*"
	}
	return strings.Join(out, ", ")
}

// IsEmailAllowedByTargets 判断给定收件邮箱地址是否命中子 Bot 的白名单规则
func IsEmailAllowedByTargets(allowedTargets, emailAddr string) bool {
	normTargets := strings.TrimSpace(allowedTargets)
	if normTargets == "" || normTargets == "*" {
		return true
	}
	cand := strings.ToLower(strings.Trim(strings.TrimSpace(emailAddr), "\"'<> "))
	if cand == "" || !strings.Contains(cand, "@") {
		return false
	}
	for _, rawRule := range strings.Split(normTargets, ",") {
		rule := strings.ToLower(strings.TrimSpace(rawRule))
		if rule == "" {
			continue
		}
		if rule == "*" {
			return true
		}
		if strings.HasPrefix(rule, "*@") && !strings.Contains(rule[2:], "*") {
			at := strings.LastIndexByte(cand, '@')
			if at > 0 {
				dom := cand[at+1:]
				ruleDom := rule[2:]
				if dom == ruleDom || strings.HasSuffix(dom, "."+ruleDom) {
					return true
				}
			}
			continue
		}
		if !strings.Contains(rule, "*") {
			if cand == rule {
				return true
			}
			// 若白名单配置了 user@gmail.com，自动兼容 user+tag@gmail.com 子别名
			if at := strings.LastIndexByte(cand, '@'); at > 0 {
				local, dom := cand[:at], cand[at+1:]
				if plus := strings.IndexByte(local, '+'); plus > 0 {
					if local[:plus]+"@"+dom == rule {
						return true
					}
				}
			}
			continue
		}
		if wildcardLinearMatch(rule, cand) {
			return true
		}
	}
	return false
}

func stripQuotedDisplaySegments(raw string) string {
	var sb strings.Builder
	inQuote := false
	escaped := false
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if escaped {
			escaped = false
			continue
		}
		if ch == '\\' && inQuote {
			escaped = true
			continue
		}
		if ch == '"' {
			inQuote = !inQuote
			continue
		}
		if !inQuote {
			sb.WriteByte(ch)
		}
	}
	return sb.String()
}

func splitHeaderAddressesOutsideQuotes(raw string) []string {
	var parts []string
	var cur strings.Builder
	inQuote := false
	escaped := false
	for _, r := range raw {
		if escaped {
			cur.WriteRune(r)
			escaped = false
			continue
		}
		if r == '\\' && inQuote {
			cur.WriteRune(r)
			escaped = true
			continue
		}
		if r == '"' {
			inQuote = !inQuote
			cur.WriteRune(r)
			continue
		}
		if !inQuote && (r == ',' || r == ';' || r == '；') {
			if seg := strings.TrimSpace(cur.String()); seg != "" {
				parts = append(parts, seg)
			}
			cur.Reset()
			continue
		}
		cur.WriteRune(r)
	}
	if seg := strings.TrimSpace(cur.String()); seg != "" {
		parts = append(parts, seg)
	}
	return parts
}

func parseHeaderRecipientEmails(header string) []string {
	trimmed := strings.TrimSpace(header)
	if trimmed == "" {
		return nil
	}
	seen := make(map[string]struct{}, 4)
	out := make([]string, 0, 4)
	add := func(addr string) {
		a := strings.ToLower(strings.Trim(strings.TrimSpace(addr), "\"'<> "))
		if a == "" || strings.ContainsAny(a, " \t\r\n<>\",;；") {
			return
		}
		at := strings.IndexByte(a, '@')
		if at <= 0 || at >= len(a)-1 || strings.LastIndexByte(a, '@') != at {
			return
		}
		if _, ok := seen[a]; !ok {
			seen[a] = struct{}{}
			out = append(out, a)
		}
	}

	if parsed, err := mail.ParseAddressList(trimmed); err == nil && len(parsed) > 0 {
		for _, item := range parsed {
			if item != nil {
				add(item.Address)
			}
		}
		if len(out) > 0 {
			return out
		}
	}

	for _, seg := range splitHeaderAddressesOutsideQuotes(trimmed) {
		if parsedOne, err := mail.ParseAddress(seg); err == nil && parsedOne != nil {
			add(parsedOne.Address)
			continue
		}
		unquoted := strings.TrimSpace(stripQuotedDisplaySegments(seg))
		if unquoted == "" {
			continue
		}
		if lt := strings.LastIndexByte(unquoted, '<'); lt >= 0 {
			if gt := strings.IndexByte(unquoted[lt+1:], '>'); gt >= 0 {
				add(unquoted[lt+1 : lt+1+gt])
			}
			continue
		}
		if !strings.ContainsAny(unquoted, " \t\r\n") {
			add(unquoted)
		}
	}
	return out
}

// extractAllRecipientEmails 解析邮件有效收件人列表：
// 仅当 toHeader 未解析出任何有效收件地址（如 Bcc 密送场景）时，才回退采用底层 accountEmail，杜绝汇聚主号无条件追加引发白名单绕过。
func extractAllRecipientEmails(toHeader, accountEmail string) []string {
	out := parseHeaderRecipientEmails(toHeader)
	if len(out) == 0 && strings.TrimSpace(accountEmail) != "" {
		out = parseHeaderRecipientEmails(accountEmail)
	}
	return out
}

func normalizeRecipientQueryFilter(raw string) string {
	return strings.ToLower(strings.Trim(strings.TrimSpace(raw), "\"'<> "))
}

type emailWildcardPair struct {
	localPat string
	domPat   string
}

func collapseWildcards(p string) string {
	if !strings.Contains(p, "**") {
		return p
	}
	var sb strings.Builder
	sb.Grow(len(p))
	prevStar := false
	for i := 0; i < len(p); i++ {
		if p[i] == '*' {
			if prevStar {
				continue
			}
			prevStar = true
		} else {
			prevStar = false
		}
		sb.WriteByte(p[i])
	}
	return sb.String()
}

// nonEmptyWildcardsIntersect 判断两个仅含普通字符与 '*' 的模式是否存在至少一个非空公共匹配串
func nonEmptyWildcardsIntersect(rawA, rawB string) bool {
	a := collapseWildcards(rawA)
	b := collapseWildcards(rawB)
	if a == "" || b == "" {
		return false
	}
	if a == "*" && b == "*" {
		return true
	}
	if len(a) > 256 || len(b) > 256 {
		return false
	}
	n, m := len(a), len(b)
	dp := make([][]bool, n+1)
	for i := range dp {
		dp[i] = make([]bool, m+1)
	}
	dp[n][m] = true
	for i := n - 1; i >= 0; i-- {
		dp[i][m] = a[i] == '*' && dp[i+1][m]
	}
	for j := m - 1; j >= 0; j-- {
		dp[n][j] = b[j] == '*' && dp[n][j+1]
	}
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			switch {
			case a[i] == '*' && b[j] == '*':
				dp[i][j] = dp[i+1][j] || dp[i][j+1]
			case a[i] == '*':
				dp[i][j] = dp[i+1][j] || dp[i][j+1]
			case b[j] == '*':
				dp[i][j] = dp[i][j+1] || dp[i+1][j]
			default:
				dp[i][j] = a[i] == b[j] && dp[i+1][j+1]
			}
		}
	}
	return dp[0][0]
}

func expandWildcardEmailPairs(pat string) []emailWildcardPair {
	atCount := strings.Count(pat, "@")
	if atCount > 1 {
		return nil
	}
	if atCount == 1 {
		at := strings.IndexByte(pat, '@')
		l, d := pat[:at], pat[at+1:]
		if l == "" || d == "" {
			return nil
		}
		return []emailWildcardPair{{localPat: l, domPat: d}}
	}
	// 无 '@' 的通配串在单 '@' 邮箱 local@domain 上匹配，等价于某个 '*' 跨越了 '@'
	var pairs []emailWildcardPair
	for i := 0; i < len(pat); i++ {
		if pat[i] == '*' {
			pairs = append(pairs, emailWildcardPair{
				localPat: pat[:i] + "*",
				domPat:   "*" + pat[i+1:],
			})
		}
	}
	return pairs
}

func expandAllowedTargetPairs(allowedTargets string) (allowAll bool, pairs []emailWildcardPair) {
	normTargets := strings.TrimSpace(allowedTargets)
	if normTargets == "" || normTargets == "*" {
		return true, nil
	}
	for _, rawRule := range strings.Split(normTargets, ",") {
		rule := strings.ToLower(strings.TrimSpace(rawRule))
		if rule == "" {
			continue
		}
		if rule == "*" {
			return true, nil
		}
		if strings.HasPrefix(rule, "*@") && !strings.Contains(rule[2:], "*") {
			ruleDom := rule[2:]
			if ruleDom != "" {
				pairs = append(pairs,
					emailWildcardPair{localPat: "*", domPat: ruleDom},
					emailWildcardPair{localPat: "*", domPat: "*." + ruleDom},
				)
			}
			continue
		}
		if !strings.Contains(rule, "*") {
			if at := strings.IndexByte(rule, '@'); at > 0 && at < len(rule)-1 && strings.LastIndexByte(rule, '@') == at {
				rLocal, rDom := rule[:at], rule[at+1:]
				pairs = append(pairs,
					emailWildcardPair{localPat: rLocal, domPat: rDom},
					emailWildcardPair{localPat: rLocal + "+*", domPat: rDom},
				)
			}
			continue
		}
		pairs = append(pairs, expandWildcardEmailPairs(rule)...)
	}
	return false, pairs
}

// isRecipientFilterCompatibleWithTargets 判断请求显式传入的 ?to= 过滤值是否可能与子 Bot 白名单产生合法邮箱交集
func isRecipientFilterCompatibleWithTargets(allowedTargets, rawQueryTo string) bool {
	if strings.TrimSpace(rawQueryTo) == "" {
		return true
	}
	qNorm := normalizeRecipientQueryFilter(rawQueryTo)
	if qNorm == "" || strings.ContainsAny(qNorm, " \t\r\n<>\",;；") {
		return false
	}

	var queryPairs []emailWildcardPair
	switch {
	case strings.Contains(qNorm, "*"):
		queryPairs = expandWildcardEmailPairs(qNorm)
		if len(queryPairs) == 0 {
			return false
		}
	case strings.HasPrefix(qNorm, "@"):
		dom := qNorm[1:]
		if dom == "" || strings.Contains(dom, "@") || strings.HasPrefix(dom, ".") || strings.HasSuffix(dom, ".") {
			return false
		}
		queryPairs = []emailWildcardPair{
			{localPat: "*", domPat: dom},
			{localPat: "*", domPat: "*." + dom},
		}
	case strings.Contains(qNorm, "@"):
		at := strings.IndexByte(qNorm, '@')
		if at <= 0 || at >= len(qNorm)-1 || strings.LastIndexByte(qNorm, '@') != at {
			return false
		}
		return IsEmailAllowedByTargets(allowedTargets, qNorm)
	case strings.Contains(qNorm, "."):
		if strings.HasPrefix(qNorm, ".") || strings.HasSuffix(qNorm, ".") {
			return false
		}
		queryPairs = []emailWildcardPair{
			{localPat: "*", domPat: qNorm},
			{localPat: "*", domPat: "*." + qNorm},
		}
	default:
		queryPairs = []emailWildcardPair{
			{localPat: "*" + qNorm + "*", domPat: "*"},
			{localPat: "*", domPat: "*" + qNorm + "*"},
		}
	}

	allowAll, targetPairs := expandAllowedTargetPairs(allowedTargets)
	if allowAll {
		return len(queryPairs) > 0
	}
	for _, qp := range queryPairs {
		for _, tp := range targetPairs {
			if nonEmptyWildcardsIntersect(qp.localPat, tp.localPat) &&
				nonEmptyWildcardsIntersect(qp.domPat, tp.domPat) {
				return true
			}
		}
	}
	return false
}

func matchCandidateWithQueryFilter(cand, qNorm string) bool {
	if qNorm == "" {
		return true
	}
	if strings.Contains(qNorm, "*") {
		return wildcardLinearMatch(qNorm, cand)
	}
	if strings.HasPrefix(qNorm, "@") {
		dom := qNorm[1:]
		if at := strings.LastIndexByte(cand, '@'); at > 0 {
			cDom := cand[at+1:]
			return cDom == dom || strings.HasSuffix(cDom, "."+dom)
		}
		return false
	}
	if strings.Contains(qNorm, "@") {
		return cand == qNorm
	}
	if strings.Contains(qNorm, ".") {
		if at := strings.LastIndexByte(cand, '@'); at > 0 {
			cDom := cand[at+1:]
			return cDom == qNorm || strings.HasSuffix(cDom, "."+qNorm)
		}
		return false
	}
	return strings.Contains(cand, qNorm)
}

func matchMessageRecipientForBot(allowedTargets, toHeader, accountEmail, queryTo string) (matched string, allowed bool) {
	candidates := extractAllRecipientEmails(toHeader, accountEmail)
	if len(candidates) == 0 {
		return "", false
	}

	// 若邮件所属底层邮箱账号自身不在子 Bot 白名单内（如主人的独立私人邮箱）：
	// 当 To 包含 >= 2 个外部并列收件人（排除终跳汇聚主号自身）且并非全部外部地址均命中白名单时，必须拒绝放行；
	// 正常外部单一目标 Catch-All 转发（To 仅含单一 reg01@shop.example 转发投递进 master@gmail.example，即使主汇聚号不在白名单内），
	// externalCands 长度仅为 1，保持 100% 正常放行。
	acctNorm := normalizeRecipientQueryFilter(accountEmail)
	if acctNorm != "" && !IsEmailAllowedByTargets(allowedTargets, acctNorm) {
		// 仅当主汇聚号作为 To 末尾的终跳收件人出现时才将其从并列收件人中剥离，
		// 防止 "owner@private.example, anything@shop.example" 这类账号自身排在首位的跨账号连坐绕过。
		terminalMaster := len(candidates) > 1 && normalizeRecipientQueryFilter(candidates[len(candidates)-1]) == acctNorm
		externalCands := candidates
		if terminalMaster {
			externalCands = candidates[:len(candidates)-1]
		}
		if len(externalCands) >= 2 {
			for _, c := range externalCands {
				if !IsEmailAllowedByTargets(allowedTargets, c) {
					return "", false
				}
			}
		}
	}

	qNorm := normalizeRecipientQueryFilter(queryTo)
	for _, c := range candidates {
		if !IsEmailAllowedByTargets(allowedTargets, c) {
			continue
		}
		if qNorm != "" && !matchCandidateWithQueryFilter(c, qNorm) {
			continue
		}
		return c, true
	}
	return "", false
}

// CreateAgentBot 创建一个新的零正文隔离子 Bot，仅在此刻一次性返回明文 mhb_* 令牌
func (s *Store) CreateAgentBot(in AgentBotCreateInput) (AgentBot, string, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return AgentBot{}, "", errors.New("请输入子 Bot 显示名称（如 Claude Code 注册助手）")
	}
	if utf8.RuneCountInString(name) > 40 {
		runes := []rune(name)
		name = string(runes[:40])
	}
	username, err := NormalizeBotUsername(name, in.Username)
	if err != nil {
		return AgentBot{}, "", err
	}
	targets := NormalizeAllowedTargets(in.AllowedTargets)
	now := time.Now().UTC()

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	var currentMaxID int64
	_ = s.writeDB.QueryRow(`SELECT COALESCE(MAX(id), 0) FROM messages`).Scan(&currentMaxID)

	tx, err := s.writeDB.Begin()
	if err != nil {
		return AgentBot{}, "", err
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRow(`SELECT 1 FROM agent_bots WHERE username = ?`, username).Scan(&exists); err == nil {
		return AgentBot{}, "", fmt.Errorf("用户名 @%s 已存在，请换一个标识", username)
	}

	placeholderHash := fmt.Sprintf("pending_%d", now.UnixNano())
	res, err := tx.Exec(`
		INSERT INTO agent_bots (
			name, username, token_hash, token_masked, allowed_targets,
			enabled, last_offset, extract_count, last_used_at, created_at, updated_at
		) VALUES (?, ?, ?, '', ?, 1, ?, 0, 0, ?, ?)
	`, name, username, placeholderHash, targets, currentMaxID, now, now)
	if err != nil {
		return AgentBot{}, "", fmt.Errorf("创建子 Bot 失败: %w", err)
	}
	botID, _ := res.LastInsertId()

	plainToken, tokenHash, tokenMasked, err := generateBotSecret(botID)
	if err != nil {
		return AgentBot{}, "", err
	}
	if _, err := tx.Exec(`
		UPDATE agent_bots SET token_hash = ?, token_masked = ? WHERE id = ?
	`, tokenHash, tokenMasked, botID); err != nil {
		return AgentBot{}, "", fmt.Errorf("写入子 Bot 令牌摘要失败: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return AgentBot{}, "", err
	}

	return AgentBot{
		ID:             botID,
		Name:           name,
		Username:       username,
		TokenMasked:    tokenMasked,
		AllowedTargets: targets,
		Enabled:        true,
		LastOffset:     currentMaxID,
		ExtractCount:   0,
		CreatedAt:      now,
		UpdatedAt:      now,
	}, plainToken, nil
}

// ListAgentBots 返回全部已创建的子 Bot 列表（按创建时间倒序）
func (s *Store) ListAgentBots() ([]AgentBot, error) {
	rows, err := s.readDB.Query(`
		SELECT id, name, username, token_masked, allowed_targets, enabled, last_offset, extract_count, last_used_at, created_at, updated_at
		FROM agent_bots
		ORDER BY id DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AgentBot, 0)
	for rows.Next() {
		var b AgentBot
		var enabled int
		if err := rows.Scan(
			&b.ID, &b.Name, &b.Username, &b.TokenMasked, &b.AllowedTargets,
			&enabled, &b.LastOffset, &b.ExtractCount, &b.LastUsedAt, &b.CreatedAt, &b.UpdatedAt,
		); err != nil {
			return nil, err
		}
		b.Enabled = enabled != 0
		out = append(out, b)
	}
	return out, rows.Err()
}

// GetAgentBot 查询单个子 Bot 配置详情
func (s *Store) GetAgentBot(id int64) (AgentBot, error) {
	var b AgentBot
	var enabled int
	err := s.readDB.QueryRow(`
		SELECT id, name, username, token_masked, allowed_targets, enabled, last_offset, extract_count, last_used_at, created_at, updated_at
		FROM agent_bots WHERE id = ?
	`, id).Scan(
		&b.ID, &b.Name, &b.Username, &b.TokenMasked, &b.AllowedTargets,
		&enabled, &b.LastOffset, &b.ExtractCount, &b.LastUsedAt, &b.CreatedAt, &b.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return AgentBot{}, errors.New("子 Bot 不存在或已删除")
	}
	if err != nil {
		return AgentBot{}, err
	}
	b.Enabled = enabled != 0
	return b, nil
}

// AuthenticateAgentBot 常量时间校验 mhb_* 令牌并返回处于启用态的子 Bot
func (s *Store) AuthenticateAgentBot(rawToken string) (AgentBot, error) {
	tok := strings.TrimSpace(rawToken)
	if !strings.HasPrefix(tok, "mhb_") || len(tok) < 20 || len(tok) > 160 {
		return AgentBot{}, errors.New("无效的子 Bot 令牌格式")
	}
	wantHash := hashBotToken(tok)

	var b AgentBot
	var storedHash string
	var enabled int
	err := s.readDB.QueryRow(`
		SELECT id, name, username, token_hash, token_masked, allowed_targets, enabled, last_offset, extract_count, last_used_at, created_at, updated_at
		FROM agent_bots WHERE token_hash = ?
	`, wantHash).Scan(
		&b.ID, &b.Name, &b.Username, &storedHash, &b.TokenMasked, &b.AllowedTargets,
		&enabled, &b.LastOffset, &b.ExtractCount, &b.LastUsedAt, &b.CreatedAt, &b.UpdatedAt,
	)
	if err != nil {
		return AgentBot{}, errors.New("无效或已吊销的子 Bot 令牌")
	}
	if subtle.ConstantTimeCompare([]byte(storedHash), []byte(wantHash)) != 1 {
		return AgentBot{}, errors.New("无效或已吊销的子 Bot 令牌")
	}
	b.Enabled = enabled != 0
	if !b.Enabled {
		return AgentBot{}, fmt.Errorf("子 Bot @%s 当前已暂停，请在 TeleMail 中恢复启用", b.Username)
	}
	return b, nil
}

// RotateAgentBotToken 轮换重置指定子 Bot 的令牌，旧令牌立即失效，返回新明文令牌
func (s *Store) RotateAgentBotToken(id int64) (AgentBot, string, error) {
	plainToken, tokenHash, tokenMasked, err := generateBotSecret(id)
	if err != nil {
		return AgentBot{}, "", err
	}
	now := time.Now().UTC()

	s.writeMu.Lock()
	res, execErr := s.writeDB.Exec(`
		UPDATE agent_bots SET token_hash = ?, token_masked = ?, updated_at = ? WHERE id = ?
	`, tokenHash, tokenMasked, now, id)
	s.writeMu.Unlock()
	if execErr != nil {
		return AgentBot{}, "", execErr
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return AgentBot{}, "", errors.New("子 Bot 不存在")
	}
	bot, err := s.GetAgentBot(id)
	return bot, plainToken, err
}

// UpdateAgentBot 更新指定子 Bot 的名称、允许接码邮箱白名单或启停开关
func (s *Store) UpdateAgentBot(id int64, name *string, allowedTargets *string, enabled *bool) (AgentBot, error) {
	cur, err := s.GetAgentBot(id)
	if err != nil {
		return AgentBot{}, err
	}
	nextName := cur.Name
	if name != nil {
		trimmed := strings.TrimSpace(*name)
		if trimmed == "" {
			return AgentBot{}, errors.New("子 Bot 名称不能为空")
		}
		if utf8.RuneCountInString(trimmed) > 40 {
			runes := []rune(trimmed)
			trimmed = string(runes[:40])
		}
		nextName = trimmed
	}
	nextTargets := cur.AllowedTargets
	if allowedTargets != nil {
		nextTargets = NormalizeAllowedTargets(*allowedTargets)
	}
	nextEnabled := cur.Enabled
	if enabled != nil {
		nextEnabled = *enabled
	}
	now := time.Now().UTC()

	s.writeMu.Lock()
	_, err = s.writeDB.Exec(`
		UPDATE agent_bots SET name = ?, allowed_targets = ?, enabled = ?, updated_at = ? WHERE id = ?
	`, nextName, nextTargets, boolToInt(nextEnabled), now, id)
	s.writeMu.Unlock()
	if err != nil {
		return AgentBot{}, err
	}
	return s.GetAgentBot(id)
}

// DeleteAgentBot 永久删除指定子 Bot 及其令牌访问权
func (s *Store) DeleteAgentBot(id int64) error {
	s.writeMu.Lock()
	res, err := s.writeDB.Exec(`DELETE FROM agent_bots WHERE id = ?`, id)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errors.New("子 Bot 不存在")
	}
	return nil
}

// AckBotUpdateOffset 推进子 Bot 的 getUpdates 已确认消费水位（对标 Telegram Bot API offset = last_update_id + 1）
func (s *Store) AckBotUpdateOffset(botID, offset int64) error {
	if botID <= 0 || offset <= 0 {
		return nil
	}
	consumedUpTo := offset - 1
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.Exec(`
		UPDATE agent_bots
		SET last_offset = CASE WHEN ? > last_offset THEN ? ELSE last_offset END,
			last_used_at = ?,
			updated_at = ?
		WHERE id = ?
	`, consumedUpTo, consumedUpTo, time.Now().Unix(), time.Now().UTC(), botID)
	return err
}

// AdvanceBotSkippedOffset 在无临时过滤且已扫描区间全为非白名单记录时安全推进 last_offset，消除游标饿死且不虚增使用时间
func (s *Store) AdvanceBotSkippedOffset(botID, skippedUpToID int64) error {
	if botID <= 0 || skippedUpToID <= 0 {
		return nil
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.Exec(`
		UPDATE agent_bots
		SET last_offset = CASE WHEN ? > last_offset THEN ? ELSE last_offset END
		WHERE id = ?
	`, skippedUpToID, skippedUpToID, botID)
	return err
}

// ClaimOTPMessage 单写事务原子抢占验证码消费锁，防止多个并发 AI Agent 重复领取同一验证码
func (s *Store) ClaimOTPMessage(messageID int64, botID int64, botUsername string) (bool, error) {
	if messageID <= 0 {
		return false, nil
	}
	consumer := strings.TrimPrefix(strings.TrimSpace(botUsername), "@")
	if consumer == "" {
		consumer = "agent_bot"
	}
	nowUnix := time.Now().Unix()

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.writeDB.Begin()
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.Exec(`
		UPDATE messages
		SET otp_consumed_at = ?, otp_consumed_by = ?
		WHERE id = ? AND otp_consumed_at = 0
	`, nowUnix, consumer, messageID)
	if err != nil {
		return false, err
	}
	affected, _ := res.RowsAffected()
	if affected > 0 && botID > 0 {
		_, _ = tx.Exec(`
			UPDATE agent_bots
			SET extract_count = extract_count + 1, last_used_at = ?, updated_at = ?
			WHERE id = ?
		`, nowUnix, time.Now().UTC(), botID)
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return affected > 0, nil
}

// TouchAgentBotUsage 在非独占读取命中验证码时更新子 Bot 的最近提取时间与计数
func (s *Store) TouchAgentBotUsage(botID int64, incCount int) {
	if botID <= 0 {
		return
	}
	nowUnix := time.Now().Unix()
	s.writeMu.Lock()
	_, _ = s.writeDB.Exec(`
		UPDATE agent_bots
		SET extract_count = extract_count + ?, last_used_at = ?, updated_at = ?
		WHERE id = ?
	`, incCount, nowUnix, time.Now().UTC(), botID)
	s.writeMu.Unlock()
}

// RecordBotAuditLog 写入零正文隔离舱审计日志并自动裁剪保留最近 300 条
func (s *Store) RecordBotAuditLog(entry BotAuditLog) {
	now := entry.CreatedAt
	if now.IsZero() {
		now = time.Now().UTC()
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	res, err := s.writeDB.Exec(`
		INSERT INTO bot_audit_logs (
			bot_id, bot_username, action, client_ip, target_filter, domain_filter,
			matched_to, platform, message_id, found, consumed, blocked, block_reason, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		entry.BotID,
		strings.TrimPrefix(strings.TrimSpace(entry.BotUsername), "@"),
		strings.TrimSpace(entry.Action),
		strings.TrimSpace(entry.ClientIP),
		strings.TrimSpace(entry.TargetFilter),
		strings.TrimSpace(entry.DomainFilter),
		strings.TrimSpace(entry.MatchedTo),
		strings.TrimSpace(entry.Platform),
		entry.MessageID,
		boolToInt(entry.Found),
		boolToInt(entry.Consumed),
		boolToInt(entry.Blocked),
		strings.TrimSpace(entry.BlockReason),
		now,
	)
	if err == nil {
		if id, iErr := res.LastInsertId(); iErr == nil && id%50 == 0 {
			_, _ = s.writeDB.Exec(`DELETE FROM bot_audit_logs WHERE id <= ?`, id-300)
		}
	}
}

// ListBotAuditLogs 查询最近的零正文子 Bot 审计记录（botID > 0 时按指定子 Bot 过滤）
func (s *Store) ListBotAuditLogs(botID int64, limit int) ([]BotAuditLog, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	var (
		rows *sql.Rows
		err  error
	)
	if botID > 0 {
		rows, err = s.readDB.Query(`
			SELECT id, bot_id, bot_username, action, client_ip, target_filter, domain_filter,
			       matched_to, platform, message_id, found, consumed, blocked, block_reason, created_at
			FROM bot_audit_logs
			WHERE bot_id = ?
			ORDER BY id DESC
			LIMIT ?
		`, botID, limit)
	} else {
		rows, err = s.readDB.Query(`
			SELECT id, bot_id, bot_username, action, client_ip, target_filter, domain_filter,
			       matched_to, platform, message_id, found, consumed, blocked, block_reason, created_at
			FROM bot_audit_logs
			ORDER BY id DESC
			LIMIT ?
		`, limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]BotAuditLog, 0)
	for rows.Next() {
		var item BotAuditLog
		var found, consumed, blocked int
		if err := rows.Scan(
			&item.ID, &item.BotID, &item.BotUsername, &item.Action, &item.ClientIP,
			&item.TargetFilter, &item.DomainFilter, &item.MatchedTo, &item.Platform,
			&item.MessageID, &found, &consumed, &blocked, &item.BlockReason, &item.CreatedAt,
		); err != nil {
			return nil, err
		}
		item.Found = found != 0
		item.Consumed = consumed != 0
		item.Blocked = blocked != 0
		out = append(out, item)
	}
	return out, rows.Err()
}

// ComputeMessageFreshness 判断验证码/验证链接在给定时间点是否仍处于有效期内
func ComputeMessageFreshness(receivedAt time.Time, ttlSec int, now time.Time) (effectiveTTL int, remainingSec int, isFresh bool) {
	effectiveTTL = ttlSec
	if effectiveTTL <= 0 {
		effectiveTTL = otp.DefaultOTPTTLSeconds
	}
	ageSec := int(now.Sub(receivedAt).Seconds())
	if ageSec < 0 {
		ageSec = 0
	}
	remainingSec = effectiveTTL - ageSec
	if remainingSec <= 0 {
		return effectiveTTL, 0, false
	}
	return effectiveTTL, remainingSec, true
}

const maxAirlockScanRows = 5000

// QueryAirlockOTPItems 执行严格受子 Bot 白名单与零正文隔离舱约束的验证码查询：
// 采用基于 cursorID 的分批游标循环扫描（单次累计最多扫描 5000 行，凑齐 limit 条或到底即停），并返回本次实际扫描到的最大消息 ID maxScannedID。
func (s *Store) QueryAirlockOTPItems(q AirlockOTPQuery) ([]AirlockOTPItem, int64, error) {
	limit := q.Limit
	if limit <= 0 || limit > 50 {
		limit = 10
	}

	// 若请求显式指定了非空 ?to= 过滤值（含精确邮箱、域名或通配符），先校验是否可能与子 Bot 白名单产生合法交集
	rawTo := strings.TrimSpace(q.ToEmail)
	if rawTo != "" {
		if !isRecipientFilterCompatibleWithTargets(q.Bot.AllowedTargets, rawTo) {
			return nil, 0, fmt.Errorf("whitelist_blocked: 目标邮箱过滤 %s 不在子 Bot @%s 的允许白名单内", rawTo, q.Bot.Username)
		}
	}
	qTo := normalizeRecipientQueryFilter(rawTo)

	baseWhere := []string{
		"m.is_deleted = 0",
		"m.direction != 'outbound'",
		"(m.otp_code != '' OR m.verify_url != '')",
	}
	var baseArgs []any

	if q.AfterID > 0 {
		baseWhere = append(baseWhere, "m.id > ?")
		baseArgs = append(baseArgs, q.AfterID)
	}
	if !q.Since.IsZero() {
		baseWhere = append(baseWhere, "m.received_at >= ?")
		baseArgs = append(baseArgs, q.Since.UTC())
	}
	if q.Unconsumed || q.Consume {
		baseWhere = append(baseWhere, "m.otp_consumed_at = 0")
	}

	domFilter := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(q.Domain), "@"))
	platFilter := strings.ToLower(strings.TrimSpace(q.Platform))

	orderDir := "DESC"
	if q.Ascending {
		orderDir = "ASC"
	}

	batchSize := limit * 6
	if batchSize < 64 {
		batchSize = 64
	}
	if batchSize > 200 {
		batchSize = 200
	}

	type rawCandidate struct {
		id         int64
		accEmail   string
		fromAddr   string
		toAddr     string
		receivedAt time.Time
		otpCode    string
		verifyURL  string
		ttlSec     int
		platform   string
		consumedAt int64
		consumedBy string
	}

	var (
		cursorID     int64
		maxScannedID int64
		totalScanned int
	)
	if q.Ascending && q.AfterID > 0 {
		cursorID = q.AfterID
	}

	now := time.Now()
	out := make([]AirlockOTPItem, 0, limit)

	for len(out) < limit && totalScanned < maxAirlockScanRows {
		remBudget := maxAirlockScanRows - totalScanned
		fetchLimit := batchSize
		if fetchLimit > remBudget {
			fetchLimit = remBudget
		}

		where := make([]string, len(baseWhere), len(baseWhere)+1)
		copy(where, baseWhere)
		args := make([]any, len(baseArgs), len(baseArgs)+2)
		copy(args, baseArgs)

		if cursorID > 0 {
			if q.Ascending {
				where = append(where, "m.id > ?")
			} else {
				where = append(where, "m.id < ?")
			}
			args = append(args, cursorID)
		}
		args = append(args, fetchLimit)

		sqlStr := fmt.Sprintf(`
			SELECT
				m.id, a.email, m.from_address, m.to_address, m.received_at,
				m.otp_code, m.verify_url, m.otp_ttl_sec, m.otp_platform,
				m.otp_consumed_at, m.otp_consumed_by
			FROM messages m
			JOIN accounts a ON a.id = m.account_id
			WHERE %s
			ORDER BY m.id %s
			LIMIT ?
		`, strings.Join(where, " AND "), orderDir)

		rows, err := s.readDB.Query(sqlStr, args...)
		if err != nil {
			return nil, maxScannedID, err
		}
		cands := make([]rawCandidate, 0, fetchLimit)
		for rows.Next() {
			var c rawCandidate
			if err := rows.Scan(
				&c.id, &c.accEmail, &c.fromAddr, &c.toAddr, &c.receivedAt,
				&c.otpCode, &c.verifyURL, &c.ttlSec, &c.platform,
				&c.consumedAt, &c.consumedBy,
			); err != nil {
				_ = rows.Close()
				return nil, maxScannedID, err
			}
			cands = append(cands, c)
		}
		rowsErr := rows.Err()
		_ = rows.Close()
		if rowsErr != nil {
			return nil, maxScannedID, rowsErr
		}
		if len(cands) == 0 {
			break
		}

		for _, c := range cands {
			totalScanned++
			cursorID = c.id
			if c.id > maxScannedID {
				maxScannedID = c.id
			}

			matchedTo, ok := matchMessageRecipientForBot(q.Bot.AllowedTargets, c.toAddr, c.accEmail, qTo)
			if !ok {
				continue
			}
			plat, fromDom := otp.InferPlatformAndDomain(c.fromAddr)
			if c.platform != "" {
				plat = c.platform
			}
			if domFilter != "" {
				if fromDom != domFilter && !strings.HasSuffix(fromDom, "."+domFilter) && !strings.EqualFold(plat, domFilter) {
					continue
				}
			}
			if platFilter != "" && !strings.EqualFold(plat, platFilter) {
				continue
			}
			effTTL, _, isFresh := ComputeMessageFreshness(c.receivedAt, c.ttlSec, now)
			if q.FreshOnly && !isFresh {
				continue
			}

			consumed := c.consumedAt > 0
			consumedBy := c.consumedBy
			if q.Consume {
				claimed, claimErr := s.ClaimOTPMessage(c.id, q.Bot.ID, q.Bot.Username)
				if claimErr != nil || !claimed {
					// 已被并发的其他子 Bot 抢先消费，自动跳过尝试下一条
					continue
				}
				consumed = true
				consumedBy = q.Bot.Username
			}

			out = append(out, AirlockOTPItem{
				UpdateID:   c.id,
				OTPCode:    c.otpCode,
				VerifyURL:  c.verifyURL,
				Platform:   plat,
				FromDomain: fromDom,
				ToAddress:  matchedTo,
				ReceivedAt: c.receivedAt,
				TTLSeconds: effTTL,
				IsFresh:    isFresh,
				Consumed:   consumed,
				ConsumedBy: consumedBy,
			})
			if len(out) >= limit || totalScanned >= maxAirlockScanRows {
				break
			}
		}

		if len(cands) < fetchLimit {
			break
		}
	}

	if !q.Consume && len(out) > 0 && q.Bot.ID > 0 {
		s.TouchAgentBotUsage(q.Bot.ID, len(out))
	}
	return out, maxScannedID, nil
}

// GetRuntimeKV 读取 settings 表中的轻量运行时游标（如 tg_last_update_id）
func (s *Store) GetRuntimeKV(key string) string {
	k := strings.TrimSpace(key)
	if k == "" || k == "system" {
		return ""
	}
	var val string
	if err := s.readDB.QueryRow(`SELECT value FROM settings WHERE key = ?`, k).Scan(&val); err != nil {
		return ""
	}
	return val
}

// SetRuntimeKV 写入 settings 表中的轻量运行时游标（严禁覆盖 system 主配置键）
func (s *Store) SetRuntimeKV(key, val string) error {
	k := strings.TrimSpace(key)
	if k == "" || k == "system" {
		return errors.New("invalid runtime kv key")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.Exec(`
		INSERT INTO settings(key, value, updated_at)
		VALUES(?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
	`, k, val, time.Now().UTC())
	return err
}
