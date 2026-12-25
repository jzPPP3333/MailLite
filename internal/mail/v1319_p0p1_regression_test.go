package mail

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/emersion/go-msgauth/dkim"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestHTMLSanitizeFormShellUnwrapNoPanicAndSanitizesChildren(t *testing.T) {
	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 901},
		HTMLBody: `<html><body><form action="https://evil.example/post">` +
			`<script>alert(1)</script>` +
			`<img src="https://track.example/open.gif" width="1" height="1">` +
			`<p>Keep this paragraph</p>` +
			`<form><span title="inner">nested</span></form>` +
			`</form></body></html>`,
	}
	got, stats := BuildSafeHTMLWithPolicy(detail, SafeHTMLOptions{Mode: RemoteImageSmart})
	if strings.Contains(got, "<form") {
		t.Fatalf("form shell should be removed: %s", got)
	}
	if strings.Contains(strings.ToLower(got), "<script") {
		t.Fatalf("script inside form must be sanitized: %s", got)
	}
	if !strings.Contains(got, "Keep this paragraph") || !strings.Contains(got, "nested") {
		t.Fatalf("children promoted from form must be preserved: %s", got)
	}
	if strings.Contains(got, "track.example") || strings.Contains(got, "evil.example") {
		t.Fatalf("form children must not bypass sanitization: %s", got)
	}
	if stats.TrackersBlocked < 1 {
		t.Fatalf("tracking pixel inside form should be counted as blocked: %+v", stats)
	}
}

func TestHTMLSanitizeTrackingPixelSrcsetOnlyBlocked(t *testing.T) {
	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 902},
		HTMLBody: `<img srcset="https://track.example/px.gif 1x, https://track.example/px2.gif 2x" width="1" height="1">` +
			`<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" srcset="https://track.example/px3.gif 1x" width="1" height="1">`,
	}
	got, stats := BuildSafeHTMLWithPolicy(detail, SafeHTMLOptions{Mode: RemoteImageSmart})
	if strings.Contains(got, "track.example") {
		t.Fatalf("srcset-only tracking pixel must be cleared: %s", got)
	}
	if stats.TrackersBlocked < 2 {
		t.Fatalf("expected both srcset tracking pixels blocked, got stats=%+v", stats)
	}
}

func TestGraphDeltaResyncDetectionIgnores2xxEmailBody(t *testing.T) {
	if isGraphDeltaResyncRequired([]byte(`{"value":[{"subject":"syncStateNotFound","bodyPreview":"resync required sync state not found"}]}`)) {
		t.Fatal("2xx 正常邮件载荷不应触发 delta 重置")
	}
	if !isGraphDeltaResyncRequired([]byte(`{"error":{"code":"SyncStateNotFound","message":"Resync required"}}`)) {
		t.Fatal("OData error.code SyncStateNotFound 应触发 delta 重置")
	}
	if isGraphDeltaResyncRequired([]byte(`{"error":{"code":"InvalidAuthenticationToken","message":"token expired"}}`)) {
		t.Fatal("无关 OAuth 错误不应触发 delta 重置")
	}
	if got := graphExtractDeltaToken("https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?%24DELTATOKEN=Mi4xMjM"); got != "Mi4xMjM" {
		t.Fatalf("deltaToken 提取应大小写不敏感，got %q", got)
	}
}

