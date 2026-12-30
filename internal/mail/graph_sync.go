package mail

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/emersion/go-imap/v2"
	gomail "github.com/emersion/go-message/mail"
	"github.com/hashicorp/go-retryablehttp"

	"mailbox-hub/internal/obs"
	"mailbox-hub/internal/otp"
	"mailbox-hub/internal/store"
)

const (
	defaultGraphGlobalAPIBaseURL = "https://graph.microsoft.com"
	defaultGraphChinaAPIBaseURL  = "https://microsoftgraph.chinacloudapi.cn"

	graphInlineCacheMaxBytes       int64 = 256 * 1024
	graphDeltaPageSize                   = "50"
	graphMaxBatchRequests                = 20
	graphUploadChunkSize           int64 = 320 * 1024 * 10
	graphSendMIMEMaxBytes                = 3 * 1024 * 1024
	graphRequestTimeout                  = 60 * time.Second
	graphUploadChunkTimeout              = 2 * time.Minute
	graphAttachmentDownloadTimeout       = 150 * time.Second
	graphMaxResponseBytes          int64 = 64 * 1024 * 1024
)

// graphAPIBaseURL 默认锁定微软全球 Graph 端点；单元测试可通过覆盖该变量指向本地 httptest 服务。
var graphAPIBaseURL = defaultGraphGlobalAPIBaseURL

// SetGraphAPIBaseURLForTest 仅用于自动化测试覆盖 Microsoft Graph API 端点地址，返回恢复函数
func SetGraphAPIBaseURLForTest(base string) func() {
	prev := graphAPIBaseURL
	graphAPIBaseURL = strings.TrimRight(strings.TrimSpace(base), "/")
	return func() {
		graphAPIBaseURL = prev
	}
}

const graphDeltaSelectFields = "id,internetMessageId,subject,from,toRecipients,ccRecipients,replyTo,receivedDateTime,isRead,flag,hasAttachments,bodyPreview,body,internetMessageHeaders"

// graphFolderSpec 描述一个需要 Graph delta 同步的邮件文件夹及其本地 mailbox 映射
type graphFolderSpec struct {
	FolderAPI string
	Mailbox   string
	Direction string
}

var graphSyncFolderSpecs = []graphFolderSpec{
	{FolderAPI: "inbox", Mailbox: "INBOX", Direction: "inbound"},
	{FolderAPI: "junkemail", Mailbox: "Junk", Direction: "inbound"},
	{FolderAPI: "sentitems", Mailbox: "Sent", Direction: "outbound"},
}

func graphAPIBaseOverridden() bool {
	base := strings.TrimRight(strings.TrimSpace(graphAPIBaseURL), "/")
	return base != "" && base != defaultGraphGlobalAPIBaseURL && base != defaultGraphChinaAPIBaseURL
}

// isMicrosoftOAuthAccount 判断账号是否属于 Microsoft OAuth2（含 Outlook / M365 / 世纪互联）
func isMicrosoftOAuthAccount(acc *store.Account) bool {
	if acc == nil || acc.AuthType != store.AuthTypeOAuth2 {
		return false
	}
	p := strings.ToLower(strings.TrimSpace(acc.OAuthProvider))
	if p == "google" || p == "gmail" {
		return false
	}
	if p == "microsoft" || p == "outlook" {
		return true
	}
	provider := strings.ToLower(strings.TrimSpace(acc.Provider))
	if provider == "gmail" || provider == "google" {
		return false
	}
	if provider == "outlook" {
		return true
	}
	domain := extractEmailDomain(acc.Email)
	if IsPersonalMicrosoftDomain(domain) ||
		strings.HasSuffix(domain, ".onmicrosoft.com") ||
		strings.HasSuffix(domain, ".partner.onmschina.cn") ||
		domain == "partner.outlook.cn" {
		return true
	}
	host := strings.ToLower(strings.TrimSpace(acc.IMAPHost))
	return isMicrosoftOfficialIMAPHost(host) || strings.Contains(host, "partner.outlook.cn")
}

func isGraphPartnerChinaAccount(acc *store.Account) bool {
	if acc == nil {
		return false
	}
	host := strings.ToLower(strings.TrimSpace(acc.IMAPHost))
	domain := extractEmailDomain(acc.Email)
	return host == "partner.outlook.cn" ||
		strings.HasSuffix(host, ".partner.outlook.cn") ||
		domain == "partner.outlook.cn" ||
		strings.HasSuffix(domain, ".partner.onmschina.cn")
}

func graphBaseURLForAccount(acc *store.Account) string {
	base := strings.TrimRight(strings.TrimSpace(graphAPIBaseURL), "/")
	if base == "" {
		base = defaultGraphGlobalAPIBaseURL
	}
	if base == defaultGraphGlobalAPIBaseURL && isGraphPartnerChinaAccount(acc) {
		return defaultGraphChinaAPIBaseURL
	}
	return base
}

// validateGraphURL 严格校验 Graph 端点：生产环境仅允许 https + 443 且主机名严格等于微软官方端点，
// 杜绝伪造 nextLink / uploadUrl 将 Bearer Token 外泄到第三方主机。
func validateGraphURL(rawURL string, partnerChina bool) error {
	_ = partnerChina
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return errors.New("Graph URL 为空")
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return fmt.Errorf("Graph URL 无法解析: %w", err)
	}
	if u.Host == "" || u.Hostname() == "" {
		return errors.New("Graph URL 缺少主机名")
	}
	if u.User != nil {
		return errors.New("Graph URL 不允许携带用户信息")
	}
	if graphAPIBaseOverridden() {
		if base, bErr := url.Parse(strings.TrimRight(strings.TrimSpace(graphAPIBaseURL), "/")); bErr == nil &&
			base.Host != "" &&
			strings.EqualFold(u.Scheme, base.Scheme) &&
			strings.EqualFold(u.Host, base.Host) {
			return nil
		}
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return fmt.Errorf("Graph URL 必须使用 https，实际为 %q", u.Scheme)
	}
	if port := u.Port(); port != "" && port != "443" {
		return fmt.Errorf("Graph URL 端口不受信任: %s", port)
	}
	host := strings.ToLower(u.Hostname())
	if host != "graph.microsoft.com" && host != "microsoftgraph.chinacloudapi.cn" {
		return fmt.Errorf("Graph URL 主机不受信任: %s", host)
	}
	return nil
}

