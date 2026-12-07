# Changelog / 版本更新日志

All notable changes to **MailLite** are documented in this file in both Simplified Chinese and English.

---

## [Unreleased]

---

## [v1.3.0] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### ✨ 新增功能与界面重构
- **原生 Wails v3 跨平台桌面客户端首发（Full / Lite 双版本）**：新增 macOS（Apple Silicon & Intel `.app / .dmg`）、Windows（NSIS 安装包与绿色便携版 `.zip`）及 Linux（`.deb` 与便携 `.tar.gz`）原生桌面客户端；支持「进程内单核托管（Local） / 自动附着本机服务（Attach） / 远程 NAS·Docker 同源反代（Remote）」三态热切换（切换异常自动无损回滚）、菜单栏托盘未读红点与一键复制最新验证码、Dock 未读角标、关闭窗口三态策略（隐藏秒开 / 销毁 WebView 仅留后台内核省内存挂机 / 直接退出）、原生文件保存对话框白名单防越权以及系统休眠唤醒 SSE 看门狗自愈。
- **对齐式悬浮三岛工作台、ChatInbox `/tg` 视觉升级与离线品牌矢量头像**：将经典三栏（`/`）升级为等高圆角悬浮三岛工作台（支持拖拽无级调宽与双击复位、单账号「全部 / 未读」切换及点击未读数字直筛），重构 TeleMail（`/tg`）为 ChatInbox 原生质感并在顶栏提供一键切回三栏的圆形快捷按钮与 GitHub 仓库/反馈/版本入口；内置 **26+ 主流互联网与邮局品牌纯离线矢量 SVG 头像**（`SenderAvatar` / `ProviderBadge`，零外部 Favicon / Gravatar / CDN 请求），并将阅读页验证码、认证跳转与智能摘要浓缩为 **36px 单行胶囊条**（自动提取 HTML 邮件主 CTA 按钮链接并为纯文本 URL 自动上链）。
- **极简渐进式披露（Progressive Disclosure）与两步零门槛配号**：阅读顶栏与列表顶栏仅常驻高频核心操作，将排版切换（富文本 / 原信 / 纯文本）、原色纸张、外链图策略与导出 `.eml` 原信统一收纳进 **`⋯` 更多菜单**与 **`⌘K` 命令面板**；添加邮箱首屏默认仅展示「邮箱地址 + 授权码/密码」，服务器主机端口、自定义 SMTP、代理策略与初始拉取封数默认折叠进「高级选项」。
- **Full 版三栏 + TeleMail 统一收发闭环与远端 `Sent` 双向同步**：经典三栏（`/`）全面接入写信、回复、全部回复、转发、按需展开 `Cc / Bcc`（全链路物理剥离 `Bcc` 密送头零泄露）、本地草稿自动防丢及 `⌘V` 粘贴截图/拖拽附件（底部快捷回信栏放大至完整写信窗时自动无缝移交已挂附件）；新增远端 IMAP `Sent` 已发送文件夹自动拉取、SMTP 发信后自动 `APPEND` 回写远端已发送副本及基于 `Message-ID` 的跨端无重复归并。
- **双版本三分划信箱隔离、5 秒 `Undo` 无损恢复与原生附件轻预览**：主收件箱默认隔离垃圾箱并提供独立「收件箱 / 已发送 / 垃圾邮件」视图（验证码箱跨箱兜底防漏码）；删除邮件标配底部居中 5 秒 `Undo` 数据库级无损恢复；内置零第三方重依赖的图片 / PDF 原生全屏轻预览、标准 `.eml` 原信下载导出及 `J / K / C / R / A / F / S / U / #` 全键盘单键操作流。
- **自动化 API `?redact=1` 零摘要最小脱敏模式**：继 `/api/v1/otp/latest?redact=1` 后，`GET /api/v1/messages?redact=1` 同样支持服务端物理剥离 `snippet` 正文摘要（仅返回邮件元数据与提码结果），配合设置中心最近 50 条内存级 Token 调用审计，满足自动化接码流水线的最小权限合规需求。

