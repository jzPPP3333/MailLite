package notify

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"sync"
)

var (
	localSrvMu       sync.RWMutex
	localServerPort  = 18888
	localAppIconPNG  []byte
	localNotifyToken = mustGenerateNotifyToken()
)

func mustGenerateNotifyToken() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "maillite-local-fallback-token"
	}
	return hex.EncodeToString(buf)
}

// ConfigureLocalServer 记录当前进程 HTTP 监听端口与内嵌应用图标，供本机系统通知点击唤醒使用
func ConfigureLocalServer(port int, appIconPNG []byte) {
	localSrvMu.Lock()
	if port > 0 {
		localServerPort = port
	}
	if len(appIconPNG) > 0 {
		localAppIconPNG = append([]byte(nil), appIconPNG...)
	}
	localSrvMu.Unlock()
}

// LocalServerPort 返回当前生效的本机 HTTP 监听端口
func LocalServerPort() int {
	localSrvMu.RLock()
	p := localServerPort
	localSrvMu.RUnlock()
	if p <= 0 {
		return 18888
	}
	return p
}

// LocalAppIconPNG 返回用于构建 macOS 原生通知代理图标的 PNG 字节副本
func LocalAppIconPNG() []byte {
	localSrvMu.RLock()
	defer localSrvMu.RUnlock()
	if len(localAppIconPNG) == 0 {
		return nil
	}
	return append([]byte(nil), localAppIconPNG...)
}

// BuildLocalNotifyOpenURL 构建点击本机桌面通知后唤醒浏览器并定位到指定邮件的本地桥接地址
func BuildLocalNotifyOpenURL(msgID int64) string {
	port := LocalServerPort()
	if msgID > 0 {
		return fmt.Sprintf("http://127.0.0.1:%d/api/notify/open?msg=%d&token=%s", port, msgID, localNotifyToken)
	}
	return fmt.Sprintf("http://127.0.0.1:%d/api/notify/open?msg=latest&token=%s", port, localNotifyToken)
}

// BuildLocalFallbackHomeURL 返回当前实例的本机首页地址
func BuildLocalFallbackHomeURL() string {
	return fmt.Sprintf("http://127.0.0.1:%d/", LocalServerPort())
}

// VerifyLocalNotifyOpenToken 恒定时间校验本机通知点击唤醒令牌，阻断跨站网页伪造触发
func VerifyLocalNotifyOpenToken(candidate string) bool {
	c := strings.TrimSpace(candidate)
	if len(c) == 0 || len(c) != len(localNotifyToken) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(c), []byte(localNotifyToken)) == 1
}

// AppendMessageQueryParam 为外部推送跳转地址（如 Bark PublicURL）安全附加 ?msg=<id> 定位参数
func AppendMessageQueryParam(rawURL string, msgID int64) string {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" || msgID <= 0 {
		return trimmed
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return trimmed
	}
	q := u.Query()
	if q.Get("msg") == "" && q.Get("message_id") == "" && q.Get("focus_msg") == "" {
		q.Set("msg", strconv.FormatInt(msgID, 10))
		u.RawQuery = q.Encode()
	}
	return u.String()
}
