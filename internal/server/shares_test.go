package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

type shareTestEnv struct {
	t      *testing.T
	srv    *Server
	st     *store.Store
	hub    *notify.Hub
	cfg    *config.Config
	acc    *store.Account
	cookie []*http.Cookie
}

func newShareTestEnv(t *testing.T) *shareTestEnv {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		Host:        "0.0.0.0",
		Port:        18921,
		DataDir:     dir,
		DisableKey:  true,
		RequireAuth: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "shares.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.SaveSettings(store.SystemSettings{AccessPIN: "123456", AllowLAN: true, IdleKeepaliveSec: 55}); err != nil {
		t.Fatal(err)
	}
	enabled := true
	catchall := "shop.test"
	acc, err := st.CreateAccount(store.AccountInput{
		Email:          "main@shop.test",
		Provider:       "custom",
		IMAPHost:       "imap.shop.test",
		IMAPPort:       993,
		Password:       "secret",
		Enabled:        &enabled,
		CatchallDomain: &catchall,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.CreateAccountIdentity(acc.ID, store.AccountIdentityInput{Email: "alias1@shop.test", DisplayName: "Alias One"}); err != nil {
		t.Fatal(err)
	}
	hub := notify.NewHub()
	srv := New(cfg, st, nil, hub)

	env := &shareTestEnv{t: t, srv: srv, st: st, hub: hub, cfg: cfg, acc: acc}
	// 登录管理员获取会话 Cookie
	login := env.do(http.MethodPost, "/api/lan-auth", `{"pin":"123456"}`, "127.0.0.1:41000", nil)
	if login.Code != http.StatusOK {
		t.Fatalf("管理员登录失败: %d %s", login.Code, login.Body.String())
	}
	env.cookie = login.Result().Cookies()
	if len(env.cookie) == 0 {
		t.Fatal("管理员登录未返回会话 Cookie")
	}
	return env
}

func (e *shareTestEnv) do(method, target, body, remote string, cookies []*http.Cookie) *httptest.ResponseRecorder {
	e.t.Helper()
	var reader *bytes.Reader
	if body != "" {
		reader = bytes.NewReader([]byte(body))
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, "https://mail.example.test"+target, reader)
	req.RemoteAddr = remote
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if len(cookies) > 0 {
		for _, c := range cookies {
			req.AddCookie(c)
		}
	}
	rec := httptest.NewRecorder()
	e.srv.Handler().ServeHTTP(rec, req)
	return rec
}

func (e *shareTestEnv) feed(token, query, remote string) (int, shareFeedResponse) {
	e.t.Helper()
	req := httptest.NewRequest(http.MethodGet, "https://mail.example.test/api/share/v1/feed"+query, nil)
	req.RemoteAddr = remote
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	e.srv.Handler().ServeHTTP(rec, req)
	var resp shareFeedResponse
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			e.t.Fatalf("解析 feed 响应失败: %v body=%s", err, rec.Body.String())
		}
	}
	return rec.Code, resp
}

func (e *shareTestEnv) createShareViaAPI(accountID int64, recipients []string, otpOnly bool, ttl int, remote string) (int, map[string]any) {
	e.t.Helper()
	payload, _ := json.Marshal(map[string]any{
		"account_id":         accountID,
		"label":              "test share",
		"allowed_recipients": recipients,
		"otp_only":           otpOnly,
		"ttl_seconds":        ttl,
	})
	rec := e.do(http.MethodPost, "/api/shares", string(payload), remote, e.cookie)
	var out map[string]any
	if rec.Code == http.StatusCreated {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			e.t.Fatalf("解析创建分享响应失败: %v body=%s", err, rec.Body.String())
		}
	}
	return rec.Code, out
}

