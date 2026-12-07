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

const (
	encryptedValuePrefix  = "enc:v1:"
	legacyKeychainAccount = "master-key-v1"
)

var (
	osKeychainLoad = loadFromOSKeychain
	osKeychainSave = saveToOSKeychain
)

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

func deriveKeychainAccount(dataDir string) (scopedAccount string, isDefaultDir bool) {
	scopedAccount = ScopedKeychainAccount(dataDir)
	canon := CanonicalizeDataDir(dataDir)
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		defCanon := CanonicalizeDataDir(filepath.Join(home, ".mailbox-hub"))
		isDefaultDir = defCanon != "" && sameDataDirPath(canon, defCanon)
	}
	return scopedAccount, isDefaultDir
}

// NewVaultFromDir 按 环境变量 MAILBOX_MASTER_KEY -> 当前 dataDir/.master.key -> 按 dataDir 派生的专属系统 Keychain（默认目录或旧库兼容回退）顺序加载主密钥
func NewVaultFromDir(dataDir string, skipKeychain bool) (*Vault, error) {
	return NewVaultFromDirWithOptions(dataDir, VaultOptions{
		SkipKeychain: skipKeychain,
	})
}

// NewVaultFromDirWithOptions 根据平台运行策略初始化密钥保险箱，兼容桌面端零弹窗模式与未来 gomobile 宿主注入
func NewVaultFromDirWithOptions(dataDir string, opts VaultOptions) (*Vault, error) {
	if envKey := strings.TrimSpace(os.Getenv("MAILBOX_MASTER_KEY")); envKey != "" {
		if decoded, err := hex.DecodeString(envKey); err == nil && len(decoded) == 32 {
			return NewVault(decoded)
		}
		sum := sha256.Sum256([]byte("mailbox-hub-env-master:" + envKey))
		return NewVault(sum[:])
	}

	provider := opts.Provider
	if provider == nil {
		provider = osKeychainProvider{}
	}

	keyFile := filepath.Join(dataDir, ".master.key")
	scopedAccount := ScopedKeychainAccount(dataDir)
	allowLegacy := shouldAllowLegacyKeychainFallback(dataDir)

	// 1. 优先读取当前数据目录的 .master.key，确保同机多 --data-dir 实例严格使用各自密钥互不串号；
	//    当启用 PreferKeyfile（桌面 ad-hoc 签名）时零 Keychain 写回，避免重复弹出 macOS 钥匙串授权框。
	if raw, err := os.ReadFile(keyFile); err == nil {
		decoded, decErr := hex.DecodeString(strings.TrimSpace(string(raw)))
		if decErr == nil && len(decoded) == 32 {
			if !opts.SkipKeychain && !opts.PreferKeyfile {
				_ = provider.Save(scopedAccount, decoded)
			}
			return NewVault(decoded)
		}
	}

	// 2. 若本地 .master.key 不存在，优先按当前 dataDir 规范路径派生的专属 Keychain 条目查找；对默认目录或已存在旧数据库的实例兼容回退旧全局条目
	if !opts.SkipKeychain {
		if key, err := provider.Load(scopedAccount); err == nil && len(key) == 32 {
			_ = os.WriteFile(keyFile, []byte(hex.EncodeToString(key)+"\n"), 0o600)
			return NewVault(key)
		}
		if allowLegacy && scopedAccount != LegacyKeychainAccount {
			if legacyKey, err := provider.Load(LegacyKeychainAccount); err == nil && len(legacyKey) == 32 {
				if !opts.PreferKeyfile {
					_ = provider.Save(scopedAccount, legacyKey)
				}
				_ = os.WriteFile(keyFile, []byte(hex.EncodeToString(legacyKey)+"\n"), 0o600)
				return NewVault(legacyKey)
			}
		}
	}

	// 3. 首次初始化目录：生成全新 32 字节随机主密钥
	key := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, key); err != nil {
		return nil, fmt.Errorf("生成随机主密钥失败: %w", err)
	}

	savedKeychain := false
	if !opts.SkipKeychain && !opts.PreferKeyfile {
		if err := provider.Save(scopedAccount, key); err == nil {
			savedKeychain = true
		}
	}

	// 保存 0600 .master.key 供后台无 GUI 守护进程及桌面免弹窗模式读取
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

// NormalizeSecret 清洗用户粘贴的授权码（例如自动剔除 Gmail / Yahoo 16 位应用专用密码中的分组空格）
func NormalizeSecret(provider, secret string) string {
	trimmed := strings.TrimSpace(secret)
	p := strings.ToLower(strings.TrimSpace(provider))
	if p == "gmail" || p == "yahoo" || p == "qq" || p == "163" || p == "126" {
		noSpace := strings.ReplaceAll(trimmed, " ", "")
		if len(noSpace) == 16 && strings.Contains(trimmed, " ") {
			return noSpace
		}
	}
	return trimmed
}
