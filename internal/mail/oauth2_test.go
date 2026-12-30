package mail

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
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

func TestCleanupExpiredOAuthStateNoABBADeadlock(t *testing.T) {
	_, mgr, _ := setupMailOAuthTestEnv(t)

	// 模拟一个已过期但 pollDeviceCodeFlow 正在尝试调用 storeOAuthTicket 获取 m.oauthFlowMu 的场景
	// 旧实现中 cleanupExpiredOAuthStateLocked 持锁调用 fl.stop() 等待 <-pollDone 会触发 AB-BA 死锁
	entered := make(chan struct{})
	release := make(chan struct{})
	pollDone := make(chan struct{})

	fl := &outlookOAuthFlow{
		id:        "expired-deadlock-flow",
		mode:      "device_code",
		status:    "pending",
		createdAt: time.Now().UTC().Add(-2 * oauthFlowTTL),
		expiresAt: time.Now().UTC().Add(-1 * time.Minute),
		pollDone:  pollDone,
	}

	mgr.oauthFlowMu.Lock()
	mgr.oauthFlows = map[string]*outlookOAuthFlow{fl.id: fl}
	mgr.oauthTickets = map[string]*outlookOAuthTicket{}
	mgr.oauthFlowMu.Unlock()

	go func() {
		defer close(pollDone)
		close(entered)
		<-release
		_, _ = mgr.storeOAuthTicket(&store.OAuthCredentials{
			Provider:     "microsoft",
			ClientID:     "11111111-2222-3333-4444-555555555555",
			Tenant:       "common",
			RefreshToken: "rt-1",
			AccessToken:  "at-1",
		}, "deadlock@outlook.com")
	}()

	<-entered
	cleanupDone := make(chan struct{})
	go func() {
		defer close(cleanupDone)
		// PeekOAuthTicket 会触发 cleanupExpiredOAuthStateLocked 并在锁外 stopOAuthFlows
		_, _, _ = mgr.PeekOAuthTicket("non-existent-ticket")
	}()

	time.Sleep(30 * time.Millisecond)
	close(release)

	select {
	case <-cleanupDone:
	case <-time.After(3 * time.Second):
		t.Fatal("检测到 AB-BA 锁序死锁：cleanupExpiredOAuthStateLocked 阻塞超时")
	}
}

