package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"golang.org/x/sync/errgroup"
	"golang.org/x/time/rate"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/service"
	"mailbox-hub/internal/store"
)

func (s *Server) handlePresets(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, mail.AllPresets())
}

func (s *Server) handleResolvePreset(w http.ResponseWriter, r *http.Request) {
	email := strings.TrimSpace(r.URL.Query().Get("email"))
	writeJSON(w, http.StatusOK, mail.ResolvePresetWithMX(r.Context(), email))
}

func (s *Server) handleListAccounts(w http.ResponseWriter, _ *http.Request) {
	list, err := s.store.ListAccounts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.Account{}
	}
	if s.manager != nil {
		s.manager.DecorateAccounts(list)
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) prepareAccountOAuthInput(r *http.Request, in *store.AccountInput, existing *store.Account) (string, error) {
	if in == nil {
		return "", nil
	}
	ticketID := strings.TrimSpace(in.OAuthTicket)
	if ticketID != "" {
		if s.manager == nil {
			return "", fmt.Errorf("邮件管理器尚未就绪")
		}
		if _, err := s.manager.ResolveOAuthCredentialsFromInput(r.Context(), in, false); err != nil {
			return "", err
		}
		return ticketID, nil
	}

	if strings.TrimSpace(in.OAuthRefreshToken) != "" {
		if strings.TrimSpace(in.AuthType) == "" {
			in.AuthType = store.AuthTypeOAuth2
		}
		settings, _ := s.store.GetSettings()
		provider := strings.ToLower(strings.TrimSpace(in.OAuthProvider))
		isGoogle := provider == "google" || provider == "gmail" ||
			mail.IsGoogleClientID(in.OAuthClientID) ||
			mail.IsGoogleClientSecret(in.OAuthClientSecret) ||
			mail.IsGoogleRefreshToken(in.OAuthRefreshToken) ||
			((strings.EqualFold(strings.TrimSpace(in.Provider), "gmail") || strings.EqualFold(strings.TrimSpace(in.Provider), "google")) &&
				strings.EqualFold(strings.TrimSpace(in.AuthType), store.AuthTypeOAuth2)) ||
			(existing != nil && strings.TrimSpace(in.OAuthProvider) == "" &&
				(strings.EqualFold(strings.TrimSpace(existing.OAuthProvider), "google") || mail.IsGoogleClientID(existing.OAuthClientID)))
		if isGoogle {
			in.OAuthProvider = "google"
			if strings.TrimSpace(in.OAuthClientID) == "" {
				if existing != nil && strings.TrimSpace(existing.OAuthClientID) != "" {
					in.OAuthClientID = strings.TrimSpace(existing.OAuthClientID)
				} else {
					in.OAuthClientID = strings.TrimSpace(settings.GoogleClientID)
				}
			}
			if strings.TrimSpace(in.OAuthClientSecret) == "" {
				in.OAuthClientSecret = strings.TrimSpace(settings.GoogleClientSecret)
			}
			if strings.TrimSpace(in.OAuthClientID) == "" {
				return "", fmt.Errorf("Google OAuth2 模式需要填写 Google OAuth Client ID（形如 xxxx.apps.googleusercontent.com，可在表单或系统设置中保存）")
			}
			if strings.TrimSpace(in.OAuthClientSecret) == "" {
				return "", fmt.Errorf("缺少 Google OAuth Client Secret：Google Desktop OAuth2 必须提供自建 GCP 应用的 Client Secret（通常以 GOCSPX- 开头），请在 Google OAuth 面板或系统设置中填写，或改用 16 位应用专用密码")
			}
			return "", nil
		}
		if strings.TrimSpace(in.OAuthClientID) == "" {
			if existing != nil && strings.TrimSpace(existing.OAuthClientID) != "" {
				in.OAuthClientID = existing.OAuthClientID
			} else if strings.TrimSpace(settings.OutlookClientID) != "" {
				in.OAuthClientID = settings.OutlookClientID
			} else {
				in.OAuthClientID = mail.DefaultOutlookClientID()
			}
		}
		if strings.TrimSpace(in.OAuthClientID) == "" {
			return "", fmt.Errorf("OAuth2 模式需要填写 Microsoft Entra 应用 Client ID")
		}
		if strings.TrimSpace(in.OAuthTenant) == "" {
			if existing != nil && strings.TrimSpace(existing.OAuthTenant) != "" {
				in.OAuthTenant = existing.OAuthTenant
			} else if strings.TrimSpace(settings.OutlookTenant) != "" {
				in.OAuthTenant = settings.OutlookTenant
			} else {
				in.OAuthTenant = "common"
			}
		}
	}
	return "", nil
}

func (s *Server) rememberDefaultOutlookClientIfEmpty(acc *store.Account) {
	if acc == nil || acc.AuthType != store.AuthTypeOAuth2 || strings.TrimSpace(acc.OAuthClientID) == "" {
		return
	}
	if strings.EqualFold(strings.TrimSpace(acc.OAuthProvider), "google") || mail.IsGoogleClientID(acc.OAuthClientID) {
		return
	}
	// 内置免注册公共兼容 Client ID（Thunderbird）仅用于交互式个人登录兜底，绝不写入系统全局默认设置，
	// 防止污染后续「导入第三方 Refresh Token」模式的 Client ID 匹配与自动展开提醒。
	if mail.IsPublicCompatOutlookClientID(acc.OAuthClientID) {
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		return
	}
	if strings.TrimSpace(cfg.OutlookClientID) != "" {
		return
	}
	cfg.OutlookClientID = strings.TrimSpace(acc.OAuthClientID)
	if strings.TrimSpace(cfg.OutlookTenant) == "" && strings.TrimSpace(acc.OAuthTenant) != "" {
		cfg.OutlookTenant = strings.TrimSpace(acc.OAuthTenant)
	}
	_ = s.store.SaveSettings(cfg)
}

func (s *Server) handleCreateAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "添加邮箱账号") {
		return
	}
	var in store.AccountInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	ticketToConsume, err := s.prepareAccountOAuthInput(r, &in, nil)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	applyPresetDefaults(r.Context(), &in)

	acc, err := s.store.CreateAccount(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if ticketToConsume != "" && s.manager != nil {
		_, _, _ = s.manager.ConsumeOAuthTicket(ticketToConsume)
	}
	s.rememberDefaultOutlookClientIfEmpty(acc)
	if s.manager != nil {
		accID := acc.ID
		obs.Go(nil, "account_reload", func() { s.manager.ReloadAccount(accID) })
	}
	if s.hub != nil {
		s.hub.Broadcast("account_updated", acc)
	}
	writeJSON(w, http.StatusCreated, acc)
}

