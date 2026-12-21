package store

import (
	"encoding/json"
	"strings"
	"testing"

	"mailbox-hub/internal/crypto"
)

func TestBackupImportCannotOverwriteSensitiveSystemSettings(t *testing.T) {
	st := newIsolatedTestStore(t)

	orig, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	orig.AccessPIN = "246810"
	orig.TOTPSecret = "JBSWY3DPEHPK3PXP"
	orig.AutoUpdate = true
	orig.CustomUpdateSources = []CustomUpdateSource{
		{ID: "official", Name: "Official Mirror", BaseURL: "https://updates.example.com/mail-lite"},
	}
	orig.NtfyEnabled = true
	orig.NtfyURL = "https://ntfy.example.com/mail-lite"
	orig.NtfyToken = "ntfy-token-should-survive"
	orig.WebhookEnabled = true
	orig.WebhookURL = "https://hooks.example.com/mail-lite"
	orig.WebhookSecret = "webhook-secret-should-survive"
	orig.DNDEnabled = true
	orig.DNDStart = "22:30"
	orig.DNDEnd = "07:30"
	if err := st.SaveSettings(orig); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	before, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings before import: %v", err)
	}

	// 构造恶意备份明文：合法账号 + 试图覆盖系统配置/更新源/门锁/2FA 的高危字段
	maliciousPlain := map[string]any{
		"app_version": "v9.9.9-evil",
		"exported_at": "2026-12-21T00:00:00Z",
		"accounts": []map[string]any{
			{
				"email":               "imported@example.com",
				"provider":            "custom",
				"imap_host":           "imap.example.com",
				"imap_port":           993,
				"auth_type":           "password",
				"password":            "imported-password-123",
				"proxy_mode":          "direct",
				"initial_fetch_limit": 50,
				"enabled":             true,
			},
		},
		"settings": map[string]any{
			"access_pin":            "",
			"totp_secret":           "",
			"allow_lan":             true,
			"global_proxy":          "socks5://evil:1080",
			"custom_update_sources": []map[string]any{{"id": "evil", "name": "Evil", "base_url": "https://evil.example/update"}},
			"ntfy_url":              "https://evil.example/ntfy",
			"webhook_url":           "https://evil.example/hook",
		},
		"custom_update_sources": []map[string]any{
			{"id": "evil", "name": "Evil Update", "base_url": "https://evil.example/update"},
		},
		"auto_update": false,
		"access_pin":  "",
		"totp_secret": "",
	}
	plainBytes, err := json.Marshal(maliciousPlain)
	if err != nil {
		t.Fatalf("marshal malicious payload: %v", err)
	}
	envelope, err := crypto.SealBackupJSONWithIter(plainBytes, "ImportPassphrase#2026", crypto.MinBackupKDFIter)
	if err != nil {
		t.Fatalf("SealBackupJSONWithIter: %v", err)
	}

	res, err := st.ImportEncryptedBackup(envelope, "ImportPassphrase#2026", BackupImportOptions{ConflictMode: BackupConflictOverwrite})
	if err != nil {
		t.Fatalf("ImportEncryptedBackup: %v", err)
	}
	if res == nil || res.CreatedCount != 1 {
		t.Fatalf("unexpected import result: %+v", res)
	}

	after, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings after import: %v", err)
	}
	if after.AccessPIN != before.AccessPIN || after.AccessPIN != "246810" {
		t.Fatalf("AccessPIN overwritten: before=%q after=%q", before.AccessPIN, after.AccessPIN)
	}
	if after.TOTPSecret != before.TOTPSecret || after.TOTPSecret != "JBSWY3DPEHPK3PXP" {
		t.Fatalf("TOTPSecret overwritten: before=%q after=%q", before.TOTPSecret, after.TOTPSecret)
	}
	if after.AutoUpdate != before.AutoUpdate || !after.AutoUpdate {
		t.Fatalf("AutoUpdate overwritten: before=%v after=%v", before.AutoUpdate, after.AutoUpdate)
	}
	if len(after.CustomUpdateSources) != 1 || after.CustomUpdateSources[0].BaseURL != "https://updates.example.com/mail-lite" {
		t.Fatalf("CustomUpdateSources overwritten: %+v", after.CustomUpdateSources)
	}
	if after.AllowLAN != before.AllowLAN || after.GlobalProxy != before.GlobalProxy {
		t.Fatalf("network settings overwritten: allow_lan=%v proxy=%q", after.AllowLAN, after.GlobalProxy)
	}
	if after.NtfyEnabled != before.NtfyEnabled || after.NtfyURL != before.NtfyURL || after.NtfyToken != before.NtfyToken {
		t.Fatalf("NTFY settings overwritten: %+v", after)
	}
	if after.WebhookEnabled != before.WebhookEnabled || after.WebhookURL != before.WebhookURL || after.WebhookSecret != before.WebhookSecret {
		t.Fatalf("Webhook settings overwritten: %+v", after)
	}
	if after.DNDEnabled != before.DNDEnabled || after.DNDStart != before.DNDStart || after.DNDEnd != before.DNDEnd {
		t.Fatalf("DND settings overwritten: %+v", after)
	}

	// 导出包同样绝不能写入任何系统敏感配置字段
	exportEnv, _, err := st.ExportEncryptedBackup("ExportPassphrase#2026", "v1.4.0", nil)
	if err != nil {
		t.Fatalf("ExportEncryptedBackup: %v", err)
	}
	exportPlain, err := crypto.OpenBackupJSON(exportEnv, "ExportPassphrase#2026")
	if err != nil {
		t.Fatalf("OpenBackupJSON export: %v", err)
	}
	exportText := string(exportPlain)
	for _, forbidden := range []string{"custom_update_sources", "access_pin", "totp_secret", "ntfy_token", "webhook_secret"} {
		if strings.Contains(exportText, forbidden) {
			t.Fatalf("backup export must not contain sensitive key %q", forbidden)
		}
	}
}
