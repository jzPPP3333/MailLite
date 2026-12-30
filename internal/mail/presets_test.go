package mail

import (
	"context"
	"errors"
	"net"
	"strings"
	"testing"

	"github.com/emersion/go-imap/v2"
)

func TestOutlookBasicAuthDisabledDetectionAndHumanize(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{
			name: "microsoft imap basic auth disabled",
			err:  errors.New("imap: NO Basic authentication is disabled."),
			want: true,
		},
		{
			name: "microsoft imap error struct",
			err:  &imap.Error{Type: imap.StatusResponseTypeNo, Text: "Basic authentication is disabled."},
			want: true,
		},
		{
			name: "smtp client auth disabled",
			err:  errors.New("535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant"),
			want: true,
		},
		{
			name: "regular invalid credentials",
			err:  errors.New("imap: NO [AUTHENTICATIONFAILED] Invalid credentials"),
			want: false,
		},
		{
			name: "transient rate limit",
			err:  errors.New("NO Login fail. Too many connections from your IP"),
			want: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsBasicAuthDisabled(tc.err); got != tc.want {
				t.Fatalf("IsBasicAuthDisabled(%v) = %v, want %v", tc.err, got, tc.want)
			}
			if tc.want && !IsAuthFailure(tc.err) {
				t.Fatalf("IsAuthFailure(%v) must be true when basic auth is disabled so worker fuses", tc.err)
			}
		})
	}

	if !IsAuthFailure(errors.New("imap: NO AUTHENTICATE failed.")) {
		t.Fatalf("expected AUTHENTICATE failed to be classified as auth failure")
	}

	rawErr := errors.New("imap: NO Basic authentication is disabled.")
	msg := HumanizeError("outlook", "outlook.office365.com", "", rawErr)
	if !strings.Contains(msg, "OAuth2") || !strings.Contains(msg, "应用密码不可用") || !strings.Contains(msg, "Basic authentication is disabled") {
		t.Fatalf("unexpected humanized outlook basic auth error: %s", msg)
	}

	loginErr := errors.New("imap: NO LOGIN failed.")
	loginMsg := HumanizeError("outlook", "outlook.office365.com", "", loginErr)
	if !strings.Contains(loginMsg, "OAuth2") || !strings.Contains(loginMsg, "LOGIN failed") {
		t.Fatalf("unexpected humanized outlook login error: %s", loginMsg)
	}
}

func TestOutlookPresetReflectsOAuth2Policy(t *testing.T) {
	p := InferPreset("user@outlook.com")
	if p.Provider != "outlook" {
		t.Fatalf("expected outlook preset, got %q", p.Provider)
	}
	if strings.Contains(p.AuthURL, "account.live.com/proofs/manage/additional") {
		t.Fatalf("outlook preset must not point personal users to deprecated app password page: %s", p.AuthURL)
	}
	if !strings.Contains(p.Badge, "OAuth2") {
		t.Fatalf("expected outlook badge to mention OAuth2, got %q", p.Badge)
	}
	if !strings.Contains(p.AuthHint, "OAuth2") || p.SecondaryURL == "" {
		t.Fatalf("expected outlook hint and Microsoft policy secondary URL, got hint=%q secondary=%q", p.AuthHint, p.SecondaryURL)
	}
	if strings.Contains(strings.ToLower(p.SecondaryURL), "ismsaapp") {
		t.Fatalf("outlook preset secondary URL must not use deprecated isMSAApp deep link: %s", p.SecondaryURL)
	}
}

