package mail

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/otp"
	"mailbox-hub/internal/store"
)

// SecretBytes 承载内存中的明文凭据字节切片，格式化/日志/JSON 序列化一律脱敏输出 [REDACTED]。
// 调用方应在使用结束后 defer Wipe() 物理清零底层字节，避免明文长期驻留内存。
type SecretBytes []byte

const redactedPlaceholder = "[REDACTED]"

func (s SecretBytes) String() string {
	return redactedPlaceholder
}

func (s SecretBytes) GoString() string {
	return redactedPlaceholder
}

func (s SecretBytes) LogValue() slog.Value {
	return slog.StringValue(redactedPlaceholder)
}

func (s SecretBytes) MarshalJSON() ([]byte, error) {
	return []byte("\"[REDACTED]\""), nil
}

// Wipe 使用内置 clear 将底层字节全部清零
func (s SecretBytes) Wipe() {
	if len(s) > 0 {
		clear(s)
	}
}

// UnsafeString 仅用于拨号认证等必须传入 string 的调用点，切勿写入日志或持久化。
func (s SecretBytes) UnsafeString() string {
	return string(s)
}

var (
	reSensitiveJWT           = regexp.MustCompile(`eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]*`)
	reSensitiveMSRefresh     = regexp.MustCompile(`(?:M\.[A-Za-z0-9._\-*]{16,}|[01]\.A[A-Za-z0-9._\-]{20,})`)
	reSensitiveGoogleRefresh = regexp.MustCompile(`1//[A-Za-z0-9_\-]{16,}`)
	reSensitiveGoogleAccess  = regexp.MustCompile(`ya29\.[A-Za-z0-9._\-]+`)
	reSensitiveGoogleSecret  = regexp.MustCompile(`GOCSPX-[A-Za-z0-9_\-]+`)
	reSensitiveBearer        = regexp.MustCompile(`(?i)bearer\s+[A-Za-z0-9._\-~+/]{16,}=*`)
	reSensitiveTokenParam    = regexp.MustCompile(`(?i)(?:refresh_token|access_token|client_secret|authtoken)=[^&\s]+`)
)

// SanitizeSensitiveError 将错误文本中可能回显的 URL 敏感参数、JWT、RefreshToken、ClientSecret 统一脱敏
func SanitizeSensitiveError(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		op := strings.TrimSpace(urlErr.Op)
		inner := SanitizeSensitiveError(urlErr.Err)
		if inner == "" && strings.TrimSpace(urlErr.URL) != "" {
			if u, pErr := url.Parse(urlErr.URL); pErr == nil && u.Host != "" {
				inner = u.Scheme + "://" + u.Host
			}
		}
		msg = strings.TrimSpace(strings.TrimSpace(op + " " + inner))
		if msg == "" {
			msg = "网络请求失败"
		}
	}
	msg = reSensitiveJWT.ReplaceAllString(msg, redactedPlaceholder)
	msg = reSensitiveMSRefresh.ReplaceAllString(msg, redactedPlaceholder)
	msg = reSensitiveGoogleRefresh.ReplaceAllString(msg, redactedPlaceholder)
	msg = reSensitiveGoogleAccess.ReplaceAllString(msg, redactedPlaceholder)
	msg = reSensitiveGoogleSecret.ReplaceAllString(msg, redactedPlaceholder)
	msg = reSensitiveBearer.ReplaceAllString(msg, "Bearer "+redactedPlaceholder)
	msg = reSensitiveTokenParam.ReplaceAllString(msg, redactedPlaceholder)
	return msg
}

// EphemeralMessageItem 无痕快查单封邮件只读快照（仅纯文本与附件文件名元数据，绝不返回 HTML）
type EphemeralMessageItem struct {
	RemoteID        string   `json:"remote_id"`
	Subject         string   `json:"subject"`
	FromName        string   `json:"from_name"`
	FromAddress     string   `json:"from_address"`
	ToAddress       string   `json:"to_address"`
	ReceivedAt      string   `json:"received_at"`
	IsRead          bool     `json:"is_read"`
	Snippet         string   `json:"snippet"`
	TextBody        string   `json:"text_body"`
	OTPCode         string   `json:"otp_code,omitempty"`
	VerifyURL       string   `json:"verify_url,omitempty"`
	HasAttachments  bool     `json:"has_attachments"`
	AttachmentNames []string `json:"attachment_names,omitempty"`
}

