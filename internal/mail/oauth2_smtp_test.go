//go:build !lite

package mail

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestSendMailXOAuth2WithExpiredTokenForceRefreshRetry(t *testing.T) {
	dir := t.TempDir()
	attDir := filepath.Join(dir, "attachments")
	if err := os.MkdirAll(attDir, 0o700); err != nil {
		t.Fatal(err)
	}
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(filepath.Join(dir, "smtp_oauth_test.db"), vault)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// 模拟 Microsoft /token 接口返回新的 SMTP Access Token 与轮换 Refresh Token
	var refreshCount atomic.Int32
	oauthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := refreshCount.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"token_type":    "Bearer",
			"scope":         DefaultOutlookScopes(true),
			"expires_in":    3600,
			"access_token":  fmt.Sprintf("fresh-smtp-tok-%d", n),
			"refresh_token": fmt.Sprintf("M.C5xx_smtp_rot-%d", n),
		})
	}))
	defer oauthSrv.Close()

	origBase := outlookOAuthBaseURL
	outlookOAuthBaseURL = oauthSrv.URL
	defer func() {
		outlookOAuthBaseURL = origBase
	}()

	// 启动本地回环 Mock SMTP 服务器（支持 AUTH XOAUTH2，首次 stale token 返回 535，强刷后放行）
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	smtpPort := ln.Addr().(*net.TCPAddr).Port

	var smtpAuthCalls atomic.Int32
	go func() {
		for {
			conn, aErr := ln.Accept()
			if aErr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = io.WriteString(c, "220 127.0.0.1 ESMTP MockOutlook\r\n")
				r := bufio.NewReader(c)
				for {
					line, rErr := r.ReadString('\n')
					if rErr != nil {
						return
					}
					trimmed := strings.TrimRight(line, "\r\n")
					upper := strings.ToUpper(trimmed)
					switch {
					case strings.HasPrefix(upper, "EHLO") || strings.HasPrefix(upper, "HELO"):
						_, _ = io.WriteString(c, "250-127.0.0.1 hello\r\n")
						_, _ = io.WriteString(c, "250-AUTH XOAUTH2 LOGIN PLAIN\r\n")
						_, _ = io.WriteString(c, "250 OK\r\n")
					case strings.HasPrefix(upper, "AUTH XOAUTH2"):
						n := smtpAuthCalls.Add(1)
						b64 := strings.TrimSpace(strings.TrimPrefix(trimmed, trimmed[:len("AUTH XOAUTH2")]))
						rawSASL, _ := base64.StdEncoding.DecodeString(b64)
						if n == 1 && strings.Contains(string(rawSASL), "stale-smtp-tok") {
							_, _ = io.WriteString(c, "334 eyJzdGF0dXMiOiI0MDEifQ==\r\n")
							_, _ = r.ReadString('\n') // 客户端返回空串后断开鉴权
							_, _ = io.WriteString(c, "535 5.7.3 Authentication unsuccessful\r\n")
							continue
						}
						if strings.Contains(string(rawSASL), "fresh-smtp-tok-1") &&
							strings.Contains(string(rawSASL), "user=sender.oauth@outlook.com\x01auth=Bearer ") {
							_, _ = io.WriteString(c, "235 2.7.0 Authentication successful\r\n")
						} else {
							_, _ = io.WriteString(c, "535 5.7.3 Bad XOAUTH2 token\r\n")
						}
					case strings.HasPrefix(upper, "MAIL FROM:"):
						_, _ = io.WriteString(c, "250 2.1.0 OK\r\n")
					case strings.HasPrefix(upper, "RCPT TO:"):
						_, _ = io.WriteString(c, "250 2.1.5 OK\r\n")
					case upper == "DATA":
						_, _ = io.WriteString(c, "354 Start mail input; end with <CRLF>.<CRLF>\r\n")
						for {
							dataLine, dErr := r.ReadString('\n')
							if dErr != nil || dataLine == ".\r\n" || dataLine == ".\n" {
								break
							}
						}
						_, _ = io.WriteString(c, "250 2.0.0 OK queued\r\n")
					case upper == "QUIT":
						_, _ = io.WriteString(c, "221 Bye\r\n")
						return
					default:
						_, _ = io.WriteString(c, "500 Unknown command\r\n")
					}
				}
			}(conn)
		}
	}()

	disabled := false
	acc, err := st.CreateAccount(store.AccountInput{
		Email:             "sender.oauth@outlook.com",
		Provider:          "outlook",
		IMAPHost:          "127.0.0.1",
		IMAPPort:          993,
		SMTPHost:          "127.0.0.1",
		SMTPPort:          smtpPort,
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "outlook",
		OAuthClientID:     "11111111-2222-3333-4444-555555555555",
		OAuthTenant:       "common",
		OAuthAccessToken:  "stale-smtp-tok",
		OAuthRefreshToken: "M.C5xx_smtp_init",
		OAuthScope:        DefaultOutlookScopes(true),
		OAuthExpiresAt:    time.Now().Add(30 * time.Minute).UTC().Format(time.RFC3339),
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatal(err)
	}

	mgr := NewManager(st, notify.NewHub(), attDir)
	defer mgr.Stop()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	sent, err := mgr.SendMail(ctx, SendMailInput{
		AccountID: acc.ID,
		To:        "friend@example.com",
		Subject:   "OAuth2 XOAUTH2 发信测试",
		TextBody:  "Hello via Microsoft XOAUTH2",
	})
	if err != nil {
		t.Fatalf("SendMail XOAUTH2 自动强刷重连应成功，实际报错: %v", err)
	}
	if sent == nil || sent.Direction != "outbound" {
		t.Fatalf("已发邮件记录异常: %+v", sent)
	}
	if smtpAuthCalls.Load() != 2 || refreshCount.Load() != 1 {
		t.Fatalf("预期 2 次 AUTH XOAUTH2 与 1 次强刷，实际 auth=%d refresh=%d", smtpAuthCalls.Load(), refreshCount.Load())
	}

	// 验证轮换后的 SMTP RefreshToken 已加密存库
	accLatest, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	savedCred, err := st.DecryptAccountOAuth(accLatest)
	if err != nil {
		t.Fatal(err)
	}
	if savedCred.AccessToken != "fresh-smtp-tok-1" || savedCred.RefreshToken != "M.C5xx_smtp_rot-1" {
		t.Fatalf("SMTP 强刷未回写新凭据: %+v", savedCred)
	}
}