func TestPresetsBasicAuthAndTransientNoFalseFuse(t *testing.T) {
	// 宽泛出现 "modern authentication" 但未明确要求/拒绝时不应误判为基本认证禁用
	if IsBasicAuthDisabled(errors.New("notice: see docs about modern authentication rollout")) {
		t.Fatalf("generic mention of modern authentication must not trigger IsBasicAuthDisabled")
	}

	// 明确要求现代认证的短语应准确识别并触发认证失败熔断
	for _, msg := range []string{
		"imap: NO Modern authentication is required for this tenant",
		"imap: NO Account requires modern authentication",
		"imap: NO Modern authentication required.",
	} {
		err := errors.New(msg)
		if !IsBasicAuthDisabled(err) {
			t.Fatalf("expected IsBasicAuthDisabled=true for %q", msg)
		}
		if !IsAuthFailure(err) {
			t.Fatalf("expected IsAuthFailure=true for %q", msg)
		}
	}

	// imap.Error 临时状态码与 transient 关键词优先于 IsBasicAuthDisabled，防止误熔断
	transientCases := []error{
		&imap.Error{
			Type: imap.StatusResponseTypeNo,
			Code: imap.ResponseCodeUnavailable,
			Text: "Basic authentication is disabled temporarily",
		},
		errors.New("imap: NO temporarily unavailable: modern authentication is required, please try again later"),
		errors.New("imap: NO Server busy, Basic authentication is disabled check failed"),
	}
	for _, err := range transientCases {
		if IsAuthFailure(err) {
			t.Fatalf("transient error must not fuse worker: %v", err)
		}
	}

	// 强类型 OAuthError(ReauthRequired=true) 即使描述中含 "federated"/"corporate"（包含子串 "rate"），仍须准确熔断
	revoked := &OAuthError{
		Code:           "invalid_grant",
		Description:    "AADSTS70008: federated corporate user refresh token revoked",
		HTTPStatus:     400,
		ReauthRequired: true,
	}
	if !IsAuthFailure(revoked) {
		t.Fatalf("expected structured OAuthError(ReauthRequired=true) to classify as auth failure")
	}
	// 5xx/429 临时 OAuthError(ReauthRequired=false) 不得误熔断
	tempOAuth := &OAuthError{
		Code:           "temporarily_unavailable",
		Description:    "HTTP 503 service busy",
		HTTPStatus:     503,
		ReauthRequired: false,
	}
	if IsAuthFailure(tempOAuth) {
		t.Fatalf("expected transient OAuthError(ReauthRequired=false) not to classify as auth failure")
	}
}

func TestOutlookUserAuthenticatedButNotConnectedHumanize(t *testing.T) {
	rawErr := errors.New("imap: NO User is authenticated but not connected.")
	if !IsOutlookMailboxNotConnected(rawErr) {
		t.Fatalf("expected IsOutlookMailboxNotConnected=true")
	}
	msg := HumanizeError("outlook", "outlook.office365.com", "", rawErr)
	if !strings.Contains(msg, "允许设备和应用使用 IMAP") || !strings.Contains(msg, "User is authenticated but not connected") {
		t.Fatalf("unexpected humanized message: %s", msg)
	}
}

