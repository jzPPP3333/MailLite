# Changelog / 版本更新日志

MailLite 各版本的主要变更记录（简体中文 / English）。

---

## [Unreleased]

---

## [v1.3.26] - 2026-12-31

### 更新说明（简体中文）

#### 新增与改进
- **消息完整日期全局联动切换**：在经典联系人视图与 `/tg` 会话流中，点击任意一条消息的时间戳后，页面内所有消息时间戳将一并切换为完整年月日与时分（再次点击全部恢复为 `HH:mm`），并自动记住当前选择、跨标签页保持同步。
- **精简 TeleMail 应用菜单并合并主题与语言切换**：从左上角菜单移出「立即同步全部邮箱」「快捷键与搜索算子」「多选会话」三项重复入口（仍可通过顶栏刷新、`?` / `⌘K` 与会话右键使用），并将浅色/深色/自动主题与中/英文切换合并为同一行分段控件，点击后即时生效且不关闭菜单。

#### 问题修复
- **修复 TeleMail 窄轨侧栏出现空白空缺**：左侧栏收起为图标窄轨时，邮箱连接异常提示卡片与「未读优先」分组标题同步收起垂直高度，不再在置顶分隔线与会话头像之间留出空白占位。

### What's New (English)

#### Added & Changed
- **Synced Full-Date Timestamp Toggle**: Clicking any message timestamp in the classic contact view or `/tg` stream toggles all timestamps together between `HH:mm` and full date-time, remembers the choice, and syncs across tabs.
- **Streamlined TeleMail App Menu & Combined Theme/Language Bar**: Removed redundant Sync All, Shortcuts, and Select Chats items from the menu, and merged Light/Dark/Auto theme with Chinese/English switching into one segmented row with live switching.

#### Fixed
- **Blank Gap in Collapsed TeleMail Mini-Rail**: Collapsed mailbox connection error cards and Unread-First section headers to zero height in the icon rail so no blank space appears below the pinned divider.

---

## [v1.3.25] - 2026-12-31

### 更新说明（简体中文）

#### 新增与改进
- **双视图搜索体验升级与算子扩展**：新增搜索建议浮层、顶部快捷筛选芯片、`/` 一键聚焦搜索与上下文命中片段高亮，支持 `newer_than:`、`older_than:` 等时间算子与相关度排序。
- **设置中心重做与设置项检索**：将设置弹窗重组为 6 个结构化分类侧栏，支持关键词快速搜索并直达对应设置项。
- **内置 LINUX DO（`@linux.do`）邮箱预设**：新增 `@linux.do` 域名自动识别、`mail.linux.do`（IMAP 993 / SMTP 465）默认配置及认证令牌快捷入口。
- **应用内更新实时进度与取消下载**：升级弹窗改为单层聚焦视图，实时展示下载进度、速率、预计剩余时间与阶段状态，并支持随时中止下载。
- **经典三栏账号栏与列表精修**：优化账号栏标识与范围筛选显示，提升多账号切换与列表浏览辨识度。
- **经典三栏联系人行内手风琴邮件子目录**：在经典三栏中栏的联系人视图中，支持在联系人行内单活展开往来邮件子列表，直接点选单封邮件、右键操作、分页加载更多，并随搜索与账号切换自动刷新。

#### 问题修复
- **修复 TeleMail 行动助手 Bot 无法取消置顶的问题**：将行动助手接入置顶状态管理与顶部置顶胶囊栏，支持正常取消置顶与重新置顶。
- **修复侧栏账号状态圆点坍缩与壁纸描边异常**：修复账号状态圆点在窄布局下被挤压变形，以及同步脉动与壁纸描边环显示异常的问题。
- **修复搜索正则扩展风险**：限制 SQLite 正则查询的复杂模式展开上限，降低复杂表达式导致的高开销风险。
- **修复行动中心、日程提醒与双语显示缺陷**：改期修改日程开始时间后正确重置提醒状态；补齐待办快速输入法的组合态守卫；修复英文界面下优先级、RSVP 与稍后处理倒计时仍显示中文及改期备注未即时刷新的问题。
- **修复 Cloudflare 入站去重附件安全与日程查询性能**：入站邮件改为先按 `remote_id` 判重再解析，并按独立子目录隔离附件避免失败清理误删；日程冲突检测改为按时间窗口过滤；纯入站账号 RSVP 跳过外发时返回明确提示。
- **修复数据库迁移版本回写与重复 SSE 连接**：移除老库升级后版本号被回写为 v9 导致每次启动重跑迁移的问题；合并行动中心实时事件到主 `/api/events` 连接，避免单标签页维持双条 SSE 长连接。

### What's New (English)

#### Added & Changed
- **Unified Search Assist, Operators & Highlighting**: Added the search assist popover, quick filter chips, `/` search shortcut, and contextual snippet highlighting across classic and `/tg` views, with `newer_than:` / `older_than:` operators and relevance sorting.
- **Redesigned Settings with Catalog Search**: Reorganized Settings into six structured sidebar sections with instant keyword search to jump directly to any option.
- **Built-In LINUX DO (`@linux.do`) Preset**: Added automatic `@linux.do` provider detection with `mail.linux.do` (IMAP 993 / SMTP 465) defaults and direct auth-token links.
- **Real-Time Update Progress & Download Cancellation**: Reworked the update modal into a single-layer focused view streaming live download progress, speed, ETA, and phase status with real download cancellation.
- **Classic Sidebar Account Rail & Scope Refinement**: Refined classic sidebar account badges and scope filters to improve multi-account clarity.
- **Inline Accordion Mail Sublist in Classic Contacts**: Expand a contact's messages inline in the classic middle pane (auto-collapsing the previous one) to open individual emails, use context menus, load more pages, and sync with filters.

#### Fixed
- **Action Assistant Bot Unpinning**: Connected the `/tg` Action Assistant bot to pin state management and the top pinned strip so it can be unpinned and re-pinned normally.
- **Sidebar Status Dots & Wallpaper Rings**: Fixed collapsed sidebar account status dots, syncing pulse alignment, and wallpaper border rings.
- **Search Regex Expansion Guard**: Bounded SQLite regexp compilation against costly RE2 NFA expansion patterns.
- **Action Center, Rescheduled Reminders & i18n**: Reset `reminded_at` on event reschedule, added IME guards for quick task input, fixed hardcoded Chinese priority/RSVP/snooze labels in English UI, and updated snooze notes immediately.
- **Cloudflare Inbound Dedup & Calendar Window**: Checked `remote_id` before parsing with isolated per-message attachment dirs on Cloudflare inbound, bounded conflict queries by time window, and returned a notice when RSVP reply is skipped.
- **Migration Version Drift & Duplicate SSE Stream**: Stopped resetting upgraded databases back to schema v9 on startup, and routed `actions_changed` through the primary `/api/events` stream instead of opening a second EventSource per tab.

---

## [v1.3.24] - 2026-12-30

### 更新说明（简体中文）

#### 新增与改进
- **行动中心、稍后处理与轻量待办**：邮件支持稍后处理（到期自动唤醒回顶）与一键转待办；经典三栏新增行动中心视图，`/tg` 新增「行动助手 Bot」汇总到期提醒。
- **RFC 5545 / 6047 会议日程与私有日历订阅**：自动解析邮件中的 `.ics` 会议邀请，支持日程管理、发送 RSVP 会议回复与生成私有 `/cal/{token}` 日历订阅链接。
- **Cloudflare Email Routing 实时入站与 Tunnel 模板**：新增 HMAC-SHA256 签名入站接口 `/api/v1/inbound/cf-email`、Worker 脚本与 Tunnel 模板，设置页提供密钥配置。
- **MailLite OnlyIn 迁回主仓双轨发布**：纯收件版以 `onlyin-v*` 独立发布（`--latest=false`），配套 `install-onlyin.sh`、Homebrew、`:onlyin` 镜像与裁剪源码包，保留官方源验签自动更新并按轨道隔离。
- **重型富文本分帧懒水合与会话缓存保留**：富文本正文改为视口懒水合与分帧挂载并合并样式遍历，切会话时保留 LRU 缓存并延迟同步未读状态，减轻多封富文本切换卡顿。

#### 问题修复
- **修复 TeleMail 会话切换闪空、暗闪与慢查询**：移除会话列表 SQL 窗口排序与回表查询，在列表接口透传 `triage_cleanable` 消除重复请求与误报日志，修复切会话暗闪及 Shadow DOM 释放竞态。
- **修复经典三栏联系人聚合显示与侧栏滚动**：修复联系人模式未点开单封邮件时聚合空白及部分同步漏刷新问题，统一左侧导航、行动中心、目录与邮箱列表的整体平滑滚动。

### What's New (English)

#### Added & Changed
- **Action Center, Snooze & Lightweight Tasks**: Added email snooze with scheduled wake-up and one-click email-to-task conversion, exposed in the classic Action Center and `/tg` Action Bot.
- **RFC 5545/6047 Meetings & Private Calendar Feeds**: Parsed `.ics` invitations automatically with event management, RSVP replies, and private `/cal/{token}` ICS subscription feeds.
- **Cloudflare Email Routing HMAC Bridge & Tunnel Templates**: Added the HMAC-SHA256 signed `POST /api/v1/inbound/cf-email` endpoint, Worker script, `docker-compose.tunnel.yml`, and Settings UI.
- **Unified Repo Dual-Track MailLite OnlyIn (`onlyin-v*`)**: Merged the read-only edition back under `onlyin-v*` tags (`--latest=false`) with `install-onlyin.sh`, Homebrew, `:onlyin` Docker tags, stripped source archives, and official-GitHub SHA-256 self-update.
- **Lazy Rich-HTML Hydration & LRU Preservation**: Lazy-hydrated offscreen rich mail bodies across frames, merged style walks, deferred read-state sync, and preserved stream LRU caches on chat switch.

#### Fixed
- **TeleMail Switch Flicker & Thread SQL Latency**: Removed SQL window sorting and table lookups in thread queries, forwarded `triage_cleanable` to drop duplicate triage fetches, and fixed blank/dark flashes and Shadow DOM release races.
- **Classic Contact Aggregation & Unified Sidebar Scroll**: Rendered contact thread views before opening a single message, refreshed contacts/threads on all sync paths, and unified classic sidebar scrolling without flex collapse.

---

## [v1.3.23] - 2026-12-28

### 更新说明（简体中文）

