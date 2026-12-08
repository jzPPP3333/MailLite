package mail

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-sasl"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/httputil"
	"mailbox-hub/internal/store"
)

const (
	// ScopeOutlookIMAP 为微软官方规定的 IMAP OAuth2 委派权限作用域
	ScopeOutlookIMAP = "https://outlook.office.com/IMAP.AccessAsUser.All"
	// ScopeOutlookSMTP 为微软官方规定的 SMTP OAuth2 委派权限作用域
	ScopeOutlookSMTP = "https://outlook.office.com/SMTP.Send"
	// ScopeOutlookIMAP365 为部分历史工具使用的 outlook.office365.com 别名作用域
	ScopeOutlookIMAP365 = "https://outlook.office365.com/IMAP.AccessAsUser.All"

	oauthTokenRefreshLeadTime  = 2 * time.Minute
	oauthFlowTTL               = 10 * time.Minute
	oauthTicketTTL             = 10 * time.Minute
)

var (
	// defaultOutlookClientID 可在编译期通过 -ldflags "-X mailbox-hub/internal/mail.defaultOutlookClientID=..." 注入，
	// 运行期优先使用单账号或系统设置中的 ClientID，其次回退环境变量 MAILBOX_OUTLOOK_CLIENT_ID
	defaultOutlookClientID = ""

	// outlookOAuthBaseURL 供单测注入本地 Mock OAuth2 服务地址，生产态恒为 https://login.microsoftonline.com
	outlookOAuthBaseURL = "https://login.microsoftonline.com"

	// oauthMinDevicePollInterval 限制 Device Code 最小轮询间隔（遵循 RFC 8628 默认 5 秒，单测可缩短加速）
	oauthMinDevicePollInterval = 5 * time.Second

	reUUID = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
)

// DefaultOutlookClientID 返回当前环境可用的全局默认 Microsoft Entra Client ID
func DefaultOutlookClientID() string {
	if env := strings.TrimSpace(os.Getenv("MAILBOX_OUTLOOK_CLIENT_ID")); env != "" {
		return env
	}
	return strings.TrimSpace(defaultOutlookClientID)
}

// IsValidUUID 判断字符串是否为合法 UUID（用于识别 Microsoft Entra Client ID / Tenant ID）
func IsValidUUID(raw string) bool {
	return reUUID.MatchString(strings.TrimSpace(raw))
}

// DefaultOutlookScopes 根据当前版本与发信需求构造标准的微软 OAuth2 授权作用域（绝不混入 Graph 作用域）
func DefaultOutlookScopes(includeSMTP bool) string {
	if includeSMTP && !config.IsLite {
		return strings.Join([]string{
			ScopeOutlookIMAP,
			ScopeOutlookSMTP,
			"offline_access",
			"openid",
			"email",
			"profile",
		}, " ")
	}
	return strings.Join([]string{
		ScopeOutlookIMAP,
		"offline_access",
		"openid",
		"email",
		"profile",
	}, " ")
}

// OAuthError 表示 OAuth2 授权、换票或令牌刷新过程中返回的协议级错误
type OAuthError struct {
	Code           string
	Description    string
	HTTPStatus     int
	ReauthRequired bool
	Raw            string
}

func (e *OAuthError) Error() string {
	if e == nil {
		return ""
	}
	desc := strings.TrimSpace(e.Description)
	code := strings.TrimSpace(e.Code)
	if desc != "" && code != "" {
		return fmt.Sprintf("OAuth2 %s: %s", code, desc)
	}
	if desc != "" {
		return desc
	}
	if code != "" {
		return "OAuth2 " + code
	}
	return e.Raw
}

// IsOAuthReauthRequired 判断错误是否表示 OAuth2 Refresh Token 已失效/被撤销或需重新交互授权
func IsOAuthReauthRequired(err error) bool {
	if err == nil {
		return false
	}
	var oauthErr *OAuthError
	if errors.As(err, &oauthErr) {
		return oauthErr.ReauthRequired
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "oauth_reauth_required") ||
		strings.Contains(lower, "invalid_grant") ||
		strings.Contains(lower, "interaction_required") ||
		strings.Contains(lower, "consent_required") ||
		strings.Contains(lower, "aadsts70008") ||
		strings.Contains(lower, "aadsts65001") ||
		strings.Contains(lower, "aadsts50076") ||
		strings.Contains(lower, "aadsts50079") ||
		strings.Contains(lower, "aadsts7000218")
}

// XOAuth2Client 实现基于 RFC/Microsoft 规范的 SASL XOAUTH2 认证机制
type XOAuth2Client struct {
	username      string
	accessToken   string
	done          bool
	lastChallenge string
}

// NewXOAuth2Client 构造用于 IMAP AUTHENTICATE XOAUTH2 的 SASL 客户端
func NewXOAuth2Client(username, accessToken string) *XOAuth2Client {
	return &XOAuth2Client{
		username:    strings.TrimSpace(username),
		accessToken: strings.TrimSpace(accessToken),
	}
}

// Start 返回 XOAUTH2 初始响应: user=<email>\x01auth=Bearer <accessToken>\x01\x01
func (c *XOAuth2Client) Start() (string, []byte, error) {
	ir := fmt.Sprintf("user=%s\x01auth=Bearer %s\x01\x01", c.username, c.accessToken)
	return "XOAUTH2", []byte(ir), nil
}

// Next 处理服务器在 XOAUTH2 认证失败时返回的 Base64 JSON 错误挑战，回传空响应以完成协议收尾并读出完整 NO 响应
func (c *XOAuth2Client) Next(challenge []byte) ([]byte, error) {
	if c.done {
		return nil, sasl.ErrUnexpectedClientResponse
	}
	c.done = true
	if len(challenge) > 0 {
		c.lastChallenge = strings.TrimSpace(string(challenge))
	}
	return []byte{}, nil
}

// LastChallenge 返回服务器在认证过程中返回的原始 JSON 挑战说明（如有）
func (c *XOAuth2Client) LastChallenge() string {
	return c.lastChallenge
}

func newOAuthHTTPClient(proxyMode, customProxy, globalProxy string, timeout time.Duration) (*http.Client, string, error) {
	proxyUsed := ResolveEffectiveProxy(proxyMode, customProxy, globalProxy)
	if proxyUsed == MissingCustomProxySentinel {
		return nil, proxyUsed, errors.New("该账号已设为单独指定代理，但未配置自定义代理地址，已阻断直连以防暴露真实 IP")
	}
	if proxyUsed == InvalidCustomProxySentinel {
		return nil, proxyUsed, errors.New("该账号配置的自定义代理地址格式无效，已阻断直连以防暴露真实 IP")
	}
	if proxyUsed == "" {
		// 显式 direct 或无任何系统代理时，关闭 ProxyFromEnvironment，确保与 IMAP 拨号规则完全一致
		return &http.Client{
			Timeout: timeout,
			Transport: &http.Transport{
				Proxy:                 nil,
				TLSHandshakeTimeout:   10 * time.Second,
				ResponseHeaderTimeout: 15 * time.Second,
			},
		}, "", nil
	}
	cli, err := httputil.NewProxyClient(proxyUsed, timeout, nil)
	if err != nil {
		return nil, proxyUsed, err
	}
	return cli, proxyUsed, nil
}

