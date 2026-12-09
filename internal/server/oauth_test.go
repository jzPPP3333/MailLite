package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
