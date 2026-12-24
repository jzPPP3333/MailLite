package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"mime"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"mailbox-hub/internal/mail"
	"mailbox-hub/internal/server"
	"mailbox-hub/internal/store"
)

const maxAttachmentSaveBytes = 64 * 1024 * 1024

// localHostProxy 用于「本地附着模式 (Attach)」与「远程 NAS/Docker 模式」，
// 在 127.0.0.1:0 提供极薄同源代理：拦截 /api/host/* 与 /api/host/redirect 归本桌面壳处理，
// 并以 FlushInterval=-1 零缓冲流式透传业务 HTTP 与 /api/events SSE。
type localHostProxy struct {
	upstream   *url.URL
	bridge     server.HostBridge
	signer     *server.RedirectSigner
	ln         net.Listener
	httpServer *http.Server
	baseURL    string
	closeOnce  sync.Once

	authMu      sync.RWMutex
	authCookie  *http.Cookie
	authReadyCh chan struct{}

	upstreamTransport *http.Transport
	upstreamClient    *http.Client
	probeClient       *http.Client
}

func startLocalHostProxy(upstreamRaw string, bridge server.HostBridge, isRemote bool) (*localHostProxy, error) {
	var embeddedUI http.Handler
	if !isRemote {
		embeddedUI = server.NewEmbeddedFrontendHandler()
	}
	return startLocalHostProxyWithFrontend(upstreamRaw, bridge, isRemote, embeddedUI)
}