var reBatchSplit = regexp.MustCompile(`(?:\s*----\s*|\s*\|\s*|\s*,\s*|\t+|\s{2,})`)

func (s *Server) handleBatchImportAccounts(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "批量导入邮箱账号") {
		return
	}
	var req struct {
		Lines             string `json:"lines"`
		InitialFetchLimit int    `json:"initial_fetch_limit"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数格式错误") {
		return
	}
	if req.InitialFetchLimit == 0 {
		req.InitialFetchLimit = 50
	} else if req.InitialFetchLimit < 0 {
		req.InitialFetchLimit = store.FullSyncFetchLimit
	}

	rawLines := strings.Split(req.Lines, "\n")
	validLines := make([]string, 0, len(rawLines))
	for _, rawLine := range rawLines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		validLines = append(validLines, line)
		if len(validLines) > maxBatchImportLines {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("单次批量导入最多支持 %d 行账号，请分批导入", maxBatchImportLines))
			return
		}
	}

	settings, _ := s.store.GetSettings()
	defaultClientID := strings.TrimSpace(settings.OutlookClientID)
	if defaultClientID == "" {
		defaultClientID = mail.DefaultOutlookClientID()
	}
	defaultTenant := strings.TrimSpace(settings.OutlookTenant)
	if defaultTenant == "" {
		defaultTenant = "common"
	}
	defaultGoogleClientID := strings.TrimSpace(settings.GoogleClientID)
	defaultGoogleClientSecret := strings.TrimSpace(settings.GoogleClientSecret)

	type itemFailure struct {
		Line  string `json:"line"`
		Error string `json:"error"`
	}
	var created []store.Account
	var failed []itemFailure

	for _, line := range validLines {
		parsed := parseBatchAccountLine(line)
		if parsed.email == "" || (parsed.secret == "" && parsed.refreshToken == "") {
			failed = append(failed, itemFailure{
				Line:  maskBatchLine(line),
				Error: "无法识别「邮箱 + 密码/授权码」或「邮箱 + RefreshToken + ClientID」格式",
			})
			continue
		}

		in := store.AccountInput{
			Email:             parsed.email,
			Password:          parsed.secret,
			InitialFetchLimit: req.InitialFetchLimit,
		}
		if parsed.isOAuth2 {
			in.AuthType = store.AuthTypeOAuth2
			in.OAuthRefreshToken = parsed.refreshToken
			in.OAuthClientID = parsed.clientID
			isGoogleRow := strings.EqualFold(strings.TrimSpace(parsed.oauthProvider), "google") ||
				mail.IsGoogleClientID(parsed.clientID) ||
				mail.IsGoogleClientSecret(parsed.clientSecret) ||
				mail.IsGoogleRefreshToken(parsed.refreshToken)
			if isGoogleRow {
				in.OAuthProvider = "google"
				in.OAuthClientSecret = parsed.clientSecret
				if in.OAuthClientID == "" {
					in.OAuthClientID = defaultGoogleClientID
				}
				if in.OAuthClientSecret == "" {
					in.OAuthClientSecret = defaultGoogleClientSecret
				}
				if in.OAuthClientID == "" {
					failed = append(failed, itemFailure{
						Line:  parsed.email,
						Error: "Google OAuth2 需要 Client ID（*.apps.googleusercontent.com），请在行内提供或在系统设置中配置 Google Client ID",
					})
					continue
				}
				if in.OAuthClientSecret == "" {
					failed = append(failed, itemFailure{
						Line:  parsed.email,
						Error: "Google OAuth2 需要 Client Secret（GOCSPX-...），请在行内提供或在系统设置中配置 Google Client Secret",
					})
					continue
				}
			} else {
				in.OAuthProvider = "microsoft"
				if in.OAuthClientID == "" {
					in.OAuthClientID = defaultClientID
				}
				if in.OAuthClientID == "" {
					// 2 列无显式 Client ID 的批量导入自动回落至公共兼容 Client ID，避免因全局未设默认而整行失败
					in.OAuthClientID = mail.PublicCompatOutlookClientID
				}
				in.OAuthTenant = defaultTenant
			}
		}
		applyPresetDefaults(r.Context(), &in)

		if parsed.proxySpec != "" {
			switch strings.ToLower(parsed.proxySpec) {
			case "direct":
				in.ProxyMode = "direct"
				in.CustomProxy = ""
			case "auto", "auto_proxy":
				in.ProxyMode = "auto_proxy"
				in.CustomProxy = ""
			default:
				normalizedProxy, pErr := mail.ValidateProxyURL(parsed.proxySpec)
				if pErr != nil || normalizedProxy == "" {
					errText := "无效的自定义代理地址"
					if pErr != nil {
						errText = pErr.Error()
					}
					failed = append(failed, itemFailure{
						Line:  parsed.email,
						Error: errText,
					})
					continue
				}
				in.ProxyMode = "custom"
				in.CustomProxy = normalizedProxy
			}
		}

		acc, err := s.store.CreateAccount(in)
		if err != nil {
			failed = append(failed, itemFailure{
				Line:  parsed.email,
				Error: err.Error(),
			})
			continue
		}
		s.rememberDefaultOutlookClientIfEmpty(acc)
		created = append(created, *acc)
		if s.manager != nil {
			accID := acc.ID
			obs.Go(nil, "account_reload", func() { s.manager.ReloadAccount(accID) })
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"created_count": len(created),
		"failed_count":  len(failed),
		"created":       created,
		"failed":        failed,
	})
}

func (s *Server) handleTestAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "测试邮箱连接") {
		return
	}
	var in mail.TestConnectionInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	res := s.manager.TestConnection(r.Context(), in)
	writeJSON(w, http.StatusOK, res)
}

type batchTestRequest struct {
	AccountIDs []int64 `json:"account_ids"`
	Lines      string  `json:"lines"`
}

// BatchTestItemResult 批量验活单项结果
type BatchTestItemResult struct {
	Index          int    `json:"index"`
	AccountID      int64  `json:"account_id,omitempty"`
	Email          string `json:"email"`
	Line           string `json:"line,omitempty"`
	Success        bool   `json:"success"`
	TransportUsed  string `json:"transport_used,omitempty"`
	MessageCount   uint32 `json:"message_count"`
	LatencyMs      int64  `json:"latency_ms"`
	EffectiveRoute string `json:"effective_route,omitempty"`
	Error          string `json:"error,omitempty"`
}

// BatchTestResponse 批量验活汇总响应
type BatchTestResponse struct {
	Total        int                   `json:"total"`
	SuccessCount int                   `json:"success_count"`
	FailedCount  int                   `json:"failed_count"`
	Results      []BatchTestItemResult `json:"results"`
}

type batchLineDefaults struct {
	DefaultClientID           string
	DefaultTenant             string
	DefaultGoogleClientID     string
	DefaultGoogleClientSecret string
}

func loadBatchLineDefaults(settings store.SystemSettings) batchLineDefaults {
	d := batchLineDefaults{
		DefaultClientID:           strings.TrimSpace(settings.OutlookClientID),
		DefaultTenant:             strings.TrimSpace(settings.OutlookTenant),
		DefaultGoogleClientID:     strings.TrimSpace(settings.GoogleClientID),
		DefaultGoogleClientSecret: strings.TrimSpace(settings.GoogleClientSecret),
	}
	if d.DefaultClientID == "" {
		d.DefaultClientID = mail.DefaultOutlookClientID()
	}
	if d.DefaultTenant == "" {
		d.DefaultTenant = "common"
	}
	return d
}

// buildInlineBatchAccountInput 将批量行解析结果组装为 AccountInput（不落库，供验活与无痕快查复用）
func buildInlineBatchAccountInput(parsed parsedBatchAccount, d batchLineDefaults) (store.AccountInput, error) {
	email := strings.TrimSpace(parsed.email)
	if email == "" || (parsed.secret == "" && parsed.refreshToken == "") {
		return store.AccountInput{}, errors.New("无法识别「邮箱 + 密码/授权码」或「邮箱 + RefreshToken + ClientID」格式")
	}
	in := store.AccountInput{
		Email:    email,
		Password: parsed.secret,
	}
	if parsed.isOAuth2 {
		in.AuthType = store.AuthTypeOAuth2
		in.OAuthRefreshToken = parsed.refreshToken
		in.OAuthClientID = parsed.clientID
		isGoogleRow := strings.EqualFold(strings.TrimSpace(parsed.oauthProvider), "google") ||
			mail.IsGoogleClientID(parsed.clientID) ||
			mail.IsGoogleClientSecret(parsed.clientSecret) ||
			mail.IsGoogleRefreshToken(parsed.refreshToken)
		if isGoogleRow {
			in.OAuthProvider = "google"
			in.OAuthClientSecret = parsed.clientSecret
			if in.OAuthClientID == "" {
				in.OAuthClientID = d.DefaultGoogleClientID
			}
			if in.OAuthClientSecret == "" {
				in.OAuthClientSecret = d.DefaultGoogleClientSecret
			}
			if in.OAuthClientID == "" {
				return store.AccountInput{}, errors.New("Google OAuth2 需要 Client ID（*.apps.googleusercontent.com），请在行内提供或在系统设置中配置 Google Client ID")
			}
			if in.OAuthClientSecret == "" {
				return store.AccountInput{}, errors.New("Google OAuth2 需要 Client Secret（GOCSPX-...），请在行内提供或在系统设置中配置 Google Client Secret")
			}
		} else {
			in.OAuthProvider = "microsoft"
			if in.OAuthClientID == "" {
				in.OAuthClientID = d.DefaultClientID
			}
			if in.OAuthClientID == "" {
				in.OAuthClientID = mail.PublicCompatOutlookClientID
			}
			in.OAuthTenant = d.DefaultTenant
		}
	}
	return in, nil
}

func applyParsedProxySpec(in *store.AccountInput, proxySpec string) error {
	if in == nil {
		return errors.New("请求参数为空")
	}
	spec := strings.TrimSpace(proxySpec)
	if spec == "" {
		return nil
	}
	switch strings.ToLower(spec) {
	case "direct":
		in.ProxyMode = "direct"
		in.CustomProxy = ""
	case "auto", "auto_proxy":
		in.ProxyMode = "auto_proxy"
		in.CustomProxy = ""
	default:
		normalizedProxy, pErr := mail.ValidateProxyURL(spec)
		if pErr != nil {
			return pErr
		}
		if normalizedProxy == "" {
			return errors.New("无效的自定义代理地址")
		}
		in.ProxyMode = "custom"
		in.CustomProxy = normalizedProxy
	}
	return nil
}

func accountInputToTestConnectionInput(accountID int64, in store.AccountInput) mail.TestConnectionInput {
	return mail.TestConnectionInput{
		AccountID:         accountID,
		Email:             in.Email,
		Provider:          in.Provider,
		IMAPHost:          in.IMAPHost,
		IMAPPort:          in.IMAPPort,
		AuthType:          in.AuthType,
		Password:          in.Password,
		OAuthTicket:       in.OAuthTicket,
		OAuthProvider:     in.OAuthProvider,
		OAuthClientID:     in.OAuthClientID,
		OAuthClientSecret: in.OAuthClientSecret,
		OAuthTenant:       in.OAuthTenant,
		OAuthRefreshToken: in.OAuthRefreshToken,
		OAuthAccessToken:  in.OAuthAccessToken,
		OAuthScope:        in.OAuthScope,
		OAuthExpiresAt:    in.OAuthExpiresAt,
		ProxyMode:         in.ProxyMode,
		CustomProxy:       in.CustomProxy,
	}
}

// handleBatchTestAccounts 错峰并发批量验活已入库账号或行内未入库账号
func (s *Server) handleBatchTestAccounts(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "批量测试邮箱连接") {
		return
	}
	var req batchTestRequest
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数格式错误") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}

	rawLines := strings.Split(req.Lines, "\n")
	validLines := make([]string, 0, len(rawLines))
	for _, rawLine := range rawLines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		validLines = append(validLines, line)
	}
	total := len(req.AccountIDs) + len(validLines)
	if total == 0 {
		writeError(w, http.StatusBadRequest, "请先提供要验活的账号 ID 或粘贴账号行")
		return
	}
	if total > 100 {
		writeError(w, http.StatusBadRequest, "单次批量验活最多支持 100 个账号，请分批测试")
		return
	}

	settings, _ := s.store.GetSettings()
	defaults := loadBatchLineDefaults(settings)

	type batchTestJob struct {
		index      int
		accountID  int64
		email      string
		lineMasked string
		parsed     parsedBatchAccount
		isLine     bool
		acc        *store.Account
		setupError string
	}
	jobs := make([]batchTestJob, 0, total)
	for _, id := range req.AccountIDs {
		job := batchTestJob{index: len(jobs), accountID: id}
		if id <= 0 {
			job.setupError = "无效的账号 ID"
			jobs = append(jobs, job)
			continue
		}
		acc, err := s.store.GetAccount(id)
		if err != nil || acc == nil {
			job.setupError = "未找到该邮箱账号"
			jobs = append(jobs, job)
			continue
		}
		job.acc = acc
		job.email = acc.Email
		jobs = append(jobs, job)
	}
	for _, line := range validLines {
		parsed := parseBatchAccountLine(line)
		job := batchTestJob{
			index:      len(jobs),
			email:      parsed.email,
			lineMasked: maskBatchLine(line),
			parsed:     parsed,
			isLine:     true,
		}
		if parsed.email == "" || (parsed.secret == "" && parsed.refreshToken == "") {
			job.setupError = "无法识别「邮箱 + 密码/授权码」或「邮箱 + RefreshToken + ClientID」格式"
		}
		jobs = append(jobs, job)
	}

	results := make([]BatchTestItemResult, len(jobs))
	var limiterMu sync.Mutex
	limiters := make(map[string]*rate.Limiter)
	getLimiter := func(key string) *rate.Limiter {
		limiterMu.Lock()
		defer limiterMu.Unlock()
		if existing, ok := limiters[key]; ok {
			return existing
		}
		l := rate.NewLimiter(rate.Every(250*time.Millisecond), 1)
		limiters[key] = l
		return l
	}

	var g errgroup.Group
	g.SetLimit(6)
	for i := range jobs {
		job := jobs[i]
		g.Go(func() error {
			res := BatchTestItemResult{
				Index:     job.index,
				AccountID: job.accountID,
				Email:     job.email,
				Line:      job.lineMasked,
			}
			if job.setupError != "" {
				res.Error = mail.SanitizeSensitiveError(errors.New(job.setupError))
				results[job.index] = res
				return nil
			}
			itemCtx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
			defer cancel()

			var testIn mail.TestConnectionInput
			effectiveHost := ""
			effectiveProxy := ""
			if job.isLine {
				pwdSecret := mail.SecretBytes(job.parsed.secret)
				refreshSecret := mail.SecretBytes(job.parsed.refreshToken)
				clientSecret := mail.SecretBytes(job.parsed.clientSecret)
				defer func() {
					pwdSecret.Wipe()
					refreshSecret.Wipe()
					clientSecret.Wipe()
				}()
				parsed := job.parsed
				parsed.secret = pwdSecret.UnsafeString()
				parsed.refreshToken = refreshSecret.UnsafeString()
				parsed.clientSecret = clientSecret.UnsafeString()
				accIn, bErr := buildInlineBatchAccountInput(parsed, defaults)
				if bErr != nil {
					res.Email = parsed.email
					res.Error = mail.SanitizeSensitiveError(bErr)
					results[job.index] = res
					return nil
				}
				applyPresetDefaults(itemCtx, &accIn)
				if pErr := applyParsedProxySpec(&accIn, parsed.proxySpec); pErr != nil {
					res.Email = parsed.email
					res.Error = mail.SanitizeSensitiveError(pErr)
					results[job.index] = res
					return nil
				}
				testIn = accountInputToTestConnectionInput(0, accIn)
				effectiveHost = strings.TrimSpace(accIn.IMAPHost)
				if effectiveHost == "" {
					effectiveHost = mail.InferPreset(accIn.Email).IMAPHost
				}
				effectiveProxy = mail.ResolveEffectiveProxy(accIn.ProxyMode, accIn.CustomProxy, settings.GlobalProxy)
				res.Email = parsed.email
			} else {
				acc := job.acc
				testIn = mail.TestConnectionInput{AccountID: job.accountID, Email: job.email}
				preset := mail.InferPreset(job.email)
				effectiveHost = strings.TrimSpace(acc.IMAPHost)
				if effectiveHost == "" {
					effectiveHost = preset.IMAPHost
				}
				proxyMode := strings.TrimSpace(acc.ProxyMode)
				if proxyMode == "" {
					proxyMode = preset.DefaultProxyMode
				}
				effectiveProxy = mail.ResolveEffectiveProxy(proxyMode, acc.CustomProxy, settings.GlobalProxy)
				res.Email = acc.Email
			}

			limiterKey := strings.ToLower(strings.TrimSpace(effectiveHost)) + "|" + effectiveProxy
			if wErr := getLimiter(limiterKey).Wait(r.Context()); wErr != nil {
				res.Error = mail.SanitizeSensitiveError(wErr)
				results[job.index] = res
				return nil
			}
			tr := s.manager.TestConnection(itemCtx, testIn)
			res.Success = tr.Success
			res.TransportUsed = tr.TransportUsed
			res.MessageCount = tr.MessageCount
			res.LatencyMs = tr.LatencyMs
			res.EffectiveRoute = tr.EffectiveRoute
			if !tr.Success {
				res.Error = mail.SanitizeSensitiveError(errors.New(tr.Error))
			}
			results[job.index] = res
			return nil
		})
	}
	_ = g.Wait()

	successCount := 0
	for _, item := range results {
		if item.Success {
			successCount++
		}
	}
	writeJSON(w, http.StatusOK, BatchTestResponse{
		Total:        len(results),
		SuccessCount: successCount,
		FailedCount:  len(results) - successCount,
		Results:      results,
	})
}

func (s *Server) handleReorderAccounts(w http.ResponseWriter, r *http.Request) {
	var req struct {
		OrderedIDs []int64 `json:"ordered_ids"`
	}
	if !decodeJSONRequest(w, r, 64<<10, &req, false, "请求参数格式错误") {
		return
	}
	if len(req.OrderedIDs) == 0 {
		writeError(w, http.StatusBadRequest, "账号排序列表不能为空")
		return
	}
	list, err := s.store.ReorderAccounts(req.OrderedIDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.Account{}
	}
	ordered := make([]int64, 0, len(list))
	for _, acc := range list {
		ordered = append(ordered, acc.ID)
	}
	if s.manager != nil {
		s.manager.DecorateAccounts(list)
	}
	if s.hub != nil {
		s.hub.Broadcast("accounts_reordered", map[string]any{
			"ordered_ids": ordered,
		})
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleUpdateAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "修改邮箱账号") {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	existing, err := s.store.GetAccount(id)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var in store.AccountInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	ticketToConsume, err := s.prepareAccountOAuthInput(r, &in, existing)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acc, err := s.store.UpdateAccount(id, in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if ticketToConsume != "" && s.manager != nil {
		_, _, _ = s.manager.ConsumeOAuthTicket(ticketToConsume)
	}
	s.rememberDefaultOutlookClientIfEmpty(acc)
	if s.manager != nil {
		if acc.Enabled && acc.InitialFetchLimit == store.FullSyncFetchLimit {
			s.manager.DecorateAccount(acc)
		} else {
			acc.SyncingFull = false
			acc.SyncQueued = false
			acc.SyncSynced = 0
			acc.SyncTotal = 0
		}
		accID := acc.ID
		obs.Go(nil, "account_reload", func() { s.manager.ReloadAccount(accID) })
	}
	if s.hub != nil {
		s.hub.Broadcast("account_updated", acc)
	}
	writeJSON(w, http.StatusOK, acc)
}

func (s *Server) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "删除邮箱账号") {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	if s.manager != nil {
		s.manager.RemoveAccount(id)
	}
	attPaths, err := s.store.DeleteAccount(id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	for _, p := range attPaths {
		_ = service.MoveFileToTrash(p)
	}
	if s.hub != nil {
		if counts, cErr := s.store.GetOverviewCounts(); cErr == nil {
			s.hub.Broadcast("overview_counts", counts)
		}
		s.hub.Broadcast("account_deleted", map[string]int64{"id": id})
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSyncAccount(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	if s.manager != nil {
		s.manager.SyncAccountNow(r.Context(), id, 1800*time.Millisecond)
	}
	s.reconcileExternalNewMessages()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleFullSyncAccount(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	var acc *store.Account
	if s.manager != nil {
		acc, err = s.manager.TriggerFullSync(id)
	} else {
		acc, err = s.store.RequestAccountFullSync(id)
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.hub != nil {
		s.hub.Broadcast("account_updated", acc)
	}
	writeJSON(w, http.StatusOK, acc)
}

func (s *Server) handleSyncAll(w http.ResponseWriter, r *http.Request) {
	if s.manager != nil {
		s.manager.SyncAllNow(r.Context(), 1800*time.Millisecond)
	}
	s.reconcileExternalNewMessages()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// handleAccountOTPBurst 为指定账号手动激活 OTP 突发热窗，加速垃圾箱探活与 IDLE 心跳感知验证码到达
func (s *Server) handleAccountOTPBurst(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	if !s.requireRemoteAdminAuth(w, r, "激活接码快巡") {
		return
	}
	var req struct {
		DurationSec int `json:"duration_sec,omitempty"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, true, "请求参数格式错误") {
		return
	}
	const (
		defaultBurstSec = 90
		minBurstSec     = 15
		maxBurstSec     = 180
	)
	durSec := defaultBurstSec
	if req.DurationSec > 0 {
		durSec = req.DurationSec
		if durSec < minBurstSec {
			durSec = minBurstSec
		} else if durSec > maxBurstSec {
			durSec = maxBurstSec
		}
	}
	acc, gErr := s.store.GetAccount(id)
	if gErr != nil || acc == nil {
		writeError(w, http.StatusNotFound, "账号不存在")
		return
	}
	dur := time.Duration(durSec) * time.Second
	activated := false
	if s.manager != nil {
		activated = s.manager.ActivateOTPBurst(id, dur)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"account_id":   id,
		"duration_sec": int(dur.Seconds()),
		"activated":    activated,
	})
}

