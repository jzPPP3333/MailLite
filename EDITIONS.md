# MailLite 双版本架构说明：Lite 纯收件版 vs Full 完整版

MailLite 采用同源单仓库与编译期物理裁剪架构（Go Build Tag `-tags lite` + Vite `VITE_EDITION=lite` Tree-Shaking），在每次发布时同步构建 **Lite 纯收件版**与 **Full 完整版**两个独立单文件可执行程序，分别面向只读收信与双向收发场景。

两个版本均内置完整的经典三栏收件台（`/`）与 `TeleMail` 对话聚合界面（`/tg`）。

---

## 1. 功能与出站网络边界对照表

| 能力模块 | Lite 纯收件版 (`maillite-lite`) | Full 完整版 (`maillite-full`) |
| --- | --- | --- |
| 多邮箱 `IMAP IDLE` 实时只读收信 (`BODY.PEEK[]`) | 内置 | 内置 |
| 收件箱全量历史倒序回填（断点续传 + `sender_key` 复合索引） | 内置 | 内置 |
| 三分划信箱隔离（收件箱 / 已发送 / 垃圾邮件）与 2 分钟垃圾箱巡检 | 内置（只读同步） | 内置（含远端 `Sent` 双向同步与 `APPEND` 回写） |
| 国内外邮箱代理分流（海外走代理 / 国内直连） | 内置 | 内置 |
| 双视图界面（`/` 悬浮三岛三栏 + `/tg` 对话聚合台）与离线品牌 SVG 头像 | 内置（默认进入 `/tg`，记忆上次视图） | 内置（默认进入 `/`，记忆上次视图） |
| `TeleMail (/tg)` 气泡/卡片流、分类文件夹、5 秒 `Undo` 恢复、图片/PDF 轻预览与 `.eml` 导出 | 内置（只读广播底栏，无发信框） | 内置（底部输入框支持双向回复与粘贴截图附件） |
| Wails v3 原生跨平台桌面客户端（`Local / Attach / Remote` 三态热切换与托盘一键复制验证码） | 内置 | 内置 |
| 本地正则提取 4~8 位验证码与确认链接（含 Catch-All 子地址隔离） | 内置（36px 智能胶囊条 + 置顶验证码 Bot） | 内置（36px 智能胶囊条 + 置顶验证码 Bot） |
| `/tg` 验证码速递 Bot「接码连接与审计」（`Alt+I`）抽屉、`?redact=1` 零摘要脱敏 API 与 50 条内存审计 | 内置（`/api/v1/otp/latest` & `/api/v1/messages`） | 内置（`/api/v1/otp/latest` & `/api/v1/messages`） |
| HTML 无脚本安全隔离 + 日夜间主题跟随 + 追踪像素拦截 + 本地星标 | 内置 | 内置 |
| 手机一次性二维码配对与移动端 PWA | 内置 | 内置 |
| 面向 AI Coding Agent 的结构化 CLI 子命令 | 默认不内置（预留 `custom_agent_cli` 本地自建扩展桩） | 默认不内置（预留 `custom_agent_cli` 本地自建扩展桩） |
| `/` 三栏与 `/tg` 统一 SMTP 写信/回复/转发、`Cc/Bcc`（物理剥离 `Bcc`）与本地草稿防丢 | 编译期物理移除 | 内置 |
| 外文邮件保留排版中英双向自动识别互译（`zh-CN ⇄ en`） | 编译期物理移除 | 内置（含本地敏感信息遮罩） |
| iOS Bark 锁屏推送与外部 Telegram Bot（`/otp`、`/latest`、`/status`）查码 | 编译期物理移除 | 内置 |
| 公网 TOTP 动态两步验证 (2FA) | 精简移除（界面与路由隔离，兼容共享数据目录） | 内置 |
| 版本检查与升级方式（无后台静默联网） | 浏览器侧手动检查并复制升级命令（二进制零外联） | 支持单文件 `SHA256SUMS.txt` 验签自更新与热重启 |
| 二进制出站网络目标 | 仅只读连接用户配置的 IMAP 邮局 | IMAP/SMTP 邮局 + 按需启用的翻译/Bark/TG/手动自更新 |

---

## 2. 编译期物理裁剪原理

`Lite 纯收件版`在编译阶段将发信与第三方外联代码从可执行文件中物理排除，而非运行时隐藏界面开关：

1. **后端 Go `-tags lite` 文件级隔离**：
   - 本地只读聚合接口（`internal/server/handlers_tg_read.go`：`/api/tg/threads`、`/api/tg/messages`、`/api/tg/prefs`、`/api/tg/triage`）由本地 SQLite 驱动，双版本共享；
   - `internal/mail/smtp.go`（`//go:build !lite`）不参与编译，`net/smtp` 发信协议栈不进入二进制；
   - `internal/translate/translator.go`（`//go:build !lite`）不参与编译，不含 `translate.googleapis.com` 域名或请求逻辑；
   - `internal/notify/bark.go` 与 `internal/notify/tgbot.go`（`//go:build !lite`）不参与编译，不含 `api.day.app`、`api.telegram.org` 请求或后台轮询协程；
   - 服务端路由层在 `config.IsLite` 下不注册 `/api/tg/send`、`/api/messages/{id}/translate`、`/api/notify/test-bark`、`/api/notify/test-tg`、`/api/settings/totp/*`、`/api/system/update/check`、`/api/system/update/apply` 端点（请求直接返回 `404`）。
2. **前端 `dist_lite` 独立嵌入目录与 `VITE_EDITION=lite` Tree-Shaking**：
   - Lite 版前端产物输出至独立的 `internal/server/dist_lite`（由 `embed_lite.go` 嵌入），与 Full 版 `internal/server/dist` 物理隔离，避免交叉构建串包；
   - 构建时 `IS_LITE_EDITION` 折叠为常量 `true`，Rollup 保留只读版 `TeleMail (/tg)` 组件树，丢弃 `TelegramComposeModal`、底部 SMTP 发信框、在线翻译控件及 Bark/TG 推送设置卡。

### 审计验证命令

编译后可通过 `strings` 检验 `Lite 纯收件版`二进制文件是否包含任何外发服务域名或 SMTP 客户端符号：

```bash
make build-lite
./bin/mailbox-hub-lite version
# 输出: mailbox-hub v1.3.0 [lite] (darwin/arm64)

strings ./bin/mailbox-hub-lite | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 零外发模块残留"
```

---

## 3. 本地构建与容器部署

### 本地编译
```bash
# 同时编译 Lite 纯收件版 (bin/mailbox-hub-lite) 与 Full 完整版 (bin/mailbox-hub)
make build-both

# 编译并运行 Lite 纯收件版
make run-lite

# 编译并运行 Full 完整版
make run

# 交叉编译双版本全平台发行二进制（输出至 dist/）
make release-all

# 编译 macOS 原生 Wails v3 双版本桌面客户端与 .dmg 安装包（独立 desktop/ 子模块）
make desktop-dmg-both
```

### Docker Compose 部署
```bash
# 部署 Full 完整版
MAILBOX_ACCESS_PIN="你的安全口令" docker compose up -d --build

# 部署 Lite 纯收件版
MAILBOX_ACCESS_PIN="你的安全口令" docker compose -f docker-compose.lite.yml up -d --build
```
