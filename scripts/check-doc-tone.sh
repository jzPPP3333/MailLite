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
    CHANGELOG.onlyin.md \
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

# 2. 装饰性贴纸 Emoji（CHANGELOG 与发版说明全程零 Emoji，包括不使用国旗/地球等标题 Emoji）
DECORATIVE_EMOJI_RE = re.compile(r"[✨🐛🚀🎉🌱📦🔥💡🎯⚡🛡️🌟💎🎊🏆]")
CHANGELOG_ANY_EMOJI_RE = re.compile(r"[\U0001F1E6-\U0001F1FF\U0001F300-\U0001FAFF\u2600-\u27BF]")

# 3. 典型 AI 排比列表句式：- **加粗长标题** — 说明
DASH_TEMPLATE_RE = re.compile(r"^\s*[-*]\s+\*\*[^*]+\*\*\s+—\s+")

# 4. GFM 单波浪号删除线防误伤（GitHub GFM 支持单波浪号 ~text~ 删除线，同段出现两个半角 ~ 会吞掉 ~ 如 14~15 变 1415 并画上整段删除线）
INLINE_CODE_RE = re.compile(r"`[^`\n]+`")
MD_LINK_URL_RE = re.compile(r"(\[[^\]]*\])\([^)\n]+\)")
HTML_ATTR_URL_RE = re.compile(r'\b(?:href|src)="[^"]*"')
DOUBLE_TILDE_RE = re.compile(r"~~[^~\n]+~~")
ASCII_TILDE_RANGE_RE = re.compile(r"(?:\d|__CODE__)\s*~\s*(?:\d|__CODE__)")
RAW_TILDE_RANGE_RE = re.compile(r"(?:`[^`\n]+`|\d+)\s*~\s*(?:`[^`\n]+`|\d+)")
SINGLE_TILDE_RE = re.compile(r"(?<!~)~(?!~)")
LIST_OR_NUM_BULLET_RE = re.compile(r"^(?:[-*+]|\d+\.)\s+")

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
    para_tilde_lines = []

    def flush_para_tildes():
        if len(para_tilde_lines) >= 2:
            first_ln = para_tilde_lines[0]
            lines_desc = ", ".join(str(x) for x in para_tilde_lines)
            issues.append(
                f"{arg}:{first_ln}: 同一段落/行内检出 {len(para_tilde_lines)} 个裸半角波浪号「~」（行 {lines_desc}） -> GitHub GFM 会将成对单波浪号 `~...~` 渲染为删除线并吞掉 `~`，请改用全角「～」/半字线「–」或放入反引号代码内"
            )
        para_tilde_lines.clear()

    for lineno, raw_line in enumerate(text.splitlines(), start=1):
        stripped = raw_line.strip()
        if stripped.startswith("```"):
            flush_para_tildes()
            in_code_block = not in_code_block
            continue
        if in_code_block:
            continue

        if not stripped or stripped.startswith("#") or stripped == "---":
            flush_para_tildes()
            if not stripped:
                continue

        is_table_row = stripped.startswith("|")
        if is_table_row or LIST_OR_NUM_BULLET_RE.match(stripped):
            flush_para_tildes()

        # 跳过纯 HTML 徽章 img 行
        if "<img " in raw_line and "shields.io" in raw_line:
            continue

        # 检查非代码正文中是否存在半角 ~ 数值区间或成对裸 ~（.sh 脚本仅检查内嵌文档说明行）
        if path.suffix != ".sh" or CJK_RE.search(raw_line) or stripped.startswith(("-", "*", "<")):
            cleaned_tilde = INLINE_CODE_RE.sub("__CODE__", raw_line)
            cleaned_tilde = MD_LINK_URL_RE.sub(r"\1()", cleaned_tilde)
            cleaned_tilde = HTML_ATTR_URL_RE.sub("", cleaned_tilde)
            cleaned_tilde = DOUBLE_TILDE_RE.sub("", cleaned_tilde)

            m_range = ASCII_TILDE_RANGE_RE.search(cleaned_tilde)
            if m_range:
                orig_m = RAW_TILDE_RANGE_RE.search(raw_line)
                sample = orig_m.group(0) if orig_m else m_range.group(0)
                issues.append(
                    f"{arg}:{lineno}: 检出半角波浪号区间「{sample}」 -> GitHub GFM 支持单波浪号 `~...~` 删除线（同段两个 `~` 会吞掉波浪号如 14~15 变 1415 并画删除线），中文区间请改用全角「～」，英文请改用半字线「–」"
                )

            for _ in SINGLE_TILDE_RE.findall(cleaned_tilde):
                para_tilde_lines.append(lineno)

            if is_table_row:
                flush_para_tildes()

        for pat, hint in ZH_BANNED_PATTERNS:
            m = re.search(pat, raw_line)
            if m:
                issues.append(f"{arg}:{lineno}: 检出 AI 腔词汇「{m.group(0)}」 -> {hint}")

        for pat, hint in EN_BANNED_PATTERNS:
            m = re.search(pat, raw_line, flags=re.IGNORECASE)
            if m:
                issues.append(f"{arg}:{lineno}: AI-tone phrase '{m.group(0)}' -> {hint}")

        is_release_notes_doc = (
            path.name.upper().startswith("CHANGELOG")
            or "release-notes" in path.name.lower()
            or "release_notes" in path.name.lower()
        )
        em = (
            CHANGELOG_ANY_EMOJI_RE.search(raw_line)
            if is_release_notes_doc
            else DECORATIVE_EMOJI_RE.search(raw_line)
        )
        if em:
            issues.append(f"{arg}:{lineno}: 检出 Emoji「{em.group(0)}」 -> 更新说明与对外文档请保持纯文字标题与列表（使用 ### 更新说明（简体中文） / ### What's New (English)）")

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

    flush_para_tildes()

if issues:
    print(f"[FAIL] 文档去 AI 味与排版体检发现 {len(issues)} 处待优化项：", file=sys.stderr)
    for item in issues:
        print(f"  - {item}", file=sys.stderr)
    sys.exit(1)

print(f"[OK] 文档去 AI 味与排版体检通过（共核验 {len(sys.argv) - 1} 个文件：句长克制、无浮夸黑话、无装饰 Emoji、无 GFM 单波浪号删除线隐患）")
PY
