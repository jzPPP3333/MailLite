# MailLite v1.4.0 版本迭代计划书（v2.2 全量单版架构、零信任安全与反手搓定稿版）

- **基线版本**：`v1.3.17` / `dev`（独立孵化工作树：`/Users/user33/Projects/MailLite-v1.4`，常驻分支：`feat/v1.4`）
- **隔离调试环境**：后端端口 `18897` | 前端 Vite 端口 `5177` | 隔离数据目录 `/tmp/maillite-v14-dev`
- **修订说明**：
  - `v2.0` 修复了初版计划中的架构与零信任安全缺陷（Graph 字符串 ID 断裂、`messages_fts` 外部内容表加列崩溃、`outbox_queue` 大附件 BLOB 内存峰值、单号代理邮箱浏览器直连外链图暴露真实 IP、信封头伪造顺序及残留 Lite 裁剪负担）。
  - `v2.1` 完成 **Gate 1 反手搓（Anti-Handcraft）全量清零改造**：全面启用 `go.mod` 已内置标准包与轻量纯 Go（`CGO_ENABLED=0`）成熟开源库，彻底根除手写分块流式加密、重复手写 OAuth2 状态机、手写 `GB18030/Big5` 置信度猜编码、`fmt.Fprintf` 裸拼 MIME 防头注入、`split` 裸切 RFC 5322 邮件地址、裸正则清洗 HTML 以及手写 SSRF/eTLD+1/DKIM 校验等造轮子隐患。
  - `v2.2` **全量归并定稿**：取消任何 `v1.5.0` 拆分说法，将全部规划模块完整纳入 **`v1.4.0` 单一版本的七大里程碑（M1 ～ M7）** 推进闭环后统一合入 `dev`（其中 M1 ～ M3 已编码完成并通过零上下文 Gate 2 盲审与全仓 `-race` 验证，单二进制实测 `16.81 MiB`，为 M4 ～ M7 预留 `1.19 MiB` 充裕体积空间）。
  - `v2.3` **增补 M8 本地可观测性**（2026-12-26）：M1 重写了存储层且通过应用内自动更新推给用户，但全仓没有请求日志、SQL 计时与 panic 兜底，桌面端日志完全不可见。新增第八个里程碑 **M8（P0）**：标准库 `log/slog` 统一日志 + lumberjack 轮转、httpsnoop 请求状态捕获与分级日志、`writeError` 5xx 结构化兜底、`sqlhooks` 驱动层慢查询与错误归因、goroutine panic 兜底；全程零遥测外传，日志经单一真源脱敏。

---

## 一、工程红线与反手搓依赖选型准则

### 1.1 五条硬性工程与安全红线

1. **单版本 Full 开发红线（对齐 `AGENTS.md` 第 4 节）**：不新增任何 `//go:build !lite`、`*_lite.go`、`IS_LITE_EDITION` 或 `sync-lite` 代码，全仓专注 Full 完整版。
2. **首屏极简按钮预算红线（对齐 `AGENTS.md` 第 6.1 节）**：阅读顶栏与列表顶栏**零新增常驻图标按钮**，低频工具统一收纳进 `⋯` 更多菜单、`⌘K` 命令面板或快捷键；单号新增治理参数全部折叠进 `SingleAccountForm.tsx` 的「高级选项」。
3. **跨工位职责隔离红线**：不添加 PWA `sw.js`；桌面自定义 `Attach` 端口与 Linux `AppImage/Flatpak` 打包归属 `MailLite-desktop`（`feat/desktop-app`），不在 `feat/v1.4` 越界混改。
4. **永久废除后台自动删远端邮件（`remote_purge_after_days`）**：防止未回源拉取的延迟大附件（`> 5MB`）永久丢失。
5. **体积、内存与反手搓硬预算**：
   - 保持纯 Go `CGO_ENABLED=0` 单二进制 `< 18 MiB`（`18,874,368 bytes`）、30 号挂机常驻内存 `< 55 MB`。
   - **体积实测账本**：开发前基线 `18,613,122 bytes`（`17.75 MiB`）；完成 M1～M3 并启用 `icon-512.png` 无损瘦身与构建期标准库 `node:zlib` + `compress/gzip` 静态资产预压缩后，当前 `bin/mailbox-hub` 实测降至 **`17,626,066 bytes`（`16.81 MiB`）**，严禁引入 `msgraph-sdk-go`（`+15MB`）、GORM 或 Bleve（`+10MB`），M4～M7 轻量纯 Go 库增量（约 `250 ~ 350 KiB`）完全处于 `18 MiB` 红线之内。

