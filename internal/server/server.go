package server

import (
	"compress/gzip"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/sync/semaphore"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/store"
	"mailbox-hub/internal/updater"
)

type failRecord struct {
	count           int
	lastAttemptHash string
	lockedUntil     time.Time
	updatedAt       time.Time
}

// Server 承载本地 RESTful API、SSE 推送流与嵌入式前端单页应用
type Server struct {
	cfg      *config.Config
	store    *store.Store
	manager  *mail.Manager
	hub      *notify.Hub
	tgPoller *notify.TGBotPoller
	mux      *http.ServeMux

	authMu    sync.Mutex
	authFails map[string]*failRecord

	pairMu      sync.Mutex
	pairTickets map[string]pairTicket

	updating          atomic.Bool
	restartFn         func()
	updateProgressMu    sync.RWMutex
	updateProgress      updater.UpdateProgress
	updateTaskCancel    context.CancelFunc
	updateTaskToken     uint64
	updateTaskCancelReq bool
	autoUpdateMu      sync.Mutex
	autoUpdateCancel  context.CancelFunc
	autoUpdateStopped bool
	hostBridgeMu      sync.RWMutex
	hostBridge        HostBridge
	redirectSigner    *RedirectSigner

	otpAuditMu   sync.Mutex
	otpAuditLogs []OTPAuditEntry

	botPollMu        sync.Mutex
	botActivePolls   map[int64]int
	lastBotSyncAllNs atomic.Int64

	ephemeralSem *semaphore.Weighted

	shareLimitMu  sync.Mutex
	shareLimiters map[string]*shareIPBucket
	sharePollSem  *semaphore.Weighted

	cfInboundRateMu sync.Mutex
	cfInboundRates  map[string]*cfInboundRateBucket

	sseWatchMu       sync.Mutex
	sseClientCount   int
	sseWatchActive   bool
	sseWatchWake     chan struct{}
	sseWatchStop     chan struct{}
	sseWatchDone     chan struct{}
	sseWatchTickHook func()
}

// New 创建并注册全部 HTTP 路由
func New(cfg *config.Config, st *store.Store, mgr *mail.Manager, hub *notify.Hub) *Server {
	s := &Server{
		cfg:            cfg,
		store:          st,
		manager:        mgr,
		hub:            hub,
		mux:            http.NewServeMux(),
		authFails:      make(map[string]*failRecord),
		pairTickets:    make(map[string]pairTicket),
		redirectSigner: NewRedirectSigner(),
		botActivePolls: make(map[int64]int),
		ephemeralSem:   semaphore.NewWeighted(1),
	}
	if cfg != nil {
		var iconBytes []byte
		if distFS, err := distSubFS(); err == nil {
			iconBytes, _ = fs.ReadFile(distFS, "icon-512.png")
		}
		notify.ConfigureLocalServer(cfg.Port, iconBytes)
	}
	if st != nil && hub != nil {
		if maxID, err := st.MaxMessageID(); err == nil {
			hub.SeedMaxMessageID(maxID)
		}
	}
	s.registerRoutes()
	s.initShareGate()
	s.registerShareRoutes()
	return s
}

// SetHostBridge 注入原生桌面或移动端宿主桥接实现（不注入时所有 /api/host/* 自动以普通 Web 态降级）
func (s *Server) SetHostBridge(bridge HostBridge) {
	s.hostBridgeMu.Lock()
	s.hostBridge = bridge
	s.hostBridgeMu.Unlock()
}

// HostBridge 并发安全地读取当前注入的原生宿主桥接实例
func (s *Server) HostBridge() HostBridge {
	if s == nil {
		return nil
	}
	s.hostBridgeMu.RLock()
	b := s.hostBridge
	s.hostBridgeMu.RUnlock()
	return b
}

// RedirectSigner 返回当前 Server 使用的沙箱外链签名器
func (s *Server) RedirectSigner() *RedirectSigner {
	return s.redirectSigner
}

// SetTGBotPoller 注入 Telegram Bot 指令轮询守护器，支持配置变更热重载
func (s *Server) SetTGBotPoller(p *notify.TGBotPoller) {
	s.tgPoller = p
}

// SetRestartTrigger 注入自更新完成后的优雅热重启触发回调
func (s *Server) SetRestartTrigger(fn func()) {
	s.restartFn = fn
}

// NewEmbeddedFrontendHandler 返回承载当前二进制内嵌前端静态资源与 SPA 路由回退的 http.Handler；
// 若当前二进制未嵌入已构建的前端产物（例如裸 go test 且无 dist/index.html），返回 nil。
func NewEmbeddedFrontendHandler() http.Handler {
	distFS, err := distSubFS()
	if err != nil {
		return nil
	}
	info, statErr := fs.Stat(distFS, "index.html")
	if statErr != nil || info.IsDir() {
		return nil
	}
	return newStaticFrontendHandler(distFS, true)
}

func newStaticFrontendHandler(distFS fs.FS, hasIndex bool) http.Handler {
	var fileServer http.Handler
	if distFS != nil {
		fileServer = http.FileServer(http.FS(distFS))
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeError(w, http.StatusNotFound, "API 路径不存在")
			return
		}
		cleanPath := strings.TrimPrefix(r.URL.Path, "/")
		if cleanPath != "" {
			if distFS != nil && fileServer != nil {
				targetPath := resolvePublicAssetAlias(cleanPath)
				if info, statErr := fs.Stat(distFS, targetPath); statErr == nil && !info.IsDir() && !strings.HasPrefix(targetPath, ".") {
					if strings.HasPrefix(targetPath, "assets/") {
						w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
					} else if targetPath == "index.html" {
						// 入口 HTML 用 no-store：no-cache 仍允许 WebKit 把整页放进后退/前进页面缓存，
						// 关闭前换空白页时旧 DOM 会被它钉在 WebContent 里不放。
						w.Header().Set("Cache-Control", "no-store")
					} else if strings.HasSuffix(targetPath, ".webmanifest") || isPublicPWAAsset("/"+cleanPath) {
						w.Header().Set("Cache-Control", "no-cache, must-revalidate")
					}
					if targetPath != cleanPath {
						r2 := r.Clone(r.Context())
						r2.URL.Path = "/" + targetPath
						r2.URL.RawPath = ""
						fileServer.ServeHTTP(w, r2)
					} else {
						fileServer.ServeHTTP(w, r)
					}
					return
				}
				if strings.HasPrefix(targetPath, "assets/") && !strings.HasSuffix(targetPath, ".gz") {
					if servePrecompressedAsset(w, r, distFS, targetPath) {
						return
					}
				}
			}
			if isPublicPWAAsset(r.URL.Path) || strings.HasPrefix(cleanPath, "assets/") {
				http.NotFound(w, r)
				return
			}
		}
		if !hasIndex || fileServer == nil {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache, must-revalidate")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("<!doctype html><html><head><meta charset=\"utf-8\"><title>MailLite</title></head><body><p>Frontend bundle not built yet. Run <code>make build</code> first.</p></body></html>"))
			return
		}
		// SPA 前端路由（如 / 与 /tg）回退至 index.html：no-store 同时禁止强缓存与页面缓存（bfcache）保留旧 DOM
		w.Header().Set("Cache-Control", "no-store")
		r2 := r.Clone(r.Context())
		r2.URL.Path = "/"
		r2.URL.RawPath = ""
		fileServer.ServeHTTP(w, r2)
	})
}