#### 问题修复
- **优化 `/tg` 会话切换流畅度并消除卡顿**：为未读验证码查询补齐部分索引并精简会话列表聚合查询，复用已有会话缓存直接展示并在后台静默刷新，同时为富文本清洗结果增加受字节上限约束的缓存，加快切会话与渲染响应。
- **修复桌面端诊断日志下载失败**：设置页与诊断日志弹窗改用桌面端原生保存接口导出文本文件（浏览器保持直接下载），正确区分用户取消与保存失败提示。

### What's New (English)

#### Fixed
- **Faster `/tg` Chat Switching**: Added a partial index for unread OTP queries, trimmed thread-list aggregation columns, rendered cached chat streams immediately with background refresh, and bounded rich-HTML sanitization cache by byte budget.
- **Desktop Diagnostic Log Download**: Routed diagnostic log export in Settings and the log viewer through the native desktop save dialog (keeping direct Blob download in browsers) while distinguishing user cancellation from write errors.

---

## [v1.3.22] - 2026-12-27

### 更新说明（简体中文）

#### 新增与改进
- **气泡与时间流可点击完整时间戳**：经典联系人视图与 `/tg` 会话气泡的时间默认展示紧凑时分（`HH:mm`），点击后就地切换显示完整年月日与时分，再次点击恢复。
- **官方反馈快捷主题分类与可收折引导卡**：向官方反馈邮箱发消息或快捷回复时支持一键切换「许愿新功能 / 报个 Bug / 改进建议 / 配号使用咨询」主题前缀并保留已写内容，顶部反馈说明卡支持按需展开与收起。

#### 问题修复
- **修复三栏视图切换邮件与联系人时的闪烁和卡顿**：优化经典三栏邮件列表与联系人切换时的渲染衔接与列表动效，消除切换瞬间的闪烁和掉帧。

### What's New (English)

#### Added & Changed
- **Click-to-Expand Full Timestamps**: Message timestamps in the classic contact view and `/tg` chat stream show compact `HH:mm` by default and toggle inline to full date and time on click.
- **Official Feedback Quick Topics & Collapsible Guide**: Added one-click topic prefix buttons (`Wish`, `Bug`, `Idea`, `Question`) in the official feedback stream and reply dock while preserving typed text, with a collapsible top guide card.

#### Fixed
- **Classic Three-Pane Switch Flicker & Jank**: Smoothed list transitions and rendering handoff when switching between messages and contacts in the classic view to remove visible flicker and frame drops.

---

## [v1.3.21] - 2026-12-26

### 更新说明（简体中文）

#### 新增与改进
- **本地结构化日志与自动轮转**：服务端改用 `log/slog` JSON 日志并支持本地轮转（`<dataDir>/logs/maillite.log`，10MB×5 份压缩归档），写入前自动掩码邮箱并脱敏令牌，全程零遥测。
- **请求耗时与慢 SQL 追踪**：为 HTTP 接口新增 `X-Request-Id`、慢请求与 5xx 分级日志及 panic 恢复，为 SQLite 接入慢查询与错误归因钩子（不记录参数值）。
- **协程异常兜底与容器日志轮转**：为全仓后端协程补齐 panic 堆栈落盘兜底，并在 `docker-compose.yml` 默认配置 `json-file` 日志轮转上限。
- **本地脱敏诊断日志查看与反馈附带**：新增设置与命令面板的本地诊断日志查看和导出入口，支持按错误事件或近期日志筛选；向官方反馈邮箱写信或回复时可一键附带二次脱敏的诊断包，切换至其他收件人时自动移除以防误发。

#### 问题修复
- **替换为原生 Go Windows 更新助手并消除退出卡死**：移除 PowerShell 更新辅助脚本，改由内建脱离式原生 Go 助手完成旧进程等待、静默 NSIS 安装与重启拉起，消除 Windows 退出阶段 `ExitProcess` 阻塞问题。
- **修复桌面端关窗白闪、滞后唤醒与 Windows 最小化误判**：主窗口初始以隐藏态创建并在释放 WebView 前先隐藏，屏蔽关窗释放期滞后到达的原生显示/聚焦事件；同时修复 Windows 最小化窗口点击托盘被误隐藏及异常坐标覆盖边界的问题。
- **恢复双视图光圈切换动效并修复收起态重叠**：恢复 `/` 与 `/tg` 双向光圈 `ViewTransition` 切换动画，修复邮箱列表收起时分享入口与监听摘要文案重叠的问题。

### What's New (English)

#### Added & Changed
- **Local Structured Logging & Rotation**: Switched backend logs to JSON `log/slog` with local rotation (`<dataDir>/logs/maillite.log`, 10MB x 5), configurable via `MAILLITE_LOG_LEVEL` and `MAILLITE_LOG_FILE`, masking emails and tokens with zero telemetry.
- **Request/SQL Slow-Query Hooks & Panic Guards**: Added `X-Request-Id` tracing, slow-request and 5xx logging, SQLite slow-query/error attribution (without logging parameter values), backend goroutine panic recovery, and Docker `json-file` log rotation defaults.
- **Sanitized Diagnostic Log Viewer & Feedback Attachment**: Added local diagnostic log viewing and export in Settings and the Command Palette with error-event filtering, plus one-click attachment when emailing official feedback that auto-detaches for other recipients.

#### Fixed
- **Native Go Windows Updater Helper & Exit Hang**: Replaced the PowerShell Windows upgrade script with a detached native Go helper that waits for parent exit, runs silent NSIS install, and relaunches the app, avoiding `ExitProcess` hangs.
- **Desktop Close Flash & Windows Minimised Window Handling**: Created the main window hidden, hid it before WebView release while ignoring stale show/focus events, and fixed Windows minimised tray toggle and offscreen bounds overwriting.
- **View Transition & Collapsed Sidebar Overlap**: Restored bidirectional iris `ViewTransition` animations between classic and `/tg` views, and fixed share-link and listener summary overlap when the sidebar account list is collapsed.

---

## [v1.3.20] - 2026-12-25

### 更新说明（简体中文）

#### 新增与改进
- **桌面端「释放内存」菜单与正文渲染上限**：视图菜单新增「释放内存」（`Cmd/Ctrl+Shift+M`），可按需回收非可见邮件正文、裁剪缓存并释放 Go 堆内存，不刷新页面也不丢失当前会话与草稿；默认最多保留 12 份已渲染正文，切会话或超限时自动回收视口外正文。
- **窗口离屏两级休眠与后台内存控制**：窗口隐藏或最小化后自动转入后台模式，无未保存草稿且长时间离屏时自动卸载界面 WebView（重开后自动恢复原会话或选中邮件）；后端跳过无实际变化的同步写库，并为服务端与桌面进程配置默认 Go 内存软上限。
- **后台实时收信与垃圾箱轻量探测**：后台挂机保持收件箱实时到达（无 IDLE 邮局 5 秒、Microsoft Graph 10 秒/热窗口 5 秒），垃圾箱每 15～20 秒用 IMAP `STATUS` 零切箱探测并有新邮件才拉取，仅将「已发送」后台降频至 120 秒。
- **前端缓存字节预算与离屏事件合并**：为邮件详情与会话快照缓存增加字节上限并在隐藏 60 秒后裁剪非当前缓存；窗口不可见时暂停后台定时器与动画，合并离屏期间的实时推送事件，回到前台后统一刷新。
- **托盘刷新防抖、流式代理与数据库索引优化**：桌面托盘菜单与角标更新改为防抖合并，本地代理附件下载改为流式转发减少内存峰值，并补充 SQLite 复合索引与连接池调优以加快大邮箱检索。

#### 问题修复
- **修复关闭窗口未释放 WebView 内存的问题**：「关闭时释放 WebView」模式改为先卸载正文与页面节点并切换至空白页后再隐藏复用窗口，同时为入口页面返回 `Cache-Control: no-store`，避免旧 DOM 滞留在常驻 WebContent 进程中。

### What's New (English)

#### Added & Changed
- **Release Memory Menu Action & Rendered Body Cap**: Added a View menu "Release Memory" action (`Cmd/Ctrl+Shift+M`) to reclaim offscreen mail bodies, caches, and Go heap without reloading or losing drafts; capped rendered bodies at 12 with LRU eviction on chat switch.
- **Two-Stage Idle Hibernation & Runtime Memory Limits**: Unloaded the WebView after extended idle when no draft is open (restoring the previous chat or mail on reopen), skipped no-op sync writes, and set default Go memory limits.
- **Realtime Background Mail & Lightweight Spam Probing**: Kept inbox polling fast in background mode (5s non-IDLE IMAP, 10s Microsoft Graph / 5s hot window), checked spam every 15-20s via IMAP `STATUS` without switching folders, and slowed only Sent to 120s.
- **Byte-Budgeted Caches & Hidden-Window Coalescing**: Bounded mail detail and chat stream caches by byte budget and pruned non-active caches after 60s hidden; paused background timers and animations while coalescing hidden SSE events until foreground resume.
- **Tray Debouncing, Streaming Proxy & SQLite Tuning**: Debounced desktop tray refreshes, streamed proxied downloads to avoid buffering whole files in memory, and added SQLite covering indexes and pool tuning for faster large-mailbox queries.

#### Fixed
- **WebView Memory Retention on Window Close**: Unloaded rendered bodies and DOM to `about:blank` before hiding the reusable window under "destroy WebView on close", and served entry HTML with `Cache-Control: no-store` to prevent bfcache retention.

---

## [v1.3.19] - 2026-12-24

### 更新说明（简体中文）

#### 新增与改进
- **Microsoft Graph 收发与 Google / Microsoft 原生 OAuth2**：支持通过 Microsoft Graph API 增量收信、大附件分片发信与状态回写，并提供统一的 Google 与 Microsoft 桌面端 OAuth2 授权续期流程。
- **多发件身份、外部独立 SMTP、5 秒撤回与定时发送**：单邮箱支持配置多个发件别名与独立外部 SMTP 凭据（与收信密码/OAuth2 解耦），发信队列加密暂存并支持 5 秒撤回或按指定时间发送。
- **批量错峰验活、无痕快查与百号治理**：批量导入支持多元组粘贴自动拆列与错峰并发验活，新增零落盘临时无痕快查模式，支持百号内联检索与文件夹跳过治理。
- **附件检索、搜索算子、正则匹配与保存搜索**：搜索面板支持检索附件文件名、引号短语与 `from:` / `to:` / `has:` / `is:` / `after:` / `filename:` 算子及 RE2 正则，双视图均可保存常用搜索并按 `?` 查看速查表。
- **外链媒体反追踪代理、一键退订与免密只读分享**：单账号代理邮箱的外链图片经对应代理拉取并剥离追踪参数，支持校验 DKIM 后的 RFC 8058 一键退订，以及在双视图创建 `/s#token` 免密只读分享链接。
- **NTFY / Webhook 推送测试、免打扰、备份防覆盖与反代 SSO**：新增 NTFY 与 HMAC 签名 Webhook 通知（支持在线测试与代理）及免打扰时段，`.mlbak` 备份包导入增加防误覆盖门锁，并支持 ForwardAuth 免密登录与内嵌资产预压缩。
- **TeleMail 顶栏常驻一键已读与快捷回信对齐**：`/tg` 二级顶栏右侧常驻当前范围一键已读按钮（新鲜验证码展开时自动礼让），底部快捷回信同步接入 5 秒撤回发信与子地址回信对齐。

