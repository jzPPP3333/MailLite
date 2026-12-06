# MailLite 双版本架构说明：Lite 极简纯收件版 vs Full 完整功能版

为了同时照顾 **「追求极致纯粹、零外发通道的安全洁癖用户」** 与 **「需要双向回信、双语看信、手机锁屏/TG 秒推的全功能用户」**，MailLite 采用**同源单仓库 + 编译期物理裁剪（Go Build Tag `-tags lite` + Vite `VITE_EDITION=lite` Tree-Shaking）**架构，在每次发布时同步产出两个独立单文件版本。

---

## 1. 功能与出站网络边界对照表

| 能力模块 | 🌱 Lite 极简纯收件版 (`maillite-lite`) | 🚀 Full 完整功能版 (`maillite-full`) |
| --- | :---: | :---: |
| **IMAP IDLE 秒级只读收信 (`BODY.PEEK[]`)** | ✅ 内置 | ✅ 内置 |
| **垃圾邮件箱 (`Spam/Junk`) 2 分钟防漏巡检** | ✅ 内置 | ✅ 内置 |
| **国内外邮箱智能代理分流（Gmail 走代理 / QQ 163 直连）** | ✅ 内置 | ✅ 内置 |
| **界面形态与配色** | **翠绿单界面 · 纯收件极简工作台 (`/`)**<br>（单页免切栏极简设置卡，Gzip JS 仅 `98.9 KB`） | **海蓝双界面 · 三栏工作台 (`/`) + TeleMail 聊天室 (`/tg`)**<br>（三栏全功能设置中心） |
| **本地离线正则提取 4~8 位验证码与激活链接** | ✅ 内置（详情页一键拷码 / 拷确认链接） | ✅ 内置（详情页 + 聊天室置顶 Bot） |
| **HTML 富文本无脚本沙箱 + 默认拦截追踪像素** | ✅ 内置 | ✅ 内置 |
| **手机一次性二维码免密配对 + 独立图标 PWA** | ✅ 内置 | ✅ 内置 |
| **本地 `GET /api/v1/otp/latest?wait=25s` 0ms 接码 API** | ✅ 内置 | ✅ 内置 |
| **TeleMail (`/tg`) 聊天气泡流、会话归档静音与星标** | ❌ **编译期物理移除** | ✅ 内置 |
| **SMTP 双向回信、写新邮件与发送附件** | ❌ **编译期物理移除** | ✅ 内置 |
| **外文邮件原位保留排版翻译 / 双语对照** | ❌ **编译期物理移除** | ✅ 内置（含本地敏感信息遮罩） |
| **iOS Bark 锁屏推送 & Telegram Bot `/otp` 查码** | ❌ **编译期物理移除** | ✅ 内置 |
| **公网 TOTP 动态两步验证 (2FA)** | ❌ 界面精简移除 | ✅ 内置 |
| **二进制出站网络目标** | **仅连接你添加的 IMAP 邮局** | IMAP/SMTP 邮局 + 按需可选的翻译/Bark/TG |

---

## 2. 编译期物理裁剪原理（可供安全审计验证）

`Lite` 版并非简单的“界面隐藏开关”，而是在编译阶段将非收件代码彻底排除在可执行程序之外：

1. **后端 Go `-tags lite` 文件级隔离**：
   - `internal/mail/smtp.go`（`//go:build !lite`）不参与编译，`net/smtp` 发信协议栈不进入二进制；
   - `internal/translate/translator.go`（`//go:build !lite`）不参与编译，无任何 `translate.googleapis.com` 域名或请求逻辑；
   - `internal/notify/bark.go` 与 `internal/notify/tgbot.go`（`//go:build !lite`）不参与编译，无任何 `api.day.app` 或 `api.telegram.org` 请求与后台轮询协程；
   - 服务端路由层（`internal/server/server.go`）在 `config.IsLite` 下不注册 `/api/tg/send`、`/api/messages/{id}/translate`、`/api/notify/test-bark`、`/api/notify/test-tg` 端点。
2. **前端 `dist_lite` 独立构建目录与 `VITE_EDITION=lite` Tree-Shaking**：
   - Lite 版输出至独立的 `internal/server/dist_lite`（由 `embed_lite.go` 嵌入），与 Full 版 `internal/server/dist` 物理隔离，杜绝重编译串包；
   - 构建时 `IS_LITE_EDITION` 折叠为常量 `true`，Rollup 彻底丢弃整棵 `src/tg/*` 聊天室组件树、翻译控件以及 Bark/TG 推送设置卡，前端 Gzip JS 压缩至 `98.9 KB`。

### 快速审计验证命令

编译后可直接通过 `strings` 检验 `Lite` 版二进制中不存在任何外发服务域名或 SMTP 客户端符号：

```bash
make build-lite
./bin/mailbox-hub-lite version
# 输出: mailbox-hub v1.0.0 [lite] (darwin/arm64)

strings ./bin/mailbox-hub-lite | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 零外发模块残留"
```

---

## 3. 本地构建与容器部署命令

### 本地编译
```bash
# 同时编译 Lite 极简版 (bin/mailbox-hub-lite) 与 Full 完整版 (bin/mailbox-hub)
make build-both

# 仅编译并运行 Lite 极简纯收件版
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

# 部署 Lite 极简纯收件版
MAILBOX_ACCESS_PIN="你的安全口令" docker compose -f docker-compose.lite.yml up -d --build
```
