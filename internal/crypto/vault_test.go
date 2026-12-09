package crypto

import (
	"bytes"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestVaultEncryptDecryptAndNormalize(t *testing.T) {
	t.Setenv("MAILBOX_MASTER_KEY", "")
	dir := t.TempDir()
	vault, err := NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("创建 Vault 失败: %v", err)
	}

	normalized := NormalizeSecret("gmail", "  abcd efgh ijkl mnop  ")
	if normalized != "abcdefghijklmnop" {
		t.Fatalf("Gmail 应用密码去空格异常: got %q", normalized)
	}

	// 验证 Google Workspace 自定义域名 (custom)、Fastmail、NBSP (\u00A0)、零宽字符与 iCloud 连字符专用密码清洗
	normCases := []struct {
		provider string
		raw      string
		want     string
	}{
		{"custom", "\u200babcd\u00a0efgh\u00a0ijkl\u00a0mnop\ufeff", "abcdefghijklmnop"},
		{"fastmail", "wxyz 1234 abcd 5678", "wxyz1234abcd5678"},
		{"qq", "abcd efgh ijkl\tmnop", "abcdefghijklmnop"},
		{"icloud", "  abcd - efgh - ijkl - mnop ", "abcd-efgh-ijkl-mnop"},
		{"custom", "abcd - efgh - ijkl - mnop", "abcd-efgh-ijkl-mnop"},
		{"custom", "my normal passphrase with spaces", "my normal passphrase with spaces"},
	}
	for _, tc := range normCases {
		if got := NormalizeSecret(tc.provider, tc.raw); got != tc.want {
			t.Fatalf("NormalizeSecret(%q, %q) = %q, want %q", tc.provider, tc.raw, got, tc.want)
		}
	}

	enc1, err := vault.Encrypt(normalized)
	if err != nil {
		t.Fatalf("加密失败: %v", err)
	}
	enc2, err := vault.Encrypt(normalized)
	if err != nil {
		t.Fatalf("二次加密失败: %v", err)
	}
	if enc1 == enc2 {
		t.Fatalf("随机 Nonce 未生效，两次密文不应相同")
	}

	// 重新加载目录密钥验证持久化一致性
	vaultReloaded, err := NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("重载 Vault 失败: %v", err)
	}
	dec, err := vaultReloaded.Decrypt(enc1)
	if err != nil {
		t.Fatalf("解密失败: %v", err)
	}
	if dec != "abcdefghijklmnop" {
		t.Fatalf("解密结果不匹配: got %q", dec)
	}
}

