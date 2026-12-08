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
<summary><strong>版本与安装包说明 / Edition & Package Guide</strong></summary>

- **Lite 纯收件版 (`maillite-lite-*` / `MailLite-Lite-*`)**：仅用于多邮箱只读收信与提取验证码（含 `/` 三栏与 `/tg` 对话视图）；编译期移除了 SMTP 发信、在线翻译、Bark/Telegram 推送与自更新代码，程序只连接你配置的 IMAP 服务器。 / *Read-only inbox & OTP hub (`/` & `/tg`); excludes SMTP, online translation, Bark/TG push, and self-update code at compile time.*
- **Full 完整版 (`maillite-full-*` / `MailLite-Full-*`)**：包含 Lite 全部功能，以及 SMTP 双向收发、远端 `Sent` 同步、中英互译（本地先遮罩验证码与密钥）、Bark/Telegram 推送、TOTP 两步验证与 `SHA256SUMS.txt` 校验自更新。 / *Adds two-way SMTP compose (`Sent` sync), secret-masked `zh-CN ⇄ en` translation, Bark/TG alerts, TOTP 2FA, and `SHA256SUMS.txt` verified self-update.*

</details>
EOF
