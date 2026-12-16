package server

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"strings"

	"golang.org/x/net/html"

	"mailbox-hub/internal/notify"
)

// ErrHostPermissionDenied 表示原生宿主桥接拒绝未授权路径或跨信任域操作
var ErrHostPermissionDenied = errors.New("宿主权限拒绝")

type hostHTTPInFlightKey struct{}

// WithHostHTTPInFlight 标记当前上下文正处于宿主 HTTP Handler 请求处理协程内，
// 供后端引擎或本地反代在热切换停机时异步收敛当前 httpServer，避免 Shutdown 等待自身结束永久自锁。
func WithHostHTTPInFlight(ctx context.Context) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, hostHTTPInFlightKey{}, true)
}

// IsHostHTTPInFlight 判断当前关闭或切换调用是否由活跃的宿主 HTTP 请求自身触发。
func IsHostHTTPInFlight(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	v, ok := ctx.Value(hostHTTPInFlightKey{}).(bool)
	return ok && v
}

var externalURLSafeReplacer = strings.NewReplacer(
	" ", "%20",
	`"`, "%22",
	"'", "%27",
	`\`, "%5C",
	"`", "%60",
	"<", "%3C",
	">", "%3E",
)

// HostState 描述当前桌面/移动端原生宿主运行态与用户偏好（仅回环本地可见）
type HostState struct {
	IsHost           bool   `json:"is_host"`
	Platform         string `json:"platform"`           // macos | windows | linux | ios | android
	Mode             string `json:"mode"`               // local | attach | remote
	Edition          string `json:"edition"`            // full | lite
	Version          string `json:"version"`            // v1.2.0
	Port             int    `json:"port"`               // 本地服务实际端口
	BackendURL       string `json:"backend_url"`        // 本地或远程后端基准 URL
	RemoteURL        string `json:"remote_url"`         // 用户配置的远程服务器地址
	DataDir          string `json:"data_dir"`           // 当前生效数据目录
	Portable         bool   `json:"portable"`           // 是否运行在绿色便携模式
	CloseAction      string `json:"close_action"`       // hide | destroy_webview | quit
	Autostart        bool   `json:"autostart"`          // 跨平台开机自启状态
	AutostartSupport bool   `json:"autostart_support"`  // 当前平台是否支持自启
	Language         string `json:"language"`           // zh | en
	Theme            string `json:"theme"`              // light | dark | system
	Fullscreen       bool   `json:"fullscreen"`         // 当前窗口是否处于全屏态（全屏时 macOS 自动隐藏左上角交通灯）
	AttachedNotice   string `json:"attached_notice"`    // 附着模式下的提示说明
	CLIAutostartWarn bool   `json:"cli_autostart_warn"` // macOS 检测到旧版 CLI LaunchAgent 时的冲突提示
}

// HostPrefsUpdate 为前端同步桌面/移动宿主偏好的增量更新载荷
type HostPrefsUpdate struct {
	CloseAction   *string `json:"close_action,omitempty"`
	Autostart     *bool   `json:"autostart,omitempty"`
	Language      *string `json:"language,omitempty"`
	Theme         *string `json:"theme,omitempty"`
	Route         *string `json:"route,omitempty"`
	ClassicLayout *string `json:"classic_layout,omitempty"`
}

// ConnectionSwitchReq 描述切换本地托管与远程服务器模式的参数
type ConnectionSwitchReq struct {
	Mode      string `json:"mode"` // local | remote
	RemoteURL string `json:"remote_url,omitempty"`
	LocalPort int    `json:"local_port,omitempty"`
}

