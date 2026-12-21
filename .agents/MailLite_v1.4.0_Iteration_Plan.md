# MailLite v1.4.0 版本迭代计划书（v2.1 架构、零信任安全与反手搓强化定稿版）

- **基线版本**：`v1.3.17` / `dev`（独立孵化工作树：`/Users/user33/Projects/MailLite-v1.4`，常驻分支：`feat/v1.4`）
- **隔离调试环境**：后端端口 `18897` | 前端 Vite 端口 `5177` | 隔离数据目录 `/tmp/maillite-v14-dev`
- **修订说明**：
  - `v2.0` 修复了初版计划中的 16 项架构与零信任安全缺陷（Graph 字符串 ID 断裂、`messages_fts` 外部内容表加列崩溃、`outbox_queue` 大附件 BLOB 内存峰值、单号代理邮箱浏览器直连外链图暴露真实 IP、信封头伪造顺序、残留 Lite 裁剪负担及单分支膨胀）。
  - `v2.1` 完成 **Gate 1 反手搓（Anti-Handcraft）全量清零改造**：全面启用 `go.mod` 已内置标准包与轻量纯 Go（`CGO_ENABLED=0`）成熟开源库，彻底根除手写分块流式加密、重复手写 OAuth2 状态机、手写 `GB18030/Big5` 置信度猜编码、`fmt.Fprintf` 裸拼 MIME 防头注入、`split` 裸切 RFC 5322 邮件地址、裸正则清洗 HTML 以及手写 SSRF/eTLD+1/DKIM 校验等 9 项造轮子隐患，并明确锁定 `BUILD` 模块的底层复用边界。

---

## 一、版本范围收敛、工程红线与依赖选型准则

### 1.1 拆分两趟敏捷班车，杜绝单分支长期分叉腐化

- **`v1.4.0`（核心必达班车 · 聚焦 M1 + M2 + M3）**：集中解决**“协议断代破壁（Graph 双通道 + `golang.org/x/oauth2` 统一 Microsoft/Google OAuth2）+ 多身份原路发信防社死（严格 RFC 5322 `delivered_to` + `go-message/mail` 流式 MIME + 外部 SMTP 解耦 + `minio/sio` 流式加密 5s Undo Send）+ 百号矩阵治理（`x/sync` + `x/time/rate` 错峰验活 + 零落盘无痕快查 + 同步窗口/排除/暂停）”**，3 个里程碑闭环即刻合入 `dev`。
- **`v1.5.0`（增值演进班车 · 原 M4 + M5 独立切片）**：在 `v1.4.0` 合入后，按独立切片推进**“基于 `bluemonday` / `dompurify` 的反追踪与防关联外链图代拉取 + `ClearURLs` 静态规则保序去追踪 + `attachments_fts` 与标准库 RE2 正则检索 + `html/template` 免密只读临时分享 `/s#token` + 基于 `publicsuffix` / `code.dny.dev/ssrf` / `go-msgauth` 的 RFC 8058 零信任退订 + NTFY/HMAC-Webhook/免打扰 + `net/netip` ForwardAuth SSO”**。

### 1.2 五条工程与安全红线

1. **单版本 Full 开发红线（对齐 `AGENTS.md` 第 4 节）**：不新增任何 `//go:build !lite`、`*_lite.go`、`IS_LITE_EDITION` 或 `sync-lite` 代码，全仓专注 Full 完整版。
2. **首屏极简按钮预算红线（对齐 `AGENTS.md` 第 6.1 节）**：阅读顶栏与列表顶栏**零新增常驻图标按钮**，低频工具统一收纳进 `⋯` 更多菜单、`⌘K` 命令面板或快捷键；单号新增治理参数全部折叠进 `SingleAccountForm.tsx` 的「高级选项」。
3. **跨工位职责隔离红线**：不添加 PWA `sw.js`；桌面自定义 `Attach` 端口与 Linux `AppImage/Flatpak` 打包归属 `MailLite-desktop`（`feat/desktop-app`），不在 `feat/v1.4` 越界混改。
4. **砍掉后台自动删远端邮件（`remote_purge_after_days`）**：防止未回源拉取的延迟大附件（`> 5MB`）永久丢失；仅在手动导出完整 `Maildir` 归档包（预拉齐全部附件并校验落盘后）提供二次输入邮箱确认的手动清理入口。
5. **体积、内存与反手搓硬预算**：
   - 保持纯 Go `CGO_ENABLED=0` 单二进制 `< 18 MiB`（`18,874,368 bytes`）、30 号挂机常驻内存 `< 55 MB`。
   - **体积对冲实测账本**：当前基线 `bin/mailbox-hub` 实测 `18,613,122 bytes`（`17.75 MiB`）；本版严禁引入 `msgraph-sdk-go`（Kiota 全量模型 `+15MB`）、GORM 或 Bleve（`+10MB`）；新增轻量纯 Go 依赖（`golang.org/x/oauth2 v0.38.0`、`golang.org/x/time v0.16.0`、`github.com/minio/sio v0.5.1`、`github.com/saintfish/chardet`、`github.com/hashicorp/go-retryablehttp v0.7.8`）编译增量合计 `< 420 KiB`，通过裁撤 `oauth2.go` / `smtp.go` 冗余手写协议代码并对内嵌静态资源 `internal/server/dist/icon-512.png`（当前 `249 KB`）做无损压缩实现体积净平衡。