func resolveEffectiveOutlookClientAndTenant(
	explicitClientID, explicitTenant string,
	cred *store.OAuthCredentials,
	settings store.SystemSettings,
) (clientID string, tenant string) {
	clientID = strings.TrimSpace(explicitClientID)
	if clientID == "" && cred != nil {
		clientID = strings.TrimSpace(cred.ClientID)
	}
	if clientID == "" {
		clientID = strings.TrimSpace(settings.OutlookClientID)
	}
	if clientID == "" {
		clientID = DefaultOutlookClientID()
	}

	tenant = strings.TrimSpace(explicitTenant)
	if tenant == "" && cred != nil {
		tenant = strings.TrimSpace(cred.Tenant)
	}
	if tenant == "" {
		tenant = strings.TrimSpace(settings.OutlookTenant)
	}
	if tenant == "" {
		tenant = "common"
	}
	return clientID, tenant
}

type outlookTokenResponse struct {
	TokenType        string `json:"token_type"`
	Scope            string `json:"scope"`
	ExpiresIn        int    `json:"expires_in"`
	AccessToken      string `json:"access_token"`
	RefreshToken     string `json:"refresh_token"`
	IDToken          string `json:"id_token"`
	Error            string `json:"error"`
	ErrorDescription string `json:"error_description"`
	ErrorCodes       []int  `json:"error_codes"`
}

func parseMicrosoftTokenError(status int, body []byte) *OAuthError {
	var parsed outlookTokenResponse
	_ = json.Unmarshal(body, &parsed)
	code := strings.TrimSpace(parsed.Error)
	desc := strings.TrimSpace(parsed.ErrorDescription)
	if idx := strings.Index(desc, "Trace ID:"); idx > 0 {
		desc = strings.TrimSpace(desc[:idx])
	}
	lowerCode := strings.ToLower(code)
	lowerDesc := strings.ToLower(desc)

	reauth := false
	switch lowerCode {
	case "invalid_grant", "interaction_required", "consent_required", "login_required",
		"unauthorized_client", "invalid_client", "expired_token":
		reauth = true
	}
	for _, marker := range []string{
		"aadsts70008", "aadsts65001", "aadsts50076", "aadsts50079",
		"aadsts50173", "aadsts70000", "aadsts7000218", "aadsts50020",
		"aadsts53003", "aadsts50011",
	} {
		if strings.Contains(lowerDesc, marker) {
			reauth = true
			break
		}
	}
	if status >= 500 || status == http.StatusTooManyRequests {
		reauth = false
	}
	if desc == "" && code == "" {
		raw := strings.TrimSpace(string(body))
		if len(raw) > 320 {
			raw = raw[:320] + "…"
		}
		return &OAuthError{
			HTTPStatus:     status,
			ReauthRequired: status == http.StatusBadRequest || status == http.StatusUnauthorized,
			Raw:            fmt.Sprintf("HTTP %d: %s", status, raw),
		}
	}
	return &OAuthError{
		Code:           code,
		Description:    desc,
		HTTPStatus:     status,
		ReauthRequired: reauth,
	}
}

func isOutlookScopeFallbackableError(err error) bool {
	var oauthErr *OAuthError
	if !errors.As(err, &oauthErr) {
		return false
	}
	lowerCode := strings.ToLower(oauthErr.Code)
	lowerDesc := strings.ToLower(oauthErr.Description)
	return lowerCode == "invalid_scope" ||
		strings.Contains(lowerDesc, "aadsts70011") ||
		strings.Contains(lowerDesc, "aadsts65001") ||
		strings.Contains(lowerDesc, "aadsts70000") ||
		strings.Contains(lowerDesc, "scope")
}

func buildOutlookTokenEndpoint(tenant string) string {
	base := strings.TrimRight(outlookOAuthBaseURL, "/")
	return fmt.Sprintf("%s/%s/oauth2/v2.0/token", base, url.PathEscape(tenant))
}

func buildOutlookAuthorizeEndpoint(tenant string) string {
	base := strings.TrimRight(outlookOAuthBaseURL, "/")
	return fmt.Sprintf("%s/%s/oauth2/v2.0/authorize", base, url.PathEscape(tenant))
}

func buildOutlookDeviceCodeEndpoint(tenant string) string {
	base := strings.TrimRight(outlookOAuthBaseURL, "/")
	return fmt.Sprintf("%s/%s/oauth2/v2.0/devicecode", base, url.PathEscape(tenant))
}

func stripSMTPScope(raw string) string {
	var kept []string
	for _, tok := range strings.Fields(raw) {
		lower := strings.ToLower(tok)
		if strings.Contains(lower, "smtp.send") {
			continue
		}
		kept = append(kept, tok)
	}
	return strings.Join(kept, " ")
}

func hasIMAPScope(raw string) bool {
	lower := strings.ToLower(raw)
	return strings.Contains(lower, "imap.accessasuser.all")
}

func postOutlookTokenForm(ctx context.Context, httpCli *http.Client, endpoint string, form url.Values) (*outlookTokenResponse, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")

	resp, err := httpCli.Do(req)
	if err != nil {
		return nil, fmt.Errorf("请求 Microsoft OAuth2 令牌端点失败: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("读取 Microsoft OAuth2 响应失败: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, parseMicrosoftTokenError(resp.StatusCode, body)
	}
	var parsed outlookTokenResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("解析 Microsoft OAuth2 令牌响应失败: %w", err)
	}
	if strings.TrimSpace(parsed.Error) != "" {
		return nil, parseMicrosoftTokenError(resp.StatusCode, body)
	}
	if strings.TrimSpace(parsed.AccessToken) == "" {
		return nil, errors.New("Microsoft OAuth2 未返回有效的 access_token")
	}
	return &parsed, nil
}