func servePrecompressedAsset(w http.ResponseWriter, r *http.Request, distFS fs.FS, targetPath string) bool {
	gzPath := targetPath + ".gz"
	gzInfo, err := fs.Stat(distFS, gzPath)
	if err != nil || gzInfo.IsDir() {
		return false
	}
	f, err := distFS.Open(gzPath)
	if err != nil {
		return false
	}
	defer f.Close()

	ext := strings.ToLower(filepath.Ext(targetPath))
	contentType := mime.TypeByExtension(ext)
	switch ext {
	case ".js", ".mjs":
		contentType = "text/javascript; charset=utf-8"
	case ".css":
		contentType = "text/css; charset=utf-8"
	}
	if contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("Vary", "Accept-Encoding")

	if requestAcceptsGzip(r) {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Length", strconv.FormatInt(gzInfo.Size(), 10))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = io.Copy(w, f)
		}
		return true
	}

	zr, err := gzip.NewReader(f)
	if err != nil {
		return false
	}
	defer zr.Close()
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, zr)
	}
	return true
}

// requestAcceptsGzip 按 RFC 9110 解析 Accept-Encoding 的 q 权重：gzip;q=0.8 应视为接受，
// 只有显式 q=0（或通配符 *;q=0 且无 gzip 声明）才拒绝压缩
func requestAcceptsGzip(r *http.Request) bool {
	gzipQ := -1.0
	wildcardQ := -1.0
	for _, hdr := range r.Header.Values("Accept-Encoding") {
		for _, part := range strings.Split(hdr, ",") {
			token := strings.TrimSpace(part)
			if token == "" {
				continue
			}
			segments := strings.Split(token, ";")
			coding := strings.ToLower(strings.TrimSpace(segments[0]))
			q := 1.0
			for _, seg := range segments[1:] {
				kv := strings.SplitN(strings.TrimSpace(seg), "=", 2)
				if len(kv) != 2 || !strings.EqualFold(strings.TrimSpace(kv[0]), "q") {
					continue
				}
				if parsed, err := strconv.ParseFloat(strings.TrimSpace(kv[1]), 64); err == nil {
					q = parsed
				}
			}
			if q < 0 {
				q = 0
			}
			if q > 1 {
				q = 1
			}
			switch coding {
			case "gzip", "x-gzip":
				if q > gzipQ {
					gzipQ = q
				}
			case "*":
				if q > wildcardQ {
					wildcardQ = q
				}
			}
		}
	}
	if gzipQ >= 0 {
		return gzipQ > 0
	}
	return wildcardQ > 0
}

func isPublicPWAAsset(path string) bool {
	switch path {
	case "/manifest.webmanifest",
		"/favicon.ico",
		"/apple-touch-icon.png",
		"/apple-touch-icon-precomposed.png",
		"/icon.svg",
		"/icon-180.png",
		"/icon-192.png",
		"/icon-512.png",
		"/tg-manifest.webmanifest",
		"/tg-icon.svg",
		"/tg-icon-180.png",
		"/tg-icon-192.png",
		"/tg-icon-512.png":
		return true
	default:
		return false
	}
}

// resolvePublicAssetAlias 将历史 /tg-icon* 及浏览器默认探测的 /favicon.ico、/apple-touch-icon* 统一映射至本项目 MailLite 图标
func resolvePublicAssetAlias(cleanPath string) string {
	switch cleanPath {
	case "tg-icon.svg":
		return "icon.svg"
	case "tg-icon-180.png", "apple-touch-icon.png", "apple-touch-icon-precomposed.png":
		return "icon-180.png"
	case "tg-icon-192.png", "favicon.ico":
		return "icon-192.png"
	case "tg-icon-512.png":
		return "icon-512.png"
	default:
		return cleanPath
	}
}

