# MailLite · 本地多邮箱实时对话看信与验证码聚合终端

<p align="left"><img src="web/public/icon.svg" width="72" height="72" alt="MailLite Logo" /></p>

<p align="left">
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows%20%7C%20Linux-6366f1?style=flat-square" alt="Desktop" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO" /></a>
</p>

<p align="left"><strong>零 AI 读信 · 零遥测外发 · 纯 Go 单文件（无 CGO）与原生三端桌面客户端 · TeleMail 对话聚合 · 扫码 PWA 与最小脱敏接码 Bot</strong></p>

<p align="left">
  <strong>简体中文</strong> | <a href="README.en.md">English</a> &nbsp;·&nbsp;
  <a href="#双版本选型">双版本选型</a> · <a href="#核心特性">核心特性</a> · <a href="#快速开始">快速开始</a> · <a href="#键盘流与快捷键">快捷键</a> · <a href="#自动化接码-api">接码 API</a> · <a href="#内置邮箱预设与分流">邮箱预设</a> · <a href="#命令行参数与环境变量">配置参考</a>
</p>

**MailLite** 是面向多邮箱日常收发、独立开发与自动化测试的本地实时邮件与验证码聚合终端，遵循**「极简 × 完备」**产品设计：核心服务端编译为约 **14~15 MB** 的零依赖单文件可执行程序（内嵌 React 前端与纯 Go SQLite WAL/FTS5 引擎），常驻数十个 IMAP 邮箱内存约 **30~50 MB**；同时提供 macOS / Windows / Linux **Wails v3 原生桌面客户端**（支持进程内单核、附着本机服务与远程反代三态热切换及托盘一键拷码），所有凭据与邮件数据全程加密保存在本地。

| 对齐式悬浮三岛工作台（`/`） | `TeleMail`（`/tg`）与最小脱敏接码审计 | Lite 只读 `TeleMail`（`/tg`） |
| :---: | :---: | :---: |
| ![对齐式悬浮三岛工作台](docs/screenshots/classic-workbench-v1.3.0.webp) | ![TeleMail 验证码速递与脱敏审计](docs/screenshots/telemail-otp-bot-v1.3.0.webp) | ![Lite 多邮箱 TeleMail](docs/screenshots/lite-telemail-v2.webp) |

---

## 双版本选型

每次发布通过 Go Build Tag `-tags lite` 与前端 Tree-Shaking 同步构建两个物理隔离版本（均提供**单文件 CLI/Docker** 与**原生桌面安装包**），完整架构对照见 [EDITIONS.md](EDITIONS.md)：

| 发行版本 | 定位与界面 | 核心能力 | 编译期裁剪边界 |
| --- | --- | --- | --- |
| **Lite 纯收件版** (`maillite-lite-*` / `MailLite-Lite-*`) | 只读多邮箱聚合与接码；含 `/` 三栏与 `/tg` 对话双视图，二进制仅连接你配置的 IMAP 邮局 | `IMAP IDLE` 秒级收信、三分划信箱（收件/已发/垃圾）、国内外代理分流、26+ 离线品牌头像、5 秒 `Undo` 恢复、图片/PDF 轻预览、`.eml` 导出、置顶验证码 Bot（`?redact=1` 脱敏接码与内存审计）、扫码 PWA | 编译期物理移除 SMTP 发信、在线翻译、iOS Bark、Telegram Bot 与后台自更新代码及路由 |
| **Full 完整版** (`maillite-full-*` / `MailLite-Full-*`) | 日常双向收发与移动通知；含 `/` 三栏与 `/tg` 双向对话视图 | Lite 全部能力 + `/` 与 `/tg` 统一 SMTP 写信/回复/全部回复/转发（含 `Cc/Bcc`、草稿防丢、粘贴截图与远端 `Sent` 同步）、中英自动识别互译、Bark/TG 推送、TOTP 2FA 与 `SHA256SUMS.txt` 验签自更新 | 无裁剪；自动预译默认关闭，支持总开关一键禁用在线翻译 |

