//go:build lite

package config

const (
	// Edition 标识当前编译产物的发行版本（"lite" -> Lite 纯收件版）
	Edition = "lite"
	// EditionLabel 标识当前发行版本的统一中文名称
	EditionLabel = "Lite 纯收件版"
	// IsLite 标识已通过编译标签物理移除 SMTP 发信、在线翻译与外部推送模块的 Lite 纯收件版
	IsLite = true
)