#### 问题修复
- **修复 Windows 自动更新界面卡死与安装器误杀自身**：消除桌面端更新触发时的 `InvokeSync` 死锁与界面卡顿，修正 Windows NSIS 覆盖安装脚本自杀与更新后自动拉起流程。
- **加固 Microsoft Graph 同步、附件回填与 OAuth 受众隔离**：修复 Graph 全量重同步未清游标、重复同步漏补附件与内联 `Content-ID`、短包发信丢失 `Bcc`、跨箱移动恢复及 Graph 模式受众隔离问题。
- **修复富文本样式丢失、追踪参数清洗与搜索分词异常**：保留邮件 `<head><style>` 样式表并拦截 `<form>`/`srcset` 追踪绕过，修复代理外链图去追踪匹配，避免搜索分词误吞正则反斜杠与 `#` 编号。
- **修复经典详情右栏窄屏重叠、信封头防伪造与多端边界问题**：为经典单封与聚合右栏顶栏启用 `@container` 自适应防重叠，严格按栈顶投递头路由并补齐简繁体解码，同时修复 DND 空时段失效、SSO 备份鉴权及 HTTP 代理 `:443` 端口保留问题。

### What's New (English)

#### Added & Changed
- **Microsoft Graph Transport & Google / Microsoft OAuth2**: Added incremental mail sync, chunked large-attachment sending, and flag write-back over Microsoft Graph API alongside unified Google and Microsoft OAuth2 flows.
- **Sender Identities, Decoupled External SMTP, 5s Undo & Scheduled Send**: Supported per-account sender aliases and dedicated external SMTP credentials separate from IMAP/OAuth2, with encrypted outbox staging for 5-second Undo Send and scheduled delivery.
- **Staggered Bulk Verification, Ephemeral Check & Scale Controls**: Added multi-column paste parsing, staggered concurrent account checks, a zero-disk ephemeral inbox viewer, and inline filtering and sync controls for large account sets.
- **Attachment Search, Operators, Regex & Saved Searches**: Added attachment filename indexing, search operators (`from:`, `to:`, `has:`, `is:`, `after:`, `filename:`), RE2 regex matching, saved searches across `/` and `/tg`, and the `?` cheatsheet.
- **Media Proxy Isolation, One-Click Unsubscribe & Read-Only Shares**: Routed remote images through per-account proxies while stripping tracking params, added DKIM-verified RFC 8058 one-click unsubscribe, and added `/s#token` read-only share links across both views.
- **NTFY / Webhook Test Push, Quiet Hours, Backup Guard & ForwardAuth SSO**: Added NTFY and HMAC-signed Webhook pushes with test buttons and proxy support, quiet hours, `.mlbak` overwrite protection, ForwardAuth SSO, and pre-compressed web assets.
- **Docked Scoped Mark-All-Read & `/tg` Reply Dock Parity**: Moved scoped mark-all-read into the `/tg` secondary header right dock (yielding for active OTP pills) and wired the `/tg` reply dock to 5-second Undo Send and alias-aligned replies.

#### Fixed
- **Windows Auto-Update UI Hang & NSIS Self-Kill**: Resolved desktop `InvokeSync` deadlocks and UI freezes during in-app updates, and fixed Windows NSIS installer self-termination during overwrite upgrades.
- **Microsoft Graph Sync, Attachment Backfill & Scope Isolation**: Fixed Graph full-resync cursor clearing, attachment and inline `Content-ID` backfill on resync, missing `Bcc` on small MIME sends, cross-folder move recovery, and Graph-only OAuth scope isolation.
- **Rich-Mail Style Preservation, Tracker Stripping & Search Tokenization**: Preserved `<head><style>` sheets while blocking `<form>`/`srcset` tracker bypasses, stripped trackers from proxied image URLs, and kept regex backslashes and `#` tokens intact in search.
- **Detail Header Overlap, Delivery Header Spoofing & Edge Hardening**: Added `@container` rules to prevent detail header overlaps, enforced top-most delivery routing and CJK decoding, and fixed default quiet hours, SSO backup auth, and `:443` proxy pinning.

---

## [v1.3.18] - 2026-12-23

### 更新说明（简体中文）

#### 新增与改进
- **经典三栏常驻一键已读与手机网页顶栏收纳**：桌面端与手机窄屏三栏列表顶栏常驻当前范围一键已读按钮（支持全部、单邮箱、分类文件夹、未读、验证码、星标与搜索结果），手机窄屏顶栏将多选、`/tg` 切换、反馈、主题与语言收进 `⋯` 更多菜单，并将搜索框与邮件/联系人切换合并同行。
- **工作台首帧布局与滑块批量测量优化**：将工作台与会话列表挂载时的尺寸读取延后至 `ResizeObserver` 布局回调，合并同一帧内多个分段滑块的几何测量，并为多节点重页面启用合成器过渡降级与 `/tg` 普通会话行视口外跳过渲染。
- **移除 `/tg` 菜单重复项并精简文档标题**：移除 `/tg` 左上角菜单中重复的切换经典三栏入口，精简中英文 README 的各级标题与版本说明。

#### 问题修复
- **对齐 macOS 桌面端视图切换过渡并消除列表滚动闪烁**：放开 macOS 桌面端 `ViewTransition` 门控以对齐 `/` 与 `/tg` 双向切换动效，并修复邮件与联系人列表上下滚动时的边缘缩放及悬停闪烁。

### What's New (English)

#### Added & Changed
- **Persistent Mark-All-Read & Compact Mobile Header**: Kept scoped mark-all-read visible in desktop and mobile classic headers, tucked secondary mobile actions into a `⋯` menu, and combined mobile search with the mail/contact switch.
- **Initial Layout Deferral & Batched Sliding-Pill Reads**: Deferred initial DOM size reads to `ResizeObserver`, batched sliding-pill geometry reads, and skipped offscreen standard `/tg` chat rows.
- **Cleaner `/tg` Menu & Streamlined README Headings**: Removed the duplicate classic-view switch item from the `/tg` menu and shortened headings and edition notes across the bilingual READMEs.

#### Fixed
- **macOS Desktop View Transitions & Scroll Edge Stability**: Enabled `ViewTransition` directional switches between `/` and `/tg` on the macOS desktop app, and eliminated edge scaling and hover flicker when scrolling message and contact lists.

---

## [v1.3.17] - 2026-12-20

### 更新说明（简体中文）

#### 新增与改进
- **全局交互动效、冷启动过渡与双向视图切换**：为模态框、抽屉、菜单与悬浮提示接入弹簧进退场动画及连续分段滑块；新增冷启动品牌舞台、跨工作台内存热快照以及 `/` 与 `/tg` 双向反向切换过渡。
- **TeleMail 验证码速递 Bot 独立置顶与列表混排**：`/tg` 支持将 `@otp_bot` 独立置顶到顶部托盘，取消置顶时按最新收码时间自动归入常规会话列表并支持各模式排序与键盘上下导航。
- **验证码提取扩展与隐私中继品牌解包**：新增对 GitHub 8 位启动码、双因素设置码及多语种分组验证码的识别，解包 iCloud 隐藏邮件地址与 DuckDuckGo 中继真实品牌，并补齐 Windows/Linux 守护模式系统通知与自动复制。

#### 问题修复
- **增强非标准 MIME 邮件解析与 SSE 重连状态同步**：修复无填充 Base64 尾块、含裸等号或超长单行的 Quoted-Printable 邮件截断丢失验证码的问题，并在 SSE 断线重连后自动刷新概览与列表状态。
- **修复桌面通知跳转、窗口顶栏拖拽与长邮件收起锚定**：保持点击系统通知时的当前视图偏好，修复 Windows 覆盖安装文件锁与 `attach` 模式版本提示；补齐空态和右侧抽屉顶栏拖拽热区、三栏单邮箱退出及长邮件收起视口锚定。

### What's New (English)

#### Added & Changed
- **Fluid UI Motion, Boot Stage & Bidirectional View Switch**: Added spring enter/exit transitions and sliding pill indicators across modals, drawers, menus, and toasts, plus a boot stage, warm snapshots, and directional transitions between `/` and `/tg`.
- **Independent Pinning & List Placement for `@otp_bot`**: Supported pinning or unpinning `@otp_bot` in `/tg` so it either stays in the pinned strip or sorts inline with regular chats by latest code time with keyboard navigation.
- **Broader OTP Extraction & Relay Brand Unwrapping**: Added extraction for GitHub launch codes, 2FA setup codes, and multilingual grouped codes, unwrapped iCloud Hide My Email and DuckDuckGo relay brands, and added Windows/Linux CLI notifications.

#### Fixed
- **Lenient MIME Decoding & SSE Reconnect State Sync**: Repaired unpadded Base64 blocks and bare-equals or ultra-long Quoted-Printable lines so trailing OTP codes are preserved, and refreshed inbox caches automatically after SSE reconnects.
- **Notification Routing, Topbar Dragging & Collapse Anchoring**: Preserved the active `/` or `/tg` view when clicking notifications, fixed Windows installer file locks, and restored topbar drag regions, All-Inbox exit, and long-mail collapse anchoring.

---

## [v1.3.16] - 2026-12-18

### 更新说明（简体中文）

#### 新增与改进
- **全视图批量多选、导出与桌面原生落盘**：`/` 与 `/tg` 支持批量多选（`Shift` 连选与 `Cmd/Ctrl+A` 全选），可执行已读/未读、星标、5 秒撤回删除、批量导出 `.eml` 与打包下载附件；桌面端批量保存附件支持选择本机目录落盘。
- **经典三栏浅色暖纸色调与平铺联系人视图**：经典三栏浅色模式启用暖纸色调（深色模式保持原有中性深灰），中栏顶栏整合紧凑搜索与邮件/联系人切换胶囊，联系人列表改为中栏平铺展示并联动右栏聚合往来流。
- **TeleMail 垃圾箱视图、精准一键已读与近 7 天往来节奏**：`/tg` 新增垃圾箱独立视图并支持按当前账号、自定义文件夹及筛选条件一键标为已读；右侧联系人详情面板新增近 7 天往来节奏条与附件分类多选下载。

