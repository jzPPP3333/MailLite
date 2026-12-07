# MailLite 多工作树工程与协作规范（AGENTS.md）

## 1. 工作树、常驻分支与专属端口分工

本机生产常驻服务由 `launchd`（`com.local.mailboxhub`）固定占用 **`18888`** 端口与真实数据目录 `~/.mailbox-hub`。**任何子工作树（`fix/*`、`feat/*`）严禁擅自终止/覆盖 `18888` 进程或将测试数据写入 `~/.mailbox-hub`**，请按所在工作树使用专属调试端口与隔离 `--data-dir`；主线工作树（`dev` / `main`）在修改或合入验证通过后统一通过 `make reload` 平滑热更新 `18888`：

| 工作树目录 | 常驻分支 | 后端调试端口 | Vite 端口 | 职责边界 |
| :--- | :--- | :---: | :---: | :--- |
| *（仅发版合入，不常驻检出）* | `main` | `18888` *(生产)* | — | 正式发版主干，始终与 `origin/main` 及 GitHub Release 标签严格对齐 |
| `/Users/user33/Projects/mailbox` | `dev` | `18891` | `5173` | Web 与 Go 服务端日常主开发集成线，主控发版协调入口 |
| `/Users/user33/Projects/mailbox-fix` | `fix/hotfix` | `18892` | `5174` | Bug 隔离修复与紧急热修工作树（修完交回主控会话审核后合入） |
| `/Users/user33/Projects/MailLite-ui` | `feat/ui-polish` | `18893` | `5175` | 前后端视觉质感与交互专项美化工作树 |
| `/Users/user33/Projects/MailLite-desktop` | `feat/desktop-app` | `18894` | *宿主管理* | 桌面客户端（macOS / Windows / Linux）专项工作树 |
| `/Users/user33/Projects/MailLite-mobile` | `feat/mobile-app` | `18895` | `5176` | 手机客户端（iOS / Android）专项工作树 |

**隔离联调启动示例**（以 `MailLite-ui` 为例）：
```bash
# 后端隔离数据目录预览
./bin/mailbox-hub serve --port 18893 --data-dir /tmp/maillite-ui-dev

# 前端热更新代理指向本工作树专属后端端口
cd web && VITE_DEV_PORT=5175 VITE_API_TARGET=http://127.0.0.1:18893 npm run dev
```

## 2. 每次修改完自动本地热更新（强制闭环）

每次完成代码、样式或配置修改并通过必要校验后，**必须自动完成对应环境的本地热更新并确认探针存活，严禁只改源码不刷新本地运行态被动等用户手动重启**：

1. **主线工作树（`/Users/user33/Projects/mailbox` · `dev` / `main`）**：
   - 在主线完成修改，或将 `fix/*` / `feat/*` 合入 `dev` 并通过验证后，**必须立即执行 `make reload`**：
     - 自动构建最新前端并采用 `.tmp -> mv` 原子替换 `bin/mailbox-hub`（规避 macOS 运行中二进制原地覆写引发的 `Code Signature SIGKILL`）；
     - 自动执行 `launchctl kickstart -k gui/$(id -u)/com.local.mailboxhub` 平滑重启本机 **`18888`** 常驻服务，并轮询校验 `http://127.0.0.1:18888/api/health` 就绪；
     - 若本工作树同时运行着 `18891` 调试后端且涉及 Go 改动，一并重编重启 `18891`。
2. **特性与热修子工作树（`mailbox-fix` / `MailLite-ui` / `MailLite-desktop` / `MailLite-mobile`）**：
   - 未合入 `dev` 前严禁覆盖 `18888`（`make reload` 内置分支护栏会自动拒绝非 `dev`/`main` 执行），但每次修改完必须自动热更新**本工作树专属预览环境**：
     - **纯前端改动**：确认本工作树专属端口 Vite Dev Server（`5174`~`5176`）在线并经 HMR 热更新生效；若需本地预览但尚未启动，按上表专属端口与 `VITE_API_TARGET` 自动拉起。
     - **Go 后端或单二进制内嵌前端改动**：以 `.tmp -> mv` 原子重编本工作树 `./bin/mailbox-hub`，重启本工作树专属后端端口（`18892`~`18895`，绑定 `/tmp/maillite-*-dev` 隔离目录），并校验对应端口 `/api/health` 返回 `200`。
     - **桌面客户端（`MailLite-desktop`）**：按宿主开发模式热重载或重编刷新 `desktop/dist/MailLite.app` 预览实例（保持调试数据目录隔离）。
   - 子分支审核通过合入 `dev` 后，由执行合入的主控会话紧接着在 `/Users/user33/Projects/mailbox` 运行 `make reload`，确保本机 `18888` 同步生效。

## 3. 分支治理与 Bug 隔离审核合入闭环

1. **严禁跨工作树乱切分支或堆积短期分支**：每个工作树固定检出上表对应的常驻分支；若确需临时子分支，合并后立即执行 `git branch -d <branch>` 清理。
2. **Bug 隔离修复 -> 主控审核 -> 合入主线**：
   - 开发过程中发现 Bug 时，立即交由 `/Users/user33/Projects/mailbox-fix`（`fix/hotfix`）隔离修改与自测，严禁与正在推进的 `dev` / `feat/*` 功能混改在同一分支。
   - 若采用跨平级顶层会话协同等待结果，等待方挂起前须调用带 `TimerCondition` 的 `schedule` 条件定时器保持自动唤醒。
   - `fix/hotfix` 修改与单测通过后，必须在 `fix/hotfix` 自动提交（`git commit`）并主动移交给 **`dev` 主控会话**（或原委派主控会话）统一审核验证，审核通过后再 `--no-ff` 合入 `dev`（或热修直合 `main` 并同步回 `dev`）并立即运行 `make reload` 热更新本机服务，严禁修完仅停留在 `fix/hotfix` 等用户手动搬运。
3. **OpenCodeReview 主线合入准入规范**：
   - `open-code-review`（`ocr delegate` 结合 `.opencodereview/rule.json`）**仅用于审查即将合并入主线（`dev` / `main`）的增量变更**（例如 `ocr delegate preview --from dev --to <branch>`）。
   - 尚未准备合入主线的独立特性工作树在开发期不跨界触发全量工作区 OCR 审查，主线历史已发版提交亦不重复翻查。

## 4. 双版本物理隔离红线（`Lite` vs `Full`）

每次涉及前后端公共代码或路由改动，必须确保 **`Lite` 纯收件版**维持二进制零非 IMAP 后端外联：
```bash
(cd web && npm run build:lite && npm run build)
go test -tags lite -race ./cmd/... ./internal/...
go test -race ./cmd/... ./internal/...
make build-both
! (strings ./bin/mailbox-hub-lite | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)")
```

## 5. 版本锚点与双语发版规范

- 版本号唯一真源为 `cmd/mailbox-hub/main.go` 中的 `var version = "vX.Y.Z"`，禁止手动散改各处版本号。
- 发版前先在 `CHANGELOG.md` 的 `## [Unreleased]` 补齐中英双语（`### 🇨🇳` / `### 🌐`）分类说明，再运行 `./scripts/bump-version.sh <patch|minor|major>` 自动更新全仓 12 处锚点并盖章日期；GitHub Release 构建完成后运行 `./scripts/bump-version.sh --sync-formula vX.Y.Z` 同步 Homebrew Formulae。
