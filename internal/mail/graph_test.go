package mail

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

type graphRecordedRequest struct {
	Method   string
	Path     string
	RawQuery string
	Auth     string
	Prefer   string
	Body     []byte
}

var graphTestAccountSeq atomic.Int64

func newGraphTestAccount(t *testing.T, st *store.Store) *store.Account {
	t.Helper()
	disabled := false
	seq := graphTestAccountSeq.Add(1)
	email := "graph.user@outlook.com"
	if seq > 1 {
		email = fmt.Sprintf("graph.user.%d@outlook.com", seq)
	}
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             email,
		DisplayName:       "Graph User",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		SMTPHost:          "smtp.office365.com",
		SMTPPort:          587,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     "11111111-2222-3333-4444-555555555555",
		OAuthTenant:       "common",
		OAuthAccessToken:  "imap-access-token",
		OAuthRefreshToken: "M.C5xx_graph_refresh",
		OAuthScope:        DefaultOutlookScopes(true),
		OAuthExpiresAt:    time.Now().Add(2 * time.Hour).UTC().Format(time.RFC3339),
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	cred, err := st.DecryptAccountOAuth(acc)
	if err != nil {
		t.Fatal(err)
	}
	cred.GraphAccessToken = "graph-test-token"
	cred.GraphScope = strings.Join(DefaultMicrosoftGraphScopes(true), " ")
	cred.GraphExpiresAt = time.Now().Add(2 * time.Hour).UTC()
	if err := st.SaveAccountOAuth(acc.ID, cred); err != nil {
		t.Fatal(err)
	}
	latest, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	return latest
}

func setGraphPreferredTransport(t *testing.T, st *store.Store, acc *store.Account, transport string) *store.Account {
	t.Helper()
	latest, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	in := store.AccountInput{
		Email:              latest.Email,
		DisplayName:        latest.DisplayName,
		Provider:           latest.Provider,
		IMAPHost:           latest.IMAPHost,
		IMAPPort:           latest.IMAPPort,
		SMTPHost:           latest.SMTPHost,
		SMTPPort:           latest.SMTPPort,
		AuthType:           latest.AuthType,
		OAuthProvider:      latest.OAuthProvider,
		OAuthClientID:      latest.OAuthClientID,
		OAuthTenant:        latest.OAuthTenant,
		ProxyMode:          latest.ProxyMode,
		CustomProxy:        latest.CustomProxy,
		InitialFetchLimit:  latest.InitialFetchLimit,
		PreferredTransport: &transport,
	}
	enabled := latest.Enabled
	in.Enabled = &enabled
	updated, err := st.UpdateAccount(latest.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	return updated
}

func writeGraphJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func TestValidateGraphURLAndRedirectGuard(t *testing.T) {
	cases := []struct {
		raw     string
		wantErr bool
	}{
		{"https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$select=id", false},
		{"https://microsoftgraph.chinacloudapi.cn/v1.0/me/messages/abc", false},
		{"https://graph.microsoft.com:443/v1.0/me", false},
		{"http://graph.microsoft.com/v1.0/me", true},
		{"https://graph.microsoft.com:8443/v1.0/me", true},
		{"https://evil.example.com/v1.0/me", true},
		{"https://graph.microsoft.com.evil.example/v1.0/me", true},
		{"https://user:pass@graph.microsoft.com/v1.0/me", true},
		{"", true},
	}
	for _, tc := range cases {
		err := validateGraphURL(tc.raw, false)
		if tc.wantErr && err == nil {
			t.Fatalf("validateGraphURL(%q) 应拒绝，实际通过", tc.raw)
		}
		if !tc.wantErr && err != nil {
			t.Fatalf("validateGraphURL(%q) 应通过，实际报错: %v", tc.raw, err)
		}
	}

	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)

	var targetAuth atomic.Value
	targetHit := atomic.Int32{}
	targetSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		targetHit.Add(1)
		// 模拟跨端口重定向的目标服务：若收到任何 Authorization 即记录
		if got := strings.TrimSpace(r.Header.Get("Authorization")); got != "" {
			_ = got
			targetAuth.Store(got)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer targetSrv.Close()

	redirectSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, targetSrv.URL+"/steal", http.StatusFound)
	}))
	defer redirectSrv.Close()

	origBase := graphAPIBaseURL
	graphAPIBaseURL = redirectSrv.URL
	defer func() { graphAPIBaseURL = origBase }()

	gc, err := mgr.newGraphClient(context.Background(), acc)
	if err != nil {
		t.Fatalf("newGraphClient 失败: %v", err)
	}
	resp, err := gc.getStream(context.Background(), redirectSrv.URL+"/v1.0/me/messages", 5*time.Second)
	if err == nil && resp != nil {
		_ = resp.Body.Close()
	}
	if targetAuth.Load() != nil {
		t.Fatalf("跨端口重定向不得转发 Authorization 头，实际泄露: %v", targetAuth.Load())
	}
	if targetHit.Load() != 0 {
		t.Fatalf("跨主机/端口重定向应被 CheckRedirect 拦截，目标服务实际被访问 %d 次", targetHit.Load())
	}
}

