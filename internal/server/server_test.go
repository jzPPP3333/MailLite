package server

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestServerBatchAccountsAndSafeHTMLAPI(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18888,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. 测试批量导入 Gmail + QQ + 163 账号（自动推断预设且密码全程不回显）
	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "main@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "abcd efgh ijkl mnop",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         55,
		Subject:     "Security code",
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "main@gmail.com",
		ReceivedAt:  time.Now(),
		HTMLBody:    `<p>Your code is <b>771239</b></p><script>window.evil=1</script>`,
		TextBody:    "Your code is 771239",
		OTPCode:     "771239",
	})
	if err != nil {
		t.Fatalf("SaveMessage 失败: %v", err)
	}

	// 2. 验证账号列表 API 脱敏
	respAcc, err := http.Get(ts.URL + "/api/accounts")
	if err != nil || respAcc.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/accounts 失败: %v", err)
	}
	var rawAcc bytes.Buffer
	_, _ = rawAcc.ReadFrom(respAcc.Body)
	_ = respAcc.Body.Close()
	if strings.Contains(rawAcc.String(), "abcdefghijklmnop") {
		t.Fatalf("严重安全漏洞：/api/accounts 响应泄漏了明文密码！")
	}

	// 3. 验证安全 HTML 渲染端点 CSP 头与脚本剥离
	respHTML, err := http.Get(ts.URL + "/api/messages/" + jsonNumber(msgID) + "/html")
	if err != nil || respHTML.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/messages/{id}/html 失败: %v", err)
	}
	csp := respHTML.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "default-src 'none'") {
		t.Fatalf("缺少严格的 CSP 隔离响应头: %q", csp)
	}
	var htmlBuf bytes.Buffer
	_, _ = htmlBuf.ReadFrom(respHTML.Body)
	_ = respHTML.Body.Close()
	if strings.Contains(htmlBuf.String(), "<script") {
		t.Fatalf("安全 HTML 端点未剥离 <script>")
	}

	// 验证 ?theme=dark 参数返回夜间适配邮件 HTML
	respDarkHTML, err := http.Get(ts.URL + "/api/messages/" + jsonNumber(msgID) + "/html?theme=dark")
	if err != nil || respDarkHTML.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/messages/{id}/html?theme=dark 失败: %v", err)
	}
	var darkBuf bytes.Buffer
	_, _ = darkBuf.ReadFrom(respDarkHTML.Body)
	_ = respDarkHTML.Body.Close()
	if !strings.Contains(darkBuf.String(), "mh-mail-canvas") {
		t.Fatalf("theme=dark 端点未注入暗色画布样式")
	}

	// 4. 验证行解析器支持多种批量导入分隔符
	e1, p1 := parseBatchLine("sub01@gmail.com----abcd efgh ijkl mnop")
	if e1 != "sub01@gmail.com" || p1 != "abcd efgh ijkl mnop" {
		t.Fatalf("parseBatchLine(----) 异常: %q / %q", e1, p1)
	}
	e2, p2 := parseBatchLine("888888@qq.com 16charqqauthcode")
	if e2 != "888888@qq.com" || p2 != "16charqqauthcode" {
		t.Fatalf("parseBatchLine(space) 异常: %q / %q", e2, p2)
	}

	// 5. 验证邮件详情 mark_read=1 自动已读
	respDetail, err := http.Get(ts.URL + "/api/messages/" + jsonNumber(msgID) + "?mark_read=1")
	if err != nil || respDetail.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/messages/{id} 失败: %v", err)
	}
	var detail store.MessageDetail
	_ = json.NewDecoder(respDetail.Body).Decode(&detail)
	_ = respDetail.Body.Close()
	if !detail.IsRead || detail.OTPCode != "771239" {
		t.Fatalf("详情返回不预期: is_read=%v, otp=%q", detail.IsRead, detail.OTPCode)
	}

	// 6. 验证默认拒绝非回环局域网请求（403），开启 AllowLAN + PIN 后需口令解锁
	lanReq := httptest.NewRequest(http.MethodGet, "/api/overview", nil)
	lanReq.RemoteAddr = "192.168.1.88:54321"
	lanRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(lanRec, lanReq)
	if lanRec.Code != http.StatusForbidden {
		t.Fatalf("默认未开启 AllowLAN 时局域网请求应当被 403 拦截，实际为 %d", lanRec.Code)
	}

	_ = st.SaveSettings(store.SystemSettings{
		AllowLAN:         true,
		AccessPIN:        "2468",
		IdleKeepaliveSec: 55,
	})
	lanRecPin := httptest.NewRecorder()
	srv.Handler().ServeHTTP(lanRecPin, lanReq)
	if lanRecPin.Code != http.StatusUnauthorized {
		t.Fatalf("开启 PIN 时未携带 Cookie 的局域网 API 请求应返回 401，实际为 %d", lanRecPin.Code)
	}

	// 7. 验证 Telegram 对话看信系统 API（发件人聚合、邮箱频道聚合、气泡消息流与会话已读）及 /tg 路由回退
	_, _, err = st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            56,
		Subject:        "GitHub Billing Receipt",
		FromName:       "GitHub Billing",
		FromAddress:    "NoReply@GitHub.com", // 大小写不同但应与 noreply@github.com 聚入同一会话
		ToAddress:      "main@gmail.com",
		ReceivedAt:     time.Now().Add(2 * time.Second),
		TextBody:       "Thanks for your payment.",
		HasAttachments: true,
		Attachments: []store.Attachment{
			{
				PartID:      "2",
				Filename:    "invoice.pdf",
				ContentType: "application/pdf",
				Size:        2048,
			},
		},
	})
	if err != nil {
		t.Fatalf("SaveMessage #2 失败: %v", err)
	}

	respThreads, err := http.Get(ts.URL + "/api/tg/threads?mode=sender")
	if err != nil || respThreads.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/tg/threads?mode=sender 失败: %v", err)
	}
	var tgThreads struct {
		Senders []store.SenderThread `json:"senders"`
		Total   int                  `json:"total"`
		OTPBot  store.OTPBotSummary  `json:"otp_bot"`
	}
	_ = json.NewDecoder(respThreads.Body).Decode(&tgThreads)
	_ = respThreads.Body.Close()
	if tgThreads.Total != 1 || len(tgThreads.Senders) != 1 {
		t.Fatalf("同一发件人邮箱不同大小写应聚合为 1 个会话，实际 total=%d", tgThreads.Total)
	}
	if tgThreads.Senders[0].TotalCount != 2 || tgThreads.Senders[0].UnreadCount != 1 || tgThreads.OTPBot.TotalCount != 1 {
		t.Fatalf("会话计数不预期: %+v / otp=%+v", tgThreads.Senders[0], tgThreads.OTPBot)
	}

	respChan, err := http.Get(ts.URL + "/api/tg/threads?mode=channel")
	if err != nil || respChan.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/tg/threads?mode=channel 失败: %v", err)
	}
	var tgChannels struct {
		Channels []store.ChannelThread `json:"channels"`
	}
	_ = json.NewDecoder(respChan.Body).Decode(&tgChannels)
	_ = respChan.Body.Close()
	if len(tgChannels.Channels) != 1 || tgChannels.Channels[0].TotalCount != 2 {
		t.Fatalf("频道聚合返回异常: %+v", tgChannels.Channels)
	}

	respChatMsgs, err := http.Get(ts.URL + "/api/tg/messages?sender_key=noreply@github.com")
	if err != nil || respChatMsgs.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/tg/messages 失败: %v", err)
	}
	var chatPayload struct {
		Items []store.ChatBubbleMessage `json:"items"`
		Total int                       `json:"total"`
	}
	_ = json.NewDecoder(respChatMsgs.Body).Decode(&chatPayload)
	_ = respChatMsgs.Body.Close()
	if chatPayload.Total != 2 || len(chatPayload.Items) != 2 || len(chatPayload.Items[0].Attachments) != 1 {
		t.Fatalf("气泡消息流及批量附件查询异常: total=%d, att=%d", chatPayload.Total, len(chatPayload.Items[0].Attachments))
	}
	if !chatPayload.Items[1].HasHTML || !strings.Contains(chatPayload.Items[1].HTMLBody, "<b>771239</b>") {
		t.Fatalf("气泡消息流应直接返回原生富文本 html_body，实际: has_html=%v, html=%q", chatPayload.Items[1].HasHTML, chatPayload.Items[1].HTMLBody)
	}

	markBody := bytes.NewBufferString(`{"action":"mark_sender_read","sender_key":"noreply@github.com"}`)
	respMark, err := http.Post(ts.URL+"/api/messages/actions", "application/json", markBody)
	if err != nil || respMark.StatusCode != http.StatusOK {
		t.Fatalf("POST mark_sender_read 失败: %v", err)
	}
	_ = respMark.Body.Close()

	respTGPage, err := http.Get(ts.URL + "/tg")
	if err != nil || respTGPage.StatusCode != http.StatusOK {
		t.Fatalf("GET /tg SPA 路由回退失败: status=%v, err=%v", respTGPage.StatusCode, err)
	}
	_ = respTGPage.Body.Close()

	// 8. 验证会话静音、归档折叠与置顶还原，以及发出邮件双向合并至同一联系人会话
	_, err = st.SaveOutboundMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Subject:     "Re: GitHub Billing Receipt",
		FromName:    "Me",
		FromAddress: "main@gmail.com",
		ToAddress:   "noreply@github.com",
		ReceivedAt:  time.Now().Add(5 * time.Second),
		Snippet:     "Got the invoice, thanks!",
		TextBody:    "Got the invoice, thanks!",
	})
	if err != nil {
		t.Fatalf("SaveOutboundMessage 失败: %v", err)
	}

	respMute, err := http.Post(ts.URL+"/api/tg/prefs", "application/json", bytes.NewBufferString(`{"sender_key":"noreply@github.com","action":"mute"}`))
	if err != nil || respMute.StatusCode != http.StatusOK || !st.IsSenderMuted("noreply@github.com") {
		t.Fatalf("静音联系人设置失败: err=%v", err)
	}
	_ = respMute.Body.Close()

	respArch, err := http.Post(ts.URL+"/api/tg/prefs", "application/json", bytes.NewBufferString(`{"sender_key":"noreply@github.com","action":"archive"}`))
	if err != nil || respArch.StatusCode != http.StatusOK {
		t.Fatalf("归档联系人失败: %v", err)
	}
	_ = respArch.Body.Close()

	respMainAfterArch, _ := http.Get(ts.URL + "/api/tg/threads?mode=sender")
	var afterArch struct {
		Total    int                   `json:"total"`
		Archived store.ArchivedSummary `json:"archived"`
	}
	_ = json.NewDecoder(respMainAfterArch.Body).Decode(&afterArch)
	_ = respMainAfterArch.Body.Close()
	if afterArch.Total != 0 || afterArch.Archived.ThreadCount != 1 {
		t.Fatalf("归档后主列表应隐藏且归档计数为 1，实际: %+v", afterArch)
	}

	respPin, _ := http.Post(ts.URL+"/api/tg/prefs", "application/json", bytes.NewBufferString(`{"sender_key":"noreply@github.com","action":"pin"}`))
	_ = respPin.Body.Close()

	respAfterPin, _ := http.Get(ts.URL + "/api/tg/threads?mode=sender")
	var afterPin struct {
		Senders         []store.SenderThread `json:"senders"`
		TriageCleanable *int                 `json:"triage_cleanable"`
	}
	_ = json.NewDecoder(respAfterPin.Body).Decode(&afterPin)
	_ = respAfterPin.Body.Close()
	if len(afterPin.Senders) != 1 || !afterPin.Senders[0].IsPinned || afterPin.Senders[0].TotalCount != 3 || afterPin.Senders[0].LastDirection != "outbound" {
		t.Fatalf("置顶还原及双向消息合并异常: %+v", afterPin.Senders)
	}
	respTriage, _ := http.Get(ts.URL + "/api/tg/triage")
	var triagePlan store.TGTriagePlan
	_ = json.NewDecoder(respTriage.Body).Decode(&triagePlan)
	_ = respTriage.Body.Close()
	if afterPin.TriageCleanable == nil || *afterPin.TriageCleanable != triagePlan.TotalCleanable {
		t.Fatalf("/api/tg/threads triage_cleanable=%v 应等于 /api/tg/triage total_cleanable=%d", afterPin.TriageCleanable, triagePlan.TotalCleanable)
	}

	// 9. 验证外部脚本自动化只读接码 Token API 鉴权与取码
	respNoTok, _ := http.Get(ts.URL + "/api/v1/otp/latest")
	if respNoTok.StatusCode != http.StatusForbidden {
		t.Fatalf("未生成 Token 时访问 /api/v1/otp/latest 应返回 403，实际 %d", respNoTok.StatusCode)
	}
	_ = respNoTok.Body.Close()

	respGenTok, err := http.Post(ts.URL+"/api/settings/api-token", "application/json", bytes.NewBufferString(`{"clear":false}`))
	if err != nil || respGenTok.StatusCode != http.StatusOK {
		t.Fatalf("生成 API Token 失败: %v", err)
	}
	var tokRes struct {
		Token string `json:"token"`
	}
	_ = json.NewDecoder(respGenTok.Body).Decode(&tokRes)
	_ = respGenTok.Body.Close()
	if !strings.HasPrefix(tokRes.Token, "mht_") {
		t.Fatalf("生成的 Token 格式异常: %q", tokRes.Token)
	}

	autoReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/otp/latest?to=main@gmail.com&sender=github&within=1h", nil)
	autoReq.Header.Set("Authorization", "Bearer "+tokRes.Token)
	respAuto, err := http.DefaultClient.Do(autoReq)
	if err != nil || respAuto.StatusCode != http.StatusOK {
		t.Fatalf("携带有效 Bearer Token 请求 /api/v1/otp/latest 失败: %v", err)
	}
	var autoData struct {
		Found   bool   `json:"found"`
		OTPCode string `json:"otp_code"`
	}
	_ = json.NewDecoder(respAuto.Body).Decode(&autoData)
	_ = respAuto.Body.Close()
	if !autoData.Found || autoData.OTPCode != "771239" {
		t.Fatalf("自动化取码返回不预期: %+v", autoData)
	}

	// 10. 验证手机端登录同口令防手滑连点误锁、5次不同错误冷却与本机一键解锁
	postLANAuth := func(pinVal string) int {
		req := httptest.NewRequest(http.MethodPost, "/api/lan-auth", bytes.NewBufferString(`{"pin":"`+pinVal+`"}`))
		req.RemoteAddr = "100.77.25.117:44321"
		req.Header.Set("X-Real-IP", "203.0.113.55")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		return rec.Code
	}
	// 连点 3 次完全相同的错误口令 "0000"，应仅算 1 次失败，不应触发 429
	for i := 0; i < 3; i++ {
		if code := postLANAuth("0000"); code != http.StatusUnauthorized {
			t.Fatalf("同口令连点第 %d 次预期 401，实际 %d", i+1, code)
		}
	}
	// 再输 3 个不同的错误口令（累计 4 次不同失败），仍应返回 401
	for _, wrong := range []string{"1111", "2222", "3333"} {
		if code := postLANAuth(wrong); code != http.StatusUnauthorized {
			t.Fatalf("错误口令 %s 预期 401，实际 %d", wrong, code)
		}
	}
	// 第 5 个不同错误口令应立即触发 10 分钟冷却返回 429
	if code := postLANAuth("4444"); code != http.StatusTooManyRequests {
		t.Fatalf("第 5 次不同错误口令预期 429，实际 %d", code)
	}
	if srv.LockedAuthIPCount() != 1 {
		t.Fatalf("预期锁定 IP 数为 1，实际 %d", srv.LockedAuthIPCount())
	}
	// Mac 本机调用 /api/settings/unlock-auth 立即解除冷却
	respUnlock, err := http.Post(ts.URL+"/api/settings/unlock-auth", "application/json", nil)
	if err != nil || respUnlock.StatusCode != http.StatusOK {
		t.Fatalf("本机解除冷却失败: %v", err)
	}
	_ = respUnlock.Body.Close()
	if code := postLANAuth("2468"); code != http.StatusOK {
		t.Fatalf("解除冷却后输入正确口令预期 200，实际 %d", code)
	}
}

