package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// ErrCalendarEventNotFound 表示日程事件不存在
var ErrCalendarEventNotFound = errors.New("日程不存在或已删除")

// CalendarAttendee 描述 ICS 参会人及其回复状态
type CalendarAttendee struct {
	Name   string `json:"name,omitempty"`
	Email  string `json:"email"`
	Status string `json:"status,omitempty"`
	Role   string `json:"role,omitempty"`
}

// CalendarEvent 描述一个本地或邮件提取的日历事件
type CalendarEvent struct {
	ID             int64              `json:"id"`
	MessageID      int64              `json:"message_id,omitempty"`
	AccountID      int64              `json:"account_id"`
	SenderKey      string             `json:"sender_key,omitempty"`
	ICSUID         string             `json:"ics_uid,omitempty"`
	Sequence       int                `json:"sequence"`
	Method         string             `json:"method,omitempty"`
	Title          string             `json:"title"`
	Description    string             `json:"description,omitempty"`
	StartAt        int64              `json:"start_at"`
	EndAt          int64              `json:"end_at"`
	AllDay         bool               `json:"all_day"`
	Timezone       string             `json:"timezone,omitempty"`
	Location       string             `json:"location,omitempty"`
	MeetingURL     string             `json:"meeting_url,omitempty"`
	MeetingVendor  string             `json:"meeting_vendor,omitempty"`
	OrganizerName  string             `json:"organizer_name,omitempty"`
	OrganizerEmail string             `json:"organizer_email,omitempty"`
	Attendees      []CalendarAttendee `json:"attendees"`
	RSVPStatus     string             `json:"rsvp_status"`
	Source         string             `json:"source"`
	RawICS         string             `json:"raw_ics,omitempty"`
	RemindedAt     int64              `json:"reminded_at,omitempty"`
	CreatedAt      int64              `json:"created_at"`
	UpdatedAt      int64              `json:"updated_at"`
	Conflicts      []CalendarConflict `json:"conflicts,omitempty"`
}

// CalendarConflict 描述与当前日程本地时间重叠的另一条日程
type CalendarConflict struct {
	ID      int64  `json:"id"`
	Title   string `json:"title"`
	StartAt int64  `json:"start_at"`
	EndAt   int64  `json:"end_at"`
}

// CalendarEventInput 用于邮件 ICS 解析入库或手工创建日程
type CalendarEventInput struct {
	MessageID      int64              `json:"message_id,omitempty"`
	AccountID      int64              `json:"account_id,omitempty"`
	SenderKey      string             `json:"sender_key,omitempty"`
	ICSUID         string             `json:"ics_uid,omitempty"`
	Sequence       int                `json:"sequence,omitempty"`
	Method         string             `json:"method,omitempty"`
	Title          string             `json:"title"`
	Description    string             `json:"description,omitempty"`
	StartAt        int64              `json:"start_at"`
	EndAt          int64              `json:"end_at,omitempty"`
	AllDay         bool               `json:"all_day,omitempty"`
	Timezone       string             `json:"timezone,omitempty"`
	Location       string             `json:"location,omitempty"`
	MeetingURL     string             `json:"meeting_url,omitempty"`
	MeetingVendor  string             `json:"meeting_vendor,omitempty"`
	OrganizerName  string             `json:"organizer_name,omitempty"`
	OrganizerEmail string             `json:"organizer_email,omitempty"`
	Attendees      []CalendarAttendee `json:"attendees,omitempty"`
	RSVPStatus     string             `json:"rsvp_status,omitempty"`
	Source         string             `json:"source,omitempty"`
	RawICS         string             `json:"raw_ics,omitempty"`
}

// CalendarEventPatch 描述 PATCH 日程时允许局部更新的字段
type CalendarEventPatch struct {
	Title          *string             `json:"title,omitempty"`
	Description    *string             `json:"description,omitempty"`
	StartAt        *int64              `json:"start_at,omitempty"`
	EndAt          *int64              `json:"end_at,omitempty"`
	AllDay         *bool               `json:"all_day,omitempty"`
	Timezone       *string             `json:"timezone,omitempty"`
	Location       *string             `json:"location,omitempty"`
	MeetingURL     *string             `json:"meeting_url,omitempty"`
	MeetingVendor  *string             `json:"meeting_vendor,omitempty"`
	OrganizerName  *string             `json:"organizer_name,omitempty"`
	OrganizerEmail *string             `json:"organizer_email,omitempty"`
	Attendees      *[]CalendarAttendee `json:"attendees,omitempty"`
	RSVPStatus     *string             `json:"rsvp_status,omitempty"`
	Method         *string             `json:"method,omitempty"`
}