// validateGraphUploadURL 校验 createUploadSession 返回的预签名分片上传地址：
// 强制 https + 443 + 禁用户信息，白名单覆盖微软全球与世纪互联 Exchange / Graph 官方上传主机。
func validateGraphUploadURL(rawURL string) error {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return errors.New("Graph 上传 URL 为空")
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return fmt.Errorf("Graph 上传 URL 无法解析: %w", err)
	}
	if u.Host == "" || u.Hostname() == "" {
		return errors.New("Graph 上传 URL 缺少主机名")
	}
	if u.User != nil {
		return errors.New("Graph 上传 URL 不允许携带用户信息")
	}
	if graphAPIBaseOverridden() {
		if base, bErr := url.Parse(strings.TrimRight(strings.TrimSpace(graphAPIBaseURL), "/")); bErr == nil &&
			base.Host != "" &&
			strings.EqualFold(u.Scheme, base.Scheme) &&
			strings.EqualFold(u.Host, base.Host) {
			return nil
		}
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return fmt.Errorf("Graph 上传 URL 必须使用 https，实际为 %q", u.Scheme)
	}
	if port := u.Port(); port != "" && port != "443" {
		return fmt.Errorf("Graph 上传 URL 端口不受信任: %s", port)
	}
	switch strings.ToLower(u.Hostname()) {
	case "outlook.office.com",
		"outlook.office365.com",
		"graph.microsoft.com",
		"partner.outlook.cn",
		"microsoftgraph.chinacloudapi.cn":
		return nil
	default:
		return fmt.Errorf("Graph 上传 URL 主机不受信任: %s", u.Hostname())
	}
}

func effectiveURLPort(u *url.URL) string {
	if u == nil {
		return ""
	}
	if p := u.Port(); p != "" {
		return p
	}
	switch strings.ToLower(u.Scheme) {
	case "https":
		return "443"
	case "http":
		return "80"
	default:
		return ""
	}
}

func sameRedirectTargetHost(a, b *url.URL) bool {
	if a == nil || b == nil {
		return false
	}
	if !strings.EqualFold(a.Scheme, b.Scheme) {
		return false
	}
	if !strings.EqualFold(a.Hostname(), b.Hostname()) {
		return false
	}
	return effectiveURLPort(a) == effectiveURLPort(b)
}

// installGraphRedirectGuard 禁止跨主机（含跨端口）重定向时继续携带 Authorization 头
func installGraphRedirectGuard(hc *http.Client) {
	if hc == nil {
		return
	}
	prev := hc.CheckRedirect
	hc.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("stopped after 10 redirects")
		}
		if prev != nil {
			if err := prev(req, via); err != nil {
				return err
			}
		}
		if len(via) > 0 && !sameRedirectTargetHost(via[0].URL, req.URL) {
			req.Header.Del("Authorization")
			return http.ErrUseLastResponse
		}
		return nil
	}
}

func (m *Manager) newGraphRetryClient(acc *store.Account) (*retryablehttp.Client, error) {
	var proxyMode, customProxy, globalProxy string
	if acc != nil {
		proxyMode = acc.ProxyMode
		customProxy = acc.CustomProxy
	}
	if m != nil && m.store != nil {
		if settings, err := m.store.GetSettings(); err == nil {
			globalProxy = settings.GlobalProxy
		}
	}
	hc, _, err := newOAuthHTTPClient(proxyMode, customProxy, globalProxy, 0)
	if err != nil {
		return nil, err
	}
	if graphAPIBaseOverridden() {
		// 仅在测试覆盖 graphAPIBaseURL 时允许本地自签证书，生产端点始终走严格 TLS 校验
		tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: true} //nolint:gosec
		if tr, ok := hc.Transport.(*http.Transport); ok {
			clone := tr.Clone()
			clone.TLSClientConfig = tlsCfg
			hc.Transport = clone
		} else if hc.Transport == nil {
			hc.Transport = &http.Transport{TLSClientConfig: tlsCfg}
		}
	}
	installGraphRedirectGuard(hc)
	return &retryablehttp.Client{
		HTTPClient:   hc,
		RetryMax:     3,
		RetryWaitMin: 400 * time.Millisecond,
		RetryWaitMax: 20 * time.Second,
		CheckRetry:   retryablehttp.DefaultRetryPolicy,
		Backoff:      retryablehttp.DefaultBackoff,
		Logger:       nil,
	}, nil
}

type graphClient struct {
	m            *Manager
	acc          *store.Account
	baseURL      string
	partnerChina bool
	httpClient   *retryablehttp.Client
	token        string
}

func (m *Manager) newGraphClient(ctx context.Context, acc *store.Account) (*graphClient, error) {
	if acc == nil {
		return nil, errors.New("邮箱账号不能为空")
	}
	token, _, err := m.GetValidMicrosoftGraphAccessToken(ctx, acc, false)
	if err != nil {
		return nil, err
	}
	return m.newGraphClientWithToken(acc, token)
}

// newGraphClientWithToken 使用调用方提供的内存态 Graph Access Token 构造客户端（不读写数据库）
func (m *Manager) newGraphClientWithToken(acc *store.Account, token string) (*graphClient, error) {
	if acc == nil {
		return nil, errors.New("邮箱账号不能为空")
	}
	rc, err := m.newGraphRetryClient(acc)
	if err != nil {
		return nil, err
	}
	return &graphClient{
		m:            m,
		acc:          acc,
		baseURL:      graphBaseURLForAccount(acc),
		partnerChina: isGraphPartnerChinaAccount(acc),
		httpClient:   rc,
		token:        token,
	}, nil
}

func (gc *graphClient) apiURL(path string) string {
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return gc.baseURL + "/v1.0" + path
}

type graphRequestBuilder func() (*retryablehttp.Request, error)

// do 统一发送 Graph 请求：校验目标 URL、注入 Bearer Token、401 时强制刷新一次 Graph Token 重试
func (gc *graphClient) do(ctx context.Context, rawURL string, build graphRequestBuilder) (*http.Response, error) {
	if err := validateGraphURL(rawURL, gc.partnerChina); err != nil {
		return nil, err
	}
	for attempt := 0; attempt < 2; attempt++ {
		req, err := build()
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+gc.token)
		resp, err := gc.httpClient.Do(req)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode == http.StatusUnauthorized && attempt == 0 && gc.acc != nil && gc.acc.ID > 0 {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 32<<10))
			_ = resp.Body.Close()
			tok, _, tErr := gc.m.GetValidMicrosoftGraphAccessToken(ctx, gc.acc, true)
			if tErr != nil {
				return nil, tErr
			}
			gc.token = tok
			continue
		}
		return resp, nil
	}
	return nil, errors.New("Graph 请求认证失败")
}

func (gc *graphClient) doJSON(ctx context.Context, method, rawURL string, payload any, headers map[string]string) (*http.Response, []byte, error) {
	var body []byte
	if payload != nil {
		var err error
		body, err = json.Marshal(payload)
		if err != nil {
			return nil, nil, err
		}
	}
	reqCtx, cancel := context.WithTimeout(ctx, graphRequestTimeout)
	defer cancel()
	build := func() (*retryablehttp.Request, error) {
		var reader io.Reader
		if body != nil {
			reader = bytes.NewReader(body)
		}
		req, err := retryablehttp.NewRequestWithContext(reqCtx, method, rawURL, reader)
		if err != nil {
			return nil, err
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		return req, nil
	}
	resp, err := gc.do(reqCtx, rawURL, build)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, graphMaxResponseBytes+1))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(data)) > graphMaxResponseBytes {
		return nil, nil, errors.New("Graph 响应体超过大小上限")
	}
	return resp, data, nil
}

