# Changelog (MailLite OnlyIn Track)

本文件独立记录 `MailLite OnlyIn`（同仓 `onlyin-v*` 纯收件与验证码提取发行轨道）的版本变更。

## [Unreleased]

### 更新说明（简体中文）

#### 新增与改进
- **迁回主仓独立轨道发布**：合并回 `jzPPP3333/MailLite` 主仓库并通过 `onlyin-v*` 独立标签发版（`--latest=false`），保留与主版本解耦的独立迭代节奏，同时共享底层 `IMAP IDLE` 收信、SQLite 索引与双视图渲染改进。
- **零外联编译与源码快照审计**：继续采用 `-tags lite` 与 `VITE_EDITION=lite` 物理剔除全部 SMTP 发信、在线翻译、外部推送与原地自更新模块，每次发版在 CI 执行 `strings` 零外联符号硬校验，并随 Release 附带纯收件裁剪源码包。

### What's New (English)

#### Added & Changed
- **Unified Repo with Independent Release Track**: Migrated back into `jzPPP3333/MailLite` under `onlyin-v*` release tags (`--latest=false`), keeping an independent release cadence while sharing core `IMAP IDLE`, SQLite, and UI fixes.
- **Zero-Outbound Build & Source Snapshot Audit**: Builds with `-tags lite` and `VITE_EDITION=lite` to exclude SMTP, translation, external push, and self-update modules, verified via CI `strings` checks and an attached read-only source archive.

---

## [v1.3.18] - 2026-12-23

### 更新说明（简体中文）

#### 新增与改进
- **纯收件独立发行版初始化**：移除全部 SMTP 发信、在线翻译、外部推送与自更新模块，只保留连接用户自有 IMAP 邮局的收信与验证码提取能力。
- **双视图只读收信与本地提码**：包含多邮箱 `IMAP IDLE` 只读同步（`BODY.PEEK[]`）、`/` 三栏与 `/tg` 对话双视图、国内外代理分流、图片/PDF 预览、5 秒撤销删除以及 `?redact=1` / `mhb_*` 脱敏接码接口。
- **三端桌面与单文件部署**：提供 Wails v3 桌面客户端（`MailLite OnlyIn`）、单文件 CLI（`maillite-onlyin`）、Homebrew Formula 与 Docker 镜像，内置 `strings` 零外联符号检查。

### What's New (English)

#### Added & Changed
- **Read-Only Edition Initialization**: Excludes SMTP sending, online translation, Bark/Telegram push, and self-update modules, retaining only user-configured IMAP sync and local OTP extraction.
- **Dual Inbox Views & Local OTP API**: Includes multi-mailbox `IMAP IDLE` read-only sync (`BODY.PEEK[]`), `/` 3-pane and `/tg` chat views, split proxy routing, offline SVG brand icons, media preview, 5-second delete `Undo`, and `?redact=1` / `mhb_*` OTP endpoints.
- **Desktop & Single-Binary Packaging**: Ships Wails v3 desktop apps (`MailLite OnlyIn`), zero-CGO CLI binaries (`maillite-onlyin`), Homebrew Formula, and multi-arch Docker images with automated `strings` checks against non-IMAP outbound symbols.