// Handler 返回带安全响应头及局域网/公网云端访问守卫的顶层 http.Handler
func (s *Server) Handler() http.Handler {
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")

		// 放行纯静态公开 PWA 清单与图标（含 HEAD 预检），避免 iOS/Android 添加到主屏幕无 Cookie 抓取图标失败
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) && isPublicPWAAsset(r.URL.Path) {
			s.mux.ServeHTTP(w, r)
			return
		}

		// 免密只读临时分享单页与公开只读 Feed 走独立 Bearer 令牌校验，豁免主站 RequireAuth / AllowLAN / AccessPIN
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) &&
			(r.URL.Path == "/s" || strings.HasPrefix(r.URL.Path, "/s/") || r.URL.Path == "/api/share/v1/feed") {
			s.mux.ServeHTTP(w, r)
			return
		}

		// 日历订阅公开 .ics 订阅地址仅接受 GET/HEAD，由 handlePublicCalendarICS 独立常数时间校验令牌
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) &&
			strings.HasPrefix(r.URL.Path, "/cal/") && strings.HasSuffix(r.URL.Path, ".ics") {
			s.mux.ServeHTTP(w, r)
			return
		}

		// 沙箱 iframe（opaque origin 无 Cookie）内的短期 HMAC 签名图片代理由 handleProxyImage 独立验签与校验过期（仅 Full 完整版）
		if !config.IsLite && r.Method == http.MethodGet &&
			strings.HasPrefix(r.URL.Path, "/api/messages/") && strings.HasSuffix(r.URL.Path, "/proxy-image") {
			q := r.URL.Query()
			if q.Get("u") != "" && q.Get("exp") != "" && q.Get("sig") != "" {
				s.mux.ServeHTTP(w, r)
				return
			}
		}

		// 外部自动化接码只读接口与零正文子 Bot 隔离舱接口先过统一网络守卫，再走独立请求头令牌校验
		if isTokenAPIPath(r.URL.Path) {
			if !s.allowTokenAPIRequest(w, r) {
				return
			}
			s.mux.ServeHTTP(w, r)
			return
		}

		// 跨站请求伪造 (CSRF) 防护：拦截浏览器跨站发起的状态修改请求
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			if !isSameOriginMutation(r) {
				writeError(w, http.StatusForbidden, "拒绝跨站状态变更请求")
				return
			}
		}
		if s.cfg.RequireAuth {
			isLocalNotifyOpen := r.Method == http.MethodGet && r.URL.Path == "/api/notify/open" && isLoopbackRequest(r) && notify.VerifyLocalNotifyOpenToken(r.URL.Query().Get("token"))
			if r.URL.Path != "/api/health" && r.URL.Path != "/api/lan-auth" && r.URL.Path != "/api/pairing/claim" && !isLocalNotifyOpen {
				if s.isForwardAuthAuthenticated(r) {
					s.mux.ServeHTTP(w, r)
					return
				}
				cfg, err := s.store.GetSettings()
				if err != nil {
					writeError(w, http.StatusServiceUnavailable, "读取安全配置失败，拒绝访问")
					return
				}
				pin := strings.TrimSpace(cfg.AccessPIN)
				hasCookie := s.hasValidAuthCookie(r, cfg)
				// 纯 SSO 无 PIN 模式下允许通过手机配对票据认领后签发的有效会话 Cookie 正常访问，不再一律 503
				if pin == "" && !hasCookie {
					writeError(w, http.StatusServiceUnavailable, "云端模式尚未初始化访问口令，拒绝访问")
					return
				}
				if !hasCookie {
					if strings.HasPrefix(r.URL.Path, "/api/") {
						writeError(w, http.StatusUnauthorized, "未登录或口令已失效")
						return
					}
					if strings.HasPrefix(r.URL.Path, "/assets/") {
						w.Header().Set("Cache-Control", "no-store")
						http.Error(w, "Unauthorized", http.StatusUnauthorized)
						return
					}
					servePINLoginPage(w, isTOTPRequired(cfg))
					return
				}
			}
			s.mux.ServeHTTP(w, r)
			return
		}

		if !isLoopbackRequest(r) {
			if r.URL.Path == "/api/health" {
				s.mux.ServeHTTP(w, r)
				return
			}
			if s.isForwardAuthAuthenticated(r) {
				s.mux.ServeHTTP(w, r)
				return
			}
			cfg, err := s.store.GetSettings()
			if err != nil {
				writeError(w, http.StatusServiceUnavailable, "读取安全配置失败，拒绝访问")
				return
			}
			if !cfg.AllowLAN {
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><link rel="icon" type="image/svg+xml" href="/icon.svg?v=3"><title>MailLite · LAN Access Disabled</title><style>body{margin:0;font-family:-apple-system,sans-serif;padding:48px 24px;text-align:center;background:#f8fafc;color:#334155}p{font-size:14px;color:#64748b}@media (prefers-color-scheme:dark){body{background:#020617;color:#e2e8f0}p{color:#94a3b8}}</style></head><body><h3 id="t">尚未开启手机端 / 局域网访问</h3><p id="d">请先在电脑端打开 MailLite「设置 → 手机与推送」，开启「允许手机端 / 局域网访问」开关。</p><script>(function(){var s=localStorage.getItem('mh_lang')||(navigator.language||'').toLowerCase();if(s==='en'||(s!=='zh'&&!s.startsWith('zh'))){document.getElementById('t').textContent='Mobile / LAN Access Disabled';document.getElementById('d').textContent='Open MailLite on your desktop → Settings → Mobile & Push, then enable "Allow Mobile / LAN Access".';}})();</script></body></html>`))
				return
			}
			pin := strings.TrimSpace(cfg.AccessPIN)
			// 来自 Tailscale 云端反代网关或携带反代头的外部请求，强制要求必须配置非空口令，杜绝免密裸奔
			if pin == "" && (isTailscalePeer(r) || hasProxyForwardHeaders(r)) {
				writeError(w, http.StatusServiceUnavailable, "远程反代访问要求必须在管理端设置访问保护口令")
				return
			}
			totpReq := isTOTPRequired(cfg)
			if (pin != "" || totpReq) && r.URL.Path != "/api/lan-auth" && r.URL.Path != "/api/pairing/claim" {
				if !s.hasValidAuthCookie(r, cfg) {
					if strings.HasPrefix(r.URL.Path, "/api/") {
						writeError(w, http.StatusUnauthorized, "需要输入访问口令")
						return
					}
					if strings.HasPrefix(r.URL.Path, "/assets/") {
						w.Header().Set("Cache-Control", "no-store")
						http.Error(w, "Unauthorized", http.StatusUnauthorized)
						return
					}
					servePINLoginPage(w, totpReq)
					return
				}
			}
		} else if !isAllowedLoopbackHost(r.Host) && !s.isForwardAuthAuthenticated(r) {
			// DNS Rebinding 防护：本机回环免密通道仅放行 localhost / 127.0.0.1 / [::1] 主机头（显式配置的同机反代 ForwardAuth 除外）
			writeError(w, http.StatusForbidden, "非法 Host 请求头，拒绝回环免密访问")
			return
		}

		s.mux.ServeHTTP(w, r)
	})
	return obs.Middleware(obs.HTTPOptions{
		PatternLookup: func(r *http.Request) string {
			_, pattern := s.mux.Handler(r)
			return pattern
		},
	}, inner)
}

func (s *Server) hasValidAuthCookie(r *http.Request, cfg store.SystemSettings) bool {
	expected := s.computeAuthCookieToken(cfg)
	cookie, err := r.Cookie("mh_lan_auth")
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(expected)) == 1
}

func isTokenAPIPath(path string) bool {
	return strings.HasPrefix(path, "/api/v1/") || strings.HasPrefix(path, "/api/bot/v1/")
}

// allowTokenAPIRequest 对 /api/v1/* 与 /api/bot/v1/* 执行唯一网络授权边界：
// 仅允许直连回环（合法 Host）或 AllowLAN=true 的非回环直连；反代转发头与 Tailscale 对端一律 403。
func (s *Server) allowTokenAPIRequest(w http.ResponseWriter, r *http.Request) bool {
	if hasProxyForwardHeaders(r) || isTailscalePeer(r) {
		writeError(w, http.StatusForbidden, "令牌 API 仅允许直连访问，禁止经由反向代理或 Tailscale 网关")
		return false
	}
	if isLoopbackRequest(r) {
		if !isAllowedLoopbackHost(r.Host) {
			writeError(w, http.StatusForbidden, "非法 Host 请求头，拒绝访问令牌 API")
			return false
		}
		return true
	}
	if s.store == nil {
		writeError(w, http.StatusForbidden, "当前网络不允许访问令牌 API")
		return false
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "读取安全配置失败，拒绝访问")
		return false
	}
	if !cfg.AllowLAN {
		writeError(w, http.StatusForbidden, "当前网络不允许访问令牌 API，请先在管理端开启允许局域网访问")
		return false
	}
	return true
}

var cloudflareEdgeNets = mustParseCIDRs([]string{
	// Cloudflare IPv4 边缘网段 (https://www.cloudflare.com/ips-v4)
	"173.245.48.0/20",
	"103.21.244.0/22",
	"103.22.200.0/22",
	"103.31.4.0/22",
	"141.101.64.0/18",
	"108.162.192.0/18",
	"190.93.240.0/20",
	"188.114.96.0/20",
	"197.234.240.0/22",
	"198.41.128.0/17",
	"162.158.0.0/15",
	"104.16.0.0/13",
	"104.24.0.0/14",
	"172.64.0.0/13",
	"131.0.72.0/22",
	// Cloudflare IPv6 边缘网段 (https://www.cloudflare.com/ips-v6)
	"2400:cb00::/32",
	"2606:4700::/32",
	"2803:f800::/32",
	"2405:b500::/32",
	"2405:8100::/32",
	"2a06:98c0::/29",
	"2c0f:f248::/32",
})

