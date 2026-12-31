# onlyin-readonly-v2 公共契约（立骨基线）

- 工作项：#1（maillite-onlyin，纯收件版 MailLite OnlyIn）
- 集成分支：`feat/onlyin-readonly-v2`（自 `origin/main` f8e130b 切出，本地 `main` 不动）
- 原则：只收不发、默认零外联（v4 主人拍板修订：恢复 GitHub 更新检查，允许向 `api.github.com`/`github.com` 查询更新，设置内提供显式开关默认开启，可关闭）；复用现有底座（go-imap/v2、go-message、modernc sqlite、internal/crypto、internal/otp、notify hub、desktop），不新增依赖、不新增 SQLite 表/迁移、**本轮不写 `internal/store/`**、不引入任何旁路开关。

## 1. 配置契约（`internal/config`，立骨已落）

| 字段 | 默认值 | 说明 |
|---|---|---|
| `Config.StrictReadonly bool` | `true` | 严格只读模式：禁止一切 IMAP Flag 回写；INBOX 以 `SelectOptions{ReadOnly: true}` 选择。仅显式 `--strict-readonly=false`（或等价配置）可关闭，关闭后沿用现有内存 Flag 队列语义（离线丢失为已知限制，本轮不做持久化）。 |
| `Config.Host string` | `127.0.0.1` | 默认仅回环监听；Docker/NAS 需显式 `--host 0.0.0.0`。 |
| `Config.AllowLAN`（在 `store.SystemSettings`，不改） | `false` | 非回环令牌 API 必须 `AllowLAN=true` 且直连。 |

`internal/app/engine.go` 的接线（`mgr.SetStrictReadonly(cfg.StrictReadonly)`，位于 `mail.NewManager(...)` 之后）由立骨在列A 合入 `SetStrictReadonly` 后补一行；切片不改 `internal/app/engine.go`。

## 2. 列A（同步内核）契约：`internal/mail`

- 方法：`func (m *Manager) SetStrictReadonly(enabled bool)`；零值/未调用时按严格只读（`true`）处理，并发安全（atomic 或 mutex）。
- 严格只读生效时：
  - `QueueFlagUpdate` 不产生任何队列项（返回前直接拒绝/忽略）；
  - `flushFlagMutations` 不发出任何 IMAP `STORE`（即使进程重启后也不得回放任何 `STORE`）；
  - INBOX 同步选择使用只读 `SelectOptions{ReadOnly: true}`（`TestReadonlySelectInbox` 用 mock IMAP 断言 EXAMINE/ReadOnly）；
  - 本地已读/星标/删除仍只写本地 SQLite（既有路径不变）。
- Flag 对账（P1）：增量同步对已入库 UID 周期性 `UID FETCH <range> (UID FLAGS)` 轻量对账，把远端 `\Seen/\Flagged` 合并到本地，不改写本地用户显式操作时间戳；限频复用同连接；如服务器声明 CONDSTORE 可走 go-imap/v2 既有能力，不手写协议。
- 同步指标（新增 `internal/mail/sync_stats.go`，内存原子计数、无新依赖、无新表）：

```go
type AccountSyncStats struct {
	AccountID           int64  `json:"account_id"`
	LastSyncAt          string `json:"last_sync_at"`           // RFC3339，未同步过为空字符串
	ConsecutiveFailures int    `json:"consecutive_failures"`
	LastSyncDurationMs  int64  `json:"last_sync_duration_ms"`
	IdleHits            int64  `json:"idle_hits"`
	LastErrorKind       string `json:"last_error_kind"`
}

func (m *Manager) Stats() []AccountSyncStats // 按 AccountID 升序；无账号时返回空切片（非 nil 可选）
```

- 列A 测试：`TestStrictReadonlyNeverStoresFlags`、`TestStrictReadonlyNoReplayAfterRestart`、`TestReadonlySelectInbox`、`TestFlagReconcileMergesRemoteSeen`、`TestSyncStatsCounters`；`go test -race ./internal/mail/...` 全绿。**不写** `TestFlagQueuePersisted`（已延期）。

## 3. 列B（OTP 与只读 API）契约：`internal/server` + `internal/otp`