// HostBridge 定义极薄的跨端原生宿主能力接口（供 Wails v3 桌面端与未来 gomobile 手机壳共同实现）。
// 铁律：所有业务接口仍 100% 走标准 HTTP/SSE，HostBridge 仅负责系统级原生能力。
type HostBridge interface {
	GetHostState(ctx context.Context) (HostState, error)
	OpenExternal(rawURL string) error
	CopyText(text string) error
	SaveAttachment(ctx context.Context, filename string, data []byte) (savedPath string, cancelled bool, err error)
	RevealPath(path string) error
	UpdateHostPrefs(ctx context.Context, req HostPrefsUpdate) (HostState, error)
	PickAndMigrateDataDir(ctx context.Context) (HostState, bool, error)
	OpenDataDir() error
	SwitchConnectionMode(ctx context.Context, req ConnectionSwitchReq) (HostState, error)
	DispatchDesktopNotify(payload notify.DesktopNotifyPayload)
	SendTestNotification(ctx context.Context, sound bool) error
	OpenNotificationSettings() error
	TakeoverCLIService(ctx context.Context) (HostState, error)
}

// RedirectSigner 为沙箱 iframe 外链提供基于进程级随机密钥的 HMAC 签名与验签，彻底杜绝开放重定向漏洞
type RedirectSigner struct {
	secret []byte
}

// NewRedirectSigner 创建一个仅在当前进程存活期有效的随机 HMAC 签名器
func NewRedirectSigner() *RedirectSigner {
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	return &RedirectSigner{secret: key}
}

// SignURL 对合法的外部 http(s) / mailto 链接签发同源安全跳转路径
func (rs *RedirectSigner) SignURL(rawURL string) string {
	cleaned, ok := SanitizeExternalURL(rawURL)
	if !ok || rs == nil {
		return ""
	}
	encoded := base64.RawURLEncoding.EncodeToString([]byte(cleaned))
	sig := rs.computeMAC(encoded)
	return "/api/host/redirect?u=" + url.QueryEscape(encoded) + "&sig=" + sig
}

// VerifyQuery 校验 /api/host/redirect 查询参数并还原合法的外部目标链接
func (rs *RedirectSigner) VerifyQuery(encoded, sig string) (string, bool) {
	if rs == nil || encoded == "" || sig == "" {
		return "", false
	}
	expected := rs.computeMAC(encoded)
	if subtle.ConstantTimeCompare([]byte(sig), []byte(expected)) != 1 {
		return "", false
	}
	rawBytes, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return "", false
	}
	return SanitizeExternalURL(string(rawBytes))
}

func (rs *RedirectSigner) computeMAC(encoded string) string {
	mac := hmac.New(sha256.New, rs.secret)
	_, _ = mac.Write([]byte("maillite-host-redirect-v1:"))
	_, _ = mac.Write([]byte(encoded))
	return hex.EncodeToString(mac.Sum(nil))
}

// SanitizeExternalURL 严格校验外链协议白名单（仅允许 http / https / mailto），拒绝控制字符与 javascript:/file:/data: 等危险协议，
// 并将可能引发外部协议处理器引号逃逸的特殊字符统一转为百分号编码。
func SanitizeExternalURL(raw string) (string, bool) {
	for _, r := range raw {
		if r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f) {
			return "", false
		}
	}
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > 8192 {
		return "", false
	}
	u, err := url.Parse(s)
	if err != nil {
		return "", false
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
		if strings.TrimSpace(u.Host) == "" {
			return "", false
		}
		return externalURLSafeReplacer.Replace(u.String()), true
	case "mailto":
		if strings.TrimSpace(u.Opaque) == "" && strings.TrimSpace(u.Path) == "" {
			return "", false
		}
		return externalURLSafeReplacer.Replace(u.String()), true
	default:
		return "", false
	}
}

