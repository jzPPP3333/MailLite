package mail

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/google"

	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

// ScopeGmailFull 为 Gmail IMAP/SMTP XOAUTH2 所需的完整邮箱访问作用域
const ScopeGmailFull = "https://mail.google.com/"

// googleOAuthBaseURL 供单测覆盖 Google OAuth2 端点地址；为空时使用 google.Endpoint 官方地址
var (
	googleOAuthBaseURL   = ""
	googleOAuthBaseURLMu sync.RWMutex
)

// SetGoogleOAuthBaseURLForTest 仅用于自动化测试覆盖 Google OAuth 端点地址，返回恢复函数
func SetGoogleOAuthBaseURLForTest(base string) func() {
	googleOAuthBaseURLMu.Lock()
	prev := googleOAuthBaseURL
	googleOAuthBaseURL = strings.TrimSpace(base)
	googleOAuthBaseURLMu.Unlock()
	return func() {
		googleOAuthBaseURLMu.Lock()
		googleOAuthBaseURL = prev
		googleOAuthBaseURLMu.Unlock()
	}
}

// DefaultGoogleScopes 返回 Google Desktop OAuth2 默认作用域列表（含 Gmail 完整权限与 OIDC 邮箱声明）
func DefaultGoogleScopes() []string {
	return []string{
		ScopeGmailFull,
		"openid",
		"email",
		"profile",
	}
}

func googleOAuthEndpoint() oauth2.Endpoint {
	googleOAuthBaseURLMu.RLock()
	rawBase := googleOAuthBaseURL
	googleOAuthBaseURLMu.RUnlock()
	base := strings.TrimRight(strings.TrimSpace(rawBase), "/")
	if base == "" {
		return google.Endpoint
	}
	ep := google.Endpoint
	authPath := "/o/oauth2/auth"
	tokenPath := "/token"
	devicePath := "/device/code"
	if u, err := url.Parse(ep.AuthURL); err == nil && u.Path != "" {
		authPath = u.Path
	}
	if u, err := url.Parse(ep.TokenURL); err == nil && u.Path != "" {
		tokenPath = u.Path
	}
	if u, err := url.Parse(ep.DeviceAuthURL); err == nil && u.Path != "" {
		devicePath = u.Path
	}
	return oauth2.Endpoint{
		AuthURL:       base + authPath,
		TokenURL:      base + tokenPath,
		DeviceAuthURL: base + devicePath,
		AuthStyle:     oauth2.AuthStyleInParams,
	}
}

func newGoogleOAuth2Config(clientID, clientSecret, redirectURI string, scopes []string) *oauth2.Config {
	return &oauth2.Config{
		ClientID:     strings.TrimSpace(clientID),
		ClientSecret: strings.TrimSpace(clientSecret),
		RedirectURL:  strings.TrimSpace(redirectURI),
		Endpoint:     googleOAuthEndpoint(),
		Scopes:       scopes,
	}
}

// IsGoogleClientID 判断字符串是否为 Google OAuth Desktop Client ID（*.apps.googleusercontent.com）
func IsGoogleClientID(raw string) bool {
	return strings.HasSuffix(strings.ToLower(strings.TrimSpace(raw)), ".apps.googleusercontent.com")
}

// IsGoogleClientSecret 判断字符串是否为 Google OAuth Client Secret（GOCSPX- 前缀）
func IsGoogleClientSecret(raw string) bool {
	return strings.HasPrefix(strings.TrimSpace(raw), "GOCSPX-")
}

// IsGoogleRefreshToken 判断字符串是否为 Google OAuth Refresh Token（1// 前缀）
func IsGoogleRefreshToken(raw string) bool {
	return strings.HasPrefix(strings.TrimSpace(raw), "1//")
}

func isGoogleOAuthCredential(provider, clientID, clientSecret, refreshToken string) bool {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "google", "gmail":
		return true
	}
	return IsGoogleClientID(clientID) || IsGoogleRefreshToken(refreshToken) || IsGoogleClientSecret(clientSecret)
}