自验 `Lite 纯收件版`（CLI 或桌面端二进制）零非 IMAP 外发模块残留：
```bash
strings ./maillite-lite-* | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 零外发模块残留"
```

---

## 核心特性

### 1. 极简 × 完备双工作台（`/` 悬浮三岛 & `/tg` TeleMail）
- **双工作台一键互切与离线品牌头像** — 同时提供可拖拽调宽的**等高悬浮三岛收件台**（`/`）与 ChatInbox 原生质感 **`TeleMail` 对话视图**（`/tg`），顶栏一键无损互切；支持按联系人跨邮箱聚合会话、单账号「全部 / 未读」切换与独立**「收件箱 / 已发送 / 垃圾邮件」**三分划隔离（验证码箱跨箱兜底防漏），内置 **26+ 主流互联网与邮局品牌纯离线矢量 SVG 头像**（零外部 Favicon / Gravatar / CDN 请求）。
- **渐进式披露与 36px 单行智能胶囊条** — 首屏顶栏仅保留最高频操作，将排版切换（富文本 / 原信 / 纯文本）、原色纸张、外链图策略与导出 `.eml` 原信统一收纳进 **`⋯` 更多菜单**与 **`⌘K` 命令面板**；添加邮箱首屏仅需填写「邮箱 + 授权码/密码」（主机端口、自定义 SMTP、代理与拉取深度默认折叠）；阅读页将验证码、认证动作与智能摘要浓缩为 **36px 单行胶囊条**（自动提取 HTML 主 CTA 按钮链接并为纯文本 URL 自动上链）。
- **统一收发防丢、5 秒撤销与原生轻预览** — Full 版在 `/` 三栏与 `/tg` 共享完整写信器（回复 / 全部回复 / 转发、按需展开 `Cc / Bcc` 并全链路物理剥离 `Bcc` 密送头、本地草稿自动恢复、`⌘V` 粘贴截图与拖拽附件）；双版本均内置 `People / Feeds` 智能分类、`@stripe.com` / `*.edu.cn` 通配自定义文件夹、一分钟快速分拣、删除邮件底部 **5 秒 `Undo` 数据库级无损恢复**，以及零第三方重依赖的**图片 / PDF 全屏原生轻预览**。

### 2. Wails v3 跨平台原生桌面客户端
- **三态连接内核热切换（失败自动回滚）** — 原生支持 macOS（Apple Silicon & Intel）、Windows 与 Linux：
  - **`Local` 进程内托管**：单应用内置完整 Go 邮箱引擎，双击即用，零外部守护进程；
  - **`Attach` 自动附着本机服务**：检测到本机已运行 CLI / `launchd` 常驻服务时自动共享附着，避免数据库锁冲突与重复系统通知；
  - **`Remote` 远程同源反代**：通过本地回环同源代理直连 NAS / Docker / 云端 MailLite 实例，彻底规避 WebView 跨域与 Cookie 限制。
- **低内存驻留、便携模式与原生交互** — 支持菜单栏托盘未读红点、托盘一键复制最新验证码、Dock 未读角标、可点击深链系统通知（直达目标邮件/气泡）、休眠唤醒 SSE 看门狗自愈，以及三种关闭窗口策略（隐藏秒开 / **销毁 WebView 仅留后台内核省内存挂机** / 直接退出）；Windows 便携包内置 `maillite.portable` 标记，所有配置与加密库保存在同目录 `./data/`，零写 C 盘。

