package mail

import (
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/store"
)

func TestParseICSCalendarUnfoldUTCAndTZID(t *testing.T) {
	raw := "\ufeffBEGIN:VCALENDAR\r\n" +
		"VERSION:2.0\r\n" +
		"METHOD:REQUEST\r\n" +
		"BEGIN:VTIMEZONE\r\n" +
		"TZID:Asia/Shanghai\r\n" +
		"END:VTIMEZONE\r\n" +
		"BEGIN:VEVENT\r\n" +
		"UID:evt-utc-1@example.com\r\n" +
		"SEQUENCE:3\r\n" +
		"DTSTART:20270115T090000Z\r\n" +
		"DTEND:20270115T100000Z\r\n" +
		"SUMMARY:MailLite v1.4 \r\n" +
		" 行动中心评审\r\n" +
		"DESCRIPTION:第一行\\, 含逗号\\; 含分号\\n第二行\r\n" +
		"LOCATION:腾讯会议 https://meeting.tencent.com/dm/abc?code=1\r\n" +
		"ORGANIZER;CN=\"Linnea Chen\":mailto:linnea.chen@studio-nord.io\r\n" +
		"ATTENDEE;CN=张三;PARTSTAT=ACCEPTED;ROLE=REQ-PARTICIPANT:mailto:zhang@example.com\r\n" +
		"ATTENDEE;CN=Bob;PARTSTAT=TENTATIVE:mailto:bob@example.com\r\n" +
		"BEGIN:VALARM\r\n" +
		"ACTION:DISPLAY\r\n" +
		"DESCRIPTION:不应覆盖日程描述\r\n" +
		"TRIGGER:-PT10M\r\n" +
		"END:VALARM\r\n" +
		"END:VEVENT\r\n" +
		"BEGIN:VEVENT\r\n" +
		"UID:evt-tz-2@example.com\r\n" +
		"DTSTART;TZID=Asia/Shanghai:20270301T093000\r\n" +
		"DTEND;TZID=Asia/Shanghai:20270301T103000\r\n" +
		"SUMMARY:上海时区会议\r\n" +
		"END:VEVENT\r\n" +
		"BEGIN:VEVENT\r\n" +
		"UID:evt-allday-3@example.com\r\n" +
		"DTSTART;VALUE=DATE:20270401\r\n" +
		"DTEND;VALUE=DATE:20270403\r\n" +
		"SUMMARY:全天活动\r\n" +
		"END:VEVENT\r\n" +
		"BEGIN:VEVENT\r\n" +
		"UID:evt-duration-4@example.com\r\n" +
		"DTSTART:20270501T080000Z\r\n" +
		"DURATION:PT1H30M\r\n" +
		"SUMMARY:持续时长会议\r\n" +
		"END:VEVENT\r\n" +
		"END:VCALENDAR\r\n"

	events, err := ParseICSCalendar([]byte(raw))
	if err != nil {
		t.Fatalf("解析 ICS 失败: %v", err)
	}
	if len(events) != 4 {
		t.Fatalf("应解析出 4 个 VEVENT，实际=%d", len(events))
	}

	ev := events[0]
	if ev.ICSUID != "evt-utc-1@example.com" || ev.Sequence != 3 || ev.Method != "REQUEST" {
		t.Fatalf("UID/SEQUENCE/METHOD 解析错误: %+v", ev)
	}
	if ev.Title != "MailLite v1.4 行动中心评审" {
		t.Fatalf("折行 SUMMARY 展开错误: %q", ev.Title)
	}
	if !strings.Contains(ev.Description, "第一行, 含逗号; 含分号\n第二行") || strings.Contains(ev.Description, "不应覆盖") {
		t.Fatalf("DESCRIPTION 转义/VALARM 隔离错误: %q", ev.Description)
	}
	wantStart := time.Date(2027, 1, 15, 9, 0, 0, 0, time.UTC).Unix()
	wantEnd := time.Date(2027, 1, 15, 10, 0, 0, 0, time.UTC).Unix()
	if ev.StartAt != wantStart || ev.EndAt != wantEnd || ev.AllDay {
		t.Fatalf("UTC DTSTART/DTEND 解析错误: start=%d end=%d allDay=%v", ev.StartAt, ev.EndAt, ev.AllDay)
	}
	if ev.Timezone != "UTC" {
		t.Fatalf("UTC 时区标识错误: %q", ev.Timezone)
	}
	if ev.MeetingVendor != "tencent_meeting" || ev.MeetingURL != "https://meeting.tencent.com/dm/abc?code=1" {
		t.Fatalf("会议链接提取错误: vendor=%q url=%q", ev.MeetingVendor, ev.MeetingURL)
	}
	if ev.OrganizerName != "Linnea Chen" || ev.OrganizerEmail != "linnea.chen@studio-nord.io" {
		t.Fatalf("ORGANIZER 解析错误: %q <%q>", ev.OrganizerName, ev.OrganizerEmail)
	}
	if len(ev.Attendees) != 2 || ev.Attendees[0].Email != "zhang@example.com" || ev.Attendees[0].Status != "accepted" || ev.Attendees[1].Status != "tentative" {
		t.Fatalf("ATTENDEE 解析错误: %+v", ev.Attendees)
	}
	if ev.Source != "ics" || ev.RSVPStatus != "none" {
		t.Fatalf("Source/RSVP 默认值错误: %+v", ev)
	}

	tzEv := events[1]
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("加载时区失败: %v", err)
	}
	tzStart := time.Date(2027, 3, 1, 9, 30, 0, 0, loc).Unix()
	tzEnd := time.Date(2027, 3, 1, 10, 30, 0, 0, loc).Unix()
	if tzEv.StartAt != tzStart || tzEv.EndAt != tzEnd || tzEv.Timezone != "Asia/Shanghai" || tzEv.AllDay {
		t.Fatalf("TZID 时区解析错误: %+v wantStart=%d wantEnd=%d", tzEv, tzStart, tzEnd)
	}

	allDayEv := events[2]
	dayStart := time.Date(2027, 4, 1, 0, 0, 0, 0, time.Local).Unix()
	dayEnd := time.Date(2027, 4, 3, 0, 0, 0, 0, time.Local).Unix()
	if !allDayEv.AllDay || allDayEv.StartAt != dayStart || allDayEv.EndAt != dayEnd {
		t.Fatalf("全天事件解析错误: %+v wantStart=%d wantEnd=%d", allDayEv, dayStart, dayEnd)
	}

	durEv := events[3]
	if durEv.StartAt != time.Date(2027, 5, 1, 8, 0, 0, 0, time.UTC).Unix() || durEv.EndAt-durEv.StartAt != 5400 {
		t.Fatalf("DURATION 解析错误: %+v", durEv)
	}
}

