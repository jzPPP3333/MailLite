package obs

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

func writeDiagLog(t *testing.T, dataDir string, lines []string) string {
	t.Helper()
	logsDir := filepath.Join(dataDir, "logs")
	if err := os.MkdirAll(logsDir, 0o700); err != nil {
		t.Fatalf("创建日志目录失败: %v", err)
	}
	logPath := filepath.Join(logsDir, "maillite.log")
	content := ""
	if len(lines) > 0 {
		content = strings.Join(lines, "\n") + "\n"
	}
	if err := os.WriteFile(logPath, []byte(content), 0o600); err != nil {
		t.Fatalf("写入日志文件失败: %v", err)
	}
	return logPath
}

func TestBuildDiagnosticBundleNormalReadAndCounts(t *testing.T) {
	t.Setenv("MAILLITE_LOG_FILE", "")
	t.Setenv("MAILLITE_LOG_LEVEL", "debug")
	dir := t.TempDir()
	writeDiagLog(t, dir, []string{
		`{"time":"2026-12-26T00:00:01Z","level":"INFO","msg":"started"}`,
		`{"time":"2026-12-26T00:00:02Z","level":"WARN","msg":"slow query"}`,
		`{"time":"2026-12-26T00:00:03Z","level":"ERROR","msg":"sync failed"}`,
	})

	bundle := BuildDiagnosticBundle(DiagnosticOptions{
		DataDir:      dir,
		Version:      "v1.4.0",
		AccountCount: 2,
		HomeDir:      "/nonexistent-diag-home",
	})

	if !bundle.LogFileAvailable {
		t.Fatal("期望 LogFileAvailable=true")
	}
	if bundle.LineCount != 3 {
		t.Fatalf("LineCount = %d, 期望 3", bundle.LineCount)
	}
	if bundle.ErrorCount != 1 {
		t.Fatalf("ErrorCount = %d, 期望 1", bundle.ErrorCount)
	}
	if bundle.WarnCount != 1 {
		t.Fatalf("WarnCount = %d, 期望 1", bundle.WarnCount)
	}
	if bundle.Truncated {
		t.Fatal("未超限时 Truncated 应为 false")
	}
	if bundle.SizeBytes != len(bundle.Content) {
		t.Fatalf("SizeBytes = %d, 期望 len(Content)=%d", bundle.SizeBytes, len(bundle.Content))
	}
	if !regexp.MustCompile(`^maillite-diagnostics-\d{8}-\d{6}\.txt$`).MatchString(bundle.Filename) {
		t.Fatalf("Filename 格式非法: %q", bundle.Filename)
	}
	for _, want := range []string{
		"MailLite Diagnostics (Sanitized)",
		"GeneratedAt: ",
		"Version: v1.4.0",
		"Platform: " + runtime.GOOS + "/" + runtime.GOARCH,
		"GoVersion: " + runtime.Version(),
		"LogLevel: debug",
		"AccountCount: 2",
		"LogFile: available",
		"LogSummary: lines=3 errors=1 warns=1 truncated=false",
		"--- Recent Logs ---",
		`"msg":"sync failed"`,
	} {
		if !strings.Contains(bundle.Content, want) {
			t.Fatalf("Content 缺少 %q:\n%s", want, bundle.Content)
		}
	}
}

func TestBuildDiagnosticBundleTruncatesByMaxLines(t *testing.T) {
	t.Setenv("MAILLITE_LOG_FILE", "")
	dir := t.TempDir()
	lines := make([]string, 0, 25)
	for i := 0; i < 25; i++ {
		lines = append(lines, `{"level":"INFO","msg":"`+pad2(i)+`"}`)
	}
	writeDiagLog(t, dir, lines)

	bundle := BuildDiagnosticBundle(DiagnosticOptions{
		DataDir:  dir,
		MaxLines: 10,
		HomeDir:  "/nonexistent-diag-home",
	})
	if !bundle.Truncated {
		t.Fatal("超过 MaxLines 时 Truncated 应为 true")
	}
	if bundle.LineCount != 10 {
		t.Fatalf("LineCount = %d, 期望 10", bundle.LineCount)
	}
	if strings.Contains(bundle.Content, `"msg":"00"`) {
		t.Fatal("尾部截断后不应包含最早日志行")
	}
	for i := 15; i < 25; i++ {
		if !strings.Contains(bundle.Content, `"msg":"`+pad2(i)+`"`) {
			t.Fatalf("尾部截断后应保留最后 10 行，缺少 msg=%s", pad2(i))
		}
	}
	if !strings.Contains(bundle.Content, "truncated=true") {
		t.Fatal("LogSummary 应标注 truncated=true")
	}
}

