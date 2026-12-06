//go:build lite

package translate

import (
	"context"
	"errors"
)

// Result 保持翻译结果结构定义兼容（Lite 版物理移除所有外部翻译网络请求）
type Result struct {
	TranslatedSubject string `json:"translated_subject"`
	TranslatedBody    string `json:"translated_body"`
	TranslatedHTML    string `json:"translated_html,omitempty"`
	HasTranslatedHTML bool   `json:"has_translated_html"`
	SourceLang        string `json:"source_lang"`
}

func IsSensitiveAuthMail(_, _, _ string) bool { return true }
func NeedsTranslation(_, _, _ string) bool    { return false }

func MergeBilingualHTML(origHTML, _ string) string { return origHTML }

func ToSimplifiedChinese(_ context.Context, _, _, _, _ string, _ ...string) (*Result, error) {
	return nil, errors.New("当前运行的是 Lite 极简纯收件版，已物理移除在线翻译模块")
}