func TestParseICSCalendarMethodCancelAndEmpty(t *testing.T) {
	raw := "BEGIN:VCALENDAR\r\nMETHOD:CANCEL\r\nBEGIN:VEVENT\r\nUID:cancel-1@example.com\r\nSEQUENCE:7\r\nDTSTART:20270601T020000Z\r\nSUMMARY:已取消评审\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	events, err := ParseICSCalendar([]byte(raw))
	if err != nil || len(events) != 1 {
		t.Fatalf("METHOD:CANCEL 解析失败: events=%d err=%v", len(events), err)
	}
	if events[0].Method != "CANCEL" || events[0].RSVPStatus != "cancelled" || events[0].Sequence != 7 {
		t.Fatalf("取消事件应标记 cancelled: %+v", events[0])
	}
	if events[0].EndAt <= events[0].StartAt {
		t.Fatalf("缺少 DTEND 应自动补默认时长: %+v", events[0])
	}

	if got, err := ParseICSCalendar([]byte("   ")); err != nil || len(got) != 0 {
		t.Fatalf("空 ICS 应返回空列表且无错误: got=%v err=%v", got, err)
	}
	if got, err := ParseICSCalendar([]byte("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n")); err != nil || len(got) != 0 {
		t.Fatalf("无 VEVENT 应返回空列表: got=%v err=%v", got, err)
	}
}