func pad2(i int) string {
	if i < 10 {
		return "0" + string(rune('0'+i))
	}
	return string(rune('0'+i/10)) + string(rune('0'+i%10))
}

func TestBuildDiagnosticBundleTruncatesByMaxBytesTail(t *testing.T) {
	t.Setenv("MAILLITE_LOG_FILE", "")
	dir := t.TempDir()
	var lines []string
	for i := 0; i < 60; i++ {
		lines = append(lines, `{"level":"INFO","msg":"entry-`+pad2(i)+`-`+strings.Repeat("x", 80)+`"}`)
	}
	writeDiagLog(t, dir, lines)

	maxBytes := 500
	bundle := BuildDiagnosticBundle(DiagnosticOptions{
		DataDir:  dir,
		MaxBytes: maxBytes,
		HomeDir:  "/nonexistent-diag-home",
	})
	if !bundle.Truncated {
		t.Fatal("超过 MaxBytes 时 Truncated 应为 true")
	}
	if !bundle.LogFileAvailable {
		t.Fatal("字节截断后仍应为 LogFileAvailable=true")
	}
	if bundle.LineCount == 0 || bundle.LineCount >= 60 {
		t.Fatalf("LineCount = %d, 期望介于 1 与 59 之间", bundle.LineCount)
	}
	logsSection := bundle.Content[strings.Index(bundle.Content, "--- Recent Logs ---")+len("--- Recent Logs ---"):]
	retained := strings.Split(strings.TrimSpace(logsSection), "\n")
	if len(retained) != bundle.LineCount {
		t.Fatalf("日志区行数 = %d, 期望等于 LineCount=%d", len(retained), bundle.LineCount)
	}
	for _, line := range retained {
		if !strings.HasPrefix(line, `{"level":"INFO"`) || !strings.HasSuffix(line, `"}`) {
			t.Fatalf("截断后出现残缺日志行: %q", line)
		}
	}
	if !strings.Contains(bundle.Content, `"msg":"entry-59-`) {
		t.Fatal("应保留文件最末尾日志行")
	}
	if len(logsSection) > maxBytes+64 {
		t.Fatalf("截断后日志区字节数 %d 超出 MaxBytes=%d 预期范围", len(logsSection), maxBytes)
	}
}

func TestBuildDiagnosticBundleSanitizesSensitiveData(t *testing.T) {
	t.Setenv("MAILLITE_LOG_FILE", "")
	dir := t.TempDir()
	writeDiagLog(t, dir, []string{
		`{"level":"ERROR","msg":"user alice@example.com token mht_secret999 auth Bearer eyJaaa.bbb.ccc path /Users/secretuser/Library/maillite"}`,
		`{"level":"WARN","msg":"win path C:\\Users\\bob\\AppData\\maillite and C:\Users\carol\AppData and data ` + dir + `"}`,
	})

	bundle := BuildDiagnosticBundle(DiagnosticOptions{
		DataDir: dir,
		HomeDir: "/Users/secretuser",
	})
	for _, sensitive := range []string{
		"alice@example.com",
		"mht_secret999",
		"eyJaaa.bbb.ccc",
		"secretuser",
		`C:\\Users\\bob`,
		`C:\Users\carol`,
		dir,
	} {
		if strings.Contains(bundle.Content, sensitive) {
			t.Fatalf("脱敏后仍出现敏感原文 %q:\n%s", sensitive, bundle.Content)
		}
	}
	for _, want := range []string{"<HOME>", "<DATA_DIR>", "a***@example.com", "[REDACTED]"} {
		if !strings.Contains(bundle.Content, want) {
			t.Fatalf("脱敏结果缺少占位符 %q:\n%s", want, bundle.Content)
		}
	}
	if bundle.ErrorCount != 1 || bundle.WarnCount != 1 {
		t.Fatalf("级别统计错误: errors=%d warns=%d", bundle.ErrorCount, bundle.WarnCount)
	}
}

