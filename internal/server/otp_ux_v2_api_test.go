//go:build lite

package server

import (
	"bytes"
	"crypto/tls"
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

func newOTPUXTestServer(t *testing.T, requireAuth bool) (*Server, *store.Store) {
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
	return New(cfg, st, nil, nil), st
}

func TestOTPUXV2BurstEndpoint(t *testing.T) {
	srv, st := newOTPUXTestServer(t, false)
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "burst@gmail.com",
		Provider: "gmail",
		Password: "app-secret-1",
		AuthType: store.AuthTypePassword,
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	handler := srv.Handler()

	postBurst := func(path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18891"+path, bytes.NewBufferString(body))
		req.RemoteAddr = "127.0.0.1:54321"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:18891")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	rec := postBurst("/api/accounts/"+itoa64(acc.ID)+"/otp-burst", `{"duration_sec":30}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for otp-burst, got %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		OK          bool  `json:"ok"`
		AccountID   int64 `json:"account_id"`
		DurationSec int   `json:"duration_sec"`
		Activated   bool  `json:"activated"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode burst resp: %v", err)
	}
	if !resp.OK || resp.AccountID != acc.ID || resp.DurationSec != 30 {
		t.Fatalf("unexpected burst response: %+v", resp)
	}

	// 空 body 使用默认 90s，超上限钳为 180s，低于下限钳为 15s
	for _, tc := range []struct {
		body string
		want int
	}{
		{``, 90},
		{`{}`, 90},
		{`{"duration_sec":999}`, 180},
		{`{"duration_sec":3}`, 15},
	} {
		r := postBurst("/api/accounts/"+itoa64(acc.ID)+"/otp-burst", tc.body)
		if r.Code != http.StatusOK {
			t.Fatalf("burst with body %q expected 200, got %d: %s", tc.body, r.Code, r.Body.String())
		}
		var out struct {
			DurationSec int `json:"duration_sec"`
		}
		if err := json.Unmarshal(r.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode burst resp: %v", err)
		}
		if out.DurationSec != tc.want {
			t.Fatalf("burst with body %q duration=%d, want %d", tc.body, out.DurationSec, tc.want)
		}
	}

	notFound := postBurst("/api/accounts/999999/otp-burst", `{"duration_sec":30}`)
	if notFound.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing account, got %d: %s", notFound.Code, notFound.Body.String())
	}

	badID := postBurst("/api/accounts/not-a-number/otp-burst", `{}`)
	if badID.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid account id, got %d: %s", badID.Code, badID.Body.String())
	}
}

func TestOTPUXV2DiagnoseEndpoint(t *testing.T) {
	srv, st := newOTPUXTestServer(t, false)
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "diag@gmail.com",
		Provider: "gmail",
		Password: "app-secret-2",
		AuthType: store.AuthTypePassword,
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         101,
		MessageID:   "<otp-diag-1@github.com>",
		Subject:     "Your GitHub verification code",
		FromAddress: "noreply@github.com",
		ToAddress:   acc.Email,
		ReceivedAt:  time.Now(),
		Snippet:     "Your verification code is 482913",
		TextBody:    "Your GitHub verification code is 482913. It expires in 10 minutes.",
	})
	if err != nil {
		t.Fatalf("SaveMessage: %v", err)
	}
	handler := srv.Handler()

	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18891/api/messages/"+itoa64(msgID)+"/otp-diagnose", nil)
	req.RemoteAddr = "127.0.0.1:54321"
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for otp-diagnose, got %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		OK              bool   `json:"ok"`
		MessageID       int64  `json:"message_id"`
		AccountEmail    string `json:"account_email"`
		ToAddress       string `json:"to_address"`
		FromAddress     string `json:"from_address"`
		StoredOTPCode   string `json:"stored_otp_code"`
		StoredVerifyURL string `json:"stored_verify_url"`
		ElapsedUs       int64  `json:"elapsed_us"`
		Diagnosis       struct {
			MatchedTier string `json:"matched_tier"`
			OTPCode     string `json:"otp_code"`
			VerifyURL   string `json:"verify_url"`
			TTLSeconds  int    `json:"ttl_sec"`
		} `json:"diagnosis"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode diagnose resp: %v", err)
	}
	if !resp.OK || resp.MessageID != msgID {
		t.Fatalf("unexpected diagnose header: %+v", resp)
	}
	if resp.AccountEmail != acc.Email || resp.ToAddress != acc.Email || resp.FromAddress != "noreply@github.com" {
		t.Fatalf("unexpected diagnose addresses: %+v", resp)
	}
	if resp.Diagnosis.OTPCode != "482913" {
		t.Fatalf("diagnosis otp_code = %q, want 482913", resp.Diagnosis.OTPCode)
	}
	if resp.Diagnosis.MatchedTier == "" || resp.Diagnosis.MatchedTier == "no_match" {
		t.Fatalf("diagnosis matched_tier = %q, want matched tier", resp.Diagnosis.MatchedTier)
	}
	if resp.ElapsedUs < 0 {
		t.Fatalf("elapsed_us = %d, want >= 0", resp.ElapsedUs)
	}

	missing := httptest.NewRecorder()
	missingReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18891/api/messages/999999/otp-diagnose", nil)
	missingReq.RemoteAddr = "127.0.0.1:54321"
	handler.ServeHTTP(missing, missingReq)
	if missing.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing message, got %d: %s", missing.Code, missing.Body.String())
	}

	// 允许局域网免密模式下的非回环未授权请求必须被 403 拒绝，不得泄露排除词或原文特征
	cfg, _ := st.GetSettings()
	cfg.AllowLAN = true
	cfg.AccessPIN = ""
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatalf("save settings: %v", err)
	}
	unauthReq := httptest.NewRequest(http.MethodGet, "http://mail.example.com:18891/api/messages/"+itoa64(msgID)+"/otp-diagnose", nil)
	unauthReq.RemoteAddr = "192.168.1.50:12345"
	unauthRec := httptest.NewRecorder()
	handler.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unauthorized non-loopback diagnose, got %d: %s", unauthRec.Code, unauthRec.Body.String())
	}
}