func resolveOAuthCredentialProvider(providerHint string, acc *store.Account, cred *store.OAuthCredentials) string {
	switch strings.ToLower(strings.TrimSpace(providerHint)) {
	case "google", "gmail":
		return "google"
	}
	if cred != nil {
		if isGoogleOAuthCredential(cred.Provider, cred.ClientID, cred.ClientSecret, cred.RefreshToken) {
			return "google"
		}
	}
	if acc != nil {
		switch strings.ToLower(strings.TrimSpace(acc.OAuthProvider)) {
		case "google", "gmail":
			return "google"
		}
	}
	return "microsoft"
}

func isAccessTokenSuitableForProvider(provider, accessToken, grantedScope string) bool {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "google", "graph":
		return strings.TrimSpace(accessToken) != ""
	}
	return isTokenSuitableForOutlookIMAP(accessToken, grantedScope)
}

func missingGoogleClientIDError() error {
	return errors.New("请先填写 Google OAuth Client ID（形如 xxxx.apps.googleusercontent.com，可在 GCP Console 的 OAuth 2.0 客户端 ID 中获取）")
}

func missingGoogleClientSecretError() error {
	return errors.New("缺少 Google OAuth Client Secret：Google Desktop OAuth2 换票与刷新必须提供自建 GCP 应用的 Client Secret（通常以 GOCSPX- 开头），请在 Google OAuth 面板或系统设置中填写，或改用 16 位应用专用密码")
}

func resolveGoogleClientCredentials(inClientID, inClientSecret string, existingCred *store.OAuthCredentials, settings store.SystemSettings) (string, string, error) {
	clientID := strings.TrimSpace(inClientID)
	if clientID == "" && existingCred != nil {
		clientID = strings.TrimSpace(existingCred.ClientID)
		// 编辑账号时若未显式填写新 Client ID，沿用账号原 Client Secret 优先于系统默认值
	}
	if clientID == "" {
		clientID = strings.TrimSpace(settings.GoogleClientID)
	}
	if clientID == "" {
		return "", "", missingGoogleClientIDError()
	}

	clientSecret := strings.TrimSpace(inClientSecret)
	if clientSecret == "" && existingCred != nil && strings.TrimSpace(existingCred.ClientSecret) != "" {
		if strings.TrimSpace(existingCred.ClientID) == "" || strings.TrimSpace(existingCred.ClientID) == clientID {
			clientSecret = strings.TrimSpace(existingCred.ClientSecret)
		}
	}
	if clientSecret == "" {
		clientSecret = strings.TrimSpace(settings.GoogleClientSecret)
	}
	if clientSecret == "" {
		return "", "", missingGoogleClientSecretError()
	}
	return clientID, clientSecret, nil
}

func googleScopesForCredential(raw string) []string {
	fields := strings.Fields(strings.TrimSpace(raw))
	if len(fields) == 0 {
		return DefaultGoogleScopes()
	}
	hasGmail := false
	for _, f := range fields {
		if strings.EqualFold(f, ScopeGmailFull) || strings.Contains(strings.ToLower(f), "mail.google.com") {
			hasGmail = true
			break
		}
	}
	if !hasGmail {
		fields = append([]string{ScopeGmailFull}, fields...)
	}
	return fields
}