func TestTestConnectionEditOAuthLockRotationAndHostGuard(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)

	var refreshCalls atomic.Int32
	oauthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(40 * time.Millisecond)
		n := refreshCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"token_type":    "Bearer",
			"scope":         DefaultOutlookScopes(false),
			"expires_in":    3600,
			"access_token":  fmt.Sprintf("rot-access-%d", n),
			"refresh_token": fmt.Sprintf("M.C5xx_rot-%d", n),
		})
	}))
	defer oauthSrv.Close()

	origBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = oauthSrv.URL
	defer func() {
		mgr.Stop()
		outlookOAuthBaseURL = origBase
	}()

	// 本地 TLS IMAP Mock：接受任何 rot-access-* token
	srvTLSCfg, certPool := generateLoopbackTLSConfig(t)
	origRootCAs := testIMAPTLSRootCAs
	testIMAPTLSRootCAs = certPool
	defer func() { testIMAPTLSRootCAs = origRootCAs }()

	ln, err := tls.Listen("tcp", "127.0.0.1:0", srvTLSCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	imapPort := ln.Addr().(*net.TCPAddr).Port

	go func() {
		for {
			conn, aErr := ln.Accept()
			if aErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.WriteString(c, "* OK [CAPABILITY IMAP4rev1 AUTH=XOAUTH2 IDLE] ready\r\n")
				r := bufio.NewReader(c)
				for {
					line, rErr := r.ReadString('\n')
					if rErr != nil {
						return
					}
					parts := strings.Fields(strings.TrimSpace(line))
					if len(parts) < 2 {
						continue
					}
					tag, cmd := parts[0], strings.ToUpper(parts[1])
					switch cmd {
					case "AUTHENTICATE":
						_, _ = io.WriteString(c, tag+" OK AUTHENTICATE completed\r\n")
					case "CAPABILITY":
						_, _ = io.WriteString(c, "* CAPABILITY IMAP4rev1 AUTH=XOAUTH2 IDLE\r\n")
						_, _ = io.WriteString(c, tag+" OK CAPABILITY completed\r\n")
					case "SELECT", "EXAMINE":
						_, _ = io.WriteString(c, "* 3 EXISTS\r\n")
						_, _ = io.WriteString(c, tag+" OK EXAMINE completed\r\n")
					case "LOGOUT":
						_, _ = io.WriteString(c, tag+" OK bye\r\n")
						return
					default:
						_, _ = io.WriteString(c, tag+" OK\r\n")
					}
				}
			}(conn)
		}
	}()

	disabled := false
	clientID := "11111111-2222-3333-4444-555555555555"
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "edit.oauth@outlook.com",
		Provider:          "outlook",
		IMAPHost:          "127.0.0.1",
		IMAPPort:          imapPort,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     clientID,
		OAuthTenant:       "common",
		OAuthAccessToken:  "expiring-soon",
		OAuthRefreshToken: "M.C5xx_init",
		OAuthScope:        DefaultOutlookScopes(false),
		OAuthExpiresAt:    time.Now().Add(10 * time.Second).UTC().Format(time.RFC3339),
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. 编辑表单回传相同 ClientID/Tenant 时，并发测试连接必须走单账号锁仅刷新 1 次并落库轮换 RefreshToken
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res := mgr.TestConnection(context.Background(), TestConnectionInput{
				AccountID:     acc.ID,
				Email:         acc.Email,
				Provider:      "outlook",
				IMAPHost:      "127.0.0.1",
				IMAPPort:      imapPort,
				AuthType:      store.AuthTypeOAuth2,
				OAuthClientID: clientID,
				OAuthTenant:   "common",
				ProxyMode:     "direct",
			})
			if !res.Success {
				t.Errorf("同配置编辑测试连接应成功，实际失败: %+v", res)
			}
		}()
	}
	wg.Wait()

	if refreshCalls.Load() != 1 {
		t.Fatalf("编辑表单未改动 OAuth 参数时应走单账号锁只刷新 1 次，实际=%d", refreshCalls.Load())
	}
	accLatest, _ := st.GetAccount(acc.ID)
	credAfter, _ := st.DecryptAccountOAuth(accLatest)
	if credAfter.RefreshToken != "M.C5xx_rot-1" {
		t.Fatalf("轮换后的 RefreshToken 未落库: %+v", credAfter)
	}

	// 2. 临时覆盖 Tenant（ClientID 不变）测试连接时，发生 RefreshToken 轮换必须持久化且不污染原有 Tenant
	resOverride := mgr.TestConnection(context.Background(), TestConnectionInput{
		AccountID:     acc.ID,
		Email:         acc.Email,
		Provider:      "outlook",
		IMAPHost:      "127.0.0.1",
		IMAPPort:      imapPort,
		AuthType:      store.AuthTypeOAuth2,
		OAuthClientID: clientID,
		OAuthTenant:   "organizations",
		ProxyMode:     "direct",
	})
	if !resOverride.Success {
		t.Fatalf("覆盖 Tenant 测试连接应成功: %+v", resOverride)
	}
	accLatest2, _ := st.GetAccount(acc.ID)
	credAfter2, _ := st.DecryptAccountOAuth(accLatest2)
	if credAfter2.RefreshToken != "M.C5xx_rot-2" || credAfter2.Tenant != "common" {
		t.Fatalf("覆盖分支轮换 RefreshToken 应落库且保留原 Tenant=common: %+v", credAfter2)
	}

	// 3. 修改 IMAPHost 为非微软官方域名时，禁止隐式复用已存 OAuth Token
	resEvilHost := mgr.TestConnection(context.Background(), TestConnectionInput{
		AccountID: acc.ID,
		Email:     acc.Email,
		Provider:  "outlook",
		IMAPHost:  "evil.attacker.invalid",
		IMAPPort:  993,
		AuthType:  store.AuthTypeOAuth2,
		ProxyMode: "direct",
	})
	if resEvilHost.Success || !strings.Contains(resEvilHost.Error, "修改了 IMAP 服务器地址") {
		t.Fatalf("修改 IMAPHost 为陌生域名必须拒绝隐式复用旧 Token，实际: %+v", resEvilHost)
	}

	// 4. 密码账号修改 IMAPHost 为陌生域名时，同样禁止隐式复用已存密码
	pwdAcc, err := st.CreateAccount(store.AccountInput{
		Email:     "pwd.guard@example.com",
		Provider:  "custom",
		IMAPHost:  "imap.example.com",
		IMAPPort:  993,
		AuthType:  store.AuthTypePassword,
		Password:  "top-secret-password",
		ProxyMode: "direct",
		Enabled:   &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	resEvilPwd := mgr.TestConnection(context.Background(), TestConnectionInput{
		AccountID: pwdAcc.ID,
		Email:     pwdAcc.Email,
		Provider:  "custom",
		IMAPHost:  "evil.attacker.invalid",
		IMAPPort:  993,
		AuthType:  store.AuthTypePassword,
		ProxyMode: "direct",
	})
	if resEvilPwd.Success || !strings.Contains(resEvilPwd.Error, "修改了 IMAP 服务器地址") {
		t.Fatalf("修改密码账号 IMAPHost 为陌生域名必须拒绝隐式复用旧密码，实际: %+v", resEvilPwd)
	}
}

func TestOutlookRedirectURIWhitelist(t *testing.T) {
	allowed := []string{
		"",
		"http://localhost",
		"http://localhost:8080",
		"http://localhost:8080/callback",
		"http://127.0.0.1:9001/cb",
		"http://[::1]:5173/oauth",
		"https://login.microsoftonline.com/common/oauth2/nativeclient",
	}
	for _, raw := range allowed {
		if _, err := validateOutlookRedirectURI(raw); err != nil {
			t.Fatalf("白名单 redirect_uri %q 应放行，实际报错: %v", raw, err)
		}
	}

	rejected := []string{
		"https://evil.example.com/callback",
		"http://localhost.evil.com/callback",
		"http://localhost@evil.com/callback",
		"http://127.0.0.1:99999/cb",
		"http://localhost:8080/?code=injected",
		"http://localhost:8080/#frag",
		"https://login.microsoftonline.com/common/oauth2/other",
		"javascript:alert(1)",
	}
	for _, raw := range rejected {
		if _, err := validateOutlookRedirectURI(raw); err == nil {
			t.Fatalf("非法 redirect_uri %q 必须被拒绝", raw)
		}
	}
}

func TestOutlookPKCEOneTimeStateConcurrencyManualValidationAndPortClose(t *testing.T) {
	_, mgr, _ := setupMailOAuthTestEnv(t)

	var tokenExchangeCalls atomic.Int32
	var failTokenExchange atomic.Bool
	clientID := "11111111-2222-3333-4444-555555555555"

	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/oauth2/v2.0/devicecode") {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"device_code":      "dc-guard",
				"user_code":        "GUARD123",
				"verification_uri": "https://microsoft.com/devicelogin",
				"expires_in":       300,
				"interval":         5,
			})
			return
		}
		if r.FormValue("grant_type") == "authorization_code" {
			tokenExchangeCalls.Add(1)
			time.Sleep(60 * time.Millisecond)
			if failTokenExchange.Load() {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]string{
					"error":             "invalid_grant",
					"error_description": "code expired",
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "Bearer",
				"scope":         DefaultOutlookScopes(false),
				"expires_in":    3600,
				"access_token":  "pkce-once-access",
				"refresh_token": "M.C5xx_pkce_once_refresh",
				"id_token":      buildFakeJWTWithEmail("once@outlook.com"),
			})
			return
		}
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "authorization_pending"})
	}))
	defer mockSrv.Close()

	origBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = mockSrv.URL
	defer func() {
		mgr.Stop()
		outlookOAuthBaseURL = origBase
	}()

	ctx := context.Background()

	// 1. Device Code Flow 绝不允许走 CompleteOutlookAuthCodeCallback
	dcSnap, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:      "device_code",
		ClientID:  clientID,
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := mgr.CompleteOutlookAuthCodeCallback(ctx, dcSnap.FlowID, "raw-code"); err == nil {
		t.Fatalf("device_code 模式的 flow 必须拒绝手动授权码回调")
	}
	mgr.CancelOutlookOAuthFlow(dcSnap.FlowID)

	// 2. 启动 PKCE Flow：校验 URL/查询串缺 state 拒绝、并发回调仅换票 1 次、完成后幂等且绝不被覆盖、端口立刻关闭且敏感字段清零
	snap, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:         "pkce",
		ClientID:     clientID,
		ClientSecret: "temp-pkce-secret",
		ProxyMode:    "direct",
	})
	if err != nil {
		t.Fatal(err)
	}
	parsedAuth, _ := url.Parse(snap.AuthURL)
	stateVal := parsedAuth.Query().Get("state")

	// 缺 state 的完整 URL / 查询串必须拒绝且不破坏 pending flow
	if _, err := mgr.CompleteOutlookAuthCodeCallback(ctx, snap.FlowID, snap.RedirectURI+"/?code=abc"); err == nil {
		t.Fatalf("完整回调 URL 缺少 state 必须被拒绝")
	}
	if _, err := mgr.CompleteOutlookAuthCodeCallback(ctx, snap.FlowID, "code=abc"); err == nil {
		t.Fatalf("查询串含 code= 但缺少 state 必须被拒绝")
	}

	// 并发 5 路同时提交合法回调：仅 1 次进入上游换票，且最终状态为 authorized
	var wg sync.WaitGroup
	cbURL := snap.RedirectURI + "/?code=race-code&state=" + url.QueryEscape(stateVal)
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if idx%2 == 0 {
				resp, rErr := http.Get(cbURL)
				if rErr == nil {
					_, _ = io.ReadAll(resp.Body)
					_ = resp.Body.Close()
				}
			} else {
				_, _ = mgr.CompleteOutlookAuthCodeCallback(ctx, snap.FlowID, cbURL)
			}
		}(i)
	}
	wg.Wait()

	if tokenExchangeCalls.Load() != 1 {
		t.Fatalf("并发 PKCE 回调必须仅消费 state 换票 1 次，实际=%d", tokenExchangeCalls.Load())
	}
	got, err := mgr.GetOutlookOAuthFlow(snap.FlowID)
	if err != nil || got.Status != "authorized" || got.OAuthTicket == "" {
		t.Fatalf("并发回调后应处于 authorized: snap=%+v err=%v", got, err)
	}

	// 已 authorized 后重复调用 CompleteOutlookAuthCodeCallback 应幂等返回且不覆盖状态
	idemSnap, err := mgr.CompleteOutlookAuthCodeCallback(ctx, snap.FlowID, "any-code")
	if err != nil || idemSnap.Status != "authorized" || idemSnap.OAuthTicket != got.OAuthTicket {
		t.Fatalf("已 authorized 后重复回调应幂等返回: snap=%+v err=%v", idemSnap, err)
	}

	// 验证本地回调端口已关闭且敏感字段已清零
	mgr.oauthFlowMu.Lock()
	flObj := mgr.oauthFlows[snap.FlowID]
	mgr.oauthFlowMu.Unlock()
	flObj.mu.Lock()
	leaked := flObj.state != "" || flObj.codeVerifier != "" || flObj.clientSecret != ""
	flObj.mu.Unlock()
	if leaked {
		t.Fatalf("授权完成后内存中的 state/codeVerifier/clientSecret 未清零")
	}
	deadline := time.Now().Add(2 * time.Second)
	portClosed := false
	for time.Now().Before(deadline) {
		r, gErr := http.Get(snap.RedirectURI + "/")
		if gErr != nil {
			portClosed = true
			break
		}
		_ = r.Body.Close()
		time.Sleep(25 * time.Millisecond)
	}
	if !portClosed {
		t.Fatalf("PKCE 授权完成后本地回调端口未立即关闭: %s", snap.RedirectURI)
	}

	// 3. 自动回调换票失败时同样必须立即关闭本地回调端口
	failTokenExchange.Store(true)
	snapFail, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:      "pkce",
		ClientID:  clientID,
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatal(err)
	}
	parsedFailAuth, _ := url.Parse(snapFail.AuthURL)
	failState := parsedFailAuth.Query().Get("state")
	failResp, err := http.Get(snapFail.RedirectURI + "/?code=bad&state=" + url.QueryEscape(failState))
	if err != nil {
		t.Fatal(err)
	}
	_ = failResp.Body.Close()
	if failResp.StatusCode != http.StatusBadGateway {
		t.Fatalf("换票失败应返回 502，实际 %d", failResp.StatusCode)
	}
	deadline2 := time.Now().Add(2 * time.Second)
	failPortClosed := false
	for time.Now().Before(deadline2) {
		r, gErr := http.Get(snapFail.RedirectURI + "/")
		if gErr != nil {
			failPortClosed = true
			break
		}
		_ = r.Body.Close()
		time.Sleep(25 * time.Millisecond)
	}
	if !failPortClosed {
		t.Fatalf("PKCE 自动回调换票失败后本地回调端口未立即关闭: %s", snapFail.RedirectURI)
	}
}