func TestOTPUXV2ExportPlaintextEndpoint(t *testing.T) {
	srv, st := newOTPUXTestServer(t, false)
	_, err := st.CreateAccount(store.AccountInput{
		Email:    "plain@gmail.com",
		Provider: "gmail",
		Password: "app-pass-123",
		AuthType: store.AuthTypePassword,
	})
	if err != nil {
		t.Fatalf("CreateAccount plain: %v", err)
	}
	_, err = st.CreateAccount(store.AccountInput{
		Email:             "ops@outlook.com",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		AuthType:          store.AuthTypeOAuth2,
		OAuthClientID:     "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		OAuthTenant:       "common",
		OAuthRefreshToken: "M.C599_SUPER_SECRET_REFRESH_TOKEN_VALUE",
	})
	if err != nil {
		t.Fatalf("CreateAccount oauth: %v", err)
	}
	handler := srv.Handler()

	loopReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18891/api/accounts/backup/export-plaintext", bytes.NewBufferString(`{}`))
	loopReq.RemoteAddr = "127.0.0.1:54321"
	loopReq.Header.Set("Content-Type", "application/json")
	loopReq.Header.Set("Origin", "http://127.0.0.1:18891")
	loopRec := httptest.NewRecorder()
	handler.ServeHTTP(loopRec, loopReq)
	if loopRec.Code != http.StatusOK {
		t.Fatalf("loopback plaintext export expected 200, got %d: %s", loopRec.Code, loopRec.Body.String())
	}
	if cc := loopRec.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	var exportResp struct {
		OK           bool   `json:"ok"`
		Filename     string `json:"filename"`
		Format       string `json:"format"`
		AccountCount int    `json:"account_count"`
		Content      string `json:"content"`
	}
	if err := json.Unmarshal(loopRec.Body.Bytes(), &exportResp); err != nil {
		t.Fatalf("decode plaintext export resp: %v", err)
	}
	if !exportResp.OK || exportResp.AccountCount != 2 {
		t.Fatalf("unexpected export resp: %+v", exportResp)
	}
	if exportResp.Format != "email----password----refresh_token----client_id" {
		t.Fatalf("format = %q", exportResp.Format)
	}
	if !strings.HasPrefix(exportResp.Filename, "maillite-accounts-") || !strings.HasSuffix(exportResp.Filename, ".txt") {
		t.Fatalf("filename = %q", exportResp.Filename)
	}
	wantPlain := "plain@gmail.com----app-pass-123--------"
	wantOAuth := "ops@outlook.com--------M.C599_SUPER_SECRET_REFRESH_TOKEN_VALUE----aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
	if !strings.Contains(exportResp.Content, wantPlain) {
		t.Fatalf("content missing password line %q: %s", wantPlain, exportResp.Content)
	}
	if !strings.Contains(exportResp.Content, wantOAuth) {
		t.Fatalf("content missing oauth line %q: %s", wantOAuth, exportResp.Content)
	}

	// 非回环明文 HTTP 请求（RemoteAddr 局域网 IP 且无 TLS）必须在解密前被 403 拦截
	cfg, _ := st.GetSettings()
	cfg.AllowLAN = true
	cfg.AccessPIN = ""
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatalf("save settings: %v", err)
	}
	httpReq := httptest.NewRequest(http.MethodPost, "http://192.168.1.50:18891/api/accounts/backup/export-plaintext", bytes.NewBufferString(`{}`))
	httpReq.RemoteAddr = "192.168.1.50:12345"
	httpReq.Header.Set("Content-Type", "application/json")
	httpRec := httptest.NewRecorder()
	handler.ServeHTTP(httpRec, httpReq)
	if httpRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-loopback plaintext HTTP export, got %d: %s", httpRec.Code, httpRec.Body.String())
	}
	if !strings.Contains(httpRec.Body.String(), "局域网明文 HTTP 禁止导出明文账号凭据") {
		t.Fatalf("unexpected 403 body: %s", httpRec.Body.String())
	}

	// 开启访问口令后，原生 TLS 非回环请求必须通过 PIN 校验，错误 PIN 返回 401
	cfg.AllowLAN = true
	cfg.AccessPIN = "135790"
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatalf("save settings with pin: %v", err)
	}
	loginReq := httptest.NewRequest(http.MethodPost, "http://mail.example.com:18891/api/lan-auth", bytes.NewBufferString(`{"pin":"135790"}`))
	loginReq.RemoteAddr = "192.168.1.50:12345"
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	handler.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("lan-auth failed: %d %s", loginRec.Code, loginRec.Body.String())
	}
	var authCookie *http.Cookie
	for _, c := range loginRec.Result().Cookies() {
		if c.Name == "mh_lan_auth" {
			authCookie = c
		}
	}
	if authCookie == nil {
		t.Fatalf("missing mh_lan_auth cookie after lan-auth")
	}

	tlsExport := func(pin string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "https://mail.example.com:18891/api/accounts/backup/export-plaintext", bytes.NewBufferString(`{"auth_pin":"`+pin+`"}`))
		req.RemoteAddr = "192.168.1.50:12345"
		req.TLS = &tls.ConnectionState{}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cookie", "mh_lan_auth="+authCookie.Value)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	wrongPINRec := tlsExport("000000")
	if wrongPINRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong PIN over TLS, got %d: %s", wrongPINRec.Code, wrongPINRec.Body.String())
	}
	rightPINRec := tlsExport("135790")
	if rightPINRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for correct PIN over TLS, got %d: %s", rightPINRec.Code, rightPINRec.Body.String())
	}
}

