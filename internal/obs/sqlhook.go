package obs

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"log/slog"
	"strings"
	"time"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

type sqlStartTimeKey struct{}

// SQLHook 实现 sqlhooks.Hooks 与 sqlhooks.OnErrorer，记录慢语句与失败归因，绝不记录参数值。
type SQLHook struct {
	logger        *slog.Logger
	slowThreshold func() time.Duration
}

// NewSQLHooks 构造 SQLite 慢查询与错误归因 Hook。
func NewSQLHooks(logger *slog.Logger, slowThreshold func() time.Duration) *SQLHook {
	return &SQLHook{logger: logger, slowThreshold: slowThreshold}
}

func (h *SQLHook) loggerOrDefault() *slog.Logger {
	if h != nil && h.logger != nil {
		return h.logger
	}
	return Logger()
}

func (h *SQLHook) slowDuration() time.Duration {
	if h != nil && h.slowThreshold != nil {
		return h.slowThreshold()
	}
	return SlowSQLThreshold()
}

// Before 将语句起始时间写入 context。
func (h *SQLHook) Before(ctx context.Context, query string, args ...interface{}) (context.Context, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, sqlStartTimeKey{}, time.Now()), nil
}

// After 判断语句耗时是否达到慢查询阈值。
func (h *SQLHook) After(ctx context.Context, query string, args ...interface{}) (context.Context, error) {
	if ctx == nil {
		return ctx, nil
	}
	start, ok := ctx.Value(sqlStartTimeKey{}).(time.Time)
	if !ok {
		return ctx, nil
	}
	dur := time.Since(start)
	if dur >= h.slowDuration() {
		h.loggerOrDefault().LogAttrs(ctx, slog.LevelWarn, "sql_slow",
			slog.String("op", compactSQL(query)),
			slog.Int64("dur_ms", dur.Milliseconds()),
		)
	}
	return ctx, nil
}

// OnError 记录失败语句与 sqlite 错误归因，始终原样返回错误。
func (h *SQLHook) OnError(ctx context.Context, err error, query string, args ...interface{}) error {
	if err == nil {
		return err
	}
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, driver.ErrSkip) {
		return err
	}
	reason := classifySQLError(err)
	level := slog.LevelWarn
	switch reason {
	case "busy", "locked", "ioerr", "corrupt":
		level = slog.LevelError
	}
	durMs := int64(0)
	if ctx != nil {
		if start, ok := ctx.Value(sqlStartTimeKey{}).(time.Time); ok {
			durMs = time.Since(start).Milliseconds()
		}
	} else {
		ctx = context.Background()
	}
	h.loggerOrDefault().LogAttrs(ctx, level, "sql_error",
		slog.String("op", compactSQL(query)),
		slog.Int64("dur_ms", durMs),
		slog.String("reason", reason),
	)
	return err
}

func classifySQLError(err error) string {
	var sqliteErr *sqlite.Error
	if errors.As(err, &sqliteErr) {
		switch sqliteErr.Code() & 0xff {
		case sqlite3.SQLITE_BUSY:
			return "busy"
		case sqlite3.SQLITE_LOCKED:
			return "locked"
		case sqlite3.SQLITE_IOERR:
			return "ioerr"
		case sqlite3.SQLITE_CORRUPT:
			return "corrupt"
		case sqlite3.SQLITE_CONSTRAINT:
			return "constraint"
		case sqlite3.SQLITE_READONLY:
			return "readonly"
		}
	}
	return "error"
}

func compactSQL(query string) string {
	collapsed := strings.Join(strings.Fields(query), " ")
	runes := []rune(collapsed)
	if len(runes) > 200 {
		return string(runes[:200])
	}
	return collapsed
}