### 1.3 反手搓依赖映射总表（禁止裸代码重造轮子）

| 领域能力 | 复用包 / 标准库（全部纯 Go 或零重依赖） | 严禁手搓行为 |
| :--- | :--- | :--- |
| **OAuth2 / PKCE / Device Flow** | `golang.org/x/oauth2 v0.38.0`（含 `google`、`microsoft` 子包） | 严禁在 `oauth2_google.go` 或 `oauth2.go` 手写授权 URL 拼接、PKCE S256、表单换票、RFC 8628 轮询或 Token 刷新状态机 |
| **大附件流式认证加解密** | `github.com/minio/sio v0.5.1`（DARE 2.0 64KB 分块 AEAD） | 严禁基于 `cipher.NewGCM` 手写循环分块加密或使用无认证裸 `AES-CTR` |
| **裸 8-bit 简繁字符集嗅探** | `github.com/saintfish/chardet` + 已装 `golang.org/x/text v0.44.0` + 已装 `golang.org/x/net/html/charset` | 严禁手写“可打印字符率置信度”或 `looksPlausibleGBK` 裸字节区间判断 |
| **出站 MIME 生成与防头注入** | 已装 `github.com/emersion/go-message/mail v0.18.2`（`mail.CreateWriter`） | 严禁用 `fmt.Fprintf` 裸拼信头、严禁把 20MB 附件整块 Base64 进内存、严禁靠手写 `\r\n\x00` 替换充当 MIME 编码器 |
| **SASL 认证与邮件地址解析** | 已装 `github.com/emersion/go-sasl` + 标准库 `net/mail` + 前端 `addressparser v1.0.1` | 严禁手写 `PLAIN/LOGIN` 状态机；严禁用正则提取鉴权收件人或用 `raw.split(/[,;]+/)` 裸切含引号逗号的 RFC 5322 地址 |
| **并发门控、错峰与接口限流** | 已装 `golang.org/x/sync v0.25.0`（`errgroup` / `semaphore`）+ `golang.org/x/time/rate v0.16.0` | 严禁手写裸 channel 信号量、计数器 map 与时间戳 `time.Sleep` 错峰调度 |
| **Graph HTTP 退避与流式分片** | `github.com/hashicorp/go-retryablehttp v0.7.8` + 标准库 `io.NewSectionReader` | 严禁手写 `429 Retry-After` 退避循环；严禁将 `> 3MB` 附件全量读入内存切片上传 |
| **SQLite Schema 版本演进** | SQLite 原生 `PRAGMA user_version` + `database/sql.Tx` 单事务迁移表 | 严禁继续堆叠无版本号门控的逐列启动探针 `ensureColumn` |
| **v1.5.0 HTML/CSS 清洗与安全边界** | `github.com/microcosm-cc/bluemonday v1.0.27` + `golang.org/x/net/html` + 前端 `dompurify`；`golang.org/x/net/publicsuffix`、`code.dny.dev/ssrf v0.3.0`、`github.com/emersion/go-msgauth`（`@latest`）、MIT 兼容去追踪规则集（`tidy-url` / Brave `query_filter`）、`github.com/google/shlex`、`html/template`、`net/netip` | 严禁正则清洗 HTML/XSS、严禁手截域名末两段算 `eTLD+1`、严禁手写残缺私网 IP 判断、严禁字符串匹配 `dkim=pass`、严禁静态内嵌 `LGPL-3.0` 数据集 |

---

## 二、`v1.4.0` 核心班车三大里程碑（M1 ～ M3）技术规格

### 里程碑 M1：多协议外部 ID 存储底座、严格信封头解析与百号治理

