package store

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	netmail "net/mail"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/html"
)

const (
	shareTokenPrefix          = "mhs_"
	shareTokenRandomBytes     = 32
	shareDefaultTTLSeconds    = 3600
	shareMaxTTLSeconds        = 30 * 24 * 3600
	shareDefaultPageLimit     = 50
	shareMaxPageLimit         = 100
	shareCreatedSkewTolerance = time.Second
	shareReceivedWatermarkLag = 5 * time.Minute
)

// ErrShareNotFound 表示临时分享令牌不存在、已吊销或已过期
var ErrShareNotFound = errors.New("分享链接不存在、已吊销或已过期")

// AccountShare 表示一条免密只读临时分享记录（明文令牌仅在创建时返回一次，永不落库）
type AccountShare struct {
	ID                int64      `json:"id"`
	TokenPrefix       string     `json:"token_prefix"`
	Label             string     `json:"label"`
	AccountID         int64      `json:"account_id"`
	AllowedRecipients []string   `json:"allowed_recipients"`
	OTPOnly           bool       `json:"otp_only"`
	MinMessageID      int64      `json:"min_message_id"`
	CreatedAt         time.Time  `json:"created_at"`
	ExpiresAt         time.Time  `json:"expires_at"`
	RevokedAt         *time.Time `json:"revoked_at,omitempty"`
	AccessCount       int64      `json:"access_count"`
	LastAccessedAt    *time.Time `json:"last_accessed_at,omitempty"`
	Status            string     `json:"status"`
}

// SharedMessageView 是公开只读分享接口允许暴露的最小化安全邮件视图（绝不包含 HTML 原文或外部媒体）
type SharedMessageView struct {
	ID          int64     `json:"id"`
	Subject     string    `json:"subject"`
	FromName    string    `json:"from_name"`
	FromAddress string    `json:"from_address"`
	ToAddress   string    `json:"to_address"`
	DeliveredTo string    `json:"delivered_to"`
	ReceivedAt  time.Time `json:"received_at"`
	OTPCode     string    `json:"otp_code"`
	VerifyURL   string    `json:"verify_url"`
	Snippet     string    `json:"snippet"`
	TextBody    string    `json:"text_body"`
}

// EnsureAccountSharesSchemaTx 在给定事务内幂等创建 account_shares 表与索引
func EnsureAccountSharesSchemaTx(tx *sql.Tx) error {
	if tx == nil {
		return errors.New("nil sql transaction")
	}
	_, err := tx.Exec(`
CREATE TABLE IF NOT EXISTS account_shares (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL DEFAULT '',
    label TEXT NOT NULL DEFAULT '',
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    allowed_recipients_json TEXT NOT NULL DEFAULT '[]',
    otp_only INTEGER NOT NULL DEFAULT 0,
    min_message_id INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL,
    expires_at DATETIME NOT NULL,
    revoked_at DATETIME,
    access_count INTEGER NOT NULL DEFAULT 0,
    last_accessed_at DATETIME
);
CREATE INDEX IF NOT EXISTS idx_account_shares_account ON account_shares(account_id, id DESC);
`)
	return err
}

func sha256Hex(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// IsValidShareToken 校验临时分享明文令牌格式：mhs_ 前缀 + 64 位十六进制随机数
func IsValidShareToken(token string) bool {
	if len(token) != len(shareTokenPrefix)+shareTokenRandomBytes*2 {
		return false
	}
	if !strings.HasPrefix(token, shareTokenPrefix) {
		return false
	}
	for _, r := range token[len(shareTokenPrefix):] {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')) {
			return false
		}
	}
	return true
}

func generateShareToken() (string, error) {
	buf := make([]byte, shareTokenRandomBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("生成分享令牌随机数失败: %w", err)
	}
	return shareTokenPrefix + hex.EncodeToString(buf), nil
}

func formatShareTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339Nano)
}

func formatShareSQLPrefixTime(t time.Time) string {
	return t.UTC().Format("2006-01-02 15:04:05")
}