### 1.2 反手搓依赖映射总表（M1 ～ M8 全域锁定）

| 领域能力 | 复用包 / 标准库（全部纯 Go 或零重依赖） | 严禁手搓行为 |
| :--- | :--- | :--- |
| **OAuth2 / PKCE / Device Flow** | `golang.org/x/oauth2 v0.38.0`（含 `google`、`microsoft` 子包与 `ReuseTokenSourceWithExpiry`） | 严禁手写授权 URL 拼接、PKCE S256、表单换票、RFC 8628 轮询或提前过期时间窗判断 |
| **大附件流式认证加解密** | `github.com/minio/sio v0.5.1`（DARE 2.0 64KB 分块 AEAD） | 严禁基于 `cipher.NewGCM` 手写循环分块加密或使用无认证裸 `AES-CTR` |
| **裸 8-bit 简繁字符集嗅探** | `github.com/saintfish/chardet` + `golang.org/x/text v0.44.0` + `golang.org/x/net/html/charset` | 严禁手写“可打印字符率置信度”或 `looksPlausibleGBK` 裸字节区间判断 |
| **出站 MIME 生成与防头注入** | `github.com/emersion/go-message/mail v0.18.2`（`mail.CreateWriter`） | 严禁用 `fmt.Fprintf` 裸拼信头、严禁把 20MB 附件整块 Base64 进内存 |
| **SASL 认证与邮件地址解析** | `github.com/emersion/go-sasl` + 标准库 `net/mail` + 前端 `addressparser v1.0.1` | 严禁手写 `PLAIN` 状态机；严禁用正则提取鉴权收件人或用 `raw.split(/[,;]+/)` 裸切地址 |
| **并发门控、错峰与接口限流** | `golang.org/x/sync v0.25.0`（`errgroup` / `semaphore`）+ `golang.org/x/time/rate v0.16.0` | 严禁手写裸 channel 信号量、计数器 map 与时间戳 `time.Sleep` 错峰调度 |
| **Graph HTTP 退避与流式分片** | `github.com/hashicorp/go-retryablehttp v0.7.8` + 标准库 `io.NewSectionReader` | 严禁手写 `429 Retry-After` 退避循环；严禁将 `> 3MB` 附件全量读入内存切片上传 |
| **SQLite Schema 版本演进** | SQLite 原生 `PRAGMA user_version` + `database/sql.Tx` 单事务迁移表 | 严禁继续堆叠无版本号门控的逐列启动探针 `ensureColumn` |
| **HTML/CSS 清洗与反追踪** | `github.com/microcosm-cc/bluemonday v1.0.27` + `golang.org/x/net/html` + 前端 `dompurify` + 原生 `CSSStyleSheet` + MIT 兼容去追踪规则集（`tidy-url` / Brave `query_filter`） | 严禁正则清洗 HTML/XSS、严禁手写 CSS 字符级扫描器、严禁静态内嵌 `LGPL-3.0` 数据集 |
| **结构化搜索算子与安全边界** | `github.com/google/shlex` + 标准库 RE2 `regexp` + 零插值静态 `//go:embed` + `golang.org/x/net/publicsuffix` + `code.dny.dev/ssrf v0.3.0` + `github.com/emersion/go-msgauth v0.7.1` + `net/netip` | 严禁手截域名末两段算 `eTLD+1`、严禁手写残缺私网 IP 表、严禁字符串匹配 `dkim=pass` |
| **结构化日志与轮转（M8）** | 标准库 `log/slog`（`SetDefault` 桥接存量 `log`）+ `gopkg.in/natefinch/lumberjack.v2 v2.2.1` | 严禁手写日志分级 / JSON 编码器 / 按大小切割的轮转器；严禁引入 OTel、zerolog、zap 或 Sentry 类遥测上报 |
| **HTTP 请求状态捕获（M8）** | `github.com/felixge/httpsnoop v1.0.3` + 标准库 `net/http` / `crypto/rand` | 严禁手写 `Flusher / Hijacker / ReaderFrom / Pusher` 透传包装；严禁引入无条件记录 query 的 `slog-http` / `gorilla/handlers` / `chi` 请求日志中间件 |
| **SQL 耗时与错误钩子（M8）** | `github.com/qustavo/sqlhooks/v2 v2.2.0` + `modernc.org/sqlite` 文档明示的 `NewConnector` 插层 | 严禁在 `Store` 数百个调用点逐一手写计时；严禁手写 `database/sql` 驱动包装；SQL 参数值永不入日志 |
| **goroutine panic 兜底（M8）** | 标准库 `recover` + `runtime/debug.Stack` 薄封装 | 严禁改变现有崩溃语义（长驻循环必须走 `GoCritical`）；严禁新增裸 `go` 语句绕过兜底 |

