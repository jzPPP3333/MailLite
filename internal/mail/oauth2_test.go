package mail

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func buildFakeJWTWithEmail(email string) string {
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none","typ":"JWT"}`))
	payloadBytes, _ := json.Marshal(map[string]string{
		"email":              email,
		"preferred_username": email,
	})
	payload := base64.RawURLEncoding.EncodeToString(payloadBytes)
	return header + "." + payload + ".sig"
}

func setupMailOAuthTestEnv(t *testing.T) (*store.Store, *Manager, string) {
	t.Helper()
	dir := t.TempDir()
	attDir := filepath.Join(dir, "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "oauth_test.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	mgr := NewManager(st, notify.NewHub(), attDir)
	t.Cleanup(mgr.Stop)
	return st, mgr, dir
}

func generateLoopbackTLSConfig(t *testing.T) (*tls.Config, *x509.CertPool) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1001),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		NotBefore:    time.Now().Add(-1 * time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames:     []string{"localhost"},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	srvCfg := &tls.Config{
		Certificates: []tls.Certificate{{
			Certificate: [][]byte{der},
			PrivateKey:  priv,
		}},
		MinVersion: tls.VersionTLS12,
	}
	return srvCfg, pool
}

func TestXOAuth2ClientSASLAndChallengeCapture(t *testing.T) {
	cli := NewXOAuth2Client("Alice@Outlook.com", "tok-123")
	mech, initialResp, err := cli.Start()
	if err != nil {
		t.Fatalf("Start 失败: %v", err)
	}
	if mech != "XOAUTH2" {
		t.Fatalf("unexpected mech %q", mech)
	}
	wantResp := "user=Alice@Outlook.com\x01auth=Bearer tok-123\x01\x01"
	if string(initialResp) != wantResp {
		t.Fatalf("initialResp mismatch: got %q, want %q", string(initialResp), wantResp)
	}

	// 验证服务器下发失败挑战（go-imap 已提前做过 base64 解码或传原文）时返回空切片不断开状态机并记录诊断
	rawChallenge := `{"status":"400","schemes":"Bearer","scope":"https://outlook.office.com/IMAP.AccessAsUser.All"}`
	nextBytes, nextErr := cli.Next([]byte(rawChallenge))
	if nextErr != nil {
		t.Fatalf("Next 返回意外 error（会破坏 IMAP SASL 同步）: %v", nextErr)
	}
	if len(nextBytes) != 0 {
		t.Fatalf("Next 应返回空字节响应，got %q", string(nextBytes))
	}
	if cli.LastChallenge() != rawChallenge {
		t.Fatalf("LastChallenge mismatch: got %q, want %q", cli.LastChallenge(), rawChallenge)
	}
}

func TestDefaultOutlookScopesAndRefreshCandidates(t *testing.T) {
	imapOnly := DefaultOutlookScopes(false)
	if !strings.Contains(imapOnly, ScopeOutlookIMAP) || strings.Contains(imapOnly, "graph.microsoft.com") {
		t.Fatalf("IMAP-only scopes invalid: %q", imapOnly)
	}
	if strings.Contains(imapOnly, ScopeOutlookSMTP) {
		t.Fatalf("includeSMTP=false 不应包含 SMTP.Send: %q", imapOnly)
	}

	withSMTP := DefaultOutlookScopes(true)
	if config.IsLite {
		if strings.Contains(withSMTP, ScopeOutlookSMTP) {
			t.Fatalf("Lite 版绝不应申请 SMTP.Send 作用域: %q", withSMTP)
		}
	} else {
		if !strings.Contains(withSMTP, ScopeOutlookSMTP) {
			t.Fatalf("Full 版 includeSMTP=true 应包含 SMTP.Send: %q", withSMTP)
		}
	}

	cands := buildRefreshScopeCandidates(ScopeOutlookIMAP + " " + ScopeOutlookSMTP + " offline_access")
	if len(cands) < 2 {
		t.Fatalf("含 SMTP 作用域时应生成回退仅 IMAP 的候选列表，got %v", cands)
	}
	if strings.Contains(cands[len(cands)-1], ScopeOutlookSMTP) {
		t.Fatalf("最后一个回退候选作用域不应包含 SMTP.Send: %q", cands[len(cands)-1])
	}
}