func refreshOutlookCredentialsWithClient(
	ctx context.Context,
	httpCli *http.Client,
	cred *store.OAuthCredentials,
	clientID string,
	tenant string,
) (*store.OAuthCredentials, error) {
	if cred == nil || strings.TrimSpace(cred.RefreshToken) == "" {
		return nil, &OAuthError{
			Code:           "missing_refresh_token",
			Description:    "缺少有效的 OAuth2 Refresh Token，请重新登录授权",
			ReauthRequired: true,
		}
	}
	cid := strings.TrimSpace(clientID)
	if cid == "" {
		return nil, &OAuthError{
			Code:           "missing_client_id",
			Description:    "缺少 Microsoft Entra 应用 Client ID，请在账号配置或系统设置中填写后重试",
			ReauthRequired: true,
		}
	}
	normTenant, err := store.ValidateOAuthTenant(tenant)
	if err != nil {
		return nil, err
	}

	endpoint := buildOutlookTokenEndpoint(normTenant)
	candidates := buildRefreshScopeCandidates(cred.Scope)

	var tokResp *outlookTokenResponse
	var lastErr error
	usedScope := ""

	for idx, scopeCand := range candidates {
		form := url.Values{}
		form.Set("client_id", cid)
		if sec := strings.TrimSpace(cred.ClientSecret); sec != "" {
			form.Set("client_secret", sec)
		}
		form.Set("grant_type", "refresh_token")
		form.Set("refresh_token", strings.TrimSpace(cred.RefreshToken))
		if scopeCand != "" {
			form.Set("scope", scopeCand)
		}

		tokResp, lastErr = postOutlookTokenForm(ctx, httpCli, endpoint, form)
		if lastErr == nil {
			usedScope = scopeCand
			break
		}
		if idx+1 < len(candidates) && isOutlookScopeFallbackableError(lastErr) {
			continue
		}
		return nil, lastErr
	}
	if tokResp == nil {
		return nil, lastErr
	}

	now := time.Now().UTC()
	expiresIn := tokResp.ExpiresIn
	if expiresIn <= 0 {
		expiresIn = 3600
	}
	next := *cred
	next.Provider = "microsoft"
	next.ClientID = cid
	next.Tenant = normTenant
	next.AccessToken = strings.TrimSpace(tokResp.AccessToken)
	if nextRT := strings.TrimSpace(tokResp.RefreshToken); nextRT != "" {
		next.RefreshToken = nextRT
	}
	if strings.TrimSpace(tokResp.TokenType) != "" {
		next.TokenType = strings.TrimSpace(tokResp.TokenType)
	} else if next.TokenType == "" {
		next.TokenType = "Bearer"
	}
	if sc := strings.TrimSpace(tokResp.Scope); sc != "" {
		next.Scope = sc
	} else if usedScope != "" {
		next.Scope = usedScope
	}
	next.ExpiresAt = now.Add(time.Duration(expiresIn) * time.Second)
	next.UpdatedAt = now
	return &next, nil
}

func buildRefreshScopeCandidates(existingScope string) []string {
	var candidates []string
	seen := make(map[string]bool)
	add := func(s string) {
		norm := strings.Join(strings.Fields(s), " ")
		if !seen[norm] {
			seen[norm] = true
			candidates = append(candidates, norm)
		}
	}

	trimmed := strings.TrimSpace(existingScope)
	if trimmed != "" {
		if config.IsLite {
			add(stripSMTPScope(trimmed))
		} else {
			add(trimmed)
			if stripped := stripSMTPScope(trimmed); stripped != "" && stripped != trimmed {
				add(stripped)
			}
		}
	}

	if !config.IsLite {
		add(ScopeOutlookIMAP + " " + ScopeOutlookSMTP + " offline_access")
	}
	add(ScopeOutlookIMAP + " offline_access")
	add(ScopeOutlookIMAP365 + " offline_access")
	// 兜底：部分历史集成 token 仅接受不传 scope 继承原权限
	add("")
	return candidates
}

// GetValidOAuthAccessToken 并发安全地获取指定账号可用的 XOAUTH2 Access Token；
// 若已过期或临近过期（或 forceRefresh=true），自动持单账号锁刷新并将轮换后的新令牌原子写回加密库。
func (m *Manager) GetValidOAuthAccessToken(ctx context.Context, acc *store.Account, forceRefresh bool) (string, *store.OAuthCredentials, error) {
	if acc == nil || acc.ID <= 0 {
		return "", nil, errors.New("无效的邮箱账号")
	}

	mu := m.accountOAuthLock(acc.ID)
	mu.Lock()
	defer mu.Unlock()

	freshAcc, err := m.store.GetAccount(acc.ID)
	if err != nil {
		return "", nil, err
	}
	cred, err := m.store.DecryptAccountOAuth(freshAcc)
	if err != nil {
		return "", nil, err
	}

	now := time.Now().UTC()
	if !forceRefresh && strings.TrimSpace(cred.AccessToken) != "" &&
		!cred.ExpiresAt.IsZero() && now.Add(oauthTokenRefreshLeadTime).Before(cred.ExpiresAt) {
		return cred.AccessToken, cred, nil
	}

	settings, _ := m.store.GetSettings()
	clientID, tenant := resolveEffectiveOutlookClientAndTenant("", "", cred, settings)
	httpCli, _, err := newOAuthHTTPClient(freshAcc.ProxyMode, freshAcc.CustomProxy, settings.GlobalProxy, 20*time.Second)
	if err != nil {
		return "", nil, err
	}

	updated, err := refreshOutlookCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
	if err != nil {
		return "", nil, err
	}
	if err := m.store.SaveAccountOAuth(freshAcc.ID, updated); err != nil {
		return "", nil, fmt.Errorf("保存刷新后的 OAuth2 令牌失败: %w", err)
	}
	return updated.AccessToken, updated, nil
}

// RefreshAccountOAuthIfNeeded 在长连接保活间隙静默检查并在临近过期时预刷新 OAuth2 令牌（不中断 IDLE 会话）
func (m *Manager) RefreshAccountOAuthIfNeeded(ctx context.Context, accountID int64) {
	if accountID <= 0 {
		return
	}
	acc, err := m.store.GetAccount(accountID)
	if err != nil || acc.AuthType != store.AuthTypeOAuth2 || !acc.Enabled {
		return
	}
	if acc.OAuthExpiresAt != nil && time.Now().UTC().Add(8*time.Minute).Before(*acc.OAuthExpiresAt) {
		return
	}
	_, _, _ = m.GetValidOAuthAccessToken(ctx, acc, false)
}

func (m *Manager) accountOAuthLock(accountID int64) *sync.Mutex {
	m.oauthMu.Lock()
	defer m.oauthMu.Unlock()
	if m.oauthAccountLocks == nil {
		m.oauthAccountLocks = make(map[int64]*sync.Mutex)
	}
	mu := m.oauthAccountLocks[accountID]
	if mu == nil {
		mu = &sync.Mutex{}
		m.oauthAccountLocks[accountID] = mu
	}
	return mu
}

