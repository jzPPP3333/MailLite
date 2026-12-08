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

func (s *Server) prepareAccountOAuthInput(r *http.Request, in *store.AccountInput, existing *store.Account) (string, error) {
	if in == nil {
		return "", nil
	}
	ticketID := strings.TrimSpace(in.OAuthTicket)
	if ticketID != "" {
		if s.manager == nil {
			return "", fmt.Errorf("邮件管理器尚未就绪")
		}
		if _, err := s.manager.ResolveOAuthCredentialsFromInput(r.Context(), in, false); err != nil {
			return "", err
		}
		return ticketID, nil
	}

	if strings.TrimSpace(in.OAuthRefreshToken) != "" {
		if strings.TrimSpace(in.AuthType) == "" {
			in.AuthType = store.AuthTypeOAuth2
		}
		settings, _ := s.store.GetSettings()
		if strings.TrimSpace(in.OAuthClientID) == "" {
			if existing != nil && strings.TrimSpace(existing.OAuthClientID) != "" {
				in.OAuthClientID = existing.OAuthClientID
			} else if strings.TrimSpace(settings.OutlookClientID) != "" {
				in.OAuthClientID = settings.OutlookClientID
			} else {
				in.OAuthClientID = mail.DefaultOutlookClientID()
			}
		}
		if strings.TrimSpace(in.OAuthClientID) == "" {
			return "", fmt.Errorf("OAuth2 模式需要填写 Microsoft Entra 应用 Client ID")
		}
		if strings.TrimSpace(in.OAuthTenant) == "" {
			if existing != nil && strings.TrimSpace(existing.OAuthTenant) != "" {
				in.OAuthTenant = existing.OAuthTenant
			} else if strings.TrimSpace(settings.OutlookTenant) != "" {
				in.OAuthTenant = settings.OutlookTenant
			} else {
				in.OAuthTenant = "common"
			}
		}
	}
	return "", nil
}

func (s *Server) rememberDefaultOutlookClientIfEmpty(acc *store.Account) {
	if acc == nil || acc.AuthType != store.AuthTypeOAuth2 || strings.TrimSpace(acc.OAuthClientID) == "" {
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		return
	}
	if strings.TrimSpace(cfg.OutlookClientID) != "" {
		return
	}
	cfg.OutlookClientID = strings.TrimSpace(acc.OAuthClientID)
	if strings.TrimSpace(cfg.OutlookTenant) == "" && strings.TrimSpace(acc.OAuthTenant) != "" {
		cfg.OutlookTenant = strings.TrimSpace(acc.OAuthTenant)
	}
	_ = s.store.SaveSettings(cfg)
}

