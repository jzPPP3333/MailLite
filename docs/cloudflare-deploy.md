# MailLite Cloudflare 部署与实时入站指南

本文说明两种 Cloudflare 接入方式，可以单独使用，也可以组合使用：

- 方式一：用 Cloudflare Tunnel 把本机或 NAS 上的 MailLite 发布到 HTTPS 域名，并在 Zero Trust Access 前加一层登录保护。
- 方式二：用 Cloudflare Email Routing + Email Worker 把域名邮箱收到的邮件实时推送到 MailLite，无需配置 IMAP。

两种方式都不修改 SQLite 本地存储结构和现有 IMAP 同步逻辑。

## 方式一：Cloudflare Tunnel + Zero Trust Access

### 准备条件

- 一个已托管在 Cloudflare 的域名。
- 一台可运行 Docker Compose 的机器，已安装 Docker 与 Docker Compose v2。
- 在 Cloudflare Zero Trust 控制台创建好 Tunnel，并拿到 Tunnel Token。

### 启动服务

1. 编辑 `deploy/cloudflare/docker-compose.tunnel.yml`，按需调整数据目录和环境变量。
2. 设置访问口令与 Tunnel Token：

   ```bash
   export MAILBOX_ACCESS_PIN='替换为你的强口令'
   export CLOUDFLARE_TUNNEL_TOKEN='替换为 Cloudflare 控制台上的 Tunnel Token'
   ```

3. 启动编排：

   ```bash
   docker compose -f deploy/cloudflare/docker-compose.tunnel.yml up -d
   ```

4. 查看状态：

   ```bash
   docker compose -f deploy/cloudflare/docker-compose.tunnel.yml ps
   curl -s http://127.0.0.1:18888/api/health
   ```

说明：

- `maillite` 只映射 `127.0.0.1:18888:18888`，公网流量由同网络内的 `cloudflared` Sidecar 转发。
- 数据保存在 `deploy/cloudflare/data`，升级前请备份该目录。
- 在 Cloudflare Zero Trust 的 Tunnel 配置中新增 Public Hostname，例如 `mail.example.com`，Service 填 `http://maillite:18888`。

### 配置 Zero Trust Access

在 Zero Trust 控制台的 Access → Applications 中新增 Self-hosted 应用：

1. Application domain 填 `mail.example.com`。
2. 新增 Allow 策略，只放行你自己的邮箱或 Google / GitHub 账号。
3. 新增以下 Bypass 策略，确保手机添加到主屏幕时能直接获取 PWA 清单与图标，不被 Access 重定向到登录页：
   - `/manifest.webmanifest`
   - `/tg-manifest.webmanifest`
   - `/icon*`
   - `/tg-icon*`
4. 如果同时启用方式二的 Email Routing Worker，再把 `/api/v1/inbound/cf-email` 加入 Bypass。该接口使用独立 HMAC 签名校验，不依赖浏览器 Cookie 或 Access 会话。
5. Bypass 策略放在 Allow 策略之前或单独列出，保存后在无痕窗口访问 `https://mail.example.com` 验证。

注意：

- Access 只负责外围登录保护，MailLite 自身的访问口令与两步验证仍然生效，请不要留空。
- 仅放行上述 PWA 静态路径，不要对 `/api/*` 整段设置 Bypass。

## 方式二：Cloudflare Email Routing Worker 实时入站

整体流程：

1. 在 MailLite 中创建 `cf_inbound` 逻辑账号并绑定为入站目标。
2. 轮换 64 位十六进制 HMAC 密钥并开启 CF 入站开关。
3. 部署 Cloudflare Email Worker 并写入密钥。
4. 在 Email Routing 中把 Catch-All 或指定地址路由到该 Worker。

### 1. 创建并绑定逻辑账号

以下命令在运行 MailLite 的机器上执行，默认服务监听 `127.0.0.1:18888`。如果服务开启了访问口令且不是本机回环调用，请按浏览器登录后的 Cookie 或改用本机终端执行。

```bash
curl -s -X POST http://127.0.0.1:18888/api/settings/cf-inbound/account \
  -H 'Content-Type: application/json' \
  -d '{"email":"catchall@example.com","display_name":"Cloudflare 域名邮箱"}'
```

说明：

- 接口会创建一个 `provider=cf_inbound`、`imap_host=cf-inbound.local`、`imap_port=993`、`pause_background_poll=true` 的逻辑账号，不需要填写邮箱密码。
- 如果该邮箱已存在且也是 `cf_inbound` 账号，会直接复用并重新绑定。
- 返回结果中的 `cf_inbound_account_id` 会自动写入系统设置，也可以记下用于排查。
- MailLite 启动、同步账号列表和定时巡检时会跳过该逻辑账号，不会尝试连接 IMAP 或 Graph 服务器。

### 2. 轮换密钥并开启开关

轮换密钥：

```bash
curl -s -X POST http://127.0.0.1:18888/api/settings/cf-inbound/rotate-secret
```

返回示例：

```json
{"ok":true,"secret":"64位十六进制字符串","has_cf_inbound_secret":true}
```

注意：