---

## 二、`v1.4.0` 全量里程碑（M1 ～ M8）技术规格

### 里程碑 M1：多协议外部 ID 存储底座、严格信封头解析与百号治理（已完成）
- **双轨唯一键与版本化迁移**：基于 `PRAGMA user_version` 单事务迁移扩展 `messages(transport, remote_id, delivered_to)`、`account_folder_cursors(delta_token, next_link)`、`attachments(remote_att_id)` 与 `accounts` 8 项治理列；支持同方向 `Internet-Message-ID` 原地 IMAP -> Graph 绑定升级、`SaveMessagesBatch` 批量入库与后台休眠回填。
- **防伪造 `delivered_to` 与 `chardet` 解码**：锁定栈顶首条 `Delivered-To > Envelope-To > X-Forwarded-To > X-Original-To` + `net/mail` 严格提取（公共邮局全集隔离跨用户伪造）；`chardet` + `x/net/html/charset` + `x/text` 解码裸 8-bit `GB18030/Big5`。
- **百号治理与 RFC 6154 跳过**：`exclude_from_unified` 贯穿全视图与 `markConditionRead`；优先按 `imap.MailboxAttrAll` 跳过 `\All` 全邮件夹；`>= 8` 账号内联检索与 2～5 元组粘贴自动拆列。

### 里程碑 M2：统一 `x/oauth2`、Microsoft Graph 双通道与零落盘快查（已完成）
- **双受众与 Google OAuth2**：基于 `golang.org/x/oauth2`（`microsoft.AzureADEndpoint`、`google.Endpoint`、`ReuseTokenSourceWithExpiry`、PKCE、`DeviceAuth`）统一管理 Microsoft 双受众令牌与 Google Desktop OAuth2。
- **Graph 收发引擎**：`messages/delta` + `$batch` 附件元数据 + `retryablehttp` `429` 退避 + `410 Gone` 重置 + `SoftDeleteMessageByRemoteID` 唯一索引软删；`<= 3MB` Base64 直发，`> 3MB` 草稿（MAPI 回复头）+ `createUploadSession` `320 KiB` 整数倍 `io.NewSectionReader` 流式上传（预签名 `uploadUrl` 独立白名单且不附带 Graph Bearer 头）。
- **错峰批量验活与无痕零落盘快查**：`errgroup` + 按 `(host, proxy)` 分组 `250ms` `rate.Limiter` 批量验活；`semaphore.NewWeighted(1)` 单并发无痕快查（只读 `Select` + `BODY.PEEK` + `256 KiB` 截断 + `SecretBytes` `clear()` 擦除）。

### 里程碑 M3：多身份原路发信、流式 MIME / 外部 SMTP 解耦与 `minio/sio` 5s Undo Send（已完成）
- **多身份与流式 MIME**：`account_identities` 表与 REST 接口、`go-message/mail.CreateWriter` 流式 MIME 生成、`go-sasl` 解耦 `authUsername` 与 `MAIL FROM`、修改 `imap_host/smtp_host/smtp_username` 防套取守卫、前后端 `addressparser` + `net/mail` 全域自剔除与 `-- \n` 签名四联动。
- **流式加密 `outbox_queue`**：信封 `< 256KB` `Vault` AES-GCM 绑定 `account_id`，大附件经 `minio/sio` DARE v2 流式加密落入 `outbox_staging/q_{id}_{idx}.enc`，SQLite 单语句原子 CAS 抢占与 5s 撤回（已投递返回 `409`）+ 前端 0 流量快照回填与定时发信。