func applyPresetDefaults(ctx context.Context, in *store.AccountInput) {
	preset := mail.InferPreset(in.Email)
	inHost := strings.TrimSpace(in.IMAPHost)
	defaultBlindHost := ""
	if at := strings.LastIndexByte(strings.ToLower(strings.TrimSpace(in.Email)), '@'); at >= 0 {
		if dom := strings.TrimSuffix(strings.TrimSpace(strings.ToLower(strings.TrimSpace(in.Email))[at+1:]), "."); dom != "" {
			defaultBlindHost = "imap." + dom
		}
	}

	isGoogleOAuth := strings.EqualFold(strings.TrimSpace(in.OAuthProvider), "google") ||
		mail.IsGoogleClientID(in.OAuthClientID) || mail.IsGoogleRefreshToken(in.OAuthRefreshToken)
	if !isGoogleOAuth && strings.EqualFold(strings.TrimSpace(in.AuthType), store.AuthTypeOAuth2) && preset.Provider == "custom" {
		// 企业自定义域名走 Microsoft OAuth2 时，优先检查是否为世纪互联中国区 MX，否则默认使用 Microsoft 365 全球统一 IMAP 网关
		mxPreset := mail.ResolvePresetWithMX(ctx, in.Email)
		if mxPreset.DetectedViaMX && mxPreset.Provider == "outlook" {
			preset = mxPreset
		} else {
			preset = mail.InferPreset("user@outlook.com")
		}
		if defaultBlindHost != "" && strings.EqualFold(inHost, defaultBlindHost) {
			in.IMAPHost = ""
			inHost = ""
		}
	} else if preset.Provider == "custom" && (inHost == "" || (defaultBlindHost != "" && strings.EqualFold(inHost, defaultBlindHost))) {
		// 未知自定义企业/个人域名自动通过 DNS MX 记录识别真实托管邮局（如腾讯/阿里/飞书/网易企业邮、Google Workspace、iCloud+、Zoho、Fastmail）
		mxPreset := mail.ResolvePresetWithMX(ctx, in.Email)
		if mxPreset.DetectedViaMX && mxPreset.ForwardingOnlyHint == "" && mxPreset.IMAPHost != "" {
			preset = mxPreset
			if defaultBlindHost != "" && strings.EqualFold(inHost, defaultBlindHost) {
				in.IMAPHost = ""
			}
			if strings.EqualFold(strings.TrimSpace(in.Provider), "custom") && preset.Provider != "custom" {
				in.Provider = preset.Provider
			}
		}
	}

	if strings.TrimSpace(in.Provider) == "" {
		in.Provider = preset.Provider
	}
	if strings.TrimSpace(in.IMAPHost) == "" {
		in.IMAPHost = preset.IMAPHost
	}
	if in.IMAPPort <= 0 {
		in.IMAPPort = preset.IMAPPort
	}
	if strings.TrimSpace(in.ProxyMode) == "" {
		in.ProxyMode = preset.DefaultProxyMode
	}
	if in.InitialFetchLimit == 0 {
		in.InitialFetchLimit = 50
	} else if in.InitialFetchLimit < 0 {
		in.InitialFetchLimit = store.FullSyncFetchLimit
	}
}

