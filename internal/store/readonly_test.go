package store

import (
	"path/filepath"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
)

func openReadonlyFixture(tb testing.TB, dir string) *Store {
	tb.Helper()
	vault, err := crypto.NewVaultFromDirWithOptions(dir, crypto.VaultOptions{SkipKeychain: true, PreferKeyfile: true})
	if err != nil {
		tb.Fatal(err)
	}
	st, err := Open(filepath.Join(dir, "mail.db"), vault)
	if err != nil {
		tb.Fatal(err)
	}
	return st
}

func readonlyAccount(tb testing.TB, st *Store, email string) int64 {
	tb.Helper()
	acc, err := st.CreateAccount(AccountInput{
		Email: email, Provider: "custom", IMAPHost: "127.0.0.1", Password: "mock-password",
	})
	if err != nil {
		tb.Fatal(err)
	}
	return acc.ID
}

func TestLocalFlagsSurviveReopenAndDuplicateFetch(t *testing.T) {
	dir := t.TempDir()
	st := openReadonlyFixture(t, dir)
	defer func() { _ = st.Close() }()
	first := MessageInsert{AccountID: readonlyAccount(t, st, "a@example.com"), UID: 77,
		Subject: "登录验证码", ReceivedAt: time.Now()}
	second := first
	second.AccountID = readonlyAccount(t, st, "b@example.com")
	id, _, err := st.SaveMessage(first)
	if err != nil {
		t.Fatal(err)
	}
	otherID, _, err := st.SaveMessage(second)
	if err != nil {
		t.Fatal(err)
	}

	ids := []int64{id}
	if _, err := st.SetMessagesRead(ids, true); err != nil {
		t.Fatal(err)
	}
	if _, err := st.SetMessagesStarred(ids, true); err != nil {
		t.Fatal(err)
	}
	if _, err := st.SoftDeleteMessages(ids); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st = openReadonlyFixture(t, dir)
	if _, inserted, err := st.SaveMessage(first); err != nil || inserted {
		t.Fatalf("duplicate fetch after restart: inserted=%v err=%v", inserted, err)
	}
	for _, term := range []string{"", "验证", "验证码"} {
		rows, total, err := st.ListMessages(MessageQuery{Search: term})
		if err != nil || total != 1 || len(rows) != 1 || rows[0].ID != otherID || rows[0].IsRead || rows[0].IsStarred {
			t.Fatalf("search %q should show only the untouched account: rows=%+v total=%d err=%v", term, rows, total, err)
		}
	}
	if _, err := st.RestoreMessages(ids); err != nil {
		t.Fatal(err)
	}
	msg, err := st.GetMessage(id)
	if err != nil || !msg.IsRead || !msg.IsStarred || msg.UID != first.UID {
		t.Fatalf("restored message lost local flags or UID: %+v err=%v", msg, err)
	}
}

func BenchmarkListMessagesReadonly(b *testing.B) {
	st := openReadonlyFixture(b, b.TempDir())
	defer st.Close()
	accountID := readonlyAccount(b, st, "bench@example.com")
	const size = 1000
	now := time.Now()
	for i := 1; i <= size; i++ {
		_, _, err := st.SaveMessage(MessageInsert{
			AccountID: accountID, UID: uint32(i), Subject: "登录验证码",
			ReceivedAt: now.Add(time.Duration(i) * time.Second),
		})
		if err != nil {
			b.Fatal(err)
		}
	}
	for _, tc := range []struct {
		name, search string
		offset       int
	}{
		{"FirstPage", "", 0},
		{"DeepPage", "", 950},
		{"ShortLIKE", "验证", 0},
		{"TrigramFTS", "验证码", 0},
	} {
		b.Run(tc.name, func(b *testing.B) {
			q := MessageQuery{Search: tc.search, Limit: 50, Offset: tc.offset}
			b.ReportAllocs()
			for b.Loop() {
				rows, total, err := st.ListMessages(q)
				if err != nil || total != size || len(rows) != q.Limit || rows[0].UID != uint32(size-q.Offset) {
					b.Fatalf("list returned %d/%d rows, err=%v", len(rows), total, err)
				}
			}
		})
	}
}
