package server

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"mailbox-hub/internal/store"
)

const maxTGFolderMembershipBatch = 500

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

	bundle, err := s.store.QueryTGThreadsView(mode, store.ThreadQuery{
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
		if errors.Is(err, store.ErrInvalidSearchQuery) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if bundle.CustomFolders == nil {
		bundle.CustomFolders = []store.TGCustomFolder{}
	}
	if bundle.Mode == "channel" {
		if bundle.Channels == nil {
			bundle.Channels = []store.ChannelThread{}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"mode":            "channel",
			"channels":        bundle.Channels,
			"total":           bundle.Total,
			"otp_bot":         bundle.OTPBot,
			"archived":        bundle.Archived,
			"category_counts": bundle.CategoryCounts,
			"custom_folders":  bundle.CustomFolders,
		})
		return
	}
	if bundle.Senders == nil {
		bundle.Senders = []store.SenderThread{}
	}
	payload := map[string]any{
		"mode":            "sender",
		"senders":         bundle.Senders,
		"total":           bundle.Total,
		"otp_bot":         bundle.OTPBot,
		"archived":        bundle.Archived,
		"category_counts": bundle.CategoryCounts,
		"custom_folders":  bundle.CustomFolders,
	}
	if bundle.TriageCleanable != nil {
		payload["triage_cleanable"] = *bundle.TriageCleanable
	}
	writeJSON(w, http.StatusOK, payload)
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
		if errors.Is(err, store.ErrInvalidSearchQuery) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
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
		Action     string   `json:"action"`      // pin | unpin | mute | unmute | archive | unarchive | set_people | set_feeds | clear_category | set_alias | clear_alias
		CustomName string   `json:"custom_name"` // 仅 set_alias 时生效（空串表示恢复原发件人名）
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数错误") {
		return
	}
	act := strings.ToLower(strings.TrimSpace(req.Action))
	if act == "set_alias" || act == "clear_alias" {
		targetKey := strings.TrimSpace(req.SenderKey)
		if targetKey == "" && len(req.SenderKeys) > 0 {
			targetKey = strings.TrimSpace(req.SenderKeys[0])
		}
		nextAlias := req.CustomName
		if act == "clear_alias" {
			nextAlias = ""
		}
		saved, err := s.store.UpdateSenderAlias(targetKey, nextAlias)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		resolvedSenderName := saved
		if resolvedSenderName == "" {
			resolvedSenderName = s.store.ResolveSenderOriginalName(targetKey)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"affected":    1,
			"custom_name": saved,
			"sender_name": resolvedSenderName,
		})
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
	if (act == "block" || act == "unblock") && s.hub != nil {
		if accounts, aErr := s.store.ListAccounts(); aErr == nil {
			for _, acc := range accounts {
				if s.manager != nil {
					s.manager.DecorateAccount(&acc)
				}
				s.hub.Broadcast("account_updated", acc)
			}
		}
		if counts, cErr := s.store.GetOverviewCounts(); cErr == nil {
			s.hub.Broadcast("overview_counts", counts)
		}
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
		if errors.Is(err, store.ErrInvalidSearchQuery) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

func (s *Server) handleListTGFolders(w http.ResponseWriter, r *http.Request) {
	accID, _ := strconv.ParseInt(r.URL.Query().Get("account_id"), 10, 64)
	folders, err := s.store.ListTGCustomFoldersForAccount(accID)
	if err != nil {
		if errors.Is(err, store.ErrInvalidSearchQuery) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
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
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数错误") {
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
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数错误") {
		return
	}
	folders, err := s.store.ReorderTGCustomFolders(req.OrderedIDs)
	if err != nil {
		if errors.Is(err, store.ErrInvalidSearchQuery) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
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
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数错误") {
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
		SenderKey  string   `json:"sender_key"`
		SenderKeys []string `json:"sender_keys"`
		Action     string   `json:"action"` // add | remove | toggle
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数错误") {
		return
	}
	if len(req.SenderKeys) > 0 {
		rawKeys := make([]string, 0, len(req.SenderKeys)+1)
		if strings.TrimSpace(req.SenderKey) != "" {
			rawKeys = append(rawKeys, req.SenderKey)
		}
		rawKeys = append(rawKeys, req.SenderKeys...)

		seen := make(map[string]struct{}, len(rawKeys))
		mergedKeys := make([]string, 0, len(rawKeys))
		for _, raw := range rawKeys {
			key := strings.ToLower(strings.TrimSpace(raw))
			if key == "" {
				continue
			}
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			mergedKeys = append(mergedKeys, key)
			if len(mergedKeys) > maxTGFolderMembershipBatch {
				writeError(w, http.StatusBadRequest, fmt.Sprintf("单次最多批量更新 %d 个联系人文件夹归属", maxTGFolderMembershipBatch))
				return
			}
		}

		affected, err := s.store.UpdateTGFolderMembershipBatch(id, mergedKeys, req.Action)
		if err != nil {
			if strings.Contains(err.Error(), "不存在") {
				writeError(w, http.StatusNotFound, err.Error())
				return
			}
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"affected": affected,
		})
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
