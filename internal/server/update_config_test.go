package server

import (
	"bytes"
	"context"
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

func TestUpdateProgressEndpointAndConfigPayload(t *testing.T) {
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
	cfg := &config.Config{Host: "127.0.0.1", Port: 18892, DataDir: tmp}
	srv := New(cfg, st, mgr, hub)

	// 1. 默认进度应为 idle
	getReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18892/api/system/update/progress", nil)
	getReq.RemoteAddr = "127.0.0.1:51101"
	getRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /api/system/update/progress failed: %d %s", getRec.Code, getRec.Body.String())
	}
	var initial updater.UpdateProgress
	if err := json.Unmarshal(getRec.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if initial.Phase != "idle" || initial.Active {
		t.Fatalf("expected default idle inactive progress, got %+v", initial)
	}

	// 2. 发布实时进度后应能从 progress API 与 config payload 中读取完整字段
	srv.publishUpdateProgress(updater.UpdateProgress{
		Active:           true,
		Mode:             "apply",
		Phase:            "downloading",
		Version:          "v1.4.0",
		AssetName:        "maillite-v1.4.0-linux-amd64.tar.gz",
		DownloadedBytes:  1024,
		TotalBytes:       4096,
		Percent:          25,
		SpeedBytesPerSec: 512,
		ETASeconds:       6,
		Message:          "downloading",
	})
	getReq2 := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18892/api/system/update/progress", nil)
	getReq2.RemoteAddr = "127.0.0.1:51102"
	getRec2 := httptest.NewRecorder()
	srv.Handler().ServeHTTP(getRec2, getReq2)
	if getRec2.Code != http.StatusOK {
		t.Fatalf("GET /api/system/update/progress after publish failed: %d %s", getRec2.Code, getRec2.Body.String())
	}
	var live updater.UpdateProgress
	if err := json.Unmarshal(getRec2.Body.Bytes(), &live); err != nil {
		t.Fatal(err)
	}
	if !live.Active || live.Mode != "apply" || live.Phase != "downloading" || live.Version != "v1.4.0" ||
		live.AssetName != "maillite-v1.4.0-linux-amd64.tar.gz" || live.DownloadedBytes != 1024 || live.TotalBytes != 4096 ||
		live.Percent != 25 || live.SpeedBytesPerSec != 512 || live.ETASeconds != 6 || live.UpdatedAt == "" {
		t.Fatalf("unexpected live progress payload: %+v", live)
	}

	cfgReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18892/api/system/update/config", nil)
	cfgReq.RemoteAddr = "127.0.0.1:51103"
	cfgRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(cfgRec, cfgReq)
	if cfgRec.Code != http.StatusOK {
		t.Fatalf("GET /api/system/update/config failed: %d %s", cfgRec.Code, cfgRec.Body.String())
	}
	var cfgResp struct {
		Progress *updater.UpdateProgress `json:"progress"`
	}
	if err := json.Unmarshal(cfgRec.Body.Bytes(), &cfgResp); err != nil {
		t.Fatal(err)
	}
	if cfgResp.Progress == nil || cfgResp.Progress.Phase != "downloading" || cfgResp.Progress.Percent != 25 || !cfgResp.Progress.Active {
		t.Fatalf("expected update config payload to include live progress, got %+v", cfgResp.Progress)
	}
}

func TestUpdateCancelEndpointIdleDownloadingAndAtomicPhase(t *testing.T) {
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
	cfg := &config.Config{Host: "127.0.0.1", Port: 18893, DataDir: tmp}
	srv := New(cfg, st, mgr, hub)

	postCancel := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18893/api/system/update/cancel", nil)
		req.RemoteAddr = "127.0.0.1:51201"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		return rec
	}

	// 1. 空闲态取消：返回 200 { ok: true, cancelled: false }
	idleRec := postCancel()
	if idleRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for idle cancel, got %d %s", idleRec.Code, idleRec.Body.String())
	}
	var idleResp struct {
		OK        bool   `json:"ok"`
		Cancelled bool   `json:"cancelled"`
		Phase     string `json:"phase"`
	}
	if err := json.Unmarshal(idleRec.Body.Bytes(), &idleResp); err != nil {
		t.Fatal(err)
	}
	if !idleResp.OK || idleResp.Cancelled || idleResp.Phase != "idle" {
		t.Fatalf("unexpected idle cancel response: %+v", idleResp)
	}

	// 2. downloading 阶段取消：触发任务 ctx 取消，返回 cancelled=true，进度收敛为 cancelled/inactive
	taskCtx, taskToken, cleanupTask := srv.beginUpdateTask(context.Background())
	srv.publishUpdateProgress(updater.UpdateProgress{
		Active:  true,
		Mode:    "apply",
		Phase:   "downloading",
		Version: "v1.9.0",
		Percent: 30,
	})
	if p := srv.currentUpdateProgress(); !p.Cancellable {
		t.Fatalf("expected downloading progress to be cancellable, got %+v", p)
	}
	dlRec := postCancel()
	if dlRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for downloading cancel, got %d %s", dlRec.Code, dlRec.Body.String())
	}
	var dlResp struct {
		OK        bool   `json:"ok"`
		Cancelled bool   `json:"cancelled"`
		Phase     string `json:"phase"`
	}
	if err := json.Unmarshal(dlRec.Body.Bytes(), &dlResp); err != nil {
		t.Fatal(err)
	}
	if !dlResp.OK || !dlResp.Cancelled || dlResp.Phase != "cancelled" {
		t.Fatalf("unexpected downloading cancel response: %+v", dlResp)
	}
	select {
	case <-taskCtx.Done():
	default:
		t.Fatalf("expected task context to be cancelled")
	}
	if !srv.wasUpdateTaskCancelled(taskToken) {
		t.Fatalf("expected task to be marked cancelled")
	}
	prog := srv.currentUpdateProgress()
	if prog.Phase != "cancelled" || prog.Active || prog.Cancellable {
		t.Fatalf("expected cancelled inactive progress, got %+v", prog)
	}
	cleanupTask()

	// 3. applying 原子阶段拒绝取消：返回 409 且不触发取消
	atomicCtx, atomicToken, cleanupAtomic := srv.beginUpdateTask(context.Background())
	defer cleanupAtomic()
	srv.publishUpdateProgress(updater.UpdateProgress{
		Active:  true,
		Mode:    "apply",
		Phase:   "applying",
		Percent: 100,
	})
	atomicRec := postCancel()
	if atomicRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 for atomic phase cancel, got %d %s", atomicRec.Code, atomicRec.Body.String())
	}
	if atomicCtx.Err() != nil {
		t.Fatalf("expected atomic task context to remain active, err=%v", atomicCtx.Err())
	}
	if srv.wasUpdateTaskCancelled(atomicToken) {
		t.Fatalf("expected atomic task not to be marked cancelled")
	}
	atomicProg := srv.currentUpdateProgress()
	if atomicProg.Phase != "applying" || !atomicProg.Active || atomicProg.Cancellable {
		t.Fatalf("unexpected progress after rejected cancel: %+v", atomicProg)
	}
}