func TestGraphDeltaSyncPoisonSubjectDoesNotLoopOrFail(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	hub := notify.NewHub()
	wk := newAccountWorker(acc.ID, st, hub, mgr.attachmentsDir, nil)
	wk.manager = mgr

	var (
		mu            sync.Mutex
		deltaRequests int
		sawTok1       bool
		sawTok2       bool
	)
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/me/mailFolders/inbox/messages/delta") {
			http.Error(w, "unexpected path "+r.URL.Path, http.StatusNotFound)
			return
		}
		mu.Lock()
		deltaRequests++
		token := r.URL.Query().Get("$deltatoken")
		if token == "tok1" {
			sawTok1 = true
		}
		if token == "tok2" {
			sawTok2 = true
		}
		mu.Unlock()
		switch token {
		case "tok1", "tok2":
			writeGraphJSON(w, 200, map[string]any{
				"value":            []any{},
				"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=tok2",
			})
		default:
			writeGraphJSON(w, 200, map[string]any{
				"value": []any{
					map[string]any{
						"id":                "remote-poison",
						"internetMessageId": "<poison@example.com>",
						"subject":           "syncStateNotFound resync required",
						"from":              map[string]any{"emailAddress": map[string]any{"name": "Poison", "address": "poison@example.com"}},
						"toRecipients":      []any{map[string]any{"emailAddress": map[string]any{"address": "graph.user@outlook.com"}}},
						"receivedDateTime":  "2026-12-20T10:00:00Z",
						"isRead":            false,
						"hasAttachments":    false,
						"body":              map[string]any{"contentType": "text", "content": "sync state not found resync required"},
					},
				},
				"@odata.deltaLink": srv.URL + "/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=tok1",
			})
		}
	}))
	defer srv.Close()
	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := wk.syncGraphFolder(ctx, acc, graphSyncFolderSpecs[0]); err != nil {
		t.Fatalf("含毒丸文本的正常邮件不应导致同步失败: %v", err)
	}
	// 第二次同步应直接使用 tok1 游标，而不是重新全量拉取
	if _, err := wk.syncGraphFolder(ctx, acc, graphSyncFolderSpecs[0]); err != nil {
		t.Fatalf("二次同步失败: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if deltaRequests != 2 || !sawTok1 || sawTok2 {
		t.Fatalf("delta 同步不应循环重拉: requests=%d sawTok1=%v sawTok2=%v", deltaRequests, sawTok1, sawTok2)
	}
}

func TestGraphFetchAttachmentsBatchReturnsErrorOnRetryableSubStatus(t *testing.T) {
	st, mgr, _ := setupMailOAuthTestEnv(t)
	acc := newGraphTestAccount(t, st)
	var status atomic.Int32
	status.Store(http.StatusTooManyRequests)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1.0/$batch" {
			http.Error(w, "unexpected "+r.URL.Path, http.StatusNotFound)
			return
		}
		writeGraphJSON(w, http.StatusOK, map[string]any{
			"responses": []any{
				map[string]any{"id": "0", "status": status.Load(), "body": map[string]any{"error": map[string]any{"code": "TooManyRequests"}}},
			},
		})
	}))
	defer srv.Close()
	origBase := graphAPIBaseURL
	graphAPIBaseURL = srv.URL
	defer func() { graphAPIBaseURL = origBase }()

	gc, err := mgr.newGraphClientWithToken(acc, "graph-test-token")
	if err != nil {
		t.Fatal(err)
	}
	wk := newAccountWorker(acc.ID, st, notify.NewHub(), mgr.attachmentsDir, nil)
	if _, err := wk.fetchGraphAttachmentsBatch(context.Background(), gc, []string{"msg-1"}); err == nil {
		t.Fatal("$batch 子请求 429 必须返回错误以阻止 delta 游标推进")
	}
	status.Store(http.StatusNotFound)
	got, err := wk.fetchGraphAttachmentsBatch(context.Background(), gc, []string{"msg-1"})
	if err != nil {
		t.Fatalf("子请求 404 应允许跳过而非报错: %v", err)
	}
	if len(got) != 0 {
		t.Fatalf("404 附件不应写入结果: %+v", got)
	}
}

func TestGraphMIMERenderIncludesBccOnlyForGraphCopy(t *testing.T) {
	base := outgoingMIMEOptions{
		fromName:  "Sender",
		fromEmail: "sender@example.com",
		to:        []*mail.Address{{Address: "to@example.com"}},
		cc:        []*mail.Address{{Address: "cc@example.com"}},
		bcc:       []*mail.Address{{Address: "secret-bcc@example.com"}},
		subject:   "bcc test",
		textBody:  "hello",
		date:      time.Now(),
	}
	smtpRaw, err := renderOutgoingMIME(base)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.ToLower(string(smtpRaw)), "secret-bcc@example.com") {
		t.Fatal("SMTP 默认路径不得输出 Bcc 收件人")
	}
	graphOpts := base
	graphOpts.includeBcc = true
	graphRaw, err := renderOutgoingMIME(graphOpts)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.ToLower(string(graphRaw)), "secret-bcc@example.com") ||
		!strings.Contains(string(graphRaw), "Bcc:") {
		t.Fatalf("Graph MIME 提交副本必须包含 Bcc 头: %s", string(graphRaw))
	}
}