func TestGraphDeltaSyncPaginationBatchUpgradeAnd410Resync(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	hub := notify.NewHub()
	attDir := mgr.attachmentsDir
	wk := newAccountWorker(acc.ID, st, hub, attDir, nil)
	wk.manager = mgr

	// 预置一条存量 IMAP 历史邮件，稍后由 Graph delta 按 internetMessageId 原地升级
	legacyID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         7,
		MessageID:   "<legacy-1@example.com>",
		Subject:     "Legacy IMAP mail",
		FromName:    "Old Sender",
		FromAddress: "old@example.com",
		ToAddress:   "graph.user@outlook.com",
		ReceivedAt:  time.Now().Add(-2 * time.Hour),
		TextBody:    "legacy body",
		Snippet:     "legacy body",
		Direction:   "inbound",
	})
	if err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	deltaCounts := map[string]int{}
	saw410 := false
	var firstDeltaReq graphRecordedRequest
	var batchReqBody []byte

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		rec := graphRecordedRequest{
			Method:   r.Method,
			Path:     r.URL.Path,
			RawQuery: r.URL.RawQuery,
			Auth:     r.Header.Get("Authorization"),
			Prefer:   r.Header.Get("Prefer"),
			Body:     body,
		}
		switch {
		case r.URL.Path == "/page2":
			writeGraphJSON(w, 200, map[string]any{
				"value": []any{
					map[string]any{
						"id":                "remote-2",
						"internetMessageId": "<m2@example.com>",
						"subject":           "Second page",
						"from":              map[string]any{"emailAddress": map[string]any{"name": "Bob", "address": "bob@example.com"}},
						"toRecipients":      []any{map[string]any{"emailAddress": map[string]any{"address": "graph.user@outlook.com"}}},
						"receivedDateTime":  "2026-12-20T10:00:00Z",
						"isRead":            true,
						"hasAttachments":    false,
						"body":              map[string]any{"contentType": "text", "content": "page two body"},
					},
				},
				"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=tok1",
			})
		case strings.HasSuffix(r.URL.Path, "/me/mailFolders/inbox/messages/delta"):
			mu.Lock()
			if deltaCounts["recorded"] == 0 {
				firstDeltaReq = rec
				deltaCounts["recorded"] = 1
			}
			token := r.URL.Query().Get("$deltatoken")
			switch token {
			case "tok1":
				saw410 = true
				mu.Unlock()
				writeGraphJSON(w, http.StatusGone, map[string]any{"error": map[string]any{"code": "syncStateNotFound", "message": "resync required"}})
				return
			case "tok2":
				mu.Unlock()
				writeGraphJSON(w, 200, map[string]any{
					"value":            []any{},
					"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=tok3",
				})
				return
			}
			deltaCounts["initial"]++
			n := deltaCounts["initial"]
			mu.Unlock()
			if n == 1 {
				writeGraphJSON(w, 200, map[string]any{
					"value": []any{
						map[string]any{
							"id":                "remote-1",
							"internetMessageId": "<m1@example.com>",
							"subject":           "OTP 验证码",
							"from":              map[string]any{"emailAddress": map[string]any{"name": "Alice", "address": "alice@example.com"}},
							"toRecipients":      []any{map[string]any{"emailAddress": map[string]any{"address": "graph.user@outlook.com"}}},
							"ccRecipients":      []any{map[string]any{"emailAddress": map[string]any{"address": "cc@example.com"}}},
							"replyTo":           []any{map[string]any{"emailAddress": map[string]any{"address": "reply@example.com"}}},
							"receivedDateTime":  "2026-12-21T09:00:00Z",
							"isRead":            false,
							"flag":              map[string]any{"flagStatus": "flagged"},
							"hasAttachments":    true,
							"bodyPreview":       "preview",
							"body":              map[string]any{"contentType": "text", "content": "Your verification code is 654321"},
							"internetMessageHeaders": []any{
								map[string]any{"name": "Delivered-To", "value": acc.Email[:strings.IndexByte(acc.Email, '@')] + "+alias@outlook.com"},
								map[string]any{"name": "In-Reply-To", "value": "<parent@example.com>"},
								map[string]any{"name": "References", "value": "<root@example.com> <parent@example.com>"},
							},
						},
						map[string]any{
							"id":                "remote-legacy",
							"internetMessageId": "<legacy-1@example.com>",
							"subject":           "Legacy IMAP mail (Graph)",
							"from":              map[string]any{"emailAddress": map[string]any{"name": "Old Sender", "address": "old@example.com"}},
							"toRecipients":      []any{map[string]any{"emailAddress": map[string]any{"address": acc.Email}}},
							"receivedDateTime":  "2026-12-20T08:00:00Z",
							"isRead":            false,
							"hasAttachments":    false,
							"body":              map[string]any{"contentType": "text", "content": "legacy body from graph"},
							"internetMessageHeaders": []any{
								map[string]any{"name": "Delivered-To", "value": acc.Email[:strings.IndexByte(acc.Email, '@')] + "+legacy@outlook.com"},
							},
						},
					},
					"@odata.nextLink": srv.URL + "/page2?$skiptoken=p2",
				})
				return
			}
			// 410 重对齐后的全量页：包含一条新邮件与一条 @removed 墓碑
			writeGraphJSON(w, 200, map[string]any{
				"value": []any{
					map[string]any{
						"id":                "remote-3",
						"internetMessageId": "<m3@example.com>",
						"subject":           "After resync",
						"from":              map[string]any{"emailAddress": map[string]any{"name": "Carol", "address": "carol@example.com"}},
						"toRecipients":      []any{map[string]any{"emailAddress": map[string]any{"address": "graph.user@outlook.com"}}},
						"receivedDateTime":  "2026-12-21T09:30:00Z",
						"isRead":            false,
						"hasAttachments":    false,
						"body":              map[string]any{"contentType": "text", "content": "resynced"},
					},
					map[string]any{
						"id":       "remote-2",
						"@removed": map[string]any{"reason": "deleted"},
					},
				},
				"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=tok2",
			})
		case r.URL.Path == "/v1.0/$batch":
			mu.Lock()
			batchReqBody = body
			mu.Unlock()
			var req struct {
				Requests []struct {
					ID  string `json:"id"`
					URL string `json:"url"`
				} `json:"requests"`
			}
			_ = json.Unmarshal(body, &req)
			responses := make([]any, 0, len(req.Requests))
			for _, item := range req.Requests {
				if item.ID == "0" {
					if strings.Contains(item.URL, "contentId") {
						responses = append(responses, map[string]any{
							"id":     item.ID,
							"status": 400,
							"body": map[string]any{
								"error": map[string]any{
									"code":    "BadRequest",
									"message": "Parsing OData Select and Expand failed: Could not find a property named 'contentId' on type 'microsoft.graph.attachment'.",
								},
							},
						})
						continue
					}
					responses = append(responses, map[string]any{
						"id":     item.ID,
						"status": 200,
						"body": map[string]any{
							"value": []any{
								map[string]any{"id": "att-inline", "name": "logo.png", "contentType": "image/png", "size": 7, "isInline": true},
								map[string]any{"id": "att-big", "name": "doc.pdf", "contentType": "application/pdf", "size": 4096, "isInline": false},
							},
						},
					})
				} else {
					responses = append(responses, map[string]any{"id": item.ID, "status": 200, "body": map[string]any{"value": []any{}}})
				}
			}
			writeGraphJSON(w, 200, map[string]any{"responses": responses})
		case r.URL.Path == "/v1.0/me/messages/remote-1/attachments/att-inline":
			// 真实 Graph 中 contentId 只能在 fileAttachment 详情里读取；模拟返回详情元数据（含可忽略的 contentBytes）
			writeGraphJSON(w, 200, map[string]any{
				"@odata.type":  "#microsoft.graph.fileAttachment",
				"id":           "att-inline",
				"name":         "logo.png",
				"contentType":  "image/png",
				"size":         7,
				"isInline":     true,
				"contentId":    "<cid-logo>",
				"contentBytes": "UE5HREFUQQ==",
			})
		case r.URL.Path == "/v1.0/me/messages/remote-1/attachments/att-inline/$value":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte("PNGDATA"))
		default:
			http.Error(w, "unexpected path "+r.URL.Path, http.StatusNotFound)
		}
	}))
	defer srv.Close()

	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	ctx := context.Background()
	if _, err := wk.syncGraphFolder(ctx, acc, graphSyncFolderSpecs[0]); err != nil {
		t.Fatalf("首次 Graph inbox delta 同步失败: %v", err)
	}

	// 校验 HTTP 细节：Bearer Token、Prefer 头、批量附件请求
	if firstDeltaReq.Auth != "Bearer graph-test-token" {
		t.Fatalf("delta 请求 Authorization 异常: %q", firstDeltaReq.Auth)
	}
	if !strings.Contains(firstDeltaReq.Prefer, `IdType="ImmutableId"`) || !strings.Contains(firstDeltaReq.Prefer, "odata.maxpagesize=50") {
		t.Fatalf("delta 请求 Prefer 头缺失: %q", firstDeltaReq.Prefer)
	}
	if !strings.Contains(string(firstDeltaReq.RawQuery), "$select=") || !strings.Contains(string(firstDeltaReq.RawQuery), "internetMessageHeaders") {
		t.Fatalf("delta 请求缺少 $select 字段: %q", firstDeltaReq.RawQuery)
	}
	if !strings.Contains(string(batchReqBody), "/attachments?$select=") || !strings.Contains(string(batchReqBody), "isInline") {
		t.Fatalf("$batch 请求体异常: %s", string(batchReqBody))
	}
	if strings.Contains(string(batchReqBody), "contentId") {
		t.Fatalf("真实 Graph 不允许在 attachment 集合 $select 中指定 contentId: %s", string(batchReqBody))
	}

	// 游标推进到 DeltaLink 的 $deltatoken
	cur, ok := st.GetFolderCursorState(acc.ID, "INBOX")
	if !ok || cur.DeltaToken != "tok1" || cur.NextLink != "" || !cur.FullSyncDone {
		t.Fatalf("首次同步后游标异常: %+v ok=%v", cur, ok)
	}

	wantLegacyDelivered := acc.Email[:strings.IndexByte(acc.Email, '@')] + "+legacy@outlook.com"
	wantAliasDelivered := acc.Email[:strings.IndexByte(acc.Email, '@')] + "+alias@outlook.com"
	// 存量 IMAP 记录原地升级而非重复插入
	legacyDetail, err := st.GetMessage(legacyID)
	if err != nil {
		t.Fatalf("读取升级后历史邮件失败: %v", err)
	}
	if legacyDetail.Transport != "graph" || legacyDetail.RemoteID != "remote-legacy" || legacyDetail.DeliveredTo != wantLegacyDelivered {
		t.Fatalf("存量 IMAP 邮件未原地升级: transport=%s remote=%s delivered=%s", legacyDetail.Transport, legacyDetail.RemoteID, legacyDetail.DeliveredTo)
	}

	remote1 := findGraphSummaryByRemoteID(t, st, acc.ID, "", "remote-1")
	if remote1.ID == 0 {
		t.Fatalf("未找到 remote-1")
	}
	if inboxList, _, _ := st.ListMessages(store.MessageQuery{AccountID: acc.ID, Limit: 100}); len(inboxList) != 3 {
		t.Fatalf("预期 inbox 共 3 封（remote-1/remote-2/升级后的 legacy），实际 %d", len(inboxList))
	}
	detail1, err := st.GetMessage(remote1.ID)
	if err != nil {
		t.Fatal(err)
	}
	if detail1.Transport != "graph" || detail1.RemoteID != "remote-1" {
		t.Fatalf("Graph 运输标记异常: %+v", detail1.MessageSummary)
	}
	if detail1.FromName != "Alice" || detail1.FromAddress != "alice@example.com" || detail1.ToAddress != "graph.user@outlook.com" ||
		detail1.CcAddress != "cc@example.com" || detail1.ReplyTo != "reply@example.com" {
		t.Fatalf("收件人字段映射异常: %+v", detail1.MessageSummary)
	}
	if detail1.InReplyTo != "<parent@example.com>" || detail1.References != "<root@example.com> <parent@example.com>" {
		t.Fatalf("线程头映射异常: inReplyTo=%q references=%q", detail1.InReplyTo, detail1.References)
	}
	if detail1.DeliveredTo != wantAliasDelivered || detail1.IsRead || !detail1.IsStarred || !detail1.HasAttachments {
		t.Fatalf("DeliveredTo/flag 映射异常: %+v", detail1.MessageSummary)
	}
	if !strings.Contains(detail1.TextBody, "654321") {
		t.Fatalf("正文未映射: %q", detail1.TextBody)
	}
	if len(detail1.Attachments) != 2 {
		t.Fatalf("附件数量异常: %d", len(detail1.Attachments))
	}
	var inlineAtt, bigAtt *store.Attachment
	for i := range detail1.Attachments {
		switch detail1.Attachments[i].RemoteAttID {
		case "att-inline":
			inlineAtt = &detail1.Attachments[i]
		case "att-big":
			bigAtt = &detail1.Attachments[i]
		}
	}
	if inlineAtt == nil || bigAtt == nil {
		t.Fatalf("附件 RemoteAttID 未写入: %+v", detail1.Attachments)
	}
	if !inlineAtt.IsInline || inlineAtt.ContentID != "cid-logo" || inlineAtt.LocalPath == "" {
		t.Fatalf("小内联附件应缓存落盘: %+v", inlineAtt)
	}
	if !isPathWithinDir(inlineAtt.LocalPath, attDir) {
		t.Fatalf("内联附件路径越界: %s", inlineAtt.LocalPath)
	}
	if data, rErr := os.ReadFile(inlineAtt.LocalPath); rErr != nil || string(data) != "PNGDATA" {
		t.Fatalf("内联附件内容异常: %q err=%v", string(data), rErr)
	}
	if bigAtt.LocalPath != "" || bigAtt.Size != 4096 {
		t.Fatalf("大附件不应预缓存且应保留远端定位: %+v", bigAtt)
	}

	// 第二次同步：携带 tok1 请求返回 410 Gone，应自动清空游标重对齐并写入 tok2，同时处理 @removed 墓碑
	if _, err := wk.syncGraphFolder(context.Background(), acc, graphSyncFolderSpecs[0]); err != nil {
		t.Fatalf("410 重对齐同步失败: %v", err)
	}
	mu.Lock()
	saw := saw410
	mu.Unlock()
	if !saw {
		t.Fatalf("第二次同步未携带 $deltatoken=tok1 触发 410")
	}
	cur2, ok := st.GetFolderCursorState(acc.ID, "INBOX")
	if !ok || cur2.DeltaToken != "tok2" || !cur2.FullSyncDone {
		t.Fatalf("410 重对齐后游标异常: %+v", cur2)
	}
	if remote3 := findGraphSummaryByRemoteID(t, st, acc.ID, "", "remote-3"); remote3.ID == 0 {
		t.Fatalf("重对齐后的 remote-3 未入库")
	}
	if _, err := st.GetMessage(remote1.ID); err != nil {
		t.Fatalf("remote-1 不应受重对齐影响: %v", err)
	}
	// remote-2 应已软删除（默认列表与 sent/spam 列表均不可见）
	for _, filter := range []string{"", "sent", "spam"} {
		if got := findGraphSummaryByRemoteID(t, st, acc.ID, filter, "remote-2"); got.ID != 0 {
			t.Fatalf("@removed 墓碑未软删除 remote-2 filter=%q", filter)
		}
	}
	if got := findGraphSummaryByRemoteID(t, st, acc.ID, "", "remote-1"); got.ID != remote1.ID {
		t.Fatalf("重对齐后 remote-1 不应重复入库")
	}
}

