package obs

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"regexp"
	"runtime/debug"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/felixge/httpsnoop"
)

// ServerErrorRecorder 由响应写入包装层实现，用于把 handler 记录的 5xx 错误并入访问日志。
type ServerErrorRecorder interface {
	LogServerError(status int, msg string)
	RequestID() string
}

// HTTPOptions 配置 HTTP 访问日志与 panic 恢复中间件。
type HTTPOptions struct {
	Logger        *slog.Logger
	PatternLookup func(r *http.Request) string
	SlowThreshold func() time.Duration // nil 时默认 SlowRequestThreshold
}

type requestIDContextKey struct{}

type responseMeta struct {
	status          int
	bytes           int64
	wroteHeader     bool
	serverErrStatus int
	serverErrMsg    string
}

type obsResponseWriter struct {
	w         http.ResponseWriter
	requestID string
	meta      *responseMeta
}

func (w *obsResponseWriter) Header() http.Header         { return w.w.Header() }
func (w *obsResponseWriter) WriteHeader(code int)        { w.w.WriteHeader(code) }
func (w *obsResponseWriter) Write(p []byte) (int, error) { return w.w.Write(p) }

// ReadFrom 转发底层 io.ReaderFrom（如 sendfile 零拷贝路径），否则回退 io.Copy。
func (w *obsResponseWriter) ReadFrom(r io.Reader) (int64, error) {
	if rf, ok := w.w.(io.ReaderFrom); ok {
		return rf.ReadFrom(r)
	}
	return io.Copy(w.w, r)
}

// Unwrap 返回内部的 httpsnoop wrapped writer，使 http.ResponseController 等能力探测畅通。
func (w *obsResponseWriter) Unwrap() http.ResponseWriter { return w.w }

// Flush 显式转发到底层 http.Flusher（SSE 依赖）。
func (w *obsResponseWriter) Flush() {
	if f, ok := w.w.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *obsResponseWriter) RequestID() string { return w.requestID }

func (w *obsResponseWriter) LogServerError(status int, msg string) {
	w.meta.serverErrStatus = status
	w.meta.serverErrMsg = msg
}

// RequestIDFromContext 读取中间件写入请求上下文的 request_id。
func RequestIDFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	if id, ok := ctx.Value(requestIDContextKey{}).(string); ok {
		return id
	}
	return ""
}

// RequestIDFromWriter 从响应写入包装层（或 Unwrap 链）读取 request_id。
func RequestIDFromWriter(w http.ResponseWriter) string {
	for w != nil {
		if r, ok := w.(interface{ RequestID() string }); ok {
			return r.RequestID()
		}
		u, ok := w.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			return ""
		}
		w = u.Unwrap()
	}
	return ""
}

// RecordServerError 将 5xx 错误文本记录到支持 ServerErrorRecorder 的响应包装层。
func RecordServerError(w http.ResponseWriter, status int, msg string) {
	for w != nil {
		if r, ok := w.(interface{ LogServerError(int, string) }); ok {
			r.LogServerError(status, msg)
			return
		}
		u, ok := w.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			return
		}
		w = u.Unwrap()
	}
}

var reRequestID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

const requestIDHeader = "X-Request-Id"

func resolveRequestID(r *http.Request) string {
	if id := r.Header.Get(requestIDHeader); reRequestID.MatchString(id) {
		return id
	}
	var b [8]byte
	if _, err := rand.Read(b[:]); err == nil {
		return hex.EncodeToString(b[:])
	}
	return fmt.Sprintf("%016x", uint64(time.Now().UnixNano()))
}

