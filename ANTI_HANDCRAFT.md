# MailLite v1.4.0 反手搓（Anti-Handcraft）审查档案

- **目标工作树**：`/Users/user33/Projects/MailLite-v1.4`（常驻分支 `feat/v1.4`）
- **定稿计划路径**：[.agents/v1.4.0-plan.md](file:///Users/user33/Projects/MailLite-v1.4/.agents/v1.4.0-plan.md)、[.agents/MailLite_v1.4.0_Iteration_Plan.md](file:///Users/user33/Projects/MailLite-v1.4/.agents/MailLite_v1.4.0_Iteration_Plan.md)
- **项目硬约束**：Go 1.26 纯静态构建（`CGO_ENABLED=0`）、MIT 许可证、单二进制产物 `< 18 MiB`（基线 `bin/mailbox-hub` 实测 `18,613,122 bytes` / `17.75 MiB`）、30 号常驻内存 `< 55 MB`。

---

## Plan 审查 #1（Gate 1 初审） — 2026-12-21

- **审查者**：零上下文独立审查会话 `2e374488-8558-49e7-a10d-92ca9999c4ee` + 主控源码与包仓库交叉核验
- **审查对象**：`v2.0` 架构与安全强化修订版计划书
- **结论**：`BLOCK`（检出 6 项 P0、3 项 P1 手搓倾向）

### 问题清单与处置对照

| 模块 / 位置 | 初审判定 | 手搓内容与隐患 | 成熟复用方案与验证证据 | 严重度 | 处置结果 |
| :--- | :---: | :--- | :--- | :---: | :--- |
| **M3.2** `outbox_queue` 20MB 附件流式加密（`vault.go` / `outbox.go`） | `BLOCK` | `vault.go` 仅含整块内存 `cipher.NewGCM`，无流式 AEAD 库下写 `.enc` 必手搓循环 GCM 或裸 CTR，易遭分块重排与截断攻击 | `github.com/minio/sio`（`@latest`，DARE 2.0 64KB 分包 AEAD，`EncryptWriter`/`DecryptReader`） | P0 | 已写入 v2.1 强制复用 |
| **M2.1 & M2.2** Microsoft 双受众与 `oauth2_google.go`（`oauth2.go`） | `BLOCK` | 在存量 2033 行手写 OAuth2 代码外准备再手写一套 Google Desktop OAuth2 换票/轮询/刷新状态机 | `golang.org/x/oauth2 v0.38.0`（内置 PKCE `GenerateVerifier`、RFC 8628 `DeviceAuth`、`ReuseTokenSourceWithExpiry`、`google`/`microsoft` 端点） | P0 | 已写入 v2.1 强制复用 |
| **M1.2b** 裸 8-bit 中文头 `GB18030/Big5` 解码（`parser.go`） | `BLOCK` | 在手写 `looksPlausibleGBK` 之上继续手写字符可打印率启发式；GB18030 码位覆盖 Big5，无语料字频统计必致简繁互串乱码 | `github.com/saintfish/chardet`（纯 Go ICU/Mozilla 语料检测）+ 已装 `golang.org/x/text v0.44.0` + `golang.org/x/net/html/charset` | P0 | 已写入 v2.1 强制复用 |
| **M3.1a** 出站 MIME 构造与信头 `\r\n\x00` 清洗（`smtp.go`） | `BLOCK` | 搁置 `go.mod` 已装包不用，用 `fmt.Fprintf` 裸拼信头、整块 Base64 驻留内存并手写 `\r\n\x00` 替换与 `loginFallbackAuth` | 已装 `github.com/emersion/go-message/mail v0.18.2`（`mail.CreateWriter` 流式生成）+ `github.com/emersion/go-sasl` | P0 | 已写入 v2.1 强制复用 |
| **M1.2a** 防伪造 `delivered_to` 提取（`parser.go`） | `BLOCK` | 未废除 `extractFallbackRecipient` 解析报错时回退手写正则 `reFallbackHeaderEmail` 分支，可被引号内伪造地址名绕过 | 已装 `emersion/go-message/mail`（`FieldsByKey` 取栈顶首条）+ 标准库 `net/mail.ParseAddress` + `golang.org/x/net/idna` | P0 | 已写入 v2.1 并废除鉴权正则回退 |
| **M2.3a** 批量验活并发与 `250ms` 错峰门控（`handlers_accounts.go`） | `BLOCK` | 未引入标准并发与令牌桶原语，准备裸写 channel 信号量与时间戳 `time.Sleep` 表 | `golang.org/x/sync v0.25.0`（`errgroup` / `semaphore`）+ `golang.org/x/time/rate v0.16.0` | P1 | 已写入 v2.1 强制复用 |
| **M3.1b** `Reply All` 前后端地址列表切分（`mailRouteDisplay.ts`） | `BLOCK` | 前端 `raw.split(/[,;]+/)` 遇到引号内含逗号显示名（`"Doe, John" <a@b.com>`）会劈裂地址 | 后端标准库 `net/mail.ParseAddressList` + 前端 `addressparser v1.0.1`（MIT，gzip `< 3 KB`） | P1 | 已写入 v2.1 强制复用 |
| **M1.1** SQLite Schema 演进（`sqlite.go`） | `BLOCK` | 每次启动串行跑 27 次无版本号 `ensureColumn`，继续堆叠 14 列与 2 张新表缺乏跨表原子性且拖慢冷启动 | SQLite 原生 `PRAGMA user_version` + `database/sql.Tx` 单事务有序迁移切片 | P1 | 已写入 v2.1 强制收口 |
| **M4 & M7** 反追踪 HTML 清洗与零信任退订（`parser.go` / 退订器） | `BLOCK` | 15+ 条正则洗 HTML；未锁死 PSL 库算 `eTLD+1`、手写残缺私网 IP 判断、字符串匹配 `dkim=pass` | `microcosm-cc/bluemonday v1.0.27` + `x/net/html` + 前端 `dompurify`；`x/net/publicsuffix`、`code.dny.dev/ssrf v0.3.0`、`emersion/go-msgauth` | P0 | 已写入 v1.4.0 全量计划强制复用 |

---

## Plan 审查 #2（Gate 1 修订复审） — 2026-12-21

- **审查者**：全新零上下文独立审查会话 `c26a3fd1-c6f7-4011-9b29-09cbbf6b97dc`
- **审查对象**：`v1.4.0` 全量架构、零信任安全与反手搓强化定稿版（M1 ～ M7 单版全量规格）
- **结论**：`PASS`（`0` 条 `BLOCK`）
- **复审顺路校准并已落盘的 4 项工程细节**：
  1. **开源许可证兼容**：`ClearURLs` 为 `LGPL-3.0-only`，静态编译进 MIT 单二进制存在传染冲突，已替换为 MIT/MPL 兼容规则源（`tidy-url` / Brave `query_filter`）。
  2. **搜索算子分词器**：标准库 `text/scanner` 按 Go 源码词法会拆散邮箱 `@` 符号，`v1.4.0-M5` 结构化算子分词已切换为单文件库 `github.com/google/shlex`（Apache-2.0）。
  3. **依赖声明规范**：`golang.org/x/sync` 与 `github.com/emersion/go-sasl` 执行编码时由 `go.sum` 间接依赖提升至 `go.mod` 直接依赖；`minio/sio` 与 `emersion/go-msgauth` 统一通过 `@latest` 拉取；`AUTH LOGIN` 桥接保留大小写挑战兼容与 `server.TLS` 明文阻断检查。
  4. **体积净平衡措施**：在 M1 对内嵌图标 `internal/server/dist/icon-512.png`（`249 KB`）执行无损瘦身并裁撤手搓冗余协议代码，对冲新增纯 Go 依赖（约 `350 ~ 420 KiB`），严守 `< 18 MiB` 二进制红线。

---

## 对称备案：获批 `BUILD` 模块的正当理由与严禁越界清单

1. **SQLite 双轨存储层、`PRAGMA user_version` 迁移切片与 `SaveMessagesBatch`（M1.1）**：
   - **不引入外部 ORM/迁移重库理由**：基线二进制已达 `17.75 MiB`，引入 GORM / Ent / `golang-migrate` 会增加数 MB 反射与多驱动依赖且与现有 FTS5 触发器冲突；直接复用标准库 `database/sql.Tx` + `PrepareContext` 与 `PRAGMA user_version` 仅约 40 行代码且 `0 B` 体积增量。
2. **Microsoft Graph 4 端点轻量 REST DTO（M2.2）**：
   - **不引入官方 SDK 理由**：`github.com/microsoftgraph/msgraph-sdk-go` 由 Kiota 生成数千实体模型，引入后二进制膨胀 `+15MB` 直接击穿 `< 18 MiB` 红线。
   - **严禁越界边界**：仅允许自写 `delta` / `$batch` / `sendMail` / `createUploadSession` 的精简 JSON DTO、`410 Gone` 游标清空与 `nextLink` 同源校验；底层 Bearer 刷新必须走 `golang.org/x/oauth2`、`429 Retry-After` 退避必须走 `hashicorp/go-retryablehttp`、`> 3MB` 大附件分片必须走 `*os.File` + `io.NewSectionReader`（`320 KiB` 整数倍）。
3. **`outbox_queue` 单机 SQLite 原子 CAS 出队与撤回状态机（M3.2）**：
   - **不引入外部队列理由**：本地桌面/自托管单二进制离线形态不依赖外部 Redis/Broker；单条 `UPDATE ... WHERE status='pending'` + `RowsAffected() == 1` 借助 SQLite WAL 行级原子性即可消除撤回竞态，大附件流式加密则强制交由 `github.com/minio/sio` 承担。
4. **`/s` 临时分享单页采用零插值纯静态 `//go:embed` 替代 `html/template.Execute`（M6 体积实测备案）**：
   - **编译器底层实测依据**：`go build -ldflags=-dumpdep` 证实调用 `html/template.Template.Execute` 会链接 `text/template.(*state).evalField <ReflectMethod>`，触发 Go 链接器 `src/cmd/link/internal/ld/deadcode.go:143`（`d.reflectSeen = true`）全局放弃对所有 `<UsedInIface>` 可达类型未用导出方法的剪枝，使含 `modernc.org/sqlite` 的纯 Go 单文件从 `17.8 MB` 暴涨 `+2.97 MB` 至 `20.77 MB` 击穿 `< 18 MiB` 硬红线。由于 `/s` 页面无任何服务端动态数据插值（动态数据由浏览器端 `fetch('/api/share/v1/feed')` + `.textContent` 绑定），采用零占位符纯静态 `//go:embed templates/share_view.html` 原样字节输出 + 启动期 `<script>` 内容 SHA-256 CSP，零手写模板替换且恢复链接器死代码剪枝。

---

## Gate 2（产物闸门）执行记录与核验清单

### 产物审查 #1（Gate 2 初审 + 零信任安全并审） — 2026-12-21
- **审查者**：
  - 反手搓 Gate 2 零上下文独立审查官 `e55bb9b6-f86c-4aa1-be4a-4f20801a05dd`
  - 零信任安全与并发独立审计官 `4b760646-2444-48f2-b5ea-033a766b086f`
- **结论**：`BLOCK`（反手搓检出 2 项 P1 `BLOCK`；零信任安全检出 1 项 P0、4 项 P1 及 4 项 P2 纵深加固）
- **检出与根治明细（提交 `adf8cb4`、`e70de2f`）**：
  1. **[反手搓 P1]** `internal/mail/oauth2.go` 未接入 `golang.org/x/oauth2/microsoft` 与 `ReuseTokenSourceWithExpiry` -> 已导入 `microsoft.AzureADEndpoint` 并封装 `isCachedOAuthTokenReusable` 统一调用 `oauth2.ReuseTokenSourceWithExpiry` 消除全部 6 处手写提前过期判断。
  2. **[反手搓 P1]** `internal/mail/graph_sync.go` `@removed` 软删除手写 `ListMessages` 3 层分页线性扫描 -> 新增 `Store.SoftDeleteMessageByRemoteID` 命中 `idx_messages_remote_id` 部分唯一索引单点定位软删，删除手搓分页循环。
  3. **[安全 P0]** Microsoft Graph `createUploadSession` 预签名 `uploadUrl` 域名白名单误拦 `outlook.office.com` 且 `doStreamPUT` 误附加 Graph `Authorization: Bearer` 头 -> 拆分 `validateGraphUploadURL` 覆盖官方 Exchange/世纪互联上传受控主机，并移除预签名 `PUT` 上的 `Authorization` 头。
  4. **[安全 P1]** Graph `>3MB` 回复草稿向 `internetMessageHeaders` 写入非 `x-` 标准头触发线上 `400` -> 切换为 MAPI `singleValueExtendedProperties`（`String 0x1042` / `String 0x1039`）。
  5. **[安全 P1]** `UpdateAccount` 修改 `imap_host` 未校验凭据重传可套取存量密码/OAuth 令牌 -> 新增非微软官方主机变更重认证阻断与旧 SMTP 密码清空守卫。
  6. **[安全 P1]** Graph `InternetMessageHeaders` 经 Go `map` 随机迭代翻转大小写变体栈顶顺序 + `isPublicMailboxDomain` 遗漏多国微软个人域与部分公共邮局 -> 改为逆序 `hdr.Add` 确定性保序，并联合 `IsPersonalMicrosoftDomain`、`mailComDomains` 与主流公共邮局全集隔离跨用户伪造，同时在 `accountRecipientHints` 纳入账号已登记 `Identities`。
  7. **[工程与纵深 P1/P2]** 修复 `worker_sync.go:1051` 空 `append` 使 `go vet ./...` 零告警；`removeOutboxFiles` 增补 `isPathWithinDir` 校验；`SanitizeSensitiveError` 增补 `ya29.` / `authtoken=` / `Bearer` 脱敏；构建期采用标准库 `node:zlib` + `compress/gzip` 预压缩内嵌静态资产使单二进制降至 `16.81 MiB`。

### 产物审查 #2（Gate 2 修订复审） — 2026-12-21
- **审查者**：全新零上下文独立复审官 `caa063d7-96f2-4a8e-bb31-0958baf6697f`
- **结论**：**`PASS`**（`0` 项 `BLOCK`，Confidence `0.97`）
- **核对清单闭环结果**：
  - [x] 核查 `go.mod` 与真实 import，确认 `golang.org/x/oauth2`（含 `microsoft`/`google`/`ReuseTokenSourceWithExpiry`）、`minio/sio`、`saintfish/chardet`、`emersion/go-message/mail`、`emersion/go-sasl`、`golang.org/x/sync`、`golang.org/x/time/rate`、`hashicorp/go-retryablehttp` 与前端 `addressparser` 在业务路径中被真实调用。
  - [x] 核查 `parser.go` 已彻底删除 `looksPlausibleGBK` 及鉴权头上的 `reFallbackHeaderEmail` 回退；`smtp.go` 已彻底删除 `fmt.Fprintf` 裸拼信头与 `writeWrappedBase64`；`mailRouteDisplay.ts` 已彻底删除 `raw.split(/[,;]+/)` 与 `EMAIL_ADDR_RE`。
  - [x] 核查 `bin/mailbox-hub` 编译后精确字节数为 `17,626,066 bytes`（`16.81 MiB` < `18,874,368 bytes` / `18 MiB`），且 `CGO_ENABLED=0`、`go vet`、`go test -race`、`npm test` 全绿。
  - [x] 全新零上下文审查会话对 `git diff 739dca6..feat/v1.4` 执行 Gate 2 产物盲审并取得 `PASS`。

## 当前状态
- **Gate 1（Plan 闸门 · M1～M7 全量单版）**：否（第 1 轮 `BLOCK`） -> **是（第 2 轮 `PASS`）**
- **Gate 2（产物闸门 · M1～M3 阶段）**：否（第 1 轮 `BLOCK`） -> **是（第 2 轮 `PASS`，`caa063d7`）**
- **Gate 2（产物闸门 · M4～M7 全量终审）**：初审 `ab062527` + 红队 `0b6d7853` 检出跨视图 `account_proxy_mode` 透传、代理侧公网 IP 钉死、`VerifyRawMessageDKIM` 接入与 FTS5 `%00` 过滤；二次复审 `3440bfa7` 确认反手搓全项达标（0 手搓违规、0 死代码）并检出 HTTP 代理明文 `http://` 拨号与字面量 IP `:443` 端口两项连接层细节，已全量根治并增补回归单测 -> **终审复核闭环**
- **未决争议**：无