func TestLocalPKCECallbackSecurityHeadersHostPathAndPendingCap(t *testing.T) {
	_, mgr, _ := setupMailOAuthTestEnv(t)
	ctx := context.Background()
	clientID := "11111111-2222-3333-4444-555555555555"

	snap, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:      "pkce",
		ClientID:  clientID,
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. 伪造非回环 Host 必须 403
	reqBadHost, _ := http.NewRequest(http.MethodGet, snap.RedirectURI+"/?code=x&state=y", nil)
	reqBadHost.Host = "evil.example.com"
	respBadHost, err := http.DefaultClient.Do(reqBadHost)
	if err != nil {
		t.Fatal(err)
	}
	_ = respBadHost.Body.Close()
	if respBadHost.StatusCode != http.StatusForbidden {
		t.Fatalf("非回环 Host 应返回 403，实际 %d", respBadHost.StatusCode)
	}

	// 2. /favicon.ico 返回 204，未知路径返回 404
	respFav, err := http.Get(snap.RedirectURI + "/favicon.ico")
	if err != nil {
		t.Fatal(err)
	}
	_ = respFav.Body.Close()
	if respFav.StatusCode != http.StatusNoContent {
		t.Fatalf("/favicon.ico 应返回 204，实际 %d", respFav.StatusCode)
	}

	respNotFound, err := http.Get(snap.RedirectURI + "/unexpected")
	if err != nil {
		t.Fatal(err)
	}
	_ = respNotFound.Body.Close()
	if respNotFound.StatusCode != http.StatusNotFound {
		t.Fatalf("非根路径应返回 404，实际 %d", respNotFound.StatusCode)
	}

	// 3. HTML 回调结果页必须包含完整安全响应头
	respHTML, err := http.Get(snap.RedirectURI + "/?code=x&state=wrong")
	if err != nil {
		t.Fatal(err)
	}
	_ = respHTML.Body.Close()
	if respHTML.Header.Get("Referrer-Policy") != "no-referrer" ||
		respHTML.Header.Get("X-Content-Type-Options") != "nosniff" ||
		respHTML.Header.Get("X-Frame-Options") != "DENY" ||
		respHTML.Header.Get("Content-Security-Policy") == "" {
		t.Fatalf("回调页缺少安全响应头: %+v", respHTML.Header)
	}

	// 4. 活跃 pending Flow 上限（maxPendingOAuthFlows=8），超限自动淘汰最旧并关闭端口
	createdIDs := []string{snap.FlowID}
	for i := 0; i < maxPendingOAuthFlows+2; i++ {
		time.Sleep(2 * time.Millisecond)
		s, sErr := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
			Mode:      "pkce",
			ClientID:  clientID,
			ProxyMode: "direct",
		})
		if sErr != nil {
			t.Fatal(sErr)
		}
		createdIDs = append(createdIDs, s.FlowID)
	}

	mgr.oauthFlowMu.Lock()
	pendingCount := 0
	for _, f := range mgr.oauthFlows {
		f.mu.Lock()
		if f.status == "pending" {
			pendingCount++
		}
		f.mu.Unlock()
	}
	mgr.oauthFlowMu.Unlock()
	if pendingCount > maxPendingOAuthFlows {
		t.Fatalf("活跃 pending Flow 数量超上限: got %d, want <= %d", pendingCount, maxPendingOAuthFlows)
	}
	if _, err := mgr.GetOutlookOAuthFlow(createdIDs[0]); err == nil {
		t.Fatalf("最旧 pending Flow 应已被淘汰移除")
	}
}

func TestDeviceCodeFlowTTLClampAndTimeout(t *testing.T) {
	_, mgr, _ := setupMailOAuthTestEnv(t)

	var expiresInToReturn atomic.Int32
	expiresInToReturn.Store(7200) // 2 小时，应被钳制为 20 分钟 (1200s)

	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/oauth2/v2.0/devicecode") {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"device_code":      "dc-ttl-test",
				"user_code":        "TTL999",
				"verification_uri": "https://microsoft.com/devicelogin",
				"expires_in":       expiresInToReturn.Load(),
				"interval":         1,
			})
			return
		}
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{
			"error":             "authorization_pending",
			"error_description": "still pending",
		})
	}))
	defer mockSrv.Close()

	origBase := outlookOAuthBaseURL
	origPoll := oauthMinDevicePollInterval
	outlookOAuthBaseURL = mockSrv.URL
	oauthMinDevicePollInterval = 20 * time.Millisecond
	defer func() {
		mgr.Stop()
		outlookOAuthBaseURL = origBase
		oauthMinDevicePollInterval = origPoll
	}()

	ctx := context.Background()
	clientID := "11111111-2222-3333-4444-555555555555"

	// 1. 验证超长 expires_in 被钳制至 20 分钟
	snapLong, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:      "device_code",
		ClientID:  clientID,
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatal(err)
	}
	if snapLong.ExpiresIn != int(oauthMaxDeviceFlowTTL/time.Second) {
		t.Fatalf("超长 device_code expires_in 应钳制为 %d，实际 %d", int(oauthMaxDeviceFlowTTL/time.Second), snapLong.ExpiresIn)
	}
	mgr.CancelOutlookOAuthFlow(snapLong.FlowID)

	// 2. 验证极短 expires_in=1s 时按期超时退出 pollDeviceCodeFlow，而非滞留 10 分钟
	expiresInToReturn.Store(1)
	snapShort, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:      "device_code",
		ClientID:  clientID,
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		cur, gErr := mgr.GetOutlookOAuthFlow(snapShort.FlowID)
		if gErr == nil && cur.Status == "failed" {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	cur, _ := mgr.GetOutlookOAuthFlow(snapShort.FlowID)
	t.Fatalf("device_code expires_in=1s 应按期超时进入 failed，实际状态: %+v", cur)
}

func buildFakeJWTWithClaims(claims map[string]any) string {
	hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","typ":"JWT"}`))
	body, _ := json.Marshal(claims)
	return hdr + "." + base64.RawURLEncoding.EncodeToString(body) + ".sig"
}

func TestBuildRefreshScopeCandidatesStripsOIDCScopes(t *testing.T) {
	raw := ScopeOutlookIMAP + " " + ScopeOutlookSMTP + " offline_access openid email profile"
	cands := buildRefreshScopeCandidates(raw)
	if len(cands) == 0 {
		t.Fatal("buildRefreshScopeCandidates 不应为空")
	}
	for _, c := range cands {
		lower := strings.ToLower(c)
		if strings.Contains(lower, "openid") || strings.Contains(lower, " profile") || strings.Contains(lower, " email") {
			t.Fatalf("刷新候选作用域不应混带 OIDC 身份 scope，避免污染 Outlook IMAP 受众: %q", c)
		}
	}
}

func TestExtractEmailFromTokensFallbacks(t *testing.T) {
	// 1. id_token 仅含 unique_name 且带 base64 padding
	hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none"}`))
	paddedPayload := base64.URLEncoding.EncodeToString([]byte(`{"unique_name":"Padded.User@Outlook.com"}`))
	if got := extractEmailFromTokens(hdr+"."+paddedPayload+".sig", ""); got != "padded.user@outlook.com" {
		t.Fatalf("应兼容带 padding 的 unique_name claim，got %q", got)
	}

	// 2. id_token 含 emails 数组
	emailsJWT := buildFakeJWTWithClaims(map[string]any{
		"emails": []string{"array.user@hotmail.com"},
	})
	if got := extractEmailFromTokens(emailsJWT, ""); got != "array.user@hotmail.com" {
		t.Fatalf("应支持 emails 数组提取，got %q", got)
	}

	// 3. id_token 为空时兜底从 access_token JWT 提取
	accJWT := buildFakeJWTWithClaims(map[string]any{
		"aud": "https://outlook.office.com",
		"upn": "fallback.access@outlook.com",
	})
	if got := extractEmailFromTokens("", accJWT); got != "fallback.access@outlook.com" {
		t.Fatalf("id_token 为空时应从 access_token JWT 兜底提取邮箱，got %q", got)
	}
}