// ResolveOAuthCredentialsFromInput 将来自临时票据或明文输入的 OAuth2 参数解析为完整凭证并按需联网换取 Access Token
func (m *Manager) ResolveOAuthCredentialsFromInput(ctx context.Context, in *store.AccountInput, forceRefresh bool) (*store.OAuthCredentials, error) {
	if in == nil {
		return nil, errors.New("请求参数为空")
	}
	settings, _ := m.store.GetSettings()

	if ticketID := strings.TrimSpace(in.OAuthTicket); ticketID != "" {
		cred, resolvedEmail, err := m.PeekOAuthTicket(ticketID)
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(in.Email) == "" && resolvedEmail != "" {
			in.Email = resolvedEmail
		}
		if strings.TrimSpace(in.OAuthClientID) == "" && cred.ClientID != "" {
			in.OAuthClientID = cred.ClientID
		}
		if strings.TrimSpace(in.OAuthTenant) == "" && cred.Tenant != "" {
			in.OAuthTenant = cred.Tenant
		}
		in.AuthType = store.AuthTypeOAuth2
		in.OAuthProvider = cred.Provider
		in.OAuthClientSecret = cred.ClientSecret
		in.OAuthRefreshToken = cred.RefreshToken
		in.OAuthAccessToken = cred.AccessToken
		in.OAuthScope = cred.Scope
		if !cred.ExpiresAt.IsZero() {
			in.OAuthExpiresAt = cred.ExpiresAt.UTC().Format(time.RFC3339)
		}
		if !forceRefresh && strings.TrimSpace(cred.AccessToken) != "" &&
			!cred.ExpiresAt.IsZero() && time.Now().UTC().Add(oauthTokenRefreshLeadTime).Before(cred.ExpiresAt) {
			return cred, nil
		}
		httpCli, _, err := newOAuthHTTPClient(in.ProxyMode, in.CustomProxy, settings.GlobalProxy, 20*time.Second)
		if err != nil {
			return nil, err
		}
		clientID, tenant := resolveEffectiveOutlookClientAndTenant(in.OAuthClientID, in.OAuthTenant, cred, settings)
		updated, err := refreshOutlookCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
		if err != nil {
			return nil, err
		}
		m.updateOAuthTicketCredentials(ticketID, updated)
		in.OAuthRefreshToken = updated.RefreshToken
		in.OAuthAccessToken = updated.AccessToken
		in.OAuthScope = updated.Scope
		in.OAuthExpiresAt = updated.ExpiresAt.UTC().Format(time.RFC3339)
		return updated, nil
	}

	rt := strings.TrimSpace(in.OAuthRefreshToken)
	if rt == "" {
		return nil, errors.New("缺少 OAuth2 Refresh Token 或授权票据")
	}
	cred := &store.OAuthCredentials{
		Provider:     strings.TrimSpace(in.OAuthProvider),
		ClientID:     strings.TrimSpace(in.OAuthClientID),
		ClientSecret: strings.TrimSpace(in.OAuthClientSecret),
		Tenant:       strings.TrimSpace(in.OAuthTenant),
		RefreshToken: rt,
		AccessToken:  strings.TrimSpace(in.OAuthAccessToken),
		Scope:        strings.TrimSpace(in.OAuthScope),
	}
	if exp := strings.TrimSpace(in.OAuthExpiresAt); exp != "" {
		if t, pErr := time.Parse(time.RFC3339, exp); pErr == nil {
			cred.ExpiresAt = t.UTC()
		}
	}
	if !forceRefresh && cred.AccessToken != "" && !cred.ExpiresAt.IsZero() &&
		time.Now().UTC().Add(oauthTokenRefreshLeadTime).Before(cred.ExpiresAt) {
		return cred, nil
	}

	clientID, tenant := resolveEffectiveOutlookClientAndTenant(in.OAuthClientID, in.OAuthTenant, cred, settings)
	httpCli, _, err := newOAuthHTTPClient(in.ProxyMode, in.CustomProxy, settings.GlobalProxy, 20*time.Second)
	if err != nil {
		return nil, err
	}
	updated, err := refreshOutlookCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
	if err != nil {
		return nil, err
	}
	in.OAuthClientID = updated.ClientID
	in.OAuthTenant = updated.Tenant
	in.OAuthRefreshToken = updated.RefreshToken
	in.OAuthAccessToken = updated.AccessToken
	in.OAuthScope = updated.Scope
	in.OAuthExpiresAt = updated.ExpiresAt.UTC().Format(time.RFC3339)
	return updated, nil
}

// ---------- 交互式 Outlook OAuth2 授权协调（PKCE + 本地临时回调 & Device Code Flow） ----------

// StartOutlookAuthInput 启动交互式微软 OAuth2 授权请求
type StartOutlookAuthInput struct {
	Mode         string `json:"mode"` // "pkce" | "device_code"
	AccountID    int64  `json:"account_id,omitempty"`
	Email        string `json:"email,omitempty"`
	ClientID     string `json:"client_id,omitempty"`
	ClientSecret string `json:"client_secret,omitempty"`
	Tenant       string `json:"tenant,omitempty"`
	RedirectURI  string `json:"redirect_uri,omitempty"`
	ProxyMode    string `json:"proxy_mode,omitempty"`
	CustomProxy  string `json:"custom_proxy,omitempty"`
	IncludeSMTP  *bool  `json:"include_smtp,omitempty"`
}

// OutlookAuthFlowSnapshot 向前端暴露的脱敏授权流进度（绝对不返回明文 Token/Secret/CodeVerifier）
type OutlookAuthFlowSnapshot struct {
	FlowID           string     `json:"flow_id"`
	Mode             string     `json:"mode"`
	Status           string     `json:"status"` // pending | authorized | failed | cancelled
	AuthURL          string     `json:"auth_url,omitempty"`
	RedirectURI      string     `json:"redirect_uri,omitempty"`
	UserCode         string     `json:"user_code,omitempty"`
	VerificationURI  string     `json:"verification_uri,omitempty"`
	ExpiresIn        int        `json:"expires_in,omitempty"`
	Interval         int        `json:"interval,omitempty"`
	ResolvedClientID string     `json:"resolved_client_id"`
	ResolvedTenant   string     `json:"resolved_tenant"`
	ResolvedEmail    string     `json:"resolved_email,omitempty"`
	OAuthTicket      string     `json:"oauth_ticket,omitempty"`
	ExpiresAt        *time.Time `json:"expires_at,omitempty"`
	Scope            string     `json:"scope,omitempty"`
	Error            string     `json:"error,omitempty"`
}

type outlookOAuthTicket struct {
	id            string
	cred          *store.OAuthCredentials
	resolvedEmail string
	expiresAt     time.Time
}

type outlookOAuthFlow struct {
	mu               sync.Mutex
	id               string
	mode             string
	status           string
	authURL          string
	redirectURI      string
	userCode         string
	verificationURI  string
	expiresIn        int
	interval         int
	clientID         string
	clientSecret     string
	tenant           string
	scope            string
	codeVerifier     string
	state            string
	proxyMode        string
	customProxy      string
	globalProxy      string
	resolvedEmail    string
	oauthTicket      string
	tokenExpiresAt   *time.Time
	errMsg           string
	createdAt        time.Time
	expiresAt        time.Time
	cancel           context.CancelFunc
	pollDone         chan struct{}
	callbackSrv      *http.Server
	callbackListener net.Listener
}

func randomBase64URL(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func computePKCEChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func extractEmailFromIDToken(idToken string) string {
	parts := strings.Split(strings.TrimSpace(idToken), ".")
	if len(parts) < 2 {
		return ""
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return ""
	}
	var claims struct {
		Email             string `json:"email"`
		PreferredUsername string `json:"preferred_username"`
		UPN               string `json:"upn"`
	}
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return ""
	}
	for _, cand := range []string{claims.Email, claims.PreferredUsername, claims.UPN} {
		s := strings.ToLower(strings.TrimSpace(cand))
		if strings.Contains(s, "@") && !strings.ContainsAny(s, " \t\r\n") {
			return s
		}
	}
	return ""
}

