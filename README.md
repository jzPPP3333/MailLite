# MailLite · 本地多邮箱实时对话看信与验证码聚合终端

<p align="left"><img src="web/public/icon.svg" width="72" height="72" alt="MailLite Logo" /></p>

<p align="left">
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO" /></a>
</p>

<p align="left"><strong>零 AI 读信 · 零遥测外发 · 纯 Go 单文件（无 CGO） · TeleMail 对话聚合 · 手机扫码 PWA 与事件驱动接码 API</strong></p>

<p align="left">
  <strong>简体中文</strong> | <a href="README.en.md">English</a> &nbsp;·&nbsp;
  <a href="#双版本选型">双版本选型</a> · <a href="#核心特性">核心特性</a> · <a href="#快速开始">快速开始</a> · <a href="#自动化接码-api">接码 API</a> · <a href="#内置邮箱预设与分流">邮箱预设</a> · <a href="#命令行参数与环境变量">配置参考</a>
</p>

**MailLite** 是面向多邮箱管理、独立开发与自动化测试的本地实时收件与验证码聚合工具。编译后为约 **14~15 MB** 的零依赖单文件可执行程序（内嵌 React 前端与纯 Go SQLite WAL/FTS5 引擎），常驻数十个 IMAP 邮箱内存约 **30~50 MB**，数据全程保存在本地。

| Full 双向 `TeleMail`（`/tg`） | 经典三栏工作台（`/`） | Lite 只读 `TeleMail`（`/tg`） |
| :---: | :---: | :---: |
| ![TeleMail 对话看信](docs/screenshots/telemail-chat.webp) | ![经典三栏收件台](docs/screenshots/classic-workbench.webp) | ![Lite 多邮箱 TeleMail](docs/screenshots/lite-telemail-v2.webp) |

---

## 双版本选型

每次发布通过 Go Build Tag `-tags lite` 与前端 Tree-Shaking 构建两个独立单文件版本，完整对照见 [EDITIONS.md](EDITIONS.md)：

| 发行版本 | 定位与界面 | 核心能力 | 编译期裁剪边界 |
| --- | --- | --- | --- |
| **Lite 纯收件版** (`maillite-lite-*`) | 只读多邮箱聚合与接码；含 `/` 与 `/tg` 只读视图，仅连接配置的 IMAP 邮局 | `IMAP IDLE` 收信、垃圾箱巡检、代理分流、`TeleMail`、离线提码、扫码 PWA、接码 API | 物理移除 SMTP 发信、在线翻译、Bark 推送与 Telegram Bot 代码及路由 |
| **Full 完整版** (`maillite-full-*`) | 日常双向收发与移动通知；含 `/` 三栏与 `/tg` 双向对话视图 | Lite 全部能力 + `/tg` SMTP 回信/发附件、保留排版中文翻译、Bark/TG 通知与 TOTP 2FA | 无裁剪；自动预译默认关闭，支持总开关禁用在线翻译 |

自验 `Lite 纯收件版`二进制无外发模块残留：
```bash
strings ./maillite-lite-* | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 零外发模块残留"
```

---

## 核心特性

### 双视图与高效分拣
- **双工作台形态** — 同时提供经典三栏收件台（`/`）与 `TeleMail` 即时通讯视图（`/tg`），支持按发件人跨邮箱聚合对话、按收件号浏览频道，以及聊天气泡与邮件卡片视图切换。
- **智能分类与自定义文件夹** — 内置 `People / Feeds` 自动归类、支持 `@stripe.com` / `*.edu.cn` 域名通配的自定义文件夹，以及带撤销的批量快速分拣。
- **全局快捷键与联系人透视** — 支持 `⌘K / Ctrl+K` 全文检索与指令跳转，`Alt+I` 展开右侧抽屉集中查看当前联系人的历史验证码与往来附件。

### 本地隐私与安全隔离
- **离线提码与全文检索** — 内置零大模型、零遥测的本地规则引擎，置顶验证码 Bot 自动提取 4~8 位中英文验证码与确认链接，配合 SQLite FTS5 trigram 完成离线检索。
- **HTML 沙箱与反追踪屏蔽** — 三栏阅读器采用无脚本隔离 `iframe` 与严格 CSP，`TeleMail` 气泡采用封闭 Shadow DOM（`no-referrer`），支持原信/富文本/纯文本三态切换并默认拦截外链图片、CSS `image-set`/`url()` 追踪像素与远程字体。
- **翻译脱敏与凭据加密** — Full 版译为简体中文（`zh-CN`）前先在本地将验证码、带参链接与长 Token 遮罩为 `[[MHS_0]]` 占位符（安全邮件自动跳过预译）；全站凭据经 `AES-256-GCM` 加密存储，并内置 DNS Rebinding、同源 CSRF 与 IP 失败冷却防护。