### 里程碑 M4：防关联反追踪三级策略与外链保序净化（已完成）
- **防关联铁律**：`ProxyMode == "custom"` 独立代理邮箱、无痕快查与临时分享页**默认强制锁定 `strict` 全拦外部媒体**（阻断浏览器直连暴露本机公网 IP 连坐封号；手动点击加载时由后端复用该账号独立代理 + `code.dny.dev/ssrf v0.3.0` 公网校验安全代拉取）。
- **废除正则洗 HTML**：移除 `parser.go` 的 HTML 清洗正则，后端统一采用纯 Go 白名单清洗库 **`github.com/microcosm-cc/bluemonday v1.0.27`** + 已装 **`golang.org/x/net/html`** DOM AST 遍历重写；前端富文本清洗与 `smart` 追踪像素/隐藏节点拦截统一采用 **`dompurify`**（配合浏览器原生 **`CSSStyleSheet`** API 解析样式），状态条如实区分「零外联」与「已加载 K 张外部图片」。
- **外链保序去追踪（规避 LGPL 传染）**：在 `RedirectSigner.SignURL` 签名前按原始 `RawQuery` 以 `&` 分段原位切片保序剥离追踪键（不调用 `url.Values.Encode()` 防重排破坏预签名 URL）；追踪键黑名单与云预签名豁免键采用 MIT/MPL 兼容规则源（`tidy-url` / Brave `query_filter`）编译期生成静态哈希表。

### 里程碑 M5：`attachments_fts` 附件检索、`google/shlex` 算子分词与标准库 RE2 `REGEXP`（已完成）
- **独立 `attachments_fts` 索引**：复用 `modernc.org/sqlite` 内置 `FTS5 trigram` 建立独立轻量 `attachments_fts(filename, content='attachments', content_rowid='id', tokenize='trigram')`（`< 80ms` 构建，不动存量 `messages_fts`，`< 3` 字符词走参数化 `EXISTS (... LIKE)`）。
- **结构化算子与线性时间正则**：使用纯 Go 单文件库 **`github.com/google/shlex`**（Apache-2.0，避免标准库 `text/scanner` 拆散邮箱 `@` 符号）实现引号感知词法分词解析 `from:/to:/has:attachment/has:otp/is:unread/is:starred/after:/before:/filename:` 并绑定参数化 SQL；复用 Go 标准库线性时间 **`regexp`（RE2 引擎）** 注册 SQLite 确定性标量函数（限制表达式 `<= 256` 字符、`SUBSTR(text_body,1,65536)` + `context.WithTimeout` `3s`）；补充侧栏 `saved_searches`、`Alt+F` 沉浸阅读、`Alt+C` 直拷验证码与 `?` 快捷键面板。

### 里程碑 M6：基于零插值 `//go:embed` 与标准限流原语的免密只读临时分享 `/s#mhs_<64hex>`（已完成）
- **零外部脚本单页与 Fragment 密钥**：使用纯静态零插值 **`//go:embed`** 原样输出 6KB 零外部脚本依赖的内联单页（经 `go build -ldflags=-dumpdep` 实测：`html/template.Execute` 会链接 `text/template.(*state).evalField <ReflectMethod>` 触发 `cmd/link/internal/ld/deadcode.go:143` `d.reflectSeen = true` 全局放弃未用导出方法剪枝，导致 `modernc.org/sqlite` 等方法表暴涨 `+2.97 MB` 突破 `18 MiB` 红线；因 `/s` 页面零服务端动态变量，采用纯静态 `//go:embed` + 启动期提取 `<script>` 精确计算 SHA-256 CSP + `Referrer-Policy: no-referrer` + `img-src data:`，既零手写模板替换又保住 `< 18 MiB` 体积红线），密钥走 URL Fragment `#mhs_...`（兼容路径访问 `303` 洗白地址栏），不受主站 PIN 门锁静态资源拦截影响。
- **三重水位与收件人严格子集校验**：强制叠加 `id > min_id AND created_at >= share.created_at AND received_at >= share.created_at - 5m` 三重水位防后台回填穿透；使用标准库 **`net/mail.ParseAddressList`** 对 `Delivered-To + To + Cc` 执行全量收件人严格子集校验；独立 `shareLimiter` 复用 **`golang.org/x/time/rate`**，最多 3 并发长轮询门控复用 **`golang.org/x/sync/semaphore`**。