#### 问题修复
- **修复 macOS 桌面端部分 HTTP 邮件外链图无法加载**：在 macOS 应用配置中仅针对 WebContent 放开 HTTP 图片加载，保留其余网络请求的默认 ATS 策略。
- **修复 TeleMail 翻阅历史邮件时画面跳动**：对离屏富文本邮件图片启用延迟加载，并在用户离开底部阅读历史消息时自动补偿滚动偏移，避免上方图片加载撑高导致阅读位置漂移。
- **修复经典三栏右栏顶栏拖窗热区与 `/tg` 悬浮顶栏居中**：收紧经典三栏右栏顶栏禁拖区域并在正文加载态保留拖窗热区，同时修正 `/tg` 52px 悬浮顶栏内元素下沉 4px 的对齐偏移。

### What's New (English)

#### Added & Changed
- **Batch Multi-Select, Export & Native Desktop Saving**: Added multi-select (`Shift` range and `Cmd/Ctrl+A`) in `/` and `/tg` for batch read/unread, star, 5-second undo delete, `.eml` ZIP export, and attachment downloads, with native folder saving on desktop.
- **Warm-Paper Light Palette & Flat Contact Directory**: Applied a warm-paper light palette to `/` while keeping neutral dark tones, combining search and a mail/contact switch pill in the middle top bar with right-pane threaded history.
- **TeleMail Spam View, Scoped Mark-All-Read & 7-Day Activity**: Added a Spam view and scoped mark-all-read across account, custom folder, and filter views in `/tg`, plus a 7-day contact activity strip and filterable batch attachment download in the right inspector.

#### Fixed
- **macOS Desktop HTTP Mail Image Loading**: Enabled `NSAllowsArbitraryLoadsInWebContent` in the macOS app bundle so HTTP remote images render inside mail bodies without relaxing general ATS rules.
- **TeleMail Scroll Drift While Reading Older Mail**: Deferred loading for offscreen rich-mail images and anchored non-sticky scroll positions so newly loaded images above the viewport do not shift the active reading view.
- **Classic Topbar Window Drag Region & `/tg` Floating Header Alignment**: Restored empty-space window dragging on classic detail and loading topbars, and fixed a 4px vertical downward offset inside the 52px `/tg` floating header.

---

## [v1.3.15] - 2026-12-16

### 更新说明（简体中文）

#### 新增与改进
- **经典三栏联系人分组、自定义目录与聚合线索视图**：经典三栏（`/`）新增按联系人分组与自定义目录标签、列表右键快捷菜单以及联系人聚合往来线索视图，并将回复入口收拢至顶栏。
- **macOS 窗口交通灯按布局自适应**：桌面端在切换 `/` 与 `/tg` 或切换经典布局风格（悬浮信纸 / 三岛）时自动同步 macOS 交通灯像素坐标。
- **侧栏融合刷新胶囊与邮箱切换条滚轮优化**：经典侧栏新增刷新状态胶囊；账号管理弹窗的已绑邮箱切换条支持鼠标滚轮直接横向滚动并自动定位当前选中邮箱。

#### 问题修复
- **修复气泡附件托盘宽度约束**：分离详情页与气泡托盘的图片/视频尺寸计算规则，避免竖图在气泡内被压窄或超宽图撑大容器。

### What's New (English)

#### Added & Changed
- **Classic Contact Grouping, Custom Folders & Threaded View**: Added contact grouping, custom folder tagging, context menus, and a threaded conversation view in `/` with reply actions consolidated into the top bar.
- **Layout-Aware macOS Traffic Lights**: Desktop window now syncs macOS traffic light coordinates when switching between `/` and `/tg` or toggling classic layout styles.
- **Sidebar Refresh Capsule & Account Switcher Wheel Scroll**: Added an animated refresh capsule to the classic sidebar and enabled horizontal mouse-wheel scrolling with active-item centering in the Account Modal switcher.

#### Fixed
- **Bubble Attachment Tray Sizing**: Separated width clamping for bubble trays from full-width detail panels so tall images do not collapse and wide media does not over-expand bubbles.

---

## [v1.3.14] - 2026-12-16

### 更新说明（简体中文）

#### 新增与改进
- **经典三栏布局风格与单账号统计**：经典三栏（`/`）新增可选布局风格，并在选中单个邮箱时按当前账号统计侧栏收件箱、未读、验证码、星标、已发送与垃圾箱角标。
- **可自定义空态氛围面板**：`/` 与 `/tg` 未选中邮件时的空态区域新增多种可切换风格，可在外观设置中调整或关闭。
- **优化更新蓝点检测频次与暂存重试**：收紧应用内版本更新蓝点的自动检查节奏，并改进更新包下载暂存失败后的重试机制。
- **更新中英文 README 排版与截图**：调整仓库首页布局、精简章节结构并刷新最新界面截图。

#### 问题修复
- **修复跨行前缀误拒并支持 Steam 5 位令牌**：避免跨行文本前缀导致正常验证码被误过滤，并补齐对 Steam 5 位字母令牌的提取支持。

### What's New (English)

#### Added & Changed
- **Classic Layout Styles & Per-Account Counts**: Added configurable layout styles for the classic 3-pane view (`/`) and scoped sidebar folder counts to the selected mailbox.
- **Customizable Empty-State Mood Panel**: Added selectable empty-state styles for `/` and `/tg` in Appearance settings.
- **Tighter Update Check Cadence & Stage Retry**: Refined automatic update badge check intervals and improved retry handling when staging update packages.
- **Refreshed Bilingual README & Screenshots**: Updated the repository hero layout, streamlined sections, and refreshed screenshots.

#### Fixed
- **Cross-Line OTP Prefix Rejection & Steam 5-Letter Tokens**: Prevented unrelated text on preceding lines from rejecting valid OTP codes, and added extraction support for 5-letter Steam Guard tokens.

---

## [v1.3.13] - 2026-12-12

### 更新说明（简体中文）

#### 新增与改进
- **补充旧版 Lite 迁移说明与同步流程**：在双语 README 中增加旧版 Lite 迁移与并存指南，修正发版构建顺序，并新增面向独立只收件仓库 `maillite-onlyin` 的自动同步流水线。

#### 问题修复
- **精简 `/tg` 顶栏菜单重复的邮箱入口**：移除右侧功能菜单中与「全部邮箱」下拉菜单重复的邮箱添加及详情入口，仅在尚未配置任何邮箱时保留添加入口兜底。

### What's New (English)

#### Added & Changed
- **Legacy Lite Migration Guide & Sync Automation**: Added migration and coexistence notes for legacy Lite users in the bilingual READMEs, fixed release frontend build ordering, and added CI auto-sync to the standalone `maillite-onlyin` repository.

#### Fixed
- **Deduplicated `/tg` Top Bar Mailbox Entries**: Removed duplicate mailbox add and detail items from the `/tg` app menu so account management stays in the All Mailboxes dropdown, keeping the add entry only when no accounts exist.

---

## [v1.3.12] - 2026-12-10

### 更新说明（简体中文）

#### 新增与改进
- **全局隐私屏蔽模式（截屏与录屏保护）**：支持在经典三栏（`/`）与 `/tg` 视图按 `Alt+P` 一键开启隐私屏蔽，按 `Alt+Shift+P` 在「全部内容」与「仅身份与验证码」两档范围间切换，覆盖邮箱账号、发件人、验证码、正文、附件预览与搜索结果，并支持跨标签页同步。
- **`/tg` 分栏接缝风格自动切换**：支持为 `/tg` 分栏接缝风格配置自动切换策略，可在外观设置或 `⌘K` 面板中调整手动与自动切换模式。
- **`/tg` 消息气泡最大高度与始终全文展开**：支持在外观设置中自定义消息气泡的折叠高度上限，或开启「始终展开全文」以关闭长消息自动折叠。

#### 问题修复
- **修复 `/tg` 纯文本长消息展开后收起按钮消失**：分离纯文本折叠裁切与高度测量层并保留滞回缓冲，避免展开长消息后无法收起。
- **修复 macOS 顶栏在侧栏收折时的右上角按钮跳动**：对齐左栏收起与展开过程中的顶部避让边距，消除右上角操作按钮的位移抖动。
- **修复 `/tg` 左栏收折时的滚筒导航抖动**：平滑左栏展开与收起过程中的纵向滚筒位移衔接，并避免右栏开合误触发左栏滚筒状态重置。
- **修复 `/tg` 切换会话后引用回复状态丢失**：在切换不同会话并切回原会话时保留底部待发送的引用回复上下文。
- **收敛输入框聚焦与媒体附件悬浮动效**：移除输入框聚焦上浮与媒体附件悬浮缩放位移，保留克制的高亮反馈。

### What's New (English)

#### Added & Changed
- **Global Privacy Masking for Screenshots & Recording**: Press `Alt+P` in `/` or `/tg` to toggle privacy masking and `Alt+Shift+P` to switch between full content and identity/OTP modes, synced across tabs.
- **Auto-Switch Modes for `/tg` Pane Seam Style**: Added configurable automatic switching options for the TeleMail pane seam style in Appearance settings and the `⌘K` command palette.
- **Custom Message Bubble Height & Always-Expand Toggle in `/tg`**: Customize the collapsed height limit for message bubbles or enable always-expand mode to display full message bodies without auto-collapsing.

#### Fixed
- **Missing Collapse Button on Expanded Plain-Text Mail**: Separated clipping and measurement layers with hysteresis buffering so expanded plain-text messages keep their collapse button.
- **macOS Top-Right Button Jump During Sidebar Collapse**: Aligned topbar inset transitions while collapsing or expanding the sidebar on macOS.
- **Vertical Dock Drum Jitter on Left Pane Toggle**: Smoothed dock drum transform handoff during left sidebar transitions and ignored right inspector toggles.
- **Persisted Quoted Reply Across Chat Switches**: Retained pending quoted-reply state in `/tg` when switching away and returning to a conversation.
- **Subtle Input Focus and Media Hover Feedback**: Removed focus lift and hover scale shifts on inputs and media attachments in favor of restrained highlight states.

---

## [v1.3.11] - 2026-12-10

### 更新说明（简体中文）

#### 新增与改进
- **`/tg` 置顶栏与侧栏收折联动优化**：置顶会话列表与底部头像坞随左栏收起、展开及拖拽调宽同步过渡，并修复置顶条目在头像坞激活状态下的拖拽衔接问题。
- **侧栏大列表渲染性能提升**：优化 200+ 会话行与 macOS WebView 下的侧栏重绘开销，修复生产构建 CSS 压缩导致部分毛玻璃模糊失效的问题。
- **切换会话去除深色骨架屏闪烁**：切换 `/tg` 会话时改为只读预取与 180ms 延迟轻加载提示，缓存命中时直接显示对话内容，消除打开会话瞬间的深色占位闪烁。