func (m *Manager) cleanupExpiredOAuthStateLocked(now time.Time) {
	for id, tk := range m.oauthTickets {
		if now.After(tk.expiresAt) {
			delete(m.oauthTickets, id)
		}
	}
	for id, fl := range m.oauthFlows {
		fl.mu.Lock()
		expired := now.After(fl.expiresAt) && now.Sub(fl.createdAt) > oauthFlowTTL
		fl.mu.Unlock()
		if expired {
			fl.stop()
			delete(m.oauthFlows, id)
		}
	}
}

func (f *outlookOAuthFlow) stop() {
	f.mu.Lock()
	cancel := f.cancel
	pollDone := f.pollDone
	srv := f.callbackSrv
	ln := f.callbackListener
	f.cancel = nil
	f.pollDone = nil
	f.callbackSrv = nil
	f.callbackListener = nil
	f.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if srv != nil {
		shutCtx, shutCancel := context.WithTimeout(context.Background(), 800*time.Millisecond)
		_ = srv.Shutdown(shutCtx)
		shutCancel()
	}
	if ln != nil {
		_ = ln.Close()
	}
	if pollDone != nil {
		<-pollDone
	}
}

func (f *outlookOAuthFlow) snapshot() OutlookAuthFlowSnapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	return OutlookAuthFlowSnapshot{
		FlowID:           f.id,
		Mode:             f.mode,
		Status:           f.status,
		AuthURL:          f.authURL,
		RedirectURI:      f.redirectURI,
		UserCode:         f.userCode,
		VerificationURI:  f.verificationURI,
		ExpiresIn:        f.expiresIn,
		Interval:         f.interval,
		ResolvedClientID: f.clientID,
		ResolvedTenant:   f.tenant,
		ResolvedEmail:    f.resolvedEmail,
		OAuthTicket:      f.oauthTicket,
		ExpiresAt:        f.tokenExpiresAt,
		Scope:            f.scope,
		Error:            f.errMsg,
	}
}

func (m *Manager) storeOAuthTicket(cred *store.OAuthCredentials, resolvedEmail string) (string, error) {
	id, err := randomBase64URL(24)
	if err != nil {
		return "", err
	}
	now := time.Now().UTC()
	m.oauthFlowMu.Lock()
	if m.oauthTickets == nil {
		m.oauthTickets = make(map[string]*outlookOAuthTicket)
	}
	m.cleanupExpiredOAuthStateLocked(now)
	m.oauthTickets[id] = &outlookOAuthTicket{
		id:            id,
		cred:          cred,
		resolvedEmail: strings.ToLower(strings.TrimSpace(resolvedEmail)),
		expiresAt:     now.Add(oauthTicketTTL),
	}
	m.oauthFlowMu.Unlock()
	return id, nil
}

// PeekOAuthTicket 读取有效临时 OAuth 票据（不销毁，供保存前测试连接复用）
func (m *Manager) PeekOAuthTicket(ticketID string) (*store.OAuthCredentials, string, error) {
	id := strings.TrimSpace(ticketID)
	if id == "" {
		return nil, "", errors.New("缺少 OAuth2 授权票据")
	}
	m.oauthFlowMu.Lock()
	defer m.oauthFlowMu.Unlock()
	m.cleanupExpiredOAuthStateLocked(time.Now().UTC())
	tk, ok := m.oauthTickets[id]
	if !ok {
		return nil, "", errors.New("OAuth2 授权票据已过期或不存在，请重新点击授权登录")
	}
	cp := *tk.cred
	return &cp, tk.resolvedEmail, nil
}

// ConsumeOAuthTicket 读取并一次性销毁临时 OAuth 票据（保存账号落库成功时调用）
func (m *Manager) ConsumeOAuthTicket(ticketID string) (*store.OAuthCredentials, string, error) {
	id := strings.TrimSpace(ticketID)
	if id == "" {
		return nil, "", errors.New("缺少 OAuth2 授权票据")
	}
	m.oauthFlowMu.Lock()
	defer m.oauthFlowMu.Unlock()
	m.cleanupExpiredOAuthStateLocked(time.Now().UTC())
	tk, ok := m.oauthTickets[id]
	if !ok {
		return nil, "", errors.New("OAuth2 授权票据已过期或不存在，请重新点击授权登录")
	}
	delete(m.oauthTickets, id)
	cp := *tk.cred
	return &cp, tk.resolvedEmail, nil
}

func (m *Manager) updateOAuthTicketCredentials(ticketID string, cred *store.OAuthCredentials) {
	if cred == nil {
		return
	}
	m.oauthFlowMu.Lock()
	if tk, ok := m.oauthTickets[strings.TrimSpace(ticketID)]; ok {
		cp := *cred
		tk.cred = &cp
	}
	m.oauthFlowMu.Unlock()
}

