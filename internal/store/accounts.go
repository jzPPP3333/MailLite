package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/httputil"
)

var reOAuthTenant = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$`)

const (
	AuthTypePassword = "password"
	AuthTypeOAuth2   = "oauth2"

	// CFInboundProvider 标记仅承接 Cloudflare Email Routing 实时推送、无远端 IMAP/Graph 服务器的逻辑收件账号
	CFInboundProvider = "cf_inbound"
)

// IsCFInboundProvider 判断账号提供方是否为 Cloudflare Email Routing 纯入站逻辑账号
func IsCFInboundProvider(provider string) bool {
	return strings.EqualFold(strings.TrimSpace(provider), CFInboundProvider)
}

// NormalizeAuthType 规范化并校验邮箱认证方式（默认 password，支持 oauth2）
func NormalizeAuthType(raw string) (string, error) {
	s := strings.ToLower(strings.TrimSpace(raw))
	switch s {
	case "", AuthTypePassword:
		return AuthTypePassword, nil
	case AuthTypeOAuth2, "xoauth2":
		return AuthTypeOAuth2, nil
	default:
		return "", fmt.Errorf("不支持的认证方式 %q（仅支持 password / oauth2）", raw)
	}
}

// ValidateOAuthTenant 校验并规范化 Microsoft Entra ID 租户标识（留空默认为 common）
func ValidateOAuthTenant(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "common", nil
	}
	if !reOAuthTenant.MatchString(s) || strings.Contains(s, "..") || strings.HasSuffix(s, ".") {
		return "", fmt.Errorf("无效的 Microsoft Tenant 标识 %q", raw)
	}
	return s, nil
}

// OAuthCredentials 保存 AES-256-GCM 加密存储的 OAuth2 令牌与客户端凭据（严禁序列化对外输出）
type OAuthCredentials struct {
	Provider     string    `json:"provider"`
	ClientID     string    `json:"client_id"`
	ClientSecret string    `json:"client_secret,omitempty"`
	Tenant       string    `json:"tenant"`
	RefreshToken string    `json:"refresh_token"`
	AccessToken  string    `json:"access_token,omitempty"`
	TokenType    string    `json:"token_type,omitempty"`
	Scope        string    `json:"scope,omitempty"`
	ExpiresAt    time.Time `json:"expires_at,omitempty"`
	UpdatedAt    time.Time `json:"updated_at,omitempty"`

	// Microsoft Entra v2.0 下 outlook.office.com（IMAP/SMTP）与 graph.microsoft.com 受众互斥，
	// 独立缓存 Graph 受众访问令牌，避免与 IMAP 的 AccessToken 互相覆盖。
	GraphAccessToken string    `json:"graph_access_token,omitempty"`
	GraphScope       string    `json:"graph_scope,omitempty"`
	GraphExpiresAt   time.Time `json:"graph_expires_at,omitempty"`
}

// OAuthAccountMeta 保存仅含非敏感信息的 OAuth2 展示元数据（持久化于 accounts.oauth_meta）
type OAuthAccountMeta struct {
	Provider  string     `json:"provider,omitempty"`
	ClientID  string     `json:"client_id,omitempty"`
	Tenant    string     `json:"tenant,omitempty"`
	Scope     string     `json:"scope,omitempty"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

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

// Account 表示单个邮箱账号元数据及运行期统计（密码与 OAuth2 令牌全程脱敏）
type Account struct {
	ID                    int64             `json:"id"`
	Email                 string            `json:"email"`
	DisplayName           string            `json:"display_name"`
	Provider              string            `json:"provider"`
	IMAPHost              string            `json:"imap_host"`
	IMAPPort              int               `json:"imap_port"`
	SMTPHost              string            `json:"smtp_host"`
	SMTPPort              int               `json:"smtp_port"`
	SMTPUsername          string            `json:"smtp_username"`
	Identities            []AccountIdentity `json:"identities,omitempty"`
	AuthType              string            `json:"auth_type"`
	EncryptedPassword     string            `json:"-"`
	EncryptedSMTPPassword string            `json:"-"`
	EncryptedOAuth        string            `json:"-"`
	OAuthMetaRaw          string            `json:"-"`
	ProxyMode             string            `json:"proxy_mode"`
	CustomProxy           string            `json:"custom_proxy"`
	InitialFetchLimit     int               `json:"initial_fetch_limit"`
	PreferredTransport    string            `json:"preferred_transport"`
	SyncDaysLimit         int               `json:"sync_days_limit"`
	ExcludeFromUnified    bool              `json:"exclude_from_unified"`
	PauseBackgroundPoll   bool              `json:"pause_background_poll"`
	GroupName             string            `json:"group_name"`
	AccentColor           string            `json:"accent_color"`
	CatchallDomain        string            `json:"catchall_domain"`
	DefaultSignature      string            `json:"default_signature"`
	FullSyncDone          bool              `json:"full_sync_done"`
	SortOrder             int               `json:"sort_order"`
	Enabled               bool              `json:"enabled"`
	UIDValidity           uint32            `json:"uid_validity"`
	LastSyncedUID         uint32            `json:"last_synced_uid"`
	Status                string            `json:"status"`
	LastError             string            `json:"last_error"`
	LastSyncAt            *time.Time        `json:"last_sync_at"`
	CreatedAt             time.Time         `json:"created_at"`
	UnreadCount           int               `json:"unread_count"`
	TotalCount            int               `json:"total_count"`
	HasPassword           bool              `json:"has_password"`
	HasSMTPPassword       bool              `json:"has_smtp_password"`
	HasOAuthToken         bool              `json:"has_oauth_token"`
	OAuthProvider         string            `json:"oauth_provider,omitempty"`
	OAuthClientID         string            `json:"oauth_client_id,omitempty"`
	OAuthTenant           string            `json:"oauth_tenant,omitempty"`
	OAuthScope            string            `json:"oauth_scope,omitempty"`
	OAuthExpiresAt        *time.Time        `json:"oauth_expires_at,omitempty"`
	SyncingFull           bool              `json:"syncing_full,omitempty"`
	SyncQueued            bool              `json:"sync_queued,omitempty"`
	SyncSynced            int               `json:"sync_synced,omitempty"`
	SyncTotal             int               `json:"sync_total,omitempty"`
}

