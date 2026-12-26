package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
)

func TestSystemDiagnosticsLogEndpoint(t *testing.T) {
	t.Setenv("MAILLITE_LOG_FILE", "")
	t.Setenv("MAILLITE_LOG_LEVEL", "info")

	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "0.0.0.0",
		Port:       18931,
		DataDir:    dir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "diag.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	enabled := true
	if _, err := st.CreateAccount(store.AccountInput{
		Email:    "owner@shop.test",
		Provider: "custom",
		IMAPHost: "imap.shop.test",
		IMAPPort: 993,
		Password: "secret",
		Enabled:  &enabled,
	}); err != nil {
		t.Fatal(err)
	}

	logsDir := filepath.Join(dir, "logs")
	if err := os.MkdirAll(logsDir, 0o700); err != nil {
		t.Fatal(err)
	}
	logContent := strings.Join([]string{
		`{"time":"2026-12-26T00:00:01Z","level":"WARN","msg":"slow request for alice@example.com"}`,
		`{"time":"2026-12-26T00:00:02Z","level":"ERROR","msg":"token mht_secret999 failed at /Users/secretuser/Library/maillite data ` + dir + `"}`,
	}, "\n") + "\n"
	if err := os.WriteFile(filepath.Join(logsDir, "maillite.log"), []byte(logContent), 0o600); err != nil {
		t.Fatal(err)
	}

	srv := New(cfg, st, nil, notify.NewHub())

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/system/diagnostics/log", nil)
	req.Host = "127.0.0.1:18931"
	req.RemoteAddr = "127.0.0.1:41000"
	srv.Handler().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 = %d, 期望 200, body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, 期望 no-store", got)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Fatalf("Content-Type = %q, 期望 JSON", ct)
	}

	var bundle obs.DiagnosticBundle
	if err := json.Unmarshal(rec.Body.Bytes(), &bundle); err != nil {
		t.Fatalf("解析响应 JSON 失败: %v, body=%s", err, rec.Body.String())
	}
	if !strings.HasPrefix(bundle.Filename, "maillite-diagnostics-") || !strings.HasSuffix(bundle.Filename, ".txt") {
		t.Fatalf("Filename 非法: %q", bundle.Filename)
	}
	if bundle.SizeBytes != len(bundle.Content) || bundle.SizeBytes == 0 {
		t.Fatalf("SizeBytes = %d, 期望 len(Content)=%d 且非零", bundle.SizeBytes, len(bundle.Content))
	}
	if !bundle.LogFileAvailable {
		t.Fatal("期望 LogFileAvailable=true")
	}
	if bundle.LineCount != 2 || bundle.ErrorCount != 1 || bundle.WarnCount != 1 || bundle.Truncated {
		t.Fatalf("统计字段异常: %+v", bundle)
	}
	for _, want := range []string{
		"MailLite Diagnostics (Sanitized)",
		"Version: ",
		"AccountCount: 1",
		"LogFile: available",
		"--- Recent Logs ---",
		"a***@example.com",
		"[REDACTED]",
		"<HOME>",
		"<DATA_DIR>",
	} {
		if !strings.Contains(bundle.Content, want) {
			t.Fatalf("Content 缺少 %q:\n%s", want, bundle.Content)
		}
	}
	for _, sensitive := range []string{
		"alice@example.com",
		"mht_secret999",
		"secretuser",
		dir,
	} {
		if strings.Contains(bundle.Content, sensitive) {
			t.Fatalf("Content 泄露敏感原文 %q:\n%s", sensitive, bundle.Content)
		}
	}
}