func TestBuildDiagnosticBundleUnavailableAndOff(t *testing.T) {
	t.Setenv("MAILLITE_LOG_FILE", "")
	dir := t.TempDir()
	bundle := BuildDiagnosticBundle(DiagnosticOptions{DataDir: dir})
	if bundle.LogFileAvailable {
		t.Fatal("无日志文件时 LogFileAvailable 应为 false")
	}
	if bundle.LineCount != 0 || bundle.ErrorCount != 0 || bundle.WarnCount != 0 || bundle.Truncated {
		t.Fatalf("无日志文件时统计应为零值: %+v", bundle)
	}
	if bundle.SizeBytes != len(bundle.Content) {
		t.Fatalf("SizeBytes = %d, 期望 %d", bundle.SizeBytes, len(bundle.Content))
	}
	for _, want := range []string{
		"Version: unknown",
		"LogLevel: info",
		"LogFile: unavailable",
		"LogSummary: lines=0 errors=0 warns=0 truncated=false",
		"(no local log entries available)",
	} {
		if !strings.Contains(bundle.Content, want) {
			t.Fatalf("无日志摘要缺少 %q:\n%s", want, bundle.Content)
		}
	}
	if !regexp.MustCompile(`^maillite-diagnostics-\d{8}-\d{6}\.txt$`).MatchString(bundle.Filename) {
		t.Fatalf("Filename 格式非法: %q", bundle.Filename)
	}

	// 空日志文件同样安全返回不可用
	writeDiagLog(t, dir, nil)
	empty := BuildDiagnosticBundle(DiagnosticOptions{DataDir: dir})
	if empty.LogFileAvailable {
		t.Fatal("空日志文件时 LogFileAvailable 应为 false")
	}
	if !strings.Contains(empty.Content, "(no local log entries available)") {
		t.Fatalf("空日志文件应输出无记录提示:\n%s", empty.Content)
	}

	// MAILLITE_LOG_FILE=off 时即使存在日志文件也不读取
	writeDiagLog(t, dir, []string{`{"level":"ERROR","msg":"should-not-appear"}`})
	t.Setenv("MAILLITE_LOG_FILE", "off")
	off := BuildDiagnosticBundle(DiagnosticOptions{DataDir: dir})
	if off.LogFileAvailable {
		t.Fatal("MAILLITE_LOG_FILE=off 时 LogFileAvailable 应为 false")
	}
	if strings.Contains(off.Content, "should-not-appear") {
		t.Fatalf("MAILLITE_LOG_FILE=off 时不应读取日志内容:\n%s", off.Content)
	}
	if !strings.Contains(off.Content, "(no local log entries available)") {
		t.Fatalf("MAILLITE_LOG_FILE=off 应输出无记录提示:\n%s", off.Content)
	}
}