func (s *Server) handleCreateAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "添加邮箱账号") {
		return
	}
	var in store.AccountInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	ticketToConsume, err := s.prepareAccountOAuthInput(r, &in, nil)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	applyPresetDefaults(&in)

	acc, err := s.store.CreateAccount(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if ticketToConsume != "" && s.manager != nil {
		_, _, _ = s.manager.ConsumeOAuthTicket(ticketToConsume)
	}
	s.rememberDefaultOutlookClientIfEmpty(acc)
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

	settings, _ := s.store.GetSettings()
	defaultClientID := strings.TrimSpace(settings.OutlookClientID)
	if defaultClientID == "" {
		defaultClientID = mail.DefaultOutlookClientID()
	}
	defaultTenant := strings.TrimSpace(settings.OutlookTenant)
	if defaultTenant == "" {
		defaultTenant = "common"
	}

	type itemFailure struct {
		Line  string `json:"line"`
		Error string `json:"error"`
	}
	var created []store.Account
	var failed []itemFailure

	for _, line := range validLines {
		parsed := parseBatchAccountLine(line)
		if parsed.email == "" || (parsed.secret == "" && parsed.refreshToken == "") {
			failed = append(failed, itemFailure{
				Line:  maskBatchLine(line),
				Error: "无法识别「邮箱 + 密码/授权码」或「邮箱 + RefreshToken + ClientID」格式",
			})
			continue
		}

		in := store.AccountInput{
			Email:             parsed.email,
			Password:          parsed.secret,
			InitialFetchLimit: req.InitialFetchLimit,
		}
		if parsed.isOAuth2 {
			in.AuthType = store.AuthTypeOAuth2
			in.OAuthProvider = "microsoft"
			in.OAuthRefreshToken = parsed.refreshToken
			in.OAuthClientID = parsed.clientID
			if in.OAuthClientID == "" {
				in.OAuthClientID = defaultClientID
			}
			in.OAuthTenant = defaultTenant
			if in.OAuthClientID == "" {
				failed = append(failed, itemFailure{
					Line:  parsed.email,
					Error: "OAuth2 账号缺少 Client ID（请在行末补充或先在设置中配置全局 Outlook Client ID）",
				})
				continue
			}
		}
		applyPresetDefaults(&in)

		if parsed.proxySpec != "" {
			switch strings.ToLower(parsed.proxySpec) {
			case "direct":
				in.ProxyMode = "direct"
				in.CustomProxy = ""
			case "auto", "auto_proxy":
				in.ProxyMode = "auto_proxy"
				in.CustomProxy = ""
			default:
				normalizedProxy, pErr := mail.ValidateProxyURL(parsed.proxySpec)
				if pErr != nil || normalizedProxy == "" {
					errText := "无效的自定义代理地址"
					if pErr != nil {
						errText = pErr.Error()
					}
					failed = append(failed, itemFailure{
						Line:  parsed.email,
						Error: errText,
					})
					continue
				}
				in.ProxyMode = "custom"
				in.CustomProxy = normalizedProxy
			}
		}

		acc, err := s.store.CreateAccount(in)
		if err != nil {
			failed = append(failed, itemFailure{
				Line:  parsed.email,
				Error: err.Error(),
			})
			continue
		}
		s.rememberDefaultOutlookClientIfEmpty(acc)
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
	existing, err := s.store.GetAccount(id)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var in store.AccountInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "请求参数格式错误") {
		return
	}
	ticketToConsume, err := s.prepareAccountOAuthInput(r, &in, existing)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	acc, err := s.store.UpdateAccount(id, in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if ticketToConsume != "" && s.manager != nil {
		_, _, _ = s.manager.ConsumeOAuthTicket(ticketToConsume)
	}
	s.rememberDefaultOutlookClientIfEmpty(acc)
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
	if strings.EqualFold(strings.TrimSpace(in.AuthType), store.AuthTypeOAuth2) && preset.Provider == "custom" {
		// 企业自定义域名走 Microsoft OAuth2 时，默认使用 Microsoft 365 官方统一 IMAP 网关
		preset = mail.InferPreset("user@outlook.com")
	}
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

type parsedBatchAccount struct {
	email        string
	secret       string
	proxySpec    string
	isOAuth2     bool
	refreshToken string
	clientID     string
}

func looksLikeRefreshToken(s string) bool {
	t := strings.TrimSpace(s)
	if len(t) < 16 || strings.ContainsAny(t, " \t\r\n") {
		return false
	}
	if strings.HasPrefix(t, "M.") || strings.HasPrefix(t, "0.A") || strings.HasPrefix(t, "1.A") {
		return true
	}
	return len(t) >= 48
}

func extractOAuthPair(a, b string) (refreshToken, clientID string, ok bool) {
	ta := strings.TrimSpace(a)
	tb := strings.TrimSpace(b)
	if mail.IsValidUUID(tb) && looksLikeRefreshToken(ta) {
		return ta, tb, true
	}
	if mail.IsValidUUID(ta) && looksLikeRefreshToken(tb) {
		return tb, ta, true
	}
	return "", "", false
}

func splitBatchColumns(trimmed string) []string {
	if strings.Contains(trimmed, "----") {
		parts := strings.Split(trimmed, "----")
		out := make([]string, 0, len(parts))
		for _, p := range parts {
			if s := strings.TrimSpace(p); s != "" {
				out = append(out, s)
			}
		}
		return out
	}
	for _, sep := range []string{"|", ",", "\t"} {
		if strings.Contains(trimmed, sep) {
			parts := strings.Split(trimmed, sep)
			out := make([]string, 0, len(parts))
			for _, p := range parts {
				if s := strings.TrimSpace(p); s != "" {
					out = append(out, s)
				}
			}
			return out
		}
	}
	return nil
}

// parseBatchAccountLine 支持普通「邮箱 + 密码/授权码 [+ 代理]」及 Outlook OAuth2 导出格式：
//   - email----password----refresh_token----client_id[----proxy]
//   - email----password----client_id----refresh_token[----proxy]
//   - email----refresh_token----client_id[----proxy]
func parseBatchAccountLine(line string) parsedBatchAccount {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return parsedBatchAccount{}
	}
	cols := splitBatchColumns(trimmed)
	if len(cols) == 0 {
		if fields := strings.Fields(trimmed); len(fields) >= 3 && strings.Contains(fields[0], "@") {
			cols = fields
		}
	}
	if len(cols) >= 3 && strings.Contains(cols[0], "@") {
		email := cols[0]
		work := cols[1:]
		proxySpec := ""
		if len(work) >= 3 && looksLikeBatchProxyToken(work[len(work)-1]) {
			proxySpec = work[len(work)-1]
			work = work[:len(work)-1]
		}
		if len(work) == 2 {
			if rt, cid, ok := extractOAuthPair(work[0], work[1]); ok {
				return parsedBatchAccount{
					email:        email,
					proxySpec:    proxySpec,
					isOAuth2:     true,
					refreshToken: rt,
					clientID:     cid,
				}
			}
		} else if len(work) == 3 {
			if rt, cid, ok := extractOAuthPair(work[1], work[2]); ok {
				return parsedBatchAccount{
					email:        email,
					secret:       work[0],
					proxySpec:    proxySpec,
					isOAuth2:     true,
					refreshToken: rt,
					clientID:     cid,
				}
			}
		}
	}
	em, sec, prx := parseBatchLineWithProxy(line)
	return parsedBatchAccount{
		email:     em,
		secret:    sec,
		proxySpec: prx,
	}
}

func parseBatchLine(line string) (email, secret string) {
	email, secret, _ = parseBatchLineWithProxy(line)
	return email, secret
}

// parseBatchLineWithProxy 解析批量导入单行记录，兼容两段式「邮箱 + 密码」与三段式「邮箱 + 密码 + 独立代理/direct」。
// 同时保护 Gmail 等含空格 16 位应用专用密码（如 "abcd efgh ijkl mnop"）不被误拆为第三列代理。
func parseBatchLineWithProxy(line string) (email, secret, proxySpec string) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return "", "", ""
	}

	// 1. 优先识别显式长分隔符 "----"，允许密码内部保留空格（如 Gmail 4x4 应用专用密码）
	if strings.Contains(trimmed, "----") {
		parts := strings.SplitN(trimmed, "----", 3)
		if len(parts) == 2 {
			return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), ""
		}
		if len(parts) == 3 {
			return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), strings.TrimSpace(parts[2])
		}
	}

	// 2. 识别竖线、逗号或制表符分隔（最多拆为 3 列）
	for _, sep := range []string{"|", ",", "\t"} {
		if strings.Contains(trimmed, sep) {
			parts := strings.SplitN(trimmed, sep, 3)
			if len(parts) == 2 {
				return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), ""
			}
			if len(parts) == 3 {
				return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), strings.TrimSpace(parts[2])
			}
		}
	}

	// 3. 识别连续多空格分隔（2 个及以上空格）
	if parts := reBatchSplit.Split(trimmed, 3); len(parts) >= 2 {
		if len(parts) == 2 {
			sec, prx := splitTrailingSpaceProxy(strings.TrimSpace(parts[1]))
			return strings.TrimSpace(parts[0]), sec, prx
		}
		return strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1]), strings.TrimSpace(parts[2])
	}

	// 4. 处理单个空格或冒号分隔，例如：
	//    - "foo@gmail.com abcd efgh ijkl mnop"
	//    - "foo@gmail.com abcd efgh ijkl mnop socks5://u:p@1.2.3.4:1080"
	//    - "foo@gmail.com:abcdefghijklmnop"
	//    - "foo@gmail.com:abcdefghijklmnop:socks5://1.2.3.4:1080"
	idxSpace := strings.IndexFunc(trimmed, unicode.IsSpace)
	idxColon := strings.IndexByte(trimmed, ':')
	if idxColon > 0 && (idxSpace < 0 || idxColon < idxSpace) && strings.Contains(trimmed[:idxColon], "@") {
		em := strings.TrimSpace(trimmed[:idxColon])
		rest := strings.TrimSpace(trimmed[idxColon+1:])
		if sec, prx := splitTrailingColonOrSpaceProxy(rest); sec != "" {
			return em, sec, prx
		}
		return em, rest, ""
	}
	if idxSpace > 0 && strings.Contains(trimmed[:idxSpace], "@") {
		em := strings.TrimSpace(trimmed[:idxSpace])
		rest := strings.TrimSpace(trimmed[idxSpace+1:])
		sec, prx := splitTrailingSpaceProxy(rest)
		return em, sec, prx
	}
	return "", "", ""
}