func TestExtractMeetingLinkPlatforms(t *testing.T) {
	cases := []struct {
		name       string
		input      string
		wantURL    string
		wantVendor string
	}{
		{"zoom", "会议链接：https://us02web.zoom.us/j/8800112233?pwd=abc.", "https://us02web.zoom.us/j/8800112233?pwd=abc", "zoom"},
		{"teams", "Join https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=x，谢谢", "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=x", "teams"},
		{"google_meet", "Meet: https://meet.google.com/abc-defg-hij)", "https://meet.google.com/abc-defg-hij", "google_meet"},
		{"tencent_meeting", "点击 https://meeting.tencent.com/dm/AbCdEf12 入会", "https://meeting.tencent.com/dm/AbCdEf12", "tencent_meeting"},
		{"feishu", "飞书会议 https://vc.feishu.cn/j/123456789", "https://vc.feishu.cn/j/123456789", "feishu"},
		{"dingtalk", "钉钉 https://meeting.dingtalk.com/app?roomCode=12345&isAuditor=0", "https://meeting.dingtalk.com/app?roomCode=12345&isAuditor=0", "dingtalk"},
		{"webex", "Webex: https://acme.webex.com/acme/j.php?MTID=m123;", "https://acme.webex.com/acme/j.php?MTID=m123", "webex"},
		{"html_amp", `<a href="https://meeting.tencent.com/dm/xyz?from=a&amp;lang=zh">入会</a>`, "https://meeting.tencent.com/dm/xyz?from=a&lang=zh", "tencent_meeting"},
		{"none", "https://example.com/meeting", "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotURL, gotVendor := ExtractMeetingLink(tc.input)
			if gotURL != tc.wantURL || gotVendor != tc.wantVendor {
				t.Fatalf("ExtractMeetingLink(%q) = (%q,%q), want (%q,%q)", tc.input, gotURL, gotVendor, tc.wantURL, tc.wantVendor)
			}
		})
	}

	recv := time.Date(2026, 12, 30, 10, 0, 0, 0, time.UTC)
	ev := extractLinkMeetingEvent("项目周会", "加入：https://zoom.us/j/123456789", "", recv)
	if ev == nil || ev.Source != "link_extract" || ev.MeetingVendor != "zoom" || ev.MeetingURL != "https://zoom.us/j/123456789" || ev.StartAt != recv.Unix() || ev.Title != "项目周会" {
		t.Fatalf("link_extract 日程构造错误: %+v", ev)
	}
	if nilEv := extractLinkMeetingEvent("无链接", "纯文本", "", recv); nilEv != nil {
		t.Fatalf("无会议链接不应生成日程: %+v", nilEv)
	}
}

func TestBuildRSVPReplyICS(t *testing.T) {
	start := time.Date(2027, 1, 15, 9, 0, 0, 0, time.UTC)
	ev := store.CalendarEvent{
		ID:             42,
		ICSUID:         "evt-rsvp-1@example.com",
		Sequence:       2,
		Title:          "评审, 第一场; 重点",
		StartAt:        start.Unix(),
		EndAt:          start.Add(30 * time.Minute).Unix(),
		OrganizerName:  "Linnea Chen",
		OrganizerEmail: "linnea.chen@studio-nord.io",
		Description:    "机密邮件正文不应出现在回复中",
	}
	now := time.Date(2026, 12, 30, 3, 4, 5, 0, time.UTC)
	ics := BuildRSVPReplyICS(ev, "me@example.com", "accepted", now)

	if !strings.HasSuffix(ics, "END:VCALENDAR\r\n") {
		t.Fatalf("ICS 回复应以 CRLF 结尾: %q", ics[len(ics)-20:])
	}
	if strings.Contains(strings.ReplaceAll(ics, "\r\n", ""), "\n") {
		t.Fatalf("ICS 回复必须仅使用 CRLF 换行")
	}
	for _, want := range []string{
		"BEGIN:VCALENDAR\r\n",
		"METHOD:REPLY\r\n",
		"UID:evt-rsvp-1@example.com\r\n",
		"SEQUENCE:2\r\n",
		"DTSTAMP:20261230T030405Z\r\n",
		"DTSTART:20270115T090000Z\r\n",
		"ORGANIZER;CN=Linnea Chen:mailto:linnea.chen@studio-nord.io\r\n",
		"ATTENDEE;PARTSTAT=ACCEPTED;ROLE=REQ-PARTICIPANT:mailto:me@example.com\r\n",
		"SUMMARY:评审\\, 第一场\\; 重点\r\n",
		"END:VEVENT\r\n",
		"END:VCALENDAR\r\n",
	} {
		if !strings.Contains(ics, want) {
			t.Fatalf("RSVP 回复缺少 %q:\n%s", want, ics)
		}
	}
	if strings.Contains(ics, "机密邮件正文") || strings.Contains(ics, "DESCRIPTION:") {
		t.Fatalf("RSVP 回复不应包含邮件正文或日程描述: %s", ics)
	}

	declined := BuildRSVPReplyICS(ev, "me@example.com", "declined", now)
	if !strings.Contains(declined, "PARTSTAT=DECLINED") {
		t.Fatalf("declined 映射错误: %s", declined)
	}
	tentative := BuildRSVPReplyICS(ev, "me@example.com", "tentative", now)
	if !strings.Contains(tentative, "PARTSTAT=TENTATIVE") {
		t.Fatalf("tentative 映射错误: %s", tentative)
	}
}

