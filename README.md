<div align="center">

<p>
  <img src="web/public/icon.svg" width="112" height="112" alt="MailLite Logo" />
</p>

<h1>MailLite</h1>

<p><strong>本地多邮箱收发与验证码提取工具 · 不调用 AI 读信 · 无遥测上报</strong></p>

<p>Go 单文件后端（无 CGO）与 macOS / Windows / Linux 桌面客户端</p>

<p>
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/badge/Desktop-macOS%20%7C%20Windows%20%7C%20Linux-6366f1?style=flat-square" alt="Desktop" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO" /></a>
</p>

<p>
  <a href="#主要功能">主要功能</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#验证码与查询-api">验证码 API</a> ·
  <a href="#参考手册">参考手册</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

<p>
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

<br />

<p>
  <img src="docs/screenshots/classic-workbench-v1.3.13.webp" width="49%" alt="三栏收件视图" />
  <img src="docs/screenshots/telemail-otp-bot-v1.3.13.webp" width="49%" alt="TeleMail 验证码与接码审计" />
</p>

<p>
  <sub>左：三栏收件视图（<code>/</code>） · 右：<code>TeleMail</code> 对话视图（<code>/tg</code>）与接码审计</sub>
</p>

</div>

MailLite 是运行在本地的多邮箱管理与验证码聚合工具。服务端编译后为约 14～15 MB 的纯 Go 单文件（内置 React 前端与 SQLite FTS5 全文检索），同时挂几十个 IMAP 邮箱通常仅占 30～50 MB 内存；另提供基于 Wails v3 的三端桌面客户端与 Docker 镜像，所有账号凭据与邮件数据均加密保存在本地。