type parsedBatchAccount struct {
	email         string
	secret        string
	proxySpec     string
	isOAuth2      bool
	refreshToken  string
	clientID      string
	clientSecret  string
	oauthProvider string
}

func looksLikeRefreshToken(s string) bool {
	t := strings.TrimSpace(s)
	if len(t) < 16 || strings.ContainsAny(t, " \t\r\n") || strings.Contains(t, "@") || strings.Contains(t, "://") {
		return false
	}
	if mail.IsValidUUID(t) {
		return false
	}
	if strings.HasPrefix(t, "M.") || strings.HasPrefix(t, "0.A") || strings.HasPrefix(t, "1.A") || mail.IsGoogleRefreshToken(t) {
		return true
	}
	return len(t) >= 48
}

// isUnambiguousStandaloneRefreshToken 判断在省略 Client ID 的 2 列导入（email----token）中是否属于确凿无疑的微软 OAuth2 刷新令牌，
// 严格避免将普通长随机密码误判为 OAuth2 令牌。
func isUnambiguousStandaloneRefreshToken(email, s string) bool {
	t := strings.TrimSpace(s)
	if len(t) < 24 || strings.ContainsAny(t, " \t\r\n") || strings.Contains(t, "://") || mail.IsValidUUID(t) {
		return false
	}
	if strings.HasPrefix(t, "M.C") || strings.HasPrefix(t, "M.R") || strings.HasPrefix(t, "0.A") || strings.HasPrefix(t, "1.A") || mail.IsGoogleRefreshToken(t) {
		return true
	}
	preset := mail.InferPreset(email)
	return preset.Provider == "outlook" && len(t) >= 72
}

