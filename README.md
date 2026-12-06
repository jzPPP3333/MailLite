# MailLite · 轻量多邮箱实时对话看信与隐私接码终端

<p align="left">
  <img src="web/public/icon.svg" width="76" height="76" alt="MailLite Logo" />
</p>

<p align="left">
  <a href="https://github.com/jzPPP3333/MailLite/releases/latest"><img src="https://img.shields.io/github/v/release/jzPPP3333/MailLite?style=flat-square&label=Release&color=2563eb" alt="GitHub Release" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/actions"><img src="https://img.shields.io/github/actions/workflow/status/jzPPP3333/MailLite/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" /></a>
  <a href="https://github.com/jzPPP3333/MailLite/pkgs/container/maillite"><img src="https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-0ea5e9?style=flat-square&logo=docker&logoColor=white" alt="GHCR Multi-Arch" /></a>
  <img src="https://img.shields.io/badge/Go-1.26%2B%20(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Pure Go" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jzPPP3333/MailLite?style=flat-square&color=10b981" alt="License" /></a>
  <a href="https://linux.do/"><img src="https://img.shields.io/badge/Community-LINUX%20DO-ffb003?style=flat-square&logo=linux&logoColor=white" alt="LINUX DO Community" /></a>
</p>

<p align="left">
  <strong>零 AI 读信 · 零遥测外发 · 纯 Go 单文件（无 CGO） · TeleMail 聊天气泡看信 · 手机扫码 PWA 与脚本 0ms 接码</strong>
</p>

<p align="left">
  <strong>简体中文</strong> | <a href="README.en.md">English</a>
  &nbsp;·&nbsp;
  <a href="#-双版本发行按需选择安全与功能边界">双版本选型</a> ·
  <a href="#-核心特性">核心特性</a> ·
  <a href="#-快速开始">快速开始</a> ·
  <a href="#-自动化脚本零延迟接码-api">接码 API</a> ·
  <a href="#-内置邮箱预设与智能分流">邮箱预设</a> ·
  <a href="#-命令行参数与环境变量">配置参考</a>
</p>

---

**MailLite** 是一款面向多邮箱重度用户、独立开发者与自动化测试场景的**纯本地、隐私优先、超轻量多邮箱实时收件与验证码聚合终端**。

无需忍受动辄数百 MB 内存的 Electron 客户端、无需折腾域名自建临时接码站，也不必担心私人账单与验证码被上传给云端大模型——MailLite 编译后仅为一个 **约 13~14 MB 的零依赖单文件可执行程序**（内嵌 React 前端 + 纯 Go SQLite WAL/FTS5 引擎），同时常驻数十个邮箱内存占用仅 **30~50 MB**。

### 🖥️ 界面预览

| 💬 Full 双向 `TeleMail`（`/tg`）对话与回信 | 📥 经典三栏高效收件工作台（`/`） | 🌱 Lite 多邮箱只读 `TeleMail`（`/tg` 默认首屏） |
| :---: | :---: | :---: |
| ![TeleMail 对话流看信](docs/screenshots/telemail-chat.webp) | ![经典三栏收件台](docs/screenshots/classic-workbench.webp) | ![Lite 多邮箱聚合 TeleMail](docs/screenshots/lite-telemail-v2.webp) |

---

## 📦 双版本发行：按需选择安全与功能边界

每次 Release 均通过**编译期物理裁剪**（Go Build Tag `-tags lite` + 前端 Tree-Shaking）同步构建两个独立单文件版本（架构细节与验证方式见 [EDITIONS.md](EDITIONS.md)）：

| 发行版本 | 适用人群与界面形态 | 包含能力 | 编译期物理剥离模块 |
| --- | --- | --- | --- |
| **🌱 Lite 多邮箱聚合收件版**<br>`maillite-lite-*` | **多邮箱聚合只收信 / 安全洁癖专用**<br>清爽双视图工作台（`/` 三栏 + **`/tg` 类 TG 对话/频道台**），二进制仅连接你配置的 IMAP 邮局 | 多邮箱 `IMAP IDLE` 秒级收信、垃圾箱防漏巡检、国内外智能代理分流、**`TeleMail (/tg)` 气泡流与多邮箱筛选胶囊**、本地提码/提确认链接、反追踪沙箱、手机扫码 PWA、`?wait=25s` 接码 API | 彻底移除 `SMTP 发信`、`在线翻译`、`Bark 推送`、`Telegram Bot` 源码与外发路由 |
| **🚀 Full 完整功能版**<br>`maillite-full-*` | **主力日常 / 全场景看信回信与移动秒推**<br>海蓝双视图旗舰工作台（`/` + `/tg`） | Lite 版全部能力 + **`TeleMail (/tg)` 底部输入框 SMTP 双向回信/发附件** + **原位排版双语翻译（含本地敏感凭据遮罩）** + **iOS Bark 锁屏自动拷码** + **TG Bot `/otp` 查码** + **TOTP 2FA** | 无裁剪（后台自动预翻译默认关闭，支持一键总开关彻底禁用在线翻译） |