// AccountInput 创建或更新账号参数
type AccountInput struct {
	Email               string  `json:"email"`
	DisplayName         string  `json:"display_name"`
	Provider            string  `json:"provider"`
	IMAPHost            string  `json:"imap_host"`
	IMAPPort            int     `json:"imap_port"`
	SMTPHost            string  `json:"smtp_host"`
	SMTPPort            int     `json:"smtp_port"`
	SMTPUsername        string  `json:"smtp_username,omitempty"`
	SMTPPassword        string  `json:"smtp_password,omitempty"`
	AuthType            string  `json:"auth_type"`
	Password            string  `json:"password"`
	OAuthTicket         string  `json:"oauth_ticket,omitempty"`
	OAuthProvider       string  `json:"oauth_provider,omitempty"`
	OAuthClientID       string  `json:"oauth_client_id,omitempty"`
	OAuthClientSecret   string  `json:"oauth_client_secret,omitempty"`
	OAuthTenant         string  `json:"oauth_tenant,omitempty"`
	OAuthRefreshToken   string  `json:"oauth_refresh_token,omitempty"`
	OAuthAccessToken    string  `json:"oauth_access_token,omitempty"`
	OAuthScope          string  `json:"oauth_scope,omitempty"`
	OAuthExpiresAt      string  `json:"oauth_expires_at,omitempty"`
	ProxyMode           string  `json:"proxy_mode"`
	CustomProxy         string  `json:"custom_proxy"`
	InitialFetchLimit   int     `json:"initial_fetch_limit"`
	Enabled             *bool   `json:"enabled"`
	PreferredTransport  *string `json:"preferred_transport,omitempty"`
	SyncDaysLimit       *int    `json:"sync_days_limit,omitempty"`
	ExcludeFromUnified  *bool   `json:"exclude_from_unified,omitempty"`
	PauseBackgroundPoll *bool   `json:"pause_background_poll,omitempty"`
	GroupName           *string `json:"group_name,omitempty"`
	AccentColor         *string `json:"accent_color,omitempty"`
	CatchallDomain      *string `json:"catchall_domain,omitempty"`
	DefaultSignature    *string `json:"default_signature,omitempty"`
}

func normalizePreferredTransport(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "imap":
		return "imap"
	case "graph":
		return "graph"
	default:
		return "auto"
	}
}

func normalizeCatchallDomain(raw string) string {
	return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(raw), "@"))
}

func normalizeSyncDaysLimit(v int) int {
	if v < 0 {
		return 0
	}
	return v
}

func parseOptionalRFC3339(raw string) time.Time {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC()
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC()
	}
	return time.Time{}
}

func (s *Store) encryptOAuthCredentials(cred *OAuthCredentials) (encrypted string, metaJSON string, err error) {
	if cred == nil {
		return "", "", errors.New("OAuth2 凭证不能为空")
	}
	norm := *cred
	norm.Provider = strings.ToLower(strings.TrimSpace(norm.Provider))
	if norm.Provider == "" {
		norm.Provider = "microsoft"
	}
	norm.ClientID = strings.TrimSpace(norm.ClientID)
	norm.ClientSecret = strings.TrimSpace(norm.ClientSecret)
	tenant, tErr := ValidateOAuthTenant(norm.Tenant)
	if tErr != nil {
		return "", "", tErr
	}
	norm.Tenant = tenant
	norm.RefreshToken = strings.TrimSpace(norm.RefreshToken)
	norm.AccessToken = strings.TrimSpace(norm.AccessToken)
	norm.TokenType = strings.TrimSpace(norm.TokenType)
	if norm.TokenType == "" {
		norm.TokenType = "Bearer"
	}
	norm.Scope = strings.TrimSpace(norm.Scope)
	norm.GraphAccessToken = strings.TrimSpace(norm.GraphAccessToken)
	norm.GraphScope = strings.TrimSpace(norm.GraphScope)
	if !norm.GraphExpiresAt.IsZero() {
		norm.GraphExpiresAt = norm.GraphExpiresAt.UTC()
	}
	if norm.RefreshToken == "" {
		return "", "", errors.New("OAuth2 Refresh Token 不能为空")
	}
	if norm.UpdatedAt.IsZero() {
		norm.UpdatedAt = time.Now().UTC()
	} else {
		norm.UpdatedAt = norm.UpdatedAt.UTC()
	}
	if !norm.ExpiresAt.IsZero() {
		norm.ExpiresAt = norm.ExpiresAt.UTC()
	}

	rawCred, err := json.Marshal(norm)
	if err != nil {
		return "", "", fmt.Errorf("序列化 OAuth2 凭证失败: %w", err)
	}
	enc, err := s.vault.Encrypt(string(rawCred))
	if err != nil {
		return "", "", fmt.Errorf("加密 OAuth2 凭证失败: %w", err)
	}

	meta := OAuthAccountMeta{
		Provider: norm.Provider,
		ClientID: norm.ClientID,
		Tenant:   norm.Tenant,
		Scope:    norm.Scope,
	}
	if !norm.ExpiresAt.IsZero() {
		t := norm.ExpiresAt
		meta.ExpiresAt = &t
	}
	if !norm.UpdatedAt.IsZero() {
		t := norm.UpdatedAt
		meta.UpdatedAt = &t
	}
	rawMeta, err := json.Marshal(meta)
	if err != nil {
		return "", "", fmt.Errorf("序列化 OAuth2 元数据失败: %w", err)
	}
	return enc, string(rawMeta), nil
}

