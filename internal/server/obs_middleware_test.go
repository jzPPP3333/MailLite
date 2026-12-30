package server

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/obs"
)

func obsMiddlewareTestLogger(buf *bytes.Buffer) *slog.Logger {
	return slog.New(slog.NewJSONHandler(buf, &slog.HandlerOptions{ReplaceAttr: obs.RedactAttrs}))
}

func parseObsLogEntries(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var entries []map[string]any
	for _, line := range strings.Split(buf.String(), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("解析日志 JSON 失败: %v, 行: %s", err, line)
		}
		entries = append(entries, entry)
	}
	return entries
}

func TestObsMiddleware5xxSingleErrorLogAndRequestID(t *testing.T) {
	var buf bytes.Buffer
	logger := obsMiddlewareTestLogger(&buf)
	h := obs.Middleware(obs.HTTPOptions{Logger: logger}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusInternalServerError, "db failed for alice@example.com")
	}))

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/accounts", nil)
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("状态码 = %d, 期望 500", rec.Code)
	}
	reqID := rec.Header().Get("X-Request-Id")
	if reqID == "" {
		t.Fatal("响应头缺少 X-Request-Id")
	}

	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("解析响应体失败: %v, body=%s", err, rec.Body.String())
	}
	if got := body["request_id"]; got != reqID {
		t.Fatalf("响应体 request_id = %v, 期望等于响应头 %q", got, reqID)
	}

	entries := parseObsLogEntries(t, &buf)
	var errRequests []map[string]any
	for _, entry := range entries {
		if entry["level"] == "ERROR" && entry["msg"] == "http_request" {
			errRequests = append(errRequests, entry)
		}
	}
	if len(errRequests) != 1 {
		t.Fatalf("ERROR http_request 日志条数 = %d, 期望 1; 全部日志: %s", len(errRequests), buf.String())
	}
	entry := errRequests[0]
	if entry["id"] != reqID {
		t.Fatalf("日志 id = %v, 期望等于 %q", entry["id"], reqID)
	}
	errField, _ := entry["err"].(string)
	if !strings.Contains(errField, "a***@example.com") {
		t.Fatalf("日志 err 未包含脱敏邮箱: %v", entry["err"])
	}
	if strings.Contains(buf.String(), "alice@example.com") {
		t.Fatalf("日志输出泄露明文邮箱: %s", buf.String())
	}
}