> 💡 **一行命令自验 Lite 版纯净度**：
> ```bash
> strings ./maillite-lite-* | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)" || echo "CLEAN: 零外发模块残留"
> ```

---

## ✨ 核心特性

### 1. 💬 独创 `TeleMail`（`/tg`）即时通讯式看信（Lite 只读 / Full 双向，双版本核心特色）
除了经典高效的三栏收件工作台（`/`），**Lite 版与 Full 版均原生标配完整的 Telegram 风格对话/频道界面（`/tg`）**：
- **专为多邮箱聚合看信打造**：自动按发件人跨多邮箱将邮件聚合为聊天气泡（直观显示 `跨 N 邮箱` 标识、顶部横向多邮箱筛选胶囊一键秒切、气泡内一键复制收件邮箱），亦可切换为按收件号排列的「邮箱频道」视图，支持**聊天气泡 ⇄ 邮件卡片**双视图切换、会话置顶、静音免打扰与归档夹折叠。
- **People / Feeds 智能分类、自定义文件夹与一分钟分拣**：内置 `全部 / 人物（People） / 通知（Feeds）` 智能分类胶囊、**Telegram 风格自定义会话文件夹**（支持指定联系人、整个收件邮箱或 `@stripe.com` / `*.edu.cn` 域名通配规则）及多维度场景排序（时间 / 智能场景 / 未读优先 / 往来封数），配合**一分钟快速分拣弹层**一键清理陈旧验证码与折叠营销动态（带毛玻璃 Toast 一键撤销）。
- **`⌘K` 全局命令面板与联系人透视抽屉**：支持 `⌘K / Ctrl+K` 聚光灯全文检索与快捷指令跳转，点击会话顶栏或按 `Alt+I` 即可展开右侧**联系人透视侧栏**，集中调阅该发件人的历史验证码与往来附件。
- **置顶「验证码速递 Bot」**：离线规则引擎精准提取 **4~8 位中英文验证码**（兼容英文句末句号边界）与 **Magic Link 注册确认链接**，列表页一键复制验证码或直拷确认链接至防关联浏览器。
- **按版本精准定界**：`Lite` 版采用**只读广播频道底栏**（零发信框、零外发风险），`Full` 版额外提供底部聊天输入框直接 **SMTP 回复 / 发送附件**。

### 2. 🛡️ 可审计的本地隐私与安全架构
针对「邮箱内含验证码、密码重置链接与私人账单，不敢交给 AI 或第三方云端」的核心痛点，从底层消除泄露面：
- **零大模型 · 零遥测埋点**：代码库不含任何第三方 AI SDK 或统计脚本；验证码提取、链接识别与全文检索（SQLite FTS5）**100% 在本地离线完成**。
- **HTML 安全隔离与一键反追踪控制**：三栏视图采用无脚本隔离 `iframe`（禁用 `allow-same-origin` + 严格 CSP），TeleMail 气泡流采用白名单 DOM 重建 + `contain: content` 封闭式 Shadow DOM 原生富文本直出（全站跨源 `no-referrer` 保护，支持「原信排版 / 自适应富文本 / 纯文本」三态默认偏好，并可一键切换全局或单封屏蔽外链图片、CSS `image-set`/`url()` 追踪像素与远程字体）。
- **翻译前本地占位脱敏**：手动触发「译为中文 / 双语对照」时，先在本地将验证码、带参私密 URL 与长 Token 替换为 `[[MHS_0]]` 占位符，仅发送普通文本翻译并在本地还原；对安全验证邮件硬性跳过自动预译。
- **AES-256-GCM 凭据保险箱 + 反代网关防护**：邮箱授权码、访问口令、TOTP 密钥及推送/API Token 全部经 **AES-256-GCM** 加密存储（macOS 优先写入系统 Keychain，Linux / Windows / Docker 持久化于 `0600` 主密钥或环境变量）；HTTP 层内置 **DNS Rebinding 主机头校验**、**CSRF 同源守卫**、**Cloudflare 边缘网段校验与真实客户端 IP 穿透（防伪造 `CF-Connecting-IP` 绕过锁定、防本机 `cloudflared` 回环隧道免密穿透、兼容 `Cf-Visitor` HTTPS 识别）** 以及 **防时序攻击 + IP 失败锁定限流**。