#### 🐛 问题修复与安全加固
- **邮件日夜间主题无缝跟随、深色透明 Logo 抢救与切信零滞后**：动态评估邮件内 `@media (prefers-color-scheme)` 媒体查询跟随当前面板明暗主题，保护高饱和彩色 CTA 按钮对比度、为深色透明 PNG/SVG Logo 自动添加柔和亮色衬底并自动缩放超宽表格防横向撑破；引入相邻邮件 LRU 预取与切信瞬时清退旧帧，消除三栏快速切信时的正文滞后，修复翻译后滚轮无法上下滑动问题并支持中英互译方向自动识别。
- **多账号连接异常引导重认证与 macOS 原生通知点击深链定位**：完整展示 IMAP/SMTP 认证与网络错误详情，支持在多个连接异常邮箱间切换并一键进入引导式重新认证；采用带 MailLite 图标的可点击原生系统通知替代旧版 Script Editor `osascript` 弹窗，点击通知直达目标邮件或聊天气泡（含 `--port 0` 与端口冲突自动回退时的本地桥接端口实时同步）。
- **沙箱外链签名、弹窗防穿透与零隐私脱敏加固**：收紧外部 URL 协议白名单、主机回环校验与桌面同源反代 JSON 错误编码，为更新弹窗补齐 `data-mh-modal-open` 全局快捷键防穿透与 `Esc` 捕获关闭，修复底部毛玻璃 Toast 动画结束偏移及会话内搜索框 macOS 中文输入法 `Esc` 组词守卫。

### 🌐 What's New (English)

#### ✨ New Features & UI Redesign
- **Native Wails v3 Cross-Platform Desktop App (Full & Lite Editions)**: Debuted native desktop apps for macOS (Apple Silicon & Intel `.app / .dmg`), Windows (NSIS installer & portable `.zip`), and Linux (`.deb` & portable `.tar.gz`); supports live switching across **In-Process Local Engine (`local`)**, **Existing Daemon Attach (`attach`)**, and **Remote NAS/Docker Same-Origin Proxy (`remote`)** with automatic rollback on failure, menu-bar tray unread badge & 1-click latest OTP copy, Dock badge counts, 3 window-close policies (Hide / Destroy WebView for ultra-low idle RAM / Quit), native save-dialog path allowlisting, and sleep/wake SSE watchdog recovery.
- **Aligned 3-Island Workbench, ChatInbox `/tg` Aesthetic & Offline Brand Avatars**: Redesigned Classic 3-Pane (`/`) into an aligned floating 3-island workbench (with resizable panes + double-click reset, per-account `All / Unread` filtering, and clickable unread badges) and upgraded TeleMail (`/tg`) with a ChatInbox native aesthetic, 1-click circular 3-pane switcher, and GitHub repo/issues/releases quick links; built in **26+ 100% offline vector SVG brand & provider avatars** (zero external Favicon/Gravatar/CDN requests) and condensed OTPs, verification actions, and smart summaries into a **36px single-line pill strip** (extracting primary HTML CTA links and auto-linkifying plain-text URLs).
- **Minimalist Progressive Disclosure & 2-Step Zero-Friction Account Setup**: Kept only high-frequency actions on reading and list headers while folding body-mode toggles (`Rich / Original / Plain`), paper background, remote image policy, and `.eml` export into the **`⋯` More menu** and **`⌘K` Command Palette**; simplified Add Account to show only Email + App Password up front with host/port, custom SMTP, proxy, and initial sync depth tucked under Advanced Options.
- **Unified Full-Edition Compose Loop & Remote IMAP `Sent` Sync**: Brought full compose, Reply, Reply All, Forward, on-demand `Cc / Bcc` (with physical `Bcc` header stripping across SMTP, SQLite, IMAP `APPEND`, and `.eml` export), local auto-saved drafts, and `⌘V` screenshot paste / drag-and-drop attachments (seamlessly carrying queued attachments when expanding from the inline reply dock) to both Classic 3-Pane (`/`) and TeleMail (`/tg`); added remote IMAP `Sent` folder sync, automatic post-SMTP `Sent` `APPEND`, and `Message-ID` deduplication.
- **Inbox / Sent / Spam Isolation, 5s Lossless `Undo` & Zero-Dependency Previews**: Isolated Spam/Junk from the main inbox with dedicated `Inbox / Sent / Spam` views (keeping OTP Box cross-folder so codes are never missed); added centered 5-second database-backed `Undo` toast on delete, zero-heavy-library native full-screen Image/PDF preview, standard `.eml` download, and single-key keyboard navigation (`J / K / C / R / A / F / S / U / #`).
- **Automation API `?redact=1` Zero-Snippet Redaction Mode**: Extended `redact=1` physical server-side redaction to `GET /api/v1/messages?redact=1` (stripping message `snippet` previews in addition to `/api/v1/otp/latest?redact=1`), paired with the 50-entry in-memory API token audit ring buffer for least-privilege CI/agent pipelines.

