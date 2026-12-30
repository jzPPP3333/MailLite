//go:build lite

// Package onlyin 收敛 MailLite OnlyIn（纯收件轨道 onlyin-v*）专属的后端收信增强能力。
//
// 三层代码边界约定：
//   - A 共享底座层（默认无 build tag）：IMAP IDLE 连接、断线重连、历史回填、验证码提取、SQLite 索引与双视图公共 API；
//   - B OnlyIn 专属层（本目录，//go:build lite）：高密度批量接码看板、纯只读自动归档/过滤策略等仅纯收件形态启用的能力；
//   - C Full 专属层（//go:build !lite）：SMTP 发信、在线翻译、Bark/Telegram 外部推送、TOTP 与原地自更新。
package onlyin

// TrackTagPrefix 标识主仓同仓独立发布 OnlyIn 版本所使用的 Git 标签前缀。
const TrackTagPrefix = "onlyin-"
