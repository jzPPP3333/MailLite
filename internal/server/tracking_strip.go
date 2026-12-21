package server

import (
	"net/url"
	"strings"
)

var trackingParamExact = map[string]struct{}{
	"fbclid": {}, "gclid": {}, "dclid": {}, "gbraid": {}, "wbraid": {},
	"msclkid": {}, "twclid": {}, "ttclid": {}, "li_fat_id": {}, "igshid": {}, "igs": {},
	"mc_cid": {}, "mc_eid": {}, "mkt_tok": {}, "_hsenc": {}, "_hsmi": {},
	"vero_id": {}, "vero_conv": {}, "oly_enc_id": {}, "oly_anon_id": {},
	"rb_clickid": {}, "s_cid": {}, "wickedid": {}, "yclid": {}, "_openstat": {},
	"spm": {}, "scm": {}, "algo_pvid": {}, "btsid": {},
}

var trackingParamPrefixes = []string{
	"utm_", "hsa_", "mtm_", "pk_", "matomo_", "piwik_",
}

var presignedExemptExact = map[string]struct{}{
	"x-amz-signature": {}, "x-amz-credential": {}, "x-amz-algorithm": {}, "x-amz-date": {},
	"x-amz-expires": {}, "x-amz-signedheaders": {}, "x-amz-security-token": {},
	"x-goog-signature": {}, "x-goog-credential": {}, "x-goog-algorithm": {},
	"googleaccessid": {}, "ossaccesskeyid": {}, "q-sign-algorithm": {}, "q-signature": {},
	"signature": {}, "sig": {}, "se": {}, "sv": {}, "sp": {}, "sr": {}, "st": {},
	"policy": {}, "key-pair-id": {}, "jwt": {}, "token": {}, "authtoken": {},
	"access_token": {}, "id_token": {}, "code": {}, "state": {},
	"samlrequest": {}, "samlresponse": {},
}

func normalizedQueryKey(seg string) string {
	key := seg
	if i := strings.IndexByte(key, '='); i >= 0 {
		key = key[:i]
	}
	if decoded, err := url.QueryUnescape(key); err == nil {
		key = decoded
	}
	return strings.ToLower(key)
}

func isTrackingParamKey(keyLower string) bool {
	if _, ok := trackingParamExact[keyLower]; ok {
		return true
	}
	for _, p := range trackingParamPrefixes {
		if strings.HasPrefix(keyLower, p) {
			return true
		}
	}
	return false
}

func isPresignedExemptKey(keyLower string) bool {
	_, ok := presignedExemptExact[keyLower]
	return ok
}

// StripTrackingParamsPreservingOrder 按原始 & 分段保序剥离常见追踪参数，
// 遇云预签名/一次性鉴权参数整串原样豁免，绝不重排或改写原有百分号编码。
func StripTrackingParamsPreservingOrder(rawURL string) string {
	lower := strings.ToLower(rawURL)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		return rawURL
	}
	qIdx := strings.IndexByte(rawURL, '?')
	if qIdx < 0 {
		return rawURL
	}
	fragment := ""
	beforeFrag := rawURL
	if fIdx := strings.IndexByte(rawURL, '#'); fIdx >= 0 {
		beforeFrag = rawURL[:fIdx]
		fragment = rawURL[fIdx:]
	}
	// 重新定位 ?（base 内不会因 fragment 改变）
	qIdx = strings.IndexByte(beforeFrag, '?')
	if qIdx < 0 {
		return rawURL
	}
	base := beforeFrag[:qIdx]
	rawQuery := beforeFrag[qIdx+1:]

	segments := strings.Split(rawQuery, "&")
	for _, seg := range segments {
		if isPresignedExemptKey(normalizedQueryKey(seg)) {
			return rawURL
		}
	}

	kept := make([]string, 0, len(segments))
	for _, seg := range segments {
		key := normalizedQueryKey(seg)
		if isTrackingParamKey(key) {
			continue
		}
		kept = append(kept, seg)
	}
	if len(kept) == 0 {
		return base + fragment
	}
	return base + "?" + strings.Join(kept, "&") + fragment
}
