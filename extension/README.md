# MailLite OnlyIn · 悬浮接码助手（Browser Extension）

零框架、纯 TypeScript + esbuild 的轻量 MV3 扩展：在任意网页邮箱框内嵌一键选号（Catch-All / Plus / 主邮箱），自动启动右上角「灵动接码胶囊」等待验证码并一键回填，仅直连本机回环 `http://127.0.0.1:18888` 的 MailLite OnlyIn 零正文子 Bot。

> 零切窗 · 零账号密码共享 · `botToken` 仅保存在 Background Service Worker 的 `chrome.storage.local`，Content Script 永远拿不到明文令牌。

## 中文安装步骤

### 方式一：直接下载 Release 预构建包（推荐，无需 Node.js）

1. 前往 [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases) 找到最新 `onlyin-v*` 标签，下载附件 **`maillite-onlyin-extension-v*.zip`** 并解压到本地目录。
2. 打开浏览器（Chrome / Edge / Brave / Arc）访问 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择刚才解压出来的目录（根目录直接包含 `manifest.json`）。

### 方式二：从源码本地构建

1. **构建扩展**（复用 `web/node_modules` 里的 esbuild，无需额外安装依赖）：

   ```bash
   make extension-build
   # 或：cd extension && npm run build
   # 如需打包分发 zip：make extension-package
   ```

2. **运行单元测试**（可选）：

   ```bash
   make extension-test
   ```

3. **加载到浏览器**（Chrome / Edge / Brave / Arc）：
   - 打开 `chrome://extensions`（Edge 为 `edge://extensions`）
   - 开启右上角「开发者模式」
   - 点击「加载已解压的扩展程序」，选择本仓库的 **`extension/dist`** 目录

### 首次配对与使用

1. **一键绑定子 Bot**：
   - 打开本机 MailLite OnlyIn Web 端（例如 `http://127.0.0.1:18888/tg`），进入「Agent 子 Bot」面板
   - 新建或轮换任意子 Bot，在绿色一次性明文令牌提示框中点击 **「复制扩展配对串」**
   - 点击浏览器工具栏的扩展图标，把 `mlbot://127.0.0.1:18888#mhb_...` 粘贴到「一键配对串」输入框，点击 **「配对并测试连通」**

2. 在任意网站的登录/注册页聚焦邮箱输入框，点击右侧 `✉` 小图标选择别名；选中后右上角会自动出现接码待命胶囊（默认等待 90 秒）。快捷键 `Alt+Shift+M` 可唤出/隐藏迷你快捷面板。

### v0.2.0 新增能力

- **OTP 聚焦内联建议条**：聚焦验证码输入框（含拆分 4~8 格）时，在输入框正下方弹出紧凑建议条，直接展示新鲜验证码、相对时间与「点击填充」，无码时也可一键启动 `90s 等码`。
- **跨页面续接的 Tab 级等码雷达**：填完邮箱整页跳转进入验证码页后，Background 按 `tabId` 继续轮询并把会话快照镜像到 `chrome.storage.session`；新页面加载后自动恢复倒计时或重放命中结果。
- **跨域 iframe 识别与回填**：Content Script 以 `all_frames: true` 注入所有帧。悬浮胶囊与快捷面板只在顶层帧渲染；子帧内的邮箱徽章、OTP 建议条可正常使用，并可通过 Background 广播把验证码回填到 iframe 内的输入框（找不到输入框时顶层胶囊会提示已复制验证码到剪贴板）。

## English Installation

### Option 1: Download Prebuilt Release ZIP (Recommended, No Node.js Needed)

1. Download **`maillite-onlyin-extension-v*.zip`** from the latest `onlyin-v*` release on [GitHub Releases](https://github.com/jzPPP3333/MailLite/releases) and unzip it locally.
2. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder (containing `manifest.json`).

### Option 2: Build Locally from Source

1. **Build the extension** (reuses esbuild from `web/node_modules`):

   ```bash
   make extension-build
   # or: cd extension && npm run build
   # package distributable zip: make extension-package
   ```

2. **Run unit tests** (optional):

   ```bash
   make extension-test
   ```

3. **Load unpacked** in Chrome / Edge / Brave / Arc:
   - Open `chrome://extensions` and enable **Developer mode**
   - Click **Load unpacked** and select the **`extension/dist`** directory

### Pairing & Usage

1. **Pair in one click**:
   - Open the local MailLite OnlyIn Web UI (`http://127.0.0.1:18888/tg` when running locally)
   - Create or rotate a sub-bot and click **复制扩展配对串** / **Copy Extension Pair** in the green one-time token box
   - Open the extension popup, paste `mlbot://127.0.0.1:18888#mhb_...` into the pairing field, then click **配对并测试连通** / **Pair & Test**

2. Focus any email input on a website and click the inline `✉` badge to pick a site alias; the floating radar pill starts a 90-second wait automatically. Press `Alt+Shift+M` (or use the right-click menu) to toggle the mini quick panel.

### v0.2.0 Highlights

- **Inline OTP suggestion bar** appears right below a focused OTP input (including 4–8 cell split inputs) with fresh codes, relative age and one-click fill, plus a `开始 90s 等码` action.
- **Tab-scoped radar persists across navigations**: the background keeps polling by `tabId`, mirrors snapshots in `chrome.storage.session`, and restores the countdown or replays a captured hit after a full page reload.
- **Cross-origin iframe support** via `all_frames: true`: the floating pill/quick panel only renders in the top frame, while inline badges/suggestion bars work in every frame and `broadcast_fill_otp` fills OTP inputs inside iframes (falling back to copying the code when no input is found).

## 安全边界 / Security Boundaries

- 仅允许 `http://127.0.0.1`、`http://localhost`、`http://[::1]` 回环地址；配对串中的 `https://` 或公网域名会被直接拒绝。
- 最小权限：`storage`、`contextMenus`、`clipboardWrite`；不申请 `tabs` 全量历史、`cookies`、`webRequest`。
- 所有 API 请求仅通过 `Authorization: Bearer <botToken>` 请求头鉴权，严禁 `?token=` 查询参数；Content Script 不直接发起任何网络请求。
- 验证码回填默认不会自动点击 Submit 按钮；Magic Link 会标记「同源站点」或提示「跨站确认链接，请核对域名」。