### 3. 本地隐私与安全隔离
- **离线提码与验证码速递 Bot（`?redact=1` 最小脱敏 & 内存审计）** — 零大模型 SDK、零遥测外发；`/tg` 置顶「验证码速递 Bot」本地实时提取 4~8 位中英文验证码与确认链接，并提供**「接码连接与审计」（`Alt+I`）抽屉**：一键生成/轮换/吊销只读 `mht_*` 令牌、复制 `?redact=1` 零正文/零摘要接码命令，并查看最近 50 条仅驻留内存（重启即清）的调用审计流水，严守「默认绝不让 AI 读取私人邮件正文」红线。
- **零闪白 HTML 沙箱、日夜间自适应与反追踪** — 结合同步 Shadow DOM 直渲（`Rich`）、双缓冲无脚本 `iframe`（`Original`，严格 CSP）与相邻邮件 LRU 预取实现切信零闪白；动态评估邮件 `@media (prefers-color-scheme)` 跟随面板明暗主题（保留高饱和按钮对比度并为深色透明 Logo 自动衬底），默认拦截外链追踪像素、CSS `image-set`/`url()` 与远程字体。
- **敏感遮罩互译与凭据保险箱** — Full 版支持中英双向自动语种识别翻译（`zh-CN ⇄ en`），外发前先在本地将验证码、带参链接与长 Token 遮罩为 `[[MHS_0]]` 占位符（安全邮件自动跳过预译）；全站凭据经 `AES-256-GCM` 加密存储，内置 DNS Rebinding、同源 CSRF、签名外链跳转与 IP 失败冷却防护。

### 4. 智能分流、无损同步与多端联动
- **国内外邮局智能分流与协议自愈** — 海外邮局默认走 HTTP/SOCKS5 代理（支持本机常见代理端口一键探测测速），国内邮局强制 `DIRECT` 直连防异地风控（内置网易 RFC 2971 `IMAP ID` 握手与腾讯 `XMIMAP4Server` 非标协议流空格清洗自愈），并支持多失效邮箱引导式重新认证。
- **只读保未读、远端 `Sent` 同步与断点历史回填** — 收信全程使用 `BODY.PEEK[]` 保留原邮局未读状态，维持 `IMAP IDLE` 长连接与每 2 分钟 `Spam / Junk` 巡检；Full 版支持远端 IMAP `Sent` 自动拉取、发信后自动 `APPEND` 回写及 `Message-ID` 去重；支持按 8MB 动态窗口与 FIFO 并发门控由近及远断点回填全部历史邮件（实时验证码优先抢占）。
- **扫码免密 PWA 与移动推送** — 通过 120 秒单次有效 SVG 二维码换取 30 天 `HMAC-SHA256` 手机会话（不含明文口令，支持全局吊销），适配移动端 `100dvh` 安全区与边缘右滑返回；Full 版支持 iOS Bark 锁屏自动拷码与外部 Telegram Bot（`/otp`、`/latest`、`/status`）。

---

## 快速开始

### 1. 原生桌面客户端（GUI）

前往 [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest) 按平台下载 `Full` 或 `Lite` 桌面发行包：

| 操作系统 | 发行包格式 | 安装与运行说明 |
| --- | --- | --- |
| **macOS**（11.0+） | `MailLite-*-macos-arm64.dmg`（Apple Silicon）<br/>`MailLite-*-macos-x64.dmg`（Intel） | 拖入 `Applications` 即可；首次打开若提示无法验证开发者，终端执行 `xattr -cr "/Applications/MailLite.app"`（Lite 版为 `MailLite Lite.app`） |
| **Windows**（10/11 x64） | `MailLite-*-windows-x64-setup.exe`（NSIS 安装版）<br/>`MailLite-*-windows-x64-portable.zip`（绿色便携版） | 安装版支持自定义路径（不强制装 C 盘）；便携版内置 `maillite.portable`，解压至任意目录或 U 盘即用 |
| **Linux**（x86_64） | `MailLite-*-linux-amd64.deb`（Debian / Ubuntu）<br/>`MailLite-*-linux-amd64-portable.tar.gz`（便携版） | Ubuntu 24.04+ 执行 `sudo apt install ./MailLite-*.deb` 自动拉齐 GTK4 / WebKitGTK 6.0 依赖 |

### 2. 单文件 CLI / 常驻后台服务

```bash
# 验签脚本一键安装（macOS / Linux，自动识别 arm64/amd64 并核验官方 SHA256SUMS.txt）
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --lite
maillite serve --open          # 启动 Full 完整版并打开浏览器
maillite-lite serve --open     # 启动 Lite 纯收件版并打开浏览器

# Homebrew（macOS & Linuxbrew）
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite          # 只读版: brew install maillite-lite
brew services start maillite
```

