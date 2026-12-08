# Changelog / 版本更新日志

MailLite 各版本的主要变更记录（简体中文 / English）。

---

## [Unreleased]

---

## [v1.3.0] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### 新增与改进
- **桌面客户端（Full / Lite）**：新增基于 Wails v3 的 macOS（Apple Silicon / Intel）、Windows（安装版与便携 `.zip`）及 Linux（`.deb` 与便携 `.tar.gz`）桌面端。
- **桌面连接模式切换**：支持在进程内自带内核（`Local`）、共用本机已有服务（`Attach`）与连接远程实例（`Remote`）三种模式间直接切换，连接失败自动退回原模式。
- **托盘与后台驻留**：支持菜单栏托盘未读提示、一键复制最新验证码、Dock 未读角标，以及关闭窗口时选择隐藏、仅保留后台收信内核或直接退出。
- **三栏与 `/tg` 界面调整**：三栏视图（`/`）支持拖拽调整栏宽、双击复位与单账号未读筛选；`/tg` 顶栏补充切回三栏按钮和仓库反馈入口。
- **本地品牌图标与表单简化**：内置 26 种常见网站和邮局的离线矢量 SVG 图标（不请求外部 Favicon）；添加账号默认只显示邮箱与密码/授权码，低频阅读设置收纳进 `⋯` 菜单与 `⌘K` 面板。
- **三栏写信与远端 `Sent` 同步（Full 版）**：`/` 与 `/tg` 共用写信窗口，支持回复、全部回复、转发、`Cc / Bcc`（存储与导出时剥离 `Bcc` 头）、本地草稿与粘贴截图，并同步远端 IMAP `Sent` 已发送文件夹。
- **分箱展示与撤销删除**：主收件箱隔离垃圾邮件，独立提供「收件箱 / 已发送 / 垃圾邮件」视图（验证码箱仍跨文件夹提取）；删除后支持 5 秒 `Undo` 恢复。
- **附件轻预览与快捷键**：内置图片与 PDF 直接预览、`.eml` 原信下载，以及 `J / K / C / R / A / F / S / U / #` 单键操作。
- **列表接口支持 `redact=1`**：`GET /api/v1/messages?redact=1` 现与 `/api/v1/otp/latest?redact=1` 一样在服务端省去 `snippet` 摘要，配合最近 50 条内存调用记录方便脚本接码排查。

#### 问题修复
- **深浅色邮件渲染与切信速度**：邮件内 `@media (prefers-color-scheme)` 现跟随界面明暗主题，自动为深色透明 Logo 补亮色底并缩放超宽表格；预加载相邻邮件，修复快速切信残留上一封内容及翻译后滚轮无法滚动的问题。
- **账号重认证与系统通知跳转**：展示具体 IMAP/SMTP 报错原因，支持多个失效邮箱依次重新验证；macOS 改用原生系统通知替代 `osascript` 弹窗，点击通知可直接打开对应邮件。
- **外链校验与快捷键隔离**：收紧外部跳转 URL 协议白名单与本机回环 `Host` 校验；修复更新弹窗打开时底层快捷键误触发、底部提示条动画偏移及会话搜索框在中文输入法下按 `Esc` 误关闭的问题。

### 🌐 What's New (English)

#### Added & Changed
- **Desktop App (Full & Lite)**: Added Wails v3 desktop packages for macOS (Apple Silicon & Intel `.dmg`), Windows (NSIS installer & portable `.zip`), and Linux (`.deb` & portable `.tar.gz`).
- **Runtime Engine Switching**: Switch between in-process engine (`Local`), sharing an existing local daemon (`Attach`), and remote server proxy (`Remote`) with automatic rollback if connection fails.
- **Tray & Window Close Options**: Added menu-bar tray unread dot, one-click latest OTP copy, Dock unread count, sleep/wake SSE reconnect, and configurable close actions (hide, destroy WebView while keeping the background engine, or quit).
- **Refined `/` and `/tg` Views**: Added resizable panes with double-click reset and per-account unread filters in `/`, plus a quick 3-pane switch button and GitHub links in `/tg`.
- **Offline Icons & Simpler Forms**: Bundled 26 offline SVG brand/provider icons; folded advanced IMAP/SMTP fields in Add Account and moved secondary reading toggles into the `⋯` menu and `⌘K` palette.
- **Shared Composer & `Sent` Sync (Full)**: Added compose, Reply, Reply All, Forward, `Cc / Bcc` (stripping `Bcc` headers on save/export), local drafts, pasted screenshots, and IMAP `Sent` folder sync across `/` and `/tg`.
- **Folder Separation, Undo & Previews**: Separated `Inbox / Sent / Spam` (keeping OTP extraction cross-folder), added a 5-second `Undo` bar on delete, built-in Image/PDF preview, `.eml` download, and single-key shortcuts (`J / K / C / R / A / F / S / U / #`).
- **List API `redact=1` Support**: `GET /api/v1/messages?redact=1` now omits `snippet` previews on the server, matching `/api/v1/otp/latest?redact=1` alongside the 50-entry RAM-only token audit log.