### 智能分流与无损同步
- **国内外邮局分流** — 海外邮局默认走代理（支持扫描本机代理端口测速），国内邮局强制 `DIRECT` 直连防异地风控并内置网易 RFC 2971 握手（详见[内置邮箱预设与分流](#内置邮箱预设与分流)）。
- **只读实时监听与防漏巡检** — 全程使用 `BODY.PEEK[]` 保留原邮箱未读状态，维持 `IMAP IDLE` 长连接实时收信，并每 2 分钟低开销巡检 `Spam / Junk` 垃圾箱。
- **断点续传历史回填** — 支持新老账号按滑动窗口与 UID 差集由近及远静默回填全部历史邮件，实时新信优先抢占入库，断网或重启后自动续传。

### 移动配对与外部联动
- **扫码免密 PWA** — 通过 120 秒单次有效 SVG 二维码换取 30 天 `HMAC-SHA256` 会话（二维码不含明文口令，支持全局吊销），完整适配移动端 `100dvh` 安全区与边缘右滑返回。
- **移动推送与自动化 API** — Full 版支持 iOS Bark 锁屏复制验证码与 Telegram Bot `/otp`、`/latest`、`/status` 交互查码；双版本均内置供 E2E 脚本阻塞等待的只读接码 API。

---

## 快速开始

### 1. 桌面端安装与运行

```bash
# 验签脚本安装（macOS / Linux，自动识别 arm64/amd64 并核验 SHA256SUMS.txt；Web 顶栏支持中英切换）
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --lite
maillite serve --open          # Full 完整版
maillite-lite serve --open     # Lite 纯收件版

# Homebrew（macOS & Linuxbrew）
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite          # 只读版: brew install maillite-lite
brew services start maillite
```

从 [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest) 下载预编译包运行（Windows / macOS / Linux）：
```bash
tar -xzf maillite-full-v1.2.3-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # 默认绑定 0.0.0.0:18888（回环守卫保护），打开 http://127.0.0.1:18888
./maillite-full-darwin-arm64 service install     # macOS LaunchAgent 服务：install | status | uninstall
./maillite-full-darwin-arm64 update --check      # 省略 --check 验签 SHA256SUMS.txt 自更新（Web 亦内置）
```

### 2. Docker / Compose 与反代部署（`amd64` + `arm64`）

```bash
# GHCR 镜像（Lite 纯收件版将 :latest 换为 :lite）
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=Asia/Shanghai -e MAILBOX_ACCESS_PIN="你的口令" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# Docker Compose 部署 Full 完整版 / Lite 纯收件版（访问 :18888 或 :18888/tg）
MAILBOX_ACCESS_PIN="你的口令" docker compose up -d
MAILBOX_ACCESS_PIN="你的口令" docker compose -f docker-compose.lite.yml up -d
```

> **Cloudflare Tunnel (`cloudflared`) / Nginx / Caddy 反代要点**：
> 1. 仅监听回环并启用强鉴权（Docker `-p 127.0.0.1:18888:18888`，二进制 `--host 127.0.0.1 --require-auth` 配合 `MAILBOX_ACCESS_PIN`）；Full 版可开启 **TOTP 2FA**（Lite 版界面省略 TOTP）：
>    ```bash
>    MAILBOX_ACCESS_PIN="强口令" maillite serve --host 127.0.0.1 --port 18888 --require-auth
>    cloudflared tunnel --url http://127.0.0.1:18888
>    ```
> 2. 识别可信反代 `CF-Connecting-IP`、`X-Forwarded-For`、`X-Real-IP` 与 `Cf-Visitor`（HTTPS 自动加 `Secure` Cookie）并校验 Cloudflare 边缘网段：输错 5 次仅封禁攻击者公网 IP 10 分钟而不锁死隧道容器，且带转发头的请求禁止免密回环访问。
> 3. `/api/events` 已内置 20 秒心跳与 `X-Accel-Buffering: no`、`Cache-Control: no-cache, no-transform` 防反代缓冲头；若在 Tunnel 外额外套用 **Cloudflare Access** 登录保护，请将 `/manifest.webmanifest`、`/tg-manifest.webmanifest` 及 `/icon*`、`/tg-icon*` 设为 `Bypass`，避免 iOS Safari「添加到主屏幕」无 Cookie 拉取 PWA 清单失败。

### 3. 从源码构建（Node.js 20+ 与 Go 1.26+）

```bash
make build-both    # 同时构建 bin/mailbox-hub-lite 与 bin/mailbox-hub
make run           # 构建运行 Full 完整版
make run-lite      # 构建运行 Lite 纯收件版
make test          # Full + Lite 双模式竞态测试
make release-all   # 交叉编译全平台 10 个二进制至 dist/
```

---

## 自动化接码 API

使用 `/tg` 置顶「验证码速递 Bot」右侧抽屉或「设置 → 安全与 API」生成的只读 `mht_*` 令牌鉴权（支持 `Authorization: Bearer mht_xxx`、`X-API-Token: mht_xxx` 或 `?token=mht_xxx`，内置一键轮换/吊销与最近 50 条内存调用审计流水），由内存事件总线在新信到达时即时唤醒返回。

### 1. 等待最新验证码或确认链接：`GET /api/v1/otp/latest`

```bash
# 直连单邮箱（推荐附加 redact=1 最小脱敏）：最多挂起 25 秒等待晚于 id=120 的 github 新验证码
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s&redact=1"

# Catch-All 泛域名 / +别名并发接码：*@catchall.dev 转发至主邮箱，按子地址隔离取码
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s&redact=1"
```

| 查询参数 | 说明 |
| --- | --- |
| `to`（或 `email`） | 收件地址精确过滤，支持 Catch-All 子地址与 `+` 别名边界隔离（回退解析 `X-Original-To` / `Envelope-To` / `Delivered-To`，在 `to_address` 与通知中优先回显子地址） |
| `sender`（或 `from`） | 发件人地址或名称模糊匹配（如 `github`、`openai`） |
| `after_id` | 仅匹配 `id > after_id` 的新邮件，防并发重试读旧码 |
| `within` | 时间窗口（默认 `30m`，支持 `5m`、`300` 秒；`0` 或 `all` 不限） |
| `unread_only` | 传 `1` 仅匹配未读邮件 |
| `wait` | 阻塞等待时长（如 `25s` 或 `25`，上限 `60s`）；留空或 `0` 立即返回 |
| `redact` | 传 `1` 开启最小脱敏模式：物理剔除 `snippet` 摘要与邮件正文，仅返回 `otp_code`、`verify_url` 与基础收发元数据 |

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
  "received_at": "2026-12-05T13:20:08Z",
  "snippet": "Your verification code is 849201..."
}
```

### 2. 拉取最近收件列表：`GET /api/v1/messages`

支持查询参数 `to`（或 `email`）、`sender`（或 `from`）、`within`、`only_otp=1`、`unread_only=1`、`redact=1`（物理隐藏每条消息的 `snippet` 摘要）与 `limit=10`。

> **本地自建 CLI 与 AI Agent 扩展位（官方默认不内置）**：为防止重要隐私邮件泄露，MailLite 官方 Full / Lite 发行版严守「默认绝不让 AI 读取私人邮件正文」红线，**不内置**任何面向终端脚本与 AI Coding Agent（如 Claude Code、Codex、Antigravity、OpenClaw 等）的读信/接码 CLI 子命令。外部接码推荐通过 `/tg`「验证码速递 Bot」以 `?redact=1` 最小脱敏方式连接；若需在个人开发机将现有本地接码与查信能力封装为结构化命令行子命令供终端脚本或 AI Agent 直接调用，源码已通过 `//go:build custom_agent_cli`（`cmd/mailbox-hub/cli_ext_stub.go`）与 `runtime.json` 端口自动发现预留了编译期扩展位，供用户本地自行构建，详见 [本地自建 CLI / AI Agent 扩展指南](docs/local-agent-extension.md)。