#### 问题修复
- **修复 `/tg` 展开右栏时中栏内容跳动**：展开或收起右侧联系人详情抽屉时保持中栏消息流视觉位置稳定，不再出现横向重排引起的滚动跳动。
- **修复 `/tg` 折叠富文本消息切换跳动**：为首屏折叠富文本邮件增加图片尺寸占位、首屏解码与折叠高度缓存，切换会话时不再因图片延迟撑开而跳动。
- **修复 `/tg` 左栏滑到顶部被拉回下方**：解除向上滚动到顶部时对当前选中会话的强制滚入，手动回顶浏览不再被拽回下方。
- **修复左侧联系人栏收折回弹**：消除左栏收起与展开结束阶段的过渡重播与微幅回弹。

### What's New (English)

#### Added & Changed
- **Synced Pinned Strip & Sidebar Collapse in `/tg`**: Synchronized pinned chat rows and the compact avatar dock with sidebar collapse, expand, and drag-resize gestures, keeping manually pinned rows aligned during morphing.
- **Faster Large-List Sidebar Rendering**: Reduced repaint cost across 200+ chat rows in macOS WebView and fixed a production CSS minification issue that dropped backdrop-filter blur rules.
- **No Dark Skeleton Flash on Chat Switch**: Replaced the instant dark skeleton placeholders when switching `/tg` chats with read-only hover/pointer prefetching and a 180ms delayed light loader.

#### Fixed
- **Stable Center Stream When Toggling Inspector**: Opening or closing the right contact inspector in `/tg` now preserves the message stream scroll position without layout jumps.
- **Stable Collapsed Rich Mail Bodies on Switch**: Added image aspect reservation, eager above-fold decoding, and collapsed height caching so rich HTML messages no longer jump after switching chats.
- **No Scroll-Back When Scrolling Chat List to Top**: Stopped forcing the active chat row back into view when scrolling up to the top of the `/tg` chat list.
- **Eliminated Sidebar Collapse Rebound**: Removed the end-of-transition replay and rebound when collapsing or expanding the contact sidebar.

---

## [v1.3.10] - 2026-12-10

### 更新说明（简体中文）

#### 新增与改进
- **邮箱与 `/tg` 分组口令加密备份与恢复**：支持一键导出包含账号配置、授权码、Outlook OAuth2 刷新令牌、自定义服务器/代理及 `/tg` 分组的加密备份包（受本机回环或访问口令/2FA 二次鉴权保护），导入时支持同名邮箱跳过或覆盖更新。
- **分栏宽度拖拽缩放与侧栏单轨连续收折**：`/` 经典三栏与 `/tg` 视图均支持拖拽分栏边界自由调整宽度（双击恢复默认宽度，窗口缩放时按视口预算自动夹紧）；重构左栏收起与展开为单轨原位过渡，消除头像错位重影与重排卡顿。
- **`/tg` 置顶会话零跳移滚动切换**：重构左栏置顶会话列表与悬浮胶囊头像栏的滚动联动机制，列表上下滑动切换紧凑形态时保持内容坐标稳定，消除高度突变引发的列表跳移。
- **同名邮箱紧凑标签补齐域名消歧**：当多个收件邮箱的 `@` 前用户名相同时，列表行、气泡流与底部回复路由胶囊中的紧凑邮箱标签自动附带精简域名后缀以便区分。

#### 问题修复
- **英文界面经典三栏顶栏按钮排布修复**：微调英文界面左栏顶部操作胶囊的内边距与间距，修复默认栏宽下 `Write` 按钮与 `Feedback`、`TG` 并排时文字发生截断折叠的问题。

### What's New (English)

#### Added & Changed
- **Encrypted Mailbox & `/tg` Folder Backup**: Export password-encrypted backups of accounts, credentials, Outlook OAuth2 tokens, proxies, and `/tg` folders (guarded by loopback or 2FA re-auth), with skip or overwrite modes on import.
- **Draggable Pane Resizing & Single-Track Collapse**: Drag pane dividers in `/` and `/tg` to resize widths (double-click to reset), and unified sidebar collapse/expand into a single-track transition without duplicate avatar ghosts.
- **Zero-Jump Pinned Dock Scroll Transition in `/tg`**: Reworked scroll handoff between pinned chat rows and the compact avatar capsule so scrolling down or returning to the top keeps list positions stable without height jumps.
- **Domain Disambiguation for Duplicate Usernames**: Automatically append compact domain suffixes to mailbox badges across rows, headers, and reply routing pills when multiple accounts share the same username.

#### Fixed
- **English Classic Sidebar Action Pill Spacing**: Tuned top action button padding in the `/` 3-pane English UI so the `Write` label no longer clips next to `Feedback` and `TG` at default sidebar widths.

---

## [v1.3.9] - 2026-12-10

### 更新说明（简体中文）

#### 新增与改进
- **自定义背景壁纸与半透明层次**：支持在外观设置与 `⌘K` 命令面板中选择内置预设壁纸或上传本地图片，可分别调节背景模糊度、侧栏面板与阅读区半透明度，并随浅色/深色模式自动适配遮罩对比度。
- **`/tg` 分栏接缝风格切换与全高对称右栏**：支持在顶栏快捷开关或 `⌘K` 面板中切换分栏接缝风格；右侧详情抽屉改为与左栏等高对称的悬浮面板（展开时顶栏工具与横条自动左移避让，右上角开关保持原位连点开合），左栏邮箱切换升级为双层光学过渡胶囊。
- **侧栏纵向滚筒导航与置顶区下滑自动缩略**：经典三栏侧边栏新增支持滚轮与惯性阻尼的纵向滚筒切换动效；`/tg` 置顶会话固定吸顶展示、超出数量自动折叠，并在向下滚动列表时自动缩略为紧凑圆圈头像坞。
- **主仓库发布精简为纯 Full 完整版**：只收信 Lite 版本已独立拆分至 `maillite-onlyin` 仓库，本仓库 GitHub Releases、Docker 镜像与 Homebrew Formula 统一精简为 Full 完整版安装包，并加固自更新包名匹配校验。

#### 问题修复
- **Outlook OAuth2 与全球邮箱服务商连接加固**：补齐常见邮箱服务商 IMAP/SMTP 主机推断、端口回退与错误分类诊断，修复 Outlook OAuth2 令牌刷新及多账号接入时的连接失败问题。
- **`/tg` 默认隔离非验证码垃圾邮件**：默认对话列表、文件夹计数与消息流自动过滤垃圾箱中的普通垃圾邮件，仅对含有效验证码的邮件保留跨箱提醒并标注垃圾箱来源角标。
- **置顶区局部滚动裁剪、底部悬浮栏留白与同步圆环修复**：修复安全区样式覆盖导致的底部悬浮输入栏贴底、点击第 2 个起置顶会话触发的外层舞台裁剪，优化置顶区与主列表滚轮交接羽化及左上角同步圆环收尾相位对齐。

### What's New (English)

#### Added & Changed
- **Custom Wallpaper Stage & Translucent Hierarchy**: Choose built-in presets or local images in Appearance settings and `⌘K`, with separate blur, panel, and reading-pane translucency sliders plus automatic light/dark scrim contrast.
- **`/tg` Pane Seam Switcher & Full-Height Symmetric Inspector**: Switch pane seam styles from the quick switcher or `⌘K`, align the right contact/bot inspector to match the left sidebar height with in-place toggle handoff, and switch mailboxes via an optical capsule.
- **Vertical Dock Drum Physics & Auto-Compacting Pinned Dock**: Added inertial drum scrolling to the 3-pane sidebar, pinned `/tg` top chat rows with auto-folding on overflow, and auto-compacted them into an avatar strip while scrolling down.
- **Streamlined Full-Only Repository Releases**: Split the read-only Lite edition into the standalone `maillite-onlyin` repository so this repository publishes clean Full-only CLI, Desktop, Docker, and Homebrew releases with hardened asset matching.

#### Fixed
- **Outlook OAuth2 & Global Mailbox Provider Connectivity**: Improved IMAP/SMTP host inference, fallback probing, and error diagnostics across global providers, resolving Outlook OAuth2 token refresh and connection issues.
- **Non-OTP Spam Isolation in `/tg` Views**: Filtered non-OTP spam messages out of default `/tg` thread lists, folder counts, and bubble streams while keeping OTP fallback delivery with explicit spam-folder badges.
- **Pinned Scroll Clipping, Floating Island Spacing & Orbit Settle**: Fixed safe-area CSS overriding bottom reply-island spacing, isolated pinned-row scrolling to prevent clipping on 2nd+ items, and aligned top-left sync orbit settle phases.

---

## [v1.3.8] - 2026-12-09

### 更新说明（简体中文）

#### 新增与改进
- **`/tg` 置顶会话浅灰底色区分**：置顶联系人对话在浅色与深色模式下均采用满宽淡灰底色与底部分隔线，与普通对话及蓝色选中态清晰区分。
- **置顶头像栏原位切换与新验证码胶囊**：顶部快捷头像栏默认折叠并在展开时与列表置顶行原位过渡切换；收起态下收到新验证码或存在 15 分钟内未读验证码时，右上角胶囊自动展开支持一键复制。
- **`/tg` 顶栏控制条整合与计数同步圆环**：左栏顶部整合在线状态与邮箱数量徽章（点击触发同步并展示环形进度动效），将邮箱筛选收纳至「全部邮箱」下拉菜单，并移除外观设置中已整合至顶栏与 `⌘K` 面板的重复项。
- **`/tg` 底部悬浮毛玻璃输入栏**：底部回复栏与机器人指令栏改为离底悬浮毛玻璃卡片样式，消息流与右下角回到底部按钮随输入栏高度动态留白避让。

### What's New (English)

#### Added & Changed
- **Tinted Pinned Conversation Rows in `/tg`**: Added a subtle full-width gray background tint and divider for pinned chats in both light and dark modes to distinguish them from unpinned and selected rows.
- **In-Place Pinned Strip Morph & Live OTP Pill**: Defaulted the top avatar strip to collapsed with in-place transitions against pinned list rows, and expanded the top-right toggle into a one-click OTP copy pill when fresh codes arrive.
- **Unified `/tg` Top Bar & Orbit Sync Badge**: Merged live status and mailbox count into a clickable orbit sync badge, moved mailbox filtering into a compact dropdown picker, and removed duplicate appearance toggles already available in menus and `⌘K`.
- **Floating Frosted Reply Island in `/tg`**: Restyled the bottom reply dock and bot composer as floating frosted-glass cards, dynamically adjusting stream bottom padding and scroll-to-bottom buttons as the dock resizes.

