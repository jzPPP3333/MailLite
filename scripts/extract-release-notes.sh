#!/bin/sh
# Extract structured bilingual release notes for a given tag (or Unreleased) from CHANGELOG.md
# Falls back to git-cliff (cliff.toml) if CHANGELOG.md has no matching notes, and appends Full Changelog diff link.
# Usage: ./scripts/extract-release-notes.sh [v1.3.1]

set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
CHANGELOG="${ROOT_DIR}/CHANGELOG.md"
CLIFF_CONFIG="${ROOT_DIR}/cliff.toml"
REPO="${MAILLITE_REPO:-jzPPP3333/MailLite}"

RAW_TAG="${1:-Unreleased}"
case "$RAW_TAG" in
  Unreleased|unreleased) TARGET="Unreleased" ;;
  v*) TARGET="$RAW_TAG" ;;
  *)  TARGET="v${RAW_TAG}" ;;
esac

find_prev_tag() {
  target_tag="$1"
  if ! git -C "$ROOT_DIR" rev-parse --git-dir >/dev/null 2>&1; then
    return 0
  fi
  tags="$(git -C "$ROOT_DIR" tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-version:refname 2>/dev/null || true)"
  if [ -z "$tags" ]; then
    return 0
  fi
  if [ "$target_tag" = "Unreleased" ]; then
    printf '%s\n' "$tags" | head -n 1
    return 0
  fi
  if printf '%s\n' "$tags" | grep -Fxq "$target_tag"; then
    printf '%s\n' "$tags" | awk -v t="$target_tag" '
      $0 == t { seen = 1; next }
      seen { print; exit }
    '
  else
    printf '%s\n' "$tags" | head -n 1
  fi
}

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

PREV_TAG="$(find_prev_tag "$TARGET")"
NOTES=""
if [ -f "$CHANGELOG" ]; then
  NOTES="$(extract_section "$TARGET")"
  if [ -z "$(printf '%s' "$NOTES" | tr -d '[:space:]')" ] && [ "$TARGET" != "Unreleased" ]; then
    NOTES="$(extract_section "Unreleased")"
  fi
fi

# Fallback to git-cliff when CHANGELOG.md has no entry for the requested version
if [ -z "$(printf '%s' "$NOTES" | tr -d '[:space:]')" ] && command -v git-cliff >/dev/null 2>&1 && [ -f "$CLIFF_CONFIG" ]; then
  END_REF="HEAD"
  if [ "$TARGET" != "Unreleased" ] && git -C "$ROOT_DIR" rev-parse -q --verify "refs/tags/${TARGET}" >/dev/null 2>&1; then
    END_REF="$TARGET"
  fi
  if [ -n "$PREV_TAG" ]; then
    NOTES="$(git-cliff --repository "$ROOT_DIR" --config "$CLIFF_CONFIG" "${PREV_TAG}..${END_REF}" --strip all 2>/dev/null || true)"
  else
    NOTES="$(git-cliff --repository "$ROOT_DIR" --config "$CLIFF_CONFIG" --latest --strip all 2>/dev/null || true)"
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

if [ -n "$PREV_TAG" ] && [ "$TARGET" != "Unreleased" ] && [ "$PREV_TAG" != "$TARGET" ]; then
  printf '\n**Full Changelog**: https://github.com/%s/compare/%s...%s\n' "$REPO" "$PREV_TAG" "$TARGET"
fi