// EphemeralAccountResult 单个邮箱的无痕快查结果
type EphemeralAccountResult struct {
	Index          int                    `json:"index"`
	Email          string                 `json:"email"`
	Success        bool                   `json:"success"`
	TransportUsed  string                 `json:"transport_used,omitempty"`
	EffectiveRoute string                 `json:"effective_route,omitempty"`
	LatencyMs      int64                  `json:"latency_ms"`
	InboxTotal     uint32                 `json:"inbox_total"`
	Messages       []EphemeralMessageItem `json:"messages"`
	Error          string                 `json:"error,omitempty"`
}

const (
	ephemeralMaxTextPartBytes = 256 * 1024
	ephemeralMaxTextBodyBytes = 64 * 1024
	ephemeralDefaultMsgLimit  = 5
	ephemeralHardMsgLimit     = 10
	ephemeralFetchTimeout     = 20 * time.Second
)

// PreviewEphemeralAccount 以内存直连方式只读拉取指定邮箱收件箱最新 limit 封邮件。
// 物理零落盘：绝不写 SQLite、绝不落盘附件或临时文件，也不修改远端 \Seen 未读状态。
func (m *Manager) PreviewEphemeralAccount(ctx context.Context, in TestConnectionInput, perAccountLimit int) EphemeralAccountResult {
	start := time.Now()
	result := EphemeralAccountResult{Messages: []EphemeralMessageItem{}}

	limit := perAccountLimit
	if limit <= 0 {
		limit = ephemeralDefaultMsgLimit
	}
	if limit > ephemeralHardMsgLimit {
		limit = ephemeralHardMsgLimit
	}

	email := strings.ToLower(strings.TrimSpace(in.Email))
	result.Email = email

	rawAuthType := strings.TrimSpace(in.AuthType)
	if rawAuthType == "" {
		if strings.TrimSpace(in.OAuthTicket) != "" || strings.TrimSpace(in.OAuthRefreshToken) != "" {
			rawAuthType = store.AuthTypeOAuth2
		} else {
			rawAuthType = store.AuthTypePassword
		}
	}
	authType, authErr := store.NormalizeAuthType(rawAuthType)
	if authErr != nil {
		result.Error = authErr.Error()
		result.LatencyMs = time.Since(start).Milliseconds()
		return result
	}

	if ticket := strings.TrimSpace(in.OAuthTicket); ticket != "" {
		if _, resolvedEmail, tErr := m.PeekOAuthTicket(ticket); tErr == nil && resolvedEmail != "" {
			if email == "" {
				email = strings.ToLower(strings.TrimSpace(resolvedEmail))
				result.Email = email
			}
		}
	}

	preset := InferPreset(email)
	inIMAPHost := strings.TrimSpace(in.IMAPHost)
	defaultBlindCustomHost := ""
	if dom := extractEmailDomain(email); dom != "" {
		defaultBlindCustomHost = "imap." + dom
	}
	if preset.Provider == "custom" &&
		(inIMAPHost == "" || (defaultBlindCustomHost != "" && strings.EqualFold(inIMAPHost, defaultBlindCustomHost))) {
		mxPreset := ResolvePresetWithMX(ctx, email)
		if mxPreset.DetectedViaMX && mxPreset.ForwardingOnlyHint != "" && inIMAPHost == "" {
			result.Error = mxPreset.ForwardingOnlyHint
			result.LatencyMs = time.Since(start).Milliseconds()
			return result
		}
		if mxPreset.DetectedViaMX && mxPreset.IMAPHost != "" && !strings.EqualFold(mxPreset.IMAPHost, defaultBlindCustomHost) {
			preset = mxPreset
			if strings.EqualFold(inIMAPHost, defaultBlindCustomHost) {
				inIMAPHost = ""
			}
		}
	}
	provider := strings.TrimSpace(in.Provider)
	if provider == "" || (provider == "custom" && preset.DetectedViaMX && preset.Provider != "custom") {
		provider = preset.Provider
	}
	host := inIMAPHost
	if host == "" {
		host = preset.IMAPHost
	}
	port := in.IMAPPort
	if port <= 0 {
		port = preset.IMAPPort
	}
	proxyMode := strings.ToLower(strings.TrimSpace(in.ProxyMode))
	if proxyMode == "" {
		proxyMode = preset.DefaultProxyMode
	}
	switch proxyMode {
	case "auto_proxy", "direct", "custom":
	default:
		result.Error = fmt.Sprintf("不支持的代理模式 %q（仅支持 auto_proxy / direct / custom）", in.ProxyMode)
		result.LatencyMs = time.Since(start).Milliseconds()
		return result
	}
	customProxy := strings.TrimSpace(in.CustomProxy)
	if proxyMode == "custom" && customProxy == "" {
		result.Error = "单独指定代理模式下必须填写自定义代理地址"
		result.LatencyMs = time.Since(start).Milliseconds()
		return result
	}
	if customProxy != "" {
		normProxy, pErr := ValidateProxyURL(customProxy)
		if pErr != nil {
			result.Error = SanitizeSensitiveError(pErr)
			result.LatencyMs = time.Since(start).Milliseconds()
			return result
		}
		customProxy = normProxy
	}

	settings, _ := m.store.GetSettings()
	proxyUsed := ResolveEffectiveProxy(proxyMode, customProxy, settings.GlobalProxy)
	routeDesc := "本机直连 (DIRECT)"
	if proxyUsed != "" {
		routeDesc = fmt.Sprintf("代理隧道 (%s)", RedactProxyURL(proxyUsed))
	}
	result.EffectiveRoute = routeDesc

	pwdSecret := SecretBytes(crypto.NormalizeSecret(provider, in.Password))
	refreshSecret := SecretBytes(strings.TrimSpace(in.OAuthRefreshToken))
	clientSecretSecret := SecretBytes(strings.TrimSpace(in.OAuthClientSecret))
	var tokenSecret SecretBytes
	defer func() {
		pwdSecret.Wipe()
		refreshSecret.Wipe()
		clientSecretSecret.Wipe()
		tokenSecret.Wipe()
	}()

	fail := func(msg string) EphemeralAccountResult {
		result.Success = false
		result.Error = SanitizeSensitiveError(errors.New(msg))
		result.LatencyMs = time.Since(start).Milliseconds()
		if result.Messages == nil {
			result.Messages = []EphemeralMessageItem{}
		}
		return result
	}

	preferredTransport := strings.ToLower(strings.TrimSpace(in.PreferredTransport))
	oauthProvider := strings.ToLower(strings.TrimSpace(in.OAuthProvider))
	domain := extractEmailDomain(email)
	isMSContext := provider == "outlook" || provider == "microsoft" ||
		oauthProvider == "microsoft" || oauthProvider == "outlook" ||
		IsPersonalMicrosoftDomain(domain) ||
		strings.HasSuffix(domain, ".onmicrosoft.com") ||
		strings.HasSuffix(domain, ".partner.onmschina.cn") ||
		domain == "partner.outlook.cn" ||
		isMicrosoftOfficialIMAPHost(host)

	inlineInput := func() store.AccountInput {
		return store.AccountInput{
			Email:             email,
			Provider:          provider,
			ProxyMode:         proxyMode,
			CustomProxy:       customProxy,
			AuthType:          store.AuthTypeOAuth2,
			OAuthTicket:       in.OAuthTicket,
			OAuthProvider:     in.OAuthProvider,
			OAuthClientID:     in.OAuthClientID,
			OAuthClientSecret: clientSecretSecret.UnsafeString(),
			OAuthTenant:       in.OAuthTenant,
			OAuthRefreshToken: refreshSecret.UnsafeString(),
			OAuthAccessToken:  tokenSecret.UnsafeString(),
			OAuthScope:        in.OAuthScope,
			OAuthExpiresAt:    in.OAuthExpiresAt,
		}
	}

	resolveOAuthToken := func(forceRefresh bool) error {
		tmpIn := inlineInput()
		cred, rErr := m.ResolveOAuthCredentialsFromInput(ctx, &tmpIn, forceRefresh)
		if rErr != nil {
			return rErr
		}
		if email == "" && strings.TrimSpace(tmpIn.Email) != "" {
			email = strings.ToLower(strings.TrimSpace(tmpIn.Email))
			result.Email = email
		}
		if cred.RefreshToken != "" {
			refreshSecret.Wipe()
			refreshSecret = SecretBytes(cred.RefreshToken)
		}
		if cred.AccessToken != "" {
			tokenSecret.Wipe()
			tokenSecret = SecretBytes(cred.AccessToken)
		}
		return nil
	}

	graphAttempted := false
	tryGraph := func() ([]EphemeralMessageItem, uint32, error) {
		graphAttempted = true
		tmpIn := inlineInput()
		cred, gErr := m.ResolveInlineMicrosoftGraphCredentials(ctx, &tmpIn)
		if gErr != nil {
			return nil, 0, gErr
		}
		if cred.RefreshToken != "" {
			refreshSecret.Wipe()
			refreshSecret = SecretBytes(cred.RefreshToken)
		}
		tokenSecret.Wipe()
		tokenSecret = SecretBytes(cred.GraphAccessToken)
		virtualAcc := &store.Account{
			Email:              email,
			Provider:           provider,
			IMAPHost:           host,
			IMAPPort:           port,
			AuthType:           store.AuthTypeOAuth2,
			OAuthProvider:      "microsoft",
			ProxyMode:          proxyMode,
			CustomProxy:        customProxy,
			PreferredTransport: preferredTransport,
		}
		return m.fetchEphemeralGraphMessages(ctx, virtualAcc, email, tokenSecret.UnsafeString(), limit)
	}

	if authType == store.AuthTypeOAuth2 && isMSContext && preferredTransport == "graph" {
		msgs, total, gErr := tryGraph()
		result.LatencyMs = time.Since(start).Milliseconds()
		if gErr == nil {
			result.Success = true
			result.TransportUsed = "graph_api"
			result.InboxTotal = total
			result.Messages = msgs
			return result
		}
		// 账号显式指定仅走 Graph：失败直接返回 Graph 错误，绝不静默跌落 IMAP 探测
		result.TransportUsed = "graph_api"
		result.Error = "Microsoft Graph 无痕快查失败: " + gErr.Error()
		return result
	}

	if authType == store.AuthTypeOAuth2 {
		oErr := resolveOAuthToken(false)
		if oErr == nil && !isTokenSuitableForOutlookIMAP(tokenSecret.UnsafeString(), "") {
			if fErr := resolveOAuthToken(true); fErr != nil && oErr == nil {
				oErr = fErr
			}
		}
		if oErr != nil {
			if IsOAuthAudienceOrIMAPBlockedError(oErr) && isMSContext && !graphAttempted {
				if msgs, total, gErr := tryGraph(); gErr == nil {
					result.Success = true
					result.TransportUsed = "graph_api"
					result.InboxTotal = total
					result.Messages = msgs
					result.LatencyMs = time.Since(start).Milliseconds()
					return result
				}
			}
			return fail(HumanizeError(provider, host, proxyUsed, oErr))
		}
	} else if len(pwdSecret) == 0 {
		result.Error = "请填写应用专用密码或客户端授权码"
		result.LatencyMs = time.Since(start).Milliseconds()
		return result
	}

	if email == "" {
		result.Error = "请填写邮箱地址"
		result.LatencyMs = time.Since(start).Milliseconds()
		return result
	}

	dialAndAuth := func() (*imapclient.Client, net.Conn, error) {
		c, raw, dErr := DialIMAPTLS(ctx, host, port, proxyUsed, nil)
		if dErr != nil {
			return nil, nil, dErr
		}
		if NeedsNeteaseID(provider, host) {
			_ = sendClientID(ctx, c, raw)
		}
		var loginErr error
		if authType == store.AuthTypeOAuth2 {
			loginErr = authenticateIMAPWithToken(ctx, raw, c, email, tokenSecret.UnsafeString())
		} else {
			loginErr = authenticateIMAPWithPassword(ctx, raw, c, email, pwdSecret.UnsafeString(), 15*time.Second)
		}
		if loginErr != nil {
			_ = raw.SetDeadline(time.Now().Add(2 * time.Second))
			_ = c.Close()
			return nil, nil, loginErr
		}
		return c, raw, nil
	}

	client, rawConn, err := dialAndAuth()
	if err != nil && authType == store.AuthTypeOAuth2 && ctx.Err() == nil && isLikelyOAuthIMAPRejection(err) {
		if rErr := resolveOAuthToken(true); rErr == nil {
			client, rawConn, err = dialAndAuth()
		}
	}
	if err != nil {
		if authType == store.AuthTypeOAuth2 && isMSContext && ctx.Err() == nil && !graphAttempted &&
			(IsOAuthAudienceOrIMAPBlockedError(err) || IsBasicAuthDisabled(err) || isLikelyOAuthIMAPRejection(err)) {
			if msgs, total, gErr := tryGraph(); gErr == nil {
				result.Success = true
				result.TransportUsed = "graph_api"
				result.InboxTotal = total
				result.Messages = msgs
				result.LatencyMs = time.Since(start).Milliseconds()
				return result
			}
		}
		return fail(HumanizeError(provider, host, proxyUsed, err))
	}
	defer func() {
		if rawConn != nil {
			_ = rawConn.SetDeadline(time.Now().Add(2 * time.Second))
		}
		if client != nil {
			_ = client.Close()
		}
	}()

	selectInbox := func() (*imap.SelectData, error) {
		var box *imap.SelectData
		sErr := runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
			var innerErr error
			box, innerErr = client.Select("INBOX", &imap.SelectOptions{ReadOnly: true}).Wait()
			return innerErr
		})
		if sErr != nil && IsUnsafeLoginNeedID(sErr) && !isClientClosed(client) {
			_ = sendClientID(ctx, client, rawConn)
			sErr = runWithConnTimeout(ctx, rawConn, 15*time.Second, func() error {
				var innerErr error
				box, innerErr = client.Select("INBOX", &imap.SelectOptions{ReadOnly: true}).Wait()
				return innerErr
			})
		}
		return box, sErr
	}
	mbox, selectErr := selectInbox()
	if selectErr != nil {
		if authType == store.AuthTypeOAuth2 && isMSContext && ctx.Err() == nil && !graphAttempted &&
			(IsOAuthAudienceOrIMAPBlockedError(selectErr) || IsOutlookMailboxNotConnected(selectErr) || IsBasicAuthDisabled(selectErr)) {
			if msgs, total, gErr := tryGraph(); gErr == nil {
				result.Success = true
				result.TransportUsed = "graph_api"
				result.InboxTotal = total
				result.Messages = msgs
				result.LatencyMs = time.Since(start).Milliseconds()
				return result
			}
		}
		return fail(HumanizeError(provider, host, proxyUsed, selectErr))
	}

	result.InboxTotal = mbox.NumMessages
	transportUsed := "imap_tls"
	if authType == store.AuthTypeOAuth2 {
		transportUsed = "imap_oauth2"
	}
	if mbox.NumMessages == 0 {
		result.Success = true
		result.TransportUsed = transportUsed
		result.LatencyMs = time.Since(start).Milliseconds()
		return result
	}

	requested := uint32(limit)
	if requested > mbox.NumMessages {
		requested = mbox.NumMessages
	}
	startSeq := mbox.NumMessages - requested + 1
	var seqSet imap.SeqSet
	seqSet.AddRange(startSeq, mbox.NumMessages)

	headerSec := &imap.FetchItemBodySection{Specifier: imap.PartSpecifierHeader, Peek: true}
	var bufs []*imapclient.FetchMessageBuffer
	fetchErr := runWithConnTimeout(ctx, rawConn, ephemeralFetchTimeout, func() error {
		var e error
		bufs, e = client.Fetch(seqSet, &imap.FetchOptions{
			UID:           true,
			Flags:         true,
			InternalDate:  true,
			RFC822Size:    true,
			BodyStructure: &imap.FetchItemBodyStructure{},
			BodySection:   []*imap.FetchItemBodySection{headerSec},
		}).Collect()
		return e
	})
	if fetchErr != nil {
		return fail(HumanizeError(provider, host, proxyUsed, fetchErr))
	}
	sort.Slice(bufs, func(i, j int) bool { return bufs[i].SeqNum > bufs[j].SeqNum })
	if uint32(len(bufs)) > requested {
		bufs = bufs[:requested]
	}
	msgs := make([]EphemeralMessageItem, 0, len(bufs))
	for _, buf := range bufs {
		item, mErr := m.buildEphemeralIMAPMessage(ctx, client, rawConn, buf, headerSec, email)
		if mErr != nil {
			return fail(HumanizeError(provider, host, proxyUsed, mErr))
		}
		msgs = append(msgs, item)
	}
	result.Success = true
	result.TransportUsed = transportUsed
	result.Messages = msgs
	result.LatencyMs = time.Since(start).Milliseconds()
	return result
}