#### 1.1 双轨消息唯一键、版本化迁移与单事务批量入库（`BUILD` + 标准库 `database/sql`）
- **不引入重型 ORM 的边界声明**：因 GORM/Ent 反射与代码体积达数 MB 且不适配现有手写 FTS5 触发器与双连接池结构，存储层保持基于标准库 `database/sql` + 纯 Go `modernc.org/sqlite v1.64.0` 的薄 SQL 实现；**将新增 Schema 统一收口至基于 SQLite 原生 `PRAGMA user_version` 的单事务有序迁移切片**（存量已升级库启动仅 1 次整数读取 `< 1ms`，不再追加无版本门控的 `ensureColumn`）：

```sql
-- 1. messages 表扩展多协议外部标识与真实栈顶投递头
ALTER TABLE messages ADD COLUMN transport TEXT NOT NULL DEFAULT 'imap';      -- imap | graph
ALTER TABLE messages ADD COLUMN remote_id TEXT NOT NULL DEFAULT '';          -- Graph ImmutableId
ALTER TABLE messages ADD COLUMN delivered_to TEXT NOT NULL DEFAULT '';       -- 真实 MTA 栈顶投递子地址
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_remote_id
    ON messages(account_id, remote_id) WHERE remote_id != '';
CREATE INDEX IF NOT EXISTS idx_messages_delivered_to ON messages(delivered_to);

-- 2. account_folder_cursors 扩展字符串增量游标（供 Graph messages/delta 分页与断点恢复）
ALTER TABLE account_folder_cursors ADD COLUMN delta_token TEXT NOT NULL DEFAULT '';
ALTER TABLE account_folder_cursors ADD COLUMN next_link TEXT NOT NULL DEFAULT '';

-- 3. attachments 扩展外部附件字符串 ID（支撑 Graph 大附件按需流式回源）
ALTER TABLE attachments ADD COLUMN remote_att_id TEXT NOT NULL DEFAULT '';

-- 4. accounts 扩展同步窗口与百号治理列
ALTER TABLE accounts ADD COLUMN preferred_transport TEXT NOT NULL DEFAULT 'auto';   -- auto | imap | graph
ALTER TABLE accounts ADD COLUMN sync_days_limit INTEGER NOT NULL DEFAULT 0;         -- 0=不限, 7/30/90/365
ALTER TABLE accounts ADD COLUMN exclude_from_unified INTEGER NOT NULL DEFAULT 0;    -- 1=排除出全局统一视图
ALTER TABLE accounts ADD COLUMN pause_background_poll INTEGER NOT NULL DEFAULT 0;   -- 1=暂停后台自动监听
ALTER TABLE accounts ADD COLUMN group_name TEXT NOT NULL DEFAULT '';
ALTER TABLE accounts ADD COLUMN accent_color TEXT NOT NULL DEFAULT '';
ALTER TABLE accounts ADD COLUMN catchall_domain TEXT NOT NULL DEFAULT '';
ALTER TABLE accounts ADD COLUMN default_signature TEXT NOT NULL DEFAULT '';
```

- **IMAP 切 Graph 零重复自愈对账**：Graph 请求头固定携带 `Prefer: IdType="ImmutableId"`；Graph 新信分配专属负数段合成 `uid`，存量草稿对账条件统一为 `remote_uid <= 0 AND remote_id = ''`；当账号从 IMAP 切换至 Graph 时，`SaveMessage` 若发现 `remote_id` 未命中但同账号存在 `remote_id = '' AND LOWER(TRIM(message_id, '<> ')) = ?` 的存量 IMAP 记录，原地 `UPDATE` 绑定 `remote_id` 与 `transport='graph'`，防止千封旧信重复入库与二次通知风暴；`FetchAttachmentOnDemand` 与 `MessageFlagTarget` 按 `transport` 多态分发。
- **单事务预编译批量入库**：新增 `Store.SaveMessagesBatch([]MessageInsert)`，直接复用 `sql.Tx` + `tx.PrepareContext` 将每批 25～50 封同步邮件合并为单次 `writeMu` 加锁提交；历史数据回填移出 `Store.Open()`，改为启动后后台协程每批 100 封 + `30ms` 休眠渐进执行，同时无损压缩 `internal/server/dist/icon-512.png` 释放约 `180 KB` 二进制体积余量。

