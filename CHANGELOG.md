# Changelog / 版本更新日志

All notable changes to **MailLite** are documented in this file in both Simplified Chinese and English.

---

## [Unreleased]

---

## [v1.2.0] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### ✨ 新增功能
- **收件箱全量历史倒序回填与并发排队调度**：支持添加/批量导入邮箱时直接选择「全部邮件（按批回填）」，或对存量老账号一键补拉全部历史邮件；采用滑动序号窗口、8MB 动态字节预算切批与全局 FIFO 并发槽位门控（超额账号保持 `IMAP IDLE` 实时收信并排队自动接力、实时验证码优先插队抢占、断网重启自动断点续传），配合 `sender_key` 复合索引在数万封规模下保持毫秒级检索。
- **Shadow DOM 原生富文本气泡直出与三态阅读偏好**：TeleMail（`/tg`）聊天气泡与邮件卡片默认支持零脚本 Shadow DOM 安全富文本直出（内置 `contain: content` 层叠隔离、智能夜间深色画布自适应与富文本原位双语翻译），并在三栏（`/`）、TeleMail 与设置中心全面打通「原信排版 / 富文本 / 纯文本」三态默认偏好及「展示图片 ⇄ 屏蔽追踪图」一键切换。
- **TeleMail (`/tg`) 智能分类与一分钟快速分拣**：新增 `全部 / 人物（People） / 通知（Feeds）` 智能分类胶囊（支持按联系人手动覆盖），配合「一分钟快速分拣」弹层一键批量将陈旧验证码标已读、折叠机器通知并支持毛玻璃 Toast 一键撤销。
- **Telegram 风格自定义会话文件夹与四维排序**：支持按指定联系人、整个收件邮箱或 `@stripe.com` / `*.edu.cn` 域名通配规则创建自定义文件夹，并支持「时间 / 智能场景 / 未读优先 / 往来封数」四维会话排序。
- **`⌘K` 聚光灯命令面板与联系人透视侧栏**：支持 `⌘K / Ctrl+K` 全局全文检索与快捷指令跳转（含一键切换默认阅读排版与远程图片开关）、`Alt+I` 展开右侧联系人历史验证码与往来附件抽屉，以及对话内「聊天气泡 ⇄ 邮件卡片」双态切换。
- **手动版本检查与 SHA-256 验签一键自更新**：零后台静默联网；Web 面板与命令行（`maillite update [--check]`）支持手动检查更新并展示结构化双语更新说明；Full 独立单文件支持复用海外代理下载、强制校验官方 `SHA256SUMS.txt` 签名并原位热重启，Docker / Homebrew / Lite 自动生成专属升级命令。

#### 🐛 问题修复与安全加固
- **反代真实客户端 IP 与回环隧道安全加固**：支持 `cloudflared` / Nginx / Caddy 穿透提取真实访客 IP（优先采用可信 `X-Forwarded-For` 外部跳点，防止伪造 `X-Real-IP` 绕过 5 次错误冷却锁定），内置 Cloudflare 官方边缘网段校验、本机回环隧道防免密穿透、`Cf-Visitor` HTTPS 识别与本机跨端口 CSRF 拦截。
- **Catch-All 泛域名子地址精准接码与回显**：修复递增子地址（如 `1@` vs `21@`）模糊匹配串码问题，支持回退解析 `X-Original-To` / `Envelope-To` / `Delivered-To` 转发头并在 API、Bark、TG Bot 及界面优先回显真实收件子地址；修复英文句尾带 `.` 时的验证码漏提问题。
- **大规模批量分片与构建稳定性增强**：修复超千封邮件批量标已读/删除触发 SQLite 参数上限问题（按 500 条分片），补齐 `verify_url` `http(s)://` 协议白名单防 XSS，修复 macOS 中文输入法回车选词误触，并将 `Dockerfile` 构建镜像统一对齐至 `golang:1.26-alpine`。

### 🌐 What's New (English)