func (m *Manager) buildEphemeralIMAPMessage(
	ctx context.Context,
	client *imapclient.Client,
	rawConn net.Conn,
	buf *imapclient.FetchMessageBuffer,
	headerSec *imap.FetchItemBodySection,
	email string,
) (EphemeralMessageItem, error) {
	item := EphemeralMessageItem{
		RemoteID: strconv.FormatUint(uint64(buf.UID), 10),
		IsRead:   hasIMAPFlag(buf.Flags, imap.FlagSeen),
	}
	headerBytes := buf.FindBodySection(headerSec)
	internalDate := buf.InternalDate
	headerParsed := ParseMessageHeader(headerBytes, internalDate, email)
	applyHeaderToEphemeralItem(&item, headerParsed)

	if buf.BodyStructure == nil {
		// 服务端未返回有效 BodyStructure 时，兜底仅拉取整信前 256KiB，attachmentsDir 传空串确保零落盘
		rawSec := &imap.FetchItemBodySection{
			Peek:    true,
			Partial: &imap.SectionPartial{Offset: 0, Size: ephemeralMaxTextPartBytes},
		}
		var oneSeq imap.SeqSet
		oneSeq.AddNum(buf.SeqNum)
		var fetched []*imapclient.FetchMessageBuffer
		fErr := runWithConnTimeout(ctx, rawConn, ephemeralFetchTimeout, func() error {
			var e error
			fetched, e = client.Fetch(oneSeq, &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{rawSec}}).Collect()
			return e
		})
		if fErr != nil {
			return item, fErr
		}
		if len(fetched) > 0 {
			raw := findMatchingPartSection(fetched[0], rawSec)
			if len(raw) > 0 {
				parsed, pErr := ParseRawMessage(raw, "", 0, uint32(buf.UID), internalDate, email)
				if pErr == nil && parsed != nil {
					applyParsedToEphemeralItem(&item, parsed, email)
				}
			}
		}
		return item, nil
	}

	textSpecs, atts := InspectBodyStructure(buf.BodyStructure)
	for _, a := range atts {
		if !a.IsInline {
			item.HasAttachments = true
		}
		if name := strings.TrimSpace(a.Filename); name != "" {
			item.AttachmentNames = append(item.AttachmentNames, name)
			item.HasAttachments = true
		}
	}
	if len(textSpecs) == 0 {
		return item, nil
	}

	sections := make([]*imap.FetchItemBodySection, 0, len(textSpecs))
	for _, sp := range textSpecs {
		sections = append(sections, &imap.FetchItemBodySection{
			Part:    sp.Path,
			Peek:    true,
			Partial: &imap.SectionPartial{Offset: 0, Size: ephemeralMaxTextPartBytes},
		})
	}
	var oneSeq imap.SeqSet
	oneSeq.AddNum(buf.SeqNum)
	var fetched []*imapclient.FetchMessageBuffer
	fErr := runWithConnTimeout(ctx, rawConn, ephemeralFetchTimeout, func() error {
		var e error
		fetched, e = client.Fetch(oneSeq, &imap.FetchOptions{UID: true, BodySection: sections}).Collect()
		return e
	})
	if fErr != nil {
		return item, fErr
	}
	var plainParts, htmlParts []string
	if len(fetched) > 0 {
		fb := fetched[0]
		for i, sp := range textSpecs {
			rawPart := findMatchingPartSection(fb, sections[i])
			if len(rawPart) == 0 {
				continue
			}
			decoded, dErr := DecodePartBytes(rawPart, sp.Encoding, sp.Charset)
			if dErr != nil {
				continue
			}
			text := decodeBytesWithCharsetHint(decoded, sp.Charset)
			if strings.TrimSpace(text) == "" {
				continue
			}
			if strings.EqualFold(sp.Media, "text/html") {
				htmlParts = append(htmlParts, text)
			} else {
				plainParts = append(plainParts, text)
			}
		}
	}
	plainBody := joinTrimmed(plainParts, "\n\n")
	htmlBody := joinTrimmed(htmlParts, "\n")
	textBody := plainBody
	if strings.TrimSpace(textBody) == "" && htmlBody != "" {
		textBody = otp.HTMLToPlainText(htmlBody)
	}
	item.Snippet = buildSnippet(textBody, htmlBody)
	item.TextBody = truncateUTF8BytesSafe(textBody, ephemeralMaxTextBodyBytes)
	item.OTPCode = otp.ExtractWithHints(item.Subject, textBody, htmlBody, email, item.ToAddress)
	item.VerifyURL = otp.ExtractVerifyURL(item.Subject, textBody, htmlBody)
	return item, nil
}