#### 🐛 Bug Fixes & Security Hardening
- **Seamless Light/Dark Mail Theme Sync, Dark Transparent Logo Rescue & Zero-Lag Switching**: Evaluated embedded `@media (prefers-color-scheme)` rules against the active UI theme, preserved vivid CTA button contrast, rescued dark transparent logos on dark canvases, and auto-fitted wide tables; added neighbor LRU prefetching and instant frame clearing to eliminate body lag when switching messages, restored wheel scrolling on translated mail, and auto-detected Chinese ⇄ English translation direction.
- **Guided Multi-Account Re-Authentication & Clickable macOS Deep-Link Notifications**: Exposed detailed IMAP/SMTP error diagnostics with multi-failed-account switching and guided re-authentication; replaced legacy Script Editor `osascript` alerts with clickable MailLite-branded native notifications that deep-link directly to the target message or chat bubble (including dynamic `--port 0` / fallback port synchronization).
- **Signed Sandbox Redirects, Modal Shortcut Isolation & Privacy Hardening**: Tightened external URL scheme allowlists, loopback `Host` DNS-rebinding guards, and desktop proxy JSON error encoding; added `data-mh-modal-open` shortcut isolation and capture-phase `Escape` handling to `UpdateModal`, fixed centered Toast resting transforms, and guarded macOS IME `Escape` composition in inline chat search.

---

