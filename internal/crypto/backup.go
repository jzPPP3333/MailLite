package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	BackupFormatID           = "maillite-encrypted-backup"
	BackupFormatVersion      = 1
	BackupKDFPBKDF2SHA256    = "pbkdf2-sha256"
	BackupCipherAES256GCM    = "aes-256-gcm"
	DefaultBackupKDFIter     = 600000
	MinBackupKDFIter         = 10000
	MaxBackupKDFIter         = 5000000
	MinBackupPassphraseRunes = 6
	MaxBackupPassphraseBytes = 1024
	backupSaltBytes          = 32
	backupKeyBytes           = 32
)

var (
	// ErrWeakBackupPassphrase 表示备份加密口令为空或长度不足
	ErrWeakBackupPassphrase = errors.New("备份加密口令长度至少需要 6 个字符")
	// ErrInvalidBackupFormat 表示备份包 JSON 结构、标识或算法参数不受支持
	ErrInvalidBackupFormat = errors.New("无效或不受支持的 MailLite 加密备份包文件")
	// ErrBackupDecryptFailed 表示备份口令不正确或备份包密文已被篡改
	ErrBackupDecryptFailed = errors.New("备份口令不正确，或备份文件已损坏")
)

// EncryptedBackupEnvelope 表示落盘到 .mlbak 文件的外层加密信封（不含任何明文邮箱与分组元数据）
type EncryptedBackupEnvelope struct {
	Format     string `json:"format"`
	Version    int    `json:"version"`
	CreatedAt  string `json:"created_at"`
	KDF        string `json:"kdf"`
	KDFIter    int    `json:"kdf_iter"`
	Salt       string `json:"salt"`
	Cipher     string `json:"cipher"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
}

func validateBackupPassphrase(passphrase string, checkMinLen bool) error {
	if strings.TrimSpace(passphrase) == "" {
		if checkMinLen {
			return ErrWeakBackupPassphrase
		}
		return errors.New("请输入备份解密口令")
	}
	if len(passphrase) > MaxBackupPassphraseBytes {
		return errors.New("备份口令超出最大长度限制")
	}
	if checkMinLen && utf8.RuneCountInString(passphrase) < MinBackupPassphraseRunes {
		return ErrWeakBackupPassphrase
	}
	return nil
}

func buildBackupEnvelopeAAD(env EncryptedBackupEnvelope) []byte {
	return []byte(fmt.Sprintf(
		"%s|v=%d|kdf=%s|iter=%d|cipher=%s|ts=%s",
		env.Format,
		env.Version,
		env.KDF,
		env.KDFIter,
		env.Cipher,
		env.CreatedAt,
	))
}

// SealBackupJSON 使用默认高强度 PBKDF2-HMAC-SHA256 + AES-256-GCM 封装明文 JSON 载荷
func SealBackupJSON(plaintextJSON []byte, passphrase string) ([]byte, error) {
	return SealBackupJSONWithIter(plaintextJSON, passphrase, DefaultBackupKDFIter)
}

// SealBackupJSONWithIter 使用指定 KDF 迭代次数加密备份载荷并绑定外层信封 AAD
func SealBackupJSONWithIter(plaintextJSON []byte, passphrase string, kdfIter int) ([]byte, error) {
	if len(plaintextJSON) == 0 {
		return nil, errors.New("待加密的备份载荷不能为空")
	}
	if err := validateBackupPassphrase(passphrase, true); err != nil {
		return nil, err
	}
	if kdfIter < MinBackupKDFIter || kdfIter > MaxBackupKDFIter {
		return nil, fmt.Errorf("无效的密钥派生迭代次数: %d", kdfIter)
	}

	salt := make([]byte, backupSaltBytes)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return nil, fmt.Errorf("生成备份随机盐失败: %w", err)
	}

	derivedKey, err := pbkdf2.Key(sha256.New, passphrase, salt, kdfIter, backupKeyBytes)
	if err != nil {
		return nil, fmt.Errorf("派生备份密钥失败: %w", err)
	}
	defer clear(derivedKey)

	block, err := aes.NewCipher(derivedKey)
	if err != nil {
		return nil, fmt.Errorf("初始化备份加密器失败: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("初始化备份 GCM 失败: %w", err)
	}

	nonce := make([]byte, aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, fmt.Errorf("生成备份随机 Nonce 失败: %w", err)
	}

	env := EncryptedBackupEnvelope{
		Format:    BackupFormatID,
		Version:   BackupFormatVersion,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
		KDF:       BackupKDFPBKDF2SHA256,
		KDFIter:   kdfIter,
		Salt:      base64.StdEncoding.EncodeToString(salt),
		Cipher:    BackupCipherAES256GCM,
		Nonce:     base64.StdEncoding.EncodeToString(nonce),
	}

	aad := buildBackupEnvelopeAAD(env)
	sealed := aead.Seal(nil, nonce, plaintextJSON, aad)
	env.Ciphertext = base64.StdEncoding.EncodeToString(sealed)

	out, err := json.MarshalIndent(env, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("序列化加密备份包失败: %w", err)
	}
	return append(out, '\n'), nil
}

// OpenBackupJSON 校验并解密 MailLite 加密备份信封，还原原始明文 JSON 载荷
func OpenBackupJSON(envelopeBytes []byte, passphrase string) ([]byte, error) {
	trimmed := strings.TrimSpace(strings.TrimPrefix(string(envelopeBytes), "\ufeff"))
	if trimmed == "" {
		return nil, ErrInvalidBackupFormat
	}
	if err := validateBackupPassphrase(passphrase, false); err != nil {
		return nil, err
	}

	var env EncryptedBackupEnvelope
	if err := json.Unmarshal([]byte(trimmed), &env); err != nil {
		return nil, ErrInvalidBackupFormat
	}
	if env.Format != BackupFormatID || env.Version != BackupFormatVersion {
		return nil, ErrInvalidBackupFormat
	}
	if env.KDF != BackupKDFPBKDF2SHA256 || env.Cipher != BackupCipherAES256GCM {
		return nil, ErrInvalidBackupFormat
	}
	if env.KDFIter < MinBackupKDFIter || env.KDFIter > MaxBackupKDFIter {
		return nil, ErrInvalidBackupFormat
	}
	if strings.TrimSpace(env.CreatedAt) == "" {
		return nil, ErrInvalidBackupFormat
	}

	salt, err := base64.StdEncoding.DecodeString(strings.TrimSpace(env.Salt))
	if err != nil || len(salt) < 16 || len(salt) > 128 {
		return nil, ErrInvalidBackupFormat
	}
	nonce, err := base64.StdEncoding.DecodeString(strings.TrimSpace(env.Nonce))
	if err != nil {
		return nil, ErrInvalidBackupFormat
	}
	ciphertext, err := base64.StdEncoding.DecodeString(strings.TrimSpace(env.Ciphertext))
	if err != nil || len(ciphertext) == 0 {
		return nil, ErrInvalidBackupFormat
	}

	derivedKey, err := pbkdf2.Key(sha256.New, passphrase, salt, env.KDFIter, backupKeyBytes)
	if err != nil {
		return nil, ErrInvalidBackupFormat
	}
	defer clear(derivedKey)
	block, err := aes.NewCipher(derivedKey)
	if err != nil {
		return nil, ErrInvalidBackupFormat
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, ErrInvalidBackupFormat
	}
	if len(nonce) != aead.NonceSize() || len(ciphertext) < aead.Overhead() {
		return nil, ErrInvalidBackupFormat
	}

	aad := buildBackupEnvelopeAAD(env)
	plaintext, err := aead.Open(nil, nonce, ciphertext, aad)
	if err != nil {
		return nil, ErrBackupDecryptFailed
	}
	return plaintext, nil
}