func applyHeaderToEphemeralItem(item *EphemeralMessageItem, parsed *ParsedMessage) {
	if item == nil || parsed == nil {
		return
	}
	item.Subject = parsed.Subject
	item.FromName = parsed.FromName
	item.FromAddress = parsed.FromAddress
	item.ToAddress = parsed.ToAddress
	if !parsed.ReceivedAt.IsZero() {
		item.ReceivedAt = parsed.ReceivedAt.UTC().Format(time.RFC3339)
	}
}

func applyParsedToEphemeralItem(item *EphemeralMessageItem, parsed *ParsedMessage, email string) {
	if item == nil || parsed == nil {
		return
	}
	applyHeaderToEphemeralItem(item, parsed)
	item.Snippet = parsed.Snippet
	item.TextBody = truncateUTF8BytesSafe(parsed.TextBody, ephemeralMaxTextBodyBytes)
	item.OTPCode = otp.ExtractWithHints(parsed.Subject, parsed.TextBody, parsed.HTMLBody, email, parsed.ToAddress)
	item.VerifyURL = otp.ExtractVerifyURL(parsed.Subject, parsed.TextBody, parsed.HTMLBody)
	item.HasAttachments = parsed.HasAttachments || len(parsed.Attachments) > 0
	for _, a := range parsed.Attachments {
		if name := strings.TrimSpace(a.Filename); name != "" {
			item.AttachmentNames = append(item.AttachmentNames, name)
		}
	}
}

