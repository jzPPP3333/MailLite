package server

import (
	"net/http"
	"strconv"

	"mailbox-hub/internal/store"
)

func parseIdentityPathIDs(r *http.Request) (accountID int64, identityID int64, ok bool) {
	accountID, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || accountID <= 0 {
		return 0, 0, false
	}
	rawIdent := r.PathValue("identId")
	if rawIdent == "" {
		return accountID, 0, true
	}
	identityID, err = strconv.ParseInt(rawIdent, 10, 64)
	if err != nil || identityID <= 0 {
		return 0, 0, false
	}
	return accountID, identityID, true
}

func (s *Server) broadcastAccountWithIdentities(accountID int64) {
	if s.hub == nil {
		return
	}
	acc, err := s.store.GetAccount(accountID)
	if err != nil || acc == nil {
		return
	}
	s.hub.Broadcast("account_updated", acc)
}

func (s *Server) handleListAccountIdentities(w http.ResponseWriter, r *http.Request) {
	accountID, _, ok := parseIdentityPathIDs(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	if _, err := s.store.GetAccount(accountID); err != nil {
		writeError(w, http.StatusNotFound, "未找到该邮箱账号")
		return
	}
	list, err := s.store.ListAccountIdentities(accountID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.AccountIdentity{}
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateAccountIdentity(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "添加发件身份") {
		return
	}
	accountID, _, ok := parseIdentityPathIDs(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	var in store.AccountIdentityInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	created, err := s.store.CreateAccountIdentity(accountID, in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.broadcastAccountWithIdentities(accountID)
	writeJSON(w, http.StatusCreated, created)
}

func (s *Server) handleUpdateAccountIdentity(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "修改发件身份") {
		return
	}
	accountID, identityID, ok := parseIdentityPathIDs(r)
	if !ok || identityID <= 0 {
		writeError(w, http.StatusBadRequest, "无效的发件身份 ID")
		return
	}
	var in store.AccountIdentityInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	updated, err := s.store.UpdateAccountIdentity(accountID, identityID, in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.broadcastAccountWithIdentities(accountID)
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteAccountIdentity(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "删除发件身份") {
		return
	}
	accountID, identityID, ok := parseIdentityPathIDs(r)
	if !ok || identityID <= 0 {
		writeError(w, http.StatusBadRequest, "无效的发件身份 ID")
		return
	}
	if err := s.store.DeleteAccountIdentity(accountID, identityID); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.broadcastAccountWithIdentities(accountID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}