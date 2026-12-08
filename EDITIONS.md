# MailLite 双版本架构说明：Lite 纯收件版 vs Full 完整版

MailLite 在同一套源码下通过编译条件（Go `-tags lite` 与前端 `VITE_EDITION=lite` Tree-Shaking）构建出 **Lite 纯收件版**和 **Full 完整版**两个独立程序，分别对应只读收信接码与日常双向收发两类需求。

两个版本都包含三栏视图（`/`）和 `TeleMail` 对话视图（`/tg`），并同时提供单文件 CLI、Docker 镜像与桌面客户端安装包。

---

## 1. 功能与出站网络对照表

| 模块 | Lite 纯收件版 (`maillite-lite`) | Full 完整版 (`maillite-full`) |
| --- | --- | --- |
| 多邮箱 `IMAP IDLE` 只读收信 (`BODY.PEEK[]`) | 内置 | 内置 |
| 历史邮件分批倒序回填（断点续传 + `sender_key` 索引） | 内置 | 内置 |
| 收件箱 / 已发送 / 垃圾邮件分箱与 2 分钟垃圾箱巡检 | 内置（只读同步） | 内置（含远端 `Sent` 同步与发信后 `APPEND` 回写） |
| 国内外邮局代理分流与单账号独立代理（四段格式批量导入、代理失效阻断直连） | 内置 | 内置 |
| 双视图界面（`/` 三栏 + `/tg` 对话视图）、统一石墨灰深色主题与离线品牌 SVG 图标 | 内置（首次默认打开 `/tg`，记住上次选择） | 内置（首次默认打开 `/`，记住上次选择） |
| `TeleMail (/tg)` 分类文件夹、触底/上滑分页、图片内联缩略图、5 秒 `Undo`、图片/PDF 预览与 `.eml` 导出 | 内置（底部无回复输入框） | 内置（底部支持多轮连续回复并粘贴截图或拖拽附件） |
| Wails v3 桌面客户端（`Local / Attach / Remote` 切换、`Attach` 内置前端与一键接管旧服务、三端系统通知与托盘拷码） | 内置 | 内置 |
| 本地正则提取 4～8 位数字或字母数字验证码与确认链接（含 Catch-All 子地址匹配） | 内置 | 内置 |
| `/tg` 验证码 Bot「接码连接与审计」（`Alt+I`）、`?redact=1` 脱敏 API 与 50 条内存记录 | 内置（`/api/v1/otp/latest` & `/api/v1/messages`） | 内置（`/api/v1/otp/latest` & `/api/v1/messages`） |
| HTML 无脚本隔离渲染、深浅色主题跟随与追踪像素拦截 | 内置 | 内置 |
| 手机单次二维码配对与移动端 PWA | 内置 | 内置 |
| 面向 AI Coding Agent 的 CLI 读信子命令 | 不内置（保留 `custom_agent_cli` 本地自建钩子） | 不内置（保留 `custom_agent_cli` 本地自建钩子） |
| `/` 与 `/tg` SMTP 写信/回复/转发、`Reply-To` 与多轮 `References`、`Cc/Bcc`（剥离 `Bcc` 头）及含截图附件草稿 | 编译期移除 | 内置（含 `feedback@maillite.dev` 官方邮件反馈） |
| 外文邮件中英互译（`zh-CN ⇄ en`） | 编译期移除 | 内置（发往翻译接口前在本地替换敏感字段） |
| iOS Bark 推送与外部 Telegram Bot（`/otp`、`/latest`、`/status`） | 编译期移除 | 内置 |
| TOTP 动态口令两步验证 (2FA) | 移除界面与路由（共享数据目录时保留已有密钥不锁死登录） | 内置 |
| 版本检查与更新方式（无后台自动联网） | 仅前端浏览器手动查版本并展示升级命令，后端无外联接口 | 支持单文件校验 `SHA256SUMS.txt` 后原地自更新 |
| 二进制出站连接目标 | 仅连接用户配置的 IMAP 邮局 | IMAP/SMTP 邮局 + 用户手动开启的翻译/Bark/TG/检查更新 |

---

## 2. 编译期裁剪方式

`Lite 纯收件版`不是靠配置开关隐藏按钮，而是在编译阶段直接排除发信和第三方外联源码：

1. **后端 Go `-tags lite` 文件隔离**：
   - 本地只读查询接口（`internal/server/handlers_tg_read.go`：`/api/tg/threads`、`/api/tg/messages`、`/api/tg/prefs`、`/api/tg/triage`）直接读取本地 SQLite，双版本共用；
   - `internal/mail/smtp.go`（`//go:build !lite`）不参与编译，`net/smtp` 不进入可执行文件；
   - `internal/translate/translator.go`（`//go:build !lite`）不参与编译，不包含 `translate.googleapis.com` 相关代码；
   - `internal/notify/bark.go` 与 `internal/notify/tgbot.go`（`//go:build !lite`）不参与编译，不包含 `api.day.app`、`api.telegram.org` 请求与轮询协程；
   - 路由层在 `config.IsLite` 下不注册发信、翻译、Bark/TG 测试、TOTP 与自更新等接口（如 `/api/tg/send`、`/api/messages/{id}/translate`、`/api/system/update/*`，访问直接返回 `404`）。
2. **前端 `dist_lite` 独立产物目录与 Tree-Shaking**：
   - Lite 前端编译到 `internal/server/dist_lite`（由 `embed_lite.go` 嵌入），与 Full 版的 `internal/server/dist` 分开存放，防止构建互相覆盖；
   - `VITE_EDITION=lite` 将 `IS_LITE_EDITION` 固定为常量 `true`，打包时裁掉写信弹窗、底部发信栏、翻译按钮以及 Bark/TG 配置项。

### 二进制自检命令

编译后可用 `strings` 检查 `Lite` 二进制中是否包含外发域名或 SMTP 包路径：

```bash
make build-lite
./bin/mailbox-hub-lite version
# 输出: mailbox-hub v1.3.1 [lite] (darwin/arm64)

strings ./bin/mailbox-hub-lite | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 未检出外发模块符号"
```

---

## 3. 本地编译与 Docker 部署

### 本地编译
```bash
# 同时编译 Lite 版 (bin/mailbox-hub-lite) 与 Full 版 (bin/mailbox-hub)
make build-both

# 编译并启动 Lite 版 / Full 版
make run-lite
make run

# 交叉编译全平台 10 个单文件二进制（输出至 dist/）
make release-all

# 编译 macOS 双版本桌面客户端与 .dmg 安装包（desktop/ 子模块）
make desktop-dmg-both
```

### Docker Compose 部署
```bash
# 启动 Full 完整版
MAILBOX_ACCESS_PIN="你的口令" docker compose up -d --build

# 启动 Lite 纯收件版
MAILBOX_ACCESS_PIN="你的口令" docker compose -f docker-compose.lite.yml up -d --build
```