#### Fixed
- **Dark-Mode Mail Adaptation**: Matched embedded `@media (prefers-color-scheme)` rules to the UI theme, added light backing for dark transparent logos, and auto-fitted wide tables.
- **Switching Speed & Translation**: Prefetched adjacent messages to avoid stale frames when switching fast, fixed wheel scrolling after translation, and auto-detected `zh-CN ⇄ en` translation direction.
- **Re-Authentication & Deep-Link Notifications**: Displayed full IMAP/SMTP error details with guided re-authentication across multiple failed accounts; replaced `osascript` alerts on macOS with clickable native notifications that open the target message.
- **URL Guards & Modal Shortcuts**: Restricted external redirect URL schemes and loopback `Host` checks, blocked background shortcuts while `UpdateModal` is open, fixed centered toast positioning, and guarded macOS IME `Escape` keystrokes in chat search.

---

## [v1.2.3] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### 问题修复
- **QQ / Foxmail 发信后反复断连（[#1](https://github.com/jzPPP3333/MailLite/issues/1)）**：修复腾讯 `XMIMAP4Server` 发信后返回括号前带空格的 `FETCH` 响应（`* 1 FETCH (UID 100 )`）导致循环重连的问题，不改动邮件原始载荷。
- **空 `UIDNEXT` 轮询收敛与企业邮预设**：非 IDLE 模式下若跨文件夹发信引起 `UIDNEXT` 增长但收件箱无新信，核实 2 次后恢复静默等待；补充 `@exmail.qq.com` 与 `@qiye.aliyun.com` 自动识别。

### 🌐 What's New (English)

#### Fixed
- **QQ / Foxmail `IMAP FETCH` Reconnect Loop ([#1](https://github.com/jzPPP3333/MailLite/issues/1))**: Fixed a disconnect loop on Tencent `XMIMAP4Server` after sending mail, caused by non-standard trailing spaces before closing parentheses (`* 1 FETCH (UID 100 )\r\n`), without altering message literals.
- **Empty `UIDNEXT` Poll Convergence & Enterprise Presets**: Stopped repeated 5-second `UID FETCH` polls after two empty checks when cross-folder SMTP saves advance `UIDNEXT`, and added server presets for `@exmail.qq.com` and `@qiye.aliyun.com`.

---

## [v1.2.2] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### 新增与改进
- **切换邮件防闪白**：优化三栏「富文本」与「原信排版」渲染管线，切换邮件时保留底色缓冲，消除白屏闪烁；改进深色模式下的邮件配色映射，保留原有的深色背景块和彩色按钮。
- **视图切换容错与静态资源缓存**：前端加载异常时展示可恢复提示卡而非空白页；后端为入口 HTML 设置 `no-cache`，为带哈希的 `/assets/*` 启用长效缓存，并对未登录的资源请求统一返回 `401`。

#### 问题修复
- **HTML 样式与图片属性过滤**：改进 `@import` 循环清理与 `srcset` / `image-set()` 白名单校验，防止通过拼接字符绕过外链拦截。
- **局域网管理鉴权与双版本数据目录兼容**：为修改设置与测试通知接口补上远程管理鉴权和代理 URL 格式检查；修复与 Full 版共用 `--data-dir` 时，已开启的 TOTP 配置导致 Lite 版无法登录的问题。
- **编辑防覆盖与连接超时保护**：修复编辑账号时后台推送刷掉未保存密码、发信较慢时切换会话冲掉草稿、中文输入法选词误触发快捷键，以及连接测试和按需下载附件缺少硬超时的问题。

### 🌐 What's New (English)

#### Added & Changed
- **Flicker-Free Mail Switching**: Buffered `Rich` and `Original` HTML rendering so switching messages no longer flashes white, and replaced full-canvas `invert` dark mode with color remapping that keeps dark cards and button colors intact.
- **Asset Caching & Load Recovery**: Added chunk-reload recovery and a top-level error boundary on view switches; set `no-cache` on entry HTML, `immutable` on hashed `/assets/*`, and strict `401` on unauthenticated asset requests.

#### Fixed
- **CSS & Image Attribute Filtering**: Hardened iterative `@import` removal and `srcset` / `image-set()` URL checks against string-concatenation bypasses.
- **LAN Admin Auth & Shared TOTP Data Dir**: Added remote admin auth checks and URL validation to settings/notification endpoints, and allowed Lite Edition to open `--data-dir` folders where Full Edition had enabled TOTP without deleting stored 2FA keys.
- **Form Edits, IME & Connection Timeouts**: Stopped SSE account refresh events from clearing unsaved password inputs, isolated slow SMTP sends across thread switches, guarded macOS IME keystrokes, and added hard timeouts to connection tests and attachment downloads.

---

## [v1.2.1] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### 新增与改进
- **三栏视图接入 `⌘K` 命令面板**：在 `/` 三栏界面支持 `⌘K / Ctrl+K` 全文搜索（SQLite FTS5）、复制最新验证码与阅读偏好切换；切换设置标签页时保留已生成的临时令牌与配对二维码。
- **更多邮局预设与编码兼容**：补充 `yahoo.co.jp`、`188.com`、`vip.126.com` 及 Zoho 多区域预设（自动去 Yahoo 应用密码空格）；支持 `GB18030 / EUC-KR / TIS-620 / CP932` 解码与嵌套邮件提码。

#### 问题修复
- **历史邮件回填兼容性**：修复 QQ / 163 部分老邮件非标准嵌套结构导致同步中断、Zoho / Exchange / Yahoo 将 `UID` 放在正文之后导致漏收，以及代理半开连接卡死同步队列的问题。
- **反代扫码域名与鉴权兜底**：改进通过反向代理访问时手机扫码配对的域名取值顺序，为 `/api/events` 增加 `X-Accel-Buffering: no` 响应头，并在读取安全配置出错时默认拒绝放行。

### 🌐 What's New (English)

#### Added & Changed
- **`⌘K` Palette in 3-Pane View**: Added `⌘K / Ctrl+K` FTS5 search, latest OTP copy, and reading toggles to `/`, and preserved temporary tokens/QR codes when switching Settings tabs.
- **Regional Presets & Legacy Charsets**: Added `yahoo.co.jp`, `188.com`, `vip.126.com`, and regional Zoho presets (stripping spaces in Yahoo app passwords), plus `GB18030 / EUC-KR / TIS-620 / CP932` decoding and nested `message/rfc822` OTP parsing.

#### Fixed
- **Historical Sync Compatibility**: Handled malformed `BODYSTRUCTURE` responses on old QQ/NetEase mail, trailing-`UID` responses on Zoho/Exchange/Yahoo, and stalled proxy connections during backfill.
- **Tunnel QR Pairing & Auth Fallback**: Fixed QR pairing host selection behind tunnels, added `X-Accel-Buffering: no` to SSE streams, and returned `503` fail-closed responses if auth settings fail to load.

---

## [v1.2.0] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### 新增与改进
- **历史邮件分批回填**：添加账号或对已有账号可选择拉取全部历史邮件，按 8MB 批次由近及远同步，支持断点续传与并发排队，新验证码到达时优先拉取。
- **富文本气泡与阅读模式统一**：`/tg` 会话支持隔离渲染富文本邮件并适配深色背景；`/`、`/tg` 与设置页统一提供「原信排版 / 富文本 / 纯文本」和外链图片开关。
- **会话分类与快速清理**：`/tg` 新增 `人物（People） / 通知（Feeds）` 分类与快速分拣弹窗，可批量将旧验证码标为已读并支持一键撤销。
- **自定义文件夹与排序**：支持按联系人、收件邮箱或 `@stripe.com` / `*.edu.cn` 域名通配符建文件夹，提供按时间、未读优先和往来数量排序。
- **`⌘K` 搜索面板与联系人侧栏**：支持 `⌘K / Ctrl+K` 全局搜索与快捷操作，`Alt+I` 查看当前联系人的历史验证码与往来附件，支持聊天气泡与邮件卡片切换。
- **手动检查更新与验签升级**：无后台自动联网；支持在网页或命令行（`maillite update [--check]`）查看中英更新说明，Full 单文件版支持校验 `SHA256SUMS.txt` 后原地更新。

#### 问题修复
- **反向代理真实 IP 校验**：识别 `cloudflared` / Nginx / Caddy 转发头并核对 Cloudflare 边缘网段，防止伪造 `X-Real-IP` 绕过输错冷却或免密登录。
- **Catch-All 子地址匹配**：修复 `1@` 与 `21@` 等前缀包含子地址串码的问题，支持从 `X-Original-To` / `Envelope-To` / `Delivered-To` 提取并回显子地址；修复英文句尾带句号时漏提验证码的问题。
- **大批量操作分片**：超千封邮件批量标已读或删除时按 500 条分批执行，避免超出 SQLite 参数上限；限制 `verify_url` 仅允许 `http(s)://` 链接，修复 macOS 中文输入法回车误发。

### 🌐 What's New (English)

#### Added & Changed
- **Historical Inbox Backfill**: Sync full mailbox history newest-to-oldest in 8 MB batches with crash/network resume, FIFO concurrency queuing, and priority preemption for incoming OTPs.
- **Rich HTML Chat Bubbles & Reading Modes**: Render sanitized HTML inside `/tg` chat bubbles with dark-theme support, and share `Original / Rich / Plain` modes and remote image toggles across `/`, `/tg`, and `⌘K`.
- **Thread Categories & Quick Triage**: Group threads into `People / Feeds` and batch-mark older OTPs read with one-click Undo.
- **Custom Folders & Sorting**: Filter threads by contact, account, or domain wildcards (`@stripe.com`, `*.edu`), sorted by time, unread status, or message count.
- **`⌘K` Search & Contact Drawer**: Added global FTS5 search (`⌘K`), right-hand drawer (`Alt+I`) for past OTPs and attachments, and Bubble / Card view switching.
- **Manual Update Check & Verified Self-Update**: Check bilingual release notes in the UI or via `maillite update [--check]`; standalone Full binaries verify `SHA256SUMS.txt` before updating in place.

#### Fixed
- **Reverse-Proxy Client IP Validation**: Validated Cloudflare CIDRs and `X-Forwarded-For` hops behind `cloudflared` / Nginx / Caddy to prevent IP spoofing and loopback auth bypasses.
- **Exact Catch-All Sub-Address Matching**: Fixed substring collisions (`1@` vs `21@`), parsed `X-Original-To` / `Envelope-To` / `Delivered-To`, and fixed OTP extraction before trailing periods.
- **Batched SQLite Updates & Input Guards**: Split bulk flag updates into 500-ID chunks, restricted `verify_url` to `http(s)://`, and guarded macOS IME `Enter` keystrokes.

---

## [v1.1.0] - 2026-12-06

### 🇨🇳 更新说明（简体中文）
- 网页界面支持中英文切换（`中文 ⇄ EN`）；新增校验 `SHA256SUMS.txt` 的安装脚本 `install.sh` 与 Homebrew Formulae（`maillite` / `maillite-lite`）。

### 🌐 What's New (English)
- Added bilingual Web UI switching (`English ⇄ 中文`), `SHA256SUMS.txt`-verified `install.sh`, and Homebrew Formulae (`maillite` & `maillite-lite`).

---

## [v1.0.1] - 2026-12-06

### 🇨🇳 更新说明（简体中文）
- Lite 纯收件版加入 `TeleMail (/tg)` 多邮箱对话视图并改进验证码提取规则；新增英文说明 `README.en.md`。

### 🌐 What's New (English)
- Enabled `TeleMail (/tg)` chat view and improved OTP extraction rules in Lite Edition; added `README.en.md`.

---

## [v1.0.0] - 2026-12-06

### 🇨🇳 更新说明（简体中文）
- 首次发布：提供编译期隔离的 `Lite` 只读版与 `Full` 完整版，包含三栏视图（`/`）、`TeleMail`（`/tg`）对话看信、国内外代理分流、HTML 隔离渲染、手机扫码 PWA 与长轮询接码 API。

### 🌐 What's New (English)
- Initial release: Dual-edition single-binary builds (`Lite` read-only & `Full`), featuring 3-pane inbox (`/`), `TeleMail` (`/tg`) chat view, split-proxy routing, sandboxed HTML viewer, QR mobile PWA, and long-polling OTP API.