---

## [v1.3.7] - 2026-12-09

### 更新说明（简体中文）

#### 新增与改进
- **附件缩略图高度自定义**：支持在外观设置、阅读与对话流 `⋯` 菜单及 `⌘K` 命令面板中将图片与视频缩略图在「小（48px）/ 中（78px）/ 大（128px）」预设与 `40–200px` 自由调节间实时切换，覆盖 `/` 与 `/tg` 全视图。
- **`/tg` 顶部快捷聚合栏可折叠**：为验证码、官方反馈与置顶联系人快捷栏新增折叠/展开按钮及 `⌘K` 快捷切换，收起状态本地持久化并在归档、搜索或空态时自动隐藏控件。

#### 问题修复
- **暗黑模式邮件信纸背景与品牌字标显示修复**：自动剥离邮件中的浅色三段式信纸切图与平铺白底背景并折叠底部空装饰条高度，优化品牌标志滤镜以提亮深灰文字标并保留彩色徽标原色，同时修复 CSS 声明拆分截断 `data:` 图片与属性分号的问题。
- **灯箱小图自动放大与缩放旋转**：打开小尺寸图片附件或草图时按视口自动适度放大（最高 4.5x），并在灯箱内提供滚轮/按键缩放、拖拽平移、90° 旋转与一键复位操作。

### What's New (English)

#### Added & Changed
- **Customizable Attachment Thumbnail Height**: Added Small (48px), Standard (78px), and Large (128px) presets plus a 40–200px slider in Appearance settings, overflow menus, and `⌘K` across `/` and `/tg`.
- **Collapsible `/tg` Top Quick-Access Strip**: Added a collapse toggle and `⌘K` action for the OTP, Feedback, and pinned contacts strip with persisted state and automatic hiding during search or archive views.

#### Fixed
- **Dark Mode Paper Slice Backgrounds & Gray Wordmarks**: Stripped light frame/tile background slices and empty bottom cap spacers in dark mode, tuned logo lifting to brighten gray wordmarks while preserving brand colors, and fixed CSS splitting on data URIs.
- **Lightbox Small-Image Upscaling & Zoom Controls**: Automatically upscaled small images up to 4.5x to fit the viewport and added zoom, drag-to-pan, 90-degree rotation, and reset controls in the attachment lightbox.

---

## [v1.3.6] - 2026-12-09

### 更新说明（简体中文）

#### 新增与改进
- **更新提醒蓝点与弹窗精简**：检测到新版本或后台预下载就绪时，在侧边栏、设置入口、菜单与命令面板显示蓝点提醒；移除版本回退与指定旧版安装，更新面板统一为向前升级至最新正式版。
- **`/tg` 气泡内嵌回信引用条与点击定位**：收发气泡与卡片顶部内嵌展示所回复原邮件的发件人、摘要与媒体缩略图，左键点击可定位并高亮原邮件（支持跨分页回补），右键菜单增加「定位到原邮件」。
- **气泡下方外置附件托盘与圆角文件药丸**：将 `/tg` 图片/视频与文件附件外置在正文气泡正下方，非媒体附件统一为带语义图标的单行圆角药丸，长消息折叠控件改为底部居中圆形箭头按钮。

#### 问题修复
- **邮件收发路由显示统一修正**：区分发件与收件邮件头信息，发件原信窗与详情栏清晰标注「发件号 / 收件人」，收件转发别名改用括号说明替代易混淆箭头，并去除同名发件人重复邮箱显示。
- **`/tg` 回复栏窄屏路由折叠防遮挡**：将底部回复栏的发件号、收件人与反馈版本选择收敛至紧凑路由胶囊弹出面板，修复多账号或频道视图下挤压遮挡主题输入框的问题。

### What's New (English)

#### Added & Changed
- **Update Blue-Dot Indicator & Simpler Update Modal**: Added subtle blue-dot indicators across menus, settings, and command palettes when an update is available or staged; removed version rollback so in-app updates focus on upgrading forward.
- **In-Bubble Reply Quotes & Jump Highlight in `/tg`**: Embedded clickable reply quote strips (sender, snippet, and media thumbnail) at the top of reply bubbles and cards with smooth scroll and highlight (including cross-page jumps), plus a context-menu jump action.
- **Below-Bubble Attachment Tray & Pill File Chips**: Moved `/tg` media and file trays directly below message bubbles, styled non-media files as single-line rounded pills with semantic file icons, and switched long-message toggles to a centered circular button.

#### Fixed
- **Clearer Outbound & Inbound Route Headers**: Distinguished outbound and inbound mail headers across modals, details, and tooltips, replacing ambiguous arrows on forwarded aliases with clear notes and removing duplicate `email <email>` labels.
- **Compact Reply Dock Routing Popover**: Collapsed sender, recipient, and feedback version controls in the `/tg` reply dock into a compact popover pill so narrow panes no longer clip the subject input.

---

## [v1.3.5] - 2026-12-09

### 更新说明（简体中文）

#### 新增与改进
- **多下载源软件更新面板与自动预下载（Full 版）**：重构软件更新弹窗，支持在 GitHub 官方源、内置加速镜像与自定义 HTTPS 源间切换并配置定时后台预下载；支持选择最新或历史正式版直接安装。
- **桌面端应用内升级与跨平台重启**：Full 版桌面客户端新增应用内一键升级，按平台处理 macOS `.app` 替换与签名校验、Windows 安装器或便携版替换及 Linux 便携版重启，启动时自动应用已就绪更新包。
- **回复主题默认留空与自动补全 `Re:`**：`/tg` 底部回复栏与写信回复弹窗默认不再将 `Re:` 预填入输入框，直接输入即可改写主题，留空提交时自动补全默认 `Re:` 主题并保留回复线索。

#### 问题修复
- **邮箱频道视图恢复「另起新话题邮件」按钮**：修复 `/tg` 邮箱频道视图下底部新话题按钮缺失的问题，现可在联系人与频道视图间一致切换新话题模式。
- **更新供应链校验与 Lite 隔离加固**：第三方镜像下载优先向 GitHub 官方源交叉拉取 `SHA256SUMS` 校验，拦截异常版本标签、私网 SSRF 与非官方外链；Lite 版编译期剥离第三方代理源，仅通过浏览器直连官方源检查。

### What's New (English)

#### Added & Changed
- **Multi-Source Update Modal & Background Staging (Full)**: Rebuilt the update dialog with switchable GitHub Official, built-in mirrors, and custom HTTPS sources, optional background staging, and switching across recent releases.
- **In-App Desktop Upgrades & Cross-Platform Relaunch**: Added one-click in-app updates for Full desktop builds with macOS `.app` replacement and signature checks, Windows installer/portable updates, Linux portable relaunch, and startup apply.
- **Blank Reply Subject with Auto `Re:` Fallback**: Left reply subject fields blank in the `/tg` reply dock and reply modal so typing overrides directly, while blank submits auto-fill the default `Re:` subject and keep thread links.

#### Fixed
- **Restored New-Topic Button in Channel Views**: Restored the bottom new-topic button in `/tg` mailbox channel views so starting or exiting a new topic works consistently across sender and channel views.
- **Update Supply-Chain & Lite Edition Hardening**: Cross-checked mirror downloads against official GitHub `SHA256SUMS` first, blocked unsafe tags and SSRF targets, and kept Lite binaries free of third-party mirror URLs.

---

## [v1.3.4] - 2026-12-09

### 更新说明（简体中文）

#### 新增与改进
- **全视图视频缩略图与灯箱播放**：`/` 与 `/tg` 支持 MP4 / WebM / MOV / OGG 附件首帧缩略图与灯箱内嵌播放，后端支持按需 Range 流式传输、目录边界校验与单附件 64 MB 体积护栏。
- **76px 紧凑迷你图、`图1 / 视频1` 角标与多附件灯箱**：将 `/tg` 气泡内图片与视频收紧为 76px 限高横排迷你条，全视图统一左下角 `图1 / 视频1` 独立编号，支持灯箱 `← / →` 翻页。
- **已添加邮箱详情卡片与多入口直达**：编辑弹窗顶部新增邮箱状态、认证、代理与同步详情总览卡片并开放全量切换；`/tg` 顶栏 `N 邮箱`、`/` 侧边栏与 `⌘K` 均可直接查看邮箱详情。
- **`/tg` 联系人备注别名与顶栏去重**：支持在右侧详情抽屉为发件人设置或清除备注别名（清除后恢复原始发件人姓名），当显示名与邮箱一致时自动隐藏顶栏重复副标题。

#### 问题修复
- **Outlook 零配置直登、自动入库与令牌自愈**：替换废弃的 Entra 引导链接，默认提供可切回自建应用的 Thunderbird 公共兼容配置；授权回调后自动落库、补换纯 IMAP 令牌并跳过网易 IMAP ID 探测。
- **繁体中文及日韩验证码提取与链接去误判**：补齐繁体中文（如微软一次性驗證碼）与日韩验证码及有效期识别，过滤 `go.microsoft.com/fwlink` 隐私链接误判，升级重启后自动回填存量邮件。
- **`/tg` 多账号漏斗筛选修复**：修复跨箱联系人在单账号视图下漏斗仅显示单账号、切回全部邮箱污染分布计数及跨账号切换飞行期消息串扰的问题。

### What's New (English)

#### Added & Changed
- **Inline Video Thumbnails & Lightbox Playback**: Added MP4 / WebM / MOV / OGG first-frame thumbnails and lightbox streaming across `/` and `/tg`, backed by HTTP Range streaming, directory boundary checks, and a 64 MB on-demand cap.
- **76px Compact Media Strip, Badges & Gallery Navigation**: Compacted `/tg` bubble images and videos into a 76px horizontal strip with `Img` / `Video` index badges across views and `← / →` lightbox gallery navigation.
- **Mailbox Detail Summary Card & Unified Entries**: Added a top runtime/connection summary card and full account switcher in `AccountModal`, with direct access from `/tg` topbar popovers, `/` sidebar cards, and `⌘K`.
- **`/tg` Contact Aliases & Header Deduplication**: Added editable per-sender aliases in the contact inspector (restoring the original sender name when cleared) and hid duplicate email subtitles in chat headers.