#### 1.2 严格 RFC 5322 `delivered_to` 提取与基于 `chardet` 的裸 8-bit 标头解码（`REUSE` / `WRAP`）
- **修正信封头优先级并废除正则回退（防 Header Spoofing）**：提取顺序严格锁定为 **`Delivered-To`（经已安装 `github.com/emersion/go-message/mail` 的 `Header.FieldsByKey` 仅取邮件头栈顶第 1 条 MTA 记录） > `Envelope-To` > `X-Forwarded-To` > `X-Original-To`**；地址解析**强制仅调用标准库 `net/mail.ParseAddress` / `ParseAddressList` 提取真实 `.Address` 字段**（国际化域名经已装 `golang.org/x/net/idna` 归一化），**彻底移除鉴权与自动发件身份匹配路径上的手写正则 `reFallbackHeaderEmail` 回退**（阻断 `"alias@catchall.dev" <evil@x.com>` 引号显示名欺骗），且仅采信本账号主域名、已登记 `account_identities` 或显式 `catchall_domain` 的地址。
- **基于 `chardet` 语料模型的裸 8-bit 中文解码**：删除 `parser.go` 存量的手写 `looksPlausibleGBK`，严禁自写字符可打印率启发式；对缺失 RFC 2047 编码且 `!utf8.Valid(raw)` 的裸 8-bit 信头与未声明 `charset` 的文本分片，先对 HTML 内容优先调用已装 `golang.org/x/net/html/charset.DetermineEncoding`，纯文本/信头统一调用纯 Go `github.com/saintfish/chardet`（`NewTextDetector().DetectBest`）识别编码后，交由已装 `golang.org/x/text`（`simplifiedchinese.GB18030`、`traditionalchinese.Big5`、`charmap.Windows1252`）转码；前端所有主机名/端口/令牌/代理输入框统一补齐原生属性 `autoCorrect="off" autoCapitalize="off" spellCheck={false}`。

#### 1.3 百号矩阵一致性与 RFC 6154 Special-Use 目录识别（`WRAP`）
- **`exclude_from_unified` 全口径贯穿**：封装统一参数化 SQL 片段，保证 `accountID <= 0` 时经典列表、`/tg` 会话聚合（`scanSenderThreads` / `hydrateCrossAccountIDs`）、全局角标（`GetOverviewCountsByAccount(0)`）、验证码速递、快速分拣及全局一键已读（`markConditionRead` 补齐 `JOIN accounts`）一致遵循 `exclude_from_unified = 0`，并在 SSE `new_message` 载荷附带该标志。
- **复用 `go-imap/v2` 标准属性与轻量前端筛选**：IMAP 回填按 `sync_days_limit` 传入 `imap.SearchCriteria{Since}`，扫描目录时**优先依据已装 `github.com/emersion/go-imap/v2` 的 RFC 6154 标准属性 `imap.MailboxAttrAll`（`\All`）跳过全邮件归档夹**（兼容多语种本地化目录名如 `"[Gmail]/所有邮件"`，目录名字面量仅作无扩展老邮局兜底）；账号数 `>= 8` 时 `Sidebar.tsx` 与 `/tg` 邮箱下拉提供内联筛选（百项级内存数组采用 15 行大小写归一化子串匹配，无需引入重型搜索库）；`SingleAccountForm.tsx` 支持单框粘贴四/五元组自动拆列。

---

### 里程碑 M2：统一 `x/oauth2` 双受众/Google 引擎、Microsoft Graph 双通道与受控验活

#### 2.1 基于 `golang.org/x/oauth2` 的 Microsoft 双受众管理与 Google OAuth2（`REUSE` + 薄封装）
- **统一收口至官方 `golang.org/x/oauth2 v0.38.0`**：
  - 严禁在 `oauth2_google.go` 重新手写裸 OAuth2 协议交换，并将存量 `oauth2.go` 收口重构至 `golang.org/x/oauth2`（直接复用内置 RFC 7636 `oauth2.GenerateVerifier()` / `S256ChallengeOption` / `VerifierOption`、RFC 8628 `Config.DeviceAuth` / `DeviceAccessToken`、`ReuseTokenSourceWithExpiry` 及 `golang.org/x/oauth2/microsoft`、`golang.org/x/oauth2/google` 标准端点）；
  - 单号独立代理与全局代理统一通过 `context.WithValue(ctx, oauth2.HTTPClient, proxyClient)` 注入标准 `oauth2` 流程；
  - `OAuthCredentials` 持久化同一枚 `RefreshToken` 下相互隔离的 IMAP（`outlook.office.com`）与 Graph（`graph.microsoft.com`）双受众 `oauth2.Token`，各自对应独立的 `oauth2.Config`；当刷新 IMAP Scope 被拒（如 `AADSTS70011`）或 IMAP 登录返回协议禁用时，自动通过 Graph `oauth2.Config` 换取 `Mail.ReadWrite Mail.Send offline_access` 令牌并平滑切换至 `graphWorker`；
  - **Google OAuth2 现实生态适配**：不硬编码未过 CASA Tier 2 审计的公共凭据，支持用户填入加密存储的自建 GCP Desktop `client_id + client_secret`（内嵌指引提示点击 Publish App 解除 Testing 模式 7 天过期）及 4/5 元组（识别 `1//` 令牌与 `GOCSPX-` 密钥）导入，同时保留 16 位应用专用密码推荐入口。