// CalendarEventQuery 描述日程列表筛选条件
type CalendarEventQuery struct {
	FromUnix         int64
	ToUnix           int64
	OnlyMeetings     bool
	AccountID        int64
	SenderKey        string
	MessageID        int64
	IncludeCancelled bool
	Limit            int
	Offset           int
}

const calendarEventSelectColumns = `id, COALESCE(message_id, 0), account_id, sender_key, ics_uid, sequence, method, title, description,
	start_at, end_at, all_day, timezone, location, meeting_url, meeting_vendor,
	organizer_name, organizer_email, attendees_json, rsvp_status, source, raw_ics,
	reminded_at, created_at, updated_at`

func scanCalendarEvent(sc rowScanner) (CalendarEvent, error) {
	var ev CalendarEvent
	var allDay int
	var attendeesJSON string
	err := sc.Scan(
		&ev.ID, &ev.MessageID, &ev.AccountID, &ev.SenderKey, &ev.ICSUID, &ev.Sequence, &ev.Method, &ev.Title, &ev.Description,
		&ev.StartAt, &ev.EndAt, &allDay, &ev.Timezone, &ev.Location, &ev.MeetingURL, &ev.MeetingVendor,
		&ev.OrganizerName, &ev.OrganizerEmail, &attendeesJSON, &ev.RSVPStatus, &ev.Source, &ev.RawICS,
		&ev.RemindedAt, &ev.CreatedAt, &ev.UpdatedAt,
	)
	if err != nil {
		return CalendarEvent{}, err
	}
	ev.AllDay = allDay != 0
	ev.Attendees = make([]CalendarAttendee, 0)
	if strings.TrimSpace(attendeesJSON) != "" {
		_ = json.Unmarshal([]byte(attendeesJSON), &ev.Attendees)
	}
	if ev.Attendees == nil {
		ev.Attendees = make([]CalendarAttendee, 0)
	}
	if strings.TrimSpace(ev.RSVPStatus) == "" {
		ev.RSVPStatus = "none"
	}
	if strings.TrimSpace(ev.Source) == "" {
		ev.Source = "ics"
	}
	return ev, nil
}

func normalizeCalendarInput(in *CalendarEventInput) {
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		in.Title = "未命名日程"
	}
	in.ICSUID = strings.TrimSpace(in.ICSUID)
	in.Method = strings.ToUpper(strings.TrimSpace(in.Method))
	in.Timezone = strings.TrimSpace(in.Timezone)
	in.Location = strings.TrimSpace(in.Location)
	in.MeetingURL = strings.TrimSpace(in.MeetingURL)
	in.MeetingVendor = strings.ToLower(strings.TrimSpace(in.MeetingVendor))
	in.OrganizerName = strings.TrimSpace(in.OrganizerName)
	in.OrganizerEmail = strings.TrimSpace(in.OrganizerEmail)
	in.RawICS = strings.TrimSpace(in.RawICS)
	if in.Sequence < 0 {
		in.Sequence = 0
	}
	if in.StartAt > 0 && in.EndAt <= in.StartAt {
		if in.AllDay {
			in.EndAt = in.StartAt + 86400
		} else {
			in.EndAt = in.StartAt + 3600
		}
	}
	in.RSVPStatus = strings.ToLower(strings.TrimSpace(in.RSVPStatus))
	if in.Method == "CANCEL" {
		in.RSVPStatus = "cancelled"
	} else if in.RSVPStatus == "" {
		in.RSVPStatus = "none"
	}
	if in.Attendees == nil {
		in.Attendees = []CalendarAttendee{}
	}
}

func marshalCalendarAttendees(list []CalendarAttendee) string {
	if len(list) == 0 {
		return "[]"
	}
	raw, err := json.Marshal(list)
	if err != nil {
		return "[]"
	}
	return string(raw)
}