func TestServerAccountReorderAPI(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18889,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	disabled := false
	a1, _ := st.CreateAccount(store.AccountInput{
		Email:    "first@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "aaaa bbbb cccc dddd",
		Enabled:  &disabled,
	})
	a2, _ := st.CreateAccount(store.AccountInput{
		Email:    "second@qq.com",
		Provider: "qq",
		IMAPHost: "imap.qq.com",
		IMAPPort: 993,
		Password: "qqauthpassword88",
		Enabled:  &disabled,
	})
	a3, _ := st.CreateAccount(store.AccountInput{
		Email:    "third@163.com",
		Provider: "163",
		IMAPHost: "imap.163.com",
		IMAPPort: 993,
		Password: "wy163authpassword",
		Enabled:  &disabled,
	})

	eventCh, unsub := hub.Subscribe()
	defer unsub()

	body := bytes.NewBufferString(`{"ordered_ids":[` + jsonNumber(a3.ID) + `,` + jsonNumber(a1.ID) + `,` + jsonNumber(a2.ID) + `]}`)
	req, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/accounts/reorder", body)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/accounts/reorder 失败: status=%v, err=%v", resp.StatusCode, err)
	}
	var reordered []store.Account
	_ = json.NewDecoder(resp.Body).Decode(&reordered)
	_ = resp.Body.Close()
	if len(reordered) != 3 || reordered[0].ID != a3.ID || reordered[1].ID != a1.ID || reordered[2].ID != a2.ID {
		t.Fatalf("重排返回结果不预期: %+v", reordered)
	}

	// 验证 SSE 广播了 accounts_reordered 事件
	select {
	case rawEvt := <-eventCh:
		if !strings.Contains(string(rawEvt), `"accounts_reordered"`) {
			t.Fatalf("预期收到 accounts_reordered 事件，实际收到: %s", string(rawEvt))
		}
	case <-time.After(time.Second):
		t.Fatalf("等待 accounts_reordered SSE 广播超时")
	}

	// 验证 PUT /api/accounts/{id} 与 PUT /api/accounts/reorder 路由互不冲突且保留排序位置
	updReq, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/accounts/"+jsonNumber(a1.ID), bytes.NewBufferString(`{"display_name":"主力邮箱"}`))
	updReq.Header.Set("Content-Type", "application/json")
	updResp, err := http.DefaultClient.Do(updReq)
	if err != nil || updResp.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/accounts/{id} 失败: status=%v, err=%v", updResp.StatusCode, err)
	}
	_ = updResp.Body.Close()

	ovResp, err := http.Get(ts.URL + "/api/overview")
	if err != nil || ovResp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/overview 失败: %v", err)
	}
	var ov struct {
		Accounts []store.Account `json:"accounts"`
	}
	_ = json.NewDecoder(ovResp.Body).Decode(&ov)
	_ = ovResp.Body.Close()
	if len(ov.Accounts) != 3 || ov.Accounts[0].ID != a3.ID || ov.Accounts[1].ID != a1.ID || ov.Accounts[1].DisplayName != "主力邮箱" {
		t.Fatalf("GET /api/overview 未返回持久化排序结果: %+v", ov.Accounts)
	}
}

