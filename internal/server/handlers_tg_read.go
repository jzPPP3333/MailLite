package server

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"mailbox-hub/internal/store"
)

func (s *Server) handleTGThreads(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mode := strings.ToLower(strings.TrimSpace(q.Get("mode")))
	if mode != "channel" {
		mode = "sender"
	}
	accID, _ := strconv.ParseInt(q.Get("account_id"), 10, 64)
	filter := strings.TrimSpace(q.Get("filter"))
	archived := q.Get("archived") == "1"
	search := strings.TrimSpace(q.Get("search"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	otpBot, _ := s.store.GetOTPBotSummary(accID)
	archivedSummary, _ := s.store.GetArchivedSummary(accID)

	if mode == "channel" {
		channels, err := s.store.ListChannelThreads(filter, search)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"mode":     "channel",
			"channels": channels,
			"total":    len(channels),
			"otp_bot":  otpBot,
			"archived": archivedSummary,
		})
		return
	}

	senders, total, err := s.store.ListSenderThreads(store.ThreadQuery{
		AccountID: accID,
		Filter:    filter,
		Archived:  archived,
		Search:    search,
		Limit:     limit,
		Offset:    offset,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"mode":     "sender",
		"senders":  senders,
		"total":    total,
		"otp_bot":  otpBot,
		"archived": archivedSummary,
	})
}

func (s *Server) handleTGMessages(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	accID, _ := strconv.ParseInt(q.Get("account_id"), 10, 64)
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	items, total, err := s.store.ListChatMessages(store.ChatMessageQuery{
		SenderKey: q.Get("sender_key"),
		AccountID: accID,
		Filter:    q.Get("filter"),
		Search:    q.Get("search"),
		Limit:     limit,
		Offset:    offset,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
		"total": total,
	})
}

func (s *Server) handleUpdateTGPref(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SenderKey string `json:"sender_key"`
		Action    string `json:"action"` // pin | unpin | mute | unmute | archive | unarchive
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数错误")
		return
	}
	if err := s.store.UpdateSenderPref(req.SenderKey, req.Action); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