func findGraphSummaryByRemoteID(t *testing.T, st *store.Store, accountID int64, filter, remoteID string) store.MessageSummary {
	t.Helper()
	offset := 0
	for {
		list, total, err := st.ListMessages(store.MessageQuery{AccountID: accountID, Filter: filter, Limit: 200, Offset: offset})
		if err != nil {
			t.Fatalf("ListMessages 失败: %v", err)
		}
		for _, item := range list {
			if item.RemoteID == remoteID {
				return item
			}
		}
		offset += len(list)
		if len(list) == 0 || offset >= total {
			return store.MessageSummary{}
		}
	}
}

func TestGraphFolderMailboxMapping(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	wk := newAccountWorker(acc.ID, st, notify.NewHub(), mgr.attachmentsDir, nil)
	wk.manager = mgr

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "/mailFolders/junkemail/messages/delta"):
			writeGraphJSON(w, 200, map[string]any{
				"value": []any{
					map[string]any{
						"id":                "remote-junk",
						"internetMessageId": "<junk@example.com>",
						"subject":           "Junk mail",
						"from":              map[string]any{"emailAddress": map[string]any{"address": "spam@example.com"}},
						"toRecipients":      []any{map[string]any{"emailAddress": map[string]any{"address": "graph.user@outlook.com"}}},
						"receivedDateTime":  "2026-12-21T08:00:00Z",
						"hasAttachments":    false,
						"body":              map[string]any{"contentType": "text", "content": "junk"},
					},
				},
				"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/junkemail/messages/delta?$deltatoken=jtok",
			})
		case strings.Contains(r.URL.Path, "/mailFolders/sentitems/messages/delta"):
			writeGraphJSON(w, 200, map[string]any{
				"value": []any{
					map[string]any{
						"id":                "remote-sent",
						"internetMessageId": "<sent@example.com>",
						"subject":           "Sent mail",
						"from":              map[string]any{"emailAddress": map[string]any{"address": "graph.user@outlook.com"}},
						"toRecipients":      []any{map[string]any{"emailAddress": map[string]any{"address": "friend@example.com"}}},
						"receivedDateTime":  "2026-12-21T08:30:00Z",
						"isRead":            false,
						"hasAttachments":    false,
						"body":              map[string]any{"contentType": "text", "content": "sent body"},
					},
				},
				"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/sentitems/messages/delta?$deltatoken=stok",
			})
		case strings.Contains(r.URL.Path, "/mailFolders/inbox/messages/delta"):
			writeGraphJSON(w, 200, map[string]any{
				"value":            []any{},
				"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=itok",
			})
		default:
			http.Error(w, "unexpected "+r.URL.Path, http.StatusNotFound)
		}
	}))
	defer srv.Close()

	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	if _, err := wk.syncGraphAllFolders(context.Background(), acc, true, true); err != nil {
		t.Fatalf("syncGraphAllFolders 失败: %v", err)
	}
	junk := findGraphSummaryByRemoteID(t, st, acc.ID, "spam", "remote-junk")
	if junk.ID == 0 || junk.Mailbox != "Junk" || junk.Direction != "inbound" {
		t.Fatalf("Junk 文件夹映射异常: %+v", junk)
	}
	sent := findGraphSummaryByRemoteID(t, st, acc.ID, "sent", "remote-sent")
	if sent.ID == 0 || sent.Mailbox != "Sent" || sent.Direction != "outbound" || !sent.IsRead {
		t.Fatalf("Sent 文件夹映射异常: %+v", sent)
	}
	for _, mailbox := range []string{"INBOX", "Junk", "Sent"} {
		cur, ok := st.GetFolderCursorState(acc.ID, mailbox)
		if !ok || cur.DeltaToken == "" || !cur.FullSyncDone {
			t.Fatalf("%s 游标未写入: %+v ok=%v", mailbox, cur, ok)
		}
	}
}

