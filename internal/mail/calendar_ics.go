package mail

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"mailbox-hub/internal/store"
)

type icsContentLine struct {
	Name   string
	Params map[string]string
	Value  string
}

type meetingLinkPattern struct {
	vendor string
	re     *regexp.Regexp
}

var meetingLinkPatterns = []meetingLinkPattern{
	{"zoom", regexp.MustCompile(`(?i)https?://[a-z0-9.-]*zoom\.us/j/[^\s<>"'` + "`" + `，。；：！？）】》]+`)},
	{"teams", regexp.MustCompile(`(?i)https?://teams\.microsoft\.com/l/meetup-join/[^\s<>"'` + "`" + `，。；：！？）】》]+`)},
	{"google_meet", regexp.MustCompile(`(?i)https?://meet\.google\.com/[a-z0-9?=&/_-]+`)},
	{"tencent_meeting", regexp.MustCompile(`(?i)https?://meeting\.tencent\.com/[^\s<>"'` + "`" + `，。；：！？）】》]+`)},
	{"feishu", regexp.MustCompile(`(?i)https?://vc\.feishu\.cn/[^\s<>"'` + "`" + `，。；：！？）】》]+`)},
	{"dingtalk", regexp.MustCompile(`(?i)https?://meeting\.dingtalk\.com/[^\s<>"'` + "`" + `，。；：！？）】》]+`)},
	{"webex", regexp.MustCompile(`(?i)https?://[a-z0-9.-]*webex\.com/[^\s<>"'` + "`" + `，。；：！？）】》]+`)},
}

var icsDurationRe = regexp.MustCompile(`^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$`)

func trimMeetingURLTrailing(raw string) string {
	url := strings.TrimSpace(strings.ReplaceAll(raw, "&amp;", "&"))
	url = strings.TrimRight(url, `.,;:!?)]}>"'，。；：！？）】》`)
	return url
}

// ExtractMeetingLink 从若干文本源中识别主流视频会议链接，返回链接与厂商标识。
func ExtractMeetingLink(sources ...string) (string, string) {
	for _, src := range sources {
		if strings.TrimSpace(src) == "" {
			continue
		}
		for _, p := range meetingLinkPatterns {
			match := p.re.FindString(src)
			if match == "" {
				continue
			}
			match = trimMeetingURLTrailing(match)
			if match != "" {
				return match, p.vendor
			}
		}
	}
	return "", ""
}

func unfoldICSLines(raw string) []string {
	raw = strings.TrimPrefix(raw, "\ufeff")
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	raw = strings.ReplaceAll(raw, "\r", "\n")
	physical := strings.Split(raw, "\n")
	logical := make([]string, 0, len(physical))
	for _, line := range physical {
		if line == "" {
			continue
		}
		if (strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t")) && len(logical) > 0 {
			logical[len(logical)-1] += line[1:]
			continue
		}
		logical = append(logical, line)
	}
	return logical
}

func splitICSSemicolon(raw string) []string {
	var parts []string
	inQuote := false
	start := 0
	for i := 0; i < len(raw); i++ {
		switch raw[i] {
		case '"':
			inQuote = !inQuote
		case ';':
			if !inQuote {
				parts = append(parts, raw[start:i])
				start = i + 1
			}
		}
	}
	parts = append(parts, raw[start:])
	return parts
}

func parseICSContentLine(line string) (icsContentLine, bool) {
	colon := -1
	inQuote := false
	for i := 0; i < len(line); i++ {
		if line[i] == '"' {
			inQuote = !inQuote
			continue
		}
		if line[i] == ':' && !inQuote {
			colon = i
			break
		}
	}
	if colon <= 0 {
		return icsContentLine{}, false
	}
	head := line[:colon]
	value := line[colon+1:]
	parts := splitICSSemicolon(head)
	name := strings.ToUpper(strings.TrimSpace(parts[0]))
	if name == "" {
		return icsContentLine{}, false
	}
	params := make(map[string]string, len(parts)-1)
	for _, p := range parts[1:] {
		eq := strings.Index(p, "=")
		if eq <= 0 {
			continue
		}
		key := strings.ToUpper(strings.TrimSpace(p[:eq]))
		val := strings.TrimSpace(p[eq+1:])
		if len(val) >= 2 && val[0] == '"' && val[len(val)-1] == '"' {
			val = val[1 : len(val)-1]
		}
		params[key] = val
	}
	return icsContentLine{Name: name, Params: params, Value: value}, true
}