func TestSharePublicPageAndFeedExemptFromAuth(t *testing.T) {
	env := newShareTestEnv(t)
	share, rawToken, err := env.st.CreateAccountShare(env.acc.ID, "public", []string{"alias1@shop.test"}, true, 3600)
	if err != nil {
		t.Fatal(err)
	}
	if !store.IsValidShareToken(rawToken) || len(rawToken) != 68 || share.TokenPrefix != rawToken[:10]+"..." {
		t.Fatalf("令牌格式/脱敏前缀异常: token=%q prefix=%q", rawToken, share.TokenPrefix)
	}

	// 1. 外部访客无 Cookie 访问 GET /s 应 200，且 CSP 精确哈希与内联脚本一致
	pageRec := env.do(http.MethodGet, "/s", "", "203.0.113.10:50001", nil)
	if pageRec.Code != http.StatusOK {
		t.Fatalf("GET /s 期望 200，实际 %d: %s", pageRec.Code, pageRec.Body.String())
	}
	csp := pageRec.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "default-src 'none'") || !strings.Contains(csp, "img-src data:") || !strings.Contains(csp, "connect-src 'self'") {
		t.Fatalf("CSP 头不符合要求: %q", csp)
	}
	if pageRec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("Referrer-Policy 期望 no-referrer，实际 %q", pageRec.Header().Get("Referrer-Policy"))
	}
	if pageRec.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatalf("X-Frame-Options 期望 DENY，实际 %q", pageRec.Header().Get("X-Frame-Options"))
	}
	if !strings.Contains(pageRec.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("Cache-Control 缺少 no-store: %q", pageRec.Header().Get("Cache-Control"))
	}
	pageBody := pageRec.Body.String()
	scriptMatch := regexp.MustCompile(`(?s)<script>(.*?)</script>`).FindStringSubmatch(pageBody)
	if len(scriptMatch) != 2 {
		t.Fatalf("未在分享单页中找到内联脚本")
	}
	sum := sha256.Sum256([]byte(scriptMatch[1]))
	expectedHash := base64.StdEncoding.EncodeToString(sum[:])
	if !strings.Contains(csp, "script-src 'sha256-"+expectedHash+"'") {
		t.Fatalf("CSP 脚本哈希与页面实际内联脚本不一致: csp=%q expected=sha256-%s", csp, expectedHash)
	}
	if strings.Contains(pageBody, "innerHTML") {
		t.Fatalf("分享单页脚本不得使用 innerHTML 绑定邮件内容")
	}
	if len(pageBody) < 4096 || len(pageBody) > 8192 {
		t.Fatalf("分享单页体积期望约 5~7KB，实际 %d 字节", len(pageBody))
	}

	// 2. GET /s/{token} 303 洗白 token 到 Fragment
	redir := env.do(http.MethodGet, "/s/mhs_"+strings.ToUpper(rawToken[len("mhs_"):]), "", "203.0.113.10:50002", nil)
	if redir.Code != http.StatusSeeOther {
		t.Fatalf("GET /s/{token} 期望 303，实际 %d", redir.Code)
	}
	if got := redir.Header().Get("Location"); got != "/s#"+strings.ToLower(rawToken) {
		t.Fatalf("Location 期望 /s#<lowercase token>，实际 %q", got)
	}
	if redir.Header().Get("Referrer-Policy") != "no-referrer" || !strings.Contains(redir.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("重定向缺少防泄漏响应头: rp=%q cc=%q", redir.Header().Get("Referrer-Policy"), redir.Header().Get("Cache-Control"))
	}
	if bad := env.do(http.MethodGet, "/s/not-a-token", "", "203.0.113.10:50003", nil); bad.Code != http.StatusNotFound {
		t.Fatalf("非法分享令牌应返回 404，实际 %d", bad.Code)
	}

	// 3. 携带 Bearer 的外部访客可直接拉取只读 feed
	code, feedResp := env.feed(rawToken, "?after_id=0&wait_sec=0", "203.0.113.10:50004")
	if code != http.StatusOK {
		t.Fatalf("公开 feed 期望 200，实际 %d", code)
	}
	if feedResp.Count != 0 || feedResp.Messages == nil {
		t.Fatalf("空账号 feed 期望空列表，实际 %+v", feedResp)
	}

	// 4. URL Query ?token= 无 Authorization 头必须 401
	queryOnly := env.do(http.MethodGet, "/api/share/v1/feed?token="+rawToken, "", "203.0.113.11:50005", nil)
	if queryOnly.Code != http.StatusUnauthorized {
		t.Fatalf("Query ?token= 未带 Authorization 必须 401，实际 %d", queryOnly.Code)
	}
}