func startLocalHostProxyWithFrontend(upstreamRaw string, bridge server.HostBridge, isRemote bool, embeddedUI http.Handler) (*localHostProxy, error) {
	parsed, err := url.Parse(strings.TrimSpace(upstreamRaw))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return nil, fmt.Errorf("无效的服务端地址: %q", upstreamRaw)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("无法启动桌面本地代理端口: %w", err)
	}

	signer := server.NewRedirectSigner()
	transport := &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		MaxIdleConns:        32,
		MaxIdleConnsPerHost: 16,
		IdleConnTimeout:     90 * time.Second,
	}
	p := &localHostProxy{
		upstream:          parsed,
		bridge:            bridge,
		signer:            signer,
		ln:                ln,
		baseURL:           "http://" + ln.Addr().String(),
		authReadyCh:       make(chan struct{}, 1),
		upstreamTransport: transport,
		upstreamClient:    &http.Client{Transport: transport},
		probeClient:       &http.Client{Transport: transport, Timeout: 1500 * time.Millisecond},
	}

	rp := httputil.NewSingleHostReverseProxy(parsed)
	rp.FlushInterval = -1 // 必须 -1，保证 /api/events SSE 长连接零缓冲秒推
	origDirector := rp.Director
	rp.Director = func(req *http.Request) {
		inHost := req.Host
		origDirector(req)
		req.Host = parsed.Host
		// 若是附着本机 127.0.0.1 实例，避免附带 X-Forwarded-For 触发回环隧道鉴权误判
		if !isRemote {
			req.Header.Del("X-Forwarded-For")
			req.Header.Del("X-Real-IP")
			req.Header.Del("X-Forwarded-Host")
			req.Header.Del("X-Forwarded-Proto")
		}
		// 桌面沙箱邮件 HTML 响应需在 ModifyResponse 重写外链，删除入站 Accept-Encoding 交由 Go Transport 自动协商并透明解压 gzip
		if strings.HasSuffix(req.URL.Path, "/html") && req.URL.Query().Get("desktop_host") == "1" {
			req.Header.Del("Accept-Encoding")
		}
		// 若 WebView 未在 http://127.0.0.1 回传上游 Secure Cookie，由本代理安全补齐已捕获的 mh_lan_auth
		if _, cErr := req.Cookie("mh_lan_auth"); cErr != nil {
			if cached := p.UpstreamAuthCookie(); cached != nil {
				req.AddCookie(cached)
			}
		}
		// 仅当客户端原始 Origin 与本地代理同源时，才改写 Origin/Referer 以匹配上游 Host，杜绝洗白跨站请求
		if rawOrigin := strings.TrimSpace(req.Header.Get("Origin")); rawOrigin != "" {
			if ou, oErr := url.Parse(rawOrigin); oErr == nil && strings.EqualFold(ou.Host, inHost) {
				req.Header.Set("Origin", parsed.Scheme+"://"+parsed.Host)
			}
		}
		if ref := req.Header.Get("Referer"); ref != "" {
			if ru, rErr := url.Parse(ref); rErr == nil && strings.EqualFold(ru.Host, inHost) {
				ru.Scheme = parsed.Scheme
				ru.Host = parsed.Host
				req.Header.Set("Referer", ru.String())
			}
		}
	}

	// 捕获经上游确认的 mh_lan_auth 会话 Cookie，并拦截沙箱 iframe HTML 响应将外部链接重写为 /api/host/redirect
	rp.ModifyResponse = func(resp *http.Response) error {
		if resp == nil || resp.Request == nil {
			return nil
		}
		setCookieHandled := false
		for _, ck := range resp.Cookies() {
			if ck.Name == "mh_lan_auth" {
				setCookieHandled = true
				if ck.MaxAge < 0 || strings.TrimSpace(ck.Value) == "" {
					p.clearAuthCookie()
				} else {
					p.setAuthCookie(ck)
				}
			}
		}
		if !setCookieHandled {
			if resp.StatusCode == http.StatusUnauthorized {
				p.clearAuthCookie()
			} else if resp.StatusCode >= 200 && resp.StatusCode <= 299 {
				if reqCk, cErr := resp.Request.Cookie("mh_lan_auth"); cErr == nil && strings.TrimSpace(reqCk.Value) != "" {
					if cur := p.UpstreamAuthCookie(); cur == nil || cur.Value != strings.TrimSpace(reqCk.Value) {
						p.setAuthCookie(reqCk)
					}
				}
			}
		}
		if resp.StatusCode != http.StatusOK {
			return nil
		}
		if !strings.HasSuffix(resp.Request.URL.Path, "/html") || resp.Request.URL.Query().Get("desktop_host") != "1" {
			return nil
		}
		ct := strings.ToLower(resp.Header.Get("Content-Type"))
		if !strings.Contains(ct, "text/html") {
			return nil
		}
		bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, 12*1024*1024))
		_ = resp.Body.Close()
		if err != nil {
			return err
		}
		rewritten := server.RewriteExternalLinksForHostRedirect(string(bodyBytes), signer.SignURL)
		out := []byte(rewritten)
		resp.Body = io.NopCloser(bytes.NewReader(out))
		resp.ContentLength = int64(len(out))
		resp.Header.Set("Content-Length", strconv.Itoa(len(out)))
		resp.Header.Del("Content-Encoding")
		return nil
	}

	rp.ErrorHandler = func(w http.ResponseWriter, r *http.Request, proxyErr error) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]string{
				"error": "无法连接到上游 MailLite 服务: " + proxyErr.Error(),
			})
			return
		}
		serveProxyFallbackPage(w, parsed.String(), proxyErr.Error(), isRemote)
	}

	mux := http.NewServeMux()
	server.ServeHostBridgeRoutes(mux, &proxyHostBridge{HostBridge: bridge, proxy: p}, signer, p.fetchUpstreamAttachment)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if !isRemote && embeddedUI != nil && (r.Method == http.MethodGet || r.Method == http.MethodHead) && !strings.HasPrefix(r.URL.Path, "/api/") {
			cleanPath := strings.TrimPrefix(r.URL.Path, "/")
			if strings.HasPrefix(cleanPath, "assets/") || isPublicFrontendAsset(r.URL.Path) {
				embeddedUI.ServeHTTP(w, r)
				return
			}
			if !p.shouldDelegateToUpstreamPage(r) {
				embeddedUI.ServeHTTP(w, r)
				return
			}
		}
		rp.ServeHTTP(w, r)
	})

	topHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if !server.IsLoopbackRequest(r) || !server.IsAllowedLoopbackHost(r.Host) {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"非法 Host 请求头或非本机回环请求，拒绝访问"}`))
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			if !isSameOriginProxyMutation(r) {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"error":"拒绝跨站状态变更请求"}`))
				return
			}
		}
		mux.ServeHTTP(w, r)
	})

	p.httpServer = &http.Server{
		Addr:              ln.Addr().String(),
		Handler:           topHandler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		_ = p.httpServer.Serve(ln)
	}()

	return p, nil
}

