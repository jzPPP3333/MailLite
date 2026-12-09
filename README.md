# MailLite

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

<p align="left"><strong>本地多邮箱收发与验证码提取工具 · 不调用 AI 读信 · 无遥测上报 · 纯 Go 单文件与三端桌面客户端</strong></p>

<p align="left">
  <strong>简体中文</strong> | <a href="README.en.md">English</a> &nbsp;·&nbsp;
  <a href="#版本选型">版本选型</a> · <a href="#主要功能">主要功能</a> · <a href="#快速开始">快速开始</a> · <a href="#快捷键">快捷键</a> · <a href="#验证码与查询-api">验证码 API</a> · <a href="#内置邮局预设">邮局预设</a> · <a href="#参数与环境变量">配置参考</a>
</p>

MailLite 是一个运行在本地的多邮箱管理与验证码聚合工具，适合手头有多个国内外邮箱、需要集中看信或用脚本自动接码的场景。

服务端编译后是约 14～15 MB 的单个可执行文件（无 CGO，内置 React 前端与纯 Go SQLite FTS5 全文检索），同时挂几十个 IMAP 邮箱时内存占用通常在 30～50 MB 左右。除命令行与 Docker 部署外，也提供基于 Wails v3 的 macOS、Windows、Linux 桌面客户端。账号密码与邮件数据加密保存在本地。

| 三栏收件视图（`/`） | `TeleMail` 对话视图（`/tg`）与接码审计 | Lite 只读版 `TeleMail`（`/tg`） |
| :---: | :---: | :---: |
| ![三栏收件视图](docs/screenshots/classic-workbench-v1.3.1.webp) | ![TeleMail 验证码与接码审计](docs/screenshots/telemail-otp-bot-v1.3.1.webp) | ![Lite 多邮箱 TeleMail](docs/screenshots/lite-telemail-v1.3.1.webp) |

---

## 版本选型

每次发布都会通过 Go Build Tag（`-tags lite`）和前端构建裁剪，编译出两个互相独立的版本，均提供单文件 CLI、Docker 镜像与桌面安装包。详细代码裁剪边界见 [EDITIONS.md](EDITIONS.md)。

| 版本 | 适用场景 | 包含功能 | 编译期移除项 |
| --- | --- | --- | --- |
| **Lite 纯收件版** (`maillite-lite-*` / `MailLite-Lite-*`) | 只需要聚合收信和提取验证码，希望程序只连接自己的 IMAP 邮局 | `IMAP IDLE` 实时收信、`/` 三栏与 `/tg` 对话双视图、收件/已发/垃圾分箱、国内外代理分流、离线品牌图标、删除后 5 秒撤销、图片/PDF 预览、`.eml` 导出、`?redact=1` 脱敏接码 API、手机扫码 PWA | 编译期不打包 SMTP 发信、在线翻译、iOS Bark、Telegram Bot 与自更新代码 |
| **Full 完整版** (`maillite-full-*` / `MailLite-Full-*`) | 需要日常回复发信、外文邮件翻译和手机通知推送 | Lite 全部功能 + SMTP 写信/回复/转发（含 `Cc/Bcc`、本地草稿、粘贴图片附件、远端 `Sent` 同步）、中英互译、Bark/TG 推送、TOTP 两步验证、`SHA256SUMS.txt` 校验自更新 | 无移除；自动预翻译默认关闭，可在设置中彻底关掉翻译功能 |

下载 `Lite` 版后，可以用 `strings` 自行核对二进制中是否还残留非 IMAP 外联模块：
```bash
strings ./maillite-lite-* | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 未检出外发模块符号"
```

---

## 主要功能

### 两种看信界面（`/` 与 `/tg`）
- **三栏视图与对话视图随时切换**：`/` 是传统的三栏邮件列表（支持拖拽调整栏宽、按账号筛未读），`/tg` 是按发件人归并的聊天式视图（`TeleMail`）；两侧列表均支持触底分页加载，`/tg` 上滑加载更早邮件时自动保持当前阅读位置。
- **收件、已发、垃圾分箱**：主收件箱默认不混入垃圾邮件，但验证码视图会跨收件箱与垃圾箱提取，避免验证邮件被误判后漏收。
- **界面克制，常用项直接点**：添加邮箱默认只需填地址和密码/授权码，服务器端口与代理折叠在高级选项中；排版切换（富文本 / 原信 / 纯文本）、外链图片开关与 `.eml` 导出收纳在 `⋯` 菜单和 `⌘K` 面板里。
- **离线品牌头像、右键菜单与紧凑媒体预览**：`/` 与 `/tg` 统一采用石墨灰深色主题，内置 26 种离线矢量品牌图标；`/tg` 消息气泡支持右键菜单、76px 紧凑图片与视频缩略图（带 `图1 / 视频1` 编号）、多附件灯箱翻页、联系人备注及 5 秒 `Undo` 撤销删除。
- **写信、多轮线索与草稿恢复（Full 版）**：`/` 与 `/tg` 共用写信功能（主题必填），支持 `Reply-To` 与多轮 `References` 线索、`Cc/Bcc`、带编号图片缩略图与视频粘贴、含附件草稿、远端 `Sent` 同步及邮件直达反馈。