func extractOAuthFromWorkColumns(email string, work []string) (secret, refreshToken, clientID, clientSecret, provider string, ok bool) {
	if len(work) == 0 {
		return "", "", "", "", "", false
	}
	if len(work) == 1 {
		if isUnambiguousStandaloneRefreshToken(email, work[0]) {
			prov := ""
			if mail.IsGoogleRefreshToken(work[0]) {
				prov = "google"
			}
			return "", strings.TrimSpace(work[0]), "", "", prov, true
		}
		return "", "", "", "", "", false
	}

	googleClientIdx := -1
	googleSecretIdx := -1
	uuidIdx := -1
	rtIdx := -1
	for i, col := range work {
		c := strings.TrimSpace(col)
		if googleClientIdx < 0 && mail.IsGoogleClientID(c) {
			googleClientIdx = i
			continue
		}
		if googleSecretIdx < 0 && mail.IsGoogleClientSecret(c) {
			googleSecretIdx = i
			continue
		}
		if uuidIdx < 0 && mail.IsValidUUID(c) {
			uuidIdx = i
			continue
		}
		if googleClientIdx >= 0 && mail.IsGoogleClientID(c) {
			continue
		}
		if rtIdx < 0 && looksLikeRefreshToken(c) {
			// 若已有候选或后续有更长/更典型的 M. 前缀令牌，优先挑选典型令牌
			rtIdx = i
		} else if rtIdx >= 0 && looksLikeRefreshToken(c) {
			prev := strings.TrimSpace(work[rtIdx])
			if mail.IsGoogleRefreshToken(c) && !mail.IsGoogleRefreshToken(prev) {
				rtIdx = i
			} else if (strings.HasPrefix(c, "M.") && !strings.HasPrefix(prev, "M.")) || len(c) > len(prev) {
				rtIdx = i
			}
		}
	}
	// 二次扫描：优先选择 Google Refresh Token（1// 前缀）
	if googleClientIdx >= 0 || googleSecretIdx >= 0 {
		for i, col := range work {
			if mail.IsGoogleRefreshToken(col) {
				rtIdx = i
				break
			}
		}
	}

	if googleClientIdx >= 0 || googleSecretIdx >= 0 || (rtIdx >= 0 && mail.IsGoogleRefreshToken(work[rtIdx])) {
		if rtIdx < 0 {
			return "", "", "", "", "", false
		}
		cid := ""
		if googleClientIdx >= 0 {
			cid = strings.TrimSpace(work[googleClientIdx])
		}
		csec := ""
		if googleSecretIdx >= 0 {
			csec = strings.TrimSpace(work[googleSecretIdx])
		}
		for i, col := range work {
			if i == rtIdx || i == googleClientIdx || i == googleSecretIdx {
				continue
			}
			cand := strings.TrimSpace(col)
			if cand != "" && !strings.Contains(cand, "@") && !mail.IsGoogleClientID(cand) && !mail.IsGoogleClientSecret(cand) && !looksLikeRefreshToken(cand) {
				secret = cand
				break
			}
		}
		return secret, strings.TrimSpace(work[rtIdx]), cid, csec, "google", true
	}

	if rtIdx >= 0 && uuidIdx >= 0 && rtIdx != uuidIdx {
		// 若第 0 列既不是 client_id 也不是 refresh_token（且不含 @ 辅邮），保留为账号备用密码
		for i, col := range work {
			if i == rtIdx || i == uuidIdx {
				continue
			}
			cand := strings.TrimSpace(col)
			if cand != "" && !strings.Contains(cand, "@") {
				secret = cand
				break
			}
		}
		return secret, strings.TrimSpace(work[rtIdx]), strings.TrimSpace(work[uuidIdx]), "", "", true
	}

	// 未提供 UUID/Google ClientID 列，但包含明确的独立 Refresh Token（如 email----pass----M.C5xx...）
	for i, col := range work {
		if isUnambiguousStandaloneRefreshToken(email, col) {
			for j, other := range work {
				if j != i && strings.TrimSpace(other) != "" && !strings.Contains(other, "@") {
					secret = strings.TrimSpace(other)
					break
				}
			}
			return secret, strings.TrimSpace(col), "", "", "", true
		}
	}
	return "", "", "", "", "", false
}