var tailscaleIPv6Nets = mustParseCIDRs([]string{
	// Tailscale 默认 IPv6 ULA 前缀
	"fd7a:115c:a1e0::/48",
})

func mustParseCIDRs(cidrs []string) []*net.IPNet {
	out := make([]*net.IPNet, 0, len(cidrs))
	for _, raw := range cidrs {
		if _, network, err := net.ParseCIDR(raw); err == nil && network != nil {
			out = append(out, network)
		}
	}
	return out
}

func isCloudflareEdgeIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	for _, network := range cloudflareEdgeNets {
		if network.Contains(ip) {
			return true
		}
	}
	return false
}

func (s *Server) clientIP(r *http.Request) string {
	peerIP := parseRemoteIP(r.RemoteAddr)
	if s.canTrustProxyPeer(peerIP) {
		if forwarded := extractForwardedClientIP(r); forwarded != nil {
			return forwarded.String()
		}
	}
	if peerIP != nil {
		return peerIP.String()
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (s *Server) canTrustProxyPeer(peerIP net.IP) bool {
	if !isTrustedProxyIP(peerIP) {
		return false
	}
	if peerIP.IsLoopback() {
		return true
	}
	if strings.TrimSpace(os.Getenv("MAILBOX_TRUSTED_PROXIES")) != "" {
		return matchesEnvTrustedProxy(peerIP)
	}
	return s.cfg.RequireAuth
}

func matchesEnvTrustedProxy(ip net.IP) bool {
	raw := strings.TrimSpace(os.Getenv("MAILBOX_TRUSTED_PROXIES"))
	if raw == "" || ip == nil {
		return false
	}
	for _, token := range strings.Split(raw, ",") {
		item := strings.TrimSpace(token)
		if item == "" {
			continue
		}
		if strings.Contains(item, "/") {
			if _, network, err := net.ParseCIDR(item); err == nil && network != nil && network.Contains(ip) {
				return true
			}
			continue
		}
		if target := net.ParseIP(item); target != nil && target.Equal(ip) {
			return true
		}
	}
	return false
}

func extractForwardedClientIP(r *http.Request) net.IP {
	cfIP := parseHeaderIP(r.Header.Get("CF-Connecting-IP"))
	xrip := parseHeaderIP(r.Header.Get("X-Real-IP"))
	xffValues := r.Header.Values("X-Forwarded-For")
	xffExt, xffFallback := parseRightmostXFF(xffValues)
	hasXFF := xffExt != nil || xffFallback != nil

	// 优先采用由反代在最右侧追加的可信 X-Forwarded-For 外部跳点，防止在 cloudflared/Caddy/Traefik（默认不覆盖客户端 X-Real-IP）下伪造 X-Real-IP 绕过限流
	var directExt net.IP
	if xffExt != nil {
		directExt = xffExt
	} else if !hasXFF && xrip != nil && !isTrustedProxyIP(xrip) {
		directExt = xrip
	}

	if cfIP != nil {
		// 仅当无其他非 CF 外部公网跳点（如 cloudflared 直连/内网二次反代），或上游确系 Cloudflare 边缘节点时采信 CF-Connecting-IP
		if directExt == nil || directExt.Equal(cfIP) || isCloudflareEdgeIP(directExt) {
			return cfIP
		}
		return directExt
	}
	if directExt != nil {
		return directExt
	}
	if !hasXFF && xrip != nil {
		return xrip
	}
	return xffFallback
}

func parseRightmostXFF(values []string) (externalIP net.IP, fallbackIP net.IP) {
	for i := len(values) - 1; i >= 0; i-- {
		parts := strings.Split(values[i], ",")
		for j := len(parts) - 1; j >= 0; j-- {
			ip := parseHeaderIP(parts[j])
			if ip == nil {
				continue
			}
			if fallbackIP == nil {
				fallbackIP = ip
			}
			if !isTrustedProxyIP(ip) {
				return ip, fallbackIP
			}
		}
	}
	return nil, fallbackIP
}

func parseHeaderIP(raw string) net.IP {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	if ip := net.ParseIP(strings.Trim(s, "[]")); ip != nil {
		return ip
	}
	if host, _, err := net.SplitHostPort(s); err == nil {
		return net.ParseIP(strings.Trim(host, "[]"))
	}
	return nil
}

func parseRemoteIP(remoteAddr string) net.IP {
	return parseHeaderIP(remoteAddr)
}

func isTailscaleIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	ip4 := ip.To4()
	// Tailscale WireGuard CGNAT 专用内网段 100.64.0.0/10
	if ip4 != nil && ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127 {
		return true
	}
	for _, network := range tailscaleIPv6Nets {
		if network.Contains(ip) {
			return true
		}
	}
	return false
}

func isTailscalePeer(r *http.Request) bool {
	return isTailscaleIP(parseRemoteIP(r.RemoteAddr))
}

func isTrustedProxyIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || isTailscaleIP(ip)
}

func isTrustedProxyPeer(r *http.Request) bool {
	return isTrustedProxyIP(parseRemoteIP(r.RemoteAddr))
}

func hasProxyForwardHeaders(r *http.Request) bool {
	for _, h := range []string{
		"CF-Connecting-IP",
		"X-Real-IP",
		"X-Forwarded-For",
		"X-Forwarded-Proto",
		"X-Forwarded-Host",
		"Forwarded",
	} {
		if strings.TrimSpace(r.Header.Get(h)) != "" {
			return true
		}
	}
	return false
}

func isForwardedHTTPS(r *http.Request) bool {
	if r.TLS != nil || strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https") {
		return true
	}
	if cfVisitor := strings.ToLower(r.Header.Get("Cf-Visitor")); strings.Contains(cfVisitor, `"https"`) {
		return true
	}
	return false
}

func extractHostname(hostport string) string {
	h := strings.TrimSpace(hostport)
	if h == "" {
		return ""
	}
	if host, port, err := net.SplitHostPort(h); err == nil {
		p, pErr := strconv.Atoi(port)
		if pErr != nil || p < 1 || p > 65535 {
			return ""
		}
		return strings.ToLower(strings.Trim(host, "[]"))
	}
	if strings.HasPrefix(h, "[") && strings.HasSuffix(h, "]") {
		inner := h[1 : len(h)-1]
		if strings.EqualFold(inner, "::1") {
			return "::1"
		}
		return ""
	}
	if strings.Contains(h, ":") {
		return ""
	}
	return strings.ToLower(h)
}

func isLoopbackHostname(h string) bool {
	switch h {
	case "127.0.0.1", "localhost", "::1":
		return true
	default:
		return false
	}
}

func isAllowedLoopbackHost(hostHeader string) bool {
	h := extractHostname(hostHeader)
	return h != "" && isLoopbackHostname(h)
}

// IsAllowedLoopbackHost 校验 HTTP Host 请求头是否严格属于 127.0.0.1 / localhost / [::1]（及其合法端口），防 DNS Rebinding
func IsAllowedLoopbackHost(hostHeader string) bool {
	return isAllowedLoopbackHost(hostHeader)
}