#### ✨ New Features
- **Resumable Full Historical Backfill & FIFO Concurrency Gate**: Pull your entire historical inbox on initial setup or retroactively in one click — newest-to-oldest UID-diff windows, 8 MB byte-budgeted batching, and a strict FIFO concurrency gate (queued accounts stay live on `IMAP IDLE` and relay automatically, with instant OTP preemption, crash/network resume, and composite `sender_key` indexes).
- **Shadow DOM Native Rich Mail Bubbles & 3-Mode Reading Preferences**: TeleMail (`/tg`) chat bubbles and cards now render sanitized rich HTML natively inside `contain: content` Shadow DOM containers (with smart dark-mode canvas adaptation and rich HTML translation), unified with global & per-message `Original / Rich / Plain` body modes and 1-click remote image / anti-tracking toggles across `/`, `/tg`, and `⌘K`.
- **TeleMail (`/tg`) Smart Categories & 1-Minute Quick Triage**: Automatic `People / Feeds` classification with per-sender overrides, paired with a 1-Minute Quick Triage modal to batch-mark stale OTPs read and fold automated feeds with instant Undo.
- **Custom Folders & Scene-Aware Sorting**: Group conversations into Telegram-style custom folders (by contact, mailbox, or domain wildcards such as `@stripe.com` / `*.edu`) and sort threads by Time, Smart Scene, Unread First, or Volume.
- **`⌘K` Spotlight Command Palette & Contact Inspector**: Global FTS5 search & quick actions (`⌘K`), collapsible right-hand Contact Inspector drawer (`Alt+I`) for historical OTPs & attachments, and Chat Bubble ⇄ Email Card view toggling.
- **Manual Update Checker & SHA-256 Verified Self-Update**: Zero background telemetry; inspect structured bilingual release notes in the Web UI or via `maillite update [--check]`. Standalone Full binaries support proxy-aware `SHA256SUMS.txt` verified self-update & hot restart, while Docker, Homebrew, and Lite display tailored upgrade commands.

#### 🐛 Bug Fixes & Security Hardening
- **Reverse-Proxy Real IP & Tunnel Auth Guards**: Accurate client IP extraction behind `cloudflared` / Nginx / Caddy (enforcing Cloudflare edge CIDR checks, `X-Forwarded-For` anti-spoofing precedence, loopback tunnel PIN guards, `Cf-Visitor` HTTPS detection, and cross-port CSRF blocking).
- **Exact Catch-All Sub-Address OTP Matching**: Eliminates substring bleed (`1@` vs `21@`), falls back across `X-Original-To` / `Envelope-To` / `Delivered-To` headers, echoes matched sub-addresses across API/push notifications, and fixes trailing-period English OTP extraction.
- **Bulk SQLite Chunking & UI Polish**: Chunks bulk flag mutations (500 IDs/batch), enforces `http(s)://` allowlists on `verify_url`, guards IME composition `Enter` keys on macOS, and aligns `Dockerfile` builder to `golang:1.26-alpine`.

---

## [v1.1.0] - 2026-12-06

### 🇨🇳 更新说明（简体中文）
- **✨ 新增功能**：Web 面板全站支持中英文双语一键切换（`中文 ⇄ EN`）；新增强制校验官方 `SHA256SUMS.txt` 的一键安装脚本 `install.sh` 与官方 Homebrew Formulae（`maillite` / `maillite-lite`）。

### 🌐 What's New (English)
- **✨ New Features**: Full bilingual Web UI (`English ⇄ 中文`) with automatic locale detection; added `SHA256SUMS.txt`-verified one-line `install.sh` installer and Homebrew Formulae (`maillite` & `maillite-lite`).

---

## [v1.0.1] - 2026-12-06

### 🇨🇳 更新说明（简体中文）
- **✨ 新增功能**：为 Lite 纯收件版引入 `TeleMail (/tg)` 多邮箱聚合对话视图并优化验证码提取体验；新增英文文档 `README.en.md` 与中英文切换导航。

### 🌐 What's New (English)
- **✨ New Features**: Added `TeleMail (/tg)` multi-mailbox chat view and OTP enhancements to Lite Pure-Inbox Edition; added `README.en.md` with bilingual switcher.

---

## [v1.0.0] - 2026-12-06

### 🇨🇳 更新说明（简体中文）
- **🎉 首个开源正式版发布**：提供编译期物理隔离的 `Lite` 多邮箱只读聚合版与 `Full` 完整功能版，内置经典三栏工作台（`/`）、`TeleMail`（`/tg`）即时通讯式看信、国内外智能代理分流、反追踪沙箱、手机扫码 PWA 与 `0ms` 阻塞等待接码 API。

### 🌐 What's New (English)
- **🎉 Initial Open-Source Release**: Dual-edition single-binary architecture (`Lite` Pure-Inbox & `Full` Flagship) featuring the 3-pane workbench (`/`), `TeleMail` (`/tg`) chat-style inbox, split-proxy routing, anti-tracking HTML sandbox, QR mobile PWA, and `0ms` event-driven OTP API.
