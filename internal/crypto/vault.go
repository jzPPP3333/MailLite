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
	"regexp"
	"strings"
	"unicode"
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

var (
	reGrouped16AppPwd = regexp.MustCompile(`^[A-Za-z0-9]{4}(?:\s+[A-Za-z0-9]{4}){3}$`)
	reAppleAppPwd     = regexp.MustCompile(`^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$`)
)

func isZeroWidthFormatRune(r rune) bool {
	switch r {
	case '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff':
		return true
	default:
		return false
	}
}

func isASCIIAlphaNum(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')) {
			return false
		}
	}
	return true
}

// NormalizeSecret 清洗用户从网页复制粘贴的授权码或应用专用密码：
//   - 剥离首尾空白与不可见零宽字符（\u200b / \ufeff 等）；
//   - 对任意服务商（含 Google Workspace custom 域名、Gmail、Fastmail、QQ、Yahoo、AOL 等）粘贴的 4×4 分组 16 位应用密码（含 \u00A0 不换行空格）自动剥离组间空白；
//   - 对 iCloud App 专用密码（xxxx-xxxx-xxxx-xxxx）剥离连字符两侧误带空白并保留标准连字符；
//   - 普通非分组含空格自设密码原样保留中间空格。
func NormalizeSecret(provider, secret string) string {
	cleaned := strings.TrimFunc(secret, func(r rune) bool {
		return unicode.IsSpace(r) || isZeroWidthFormatRune(r)
	})
	if cleaned == "" {
		return ""
	}

	// 剔除密码内部可能混入的网页零宽格式字符，并将 NBSP (\u00A0) 视为空白检测分组形态
	var normSpaceBuf strings.Builder
	var strippedSpaceBuf strings.Builder
	normSpaceBuf.Grow(len(cleaned))
	strippedSpaceBuf.Grow(len(cleaned))
	hadInnerSpace := false
	hadZeroWidth := false

	for _, r := range cleaned {
		if isZeroWidthFormatRune(r) {
			hadZeroWidth = true
			continue
		}
		if unicode.IsSpace(r) || r == '\u00a0' {
			hadInnerSpace = true
			normSpaceBuf.WriteByte(' ')
			continue
		}
		normSpaceBuf.WriteRune(r)
		strippedSpaceBuf.WriteRune(r)
	}

	base := cleaned
	if hadZeroWidth {
		var keepSpaceBuf strings.Builder
		keepSpaceBuf.Grow(len(cleaned))
		for _, r := range cleaned {
			if !isZeroWidthFormatRune(r) {
				keepSpaceBuf.WriteRune(r)
			}
		}
		base = keepSpaceBuf.String()
	}

	if !hadInnerSpace {
		return base
	}

	normSpaced := normSpaceBuf.String()
	noSpace := strippedSpaceBuf.String()

	// 1. 通用 4×4 分组 16 位字母数字专用密码（覆盖 Gmail、Google Workspace 企业域名、Fastmail、Yahoo、QQ 等网页复制格式）
	if len(noSpace) == 16 && isASCIIAlphaNum(noSpace) && reGrouped16AppPwd.MatchString(normSpaced) {
		return noSpace
	}

	// 2. 明确采用 16 位无空格授权码的服务商：即便粘贴时在任意位置混入空格/NBSP/Tab，只要去白后恰好为 16 位字母数字即自动收敛
	p := strings.ToLower(strings.TrimSpace(provider))
	switch p {
	case "gmail", "yahoo", "qq", "163", "126", "fastmail", "yandex", "aol":
		if len(noSpace) == 16 && isASCIIAlphaNum(noSpace) {
			return noSpace
		}
	case "icloud":
		if reAppleAppPwd.MatchString(noSpace) {
			return noSpace
		}
	}

	// 3. 任意 provider 下若去空白后命中标准 Apple xxxx-xxxx-xxxx-xxxx 形态（如 iCloud+ 自定义域名选了 custom），同样去除多余空白
	if reAppleAppPwd.MatchString(noSpace) {
		return noSpace
	}

	return base
}
