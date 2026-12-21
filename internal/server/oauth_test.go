package server

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func setupOAuthServerTest(t *testing.T) (*Server, *httptest.Server, *store.Store) {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18893,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "server_oauth.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	t.Cleanup(mgr.Stop)

	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return srv, ts, st
}

func TestParseBatchAccountLineOAuth2AndSecretsMasking(t *testing.T) {
	cases := []struct {
		name      string
		line      string
		wantEmail string
		wantOAuth bool
		wantTok   string
		wantCID   string
		wantProxy string
		wantPass  string
	}{
		{
			name:      "4列标准Outlook发卡格式 email----pass----refresh_token----client_id",
			line:      "Alice@outlook.com----pass123----M.C501_BAY.0.U.-CgAAAA1234567890abcdef----11111111-2222-3333-4444-555555555555",
			wantEmail: "alice@outlook.com",
			wantOAuth: true,
			wantTok:   "M.C501_BAY.0.U.-CgAAAA1234567890abcdef",
			wantCID:   "11111111-2222-3333-4444-555555555555",
		},
		{
			name:      "3列无密码OAuth2且client_id与refresh_token顺序互换",
			line:      "bob@hotmail.com|22222222-3333-4444-5555-666666666666|M.R3_BAY.longRefreshTokenABCDEFGH1234567890",
			wantEmail: "bob@hotmail.com",
			wantOAuth: true,
			wantTok:   "M.R3_BAY.longRefreshTokenABCDEFGH1234567890",
			wantCID:   "22222222-3333-4444-5555-666666666666",
		},
		{
			name:      "5列末尾带代理地址",
			line:      "carol@live.com----pw----M.C5xx_token_abcdef1234567890----33333333-4444-5555-6666-777777777777----socks5://127.0.0.1:7890",
			wantEmail: "carol@live.com",
			wantOAuth: true,
			wantTok:   "M.C5xx_token_abcdef1234567890",
			wantCID:   "33333333-4444-5555-6666-777777777777",
			wantProxy: "socks5://127.0.0.1:7890",
		},
		{
			name:      "传统邮箱密码行不受影响",
			line:      "dev@gmail.com----abcd efgh ijkl mnop----direct",
			wantEmail: "dev@gmail.com",
			wantOAuth: false,
			wantPass:  "abcd efgh ijkl mnop",
			wantProxy: "direct",
		},
		{
			name:      "冒号分隔多列Outlook格式 email:pass:refresh_token:client_id",
			line:      "jp@outlook.jp:myPass:M.C501_BAY.0.U.-CgAAAA1234567890abcdef:9e5f94bc-e8a4-4e73-b8be-63364c29d753",
			wantEmail: "jp@outlook.jp",
			wantOAuth: true,
			wantTok:   "M.C501_BAY.0.U.-CgAAAA1234567890abcdef",
			wantCID:   "9e5f94bc-e8a4-4e73-b8be-63364c29d753",
		},
		{
			name:      "冒号分隔多列互换顺序且末尾带socks5代理",
			line:      "uk@hotmail.co.uk:myPass:11111111-2222-3333-4444-555555555555:M.C501_BAY.0.U.-CgAAAA1234567890abcdef:socks5://127.0.0.1:7890",
			wantEmail: "uk@hotmail.co.uk",
			wantOAuth: true,
			wantTok:   "M.C501_BAY.0.U.-CgAAAA1234567890abcdef",
			wantCID:   "11111111-2222-3333-4444-555555555555",
			wantProxy: "socks5://127.0.0.1:7890",
		},
		{
			name:      "5列带辅助邮箱后缀不误判为代理报错",
			line:      "cn@live.cn----pw----11111111-2222-3333-4444-555555555555----M.C501_BAY.0.U.-CgAAAA1234567890abcdef----recovery@gmail.com",
			wantEmail: "cn@live.cn",
			wantOAuth: true,
			wantTok:   "M.C501_BAY.0.U.-CgAAAA1234567890abcdef",
			wantCID:   "11111111-2222-3333-4444-555555555555",
		},
		{
			name:      "2列省略client_id的明确微软RefreshToken",
			line:      "minimal@outlook.com----M.C501_BAY.0.U.-CgAAAA1234567890abcdef",
			wantEmail: "minimal@outlook.com",
			wantOAuth: true,
			wantTok:   "M.C501_BAY.0.U.-CgAAAA1234567890abcdef",
			wantCID:   "",
		},
		{
			name:      "普通含冒号密码绝不误拆为OAuth2",
			line:      "normal@corp.test:my:colon:pass123",
			wantEmail: "normal@corp.test",
			wantOAuth: false,
			wantPass:  "my:colon:pass123",
		},
		{
			name:      "分号分隔普通密码与代理",
			line:      "semi@163.com;authcode12345678;direct",
			wantEmail: "semi@163.com",
			wantOAuth: false,
			wantPass:  "authcode12345678",
			wantProxy: "direct",
		},
	}

	for _, tc := range cases {
		parsed := parseBatchAccountLine(tc.line)
		if parsed.email == "" {
			t.Fatalf("%s: parseBatchAccountLine returned empty email", tc.name)
		}
		if strings.ToLower(parsed.email) != tc.wantEmail || parsed.isOAuth2 != tc.wantOAuth {
			t.Fatalf("%s: email/oauth mismatch: got (%q, %v)", tc.name, parsed.email, parsed.isOAuth2)
		}
		if parsed.refreshToken != tc.wantTok || parsed.clientID != tc.wantCID {
			t.Fatalf("%s: token/clientID mismatch: got (%q, %q)", tc.name, parsed.refreshToken, parsed.clientID)
		}
		if parsed.proxySpec != tc.wantProxy {
			t.Fatalf("%s: proxy mismatch: got %q, want %q", tc.name, parsed.proxySpec, tc.wantProxy)
		}
		if !tc.wantOAuth && parsed.secret != tc.wantPass {
			t.Fatalf("%s: password mismatch: got %q, want %q", tc.name, parsed.secret, tc.wantPass)
		}
	}

	// 验证失败行回显不会把 RefreshToken 原文吐出给前端
	masked := maskBatchLine("user@outlook.com----pass----M.C501_SUPER_SECRET_REFRESH_TOKEN_12345----11111111-2222-3333-4444-555555555555")
	if strings.Contains(masked, "M.C501_SUPER_SECRET_REFRESH_TOKEN_12345") {
		t.Fatalf("maskBatchLine 未遮盖 Refresh Token 明文: %s", masked)
	}
}