func TestServerSecurityGuardsXSSAndCSRF(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18890,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)

	// 1. DNS Rebinding 防护：回环 IP 但携带外部恶意 Host 请求头必须返回 403
	rebindReq := httptest.NewRequest(http.MethodGet, "http://evil-rebind.example:18890/api/overview", nil)
	rebindReq.RemoteAddr = "127.0.0.1:51000"
	rebindRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rebindRec, rebindReq)
	if rebindRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for DNS rebinding Host header, got %d", rebindRec.Code)
	}

	// 2. CSRF 防护：跨站 Sec-Fetch-Site 或异源 Origin 的状态变更请求必须返回 403
	csrfReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18890/api/settings/api-token", bytes.NewBufferString(`{"clear":false}`))
	csrfReq.RemoteAddr = "127.0.0.1:51001"
	csrfReq.Header.Set("Origin", "https://attacker.example")
	csrfReq.Header.Set("Sec-Fetch-Site", "cross-site")
	csrfRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(csrfRec, csrfReq)
	if csrfRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-site mutation, got %d", csrfRec.Code)
	}

	// 3. 附件下载 XSS 防护：SVG / HTML 附件即使声明 inline 也必须强制降级为 attachment + application/octet-stream + sandbox CSP
	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "sec@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "abcd efgh ijkl mnop",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	svgPath := filepath.Join(cfg.AttachmentsDir(), "evil.svg")
	_ = os.WriteFile(svgPath, []byte(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`), 0o600)
	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            99,
		Subject:        "Malicious inline SVG",
		FromAddress:    "bad@example.com",
		ReceivedAt:     time.Now(),
		HasAttachments: true,
		Attachments: []store.Attachment{
			{
				PartID:      "2",
				Filename:    "evil.svg",
				ContentType: "image/svg+xml",
				Size:        58,
				IsInline:    true,
				LocalPath:   svgPath,
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	detail, err := st.GetMessage(msgID)
	if err != nil || len(detail.Attachments) != 1 {
		t.Fatalf("expected 1 attachment, err=%v", err)
	}
	attReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18890/api/messages/"+jsonNumber(msgID)+"/attachments/"+jsonNumber(detail.Attachments[0].ID)+"?inline=1", nil)
	attReq.RemoteAddr = "127.0.0.1:51002"
	attRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(attRec, attReq)
	if attRec.Code != http.StatusOK {
		t.Fatalf("expected 200 downloading attachment, got %d", attRec.Code)
	}
	if !strings.HasPrefix(attRec.Header().Get("Content-Disposition"), "attachment") {
		t.Fatalf("expected SVG attachment forced to attachment disposition, got %q", attRec.Header().Get("Content-Disposition"))
	}
	if !strings.HasPrefix(attRec.Header().Get("Content-Type"), "application/octet-stream") {
		t.Fatalf("expected SVG attachment Content-Type downgraded to application/octet-stream, got %q", attRec.Header().Get("Content-Type"))
	}
	if !strings.Contains(attRec.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("expected sandbox CSP on attachment download, got %q", attRec.Header().Get("Content-Security-Policy"))
	}

	// 4. 公网直连伪造 X-Real-IP 防绕过验证（RequireAuth 模式下非内网对端自报 X-Real-IP 不得采信）
	pubCfg := *cfg
	pubCfg.RequireAuth = true
	_ = st.SaveSettings(store.SystemSettings{
		AccessPIN: "987654",
	})
	pubSrv := New(&pubCfg, st, mgr, hub)
	for i, wrong := range []string{"1001", "1002", "1003", "1004", "1005"} {
		req := httptest.NewRequest(http.MethodPost, "https://mail.example.com/api/lan-auth", bytes.NewBufferString(`{"pin":"`+wrong+`"}`))
		req.RemoteAddr = "198.51.100.77:40000" // 公网直连 IP
		req.Header.Set("X-Real-IP", "203.0.113."+strconv.Itoa(i+1))
		rec := httptest.NewRecorder()
		pubSrv.Handler().ServeHTTP(rec, req)
		want := http.StatusUnauthorized
		if i == 4 {
			want = http.StatusTooManyRequests
		}
		if rec.Code != want {
			t.Fatalf("attempt %d from public IP spoofing X-Real-IP: want %d, got %d", i+1, want, rec.Code)
		}
	}
}

func jsonNumber(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}

func TestCloudflaredRealIPAndAntiSpoof(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:        "0.0.0.0",
		Port:        18891,
		DataDir:     dir,
		DisableKey:  true,
		RequireAuth: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	_ = st.SaveSettings(store.SystemSettings{
		AllowLAN:  true,
		AccessPIN: "654321",
	})

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)

	// 1. cloudflared 容器反代（无 X-Real-IP，仅携带 CF-Connecting-IP 与 X-Forwarded-For）：
	// 扫描器输错 5 次只锁定扫描器公网 IP，绝不误锁 cloudflared 内网 IP (172.18.0.3)，主人自身公网 IP 仍可正常登录
	for i, wrong := range []string{"0001", "0002", "0003", "0004", "0005"} {
		req := httptest.NewRequest(http.MethodPost, "https://mail.example.com/api/lan-auth", bytes.NewBufferString(`{"pin":"`+wrong+`"}`))
		req.RemoteAddr = "172.18.0.3:45100" // Docker 内网 cloudflared 容器 IP
		req.Header.Set("CF-Connecting-IP", "203.0.113.91")
		req.Header.Set("X-Forwarded-For", "8.8.8.8, 203.0.113.91")
		req.Header.Set("X-Forwarded-Proto", "https")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		want := http.StatusUnauthorized
		if i == 4 {
			want = http.StatusTooManyRequests
		}
		if rec.Code != want {
			t.Fatalf("cloudflared scanner attempt %d: want %d, got %d", i+1, want, rec.Code)
		}
	}

	ownerReq := httptest.NewRequest(http.MethodPost, "https://mail.example.com/api/lan-auth", bytes.NewBufferString(`{"pin":"654321"}`))
	ownerReq.RemoteAddr = "172.18.0.3:45101" // 同一 cloudflared 内网对端
	ownerReq.Header.Set("CF-Connecting-IP", "198.51.100.200")
	ownerReq.Header.Set("X-Forwarded-For", "198.51.100.200")
	ownerReq.Header.Set("Cf-Visitor", `{"scheme":"https"}`)
	ownerRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(ownerRec, ownerReq)
	if ownerRec.Code != http.StatusOK {
		t.Fatalf("owner login via cloudflared should succeed (200) despite scanner lock, got %d: %s", ownerRec.Code, ownerRec.Body.String())
	}
	cookies := ownerRec.Result().Cookies()
	if len(cookies) == 0 || !cookies[0].Secure {
		t.Fatalf("expected Secure cookie when Cf-Visitor indicates https")
	}

	// 2. 防绕过验证：攻击者未经过 Cloudflare 直连本地 Nginx/Caddy 并每轮伪造随机 CF-Connecting-IP，必须按真实外部公网 IP 锁定
	for i, wrong := range []string{"2001", "2002", "2003", "2004", "2005"} {
		req := httptest.NewRequest(http.MethodPost, "https://mail.example.com/api/lan-auth", bytes.NewBufferString(`{"pin":"`+wrong+`"}`))
		req.RemoteAddr = "127.0.0.1:46000"                                // 本地 Nginx / Caddy
		req.Header.Set("X-Real-IP", "198.51.100.44")                      // 本地 Nginx 记录的真实非 CF 外部对端
		req.Header.Set("CF-Connecting-IP", "192.0.2."+strconv.Itoa(i+10)) // 攻击者伪造的随机 CF 头
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		want := http.StatusUnauthorized
		if i == 4 {
			want = http.StatusTooManyRequests
		}
		if rec.Code != want {
			t.Fatalf("direct-to-nginx spoofing CF-Connecting-IP attempt %d: want %d, got %d", i+1, want, rec.Code)
		}
	}

	// 3. Cloudflare CDN 小黄云 -> 本地默认 Nginx（X-Real-IP 为 Cloudflare 官方边缘节点 IP 172.68.132.15）应正确穿透提取 CF-Connecting-IP
	cfCDNReq := httptest.NewRequest(http.MethodGet, "https://mail.example.com/api/health", nil)
	cfCDNReq.RemoteAddr = "127.0.0.1:46001"
	cfCDNReq.Header.Set("X-Real-IP", "172.68.132.15")
	cfCDNReq.Header.Set("CF-Connecting-IP", "203.0.113.188")
	if gotIP := srv.clientIP(cfCDNReq); gotIP != "203.0.113.188" {
		t.Fatalf("expected clientIP via Cloudflare CDN + Nginx to be 203.0.113.188, got %q", gotIP)
	}

	// 4. 非 RequireAuth 桌面模式下本机 127.0.0.1 运行 cloudflared：不得误入回环免密通道或误报 Host 403，且锁定访客 IP 不影响本机浏览器直连
	desktopCfg := *cfg
	desktopCfg.RequireAuth = false
	desktopSrv := New(&desktopCfg, st, mgr, hub)

	tunnelReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18891/api/overview", nil)
	tunnelReq.Host = "mail.tunnel.example"
	tunnelReq.RemoteAddr = "127.0.0.1:51234"
	tunnelReq.Header.Set("CF-Connecting-IP", "203.0.113.77")
	tunnelReq.Header.Set("X-Forwarded-Proto", "https")
	tunnelRec := httptest.NewRecorder()
	desktopSrv.Handler().ServeHTTP(tunnelRec, tunnelReq)
	if tunnelRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected unauthenticated loopback cloudflared API request to require PIN (401), got %d: %s", tunnelRec.Code, tunnelRec.Body.String())
	}

	// 即使 cloudflared 配置了 --http-host-header localhost，携带转发头的请求也绝不能免密穿透
	tunnelLocalHostReq := httptest.NewRequest(http.MethodGet, "http://localhost:18891/api/settings", nil)
	tunnelLocalHostReq.RemoteAddr = "127.0.0.1:51235"
	tunnelLocalHostReq.Header.Set("CF-Connecting-IP", "203.0.113.77")
	tunnelLocalHostRec := httptest.NewRecorder()
	desktopSrv.Handler().ServeHTTP(tunnelLocalHostRec, tunnelLocalHostReq)
	if tunnelLocalHostRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected loopback tunnel with localhost Host header to still require PIN (401), got %d", tunnelLocalHostRec.Code)
	}

	// 本机浏览器无转发头直连仍正常免密访问
	directLocalReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18891/api/overview", nil)
	directLocalReq.RemoteAddr = "127.0.0.1:51236"
	directLocalRec := httptest.NewRecorder()
	desktopSrv.Handler().ServeHTTP(directLocalRec, directLocalReq)
	if directLocalRec.Code != http.StatusOK {
		t.Fatalf("expected direct local browser request to remain passwordless (200), got %d", directLocalRec.Code)
	}

	// 5. 防 cloudflared/Caddy 下伪造随机 X-Real-IP 架空 CF-Connecting-IP / XFF 绕过限流
	for i, wrong := range []string{"3001", "3002", "3003", "3004", "3005"} {
		req := httptest.NewRequest(http.MethodPost, "https://mail.example.com/api/lan-auth", bytes.NewBufferString(`{"pin":"`+wrong+`"}`))
		req.RemoteAddr = "172.18.0.3:47100"
		req.Header.Set("CF-Connecting-IP", "203.0.113.155")
		req.Header.Set("X-Forwarded-For", "203.0.113.155")
		req.Header.Set("X-Real-IP", "198.51.100."+strconv.Itoa(i+50)) // 攻击者伪造随机 X-Real-IP
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		want := http.StatusUnauthorized
		if i == 4 {
			want = http.StatusTooManyRequests
		}
		if rec.Code != want {
			t.Fatalf("cloudflared spoofing X-Real-IP attempt %d: want %d, got %d", i+1, want, rec.Code)
		}
	}

	// 6. 防本机跨端口 CSRF：Origin 端口与 Host 端口不一致时拒绝写操作 (403)
	crossPortReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18891/api/accounts/sync-all", nil)
	crossPortReq.Host = "127.0.0.1:18891"
	crossPortReq.RemoteAddr = "127.0.0.1:51240"
	crossPortReq.Header.Set("Origin", "http://127.0.0.1:3000")
	crossPortRec := httptest.NewRecorder()
	desktopSrv.Handler().ServeHTTP(crossPortRec, crossPortReq)
	if crossPortRec.Code != http.StatusForbidden {
		t.Fatalf("expected cross-port loopback POST to be blocked by CSRF guard (403), got %d", crossPortRec.Code)
	}
}

func TestCatchAllSubAddressOTPAndEcho(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:        "0.0.0.0",
		Port:        18892,
		DataDir:     dir,
		DisableKey:  true,
		RequireAuth: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	_ = st.SaveSettings(store.SystemSettings{
		AllowLAN:  true,
		AccessPIN: "654321",
		APIToken:  "mht_catchall_token_889900",
	})

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)

	// Catch-All 域名转发子地址优先回显、空值回退主账号与递增子地址（1@ vs 21@）防串码验证
	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "master@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "abcd efgh ijkl mnop",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	// 先入库 1@catchall.dev，再入库时间更新的 21@catchall.dev（验证查 1@catchall.dev 绝不会串到更新的 21@catchall.dev）
	_, _, _ = st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         201,
		Subject:     "Verify 1",
		FromAddress: "noreply@service.io",
		ToAddress:   "1@catchall.dev",
		ReceivedAt:  now.Add(-2 * time.Second),
		TextBody:    "Your code is 101010",
		OTPCode:     "101010",
	})
	_, _, _ = st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         202,
		Subject:     "Verify 21",
		FromAddress: "noreply@service.io",
		ToAddress:   "21@catchall.dev",
		ReceivedAt:  now.Add(-1 * time.Second),
		TextBody:    "Your code is 212121",
		OTPCode:     "212121",
	})
	_, _, _ = st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         203,
		Subject:     "Multi recipient alias",
		FromAddress: "noreply@service.io",
		ToAddress:   "team@catchall.dev, reg+08@catchall.dev",
		ReceivedAt:  now,
		TextBody:    "Your code is 303030",
		OTPCode:     "303030",
	})
	_, _, _ = st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         204,
		Subject:     "BCC message without To header",
		FromAddress: "bcc@service.io",
		ToAddress:   "",
		ReceivedAt:  now.Add(time.Second),
		TextBody:    "Your code is 404040",
		OTPCode:     "404040",
	})

	queryOTP := func(rawQuery string) map[string]any {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/otp/latest?"+rawQuery, nil)
		req.Header.Set("Authorization", "Bearer mht_catchall_token_889900")
		req.RemoteAddr = "127.0.0.1:52001"
		req.Host = "127.0.0.1:18892"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/v1/otp/latest?%s failed with %d: %s", rawQuery, rec.Code, rec.Body.String())
		}
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out
	}

	res1 := queryOTP("to=1@catchall.dev")
	if res1["otp_code"] != "101010" || res1["to_address"] != "1@catchall.dev" || res1["account_email"] != "master@gmail.com" {
		t.Fatalf("unexpected Catch-All sub-address OTP result for 1@catchall.dev: %+v", res1)
	}

	resAlias := queryOTP("to=reg%2B08@catchall.dev")
	if resAlias["otp_code"] != "303030" || resAlias["to_address"] != "reg+08@catchall.dev" || resAlias["account_email"] != "master@gmail.com" {
		t.Fatalf("unexpected multi-recipient Catch-All OTP result: %+v", resAlias)
	}

	resBCC := queryOTP("to=master@gmail.com&sender=bcc@service.io")
	if resBCC["otp_code"] != "404040" || resBCC["to_address"] != "master@gmail.com" {
		t.Fatalf("expected empty ToAddress to fall back to master account_email, got: %+v", resBCC)
	}

	listReq := httptest.NewRequest(http.MethodGet, "/api/v1/messages?to=1@catchall.dev", nil)
	listReq.Header.Set("Authorization", "Bearer mht_catchall_token_889900")
	listReq.RemoteAddr = "127.0.0.1:52002"
	listReq.Host = "127.0.0.1:18892"
	listRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(listRec, listReq)
	var listRes struct {
		Count int                    `json:"count"`
		Items []store.MessageSummary `json:"items"`
	}
	_ = json.Unmarshal(listRec.Body.Bytes(), &listRes)
	if listRes.Count != 1 || listRes.Items[0].ToAddress != "1@catchall.dev" || listRes.Items[0].OTPCode != "101010" {
		t.Fatalf("expected exact 1 item for /api/v1/messages?to=1@catchall.dev, got: %+v", listRes)
	}
}

func TestServerFullSyncAPI(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18891,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. 新建账号支持 initial_fetch_limit = -1 全量模式（先置 enabled=false 避免外连网络）
	createBody := bytes.NewBufferString(`{"email":"fullnew@gmail.com","password":"abcd efgh ijkl mnop","initial_fetch_limit":-1,"enabled":false}`)
	respCreate, err := http.Post(ts.URL+"/api/accounts", "application/json", createBody)
	if err != nil || respCreate.StatusCode != http.StatusCreated {
		t.Fatalf("创建全量拉取账号失败: status=%v, err=%v", respCreate.StatusCode, err)
	}
	var created store.Account
	_ = json.NewDecoder(respCreate.Body).Decode(&created)
	_ = respCreate.Body.Close()
	if created.InitialFetchLimit != store.FullSyncFetchLimit || created.FullSyncDone {
		t.Fatalf("新建全量账号返回异常: %+v", created)
	}

	// 2. 存量普通账号调用 POST /api/accounts/{id}/sync-full 应切换为全量回填待执行态
	disabled := false
	legacyAcc, err := st.CreateAccount(store.AccountInput{
		Email:             "legacy50@qq.com",
		Provider:          "qq",
		IMAPHost:          "imap.qq.com",
		IMAPPort:          993,
		Password:          "qqpassword123456",
		InitialFetchLimit: 50,
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatalf("创建存量账号失败: %v", err)
	}
	_ = st.SetAccountFullSyncDone(legacyAcc.ID, true)

	respSyncFull, err := http.Post(ts.URL+"/api/accounts/"+jsonNumber(legacyAcc.ID)+"/sync-full", "application/json", nil)
	if err != nil || respSyncFull.StatusCode != http.StatusOK {
		t.Fatalf("调用 sync-full 接口失败: status=%v, err=%v", respSyncFull.StatusCode, err)
	}
	var updated store.Account
	_ = json.NewDecoder(respSyncFull.Body).Decode(&updated)
	_ = respSyncFull.Body.Close()
	if updated.InitialFetchLimit != store.FullSyncFetchLimit || updated.FullSyncDone {
		t.Fatalf("sync-full 后账号状态未切换为待全量回填: %+v", updated)
	}
}

func TestSilentBackfillDoesNotLeakViaSSEReconcile(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18892,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "history@gmail.com",
		Provider:          "gmail",
		IMAPHost:          "imap.gmail.com",
		IMAPPort:          993,
		Password:          "abcd efgh ijkl mnop",
		InitialFetchLimit: store.FullSyncFetchLimit,
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatalf("创建账号失败: %v", err)
	}

	eventCh, unsub := hub.Subscribe()
	defer unsub()

	// 1. 模拟后台静默回填临界区进行中：即使已落库但尚未 Suppress，补偿巡检也必须避让
	hub.BeginSilentIngest()
	backfillID1, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         10,
		Subject:     "2022 Old Receipt #1",
		FromAddress: "billing@example.com",
		ReceivedAt:  time.Now().Add(-365 * 24 * time.Hour),
	})
	if err != nil {
		hub.EndSilentIngest()
		t.Fatalf("保存回填邮件 1 失败: %v", err)
	}
	srv.reconcileExternalNewMessages()
	hub.SuppressMessageBroadcast(backfillID1)
	hub.EndSilentIngest()

	// 2. 临界区退出后再次执行 SSE 水位补偿巡检：已登记的静默历史邮件绝不能作为 new_message 泄出
	srv.reconcileExternalNewMessages()
	select {
	case raw := <-eventCh:
		if strings.Contains(string(raw), `"new_message"`) {
			t.Fatalf("静默历史回填邮件不应被 reconcileExternalNewMessages 误广播为 new_message: %s", string(raw))
		}
	default:
	}

	// 3. 随后正常入库的未抑制新邮件（如跨实例写入或实时到达），仍应被精准检测并广播
	liveID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "INBOX",
		UID:         999,
		Subject:     "Live OTP 668899",
		FromAddress: "auth@example.com",
		OTPCode:     "668899",
		ReceivedAt:  time.Now(),
	})
	if err != nil || liveID <= backfillID1 {
		t.Fatalf("保存实时邮件失败: id=%d, err=%v", liveID, err)
	}
	srv.reconcileExternalNewMessages()

	foundLive := false
	deadline := time.After(500 * time.Millisecond)
	for !foundLive {
		select {
		case raw := <-eventCh:
			s := string(raw)
			if strings.Contains(s, `"2022 Old Receipt #1"`) {
				t.Fatalf("历史回填邮件被意外混入广播流: %s", s)
			}
			if strings.Contains(s, `"new_message"`) && strings.Contains(s, `"Live OTP 668899"`) {
				foundLive = true
			}
		case <-deadline:
			t.Fatalf("实时新邮件未被正常广播")
		}
	}
}

func TestServerHardeningAuthLimitsAndMasking(t *testing.T) {
	// 1. 验证 maskBatchLine 短域名邮箱与多分隔符下绝不泄露任何密码字符
	maskCases := []struct {
		raw       string
		wantEmail string
		forbidden []string
	}{
		{"a@b.co secret123", "a@b.co", []string{"secret", "123"}},
		{"a@b.co\tsecret123", "a@b.co", []string{"secret", "123"}},
		{"a@b.co,secret123", "a@b.co", []string{"secret", "123"}},
		{"a@b.co;secret123", "a@b.co", []string{"secret", "123"}},
		{"a@b.co----secret123", "a@b.co", []string{"secret", "123"}},
		{"a@b.co:secret123", "a@b.co", []string{"secret", "123"}},
		{"a@b.co|secret123", "a@b.co", []string{"secret", "123"}},
		{"u@my-site.io superpass99", "u@my-site.io", []string{"super", "pass", "99"}},
		{"supersecretpasswordwithoutat", "", []string{"super", "secret", "pass"}},
		{"@secret123", "", []string{"secret", "123"}},
	}
	for _, tc := range maskCases {
		got := maskBatchLine(tc.raw)
		if tc.wantEmail != "" && !strings.HasPrefix(got, tc.wantEmail) {
			t.Fatalf("maskBatchLine(%q) = %q, expected prefix %q", tc.raw, got, tc.wantEmail)
		}
		if tc.wantEmail == "" && got != "***" {
			t.Fatalf("maskBatchLine(%q) = %q, want \"***\"", tc.raw, got)
		}
		for _, bad := range tc.forbidden {
			if strings.Contains(got, bad) {
				t.Fatalf("maskBatchLine(%q) leaked credential fragment %q in %q", tc.raw, bad, got)
			}
		}
	}

	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18893,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub := notify.NewHub()
	// 故意传入 nil manager，同步验证各 handler 判空一致不发生 nil panic
	srv := New(cfg, st, nil, hub)

	disabled := false
	existingAcc, err := st.CreateAccount(store.AccountInput{
		Email:    "exist@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "abcd efgh ijkl mnop",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 2. AllowLAN 开启但未设 PIN 时，非回环局域网访问高危写/探测接口必须全部返回 403
	if err := st.SaveSettings(store.SystemSettings{
		AllowLAN:         true,
		AccessPIN:        "",
		IdleKeepaliveSec: 55,
	}); err != nil {
		t.Fatal(err)
	}

	remoteHighRisk := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/accounts", `{"email":"lan@gmail.com","password":"abcd efgh ijkl mnop","enabled":false}`},
		{http.MethodPost, "/api/accounts/batch", `{"lines":"lan2@gmail.com abcd"}`},
		{http.MethodPost, "/api/accounts/test", `{"email":"lan@gmail.com","password":"abcd"}`},
		{http.MethodPut, "/api/accounts/" + jsonNumber(existingAcc.ID), `{"display_name":"hijacked"}`},
		{http.MethodDelete, "/api/accounts/" + jsonNumber(existingAcc.ID), ""},
		{http.MethodPut, "/api/settings", `{"allow_lan":true,"auto_copy_otp":true,"disable_online_translate":false,"auto_pretranslate":true,"public_url":"https://attacker.example"}`},
		{http.MethodPost, "/api/notify/test", ""},
	}
	if !config.IsLite {
		remoteHighRisk = append(remoteHighRisk,
			struct {
				method string
				path   string
				body   string
			}{http.MethodPost, "/api/notify/test-bark", `{"bark_url":"https://api.day.app/TestKey"}`},
			struct {
				method string
				path   string
				body   string
			}{http.MethodPost, "/api/notify/test-tg", `{"tg_bot_token":"123456:ABC","tg_chat_id":"999"}`},
			struct {
				method string
				path   string
				body   string
			}{http.MethodPost, "/api/tg/send", `{"account_id":1,"to":"a@b.com","subject":"hi","body":"hello"}`},
			struct {
				method string
				path   string
				body   string
			}{http.MethodPost, "/api/messages/send", `{"account_id":1,"to":"a@b.com","subject":"hi","text_body":"hello"}`},
		)
	}
	for _, tc := range remoteHighRisk {
		req := httptest.NewRequest(tc.method, "http://192.168.1.10:18893"+tc.path, bytes.NewBufferString(tc.body))
		req.RemoteAddr = "192.168.1.99:54321"
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("AllowLAN no-PIN remote %s %s expected 403, got %d: %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "PIN") {
			t.Fatalf("AllowLAN no-PIN remote %s %s expected PIN hint in error body, got %s", tc.method, tc.path, rec.Body.String())
		}
	}

	// 3. 设置 PIN 并通过认证后，局域网持有有效 Cookie 的管理请求正常放行
	if err := st.SaveSettings(store.SystemSettings{
		AllowLAN:         true,
		AccessPIN:        "135790",
		IdleKeepaliveSec: 55,
	}); err != nil {
		t.Fatal(err)
	}
	authReq := httptest.NewRequest(http.MethodPost, "http://192.168.1.10:18893/api/lan-auth", bytes.NewBufferString(`{"pin":"135790"}`))
	authReq.RemoteAddr = "192.168.1.99:54322"
	authRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(authRec, authReq)
	if authRec.Code != http.StatusOK || len(authRec.Result().Cookies()) == 0 {
		t.Fatalf("LAN auth with PIN failed: %d %s", authRec.Code, authRec.Body.String())
	}
	authCookie := authRec.Result().Cookies()[0]

	updLANReq := httptest.NewRequest(http.MethodPut, "http://192.168.1.10:18893/api/accounts/"+jsonNumber(existingAcc.ID), bytes.NewBufferString(`{"display_name":"已鉴权更新"}`))
	updLANReq.RemoteAddr = "192.168.1.99:54323"
	updLANReq.AddCookie(authCookie)
	updLANRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(updLANRec, updLANReq)
	if updLANRec.Code != http.StatusOK {
		t.Fatalf("authenticated LAN PUT /api/accounts/{id} expected 200, got %d: %s", updLANRec.Code, updLANRec.Body.String())
	}

	// 4. 验证超长 JSON Body (超过 1MB) 被 MaxBytesReader 拦截返回 413
	oversized := `{"lines":"` + strings.Repeat("a", defaultMaxJSONBodyBytes+1024) + `"}`
	for _, ep := range []struct {
		method string
		path   string
	}{
		{http.MethodPut, "/api/settings"},
		{http.MethodPost, "/api/accounts"},
		{http.MethodPost, "/api/accounts/batch"},
		{http.MethodPost, "/api/tg/prefs"},
		{http.MethodPost, "/api/tg/folders"},
	} {
		req := httptest.NewRequest(ep.method, "http://127.0.0.1:18893"+ep.path, bytes.NewBufferString(oversized))
		req.RemoteAddr = "127.0.0.1:50010"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("oversized body on %s %s expected 413, got %d: %s", ep.method, ep.path, rec.Code, rec.Body.String())
		}
	}

	// 5. 验证批量导入超过 200 行返回 400 且零写入，短域名失败行不回显密码
	var tooMany strings.Builder
	for i := 0; i <= maxBatchImportLines; i++ {
		tooMany.WriteString("user" + strconv.Itoa(i) + "@gmail.com pass123456\n")
	}
	batchLimitBody, _ := json.Marshal(map[string]any{"lines": tooMany.String()})
	batchLimitReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18893/api/accounts/batch", bytes.NewReader(batchLimitBody))
	batchLimitReq.RemoteAddr = "127.0.0.1:50011"
	batchLimitRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(batchLimitRec, batchLimitReq)
	if batchLimitRec.Code != http.StatusBadRequest {
		t.Fatalf("batch import >%d lines expected 400, got %d: %s", maxBatchImportLines, batchLimitRec.Code, batchLimitRec.Body.String())
	}

	// 验证失败行（分号分隔）响应里绝不包含密码明文
	badLineBody, _ := json.Marshal(map[string]any{"lines": "a@b.co;MySecretPass999"})
	badLineReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18893/api/accounts/batch", bytes.NewReader(badLineBody))
	badLineReq.RemoteAddr = "127.0.0.1:50012"
	badLineRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(badLineRec, badLineReq)
	if badLineRec.Code != http.StatusOK {
		t.Fatalf("batch import bad line expected 200 report, got %d", badLineRec.Code)
	}
	if strings.Contains(badLineRec.Body.String(), "MySecret") || strings.Contains(badLineRec.Body.String(), "Pass999") {
		t.Fatalf("batch import failure response leaked secret: %s", badLineRec.Body.String())
	}

	// 6. 验证 nil manager 下的其他接口调用安全不 panic
	nilMgrReqs := []struct {
		method   string
		path     string
		body     string
		wantCode int
	}{
		{http.MethodPost, "/api/accounts/test", `{"email":"x@gmail.com","password":"abc"}`, http.StatusServiceUnavailable},
		{http.MethodPost, "/api/accounts/sync-all", "", http.StatusOK},
		{http.MethodPost, "/api/messages/actions", `{"action":"mark_all_read"}`, http.StatusOK},
	}
	for _, tc := range nilMgrReqs {
		req := httptest.NewRequest(tc.method, "http://127.0.0.1:18893"+tc.path, bytes.NewBufferString(tc.body))
		req.RemoteAddr = "127.0.0.1:50013"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != tc.wantCode {
			t.Fatalf("nil manager %s %s expected %d, got %d: %s", tc.method, tc.path, tc.wantCode, rec.Code, rec.Body.String())
		}
	}

	// 7. 验证 GetSettings() 出错时，handleLANAuth 与 handleUpdateSettings 立即返回 500，严禁跳过 PIN 校验放行
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	errAuthReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18893/api/lan-auth", bytes.NewBufferString(`{"pin":"wrong"}`))
	errAuthReq.RemoteAddr = "127.0.0.1:50014"
	errAuthRec := httptest.NewRecorder()
	srv.handleLANAuth(errAuthRec, errAuthReq)
	if errAuthRec.Code != http.StatusInternalServerError {
		t.Fatalf("handleLANAuth when GetSettings fails must return 500, got %d: %s", errAuthRec.Code, errAuthRec.Body.String())
	}

	errUpdReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18893/api/settings", bytes.NewBufferString(`{"allow_lan":true}`))
	errUpdReq.RemoteAddr = "127.0.0.1:50015"
	errUpdRec := httptest.NewRecorder()
	srv.handleUpdateSettings(errUpdRec, errUpdReq)
	if errUpdRec.Code != http.StatusInternalServerError {
		t.Fatalf("handleUpdateSettings when GetSettings fails must return 500, got %d: %s", errUpdRec.Code, errUpdRec.Body.String())
	}
}

func TestStaticSPARoutesAndCacheControl(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18892,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	srv := New(cfg, st, nil, notify.NewHub())
	handler := srv.Handler()

	// 1. / 与 /tg SPA 入口必须返回 200 HTML 且携带 Cache-Control: no-store
	for _, route := range []string{"/", "/tg", "/?ui=classic"} {
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18892"+route, nil)
		req.RemoteAddr = "127.0.0.1:51001"
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s expected 200, got %d", route, rec.Code)
		}
		if gotCC := rec.Header().Get("Cache-Control"); gotCC != "no-store" && gotCC != "no-cache, must-revalidate" {
			t.Fatalf("GET %s expected Cache-Control no-store/no-cache, got %q", route, gotCC)
		}
	}

	// 2. 过期哈希分包 /assets/TelegramApp-stalehash.js 必须严格返回 404，不能误回退 HTML
	staleReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18892/assets/TelegramApp-stalehash.js", nil)
	staleReq.RemoteAddr = "127.0.0.1:51002"
	staleRec := httptest.NewRecorder()
	handler.ServeHTTP(staleRec, staleReq)
	if staleRec.Code != http.StatusNotFound {
		t.Fatalf("GET stale asset expected 404, got %d", staleRec.Code)
	}

	// 3. 若已内嵌前端构建产物，/assets/* 应返回 immutable 强缓存头，*.webmanifest 返回 no-cache
	if distFS, fsErr := distSubFS(); fsErr == nil {
		if entries, readErr := fs.ReadDir(distFS, "assets"); readErr == nil {
			for _, ent := range entries {
				if ent.IsDir() {
					continue
				}
				rawName := strings.TrimSuffix(ent.Name(), ".gz")
				assetPath := "/assets/" + rawName
				req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18892"+assetPath, nil)
				req.RemoteAddr = "127.0.0.1:51003"
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, req)
				if rec.Code != http.StatusOK {
					t.Fatalf("GET %s expected 200, got %d", assetPath, rec.Code)
				}
				if gotCC := rec.Header().Get("Cache-Control"); gotCC != "public, max-age=31536000, immutable" {
					t.Fatalf("GET %s expected immutable Cache-Control, got %q", assetPath, gotCC)
				}
				if rec.Body.Len() == 0 {
					t.Fatalf("GET %s expected non-empty decoded asset body", assetPath)
				}
				gzReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18892"+assetPath, nil)
				gzReq.RemoteAddr = "127.0.0.1:51003"
				gzReq.Header.Set("Accept-Encoding", "gzip, deflate, br")
				gzRec := httptest.NewRecorder()
				handler.ServeHTTP(gzRec, gzReq)
				if gzRec.Code != http.StatusOK {
					t.Fatalf("GET %s (gzip) expected 200, got %d", assetPath, gzRec.Code)
				}
				if strings.HasSuffix(ent.Name(), ".gz") && gzRec.Header().Get("Content-Encoding") != "gzip" {
					t.Fatalf("GET %s (gzip) expected Content-Encoding=gzip, got %q", assetPath, gzRec.Header().Get("Content-Encoding"))
				}
				break
			}
		}
		if _, mfErr := fs.Stat(distFS, "manifest.webmanifest"); mfErr == nil {
			req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18892/manifest.webmanifest", nil)
			req.RemoteAddr = "127.0.0.1:51004"
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("GET /manifest.webmanifest expected 200, got %d", rec.Code)
			}
			if gotCC := rec.Header().Get("Cache-Control"); gotCC != "no-cache, must-revalidate" {
				t.Fatalf("GET /manifest.webmanifest expected no-cache Cache-Control, got %q", gotCC)
			}
		}
	}

	// 4. 验证局域网未开启提示页、未认证登录页禁缓存头与未认证 /assets/* 严格返回 401
	lanBlockedReq := httptest.NewRequest(http.MethodGet, "http://192.168.1.50:18892/", nil)
	lanBlockedReq.RemoteAddr = "192.168.1.88:51005"
	lanBlockedRec := httptest.NewRecorder()
	handler.ServeHTTP(lanBlockedRec, lanBlockedReq)
	if lanBlockedRec.Code != http.StatusForbidden {
		t.Fatalf("LAN disabled GET / expected 403, got %d", lanBlockedRec.Code)
	}
	if gotCC := lanBlockedRec.Header().Get("Cache-Control"); gotCC != "no-store, no-cache, must-revalidate" {
		t.Fatalf("LAN disabled HTML page expected no-store Cache-Control, got %q", gotCC)
	}

	if err := st.SaveSettings(store.SystemSettings{
		AllowLAN:         true,
		AccessPIN:        "9876",
		IdleKeepaliveSec: 55,
	}); err != nil {
		t.Fatal(err)
	}
	unauthPageReq := httptest.NewRequest(http.MethodGet, "http://192.168.1.50:18892/tg", nil)
	unauthPageReq.RemoteAddr = "192.168.1.88:51006"
	unauthPageRec := httptest.NewRecorder()
	handler.ServeHTTP(unauthPageRec, unauthPageReq)
	if unauthPageRec.Code != http.StatusOK {
		t.Fatalf("unauthenticated LAN GET /tg expected 200 PIN page, got %d", unauthPageRec.Code)
	}
	if gotCC := unauthPageRec.Header().Get("Cache-Control"); gotCC != "no-store, no-cache, must-revalidate" {
		t.Fatalf("PIN login page expected no-store Cache-Control, got %q", gotCC)
	}

	unauthAssetReq := httptest.NewRequest(http.MethodGet, "http://192.168.1.50:18892/assets/TelegramApp-xyz.js", nil)
	unauthAssetReq.RemoteAddr = "192.168.1.88:51007"
	unauthAssetRec := httptest.NewRecorder()
	handler.ServeHTTP(unauthAssetRec, unauthAssetReq)
	if unauthAssetRec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated LAN GET /assets/* expected 401, got %d (%s)", unauthAssetRec.Code, unauthAssetRec.Body.String())
	}
	if !strings.Contains(unauthAssetRec.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("unauthenticated /assets/* 401 expected no-store Cache-Control, got %q", unauthAssetRec.Header().Get("Cache-Control"))
	}
	if strings.Contains(unauthAssetRec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("unauthenticated /assets/* must not return text/html login page")
	}

	// 同时覆盖 RequireAuth 云端模式下的 /assets/* 401 与登录页禁缓存
	cloudCfg := &config.Config{
		Host:        "0.0.0.0",
		Port:        18892,
		DataDir:     dir,
		DisableKey:  true,
		RequireAuth: true,
	}
	cloudSrv := New(cloudCfg, st, nil, notify.NewHub())
	cloudAssetReq := httptest.NewRequest(http.MethodGet, "https://mail.example.com/assets/index-123.js", nil)
	cloudAssetReq.RemoteAddr = "203.0.113.9:51008"
	cloudAssetRec := httptest.NewRecorder()
	cloudSrv.Handler().ServeHTTP(cloudAssetRec, cloudAssetReq)
	if cloudAssetRec.Code != http.StatusUnauthorized || !strings.Contains(cloudAssetRec.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("RequireAuth unauthenticated /assets/* expected 401 + no-store, got %d cc=%q", cloudAssetRec.Code, cloudAssetRec.Header().Get("Cache-Control"))
	}
}

func TestSettingsValidationAndRequireAuthSync(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18892,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "settings_val.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	srv := New(cfg, st, nil, notify.NewHub())
	h := srv.Handler()

	badPayloads := []string{
		`{"public_url":"javascript:alert(1)"}`,
		`{"public_url":"ftp://files.example.com"}`,
		`{"public_url":"https://"}`,
		`{"public_url":"http://:8080"}`,
		`{"public_url":"https://bad host.example.com"}`,
		`{"global_proxy":"ftp://127.0.0.1:21"}`,
		`{"global_proxy":"javascript:alert(1)"}`,
		`{"global_proxy":"http://"}`,
		`{"global_proxy":"socks5://127.0.0.1:70000"}`,
	}
	for _, body := range badPayloads {
		req := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18892/api/settings", bytes.NewBufferString(body))
		req.RemoteAddr = "127.0.0.1:53001"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("PUT /api/settings with %s expected 400, got %d: %s", body, rec.Code, rec.Body.String())
		}
	}

	okBody := `{"allow_lan":true,"access_pin":"654321","public_url":"https://mail.example.com:8443","global_proxy":"127.0.0.1:7890","idle_keepalive_sec":55}`
	okReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18892/api/settings", bytes.NewBufferString(okBody))
	okReq.RemoteAddr = "127.0.0.1:53002"
	okRec := httptest.NewRecorder()
	h.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("valid PUT /api/settings expected 200, got %d: %s", okRec.Code, okRec.Body.String())
	}
	var putResp struct {
		Settings    store.SystemSettings `json:"settings"`
		RequireAuth bool                 `json:"require_auth"`
	}
	if err := json.Unmarshal(okRec.Body.Bytes(), &putResp); err != nil {
		t.Fatal(err)
	}
	if !putResp.RequireAuth {
		t.Fatalf("PUT /api/settings with non-empty access_pin must return require_auth=true")
	}
	if putResp.Settings.GlobalProxy != "http://127.0.0.1:7890" {
		t.Fatalf("expected normalized global_proxy http://127.0.0.1:7890, got %q", putResp.Settings.GlobalProxy)
	}

	// 清空 PIN 后 require_auth 同步恢复 false
	clearBody := `{"allow_lan":true,"access_pin":"","public_url":"","global_proxy":"","idle_keepalive_sec":55}`
	clearReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18892/api/settings", bytes.NewBufferString(clearBody))
	clearReq.RemoteAddr = "127.0.0.1:53003"
	clearRec := httptest.NewRecorder()
	h.ServeHTTP(clearRec, clearReq)
	var clearResp struct {
		RequireAuth bool `json:"require_auth"`
	}
	_ = json.Unmarshal(clearRec.Body.Bytes(), &clearResp)
	if clearResp.RequireAuth {
		t.Fatalf("PUT /api/settings after clearing access_pin must return require_auth=false")
	}
}

func TestServerExportEMLPDFInlinePreviewRestoreAndSpamActions(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18893,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "eml_pdf_actions.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. 创建携带自定义 smtp_host / smtp_port 的账号，校验 JSON API 读写回显
	accBody := bytes.NewBufferString(`{"email":"ops@corp.dev","password":"secret-app-pass","imap_host":"imap.corp.dev","smtp_host":"smtp.corp.dev","smtp_port":587,"enabled":false}`)
	respCreate, err := http.Post(ts.URL+"/api/accounts", "application/json", accBody)
	if err != nil || respCreate.StatusCode != http.StatusCreated {
		t.Fatalf("POST /api/accounts 失败: status=%v, err=%v", respCreate.StatusCode, err)
	}
	var acc store.Account
	_ = json.NewDecoder(respCreate.Body).Decode(&acc)
	_ = respCreate.Body.Close()
	if acc.SMTPHost != "smtp.corp.dev" || acc.SMTPPort != 587 {
		t.Fatalf("API 返回账号 SMTP 覆盖字段异常: %+v", acc)
	}

	pdfPath := filepath.Join(cfg.AttachmentsDir(), "invoice_2026.pdf")
	if err := os.WriteFile(pdfPath, []byte("%PDF-1.7 previewable invoice content"), 0o600); err != nil {
		t.Fatal(err)
	}

	inboxMsgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		Mailbox:        "INBOX",
		UID:            101,
		MessageID:      "inv-101@corp.dev",
		Subject:        "月度云资源账单 PDF",
		FromName:       "云服务账单中心",
		FromAddress:    "billing@cloud.dev",
		ToAddress:      "ops@corp.dev",
		CcAddress:      "finance@corp.dev",
		ReceivedAt:     time.Now().Add(-10 * time.Minute),
		TextBody:       "请预览附件中的月度账单 PDF。",
		HTMLBody:       "<p>请预览附件中的<b>月度账单 PDF</b>。</p>",
		IsRead:         false,
		HasAttachments: true,
		Attachments: []store.Attachment{
			{
				PartID:      "2",
				Filename:    "invoice_2026.pdf",
				ContentType: "application/pdf",
				Size:        36,
				LocalPath:   pdfPath,
			},
			{
				PartID:      "3",
				Filename:    "uncached_offline.zip",
				ContentType: "application/zip",
				Size:        1024,
				LocalPath:   "", // 未缓存附件，验证导出 .eml 时按需回源失败优雅降级不报 500
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	_, _, err = st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		Mailbox:     "Spam",
		UID:         201,
		Subject:     "Spam promo ad",
		FromAddress: "ad@spam.invalid",
		ToAddress:   "ops@corp.dev",
		ReceivedAt:  time.Now().Add(-5 * time.Minute),
		TextBody:    "Unsolicited ad",
		IsRead:      false,
	})
	if err != nil {
		t.Fatal(err)
	}

	// 2. 验证 GET /api/messages/{id}/raw 标准 .eml 导出（包括 manager == nil 离线场景优雅降级）
	offlineSrv := New(cfg, st, nil, hub)
	rawReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18893/api/messages/"+jsonNumber(inboxMsgID)+"/raw", nil)
	rawReq.RemoteAddr = "127.0.0.1:54001"
	rawRec := httptest.NewRecorder()
	offlineSrv.Handler().ServeHTTP(rawRec, rawReq)
	if rawRec.Code != http.StatusOK {
		t.Fatalf("GET /api/messages/{id}/raw 期望 200, 实际 %d: %s", rawRec.Code, rawRec.Body.String())
	}
	if ct := rawRec.Header().Get("Content-Type"); ct != "message/rfc822" {
		t.Fatalf("导出 .eml Content-Type 不符: got=%q, want=message/rfc822", ct)
	}
	wantDisp := `attachment; filename="maillite-` + jsonNumber(inboxMsgID) + `.eml"`
	if disp := rawRec.Header().Get("Content-Disposition"); disp != wantDisp {
		t.Fatalf("导出 .eml Content-Disposition 不符: got=%q, want=%q", disp, wantDisp)
	}
	if nosniff := rawRec.Header().Get("X-Content-Type-Options"); nosniff != "nosniff" {
		t.Fatalf("导出 .eml 缺少 X-Content-Type-Options: nosniff, got=%q", nosniff)
	}
	parsedEML, err := mail.ParseRawMessage(rawRec.Body.Bytes(), t.TempDir(), acc.ID, 500, time.Time{})
	if err != nil {
		t.Fatalf("导出的 .eml 无法被标准 RFC822 解析器读取: %v", err)
	}
	if parsedEML.Subject != "月度云资源账单 PDF" || parsedEML.CcAddress != "finance@corp.dev" || len(parsedEML.Attachments) != 1 {
		t.Fatalf("导出的 .eml 解析结果不符: subj=%q, cc=%q, atts=%d", parsedEML.Subject, parsedEML.CcAddress, len(parsedEML.Attachments))
	}

	// 3. 验证 PDF 原生内联轻预览 (?inline=1) CSP 放行内置阅读器 vs 普通下载严格 sandbox CSP
	detail, err := st.GetMessage(inboxMsgID)
	if err != nil || len(detail.Attachments) < 1 {
		t.Fatalf("GetMessage 失败: %v", err)
	}
	pdfAttID := detail.Attachments[0].ID

	respInlinePDF, err := http.Get(ts.URL + "/api/messages/" + jsonNumber(inboxMsgID) + "/attachments/" + jsonNumber(pdfAttID) + "?inline=1")
	if err != nil || respInlinePDF.StatusCode != http.StatusOK {
		t.Fatalf("GET PDF ?inline=1 失败: %v", err)
	}
	_ = respInlinePDF.Body.Close()
	if gotCT := respInlinePDF.Header.Get("Content-Type"); gotCT != "application/pdf" {
		t.Fatalf("PDF ?inline=1 Content-Type 期望 application/pdf, 实际 %q", gotCT)
	}
	if gotDisp := respInlinePDF.Header.Get("Content-Disposition"); !strings.HasPrefix(gotDisp, "inline;") {
		t.Fatalf("PDF ?inline=1 Content-Disposition 期望 inline, 实际 %q", gotDisp)
	}
	pdfCSP := respInlinePDF.Header.Get("Content-Security-Policy")
	wantPDFCSP := "default-src 'self' blob: data:; object-src 'self' blob:; style-src 'unsafe-inline'; script-src 'none';"
	if pdfCSP != wantPDFCSP || strings.Contains(pdfCSP, "sandbox") {
		t.Fatalf("PDF ?inline=1 CSP 头不符合防白屏规范: got=%q, want=%q", pdfCSP, wantPDFCSP)
	}

	respDownloadPDF, err := http.Get(ts.URL + "/api/messages/" + jsonNumber(inboxMsgID) + "/attachments/" + jsonNumber(pdfAttID))
	if err != nil || respDownloadPDF.StatusCode != http.StatusOK {
		t.Fatalf("GET PDF 普通下载失败: %v", err)
	}
	_ = respDownloadPDF.Body.Close()
	if gotDisp := respDownloadPDF.Header.Get("Content-Disposition"); !strings.HasPrefix(gotDisp, "attachment;") {
		t.Fatalf("PDF 不带 inline=1 时应保持 attachment 下载: got=%q", gotDisp)
	}
	if dlCSP := respDownloadPDF.Header.Get("Content-Security-Policy"); !strings.Contains(dlCSP, "sandbox; default-src 'none'") {
		t.Fatalf("PDF 普通下载应维持严格 sandbox CSP: got=%q", dlCSP)
	}

	// 4. 验证 GET /api/overview 新增统计字段、action="mark_spam_read" 与删除 5 秒 Undo action="restore"
	readOverview := func() store.OverviewCounts {
		r, oErr := http.Get(ts.URL + "/api/overview")
		if oErr != nil || r.StatusCode != http.StatusOK {
			t.Fatalf("GET /api/overview 失败: %v", oErr)
		}
		var payload struct {
			Counts store.OverviewCounts `json:"counts"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		_ = r.Body.Close()
		return payload.Counts
	}

	c0 := readOverview()
	if c0.Total != 1 || c0.Unread != 1 || c0.Spam != 1 || c0.SpamUnread != 1 {
		t.Fatalf("初始 /api/overview 统计异常: %+v", c0)
	}

	// mark_spam_read 仅消除垃圾箱未读，不动主收件箱未读
	respSpamRead, err := http.Post(ts.URL+"/api/messages/actions", "application/json", bytes.NewBufferString(`{"action":"mark_spam_read"}`))
	if err != nil || respSpamRead.StatusCode != http.StatusOK {
		t.Fatalf("POST mark_spam_read 失败: %v", err)
	}
	_ = respSpamRead.Body.Close()
	c1 := readOverview()
	if c1.SpamUnread != 0 || c1.Unread != 1 {
		t.Fatalf("mark_spam_read 后统计不符: %+v", c1)
	}

	// delete -> restore 无损撤销删除
	delReqBody := `{"action":"delete","ids":[` + jsonNumber(inboxMsgID) + `]}`
	respDel, err := http.Post(ts.URL+"/api/messages/actions", "application/json", bytes.NewBufferString(delReqBody))
	if err != nil || respDel.StatusCode != http.StatusOK {
		t.Fatalf("POST delete 失败: %v", err)
	}
	_ = respDel.Body.Close()
	if cDel := readOverview(); cDel.Total != 0 {
		t.Fatalf("删除后 Total 期望为 0, 实际 %+v", cDel)
	}

	resReqBody := `{"action":"restore","ids":[` + jsonNumber(inboxMsgID) + `]}`
	respRes, err := http.Post(ts.URL+"/api/messages/actions", "application/json", bytes.NewBufferString(resReqBody))
	if err != nil || respRes.StatusCode != http.StatusOK {
		t.Fatalf("POST restore 失败: %v", err)
	}
	_ = respRes.Body.Close()
	if cRes := readOverview(); cRes.Total != 1 || cRes.Unread != 1 {
		t.Fatalf("restore 后主收件箱邮件计数未恢复: %+v", cRes)
	}
}

