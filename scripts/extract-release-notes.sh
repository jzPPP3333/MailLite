#!/bin/sh
# Extract structured bilingual release notes for a given tag (or Unreleased) from CHANGELOG.md
# Usage: ./scripts/extract-release-notes.sh [v1.2.0]

set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
CHANGELOG="${ROOT_DIR}/CHANGELOG.md"

RAW_TAG="${1:-Unreleased}"
case "$RAW_TAG" in
  Unreleased|unreleased) TARGET="Unreleased" ;;
  v*) TARGET="$RAW_TAG" ;;
  *)  TARGET="v${RAW_TAG}" ;;
esac

extract_section() {
  sec="$1"
  awk -v target="$sec" '
    index($0, "## [" target "]") == 1 {
      rest = substr($0, length("## [" target "]") + 1)
      if (rest == "" || substr(rest, 1, 1) == " ") {
        found = 1
        next
      }
    }
    found && /^## \[/ { exit }
    found { print }
  ' "$CHANGELOG" | sed '/^---[[:space:]]*$/d'
}

NOTES=""
if [ -f "$CHANGELOG" ]; then
  NOTES="$(extract_section "$TARGET")"
  if [ -z "$(printf '%s' "$NOTES" | tr -d '[:space:]')" ] && [ "$TARGET" != "Unreleased" ]; then
    NOTES="$(extract_section "Unreleased")"
  fi
fi

# Trim leading and trailing blank lines
NOTES="$(printf '%s\n' "$NOTES" | awk 'NF {p=1} p' | awk '
  { lines[NR] = $0 }
  NF { last = NR }
  END { for (i = 1; i <= last; i++) print lines[i] }
')"

if [ -n "$NOTES" ]; then
  printf '%s\n\n' "$NOTES"
fi

cat <<'EOF'
<details>
<summary><strong>📦 双版本发行包选型说明 / Dual-Edition Package Guide</strong></summary>

- **🌱 Lite 多邮箱只读聚合版 (`maillite-lite-*`)**：专为多邮箱聚合且只收信用户打造。内置经典三栏 (`/`) 与 **TeleMail (`/tg`) 只读对话/频道双界面**（含智能分类、自定义文件夹、一分钟分拣与 `⌘K` 命令面板），编译期物理移除 SMTP 发信、在线翻译、iOS Bark、Telegram Bot 及后端自更新外联模块，二进制仅维持只读 IMAP 同步。
- **🚀 Full 完整功能版 (`maillite-full-*`)**：包含全部 Lite 核心能力，并内置 TeleMail 双向 SMTP 回信发附件、原位排版双语翻译（含本地敏感信息占位遮罩）、iOS Bark 锁屏自动拷码、Telegram Bot `/otp` 查码以及单文件 `SHA256SUMS.txt` 验签一键自更新。

</details>
EOF