func splitBatchColumns(trimmed string) []string {
	if strings.Contains(trimmed, "----") {
		parts := strings.Split(trimmed, "----")
		out := make([]string, 0, len(parts))
		for _, p := range parts {
			if s := strings.TrimSpace(p); s != "" {
				out = append(out, s)
			}
		}
		return out
	}
	for _, sep := range []string{"|", ",", ";", "\t"} {
		if strings.Contains(trimmed, sep) {
			parts := strings.Split(trimmed, sep)
			out := make([]string, 0, len(parts))
			for _, p := range parts {
				if s := strings.TrimSpace(p); s != "" {
					out = append(out, s)
				}
			}
			return out
		}
	}
	return nil
}

// tryParseColonOAuthBatchLine 专门解析冒号分隔的海外号商多列 OAuth2 格式：
//   - email:pass:refresh_token:client_id[:proxy]
//   - email:pass:client_id:refresh_token[:proxy]
//   - email:refresh_token:client_id[:proxy]
//   - email:M.C5xx_refresh_token[:proxy]
//
// 仅在确凿命中 OAuth2 令牌时接管，绝不误拆含冒号的普通邮箱密码。
func tryParseColonOAuthBatchLine(trimmed string) (parsedBatchAccount, bool) {
	idxSpace := strings.IndexFunc(trimmed, unicode.IsSpace)
	idxColon := strings.IndexByte(trimmed, ':')
	if idxColon <= 0 || (idxSpace >= 0 && idxSpace < idxColon) {
		return parsedBatchAccount{}, false
	}
	email := strings.TrimSpace(trimmed[:idxColon])
	if !strings.Contains(email, "@") {
		return parsedBatchAccount{}, false
	}
	rest := strings.TrimSpace(trimmed[idxColon+1:])
	if rest == "" {
		return parsedBatchAccount{}, false
	}

	proxySpec := ""
	if strippedRest, prx := splitTrailingColonOrSpaceProxy(rest); prx != "" {
		rest = strippedRest
		proxySpec = prx
	} else {
		// 检查末尾是否附带了 4 段式静态代理 :ip:port:user:pass 或 2 段式 :ip:port
		rawParts := strings.Split(rest, ":")
		if len(rawParts) >= 6 {
			tail4 := strings.Join(rawParts[len(rawParts)-4:], ":")
			if looksLikeBatchProxyToken(tail4) {
				proxySpec = tail4
				rawParts = rawParts[:len(rawParts)-4]
				rest = strings.Join(rawParts, ":")
			}
		}
		if proxySpec == "" && len(rawParts) >= 4 {
			tail2 := strings.Join(rawParts[len(rawParts)-2:], ":")
			if looksLikeBatchProxyToken(tail2) {
				proxySpec = tail2
				rawParts = rawParts[:len(rawParts)-2]
				rest = strings.Join(rawParts, ":")
			}
		}
	}

	parts := strings.Split(rest, ":")
	work := make([]string, 0, len(parts))
	for _, p := range parts {
		if s := strings.TrimSpace(p); s != "" {
			work = append(work, s)
		}
	}
	if sec, rt, cid, csec, prov, ok := extractOAuthFromWorkColumns(email, work); ok {
		return parsedBatchAccount{
			email:         email,
			secret:        sec,
			proxySpec:     proxySpec,
			isOAuth2:      true,
			refreshToken:  rt,
			clientID:      cid,
			clientSecret:  csec,
			oauthProvider: prov,
		}, true
	}
	return parsedBatchAccount{}, false
}

