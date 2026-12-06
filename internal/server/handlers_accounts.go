package server

import (
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/service"
	"mailbox-hub/internal/store"
)

func (s *Server) handlePresets(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, mail.AllPresets())
}

func (s *Server) handleListAccounts(w http.ResponseWriter, _ *http.Request) {
	list, err := s.store.ListAccounts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.Account{}
	}
	if s.manager != nil {
		s.manager.DecorateAccounts(list)
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "添加邮箱账号") {
		return
	}
	var in store.AccountInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	applyPresetDefaults(&in)

	acc, err := s.store.CreateAccount(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.manager != nil {
		go s.manager.ReloadAccount(acc.ID)
	}
	if s.hub != nil {
		s.hub.Broadcast("account_updated", acc)
	}
	writeJSON(w, http.StatusCreated, acc)
}

var reBatchSplit = regexp.MustCompile(`(?:\s*----\s*|\s*\|\s*|\s*,\s*|\t+|\s{2,})`)

func (s *Server) handleBatchImportAccounts(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "批量导入邮箱账号") {
		return
	}
	var req struct {
		Lines             string `json:"lines"`
		InitialFetchLimit int    `json:"initial_fetch_limit"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数格式错误") {
		return
	}
	if req.InitialFetchLimit == 0 {
		req.InitialFetchLimit = 50
	} else if req.InitialFetchLimit < 0 {
		req.InitialFetchLimit = store.FullSyncFetchLimit
	}

	rawLines := strings.Split(req.Lines, "\n")
	validLines := make([]string, 0, len(rawLines))
	for _, rawLine := range rawLines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		validLines = append(validLines, line)
		if len(validLines) > maxBatchImportLines {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("单次批量导入最多支持 %d 行账号，请分批导入", maxBatchImportLines))
			return
		}
	}

	type itemFailure struct {
		Line  string `json:"line"`
		Error string `json:"error"`
	}
	var created []store.Account
	var failed []itemFailure

	for _, line := range validLines {
		email, secret := parseBatchLine(line)
		if email == "" || secret == "" {
			failed = append(failed, itemFailure{
				Line:  maskBatchLine(line),
				Error: "无法识别「邮箱 + 密码/授权码」格式",
			})
			continue
		}

		in := store.AccountInput{
			Email:             email,
			Password:          secret,
			InitialFetchLimit: req.InitialFetchLimit,
		}
		applyPresetDefaults(&in)

		acc, err := s.store.CreateAccount(in)
		if err != nil {
			failed = append(failed, itemFailure{
				Line:  email,
				Error: err.Error(),
			})
			continue
		}
		created = append(created, *acc)
		if s.manager != nil {
			go s.manager.ReloadAccount(acc.ID)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"created_count": len(created),
		"failed_count":  len(failed),
		"created":       created,
		"failed":        failed,
	})
}

func (s *Server) handleTestAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "测试邮箱连接") {
		return
	}
	var in mail.TestConnectionInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}
	res := s.manager.TestConnection(r.Context(), in)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleReorderAccounts(w http.ResponseWriter, r *http.Request) {
	var req struct {
		OrderedIDs []int64 `json:"ordered_ids"`
	}
	if !decodeJSONRequest(w, r, 64<<10, &req, false, "请求参数格式错误") {
		return
	}
	if len(req.OrderedIDs) == 0 {
		writeError(w, http.StatusBadRequest, "账号排序列表不能为空")
		return
	}
	list, err := s.store.ReorderAccounts(req.OrderedIDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.Account{}
	}
	ordered := make([]int64, 0, len(list))
	for _, acc := range list {
		ordered = append(ordered, acc.ID)
	}
	if s.manager != nil {
		s.manager.DecorateAccounts(list)
	}
	if s.hub != nil {
		s.hub.Broadcast("accounts_reordered", map[string]any{
			"ordered_ids": ordered,
		})
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleUpdateAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "修改邮箱账号") {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	var in store.AccountInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	acc, err := s.store.UpdateAccount(id, in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.manager != nil {
		if acc.Enabled && acc.InitialFetchLimit == store.FullSyncFetchLimit {
			s.manager.DecorateAccount(acc)
		} else {
			acc.SyncingFull = false
			acc.SyncQueued = false
			acc.SyncSynced = 0
			acc.SyncTotal = 0
		}
		go s.manager.ReloadAccount(acc.ID)
	}
	if s.hub != nil {
		s.hub.Broadcast("account_updated", acc)
	}
	writeJSON(w, http.StatusOK, acc)
}

func (s *Server) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "删除邮箱账号") {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	if s.manager != nil {
		s.manager.RemoveAccount(id)
	}
	attPaths, err := s.store.DeleteAccount(id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	for _, p := range attPaths {
		_ = service.MoveFileToTrash(p)
	}
	if s.hub != nil {
		if counts, cErr := s.store.GetOverviewCounts(); cErr == nil {
			s.hub.Broadcast("overview_counts", counts)
		}
		s.hub.Broadcast("account_deleted", map[string]int64{"id": id})
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSyncAccount(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	if s.manager != nil {
		s.manager.SyncAccountNow(r.Context(), id, 1800*time.Millisecond)
	}
	s.reconcileExternalNewMessages()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleFullSyncAccount(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的账号 ID")
		return
	}
	var acc *store.Account
	if s.manager != nil {
		acc, err = s.manager.TriggerFullSync(id)
	} else {
		acc, err = s.store.RequestAccountFullSync(id)
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.hub != nil {
		s.hub.Broadcast("account_updated", acc)
	}
	writeJSON(w, http.StatusOK, acc)
}

func (s *Server) handleSyncAll(w http.ResponseWriter, r *http.Request) {
	if s.manager != nil {
		s.manager.SyncAllNow(r.Context(), 1800*time.Millisecond)
	}
	s.reconcileExternalNewMessages()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func applyPresetDefaults(in *store.AccountInput) {
	preset := mail.InferPreset(in.Email)
	if strings.TrimSpace(in.Provider) == "" {
		in.Provider = preset.Provider
	}
	if strings.TrimSpace(in.IMAPHost) == "" {
		in.IMAPHost = preset.IMAPHost
	}
	if in.IMAPPort <= 0 {
		in.IMAPPort = preset.IMAPPort
	}
	if strings.TrimSpace(in.ProxyMode) == "" {
		in.ProxyMode = preset.DefaultProxyMode
	}
	if in.InitialFetchLimit == 0 {
		in.InitialFetchLimit = 50
	} else if in.InitialFetchLimit < 0 {
		in.InitialFetchLimit = store.FullSyncFetchLimit
	}
}

func parseBatchLine(line string) (email, secret string) {
	if parts := reBatchSplit.Split(line, 2); len(parts) == 2 {
		return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
	}
	// 处理单个空格或冒号分隔，例如 "foo@gmail.com abcd efgh ijkl mnop" 或 "foo@gmail.com:abcdefghijklmnop"
	idxSpace := strings.IndexByte(line, ' ')
	idxColon := strings.IndexByte(line, ':')
	splitPos := -1
	if idxColon > 0 && (idxSpace < 0 || idxColon < idxSpace) && strings.Contains(line[:idxColon], "@") {
		splitPos = idxColon
	} else if idxSpace > 0 && strings.Contains(line[:idxSpace], "@") {
		splitPos = idxSpace
	}
	if splitPos > 0 {
		return strings.TrimSpace(line[:splitPos]), strings.TrimSpace(line[splitPos+1:])
	}
	return "", ""
}

// maskBatchLine 按字段分隔符仅保留邮箱部分并彻底脱敏后续凭据，防止短域名邮箱把密码前缀回显到前端
func maskBatchLine(line string) string {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return "***"
	}
	sepIdx := strings.IndexFunc(trimmed, func(r rune) bool {
		return unicode.IsSpace(r) || r == ',' || r == ';' || r == '|' || r == ':'
	})
	if dashIdx := strings.Index(trimmed, "----"); dashIdx >= 0 && (sepIdx < 0 || dashIdx < sepIdx) {
		sepIdx = dashIdx
	}

	firstField := trimmed
	if sepIdx >= 0 {
		firstField = trimmed[:sepIdx]
	}

	at := strings.IndexByte(firstField, '@')
	if at > 0 && at < len(firstField)-1 {
		runes := []rune(firstField)
		if len(runes) > 64 {
			firstField = string(runes[:64]) + "…"
		}
		return firstField + " ***"
	}
	return "***"
}