- 远程图片（Lite）：`internal/server/handlers_messages.go` 归列C，列B 不改。
- API 授权边界（`internal/server/server.go` 路径分发前置网络守卫）：
  - `/api/v1/*`、`/api/bot/v1/*` 不再先于 `RequireAuth/AllowLAN`/回环校验短路放行；
  - 回环直连：仅 `Authorization: Bearer` / `X-API-Token` / `X-Bot-Token` 头令牌；`mht_*` 与 `mhb_*` 一律拒绝 `?token=`；非法 Host 头 403；
  - 非回环：仅 `AllowLAN=true` 且直连（无 `hasProxyForwardHeaders`、非 Tailscale 对端）且持有效头令牌；否则 403，不返回任何邮件/验证码元数据；不存在 `RequireAuth` 例外，不引入 `token_api_require_lan` 之类旁路配置；
  - 携带反代转发头或来自 Tailscale 网关的令牌 API 请求一律 403；
  - 复用 `checkAuthRateLimit/recordAuthFailure` 与 `handlers_bot.go` 每 Bot 并发上限；仅凭据合法且进入等待的 `wait` 长轮询不计失败，错误/缺失凭据带 `wait` 仍计失败；
  - 不做通用令牌桶；
  - 默认监听地址已由立骨改为 `127.0.0.1`。
  - 错误码：统一 403（无权限/非允许网络）、401（凭据缺失或无效，若现有约定为 403 则沿用现有约定并在测试中固定）、429/423 沿用现有失败限流状态码，不新增错误码体系。
- 同步指标端点（新增 `internal/server/handlers_sync_stats.go`，路由注册行归列B）：`GET /api/system/sync-stats`，仅回环/管理员可读；响应 JSON：

```json
{"ok": true, "accounts": [{"account_id": 1, "last_sync_at": "2026-12-23T01:00:00Z", "consecutive_failures": 0, "last_sync_duration_ms": 120, "idle_hits": 3, "last_error_kind": ""}]}
```

  读取列A `Manager.Stats()`；列B 可先按上表接口编码，编译依赖列A合入后的 `mail.AccountSyncStats` / `(*mail.Manager).Stats()`。
- OTP：新增 `BenchmarkExtractWithHints`（基线写入 `docs/otp-baseline.md`）、`FuzzExtractWithHints`（60s 无 panic）；`/api/v1/otp/latest` 的 `wait`/幂等行为回归测试；`mhb_*` 的 `consume` 原子锁不变。
- 列B 测试：`TestTokenAPIsRequireLANMatrix`、`TestTokenAPIsRejectInvalidHost`、`TestTokenAPIsRejectProxyForwardHeaders`、`TestTokenAPIsRejectTailscalePeer`、`TestTokenAPIsRejectQueryToken`、`TestTokenAPIsAllowLoopbackWithBearer`、`TestTokenAPIsBadTokenStillCountsWithWait`、`TestBotLongPollNotThrottled`；`go test -race ./internal/otp/... ./internal/server/...` 全绿。

## 4. 列C（前端/桌面与更新功能）契约（v4 修订）

