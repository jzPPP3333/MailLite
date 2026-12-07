# MailLite 多工作树工程与协作规范（AGENTS.md）

## 1. 工作树、常驻分支与专属端口分工

本机生产常驻服务由 `launchd`（`com.local.mailboxhub`）固定占用 **`18888`** 端口与真实数据目录 `~/.mailbox-hub`。**任何子工作树（`fix/*`、`feat/*`）严禁擅自终止/覆盖 `18888` 进程或将测试数据写入 `~/.mailbox-hub`**，请按所在工作树使用专属调试端口与隔离 `--data-dir`；主线工作树（`dev` / `main`）在修改或合入验证通过后统一通过 `make reload` 平滑热更新 `18888`：

| 工作树目录 | 常驻分支 | 后端调试端口 | Vite 端口 | 职责边界 |
| :--- | :--- | :---: | :---: | :--- |
| *（仅发版合入，不常驻检出）* | `main` | `18888` *(生产)* | — | 正式发版主干，始终与 `origin/main` 及 GitHub Release 标签严格对齐 |
| `<PROJECTS_DIR>/mailbox` | `dev` | `18891` | `5173` | Web 与 Go 服务端日常主开发集成线，主控发版协调入口 |
| `<PROJECTS_DIR>/mailbox-fix` | `fix/hotfix` | `18892` | `5174` | Bug 隔离修复与紧急热修工作树（修完交回主控会话审核后合入） |
| `<PROJECTS_DIR>/MailLite-ui` | `feat/ui-polish` | `18893` | `5175` | 前后端视觉质感与交互专项美化工作树 |
| `<PROJECTS_DIR>/MailLite-desktop` | `feat/desktop-app` | `18894` | *宿主管理* | 桌面客户端（macOS / Windows / Linux）专项工作树 |
| `<PROJECTS_DIR>/MailLite-mobile` | `feat/mobile-app` | `18895` | `5176` | 手机客户端（iOS / Android）专项工作树 |

**隔离联调启动示例**（以 `MailLite-ui` 为例）：
```bash
# 后端隔离数据目录预览
./bin/mailbox-hub serve --port 18893 --data-dir /tmp/maillite-ui-dev

# 前端热更新代理指向本工作树专属后端端口
cd web && VITE_DEV_PORT=5175 VITE_API_TARGET=http://127.0.0.1:18893 npm run dev
```

## 2. 每次修改完自动本地热更新（强制闭环）

每次完成代码、样式或配置修改并通过必要校验后，**必须自动完成对应环境的本地热更新并确认探针存活，严禁只改源码不刷新本地运行态被动等用户手动重启**：

1. **主线工作树（`<PROJECTS_DIR>/mailbox` · `dev` / `main`）**：
   - 在主线完成修改，或将 `fix/*` / `feat/*` 合入 `dev` 并通过验证后，**必须立即执行 `make reload`**：
     - 自动构建最新前端并采用 `.tmp -> mv` 原子替换 `bin/mailbox-hub`（规避 macOS 运行中二进制原地覆写引发的 `Code Signature SIGKILL`）；
     - 自动执行 `launchctl kickstart -k gui/$(id -u)/com.local.mailboxhub` 平滑重启本机 **`18888`** 常驻服务，并轮询校验 `http://127.0.0.1:18888/api/health` 就绪；
     - 若本工作树同时运行着 `18891` 调试后端且涉及 Go 改动，一并重编重启 `18891`。
2. **特性与热修子工作树（`mailbox-fix` / `MailLite-ui` / `MailLite-desktop` / `MailLite-mobile`）**：
   - 未合入 `dev` 前严禁覆盖 `18888`（`make reload` 内置分支护栏会自动拒绝非 `dev`/`main` 执行），但每次修改完必须自动热更新**本工作树专属预览环境**：
     - **纯前端改动**：确认本工作树专属端口 Vite Dev Server（`5174`~`5176`）在线并经 HMR 热更新生效；若需本地预览但尚未启动，按上表专属端口与 `VITE_API_TARGET` 自动拉起。
     - **Go 后端或单二进制内嵌前端改动**：以 `.tmp -> mv` 原子重编本工作树 `./bin/mailbox-hub`，重启本工作树专属后端端口（`18892`~`18895`，绑定 `/tmp/maillite-*-dev` 隔离目录），并校验对应端口 `/api/health` 返回 `200`。
     - **桌面客户端（`MailLite-desktop`）**：按宿主开发模式热重载或重编刷新 `desktop/dist/MailLite.app` 预览实例（保持调试数据目录隔离）。
   - 子分支审核通过合入 `dev` 后，由执行合入的主控会话紧接着在 `<PROJECTS_DIR>/mailbox` 运行 `make reload`，确保本机 `18888` 同步生效。

## 3. 分支治理与 Bug 隔离审核合入闭环

1. **严禁跨工作树乱切分支或堆积短期分支**：每个工作树固定检出上表对应的常驻分支；若确需临时子分支，合并后立即执行 `git branch -d <branch>` 清理。
2. **Bug 隔离修复 -> 主控审核 -> 合入主线**：
   - 开发过程中发现 Bug 时，立即交由 `<PROJECTS_DIR>/mailbox-fix`（`fix/hotfix`）隔离修改与自测，严禁与正在推进的 `dev` / `feat/*` 功能混改在同一分支。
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

