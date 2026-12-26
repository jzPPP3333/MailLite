package obs

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"gopkg.in/natefinch/lumberjack.v2"
)

// Options 配置本地可观测性日志初始化参数。
type Options struct {
	DataDir string
	Stderr  io.Writer // nil 时默认 os.Stderr
}

// bestEffortMultiWriter 依次写入每个 sink，单个 sink 失败不阻断后续 sink（避免 Windows GUI 无 stderr 时短路）。
type bestEffortMultiWriter struct {
	writers []io.Writer
}

func (m *bestEffortMultiWriter) Write(p []byte) (int, error) {
	for _, w := range m.writers {
		if w == nil {
			continue
		}
		_, _ = w.Write(p)
	}
	return len(p), nil
}

// Init 初始化全局结构化 JSON 日志，返回幂等安全的关闭函数。
func Init(opts Options) func() {
	level := parseLogLevel(os.Getenv("MAILLITE_LOG_LEVEL"))

	var sinks []io.Writer
	var fileLogger *lumberjack.Logger

	if !envFlagOff(os.Getenv("MAILLITE_LOG_STDERR")) {
		stderr := opts.Stderr
		if stderr == nil {
			stderr = os.Stderr
		}
		sinks = append(sinks, stderr)
	}

	fileOff := strings.EqualFold(strings.TrimSpace(os.Getenv("MAILLITE_LOG_FILE")), "off")
	if !fileOff && opts.DataDir != "" {
		logsDir := filepath.Join(opts.DataDir, "logs")
		if err := os.MkdirAll(logsDir, 0o700); err == nil {
			logPath := filepath.Join(logsDir, "maillite.log")
			if f, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
				_ = f.Close()
				fileLogger = &lumberjack.Logger{
					Filename:   logPath,
					MaxSize:    10,
					MaxBackups: 5,
					MaxAge:     28,
					Compress:   true,
				}
				sinks = append(sinks, fileLogger)
			}
		}
	}

	var writer io.Writer
	switch len(sinks) {
	case 0:
		writer = io.Discard
	case 1:
		writer = sinks[0]
	default:
		writer = &bestEffortMultiWriter{writers: sinks}
	}

	logger := slog.New(slog.NewJSONHandler(writer, &slog.HandlerOptions{
		Level:       level,
		ReplaceAttr: RedactAttrs,
	}))
	slog.SetDefault(logger)

	var closeOnce sync.Once
	return func() {
		closeOnce.Do(func() {
			if fileLogger != nil {
				_ = fileLogger.Close()
			}
		})
	}
}

func envFlagOff(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "0", "false", "off":
		return true
	default:
		return false
	}
}

func parseLogLevel(raw string) slog.Level {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

// Logger 返回当前默认 logger（未 Init 时返回 slog.Default()）。
func Logger() *slog.Logger {
	return slog.Default()
}

// SlowRequestThreshold 读取 MAILLITE_SLOW_REQUEST_MS，默认 2000ms。
func SlowRequestThreshold() time.Duration {
	return envMillis("MAILLITE_SLOW_REQUEST_MS", 2000)
}

// SlowSQLThreshold 读取 MAILLITE_SLOW_SQL_MS，默认 200ms。
func SlowSQLThreshold() time.Duration {
	return envMillis("MAILLITE_SLOW_SQL_MS", 200)
}

func envMillis(key string, defaultMs int) time.Duration {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			return time.Duration(n) * time.Millisecond
		}
	}
	return time.Duration(defaultMs) * time.Millisecond
}