func TestOutlookPKCEAndDeviceCodeFlowsWithMockOAuthServer(t *testing.T) {
	_, mgr, _ := setupMailOAuthTestEnv(t)

	var devicePollCount atomic.Int32
	clientID := "11111111-2222-3333-4444-555555555555"

	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		switch {
		case strings.HasSuffix(r.URL.Path, "/oauth2/v2.0/devicecode"):
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"device_code":      "dev-code-001",
				"user_code":        "WXYZ1234",
				"verification_uri": "https://microsoft.com/devicelogin",
				"expires_in":       300,
				"interval":         1,
			})
		case strings.HasSuffix(r.URL.Path, "/oauth2/v2.0/token"):
			grantType := r.FormValue("grant_type")
			w.Header().Set("Content-Type", "application/json")
			switch grantType {
			case "authorization_code":
				code := r.FormValue("code")
				if code == "" || r.FormValue("code_verifier") == "" || r.FormValue("client_id") != clientID {
					w.WriteHeader(http.StatusBadRequest)
					_ = json.NewEncoder(w).Encode(map[string]string{
						"error":             "invalid_request",
						"error_description": "missing code or pkce verifier",
					})
					return
				}
				// 验证 redirect_uri 为根路径 http://localhost:<port> 无 /callback 尾巴
				ru, _ := url.Parse(r.FormValue("redirect_uri"))
				if ru == nil || ru.Path != "" && ru.Path != "/" {
					w.WriteHeader(http.StatusBadRequest)
					_ = json.NewEncoder(w).Encode(map[string]string{
						"error":             "invalid_client",
						"error_description": "unexpected redirect_uri path: " + r.FormValue("redirect_uri"),
					})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"token_type":    "Bearer",
					"scope":         DefaultOutlookScopes(true),
					"expires_in":    3600,
					"access_token":  "pkce-access-" + code,
					"refresh_token": "M.C5xx_pkce_refresh_" + code,
					"id_token":      buildFakeJWTWithEmail("alice.pkce@outlook.com"),
				})
			case "urn:ietf:params:oauth:grant-type:device_code":
				n := devicePollCount.Add(1)
				if n == 1 {
					w.WriteHeader(http.StatusBadRequest)
					_ = json.NewEncoder(w).Encode(map[string]string{
						"error":             "authorization_pending",
						"error_description": "waiting for user",
					})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"token_type":    "Bearer",
					"scope":         DefaultOutlookScopes(false),
					"expires_in":    3600,
					"access_token":  "device-access-ok",
					"refresh_token": "M.C5xx_device_refresh_ok",
					"id_token":      buildFakeJWTWithEmail("bob.device@hotmail.com"),
				})
			default:
				w.WriteHeader(http.StatusBadRequest)
			}
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer mockSrv.Close()

	origBase := outlookOAuthBaseURL
	origPollInterval := oauthMinDevicePollInterval
	outlookOAuthBaseURL = mockSrv.URL
	oauthMinDevicePollInterval = 20 * time.Millisecond
	defer func() {
		mgr.Stop()
		outlookOAuthBaseURL = origBase
		oauthMinDevicePollInterval = origPollInterval
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// 1. 测试 PKCE 本地回跳回调完整流程 + Ticket 读写语义
	includeSMTP := true
	snap, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:        "pkce",
		ClientID:    clientID,
		Tenant:      "common",
		ProxyMode:   "direct",
		IncludeSMTP: &includeSMTP,
	})
	if err != nil {
		t.Fatalf("StartOutlookOAuthFlow(pkce) 失败: %v", err)
	}
	if snap.Status != "pending" || snap.AuthURL == "" || snap.RedirectURI == "" {
		t.Fatalf("unexpected pkce snapshot: %+v", snap)
	}
	authURL, err := url.Parse(snap.AuthURL)
	if err != nil {
		t.Fatal(err)
	}
	stateVal := authURL.Query().Get("state")
	if stateVal == "" || authURL.Query().Get("code_challenge_method") != "S256" {
		t.Fatalf("AuthURL 缺少 PKCE 必要参数: %s", snap.AuthURL)
	}
	if strings.Contains(authURL.Query().Get("scope"), "graph.microsoft.com") {
		t.Fatalf("AuthURL 绝不应混入 Graph 作用域: %s", snap.AuthURL)
	}

	// 模拟用户浏览器完成微软授权并重定向回本地回环地址
	cbURL := snap.RedirectURI + "?code=auth-code-777&state=" + url.QueryEscape(stateVal)
	cbResp, err := http.Get(cbURL)
	if err != nil {
		t.Fatalf("访问本地 PKCE 回调失败: %v", err)
	}
	cbBody, _ := io.ReadAll(cbResp.Body)
	_ = cbResp.Body.Close()
	if cbResp.StatusCode != http.StatusOK || !strings.Contains(string(cbBody), "授权成功") {
		t.Fatalf("回调页异常 status=%d body=%s", cbResp.StatusCode, string(cbBody))
	}

	gotSnap, err := mgr.GetOutlookOAuthFlow(snap.FlowID)
	if err != nil {
		t.Fatalf("GetOutlookOAuthFlow 失败: %v", err)
	}
	if gotSnap.Status != "authorized" || gotSnap.OAuthTicket == "" || gotSnap.ResolvedEmail != "alice.pkce@outlook.com" {
		t.Fatalf("PKCE 回调后快照不符合预期: %+v", gotSnap)
	}
	if cred1, em1, err := mgr.PeekOAuthTicket(gotSnap.OAuthTicket); err != nil || em1 != "alice.pkce@outlook.com" || cred1.RefreshToken != "M.C5xx_pkce_refresh_auth-code-777" {
		t.Fatalf("PeekOAuthTicket 异常: cred=%+v email=%q err=%v", cred1, em1, err)
	}
	if _, _, err := mgr.ConsumeOAuthTicket(gotSnap.OAuthTicket); err != nil {
		t.Fatalf("ConsumeOAuthTicket 失败: %v", err)
	}
	if _, _, err := mgr.PeekOAuthTicket(gotSnap.OAuthTicket); err == nil {
		t.Fatalf("已消费的票据不应再次读取成功")
	}

	// 2. 测试 PKCE State 防护 + 手动粘贴回调 URL 兜底
	snap2, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:      "pkce",
		ClientID:  clientID,
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("StartOutlookOAuthFlow(pkce-2) 失败: %v", err)
	}
	if _, err := mgr.CompleteOutlookAuthCodeCallback(ctx, snap2.FlowID, "http://localhost:9999/?code=x&state=wrong-state"); err == nil {
		t.Fatalf("错误 state 必须被拦截拒绝")
	}
	manualDone, err := mgr.CompleteOutlookAuthCodeCallback(ctx, snap2.FlowID, "manual-raw-code-888")
	if err != nil || manualDone.Status != "authorized" || manualDone.OAuthTicket == "" {
		t.Fatalf("手动粘贴裸授权码应完成授权: snap=%+v err=%v", manualDone, err)
	}

	// 3. 测试 Device Code Flow（先 pending 后成功）
	devSnap, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:      "device_code",
		ClientID:  clientID,
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("StartOutlookOAuthFlow(device_code) 失败: %v", err)
	}
	if devSnap.UserCode != "WXYZ1234" {
		t.Fatalf("unexpected device user_code: %+v", devSnap)
	}

	deadline := time.Now().Add(5 * time.Second)
	var finalDev OutlookAuthFlowSnapshot
	for time.Now().Before(deadline) {
		finalDev, err = mgr.GetOutlookOAuthFlow(devSnap.FlowID)
		if err == nil && finalDev.Status != "pending" {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if finalDev.Status != "authorized" || finalDev.ResolvedEmail != "bob.device@hotmail.com" || finalDev.OAuthTicket == "" {
		t.Fatalf("Device Code Flow 未如期授权完成: %+v", finalDev)
	}
}

func TestGetValidOAuthAccessTokenSingleflightRotationAndFallback(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)

	var mu sync.Mutex
	var tokenCalls int
	var seenScopes []string
	var failWithRevoked atomic.Bool
	var requireIMAPOnlyFallback atomic.Bool

	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		mu.Lock()
		tokenCalls++
		callNo := tokenCalls
		reqScope := r.FormValue("scope")
		seenScopes = append(seenScopes, reqScope)
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		if failWithRevoked.Load() {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error":             "invalid_grant",
				"error_description": "AADSTS70008: refresh token revoked",
				"error_codes":       []int{70008},
			})
			return
		}
		if requireIMAPOnlyFallback.Load() && strings.Contains(reqScope, ScopeOutlookSMTP) {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error":             "invalid_grant",
				"error_description": "AADSTS65001: user has not consented to SMTP.Send",
				"error_codes":       []int{65001},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"token_type":    "Bearer",
			"scope":         reqScope,
			"expires_in":    3600,
			"access_token":  fmt.Sprintf("fresh-acc-tok-%d", callNo),
			"refresh_token": fmt.Sprintf("M.C5xx_rotated-%d", callNo),
		})
	}))
	defer mockSrv.Close()

	origBase := outlookOAuthBaseURL
	origPollInterval := oauthMinDevicePollInterval
	outlookOAuthBaseURL = mockSrv.URL
	oauthMinDevicePollInterval = 20 * time.Millisecond
	defer func() {
		mgr.Stop()
		outlookOAuthBaseURL = origBase
		oauthMinDevicePollInterval = origPollInterval
	}()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "singleflight@outlook.com",
		Provider:          "outlook",
		IMAPHost:          "127.0.0.1",
		IMAPPort:          993,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "outlook",
		OAuthClientID:     "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		OAuthTenant:       "common",
		OAuthAccessToken:  "stale-soon-expiring",
		OAuthRefreshToken: "M.C5xx_initial",
		OAuthScope:        ScopeOutlookIMAP + " offline_access",
		OAuthExpiresAt:    time.Now().Add(30 * time.Second).UTC().Format(time.RFC3339), // 处于 2 分钟提前续期窗口内
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	// 1. 并发 8 路同时获取 token：必须只触发 1 次上游刷新且全部拿到最新 token
	const workers = 8
	var wg sync.WaitGroup
	tokens := make([]string, workers)
	errs := make([]error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			tok, _, e := mgr.GetValidOAuthAccessToken(context.Background(), acc, false)
			tokens[idx] = tok
			errs[idx] = e
		}(i)
	}
	wg.Wait()

	for i := 0; i < workers; i++ {
		if errs[i] != nil {
			t.Fatalf("goroutine %d 获取 token 失败: %v", i, errs[i])
		}
		if tokens[i] != "fresh-acc-tok-1" {
			t.Fatalf("goroutine %d token=%q, want fresh-acc-tok-1", i, tokens[i])
		}
	}
	mu.Lock()
	callsAfterFirst := tokenCalls
	mu.Unlock()
	if callsAfterFirst != 1 {
		t.Fatalf("单账户并发刷新应只触发 1 次上游请求，实际=%d", callsAfterFirst)
	}

	// 校验轮换后的新 RefreshToken 已加密写回 SQLite
	accLatest, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	savedCred, err := st.DecryptAccountOAuth(accLatest)
	if err != nil {
		t.Fatalf("DecryptAccountOAuth 失败: %v", err)
	}
	if savedCred.RefreshToken != "M.C5xx_rotated-1" || savedCred.AccessToken != "fresh-acc-tok-1" {
		t.Fatalf("轮换后的 OAuth 凭证未正确落库: %+v", savedCred)
	}

	// 2. 验证带 SMTP.Send 的刷新遇 AADSTS65001 时自动降级回仅 IMAP 作用域重试
	requireIMAPOnlyFallback.Store(true)
	savedCred.Scope = ScopeOutlookIMAP + " " + ScopeOutlookSMTP + " offline_access"
	if err := st.SaveAccountOAuth(acc.ID, savedCred); err != nil {
		t.Fatal(err)
	}
	accLatest, err = st.GetAccount(acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	tok2, cred2, err := mgr.GetValidOAuthAccessToken(context.Background(), accLatest, true)
	if err != nil {
		t.Fatalf("scope 自动降级回仅 IMAP 应成功，实际报错: %v", err)
	}
	if !strings.HasPrefix(tok2, "fresh-acc-tok-") || strings.Contains(cred2.Scope, ScopeOutlookSMTP) {
		t.Fatalf("降级后 token/scope 不符: tok=%q scope=%q", tok2, cred2.Scope)
	}
	requireIMAPOnlyFallback.Store(false)

	// 3. 验证撤销/永久失效错误归类 IsOAuthReauthRequired == true
	failWithRevoked.Store(true)
	_, _, revErr := mgr.GetValidOAuthAccessToken(context.Background(), accLatest, true)
	if revErr == nil || !IsOAuthReauthRequired(revErr) {
		t.Fatalf("invalid_grant 必须被归类为 IsOAuthReauthRequired=true，实际 err=%v", revErr)
	}
}