func TestFinalizeFlowAutoRefreshesGraphAudienceTokenAndBroadcastsSSE(t *testing.T) {
	_, mgr, _ := setupMailOAuthTestEnv(t)

	evCh, unsub := mgr.hub.Subscribe()
	defer unsub()

	graphToken := buildFakeJWTWithClaims(map[string]any{
		"aud": "https://graph.microsoft.com",
		"scp": "User.Read",
	})
	outlookToken := buildFakeJWTWithClaims(map[string]any{
		"aud": "https://outlook.office.com",
		"scp": "IMAP.AccessAsUser.All",
	})

	var refreshCalled atomic.Int32
	var seenRefreshScope atomic.Value
	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		w.Header().Set("Content-Type", "application/json")
		switch r.FormValue("grant_type") {
		case "authorization_code":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "Bearer",
				"scope":         "openid email profile offline_access",
				"expires_in":    3600,
				"access_token":  graphToken,
				"refresh_token": "M.C5xx_initial_rt",
				"id_token":      buildFakeJWTWithEmail("msa.personal@outlook.com"),
			})
		case "refresh_token":
			refreshCalled.Add(1)
			seenRefreshScope.Store(r.FormValue("scope"))
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "Bearer",
				"scope":         ScopeOutlookIMAP + " offline_access",
				"expires_in":    3600,
				"access_token":  outlookToken,
				"refresh_token": "M.C5xx_outlook_imap_rt",
			})
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer mockSrv.Close()

	origBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = mockSrv.URL
	defer func() {
		mgr.Stop()
		outlookOAuthBaseURL = origBase
	}()

	ctx := context.Background()
	snap, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:      "pkce",
		ClientID:  "9e5f94bc-e8a4-4e73-b8be-63364c29d753",
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatal(err)
	}

	authU, _ := url.Parse(snap.AuthURL)
	state := authU.Query().Get("state")
	resp, err := http.Get(snap.RedirectURI + "/?code=authcode-graph-test&state=" + url.QueryEscape(state))
	if err != nil {
		t.Fatalf("回调请求失败: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("预期回调 HTTP 200，got %d", resp.StatusCode)
	}

	if refreshCalled.Load() != 1 {
		t.Fatalf("检测到 Graph 受众令牌时应自动触发 1 次纯邮件 scope 补换，实际 %d", refreshCalled.Load())
	}
	if sc, _ := seenRefreshScope.Load().(string); strings.Contains(strings.ToLower(sc), "openid") {
		t.Fatalf("补换刷新请求不应再混入 openid scope，got %q", sc)
	}

	after, err := mgr.GetOutlookOAuthFlow(snap.FlowID)
	if err != nil || after.Status != "authorized" || after.OAuthTicket == "" {
		t.Fatalf("授权流应已完成，got %+v err=%v", after, err)
	}
	if after.ResolvedEmail != "msa.personal@outlook.com" {
		t.Fatalf("补换后仍应保留 id_token 解析出的邮箱，got %q", after.ResolvedEmail)
	}

	cred, resolvedEmail, err := mgr.PeekOAuthTicket(after.OAuthTicket)
	if err != nil {
		t.Fatal(err)
	}
	if cred.AccessToken != outlookToken || cred.RefreshToken != "M.C5xx_outlook_imap_rt" || resolvedEmail != "msa.personal@outlook.com" {
		t.Fatalf("票据应保存补换后的 Outlook IMAP 令牌与邮箱，got cred=%+v email=%q", cred, resolvedEmail)
	}

	// 验证脱敏 SSE oauth_flow_updated 广播送达且不含任何凭据明文
	gotSSE := false
	deadline := time.After(2 * time.Second)
	for !gotSSE {
		select {
		case raw := <-evCh:
			s := string(raw)
			if strings.Contains(s, "oauth_flow_updated") && strings.Contains(s, snap.FlowID) {
				if strings.Contains(s, after.OAuthTicket) || strings.Contains(s, "M.C5xx_") {
					t.Fatalf("SSE 广播绝不能泄漏 ticket 或 refresh_token: %s", s)
				}
				gotSSE = true
			}
		case <-deadline:
			t.Fatal("未收到 oauth_flow_updated SSE 实时广播")
		}
	}
}

func TestOutlookGraphTransportOAuthFlowRequestsAndCachesGraphScopes(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	graphToken := buildFakeJWTWithClaims(map[string]any{
		"aud": "https://graph.microsoft.com",
		"scp": "Mail.ReadWrite Mail.Send",
	})
	const graphRefreshToken = "M.C5xx_graph_flow_rt"
	const graphEmail = "graph.oauth@outlook.com"

	var refreshCalls atomic.Int32
	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		w.Header().Set("Content-Type", "application/json")
		switch r.FormValue("grant_type") {
		case "authorization_code":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "Bearer",
				"scope":         strings.Join(DefaultMicrosoftGraphScopes(true), " ") + " openid email profile offline_access",
				"expires_in":    3600,
				"access_token":  graphToken,
				"refresh_token": graphRefreshToken,
				"id_token":      buildFakeJWTWithEmail(graphEmail),
			})
		case "refresh_token":
			refreshCalls.Add(1)
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error":             "invalid_request",
				"error_description": "unexpected refresh during Graph authorization flow",
			})
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer mockSrv.Close()
	origBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = mockSrv.URL
	defer func() { outlookOAuthBaseURL = origBase }()

	ctx := context.Background()
	snap, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:               "pkce",
		ClientID:           "9e5f94bc-e8a4-4e73-b8be-63364c29d753",
		ProxyMode:          "direct",
		PreferredTransport: "graph",
	})
	if err != nil {
		t.Fatal(err)
	}
	authU, err := url.Parse(snap.AuthURL)
	if err != nil {
		t.Fatal(err)
	}
	authScope := authU.Query().Get("scope")
	if !strings.Contains(authScope, "graph.microsoft.com/Mail.ReadWrite") {
		t.Fatalf("Graph 传输授权必须申请 Graph Mail.ReadWrite 作用域，got scope=%q", authScope)
	}
	if config.IsLite {
		if strings.Contains(authScope, "graph.microsoft.com/Mail.Send") {
			t.Fatalf("Lite 纯收件版 Graph 传输授权不得申请 Mail.Send 发信作用域，got scope=%q", authScope)
		}
	} else if !strings.Contains(authScope, "graph.microsoft.com/Mail.Send") {
		t.Fatalf("Full 版 Graph 传输授权必须申请 Graph Mail.Send 发信作用域，got scope=%q", authScope)
	}
	if strings.Contains(authScope, "outlook.office.com/IMAP") || strings.Contains(authScope, "outlook.office.com/SMTP") {
		t.Fatalf("Graph 传输授权绝不能混入相互斥的 IMAP/SMTP 作用域，got scope=%q", authScope)
	}
	if !strings.Contains(snap.Scope, "graph.microsoft.com") {
		t.Fatalf("授权流快照应返回 Graph 作用域，got %q", snap.Scope)
	}

	state := authU.Query().Get("state")
	resp, err := http.Get(snap.RedirectURI + "/?code=graph-auth-code&state=" + url.QueryEscape(state))
	if err != nil {
		t.Fatalf("Graph OAuth 回调请求失败: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("Graph OAuth 回调 HTTP=%d", resp.StatusCode)
	}
	after, err := mgr.GetOutlookOAuthFlow(snap.FlowID)
	if err != nil || after.Status != "authorized" || after.OAuthTicket == "" {
		t.Fatalf("Graph 授权流未完成: %+v err=%v", after, err)
	}
	if refreshCalls.Load() != 0 {
		t.Fatalf("Graph 首次换票已直接拿到 Graph 令牌，不应再按 IMAP 作用域补换，refresh_calls=%d", refreshCalls.Load())
	}
	cred, resolvedEmail, err := mgr.PeekOAuthTicket(after.OAuthTicket)
	if err != nil {
		t.Fatal(err)
	}
	if resolvedEmail != graphEmail {
		t.Fatalf("resolvedEmail=%q want %q", resolvedEmail, graphEmail)
	}
	if cred.GraphAccessToken != graphToken || !strings.Contains(cred.GraphScope, "graph.microsoft.com") || cred.GraphExpiresAt.IsZero() {
		t.Fatalf("Graph 票据缺少 Graph 受众令牌缓存: %+v", cred)
	}
	if cred.AccessToken != graphToken || !strings.Contains(cred.Scope, "graph.microsoft.com") {
		t.Fatalf("Graph 票据标准字段应同步 Graph 令牌与作用域，got access=%q scope=%q", cred.AccessToken, cred.Scope)
	}

	// 保存账号前的票据解析（prepareAccountOAuthInput 路径）不应再次触发 Outlook IMAP 刷新
	pref := "graph"
	in := store.AccountInput{OAuthTicket: after.OAuthTicket, PreferredTransport: &pref}
	if _, err := mgr.ResolveOAuthCredentialsFromInput(ctx, &in, false); err != nil {
		t.Fatalf("ResolveOAuthCredentialsFromInput(Graph ticket) 失败: %v", err)
	}
	if refreshCalls.Load() != 0 {
		t.Fatalf("解析 Graph 登录票据不应触发任何刷新，refresh_calls=%d", refreshCalls.Load())
	}
	if in.OAuthAccessToken != graphToken || !strings.Contains(in.OAuthScope, "graph.microsoft.com") || strings.TrimSpace(in.OAuthExpiresAt) == "" {
		t.Fatalf("解析 Graph 票据后账号输入应携带 Graph 令牌/作用域/有效期，got token=%q scope=%q exp=%q", in.OAuthAccessToken, in.OAuthScope, in.OAuthExpiresAt)
	}
	if strings.Contains(strings.ToLower(in.OAuthScope), "offline_access") && !strings.Contains(in.OAuthScope, "graph.microsoft.com") {
		t.Fatalf("unexpected Graph input scope=%q", in.OAuthScope)
	}
	_ = st
}