func TestDownloadAttachmentOctetStreamImageFallback(t *testing.T) {
	tmpDir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18898,
		DataDir:    tmpDir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(tmpDir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(tmpDir, "mailbox.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "img@example.com",
		Password: "secret",
		Provider: "custom",
		IMAPHost: "127.0.0.1",
		IMAPPort: 993,
	})
	if err != nil {
		t.Fatal(err)
	}

	pngPath := filepath.Join(cfg.AttachmentsDir(), "shot.png")
	pngBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00}
	if err := os.WriteFile(pngPath, pngBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	svgPath := filepath.Join(cfg.AttachmentsDir(), " sneaky.svg")
	if err := os.WriteFile(svgPath, []byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`), 0o600); err != nil {
		t.Fatal(err)
	}

	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            120,
		Subject:        "Screenshot with octet-stream",
		FromAddress:    "sender@example.com",
		ReceivedAt:     time.Now(),
		HasAttachments: true,
		Attachments: []store.Attachment{
			{
				PartID:      "2",
				Filename:    "screenshot-083132.png",
				ContentType: "application/octet-stream",
				Size:        int64(len(pngBytes)),
				IsInline:    false,
				LocalPath:   pngPath,
			},
			{
				PartID:      "3",
				Filename:    "vector.svg",
				ContentType: "application/octet-stream",
				Size:        46,
				IsInline:    false,
				LocalPath:   svgPath,
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	detail, err := st.GetMessage(msgID)
	if err != nil || len(detail.Attachments) != 2 {
		t.Fatalf("expected 2 attachments, err=%v", err)
	}

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()
	srv := New(cfg, st, mgr, hub)

	// 1. octet-stream 的 .png 请求 ?inline=1 时应安全识别为 image/png 并内联展示
	pngReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18898/api/messages/"+jsonNumber(msgID)+"/attachments/"+jsonNumber(detail.Attachments[0].ID)+"?inline=1", nil)
	pngReq.RemoteAddr = "127.0.0.1:52001"
	pngRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(pngRec, pngReq)
	if pngRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for PNG inline, got %d", pngRec.Code)
	}
	if gotCT := pngRec.Header().Get("Content-Type"); gotCT != "image/png" {
		t.Fatalf("expected Content-Type image/png, got %q", gotCT)
	}
	if gotDisp := pngRec.Header().Get("Content-Disposition"); !strings.HasPrefix(gotDisp, "inline;") {
		t.Fatalf("expected inline Content-Disposition, got %q", gotDisp)
	}
	if gotCC := pngRec.Header().Get("Cache-Control"); !strings.Contains(gotCC, "private") {
		t.Fatalf("expected private Cache-Control header, got %q", gotCC)
	}

	// 2. octet-stream 的 .svg 请求 ?inline=1 时必须维持严格 attachment 下载，禁止内联渲染
	svgReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18898/api/messages/"+jsonNumber(msgID)+"/attachments/"+jsonNumber(detail.Attachments[1].ID)+"?inline=1", nil)
	svgReq.RemoteAddr = "127.0.0.1:52002"
	svgRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(svgRec, svgReq)
	if svgRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for SVG download, got %d", svgRec.Code)
	}
	if gotDisp := svgRec.Header().Get("Content-Disposition"); !strings.HasPrefix(gotDisp, "attachment;") {
		t.Fatalf("expected SVG to remain attachment disposition, got %q", gotDisp)
	}
	if gotCT := svgRec.Header().Get("Content-Type"); !strings.HasPrefix(gotCT, "application/octet-stream") {
		t.Fatalf("expected SVG Content-Type application/octet-stream, got %q", gotCT)
	}
}

func TestDownloadAttachmentVideoInlineAndRangeSupport(t *testing.T) {
	tmpDir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18898,
		DataDir:    tmpDir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(tmpDir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(tmpDir, "mailbox.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "vid@example.com",
		Password: "secret",
		Provider: "custom",
		IMAPHost: "127.0.0.1",
		IMAPPort: 993,
	})
	if err != nil {
		t.Fatal(err)
	}

	mp4Bytes := []byte("0000ftypisom0000mp42-demo-video-stream-payload-0123456789abcdef")
	mp4Path := filepath.Join(cfg.AttachmentsDir(), "PixPin_demo.mp4")
	if err := os.WriteFile(mp4Path, mp4Bytes, 0o600); err != nil {
		t.Fatal(err)
	}
	movPath := filepath.Join(cfg.AttachmentsDir(), "screen.mov")
	if err := os.WriteFile(movPath, mp4Bytes, 0o600); err != nil {
		t.Fatal(err)
	}

	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            121,
		Subject:        "Video recording attachment",
		FromAddress:    "sender@example.com",
		ReceivedAt:     time.Now(),
		HasAttachments: true,
		Attachments: []store.Attachment{
			{
				PartID:      "2",
				Filename:    "PixPin_2026-12-08_21-00-14.mp4",
				ContentType: "application/octet-stream",
				Size:        int64(len(mp4Bytes)),
				LocalPath:   mp4Path,
			},
			{
				PartID:      "3",
				Filename:    "capture.mov",
				ContentType: "",
				Size:        int64(len(mp4Bytes)),
				LocalPath:   movPath,
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	detail, err := st.GetMessage(msgID)
	if err != nil || len(detail.Attachments) != 2 {
		t.Fatalf("expected 2 video attachments, err=%v", err)
	}

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()
	srv := New(cfg, st, mgr, hub)

	mp4URL := "http://127.0.0.1:18898/api/messages/" + jsonNumber(msgID) + "/attachments/" + jsonNumber(detail.Attachments[0].ID)

	// 1. octet-stream 的 .mp4 请求 ?inline=1 时应安全识别为 video/mp4、inline 并返回无脚本媒体 CSP
	inlineReq := httptest.NewRequest(http.MethodGet, mp4URL+"?inline=1", nil)
	inlineReq.RemoteAddr = "127.0.0.1:52011"
	inlineRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(inlineRec, inlineReq)
	if inlineRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for inline MP4, got %d", inlineRec.Code)
	}
	if gotCT := inlineRec.Header().Get("Content-Type"); gotCT != "video/mp4" {
		t.Fatalf("expected video/mp4, got %q", gotCT)
	}
	if gotDisp := inlineRec.Header().Get("Content-Disposition"); !strings.HasPrefix(gotDisp, "inline;") {
		t.Fatalf("expected inline disposition, got %q", gotDisp)
	}
	if csp := inlineRec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "media-src 'self' blob: data:") ||
		!strings.Contains(csp, "script-src 'none'") ||
		!strings.Contains(csp, "base-uri 'none'") ||
		!strings.Contains(csp, "form-action 'none'") ||
		!strings.Contains(csp, "frame-ancestors 'self'") {
		t.Fatalf("unexpected video inline CSP: %q", csp)
	}

	// 2. 支持 HTTP Range 断点续传与进度条拖动（Safari / WKWebView <video> 必需）
	rangeReq := httptest.NewRequest(http.MethodGet, mp4URL+"?inline=1", nil)
	rangeReq.Header.Set("Range", "bytes=0-15")
	rangeReq.RemoteAddr = "127.0.0.1:52012"
	rangeRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rangeRec, rangeReq)
	if rangeRec.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content for Range request, got %d", rangeRec.Code)
	}
	if gotRange := rangeRec.Header().Get("Content-Range"); !strings.HasPrefix(gotRange, "bytes 0-15/") {
		t.Fatalf("unexpected Content-Range: %q", gotRange)
	}
	if rangeRec.Body.String() != string(mp4Bytes[:16]) {
		t.Fatalf("unexpected Range payload: got %q, want %q", rangeRec.Body.String(), string(mp4Bytes[:16]))
	}

	// 3. HEAD 探测请求返回 200 与 Accept-Ranges: bytes
	headReq := httptest.NewRequest(http.MethodHead, mp4URL+"?inline=1", nil)
	headReq.RemoteAddr = "127.0.0.1:52013"
	headRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(headRec, headReq)
	if headRec.Code != http.StatusOK || headRec.Header().Get("Accept-Ranges") != "bytes" {
		t.Fatalf("expected HEAD 200 with Accept-Ranges=bytes, got code=%d accept-ranges=%q", headRec.Code, headRec.Header().Get("Accept-Ranges"))
	}

	// 4. 不带 ?inline=1 时必须维持 attachment 下载
	dlReq := httptest.NewRequest(http.MethodGet, mp4URL, nil)
	dlReq.RemoteAddr = "127.0.0.1:52014"
	dlRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(dlRec, dlReq)
	if dlRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for MP4 download, got %d", dlRec.Code)
	}
	if gotDisp := dlRec.Header().Get("Content-Disposition"); !strings.HasPrefix(gotDisp, "attachment;") {
		t.Fatalf("expected attachment disposition without inline=1, got %q", gotDisp)
	}

	// 5. 空 Content-Type 的 .mov 请求 ?inline=1 识别为 video/quicktime 并带加固视频 CSP
	movBaseURL := "http://127.0.0.1:18898/api/messages/" + jsonNumber(msgID) + "/attachments/" + jsonNumber(detail.Attachments[1].ID)
	movReq := httptest.NewRequest(http.MethodGet, movBaseURL+"?inline=1", nil)
	movReq.RemoteAddr = "127.0.0.1:52015"
	movRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(movRec, movReq)
	if movRec.Code != http.StatusOK || movRec.Header().Get("Content-Type") != "video/quicktime" {
		t.Fatalf("expected MOV inline video/quicktime, got code=%d ct=%q", movRec.Code, movRec.Header().Get("Content-Type"))
	}
	if csp := movRec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "base-uri 'none'") ||
		!strings.Contains(csp, "form-action 'none'") ||
		!strings.Contains(csp, "frame-ancestors 'self'") {
		t.Fatalf("unexpected MOV inline CSP: %q", csp)
	}

	// 6. 空 Content-Type 的 .mov 不带 ?inline=1 下载时，必须保留推断出的 video/quicktime（绝不覆写为空串）且维持 attachment + sandbox CSP
	movDlReq := httptest.NewRequest(http.MethodGet, movBaseURL, nil)
	movDlReq.RemoteAddr = "127.0.0.1:52016"
	movDlRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(movDlRec, movDlReq)
	if movDlRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for MOV attachment download, got %d", movDlRec.Code)
	}
	if gotCT := movDlRec.Header().Get("Content-Type"); gotCT != "video/quicktime" {
		t.Fatalf("expected MOV non-inline download Content-Type video/quicktime, got %q", gotCT)
	}
	if gotDisp := movDlRec.Header().Get("Content-Disposition"); !strings.HasPrefix(gotDisp, "attachment;") {
		t.Fatalf("expected MOV non-inline attachment disposition, got %q", gotDisp)
	}
	if csp := movDlRec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "sandbox") {
		t.Fatalf("expected sandbox CSP for non-inline MOV download, got %q", csp)
	}

	// 7. 越界本地路径与目录内符号链接逃逸必须返回 403 且绝不泄露外部文件内容
	outsideSecretPath := filepath.Join(tmpDir, "outside-secret.txt")
	if err := os.WriteFile(outsideSecretPath, []byte("TOP-SECRET-OUTSIDE-CONTENT"), 0o600); err != nil {
		t.Fatal(err)
	}
	symlinkEscapePath := filepath.Join(cfg.AttachmentsDir(), "escape-link.mp4")
	if err := os.Symlink(outsideSecretPath, symlinkEscapePath); err != nil {
		t.Fatal(err)
	}
	escapeMsgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            122,
		Subject:        "Path traversal guard test",
		FromAddress:    "attacker@example.com",
		ReceivedAt:     time.Now(),
		HasAttachments: true,
		Attachments: []store.Attachment{
			{
				PartID:      "2",
				Filename:    "outside.mp4",
				ContentType: "video/mp4",
				Size:        26,
				LocalPath:   outsideSecretPath,
			},
			{
				PartID:      "3",
				Filename:    "escape-link.mp4",
				ContentType: "video/mp4",
				Size:        26,
				LocalPath:   symlinkEscapePath,
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	escapeDetail, err := st.GetMessage(escapeMsgID)
	if err != nil || len(escapeDetail.Attachments) != 2 {
		t.Fatalf("expected 2 escape test attachments, err=%v", err)
	}
	for idx, att := range escapeDetail.Attachments {
		u := "http://127.0.0.1:18898/api/messages/" + jsonNumber(escapeMsgID) + "/attachments/" + jsonNumber(att.ID) + "?inline=1"
		req := httptest.NewRequest(http.MethodGet, u, nil)
		req.RemoteAddr = "127.0.0.1:52017"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("escape case %d (%s): expected 403 Forbidden, got %d (%s)", idx, att.Filename, rec.Code, rec.Body.String())
		}
		if strings.Contains(rec.Body.String(), "TOP-SECRET-OUTSIDE-CONTENT") {
			t.Fatalf("escape case %d leaked outside file contents", idx)
		}
	}
}

func TestBatchImportAccountsWithDedicatedProxy(t *testing.T) {
	tmp := t.TempDir()
	cfg := &config.Config{
		Host:    "127.0.0.1",
		Port:    18897,
		DataDir: tmp,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDirWithOptions(cfg.DataDir, crypto.VaultOptions{SkipKeychain: true})
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(cfg.DBPath(), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// 注意：此处不挂载真实 mail.Manager 以免对测试假邮箱发起真实公网 IMAP 拨号
	srv := New(cfg, st, nil, notify.NewHub())

	batchPayload := map[string]any{
		"initial_fetch_limit": 20,
		"lines": strings.Join([]string{
			"acc01@gmail.com----abcd efgh ijkl mnop----socks5://u1:p1@198.51.100.10:1080",
			"acc02@outlook.com----outlooksecret----198.51.100.11:8080:resuser:res#pass",
			"acc03@gmail.com abcd efgh ijkl mnop http://198.51.100.12:7890",
			"acc04@gmail.com,appsecret4,direct",
			"acc05@gmail.com----abcd efgh ijkl mnop",
			"badproxy@gmail.com----secret6----ftp://198.51.100.13:21",
		}, "\n"),
	}
	rawBody, _ := json.Marshal(batchPayload)
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18897/api/accounts/batch", bytes.NewReader(rawBody))
	req.RemoteAddr = "127.0.0.1:53001"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://127.0.0.1:18897")
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/accounts/batch expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		CreatedCount int `json:"created_count"`
		FailedCount  int `json:"failed_count"`
		Failed       []struct {
			Line  string `json:"line"`
			Error string `json:"error"`
		} `json:"failed"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode batch response: %v", err)
	}
	if resp.CreatedCount != 5 || resp.FailedCount != 1 {
		t.Fatalf("unexpected counts: created=%d failed=%d (%+v)", resp.CreatedCount, resp.FailedCount, resp.Failed)
	}
	if resp.Failed[0].Line != "badproxy@gmail.com" || strings.Contains(resp.Failed[0].Line, "secret6") {
		t.Fatalf("unexpected failed item masking: %+v", resp.Failed[0])
	}

	accounts, err := st.ListAccounts()
	if err != nil {
		t.Fatal(err)
	}
	byEmail := make(map[string]store.Account, len(accounts))
	for _, a := range accounts {
		byEmail[a.Email] = a
	}

	if a1 := byEmail["acc01@gmail.com"]; a1.ProxyMode != "custom" || a1.CustomProxy != "socks5://u1:p1@198.51.100.10:1080" {
		t.Fatalf("acc01 proxy mismatch: mode=%q proxy=%q", a1.ProxyMode, a1.CustomProxy)
	}
	if a2 := byEmail["acc02@outlook.com"]; a2.ProxyMode != "custom" || a2.CustomProxy != "http://resuser:res%23pass@198.51.100.11:8080" {
		t.Fatalf("acc02 colon-auth proxy mismatch: mode=%q proxy=%q", a2.ProxyMode, a2.CustomProxy)
	}
	if a3 := byEmail["acc03@gmail.com"]; a3.ProxyMode != "custom" || a3.CustomProxy != "http://198.51.100.12:7890" {
		t.Fatalf("acc03 space-separated proxy mismatch: mode=%q proxy=%q", a3.ProxyMode, a3.CustomProxy)
	}
	// 验证 acc03 的带空格 Gmail 密码未被截断污染
	if pwd3, err := vault.Decrypt(byEmail["acc03@gmail.com"].EncryptedPassword); err != nil || pwd3 != "abcdefghijklmnop" {
		t.Fatalf("acc03 normalized secret expected abcdefghijklmnop, got %q (err=%v)", pwd3, err)
	}
	if a4 := byEmail["acc04@gmail.com"]; a4.ProxyMode != "direct" || a4.CustomProxy != "" {
		t.Fatalf("acc04 direct override mismatch: mode=%q proxy=%q", a4.ProxyMode, a4.CustomProxy)
	}
	if a5 := byEmail["acc05@gmail.com"]; a5.ProxyMode != "auto_proxy" || a5.CustomProxy != "" {
		t.Fatalf("acc05 default auto_proxy mismatch: mode=%q proxy=%q", a5.ProxyMode, a5.CustomProxy)
	}
}