#### Fixed
- **Outlook Zero-Setup OAuth2, Auto-Save & Token Recovery**: Replaced the deprecated Entra link, defaulted to a Thunderbird compat profile (switchable to custom apps), auto-saved authorized accounts, refreshed IMAP tokens, and skipped NetEase IMAP ID.
- **Traditional Chinese & CJK OTP Extraction**: Added Traditional Chinese and CJK verification code and TTL rules, filtered `go.microsoft.com/fwlink` privacy links from verify actions, and backfilled existing mail on restart.
- **`/tg` Multi-Account Funnel Switcher**: Fixed cross-account threads showing only one account in scoped views, prevented stale breakdown cache writes on scope reset, and guarded SSE merges while switching scopes.

---

## [v1.3.3] - 2026-12-08

### 更新说明（简体中文）

#### 新增与改进
- **Outlook / Hotmail 原生 OAuth2（XOAUTH2）**：支持 Outlook / Hotmail 与 Microsoft 365 通过 PKCE 浏览器、设备码或 Refresh Token 接入并自动刷新加密令牌（Lite 版仅申请 IMAP 权限）。
- **`/tg` 气泡右键菜单与紧凑引用图片**：将消息气泡悬浮操作栏改为右键菜单（支持长按与卡片 `⋯` 打开），可复制选中文本、验证码、链接及完整转发原附件；引用回复条改用 36px 紧凑图片缩略图。
- **写信图片缩略图与视频粘贴（Full 版）**：写信窗口与 `/tg` 回复栏对图片附件展示带 `图 1 / 图 2` 编号的缩略图和高清灯箱预览；粘贴支持录屏视频及任意文件，单封上限 50 个附件、20 MB。
- **官方反馈 Bot 图标与版本选择器**：将官方反馈 Bot（`@feedback_bot`）头像统一为 MailLite 图标，并在写信与回复栏新增版本及运行端选择器，发送反馈时自动附带环境信息。

#### 问题修复
- **腾讯企业邮等改写 `Message-ID` 重复气泡修复**：兼容服务端为已发邮件 `Message-ID` 拼接前缀的回拉去重，启动时自动合并存量重复临时记录，并为发信按钮增加同步防连击锁。
- **桌面端弹窗拖拽不再误拖整个窗口**：收紧 Wails 桌面端可拖拽热区并为所有弹窗增加禁止拖拽保护，修复在弹窗内框选或拖动时误移动应用窗口的问题。
- **`/tg` 列表悬停残影与时间戳重叠修复**：将列表行切换为不透明纯 CSS 悬浮与覆盖按钮，修复 macOS WKWebView 悬停残影与右上角时间重叠问题。
- **Outlook 基本认证禁用识别与防误熔断**：准确区分微软停用基本认证与瞬时网络错误，避免后台同步死循环重试或误触发永久鉴权熔断。

### What's New (English)

#### Added & Changed
- **Native Outlook / Hotmail OAuth2 (XOAUTH2)**: Added browser PKCE, device code, and refresh-token sign-in with encrypted auto-refresh for Outlook, Hotmail, and Microsoft 365 (IMAP-only scope in Lite).
- **`/tg` Bubble Context Menu & Compact Quote Thumbnails**: Replaced hover action bars with a right-click / long-press menu supporting text selection copy, OTP/link copy, and full-attachment forwarding; reply quotes now show 36px image thumbnails.
- **Draft Image Thumbnails & Video Paste (Full)**: Displayed numbered (`Img 1`, `Img 2`) thumbnails and a lightbox preview for draft image attachments, and extended clipboard paste to videos and general files (up to 50 files / 20 MB per email).
- **Official Feedback Bot Logo & Version Picker**: Updated `@feedback_bot` to use the MailLite logo and added an optional version/platform picker in compose and `/tg` reply bars to attach runtime details automatically.

#### Fixed
- **Duplicate Outbound Bubbles on Rewritten `Message-ID`s**: Matched server-prefixed `Message-ID`s (such as Tencent Exmail) during `Sent` sync, deduplicated existing duplicates on startup, and guarded send buttons against double-clicks.
- **Desktop Window Drag Inside Modals**: Restricted Wails window drag regions and marked all modals `no-drag` so selecting text or dragging inside dialogs no longer moves the app window.
- **WKWebView Hover Ghosting & Timestamp Overlap**: Switched `/tg` chat rows to opaque CSS hover states and overlay action buttons to eliminate macOS WKWebView hover artifacts and timestamp overlap.
- **Outlook Basic Auth Detection & Transient Guard**: Separated permanent Basic Auth disablement from transient network errors to avoid retry loops and false permanent auth lockouts.

---

## [v1.3.2] - 2026-12-08

### 更新说明（简体中文）

#### 新增与改进
- **验证码 Bot 斜杠命令与鲜码栏**：`/tg` 置顶验证码 Bot 新增底部菜单、`/` 命令补全（`/newbot`、`/mybots`、`/fresh`、`/audit`、`/help`）、顶栏鲜码轮播条与外置复制按钮；Full 版外部 Telegram Bot 新增复制与刷新按钮。
- **子 Bot 令牌与零正文接口**：通过 `/newbot` 签发限定邮箱或域名白名单的 `mhb_*` 令牌，调用 `/api/bot/v1/*` 仅返回验证码、链接与有效期（不含主题与正文），支持 `?consume=1` 锁定。
- **`/tg` 邮件正文字号上调与单列自动折行**：将 `/tg` 气泡与卡片默认字号提升至 `15px`（原信纸张保持 `14px`）；外层定宽的单列 HTML 通知邮件在窄分屏下自动折行，多列宽表格保持等比微缩。

#### 问题修复
- **官方反馈 Bot 名称与标识统一**：修复用户首次向 `feedback@maillite.dev` 发信后会话退化显示为纯邮箱地址的问题，在 `/` 与 `/tg` 统一显示为「MailLite 官方反馈 Bot」（`@feedback_bot`）。
- **README 波浪号删除线渲染修复**：将文档正文中的半角波浪号数值区间替换为全角波浪线或连接号，修复 GitHub Markdown 误渲染跨句删除线的问题，并在 `make doc-check` 中加入检查规则。

### What's New (English)

#### Added & Changed
- **OTP Bot Slash Commands & Fresh Bar**: Added a command menu, `/` autocomplete (`/newbot`, `/mybots`, `/fresh`, `/audit`, `/help`), a pinned fresh-code bar, and copy buttons in `/tg`; external Telegram Bot alerts (Full) add copy and refresh buttons.
- **Scoped Sub-Bot Tokens (`mhb_*`) & Zero-Content API**: Issue mailbox- or domain-scoped `mhb_*` tokens via `/newbot` for `/api/bot/v1/{getMe,otp/wait,otp/list,getUpdates}`, returning only OTPs, URLs, and TTLs (no subjects or bodies) with `?consume=1` locking.
- **15px `/tg` Mail Font Size & Single-Column Reflow**: Raised default `/tg` bubble and card font size to `15px` (keeping Original Paper at `14px`), and reflowed fixed-width single-column HTML notification emails in narrow panes instead of shrinking via zoom.

#### Fixed
- **Unified Official Feedback Bot Identity**: Kept the `MailLite Feedback Bot` (`@feedback_bot`) display name and `BOT` badge consistent across `/` and `/tg` even when the thread starts with an outbound email to `feedback@maillite.dev`.
- **GitHub README Strikethrough Formatting**: Replaced bare ASCII tildes in prose numeric ranges so GitHub Flavored Markdown no longer renders accidental cross-sentence strikethroughs, and added a `make doc-check` lint rule.

---

## [v1.3.1] - 2026-12-08

### 更新说明（简体中文）

#### 新增与改进
- **列表触底分页与上滑加载更早邮件**：`/tg` 会话列表与 `/` 邮件列表支持触底自动加载下一页；`/tg` 对话流上滑到顶自动补拉历史邮件，并锁定当前视口位置防止画面跳动。
- **多轮连续回复、必填主题与官方邮件反馈（Full 版）**：发信与回复支持识别 `Reply-To` 并延续多轮 `References` 邮件线索；改为主题必填、正文可选，精简回复框冗余收件提示，并内置 `feedback@maillite.dev` 反馈直达入口。
- **图片附件内联缩略图**：`/tg` 消息流对 15 MB 以内的光栅图片附件直接显示缩略图（PDF 等文档保持文件卡片点击预览），并支持按安全文件后缀识别 `application/octet-stream` 图片与 PDF。
- **独立代理防直连回退与四段格式导入**：单账号启用自定义代理后，若代理未填或连接失败将直接阻断，不再回退本机直连；支持 `host:port:user:pass` 四段格式及 `邮箱----授权码----代理` 批量导入绑定。
- **三栏石墨灰深色主题与 macOS 顶栏整合**：将 `/` 三栏界面、弹窗与邮件渲染统一为 `/tg` 同款石墨灰深色配色；macOS 桌面端将窗口红绿灯按钮并入 `/` 与 `/tg` 顶栏，并统一应用与 PWA 为 MailLite 图标。
- **桌面端 `Attach` 模式内置前端与旧服务接管**：附着本机已有服务时直接加载桌面包内置的最新前端界面，并支持在桌面设置中一键停用旧版 CLI `LaunchAgent` 后台服务、改由桌面端接管。
- **Docker 挂载目录权限自动对齐**：容器启动时自动检测 `/data` 挂载目录的宿主机 `UID:GID` 并通过 `su-exec` 降权运行（也支持显式传入 `PUID` / `PGID`），简化 NAS 部署配置。

#### 问题修复
- **跨平台桌面原生通知与权限检测**：修复 Windows 11 通知缺失发件人与收件邮箱副标题的问题；适配新版 macOS 通知权限检测与一键跳转系统设置，并在三端桌面及 `Remote` 模式下开放通知与自动复制验证码开关。
- **写信草稿保留截图与附件（Full 版）**：关闭再重开写信弹窗或切换 `/tg` 会话时，除正文文字外同步保留已粘贴的截图与本地附件草稿。
- **小写字母数字验证码识别与防误判**：支持提取含小写字母与数字组合的验证码，并过滤用户名、计量单位等易误判词组。
- **`/tg` 滚动定位与分栏状态同步**：修复切入长会话未自动滚到底部、展开或收起正文后跳回最新消息、切换邮箱范围或分类时右栏未同步，以及顶栏常驻分拣蓝点的问题。
- **深色邮件灰黑字提亮与 Windows 注册表读代理**：提亮深色背景下的低对比度炭黑文字且保留彩色品牌元素；Windows 端改为直接读取系统注册表获取代理，消除后台命令闪出黑框的问题。
- **桌面打包配置与 IMAP 回退竞态修复**：补齐 Windows CI 的 NSIS 安装包构建与清单配置、修正 Linux GTK4 打包脚本，并修复 IMAP 协议解析回退时的并发竞态。

