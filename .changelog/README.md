# .changelog 变更碎片目录

本目录用于记录面向用户的版本更新条目，替代“发版前靠翻 Git 提交记录临时回忆”，同时消除多工作树并发修改 `CHANGELOG.md` 的合并冲突。

## 1. 四类 `origin` 定性枚举（入口定性不可逆）

每条碎片文件（`.changelog/YYYYMMDD-<slug>.yml`）必须明确标注 `origin`，不再依赖 Git commit 前缀（`feat:` / `fix:`）猜测归类：

- `new_feature`：全新功能，发版拼装进入 `新增与改进 / Added & Changed`。
- `enhancement`：对已有功能的体验、性能或交互改进，发版拼装进入 `新增与改进 / Added & Changed`。
- `bugfix_released`：修复**上一正式版本（最新 `v*` tag）中已经存在**的 Bug，发版拼装进入 `问题修复 / Fixed`。哪怕为了彻底修复重写了大量代码或补充了配套交互，只要触发起因是修老版本 Bug，就必须保持 `bugfix_released`，严禁升格为新增功能。
- `bugfix_unreleased`：修复**本版尚未发布的新功能**在自测或代码审阅中发现的 Bug，仅用于审计销账，发版拼装时自动跳过，不写入 `CHANGELOG.md`。

## 2. 常用命令

```bash
# 快速生成一条变更碎片
python3 scripts/changelog-audit.py new \
  --origin bugfix_released \
  --slug action-bot-unpin \
  --trigger "行动助手 Bot 之前无法取消置顶" \
  --commits 7b6a182 \
  --zh "**修复行动助手 Bot 无法取消置顶的问题**：接入置顶状态与顶部胶囊栏，支持取消与重新置顶。" \
  --en "**Action Bot Unpinning**: Connected Action Assistant to pin state and the pinned strip so it can be unpinned."

# 查看四栏对照表与交叉拦截检查
make changelog-audit

# 将碎片拼装进 CHANGELOG.md 的 [Unreleased]（保留碎片直至 make bump 盖章时自动消费）
make changelog-assemble
```

## 3. 无需写碎片的提交

纯内部重构、测试补充、文档杂项，或本版新功能自测修复如果不单独建 `bugfix_unreleased` 碎片，可在 commit message 正文加一行 Git Trailer 显式销账：

```text
Changelog: none
```
或
```text
Fixes-Unreleased: <原功能 commit 短 SHA>
```
