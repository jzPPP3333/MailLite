# MailLite 同仓双轨架构（Full `v*` 与 OnlyIn `onlyin-v*`）及三层代码边界说明

`MailLite` 与只收不发的纯收件版 `MailLite OnlyIn` 统一在主仓库 **[`jzPPP3333/MailLite`](https://github.com/jzPPP3333/MailLite)** 内维护，通过**双前缀标签（Tag）独立发版**解耦两条产品的迭代节奏：

- **完整版轨道 `MailLite`（标签 `v*.*.*`，GitHub `Latest`）**：包含双向 SMTP 收发、中英互译、通知推送、TOTP 两步验证与校验 `SHA256SUMS.txt` 的原地自更新。
- **纯收件轨道 `MailLite OnlyIn`（标签 `onlyin-v*.*.*`，`--latest=false`）**：编译期剔除 SMTP 发信、在线翻译与外部推送，保留 GitHub 官方源验签自动更新。
- **零外联与源码快照审计**：CI 对每个 OnlyIn 二进制执行 `strings` 零外联符号硬校验，并随 Release 附带纯收件源码包 `maillite-onlyin-*-source.tar.gz`。

---

## 1. 两条发行轨道的功能与出站连接对照

| 模块 | 纯收件轨道 (`onlyin-v*` · OnlyIn) | 完整版轨道 (`v*` · Full) |
| --- | --- | --- |
| 多邮箱 `IMAP IDLE` 只读收信 (`BODY.PEEK[]`) 与分批历史回填 | 内置 | 内置 |
| 收件箱 / 已发送 / 垃圾邮件分箱与 2 分钟垃圾箱巡检 | 内置（只读同步） | 内置（含远端 `Sent` 同步与发信后 `APPEND` 回写） |
| 国内外邮局代理分流与单账号独立代理（代理失效阻断直连） | 内置 | 内置 |
| 双视图界面（`/` 三栏 + `/tg` 对话视图）与 26 种离线品牌 SVG 图标 | 内置（首次默认打开 `/tg`，按需懒加载，视图切换收口至设置与 `⌘K`，保留壁纸与只读分享） | 内置（首次默认打开 `/`） |
| `TeleMail (/tg)` 分类文件夹、紧凑媒体缩略图、图片/PDF 预览、5 秒 `Undo` 与 `.eml` 导出 | 内置（底部为只读拷码与状态悬浮岛） | 内置（底部支持连续回信并粘贴截图或拖拽附件） |
| Wails v3 桌面客户端（`Local / Attach / Remote` 切换、托盘拷码与系统通知） | 内置（`MailLite OnlyIn`，支持托盘最新验证码直显与剪贴板定时自动清空） | 内置（`MailLite`，支持托盘最新验证码直显与剪贴板定时自动清空） |
| 本地正则提码、`?redact=1` 脱敏 API、`mhb_*` 子 Bot 零正文接口与内存审计 | 内置（含等待雷达条、提码诊断、子地址别名生成、账号分组及 Chrome MV3 扩展） | 内置（含等待雷达条、提码诊断、子地址别名生成、账号分组及 Chrome MV3 扩展） |
| HTML 无脚本隔离渲染、深浅色主题跟随与追踪像素拦截 | 强制阻断所有远程图片并物理移除外链图片代理端点 | 内置（支持严格阻断、智能拦追踪与账号代理加载外图） |
| 手机单次二维码配对与移动端 PWA | 内置 | 内置 |
| `/` 与 `/tg` SMTP 写信/回复/转发、`Cc/Bcc` 及含截图附件草稿 | 编译期物理剔除 | 内置 |
| 外文邮件中英互译（`zh-CN ⇄ en`） | 编译期物理剔除 | 内置（发往翻译接口前在本地替换敏感字段） |
| iOS Bark 推送与外部 Telegram Bot（`/otp`、`/latest`、`/status`） | 编译期物理剔除 | 内置 |
| TOTP 动态口令两步验证 (2FA) | 移除界面与路由（共享数据目录时保留已有密钥不锁死登录） | 内置 |
| 版本检查与更新方式（无后台静默联网，自动更新默认关闭） | 仅通过 GitHub 官方源查本仓 `onlyin-v*` 标签，支持开启 SHA-256 验签自动下载与原地自更新（不接入第三方镜像） | 支持通过官方源或镜像源校验 `SHA256SUMS.txt` 后自动下载与原地自更新（仅匹配 `v*` 标签） |
| 二进制出站连接目标 | 用户配置的 IMAP 邮局 + 手动检查或显式开启自动更新时的 GitHub 官方源 | IMAP/SMTP 邮局 + 用户手动开启的翻译/Bark/TG/检查更新 |

---

## 2. 三层代码归属与双轨发版取舍规范

为兼顾“收信底层同步受益”与“OnlyIn 独立强化收信能力”，日常开发按三层边界落盘：

| 层级 | 代码范围 | 存放目录与构建约束 | 发版联动策略 |
| --- | --- | --- | --- |
| **A. 共享收信与界面底座** | `IMAP IDLE` 保活与重连、历史回填、验证码提取规则、SQLite 检索、代理分流、三栏与 `/tg` 渲染性能、Wails 桌面壳子 | 仓库默认目录（无条件编译标签），写一次双端生效 | 高危收信或安全修复双轨同发；常规小优化留存主干，随下次发版自然带出 |
| **B. OnlyIn 专属收信强化** | 纯只读高密度接码看板、只读自动化过滤/归档规则、无写信干扰的专属快捷键与只读工作台视图 | 后端统一放入 `internal/onlyin/`（`//go:build lite`），前端统一放入 `web/src/onlyin/` | 随时独立打 `onlyin-vX.Y.Z` 标签发版，无需等待 Full 版本节奏 |
| **C. Full 外联与双向能力** | SMTP 发信/草稿/附件、在线翻译、Bark/Telegram 推送、TOTP、原地自更新 | `//go:build !lite` 与 Full 专属前端模块 | 仅打 `vX.Y.Z` 标签发 Full 版，OnlyIn 轨道无需跟发空版本 |

---

## 3. 本地构建、零外联校验与独立发版命令

```bash
# 1. 本地编译 OnlyIn 纯收件版单文件并校验零外联符号
make build-lite
./bin/mailbox-hub-lite version
# 输出: mailbox-hub v1.3.25 [lite] (darwin/arm64)

strings ./bin/mailbox-hub-lite | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 未检出外发模块符号"

# 2. 运行 OnlyIn 编译标签下的全量 Go 竞态单测
make test-lite

# 3. 独立发布 OnlyIn 新版本（不修改 Full 版 main.go 版本锚点，不抢占 GitHub Latest 标记）
# 先在 CHANGELOG.onlyin.md 补充版本说明，然后直接推送 onlyin-v* 标签：
git tag -a onlyin-v1.4.0 -m "MailLite OnlyIn v1.4.0"
git push origin onlyin-v1.4.0

# 4. 按需在本地导出已物理剥离全部外联 Go 源码文件的纯收件源码树快照
make sync-lite LITE_SNAP_DIR=/tmp/maillite-onlyin-audit
```