func TestParseRawMessageExtractsICSCalendarAndLinkFallback(t *testing.T) {
	icsBody := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:raw-ics-1@example.com\r\nSEQUENCE:1\r\nDTSTART:20270201T060000Z\r\nDTEND:20270201T070000Z\r\nSUMMARY:周会邀请\r\nDESCRIPTION:Zoom 入会 https://zoom.us/j/99887766\r\nORGANIZER;CN=Host:mailto:host@example.com\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	rawMail := "From: Host <host@example.com>\r\n" +
		"To: me@example.com\r\n" +
		"Subject: 周会邀请\r\n" +
		"Date: Wed, 30 Dec 2026 08:00:00 +0800\r\n" +
		"Message-ID: <raw-ics-mail@example.com>\r\n" +
		"MIME-Version: 1.0\r\n" +
		"Content-Type: multipart/mixed; boundary=\"b1\"\r\n\r\n" +
		"--b1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n请查收日程邀请。\r\n" +
		"--b1\r\nContent-Type: text/calendar; method=REQUEST; charset=utf-8\r\nContent-Disposition: inline; filename=\"invite.ics\"\r\n\r\n" + icsBody + "\r\n" +
		"--b1--\r\n"
	fallback := time.Date(2026, 12, 30, 0, 0, 0, 0, time.UTC)
	parsed, err := ParseRawMessage([]byte(rawMail), t.TempDir(), 1, 501, fallback)
	if err != nil {
		t.Fatalf("解析含 ICS 邮件失败: %v", err)
	}
	if len(parsed.CalendarEvents) != 1 {
		t.Fatalf("应解析出 1 条 ICS 日程，实际=%d", len(parsed.CalendarEvents))
	}
	ev := parsed.CalendarEvents[0]
	if ev.Source != "ics" || ev.ICSUID != "raw-ics-1@example.com" || ev.Title != "周会邀请" || ev.MeetingVendor != "zoom" || ev.MeetingURL != "https://zoom.us/j/99887766" {
		t.Fatalf("邮件内 ICS 解析结果异常: %+v", ev)
	}

	linkMail := "From: Host <host@example.com>\r\n" +
		"To: me@example.com\r\n" +
		"Subject: 线上同步\r\n" +
		"Date: Wed, 30 Dec 2026 09:30:00 +0800\r\n" +
		"Message-ID: <link-mail@example.com>\r\n" +
		"MIME-Version: 1.0\r\n" +
		"Content-Type: text/html; charset=utf-8\r\n\r\n" +
		"<html><body><p>点击入会：<a href=\"https://meeting.tencent.com/dm/linkOnly123\">腾讯会议</a></p></body></html>"
	parsedLink, err := ParseRawMessage([]byte(linkMail), t.TempDir(), 1, 502, fallback)
	if err != nil {
		t.Fatalf("解析含会议链接邮件失败: %v", err)
	}
	if len(parsedLink.CalendarEvents) != 1 {
		t.Fatalf("无 ICS 含会议链接应生成 1 条 link_extract 日程，实际=%d", len(parsedLink.CalendarEvents))
	}
	linkEv := parsedLink.CalendarEvents[0]
	if linkEv.Source != "link_extract" || linkEv.MeetingVendor != "tencent_meeting" || linkEv.MeetingURL != "https://meeting.tencent.com/dm/linkOnly123" {
		t.Fatalf("link_extract 解析结果异常: %+v", linkEv)
	}
	if linkEv.StartAt != parsedLink.ReceivedAt.Unix() {
		t.Fatalf("link_extract start_at 应取邮件接收时间: got=%d received=%d", linkEv.StartAt, parsedLink.ReceivedAt.Unix())
	}
}