package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

type actionsTestEnv struct {
	t      *testing.T
	dir    string
	st     *store.Store
	hub    *notify.Hub
	mgr    *mail.Manager
	srv    *Server
	ts     *httptest.Server
	acc    *store.Account
	msgSeq int
}

func newActionsTestEnv(t *testing.T) *actionsTestEnv {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		Host:       "127.0.0.1",
		Port:       18888,
		DataDir:    dir,
		DisableKey: true,
	}
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatalf("EnsureDirs 失败: %v", err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := store.Open(filepath.Join(dir, "actions.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	settings, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings 失败: %v", err)
	}
	settings.DesktopNotify = false
	settings.BarkEnabled = false
	settings.TGBotEnabled = false
	settings.NtfyEnabled = false
	settings.WebhookEnabled = false
	if err := st.SaveSettings(settings); err != nil {
		t.Fatalf("SaveSettings 失败: %v", err)
	}
	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:       "me@example.com",
		DisplayName: "测试主邮箱",
		Provider:    "custom",
		IMAPHost:    "imap.example.com",
		IMAPPort:    993,
		SMTPHost:    "smtp.example.com",
		SMTPPort:    465,
		Password:    "test-password-123456",
		ProxyMode:   "direct",
		Enabled:     &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	hub := notify.NewHub()
	mgr := mail.NewManager(st, hub, cfg.AttachmentsDir())
	srv := New(cfg, st, mgr, hub)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(func() {
		ts.Close()
		mgr.Stop()
		_ = st.Close()
	})
	return &actionsTestEnv{t: t, dir: dir, st: st, hub: hub, mgr: mgr, srv: srv, ts: ts, acc: acc}
}

