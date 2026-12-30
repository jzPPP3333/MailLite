//go:build lite

package config

const (
	// Edition 标识当前编译产物的发行版本（"lite" -> OnlyIn 纯收件独立版）
	Edition = "lite"
	// EditionLabel 标识当前发行版本的统一中文名称
	EditionLabel = "OnlyIn 纯收件版"
	// OfficialRepo 标识当前发行版对应的官方 GitHub 仓库坐标（与主仓同仓双轨发布 onlyin-v*）
	OfficialRepo = "jzPPP3333/MailLite"
	// IsLite 标识已物理移除 SMTP 发信、在线翻译与外部推送模块的纯收件版
	IsLite = true
)
