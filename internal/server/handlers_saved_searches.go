package server

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"mailbox-hub/internal/store"
)

func (s *Server) registerSavedSearchRoutes() {
	s.mux.HandleFunc("GET /api/saved-searches", s.handleListSavedSearches)
	s.mux.HandleFunc("POST /api/saved-searches", s.handleCreateSavedSearch)
	s.mux.HandleFunc("PUT /api/saved-searches/{id}", s.handleUpdateSavedSearch)
	s.mux.HandleFunc("DELETE /api/saved-searches/{id}", s.handleDeleteSavedSearch)
}

func parseSavedSearchPathID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(strings.TrimSpace(r.PathValue("id")), 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func (s *Server) handleListSavedSearches(w http.ResponseWriter, r *http.Request) {
	list, err := s.store.ListSavedSearches()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.SavedSearch{}
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateSavedSearch(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "保存搜索条件") {
		return
	}
	var in store.SavedSearchInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	created, err := s.store.CreateSavedSearch(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

func (s *Server) handleUpdateSavedSearch(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "修改已保存搜索") {
		return
	}
	id, ok := parseSavedSearchPathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的已保存搜索 ID")
		return
	}
	var in store.SavedSearchInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	updated, err := s.store.UpdateSavedSearch(id, in)
	if err != nil {
		if errors.Is(err, store.ErrSavedSearchNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteSavedSearch(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "删除已保存搜索") {
		return
	}
	id, ok := parseSavedSearchPathID(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的已保存搜索 ID")
		return
	}
	if err := s.store.DeleteSavedSearch(id); err != nil {
		if errors.Is(err, store.ErrSavedSearchNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}