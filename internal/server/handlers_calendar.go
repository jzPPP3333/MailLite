package server

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/store"
)

func firstQueryTime(q map[string][]string, keys ...string) int64 {
	for _, key := range keys {
		vals := q[key]
		if len(vals) == 0 {
			continue
		}
		if ts, ok := parseFlexibleTimestamp(vals[0]); ok {
			return ts
		}
	}
	return 0
}

func queryBool(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func (s *Server) handleListCalendarEvents(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	q := r.URL.Query()
	query := store.CalendarEventQuery{
		FromUnix:         firstQueryTime(q, "from", "from_unix", "start"),
		ToUnix:           firstQueryTime(q, "to", "to_unix", "end"),
		OnlyMeetings:     queryBool(q.Get("only_meetings")),
		IncludeCancelled: queryBool(q.Get("include_cancelled")),
		SenderKey:        q.Get("sender_key"),
	}
	if v := strings.TrimSpace(q.Get("account_id")); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
			query.AccountID = n
		}
	}
	if v := strings.TrimSpace(q.Get("message_id")); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
			query.MessageID = n
		}
	}
	if v := strings.TrimSpace(q.Get("limit")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			query.Limit = n
		}
	}
	if v := strings.TrimSpace(q.Get("offset")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			query.Offset = n
		}
	}
	list, err := s.store.ListCalendarEvents(query)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": list,
		"total": len(list),
	})
}

func (s *Server) handleCreateCalendarEvent(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	var in store.CalendarEventInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	ev, err := s.store.CreateCalendarEvent(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.broadcastActionsChange("calendar_event_created", map[string]any{"event": ev})
	s.wakeActionWorker()
	writeJSON(w, http.StatusCreated, ev)
}

func (s *Server) handleUpdateCalendarEvent(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	id, ok := parsePositivePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的日程 ID")
		return
	}
	var patch store.CalendarEventPatch
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &patch, false, "请求参数格式错误") {
		return
	}
	ev, err := s.store.UpdateCalendarEvent(id, patch)
	if err != nil {
		if errors.Is(err, store.ErrCalendarEventNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.broadcastActionsChange("calendar_event_updated", map[string]any{"event": ev})
	s.wakeActionWorker()
	writeJSON(w, http.StatusOK, ev)
}

func (s *Server) handleDeleteCalendarEvent(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	id, ok := parsePositivePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的日程 ID")
		return
	}
	if err := s.store.DeleteCalendarEvent(id); err != nil {
		if errors.Is(err, store.ErrCalendarEventNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "删除日程失败")
		return
	}
	s.broadcastActionsChange("calendar_event_deleted", map[string]any{"event_id": id})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

func (s *Server) handleCalendarRSVP(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	id, ok := parsePositivePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的日程 ID")
		return
	}
	var req struct {
		Status    string `json:"status"`
		SendReply bool   `json:"send_reply"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数格式错误") {
		return
	}
	status := strings.ToLower(strings.TrimSpace(req.Status))
	switch status {
	case "accepted", "tentative", "declined":
	default:
		writeError(w, http.StatusBadRequest, "RSVP 状态仅支持 accepted / tentative / declined")
		return
	}
	ev, err := s.store.UpdateCalendarRSVP(id, status)
	if err != nil {
		if errors.Is(err, store.ErrCalendarEventNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	replyQueued := false
	replyError := ""
	if req.SendReply {
		organizer := strings.TrimSpace(ev.OrganizerEmail)
		if organizer == "" {
			replyError = "日程缺少组织者邮箱，未发送回复"
		} else if s.manager == nil {
			replyError = "发信队列尚未初始化，未发送回复"
		} else {
			acc := s.resolveEventAccount(ev)
			if acc == nil {
				replyError = "关联邮箱账号不存在，未发送回复"
			} else if store.IsCFInboundProvider(acc.Provider) {
				// Cloudflare Email Routing 纯入站账号没有远端发信能力，跳过回发
				replyError = "Cloudflare 纯入站账号不支持外发邮件，仅更新本地 RSVP 状态"
			} else {
				icsBody := mail.BuildRSVPReplyICS(*ev, acc.Email, status, time.Now())
				subjectTitle := strings.TrimSpace(ev.Title)
				if subjectTitle == "" {
					subjectTitle = "日程邀请"
				}
				enq := mail.EnqueueOutboxInput{
					SendMailInput: mail.SendMailInput{
						AccountID: acc.ID,
						To:        organizer,
						Subject:   "Re: " + subjectTitle,
						TextBody:  fmt.Sprintf("RSVP: %s\n%s", status, subjectTitle),
						Attachments: []mail.OutgoingAttachment{
							{
								Filename:    "rsvp-reply.ics",
								ContentType: "text/calendar; method=REPLY; charset=UTF-8",
								DataBase64:  base64.StdEncoding.EncodeToString([]byte(icsBody)),
							},
						},
					},
				}
				if _, enqErr := s.manager.EnqueueOutbox(r.Context(), enq); enqErr != nil {
					replyError = enqErr.Error()
				} else {
					replyQueued = true
				}
			}
		}
	}
	s.broadcastActionsChange("calendar_rsvp_updated", map[string]any{"event": ev, "rsvp_status": status})
	body := map[string]any{
		"ok":           true,
		"event":        ev,
		"reply_queued": replyQueued,
	}
	if replyError != "" {
		body["reply_error"] = replyError
	}
	writeJSON(w, http.StatusOK, body)
}

func (s *Server) resolveEventAccount(ev *store.CalendarEvent) *store.Account {
	if s.store == nil || ev == nil {
		return nil
	}
	if ev.AccountID > 0 {
		if acc, err := s.store.GetAccount(ev.AccountID); err == nil && acc != nil {
			return acc
		}
	}
	if ev.MessageID > 0 {
		if detail, err := s.store.GetMessage(ev.MessageID); err == nil && detail != nil && detail.AccountID > 0 {
			if acc, gErr := s.store.GetAccount(detail.AccountID); gErr == nil && acc != nil {
				return acc
			}
		}
	}
	return nil
}

func (s *Server) handleDownloadCalendarEventICS(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	id, ok := parsePositivePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的日程 ID")
		return
	}
	ev, err := s.store.GetCalendarEvent(id)
	if err != nil {
		if errors.Is(err, store.ErrCalendarEventNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "读取日程失败")
		return
	}
	payload := store.BuildICSFeed([]store.CalendarEvent{*ev}, nil)
	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="event-%d.ics"`, id))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, payload)
}