func parseShareTimeString(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999999-07:00",
		"2006-01-02 15:04:05.999999999 -0700 MST",
		"2006-01-02 15:04:05.999999999 -0700",
		"2006-01-02 15:04:05-07:00",
		"2006-01-02 15:04:05.999999999",
		"2006-01-02 15:04:05",
		"2006-01-02T15:04:05.999999999",
		"2006-01-02T15:04:05",
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

func parseShareTimeValue(raw any) (time.Time, bool) {
	switch v := raw.(type) {
	case nil:
		return time.Time{}, false
	case time.Time:
		if v.IsZero() {
			return time.Time{}, false
		}
		return v.UTC(), true
	case string:
		return parseShareTimeString(v)
	case []byte:
		return parseShareTimeString(string(v))
	case int64:
		if v <= 0 {
			return time.Time{}, false
		}
		return time.Unix(v, 0).UTC(), true
	case int:
		if v <= 0 {
			return time.Time{}, false
		}
		return time.Unix(int64(v), 0).UTC(), true
	case float64:
		if v <= 0 {
			return time.Time{}, false
		}
		sec := int64(v)
		nsec := int64((v - float64(sec)) * float64(time.Second))
		return time.Unix(sec, nsec).UTC(), true
	default:
		return time.Time{}, false
	}
}

func parseOptionalShareTime(raw any) *time.Time {
	t, ok := parseShareTimeValue(raw)
	if !ok {
		return nil
	}
	return &t
}

func shareDomain(email string) string {
	at := strings.LastIndex(email, "@")
	if at <= 0 || at >= len(email)-1 {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(email[at+1:]))
}

func normalizeShareRecipientList(raw []string) ([]string, error) {
	seen := make(map[string]struct{})
	out := make([]string, 0, len(raw))
	add := func(addr string) error {
		clean := strings.ToLower(strings.TrimSpace(addr))
		if clean == "" {
			return nil
		}
		parsed, err := netmail.ParseAddress(clean)
		if err != nil || parsed == nil || !strings.EqualFold(parsed.Address, clean) || !strings.Contains(parsed.Address, "@") {
			return fmt.Errorf("收件人邮箱格式无效: %q", addr)
		}
		if _, ok := seen[clean]; ok {
			return nil
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
		return nil
	}
	for _, item := range raw {
		entry := strings.TrimSpace(item)
		if entry == "" {
			continue
		}
		if strings.ContainsAny(entry, "\r\n") {
			return nil, errors.New("收件人邮箱地址包含非法换行符")
		}
		list, listErr := netmail.ParseAddressList(entry)
		if listErr == nil && len(list) > 0 {
			for _, addr := range list {
				if addr == nil || strings.TrimSpace(addr.Address) == "" {
					return nil, fmt.Errorf("收件人邮箱格式无效: %q", entry)
				}
				if err := add(addr.Address); err != nil {
					return nil, err
				}
			}
			continue
		}
		single, singleErr := netmail.ParseAddress(entry)
		if singleErr != nil || single == nil || strings.TrimSpace(single.Address) == "" {
			return nil, fmt.Errorf("收件人邮箱格式无效: %q", entry)
		}
		if err := add(single.Address); err != nil {
			return nil, err
		}
	}
	if len(out) == 0 {
		return nil, errors.New("至少需要填写 1 个合法的授权收件邮箱地址")
	}
	return out, nil
}

func scanAccountShare(sc rowScanner) (*AccountShare, error) {
	var sh AccountShare
	var allowedJSON string
	var otpOnly int
	var createdAtRaw, expiresAtRaw, revokedAtRaw, lastAccessedRaw any
	err := sc.Scan(
		&sh.ID,
		&sh.TokenPrefix,
		&sh.Label,
		&sh.AccountID,
		&allowedJSON,
		&otpOnly,
		&sh.MinMessageID,
		&createdAtRaw,
		&expiresAtRaw,
		&revokedAtRaw,
		&sh.AccessCount,
		&lastAccessedRaw,
	)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, ErrShareNotFound
		}
		return nil, err
	}
	if strings.TrimSpace(allowedJSON) != "" {
		_ = json.Unmarshal([]byte(allowedJSON), &sh.AllowedRecipients)
	}
	if sh.AllowedRecipients == nil {
		sh.AllowedRecipients = []string{}
	}
	sh.OTPOnly = otpOnly != 0
	if t, ok := parseShareTimeValue(createdAtRaw); ok {
		sh.CreatedAt = t
	}
	if t, ok := parseShareTimeValue(expiresAtRaw); ok {
		sh.ExpiresAt = t
	}
	sh.RevokedAt = parseOptionalShareTime(revokedAtRaw)
	sh.LastAccessedAt = parseOptionalShareTime(lastAccessedRaw)
	sh.Status = "active"
	now := time.Now().UTC()
	if sh.RevokedAt != nil {
		sh.Status = "revoked"
	} else if !now.Before(sh.ExpiresAt) {
		sh.Status = "expired"
	}
	return &sh, nil
}