func splitTrailingSpaceProxy(rest string) (secret, proxySpec string) {
	lastSpace := strings.LastIndexFunc(rest, unicode.IsSpace)
	if lastSpace <= 0 {
		return rest, ""
	}
	candSecret := strings.TrimSpace(rest[:lastSpace])
	candProxy := strings.TrimSpace(rest[lastSpace+1:])
	if candSecret != "" && looksLikeBatchProxyToken(candProxy) {
		return candSecret, candProxy
	}
	return rest, ""
}

func splitTrailingColonOrSpaceProxy(rest string) (secret, proxySpec string) {
	if sec, prx := splitTrailingSpaceProxy(rest); prx != "" {
		return sec, prx
	}
	lower := strings.ToLower(rest)
	for _, marker := range []string{":http://", ":https://", ":socks5://", ":socks5h://", ":direct", ":auto_proxy"} {
		if idx := strings.LastIndex(lower, marker); idx > 0 {
			// 确保 :direct / :auto_proxy 位于行尾
			if (marker == ":direct" || marker == ":auto_proxy") && idx+len(marker) != len(lower) {
				continue
			}
			return strings.TrimSpace(rest[:idx]), strings.TrimSpace(rest[idx+1:])
		}
	}
	return rest, ""
}

func looksLikeBatchProxyToken(tok string) bool {
	s := strings.TrimSpace(tok)
	if s == "" {
		return false
	}
	lower := strings.ToLower(s)
	if lower == "direct" || lower == "auto" || lower == "auto_proxy" {
		return true
	}
	if strings.Contains(s, "://") {
		return true
	}
	// 匹配 [ipv6]:port
	if strings.HasPrefix(s, "[") {
		if closeIdx := strings.Index(s, "]:"); closeIdx > 1 {
			return isValidPortNumber(s[closeIdx+2:])
		}
		return false
	}
	// 匹配 user:pass@host:port 或 host:port
	hostPort := s
	if atIdx := strings.LastIndexByte(s, '@'); atIdx > 0 {
		hostPort = s[atIdx+1:]
	}
	parts := strings.Split(hostPort, ":")
	if len(parts) == 2 && parts[0] != "" && isValidPortNumber(parts[1]) {
		return true
	}
	// 匹配静态住宅代理导出格式 host:port:user:pass
	if !strings.Contains(s, "@") && len(parts) == 4 && parts[0] != "" && isValidPortNumber(parts[1]) && parts[2] != "" && parts[3] != "" {
		return true
	}
	return false
}

func isValidPortNumber(raw string) bool {
	if raw == "" || len(raw) > 5 {
		return false
	}
	p, err := strconv.Atoi(raw)
	return err == nil && p > 0 && p <= 65535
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