func TestMicrosoftGraphScopeShortNamesAndRefreshCandidates(t *testing.T) {
	if !isMicrosoftGraphScoped("Mail.ReadWrite openid profile") {
		t.Fatal("短 scope 名称 Mail.ReadWrite 应识别为 Graph 授权")
	}
	if !isMicrosoftGraphScoped("Mail.Send offline_access") {
		t.Fatal("短 scope 名称 Mail.Send 应识别为 Graph 授权")
	}
	if isMicrosoftGraphScoped("https://outlook.office.com/IMAP.AccessAsUser.All offline_access") {
		t.Fatal("纯 Outlook IMAP scope 不应误判为 Graph")
	}
	cands := buildMicrosoftGraphRefreshScopeCandidates("https://outlook.office.com/IMAP.AccessAsUser.All offline_access")
	if len(cands) == 0 {
		t.Fatal("候选 scope 列表不应为空")
	}
	for _, c := range cands {
		if strings.Contains(c, "IMAP.AccessAsUser") {
			t.Fatalf("Graph 刷新候选不得夹带 Outlook IMAP 范围: %q", c)
		}
	}
	if !strings.Contains(cands[0], ScopeMicrosoftGraphMailReadWrite) {
		t.Fatalf("首个候选应包含 Graph 邮件范围: %q", cands[0])
	}
	readOnly := buildMicrosoftGraphRefreshScopeCandidates("Mail.ReadWrite openid")
	if readOnly[0] != "Mail.ReadWrite openid" {
		t.Fatalf("既有 Graph 短 scope 应优先沿用，got %q", readOnly[0])
	}
	foundNoSend := false
	for _, c := range readOnly {
		if c != "" && !strings.Contains(c, "Mail.Send") && strings.Contains(c, ScopeMicrosoftGraphMailReadWrite) {
			foundNoSend = true
		}
	}
	if !foundNoSend {
		t.Fatalf("候选列表应包含无 Mail.Send 的降级范围: %v", readOnly)
	}
}

func TestAccountHasExternalSMTPConfig(t *testing.T) {
	official := &store.Account{SMTPHost: "smtp.office365.com"}
	if accountHasExternalSMTPConfig(official) {
		t.Fatal("微软官方 SMTP 端点不应视为外部 SMTP")
	}
	if accountHasExternalSMTPConfig(&store.Account{}) {
		t.Fatal("未配置 SMTPHost 的账号不应视为外部 SMTP")
	}
	thirdParty := &store.Account{SMTPHost: "smtp.custom-mail.example"}
	if !accountHasExternalSMTPConfig(thirdParty) {
		t.Fatal("第三方 SMTPHost 必须视为外部 SMTP，禁止被 Graph 绕过")
	}
	dedicatedPwd := &store.Account{SMTPHost: "smtp.office365.com", EncryptedSMTPPassword: "cipher"}
	if !accountHasExternalSMTPConfig(dedicatedPwd) {
		t.Fatal("配置了独立 SMTP 密码时必须视为外部 SMTP")
	}
}

func TestGoogleRefreshWithEmptyStoredScopeOmitsScopeParam(t *testing.T) {
	if config.IsLite {
		t.Skip("Lite 版不涉及 Google OAuth2 刷新")
	}
	st, mgr, _ := setupMailOAuthTestEnv(t)
	var lastForm string
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		mu.Lock()
		lastForm = r.Form.Encode()
		mu.Unlock()
		if strings.TrimSpace(r.FormValue("scope")) != "" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "invalid_scope", "error_description": "Scope mismatch"})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"token_type":    "Bearer",
			"access_token":  "ya29.imported-refreshed",
			"expires_in":    3600,
			"refresh_token": "1//0g-imported-rotated",
		})
	}))
	defer srv.Close()
	restore := SetGoogleOAuthBaseURLForTest(srv.URL)
	defer restore()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "imported@gmail.com",
		Provider:          "gmail",
		IMAPHost:          "imap.gmail.com",
		IMAPPort:          993,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "google",
		OAuthClientID:     "1234.apps.googleusercontent.com",
		OAuthClientSecret: "GOCSPX-imported-secret",
		OAuthRefreshToken: "1//0g-imported-original",
		OAuthAccessToken:  "ya29.stale",
		OAuthScope:        "",
		OAuthExpiresAt:    time.Now().Add(20 * time.Second).UTC().Format(time.RFC3339),
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	tok, _, err := mgr.GetValidOAuthAccessToken(context.Background(), acc, false)
	if err != nil {
		t.Fatalf("未记录 scope 的导入令牌刷新不应因 invalid_scope 失败: %v", err)
	}
	if tok != "ya29.imported-refreshed" {
		t.Fatalf("刷新得到的 access_token 异常: %q", tok)
	}
	mu.Lock()
	form := lastForm
	mu.Unlock()
	if strings.Contains(form, "scope=") {
		t.Fatalf("cred.Scope 为空时刷新请求不得注入 scope 参数: %s", form)
	}
	if !strings.Contains(form, "client_secret=") {
		t.Fatalf("刷新请求仍应携带 client_secret: %s", form)
	}
}