### 跨平台桌面客户端（Wails v3）
- **三种运行模式可在界面直接切换**（切换失败会自动退回原连接）：
  - `Local`：桌面端进程直接内置 Go 邮件内核，双击即可独立运行；
  - `Attach`：共用本机已有 CLI 或后台服务（直接渲染桌面包内置的最新前端界面，避免 SQLite 锁冲突，并支持一键停用并接管旧 CLI `LaunchAgent` 服务）；
  - `Remote`：通过本机回环同源代理连接 NAS、Docker 或云服务器上的 MailLite 实例。
- **顶栏融合、托盘与三端原生通知**：macOS 桌面端将窗口红绿灯按钮并入顶栏；支持菜单栏托盘未读提示、一键复制最新验证码、Dock 未读角标，以及带权限检测与邮件详情的跨平台系统通知（点击直接跳转到对应邮件，含 `Remote` 模式）。
- **关闭窗口行为可选**：可设为隐藏窗口、销毁前端 WebView 仅留后台收信内核省内存，或直接退出。Windows 便携版自带 `maillite.portable` 标记，数据全部写在程序目录 `./data/` 下，不写系统盘。

### 本地隐私与安全边界
- **本地正则提码**：不集成大模型 SDK，不上传分析数据；`/tg` 置顶的「验证码速递 Bot」在本地提取 4～8 位数字或字母数字验证码与确认链接。
- **脱敏接码与内存审计**：右侧「接码连接与审计」（`Alt+I`）抽屉可生成或吊销只读 `mht_*` 令牌、复制 `?redact=1`（不返回正文和摘要）命令，并查看最近 50 条仅驻留内存的调用记录。
- **HTML 隔离渲染与反追踪**：邮件正文在禁用脚本的隔离容器中渲染，默认拦截外链追踪图片、远程 CSS 背景图与外部字体；支持跟随界面深浅色主题，切换邮件不闪白。
- **翻译前本地打码（Full 版）**：调用在线中英互译前，先在本地把验证码、带参数链接和长 Token 替换为 `[[MHS_0]]` 占位符，安全类邮件默认跳过自动翻译。
- **凭据加密与访问防护**：邮箱密码使用 `AES-256-GCM` 加密存储，服务端内置同源校验、DNS Rebinding 防护与登录失败 IP 冷却。

### 国内外连接分流与多端访问
- **国内外自动分流与独立代理防回退**：海外邮局默认走 HTTP/SOCKS5 代理（支持读取系统代理或探测本机端口），国内邮局默认直连并兼容网易 `IMAP ID` 与腾讯非标准响应；单账号绑定独立代理后若代理异常将直接阻断连接，不回退本机直连。
- **不改原邮局未读状态 & 历史回填**：拉取邮件使用 `BODY.PEEK[]`，不会把原邮箱里的未读信刷成已读；支持按批次倒序补拉老邮件，断网重启后从断点继续，新验证码到达时优先处理。
- **手机扫码 PWA 与消息推送**：电脑端生成 120 秒单次有效的二维码，手机扫码即可获得独立的 30 天访问会话，支持随时一键吊销；Full 版支持 iOS Bark 锁屏自动复制验证码与 Telegram Bot（`/otp`、`/latest`、`/status`）。

---

## 快速开始

### 1. 桌面客户端（GUI）

在 [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest) 按系统下载 `Full` 或 `Lite` 桌面安装包：

