//go:build lite

package config

const (
	// Edition 标识当前编译产物的发行版本（"lite" 极简纯收件版）
	Edition = "lite"
	// IsLite 标识已通过编译标签物理移除 SMTP 发信、在线翻译与外部推送模块
	IsLite = true
)
