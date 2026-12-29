package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/emersion/go-imap/v2"

	"mailbox-hub/internal/store"
)

func parsePositivePathID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(strings.TrimSpace(r.PathValue("id")), 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func parseFlexibleTimestamp(raw string) (int64, bool) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return 0, false
	}
	if n, err := strconv.ParseInt(v, 10, 64); err == nil {
		return n, true
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, v); err == nil {
			return t.Unix(), true
		}
	}
	return 0, false
}

func (s *Server) broadcastActionsChange(action string, payload map[string]any) {
	if s.hub == nil {
		return
	}
	body := make(map[string]any, len(payload)+3)
	for k, v := range payload {
		body[k] = v
	}
	body["action"] = action
	body["at"] = time.Now().Unix()
	s.hub.Broadcast("actions_changed", body)
	if s.store != nil {
		if counts, err := s.store.GetOverviewCountsByAccount(0); err == nil {
			s.hub.Broadcast("overview_counts", counts)
		}
	}
}

func (s *Server) wakeActionWorker() {
	if s.manager != nil {
		s.manager.WakeActionWorker()
	}
}

func (s *Server) handleSnoozeMessage(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	msgID, ok := parsePositivePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的邮件 ID")
		return
	}
	var raw map[string]any
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &raw, false, "请求参数格式错误") {
		return
	}
	var until int64
	var foundUntil bool
	for _, key := range []string{"snoozed_until", "until", "until_unix", "snooze_until", "remind_at"} {
		v, ok := raw[key]
		if !ok || v == nil {
			continue
		}
		switch val := v.(type) {
		case float64:
			until = int64(val)
			foundUntil = true
		case json.Number:
			if n, err := val.Int64(); err == nil {
				until = n
				foundUntil = true
			}
		case string:
			if ts, okParse := parseFlexibleTimestamp(val); okParse {
				until = ts
				foundUntil = true
			}
		}
		if foundUntil {
			break
		}
	}
	if !foundUntil || until <= 0 {
		writeError(w, http.StatusBadRequest, "请提供有效的稍后处理时间")
		return
	}
	note := ""
	for _, key := range []string{"note", "snooze_note"} {
		if v, ok := raw[key]; ok {
			if str, okStr := v.(string); okStr {
				note = str
				break
			}
		}
	}
	summary, err := s.store.SetMessageSnooze(msgID, until, note)
	if err != nil {
		if errors.Is(err, store.ErrMessageNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "设置稍后处理失败")
		return
	}
	s.broadcastActionsChange("message_snoozed", map[string]any{
		"message_id":    msgID,
		"snoozed_until": summary.SnoozedUntil,
	})
	s.wakeActionWorker()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": summary,
	})
}

func (s *Server) handleClearMessageSnooze(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	msgID, ok := parsePositivePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的邮件 ID")
		return
	}
	summary, err := s.store.SetMessageSnooze(msgID, 0, "")
	if err != nil {
		if errors.Is(err, store.ErrMessageNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "取消稍后处理失败")
		return
	}
	s.broadcastActionsChange("message_snooze_cleared", map[string]any{"message_id": msgID})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"message": summary,
	})
}

func (s *Server) handleListTasks(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	q := r.URL.Query()
	query := store.TaskQuery{
		Status: q.Get("status"),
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
	query.SenderKey = q.Get("sender_key")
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
	list, err := s.store.ListTasks(query)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": list,
		"total": len(list),
	})
}

func (s *Server) handleCreateTask(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	var in store.TaskInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	task, err := s.store.CreateTask(in)
	if err != nil {
		if errors.Is(err, store.ErrMessageNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.broadcastActionsChange("task_created", map[string]any{"task": task})
	s.wakeActionWorker()
	writeJSON(w, http.StatusCreated, task)
}

func (s *Server) handleUpdateTask(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	id, ok := parsePositivePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的待办 ID")
		return
	}
	var patch store.TaskPatch
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &patch, false, "请求参数格式错误") {
		return
	}
	oldTask, oldErr := s.store.GetTask(id)
	updated, err := s.store.UpdateTask(id, patch)
	if err != nil {
		if errors.Is(err, store.ErrTaskNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	action := "task_updated"
	markedRead := false
	if updated.Status == "done" && (oldErr != nil || oldTask == nil || oldTask.Status != "done") {
		action = "task_completed"
		if updated.MessageID > 0 {
			markedRead = s.markLinkedMessageRead(updated.MessageID)
		}
	} else if oldTask != nil && oldTask.Status == "done" && updated.Status != "done" {
		action = "task_reopened"
	}
	s.broadcastActionsChange(action, map[string]any{"task": updated, "message_marked_read": markedRead})
	s.wakeActionWorker()
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) markLinkedMessageRead(msgID int64) bool {
	if s.store == nil || msgID <= 0 {
		return false
	}
	targets, err := s.store.SetMessagesRead([]int64{msgID}, true)
	if err != nil {
		return false
	}
	if s.manager != nil && len(targets) > 0 {
		s.manager.QueueFlagUpdate(targets, imap.FlagSeen, true)
	}
	return true
}

func (s *Server) handleDeleteTask(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeError(w, http.StatusServiceUnavailable, "存储尚未初始化")
		return
	}
	id, ok := parsePositivePathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的待办 ID")
		return
	}
	if err := s.store.DeleteTask(id); err != nil {
		if errors.Is(err, store.ErrTaskNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, fmt.Sprintf("删除待办失败: %v", err))
		return
	}
	s.broadcastActionsChange("task_deleted", map[string]any{"task_id": id})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}
