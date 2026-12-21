package store

import (
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"mailbox-hub/internal/crypto"
)

func openOAuthStoreForTest(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	vault, err := crypto.NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("NewVaultFromDir 失败: %v", err)
	}
	st, err := Open(filepath.Join(dir, "accounts_oauth_test.db"), vault)
	if err != nil {
		t.Fatalf("store.Open 失败: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestValidateOAuthTenantStrict(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{"", "common"},
		{"  ", "common"},
		{"common", "common"},
		{"organizations", "organizations"},
		{"consumers", "consumers"},
		{"11111111-2222-3333-4444-555555555555", "11111111-2222-3333-4444-555555555555"},
		{"contoso.onmicrosoft.com", "contoso.onmicrosoft.com"},
		{strings.Repeat("a", 128), strings.Repeat("a", 128)},
	}
	for _, tc := range valid {
		got, err := ValidateOAuthTenant(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("ValidateOAuthTenant(%q) = (%q, %v), want (%q, nil)", tc.in, got, err, tc.want)
		}
	}

	invalid := []string{
		"../evil",
		"a..b",
		"contoso.com.",
		".contoso.com",
		"-leading",
		"a/b",
		"a?b=1",
		"a#frag",
		"a\\b",
		"a b",
		"tenant_underscore",
		strings.Repeat("a", 129),
	}
	for _, raw := range invalid {
		if got, err := ValidateOAuthTenant(raw); err == nil {
			t.Fatalf("ValidateOAuthTenant(%q) 预期报错，但返回 %q", raw, got)
		}
	}
}