### 3. 🌐 国内外邮箱智能代理分流 & 垃圾箱防漏巡检
- **防连接超时 + 防异地风控冻结**：`Gmail / Outlook / iCloud / Fastmail` 等海外邮局自动走 HTTP / SOCKS5 代理（支持一键扫描本机 Clash / Surge / v2ray 端口并测速）；`QQ / 163 / 126 / 腾讯阿里飞书企邮` **强制直连（`DIRECT`）**，避免挂代理登录触发异地风控导致授权码失效；内置网易 **RFC 2971 `IMAP ID`** 握手防 `Unsafe Login` 报错。
- **无损未读状态 + Spam 防漏码**：全程采用 `BODY.PEEK[]` 只读拉取，绝不改写原邮箱未读标记；独立维持 `IMAP IDLE` 秒级推送长连接，并每 2 分钟低开销巡检 `[Gmail]/Spam`、`Junk`、`垃圾邮件` 文件夹，自动捞回误入垃圾箱的验证码。
- **新老账号通用全量倒序回填（断点续传 + 新信抢占）**：支持在添加/导入时直接选择「全部邮件」，或对已接入存量老账号一键补拉全部收件箱历史邮件；采用滑动序号窗口与 UID 差集**由近及远倒序分批静默入库**（不触发历史通知轰炸、不阻塞实时验证码插队秒收，断网或重启后自动断点续传），配合 `sender_key` 持久化复合索引在数万封邮件规模下依然保持毫秒级检索。

### 4. 📱 原生级手机端体验（扫码免密配对 + PWA + 双通道秒推）
- **一次性二维码安全配对**：电脑端进入「设置 → 手机与推送 → 生成扫码登录」，手机相机扫码即获 30 天动态 `HMAC-SHA256` 会话（纯标准库生成 SVG 二维码，仅含 120 秒即焚随机票据，不暴露明文口令；支持一键吊销全部外部设备会话）。
- **移动端专属 PWA 优化**：完整适配高清主屏图标、`100dvh` 动态视口、灵动岛/底部安全区及**边缘右滑返回会话列表手势**。
- **iOS Bark & Telegram Bot 联动（Full 版）**：支持 **Bark 锁屏下拉自动复制验证码**，以及 **Telegram Bot 实时推送 + `/otp`、`/latest`、`/status` 双向指令查码**。

---

## 🚀 快速开始

### 方式一：命令行一键安装 / Homebrew / 单文件下载（桌面端首选）

**1. 一行命令自动验签安装（macOS / Linux，自动识别 `arm64`/`amd64` 并强制核验官方 `SHA256SUMS.txt`）**：

```bash
# 安装 Full 完整功能版（默认装入 /usr/local/bin 或 ~/.local/bin）
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh

# 或安装 Lite 多邮箱只读聚合版
curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --lite

# 启动并打开浏览器（Web 面板自动识别中英文并支持顶栏 EN/中文 一键切换）
maillite serve --open
```

**2. Homebrew 安装（macOS & Linuxbrew）**：

```bash
brew tap jzPPP3333/maillite https://github.com/jzPPP3333/MailLite
brew install maillite          # 或安装只读版: brew install maillite-lite
brew services start maillite   # 可选：注册后台常驻服务
```

**3. 手动下载预编译单文件（Windows / macOS / Linux 离线环境）**：

