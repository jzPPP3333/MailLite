package server

import (
	"bytes"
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
	"mailbox-hub/internal/updater"
)

func TestUpdateConfigPersistenceAndSettingsPreservation(t *testing.T) {
	tmp := t.TempDir()
	vault, err := crypto.NewVaultFromDir(tmp, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(tmp, "test.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, filepath.Join(tmp, "atts"))
	cfg := &config.Config{Host: "127.0.0.1", Port: 18891, DataDir: tmp}
	srv := New(cfg, st, mgr, hub)

	// 1. 默认配置：官方源 + 自动更新默认关闭
	getReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18891/api/system/update/config", nil)
	getReq.RemoteAddr = "127.0.0.1:51001"
	getRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /api/system/update/config failed: %d %s", getRec.Code, getRec.Body.String())
	}
	var initResp struct {
		SourceID   string                 `json:"source_id"`
		Sources    []updater.UpdateSource `json:"sources"`
		AutoUpdate bool                   `json:"auto_update"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &initResp); err != nil {
		t.Fatal(err)
	}
	if initResp.SourceID != updater.SourceIDGitHub || initResp.AutoUpdate {
		t.Fatalf("unexpected default update config: %+v", initResp)
	}
	if config.IsLite {
		if len(initResp.Sources) != 1 || initResp.Sources[0].ID != updater.SourceIDGitHub {
			t.Fatalf("lite edition must only expose official github source, got %+v", initResp.Sources)
		}
		// Lite 版应拒绝保存第三方自定义源
		customBody := `{"source_id":"custom_corp","auto_update":true,"custom_sources":[{"id":"custom_corp","name":"企业镜像","base_url":"https://mirror.example.com/"}]}`
		customReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18891/api/system/update/config", bytes.NewBufferString(customBody))
		customReq.RemoteAddr = "127.0.0.1:51003"
		customRec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(customRec, customReq)
		if customRec.Code != http.StatusBadRequest {
			t.Fatalf("lite edition should reject custom mirror sources, got %d %s", customRec.Code, customRec.Body.String())
		}
		// Lite 版允许开启官方源后台自动下载更新
		autoBody := `{"source_id":"github","auto_update":true}`
		autoReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18891/api/system/update/config", bytes.NewBufferString(autoBody))
		autoReq.RemoteAddr = "127.0.0.1:51004"
		autoRec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(autoRec, autoReq)
		if autoRec.Code != http.StatusOK {
			t.Fatalf("lite edition should persist auto_update=true on official github source, got %d %s", autoRec.Code, autoRec.Body.String())
		}
		var liteSaved struct {
			SourceID   string `json:"source_id"`
			AutoUpdate bool   `json:"auto_update"`
		}
		_ = json.Unmarshal(autoRec.Body.Bytes(), &liteSaved)
		if liteSaved.SourceID != updater.SourceIDGitHub || !liteSaved.AutoUpdate {
			t.Fatalf("unexpected lite auto_update save result: %+v", liteSaved)
		}
		return
	}
	if len(initResp.Sources) < 2 {
		t.Fatalf("expected builtin mirrors alongside official source, got %d", len(initResp.Sources))
	}

	// 2. 拒绝 SSRF 内网自定义源
	badBody := `{"custom_sources":[{"id":"bad_1","name":"Evil","base_url":"http://127.0.0.1:9999"}]}`
	badReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18891/api/system/update/config", bytes.NewBufferString(badBody))
	badReq.RemoteAddr = "127.0.0.1:51002"
	badRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unsafe custom source, got %d %s", badRec.Code, badRec.Body.String())
	}

	// 3. 添加合法自定义源、切换使用并开启自动更新（Lite 下自动更新保持关闭）
	okBody := `{"source_id":"custom_corp","auto_update":true,"custom_sources":[{"id":"custom_corp","name":"企业镜像","base_url":"https://mirror.example.com/"}]}`
	putReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18891/api/system/update/config", bytes.NewBufferString(okBody))
	putReq.RemoteAddr = "127.0.0.1:51003"
	putRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/system/update/config failed: %d %s", putRec.Code, putRec.Body.String())
	}
	var savedResp struct {
		SourceID   string                 `json:"source_id"`
		Sources    []updater.UpdateSource `json:"sources"`
		AutoUpdate bool                   `json:"auto_update"`
	}
	_ = json.Unmarshal(putRec.Body.Bytes(), &savedResp)
	if savedResp.SourceID != "custom_corp" {
		t.Fatalf("expected source_id=custom_corp, got %q", savedResp.SourceID)
	}
	if config.IsLite && savedResp.AutoUpdate {
		t.Fatalf("lite edition must keep auto_update=false")
	}
	if !config.IsLite && !savedResp.AutoUpdate {
		t.Fatalf("full edition should persist auto_update=true")
	}

	// 4. 在普通系统设置页面保存常规配置，必须完整保留已设置的更新源与自动更新开关
	putSettingsReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18891/api/settings", bytes.NewBufferString(`{"desktop_notify":true,"idle_keepalive_sec":55}`))
	putSettingsReq.RemoteAddr = "127.0.0.1:51004"
	putSettingsRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(putSettingsRec, putSettingsReq)
	if putSettingsRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/settings failed: %d %s", putSettingsRec.Code, putSettingsRec.Body.String())
	}
	after, err := st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if after.UpdateSourceID != "custom_corp" || len(after.CustomUpdateSources) != 1 || after.CustomUpdateSources[0].BaseURL != "https://mirror.example.com" {
		t.Fatalf("regular settings save clobbered update source config: %+v", after)
	}

	// 5. 拒绝版本回退/指定版本安装参数（stage / apply 均应返回 400）
	for _, path := range []string{"/api/system/update/stage", "/api/system/update/apply"} {
		rbReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18891"+path, bytes.NewBufferString(`{"version":"v1.2.0"}`))
		rbReq.RemoteAddr = "127.0.0.1:51005"
		rbRec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rbRec, rbReq)
		if rbRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 rejecting version rollback on %s, got %d %s", path, rbRec.Code, rbRec.Body.String())
		}
	}
}