func TestServiceEndpointsLoopbackRedactionAndGuards(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:           "0.0.0.0",
		Port:           18892,
		DataDir:        dir,
		DisableKey:     true,
		RequireAuth:    false,
		DesktopManaged: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "mailbox.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	_ = st.SaveSettings(store.SystemSettings{
		AllowLAN: true,
	})

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)

	// 1. 非回环访客查询 /api/service/status 时必须隐藏宿主机 PlistPath 与 BinaryPath
	lanStatusReq := httptest.NewRequest(http.MethodGet, "http://192.168.1.20:18892/api/service/status", nil)
	lanStatusReq.RemoteAddr = "192.168.1.55:54100"
	lanStatusRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(lanStatusRec, lanStatusReq)
	if lanStatusRec.Code != http.StatusOK {
		t.Fatalf("LAN GET /api/service/status expected 200, got %d: %s", lanStatusRec.Code, lanStatusRec.Body.String())
	}
	var lanStatus struct {
		PlistPath  string `json:"plist_path"`
		BinaryPath string `json:"binary_path"`
	}
	if err := json.Unmarshal(lanStatusRec.Body.Bytes(), &lanStatus); err != nil {
		t.Fatalf("decode LAN service status: %v", err)
	}
	if lanStatus.PlistPath != "" || lanStatus.BinaryPath != "" {
		t.Fatalf("expected non-loopback service status paths to be redacted, got plist=%q binary=%q", lanStatus.PlistPath, lanStatus.BinaryPath)
	}

	// 2. 已配置 PIN 登录后：反代/局域网会话查询 /api/service/status 仍隐藏路径，且 POST /api/service/toggle 严格限制本机回环 IP + 回环 Host
	_ = st.SaveSettings(store.SystemSettings{
		AllowLAN:  true,
		AccessPIN: "246810",
	})
	authReq := httptest.NewRequest(http.MethodPost, "http://192.168.1.20:18892/api/lan-auth", bytes.NewBufferString(`{"pin":"246810"}`))
	authReq.RemoteAddr = "192.168.1.55:54102"
	authRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(authRec, authReq)
	if authRec.Code != http.StatusOK || len(authRec.Result().Cookies()) == 0 {
		t.Fatalf("LAN login failed: %d", authRec.Code)
	}
	lanCookie := authRec.Result().Cookies()[0]

	tunnelStatusReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18892/api/service/status", nil)
	tunnelStatusReq.RemoteAddr = "127.0.0.1:54101"
	tunnelStatusReq.Header.Set("X-Forwarded-For", "203.0.113.19")
	tunnelStatusReq.AddCookie(lanCookie)
	tunnelStatusRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(tunnelStatusRec, tunnelStatusReq)
	if tunnelStatusRec.Code != http.StatusOK {
		t.Fatalf("forwarded GET /api/service/status expected 200, got %d: %s", tunnelStatusRec.Code, tunnelStatusRec.Body.String())
	}
	var tunnelStatus struct {
		PlistPath  string `json:"plist_path"`
		BinaryPath string `json:"binary_path"`
	}
	_ = json.Unmarshal(tunnelStatusRec.Body.Bytes(), &tunnelStatus)
	if tunnelStatus.PlistPath != "" || tunnelStatus.BinaryPath != "" {
		t.Fatalf("expected forwarded service status paths to be redacted, got plist=%q binary=%q", tunnelStatus.PlistPath, tunnelStatus.BinaryPath)
	}

	lanToggleReq := httptest.NewRequest(http.MethodPost, "http://192.168.1.20:18892/api/service/toggle", bytes.NewBufferString(`{"enable":true}`))
	lanToggleReq.RemoteAddr = "192.168.1.55:54103"
	lanToggleReq.Header.Set("Content-Type", "application/json")
	lanToggleReq.Header.Set("Origin", "http://192.168.1.20:18892")
	lanToggleReq.AddCookie(lanCookie)
	lanToggleRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(lanToggleRec, lanToggleReq)
	if lanToggleRec.Code != http.StatusForbidden {
		t.Fatalf("expected non-loopback POST /api/service/toggle to return 403, got %d: %s", lanToggleRec.Code, lanToggleRec.Body.String())
	}

	rebindToggleReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18892/api/service/toggle", bytes.NewBufferString(`{"enable":true}`))
	rebindToggleReq.Host = "evil.rebind.example:18892"
	rebindToggleReq.RemoteAddr = "127.0.0.1:54104"
	rebindToggleReq.Header.Set("Content-Type", "application/json")
	rebindToggleRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rebindToggleRec, rebindToggleReq)
	if rebindToggleRec.Code != http.StatusForbidden {
		t.Fatalf("expected non-loopback Host POST /api/service/toggle to return 403, got %d: %s", rebindToggleRec.Code, rebindToggleRec.Body.String())
	}

	// 3. DesktopManaged 托管模式下，本机回环请求启用 CLI LaunchAgent 应返回 409 Conflict
	localToggleReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18892/api/service/toggle", bytes.NewBufferString(`{"enable":true}`))
	localToggleReq.Host = "127.0.0.1:18892"
	localToggleReq.RemoteAddr = "127.0.0.1:54105"
	localToggleReq.Header.Set("Content-Type", "application/json")
	localToggleReq.Header.Set("Origin", "http://127.0.0.1:18892")
	localToggleRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(localToggleRec, localToggleReq)
	if localToggleRec.Code != http.StatusConflict {
		t.Fatalf("expected DesktopManaged enable service toggle to return 409, got %d: %s", localToggleRec.Code, localToggleRec.Body.String())
	}
}

