# MailLite · 轻量多邮箱实时对话看信与隐私接码终端

<p align="left">
  <img src="web/public/icon.svg" width="72" height="72" alt="MailLite Logo" />
</p>

<p align="left">
  <strong>零 AI 读信 · 零敏感外发 · 纯 Go 单文件（无 CGO） · TeleMail 聊天气泡看信 · 手机扫码 PWA 与脚本 0ms 接码</strong>
</p>

**MailLite** 是一款专为多邮箱重度用户、独立开发者与自动化测试打造的**纯本地隐私优先、极致轻量的多邮箱实时收件与验证码聚合器**。

不同于动辄数百 MB 的 Electron 客户端、需要配置域名的临时接码站，或将私人邮件喂给云端大模型的 AI 邮箱助手，MailLite 编译后仅为一个 **约 13~14MB 的单文件可执行程序**（嵌入式 React 前端 + 纯 Go SQLite WAL/FTS5），常驻数十个邮箱内存仅占 **30~50 MB**。

---

## 📦 双版本同步发行：按需选择你的安全与功能边界

每次发布均通过编译期物理裁剪同步提供两个独立版本（详见 [EDITIONS.md](EDITIONS.md)）：

| 发行版本 | 定位与适用场景 | 核心包含能力 | 编译期物理移除项 |
| --- | --- | --- | --- |
| **🌱 Lite 极简纯收件版**<br>`maillite-lite-*` | **安全洁癖 / 纯收信接码专用**<br>翠绿极简风单界面（Gzip JS 仅 `98.9 KB`），**零第三方外联代码** | 多邮箱 IMAP IDLE 秒级只读收信、垃圾箱防漏巡检、国内外代理分流、极简收件台、本地提码/提确认链接、反追踪沙箱、单页极简设置、手机扫码 PWA、`?wait=25s` 接码 API | 物理剥离 `TeleMail (/tg) 聊天室`、`SMTP 发信`、`在线翻译`、`Bark 推送`、`Telegram Bot` 代码与 UI |
| **🚀 Full 完整功能版**<br>`maillite-full-*` | **主力日常 / 全场景看信回信与移动秒推**<br>海蓝双界面旗舰工作台 | 包含 Lite 版全部能力 + **独创 `TeleMail (/tg)` 聊天气泡看信与双向 SMTP 回信发附件** + **原位排版双语翻译（含本地敏感凭据遮罩）** + **iOS Bark 锁屏自动拷码** + **TG Bot `/otp` 双向查码** + **TOTP 2FA** | 无裁剪（在线翻译默认关闭静默预译，支持一键总开关禁用） |

---

## ✨ 五大差异化亮点

### 1. 💬 独创 `TeleMail`（`/tg`）即时通讯式看信与回信体验
除了经典三栏高效收件台（`/`），内置完整的 **Telegram 对话流界面（`/tg`）**：
- 自动按发件人聚合往来邮件为聊天气泡，置顶虚拟 **「🔑 验证码速递 Bot」**，列表页一键秒拷验证码；
- 原生识别 **4~8 位中英文验证码** 与 **Magic Link 注册确认链接**（支持直开或一键复制进防关联浏览器）；
- 支持会话置顶、静音、归档折叠，以及底部输入框直接通过 **SMTP 双向回信与发附件**。

### 2. 🛡️ 零 AI 读信 · 零静默外发 · 军规级隐私防线
针对社区高度关注的「邮件含验证码、账单、重置链接等核心隐私，AI 读信可能泄密」痛点，MailLite 从架构层彻底杜绝隐私泄露：
- **零大模型 / 零遥测**：代码库完全不含任何 OpenAI / Claude 等第三方 AI SDK、埋点或外部统计脚本。验证码与激活链接提取 **100% 由本地确定性规则与正则引擎离线完成**。
- **富文本反追踪沙箱**：邮件 HTML 运行在无脚本隔离 `iframe`（禁用 `allow-same-origin`）与严格 CSP（`img-src 'self' data:`）下，**默认自动剥离外部图片、远程字体与 `1x1` 追踪像素**，防止发件人探测你的真实 IP 与阅读时间；需看海报图时可单封点「显示图片」临时放行。
- **翻译前本地脱敏遮罩**：后台自动预翻译默认关闭（且对验证码/安全重置邮件硬性熔断跳过）；手动点击「译为中文 / 双语对照」时，系统先在本地将验证码、带参私密链接与长令牌替换为 `[[MHS_0]]` 占位符，仅把普通语句发往翻译接口，返回后再于本地精准还原，并提供「彻底禁用在线翻译」总开关。
- **全凭证落盘加密**：邮箱授权码、访问口令、Bark Key、Telegram Bot Token、TOTP 密钥及 API Token 全部经 **AES-256-GCM** 加密落盘（macOS 优先存入系统 Keychain，Linux / Docker / Windows 支持主密钥文件或 `MAILBOX_MASTER_KEY` 环境变量）。