func TestDKIMHeaderDAndUnsubscribeHeaderCoverage(t *testing.T) {
	onlyHeaderD := "mx.example.net; dkim=pass header.d=brand.co.uk header.s=sel"
	if got := ExtractTrustedDKIMStatus([]string{onlyHeaderD}, nil, "news@brand.co.uk"); got != "pass" {
		t.Fatalf("仅回传 header.d 的合法邮件应判定 pass，got %q", got)
	}
	if got := ExtractTrustedDKIMStatus([]string{onlyHeaderD}, nil, "news@other-brand.co.uk"); got != "fail" {
		t.Fatalf("header.d 与发件域不对齐应判定 fail，got %q", got)
	}
	// 对齐的 header.i 不得掩盖不对齐的 header.d
	spoofed := "mx.example.net; dkim=pass header.d=evil.xyz header.i=@brand.co.uk"
	if got := ExtractTrustedDKIMStatus([]string{spoofed}, nil, "news@brand.co.uk"); got != "fail" {
		t.Fatalf("header.d 不对齐时不得因 header.i 对齐而通过，got %q", got)
	}
	// 仅传 FromAddress 时，自签退订域不能作为对齐候选
	selfSigned := "mx.example.net; dkim=pass header.d=spam-tracker.xyz"
	if got := ExtractTrustedDKIMStatus([]string{selfSigned}, nil, "security@bank.com"); got != "fail" {
		t.Fatalf("自签退订域不得通过退出门控，got %q", got)
	}

	privKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pubDER, err := x509.MarshalPKIXPublicKey(&privKey.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	txtRecord := "v=DKIM1; k=rsa; p=" + base64.StdEncoding.EncodeToString(pubDER)
	origTXT := DKIMLookupTXT
	DKIMLookupTXT = func(domain string) ([]string, error) {
		if strings.EqualFold(domain, "sel1._domainkey.brand.co.uk") {
			return []string{txtRecord}, nil
		}
		return nil, net.UnknownNetworkError("not found")
	}
	defer func() { DKIMLookupTXT = origTXT }()

	// 中继注入未签名退订头：DKIM 仅覆盖 From/To/Subject，未覆盖 List-Unsubscribe
	raw := "From: News <news@brand.co.uk>\r\n" +
		"To: user@shop.test\r\n" +
		"Subject: Hello\r\n" +
		"List-Unsubscribe: <https://evil.example/unsub>\r\n" +
		"List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n" +
		"\r\n" +
		"Hello subscriber!\r\n"
	var signedBuf bytes.Buffer
	if err := dkim.Sign(&signedBuf, strings.NewReader(raw), &dkim.SignOptions{
		Domain:     "brand.co.uk",
		Selector:   "sel1",
		Signer:     privKey,
		HeaderKeys: []string{"From", "To", "Subject"},
	}); err != nil {
		t.Fatal(err)
	}
	if got := ExtractTrustedDKIMStatus(nil, signedBuf.Bytes(), "news@brand.co.uk"); got == "pass" {
		t.Fatal("h= 未覆盖 List-Unsubscribe 的签名不得为退订头背书")
	}

	var coveredBuf bytes.Buffer
	if err := dkim.Sign(&coveredBuf, strings.NewReader(raw), &dkim.SignOptions{
		Domain:   "brand.co.uk",
		Selector: "sel1",
		Signer:   privKey,
	}); err != nil {
		t.Fatal(err)
	}
	if got := ExtractTrustedDKIMStatus(nil, coveredBuf.Bytes(), "news@brand.co.uk"); got != "pass" {
		t.Fatalf("h= 覆盖 List-Unsubscribe 且验签通过应判定 pass，got %q", got)
	}
}