// upsertParsedCalendarEventTx 在事务内按 (account_id, ics_uid) 幂等写入邮件提取的日程；
// 同一 UID 仅在 sequence >= 已有值时就地更新，METHOD:CANCEL 或较低 sequence 不覆盖较新状态。
func upsertParsedCalendarEventTx(tx *sql.Tx, in CalendarEventInput, _ int) (*CalendarEvent, error) {
	if in.StartAt <= 0 {
		return nil, errors.New("日程开始时间无效")
	}
	normalizeCalendarInput(&in)
	if strings.TrimSpace(in.Source) == "" {
		in.Source = "ics"
	}
	now := time.Now().Unix()
	attendeesJSON := marshalCalendarAttendees(in.Attendees)
	allDayInt := boolToInt(in.AllDay)

	var existingID int64
	var existingSeq int
	var existingRemindedAt, existingStartAt int64
	var existingRSVP string
	found := false
	if in.AccountID > 0 && in.ICSUID != "" {
		err := tx.QueryRow(`SELECT id, sequence, reminded_at, start_at, rsvp_status FROM calendar_events WHERE account_id = ? AND ics_uid = ?`, in.AccountID, in.ICSUID).
			Scan(&existingID, &existingSeq, &existingRemindedAt, &existingStartAt, &existingRSVP)
		if err == nil {
			found = true
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	} else if in.MessageID > 0 && in.ICSUID == "" {
		err := tx.QueryRow(`SELECT id, sequence, reminded_at, start_at, rsvp_status FROM calendar_events
			WHERE message_id = ? AND ics_uid = '' AND source = ? AND title = ? AND start_at = ? ORDER BY id ASC LIMIT 1`,
			in.MessageID, in.Source, in.Title, in.StartAt).
			Scan(&existingID, &existingSeq, &existingRemindedAt, &existingStartAt, &existingRSVP)
		if err == nil {
			found = true
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}

	if found {
		if in.Sequence < existingSeq {
			return getCalendarEventTx(tx, existingID)
		}
		nextRSVP := in.RSVPStatus
		if in.Method == "CANCEL" {
			nextRSVP = "cancelled"
		} else if nextRSVP == "" || nextRSVP == "none" {
			nextRSVP = existingRSVP
			if strings.TrimSpace(nextRSVP) == "" {
				nextRSVP = "none"
			}
		}
		if _, err := tx.Exec(`
			UPDATE calendar_events
			SET message_id = CASE WHEN ? > 0 THEN ? ELSE message_id END,
				account_id = CASE WHEN ? > 0 THEN ? ELSE account_id END,
				sender_key = CASE WHEN ? != '' THEN ? ELSE sender_key END,
				sequence = ?,
				method = ?,
				title = ?,
				description = ?,
				start_at = ?,
				end_at = ?,
				all_day = ?,
				timezone = ?,
				location = ?,
				meeting_url = ?,
				meeting_vendor = ?,
				organizer_name = ?,
				organizer_email = ?,
				attendees_json = ?,
				rsvp_status = ?,
				source = ?,
				raw_ics = CASE WHEN ? != '' THEN ? ELSE raw_ics END,
				reminded_at = CASE WHEN ? != ? THEN 0 ELSE reminded_at END,
				updated_at = ?
			WHERE id = ?
		`,
			in.MessageID, in.MessageID,
			in.AccountID, in.AccountID,
			in.SenderKey, in.SenderKey,
			in.Sequence,
			in.Method,
			in.Title,
			in.Description,
			in.StartAt,
			in.EndAt,
			allDayInt,
			in.Timezone,
			in.Location,
			in.MeetingURL,
			in.MeetingVendor,
			in.OrganizerName,
			in.OrganizerEmail,
			attendeesJSON,
			nextRSVP,
			in.Source,
			in.RawICS, in.RawICS,
			in.StartAt, existingStartAt,
			now,
			existingID,
		); err != nil {
			return nil, err
		}
		return getCalendarEventTx(tx, existingID)
	}

	res, err := tx.Exec(`
		INSERT INTO calendar_events (
			message_id, account_id, sender_key, ics_uid, sequence, method, title, description,
			start_at, end_at, all_day, timezone, location, meeting_url, meeting_vendor,
			organizer_name, organizer_email, attendees_json, rsvp_status, source, raw_ics,
			reminded_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
	`,
		nullIfZero(in.MessageID),
		in.AccountID,
		normalizeSenderKey(in.SenderKey),
		in.ICSUID,
		in.Sequence,
		in.Method,
		in.Title,
		in.Description,
		in.StartAt,
		in.EndAt,
		allDayInt,
		in.Timezone,
		in.Location,
		in.MeetingURL,
		in.MeetingVendor,
		in.OrganizerName,
		in.OrganizerEmail,
		attendeesJSON,
		in.RSVPStatus,
		in.Source,
		in.RawICS,
		now,
		now,
	)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return getCalendarEventTx(tx, id)
}

func nullIfZero(v int64) any {
	if v <= 0 {
		return nil
	}
	return v
}

func getCalendarEventTx(tx *sql.Tx, id int64) (*CalendarEvent, error) {
	row := tx.QueryRow(fmt.Sprintf(`SELECT %s FROM calendar_events WHERE id = ?`, calendarEventSelectColumns), id)
	ev, err := scanCalendarEvent(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrCalendarEventNotFound
		}
		return nil, err
	}
	return &ev, nil
}

// UpsertParsedCalendarEvent 幂等写入邮件解析得到的日程事件。
func (s *Store) UpsertParsedCalendarEvent(in CalendarEventInput) (*CalendarEvent, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	ev, err := upsertParsedCalendarEventTx(tx, in, 0)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return ev, nil
}

// ListCalendarEvents 按时间区间、会议、账号、联系人、邮件等条件查询日程并附带本地时间冲突检测。
func (s *Store) ListCalendarEvents(q CalendarEventQuery) ([]CalendarEvent, error) {
	if q.Limit <= 0 {
		q.Limit = 200
	}
	if q.Limit > 2000 {
		q.Limit = 2000
	}
	if q.Offset < 0 {
		q.Offset = 0
	}
	var where []string
	var args []any
	if !q.IncludeCancelled {
		where = append(where, "LOWER(COALESCE(rsvp_status, '')) != 'cancelled'", "UPPER(COALESCE(method, '')) != 'CANCEL'")
	}
	if q.FromUnix > 0 {
		where = append(where, "CASE WHEN end_at > 0 THEN end_at ELSE start_at END > ?")
		args = append(args, q.FromUnix)
	}
	if q.ToUnix > 0 {
		where = append(where, "start_at <= ?")
		args = append(args, q.ToUnix)
	}
	if q.OnlyMeetings {
		where = append(where, "(meeting_url != '' OR UPPER(COALESCE(method, '')) = 'REQUEST')")
	}
	if q.AccountID > 0 {
		where = append(where, "account_id = ?")
		args = append(args, q.AccountID)
	}
	if sk := strings.ToLower(strings.TrimSpace(q.SenderKey)); sk != "" {
		where = append(where, "sender_key = ?")
		args = append(args, sk)
	}
	if q.MessageID > 0 {
		where = append(where, "message_id = ?")
		args = append(args, q.MessageID)
	}
	whereSQL := ""
	if len(where) > 0 {
		whereSQL = "WHERE " + strings.Join(where, " AND ")
	}
	query := fmt.Sprintf(`
		SELECT %s
		FROM calendar_events
		%s
		ORDER BY start_at ASC, id ASC
		LIMIT ? OFFSET ?
	`, calendarEventSelectColumns, whereSQL)
	args = append(args, q.Limit, q.Offset)
	rows, err := s.readDB.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := make([]CalendarEvent, 0)
	for rows.Next() {
		ev, sErr := scanCalendarEvent(rows)
		if sErr != nil {
			return nil, sErr
		}
		events = append(events, ev)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := s.attachCalendarConflicts(events); err != nil {
		return nil, err
	}
	return events, nil
}

// attachCalendarConflicts 为每条非取消日程计算本地时间重叠的其他非取消日程。
func (s *Store) attachCalendarConflicts(events []CalendarEvent) error {
	if len(events) == 0 {
		return nil
	}
	hasRange := false
	var minStart, maxEnd int64
	for i := range events {
		ev := &events[i]
		if strings.EqualFold(ev.RSVPStatus, "cancelled") || strings.EqualFold(ev.Method, "CANCEL") {
			continue
		}
		if ev.EndAt <= ev.StartAt {
			continue
		}
		if !hasRange {
			minStart, maxEnd = ev.StartAt, ev.EndAt
			hasRange = true
			continue
		}
		if ev.StartAt < minStart {
			minStart = ev.StartAt
		}
		if ev.EndAt > maxEnd {
			maxEnd = ev.EndAt
		}
	}
	if !hasRange {
		for i := range events {
			events[i].Conflicts = nil
		}
		return nil
	}
	type candidate struct {
		id      int64
		title   string
		startAt int64
		endAt   int64
	}
	rows, err := s.readDB.Query(`
		SELECT id, title, start_at, end_at
		FROM calendar_events
		WHERE LOWER(COALESCE(rsvp_status, '')) != 'cancelled'
		  AND UPPER(COALESCE(method, '')) != 'CANCEL'
		  AND start_at < ?
		  AND end_at > ?
		ORDER BY start_at ASC, id ASC
	`, maxEnd, minStart)
	if err != nil {
		return err
	}
	defer rows.Close()
	all := make([]candidate, 0)
	for rows.Next() {
		var c candidate
		if sErr := rows.Scan(&c.id, &c.title, &c.startAt, &c.endAt); sErr != nil {
			return sErr
		}
		all = append(all, c)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range events {
		events[i].Conflicts = nil
		ev := &events[i]
		if strings.EqualFold(ev.RSVPStatus, "cancelled") || strings.EqualFold(ev.Method, "CANCEL") {
			continue
		}
		if ev.EndAt <= ev.StartAt {
			continue
		}
		conflicts := make([]CalendarConflict, 0)
		for _, other := range all {
			if other.id == ev.ID || other.endAt <= other.startAt {
				continue
			}
			if ev.StartAt < other.endAt && ev.EndAt > other.startAt {
				conflicts = append(conflicts, CalendarConflict{
					ID:      other.id,
					Title:   other.title,
					StartAt: other.startAt,
					EndAt:   other.endAt,
				})
			}
		}
		if len(conflicts) > 0 {
			events[i].Conflicts = conflicts
		}
	}
	return nil
}

// GetCalendarEvent 读取单条日程并附带冲突信息。
func (s *Store) GetCalendarEvent(id int64) (*CalendarEvent, error) {
	row := s.readDB.QueryRow(fmt.Sprintf(`SELECT %s FROM calendar_events WHERE id = ?`, calendarEventSelectColumns), id)
	ev, err := scanCalendarEvent(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrCalendarEventNotFound
		}
		return nil, err
	}
	list := []CalendarEvent{ev}
	if err := s.attachCalendarConflicts(list); err != nil {
		return nil, err
	}
	return &list[0], nil
}

// CreateCalendarEvent 手工创建一条日程事件。
func (s *Store) CreateCalendarEvent(in CalendarEventInput) (*CalendarEvent, error) {
	if in.StartAt <= 0 {
		return nil, errors.New("日程开始时间无效")
	}
	if in.MessageID > 0 {
		var accID int64
		var senderKey, subject string
		err := s.readDB.QueryRow(`SELECT account_id, sender_key, subject FROM messages WHERE id = ? AND is_deleted = 0`, in.MessageID).Scan(&accID, &senderKey, &subject)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, errors.New("关联的邮件不存在或已删除")
			}
			return nil, err
		}
		if in.AccountID <= 0 {
			in.AccountID = accID
		}
		if strings.TrimSpace(in.SenderKey) == "" {
			in.SenderKey = senderKey
		}
		if strings.TrimSpace(in.Title) == "" {
			in.Title = subject
		}
	}
	normalizeCalendarInput(&in)
	if strings.TrimSpace(in.Source) == "" {
		in.Source = "manual"
	}
	now := time.Now().Unix()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if in.AccountID > 0 && in.ICSUID != "" {
		var existingID int64
		err := tx.QueryRow(`SELECT id FROM calendar_events WHERE account_id = ? AND ics_uid = ?`, in.AccountID, in.ICSUID).Scan(&existingID)
		if err == nil {
			return nil, fmt.Errorf("日程 UID 已存在: %s", in.ICSUID)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	res, err := tx.Exec(`
		INSERT INTO calendar_events (
			message_id, account_id, sender_key, ics_uid, sequence, method, title, description,
			start_at, end_at, all_day, timezone, location, meeting_url, meeting_vendor,
			organizer_name, organizer_email, attendees_json, rsvp_status, source, raw_ics,
			reminded_at, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
	`,
		nullIfZero(in.MessageID),
		in.AccountID,
		normalizeSenderKey(in.SenderKey),
		in.ICSUID,
		in.Sequence,
		in.Method,
		in.Title,
		in.Description,
		in.StartAt,
		in.EndAt,
		boolToInt(in.AllDay),
		in.Timezone,
		in.Location,
		in.MeetingURL,
		in.MeetingVendor,
		in.OrganizerName,
		in.OrganizerEmail,
		marshalCalendarAttendees(in.Attendees),
		in.RSVPStatus,
		in.Source,
		in.RawICS,
		now,
		now,
	)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetCalendarEvent(id)
}

// UpdateCalendarEvent 局部更新日程事件。
func (s *Store) UpdateCalendarEvent(id int64, patch CalendarEventPatch) (*CalendarEvent, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	ev, err := getCalendarEventTx(tx, id)
	if err != nil {
		return nil, err
	}
	oldStartAt := ev.StartAt
	if patch.Title != nil {
		title := strings.TrimSpace(*patch.Title)
		if title == "" {
			return nil, errors.New("日程标题不能为空")
		}
		ev.Title = title
	}
	if patch.Description != nil {
		ev.Description = *patch.Description
	}
	if patch.StartAt != nil {
		ev.StartAt = *patch.StartAt
		if *patch.StartAt != oldStartAt {
			ev.RemindedAt = 0
		}
	}
	if patch.EndAt != nil {
		ev.EndAt = *patch.EndAt
	}
	if patch.AllDay != nil {
		ev.AllDay = *patch.AllDay
	}
	if patch.Timezone != nil {
		ev.Timezone = strings.TrimSpace(*patch.Timezone)
	}
	if patch.Location != nil {
		ev.Location = strings.TrimSpace(*patch.Location)
	}
	if patch.MeetingURL != nil {
		ev.MeetingURL = strings.TrimSpace(*patch.MeetingURL)
	}
	if patch.MeetingVendor != nil {
		ev.MeetingVendor = strings.ToLower(strings.TrimSpace(*patch.MeetingVendor))
	}
	if patch.OrganizerName != nil {
		ev.OrganizerName = strings.TrimSpace(*patch.OrganizerName)
	}
	if patch.OrganizerEmail != nil {
		ev.OrganizerEmail = strings.TrimSpace(*patch.OrganizerEmail)
	}
	if patch.Attendees != nil {
		ev.Attendees = append([]CalendarAttendee{}, (*patch.Attendees)...)
	}
	if patch.RSVPStatus != nil {
		status, nErr := normalizeRSVPStatus(*patch.RSVPStatus)
		if nErr != nil {
			return nil, nErr
		}
		ev.RSVPStatus = status
	}
	if patch.Method != nil {
		ev.Method = strings.ToUpper(strings.TrimSpace(*patch.Method))
		if ev.Method == "CANCEL" {
			ev.RSVPStatus = "cancelled"
		}
	}
	if ev.StartAt <= 0 {
		return nil, errors.New("日程开始时间无效")
	}
	if ev.EndAt <= ev.StartAt {
		if ev.AllDay {
			ev.EndAt = ev.StartAt + 86400
		} else {
			ev.EndAt = ev.StartAt + 3600
		}
	}
	now := time.Now().Unix()
	if _, err := tx.Exec(`
		UPDATE calendar_events
		SET method = ?, title = ?, description = ?, start_at = ?, end_at = ?, all_day = ?,
			timezone = ?, location = ?, meeting_url = ?, meeting_vendor = ?,
			organizer_name = ?, organizer_email = ?, attendees_json = ?, rsvp_status = ?,
			reminded_at = ?, updated_at = ?
		WHERE id = ?
	`, ev.Method, ev.Title, ev.Description, ev.StartAt, ev.EndAt, boolToInt(ev.AllDay),
		ev.Timezone, ev.Location, ev.MeetingURL, ev.MeetingVendor,
		ev.OrganizerName, ev.OrganizerEmail, marshalCalendarAttendees(ev.Attendees), ev.RSVPStatus,
		ev.RemindedAt, now, id); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetCalendarEvent(id)
}

func normalizeRSVPStatus(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "accepted", "accept":
		return "accepted", nil
	case "tentative", "tentatively-accepted", "maybe":
		return "tentative", nil
	case "declined", "decline", "rejected":
		return "declined", nil
	case "none", "needs-action", "needs_action":
		return "none", nil
	default:
		return "", errors.New("无效的 RSVP 状态")
	}
}

// UpdateCalendarRSVP 更新用户对日程的 RSVP 状态（accepted / tentative / declined）。
func (s *Store) UpdateCalendarRSVP(id int64, status string) (*CalendarEvent, error) {
	norm, err := normalizeRSVPStatus(status)
	if err != nil {
		return nil, err
	}
	if norm == "none" {
		return nil, errors.New("无效的 RSVP 状态")
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.writeDB.Exec(`UPDATE calendar_events SET rsvp_status = ?, updated_at = ? WHERE id = ?`, norm, time.Now().Unix(), id)
	if err != nil {
		return nil, err
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return nil, ErrCalendarEventNotFound
	}
	return s.GetCalendarEvent(id)
}

// DeleteCalendarEvent 删除单条日程事件。
func (s *Store) DeleteCalendarEvent(id int64) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.writeDB.Exec(`DELETE FROM calendar_events WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return ErrCalendarEventNotFound
	}
	return nil
}

// ClaimDueEventReminders 原子认领进入提前提醒窗口（start_at <= now + leadSec）的非取消日程并写入 reminded_at。
func (s *Store) ClaimDueEventReminders(nowUnix, leadSec int64) ([]CalendarEvent, error) {
	if leadSec < 0 {
		leadSec = 0
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.writeDB.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	rows, err := tx.Query(fmt.Sprintf(`
		SELECT %s
		FROM calendar_events
		WHERE reminded_at = 0
		  AND start_at > 0
		  AND start_at >= ?
		  AND start_at <= ?
		  AND LOWER(COALESCE(rsvp_status, '')) != 'cancelled'
		  AND UPPER(COALESCE(method, '')) != 'CANCEL'
		ORDER BY start_at ASC, id ASC
	`, calendarEventSelectColumns), nowUnix, nowUnix+leadSec)
	if err != nil {
		return nil, err
	}
	events := make([]CalendarEvent, 0)
	for rows.Next() {
		ev, sErr := scanCalendarEvent(rows)
		if sErr != nil {
			_ = rows.Close()
			return nil, sErr
		}
		events = append(events, ev)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()
	for i := range events {
		if _, err := tx.Exec(`UPDATE calendar_events SET reminded_at = ? WHERE id = ?`, nowUnix, events[i].ID); err != nil {
			return nil, err
		}
		events[i].RemindedAt = nowUnix
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return events, nil
}

func icsEscapeText(raw string) string {
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, ";", `\;`)
	s = strings.ReplaceAll(s, ",", `\,`)
	s = strings.ReplaceAll(s, "\n", `\n`)
	return s
}

func icsSanitizeSingleLine(raw string) string {
	s := strings.ReplaceAll(raw, "\r", "")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.TrimSpace(s)
}

func icsParamValue(raw string) string {
	s := icsSanitizeSingleLine(raw)
	if s == "" {
		return ""
	}
	s = strings.ReplaceAll(s, `"`, `'`)
	if strings.ContainsAny(s, ";:,") {
		return `"` + s + `"`
	}
	return s
}

func icsFoldLine(line string) string {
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

func appendICSLine(b *strings.Builder, line string) {
	b.WriteString(icsFoldLine(line))
	b.WriteString("\r\n")
}

func formatICSDateUTC(unix int64) string {
	return time.Unix(unix, 0).UTC().Format("20060102T150405Z")
}

func formatICSDateOnly(unix int64) string {
	return time.Unix(unix, 0).UTC().Format("20060102")
}

func icsPartstat(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "accepted", "accept":
		return "ACCEPTED"
	case "declined", "decline", "rejected":
		return "DECLINED"
	case "tentative", "maybe":
		return "TENTATIVE"
	case "delegated":
		return "DELEGATED"
	default:
		return "NEEDS-ACTION"
	}
}

// BuildICSFeed 生成合法的 RFC 5545 VCALENDAR（包含 VEVENT 与带截止时间的未完成 VTODO），
// 仅包含日程与待办元数据，绝不泄露邮件正文或附件内容。
func BuildICSFeed(events []CalendarEvent, tasks []Task) string {
	var b strings.Builder
	appendICSLine(&b, "BEGIN:VCALENDAR")
	appendICSLine(&b, "VERSION:2.0")
	appendICSLine(&b, "PRODID:-//MailLite//Calendar Feed//CN")
	appendICSLine(&b, "CALSCALE:GREGORIAN")
	appendICSLine(&b, "METHOD:PUBLISH")
	appendICSLine(&b, "X-WR-CALNAME:MailLite")
	now := time.Now().UTC()

	for _, ev := range events {
		startAt := ev.StartAt
		if startAt <= 0 {
			continue
		}
		endAt := ev.EndAt
		if endAt <= startAt {
			if ev.AllDay {
				endAt = startAt + 86400
			} else {
				endAt = startAt + 3600
			}
		}
		uid := strings.TrimSpace(ev.ICSUID)
		if uid == "" {
			uid = fmt.Sprintf("maillite-event-%d@maillite.local", ev.ID)
		}
		dtstamp := now
		if ev.UpdatedAt > 0 {
			dtstamp = time.Unix(ev.UpdatedAt, 0).UTC()
		}
		cancelled := strings.EqualFold(ev.RSVPStatus, "cancelled") || strings.EqualFold(ev.Method, "CANCEL")
		appendICSLine(&b, "BEGIN:VEVENT")
		appendICSLine(&b, "UID:"+icsSanitizeSingleLine(uid))
		appendICSLine(&b, "DTSTAMP:"+dtstamp.Format("20060102T150405Z"))
		if ev.UpdatedAt > 0 {
			appendICSLine(&b, "LAST-MODIFIED:"+formatICSDateUTC(ev.UpdatedAt))
		}
		if ev.Sequence > 0 {
			appendICSLine(&b, fmt.Sprintf("SEQUENCE:%d", ev.Sequence))
		}
		if ev.AllDay {
			appendICSLine(&b, "DTSTART;VALUE=DATE:"+formatICSDateOnly(startAt))
			appendICSLine(&b, "DTEND;VALUE=DATE:"+formatICSDateOnly(endAt))
		} else {
			appendICSLine(&b, "DTSTART:"+formatICSDateUTC(startAt))
			appendICSLine(&b, "DTEND:"+formatICSDateUTC(endAt))
		}
		appendICSLine(&b, "SUMMARY:"+icsEscapeText(ev.Title))
		if strings.TrimSpace(ev.Description) != "" {
			appendICSLine(&b, "DESCRIPTION:"+icsEscapeText(ev.Description))
		}
		if strings.TrimSpace(ev.Location) != "" {
			appendICSLine(&b, "LOCATION:"+icsEscapeText(ev.Location))
		}
		if strings.TrimSpace(ev.MeetingURL) != "" {
			appendICSLine(&b, "URL:"+icsSanitizeSingleLine(ev.MeetingURL))
		}
		if ev.OrganizerEmail != "" || ev.OrganizerName != "" {
			line := "ORGANIZER"
			if name := icsParamValue(ev.OrganizerName); name != "" {
				line += ";CN=" + name
			}
			if ev.OrganizerEmail != "" {
				line += ":mailto:" + icsSanitizeSingleLine(ev.OrganizerEmail)
			} else {
				line += ":"
			}
			appendICSLine(&b, line)
		}
		for _, att := range ev.Attendees {
			if strings.TrimSpace(att.Email) == "" {
				continue
			}
			line := "ATTENDEE"
			if cn := icsParamValue(att.Name); cn != "" {
				line += ";CN=" + cn
			}
			line += ";ROLE=REQ-PARTICIPANT;PARTSTAT=" + icsPartstat(att.Status) + ";RSVP=TRUE"
			line += ":mailto:" + icsSanitizeSingleLine(att.Email)
			appendICSLine(&b, line)
		}
		if cancelled {
			appendICSLine(&b, "STATUS:CANCELLED")
		} else {
			appendICSLine(&b, "STATUS:CONFIRMED")
		}
		appendICSLine(&b, "END:VEVENT")
	}

	for _, t := range tasks {
		if t.DueAt <= 0 || strings.EqualFold(strings.TrimSpace(t.Status), "done") || strings.EqualFold(strings.TrimSpace(t.Status), "completed") {
			continue
		}
		dtstamp := now
		if t.UpdatedAt > 0 {
			dtstamp = time.Unix(t.UpdatedAt, 0).UTC()
		}
		appendICSLine(&b, "BEGIN:VTODO")
		appendICSLine(&b, fmt.Sprintf("UID:maillite-task-%d@maillite.local", t.ID))
		appendICSLine(&b, "DTSTAMP:"+dtstamp.Format("20060102T150405Z"))
		appendICSLine(&b, "DUE:"+formatICSDateUTC(t.DueAt))
		appendICSLine(&b, "SUMMARY:"+icsEscapeText(t.Title))
		if strings.TrimSpace(t.Notes) != "" {
			appendICSLine(&b, "DESCRIPTION:"+icsEscapeText(t.Notes))
		}
		prio := t.Priority
		if prio < 1 {
			prio = 1
		}
		if prio > 9 {
			prio = 9
		}
		appendICSLine(&b, fmt.Sprintf("PRIORITY:%d", prio))
		appendICSLine(&b, "STATUS:NEEDS-ACTION")
		appendICSLine(&b, "PERCENT-COMPLETE:0")
		appendICSLine(&b, "END:VTODO")
	}

	appendICSLine(&b, "END:VCALENDAR")
	return b.String()
}

// sortCalendarConflicts 保证冲突输出顺序稳定（按开始时间与 ID 升序）。
func sortCalendarConflicts(list []CalendarConflict) {
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].StartAt != list[j].StartAt {
			return list[i].StartAt < list[j].StartAt
		}
		return list[i].ID < list[j].ID
	})
}