func TestSystemDiagnosticsLogEndpointErrorsAndSelected(t *testing.T) {
	t.Setenv("MAILLITE_LOG_FILE", "")
	t.Setenv("MAILLITE_LOG_LEVEL", "info")

	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "0.0.0.0",
		Port:       18932,
		DataDir:    dir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "diag.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	logsDir := filepath.Join(dir, "logs")
	if err := os.MkdirAll(logsDir, 0o700); err != nil {
		t.Fatal(err)
	}
	logContent := strings.Join([]string{
		`{"time":"2026-12-26T00:00:00Z","level":"INFO","msg":"bootstrap-ok"}`,
		`{"time":"2026-12-26T00:00:01Z","level":"INFO","msg":"worker-idle"}`,
		`{"time":"2026-12-26T00:00:02Z","level":"INFO","msg":"worker-progress"}`,
		`{"time":"2026-12-26T00:00:03Z","level":"INFO","msg":"worker-retry"}`,
		`{"time":"2026-12-26T00:00:04Z","level":"ERROR","id":"req-alpha","msg":"sync failed for alice@example.com"}`,
		`{"time":"2026-12-26T00:00:05Z","level":"INFO","msg":"after-alpha"}`,
		`{"time":"2026-12-26T00:00:06Z","level":"INFO","msg":"after-alpha-2"}`,
		`{"time":"2026-12-26T00:00:07Z","level":"INFO","msg":"after-alpha-3"}`,
		`{"time":"2026-12-26T00:00:08Z","level":"INFO","msg":"gap-1"}`,
		`{"time":"2026-12-26T00:00:09Z","level":"INFO","msg":"gap-2"}`,
		`{"time":"2026-12-26T00:00:10Z","level":"INFO","msg":"gap-3"}`,
		`{"time":"2026-12-26T00:00:11Z","level":"INFO","msg":"gap-4"}`,
		`{"time":"2026-12-26T00:00:12Z","level":"INFO","msg":"gap-5"}`,
		`{"time":"2026-12-26T00:00:13Z","level":"WARN","id":"req-beta","msg":"slow sql for bob@example.com"}`,
		`{"time":"2026-12-26T00:00:14Z","level":"INFO","msg":"tail-1"}`,
		`{"time":"2026-12-26T00:00:15Z","level":"INFO","msg":"tail-2"}`,
	}, "\n") + "\n"
	if err := os.WriteFile(filepath.Join(logsDir, "maillite.log"), []byte(logContent), 0o600); err != nil {
		t.Fatal(err)
	}

	srv := New(cfg, st, nil, notify.NewHub())

	doGet := func(path string) (*httptest.ResponseRecorder, obs.DiagnosticBundle) {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Host = "127.0.0.1:18932"
		req.RemoteAddr = "127.0.0.1:41000"
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s 状态码 = %d, 期望 200, body=%s", path, rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("%s Cache-Control = %q, 期望 no-store", path, got)
		}
		var bundle obs.DiagnosticBundle
		if err := json.Unmarshal(rec.Body.Bytes(), &bundle); err != nil {
			t.Fatalf("%s 解析响应 JSON 失败: %v, body=%s", path, err, rec.Body.String())
		}
		return rec, bundle
	}

	_, errorsBundle := doGet("/api/system/diagnostics/log?mode=errors")
	if errorsBundle.Mode != "errors" {
		t.Fatalf("mode=errors 返回 Mode=%q", errorsBundle.Mode)
	}
	if !strings.Contains(errorsBundle.Content, "sync failed") || !strings.Contains(errorsBundle.Content, "slow sql") {
		t.Fatalf("mode=errors 应包含全部异常事件:\n%s", errorsBundle.Content)
	}
	if strings.Contains(errorsBundle.Content, "bootstrap-ok") {
		t.Fatalf("mode=errors 不应包含无关上下文之外的日志:\n%s", errorsBundle.Content)
	}
	for _, sensitive := range []string{"alice@example.com", "bob@example.com"} {
		if strings.Contains(errorsBundle.Content, sensitive) {
			t.Fatalf("mode=errors 泄露敏感原文 %q:\n%s", sensitive, errorsBundle.Content)
		}
	}

	_, selectedByReq := doGet("/api/system/diagnostics/log?mode=selected&request_id=req-beta")
	if selectedByReq.Mode != "selected" {
		t.Fatalf("mode=selected 返回 Mode=%q", selectedByReq.Mode)
	}
	if !strings.Contains(selectedByReq.Content, "slow sql") {
		t.Fatalf("request_id=req-beta 应包含目标事件:\n%s", selectedByReq.Content)
	}
	if strings.Contains(selectedByReq.Content, "sync failed") {
		t.Fatalf("request_id=req-beta 不应包含其他错误:\n%s", selectedByReq.Content)
	}
	if len(selectedByReq.SelectedEventIDs) != 1 {
		t.Fatalf("SelectedEventIDs = %v, 期望 1 项", selectedByReq.SelectedEventIDs)
	}

	_, selectedByID := doGet("/api/system/diagnostics/log?mode=selected&events=" + selectedByReq.SelectedEventIDs[0])
	if !strings.Contains(selectedByID.Content, "slow sql") || strings.Contains(selectedByID.Content, "sync failed") {
		t.Fatalf("events 精准筛选异常:\n%s", selectedByID.Content)
	}

	_, fallback := doGet("/api/system/diagnostics/log?mode=bogus")
	if fallback.Mode != "recent" {
		t.Fatalf("非法 mode 应回落 recent，实际 %q", fallback.Mode)
	}
	if !strings.Contains(fallback.Content, "--- Recent Logs ---") {
		t.Fatalf("recent 模式缺少日志区:\n%s", fallback.Content)
	}
}