// Middleware 提供结构化访问日志、耗时分级、request_id 注入与 panic 恢复。
func Middleware(opts HTTPOptions, next http.Handler) http.Handler {
	if next == nil {
		next = http.NotFoundHandler()
	}
	slowThreshold := opts.SlowThreshold
	if slowThreshold == nil {
		slowThreshold = SlowRequestThreshold
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		logger := opts.Logger
		if logger == nil {
			logger = Logger()
		}
		start := time.Now()
		reqID := resolveRequestID(r)
		w.Header().Set(requestIDHeader, reqID)
		r = r.WithContext(context.WithValue(r.Context(), requestIDContextKey{}, reqID))
		route := resolveRoute(r, opts.PatternLookup)

		meta := &responseMeta{status: http.StatusOK}
		wrapped := httpsnoop.Wrap(w, httpsnoop.Hooks{
			WriteHeader: func(nextFn httpsnoop.WriteHeaderFunc) httpsnoop.WriteHeaderFunc {
				return func(code int) {
					if !meta.wroteHeader {
						meta.status = code
						meta.wroteHeader = true
					}
					nextFn(code)
				}
			},
			Write: func(nextFn httpsnoop.WriteFunc) httpsnoop.WriteFunc {
				return func(p []byte) (int, error) {
					if !meta.wroteHeader {
						meta.status = http.StatusOK
						meta.wroteHeader = true
					}
					n, err := nextFn(p)
					meta.bytes += int64(n)
					return n, err
				}
			},
			ReadFrom: func(nextFn httpsnoop.ReadFromFunc) httpsnoop.ReadFromFunc {
				return func(src io.Reader) (int64, error) {
					if !meta.wroteHeader {
						meta.status = http.StatusOK
						meta.wroteHeader = true
					}
					n, err := nextFn(src)
					meta.bytes += n
					return n, err
				}
			},
		})
		ow := &obsResponseWriter{w: wrapped, requestID: reqID, meta: meta}

		defer func() {
			if rv := recover(); rv != nil {
				if rv == http.ErrAbortHandler {
					panic(rv)
				}
				logger.Error("http_panic",
					"id", reqID,
					"method", r.Method,
					"route", route,
					"panic", Redact(fmt.Sprint(rv)),
					"stack", string(debug.Stack()),
				)
				if !meta.wroteHeader {
					w.Header().Set("Content-Type", "application/json")
					ow.WriteHeader(http.StatusInternalServerError)
					_, _ = ow.Write([]byte(`{"error":"服务器内部错误","request_id":"` + reqID + `"}`))
				}
			}
		}()

		next.ServeHTTP(ow, r)

		dur := time.Since(start)
		status := meta.status
		if status == 0 {
			status = http.StatusOK
		}
		path := r.URL.Path
		if isQuietRoute(path) {
			if status < http.StatusInternalServerError {
				return
			}
		}

		attrs := []slog.Attr{
			slog.String("id", reqID),
			slog.String("method", r.Method),
			slog.String("route", route),
			slog.Int("status", status),
			slog.Int64("dur_ms", dur.Milliseconds()),
			slog.Int64("bytes", meta.bytes),
			slog.String("peer", peerIP(r.RemoteAddr)),
			slog.String("ua", truncateRunes(r.UserAgent(), 80)),
		}
		clientCanceled := errors.Is(r.Context().Err(), context.Canceled)
		if clientCanceled {
			attrs = append(attrs, slog.Bool("client_canceled", true))
		} else if status >= http.StatusInternalServerError && strings.TrimSpace(meta.serverErrMsg) != "" {
			attrs = append(attrs, slog.String("err", Redact(meta.serverErrMsg)))
		}

		level := slog.LevelDebug
		switch {
		case clientCanceled:
			level = slog.LevelDebug
		case status >= http.StatusInternalServerError:
			level = slog.LevelError
		case status >= http.StatusBadRequest:
			level = slog.LevelWarn
		case !isSlowExemptRoute(path) && dur >= slowThreshold():
			level = slog.LevelWarn
		}
		logger.LogAttrs(r.Context(), level, "http_request", attrs...)
	})
}

func isQuietRoute(path string) bool {
	if path == "/api/health" || path == "/api/events" {
		return true
	}
	if !strings.HasPrefix(path, "/api/") && path != "/s" && !strings.HasPrefix(path, "/s/") {
		return true
	}
	return false
}

func isSlowExemptRoute(path string) bool {
	switch path {
	case "/api/v1/otp/latest", "/api/bot/v1/otp/wait", "/api/share/v1/feed":
		return true
	default:
		return false
	}
}

func resolveRoute(r *http.Request, lookup func(*http.Request) string) string {
	if lookup != nil {
		if p := strings.TrimSpace(lookup(r)); p != "" {
			return p
		}
	}
	path := r.URL.Path
	if path == "" {
		return "/"
	}
	rest := strings.TrimPrefix(path, "/")
	if i := strings.IndexByte(rest, '/'); i >= 0 {
		rest = rest[:i]
	}
	if rest == "" {
		return "/"
	}
	return "/" + rest
}

func peerIP(remoteAddr string) string {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err == nil {
		return host
	}
	return strings.TrimSpace(remoteAddr)
}

func truncateRunes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	r := []rune(s)
	return string(r[:max])
}
