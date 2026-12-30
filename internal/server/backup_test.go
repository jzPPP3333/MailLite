package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/store"
)

func newBackupTestServer(t *testing.T, requireAuth bool) (*Server, *store.Store) {
	t.Helper()
	dir := t.TempDir()
	v, err := crypto.NewVaultFromDirWithOptions(dir, crypto.VaultOptions{
		SkipKeychain:  true,
		PreferKeyfile: true,
	})
	if err != nil {
		t.Fatalf("NewVault: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), v)
	if err != nil {
		t.Fatalf("Open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	cfg := &config.Config{
		Host:        "0.0.0.0",
		Port:        18891,
		DataDir:     dir,
		RequireAuth: requireAuth,
	}
	srv := New(cfg, st, nil, nil)
	return srv, st
}

func seedSampleAccountForBackup(t *testing.T, st *store.Store) {
	t.Helper()
	_, err := st.CreateAccount(store.AccountInput{
		Email:             "ops@outlook.com",
		DisplayName:       "Ops Mailbox",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		AuthType:          store.AuthTypeOAuth2,
		OAuthClientID:     "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		OAuthTenant:       "common",
		OAuthRefreshToken: "M.C599_SUPER_SECRET_REFRESH_TOKEN_VALUE",
		ProxyMode:         "auto_proxy",
	})
	if err != nil {
		t.Fatalf("seedSampleAccountForBackup: %v", err)
	}
}

func TestBackupExportLoopbackAndProxySpoofProtection(t *testing.T) {
	srv, st := newBackupTestServer(t, false)
	seedSampleAccountForBackup(t, st)
	handler := srv.Handler()

	// 1. 纯本机回环 127.0.0.1 直连：允许免二次 PIN/2FA 直接导出加密备份包
	body, _ := json.Marshal(map[string]any{
		"passphrase": "MyBackupPassword2026!",
	})
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18891/api/accounts/backup/export", bytes.NewReader(body))
	req.RemoteAddr = "127.0.0.1:54321"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://127.0.0.1:18891")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("loopback export failed with %d: %s", rec.Code, rec.Body.String())
	}
	var exportResp struct {
		OK           bool   `json:"ok"`
		Filename     string `json:"filename"`
		AccountCount int    `json:"account_count"`
		BackupData   string `json:"backup_data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &exportResp); err != nil {
		t.Fatalf("decode export resp: %v", err)
	}
	if !exportResp.OK || exportResp.AccountCount != 1 || !strings.HasSuffix(exportResp.Filename, ".mlbak") {
		t.Fatalf("unexpected export response: %+v", exportResp)
	}
	if strings.Contains(exportResp.BackupData, "M.C599_SUPER_SECRET_REFRESH_TOKEN_VALUE") ||
		strings.Contains(exportResp.BackupData, "ops@outlook.com") {
		t.Fatalf("exported backup leaked plaintext credentials or email")
	}

	// 2. 开启 AllowLAN 免密模式后，局域网设备或带 X-Forwarded-For 反代头的请求必须被 403 拒绝导出
	cfg, _ := st.GetSettings()
	cfg.AllowLAN = true
	cfg.AccessPIN = ""
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatalf("save settings: %v", err)
	}

	lanReq := httptest.NewRequest(http.MethodPost, "http://192.168.1.10:18891/api/accounts/backup/export", bytes.NewReader(body))
	lanReq.RemoteAddr = "192.168.1.88:55123"
	lanReq.Header.Set("Content-Type", "application/json")
	lanReq.Header.Set("Origin", "http://192.168.1.10:18891")
	lanRec := httptest.NewRecorder()
	handler.ServeHTTP(lanRec, lanReq)
	if lanRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for passwordless LAN export, got %d: %s", lanRec.Code, lanRec.Body.String())
	}

	// 即使本机反代转发（RemoteAddr 127.0.0.1 但携带 X-Forwarded-For），也绝不能当作回环免鉴权放行
	proxyReq := httptest.NewRequest(http.MethodPost, "https://mail.example.com/api/accounts/backup/export", bytes.NewReader(body))
	proxyReq.RemoteAddr = "127.0.0.1:56000"
	proxyReq.Header.Set("X-Forwarded-For", "203.0.113.9")
	proxyReq.Header.Set("Content-Type", "application/json")
	proxyReq.Header.Set("Origin", "https://mail.example.com")
	proxyRec := httptest.NewRecorder()
	handler.ServeHTTP(proxyRec, proxyReq)
	if proxyRec.Code == http.StatusOK {
		t.Fatalf("reverse-proxied request must NOT bypass export auth via 127.0.0.1 peer")
	}
}

func TestBackupExportStepUpPINAndTOTPReauthAndImportRoundTrip(t *testing.T) {
	srv, st := newBackupTestServer(t, true)
	seedSampleAccountForBackup(t, st)

	totpSecret, err := crypto.GenerateTOTPSecret()
	if err != nil {
		t.Fatalf("GenerateTOTPSecret: %v", err)
	}
	cfg, _ := st.GetSettings()
	cfg.AllowLAN = true
	cfg.AccessPIN = "889900"
	cfg.TOTPEnabled = true
	cfg.TOTPSecret = totpSecret
	cfg.SessionEpoch = 2
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}

	authCookie := &http.Cookie{
		Name:  "mh_lan_auth",
		Value: srv.computeAuthCookieToken(cfg),
	}
	handler := srv.Handler()

	// 1. 虽已携带 30 天有效登录 Cookie，但未提交二次验证 PIN 与 TOTP -> 必须 401 拦截并提示 reauth_required
	noReauthBody, _ := json.Marshal(map[string]any{
		"passphrase": "CloudBackupPassword#1",
	})
	req1 := httptest.NewRequest(http.MethodPost, "https://mail.example.com/api/accounts/backup/export", bytes.NewReader(noReauthBody))
	req1.RemoteAddr = "198.51.100.25:44112"
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("Origin", "https://mail.example.com")
	req1.AddCookie(authCookie)
	rec1 := httptest.NewRecorder()
	handler.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusUnauthorized || !strings.Contains(rec1.Body.String(), `"reauth_required":true`) {
		t.Fatalf("expected 401 reauth_required without step-up PIN/TOTP, got %d: %s", rec1.Code, rec1.Body.String())
	}

	// 2. 提交正确 PIN 但错误 2FA 验证码 -> 必须 401 拦截
	badTOTPBody, _ := json.Marshal(map[string]any{
		"passphrase": "CloudBackupPassword#1",
		"auth_pin":   "889900",
		"totp_code":  "000000",
	})
	// 若巧合 000000 恰好是当前 TOTP，换 999999
	validCode, err := crypto.GenerateTOTPCode(totpSecret, time.Now())
	if err != nil {
		t.Fatalf("GenerateTOTPCode: %v", err)
	}
	wrongCode := "000000"
	if validCode == wrongCode {
		wrongCode = "999999"
	}
	badTOTPBody, _ = json.Marshal(map[string]any{
		"passphrase": "CloudBackupPassword#1",
		"auth_pin":   "889900",
		"totp_code":  wrongCode,
	})
	req2 := httptest.NewRequest(http.MethodPost, "https://mail.example.com/api/accounts/backup/export", bytes.NewReader(badTOTPBody))
	req2.RemoteAddr = "198.51.100.25:44112"
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("Origin", "https://mail.example.com")
	req2.AddCookie(authCookie)
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, req2)
	if config.IsLite {
		if rec2.Code != http.StatusOK {
			t.Fatalf("expected 200 in lite edition (TOTP ignored when sharing data dir), got %d: %s", rec2.Code, rec2.Body.String())
		}
	} else if rec2.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong TOTP code, got %d: %s", rec2.Code, rec2.Body.String())
	}

	// 3. 同时提交正确的 PIN + 实时 6 位 TOTP 动态码 -> 二次鉴权通过并成功导出
	okBody, _ := json.Marshal(map[string]any{
		"passphrase": "CloudBackupPassword#1",
		"auth_pin":   "889900",
		"totp_code":  validCode,
	})
	req3 := httptest.NewRequest(http.MethodPost, "https://mail.example.com/api/accounts/backup/export", bytes.NewReader(okBody))
	req3.RemoteAddr = "198.51.100.25:44112"
	req3.Header.Set("Content-Type", "application/json")
	req3.Header.Set("Origin", "https://mail.example.com")
	req3.AddCookie(authCookie)
	rec3 := httptest.NewRecorder()
	handler.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("expected 200 OK with valid PIN + TOTP step-up auth, got %d: %s", rec3.Code, rec3.Body.String())
	}

	var exported struct {
		BackupData string `json:"backup_data"`
	}
	_ = json.Unmarshal(rec3.Body.Bytes(), &exported)

	// 4. 在另一台目标服务实例通过 HTTP /api/accounts/backup/import 导入并核验还原
	dstSrv, dstStore := newBackupTestServer(t, false)
	impBody, _ := json.Marshal(map[string]any{
		"backup_data":        exported.BackupData,
		"passphrase":         "CloudBackupPassword#1",
		"conflict_mode":      "overwrite",
		"include_tg_folders": true,
	})
	impReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18891/api/accounts/backup/import", bytes.NewReader(impBody))
	impReq.RemoteAddr = "127.0.0.1:51234"
	impReq.Header.Set("Content-Type", "application/json")
	impReq.Header.Set("Origin", "http://127.0.0.1:18891")
	impRec := httptest.NewRecorder()
	dstSrv.Handler().ServeHTTP(impRec, impReq)
	if impRec.Code != http.StatusOK {
		t.Fatalf("HTTP import failed with %d: %s", impRec.Code, impRec.Body.String())
	}

	accounts, err := dstStore.ListAccounts()
	if err != nil || len(accounts) != 1 || accounts[0].Email != "ops@outlook.com" {
		t.Fatalf("imported account verification failed: %+v err=%v", accounts, err)
	}
	oauthCred, err := dstStore.DecryptAccountOAuth(&accounts[0])
	if err != nil || oauthCred.RefreshToken != "M.C599_SUPER_SECRET_REFRESH_TOKEN_VALUE" {
		t.Fatalf("imported oauth token mismatch: %+v err=%v", oauthCred, err)
	}
}

func TestHostBridgeSaveBackupFileSecurity(t *testing.T) {
	mux := http.NewServeMux()
	fb := &fakeHostBridge{mode: "local"}
	ServeHostBridgeRoutes(mux, fb, NewRedirectSigner(), nil)

	payload, _ := json.Marshal(map[string]string{
		"filename": "maillite-backup-20261210.mlbak",
		"content":  `{"format":"maillite-encrypted-backup","version":1}`,
	})

	// 1. 跨源请求必须被 403 拒绝
	crossReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888/api/host/save-file", bytes.NewReader(payload))
	crossReq.RemoteAddr = "127.0.0.1:50123"
	crossReq.Header.Set("Content-Type", "application/json")
	crossReq.Header.Set("Origin", "https://evil.example")
	crossRec := httptest.NewRecorder()
	mux.ServeHTTP(crossRec, crossReq)
	if crossRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-origin /api/host/save-file, got %d", crossRec.Code)
	}

	// 2. 同源本机回环请求正常调用宿主另存为并返回路径
	okReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888/api/host/save-file", bytes.NewReader(payload))
	okReq.RemoteAddr = "127.0.0.1:50124"
	okReq.Header.Set("Content-Type", "application/json")
	okReq.Header.Set("Origin", "http://127.0.0.1:18888")
	okRec := httptest.NewRecorder()
	mux.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK || !fb.allowedPaths["/tmp/maillite-backup-20261210.mlbak"] {
		t.Fatalf("expected 200 OK for same-origin /api/host/save-file, got %d body=%s allowed=%+v", okRec.Code, okRec.Body.String(), fb.allowedPaths)
	}
}