func TestTestConnectionEmailMismatchDiagnostic(t *testing.T) {
	_, mgr, _ := setupMailOAuthTestEnv(t)

	oauthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"token_type":    "Bearer",
			"scope":         ScopeOutlookIMAP + " offline_access",
			"expires_in":    3600,
			"access_token":  "valid-outlook-access-token",
			"refresh_token": "M.C5xx_rt",
		})
	}))
	defer oauthSrv.Close()

	origBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = oauthSrv.URL
	defer func() {
		mgr.Stop()
		outlookOAuthBaseURL = origBase
	}()

	srvTLSCfg, certPool := generateLoopbackTLSConfig(t)
	origRootCAs := testIMAPTLSRootCAs
	testIMAPTLSRootCAs = certPool
	defer func() { testIMAPTLSRootCAs = origRootCAs }()

	ln, err := tls.Listen("tcp", "127.0.0.1:0", srvTLSCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	imapPort := ln.Addr().(*net.TCPAddr).Port

	go func() {
		for {
			conn, aErr := ln.Accept()
			if aErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.WriteString(c, "* OK [CAPABILITY IMAP4rev1 AUTH=XOAUTH2] Mock Outlook ready\r\n")
				r := bufio.NewReader(c)
				for {
					line, rErr := r.ReadString('\n')
					if rErr != nil {
						return
					}
					parts := strings.Fields(strings.TrimSpace(line))
					if len(parts) < 2 {
						continue
					}
					tag, cmd := parts[0], strings.ToUpper(parts[1])
					switch cmd {
					case "AUTHENTICATE":
						if len(parts) < 4 {
							_, _ = io.WriteString(c, "+ \r\n")
							_, _ = r.ReadString('\n')
						}
						_, _ = io.WriteString(c, tag+" NO AUTHENTICATE failed.\r\n")
					case "CAPABILITY":
						_, _ = io.WriteString(c, "* CAPABILITY IMAP4rev1 AUTH=XOAUTH2\r\n"+tag+" OK done\r\n")
					default:
						_, _ = io.WriteString(c, tag+" OK done\r\n")
					}
				}
			}(conn)
		}
	}()

	ticketID, err := mgr.storeOAuthTicket(&store.OAuthCredentials{
		Provider:     "microsoft",
		ClientID:     "9e5f94bc-e8a4-4e73-b8be-63364c29d753",
		Tenant:       "common",
		RefreshToken: "M.C5xx_rt",
		AccessToken:  "valid-outlook-access-token",
		Scope:        ScopeOutlookIMAP + " offline_access",
		ExpiresAt:    time.Now().Add(30 * time.Minute).UTC(),
	}, "real.account@outlook.com")
	if err != nil {
		t.Fatal(err)
	}

	res := mgr.TestConnection(context.Background(), TestConnectionInput{
		Email:       "wrong.typed@outlook.com",
		Provider:    "outlook",
		IMAPHost:    "127.0.0.1",
		IMAPPort:    imapPort,
		AuthType:    store.AuthTypeOAuth2,
		OAuthTicket: ticketID,
		ProxyMode:   "direct",
	})
	if res.Success {
		t.Fatalf("预期邮箱不一致时连接失败，实际成功: %+v", res)
	}
	if !strings.Contains(res.Error, "wrong.typed@outlook.com") || !strings.Contains(res.Error, "real.account@outlook.com") {
		t.Fatalf("错误提示应明确指出填写邮箱与实际授权账号不一致，实际: %q", res.Error)
	}
}

func TestTestConnectionOutlookNotConnectedRetryAndHumanize(t *testing.T) {
	_, mgr, _ := setupMailOAuthTestEnv(t)

	srvTLSCfg, certPool := generateLoopbackTLSConfig(t)
	origRootCAs := testIMAPTLSRootCAs
	testIMAPTLSRootCAs = certPool
	defer func() { testIMAPTLSRootCAs = origRootCAs }()

	ln, err := tls.Listen("tcp", "127.0.0.1:0", srvTLSCfg)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	imapPort := ln.Addr().(*net.TCPAddr).Port

	var selectCount atomic.Int32
	var idReceived atomic.Int32
	var failAll atomic.Bool

	go func() {
		for {
			conn, aErr := ln.Accept()
			if aErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.WriteString(c, "* OK [CAPABILITY IMAP4rev1 AUTH=XOAUTH2 ID IDLE] Mock Outlook ready\r\n")
				r := bufio.NewReader(c)
				for {
					line, rErr := r.ReadString('\n')
					if rErr != nil {
						return
					}
					parts := strings.Fields(strings.TrimSpace(line))
					if len(parts) < 2 {
						continue
					}
					tag, cmd := parts[0], strings.ToUpper(parts[1])
					switch cmd {
					case "ID":
						idReceived.Add(1)
						_, _ = io.WriteString(c, tag+" OK ID completed\r\n")
					case "AUTHENTICATE":
						if len(parts) < 4 {
							_, _ = io.WriteString(c, "+ \r\n")
							_, _ = r.ReadString('\n')
						}
						_, _ = io.WriteString(c, tag+" OK AUTHENTICATE completed\r\n")
					case "SELECT", "EXAMINE":
						n := selectCount.Add(1)
						if failAll.Load() || n == 1 {
							_, _ = io.WriteString(c, tag+" NO User is authenticated but not connected.\r\n")
						} else {
							_, _ = io.WriteString(c, "* 3 EXISTS\r\n"+tag+" OK [READ-ONLY] EXAMINE completed\r\n")
						}
					case "CAPABILITY":
						_, _ = io.WriteString(c, "* CAPABILITY IMAP4rev1 AUTH=XOAUTH2 ID IDLE\r\n"+tag+" OK done\r\n")
					default:
						_, _ = io.WriteString(c, tag+" OK done\r\n")
					}
				}
			}(conn)
		}
	}()

	ticketID, err := mgr.storeOAuthTicket(&store.OAuthCredentials{
		Provider:     "microsoft",
		ClientID:     "9e5f94bc-e8a4-4e73-b8be-63364c29d753",
		Tenant:       "common",
		RefreshToken: "M.C5xx_rt",
		AccessToken:  "valid-outlook-access-token",
		Scope:        ScopeOutlookIMAP + " offline_access",
		ExpiresAt:    time.Now().Add(30 * time.Minute).UTC(),
	}, "user@outlook.com")
	if err != nil {
		t.Fatal(err)
	}

	// 1. 首次节点偶发 "User is authenticated but not connected."，第二次重建连接应自动成功，且绝不向 Outlook 发送网易 ID
	resOK := mgr.TestConnection(context.Background(), TestConnectionInput{
		Email:       "user@outlook.com",
		Provider:    "outlook",
		IMAPHost:    "127.0.0.1",
		IMAPPort:    imapPort,
		AuthType:    store.AuthTypeOAuth2,
		OAuthTicket: ticketID,
		ProxyMode:   "direct",
	})
	if !resOK.Success || resOK.MessageCount != 3 {
		t.Fatalf("预期单次节点抽风自动重试后成功，实际: %+v", resOK)
	}
	if idReceived.Load() != 0 {
		t.Fatalf("Outlook 端点不应发送网易 IMAP ID 命令，实际收到 %d 次", idReceived.Load())
	}

	// 2. 持续拒绝时返回清晰的中文 IMAP 开关指引
	failAll.Store(true)
	resFail := mgr.TestConnection(context.Background(), TestConnectionInput{
		Email:       "user@outlook.com",
		Provider:    "outlook",
		IMAPHost:    "127.0.0.1",
		IMAPPort:    imapPort,
		AuthType:    store.AuthTypeOAuth2,
		OAuthTicket: ticketID,
		ProxyMode:   "direct",
	})
	if resFail.Success || !strings.Contains(resFail.Error, "允许设备和应用使用 IMAP") {
		t.Fatalf("预期返回清晰的 Outlook IMAP 开关中文指引，实际: %+v", resFail)
	}
}