// doStreamPUT 通过可重放的 ReaderFunc 向 createUploadSession 预签名 uploadUrl 分片上传大附件：
// 遵循微软 Graph 规范不附加 Graph Bearer Authorization 头（uploadUrl 自身已内嵌短期预认证凭据），消除 401 双凭据冲突与跨服务令牌暴露。
func (gc *graphClient) doStreamPUT(ctx context.Context, rawURL string, bodyFn func() (io.Reader, error), contentLength int64, headers map[string]string) (*http.Response, error) {
	if err := validateGraphUploadURL(rawURL); err != nil {
		return nil, err
	}
	reqCtx, cancel := context.WithTimeout(ctx, graphUploadChunkTimeout)
	req, err := retryablehttp.NewRequestWithContext(reqCtx, http.MethodPut, rawURL, nil)
	if err != nil {
		cancel()
		return nil, err
	}
	req.SetBody(retryablehttp.ReaderFunc(bodyFn))
	req.ContentLength = contentLength
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := gc.httpClient.Do(req)
	if err != nil {
		cancel()
		return nil, err
	}
	resp.Body = &graphCancelOnClose{ReadCloser: resp.Body, cancel: cancel}
	return resp, nil
}

func (gc *graphClient) getStream(ctx context.Context, rawURL string, timeout time.Duration) (*http.Response, error) {
	if err := validateGraphURL(rawURL, gc.partnerChina); err != nil {
		return nil, err
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	build := func() (*retryablehttp.Request, error) {
		return retryablehttp.NewRequestWithContext(reqCtx, http.MethodGet, rawURL, nil)
	}
	resp, err := gc.do(reqCtx, rawURL, build)
	if err != nil {
		cancel()
		return nil, err
	}
	resp.Body = &graphCancelOnClose{ReadCloser: resp.Body, cancel: cancel}
	return resp, nil
}

type graphCancelOnClose struct {
	io.ReadCloser
	cancel context.CancelFunc
	once   sync.Once
}

func (g *graphCancelOnClose) Close() error {
	err := g.ReadCloser.Close()
	g.once.Do(g.cancel)
	return err
}

func graphResponseError(status int, body []byte) string {
	snippet := strings.TrimSpace(string(body))
	if len(snippet) > 512 {
		snippet = snippet[:512]
	}
	return fmt.Sprintf("HTTP %d: %s", status, snippet)
}

// isGraphRetryableStatus 判断可重试的限流/临时服务端错误（429 / 5xx）
func isGraphRetryableStatus(status int) bool {
	return status == http.StatusTooManyRequests || status >= 500
}

// ---- Graph Delta DTO ----

type graphRecipientAddress struct {
	Name    string `json:"name"`
	Address string `json:"address"`
}

type graphRecipient struct {
	EmailAddress graphRecipientAddress `json:"emailAddress"`
}

type graphRemoved struct {
	Reason string `json:"reason"`
}

type graphFollowupFlag struct {
	FlagStatus string `json:"flagStatus"`
}

type graphItemBody struct {
	ContentType string `json:"contentType"`
	Content     string `json:"content"`
}

type graphInternetHeader struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type graphDeltaMessage struct {
	ID                     string                `json:"id"`
	Removed                *graphRemoved         `json:"@removed"`
	InternetMessageID      string                `json:"internetMessageId"`
	Subject                string                `json:"subject"`
	From                   *graphRecipient       `json:"from"`
	ToRecipients           []graphRecipient      `json:"toRecipients"`
	CcRecipients           []graphRecipient      `json:"ccRecipients"`
	ReplyTo                []graphRecipient      `json:"replyTo"`
	ReceivedDateTime       string                `json:"receivedDateTime"`
	IsRead                 bool                  `json:"isRead"`
	Flag                   *graphFollowupFlag    `json:"flag"`
	HasAttachments         *bool                 `json:"hasAttachments"`
	BodyPreview            string                `json:"bodyPreview"`
	Body                   *graphItemBody        `json:"body"`
	InternetMessageHeaders []graphInternetHeader `json:"internetMessageHeaders"`
}

type graphDeltaResponse struct {
	NextLink  string              `json:"@odata.nextLink"`
	DeltaLink string              `json:"@odata.deltaLink"`
	Value     []graphDeltaMessage `json:"value"`
}

type graphAttachmentMeta struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
	IsInline    bool   `json:"isInline"`
	ContentID   string `json:"contentId"`
}

func joinGraphRecipientEmails(list []graphRecipient) string {
	parts := make([]string, 0, len(list))
	for _, r := range list {
		if addr := strings.TrimSpace(r.EmailAddress.Address); addr != "" {
			parts = append(parts, addr)
		}
	}
	return strings.Join(parts, ", ")
}

func parseGraphReceivedTime(raw string) time.Time {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Now().UTC()
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC()
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC()
	}
	return time.Now().UTC()
}

func sanitizeGraphContentType(raw string) string {
	cleaned := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(raw, "\r", ""), "\n", ""))
	if cleaned == "" {
		return "application/octet-stream"
	}
	mediaType, _, err := mime.ParseMediaType(cleaned)
	if err != nil || !strings.Contains(mediaType, "/") {
		return "application/octet-stream"
	}
	return mediaType
}

// isGraphDeltaResyncRequired 仅用于非 2xx（410/4xx）错误响应：解析 OData error.code/error.message 判断是否需要重置 delta 游标。
// 严禁对 2xx 正常响应做正文子串匹配，否则主题/正文含相关词的普通邮件会触发无限重拉死循环。
func isGraphDeltaResyncRequired(body []byte) bool {
	var payload struct {
		Error *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &payload); err == nil {
		if payload.Error == nil {
			// 合法 JSON 但不是 OData error 结构（例如普通 delta 页面），一律不判定为重同步
			return false
		}
		code := strings.ToLower(strings.TrimSpace(payload.Error.Code))
		if strings.Contains(code, "syncstatenotfound") || strings.Contains(code, "resyncrequired") || strings.Contains(code, "syncstateinvalid") {
			return true
		}
		msg := strings.ToLower(strings.TrimSpace(payload.Error.Message))
		return strings.Contains(msg, "sync state") && (strings.Contains(msg, "not found") || strings.Contains(msg, "expired") || strings.Contains(msg, "invalid"))
	}
	lower := strings.ToLower(strings.Join(strings.Fields(string(body)), " "))
	return strings.Contains(lower, "syncstatenotfound") || strings.Contains(lower, "resyncrequired")
}

func graphExtractDeltaToken(deltaLink string) string {
	u, err := url.Parse(strings.TrimSpace(deltaLink))
	if err != nil || u == nil {
		return ""
	}
	for key, values := range u.Query() {
		if !strings.EqualFold(strings.TrimSpace(key), "$deltatoken") && !strings.EqualFold(strings.TrimSpace(key), "deltatoken") {
			continue
		}
		for _, v := range values {
			if trimmed := strings.TrimSpace(v); trimmed != "" {
				return trimmed
			}
		}
	}
	return ""
}