#### 2.2 Microsoft Graph 轻量 REST 收发引擎与严格复用边界（`BUILD` DTO + `REUSE` 重试/流式分片）
- **不引入巨型 `msgraph-sdk-go` 的体积红线与自写边界**：微软官方 `github.com/microsoftgraph/msgraph-sdk-go`（Kiota 全量生成数千模型）编译增量超 `15MB`，会直接击穿 `< 18 MiB` 二进制预算；因此**自写范围严格限定于 `/messages/delta`、`/$batch`、`/sendMail`、`/createUploadSession` 4 个端点的精简 JSON DTO、`410 Gone`（`syncStateNotFound`）游标清空重对齐、`@removed` 墓碑处理以及 `@odata.nextLink / deltaLink` 同源校验**（用标准库 `net/url.Parse` 强制锁定 `https` + `443` + `graph.microsoft.com` 或 `microsoftgraph.chinacloudapi.cn`，`CheckRedirect` 禁止跨主机转发 `Authorization` 头）。
- **底层强制复用成熟组件（禁止手搓）**：
  - **429/5xx 退避重试**：统一复用纯 Go `github.com/hashicorp/go-retryablehttp v0.7.8`（原生解析 `429 Too Many Requests` 的 `Retry-After` 秒数/HTTP-Date 头与指数退避抖动），严禁在 `graph_sync.go` / `graph_send.go` 手写重试循环；
  - **收信增量同步**：请求 `messages/delta?$select=...,internetMessageHeaders`（`odata.maxpagesize=50`），带附件邮件经 `$batch`（20 封/批）拉取附件元数据（仅 `< 256KB` 内联图直接落盘，大附件存 `remote_att_id` 留待按需流式读取 `/$value`），零整信 `/$value` 轮询；
  - **发信与 `320 KiB` 流式分片上传**：生成出的 MIME 总长 `<= 3MB` 时流式 Base64 POST `/v1.0/me/sendMail`；`> 3MB`（最高 20MB）先创建草稿并为附件调用 `createUploadSession`，**强制使用临时文件句柄 `*os.File` + 标准库 `io.NewSectionReader` 按微软官方规定的 `320 KiB`（`327,680 bytes`）整数倍（如 `3,276,800 bytes`）流式分块 PUT**，严禁把 20MB 附件一次性读入内存切片，发送成功后跳过 IMAP `Sent` 二次回写。

#### 2.3 基于 `x/sync` + `x/time/rate` 的并发验活与物理零落盘无痕快查（`REUSE` / `WRAP`）
- **并发与错峰限流全面复用官方扩展库**：将 `golang.org/x/sync v0.25.0` 升级为直接依赖并引入 `golang.org/x/time/rate v0.16.0`：
  - `POST /api/accounts/batch-test`：使用 `errgroup.Group`（`SetLimit(6)`）控制全局并发上限，使用按 `(host, effectiveProxy)` 键索引的 `*rate.Limiter`（`rate.NewLimiter(rate.Every(250*time.Millisecond), 1)` + `Wait(ctx)`）实现同邮局同代理出口 `250ms` 精确错峰探活，流式返回可用通道、延迟与封数；
  - `POST /api/ephemeral/preview`：使用 `semaphore.NewWeighted(1).TryAcquire(1)` 执行全服单实例非阻塞互斥门控，严禁手写裸 channel 信号量或时间戳 `time.Sleep`。
- **物理零落盘与可变 `SecretBytes` 内存擦除**：
  - 单次最多 10 号、每号最近 10 封，IMAP 复用已装 `github.com/emersion/go-imap/v2` 的 `BODY.PEEK[HEADER]` + `BODYSTRUCTURE` + `SectionPartial{Offset: 0, Size: 262144}`（256KB 截断，保留远端未读状态），硬编码 `attachmentsDir = ""` 零写盘；
  - 鉴于 Go `string` 不可变无法原地清零，定义基于可变切片的 **`SecretBytes []byte`**（实现标准库 `fmt.Stringer`、`fmt.GoStringer`、`log/slog.LogValuer` 恒定输出 `"[REDACTED]"`，请求结束 `defer clear(secret)` 物理擦除底层字节数组），并在网络/OAuth 错误出口统一剥离 `*url.Error` 原始敏感载荷。

