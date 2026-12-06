package notify

import (
	"net/http"
	"strings"

	"mailbox-hub/internal/store"
)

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
