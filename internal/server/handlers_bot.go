package server

import (
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/otp"
	"mailbox-hub/internal/store"
)

const (
	maxBotConcurrentLongPolls = 8
	botTriggerSyncCooldown    = 5 * time.Second
)

func extractBotHeaderToken(r *http.Request) string {
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(authHeader), "bearer ") {
		return strings.TrimSpace(authHeader[7:])
	}
	if h := strings.TrimSpace(r.Header.Get("X-Bot-Token")); h != "" {
		return h
	}
	if h := strings.TrimSpace(r.Header.Get("X-API-Token")); h != "" {
		return h
	}
	return ""
}

func (s *Server) authenticateBotRequest(w http.ResponseWriter, r *http.Request) (store.AgentBot, bool) {
	ip := s.clientIP(r)
	if ok, wait := s.checkAuthRateLimit(ip); !ok {
		writeError(w, http.StatusTooManyRequests, fmt.Sprintf("鉴权失败过多，请 %d 分钟后再试", int(wait.Minutes())+1))
		return store.AgentBot{}, false
	}
	if queryToken := strings.TrimSpace(r.URL.Query().Get("token")); queryToken != "" {
		s.recordAuthFailure(ip, "bot-query:"+queryToken)
		writeError(w, http.StatusUnauthorized, "禁止在 URL 查询参数中传递子 Bot 令牌，请通过 Authorization: Bearer mhb_... 或 X-Bot-Token 请求头传递以免泄露于访问日志")
		return store.AgentBot{}, false
	}
	rawTok := extractBotHeaderToken(r)
	if rawTok == "" {
		s.recordAuthFailure(ip, "bot:empty")
		writeError(w, http.StatusUnauthorized, "缺少子 Bot 令牌（请通过 Authorization: Bearer mhb_... 或 X-Bot-Token 请求头传递）")
		return store.AgentBot{}, false
	}
	bot, err := s.store.AuthenticateAgentBot(rawTok)
	if err != nil {
		if !strings.Contains(err.Error(), "已暂停") {
			s.recordAuthFailure(ip, "bot:"+rawTok)
		}
		writeError(w, http.StatusUnauthorized, err.Error())
		return store.AgentBot{}, false
	}
	s.recordAuthSuccess(ip)
	return bot, true
}

func (s *Server) acquireBotLongPollSlot(botID int64) (func(), bool) {
	s.botPollMu.Lock()
	if s.botActivePolls == nil {
		s.botActivePolls = make(map[int64]int)
	}
	cur := s.botActivePolls[botID]
	if cur >= maxBotConcurrentLongPolls {
		s.botPollMu.Unlock()
		return nil, false
	}
	s.botActivePolls[botID] = cur + 1
	s.botPollMu.Unlock()

	var once sync.Once
	release := func() {
		once.Do(func() {
			s.botPollMu.Lock()
			if n := s.botActivePolls[botID] - 1; n <= 0 {
				delete(s.botActivePolls, botID)
			} else {
				s.botActivePolls[botID] = n
			}
			s.botPollMu.Unlock()
		})
	}
	return release, true
}

func (s *Server) shouldTriggerBotSyncAll(now time.Time) bool {
	nowNs := now.UnixNano()
	for {
		lastNs := s.lastBotSyncAllNs.Load()
		if lastNs > 0 && time.Duration(nowNs-lastNs) < botTriggerSyncCooldown {
			return false
		}
		if s.lastBotSyncAllNs.CompareAndSwap(lastNs, nowNs) {
			return true
		}
	}
}

func (s *Server) triggerBotSyncAllThrottled() {
	if s.manager == nil {
		return
	}
	if s.shouldTriggerBotSyncAll(time.Now()) {
		s.manager.TriggerSyncAll()
	}
}

// handleBotAirlockGetMe 返回当前 mhb_* 子 Bot 的句柄、白名单隔离范围与确认水位（零邮件数据）
func (s *Server) handleBotAirlockGetMe(w http.ResponseWriter, r *http.Request) {
	bot, ok := s.authenticateBotRequest(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"airlock": "zero_mail_content",
		"result": map[string]any{
			"id":              bot.ID,
			"is_bot":          true,
			"name":            bot.Name,
			"username":        bot.Username,
			"allowed_targets": bot.AllowedTargets,
			"last_offset":     bot.LastOffset,
			"extract_count":   bot.ExtractCount,
		},
	})
}

