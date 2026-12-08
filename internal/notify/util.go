package notify

import (
	"errors"
	"net/http"
	"strings"

	"mailbox-hub/internal/store"
)

// ErrNotificationPermissionDenied 表示当前操作系统通知权限未开启或已被用户拒绝
var ErrNotificationPermissionDenied = errors.New("notification permission denied")

func effectiveRecipient(m store.MessageSummary) string {
	if to := strings.TrimSpace(m.ToAddress); to != "" {
		return to
	}
	return m.AccountEmail
}

func truncateRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > max {
		return string(r[:max]) + "…"
	}
	return string(r)
}

func closeHTTPClientIdle(cli *http.Client) {
	if cli == nil {
		return
	}
	if tr, ok := cli.Transport.(*http.Transport); ok && tr != nil {
		tr.CloseIdleConnections()
	}
}
