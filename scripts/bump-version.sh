#!/bin/sh
# Sync MailLite semantic version across Go binary, Makefile, Dockerfile, Web metadata & docs.
#
# Usage:
#   ./scripts/bump-version.sh patch              # e.g. v1.1.0 -> v1.1.1
#   ./scripts/bump-version.sh minor              # e.g. v1.1.0 -> v1.2.0
#   ./scripts/bump-version.sh major              # e.g. v1.1.0 -> v2.0.0
#   ./scripts/bump-version.sh v1.2.3             # explicit target version
#   ./scripts/bump-version.sh patch --dry-run    # preview changes without writing
#   ./scripts/bump-version.sh --check            # verify all version anchors match main.go
#   ./scripts/bump-version.sh --sync-formula [vX.Y.Z]  # update Formula/maillite.rb after GitHub Release is published

set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
cd "$ROOT_DIR"

REPO="${MAILLITE_REPO:-jzPPP3333/MailLite}"
DRY_RUN=0
SKIP_CHANGELOG_AUDIT=0
MODE=""
TARGET_ARG=""

usage() {
  cat <<'EOF'
MailLite Version Manager (SemVer X.Y.Z)

Usage:
  ./scripts/bump-version.sh <patch|minor|major|vX.Y.Z> [--dry-run] [--skip-changelog-audit]
  ./scripts/bump-version.sh --check
  ./scripts/bump-version.sh --sync-formula [vX.Y.Z]

Modes & Arguments:
  patch                   Increment PATCH (+0.0.1): bug fixes, security patches, docs/build tweaks
  minor                   Increment MINOR (+0.1.0, reset patch to 0): backward-compatible features
  major                   Increment MAJOR (+1.0.0, reset minor & patch to 0): breaking changes
  vX.Y.Z / X.Y.Z          Set an explicit SemVer version (e.g. v1.2.0 or v1.2.0-rc.1)
  -n, --dry-run           Preview target version and affected files without modifying disk
  --skip-changelog-audit  Bypass pre-release .changelog audit gate (emergency use only)
  -c, --check             Verify all source/doc version anchors match cmd/mailbox-hub/main.go
  --sync-formula [ver]    Refresh Formula/maillite.rb from dist/SHA256SUMS.txt or GitHub Release
  -h, --help              Show this help message
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    -n|--dry-run)
      DRY_RUN=1
      shift
      ;;
    --skip-changelog-audit)
      SKIP_CHANGELOG_AUDIT=1
      shift
      ;;
    -c|--check)
      MODE="check"
      shift
      ;;
    --sync-formula)
      MODE="sync-formula"
      if [ $# -ge 2 ] && [ "${2#-}" = "$2" ]; then
        TARGET_ARG="$2"
        shift 2
      else
        shift
      fi
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Error: unknown option '$1' (run with --help for usage)" >&2
      exit 1
      ;;
    *)
      if [ -n "$TARGET_ARG" ]; then
        echo "Error: unexpected extra argument '$1'" >&2
        exit 1
      fi
      TARGET_ARG="$1"
      shift
      ;;
  esac
done

read_current_tag() {
  sed -n 's/^var version = "\(v[^"]*\)"/\1/p' cmd/mailbox-hub/main.go | head -n 1
}

CURRENT_TAG="$(read_current_tag)"
if [ -z "$CURRENT_TAG" ]; then
  echo "Error: failed to read current version from cmd/mailbox-hub/main.go" >&2
  exit 1
fi
CURRENT_VER="${CURRENT_TAG#v}"

validate_semver() {
  ver="$1"
  if printf '%s\n' "$ver" | grep -Eq '^[0-9]+\.[0-9]+$'; then
    echo "Error: '$ver' has only 2 segments. Use 3-segment SemVer (e.g. v${ver}.0 or patch/minor)." >&2
    exit 1
  fi
  if ! printf '%s\n' "$ver" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then
    echo "Error: invalid SemVer '$ver' (expected X.Y.Z, e.g. v1.1.1 or v1.2.0)." >&2
    exit 1
  fi
}

