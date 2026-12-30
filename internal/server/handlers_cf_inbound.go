package server

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/time/rate"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/store"
)

const (
	cfInboundMaxBodyBytes       = 25 << 20
	cfInboundTimestampSkewSec   = 300
	cfInboundRatePerMinute      = 120
	cfInboundDefaultDisplayName = "Cloudflare Email Routing"

	cfInboundHeaderTimestamp = "X-MailLite-Timestamp"
	cfInboundHeaderSignature = "X-MailLite-Signature"
	cfInboundHeaderRcptTo    = "X-MailLite-Rcpt-To"
	cfInboundHeaderMailFrom  = "X-MailLite-Mail-From"
)

type cfInboundRateBucket struct {
	limiter  *rate.Limiter
	lastSeen time.Time
}

func (s *Server) allowCFInboundRate(ip string, now time.Time) bool {
	s.cfInboundRateMu.Lock()
	defer s.cfInboundRateMu.Unlock()
	if s.cfInboundRates == nil {
		s.cfInboundRates = make(map[string]*cfInboundRateBucket)
	}
	if len(s.cfInboundRates) >= 4096 {
		for key, bucket := range s.cfInboundRates {
			if now.Sub(bucket.lastSeen) > 10*time.Minute {
				delete(s.cfInboundRates, key)
			}
		}
		if len(s.cfInboundRates) >= 4096 {
			var oldestKey string
			var oldestTime time.Time
			for key, bucket := range s.cfInboundRates {
				if oldestKey == "" || bucket.lastSeen.Before(oldestTime) {
					oldestKey = key
					oldestTime = bucket.lastSeen
				}
			}
			if oldestKey != "" {
				delete(s.cfInboundRates, oldestKey)
			}
		}
	}
	bucket, ok := s.cfInboundRates[ip]
	if !ok {
		bucket = &cfInboundRateBucket{
			limiter: rate.NewLimiter(rate.Every(time.Minute/cfInboundRatePerMinute), cfInboundRatePerMinute),
		}
		s.cfInboundRates[ip] = bucket
	}
	bucket.lastSeen = now
	return bucket.limiter.AllowN(now, 1)
}

func computeCFInboundHMAC(secret, timestamp string, rawBody []byte) []byte {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(timestamp + "."))
	mac.Write(rawBody)
	return mac.Sum(nil)
}

func verifyCFInboundSignature(secret, timestamp, headerValue string, rawBody []byte) bool {
	const prefix = "sha256="
	if !strings.HasPrefix(headerValue, prefix) {
		return false
	}
	hexPart := strings.TrimSpace(headerValue[len(prefix):])
	if len(hexPart) != sha256.Size*2 {
		return false
	}
	got, err := hex.DecodeString(hexPart)
	if err != nil {
		return false
	}
	expected := computeCFInboundHMAC(secret, timestamp, rawBody)
	return hmac.Equal(got, expected)
}

// handleCFInboundRotateSecret 生成新的 32 字节随机十六进制入站密钥并加密持久化，仅在本次响应回显一次明文
func (s *Server) handleCFInboundRotateSecret(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "轮换 Cloudflare 入站密钥") {
		return
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		writeError(w, http.StatusInternalServerError, "生成随机密钥失败")
		return
	}
	secret := hex.EncodeToString(raw[:])
	cfg.CFInboundSecret = secret
	cfg.HasCFInboundSecret = true
	if err := s.store.SaveSettings(cfg); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                    true,
		"secret":                secret,
		"has_cf_inbound_secret": true,
	})
}

// handleCFInboundBindAccount 创建或复用 cf_inbound 专用逻辑账号，并将其绑定为当前 Cloudflare 入站目标账号
func (s *Server) handleCFInboundBindAccount(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "绑定 Cloudflare 入站账号") {
		return
	}
	var req struct {
		Email       string `json:"email"`
		DisplayName string `json:"display_name"`
	}
	if !decodeJSONRequest(w, r, defaultMaxJSONBodyBytes, &req, false, "无效的账号参数") {
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	if email == "" || !strings.Contains(email, "@") || strings.ContainsAny(email, " \t\r\n<>") {
		writeError(w, http.StatusBadRequest, "请输入有效的专用入站邮箱地址")
		return
	}
	displayName := strings.TrimSpace(req.DisplayName)
	if displayName == "" {
		displayName = cfInboundDefaultDisplayName
	}

	accounts, err := s.store.ListAccounts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取账号列表失败")
		return
	}
	var target *store.Account
	for i := range accounts {
		if !strings.EqualFold(strings.TrimSpace(accounts[i].Email), email) {
			continue
		}
		if !store.IsCFInboundProvider(accounts[i].Provider) {
			writeError(w, http.StatusConflict, "该邮箱已作为常规邮箱账号存在，请更换专用收件邮箱地址")
			return
		}
		accCopy := accounts[i]
		target = &accCopy
		break
	}
	if target == nil {
		pause := true
		enabled := true
		created, cErr := s.store.CreateAccount(store.AccountInput{
			Email:               email,
			DisplayName:         displayName,
			Provider:            store.CFInboundProvider,
			IMAPHost:            "cf-inbound.local",
			IMAPPort:            993,
			Enabled:             &enabled,
			PauseBackgroundPoll: &pause,
		})
		if cErr != nil {
			writeError(w, http.StatusInternalServerError, cErr.Error())
			return
		}
		target = created
	}

	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	cfg.CFInboundAccountID = target.ID
	if err := s.store.SaveSettings(cfg); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if s.manager != nil {
		s.manager.DecorateAccount(target)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                    true,
		"account":               target,
		"cf_inbound_account_id": target.ID,
	})
}

