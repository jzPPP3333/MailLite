<div align="center">

<p>
  <img src="web/public/icon.svg" width="108" height="108" alt="MailLite Logo" />
</p>

<h1>MailLite</h1>

<p><strong>本地多邮箱收发与验证码工具</strong></p>

<p>纯 Go 单文件服务端 · macOS / Windows / Linux 桌面端 · 无 AI 读信 · 无遥测</p>

<p>
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO" /></a>
</p>

<p>
  <a href="#功能">功能</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#接码-api">接码 API</a> ·
  <a href="#参考">参考</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

<p>
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

<br />

<p>
  <img src="docs/screenshots/classic-workbench-v1.3.13.webp" width="49%" alt="三栏收件视图" />
  <img src="docs/screenshots/telemail-otp-bot-v1.3.13.webp" width="49%" alt="TeleMail 对话视图" />
</p>

<p>
  <sub>左：三栏收件视图（<code>/</code>） · 右：<code>TeleMail</code> 对话视图（<code>/tg</code>）与接码审计</sub>
</p>

</div>

MailLite 是运行在本地的多邮箱管理与验证码聚合工具。服务端编译后为约 14～15 MB 的纯 Go 单文件（内置 React 前端与 SQLite FTS5 全文检索），同时挂几十个 IMAP 邮箱通常占 30～50 MB 内存；另提供 Wails v3 三端桌面客户端与 Docker 镜像，所有凭据与邮件均加密保存在本地。

---

## 功能

- **双视图收发（`/` 与 `/tg`）**：三栏收件列表与按发件人归并的 `TeleMail` 对话视图随时切换，支持收件/已发/垃圾分箱、一键已读、批量多选、写信回复、附件灯箱与 5 秒撤销删除。
- **跨平台桌面端（Wails v3）**：支持 `Local`（内置内核）、`Attach`（接管本机 CLI）与 `Remote`（连接 NAS/Docker）实时切换，内置托盘未读提示、一键拷码与系统通知。
- **本地隐私与防追踪**：纯本地正则提取 4～8 位验证码与确认链接，不接入大模型 SDK；HTML 正文隔离渲染并拦截追踪像素，翻译前本地打码，支持 `AES-256-GCM` 凭据加密与 `.mlbak` 备份导出。
- **分流代理与多端接码**：海外邮局默认走代理、国内直连，支持单账号独立代理失败即阻断；使用 `BODY.PEEK[]` 保留原未读状态，支持扫码 PWA、Bark、Telegram Bot 与脱敏接码 API。

---

## 快速开始

### 桌面端

前往 [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases/latest) 下载安装包：

| 平台 | 安装包 | 说明 |
| --- | --- | --- |
| **macOS**（11.0+） | `MailLite-Full-*-macos-arm64.dmg` / `x64.dmg` | 拖入 `Applications`；首次未签名拦截可运行 `xattr -cr "/Applications/MailLite.app"` |
| **Windows**（10/11 x64） | `MailLite-Full-*-windows-x64-setup.exe` / `portable.zip` | 便携版自带 `maillite.portable`，数据存放在同级 `./data/` |
| **Linux**（x86_64） | `MailLite-Full-*-linux-amd64.deb` / `portable.tar.gz` | Ubuntu 24.04+ 可用 `sudo apt install ./MailLite-Full-*.deb` |

### CLI / Homebrew

```bash
# 一键安装（macOS / Linux，自动校验 SHA256SUMS.txt）
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
maillite serve --open

# Homebrew（macOS & Linuxbrew）
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite && brew services start maillite
```

<details>
<summary>手动安装与自更新</summary>

```bash
tar -xzf maillite-full-v1.3.18-darwin-arm64.tar.gz && chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64
./maillite-full-darwin-arm64 serve --open        # 默认监听 18888（仅允许本机回环直连）
./maillite-full-darwin-arm64 service install     # macOS LaunchAgent：install | status | uninstall
./maillite-full-darwin-arm64 update --check      # 去掉 --check 则验签并原地更新
```