func TestShareTripleWatermarkBlocksHistoryBackfill(t *testing.T) {
	env := newShareTestEnv(t)
	share, rawToken, err := env.st.CreateAccountShare(env.acc.ID, "watermark", []string{"alias1@shop.test"}, true, 3600)
	if err != nil {
		t.Fatal(err)
	}

	// 模拟后台历史回填：id > min_message_id、created_at 为当前时刻，但原始 received_at 为 2 天前
	oldID, _, err := env.st.SaveMessage(store.MessageInsert{
		AccountID:   env.acc.ID,
		UID:         101,
		Subject:     "old backfilled history OTP",
		FromAddress: "noreply@old.example",
		ToAddress:   "alias1@shop.test",
		ReceivedAt:  time.Now().Add(-48 * time.Hour),
		TextBody:    "old body secret",
		OTPCode:     "111111",
	})
	if err != nil {
		t.Fatal(err)
	}
	maxID, _ := env.st.MaxMessageID()
	if oldID <= 0 || oldID <= share.MinMessageID || maxID != oldID {
		t.Fatalf("历史回填模拟邮件 ID 异常: oldID=%d maxID=%d min=%d", oldID, maxID, share.MinMessageID)
	}
	code, resp := env.feed(rawToken, "?after_id=0&wait_sec=0", "203.0.113.20:51001")
	if code != http.StatusOK || len(resp.Messages) != 0 {
		t.Fatalf("三重水位必须 100%% 拦截 received_at 远早于分享创建时间的后台历史回填邮件，实际 code=%d msgs=%+v", code, resp.Messages)
	}

	// 再插入一封 received_at 为当前时刻的新邮件，应正常返回
	newID, _, err := env.st.SaveMessage(store.MessageInsert{
		AccountID:   env.acc.ID,
		UID:         102,
		Subject:     "fresh OTP mail",
		FromName:    "Shop",
		FromAddress: "noreply@shop.test",
		ToAddress:   "alias1@shop.test",
		ReceivedAt:  time.Now().Add(2 * time.Second),
		TextBody:    "secret body should be stripped in otp_only",
		Snippet:     "secret snippet",
		OTPCode:     "654321",
		VerifyURL:   "https://shop.test/verify?c=654321",
	})
	if err != nil {
		t.Fatal(err)
	}
	code, resp = env.feed(rawToken, "?after_id=0&wait_sec=0", "203.0.113.21:51002")
	if code != http.StatusOK || len(resp.Messages) != 1 {
		t.Fatalf("新邮件应正常返回 1 封，实际 code=%d resp=%+v", code, resp)
	}
	msg := resp.Messages[0]
	if msg.ID != newID || msg.OTPCode != "654321" || msg.VerifyURL != "https://shop.test/verify?c=654321" {
		t.Fatalf("返回邮件字段异常: %+v", msg)
	}
	if msg.TextBody != "" || msg.Snippet != "" {
		t.Fatalf("otp_only 模式必须剥离正文与摘要: %+v", msg)
	}
	// 增量 after_id 应只返回更新的邮件
	code, resp = env.feed(rawToken, "?after_id="+jsonNumber(newID)+"&wait_sec=0", "203.0.113.22:51003")
	if code != http.StatusOK || len(resp.Messages) != 0 {
		t.Fatalf("after_id 之后的增量应返回 0 封，实际 code=%d msgs=%+v", code, resp.Messages)
	}
}

