# MailLite 多工作树工程与协作规范（AGENTS.md）

## 1. 工作树、常驻分支与专属端口分工

用户日常主用入口为 macOS 原生桌面客户端 **`/Applications/MailLite.app`**，本机生产常驻端口 **`18888`** 与真实数据目录 `~/.mailbox-hub` 默认由 `/Applications/MailLite.app`（或 `launchd` 服务 `com.local.mailboxhub`）托管。**任何子工作树（`fix/*`、`feat/*`）严禁擅自覆盖 `/Applications/MailLite.app`、终止/覆盖 `18888` 进程或将测试数据写入 `~/.mailbox-hub`**，请按所在工作树使用专属调试端口与隔离 `--data-dir`；主线工作树（`dev` / `main`）在修改或合入验证通过后统一通过 `make reload` 同步热更新 `/Applications/MailLite.app` 桌面端与本机 `18888` 服务：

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
# 后端隔离数据目录预览（--seed-demo 自动幂等预置双邮箱、人物对话、OTP 验证码与图片/PDF 附件模板）
./bin/mailbox-hub serve --port 18893 --data-dir /tmp/maillite-ui-dev --seed-demo

# 若预览实例已在运行或需单独补种，执行：
./bin/mailbox-hub seed-demo --data-dir /tmp/maillite-ui-dev

