# MailLite 多工作树工程与协作规范（AGENTS.md）

## 1. 工作树、常驻分支与专属端口分工

本机生产常驻服务由 `launchd`（`com.local.mailboxhub`）固定占用 **`18888`** 端口与真实数据目录 `~/.mailbox-hub`。**任何开发/预览任务严禁擅自终止 `18888` 进程或将测试数据写入 `~/.mailbox-hub`**，请按所在工作树使用专属调试端口与隔离 `--data-dir`：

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

## 2. 分支治理与 Bug 隔离审核合入闭环

1. **严禁跨工作树乱切分支或堆积短期分支**：每个工作树固定检出上表对应的常驻分支；若确需临时子分支，合并后立即执行 `git branch -d <branch>` 清理。
2. **Bug 隔离修复 -> 主控审核 -> 合入主线**：
   - 开发过程中发现 Bug 时，立即交由 `/Users/user33/Projects/mailbox-fix`（`fix/hotfix`）隔离修改与自测，严禁与正在推进的 `dev` / `feat/*` 功能混改在同一分支。
   - 若采用跨平级顶层会话协同等待结果，等待方挂起前须调用带 `TimerCondition` 的 `schedule` 条件定时器保持自动唤醒。
   - `fix/hotfix` 修改与单测通过后，必须在 `fix/hotfix` 自动提交（`git commit`）并主动移交给 **`dev` 主控会话**（或原委派主控会话）统一审核验证，审核通过后再 `--no-ff` 合入 `dev`（或热修直合 `main` 并同步回 `dev`），严禁修完仅停留在 `fix/hotfix` 等用户手动搬运。
3. **OpenCodeReview 主线合入准入规范**：
   - `open-code-review`（`ocr delegate` 结合 `.opencodereview/rule.json`）**仅用于审查即将合并入主线（`dev` / `main`）的增量变更**（例如 `ocr delegate preview --from dev --to <branch>`）。
   - 尚未准备合入主线的独立特性工作树在开发期不跨界触发全量工作区 OCR 审查，主线历史已发版提交亦不重复翻查。

## 3. 双版本物理隔离红线（`Lite` vs `Full`）

每次涉及前后端公共代码或路由改动，必须确保 **`Lite` 纯收件版**维持二进制零非 IMAP 后端外联：
```bash
(cd web && npm run build:lite && npm run build)
go test -tags lite -race ./cmd/... ./internal/...
go test -race ./cmd/... ./internal/...
make build-both
! (strings ./bin/mailbox-hub-lite | grep -E "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)")
```

## 4. 版本锚点与双语发版规范

- 版本号唯一真源为 `cmd/mailbox-hub/main.go` 中的 `var version = "vX.Y.Z"`，禁止手动散改各处版本号。
- 发版前先在 `CHANGELOG.md` 的 `## [Unreleased]` 补齐中英双语（`### 🇨🇳` / `### 🌐`）分类说明，再运行 `./scripts/bump-version.sh <patch|minor|major>` 自动更新全仓 12 处锚点并盖章日期；GitHub Release 构建完成后运行 `./scripts/bump-version.sh --sync-formula vX.Y.Z` 同步 Homebrew Formulae。