func TestShareRecipientStrictSubsetAndPlainTextOnly(t *testing.T) {
	env := newShareTestEnv(t)
	_, rawToken, err := env.st.CreateAccountShare(env.acc.ID, "recipient-subset", []string{"alias1@shop.test"}, false, 3600)
	if err != nil {
		t.Fatal(err)
	}
	// ① 仅授权收件人，允许放行（仅 HTML 正文必须被裁剪为纯文本）
	allowedID, _, err := env.st.SaveMessage(store.MessageInsert{
		AccountID:   env.acc.ID,
		UID:         201,
		Subject:     "allowed single recipient",
		FromAddress: "noreply@shop.test",
		ToAddress:   "alias1@shop.test",
		ReceivedAt:  time.Now().Add(time.Second),
		HTMLBody:    `<div>Hello <b>plain</b> world</div><script>alert(1)</script><img src="https://evil.example/pixel.png">`,
		OTPCode:     "222333",
		VerifyURL:   "javascript:alert(1)",
	})
	if err != nil {
		t.Fatal(err)
	}
	// ② 跨收件人合发，100% 拦截
	if _, _, err := env.st.SaveMessage(store.MessageInsert{
		AccountID:   env.acc.ID,
		UID:         202,
		Subject:     "compound recipients leak",
		FromAddress: "noreply@shop.test",
		ToAddress:   "boss@shop.test, alias1@shop.test",
		CcAddress:   "alias1@shop.test",
		ReceivedAt:  time.Now().Add(time.Second),
		TextBody:    "leak",
		OTPCode:     "333444",
	}); err != nil {
		t.Fatal(err)
	}
	// ③ Bcc 空头无受信 Delivered-To，100% 拦截（严禁默认回退主账号放行）
	if _, _, err := env.st.SaveMessage(store.MessageInsert{
		AccountID:   env.acc.ID,
		UID:         203,
		Subject:     "empty recipient leak",
		FromAddress: "noreply@shop.test",
		ToAddress:   "",
		DeliveredTo: "",
		ReceivedAt:  time.Now().Add(time.Second),
		TextBody:    "leak empty",
		OTPCode:     "444555",
	}); err != nil {
		t.Fatal(err)
	}

	code, resp := env.feed(rawToken, "?after_id=0&wait_sec=0", "203.0.113.30:52001")
	if code != http.StatusOK {
		t.Fatalf("feed 期望 200，实际 %d", code)
	}
	if len(resp.Messages) != 1 || resp.Messages[0].ID != allowedID {
		t.Fatalf("严格子集应仅放行 1 封授权收件人邮件，实际 %+v", resp.Messages)
	}
	got := resp.Messages[0]
	if !strings.Contains(got.TextBody, "Hello plain world") || strings.Contains(got.TextBody, "<img") || strings.Contains(got.TextBody, "alert") || strings.Contains(got.TextBody, "evil.example") {
		t.Fatalf("HTML 仅应裁剪为纯文本且无脚本/外链残留: %q", got.TextBody)
	}
	if got.VerifyURL != "" {
		t.Fatalf("非 http/https 验证链接必须被安全协议过滤，实际 %q", got.VerifyURL)
	}

	// 直接单测 MatchesShareRecipientSubset 的畸形头校验
	allowed := map[string]struct{}{"alias1@shop.test": {}}
	if store.MatchesShareRecipientSubset("", "bad malformed <<", "", allowed) {
		t.Fatal("畸形收件人头字段必须返回 false")
	}
	if store.MatchesShareRecipientSubset("", "", "", allowed) {
		t.Fatal("全空收件人必须返回 false")
	}
}

