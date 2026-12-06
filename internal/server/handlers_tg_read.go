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
	folderID, _ := strconv.ParseInt(q.Get("folder_id"), 10, 64)
	filter := strings.TrimSpace(q.Get("filter"))
	category := strings.ToLower(strings.TrimSpace(q.Get("category")))
	sortBy := strings.ToLower(strings.TrimSpace(q.Get("sort")))
	archived := q.Get("archived") == "1"
	search := strings.TrimSpace(q.Get("search"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))

	otpBot, _ := s.store.GetOTPBotSummary(accID)
	archivedSummary, _ := s.store.GetArchivedSummary(accID)
	customFolders, _ := s.store.ListTGCustomFoldersForAccount(accID)
	if customFolders == nil {
		customFolders = []store.TGCustomFolder{}
	}

	if mode == "channel" {
		channels, err := s.store.ListChannelThreads(filter, search)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"mode":            "channel",
			"channels":        channels,
			"total":           len(channels),
			"otp_bot":         otpBot,
			"archived":        archivedSummary,
			"category_counts": store.CategoryCounts{},
			"custom_folders":  customFolders,
		})
		return
	}

	senders, total, catCounts, err := s.store.ListSenderThreadsWithCounts(store.ThreadQuery{
		AccountID: accID,
		FolderID:  folderID,
		Filter:    filter,
		Category:  category,
		SortBy:    sortBy,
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
		"mode":            "sender",
		"senders":         senders,
		"total":           total,
		"otp_bot":         otpBot,
		"archived":        archivedSummary,
		"category_counts": catCounts,
		"custom_folders":  customFolders,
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
		SenderKey  string   `json:"sender_key"`
		SenderKeys []string `json:"sender_keys"`
		Action     string   `json:"action"` // pin | unpin | mute | unmute | archive | unarchive | set_people | set_feeds | clear_category
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数错误")
		return
	}
	keys := make([]string, 0, 1+len(req.SenderKeys))
	if strings.TrimSpace(req.SenderKey) != "" {
		keys = append(keys, req.SenderKey)
	}
	keys = append(keys, req.SenderKeys...)

	affected, err := s.store.UpdateSenderPrefsBatch(keys, req.Action)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"affected": affected,
	})
}

func (s *Server) handleTGTriage(w http.ResponseWriter, r *http.Request) {
	accID, _ := strconv.ParseInt(r.URL.Query().Get("account_id"), 10, 64)
	plan, err := s.store.GetTGTriagePlan(accID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

func (s *Server) handleListTGFolders(w http.ResponseWriter, r *http.Request) {
	accID, _ := strconv.ParseInt(r.URL.Query().Get("account_id"), 10, 64)
	folders, err := s.store.ListTGCustomFoldersForAccount(accID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if folders == nil {
		folders = []store.TGCustomFolder{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"folders": folders,
	})
}

func (s *Server) handleCreateTGFolder(w http.ResponseWriter, r *http.Request) {
	var in store.TGCustomFolderInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数错误")
		return
	}
	folder, err := s.store.CreateTGCustomFolder(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, folder)
}

func (s *Server) handleReorderTGFolders(w http.ResponseWriter, r *http.Request) {
	var req struct {
		OrderedIDs []int64 `json:"ordered_ids"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数错误")
		return
	}
	folders, err := s.store.ReorderTGCustomFolders(req.OrderedIDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if folders == nil {
		folders = []store.TGCustomFolder{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"folders": folders,
	})
}

func (s *Server) handleUpdateTGFolder(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的文件夹 ID")
		return
	}
	var in store.TGCustomFolderInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数错误")
		return
	}
	folder, err := s.store.UpdateTGCustomFolder(id, in)
	if err != nil {
		if strings.Contains(err.Error(), "不存在") {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, folder)
}

func (s *Server) handleDeleteTGFolder(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的文件夹 ID")
		return
	}
	if err := s.store.DeleteTGCustomFolder(id); err != nil {
		if strings.Contains(err.Error(), "不存在") {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTGFolderMembership(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的文件夹 ID")
		return
	}
	var req struct {
		SenderKey string `json:"sender_key"`
		Action    string `json:"action"` // add | remove | toggle
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求参数错误")
		return
	}
	inFolder, err := s.store.UpdateTGFolderMembership(id, req.SenderKey, req.Action)
	if err != nil {
		if strings.Contains(err.Error(), "不存在") {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"in_folder": inFolder,
	})
}
