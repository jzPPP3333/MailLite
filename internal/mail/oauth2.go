package mail

import (
	"context"
	"crypto/rand"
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
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-sasl"
	"golang.org/x/oauth2"
	"golang.org/x/oauth2/microsoft"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/httputil"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

const (
	// PublicCompatOutlookClientID 为 Mozilla Thunderbird 公开的开源 Microsoft Entra 公共客户端 ID，
	// 供无 Azure 目录的个人 Outlook / Hotmail 用户免注册交互登录；注意绝不自动覆盖写入系统全局默认 Client ID。
	PublicCompatOutlookClientID = "9e5f94bc-e8a4-4e73-b8be-63364c29d753"

	// ScopeOutlookIMAP 为微软官方规定的 IMAP OAuth2 委派权限作用域
	ScopeOutlookIMAP = "https://outlook.office.com/IMAP.AccessAsUser.All"
	// ScopeOutlookSMTP 为微软官方规定的 SMTP OAuth2 委派权限作用域
	ScopeOutlookSMTP = "https://outlook.office.com/SMTP.Send"
	// ScopeOutlookIMAP365 为部分历史工具使用的 outlook.office365.com 别名作用域
	ScopeOutlookIMAP365 = "https://outlook.office365.com/IMAP.AccessAsUser.All"

	oauthTokenRefreshLeadTime = 2 * time.Minute
	oauthFlowTTL              = 10 * time.Minute
	oauthMaxDeviceFlowTTL     = 20 * time.Minute
	oauthTicketTTL            = 10 * time.Minute
	maxPendingOAuthFlows      = 8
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

// DefaultOutlookClientID 返回当前环境显式注入的全局默认 Microsoft Entra Client ID（环境变量或编译期 ldflags）
func DefaultOutlookClientID() string {
	if env := strings.TrimSpace(os.Getenv("MAILBOX_OUTLOOK_CLIENT_ID")); env != "" {
		return env
	}
	return strings.TrimSpace(defaultOutlookClientID)
}

// IsPublicCompatOutlookClientID 判断给定 Client ID 是否为内置免注册公共兼容配置（Thunderbird）
func IsPublicCompatOutlookClientID(raw string) bool {
	return strings.EqualFold(strings.TrimSpace(raw), PublicCompatOutlookClientID)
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

// OutlookOAuthScopesForTransport 按目标传输通道选择 Microsoft 授权作用域。
// outlook.office.com IMAP/SMTP 与 graph.microsoft.com 受众互斥，绝不混在同一次授权请求中。
func OutlookOAuthScopesForTransport(includeSMTP bool, preferredTransport string) string {
	if strings.EqualFold(strings.TrimSpace(preferredTransport), "graph") {
		return strings.Join(DefaultMicrosoftGraphScopes(includeSMTP), " ")
	}
	return DefaultOutlookScopes(includeSMTP)
}

func isMicrosoftGraphScoped(scope string) bool {
	lower := strings.ToLower(strings.TrimSpace(scope))
	if lower == "" {
		return false
	}
	if strings.Contains(lower, "graph.microsoft.com") {
		return true
	}
	// Entra ID v2.0 的 scope 字段可能只返回 Graph 权限短名称（如 "Mail.ReadWrite openid"），需与完整 URI 同等识别
	for _, tok := range strings.Fields(lower) {
		switch tok {
		case "mail.read", "mail.readwrite", "mail.send", "mail.readbasic", "mail.readwrite.shared", "mail.send.shared":
			return true
		}
	}
	return false
}

// ensureGraphTokenFromAccessToken 兼容仅保存标准访问令牌字段的 Graph 授权票据。
func ensureGraphTokenFromAccessToken(cred *store.OAuthCredentials) {
	if cred == nil || strings.TrimSpace(cred.GraphAccessToken) != "" {
		return
	}
	if strings.TrimSpace(cred.AccessToken) == "" || !isMicrosoftGraphScoped(cred.Scope) {
		return
	}
	cred.GraphAccessToken = strings.TrimSpace(cred.AccessToken)
	cred.GraphScope = strings.TrimSpace(cred.Scope)
	cred.GraphExpiresAt = cred.ExpiresAt
}

// Microsoft Graph 邮件委派作用域（与 outlook.office.com IMAP 受众互斥，绝不混入同一授权请求）
const (
	ScopeMicrosoftGraphMailReadWrite = "https://graph.microsoft.com/Mail.ReadWrite"
	ScopeMicrosoftGraphMailSend      = "https://graph.microsoft.com/Mail.Send"
)

// DefaultMicrosoftGraphScopes 构造 Microsoft Graph 邮件委派 OAuth2 作用域列表
func DefaultMicrosoftGraphScopes(includeSend bool) []string {
	if includeSend && !config.IsLite {
		return []string{
			ScopeMicrosoftGraphMailReadWrite,
			ScopeMicrosoftGraphMailSend,
			"offline_access",
			"openid",
			"email",
			"profile",
		}
	}
	return []string{
		ScopeMicrosoftGraphMailReadWrite,
		"offline_access",
		"openid",
		"email",
		"profile",
	}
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

// IsOAuthReauthRequired 判断错误是否表示 OAuth2 Refresh Token 已失效/被撤销、Client ID 不匹配或需重新交互授权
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
		strings.Contains(lower, "unauthorized_client") ||
		strings.Contains(lower, "invalid_client") ||
		strings.Contains(lower, "aadsts70008") ||
		strings.Contains(lower, "aadsts65001") ||
		strings.Contains(lower, "aadsts50076") ||
		strings.Contains(lower, "aadsts50079") ||
		strings.Contains(lower, "aadsts50173") ||
		strings.Contains(lower, "aadsts70000") ||
		strings.Contains(lower, "aadsts700016") ||
		strings.Contains(lower, "aadsts7000218") ||
		strings.Contains(lower, "aadsts50020") ||
		strings.Contains(lower, "aadsts53003") ||
		strings.Contains(lower, "aadsts50011")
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
				DisableKeepAlives:     true,
				IdleConnTimeout:       10 * time.Second,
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
		"aadsts50173", "aadsts70000", "aadsts700016", "aadsts7000218",
		"aadsts50020", "aadsts53003", "aadsts50011", "aadsts50057",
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

func buildOutlookEndpoint(tenant string) oauth2.Endpoint {
	escapedTenant := url.PathEscape(strings.TrimSpace(tenant))
	if escapedTenant == "" {
		escapedTenant = "common"
	}
	ep := microsoft.AzureADEndpoint(escapedTenant)
	ep.AuthStyle = oauth2.AuthStyleInParams
	const defaultBase = "https://login.microsoftonline.com"
	base := strings.TrimRight(strings.TrimSpace(outlookOAuthBaseURL), "/")
	if base != "" && !strings.EqualFold(base, defaultBase) {
		ep.AuthURL = base + strings.TrimPrefix(ep.AuthURL, defaultBase)
		ep.TokenURL = base + strings.TrimPrefix(ep.TokenURL, defaultBase)
		ep.DeviceAuthURL = base + strings.TrimPrefix(ep.DeviceAuthURL, defaultBase)
	}
	return ep
}

var errCachedOAuthTokenExpired = errors.New("cached oauth2 token expired")

type errExpiredTokenSource struct{}

func (errExpiredTokenSource) Token() (*oauth2.Token, error) {
	return nil, errCachedOAuthTokenExpired
}

// isCachedOAuthTokenReusable 委托 golang.org/x/oauth2.ReuseTokenSourceWithExpiry 统一判断缓存令牌是否仍在提前刷新安全期内
func isCachedOAuthTokenReusable(accessToken string, expiresAt time.Time) bool {
	tok := strings.TrimSpace(accessToken)
	if tok == "" || expiresAt.IsZero() {
		return false
	}
	reusable := oauth2.ReuseTokenSourceWithExpiry(&oauth2.Token{
		AccessToken: tok,
		Expiry:      expiresAt.UTC(),
	}, errExpiredTokenSource{}, oauthTokenRefreshLeadTime)
	got, err := reusable.Token()
	return err == nil && got != nil && got.AccessToken == tok
}

// refreshScopeRoundTripper 仅向 grant_type=refresh_token 的表单请求补入 scope 参数：
// golang.org/x/oauth2 的 TokenSource 刷新默认不携带 scope，而 Microsoft Entra v2.0 与 Google 刷新均需显式作用域。
type refreshScopeRoundTripper struct {
	base  http.RoundTripper
	scope string
}

func (t *refreshScopeRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	if t.scope != "" && req.Method == http.MethodPost && req.Body != nil &&
		strings.Contains(strings.ToLower(req.Header.Get("Content-Type")), "application/x-www-form-urlencoded") {
		raw, err := io.ReadAll(io.LimitReader(req.Body, 1<<20))
		_ = req.Body.Close()
		if err != nil {
			return nil, err
		}
		vals, pErr := url.ParseQuery(string(raw))
		if pErr == nil && vals.Get("grant_type") == "refresh_token" && strings.TrimSpace(vals.Get("scope")) == "" {
			vals.Set("scope", t.scope)
			raw = []byte(vals.Encode())
		}
		clone := req.Clone(req.Context())
		clone.Body = io.NopCloser(strings.NewReader(string(raw)))
		clone.ContentLength = int64(len(raw))
		clone.Header.Set("Content-Length", strconv.Itoa(len(raw)))
		req = clone
	}
	base := t.base
	if base == nil {
		base = http.DefaultTransport
	}
	return base.RoundTrip(req)
}

func oauth2ContextWithHTTPClient(ctx context.Context, httpCli *http.Client, refreshScope string) context.Context {
	if httpCli == nil {
		return ctx
	}
	cli := *httpCli
	base := cli.Transport
	if base == nil {
		base = http.DefaultTransport
	}
	if strings.TrimSpace(refreshScope) != "" {
		cli.Transport = &refreshScopeRoundTripper{base: base, scope: strings.TrimSpace(refreshScope)}
	}
	return context.WithValue(ctx, oauth2.HTTPClient, &cli)
}

func wrapOAuth2Error(err error) error {
	if err == nil {
		return nil
	}
	var oauthErr *OAuthError
	if errors.As(err, &oauthErr) {
		return err
	}
	var re *oauth2.RetrieveError
	if errors.As(err, &re) {
		status := 0
		if re.Response != nil {
			status = re.Response.StatusCode
		}
		body := re.Body
		if len(body) == 0 && (re.ErrorCode != "" || re.ErrorDescription != "") {
			body, _ = json.Marshal(outlookTokenResponse{
				Error:            re.ErrorCode,
				ErrorDescription: re.ErrorDescription,
			})
		}
		parsed := parseMicrosoftTokenError(status, body)
		if parsed.Code == "" && re.ErrorCode != "" {
			parsed.Code = re.ErrorCode
			parsed.Description = re.ErrorDescription
		}
		if parsed.HTTPStatus == 0 {
			parsed.HTTPStatus = status
		}
		return parsed
	}
	return err
}

func wrapOAuth2RequestError(err error, prefix string) error {
	if err == nil {
		return nil
	}
	var re *oauth2.RetrieveError
	if errors.As(err, &re) {
		return wrapOAuth2Error(err)
	}
	return fmt.Errorf("%s: %w", prefix, err)
}

func oauth2TokenExtraString(tk *oauth2.Token, key string) string {
	if tk == nil {
		return ""
	}
	if v := tk.Extra(key); v != nil {
		if s, ok := v.(string); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

func oauth2TokenExpiresAt(tk *oauth2.Token) time.Time {
	if tk == nil {
		return time.Now().UTC().Add(time.Hour)
	}
	if !tk.Expiry.IsZero() {
		return tk.Expiry.UTC()
	}
	if tk.ExpiresIn > 0 {
		return time.Now().UTC().Add(time.Duration(tk.ExpiresIn) * time.Second)
	}
	return time.Now().UTC().Add(time.Hour)
}

func outlookTokenResponseFromOAuth2(tk *oauth2.Token) *outlookTokenResponse {
	resp := &outlookTokenResponse{}
	if tk == nil {
		return resp
	}
	expIn := int(tk.ExpiresIn)
	if expIn <= 0 && !tk.Expiry.IsZero() {
		expIn = int(time.Until(tk.Expiry).Seconds())
		if expIn < 0 {
			expIn = 0
		}
	}
	resp.TokenType = strings.TrimSpace(tk.TokenType)
	resp.Scope = oauth2TokenExtraString(tk, "scope")
	resp.ExpiresIn = expIn
	resp.AccessToken = strings.TrimSpace(tk.AccessToken)
	resp.RefreshToken = strings.TrimSpace(tk.RefreshToken)
	resp.IDToken = oauth2TokenExtraString(tk, "id_token")
	return resp
}

// IsOAuthAudienceOrIMAPBlockedError 判断 OAuth/IMAP 错误是否属于受众/作用域无效或 IMAP 协议被租户禁用，
// 供上层在 Microsoft IMAP 不可用时自动降级到 Graph 受众调用。
func IsOAuthAudienceOrIMAPBlockedError(err error) bool {
	if err == nil {
		return false
	}
	hasIMAPDisabledMarker := func(lower string) bool {
		if strings.Contains(lower, "user is authenticated but not connected") {
			return true
		}
		if strings.Contains(lower, "imap") {
			for _, marker := range []string{"disabled", "not enabled", "not allowed", "blocked", "prohibited", "protocol"} {
				if strings.Contains(lower, marker) {
					return true
				}
			}
		}
		return strings.Contains(lower, "protocol is disabled") || strings.Contains(lower, "protocol disabled")
	}
	var oauthErr *OAuthError
	if errors.As(err, &oauthErr) {
		lowerCode := strings.ToLower(strings.TrimSpace(oauthErr.Code))
		lowerDesc := strings.ToLower(oauthErr.Description)
		if lowerCode == "invalid_scope" || strings.Contains(lowerDesc, "aadsts70011") ||
			strings.Contains(lowerDesc, "invalid scope") || strings.Contains(lowerDesc, "invalid_scope") ||
			strings.Contains(lowerDesc, "aadsts65001") || hasIMAPDisabledMarker(lowerDesc) {
			return true
		}
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "aadsts70011") ||
		strings.Contains(lower, "aadsts65001") ||
		strings.Contains(lower, "invalid_scope") ||
		strings.Contains(lower, "invalid scope") ||
		hasIMAPDisabledMarker(lower)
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

func stripOIDCScopes(raw string) string {
	var kept []string
	for _, tok := range strings.Fields(raw) {
		switch strings.ToLower(tok) {
		case "openid", "email", "profile":
			continue
		default:
			kept = append(kept, tok)
		}
	}
	return strings.Join(kept, " ")
}

func hasIMAPScope(raw string) bool {
	lower := strings.ToLower(raw)
	return strings.Contains(lower, "imap.accessasuser.all") ||
		strings.Contains(lower, "wl.imap")
}

func decodeJWTPayload(token string) map[string]any {
	parts := strings.Split(strings.TrimSpace(token), ".")
	if len(parts) < 2 {
		return nil
	}
	seg := strings.TrimRight(parts[1], "=")
	payloadBytes, err := base64.RawURLEncoding.DecodeString(seg)
	if err != nil {
		return nil
	}
	var claims map[string]any
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return nil
	}
	return claims
}

func isTokenSuitableForOutlookIMAP(accessToken, grantedScope string) bool {
	if tok := strings.TrimSpace(accessToken); strings.HasPrefix(tok, "ya29.") || strings.Contains(strings.ToLower(grantedScope), "mail.google.com") {
		return true
	}
	if claims := decodeJWTPayload(accessToken); claims != nil {
		if aud, ok := claims["aud"].(string); ok {
			lowerAud := strings.ToLower(strings.TrimSpace(aud))
			if strings.Contains(lowerAud, "graph.microsoft.com") ||
				lowerAud == "00000003-0000-0000-c000-000000000000" {
				return false
			}
		}
		if scp, ok := claims["scp"].(string); ok && strings.TrimSpace(scp) != "" {
			if !hasIMAPScope(scp) {
				return false
			}
		}
	}
	if sc := strings.TrimSpace(grantedScope); sc != "" && !hasIMAPScope(sc) {
		return false
	}
	return true
}

func refreshOutlookCredentialsWithClient(
	ctx context.Context,
	httpCli *http.Client,
	cred *store.OAuthCredentials,
	clientID string,
	tenant string,
) (*store.OAuthCredentials, error) {
	if cred != nil && isGoogleOAuthCredential(cred.Provider, cred.ClientID, cred.ClientSecret, cred.RefreshToken) {
		cid := strings.TrimSpace(clientID)
		if cid == "" {
			cid = strings.TrimSpace(cred.ClientID)
		}
		secret := strings.TrimSpace(cred.ClientSecret)
		return refreshGoogleCredentialsWithClient(ctx, httpCli, cred, cid, secret)
	}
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

	endpoint := buildOutlookEndpoint(normTenant)
	candidates := buildRefreshScopeCandidates(cred.Scope)

	var tk *oauth2.Token
	var lastErr error
	usedScope := ""

	for idx, scopeCand := range candidates {
		conf := &oauth2.Config{
			ClientID:     cid,
			ClientSecret: strings.TrimSpace(cred.ClientSecret),
			Endpoint:     endpoint,
			Scopes:       strings.Fields(scopeCand),
		}
		ctx2 := oauth2ContextWithHTTPClient(ctx, httpCli, scopeCand)
		refreshed, rErr := conf.TokenSource(ctx2, &oauth2.Token{
			RefreshToken: strings.TrimSpace(cred.RefreshToken),
		}).Token()
		if rErr == nil {
			tk = refreshed
			usedScope = scopeCand
			break
		}
		lastErr = wrapOAuth2Error(rErr)
		if idx+1 < len(candidates) && isOutlookScopeFallbackableError(lastErr) {
			continue
		}
		return nil, lastErr
	}
	if tk == nil {
		if lastErr != nil {
			return nil, lastErr
		}
		return nil, errors.New("Microsoft OAuth2 刷新令牌未返回有效结果")
	}
	tokResp := outlookTokenResponseFromOAuth2(tk)
	now := time.Now().UTC()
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
	next.ExpiresAt = oauth2TokenExpiresAt(tk)
	next.UpdatedAt = now
	return &next, nil
}

// GetValidMicrosoftGraphAccessToken 获取指定账号可用于 Microsoft Graph 的访问令牌；
// 与 outlook.office.com IMAP 受众独立缓存于 OAuthCredentials.Graph* 字段，互不覆盖且共享同一轮换 Refresh Token。
func (m *Manager) GetValidMicrosoftGraphAccessToken(ctx context.Context, acc *store.Account, forceRefresh bool) (accessToken string, refreshed bool, err error) {
	if acc == nil || acc.ID <= 0 {
		return "", false, errors.New("无效的邮箱账号")
	}

	mu := m.accountOAuthLock(acc.ID)
	mu.Lock()
	defer mu.Unlock()

	freshAcc, err := m.store.GetAccount(acc.ID)
	if err != nil {
		return "", false, err
	}
	cred, err := m.store.DecryptAccountOAuth(freshAcc)
	if err != nil {
		return "", false, err
	}
	if cred == nil {
		return "", false, errors.New("缺少 OAuth2 凭据")
	}
	if resolveOAuthCredentialProvider(freshAcc.OAuthProvider, freshAcc, cred) == "google" {
		return "", false, errors.New("Google 账号不支持 Microsoft Graph 访问令牌")
	}

	if !forceRefresh && isCachedOAuthTokenReusable(cred.GraphAccessToken, cred.GraphExpiresAt) &&
		isAccessTokenSuitableForProvider("graph", cred.GraphAccessToken, cred.GraphScope) {
		return cred.GraphAccessToken, false, nil
	}

	settings, _ := m.store.GetSettings()
	clientID, tenant := resolveEffectiveOutlookClientAndTenant("", "", cred, settings)
	httpCli, _, err := newOAuthHTTPClient(freshAcc.ProxyMode, freshAcc.CustomProxy, settings.GlobalProxy, 20*time.Second)
	if err != nil {
		return "", false, err
	}
	updated, err := refreshMicrosoftGraphCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
	if err != nil {
		return "", false, err
	}
	if err := m.store.SaveAccountOAuth(freshAcc.ID, updated); err != nil {
		return "", false, fmt.Errorf("保存刷新后的 Graph OAuth2 令牌失败: %w", err)
	}
	return updated.GraphAccessToken, true, nil
}

func refreshMicrosoftGraphCredentialsWithClient(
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

	includeSend := !config.IsLite
	existingScope := strings.TrimSpace(cred.GraphScope)
	if existingScope == "" {
		existingScope = strings.TrimSpace(cred.Scope)
	}
	// 刷新时优先沿用账号既有授权范围；仅收信授权（无 Mail.Send）或未带 scope 时按候选降级重试，避免 AADSTS65001 直接断联
	candidates := buildMicrosoftGraphRefreshScopeCandidates(existingScope)
	var tk *oauth2.Token
	var lastErr error
	usedScope := ""
	for idx, scopeCand := range candidates {
		conf := &oauth2.Config{
			ClientID:     cid,
			ClientSecret: strings.TrimSpace(cred.ClientSecret),
			Endpoint:     buildOutlookEndpoint(normTenant),
			Scopes:       strings.Fields(scopeCand),
		}
		ctx2 := oauth2ContextWithHTTPClient(ctx, httpCli, scopeCand)
		refreshed, rErr := conf.TokenSource(ctx2, &oauth2.Token{
			RefreshToken: strings.TrimSpace(cred.RefreshToken),
		}).Token()
		if rErr == nil {
			tk = refreshed
			usedScope = scopeCand
			break
		}
		lastErr = wrapOAuth2Error(rErr)
		if idx+1 < len(candidates) && isOutlookScopeFallbackableError(lastErr) {
			continue
		}
		return nil, lastErr
	}
	if tk == nil {
		if lastErr != nil {
			return nil, lastErr
		}
		return nil, errors.New("Microsoft Graph OAuth2 刷新未返回有效结果")
	}
	if tk == nil || strings.TrimSpace(tk.AccessToken) == "" {
		return nil, errors.New("Microsoft Graph OAuth2 刷新未返回有效 access_token")
	}

	now := time.Now().UTC()
	next := *cred
	next.Provider = "microsoft"
	next.ClientID = cid
	next.Tenant = normTenant
	next.GraphAccessToken = strings.TrimSpace(tk.AccessToken)
	if sc := oauth2TokenExtraString(tk, "scope"); sc != "" {
		next.GraphScope = sc
	} else if usedScope != "" {
		next.GraphScope = usedScope
	} else {
		next.GraphScope = strings.Join(DefaultMicrosoftGraphScopes(includeSend), " ")
	}
	next.GraphExpiresAt = oauth2TokenExpiresAt(tk)
	if nextRT := strings.TrimSpace(tk.RefreshToken); nextRT != "" {
		next.RefreshToken = nextRT
	}
	if next.TokenType == "" {
		next.TokenType = "Bearer"
	}
	next.UpdatedAt = now
	return &next, nil
}

// buildMicrosoftGraphRefreshScopeCandidates 生成 Graph 令牌刷新作用域候选：既有授权范围 → 含 Mail.Send → 仅 Mail.ReadWrite → 不传 scope。
func buildMicrosoftGraphRefreshScopeCandidates(existingScope string) []string {
	var candidates []string
	seen := make(map[string]bool)
	add := func(s string) {
		norm := strings.Join(strings.Fields(s), " ")
		if !seen[norm] {
			seen[norm] = true
			candidates = append(candidates, norm)
		}
	}
	if trimmed := strings.Join(strings.Fields(strings.TrimSpace(existingScope)), " "); trimmed != "" && isMicrosoftGraphScoped(trimmed) {
		add(trimmed)
	}
	if !config.IsLite {
		add(strings.Join(DefaultMicrosoftGraphScopes(true), " "))
	}
	add(strings.Join(DefaultMicrosoftGraphScopes(false), " "))
	add("")
	return candidates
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

	trimmed := stripOIDCScopes(strings.TrimSpace(existingScope))
	if trimmed != "" {
		if config.IsLite {
			if stripped := stripSMTPScope(trimmed); stripped != "" {
				add(stripped)
			}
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

	provider := resolveOAuthCredentialProvider(freshAcc.OAuthProvider, freshAcc, cred)
	if !forceRefresh && isCachedOAuthTokenReusable(cred.AccessToken, cred.ExpiresAt) &&
		isAccessTokenSuitableForProvider(provider, cred.AccessToken, cred.Scope) {
		return cred.AccessToken, cred, nil
	}

	settings, _ := m.store.GetSettings()
	httpCli, _, err := newOAuthHTTPClient(freshAcc.ProxyMode, freshAcc.CustomProxy, settings.GlobalProxy, 20*time.Second)
	if err != nil {
		return "", nil, err
	}

	var updated *store.OAuthCredentials
	if provider == "google" {
		clientID := strings.TrimSpace(cred.ClientID)
		if clientID == "" {
			clientID = strings.TrimSpace(settings.GoogleClientID)
		}
		clientSecret := strings.TrimSpace(cred.ClientSecret)
		if clientSecret == "" {
			clientSecret = strings.TrimSpace(settings.GoogleClientSecret)
		}
		updated, err = refreshGoogleCredentialsWithClient(ctx, httpCli, cred, clientID, clientSecret)
	} else {
		clientID, tenant := resolveEffectiveOutlookClientAndTenant("", "", cred, settings)
		updated, err = refreshOutlookCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
	}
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
	if strings.EqualFold(strings.TrimSpace(acc.PreferredTransport), "graph") && isMicrosoftOAuthAccount(acc) {
		// 显式 Graph 传输只维护 Graph 受众令牌，绝不按 Outlook IMAP 作用域请求刷新
		_, _, _ = m.GetValidMicrosoftGraphAccessToken(ctx, acc, false)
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
	preferGraphTransport := false
	if in.PreferredTransport != nil {
		preferGraphTransport = strings.EqualFold(strings.TrimSpace(*in.PreferredTransport), "graph")
	}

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
		provider := resolveOAuthCredentialProvider(cred.Provider, nil, cred)
		if provider == "google" {
			in.OAuthProvider = "google"
			if strings.TrimSpace(in.OAuthClientID) == "" {
				in.OAuthClientID = strings.TrimSpace(settings.GoogleClientID)
			}
			if strings.TrimSpace(in.OAuthClientSecret) == "" {
				in.OAuthClientSecret = strings.TrimSpace(settings.GoogleClientSecret)
			}
		}
		if provider != "google" && (preferGraphTransport || isMicrosoftGraphScoped(cred.Scope)) {
			ensureGraphTokenFromAccessToken(cred)
			if forceRefresh || !isCachedOAuthTokenReusable(cred.GraphAccessToken, cred.GraphExpiresAt) {
				httpCli, _, err := newOAuthHTTPClient(in.ProxyMode, in.CustomProxy, settings.GlobalProxy, 20*time.Second)
				if err != nil {
					return nil, err
				}
				clientID, tenant := resolveEffectiveOutlookClientAndTenant(in.OAuthClientID, in.OAuthTenant, cred, settings)
				updated, rErr := refreshMicrosoftGraphCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
				if rErr != nil {
					return nil, rErr
				}
				updated.AccessToken = updated.GraphAccessToken
				updated.Scope = updated.GraphScope
				updated.ExpiresAt = updated.GraphExpiresAt
				m.updateOAuthTicketCredentials(ticketID, updated)
				cred = updated
			}
			graphToken := strings.TrimSpace(cred.GraphAccessToken)
			if graphToken == "" {
				return nil, errors.New("缺少有效的 Microsoft Graph 访问令牌，请重新授权")
			}
			graphScope := strings.TrimSpace(cred.GraphScope)
			if graphScope == "" {
				graphScope = strings.TrimSpace(cred.Scope)
			}
			graphExpiry := cred.GraphExpiresAt
			if graphExpiry.IsZero() {
				graphExpiry = cred.ExpiresAt
			}
			in.OAuthProvider = cred.Provider
			in.OAuthClientID = cred.ClientID
			in.OAuthTenant = cred.Tenant
			in.OAuthClientSecret = cred.ClientSecret
			in.OAuthRefreshToken = cred.RefreshToken
			in.OAuthAccessToken = graphToken
			in.OAuthScope = graphScope
			if !graphExpiry.IsZero() {
				in.OAuthExpiresAt = graphExpiry.UTC().Format(time.RFC3339)
			}
			return cred, nil
		}
		if !forceRefresh && isCachedOAuthTokenReusable(cred.AccessToken, cred.ExpiresAt) &&
			isAccessTokenSuitableForProvider(provider, cred.AccessToken, cred.Scope) {
			return cred, nil
		}
		httpCli, _, err := newOAuthHTTPClient(in.ProxyMode, in.CustomProxy, settings.GlobalProxy, 20*time.Second)
		if err != nil {
			return nil, err
		}
		var updated *store.OAuthCredentials
		if provider == "google" {
			clientID := strings.TrimSpace(in.OAuthClientID)
			if clientID == "" {
				clientID = strings.TrimSpace(cred.ClientID)
			}
			clientSecret := strings.TrimSpace(in.OAuthClientSecret)
			if clientSecret == "" {
				clientSecret = strings.TrimSpace(cred.ClientSecret)
			}
			updated, err = refreshGoogleCredentialsWithClient(ctx, httpCli, cred, clientID, clientSecret)
		} else {
			clientID, tenant := resolveEffectiveOutlookClientAndTenant(in.OAuthClientID, in.OAuthTenant, cred, settings)
			updated, err = refreshOutlookCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
		}
		if err != nil {
			return nil, err
		}
		m.updateOAuthTicketCredentials(ticketID, updated)
		in.OAuthProvider = updated.Provider
		in.OAuthClientSecret = updated.ClientSecret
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
	provider := resolveOAuthCredentialProvider(in.OAuthProvider, nil, cred)
	if provider == "google" {
		cred.Provider = "google"
		if strings.TrimSpace(in.OAuthProvider) == "" {
			in.OAuthProvider = "google"
		}
		if cred.ClientID == "" {
			cred.ClientID = strings.TrimSpace(settings.GoogleClientID)
			in.OAuthClientID = cred.ClientID
		}
		if cred.ClientSecret == "" {
			cred.ClientSecret = strings.TrimSpace(settings.GoogleClientSecret)
			in.OAuthClientSecret = cred.ClientSecret
		}
	}
	if exp := strings.TrimSpace(in.OAuthExpiresAt); exp != "" {
		if t, pErr := time.Parse(time.RFC3339, exp); pErr == nil {
			cred.ExpiresAt = t.UTC()
		}
	}
	if provider != "google" && (preferGraphTransport || isMicrosoftGraphScoped(cred.Scope)) {
		httpCli, _, err := newOAuthHTTPClient(in.ProxyMode, in.CustomProxy, settings.GlobalProxy, 20*time.Second)
		if err != nil {
			return nil, err
		}
		clientID, tenant := resolveEffectiveOutlookClientAndTenant(in.OAuthClientID, in.OAuthTenant, cred, settings)
		updated, rErr := refreshMicrosoftGraphCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
		if rErr != nil {
			return nil, rErr
		}
		in.OAuthProvider = updated.Provider
		in.OAuthClientID = updated.ClientID
		in.OAuthTenant = updated.Tenant
		in.OAuthRefreshToken = updated.RefreshToken
		in.OAuthAccessToken = updated.GraphAccessToken
		in.OAuthScope = updated.GraphScope
		if !updated.GraphExpiresAt.IsZero() {
			in.OAuthExpiresAt = updated.GraphExpiresAt.UTC().Format(time.RFC3339)
		}
		updated.AccessToken = updated.GraphAccessToken
		updated.Scope = updated.GraphScope
		updated.ExpiresAt = updated.GraphExpiresAt
		return updated, nil
	}
	if !forceRefresh && isCachedOAuthTokenReusable(cred.AccessToken, cred.ExpiresAt) &&
		isAccessTokenSuitableForProvider(provider, cred.AccessToken, cred.Scope) {
		return cred, nil
	}

	httpCli, _, err := newOAuthHTTPClient(in.ProxyMode, in.CustomProxy, settings.GlobalProxy, 20*time.Second)
	if err != nil {
		return nil, err
	}
	var updated *store.OAuthCredentials
	if provider == "google" {
		updated, err = refreshGoogleCredentialsWithClient(ctx, httpCli, cred, strings.TrimSpace(cred.ClientID), strings.TrimSpace(cred.ClientSecret))
	} else {
		clientID, tenant := resolveEffectiveOutlookClientAndTenant(in.OAuthClientID, in.OAuthTenant, cred, settings)
		updated, err = refreshOutlookCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
	}
	if err != nil {
		return nil, err
	}
	in.OAuthProvider = updated.Provider
	in.OAuthClientID = updated.ClientID
	if updated.Provider == "google" {
		in.OAuthClientSecret = updated.ClientSecret
	}
	in.OAuthTenant = updated.Tenant
	in.OAuthRefreshToken = updated.RefreshToken
	in.OAuthAccessToken = updated.AccessToken
	in.OAuthScope = updated.Scope
	in.OAuthExpiresAt = updated.ExpiresAt.UTC().Format(time.RFC3339)
	return updated, nil
}

// ResolveInlineMicrosoftGraphCredentials 使用内存态未入库 OAuth2 参数换取 Microsoft Graph 受众访问令牌，
// 全过程绝不写 SQLite/票据文件（交互票据仅在内存中更新轮换后的凭据）。
func (m *Manager) ResolveInlineMicrosoftGraphCredentials(ctx context.Context, in *store.AccountInput) (*store.OAuthCredentials, error) {
	if in == nil {
		return nil, errors.New("请求参数为空")
	}
	settings, _ := m.store.GetSettings()
	ticketID := strings.TrimSpace(in.OAuthTicket)
	var cred *store.OAuthCredentials
	if ticketID != "" {
		ticketCred, resolvedEmail, err := m.PeekOAuthTicket(ticketID)
		if err != nil {
			return nil, err
		}
		cp := *ticketCred
		cred = &cp
		ensureGraphTokenFromAccessToken(cred)
		if strings.TrimSpace(in.Email) == "" && resolvedEmail != "" {
			in.Email = resolvedEmail
		}
		if strings.TrimSpace(in.OAuthClientID) == "" && cred.ClientID != "" {
			in.OAuthClientID = cred.ClientID
		}
		if strings.TrimSpace(in.OAuthTenant) == "" && cred.Tenant != "" {
			in.OAuthTenant = cred.Tenant
		}
	} else {
		rt := strings.TrimSpace(in.OAuthRefreshToken)
		if rt == "" && strings.TrimSpace(in.OAuthAccessToken) == "" {
			return nil, errors.New("缺少 OAuth2 Refresh Token 或授权票据")
		}
		cred = &store.OAuthCredentials{
			Provider:     strings.TrimSpace(in.OAuthProvider),
			ClientID:     strings.TrimSpace(in.OAuthClientID),
			ClientSecret: strings.TrimSpace(in.OAuthClientSecret),
			Tenant:       strings.TrimSpace(in.OAuthTenant),
			RefreshToken: rt,
			AccessToken:  strings.TrimSpace(in.OAuthAccessToken),
			Scope:        strings.TrimSpace(in.OAuthScope),
		}
	}
	if resolveOAuthCredentialProvider(in.OAuthProvider, nil, cred) == "google" {
		return nil, errors.New("Google 账号不支持 Microsoft Graph 访问令牌")
	}
	if exp := strings.TrimSpace(in.OAuthExpiresAt); exp != "" {
		if t, pErr := time.Parse(time.RFC3339, exp); pErr == nil {
			cred.ExpiresAt = t.UTC()
		}
	}
	// 1) 票据/内存态已有未过期 Graph 令牌时直接复用
	if isCachedOAuthTokenReusable(cred.GraphAccessToken, cred.GraphExpiresAt) {
		return cred, nil
	}
	// 2) 有 RefreshToken 时通过 Graph 受众换票（不写数据库，仅更新内存/交互票据）
	if strings.TrimSpace(cred.RefreshToken) != "" {
		httpCli, _, err := newOAuthHTTPClient(in.ProxyMode, in.CustomProxy, settings.GlobalProxy, 20*time.Second)
		if err != nil {
			return nil, err
		}
		clientID, tenant := resolveEffectiveOutlookClientAndTenant(in.OAuthClientID, in.OAuthTenant, cred, settings)
		updated, err := refreshMicrosoftGraphCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
		if err != nil {
			return nil, err
		}
		if ticketID != "" {
			m.updateOAuthTicketCredentials(ticketID, updated)
		}
		in.OAuthProvider = updated.Provider
		in.OAuthClientID = updated.ClientID
		in.OAuthTenant = updated.Tenant
		in.OAuthRefreshToken = updated.RefreshToken
		in.OAuthScope = updated.Scope
		if !updated.ExpiresAt.IsZero() {
			in.OAuthExpiresAt = updated.ExpiresAt.UTC().Format(time.RFC3339)
		}
		return updated, nil
	}
	// 3) 无 RefreshToken 但提供了未过期 AccessToken 时，按内联 Graph 令牌直接尝试
	if tok := strings.TrimSpace(cred.AccessToken); isCachedOAuthTokenReusable(tok, cred.ExpiresAt) &&
		isAccessTokenSuitableForProvider("graph", tok, cred.Scope) {
		cred.GraphAccessToken = tok
		cred.GraphScope = cred.Scope
		cred.GraphExpiresAt = cred.ExpiresAt
		return cred, nil
	}
	return nil, &OAuthError{
		Code:           "missing_refresh_token",
		Description:    "缺少有效的 OAuth2 Refresh Token，请重新登录授权",
		ReauthRequired: true,
	}
}

// SetOutlookOAuthBaseURLForTest 仅用于自动化测试覆盖 Microsoft OAuth2 端点地址，返回恢复函数
func SetOutlookOAuthBaseURLForTest(base string) func() {
	prev := outlookOAuthBaseURL
	outlookOAuthBaseURL = strings.TrimRight(strings.TrimSpace(base), "/")
	return func() {
		outlookOAuthBaseURL = prev
	}
}

// ---------- 交互式 Outlook OAuth2 授权协调（PKCE + 本地临时回调 & Device Code Flow） ----------

// StartOutlookAuthInput 启动交互式微软 OAuth2 授权请求
type StartOutlookAuthInput struct {
	Mode               string `json:"mode"` // "pkce" | "device_code"
	AccountID          int64  `json:"account_id,omitempty"`
	Email              string `json:"email,omitempty"`
	ClientID           string `json:"client_id,omitempty"`
	ClientSecret       string `json:"client_secret,omitempty"`
	Tenant             string `json:"tenant,omitempty"`
	RedirectURI        string `json:"redirect_uri,omitempty"`
	ProxyMode          string `json:"proxy_mode,omitempty"`
	CustomProxy        string `json:"custom_proxy,omitempty"`
	IncludeSMTP        *bool  `json:"include_smtp,omitempty"`
	PreferredTransport string `json:"preferred_transport,omitempty"`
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
	mu                 sync.Mutex
	id                 string
	provider           string
	mode               string
	status             string
	authURL            string
	redirectURI        string
	userCode           string
	verificationURI    string
	expiresIn          int
	interval           int
	clientID           string
	clientSecret       string
	tenant             string
	scope              string
	codeVerifier       string
	state              string
	proxyMode          string
	customProxy        string
	globalProxy        string
	resolvedEmail      string
	oauthTicket        string
	tokenExpiresAt     *time.Time
	errMsg             string
	createdAt          time.Time
	expiresAt          time.Time
	cancel             context.CancelFunc
	pollDone           chan struct{}
	callbackSrv        *http.Server
	callbackListener   net.Listener
	callbackListenerV6 net.Listener
}

func randomBase64URL(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func extractEmailFromJWTClaims(claims map[string]any) string {
	if claims == nil {
		return ""
	}
	for _, key := range []string{"email", "preferred_username", "upn", "unique_name"} {
		if v, ok := claims[key].(string); ok {
			s := strings.ToLower(strings.TrimSpace(v))
			if strings.Contains(s, "@") && !strings.ContainsAny(s, " \t\r\n") {
				return s
			}
		}
	}
	if arr, ok := claims["emails"].([]any); ok {
		for _, item := range arr {
			if v, ok := item.(string); ok {
				s := strings.ToLower(strings.TrimSpace(v))
				if strings.Contains(s, "@") && !strings.ContainsAny(s, " \t\r\n") {
					return s
				}
			}
		}
	}
	return ""
}

func extractEmailFromIDToken(idToken string) string {
	return extractEmailFromJWTClaims(decodeJWTPayload(idToken))
}

func extractEmailFromTokens(idToken, accessToken string) string {
	if em := extractEmailFromIDToken(idToken); em != "" {
		return em
	}
	return extractEmailFromJWTClaims(decodeJWTPayload(accessToken))
}

type pkceExchangeParams struct {
	clientID     string
	clientSecret string
	tenant       string
	redirectURI  string
	codeVerifier string
	state        string
	scope        string
	proxyMode    string
	customProxy  string
	globalProxy  string
}

func validateOutlookRedirectURI(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	if strings.ContainsAny(s, " \t\r\n") {
		return "", fmt.Errorf("无效的 redirect_uri %q：不能包含空白字符", raw)
	}
	u, err := url.Parse(s)
	if err != nil || u.Opaque != "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("不支持的 redirect_uri %q（仅允许 http://localhost、http://127.0.0.1、http://[::1] 或 https://login.microsoftonline.com/common/oauth2/nativeclient）", raw)
	}
	if strings.EqualFold(u.Scheme, "https") &&
		strings.EqualFold(u.Host, "login.microsoftonline.com") &&
		u.Path == "/common/oauth2/nativeclient" {
		return s, nil
	}
	if strings.EqualFold(u.Scheme, "http") {
		host := strings.ToLower(u.Hostname())
		if host == "localhost" || host == "127.0.0.1" || host == "::1" {
			if p := u.Port(); p != "" {
				n, pErr := strconv.Atoi(p)
				if pErr != nil || n < 1 || n > 65535 {
					return "", fmt.Errorf("redirect_uri 端口号无效: %q", raw)
				}
			}
			return s, nil
		}
	}
	return "", fmt.Errorf("不支持的 redirect_uri %q（仅允许 http://localhost、http://127.0.0.1、http://[::1] 或 https://login.microsoftonline.com/common/oauth2/nativeclient）", raw)
}

func isLoopbackHTTPHost(rawHost string) bool {
	h := strings.TrimSpace(rawHost)
	if h == "" {
		return false
	}
	host := h
	if splitHost, splitPort, err := net.SplitHostPort(h); err == nil {
		n, pErr := strconv.Atoi(splitPort)
		if pErr != nil || n < 1 || n > 65535 {
			return false
		}
		host = splitHost
	} else if strings.HasPrefix(h, "[") && strings.HasSuffix(h, "]") {
		host = strings.TrimSuffix(strings.TrimPrefix(h, "["), "]")
	}
	return strings.EqualFold(host, "localhost") || host == "127.0.0.1" || host == "::1"
}

func stopOAuthFlows(flows []*outlookOAuthFlow) {
	for _, fl := range flows {
		if fl != nil {
			fl.stop()
		}
	}
}

// cleanupExpiredOAuthStateLocked 仅在持有 m.oauthFlowMu 时清理过期 map 条目并收集待停止 Flow，
// 调用方必须在释放 m.oauthFlowMu 之后再调用 stopOAuthFlows，避免与后台回调/轮询写票据形成 AB-BA 死锁。
func (m *Manager) cleanupExpiredOAuthStateLocked(now time.Time) []*outlookOAuthFlow {
	for id, tk := range m.oauthTickets {
		if now.After(tk.expiresAt) {
			delete(m.oauthTickets, id)
		}
	}
	var expiredFlows []*outlookOAuthFlow
	for id, fl := range m.oauthFlows {
		fl.mu.Lock()
		expired := now.After(fl.expiresAt) && now.Sub(fl.createdAt) > oauthFlowTTL
		fl.mu.Unlock()
		if expired {
			delete(m.oauthFlows, id)
			expiredFlows = append(expiredFlows, fl)
		}
	}
	return expiredFlows
}

func (f *outlookOAuthFlow) stop() {
	f.mu.Lock()
	cancel := f.cancel
	pollDone := f.pollDone
	srv := f.callbackSrv
	ln := f.callbackListener
	lnV6 := f.callbackListenerV6
	f.cancel = nil
	f.pollDone = nil
	f.callbackSrv = nil
	f.callbackListener = nil
	f.callbackListenerV6 = nil
	// 停止时立即清零内存中的临时敏感字段
	f.codeVerifier = ""
	f.clientSecret = ""
	f.state = ""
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
	if lnV6 != nil {
		_ = lnV6.Close()
	}
	if pollDone != nil {
		<-pollDone
	}
}

func (m *Manager) notifyOAuthFlowUpdated(flowID, status string) {
	if m == nil || m.hub == nil || strings.TrimSpace(flowID) == "" {
		return
	}
	m.hub.Broadcast("oauth_flow_updated", map[string]any{
		"flow_id": flowID,
		"status":  status,
	})
}

func (f *outlookOAuthFlow) snapshot() OutlookAuthFlowSnapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	status := f.status
	// 内部 exchanging 为并发防重入中间态，对外仍保持 pending 兼容前端轮询状态机
	if status == "exchanging" {
		status = "pending"
	}
	return OutlookAuthFlowSnapshot{
		FlowID:           f.id,
		Mode:             f.mode,
		Status:           status,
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

func (f *outlookOAuthFlow) tryConsumePKCE(requireState bool, providedState string) (params pkceExchangeParams, alreadyAuthorized bool, expiredNow bool, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	if f.mode != "pkce" {
		return pkceExchangeParams{}, false, false, errors.New("当前授权会话不是浏览器 PKCE 模式，不支持提交授权回调")
	}
	if f.status == "authorized" && f.oauthTicket != "" {
		return pkceExchangeParams{}, true, false, nil
	}
	if f.status == "exchanging" {
		return pkceExchangeParams{}, false, false, errors.New("授权正在处理中，请稍候")
	}
	if f.status == "cancelled" {
		return pkceExchangeParams{}, false, false, errors.New("授权会话已取消，请重新发起登录")
	}
	if f.status == "failed" {
		msg := strings.TrimSpace(f.errMsg)
		if msg == "" {
			msg = "授权会话已失败，请重新发起登录"
		}
		return pkceExchangeParams{}, false, false, errors.New(msg)
	}
	if f.status != "pending" {
		return pkceExchangeParams{}, false, false, errors.New("授权会话已结束，请重新发起登录")
	}
	if time.Now().UTC().After(f.expiresAt) {
		f.status = "failed"
		f.errMsg = "授权会话已过期，请重新发起登录"
		f.state = ""
		f.codeVerifier = ""
		f.clientSecret = ""
		return pkceExchangeParams{}, false, true, errors.New(f.errMsg)
	}
	if f.state == "" {
		return pkceExchangeParams{}, false, false, errors.New("授权状态已被使用或已失效，请重新发起登录")
	}
	if requireState {
		if providedState == "" {
			return pkceExchangeParams{}, false, false, errors.New("回调链接缺少 state 参数，请粘贴完整回调地址或重新发起登录")
		}
		if subtle.ConstantTimeCompare([]byte(providedState), []byte(f.state)) != 1 {
			return pkceExchangeParams{}, false, false, errors.New("授权 state 校验不匹配，请重新发起登录")
		}
	} else if providedState != "" {
		if subtle.ConstantTimeCompare([]byte(providedState), []byte(f.state)) != 1 {
			return pkceExchangeParams{}, false, false, errors.New("授权 state 校验不匹配，请重新发起登录")
		}
	}

	params = pkceExchangeParams{
		clientID:     f.clientID,
		clientSecret: f.clientSecret,
		tenant:       f.tenant,
		redirectURI:  f.redirectURI,
		codeVerifier: f.codeVerifier,
		state:        f.state,
		scope:        f.scope,
		proxyMode:    f.proxyMode,
		customProxy:  f.customProxy,
		globalProxy:  f.globalProxy,
	}
	// 原子消费一次性 state 与 PKCE 敏感字段，切换为 exchanging 防止并发重入或覆盖
	f.state = ""
	f.codeVerifier = ""
	f.clientSecret = ""
	f.status = "exchanging"
	return params, false, false, nil
}

func (f *outlookOAuthFlow) failPKCEFromCallback(requireState bool, providedState, errText string) (alreadyAuthorized bool, accepted bool, expiredNow bool, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()

	if f.mode != "pkce" {
		return false, false, false, errors.New("当前授权会话不是浏览器 PKCE 模式，不支持提交授权回调")
	}
	if f.status == "authorized" && f.oauthTicket != "" {
		return true, false, false, nil
	}
	if f.status == "exchanging" {
		return false, false, false, errors.New("授权正在处理中，请稍候")
	}
	if f.status != "pending" {
		return false, false, false, errors.New("授权会话已结束，请重新发起登录")
	}
	if time.Now().UTC().After(f.expiresAt) {
		f.status = "failed"
		f.errMsg = "授权会话已过期，请重新发起登录"
		f.state = ""
		f.codeVerifier = ""
		f.clientSecret = ""
		return false, false, true, errors.New(f.errMsg)
	}
	if f.state == "" {
		return false, false, false, errors.New("授权状态已被使用或已失效，请重新发起登录")
	}
	if requireState {
		if providedState == "" {
			return false, false, false, errors.New("回调链接缺少 state 参数，请粘贴完整回调地址或重新发起登录")
		}
		if subtle.ConstantTimeCompare([]byte(providedState), []byte(f.state)) != 1 {
			return false, false, false, errors.New("授权 state 校验不匹配，请重新发起登录")
		}
	} else if providedState != "" {
		if subtle.ConstantTimeCompare([]byte(providedState), []byte(f.state)) != 1 {
			return false, false, false, errors.New("授权 state 校验不匹配，请重新发起登录")
		}
	}
	f.status = "failed"
	f.errMsg = errText
	f.state = ""
	f.codeVerifier = ""
	f.clientSecret = ""
	return false, true, false, nil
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
	expired := m.cleanupExpiredOAuthStateLocked(now)
	m.oauthTickets[id] = &outlookOAuthTicket{
		id:            id,
		cred:          cred,
		resolvedEmail: strings.ToLower(strings.TrimSpace(resolvedEmail)),
		expiresAt:     now.Add(oauthTicketTTL),
	}
	m.oauthFlowMu.Unlock()
	stopOAuthFlows(expired)
	return id, nil
}

func (m *Manager) deleteOAuthTicket(ticketID string) {
	id := strings.TrimSpace(ticketID)
	if id == "" {
		return
	}
	m.oauthFlowMu.Lock()
	delete(m.oauthTickets, id)
	m.oauthFlowMu.Unlock()
}

// PeekOAuthTicket 读取有效临时 OAuth 票据（不销毁，供保存前测试连接复用）
func (m *Manager) PeekOAuthTicket(ticketID string) (*store.OAuthCredentials, string, error) {
	id := strings.TrimSpace(ticketID)
	if id == "" {
		return nil, "", errors.New("缺少 OAuth2 授权票据")
	}
	m.oauthFlowMu.Lock()
	expired := m.cleanupExpiredOAuthStateLocked(time.Now().UTC())
	tk, ok := m.oauthTickets[id]
	var cp store.OAuthCredentials
	var resolvedEmail string
	if ok {
		cp = *tk.cred
		resolvedEmail = tk.resolvedEmail
	}
	m.oauthFlowMu.Unlock()
	stopOAuthFlows(expired)
	if !ok {
		return nil, "", errors.New("OAuth2 授权票据已过期或不存在，请重新点击授权登录")
	}
	return &cp, resolvedEmail, nil
}

// ConsumeOAuthTicket 读取并一次性销毁临时 OAuth 票据（保存账号落库成功时调用）
func (m *Manager) ConsumeOAuthTicket(ticketID string) (*store.OAuthCredentials, string, error) {
	id := strings.TrimSpace(ticketID)
	if id == "" {
		return nil, "", errors.New("缺少 OAuth2 授权票据")
	}
	m.oauthFlowMu.Lock()
	expired := m.cleanupExpiredOAuthStateLocked(time.Now().UTC())
	tk, ok := m.oauthTickets[id]
	var cp store.OAuthCredentials
	var resolvedEmail string
	if ok {
		delete(m.oauthTickets, id)
		cp = *tk.cred
		resolvedEmail = tk.resolvedEmail
	}
	m.oauthFlowMu.Unlock()
	stopOAuthFlows(expired)
	if !ok {
		return nil, "", errors.New("OAuth2 授权票据已过期或不存在，请重新点击授权登录")
	}
	return &cp, resolvedEmail, nil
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
	existingTransport := ""
	proxyMode := strings.TrimSpace(in.ProxyMode)
	customProxy := strings.TrimSpace(in.CustomProxy)
	email := strings.ToLower(strings.TrimSpace(in.Email))
	if in.AccountID > 0 {
		if acc, err := m.store.GetAccount(in.AccountID); err == nil {
			existingTransport = acc.PreferredTransport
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

	var validatedRedirectURI string
	if mode == "pkce" {
		validatedRedirectURI, err = validateOutlookRedirectURI(in.RedirectURI)
		if err != nil {
			return OutlookAuthFlowSnapshot{}, err
		}
	}

	includeSMTP := !config.IsLite
	if in.IncludeSMTP != nil {
		includeSMTP = *in.IncludeSMTP && !config.IsLite
	}
	preferredTransport := strings.TrimSpace(in.PreferredTransport)
	if preferredTransport == "" {
		preferredTransport = existingTransport
	}
	scope := OutlookOAuthScopesForTransport(includeSMTP, preferredTransport)

	flowID, err := randomBase64URL(18)
	if err != nil {
		return OutlookAuthFlowSnapshot{}, err
	}
	now := time.Now().UTC()
	fl := &outlookOAuthFlow{
		id:           flowID,
		provider:     "microsoft",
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
	}

	if mode == "pkce" {
		verifier := oauth2.GenerateVerifier()
		state, sErr := randomBase64URL(24)
		if sErr != nil {
			return OutlookAuthFlowSnapshot{}, sErr
		}
		flowCtx, flowCancel := context.WithTimeout(m.ctx, oauthFlowTTL)
		fl.cancel = flowCancel
		fl.codeVerifier = verifier
		fl.state = state

		redirectURI := validatedRedirectURI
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
			// 先尽力同端口绑定 IPv6 回环 [::1] 并完成字段赋值，再并发启动 Serve，避免回调提前触发 fl.stop() 引发竞态或端口残留
			var lnV6 net.Listener
			if v6, v6Err := net.Listen("tcp6", fmt.Sprintf("[::1]:%d", port)); v6Err == nil {
				lnV6 = v6
				fl.callbackListenerV6 = lnV6
			}
			obs.Go(nil, "oauth_local_callback_serve", func() {
				_ = srv.Serve(ln)
			})
			if lnV6 != nil {
				obs.Go(nil, "oauth_local_callback_serve_v6", func() {
					_ = srv.Serve(lnV6)
				})
			}
			obs.Go(nil, "oauth_flow_cancel_watch", func() {
				<-flowCtx.Done()
				fl.stop()
			})
		}
		fl.redirectURI = redirectURI

		oauthConf := &oauth2.Config{
			ClientID:     clientID,
			ClientSecret: clientSecret,
			RedirectURL:  redirectURI,
			Endpoint:     buildOutlookEndpoint(normTenant),
			Scopes:       strings.Fields(scope),
		}
		authOpts := []oauth2.AuthCodeOption{
			oauth2.S256ChallengeOption(verifier),
			oauth2.SetAuthURLParam("response_mode", "query"),
			oauth2.SetAuthURLParam("prompt", "select_account"),
		}
		if email != "" {
			authOpts = append(authOpts, oauth2.SetAuthURLParam("login_hint", email))
		}
		fl.authURL = oauthConf.AuthCodeURL(state, authOpts...)
	} else {
		// Device Code Flow（适用于 Docker / NAS / 无本地浏览器场景）
		oauthConf := &oauth2.Config{
			ClientID:     clientID,
			ClientSecret: clientSecret,
			Endpoint:     buildOutlookEndpoint(normTenant),
			Scopes:       strings.Fields(scope),
		}
		dcCtx := oauth2ContextWithHTTPClient(ctx, httpCli, "")
		da, dErr := oauthConf.DeviceAuth(dcCtx)
		if dErr != nil {
			return OutlookAuthFlowSnapshot{}, wrapOAuth2RequestError(dErr, "申请 Microsoft 设备登录码失败")
		}
		if da == nil || strings.TrimSpace(da.DeviceCode) == "" || strings.TrimSpace(da.UserCode) == "" {
			return OutlookAuthFlowSnapshot{}, errors.New("Microsoft 设备码端点返回数据异常")
		}
		if da.Interval <= 0 {
			da.Interval = 5
		}
		deviceTTL := time.Until(da.Expiry)
		if da.Expiry.IsZero() || deviceTTL <= 0 {
			deviceTTL = 600 * time.Second
		}
		if deviceTTL > oauthMaxDeviceFlowTTL {
			deviceTTL = oauthMaxDeviceFlowTTL
		}
		expiresIn := int(deviceTTL / time.Second)
		if expiresIn <= 0 {
			expiresIn = 1
		}
		da.Expiry = now.Add(deviceTTL)
		flowCtx, flowCancel := context.WithTimeout(m.ctx, deviceTTL)
		fl.cancel = flowCancel
		fl.userCode = da.UserCode
		fl.verificationURI = da.VerificationURI
		if fl.verificationURI == "" {
			fl.verificationURI = "https://microsoft.com/devicelogin"
		}
		fl.authURL = da.VerificationURIComplete
		fl.expiresIn = expiresIn
		fl.interval = int(da.Interval)
		fl.expiresAt = now.Add(deviceTTL)
		pollDone := make(chan struct{})
		fl.pollDone = pollDone

		obs.Go(nil, "oauth_device_code_poll", func() { m.pollDeviceCodeFlow(flowCtx, flowCancel, fl, pollDone, oauthConf, da, httpCli) })
	}

	m.registerOAuthFlow(fl, now)
	return fl.snapshot(), nil
}

func (m *Manager) registerOAuthFlow(fl *outlookOAuthFlow, now time.Time) {
	m.oauthFlowMu.Lock()
	if m.oauthFlows == nil {
		m.oauthFlows = make(map[string]*outlookOAuthFlow)
	}
	toStop := m.cleanupExpiredOAuthStateLocked(now)

	// 限制同时活跃的 pending Flow 数量上限，超限时淘汰最旧的 pending Flow 并在锁外释放端口/协程
	type pendingEntry struct {
		id        string
		fl        *outlookOAuthFlow
		createdAt time.Time
	}
	var pending []pendingEntry
	for id, existing := range m.oauthFlows {
		existing.mu.Lock()
		isPending := existing.status == "pending"
		createdAt := existing.createdAt
		existing.mu.Unlock()
		if isPending {
			pending = append(pending, pendingEntry{id: id, fl: existing, createdAt: createdAt})
		}
	}
	if len(pending) >= maxPendingOAuthFlows {
		sort.Slice(pending, func(i, j int) bool {
			return pending[i].createdAt.Before(pending[j].createdAt)
		})
		evictCount := len(pending) - (maxPendingOAuthFlows - 1)
		for i := 0; i < evictCount; i++ {
			ent := pending[i]
			ent.fl.mu.Lock()
			if ent.fl.status == "pending" {
				ent.fl.status = "cancelled"
				ent.fl.errMsg = "已超出同时进行的授权会话上限，请使用最新发起的授权"
				ent.fl.state = ""
				ent.fl.codeVerifier = ""
				ent.fl.clientSecret = ""
			}
			ent.fl.mu.Unlock()
			delete(m.oauthFlows, ent.id)
			toStop = append(toStop, ent.fl)
		}
	}
	m.oauthFlows[fl.id] = fl
	m.oauthFlowMu.Unlock()

	stopOAuthFlows(toStop)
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
	isURLOrQuery := strings.Contains(trimmed, "://") || strings.Contains(trimmed, "code=") || strings.Contains(trimmed, "error=")

	if isURLOrQuery {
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
		errText := formatOAuthCallbackError(fl.provider, oauthErrCode, oauthErrDesc)
		alreadyAuth, accepted, expiredNow, failErr := fl.failPKCEFromCallback(isURLOrQuery, state, errText)
		if alreadyAuth {
			return fl.snapshot(), nil
		}
		if expiredNow {
			fl.stop()
		}
		if failErr != nil {
			return fl.snapshot(), failErr
		}
		if accepted {
			fl.stop()
		}
		return fl.snapshot(), errors.New(errText)
	}
	if code == "" {
		return OutlookAuthFlowSnapshot{}, errors.New("回调内容中未包含授权 code 参数")
	}

	params, alreadyAuth, expiredNow, consumeErr := fl.tryConsumePKCE(isURLOrQuery, state)
	if alreadyAuth {
		return fl.snapshot(), nil
	}
	if expiredNow {
		fl.stop()
	}
	if consumeErr != nil {
		return fl.snapshot(), consumeErr
	}

	err := m.exchangeAuthorizationCode(ctx, fl, code, params)
	if err != nil {
		// 若换票仅因本机网络/代理超时未送达微软令牌端点（非 OAuth 协议级 4xx 拒绝），保留 pending 会话供用户开启代理后直接重试同一回调链接
		var oauthErr *OAuthError
		if !errors.As(err, &oauthErr) && fl.restorePKCEAfterTransientError(params) {
			return fl.snapshot(), err
		}
		fl.stop()
		return fl.snapshot(), err
	}
	// 手动回调换票成功后立即关闭本地回调端口并清零敏感字段
	fl.stop()
	return fl.snapshot(), nil
}

func (m *Manager) handleLocalPKCECallbackHTTP(fl *outlookOAuthFlow, w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}
	if !isLoopbackHTTPHost(r.Host) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	if r.URL.Path == "/favicon.ico" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	expectedPath := "/"
	if fl.provider == "google" {
		expectedPath = "/oauth/callback"
	}
	if r.URL.Path != expectedPath {
		http.NotFound(w, r)
		return
	}

	q := r.URL.Query()
	state := strings.TrimSpace(q.Get("state"))

	providerLabel := oauthProviderShortLabel(fl.provider)
	if errCode := strings.TrimSpace(q.Get("error")); errCode != "" {
		errText := formatOAuthCallbackError(fl.provider, errCode, strings.TrimSpace(q.Get("error_description")))
		alreadyAuth, accepted, expiredNow, failErr := fl.failPKCEFromCallback(true, state, errText)
		if alreadyAuth {
			snap := fl.snapshot()
			msg := fmt.Sprintf("已完成 %s OAuth2 授权，请关闭此页面返回 MailLite 完成接入。", providerLabel)
			if snap.ResolvedEmail != "" {
				msg = fmt.Sprintf("账号 %s 已授权成功，MailLite 正在自动同步接入，请关闭此页面返回应用。", snap.ResolvedEmail)
			}
			writeOAuthResultHTML(w, http.StatusOK, true, "MailLite 授权成功", msg)
			return
		}
		if failErr != nil {
			writeOAuthResultHTML(w, http.StatusBadRequest, false, "授权状态校验失败", failErr.Error())
			if expiredNow {
				m.notifyOAuthFlowUpdated(fl.id, "failed")
				obs.Go(nil, "oauth_flow_stop", func() { fl.stop() })
			}
			return
		}
		writeOAuthResultHTML(w, http.StatusBadRequest, false, "Microsoft 授权未完成", errText)
		if accepted {
			m.notifyOAuthFlowUpdated(fl.id, "failed")
			obs.Go(nil, "oauth_flow_stop", func() { fl.stop() })
		}
		return
	}

	code := strings.TrimSpace(q.Get("code"))
	if code == "" {
		writeOAuthResultHTML(w, http.StatusBadRequest, false, "未收到授权码", "回调参数缺少 code，请回到 MailLite 重试。")
		return
	}

	params, alreadyAuth, expiredNow, consumeErr := fl.tryConsumePKCE(true, state)
	if alreadyAuth {
		snap := fl.snapshot()
		msg := fmt.Sprintf("已完成 %s OAuth2 授权，请关闭此页面返回 MailLite 完成接入。", providerLabel)
		if snap.ResolvedEmail != "" {
			msg = fmt.Sprintf("账号 %s 已授权成功，MailLite 正在自动同步接入，请关闭此页面返回应用。", snap.ResolvedEmail)
		}
		writeOAuthResultHTML(w, http.StatusOK, true, "MailLite 授权成功", msg)
		return
	}
	if consumeErr != nil {
		writeOAuthResultHTML(w, http.StatusBadRequest, false, "授权状态校验失败", consumeErr.Error())
		if expiredNow {
			m.notifyOAuthFlowUpdated(fl.id, "failed")
			obs.Go(nil, "oauth_flow_stop", func() { fl.stop() })
		}
		return
	}

	// 使用独立超时上下文换票，避免用户手快提前关闭浏览器标签导致 r.Context() 被取消而中断授权落盘
	exchangeCtx, exchangeCancel := context.WithTimeout(m.ctx, 25*time.Second)
	defer exchangeCancel()
	if err := m.exchangeAuthorizationCode(exchangeCtx, fl, code, params); err != nil {
		writeOAuthResultHTML(w, http.StatusBadGateway, false, "换取访问令牌失败", err.Error())
		obs.Go(nil, "oauth_flow_stop", func() { fl.stop() })
		return
	}
	snap := fl.snapshot()
	msg := fmt.Sprintf("已完成 %s OAuth2 授权，请关闭此页面返回 MailLite 补充邮箱并保存。", providerLabel)
	if snap.ResolvedEmail != "" {
		msg = fmt.Sprintf("账号 %s 已授权成功，MailLite 正在自动同步接入，请关闭此页面返回应用。", snap.ResolvedEmail)
	}
	writeOAuthResultHTML(w, http.StatusOK, true, "MailLite 授权成功", msg)
	obs.Go(nil, "oauth_flow_stop", func() { fl.stop() })
}

func (f *outlookOAuthFlow) restorePKCEAfterTransientError(params pkceExchangeParams) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode != "pkce" || time.Now().UTC().After(f.expiresAt) {
		return false
	}
	if f.status != "failed" && f.status != "exchanging" {
		return false
	}
	f.status = "pending"
	f.errMsg = ""
	f.state = params.state
	f.codeVerifier = params.codeVerifier
	f.clientSecret = params.clientSecret
	return true
}

func (m *Manager) exchangeAuthorizationCode(ctx context.Context, fl *outlookOAuthFlow, code string, params pkceExchangeParams) error {
	if fl.provider == "google" {
		return m.exchangeGoogleAuthorizationCode(ctx, fl, code, params)
	}
	markFailed := func(err error) error {
		fl.mu.Lock()
		if fl.status == "exchanging" || fl.status == "pending" {
			fl.status = "failed"
			fl.errMsg = err.Error()
		}
		fl.mu.Unlock()
		m.notifyOAuthFlowUpdated(fl.id, "failed")
		return err
	}

	httpCli, _, err := newOAuthHTTPClient(params.proxyMode, params.customProxy, params.globalProxy, 20*time.Second)
	if err != nil {
		return markFailed(err)
	}

	conf := &oauth2.Config{
		ClientID:     params.clientID,
		ClientSecret: params.clientSecret,
		RedirectURL:  params.redirectURI,
		Endpoint:     buildOutlookEndpoint(params.tenant),
		Scopes:       strings.Fields(params.scope),
	}
	ctx2 := oauth2ContextWithHTTPClient(ctx, httpCli, "")
	tk, err := conf.Exchange(ctx2, code, oauth2.VerifierOption(params.codeVerifier))
	if err != nil {
		return markFailed(wrapOAuth2Error(err))
	}
	tokResp := outlookTokenResponseFromOAuth2(tk)
	return m.finalizeFlowWithTokenResponse(ctx, httpCli, fl, params.clientID, params.clientSecret, params.tenant, params.scope, tokResp)
}

func (m *Manager) pollDeviceCodeFlow(ctx context.Context, cancel context.CancelFunc, fl *outlookOAuthFlow, pollDone chan struct{}, conf *oauth2.Config, da *oauth2.DeviceAuthResponse, httpCli *http.Client) {
	if pollDone != nil {
		defer close(pollDone)
	}
	if cancel != nil {
		defer cancel()
	}
	failPending := func(message string) {
		fl.mu.Lock()
		if fl.status == "pending" {
			fl.status = "failed"
			fl.errMsg = message
		}
		fl.clientSecret = ""
		fl.mu.Unlock()
		m.notifyOAuthFlowUpdated(fl.id, "failed")
	}
	transientRetryWait := time.Duration(da.Interval) * time.Second
	if transientRetryWait <= 0 || transientRetryWait > 2*time.Second {
		transientRetryWait = 2 * time.Second
	}
	ctx2 := oauth2ContextWithHTTPClient(ctx, httpCli, "")
	for {
		fl.mu.Lock()
		status := fl.status
		fl.mu.Unlock()
		if status != "pending" {
			return
		}
		tk, err := conf.DeviceAccessToken(ctx2, da)
		if err == nil {
			if tk == nil || strings.TrimSpace(tk.AccessToken) == "" {
				failPending("Microsoft 设备码授权未返回有效 access_token")
				return
			}
			fl.mu.Lock()
			clientID := fl.clientID
			clientSecret := fl.clientSecret
			tenant := fl.tenant
			flowScope := fl.scope
			fl.mu.Unlock()
			tokResp := outlookTokenResponseFromOAuth2(tk)
			_ = m.finalizeFlowWithTokenResponse(ctx, httpCli, fl, clientID, clientSecret, tenant, flowScope, tokResp)
			return
		}
		if ctx.Err() != nil {
			failPending("设备码授权超时或已取消，请重新发起登录")
			return
		}
		var re *oauth2.RetrieveError
		if errors.As(err, &re) {
			wrapped := wrapOAuth2Error(err)
			var oauthErr *OAuthError
			if errors.As(wrapped, &oauthErr) {
				switch strings.ToLower(oauthErr.Code) {
				case "authorization_pending", "slow_down":
					// DeviceAccessToken 内部已处理 pending/slow_down，这里仅兜底继续等待
					continue
				default:
					failPending(oauthErr.Error())
					return
				}
			}
			failPending(wrapped.Error())
			return
		}
		// 短暂网络波动允许继续轮询直至上下文过期
		select {
		case <-ctx.Done():
			failPending("设备码授权超时或已取消，请重新发起登录")
			return
		case <-time.After(transientRetryWait):
		}
	}
}

func (m *Manager) finalizeFlowWithTokenResponse(ctx context.Context, httpCli *http.Client, fl *outlookOAuthFlow, clientID, clientSecret, tenant, flowScope string, tokResp *outlookTokenResponse) error {
	if strings.TrimSpace(tokResp.RefreshToken) == "" {
		err := errors.New("Microsoft 未返回 refresh_token，请确认已勾选 offline_access 权限后重试")
		fl.mu.Lock()
		if fl.status == "pending" || fl.status == "exchanging" {
			fl.status = "failed"
			fl.errMsg = err.Error()
		}
		fl.clientSecret = ""
		fl.mu.Unlock()
		m.notifyOAuthFlowUpdated(fl.id, "failed")
		return err
	}

	now := time.Now().UTC()
	expiresIn := tokResp.ExpiresIn
	if expiresIn <= 0 {
		expiresIn = 3600
	}
	exp := now.Add(time.Duration(expiresIn) * time.Second)
	resolvedEmail := extractEmailFromTokens(tokResp.IDToken, tokResp.AccessToken)

	scope := strings.TrimSpace(tokResp.Scope)
	if scope == "" {
		scope = flowScope
	}
	cred := &store.OAuthCredentials{
		Provider:     "microsoft",
		ClientID:     clientID,
		ClientSecret: clientSecret,
		Tenant:       tenant,
		RefreshToken: strings.TrimSpace(tokResp.RefreshToken),
		AccessToken:  strings.TrimSpace(tokResp.AccessToken),
		TokenType:    strings.TrimSpace(tokResp.TokenType),
		Scope:        scope,
		ExpiresAt:    exp,
		UpdatedAt:    now,
	}

	// 若首次换票因附带 OIDC 作用域（openid/email/profile）被微软签出 Graph 受众或缺 IMAP 权限的访问令牌，
	// 立即利用刚获取的 RefreshToken 按纯净邮件协议作用域补换一次真正可用于 Outlook IMAP/SMTP 的 AccessToken。
	if strings.Contains(strings.ToLower(flowScope), "graph.microsoft.com") {
		// 显式 Graph 传输授权：Graph 与 Outlook IMAP 受众互斥，只固化 Graph 受众令牌，绝不按 IMAP/SMTP 作用域补换
		graphScope := strings.TrimSpace(cred.Scope)
		if !strings.Contains(strings.ToLower(graphScope), "graph.microsoft.com") {
			graphScope = strings.TrimSpace(flowScope)
		}
		tokenHasGraphScope := strings.Contains(strings.ToLower(strings.TrimSpace(cred.Scope)), "graph.microsoft.com")
		if tokenHasGraphScope {
			cred.GraphAccessToken = strings.TrimSpace(cred.AccessToken)
			cred.GraphScope = graphScope
			cred.GraphExpiresAt = exp
		} else if httpCli != nil {
			refreshed, rErr := refreshMicrosoftGraphCredentialsWithClient(ctx, httpCli, cred, clientID, tenant)
			if rErr != nil {
				fl.mu.Lock()
				if fl.status == "pending" || fl.status == "exchanging" {
					fl.status = "failed"
					fl.errMsg = rErr.Error()
				}
				fl.clientSecret = ""
				fl.mu.Unlock()
				m.notifyOAuthFlowUpdated(fl.id, "failed")
				return rErr
			}
			if refreshed != nil {
				cred = refreshed
				graphScope = strings.TrimSpace(refreshed.GraphScope)
				if !refreshed.GraphExpiresAt.IsZero() {
					exp = refreshed.GraphExpiresAt
				}
				// 仅 Graph 作用域账号：标准字段也同步为 Graph 令牌，保证票据保存到账号时元数据与有效期正确
				cred.AccessToken = strings.TrimSpace(refreshed.GraphAccessToken)
				cred.Scope = graphScope
				cred.ExpiresAt = exp
				scope = graphScope
				if resolvedEmail == "" {
					resolvedEmail = extractEmailFromTokens("", cred.AccessToken)
				}
			}
		}
	} else if httpCli != nil && !isTokenSuitableForOutlookIMAP(cred.AccessToken, cred.Scope) {
		mailCred := *cred
		mailCred.Scope = stripOIDCScopes(flowScope)
		refreshed, rErr := refreshOutlookCredentialsWithClient(ctx, httpCli, &mailCred, clientID, tenant)
		if rErr != nil {
			fl.mu.Lock()
			if fl.status == "pending" || fl.status == "exchanging" {
				fl.status = "failed"
				fl.errMsg = rErr.Error()
			}
			fl.clientSecret = ""
			fl.mu.Unlock()
			m.notifyOAuthFlowUpdated(fl.id, "failed")
			return rErr
		}
		if refreshed != nil {
			cred = refreshed
			if !refreshed.ExpiresAt.IsZero() {
				exp = refreshed.ExpiresAt
			}
			if strings.TrimSpace(refreshed.Scope) != "" {
				scope = strings.TrimSpace(refreshed.Scope)
			}
			if resolvedEmail == "" {
				resolvedEmail = extractEmailFromTokens("", refreshed.AccessToken)
			}
		}
	}

	ticketID, err := m.storeOAuthTicket(cred, resolvedEmail)
	if err != nil {
		fl.mu.Lock()
		if fl.status == "pending" || fl.status == "exchanging" {
			fl.status = "failed"
			fl.errMsg = err.Error()
		}
		fl.clientSecret = ""
		fl.mu.Unlock()
		m.notifyOAuthFlowUpdated(fl.id, "failed")
		return err
	}

	fl.mu.Lock()
	if fl.status != "pending" && fl.status != "exchanging" {
		// 已被取消或已完成，不覆盖既有状态，并回收多余票据
		alreadyAuth := fl.status == "authorized"
		fl.mu.Unlock()
		m.deleteOAuthTicket(ticketID)
		if alreadyAuth {
			return nil
		}
		return errors.New("授权会话已结束，请重新发起登录")
	}
	fl.status = "authorized"
	fl.oauthTicket = ticketID
	fl.resolvedEmail = resolvedEmail
	fl.tokenExpiresAt = &exp
	fl.scope = scope
	fl.errMsg = ""
	fl.state = ""
	fl.codeVerifier = ""
	fl.clientSecret = ""
	fl.mu.Unlock()
	m.notifyOAuthFlowUpdated(fl.id, "authorized")
	return nil
}

func oauthProviderShortLabel(provider string) string {
	if strings.EqualFold(strings.TrimSpace(provider), "google") {
		return "Google"
	}
	return "Microsoft"
}

func formatOAuthCallbackError(provider, errCode, errDesc string) string {
	if strings.EqualFold(strings.TrimSpace(provider), "google") {
		lowerDesc := strings.ToLower(errDesc)
		switch {
		case strings.EqualFold(errCode, "access_denied"):
			return "您已取消或拒绝本次 Google 授权请求。"
		case strings.Contains(lowerDesc, "redirect_uri_mismatch"):
			return "Google 回调地址不匹配 (redirect_uri_mismatch)：请在 GCP OAuth 客户端（桌面应用类型）中允许 http://127.0.0.1 回环回调。"
		case errDesc != "":
			return fmt.Sprintf("Google 授权失败 (%s): %s", errCode, errDesc)
		default:
			return fmt.Sprintf("Google 授权失败: %s", errCode)
		}
	}
	return formatAuthorizationCallbackError(errCode, errDesc)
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
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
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
