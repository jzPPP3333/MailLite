package store

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/obs"
)

func openSQLHookTestStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := Open(filepath.Join(dir, "sqlhook.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func captureObsDefaultLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	old := slog.Default()
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{ReplaceAttr: obs.RedactAttrs})))
	t.Cleanup(func() { slog.SetDefault(old) })
	return &buf
}

func parseSQLHookLogEntries(t *testing.T, buf *bytes.Buffer) []map[string]any {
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

func TestSQLHooksPreserveRegexpAndFTS5(t *testing.T) {
	st := openSQLHookTestStore(t)

	var matched int
	if err := st.writeDB.QueryRow(`SELECT 'abc123' REGEXP '^[a-z]+[0-9]+$'`).Scan(&matched); err != nil {
		t.Fatalf("REGEXP 标量函数查询失败: %v", err)
	}
	if matched != 1 {
		t.Fatalf("REGEXP 匹配结果 = %d, 期望 1", matched)
	}

	acc, err := st.CreateAccount(AccountInput{
		Email:       "sqlhook@example.com",
		DisplayName: "SQL Hook Test",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		Password:    "password123",
	})
	if err != nil {
		t.Fatalf("创建测试账号失败: %v", err)
	}
	if _, _, err := st.SaveMessage(MessageInsert{
		AccountID:   acc.ID,
		UID:         2001,
		Subject:     "Quarterly invoice ready",
		FromName:    "Billing",
		FromAddress: "billing@example.com",
		ToAddress:   "sqlhook@example.com",
		ReceivedAt:  time.Now().UTC(),
		TextBody:    "The invoice is attached.",
	}); err != nil {
		t.Fatalf("保存测试邮件失败: %v", err)
	}
	var hits int
	if err := st.readDB.QueryRow(`SELECT COUNT(*) FROM messages_fts WHERE messages_fts MATCH 'invoice'`).Scan(&hits); err != nil {
		t.Fatalf("FTS5 虚表查询失败: %v", err)
	}
	if hits < 1 {
		t.Fatalf("FTS5 匹配条数 = %d, 期望至少 1", hits)
	}
}

func TestSQLHooksConstraintErrorRedactsParams(t *testing.T) {
	st := openSQLHookTestStore(t)
	buf := captureObsDefaultLogs(t)

	if _, err := st.writeDB.Exec(`CREATE TABLE obs_constraint_probe (
		id INTEGER PRIMARY KEY,
		email TEXT NOT NULL UNIQUE,
		token TEXT NOT NULL
	)`); err != nil {
		t.Fatalf("创建测试表失败: %v", err)
	}
	if _, err := st.writeDB.Exec(`INSERT INTO obs_constraint_probe (email, token) VALUES (?, ?)`, "alice@example.com", "mht_secret12345"); err != nil {
		t.Fatalf("首次插入失败: %v", err)
	}
	if _, err := st.writeDB.Exec(`INSERT INTO obs_constraint_probe (email, token) VALUES (?, ?)`, "alice@example.com", "mht_secret12345"); err == nil {
		t.Fatal("重复插入应触发 UNIQUE 约束冲突")
	}

	out := buf.String()
	if strings.Contains(out, "alice@example.com") || strings.Contains(out, "mht_secret12345") {
		t.Fatalf("SQL 错误日志泄露插入参数明文: %s", out)
	}
	found := false
	for _, entry := range parseSQLHookLogEntries(t, buf) {
		if entry["msg"] != "sql_error" {
			continue
		}
		found = true
		if entry["level"] != "WARN" {
			t.Fatalf("sql_error 级别 = %v, 期望 WARN", entry["level"])
		}
		if entry["reason"] != "constraint" {
			t.Fatalf("sql_error reason = %v, 期望 constraint", entry["reason"])
		}
	}
	if !found {
		t.Fatalf("未找到 sql_error 日志: %s", out)
	}
}

func TestSQLHooksSlowQueryWarn(t *testing.T) {
	st := openSQLHookTestStore(t)
	t.Setenv("MAILLITE_SLOW_SQL_MS", "1")
	buf := captureObsDefaultLogs(t)

	if _, err := st.writeDB.Exec(`CREATE TABLE obs_slow_probe (x INTEGER)`); err != nil {
		t.Fatalf("创建测试表失败: %v", err)
	}
	if _, err := st.writeDB.Exec(`INSERT INTO obs_slow_probe (x)
		WITH RECURSIVE cnt(x) AS (
			SELECT 1
			UNION ALL
			SELECT x + 1 FROM cnt WHERE x < 100000
		)
		SELECT x FROM cnt`); err != nil {
		t.Fatalf("执行慢查询失败: %v", err)
	}

	entries := parseSQLHookLogEntries(t, buf)
	found := false
	for _, entry := range entries {
		if entry["msg"] != "sql_slow" {
			continue
		}
		found = true
		if entry["level"] != "WARN" {
			t.Fatalf("sql_slow 级别 = %v, 期望 WARN", entry["level"])
		}
		op, _ := entry["op"].(string)
		if strings.TrimSpace(op) == "" {
			t.Fatalf("sql_slow 缺少 op: %v", entry)
		}
		if _, ok := entry["dur_ms"].(float64); !ok {
			t.Fatalf("sql_slow 缺少 dur_ms: %v", entry)
		}
	}
	if !found {
		t.Fatalf("未找到 sql_slow 日志: %s", buf.String())
	}
}