func TestOutlookLegacyWLIMAPScopeAndTransientCallbackRetry(t *testing.T) {
	// 1. 验证老版 Microsoft Live Connect wl.imap 紧凑令牌被判定为可用于 IMAP XOAUTH2，而 Graph 受众 JWT 被拦截
	if !isTokenSuitableForOutlookIMAP("EwB4A8l6BAAU...", "wl.imap wl.offline_access") {
		t.Fatalf("老版 wl.imap 作用域应当被判定为支持 Outlook IMAP XOAUTH2")
	}
	graphHeader := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none","typ":"JWT"}`))
	graphPayload := base64.RawURLEncoding.EncodeToString([]byte(`{"aud":"https://graph.microsoft.com","scp":"Mail.Read"}`))
	graphJWT := graphHeader + "." + graphPayload + ".sig"
	if isTokenSuitableForOutlookIMAP(graphJWT, ScopeOutlookIMAP) {
		t.Fatalf("aud 为 graph.microsoft.com 的 JWT 绝不能用于 IMAP XOAUTH2")
	}

	// 2. 验证 PKCE 手动回调遇到本地瞬时网络/代理断连时保留 pending 会话不误毁授权码
	_, mgr, _ := setupMailOAuthTestEnv(t)
	clientID := "11111111-2222-3333-4444-555555555555"

	var shouldRefuse atomic.Bool
	shouldRefuse.Store(true)

	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if shouldRefuse.Load() {
			// 强制关闭底层 TCP 连接模拟瞬时网络/代理中断（非 HTTP 4xx OAuth 错误）
			if hj, ok := w.(http.Hijacker); ok {
				if conn, _, err := hj.Hijack(); err == nil {
					_ = conn.Close()
					return
				}
			}
		}
		_ = r.ParseForm()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"token_type":    "Bearer",
			"scope":         DefaultOutlookScopes(false),
			"expires_in":    3600,
			"access_token":  "recovered-access-tok",
			"refresh_token": "M.C5xx_recovered_rt",
			"id_token":      buildFakeJWTWithEmail("retry.ok@outlook.jp"),
		})
	}))
	defer mockSrv.Close()

	origBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = mockSrv.URL
	defer func() {
		mgr.Stop()
		outlookOAuthBaseURL = origBase
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	snap, err := mgr.StartOutlookOAuthFlow(ctx, StartOutlookAuthInput{
		Mode:      "pkce",
		ClientID:  clientID,
		ProxyMode: "direct",
	})
	if err != nil {
		t.Fatalf("StartOutlookOAuthFlow 失败: %v", err)
	}

	// 第一次兑换因网络瞬断失败，但 Flow 状态应保持 pending，codeVerifier 不丢失
	if _, err := mgr.CompleteOutlookAuthCodeCallback(ctx, snap.FlowID, "retryable-auth-code"); err == nil {
		t.Fatalf("网络中断时第一次回调应当返回错误")
	}
	stillPending, err := mgr.GetOutlookOAuthFlow(snap.FlowID)
	if err != nil || stillPending.Status != "pending" {
		t.Fatalf("瞬时网络错误后 Flow 应保持 pending 以便重试，实际: %+v, err=%v", stillPending, err)
	}

	// 网络恢复后，使用同一授权码重试应当直接成功
	shouldRefuse.Store(false)
	doneSnap, err := mgr.CompleteOutlookAuthCodeCallback(ctx, snap.FlowID, "retryable-auth-code")
	if err != nil || doneSnap.Status != "authorized" || doneSnap.ResolvedEmail != "retry.ok@outlook.jp" {
		t.Fatalf("网络恢复后重试同一 PKCE 会话应当成功，实际: %+v, err=%v", doneSnap, err)
	}
}

