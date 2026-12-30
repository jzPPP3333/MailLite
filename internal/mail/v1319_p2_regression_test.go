//go:build !lite

package mail

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/text/encoding/simplifiedchinese"

	"mailbox-hub/internal/store"
)

func TestStrictDecodeChineseCandidateWithCJKPunctuation(t *testing.T) {
	raw, err := simplifiedchinese.GBK.NewEncoder().Bytes([]byte("【验证码】1234"))
	if err != nil {
		t.Fatal(err)
	}
	decoded, ok := strictDecodeChineseCandidate(raw, "gbk")
	if !ok || decoded != "【验证码】1234" {
		t.Fatalf("裸 GBK 中文标点验证码应通过严格中文判定，got ok=%v decoded=%q", ok, decoded)
	}
}

func TestGraphSendZeroByteAttachmentUsesFileAttachment(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	acc = setGraphPreferredTransport(t, st, acc, "graph")

	var zeroAttachmentPayload map[string]any
	var uploadSessionCalls, fileAttachmentCalls, draftSendCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.TrimSpace(r.Header.Get("Authorization")) != "Bearer graph-test-token" {
			http.Error(w, "missing bearer", http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1.0/me/messages":
			writeGraphJSON(w, http.StatusCreated, map[string]any{"id": "draft-zero"})
		case r.Method == http.MethodPost && r.URL.Path == "/v1.0/me/messages/draft-zero/attachments":
			fileAttachmentCalls.Add(1)
			_ = json.Unmarshal(body, &zeroAttachmentPayload)
			writeGraphJSON(w, http.StatusCreated, map[string]any{"id": "att-zero"})
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/attachments/createUploadSession"):
			uploadSessionCalls.Add(1)
			http.Error(w, "createUploadSession must not be called for zero-byte attachment", http.StatusBadRequest)
		case r.Method == http.MethodPost && r.URL.Path == "/v1.0/me/messages/draft-zero/send":
			draftSendCalls.Add(1)
			w.WriteHeader(http.StatusAccepted)
		default:
			http.Error(w, "unexpected "+r.Method+" "+r.URL.Path, http.StatusNotFound)
		}
	}))
	defer srv.Close()
	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err := mgr.sendMailViaMicrosoftGraph(ctx, acc, graphSendParams{
		subject:  "zero byte attachment",
		textBody: "body",
		to:       []string{"friend@example.com"},
		// 强制进入通道 B（草稿 + 附件接口）
		rawMIME: bytes.Repeat([]byte("a"), graphSendMIMEMaxBytes+1),
		attachments: []graphOutgoingAttachment{{
			filename: "empty.txt",
		}},
	})
	if err != nil {
		t.Fatalf("sendMailViaMicrosoftGraph: %v", err)
	}
	if uploadSessionCalls.Load() != 0 {
		t.Fatalf("0 字节附件不应调用 createUploadSession，实际 %d 次", uploadSessionCalls.Load())
	}
	if fileAttachmentCalls.Load() != 1 || draftSendCalls.Load() != 1 {
		t.Fatalf("0 字节附件应通过 /attachments 创建并发送草稿: attach=%d send=%d", fileAttachmentCalls.Load(), draftSendCalls.Load())
	}
	if zeroAttachmentPayload["@odata.type"] != "#microsoft.graph.fileAttachment" || zeroAttachmentPayload["contentBytes"] != "" {
		t.Fatalf("fileAttachment 载荷异常: %+v", zeroAttachmentPayload)
	}
}

func TestGraphEphemeralExplicitTransportFailsWithoutIMAPFallbackAndReportsTotal(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	acc = setGraphPreferredTransport(t, st, acc, "graph")

	var mode atomic.Int32 // 0: 500 失败, 1: 成功并返回收件箱总数
	var inboxFolderCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.TrimSpace(r.Header.Get("Authorization")) != "Bearer graph-test-token" {
			http.Error(w, "missing bearer", http.StatusUnauthorized)
			return
		}
		if r.URL.Path == "/v1.0/me/mailFolders/inbox/messages" {
			if mode.Load() == 0 {
				http.Error(w, "graph down", http.StatusInternalServerError)
				return
			}
			writeGraphJSON(w, http.StatusOK, map[string]any{"value": []any{}})
			return
		}
		if r.URL.Path == "/v1.0/me/mailFolders/inbox" {
			if mode.Load() == 0 {
				http.Error(w, "graph down", http.StatusInternalServerError)
				return
			}
			inboxFolderCalls.Add(1)
			writeGraphJSON(w, http.StatusOK, map[string]any{"totalItemCount": 17, "unreadItemCount": 3})
			return
		}
		http.Error(w, "unexpected "+r.URL.Path, http.StatusNotFound)
	}))
	defer srv.Close()
	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	// 1. 显式 graph 探活失败必须返回 Graph 错误，不静默跌落 IMAP
	tc := mgr.TestConnection(context.Background(), TestConnectionInput{AccountID: acc.ID})
	if tc.Success || tc.TransportUsed != "graph_api" || !strings.Contains(tc.Error, "Microsoft Graph 连接失败") {
		t.Fatalf("显式 graph 探活失败应返回 Graph 错误: %+v", tc)
	}

	ticketID, err := mgr.storeOAuthTicket(&store.OAuthCredentials{
		Provider:     "microsoft",
		ClientID:     acc.OAuthClientID,
		Tenant:       "common",
		RefreshToken: "M.C5xx_graph_refresh",
		AccessToken:  "graph-test-token",
		Scope:        strings.Join(DefaultMicrosoftGraphScopes(true), " "),
		ExpiresAt:    time.Now().Add(30 * time.Minute).UTC(),
	}, acc.Email)
	if err != nil {
		t.Fatal(err)
	}
	inline := TestConnectionInput{
		Email:              acc.Email,
		Provider:           "outlook",
		IMAPHost:           "outlook.office365.com",
		IMAPPort:           993,
		AuthType:           store.AuthTypeOAuth2,
		OAuthTicket:        ticketID,
		OAuthClientID:      acc.OAuthClientID,
		OAuthProvider:      "microsoft",
		PreferredTransport: "graph",
		ProxyMode:          "direct",
	}

	// 2. 显式 graph 无痕快查失败必须返回 Graph 错误，不静默跌落 IMAP
	mode.Store(0)
	ephFail := mgr.PreviewEphemeralAccount(context.Background(), inline, 5)
	if ephFail.Success || ephFail.TransportUsed != "graph_api" || !strings.Contains(ephFail.Error, "Microsoft Graph 无痕快查失败") {
		t.Fatalf("显式 graph 无痕快查失败应返回 Graph 错误: %+v", ephFail)
	}

	// 3. 成功时应额外拉取收件箱 totalItemCount 作为 InboxTotal
	mode.Store(1)
	ephOK := mgr.PreviewEphemeralAccount(context.Background(), inline, 5)
	if !ephOK.Success || ephOK.TransportUsed != "graph_api" {
		t.Fatalf("显式 graph 无痕快查应成功: %+v", ephOK)
	}
	if ephOK.InboxTotal != 17 || inboxFolderCalls.Load() != 1 {
		t.Fatalf("InboxTotal 应取收件箱 totalItemCount=17，实际 %d (calls=%d)", ephOK.InboxTotal, inboxFolderCalls.Load())
	}
}