func TestTestConnectionIMAPXOAuth2WithExpiredTokenForceRefreshRetry(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)

	// 启动模拟 Microsoft OAuth2 /token 接口
	var refreshedCount atomic.Int32
	oauthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		n := refreshedCount.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"token_type":    "Bearer",
			"scope":         DefaultOutlookScopes(false),
			"expires_in":    3600,
			"access_token":  fmt.Sprintf("fresh-imap-token-%d", n),
			"refresh_token": fmt.Sprintf("M.C5xx_imap_rot-%d", n),
		})
	}))
	defer oauthSrv.Close()

	origBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = oauthSrv.URL
	defer func() {
		mgr.Stop()
		outlookOAuthBaseURL = origBase
	}()

	// 启动本地 TLS IMAP Mock Server，严格校验 SASL XOAUTH2 与挑战/重试闭环
	srvTLSCfg, certPool := generateLoopbackTLSConfig(t)
	origRootCAs := testIMAPTLSRootCAs
	testIMAPTLSRootCAs = certPool
	defer func() { testIMAPTLSRootCAs = origRootCAs }()

	ln, err := tls.Listen("tcp", "127.0.0.1:0", srvTLSCfg)
	if err != nil {
		t.Fatalf("tls.Listen 失败: %v", err)
	}
	defer ln.Close()
	imapPort := ln.Addr().(*net.TCPAddr).Port

	var authAttempts atomic.Int32
	go func() {
		for {
			conn, aErr := ln.Accept()
			if aErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.WriteString(c, "* OK [CAPABILITY IMAP4rev1 AUTH=XOAUTH2 IDLE] Mock Outlook IMAP ready\r\n")
				r := bufio.NewReader(c)
				for {
					line, rErr := r.ReadString('\n')
					if rErr != nil {
						return
					}
					trimmed := strings.TrimSpace(line)
					parts := strings.Fields(trimmed)
					if len(parts) < 2 {
						continue
					}
					tag := parts[0]
					cmd := strings.ToUpper(parts[1])
					switch cmd {
					case "AUTHENTICATE":
						attempt := authAttempts.Add(1)
						// go-imap 发送 AUTHENTICATE XOAUTH2 [initial-response]
						var b64Payload string
						if len(parts) >= 4 {
							b64Payload = parts[3]
						} else {
							_, _ = io.WriteString(c, "+ \r\n")
							respLine, _ := r.ReadString('\n')
							b64Payload = strings.TrimSpace(respLine)
						}
						rawSASL, _ := base64.StdEncoding.DecodeString(b64Payload)
						if attempt == 1 && strings.Contains(string(rawSASL), "stale-cached-token") {
							// 返回微软 XOAUTH2 典型失败 JSON challenge + 空响应结束后 NO
							ch := base64.StdEncoding.EncodeToString([]byte(`{"status":"401","schemes":"Bearer"}`))
							_, _ = io.WriteString(c, "+ "+ch+"\r\n")
							_, _ = r.ReadString('\n') // 吸收客户端空行
							_, _ = io.WriteString(c, tag+" NO [AUTHENTICATIONFAILED] expired access token\r\n")
							continue
						}
						if strings.Contains(string(rawSASL), "fresh-imap-token-1") {
							_, _ = io.WriteString(c, tag+" OK AUTHENTICATE completed\r\n")
						} else {
							_, _ = io.WriteString(c, tag+" NO [AUTHENTICATIONFAILED] unexpected token: "+string(rawSASL)+"\r\n")
						}
					case "CAPABILITY":
						_, _ = io.WriteString(c, "* CAPABILITY IMAP4rev1 AUTH=XOAUTH2 IDLE\r\n")
						_, _ = io.WriteString(c, tag+" OK CAPABILITY completed\r\n")
					case "SELECT", "EXAMINE":
						_, _ = io.WriteString(c, "* 7 EXISTS\r\n* 0 RECENT\r\n")
						_, _ = io.WriteString(c, tag+" OK [READ-ONLY] EXAMINE completed\r\n")
					case "LOGOUT":
						_, _ = io.WriteString(c, "* BYE closing\r\n")
						_, _ = io.WriteString(c, tag+" OK LOGOUT completed\r\n")
						return
					default:
						_, _ = io.WriteString(c, tag+" OK done\r\n")
					}
				}
			}(conn)
		}
	}()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "imap.oauth@outlook.com",
		Provider:          "outlook",
		IMAPHost:          "127.0.0.1",
		IMAPPort:          imapPort,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "outlook",
		OAuthClientID:     "11111111-2222-3333-4444-555555555555",
		OAuthTenant:       "common",
		OAuthAccessToken:  "stale-cached-token",
		OAuthRefreshToken: "M.C5xx_old",
		OAuthScope:        DefaultOutlookScopes(false),
		OAuthExpiresAt:    time.Now().Add(30 * time.Minute).UTC().Format(time.RFC3339), // 模拟尚未到预刷新时间但服务端提前拒收
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	res := mgr.TestConnection(context.Background(), TestConnectionInput{
		AccountID: acc.ID,
		Email:     acc.Email,
		Provider:  "outlook",
		IMAPHost:  "127.0.0.1",
		IMAPPort:  imapPort,
		AuthType:  store.AuthTypeOAuth2,
		ProxyMode: "direct",
	})
	if !res.Success {
		t.Fatalf("TestConnection 遇到失效缓存 AccessToken 时应自动强刷并二次认证成功，实际失败: %+v", res)
	}
	if res.MessageCount != 7 || !res.SupportsIdle || res.AuthType != store.AuthTypeOAuth2 {
		t.Fatalf("TestConnection 结果不完整: %+v", res)
	}
	if authAttempts.Load() < 2 || refreshedCount.Load() != 1 {
		t.Fatalf("预期触发 1 次 forceRefresh 与 2 次 IMAP 认证，实际 authAttempts=%d refreshed=%d", authAttempts.Load(), refreshedCount.Load())
	}

	// 验证强刷后的新令牌已持久化至数据库
	accLatest, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	savedCred, err := st.DecryptAccountOAuth(accLatest)
	if err != nil {
		t.Fatal(err)
	}
	if savedCred.AccessToken != "fresh-imap-token-1" || savedCred.RefreshToken != "M.C5xx_imap_rot-1" {
		t.Fatalf("强刷回写的新令牌不正确: %+v", savedCred)
	}
}
