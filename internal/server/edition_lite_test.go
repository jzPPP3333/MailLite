//go:build lite

package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestLiteEditionPhysicalStrippingAndReadonlyTelegram(t *testing.T) {
	tmp := t.TempDir()
	vault, err := crypto.NewVaultFromDir(tmp, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(tmp, "lite.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, filepath.Join(tmp, "atts"))
	cfg := &config.Config{Host: "127.0.0.1", Port: 18888, DataDir: tmp}
	srv := New(cfg, st, mgr, hub)

	// 1. /api/health 明确返回 edition = "lite"
	hReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/health", nil)
	hReq.RemoteAddr = "127.0.0.1:50000"
	hRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(hRec, hReq)
	var hData map[string]any
	_ = json.Unmarshal(hRec.Body.Bytes(), &hData)
	if hData["edition"] != "lite" {
		t.Fatalf("expected edition=lite, got %v", hData["edition"])
	}

	// 2. 所有外发与在线翻译路由在 Lite 版中均未注册（返回 404）
	strippedRoutes := []string{
		"/api/tg/send",
		"/api/messages/send",
		"/api/outbox",
		"/api/messages/1/translate",
		"/api/notify/test-bark",
		"/api/notify/test-tg",
		"/api/notify/test-ntfy",
		"/api/notify/test-webhook",
		"/api/system/update/check",
		"/api/system/update/apply",
		"/api/settings/totp/setup",
		"/api/settings/totp/enable",
		"/api/settings/totp/disable",
	}
	for _, route := range strippedRoutes {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888"+route, nil)
		req.RemoteAddr = "127.0.0.1:50001"
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("route %s should be 404 in lite edition, got %d", route, rec.Code)
		}
	}

	// 3. 验证 Lite 版完整保留多邮箱聚合只读类 TG 界面路由（/api/tg/threads、/api/tg/messages、/api/tg/prefs）
	disabled := false
	accA, err := st.CreateAccount(store.AccountInput{
		Email:    "alpha@gmail.com",
		Provider: "gmail",
		IMAPHost: "imap.gmail.com",
		IMAPPort: 993,
		Password: "aaaa bbbb cccc dddd",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}
	accB, err := st.CreateAccount(store.AccountInput{
		Email:    "beta@qq.com",
		Provider: "qq",
		IMAPHost: "imap.qq.com",
		IMAPPort: 993,
		Password: "qqauthpassword88",
		Enabled:  &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}

	_, _, _ = st.SaveMessage(store.MessageInsert{
		AccountID:   accA.ID,
		UID:         10,
		Subject:     "GitHub sign-in code",
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "alpha@gmail.com",
		ReceivedAt:  time.Now(),
		TextBody:    "Code: 123456",
		OTPCode:     "123456",
	})
	_, _, _ = st.SaveMessage(store.MessageInsert{
		AccountID:   accB.ID,
		UID:         11,
		Subject:     "GitHub device verification",
		FromName:    "GitHub",
		FromAddress: "noreply@github.com",
		ToAddress:   "beta@qq.com",
		ReceivedAt:  time.Now().Add(time.Second),
		TextBody:    "Code: 654321",
		OTPCode:     "654321",
	})

	tgGetReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/tg/threads?mode=sender", nil)
	tgGetReq.RemoteAddr = "127.0.0.1:50002"
	tgGetRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(tgGetRec, tgGetReq)
	if tgGetRec.Code != http.StatusOK {
		t.Fatalf("expected /api/tg/threads to be 200 in lite edition, got %d", tgGetRec.Code)
	}

	var tgResp struct {
		Senders        []store.SenderThread `json:"senders"`
		OTPBot         store.OTPBotSummary  `json:"otp_bot"`
		CategoryCounts store.CategoryCounts `json:"category_counts"`
	}
	_ = json.Unmarshal(tgGetRec.Body.Bytes(), &tgResp)
	if len(tgResp.Senders) != 1 || tgResp.Senders[0].AccountCount != 2 || tgResp.Senders[0].TotalCount != 2 || tgResp.OTPBot.TotalCount != 2 {
		t.Fatalf("unexpected multi-mailbox sender thread aggregation in lite: %+v / bot=%+v", tgResp.Senders, tgResp.OTPBot)
	}
	if tgResp.Senders[0].Category != "feeds" || tgResp.CategoryCounts.Feeds != 1 || tgResp.CategoryCounts.People != 0 {
		t.Fatalf("unexpected category classification in lite: sender=%+v counts=%+v", tgResp.Senders[0], tgResp.CategoryCounts)
	}

	// 插入一封真人来信，验证 category=people 过滤及 GET /api/tg/triage 在 Lite 模式下可用
	_, _, _ = st.SaveMessage(store.MessageInsert{
		AccountID:   accA.ID,
		UID:         12,
		Subject:     "Lunch tomorrow?",
		FromName:    "Bob",
		FromAddress: "bob@gmail.com",
		ToAddress:   "alpha@gmail.com",
		ReceivedAt:  time.Now().Add(2 * time.Second),
		TextBody:    "Let's meet at noon.",
	})

	peopleReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/tg/threads?mode=sender&category=people", nil)
	peopleReq.RemoteAddr = "127.0.0.1:50005"
	peopleRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(peopleRec, peopleReq)
	if peopleRec.Code != http.StatusOK {
		t.Fatalf("expected /api/tg/threads?category=people to be 200 in lite, got %d", peopleRec.Code)
	}
	var peopleResp struct {
		Senders        []store.SenderThread `json:"senders"`
		Total          int                  `json:"total"`
		CategoryCounts store.CategoryCounts `json:"category_counts"`
	}
	_ = json.Unmarshal(peopleRec.Body.Bytes(), &peopleResp)
	if peopleResp.Total != 1 || len(peopleResp.Senders) != 1 || peopleResp.Senders[0].SenderKey != "bob@gmail.com" {
		t.Fatalf("unexpected people tab result in lite: %+v", peopleResp)
	}
	if peopleResp.CategoryCounts != (store.CategoryCounts{All: 2, People: 1, Feeds: 1}) {
		t.Fatalf("category_counts drifted under category filter in lite: %+v", peopleResp.CategoryCounts)
	}

	triageReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/tg/triage", nil)
	triageReq.RemoteAddr = "127.0.0.1:50006"
	triageRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(triageRec, triageReq)
	if triageRec.Code != http.StatusOK {
		t.Fatalf("expected /api/tg/triage to be 200 in lite edition, got %d", triageRec.Code)
	}
	var triagePlan store.TGTriagePlan
	_ = json.Unmarshal(triageRec.Body.Bytes(), &triagePlan)
	if triagePlan.UnreadOTPCount != 2 || len(triagePlan.FeedSenders) != 1 || triagePlan.TotalCleanable != 3 {
		t.Fatalf("unexpected /api/tg/triage plan in lite: %+v", triagePlan)
	}

	msgReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/tg/messages?sender_key=noreply@github.com", nil)
	msgReq.RemoteAddr = "127.0.0.1:50003"
	msgRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(msgRec, msgReq)
	if msgRec.Code != http.StatusOK {
		t.Fatalf("expected /api/tg/messages to be 200 in lite edition, got %d", msgRec.Code)
	}

	prefReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18888/api/tg/prefs", bytes.NewBufferString(`{"sender_keys":["noreply@github.com","bob@gmail.com"],"action":"pin"}`))
	prefReq.RemoteAddr = "127.0.0.1:50004"
	prefRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(prefRec, prefReq)
	if prefRec.Code != http.StatusOK {
		t.Fatalf("expected /api/tg/prefs to be 200 in lite edition, got %d", prefRec.Code)
	}
	var prefResp struct {
		OK       bool `json:"ok"`
		Affected int  `json:"affected"`
	}
	_ = json.Unmarshal(prefRec.Body.Bytes(), &prefResp)
	if !prefResp.OK || prefResp.Affected != 2 {
		t.Fatalf("expected affected=2 from batch /api/tg/prefs, got %+v", prefResp)
	}

	// 4. 验证 Lite 版完整保留原生 TG 自定义文件夹与场景排序路由
	createFolderReq := httptest.NewRequest(
		http.MethodPost,
		"http://127.0.0.1:18888/api/tg/folders",
		bytes.NewBufferString(`{"name":"VIP 联系人","icon":"star","color":"amber","sender_keys":["bob@gmail.com"]}`),
	)
	createFolderReq.RemoteAddr = "127.0.0.1:50007"
	createFolderRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(createFolderRec, createFolderReq)
	if createFolderRec.Code != http.StatusCreated {
		t.Fatalf("expected POST /api/tg/folders to be 201 in lite edition, got %d (%s)", createFolderRec.Code, createFolderRec.Body.String())
	}
	var createdFolder store.TGCustomFolder
	_ = json.Unmarshal(createFolderRec.Body.Bytes(), &createdFolder)
	if createdFolder.ID <= 0 || createdFolder.ThreadCount != 1 {
		t.Fatalf("unexpected created folder in lite: %+v", createdFolder)
	}

	folderFilterReq := httptest.NewRequest(
		http.MethodGet,
		fmt.Sprintf("http://127.0.0.1:18888/api/tg/threads?mode=sender&folder_id=%d&sort=volume", createdFolder.ID),
		nil,
	)
	folderFilterReq.RemoteAddr = "127.0.0.1:50008"
	folderFilterRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(folderFilterRec, folderFilterReq)
	if folderFilterRec.Code != http.StatusOK {
		t.Fatalf("expected folder-filtered /api/tg/threads to be 200 in lite, got %d", folderFilterRec.Code)
	}
	var folderThreadsResp struct {
		Senders       []store.SenderThread   `json:"senders"`
		Total         int                    `json:"total"`
		CustomFolders []store.TGCustomFolder `json:"custom_folders"`
	}
	_ = json.Unmarshal(folderFilterRec.Body.Bytes(), &folderThreadsResp)
	if folderThreadsResp.Total != 1 || len(folderThreadsResp.Senders) != 1 || folderThreadsResp.Senders[0].SenderKey != "bob@gmail.com" || len(folderThreadsResp.CustomFolders) != 1 {
		t.Fatalf("unexpected folder-filtered threads response in lite: %+v", folderThreadsResp)
	}

	// 验证 Lite 版支持域名后缀通配规则与 PUT /api/tg/folders/reorder 拖拽重排接口
	patFolderReq := httptest.NewRequest(
		http.MethodPost,
		"http://127.0.0.1:18888/api/tg/folders",
		bytes.NewBufferString(`{"name":"GitHub 通知","icon":"code","color":"violet","patterns":["@github.com"]}`),
	)
	patFolderReq.RemoteAddr = "127.0.0.1:50009"
	patFolderRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(patFolderRec, patFolderReq)
	if patFolderRec.Code != http.StatusCreated {
		t.Fatalf("expected pattern folder creation 201 in lite, got %d", patFolderRec.Code)
	}
	var patFolder store.TGCustomFolder
	_ = json.Unmarshal(patFolderRec.Body.Bytes(), &patFolder)
	if patFolder.ThreadCount != 1 || patFolder.UnreadCount != 2 {
		t.Fatalf("unexpected pattern folder counts in lite: %+v", patFolder)
	}

	reorderReq := httptest.NewRequest(
		http.MethodPut,
		"http://127.0.0.1:18888/api/tg/folders/reorder",
		bytes.NewBufferString(fmt.Sprintf(`{"ordered_ids":[%d,%d]}`, patFolder.ID, createdFolder.ID)),
	)
	reorderReq.RemoteAddr = "127.0.0.1:50010"
	reorderRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(reorderRec, reorderReq)
	if reorderRec.Code != http.StatusOK {
		t.Fatalf("expected PUT /api/tg/folders/reorder 200 in lite, got %d (%s)", reorderRec.Code, reorderRec.Body.String())
	}
	var reorderResp struct {
		Folders []store.TGCustomFolder `json:"folders"`
	}
	_ = json.Unmarshal(reorderRec.Body.Bytes(), &reorderResp)
	if len(reorderResp.Folders) != 2 || reorderResp.Folders[0].ID != patFolder.ID {
		t.Fatalf("unexpected reordered folders in lite: %+v", reorderResp.Folders)
	}

	// 5. 验证共享数据目录下 Full 版遗留的 TOTP 配置不会锁死 Lite 版，且在 Lite 保存配置后原 TOTP 密钥完好保留
	if err := st.SaveSettings(store.SystemSettings{
		AllowLAN:         true,
		AccessPIN:        "246810",
		TOTPEnabled:      true,
		TOTPSecret:       "JBSWY3DPEHPK3PXP",
		IdleKeepaliveSec: 55,
	}); err != nil {
		t.Fatal(err)
	}

	lanPageReq := httptest.NewRequest(http.MethodGet, "http://192.168.1.20:18888/tg", nil)
	lanPageReq.RemoteAddr = "192.168.1.88:52001"
	lanPageRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(lanPageRec, lanPageReq)
	if lanPageRec.Code != http.StatusOK {
		t.Fatalf("expected 200 login page on unauth LAN /tg in lite, got %d", lanPageRec.Code)
	}
	if gotCC := lanPageRec.Header().Get("Cache-Control"); gotCC != "no-store, no-cache, must-revalidate" {
		t.Fatalf("expected no-store Cache-Control on PIN login page, got %q", gotCC)
	}
	if bytes.Contains(lanPageRec.Body.Bytes(), []byte(`id="totp"`)) {
		t.Fatalf("lite login page must not prompt for TOTP 2FA input")
	}

	lanAssetReq := httptest.NewRequest(http.MethodGet, "http://192.168.1.20:18888/assets/TelegramApp-abc.js", nil)
	lanAssetReq.RemoteAddr = "192.168.1.88:52002"
	lanAssetRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(lanAssetRec, lanAssetReq)
	if lanAssetRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /assets/* in lite, got %d", lanAssetRec.Code)
	}

	// 仅提交 PIN（不传 totp_code）即可在 Lite 版通过局域网认证并取得有效会话 Cookie
	lanAuthReq := httptest.NewRequest(http.MethodPost, "http://192.168.1.20:18888/api/lan-auth", bytes.NewBufferString(`{"pin":"246810"}`))
	lanAuthReq.RemoteAddr = "192.168.1.88:52003"
	lanAuthRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(lanAuthRec, lanAuthReq)
	if lanAuthRec.Code != http.StatusOK || len(lanAuthRec.Result().Cookies()) == 0 {
		t.Fatalf("lite LAN auth with PIN-only failed when DB had TOTPEnabled=true: code=%d body=%s", lanAuthRec.Code, lanAuthRec.Body.String())
	}
	liteCookie := lanAuthRec.Result().Cookies()[0]

	lanOvReq := httptest.NewRequest(http.MethodGet, "http://192.168.1.20:18888/api/overview", nil)
	lanOvReq.RemoteAddr = "192.168.1.88:52004"
	lanOvReq.AddCookie(liteCookie)
	lanOvRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(lanOvRec, lanOvReq)
	if lanOvRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/overview with lite auth cookie, got %d: %s", lanOvRec.Code, lanOvRec.Body.String())
	}

	getSetReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18888/api/settings", nil)
	getSetReq.RemoteAddr = "127.0.0.1:52005"
	getSetRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(getSetRec, getSetReq)
	var getSetResp struct {
		Settings    store.SystemSettings `json:"settings"`
		RequireAuth bool                 `json:"require_auth"`
	}
	_ = json.Unmarshal(getSetRec.Body.Bytes(), &getSetResp)
	if getSetResp.Settings.TOTPEnabled {
		t.Fatalf("expected settings.totp_enabled=false in lite API response, got true")
	}
	if !getSetResp.RequireAuth {
		t.Fatalf("expected require_auth=true when AccessPIN is set")
	}

	putSetReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:18888/api/settings", bytes.NewBufferString(`{"allow_lan":true,"access_pin":"246810","auto_copy_otp":true,"idle_keepalive_sec":55}`))
	putSetReq.RemoteAddr = "127.0.0.1:52006"
	putSetRec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(putSetRec, putSetReq)
	if putSetRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/settings in lite failed: %d %s", putSetRec.Code, putSetRec.Body.String())
	}
	storedAfter, err := st.GetSettings()
	if err != nil {
		t.Fatal(err)
	}
	if !storedAfter.TOTPEnabled || storedAfter.TOTPSecret != "JBSWY3DPEHPK3PXP" {
		t.Fatalf("saving settings in lite must preserve underlying Full-edition TOTP secret, got enabled=%v secret=%q", storedAfter.TOTPEnabled, storedAfter.TOTPSecret)
	}
}
