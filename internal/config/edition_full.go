//go:build !lite

package config

const (
	// Edition 标识当前编译产物的发行版本（"full" -> Full 完整版）
	Edition = "full"
	// EditionLabel 标识当前发行版本的统一中文名称
	EditionLabel = "Full 完整版"
	// OfficialRepo 标识当前发行版对应的官方 GitHub 仓库坐标
	OfficialRepo = "jzPPP3333/MailLite"
	// IsLite 标识是否为物理移除外发/翻译/推送模块的纯收件版
	IsLite = false
)