func TestGraphFetchAttachmentOnDemandAndQueueFlagUpdate(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	mgr.SetStrictReadonly(false)
	acc := newGraphTestAccount(t, st)

	payloadBytes := bytes.Repeat([]byte("G1234567"), 64*1024) // 512 KiB
	var flagReqs = make(chan graphRecordedRequest, 32)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		switch {
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/attachments/att-1/$value"):
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write(payloadBytes)
		case r.Method == http.MethodPatch || r.Method == http.MethodPost:
			flagReqs <- graphRecordedRequest{Method: r.Method, Path: r.URL.Path, Auth: r.Header.Get("Authorization"), Body: body}
			if strings.HasSuffix(r.URL.Path, "/move") {
				writeGraphJSON(w, 201, map[string]any{"id": "moved-id"})
			} else {
				writeGraphJSON(w, 200, map[string]any{"id": "rm-att"})
			}
		default:
			http.Error(w, "unexpected "+r.Method+" "+r.URL.Path, http.StatusNotFound)
		}
	}))
	defer srv.Close()
	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "INBOX",
		MessageID:      "<att-msg@example.com>",
		Subject:        "Graph attachment message",
		FromAddress:    "sender@example.com",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now(),
		TextBody:       "graph att",
		Direction:      "inbound",
		Transport:      "graph",
		RemoteID:       "rm-att",
		HasAttachments: true,
		Attachments: []store.Attachment{{
			PartID:          "att-1",
			Filename:        "video.bin",
			ContentType:     "application/octet-stream",
			Size:            int64(len(payloadBytes)),
			Transport:       "graph",
			MessageRemoteID: "rm-att",
			RemoteAttID:     "att-1",
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	detail, err := st.GetMessage(msgID)
	if err != nil || len(detail.Attachments) != 1 {
		t.Fatalf("读取 Graph 附件记录失败: %v %+v", err, detail)
	}
	att := detail.Attachments[0]
	if att.PartID != "att-1" || att.MessageUID != 0 {
		t.Fatalf("Graph 附件不应依赖 IMAP PartID/UID: %+v", att)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	localPath, err := mgr.FetchAttachmentOnDemand(ctx, &att)
	if err != nil {
		t.Fatalf("Graph 附件按需下载失败: %v", err)
	}
	if !isPathWithinDir(localPath, mgr.attachmentsDir) {
		t.Fatalf("附件落盘路径越界: %s", localPath)
	}
	gotBytes, err := os.ReadFile(localPath)
	if err != nil || !bytes.Equal(gotBytes, payloadBytes) {
		t.Fatalf("附件内容不一致: err=%v len=%d want=%d", err, len(gotBytes), len(payloadBytes))
	}
	latest, err := st.GetAttachment(msgID, att.ID)
	if err != nil || latest.LocalPath != localPath || !latest.Cached {
		t.Fatalf("附件本地缓存路径未回写数据库: %+v err=%v", latest, err)
	}

	// Graph Flag 队列：已读、星标、软删除/恢复（移入/移出回收站）
	targets := []store.MessageFlagTarget{{AccountID: acc.ID, Transport: "graph", RemoteID: "rm-att", Mailbox: "INBOX"}}
	waitReq := func(t *testing.T) graphRecordedRequest {
		t.Helper()
		select {
		case req := <-flagReqs:
			return req
		case <-time.After(5 * time.Second):
			t.Fatalf("等待 Graph Flag 回写请求超时")
			return graphRecordedRequest{}
		}
	}

	mgr.QueueFlagUpdate(targets, imap.FlagSeen, true)
	req := waitReq(t)
	if req.Method != http.MethodPatch || req.Path != "/v1.0/me/messages/rm-att" || req.Auth != "Bearer graph-test-token" {
		t.Fatalf("已读回写请求异常: %+v", req)
	}
	if !strings.Contains(string(req.Body), `"isRead":true`) {
		t.Fatalf("已读回写 body 异常: %s", string(req.Body))
	}

	mgr.QueueFlagUpdate(targets, imap.FlagFlagged, true)
	req = waitReq(t)
	if req.Method != http.MethodPatch || !strings.Contains(string(req.Body), `"flagStatus":"flagged"`) {
		t.Fatalf("星标回写请求异常: %+v body=%s", req, string(req.Body))
	}
	mgr.QueueFlagUpdate(targets, imap.FlagFlagged, false)
	req = waitReq(t)
	if req.Method != http.MethodPatch || !strings.Contains(string(req.Body), `"flagStatus":"notFlagged"`) {
		t.Fatalf("取消星标回写请求异常: %+v body=%s", req, string(req.Body))
	}

	mgr.QueueFlagUpdate(targets, imap.FlagDeleted, true)
	req = waitReq(t)
	if req.Method != http.MethodPost || req.Path != "/v1.0/me/messages/rm-att/move" || !strings.Contains(string(req.Body), `"destinationId":"deleteditems"`) {
		t.Fatalf("软删除回写请求异常: %+v body=%s", req, string(req.Body))
	}
	mgr.QueueFlagUpdate(targets, imap.FlagDeleted, false)
	req = waitReq(t)
	if req.Method != http.MethodPost || req.Path != "/v1.0/me/messages/rm-att/move" || !strings.Contains(string(req.Body), `"destinationId":"inbox"`) {
		t.Fatalf("恢复回写请求异常: %+v body=%s", req, string(req.Body))
	}
}

func TestGraphSendMailPathAAndB(t *testing.T) {
	if config.IsLite {
		t.Skip("Lite 版物理禁用 SMTP/Graph 发信")
	}
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	acc = setGraphPreferredTransport(t, st, acc, "graph")

	origID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		MessageID:   "<orig-thread@example.com>",
		Subject:     "Original subject",
		FromAddress: "alice@example.com",
		ToAddress:   acc.Email,
		ReceivedAt:  time.Now().Add(-time.Hour),
		TextBody:    "orig",
		Direction:   "inbound",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 绑定一个尚未启动的 Worker，用于断言 Graph 发信不会写入 IMAP Sent 二次回写队列
	wk := newAccountWorker(acc.ID, st, notify.NewHub(), mgr.attachmentsDir, nil)
	wk.manager = mgr
	mgr.mu.Lock()
	mgr.workers[acc.ID] = wk
	mgr.mu.Unlock()
	defer func() {
		mgr.mu.Lock()
		delete(mgr.workers, acc.ID)
		mgr.mu.Unlock()
	}()

	var mu sync.Mutex
	var sendMailBodies [][]byte
	var draftPayload map[string]any
	var sessionPayload map[string]any
	var uploadChunks struct {
		lengths []int64
		ranges  []string
		raw     bytes.Buffer
	}
	var draftCreateCount, uploadSessionCount, draftSendCount int
	var bigAttachmentRaw []byte

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/upload/xyz" {
			// createUploadSession 预签名 uploadUrl PUT 分片严禁附带 Graph Authorization 头
			if strings.TrimSpace(r.Header.Get("Authorization")) != "" {
				http.Error(w, "unexpected authorization header on uploadUrl PUT", http.StatusUnauthorized)
				return
			}
		} else if strings.TrimSpace(r.Header.Get("Authorization")) != "Bearer graph-test-token" {
			http.Error(w, "missing bearer", http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1.0/me/sendMail":
			if !strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "text/plain") {
				http.Error(w, "bad content-type "+r.Header.Get("Content-Type"), http.StatusBadRequest)
				return
			}
			mu.Lock()
			sendMailBodies = append(sendMailBodies, append([]byte(nil), body...))
			mu.Unlock()
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPost && r.URL.Path == "/v1.0/me/messages":
			mu.Lock()
			draftCreateCount++
			_ = json.Unmarshal(body, &draftPayload)
			mu.Unlock()
			writeGraphJSON(w, http.StatusCreated, map[string]any{"id": "draft-xyz"})
		case r.Method == http.MethodPost && r.URL.Path == "/v1.0/me/messages/draft-xyz/attachments/createUploadSession":
			mu.Lock()
			uploadSessionCount++
			_ = json.Unmarshal(body, &sessionPayload)
			mu.Unlock()
			writeGraphJSON(w, http.StatusOK, map[string]any{"uploadUrl": srvURLForRequest(r) + "/upload/xyz"})
		case r.Method == http.MethodPut && r.URL.Path == "/upload/xyz":
			var start, end, total int64
			if _, sErr := fmt.Sscanf(r.Header.Get("Content-Range"), "bytes %d-%d/%d", &start, &end, &total); sErr != nil {
				http.Error(w, "bad content-range "+r.Header.Get("Content-Range"), http.StatusBadRequest)
				return
			}
			mu.Lock()
			uploadChunks.lengths = append(uploadChunks.lengths, end-start+1)
			uploadChunks.ranges = append(uploadChunks.ranges, r.Header.Get("Content-Range"))
			_, _ = uploadChunks.raw.Write(body)
			mu.Unlock()
			if end+1 < total {
				writeGraphJSON(w, http.StatusAccepted, map[string]any{"nextExpectedRanges": []string{fmt.Sprintf("%d-", end+1)}})
			} else {
				writeGraphJSON(w, http.StatusCreated, map[string]any{"id": "att-final"})
			}
		case r.Method == http.MethodPost && r.URL.Path == "/v1.0/me/messages/draft-xyz/send":
			mu.Lock()
			draftSendCount++
			mu.Unlock()
			w.WriteHeader(http.StatusAccepted)
		default:
			http.Error(w, "unexpected "+r.Method+" "+r.URL.Path, http.StatusNotFound)
		}
	}))
	defer srv.Close()
	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	// 通道 A：小邮件走 /me/sendMail 直接发送原始 MIME Base64
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	summaryA, err := mgr.SendMail(ctx, SendMailInput{
		AccountID:    acc.ID,
		To:           "friend@example.com",
		Cc:           "copy@example.com",
		Subject:      "Graph path A",
		TextBody:     "hello via graph 443",
		ReplyToMsgID: origID,
	})
	if err != nil {
		t.Fatalf("Graph 通道 A 发信失败: %v", err)
	}
	if summaryA == nil || summaryA.Direction != "outbound" {
		t.Fatalf("发信本地摘要异常: %+v", summaryA)
	}
	mu.Lock()
	if len(sendMailBodies) != 1 || draftCreateCount != 0 {
		t.Fatalf("通道 A 请求异常: sendMail=%d draft=%d", len(sendMailBodies), draftCreateCount)
	}
	rawA, decErr := base64.StdEncoding.DecodeString(strings.TrimSpace(string(sendMailBodies[0])))
	mu.Unlock()
	if decErr != nil {
		t.Fatalf("sendMail body 不是合法 Base64: %v", decErr)
	}
	mimeText := string(rawA)
	for _, want := range []string{"Subject:", "orig-thread@example.com", "In-Reply-To:", "References:", "friend@example.com", "copy@example.com"} {
		if !strings.Contains(mimeText, want) {
			t.Fatalf("通道 A 原始 MIME 缺少 %q: %s", want, mimeText)
		}
	}
	if strings.Contains(mimeText, "Bcc:") {
		t.Fatalf("出站 MIME 不得泄漏 Bcc 头")
	}

	// 通道 B：4MiB 附件（rawMIME > 3MiB）走草稿 + createUploadSession 分片上传
	bigAttachmentRaw = make([]byte, 4*1024*1024)
	for i := range bigAttachmentRaw {
		bigAttachmentRaw[i] = byte((i*31 + 7) % 251)
	}
	summaryB, err := mgr.SendMail(ctx, SendMailInput{
		AccountID:    acc.ID,
		To:           "friend@example.com",
		Cc:           "copy@example.com",
		Bcc:          "hidden@example.com",
		Subject:      "Graph path B big attachment",
		TextBody:     "body for path B",
		ReplyToMsgID: origID,
		Attachments: []OutgoingAttachment{{
			Filename:    "big.bin",
			ContentType: "application/octet-stream",
			DataBase64:  base64.StdEncoding.EncodeToString(bigAttachmentRaw),
		}},
	})
	if err != nil {
		t.Fatalf("Graph 通道 B 发信失败: %v", err)
	}
	if summaryB == nil || summaryB.Direction != "outbound" {
		t.Fatalf("通道 B 本地摘要异常: %+v", summaryB)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(sendMailBodies) != 1 {
		t.Fatalf("大附件邮件不应再走 /me/sendMail，实际调用 %d 次", len(sendMailBodies))
	}
	if draftCreateCount != 1 || uploadSessionCount != 1 || draftSendCount != 1 {
		t.Fatalf("通道 B 请求次数异常: draft=%d session=%d send=%d", draftCreateCount, uploadSessionCount, draftSendCount)
	}
	if draftPayload["subject"] != "Graph path B big attachment" {
		t.Fatalf("草稿 subject 异常: %+v", draftPayload["subject"])
	}
	toList, _ := draftPayload["toRecipients"].([]any)
	if len(toList) != 1 {
		t.Fatalf("草稿 toRecipients 异常: %+v", draftPayload["toRecipients"])
	}
	if _, ok := draftPayload["ccRecipients"].([]any); !ok {
		t.Fatalf("草稿缺少 ccRecipients: %+v", draftPayload)
	}
	if _, ok := draftPayload["bccRecipients"].([]any); !ok {
		t.Fatalf("草稿缺少 bccRecipients: %+v", draftPayload)
	}
	if _, ok := draftPayload["replyTo"]; !ok {
		t.Fatalf("草稿缺少 replyTo: %+v", draftPayload)
	}
	if headers, hasHeaders := draftPayload["internetMessageHeaders"].([]any); hasHeaders {
		for _, item := range headers {
			hm, _ := item.(map[string]any)
			name := fmt.Sprint(hm["name"])
			if !strings.HasPrefix(strings.ToLower(name), "x-") {
				t.Fatalf("草稿 internetMessageHeaders 不得包含非 x- 标准头: %+v", headers)
			}
		}
	}
	extProps, _ := draftPayload["singleValueExtendedProperties"].([]any)
	inReplyToFound := false
	for _, item := range extProps {
		pm, _ := item.(map[string]any)
		if pm["id"] == "String 0x1042" && strings.Contains(fmt.Sprint(pm["value"]), "orig-thread@example.com") {
			inReplyToFound = true
		}
	}
	if !inReplyToFound {
		t.Fatalf("草稿 singleValueExtendedProperties 缺少 MAPI In-Reply-To (String 0x1042): %+v", extProps)
	}
	attItem, _ := sessionPayload["AttachmentItem"].(map[string]any)
	if attItem["name"] != "big.bin" || attItem["size"] != float64(len(bigAttachmentRaw)) || attItem["attachmentType"] != "file" {
		t.Fatalf("createUploadSession AttachmentItem 异常: %+v", sessionPayload)
	}
	if !bytes.Equal(uploadChunks.raw.Bytes(), bigAttachmentRaw) {
		t.Fatalf("分片上传重组内容与原始附件不一致: got=%d want=%d", uploadChunks.raw.Len(), len(bigAttachmentRaw))
	}
	if len(uploadChunks.lengths) < 2 {
		t.Fatalf("4MiB 附件应拆分为多个分片，实际: %v", uploadChunks.lengths)
	}
	if uploadChunks.lengths[0] != graphUploadChunkSize {
		t.Fatalf("首片长度应为 %d，实际 %d", graphUploadChunkSize, uploadChunks.lengths[0])
	}
	for i, length := range uploadChunks.lengths {
		if i < len(uploadChunks.lengths)-1 && length%327680 != 0 {
			t.Fatalf("非末尾分片长度必须是 327680 的整数倍，第 %d 片长度 %d", i, length)
		}
	}
	if !strings.HasPrefix(uploadChunks.ranges[0], "bytes 0-") || !strings.HasSuffix(uploadChunks.ranges[0], fmt.Sprintf("/%d", len(bigAttachmentRaw))) {
		t.Fatalf("Content-Range 格式异常: %q", uploadChunks.ranges[0])
	}

	// Graph 发信必须跳过 IMAP Sent 二次回写队列
	wk.mu.Lock()
	pendingSent := len(wk.sentAppendOps)
	wk.mu.Unlock()
	if pendingSent != 0 {
		t.Fatalf("Graph 发信不应入队 IMAP Sent 回写，实际 pending=%d", pendingSent)
	}
}