func TestMultiDataDirKeychainIsolationAndLegacyFallback(t *testing.T) {
	t.Setenv("MAILBOX_MASTER_KEY", "")

	mockKeychain := make(map[string][]byte)
	origLoad, origSave := osKeychainLoad, osKeychainSave
	osKeychainLoad = func(account string) ([]byte, error) {
		k, ok := mockKeychain[account]
		if !ok {
			return nil, errors.New("not found")
		}
		out := make([]byte, len(k))
		copy(out, k)
		return out, nil
	}
	osKeychainSave = func(account string, key []byte) error {
		cp := make([]byte, len(key))
		copy(cp, key)
		mockKeychain[account] = cp
		return nil
	}
	t.Cleanup(func() {
		osKeychainLoad = origLoad
		osKeychainSave = origSave
	})

	// 1. 两个独立 --data-dir 实例在开启 Keychain 时必须生成各自独立的密钥与专属 Keychain 条目，绝不串号覆盖
	dirA := filepath.Join(t.TempDir(), "instance-a")
	dirB := filepath.Join(t.TempDir(), "instance-b")
	if err := os.MkdirAll(dirA, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dirB, 0o700); err != nil {
		t.Fatal(err)
	}

	vaultA, err := NewVaultFromDir(dirA, false)
	if err != nil {
		t.Fatalf("初始化 dirA Vault 失败: %v", err)
	}
	cipherA, err := vaultA.Encrypt("secret-for-instance-a")
	if err != nil {
		t.Fatal(err)
	}

	vaultB, err := NewVaultFromDir(dirB, false)
	if err != nil {
		t.Fatalf("初始化 dirB Vault 失败: %v", err)
	}
	cipherB, err := vaultB.Encrypt("secret-for-instance-b")
	if err != nil {
		t.Fatal(err)
	}

	if bytes.Equal(vaultA.masterKey, vaultB.masterKey) {
		t.Fatalf("不同 dataDir 实例的主密钥发生了串号复用")
	}
	if _, err := vaultB.Decrypt(cipherA); err == nil {
		t.Fatalf("dirB Vault 不应能解密 dirA 的密文")
	}

	// 验证 dirB 初始化后，dirA 即使删除本地 .master.key 仅靠专属 Keychain 依然能还原原密钥
	if err := os.Remove(filepath.Join(dirA, ".master.key")); err != nil {
		t.Fatal(err)
	}
	vaultARecovered, err := NewVaultFromDir(dirA, false)
	if err != nil {
		t.Fatalf("从专属 Keychain 恢复 dirA 失败: %v", err)
	}
	plainA, err := vaultARecovered.Decrypt(cipherA)
	if err != nil || plainA != "secret-for-instance-a" {
		t.Fatalf("dirA 恢复后解密失败: plain=%q err=%v", plainA, err)
	}
	plainB, err := vaultB.Decrypt(cipherB)
	if err != nil || plainB != "secret-for-instance-b" {
		t.Fatalf("dirB 解密异常: plain=%q err=%v", plainB, err)
	}

	// 2. 已有本地 .master.key 的优先级高于 Keychain 脏值，且自动修正专属 Keychain 条目
	dirC := filepath.Join(t.TempDir(), "instance-c")
	if err := os.MkdirAll(dirC, 0o700); err != nil {
		t.Fatal(err)
	}
	explicitFileKey := bytes.Repeat([]byte{0x42}, 32)
	if err := os.WriteFile(filepath.Join(dirC, ".master.key"), []byte(hex.EncodeToString(explicitFileKey)+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	accC, _ := deriveKeychainAccount(dirC)
	mockKeychain[accC] = bytes.Repeat([]byte{0x99}, 32) // 模拟外部残留错误 Keychain 值

	vaultC, err := NewVaultFromDir(dirC, false)
	if err != nil {
		t.Fatalf("加载 dirC Vault 失败: %v", err)
	}
	if !bytes.Equal(vaultC.masterKey, explicitFileKey) {
		t.Fatalf("未优先采用当前 dataDir/.master.key 中的主密钥")
	}
	if !bytes.Equal(mockKeychain[accC], explicitFileKey) {
		t.Fatalf("未将 .master.key 同步修正至专属 Keychain 条目")
	}

	// 3. 旧版本兼容回退：默认目录 ~/.mailbox-hub 无 .master.key 且无新专属条目时，平滑继承旧 master-key-v1；新自定义空目录不受旧全局条目污染
	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	t.Setenv("USERPROFILE", fakeHome)
	defaultDir := filepath.Join(fakeHome, ".mailbox-hub")
	if err := os.MkdirAll(defaultDir, 0o700); err != nil {
		t.Fatal(err)
	}
	legacyKey := bytes.Repeat([]byte{0x7a}, 32)
	mockKeychain[legacyKeychainAccount] = legacyKey

	vaultDefault, err := NewVaultFromDir(defaultDir, false)
	if err != nil {
		t.Fatalf("默认目录回退读取旧 Keychain 失败: %v", err)
	}
	if !bytes.Equal(vaultDefault.masterKey, legacyKey) {
		t.Fatalf("默认目录未能继承旧版 master-key-v1 主密钥")
	}

	freshCustomDir := filepath.Join(t.TempDir(), "brand-new-custom")
	if err := os.MkdirAll(freshCustomDir, 0o700); err != nil {
		t.Fatal(err)
	}
	vaultFreshCustom, err := NewVaultFromDir(freshCustomDir, false)
	if err != nil {
		t.Fatalf("新建空自定义目录失败: %v", err)
	}
	if bytes.Equal(vaultFreshCustom.masterKey, legacyKey) {
		t.Fatalf("全新自定义 --data-dir 不应串用旧全局 master-key-v1 主密钥")
	}
}