func TestGoogleDesktopOAuthFlowRefreshAndTupleImportWithMockServer(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	defer mgr.Stop()

	clientID := "1234567890-abcdefghijklmnop.apps.googleusercontent.com"
	clientSecret := "GOCSPX-test-google-secret"
	initialRefreshToken := "1//0g-test-refresh-token-abcdefghij"

	pkceChallenge := func(verifier string) string {
		sum := sha256.Sum256([]byte(verifier))
		return base64.RawURLEncoding.EncodeToString(sum[:])
	}

	var expectedChallenge atomic.Value
	var tokenCalls atomic.Int32
	var refreshCalls atomic.Int32
	var lastRefreshForm atomic.Value

	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path != "/token" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if r.FormValue("client_id") != clientID || r.FormValue("client_secret") != clientSecret {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(map[string]string{
				"error":             "invalid_client",
				"error_description": "bad client credentials",
			})
			return
		}
		callNo := tokenCalls.Add(1)
		switch r.FormValue("grant_type") {
		case "authorization_code":
			verifier := r.FormValue("code_verifier")
			if strings.TrimSpace(r.FormValue("code")) == "" || verifier == "" {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_request", "error_description": "missing code or verifier"})
				return
			}
			wantChallenge, _ := expectedChallenge.Load().(string)
			if wantChallenge == "" || pkceChallenge(verifier) != wantChallenge {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_grant", "error_description": "pkce challenge mismatch"})
				return
			}
			ru, _ := url.Parse(r.FormValue("redirect_uri"))
			if ru == nil || ru.Path != "/oauth/callback" || ru.Hostname() != "127.0.0.1" {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": "redirect_uri_mismatch", "error_description": "bad redirect"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "Bearer",
				"scope":         strings.Join(DefaultGoogleScopes(), " "),
				"expires_in":    3600,
				"access_token":  fmt.Sprintf("ya29.google-access-%d", callNo),
				"refresh_token": "1//0g-rotated-auth-code-" + strconv.Itoa(int(callNo)),
				"id_token":      buildFakeJWTWithEmail("gina@gmail.com"),
			})
		case "refresh_token":
			refreshCalls.Add(1)
			lastRefreshForm.Store(r.PostForm.Encode())
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "Bearer",
				"scope":         r.FormValue("scope"),
				"expires_in":    3600,
				"access_token":  fmt.Sprintf("ya29.google-refreshed-%d", callNo),
				"refresh_token": fmt.Sprintf("1//0g-rotated-refresh-%d", callNo),
			})
		default:
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "unsupported_grant_type"})
		}
	}))
	defer mockSrv.Close()

	restoreGoogleBase := SetGoogleOAuthBaseURLForTest(mockSrv.URL)
	defer restoreGoogleBase()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// 1. 缺少 Client Secret 时必须返回清晰中文错误
	if _, err := mgr.StartGoogleOAuthFlow(ctx, StartGoogleAuthInput{
		ClientID:  clientID,
		ProxyMode: "direct",
	}); err == nil || !strings.Contains(err.Error(), "Client Secret") {
		t.Fatalf("缺少 Client Secret 应返回明确错误，got %v", err)
	}

	// 2. 启动 PKCE 浏览器授权流程并通过本地 127.0.0.1:port/oauth/callback 回跳
	snap, err := mgr.StartGoogleOAuthFlow(ctx, StartGoogleAuthInput{
		Email:        "gina@gmail.com",
		ClientID:     clientID,
		ClientSecret: clientSecret,
		ProxyMode:    "direct",
	})
	if err != nil {
		t.Fatalf("StartGoogleOAuthFlow 失败: %v", err)
	}
	if snap == nil || snap.Status != "pending" || snap.AuthURL == "" || snap.RedirectURI == "" {
		t.Fatalf("unexpected google snapshot: %+v", snap)
	}
	authURL, err := url.Parse(snap.AuthURL)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(snap.AuthURL, mockSrv.URL+"/o/oauth2/auth?") {
		t.Fatalf("AuthURL 应基于 google.Endpoint 路径并使用测试覆盖地址: %s", snap.AuthURL)
	}
	q := authURL.Query()
	if q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" || q.Get("state") == "" {
		t.Fatalf("AuthURL 缺少 PKCE 参数: %s", snap.AuthURL)
	}
	if !strings.Contains(q.Get("scope"), ScopeGmailFull) || q.Get("access_type") != "offline" || q.Get("prompt") != "consent" {
		t.Fatalf("AuthURL 缺少 Gmail/offline/consent 参数: %s", snap.AuthURL)
	}
	if !strings.HasPrefix(snap.RedirectURI, "http://127.0.0.1:") || !strings.HasSuffix(snap.RedirectURI, "/oauth/callback") {
		t.Fatalf("Google redirect_uri 应为 127.0.0.1 随机端口 /oauth/callback: %s", snap.RedirectURI)
	}
	expectedChallenge.Store(q.Get("code_challenge"))

	cbResp, err := http.Get(snap.RedirectURI + "?code=gcode-123&state=" + url.QueryEscape(q.Get("state")))
	if err != nil {
		t.Fatal(err)
	}
	cbBody, _ := io.ReadAll(cbResp.Body)
	_ = cbResp.Body.Close()
	if cbResp.StatusCode != http.StatusOK || !strings.Contains(string(cbBody), "授权成功") {
		t.Fatalf("Google 本地回调异常 status=%d body=%s", cbResp.StatusCode, string(cbBody))
	}
	got, err := mgr.GetGoogleOAuthFlow(snap.FlowID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != "authorized" || got.OAuthTicket == "" || got.ResolvedEmail != "gina@gmail.com" {
		t.Fatalf("Google 回调后快照不符合预期: %+v", got)
	}
	ticketCred, email, err := mgr.PeekOAuthTicket(got.OAuthTicket)
	if err != nil || email != "gina@gmail.com" {
		t.Fatalf("PeekOAuthTicket 失败: cred=%+v email=%q err=%v", ticketCred, email, err)
	}
	if ticketCred.Provider != "google" || ticketCred.ClientID != clientID || ticketCred.ClientSecret != clientSecret ||
		!strings.HasPrefix(ticketCred.RefreshToken, "1//0g-rotated-auth-code-") || !strings.HasPrefix(ticketCred.AccessToken, "ya29.google-access-") {
		t.Fatalf("Google 票据凭证字段异常: %+v", ticketCred)
	}

	// 3. 手动粘贴回调 URL 完成 PKCE 换票
	snap2, err := mgr.StartGoogleOAuthFlow(ctx, StartGoogleAuthInput{
		Email:        "gina@gmail.com",
		ClientID:     clientID,
		ClientSecret: clientSecret,
		ProxyMode:    "direct",
	})
	if err != nil {
		t.Fatal(err)
	}
	u2, _ := url.Parse(snap2.AuthURL)
	expectedChallenge.Store(u2.Query().Get("code_challenge"))
	manualSnap, err := mgr.CompleteGoogleAuthCodeCallback(ctx, snap2.FlowID,
		snap2.RedirectURI+"?code=gcode-manual&state="+url.QueryEscape(u2.Query().Get("state")))
	if err != nil || manualSnap.Status != "authorized" || manualSnap.OAuthTicket == "" {
		t.Fatalf("CompleteGoogleAuthCodeCallback 失败: snap=%+v err=%v", manualSnap, err)
	}

	// 4. 过期缓存 token 自动用 Google TokenSource 刷新并轮换 RefreshToken
	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "gina@gmail.com",
		Provider:          "gmail",
		IMAPHost:          "imap.gmail.com",
		IMAPPort:          993,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "google",
		OAuthClientID:     clientID,
		OAuthClientSecret: clientSecret,
		OAuthRefreshToken: initialRefreshToken,
		OAuthAccessToken:  "ya29.stale",
		OAuthScope:        strings.Join(DefaultGoogleScopes(), " "),
		OAuthExpiresAt:    time.Now().Add(30 * time.Second).UTC().Format(time.RFC3339),
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount(google) 失败: %v", err)
	}
	tok, cred, err := mgr.GetValidOAuthAccessToken(ctx, acc, false)
	if err != nil {
		t.Fatalf("Google GetValidOAuthAccessToken 失败: %v", err)
	}
	if !strings.HasPrefix(tok, "ya29.google-refreshed-") {
		t.Fatalf("Google 刷新 token 异常: %q", tok)
	}
	if cred.Provider != "google" || cred.ClientID != clientID || cred.ClientSecret != clientSecret ||
		!strings.HasPrefix(cred.RefreshToken, "1//0g-rotated-refresh-") {
		t.Fatalf("Google 刷新后凭证字段异常: %+v", cred)
	}
	if refreshCalls.Load() < 1 {
		t.Fatalf("应触发 Google refresh_token 请求")
	}
	if form, _ := lastRefreshForm.Load().(string); !strings.Contains(form, "client_secret=") || !strings.Contains(form, "scope=") {
		t.Fatalf("Google 刷新请求应携带 client_secret 与 scope: %s", form)
	}

	// 5. 缺 Client Secret 的 Google 刷新应返回清晰错误
	noSecretAcc, err := st.CreateAccount(store.AccountInput{
		Email:             "nosecret@gmail.com",
		Provider:          "gmail",
		IMAPHost:          "imap.gmail.com",
		IMAPPort:          993,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "google",
		OAuthClientID:     clientID,
		OAuthRefreshToken: initialRefreshToken,
		OAuthAccessToken:  "ya29.stale",
		OAuthScope:        ScopeGmailFull,
		OAuthExpiresAt:    time.Now().Add(10 * time.Second).UTC().Format(time.RFC3339),
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := mgr.GetValidOAuthAccessToken(ctx, noSecretAcc, false); err == nil || !strings.Contains(err.Error(), "Client Secret") {
		t.Fatalf("缺 Client Secret 刷新应报中文错误，got %v", err)
	}

	// 6. 4/5 元组直接导入：识别 1// RefreshToken 与 GOCSPX- ClientSecret，并回退读取系统设置中的 Google 凭据
	direct := store.AccountInput{
		Email:             "tuple@gmail.com",
		ProxyMode:         "direct",
		OAuthClientID:     clientID,
		OAuthClientSecret: clientSecret,
		OAuthRefreshToken: "1//0g-tuple-refresh-token-abcdefghijkl",
	}
	resolved, err := mgr.ResolveOAuthCredentialsFromInput(ctx, &direct, false)
	if err != nil {
		t.Fatalf("4/5 元组直接导入解析失败: %v", err)
	}
	if resolved.Provider != "google" || direct.OAuthProvider != "google" || direct.OAuthClientSecret != clientSecret ||
		!strings.HasPrefix(direct.OAuthAccessToken, "ya29.google-refreshed-") {
		t.Fatalf("4/5 元组导入结果异常: resolved=%+v in=%+v", resolved, direct)
	}

	if err := st.SaveSettings(store.SystemSettings{
		GoogleClientID:     clientID,
		GoogleClientSecret: clientSecret,
	}); err != nil {
		t.Fatalf("SaveSettings Google 默认配置失败: %v", err)
	}
	fallbackInput := store.AccountInput{
		Email:             "fallback@gmail.com",
		ProxyMode:         "direct",
		OAuthRefreshToken: "1//0g-fallback-refresh-token-abcdefghijkl",
	}
	resolvedFallback, err := mgr.ResolveOAuthCredentialsFromInput(ctx, &fallbackInput, false)
	if err != nil {
		t.Fatalf("Google 系统设置回退解析失败: %v", err)
	}
	if resolvedFallback.ClientID != clientID || resolvedFallback.ClientSecret != clientSecret || resolvedFallback.Provider != "google" {
		t.Fatalf("Google 系统设置回退未生效: %+v", resolvedFallback)
	}
}

func TestMicrosoftGraphAudienceIndependentCacheAndIMAPCoexistence(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	defer mgr.Stop()

	var mu sync.Mutex
	var tokenCalls int
	var lastRefreshToken string
	var lastScope string
	var graphRefreshCalls int
	imapScope := ScopeOutlookIMAP + " offline_access"

	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		mu.Lock()
		tokenCalls++
		callNo := tokenCalls
		reqScope := r.FormValue("scope")
		lastRefreshToken = r.FormValue("refresh_token")
		lastScope = reqScope
		isGraph := strings.Contains(reqScope, "graph.microsoft.com")
		if isGraph {
			graphRefreshCalls++
		}
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.FormValue("grant_type") != "refresh_token" {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "unsupported_grant_type"})
			return
		}
		if isGraph {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"token_type":    "Bearer",
				"scope":         reqScope,
				"expires_in":    3600,
				"access_token":  fmt.Sprintf("graph-access-%d", callNo),
				"refresh_token": fmt.Sprintf("M.C5xx_graph_rt-%d", callNo),
			})
			return
		}
		if !strings.Contains(reqScope, "IMAP.AccessAsUser") {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_scope", "error_description": "AADSTS70011: invalid scope"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"token_type":    "Bearer",
			"scope":         reqScope,
			"expires_in":    3600,
			"access_token":  fmt.Sprintf("imap-access-%d", callNo),
			"refresh_token": fmt.Sprintf("M.C5xx_imap_rt-%d", callNo),
		})
	}))
	defer mockSrv.Close()

	origBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = mockSrv.URL
	defer func() { outlookOAuthBaseURL = origBase }()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "dual.audience@outlook.com",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		OAuthTenant:       "common",
		OAuthAccessToken:  "imap-stale",
		OAuthRefreshToken: "M.C5xx_init_rt",
		OAuthScope:        imapScope,
		OAuthExpiresAt:    time.Now().Add(30 * time.Second).UTC().Format(time.RFC3339),
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	fetchCred := func() *store.OAuthCredentials {
		t.Helper()
		fresh, err := st.GetAccount(acc.ID)
		if err != nil {
			t.Fatalf("GetAccount 失败: %v", err)
		}
		c, err := st.DecryptAccountOAuth(fresh)
		if err != nil {
			t.Fatalf("DecryptAccountOAuth 失败: %v", err)
		}
		return c
	}

	// 1. 首次 IMAP 刷新
	imapTok, _, err := mgr.GetValidOAuthAccessToken(ctx, acc, false)
	if err != nil {
		t.Fatalf("IMAP 刷新失败: %v", err)
	}
	cred1 := fetchCred()
	if imapTok != "imap-access-1" || cred1.AccessToken != "imap-access-1" ||
		cred1.RefreshToken != "M.C5xx_imap_rt-1" || cred1.GraphAccessToken != "" {
		t.Fatalf("IMAP 刷新结果异常: tok=%q cred=%+v", imapTok, cred1)
	}
	imapExpiry := cred1.ExpiresAt

	// 2. 首次 Graph 调用应使用已轮换 RefreshToken 与 Graph Scopes，并保留 IMAP 缓存不受影响
	graphTok, refreshed, err := mgr.GetValidMicrosoftGraphAccessToken(ctx, acc, false)
	if err != nil {
		t.Fatalf("Graph 刷新失败: %v", err)
	}
	if !refreshed || graphTok != "graph-access-2" {
		t.Fatalf("Graph 刷新结果异常: refreshed=%v tok=%q", refreshed, graphTok)
	}
	cred2 := fetchCred()
	if cred2.GraphAccessToken != "graph-access-2" || cred2.RefreshToken != "M.C5xx_graph_rt-2" {
		t.Fatalf("Graph 刷新持久化异常: %+v", cred2)
	}
	if cred2.AccessToken != "imap-access-1" || !cred2.ExpiresAt.Equal(imapExpiry) || cred2.Scope != imapScope {
		t.Fatalf("Graph 刷新覆盖了 IMAP 受众缓存: %+v", cred2)
	}
	if !strings.Contains(cred2.GraphScope, ScopeMicrosoftGraphMailReadWrite) || !strings.Contains(cred2.GraphScope, "offline_access") {
		t.Fatalf("GraphScope 缺少必要作用域: %q", cred2.GraphScope)
	}
	if !config.IsLite && !strings.Contains(cred2.GraphScope, ScopeMicrosoftGraphMailSend) {
		t.Fatalf("Full 版 GraphScope 应包含 Mail.Send: %q", cred2.GraphScope)
	}
	if cred2.GraphExpiresAt.IsZero() || !cred2.GraphExpiresAt.After(time.Now().UTC()) {
		t.Fatalf("GraphExpiresAt 无效: %v", cred2.GraphExpiresAt)
	}
	mu.Lock()
	gotRT, gotScope := lastRefreshToken, lastScope
	mu.Unlock()
	if gotRT != "M.C5xx_imap_rt-1" {
		t.Fatalf("Graph 刷新应复用已轮换 RefreshToken，got %q", gotRT)
	}
	if strings.Contains(gotScope, "outlook.office.com") || !strings.Contains(gotScope, "graph.microsoft.com") {
		t.Fatalf("Graph 刷新作用域不应混入 IMAP 受众: %q", gotScope)
	}

	// 3. 双受众缓存命中均不再触发上游请求
	mu.Lock()
	callsAfterFirst := tokenCalls
	mu.Unlock()
	gCached, gRefreshed, err := mgr.GetValidMicrosoftGraphAccessToken(ctx, acc, false)
	if err != nil || gRefreshed || gCached != "graph-access-2" {
		t.Fatalf("Graph 缓存未命中: tok=%q refreshed=%v err=%v", gCached, gRefreshed, err)
	}
	iCached, _, err := mgr.GetValidOAuthAccessToken(ctx, acc, false)
	if err != nil || iCached != "imap-access-1" {
		t.Fatalf("IMAP 缓存未命中: tok=%q err=%v", iCached, err)
	}
	mu.Lock()
	if tokenCalls != callsAfterFirst {
		t.Fatalf("缓存命中不应触发上游刷新: before=%d after=%d", callsAfterFirst, tokenCalls)
	}
	mu.Unlock()

	// 4. 强制刷新 IMAP 不抹除 Graph 缓存，且使用 Graph 轮换后的 RefreshToken
	i3, _, err := mgr.GetValidOAuthAccessToken(ctx, acc, true)
	if err != nil || i3 != "imap-access-3" {
		t.Fatalf("强制 IMAP 刷新失败: tok=%q err=%v", i3, err)
	}
	cred3 := fetchCred()
	if cred3.GraphAccessToken != "graph-access-2" || cred3.GraphScope != cred2.GraphScope ||
		!cred3.GraphExpiresAt.Equal(cred2.GraphExpiresAt) || cred3.AccessToken != "imap-access-3" ||
		cred3.RefreshToken != "M.C5xx_imap_rt-3" {
		t.Fatalf("强制 IMAP 刷新后缓存状态异常: %+v", cred3)
	}

	// 5. 强制刷新 Graph 不抹除 IMAP 缓存
	g4, gRefreshed4, err := mgr.GetValidMicrosoftGraphAccessToken(ctx, acc, true)
	if err != nil || !gRefreshed4 || g4 != "graph-access-4" {
		t.Fatalf("强制 Graph 刷新失败: tok=%q refreshed=%v err=%v", g4, gRefreshed4, err)
	}
	cred4 := fetchCred()
	if cred4.AccessToken != "imap-access-3" || cred4.RefreshToken != "M.C5xx_graph_rt-4" ||
		cred4.GraphAccessToken != "graph-access-4" {
		t.Fatalf("强制 Graph 刷新后缓存状态异常: %+v", cred4)
	}
	mu.Lock()
	if graphRefreshCalls != 2 {
		t.Fatalf("Graph 刷新次数应为 2，got %d", graphRefreshCalls)
	}
	mu.Unlock()

	// 6. 受众/IMAP 禁用错误识别
	trueErrs := []error{
		&OAuthError{Code: "invalid_scope", Description: "AADSTS70011: The provided value for the input parameter 'scope' is not valid."},
		errors.New("AADSTS70011: invalid_scope"),
		errors.New("IMAP access is disabled for this mailbox"),
		errors.New("User is authenticated but not connected."),
		&OAuthError{Code: "invalid_grant", Description: "IMAP protocol is disabled for tenant"},
	}
	for _, e := range trueErrs {
		if !IsOAuthAudienceOrIMAPBlockedError(e) {
			t.Fatalf("应识别为受众/IMAP 禁用错误: %v", e)
		}
	}
	falseErrs := []error{
		nil,
		errors.New("invalid_grant AADSTS70008: refresh token revoked"),
		&OAuthError{Code: "invalid_grant", Description: "refresh token expired"},
	}
	for _, e := range falseErrs {
		if IsOAuthAudienceOrIMAPBlockedError(e) {
			t.Fatalf("不应识别为受众/IMAP 禁用错误: %v", e)
		}
	}
}