check_consistency() {
  status=0
  echo "==> Source of truth (cmd/mailbox-hub/main.go): ${CURRENT_TAG}"

  check_item() {
    file="$1"
    actual="$2"
    expected="$3"
    label="${4:-$file}"
    if [ "$actual" = "$expected" ]; then
      printf "  [OK]   %-34s %s\n" "$label" "$actual"
    else
      printf "  [DIFF] %-34s actual='%s' expected='%s'\n" "$label" "$actual" "$expected" >&2
      status=1
    fi
  }

  cfg_ver="$(sed -n 's/^var Version = "\(v[^"]*\)"/\1/p' internal/config/config.go | head -n 1)"
  mk_ver="$(sed -n 's/^VERSION[[:space:]]*?=[[:space:]]*\([^[:space:]]*\)/\1/p' Makefile | head -n 1)"
  dk_ver="$(sed -n 's/^ARG VERSION=\([^[:space:]]*\)/\1/p' Dockerfile | head -n 1)"
  pkg_ver="$(sed -n '1,10s/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' web/package.json | head -n 1)"
  lock_root="$(sed -n '1,6s/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' web/package-lock.json | head -n 1)"
  lock_pkg="$(sed -n '7,14s/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' web/package-lock.json | head -n 1)"
  ed_ver="$(sed -n 's/^# 输出: mailbox-hub \(v[^[:space:]]*\) \[lite\].*/\1/p' EDITIONS.md | head -n 1)"
  rm_zh_ver="$(sed -n 's/.*maillite\(-full\)\{0,1\}-\(v[0-9][^[:space:]]*\)-darwin-arm64\.tar\.gz.*/\2/p' README.md | head -n 1)"
  rm_en_ver="$(sed -n 's/.*maillite\(-full\)\{0,1\}-\(v[0-9][^[:space:]]*\)-darwin-arm64\.tar\.gz.*/\2/p' README.en.md | head -n 1)"
  inst_ver="$(sed -n 's/.*--version \(v[0-9][0-9A-Za-z.-]*\).*/\1/p; s/.*(e\.g\. \(v[0-9][0-9A-Za-z.-]*\)).*/\1/p' install.sh | sort -u | tr '\n' ' ' | sed 's/[[:space:]]*$//')"

  check_item "internal/config/config.go" "$cfg_ver" "$CURRENT_TAG"
  if [ -f desktop/main.go ]; then
    desk_ver="$(sed -n 's/^var version = "\(v[^"]*\)"/\1/p' desktop/main.go | head -n 1)"
    check_item "desktop/main.go" "$desk_ver" "$CURRENT_TAG"
  fi
  check_item "Makefile" "$mk_ver" "$CURRENT_TAG"
  check_item "Dockerfile" "$dk_ver" "$CURRENT_TAG"
  check_item "web/package.json" "$pkg_ver" "$CURRENT_VER"
  check_item "web/package-lock.json (root)" "$lock_root" "$CURRENT_VER" "web/package-lock.json#root"
  check_item "web/package-lock.json (packages)" "$lock_pkg" "$CURRENT_VER" "web/package-lock.json#packages"
  if [ -f EDITIONS.md ]; then
    check_item "EDITIONS.md" "$ed_ver" "$CURRENT_TAG"
  fi
  check_item "README.md" "$rm_zh_ver" "$CURRENT_TAG"
  check_item "README.en.md" "$rm_en_ver" "$CURRENT_TAG"
  check_item "install.sh" "$inst_ver" "$CURRENT_TAG" "install.sh (examples)"

  if [ -f Formula/maillite.rb ]; then
    fm_full="$(sed -n 's/^[[:space:]]*version "\([^"]*\)".*/\1/p' Formula/maillite.rb | head -n 1)"
    if [ "$fm_full" = "$CURRENT_VER" ]; then
      printf "  [OK]   %-34s %s\n" "Formula/maillite.rb" "$fm_full"
    else
      printf "  [INFO] %-34s Formula=%s (run --sync-formula after GitHub Release %s is live)\n" \
        "Formula/maillite.rb" "$fm_full" "$CURRENT_TAG"
    fi
  fi

  return "$status"
}

sync_formula() {
  raw="${TARGET_ARG:-$CURRENT_TAG}"
  case "$raw" in
    v*) f_tag="$raw" ;;
    *)  f_tag="v${raw}" ;;
  esac
  validate_semver "${f_tag#v}"

  if [ -f "dist/SHA256SUMS.txt" ] && grep -Eq "maillite(-full)?-${f_tag}-" "dist/SHA256SUMS.txt"; then
    echo "==> Using local dist/SHA256SUMS.txt for ${f_tag}"
    sh ./scripts/render-homebrew-formula.sh "$f_tag" "dist/SHA256SUMS.txt" Formula
    return 0
  fi

  sums_url="https://github.com/${REPO}/releases/download/${f_tag}/SHA256SUMS.txt"
  tmp_dir="$(mktemp -d 2>/dev/null || mktemp -d -t maillite-sums)"
  cleanup_tmp() {
    if [ -n "${tmp_dir:-}" ] && [ -d "$tmp_dir" ]; then
      if [ -d "${HOME:-}/.Trash" ]; then
        mv "$tmp_dir" "${HOME}/.Trash/maillite_sums_tmp_$$_$(date +%s)" 2>/dev/null || true
      fi
    fi
  }
  trap cleanup_tmp EXIT INT TERM

  echo "==> Downloading ${sums_url} ..."
  if ! curl -fsSL --retry 3 "$sums_url" -o "${tmp_dir}/SHA256SUMS.txt"; then
    echo "Error: Release ${f_tag} SHA256SUMS.txt is not published yet on GitHub." >&2
    echo "Push tag '${f_tag}' first and wait for the Release workflow to finish." >&2
    exit 1
  fi
  sh ./scripts/render-homebrew-formula.sh "$f_tag" "${tmp_dir}/SHA256SUMS.txt" Formula
}

if [ "$MODE" = "check" ]; then
  check_consistency
  exit $?
fi

if [ "$MODE" = "sync-formula" ]; then
  sync_formula
  exit 0
fi

if [ -z "$TARGET_ARG" ]; then
  usage
  exit 1
fi

BASE_CORE="${CURRENT_VER%%-*}"
MAJOR="$(printf '%s' "$BASE_CORE" | cut -d. -f1)"
MINOR="$(printf '%s' "$BASE_CORE" | cut -d. -f2)"
PATCH="$(printf '%s' "$BASE_CORE" | cut -d. -f3)"

case "$TARGET_ARG" in
  patch)
    NEW_VER="${MAJOR}.${MINOR}.$((PATCH + 1))"
    ;;
  minor)
    NEW_VER="${MAJOR}.$((MINOR + 1)).0"
    ;;
  major)
    NEW_VER="$((MAJOR + 1)).0.0"
    ;;
  v*)
    NEW_VER="${TARGET_ARG#v}"
    validate_semver "$NEW_VER"
    ;;
  *)
    NEW_VER="$TARGET_ARG"
    validate_semver "$NEW_VER"
    ;;
