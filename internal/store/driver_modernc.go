//go:build !custom_sqlite

package store

import (
	"database/sql"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite"
)

var sqliteDSNPathEscaper = strings.NewReplacer(
	"%", "%25",
	"#", "%23",
	"?", "%3F",
)

func buildSQLiteDSN(dbPath string) string {
	q := url.Values{}
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "busy_timeout(10000)")
	q.Add("_pragma", "foreign_keys(ON)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Add("_pragma", "cache_size(-2000)")
	q.Add("_pragma", "wal_autocheckpoint(1000)")
	safePath := sqliteDSNPathEscaper.Replace(filepath.ToSlash(dbPath))
	return fmt.Sprintf("file:%s?%s", safePath, q.Encode())
}

// openSQLiteDB 默认使用纯 Go 无 CGO 的 modernc.org/sqlite 驱动打开本地 WAL 数据库。
// 未来如在 iOS gomobile 等平台需切换为系统 libsqlite3，只需提供 //go:build custom_sqlite 的同名函数实现即可零业务改动替换。
func openSQLiteDB(dbPath string) (*sql.DB, error) {
	ensureSQLiteRegexpRegistered()
	return sql.Open("sqlite", buildSQLiteDSN(dbPath))
}