---

### 里程碑 M3：多身份原路发信、流式 MIME / 外部 SMTP 解耦与 `minio/sio` 流式加密 Undo Send

#### 3.1 `account_identities`、`go-message/mail` 流式 MIME、`go-sasl` 解耦与 `addressparser`（`REUSE`）
```sql
CREATE TABLE IF NOT EXISTS account_identities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    reply_to TEXT NOT NULL DEFAULT '',
    signature TEXT NOT NULL DEFAULT '',
    smtp_host TEXT NOT NULL DEFAULT '',
    smtp_port INTEGER NOT NULL DEFAULT 0,
    smtp_username TEXT NOT NULL DEFAULT '',
    encrypted_smtp_password TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(account_id, email)
);
```
- **全面切换至已装 `emersion/go-message/mail` 流式生成 MIME（根除裸拼头注入与内存翻倍）**：
  - 彻底废弃 `smtp.go` 中 `fmt.Fprintf` 裸拼信头、手写 76 列整块内存 Base64 切片与手写 `\r\n\x00` 替换函数，统一使用 `go.mod` **已安装的 `github.com/emersion/go-message/mail.CreateWriter`**（`mail.Header.SetAddressList` / `SetSubject` / `SetMsgIDList` / `CreateSingleInlineWriter` / `CreateAttachment`）直接向流式目标（`net/smtp` `Data()` `io.WriteCloser` 或磁盘暂存流）写出标准 RFC 5322 / 2047 / 2231 邮件，从语法构造器层面阻断信头注入并将 20MB 附件组装内存压至 `O(64KB)`。
- **复用 `go-sasl` / `go-smtp` 解耦外部事务型 SMTP 认证身份**：
  - 将 `github.com/emersion/go-sasl` 从 `go.sum` 提升为 `go.mod` 直接依赖（`sasl.NewPlainClient` 配合大小写兼容 `AUTH LOGIN` 薄桥接或同生态 `github.com/emersion/go-smtp`，强制保留 `server.TLS` 明文阻断检查，仅保留非标 `XOAUTH2` 20 行薄适配），将 SASL `authUsername`（如 `resend` / `apikey` / SES IAM Key）与信封 `MAIL FROM` 及 `From:` 头（如 `billing@catchall.dev`）彻底分离；更新 `smtp_host` 或 `smtp_username` 未重传密码时强制清空旧密文。
- **回复四联动与前后端标准 RFC 5322 地址解析**：
  - 回复时按严格解析后的可信 `delivered_to` / `to_address` 锁定原收件别名或还原 Catch-All 子地址；切换 `From` 自动同步 `FromName`、`Reply-To` 与 `-- \n` 签名块；
  - 后端收件人去重与自身账号/别名全域自剔除统一调用标准库 `net/mail.ParseAddressList`；**前端引入成熟的 `addressparser v1.0.1`（Nodemailer 同源解析器，gzip `< 3 KB`）替换 `mailRouteDisplay.ts` 中手搓的 `raw.split(/[,;]+/)`**，准确解析含引号逗号显示名（`"Last, First" <a@corp.com>`）与地址组语法。

#### 3.2 基于 `minio/sio` 流式 AEAD 加密与 SQLite 原子 CAS 的 `outbox_queue`（`REUSE` 密码学 + `BUILD` 薄队列）
```sql
CREATE TABLE IF NOT EXISTS outbox_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    envelope_encrypted BLOB NOT NULL,     -- 仅存收件人、身份、标题与纯文本正文 (< 64KB)，经 Vault AES-GCM 绑定 account_id
    staging_files_json TEXT NOT NULL DEFAULT '[]', -- 指向 attachments/outbox_staging/q_{id}_{idx}.enc (minio/sio DARE v2 流式密文)
    status TEXT NOT NULL DEFAULT 'pending',        -- pending | sending | sent | canceled | failed
    deliver_at DATETIME NOT NULL,
    last_error TEXT NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_queue(status, deliver_at);
```
- **大附件流式认证加解密强制采用 `github.com/minio/sio v0.5.1`**：
  - `< 64KB` 信封结构继续调用 `Vault`（标准库 `crypto/aes` + `cipher.NewGCM`）；
  - 待发附件流式写入与出队投递读取**统一采用纯 Go `github.com/minio/sio v0.5.1`（DARE 2.0 规范，64KB 分包 AES-256-GCM，`sio.EncryptWriter` / `sio.DecryptReader` 配合 `io.Copy` 流式传输，子密钥由 `Vault.DeriveSubKey(fmt.Sprintf("outbox:%d:%d", accountID, queueID))` 派生）**，内置分块序号认证与尾块防截断保护，严禁手写分块 GCM 或裸 CTR，20MB 附件全程堆内存增量 `< 2MB`；投递成功后解密流落入正式附件缓存，撤回时直接移除 `.enc` 暂存文件。
