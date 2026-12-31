//go:build !lite

package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/store"
)

// TestFullEditionRejectsOnlyInRoutesAndFields 验证单向功能流铁律：
// MailLite Full 构建下不得注册 OnlyIn 专属路由，不得对外暴露/保存 OnlyIn 专属设置项，
// 且云端鉴权模式下签名图片代理路由仍正常放行给 handleProxyImage 验签。
func TestFullEditionRejectsOnlyInRoutesAndFields(t *testing.T) {
	srv, _, st := setupOAuthServerTest(t)

	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "full-iso@example.com",
		Provider: "custom",
		IMAPHost: "127.0.0.1",
		Password: "secret-password",
	})
	if err != nil {
		t.Fatalf("CreateAccount failed: %v", err)
	}
	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         1,
		Subject:     "Confirm login",
		FromAddress: "auth@example.com",
		ToAddress:   acc.Email,
		ReceivedAt:  time.Now(),
		VerifyURL:   "https://example.com/verify?t=1",
	})
	if err != nil {
		t.Fatalf("SaveMessage failed: %v", err)
	}

	// 1. 4 条 OnlyIn 专属路由在 Full 下必须全部未注册（404）
	onlyInCases := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/system/sync-stats", ""},
		{http.MethodPost, "/api/accounts/backup/export-plaintext", `{}`},
		{http.MethodPost, "/api/accounts/" + itoa64(acc.ID) + "/otp-burst", `{"duration_sec":60}`},
		{http.MethodGet, "/api/messages/" + itoa64(msgID) + "/otp-diagnose", ""},
	}
	for _, tc := range onlyInCases {
		req := httptest.NewRequest(tc.method, "http://127.0.0.1:18888"+tc.path, strings.NewReader(tc.body))
		req.RemoteAddr = "127.0.0.1:54321"
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("Full edition must not expose OnlyIn route %s %s: got %d (%s)", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// 2. PUT /api/settings 忽略 OnlyIn 专属字段，GET /api/settings 不暴露 account_groups / clipboard_clear_sec
	putReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18888/api/settings", strings.NewReader(`{
		"clipboard_clear_sec": 30,
		"account_groups": {"1": "Outlook 接码池"}
	}`))
	putReq.RemoteAddr = "127.0.0.1:54321"
	putReq.Header.Set("Content-Type", "application/json")
	putRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/settings failed: %d (%s)", putRec.Code, putRec.Body.String())
	}

	getReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/settings", nil)
	getReq.RemoteAddr = "127.0.0.1:54321"
	getRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /api/settings failed: %d (%s)", getRec.Code, getRec.Body.String())
	}
	var payload struct {
		Settings map[string]any `json:"settings"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode settings failed: %v", err)
	}
	if _, ok := payload.Settings["account_groups"]; ok {
		t.Fatalf("Full GET /api/settings must not expose account_groups: %v", payload.Settings)
	}
	if _, ok := payload.Settings["clipboard_clear_sec"]; ok {
		t.Fatalf("Full GET /api/settings must not expose clipboard_clear_sec: %v", payload.Settings)
	}

	// 3. Full 验证码箱与角标计数不把纯确认链接（无 otp_code）误算为验证码邮件
	counts, err := st.GetOverviewCounts()
	if err != nil {
		t.Fatalf("GetOverviewCounts failed: %v", err)
	}
	if counts.OTP != 0 {
		t.Fatalf("Full edition OTP overview count must exclude verify_url-only messages, got %d", counts.OTP)
	}

	// 4. 云端 RequireAuth 模式下，带 u/exp/sig 的签名图片代理路由必须放行至 handleProxyImage（不应被鉴权中间件直接拦成 401）
	srv.cfg.RequireAuth = true
	proxyReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/messages/"+itoa64(msgID)+"/proxy-image?u=aHR0cHM6Ly9leGFtcGxlLmNvbS9hLnBuZw&exp=1&sig=bad", nil)
	proxyReq.RemoteAddr = "203.0.113.10:44321"
	proxyRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(proxyRec, proxyReq)
	if proxyRec.Code == http.StatusUnauthorized || proxyRec.Code == http.StatusServiceUnavailable {
		t.Fatalf("Full signed /proxy-image should bypass session cookie wall and reach signature check, got %d (%s)", proxyRec.Code, proxyRec.Body.String())
	}
}