// parseBatchAccountLine 支持普通「邮箱 + 密码/授权码 [+ 代理]」及全格式 Outlook OAuth2 导出文本：
//   - 分隔符兼容 ----、|、,、;、Tab、冒号 : 与空白符
//   - 列顺序兼容 2~6+ 列（自动忽略附带的辅助邮箱/状态列，自动识别末尾代理与 ClientID/RefreshToken 互换）
func parseBatchAccountLine(line string) parsedBatchAccount {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return parsedBatchAccount{}
	}
	cols := splitBatchColumns(trimmed)
	if len(cols) == 0 {
		if colonParsed, ok := tryParseColonOAuthBatchLine(trimmed); ok {
			return colonParsed
		}
		if fields := strings.Fields(trimmed); len(fields) >= 2 && strings.Contains(fields[0], "@") {
			// 仅在多空白列中确实包含 OAuth2 令牌时才按空白列解析，避免拆碎 Gmail "abcd efgh ijkl mnop" 分组密码
			cols = fields
		}
	}
	if len(cols) >= 2 && strings.Contains(cols[0], "@") {
		email := cols[0]
		work := cols[1:]
		proxySpec := ""
		if len(work) >= 2 && looksLikeBatchProxyToken(work[len(work)-1]) {
			proxySpec = work[len(work)-1]
			work = work[:len(work)-1]
		}
		if sec, rt, cid, csec, prov, ok := extractOAuthFromWorkColumns(email, work); ok {
			return parsedBatchAccount{
				email:         email,
				secret:        sec,
				proxySpec:     proxySpec,
				isOAuth2:      true,
				refreshToken:  rt,
				clientID:      cid,
				clientSecret:  csec,
				oauthProvider: prov,
			}
		}
	}
	em, sec, prx := parseBatchLineWithProxy(line)
	return parsedBatchAccount{
		email:     em,
		secret:    sec,
		proxySpec: prx,
	}
}

func parseBatchLine(line string) (email, secret string) {
	email, secret, _ = parseBatchLineWithProxy(line)
	return email, secret
}