func refreshGoogleCredentialsWithClient(
	ctx context.Context,
	httpCli *http.Client,
	cred *store.OAuthCredentials,
	clientID string,
	clientSecret string,
) (*store.OAuthCredentials, error) {
	if cred == nil || strings.TrimSpace(cred.RefreshToken) == "" {
		return nil, &OAuthError{
			Code:           "missing_refresh_token",
			Description:    "缺少有效的 Google OAuth2 Refresh Token，请重新授权登录",
			ReauthRequired: true,
		}
	}
	cid := strings.TrimSpace(clientID)
	if cid == "" {
		cid = strings.TrimSpace(cred.ClientID)
	}
	if cid == "" {
		return nil, missingGoogleClientIDError()
	}
	secret := strings.TrimSpace(clientSecret)
	if secret == "" {
		secret = strings.TrimSpace(cred.ClientSecret)
	}
	if secret == "" {
		return nil, missingGoogleClientSecretError()
	}

	scopes := googleScopesForCredential(cred.Scope)
	scopeStr := strings.Join(scopes, " ")
	conf := newGoogleOAuth2Config(cid, secret, "", scopes)
	// Google refresh_token 端点只接受原授权范围内已授予的 scope；cred.Scope 为空（如外部导入仅含 Gmail 权限的令牌）时
	// 严禁补齐 openid email profile 等未授权 scope，否则会直接返回 400 invalid_scope
	refreshScope := strings.Join(strings.Fields(strings.TrimSpace(cred.Scope)), " ")
	ctx2 := oauth2ContextWithHTTPClient(ctx, httpCli, refreshScope)
	tk, rErr := conf.TokenSource(ctx2, &oauth2.Token{
		RefreshToken: strings.TrimSpace(cred.RefreshToken),
	}).Token()
	if rErr != nil {
		return nil, wrapOAuth2Error(rErr)
	}
	if tk == nil || strings.TrimSpace(tk.AccessToken) == "" {
		return nil, errors.New("Google OAuth2 刷新未返回有效 access_token")
	}

	now := time.Now().UTC()
	next := *cred
	next.Provider = "google"
	next.ClientID = cid
	next.ClientSecret = secret
	next.AccessToken = strings.TrimSpace(tk.AccessToken)
	if nextRT := strings.TrimSpace(tk.RefreshToken); nextRT != "" {
		next.RefreshToken = nextRT
	}
	if strings.TrimSpace(tk.TokenType) != "" {
		next.TokenType = strings.TrimSpace(tk.TokenType)
	} else if next.TokenType == "" {
		next.TokenType = "Bearer"
	}
	if sc := oauth2TokenExtraString(tk, "scope"); sc != "" {
		next.Scope = sc
	} else {
		next.Scope = scopeStr
	}
	next.ExpiresAt = oauth2TokenExpiresAt(tk)
	next.UpdatedAt = now
	return &next, nil
}

// StartGoogleAuthInput 启动交互式 Google Desktop OAuth2 授权请求
type StartGoogleAuthInput struct {
	AccountID    int64  `json:"account_id,omitempty"`
	Email        string `json:"email,omitempty"`
	ClientID     string `json:"client_id,omitempty"`
	ClientSecret string `json:"client_secret,omitempty"`
	RedirectURI  string `json:"redirect_uri,omitempty"`
	ProxyMode    string `json:"proxy_mode,omitempty"`
	CustomProxy  string `json:"custom_proxy,omitempty"`
}

// OAuthFlowSnapshot 为通用 OAuth2 授权流脱敏快照别名
type OAuthFlowSnapshot = OutlookAuthFlowSnapshot

func validateGoogleLoopbackRedirectURI(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	if strings.ContainsAny(s, " \t\r\n") {
		return "", fmt.Errorf("无效的 redirect_uri %q：不能包含空白字符", raw)
	}
	u, err := url.Parse(s)
	if err != nil || u.Opaque != "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("不支持的 Google redirect_uri %q（仅允许 http://127.0.0.1:<port>/oauth/callback 回环地址）", raw)
	}
	if !strings.EqualFold(u.Scheme, "http") {
		return "", fmt.Errorf("不支持的 Google redirect_uri %q（仅允许 http 回环地址）", raw)
	}
	host := strings.ToLower(u.Hostname())
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return "", fmt.Errorf("不支持的 Google redirect_uri %q（仅允许 127.0.0.1 / localhost / [::1]）", raw)
	}
	if p := u.Port(); p != "" {
		n, pErr := strconv.Atoi(p)
		if pErr != nil || n < 1 || n > 65535 {
			return "", fmt.Errorf("Google redirect_uri 端口号无效: %q", raw)
		}
	}
	if u.Path == "" || u.Path == "/" {
		return "", fmt.Errorf("Google redirect_uri 需包含回调路径（默认 /oauth/callback）: %q", raw)
	}
	return s, nil
}