</details>

### Docker / NAS

自动识别宿主机 `/data` 目录 `UID:GID` 降权运行，兼容飞牛云、群晖、绿联、Unraid，桌面端可通过 `Remote` 模式连接。

```bash
docker run -d --name maillite --restart unless-stopped -p 18888:18888 \
  -e TZ=Asia/Shanghai -e MAILBOX_ACCESS_PIN="你的口令" -v ./maillite-data:/data ghcr.io/jzppp3333/maillite:latest

# 或使用 Docker Compose
MAILBOX_ACCESS_PIN="你的口令" docker compose up -d
```

<details>
<summary>反向代理配置</summary>

1. 仅监听本机回环并开启口令验证（Docker 用 `-p 127.0.0.1:18888:18888`；CLI 加 `--host 127.0.0.1 --require-auth` 并设 `MAILBOX_ACCESS_PIN`），公网暴露建议启用 TOTP 两步验证。
2. 服务端自动校验 Cloudflare 边缘网段与可信转发头（`CF-Connecting-IP`、`X-Forwarded-For`、`X-Real-IP`），连续输错 5 次仅冷却对应公网 IP 10 分钟。
3. `/api/events` 内置 20 秒心跳；若外层套了 Cloudflare Access，请将 `/manifest.webmanifest`、`/tg-manifest.webmanifest`、`/icon*`、`/tg-icon*` 设为 `Bypass`。

</details>

<details>
<summary>源码编译</summary>

```bash
# CLI 与服务端（Go 1.26+ & Node.js 20+，CGO_ENABLED=0）
make build              # 构建 bin/mailbox-hub 单文件
make test               # 运行 Go -race 竞态与安全单测
make release            # 交叉编译 5 个跨平台 CLI 单文件到 dist/

# Wails v3 桌面端
make desktop-dmg                                      # macOS .app 与 .dmg
./scripts/package-desktop-windows.ps1 -Edition full   # Windows 安装版 + 便携 .zip
./scripts/package-desktop-linux.sh full               # Linux .deb + 便携 .tar.gz
```

</details>

---

## 接码 API

在 `/tg` 的「验证码速递 Bot」打开「接码连接与审计」（`Alt+I`）或进入「设置 → 安全与 API」，可签发只读令牌 `mht_*` 或限定邮箱/域名白名单的零正文子 Bot 令牌 `mhb_*`。

```bash
# 挂起最多 25 秒等待新验证码（redact=1 仅返回验证码、确认链接与基础信封头）
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s&redact=1"
```

<details>
<summary>参数与子 Bot 接口</summary>

| 参数 | 说明 |
| --- | --- |
| `to`（或 `email`） | 精确匹配收件地址，支持 Catch-All 子地址与 `+` 别名隔离 |
| `sender`（或 `from`） | 按发件人地址或名称关键字匹配（如 `github`、`openai`） |
| `after_id` | 仅匹配 `id > after_id` 的新邮件，避免并发脚本读到旧码 |
| `within` | 查找时间范围（默认 `30m`，传 `0` 或 `all` 不限时间） |
| `unread_only` | 传 `1` 时仅匹配未读邮件 |
| `wait` | 长轮询等待秒数（如 `25s`，最长 `60s`） |
| `redact` | 传 `1` 时剥离摘要与正文，仅返回 `otp_code`、`verify_url` 与信封元数据 |

- **`GET /api/v1/messages`**：查询最近邮件列表，支持 `to`、`sender`、`within`、`only_otp=1`、`unread_only=1`、`redact=1` 与 `limit=10`。
- **子 Bot 零正文接口（`/api/bot/v1/*`）**：在验证码 Bot 发送 `/newbot` 创建 `mhb_*` 令牌（仅支持 `Authorization: Bearer` 或 `X-Bot-Token` 请求头），不读取也不返回主题、正文与附件：
  ```bash
  curl -s -H "Authorization: Bearer mhb_你的子Bot令牌" \
    "http://127.0.0.1:18888/api/bot/v1/otp/wait?to=reg%2B01@catchall.dev&platform=github&wait=25s&consume=1"
  ```