const accountShareSelectColumns = `
	id, token_prefix, label, account_id, allowed_recipients_json, otp_only,
	min_message_id, created_at, expires_at, revoked_at, access_count, last_accessed_at
`

// CreateAccountShare 创建免密只读临时分享并返回单次可见的明文令牌
func (s *Store) CreateAccountShare(accountID int64, label string, allowedRecipients []string, otpOnly bool, ttlSeconds int) (*AccountShare, string, error) {
	if accountID <= 0 {
		return nil, "", errors.New("无效的账号 ID")
	}
	if ttlSeconds <= 0 {
		ttlSeconds = shareDefaultTTLSeconds
	}
	if ttlSeconds > shareMaxTTLSeconds {
		return nil, "", fmt.Errorf("分享有效期不得超过 %d 天", shareMaxTTLSeconds/86400)
	}
	recipients, err := normalizeShareRecipientList(allowedRecipients)
	if err != nil {
		return nil, "", err
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	acc, err := s.GetAccount(accountID)
	if err != nil {
		return nil, "", fmt.Errorf("未找到该邮箱账号: %w", err)
	}

	allowedDomains := make(map[string]struct{})
	if d := shareDomain(acc.Email); d != "" {
		allowedDomains[d] = struct{}{}
	}
	if d := normalizeCatchallDomain(acc.CatchallDomain); d != "" {
		allowedDomains[d] = struct{}{}
	}
	for _, ident := range acc.Identities {
		if d := shareDomain(ident.Email); d != "" {
			allowedDomains[d] = struct{}{}
		}
	}
	for _, addr := range recipients {
		d := shareDomain(addr)
		if _, ok := allowedDomains[d]; !ok || d == "" {
			return nil, "", fmt.Errorf("授权收件人 %q 的域名不属于该账号、已登记发件身份或 catch-all 域名", addr)
		}
	}

	maxID, err := s.MaxMessageID()
	if err != nil {
		return nil, "", fmt.Errorf("读取当前邮件水位失败: %w", err)
	}
	rawToken, err := generateShareToken()
	if err != nil {
		return nil, "", err
	}
	tokenHash := sha256Hex(rawToken)
	tokenPrefix := rawToken[:10] + "..."
	now := time.Now().UTC()
	expiresAt := now.Add(time.Duration(ttlSeconds) * time.Second)
	allowedJSON, err := json.Marshal(recipients)
	if err != nil {
		return nil, "", err
	}
	label = strings.TrimSpace(label)

	res, err := s.writeDB.Exec(`
		INSERT INTO account_shares (
			token_hash, token_prefix, label, account_id, allowed_recipients_json,
			otp_only, min_message_id, created_at, expires_at, revoked_at, access_count, last_accessed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL)
	`,
		tokenHash,
		tokenPrefix,
		label,
		accountID,
		string(allowedJSON),
		boolToInt(otpOnly),
		maxID,
		formatShareTime(now),
		formatShareTime(expiresAt),
	)
	if err != nil {
		return nil, "", fmt.Errorf("创建临时分享失败: %w", err)
	}
	id, _ := res.LastInsertId()

	share := &AccountShare{
		ID:                id,
		TokenPrefix:       tokenPrefix,
		Label:             label,
		AccountID:         accountID,
		AllowedRecipients: recipients,
		OTPOnly:           otpOnly,
		MinMessageID:      maxID,
		CreatedAt:         now,
		ExpiresAt:         expiresAt,
		AccessCount:       0,
		Status:            "active",
	}
	return share, rawToken, nil
}

// LookupActiveShareByToken 按明文令牌哈希查询生效中的临时分享（已吊销/已过期统一返回 ErrShareNotFound）
func (s *Store) LookupActiveShareByToken(rawToken string) (*AccountShare, error) {
	token := strings.TrimSpace(rawToken)
	if !IsValidShareToken(token) {
		return nil, ErrShareNotFound
	}
	row := s.readDB.QueryRow(`SELECT `+accountShareSelectColumns+` FROM account_shares WHERE token_hash = ?`, sha256Hex(token))
	sh, err := scanAccountShare(row)
	if err != nil {
		return nil, ErrShareNotFound
	}
	now := time.Now().UTC()
	if sh.RevokedAt != nil || !now.Before(sh.ExpiresAt) {
		return nil, ErrShareNotFound
	}
	return sh, nil
}

// ListAccountShares 列出临时分享记录（accountID > 0 时按账号过滤）
func (s *Store) ListAccountShares(accountID int64) ([]AccountShare, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if accountID > 0 {
		rows, err = s.readDB.Query(`SELECT `+accountShareSelectColumns+` FROM account_shares WHERE account_id = ? ORDER BY id DESC`, accountID)
	} else {
		rows, err = s.readDB.Query(`SELECT ` + accountShareSelectColumns + ` FROM account_shares ORDER BY id DESC`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]AccountShare, 0)
	for rows.Next() {
		sh, scanErr := scanAccountShare(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		list = append(list, *sh)
	}
	return list, rows.Err()
}

// TouchShareAccess 记录一次访问（仅首次加载时由调用方触发）
func (s *Store) TouchShareAccess(id int64) error {
	if id <= 0 {
		return errors.New("无效的分享 ID")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.writeDB.Exec(
		`UPDATE account_shares SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?`,
		formatShareTime(time.Now().UTC()), id,
	)
	return err
}

// RevokeAccountShare 吊销指定临时分享（幂等）
func (s *Store) RevokeAccountShare(id int64) error {
	if id <= 0 {
		return errors.New("无效的分享 ID")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.writeDB.Exec(
		`UPDATE account_shares SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?`,
		formatShareTime(time.Now().UTC()), id,
	)
	if err != nil {
		return fmt.Errorf("吊销临时分享失败: %w", err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrShareNotFound
	}
	return nil
}

// DeleteAccountShare 删除指定临时分享记录
func (s *Store) DeleteAccountShare(id int64) error {
	if id <= 0 {
		return errors.New("无效的分享 ID")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.writeDB.Exec(`DELETE FROM account_shares WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("删除临时分享失败: %w", err)
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return ErrShareNotFound
	}
	return nil
}

func shareAllowedRecipientSet(recipients []string) map[string]struct{} {
	set := make(map[string]struct{}, len(recipients))
	for _, r := range recipients {
		clean := strings.ToLower(strings.TrimSpace(r))
		if clean != "" {
			set[clean] = struct{}{}
		}
	}
	return set
}

func collectHeaderAddresses(raw string) ([]string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, true
	}
	if strings.ContainsAny(trimmed, "\r\n") {
		return nil, false
	}
	seen := make(map[string]struct{})
	out := make([]string, 0, 2)
	addAddr := func(addr string) bool {
		clean := strings.ToLower(strings.TrimSpace(addr))
		if clean == "" || !strings.Contains(clean, "@") {
			return false
		}
		if _, ok := seen[clean]; ok {
			return true
		}
		seen[clean] = struct{}{}
		out = append(out, clean)
		return true
	}
	list, listErr := netmail.ParseAddressList(trimmed)
	if listErr == nil && len(list) > 0 {
		for _, addr := range list {
			if addr == nil || !addAddr(addr.Address) {
				return nil, false
			}
		}
		return out, len(out) > 0
	}
	single, singleErr := netmail.ParseAddress(trimmed)
	if singleErr != nil || single == nil {
		return nil, false
	}
	if !addAddr(single.Address) {
		return nil, false
	}
	return out, len(out) > 0
}

// MatchesShareRecipientSubset 全量校验 Delivered-To / To / Cc 收件人集合是否严格为授权白名单子集：
// 任一字段畸形无法解析、收件人总数为 0（Bcc 空头回退）或出现任意未授权收件人时一律拒绝。
func MatchesShareRecipientSubset(deliveredTo, toHeader, ccHeader string, allowedSet map[string]struct{}) bool {
	if len(allowedSet) == 0 {
		return false
	}
	all := make([]string, 0, 4)
	for _, field := range []string{deliveredTo, toHeader, ccHeader} {
		addrs, ok := collectHeaderAddresses(field)
		if !ok {
			return false
		}
		all = append(all, addrs...)
	}
	if len(all) == 0 {
		return false
	}
	for _, addr := range all {
		if _, ok := allowedSet[addr]; !ok {
			return false
		}
	}
	return true
}

func sanitizeShareVerifyURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	u, err := url.Parse(s)
	if err != nil || u == nil || u.Host == "" {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && scheme != "http" {
		return ""
	}
	return s
}

// ExtractPlainTextFromHTML 使用 x/net/html 词法分析将富文本安全裁剪为纯文本摘要（绝不保留任何标签或外链媒体）
func ExtractPlainTextFromHTML(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return ""
	}
	z := html.NewTokenizer(strings.NewReader(raw))
	var b strings.Builder
	skipStack := 0
	isBlock := func(tag string) bool {
		switch tag {
		case "br", "p", "div", "li", "ul", "ol", "tr", "table", "section", "article", "header", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre":
			return true
		default:
			return false
		}
	}
	for {
		tt := z.Next()
		if tt == html.ErrorToken {
			break
		}
		switch tt {
		case html.StartTagToken, html.SelfClosingTagToken:
			nameBytes, _ := z.TagName()
			tag := strings.ToLower(string(nameBytes))
			if tag == "script" || tag == "style" || tag == "head" || tag == "noscript" || tag == "svg" {
				if tt == html.StartTagToken {
					skipStack++
				}
				continue
			}
			if skipStack == 0 && isBlock(tag) {
				b.WriteByte('\n')
			}
		case html.EndTagToken:
			nameBytes, _ := z.TagName()
			tag := strings.ToLower(string(nameBytes))
			if tag == "script" || tag == "style" || tag == "head" || tag == "noscript" || tag == "svg" {
				if skipStack > 0 {
					skipStack--
				}
				continue
			}
			if skipStack == 0 && isBlock(tag) {
				b.WriteByte('\n')
			}
		case html.TextToken:
			if skipStack == 0 {
				b.Write(z.Text())
			}
		}
	}
	lines := strings.Split(strings.ReplaceAll(b.String(), "\r\n", "\n"), "\n")
	cleaned := make([]string, 0, len(lines))
	for _, line := range lines {
		collapsed := strings.Join(strings.Fields(line), " ")
		if collapsed != "" {
			cleaned = append(cleaned, collapsed)
		}
	}
	return strings.TrimSpace(strings.Join(cleaned, "\n"))
}

// ListMessagesForShare 按分享三重水位与收件人严格子集约束查询只读邮件视图。
// 收件人严格子集校验依赖 Go 层地址解析，因此按 id 游标分批向前扫描，直到凑满 limit 封合格邮件或扫描完水位内全部记录，
// 避免 SQL 先 LIMIT 截断后被同账号其他别名邮件占满名额导致目标别名的新邮件永久饿死。
func (s *Store) ListMessagesForShare(share *AccountShare, afterID int64, limit int) ([]SharedMessageView, error) {
	if share == nil {
		return []SharedMessageView{}, nil
	}
	if limit <= 0 {
		limit = shareDefaultPageLimit
	}
	if limit > shareMaxPageLimit {
		limit = shareMaxPageLimit
	}
	watermark := share.MinMessageID
	if afterID > watermark {
		watermark = afterID
	}
	createdCutoff := share.CreatedAt.UTC().Add(-shareCreatedSkewTolerance)
	receivedCutoff := share.CreatedAt.UTC().Add(-shareReceivedWatermarkLag)
	allowedSet := shareAllowedRecipientSet(share.AllowedRecipients)
	if len(allowedSet) == 0 {
		return []SharedMessageView{}, nil
	}

	const (
		shareScanBatchRows = 200
		shareMaxScanRows   = 20000
	)
	out := make([]SharedMessageView, 0, limit)
	scanned := 0
	cursor := watermark
	for len(out) < limit && scanned < shareMaxScanRows {
		batchLimit := shareScanBatchRows
		if rem := shareMaxScanRows - scanned; rem < batchLimit {
			batchLimit = rem
		}
		rows, err := s.readDB.Query(`
			SELECT
				m.id, m.subject, m.from_name, m.from_address, m.to_address, m.cc_address,
				COALESCE(m.delivered_to, ''), m.received_at, m.created_at,
				COALESCE(m.otp_code, ''), COALESCE(m.verify_url, ''),
				COALESCE(m.snippet, ''), COALESCE(m.text_body, ''), COALESCE(m.html_body, '')
			FROM messages m
			WHERE m.account_id = ?
			  AND m.is_deleted = 0
			  AND COALESCE(m.direction, 'inbound') != 'outbound'
			  AND UPPER(TRIM(COALESCE(m.mailbox, 'INBOX'))) IN ('', 'INBOX')
			  AND m.id > ?
			  AND substr(REPLACE(m.created_at, 'T', ' '), 1, 19) >= ?
			  AND substr(REPLACE(m.received_at, 'T', ' '), 1, 19) >= ?
			ORDER BY m.id ASC
			LIMIT ?
		`,
			share.AccountID,
			cursor,
			formatShareSQLPrefixTime(createdCutoff),
			formatShareSQLPrefixTime(receivedCutoff),
			batchLimit,
		)
		if err != nil {
			return nil, fmt.Errorf("查询分享邮件失败: %w", err)
		}
		batchRows := 0
		var lastID int64
		for rows.Next() {
			var (
				id                                                       int64
				subject, fromName, fromAddr, toAddr, ccAddr, deliveredTo string
				receivedRaw, createdRaw                                  any
				otpCode, verifyURL, snippet, textBody, htmlBody          string
			)
			if scanErr := rows.Scan(
				&id, &subject, &fromName, &fromAddr, &toAddr, &ccAddr,
				&deliveredTo, &receivedRaw, &createdRaw,
				&otpCode, &verifyURL, &snippet, &textBody, &htmlBody,
			); scanErr != nil {
				_ = rows.Close()
				return nil, scanErr
			}
			batchRows++
			lastID = id
			// OTPOnly 分享只允许露出真正包含验证码或验证链接的邮件，普通邮件的发件人与主题也必须拦截
			if share.OTPOnly && strings.TrimSpace(otpCode) == "" && strings.TrimSpace(verifyURL) == "" {
				continue
			}
			// 水位 2：入库时间 Go 层精确解析双重校验
			msgCreatedAt, okCreated := parseShareTimeValue(createdRaw)
			if !okCreated || msgCreatedAt.Before(createdCutoff) {
				continue
			}
			// 水位 3：原始邮件接收时间 Go 层精确解析双重校验（彻底拦截后台历史回填穿透）
			msgReceivedAt, okReceived := parseShareTimeValue(receivedRaw)
			if !okReceived || msgReceivedAt.Before(receivedCutoff) {
				continue
			}
			// 全量收件人严格子集校验（封堵抄送/合发跨别名泄密与空收件人回退）
			if !MatchesShareRecipientSubset(deliveredTo, toAddr, ccAddr, allowedSet) {
				continue
			}

			view := SharedMessageView{
				ID:          id,
				Subject:     subject,
				FromName:    fromName,
				FromAddress: fromAddr,
				ToAddress:   toAddr,
				DeliveredTo: deliveredTo,
				ReceivedAt:  msgReceivedAt,
				OTPCode:     otpCode,
				VerifyURL:   sanitizeShareVerifyURL(verifyURL),
			}
			if !share.OTPOnly {
				plain := textBody
				if strings.TrimSpace(plain) == "" && strings.TrimSpace(htmlBody) != "" {
					plain = ExtractPlainTextFromHTML(htmlBody)
				}
				view.TextBody = plain
				view.Snippet = snippet
				if strings.TrimSpace(view.Snippet) == "" && strings.TrimSpace(plain) != "" {
					short := strings.Join(strings.Fields(plain), " ")
					runes := []rune(short)
					if len(runes) > 160 {
						short = string(runes[:160]) + "…"
					}
					view.Snippet = short
				}
			}
			out = append(out, view)
			if len(out) >= limit {
				break
			}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
		scanned += batchRows
		if batchRows < batchLimit || lastID <= cursor {
			break
		}
		cursor = lastID
	}
	return out, nil
}