func icsLocationFor(tzid string) (*time.Location, string) {
	tzid = strings.TrimSpace(tzid)
	if tzid == "" {
		return time.Local, ""
	}
	if strings.EqualFold(tzid, "UTC") || strings.EqualFold(tzid, "Z") {
		return time.UTC, "UTC"
	}
	loc, err := time.LoadLocation(tzid)
	if err != nil {
		return time.Local, tzid
	}
	return loc, tzid
}

func parseICSTemporalValue(value string, params map[string]string) (int64, bool, string, bool) {
	v := strings.TrimSpace(value)
	if v == "" {
		return 0, false, "", false
	}
	tzid := strings.TrimSpace(params["TZID"])
	valueType := strings.ToUpper(strings.TrimSpace(params["VALUE"]))
	if valueType == "DATE" || (len(v) == 8 && !strings.ContainsAny(v, "TZ")) {
		if len(v) < 8 {
			return 0, false, "", false
		}
		loc, label := icsLocationFor(tzid)
		t, err := time.ParseInLocation("20060102", v[:8], loc)
		if err != nil {
			return 0, false, "", false
		}
		return t.Unix(), true, label, true
	}
	upper := strings.ToUpper(v)
	if strings.HasSuffix(upper, "Z") {
		for _, layout := range []string{"20060102T150405Z", "20060102T1504Z"} {
			if t, err := time.Parse(layout, upper); err == nil {
				return t.Unix(), false, "UTC", true
			}
		}
		return 0, false, "", false
	}
	loc, label := icsLocationFor(tzid)
	for _, layout := range []string{"20060102T150405", "20060102T1504"} {
		if t, err := time.ParseInLocation(layout, v, loc); err == nil {
			return t.Unix(), false, label, true
		}
	}
	return 0, false, "", false
}

func parseICSDurationSeconds(raw string) (int64, bool) {
	v := strings.ToUpper(strings.TrimSpace(raw))
	if v == "" {
		return 0, false
	}
	m := icsDurationRe.FindStringSubmatch(v)
	if m == nil {
		return 0, false
	}
	var total int64
	parse := func(s string) int64 {
		if s == "" {
			return 0
		}
		n, _ := strconv.ParseInt(s, 10, 64)
		return n
	}
	total += parse(m[2]) * 7 * 86400
	total += parse(m[3]) * 86400
	total += parse(m[4]) * 3600
	total += parse(m[5]) * 60
	total += parse(m[6])
	if m[1] == "-" {
		total = -total
	}
	return total, true
}

func icsAddrEmail(raw string) string {
	v := strings.TrimSpace(raw)
	if v == "" {
		return ""
	}
	lower := strings.ToLower(v)
	if i := strings.Index(lower, "mailto:"); i >= 0 {
		email := strings.TrimSpace(v[i+7:])
		if q := strings.IndexByte(email, '?'); q >= 0 {
			email = email[:q]
		}
		return strings.TrimSpace(email)
	}
	if strings.HasPrefix(v, "<") && strings.HasSuffix(v, ">") {
		v = strings.TrimSpace(v[1 : len(v)-1])
	}
	if strings.Contains(v, "@") {
		return v
	}
	return ""
}