// handleBotAirlockWaitOTP 零正文隔离舱阻塞等码接口（支持 wait / consume / fresh_only / unconsumed / to / domain / platform）
func (s *Server) handleBotAirlockWaitOTP(w http.ResponseWriter, r *http.Request) {
	bot, ok := s.authenticateBotRequest(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	toEmail := strings.TrimSpace(q.Get("to"))
	if toEmail == "" {
		toEmail = strings.TrimSpace(q.Get("email"))
	}
	domain := strings.TrimSpace(q.Get("domain"))
	platform := strings.TrimSpace(q.Get("platform"))
	afterID, _ := strconv.ParseInt(q.Get("after_id"), 10, 64)
	since := parseWithinDuration(q.Get("within"), 30*time.Minute)
	freshOnly := q.Get("fresh") == "1" || q.Get("fresh_only") == "1" || strings.EqualFold(q.Get("fresh_only"), "true")
	unconsumed := q.Get("unconsumed") == "1" || strings.EqualFold(q.Get("unconsumed"), "true")
	consume := q.Get("consume") == "1" || strings.EqualFold(q.Get("consume"), "true")
	waitDur := parseWaitDuration(q.Get("wait"))
	clientIP := s.clientIP(r)

	if waitDur > 0 {
		release, acquired := s.acquireBotLongPollSlot(bot.ID)
		if !acquired {
			writeError(w, http.StatusTooManyRequests, fmt.Sprintf("子 Bot @%s 当前挂起的长轮询请求数已达上限 (%d)，请稍后重试", bot.Username, maxBotConcurrentLongPolls))
			return
		}
		defer release()
	}

	airlockQuery := store.AirlockOTPQuery{
		Bot:        bot,
		ToEmail:    toEmail,
		Domain:     domain,
		Platform:   platform,
		AfterID:    afterID,
		Since:      since,
		FreshOnly:  freshOnly,
		Unconsumed: unconsumed,
		Consume:    consume,
		Limit:      1,
	}

	items, _, err := s.store.QueryAirlockOTPItems(airlockQuery)
	if err != nil {
		if strings.HasPrefix(err.Error(), "whitelist_blocked:") {
			reason := strings.TrimSpace(strings.TrimPrefix(err.Error(), "whitelist_blocked:"))
			s.store.RecordBotAuditLog(store.BotAuditLog{
				BotID:        bot.ID,
				BotUsername:  bot.Username,
				Action:       "wait",
				ClientIP:     clientIP,
				TargetFilter: toEmail,
				DomainFilter: domain,
				Blocked:      true,
				BlockReason:  reason,
			})
			writeError(w, http.StatusForbidden, reason)
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	if len(items) == 0 && waitDur > 0 {
		if config.IsLite {
			burstDur := waitDur + 15*time.Second
			// 无论是否带 to 过滤，Burst 激活都必须经过同一 5s 冷却节流，防止任意子 Bot 通过无 to 请求持续拉满全库账号
			if s.manager != nil && s.shouldTriggerBotSyncAll(time.Now()) {
				if toEmail != "" {
					// 精准定向唤醒匹配邮箱或 Catch-All 候选账号
					s.manager.ActivateOTPBurstForRecipient(toEmail, burstDur)
				} else {
					s.manager.TriggerSyncAll()
					s.manager.ActivateOTPBurstForRecipient("", burstDur)
				}
			}
		} else {
			s.triggerBotSyncAllThrottled()
		}
		if s.hub != nil {
			ch, unsubscribe := s.hub.Subscribe()
			defer unsubscribe()

			items, _, err = s.store.QueryAirlockOTPItems(airlockQuery)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			if len(items) == 0 {
				timer := time.NewTimer(waitDur)
				defer timer.Stop()
			waitLoop:
				for {
					select {
					case <-r.Context().Done():
						return
					case <-timer.C:
						break waitLoop
					case _, open := <-ch:
						if !open {
							break waitLoop
						}
						items, _, err = s.store.QueryAirlockOTPItems(airlockQuery)
						if err != nil {
							writeError(w, http.StatusInternalServerError, err.Error())
							return
						}
						if len(items) > 0 {
							break waitLoop
						}
					}
				}
			}
		}
	}

	if len(items) == 0 {
		s.store.RecordBotAuditLog(store.BotAuditLog{
			BotID:        bot.ID,
			BotUsername:  bot.Username,
			Action:       "wait",
			ClientIP:     clientIP,
			TargetFilter: toEmail,
			DomainFilter: domain,
			Found:        false,
		})
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"airlock": "zero_mail_content",
			"found":   false,
		})
		return
	}

	hit := items[0]
	s.store.RecordBotAuditLog(store.BotAuditLog{
		BotID:        bot.ID,
		BotUsername:  bot.Username,
		Action:       "wait",
		ClientIP:     clientIP,
		TargetFilter: toEmail,
		DomainFilter: domain,
		MatchedTo:    hit.ToAddress,
		Platform:     hit.Platform,
		MessageID:    hit.UpdateID,
		Found:        true,
		Consumed:     consume && hit.Consumed,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"airlock":     "zero_mail_content",
		"found":       true,
		"update_id":   hit.UpdateID,
		"otp_code":    hit.OTPCode,
		"verify_url":  hit.VerifyURL,
		"platform":    hit.Platform,
		"from_domain": hit.FromDomain,
		"to_address":  hit.ToAddress,
		"received_at": hit.ReceivedAt,
		"ttl_sec":     hit.TTLSeconds,
		"is_fresh":    hit.IsFresh,
		"consumed":    hit.Consumed,
		"consumed_by": hit.ConsumedBy,
	})
}

// handleBotAirlockListOTP 零正文隔离舱批量查询最近验证码凭据列表
func (s *Server) handleBotAirlockListOTP(w http.ResponseWriter, r *http.Request) {
	bot, ok := s.authenticateBotRequest(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	toEmail := strings.TrimSpace(q.Get("to"))
	if toEmail == "" {
		toEmail = strings.TrimSpace(q.Get("email"))
	}
	domain := strings.TrimSpace(q.Get("domain"))
	platform := strings.TrimSpace(q.Get("platform"))
	afterID, _ := strconv.ParseInt(q.Get("after_id"), 10, 64)
	since := parseWithinDuration(q.Get("within"), 0)
	freshOnly := q.Get("fresh") == "1" || q.Get("fresh_only") == "1" || strings.EqualFold(q.Get("fresh_only"), "true")
	unconsumed := q.Get("unconsumed") == "1" || strings.EqualFold(q.Get("unconsumed"), "true")
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 {
		limit = 10
	}
	clientIP := s.clientIP(r)

	items, _, err := s.store.QueryAirlockOTPItems(store.AirlockOTPQuery{
		Bot:        bot,
		ToEmail:    toEmail,
		Domain:     domain,
		Platform:   platform,
		AfterID:    afterID,
		Since:      since,
		FreshOnly:  freshOnly,
		Unconsumed: unconsumed,
		Limit:      limit,
	})
	if err != nil {
		if strings.HasPrefix(err.Error(), "whitelist_blocked:") {
			reason := strings.TrimSpace(strings.TrimPrefix(err.Error(), "whitelist_blocked:"))
			s.store.RecordBotAuditLog(store.BotAuditLog{
				BotID:        bot.ID,
				BotUsername:  bot.Username,
				Action:       "list",
				ClientIP:     clientIP,
				TargetFilter: toEmail,
				DomainFilter: domain,
				Blocked:      true,
				BlockReason:  reason,
			})
			writeError(w, http.StatusForbidden, reason)
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	audit := store.BotAuditLog{
		BotID:        bot.ID,
		BotUsername:  bot.Username,
		Action:       "list",
		ClientIP:     clientIP,
		TargetFilter: toEmail,
		DomainFilter: domain,
		Found:        len(items) > 0,
	}
	if len(items) > 0 {
		audit.MatchedTo = items[0].ToAddress
		audit.Platform = items[0].Platform
		audit.MessageID = items[0].UpdateID
	}
	s.store.RecordBotAuditLog(audit)

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"airlock": "zero_mail_content",
		"count":   len(items),
		"items":   items,
	})
}

// handleBotAirlockGetUpdates 对标 Telegram Bot API getUpdates（offset = last_update_id + 1 确认水位 + 长轮询 timeout）
func (s *Server) handleBotAirlockGetUpdates(w http.ResponseWriter, r *http.Request) {
	bot, ok := s.authenticateBotRequest(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	offset, _ := strconv.ParseInt(q.Get("offset"), 10, 64)
	if offset > 0 {
		_ = s.store.AckBotUpdateOffset(bot.ID, offset)
	}
	afterID := bot.LastOffset
	if offset > 0 && offset-1 > afterID {
		afterID = offset - 1
	}

	timeoutSec, _ := strconv.Atoi(q.Get("timeout"))
	if timeoutSec < 0 {
		timeoutSec = 0
	}
	if timeoutSec > 50 {
		timeoutSec = 50
	}
	toEmail := strings.TrimSpace(q.Get("to"))
	if toEmail == "" {
		toEmail = strings.TrimSpace(q.Get("email"))
	}
	domain := strings.TrimSpace(q.Get("domain"))
	platform := strings.TrimSpace(q.Get("platform"))
	freshOnly := q.Get("fresh") == "1" || q.Get("fresh_only") == "1" || strings.EqualFold(q.Get("fresh_only"), "true")
	unconsumedOnly := q.Get("unconsumed") == "1" || strings.EqualFold(q.Get("unconsumed"), "true")
	consume := q.Get("consume") == "1" || strings.EqualFold(q.Get("consume"), "true")
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	clientIP := s.clientIP(r)

	if timeoutSec > 0 {
		release, acquired := s.acquireBotLongPollSlot(bot.ID)
		if !acquired {
			writeError(w, http.StatusTooManyRequests, fmt.Sprintf("子 Bot @%s 当前挂起的长轮询请求数已达上限 (%d)，请稍后重试", bot.Username, maxBotConcurrentLongPolls))
			return
		}
		defer release()
	}

	hasTempFilter := toEmail != "" || domain != "" || platform != "" || freshOnly || unconsumedOnly

	airlockQuery := store.AirlockOTPQuery{
		Bot:        bot,
		ToEmail:    toEmail,
		Domain:     domain,
		Platform:   platform,
		AfterID:    afterID,
		FreshOnly:  freshOnly,
		Unconsumed: unconsumedOnly,
		Consume:    consume,
		Limit:      limit,
		Ascending:  true,
	}

	items, maxScannedID, err := s.store.QueryAirlockOTPItems(airlockQuery)
	if err != nil {
		if strings.HasPrefix(err.Error(), "whitelist_blocked:") {
			reason := strings.TrimSpace(strings.TrimPrefix(err.Error(), "whitelist_blocked:"))
			s.store.RecordBotAuditLog(store.BotAuditLog{
				BotID:        bot.ID,
				BotUsername:  bot.Username,
				Action:       "getUpdates",
				ClientIP:     clientIP,
				TargetFilter: toEmail,
				DomainFilter: domain,
				Blocked:      true,
				BlockReason:  reason,
			})
			writeError(w, http.StatusForbidden, reason)
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	if len(items) == 0 && timeoutSec > 0 {
		s.triggerBotSyncAllThrottled()
		if s.hub != nil {
			if !hasTempFilter && maxScannedID > airlockQuery.AfterID {
				airlockQuery.AfterID = maxScannedID
			}
			ch, unsubscribe := s.hub.Subscribe()
			defer unsubscribe()
			var scanID int64
			items, scanID, err = s.store.QueryAirlockOTPItems(airlockQuery)
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return
			}
			if scanID > maxScannedID {
				maxScannedID = scanID
			}
			if len(items) == 0 {
				if !hasTempFilter && maxScannedID > airlockQuery.AfterID {
					airlockQuery.AfterID = maxScannedID
				}
				timer := time.NewTimer(time.Duration(timeoutSec) * time.Second)
				defer timer.Stop()
			pollLoop:
				for {
					select {
					case <-r.Context().Done():
						return
					case <-timer.C:
						break pollLoop
					case _, open := <-ch:
						if !open {
							break pollLoop
						}
						items, scanID, err = s.store.QueryAirlockOTPItems(airlockQuery)
						if err != nil {
							writeError(w, http.StatusInternalServerError, err.Error())
							return
						}
						if scanID > maxScannedID {
							maxScannedID = scanID
						}
						if len(items) > 0 {
							break pollLoop
						}
						if !hasTempFilter && maxScannedID > airlockQuery.AfterID {
							airlockQuery.AfterID = maxScannedID
						}
					}
				}
			}
		}
	}

	if len(items) > 0 {
		s.store.RecordBotAuditLog(store.BotAuditLog{
			BotID:        bot.ID,
			BotUsername:  bot.Username,
			Action:       fmt.Sprintf("getUpdates(offset=%d)", offset),
			ClientIP:     clientIP,
			TargetFilter: toEmail,
			DomainFilter: domain,
			MatchedTo:    items[len(items)-1].ToAddress,
			Platform:     items[len(items)-1].Platform,
			MessageID:    items[len(items)-1].UpdateID,
			Found:        true,
			Consumed:     consume,
		})
	}

	nextOffset := nextUpdateOffset(afterID, items)
	if len(items) == 0 && !hasTempFilter && maxScannedID > afterID {
		nextOffset = maxScannedID + 1
		_ = s.store.AdvanceBotSkippedOffset(bot.ID, maxScannedID)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"airlock":     "zero_mail_content",
		"next_offset": nextOffset,
		"result":      items,
	})
}

func nextUpdateOffset(afterID int64, items []store.AirlockOTPItem) int64 {
	if len(items) == 0 {
		return afterID + 1
	}
	return items[len(items)-1].UpdateID + 1
}

// ==================== 站内管理端 REST API (/api/tg/bots/*) ====================

func (s *Server) requireLocalOrPINAdmin(w http.ResponseWriter, r *http.Request) bool {
	if !s.isAdminAuthorizedRequest(r) {
		writeError(w, http.StatusForbidden, "需要本机或访问口令鉴权后才能管理 Agent 子 Bot")
		return false
	}
	return true
}

func (s *Server) handleListAgentBots(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalOrPINAdmin(w, r) {
		return
	}
	bots, err := s.store.ListAgentBots()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"count": len(bots),
		"items": bots,
	})
}

func (s *Server) handleCreateAgentBot(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalOrPINAdmin(w, r) {
		return
	}
	var in store.AgentBotCreateInput
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &in, false, "创建子 Bot 请求参数无效") {
		return
	}
	bot, plainToken, err := s.store.CreateAgentBot(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"ok":    true,
		"bot":   bot,
		"token": plainToken,
	})
}