func graphStartDeltaURL(gc *graphClient, spec graphFolderSpec, cur store.FolderCursor) (string, error) {
	if next := strings.TrimSpace(cur.NextLink); next != "" {
		if err := validateGraphURL(next, gc.partnerChina); err != nil {
			return "", err
		}
		return next, nil
	}
	raw := gc.baseURL + "/v1.0/me/mailFolders/" + url.PathEscape(spec.FolderAPI) +
		"/messages/delta?$select=" + graphDeltaSelectFields
	if token := strings.TrimSpace(cur.DeltaToken); token != "" {
		raw += "&$deltatoken=" + url.QueryEscape(token)
	}
	if err := validateGraphURL(raw, gc.partnerChina); err != nil {
		return "", err
	}
	return raw, nil
}

// ---- Worker Graph Sync ----

// graphPollInterval 返回 Graph Delta 轮询间隔；前后台统一 10 秒，热窗口保持 5 秒。
// Graph Delta 无新邮件时只返回极小空 JSON，10 秒一次远低于微软单用户配额。
func (w *AccountWorker) graphPollInterval() time.Duration {
	if w.isHotWindow() {
		return 5 * time.Second
	}
	return 10 * time.Second
}

func (w *AccountWorker) runGraphSyncSession(ctx context.Context, acc *store.Account) error {
	if w.manager == nil {
		return errors.New("Graph 同步未绑定 Manager")
	}
	if acc == nil {
		return errors.New("邮箱账号不能为空")
	}
	w.updateStatusIfChanged("connecting", "", false, false)

	lastSpamCheck := time.Time{}
	lastSentCheck := time.Time{}
	for {
		if ctx.Err() != nil {
			return nil
		}
		latest, err := w.store.GetAccount(acc.ID)
		if err != nil {
			return err
		}
		if !latest.Enabled {
			return errAccountDisabled
		}
		manualWakeup, _ := w.consumeManualPending()
		fgRefresh := w.consumeForegroundRefreshPending()
		// 收件箱每轮必拉；垃圾箱后台永不暂停按 15～20 秒巡检；已发送后台降频到 120 秒，手动/回前台立即补拉
		includeSpam := manualWakeup || fgRefresh || time.Since(lastSpamCheck) >= w.spamCheckInterval()
		includeSent := manualWakeup || fgRefresh || time.Since(lastSentCheck) >= w.sentCheckInterval()
		changed, err := w.syncGraphAllFolders(ctx, latest, includeSpam, includeSent)
		if err != nil {
			return err
		}
		if includeSpam {
			lastSpamCheck = time.Now()
		}
		if includeSent {
			lastSentCheck = time.Now()
		}
		w.updateStatusIfChanged("listening", "", true, changed)
		w.notifySyncCompleted()
		if latest.PauseBackgroundPoll {
			return nil
		}

		interval := w.graphPollInterval()
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case <-w.wakeupCh:
			timer.Stop()
		case <-w.resumeCh:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (w *AccountWorker) syncGraphAllFolders(ctx context.Context, acc *store.Account, includeSpam, includeSent bool) (bool, error) {
	changed := false
	for _, spec := range graphSyncFolderSpecs {
		if err := ctx.Err(); err != nil {
			return changed, err
		}
		switch spec.FolderAPI {
		case "inbox":
			// 收件箱每轮必拉
		case "junkemail":
			if !includeSpam {
				continue
			}
		case "sentitems":
			if !includeSent {
				continue
			}
		default:
			if !includeSpam && !includeSent {
				continue
			}
		}
		folderChanged, err := w.syncGraphFolder(ctx, acc, spec)
		if folderChanged {
			changed = true
		}
		if err != nil {
			return changed, err
		}
	}
	return changed, nil
}

func (w *AccountWorker) syncGraphFolder(ctx context.Context, acc *store.Account, spec graphFolderSpec) (bool, error) {
	gc, err := w.manager.newGraphClient(ctx, acc)
	if err != nil {
		return false, err
	}
	changed := false
	resynced := false
	for {
		cur, _ := w.store.GetFolderCursorState(acc.ID, spec.Mailbox)
		syncEpoch := cur.SyncEpoch
		isInitial := strings.TrimSpace(cur.NextLink) == "" &&
			strings.TrimSpace(cur.DeltaToken) == "" &&
			!cur.FullSyncDone
		nextURL, err := graphStartDeltaURL(gc, spec, cur)
		if err != nil {
			return changed, err
		}
		restart := false
		superseded := false
		for nextURL != "" {
			if err := ctx.Err(); err != nil {
				return changed, err
			}
			resp, body, err := gc.doJSON(ctx, http.MethodGet, nextURL, nil, map[string]string{
				"Prefer": fmt.Sprintf(`IdType="ImmutableId", odata.maxpagesize=%s`, graphDeltaPageSize),
			})
			if err != nil {
				return changed, err
			}
			if resp.StatusCode == http.StatusGone || (resp.StatusCode >= 400 && isGraphDeltaResyncRequired(body)) {
				if resynced {
					return changed, fmt.Errorf("Graph delta 同步状态重置后仍被拒绝 (%s): %s", spec.Mailbox, graphResponseError(resp.StatusCode, body))
				}
				resynced = true
				if rErr := w.store.ResetGraphFolderCursor(acc.ID, spec.Mailbox); rErr != nil {
					return changed, rErr
				}
				restart = true
				break
			}
			if resp.StatusCode < 200 || resp.StatusCode >= 300 {
				if resp.StatusCode == http.StatusNotFound && spec.FolderAPI != "inbox" {
					return changed, nil
				}
				return changed, fmt.Errorf("Graph delta 同步失败 (%s): %s", spec.Mailbox, graphResponseError(resp.StatusCode, body))
			}
			var page graphDeltaResponse
			if err := json.Unmarshal(body, &page); err != nil {
				return changed, fmt.Errorf("解析 Graph delta 响应失败: %w", err)
			}
			pageChanged, err := w.applyGraphDeltaPage(ctx, gc, acc, spec, page.Value, isInitial)
			if pageChanged {
				changed = true
			}
			if err != nil {
				return changed, err
			}
			if next := strings.TrimSpace(page.NextLink); next != "" {
				if err := validateGraphURL(next, gc.partnerChina); err != nil {
					return changed, err
				}
				saved, err := w.store.SaveGraphFolderCursorIfEpoch(acc.ID, spec.Mailbox, "", next, false, syncEpoch)
				if err != nil {
					return changed, err
				}
				if !saved {
					// 同步期间发生了全量同步或游标重置：放弃旧会话的后续页面，回到外层用清空后的游标重新全量同步。
					superseded = true
					break
				}
				nextURL = next
				continue
			}
			if strings.TrimSpace(page.DeltaLink) != "" {
				if err := validateGraphURL(page.DeltaLink, gc.partnerChina); err != nil {
					return changed, err
				}
			}
			deltaToken := graphExtractDeltaToken(page.DeltaLink)
			saved, err := w.store.SaveGraphFolderCursorIfEpoch(acc.ID, spec.Mailbox, deltaToken, "", true, syncEpoch)
			if err != nil {
				return changed, err
			}
			if !saved {
				superseded = true
				break
			}
			nextURL = ""
		}
		if superseded {
			restart = true
			resynced = false
		}
		if restart {
			continue
		}
		return changed, nil
	}
}

func (w *AccountWorker) applyGraphDeltaPage(
	ctx context.Context,
	gc *graphClient,
	acc *store.Account,
	spec graphFolderSpec,
	items []graphDeltaMessage,
	isInitial bool,
) (bool, error) {
	changed := false
	live := make([]graphDeltaMessage, 0, len(items))
	for _, item := range items {
		if strings.TrimSpace(item.ID) == "" {
			continue
		}
		if item.Removed != nil {
			if err := w.softDeleteLocalMessageByRemoteID(acc.ID, spec.Mailbox, item.ID); err != nil {
				return changed, err
			}
			changed = true
			continue
		}
		live = append(live, item)
	}
	if len(live) == 0 {
		return changed, nil
	}

	var needAttachmentMsgs []string
	seen := make(map[string]bool, len(live))
	for _, item := range live {
		if item.HasAttachments != nil && *item.HasAttachments && !seen[item.ID] {
			seen[item.ID] = true
			needAttachmentMsgs = append(needAttachmentMsgs, item.ID)
		}
	}
	attachmentMeta := make(map[string][]graphAttachmentMeta)
	for start := 0; start < len(needAttachmentMsgs); start += graphMaxBatchRequests {
		end := start + graphMaxBatchRequests
		if end > len(needAttachmentMsgs) {
			end = len(needAttachmentMsgs)
		}
		metaMap, err := w.fetchGraphAttachmentsBatch(ctx, gc, needAttachmentMsgs[start:end])
		if err != nil {
			return changed, err
		}
		for msgID, list := range metaMap {
			attachmentMeta[msgID] = list
		}
	}

	inserts := make([]store.MessageInsert, 0, len(live))
	for _, item := range live {
		ins := w.buildGraphMessageInsert(acc, spec, item)
		for _, meta := range attachmentMeta[item.ID] {
			ins.Attachments = append(ins.Attachments, w.buildGraphAttachmentInsert(ctx, gc, acc, item.ID, meta))
		}
		inserts = append(inserts, ins)
	}

	_, summaries, err := w.store.SaveMessagesBatch(inserts)
	if err != nil {
		return changed, err
	}
	if len(summaries) > 0 {
		changed = true
		if w.hub != nil {
			w.dispatchNewlyArrived(ctx, summaries, isInitial)
		}
	}
	if changed && w.hub != nil && w.store != nil {
		if counts, cErr := w.store.GetOverviewCounts(); cErr == nil {
			w.hub.Broadcast("overview_counts", counts)
		}
	}
	return changed, nil
}

func (w *AccountWorker) buildGraphMessageInsert(acc *store.Account, spec graphFolderSpec, msg graphDeltaMessage) store.MessageInsert {
	// go-message Header.Add 将新字段插入栈顶（prepend），按报文从底到顶逆序 Add 可 100% 确定性保持原栈顶首条顺序，避免 Go map 随机迭代篡位
	var hdr gomail.Header
	for i := len(msg.InternetMessageHeaders) - 1; i >= 0; i-- {
		h := msg.InternetMessageHeaders[i]
		name := strings.TrimSpace(h.Name)
		if name == "" {
			continue
		}
		hdr.Add(textproto.CanonicalMIMEHeaderKey(name), h.Value)
	}

	fromName, fromAddress := "", ""
	if msg.From != nil {
		fromName = strings.TrimSpace(msg.From.EmailAddress.Name)
		fromAddress = strings.TrimSpace(msg.From.EmailAddress.Address)
	}
	toAddress := joinGraphRecipientEmails(msg.ToRecipients)
	ccAddress := joinGraphRecipientEmails(msg.CcRecipients)
	replyTo := joinGraphRecipientEmails(msg.ReplyTo)
	inReplyTo := NormalizeMessageIDHeader(hdr.Values("In-Reply-To")...)
	references := NormalizeMessageIDHeader(hdr.Values("References")...)
	deliveredTo := ExtractTrustedDeliveredTo(hdr, accountRecipientHints(acc)...)

	textBody, htmlBody := "", ""
	if msg.Body != nil {
		content := msg.Body.Content
		switch strings.ToLower(strings.TrimSpace(msg.Body.ContentType)) {
		case "html":
			htmlBody = content
			textBody = htmlToPlainSnippet(content, 0)
		default:
			textBody = content
		}
	}
	textBody = strings.TrimSpace(textBody)
	htmlBody = strings.TrimSpace(htmlBody)
	snippet := buildSnippet(textBody, htmlBody)
	if snippet == "" {
		snippet = strings.TrimSpace(msg.BodyPreview)
	}
	subject := strings.TrimSpace(msg.Subject)
	receivedAt := parseGraphReceivedTime(msg.ReceivedDateTime)
	direction := spec.Direction
	isRead := msg.IsRead
	if direction == "outbound" {
		isRead = true
	}
	isStarred := msg.Flag != nil && strings.EqualFold(strings.TrimSpace(msg.Flag.FlagStatus), "flagged")

	listUnsub, listUnsubPost := "", ""
	for _, v := range hdr.Values("List-Unsubscribe") {
		if s := strings.TrimSpace(v); s != "" {
			listUnsub = s
			break
		}
	}
	for _, v := range hdr.Values("List-Unsubscribe-Post") {
		if s := strings.TrimSpace(v); s != "" {
			listUnsubPost = s
			break
		}
	}
	dkimStatus := ExtractTrustedDKIMStatus(hdr.Values("Authentication-Results"), nil, fromAddress)

	otpCode, verifyURL := "", ""
	if direction == "inbound" {
		hints := append(accountRecipientHints(acc), toAddress, deliveredTo)
		otpCode = otp.ExtractWithHints(subject, textBody, htmlBody, hints...)
		verifyURL = otp.ExtractVerifyURL(subject, textBody, htmlBody)
	}
	rawSize := int64(len(textBody) + len(htmlBody))
	calendarEvents := make([]store.CalendarEventInput, 0)
	if direction == "inbound" {
		if ev := extractLinkMeetingEvent(subject, textBody, htmlBody, receivedAt); ev != nil {
			calendarEvents = append(calendarEvents, *ev)
		}
	}

	return store.MessageInsert{
		AccountID:           acc.ID,
		Mailbox:             spec.Mailbox,
		UID:                 0,
		MessageID:           strings.TrimSpace(msg.InternetMessageID),
		Subject:             subject,
		FromName:            fromName,
		FromAddress:         fromAddress,
		ToAddress:           toAddress,
		CcAddress:           ccAddress,
		ReplyTo:             replyTo,
		InReplyTo:           inReplyTo,
		References:          references,
		DeliveredTo:         deliveredTo,
		ReceivedAt:          receivedAt,
		IsRead:              isRead,
		IsStarred:           isStarred,
		HasAttachments:      msg.HasAttachments != nil && *msg.HasAttachments,
		HasAttachmentsKnown: msg.HasAttachments != nil,
		Snippet:             snippet,
		TextBody:            textBody,
		HTMLBody:            htmlBody,
		OTPCode:             otpCode,
		VerifyURL:           verifyURL,
		Direction:           direction,
		RawSize:             rawSize,
		ListUnsubscribe:     listUnsub,
		ListUnsubscribePost: listUnsubPost,
		DKIMStatus:          dkimStatus,
		Transport:           "graph",
		RemoteID:            strings.TrimSpace(msg.ID),
		CalendarEvents:      calendarEvents,
	}
}

func (w *AccountWorker) fetchGraphAttachmentsBatch(ctx context.Context, gc *graphClient, msgIDs []string) (map[string][]graphAttachmentMeta, error) {
	out := make(map[string][]graphAttachmentMeta, len(msgIDs))
	if len(msgIDs) == 0 {
		return out, nil
	}
	if len(msgIDs) > graphMaxBatchRequests {
		msgIDs = msgIDs[:graphMaxBatchRequests]
	}
	type batchRequest struct {
		ID     string `json:"id"`
		Method string `json:"method"`
		URL    string `json:"url"`
	}
	requests := make([]batchRequest, 0, len(msgIDs))
	for i, msgID := range msgIDs {
		requests = append(requests, batchRequest{
			ID:     strconv.Itoa(i),
			Method: http.MethodGet,
			// contentId 属于 fileAttachment 派生类型，不能直接在 microsoft.graph.attachment 集合上 $select；
			// 先批量取基础元数据，内联附件再单独补取 contentId，既避免真实 Graph 400，也避免为普通大附件拖回 contentBytes。
			URL: "/me/messages/" + url.PathEscape(msgID) + "/attachments?$select=id,name,contentType,size,isInline",
		})
	}
	resp, body, err := gc.doJSON(ctx, http.MethodPost, gc.apiURL("/$batch"), map[string]any{"requests": requests}, map[string]string{
		"Content-Type": "application/json",
	})
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("Graph $batch 附件元数据失败: %s", graphResponseError(resp.StatusCode, body))
	}
	var parsed struct {
		Responses []struct {
			ID     string          `json:"id"`
			Status int             `json:"status"`
			Body   json.RawMessage `json:"body"`
		} `json:"responses"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("解析 Graph $batch 响应失败: %w", err)
	}
	for _, r := range parsed.Responses {
		idx, convErr := strconv.Atoi(strings.TrimSpace(r.ID))
		if convErr != nil || idx < 0 || idx >= len(msgIDs) {
			continue
		}
		if r.Status < 200 || r.Status >= 300 || len(r.Body) == 0 {
			bodyText := strings.TrimSpace(string(r.Body))
			if len(bodyText) > 300 {
				bodyText = bodyText[:300]
			}
			if isGraphRetryableStatus(r.Status) {
				// $batch 外层 HTTP 200 时 retryablehttp 不会重试子请求；必须向上报错中止本页提交，避免 delta 游标推进后附件列表永久缺失
				return nil, fmt.Errorf("Graph $batch 附件元数据子请求暂时失败 message=%s status=%d", msgIDs[idx], r.Status)
			}
			log.Printf("[graph] 附件元数据批量请求失败 message=%s status=%d body=%s", msgIDs[idx], r.Status, bodyText)
			continue
		}
		var payload struct {
			Value []graphAttachmentMeta `json:"value"`
		}
		if uErr := json.Unmarshal(r.Body, &payload); uErr != nil {
			var encoded string
			if json.Unmarshal(r.Body, &encoded) == nil && encoded != "" {
				_ = json.Unmarshal([]byte(encoded), &payload)
			}
		}
		if len(payload.Value) == 0 {
			continue
		}
		for j := range payload.Value {
			meta := &payload.Value[j]
			if !meta.IsInline || strings.TrimSpace(meta.ContentID) != "" || strings.TrimSpace(meta.ID) == "" {
				continue
			}
			// 内联附件单独取一次详情以拿到 fileAttachment.contentId；不把 contentBytes 请求放进批量列表
			detailURL := gc.apiURL("/me/messages/" + url.PathEscape(msgIDs[idx]) + "/attachments/" + url.PathEscape(meta.ID))
			resp, detailBody, dErr := gc.doJSON(ctx, http.MethodGet, detailURL, nil, nil)
			if dErr != nil {
				return nil, fmt.Errorf("Graph 内联附件详情补取失败 message=%s attachment=%s: %w", msgIDs[idx], meta.ID, dErr)
			}
			if resp == nil || resp.StatusCode < 200 || resp.StatusCode >= 300 {
				status := 0
				if resp != nil {
					status = resp.StatusCode
				}
				if isGraphRetryableStatus(status) {
					return nil, fmt.Errorf("Graph 内联附件详情子请求暂时失败 message=%s attachment=%s status=%d", msgIDs[idx], meta.ID, status)
				}
				log.Printf("[graph] 内联附件详情补取失败 message=%s attachment=%s status=%d", msgIDs[idx], meta.ID, status)
				continue
			}
			var detail graphAttachmentMeta
			if uErr := json.Unmarshal(detailBody, &detail); uErr != nil {
				log.Printf("[graph] 解析内联附件详情失败 message=%s attachment=%s err=%v", msgIDs[idx], meta.ID, uErr)
				continue
			}
			if detail.ContentID != "" {
				meta.ContentID = detail.ContentID
			}
			if detail.ContentType != "" && meta.ContentType == "" {
				meta.ContentType = detail.ContentType
			}
			if detail.Name != "" && meta.Name == "" {
				meta.Name = detail.Name
			}
		}
		out[msgIDs[idx]] = payload.Value
	}
	return out, nil
}

func (w *AccountWorker) buildGraphAttachmentInsert(ctx context.Context, gc *graphClient, acc *store.Account, msgID string, meta graphAttachmentMeta) store.Attachment {
	name := sanitizeFilename(strings.TrimSpace(meta.Name))
	if name == "" {
		name = "attachment"
	}
	att := store.Attachment{
		PartID:          meta.ID,
		Filename:        name,
		ContentType:     sanitizeGraphContentType(meta.ContentType),
		ContentID:       strings.Trim(strings.TrimSpace(meta.ContentID), "<> "),
		IsInline:        meta.IsInline,
		Size:            meta.Size,
		Transport:       "graph",
		MessageRemoteID: msgID,
		RemoteAttID:     meta.ID,
	}
	if meta.IsInline && meta.Size > 0 && meta.Size < graphInlineCacheMaxBytes && strings.TrimSpace(w.attachmentsDir) != "" {
		if localPath, err := w.downloadGraphInlineAttachment(ctx, gc, acc, msgID, meta); err == nil {
			att.LocalPath = localPath
		}
	}
	return att
}

func graphShortHash(input string) string {
	sum := sha256.Sum256([]byte(input))
	return hex.EncodeToString(sum[:8])
}

func saveGraphStreamToControlledFile(dir, filename string, resp *http.Response, maxBytes int64) (string, int64, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", 0, err
	}
	tmp, err := os.CreateTemp(dir, ".graph-dl-*")
	if err != nil {
		return "", 0, err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		_ = tmp.Close()
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	written, copyErr := io.Copy(tmp, io.LimitReader(resp.Body, maxBytes+1))
	if copyErr != nil {
		return "", 0, copyErr
	}
	if written > maxBytes {
		return "", 0, ErrAttachmentTooLarge
	}
	if err := tmp.Chmod(0o600); err != nil {
		return "", 0, err
	}
	if err := tmp.Close(); err != nil {
		return "", 0, err
	}
	finalPath := filepath.Join(dir, filename)
	if !isPathWithinDir(finalPath, dir) {
		return "", 0, ErrAttachmentPathOutsideDir
	}
	if err := os.Rename(tmpName, finalPath); err != nil {
		return "", 0, err
	}
	cleanup = false
	return finalPath, written, nil
}

func (w *AccountWorker) downloadGraphInlineAttachment(ctx context.Context, gc *graphClient, acc *store.Account, msgID string, meta graphAttachmentMeta) (string, error) {
	if gc == nil || acc == nil {
		return "", errors.New("Graph 内联附件下载参数无效")
	}
	dir := strings.TrimSpace(w.attachmentsDir)
	if dir == "" {
		return "", errors.New("附件缓存目录未配置")
	}
	rawURL := gc.apiURL("/me/messages/" + url.PathEscape(msgID) + "/attachments/" + url.PathEscape(meta.ID) + "/$value")
	resp, err := gc.getStream(ctx, rawURL, graphRequestTimeout)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		return "", fmt.Errorf("Graph 内联附件下载失败: %s", graphResponseError(resp.StatusCode, body))
	}
	safeName := sanitizeFilename(strings.TrimSpace(meta.Name))
	if safeName == "" {
		safeName = "inline.bin"
	}
	filename := fmt.Sprintf("%d_graph_%s_%s", acc.ID, graphShortHash(msgID+":"+meta.ID), safeName)
	localPath, _, err := saveGraphStreamToControlledFile(dir, filename, resp, graphInlineCacheMaxBytes)
	return localPath, err
}

func (w *AccountWorker) softDeleteLocalMessageByRemoteID(accountID int64, mailbox, remoteID string) error {
	if accountID <= 0 || strings.TrimSpace(remoteID) == "" {
		return nil
	}
	_, err := w.store.SoftDeleteMessageByRemoteID(accountID, mailbox, remoteID)
	return err
}

// ---- Graph On-Demand Attachment ----

func (m *Manager) fetchAttachmentFromGraph(ctx context.Context, att *store.Attachment) (string, error) {
	if att == nil {
		return "", fmt.Errorf("附件参数不能为空")
	}
	if att.Size > maxOnDemandAttachmentBytes {
		return "", fmt.Errorf("%w（%d 字节，上限 %d MB）", ErrAttachmentTooLarge, att.Size, maxOnDemandAttachmentBytes/(1024*1024))
	}
	if strings.TrimSpace(att.MessageRemoteID) == "" || strings.TrimSpace(att.RemoteAttID) == "" {
		return "", fmt.Errorf("附件缺少 Graph 远端定位信息")
	}
	dir := strings.TrimSpace(m.attachmentsDir)
	if dir == "" {
		return "", errors.New("附件缓存目录未配置")
	}
	releaseSlot, err := m.acquireAttachmentFetchSlot(ctx)
	if err != nil {
		return "", err
	}
	defer releaseSlot()

	acc, err := m.store.GetAccount(att.AccountID)
	if err != nil {
		return "", err
	}
	gc, err := m.newGraphClient(ctx, acc)
	if err != nil {
		return "", err
	}
	rawURL := gc.apiURL("/me/messages/" + url.PathEscape(att.MessageRemoteID) + "/attachments/" + url.PathEscape(att.RemoteAttID) + "/$value")
	resp, err := gc.getStream(ctx, rawURL, graphAttachmentDownloadTimeout)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		return "", fmt.Errorf("Graph 附件下载失败: %s", graphResponseError(resp.StatusCode, body))
	}
	safeName := sanitizeFilename(strings.TrimSpace(att.Filename))
	if safeName == "" {
		safeName = "attachment.bin"
	}
	idPart := strconv.FormatInt(att.ID, 10)
	if att.ID <= 0 {
		idPart = graphShortHash(att.MessageRemoteID + ":" + att.RemoteAttID)
	}
	filename := fmt.Sprintf("%d_graph_%s_%s", acc.ID, idPart, safeName)
	localPath, written, err := saveGraphStreamToControlledFile(dir, filename, resp, maxOnDemandAttachmentBytes)
	if err != nil {
		return "", err
	}
	if att.ID > 0 && m.store != nil {
		if err := m.store.UpdateAttachmentLocalPath(att.ID, localPath, written); err != nil {
			_ = os.Remove(localPath)
			return "", err
		}
	}
	return localPath, nil
}

// ---- Graph Flag Queue ----

type graphFlagJob struct {
	targets []store.MessageFlagTarget
	flag    imap.Flag
	add     bool
}

type graphFlagQueue struct {
	m         *Manager
	ch        chan graphFlagJob
	startOnce sync.Once
}

func newGraphFlagQueue(m *Manager) *graphFlagQueue {
	return &graphFlagQueue{
		m:  m,
		ch: make(chan graphFlagJob, 256),
	}
}

func (q *graphFlagQueue) EnqueueFlagUpdate(targets []store.MessageFlagTarget, flag imap.Flag, add bool) {
	if len(targets) == 0 {
		return
	}
	copied := make([]store.MessageFlagTarget, len(targets))
	copy(copied, targets)
	job := graphFlagJob{targets: copied, flag: flag, add: add}
	q.startOnce.Do(func() { obs.GoCritical(nil, "graph_flag_loop", func() { q.loop() }) })
	select {
	case q.ch <- job:
	default:
		obs.Go(nil, "graph_flag_run_job", func() { q.runJob(job) })
	}
}

func (q *graphFlagQueue) queueContext() context.Context {
	if q != nil && q.m != nil && q.m.ctx != nil {
		return q.m.ctx
	}
	return context.Background()
}

func (q *graphFlagQueue) loop() {
	ctx := q.queueContext()
	for {
		select {
		case <-ctx.Done():
			return
		case job := <-q.ch:
			q.runJobWithContext(ctx, job)
		}
	}
}

func (q *graphFlagQueue) runJob(job graphFlagJob) {
	q.runJobWithContext(q.queueContext(), job)
}

func (q *graphFlagQueue) runJobWithContext(ctx context.Context, job graphFlagJob) {
	if q == nil || q.m == nil || len(job.targets) == 0 {
		return
	}
	if err := q.m.applyGraphFlagUpdate(ctx, job.targets, job.flag, job.add); err != nil {
		log.Printf("[graph-flag] 远端 Flag 回写失败 flag=%v add=%v: %v", job.flag, job.add, err)
	}
}

// probeMicrosoftGraphInbox 返回 (结果, 是否适用于 Graph 探活, 错误)。
// 当账号明确属于 Microsoft Graph 上下文但探活失败时，第二个返回值必须为 true 并携带错误，
// 让调用方得以区分「不适用」与「失败」，避免显式 preferred_transport=graph 时静默跌落 IMAP。
func (m *Manager) probeMicrosoftGraphInbox(ctx context.Context, acc *store.Account, routeDesc, authType string, start time.Time) (TestConnectionResult, bool, error) {
	if acc == nil || acc.ID <= 0 || !isMicrosoftOAuthAccount(acc) {
		return TestConnectionResult{}, false, nil
	}
	gc, err := m.newGraphClient(ctx, acc)
	if err != nil {
		return TestConnectionResult{}, true, err
	}
	return m.probeMicrosoftGraphInboxWithClient(ctx, gc, routeDesc, authType, start)
}

// probeMicrosoftGraphInboxWithToken 使用内存态 Graph Access Token 探活收件箱（供未入库行内 OAuth2 测试连接）
func (m *Manager) probeMicrosoftGraphInboxWithToken(ctx context.Context, acc *store.Account, token, routeDesc, authType string, start time.Time) (TestConnectionResult, bool, error) {
	if acc == nil {
		return TestConnectionResult{}, false, nil
	}
	gc, err := m.newGraphClientWithToken(acc, token)
	if err != nil {
		return TestConnectionResult{}, true, err
	}
	return m.probeMicrosoftGraphInboxWithClient(ctx, gc, routeDesc, authType, start)
}

func (m *Manager) probeMicrosoftGraphInboxWithClient(ctx context.Context, gc *graphClient, routeDesc, authType string, start time.Time) (TestConnectionResult, bool, error) {
	if gc == nil {
		return TestConnectionResult{}, false, nil
	}
	resp, body, err := gc.doJSON(ctx, http.MethodGet, gc.apiURL("/me/mailFolders/inbox"), nil, nil)
	if err != nil {
		return TestConnectionResult{}, true, fmt.Errorf("Microsoft Graph 请求失败: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return TestConnectionResult{}, true, fmt.Errorf("Microsoft Graph 探活失败 (%d): %s", resp.StatusCode, graphResponseError(resp.StatusCode, body))
	}
	var folder struct {
		TotalItemCount  int64 `json:"totalItemCount"`
		UnreadItemCount int64 `json:"unreadItemCount"`
	}
	if err := json.Unmarshal(body, &folder); err != nil {
		return TestConnectionResult{}, true, fmt.Errorf("解析 Microsoft Graph 收件箱统计失败: %w", err)
	}
	count := folder.TotalItemCount
	if count < 0 {
		count = 0
	}
	return TestConnectionResult{
		Success:        true,
		MessageCount:   uint32(count),
		LatencyMs:      time.Since(start).Milliseconds(),
		EffectiveRoute: routeDesc,
		AuthType:       authType,
		TransportUsed:  "graph_api",
	}, true, nil
}

func graphFolderIDForMailbox(mailbox string) string {
	switch strings.ToLower(strings.TrimSpace(mailbox)) {
	case "junk", "junkemail", "spam":
		return "junkemail"
	case "sent", "sentitems":
		return "sentitems"
	default:
		return "inbox"
	}
}

func (m *Manager) applyGraphFlagUpdate(ctx context.Context, targets []store.MessageFlagTarget, flag imap.Flag, add bool) error {
	if len(targets) == 0 {
		return nil
	}
	clients := make(map[int64]*graphClient)
	getClient := func(accountID int64) (*graphClient, error) {
		if gc, ok := clients[accountID]; ok {
			return gc, nil
		}
		acc, err := m.store.GetAccount(accountID)
		if err != nil {
			return nil, err
		}
		gc, err := m.newGraphClient(ctx, acc)
		if err != nil {
			return nil, err
		}
		clients[accountID] = gc
		return gc, nil
	}

	var errs []error
	jsonHeaders := map[string]string{"Content-Type": "application/json"}
	for _, target := range targets {
		remoteID := strings.TrimSpace(target.RemoteID)
		if target.AccountID <= 0 || remoteID == "" {
			continue
		}
		gc, err := getClient(target.AccountID)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		msgURL := gc.apiURL("/me/messages/" + url.PathEscape(remoteID))
		switch flag {
		case imap.FlagSeen:
			resp, body, rErr := gc.doJSON(ctx, http.MethodPatch, msgURL, map[string]any{"isRead": add}, jsonHeaders)
			if rErr != nil {
				errs = append(errs, rErr)
				continue
			}
			if resp.StatusCode < 200 || resp.StatusCode >= 300 {
				errs = append(errs, fmt.Errorf("Graph 标记已读失败: %s", graphResponseError(resp.StatusCode, body)))
			}
		case imap.FlagFlagged:
			flagStatus := "notFlagged"
			if add {
				flagStatus = "flagged"
			}
			resp, body, rErr := gc.doJSON(ctx, http.MethodPatch, msgURL, map[string]any{
				"flag": map[string]any{"flagStatus": flagStatus},
			}, jsonHeaders)
			if rErr != nil {
				errs = append(errs, rErr)
				continue
			}
			if resp.StatusCode < 200 || resp.StatusCode >= 300 {
				errs = append(errs, fmt.Errorf("Graph 更新星标失败: %s", graphResponseError(resp.StatusCode, body)))
			}
		case imap.FlagDeleted:
			destinationID := "inbox"
			if add {
				destinationID = "deleteditems"
			} else {
				destinationID = graphFolderIDForMailbox(target.Mailbox)
			}
			resp, body, rErr := gc.doJSON(ctx, http.MethodPost, msgURL+"/move", map[string]any{"destinationId": destinationID}, jsonHeaders)
			if rErr != nil {
				errs = append(errs, rErr)
				continue
			}
			if add && resp.StatusCode == http.StatusNotFound {
				continue
			}
			if resp.StatusCode < 200 || resp.StatusCode >= 300 {
				errs = append(errs, fmt.Errorf("Graph 移动邮件失败: %s", graphResponseError(resp.StatusCode, body)))
			}
		}
	}
	return errors.Join(errs...)
}