// handleCFInboundEmail 接收 Cloudflare Email Routing Worker 实时推送的原始 RFC822 邮件：
// 独立 HMAC-SHA256 验签 + 时间窗防重放 + 25 MiB 限制 + 来源 IP 限速 + 幂等入库并触发实时推送与通知
func (s *Server) handleCFInboundEmail(w http.ResponseWriter, r *http.Request) {
	settings, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "读取系统配置失败")
		return
	}
	secret := strings.TrimSpace(settings.CFInboundSecret)
	if !settings.CFInboundEnabled || secret == "" {
		writeError(w, http.StatusForbidden, "Cloudflare 实时入站尚未启用或未配置签名密钥")
		return
	}
	now := time.Now()
	if !s.allowCFInboundRate(s.clientIP(r), now) {
		writeError(w, http.StatusTooManyRequests, "Cloudflare 入站请求过于频繁，请稍后再试")
		return
	}

	tsHeader := strings.TrimSpace(r.Header.Get(cfInboundHeaderTimestamp))
	tsSec, parseErr := strconv.ParseInt(tsHeader, 10, 64)
	if tsHeader == "" || parseErr != nil {
		writeError(w, http.StatusUnauthorized, "缺少或非法的时间戳请求头")
		return
	}
	skew := now.Unix() - tsSec
	if skew > cfInboundTimestampSkewSec || skew < -cfInboundTimestampSkewSec {
		writeError(w, http.StatusUnauthorized, "请求时间戳超出允许窗口")
		return
	}

	if r.Body == nil {
		writeError(w, http.StatusBadRequest, "缺少邮件原始内容")
		return
	}
	limitedBody := http.MaxBytesReader(w, r.Body, cfInboundMaxBodyBytes)
	rawBody, readErr := io.ReadAll(limitedBody)
	if readErr != nil {
		var maxErr *http.MaxBytesError
		if errors.As(readErr, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "单封邮件超过 25 MiB 上限")
			return
		}
		writeError(w, http.StatusBadRequest, "读取邮件内容失败")
		return
	}

	sigHeader := strings.TrimSpace(r.Header.Get(cfInboundHeaderSignature))
	if !verifyCFInboundSignature(secret, tsHeader, sigHeader, rawBody) {
		writeError(w, http.StatusUnauthorized, "签名校验失败")
		return
	}

	accountID := settings.CFInboundAccountID
	if accountID <= 0 {
		writeError(w, http.StatusBadRequest, "尚未绑定 Cloudflare 入站账号，请先在设置中绑定")
		return
	}
	acc, accErr := s.store.GetAccount(accountID)
	if accErr != nil || acc == nil {
		writeError(w, http.StatusBadRequest, "绑定的 Cloudflare 入站账号不存在")
		return
	}
	if !store.IsCFInboundProvider(acc.Provider) {
		writeError(w, http.StatusBadRequest, "绑定的账号不是 Cloudflare 入站逻辑账号")
		return
	}

	sum := sha256.Sum256(rawBody)
	hashHex := hex.EncodeToString(sum[:16])
	remoteID := "cf:" + hashHex
	existingID, exists, findErr := s.store.FindMessageIDByRemoteID(acc.ID, remoteID)
	if findErr == nil && exists && existingID > 0 {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"message_id": existingID,
			"duplicate":  true,
		})
		return
	}

	rcptHint := strings.TrimSpace(r.Header.Get(cfInboundHeaderRcptTo))
	mailFrom := strings.TrimSpace(r.Header.Get(cfInboundHeaderMailFrom))
	attachmentsDir := ""
	if s.manager != nil {
		attachmentsDir = s.manager.AttachmentsDir()
	}
	if strings.TrimSpace(attachmentsDir) == "" && s.cfg != nil {
		attachmentsDir = s.cfg.AttachmentsDir()
	}
	msgAttachDir := ""
	if strings.TrimSpace(attachmentsDir) != "" {
		cfBaseDir := filepath.Join(attachmentsDir, "cf")
		if mkErr := os.MkdirAll(cfBaseDir, 0o700); mkErr != nil {
			writeError(w, http.StatusInternalServerError, "创建入站附件目录失败")
			return
		}
		tmpDir, tmpErr := os.MkdirTemp(cfBaseDir, hashHex[:16]+"_")
		if tmpErr != nil {
			writeError(w, http.StatusInternalServerError, "创建入站附件目录失败")
			return
		}
		msgAttachDir = tmpDir
	}
	var hints []string
	if rcptHint != "" {
		hints = append(hints, rcptHint)
	}
	parsed, parseMsgErr := mail.ParseRawMessage(rawBody, msgAttachDir, acc.ID, 0, now, hints...)
	if parseMsgErr != nil && parsed == nil {
		if msgAttachDir != "" {
			_ = os.RemoveAll(msgAttachDir)
		}
		writeError(w, http.StatusBadRequest, "邮件原始内容解析失败")
		return
	}
	if parsed == nil {
		if msgAttachDir != "" {
			_ = os.RemoveAll(msgAttachDir)
		}
		writeError(w, http.StatusBadRequest, "邮件原始内容为空")
		return
	}
	if len(parsed.Attachments) == 0 && msgAttachDir != "" {
		_ = os.RemoveAll(msgAttachDir)
		msgAttachDir = ""
	}

	// 使用原始邮件 SHA-256 前 16 字节（128 位）作为跨投递唯一 remote_id，由 store 层按 (account_id, remote_id) 精确去重并分配递减负 UID。
	fromAddress := parsed.FromAddress
	if fromAddress == "" && mailFrom != "" {
		fromAddress = strings.Trim(mailFrom, "<> ")
	}
	ins := store.MessageInsert{
		AccountID:           acc.ID,
		Mailbox:             "INBOX",
		UID:                 0,
		MessageID:           parsed.MessageID,
		Subject:             parsed.Subject,
		FromName:            parsed.FromName,
		FromAddress:         fromAddress,
		ToAddress:           parsed.ToAddress,
		CcAddress:           parsed.CcAddress,
		ReplyTo:             parsed.ReplyTo,
		InReplyTo:           parsed.InReplyTo,
		References:          parsed.References,
		DeliveredTo:         parsed.DeliveredTo,
		ReceivedAt:          parsed.ReceivedAt,
		Snippet:             parsed.Snippet,
		TextBody:            parsed.TextBody,
		HTMLBody:            parsed.HTMLBody,
		OTPCode:             parsed.OTPCode,
		VerifyURL:           parsed.VerifyURL,
		Direction:           "inbound",
		HasAttachments:      parsed.HasAttachments,
		RawSize:             int64(len(rawBody)),
		Attachments:         parsed.Attachments,
		Transport:           "cf_inbound",
		RemoteID:            remoteID,
		ListUnsubscribe:     parsed.ListUnsubscribe,
		ListUnsubscribePost: parsed.ListUnsubscribePost,
		DKIMStatus:          parsed.DKIMStatus,
		CalendarEvents:      parsed.CalendarEvents,
	}
	msgID, inserted, saveErr := s.store.SaveMessage(ins)
	if saveErr != nil {
		if msgAttachDir != "" {
			_ = os.RemoveAll(msgAttachDir)
		}
		writeError(w, http.StatusInternalServerError, "邮件入库失败")
		return
	}
	if !inserted {
		if msgAttachDir != "" {
			_ = os.RemoveAll(msgAttachDir)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"message_id": msgID,
			"duplicate":  true,
		})
		return
	}

	summary := store.MessageSummary{
		ID:               msgID,
		AccountID:        acc.ID,
		AccountEmail:     acc.Email,
		AccountName:      acc.DisplayName,
		AccountProvider:  acc.Provider,
		AccountProxyMode: acc.ProxyMode,
		Mailbox:          ins.Mailbox,
		UID:              ins.UID,
		MessageID:        ins.MessageID,
		Subject:          ins.Subject,
		FromName:         ins.FromName,
		FromAddress:      ins.FromAddress,
		ToAddress:        ins.ToAddress,
		CcAddress:        ins.CcAddress,
		ReplyTo:          ins.ReplyTo,
		DeliveredTo:      ins.DeliveredTo,
		ReceivedAt:       ins.ReceivedAt,
		Snippet:          ins.Snippet,
		OTPCode:          ins.OTPCode,
		VerifyURL:        ins.VerifyURL,
		Direction:        ins.Direction,
		HasAttachments:   ins.HasAttachments,
		RawSize:          ins.RawSize,
		Transport:        ins.Transport,
		RemoteID:         ins.RemoteID,
	}
	if detail, gErr := s.store.GetMessage(msgID); gErr == nil && detail != nil {
		summary = detail.MessageSummary
	}
	if s.manager != nil {
		// 通知协程生命周期独立于本次 HTTP 请求上下文，避免响应返回后请求取消导致推送中断
		s.manager.NotifyInboundMessages(context.Background(), *acc, []store.MessageSummary{summary})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"message_id": msgID,
		"duplicate":  false,
	})
}
