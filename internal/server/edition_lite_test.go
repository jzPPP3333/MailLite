//go:build lite

package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestLiteEditionPhysicalStripping(t *testing.T) {
	tmp := t.TempDir()
	vault, err := crypto.NewVaultFromDir(tmp, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(tmp, "lite.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, filepath.Join(tmp, "atts"))
	cfg := &config.Config{Host: "127.0.0.1", Port: 18888, DataDir: tmp}
	srv := New(cfg, st, mgr, hub)

	// 1. /api/health 明确返回 edition = "lite"
	hReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/health", nil)
	hReq.RemoteAddr = "127.0.0.1:50000"
	hRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(hRec, hReq)
	var hData map[string]any
	_ = json.Unmarshal(hRec.Body.Bytes(), &hData)
	if hData["edition"] != "lite" {
		t.Fatalf("expected edition=lite, got %v", hData["edition"])
	}

	// 2. 所有外发与在线翻译路由在 Lite 版中均未注册（返回 404）
	strippedRoutes := []string{
		"/api/tg/send",
		"/api/messages/1/translate",
		"/api/notify/test-bark",
		"/api/notify/test-tg",
	}
	for _, route := range strippedRoutes {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888"+route, nil)
		req.RemoteAddr = "127.0.0.1:50001"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("route %s should be 404 in lite edition, got %d", route, rec.Code)
		}
	}

	tgGetReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/tg/threads", nil)
	tgGetReq.RemoteAddr = "127.0.0.1:50002"
	tgGetRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(tgGetRec, tgGetReq)
	if tgGetRec.Code != http.StatusNotFound {
		t.Fatalf("expected /api/tg/threads to be 404 in lite edition, got %d", tgGetRec.Code)
	}
}
