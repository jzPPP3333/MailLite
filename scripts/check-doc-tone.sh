#!/bin/sh
# MailLite 对外文档与更新说明「去 AI 味」自动化体检脚本
# 检查范围（默认）：README.md, README.en.md, EDITIONS.md, CHANGELOG.md, docs/local-agent-extension.md, scripts/extract-release-notes.sh
# 用法：
#   ./scripts/check-doc-tone.sh                 # 检查默认对外文档集合
#   ./scripts/check-doc-tone.sh CHANGELOG.md    # 检查指定文件

set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
cd "$ROOT_DIR"

if [ $# -eq 0 ]; then
  set -- \
    README.md \
    README.en.md \
    EDITIONS.md \
    CHANGELOG.md \
    docs/local-agent-extension.md \
    scripts/extract-release-notes.sh
fi

python3 - "$@" <<'PY'
import pathlib
import re
import sys

# 1. 高频 AI 营销黑话与浮夸修辞（仅拦截对外文档与更新说明中的口号/绝对化套话，不误伤正常技术术语）
ZH_BANNED_PATTERNS = [
    (r"赋能", "避免互联网黑话「赋能」，请直接写具体支持了什么操作"),
    (r"心智负担", "避免「零/降低心智负担」套话，请直接说明界面简化了哪一步"),
    (r"史诗级|重磅|颠覆", "避免营销夸张词（史诗级/重磅/颠覆）"),
    (r"全方位|全链路", "避免「全方位/全链路」空泛修饰，直接列出实际覆盖的环节"),
    (r"极致|丝滑", "避免主观感官词「极致/丝滑」，改写为具体延迟或渲染机制"),
    (r"零门槛", "避免「零门槛」，直接写需要填写的字段数量或步骤"),
    (r"无缝", "避免高频 AI 衔接词「无缝」，直接写自动同步/切换行为"),
    (r"彻底杜绝|彻底规避|彻底阻断|根治", "避免绝对化词汇（彻底杜绝/规避/阻断/根治），改为具体校验或修复方式"),
    (r"专为.{1,20}打造", "避免「专为……打造」宣传腔，直接说明适用场景"),
    (r"极简\s*[×xX]\s*完备", "内部设计口号不直接搬入对外文档，请用具体功能事实体现"),
    (r"渐进式披露", "避免 UX 理论术语直出，直接写哪些低频项收纳进了菜单"),
    (r"原生质感|聚光灯命令面板", "避免浮夸包装词，直接写具体界面名称或快捷键面板"),
    (r"保驾护航|焕新", "避免公关稿词汇（保驾护航/焕新）"),
]

EN_BANNED_PATTERNS = [
    (r"\bseamlessly\b|\bseamless\b", "Avoid 'seamless/seamlessly'; state the actual behavior directly"),
    (r"\bzero-friction\b", "Avoid 'zero-friction'; describe the exact steps required"),
    (r"\bultra-low\b", "Avoid 'ultra-low'; give the actual number/range instead"),
    (r"\bgame-changing\b|\brevolutionary\b|\bsupercharge\b|\bunleash\b", "Avoid marketing hype adjectives"),
    (r"\belevate\b|\bempower\b|\bdelve\b|\btestament\b", "Avoid typical LLM filler verbs/nouns"),
    (r"\bminimalist yet complete\b|\bprogressive disclosure\b", "Keep internal design slogans out of user-facing docs"),
    (r"\bdebuted\b", "Use 'Added' instead of 'Debuted' in changelogs"),
]

# 2. 装饰性贴纸 Emoji（保留 CHANGELOG 双语解析协议锚点 ### 🇨🇳 与 ### 🌐）
DECORATIVE_EMOJI_RE = re.compile(r"[✨🐛🚀🎉🌱📦🔥💡🎯⚡🛡️🌟💎🎊🏆]")

# 3. 典型 AI 排比列表句式：- **加粗长标题** — 说明
DASH_TEMPLATE_RE = re.compile(r"^\s*[-*]\s+\*\*[^*]+\*\*\s+—\s+")

CJK_RE = re.compile(r"[\u4e00-\u9fff]")
URL_OR_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)|https?://\S+")

issues = []

for arg in sys.argv[1:]:
    path = pathlib.Path(arg)
    if not path.is_file():
        issues.append(f"{arg}:1: 文件不存在")
        continue

    text = path.read_text(encoding="utf-8", errors="replace")
    in_code_block = False

    for lineno, raw_line in enumerate(text.splitlines(), start=1):
        stripped = raw_line.strip()
        if stripped.startswith("```"):
            in_code_block = not in_code_block
            continue
        if in_code_block:
            continue

        # 跳过纯 HTML 徽章 img 行
        if "<img " in raw_line and "shields.io" in raw_line:
            continue

        for pat, hint in ZH_BANNED_PATTERNS:
            m = re.search(pat, raw_line)
            if m:
                issues.append(f"{arg}:{lineno}: 检出 AI 腔词汇「{m.group(0)}」 -> {hint}")

        for pat, hint in EN_BANNED_PATTERNS:
            m = re.search(pat, raw_line, flags=re.IGNORECASE)
            if m:
                issues.append(f"{arg}:{lineno}: AI-tone phrase '{m.group(0)}' -> {hint}")

        em = DECORATIVE_EMOJI_RE.search(raw_line)
        if em:
            issues.append(f"{arg}:{lineno}: 检出装饰性 Emoji「{em.group(0)}」 -> 请保持纯文字平实标题与列表（仅保留 ### 🇨🇳 / ### 🌐 语言锚点）")

        if DASH_TEMPLATE_RE.match(raw_line):
            issues.append(f"{arg}:{lineno}: 检出「- **标题** — 描述」破折号模板句式 -> 请改用自然短句或冒号「：」")

        # 检查单条列表项是否塞爆过长（一件事一行）
        if re.match(r"^\s*[-*]\s+", raw_line):
            # 去掉链接 URL 部分，只统计读者实际阅读的字数
            readable = URL_OR_LINK_RE.sub(r"\1", stripped)
            has_cjk = bool(CJK_RE.search(readable))
            if has_cjk:
                semi_count = readable.count("；")
                # 排除 extract-release-notes.sh 中双语同行的选型说明
                is_bilingual_inline = " / *" in readable and readable.endswith("*")
                if not is_bilingual_inline and len(readable) > 150:
                    issues.append(
                        f"{arg}:{lineno}: 中文列表项过长（{len(readable)} 字 > 150 字） -> 请按「一件事一行」拆分为短句"
                    )
                if semi_count >= 3:
                    issues.append(
                        f"{arg}:{lineno}: 单条列表项连用 {semi_count} 个分号「；」 -> 请拆成多条独立说明"
                    )
            else:
                semi_count = readable.count(";")
                if len(readable) > 270:
                    issues.append(
                        f"{arg}:{lineno}: English bullet too long ({len(readable)} chars > 270) -> split into focused single-topic bullets"
                    )
                if semi_count >= 3:
                    issues.append(
                        f"{arg}:{lineno}: English bullet chains {semi_count} semicolons -> split into separate bullets"
                    )

if issues:
    print(f"[FAIL] 文档去 AI 味体检发现 {len(issues)} 处待优化项：", file=sys.stderr)
    for item in issues:
        print(f"  - {item}", file=sys.stderr)
    sys.exit(1)

print(f"[OK] 文档去 AI 味体检通过（共核验 {len(sys.argv) - 1} 个文件：句长克制、无浮夸黑话、无装饰 Emoji 堆砌）")
PY