### What's New (English)

#### Added & Changed
- **Infinite Scroll & History Anchoring**: Added bottom pagination to the `/tg` chat list and `/` message list; scrolling to the top of a `/tg` chat loads older mail while keeping the current reading position steady.
- **Multi-Turn Replies & Direct Feedback (Full)**: Preserved `Reply-To` routing and multi-turn `References` headers, required a subject line on send (body optional), and added direct email feedback (`feedback@maillite.dev`).
- **Inline Image Attachment Thumbnails**: Rendered raster image attachments up to 15 MB directly inside `/tg` messages while keeping PDFs as clickable file cards, with extension-based MIME detection for `application/octet-stream` attachments.
- **Fail-Closed Custom Proxy & 4-Segment Import**: Blocked direct-connection fallback when an account's custom proxy is missing or unreachable; added `host:port:user:pass` parsing and `email----password----proxy` bulk import binding.
- **Unified Graphite Dark Theme & macOS Titlebar**: Matched `/` 3-pane views, modals, and dark-mode mail rendering to the `/tg` graphite palette, integrated macOS window controls into `/` and `/tg` topbars, and unified app/PWA icons under MailLite branding.
- **Bundled UI & Service Takeover in `Attach` Mode**: Served the desktop app's embedded frontend when attached to a local daemon, and added one-click takeover in Desktop Settings to unload legacy CLI `LaunchAgent` services.
- **Docker Volume Ownership Alignment**: Matched the host `/data` bind-mount `UID:GID` on container startup and dropped root privileges via `su-exec` (with optional `PUID` / `PGID` overrides) for NAS deployments.

#### Fixed
- **Desktop Notifications & Permission Checks**: Restored sender/recipient subtitles in Windows 11 toasts, added macOS permission checks with a System Settings shortcut, and unlocked notification toggles across all desktop modes.
- **Draft Persistence for Screenshots & Attachments (Full)**: Preserved pasted screenshots and local file attachments alongside draft text when reopening the compose modal or switching `/tg` threads.
- **Lowercase Alphanumeric OTPs & False-Positive Guards**: Extracted mixed lowercase-alphanumeric verification codes while filtering out usernames and measurement units.
- **`/tg` Scroll Anchoring & Right-Pane Sync**: Fixed bottom scrolling when opening long chats, anchored scroll position when expanding or collapsing mail bodies, synced the right pane across mailbox/category filters, and removed the persistent triage dot.
- **Dark-Mode Charcoal Text & Windows Registry Proxy**: Lifted low-contrast charcoal text on dark mail backgrounds without washing out brand colors, and read Windows system proxy settings via the native registry API to avoid console flashes.
- **Desktop Packaging & IMAP Fallback Race**: Fixed Windows NSIS installer/manifest builds and Linux GTK4 packaging in CI, and resolved a concurrency race during IMAP wire-parser fallback.

---

## [v1.3.0] - 2026-12-07

### 更新说明（简体中文）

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

### What's New (English)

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

### 更新说明（简体中文）

#### 问题修复
- **QQ / Foxmail 发信后反复断连（[#1](https://github.com/jzPPP3333/MailLite/issues/1)）**：修复腾讯 `XMIMAP4Server` 发信后返回括号前带空格的 `FETCH` 响应（`* 1 FETCH (UID 100 )`）导致循环重连的问题，不改动邮件原始载荷。
- **空 `UIDNEXT` 轮询收敛与企业邮预设**：非 IDLE 模式下若跨文件夹发信引起 `UIDNEXT` 增长但收件箱无新信，核实 2 次后恢复静默等待；补充 `@exmail.qq.com` 与 `@qiye.aliyun.com` 自动识别。

### What's New (English)

#### Fixed
- **QQ / Foxmail `IMAP FETCH` Reconnect Loop ([#1](https://github.com/jzPPP3333/MailLite/issues/1))**: Fixed a disconnect loop on Tencent `XMIMAP4Server` after sending mail, caused by non-standard trailing spaces before closing parentheses (`* 1 FETCH (UID 100 )\r\n`), without altering message literals.
- **Empty `UIDNEXT` Poll Convergence & Enterprise Presets**: Stopped repeated 5-second `UID FETCH` polls after two empty checks when cross-folder SMTP saves advance `UIDNEXT`, and added server presets for `@exmail.qq.com` and `@qiye.aliyun.com`.

---

## [v1.2.2] - 2026-12-07

### 更新说明（简体中文）

#### 新增与改进
- **切换邮件防闪白**：优化三栏「富文本」与「原信排版」渲染管线，切换邮件时保留底色缓冲，消除白屏闪烁；改进深色模式下的邮件配色映射，保留原有的深色背景块和彩色按钮。
- **视图切换容错与静态资源缓存**：前端加载异常时展示可恢复提示卡而非空白页；后端为入口 HTML 设置 `no-cache`，为带哈希的 `/assets/*` 启用长效缓存，并对未登录的资源请求统一返回 `401`。

#### 问题修复
- **HTML 样式与图片属性过滤**：改进 `@import` 循环清理与 `srcset` / `image-set()` 白名单校验，防止通过拼接字符绕过外链拦截。
- **局域网管理鉴权与双版本数据目录兼容**：为修改设置与测试通知接口补上远程管理鉴权和代理 URL 格式检查；修复与 Full 版共用 `--data-dir` 时，已开启的 TOTP 配置导致 Lite 版无法登录的问题。
- **编辑防覆盖与连接超时保护**：修复编辑账号时后台推送刷掉未保存密码、发信较慢时切换会话冲掉草稿、中文输入法选词误触发快捷键，以及连接测试和按需下载附件缺少硬超时的问题。

### What's New (English)

#### Added & Changed
- **Flicker-Free Mail Switching**: Buffered `Rich` and `Original` HTML rendering so switching messages no longer flashes white, and replaced full-canvas `invert` dark mode with color remapping that keeps dark cards and button colors intact.
- **Asset Caching & Load Recovery**: Added chunk-reload recovery and a top-level error boundary on view switches; set `no-cache` on entry HTML, `immutable` on hashed `/assets/*`, and strict `401` on unauthenticated asset requests.

#### Fixed
- **CSS & Image Attribute Filtering**: Hardened iterative `@import` removal and `srcset` / `image-set()` URL checks against string-concatenation bypasses.
- **LAN Admin Auth & Shared TOTP Data Dir**: Added remote admin auth checks and URL validation to settings/notification endpoints, and allowed Lite Edition to open `--data-dir` folders where Full Edition had enabled TOTP without deleting stored 2FA keys.
- **Form Edits, IME & Connection Timeouts**: Stopped SSE account refresh events from clearing unsaved password inputs, isolated slow SMTP sends across thread switches, guarded macOS IME keystrokes, and added hard timeouts to connection tests and attachment downloads.

---

## [v1.2.1] - 2026-12-07

### 更新说明（简体中文）

#### 新增与改进
- **三栏视图接入 `⌘K` 命令面板**：在 `/` 三栏界面支持 `⌘K / Ctrl+K` 全文搜索（SQLite FTS5）、复制最新验证码与阅读偏好切换；切换设置标签页时保留已生成的临时令牌与配对二维码。
- **更多邮局预设与编码兼容**：补充 `yahoo.co.jp`、`188.com`、`vip.126.com` 及 Zoho 多区域预设（自动去 Yahoo 应用密码空格）；支持 `GB18030 / EUC-KR / TIS-620 / CP932` 解码与嵌套邮件提码。

#### 问题修复
- **历史邮件回填兼容性**：修复 QQ / 163 部分老邮件非标准嵌套结构导致同步中断、Zoho / Exchange / Yahoo 将 `UID` 放在正文之后导致漏收，以及代理半开连接卡死同步队列的问题。
- **反代扫码域名与鉴权兜底**：改进通过反向代理访问时手机扫码配对的域名取值顺序，为 `/api/events` 增加 `X-Accel-Buffering: no` 响应头，并在读取安全配置出错时默认拒绝放行。

### What's New (English)

#### Added & Changed
- **`⌘K` Palette in 3-Pane View**: Added `⌘K / Ctrl+K` FTS5 search, latest OTP copy, and reading toggles to `/`, and preserved temporary tokens/QR codes when switching Settings tabs.
- **Regional Presets & Legacy Charsets**: Added `yahoo.co.jp`, `188.com`, `vip.126.com`, and regional Zoho presets (stripping spaces in Yahoo app passwords), plus `GB18030 / EUC-KR / TIS-620 / CP932` decoding and nested `message/rfc822` OTP parsing.

#### Fixed
- **Historical Sync Compatibility**: Handled malformed `BODYSTRUCTURE` responses on old QQ/NetEase mail, trailing-`UID` responses on Zoho/Exchange/Yahoo, and stalled proxy connections during backfill.
- **Tunnel QR Pairing & Auth Fallback**: Fixed QR pairing host selection behind tunnels, added `X-Accel-Buffering: no` to SSE streams, and returned `503` fail-closed responses if auth settings fail to load.

---

## [v1.2.0] - 2026-12-07

### 更新说明（简体中文）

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

### What's New (English)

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

### 更新说明（简体中文）
- 网页界面支持中英文切换（`中文 ⇄ EN`）；新增校验 `SHA256SUMS.txt` 的安装脚本 `install.sh` 与 Homebrew Formulae（`maillite` / `maillite-lite`）。

### What's New (English)
- Added bilingual Web UI switching (`English ⇄ 中文`), `SHA256SUMS.txt`-verified `install.sh`, and Homebrew Formulae (`maillite` & `maillite-lite`).

---

## [v1.0.1] - 2026-12-06

### 更新说明（简体中文）
- Lite 纯收件版加入 `TeleMail (/tg)` 多邮箱对话视图并改进验证码提取规则；新增英文说明 `README.en.md`。

### What's New (English)
- Enabled `TeleMail (/tg)` chat view and improved OTP extraction rules in Lite Edition; added `README.en.md`.

---

## [v1.0.0] - 2026-12-06

### 更新说明（简体中文）
- 首次发布：提供编译期隔离的 `Lite` 只读版与 `Full` 完整版，包含三栏视图（`/`）、`TeleMail`（`/tg`）对话看信、国内外代理分流、HTML 隔离渲染、手机扫码 PWA 与长轮询接码 API。

### What's New (English)
- Initial release: Dual-edition single-binary builds (`Lite` read-only & `Full`), featuring 3-pane inbox (`/`), `TeleMail` (`/tg`) chat view, split-proxy routing, sandboxed HTML viewer, QR mobile PWA, and long-polling OTP API.