### 里程碑 M7：零信任 RFC 8058 退订、多通道推送增强与 `net/netip` ForwardAuth SSO（已完成）
- **RFC 8058 零信任退订器**：仅限 `https://:443`；同注册主域重定向校验调用已装 **`golang.org/x/net/publicsuffix.EffectiveTLDPlusOne`**；防 SSRF 与防 DNS Rebinding 复用纯 Go **`code.dny.dev/ssrf v0.3.0`**（直连挂载 `net.Dialer.Control` 拦截全私有/CGNAT/Loopback/LinkLocal/`::ffff:` 映射段并追加阿里云 IMDS `100.100.100.200/32` 与 NAT64 `64:ff9b::/96`，代理模式在出站前与每次 `CheckRedirect` 复用同一校验器）；`dkim=pass` 批量退订准入采用 **`github.com/emersion/go-msgauth v0.7.1`**（`authres.Parse` 校验栈顶受信 MTA `Authentication-Results` 或 `dkim.Verify` 验签）。
- **推送、备份防篡改与 ForwardAuth SSO**：通知带 `[接收账号短标识]`，新增自托管 NTFY（标准库 `net/http` POST）、HMAC-SHA256 Webhook（标准库 `crypto/hmac` + `crypto/sha256`）与免打扰时段；`.mlbak` v2 导入硬编码忽略 `CustomUpdateSources / AutoUpdate / AccessPIN / TOTPSecret`；ForwardAuth SSO 仅允许环境变量显式锁定反代 CIDR，统一采用标准库 **`net/netip`**（`ParseAddrPort` + **`Addr.Unmap()`** + `Prefix.Contains`）校验底层 `r.RemoteAddr` 并用 `crypto/subtle.ConstantTimeCompare` 比对可选 `X-MailLite-Proxy-Secret`。

### 里程碑 M8：本地可观测性底座——结构化日志、请求与 SQL 耗时/错误记录（P0 实施中）
- **统一日志与脱敏单一真源**：`internal/obs.Init` 以标准库 `log/slog` JSON Handler（`io.MultiWriter(stderr, lumberjack)`）执行 `SetDefault`，存量 78 处 `log.*` 零改动结构化；文件 sink `<dataDir>/logs/maillite.log` 轮转上限约 50MB，`MAILLITE_LOG_FILE=off`（Docker）与 `MAILLITE_LOG_STDERR=0`（LaunchAgent plist）按形态关闭重复 sink。`ReplaceAttr` 钩子对消息与全部字符串属性统一 `obs.Redact`（邮箱本地部分掩码、`mht_` / `mhb_` / `mhs_` 与 Telegram Bot Token、`Bearer`），`mail.SanitizeSensitiveError` 的 7 条敏感正则上移至 `obs`，全仓仅一套脱敏规则。
- **请求日志、panic 恢复与 `writeError` 兜底**：`httpsnoop.Wrap` 挂在 `Handler()` 最外层透传 `Flusher` 等能力，仅自写分级胶水——`>=500` `Error`、`>=400` `Warn`、慢请求 `Warn`（`MAILLITE_SLOW_REQUEST_MS`，默认 2000）、其余 `Debug`；只记路由模式（`s.mux.Handler(r)`），不记 query / header / body；`recover` 后落全量堆栈并返回带 `request_id` 的 500 JSON。`writeError` 在 `>=500` 时经包装层的 `LogServerError` 落日志并把 `request_id` 写入响应体，419 处调用点零改动。
- **SQL 慢查询与错误归因**：`sqlhooks.Wrap` 经 `sqlite.NewConnector(dsn).Driver()` 包住承载 RE2 `regexp` 的驱动实例，仅记失败与耗时 ≥ `MAILLITE_SLOW_SQL_MS`（默认 200）的语句；`reason` 由 `(*sqlite.Error).Code()` 映射为 `busy / locked / ioerr / corrupt / constraint / readonly / error`，参数值永不入日志。
- **goroutine 兜底与存量迁移**：`obs.Go`（捕获后落堆栈并结束）与 `obs.GoCritical`（落堆栈后原样再 `panic`，保持现有崩溃语义）覆盖 `internal/` + `cmd/` 全部 45 处启动点（长驻循环与关键路径 9 处走 `GoCritical`）；`internal/mail` 15 处打印明文邮箱的 worker 日志改为 `account_id` + 掩码邮箱的结构化字段。

---

## 三、`v1.4.0` 研发执行与验收总表（M1 ～ M8 全量单版）

