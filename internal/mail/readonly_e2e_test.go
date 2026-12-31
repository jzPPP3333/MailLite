package mail

import (
	"slices"
	"strings"
	"testing"

	"github.com/emersion/go-imap/v2"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/store"
)

func TestReadonlyBackfillAndSpamWire(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	if !config.IsLite {
		mgr.SetStrictReadonly(true)
	}
	acc, err := st.CreateAccount(store.AccountInput{
		Email: "wire@example.com", Provider: "custom", IMAPHost: "127.0.0.1",
		Password: "mock-password", InitialFetchLimit: store.FullSyncFetchLimit,
	})
	if err != nil {
		t.Fatal(err)
	}
	w := newAccountWorker(acc.ID, st, mgr.hub, mgr.AttachmentsDir(), nil)
	w.manager = mgr
	// Drive the worker synchronously without starting a background IMAP connection.
	mgr.workers[acc.ID] = w
	defer delete(mgr.workers, acc.ID)
	mock := newMockIMAP(t)
	ctx := t.Context()
	if _, err := w.syncFullHistory(ctx, mock.client, mock.conn, nil, false, acc, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := w.syncSpamFolder(ctx, mock.client, mock.conn, acc, "Junk"); err != nil {
		t.Fatal(err)
	}

	targets := []store.MessageFlagTarget{{AccountID: acc.ID, Mailbox: "INBOX", UID: 42}}
	for _, flag := range []imap.Flag{imap.FlagSeen, imap.FlagFlagged, imap.FlagDeleted} {
		mgr.QueueFlagUpdate(targets, flag, true)
	}
	if w.hasPendingFlagOps() {
		t.Error("default readonly manager queued local flag changes")
	}
	// A retry left over from writable mode must also be dropped before I/O.
	w.prependFlagOps([]flagMutation{{mailbox: "INBOX", uid: 42, flag: imap.FlagSeen, add: true}})
	if _, err := w.flushFlagMutations(ctx, mock.client, mock.conn); err != nil {
		t.Fatal(err)
	}
	if w.hasPendingFlagOps() {
		t.Error("readonly flush retained a pending retry")
	}
	got := mock.snapshot()
	for i, command := range got {
		got[i] = strings.ToUpper(strings.ReplaceAll(command, "\"", ""))
	}
	want := []string{"EXAMINE INBOX", "EXAMINE JUNK", "EXAMINE INBOX"}
	if !slices.Equal(got, want) {
		t.Fatalf("unexpected IMAP commands %q, want %q", got, want)
	}
}
