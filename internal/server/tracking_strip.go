package server

import "mailbox-hub/internal/mail"

// StripTrackingParamsPreservingOrder 按原始 & 分段保序剥离常见追踪参数，
// 遇云预签名/一次性鉴权参数整串原样豁免，绝不重排或改写原有百分号编码。
func StripTrackingParamsPreservingOrder(rawURL string) string {
	return mail.StripTrackingParamsPreservingOrder(rawURL)
}