- **单机 SQLite 原子 CAS 状态机（无需外部队列中间件）**：
  - 单机桌面/自托管场景引入 Redis/Asynq 属过度设计；Worker 出队与 `POST /api/outbox/{id}/cancel` 均采用单条 SQLite `UPDATE outbox_queue SET status=... WHERE id=? AND status='pending'` 并严格校验 `RowsAffected() == 1`（为 `0` 时如实返回不可撤回，杜绝假撤回）；进程重启将孤儿 `sending` 置为 `failed` 待人工确认重发；前端保留最近一次提交快照实现 0 流量秒级回填。

---

## 三、`v1.5.0` 增值演进班车储备规格（安全与反手搓双强化定稿）

在 `v1.4.0`（M1～M3）合入 `dev` 后，以下切片严格基于成熟开源库与标准库推进：

1. **基于 `bluemonday` / `dompurify` 的反追踪三级策略与 MIT 兼容外链净化**：
   - **防关联铁律**：`ProxyMode == "custom"` 独立代理邮箱、无痕快查与临时分享页默认**强制锁定 `strict` 全拦外部媒体**（阻断浏览器直连暴露本机公网 IP 连坐封号；手动加载时由后端复用该账号独立代理 + `code.dny.dev/ssrf` 公网校验代拉取）；
   - **废除正则洗 HTML**：移除 `parser.go` 的 HTML 清洗正则，后端统一采用纯 Go 白名单清洗库 **`github.com/microcosm-cc/bluemonday v1.0.27`** + 已装 **`golang.org/x/net/html`** DOM AST 遍历重写；前端富文本清洗与 `smart` 追踪像素/隐藏节点拦截统一采用 **`dompurify`**（配合浏览器原生 **`CSSStyleSheet`** API 零体积解析样式，替代手写字符级扫描器），状态条如实区分「零外联」与「已加载 K 张外部图片」；
   - **外链保序去追踪（规避 LGPL 传染）**：在 `RedirectSigner.SignURL` 签名前按原始 `RawQuery` 以 `&` 分段原位切片保序剥离追踪键（不调用 `url.Values.Encode()` 防重排破坏签名）；鉴于 `ClearURLs` 为 `LGPL-3.0-only` 与本项目 MIT 许可证静态编译冲突，追踪键黑名单与云预签名豁免键统一采用 MIT/MPL 兼容公开规则源（`tidy-url` / Brave `query_filter`）在编译期生成静态哈希表。
2. **`attachments_fts` 检索、`google/shlex` 算子分词与标准库 RE2 `REGEXP`**：
   - 复用 `modernc.org/sqlite` 内置 `FTS5 trigram` 建立独立轻量 `attachments_fts(filename, content='attachments', content_rowid='id', tokenize='trigram')`（`< 80ms` 构建，不动存量 `messages_fts`，`< 3` 字符词走参数化 `EXISTS (... LIKE)` 符合 SQLite 官方规范，不引入 `10MB+` 的 Bleve）；
   - 复用 Go 标准库线性时间 **`regexp`（RE2 引擎，天然免疫 ReDoS）** 注册 SQLite 确定性标量函数（限制表达式 `<= 256` 字符、`SUBSTR(text_body,1,65536)` + `context.WithTimeout` `3s`），使用纯 Go 单文件库 **`github.com/google/shlex`**（Apache-2.0，避免标准库 `text/scanner` 拆散邮箱 `@` 符号）实现引号感知词法分词解析 `from:/to:/has:attachment/has:otp/is:unread/after:/before:` 并绑定参数化 SQL；补充侧栏 `saved_searches`、`Alt+F` 沉浸阅读、`Alt+C` 直拷验证码与 `?` 面板。