func TestServerTGPrefsAliasRestoresOriginalSenderName(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18892,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "tg_alias.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "owner@example.com",
		Provider: "custom",
		IMAPHost: "imap.example.com",
		IMAPPort: 993,
		Password: "secretpassword",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	if _, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         1,
		FromName:    "Alice Designer",
		FromAddress: "alice@example.com",
		ToAddress:   acc.Email,
		Subject:     "Draft",
		ReceivedAt:  time.Now().UTC(),
	}); err != nil {
		t.Fatalf("SaveMessage 失败: %v", err)
	}

	postPref := func(payload string) map[string]any {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18892/api/tg/prefs", bytes.NewBufferString(payload))
		req.Host = "127.0.0.1:18892"
		req.RemoteAddr = "127.0.0.1:54200"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:18892")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /api/tg/prefs failed (%d): %s", rec.Code, rec.Body.String())
		}
		var out map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal response failed: %v", err)
		}
		return out
	}

	// 1. 设置备注（带 Bidi 控制符，应自动净化并返回新备注作为 sender_name）
	setRes := postPref(`{"sender_key":"alice@example.com","action":"set_alias","custom_name":"设计\u202E伙伴"}`)
	if setRes["custom_name"] != "设计伙伴" || setRes["sender_name"] != "设计伙伴" {
		t.Fatalf("unexpected set_alias response: %+v", setRes)
	}

	// 2. 清空备注：应返回空 custom_name 并恢复最新入站原发件人名
	clearRes := postPref(`{"sender_key":"alice@example.com","action":"clear_alias"}`)
	if clearRes["custom_name"] != "" || clearRes["sender_name"] != "Alice Designer" {
		t.Fatalf("unexpected clear_alias response: %+v", clearRes)
	}

	// 3. 对无入站 from_name 的联系人清空备注：sender_name 为空串
	emptyRes := postPref(`{"sender_key":"nobody@example.com","action":"clear_alias"}`)
	if emptyRes["custom_name"] != "" || emptyRes["sender_name"] != "" {
		t.Fatalf("unexpected clear_alias empty fallback response: %+v", emptyRes)
	}
}

func TestBatchDownloadAttachmentsZipDedupeAndGuards(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18899,
		DataDir:    dir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(cfg.DBPath(), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	srv := New(cfg, st, mgr, hub)

	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "batch@example.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "secret",
	})
	if err != nil {
		t.Fatal(err)
	}

	attDir := cfg.AttachmentsDir()
	p1 := filepath.Join(attDir, "a1.png")
	p2 := filepath.Join(attDir, "a2.png")
	p3 := filepath.Join(attDir, "a3.txt")
	outside := filepath.Join(dir, "secret.txt")
	_ = os.WriteFile(p1, []byte("PNG-DATA-ONE"), 0o644)
	_ = os.WriteFile(p2, []byte("PNG-DATA-TWO"), 0o644)
	_ = os.WriteFile(p3, []byte("NOTES-DATA-THREE"), 0o644)
	_ = os.WriteFile(outside, []byte("TOP-SECRET"), 0o600)

	msg1ID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            501,
		Subject:        "Photos 1",
		FromAddress:    "alice@example.com",
		ReceivedAt:     time.Now(),
		HasAttachments: true,
		Attachments: []store.Attachment{
			{PartID: "2", Filename: "photo.png", ContentType: "image/png", Size: 12, LocalPath: p1},
			{PartID: "3", Filename: "PHOTO.PNG", ContentType: "image/png", Size: 12, LocalPath: p2},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	msg2ID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            502,
		Subject:        "Notes & Escape",
		FromAddress:    "alice@example.com",
		ReceivedAt:     time.Now(),
		HasAttachments: true,
		Attachments: []store.Attachment{
			{PartID: "2", Filename: "notes.txt", ContentType: "text/plain", Size: 16, LocalPath: p3},
			{PartID: "3", Filename: "escape.txt", ContentType: "text/plain", Size: 10, LocalPath: outside},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	d1, err := st.GetMessage(msg1ID)
	if err != nil || len(d1.Attachments) != 2 {
		t.Fatalf("unexpected msg1 detail: err=%v", err)
	}
	d2, err := st.GetMessage(msg2ID)
	if err != nil || len(d2.Attachments) != 2 {
		t.Fatalf("unexpected msg2 detail: err=%v", err)
	}

	postBatch := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18899/api/attachments/batch-download", strings.NewReader(body))
		req.Host = "127.0.0.1:18899"
		req.RemoteAddr = "127.0.0.1:54901"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:18899")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		return rec
	}

	// 1. 跨邮件打包 + 大小写不敏感重名自动编号 + 跳过不存在项
	payload, _ := json.Marshal(map[string]any{
		"archive_name": "album-photos",
		"items": []map[string]any{
			{"message_id": msg1ID, "attachment_id": d1.Attachments[0].ID},
			{"message_id": msg1ID, "attachment_id": d1.Attachments[1].ID},
			{"message_id": msg2ID, "attachment_id": d2.Attachments[0].ID},
			{"message_id": msg1ID, "attachment_id": d1.Attachments[0].ID}, // 重复项自动去重
			{"message_id": 999999, "attachment_id": 888888},               // 不存在项记入 skipped
		},
	})
	rec := postBatch(string(payload))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 ZIP, got %d: %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("expected application/zip, got %q", ct)
	}
	if rec.Header().Get("X-Batch-Included-Count") != "3" || rec.Header().Get("X-Batch-Skipped-Count") != "1" {
		t.Fatalf("unexpected batch count headers: included=%q skipped=%q", rec.Header().Get("X-Batch-Included-Count"), rec.Header().Get("X-Batch-Skipped-Count"))
	}
	if !strings.Contains(rec.Header().Get("Content-Disposition"), "album-photos.zip") {
		t.Fatalf("unexpected Content-Disposition: %q", rec.Header().Get("Content-Disposition"))
	}

	zr, err := zip.NewReader(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatalf("invalid zip payload: %v", err)
	}
	if len(zr.File) != 3 {
		t.Fatalf("expected 3 files in zip, got %d", len(zr.File))
	}
	gotContents := make(map[string]string, 3)
	for _, zf := range zr.File {
		rc, err := zf.Open()
		if err != nil {
			t.Fatal(err)
		}
		raw, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		gotContents[zf.Name] = string(raw)
	}
	if gotContents["photo.png"] != "PNG-DATA-ONE" || gotContents["PHOTO (2).PNG"] != "PNG-DATA-TWO" || gotContents["notes.txt"] != "NOTES-DATA-THREE" {
		t.Fatalf("unexpected zip entries: %+v", gotContents)
	}

	// 2. 越界路径必须返回 403 拒绝且绝不泄露内容
	escapePayload, _ := json.Marshal(map[string]any{
		"items": []map[string]any{
			{"message_id": msg2ID, "attachment_id": d2.Attachments[1].ID},
		},
	})
	recEscape := postBatch(string(escapePayload))
	if recEscape.Code != http.StatusForbidden || strings.Contains(recEscape.Body.String(), "TOP-SECRET") {
		t.Fatalf("expected 403 without leaking secret, got code=%d body=%s", recEscape.Code, recEscape.Body.String())
	}

	// 3. 空参数返回 400
	if recEmpty := postBatch(`{"items":[]}`); recEmpty.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for empty items, got %d", recEmpty.Code)
	}
}