前往 [**GitHub Releases**](https://github.com/jzPPP3333/MailLite/releases/latest) 下载对应系统的 `maillite-full-*` 或 `maillite-lite-*` 压缩包，解压即可直接运行（无需安装 Node.js、Go 或外部数据库）：

```bash
# 以 macOS Apple Silicon (Full 版) 为例
tar -xzf maillite-full-v1.1.0-darwin-arm64.tar.gz
chmod +x maillite-full-darwin-arm64
xattr -cr maillite-full-darwin-arm64   # macOS 首次运行如遇未签名拦截可执行此行放行

# 启动服务并自动打开默认浏览器 (默认监听 127.0.0.1:18888)
./maillite-full-darwin-arm64 serve --open
```

> **macOS 开机后台静默自启（LaunchAgent）与版本更新**：
> ```bash
> ./maillite-full-darwin-arm64 service install     # 注册并启动后台常驻服务
> ./maillite-full-darwin-arm64 service status      # 查看运行状态
> ./maillite-full-darwin-arm64 service uninstall   # 卸载后台服务
> ./maillite-full-darwin-arm64 update --check      # 手动检查更新（不加 --check 则自动验签 SHA256SUMS.txt 升级；Web 面板亦内置检查与一键更新按钮）
> ```

### 方式二：Docker / Docker Compose 一键部署（NAS / 云服务器推荐，支持 `amd64` + `arm64`）

可直接拉取 GHCR 多架构预构建镜像秒级启动（无需克隆源码或本地编译）：

```bash
# 一行启动 Full 完整功能版（若选 Lite 极简纯收件版，将 :latest 换为 :lite 即可）
docker run -d --name maillite --restart unless-stopped \
  -p 18888:18888 \
  -e TZ=Asia/Shanghai \
  -e MAILBOX_ACCESS_PIN="你的安全口令" \
  -v ./maillite-data:/data \
  ghcr.io/jzppp3333/maillite:latest
```

或使用仓库内置的 Docker Compose 编排文件：

```bash
git clone https://github.com/jzPPP3333/MailLite.git
cd MailLite

# 选项 A：拉取/启动 Full 完整功能版
MAILBOX_ACCESS_PIN="你的安全口令" docker compose up -d

# 选项 B：拉取/启动 Lite 极简纯收件版（编译期物理移除发信/翻译/外部推送模块）
MAILBOX_ACCESS_PIN="你的安全口令" docker compose -f docker-compose.lite.yml up -d
```

启动后访问 `http://服务器IP:18888`（或直接访问 `http://服务器IP:18888/tg` 进入双版本标配的 TeleMail 对话/频道界面）。

> 🌐 **Cloudflare Tunnel (`cloudflared`) / Nginx / Caddy 反代暴露指南**：
> 1. **绑定本机回环 + 启用强鉴权**：通过 `cloudflared` 或同机反代暴露公网时，建议仅映射回环端口（Docker 改用 `-p 127.0.0.1:18888:18888`，二进制启动加 `--host 127.0.0.1 --require-auth` 并设置 `MAILBOX_ACCESS_PIN`），再将隧道指向 `http://127.0.0.1:18888`，并在「设置 → 安全与 API」开启 **TOTP 动态两步验证 (2FA)**：
>    ```bash
>    MAILBOX_ACCESS_PIN="你的强口令" maillite serve --host 127.0.0.1 --port 18888 --require-auth
>    cloudflared tunnel --url http://127.0.0.1:18888
>    ```
> 2. **防误锁 `cloudflared` 内网 IP & 防隧道免密绕过**：MailLite 原生识别可信反代的 `CF-Connecting-IP`、`X-Forwarded-For`、`X-Real-IP` 与 `Cf-Visitor`（HTTPS Cookie 自动加 `Secure`），并内置 Cloudflare 官方边缘网段校验——公网扫描器输错 5 次 PIN 只会封禁**攻击者真实公网 IP** 10 分钟，绝不会把 `cloudflared` 或反代容器自身锁死；即使桌面端忘记加 `--require-auth`，一旦检测到隧道转发头也会强制拦截免密回环访问。

### 方式三：从源码构建（需 Node.js 20+ 与 Go 1.26+）

```bash
# 同时编译 Lite 版 (bin/mailbox-hub-lite) 与 Full 版 (bin/mailbox-hub)
make build-both

# 编译并运行 Full 完整功能版 / Lite 极简纯收件版
make run
make run-lite

# 运行 Full + Lite 双模式竞态单元测试
make test

# 交叉编译全平台 (macOS / Linux / Windows) 共 10 个发行二进制至 dist/
make release-all
```

---

## ⚡ 自动化脚本零延迟接码 API

专为 Playwright / Puppeteer / Python 自动化测试打造，采用独立只读 API Token 鉴权（在「设置 → 安全与 API」中一键生成 `mht_*` 令牌），支持基于内存事件总线的 **`0ms` 阻塞等待即时唤醒**——新邮件到达瞬间立即返回，告别睡眠轮询延迟：

### 1. 挂起等待最新验证码 / 确认链接：`GET /api/v1/otp/latest`

```bash
# 场景 A（直连单邮箱）：最多挂起 25 秒，等待 dev@example.com 收到来自 github 且晚于 id=120 的新验证码，到达瞬间 0ms 返回
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s"

# 场景 B（Catch-All 泛域名路由 / +别名并发接码）：*@catchall.dev 统一转发至主邮箱 master@gmail.com，按子地址精准取码防串号
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=reg%2B01@catchall.dev&sender=github&after_id=120&wait=25s"
```

| 查询参数 | 说明 |
| --- | --- |
| `to`（或 `email`） | 按目标收件邮箱精确过滤（原生支持 **Catch-All 泛域名子地址**与 `+` 别名边界匹配防串码，如查 `1@catchall.dev` 绝不误命中 `21@catchall.dev`；支持回退解析 `X-Original-To` / `Envelope-To` / `Delivered-To`，并在返回 `to_address` 及推送通知中优先回显实际收件子地址） |
| `sender`（或 `from`） | 按发件人邮箱或名称模糊匹配（如 `github`、`openai`，可选） |
| `after_id` | 仅匹配消息 ID 大于该值的新邮件，防止脚本并发/重试时误读上一轮旧验证码 |
| `within` | 时间窗口过滤（默认 `30m`，支持 `5m`、`300` 秒等；传 `0` 或 `all` 不限时间） |
| `unread_only` | 传 `1` 时仅匹配未读邮件 |
| `wait` | 阻塞等待时长（如 `25s` 或 `25`，上限 `60s`）；留空或 `0` 则立即返回当前结果 |

> 🔑 **鉴权方式**：支持请求头 `Authorization: Bearer mht_xxx`、`X-API-Token: mht_xxx` 或 URL 参数 `?token=mht_xxx`。

返回 JSON 示例（以 Catch-All 泛域名转发为例，`account_email` 标识实际收信主邮箱，`to_address` 优先回显命中的目标子地址）：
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

### 2. 批量拉取最近收件列表：`GET /api/v1/messages`

支持参数 `to`、`sender`、`within`、`only_otp=1`、`unread_only=1`、`limit=10`，适合脚本批量巡检收件摘要。

---

## 📬 内置邮箱预设与智能分流

支持按行粘贴 `邮箱地址----应用专用密码/授权码` **一键批量导入数十个账号**并并发检测连通性，内置主流服务商最佳分流策略与官方授权码直达指引：

- **🌐 默认自动走代理（防连接超时）**：`Gmail`、`Outlook / Hotmail`、`iCloud Mail`、`Fastmail`、`Yahoo Mail`、`Yandex Mail`、`Zoho Mail`
- **🏠 默认强制 `DIRECT` 直连（防异地登录风控）**：`QQ 邮箱 / Foxmail`、`网易 163 / 126 / yeah.net`（内置 RFC 2971 握手）、`腾讯企业邮箱`、`阿里企业邮箱`、`飞书企业邮箱`
- **🔧 自定义标准邮局**：支持接入任意自建邮局或标准 `IMAP SSL/TLS` 域名邮箱，每个账号均可单独覆盖代理策略。

---

## ⚙️ 命令行参数与环境变量

### `serve` 运行参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--host` | `0.0.0.0` | HTTP 监听地址（默认仅放行 `127.0.0.1` 回环请求，外部设备需在设置中开启局域网开关或启用 `--require-auth`） |
| `--port` | `18888` | HTTP 监听端口 |
| `--data-dir` | `~/.mailbox-hub` | 加密 SQLite 数据库、主密钥与附件缓存目录 |
| `--open` | `false` | 启动后自动在系统默认浏览器中打开面板 |
| `--require-auth` | `false` | **公网 / 反代模式必加**：强制所有请求（含本机 Nginx / Caddy 回环反代）通过口令鉴权（Docker 镜像默认已开启） |

### 环境变量

| 环境变量 | 说明 |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | 初始外部/云端访问口令（数据库尚未配置口令时自动生效；`--require-auth` 模式下必填） |
| `MAILBOX_MASTER_KEY` | 自定义 AES-256-GCM 主加密密钥（未指定时：macOS 存入系统 Keychain，Linux / Windows / Docker 自动生成 `0600` `.master.key`） |
| `MAILBOX_TRUSTED_PROXIES` | 额外可信反向代理对端 IP 或 CIDR 白名单（逗号分隔，如 `192.168.1.2,10.0.0.0/8`）。`--require-auth` / Docker 模式下默认已自动信任本机回环、RFC1918 私网、IPv6 ULA、Tailscale 及 Cloudflare 官方边缘网段；桌面非 `--require-auth` 模式默认仅信任回环与 Tailscale（防局域网伪造转发头），跨机局域网反代时可通过此变量显式放行 |
| `HTTPS_PROXY` / `ALL_PROXY` | 系统默认代理候选识别（也可在 Web 设置页内独立配置海外邮箱专用代理） |

---

## 🤝 社区认可与致谢

本开源项目已链接并认可 [LINUX DO 社区](https://linux.do/)，感谢社区为开发者提供真诚、友善、专业的技术交流与开源分享平台。

---

## 📄 开源协议

本项目基于 [MIT License](LICENSE) 开源发布，欢迎自由自托管、审计源码与提交 Issue / PR。
