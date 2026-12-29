//go:build !custom_sqlite

package store

import (
	"database/sql"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
	"sync"

	"github.com/qustavo/sqlhooks/v2"
	"modernc.org/sqlite"

	"mailbox-hub/internal/obs"
)

var sqliteDSNPathEscaper = strings.NewReplacer(
	"%", "%25",
	"#", "%23",
	"?", "%3F",
)

var registerObsSQLiteDriverOnce sync.Once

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

// buildReadOnlySQLiteDSN 构造只读连接池专属 DSN：启用 query_only(ON) 并移除 journal_mode(WAL) 与 wal_autocheckpoint，
// 避免新开或空闲重连读连接在初始化阶段申请 WAL 写锁或触发 checkpoint 导致简单读查询被并发写事务阻塞。
func buildReadOnlySQLiteDSN(dbPath string) string {
	q := url.Values{}
	q.Add("_pragma", "query_only(ON)")
	q.Add("_pragma", "busy_timeout(10000)")
	q.Add("_pragma", "foreign_keys(ON)")
	q.Add("_pragma", "cache_size(-4000)")
	safePath := sqliteDSNPathEscaper.Replace(filepath.ToSlash(dbPath))
	return fmt.Sprintf("file:%s?%s", safePath, q.Encode())
}

func openSQLiteDBWithDSN(dsn string) (*sql.DB, error) {
	ensureSQLiteRegexpRegistered()
	connector, err := sqlite.NewConnector(dsn)
	if err != nil {
		return nil, err
	}
	registerObsSQLiteDriverOnce.Do(func() {
		sql.Register("sqlite-obs", sqlhooks.Wrap(connector.Driver(), obs.NewSQLHooks(nil, nil)))
	})
	return sql.Open("sqlite-obs", dsn)
}

// openSQLiteDB 默认使用纯 Go 无 CGO 的 modernc.org/sqlite 驱动打开本地 WAL 数据库。
// 未来如在 iOS gomobile 等平台需切换为系统 libsqlite3，只需提供 //go:build custom_sqlite 的同名函数实现即可零业务改动替换。
func openSQLiteDB(dbPath string) (*sql.DB, error) {
	return openSQLiteDBWithDSN(buildSQLiteDSN(dbPath))
}

// openReadOnlySQLiteDB 打开无写锁初始化 PRAGMA 的只读 SQLite WAL 连接池。
func openReadOnlySQLiteDB(dbPath string) (*sql.DB, error) {
	return openSQLiteDBWithDSN(buildReadOnlySQLiteDSN(dbPath))
}