func hasIMAPFlag(flags []imap.Flag, target imap.Flag) bool {
	for _, f := range flags {
		if strings.EqualFold(string(f), string(target)) {
			return true
		}
	}
	return false
}

func truncateUTF8BytesSafe(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) <= maxBytes {
		return s
	}
	b := []byte(s)[:maxBytes]
	for len(b) > 0 && !utf8.Valid(b) {
		b = b[:len(b)-1]
	}
	return string(b)
}

func (m *Manager) fetchEphemeralGraphMessages(
	ctx context.Context,
	acc *store.Account,
	email, accessToken string,
	limit int,
) ([]EphemeralMessageItem, uint32, error) {
	gc, err := m.newGraphClientWithToken(acc, accessToken)
	if err != nil {
		return nil, 0, err
	}
	q := url.Values{}
	q.Set("$top", strconv.Itoa(limit))
	q.Set("$orderby", "receivedDateTime desc")
	q.Set("$select", "id,subject,from,toRecipients,receivedDateTime,isRead,hasAttachments,bodyPreview,body")
	rawURL := gc.apiURL("/me/mailFolders/inbox/messages") + "?" + q.Encode()
	resp, body, err := gc.doJSON(ctx, http.MethodGet, rawURL, nil, map[string]string{
		"Prefer": `IdType="ImmutableId", outlook.body-content-type="text"`,
	})
	if err != nil {
		return nil, 0, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, 0, fmt.Errorf("Microsoft Graph 请求失败 (%d): %s", resp.StatusCode, graphResponseError(resp.StatusCode, body))
	}
	var payload struct {
		Value []struct {
			ID      string `json:"id"`
			Subject string `json:"subject"`
			From    struct {
				EmailAddress struct {
					Name    string `json:"name"`
					Address string `json:"address"`
				} `json:"emailAddress"`
			} `json:"from"`
			ToRecipients []struct {
				EmailAddress struct {
					Name    string `json:"name"`
					Address string `json:"address"`
				} `json:"emailAddress"`
			} `json:"toRecipients"`
			ReceivedDateTime string `json:"receivedDateTime"`
			IsRead           bool   `json:"isRead"`
			HasAttachments   bool   `json:"hasAttachments"`
			BodyPreview      string `json:"bodyPreview"`
			Body             struct {
				ContentType string `json:"contentType"`
				Content     string `json:"content"`
			} `json:"body"`
		} `json:"value"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, 0, err
	}
	msgs := make([]EphemeralMessageItem, 0, len(payload.Value))
	for _, mv := range payload.Value {
		content := mv.Body.Content
		htmlBody := ""
		textBody := content
		if strings.EqualFold(strings.TrimSpace(mv.Body.ContentType), "html") {
			htmlBody = content
			textBody = otp.HTMLToPlainText(content)
		}
		item := EphemeralMessageItem{
			RemoteID:       strings.TrimSpace(mv.ID),
			Subject:        mv.Subject,
			FromName:       strings.TrimSpace(mv.From.EmailAddress.Name),
			FromAddress:    strings.TrimSpace(mv.From.EmailAddress.Address),
			ReceivedAt:     strings.TrimSpace(mv.ReceivedDateTime),
			IsRead:         mv.IsRead,
			HasAttachments: mv.HasAttachments,
		}
		if len(mv.ToRecipients) > 0 {
			addrs := make([]string, 0, len(mv.ToRecipients))
			for _, r := range mv.ToRecipients {
				if a := strings.TrimSpace(r.EmailAddress.Address); a != "" {
					addrs = append(addrs, a)
				}
			}
			item.ToAddress = strings.Join(addrs, ", ")
		}
		snippet := buildSnippet(textBody, htmlBody)
		if strings.TrimSpace(snippet) == "" {
			snippet = strings.TrimSpace(mv.BodyPreview)
		}
		item.Snippet = snippet
		item.TextBody = truncateUTF8BytesSafe(textBody, ephemeralMaxTextBodyBytes)
		item.OTPCode = otp.ExtractWithHints(mv.Subject, textBody, htmlBody, email, item.ToAddress)
		item.VerifyURL = otp.ExtractVerifyURL(mv.Subject, textBody, htmlBody)
		msgs = append(msgs, item)
	}
	// 同步读取收件箱总数，避免 Graph 通道结果 InboxTotal 恒为 0；统计接口失败时回退为本次返回封数
	total := uint32(len(msgs))
	totalURL := gc.apiURL("/me/mailFolders/inbox") + "?$select=totalItemCount"
	if tResp, tBody, tErr := gc.doJSON(ctx, http.MethodGet, totalURL, nil, nil); tErr == nil && tResp.StatusCode >= 200 && tResp.StatusCode < 300 {
		var folder struct {
			TotalItemCount int64 `json:"totalItemCount"`
		}
		if json.Unmarshal(tBody, &folder) == nil && folder.TotalItemCount >= 0 {
			total = uint32(folder.TotalItemCount)
		}
	}
	return msgs, total, nil
}
