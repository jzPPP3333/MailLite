package obs

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func newObsTestLogger(w io.Writer) *slog.Logger {
	return slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{ReplaceAttr: RedactAttrs}))
}

func TestMaskEmailAndRedact(t *testing.T) {
	maskCases := []struct {
		in   string
		want string
	}{
		{"alice@example.com", "a***@example.com"},
		{"a@b.co", "a***@b.co"},
		{"a***@example.com", "a***@example.com"},
		{"@example.com", "***@example.com"},
		{"not-an-email", "not-an-email"},
	}
	for _, tc := range maskCases {
		if got := MaskEmail(tc.in); got != tc.want {
			t.Fatalf("MaskEmail(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	redactCases := []struct {
		name   string
		input  string
		secret string
		want   string
	}{
		{
			name:   "jwt",
			input:  "token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
			secret: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
			want:   RedactedPlaceholder,
		},
		{
			name:   "ms_refresh",
			input:  "refresh=M.C5070B2A7F8E9D0C1B2A3C4D5E6F7081A",
			secret: "M.C5070B2A7F8E9D0C1B2A3C4D5E6F7081A",
			want:   RedactedPlaceholder,
		},
		{
			name:   "google_refresh",
			input:  "refresh=1//0gAbCdEfGhIjKlMnOpQrStUvWxYz",
			secret: "1//0gAbCdEfGhIjKlMnOpQrStUvWxYz",
			want:   RedactedPlaceholder,
		},
		{
			name:   "google_access",
			input:  "access=ya29.a0AfH6SMBx1234567890abcdef",
			secret: "ya29.a0AfH6SMBx1234567890abcdef",
			want:   RedactedPlaceholder,
		},
		{
			name:   "google_client_secret",
			input:  "secret=GOCSPX-abc123XYZ_secret",
			secret: "GOCSPX-abc123XYZ_secret",
			want:   RedactedPlaceholder,
		},
		{
			name:   "bearer",
			input:  "Authorization: Bearer secret_token_1234567890abcdef",
			secret: "secret_token_1234567890abcdef",
			want:   "Bearer " + RedactedPlaceholder,
		},
		{
			name:   "refresh_token_param",
			input:  "https://example.com/cb?refresh_token=rt_secret_value_1234567890&ok=1",
			secret: "rt_secret_value_1234567890",
			want:   RedactedPlaceholder,
		},
		{
			name:   "mailite_token_mht",
			input:  "X-Token: mht_secret12345",
			secret: "mht_secret12345",
			want:   RedactedPlaceholder,
		},
		{
			name:   "mailite_token_mhb",
			input:  "X-Bot-Token: mhb_botsecret12345",
			secret: "mhb_botsecret12345",
			want:   RedactedPlaceholder,
		},
		{
			name:   "mailite_token_mhs",
			input:  "share=mhs_share_secret12345",
			secret: "mhs_share_secret12345",
			want:   RedactedPlaceholder,
		},
		{
			name:   "telegram_bot_token",
			input:  "bot=123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw",
			secret: "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw",
			want:   RedactedPlaceholder,
		},
		{
			name:   "plain_email",
			input:  "user alice@example.com failed",
			secret: "alice@example.com",
			want:   "a***@example.com",
		},
	}
	for _, tc := range redactCases {
		got := Redact(tc.input)
		if strings.Contains(got, tc.secret) {
			t.Fatalf("%s: Redact(%q) 仍包含原始敏感值，输出 %q", tc.name, tc.input, got)
		}
		if !strings.Contains(got, tc.want) {
			t.Fatalf("%s: Redact(%q) = %q, 期望包含 %q", tc.name, tc.input, got, tc.want)
		}
	}
}

func TestRedactAttrsNestedGroupAndError(t *testing.T) {
	var buf bytes.Buffer
	logger := newObsTestLogger(&buf)

	logger.Info("login failed for alice@example.com",
		"token", "mht_secret12345",
		slog.Group("request",
			"email", "bob@example.com",
			slog.Group("headers",
				"auth", "Bearer secret_token_1234567890abcdef",
			),
		),
		"error", errors.New("db failed for carol@example.com"),
	)

	line := buf.String()
	for _, sensitive := range []string{
		"alice@example.com",
		"bob@example.com",
		"carol@example.com",
		"mht_secret12345",
		"secret_token_1234567890abcdef",
	} {
		if strings.Contains(line, sensitive) {
			t.Fatalf("日志输出泄露敏感值 %q: %s", sensitive, line)
		}
	}

	var entry map[string]any
	if err := json.Unmarshal([]byte(strings.TrimSpace(line)), &entry); err != nil {
		t.Fatalf("解析日志 JSON 失败: %v, 原始输出: %s", err, line)
	}
	if got := entry["msg"]; got != "login failed for a***@example.com" {
		t.Fatalf("msg 未脱敏: %v", got)
	}
	if got := entry["token"]; got != RedactedPlaceholder {
		t.Fatalf("顶层 token 未脱敏: %v", got)
	}
	req, ok := entry["request"].(map[string]any)
	if !ok {
		t.Fatalf("request group 缺失或类型异常: %v", entry["request"])
	}
	if got := req["email"]; got != "b***@example.com" {
		t.Fatalf("group email 未脱敏: %v", got)
	}
	headers, ok := req["headers"].(map[string]any)
	if !ok {
		t.Fatalf("嵌套 headers group 缺失或类型异常: %v", req["headers"])
	}
	if got := headers["auth"]; got != "Bearer "+RedactedPlaceholder {
		t.Fatalf("嵌套 auth 属性未脱敏: %v", got)
	}
	if got := entry["error"]; got != "db failed for c***@example.com" {
		t.Fatalf("error 属性未脱敏: %v", got)
	}
}

type alwaysFailWriter struct{}

func (alwaysFailWriter) Write(p []byte) (int, error) {
	return 0, errors.New("stderr unavailable")
}

func TestInitBestEffortMultiWriter(t *testing.T) {
	oldDefault := slog.Default()
	t.Cleanup(func() { slog.SetDefault(oldDefault) })

	t.Setenv("MAILLITE_LOG_LEVEL", "info")
	t.Setenv("MAILLITE_LOG_STDERR", "")
	t.Setenv("MAILLITE_LOG_FILE", "")

	dir := t.TempDir()
	closeLog := Init(Options{DataDir: dir, Stderr: alwaysFailWriter{}})
	t.Cleanup(func() { closeLog() })

	slog.Info("probe file sink", "email", "alice@example.com")
	closeLog()

	logPath := filepath.Join(dir, "logs", "maillite.log")
	data, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("stderr 写入失败时日志文件仍应落盘: %v", err)
	}
	content := string(data)
	if !strings.Contains(content, "probe file sink") {
		t.Fatalf("日志文件未写入预期内容: %q", content)
	}
	if strings.Contains(content, "alice@example.com") || !strings.Contains(content, "a***@example.com") {
		t.Fatalf("日志文件中的邮箱未脱敏: %q", content)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(logPath)
		if err != nil {
			t.Fatalf("读取日志文件信息失败: %v", err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("日志文件权限 = %o, 期望 600", perm)
		}
	}

	// MAILLITE_LOG_FILE=off 时不创建日志文件
	t.Setenv("MAILLITE_LOG_FILE", "off")
	dirOff := t.TempDir()
	closeOff := Init(Options{DataDir: dirOff, Stderr: io.Discard})
	slog.Info("should not be written to file")
	closeOff()

	offPath := filepath.Join(dirOff, "logs", "maillite.log")
	if _, err := os.Stat(offPath); !os.IsNotExist(err) {
		t.Fatalf("MAILLITE_LOG_FILE=off 时不应创建日志文件, stat err=%v", err)
	}
}

func TestGoAndGoCritical(t *testing.T) {
	buf := &syncBuffer{}
	logger := newObsTestLogger(buf)

	done := make(chan struct{})
	Go(logger, "panic-worker", func() {
		defer close(done)
		panic("boom mht_leak12345")
	})

	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("obs.Go 目标函数未在预期时间内执行")
	}

	deadline := time.Now().Add(3 * time.Second)
	var output string
	for {
		output = buf.String()
		if strings.Contains(output, `"msg":"goroutine panic"`) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("obs.Go 未在预期时间内输出 goroutine panic 日志: %q", output)
		}
		time.Sleep(10 * time.Millisecond)
	}
	for _, want := range []string{`"level":"ERROR"`, `"msg":"goroutine panic"`, `"goroutine":"panic-worker"`, `"panic":"boom [REDACTED]"`, `"stack":"`} {
		if !strings.Contains(output, want) {
			t.Fatalf("obs.Go 日志缺少 %q: %s", want, output)
		}
	}
	if strings.Contains(output, "mht_leak12345") {
		t.Fatalf("obs.Go 日志泄露原始 panic 内容: %s", output)
	}

	// GoCritical 通过子进程验证：记录日志后 re-panic 导致进程非零退出
	cmd := exec.Command(os.Args[0], "-test.run=^TestGoCriticalHelper$")
	cmd.Env = append(os.Environ(), "MAILLITE_OBS_GOCRITICAL_HELPER=1")
	combined, err := cmd.CombinedOutput()
	if err == nil {
		t.Fatalf("GoCritical 子进程应因 re-panic 非零退出，输出: %s", string(combined))
	}
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		t.Fatalf("GoCritical 子进程启动失败: %v", err)
	}
	out := string(combined)
	for _, want := range []string{
		"goroutine panic",
		`"goroutine":"test-go-critical"`,
		`"panic":"crash [REDACTED]"`,
		`"stack":"`,
		"goroutine ",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("GoCritical 子进程输出缺少 %q: %s", want, out)
		}
	}
}

func TestGoCriticalHelper(t *testing.T) {
	if os.Getenv("MAILLITE_OBS_GOCRITICAL_HELPER") != "1" {
		return
	}
	logger := newObsTestLogger(os.Stderr)
	GoCritical(logger, "test-go-critical", func() {
		panic("crash mht_leak99999")
	})
	time.Sleep(5 * time.Second)
	os.Exit(3)
}