// parseBatchLineWithProxy 解析批量导入单行记录，兼容两段式「邮箱 + 密码」与三段式「邮箱 + 密码 + 独立代理/direct」。
// 同时保护 Gmail 等含空格 16 位应用专用密码（如 "abcd efgh ijkl mnop"）不被误拆为第三列代理。
func parseBatchLineWithProxy(line string) (email, secret, proxySpec string) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return "", "", ""
	}

	// 1. 优先识别显式长分隔符 "----"，允许密码内部保留空格（如 Gmail 4x4 应用专用密码）
	if strings.Contains(trimmed, "----") {
		parts := strings.SplitN(trimmed, "----", 3)
		if len(parts) == 2 {
			return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), ""
		}
		if len(parts) == 3 {
			return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), strings.TrimSpace(parts[2])
		}
	}

	// 2. 识别竖线、逗号、分号或制表符分隔（最多拆为 3 列）
	for _, sep := range []string{"|", ",", ";", "\t"} {
		if strings.Contains(trimmed, sep) {
			parts := strings.SplitN(trimmed, sep, 3)
			if len(parts) == 2 {
				return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), ""
			}
			if len(parts) == 3 {
				return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), strings.TrimSpace(parts[2])
			}
		}
	}

	// 3. 识别连续多空格分隔（2 个及以上空格）
	if parts := reBatchSplit.Split(trimmed, 3); len(parts) >= 2 {
		if len(parts) == 2 {
			sec, prx := splitTrailingSpaceProxy(strings.TrimSpace(parts[1]))
			return strings.TrimSpace(parts[0]), sec, prx
		}
		return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), strings.TrimSpace(parts[2])
	}

	// 4. 处理单个空格或冒号分隔，例如：
	//    - "foo@gmail.com abcd efgh ijkl mnop"
	//    - "foo@gmail.com abcd efgh ijkl mnop socks5://u:p@1.2.3.4:1080"
	//    - "foo@gmail.com:abcdefghijklmnop"
	//    - "foo@gmail.com:abcdefghijklmnop:socks5://1.2.3.4:1080"
	idxSpace := strings.IndexFunc(trimmed, unicode.IsSpace)
	idxColon := strings.IndexByte(trimmed, ':')
	if idxColon > 0 && (idxSpace < 0 || idxColon < idxSpace) && strings.Contains(trimmed[:idxColon], "@") {
		em := strings.TrimSpace(trimmed[:idxColon])
		rest := strings.TrimSpace(trimmed[idxColon+1:])
		if sec, prx := splitTrailingColonOrSpaceProxy(rest); sec != "" {
			return em, sec, prx
		}
		return em, rest, ""
	}
	if idxSpace > 0 && strings.Contains(trimmed[:idxSpace], "@") {
		em := strings.TrimSpace(trimmed[:idxSpace])
		rest := strings.TrimSpace(trimmed[idxSpace+1:])
		sec, prx := splitTrailingSpaceProxy(rest)
		return em, sec, prx
	}
	return "", "", ""
}

func splitTrailingSpaceProxy(rest string) (secret, proxySpec string) {
	lastSpace := strings.LastIndexFunc(rest, unicode.IsSpace)
	if lastSpace <= 0 {
		return rest, ""
	}
	candSecret := strings.TrimSpace(rest[:lastSpace])
	candProxy := strings.TrimSpace(rest[lastSpace+1:])
	if candSecret != "" && looksLikeBatchProxyToken(candProxy) {
		return candSecret, candProxy
	}
	return rest, ""
}

func splitTrailingColonOrSpaceProxy(rest string) (secret, proxySpec string) {
	if sec, prx := splitTrailingSpaceProxy(rest); prx != "" {
		return sec, prx
	}
	lower := strings.ToLower(rest)
	for _, marker := range []string{":http://", ":https://", ":socks5://", ":socks5h://", ":direct", ":auto_proxy"} {
		if idx := strings.LastIndex(lower, marker); idx > 0 {
			// 确保 :direct / :auto_proxy 位于行尾
			if (marker == ":direct" || marker == ":auto_proxy") && idx+len(marker) != len(lower) {
				continue
			}
			return strings.TrimSpace(rest[:idx]), strings.TrimSpace(rest[idx+1:])
		}
	}
	return rest, ""
}

func looksLikeBatchProxyToken(tok string) bool {
	s := strings.TrimSpace(tok)
	if s == "" {
		return false
	}
	lower := strings.ToLower(s)
	if lower == "direct" || lower == "auto" || lower == "auto_proxy" {
		return true
	}
	if strings.Contains(s, "://") {
		return true
	}
	// 匹配 [ipv6]:port
	if strings.HasPrefix(s, "[") {
		if closeIdx := strings.Index(s, "]:"); closeIdx > 1 {
			return isValidPortNumber(s[closeIdx+2:])
		}
		return false
	}
	// 匹配 user:pass@host:port 或 host:port
	hostPort := s
	if atIdx := strings.LastIndexByte(s, '@'); atIdx > 0 {
		hostPort = s[atIdx+1:]
	}
	parts := strings.Split(hostPort, ":")
	if len(parts) == 2 && parts[0] != "" && isValidPortNumber(parts[1]) {
		return true
	}
	// 匹配静态住宅代理导出格式 host:port:user:pass
	if !strings.Contains(s, "@") && len(parts) == 4 && parts[0] != "" && isValidPortNumber(parts[1]) && parts[2] != "" && parts[3] != "" {
		return true
	}
	return false
}

func isValidPortNumber(raw string) bool {
	if raw == "" || len(raw) > 5 {
		return false
	}
	p, err := strconv.Atoi(raw)
	return err == nil && p > 0 && p <= 65535
}

// maskBatchLine 按字段分隔符仅保留邮箱部分并彻底脱敏后续凭据，防止短域名邮箱把密码前缀回显到前端
func maskBatchLine(line string) string {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return "***"
	}
	sepIdx := strings.IndexFunc(trimmed, func(r rune) bool {
		return unicode.IsSpace(r) || r == ',' || r == ';' || r == '|' || r == ':'
	})
	if dashIdx := strings.Index(trimmed, "----"); dashIdx >= 0 && (sepIdx < 0 || dashIdx < sepIdx) {
		sepIdx = dashIdx
	}

	firstField := trimmed
	if sepIdx >= 0 {
		firstField = trimmed[:sepIdx]
	}

	at := strings.IndexByte(firstField, '@')
	if at > 0 && at < len(firstField)-1 {
		runes := []rune(firstField)
		if len(runes) > 64 {
			firstField = string(runes[:64]) + "…"
		}
		return firstField + " ***"
	}
	return "***"
}