## 5. 版本班车统筹（Release Train）、可视化驾驶舱与双语发版规范

1. **版本班车铁律（防发版混乱与多分支 `CHANGELOG` 冲突）**：
   - **`dev` 为准发版候车室**：半成品长线功能一律在 `feat/*` 子工作树小步 `commit` 孵化，100% 闭环后再 `--no-ff` 合入 `dev`，确保 `dev` 随时可发干净的 `patch` 小版本。
   - **三栏版本篮子（`TODO.md`）防混改与 AI 工位认领**：开发中途遇到的无关小瑕疵或新功能灵感，先记入 `TODO.md` 的 `📥 随手暂存箱`（或委派 `mailbox-fix` 隔离处理），严禁在当前分支顺手混改。`TODO.md` 条目支持 `[@工位目录名]` 与 `[会话:xxx]` 指派标签（如 `- [ ] [Bug] [@mailbox-fix] [会话:fe6a48a4] ...`）；各工作树 AI 会话仅认领指派给本工作树的条目（发现工作区不匹配时先提醒切换会话），完工自测后将主仓库 `<PROJECTS_DIR>/mailbox/TODO.md` 对应条目更新为 `[x]`。
   - **提交即记账、发版再写日志**：开发期各子工作树**不直接修改 `CHANGELOG.md`**；提交统一采用 Conventional Commits 前缀（`feat(模块):` / `fix(模块):` / `perf(模块):` / `chore:`），合入 `dev` 或发版后运行 `make wt-sync` 快进对齐空闲子工作树。
   - **全局雷达与可视化发版驾驶舱**：日常开工或发版前运行 `make status`（5 工作树全局雷达）、`make release-preview`（待发版 `feat/fix`/模块变更自动分拣账单），或执行 `make cockpit` 打开本地可视化驾驶舱（固定端口 `127.0.0.1:18899`，直观审查本版已修 Bug、新增功能、已修改模块/文件 Diff 及三栏待办）。
2. **版本锚点与发版步骤**：
   - 版本号唯一真源为 `cmd/mailbox-hub/main.go` 中的 `var version = "vX.Y.Z"`，禁止手动散改各处版本号。
   - 发版前先结合 `make release-preview` / `make cockpit` 账单在 `CHANGELOG.md` 的 `## [Unreleased]` 补齐中英双语（`### 🇨🇳` / `### 🌐`）分类说明，再运行 `./scripts/bump-version.sh <patch|minor|major>` 自动更新全仓 12 处锚点并盖章日期；GitHub Release 构建完成后运行 `./scripts/bump-version.sh --sync-formula vX.Y.Z` 同步 Homebrew Formulae。

## 6. 极简 × 完备产品设计铁律（Minimalist Yet Complete）

1. **视觉减法与渐进式披露（Progressive Disclosure）**：
   - **默认只露高频，低频收进二级**：阅读顶栏与列表顶栏仅常驻 3～4 个最高频核心操作（如回复、星标、删除）；排版切换（富文本/原信/纯文本）、原色纸张、外链图策略、导出 `.eml` 原信等低频工具统一收纳进 **`⋯` 更多菜单**或 **`⌘K` 命令面板**。
   - **零门槛配号与表单折叠**：添加邮箱首屏默认仅展示「邮箱地址 + 授权码/密码」，服务器主机/端口、自定义 SMTP、代理策略与初始拉取封数默认折叠进「高级选项」；写信窗口默认仅露 `To`，按需点击才展开 `Cc / Bcc`。
   - **按钮预算硬约束**：新增任何功能前优先接入 `⌘K`、快捷键或 `⋯` 菜单，原则上**不增加首屏常驻按钮数量**。
2. **核心刚需零缺席与零臃肿依赖**：
   - **收发与防丢闭环（Full 版）**：经典三栏（`/`）与 TeleMail（`/tg`）共享统一的写信/回复/转发、`Cc / Bcc`、本地草稿自动防丢及粘贴截图/拖拽附件能力。
   - **信箱隔离与邮件基本功（双版本通用）**：主收件箱默认隔离 `Spam/Junk` 垃圾箱并提供独立「已发送 / 垃圾邮件」视图（验证码箱跨箱兜底防漏码）；删除标配 5 秒底部 `Undo` 数据库级无损恢复；附件支持零第三方重库的图片/PDF 原生轻预览与标准 `.eml` 原信导出。
3. **UI 方案选卡前强制先出预览图（No Preview, No Card）**：
   - 凡在 UI 优化会话或前端视觉/布局/配色/组件交互迭代中需要用户做方案选择时，在调用 `ask_question` 弹出选择卡片（或询问多方案取舍）**之前**，**必须先产出并向用户展示各候选方案的真实可视化预览图**（如基于 `18893 / 5175` 隔离环境或高保真原型的浏览器实机渲染截图、前后对比图或同屏交互预览），确保用户先看图后选卡，**严禁无预览图仅凭文字描述让用户盲选卡片**。