func (e *actionsTestEnv) doJSON(method, path string, body any, out any) (int, []byte) {
	e.t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			e.t.Fatalf("序列化请求体失败: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, e.ts.URL+path, reader)
	if err != nil {
		e.t.Fatalf("创建请求失败: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatalf("%s %s 请求失败: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if out != nil && len(bytes.TrimSpace(raw)) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			e.t.Fatalf("%s %s 响应解析失败: %v body=%s", method, path, err, string(raw))
		}
	}
	return resp.StatusCode, raw
}

func (e *actionsTestEnv) saveInbound(subject, body string, events []store.CalendarEventInput) int64 {
	e.t.Helper()
	e.msgSeq++
	receivedAt := time.Now().UTC()
	ins := store.MessageInsert{
		AccountID:      e.acc.ID,
		Mailbox:        "INBOX",
		UID:            uint32(5000 + e.msgSeq),
		MessageID:      fmt.Sprintf("actions-test-%d@example.com", e.msgSeq),
		Subject:        subject,
		FromName:       "Linnea Chen",
		FromAddress:    "linnea.chen@studio-nord.io",
		ToAddress:      e.acc.Email,
		ReceivedAt:     receivedAt,
		Snippet:        body,
		TextBody:       body,
		Direction:      "inbound",
		IsRead:         false,
		RawSize:        int64(len(body)),
		CalendarEvents: events,
	}
	id, inserted, err := e.st.SaveMessage(ins)
	if err != nil || !inserted {
		e.t.Fatalf("SaveMessage 失败: inserted=%v err=%v", inserted, err)
	}
	return id
}

func findMessageSummary(list []store.MessageSummary, id int64) *store.MessageSummary {
	for i := range list {
		if list[i].ID == id {
			return &list[i]
		}
	}
	return nil
}

func TestSnoozeHidesFromInboxAndActionWorkerReturnsUnread(t *testing.T) {
	env := newActionsTestEnv(t)
	msgID := env.saveInbound("设计稿第二轮走查意见", "明天上午一起过一遍设计细节。", nil)

	var before store.OverviewCounts
	before, err := env.st.GetOverviewCountsByAccount(0)
	if err != nil {
		t.Fatalf("读取概览计数失败: %v", err)
	}
	if before.Total != 1 || before.Unread != 1 || before.Snoozed != 0 {
		t.Fatalf("初始概览计数异常: %+v", before)
	}

	until := time.Now().Add(time.Hour).Unix()
	var snoozeResp struct {
		OK      bool                 `json:"ok"`
		Message store.MessageSummary `json:"message"`
	}
	status, raw := env.doJSON(http.MethodPut, fmt.Sprintf("/api/messages/%d/snooze", msgID), map[string]any{
		"until": until,
		"note":  "下午再跟进",
	}, &snoozeResp)
	if status != http.StatusOK || !snoozeResp.OK {
		t.Fatalf("设置稍后处理失败: status=%d body=%s", status, string(raw))
	}
	if snoozeResp.Message.SnoozedUntil != until || snoozeResp.Message.SnoozeNote != "下午再跟进" {
		t.Fatalf("稍后处理字段未生效: %+v", snoozeResp.Message)
	}

	var inbox struct {
		Items []store.MessageSummary `json:"items"`
	}
	env.doJSON(http.MethodGet, "/api/messages?filter=all", nil, &inbox)
	if findMessageSummary(inbox.Items, msgID) != nil {
		t.Fatalf("挂起邮件应从 filter=all 主收件箱隐藏")
	}
	env.doJSON(http.MethodGet, "/api/messages?filter=unread", nil, &inbox)
	if findMessageSummary(inbox.Items, msgID) != nil {
		t.Fatalf("挂起邮件应从 filter=unread 隐藏")
	}
	env.doJSON(http.MethodGet, "/api/messages?filter=snoozed", nil, &inbox)
	inSnoozed := findMessageSummary(inbox.Items, msgID)
	if inSnoozed == nil || inSnoozed.SnoozeNote != "下午再跟进" {
		t.Fatalf("filter=snoozed 应可见并带备注: %+v", inbox.Items)
	}
	senderKey := inSnoozed.SenderKey
	if senderKey == "" {
		t.Fatalf("摘要缺少 SenderKey")
	}
	drill, _, err := env.st.ListMessages(store.MessageQuery{Filter: "all", SenderKey: senderKey, Limit: 20})
	if err != nil || findMessageSummary(drill, msgID) == nil {
		t.Fatalf("联系人下钻应保留稍后处理邮件: err=%v items=%+v", err, drill)
	}

	var after store.OverviewCounts
	after, err = env.st.GetOverviewCountsByAccount(0)
	if err != nil {
		t.Fatalf("读取概览计数失败: %v", err)
	}
	if after.Total != 0 || after.Unread != 0 || after.Snoozed != 1 {
		t.Fatalf("挂起后概览计数应排除挂起邮件: %+v", after)
	}

	var clearResp struct {
		OK      bool                 `json:"ok"`
		Message store.MessageSummary `json:"message"`
	}
	status, raw = env.doJSON(http.MethodDelete, fmt.Sprintf("/api/messages/%d/snooze", msgID), nil, &clearResp)
	if status != http.StatusOK || !clearResp.OK || clearResp.Message.SnoozedUntil != 0 || clearResp.Message.SnoozeNote != "" {
		t.Fatalf("取消稍后处理失败: status=%d body=%s", status, string(raw))
	}
	env.doJSON(http.MethodGet, "/api/messages?filter=all", nil, &inbox)
	if findMessageSummary(inbox.Items, msgID) == nil {
		t.Fatalf("取消稍后处理后邮件应回到主收件箱")
	}

	// 先标已读，再设置一个已到期的稍后处理，验证 action_worker 到点自动回流并重新标未读
	if _, err := env.st.SetMessagesRead([]int64{msgID}, true); err != nil {
		t.Fatalf("标记已读失败: %v", err)
	}
	if _, err := env.st.SetMessageSnooze(msgID, time.Now().Add(-2*time.Second).Unix(), "到期回流"); err != nil {
		t.Fatalf("设置到期稍后处理失败: %v", err)
	}
	if err := env.mgr.Start(); err != nil {
		t.Fatalf("Manager.Start 失败: %v", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	var returned *store.MessageSummary
	for time.Now().Before(deadline) {
		items, _, lErr := env.st.ListMessages(store.MessageQuery{Filter: "all", Limit: 20})
		if lErr == nil {
			if s := findMessageSummary(items, msgID); s != nil && s.SnoozedUntil == 0 && s.SnoozedBackAt > 0 {
				returned = s
				break
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
	if returned == nil {
		t.Fatalf("到期稍后处理邮件未自动回流到主收件箱")
	}
	if returned.IsRead {
		t.Fatalf("回流邮件应自动标记未读: %+v", returned)
	}
	snoozedItems, _, err := env.st.ListMessages(store.MessageQuery{Filter: "snoozed", Limit: 20})
	if err != nil || len(snoozedItems) != 0 {
		t.Fatalf("回流后 filter=snoozed 应为空: err=%v items=%+v", err, snoozedItems)
	}
}

func TestActionWorkerRemindsDueTasksAndEvents(t *testing.T) {
	env := newActionsTestEnv(t)
	if err := env.mgr.Start(); err != nil {
		t.Fatalf("Manager.Start 失败: %v", err)
	}
	now := time.Now().Unix()
	var task store.Task
	status, raw := env.doJSON(http.MethodPost, "/api/tasks", map[string]any{
		"title":     "即时提醒待办",
		"remind_at": now - 5,
	}, &task)
	if status != http.StatusCreated {
		t.Fatalf("创建提醒待办失败: status=%d body=%s", status, string(raw))
	}
	start := now + 600
	var ev store.CalendarEvent
	status, raw = env.doJSON(http.MethodPost, "/api/calendar/events", map[string]any{
		"title":    "15 分钟内开始的会议",
		"start_at": start,
		"end_at":   start + 1800,
	}, &ev)
	if status != http.StatusCreated {
		t.Fatalf("创建会议失败: status=%d body=%s", status, string(raw))
	}
	env.mgr.WakeActionWorker()
	deadline := time.Now().Add(3 * time.Second)
	taskReminded, eventReminded := false, false
	for time.Now().Before(deadline) {
		if got, err := env.st.GetTask(task.ID); err == nil && got.RemindedAt > 0 {
			taskReminded = true
		}
		if got, err := env.st.GetCalendarEvent(ev.ID); err == nil && got.RemindedAt > 0 {
			eventReminded = true
		}
		if taskReminded && eventReminded {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !taskReminded || !eventReminded {
		t.Fatalf("action_worker 未触发到期提醒: taskReminded=%v eventReminded=%v", taskReminded, eventReminded)
	}
}

func TestTasksCRUDMailConvertAndCheckboxMarksRead(t *testing.T) {
	env := newActionsTestEnv(t)
	msgID := env.saveInbound("季度规划确认", "请确认下季度规划并回复。", nil)

	var linked store.Task
	status, raw := env.doJSON(http.MethodPost, "/api/tasks", map[string]any{
		"message_id": msgID,
	}, &linked)
	if status != http.StatusCreated {
		t.Fatalf("邮件转待办失败: status=%d body=%s", status, string(raw))
	}
	if linked.MessageID != msgID || linked.Title != "季度规划确认" || linked.AccountID != env.acc.ID || linked.SenderKey == "" || linked.Status != "open" {
		t.Fatalf("邮件转待办字段未自动带入: %+v", linked)
	}
	if linked.Source != "manual" || linked.Priority != 1 {
		t.Fatalf("待办默认值异常: %+v", linked)
	}

	due := time.Now().Add(3 * time.Hour).Unix()
	remind := time.Now().Add(2 * time.Hour).Unix()
	var standalone store.Task
	status, raw = env.doJSON(http.MethodPost, "/api/tasks", map[string]any{
		"account_id": env.acc.ID,
		"title":      "独立待办",
		"notes":      "整理行动清单",
		"priority":   3,
		"due_at":     due,
		"remind_at":  remind,
	}, &standalone)
	if status != http.StatusCreated || standalone.Title != "独立待办" || standalone.Priority != 3 || standalone.DueAt != due || standalone.RemindAt != remind {
		t.Fatalf("创建独立待办失败: status=%d body=%s", status, string(raw))
	}

	var list struct {
		Items []store.Task `json:"items"`
		Total int          `json:"total"`
	}
	env.doJSON(http.MethodGet, "/api/tasks?status=open&account_id="+fmt.Sprint(env.acc.ID), nil, &list)
	if list.Total != 2 || len(list.Items) != 2 {
		t.Fatalf("open 待办列表应有 2 条: %+v", list)
	}
	counts, err := env.st.GetOverviewCountsByAccount(0)
	if err != nil || counts.TasksOpen != 2 {
		t.Fatalf("tasks_open 应为 2: counts=%+v err=%v", counts, err)
	}

	newTitle := "独立待办（已完成）"
	var patched store.Task
	status, raw = env.doJSON(http.MethodPatch, fmt.Sprintf("/api/tasks/%d", standalone.ID), map[string]any{
		"title":  newTitle,
		"status": "done",
	}, &patched)
	if status != http.StatusOK || patched.Title != newTitle || patched.Status != "done" || patched.CompletedAt <= 0 {
		t.Fatalf("完成独立待办失败: status=%d body=%s", status, string(raw))
	}
	env.doJSON(http.MethodGet, "/api/tasks?status=done", nil, &list)
	if len(list.Items) != 1 || list.Items[0].ID != standalone.ID {
		t.Fatalf("done 列表应仅含已完成待办: %+v", list.Items)
	}

	status, _ = env.doJSON(http.MethodDelete, fmt.Sprintf("/api/tasks/%d", standalone.ID), nil, nil)
	if status != http.StatusOK {
		t.Fatalf("删除待办失败: status=%d", status)
	}
	status, _ = env.doJSON(http.MethodGet, fmt.Sprintf("/api/tasks/%d", standalone.ID), nil, nil) // 未注册 GET 单条应 404/405
	if status == http.StatusOK {
		t.Fatalf("删除后不应仍返回 200")
	}

	// 勾选关联邮件的待办完成后，邮件联动标记已读
	var completedLinked store.Task
	status, raw = env.doJSON(http.MethodPatch, fmt.Sprintf("/api/tasks/%d", linked.ID), map[string]any{
		"status": "done",
	}, &completedLinked)
	if status != http.StatusOK || completedLinked.Status != "done" || completedLinked.CompletedAt <= 0 {
		t.Fatalf("完成邮件待办失败: status=%d body=%s", status, string(raw))
	}
	detail, err := env.st.GetMessage(msgID)
	if err != nil {
		t.Fatalf("读取关联邮件失败: %v", err)
	}
	if !detail.IsRead {
		t.Fatalf("勾选完成待办后关联邮件应联动标记已读: %+v", detail)
	}

	counts, err = env.st.GetOverviewCountsByAccount(0)
	if err != nil || counts.TasksOpen != 0 {
		t.Fatalf("完成后 tasks_open 应为 0: counts=%+v err=%v", counts, err)
	}
}

func TestCalendarICSIngestSequenceConflictsRSVPAndExport(t *testing.T) {
	env := newActionsTestEnv(t)
	base := time.Now().UTC().Truncate(time.Minute)
	orgStart := base.Add(72 * time.Hour)
	orgEnd := orgStart.Add(time.Hour)

	makeICS := func(seq int, title string, start, end time.Time, method string) string {
		header := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
		if method != "" {
			header += "METHOD:" + method + "\r\n"
		}
		return header + fmt.Sprintf("BEGIN:VEVENT\r\nUID:srv-evt-1@example.com\r\nSEQUENCE:%d\r\nDTSTART:%s\r\nDTEND:%s\r\nSUMMARY:%s\r\nDESCRIPTION:入会链接 https://zoom.us/j/123456789\r\nLOCATION:线上\r\nORGANIZER;CN=Linnea Chen:mailto:linnea.chen@studio-nord.io\r\nATTENDEE;CN=我;PARTSTAT=NEEDS-ACTION:mailto:%s\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
			seq, start.UTC().Format("20060102T150405Z"), end.UTC().Format("20060102T150405Z"), title, env.acc.Email)
	}

	evs1, err := mail.ParseICSCalendar([]byte(makeICS(1, "初版评审", orgStart, orgEnd, "REQUEST")))
	if err != nil || len(evs1) != 1 {
		t.Fatalf("解析 ICS 失败: evs=%d err=%v", len(evs1), err)
	}
	msg1 := env.saveInbound("会议邀请：初版评审", "TOP-SECRET-MAIL-BODY 请查收邀请", evs1)

	var list struct {
		Items []store.CalendarEvent `json:"items"`
		Total int                   `json:"total"`
	}
	status, raw := env.doJSON(http.MethodGet, "/api/calendar/events?only_meetings=1", nil, &list)
	if status != http.StatusOK || len(list.Items) != 1 {
		t.Fatalf("ICS 自动入库失败: status=%d body=%s", status, string(raw))
	}
	orgID := list.Items[0].ID
	ev := list.Items[0]
	if ev.MessageID != msg1 || ev.AccountID != env.acc.ID || ev.Title != "初版评审" || ev.Sequence != 1 || ev.MeetingVendor != "zoom" || ev.MeetingURL != "https://zoom.us/j/123456789" {
		t.Fatalf("ICS 入库绑定字段异常: %+v", ev)
	}
	if len(ev.Attendees) != 1 || ev.Attendees[0].Email != env.acc.Email {
		t.Fatalf("ATTENDEE 入库异常: %+v", ev.Attendees)
	}

	// SEQUENCE 2 原地更新同一 UID
	evs2, _ := mail.ParseICSCalendar([]byte(makeICS(2, "更新评审", orgStart.Add(15*time.Minute), orgEnd.Add(15*time.Minute), "REQUEST")))
	msg2 := env.saveInbound("会议更新：评审改期", "TOP-SECRET-MAIL-BODY 改期", evs2)
	env.doJSON(http.MethodGet, "/api/calendar/events?only_meetings=1", nil, &list)
	if len(list.Items) != 1 {
		t.Fatalf("同 UID 高 SEQUENCE 应原地更新不新增: %+v", list.Items)
	}
	if list.Items[0].ID != orgID || list.Items[0].Title != "更新评审" || list.Items[0].Sequence != 2 || list.Items[0].StartAt != orgStart.Add(15*time.Minute).Unix() || list.Items[0].MessageID != msg2 {
		t.Fatalf("SEQUENCE 更新结果异常: %+v", list.Items[0])
	}

	// 较低 SEQUENCE 不应覆盖较新状态
	evsOld, _ := mail.ParseICSCalendar([]byte(makeICS(1, "旧版回退", orgStart, orgEnd, "REQUEST")))
	env.saveInbound("旧邀请", "TOP-SECRET-MAIL-BODY 旧版", evsOld)
	env.doJSON(http.MethodGet, "/api/calendar/events?only_meetings=1", nil, &list)
	if len(list.Items) != 1 || list.Items[0].Title != "更新评审" || list.Items[0].Sequence != 2 {
		t.Fatalf("低 SEQUENCE 不应覆盖新日程: %+v", list.Items)
	}

	// 本地时间冲突检测
	conflictBase := base.Add(10 * time.Minute)
	var evA, evB, evC store.CalendarEvent
	env.doJSON(http.MethodPost, "/api/calendar/events", map[string]any{
		"title":    "冲突A",
		"start_at": conflictBase.Unix(),
		"end_at":   conflictBase.Add(40 * time.Minute).Unix(),
	}, &evA)
	env.doJSON(http.MethodPost, "/api/calendar/events", map[string]any{
		"title":    "冲突B",
		"start_at": conflictBase.Add(20 * time.Minute).Unix(),
		"end_at":   conflictBase.Add(80 * time.Minute).Unix(),
	}, &evB)
	env.doJSON(http.MethodPost, "/api/calendar/events", map[string]any{
		"title":    "无冲突C",
		"start_at": conflictBase.Add(3 * time.Hour).Unix(),
		"end_at":   conflictBase.Add(4 * time.Hour).Unix(),
	}, &evC)
	if evA.ID == 0 || evB.ID == 0 || evC.ID == 0 {
		t.Fatalf("创建冲突测试日程失败: A=%+v B=%+v C=%+v", evA, evB, evC)
	}
	from := conflictBase.Add(-time.Hour).Unix()
	to := conflictBase.Add(5 * time.Hour).Unix()
	var ranged struct {
		Items []store.CalendarEvent `json:"items"`
	}
	env.doJSON(http.MethodGet, fmt.Sprintf("/api/calendar/events?from=%d&to=%d", from, to), nil, &ranged)
	byID := map[int64]store.CalendarEvent{}
	for _, item := range ranged.Items {
		byID[item.ID] = item
	}
	hasConflict := func(item store.CalendarEvent, otherID int64) bool {
		for _, c := range item.Conflicts {
			if c.ID == otherID {
				return true
			}
		}
		return false
	}
	if !hasConflict(byID[evA.ID], evB.ID) || hasConflict(byID[evA.ID], evC.ID) {
		t.Fatalf("冲突A 应仅与冲突B 重叠: %+v", byID[evA.ID].Conflicts)
	}
	if !hasConflict(byID[evB.ID], evA.ID) || len(byID[evC.ID].Conflicts) != 0 {
		t.Fatalf("冲突B/C 检测异常: B=%+v C=%+v", byID[evB.ID].Conflicts, byID[evC.ID].Conflicts)
	}

	// 局部更新与删除
	var patched store.CalendarEvent
	status, raw = env.doJSON(http.MethodPatch, fmt.Sprintf("/api/calendar/events/%d", evC.ID), map[string]any{
		"title": "无冲突C-已改名",
	}, &patched)
	if status != http.StatusOK || patched.Title != "无冲突C-已改名" {
		t.Fatalf("更新日程失败: status=%d body=%s", status, string(raw))
	}
	status, _ = env.doJSON(http.MethodDelete, fmt.Sprintf("/api/calendar/events/%d", evC.ID), nil, nil)
	if status != http.StatusOK {
		t.Fatalf("删除日程失败: status=%d", status)
	}

	// RSVP 更新（不回复）
	var rsvpResp struct {
		OK    bool                `json:"ok"`
		Event store.CalendarEvent `json:"event"`
	}
	status, raw = env.doJSON(http.MethodPost, fmt.Sprintf("/api/calendar/events/%d/rsvp", orgID), map[string]any{
		"status":     "accepted",
		"send_reply": false,
	}, &rsvpResp)
	if status != http.StatusOK || !rsvpResp.OK || rsvpResp.Event.RSVPStatus != "accepted" {
		t.Fatalf("RSVP 更新失败: status=%d body=%s", status, string(raw))
	}

	// cf_inbound 账号即使要求 send_reply 也不应入队回信
	cfAcc, err := env.st.CreateAccount(store.AccountInput{
		Email:       "cfhost@example.com",
		DisplayName: "CF 入站",
		Provider:    store.CFInboundProvider,
		ProxyMode:   "direct",
	})
	if err != nil {
		t.Fatalf("创建 cf_inbound 账号失败: %v", err)
	}
	var cfEvent store.CalendarEvent
	status, raw = env.doJSON(http.MethodPost, "/api/calendar/events", map[string]any{
		"account_id":      cfAcc.ID,
		"title":           "CF 日程",
		"start_at":        base.Add(6 * time.Hour).Unix(),
		"end_at":          base.Add(7 * time.Hour).Unix(),
		"organizer_email": "host@example.com",
	}, &cfEvent)
	if status != http.StatusCreated {
		t.Fatalf("创建 CF 日程失败: status=%d body=%s", status, string(raw))
	}
	var cfRSVP struct {
		OK          bool                `json:"ok"`
		Event       store.CalendarEvent `json:"event"`
		ReplyQueued bool                `json:"reply_queued"`
		ReplyError  string              `json:"reply_error"`
	}
	status, raw = env.doJSON(http.MethodPost, fmt.Sprintf("/api/calendar/events/%d/rsvp", cfEvent.ID), map[string]any{
		"status":     "tentative",
		"send_reply": true,
	}, &cfRSVP)
	if status != http.StatusOK || !cfRSVP.OK || cfRSVP.Event.RSVPStatus != "tentative" || cfRSVP.ReplyQueued {
		t.Fatalf("CF 日程 RSVP 应仅更新状态不回信: status=%d body=%s", status, string(raw))
	}
	if cfRSVP.ReplyError != "Cloudflare 纯入站账号不支持外发邮件，仅更新本地 RSVP 状态" {
		t.Fatalf("CF 日程 RSVP reply_error 异常: %q", cfRSVP.ReplyError)
	}
	queued, err := env.st.ListOutboxItems("", 10)
	if err != nil || len(queued) != 0 {
		t.Fatalf("cf_inbound 账号不应产生 outbox 队列: err=%v len=%d", err, len(queued))
	}

	// 单条 .ics 导出：合法 CRLF 且不包含任何邮件正文
	req, _ := http.NewRequest(http.MethodGet, env.ts.URL+fmt.Sprintf("/api/calendar/events/%d/download.ics", orgID), nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("导出行程请求失败: %v", err)
	}
	exportRaw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("导出状态码=%d body=%s", resp.StatusCode, string(exportRaw))
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "text/calendar") {
		t.Fatalf("导出 Content-Type 错误: %q", ct)
	}
	if cd := resp.Header.Get("Content-Disposition"); !strings.Contains(cd, "attachment") || !strings.Contains(cd, ".ics") {
		t.Fatalf("导出 Content-Disposition 错误: %q", cd)
	}
	exported := string(exportRaw)
	if !strings.HasPrefix(exported, "BEGIN:VCALENDAR\r\n") || !strings.HasSuffix(exported, "END:VCALENDAR\r\n") {
		t.Fatalf("导出 ICS 结构/CRLF 异常: %q", exported)
	}
	if strings.Contains(strings.ReplaceAll(exported, "\r\n", ""), "\n") {
		t.Fatalf("导出 ICS 仅应使用 CRLF 换行")
	}
	for _, want := range []string{"UID:srv-evt-1@example.com", "SEQUENCE:2", "SUMMARY:更新评审", "URL:https://zoom.us/j/123456789", "STATUS:CONFIRMED"} {
		if !strings.Contains(exported, want) {
			t.Fatalf("导出 ICS 缺少 %q:\n%s", want, exported)
		}
	}
	if strings.Contains(exported, "TOP-SECRET-MAIL-BODY") {
		t.Fatalf("导出 ICS 不应包含邮件正文")
	}

	// METHOD:CANCEL 取消后默认列表隐藏，include_cancelled=1 可见
	evsCancel, _ := mail.ParseICSCalendar([]byte(makeICS(3, "已取消评审", orgStart, orgEnd, "CANCEL")))
	env.saveInbound("会议取消", "TOP-SECRET-MAIL-BODY 取消", evsCancel)
	env.doJSON(http.MethodGet, "/api/calendar/events", nil, &list)
	for _, item := range list.Items {
		if item.ID == orgID {
			t.Fatalf("取消日程不应出现在默认列表: %+v", item)
		}
	}
	env.doJSON(http.MethodGet, "/api/calendar/events?include_cancelled=1", nil, &list)
	foundCancelled := false
	for _, item := range list.Items {
		if item.ID == orgID && item.RSVPStatus == "cancelled" && item.Sequence == 3 {
			foundCancelled = true
		}
	}
	if !foundCancelled {
		t.Fatalf("include_cancelled=1 应返回已取消日程: %+v", list.Items)
	}
}

func TestCalendarFeedTokenAuthAndNoBodyLeak(t *testing.T) {
	env := newActionsTestEnv(t)
	now := time.Now().Unix()
	msgID := env.saveInbound("订阅源保密邮件", "FEED-SECRET-BODY-zzz 不应出现在订阅源", nil)

	var openTask store.Task
	env.doJSON(http.MethodPost, "/api/tasks", map[string]any{
		"title":  "订阅源未完成待办",
		"due_at": now + 3600,
	}, &openTask)
	var doneTask store.Task
	env.doJSON(http.MethodPost, "/api/tasks", map[string]any{
		"title":  "订阅源已完成待办",
		"due_at": now + 7200,
	}, &doneTask)
	env.doJSON(http.MethodPatch, fmt.Sprintf("/api/tasks/%d", doneTask.ID), map[string]any{"status": "done"}, nil)

	var event store.CalendarEvent
	status, raw := env.doJSON(http.MethodPost, "/api/calendar/events", map[string]any{
		"message_id": msgID,
		"title":      "订阅会议",
		"start_at":   now + 86400,
		"end_at":     now + 90000,
	}, &event)
	if status != http.StatusCreated {
		t.Fatalf("创建订阅日程失败: status=%d body=%s", status, string(raw))
	}

	var rotated struct {
		OK       bool   `json:"ok"`
		Token    string `json:"token"`
		FeedPath string `json:"feed_path"`
		HasToken bool   `json:"has_calendar_feed_token"`
	}
	status, raw = env.doJSON(http.MethodPost, "/api/settings/calendar-feed/rotate", nil, &rotated)
	if status != http.StatusOK || !rotated.OK || !rotated.HasToken || len(rotated.Token) != 52 || !strings.HasPrefix(rotated.Token, "mhc_") {
		t.Fatalf("轮换日历订阅令牌失败: status=%d body=%s", status, string(raw))
	}
	if rotated.FeedPath != "/cal/"+rotated.Token+".ics" {
		t.Fatalf("feed_path 错误: %q", rotated.FeedPath)
	}
	storedCfg, err := env.st.GetSettings()
	if err != nil || storedCfg.CalendarFeedToken != rotated.Token || !storedCfg.HasCalendarFeedToken {
		t.Fatalf("令牌未加密持久化/解密异常: err=%v cfg=%+v", err, storedCfg)
	}

	var settingsResp struct {
		Settings struct {
			CalendarFeedToken    string `json:"calendar_feed_token"`
			HasCalendarFeedToken bool   `json:"has_calendar_feed_token"`
		} `json:"settings"`
	}
	status, raw = env.doJSON(http.MethodGet, "/api/settings", nil, &settingsResp)
	if status != http.StatusOK {
		t.Fatalf("GET /api/settings 失败: status=%d", status)
	}
	if strings.Contains(string(raw), rotated.Token) {
		t.Fatalf("GET /api/settings 不应回显 calendar_feed_token 明文")
	}
	if settingsResp.Settings.CalendarFeedToken != "" || !settingsResp.Settings.HasCalendarFeedToken {
		t.Fatalf("settings 脱敏标记异常: %+v", settingsResp.Settings)
	}

	status, _ = env.doJSON(http.MethodGet, "/cal/mhc_wrongtoken.ics", nil, nil)
	if status != http.StatusNotFound {
		t.Fatalf("错误令牌应返回 404，实际=%d", status)
	}
	status, _ = env.doJSON(http.MethodGet, "/cal/"+rotated.Token+".ics", nil, nil)
	if status != http.StatusOK {
		t.Fatalf("正确令牌应返回 200，实际=%d", status)
	}
	req, _ := http.NewRequest(http.MethodGet, env.ts.URL+rotated.FeedPath, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("请求日历订阅源失败: %v", err)
	}
	feedBytes, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("日历订阅源状态码=%d", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "text/calendar") {
		t.Fatalf("日历订阅源 Content-Type 错误: %q", ct)
	}
	feed := string(feedBytes)
	for _, want := range []string{
		"BEGIN:VCALENDAR\r\n",
		"SUMMARY:订阅会议\r\n",
		"BEGIN:VTODO\r\n",
		"UID:maillite-task-" + fmt.Sprint(openTask.ID) + "@maillite.local\r\n",
		"SUMMARY:订阅源未完成待办\r\n",
		"END:VTODO\r\n",
		"END:VCALENDAR\r\n",
	} {
		if !strings.Contains(feed, want) {
			t.Fatalf("订阅源缺少 %q:\n%s", want, feed)
		}
	}
	if strings.Contains(feed, "FEED-SECRET-BODY-zzz") || strings.Contains(feed, "订阅源保密邮件") {
		t.Fatalf("订阅源不应包含任何邮件正文/主题内容")
	}
	if strings.Contains(feed, "订阅源已完成待办") {
		t.Fatalf("已完成待办不应出现在订阅源 VTODO 中")
	}
	if strings.Contains(strings.ReplaceAll(feed, "\r\n", ""), "\n") {
		t.Fatalf("订阅源 ICS 必须使用 CRLF 换行")
	}
}