func TestServerOutlookOAuthEndpointsAccountRedactionAndGlobalRemember(t *testing.T) {
	_, ts, st := setupOAuthServerTest(t)

	// 1. 测试创建账号时的自定义租户安全校验（禁止路径穿越或非法字符）
	badTenantBody := `{
		"email": "bad@outlook.com",
		"provider": "outlook",
		"auth_type": "oauth2",
		"oauth_tenant": "../evil",
		"oauth_client_id": "11111111-2222-3333-4444-555555555555",
		"oauth_refresh_token": "M.C5xx_fake_token_placeholder_1234567890",
		"enabled": false
	}`
	respBad, err := http.Post(ts.URL+"/api/accounts", "application/json", strings.NewReader(badTenantBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = respBad.Body.Close()
	if respBad.StatusCode != http.StatusBadRequest {
		t.Fatalf("非法 oauth_tenant 应返回 400，实际 %d", respBad.StatusCode)
	}

	// 2. 启动一条 PKCE Flow 并通过管理端点查询与取消
	startBody := `{
		"mode": "pkce",
		"client_id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		"tenant": "common",
		"proxy_mode": "direct"
	}`
	respStart, err := http.Post(ts.URL+"/api/oauth/outlook/start", "application/json", strings.NewReader(startBody))
	if err != nil {
		t.Fatal(err)
	}
	var snap mail.OutlookAuthFlowSnapshot
	if err := json.NewDecoder(respStart.Body).Decode(&snap); err != nil {
		t.Fatal(err)
	}
	_ = respStart.Body.Close()
	if respStart.StatusCode != http.StatusOK || snap.FlowID == "" || snap.AuthURL == "" {
		t.Fatalf("start outlook oauth 异常: status=%d snap=%+v", respStart.StatusCode, snap)
	}

	respGet, err := http.Get(ts.URL + "/api/oauth/outlook/flow/" + snap.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	_ = respGet.Body.Close()
	if respGet.StatusCode != http.StatusOK {
		t.Fatalf("get oauth flow 应返回 200，实际 %d", respGet.StatusCode)
	}

	respCancel, err := http.Post(ts.URL+"/api/oauth/outlook/flow/"+snap.FlowID+"/cancel", "application/json", bytes.NewReader([]byte("{}")))
	if err != nil {
		t.Fatal(err)
	}
	_ = respCancel.Body.Close()
	if respCancel.StatusCode != http.StatusOK {
		t.Fatalf("cancel oauth flow 应返回 200，实际 %d", respCancel.StatusCode)
	}

	// 3. 验证直填 Refresh Token 落库 + 自动记住全局默认 ClientID + API 返回零明文令牌泄漏
	// 同时构造一个无回连需求（verify skipped: disabled=false 直接落库仅验证结构与默认记住；ResolveOAuthCredentialsFromInput 仅在 refresh/access 为空且需实时检验时走网络，
	// 但此处直接测试 store.CreateAccount + rememberDefaultOutlookClientIfEmpty 或带上有效的 OAuthCreds 通过 API 验证 GET 脱敏)
	disabled := false
	created, err := st.CreateAccount(store.AccountInput{
		Email:             "corp.user@custom-m365.com",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "outlook",
		OAuthClientID:     "44444444-5555-6666-7777-888888888888",
		OAuthClientSecret: "super-secret-value-never-leak",
		OAuthTenant:       "organizations",
		OAuthAccessToken:  "access-secret-never-leak",
		OAuthRefreshToken: "refresh-secret-never-leak",
		OAuthScope:        mail.ScopeOutlookIMAP + " offline_access",
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.AuthType != store.AuthTypeOAuth2 || !created.HasOAuthToken {
		t.Fatalf("Account 元信息未正确返回 OAuth2 状态: %+v", created)
	}

	respAccs, err := http.Get(ts.URL + "/api/accounts")
	if err != nil {
		t.Fatal(err)
	}
	defer respAccs.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(respAccs.Body)
	rawJSON := buf.String()
	for _, secret := range []string{"super-secret-value-never-leak", "access-secret-never-leak", "refresh-secret-never-leak"} {
		if strings.Contains(rawJSON, secret) {
			t.Fatalf("/api/accounts 响应泄漏了敏感 OAuth 凭据 %q: %s", secret, rawJSON)
		}
	}
	if !strings.Contains(rawJSON, `"auth_type":"oauth2"`) || !strings.Contains(rawJSON, `"has_oauth_token":true`) {
		t.Fatalf("/api/accounts 缺少 OAuth 状态字段: %s", rawJSON)
	}

	// 3.5 验证内置 Thunderbird 公共兼容 Client ID 落库绝不污染全局 outlook_client_id，避免误伤后续导入第三方 Refresh Token
	compatBody := `{
		"email": "public.compat@outlook.jp",
		"provider": "outlook",
		"auth_type": "oauth2",
		"oauth_client_id": "9e5f94bc-e8a4-4e73-b8be-63364c29d753",
		"oauth_refresh_token": "M.C5xx_public_compat_token_123456",
		"enabled": false
	}`
	respCompat, err := http.Post(ts.URL+"/api/accounts", "application/json", strings.NewReader(compatBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = respCompat.Body.Close()
	if respCompat.StatusCode != http.StatusCreated {
		t.Fatalf("POST /api/accounts public compat 应返回 201，实际 %d", respCompat.StatusCode)
	}
	cfgBeforeCustom, err := st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if cfgBeforeCustom.OutlookClientID != "" {
		t.Fatalf("内置 Thunderbird 公共兼容 Client ID 绝不应写入全局默认 outlook_client_id，实际=%q", cfgBeforeCustom.OutlookClientID)
	}

	// 验证 GET /api/presets/resolve 对多国 Outlook 与阿里云个人邮精确推断
	respResolve, err := http.Get(ts.URL + "/api/presets/resolve?email=test@aliyun.com")
	if err != nil {
		t.Fatal(err)
	}
	var resolvedPreset mail.ProviderPreset
	if err := json.NewDecoder(respResolve.Body).Decode(&resolvedPreset); err != nil {
		t.Fatal(err)
	}
	_ = respResolve.Body.Close()
	if resolvedPreset.IMAPHost != "imap.aliyun.com" {
		t.Fatalf("GET /api/presets/resolve?email=test@aliyun.com 应返回 imap.aliyun.com，实际 %+v", resolvedPreset)
	}

	// 4. 通过 POST /api/accounts 提交明文 RefreshToken + 自定义 ClientID 落库，校验自动记住全局 ClientID 与返回脱敏
	createBody := `{
		"email": "direct.import@outlook.com",
		"provider": "outlook",
		"auth_type": "oauth2",
		"oauth_client_id": "55555555-6666-7777-8888-999999999999",
		"oauth_refresh_token": "M.C5xx_direct_refresh_secret_token",
		"enabled": false
	}`
	respCreate, err := http.Post(ts.URL+"/api/accounts", "application/json", strings.NewReader(createBody))
	if err != nil {
		t.Fatal(err)
	}
	var createdBuf bytes.Buffer
	_, _ = createdBuf.ReadFrom(respCreate.Body)
	_ = respCreate.Body.Close()
	if respCreate.StatusCode != http.StatusCreated {
		t.Fatalf("POST /api/accounts OAuth2 应返回 201，实际 %d: %s", respCreate.StatusCode, createdBuf.String())
	}
	if strings.Contains(createdBuf.String(), "M.C5xx_direct_refresh_secret_token") {
		t.Fatalf("创建响应绝不应回显 RefreshToken 明文: %s", createdBuf.String())
	}

	respSettings, err := http.Get(ts.URL + "/api/settings")
	if err != nil {
		t.Fatal(err)
	}
	defer respSettings.Body.Close()
	var settingsWrap struct {
		Settings store.SystemSettings `json:"settings"`
	}
	if err := json.NewDecoder(respSettings.Body).Decode(&settingsWrap); err != nil {
		t.Fatal(err)
	}
	if settingsWrap.Settings.OutlookClientID != "55555555-6666-7777-8888-999999999999" {
		t.Fatalf("首个 OAuth2 账号落库后应自动记住全局 outlook_client_id，实际=%q", settingsWrap.Settings.OutlookClientID)
	}

	// 5. 测试 /api/accounts/batch (verify=false) 批量导入 Outlook OAuth2 4列格式 + M365 自定义域名默认网关
	batchPayload := map[string]any{
		"lines": "batch1@hotmail.com----pass----M.C5xx_batch_tok_111111----66666666-7777-8888-9999-000000000000\n" +
			"batch2@corp-example.com----M.C5xx_batch_tok_222222----77777777-8888-9999-0000-111111111111",
		"verify":  false,
		"enabled": false,
	}
	batchBytes, _ := json.Marshal(batchPayload)
	respBatch, err := http.Post(ts.URL+"/api/accounts/batch", "application/json", bytes.NewReader(batchBytes))
	if err != nil {
		t.Fatal(err)
	}
	defer respBatch.Body.Close()
	var batchRes struct {
		CreatedCount int `json:"created_count"`
		FailedCount  int `json:"failed_count"`
		Failed       []struct {
			Line  string `json:"line"`
			Error string `json:"error"`
		} `json:"failed"`
	}
	if err := json.NewDecoder(respBatch.Body).Decode(&batchRes); err != nil {
		t.Fatal(err)
	}
	if batchRes.CreatedCount != 2 || len(batchRes.Failed) != 0 {
		t.Fatalf("批量导入 Outlook OAuth2 失败: %+v", batchRes)
	}
	accs, err := st.ListAccounts()
	if err != nil {
		t.Fatal(err)
	}
	var foundCorp bool
	for _, a := range accs {
		if a.Email == "batch2@corp-example.com" {
			foundCorp = true
			if a.AuthType != store.AuthTypeOAuth2 || a.IMAPHost != "outlook.office365.com" || !a.HasOAuthToken {
				t.Fatalf("M365 企业域名批量导入字段不符合预期: %+v", a)
			}
		}
	}
	if !foundCorp {
		t.Fatalf("批量导入未找到 batch2@corp-example.com")
	}
}

func TestServerOutlookOAuthRedirectURIAndCallbackValidation(t *testing.T) {
	_, ts, _ := setupOAuthServerTest(t)

	// 1. 非白名单 redirect_uri 必须返回 HTTP 400
	badRedirectBody := `{
		"mode": "pkce",
		"client_id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		"redirect_uri": "https://evil.example.com/callback",
		"proxy_mode": "direct"
	}`
	respBad, err := http.Post(ts.URL+"/api/oauth/outlook/start", "application/json", strings.NewReader(badRedirectBody))
	if err != nil {
		t.Fatal(err)
	}
	_ = respBad.Body.Close()
	if respBad.StatusCode != http.StatusBadRequest {
		t.Fatalf("非法 redirect_uri 应返回 400，实际 %d", respBad.StatusCode)
	}

	// 2. 启动合法 nativeclient redirect_uri PKCE Flow，并验证手动回调缺 state / 空体返回 400
	okStartBody := `{
		"mode": "pkce",
		"client_id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		"redirect_uri": "https://login.microsoftonline.com/common/oauth2/nativeclient",
		"proxy_mode": "direct"
	}`
	respOK, err := http.Post(ts.URL+"/api/oauth/outlook/start", "application/json", strings.NewReader(okStartBody))
	if err != nil {
		t.Fatal(err)
	}
	var snap mail.OutlookAuthFlowSnapshot
	if err := json.NewDecoder(respOK.Body).Decode(&snap); err != nil {
		t.Fatal(err)
	}
	_ = respOK.Body.Close()
	if respOK.StatusCode != http.StatusOK || snap.FlowID == "" {
		t.Fatalf("合法 nativeclient redirect_uri 应成功，status=%d snap=%+v", respOK.StatusCode, snap)
	}

	// 空 callback_url_or_code 应返回 400
	respEmpty, err := http.Post(ts.URL+"/api/oauth/outlook/flow/"+snap.FlowID+"/callback", "application/json", strings.NewReader(`{"callback_url_or_code":"  "}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = respEmpty.Body.Close()
	if respEmpty.StatusCode != http.StatusBadRequest {
		t.Fatalf("空回调提交应返回 400，实际 %d", respEmpty.StatusCode)
	}

	// 带完整 URL 但缺少 state 必须返回 400
	respNoState, err := http.Post(ts.URL+"/api/oauth/outlook/flow/"+snap.FlowID+"/callback", "application/json", strings.NewReader(`{"callback_url_or_code":"http://localhost:8080/?code=abc"}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = respNoState.Body.Close()
	if respNoState.StatusCode != http.StatusBadRequest {
		t.Fatalf("缺少 state 的回调 URL 应返回 400，实际 %d", respNoState.StatusCode)
	}
}

func TestServerGoogleOAuthRoutesSettingsMaskAndAccountImport(t *testing.T) {
	_, ts, st := setupOAuthServerTest(t)

	googleClientID := "1234567890-route.apps.googleusercontent.com"
	googleClientSecret := "GOCSPX-route-secret"

	// 1. 未配置 Google Client Secret 时创建 Google OAuth2 账号应返回清晰错误
	missingSecretBody := map[string]any{
		"email":               "missing@gmail.com",
		"provider":            "gmail",
		"auth_type":           "oauth2",
		"oauth_provider":      "google",
		"oauth_client_id":     googleClientID,
		"oauth_refresh_token": "1//0g-route-missing-secret-refresh-token-abcdefgh",
		"proxy_mode":          "direct",
		"enabled":             false,
	}
	mb, _ := json.Marshal(missingSecretBody)
	missingResp, err := http.Post(ts.URL+"/api/accounts", "application/json", bytes.NewReader(mb))
	if err != nil {
		t.Fatal(err)
	}
	missingRaw, _ := io.ReadAll(missingResp.Body)
	_ = missingResp.Body.Close()
	if missingResp.StatusCode < 400 || !strings.Contains(string(missingRaw), "Client Secret") {
		t.Fatalf("缺 Google Client Secret 创建账号应报明确错误，status=%d body=%s", missingResp.StatusCode, string(missingRaw))
	}

	// 2. 设置接口：Google Client Secret 加密保存、GET/PUT 脱敏、空值保留、CLEAR 清空
	settingsGet, err := http.Get(ts.URL + "/api/settings")
	if err != nil {
		t.Fatal(err)
	}
	var getWrap struct {
		Settings store.SystemSettings `json:"settings"`
	}
	if err := json.NewDecoder(settingsGet.Body).Decode(&getWrap); err != nil {
		t.Fatal(err)
	}
	_ = settingsGet.Body.Close()
	if getWrap.Settings.HasGoogleClientSecret || getWrap.Settings.GoogleClientSecret != "" {
		t.Fatalf("初始设置不应含 Google Secret: %+v", getWrap.Settings)
	}

	putSettings := func(body string) store.SystemSettings {
		req, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/settings", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("PUT /api/settings 失败: %d %s", resp.StatusCode, string(raw))
		}
		if strings.Contains(string(raw), googleClientSecret) {
			t.Fatalf("设置接口响应不得回显 Google Client Secret 明文: %s", string(raw))
		}
		var wrap struct {
			Settings store.SystemSettings `json:"settings"`
		}
		if err := json.Unmarshal(raw, &wrap); err != nil {
			t.Fatal(err)
		}
		return wrap.Settings
	}

	putSettings(`{"google_client_id":"` + googleClientID + `","google_client_secret":"` + googleClientSecret + `"}`)
	savedCfg, err := st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if savedCfg.GoogleClientID != googleClientID || savedCfg.GoogleClientSecret != googleClientSecret || !savedCfg.HasGoogleClientSecret {
		t.Fatalf("Google 配置未加密保存: %+v", savedCfg)
	}

	// 空 secret 保留原值
	putSettings(`{"google_client_id":"` + googleClientID + `","outlook_client_id":"11111111-2222-3333-4444-555555555555","outlook_tenant":"common"}`)
	savedCfg, _ = st.GetSettings()
	if savedCfg.GoogleClientSecret != googleClientSecret {
		t.Fatalf("PUT 空 google_client_secret 应保留原加密密钥，got=%q", savedCfg.GoogleClientSecret)
	}
	setResp, err := http.Get(ts.URL + "/api/settings")
	if err != nil {
		t.Fatal(err)
	}
	var maskedWrap struct {
		Settings store.SystemSettings `json:"settings"`
	}
	if err := json.NewDecoder(setResp.Body).Decode(&maskedWrap); err != nil {
		t.Fatal(err)
	}
	_ = setResp.Body.Close()
	if maskedWrap.Settings.GoogleClientSecret != "" || !maskedWrap.Settings.HasGoogleClientSecret {
		t.Fatalf("GET /api/settings 应脱敏 Google Client Secret 并返回 has_google_client_secret=true: %+v", maskedWrap.Settings)
	}

	// 3. /api/oauth/google 路由端到端：start -> flow -> 本地/手动回调 -> ticket -> 创建账号 -> cancel
	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path != "/token" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.FormValue("client_id") != googleClientID || r.FormValue("client_secret") != googleClientSecret {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_client"})
			return
		}
		switch r.FormValue("grant_type") {
		case "authorization_code":
			if r.FormValue("code_verifier") == "" || r.FormValue("code") == "" {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_request"})
				return
			}
			idTok := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none","typ":"JWT"}`)) + "." +
				base64.RawURLEncoding.EncodeToString([]byte(`{"email":"route@gmail.com"}`)) + ".sig"
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "Bearer",
				"scope":         "https://mail.google.com/ openid email profile",
				"expires_in":    3600,
				"access_token":  "ya29.route-access-token",
				"refresh_token": "1//0g-route-refresh-token-abcdefghijkl",
				"id_token":      idTok,
			})
		case "refresh_token":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "Bearer",
				"scope":         r.FormValue("scope"),
				"expires_in":    3600,
				"access_token":  "ya29.route-refreshed-token",
				"refresh_token": "1//0g-route-rotated-refresh-token-abcdefgh",
			})
		default:
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "unsupported_grant_type"})
		}
	}))
	defer mockSrv.Close()
	restoreGoogle := mail.SetGoogleOAuthBaseURLForTest(mockSrv.URL)
	defer restoreGoogle()

	startPayload, _ := json.Marshal(map[string]any{
		"email":         "route@gmail.com",
		"client_id":     googleClientID,
		"client_secret": googleClientSecret,
		"proxy_mode":    "direct",
	})
	startResp, err := http.Post(ts.URL+"/api/oauth/google/start", "application/json", bytes.NewReader(startPayload))
	if err != nil {
		t.Fatal(err)
	}
	var snap mail.OAuthFlowSnapshot
	if err := json.NewDecoder(startResp.Body).Decode(&snap); err != nil {
		t.Fatal(err)
	}
	_ = startResp.Body.Close()
	if startResp.StatusCode != http.StatusOK || snap.FlowID == "" || snap.AuthURL == "" || snap.RedirectURI == "" {
		t.Fatalf("POST /api/oauth/google/start 失败: status=%d snap=%+v", startResp.StatusCode, snap)
	}
	authU, err := url.Parse(snap.AuthURL)
	if err != nil {
		t.Fatal(err)
	}
	state := authU.Query().Get("state")

	flowResp, err := http.Get(ts.URL + "/api/oauth/google/flows/" + snap.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	var flowSnap mail.OAuthFlowSnapshot
	_ = json.NewDecoder(flowResp.Body).Decode(&flowSnap)
	_ = flowResp.Body.Close()
	if flowResp.StatusCode != http.StatusOK || flowSnap.Status != "pending" {
		t.Fatalf("GET /api/oauth/google/flows/{id} 异常: status=%d snap=%+v", flowResp.StatusCode, flowSnap)
	}

	cbResp, err := http.Get(snap.RedirectURI + "?code=route-code&state=" + url.QueryEscape(state))
	if err != nil {
		t.Fatal(err)
	}
	_ = cbResp.Body.Close()
	if cbResp.StatusCode != http.StatusOK {
		t.Fatalf("Google 本地回调失败: %d", cbResp.StatusCode)
	}

	flowResp2, err := http.Get(ts.URL + "/api/oauth/google/flows/" + snap.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	var authSnap mail.OAuthFlowSnapshot
	_ = json.NewDecoder(flowResp2.Body).Decode(&authSnap)
	_ = flowResp2.Body.Close()
	if authSnap.Status != "authorized" || authSnap.OAuthTicket == "" || authSnap.ResolvedEmail != "route@gmail.com" {
		t.Fatalf("Google 授权流未完成: %+v", authSnap)
	}
	if strings.Contains(authSnap.OAuthTicket, "ya29.") {
		t.Fatalf("OAuthTicket 不应包含原始 access token")
	}

	// 空回调请求返回 400
	emptyCbResp, err := http.Post(ts.URL+"/api/oauth/google/flows/"+snap.FlowID+"/callback", "application/json", strings.NewReader(`{"callback_url_or_code":"  "}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = emptyCbResp.Body.Close()
	if emptyCbResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("空 Google callback 应返回 400，实际 %d", emptyCbResp.StatusCode)
	}

	// 用谷歌票据创建账号
	createPayload, _ := json.Marshal(map[string]any{
		"email":        "route@gmail.com",
		"provider":     "gmail",
		"oauth_ticket": authSnap.OAuthTicket,
		"proxy_mode":   "direct",
		"enabled":      false,
	})
	createResp, err := http.Post(ts.URL+"/api/accounts", "application/json", bytes.NewReader(createPayload))
	if err != nil {
		t.Fatal(err)
	}
	createRaw, _ := io.ReadAll(createResp.Body)
	_ = createResp.Body.Close()
	if createResp.StatusCode != http.StatusCreated {
		t.Fatalf("Google ticket 创建账号失败: %d %s", createResp.StatusCode, string(createRaw))
	}
	if strings.Contains(string(createRaw), "1//0g-route-refresh-token") || strings.Contains(string(createRaw), googleClientSecret) {
		t.Fatalf("账号创建响应不应回显敏感凭证: %s", string(createRaw))
	}
	accs, err := st.ListAccounts()
	if err != nil {
		t.Fatal(err)
	}
	var googleAcc *store.Account
	for i := range accs {
		if accs[i].Email == "route@gmail.com" {
			googleAcc = &accs[i]
			break
		}
	}
	if googleAcc == nil || googleAcc.AuthType != store.AuthTypeOAuth2 || googleAcc.OAuthProvider != "google" ||
		googleAcc.IMAPHost != "imap.gmail.com" || !googleAcc.HasOAuthToken {
		t.Fatalf("Google 授权创建账号字段异常: %+v", googleAcc)
	}
	accCred, err := st.DecryptAccountOAuth(googleAcc)
	if err != nil {
		t.Fatalf("解密 Google 账号凭证失败: %v", err)
	}
	if accCred.Provider != "google" || accCred.ClientID != googleClientID || accCred.ClientSecret != googleClientSecret ||
		accCred.RefreshToken != "1//0g-route-refresh-token-abcdefghijkl" {
		t.Fatalf("Google 账号凭证字段异常: %+v", accCred)
	}

	// 取消授权流
	cancelPayload, _ := json.Marshal(map[string]any{
		"email":         "route@gmail.com",
		"client_id":     googleClientID,
		"client_secret": googleClientSecret,
		"proxy_mode":    "direct",
	})
	cancelStart, err := http.Post(ts.URL+"/api/oauth/google/start", "application/json", bytes.NewReader(cancelPayload))
	if err != nil {
		t.Fatal(err)
	}
	var cancelSnap mail.OAuthFlowSnapshot
	_ = json.NewDecoder(cancelStart.Body).Decode(&cancelSnap)
	_ = cancelStart.Body.Close()
	cancelResp, err := http.Post(ts.URL+"/api/oauth/google/flows/"+cancelSnap.FlowID+"/cancel", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = cancelResp.Body.Close()
	if cancelResp.StatusCode != http.StatusOK {
		t.Fatalf("取消 Google 授权流失败: %d", cancelResp.StatusCode)
	}
	cancelGet, err := http.Get(ts.URL + "/api/oauth/google/flows/" + cancelSnap.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	var cancelledSnap mail.OAuthFlowSnapshot
	_ = json.NewDecoder(cancelGet.Body).Decode(&cancelledSnap)
	_ = cancelGet.Body.Close()
	if cancelledSnap.Status != "cancelled" {
		t.Fatalf("Google 授权流取消后状态应为 cancelled: %+v", cancelledSnap)
	}
	unknownResp, err := http.Get(ts.URL + "/api/oauth/google/flows/not-exist-id")
	if err != nil {
		t.Fatal(err)
	}
	_ = unknownResp.Body.Close()
	if unknownResp.StatusCode != http.StatusNotFound {
		t.Fatalf("未知 Google 授权流应返回 404，实际 %d", unknownResp.StatusCode)
	}

	// 4. 批量导入：4 列 Google 元组 + 2 列系统设置回退
	batchPayload := map[string]any{
		"lines": "gbatch@gmail.com----" + googleClientID + "----GOCSPX-batch-row-secret----1//0g-batch-refresh-token-abcdefghijkl\n" +
			"gfallback@gmail.com----1//0g-fallback-refresh-token-abcdefghijklmn",
		"verify":  false,
		"enabled": false,
	}
	batchBytes, _ := json.Marshal(batchPayload)
	batchResp, err := http.Post(ts.URL+"/api/accounts/batch", "application/json", bytes.NewReader(batchBytes))
	if err != nil {
		t.Fatal(err)
	}
	var batchRes struct {
		CreatedCount int `json:"created_count"`
		FailedCount  int `json:"failed_count"`
		Failed       []struct {
			Line  string `json:"line"`
			Error string `json:"error"`
		} `json:"failed"`
	}
	if err := json.NewDecoder(batchResp.Body).Decode(&batchRes); err != nil {
		t.Fatal(err)
	}
	_ = batchResp.Body.Close()
	if batchRes.CreatedCount != 2 || len(batchRes.Failed) != 0 {
		t.Fatalf("Google 批量导入失败: %+v", batchRes)
	}
	allAccs, _ := st.ListAccounts()
	for _, email := range []string{"gbatch@gmail.com", "gfallback@gmail.com"} {
		var found *store.Account
		for i := range allAccs {
			if allAccs[i].Email == email {
				found = &allAccs[i]
				break
			}
		}
		if found == nil || found.AuthType != store.AuthTypeOAuth2 || found.OAuthProvider != "google" ||
			found.IMAPHost != "imap.gmail.com" || !found.HasOAuthToken {
			t.Fatalf("Google 批量导入账号 %s 字段异常: %+v", email, found)
		}
		cred, err := st.DecryptAccountOAuth(found)
		if err != nil {
			t.Fatalf("解密 %s 失败: %v", email, err)
		}
		if cred.Provider != "google" || cred.ClientID != googleClientID || cred.ClientSecret == "" {
			t.Fatalf("Google 批量导入账号 %s 凭证异常: %+v", email, cred)
		}
		if email == "gbatch@gmail.com" && cred.ClientSecret != "GOCSPX-batch-row-secret" {
			t.Fatalf("行内 Google Client Secret 优先失败: %+v", cred)
		}
		if email == "gfallback@gmail.com" && cred.ClientSecret != googleClientSecret {
			t.Fatalf("系统设置 Google Client Secret 回退失败: %+v", cred)
		}
	}

	// 5. CLEAR 清空 Google Client Secret
	putSettings(`{"google_client_id":"` + googleClientID + `","google_client_secret":"CLEAR"}`)
	clearedCfg, _ := st.GetSettings()
	if clearedCfg.GoogleClientSecret != "" || clearedCfg.HasGoogleClientSecret {
		t.Fatalf("CLEAR 未清空 Google Client Secret: %+v", clearedCfg)
	}
}