// IsLoopbackRequest 校验请求来源是否为本机回环地址且未携带任何反向代理转发头
func IsLoopbackRequest(r *http.Request) bool {
	return isLoopbackRequest(r)
}

func isSameOriginMutation(r *http.Request) bool {
	if secSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); secSite == "cross-site" {
		return false
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}

// isAdminAuthorizedRequest 判断请求是否来自本机回环或已通过访问口令/2FA 鉴权的管理会话（拦截 AllowLAN 免密访客及未携带有效会话 Cookie 的非本机请求）
func (s *Server) isAdminAuthorizedRequest(r *http.Request) bool {
	if s.isForwardAuthAuthenticated(r) {
		return true
	}
	if (s.cfg == nil || !s.cfg.RequireAuth) && isLoopbackRequest(r) {
		return r.Host == "" || isAllowedLoopbackHost(r.Host)
	}
	if s.store == nil {
		return false
	}
	cfg, err := s.store.GetSettings()
	if err != nil {
		return false
	}
	return (strings.TrimSpace(cfg.AccessPIN) != "" || isTOTPRequired(cfg)) && s.hasValidAuthCookie(r, cfg)
}

func (s *Server) checkAuthRateLimit(ip string) (bool, time.Duration) {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	rec, ok := s.authFails[ip]
	if !ok {
		return true, 0
	}
	now := time.Now()
	if now.Before(rec.lockedUntil) {
		return false, time.Until(rec.lockedUntil)
	}
	return true, 0
}

func (s *Server) recordAuthSuccess(ip string) {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	delete(s.authFails, ip)
}

// recordAuthFailure 记录一次鉴权失败；同一 IP 重复提交完全相同的错误口令（如手滑连点）不重复扣减次数
func (s *Server) recordAuthFailure(ip, attempt string) (locked bool, remaining int, wait time.Duration) {
	sum := sha256.Sum256([]byte(attempt))
	attemptHash := hex.EncodeToString(sum[:])

	s.authMu.Lock()
	defer s.authMu.Unlock()
	now := time.Now()
	rec, ok := s.authFails[ip]
	if !ok {
		if len(s.authFails) >= 4096 {
			var oldestKey string
			var oldestTime time.Time
			for k, v := range s.authFails {
				if now.After(v.lockedUntil) && now.Sub(v.updatedAt) > 15*time.Minute {
					delete(s.authFails, k)
					continue
				}
				if oldestKey == "" || v.updatedAt.Before(oldestTime) {
					oldestKey = k
					oldestTime = v.updatedAt
				}
			}
			if len(s.authFails) >= 4096 && oldestKey != "" {
				delete(s.authFails, oldestKey)
			}
		}
		rec = &failRecord{}
		s.authFails[ip] = rec
	}
	rec.updatedAt = now
	if now.Before(rec.lockedUntil) {
		return true, 0, time.Until(rec.lockedUntil)
	}
	if rec.lastAttemptHash == attemptHash && rec.count > 0 {
		return false, 5 - rec.count, 0
	}
	rec.lastAttemptHash = attemptHash
	rec.count++
	if rec.count >= 5 {
		rec.lockedUntil = now.Add(10 * time.Minute)
		rec.count = 0
		rec.lastAttemptHash = ""
		return true, 0, 10 * time.Minute
	}
	return false, 5 - rec.count, 0
}

// ClearAuthLocks 清空所有 IP 的登录冷却与失败计数，返回清除的记录条数
func (s *Server) ClearAuthLocks() int {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	n := len(s.authFails)
	s.authFails = make(map[string]*failRecord)
	return n
}

// LockedAuthIPCount 返回当前处于 10 分钟冷却期内的客户端 IP 数量
func (s *Server) LockedAuthIPCount() int {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	now := time.Now()
	locked := 0
	for _, rec := range s.authFails {
		if now.Before(rec.lockedUntil) {
			locked++
		}
	}
	return locked
}

func isLoopbackRequest(r *http.Request) bool {
	ip := parseRemoteIP(r.RemoteAddr)
	return ip != nil && ip.IsLoopback() && !hasProxyForwardHeaders(r)
}

func isTOTPRequired(cfg store.SystemSettings) bool {
	return !config.IsLite && cfg.TOTPEnabled && strings.TrimSpace(cfg.TOTPSecret) != ""
}

func (s *Server) computeAuthCookieToken(cfg store.SystemSettings) string {
	epoch := cfg.SessionEpoch
	if epoch <= 0 {
		epoch = 1
	}
	totpEnabled := isTOTPRequired(cfg)
	totpSecret := ""
	if totpEnabled {
		totpSecret = cfg.TOTPSecret
	}
	mac := hmac.New(sha256.New, s.store.DeriveSessionSecret())
	_, _ = fmt.Fprintf(mac, "v3|epoch=%d|pin=%s|totp=%t:%s", epoch, strings.TrimSpace(cfg.AccessPIN), totpEnabled, totpSecret)
	return hex.EncodeToString(mac.Sum(nil))
}

