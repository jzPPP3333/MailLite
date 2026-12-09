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
<summary><strong>安装包选型说明 / Package Guide</strong></summary>

- **桌面客户端 (`MailLite-Full-*`)**：提供 macOS (`macos-arm64.dmg` / `macos-x64.dmg`)、Windows (`windows-x64-setup.exe` 安装版 / `windows-x64-portable.zip` 便携版) 与 Linux (`linux-amd64.deb` / `linux-amd64-portable.tar.gz`)，校验清单为 `SHA256SUMS-desktop.txt`。 / *Native desktop apps for macOS, Windows, and Linux; checksums in `SHA256SUMS-desktop.txt`.*
- **命令行与服务端单文件 (`maillite-full-*`)**：无 CGO 纯静态单文件（内置 Web 界面，支持 `serve`、`service` 与 `SHA256SUMS.txt` 校验原地自更新），适合服务器、Homebrew 与 `install.sh` 一键部署。 / *Zero-CGO standalone server & CLI binaries with `SHA256SUMS.txt` verified self-update.*
- **纯收件独立版 (`maillite-onlyin`)**：物理移除全部 SMTP 发信、在线翻译、外部推送与自更新源码的只读收信接码版本已独立至 [jzPPP3333/maillite-onlyin](https://github.com/jzPPP3333/maillite-onlyin)。 / *Pure read-only edition lives in [jzPPP3333/maillite-onlyin](https://github.com/jzPPP3333/maillite-onlyin).*

</details>
EOF

if [ -n "$PREV_TAG" ] && [ "$TARGET" != "Unreleased" ] && [ "$PREV_TAG" != "$TARGET" ]; then
  printf '\n**Full Changelog**: https://github.com/%s/compare/%s...%s\n' "$REPO" "$PREV_TAG" "$TARGET"
fi