| 阶段 | 状态 | 核心交付物（含反手搓刚性技术栈） | 硬性验收指标 |
| :--- | :---: | :--- | :--- |
| **v1.4.0-M1** | 已完成 | `PRAGMA user_version` 迁移表、`transport/remote_id` 双轨唯一键、`SaveMessagesBatch`、`net/mail` 严格栈顶 `delivered_to`、`chardet` + `x/text` 裸 8-bit 简繁解码、`MailboxAttrAll` 跳过全邮件夹、`exclude_from_unified` 全链路贯穿、内联检索与静态资产瘦身 | 冷启动迁移检查 `< 1ms`；`GB18030/Big5` 0 简繁串码；引号与公共域伪造 100% 拦截；排除账号全视图 100% 一致隐藏 |
| **v1.4.0-M2** | 已完成 | `golang.org/x/oauth2` 双受众与 Google Desktop OAuth2、Graph 4 端点 DTO + `retryablehttp` + `io.NewSectionReader` `320 KiB` 整数倍流式分片上传、`x/sync` + `x/time/rate` 错峰批量验活、零落盘无痕快查（`SecretBytes` `clear()`） | 纯 Graph 收发与 `>3MB` 分片上传全通；IMAP 切 Graph 0 重复邮件；无痕快查磁盘新增文件 = `0`、内存 `clear()` 零残留 |
| **v1.4.0-M3** | 已完成 | `account_identities`、`go-message/mail.CreateWriter` 流式 MIME、`go-sasl` 外部 SMTP 解耦、`addressparser` + `net/mail` 全域自剔除、`minio/sio` DARE v2 流式加密暂存 `outbox_queue`（SQLite 原子 CAS 5s Undo Send & Send Later） | 外部 SMTP 解耦发信通过；4MB+ 附件流式加密篡改必拒、并发撤回零假成功；M1～M3 Gate 2 盲审 `PASS`（当前体积 `16.81 MiB`） |
| **v1.4.0-M4** | 已完成 | 独立代理邮箱强制 `strict` + 后端单号代理经 `code.dny.dev/ssrf` 代拉取、`bluemonday` + `x/net/html` 替换正则洗 HTML、`dompurify` + `CSSStyleSheet` 强化 `smart`、MIT 兼容规则保序去追踪 | 独立代理邮箱浏览器零直连外链泄漏真实 IP；`parser.go` HTML 正则清零；AWS S3 等预签名 URL 去追踪零破损 |
| **v1.4.0-M5** | 已完成 | 独立 `attachments_fts` trigram 索引 + `<3` 字符 `LIKE` 分支、`google/shlex` 引号感知算子解析、标准库 RE2 `REGEXP`（`5s` 限时）、`saved_searches` 与 `Alt+F / Alt+C / ?` | 10 万封库附件检索 `< 50ms` 且 2 字中文不漏搜；恶意复杂正则零 ReDoS 卡死；顶栏零新增常驻按钮 |
| **v1.4.0-M6** | 已完成 | 零插值静态 `//go:embed` 6KB 内联临时分享单页 `/s#mhs_<64hex>`、`303` 路径洗白、`received_at` 三重水位、`net/mail` 全量收件人严格子集校验、`x/time/rate` 独立限流 + `semaphore` 3 并发门控 | 开启全局 PIN 下分享页正常只读渲染且零 Referer 泄密；后台历史回填邮件零穿透；抄送跨别名邮件 100% 拦截 |
| **v1.4.0-M7** | 已完成 | `publicsuffix` + `code.dny.dev/ssrf`（含阿里云 IMDS/NAT64 及代理公网 IP 钉死）+ `go-msgauth` `dkim=pass` RFC 8058 退订、NTFY/HMAC-Webhook/免打扰、`.mlbak` v2 防覆盖门锁、`net/netip` `Addr.Unmap()` ForwardAuth SSO | 私网/IMDS/DNS Rebinding/代理绕过 100% 阻断；非 `dkim=pass` 禁批量退订；全仓 M1～M7 Gate 2 终审 `PASS`、单二进制实测 `17.43 MiB`（`< 18 MiB`） |
| **v1.4.0-M8** | 实施中 | 标准库 `log/slog` + `lumberjack.v2` 统一日志与轮转、`ReplaceAttr` 脱敏单一真源、`httpsnoop` 请求状态捕获 + 分级胶水 + panic 恢复、`writeError` 5xx 兜底、`sqlhooks/v2` 驱动层慢查询与 `reason` 归因、`obs.Go` / `GoCritical` 覆盖 45 处 goroutine | 5xx 每次请求恰一条带 `request_id` 的 `Error` 记录；含邮箱 / 令牌 / `Authorization` 的请求日志零泄漏；hook 后 `REGEXP` 与 FTS5 可用；`go vet` 零告警、`-race` 全绿、三平台交叉编译通过；二进制增量 ≤ `200 KiB` 且 < `18 MiB`；`web/` 零改动 |