或从 [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest) 手动下载预编译单文件包（Windows / macOS / Linux）：
```bash
tar -xzf maillite-full-v1.3.0-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # 默认绑定 0.0.0.0:18888（回环守卫保护），访问 http://127.0.0.1:18888
./maillite-full-darwin-arm64 service install     # 注册 macOS LaunchAgent 常驻服务：install | status | uninstall
./maillite-full-darwin-arm64 update --check      # 省略 --check 即校验 SHA256SUMS.txt 原位自更新（Web 顶栏亦支持）
```

### 3. Docker / Compose 与反代部署（`amd64` + `arm64`）

```bash
# GHCR 官方多架构镜像（Lite 纯收件版将 :latest 换为 :lite）
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=Asia/Shanghai -e MAILBOX_ACCESS_PIN="你的口令" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# Docker Compose 部署 Full 完整版 / Lite 纯收件版（访问 :18888 或 :18888/tg）
MAILBOX_ACCESS_PIN="你的口令" docker compose up -d
MAILBOX_ACCESS_PIN="你的口令" docker compose -f docker-compose.lite.yml up -d
```

> **Cloudflare Tunnel (`cloudflared`) / Nginx / Caddy 反代安全要点**：
> 1. 仅绑定回环并启用强鉴权（Docker `-p 127.0.0.1:18888:18888`，二进制 `--host 127.0.0.1 --require-auth` 配合 `MAILBOX_ACCESS_PIN`）；Full 版推荐开启 **TOTP 2FA**：
>    ```bash
>    MAILBOX_ACCESS_PIN="强口令" maillite serve --host 127.0.0.1 --port 18888 --require-auth
>    cloudflared tunnel --url http://127.0.0.1:18888
>    ```
> 2. 自动识别可信反代 `CF-Connecting-IP`、`X-Forwarded-For`、`X-Real-IP` 与 `Cf-Visitor`（HTTPS 自动附加 `Secure` Cookie）并校验 Cloudflare 边缘网段：输错 5 次仅封禁攻击者公网 IP 10 分钟而不锁死隧道容器，带转发头的请求严禁免密回环穿透。
> 3. `/api/events` 内置 20 秒心跳与 `X-Accel-Buffering: no`、`Cache-Control: no-cache, no-transform` 防反代缓冲头；若在 Tunnel 外套用 **Cloudflare Access**，请将 `/manifest.webmanifest`、`/tg-manifest.webmanifest` 及 `/icon*`、`/tg-icon*` 设为 `Bypass`，确保 iOS Safari「添加到主屏幕」正常拉取 PWA 清单。

### 4. 从源码构建（Node.js 20+ 与 Go 1.26+）

```bash
# CLI / 服务端（100% 纯 Go，CGO_ENABLED=0）
make build-both         # 同时构建 bin/mailbox-hub-lite 与 bin/mailbox-hub
make run                # 构建并运行 Full 完整版（Lite 版: make run-lite）
make test               # 运行 Full + Lite 双版本 -race 竞态测试
make release-all        # 交叉编译全平台 10 个单文件发行二进制至 dist/

# Wails v3 原生桌面客户端（独立 desktop/ 子模块）
make desktop-dmg-both   # macOS 构建 Full + Lite .app 与 .dmg 安装包（测试: make desktop-test）
./scripts/package-desktop-windows.ps1 -Edition full   # Windows 构建 NSIS 安装包 + 便携 .zip
./scripts/package-desktop-linux.sh full               # Linux 构建 .deb 安装包 + 便携 .tar.gz
```

---

## 键盘流与快捷键

经典三栏（`/`）与 `TeleMail`（`/tg`）共享统一的全键盘操作体系（输入框聚焦或中文输入法组词态下自动避让）：