// RewriteExternalLinksForHostRedirect 使用 HTML AST 将邮件正文中的外部 <a href> 改写为同源 HMAC 签名跳转器，
// 在不放松任何 iframe sandbox 零脚本隔离的前提下，使三端 WebView 点击外链均稳定拉起系统默认浏览器。
func RewriteExternalLinksForHostRedirect(rawHTML string, signFn func(rawURL string) string) string {
	if strings.TrimSpace(rawHTML) == "" || signFn == nil {
		return rawHTML
	}
	doc, err := html.Parse(strings.NewReader(rawHTML))
	if err != nil {
		return rawHTML
	}
	changed := false
	var walk func(n *html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			tag := strings.ToLower(n.Data)
			if tag == "base" {
				// 桌面沙箱模式下移除 <base target="_blank">，避免浏览器弹出空白新子窗；点击由当前 iframe 发往 /api/host/redirect 返回 204 原地不动
				for i := len(n.Attr) - 1; i >= 0; i-- {
					if strings.EqualFold(n.Attr[i].Key, "target") {
						n.Attr = append(n.Attr[:i], n.Attr[i+1:]...)
						changed = true
					}
				}
			} else if tag == "a" {
				hrefIdx := -1
				targetIdx := -1
				for i, attr := range n.Attr {
					switch strings.ToLower(attr.Key) {
					case "href":
						hrefIdx = i
					case "target":
						targetIdx = i
					}
				}
				if hrefIdx >= 0 {
					if signed := signFn(n.Attr[hrefIdx].Val); signed != "" {
						n.Attr[hrefIdx].Val = signed
						if targetIdx >= 0 {
							n.Attr[targetIdx].Val = "_self"
						} else {
							n.Attr = append(n.Attr, html.Attribute{Key: "target", Val: "_self"})
						}
						changed = true
					}
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	if !changed {
		return rawHTML
	}
	var buf bytes.Buffer
	if err := html.Render(&buf, doc); err != nil {
		return rawHTML
	}
	return buf.String()
}

// IsStrictHostBridgeMutation 校验对 /api/host/* 发起的状态变更请求是否满足严格同源与 JSON Content-Type 约束：
// 1. 必须携带 application/json Content-Type（彻底阻断浏览器 mode:'no-cors' / 表单跨站简单请求盲打）；
// 2. 严禁 Origin: "null" 或跨源 Origin；
// 3. 严禁 Sec-Fetch-Site: cross-site / same-site / none（仅允许 same-origin，或未携带该头时具备同源 Origin）。
func IsStrictHostBridgeMutation(r *http.Request) bool {
	ct := strings.TrimSpace(r.Header.Get("Content-Type"))
	if ct == "" {
		return false
	}
	mediaType, _, err := mime.ParseMediaType(ct)
	if err != nil || !strings.EqualFold(mediaType, "application/json") {
		return false
	}

	origin := strings.TrimSpace(r.Header.Get("Origin"))
	hasValidSameOrigin := false
	if origin != "" {
		if strings.EqualFold(origin, "null") {
			return false
		}
		u, uErr := url.Parse(origin)
		if uErr != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return false
		}
		if !strings.EqualFold(u.Host, r.Host) {
			return false
		}
		hasValidSameOrigin = true
	}

	secSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")))
	if secSite != "" {
		return secSite == "same-origin"
	}
	return hasValidSameOrigin
}

// ServeHostBridgeRoutes 供 Server 与桌面端附着/远程薄反代共享同一套 /api/host/* 处理逻辑
func ServeHostBridgeRoutes(
	mux *http.ServeMux,
	bridge HostBridge,
	signer *RedirectSigner,
	fetchAttachment func(ctx context.Context, srcReq *http.Request, msgID, attID int64) (filename string, data []byte, err error),
) {
	guardLoopbackAndHost := func(w http.ResponseWriter, r *http.Request) bool {
		if !isLoopbackRequest(r) {
			writeError(w, http.StatusForbidden, "宿主控制接口仅允许本机回环访问")
			return false
		}
		if !isAllowedLoopbackHost(r.Host) {
			writeError(w, http.StatusForbidden, "非法 Host 请求头，拒绝回环访问")
			return false
		}
		return true
	}

	guardLoopback := func(w http.ResponseWriter, r *http.Request) bool {
		if !guardLoopbackAndHost(w, r) {
			return false
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			if !IsStrictHostBridgeMutation(r) {
				writeError(w, http.StatusForbidden, "拒绝跨站或非同源 JSON 宿主控制请求")
				return false
			}
		}
		if bridge == nil {
			writeError(w, http.StatusNotFound, "当前未运行在原生宿主模式下")
			return false
		}
		if dyn, ok := bridge.(*dynamicHostBridgeProxy); ok && dyn.active() == nil {
			writeError(w, http.StatusNotFound, "当前未运行在原生宿主模式下")
			return false
		}
		return true
	}

	isRemoteMode := func(ctx context.Context) bool {
		st, err := bridge.GetHostState(ctx)
		return err == nil && strings.EqualFold(strings.TrimSpace(st.Mode), "remote")
	}

	mux.HandleFunc("GET /api/host/state", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopbackAndHost(w, r) {
			return
		}
		if bridge == nil {
			writeJSON(w, http.StatusOK, HostState{IsHost: false, Platform: "web"})
			return
		}
		st, err := bridge.GetHostState(r.Context())
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, st)
	})

	mux.HandleFunc("GET /api/host/redirect", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		target, ok := signer.VerifyQuery(r.URL.Query().Get("u"), r.URL.Query().Get("sig"))
		if !ok {
			writeError(w, http.StatusForbidden, "外链跳转签名无效或协议受限")
			return
		}
		if err := bridge.OpenExternal(target); err != nil {
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("POST /api/host/open-external", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		var req struct {
			URL string `json:"url"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 32*1024)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "请求参数无效")
			return
		}
		target, ok := SanitizeExternalURL(req.URL)
		if !ok {
			writeError(w, http.StatusBadRequest, "仅支持打开 http/https/mailto 外部链接")
			return
		}
		if err := bridge.OpenExternal(target); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	mux.HandleFunc("POST /api/host/clipboard", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		var req struct {
			Text string `json:"text"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 256*1024)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "请求参数无效")
			return
		}
		if err := bridge.CopyText(req.Text); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	mux.HandleFunc("POST /api/host/save-attachment", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		var req struct {
			MessageID    int64  `json:"message_id"`
			AttachmentID int64  `json:"attachment_id"`
			RawEML       bool   `json:"raw_eml,omitempty"`
			Filename     string `json:"filename"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil || req.MessageID <= 0 || (!req.RawEML && req.AttachmentID <= 0) {
			writeError(w, http.StatusBadRequest, "无效的附件下载参数")
			return
		}
		if fetchAttachment == nil {
			writeError(w, http.StatusServiceUnavailable, "当前模式暂不支持附件拉取")
			return
		}
		targetAttID := req.AttachmentID
		if req.RawEML {
			targetAttID = 0
		}
		name, data, err := fetchAttachment(r.Context(), r, req.MessageID, targetAttID)
		if err != nil {
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		if strings.TrimSpace(req.Filename) != "" {
			name = strings.TrimSpace(req.Filename)
		}
		savedPath, cancelled, err := bridge.SaveAttachment(r.Context(), name, data)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"cancelled":  cancelled,
			"saved_path": savedPath,
		})
	})

	mux.HandleFunc("POST /api/host/save-file", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		var req struct {
			Filename string `json:"filename"`
			Content  string `json:"content"`
		}
		r.Body = http.MaxBytesReader(w, r.Body, 16<<20)
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "无效的文件保存参数")
			return
		}
		name := strings.TrimSpace(req.Filename)
		if name == "" || len(req.Content) == 0 {
			writeError(w, http.StatusBadRequest, "文件名与内容不能为空")
			return
		}
		savedPath, cancelled, err := bridge.SaveAttachment(r.Context(), name, []byte(req.Content))
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"cancelled":  cancelled,
			"saved_path": savedPath,
		})
	})

	mux.HandleFunc("POST /api/host/reveal-path", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		var req struct {
			Path string `json:"path"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil || strings.TrimSpace(req.Path) == "" {
			writeError(w, http.StatusBadRequest, "缺少文件路径")
			return
		}
		if err := bridge.RevealPath(strings.TrimSpace(req.Path)); err != nil {
			if errors.Is(err, ErrHostPermissionDenied) {
				writeError(w, http.StatusForbidden, err.Error())
				return
			}
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	mux.HandleFunc("PUT /api/host/prefs", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		var req HostPrefsUpdate
		if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "无效的偏好设置参数")
			return
		}
		if isRemoteMode(r.Context()) {
			curSt, _ := bridge.GetHostState(r.Context())
			curAuto := curSt.Autostart
			req.Autostart = &curAuto
		}
		st, err := bridge.UpdateHostPrefs(r.Context(), req)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, st)
	})

	mux.HandleFunc("POST /api/host/data-dir/pick", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		if isRemoteMode(r.Context()) {
			writeError(w, http.StatusForbidden, "远程连接模式下禁止通过网页端修改或迁移本机数据目录")
			return
		}
		st, cancelled, err := bridge.PickAndMigrateDataDir(WithHostHTTPInFlight(r.Context()))
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"cancelled": cancelled,
			"state":     st,
		})
	})

	mux.HandleFunc("POST /api/host/data-dir/open", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		if isRemoteMode(r.Context()) {
			writeError(w, http.StatusForbidden, "远程连接模式下禁止通过网页端打开本机数据目录")
			return
		}
		if err := bridge.OpenDataDir(); err != nil {
			if errors.Is(err, ErrHostPermissionDenied) {
				writeError(w, http.StatusForbidden, err.Error())
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	mux.HandleFunc("/api/host/data-dir/", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		if isRemoteMode(r.Context()) {
			writeError(w, http.StatusForbidden, "远程连接模式下已禁用本机数据目录管理端点")
			return
		}
		writeError(w, http.StatusNotFound, "API 路径不存在")
	})

	mux.HandleFunc("POST /api/host/connection", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		var req ConnectionSwitchReq
		if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "无效的连接模式参数")
			return
		}
		if isRemoteMode(r.Context()) && strings.ToLower(strings.TrimSpace(req.Mode)) != "local" {
			writeError(w, http.StatusForbidden, "远程连接模式下仅允许切回本机内置内核")
			return
		}
		st, err := bridge.SwitchConnectionMode(WithHostHTTPInFlight(r.Context()), req)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, st)
	})

	mux.HandleFunc("POST /api/host/test-notify", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		req := struct {
			Sound bool `json:"sound"`
		}{
			Sound: true,
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "请求参数无效")
			return
		}
		if err := bridge.SendTestNotification(r.Context(), req.Sound); err != nil {
			if errors.Is(err, ErrHostPermissionDenied) {
				writeJSON(w, http.StatusForbidden, map[string]any{
					"error":             err.Error(),
					"permission_denied": true,
				})
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	mux.HandleFunc("POST /api/host/notification-settings/open", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		if err := bridge.OpenNotificationSettings(); err != nil {
			if errors.Is(err, ErrHostPermissionDenied) {
				writeError(w, http.StatusForbidden, err.Error())
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})

	mux.HandleFunc("POST /api/host/takeover-cli-service", func(w http.ResponseWriter, r *http.Request) {
		if !guardLoopback(w, r) {
			return
		}
		if isRemoteMode(r.Context()) {
			writeError(w, http.StatusForbidden, "远程连接模式下禁止通过网页端停用或接管本机后台服务")
			return
		}
		st, err := bridge.TakeoverCLIService(WithHostHTTPInFlight(r.Context()))
		if err != nil {
			if errors.Is(err, ErrHostPermissionDenied) {
				writeError(w, http.StatusForbidden, err.Error())
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, st)
	})
}

func (s *Server) fetchAttachmentBytes(ctx context.Context, _ *http.Request, msgID, attID int64) (string, []byte, error) {
	if attID == 0 {
		return s.buildMessageEMLBytes(ctx, msgID)
	}
	if s.store == nil || s.manager == nil {
		return "", nil, errors.New("服务存储或同步引擎未就绪")
	}
	att, err := s.store.GetAttachment(msgID, attID)
	if err != nil {
		return "", nil, err
	}
	localPath, err := s.manager.FetchAttachmentOnDemand(ctx, att)
	if err != nil {
		return "", nil, err
	}
	data, err := os.ReadFile(localPath)
	if err != nil {
		return "", nil, err
	}
	name := strings.TrimSpace(att.Filename)
	if name == "" {
		name = "attachment.bin"
	}
	return name, data, nil
}

// dynamicHostBridgeProxy 使 Server.SetHostBridge 可在 server.New 之后任意时刻注入并即时生效
type dynamicHostBridgeProxy struct {
	srv *Server
}

func (d *dynamicHostBridgeProxy) active() HostBridge {
	if d == nil || d.srv == nil {
		return nil
	}
	return d.srv.HostBridge()
}

func (d *dynamicHostBridgeProxy) GetHostState(ctx context.Context) (HostState, error) {
	b := d.active()
	if b == nil {
		return HostState{IsHost: false, Platform: "web"}, nil
	}
	return b.GetHostState(ctx)
}

func (d *dynamicHostBridgeProxy) OpenExternal(rawURL string) error {
	b := d.active()
	if b == nil {
		return errors.New("当前未运行在原生宿主模式下")
	}
	return b.OpenExternal(rawURL)
}

func (d *dynamicHostBridgeProxy) CopyText(text string) error {
	b := d.active()
	if b == nil {
		return errors.New("当前未运行在原生宿主模式下")
	}
	return b.CopyText(text)
}

func (d *dynamicHostBridgeProxy) SaveAttachment(ctx context.Context, filename string, data []byte) (string, bool, error) {
	b := d.active()
	if b == nil {
		return "", false, errors.New("当前未运行在原生宿主模式下")
	}
	return b.SaveAttachment(ctx, filename, data)
}

func (d *dynamicHostBridgeProxy) RevealPath(path string) error {
	b := d.active()
	if b == nil {
		return errors.New("当前未运行在原生宿主模式下")
	}
	return b.RevealPath(path)
}

func (d *dynamicHostBridgeProxy) UpdateHostPrefs(ctx context.Context, req HostPrefsUpdate) (HostState, error) {
	b := d.active()
	if b == nil {
		return HostState{}, errors.New("当前未运行在原生宿主模式下")
	}
	return b.UpdateHostPrefs(ctx, req)
}

func (d *dynamicHostBridgeProxy) PickAndMigrateDataDir(ctx context.Context) (HostState, bool, error) {
	b := d.active()
	if b == nil {
		return HostState{}, false, errors.New("当前未运行在原生宿主模式下")
	}
	return b.PickAndMigrateDataDir(ctx)
}

func (d *dynamicHostBridgeProxy) OpenDataDir() error {
	b := d.active()
	if b == nil {
		return errors.New("当前未运行在原生宿主模式下")
	}
	return b.OpenDataDir()
}

func (d *dynamicHostBridgeProxy) SwitchConnectionMode(ctx context.Context, req ConnectionSwitchReq) (HostState, error) {
	b := d.active()
	if b == nil {
		return HostState{}, errors.New("当前未运行在原生宿主模式下")
	}
	return b.SwitchConnectionMode(ctx, req)
}

func (d *dynamicHostBridgeProxy) DispatchDesktopNotify(payload notify.DesktopNotifyPayload) {
	if b := d.active(); b != nil {
		b.DispatchDesktopNotify(payload)
	}
}

func (d *dynamicHostBridgeProxy) SendTestNotification(ctx context.Context, sound bool) error {
	b := d.active()
	if b == nil {
		return errors.New("当前未运行在原生宿主模式下")
	}
	return b.SendTestNotification(ctx, sound)
}

func (d *dynamicHostBridgeProxy) OpenNotificationSettings() error {
	b := d.active()
	if b == nil {
		return errors.New("当前未运行在原生宿主模式下")
	}
	return b.OpenNotificationSettings()
}

func (d *dynamicHostBridgeProxy) TakeoverCLIService(ctx context.Context) (HostState, error) {
	b := d.active()
	if b == nil {
		return HostState{}, errors.New("当前未运行在原生宿主模式下")
	}
	return b.TakeoverCLIService(ctx)
}