### 3. 🌐 智能国内外代理分流 & 垃圾箱防漏码巡检
- **防超时 + 防异地风控分流**：`Gmail` 等海外邮箱自动走本地 HTTP / SOCKS5 代理（支持一键扫描本机 Clash / Surge / v2ray 端口并测速）；`QQ 邮箱 / 163 / 126 / 腾讯阿里飞书企邮` 强制直连（`DIRECT`），杜绝挂代理登录触发异地风控冻结授权码；内置网易 **RFC 2971 `IMAP ID`** 握手防 `Unsafe Login`。
- **无损同步 + Spam 防漏巡检**：全程使用 `BODY.PEEK[]` 拉信，绝不破坏原邮箱未读状态；独立维持 `IMAP IDLE` 秒级长连接，并每 2 分钟低开销自动巡检 `[Gmail]/Spam`、`Junk`、`垃圾邮件` 文件夹，自动挽回误入垃圾箱的验证码邮件。

### 4. 📱 手机端全场景丝滑体验（扫码免密配对 + PWA + Bark + TG Bot）
- **纯标准库 SVG 二维码免密配对**：电脑端打开「设置 → 手机与推送 → 生成扫码登录」，手机相机一扫即领 30 天动态 `HMAC-SHA256` 会话（二维码仅含 120 秒一次性随机票据，不含明文口令，扫一次即焚；支持一键踢出全部已登录外部设备）。
- **原生级移动 PWA**：适配高清 `apple-touch-icon`、`100dvh` 动态视口、灵动岛/底部横条安全区与**手机边缘右滑返回手势**（滑动返回会话列表而非直接划出 App）。
- **双通道秒推**：原生支持 **iOS Bark**（下拉锁屏通知自动复制验证码到手机剪贴板）与 **Telegram Bot**（实时推送 + 随时发送 `/otp`、`/latest`、`/status` 双向查码）。

### 5. ⚡ 外部脚本零延迟挂起接码 API（`?wait=25s`）
专为 Playwright / Puppeteer / Python 自动化脚本设计的独立只读 Bearer Token 接口，支持基于内存事件总线的 **0ms 长轮询即时唤醒**——新验证码到达瞬间立即返回，无需高频轮询：

```bash
# 挂起最多 25 秒等待指定收件号在 id>120 之后到达的最新验证码，到达瞬间 0ms 返回
curl -s -H "Authorization: Bearer mht_你的只读令牌" \
  "http://127.0.0.1:18888/api/v1/otp/latest?to=dev@example.com&sender=github&after_id=120&wait=25s"
```

返回示例：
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
  "account_email": "dev@example.com",
  "to_address": "dev@example.com",
  "received_at": "2026-12-05T13:20:08Z"
}
```

---

## 🚀 快速开始

### 方式一：Docker Compose 一键部署（NAS / 云服务器推荐）

```bash
git clone https://github.com/jzPPP3333/MailLite.git
cd MailLite

# 选项 A：启动 Full 完整功能版
MAILBOX_ACCESS_PIN="你的安全口令" docker compose up -d --build

# 选项 B：启动 Lite 极简纯收件版（物理移除发信/翻译/外部推送模块）
MAILBOX_ACCESS_PIN="你的安全口令" docker compose -f docker-compose.lite.yml up -d --build
```

启动后访问 `http://服务器IP:18888`（或 `http://服务器IP:18888/tg` 直接进入 TeleMail 对话流）。公网反代暴露建议在「设置 → 安全与 API」中一键开启 **TOTP 动态两步验证 (2FA)**。

### 方式二：本地单二进制运行（macOS / Linux / Windows）

确保本机已安装 Node.js 20+ 与 Go 1.26+：

```bash
# 同时编译 Lite 极简版 (bin/mailbox-hub-lite) 与 Full 完整版 (bin/mailbox-hub)
make build-both

# 启动 Lite 极简纯收件版并打开浏览器
make run-lite

# 启动 Full 完整功能版并打开浏览器
make run

# 一次性编译 Lite + Full 全平台 10 个发行包（macOS / Linux / Windows）
make release-all
```

常用命令：

```bash
# 本机桌面启动并打开默认浏览器
./bin/mailbox-hub serve --open

# 查看版本号
./bin/mailbox-hub version

# macOS 开机后台静默自启管理 (LaunchAgent)
./bin/mailbox-hub service install
./bin/mailbox-hub service status
./bin/mailbox-hub service uninstall
```

---

## 📬 内置主流邮箱预设与批量导入

内置 **Gmail、iCloud、QQ 邮箱 / Foxmail、网易 163 / 126、阿里邮箱、腾讯企业邮、飞书邮箱、Fastmail、Zoho Mail** 一键分流预设，支持按行粘贴 `邮箱----应用专用密码/授权码` 批量导入数十个账号并自动测试连通性。

---

## 🔒 环境变量一览

| 环境变量 | 说明 |
| --- | --- |
| `MAILBOX_ACCESS_PIN` | 初始外部/云端访问口令（数据库尚未设置口令时自动回退生效） |
| `MAILBOX_MASTER_KEY` | 自定义主加密密钥（未指定时：macOS 存 Keychain，Linux/Windows 自动生成 `0600` `.master.key`） |
| `HTTPS_PROXY` / `ALL_PROXY` | 系统默认代理候选识别（也可在界面内单独配置 Gmail 专用代理） |

---

## 📄 开源协议

本项目基于 [MIT License](LICENSE) 开源发布，欢迎自由自托管、审计源码与提交 Issue / PR。
