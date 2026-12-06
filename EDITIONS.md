# MailLite 双版本架构说明：Lite 多邮箱只读聚合版 vs Full 完整功能版

为了同时照顾 **「需求是多邮箱聚合且只收信、追求零外发通道的安全洁癖用户」** 与 **「需要双向回信、双语看信、手机锁屏/TG 秒推的全功能用户」**，MailLite 采用**同源单仓库 + 编译期物理裁剪（Go Build Tag `-tags lite` + Vite `VITE_EDITION=lite` Tree-Shaking）**架构，在每次发布时同步产出两个独立单文件版本。

无论选择 `Lite` 版还是 `Full` 版，**独创的 `TeleMail (/tg)` 类 Telegram 对话/频道聚合界面**始终是本项目的核心标配特色。

---

## 1. 功能与出站网络边界对照表

| 能力模块 | 🌱 Lite 多邮箱只读聚合版 (`maillite-lite`) | 🚀 Full 完整功能版 (`maillite-full`) |
| --- | :---: | :---: |
| **多邮箱无上限 IMAP IDLE 秒级只读收信 (`BODY.PEEK[]`)** | ✅ 内置 | ✅ 内置 |
| **新老账号通用全量历史倒序回填（断点续传 + `sender_key` 索引）** | ✅ 内置 | ✅ 内置 |
| **垃圾邮件箱 (`Spam/Junk`) 2 分钟防漏巡检** | ✅ 内置 | ✅ 内置 |
| **国内外邮箱智能代理分流（Gmail 走代理 / QQ 163 直连）** | ✅ 内置 | ✅ 内置 |
| **界面形态与双视图体验** | **清爽双视图 · 默认首屏 TeleMail 对话聚合台 (`/tg`) + 经典三栏 (`/`)**<br>（自动记忆上次停留视图 · 多邮箱筛选胶囊 + 跨邮箱透视） | **全功能双视图 · 经典三栏 (`/`) + TeleMail 双向聊天室 (`/tg`)**<br>（自动记忆上次停留视图 · 三栏全功能设置中心） |
| **TeleMail (`/tg`) 类 TG 气泡/卡片流、People/Feeds 智能分类、一分钟快速分拣、`⌘K` 命令面板与联系人透视抽屉** | ✅ **内置（只读广播频道模式 · 零发信框）** | ✅ **内置（左收右发双向对话模式）** |
| **本地离线正则提取 4~8 位验证码与激活链接（支持 Catch-All 子地址防串码）** | ✅ 内置（详情页 + 聊天室置顶验证码 Bot 秒拷） | ✅ 内置（详情页 + 聊天室置顶验证码 Bot 秒拷） |
| **HTML 富文本无脚本沙箱 + 默认拦截追踪像素 + 本地星标** | ✅ 内置 | ✅ 内置 |
| **手机一次性二维码免密配对（支持直达 `/tg` 独立图标 PWA）** | ✅ 内置 | ✅ 内置 |
| **本地 `GET /api/v1/otp/latest?wait=25s` 0ms 接码 API** | ✅ 内置 | ✅ 内置 |
| **SMTP 双向回信、写新邮件与发送附件** | ❌ **编译期物理移除** | ✅ 内置 |
| **外文邮件原位保留排版翻译 / 双语对照** | ❌ **编译期物理移除** | ✅ 内置（含本地敏感信息遮罩） |
| **iOS Bark 锁屏推送 & Telegram Bot `/otp` 查码** | ❌ **编译期物理移除** | ✅ 内置 |
| **公网 TOTP 动态两步验证 (2FA)** | ❌ 界面精简移除 | ✅ 内置 |
| **手动检查更新与一键升级（零后台静默联网）** | ✅ **浏览器侧手动检查 + 一键复制升级命令（二进制零外联）** | ✅ **支持单文件 SHA-256 验签一键自更新并热重启（Docker/Brew 自动识别）** |
| **二进制出站网络目标** | **仅只读连接你添加的 IMAP 邮局** | IMAP/SMTP 邮局 + 按需可选的翻译/Bark/TG/手动自更新 |

---

## 2. 编译期物理裁剪原理（可供安全审计验证）

`Lite` 版并非简单的“界面隐藏开关”，而是在保留完整的**本地多邮箱聚合三栏与类 TG 只读看信界面 (`/tg`)** 的同时，于编译阶段将一切发信与第三方外联代码彻底排除在可执行程序之外：

1. **后端 Go `-tags lite` 文件级隔离**：
   - 本地只读类 TG 聚合接口（`internal/server/handlers_tg_read.go`：`/api/tg/threads`、`/api/tg/messages`、`/api/tg/prefs`、`/api/tg/triage`）由纯本地 SQLite 驱动，双版本共享；
   - `internal/mail/smtp.go`（`//go:build !lite`）不参与编译，`net/smtp` 发信协议栈不进入二进制；
   - `internal/translate/translator.go`（`//go:build !lite`）不参与编译，无任何 `translate.googleapis.com` 域名或请求逻辑；
   - `internal/notify/bark.go` 与 `internal/notify/tgbot.go`（`//go:build !lite`）不参与编译，无任何 `api.day.app` 或 `api.telegram.org` 请求与后台轮询协程；
   - 服务端路由层在 `config.IsLite` 下不注册 `/api/tg/send`、`/api/messages/{id}/translate`、`/api/notify/test-bark`、`/api/notify/test-tg`、`/api/system/update/check`、`/api/system/update/apply` 端点（请求直接返回 `404`）。
2. **前端 `dist_lite` 独立构建目录与 `VITE_EDITION=lite` Tree-Shaking**：
   - Lite 版输出至独立的 `internal/server/dist_lite`（由 `embed_lite.go` 嵌入），与 Full 版 `internal/server/dist` 物理隔离，杜绝重编译串包；
   - 构建时 `IS_LITE_EDITION` 折叠为常量 `true`，Rollup 完整保留只读版 `TeleMail (/tg)` 组件树，同时彻底丢弃 `TelegramComposeModal`、底部 SMTP 发信框、在线翻译控件以及 Bark/TG 推送设置卡，前端产物中不含任何外发接口路径。

### 快速审计验证命令

编译后可直接通过 `strings` 检验 `Lite` 版二进制中不存在任何外发服务域名或 SMTP 客户端符号：

```bash
make build-lite
./bin/mailbox-hub-lite version
# 输出: mailbox-hub v1.2.0 [lite] (darwin/arm64)

strings ./bin/mailbox-hub-lite | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 零外发模块残留"
```

---

## 3. 本地构建与容器部署命令

### 本地编译
```bash
# 同时编译 Lite 只读聚合版 (bin/mailbox-hub-lite) 与 Full 完整版 (bin/mailbox-hub)
make build-both

# 仅编译并运行 Lite 多邮箱只读聚合版（支持 / 与 /tg 双视图）
make run-lite

# 仅编译并运行 Full 完整功能版
make run

# 一次性交叉编译双版本全平台发行包（输出至 dist/）
make release-all
```

### Docker 部署切换
```bash
# 部署 Full 完整功能版
MAILBOX_ACCESS_PIN="你的安全口令" docker compose up -d --build

# 部署 Lite 多邮箱只读聚合版
MAILBOX_ACCESS_PIN="你的安全口令" docker compose -f docker-compose.lite.yml up -d --build
```
