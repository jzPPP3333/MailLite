package crypto

import (
	"encoding/base32"
	"strings"
	"testing"
	"time"
)

func TestTOTPGenerateAndVerify(t *testing.T) {
	sec, err := GenerateTOTPSecret()
	if err != nil || len(sec) < 16 {
		t.Fatalf("GenerateTOTPSecret 失败: sec=%q err=%v", sec, err)
	}
	uri := BuildOTPAuthURI(sec, "admin")
	if !strings.HasPrefix(uri, "otpauth://totp/MailLite:admin?") {
		t.Fatalf("BuildOTPAuthURI 异常: %q", uri)
	}

	key, _ := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(sec)
	now := time.Unix(1700000000, 0)
	code := computeHOTP(key, uint64(now.Unix()/30))

	if !VerifyTOTP(sec, code, now) {
		t.Fatalf("当前窗口验证码校验应通过")
	}
	// 验证 +25 秒偏移仍在容差窗口内
	if !VerifyTOTP(sec, code, now.Add(25*time.Second)) {
		t.Fatalf("+1 容差窗口校验应通过")
	}
	if VerifyTOTP(sec, "000000", now) && code != "000000" {
		t.Fatalf("错误验证码不应通过")
	}
}