func isPublicFrontendAsset(path string) bool {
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

// shouldDelegateToUpstreamPage 在本地附着模式下探测上游是否不可达（需展示断连兜底页）
// 或开启了 --require-auth 且当前未携带有效会话 Cookie（需展示上游 PIN 登录页）。
func (p *localHostProxy) shouldDelegateToUpstreamPage(srcReq *http.Request) bool {
	if p == nil || p.upstream == nil {
		return true
	}
	target := strings.TrimRight(p.upstream.String(), "/") + "/api/settings"
	ctx := context.Background()
	if srcReq != nil && srcReq.Context() != nil {
		ctx = srcReq.Context()
	}
	probeCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()

	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, target, nil)
	if err != nil {
		return true
	}
	hasAuthCookie := false
	if srcReq != nil {
		if rawCookie := strings.TrimSpace(srcReq.Header.Get("Cookie")); rawCookie != "" {
			req.Header.Set("Cookie", rawCookie)
		}
		if ck, cErr := srcReq.Cookie("mh_lan_auth"); cErr == nil && strings.TrimSpace(ck.Value) != "" {
			hasAuthCookie = true
		}
	}
	if !hasAuthCookie {
		if cached := p.UpstreamAuthCookie(); cached != nil {
			req.AddCookie(cached)
		}
	}

	cli := p.probeClient
	if cli == nil {
		cli = &http.Client{Transport: p.upstreamTransport, Timeout: 1500 * time.Millisecond}
	}
	resp, err := cli.Do(req)
	if err != nil {
		return true
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusServiceUnavailable {
		if resp.StatusCode == http.StatusUnauthorized {
			p.clearAuthCookie()
		}
		return true
	}
	return false
}

func isSameOriginProxyMutation(r *http.Request) bool {
	if secSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); secSite == "cross-site" || secSite == "same-site" {
		return false
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	if strings.EqualFold(origin, "null") {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}

func (p *localHostProxy) setAuthCookie(ck *http.Cookie) {
	if p == nil || ck == nil {
		return
	}
	val := strings.TrimSpace(ck.Value)
	if val == "" {
		return
	}
	p.authMu.Lock()
	changed := p.authCookie == nil || p.authCookie.Value != val
	p.authCookie = &http.Cookie{
		Name:  "mh_lan_auth",
		Value: val,
	}
	p.authMu.Unlock()

	if changed && p.authReadyCh != nil {
		select {
		case p.authReadyCh <- struct{}{}:
		default:
		}
	}
}

func (p *localHostProxy) clearAuthCookie() {
	if p == nil {
		return
	}
	p.authMu.Lock()
	p.authCookie = nil
	p.authMu.Unlock()
}

// UpstreamAuthCookie 返回线程安全的上游 mh_lan_auth 会话 Cookie 副本（供 SSE 监听、托盘同步与附件下载复用）
func (p *localHostProxy) UpstreamAuthCookie() *http.Cookie {
	if p == nil {
		return nil
	}
	p.authMu.RLock()
	defer p.authMu.RUnlock()
	if p.authCookie == nil || strings.TrimSpace(p.authCookie.Value) == "" {
		return nil
	}
	return &http.Cookie{
		Name:  p.authCookie.Name,
		Value: p.authCookie.Value,
	}
}

func (p *localHostProxy) AuthReadyNotify() <-chan struct{} {
	if p == nil {
		return nil
	}
	return p.authReadyCh
}

func (p *localHostProxy) BaseURL() string {
	if p == nil {
		return ""
	}
	return p.baseURL
}

func (p *localHostProxy) Close(ctx context.Context) error {
	if p == nil {
		return nil
	}
	var err error
	p.closeOnce.Do(func() {
		if p.upstreamTransport != nil {
			p.upstreamTransport.CloseIdleConnections()
		}
		if server.IsHostHTTPInFlight(ctx) {
			if p.ln != nil {
				_ = p.ln.Close()
			}
			if srv := p.httpServer; srv != nil {
				go func() {
					shutCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
					defer cancel()
					_ = srv.Shutdown(shutCtx)
				}()
			}
			return
		}
		shutdownCtx := ctx
		var cancel context.CancelFunc
		if shutdownCtx == nil {
			shutdownCtx, cancel = context.WithTimeout(context.Background(), 3*time.Second)
		} else if _, hasDeadline := shutdownCtx.Deadline(); !hasDeadline {
			shutdownCtx, cancel = context.WithTimeout(shutdownCtx, 3*time.Second)
		}
		if cancel != nil {
			defer cancel()
		}
		if p.httpServer != nil {
			if sErr := p.httpServer.Shutdown(shutdownCtx); sErr != nil && !errors.Is(sErr, http.ErrServerClosed) {
				err = sErr
			}
		}
	})
	return err
}

// cancelReadCloser 在响应体关闭时同步释放请求级超时上下文，防止 context 泄漏
type cancelReadCloser struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (r *cancelReadCloser) Close() error {
	err := r.ReadCloser.Close()
	r.cancel()
	return err
}

func (p *localHostProxy) upstreamHTTPClient() *http.Client {
	if p != nil && p.upstreamClient != nil {
		return p.upstreamClient
	}
	var tr *http.Transport
	if p != nil {
		tr = p.upstreamTransport
	}
	return &http.Client{Transport: tr}
}

// openUpstreamAttachment 构造上游附件请求（复用共享连接池）并返回解析后的文件名与流式响应体；
// 调用方必须关闭返回的 body 以释放连接与请求级超时上下文。
func (p *localHostProxy) openUpstreamAttachment(ctx context.Context, srcReq *http.Request, msgID, attID int64) (string, io.ReadCloser, error) {
	target := strings.TrimRight(p.upstream.String(), "/") + fmt.Sprintf("/api/messages/%d/attachments/%d", msgID, attID)
	if attID == 0 {
		target = strings.TrimRight(p.upstream.String(), "/") + fmt.Sprintf("/api/messages/%d/raw", msgID)
	}
	reqCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, target, nil)
	if err != nil {
		cancel()
		return "", nil, err
	}
	hasAuthCookie := false
	if srcReq != nil {
		if rawCookie := strings.TrimSpace(srcReq.Header.Get("Cookie")); rawCookie != "" {
			req.Header.Set("Cookie", rawCookie)
		}
		if ck, cErr := srcReq.Cookie("mh_lan_auth"); cErr == nil && strings.TrimSpace(ck.Value) != "" {
			hasAuthCookie = true
		}
	}
	if !hasAuthCookie {
		if cached := p.UpstreamAuthCookie(); cached != nil {
			req.AddCookie(cached)
		}
	}

	resp, err := p.upstreamHTTPClient().Do(req)
	if err != nil {
		cancel()
		return "", nil, err
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		cancel()
		if resp.StatusCode == http.StatusForbidden {
			return "", nil, fmt.Errorf("%w: 上游返回状态 403", mail.ErrAttachmentPathOutsideDir)
		}
		if resp.StatusCode == http.StatusRequestEntityTooLarge {
			return "", nil, fmt.Errorf("%w: 上游返回状态 413", mail.ErrAttachmentTooLarge)
		}
		return "", nil, fmt.Errorf("上游返回状态 %d", resp.StatusCode)
	}

	filename := parseDispositionFilename(resp.Header.Get("Content-Disposition"))
	if filename == "" {
		if attID == 0 {
			filename = fmt.Sprintf("maillite-%d.eml", msgID)
		} else {
			filename = fmt.Sprintf("attachment-%d-%d.bin", msgID, attID)
		}
	}
	return filename, &cancelReadCloser{ReadCloser: resp.Body, cancel: cancel}, nil
}

// streamCopyAtomicToFile 在同目录临时文件中流式落盘，成功后再原子 os.Rename 替换目标文件；
// 任何拷贝失败或超出 maxBytes 均清理临时文件，绝不破坏已有目标文件。
func streamCopyAtomicToFile(r io.Reader, destPath string, perm os.FileMode, maxBytes int64) (int64, error) {
	dir := filepath.Dir(destPath)
	tmpFile, err := os.CreateTemp(dir, ".maillite-att-*.tmp")
	if err != nil {
		return 0, err
	}
	tmpPath := tmpFile.Name()
	abort := func() {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
	}
	written, err := io.Copy(tmpFile, io.LimitReader(r, maxBytes+1))
	if err != nil {
		abort()
		return written, err
	}
	if written > maxBytes {
		abort()
		return written, fmt.Errorf("%w: 附件体积超过 %d 字节上限（64MB）", mail.ErrAttachmentTooLarge, maxBytes)
	}
	if err := tmpFile.Chmod(perm); err != nil {
		abort()
		return written, err
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return written, err
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		_ = os.Remove(tmpPath)
		return written, err
	}
	return written, nil
}

// saveUpstreamAttachmentToFile 端到端流式下载并原子保存附件，避免将最高 64MB 附件全量读入堆内存
func (p *localHostProxy) saveUpstreamAttachmentToFile(ctx context.Context, srcReq *http.Request, msgID, attID int64, destPath string, perm os.FileMode) (string, int64, error) {
	filename, body, err := p.openUpstreamAttachment(ctx, srcReq, msgID, attID)
	if err != nil {
		return "", 0, err
	}
	defer body.Close()
	written, err := streamCopyAtomicToFile(body, destPath, perm, maxAttachmentSaveBytes)
	if err != nil {
		return "", written, err
	}
	return filename, written, nil
}

// fetchUpstreamAttachment 保留供 server.ServeHostBridgeRoutes 兼容调用，内部复用共享连接池
func (p *localHostProxy) fetchUpstreamAttachment(ctx context.Context, srcReq *http.Request, msgID, attID int64) (string, []byte, error) {
	filename, body, err := p.openUpstreamAttachment(ctx, srcReq, msgID, attID)
	if err != nil {
		return "", nil, err
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, maxAttachmentSaveBytes+1))
	if err != nil {
		return "", nil, err
	}
	if int64(len(data)) > maxAttachmentSaveBytes {
		return "", nil, fmt.Errorf("%w: 附件体积超过 64MB 上限", mail.ErrAttachmentTooLarge)
	}
	return filename, data, nil
}