func TestMessageActionsMarkViewReadAndBatch(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18895,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "mark_view_read_actions.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()

	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "owner@example.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "owner pass 1234",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	uid := uint32(0)
	save := func(in store.MessageInsert) int64 {
		t.Helper()
		uid++
		in.AccountID = acc.ID
		in.UID = uid
		if in.ToAddress == "" {
			in.ToAddress = acc.Email
		}
		if in.ReceivedAt.IsZero() {
			in.ReceivedAt = time.Now()
		}
		id, _, sErr := st.SaveMessage(in)
		if sErr != nil {
			t.Fatalf("SaveMessage 失败: %v", sErr)
		}
		return id
	}

	m1 := save(store.MessageInsert{Mailbox: "INBOX", FromName: "Alice", FromAddress: "alice@example.com", Subject: "Project alpha", IsRead: false})
	m2 := save(store.MessageInsert{Mailbox: "INBOX", FromName: "Alice", FromAddress: "alice@example.com", Subject: "Project beta", IsRead: false})
	m3 := save(store.MessageInsert{Mailbox: "INBOX", FromName: "OTP", FromAddress: "otp@service.dev", Subject: "Your OTP code", OTPCode: "654321", IsRead: false})
	m4 := save(store.MessageInsert{Mailbox: "Spam", FromName: "Promo", FromAddress: "promo@spam.dev", Subject: "Spam promo", IsRead: false})
	m5 := save(store.MessageInsert{Mailbox: "INBOX", FromName: "Carol", FromAddress: "carol@partner.dev", Subject: "Partner update", IsRead: false})
	m6 := save(store.MessageInsert{Mailbox: "INBOX", FromName: "Frank", FromAddress: "frank@example.com", Subject: "Unrelated mail", IsRead: false})

	folder, err := st.CreateTGCustomFolder(store.TGCustomFolderInput{
		Name:       "合作伙伴",
		Icon:       "briefcase",
		Color:      "emerald",
		SenderKeys: []string{"carol@partner.dev"},
	})
	if err != nil {
		t.Fatalf("CreateTGCustomFolder 失败: %v", err)
	}

	postAction := func(body string) (int, int) {
		t.Helper()
		resp, pErr := http.Post(ts.URL+"/api/messages/actions", "application/json", bytes.NewBufferString(body))
		if pErr != nil {
			t.Fatalf("POST /api/messages/actions 失败: %v", pErr)
		}
		defer resp.Body.Close()
		var payload struct {
			OK       bool `json:"ok"`
			Affected int  `json:"affected"`
		}
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("POST /api/messages/actions 期望 200, 实际 %d", resp.StatusCode)
		}
		if dErr := json.NewDecoder(resp.Body).Decode(&payload); dErr != nil || !payload.OK {
			t.Fatalf("响应解析异常: payload=%+v, err=%v", payload, dErr)
		}
		return resp.StatusCode, payload.Affected
	}
	isRead := func(id int64) bool {
		t.Helper()
		d, gErr := st.GetMessage(id)
		if gErr != nil {
			t.Fatalf("GetMessage(%d) 失败: %v", id, gErr)
		}
		return d.IsRead
	}
	readOverview := func() store.OverviewCounts {
		t.Helper()
		r, oErr := http.Get(ts.URL + "/api/overview")
		if oErr != nil || r.StatusCode != http.StatusOK {
			t.Fatalf("GET /api/overview 失败: %v", oErr)
		}
		defer r.Body.Close()
		var payload struct {
			Counts store.OverviewCounts `json:"counts"`
		}
		if dErr := json.NewDecoder(r.Body).Decode(&payload); dErr != nil {
			t.Fatalf("overview 解析失败: %v", dErr)
		}
		return payload.Counts
	}

	// 1. mark_view_read + filter=spam：仅标垃圾箱未读
	_, affected := postAction(`{"action":"mark_view_read","account_id":` + jsonNumber(acc.ID) + `,"filter":"spam"}`)
	if affected != 1 || !isRead(m4) {
		t.Fatalf("mark_view_read filter=spam 期望 affected=1 且垃圾邮件已读: affected=%d", affected)
	}
	if c := readOverview(); c.Unread != 5 || c.SpamUnread != 0 {
		t.Fatalf("mark_view_read spam 后统计异常: %+v", c)
	}

	// 2. mark_view_read + search：仅标命中搜索关键词的未读
	_, affected = postAction(`{"action":"mark_view_read","account_id":` + jsonNumber(acc.ID) + `,"search":"Project"}`)
	if affected != 2 || !isRead(m1) || !isRead(m2) || isRead(m3) {
		t.Fatalf("mark_view_read search 结果异常: affected=%d m1=%v m2=%v m3=%v", affected, isRead(m1), isRead(m2), isRead(m3))
	}
	if c := readOverview(); c.Unread != 3 {
		t.Fatalf("mark_view_read search 后统计异常: %+v", c)
	}

	// 3. mark_view_read + folder_id：仅标自定义文件夹内联系人的未读
	_, affected = postAction(`{"action":"mark_view_read","account_id":` + jsonNumber(acc.ID) + `,"folder_id":` + jsonNumber(folder.ID) + `}`)
	if affected != 1 || !isRead(m5) || isRead(m6) {
		t.Fatalf("mark_view_read folder_id 结果异常: affected=%d m5=%v m6=%v", affected, isRead(m5), isRead(m6))
	}
	if c := readOverview(); c.Unread != 2 {
		t.Fatalf("mark_view_read folder_id 后统计异常: %+v", c)
	}

	// 4. mark_view_read 默认收件箱：标剩余主收件箱未读
	_, affected = postAction(`{"action":"mark_view_read","account_id":` + jsonNumber(acc.ID) + `}`)
	if affected != 2 || !isRead(m3) || !isRead(m6) {
		t.Fatalf("mark_view_read 默认收件箱结果异常: affected=%d m3=%v m6=%v", affected, isRead(m3), isRead(m6))
	}
	if c := readOverview(); c.Unread != 0 || c.SpamUnread != 0 {
		t.Fatalf("mark_view_read 默认收件箱后统计异常: %+v", c)
	}

	// 5. 多 id 批量 mark_unread / mark_read / star / delete / restore
	batchIDs := jsonNumber(m1) + `,` + jsonNumber(m2)
	_, affected = postAction(`{"action":"mark_unread","ids":[` + batchIDs + `]}`)
	if affected != 2 || isRead(m1) || isRead(m2) {
		t.Fatalf("批量 mark_unread 异常: affected=%d m1=%v m2=%v", affected, isRead(m1), isRead(m2))
	}
	if c := readOverview(); c.Unread != 2 {
		t.Fatalf("批量 mark_unread 后统计异常: %+v", c)
	}
	_, affected = postAction(`{"action":"mark_read","ids":[` + batchIDs + `]}`)
	if affected != 2 || !isRead(m1) || !isRead(m2) {
		t.Fatalf("批量 mark_read 异常: affected=%d m1=%v m2=%v", affected, isRead(m1), isRead(m2))
	}
	if c := readOverview(); c.Unread != 0 {
		t.Fatalf("批量 mark_read 后统计异常: %+v", c)
	}
	_, affected = postAction(`{"action":"star","ids":[` + batchIDs + `]}`)
	if affected != 2 {
		t.Fatalf("批量 star 期望 affected=2, got=%d", affected)
	}
	for _, id := range []int64{m1, m2} {
		d, gErr := st.GetMessage(id)
		if gErr != nil || !d.IsStarred {
			t.Fatalf("批量 star 后邮件 %d 未加星: %+v, err=%v", id, d, gErr)
		}
	}
	_, affected = postAction(`{"action":"delete","ids":[` + batchIDs + `]}`)
	if affected != 2 {
		t.Fatalf("批量 delete 期望 affected=2, got=%d", affected)
	}
	if c := readOverview(); c.Total != 3 {
		t.Fatalf("批量 delete 后主收件箱总数期望 3, 实际 %+v", c)
	}
	_, affected = postAction(`{"action":"restore","ids":[` + batchIDs + `]}`)
	if affected != 2 {
		t.Fatalf("批量 restore 期望 affected=2, got=%d", affected)
	}
	if c := readOverview(); c.Total != 5 || c.Starred != 2 {
		t.Fatalf("批量 restore 后统计期望恢复, 实际 %+v", c)
	}
}

