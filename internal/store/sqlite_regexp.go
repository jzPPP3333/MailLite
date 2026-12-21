//go:build !custom_sqlite

package store

import (
	"database/sql/driver"
	"fmt"
	"regexp"
	"sync"
	"unicode/utf8"

	"modernc.org/sqlite"
)

const (
	sqliteRegexpMaxPatternBytes = 256
	sqliteRegexpMaxTextBytes    = 64 * 1024
	sqliteRegexpCacheLimit      = 128
)

var (
	sqliteRegexpOnce  sync.Once
	sqliteRegexpMu    sync.RWMutex
	sqliteRegexpCache = make(map[string]*regexp.Regexp)
)

func init() {
	ensureSQLiteRegexpRegistered()
}

// ensureSQLiteRegexpRegistered 幂等注册 SQLite 标量函数 regexp(pattern, text)，
// 使用 Go 标准库 RE2 引擎保证线性时间匹配，避免回溯型正则引发 ReDoS。
func ensureSQLiteRegexpRegistered() {
	sqliteRegexpOnce.Do(func() {
		sqlite.MustRegisterDeterministicScalarFunction(
			"regexp",
			2,
			sqliteRegexpMatch,
		)
	})
}

func sqliteRegexpMatch(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
	if len(args) < 2 || args[0] == nil || args[1] == nil {
		return int64(0), nil
	}

	pattern := sqliteValueToString(args[0])
	if len(pattern) == 0 {
		return int64(0), nil
	}
	if len(pattern) > sqliteRegexpMaxPatternBytes {
		return nil, fmt.Errorf("正则表达式长度超出 256 字符上限")
	}

	re, err := compileCachedSQLiteRegexp(pattern)
	if err != nil {
		return nil, err
	}

	text := sqliteValueToString(args[1])
	if len(text) > sqliteRegexpMaxTextBytes {
		text = truncateUTF8AtBoundary(text, sqliteRegexpMaxTextBytes)
	}
	if re.MatchString(text) {
		return int64(1), nil
	}
	return int64(0), nil
}

func sqliteValueToString(v driver.Value) string {
	switch typed := v.(type) {
	case string:
		return typed
	case []byte:
		return string(typed)
	default:
		return fmt.Sprint(typed)
	}
}

func compileCachedSQLiteRegexp(pattern string) (*regexp.Regexp, error) {
	sqliteRegexpMu.RLock()
	re, ok := sqliteRegexpCache[pattern]
	sqliteRegexpMu.RUnlock()
	if ok {
		return re, nil
	}

	compiled, err := regexp.Compile(pattern)
	if err != nil {
		return nil, err
	}

	sqliteRegexpMu.Lock()
	if existing, exists := sqliteRegexpCache[pattern]; exists {
		sqliteRegexpMu.Unlock()
		return existing, nil
	}
	if len(sqliteRegexpCache) >= sqliteRegexpCacheLimit {
		sqliteRegexpCache = make(map[string]*regexp.Regexp)
	}
	sqliteRegexpCache[pattern] = compiled
	sqliteRegexpMu.Unlock()
	return compiled, nil
}

func truncateUTF8AtBoundary(text string, maxBytes int) string {
	if maxBytes <= 0 {
		return ""
	}
	if len(text) <= maxBytes {
		return text
	}
	end := maxBytes
	for end > 0 && !utf8.RuneStart(text[end]) {
		end--
	}
	return text[:end]
}