- **本地 CLI 扩展**：如需自行编译本地 CLI 钩子，见 [docs/local-agent-extension.md](docs/local-agent-extension.md)。

</details>

---

## 参考

<details>
<summary>快捷键</summary>

焦点在输入框或输入法组词时自动避让：

| 按键 | 适用范围 | 作用 |
| --- | --- | --- |
| `⌘K` / `Ctrl + K` | `/` & `/tg` | 搜索与命令面板（FTS5 全文搜索、复制验证码、切换排版与外链图） |
| `J` / `K` | `/` & `/tg` | 切换下一封 / 上一封邮件或会话 |
| `C` | `/` & `/tg` | 打开写信窗口 |
| `R` / `A` / `F` | `/` | 回复 / 全部回复 / 转发当前邮件 |
| `S` / `U` / `#` | `/` | 星标 / 已读未读 / 删除（5 秒撤销） |
| `Alt + I` / `Alt + B` | `/tg` | 切换右侧抽屉 / 切换左侧会话栏 |

</details>

<details>
<summary>邮局预设与导入</summary>

批量导入支持 `邮箱----授权码` 或 `邮箱----授权码----代理地址`（兼容 `ip:port:user:pass`）：

| 默认策略 | 内置预设 |
| --- | --- |
| **默认走代理** | `Gmail`、`Outlook / Hotmail / Microsoft 365`（原生 OAuth2 自动续期）、`iCloud Mail`、`Fastmail`、`Yahoo Mail`、`Yandex Mail`、`Zoho Mail` |
| **默认直连** | `QQ 邮箱 / Foxmail`、`网易 163 / 126 / yeah.net / 188.com / vip`、`Zoho 中国区`、`腾讯企业邮`、`阿里企业邮`、`飞书企业邮` |
| **自定义服务** | 支持任意标准 `SSL/TLS` IMAP / SMTP，可按账号单独覆盖代理与服务器 |

</details>

<details>
<summary>启动参数与环境变量</summary>

| `serve` 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--host` / `--port` | `0.0.0.0` / `18888` | HTTP 监听地址与端口（默认开启本机回环守卫；`--port 0` 自动分配空闲端口） |
| `--data-dir` | `~/.mailbox-hub` | 加密数据库、主密钥与附件缓存目录 |
| `--open` | `false` | 启动后自动在浏览器打开页面 |
| `--require-auth` | `false` | 强制所有请求校验口令（公网反代必加，Docker 默认开启） |
| `--auto-port-fallback` | `false` | 端口占用时自动回退至空闲端口 |
| `--disable-keychain` | `false` | 跳过系统钥匙串，仅使用数据目录 `0600` `.master.key` |

| 环境变量 | 说明 |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | 初始访问口令（`--require-auth` 与 Docker 必填） |
| `MAILBOX_MASTER_KEY` | 自定义 AES-256-GCM 主密钥 |
| `MAILBOX_TRUSTED_PROXIES` | 可信反代网段列表（用于提取真实客户端 IP） |
| `HTTP_PROXY` / `ALL_PROXY` | 默认代理地址（也可在界面设置单独配置海外邮箱代理） |
| `PUID` / `PGID` | Docker 容器运行 UID/GID（未设时自动匹配 `/data` 属主） |

</details>

---

## 协议

感谢 [LINUX DO 社区](https://linux.do/) 的交流与支持；无发信与外联模块的只读衍生版对比见 [EDITIONS.md](EDITIONS.md)。本项目基于 [MIT License](LICENSE) 发布。
