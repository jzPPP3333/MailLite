package crypto

import (
	"testing"
)

func TestVaultEncryptDecryptAndNormalize(t *testing.T) {
	dir := t.TempDir()
	vault, err := NewVaultFromDir(dir, true)
	if err != nil {
		t.Fatalf("创建 Vault 失败: %v", err)
	}

	normalized := NormalizeSecret("gmail", "  abcd efgh ijkl mnop  ")
	if normalized != "abcdefghijklmnop" {
		t.Fatalf("Gmail 应用密码去空格异常: got %q", normalized)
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