func servePINLoginPage(w http.ResponseWriter, totpEnabled bool) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	w.WriteHeader(http.StatusOK)

	totpInputHTML := ""
	subtitle := "请输入访问安全口令"
	hasTOTP := "false"
	if totpEnabled {
		subtitle = "请输入安全口令与 6 位动态验证码"
		hasTOTP = "true"
		totpInputHTML = `<input type="text" id="totp" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" placeholder="6 位动态验证码 (2FA)" required />`
	}

	page := `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#f8fafc">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0f172a">
<link rel="icon" type="image/svg+xml" href="/icon.svg?v=3">
<link rel="apple-touch-icon" sizes="180x180" href="/icon-180.png?v=3">
<title>MailLite · 访问验证</title>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:#f1f5f9; font-family:-apple-system,BlinkMacSystemFont,sans-serif; padding:20px; box-sizing:border-box; }
  .card { position:relative; width:100%; max-width:340px; background:#ffffff; border:1px solid #e2e8f0; border-radius:20px; padding:28px 24px; box-shadow:0 16px 36px rgba(15,23,42,.08); text-align:center; }
  .lang-btn { position:absolute; top:14px; right:14px; padding:4px 8px; font-size:11px; font-weight:600; color:#64748b; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; cursor:pointer; }
  .lang-btn:hover { color:#0f172a; border-color:#cbd5e1; }
  .logo { display:block; width:52px; height:52px; margin:0 auto 12px; border-radius:12px; box-shadow:0 8px 18px rgba(15,23,42,.18); }
  h2 { margin:0 0 6px; font-size:18px; color:#0f172a; }
  p { margin:0 0 20px; font-size:13px; color:#64748b; }
  .field { position:relative; margin-bottom:12px; }
  input { width:100%; box-sizing:border-box; padding:12px 46px 12px 14px; font-size:16px; background:#f8fafc; color:#0f172a; border:1px solid #cbd5e1; border-radius:12px; text-align:center; letter-spacing:2px; outline:none; margin-bottom:0; }
  #totp { padding:12px 14px; margin-bottom:12px; letter-spacing:4px; }
  input:focus { border-color:#2563eb; background:#ffffff; }
  .eye { position:absolute; right:10px; top:50%; transform:translateY(-50%); width:auto; margin:0; padding:4px 6px; font-size:12px; font-weight:500; color:#64748b; background:transparent; border:none; cursor:pointer; }
  .eye:hover { background:transparent; color:#0f172a; }
  button.submit { width:100%; padding:12px; font-size:14px; font-weight:600; color:#fff; background:#2563eb; border:none; border-radius:12px; cursor:pointer; margin-top:4px; }
  button.submit:hover { background:#3b82f6; }
  button.submit:disabled { opacity:.6; cursor:not-allowed; }
  .err { color:#e11d48; font-size:12px; margin-bottom:10px; display:none; line-height:1.5; }
  @media (prefers-color-scheme: dark) {
    body { background:#020617; }
    .card { background:#0f172a; border-color:#1e293b; box-shadow:0 20px 40px rgba(0,0,0,.45); }
    .lang-btn { background:#1e293b; border-color:#334155; color:#94a3b8; }
    .lang-btn:hover { color:#f8fafc; }
    h2 { color:#f8fafc; }
    p { color:#94a3b8; }
    input { background:#1e293b; color:#f8fafc; border-color:#334155; }
    input:focus { border-color:#3b82f6; background:#1e293b; }
    .eye { color:#94a3b8; }
    .eye:hover { color:#f8fafc; }
    .err { color:#fb7185; }
  }
</style>
</head>
<body>
  <form class="card" id="f">
    <button type="button" class="lang-btn" id="langBtn">EN</button>
    <img src="/icon.svg?v=3" alt="MailLite" class="logo" />
    <h2>MailLite</h2>
    <p id="sub">` + subtitle + `</p>
    <div class="err" id="err">验证失败，请重试</div>
    <div class="field">
      <input type="password" id="pin" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="输入访问口令" autofocus required />
      <button type="button" class="eye" id="togglePin" aria-label="显示或隐藏口令">显示</button>
    </div>
    ` + totpInputHTML + `
    <button type="submit" class="submit" id="btn">解锁进入收件箱（30天免登）</button>
  </form>
  <script>
    const hasTOTP = ` + hasTOTP + `;
    const pinEl = document.getElementById('pin');
    const totpEl = document.getElementById('totp');
    const toggleBtn = document.getElementById('togglePin');
    const langBtn = document.getElementById('langBtn');
    const subEl = document.getElementById('sub');
    const btnEl = document.getElementById('btn');
    let lang = (function() {
      const saved = localStorage.getItem('mh_lang');
      if (saved === 'en' || saved === 'zh') return saved;
      return ((navigator.language || '').toLowerCase().startsWith('zh')) ? 'zh' : 'en';
    })();
    function applyLang() {
      const en = lang === 'en';
      document.documentElement.lang = en ? 'en' : 'zh-CN';
      document.title = en ? 'MailLite · Sign In' : 'MailLite · 访问验证';
      langBtn.textContent = en ? '中文' : 'EN';
      subEl.textContent = en
        ? (hasTOTP ? 'Enter your access PIN and 6-digit 2FA code' : 'Enter your access PIN to continue')
        : (hasTOTP ? '请输入安全口令与 6 位动态验证码' : '请输入访问安全口令');
      pinEl.placeholder = en ? 'Access PIN' : '输入访问口令';
      if (totpEl) totpEl.placeholder = en ? '6-digit 2FA Code' : '6 位动态验证码 (2FA)';
      const hidden = pinEl.type === 'password';
      toggleBtn.textContent = en ? (hidden ? 'Show' : 'Hide') : (hidden ? '显示' : '隐藏');
      if (!btnEl.disabled) {
        btnEl.textContent = en ? 'Unlock Inbox (30-day session)' : '解锁进入收件箱（30天免登）';
      }
    }
    applyLang();
    langBtn.onclick = () => {
      lang = lang === 'en' ? 'zh' : 'en';
      try { localStorage.setItem('mh_lang', lang); } catch (e) {}
      applyLang();
    };
    toggleBtn.onclick = () => {
      const show = pinEl.type === 'password';
      pinEl.type = show ? 'text' : 'password';
      applyLang();
      pinEl.focus();
    };
    document.getElementById('f').onsubmit = async (e) => {
      e.preventDefault();
      if (btnEl.disabled) return;
      btnEl.disabled = true;
      btnEl.textContent = lang === 'en' ? 'Verifying...' : '正在验证...';
      try {
        const res = await fetch('/api/lan-auth', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            pin: pinEl.value,
            totp_code: totpEl ? totpEl.value : ''
          })
        });
        if (res.ok) {
          location.reload();
          return;
        }
        const d = await res.json().catch(() => ({}));
        const el = document.getElementById('err');
        el.textContent = d.error || (lang === 'en' ? 'Verification failed, please try again' : '验证失败，请重试');
        el.style.display = 'block';
      } finally {
        btnEl.disabled = false;
        applyLang();
      }
    };
  </script>
</body>
</html>`
	_, _ = w.Write([]byte(page))
}

