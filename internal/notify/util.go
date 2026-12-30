package notify

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"mailbox-hub/internal/store"
)

// ErrNotificationPermissionDenied 表示当前操作系统通知权限未开启或已被用户拒绝
var ErrNotificationPermissionDenied = errors.New("notification permission denied")

// FormatAccountShortTag 生成简洁的接收账号标识前缀，如 [shop01@outlook.com]，超长时保留主特征截断。
func FormatAccountShortTag(email, displayName string) string {
	label := strings.TrimSpace(email)
	if label == "" {
		label = strings.TrimSpace(displayName)
	}
	if label == "" {
		return ""
	}
	label = strings.Join(strings.Fields(label), " ")
	if idx := strings.LastIndex(label, "@"); idx > 0 {
		local := label[:idx]
		domain := label[idx:]
		if utf8.RuneCountInString(local) > 20 {
			local = string([]rune(local)[:20]) + "…"
		}
		label = local + domain
	}
	if utf8.RuneCountInString(label) > 40 {
		label = string([]rune(label)[:40]) + "…"
	}
	return "[" + label + "]"
}

func parseHHMM(raw string) (int, string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, "", errors.New("时间不能为空")
	}
	parts := strings.Split(s, ":")
	if len(parts) != 2 {
		return 0, "", fmt.Errorf("时间格式无效 %q（应为 HH:MM）", raw)
	}
	hStr, mStr := strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
	if hStr == "" || mStr == "" || len(hStr) > 2 || len(mStr) > 2 {
		return 0, "", fmt.Errorf("时间格式无效 %q（应为 HH:MM）", raw)
	}
	for _, ch := range hStr + mStr {
		if ch < '0' || ch > '9' {
			return 0, "", fmt.Errorf("时间格式无效 %q（应为 HH:MM）", raw)
		}
	}
	h, errH := strconv.Atoi(hStr)
	m, errM := strconv.Atoi(mStr)
	if errH != nil || errM != nil || h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, "", fmt.Errorf("时间超出有效范围 %q（00:00~23:59）", raw)
	}
	return h*60 + m, fmt.Sprintf("%02d:%02d", h, m), nil
}

// NormalizeHHMM 校验并规范化 "HH:MM" 时间字符串。
func NormalizeHHMM(raw string) (string, error) {
	_, norm, err := parseHHMM(raw)
	return norm, err
}

// IsInQuietHours 判断给定时刻是否处于免打扰时段，精确支持同日与跨午夜区间。
func IsInQuietHours(now time.Time, enabled bool, startHHMM, endHHMM string) bool {
	if !enabled {
		return false
	}
	startMin, _, errS := parseHHMM(startHHMM)
	endMin, _, errE := parseHHMM(endHHMM)
	if errS != nil || errE != nil || startMin == endMin {
		return false
	}
	cur := now.Hour()*60 + now.Minute()
	if startMin < endMin {
		return cur >= startMin && cur < endMin
	}
	return cur >= startMin || cur < endMin
}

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
