package mail

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestGraphFullSyncDuringInflightDeltaCannotBeOverwrittenByStaleCursor(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	wk := newAccountWorker(acc.ID, st, mgr.hub, mgr.attachmentsDir, nil)
	wk.manager = mgr

	firstRequestStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	var startOnce sync.Once
	var mu sync.Mutex
	var queries []string
	requestCount := 0

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		mu.Lock()
		requestCount++
		idx := requestCount
		queries = append(queries, r.URL.RawQuery)
		mu.Unlock()
		if idx == 1 {
			startOnce.Do(func() { close(firstRequestStarted) })
			select {
			case <-releaseFirst:
			case <-r.Context().Done():
				return
			}
		}
		token := "stale-token"
		if idx >= 2 {
			// 旧会话结果被拒后，必须以清空后的游标重新发起全量 delta，并拿到新的 deltaToken
			token = "fresh-token"
		}
		writeGraphJSON(w, http.StatusOK, map[string]any{
			"value":            []any{},
			"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=" + token,
			"@odata.context":   "https://graph.microsoft.com/v1.0/$metadata#Collection(message)",
		})
	}))
	defer srv.Close()

	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	errCh := make(chan error, 1)
	go func() {
		_, err := wk.syncGraphFolder(ctx, acc, graphSyncFolderSpecs[0])
		errCh <- err
	}()

	select {
	case <-firstRequestStarted:
	case <-time.After(5 * time.Second):
		t.Fatalf("首轮 Graph delta 请求未启动")
	}

	// 在旧同步请求仍在途时触发全量同步：清空游标并递增同步代次
	if _, err := st.RequestAccountFullSync(acc.ID); err != nil {
		t.Fatalf("RequestAccountFullSync failed: %v", err)
	}
	cleared, _ := st.GetFolderCursorState(acc.ID, "INBOX")
	if cleared.DeltaToken != "" || cleared.NextLink != "" || cleared.FullSyncDone {
		t.Fatalf("全量同步后游标应已清空: %+v", cleared)
	}
	close(releaseFirst)

	select {
	case err := <-errCh:
		if err != nil {
			t.Fatalf("syncGraphFolder failed: %v", err)
		}
	case <-time.After(8 * time.Second):
		t.Fatalf("syncGraphFolder 未在限时内完成")
	}

	cur, ok := st.GetFolderCursorState(acc.ID, "INBOX")
	if !ok || !cur.FullSyncDone || cur.DeltaToken != "fresh-token" || cur.NextLink != "" {
		t.Fatalf("在途旧同步结果覆盖了全量同步，最终游标异常: cur=%+v ok=%v", cur, ok)
	}
	mu.Lock()
	defer mu.Unlock()
	if requestCount < 2 {
		t.Fatalf("旧会话游标被拒后应重新以清空游标发起全量 delta，实际仅请求 %d 次 queries=%v", requestCount, queries)
	}
	if strings.Contains(queries[1], "$deltatoken") {
		t.Fatalf("重新发起的新同步不应继续携带旧 deltaToken: %q", queries[1])
	}
}