func TestBatchExportEMLAndMessageAttachmentsAndSendersRead(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18897,
		DataDir:    dir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(cfg.DBPath(), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()
	srv := New(cfg, st, mgr, hub)

	acc, err := st.CreateAccount(store.AccountInput{
		Email:    "batch-extra@example.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "secret",
	})
	if err != nil {
		t.Fatal(err)
	}

	attDir := cfg.AttachmentsDir()
	fA := filepath.Join(attDir, "report-a.txt")
	fB := filepath.Join(attDir, "report-b.txt")
	fInline := filepath.Join(attDir, "inline-logo.png")
	_ = os.WriteFile(fA, []byte("REPORT-A"), 0o644)
	_ = os.WriteFile(fB, []byte("REPORT-B"), 0o644)
	_ = os.WriteFile(fInline, []byte("LOGO"), 0o644)

	msgA, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            701,
		MessageID:      "batch-701@example.com",
		Subject:        "Batch A",
		FromAddress:    "alice@example.com",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now(),
		IsRead:         false,
		HasAttachments: true,
		Attachments: []store.Attachment{
			{PartID: "2", Filename: "report.txt", ContentType: "text/plain", Size: 8, LocalPath: fA},
			{PartID: "3", Filename: "logo.png", ContentType: "image/png", Size: 4, IsInline: true, LocalPath: fInline},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	msgB, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            702,
		MessageID:      "batch-702@example.com",
		Subject:        "Batch B",
		FromAddress:    "bob@example.com",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now(),
		IsRead:         false,
		HasAttachments: true,
		Attachments: []store.Attachment{
			{PartID: "2", Filename: "report.txt", ContentType: "text/plain", Size: 8, LocalPath: fB},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	msgC, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:   acc.ID,
		UID:         703,
		MessageID:   "batch-703@example.com",
		Subject:     "Batch C no attachment",
		FromAddress: "carol@example.com",
		ToAddress:   acc.Email,
		ReceivedAt:  time.Now(),
		IsRead:      true,
	})
	if err != nil {
		t.Fatal(err)
	}

	post := func(path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18897"+path, strings.NewReader(body))
		req.Host = "127.0.0.1:18897"
		req.RemoteAddr = "127.0.0.1:54901"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:18897")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		return rec
	}
	unzip := func(t *testing.T, body []byte) map[string]string {
		t.Helper()
		zr, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
		if err != nil {
			t.Fatalf("invalid zip payload: %v", err)
		}
		out := make(map[string]string, len(zr.File))
		for _, zf := range zr.File {
			rc, err := zf.Open()
			if err != nil {
				t.Fatal(err)
			}
			raw, err := io.ReadAll(rc)
			_ = rc.Close()
			if err != nil {
				t.Fatal(err)
			}
			out[zf.Name] = string(raw)
		}
		return out
	}

	// 1. 批量导出 .eml ZIP：去重 ID、跳过无效 ID、ZIP 内容可解包
	emlPayload, _ := json.Marshal(map[string]any{
		"ids":          []int64{msgA, msgB, msgA, 0, 999999},
		"archive_name": "mail-exports",
	})
	recEML := post("/api/messages/batch-eml", string(emlPayload))
	if recEML.Code != http.StatusOK {
		t.Fatalf("batch-eml expected 200, got %d: %s", recEML.Code, recEML.Body.String())
	}
	if ct := recEML.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("expected application/zip, got %q", ct)
	}
	if recEML.Header().Get("X-Batch-Included-Count") != "2" || recEML.Header().Get("X-Batch-Skipped-Count") != "1" {
		t.Fatalf("unexpected eml batch headers: included=%q skipped=%q", recEML.Header().Get("X-Batch-Included-Count"), recEML.Header().Get("X-Batch-Skipped-Count"))
	}
	if !strings.Contains(recEML.Header().Get("Content-Disposition"), "mail-exports.zip") {
		t.Fatalf("unexpected Content-Disposition: %q", recEML.Header().Get("Content-Disposition"))
	}
	emlFiles := unzip(t, recEML.Body.Bytes())
	if len(emlFiles) != 2 {
		t.Fatalf("expected 2 eml files in zip, got %d", len(emlFiles))
	}
	emlA, ok := emlFiles[fmt.Sprintf("maillite-%d.eml", msgA)]
	if !ok || !strings.Contains(emlA, "Batch A") {
		t.Fatalf("missing or invalid EML A entry: keys=%v content=%q", emlFiles, emlA)
	}
	emlB, ok := emlFiles[fmt.Sprintf("maillite-%d.eml", msgB)]
	if !ok || !strings.Contains(emlB, "Batch B") {
		t.Fatalf("missing or invalid EML B entry: keys=%v content=%q", emlFiles, emlB)
	}
	// 默认压缩包名
	recEMLDefault := post("/api/messages/batch-eml", fmt.Sprintf(`{"ids":[%d,%d]}`, msgA, msgB))
	if recEMLDefault.Code != http.StatusOK || !strings.Contains(recEMLDefault.Header().Get("Content-Disposition"), "maillite-emails-2.zip") {
		t.Fatalf("default archive name mismatch: code=%d cd=%q", recEMLDefault.Code, recEMLDefault.Header().Get("Content-Disposition"))
	}
	// 空 ID 400、全部跳过 404、超限 400
	if rec := post("/api/messages/batch-eml", `{"ids":[0,-1]}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for empty ids, got %d", rec.Code)
	}
	if rec := post("/api/messages/batch-eml", `{"ids":[999999]}`); rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when all skipped, got %d", rec.Code)
	}
	tooMany := make([]int64, 101)
	for i := range tooMany {
		tooMany[i] = int64(i + 1)
	}
	tooManyBody, _ := json.Marshal(map[string]any{"ids": tooMany})
	if rec := post("/api/messages/batch-eml", string(tooManyBody)); rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for >100 ids, got %d", rec.Code)
	}

	// 2. 按 message_ids 打包附件（忽略内联与无附件邮件，重名自动编号）
	attPayload, _ := json.Marshal(map[string]any{
		"message_ids":  []int64{msgA, msgB},
		"archive_name": "mail-batch",
	})
	recAtt := post("/api/attachments/batch-download", string(attPayload))
	if recAtt.Code != http.StatusOK {
		t.Fatalf("batch-download by message_ids expected 200, got %d: %s", recAtt.Code, recAtt.Body.String())
	}
	if recAtt.Header().Get("X-Batch-Included-Count") != "2" {
		t.Fatalf("expected 2 included attachments, got %q", recAtt.Header().Get("X-Batch-Included-Count"))
	}
	attFiles := unzip(t, recAtt.Body.Bytes())
	if len(attFiles) != 2 || attFiles["report.txt"] != "REPORT-A" || attFiles["report (2).txt"] != "REPORT-B" {
		t.Fatalf("unexpected attachment zip entries: %+v", attFiles)
	}
	if _, hasInline := attFiles["logo.png"]; hasInline {
		t.Fatalf("inline attachment should be excluded")
	}
	if rec := post("/api/attachments/batch-download", fmt.Sprintf(`{"message_ids":[%d]}`, msgC)); rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when no downloadable attachments, got %d", rec.Code)
	}

	// 3. mark_senders_read 批量标记多个发件人未读入站邮件
	readBody, _ := json.Marshal(map[string]any{
		"action":      "mark_senders_read",
		"account_id":  acc.ID,
		"sender_keys": []string{"ALICE@example.com", "bob@example.com", "alice@example.com"},
	})
	recRead := post("/api/messages/actions", string(readBody))
	if recRead.Code != http.StatusOK {
		t.Fatalf("mark_senders_read expected 200, got %d: %s", recRead.Code, recRead.Body.String())
	}
	var readResp struct {
		OK       bool `json:"ok"`
		Affected int  `json:"affected"`
	}
	if err := json.Unmarshal(recRead.Body.Bytes(), &readResp); err != nil {
		t.Fatal(err)
	}
	if !readResp.OK || readResp.Affected != 2 {
		t.Fatalf("unexpected mark_senders_read response: %+v", readResp)
	}
	for _, id := range []int64{msgA, msgB} {
		d, gErr := st.GetMessage(id)
		if gErr != nil || !d.IsRead {
			t.Fatalf("message %d should be marked read, err=%v", id, gErr)
		}
	}

	// 4. 自定义文件夹按 sender_keys 批量加入/移出
	folder, err := st.CreateTGCustomFolder(store.TGCustomFolderInput{Name: "批量分组", Icon: "folder", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	folderPath := "/api/tg/folders/" + strconv.FormatInt(folder.ID, 10) + "/membership"
	recAdd := post(folderPath, `{"sender_keys":["Alice@Example.com","bob@example.com","alice@example.com",""],"action":"add"}`)
	if recAdd.Code != http.StatusOK {
		t.Fatalf("tg folder batch add expected 200, got %d: %s", recAdd.Code, recAdd.Body.String())
	}
	var folderResp struct {
		OK       bool `json:"ok"`
		Affected int  `json:"affected"`
	}
	if err := json.Unmarshal(recAdd.Body.Bytes(), &folderResp); err != nil {
		t.Fatal(err)
	}
	if !folderResp.OK || folderResp.Affected != 2 {
		t.Fatalf("unexpected batch add response: %+v", folderResp)
	}
	recRemove := post(folderPath, `{"sender_keys":["alice@example.com"],"action":"remove"}`)
	if recRemove.Code != http.StatusOK {
		t.Fatalf("tg folder batch remove expected 200, got %d: %s", recRemove.Code, recRemove.Body.String())
	}
	folderResp = struct {
		OK       bool `json:"ok"`
		Affected int  `json:"affected"`
	}{}
	if err := json.Unmarshal(recRemove.Body.Bytes(), &folderResp); err != nil {
		t.Fatal(err)
	}
	if !folderResp.OK || folderResp.Affected != 1 {
		t.Fatalf("unexpected batch remove response: %+v", folderResp)
	}
	// 单 sender_key 旧路径保持兼容
	recSingle := post(folderPath, `{"sender_key":"alice@example.com","action":"add"}`)
	if recSingle.Code != http.StatusOK || !strings.Contains(recSingle.Body.String(), `"in_folder":true`) {
		t.Fatalf("legacy single membership failed: code=%d body=%s", recSingle.Code, recSingle.Body.String())
	}

	// 5. handleTGFolderMembership 合并 sender_key + sender_keys、500 上限校验与不存在文件夹 404
	recMerged := post(folderPath, `{"sender_key":"carol@example.com","sender_keys":["bob@example.com","CAROL@example.com"],"action":"add"}`)
	if recMerged.Code != http.StatusOK || !strings.Contains(recMerged.Body.String(), `"affected":2`) {
		t.Fatalf("merged sender_key + sender_keys expected affected=2, got code=%d body=%s", recMerged.Code, recMerged.Body.String())
	}
	tooManySenders := make([]string, maxTGFolderMembershipBatch+1)
	for i := range tooManySenders {
		tooManySenders[i] = fmt.Sprintf("user-%d@example.com", i)
	}
	overLimitBody, _ := json.Marshal(map[string]any{"sender_keys": tooManySenders, "action": "add"})
	if recOver := post(folderPath, string(overLimitBody)); recOver.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when sender_keys > %d, got %d", maxTGFolderMembershipBatch, recOver.Code)
	}
	if recMissing := post("/api/tg/folders/999999/membership", `{"sender_keys":[""],"action":"add"}`); recMissing.Code != http.StatusNotFound {
		t.Fatalf("non-existent folder with empty sender_keys expected 404, got %d body=%s", recMissing.Code, recMissing.Body.String())
	}

	// 6. batch-download 按 message_ids 超过 200 封返回 400
	overMsgIDs := make([]int64, maxBatchDownloadAttachments+1)
	for i := range overMsgIDs {
		overMsgIDs[i] = int64(i + 1)
	}
	overMsgBody, _ := json.Marshal(map[string]any{"message_ids": overMsgIDs})
	if rec := post("/api/attachments/batch-download", string(overMsgBody)); rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for >%d message_ids, got %d", maxBatchDownloadAttachments, rec.Code)
	}

	// 7. 已取消 context 应提前中止 batch-download 与 batch-eml
	for _, ep := range []struct {
		path string
		body string
	}{
		{"/api/attachments/batch-download", fmt.Sprintf(`{"message_ids":[%d]}`, msgA)},
		{"/api/messages/batch-eml", fmt.Sprintf(`{"ids":[%d]}`, msgA)},
	} {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18897"+ep.path, strings.NewReader(ep.body)).WithContext(ctx)
		req.Host = "127.0.0.1:18897"
		req.RemoteAddr = "127.0.0.1:54902"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:18897")
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusRequestTimeout {
			t.Fatalf("%s with canceled ctx expected 408, got %d", ep.path, rec.Code)
		}
	}
}

type failAfterBytesResponseWriter struct {
	header http.Header
	buf    bytes.Buffer
	limit  int
	status int
	failed bool
}

func (f *failAfterBytesResponseWriter) Header() http.Header {
	if f.header == nil {
		f.header = make(http.Header)
	}
	return f.header
}

func (f *failAfterBytesResponseWriter) WriteHeader(code int) {
	f.status = code
}

func (f *failAfterBytesResponseWriter) Write(p []byte) (int, error) {
	if f.failed || f.buf.Len() >= f.limit {
		f.failed = true
		return 0, errors.New("simulated write failure")
	}
	remain := f.limit - f.buf.Len()
	if len(p) > remain {
		_, _ = f.buf.Write(p[:remain])
		f.failed = true
		return remain, errors.New("simulated write failure")
	}
	return f.buf.Write(p)
}

func TestSanitizeBatchFilenameUTF8WindowsReservedAndZipAbort(t *testing.T) {
	// 1. UTF-8 超长汉字文件名按字节预算逐 rune 截断，总字节 <= 180 且保留有效 UTF-8 与扩展名
	longCJK := strings.Repeat("项目验收报告", 20) + ".pdf" // 120 runes = 360 bytes + 4 bytes
	gotCJK := sanitizeBatchAttachmentFilename(longCJK, "fallback.bin")
	if len(gotCJK) > maxSanitizedFilenameBytes {
		t.Fatalf("截断后总字节数超过 %d: len=%d got=%q", maxSanitizedFilenameBytes, len(gotCJK), gotCJK)
	}
	if !utf8.ValidString(gotCJK) || !strings.HasSuffix(gotCJK, ".pdf") {
		t.Fatalf("截断后 UTF-8 非法或丢失扩展名: got=%q", gotCJK)
	}

	// 2. 截断后去掉多余点/空格，绝不生成 .pdf 隐藏文件名
	hiddenDot := strings.Repeat(" .", 110) + ".pdf"
	gotHidden := sanitizeBatchAttachmentFilename(hiddenDot, "fallback.bin")
	if strings.HasPrefix(gotHidden, ".") || gotHidden == ".pdf" {
		t.Fatalf("不应生成隐藏文件名: got=%q", gotHidden)
	}
	onlyDots := ".....pdf"
	if got := sanitizeBatchAttachmentFilename(onlyDots, "fallback.bin"); strings.HasPrefix(got, ".") {
		t.Fatalf("前导点未清洗: got=%q", got)
	}

	// 3. Windows 保留设备名及带扩展名变体全部加 _ 前缀
	reservedCases := map[string]string{
		"CON":        "_CON",
		"con.txt":    "_con.txt",
		"PRN.pdf":    "_PRN.pdf",
		"aux":        "_aux",
		"NUL.tar.gz": "_NUL.tar.gz",
		"COM1.doc":   "_COM1.doc",
		"com9":       "_com9",
		"LPT1.xlsx":  "_LPT1.xlsx",
		"lpt9.png":   "_lpt9.png",
	}
	for input, want := range reservedCases {
		if got := sanitizeBatchAttachmentFilename(input, "fallback.bin"); got != want {
			t.Fatalf("Windows 保留名 %q 清洗异常: got=%q want=%q", input, got, want)
		}
	}
	if got := sanitizeBatchAttachmentFilename("console.txt", "fallback.bin"); got != "console.txt" {
		t.Fatalf("普通文件名不应被误加前缀: got=%q", got)
	}

	// 4. 流式写 ZIP 中途写入失败时不调用 zw.Close() 补合法 EOCD 尾块
	dir := t.TempDir()
	cfg := &config.Config{Host: "127.0.0.1", Port: 18898, DataDir: dir, DisableKey: true}
	_ = cfg.EnsureDirs()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "zip_abort.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()
	srv := New(cfg, st, mgr, hub)

	acc, _ := st.CreateAccount(store.AccountInput{
		Email: "zip@example.com", Provider: "custom", IMAPHost: "imap.example.com", IMAPPort: 993, Password: "secret",
	})
	bigPayload := bytes.Repeat([]byte("Z"), 8192)
	bigFile := filepath.Join(cfg.AttachmentsDir(), "big.bin")
	_ = os.WriteFile(bigFile, bigPayload, 0o600)
	msgID, _, err := st.SaveMessage(store.MessageInsert{
		AccountID:      acc.ID,
		UID:            1,
		Subject:        "Big",
		FromAddress:    "s@example.com",
		ToAddress:      acc.Email,
		ReceivedAt:     time.Now(),
		HasAttachments: true,
		Attachments: []store.Attachment{
			{PartID: "2", Filename: "big.bin", ContentType: "application/octet-stream", Size: int64(len(bigPayload)), LocalPath: bigFile},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18898/api/attachments/batch-download", strings.NewReader(fmt.Sprintf(`{"message_ids":[%d]}`, msgID)))
	req.Host = "127.0.0.1:18898"
	req.RemoteAddr = "127.0.0.1:54909"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://127.0.0.1:18898")
	fw := &failAfterBytesResponseWriter{limit: 64}
	srv.Handler().ServeHTTP(fw, req)
	if _, zErr := zip.NewReader(bytes.NewReader(fw.buf.Bytes()), int64(fw.buf.Len())); zErr == nil {
		t.Fatalf("中途写入失败的响应绝不应成为合法完整 ZIP")
	}
}

func TestHandleSetPowerMode(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18893,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "power_mode.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()
	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	postMode := func(body string) (int, map[string]any) {
		t.Helper()
		resp, pErr := http.Post(ts.URL+"/api/system/power-mode", "application/json", strings.NewReader(body))
		if pErr != nil {
			t.Fatalf("POST /api/system/power-mode 失败: %v", pErr)
		}
		defer resp.Body.Close()
		var payload map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&payload)
		return resp.StatusCode, payload
	}

	status, payload := postMode(`{"mode":"background"}`)
	if status != http.StatusOK {
		t.Fatalf("切换 background 预期 200，实际 %d payload=%v", status, payload)
	}
	if payload["ok"] != true || payload["mode"] != "background" {
		t.Fatalf("background 响应异常: %v", payload)
	}
	if got := mgr.PowerMode(); got != mail.PowerModeBackground {
		t.Fatalf("接口切换后 Manager 应为 background，实际 %q", got)
	}

	status, payload = postMode(`{"mode":"foreground"}`)
	if status != http.StatusOK {
		t.Fatalf("切换 foreground 预期 200，实际 %d payload=%v", status, payload)
	}
	if payload["ok"] != true || payload["mode"] != "foreground" {
		t.Fatalf("foreground 响应异常: %v", payload)
	}
	if got := mgr.PowerMode(); got != mail.PowerModeForeground {
		t.Fatalf("接口切回后 Manager 应为 foreground，实际 %q", got)
	}

	// 大小写与首尾空白应被规范化
	status, payload = postMode(`{"mode":" Background "}`)
	if status != http.StatusOK || payload["mode"] != "background" {
		t.Fatalf("规范化 background 失败: status=%d payload=%v", status, payload)
	}
	if got := mgr.PowerMode(); got != mail.PowerModeBackground {
		t.Fatalf("规范化切换后 Manager 应为 background，实际 %q", got)
	}
	if status, _ := postMode(`{"mode":"foreground"}`); status != http.StatusOK {
		t.Fatalf("恢复 foreground 失败: status=%d", status)
	}

	// 非法 mode 返回 400 且不改变当前模式
	status, payload = postMode(`{"mode":"turbo"}`)
	if status != http.StatusBadRequest {
		t.Fatalf("非法 mode 预期 400，实际 %d payload=%v", status, payload)
	}
	if got := mgr.PowerMode(); got != mail.PowerModeForeground {
		t.Fatalf("非法 mode 不应改变当前模式，实际 %q", got)
	}

	// 空请求体（不允许空体）返回 400
	status, _ = postMode(``)
	if status != http.StatusBadRequest {
		t.Fatalf("空请求体预期 400，实际 %d", status)
	}

	// AllowLAN 免密模式下非回环来源请求必须返回 403
	if err := st.SaveSettings(store.SystemSettings{AllowLAN: true, IdleKeepaliveSec: 55}); err != nil {
		t.Fatalf("SaveSettings 失败: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/system/power-mode", strings.NewReader(`{"mode":"background"}`))
	req.RemoteAddr = "192.168.1.50:54321"
	rec := httptest.NewRecorder()
	srv.handleSetPowerMode(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("AllowLAN 免密非回环请求预期 403，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	if got := mgr.PowerMode(); got != mail.PowerModeForeground {
		t.Fatalf("被拒绝的非回环请求不应改变运行模式，实际 %q", got)
	}
}

func TestSSEWatermarkWatcherSingleton(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18894,
		DataDir:    dir,
		DisableKey: true,
	}
	_ = cfg.EnsureDirs()

	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "sse_watch.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	defer mgr.Stop()
	srv := New(cfg, st, mgr, hub)

	var ticks atomic.Int32
	srv.sseWatchMu.Lock()
	srv.sseWatchTickHook = func() { ticks.Add(1) }
	srv.sseWatchMu.Unlock()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	defer srv.StopSSEWatermarkWatcher()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	waitCond := func(timeout time.Duration, desc string, cond func() bool) {
		t.Helper()
		deadline := time.Now().Add(timeout)
		for time.Now().Before(deadline) {
			if cond() {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("等待超时: %s", desc)
	}

	const clientCount = 4
	var readers sync.WaitGroup
	for i := 0; i < clientCount; i++ {
		req, rErr := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events", nil)
		if rErr != nil {
			t.Fatalf("创建 SSE 请求失败: %v", rErr)
		}
		resp, dErr := http.DefaultClient.Do(req)
		if dErr != nil {
			t.Fatalf("建立 SSE 连接失败: %v", dErr)
		}
		if resp.StatusCode != http.StatusOK {
			_ = resp.Body.Close()
			t.Fatalf("SSE 连接预期 200，实际 %d", resp.StatusCode)
		}
		readers.Add(1)
		go func(body io.ReadCloser) {
			defer readers.Done()
			defer body.Close()
			_, _ = io.Copy(io.Discard, body)
		}(resp.Body)
	}

	waitCond(3*time.Second, "全部 SSE 客户端登记到单例巡检", func() bool {
		srv.sseWatchMu.Lock()
		defer srv.sseWatchMu.Unlock()
		return srv.sseClientCount == clientCount && srv.sseWatchActive
	})
	if got := srv.sseWatermarkInterval(); got != 1500*time.Millisecond {
		t.Fatalf("前台巡检间隔应为 1500ms，实际 %v", got)
	}

	// 多个客户端共享唯一巡检协程：首轮 1500ms 触发后 400ms 内仅应观测到 1 次 tick
	waitCond(3*time.Second, "前台首轮水位巡检触发", func() bool { return ticks.Load() >= 1 })
	time.Sleep(400 * time.Millisecond)
	if got := ticks.Load(); got != 1 {
		t.Fatalf("多个 SSE 客户端应共享单个巡检协程，400ms 内仅应触发 1 次 tick，实际 %d 次", got)
	}

	// 切入后台：巡检间隔应切换为 6s
	if err := mgr.SetPowerMode("background"); err != nil {
		t.Fatalf("切换 background 失败: %v", err)
	}
	srv.NotifyPowerModeChanged()
	if got := srv.sseWatermarkInterval(); got != 6*time.Second {
		t.Fatalf("后台巡检间隔应为 6s，实际 %v", got)
	}
	ticks.Store(0)
	time.Sleep(2200 * time.Millisecond)
	if got := ticks.Load(); got != 0 {
		t.Fatalf("后台 6s 巡检间隔下 2.2s 内不应触发 tick，实际 %d 次", got)
	}

	// 切回前台：巡检间隔恢复 1.5s 并在预期时间内再次触发
	if err := mgr.SetPowerMode("foreground"); err != nil {
		t.Fatalf("切回 foreground 失败: %v", err)
	}
	srv.NotifyPowerModeChanged()
	if got := srv.sseWatermarkInterval(); got != 1500*time.Millisecond {
		t.Fatalf("切回前台后巡检间隔应为 1500ms，实际 %v", got)
	}
	waitCond(3*time.Second, "切回前台后水位巡检恢复触发", func() bool { return ticks.Load() >= 1 })
	time.Sleep(250 * time.Millisecond)
	if got := ticks.Load(); got != 1 {
		t.Fatalf("切回前台后应仅由唯一巡检协程触发 1 次 tick，实际 %d 次", got)
	}

	// 全部客户端断开：巡检计数归零、协程退出
	cancel()
	readers.Wait()
	waitCond(2*time.Second, "全部 SSE 客户端断开后巡检状态归零", func() bool {
		srv.sseWatchMu.Lock()
		defer srv.sseWatchMu.Unlock()
		return srv.sseClientCount == 0 && !srv.sseWatchActive
	})
	srv.sseWatchMu.Lock()
	done := srv.sseWatchDone
	srv.sseWatchMu.Unlock()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("全部 SSE 客户端断开后水位巡检协程未退出")
	}
}