// CreateAccount 新增加密存储的邮箱账号（支持密码与 OAuth2 两种认证模式）
func (s *Store) CreateAccount(in AccountInput) (*Account, error) {
	email := strings.ToLower(strings.TrimSpace(in.Email))
	if email == "" || !strings.Contains(email, "@") {
		return nil, errors.New("请输入有效的邮箱地址")
	}
	authTypeInput := in.AuthType
	if strings.TrimSpace(authTypeInput) == "" && strings.TrimSpace(in.OAuthRefreshToken) != "" {
		authTypeInput = AuthTypeOAuth2
	}
	authType, err := NormalizeAuthType(authTypeInput)
	if err != nil {
		return nil, err
	}
	isCFInbound := IsCFInboundProvider(in.Provider)

	encryptedPwd := ""
	if strings.TrimSpace(in.Password) != "" {
		secret := crypto.NormalizeSecret(in.Provider, in.Password)
		if secret != "" {
			encryptedPwd, err = s.vault.Encrypt(secret)
			if err != nil {
				return nil, err
			}
		}
	}
	encryptedSMTPPwd := ""
	if rawSMTPPwd := strings.TrimSpace(in.SMTPPassword); rawSMTPPwd != "" && rawSMTPPwd != "CLEAR" {
		secret := crypto.NormalizeSecret(in.Provider, rawSMTPPwd)
		if secret != "" {
			encryptedSMTPPwd, err = s.vault.Encrypt(secret)
			if err != nil {
				return nil, err
			}
		}
	}

	encryptedOAuth := ""
	oauthMetaRaw := ""
	if authType == AuthTypeOAuth2 {
		cred := &OAuthCredentials{
			Provider:     in.OAuthProvider,
			ClientID:     in.OAuthClientID,
			ClientSecret: in.OAuthClientSecret,
			Tenant:       in.OAuthTenant,
			RefreshToken: in.OAuthRefreshToken,
			AccessToken:  in.OAuthAccessToken,
			Scope:        in.OAuthScope,
			ExpiresAt:    parseOptionalRFC3339(in.OAuthExpiresAt),
			UpdatedAt:    time.Now().UTC(),
		}
		encryptedOAuth, oauthMetaRaw, err = s.encryptOAuthCredentials(cred)
		if err != nil {
			return nil, err
		}
	} else if encryptedPwd == "" && !isCFInbound {
		// cf_inbound 逻辑账号只承接 Webhook 推送入库，不连接任何远端邮箱服务器，允许不设置密码
		return nil, errors.New("请输入应用专用密码或客户端授权码")
	}

	if in.IMAPPort <= 0 {
		in.IMAPPort = 993
	}
	smtpHost := strings.TrimSpace(in.SMTPHost)
	smtpUsername := strings.TrimSpace(in.SMTPUsername)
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
	preferredTransport := "auto"
	if in.PreferredTransport != nil {
		preferredTransport = normalizePreferredTransport(*in.PreferredTransport)
	}
	syncDaysLimit := 0
	if in.SyncDaysLimit != nil {
		syncDaysLimit = normalizeSyncDaysLimit(*in.SyncDaysLimit)
	}
	excludeFromUnified := 0
	if in.ExcludeFromUnified != nil && *in.ExcludeFromUnified {
		excludeFromUnified = 1
	}
	pauseBackgroundPoll := 0
	if in.PauseBackgroundPoll != nil && *in.PauseBackgroundPoll {
		pauseBackgroundPoll = 1
	}
	if isCFInbound {
		pauseBackgroundPoll = 1
		if strings.TrimSpace(in.IMAPHost) == "" {
			in.IMAPHost = "cf-inbound.local"
		}
	}
	groupName := ""
	if in.GroupName != nil {
		groupName = strings.TrimSpace(*in.GroupName)
	}
	accentColor := ""
	if in.AccentColor != nil {
		accentColor = strings.TrimSpace(*in.AccentColor)
	}
	catchallDomain := ""
	if in.CatchallDomain != nil {
		catchallDomain = normalizeCatchallDomain(*in.CatchallDomain)
	}
	defaultSignature := ""
	if in.DefaultSignature != nil {
		defaultSignature = *in.DefaultSignature
	}

	s.writeMu.Lock()
	var nextSortOrder int
	_ = s.writeDB.QueryRow(`SELECT COALESCE(MAX(sort_order), 0) + 1 FROM accounts`).Scan(&nextSortOrder)
	if nextSortOrder <= 0 {
		nextSortOrder = 1
	}
	res, err := s.writeDB.Exec(`
		INSERT INTO accounts (
			email, display_name, provider, imap_host, imap_port, smtp_host, smtp_port, smtp_username,
			auth_type, encrypted_password, encrypted_smtp_password, encrypted_oauth, oauth_meta,
			proxy_mode, custom_proxy, initial_fetch_limit,
			sort_order, enabled, status, created_at,
			preferred_transport, sync_days_limit, exclude_from_unified, pause_background_poll,
			group_name, accent_color, catchall_domain, default_signature
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		email,
		strings.TrimSpace(in.DisplayName),
		strings.ToLower(strings.TrimSpace(in.Provider)),
		strings.TrimSpace(in.IMAPHost),
		in.IMAPPort,
		smtpHost,
		smtpPort,
		smtpUsername,
		authType,
		encryptedPwd,
		encryptedSMTPPwd,
		encryptedOAuth,
		oauthMetaRaw,
		proxyMode,
		customProxy,
		in.InitialFetchLimit,
		nextSortOrder,
		enabled,
		status,
		time.Now().UTC(),
		preferredTransport,
		syncDaysLimit,
		excludeFromUnified,
		pauseBackgroundPoll,
		groupName,
		accentColor,
		catchallDomain,
		defaultSignature,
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

func isMicrosoftOfficialIMAPHostName(host string) bool {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "outlook.office365.com", "imap-mail.outlook.com", "outlook.office.com", "partner.outlook.cn":
		return true
	default:
		return false
	}
}

// UpdateAccount 更新账号信息（若 Password 或 OAuthRefreshToken 为空则保留原加密凭证）
func (s *Store) UpdateAccount(id int64, in AccountInput) (*Account, error) {
	existing, err := s.GetAccount(id)
	if err != nil {
		return nil, err
	}

	existingAuthType, err := NormalizeAuthType(existing.AuthType)
	if err != nil {
		existingAuthType = AuthTypePassword
	}
	targetAuthInput := strings.TrimSpace(in.AuthType)
	if targetAuthInput == "" {
		if strings.TrimSpace(in.OAuthRefreshToken) != "" {
			targetAuthInput = AuthTypeOAuth2
		} else {
			targetAuthInput = existingAuthType
		}
	}
	authType, err := NormalizeAuthType(targetAuthInput)
	if err != nil {
		return nil, err
	}

	encryptedPwd := existing.EncryptedPassword
	passwordChanged := false
	if strings.TrimSpace(in.Password) != "" {
		provider := in.Provider
		if provider == "" {
			provider = existing.Provider
		}
		secret := crypto.NormalizeSecret(provider, in.Password)
		if secret != "" {
			encryptedPwd, err = s.vault.Encrypt(secret)
			if err != nil {
				return nil, err
			}
			passwordChanged = true
		}
	}

	encryptedSMTPPwd := existing.EncryptedSMTPPassword
	smtpPasswordChanged := false
	smtpPasswordProvided := false
	if rawSMTP := strings.TrimSpace(in.SMTPPassword); rawSMTP == "CLEAR" {
		encryptedSMTPPwd = ""
		smtpPasswordChanged = true
	} else if rawSMTP != "" {
		provider := in.Provider
		if provider == "" {
			provider = existing.Provider
		}
		secret := crypto.NormalizeSecret(provider, rawSMTP)
		if secret != "" {
			encryptedSMTPPwd, err = s.vault.Encrypt(secret)
			if err != nil {
				return nil, err
			}
			smtpPasswordChanged = true
			smtpPasswordProvided = true
		}
	}

	encryptedOAuth := ""
	oauthMetaRaw := ""
	oauthChanged := false
	wantOAuthMetaPatch := false
	var patchClientID, patchTenant, patchClientSecret string

	if authType == AuthTypeOAuth2 {
		if strings.TrimSpace(in.OAuthRefreshToken) != "" {
			clientID := strings.TrimSpace(in.OAuthClientID)
			tenant := strings.TrimSpace(in.OAuthTenant)
			secret := strings.TrimSpace(in.OAuthClientSecret)
			provider := strings.TrimSpace(in.OAuthProvider)
			if existing.EncryptedOAuth != "" {
				if prev, dErr := s.DecryptAccountOAuth(existing); dErr == nil && prev != nil {
					if provider == "" {
						provider = prev.Provider
					}
					if clientID == "" {
						clientID = prev.ClientID
					}
					if tenant == "" {
						tenant = prev.Tenant
					}
					if secret == "" && clientID == prev.ClientID {
						secret = prev.ClientSecret
					}
				}
			}
			cred := &OAuthCredentials{
				Provider:     provider,
				ClientID:     clientID,
				ClientSecret: secret,
				Tenant:       tenant,
				RefreshToken: in.OAuthRefreshToken,
				AccessToken:  in.OAuthAccessToken,
				Scope:        in.OAuthScope,
				ExpiresAt:    parseOptionalRFC3339(in.OAuthExpiresAt),
				UpdatedAt:    time.Now().UTC(),
			}
			encryptedOAuth, oauthMetaRaw, err = s.encryptOAuthCredentials(cred)
			if err != nil {
				return nil, err
			}
			oauthChanged = true
		} else {
			if strings.TrimSpace(existing.EncryptedOAuth) == "" {
				return nil, errors.New("切换到 OAuth2 模式时请先完成授权登录或填入 Refresh Token")
			}
			patchClientID = strings.TrimSpace(in.OAuthClientID)
			if rawTen := strings.TrimSpace(in.OAuthTenant); rawTen != "" {
				normTen, tErr := ValidateOAuthTenant(rawTen)
				if tErr != nil {
					return nil, tErr
				}
				patchTenant = normTen
			}
			patchClientSecret = strings.TrimSpace(in.OAuthClientSecret)
			if patchClientID != "" || patchTenant != "" || patchClientSecret != "" {
				wantOAuthMetaPatch = true
			}
		}
	} else {
		if !passwordChanged && strings.TrimSpace(existing.EncryptedPassword) == "" {
			return nil, errors.New("切换到密码模式时请输入应用专用密码或授权码")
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
	smtpUsername := strings.TrimSpace(in.SMTPUsername)
	smtpPort := in.SMTPPort
	if smtpPort < 0 {
		smtpPort = 0
	}
	existingIMAPHost := strings.TrimSpace(existing.IMAPHost)
	imapHostChanged := existingIMAPHost != "" &&
		!strings.EqualFold(host, existingIMAPHost) &&
		!(isMicrosoftOfficialIMAPHostName(host) && isMicrosoftOfficialIMAPHostName(existingIMAPHost))
	if imapHostChanged {
		if authType == AuthTypePassword && !passwordChanged {
			return nil, errors.New("已修改 IMAP 服务器地址，为防止凭据外泄请重新输入密码或授权码后再保存")
		}
		if authType == AuthTypeOAuth2 && !oauthChanged {
			return nil, errors.New("已修改 IMAP 服务器地址，为防止凭据外泄请重新完成 OAuth2 授权或填写 Refresh Token 后再保存")
		}
	}
	forceClearLegacyPassword := false
	forceClearDedicatedSMTPPassword := false
	smtpTargetChanged := (smtpHost != strings.TrimSpace(existing.SMTPHost) || smtpUsername != strings.TrimSpace(existing.SMTPUsername)) &&
		(smtpHost != "" || smtpUsername != "")
	if !passwordChanged && !smtpPasswordProvided && (imapHostChanged || smtpTargetChanged) {
		if authType == AuthTypePassword {
			return nil, errors.New("已修改 SMTP 服务器或登录用户名，请重新输入邮箱密码或独立 SMTP 密码后再保存")
		}
		forceClearLegacyPassword = true
		if strings.TrimSpace(existing.EncryptedSMTPPassword) != "" {
			forceClearDedicatedSMTPPassword = true
		}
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
	preferredTransport := normalizePreferredTransport(existing.PreferredTransport)
	if in.PreferredTransport != nil {
		preferredTransport = normalizePreferredTransport(*in.PreferredTransport)
	}
	syncDaysLimit := normalizeSyncDaysLimit(existing.SyncDaysLimit)
	if in.SyncDaysLimit != nil {
		syncDaysLimit = normalizeSyncDaysLimit(*in.SyncDaysLimit)
	}
	excludeFromUnified := existing.ExcludeFromUnified
	if in.ExcludeFromUnified != nil {
		excludeFromUnified = *in.ExcludeFromUnified
	}
	pauseBackgroundPoll := existing.PauseBackgroundPoll
	if in.PauseBackgroundPoll != nil {
		pauseBackgroundPoll = *in.PauseBackgroundPoll
	}
	groupName := existing.GroupName
	if in.GroupName != nil {
		groupName = strings.TrimSpace(*in.GroupName)
	}
	accentColor := existing.AccentColor
	if in.AccentColor != nil {
		accentColor = strings.TrimSpace(*in.AccentColor)
	}
	catchallDomain := existing.CatchallDomain
	if in.CatchallDomain != nil {
		catchallDomain = normalizeCatchallDomain(*in.CatchallDomain)
	}
	defaultSignature := existing.DefaultSignature
	if in.DefaultSignature != nil {
		defaultSignature = *in.DefaultSignature
	}
	baseConnChanged := passwordChanged ||
		oauthChanged ||
		authType != existingAuthType ||
		email != existing.Email ||
		provider != existing.Provider ||
		host != existing.IMAPHost ||
		port != existing.IMAPPort ||
		proxyMode != existing.ProxyMode ||
		customProxy != existing.CustomProxy

	err = func() error {
		s.writeMu.Lock()
		defer s.writeMu.Unlock()

		// 在写锁内基于最新持久化密文合并 OAuth 元数据变更，避免用锁外旧快照覆盖后台刚轮换的新 Refresh Token
		if wantOAuthMetaPatch {
			var latestEnc string
			if qErr := s.writeDB.QueryRow(`SELECT encrypted_oauth FROM accounts WHERE id = ?`, id).Scan(&latestEnc); qErr != nil {
				if qErr == sql.ErrNoRows {
					return errors.New("未找到该邮箱账号")
				}
				return qErr
			}
			if strings.TrimSpace(latestEnc) == "" {
				return errors.New("切换到 OAuth2 模式时请先完成授权登录或填入 Refresh Token")
			}
			prev, dErr := s.DecryptAccountOAuth(&Account{EncryptedOAuth: latestEnc})
			if dErr != nil {
				return dErr
			}
			changedMeta := false
			if patchClientID != "" && patchClientID != prev.ClientID {
				prev.ClientID = patchClientID
				changedMeta = true
			}
			if patchTenant != "" && patchTenant != prev.Tenant {
				prev.Tenant = patchTenant
				changedMeta = true
			}
			if patchClientSecret != "" && patchClientSecret != prev.ClientSecret {
				prev.ClientSecret = patchClientSecret
				changedMeta = true
			}
			if changedMeta {
				prev.UpdatedAt = time.Now().UTC()
				var encErr error
				encryptedOAuth, oauthMetaRaw, encErr = s.encryptOAuthCredentials(prev)
				if encErr != nil {
					return encErr
				}
				oauthChanged = true
			}
		}

		connChanged := baseConnChanged || oauthChanged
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

		setClauses := []string{
			"email = ?", "display_name = ?", "provider = ?", "imap_host = ?", "imap_port = ?",
			"smtp_host = ?", "smtp_port = ?", "smtp_username = ?", "auth_type = ?",
			"proxy_mode = ?", "custom_proxy = ?",
			"initial_fetch_limit = ?", "full_sync_done = ?", "enabled = ?", "status = ?", "last_error = ?",
			"preferred_transport = ?", "sync_days_limit = ?", "exclude_from_unified = ?", "pause_background_poll = ?",
			"group_name = ?", "accent_color = ?", "catchall_domain = ?", "default_signature = ?",
		}
		args := []any{
			email,
			strings.TrimSpace(in.DisplayName),
			provider,
			host,
			port,
			smtpHost,
			smtpPort,
			smtpUsername,
			authType,
			proxyMode,
			customProxy,
			fetchLimit,
			fullSyncDoneInt,
			enabledInt,
			status,
			lastError,
			preferredTransport,
			syncDaysLimit,
			boolToInt(excludeFromUnified),
			boolToInt(pauseBackgroundPoll),
			groupName,
			accentColor,
			catchallDomain,
			defaultSignature,
		}
		if passwordChanged {
			setClauses = append(setClauses, "encrypted_password = ?")
			args = append(args, encryptedPwd)
		} else if forceClearLegacyPassword {
			setClauses = append(setClauses, "encrypted_password = ''")
		}
		if smtpPasswordChanged {
			setClauses = append(setClauses, "encrypted_smtp_password = ?")
			args = append(args, encryptedSMTPPwd)
		} else if forceClearDedicatedSMTPPassword {
			setClauses = append(setClauses, "encrypted_smtp_password = ''")
		}
		if oauthChanged {
			setClauses = append(setClauses, "encrypted_oauth = ?", "oauth_meta = ?")
			args = append(args, encryptedOAuth, oauthMetaRaw)
		}
		args = append(args, id)

		query := "UPDATE accounts SET " + strings.Join(setClauses, ", ") + " WHERE id = ?"
		if _, execErr := s.writeDB.Exec(query, args...); execErr != nil {
			return fmt.Errorf("更新邮箱账号失败: %w", execErr)
		}
		if fullSyncDoneInt == 0 {
			if fetchLimit == FullSyncFetchLimit && existing.InitialFetchLimit != FullSyncFetchLimit {
				// 通过账号设置切换到全量同步时，必须与 RequestAccountFullSync 保持一致：
				// 递增同步代次使在途旧会话写回失效，并清空 Graph deltaToken/nextLink，否则 Graph 账号仍沿旧游标增量拉取
				_, _ = s.writeDB.Exec(`UPDATE accounts SET sync_epoch = COALESCE(sync_epoch, 0) + 1 WHERE id = ?`, id)
				_, _ = s.writeDB.Exec(`UPDATE account_folder_cursors SET full_sync_done = 0, delta_token = '', next_link = '' WHERE account_id = ?`, id)
			} else {
				_, _ = s.writeDB.Exec(`UPDATE account_folder_cursors SET full_sync_done = 0 WHERE account_id = ?`, id)
			}
		}
		return nil
	}()
	if err != nil {
		return nil, err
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

// buildGetAccountSQL 构造单账号配置与主收件箱统计查询；
// LEFT JOIN 直接限定 m.is_deleted = 0，可命中 idx_messages_stats_cover 前缀 (is_deleted, account_id) 实现覆盖索引查询。
func buildGetAccountSQL() string {
	inboxCond := sqlInboxCondition("m")
	return fmt.Sprintf(`
		SELECT
			a.id, a.email, a.display_name, a.provider, a.imap_host, a.imap_port, a.smtp_host, a.smtp_port, a.smtp_username,
			a.auth_type, a.encrypted_password, COALESCE(a.encrypted_smtp_password, ''), a.encrypted_oauth, a.oauth_meta,
			a.proxy_mode, a.custom_proxy, a.initial_fetch_limit, a.full_sync_done,
			a.sort_order, a.enabled, a.uid_validity, a.last_synced_uid, a.status, a.last_error,
			a.last_sync_at, a.created_at,
			a.preferred_transport, a.sync_days_limit, a.exclude_from_unified, a.pause_background_poll,
			a.group_name, a.accent_color, a.catchall_domain, a.default_signature,
			COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.is_deleted = 0 AND m.is_read = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0) AS unread_count,
			COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.is_deleted = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0) AS total_count
		FROM accounts a
		LEFT JOIN messages m ON m.account_id = a.id AND m.is_deleted = 0
		WHERE a.id = ?
		GROUP BY a.id
	`, inboxCond)
}

// GetAccount 查询单个邮箱账号及主收件箱未读统计（排除垃圾箱与已发送）
func (s *Store) GetAccount(id int64) (*Account, error) {
	row := s.readDB.QueryRow(buildGetAccountSQL(), id)
	acc, err := scanAccount(row)
	if err != nil {
		return nil, err
	}
	ids, err := s.ListAccountIdentities(acc.ID)
	if err != nil {
		return nil, err
	}
	acc.Identities = ids
	return acc, nil
}

// buildGetAccountConfigSQL 构造仅查询 accounts 单表配置行的 SQL，不关联 messages 也不做统计聚合。
func buildGetAccountConfigSQL() string {
	return `
		SELECT
			a.id, a.email, a.display_name, a.provider, a.imap_host, a.imap_port, a.smtp_host, a.smtp_port, a.smtp_username,
			a.auth_type, a.encrypted_password, COALESCE(a.encrypted_smtp_password, ''), a.encrypted_oauth, a.oauth_meta,
			a.proxy_mode, a.custom_proxy, a.initial_fetch_limit, a.full_sync_done,
			a.sort_order, a.enabled, a.uid_validity, a.last_synced_uid, a.status, a.last_error,
			a.last_sync_at, a.created_at,
			a.preferred_transport, a.sync_days_limit, a.exclude_from_unified, a.pause_background_poll,
			a.group_name, a.accent_color, a.catchall_domain, a.default_signature,
			0 AS unread_count, 0 AS total_count
		FROM accounts a
		WHERE a.id = ?
	`
}

// GetAccountConfig 轻量读取单个邮箱账号配置（仅单表查询 accounts，不做 messages 关联与未读/总数聚合统计）。
func (s *Store) GetAccountConfig(id int64) (*Account, error) {
	row := s.readDB.QueryRow(buildGetAccountConfigSQL(), id)
	acc, err := scanAccount(row)
	if err != nil {
		return nil, err
	}
	ids, err := s.ListAccountIdentities(acc.ID)
	if err != nil {
		return nil, err
	}
	acc.Identities = ids
	return acc, nil
}

// buildListAccountsSQL 构造全部账号配置与主收件箱统计查询（覆盖索引聚合）。
func buildListAccountsSQL() string {
	inboxCond := sqlInboxCondition("m")
	return fmt.Sprintf(`
		SELECT
			a.id, a.email, a.display_name, a.provider, a.imap_host, a.imap_port, a.smtp_host, a.smtp_port, a.smtp_username,
			a.auth_type, a.encrypted_password, COALESCE(a.encrypted_smtp_password, ''), a.encrypted_oauth, a.oauth_meta,
			a.proxy_mode, a.custom_proxy, a.initial_fetch_limit, a.full_sync_done,
			a.sort_order, a.enabled, a.uid_validity, a.last_synced_uid, a.status, a.last_error,
			a.last_sync_at, a.created_at,
			a.preferred_transport, a.sync_days_limit, a.exclude_from_unified, a.pause_background_poll,
			a.group_name, a.accent_color, a.catchall_domain, a.default_signature,
			COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.is_deleted = 0 AND m.is_read = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0) AS unread_count,
			COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND m.is_deleted = 0 AND (%[1]s) THEN 1 ELSE 0 END), 0) AS total_count
		FROM accounts a
		LEFT JOIN messages m ON m.account_id = a.id AND m.is_deleted = 0
		GROUP BY a.id
		ORDER BY a.sort_order ASC, a.id ASC
	`, inboxCond)
}

// ListAccounts 查询所有邮箱账号及各自的主收件箱未读/总数统计（按用户自定义 sort_order 升序返回）
func (s *Store) ListAccounts() ([]Account, error) {
	rows, err := s.readDB.Query(buildListAccountsSQL())
	if err != nil {
		return nil, err
	}
	var list []Account
	for rows.Next() {
		acc, err := scanAccount(rows)
		if err != nil {
			_ = rows.Close()
			return nil, err
		}
		list = append(list, *acc)
	}
	rowErr := rows.Err()
	_ = rows.Close()
	if rowErr != nil {
		return nil, rowErr
	}
	idsByAccount, err := s.listAllAccountIdentities()
	if err != nil {
		return nil, err
	}
	for i := range list {
		list[i].Identities = idsByAccount[list[i].ID]
	}
	return list, nil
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
	if acc == nil || strings.TrimSpace(acc.EncryptedPassword) == "" {
		return "", errors.New("账号未配置密码或授权码")
	}
	return s.vault.Decrypt(acc.EncryptedPassword)
}

// DecryptAccountSMTPPassword 解密独立外部 SMTP 密码；未单独配置时平滑回退复用主收信密码
func (s *Store) DecryptAccountSMTPPassword(acc *Account) (string, error) {
	if acc == nil {
		return "", errors.New("账号为空")
	}
	if strings.TrimSpace(acc.EncryptedSMTPPassword) != "" {
		return s.vault.Decrypt(acc.EncryptedSMTPPassword)
	}
	return s.DecryptAccountPassword(acc)
}

// DecryptAccountOAuth 仅供后台认证与刷新模块在内存中解密 OAuth2 凭证，禁止对外输出
func (s *Store) DecryptAccountOAuth(acc *Account) (*OAuthCredentials, error) {
	if acc == nil || strings.TrimSpace(acc.EncryptedOAuth) == "" {
		return nil, errors.New("账号尚未完成 OAuth2 授权")
	}
	raw, err := s.vault.Decrypt(acc.EncryptedOAuth)
	if err != nil {
		return nil, fmt.Errorf("解密 OAuth2 凭证失败: %w", err)
	}
	var cred OAuthCredentials
	if err := json.Unmarshal([]byte(raw), &cred); err != nil {
		return nil, fmt.Errorf("解析 OAuth2 凭证失败: %w", err)
	}
	if strings.TrimSpace(cred.Tenant) == "" {
		cred.Tenant = "common"
	}
	if strings.TrimSpace(cred.Provider) == "" {
		cred.Provider = "microsoft"
	}
	return &cred, nil
}

// SaveAccountOAuth 原子更新并加密写回刷新后的 OAuth2 令牌与非敏感元数据（不改动同步游标与运行状态）
func (s *Store) SaveAccountOAuth(accountID int64, cred *OAuthCredentials) error {
	if accountID <= 0 {
		return errors.New("无效的账号 ID")
	}
	enc, metaJSON, err := s.encryptOAuthCredentials(cred)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err = s.writeDB.Exec(`
		UPDATE accounts SET encrypted_oauth = ?, oauth_meta = ? WHERE id = ?
	`, enc, metaJSON, accountID)
	return err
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
	tx, err := s.writeDB.Begin()
	if err == nil {
		if _, err = tx.Exec(`
			UPDATE accounts
			SET initial_fetch_limit = ?, full_sync_done = 0, sync_epoch = COALESCE(sync_epoch, 0) + 1
			WHERE id = ?
		`, FullSyncFetchLimit, id); err == nil {
			// 全量回填必须同时清空 Graph deltaToken / nextLink，否则 Graph 会继续沿旧游标增量拉取而跳过历史邮件；
			// 同步代次递增使在途的旧同步会话写回游标时被拒绝，避免刚清空的游标被覆盖。
			if _, err = tx.Exec(`UPDATE account_folder_cursors SET full_sync_done = 0, delta_token = '', next_link = '' WHERE account_id = ?`, id); err == nil {
				err = tx.Commit()
			}
		}
		if err != nil {
			_ = tx.Rollback()
		}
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
	var fullSyncDone, enabled, excludeFromUnified, pauseBackgroundPoll int
	var uidValidity, lastUID, syncDaysLimit int64
	var lastSync sql.NullTime

	err := r.Scan(
		&a.ID, &a.Email, &a.DisplayName, &a.Provider, &a.IMAPHost, &a.IMAPPort, &a.SMTPHost, &a.SMTPPort, &a.SMTPUsername,
		&a.AuthType, &a.EncryptedPassword, &a.EncryptedSMTPPassword, &a.EncryptedOAuth, &a.OAuthMetaRaw,
		&a.ProxyMode, &a.CustomProxy, &a.InitialFetchLimit, &fullSyncDone,
		&a.SortOrder, &enabled, &uidValidity, &lastUID, &a.Status, &a.LastError,
		&lastSync, &a.CreatedAt,
		&a.PreferredTransport, &syncDaysLimit, &excludeFromUnified, &pauseBackgroundPoll,
		&a.GroupName, &a.AccentColor, &a.CatchallDomain, &a.DefaultSignature,
		&a.UnreadCount, &a.TotalCount,
	)
	if err == sql.ErrNoRows {
		return nil, errors.New("未找到该邮箱账号")
	}
	if err != nil {
		return nil, err
	}
	if normAuth, nErr := NormalizeAuthType(a.AuthType); nErr == nil {
		a.AuthType = normAuth
	} else {
		a.AuthType = AuthTypePassword
	}
	a.FullSyncDone = fullSyncDone != 0
	a.Enabled = enabled != 0
	a.PreferredTransport = normalizePreferredTransport(a.PreferredTransport)
	a.SyncDaysLimit = normalizeSyncDaysLimit(int(syncDaysLimit))
	a.ExcludeFromUnified = excludeFromUnified != 0
	a.PauseBackgroundPoll = pauseBackgroundPoll != 0
	a.CatchallDomain = normalizeCatchallDomain(a.CatchallDomain)
	a.UIDValidity = uint32(uidValidity)
	a.LastSyncedUID = uint32(lastUID)
	a.HasPassword = a.EncryptedPassword != ""
	a.HasSMTPPassword = a.EncryptedSMTPPassword != ""
	a.HasOAuthToken = a.EncryptedOAuth != ""
	if strings.TrimSpace(a.OAuthMetaRaw) != "" {
		var meta OAuthAccountMeta
		if mErr := json.Unmarshal([]byte(a.OAuthMetaRaw), &meta); mErr == nil {
			a.OAuthProvider = meta.Provider
			a.OAuthClientID = meta.ClientID
			a.OAuthTenant = meta.Tenant
			a.OAuthScope = meta.Scope
			a.OAuthExpiresAt = meta.ExpiresAt
		}
	}
	if lastSync.Valid {
		t := lastSync.Time
		a.LastSyncAt = &t
	}
	return &a, nil
}