type proxyHostBridge struct {
	server.HostBridge
	proxy *localHostProxy
}

func (b *proxyHostBridge) UnwrapHostBridge() server.HostBridge {
	if b == nil {
		return nil
	}
	return b.HostBridge
}

func (b *proxyHostBridge) ListAttachmentsByMessageIDs(ctx context.Context, srcReq *http.Request, msgIDs []int64) ([]store.Attachment, error) {
	if b == nil || b.proxy == nil {
		return nil, errors.New("代理宿主未初始化")
	}
	return b.proxy.fetchUpstreamMessageAttachments(ctx, srcReq, msgIDs)
}

func (p *localHostProxy) fetchUpstreamMessageAttachments(ctx context.Context, srcReq *http.Request, msgIDs []int64) ([]store.Attachment, error) {
	client := p.upstreamHTTPClient()
	out := make([]store.Attachment, 0, len(msgIDs)*2)
	const maxExpandedAttachments = 201 // 多取 1 条交给上层统一触发 200 上限校验

	for _, msgID := range msgIDs {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if msgID <= 0 {
			continue
		}
		target := strings.TrimRight(p.upstream.String(), "/") + fmt.Sprintf("/api/messages/%d", msgID)
		reqCtx, cancelReq := context.WithTimeout(ctx, 30*time.Second)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, target, nil)
		if err != nil {
			cancelReq()
			return nil, err
		}
		hasAuthCookie := false
		if srcReq != nil {
			if rawCookie := strings.TrimSpace(srcReq.Header.Get("Cookie")); rawCookie != "" {
				req.Header.Set("Cookie", rawCookie)
			}
			if ck, cErr := srcReq.Cookie("mh_lan_auth"); cErr == nil && strings.TrimSpace(ck.Value) != "" {
				hasAuthCookie = true
			}
		}
		if !hasAuthCookie {
			if cached := p.UpstreamAuthCookie(); cached != nil {
				req.AddCookie(cached)
			}
		}
		resp, err := client.Do(req)
		if err != nil {
			cancelReq()
			return nil, err
		}
		var detail struct {
			Attachments []store.Attachment `json:"attachments"`
		}
		decodeErr := func() error {
			defer cancelReq()
			defer resp.Body.Close()
			if resp.StatusCode == http.StatusNotFound {
				return nil
			}
			if resp.StatusCode == http.StatusForbidden {
				return fmt.Errorf("%w: 上游返回状态 403", mail.ErrAttachmentPathOutsideDir)
			}
			if resp.StatusCode != http.StatusOK {
				return fmt.Errorf("上游查询邮件 %d 附件失败: 状态 %d", msgID, resp.StatusCode)
			}
			return json.NewDecoder(io.LimitReader(resp.Body, 4*1024*1024)).Decode(&detail)
		}()
		if decodeErr != nil {
			return nil, decodeErr
		}
		for _, att := range detail.Attachments {
			if att.IsInline || att.ID <= 0 {
				continue
			}
			if att.MessageID <= 0 {
				att.MessageID = msgID
			}
			out = append(out, att)
			if len(out) >= maxExpandedAttachments {
				return out, nil
			}
		}
	}
	return out, nil
}