func TestShareCompiledManagementRevokeExpireAndRateLimitIsolation(t *testing.T) {
	env := newShareTestEnv(t)

	// 非管理员访问管理接口必须 401
	if rec := env.do(http.MethodGet, "/api/shares", "", "203.0.113.40:53001", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("未授权 GET /api/shares 期望 401，实际 %d", rec.Code)
	}

	// 创建分享（管理员 Cookie）
	createCode, created := env.createShareViaAPI(env.acc.ID, []string{"alias1@shop.test"}, true, 3600, "127.0.0.1:53002")
	if createCode != http.StatusCreated {
		t.Fatalf("POST /api/shares 期望 201，实际 %d: %v", createCode, created)
	}
	rawToken, _ := created["token"].(string)
	sharePath, _ := created["share_path"].(string)
	if !store.IsValidShareToken(rawToken) || sharePath != "/s#"+rawToken {
		t.Fatalf("创建分享返回异常: token=%q path=%q", rawToken, sharePath)
	}
	shareObj, _ := created["share"].(map[string]any)
	shareID := int64(shareObj["id"].(float64))

	// 列表不得返回 token_hash 或明文 token
	listRec := env.do(http.MethodGet, "/api/shares?account_id="+jsonNumber(env.acc.ID), "", "127.0.0.1:53003", env.cookie)
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /api/shares 期望 200，实际 %d", listRec.Code)
	}
	listBody := listRec.Body.String()
	if strings.Contains(listBody, "token_hash") || strings.Contains(listBody, rawToken) {
		t.Fatalf("分享列表不得泄漏 token_hash 或明文令牌: %s", listBody)
	}

	// 生效中可访问
	if code, _ := env.feed(rawToken, "?after_id=0&wait_sec=0", "203.0.113.41:53004"); code != http.StatusOK {
		t.Fatalf("生效中分享应可访问，实际 %d", code)
	}
	// 吊销后立即 401
	revokeRec := env.do(http.MethodPost, "/api/shares/"+jsonNumber(shareID)+"/revoke", "", "127.0.0.1:53005", env.cookie)
	if revokeRec.Code != http.StatusOK {
		t.Fatalf("POST /api/shares/{id}/revoke 期望 200，实际 %d: %s", revokeRec.Code, revokeRec.Body.String())
	}
	if code, _ := env.feed(rawToken, "?after_id=0&wait_sec=0", "203.0.113.42:53006"); code != http.StatusUnauthorized {
		t.Fatalf("吊销后应立即 401，实际 %d", code)
	}
	// 删除记录
	delRec := env.do(http.MethodDelete, "/api/shares/"+jsonNumber(shareID), "", "127.0.0.1:53007", env.cookie)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE /api/shares/{id} 期望 200，实际 %d: %s", delRec.Code, delRec.Body.String())
	}

	// 过期后立即 401
	expiredShare, expiredToken, err := env.st.CreateAccountShare(env.acc.ID, "short ttl", []string{"alias1@shop.test"}, true, 1)
	if err != nil {
		t.Fatal(err)
	}
	if code, _ := env.feed(expiredToken, "?after_id=0&wait_sec=0", "203.0.113.43:53008"); code != http.StatusOK {
		t.Fatalf("过期前应可访问，实际 %d", code)
	}
	time.Sleep(1150 * time.Millisecond)
	if code, _ := env.feed(expiredToken, "?after_id=0&wait_sec=0", "203.0.113.44:53009"); code != http.StatusUnauthorized {
		t.Fatalf("过期后应立即 401，实际 %d", code)
	}
	_ = env.do(http.MethodDelete, "/api/shares/"+jsonNumber(expiredShare.ID), "", "127.0.0.1:53010", env.cookie)

	// 独立分享限流器触发 429，绝不污染主站 authFails，且主站 PIN 登录仍正常
	poisonIP := "198.51.100.77:54000"
	got429 := false
	for i := 0; i < 16; i++ {
		code, _ := env.feed("mhs_"+strings.Repeat("0", 64), "?after_id=0&wait_sec=0", poisonIP)
		if code == http.StatusTooManyRequests {
			got429 = true
			break
		}
		if code != http.StatusUnauthorized {
			t.Fatalf("高频非法请求应返回 401/429，实际 %d", code)
		}
	}
	if !got429 {
		t.Fatal("高频错误请求未触发独立 shareLimiter 429")
	}
	env.srv.authMu.Lock()
	_, poisoned := env.srv.authFails["198.51.100.77"]
	env.srv.authMu.Unlock()
	if poisoned {
		t.Fatal("分享限流器污染了主站登录锁表 authFails")
	}
	loginRec := env.do(http.MethodPost, "/api/lan-auth", `{"pin":"123456"}`, "198.51.100.88:54001", nil)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("分享接口 429 后主站 /api/lan-auth 必须仍可正常登录，实际 %d: %s", loginRec.Code, loginRec.Body.String())
	}
}

func TestShareLongPollSemaphoreCapsAtThree(t *testing.T) {
	env := newShareTestEnv(t)
	_, token, err := env.st.CreateAccountShare(env.acc.ID, "long-poll", []string{"alias1@shop.test"}, true, 3600)
	if err != nil {
		t.Fatal(err)
	}
	// 占满 3 个长轮询槽位后，第 4 个请求应不阻塞直接返回空列表与建议轮询间隔
	for i := 0; i < 3; i++ {
		if !env.srv.sharePollSem.TryAcquire(1) {
			t.Fatalf("第 %d 个长轮询槽位应可获取", i+1)
		}
	}
	start := time.Now()
	code, resp := env.feed(token, "?after_id=0&wait_sec=10", "203.0.113.50:55001")
	if code != http.StatusOK || resp.Count != 0 || resp.SuggestedPollSec <= 0 {
		t.Fatalf("槽位满时应立即返回空列表与建议轮询间隔，实际 code=%d resp=%+v", code, resp)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatalf("槽位满时不得阻塞等待，实际耗时 %v", time.Since(start))
	}
	for i := 0; i < 3; i++ {
		env.srv.sharePollSem.Release(1)
	}
}
