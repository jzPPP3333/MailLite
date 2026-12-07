#!/bin/sh
# MailLite one-line installer for macOS & Linux (amd64 / arm64)
# Verifies official SHA-256 checksums against SHA256SUMS.txt before installing.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --lite
#   curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh -s -- --version v1.2.3 --dir ~/.local/bin

set -eu

REPO="${MAILLITE_REPO:-jzPPP3333/MailLite}"
EDITION="${EDITION:-full}"
VERSION="${VERSION:-}"
INSTALL_DIR="${INSTALL_DIR:-}"
BIN_NAME="${BIN_NAME:-}"

usage() {
  cat <<'EOF'
MailLite Installer (macOS & Linux · SHA-256 Verified)

Options:
  --full              Install Full Flagship Edition (default)
  --lite              Install Lite Pure-Inbox Edition (zero outbound SMTP/push/translate)
  --version <vX.Y.Z>  Install a specific release tag (default: latest release)
  --dir <path>        Target directory (default: /usr/local/bin if writable, else ~/.local/bin)
  --bin-name <name>   Installed executable name (default: maillite, or maillite-lite for --lite)
  -h, --help          Show this help message
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --full)
      EDITION="full"
      shift
      ;;
    --lite)
      EDITION="lite"
      shift
      ;;
    --version|-v)
      [ $# -ge 2 ] || { echo "Error: --version requires a value (e.g. v1.2.3)" >&2; exit 1; }
      VERSION="$2"
      shift 2
      ;;
    --dir|-d)
      [ $# -ge 2 ] || { echo "Error: --dir requires a directory path" >&2; exit 1; }
      INSTALL_DIR="$2"
      shift 2
      ;;
    --bin-name)
      [ $# -ge 2 ] || { echo "Error: --bin-name requires a binary name" >&2; exit 1; }
      BIN_NAME="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown argument '$1' (use --help for usage)" >&2
      exit 1
      ;;
  esac
done

case "$EDITION" in
  full|lite) ;;
  *)
    echo "Error: invalid EDITION '$EDITION' (expected 'full' or 'lite')" >&2
    exit 1
    ;;
esac

if [ -z "$BIN_NAME" ]; then
  if [ "$EDITION" = "lite" ]; then
    BIN_NAME="maillite-lite"
  else
    BIN_NAME="maillite"
  fi
fi

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: required command '$1' not found in PATH." >&2
    exit 1
  fi
}

fetch_url() {
  url="$1"
  out="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 "$url" -o "$out"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$out" "$url"
  else
    echo "Error: neither 'curl' nor 'wget' is available." >&2
    exit 1
  fi
}

compute_sha256() {
  file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$file" | awk '{print $NF}'
  else
    echo "Error: no SHA-256 tool found (need sha256sum, shasum, or openssl)." >&2
    exit 1
  fi
}

need_cmd uname
need_cmd tar
need_cmd awk
need_cmd mktemp

UNAME_S="$(uname -s)"
case "$UNAME_S" in
  Darwin) OS="darwin" ;;
  Linux)  OS="linux" ;;
  *)
    echo "Error: unsupported OS '$UNAME_S'. Please download Windows/other builds from:" >&2
    echo "  https://github.com/${REPO}/releases/latest" >&2
    exit 1
    ;;
esac

UNAME_M="$(uname -m)"
case "$UNAME_M" in
  x86_64|amd64)  ARCH="amd64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *)
    echo "Error: unsupported CPU architecture '$UNAME_M' (supported: amd64, arm64)." >&2
    exit 1
    ;;
esac

TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t maillite-install)"
cleanup() {
  if [ -n "${TMP_DIR:-}" ] && [ -d "$TMP_DIR" ]; then
    # Move temporary staging files to user Trash on macOS if present, or clean empty temp dir
    if [ "$OS" = "darwin" ] && [ -d "${HOME:-}/.Trash" ]; then
      mv "$TMP_DIR" "${HOME}/.Trash/maillite_installer_tmp_$$_$(date +%s)" 2>/dev/null || true
    else
      rm -rf "$TMP_DIR" 2>/dev/null || true
    fi
  fi
}
trap cleanup EXIT INT TERM

if [ -z "$VERSION" ]; then
  API_JSON="${TMP_DIR}/latest.json"
  echo "==> Resolving latest release of ${REPO}..."
  fetch_url "https://api.github.com/repos/${REPO}/releases/latest" "$API_JSON"
  VERSION="$(tr -d '\r\n' < "$API_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
  if [ -z "$VERSION" ]; then
    echo "Error: failed to resolve latest release tag from GitHub API. Pass --version v1.2.3 explicitly." >&2
    exit 1
  fi
fi

case "$VERSION" in
  v*) ;;
  *) VERSION="v${VERSION}" ;;
esac

ARCHIVE="maillite-${EDITION}-${VERSION}-${OS}-${ARCH}.tar.gz"
INNER_BIN="maillite-${EDITION}-${OS}-${ARCH}"
BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"

echo "==> Downloading ${ARCHIVE} (${OS}/${ARCH}, edition=${EDITION})..."
fetch_url "${BASE_URL}/${ARCHIVE}" "${TMP_DIR}/${ARCHIVE}"
fetch_url "${BASE_URL}/SHA256SUMS.txt" "${TMP_DIR}/SHA256SUMS.txt"

EXPECTED_HASH="$(awk -v target="$ARCHIVE" '$2 == target || $2 == "*"target {print $1; exit}' "${TMP_DIR}/SHA256SUMS.txt")"
if [ -z "$EXPECTED_HASH" ]; then
  echo "Error: '${ARCHIVE}' not found in official SHA256SUMS.txt — aborting installation." >&2
  exit 1
fi

ACTUAL_HASH="$(compute_sha256 "${TMP_DIR}/${ARCHIVE}")"
if [ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]; then
  echo "Error: SHA-256 checksum mismatch for ${ARCHIVE}!" >&2
  echo "  Expected: ${EXPECTED_HASH}" >&2
  echo "  Actual:   ${ACTUAL_HASH}" >&2
  exit 1
fi
echo "==> SHA-256 verified: ${ACTUAL_HASH}"

tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "$TMP_DIR"
if [ ! -f "${TMP_DIR}/${INNER_BIN}" ]; then
  echo "Error: expected binary '${INNER_BIN}' not found in archive." >&2
  exit 1
fi
chmod 0755 "${TMP_DIR}/${INNER_BIN}"

if [ -z "$INSTALL_DIR" ]; then
  if [ -d "/usr/local/bin" ] && [ -w "/usr/local/bin" ]; then
    INSTALL_DIR="/usr/local/bin"
  else
    INSTALL_DIR="${HOME}/.local/bin"
  fi
fi

mkdir -p "$INSTALL_DIR"
DEST="${INSTALL_DIR}/${BIN_NAME}"
cp "${TMP_DIR}/${INNER_BIN}" "$DEST"
chmod 0755 "$DEST"

if [ "$OS" = "darwin" ] && command -v xattr >/dev/null 2>&1; then
  xattr -d com.apple.quarantine "$DEST" 2>/dev/null || true
fi

echo "==> Installed successfully to: ${DEST}"
"$DEST" version || true

case ":${PATH:-}:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    echo ""
    echo "Note: '${INSTALL_DIR}' is not in your current PATH. Add this to your shell profile (~/.zshrc or ~/.bashrc):"
    echo "  export PATH=\"${INSTALL_DIR}:\$PATH\""
    ;;
esac

echo ""
echo "Quick start:"
echo "  ${BIN_NAME} serve --open"