- **更新检查恢复（主人拍板 B，2026-12-23）**：恢复原有 GitHub Releases 更新检查（`web/src/hooks/useUpdateAvailability.ts`、`web/src/utils/updateRelease.ts`、`web/src/utils/updateAvailability.ts`、`UpdateModal.tsx`、`GitHubIcon.tsx`、桌面帮助菜单「检查软件更新」与 Releases/GitHub 外链，涉及 `desktop/menu.go`）；「关于」页在本地版本号之外恢复手动检查入口。
- **显式开关**：设置中提供「自动检查更新」开关（默认开启，保持原体验）；`localStorage` 键固定为 `mh_auto_check_updates`（值 `'1'`/`'0'`，缺省/异常按开启处理）。关闭后立即停止并清理所有定时器与 `visibilitychange`/`focus`/`online` 监听（运行期由开切关即时生效，不残留单次挂载监听），**不发起任何后台自动更新请求**，仅保留本地版本展示；多个订阅者共享一组定时器。该开关为纯前端偏好，与后端 `SystemSettings.AutoUpdate`（Lite 恒为 `false`，仅控二进制自更新）彻底去耦，不得调用 `saveUpdateConfig({auto_update})` 写后端。
- **允许出站（唯一清单，v4）**：仅限 ① IMAP 连接（含用户显式代理）；② 用户主动添加 Outlook 时的 `login.microsoftonline.com` OAuth；③ 添加自定义域名时的 DNS MX 查询；④ 更新检查：`api.github.com`（仅 `repos/jzPPP3333/maillite-onlyin/releases` Releases API）与 `github.com`（仅 `github.com/jzPPP3333/maillite-onlyin` 与 `github.com/jzPPP3333/MailLite` 的仓库主页/Releases/Issues 外链）。**URL 构造约束**：Lite 更新检查必须复用唯一静态字面量常量 `GITHUB_RELEASES_API_URL = https://api.github.com/repos/jzPPP3333/maillite-onlyin/releases?per_page=12`，运行时仅可用 `.replace(OFFICIAL_GITHUB_REPO, targetRepo)` 派生官方仓库 URL，禁止以 `api.github.com` 为前缀做模板拼接或读取后端/用户配置的自定义 repo，确保 dist 与二进制中 `api.github.com` 只出现该完整官方字面量并可通过精确正则审计。后端自更新仍由 `selfupdate_lite.go` 物理短路，不恢复二进制自动下载；`handlers_update_common.go` 现有 `autoUpdate=false`（Lite）与版本/配置载荷保持不变，不新增联网端点。其他外部出站一律禁止（翻译、Telegram、Bark、SMTP 等）。
- **手动检查与自动检查边界**：手动检查入口（关于页/桌面菜单「检查软件更新」）只在用户点击时调用 `checkSystemUpdate`（直连上述官方 Releases API），不受自动开关关闭影响；自动开关仅控制定时/唤醒触发的静默检查。`checkSystemUpdate` 在 `web/src/api/client.ts` 的 Lite 分支恢复为真实实现（`checkGitHubReleaseFromBrowser`），不得保留 no-op 空对象桩。
- **Lite 远程图片强制阻断**：后端 `handlers_messages.go` 在 Lite 下无条件 `allowRemoteImg=false`，忽略 `?remote_img=1` 与任何设置项，CSP 恒为 `img-src 'self' data:`；前端 Lite 删除远程图片加载入口与开关，不渲染/注入任何 `http(s)` 图片地址；旧 `localStorage mh_allow_remote_images=1` 偏好被忽略。不做域名白名单。
- **运行时外链与更新响应安全边界**：① 前端更新检查仅从浏览器直连 `https://api.github.com` 官方 Releases API，请求不携带任何凭证/Cookie（`credentials: 'omit'`，`redirect: 'error'`），不读取后端或用户配置的自定义 repo/镜像源，不调用 `/api/system/update/stage` 或 `/api/system/update/apply`；② Releases API 返回的 `html_url`/`release_url` 及资源下载链接必须经既有 `sanitizeOfficialGitHubUrl` 校验——仅允许 `https://github.com/` 下精确官方仓库路径（`/jzPPP3333/maillite-onlyin/...` 或 `/jzPPP3333/MailLite/...`），非法/异源链接一律丢弃不展示不跳转；③ 桌面帮助菜单外链仅允许通过既有 `OpenExternal` 打开上述官方 `https://github.com/<OfficialRepo>` 路径，禁止任意 URL；补桌面/前端回归单测覆盖非法链接被拒。
- **混合文件恢复纪律**：`App.tsx`、`SettingsModal.tsx`、`client.ts` 等混合文件只能按段恢复更新相关代码，严禁整文件回退覆盖远程图片强制阻断与 Lite 沙箱过滤。
- **既有测试改造**：`web/tests/liteOffline.test.ts` 保留远程图片强制阻断断言（旧偏好与 `remote_img=1` 零外部 `src`），将旧「Lite 更新零请求/无手动入口」断言改写为 v4 行为——默认开启时按 3.5s 首检 + 15 分钟周期检查 `api.github.com`、共享单一定时器、开关关闭后立即停表且零请求、手动检查可触发、dist 含官方更新 URL；旧 `useUpdateAvailability`/updateRelease 相关测试恢复并适配开关。
- **验收**：`cd web && for f in tests/*.test.ts; do node "$f" || exit 1; done` 全过且覆盖上述 v4 行为与远程图片零外部 `src`；`npm run build` 通过；`cd desktop && go test -race ./...` 与 `go test -race ./internal/server/...` 通过。列C 独立验收不含 `make audit-no-external`/`make build`，二者归 integration 合入后验收。

