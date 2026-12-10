# MailLite 与 `maillite-onlyin` 双仓库架构及单向同步说明

只收不发的纯收件版本已从本主仓库剥离至独立代码仓库 **[`maillite-onlyin`](https://github.com/jzPPP3333/maillite-onlyin)**（本地同级路径 `../maillite-onlyin`）：

- **主仓库 `MailLite`（`jzPPP3333/MailLite`）**：构建并发布包含双向 SMTP 收发、中英互译、通知推送、TOTP 两步验证与原地自更新的完整版（CLI、三端桌面安装包、Homebrew Formula 与 Docker 镜像）。
- **独立纯收件仓库 `maillite-onlyin`（`jzPPP3333/maillite-onlyin`）**：源码树物理移除全部发信、翻译、外部推送与自更新文件，标准 `go build` 与 `npm run build` 直接产出只连用户 IMAP 邮局的纯收件程序。

---

## 1. 两个仓库的功能与出站连接对照

| 模块 | 纯收件独立仓 (`maillite-onlyin`) | 主仓库完整版 (`MailLite`) |
| --- | --- | --- |
| 多邮箱 `IMAP IDLE` 只读收信 (`BODY.PEEK[]`) 与分批历史回填 | 内置 | 内置 |
| 收件箱 / 已发送 / 垃圾邮件分箱与 2 分钟垃圾箱巡检 | 内置（只读同步） | 内置（含远端 `Sent` 同步与发信后 `APPEND` 回写） |
| 国内外邮局代理分流与单账号独立代理（代理失效阻断直连） | 内置 | 内置 |
| 双视图界面（`/` 三栏 + `/tg` 对话视图）与 26 种离线品牌 SVG 图标 | 内置（首次默认打开 `/tg`） | 内置（首次默认打开 `/`） |
| `TeleMail (/tg)` 分类文件夹、紧凑媒体缩略图、图片/PDF 预览、5 秒 `Undo` 与 `.eml` 导出 | 内置（底部为只读拷码与状态悬浮岛） | 内置（底部支持连续回信并粘贴截图或拖拽附件） |
| Wails v3 桌面客户端（`Local / Attach / Remote` 切换、托盘拷码与系统通知） | 内置（`MailLite OnlyIn`） | 内置（`MailLite`） |
| 本地正则提码、`?redact=1` 脱敏 API、`mhb_*` 子 Bot 零正文接口与内存审计 | 内置 | 内置 |
| HTML 无脚本隔离渲染、深浅色主题跟随与追踪像素拦截 | 内置 | 内置 |
| 手机单次二维码配对与移动端 PWA | 内置 | 内置 |
| `/` 与 `/tg` SMTP 写信/回复/转发、`Cc/Bcc` 及含截图附件草稿 | 源码已物理移除 | 内置 |
| 外文邮件中英互译（`zh-CN ⇄ en`） | 源码已物理移除 | 内置（发往翻译接口前在本地替换敏感字段） |
| iOS Bark 推送与外部 Telegram Bot（`/otp`、`/latest`、`/status`） | 源码已物理移除 | 内置 |
| TOTP 动态口令两步验证 (2FA) | 移除界面与路由（共享数据目录时保留已有密钥不锁死登录） | 内置 |
| 版本检查与更新方式（无后台自动联网） | 仅前端浏览器直查官方仓库并展示升级命令，后端无外联接口 | 支持校验 `SHA256SUMS.txt` 后原地自更新 |
| 二进制出站连接目标 | 仅连接用户配置的 IMAP 邮局 | IMAP/SMTP 邮局 + 用户手动开启的翻译/Bark/TG/检查更新 |

---

## 2. 单向物理裁剪同步工作流（`make sync-lite`）

主仓库内部保留轻量的 `//go:build !lite` 与 `IS_LITE_EDITION` 裁剪锚点，通过 `./scripts/sync-lite-repo.sh`（`scripts/sync-lite-repo.py`）在每次收信内核或公共界面迭代后一键同步到 `maillite-onlyin` 独立仓库：

1. **物理排除外联与发信源码**：自动剔除后端 `smtp*.go`、`translator.go`、`bark.go`、`tgbot.go`、`selfupdate_full.go` 及前端写信弹窗、草稿、翻译语种与外部推送组件。
2. **去除编译标签并自动校验**：移除所有 `//go:build lite` 标签并固化 `IS_LITE_EDITION = true`，自动执行源码纯度扫描、版本锚点核对、文档体检、单测、Go 编译与 `strings` 审计。

```bash
# 在主仓库一键同步并校验 ../maillite-onlyin 独立纯收件仓库
make sync-lite

# 在独立纯收件仓库内直接校验构建与零外联符号
cd ../maillite-onlyin
make build
./bin/maillite-onlyin version
# 输出: mailbox-hub v1.3.12 [lite] (darwin/arm64)

strings ./bin/maillite-onlyin | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 未检出外发模块符号"
```
