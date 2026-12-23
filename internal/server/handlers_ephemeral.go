package server

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"
	"golang.org/x/time/rate"

	"mailbox-hub/internal/mail"
)

const (
	ephemeralMaxAccounts   = 10
	ephemeralMaxMsgPerAcct = 10
	ephemeralDefaultLimit  = 5
	// 合法账号上限之外还必须限制总有效行数，避免大量无效文本行各自进入并发任务长时间占满全局唯一 ephemeralSem
	ephemeralMaxInputLines = 50
)

type ephemeralPreviewRequest struct {
	Lines           string `json:"lines"`
	PerAccountLimit int    `json:"per_account_limit"`
}

// EphemeralPreviewResponse 无痕零落盘快查汇总响应
type EphemeralPreviewResponse struct {
	Total        int                           `json:"total"`
	SuccessCount int                           `json:"success_count"`
	FailedCount  int                           `json:"failed_count"`
	Results      []mail.EphemeralAccountResult `json:"results"`
}

// handleEphemeralPreview 内存直连只读快查邮件（全局单并发门控 + 错峰拉取，零落盘零入库）
func (s *Server) handleEphemeralPreview(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "无痕快查邮件") {
		return
	}
	if s.ephemeralSem == nil || !s.ephemeralSem.TryAcquire(1) {
		writeError(w, http.StatusTooManyRequests, "当前已有无痕快查任务正在进行，请稍候再试")
		return
	}
	defer s.ephemeralSem.Release(1)

	var req ephemeralPreviewRequest
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数格式错误") {
		return
	}
	if s.manager == nil {
		writeError(w, http.StatusServiceUnavailable, "邮件管理器尚未就绪")
		return
	}

	perAccountLimit := req.PerAccountLimit
	if perAccountLimit <= 0 {
		perAccountLimit = ephemeralDefaultLimit
	}
	if perAccountLimit > ephemeralMaxMsgPerAcct {
		perAccountLimit = ephemeralMaxMsgPerAcct
	}

	rawLines := strings.Split(req.Lines, "\n")
	validLines := make([]string, 0, len(rawLines))
	for _, rawLine := range rawLines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		validLines = append(validLines, line)
	}
	if len(validLines) == 0 {
		writeError(w, http.StatusBadRequest, "请至少提供 1 个要快查的账号行")
		return
	}
	if len(validLines) > ephemeralMaxInputLines {
		writeError(w, http.StatusBadRequest, "无痕快查单次最多接受 50 行账号输入，请清理无效行或分批查询")
		return
	}

	type ephemeralJob struct {
		index      int
		email      string
		parsed     parsedBatchAccount
		setupError string
	}
	jobs := make([]ephemeralJob, 0, len(validLines))
	validAccountCount := 0
	for _, line := range validLines {
		parsed := parseBatchAccountLine(line)
		job := ephemeralJob{
			index:  len(jobs),
			email:  parsed.email,
			parsed: parsed,
		}
		if parsed.email == "" || (parsed.secret == "" && parsed.refreshToken == "") {
			job.setupError = "无法识别「邮箱 + 密码/授权码」或「邮箱 + RefreshToken + ClientID」格式"
		} else {
			validAccountCount++
		}
		jobs = append(jobs, job)
	}
	if validAccountCount > ephemeralMaxAccounts {
		writeError(w, http.StatusBadRequest, "无痕快查单次最多支持 10 个账号，请分批查询")
		return
	}

	settings, _ := s.store.GetSettings()
	defaults := loadBatchLineDefaults(settings)

	results := make([]mail.EphemeralAccountResult, len(jobs))
	for i := range jobs {
		results[i] = mail.EphemeralAccountResult{
			Index:    jobs[i].index,
			Email:    jobs[i].email,
			Messages: []mail.EphemeralMessageItem{},
		}
	}

	var limiterMu sync.Mutex
	limiters := make(map[string]*rate.Limiter)
	getLimiter := func(key string) *rate.Limiter {
		limiterMu.Lock()
		defer limiterMu.Unlock()
		if existing, ok := limiters[key]; ok {
			return existing
		}
		l := rate.NewLimiter(rate.Every(250*time.Millisecond), 1)
		limiters[key] = l
		return l
	}

	var g errgroup.Group
	g.SetLimit(4)
	for i := range jobs {
		job := jobs[i]
		g.Go(func() error {
			res := mail.EphemeralAccountResult{
				Index:    job.index,
				Email:    job.email,
				Messages: []mail.EphemeralMessageItem{},
			}
			if job.setupError != "" {
				res.Error = mail.SanitizeSensitiveError(errors.New(job.setupError))
				results[job.index] = res
				return nil
			}
			itemCtx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
			defer cancel()

			pwdSecret := mail.SecretBytes(job.parsed.secret)
			refreshSecret := mail.SecretBytes(job.parsed.refreshToken)
			clientSecret := mail.SecretBytes(job.parsed.clientSecret)
			defer func() {
				pwdSecret.Wipe()
				refreshSecret.Wipe()
				clientSecret.Wipe()
			}()

			parsed := job.parsed
			parsed.secret = pwdSecret.UnsafeString()
			parsed.refreshToken = refreshSecret.UnsafeString()
			parsed.clientSecret = clientSecret.UnsafeString()
			accIn, bErr := buildInlineBatchAccountInput(parsed, defaults)
			if bErr != nil {
				res.Email = parsed.email
				res.Error = mail.SanitizeSensitiveError(bErr)
				results[job.index] = res
				return nil
			}
			applyPresetDefaults(itemCtx, &accIn)
			if pErr := applyParsedProxySpec(&accIn, parsed.proxySpec); pErr != nil {
				res.Email = parsed.email
				res.Error = mail.SanitizeSensitiveError(pErr)
				results[job.index] = res
				return nil
			}
			testIn := accountInputToTestConnectionInput(0, accIn)
			effectiveHost := strings.TrimSpace(accIn.IMAPHost)
			if effectiveHost == "" {
				effectiveHost = mail.InferPreset(accIn.Email).IMAPHost
			}
			effectiveProxy := mail.ResolveEffectiveProxy(accIn.ProxyMode, accIn.CustomProxy, settings.GlobalProxy)
			limiterKey := strings.ToLower(strings.TrimSpace(effectiveHost)) + "|" + effectiveProxy
			if wErr := getLimiter(limiterKey).Wait(r.Context()); wErr != nil {
				res.Error = mail.SanitizeSensitiveError(wErr)
				results[job.index] = res
				return nil
			}
			preview := s.manager.PreviewEphemeralAccount(itemCtx, testIn, perAccountLimit)
			preview.Index = job.index
			if preview.Messages == nil {
				preview.Messages = []mail.EphemeralMessageItem{}
			}
			if preview.Error != "" {
				preview.Error = mail.SanitizeSensitiveError(errors.New(preview.Error))
			}
			results[job.index] = preview
			return nil
		})
	}
	_ = g.Wait()

	successCount := 0
	for _, item := range results {
		if item.Success {
			successCount++
		}
	}
	writeJSON(w, http.StatusOK, EphemeralPreviewResponse{
		Total:        len(results),
		SuccessCount: successCount,
		FailedCount:  len(results) - successCount,
		Results:      results,
	})
}