func parseDispositionFilename(rawHeader string) string {
	cd := strings.TrimSpace(rawHeader)
	if cd == "" {
		return ""
	}
	if _, params, err := mime.ParseMediaType(cd); err == nil {
		if fn := strings.TrimSpace(params["filename"]); fn != "" {
			base := filepath.Base(fn)
			if base != "" && base != "." && base != "/" && base != `\` {
				return base
			}
		}
	}
	return ""
}

// serveProxyFallbackPage 当远程 NAS/Docker 不可达或本地附着服务意外退出时，展示带「重试」和「一键切回本地内核」的兜底页，杜绝白屏卡死
func serveProxyFallbackPage(w http.ResponseWriter, upstreamURL, errMsg string, isRemote bool) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusBadGateway)
	title := "无法连接到远程 MailLite 服务器"
	if !isRemote {
		title = "已附着的本地后台服务无响应"
	}
	page := fmt.Sprintf(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>MailLite · 连接中断</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f8fafc;color:#0f172a;padding:24px;box-sizing:border-box}
  .card{max-width:440px;width:100%%;background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:28px;box-shadow:0 16px 36px rgba(15,23,42,.08)}
  h2{margin:0 0 8px;font-size:18px}
  p{margin:0 0 12px;font-size:13px;color:#64748b;line-height:1.6;word-break:break-all}
  .err{padding:10px 12px;border-radius:10px;background:#fef2f2;color:#b91c1c;font-size:12px;font-family:ui-monospace,monospace;margin-bottom:18px;word-break:break-all}
  .actions{display:flex;gap:10px;flex-wrap:wrap}
  button{flex:1;min-width:130px;padding:10px 14px;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;border:1px solid transparent}
  .primary{background:#2563eb;color:#fff}
  .primary:hover{background:#1d4ed8}
  .secondary{background:#f1f5f9;color:#0f172a;border-color:#cbd5e1}
  .secondary:hover{background:#e2e8f0}
  @media (prefers-color-scheme:dark){
    body{background:#020617;color:#f8fafc}
    .card{background:#0f172a;border-color:#1e293b}
    p{color:#94a3b8}
    .err{background:#450a0a;color:#fca5a5}
    .secondary{background:#1e293b;color:#f8fafc;border-color:#334155}
  }
</style>
</head>
<body>
  <div style="position:fixed;inset:0 0 auto 0;height:48px;z-index:10" onmousedown="if(event.button===0&&event.detail===1&&window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.external)window.webkit.messageHandlers.external.postMessage('wails:drag')" ondblclick="if(event.button===0&&window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.external)window.webkit.messageHandlers.external.postMessage('wails:drag:doubleclick')"></div>
  <div class="card">
    <h2>%s</h2>
    <p>目标地址：<code>%s</code></p>
    <div class="err">%s</div>
    <div class="actions">
      <button class="primary" onclick="location.reload()">重新连接</button>
      <button class="secondary" onclick="switchLocal()">切回本机内置内核</button>
    </div>
  </div>
  <script>
    async function switchLocal() {
      try {
        const res = await fetch('/api/host/connection', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({ mode: 'local' })
        });
        if (res.ok) {
          setTimeout(() => location.reload(), 300);
        }
      } catch (e) {}
    }
  </script>
</body>
</html>`, html.EscapeString(title), html.EscapeString(upstreamURL), html.EscapeString(errMsg))
	_, _ = w.Write([]byte(page))
}