func (s *Server) handleUpdateAgentBot(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalOrPINAdmin(w, r) {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的子 Bot ID")
		return
	}
	var req struct {
		Name           *string `json:"name"`
		AllowedTargets *string `json:"allowed_targets"`
		Enabled        *bool   `json:"enabled"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "请求参数错误") {
		return
	}
	bot, err := s.store.UpdateAgentBot(id, req.Name, req.AllowedTargets, req.Enabled)
	if err != nil {
		if strings.Contains(err.Error(), "不存在") {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":  true,
		"bot": bot,
	})
}

func (s *Server) handleRotateAgentBot(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalOrPINAdmin(w, r) {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的子 Bot ID")
		return
	}
	bot, plainToken, err := s.store.RotateAgentBotToken(id)
	if err != nil {
		if strings.Contains(err.Error(), "不存在") {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"bot":   bot,
		"token": plainToken,
	})
}

func (s *Server) handleDeleteAgentBot(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalOrPINAdmin(w, r) {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的子 Bot ID")
		return
	}
	if err := s.store.DeleteAgentBot(id); err != nil {
		if strings.Contains(err.Error(), "不存在") {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListAgentBotAudit(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalOrPINAdmin(w, r) {
		return
	}
	botID, _ := strconv.ParseInt(r.URL.Query().Get("bot_id"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	items, err := s.store.ListBotAuditLogs(botID, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"count": len(items),
		"items": items,
	})
}

// ==================== 站内 /tg @BotFather & @otp_bot 原地卡片交互状态机 ====================

type botInlineButton struct {
	Text         string `json:"text"`
	CopyText     string `json:"copy_text,omitempty"`
	URL          string `json:"url,omitempty"`
	CallbackData string `json:"callback_data,omitempty"`
	Danger       bool   `json:"danger,omitempty"`
	Accent       bool   `json:"accent,omitempty"`
}

type botCardKVRow struct {
	Label     string `json:"label"`
	Value     string `json:"value"`
	Highlight string `json:"highlight,omitempty"` // "" | "code" | "emerald" | "amber" | "rose"
}

type botInteractCard struct {
	ID          string              `json:"id"`
	Title       string              `json:"title"`
	Badge       string              `json:"badge,omitempty"`
	BodyLines   []string            `json:"body_lines,omitempty"`
	KVRows      []botCardKVRow      `json:"kv_rows,omitempty"`
	CodeBlock   string              `json:"code_block,omitempty"`
	AirlockNote string              `json:"airlock_note,omitempty"`
	EditedAt    string              `json:"edited_at,omitempty"`
	Keyboard    [][]botInlineButton `json:"keyboard,omitempty"`
}

type botInteractRequest struct {
	Command      string            `json:"command"`
	CallbackData string            `json:"callback_data"`
	CardID       string            `json:"card_id"`
	WizardStep   string            `json:"wizard_step"`
	WizardDraft  map[string]string `json:"wizard_draft"`
	AccountID    int64             `json:"account_id"`
	Lang         string            `json:"lang"`
	Origin       string            `json:"origin"`
}

func (s *Server) handleTGOTPBotInteract(w http.ResponseWriter, r *http.Request) {
	if !s.requireLocalOrPINAdmin(w, r) {
		return
	}
	var req botInteractRequest
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "Bot 交互参数无效") {
		return
	}
	en := strings.EqualFold(strings.TrimSpace(req.Lang), "en")
	tr := func(zh, enStr string) string {
		if en {
			return enStr
		}
		return zh
	}
	origin := strings.TrimRight(strings.TrimSpace(req.Origin), "/")
	if origin == "" {
		scheme := "http"
		if isForwardedHTTPS(r) {
			scheme = "https"
		}
		host := strings.TrimSpace(r.Host)
		if host == "" {
			host = fmt.Sprintf("127.0.0.1:%d", s.cfg.Port)
		}
		origin = scheme + "://" + host
	}

	cardID := strings.TrimSpace(req.CardID)
	newCardID := func() string {
		return fmt.Sprintf("botcard_%d", time.Now().UnixNano())
	}
	nowHM := time.Now().Local().Format("15:04")

	// 1. 优先处理按钮 callback_data（复刻 @BotFather editMessageText 原地单卡片零刷屏切换）
	if cb := strings.TrimSpace(req.CallbackData); cb != "" {
		if cardID == "" {
			cardID = newCardID()
		}
		resp := s.dispatchBotCallback(cb, cardID, origin, nowHM, req.AccountID, tr)
		writeJSON(w, http.StatusOK, resp)
		return
	}

	rawInput := strings.TrimSpace(req.Command)
	if rawInput == "" {
		writeError(w, http.StatusBadRequest, tr("请输入 Bot 指令或向导回复", "Please enter a command or reply"))
		return
	}

	// 2. 支持 /cancel 随时中断任何多步向导
	if strings.EqualFold(rawInput, "/cancel") {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"mode":        "append",
			"next_wizard": "",
			"card": botInteractCard{
				ID:    newCardID(),
				Title: tr("已取消当前向导操作", "Operation Cancelled"),
				BodyLines: []string{
					tr("你可以随时发送 /newbot 创建新的零正文子 Bot，或发送 /mybots 管理已有令牌。", "Send /newbot to create a zero-content sub-bot, or /mybots to manage tokens."),
				},
				Keyboard: [][]botInlineButton{
					{
						{Text: tr("🤖 管理子 Bot (/mybots)", "🤖 Manage Bots (/mybots)"), CallbackData: "bot:list"},
						{Text: tr("➕ 新建子 Bot (/newbot)", "➕ Create Bot (/newbot)"), CallbackData: "bot:new", Accent: true},
					},
				},
			},
		})
		return
	}

	// 3. 若处于多步向导状态且输入不是新斜杠指令，推进向导状态机
	if wiz := strings.TrimSpace(req.WizardStep); wiz != "" && !strings.HasPrefix(rawInput, "/") {
		resp := s.advanceBotWizard(wiz, rawInput, req.WizardDraft, newCardID(), origin, tr)
		writeJSON(w, http.StatusOK, resp)
		return
	}

	// 4. 解析斜杠命令
	fields := strings.Fields(rawInput)
	cmd := strings.ToLower(fields[0])
	if at := strings.IndexByte(cmd, '@'); at > 0 {
		cmd = cmd[:at]
	}
	restArg := strings.TrimSpace(strings.TrimPrefix(rawInput, fields[0]))

	switch cmd {
	case "/start", "/help":
		writeJSON(w, http.StatusOK, s.buildHelpCardResponse(req.AccountID, newCardID(), "append", "", tr))

	case "/mybots", "/bots":
		writeJSON(w, http.StatusOK, s.buildMyBotsListResponse(newCardID(), "append", "", "", tr))

	case "/newbot":
		// 支持一行快捷创建：/newbot 名称 | @username | *@catchall.dev
		if restArg != "" {
			parts := strings.Split(restArg, "|")
			if len(parts) >= 2 {
				name := strings.TrimSpace(parts[0])
				username := strings.TrimSpace(parts[1])
				targets := "*"
				if len(parts) >= 3 {
					targets = strings.TrimSpace(parts[2])
				}
				writeJSON(w, http.StatusOK, s.finishCreateBotCard(name, username, targets, newCardID(), origin, tr))
				return
			}
			// 将 restArg 作为第一步名称，直接进入第二步输入用户名
			suggested, sErr := store.NormalizeBotUsername(restArg, "")
			if sErr != nil || suggested == "" {
				suggested = "agent_otp_bot"
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":          true,
				"mode":        "append",
				"next_wizard": "newbot_username",
				"wizard_hint": tr("输入子 Bot 用户名（以 _bot 结尾，如 "+suggested+"）...", "Enter bot username (ending in _bot, e.g. "+suggested+")..."),
				"wizard_draft": map[string]string{
					"name": restArg,
				},
				"card": botInteractCard{
					ID:    newCardID(),
					Title: tr("➕ 创建零正文子 Bot · 第 2/3 步", "➕ Create Sub-Bot · Step 2/3"),
					Badge: "@BotFather",
					KVRows: []botCardKVRow{
						{Label: tr("已选定名称", "Bot Name"), Value: restArg},
					},
					BodyLines: []string{
						tr("请为它设置一个唯一的用户名（英文小写字母、数字或下划线，会自动补齐 _bot 后缀），或直接点击下方推荐用户名：", "Choose a unique username (lowercase letters, digits, underscores, ending in _bot):"),
					},
					Keyboard: [][]botInlineButton{
						{
							{Text: tr("✨ 使用推荐 @"+suggested, "✨ Use @"+suggested), CallbackData: buildWizUserCallback(restArg, suggested), Accent: true},
							{Text: tr("取消", "Cancel"), CallbackData: "wiz:cancel"},
						},
					},
				},
			})
			return
		}
		writeJSON(w, http.StatusOK, s.buildNewBotStep1Response(newCardID(), "append", "", tr))

	case "/fresh":
		summary, _ := s.store.GetOTPBotSummary(req.AccountID)
		emptySearch := ""
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"mode":         "append",
			"filter_patch": "fresh",
			"search_patch": &emptySearch,
			"toast":        tr("已切换至「仅有效期内鲜码」视图", "Switched to Fresh Active OTPs"),
			"card": botInteractCard{
				ID:    newCardID(),
				Title: tr("🟢 已筛选有效期内验证码", "🟢 Filtered to Fresh Active OTPs"),
				BodyLines: []string{
					tr(
						fmt.Sprintf("当前共有 %d 条处于有效期内的验证码（总计 %d 条，纯确认链接 %d 条）。", summary.FreshCount, summary.TotalCount, summary.VerifyOnlyCount),
						fmt.Sprintf("Currently %d fresh active OTPs (%d total, %d magic-link-only).", summary.FreshCount, summary.TotalCount, summary.VerifyOnlyCount),
					),
				},
				Keyboard: [][]botInlineButton{
					{
						{Text: tr("📋 显示全部验证码", "📋 Show All OTPs"), CallbackData: "filter:all"},
						{Text: tr("🔗 包含纯确认链接", "🔗 Include Magic Links"), CallbackData: "filter:magic"},
					},
				},
			},
		})

	case "/all":
		emptySearch := ""
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"mode":         "append",
			"filter_patch": "all",
			"search_patch": &emptySearch,
			"toast":        tr("已恢复显示全部验证码", "Showing all OTP messages"),
			"card": botInteractCard{
				ID:        newCardID(),
				Title:     tr("📋 已恢复全部验证码流", "📋 Showing All OTP Messages"),
				BodyLines: []string{tr("已清除时效与关键字过滤条件。", "Cleared freshness and keyword filters.")},
			},
		})

	case "/otp", "/code":
		items, _ := s.store.QueryAutomationMessages(restArg, "", time.Time{}, true, false, 3)
		if len(items) == 0 && restArg != "" {
			items, _ = s.store.QueryAutomationMessages("", restArg, time.Time{}, true, false, 3)
		}
		searchPatch := restArg
		if len(items) == 0 {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":           true,
				"mode":         "append",
				"search_patch": &searchPatch,
				"card": botInteractCard{
					ID:    newCardID(),
					Title: tr("📭 未找到匹配的验证码或确认链接", "📭 No Matching OTP or Magic Link"),
					BodyLines: []string{
						tr("请检查邮箱子地址或发件域名关键字，或点击下方恢复全部列表。", "Check recipient/domain filter or reset to show all."),
					},
					Keyboard: [][]botInlineButton{
						{{Text: tr("显示全部验证码", "Show All OTPs"), CallbackData: "filter:all"}},
					},
				},
			})
			return
		}
		top := items[0]
		effTTL, remSec, isFresh := store.ComputeMessageFreshness(top.ReceivedAt, top.OTPTTLSec, time.Now())
		statusVal := tr(fmt.Sprintf("已过期 (TTL %ds)", effTTL), fmt.Sprintf("Expired (TTL %ds)", effTTL))
		hl := "amber"
		if isFresh {
			statusVal = tr(fmt.Sprintf("有效 · 剩余 %dm %02ds", remSec/60, remSec%60), fmt.Sprintf("Fresh · %dm %02ds left", remSec/60, remSec%60))
			hl = "emerald"
		}
		plat := top.OTPPlatform
		if plat == "" {
			plat, _ = otp.InferPlatformAndDomain(top.FromAddress)
		}
		var kb [][]botInlineButton
		var row1 []botInlineButton
		if top.OTPCode != "" {
			row1 = append(row1, botInlineButton{
				Text:     tr("📋 复制验证码 "+top.OTPCode, "📋 Copy OTP "+top.OTPCode),
				CopyText: top.OTPCode,
				Accent:   true,
			})
		}
		if strings.HasPrefix(strings.ToLower(top.VerifyURL), "http") {
			row1 = append(row1, botInlineButton{
				Text: tr("🔗 打开确认链接", "🔗 Open Magic Link"),
				URL:  top.VerifyURL,
			})
		}
		if len(row1) > 0 {
			kb = append(kb, row1)
		}
		if restArg != "" {
			kb = append(kb, []botInlineButton{
				{Text: tr("清除筛选 ("+restArg+")", "Clear Filter ("+restArg+")"), CallbackData: "filter:all"},
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"mode":         "append",
			"search_patch": &searchPatch,
			"card": botInteractCard{
				ID:    newCardID(),
				Title: tr("🔑 最新匹配验证码凭据", "🔑 Latest Matched Credential"),
				Badge: plat,
				KVRows: []botCardKVRow{
					{Label: tr("验证码", "OTP Code"), Value: nonEmptyOr(top.OTPCode, tr("（纯确认链接）", "(Magic Link Only)")), Highlight: "code"},
					{Label: tr("发件平台", "Platform"), Value: nonEmptyOr(plat, top.FromAddress)},
					{Label: tr("收件地址", "Recipient"), Value: nonEmptyOr(top.ToAddress, top.AccountEmail)},
					{Label: tr("时效状态", "Freshness"), Value: statusVal, Highlight: hl},
				},
				Keyboard: kb,
			},
		})

	case "/audit":
		writeJSON(w, http.StatusOK, s.buildBotAuditCardResponse(0, newCardID(), "append", "", tr))

	case "/test":
		if restArg == "" {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":   true,
				"mode": "append",
				"card": botInteractCard{
					ID:    newCardID(),
					Title: tr("🧪 离线提码与 TTL 规则诊断", "🧪 Offline OTP & TTL Rule Diagnosis"),
					BodyLines: []string{
						tr("用法：/test <邮件示例文本>（例如：/test 您的 GitHub 验证码为 849201，15分钟内有效）", "Usage: /test <sample text> (e.g. /test Your verification code is 849201, valid for 15 minutes)"),
					},
				},
			})
			return
		}
		diag := otp.Diagnose("", restArg, "", "")
		var kb [][]botInlineButton
		if diag.OTPCode != "" {
			kb = append(kb, []botInlineButton{
				{Text: tr("📋 复制提取结果 "+diag.OTPCode, "📋 Copy Extracted "+diag.OTPCode), CopyText: diag.OTPCode, Accent: true},
			})
		}
		ttlDesc := tr(fmt.Sprintf("未显式声明（默认按 %ds 计）", diag.EffectiveTTL), fmt.Sprintf("Unspecified (default %ds)", diag.EffectiveTTL))
		if diag.TTLSeconds > 0 {
			ttlDesc = fmt.Sprintf("%ds (%dm)", diag.TTLSeconds, diag.TTLSeconds/60)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":   true,
			"mode": "append",
			"card": botInteractCard{
				ID:    newCardID(),
				Title: tr("🧪 离线规则诊断结果", "🧪 Offline Rule Diagnosis Result"),
				Badge: diag.MatchedTier,
				KVRows: []botCardKVRow{
					{Label: tr("提取验证码", "Extracted OTP"), Value: nonEmptyOr(diag.OTPCode, tr("未命中", "None")), Highlight: "code"},
					{Label: tr("提取确认链接", "Magic Link"), Value: nonEmptyOr(diag.VerifyURL, tr("未命中", "None"))},
					{Label: tr("命中规则梯队", "Matched Tier"), Value: diag.MatchedTier, Highlight: "emerald"},
					{Label: tr("解析有效期", "Parsed TTL"), Value: ttlDesc},
					{Label: tr("排除邮箱前缀干扰", "Excluded Prefixes"), Value: fmt.Sprintf("%d", len(diag.ExcludedTokens))},
				},
				Keyboard: kb,
			},
		})

	default:
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":   true,
			"mode": "append",
			"card": botInteractCard{
				ID:    newCardID(),
				Title: tr("未知指令 "+cmd, "Unknown Command "+cmd),
				BodyLines: []string{
					tr("点击左下角蓝色 Menu 按钮或输入 /help 查看全部可用 Bot 指令。", "Click the blue Menu button or send /help to list available commands."),
				},
				Keyboard: [][]botInlineButton{
					{
						{Text: tr("📖 查看帮助 (/help)", "📖 Help (/help)"), CallbackData: "cmd:help"},
						{Text: tr("🤖 管理子 Bot (/mybots)", "🤖 My Bots (/mybots)"), CallbackData: "bot:list"},
					},
				},
			},
		})
	}
}

func encodeBotWizField(raw string) string {
	return url.PathEscape(strings.TrimSpace(raw))
}

func decodeBotWizField(encoded string) string {
	if unescaped, err := url.PathUnescape(encoded); err == nil {
		return strings.TrimSpace(unescaped)
	}
	return strings.TrimSpace(encoded)
}

func buildWizUserCallback(name, username string) string {
	return fmt.Sprintf("wiz:user:%s|%s", encodeBotWizField(name), encodeBotWizField(username))
}

func buildWizCreateCallback(name, username, targets string) string {
	return fmt.Sprintf("wiz:create:%s|%s|%s", encodeBotWizField(name), encodeBotWizField(username), encodeBotWizField(targets))
}

func (s *Server) buildHelpCardResponse(accountID int64, cardID, mode, editedAt string, tr func(string, string) string) map[string]any {
	summary, _ := s.store.GetOTPBotSummary(accountID)
	bots, _ := s.store.ListAgentBots()
	return map[string]any{
		"ok":          true,
		"mode":        mode,
		"next_wizard": "",
		"card": botInteractCard{
			ID:       cardID,
			Title:    tr("🤖 验证码速递 Bot · 本地零正文接码中枢", "🤖 OTP Express Bot · Local Zero-Content Hub"),
			Badge:    tr("零大模型 · 纯本地规则", "Zero LLM · Pure Local Rules"),
			EditedAt: editedAt,
			AirlockNote: tr(
				"所有子 Bot 令牌（mhb_*）强制经过「零信件内容隔离舱」：仅输出 otp_code / verify_url / platform / ttl，100% 物理剥离邮件标题、摘要、正文与附件。",
				"All mhb_* sub-bot tokens enforce Zero-Content Airlock: exposing only otp_code / verify_url / platform / ttl with zero subject, snippet, body, or attachments.",
			),
			KVRows: []botCardKVRow{
				{Label: tr("汇总验证码总数", "Total OTP Messages"), Value: fmt.Sprintf("%d", summary.TotalCount)},
				{Label: tr("当前有效期内鲜码", "Fresh Active OTPs"), Value: fmt.Sprintf("%d", summary.FreshCount), Highlight: "emerald"},
				{Label: tr("已挂载 Agent 子 Bot", "Active Sub-Bots"), Value: fmt.Sprintf("%d / %d", summary.ActiveBotCount, len(bots)), Highlight: "code"},
			},
			BodyLines: []string{
				tr("常用斜杠命令：", "Available slash commands:"),
				tr("• /mybots — 原地卡片管理子 Bot 白名单、轮换令牌与消费水位", "• /mybots — In-place card panel to manage sub-bots & tokens"),
				tr("• /newbot — 向导式签发受邮箱白名单隔离的 mhb_* 接码令牌", "• /newbot — Guided wizard to issue scoped mhb_* token"),
				tr("• /fresh — 筛选当前仍处于有效期内的验证码与确认链接", "• /fresh — Filter active unexpired OTPs & magic links"),
				tr("• /otp [域名或邮箱] — 按平台域名或子地址精准检索最新验证码", "• /otp [domain/email] — Search latest OTP by domain or recipient"),
				tr("• /audit — 查看最近零正文隔离舱调用与越权拦截流水", "• /audit — Inspect recent Airlock calls & blocked attempts"),
				tr("• /test <示例文本> — 离线诊断提码规则命中梯队与有效期解析", "• /test <sample text> — Diagnose local OTP & TTL extraction rules"),
			},
			Keyboard: [][]botInlineButton{
				{
					{Text: tr("🤖 管理子 Bot (/mybots)", "🤖 My Bots (/mybots)"), CallbackData: "bot:list"},
					{Text: tr("➕ 创建子 Bot (/newbot)", "➕ New Bot (/newbot)"), CallbackData: "bot:new", Accent: true},
				},
				{
					{Text: tr("🟢 仅看有效期内鲜码", "🟢 Fresh OTPs Only"), CallbackData: "filter:fresh"},
					{Text: tr("📜 查看隔离舱审计", "📜 Airlock Audit"), CallbackData: "bot:audit:0"},
				},
			},
		},
	}
}

func (s *Server) buildNewBotStep1Response(cardID, mode, editedAt string, tr func(string, string) string) map[string]any {
	return map[string]any{
		"ok":           true,
		"mode":         mode,
		"next_wizard":  "newbot_name",
		"wizard_hint":  tr("第 1/3 步：输入新子 Bot 显示名称（如 Claude Code 注册助手），输入 /cancel 取消...", "Step 1/3: Enter display name for your new sub-bot (or /cancel)..."),
		"wizard_draft": map[string]string{},
		"card": botInteractCard{
			ID:       cardID,
			Title:    tr("➕ 创建零正文 Agent 子 Bot · 第 1/3 步", "➕ Create Zero-Content Sub-Bot · Step 1/3"),
			Badge:    "@BotFather",
			EditedAt: editedAt,
			AirlockNote: tr(
				"每个子 Bot 拥有独立的 mhb_* 令牌、邮箱白名单与 getUpdates 水位，可随时暂停或轮换而不影响其他脚本。",
				"Each sub-bot has an isolated mhb_* token, recipient whitelist, and getUpdates offset.",
			),
			BodyLines: []string{
				tr("请在下方输入框直接发送新子 Bot 的名称（例如：Claude Code 注册助手 或 Playwright E2E）：", "Please type a display name for your new sub-bot in the input box below:"),
			},
			Keyboard: [][]botInlineButton{
				{
					{Text: tr("⚡ 快捷模板：Claude 接码助手", "⚡ Quick: Claude OTP Bot"), CallbackData: buildWizUserCallback("Claude 接码助手", "claude_otp_bot")},
					{Text: tr("⚡ 快捷模板：E2E 自动化测试", "⚡ Quick: E2E Runner Bot"), CallbackData: buildWizUserCallback("E2E 自动化测试", "e2e_runner_bot")},
				},
				{
					{Text: tr("« 返回子 Bot 列表", "« Back to My Bots"), CallbackData: "bot:list"},
				},
			},
		},
	}
}

func (s *Server) advanceBotWizard(step, input string, draft map[string]string, cardID, origin string, tr func(string, string) string) map[string]any {
	if draft == nil {
		draft = map[string]string{}
	}
	switch {
	case step == "newbot_name":
		suggested, sErr := store.NormalizeBotUsername(input, "")
		if sErr != nil || suggested == "" {
			suggested = "agent_otp_bot"
		}
		return map[string]any{
			"ok":          true,
			"mode":        "append",
			"next_wizard": "newbot_username",
			"wizard_hint": tr("第 2/3 步：输入用户名（如 "+suggested+"）...", "Step 2/3: Enter username (e.g. "+suggested+")..."),
			"wizard_draft": map[string]string{
				"name": input,
			},
			"card": botInteractCard{
				ID:    cardID,
				Title: tr("➕ 创建零正文子 Bot · 第 2/3 步", "➕ Create Sub-Bot · Step 2/3"),
				Badge: "@BotFather",
				KVRows: []botCardKVRow{
					{Label: tr("Bot 名称", "Bot Name"), Value: input},
				},
				BodyLines: []string{
					tr("请输入该子 Bot 的唯一用户名（如 "+suggested+"），或直接点击下方按钮：", "Enter a unique username (e.g. "+suggested+") or click below:"),
				},
				Keyboard: [][]botInlineButton{
					{
						{Text: tr("✨ 使用 @"+suggested, "✨ Use @"+suggested), CallbackData: buildWizUserCallback(input, suggested), Accent: true},
						{Text: tr("取消", "Cancel"), CallbackData: "wiz:cancel"},
					},
				},
			},
		}

	case step == "newbot_username":
		name := strings.TrimSpace(draft["name"])
		if name == "" {
			name = "Agent Bot"
		}
		normUser, err := store.NormalizeBotUsername(name, input)
		if err != nil {
			return map[string]any{
				"ok":          true,
				"mode":        "append",
				"next_wizard": "newbot_username",
				"wizard_hint": tr("用户名格式有误，请重新输入（小写字母/数字/下划线）...", "Invalid username, retry (lowercase letters/digits/underscores)..."),
				"wizard_draft": map[string]string{
					"name": name,
				},
				"card": botInteractCard{
					ID:        cardID,
					Title:     tr("⚠️ 用户名格式不合法", "⚠️ Invalid Username"),
					BodyLines: []string{err.Error()},
				},
			}
		}
		return s.buildNewBotStep3TargetsResponse(name, normUser, cardID, "append", "", tr)

	case step == "newbot_targets":
		name := strings.TrimSpace(draft["name"])
		username := strings.TrimSpace(draft["username"])
		return s.finishCreateBotCard(name, username, input, cardID, origin, tr)

	case strings.HasPrefix(step, "edit_targets:"):
		idStr := strings.TrimPrefix(step, "edit_targets:")
		botID, _ := strconv.ParseInt(idStr, 10, 64)
		normTargets := store.NormalizeAllowedTargets(input)
		if _, err := s.store.UpdateAgentBot(botID, nil, &normTargets, nil); err != nil {
			return map[string]any{
				"ok":   true,
				"mode": "append",
				"card": botInteractCard{
					ID:        cardID,
					Title:     tr("更新白名单失败", "Failed to Update Whitelist"),
					BodyLines: []string{err.Error()},
				},
			}
		}
		return s.buildBotDetailCardResponse(botID, "", cardID, "append", "", tr("✓ 已更新允许接码邮箱白名单", "✓ Updated allowed recipient whitelist"), origin, tr)
	}

	return s.buildMyBotsListResponse(cardID, "append", "", "", tr)
}

func (s *Server) buildNewBotStep3TargetsResponse(name, username, cardID, mode, editedAt string, tr func(string, string) string) map[string]any {
	accs, _ := s.store.ListAccounts()
	var quickRow []botInlineButton
	for _, a := range accs {
		if store.IsOfficialFeedbackAddress(a.Email) {
			continue
		}
		if len(quickRow) < 2 {
			quickRow = append(quickRow, botInlineButton{
				Text:         "🎯 " + a.Email,
				CallbackData: buildWizCreateCallback(name, username, a.Email),
			})
		}
	}
	kb := [][]botInlineButton{}
	if len(quickRow) > 0 {
		kb = append(kb, quickRow)
	}
	kb = append(kb, []botInlineButton{
		{Text: tr("🌐 允许全部已绑邮箱 (*)", "🌐 Allow All Mailboxes (*)"), CallbackData: buildWizCreateCallback(name, username, "*"), Accent: true},
		{Text: tr("取消", "Cancel"), CallbackData: "wiz:cancel"},
	})

	return map[string]any{
		"ok":          true,
		"mode":        mode,
		"next_wizard": "newbot_targets",
		"wizard_hint": tr("第 3/3 步：输入允许接码的邮箱或泛域名（如 *@catchall.dev, dev@example.com），或点按钮选择...", "Step 3/3: Enter allowed emails/wildcards (e.g. *@catchall.dev) or pick below..."),
		"wizard_draft": map[string]string{
			"name":     name,
			"username": username,
		},
		"card": botInteractCard{
			ID:       cardID,
			Title:    tr("➕ 创建零正文子 Bot · 第 3/3 步（白名单隔离）", "➕ Create Sub-Bot · Step 3/3 (Whitelist Scope)"),
			Badge:    "@BotFather",
			EditedAt: editedAt,
			KVRows: []botCardKVRow{
				{Label: tr("Bot 名称", "Bot Name"), Value: name},
				{Label: tr("用户名", "Username"), Value: "@" + username, Highlight: "code"},
			},
			BodyLines: []string{
				tr("请输入允许该子 Bot 提取验证码的收件邮箱白名单（支持泛域名 *@catchall.dev 或逗号分隔多个地址；未列入的私人主邮箱将被物理屏蔽）：", "Enter recipient whitelist (supports *@catchall.dev or comma-separated emails; unlisted private inboxes remain physically isolated):"),
			},
			Keyboard: kb,
		},
	}
}

func (s *Server) finishCreateBotCard(name, username, targets, cardID, origin string, tr func(string, string) string) map[string]any {
	bot, plainToken, err := s.store.CreateAgentBot(store.AgentBotCreateInput{
		Name:           name,
		Username:       username,
		AllowedTargets: targets,
	})
	if err != nil {
		return map[string]any{
			"ok":          true,
			"mode":        "append",
			"next_wizard": "",
			"card": botInteractCard{
				ID:        cardID,
				Title:     tr("⚠️ 创建子 Bot 失败", "⚠️ Failed to Create Sub-Bot"),
				BodyLines: []string{err.Error()},
				Keyboard: [][]botInlineButton{
					{{Text: tr("重新创建 (/newbot)", "Retry (/newbot)"), CallbackData: "bot:new"}},
				},
			},
		}
	}
	return s.buildBotDetailCardResponse(bot.ID, plainToken, cardID, "append", "", tr("✓ 已签发零正文子 Bot @"+bot.Username, "✓ Created sub-bot @"+bot.Username), origin, tr)
}

func (s *Server) buildMyBotsListResponse(cardID, mode, editedAt, toast string, tr func(string, string) string) map[string]any {
	bots, _ := s.store.ListAgentBots()
	kb := make([][]botInlineButton, 0)
	if len(bots) == 0 {
		kb = append(kb, []botInlineButton{
			{Text: tr("➕ 立即创建第一个子 Bot (/newbot)", "➕ Create Your First Sub-Bot (/newbot)"), CallbackData: "bot:new", Accent: true},
		})
		return map[string]any{
			"ok":          true,
			"mode":        mode,
			"toast":       toast,
			"next_wizard": "",
			"card": botInteractCard{
				ID:       cardID,
				Title:    tr("🤖 子 Bot 权限面板 (/mybots)", "🤖 Sub-Bot Manager (/mybots)"),
				Badge:    "@BotFather",
				EditedAt: editedAt,
				AirlockNote: tr(
					"你尚未创建任何 Agent 子 Bot。创建后可为不同自动化任务分配受邮箱白名单隔离的 mhb_* 零正文接码令牌。",
					"No sub-bots created yet. Issue isolated mhb_* zero-content tokens scoped to specific mailboxes or catch-all domains.",
				),
				Keyboard: kb,
			},
		}
	}

	var row []botInlineButton
	for _, b := range bots {
		dot := "🟢 "
		if !b.Enabled {
			dot = "⏸ "
		}
		row = append(row, botInlineButton{
			Text:         fmt.Sprintf("%s@%s (%d)", dot, b.Username, b.ExtractCount),
			CallbackData: fmt.Sprintf("bot:view:%d", b.ID),
		})
		if len(row) == 2 {
			kb = append(kb, row)
			row = nil
		}
	}
	if len(row) > 0 {
		kb = append(kb, row)
	}
	kb = append(kb, []botInlineButton{
		{Text: tr("➕ 新建子 Bot (/newbot)", "➕ Create Bot (/newbot)"), CallbackData: "bot:new", Accent: true},
		{Text: tr("📜 最近隔离舱审计", "📜 Airlock Audit"), CallbackData: "bot:audit:0"},
	})

	return map[string]any{
		"ok":          true,
		"mode":        mode,
		"toast":       toast,
		"next_wizard": "",
		"card": botInteractCard{
			ID:       cardID,
			Title:    tr(fmt.Sprintf("🤖 已签发 Agent 子 Bot (%d)", len(bots)), fmt.Sprintf("🤖 Active Agent Sub-Bots (%d)", len(bots))),
			Badge:    tr("原地卡片面板 · L1 列表", "In-Place Card · L1 List"),
			EditedAt: editedAt,
			BodyLines: []string{
				tr("选择一个子 Bot 在同一气泡内原地查看/轮换令牌、调整邮箱白名单或暂停访问（零刷屏）：", "Select a sub-bot below to inspect/rotate tokens or edit recipient whitelists in place:"),
			},
			Keyboard: kb,
		},
	}
}

func (s *Server) buildBotDetailCardResponse(botID int64, plainToken, cardID, mode, editedAt, toast, origin string, tr func(string, string) string) map[string]any {
	bot, err := s.store.GetAgentBot(botID)
	if err != nil {
		return s.buildMyBotsListResponse(cardID, mode, editedAt, err.Error(), tr)
	}
	accs, _ := s.store.ListAccounts()
	isolatedCount := 0
	for _, a := range accs {
		if !store.IsEmailAllowedByTargets(bot.AllowedTargets, a.Email) {
			isolatedCount++
		}
	}

	isoText := tr("允许提取全部已绑定邮箱", "All bound mailboxes allowed")
	isoHighlight := "amber"
	if bot.AllowedTargets != "*" {
		if isolatedCount > 0 {
			isoText = tr(fmt.Sprintf("🔒 其余 %d 个私人邮箱已物理屏蔽", isolatedCount), fmt.Sprintf("🔒 %d other private mailbox(es) isolated", isolatedCount))
		} else {
			isoText = tr("🔒 仅限白名单匹配地址可提取", "🔒 Restricted to whitelisted addresses")
		}
		isoHighlight = "emerald"
	}

	tokDisplay := bot.TokenMasked
	tokForCmd := "<" + bot.TokenMasked + ">"
	if plainToken != "" {
		tokDisplay = plainToken
		tokForCmd = plainToken
	}

	toSample := ""
	if bot.AllowedTargets != "*" {
		firstRule := strings.TrimSpace(strings.Split(bot.AllowedTargets, ",")[0])
		toSample = "&to=" + strings.ReplaceAll(firstRule, "*", "reg01")
	}
	cmdBlock := fmt.Sprintf(
		"# Zero-Content Airlock (consume=1 原子防撞车锁 + wait=25s 零延迟唤醒)\ncurl -s -H \"Authorization: Bearer %s\" \\\n  \"%s/api/bot/v1/otp/wait?fresh_only=1&consume=1&wait=25s%s\"",
		tokForCmd, origin, toSample,
	)

	statusBadge := tr("原地卡片面板 · L2 详情", "In-Place Card · L2 Detail")
	if !bot.Enabled {
		statusBadge = tr("⏸ 已暂停访问", "⏸ Paused")
	}

	toggleBtn := botInlineButton{
		Text:         tr("⏸ 暂停此子 Bot", "⏸ Pause Bot"),
		CallbackData: fmt.Sprintf("bot:toggle:%d", bot.ID),
	}
	if !bot.Enabled {
		toggleBtn = botInlineButton{
			Text:         tr("▶️ 恢复启用此 Bot", "▶️ Resume Bot"),
			CallbackData: fmt.Sprintf("bot:toggle:%d", bot.ID),
			Accent:       true,
		}
	}

	row1 := []botInlineButton{
		{Text: tr("📋 复制零正文接码命令", "📋 Copy Airlock Command"), CopyText: cmdBlock, Accent: true},
	}
	if plainToken != "" {
		row1 = append(row1, botInlineButton{
			Text:     tr("🔑 复制明文 Token", "🔑 Copy Raw Token"),
			CopyText: plainToken,
		})
	} else {
		row1 = append(row1, botInlineButton{
			Text:         tr("🔄 轮换重置 Token", "🔄 Rotate Token"),
			CallbackData: fmt.Sprintf("bot:rotate:%d", bot.ID),
		})
	}

	kb := [][]botInlineButton{
		row1,
		{
			{Text: tr("🎯 修改允许邮箱白名单", "🎯 Edit Email Whitelist"), CallbackData: fmt.Sprintf("bot:targets_menu:%d", bot.ID)},
			{Text: tr(fmt.Sprintf("📜 查看提取审计 (%d)", bot.ExtractCount), fmt.Sprintf("📜 Audit Logs (%d)", bot.ExtractCount)), CallbackData: fmt.Sprintf("bot:audit:%d", bot.ID)},
		},
		{
			toggleBtn,
			{Text: tr("🗑 删除", "🗑 Delete"), CallbackData: fmt.Sprintf("bot:del_ask:%d", bot.ID), Danger: true},
		},
		{
			{Text: tr("« 返回子 Bot 列表", "« Back to My Bots"), CallbackData: "bot:list"},
		},
	}

	var bodyLines []string
	if plainToken != "" {
		bodyLines = append(bodyLines, tr("⚠️ 明文 mhb_* 令牌仅在此刻展示一次（数据库仅存 SHA-256 摘要），请立即复制保存。", "⚠️ Raw mhb_* token is shown only once (DB stores SHA-256 hash only). Copy it now."))
	}

	return map[string]any{
		"ok":          true,
		"mode":        mode,
		"toast":       toast,
		"next_wizard": "",
		"card": botInteractCard{
			ID:       cardID,
			Title:    fmt.Sprintf("🤖 %s @%s", bot.Name, bot.Username),
			Badge:    statusBadge,
			EditedAt: editedAt,
			AirlockNote: tr(
				"🛡️ 零 AI 读信隔离舱已强制锁定 (Zero-Content Airlock)：该令牌仅可获取脱敏 otp_code / verify_url / from_domain / ttl，物理剥离邮件标题、摘要、正文与附件，100% 免疫邮件 Prompt Injection。",
				"🛡️ Zero-Content Airlock enforced: token receives only otp_code / verify_url / from_domain / ttl, physically stripping subject, snippet, body & attachments.",
			),
			BodyLines: bodyLines,
			KVRows: []botCardKVRow{
				{Label: tr("Bot Token (仅存 SHA-256)", "Bot Token (SHA-256 only)"), Value: tokDisplay, Highlight: "code"},
				{Label: tr("允许接码邮箱白名单", "Allowed Mail Whitelist"), Value: bot.AllowedTargets, Highlight: "emerald"},
				{Label: tr("私人主邮箱隔离状态", "Private Inbox Isolation"), Value: isoText, Highlight: isoHighlight},
				{Label: tr("getUpdates 水位 / 累计提取", "Offset / Total Claims"), Value: fmt.Sprintf("offset = %d · %d", bot.LastOffset, bot.ExtractCount)},
			},
			CodeBlock: cmdBlock,
			Keyboard:  kb,
		},
	}
}

func (s *Server) buildBotAuditCardResponse(botID int64, cardID, mode, editedAt string, tr func(string, string) string) map[string]any {
	logs, _ := s.store.ListBotAuditLogs(botID, 8)
	lines := make([]string, 0, len(logs)+1)
	if len(logs) == 0 {
		lines = append(lines, tr("暂无子 Bot 零正文隔离舱调用记录。", "No Zero-Content Airlock calls recorded yet."))
	} else {
		for _, l := range logs {
			ts := l.CreatedAt.Local().Format("15:04:05")
			if l.Blocked {
				lines = append(lines, fmt.Sprintf("🛑 [%s] @%s · %s", ts, l.BotUsername, l.BlockReason))
			} else if l.Found {
				lockTag := ""
				if l.Consumed {
					lockTag = tr(" [消费加锁]", " [Claimed]")
				}
				lines = append(lines, fmt.Sprintf("🟢 [%s] @%s · %s → %s (%s)%s", ts, l.BotUsername, l.Action, nonEmptyOr(l.MatchedTo, "*"), nonEmptyOr(l.Platform, "OTP"), lockTag))
			} else {
				lines = append(lines, fmt.Sprintf("⚪️ [%s] @%s · %s (%s)", ts, l.BotUsername, l.Action, tr("未命中新码", "No match")))
			}
		}
	}

	backCB := "bot:list"
	if botID > 0 {
		backCB = fmt.Sprintf("bot:view:%d", botID)
	}
	return map[string]any{
		"ok":   true,
		"mode": mode,
		"card": botInteractCard{
			ID:        cardID,
			Title:     tr("📜 零正文隔离舱 · 最近提取审计流水", "📜 Zero-Content Airlock · Recent Audit"),
			Badge:     tr("实时持久化审计", "Live Persisted Audit"),
			EditedAt:  editedAt,
			BodyLines: lines,
			Keyboard: [][]botInlineButton{
				{
					{Text: tr("🔄 原地刷新审计", "🔄 Refresh Audit"), CallbackData: fmt.Sprintf("bot:audit:%d", botID)},
					{Text: tr("« 返回", "« Back"), CallbackData: backCB},
				},
			},
		},
	}
}

func (s *Server) dispatchBotCallback(cb, cardID, origin, nowHM string, accountID int64, tr func(string, string) string) map[string]any {
	switch {
	case cb == "bot:list":
		return s.buildMyBotsListResponse(cardID, "edit", nowHM, "", tr)

	case cb == "bot:new":
		return s.buildNewBotStep1Response(cardID, "edit", nowHM, tr)

	case cb == "wiz:cancel":
		return s.buildMyBotsListResponse(cardID, "edit", nowHM, tr("已取消创建向导", "Wizard cancelled"), tr)

	case strings.HasPrefix(cb, "wiz:user:"):
		payload := strings.TrimPrefix(cb, "wiz:user:")
		parts := strings.SplitN(payload, "|", 2)
		if len(parts) == 2 {
			rawName := decodeBotWizField(parts[0])
			rawUser := decodeBotWizField(parts[1])
			normUser, err := store.NormalizeBotUsername(rawName, rawUser)
			if err != nil {
				return map[string]any{
					"ok":          true,
					"mode":        "edit",
					"toast":       err.Error(),
					"next_wizard": "newbot_username",
					"wizard_hint": tr("用户名格式有误，请重新输入（小写字母/数字/下划线）...", "Invalid username, retry (lowercase letters/digits/underscores)..."),
					"wizard_draft": map[string]string{
						"name": rawName,
					},
					"card": botInteractCard{
						ID:        cardID,
						Title:     tr("⚠️ 用户名格式不合法", "⚠️ Invalid Username"),
						EditedAt:  nowHM,
						BodyLines: []string{err.Error()},
						Keyboard: [][]botInlineButton{
							{{Text: tr("取消", "Cancel"), CallbackData: "wiz:cancel"}},
						},
					},
				}
			}
			return s.buildNewBotStep3TargetsResponse(rawName, normUser, cardID, "edit", nowHM, tr)
		}

	case strings.HasPrefix(cb, "wiz:create:"):
		payload := strings.TrimPrefix(cb, "wiz:create:")
		parts := strings.SplitN(payload, "|", 3)
		if len(parts) == 3 {
			rawName := decodeBotWizField(parts[0])
			rawUser := decodeBotWizField(parts[1])
			rawTargets := decodeBotWizField(parts[2])
			normUser, uErr := store.NormalizeBotUsername(rawName, rawUser)
			if uErr != nil {
				return s.buildMyBotsListResponse(cardID, "edit", nowHM, uErr.Error(), tr)
			}
			bot, plainToken, err := s.store.CreateAgentBot(store.AgentBotCreateInput{
				Name:           rawName,
				Username:       normUser,
				AllowedTargets: rawTargets,
			})
			if err != nil {
				return s.buildMyBotsListResponse(cardID, "edit", nowHM, err.Error(), tr)
			}
			return s.buildBotDetailCardResponse(bot.ID, plainToken, cardID, "edit", nowHM, tr("✓ 已创建 @"+bot.Username, "✓ Created @"+bot.Username), origin, tr)
		}

	case strings.HasPrefix(cb, "bot:view:"):
		id, _ := strconv.ParseInt(strings.TrimPrefix(cb, "bot:view:"), 10, 64)
		return s.buildBotDetailCardResponse(id, "", cardID, "edit", nowHM, "", origin, tr)

	case strings.HasPrefix(cb, "bot:rotate:"):
		id, _ := strconv.ParseInt(strings.TrimPrefix(cb, "bot:rotate:"), 10, 64)
		bot, plainToken, err := s.store.RotateAgentBotToken(id)
		if err != nil {
			return s.buildMyBotsListResponse(cardID, "edit", nowHM, err.Error(), tr)
		}
		return s.buildBotDetailCardResponse(bot.ID, plainToken, cardID, "edit", nowHM, tr("✓ 已轮换 Token，旧令牌立即失效", "✓ Token rotated, old token revoked"), origin, tr)

	case strings.HasPrefix(cb, "bot:toggle:"):
		id, _ := strconv.ParseInt(strings.TrimPrefix(cb, "bot:toggle:"), 10, 64)
		cur, err := s.store.GetAgentBot(id)
		if err != nil {
			return s.buildMyBotsListResponse(cardID, "edit", nowHM, err.Error(), tr)
		}
		next := !cur.Enabled
		_, _ = s.store.UpdateAgentBot(id, nil, nil, &next)
		toast := tr("已暂停 @"+cur.Username, "Paused @"+cur.Username)
		if next {
			toast = tr("已恢复启用 @"+cur.Username, "Resumed @"+cur.Username)
		}
		return s.buildBotDetailCardResponse(id, "", cardID, "edit", nowHM, toast, origin, tr)

	case strings.HasPrefix(cb, "bot:targets_menu:"):
		id, _ := strconv.ParseInt(strings.TrimPrefix(cb, "bot:targets_menu:"), 10, 64)
		bot, err := s.store.GetAgentBot(id)
		if err != nil {
			return s.buildMyBotsListResponse(cardID, "edit", nowHM, err.Error(), tr)
		}
		accs, _ := s.store.ListAccounts()
		var kb [][]botInlineButton
		var row []botInlineButton
		for _, a := range accs {
			if store.IsOfficialFeedbackAddress(a.Email) {
				continue
			}
			row = append(row, botInlineButton{
				Text:         "🎯 " + a.Email,
				CallbackData: fmt.Sprintf("bot:targets_set:%d:%s", id, a.Email),
			})
			if len(row) == 2 {
				kb = append(kb, row)
				row = nil
			}
		}
		if len(row) > 0 {
			kb = append(kb, row)
		}
		kb = append(kb, []botInlineButton{
			{Text: tr("🌐 允许全部邮箱 (*)", "🌐 Allow All (*)"), CallbackData: fmt.Sprintf("bot:targets_set:%d:*", id)},
			{Text: tr("« 返回详情", "« Back"), CallbackData: fmt.Sprintf("bot:view:%d", id)},
		})
		return map[string]any{
			"ok":          true,
			"mode":        "edit",
			"next_wizard": fmt.Sprintf("edit_targets:%d", id),
			"wizard_hint": tr("直接输入新的白名单规则（如 *@catchall.dev, dev@example.com）并回车，或点按钮选择...", "Type new whitelist rules (e.g. *@catchall.dev) and press Enter, or click below..."),
			"card": botInteractCard{
				ID:       cardID,
				Title:    tr("🎯 修改 @"+bot.Username+" 邮箱白名单", "🎯 Edit Whitelist for @"+bot.Username),
				Badge:    tr("原地编辑", "In-Place Edit"),
				EditedAt: nowHM,
				KVRows: []botCardKVRow{
					{Label: tr("当前白名单", "Current Whitelist"), Value: bot.AllowedTargets, Highlight: "emerald"},
				},
				BodyLines: []string{
					tr("你可以在下方输入框直接输入自定义通配规则（如 *@catchall.dev, reg+*@domain.com）回车保存，或一键点选下方邮箱：", "Type custom wildcard rules (e.g. *@catchall.dev) in the input box below, or pick an account:"),
				},
				Keyboard: kb,
			},
		}

	case strings.HasPrefix(cb, "bot:targets_set:"):
		rest := strings.TrimPrefix(cb, "bot:targets_set:")
		parts := strings.SplitN(rest, ":", 2)
		if len(parts) == 2 {
			id, _ := strconv.ParseInt(parts[0], 10, 64)
			val := store.NormalizeAllowedTargets(parts[1])
			_, _ = s.store.UpdateAgentBot(id, nil, &val, nil)
			return s.buildBotDetailCardResponse(id, "", cardID, "edit", nowHM, tr("✓ 已更新邮箱白名单为 "+val, "✓ Whitelist set to "+val), origin, tr)
		}

	case strings.HasPrefix(cb, "bot:del_ask:"):
		id, _ := strconv.ParseInt(strings.TrimPrefix(cb, "bot:del_ask:"), 10, 64)
		bot, err := s.store.GetAgentBot(id)
		if err != nil {
			return s.buildMyBotsListResponse(cardID, "edit", nowHM, err.Error(), tr)
		}
		return map[string]any{
			"ok":   true,
			"mode": "edit",
			"card": botInteractCard{
				ID:       cardID,
				Title:    tr("⚠️ 确认吊销并删除 @"+bot.Username+"？", "⚠️ Revoke and delete @"+bot.Username+"?"),
				Badge:    tr("不可撤销", "Irreversible"),
				EditedAt: nowHM,
				BodyLines: []string{
					tr("删除后该子 Bot 的 mhb_* 令牌将立即永久失效，正在使用它的外部脚本或 Agent 将无法再提取验证码。", "Its mhb_* token will be permanently revoked immediately."),
				},
				Keyboard: [][]botInlineButton{
					{
						{Text: tr("🗑 确认永久删除", "🗑 Confirm Delete"), CallbackData: fmt.Sprintf("bot:del_ok:%d", id), Danger: true},
						{Text: tr("« 取消返回", "« Cancel"), CallbackData: fmt.Sprintf("bot:view:%d", id)},
					},
				},
			},
		}

	case strings.HasPrefix(cb, "bot:del_ok:"):
		id, _ := strconv.ParseInt(strings.TrimPrefix(cb, "bot:del_ok:"), 10, 64)
		_ = s.store.DeleteAgentBot(id)
		return s.buildMyBotsListResponse(cardID, "edit", nowHM, tr("✓ 已永久吊销并删除子 Bot", "✓ Sub-bot revoked and deleted"), tr)

	case strings.HasPrefix(cb, "bot:audit:"):
		id, _ := strconv.ParseInt(strings.TrimPrefix(cb, "bot:audit:"), 10, 64)
		return s.buildBotAuditCardResponse(id, cardID, "edit", nowHM, tr)

	case strings.HasPrefix(cb, "filter:"):
		fMode := strings.TrimPrefix(cb, "filter:")
		emptySearch := ""
		summary, _ := s.store.GetOTPBotSummary(accountID)
		toast := tr("已切换列表过滤视图", "Filter updated")
		switch fMode {
		case "fresh":
			toast = tr("已切换至「仅看有效期内鲜码」", "Filtered to Fresh OTPs")
		case "magic":
			toast = tr("已包含纯 Magic Link 确认链接邮件", "Included Magic Link emails")
		case "all":
			toast = tr("已显示全部验证码邮件", "Showing all OTP emails")
		}
		return map[string]any{
			"ok":           true,
			"mode":         "edit",
			"toast":        toast,
			"filter_patch": fMode,
			"search_patch": &emptySearch,
			"card": botInteractCard{
				ID:       cardID,
				Title:    tr("🔍 验证码流视图已更新", "🔍 OTP Stream Filter Updated"),
				EditedAt: nowHM,
				KVRows: []botCardKVRow{
					{Label: tr("当前视图", "Active Filter"), Value: fMode, Highlight: "emerald"},
					{Label: tr("有效期内 / 总数", "Fresh / Total"), Value: fmt.Sprintf("%d / %d", summary.FreshCount, summary.TotalCount)},
				},
				Keyboard: [][]botInlineButton{
					{
						{Text: tr("🟢 仅有效期内", "🟢 Fresh Only"), CallbackData: "filter:fresh"},
						{Text: tr("🔗 含确认链接", "🔗 With Magic Links"), CallbackData: "filter:magic"},
						{Text: tr("📋 全部", "📋 All"), CallbackData: "filter:all"},
					},
				},
			},
		}

	case cb == "cmd:help":
		return s.buildHelpCardResponse(accountID, cardID, "edit", nowHM, tr)
	}

	return s.buildMyBotsListResponse(cardID, "edit", nowHM, "", tr)
}

func nonEmptyOr(val, fallback string) string {
	if strings.TrimSpace(val) != "" {
		return val
	}
	return fallback
}