3. **基于 `html/template` 与标准限流原语的免密只读临时分享（`/s#mhs_<64hex>`）**：
   - 使用标准库 **`html/template` + `//go:embed`** 渲染输出 6KB 零外部脚本依赖的内联单页（上下文感知自动转义防 XSS，附编译期脚本 SHA-256 CSP、`Referrer-Policy: no-referrer`、`img-src data:`），密钥走 URL Fragment `#mhs_...`（兼容路径访问 `303` 洗白地址栏）；
   - 强制叠加 `id > min_id AND created_at >= share.created_at AND received_at >= share.created_at - 5m` 三重水位防后台回填穿透；使用标准库 **`net/mail.ParseAddressList`** 对 `Delivered-To + To + Cc` 执行全量收件人严格子集校验；`shareLimiter` 复用 **`golang.org/x/time/rate`**，最多 3 并发长轮询门控复用 **`golang.org/x/sync/semaphore`**。
4. **基于 `publicsuffix` / `ssrf` / `go-msgauth` 的零信任退订、推送与 `net/netip` ForwardAuth SSO**：
   - **RFC 8058 退订器**：仅限 `https://:443`；同注册主域重定向校验强制调用已装 **`golang.org/x/net/publicsuffix.EffectiveTLDPlusOne`**；防 SSRF 与防 DNS Rebinding 拨号复用纯 Go **`code.dny.dev/ssrf v0.3.0`**（直连挂载 `net.Dialer.Control` 原子拦截全私有/CGNAT/Loopback/LinkLocal/`::ffff:` 映射段并追加阿里云 IMDS `100.100.100.200/32` 与 NAT64 `64:ff9b::/96`，代理模式在客户端与 `CheckRedirect` 复用同一校验器）；`dkim=pass` 批量退订准入采用同生态 **`github.com/emersion/go-msgauth v0.7.1`**（`authres.Parse` 校验栈顶受信 MTA `Authentication-Results` 或 `dkim.Verify` 验签，严禁字符串匹配）；
   - **推送、备份与 SSO**：通知带 `[接收账号短标识]`，自托管 NTFY 复用标准库 `net/http` 单次 POST，Webhook 签名复用标准库 `crypto/hmac` + `crypto/sha256`；`.mlbak` v2 导入硬编码忽略 `CustomUpdateSources / AutoUpdate / AccessPIN / TOTPSecret`；ForwardAuth SSO 仅允许环境变量锁定反代 CIDR，统一采用 Go 标准库 **`net/netip`**（`ParseAddrPort` + **`Addr.Unmap()`** + `Prefix.Contains`，消除 `::ffff:` IPv4 映射盲区）与 `crypto/subtle.ConstantTimeCompare` 校验 `X-MailLite-Proxy-Secret`。

---

## 四、`v1.4.0` 研发执行与验收总表

| 阶段 | 核心交付物（含反手搓刚性技术栈） | 硬性验收指标 |
| :--- | :--- | :--- |
| **v1.4.0-M1** | `PRAGMA user_version` 版本迁移表、`transport/remote_id` 双轨唯一键、`SaveMessagesBatch`（`sql.Tx`）、`net/mail` 严格栈顶 `delivered_to`、`saintfish/chardet` + `x/text` 裸 8-bit 简繁解码、`go-imap/v2` `MailboxAttrAll` 跳过全邮件夹、`exclude_from_unified` 全链路贯穿、内联检索与 `icon-512.png` 无损瘦身 | 已升级库冷启动迁移检查 `< 1ms`；`GB18030/Big5` 裸头语料检测 0 简繁串码；引号伪造收件名 100% 拦截；排除账号全视图 100% 一致隐藏 |
| **v1.4.0-M2** | `golang.org/x/oauth2` 统一 Microsoft 双受众与 Google Desktop OAuth2、Graph 4 端点轻量 DTO + `hashicorp/go-retryablehttp` `429` 退避 + `io.NewSectionReader` `320 KiB` 整数倍流式分片上传 + `nextLink` 同源锁、`x/sync` + `x/time/rate` 错峰批量验活、零落盘无痕快查（含可变 `SecretBytes` `clear()`） | 纯 Graph 令牌收发与 `>3MB` 流式分片发信全通；IMAP 切 Graph 0 重复邮件；无痕快查磁盘新增文件 = `0`、日志与内存 `clear()` 零令牌残留 |
| **v1.4.0-M3** | `account_identities`、`emersion/go-message/mail.CreateWriter` 流式 MIME、`emersion/go-sasl` 外部 SMTP 解耦、前后端 `addressparser` + `net/mail` 全域自剔除、`minio/sio` DARE v2 流式加密暂存版 `outbox_queue`（SQLite 原子 CAS 5s Undo Send & Send Later）、全仓回归合入 `dev` | Resend/Brevo 外部 SMTP 原路发信通过；20MB 附件流式组装+加密入队堆内存波动 `< 10MB`；单二进制 `< 18 MiB`；`go test -race`、`npm test`、`make ui-perf-gate` 全绿 |
