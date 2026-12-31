# Changelog (MailLite OnlyIn Track)

本文件独立记录 `MailLite OnlyIn`（同仓 `onlyin-v*` 纯收件与验证码提取发行轨道）的版本变更。

## [Unreleased]

---

## [v1.3.20] - 2026-12-31

### 更新说明（简体中文）

#### 新增与改进
- **对齐 MailLite Full 版 v1.3.25 纯收件核心能力**：
  - **双视图统一搜索与算子扩展**：新增搜索建议浮层、顶部筛选芯片、`/` 一键聚焦与命中高亮，支持 `newer_than:` / `older_than:`、相关度排序与 RE2 回溯防护。
  - **设置中心重构与关键词直达检索**：重组分类侧栏并支持设置项搜索直达，保留视图切换、自定义壁纸、剪贴板自动清理、Cloudflare 入站与官方源更新。
  - **内置 LINUX DO（`@linux.do`）邮箱预设**：支持 `@linux.do` 自动识别、`mail.linux.do`（IMAP 993）默认配置与认证令牌快捷入口。
  - **应用内更新实时进度与取消下载**：单层聚焦升级视图实时展示下载进度、速率、剩余时间与阶段状态，支持随时中止下载。
  - **Cloudflare Email Routing 实时入站桥接**：新增 HMAC-SHA256 签名推信入库（零轮询、零外发）、Worker 与 Tunnel 模板，支持前置 `remote_id` 判重与独立附件目录隔离。
  - **查询、渲染与界面流畅度优化**：新增会话聚合覆盖索引与富文本分帧懒水合，修复 `/tg` 切会话闪烁、经典三栏侧栏统一滚动与状态圆点异常及 TUN 超时诊断。
- **迁回主仓独立轨道发布**：正式在 `jzPPP3333/MailLite` 以 `onlyin-v*` 独立标签发版（`--latest=false`），保留 GitHub 官方源 SHA-256 验签自动下载与源码快照。
- **OnlyIn 严格只读安全契约（Readonly v2）**：默认严格只读（零远端标已读/删除写回）、仅绑定 `127.0.0.1`、强制阻断远程追踪图片且无开启开关。
- **验证码极速体验（OTP UX v2）**：新增全站等待验证码雷达条、有效期倒计时、单封提码诊断、子地址/信封收件人识别与一键别名生成、账号分组及突发收信加速。
- **桌面端托盘提码与剪贴板清理**：桌面托盘直显最新验证码并支持一键复制，自动拷码后按设定延迟无感清空剪贴板（默认 60 秒）。
- **浏览器悬浮接码扩展（Chrome MV3 v0.2.0）**：本地回环直连 OnlyIn `mhb_*` 验证码速递 Bot，支持站点别名填充、聚焦建议浮条、跨页签持久雷达与跨源 `<iframe>` 自动填码。
- **简约双视图按需懒加载**：TeleMail（`/tg`）、经典三栏（`/`）与弹窗启用 `React.lazy` 独立拆包降低首屏体积；视图切换收口至设置与 `⌘K`，保留壁纸、临时分享与无痕快查。

### What's New (English)

#### Added & Changed
- **Aligned with MailLite Full v1.3.25 Receive-Only Core**:
  - **Unified Search Assist & Highlighting**: Added search popover, quick filter chips, `/` shortcut, contextual highlights, `newer_than:` / `older_than:` operators, relevance sort, and RE2 DoS guards.
  - **Redesigned Settings with Catalog Search**: Reorganized Settings into structured sidebar sections with keyword jump, keeping view switching, wallpapers, clipboard auto-clear, and Cloudflare inbound.
  - **Built-In LINUX DO (`@linux.do`) Preset**: Added automatic `@linux.do` provider detection (`mail.linux.do`, IMAP 993) with direct auth-token links.
  - **Real-Time Update Progress & Cancellation**: Reworked the update modal into a focused view streaming live progress, speed, ETA, and phases with download cancellation.
  - **Cloudflare Email Routing Inbound**: Added HMAC-SHA256 webhook ingestion (zero polling, zero outbound), Worker/Tunnel templates, pre-parse `remote_id` dedup, and isolated attachment dirs.
  - **Query, Rich-HTML & UI Smoothness**: Added thread covering indexes and lazy rich-HTML hydration; fixed `/tg` switch flicker, classic sidebar scroll/status dots, and TUN timeout diagnostics.
- **Unified Repo Independent Release Track**: Officially ships on `jzPPP3333/MailLite` under `onlyin-v*` (`--latest=false`) with official-GitHub SHA-256 self-update and stripped source snapshots.
- **OnlyIn Strict Read-Only Contract (Readonly v2)**: Defaults to strict read-only sync (zero remote flag/delete writeback), loopback-only `127.0.0.1` binding, and unconditional remote image blocking.
- **OTP UX v2 Suite**: Added global waiting-for-OTP radar bar, freshness countdown, per-message OTP diagnostics, sub-address / `Delivered-To` alias tools, account grouping, and burst sync.
- **Desktop Tray OTP & Clipboard Auto-Clear**: Shows the latest OTP in the desktop tray for one-click copy and silently clears the clipboard after a configurable delay (60s default).
- **Browser Floating OTP Extension (Chrome MV3 v0.2.0)**: Loopback connection to `mhb_*` bots with site alias fill, inline OTP focus suggestions, tab-persistent radar, and cross-origin `<iframe>` autofill.
- **Minimalist Dual-View Lazy Splitting**: Split TeleMail (`/tg`), Classic (`/`), and modals via `React.lazy` for smaller first load; moved view switching to Settings & `⌘K` while keeping wallpapers, share links, and ephemeral preview.

---

## [v1.3.18] - 2026-12-23

### 更新说明（简体中文）

#### 新增与改进
- **纯收件独立发行版初始化**：移除全部 SMTP 发信、在线翻译、外部推送与自更新模块，只保留连接用户自有 IMAP 邮局的收信与验证码提取能力。
- **双视图只读收信与本地提码**：包含多邮箱 `IMAP IDLE` 只读同步（`BODY.PEEK[]`）、`/` 三栏与 `/tg` 对话双视图、国内外代理分流、图片/PDF 预览、5 秒撤销删除以及 `?redact=1` / `mhb_*` 脱敏接码接口。
- **三端桌面与单文件部署**：提供 Wails v3 桌面客户端（`MailLite OnlyIn`）、单文件 CLI（`maillite-onlyin`）、Homebrew Formula 与 Docker 镜像，内置 `strings` 零外联符号检查。

### What's New (English)

#### Added & Changed
- **Read-Only Edition Initialization**: Excludes SMTP sending, online translation, Bark/Telegram push, and self-update modules, retaining only user-configured IMAP sync and local OTP extraction.
- **Dual Inbox Views & Local OTP API**: Includes multi-mailbox `IMAP IDLE` read-only sync (`BODY.PEEK[]`), `/` 3-pane and `/tg` chat views, split proxy routing, offline SVG brand icons, media preview, 5-second delete `Undo`, and `?redact=1` / `mhb_*` OTP endpoints.
- **Desktop & Single-Binary Packaging**: Ships Wails v3 desktop apps (`MailLite OnlyIn`), zero-CGO CLI binaries (`maillite-onlyin`), Homebrew Formula, and multi-arch Docker images with automated `strings` checks against non-IMAP outbound symbols.