| 快捷键 | 适用视图 | 功能说明 |
| --- | --- | --- |
| `⌘K` / `Ctrl + K` | `/` & `/tg` | 打开聚光灯命令面板（SQLite FTS5 全文检索、一键拷码、切换默认排版与外链图策略） |
| `J` / `K`（或 `Alt + ↓ / ↑`） | `/` & `/tg` | 快速切换下一封 / 上一封邮件或会话 |
| `C` | `/` & `/tg` *(Full)* | 新建写信窗口 |
| `R` / `A` / `F` | `/` *(Full)* | 对当前邮件执行 回复 / 全部回复 / 转发 |
| `S` / `U` | `/` | 切换当前邮件 星标 / 已读与未读状态 |
| `#` | `/` | 删除当前邮件（底部弹出 5 秒 `Undo` 无损恢复胶囊） |
| `Alt + I` | `/tg` | 展开/收起右侧联系人历史验证码附件抽屉（在验证码 Bot 中打开接码审计抽屉） |
| `Alt + B` | `/tg` | 折叠/展开左侧会话边栏，进入沉浸式宽屏阅读 |

---

## 自动化接码 API

在 `/tg` 置顶**「验证码速递 Bot」**底栏点击 **`接码连接与审计`（`Alt+I`）** 打开右侧抽屉（或在「设置 → 安全与 API」）即可一键生成、轮换或立即吊销只读 `mht_*` 令牌，支持 `Authorization: Bearer mht_xxx`、`X-API-Token: mht_xxx` 或 `?token=mht_xxx` 鉴权，并可实时审计最近 50 条仅驻留内存（重启即清空）的调用记录（命中状态、`Redacted` 脱敏标记、收发过滤条件与调用方 IP）。新信入库时由内存事件总线 `0ms` 即时唤醒返回。

### 1. 阻塞等待最新验证码或确认链接：`GET /api/v1/otp/latest`

```bash
# 直连单邮箱（推荐附加 redact=1 最小脱敏）：最多挂起 25 秒等待 id > 120 的 GitHub 新验证码
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s&redact=1"

# Catch-All 泛域名 / +别名并发接码：*@catchall.dev 转发至主邮箱，按子地址精准隔离取码
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s&redact=1"
```

| 查询参数 | 说明 |
| --- | --- |
| `to`（或 `email`） | 收件地址精确过滤，支持 Catch-All 子地址与 `+` 别名边界隔离（回退解析 `X-Original-To` / `Envelope-To` / `Delivered-To`，在 `to_address` 与推送通知中优先回显子地址） |
| `sender`（或 `from`） | 发件人地址或名称不区分大小写匹配（如 `github`、`openai`） |
| `after_id` | 仅匹配 `id > after_id` 的新邮件，彻底杜绝并发流水线误读旧码 |
| `within` | 时间窗口（默认 `30m`，支持 `5m`、`300` 秒；传 `0` 或 `all` 不限） |
| `unread_only` | 传 `1` 仅匹配未读邮件 |
| `wait` | 长轮询挂起等待时长（如 `25s` 或 `25`，上限 `60s`）；留空或 `0` 立即返回 |
| `redact` | 传 `1` 开启最小脱敏模式：服务端物理剥离 `snippet` 摘要与邮件正文，仅返回 `otp_code`、`verify_url` 与信封元数据 |

`redact=1` 响应示例（未传 `redact=1` 时额外返回 `"snippet"` 摘要预览字段）：
```json
{
  "ok": true,
  "found": true,
  "id": 121,
  "mailbox": "INBOX",
  "otp_code": "849201",
  "verify_url": "https://github.com/login/device/...",
  "subject": "[GitHub] Please verify your device",
  "from_name": "GitHub",
  "from_address": "noreply@github.com",
  "account_email": "master@gmail.com",
  "to_address": "reg+01@catchall.dev",
  "received_at": "2026-12-05T13:20:08Z"
}
```

### 2. 拉取最近收件列表：`GET /api/v1/messages`

支持查询参数 `to`（或 `email`）、`sender`（或 `from`）、`within`、`only_otp=1`、`unread_only=1`、`redact=1`（服务端物理剥离每条记录的 `snippet` 摘要）与 `limit=10`。