// StartGoogleOAuthFlow 启动 Google Desktop OAuth2 授权流程（PKCE + 本地回环 http://127.0.0.1:<port>/oauth/callback）
func (m *Manager) StartGoogleOAuthFlow(ctx context.Context, in StartGoogleAuthInput) (*OAuthFlowSnapshot, error) {
	_ = ctx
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

	clientID, clientSecret, err := resolveGoogleClientCredentials(in.ClientID, in.ClientSecret, existingCred, settings)
	if err != nil {
		return nil, err
	}
	if _, _, err := newOAuthHTTPClient(proxyMode, customProxy, settings.GlobalProxy, 20*time.Second); err != nil {
		return nil, err
	}
	validatedRedirectURI, err := validateGoogleLoopbackRedirectURI(in.RedirectURI)
	if err != nil {
		return nil, err
	}

	flowID, err := randomBase64URL(18)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	scopes := DefaultGoogleScopes()
	scope := strings.Join(scopes, " ")
	fl := &outlookOAuthFlow{
		id:           flowID,
		provider:     "google",
		mode:         "pkce",
		status:       "pending",
		clientID:     clientID,
		clientSecret: clientSecret,
		tenant:       "",
		scope:        scope,
		proxyMode:    proxyMode,
		customProxy:  customProxy,
		globalProxy:  settings.GlobalProxy,
		createdAt:    now,
		expiresAt:    now.Add(oauthFlowTTL),
	}

	verifier := oauth2.GenerateVerifier()
	state, sErr := randomBase64URL(24)
	if sErr != nil {
		return nil, sErr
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
			return nil, fmt.Errorf("启动本地 Google OAuth2 回调监听失败: %w", lErr)
		}
		port := ln.Addr().(*net.TCPAddr).Port
		redirectURI = fmt.Sprintf("http://127.0.0.1:%d/oauth/callback", port)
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
		obs.Go(nil, "google_oauth_callback_serve", func() {
			_ = srv.Serve(ln)
		})
		obs.Go(nil, "google_oauth_flow_cancel_watch", func() {
			<-flowCtx.Done()
			fl.stop()
		})
	}
	fl.redirectURI = redirectURI

	conf := newGoogleOAuth2Config(clientID, clientSecret, redirectURI, scopes)
	authOpts := []oauth2.AuthCodeOption{
		oauth2.S256ChallengeOption(verifier),
		oauth2.AccessTypeOffline,
		oauth2.ApprovalForce,
	}
	if email != "" {
		authOpts = append(authOpts, oauth2.SetAuthURLParam("login_hint", email))
	}
	fl.authURL = conf.AuthCodeURL(state, authOpts...)

	m.registerOAuthFlow(fl, now)
	snap := fl.snapshot()
	return &snap, nil
}

// GetGoogleOAuthFlow 查询指定 Google 授权流的最新进度
func (m *Manager) GetGoogleOAuthFlow(flowID string) (OAuthFlowSnapshot, error) {
	m.oauthFlowMu.Lock()
	fl, ok := m.oauthFlows[strings.TrimSpace(flowID)]
	m.oauthFlowMu.Unlock()
	if !ok {
		return OAuthFlowSnapshot{}, errors.New("授权会话不存在或已过期")
	}
	if fl.provider != "google" {
		return OAuthFlowSnapshot{}, errors.New("指定会话不是 Google 授权会话")
	}
	return fl.snapshot(), nil
}