// StartOutlookOAuthFlow 启动微软 Outlook OAuth2 交互式授权流程（支持 PKCE 浏览器回环回调 与 Device Code 设备码）
func (m *Manager) StartOutlookOAuthFlow(ctx context.Context, in StartOutlookAuthInput) (OutlookAuthFlowSnapshot, error) {
	settings, _ := m.store.GetSettings()

	var existingCred *store.OAuthCredentials
	proxyMode := strings.TrimSpace(in.ProxyMode)
	customProxy := strings.TrimSpace(in.CustomProxy)
	email := strings.ToLower(strings.TrimSpace(in.Email))
	if in.AccountID > 0 {
		if acc, err := m.store.GetAccount(in.AccountID); err == nil {
			if email == "" {
				email = acc.Email
			}
			if proxyMode == "" {
				proxyMode = acc.ProxyMode
			}
			if customProxy == "" {
				customProxy = acc.CustomProxy
			}
			if existing, dErr := m.store.DecryptAccountOAuth(acc); dErr == nil {
				existingCred = existing
			}
		}
	}
	if proxyMode == "" {
		proxyMode = "auto_proxy"
	}

	clientID, tenant := resolveEffectiveOutlookClientAndTenant(in.ClientID, in.Tenant, existingCred, settings)
	if clientID == "" {
		return OutlookAuthFlowSnapshot{}, errors.New("请先填写 Microsoft Entra 应用 Client ID（可在表单或系统设置中保存一次，后续所有 Outlook 账号自动复用）")
	}
	normTenant, err := store.ValidateOAuthTenant(tenant)
	if err != nil {
		return OutlookAuthFlowSnapshot{}, err
	}
	clientSecret := strings.TrimSpace(in.ClientSecret)
	if clientSecret == "" && existingCred != nil && existingCred.ClientID == clientID {
		clientSecret = existingCred.ClientSecret
	}

	httpCli, _, err := newOAuthHTTPClient(proxyMode, customProxy, settings.GlobalProxy, 20*time.Second)
	if err != nil {
		return OutlookAuthFlowSnapshot{}, err
	}

	mode := strings.ToLower(strings.TrimSpace(in.Mode))
	if mode == "" {
		mode = "pkce"
	}
	if mode != "pkce" && mode != "device_code" {
		return OutlookAuthFlowSnapshot{}, fmt.Errorf("不支持的 OAuth2 授权模式 %q", in.Mode)
	}

	includeSMTP := !config.IsLite
	if in.IncludeSMTP != nil {
		includeSMTP = *in.IncludeSMTP && !config.IsLite
	}
	scope := DefaultOutlookScopes(includeSMTP)

	flowID, err := randomBase64URL(18)
	if err != nil {
		return OutlookAuthFlowSnapshot{}, err
	}
	flowCtx, flowCancel := context.WithTimeout(m.ctx, oauthFlowTTL)
	now := time.Now().UTC()
	fl := &outlookOAuthFlow{
		id:           flowID,
		mode:         mode,
		status:       "pending",
		clientID:     clientID,
		clientSecret: clientSecret,
		tenant:       normTenant,
		scope:        scope,
		proxyMode:    proxyMode,
		customProxy:  customProxy,
		globalProxy:  settings.GlobalProxy,
		createdAt:    now,
		expiresAt:    now.Add(oauthFlowTTL),
		cancel:       flowCancel,
	}

	if mode == "pkce" {
		verifier, vErr := randomBase64URL(32)
		if vErr != nil {
			flowCancel()
			return OutlookAuthFlowSnapshot{}, vErr
		}
		state, sErr := randomBase64URL(24)
		if sErr != nil {
			flowCancel()
			return OutlookAuthFlowSnapshot{}, sErr
		}
		fl.codeVerifier = verifier
		fl.state = state

		redirectURI := strings.TrimSpace(in.RedirectURI)
		if redirectURI == "" {
			ln, lErr := net.Listen("tcp", "127.0.0.1:0")
			if lErr != nil {
				flowCancel()
				return OutlookAuthFlowSnapshot{}, fmt.Errorf("启动本地 OAuth2 回调监听失败: %w", lErr)
			}
			port := ln.Addr().(*net.TCPAddr).Port
			// 使用根路径 http://localhost:<port>（Entra ID 对移动/桌面应用的 http://localhost 忽略端口但严格匹配路径）
			redirectURI = fmt.Sprintf("http://localhost:%d", port)
			fl.callbackListener = ln

			cbMux := http.NewServeMux()
			cbMux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
				m.handleLocalPKCECallbackHTTP(fl, w, r)
			})
			srv := &http.Server{
				Handler:           cbMux,
				ReadHeaderTimeout: 10 * time.Second,
			}
			fl.callbackSrv = srv
			go func() {
				_ = srv.Serve(ln)
			}()
			go func() {
				<-flowCtx.Done()
				fl.stop()
			}()
		}
		fl.redirectURI = redirectURI

		q := url.Values{}
		q.Set("client_id", clientID)
		q.Set("response_type", "code")
		q.Set("redirect_uri", redirectURI)
		q.Set("response_mode", "query")
		q.Set("scope", scope)
		q.Set("code_challenge", computePKCEChallenge(verifier))
		q.Set("code_challenge_method", "S256")
		q.Set("state", state)
		q.Set("prompt", "select_account")
		if email != "" {
			q.Set("login_hint", email)
		}
		fl.authURL = buildOutlookAuthorizeEndpoint(normTenant) + "?" + q.Encode()
	} else {
		// Device Code Flow（适用于 Docker / NAS / 无本地浏览器场景）
		dcForm := url.Values{}
		dcForm.Set("client_id", clientID)
		dcForm.Set("scope", scope)
		dcEndpoint := buildOutlookDeviceCodeEndpoint(normTenant)
		req, rErr := http.NewRequestWithContext(ctx, http.MethodPost, dcEndpoint, strings.NewReader(dcForm.Encode()))
		if rErr != nil {
			flowCancel()
			return OutlookAuthFlowSnapshot{}, rErr
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Accept", "application/json")
		resp, dErr := httpCli.Do(req)
		if dErr != nil {
			flowCancel()
			return OutlookAuthFlowSnapshot{}, fmt.Errorf("申请 Microsoft 设备登录码失败: %w", dErr)
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		_ = resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			flowCancel()
			return OutlookAuthFlowSnapshot{}, parseMicrosoftTokenError(resp.StatusCode, body)
		}
		var dcResp struct {
			DeviceCode              string `json:"device_code"`
			UserCode                string `json:"user_code"`
			VerificationURI         string `json:"verification_uri"`
			VerificationURIComplete string `json:"verification_uri_complete"`
			ExpiresIn               int    `json:"expires_in"`
			Interval                int    `json:"interval"`
		}
		if uErr := json.Unmarshal(body, &dcResp); uErr != nil || dcResp.DeviceCode == "" || dcResp.UserCode == "" {
			flowCancel()
			return OutlookAuthFlowSnapshot{}, errors.New("Microsoft 设备码端点返回数据异常")
		}
		if dcResp.Interval <= 0 {
			dcResp.Interval = 5
		}
		if dcResp.ExpiresIn <= 0 {
			dcResp.ExpiresIn = 600
		}
		fl.userCode = dcResp.UserCode
		fl.verificationURI = dcResp.VerificationURI
		if fl.verificationURI == "" {
			fl.verificationURI = "https://microsoft.com/devicelogin"
		}
		fl.authURL = dcResp.VerificationURIComplete
		fl.expiresIn = dcResp.ExpiresIn
		fl.interval = dcResp.Interval
		fl.expiresAt = now.Add(time.Duration(dcResp.ExpiresIn) * time.Second)
		fl.pollDone = make(chan struct{})

		go m.pollDeviceCodeFlow(flowCtx, fl, dcResp.DeviceCode, dcResp.Interval)
	}

	m.oauthFlowMu.Lock()
	if m.oauthFlows == nil {
		m.oauthFlows = make(map[string]*outlookOAuthFlow)
	}
	m.cleanupExpiredOAuthStateLocked(now)
	m.oauthFlows[flowID] = fl
	m.oauthFlowMu.Unlock()

	return fl.snapshot(), nil
}

// GetOutlookOAuthFlow 查询指定交互授权流的最新进度
func (m *Manager) GetOutlookOAuthFlow(flowID string) (OutlookAuthFlowSnapshot, error) {
	m.oauthFlowMu.Lock()
	fl, ok := m.oauthFlows[strings.TrimSpace(flowID)]
	m.oauthFlowMu.Unlock()
	if !ok {
		return OutlookAuthFlowSnapshot{}, errors.New("授权会话不存在或已过期")
	}
	return fl.snapshot(), nil
}

// CancelOutlookOAuthFlow 主动取消进行中的授权流并释放端口/轮询协程
func (m *Manager) CancelOutlookOAuthFlow(flowID string) {
	m.oauthFlowMu.Lock()
	fl, ok := m.oauthFlows[strings.TrimSpace(flowID)]
	m.oauthFlowMu.Unlock()
	if !ok {
		return
	}
	fl.mu.Lock()
	if fl.status == "pending" {
		fl.status = "cancelled"
		fl.errMsg = "已取消授权"
	}
	fl.mu.Unlock()
	fl.stop()
}