- `secret` 只在本次响应中明文显示，请立即保存到密码管理器或 Worker Secret。
- 之后 `GET /api/settings` 只返回 `has_cf_inbound_secret: true`，不再回显明文。
- 密钥在数据库中使用现有 Vault 加密存储。
- 再次轮换会立即使旧密钥失效，需要同步更新 Worker Secret。

开启 CF 入站开关。建议先读取当前设置再回写，避免覆盖其他选项：

```bash
curl -s http://127.0.0.1:18888/api/settings \
  | jq '.settings | .cf_inbound_enabled = true' > /tmp/maillite-settings.json
curl -s -X PUT http://127.0.0.1:18888/api/settings \
  -H 'Content-Type: application/json' \
  --data-binary @/tmp/maillite-settings.json
```

如果不想用 `jq`，可以在任意能修改 `SystemSettings` 的客户端中把 `cf_inbound_enabled` 设为 `true` 并调用 `PUT /api/settings`。`cf_inbound_secret` 留空时后端会保留原密钥。

### 3. 部署 Email Worker

Worker 源码位于 `scripts/cf-email-worker/worker.js`，只使用 Web Crypto API，不需要安装 npm 依赖。

```bash
cd scripts/cf-email-worker
cp wrangler.toml.example wrangler.toml
```

编辑 `wrangler.toml`：

- `MAILLITE_INBOUND_URL` 填可公网访问的入站地址，例如 `https://mail.example.com/api/v1/inbound/cf-email`。
- 可选 `FALLBACK_FORWARD_TO` 填兜底转发邮箱，投递失败时调用 `message.forward` 防止丢信。
- 可选 `REJECT_ON_FAILURE` 设为 `"true"` 且未配置兜底转发时，失败后调用 `message.setReject`。

写入 Worker 密钥并部署：

```bash
wrangler secret put MAILLITE_INBOUND_SECRET
# 粘贴第 2 步得到的 64 位十六进制密钥
wrangler deploy
```

Worker 行为：

- 读取 `message.raw` 原始字节，按 `timestamp + "."` 的 UTF-8 字节拼接原始邮件字节计算 HMAC-SHA256，与 Go 端逐字节一致，二进制附件不会导致验签失败。
- 请求头携带 `Content-Type: message/rfc822`、`X-MailLite-Timestamp`、`X-MailLite-Signature`、`X-MailLite-Rcpt-To`、`X-MailLite-Mail-From`。
- 投递失败时输出包含收件人、发件人和错误原因的日志；配置了 `FALLBACK_FORWARD_TO` 时自动兜底转发。

### 4. 配置 Email Routing

1. 在 Cloudflare 控制台进入对应域名的 Email → Email Routing。
2. 首次使用按提示启用 Email Routing，接受自动添加的 MX 与 SPF/TXT 记录。
3. 确认目标邮箱完成验证。
4. 打开 Email Routing → Routing rules：
   - 如需所有子地址都进入 MailLite，在 Catch-all address 中选择 Action 为 Send to a Worker，Worker 选择刚部署的 Worker。
   - 如需只接收指定地址，新建 Custom address，Recipient 填例如 `catchall@example.com`，Action 同样选择 Send to a Worker。
5. 保存后在 Worker 的 Logs 中发送测试邮件，确认出现 `MailLite 入站投递成功` 日志。

### 5. 端到端验证

在 MailLite 搜索该逻辑账号下的新邮件，应能看到：

- 发件人、主题、正文、HTML 与附件正常解析。
- 邮件中的验证码会自动提取，桌面通知、Bark、Telegram Bot、NTFY、Webhook 按现有设置与免打扰规则触发。
- 同一封原始邮件重复投递不会生成重复记录，第二次返回 `duplicate: true` 与同一 `message_id`。

## 入站接口约定与排查

接口：`POST /api/v1/inbound/cf-email`

| 项目 | 说明 |
| --- | --- |
| 鉴权 | 独立 HMAC-SHA256，不依赖 Cookie 或 Session；未启用或无密钥返回 403 |
| 时间戳 | `X-MailLite-Timestamp` 为十进制 Unix 秒，允许偏差 300 秒，超窗返回 401 |
| 签名 | `X-MailLite-Signature: sha256=<64 位十六进制>`，对 `timestamp + "." + 原始正文字节` 计算，常量时间比对，失败返回 401 |
| 体积 | 单封上限 25 MiB，超限返回 413 |
| 限速 | 同一来源 IP 每分钟 120 次，超限返回 429 |
| 账号 | 必须先在设置中绑定 `cf_inbound` 逻辑账号，否则返回 400 |

常见问题：

- 返回 403：检查 `cf_inbound_enabled` 是否为 `true`，以及是否已经轮换生成密钥。
- 返回 401：检查 Worker Secret 是否与最近一次轮换的密钥一致，以及服务器时间是否准确。
- 返回 400：重新执行第 1 步绑定逻辑账号。
- 返回 413：邮件含超大附件，建议联系发件方压缩或拆分，或在 Cloudflare 侧调整转发策略。
- 返回 429：短时间大量邮件触发限速，稍后重试；Cloudflare Email Routing 会按 Worker 返回状态重试。