func TestObsMiddlewareSensitiveCorpusNotLeaked(t *testing.T) {
	var buf bytes.Buffer
	logger := obsMiddlewareTestLogger(&buf)
	h := obs.Middleware(obs.HTTPOptions{Logger: logger}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))

	req := httptest.NewRequest(http.MethodGet, "/api/test?email=alice@example.com&token=mht_secret12345&wait=10", nil)
	req.Header.Set("Authorization", "Bearer secret_token_1234567890abcdef")
	req.Header.Set("X-Request-Id", "bad id\r\n")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 = %d, 期望 200", rec.Code)
	}
	reqID := rec.Header().Get("X-Request-Id")
	if !regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`).MatchString(reqID) {
		t.Fatalf("非法 X-Request-Id 未被替换为合法新值: %q", reqID)
	}
	out := buf.String()
	for _, sensitive := range []string{
		"alice@example.com",
		"secret_token_1234567890abcdef",
		"mht_secret12345",
		"wait=10",
	} {
		if strings.Contains(out, sensitive) {
			t.Fatalf("日志输出泄露敏感内容 %q: %s", sensitive, out)
		}
	}
}

func TestObsMiddlewarePanicRecoveryAndAbortHandler(t *testing.T) {
	t.Run("panic returns 500 json with request_id", func(t *testing.T) {
		var buf bytes.Buffer
		logger := obsMiddlewareTestLogger(&buf)
		h := obs.Middleware(obs.HTTPOptions{Logger: logger}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			panic("boom mht_leak123")
		}))

		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/panic", nil)
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("状态码 = %d, 期望 500", rec.Code)
		}
		reqID := rec.Header().Get("X-Request-Id")
		if reqID == "" {
			t.Fatal("响应头缺少 X-Request-Id")
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("解析响应体失败: %v, body=%s", err, rec.Body.String())
		}
		if got := body["request_id"]; got != reqID {
			t.Fatalf("响应体 request_id = %v, 期望 %q", got, reqID)
		}

		entries := parseObsLogEntries(t, &buf)
		found := false
		for _, entry := range entries {
			if entry["msg"] == "http_panic" {
				found = true
				if entry["level"] != "ERROR" {
					t.Fatalf("http_panic 级别 = %v, 期望 ERROR", entry["level"])
				}
				if entry["id"] != reqID {
					t.Fatalf("http_panic id = %v, 期望 %q", entry["id"], reqID)
				}
				if entry["stack"] == "" || entry["stack"] == nil {
					t.Fatal("http_panic 缺少 stack")
				}
			}
		}
		if !found {
			t.Fatalf("缺少 http_panic 日志: %s", buf.String())
		}
		if strings.Contains(buf.String(), "mht_leak123") {
			t.Fatalf("http_panic 日志泄露原始 panic 内容: %s", buf.String())
		}
	})

	t.Run("ErrAbortHandler re-panics", func(t *testing.T) {
		var buf bytes.Buffer
		logger := obsMiddlewareTestLogger(&buf)
		h := obs.Middleware(obs.HTTPOptions{Logger: logger}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			panic(http.ErrAbortHandler)
		}))

		var recovered any
		func() {
			defer func() { recovered = recover() }()
			h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/abort", nil))
		}()
		if recovered != http.ErrAbortHandler {
			t.Fatalf("recovered = %v, 期望原样 re-panic http.ErrAbortHandler", recovered)
		}
	})
}

func TestObsMiddlewareFlusherPassthrough(t *testing.T) {
	var buf bytes.Buffer
	logger := obsMiddlewareTestLogger(&buf)
	var gotFlusher bool
	h := obs.Middleware(obs.HTTPOptions{Logger: logger}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		gotFlusher = ok
		if !ok {
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("data: ping\n\n"))
		flusher.Flush()
	}))

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/events/stream", nil))
	if !gotFlusher {
		t.Fatal("中间件包装后的 ResponseWriter 未透传 http.Flusher")
	}
	if !rec.Flushed {
		t.Fatal("调用 Flush 后底层 recorder.Flushed 应为 true")
	}
}

func TestObsMiddlewareQuietSlowExemptAndSlowRoute(t *testing.T) {
	slowThreshold := func() time.Duration { return time.Millisecond }
	slowHandler := func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(10 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}

	t.Run("/api/health returns 200 without logs", func(t *testing.T) {
		var buf bytes.Buffer
		h := obs.Middleware(obs.HTTPOptions{Logger: obsMiddlewareTestLogger(&buf), SlowThreshold: slowThreshold}, http.HandlerFunc(slowHandler))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("状态码 = %d, 期望 200", rec.Code)
		}
		if strings.TrimSpace(buf.String()) != "" {
			t.Fatalf("/api/health 不应输出日志: %s", buf.String())
		}
	})

	t.Run("slow normal route logs WARN", func(t *testing.T) {
		var buf bytes.Buffer
		h := obs.Middleware(obs.HTTPOptions{Logger: obsMiddlewareTestLogger(&buf), SlowThreshold: slowThreshold}, http.HandlerFunc(slowHandler))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/items", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("状态码 = %d, 期望 200", rec.Code)
		}
		entries := parseObsLogEntries(t, &buf)
		found := false
		for _, entry := range entries {
			if entry["msg"] == "http_request" && entry["level"] == "WARN" {
				found = true
			}
		}
		if !found {
			t.Fatalf("慢请求未记录 WARN http_request: %s", buf.String())
		}
	})

	t.Run("/api/v1/otp/latest slow returns 200 without WARN", func(t *testing.T) {
		var buf bytes.Buffer
		h := obs.Middleware(obs.HTTPOptions{Logger: obsMiddlewareTestLogger(&buf), SlowThreshold: slowThreshold}, http.HandlerFunc(slowHandler))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/otp/latest", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("状态码 = %d, 期望 200", rec.Code)
		}
		for _, entry := range parseObsLogEntries(t, &buf) {
			if entry["level"] == "WARN" {
				t.Fatalf("/api/v1/otp/latest 不应记录 WARN: %s", buf.String())
			}
		}
	})

	t.Run("client canceled request returns 499 without ERROR or WARN", func(t *testing.T) {
		var buf bytes.Buffer
		h := obs.Middleware(obs.HTTPOptions{Logger: obsMiddlewareTestLogger(&buf), SlowThreshold: slowThreshold}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			writeUpstreamError(w, r, "通过「GitHub 官方源」检查更新失败: context canceled", context.Canceled)
		}))
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		req := httptest.NewRequest(http.MethodPost, "/api/system/update/check", nil).WithContext(ctx)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != statusClientClosedRequest {
			t.Fatalf("状态码 = %d, 期望 %d", rec.Code, statusClientClosedRequest)
		}
		for _, entry := range parseObsLogEntries(t, &buf) {
			if entry["level"] == "ERROR" || entry["level"] == "WARN" {
				t.Fatalf("客户端主动取消请求不应记录 ERROR/WARN: %s", buf.String())
			}
		}
	})
}