// CompleteOutlookAuthCodeCallback 支持手动粘贴浏览器跳转后的回调 URL 或授权 code 完成 PKCE 换票（Docker / 远程模式兜底）
func (m *Manager) CompleteOutlookAuthCodeCallback(ctx context.Context, flowID, rawURLOrCode string) (OutlookAuthFlowSnapshot, error) {
	m.oauthFlowMu.Lock()
	fl, ok := m.oauthFlows[strings.TrimSpace(flowID)]
	m.oauthFlowMu.Unlock()
	if !ok {
		return OutlookAuthFlowSnapshot{}, errors.New("授权会话不存在或已过期")
	}

	trimmed := strings.TrimSpace(rawURLOrCode)
	if trimmed == "" {
		return OutlookAuthFlowSnapshot{}, errors.New("请粘贴浏览器回调地址或授权码")
	}

	code := ""
	state := ""
	oauthErrCode := ""
	oauthErrDesc := ""

	if strings.Contains(trimmed, "://") || strings.Contains(trimmed, "code=") || strings.Contains(trimmed, "error=") {
		parseTarget := trimmed
		if !strings.Contains(parseTarget, "://") {
			parseTarget = "http://localhost/?" + strings.TrimPrefix(parseTarget, "?")
		}
		u, err := url.Parse(parseTarget)
		if err != nil {
			return OutlookAuthFlowSnapshot{}, fmt.Errorf("无法解析回调链接: %w", err)
		}
		q := u.Query()
		code = strings.TrimSpace(q.Get("code"))
		state = strings.TrimSpace(q.Get("state"))
		oauthErrCode = strings.TrimSpace(q.Get("error"))
		oauthErrDesc = strings.TrimSpace(q.Get("error_description"))
	} else {
		code = trimmed
	}

	if oauthErrCode != "" {
		errText := formatAuthorizationCallbackError(oauthErrCode, oauthErrDesc)
		fl.mu.Lock()
		fl.status = "failed"
		fl.errMsg = errText
		fl.mu.Unlock()
		fl.stop()
		return fl.snapshot(), errors.New(errText)
	}
	if code == "" {
		return OutlookAuthFlowSnapshot{}, errors.New("回调内容中未包含授权 code 参数")
	}
	if state != "" {
		fl.mu.Lock()
		expectedState := fl.state
		fl.mu.Unlock()
		if subtle.ConstantTimeCompare([]byte(state), []byte(expectedState)) != 1 {
			return OutlookAuthFlowSnapshot{}, errors.New("授权 state 校验不匹配，请重新发起登录")
		}
	}

	if err := m.exchangeAuthorizationCode(ctx, fl, code); err != nil {
		return fl.snapshot(), err
	}
	return fl.snapshot(), nil
}

func (m *Manager) handleLocalPKCECallbackHTTP(fl *outlookOAuthFlow, w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	q := r.URL.Query()
	if r.URL.Path == "/favicon.ico" && q.Get("code") == "" && q.Get("error") == "" {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	state := strings.TrimSpace(q.Get("state"))
	fl.mu.Lock()
	expectedState := fl.state
	fl.mu.Unlock()
	if state == "" || subtle.ConstantTimeCompare([]byte(state), []byte(expectedState)) != 1 {
		writeOAuthResultHTML(w, http.StatusBadRequest, false, "授权状态校验失败", "State 参数不匹配，请回到 MailLite 重新点击授权登录。")
		return
	}

	if errCode := strings.TrimSpace(q.Get("error")); errCode != "" {
		errText := formatAuthorizationCallbackError(errCode, strings.TrimSpace(q.Get("error_description")))
		fl.mu.Lock()
		fl.status = "failed"
		fl.errMsg = errText
		fl.mu.Unlock()
		writeOAuthResultHTML(w, http.StatusBadRequest, false, "Microsoft 授权未完成", errText)
		go func() {
			time.Sleep(150 * time.Millisecond)
			fl.stop()
		}()
		return
	}

	code := strings.TrimSpace(q.Get("code"))
	if code == "" {
		writeOAuthResultHTML(w, http.StatusBadRequest, false, "未收到授权码", "回调参数缺少 code，请回到 MailLite 重试。")
		return
	}

	if err := m.exchangeAuthorizationCode(r.Context(), fl, code); err != nil {
		writeOAuthResultHTML(w, http.StatusBadGateway, false, "换取访问令牌失败", err.Error())
		return
	}
	snap := fl.snapshot()
	msg := "已完成 Outlook / Microsoft 365 OAuth2 授权，请关闭此页面返回 MailLite 保存或测试连接。"
	if snap.ResolvedEmail != "" {
		msg = fmt.Sprintf("账号 %s 已授权成功，请关闭此页面返回 MailLite。", snap.ResolvedEmail)
	}
	writeOAuthResultHTML(w, http.StatusOK, true, "MailLite 授权成功", msg)
	go func() {
		time.Sleep(250 * time.Millisecond)
		fl.stop()
	}()
}

func (m *Manager) exchangeAuthorizationCode(ctx context.Context, fl *outlookOAuthFlow, code string) error {
	fl.mu.Lock()
	if fl.status == "authorized" && fl.oauthTicket != "" {
		fl.mu.Unlock()
		return nil
	}
	clientID := fl.clientID
	clientSecret := fl.clientSecret
	tenant := fl.tenant
	redirectURI := fl.redirectURI
	verifier := fl.codeVerifier
	scope := fl.scope
	proxyMode := fl.proxyMode
	customProxy := fl.customProxy
	globalProxy := fl.globalProxy
	fl.mu.Unlock()

	httpCli, _, err := newOAuthHTTPClient(proxyMode, customProxy, globalProxy, 20*time.Second)
	if err != nil {
		fl.mu.Lock()
		fl.status = "failed"
		fl.errMsg = err.Error()
		fl.mu.Unlock()
		return err
	}

	form := url.Values{}
	form.Set("client_id", clientID)
	if clientSecret != "" {
		form.Set("client_secret", clientSecret)
	}
	form.Set("grant_type", "authorization_code")
	form.Set("code", code)
	form.Set("redirect_uri", redirectURI)
	form.Set("code_verifier", verifier)
	if scope != "" {
		form.Set("scope", scope)
	}

	tokResp, err := postOutlookTokenForm(ctx, httpCli, buildOutlookTokenEndpoint(tenant), form)
	if err != nil {
		fl.mu.Lock()
		fl.status = "failed"
		fl.errMsg = err.Error()
		fl.mu.Unlock()
		return err
	}

	return m.finalizeFlowWithTokenResponse(fl, tokResp)
}

func (m *Manager) pollDeviceCodeFlow(ctx context.Context, fl *outlookOAuthFlow, deviceCode string, initialInterval int) {
	if fl.pollDone != nil {
		defer close(fl.pollDone)
	}
	interval := time.Duration(initialInterval) * time.Second
	if interval < oauthMinDevicePollInterval {
		interval = oauthMinDevicePollInterval
	}

	for {
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			fl.mu.Lock()
			if fl.status == "pending" {
				fl.status = "failed"
				fl.errMsg = "设备码授权超时或已取消，请重新发起登录"
			}
			fl.mu.Unlock()
			return
		case <-timer.C:
		}

		fl.mu.Lock()
		if fl.status != "pending" {
			fl.mu.Unlock()
			return
		}
		clientID := fl.clientID
		tenant := fl.tenant
		proxyMode := fl.proxyMode
		customProxy := fl.customProxy
		globalProxy := fl.globalProxy
		fl.mu.Unlock()

		httpCli, _, err := newOAuthHTTPClient(proxyMode, customProxy, globalProxy, 20*time.Second)
		if err != nil {
			fl.mu.Lock()
			fl.status = "failed"
			fl.errMsg = err.Error()
			fl.mu.Unlock()
			return
		}

		form := url.Values{}
		form.Set("client_id", clientID)
		form.Set("grant_type", "urn:ietf:params:oauth:grant-type:device_code")
		form.Set("device_code", deviceCode)

		tokResp, tErr := postOutlookTokenForm(ctx, httpCli, buildOutlookTokenEndpoint(tenant), form)
		if tErr == nil {
			_ = m.finalizeFlowWithTokenResponse(fl, tokResp)
			return
		}

		var oauthErr *OAuthError
		if errors.As(tErr, &oauthErr) {
			switch strings.ToLower(oauthErr.Code) {
			case "authorization_pending":
				continue
			case "slow_down":
				interval += 5 * time.Second
				continue
			case "access_denied", "expired_token", "bad_verification_code", "invalid_grant", "unauthorized_client", "invalid_client":
				fl.mu.Lock()
				fl.status = "failed"
				fl.errMsg = oauthErr.Error()
				fl.mu.Unlock()
				return
			}
		}
		// 短暂网络波动允许继续轮询直至上下文过期
	}
}