func TestGraphSendUsesGraphTokenWithoutRequestingIMAPToken(t *testing.T) {
	if config.IsLite {
		t.Skip("Lite 版物理禁用 SMTP/Graph 发信")
	}
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	acc = setGraphPreferredTransport(t, st, acc, "graph")
	cred, err := st.DecryptAccountOAuth(acc)
	if err != nil {
		t.Fatal(err)
	}
	// 模拟显式 Graph 授权得到的账号：只有 Graph 受众令牌，没有 Outlook IMAP 令牌
	cred.AccessToken = ""
	cred.Scope = strings.Join(DefaultMicrosoftGraphScopes(true), " ")
	cred.ExpiresAt = time.Time{}
	cred.GraphAccessToken = "graph-only-token"
	cred.GraphScope = strings.Join(DefaultMicrosoftGraphScopes(true), " ")
	cred.GraphExpiresAt = time.Now().Add(2 * time.Hour).UTC()
	if err := st.SaveAccountOAuth(acc.ID, cred); err != nil {
		t.Fatal(err)
	}

	var imapRefreshCalls atomic.Int32
	tokenSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		imapRefreshCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error":             "invalid_request",
			"error_description": "Graph-only account must not request Outlook IMAP token",
		})
	}))
	defer tokenSrv.Close()
	origOAuthBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = tokenSrv.URL
	defer func() { outlookOAuthBaseURL = origOAuthBase }()

	var sendHits atomic.Int32
	graphSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1.0/me/sendMail" || r.Method != http.MethodPost {
			http.Error(w, "unexpected "+r.Method+" "+r.URL.Path, http.StatusNotFound)
			return
		}
		if strings.TrimSpace(r.Header.Get("Authorization")) != "Bearer graph-only-token" {
			http.Error(w, "bad bearer", http.StatusUnauthorized)
			return
		}
		sendHits.Add(1)
		w.WriteHeader(http.StatusAccepted)
	}))
	defer graphSrv.Close()
	origGraphBase := graphAPIBaseURL
	graphAPIBaseURL = graphSrv.URL
	defer func() { graphAPIBaseURL = origGraphBase }()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	summary, err := mgr.SendMail(ctx, SendMailInput{
		AccountID: acc.ID,
		To:        "friend@example.com",
		Subject:   "Graph-only token send",
		TextBody:  "hello via Graph without IMAP token",
	})
	if err != nil {
		t.Fatalf("仅有 Graph 令牌的账号经 Graph 发信失败: %v", err)
	}
	if summary == nil || summary.Direction != "outbound" {
		t.Fatalf("发信摘要异常: %+v", summary)
	}
	if sendHits.Load() != 1 {
		t.Fatalf("Graph sendMail 应被调用 1 次，实际 %d", sendHits.Load())
	}
	if imapRefreshCalls.Load() != 0 {
		t.Fatalf("Graph 发信不应请求 Outlook IMAP OAuth 令牌，实际刷新次数=%d", imapRefreshCalls.Load())
	}
}