func TestBuildDiagnosticBundleScansEventsBeyondTailWindow(t *testing.T) {
	t.Setenv("MAILLITE_LOG_FILE", "")
	dir := t.TempDir()
	lines := make([]string, 0, 302)
	lines = append(lines,
		`{"time":"2026-12-26T00:00:01Z","level":"ERROR","id":"req-early-1","msg":"sql_error","op":"SELECT * FROM accounts WHERE email = 'alice@example.com' AND token = 'mht_secret123'","reason":"busy","dur_ms":12}`,
		`{"time":"2026-12-26T00:00:02Z","level":"ERROR","request_id":"req-early-2","msg":"http_request","method":"POST","route":"/api/messages/send","status":500,"err":"token mht_secret123 invalid"}`,
	)
	for i := 0; i < 300; i++ {
		lines = append(lines, `{"time":"2026-12-26T00:10:00Z","level":"INFO","msg":"noise-`+pad2(i/100)+pad2((i/10)%10)+pad2(i%10)+`"}`)
	}
	writeDiagLog(t, dir, lines)

	bundle := BuildDiagnosticBundle(DiagnosticOptions{
		DataDir: dir,
		HomeDir: "/nonexistent-diag-home",
	})
	if len(bundle.Events) != 2 {
		t.Fatalf("Events 数量 = %d, 期望 2: %+v", len(bundle.Events), bundle.Events)
	}
	// 倒序返回：较新的 req-early-2 在前
	if bundle.Events[0].RequestID != "req-early-2" || bundle.Events[1].RequestID != "req-early-1" {
		t.Fatalf("Events 未按时间倒序: %+v", bundle.Events)
	}
	httpEv := bundle.Events[0]
	if httpEv.Kind != "http" || httpEv.Level != "ERROR" {
		t.Fatalf("http 事件 Kind/Level 异常: %+v", httpEv)
	}
	if !strings.Contains(httpEv.Summary, "POST /api/messages/send · 500 · token") {
		t.Fatalf("http 摘要异常: %q", httpEv.Summary)
	}
	if !strings.HasPrefix(httpEv.ID, "evt-") {
		t.Fatalf("事件 ID 缺少 evt- 前缀: %q", httpEv.ID)
	}
	if len(httpEv.Context) != 5 {
		t.Fatalf("index=1 事件上下文行数 = %d, 期望 5", len(httpEv.Context))
	}
	if strings.Contains(strings.Join(httpEv.Context, "\n"), "mht_secret123") {
		t.Fatalf("事件上下文泄露明文令牌: %v", httpEv.Context)
	}

	sqlEv := bundle.Events[1]
	if sqlEv.Kind != "sql" || sqlEv.Level != "ERROR" {
		t.Fatalf("sql 事件 Kind/Level 异常: %+v", sqlEv)
	}
	if !strings.HasPrefix(sqlEv.Summary, "sql_error (busy) · ") {
		t.Fatalf("sql 摘要异常: %q", sqlEv.Summary)
	}
	if strings.Contains(sqlEv.Summary, "alice@example.com") || strings.Contains(sqlEv.Summary, "mht_secret123") {
		t.Fatalf("sql 摘要泄露明文隐私: %q", sqlEv.Summary)
	}
	if len(sqlEv.Context) != 4 {
		t.Fatalf("index=0 事件上下文行数 = %d, 期望 4", len(sqlEv.Context))
	}

	if bundle.Events[0].ID == bundle.Events[1].ID {
		t.Fatalf("事件 ID 应互不相同: %q", bundle.Events[0].ID)
	}
}

