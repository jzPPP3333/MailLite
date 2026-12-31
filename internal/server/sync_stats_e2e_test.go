package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"mailbox-hub/internal/store"
)

func TestSyncStatsAccountsE2E(t *testing.T) {
	srv, ts, st := setupOAuthServerTest(t)
	const path = "/api/system/sync-stats"
	// Use a real HTTP client and manager, but never start the IMAP workers.
	check := func(ids ...int64) {
		t.Helper()
		resp, err := ts.Client().Get(ts.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s returned %s", path, resp.Status)
		}
		var got map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		// Check field presence even for zero values, and reject account metadata
		// or secrets outside the six public metrics.
		accounts := make([]any, 0, len(ids))
		for _, id := range ids {
			accounts = append(accounts, map[string]any{
				"account_id": float64(id), "last_sync_at": "",
				"consecutive_failures": float64(0), "last_sync_duration_ms": float64(0),
				"idle_hits": float64(0), "last_error_kind": "",
			})
		}
		want := map[string]any{"ok": true, "accounts": accounts}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("unexpected sync stats: got %#v, want %#v", got, want)
		}
	}
	check()
	var ids []int64
	for _, address := range []string{"a@example.com", "b@example.com"} {
		acc, err := st.CreateAccount(store.AccountInput{
			Email: address, Provider: "custom", IMAPHost: "127.0.0.1", Password: "mock-password",
		})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, acc.ID)
	}
	// UI sort order must not change the order of the metrics.
	if _, err := st.ReorderAccounts([]int64{ids[1], ids[0]}); err != nil {
		t.Fatal(err)
	}
	check(ids...)

	if err := st.SaveSettings(store.SystemSettings{AllowLAN: true}); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "http://192.168.1.10"+path, nil)
	req.RemoteAddr = "192.168.1.11:12345"
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden || strings.Contains(rec.Body.String(), `"accounts"`) {
		t.Fatalf("LAN guest received %d %s", rec.Code, rec.Body.String())
	}

	if err := st.SaveSettings(store.SystemSettings{AllowLAN: true, AccessPIN: "246810"}); err != nil {
		t.Fatal(err)
	}
	settings, err := st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(&http.Cookie{Name: "mh_lan_auth", Value: srv.computeAuthCookieToken(settings)})
	admin := httptest.NewRecorder()
	srv.Handler().ServeHTTP(admin, req)
	if admin.Code != http.StatusOK {
		t.Fatalf("LAN admin received %d %s", admin.Code, admin.Body.String())
	}
}