| 操作系统 | 安装包文件名 | 说明 |
| --- | --- | --- |
| **macOS**（11.0+） | `MailLite-*-macos-arm64.dmg`（Apple Silicon）<br/>`MailLite-*-macos-x64.dmg`（Intel） | 拖入 `Applications`；首次打开如遇未签名拦截，在终端运行 `xattr -cr "/Applications/MailLite.app"`（Lite 版为 `MailLite Lite.app`） |
| **Windows**（10/11 x64） | `MailLite-*-windows-x64-setup.exe`（安装版）<br/>`MailLite-*-windows-x64-portable.zip`（便携版） | 安装版可自选目录；便携版解压即用，数据保存在同级 `./data/` 目录 |
| **Linux**（x86_64） | `MailLite-*-linux-amd64.deb`（Debian / Ubuntu）<br/>`MailLite-*-linux-amd64-portable.tar.gz`（便携版） | Ubuntu 24.04+ 运行 `sudo apt install ./MailLite-*.deb` 可自动安装 GTK4 / WebKitGTK 6.0 依赖 |

### 2. 命令行单文件 / 后台服务

```bash
# 一键安装脚本（macOS / Linux，自动匹配架构并校验 SHA256SUMS.txt）
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --lite
maillite serve --open          # 启动 Full 版并打开浏览器
maillite-lite serve --open     # 启动 Lite 版并打开浏览器

# Homebrew（macOS & Linuxbrew）
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite          # 只读版: brew install maillite-lite
brew services start maillite
```

也可以从 [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest) 手动下载压缩包直接运行：
```bash
tar -xzf maillite-full-v1.3.4-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # 默认监听 18888（仅允许本机回环直连），访问 http://127.0.0.1:18888
./maillite-full-darwin-arm64 service install     # 注册 macOS LaunchAgent 开机自启：install | status | uninstall
./maillite-full-darwin-arm64 update --check      # 去掉 --check 则校验 SHA256SUMS.txt 并原地更新二进制
```

### 3. Docker / NAS 部署与反向代理（`amd64` + `arm64`）

支持在飞牛云（fnOS）、群晖、绿联、Unraid 等 NAS 的 Docker / Compose 面板直接部署。容器启动时会自动识别宿主机 `/data` 挂载目录的 `UID:GID` 并降权运行（也支持显式传入 `PUID` / `PGID`），电脑端桌面客户端可通过 `Remote` 模式连接 NAS 实例。

```bash
# 使用 GHCR 镜像运行（Lite 纯收件版把 :latest 改为 :lite）
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=Asia/Shanghai -e MAILBOX_ACCESS_PIN="你的口令" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# 使用 Docker Compose 启动 Full 版或 Lite 版（访问 :18888 或 :18888/tg）
MAILBOX_ACCESS_PIN="你的口令" docker compose up -d
MAILBOX_ACCESS_PIN="你的口令" docker compose -f docker-compose.lite.yml up -d
```

> **接入 Cloudflare Tunnel (`cloudflared`) / Nginx / Caddy 的安全配置建议**：
> 1. 仅监听本机回环并强制开启口令验证（Docker 使用 `-p 127.0.0.1:18888:18888`；二进制加 `--host 127.0.0.1 --require-auth` 并设置 `MAILBOX_ACCESS_PIN`），Full 版建议同时开启 TOTP 两步验证：
>    ```bash
>    MAILBOX_ACCESS_PIN="强口令" maillite serve --host 127.0.0.1 --port 18888 --require-auth
>    cloudflared tunnel --url http://127.0.0.1:18888
>    ```
> 2. 服务端会校验 Cloudflare 边缘网段与可信反代转发头（`CF-Connecting-IP`、`X-Forwarded-For`、`X-Real-IP`、`Cf-Visitor`）：带转发头的请求不会跳过口令校验；连续输错 5 次口令只冷却对应公网 IP 10 分钟，不会锁死反代容器本身。
> 3. `/api/events` 自带 20 秒心跳与防缓冲响应头（`X-Accel-Buffering: no`）。如果在 Tunnel 外层还加了 Cloudflare Access，请把 `/manifest.webmanifest`、`/tg-manifest.webmanifest`、`/icon*`、`/tg-icon*` 设为 `Bypass`，否则 iOS Safari 添加主屏幕时拉不到 PWA 图标清单。

### 4. 从源码编译（需 Node.js 20+ 与 Go 1.26+）

```bash
# CLI 与服务端（纯 Go，CGO_ENABLED=0）
make build-both         # 同时构建 bin/mailbox-hub-lite 与 bin/mailbox-hub
make run                # 编译并运行 Full 版（Lite 版用 make run-lite）
make test               # 运行 Full + Lite 双版本 -race 竞态测试
make release-all        # 交叉编译全平台 10 个单文件二进制到 dist/

# Wails v3 桌面客户端（独立 desktop/ 子模块）
make desktop-dmg-both   # macOS 构建 Full + Lite .app 与 .dmg（测试: make desktop-test）
./scripts/package-desktop-windows.ps1 -Edition full   # Windows 构建安装版 + 便携 .zip
./scripts/package-desktop-linux.sh full               # Linux 构建 .deb + 便携 .tar.gz
```