func (m *Manager) finalizeFlowWithTokenResponse(fl *outlookOAuthFlow, tokResp *outlookTokenResponse) error {
	if strings.TrimSpace(tokResp.RefreshToken) == "" {
		err := errors.New("Microsoft 未返回 refresh_token，请确认已勾选 offline_access 权限后重试")
		fl.mu.Lock()
		fl.status = "failed"
		fl.errMsg = err.Error()
		fl.mu.Unlock()
		return err
	}

	now := time.Now().UTC()
	expiresIn := tokResp.ExpiresIn
	if expiresIn <= 0 {
		expiresIn = 3600
	}
	exp := now.Add(time.Duration(expiresIn) * time.Second)
	resolvedEmail := extractEmailFromIDToken(tokResp.IDToken)

	fl.mu.Lock()
	scope := strings.TrimSpace(tokResp.Scope)
	if scope == "" {
		scope = fl.scope
	}
	cred := &store.OAuthCredentials{
		Provider:     "microsoft",
		ClientID:     fl.clientID,
		ClientSecret: fl.clientSecret,
		Tenant:       fl.tenant,
		RefreshToken: strings.TrimSpace(tokResp.RefreshToken),
		AccessToken:  strings.TrimSpace(tokResp.AccessToken),
		TokenType:    strings.TrimSpace(tokResp.TokenType),
		Scope:        scope,
		ExpiresAt:    exp,
		UpdatedAt:    now,
	}
	fl.mu.Unlock()

	ticketID, err := m.storeOAuthTicket(cred, resolvedEmail)
	if err != nil {
		fl.mu.Lock()
		fl.status = "failed"
		fl.errMsg = err.Error()
		fl.mu.Unlock()
		return err
	}

	fl.mu.Lock()
	fl.status = "authorized"
	fl.oauthTicket = ticketID
	fl.resolvedEmail = resolvedEmail
	fl.tokenExpiresAt = &exp
	fl.scope = scope
	fl.errMsg = ""
	fl.mu.Unlock()
	return nil
}

func formatAuthorizationCallbackError(errCode, errDesc string) string {
	lowerDesc := strings.ToLower(errDesc)
	switch {
	case strings.EqualFold(errCode, "access_denied"):
		return "您已取消或拒绝本次 Microsoft 授权请求。"
	case strings.Contains(lowerDesc, "aadsts50011"):
		return "Microsoft 回调地址不匹配 (AADSTS50011)：请在 Azure Entra 应用「认证 → 移动和桌面应用」中添加 http://localhost（纯根路径，不含端口）。"
	case strings.Contains(lowerDesc, "aadsts7000218"):
		return "Microsoft 应用未启用公共客户端流 (AADSTS7000218)：请在 Azure Entra 应用「认证 → 高级设置」中将「允许公共客户端流」设为「是」。"
	case strings.Contains(lowerDesc, "aadsts500200") || strings.Contains(lowerDesc, "aadsts50020"):
		return "当前应用配置未包含个人 Microsoft 账户：请在 Azure Entra 应用中将受支持账户类型设为「任何组织目录和个人 Microsoft 账户」。"
	case errDesc != "":
		return fmt.Sprintf("Microsoft 授权失败 (%s): %s", errCode, errDesc)
	default:
		return fmt.Sprintf("Microsoft 授权失败: %s", errCode)
	}
}

func writeOAuthResultHTML(w http.ResponseWriter, statusCode int, ok bool, title, message string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	w.WriteHeader(statusCode)

	accent := "#e11d48"
	badge := "✕"
	if ok {
		accent = "#10b981"
		badge = "✓"
	}
	page := fmt.Sprintf(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>%s</title>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; box-sizing:border-box; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; background:#f8fafc; color:#0f172a; }
  .card { width:100%%; max-width:420px; background:#fff; border:1px solid #e2e8f0; border-radius:18px; padding:28px 24px; box-shadow:0 16px 36px rgba(15,23,42,.08); text-align:center; }
  .icon { width:48px; height:48px; margin:0 auto 14px; border-radius:14px; display:flex; align-items:center; justify-content:center; font-size:22px; font-weight:700; color:#fff; background:%s; }
  h1 { margin:0 0 8px; font-size:18px; }
  p { margin:0 0 18px; font-size:13px; color:#64748b; line-height:1.65; word-break:break-word; }
  button { padding:9px 18px; border-radius:10px; border:1px solid #cbd5e1; background:#f1f5f9; color:#0f172a; font-size:13px; font-weight:600; cursor:pointer; }
  @media (prefers-color-scheme: dark) {
    body { background:#020617; color:#f8fafc; }
    .card { background:#0f172a; border-color:#1e293b; }
    p { color:#94a3b8; }
    button { background:#1e293b; border-color:#334155; color:#f8fafc; }
  }
</style>
</head>
<body>
  <div class="card">
    <div class="icon">%s</div>
    <h1>%s</h1>
    <p>%s</p>
    <button type="button" onclick="window.close()">关闭窗口</button>
  </div>
</body>
</html>`, html.EscapeString(title), accent, badge, html.EscapeString(title), html.EscapeString(message))
	_, _ = w.Write([]byte(page))
}

// ParseSecondsString 辅助将秒字符串转为整型（供外部表单/兼容解析使用）
func ParseSecondsString(raw string) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n < 0 {
		return 0
	}
	return n
}