func (s *Server) registerRoutes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("POST /api/lan-auth", s.handleLANAuth)
	s.mux.HandleFunc("GET /api/pairing/claim", s.handleClaimPairing)
	s.mux.HandleFunc("GET /api/events", s.handleSSE)
	s.mux.HandleFunc("GET /api/presets", s.handlePresets)
	s.mux.HandleFunc("GET /api/presets/resolve", s.handleResolvePreset)
	s.mux.HandleFunc("GET /api/overview", s.handleOverview)

	s.mux.HandleFunc("GET /api/settings", s.handleGetSettings)
	s.mux.HandleFunc("PUT /api/settings", s.handleUpdateSettings)
	s.mux.HandleFunc("POST /api/settings/unlock-auth", s.handleUnlockAuth)
	s.mux.HandleFunc("POST /api/settings/pairing", s.handleCreatePairing)
	s.mux.HandleFunc("POST /api/settings/revoke-sessions", s.handleRevokeSessions)
	s.mux.HandleFunc("POST /api/settings/api-token", s.handleGenerateAPIToken)
	s.mux.HandleFunc("POST /api/settings/cf-inbound/rotate-secret", s.handleCFInboundRotateSecret)
	s.mux.HandleFunc("POST /api/settings/cf-inbound/account", s.handleCFInboundBindAccount)
	s.mux.HandleFunc("POST /api/settings/calendar-feed/rotate", s.handleRotateCalendarFeedToken)
	if !config.IsLite {
		s.mux.HandleFunc("POST /api/settings/totp/setup", s.handleTOTPSetup)
		s.mux.HandleFunc("POST /api/settings/totp/enable", s.handleTOTPEnable)
		s.mux.HandleFunc("POST /api/settings/totp/disable", s.handleTOTPDisable)
	}
	s.mux.HandleFunc("GET /api/proxy/detect", s.handleDetectProxies)
	s.mux.HandleFunc("POST /api/notify/test", s.handleTestNotification)
	s.mux.HandleFunc("POST /api/notify/open-settings", s.handleOpenNotifySettings)
	s.mux.HandleFunc("GET /api/notify/open", s.handleNotifyOpen)
	s.mux.HandleFunc("GET /api/service/status", s.handleServiceStatus)
	s.mux.HandleFunc("POST /api/service/toggle", s.handleServiceToggle)
	s.mux.HandleFunc("GET /api/system/version", s.handleSystemVersion)
	s.mux.HandleFunc("GET /api/system/diagnostics/log", s.handleSystemDiagnosticsLog)
	s.mux.HandleFunc("POST /api/system/power-mode", s.handleSetPowerMode)
	s.mux.HandleFunc("GET /api/system/update/config", s.handleGetUpdateConfig)
	s.mux.HandleFunc("PUT /api/system/update/config", s.handleSaveUpdateConfig)
	s.mux.HandleFunc("POST /api/system/update/check", s.handleCheckUpdate)
	s.mux.HandleFunc("GET /api/system/update/progress", s.handleGetUpdateProgress)
	s.mux.HandleFunc("POST /api/system/update/stage", s.handleStageUpdate)
	s.mux.HandleFunc("POST /api/system/update/apply", s.handleApplyUpdate)
	s.mux.HandleFunc("POST /api/system/update/cancel", s.handleCancelUpdate)

	s.mux.HandleFunc("GET /api/accounts", s.handleListAccounts)
	s.mux.HandleFunc("POST /api/accounts", s.handleCreateAccount)
	s.mux.HandleFunc("POST /api/accounts/batch", s.handleBatchImportAccounts)
	s.mux.HandleFunc("GET /api/accounts/backup/guard", s.handleBackupGuard)
	s.mux.HandleFunc("POST /api/accounts/backup/export", s.handleExportAccountsBackup)
	s.mux.HandleFunc("POST /api/accounts/backup/import", s.handleImportAccountsBackup)
	s.mux.HandleFunc("POST /api/accounts/test", s.handleTestAccount)
	s.mux.HandleFunc("POST /api/accounts/batch-test", s.handleBatchTestAccounts)
	s.mux.HandleFunc("POST /api/ephemeral/preview", s.handleEphemeralPreview)
	s.mux.HandleFunc("PUT /api/accounts/reorder", s.handleReorderAccounts)
	s.mux.HandleFunc("PUT /api/accounts/{id}", s.handleUpdateAccount)
	s.mux.HandleFunc("DELETE /api/accounts/{id}", s.handleDeleteAccount)
	s.mux.HandleFunc("GET /api/accounts/{id}/identities", s.handleListAccountIdentities)
	s.mux.HandleFunc("POST /api/accounts/{id}/identities", s.handleCreateAccountIdentity)
	s.mux.HandleFunc("PUT /api/accounts/{id}/identities/{identId}", s.handleUpdateAccountIdentity)
	s.mux.HandleFunc("DELETE /api/accounts/{id}/identities/{identId}", s.handleDeleteAccountIdentity)
	s.mux.HandleFunc("POST /api/accounts/{id}/sync", s.handleSyncAccount)
	s.mux.HandleFunc("POST /api/accounts/{id}/sync-full", s.handleFullSyncAccount)
	s.mux.HandleFunc("POST /api/accounts/sync-all", s.handleSyncAll)
	s.mux.HandleFunc("POST /api/oauth/outlook/start", s.handleStartOutlookOAuth)
	s.mux.HandleFunc("GET /api/oauth/outlook/flow/{id}", s.handleGetOutlookOAuthFlow)
	s.mux.HandleFunc("POST /api/oauth/outlook/flow/{id}/callback", s.handleCompleteOutlookOAuthCallback)
	s.mux.HandleFunc("POST /api/oauth/outlook/flow/{id}/cancel", s.handleCancelOutlookOAuthFlow)
	s.mux.HandleFunc("POST /api/oauth/google/start", s.handleStartGoogleOAuth)
	s.mux.HandleFunc("GET /api/oauth/google/flows/{id}", s.handleGetGoogleOAuthFlow)
	s.mux.HandleFunc("POST /api/oauth/google/flows/{id}/callback", s.handleCompleteGoogleOAuthCallback)
	s.mux.HandleFunc("POST /api/oauth/google/flows/{id}/cancel", s.handleCancelGoogleOAuthFlow)

	s.mux.HandleFunc("GET /api/messages", s.handleListMessages)
	s.mux.HandleFunc("POST /api/messages/actions", s.handleMessageActions)
	s.mux.HandleFunc("PUT /api/messages/{id}/snooze", s.handleSnoozeMessage)
	s.mux.HandleFunc("DELETE /api/messages/{id}/snooze", s.handleClearMessageSnooze)
	s.mux.HandleFunc("POST /api/messages/unsubscribe-batch", s.handleUnsubscribeBatch)
	s.mux.HandleFunc("POST /api/messages/{id}/unsubscribe", s.handleUnsubscribeMessage)
	s.mux.HandleFunc("GET /api/messages/{id}", s.handleGetMessage)
	s.mux.HandleFunc("GET /api/messages/{id}/html", s.handleGetMessageHTML)
	s.mux.HandleFunc("GET /api/messages/{id}/raw", s.handleExportMessageEML)
	s.mux.HandleFunc("POST /api/messages/batch-eml", s.handleBatchExportMessagesEML)
	s.mux.HandleFunc("GET /api/messages/{id}/attachments/{attId}", s.handleDownloadAttachment)
	s.mux.HandleFunc("POST /api/attachments/batch-download", s.handleBatchDownloadAttachments)

	s.mux.HandleFunc("GET /api/tasks", s.handleListTasks)
	s.mux.HandleFunc("POST /api/tasks", s.handleCreateTask)
	s.mux.HandleFunc("PATCH /api/tasks/{id}", s.handleUpdateTask)
	s.mux.HandleFunc("DELETE /api/tasks/{id}", s.handleDeleteTask)

	s.mux.HandleFunc("GET /api/calendar/events", s.handleListCalendarEvents)
	s.mux.HandleFunc("POST /api/calendar/events", s.handleCreateCalendarEvent)
	s.mux.HandleFunc("PATCH /api/calendar/events/{id}", s.handleUpdateCalendarEvent)
	s.mux.HandleFunc("DELETE /api/calendar/events/{id}", s.handleDeleteCalendarEvent)
	s.mux.HandleFunc("POST /api/calendar/events/{id}/rsvp", s.handleCalendarRSVP)
	s.mux.HandleFunc("GET /api/calendar/events/{id}/download.ics", s.handleDownloadCalendarEventICS)
	s.mux.HandleFunc("GET /cal/{token}", s.handlePublicCalendarICS)

	// 类 TG 对话/频道聚合只读看信接口（Lite 与 Full 双版本内置核心特色）
	s.mux.HandleFunc("GET /api/tg/threads", s.handleTGThreads)
	s.mux.HandleFunc("GET /api/tg/messages", s.handleTGMessages)
	s.mux.HandleFunc("POST /api/tg/prefs", s.handleUpdateTGPref)
	s.mux.HandleFunc("GET /api/tg/triage", s.handleTGTriage)
	s.mux.HandleFunc("GET /api/tg/folders", s.handleListTGFolders)
	s.mux.HandleFunc("POST /api/tg/folders", s.handleCreateTGFolder)
	s.mux.HandleFunc("PUT /api/tg/folders/reorder", s.handleReorderTGFolders)
	s.mux.HandleFunc("PUT /api/tg/folders/{id}", s.handleUpdateTGFolder)
	s.mux.HandleFunc("DELETE /api/tg/folders/{id}", s.handleDeleteTGFolder)
	s.mux.HandleFunc("POST /api/tg/folders/{id}/membership", s.handleTGFolderMembership)

	s.registerFullEditionRoutes()
	s.registerOnlyInRoutes()

	s.mux.HandleFunc("GET /api/v1/otp/latest", s.handleAutomationLatestOTP)
	s.mux.HandleFunc("GET /api/v1/messages", s.handleAutomationListMessages)
	s.mux.HandleFunc("POST /api/v1/inbound/cf-email", s.handleCFInboundEmail)
	s.mux.HandleFunc("GET /api/tg/otp-bot/audit", s.handleOTPBotAudit)
	s.mux.HandleFunc("POST /api/tg/otp-bot/interact", s.handleTGOTPBotInteract)

	// 零信件内容隔离舱（Zero-Content Airlock · mhb_* 子 Bot 专属只读网关）与站内子 Bot 管理接口
	s.mux.HandleFunc("GET /api/bot/v1/getMe", s.handleBotAirlockGetMe)
	s.mux.HandleFunc("GET /api/bot/v1/otp/wait", s.handleBotAirlockWaitOTP)
	s.mux.HandleFunc("GET /api/bot/v1/otp/list", s.handleBotAirlockListOTP)
	s.mux.HandleFunc("GET /api/bot/v1/getUpdates", s.handleBotAirlockGetUpdates)
	s.mux.HandleFunc("GET /api/tg/bots", s.handleListAgentBots)
	s.mux.HandleFunc("POST /api/tg/bots", s.handleCreateAgentBot)
	s.mux.HandleFunc("PUT /api/tg/bots/{id}", s.handleUpdateAgentBot)
	s.mux.HandleFunc("POST /api/tg/bots/{id}/rotate", s.handleRotateAgentBot)
	s.mux.HandleFunc("DELETE /api/tg/bots/{id}", s.handleDeleteAgentBot)
	s.mux.HandleFunc("GET /api/tg/bots/audit", s.handleListAgentBotAudit)

	s.registerMediaProxyRoutes()

	// 原生宿主极薄桥接路由（动态读取 s.hostBridge，普通 Web/Docker 模式下安全降级且严格限本机回环）
	s.registerSavedSearchRoutes()
	ServeHostBridgeRoutes(s.mux, &dynamicHostBridgeProxy{srv: s}, s.redirectSigner, s.fetchAttachmentBytes)

	if embeddedUI := NewEmbeddedFrontendHandler(); embeddedUI != nil {
		s.mux.Handle("/", embeddedUI)
	} else if distFS, err := distSubFS(); err == nil {
		s.mux.Handle("/", newStaticFrontendHandler(distFS, false))
	}
}