> [!NOTE]
> 如需只收不发、物理移除全部发信与外部推送代码的纯收件版，请前往独立仓库 **[`jzPPP3333/maillite-onlyin`](https://github.com/jzPPP3333/maillite-onlyin)**（版本对比见 [EDITIONS.md](EDITIONS.md)）。

<details>
<summary>旧版 MailLite Lite 迁移与双版本共存说明</summary>

- **旧版 Lite 用户**：请卸载旧的 `MailLite Lite`（如 `v1.3.3`），从 [maillite-onlyin Releases](https://github.com/jzPPP3333/maillite-onlyin/releases/latest) 安装 `MailLite OnlyIn` 或改用本仓 Full 版；共用 `~/.mailbox-hub`，历史数据会自动继承。
- **双版本共存**：两个桌面端默认共用 `18888` 端口与 `~/.mailbox-hub`，**不要同时运行两个默认安装版**；如需双开，请将其中一个改用便携版或修改端口与数据目录。

</details>

---

## 主要功能

- **双视图收发（`/` 与 `/tg`）**：传统三栏列表与按发件人归并的 `TeleMail` 对话视图随时切换，支持收件/已发/垃圾分箱、统一写信回复、附件灯箱与 5 秒 `Undo` 撤销删除。
- **跨平台桌面端（Wails v3）**：支持 `Local`（内置内核）、`Attach`（接管本机 CLI）与 `Remote`（连接 NAS/Docker）实时切换，内置托盘未读提示、一键复制验证码与系统通知。
- **本地隐私与防追踪**：纯本地正则提取 4～8 位验证码与确认链接，不接入大模型 SDK；HTML 正文隔离渲染并拦截追踪像素，翻译前本地打码，凭据 `AES-256-GCM` 加密存储。
- **分流代理与多端接码**：海外邮局默认走代理、国内直连，支持单账号独立代理失败即阻断；使用 `BODY.PEEK[]` 保留原未读状态，支持 120 秒扫码 PWA、Bark、Telegram Bot 与脱敏接码 API。

---

## 快速开始

### 1. 桌面客户端（GUI）

前往 [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest) 下载对应安装包：

| 平台 | 安装包 | 说明 |
| --- | --- | --- |
| **macOS**（11.0+） | `MailLite-Full-*-macos-arm64.dmg` / `x64.dmg` | 拖入 `Applications`；首次未签名拦截可运行 `xattr -cr "/Applications/MailLite.app"` |
| **Windows**（10/11 x64） | `MailLite-Full-*-windows-x64-setup.exe` / `portable.zip` | 便携版自带 `maillite.portable`，数据存放在程序同级 `./data/` |
| **Linux**（x86_64） | `MailLite-Full-*-linux-amd64.deb` / `portable.tar.gz` | Ubuntu 24.04+ 用 `sudo apt install ./MailLite-Full-*.deb` 自动拉取依赖 |

### 2. 命令行单文件 / Homebrew

```bash
# 一键安装脚本（macOS / Linux，自动校验 SHA256SUMS.txt）
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
maillite serve --open

# Homebrew（macOS & Linuxbrew）
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite && brew services start maillite
```

<details>
<summary>手动下载压缩包、开机自启与原地更新</summary>

```bash
tar -xzf maillite-full-v1.3.14-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # 默认监听 18888（仅允许本机回环直连）
./maillite-full-darwin-arm64 service install     # macOS LaunchAgent：install | status | uninstall
./maillite-full-darwin-arm64 update --check      # 去掉 --check 则验签并原地更新
```

</details>

### 3. Docker / NAS（`amd64` + `arm64`）

自动识别宿主机 `/data` 挂载目录 `UID:GID` 并降权运行，兼容飞牛云、群晖、绿联、Unraid 等 NAS，桌面端可用 `Remote` 模式连接。

```bash
# GHCR 多架构镜像
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=Asia/Shanghai -e MAILBOX_ACCESS_PIN="你的口令" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# Docker Compose
MAILBOX_ACCESS_PIN="你的口令" docker compose up -d
```

<details>
<summary>Cloudflare Tunnel / Nginx / Caddy 反向代理安全建议</summary>

1. 仅监听本机回环并强制开启口令验证（Docker 用 `-p 127.0.0.1:18888:18888`；二进制加 `--host 127.0.0.1 --require-auth` 并设置 `MAILBOX_ACCESS_PIN`），公网暴露建议开启 TOTP 两步验证：
   ```bash
   MAILBOX_ACCESS_PIN="强口令" maillite serve --host 127.0.0.1 --port 18888 --require-auth
   cloudflared tunnel --url http://127.0.0.1:18888
   ```
2. 服务端会校验 Cloudflare 边缘网段与可信转发头（`CF-Connecting-IP`、`X-Forwarded-For`、`X-Real-IP`），连续输错 5 次口令仅冷却对应公网 IP 10 分钟。
3. `/api/events` 自带 20 秒心跳与 `X-Accel-Buffering: no`。如外层套了 Cloudflare Access，请将 `/manifest.webmanifest`、`/tg-manifest.webmanifest`、`/icon*`、`/tg-icon*` 设为 `Bypass`，避免 iOS 添加主屏幕时拉不到图标。

</details>

<details>
<summary>从源码编译（Go 1.26+ & Node.js 20+）</summary>

```bash
# CLI 与服务端（纯 Go，CGO_ENABLED=0）
make build              # 构建 bin/mailbox-hub 单文件可执行程序
make run                # 编译并启动服务
make test               # 运行 Go -race 竞态与安全单测
make release            # 交叉编译跨平台 5 个 CLI 单文件到 dist/

# Wails v3 桌面客户端（独立 desktop/ 子模块）
make desktop-dmg                                      # macOS 构建 .app 与 .dmg
./scripts/package-desktop-windows.ps1 -Edition full   # Windows 构建安装版 + 便携 .zip
./scripts/package-desktop-linux.sh full               # Linux 构建 .deb + 便携 .tar.gz
```

</details>

---

## 验证码与查询 API

在 `/tg` 置顶的「验证码速递 Bot」打开「接码连接与审计」（`Alt+I`）或进入「设置 → 安全与 API」，可生成只读令牌 `mht_*`（支持 `Authorization: Bearer`、`X-API-Token` 或 `?token=`）或限定邮箱/域名白名单的零正文子 Bot 令牌 `mhb_*`。长轮询由内存事件直接唤醒。

```bash
# 挂起最多 25 秒等待新验证码（redact=1 仅返回验证码与链接，不返回正文与摘要；支持 Catch-All 与 +别名）
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s&redact=1"
```

<details>
<summary>完整 API 参数、响应示例、子 Bot 零正文接口（/api/bot/v1/*）与自建 CLI 扩展</summary>

#### `GET /api/v1/otp/latest` 查询参数

| 参数 | 说明 |
| --- | --- |
| `to`（或 `email`） | 精确匹配收件地址，支持 Catch-All 子地址与 `+` 别名隔离（回退检查 `X-Original-To` / `Envelope-To` / `Delivered-To`） |
| `sender`（或 `from`） | 按发件人地址或名称关键字匹配，不区分大小写（如 `github`、`openai`） |
| `after_id` | 仅匹配 `id > after_id` 的新邮件，避免并发脚本拿到旧码 |
| `within` | 查找时间范围（默认 `30m`，可传 `5m`、`300`，传 `0` 或 `all` 不限时间） |
| `unread_only` | 传 `1` 时仅匹配未读邮件 |
| `wait` | 长轮询等待时长（如 `25s` 或 `25`，最长 `60s`）；不传或 `0` 则立即返回 |
| `redact` | 传 `1` 时不返回 `snippet` 摘要与正文，仅返回 `otp_code`、`verify_url` 与基础信封字段 |

开启 `redact=1` 的返回示例：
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

#### 其他接口与子 Bot 零正文取码

- **`GET /api/v1/messages`**：查询最近邮件列表，支持 `to`、`sender`、`within`、`only_otp=1`、`unread_only=1`、`redact=1` 与 `limit=10`。
- **子 Bot 零正文接口（`/api/bot/v1/*`）**：在验证码 Bot 发送 `/newbot` 创建白名单令牌 `mhb_*`（仅通过 `Authorization: Bearer` 或 `X-Bot-Token` 请求头鉴权），物理不读取也不返回主题、摘要、正文与附件：
  ```bash
  curl -s -H "Authorization: Bearer mhb_你的子Bot令牌" \
    "http://127.0.0.1:18888/api/bot/v1/otp/wait?to=reg%2B01@catchall.dev&platform=github&wait=25s&consume=1"
  ```
  另提供 `GET /api/bot/v1/getMe`、`GET /api/bot/v1/otp/list` 与 `GET /api/bot/v1/getUpdates?offset=0&timeout=20`。
- **本地自建 CLI 扩展**：官方版默认不内置面向 AI Agent 的读信 CLI 子命令；如需本地自行编译扩展，见 [docs/local-agent-extension.md](docs/local-agent-extension.md)。

</details>

---

## 参考手册

<details>
<summary>快捷键（/ 与 /tg 共用）</summary>

焦点在输入框或中文输入法选词时自动停用：

| 按键 | 适用视图 | 作用 |
| --- | --- | --- |
| `⌘K` / `Ctrl + K` | `/` & `/tg` | 搜索与命令面板（FTS5 全文搜索、复制验证码、切换排版与图片策略） |
| `J` / `K`（或 `Alt + ↓ / ↑`） | `/` & `/tg` | 切换下一封 / 上一封邮件或会话 |
| `C` | `/` & `/tg` | 打开写信窗口 |
| `R` / `A` / `F` | `/` | 回复 / 全部回复 / 转发当前邮件 |
| `S` / `U` | `/` | 切换星标 / 切换已读未读 |
| `#` | `/` | 删除当前邮件（底部显示 5 秒 `Undo` 撤销条） |
| `Alt + I` | `/tg` | 展开或收起右侧发件人历史验证码与附件抽屉（验证码 Bot 中为接码审计） |
| `Alt + B` | `/tg` | 收起或展开左侧会话列表 |

</details>

<details>
<summary>内置邮局预设与批量导入格式</summary>

添加账号时输入邮箱和授权码即可自动匹配服务器；批量导入支持 `邮箱----授权码` 或 `邮箱----授权码----代理地址`（兼容 `ip:port:user:pass`）：

| 默认策略 | 支持的邮局预设 |
| --- | --- |
| **默认走代理** | `Gmail`、`Outlook / Hotmail / Microsoft 365`（原生 OAuth2 自动刷新）、`iCloud Mail`、`Fastmail`、`Yahoo Mail`（含 `yahoo.co.jp`）、`Yandex Mail`、`Zoho Mail`（`.com / .eu / .in / .com.au`） |
| **默认直连（`DIRECT`）** | `QQ 邮箱 / Foxmail`、`网易 163 / 126 / yeah.net / 188.com / vip.163.com / vip.126.com`（含 `IMAP ID`）、`Zoho 中国区`、`腾讯企业邮`、`阿里企业邮`、`飞书企业邮` |
| **自定义 IMAP / SMTP** | 支持任意标准 `SSL/TLS` 自建或域名邮局，可按账号单独覆盖 SMTP 与代理 |

</details>

<details>
<summary>CLI 启动参数与环境变量</summary>

| `serve` 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP 监听地址（默认开启本机回环守卫；非本机访问需打开局域网开关或加 `--require-auth`） |
| `--port` | `18888` | HTTP 监听端口（传 `0` 自动分配空闲端口并写入 `runtime.json`） |
| `--data-dir` | `~/.mailbox-hub` | SQLite 数据库、主密钥与附件缓存目录 |
| `--open` | `false` | 启动后自动用默认浏览器打开页面 |
| `--require-auth` | `false` | 所有请求均要求验证口令；公网反代必加，Docker 镜像默认开启 |
| `--auto-port-fallback` | `false` | 端口被占用时自动改用其他空闲端口 |
| `--disable-keychain` | `false` | 不使用 macOS 钥匙串，仅使用数据目录下 `0600` 的 `.master.key` |

| 环境变量 | 说明 |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | 初始访问口令（`--require-auth` 与 Docker 模式下必填） |
| `MAILBOX_MASTER_KEY` | 自定义 AES-256-GCM 主密钥（不设时自动存入系统 Keychain 或 `0600` `.master.key`） |
| `MAILBOX_TRUSTED_PROXIES` | 自定义可信反代 IP/CIDR 列表（仅限回环、私网、IPv6 ULA 或 Tailscale 网段） |
| `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` | 默认代理地址（兼容小写，也可在网页设置单独指定海外邮箱代理） |
| `PUID` / `PGID` | Docker 容器运行用户 UID/GID（未设时自动匹配宿主机 `/data` 目录属主） |

</details>

---

## 社区与开源协议

感谢 [LINUX DO 社区](https://linux.do/) 的技术交流与支持。本项目基于 [MIT License](LICENSE) 发布，欢迎自行部署、审阅代码或提交 Issue / PR。