esac

NEW_TAG="v${NEW_VER}"

echo "==> Version bump: ${CURRENT_TAG} -> ${NEW_TAG}"
if [ "$CURRENT_TAG" = "$NEW_TAG" ]; then
  echo "Note: target version matches current version (${CURRENT_TAG}); normalizing all anchors."
fi

FILES="cmd/mailbox-hub/main.go
internal/config/config.go
desktop/main.go
Makefile
Dockerfile
web/package.json
web/package-lock.json
EDITIONS.md
README.md
README.en.md
install.sh"

if [ "$SKIP_CHANGELOG_AUDIT" -eq 0 ] && [ "$CURRENT_TAG" != "$NEW_TAG" ] && [ -f "scripts/changelog-audit.py" ] && command -v python3 >/dev/null 2>&1; then
  echo "==> Running changelog fragment & blame audit gate..."
  if [ "$DRY_RUN" -eq 1 ]; then
    python3 ./scripts/changelog-audit.py release-gate --dry-run
  else
    python3 ./scripts/changelog-audit.py release-gate
  fi
fi

if [ "$DRY_RUN" -eq 1 ]; then
  echo "==> Dry run enabled (no files modified). Target anchors:"
  for f in $FILES; do
    echo "  - $f -> ${NEW_TAG} (npm: ${NEW_VER})"
  done
  if [ -f "CHANGELOG.md" ] && ! grep -Fq "## [${NEW_TAG}]" "CHANGELOG.md"; then
    echo "  - CHANGELOG.md -> stamp ## [${NEW_TAG}] - $(date +%Y-%m-%d)"
  fi
  echo "  - Formula/maillite.rb skipped intentionally until Release ${NEW_TAG} publishes SHA256SUMS.txt"
  exit 0
fi

# Rewrite helper: writes transformed content to a same-directory temp file (preserving mode) then atomically renames it into place
rewrite_file() {
  file="$1"
  script="$2"
  tmp_file="$(mktemp "${file}.tmp.XXXXXX")"
  cp -p "$file" "$tmp_file"
  if awk -v tag="$NEW_TAG" -v ver="$NEW_VER" "$script" "$file" > "$tmp_file"; then
    mv "$tmp_file" "$file"
  else
    rm -f "$tmp_file"
    exit 1
  fi
}

rewrite_file "cmd/mailbox-hub/main.go" '
  /^var version = "v[^"]*"$/ { $0 = "var version = \"" tag "\"" }
  { print }
'

rewrite_file "internal/config/config.go" '
  /^var Version = "v[^"]*"$/ { $0 = "var Version = \"" tag "\"" }
  { print }
'

if [ -f "desktop/main.go" ]; then
  rewrite_file "desktop/main.go" '
    /^var version = "v[^"]*"$/ { $0 = "var version = \"" tag "\"" }
    { print }
  '