func (s *Server) handleRotateCalendarFeedToken(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	if !s.requireRemoteAdminAuth(w, r, "轮换日历订阅令牌") {
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		writeError(w, http.StatusInternalServerError, "生成日历订阅令牌失败")
		return
	}
	token := "mhc_" + hex.EncodeToString(raw)
	cfg.CalendarFeedToken = token
	cfg.HasCalendarFeedToken = true
	if err := s.store.SaveSettings(cfg); err != nil {
		writeError(w, http.StatusInternalServerError, "保存日历订阅令牌失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                      true,
		"token":                   token,
		"feed_path":               "/cal/" + token + ".ics",
		"has_calendar_feed_token": true,
	})
}

func (s *Server) handlePublicCalendarICS(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		http.NotFound(w, r)
		return
	}
	rawToken := r.PathValue("token")
	if !strings.HasSuffix(rawToken, ".ics") {
		http.NotFound(w, r)
		return
	}
	token := strings.TrimSuffix(rawToken, ".ics")
	if token == "" {
		http.NotFound(w, r)
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	expected := strings.TrimSpace(cfg.CalendarFeedToken)
	if expected == "" || subtle.ConstantTimeCompare([]byte(token), []byte(expected)) != 1 {
		http.NotFound(w, r)
		return
	}
	events, err := s.store.ListCalendarEvents(store.CalendarEventQuery{IncludeCancelled: false, Limit: 2000})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "生成日历订阅失败")
		return
	}
	tasks, err := s.store.ListTasks(store.TaskQuery{Status: "open", Limit: 1000})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "生成日历订阅失败")
		return
	}
	payload := store.BuildICSFeed(events, tasks)
	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = io.WriteString(w, payload)
}
