package crypto

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"io"
	"net/url"
	"strings"
	"time"
)

var base32NoPad = base32.StdEncoding.WithPadding(base32.NoPadding)

// GenerateTOTPSecret 生成 160-bit 随机 Base32 TOTP 密钥（兼容 Google Authenticator 与 iOS 密码 App）
func GenerateTOTPSecret() (string, error) {
	buf := make([]byte, 20)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return "", fmt.Errorf("生成随机 TOTP 密钥失败: %w", err)
	}
	return base32NoPad.EncodeToString(buf), nil
}

// BuildOTPAuthURI 构建标准 otpauth:// URI（iOS / macOS 点击可直接唤起系统密码 App 绑定）
func BuildOTPAuthURI(secret, accountLabel string) string {
	if strings.TrimSpace(accountLabel) == "" {
		accountLabel = "MailLite"
	}
	q := url.Values{}
	q.Set("secret", strings.ToUpper(strings.TrimSpace(secret)))
	q.Set("issuer", "MailLite")
	q.Set("algorithm", "SHA1")
	q.Set("digits", "6")
	q.Set("period", "30")
	return fmt.Sprintf("otpauth://totp/MailLite:%s?%s", url.PathEscape(accountLabel), q.Encode())
}

// GenerateTOTPCode 按当前时间窗口计算 6 位 TOTP 动态验证码
func GenerateTOTPCode(secret string, now time.Time) (string, error) {
	cleanSecret := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secret), " ", ""))
	key, err := base32NoPad.DecodeString(strings.TrimRight(cleanSecret, "="))
	if err != nil || len(key) == 0 {
		return "", fmt.Errorf("无效的 TOTP 密钥")
	}
	counter := uint64(now.Unix() / 30)
	return computeHOTP(key, counter), nil
}

// VerifyTOTP 校验 6 位动态验证码（允许 ±1 个 30 秒时间窗口容忍设备轻微时钟偏差）
func VerifyTOTP(secret, code string, now time.Time) bool {
	cleanCode := strings.ReplaceAll(strings.TrimSpace(code), " ", "")
	if len(cleanCode) != 6 {
		return false
	}
	cleanSecret := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secret), " ", ""))
	key, err := base32NoPad.DecodeString(strings.TrimRight(cleanSecret, "="))
	if err != nil || len(key) == 0 {
		return false
	}

	counter := now.Unix() / 30
	for offset := int64(-1); offset <= 1; offset++ {
		expected := computeHOTP(key, uint64(counter+offset))
		if subtle.ConstantTimeCompare([]byte(cleanCode), []byte(expected)) == 1 {
			return true
		}
	}
	return false
}

func computeHOTP(key []byte, counter uint64) string {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], counter)

	mac := hmac.New(sha1.New, key)
	_, _ = mac.Write(buf[:])
	sum := mac.Sum(nil)

	offset := sum[len(sum)-1] & 0x0f
	binCode := (uint32(sum[offset]&0x7f) << 24) |
		(uint32(sum[offset+1]) << 16) |
		(uint32(sum[offset+2]) << 8) |
		uint32(sum[offset+3])

	otp := binCode % 1000000
	return fmt.Sprintf("%06d", otp)
}
