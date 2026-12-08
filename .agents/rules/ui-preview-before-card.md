---
trigger: always_on
description: MailLite UI 优化与视觉方案选卡原位“先给图、再出选卡”强制规范
---

# UI 方案选卡前置预览图铁律（No Preview, No Card · 原位零开窗）

1. **原位先给图（含可见可点击链接）、再弹选择卡片**：
   - 每次需要用户对界面视觉、排版布局、色彩质感、图标按钮或交互细节进行方案选择时，在调用 `ask_question` 之前，**必须先在隔离环境（如 `18893` / `5175`）或高保真 HTML 原型中用浏览器实机渲染出各候选方案截图（`.png` / `.webp`）存入当前会话 Artifact 目录**。
   - 适配终端 `agy` TUI 渲染特性：仅调用 `write_file` 创建 `.md` Artifact 只会折叠显示 `Created file.`，且带感叹号的图片语法 `![alt](file:///...)` 会被终端吞掉路径只剩 `!alt` 文字。因此必须在当前对话正文（`content`）中**先输出原位可点击的本地预览对比链接 `http://127.0.0.1:18898/view/<conversation-id>` 与不带 `!` 的普通文件链接 `[方案预览.png](file:///.../方案预览.png)`**，随后再调用 `ask_question`（并在 `question` 题干中同步附上该预览链接；禁止与 `write_file` / `run_command` 在同一轮并发抢跑弹卡）。
   - **严禁自动开窗或改标签**：严禁自动调用 `tern browser open`、`tern split`、`tern rename` 或系统 `open` 新开分屏窗格、改动会话标签名或自动弹出外部浏览器窗口；所有预览入口一律原位保留在当前对话与选卡内供用户按需点击查看。
2. **极简 × 完备基线衔接**：
   - 始终遵守工作区 `AGENTS.md` 第 6 节《极简 × 完备产品设计铁律》（零 AI 彩光/浮夸装饰、首屏仅露高频动作、低频项收纳进 `⋯` 菜单或 `⌘K`）；UI 方案全部落地并在 `feat/ui-polish` 自测提交后，主动通知 `dev` 主控会话统一执行 OCR 准入并合入主线。