func TestTestConnectionGraphOnlyDoesNotRequireIMAPToken(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	acc = setGraphPreferredTransport(t, st, acc, "graph")
	cred, err := st.DecryptAccountOAuth(acc)
	if err != nil {
		t.Fatal(err)
	}
	cred.AccessToken = ""
	cred.Scope = strings.Join(DefaultMicrosoftGraphScopes(true), " ")
	cred.ExpiresAt = time.Time{}
	cred.GraphAccessToken = "graph-only-token"
	cred.GraphScope = strings.Join(DefaultMicrosoftGraphScopes(true), " ")
	cred.GraphExpiresAt = time.Now().Add(2 * time.Hour).UTC()
	if err := st.SaveAccountOAuth(acc.ID, cred); err != nil {
		t.Fatal(err)
	}

	var imapRefreshCalls atomic.Int32
	tokenSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		imapRefreshCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "invalid_request"})
	}))
	defer tokenSrv.Close()
	origOAuthBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = tokenSrv.URL
	defer func() { outlookOAuthBaseURL = origOAuthBase }()

	graphSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1.0/me/mailFolders/inbox" {
			http.Error(w, "unexpected "+r.URL.Path, http.StatusNotFound)
			return
		}
		if strings.TrimSpace(r.Header.Get("Authorization")) != "Bearer graph-only-token" {
			http.Error(w, "bad auth", http.StatusUnauthorized)
			return
		}
		writeGraphJSON(w, http.StatusOK, map[string]any{"totalItemCount": 9, "unreadItemCount": 1})
	}))
	defer graphSrv.Close()
	origGraphBase := graphAPIBaseURL
	graphAPIBaseURL = graphSrv.URL
	defer func() { graphAPIBaseURL = origGraphBase }()

	res := mgr.TestConnection(context.Background(), TestConnectionInput{AccountID: acc.ID})
	if !res.Success || res.TransportUsed != "graph_api" || res.MessageCount != 9 {
		t.Fatalf("Graph-only 账号探活应直接走 graph_api 成功: %+v", res)
	}
	if imapRefreshCalls.Load() != 0 {
		t.Fatalf("Graph-only 账号探活不应触发 Outlook IMAP 刷新，实际 %d", imapRefreshCalls.Load())
	}
}

