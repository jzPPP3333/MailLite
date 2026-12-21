package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"mailbox-hub/internal/mail"
)

const (
	unsubscribeBatchMaxSize = 20
)

type unsubscribeSingleRequest struct {
	ConfirmUnverified bool `json:"confirm_unverified"`
}

type unsubscribeBatchRequest struct {
	IDs []int64 `json:"ids"`
}

type unsubscribeBatchItemResult struct {
	ID             int64  `json:"id"`
	Status         string `json:"status"`
	OutboundStatus int    `json:"outbound_status,omitempty"`
	Error          string `json:"error,omitempty"`
}

func (s *Server) resolveUnsubscribeProxy(accountID int64) (string, error) {
	acc, err := s.store.GetAccount(accountID)
	if err != nil {
		return "", fmt.Errorf("读取邮件账号失败: %w", err)
	}
	settings, err := s.store.GetSettings()
	if err != nil {
		return "", fmt.Errorf("读取系统代理配置失败: %w", err)
	}
	proxy := strings.TrimSpace(mail.ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy))
	if strings.HasPrefix(strings.ToLower(proxy), "invalid://") || proxy == mail.MissingCustomProxySentinel || proxy == mail.InvalidCustomProxySentinel {
		return "", errors.New("账号已配置独立代理但代理缺失或无效，拒绝回退直连执行退订")
	}
	return proxy, nil
}

// handleUnsubscribeMessage POST /api/messages/{id}/unsubscribe
func (s *Server) handleUnsubscribeMessage(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "执行邮件一键退订") {
		return
	}
	id, err := strconv.ParseInt(strings.TrimSpace(r.PathValue("id")), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "无效的邮件 ID")
		return
	}
	var req unsubscribeSingleRequest
	if r.Body != nil {
		if decErr := json.NewDecoder(r.Body).Decode(&req); decErr != nil && !errors.Is(decErr, io.EOF) {
			writeError(w, http.StatusBadRequest, "请求体格式无效")
			return
		}
	}
	detail, err := s.store.GetMessage(id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "邮件不存在")
		} else {
			writeError(w, http.StatusInternalServerError, "读取邮件失败")
		}
		return
	}
	if detail.DKIMStatus != "pass" && !req.ConfirmUnverified {
		writeError(w, http.StatusConflict, "该邮件未通过可信 DKIM 验证（dkim_status 非 pass），需显式确认后才允许执行一键退订")
		return
	}
	targetURL, err := mail.ParseRFC8058OneClickURL(detail.ListUnsubscribe, detail.ListUnsubscribePost)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	proxyURL, err := s.resolveUnsubscribeProxy(detail.AccountID)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	outboundStatus, execErr := mail.ExecuteOneClickUnsubscribe(r.Context(), targetURL, proxyURL)
	if execErr != nil {
		writeError(w, http.StatusBadGateway, execErr.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"message_id":      detail.ID,
		"outbound_status": outboundStatus,
	})
}

// handleUnsubscribeBatch POST /api/messages/unsubscribe-batch
func (s *Server) handleUnsubscribeBatch(w http.ResponseWriter, r *http.Request) {
	if !s.requireRemoteAdminAuth(w, r, "批量执行邮件一键退订") {
		return
	}
	var req unsubscribeBatchRequest
	if r.Body == nil {
		writeError(w, http.StatusBadRequest, "请求体不能为空")
		return
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求体格式无效")
		return
	}
	if len(req.IDs) == 0 {
		writeError(w, http.StatusBadRequest, "ids 不能为空")
		return
	}
	if len(req.IDs) > unsubscribeBatchMaxSize {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("单次批量退订最多允许 %d 封邮件", unsubscribeBatchMaxSize))
		return
	}

	seen := make(map[int64]struct{}, len(req.IDs))
	results := make([]unsubscribeBatchItemResult, 0, len(req.IDs))
	succeeded, failed, skipped := 0, 0, 0
	for _, id := range req.IDs {
		if id <= 0 {
			failed++
			results = append(results, unsubscribeBatchItemResult{ID: id, Status: "failed", Error: "无效的邮件 ID"})
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}

		detail, err := s.store.GetMessage(id)
		if err != nil {
			failed++
			results = append(results, unsubscribeBatchItemResult{ID: id, Status: "failed", Error: "邮件不存在或读取失败"})
			continue
		}
		// 严格零信任门槛：非 DKIM pass 的邮件绝不发起任何出站请求
		if detail.DKIMStatus != "pass" {
			skipped++
			results = append(results, unsubscribeBatchItemResult{ID: id, Status: "skipped_unverified", Error: "未通过可信 DKIM 验证，已跳过"})
			continue
		}
		targetURL, parseErr := mail.ParseRFC8058OneClickURL(detail.ListUnsubscribe, detail.ListUnsubscribePost)
		if parseErr != nil {
			failed++
			results = append(results, unsubscribeBatchItemResult{ID: id, Status: "failed", Error: parseErr.Error()})
			continue
		}
		proxyURL, proxyErr := s.resolveUnsubscribeProxy(detail.AccountID)
		if proxyErr != nil {
			failed++
			results = append(results, unsubscribeBatchItemResult{ID: id, Status: "failed", Error: proxyErr.Error()})
			continue
		}
		outboundStatus, execErr := mail.ExecuteOneClickUnsubscribe(r.Context(), targetURL, proxyURL)
		if execErr != nil {
			failed++
			results = append(results, unsubscribeBatchItemResult{ID: id, Status: "failed", OutboundStatus: outboundStatus, Error: execErr.Error()})
			continue
		}
		succeeded++
		results = append(results, unsubscribeBatchItemResult{ID: id, Status: "unsubscribed", OutboundStatus: outboundStatus})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                 true,
		"succeeded":          succeeded,
		"failed":             failed,
		"skipped_unverified": skipped,
		"results":            results,
	})
}