fi

rewrite_file "Makefile" '
  /^VERSION[[:space:]]*\?=[[:space:]]*v[^[:space:]]*$/ { $0 = "VERSION     ?= " tag }
  { print }
'

rewrite_file "Dockerfile" '
  /^ARG VERSION=v[^[:space:]]*$/ { $0 = "ARG VERSION=" tag }
  { print }
'

rewrite_file "web/package.json" '
  NR <= 10 && /^[[:space:]]*"version":[[:space:]]*"[^"]*"/ {
    sub(/"version":[[:space:]]*"[^"]*"/, "\"version\": \"" ver "\"")
  }
  { print }
'

rewrite_file "web/package-lock.json" '
  NR <= 14 && /^[[:space:]]*"version":[[:space:]]*"[^"]*"/ {
    sub(/"version":[[:space:]]*"[^"]*"/, "\"version\": \"" ver "\"")
  }
  { print }
'

if [ -f "EDITIONS.md" ]; then
  rewrite_file "EDITIONS.md" '
    /^# 输出: mailbox-hub v[^[:space:]]* \[lite\]/ {
      sub(/mailbox-hub v[^[:space:]]*/, "mailbox-hub " tag)
    }
    { print }
  '
fi

rewrite_file "README.md" '
  /maillite(-full)?-v[0-9][^[:space:]]*-darwin-arm64\.tar\.gz/ {
    gsub(/maillite-full-v[0-9][^[:space:]]*-darwin-arm64\.tar\.gz/, "maillite-full-" tag "-darwin-arm64.tar.gz")
    gsub(/maillite-v[0-9][^[:space:]]*-darwin-arm64\.tar\.gz/, "maillite-" tag "-darwin-arm64.tar.gz")
  }
  { print }
'

rewrite_file "README.en.md" '
  /maillite(-full)?-v[0-9][^[:space:]]*-darwin-arm64\.tar\.gz/ {
    gsub(/maillite-full-v[0-9][^[:space:]]*-darwin-arm64\.tar\.gz/, "maillite-full-" tag "-darwin-arm64.tar.gz")
    gsub(/maillite-v[0-9][^[:space:]]*-darwin-arm64\.tar\.gz/, "maillite-" tag "-darwin-arm64.tar.gz")
  }
  { print }
'

rewrite_file "install.sh" '
  /--version v[0-9][0-9A-Za-z.-]*/ {
    gsub(/--version v[0-9][0-9A-Za-z.-]*/, "--version " tag)
  }
  /\(e\.g\. v[0-9][0-9A-Za-z.-]*\)/ {
    gsub(/\(e\.g\. v[0-9][0-9A-Za-z.-]*\)/, "(e.g. " tag ")")
  }
  { print }
'

# Automatically stamp [Unreleased] in CHANGELOG.md with the new release tag & date if not already present
if [ -f "CHANGELOG.md" ] && ! grep -Fq "## [${NEW_TAG}]" "CHANGELOG.md"; then
  REL_DATE="$(date +%Y-%m-%d)"
  cl_tmp="$(mktemp "CHANGELOG.md.tmp.XXXXXX")"
  cp -p "CHANGELOG.md" "$cl_tmp"
  if awk -v tag="$NEW_TAG" -v dt="$REL_DATE" '
    /^## \[Unreleased\]/ && !stamped {
      print "## [Unreleased]"
      print ""
      print "---"
      print ""
      print "## [" tag "] - " dt
      stamped = 1
      next
    }
    { print }
  ' "CHANGELOG.md" > "$cl_tmp"; then
    mv "$cl_tmp" "CHANGELOG.md"
  else
    rm -f "$cl_tmp"
    exit 1
  fi
  echo "  [STAMP]  CHANGELOG.md                       ## [${NEW_TAG}] - ${REL_DATE}"
  if [ -f "scripts/changelog-audit.py" ] && command -v python3 >/dev/null 2>&1; then
    python3 ./scripts/changelog-audit.py consume
  fi
fi

CURRENT_TAG="$(read_current_tag)"
CURRENT_VER="${CURRENT_TAG#v}"
check_consistency

cat <<EOF

==> Next steps to cut release ${NEW_TAG}:
  1. make test && make build
  2. git add -A && git commit -m "chore(release): bump version to ${NEW_TAG}"
  3. git tag ${NEW_TAG} && git push origin main ${NEW_TAG}
  4. Wait for GitHub Actions Release workflow to finish, then refresh Homebrew Formula:
     ./scripts/bump-version.sh --sync-formula ${NEW_TAG}
EOF