// sseWatermarkInterval 返回 SSE 全局水位巡检的当前轮询间隔：后台模式降频至 6 秒，前台保持 1.5 秒
func (s *Server) sseWatermarkInterval() time.Duration {
	if s.manager != nil && s.manager.PowerMode() == mail.PowerModeBackground {
		return 6 * time.Second
	}
	return 1500 * time.Millisecond
}

// acquireSSEWatermarkWatcher 登记一个 SSE 客户端；首个客户端连接时启动全局唯一的巡检协程，
// 返回幂等的释放函数，最后一个客户端断开后立即停止巡检协程，无客户端时零协程休眠。
func (s *Server) acquireSSEWatermarkWatcher() func() {
	s.sseWatchMu.Lock()
	s.sseClientCount++
	if !s.sseWatchActive {
		wake := make(chan struct{}, 1)
		stop := make(chan struct{})
		done := make(chan struct{})
		s.sseWatchWake = wake
		s.sseWatchStop = stop
		s.sseWatchDone = done
		s.sseWatchActive = true
		obs.GoCritical(nil, "sse_watermark_watcher", func() { s.runSSEWatermarkWatcher(wake, stop, done) })
	}
	s.sseWatchMu.Unlock()

	var once sync.Once
	return func() {
		once.Do(func() {
			s.sseWatchMu.Lock()
			if s.sseClientCount > 0 {
				s.sseClientCount--
			}
			if s.sseClientCount > 0 {
				s.sseWatchMu.Unlock()
				return
			}
			s.sseClientCount = 0
			var stop chan struct{}
			if s.sseWatchActive {
				s.sseWatchActive = false
				stop = s.sseWatchStop
				s.sseWatchStop = nil
				s.sseWatchWake = nil
			}
			s.sseWatchMu.Unlock()
			if stop != nil {
				close(stop)
			}
		})
	}
}

// NotifyPowerModeChanged 通知正在运行的 SSE 水位巡检协程按最新运行模式重置定时器
func (s *Server) NotifyPowerModeChanged() {
	if s == nil {
		return
	}
	s.sseWatchMu.Lock()
	active := s.sseWatchActive
	wake := s.sseWatchWake
	s.sseWatchMu.Unlock()
	if active && wake != nil {
		select {
		case wake <- struct{}{}:
		default:
		}
	}
}

// StopSSEWatermarkWatcher 停止并等待 SSE 全局水位巡检协程退出（用于服务关闭与测试清理）
func (s *Server) StopSSEWatermarkWatcher() {
	if s == nil {
		return
	}
	s.sseWatchMu.Lock()
	s.sseClientCount = 0
	active := s.sseWatchActive
	var stop chan struct{}
	var done chan struct{}
	if active {
		s.sseWatchActive = false
		stop = s.sseWatchStop
		s.sseWatchStop = nil
		s.sseWatchWake = nil
	}
	done = s.sseWatchDone
	s.sseWatchMu.Unlock()
	if stop != nil {
		close(stop)
	}
	if done != nil {
		<-done
	}
}

// runSSEWatermarkWatcher 为全部 SSE 客户端共享的唯一数据库水位巡检循环
func (s *Server) runSSEWatermarkWatcher(wake <-chan struct{}, stop <-chan struct{}, done chan struct{}) {
	defer close(done)
	timer := time.NewTimer(s.sseWatermarkInterval())
	stopAndDrain := func() {
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
	}
	for {
		select {
		case <-stop:
			stopAndDrain()
			return
		case <-wake:
			stopAndDrain()
			timer.Reset(s.sseWatermarkInterval())
		case <-timer.C:
			s.invokeSSEWatchTickHook()
			s.reconcileExternalNewMessages()
			timer.Reset(s.sseWatermarkInterval())
		}
	}
}

func (s *Server) invokeSSEWatchTickHook() {
	s.sseWatchMu.Lock()
	hook := s.sseWatchTickHook
	s.sseWatchMu.Unlock()
	if hook != nil {
		hook()
	}
}