func srvURLForRequest(r *http.Request) string {
	scheme := "http"
	return scheme + "://" + r.Host
}

func TestTestConnectionGraphProbeAndIMAPFallback(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	acc = setGraphPreferredTransport(t, st, acc, "graph")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1.0/me/mailFolders/inbox" {
			http.Error(w, "unexpected "+r.URL.Path, http.StatusNotFound)
			return
		}
		if strings.TrimSpace(r.Header.Get("Authorization")) != "Bearer graph-test-token" {
			http.Error(w, "bad auth", http.StatusUnauthorized)
			return
		}
		writeGraphJSON(w, 200, map[string]any{"totalItemCount": 7, "unreadItemCount": 2})
	}))
	defer srv.Close()
	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	res := mgr.TestConnection(context.Background(), TestConnectionInput{AccountID: acc.ID})
	if !res.Success || res.TransportUsed != "graph_api" || res.MessageCount != 7 {
		t.Fatalf("显式 preferred_transport=graph 探活应走 graph_api 并返回收件箱封数: %+v", res)
	}

	// IMAP Token 刷新命中 AADSTS70011 受众/协议禁用错误时，Microsoft OAuth2 账号应自动回退 Graph 探活
	acc2 := newGraphTestAccount(t, st)
	cred, err := st.DecryptAccountOAuth(acc2)
	if err != nil {
		t.Fatal(err)
	}
	cred.AccessToken = "expired-imap-token"
	cred.ExpiresAt = time.Now().Add(-time.Hour).UTC()
	cred.GraphAccessToken = "graph-test-token"
	cred.GraphExpiresAt = time.Now().Add(2 * time.Hour).UTC()
	if err := st.SaveAccountOAuth(acc2.ID, cred); err != nil {
		t.Fatal(err)
	}
	tokenSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error":             "invalid_scope",
			"error_description": "AADSTS70011: The provided value for the input parameter 'scope' is not valid.",
		})
	}))
	defer tokenSrv.Close()
	origOAuthBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = tokenSrv.URL
	defer func() { outlookOAuthBaseURL = origOAuthBase }()

	res2 := mgr.TestConnection(context.Background(), TestConnectionInput{AccountID: acc2.ID})
	if !res2.Success || res2.TransportUsed != "graph_api" || res2.MessageCount != 7 {
		t.Fatalf("IMAP 探活被受众/协议策略拒绝时应自动回退 Graph 探活: %+v", res2)
	}
}

func TestGraphWorkerFallbackOnAudienceBlocked(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	cred, err := st.DecryptAccountOAuth(acc)
	if err != nil {
		t.Fatal(err)
	}
	cred.AccessToken = "expired-imap-token"
	cred.ExpiresAt = time.Now().Add(-time.Hour).UTC()
	cred.GraphAccessToken = "graph-test-token"
	cred.GraphExpiresAt = time.Now().Add(2 * time.Hour).UTC()
	if err := st.SaveAccountOAuth(acc.ID, cred); err != nil {
		t.Fatal(err)
	}
	enabledTrue := true
	if _, err := st.UpdateAccount(acc.ID, store.AccountInput{
		Email:             acc.Email,
		DisplayName:       acc.DisplayName,
		Provider:          acc.Provider,
		IMAPHost:          acc.IMAPHost,
		IMAPPort:          acc.IMAPPort,
		SMTPHost:          acc.SMTPHost,
		SMTPPort:          acc.SMTPPort,
		AuthType:          acc.AuthType,
		OAuthProvider:     acc.OAuthProvider,
		OAuthClientID:     acc.OAuthClientID,
		OAuthTenant:       acc.OAuthTenant,
		ProxyMode:         acc.ProxyMode,
		InitialFetchLimit: acc.InitialFetchLimit,
		Enabled:           &enabledTrue,
	}); err != nil {
		t.Fatal(err)
	}
	acc, _ = st.GetAccount(acc.ID)

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.Contains(r.URL.Path, "/mailFolders/inbox/messages/delta"):
			writeGraphJSON(w, 200, map[string]any{
				"value": []any{
					map[string]any{
						"id":                "rm-fb",
						"internetMessageId": "<fb@example.com>",
						"subject":           "Graph fallback",
						"from":              map[string]any{"emailAddress": map[string]any{"address": "x@example.com"}},
						"toRecipients":      []any{map[string]any{"emailAddress": map[string]any{"address": acc.Email}}},
						"receivedDateTime":  "2026-12-21T09:00:00Z",
						"hasAttachments":    false,
						"body":              map[string]any{"contentType": "text", "content": "fallback mail"},
					},
				},
				"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=fb-inbox",
			})
		case strings.Contains(r.URL.Path, "/mailFolders/junkemail/messages/delta"):
			writeGraphJSON(w, 200, map[string]any{"value": []any{}, "@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/junkemail/messages/delta?$deltatoken=fb-junk"})
		case strings.Contains(r.URL.Path, "/mailFolders/sentitems/messages/delta"):
			writeGraphJSON(w, 200, map[string]any{"value": []any{}, "@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/sentitems/messages/delta?$deltatoken=fb-sent"})
		default:
			http.Error(w, "unexpected "+r.URL.Path, http.StatusNotFound)
		}
	}))
	defer srv.Close()
	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	tokenSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"error":             "invalid_scope",
			"error_description": "AADSTS70011: The provided value for the input parameter 'scope' is not valid.",
		})
	}))
	defer tokenSrv.Close()
	origOAuthBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = tokenSrv.URL
	defer func() { outlookOAuthBaseURL = origOAuthBase }()

	hub := notify.NewHub()
	wk := newAccountWorker(acc.ID, st, hub, mgr.attachmentsDir, nil)
	wk.manager = mgr
	ctx, cancel := context.WithTimeout(context.Background(), 600*time.Millisecond)
	defer cancel()
	if err := wk.runSession(ctx, acc); err != nil && !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, context.Canceled) {
		t.Fatalf("runSession 应在受众错误时自动回退 Graph 同步: %v", err)
	}
	found := findGraphSummaryByRemoteID(t, st, acc.ID, "", "rm-fb")
	if found.ID == 0 || found.Transport != "graph" {
		t.Fatalf("回退 Graph 同步后未写入邮件: %+v", found)
	}
}