// CancelGoogleOAuthFlow 主动取消进行中的 Google 授权流并释放端口
func (m *Manager) CancelGoogleOAuthFlow(flowID string) {
	m.oauthFlowMu.Lock()
	fl, ok := m.oauthFlows[strings.TrimSpace(flowID)]
	m.oauthFlowMu.Unlock()
	if !ok || fl.provider != "google" {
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

// CompleteGoogleAuthCodeCallback 支持手动粘贴浏览器回调 URL 或授权 code 完成 Google PKCE 换票
func (m *Manager) CompleteGoogleAuthCodeCallback(ctx context.Context, flowID, rawURLOrCode string) (OAuthFlowSnapshot, error) {
	m.oauthFlowMu.Lock()
	fl, ok := m.oauthFlows[strings.TrimSpace(flowID)]
	m.oauthFlowMu.Unlock()
	if !ok {
		return OAuthFlowSnapshot{}, errors.New("授权会话不存在或已过期")
	}
	if fl.provider != "google" {
		return OAuthFlowSnapshot{}, errors.New("指定会话不是 Google 授权会话")
	}
	trimmed := strings.TrimSpace(rawURLOrCode)
	if trimmed == "" {
		return OAuthFlowSnapshot{}, errors.New("请粘贴浏览器回调地址或授权码")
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
			return OAuthFlowSnapshot{}, fmt.Errorf("无法解析回调链接: %w", err)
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
		errText := formatOAuthCallbackError("google", oauthErrCode, oauthErrDesc)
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
		return OAuthFlowSnapshot{}, errors.New("回调内容中未包含授权 code 参数")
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
	if err := m.exchangeGoogleAuthorizationCode(ctx, fl, code, params); err != nil {
		var oauthErr *OAuthError
		if !errors.As(err, &oauthErr) && fl.restorePKCEAfterTransientError(params) {
			return fl.snapshot(), err
		}
		fl.stop()
		return fl.snapshot(), err
	}
	fl.stop()
	return fl.snapshot(), nil
}

func (m *Manager) exchangeGoogleAuthorizationCode(ctx context.Context, fl *outlookOAuthFlow, code string, params pkceExchangeParams) error {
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
	scopes := strings.Fields(params.scope)
	if len(scopes) == 0 {
		scopes = DefaultGoogleScopes()
	}
	conf := newGoogleOAuth2Config(params.clientID, params.clientSecret, params.redirectURI, scopes)
	ctx2 := oauth2ContextWithHTTPClient(ctx, httpCli, "")
	tk, err := conf.Exchange(ctx2, code, oauth2.VerifierOption(params.codeVerifier))
	if err != nil {
		return markFailed(wrapOAuth2Error(err))
	}
	return m.finalizeGoogleFlowWithToken(fl, params.clientID, params.clientSecret, params.scope, tk)
}

func (m *Manager) finalizeGoogleFlowWithToken(fl *outlookOAuthFlow, clientID, clientSecret, flowScope string, tk *oauth2.Token) error {
	if tk == nil || strings.TrimSpace(tk.AccessToken) == "" {
		err := errors.New("Google 未返回有效的 access_token")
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
	if strings.TrimSpace(tk.RefreshToken) == "" {
		err := errors.New("Google 未返回 refresh_token，请确认已使用 offline 访问类型并同意授权后重试")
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
	exp := oauth2TokenExpiresAt(tk)
	idToken := oauth2TokenExtraString(tk, "id_token")
	resolvedEmail := extractEmailFromTokens(idToken, tk.AccessToken)
	scope := oauth2TokenExtraString(tk, "scope")
	if scope == "" {
		scope = flowScope
	}
	cred := &store.OAuthCredentials{
		Provider:     "google",
		ClientID:     strings.TrimSpace(clientID),
		ClientSecret: strings.TrimSpace(clientSecret),
		RefreshToken: strings.TrimSpace(tk.RefreshToken),
		AccessToken:  strings.TrimSpace(tk.AccessToken),
		TokenType:    tk.Type(),
		Scope:        scope,
		ExpiresAt:    exp,
		UpdatedAt:    now,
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