func TestComprehensiveProviderPresetsAndMXAutodiscover(t *testing.T) {
	// 1. 全球多国个人 Outlook / Hotmail / Live / MSN 后缀与世纪互联 / M365 企业云后缀
	for _, em := range []string{
		"user@outlook.jp",
		"user@outlook.co.uk",
		"user@outlook.com.au",
		"user@hotmail.co.uk",
		"user@hotmail.fr",
		"user@live.cn",
		"user@live.jp",
		"user@msn.cn",
	} {
		if !IsPersonalMicrosoftDomain(em) {
			t.Fatalf("expected IsPersonalMicrosoftDomain(%q)=true", em)
		}
		p := InferPreset(em)
		if p.Provider != "outlook" || p.IMAPHost != "outlook.office365.com" || !p.PersonalMicrosoft || p.RecommendedAuthType != "oauth2" {
			t.Fatalf("unexpected personal Microsoft preset for %q: %+v", em, p)
		}
	}

	m365Cloud := InferPreset("admin@contoso.onmicrosoft.com")
	if m365Cloud.Provider != "outlook" || m365Cloud.PersonalMicrosoft || m365Cloud.IMAPHost != "outlook.office365.com" {
		t.Fatalf("unexpected onmicrosoft.com preset: %+v", m365Cloud)
	}

	vianet := InferPreset("ops@corp.partner.onmschina.cn")
	if vianet.Provider != "outlook" || vianet.IMAPHost != "partner.outlook.cn" || vianet.DefaultProxyMode != "direct" {
		t.Fatalf("unexpected 21Vianet M365 preset: %+v", vianet)
	}

	// 2. 国内外主流细分域名精确匹配（严防阿里云个人邮误入企业邮、日本 Yahoo 误入国际 Yahoo）
	staticCases := []struct {
		email     string
		wantHost  string
		wantPort  int
		wantProxy string
		wantID    bool
	}{
		{"dev@aliyun.com", "imap.aliyun.com", 993, "direct", false},
		{"dev@qiye.aliyun.com", "imap.qiye.aliyun.com", 993, "direct", false},
		{"jp@yahoo.co.jp", "imap.mail.yahoo.co.jp", 993, "auto_proxy", false},
		{"uk@yahoo.co.uk", "imap.mail.yahoo.com", 993, "auto_proxy", false},
		{"us@aol.com", "imap.aol.com", 993, "auto_proxy", false},
		{"cn@zoho.com.cn", "imap.zoho.com.cn", 993, "direct", false},
		{"vip@vip.126.com", "imap.vip.126.com", 993, "direct", true},
		{"corp@qiye.163.com", "imap.qiye.163.com", 993, "direct", true},
		{"global@larksuite.com", "imap.larksuite.com", 993, "auto_proxy", false},
		{"user@sina.cn", "imap.sina.cn", 993, "direct", false},
		{"user@139.com", "imap.139.com", 993, "direct", false},
		{"user@189.cn", "imap.189.cn", 993, "direct", false},
		{"user@mail.ru", "imap.mail.ru", 993, "auto_proxy", false},
		{"user@gmx.de", "imap.gmx.net", 993, "auto_proxy", false},
		{"user@naver.com", "imap.naver.com", 993, "auto_proxy", false},
		{"sec@proton.me", "127.0.0.1", 1143, "direct", false},
		{"neo@linux.do", "mail.linux.do", 993, "auto_proxy", false},
	}
	for _, tc := range staticCases {
		p := InferPreset(tc.email)
		if p.IMAPHost != tc.wantHost || p.IMAPPort != tc.wantPort || p.DefaultProxyMode != tc.wantProxy {
			t.Fatalf("InferPreset(%q) = (%s:%d, %s), want (%s:%d, %s)",
				tc.email, p.IMAPHost, p.IMAPPort, p.DefaultProxyMode, tc.wantHost, tc.wantPort, tc.wantProxy)
		}
		if gotID := NeedsNeteaseID(p.Provider, p.IMAPHost); gotID != tc.wantID {
			t.Fatalf("NeedsNeteaseID(%q -> %s/%s) = %v, want %v", tc.email, p.Provider, p.IMAPHost, gotID, tc.wantID)
		}
	}

	// 3. DNS MX 企业自定义域名自动发现 + 纯转发路由预警 + 保留域名零外联守卫
	origLookup := mxLookupFunc
	mxCacheMu.Lock()
	mxCache = make(map[string]mxCacheEntry)
	mxCacheMu.Unlock()
	t.Cleanup(func() {
		mxLookupFunc = origLookup
		mxCacheMu.Lock()
		mxCache = make(map[string]mxCacheEntry)
		mxCacheMu.Unlock()
	})

	var lookupCalls int
	mockMX := map[string][]*net.MX{
		"gws-corp.io":      {{Host: "aspmx.l.google.com.", Pref: 1}},
		"m365-corp.io":     {{Host: "m365-corp-io.mail.protection.outlook.com.", Pref: 0}},
		"tx-corp.cn":       {{Host: "mxbiz1.qq.com.", Pref: 5}, {Host: "mxbiz2.qq.com.", Pref: 10}},
		"ali-corp.cn":      {{Host: "mxn.hichina.com.", Pref: 5}},
		"ntes-corp.cn":     {{Host: "qiye163mx01.mxmail.netease.com.", Pref: 10}},
		"icloud-dev.me":    {{Host: "mx01.mail.icloud.com.", Pref: 10}},
		"zoho-corp.io":     {{Host: "mx.zoho.com.", Pref: 10}},
		"ld-alias.org":     {{Host: "mail.linux.do.", Pref: 5}},
		"cf-forward.dev":   {{Host: "route1.mx.cloudflare.net.", Pref: 12}},
	}
	mxLookupFunc = func(_ context.Context, domain string) ([]*net.MX, error) {
		lookupCalls++
		if recs, ok := mockMX[domain]; ok {
			return recs, nil
		}
		return nil, errors.New("no mx")
	}

	// .test 保留后缀绝不触发外部 DNS 查询
	_ = ResolvePresetWithMX(context.Background(), "ci@company.test")
	if lookupCalls != 0 {
		t.Fatalf("reserved .test domain must not trigger MX lookup, calls=%d", lookupCalls)
	}

	mxAssertions := []struct {
		email        string
		wantProvider string
		wantHost     string
		wantProxy    string
		wantForward  bool
	}{
		{"cto@gws-corp.io", "gmail", "imap.gmail.com", "auto_proxy", false},
		{"ceo@m365-corp.io", "outlook", "outlook.office365.com", "auto_proxy", false},
		{"hr@tx-corp.cn", "exmail_qq", "imap.exmail.qq.com", "direct", false},
		{"ops@ali-corp.cn", "aliyun_qiye", "imap.qiye.aliyun.com", "direct", false},
		{"it@ntes-corp.cn", "163", "imap.qiye.163.com", "direct", false},
		{"me@icloud-dev.me", "icloud", "imap.mail.me.com", "auto_proxy", false},
		{"sales@zoho-corp.io", "zoho", "imappro.zoho.com", "auto_proxy", false},
		{"neo@ld-alias.org", "linuxdo", "mail.linux.do", "auto_proxy", false},
		{"hi@cf-forward.dev", "custom", "imap.cf-forward.dev", "direct", true},
	}
	for _, tc := range mxAssertions {
		got := ResolvePresetWithMX(context.Background(), tc.email)
		if !got.DetectedViaMX || got.Provider != tc.wantProvider || got.IMAPHost != tc.wantHost || got.DefaultProxyMode != tc.wantProxy {
			t.Fatalf("ResolvePresetWithMX(%q) = %+v, want provider=%s host=%s proxy=%s",
				tc.email, got, tc.wantProvider, tc.wantHost, tc.wantProxy)
		}
		if (got.ForwardingOnlyHint != "") != tc.wantForward {
			t.Fatalf("ResolvePresetWithMX(%q) forwarding hint=%q, wantForward=%v", tc.email, got.ForwardingOnlyHint, tc.wantForward)
		}
	}

	// 4. 细分错误翻译校验
	clientMismatch := HumanizeError("outlook", "outlook.office365.com", "", &OAuthError{
		Code:           "unauthorized_client",
		Description:    "The client does not exist or is not enabled for consumers",
		ReauthRequired: true,
	})
	if !strings.Contains(clientMismatch, "Client ID") || !strings.Contains(clientMismatch, "不匹配") {
		t.Fatalf("expected client mismatch humanize, got: %s", clientMismatch)
	}

	noHostMsg := HumanizeError("custom", "imap.unknown-corp.io", "", errors.New("dial tcp: lookup imap.unknown-corp.io: no such host"))
	if !strings.Contains(noHostMsg, "无法解析邮件服务器域名") {
		t.Fatalf("expected DNS no such host guidance, got: %s", noHostMsg)
	}

	tlsMismatchMsg := HumanizeError("custom", "mail.corp.io", "", errors.New("TLS 握手失败: tls: first record does not look like a TLS handshake"))
	if !strings.Contains(tlsMismatchMsg, "143") {
		t.Fatalf("expected STARTTLS port 143 hint on TLS record mismatch, got: %s", tlsMismatchMsg)
	}

	overseasTimeout := HumanizeError("icloud", "imap.mail.me.com", "", errors.New("dial tcp 17.57.144.1:993: i/o timeout"))
	if !strings.Contains(overseasTimeout, "直连海外邮件服务器") || !strings.Contains(overseasTimeout, "代理") {
		t.Fatalf("expected overseas direct timeout proxy guidance for iCloud, got: %s", overseasTimeout)
	}

	// 已建立 IMAP 会话后的 IDLE / tag 读取保活超时不应误报为“直连海外超时请配代理”
	idleReadTimeoutErr := errors.New("进入 IMAP IDLE 失败: IMAP 命令响应超时 (15s): in response: cannot read tag: read tcp 172.18.0.1:54917->108.177.98.109:993: i/o timeout")
	if !isEstablishedSessionIdleTimeout(idleReadTimeoutErr) {
		t.Fatalf("expected established session idle timeout to be recognized")
	}
	idleHumanized := HumanizeError("gmail", "imap.gmail.com", "", idleReadTimeoutErr)
	if strings.Contains(idleHumanized, "直连海外邮件服务器") || !strings.Contains(idleHumanized, "长连接保活响应超时") {
		t.Fatalf("expected idle keepalive timeout message without direct-proxy false alarm, got: %s", idleHumanized)
	}

	// 建连/TLS 握手阶段经由本机 TUN 虚拟网卡 (172.18.0.1 / 198.18.0.1) 超时应准确指出 TUN 接管，而 Docker 容器源地址 172.18.0.2 保持常规直连判断
	tunHandshakeErr := errors.New("TLS 握手失败: read tcp 172.18.0.1:56490->52.96.42.66:993: i/o timeout")
	if isEstablishedSessionIdleTimeout(tunHandshakeErr) {
		t.Fatalf("TLS handshake timeout must not be classified as established idle timeout")
	}
	tunHumanized := HumanizeError("outlook", "outlook.office365.com", "", tunHandshakeErr)
	if !strings.Contains(tunHumanized, "TUN 虚拟网卡") || strings.Contains(tunHumanized, "直连海外邮件服务器") {
		t.Fatalf("expected TUN virtual NIC timeout hint, got: %s", tunHumanized)
	}
	rfc2544TunHumanized := HumanizeError("gmail", "imap.gmail.com", "", errors.New("read tcp 198.18.0.1:51234->142.250.141.109:993: i/o timeout"))
	if !strings.Contains(rfc2544TunHumanized, "TUN 虚拟网卡") {
		t.Fatalf("expected 198.18.0.1 TUN detection, got: %s", rfc2544TunHumanized)
	}
	dockerSrcHumanized := HumanizeError("gmail", "imap.gmail.com", "", errors.New("read tcp 172.18.0.2:51234->142.250.141.109:993: i/o timeout"))
	if !strings.Contains(dockerSrcHumanized, "直连海外邮件服务器") {
		t.Fatalf("expected Docker container bridge 172.18.0.2 to keep direct overseas guidance, got: %s", dockerSrcHumanized)
	}
}

