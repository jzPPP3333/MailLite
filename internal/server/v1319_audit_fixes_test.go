package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

func TestV1319AuditFixes_DNDDefaults_ForwardAuthBackupAndPairing_DecoupledSMTP_TGUnsubscribe(t *testing.T) {
	srv, st := newBackupTestServer(t, true)
	handler := srv.Handler()

	// 1. P0-1: DND empty start/end defaults to 22:00 ~ 08:00 and actually silences night pushes
	defCfg, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if defCfg.DNDStart != "22:00" || defCfg.DNDEnd != "08:00" {
		t.Fatalf("expected default DND 22:00~08:00, got %q~%q", defCfg.DNDStart, defCfg.DNDEnd)
	}

	t.Setenv("MAILLITE_TRUSTED_PROXY_CIDRS", "172.18.0.10/32")
	t.Setenv("MAILLITE_PROXY_SECRET", "sso-secret-99")
	t.Setenv("MAILLITE_SSO_USER_HEADER", "")

	doSSOReq := func(method, path string, body string) *httptest.ResponseRecorder {
		var rd *strings.Reader
		if body != "" {
			rd = strings.NewReader(body)
		} else {
			rd = strings.NewReader("")
		}
		req := httptest.NewRequest(method, path, rd)
		req.RemoteAddr = "172.18.0.10:50000"
		req.Host = "mail.corp.example"
		req.Header.Set("Origin", "https://mail.corp.example")
		req.Header.Set("Remote-User", "alice@corp.example")
		req.Header.Set("X-MailLite-Proxy-Secret", "sso-secret-99")
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// Simulate frontend submitting dnd_enabled=true with empty dnd_start / dnd_end
	putRec := doSSOReq(http.MethodPut, "/api/settings", `{"desktop_notify":true,"notify_sound":true,"dnd_enabled":true,"dnd_start":"","dnd_end":""}`)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT /api/settings failed: %d %s", putRec.Code, putRec.Body.String())
	}
	savedCfg, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings after save: %v", err)
	}
	if !savedCfg.DNDEnabled || savedCfg.DNDStart != "22:00" || savedCfg.DNDEnd != "08:00" {
		t.Fatalf("expected DND 22:00~08:00 persisted, got enabled=%v %q~%q", savedCfg.DNDEnabled, savedCfg.DNDStart, savedCfg.DNDEnd)
	}
	night23 := time.Date(2026, 12, 23, 23, 30, 0, 0, time.Local)
	if !notify.IsInQuietHours(night23, savedCfg.DNDEnabled, savedCfg.DNDStart, savedCfg.DNDEnd) {
		t.Fatalf("IsInQuietHours should return true at 23:30 with default 22:00~08:00")
	}

	// 2. P0-2: Decoupled encrypted_smtp_password on OAuth2 & Password accounts + .mlbak backup roundtrip
	oauthAcc, err := st.CreateAccount(store.AccountInput{
		Email:             "oauth-user@outlook.com",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		SMTPHost:          "smtp.resend.com",
		SMTPPort:          465,
		SMTPUsername:      "resend",
		SMTPPassword:      "re_live_secret_api_key",
		AuthType:          store.AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     "client-id-1",
		OAuthTenant:       "common",
		OAuthRefreshToken: "refresh-tok-1",
	})
	if err != nil {
		t.Fatalf("CreateAccount OAuth2 with dedicated SMTPPassword: %v", err)
	}
	if !oauthAcc.HasSMTPPassword || oauthAcc.HasPassword {
		t.Fatalf("expected HasSMTPPassword=true and HasPassword=false, got HasSMTP=%v HasPwd=%v", oauthAcc.HasSMTPPassword, oauthAcc.HasPassword)
	}
	decSMTP, err := st.DecryptAccountSMTPPassword(oauthAcc)
	if err != nil || decSMTP != "re_live_secret_api_key" {
		t.Fatalf("DecryptAccountSMTPPassword mismatch: got %q err=%v", decSMTP, err)
	}

	// Updating display_name without re-sending smtp_password must preserve encrypted_smtp_password
	updatedOAuth, err := st.UpdateAccount(oauthAcc.ID, store.AccountInput{
		Email:        "oauth-user@outlook.com",
		DisplayName:  "Updated Name",
		Provider:     "outlook",
		IMAPHost:     "outlook.office365.com",
		IMAPPort:     993,
		SMTPHost:     "smtp.resend.com",
		SMTPPort:     465,
		SMTPUsername: "resend",
		AuthType:     store.AuthTypeOAuth2,
	})
	if err != nil {
		t.Fatalf("UpdateAccount OAuth2 preserving SMTP password: %v", err)
	}
	if !updatedOAuth.HasSMTPPassword {
		t.Fatalf("expected HasSMTPPassword preserved across edit")
	}

	// Password account with separate IMAP password and external SMTP password must NOT overwrite IMAP password
	pwdAcc, err := st.CreateAccount(store.AccountInput{
		Email:        "corp@example.com",
		Provider:     "custom",
		IMAPHost:     "imap.example.com",
		IMAPPort:     993,
		Password:     "imap-secret-111",
		SMTPHost:     "smtp.sendgrid.net",
		SMTPPort:     465,
		SMTPUsername: "apikey",
		SMTPPassword: "SG.external_smtp_222",
		AuthType:     store.AuthTypePassword,
	})
	if err != nil {
		t.Fatalf("CreateAccount Password with separate SMTPPassword: %v", err)
	}
	imapPlain, _ := st.DecryptAccountPassword(pwdAcc)
	smtpPlain, _ := st.DecryptAccountSMTPPassword(pwdAcc)
	if imapPlain != "imap-secret-111" || smtpPlain != "SG.external_smtp_222" {
		t.Fatalf("IMAP/SMTP password collision: imap=%q smtp=%q", imapPlain, smtpPlain)
	}

	// 3. P0-3: Pure ForwardAuth SSO (no local AccessPIN) can export & import .mlbak backup and create pairing ticket
	guardRec := doSSOReq(http.MethodGet, "/api/accounts/backup/guard", "")
	if guardRec.Code != http.StatusOK {
		t.Fatalf("GET /api/accounts/backup/guard under SSO failed: %d %s", guardRec.Code, guardRec.Body.String())
	}
	var guardBody map[string]any
	_ = json.Unmarshal(guardRec.Body.Bytes(), &guardBody)
	if guardBody["export_allowed"] != true || guardBody["import_allowed"] != true || guardBody["reauth_required"] != false {
		t.Fatalf("unexpected SSO backup guard: %v", guardBody)
	}

	expRec := doSSOReq(http.MethodPost, "/api/accounts/backup/export", `{"passphrase":"BackupPassword123!"}`)
	if expRec.Code != http.StatusOK || expRec.Body.Len() < 100 {
		t.Fatalf("POST /api/accounts/backup/export under SSO failed: %d %s", expRec.Code, expRec.Body.String())
	}
	var expResp struct {
		BackupData string `json:"backup_data"`
	}
	if err := json.Unmarshal(expRec.Body.Bytes(), &expResp); err != nil || expResp.BackupData == "" {
		t.Fatalf("unmarshal export backup_data failed: %v", err)
	}

	impPayload, _ := json.Marshal(map[string]any{
		"backup_data":   expResp.BackupData,
		"passphrase":    "BackupPassword123!",
		"conflict_mode": "overwrite",
		"dry_run":       false,
	})
	impRec := doSSOReq(http.MethodPost, "/api/accounts/backup/import", string(impPayload))
	if impRec.Code != http.StatusOK {
		t.Fatalf("POST /api/accounts/backup/import under SSO failed: %d %s", impRec.Code, impRec.Body.String())
	}
	// Verify dedicated SMTP password survived full .mlbak overwrite import
	reloadedOAuth, err := st.GetAccount(oauthAcc.ID)
	if err != nil || !reloadedOAuth.HasSMTPPassword {
		t.Fatalf("expected dedicated SMTP password preserved after backup import: err=%v hasSMTP=%v", err, reloadedOAuth != nil && reloadedOAuth.HasSMTPPassword)
	}

	pairRec := doSSOReq(http.MethodPost, "/api/settings/pairing", `{"target":"/tg"}`)
	if pairRec.Code != http.StatusOK {
		t.Fatalf("POST /api/settings/pairing under SSO failed: %d %s", pairRec.Code, pairRec.Body.String())
	}

	// 4. P1-4: /api/tg/messages returns list_unsubscribe, list_unsubscribe_post, dkim_status
	_, _, err = st.SaveMessage(store.MessageInsert{
		AccountID:           pwdAcc.ID,
		Mailbox:             "INBOX",
		UID:                 101,
		MessageID:           "<unsub-101@example.com>",
		Subject:             "Weekly Newsletter",
		FromName:            "Acme News",
		FromAddress:         "news@acme.example",
		ToAddress:           "corp@example.com",
		ReceivedAt:          time.Now().UTC(),
		Snippet:             "Unsubscribe anytime",
		TextBody:            "Hello world",
		ListUnsubscribe:     "<https://acme.example/unsub?id=1>",
		ListUnsubscribePost: "List-Unsubscribe=One-Click",
		DKIMStatus:          "pass",
	})
	if err != nil {
		t.Fatalf("SaveMessage with unsubscribe headers: %v", err)
	}
	tgMsgRec := doSSOReq(http.MethodGet, "/api/tg/messages?sender_key=news@acme.example", "")
	if tgMsgRec.Code != http.StatusOK {
		t.Fatalf("GET /api/tg/messages failed: %d %s", tgMsgRec.Code, tgMsgRec.Body.String())
	}
	if !bytes.Contains(tgMsgRec.Body.Bytes(), []byte(`"list_unsubscribe_post":"List-Unsubscribe=One-Click"`)) ||
		!bytes.Contains(tgMsgRec.Body.Bytes(), []byte(`"dkim_status":"pass"`)) {
		t.Fatalf("expected unsubscribe & dkim_status fields in /api/tg/messages, got: %s", tgMsgRec.Body.String())
	}
}