func TestOTPUXV2SettingsFieldsRoundTrip(t *testing.T) {
	srv, _ := newOTPUXTestServer(t, false)
	handler := srv.Handler()

	putSettings := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18891/api/settings", bytes.NewBufferString(body))
		req.RemoteAddr = "127.0.0.1:54321"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:18891")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	getSettings := func() store.SystemSettings {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18891/api/settings", nil)
		req.RemoteAddr = "127.0.0.1:54321"
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET settings failed: %d %s", rec.Code, rec.Body.String())
		}
		var out struct {
			Settings store.SystemSettings `json:"settings"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode settings: %v", err)
		}
		return out.Settings
	}

	groups := map[string]string{
		"1":                   "常用主号",
		" boss@example.com ":  "  Catch-All 域名  ",
		"   ":                 "空白键应被清理",
		"empty-value-account": "   ",
	}
	body, _ := json.Marshal(map[string]any{
		"desktop_notify":      true,
		"idle_keepalive_sec":  55,
		"account_groups":      groups,
		"clipboard_clear_sec": 30,
	})
	putRec := putSettings(string(body))
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT settings failed: %d %s", putRec.Code, putRec.Body.String())
	}
	got := getSettings()
	if got.ClipboardClearSec != 30 {
		t.Fatalf("ClipboardClearSec = %d, want 30", got.ClipboardClearSec)
	}
	if len(got.AccountGroups) != 2 || got.AccountGroups["1"] != "常用主号" || got.AccountGroups["boss@example.com"] != "Catch-All 域名" {
		t.Fatalf("account_groups not normalized/persisted: %+v", got.AccountGroups)
	}

	for _, sec := range []int{0, 60, 30} {
		b, _ := json.Marshal(map[string]any{
			"desktop_notify":      true,
			"idle_keepalive_sec":  55,
			"account_groups":      groups,
			"clipboard_clear_sec": sec,
		})
		r := putSettings(string(b))
		if r.Code != http.StatusOK {
			t.Fatalf("PUT settings clipboard_clear_sec=%d failed: %d %s", sec, r.Code, r.Body.String())
		}
		g := getSettings()
		if g.ClipboardClearSec != sec {
			t.Fatalf("ClipboardClearSec roundtrip = %d, want %d", g.ClipboardClearSec, sec)
		}
		if len(g.AccountGroups) != 2 || g.AccountGroups["1"] != "常用主号" {
			t.Fatalf("account_groups lost on sec=%d: %+v", sec, g.AccountGroups)
		}
	}

	// 局部更新未传 account_groups 或 clipboard_clear_sec 时保留已有值
	if r := putSettings(`{"clipboard_clear_sec":0}`); r.Code != http.StatusOK {
		t.Fatalf("partial PUT sec=0 failed: %d %s", r.Code, r.Body.String())
	}
	g := getSettings()
	if g.ClipboardClearSec != 0 || len(g.AccountGroups) != 2 || g.AccountGroups["boss@example.com"] != "Catch-All 域名" {
		t.Fatalf("partial PUT sec=0 did not preserve account_groups: %+v", g)
	}
	if r := putSettings(`{"desktop_notify":true}`); r.Code != http.StatusOK {
		t.Fatalf("partial PUT without sec failed: %d %s", r.Code, r.Body.String())
	}
	g = getSettings()
	if g.ClipboardClearSec != 0 {
		t.Fatalf("partial PUT without clipboard_clear_sec reset value to %d, want 0", g.ClipboardClearSec)
	}

	// 越界值钳制：< 0 钳为 0，> 600 钳为 600
	if r := putSettings(`{"clipboard_clear_sec":-5}`); r.Code != http.StatusOK {
		t.Fatalf("PUT negative sec failed: %d %s", r.Code, r.Body.String())
	}
	if g = getSettings(); g.ClipboardClearSec != 0 {
		t.Fatalf("negative ClipboardClearSec = %d, want 0", g.ClipboardClearSec)
	}
	if r := putSettings(`{"clipboard_clear_sec":999}`); r.Code != http.StatusOK {
		t.Fatalf("PUT over-max sec failed: %d %s", r.Code, r.Body.String())
	}
	if g = getSettings(); g.ClipboardClearSec != 600 {
		t.Fatalf("over-max ClipboardClearSec = %d, want 600", g.ClipboardClearSec)
	}
}
