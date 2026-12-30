#!/bin/sh
# Extract structured bilingual release notes for Full (vX.Y.Z) or OnlyIn (onlyin-vX.Y.Z) tracks.
# Full track reads CHANGELOG.md; OnlyIn track reads CHANGELOG.onlyin.md (falling back to CHANGELOG.md).
# Usage:
#   ./scripts/extract-release-notes.sh [v1.3.23]
#   ./scripts/extract-release-notes.sh [onlyin-v1.4.0]

set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
CLIFF_CONFIG="${ROOT_DIR}/cliff.toml"
REPO="${MAILLITE_REPO:-jzPPP3333/MailLite}"

RAW_TAG="${1:-Unreleased}"
IS_ONLYIN=0
SEMVER_SECTION=""

case "$RAW_TAG" in
  onlyin-Unreleased|onlyin-unreleased)
    IS_ONLYIN=1
    TARGET="Unreleased"
    SEMVER_SECTION="Unreleased"
    ;;
  onlyin-v*)
    IS_ONLYIN=1
    TARGET="$RAW_TAG"
    SEMVER_SECTION="${RAW_TAG#onlyin-}"
    ;;
  onlyin-*)
    IS_ONLYIN=1
    SEMVER_SECTION="v${RAW_TAG#onlyin-}"
    TARGET="onlyin-${SEMVER_SECTION}"
    ;;
  Unreleased|unreleased)
    TARGET="Unreleased"
    SEMVER_SECTION="Unreleased"
    ;;
  v*)
    TARGET="$RAW_TAG"
    SEMVER_SECTION="$RAW_TAG"
    ;;
  *)
    TARGET="v${RAW_TAG}"
    SEMVER_SECTION="$TARGET"
    ;;
esac

if [ "$IS_ONLYIN" -eq 1 ] && [ -f "${ROOT_DIR}/CHANGELOG.onlyin.md" ]; then
  CHANGELOG="${ROOT_DIR}/CHANGELOG.onlyin.md"
else
  CHANGELOG="${ROOT_DIR}/CHANGELOG.md"
fi

find_prev_tag() {
  target_tag="$1"
  if ! git -C "$ROOT_DIR" rev-parse --git-dir >/dev/null 2>&1; then
    return 0
  fi
  if [ "$IS_ONLYIN" -eq 1 ]; then
    tags="$(git -C "$ROOT_DIR" tag -l 'onlyin-v[0-9]*.[0-9]*.[0-9]*' --sort=-version:refname 2>/dev/null || true)"
  else
    tags="$(git -C "$ROOT_DIR" tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-version:refname 2>/dev/null || true)"
  fi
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
  file="$2"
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
  ' "$file" | sed '/^---[[:space:]]*$/d'
}

PREV_TAG="$(find_prev_tag "$TARGET")"
NOTES=""
if [ -f "$CHANGELOG" ]; then
  NOTES="$(extract_section "$TARGET" "$CHANGELOG")"
  if [ -z "$(printf '%s' "$NOTES" | tr -d '[:space:]')" ] && [ "$SEMVER_SECTION" != "$TARGET" ]; then
    NOTES="$(extract_section "$SEMVER_SECTION" "$CHANGELOG")"
  fi
  if [ -z "$(printf '%s' "$NOTES" | tr -d '[:space:]')" ] && [ "$TARGET" != "Unreleased" ]; then
    NOTES="$(extract_section "Unreleased" "$CHANGELOG")"
  fi
fi

# Fallback to git-cliff when CHANGELOG has no entry for the requested version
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

if [ "$IS_ONLYIN" -eq 1 ]; then
  cat <<'EOF'
<details>
<summary><strong>安装包选型说明 / Package Guide (MailLite OnlyIn)</strong></summary>

- **纯收件桌面客户端 (`MailLite-OnlyIn-*`)**：提供 macOS (`macos-arm64.dmg` / `macos-x64.dmg`)、Windows (`windows-x64-setup.exe` 安装版 / `windows-x64-portable.zip` 便携版) 与 Linux (`linux-amd64.deb` / `linux-amd64-portable.tar.gz`)，校验清单为 `SHA256SUMS-desktop.txt`。 / *Read-only native desktop apps for macOS, Windows, and Linux; checksums in `SHA256SUMS-desktop.txt`.*
- **纯收件命令行与服务端单文件 (`maillite-onlyin-*`)**：物理剔除全部 SMTP 发信、在线翻译与外部推送模块（经 `strings` 零外联符号校验），仅保留 GitHub 官方源 SHA-256 验签自更新，支持 `install-onlyin.sh` 一键部署。 / *Zero-CGO read-only server & CLI binaries verified free of SMTP/translate/push symbols (`SHA256SUMS.txt`).*
- **源码级审计快照 (`maillite-onlyin-*-source.tar.gz`)**：随本 Release 附带已物理剥离全部外联源码文件的纯收件独立代码树归档，可直接解压审计或离线构建。 / *Standalone stripped read-only source archive for direct code audit and offline builds.*

</details>
EOF
else
  cat <<'EOF'
<details>
<summary><strong>安装包选型说明 / Package Guide</strong></summary>

- **桌面客户端 (`MailLite-Full-*`)**：提供 macOS (`macos-arm64.dmg` / `macos-x64.dmg`)、Windows (`windows-x64-setup.exe` 安装版 / `windows-x64-portable.zip` 便携版) 与 Linux (`linux-amd64.deb` / `linux-amd64-portable.tar.gz`)，校验清单为 `SHA256SUMS-desktop.txt`。 / *Native desktop apps for macOS, Windows, and Linux; checksums in `SHA256SUMS-desktop.txt`.*
- **命令行与服务端单文件 (`maillite-full-*`)**：无 CGO 纯静态单文件（内置 Web 界面，支持 `serve`、`service` 与 `SHA256SUMS.txt` 校验原地自更新），适合服务器、Homebrew 与 `install.sh` 一键部署。 / *Zero-CGO standalone server & CLI binaries with `SHA256SUMS.txt` verified self-update.*
- **纯收件独立轨道 (`onlyin-v*`)**：物理剔除全部 SMTP 发信、在线翻译与外部推送模块的只读收信接码版本在本仓库通过 `onlyin-v*` 标签独立发布，仅保留 GitHub 官方源验签自更新，可通过 `install-onlyin.sh` 安装。 / *Pure read-only edition is published independently in this repository under `onlyin-v*` release tags.*

</details>
EOF
fi

if [ -n "$PREV_TAG" ] && [ "$TARGET" != "Unreleased" ] && [ "$PREV_TAG" != "$TARGET" ]; then
  printf '\n**Full Changelog**: https://github.com/%s/compare/%s...%s\n' "$REPO" "$PREV_TAG" "$TARGET"
fi