---

## 快捷键

三栏视图（`/`）与 `TeleMail`（`/tg`）共用以下键盘操作，焦点在输入框或中文输入法选词时自动停用：

| 按键 | 适用视图 | 作用 |
| --- | --- | --- |
| `⌘K` / `Ctrl + K` | `/` & `/tg` | 打开搜索与命令面板（FTS5 全文搜索、复制最新验证码、切换阅读排版和图片显示） |
| `J` / `K`（或 `Alt + ↓ / ↑`） | `/` & `/tg` | 切换下一封 / 上一封邮件或会话 |
| `C` | `/` & `/tg` *(Full)* | 打开写信窗口 |
| `R` / `A` / `F` | `/` *(Full)* | 回复 / 全部回复 / 转发当前邮件 |
| `S` / `U` | `/` | 切换星标 / 切换已读未读 |
| `#` | `/` | 删除当前邮件（底部出现 5 秒 `Undo` 撤销条） |
| `Alt + I` | `/tg` | 展开或收起右侧发件人历史验证码与附件抽屉（在验证码 Bot 中为接码审计抽屉） |
| `Alt + B` | `/tg` | 收起或展开左侧会话列表 |

---

## 验证码与查询 API

在 `/tg` 置顶的「验证码速递 Bot」底栏点「接码连接与审计」（`Alt+I`），或者进入「设置 → 安全与 API」，即可生成、轮换或吊销只读令牌 `mht_*`。支持 `Authorization: Bearer mht_xxx`、`X-API-Token: mht_xxx` 或 `?token=mht_xxx` 三种传参方式。收到新邮件时由内存事件直接唤醒长轮询连接，无需客户端高频轮询。

### 1. 等待最新验证码或验证链接：`GET /api/v1/otp/latest`

```bash
# 指定收件邮箱，开启 redact=1 脱敏：最多挂起 25 秒等待 id > 120 的 GitHub 新验证码
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s&redact=1"

# Catch-All 域名或 +别名并发注册：*@catchall.dev 转发到主邮箱，按具体子地址隔离取码
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s&redact=1"
```

| 查询参数 | 说明 |
| --- | --- |
| `to`（或 `email`） | 按收件地址精确匹配，支持 Catch-All 子地址与 `+` 别名隔离（会回退检查 `X-Original-To` / `Envelope-To` / `Delivered-To`，并在 `to_address` 中返回命中的子地址） |
| `sender`（或 `from`） | 按发件人地址或名称关键字匹配，不区分大小写（例如 `github`、`openai`） |
| `after_id` | 只匹配 `id > after_id` 的新邮件，避免并发脚本拿到上一轮的旧验证码 |
| `within` | 查找时间范围（默认 `30m`，可传 `5m`、`300`，传 `0` 或 `all` 表示不限时间） |
| `unread_only` | 传 `1` 时仅匹配未读邮件 |
| `wait` | 长轮询等待时长（如 `25s` 或 `25`，最长 `60s`）；不传或传 `0` 则立即返回当前结果 |
| `redact` | 传 `1` 时服务端不返回 `snippet` 摘要与邮件正文，只返回 `otp_code`、`verify_url` 和基础信封字段 |

开启 `redact=1` 时的返回示例（不传 `redact=1` 时会多一个 `"snippet"` 摘要字段）：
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

### 2. 查询最近邮件列表：`GET /api/v1/messages`

支持参数 `to`（或 `email`）、`sender`（或 `from`）、`within`、`only_otp=1`、`unread_only=1`、`redact=1`（剥离每条记录的 `snippet` 摘要）与 `limit=10`。

### 3. 子 Bot 零正文接码接口（`mhb_*`）：`/api/bot/v1/*`

在 `/tg` 置顶的「验证码速递 Bot」发送 `/newbot`（或打开右侧接码面板），可创建限定邮箱或域名白名单（如 `*@catchall.dev`）的子 Bot 令牌 `mhb_*`。该组接口仅通过 `Authorization: Bearer mhb_xxx` 或 `X-Bot-Token: mhb_xxx` 请求头鉴权，物理不读取也不返回邮件主题、摘要、正文与附件，适合交由自动化测试或 AI Agent 脚本安全取码：