func TestInferSMTPTargetCustomDomainM365(t *testing.T) {
	cases := []struct {
		provider string
		email    string
		imapHost string
		wantHost string
		wantPort int
		wantTLS  bool
	}{
		{
			provider: "custom",
			email:    "alice@corp.example.com",
			imapHost: "outlook.office365.com",
			wantHost: "smtp.office365.com",
			wantPort: 587,
			wantTLS:  false,
		},
		{
			provider: "custom",
			email:    "bob@company.org",
			imapHost: "OUTLOOK.OFFICE.COM",
			wantHost: "smtp.office365.com",
			wantPort: 587,
			wantTLS:  false,
		},
		{
			provider: "outlook",
			email:    "personal@outlook.com",
			imapHost: "outlook.office365.com",
			wantHost: "smtp-mail.outlook.com",
			wantPort: 587,
			wantTLS:  false,
		},
	}

	for _, tc := range cases {
		host, port, implicitTLS := InferSMTPTarget(tc.provider, tc.email, tc.imapHost)
		if host != tc.wantHost || port != tc.wantPort || implicitTLS != tc.wantTLS {
			t.Fatalf("InferSMTPTarget(%q,%q,%q) = (%q,%d,%v), want (%q,%d,%v)",
				tc.provider, tc.email, tc.imapHost, host, port, implicitTLS, tc.wantHost, tc.wantPort, tc.wantTLS)
		}
	}
}
