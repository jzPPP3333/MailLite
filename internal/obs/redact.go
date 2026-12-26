package obs

import (
	"log/slog"
	"regexp"
	"strings"
	"unicode/utf8"
)

const RedactedPlaceholder = "[REDACTED]"

var (
	reSensitiveJWT           = regexp.MustCompile(`eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]*`)
	reSensitiveMSRefresh     = regexp.MustCompile(`(?:M\.[A-Za-z0-9._\-*]{16,}|[01]\.A[A-Za-z0-9._\-]{20,})`)
	reSensitiveGoogleRefresh = regexp.MustCompile(`1//[A-Za-z0-9_\-]{16,}`)
	reSensitiveGoogleAccess  = regexp.MustCompile(`ya29\.[A-Za-z0-9._\-]+`)
	reSensitiveGoogleSecret  = regexp.MustCompile(`GOCSPX-[A-Za-z0-9_\-]+`)
	reSensitiveBearer        = regexp.MustCompile(`(?i)bearer\s+[A-Za-z0-9._\-~+/]{16,}=*`)
	reSensitiveTokenParam    = regexp.MustCompile(`(?i)(?:refresh_token|access_token|client_secret|authtoken)=[^&\s]+`)
	reSensitiveMailLiteToken = regexp.MustCompile(`(?:mht|mhb|mhs)_[A-Za-z0-9._\-]+`)
	reSensitiveTelegramToken = regexp.MustCompile(`\b\d{8,12}:[A-Za-z0-9_-]{30,}\b`)
	reEmailAddress           = regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`)
)

// MaskEmail 将邮箱本地部分替换为首字符 + ***（空本地部分返回 ***@domain），幂等处理已脱敏地址。
func MaskEmail(email string) string {
	email = strings.TrimSpace(email)
	at := strings.LastIndexByte(email, '@')
	if at < 0 {
		return email
	}
	local := email[:at]
	domain := email[at+1:]
	if local == "" || local == "***" {
		return "***@" + domain
	}
	if strings.HasSuffix(local, "***") {
		return email
	}
	_, size := utf8.DecodeRuneInString(local)
	if size <= 0 {
		return "***@" + domain
	}
	return local[:size] + "***@" + domain
}

// Redact 对文本中的凭据、令牌与邮箱地址统一脱敏。
func Redact(s string) string {
	if s == "" {
		return s
	}
	s = reSensitiveJWT.ReplaceAllString(s, RedactedPlaceholder)
	s = reSensitiveMSRefresh.ReplaceAllString(s, RedactedPlaceholder)
	s = reSensitiveGoogleRefresh.ReplaceAllString(s, RedactedPlaceholder)
	s = reSensitiveGoogleAccess.ReplaceAllString(s, RedactedPlaceholder)
	s = reSensitiveGoogleSecret.ReplaceAllString(s, RedactedPlaceholder)
	s = reSensitiveBearer.ReplaceAllString(s, "Bearer "+RedactedPlaceholder)
	s = reSensitiveTokenParam.ReplaceAllString(s, RedactedPlaceholder)
	s = reSensitiveMailLiteToken.ReplaceAllString(s, RedactedPlaceholder)
	s = reSensitiveTelegramToken.ReplaceAllString(s, RedactedPlaceholder)
	s = reEmailAddress.ReplaceAllStringFunc(s, MaskEmail)
	return s
}

// RedactAttrs 作为 slog ReplaceAttr 钩子，对消息与全部字符串属性（含嵌套 Group、error）统一脱敏。
func RedactAttrs(groups []string, a slog.Attr) slog.Attr {
	v := a.Value
	if v.Kind() == slog.KindAny {
		if _, ok := v.Any().(slog.LogValuer); ok {
			v = v.Resolve()
		}
	}
	switch v.Kind() {
	case slog.KindString:
		return slog.Attr{Key: a.Key, Value: slog.StringValue(Redact(v.String()))}
	case slog.KindGroup:
		attrs := v.Group()
		out := make([]slog.Attr, len(attrs))
		for i, sub := range attrs {
			out[i] = RedactAttrs(append(append([]string{}, groups...), a.Key), sub)
		}
		return slog.Attr{Key: a.Key, Value: slog.GroupValue(out...)}
	case slog.KindAny:
		if err, ok := v.Any().(error); ok {
			return slog.Attr{Key: a.Key, Value: slog.StringValue(Redact(err.Error()))}
		}
	}
	return slog.Attr{Key: a.Key, Value: v}
}