func TestUpdateAccountPreservesConcurrentlyRotatedOAuthCredentials(t *testing.T) {
	st := openOAuthStoreForTest(t)

	disabled := false
	acc, err := st.CreateAccount(AccountInput{
		Email:             "rotate.guard@outlook.com",
		DisplayName:       "Initial",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		AuthType:          AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     "11111111-2222-3333-4444-555555555555",
		OAuthTenant:       "common",
		OAuthAccessToken:  "access-v1",
		OAuthRefreshToken: "refresh-v1",
		OAuthScope:        "https://outlook.office.com/IMAP.AccessAsUser.All offline_access",
		OAuthExpiresAt:    time.Now().Add(10 * time.Minute).UTC().Format(time.RFC3339),
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}

	// 1. 后台轮换写入 refresh-v2 后，再执行不改 OAuth 的 UpdateAccount，不得抹除 refresh-v2
	rotated := &OAuthCredentials{
		Provider:     "microsoft",
		ClientID:     "11111111-2222-3333-4444-555555555555",
		Tenant:       "common",
		RefreshToken: "refresh-v2",
		AccessToken:  "access-v2",
		Scope:        "https://outlook.office.com/IMAP.AccessAsUser.All offline_access",
		ExpiresAt:    time.Now().Add(time.Hour).UTC(),
		UpdatedAt:    time.Now().UTC(),
	}
	if err := st.SaveAccountOAuth(acc.ID, rotated); err != nil {
		t.Fatalf("SaveAccountOAuth 失败: %v", err)
	}

	updated, err := st.UpdateAccount(acc.ID, AccountInput{
		Email:       acc.Email,
		DisplayName: "Renamed Only",
		Provider:    acc.Provider,
		IMAPHost:    acc.IMAPHost,
		IMAPPort:    acc.IMAPPort,
		AuthType:    AuthTypeOAuth2,
		ProxyMode:   "direct",
		Enabled:     &disabled,
	})
	if err != nil {
		t.Fatalf("UpdateAccount 失败: %v", err)
	}
	if updated.DisplayName != "Renamed Only" {
		t.Fatalf("DisplayName 未更新: %q", updated.DisplayName)
	}
	credAfter, err := st.DecryptAccountOAuth(updated)
	if err != nil {
		t.Fatalf("DecryptAccountOAuth 失败: %v", err)
	}
	if credAfter.RefreshToken != "refresh-v2" || credAfter.AccessToken != "access-v2" {
		t.Fatalf("UpdateAccount 覆盖了已轮换的 OAuth 凭证: %+v", credAfter)
	}

	// 2. 并发交替调用 UpdateAccount(改备注) 与 SaveAccountOAuth(持续轮换)，最终落库必为最新轮换凭证
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 20; i++ {
			_, _ = st.UpdateAccount(acc.ID, AccountInput{
				Email:       acc.Email,
				DisplayName: "Concurrent Rename",
				Provider:    acc.Provider,
				IMAPHost:    acc.IMAPHost,
				IMAPPort:    acc.IMAPPort,
				AuthType:    AuthTypeOAuth2,
				ProxyMode:   "direct",
				Enabled:     &disabled,
			})
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 20; i++ {
			c := *rotated
			c.RefreshToken = "refresh-concurrent-final"
			c.AccessToken = "access-concurrent-final"
			c.UpdatedAt = time.Now().UTC()
			_ = st.SaveAccountOAuth(acc.ID, &c)
		}
	}()
	wg.Wait()

	finalAcc, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	finalCred, err := st.DecryptAccountOAuth(finalAcc)
	if err != nil {
		t.Fatal(err)
	}
	if finalCred.RefreshToken != "refresh-concurrent-final" {
		t.Fatalf("并发 UpdateAccount 覆写丢失了最新轮换 RefreshToken: got %q", finalCred.RefreshToken)
	}

	// 3. 仅更新 OAuthTenant（不传 OAuthRefreshToken）应保留最新 RefreshToken 并合并新 Tenant
	patchedAcc, err := st.UpdateAccount(acc.ID, AccountInput{
		Email:       acc.Email,
		DisplayName: "Tenant Patched",
		Provider:    acc.Provider,
		IMAPHost:    acc.IMAPHost,
		IMAPPort:    acc.IMAPPort,
		AuthType:    AuthTypeOAuth2,
		OAuthTenant: "organizations",
		ProxyMode:   "direct",
		Enabled:     &disabled,
	})
	if err != nil {
		t.Fatalf("UpdateAccount(patch tenant) 失败: %v", err)
	}
	patchedCred, err := st.DecryptAccountOAuth(patchedAcc)
	if err != nil {
		t.Fatal(err)
	}
	if patchedCred.Tenant != "organizations" || patchedCred.RefreshToken != "refresh-concurrent-final" {
		t.Fatalf("patch tenant 未保留最新 RefreshToken: %+v", patchedCred)
	}
}

func TestOAuthGraphAudienceCacheAndGoogleSettingsPersistence(t *testing.T) {
	st := openOAuthStoreForTest(t)
	disabled := false
	acc, err := st.CreateAccount(AccountInput{
		Email:             "graph.cache@outlook.com",
		Provider:          "outlook",
		IMAPHost:          "outlook.office365.com",
		IMAPPort:          993,
		AuthType:          AuthTypeOAuth2,
		OAuthProvider:     "microsoft",
		OAuthClientID:     "11111111-2222-3333-4444-555555555555",
		OAuthTenant:       "common",
		OAuthAccessToken:  "imap-access",
		OAuthRefreshToken: "refresh-v1",
		OAuthScope:        "https://outlook.office.com/IMAP.AccessAsUser.All offline_access",
		OAuthExpiresAt:    time.Now().Add(time.Hour).UTC().Format(time.RFC3339),
		ProxyMode:         "direct",
		Enabled:           &disabled,
	})
	if err != nil {
		t.Fatalf("CreateAccount 失败: %v", err)
	}
	graphExp := time.Now().Add(2 * time.Hour).UTC().Truncate(time.Second)
	cred := &OAuthCredentials{
		Provider:         "microsoft",
		ClientID:         "11111111-2222-3333-4444-555555555555",
		Tenant:           "common",
		RefreshToken:     "refresh-v2",
		AccessToken:      "imap-access-v2",
		Scope:            "https://outlook.office.com/IMAP.AccessAsUser.All offline_access",
		ExpiresAt:        time.Now().Add(time.Hour).UTC().Truncate(time.Second),
		GraphAccessToken: "graph-access-v1",
		GraphScope:       "https://graph.microsoft.com/Mail.ReadWrite offline_access",
		GraphExpiresAt:   graphExp,
		UpdatedAt:        time.Now().UTC(),
	}
	if err := st.SaveAccountOAuth(acc.ID, cred); err != nil {
		t.Fatalf("SaveAccountOAuth 失败: %v", err)
	}
	fresh1, err := st.GetAccount(acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	dec1, err := st.DecryptAccountOAuth(fresh1)
	if err != nil {
		t.Fatalf("DecryptAccountOAuth 失败: %v", err)
	}
	if dec1.GraphAccessToken != "graph-access-v1" || dec1.GraphScope != cred.GraphScope || !dec1.GraphExpiresAt.Equal(graphExp) {
		t.Fatalf("Graph 受众缓存未持久化: %+v", dec1)
	}

	// 仅修改备注/租户不得覆盖双受众缓存
	patched, err := st.UpdateAccount(acc.ID, AccountInput{
		Email:       acc.Email,
		DisplayName: "Patched",
		Provider:    acc.Provider,
		IMAPHost:    acc.IMAPHost,
		IMAPPort:    acc.IMAPPort,
		AuthType:    AuthTypeOAuth2,
		OAuthTenant: "organizations",
		ProxyMode:   "direct",
		Enabled:     &disabled,
	})
	if err != nil {
		t.Fatalf("UpdateAccount 失败: %v", err)
	}
	dec2, err := st.DecryptAccountOAuth(patched)
	if err != nil {
		t.Fatal(err)
	}
	if dec2.Tenant != "organizations" || dec2.AccessToken != "imap-access-v2" ||
		dec2.GraphAccessToken != "graph-access-v1" || dec2.GraphScope != cred.GraphScope ||
		!dec2.GraphExpiresAt.Equal(graphExp) {
		t.Fatalf("UpdateAccount 丢失 Graph 受众缓存或 IMAP 缓存: %+v", dec2)
	}

	// Google Client Secret 必须加密落库且 GetSettings 返回 has_google_client_secret
	cfg := DefaultSettings()
	cfg.GoogleClientID = " 123456.apps.googleusercontent.com "
	cfg.GoogleClientSecret = "GOCSPX-super-secret-value"
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatalf("SaveSettings 失败: %v", err)
	}
	var raw string
	if err := st.readDB.QueryRow(`SELECT value FROM settings WHERE key = 'system'`).Scan(&raw); err != nil {
		t.Fatalf("读取原始 settings 失败: %v", err)
	}
	if strings.Contains(raw, "GOCSPX-super-secret-value") {
		t.Fatalf("Google Client Secret 不应明文落库")
	}
	got, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings 失败: %v", err)
	}
	if got.GoogleClientID != "123456.apps.googleusercontent.com" ||
		got.GoogleClientSecret != "GOCSPX-super-secret-value" || !got.HasGoogleClientSecret {
		t.Fatalf("GetSettings 未正确解密 Google 配置: %+v", got)
	}
}