```bash
# 挂起最多 25 秒等待白名单范围内的 GitHub 新验证码，并用 consume=1 原子锁定防并发脚本重领
curl -s -H "Authorization: Bearer mhb_你的子Bot令牌" \
  "http://127.0.0.1:18888/api/bot/v1/otp/wait?to=reg%2B01@catchall.dev&platform=github&wait=25s&consume=1"
```

同步提供 `GET /api/bot/v1/getMe`（查看当前子 Bot 白名单作用域）、`GET /api/bot/v1/otp/list` 与游标增量拉取 `GET /api/bot/v1/getUpdates?offset=0&timeout=20`。

> **关于本地 CLI 与 AI Agent 扩展**：官方 Full / Lite 发行版默认不让 AI 工具直接读取私人邮件正文，因此不内置面向 AI Coding Agent（如 Claude Code、Codex、Antigravity、OpenClaw 等）的读信 CLI 子命令。脚本接码建议直接用上面的 `?redact=1` HTTP 接口；如果你确实需要在自己的机器上编译带自定义子命令的二进制，可参考 [本地自建 CLI / AI Agent 扩展指南](docs/local-agent-extension.md) 使用 `//go:build custom_agent_cli` 扩展钩子。

---

## 内置邮局预设

添加账号时输入邮箱和应用专用密码（或授权码）即可自动匹配服务器；每个账号可在高级选项中单独绑定固定 HTTP/SOCKS5 代理 IP，批量导入也支持按 `邮箱地址----授权码` 或 `邮箱地址----授权码----代理地址`（兼容 `ip:port:user:pass` 格式）每行一条导入：

| 默认连接策略 | 支持的邮局预设 |
| --- | --- |
| **默认走代理** | `Gmail`、`Outlook / Hotmail / Microsoft 365`（原生 OAuth2 `XOAUTH2` 自动刷新）、`iCloud Mail`、`Fastmail`、`Yahoo Mail`（含 `yahoo.co.jp`，自动去 16 位密码空格）、`Yandex Mail`、`Zoho Mail`（`.com / .eu / .in / .com.au`） |
| **默认直连（`DIRECT`）** | `QQ 邮箱 / Foxmail`、`网易 163 / 126 / yeah.net / 188.com / vip.163.com / vip.126.com`（含 `IMAP ID`）、`Zoho 中国区`、`腾讯企业邮 (@exmail.qq.com)`、`阿里企业邮 (@qiye.aliyun.com)`、`飞书企业邮` |
| **自定义 IMAP / SMTP** | 支持任意标准 `SSL/TLS` 自建或域名邮局，每个账号可单独覆盖 SMTP 服务器与代理策略 |

---

## 参数与环境变量

| `serve` 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP 监听地址（默认开启本机回环守卫；非本机访问需打开局域网开关或加 `--require-auth`） |
| `--port` | `18888` | HTTP 监听端口（传 `0` 则自动分配空闲端口并写入数据目录 `runtime.json`） |
| `--data-dir` | `~/.mailbox-hub` | SQLite 数据库、主密钥与附件缓存目录 |
| `--open` | `false` | 启动后自动用默认浏览器打开页面 |
| `--require-auth` | `false` | 所有请求（含回环反代）均要求验证口令；公网反代必加，Docker 镜像默认开启 |
| `--auto-port-fallback` | `false` | 端口被占用时自动改用其他空闲端口 |
| `--disable-keychain` | `false` | 不使用 macOS 系统钥匙串，仅使用数据目录下权限为 `0600` 的 `.master.key` 文件 |

| 环境变量 | 说明 |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | 初始访问口令（数据库未设置口令时写入；`--require-auth` 与 Docker 模式下必填） |
| `MAILBOX_MASTER_KEY` | 自定义 AES-256-GCM 主密钥（不设时 macOS 优先存入系统 Keychain 并保留 `0600` 本地密钥文件，其他系统生成 `0600` `.master.key`） |
| `MAILBOX_TRUSTED_PROXIES` | 自定义可信反代 IP/CIDR 列表（仅限回环、私网、IPv6 ULA 或 Tailscale 网段）；Cloudflare 边缘网段会自动用于校验 `X-Forwarded-For` |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` | 默认代理地址（兼容小写环境变量，也可在网页设置里单独指定海外邮箱代理） |
| `PUID` / `PGID` | Docker 容器运行用户 UID/GID（可选；未设置时自动跟随宿主机 `/data` 挂载目录属主降权运行） |

---

## 社区与致谢

感谢 [LINUX DO 社区](https://linux.do/) 提供的技术交流与开源分享环境。

## 开源协议

本项目基于 [MIT License](LICENSE) 发布，欢迎自行部署、审阅代码或提交 Issue / PR。
