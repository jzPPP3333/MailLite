//go:build !lite

package config

const (
	// Edition 标识当前编译产物的发行版本（"full" 完整功能版）
	Edition = "full"
	// IsLite 标识是否为物理移除外发/翻译/推送模块的纯收件版本
	IsLite = false
)