> **本地自建 CLI 与 AI Agent 扩展位（官方默认不内置）**：为防止私人敏感邮件泄露，MailLite 官方 Full / Lite 发行版严守「默认绝不让 AI 读取私人邮件正文」红线，**不内置**任何面向终端脚本与 AI Coding Agent（如 Claude Code、Codex、Antigravity、OpenClaw 等）的读信 CLI 子命令。外部自动化推荐通过 `/tg`「验证码速递 Bot」以 `?redact=1` 最小脱敏方式接入；若需在个人开发机封装结构化命令行子命令供本地脚本或 Agent 调用，源码已通过 `//go:build custom_agent_cli`（`cmd/mailbox-hub/cli_ext_stub.go`）与 `runtime.json` 端口自动发现预留了编译期扩展槽，详见 [本地自建 CLI / AI Agent 扩展指南](docs/local-agent-extension.md)。

---

## 内置邮箱预设与分流

支持两步极简配号（仅填邮箱 + 应用专用密码/授权码自动推导服务器）或按行粘贴 `邮箱地址----授权码` 批量导入并并发测活：
- **默认走代理（防连接超时）**：`Gmail`、`Outlook / Hotmail / Live`、`iCloud Mail`、`Fastmail`、`Yahoo Mail`（含 `yahoo.co.jp` 及 16 位应用密码自动去空格）、`Yandex Mail`、`Zoho Mail`（`.com / .eu / .in / .com.au` 自动代理，中国区 `zoho.com.cn / zohomail.cn` 自动直连）
- **默认 `DIRECT` 直连（防异地风控）**：`QQ 邮箱 / Foxmail`、`网易 163 / 126 / yeah.net / 188.com / vip.163.com / vip.126.com`（内置 RFC 2971 `IMAP ID` 握手）、`腾讯企业邮箱 (@exmail.qq.com)`、`阿里企业邮箱 (@qiye.aliyun.com)`、`飞书企业邮箱`
- **自定义标准邮局**：支持任意 `IMAP / SMTP SSL/TLS` 自建或企业域名邮局，单账号可独立覆盖自定义 SMTP 与代理策略。

---

## 命令行参数与环境变量

| `serve` 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP 监听地址（默认启用本机回环守卫；局域网/公网访问需开启局域网开关或加 `--require-auth`） |
| `--port` | `18888` | HTTP 监听端口（传 `0` 自动分配空闲端口并写入数据目录 `runtime.json`） |
| `--data-dir` | `~/.mailbox-hub` | 加密 SQLite 数据库、主密钥与附件缓存目录 |
| `--open` | `false` | 启动后自动在默认浏览器打开聚合面板 |
| `--require-auth` | `false` | 强制所有请求（含回环反代）口令鉴权；公网反代必加，Docker 默认开启 |
| `--auto-port-fallback` | `false` | 指定端口被占用时自动平滑回退至空闲端口 |
| `--disable-keychain` | `false` | 跳过 macOS 系统钥匙串，仅使用数据目录下 `0600` `.master.key` 密钥文件 |

| 环境变量 | 说明 |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | 初始访问口令（数据库尚未设口令时自动写入；`--require-auth` 与 Docker 模式必填） |
| `MAILBOX_MASTER_KEY` | 自定义 AES-256-GCM 主密钥（未设时 macOS 写入系统 Keychain 并保留 `0600` 本地兜底密钥，其他平台生成 `0600` `.master.key`） |
| `MAILBOX_TRUSTED_PROXIES` | 覆盖可信反代对端 IP/CIDR 白名单（仅限回环、RFC1918 私网、IPv6 ULA 或 Tailscale 对端）；Cloudflare 边缘网段自动用于 `X-Forwarded-For` 跳点防伪造校验 |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` | 系统默认代理候选（兼容小写，也可在 Web 设置中心独立配置海外邮箱代理） |

---

## 社区认可与致谢

本开源项目已链接并认可 [LINUX DO 社区](https://linux.do/)，感谢社区为开发者提供真诚、友善、专业的技术交流与开源分享平台。

## 开源协议

基于 [MIT License](LICENSE) 开源发布，欢迎自托管、审计源码与提交 Issue / PR。