## [v1.2.3] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### 🐛 问题修复与协议兼容加固
- **QQ / Foxmail 邮箱发信后 `IMAP FETCH` 尾随空格断连死循环修复（[#1](https://github.com/jzPPP3333/MailLite/issues/1)）**：修复腾讯 `XMIMAP4Server`（`imap.qq.com` / `@foxmail.com`）在 SMTP 发出新邮件引起跨文件夹共享 `UIDNEXT` 增长后，对增量 `UID FETCH` 响应输出非标括号尾随空格（如 `* 1 FETCH (UID 100 )\r\n`）触发 `imapwire: expected msg-att name, got ")"` 无限重连的问题；新增 Literal 与双引号感知的 `imapWireNormalizerConn` 协议控制段空格清洗层（零篡改 `{N}\r\n` 邮件原始载荷），将增量及按需 UID 探测统一升级为 `(UID RFC822.SIZE)` 双标量请求并内置 `UID SEARCH` 自愈记忆回退。
- **跨文件夹发信 `UIDNEXT` 空跳变轮询收敛与企业邮局预设补全**：针对非 IDLE 轮询模式下因外部或跨文件夹发信导致的 `UIDNEXT` 空增长，在连续 2 次核实收件箱无延迟新信后自动恢复空闲短路保活（新信到达或 `EXISTS` 变化即刻唤醒拉取），消除每 5 秒重复空刷 `UID FETCH`；顺路补齐 `@exmail.qq.com`（腾讯企业邮）与 `@qiye.aliyun.com`（阿里企业邮）域名自动预设推导。

### 🌐 What's New (English)

#### 🐛 Bug Fixes & IMAP Resilience
- **QQ / Foxmail Non-Standard `IMAP FETCH` Trailing-Space Reconnect Loop Fix ([#1](https://github.com/jzPPP3333/MailLite/issues/1))**: Fixed an infinite disconnect/reconnect loop (`imapwire: expected msg-att name, got ")"`) triggered after sending outbound SMTP mail on Tencent `XMIMAP4Server` (`imap.qq.com` / `@foxmail.com`), where shared `UIDNEXT` advancement caused incremental `UID FETCH` responses with non-standard trailing spaces before closing parentheses (`* 1 FETCH (UID 100 )\r\n`). Introduced a literal- and quote-aware `imapWireNormalizerConn` stream sanitizer (preserving `{N}\r\n` message/attachment literals byte-for-byte), upgraded scalar UID probes to `(UID RFC822.SIZE)`, and added automatic `UID SEARCH` fallback memory on wire errors.
- **Outbound `UIDNEXT` Empty-Poll Convergence & Enterprise Provider Presets**: Converged non-IDLE polling after two consecutive verified empty incremental checks when cross-folder SMTP saves bump `UIDNEXT` without new inbox mail (instantly waking on any subsequent `UIDNEXT` or `EXISTS` change), and added automatic preset inference for `@exmail.qq.com` and `@qiye.aliyun.com`.

---

## [v1.2.2] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### ✨ 体验与渲染优化
- **切换邮件零闪白（同步 Shadow DOM 直渲 + 双缓冲沙箱 `MailSandboxFrame`）**：经典三栏「富文本」模式升级为 `useLayoutEffect` 同步 Shadow DOM 原生直渲（切信零 `iframe` 重建、零额外请求、滚动条瞬时归零），并将整画布 `invert` 反色滤镜升级为自适应暗色色值重映射（支持百分比通道/透明度折算，完整保留邮件原生深色卡片与彩色按钮）；「原信排版」与原信弹窗引入双缓冲 `MailSandboxFrame`（旧帧顶层遮挡、底层完成光栅化与双 `rAF` 合成后原子切换，内联锁定明暗画布底色）。
- **双视图切换防黑屏与分级缓存头**：将 `TelegramApp` 改为同包静态挂载，新增 `vite:preloadError` 防抖自愈刷新、顶层 `AppErrorBoundary` 恢复卡片及 `history.state.mhUi` 历史帧状态同步；后端为 SPA 入口与 Manifest 补充 `Cache-Control: no-cache, must-revalidate`、为哈希静态产物补充 `immutable` 强缓存、对未认证 `/assets/*` 严格返回 `401` 并为登录拦截页补充 `no-store`。

#### 🐛 问题修复与安全加固
- **Shadow DOM 样式与图片白名单安全加固**：新增引号与括号深度感知的 `@import` 循环剥离器并将危险属性替换为空格，彻底阻断链式替换拼合绕过（如 `@impjavascript:ort`）；收紧 `srcset` 描述符状态机校验与 `image-set()` 裸引号 URL 白名单。
- **局域网免密守卫、代理校验与双版本 TOTP 兼容**：为 `PUT /api/settings` 与 `POST /api/notify/test` 补齐 `requireRemoteAdminAuth` 远程管理守卫，新增 `PublicURL` `http(s)://` 与全局代理 `ValidateProxyURL` 前置语法校验；修复共享 `--data-dir` 下从 Full 切至 Lite 时存量 TOTP 配置锁死登录的问题（无损保留底层 2FA 密钥）。
- **表单防冲刷、跨会话回信隔离与并发看门狗补全**：修复编辑邮箱时后台 SSE `account_updated` 刷新清空未保存密码、慢速 SMTP 发信期间切换会话导致草稿被清与强跳旧会话、macOS 中文输入法（IME）组词态下 `Esc`/`Enter`/方向键误触及更新弹窗快捷键穿透；修复 `Manager.Stop()` 停机期异步重载孤儿 Worker 竞态，并将连接测试与按需附件拉取全面纳入 `runWithConnTimeout` 硬超时看门狗。

### 🌐 What's New (English)

#### ✨ Rendering & UX Enhancements
- **Zero-Flash Mail Switching (Synchronous Shadow DOM + Double-Buffered `MailSandboxFrame`)**: Upgraded Classic 3-Pane `Rich` mode to synchronous `useLayoutEffect` Shadow DOM rendering with adaptive dark-mode color remapping (replacing whole-canvas `invert` filters while preserving native dark cards, brand accents, and percentage alpha overlays); introduced double-buffered `MailSandboxFrame` with inline canvas backgrounds for `Original` HTML view and full-HTML modals.
- **Chunk-Skew Black-Screen Elimination & Tiered Cache Headers**: Statically bundled `TelegramApp` with `vite:preloadError` cooldown recovery, a top-level `AppErrorBoundary`, and `history.state.mhUi` back/forward restoration; added `no-cache, must-revalidate` on SPA HTML/manifests, `immutable` caching on hashed `/assets/*`, `no-store` on login gates, and strict `401` responses for unauthenticated `/assets/*` requests.

#### 🐛 Bug Fixes & Security Hardening
- **Shadow DOM CSS & Image Allowlist Hardening**: Added quote/paren-aware iterative `@import` stripping and whitespace replacement to defeat concatenation bypasses (`@impjavascript:ort`), alongside strict `srcset` descriptor state-machine validation and bare-quote `image-set()` normalization.
- **LAN Admin Guards, Proxy Validation & Lite TOTP Compatibility**: Enforced `requireRemoteAdminAuth` on `PUT /api/settings` and `POST /api/notify/test`, validated `PublicURL` (`http/https`) and `GlobalProxy` syntax up front, and ensured shared `--data-dir` folders with Full-edition TOTP enabled remain accessible in Lite edition without erasing stored 2FA secrets.
- **Draft Preservation, IME Composition Guards & IMAP Watchdogs**: Prevented background SSE `account_updated` events from wiping unsaved account edits, isolated slow async SMTP replies across conversation switches, added macOS IME (`isComposing` / `229`) and modal shortcut guards, prevented orphan workers after `Manager.Stop()`, and wrapped `TestConnection` / `FetchAttachmentOnDemand` in `runWithConnTimeout` watchdogs.

---

## [v1.2.1] - 2026-12-07

### 🇨🇳 更新说明（简体中文）

#### ✨ 新增与体验优化
- **经典三栏（`/`）`⌘K` 聚光灯命令面板与模块化升级**：为经典三栏工作台新增 `⌘K / Ctrl+K` 全局全文检索（SQLite FTS5）、一键复制最新验证码与快捷指令面板；完成前后端全链路模块化架构重构，并保持设置中心切换标签页时瞬态 API Token 与配对二维码状态不丢失。
- **多区域邮局路由与多国编码/附件解析增强**：新增 `yahoo.co.jp`、`188.com` / `vip.126.com`（含网易 RFC 2971 `IMAP ID` 握手）、Zoho `.eu / .in / .com.au` 区域预设及 Yahoo 16 位应用密码自动去空格；扩展 `GB18030 / CP936 / EUC-KR / TIS-620 / CP932` 字符集容错解码，保留 Apple Mail / iCloud `inline` PDF/文档附件及嵌套 `message/rfc822` 递归提码。

#### 🐛 问题修复与安全加固
- **全类型邮箱全量历史回填 IMAP 协议韧性修复**：根治 QQ / 163 邮箱历史非标嵌套 `BODYSTRUCTURE` 触发 `imapwire` 解码中断回填问题（首阶段精简为纯数值 `{UID, RFC822Size}`，超大邮件遇畸形结构或 `NO/BAD` 自动无结构降级重连）；修复 Zoho / Exchange / Yahoo 将 `UID` 置于 `BODY[]` 之后导致误判丢信的隐患（改用 `SeqSet` + `UID` 归属核验）；新增毒丸 `INTERNALDATE` 拆单隔离、连接级看门狗定时器（防代理半开挂死占槽）与服务端频控智能退避防误熔断。
- **反代扫码配对、SSE 实时流与鉴权 Fail-Closed 加固**：优化远程隧道手机扫码配对默认域名优先级与 `Host` 安全校验，补充 `/api/events` 防反代缓冲头（`X-Accel-Buffering: no`），并加固顶层认证中间件在安全配置读取异常时严格执行 Fail-Closed 拒绝访问。

### 🌐 What's New (English)

#### ✨ Improvements & Enhancements
- **Classic 3-Pane (`/`) `⌘K` Command Palette & Modular Architecture**: Added `⌘K / Ctrl+K` spotlight FTS5 search, 1-key latest OTP copy, and quick preference toggles to the classic 3-pane workbench; refactored backend & frontend into clean modular packages while preserving transient tokens/QR state across Settings tabs.
- **Regional Provider Presets & Charset/MIME Resilience**: Added presets & routing for `yahoo.co.jp`, `188.com` / `vip.126.com` (with NetEase RFC 2971 `IMAP ID`), and Zoho `.eu / .in / .com.au` plus automatic whitespace stripping for Yahoo 16-char app passwords; expanded `GB18030 / CP936 / EUC-KR / TIS-620 / CP932` decoding, `inline` PDF/document retention, and recursive `message/rfc822` OTP extraction.

#### 🐛 Bug Fixes & Security Hardening
- **Cross-Provider Full-Sync IMAP Protocol Hardening**: Eliminated QQ / NetEase malformed nested `BODYSTRUCTURE` wire-decode aborts (lean `{UID, RFC822Size}` metadata pass + automatic structureless fallback for oversized mail); fixed Zoho / Exchange / Yahoo trailing-`UID` silent drops via `SeqSet` + `UID` ownership verification; added per-message fallback isolation for non-standard `INTERNALDATE / FLAGS`, connection-level watchdog timers against half-open proxy stalls, and rate-limit backoff guards.
- **Tunnel QR Pairing, SSE Streaming & Fail-Closed Auth**: Refined mobile QR pairing domain precedence & `Host` validation behind tunnels, added `X-Accel-Buffering: no` for reverse-proxied SSE streams, and enforced strict fail-closed `503` handling on settings read errors.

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