func buildICSEventInput(fields map[string][]icsContentLine, method string) (store.CalendarEventInput, bool) {
	first := func(name string) icsContentLine {
		if list := fields[name]; len(list) > 0 {
			return list[0]
		}
		return icsContentLine{}
	}
	dtstartLine := first("DTSTART")
	if dtstartLine.Name == "" {
		return store.CalendarEventInput{}, false
	}
	startAt, startAllDay, startTZ, ok := parseICSTemporalValue(dtstartLine.Value, dtstartLine.Params)
	if !ok {
		return store.CalendarEventInput{}, false
	}
	title := strings.TrimSpace(first("SUMMARY").Value)
	description := strings.TrimSpace(first("DESCRIPTION").Value)
	description = strings.ReplaceAll(description, `\n`, "\n")
	description = strings.ReplaceAll(description, `\N`, "\n")
	description = strings.ReplaceAll(description, `\,`, ",")
	description = strings.ReplaceAll(description, `\;`, ";")
	description = strings.ReplaceAll(description, `\\`, `\`)
	location := strings.TrimSpace(first("LOCATION").Value)
	location = strings.ReplaceAll(location, `\,`, ",")
	location = strings.ReplaceAll(location, `\;`, ";")
	location = strings.ReplaceAll(location, `\\`, `\`)

	allDay := startAllDay
	var endAt int64
	if dtendLine := first("DTEND"); dtendLine.Name != "" {
		if parsedEnd, _, _, okEnd := parseICSTemporalValue(dtendLine.Value, dtendLine.Params); okEnd {
			endAt = parsedEnd
			if strings.EqualFold(dtendLine.Params["VALUE"], "DATE") && len(strings.TrimSpace(dtendLine.Value)) == 8 {
				allDay = true
			}
		}
	} else if durLine := first("DURATION"); durLine.Name != "" {
		if secs, okDur := parseICSDurationSeconds(durLine.Value); okDur && secs > 0 {
			endAt = startAt + secs
			if secs%86400 == 0 && secs > 0 && startAllDay {
				allDay = true
			}
		}
	}
	if endAt <= startAt {
		if allDay {
			endAt = startAt + 86400
		} else {
			endAt = startAt + 3600
		}
	}

	sequence := 0
	if seqLine := first("SEQUENCE"); seqLine.Name != "" {
		if n, err := strconv.Atoi(strings.TrimSpace(seqLine.Value)); err == nil && n >= 0 {
			sequence = n
		}
	}

	organizerLine := first("ORGANIZER")
	organizerEmail := icsAddrEmail(organizerLine.Value)
	organizerName := strings.TrimSpace(organizerLine.Params["CN"])

	attendees := make([]store.CalendarAttendee, 0)
	for _, line := range fields["ATTENDEE"] {
		email := icsAddrEmail(line.Value)
		if email == "" && strings.TrimSpace(line.Params["CN"]) == "" {
			continue
		}
		status := strings.ToLower(strings.TrimSpace(line.Params["PARTSTAT"]))
		if status == "" {
			status = "needs-action"
		}
		role := strings.ToUpper(strings.TrimSpace(line.Params["ROLE"]))
		attendees = append(attendees, store.CalendarAttendee{
			Name:   strings.TrimSpace(line.Params["CN"]),
			Email:  email,
			Status: status,
			Role:   role,
		})
	}

	uid := strings.TrimSpace(first("UID").Value)
	urlLine := strings.TrimSpace(first("URL").Value)
	summaryLine := first("SUMMARY")
	rawEventText := strings.Join([]string{
		urlLine,
		location,
		description,
		title,
		summaryLine.Value,
	}, "\n")
	meetingURL, vendor := ExtractMeetingLink(rawEventText)
	if meetingURL == "" && urlLine != "" {
		lowerURL := strings.ToLower(urlLine)
		for _, p := range meetingLinkPatterns {
			if p.re.MatchString(urlLine) {
				meetingURL = trimMeetingURLTrailing(urlLine)
				vendor = p.vendor
				break
			}
		}
		_ = lowerURL
	}
	if meetingURL == "" {
		// URL 字段若不是已知会议平台，也作为会议链接兜底保存
		if strings.HasPrefix(strings.ToLower(urlLine), "http://") || strings.HasPrefix(strings.ToLower(urlLine), "https://") {
			meetingURL = urlLine
		}
	}

	titleFallback := title
	if titleFallback == "" {
		titleFallback = "未命名日程"
	}
	methodNorm := strings.ToUpper(strings.TrimSpace(method))
	rsvpStatus := "none"
	if methodNorm == "CANCEL" {
		rsvpStatus = "cancelled"
	}
	timezoneLabel := startTZ
	if timezoneLabel == "" {
		timezoneLabel = strings.TrimSpace(dtstartLine.Params["TZID"])
	}
	return store.CalendarEventInput{
		ICSUID:         uid,
		Sequence:       sequence,
		Method:         methodNorm,
		Title:          titleFallback,
		Description:    description,
		StartAt:        startAt,
		EndAt:          endAt,
		AllDay:         allDay,
		Timezone:       timezoneLabel,
		Location:       location,
		MeetingURL:     meetingURL,
		MeetingVendor:  vendor,
		OrganizerName:  organizerName,
		OrganizerEmail: organizerEmail,
		Attendees:      attendees,
		RSVPStatus:     rsvpStatus,
		Source:         "ics",
	}, true
}

// ParseICSCalendar 解析 iCalendar (RFC 5545) 文本中的全部 VEVENT，
// 支持折行展开、多 VEVENT、UTC/TZID/全天时间、DURATION、ORGANIZER/ATTENDEE、SEQUENCE 与 METHOD:CANCEL。
func ParseICSCalendar(raw []byte) ([]store.CalendarEventInput, error) {
	text := strings.TrimSpace(string(raw))
	if text == "" {
		return nil, nil
	}
	lines := unfoldICSLines(text)
	events := make([]store.CalendarEventInput, 0)
	componentStack := make([]string, 0, 4)
	var currentFields map[string][]icsContentLine
	eventFields := make([]map[string][]icsContentLine, 0)
	method := ""

	for _, line := range lines {
		cl, ok := parseICSContentLine(line)
		if !ok {
			continue
		}
		switch cl.Name {
		case "BEGIN":
			comp := strings.ToUpper(strings.TrimSpace(cl.Value))
			componentStack = append(componentStack, comp)
			if comp == "VEVENT" {
				currentFields = make(map[string][]icsContentLine, 12)
			}
		case "END":
			comp := strings.ToUpper(strings.TrimSpace(cl.Value))
			if len(componentStack) > 0 {
				top := componentStack[len(componentStack)-1]
				componentStack = componentStack[:len(componentStack)-1]
				if top == "VEVENT" && comp == "VEVENT" {
					if currentFields != nil {
						eventFields = append(eventFields, currentFields)
					}
					currentFields = nil
				}
			}
		default:
			if len(componentStack) == 0 {
				if cl.Name == "METHOD" {
					method = strings.ToUpper(strings.TrimSpace(cl.Value))
				}
				continue
			}
			top := componentStack[len(componentStack)-1]
			if top == "VEVENT" && currentFields != nil {
				currentFields[cl.Name] = append(currentFields[cl.Name], cl)
			} else if top == "VCALENDAR" && cl.Name == "METHOD" {
				method = strings.ToUpper(strings.TrimSpace(cl.Value))
			}
		}
	}
	for _, fields := range eventFields {
		if ev, ok := buildICSEventInput(fields, method); ok {
			ev.RawICS = text
			events = append(events, ev)
		}
	}
	if len(events) == 0 {
		return nil, nil
	}
	return events, nil
}

// extractLinkMeetingEvent 在邮件没有 .ics 时，从主题/正文/HTML 提取会议链接生成 link_extract 日程。
func extractLinkMeetingEvent(subject, textBody, htmlBody string, receivedAt time.Time) *store.CalendarEventInput {
	url, vendor := ExtractMeetingLink(subject, textBody, htmlBody)
	if url == "" {
		return nil
	}
	if receivedAt.IsZero() {
		receivedAt = time.Now()
	}
	title := strings.TrimSpace(subject)
	if title == "" {
		title = "会议日程"
	}
	startAt := receivedAt.Unix()
	return &store.CalendarEventInput{
		Title:         title,
		StartAt:       startAt,
		EndAt:         startAt + 3600,
		Timezone:      "UTC",
		MeetingURL:    url,
		MeetingVendor: vendor,
		Attendees:     []store.CalendarAttendee{},
		RSVPStatus:    "none",
		Source:        "link_extract",
	}
}

func escapeICSOutgoingText(raw string) string {
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, ";", `\;`)
	s = strings.ReplaceAll(s, ",", `\,`)
	s = strings.ReplaceAll(s, "\n", `\n`)
	return s
}

func sanitizeICSOutgoingSingleLine(raw string) string {
	s := strings.ReplaceAll(raw, "\r", "")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.TrimSpace(s)
}

func foldICSOutgoingLine(line string) string {
	if len(line) <= 75 {
		return line
	}
	var b strings.Builder
	cur := 0
	for _, r := range line {
		n := utf8.RuneLen(r)
		if n < 0 {
			n = 1
		}
		if cur+n > 75 {
			b.WriteString("\r\n ")
			cur = 1
		}
		b.WriteRune(r)
		cur += n
	}
	return b.String()
}

func appendICSOutgoingLine(b *strings.Builder, line string) {
	b.WriteString(foldICSOutgoingLine(line))
	b.WriteString("\r\n")
}

func rsvpPartstat(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "accepted", "accept":
		return "ACCEPTED"
	case "tentative", "maybe":
		return "TENTATIVE"
	case "declined", "decline", "rejected":
		return "DECLINED"
	default:
		return "NEEDS-ACTION"
	}
}

// BuildRSVPReplyICS 构造 RFC 6047 iTIP REPLY 的 text/calendar 附件内容。
func BuildRSVPReplyICS(ev store.CalendarEvent, attendeeEmail string, rsvpStatus string, now time.Time) string {
	uid := strings.TrimSpace(ev.ICSUID)
	if uid == "" {
		uid = fmt.Sprintf("maillite-event-%d@maillite.local", ev.ID)
	}
	if now.IsZero() {
		now = time.Now()
	}
	dtstamp := now.UTC().Format("20060102T150405Z")
	var b strings.Builder
	appendICSOutgoingLine(&b, "BEGIN:VCALENDAR")
	appendICSOutgoingLine(&b, "VERSION:2.0")
	appendICSOutgoingLine(&b, "PRODID:-//MailLite//Calendar RSVP//CN")
	appendICSOutgoingLine(&b, "CALSCALE:GREGORIAN")
	appendICSOutgoingLine(&b, "METHOD:REPLY")
	appendICSOutgoingLine(&b, "BEGIN:VEVENT")
	appendICSOutgoingLine(&b, "UID:"+sanitizeICSOutgoingSingleLine(uid))
	appendICSOutgoingLine(&b, fmt.Sprintf("SEQUENCE:%d", ev.Sequence))
	appendICSOutgoingLine(&b, "DTSTAMP:"+dtstamp)
	if ev.StartAt > 0 {
		endAt := ev.EndAt
		if endAt <= ev.StartAt {
			if ev.AllDay {
				endAt = ev.StartAt + 86400
			} else {
				endAt = ev.StartAt + 3600
			}
		}
		if ev.AllDay {
			appendICSOutgoingLine(&b, "DTSTART;VALUE=DATE:"+time.Unix(ev.StartAt, 0).UTC().Format("20060102"))
			appendICSOutgoingLine(&b, "DTEND;VALUE=DATE:"+time.Unix(endAt, 0).UTC().Format("20060102"))
		} else {
			appendICSOutgoingLine(&b, "DTSTART:"+time.Unix(ev.StartAt, 0).UTC().Format("20060102T150405Z"))
			appendICSOutgoingLine(&b, "DTEND:"+time.Unix(endAt, 0).UTC().Format("20060102T150405Z"))
		}
	}
	if strings.TrimSpace(ev.Title) != "" {
		appendICSOutgoingLine(&b, "SUMMARY:"+escapeICSOutgoingText(ev.Title))
	}
	if ev.OrganizerEmail != "" || ev.OrganizerName != "" {
		line := "ORGANIZER"
		if name := sanitizeICSOutgoingSingleLine(ev.OrganizerName); name != "" {
			name = strings.ReplaceAll(name, `"`, `'`)
			if strings.ContainsAny(name, ";:,") {
				name = `"` + name + `"`
			}
			line += ";CN=" + name
		}
		if ev.OrganizerEmail != "" {
			line += ":mailto:" + sanitizeICSOutgoingSingleLine(ev.OrganizerEmail)
		} else {
			line += ":"
		}
		appendICSOutgoingLine(&b, line)
	}
	appendICSOutgoingLine(&b, "ATTENDEE;PARTSTAT="+rsvpPartstat(rsvpStatus)+";ROLE=REQ-PARTICIPANT:mailto:"+sanitizeICSOutgoingSingleLine(attendeeEmail))
	appendICSOutgoingLine(&b, "END:VEVENT")
	appendICSOutgoingLine(&b, "END:VCALENDAR")
	return b.String()
}