---

## 内置邮箱预设与分流

支持按行粘贴 `邮箱地址----应用专用密码/授权码` 批量导入并并发检测连通性：
- **默认走代理（防超时）**：`Gmail`、`Outlook / Hotmail`、`iCloud Mail`、`Fastmail`、`Yahoo Mail`、`Yandex Mail`、`Zoho Mail`（中国区 `zoho.com.cn` / `zohomail.cn` 自动直连）
- **默认 `DIRECT` 直连（防风控）**：`QQ 邮箱 / Foxmail`、`网易 163 / 126 / yeah.net`（含 RFC 2971 握手）、`腾讯企业邮箱`、`阿里企业邮箱`、`飞书企业邮箱`
- **自定义标准邮局**：支持任意 `IMAP SSL/TLS` 邮局，单账号可独立覆盖代理策略。

---

## 命令行参数与环境变量

| `serve` 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP 监听地址（默认仅放行回环请求，外部访问需开启局域网开关或 `--require-auth`） |
| `--port` | `18888` | HTTP 监听端口 |
| `--data-dir` | `~/.mailbox-hub` | 加密 SQLite 数据库、主密钥与附件缓存目录 |
| `--open` | `false` | 启动后在默认浏览器打开界面 |
| `--require-auth` | `false` | 强制所有请求（含回环反代）口令鉴权；公网反代必加，Docker 默认开启 |

| 环境变量 | 说明 |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | 初始访问口令（库内未设口令时生效；`--require-auth` 与 Docker 必填） |
| `MAILBOX_MASTER_KEY` | 自定义 AES-256-GCM 主密钥（未设时 macOS 写入系统 Keychain 并保留 `0600` 本地兜底密钥，其他平台生成 `0600` `.master.key`） |
| `MAILBOX_TRUSTED_PROXIES` | 覆盖可信反代对端 IP/CIDR 白名单（仅限回环、RFC1918 私网、IPv6 ULA 或 Tailscale 对端）。未设置时 `--require-auth`/Docker 信任上述内网对端，非 `--require-auth` 仅信任回环；Cloudflare 边缘网段用于 `X-Forwarded-For` 跳点校验 |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` | 系统默认代理候选（兼容小写，也可在 Web 设置内独立配置海外邮箱代理） |

---

## 社区认可与致谢

本开源项目已链接并认可 [LINUX DO 社区](https://linux.do/)，感谢社区为开发者提供真诚、友善、专业的技术交流与开源分享平台。

## 开源协议

基于 [MIT License](LICENSE) 开源发布，欢迎自托管、审计源码与提交 Issue / PR。