# 前端热更新代理指向本工作树专属后端端口
cd web && VITE_DEV_PORT=5175 VITE_API_TARGET=http://127.0.0.1:18893 npm run dev
```

## 2. 每次修改完自动本地热更新（强制闭环）

每次完成代码、样式或配置修改并通过必要校验后，**必须自动完成对应环境的本地热更新并确认探针存活，严禁只改源码不刷新本地运行态被动等用户手动重启**：

1. **主线工作树（`<PROJECTS_DIR>/mailbox` · `dev` / `main`）—— 必达 `/Applications/MailLite.app` 桌面端**：
   - **用户日常主要在 macOS 桌面客户端（`/Applications/MailLite.app`）中使用 MailLite**。在主线完成前后端或宿主修改，或将 `fix/*` / `feat/*` 合入 `dev` 并通过验证后，**必须立即执行 `make reload`（或单独桌面刷新 `make reload-app`），严禁仅更新 CLI 二进制而遗漏刷新 `/Applications/MailLite.app`**：
     - 自动构建最新前端并采用 `.tmp -> mv` 原子替换 `bin/mailbox-hub`（规避 macOS 运行中二进制原地覆写引发的 `Code Signature SIGKILL`）；
     - 自动复用最新前端重编 Wails 桌面包 `desktop/dist/MailLite.app`，在预签名就绪后优雅退出运行中的 `/Applications/MailLite.app`（精准匹配 `/Applications` 路径，绝不误杀子工作树隔离预览实例）、将旧包安全移入 `~/.Trash` 回收站并原子替换，随后 `open -g` 无抢焦点后台平滑重启桌面客户端；
     - 若本机同时配置了 `com.local.mailboxhub` `launchd` 服务则一并 `kickstart`，并轮询校验 `http://127.0.0.1:18888/api/health` 就绪；若本工作树同时运行着 `18891` 调试后端且涉及 Go 改动，一并重编重启 `18891`。
2. **特性与热修子工作树（`mailbox-fix` / `MailLite-ui` / `MailLite-desktop` / `MailLite-mobile`）**：
   - 未合入 `dev` 前严禁覆盖 `/Applications/MailLite.app` 或 `18888`（`make reload` / `make reload-app` 内置分支护栏会自动拒绝非 `dev`/`main` 执行），但每次修改完必须自动热更新**本工作树专属预览环境**：
     - **纯前端改动**：确认本工作树专属端口 Vite Dev Server（`5174`～`5176`）在线并经 HMR 热更新生效；若需本地预览但尚未启动，按上表专属端口与 `VITE_API_TARGET` 自动拉起。
     - **Go 后端或单二进制内嵌前端改动**：以 `.tmp -> mv` 原子重编本工作树 `./bin/mailbox-hub`，重启本工作树专属后端端口（`18892`～`18895`，绑定 `/tmp/maillite-*-dev` 隔离目录），并校验对应端口 `/api/health` 返回 `200`。
     - **桌面客户端（`MailLite-desktop`）**：按宿主开发模式热重载或重编刷新本工作树 `desktop/dist/MailLite.app` 预览实例（保持 `--port 18894 --data-dir /tmp/maillite-desktop-dev` 隔离，不覆盖 `/Applications/MailLite.app`）。
     - **隔离预览必须预置示例模板（严禁空态交付）**：凡向用户提供任何隔离预览地址（`18892`～`18895` 或桌面隔离实例）用于交互测试体验前，**必须通过 `--seed-demo` 启动或运行 `./bin/mailbox-hub seed-demo --data-dir <隔离目录>`**，确保页面打开即可交互体验人物双向对话、沙箱回环发信/回复、图片缩略图与 PDF 灯箱预览、新鲜 OTP 验证码与垃圾箱隔离等完整模板内容，绝不让用户面对「0 邮箱空态」屏幕。
   - 子分支审核通过合入 `dev` 后，由执行合入的主控会话紧接着在 `<PROJECTS_DIR>/mailbox` 运行 `make reload`，确保本机 `/Applications/MailLite.app` 与 `18888` 同步生效。

## 3. 分支治理与 Bug 隔离审核合入闭环

1. **严禁跨工作树乱切分支或堆积短期分支**：每个工作树固定检出上表对应的常驻分支；若确需临时子分支，合并后立即执行 `git branch -d <branch>` 清理。
2. **Bug 隔离修复 -> 主控审核 -> 合入主线**：
   - 开发过程中发现 Bug 时，立即交由 `<PROJECTS_DIR>/mailbox-fix`（`fix/hotfix`）隔离修改与自测，严禁与正在推进的 `dev` / `feat/*` 功能混改在同一分支。
   - 若采用跨平级顶层会话协同等待结果，等待方挂起前须调用带 `TimerCondition` 的 `schedule` 条件定时器保持自动唤醒。
   - `fix/hotfix` 修改与单测通过后，必须在 `fix/hotfix` 自动提交（`git commit`）并主动移交给 **`dev` 主控会话**（或原委派主控会话）统一审核验证，审核通过后再 `--no-ff` 合入 `dev`（或热修直合 `main` 并同步回 `dev`）并立即运行 `make reload` 热更新本机服务，严禁修完仅停留在 `fix/hotfix` 等用户手动搬运。
3. **OpenCodeReview 主线合入准入规范**：
   - `open-code-review`（`ocr delegate` 结合 `.opencodereview/rule.json`）**仅用于审查即将合并入主线（`dev` / `main`）的增量变更**（例如 `ocr delegate preview --from dev --to <branch>`）。
   - 尚未准备合入主线的独立特性工作树在开发期不跨界触发全量工作区 OCR 审查，主线历史已发版提交亦不重复翻查。

## 4. 本仓库仅开发与维护 Full 完整版（不再编写 Lite 版本）

- **单版本开发红线（仅写 Full，不写 Lite）**：本仓库（`MailLite`）以后**只开发、测试、构建与发布 Full 完整版**，**不再编写、适配或维护任何 Lite 纯收件版代码、兼容分支、双版本裁剪门控或构建校验**（包括新增/维护 `//go:build lite`、`//go:build !lite`、`*_lite.go`、`IS_LITE_EDITION`、`VITE_EDITION=lite`、`npm run build:lite`、`go test -tags lite`、`make build-lite`、`make build-both` 等）。
- **纯收件版独立归属**：只收信版本已完全剥离至独立仓库 `/Users/user33/Projects/maillite-onlyin`（远端坐标 `jzPPP3333/maillite-onlyin`）；主仓库日常功能开发、Bug 修复、代码审查与发版均只关注 Full 版，仅执行 Full 版构建与测试（除非用户显式要求同步至独立仓库，否则日常不主动执行 `make sync-lite`）：
```bash
(cd web && npm run build && npm test)
go test -race ./cmd/... ./internal/...
make build
```

## 5. 版本班车统筹（Release Train）、可视化驾驶舱与双语发版规范

1. **版本班车铁律（防发版混乱与多分支 `CHANGELOG` 冲突）**：
   - **`dev` 为准发版候车室**：半成品长线功能一律在 `feat/*` 子工作树小步 `commit` 孵化，100% 闭环后再 `--no-ff` 合入 `dev`，确保 `dev` 随时可发干净的 `patch` 小版本。
   - **三栏版本篮子（`TODO.md`）防混改与 AI 工位认领**：开发中途遇到的无关小瑕疵或新功能灵感，先记入 `TODO.md` 的 `📥 随手暂存箱`（或委派 `mailbox-fix` 隔离处理），严禁在当前分支顺手混改。`TODO.md` 条目支持 `[@工位目录名]` 与 `[会话:xxx]` 指派标签（如 `- [ ] [Bug] [@mailbox-fix] [会话:fe6a48a4] ...`）；各工作树 AI 会话仅认领指派给本工作树的条目（发现工作区不匹配时先提醒切换会话），完工自测后将主仓库 `<PROJECTS_DIR>/mailbox/TODO.md` 对应条目更新为 `[x]`。
   - **提交即记账、发版再写日志**：开发期各子工作树**不直接修改 `CHANGELOG.md`**；提交统一采用 Conventional Commits 前缀（`feat(模块):` / `fix(模块):` / `perf(模块):` / `chore:`），合入 `dev` 或发版后运行 `make wt-sync` 快进对齐空闲子工作树。
   - **全局雷达与可视化发版驾驶舱**：日常开工或发版前运行 `make status`（5 工作树全局雷达）、`make release-preview`（待发版 `feat/fix`/模块变更自动分拣账单），或执行 `make cockpit` 打开本地可视化驾驶舱（固定端口 `127.0.0.1:18899`，直观审查本版已修 Bug、新增功能、已修改模块/文件 Diff 及三栏待办）。
2. **版本锚点与发版步骤**：
   - 版本号唯一真源为 `cmd/mailbox-hub/main.go` 中的 `var version = "vX.Y.Z"`，禁止手动散改各处版本号。
   - 发版前先结合 `make release-preview` / `make cockpit` 账单在 `CHANGELOG.md` 的 `## [Unreleased]` 补齐中英双语（`### 更新说明（简体中文）` / `### What's New (English)`）分类说明，运行 `make doc-check` 确认无 AI 腔与无 Emoji 后，再执行 `./scripts/bump-version.sh <patch|minor|major>` 自动更新全仓锚点并盖章日期；GitHub Release 构建完成后运行 `./scripts/bump-version.sh --sync-formula vX.Y.Z` 同步 `Formula/maillite.rb`。
3. **对外文档与更新说明平实写作规范（去 AI 味红线）**：
   - **一件事一行、控制句长**：编写 `README.md`、`README.en.md`、`EDITIONS.md` 与 `CHANGELOG.md` 时，禁止把多个无关特性用分号和多重括号揉成 200+ 字长句（中文列表单条控制在 150 字以内，英文单条控制在 270 字符以内，连用分号不超过 2 个），禁止机械套用 `- **标题** — 说明` 破折号八股。
   - **禁用浮夸黑话与内部口号外溢**：严禁在对外文档和更新说明中使用「赋能 / 心智负担 / 全方位 / 全链路 / 极致 / 丝滑 / 零门槛 / 无缝 / 彻底杜绝 / 根治 / 专为…打造 / seamlessly / zero-friction / ultra-low / debuted」等 AI 腔词汇，也不要将内部设计原则术语（如「极简 × 完备」「渐进式披露」）直接搬进用户文档。
   - **更新日志全程零 Emoji 与去内部符号**：`CHANGELOG.md` 与 GitHub Release 更新说明全程不使用任何 Emoji（双语标题使用纯文字 `### 更新说明（简体中文）` 与 `### What's New (English)`，小标题使用纯文字 `#### 新增与改进` / `#### 问题修复`、英文 `#### Added & Changed` / `#### Fixed`，不贴 `🇨🇳 / 🌐 / ✨ / 🐛 / 🚀 / 🎉` 等任何 Emoji）；面向用户的更新日志只写行为变化，不堆砌内部 Hook 或私有函数名。
   - **自动化门禁核验**：每次修改对外文档或起草发版日志后，必须运行 `make doc-check`（`./scripts/check-doc-tone.sh`）与 `make version-check` 通过校验。

## 6. 极简 × 完备产品设计铁律（Minimalist Yet Complete）

1. **视觉减法与渐进式披露（Progressive Disclosure）**：
   - **默认只露高频，低频收进二级**：阅读顶栏与列表顶栏仅常驻 3～4 个最高频核心操作（如回复、星标、删除）；排版切换（富文本/原信/纯文本）、原色纸张、外链图策略、导出 `.eml` 原信等低频工具统一收纳进 **`⋯` 更多菜单**或 **`⌘K` 命令面板**。
   - **零门槛配号与表单折叠**：添加邮箱首屏默认仅展示「邮箱地址 + 授权码/密码」，服务器主机/端口、自定义 SMTP、代理策略与初始拉取封数默认折叠进「高级选项」；写信窗口默认仅露 `To`，按需点击才展开 `Cc / Bcc`。
   - **按钮预算硬约束**：新增任何功能前优先接入 `⌘K`、快捷键或 `⋯` 菜单，原则上**不增加首屏常驻按钮数量**。
2. **核心刚需零缺席与零臃肿依赖**：
   - **收发与防丢闭环**：经典三栏（`/`）与 TeleMail（`/tg`）共享统一的写信/回复/转发、`Cc / Bcc`、本地草稿自动防丢及粘贴截图/拖拽附件能力。
   - **信箱隔离与邮件基本功**：主收件箱默认隔离 `Spam/Junk` 垃圾箱并提供独立「已发送 / 垃圾邮件」视图（验证码箱跨箱兜底防漏码）；删除标配 5 秒底部 `Undo` 数据库级无损恢复；附件支持零第三方重库的图片/PDF 原生轻预览与标准 `.eml` 原信导出。
3. **UI 方案选卡前强制原位先给图再出卡（No Preview, No Card · 零自动开窗）**：
   - 凡在 UI 优化会话或前端视觉/布局/配色/组件交互迭代中需要用户做方案选择时，在调用 `ask_question` 弹出选择卡片**之前**，**必须先用浏览器实机渲染出各候选方案的高清预览截图（`.png` / `.webp`）存入当前会话 Artifact 目录，并先在当前对话正文中原位输出终端可见的可点击预览对比链接（`http://127.0.0.1:18898/view/<conversation-id>`）与不带 `!` 的截图文件链接 `[preview.png](file:///.../preview.png)`**（避免终端 TUI 折叠 `.md` Artifact 或吞掉 `![alt](file:///...)` 路径），再调用 `ask_question` 并在题干附上预览链接（禁与 `write_file` / `run_command` 同轮抢跑并发）。
   - **严禁无预览图盲选卡片，且严禁自动调用 `tern browser` / `tern split` / `tern rename` / `open` 新开分屏窗格、修改会话标签名或自动弹出外部窗口**。
