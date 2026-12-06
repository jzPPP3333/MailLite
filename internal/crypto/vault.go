package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const encryptedValuePrefix = "enc:v1:"

// Vault 提供基于 AES-256-GCM 的邮箱凭证加解密与子密钥派生能力
type Vault struct {
	aead      cipher.AEAD
	masterKey []byte
}

// NewVault 使用给定的 32 字节密钥初始化 Vault
func NewVault(key []byte) (*Vault, error) {
	if len(key) != 32 {
		return nil, fmt.Errorf("主密钥长度必须为 32 字节，当前为 %d", len(key))
	}
	copied := make([]byte, 32)
	copy(copied, key)
	block, err := aes.NewCipher(copied)
	if err != nil {
		return nil, fmt.Errorf("初始化 AES 失败: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("初始化 GCM 失败: %w", err)
	}
	return &Vault{aead: aead, masterKey: copied}, nil
}

// DeriveSubKey 基于主密钥与上下文标签派生确定性 32 字节子密钥（如会话 Cookie HMAC 签名）
func (v *Vault) DeriveSubKey(purpose string) []byte {
	mac := hmac.New(sha256.New, v.masterKey)
	_, _ = mac.Write([]byte("mailbox-hub-subkey:" + purpose))
	return mac.Sum(nil)
}

// EncryptOptional 对非空配置值执行幂等加密并附带 enc:v1: 前缀
func (v *Vault) EncryptOptional(plaintext string) (string, error) {
	s := strings.TrimSpace(plaintext)
	if s == "" || strings.HasPrefix(s, encryptedValuePrefix) {
		return s, nil
	}
	enc, err := v.Encrypt(s)
	if err != nil {
		return "", err
	}
	return encryptedValuePrefix + enc, nil
}

// DecryptOptional 自动识别并解密带 enc:v1: 前缀的密文，兼容历史明文值无缝读取
func (v *Vault) DecryptOptional(stored string) (string, error) {
	s := strings.TrimSpace(stored)
	if s == "" || !strings.HasPrefix(s, encryptedValuePrefix) {
		return s, nil
	}
	return v.Decrypt(strings.TrimPrefix(s, encryptedValuePrefix))
}

// NewVaultFromDir 按 环境变量 MAILBOX_MASTER_KEY -> macOS Keychain -> 数据目录 0600 密钥文件 顺序加载主密钥
func NewVaultFromDir(dataDir string, skipKeychain bool) (*Vault, error) {
	if envKey := strings.TrimSpace(os.Getenv("MAILBOX_MASTER_KEY")); envKey != "" {
		if decoded, err := hex.DecodeString(envKey); err == nil && len(decoded) == 32 {
			return NewVault(decoded)
		}
		sum := sha256.Sum256([]byte("mailbox-hub-env-master:" + envKey))
		return NewVault(sum[:])
	}

	keyFile := filepath.Join(dataDir, ".master.key")

	if !skipKeychain {
		if key, err := loadFromOSKeychain(); err == nil {
			return NewVault(key)
		}
	}

	if raw, err := os.ReadFile(keyFile); err == nil {
		decoded, decErr := hex.DecodeString(strings.TrimSpace(string(raw)))
		if decErr == nil && len(decoded) == 32 {
			if !skipKeychain {
				_ = saveToOSKeychain(decoded)
			}
			return NewVault(decoded)
		}
	}

	key := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, key); err != nil {
		return nil, fmt.Errorf("生成随机主密钥失败: %w", err)
	}

	savedKeychain := false
	if !skipKeychain {
		if err := saveToOSKeychain(key); err == nil {
			savedKeychain = true
		}
	}

	// 同时写入 0600 本地兜底密钥文件或当 Keychain 不可用时持久化，防止后台守护进程无 GUI 会话时读取失败
	if err := os.WriteFile(keyFile, []byte(hex.EncodeToString(key)+"\n"), 0o600); err != nil && !savedKeychain {
		return nil, fmt.Errorf("保存主密钥失败: %w", err)
	}

	return NewVault(key)
}

// Encrypt 使用随机 Nonce 加密明文密码并返回 Base64 字符串
func (v *Vault) Encrypt(plaintext string) (string, error) {
	if plaintext == "" {
		return "", errors.New("待加密密码不能为空")
	}
	nonce := make([]byte, v.aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", fmt.Errorf("生成随机 Nonce 失败: %w", err)
	}
	sealed := v.aead.Seal(nonce, nonce, []byte(plaintext), nil)
	return base64.StdEncoding.EncodeToString(sealed), nil
}

// Decrypt 解密 Base64 密文并还原原始密码
func (v *Vault) Decrypt(encoded string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", fmt.Errorf("解码密文失败: %w", err)
	}
	ns := v.aead.NonceSize()
	if len(raw) < ns {
		return "", errors.New("密文长度损坏")
	}
	nonce, ciphertext := raw[:ns], raw[ns:]
	plain, err := v.aead.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return "", fmt.Errorf("解密凭证失败（主密钥不匹配或密文被篡改）: %w", err)
	}
	return string(plain), nil
}

// NormalizeSecret 清洗用户粘贴的授权码（例如自动剔除 Gmail 16 位应用专用密码中的分组空格）
func NormalizeSecret(provider, secret string) string {
	trimmed := strings.TrimSpace(secret)
	p := strings.ToLower(strings.TrimSpace(provider))
	if p == "gmail" || p == "qq" || p == "163" || p == "126" {
		noSpace := strings.ReplaceAll(trimmed, " ", "")
		// Gmail 应用专用密码固定是 "xxxx xxxx xxxx xxxx" 共 16 位字母，QQ 授权码也是 16 位无空格字母
		if len(noSpace) == 16 && strings.Contains(trimmed, " ") {
			return noSpace
		}
	}
	return trimmed
}
