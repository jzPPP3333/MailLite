package crypto

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestBackupSealAndOpenRoundTrip(t *testing.T) {
	payload := []byte(`{"accounts":[{"email":"alice@example.com","password":"secret-app-password"}]}`)
	pass := "Correct-Horse-Battery-99!"

	sealed, err := SealBackupJSONWithIter(payload, pass, MinBackupKDFIter)
	if err != nil {
		t.Fatalf("SealBackupJSONWithIter failed: %v", err)
	}
	if strings.Contains(string(sealed), "alice@example.com") || strings.Contains(string(sealed), "secret-app-password") {
		t.Fatalf("encrypted envelope leaked plaintext content: %s", string(sealed))
	}

	opened, err := OpenBackupJSON(sealed, pass)
	if err != nil {
		t.Fatalf("OpenBackupJSON failed: %v", err)
	}
	if string(opened) != string(payload) {
		t.Fatalf("roundtrip mismatch: got %s, want %s", string(opened), string(payload))
	}

	// 错误口令必须解密失败
	if _, err := OpenBackupJSON(sealed, "WrongPassphrase123"); !errors.Is(err, ErrBackupDecryptFailed) {
		t.Fatalf("expected ErrBackupDecryptFailed on wrong passphrase, got %v", err)
	}
}

func TestBackupValidationAndTamperDetection(t *testing.T) {
	payload := []byte(`{"ok":true}`)

	if _, err := SealBackupJSONWithIter(payload, "12345", MinBackupKDFIter); !errors.Is(err, ErrWeakBackupPassphrase) {
		t.Fatalf("expected ErrWeakBackupPassphrase for short passphrase, got %v", err)
	}
	if _, err := SealBackupJSONWithIter(payload, "     ", MinBackupKDFIter); !errors.Is(err, ErrWeakBackupPassphrase) {
		t.Fatalf("expected ErrWeakBackupPassphrase for whitespace passphrase, got %v", err)
	}

	sealed, err := SealBackupJSONWithIter(payload, "StrongPass#2026", MinBackupKDFIter)
	if err != nil {
		t.Fatalf("seal failed: %v", err)
	}

	// 篡改外层信封 AAD 绑定的时间戳字段必须触发 GCM 认证失败
	var env EncryptedBackupEnvelope
	if err := json.Unmarshal(sealed, &env); err != nil {
		t.Fatalf("unmarshal envelope: %v", err)
	}
	tampered := env
	tampered.CreatedAt = "2099-01-01T00:00:00Z"
	tamperedBytes, _ := json.Marshal(tampered)
	if _, err := OpenBackupJSON(tamperedBytes, "StrongPass#2026"); !errors.Is(err, ErrBackupDecryptFailed) {
		t.Fatalf("expected AAD tamper to trigger ErrBackupDecryptFailed, got %v", err)
	}

	// 恶意超大迭代次数必须直接拒绝，防止 CPU DoS
	dosEnv := env
	dosEnv.KDFIter = MaxBackupKDFIter + 1
	dosBytes, _ := json.Marshal(dosEnv)
	if _, err := OpenBackupJSON(dosBytes, "StrongPass#2026"); !errors.Is(err, ErrInvalidBackupFormat) {
		t.Fatalf("expected ErrInvalidBackupFormat for excessive kdf_iter, got %v", err)
	}
}