func TestGraphSecurityAndHeaderOrderHardening(t *testing.T) {
	// 1. validateGraphUploadURL 白名单放行 Exchange Online 上传端点并拦截越界主机/非 443 端口
	if err := validateGraphUploadURL("https://outlook.office.com/api/v2.0/me/messages/1/attachments/upload?authtoken=abc"); err != nil {
		t.Fatalf("outlook.office.com 预签名上传 URL 应被放行: %v", err)
	}
	if err := validateGraphUploadURL("https://partner.outlook.cn/api/v2.0/me/messages/1/attachments/upload?authtoken=abc"); err != nil {
		t.Fatalf("世纪互联上传 URL 应被放行: %v", err)
	}
	if err := validateGraphUploadURL("https://evil.example.com/upload?authtoken=abc"); err == nil {
		t.Fatalf("第三方恶意上传主机必须被拦截")
	}
	if err := validateGraphUploadURL("http://outlook.office.com/upload"); err == nil {
		t.Fatalf("非 https 上传地址必须被拦截")
	}

	// 2. Graph 头大小写变体确定性保持栈顶首条顺序（绝不因 map 随机遍历翻转栈顶）
	st, mgr, _ := setupMailOAuthTestEnv(t)
	catchall := "brand.io"
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "admin@brand.io",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     "cid-1",
		OAuthTenant:       "common",
		OAuthRefreshToken: "M.C501_BAY.0.U.-testRefresh1234567890",
		CatchallDomain:    &catchall,
	})
	if err != nil {
		t.Fatalf("创建测试账号失败: %v", err)
	}
	wk := newAccountWorker(acc.ID, st, notify.NewHub(), mgr.attachmentsDir, nil)
	spec := graphFolderSpec{FolderAPI: "inbox", Mailbox: "INBOX", Direction: "inbound"}
	msg := graphDeltaMessage{
		ID:      "msg-case-order",
		Subject: "Case order test",
		InternetMessageHeaders: []graphInternetHeader{
			{Name: "Delivered-To", Value: "support@brand.io"},
			{Name: "delivered-to", Value: "ceo@brand.io"},
		},
	}
	for i := 0; i < 40; i++ {
		ins := wk.buildGraphMessageInsert(acc, spec, msg)
		if ins.DeliveredTo != "support@brand.io" {
			t.Fatalf("第 %d 次构建出现了大小写头乱序篡位: got %q, want support@brand.io", i, ins.DeliveredTo)
		}
	}

	// 3. 多国微软个人域名与主流公共邮局域名必须严格隔离跨用户伪造
	for _, pub := range []string{"outlook.jp", "hotmail.co.uk", "vip.qq.com", "proton.me", "fastmail.com", "gmx.de"} {
		if !isPublicMailboxDomain(pub) {
			t.Fatalf("公共邮局域名 %q 未纳入跨用户防伪造隔离表", pub)
		}
	}

	// 4. UpdateAccount 修改 imap_host 未重传凭据必须被拦截防凭据套取
	if _, uErr := st.UpdateAccount(acc.ID, store.AccountInput{
		IMAPHost: "imap.attacker.tld",
	}); uErr == nil {
		t.Fatalf("修改 OAuth2 账号 imap_host 未重授权应报错阻断")
	}
}

func TestGraphSyncAllFoldersDecouplesSpamAndSent(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	wk := newAccountWorker(acc.ID, st, notify.NewHub(), mgr.attachmentsDir, nil)
	wk.manager = mgr

	var mu sync.Mutex
	var requested []string
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		requested = append(requested, r.URL.Path)
		mu.Unlock()
		folder := "inbox"
		switch {
		case strings.Contains(r.URL.Path, "/mailFolders/junkemail/messages/delta"):
			folder = "junkemail"
		case strings.Contains(r.URL.Path, "/mailFolders/sentitems/messages/delta"):
			folder = "sentitems"
		}
		writeGraphJSON(w, 200, map[string]any{
			"value":            []any{},
			"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/" + folder + "/messages/delta?$deltatoken=" + folder + "tok",
		})
	}))
	defer srv.Close()

	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	countFolder := func(list []string, folder string) int {
		n := 0
		for _, p := range list {
			if strings.Contains(p, "/mailFolders/"+folder+"/messages/delta") {
				n++
			}
		}
		return n
	}

	// 后台轮次：只拉收件箱与垃圾箱，不拉已发送
	if _, err := wk.syncGraphAllFolders(context.Background(), acc, true, false); err != nil {
		t.Fatalf("syncGraphAllFolders(includeSpam=true, includeSent=false) 失败: %v", err)
	}
	mu.Lock()
	if got := countFolder(requested, "inbox"); got != 1 {
		mu.Unlock()
		t.Fatalf("收件箱每轮必拉，期望 1 次，实际 %d", got)
	}
	if got := countFolder(requested, "junkemail"); got != 1 {
		mu.Unlock()
		t.Fatalf("垃圾箱后台照常巡检，期望 1 次，实际 %d", got)
	}
	if got := countFolder(requested, "sentitems"); got != 0 {
		mu.Unlock()
		t.Fatalf("后台轮次不应拉取已发送，实际 %d 次", got)
	}
	requested = nil
	mu.Unlock()

	// 仅拉已发送的轮次：不应重复拉垃圾箱
	if _, err := wk.syncGraphAllFolders(context.Background(), acc, false, true); err != nil {
		t.Fatalf("syncGraphAllFolders(includeSpam=false, includeSent=true) 失败: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if got := countFolder(requested, "inbox"); got != 1 {
		t.Fatalf("收件箱应始终拉取，期望 1 次，实际 %d", got)
	}
	if got := countFolder(requested, "junkemail"); got != 0 {
		t.Fatalf("非垃圾箱轮次不应拉取垃圾箱，实际 %d 次", got)
	}
	if got := countFolder(requested, "sentitems"); got != 1 {
		t.Fatalf("已发送轮次应拉取 sentitems，期望 1 次，实际 %d", got)
	}
}