func TestBuildDiagnosticBundleErrorsAndSelectedModes(t *testing.T) {
	t.Setenv("MAILLITE_LOG_FILE", "")
	dir := t.TempDir()
	lines := []string{
		`{"time":"2026-12-26T00:00:00Z","level":"INFO","msg":"far-away-info-top"}`,
		`{"time":"2026-12-26T00:00:00Z","level":"INFO","msg":"filler-1"}`,
		`{"time":"2026-12-26T00:00:00Z","level":"INFO","msg":"filler-2"}`,
		`{"time":"2026-12-26T00:00:00Z","level":"INFO","msg":"filler-3"}`,
		`{"time":"2026-12-26T00:00:00Z","level":"INFO","msg":"between-before"}`,
		`{"time":"2026-12-26T00:00:01Z","level":"ERROR","id":"req-1","msg":"sync failed for alice@example.com token mht_secret999"}`,
		`{"time":"2026-12-26T00:00:02Z","level":"INFO","msg":"between-1"}`,
		`{"time":"2026-12-26T00:00:03Z","level":"INFO","msg":"between-2"}`,
		`{"time":"2026-12-26T00:00:04Z","level":"INFO","msg":"between-3"}`,
		`{"time":"2026-12-26T00:00:05Z","level":"INFO","msg":"gap-1"}`,
		`{"time":"2026-12-26T00:00:06Z","level":"INFO","msg":"gap-2"}`,
		`{"time":"2026-12-26T00:00:07Z","level":"INFO","msg":"gap-3"}`,
		`{"time":"2026-12-26T00:00:08Z","level":"INFO","msg":"between-before-warn"}`,
		`{"time":"2026-12-26T00:00:09Z","level":"WARN","id":"req-2","msg":"slow request for bob@example.com"}`,
		`{"time":"2026-12-26T00:00:10Z","level":"INFO","msg":"after-warn-1"}`,
		`{"time":"2026-12-26T00:00:11Z","level":"INFO","msg":"after-warn-2"}`,
		`{"time":"2026-12-26T00:00:12Z","level":"INFO","msg":"after-warn-3"}`,
		`{"time":"2026-12-26T00:00:13Z","level":"INFO","msg":"filler-tail-1"}`,
		`{"time":"2026-12-26T00:00:14Z","level":"INFO","msg":"filler-tail-2"}`,
		`{"time":"2026-12-26T00:00:15Z","level":"INFO","msg":"far-away-info-bottom"}`,
	}
	writeDiagLog(t, dir, lines)
	base := DiagnosticOptions{DataDir: dir, HomeDir: "/Users/secretuser"}

	all := BuildDiagnosticBundle(base)
	if len(all.Events) != 2 {
		t.Fatalf("Events 数量 = %d, 期望 2: %+v", len(all.Events), all.Events)
	}
	var errEv, warnEv DiagnosticEvent
	for _, ev := range all.Events {
		switch ev.Level {
		case "ERROR":
			errEv = ev
		case "WARN":
			warnEv = ev
		}
	}
	if errEv.ID == "" || warnEv.ID == "" {
		t.Fatalf("缺少 ERROR/WARN 事件: %+v", all.Events)
	}

	errorsBundle := BuildDiagnosticBundle(func() DiagnosticOptions {
		o := base
		o.Mode = "errors"
		return o
	}())
	if errorsBundle.Mode != "errors" {
		t.Fatalf("Mode = %q, 期望 errors", errorsBundle.Mode)
	}
	if !strings.Contains(errorsBundle.Content, "sync failed") || !strings.Contains(errorsBundle.Content, "slow request") {
		t.Fatalf("errors 模式应包含全部异常事件上下文:\n%s", errorsBundle.Content)
	}
	if strings.Contains(errorsBundle.Content, "far-away-info-top") || strings.Contains(errorsBundle.Content, "far-away-info-bottom") {
		t.Fatalf("errors 模式不应包含无关日志行:\n%s", errorsBundle.Content)
	}
	for _, sensitive := range []string{"alice@example.com", "bob@example.com", "mht_secret999", "secretuser"} {
		if strings.Contains(errorsBundle.Content, sensitive) {
			t.Fatalf("errors 模式泄露敏感原文 %q:\n%s", sensitive, errorsBundle.Content)
		}
	}
	if errorsBundle.ErrorCount != 1 || errorsBundle.WarnCount != 1 {
		t.Fatalf("errors 模式统计异常: %+v", errorsBundle)
	}
	if errorsBundle.LineCount == 0 || errorsBundle.SizeBytes != len(errorsBundle.Content) {
		t.Fatalf("errors 模式计数/大小异常: %+v", errorsBundle)
	}

	selectedByID := base
	selectedByID.Mode = "selected"
	selectedByID.EventIDs = []string{errEv.ID}
	bundleByID := BuildDiagnosticBundle(selectedByID)
	if len(bundleByID.SelectedEventIDs) != 1 || bundleByID.SelectedEventIDs[0] != errEv.ID {
		t.Fatalf("SelectedEventIDs 异常: %+v", bundleByID.SelectedEventIDs)
	}
	if !strings.Contains(bundleByID.Content, "sync failed") {
		t.Fatalf("selected(ID) 应包含目标错误:\n%s", bundleByID.Content)
	}
	if strings.Contains(bundleByID.Content, "slow request") || strings.Contains(bundleByID.Content, "far-away-info") {
		t.Fatalf("selected(ID) 不应包含其他无关错误:\n%s", bundleByID.Content)
	}

	selectedByReq := base
	selectedByReq.Mode = "selected"
	selectedByReq.RequestID = "req-2"
	bundleByReq := BuildDiagnosticBundle(selectedByReq)
	if !strings.Contains(bundleByReq.Content, "slow request") || strings.Contains(bundleByReq.Content, "sync failed") {
		t.Fatalf("selected(request_id) 筛选异常:\n%s", bundleByReq.Content)
	}
	if strings.Contains(bundleByReq.Content, "bob@example.com") {
		t.Fatalf("selected(request_id) 泄露明文隐私:\n%s", bundleByReq.Content)
	}

	selectedNone := base
	selectedNone.Mode = "selected"
	selectedNone.RequestID = "req-does-not-exist"
	bundleNone := BuildDiagnosticBundle(selectedNone)
	if !strings.Contains(bundleNone.Content, "(no matching diagnostic events selected)") {
		t.Fatalf("未匹配时应输出提示:\n%s", bundleNone.Content)
	}
	if len(bundleNone.SelectedEventIDs) != 0 {
		t.Fatalf("未匹配时 SelectedEventIDs 应为空: %+v", bundleNone.SelectedEventIDs)
	}
}