func TestLinuxDoBuiltinPresetEntryAndMetadata(t *testing.T) {
	found := false
	for _, item := range AllPresets() {
		if item.Provider == "linuxdo" {
			found = true
			if item.IMAPHost != "mail.linux.do" || item.IMAPPort != 993 || item.DefaultProxyMode != "auto_proxy" {
				t.Fatalf("unexpected linuxdo builtin preset in AllPresets: %+v", item)
			}
			if item.AuthURL != "https://webmail.linux.do/admin/token/list" || item.SecondaryURL != "https://webmail.linux.do/admin/client" {
				t.Fatalf("unexpected linuxdo auth links: auth=%q secondary=%q", item.AuthURL, item.SecondaryURL)
			}
		}
	}
	if !found {
		t.Fatalf("expected AllPresets() to include linuxdo")
	}

	inferred := InferPreset("neo@linux.do")
	if inferred.Provider != "linuxdo" || inferred.IMAPHost != "mail.linux.do" || inferred.IMAPPort != 993 {
		t.Fatalf("unexpected InferPreset(neo@linux.do): %+v", inferred)
	}
	if !isPublicMailboxDomain("linux.do") {
		t.Fatalf("expected linux.do to be registered in publicMailboxDomains")
	}

	authErr := HumanizeError("linuxdo", "mail.linux.do", "", errors.New("imap: NO [AUTHENTICATIONFAILED] Invalid credentials"))
	if !strings.Contains(authErr, "LINUX DO") || !strings.Contains(authErr, "webmail.linux.do/admin/token/list") {
		t.Fatalf("unexpected humanized linuxdo auth error: %s", authErr)
	}
}