## 5. 列D（测试、基准、审计）契约

- 仅改：新增 `internal/mail/mock_*_test.go`、`internal/store/*_test.go`、`Makefile`（审计目标）、`scripts/` 只读审计脚本、新增端到端回归测试；不改生产代码，不写 `docs/otp-baseline.md`（归列B，只读取并断言阈值）。
- 升级 `make audit-no-external`（v4 修订，唯一口径）：`scripts/audit-no-external.mjs` 不再把更新检查调度代码当禁词（允许 `useUpdateAvailability`、`mh_auto_check_updates`、`mh_update_availability_v1`、`.checkSystemUpdate(`、`GITHUB_RELEASES_API_URL` 及官方 Releases URL 常量）；继续禁止 dist 出现 `/api/system/update/stage`、`/api/system/update/apply`、非官方 `api.github.com` 路径、`translate.google`、`api.telegram.org`、`api.day.app`、`net/smtp`。扫描 `internal/server/dist`（含 lite 产物）+ Go 源码（`cmd/`、`internal/`、`desktop/` 非 `_test.go`）：Go 源码一律禁止 `api.github.com`；`dist` 中 `api.github.com` 仅允许官方仓库 Releases URL `api.github.com/repos/jzPPP3333/maillite-onlyin/releases`（可带 `/...` 路径或 `?...` 查询串），并正向断言该官方更新 URL 存在；`dist` 与 Go 源码均禁止 `translate.google`、`api.telegram.org`、`api.day.app`、`net/smtp`。由于 `go:embed all:dist`，二进制 `strings` 审计按同一精确规则：仅放行 `api.github.com/repos/jzPPP3333/maillite-onlyin/releases`，其他任何 `api.github.com` 形态（裸域名、其他仓库/路径）及上述四类禁串一律报错，并保持 fail-closed（拒 symlink/缺失/空/非普通文件、`command -v` 预检、`mktemp`+`trap`、退出码分流）。含反例注入测试证明可检出被禁标记，并证明官方 Releases URL 可通过二进制审计。
- 验收：`go test -race ./...` 与 `cd desktop && go test -race ./...` 全绿；同步指标端点集成测试通过；无新增 CGO 依赖。

## 6. 切片边界（互不重叠）

| 切片 | 工作区 | 写权限 | 禁写 |
|---|---|---|---|
| 立骨 | `integration`（`feat/onlyin-readonly-v2`） | `internal/config/config.go`、`internal/app/engine.go`（列A 合入后补一行 `SetStrictReadonly` 接线）、`docs/onlyin-readonly-v2-contract.md` | 其余全部 |
| W2-A | `w2a-sync` | `internal/mail/worker.go`、`worker_sync.go`、`worker_backfill.go`、`manager.go`、`internal/mail/*_test.go`、新增 `internal/mail/sync_stats.go` | `internal/store/`、`internal/server/`、`web/` |
| W2-B | `w2b-api` | `internal/otp/`、`docs/otp-baseline.md`、`internal/server/handlers_automation.go`、`handlers_bot.go`、`server.go`、新增 `internal/server/handlers_sync_stats.go` 与对应 `_test.go` | `internal/store/`、`internal/mail/`、`handlers_messages.go`、`web/` |
| W2-C | `w2c-web` | `web/src/`、`web/tests/`、`web/package.json`（测试脚本）、`desktop/tray.go`、`desktop/notify.go`、`desktop/menu.go`、`internal/server/handlers_messages.go`（仅 CSP/远程图片）、`internal/server/pairing_test.go` | `internal/server/server.go`、`internal/mail/`、`Makefile` |
| W2-D | `w2d-qa` | 新增 `internal/mail/mock_*_test.go`、`internal/store/*_test.go`、`Makefile`、`scripts/` 审计脚本、新增端到端回归测试 | 生产代码、`docs/otp-baseline.md` |

- 全切片禁止：`internal/store/` 生产代码（D 的 `*_test.go` 除外）、`go.mod`/`go.sum`、新增 SQLite 表/迁移、`ANTI_HANDCRAFT.md`。
