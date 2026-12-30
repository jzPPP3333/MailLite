#!/bin/sh
# Generate Homebrew Formula (Formula/maillite-onlyin.rb) for the OnlyIn release track (onlyin-vX.Y.Z)
# Usage: ./scripts/render-homebrew-formula-onlyin.sh <onlyin-vX.Y.Z|vX.Y.Z> <path/to/SHA256SUMS.txt> [output_dir]

set -eu

RAW_VER="${1:?Usage: render-homebrew-formula-onlyin.sh <onlyin-vX.Y.Z|vX.Y.Z> <SHA256SUMS.txt> [out_dir]}"
SUMS_FILE="${2:?Missing SHA256SUMS.txt path}"
OUT_DIR="${3:-Formula}"
REPO="${MAILLITE_REPO:-jzPPP3333/MailLite}"

case "$RAW_VER" in
  onlyin-v*)
    RELEASE_TAG="$RAW_VER"
    SEMVER="${RAW_VER#onlyin-}"
    ;;
  onlyin-*)
    SEMVER="v${RAW_VER#onlyin-}"
    RELEASE_TAG="onlyin-${SEMVER}"
    ;;
  v*)
    SEMVER="$RAW_VER"
    RELEASE_TAG="onlyin-${RAW_VER}"
    ;;
  *)
    SEMVER="v${RAW_VER}"
    RELEASE_TAG="onlyin-${SEMVER}"
    ;;
esac
VER="${SEMVER#v}"

hash_of() {
  name="$1"
  h="$(awk -v t="$name" '$2 == t || $2 == "*"t {print $1; exit}' "$SUMS_FILE")"
  if [ -z "$h" ]; then
    echo "Error: missing checksum for $name in $SUMS_FILE" >&2
    exit 1
  fi
  echo "$h"
}

DARWIN_ARM64="$(hash_of "maillite-onlyin-${SEMVER}-darwin-arm64.tar.gz")"
DARWIN_AMD64="$(hash_of "maillite-onlyin-${SEMVER}-darwin-amd64.tar.gz")"
LINUX_ARM64="$(hash_of "maillite-onlyin-${SEMVER}-linux-arm64.tar.gz")"
LINUX_AMD64="$(hash_of "maillite-onlyin-${SEMVER}-linux-amd64.tar.gz")"

mkdir -p "$OUT_DIR"

cat > "${OUT_DIR}/maillite-onlyin.rb" <<EOF
class MailliteOnlyin < Formula
  desc "Read-only multi-mailbox IMAP inbox & local OTP hub (Zero non-IMAP outbound code)"
  homepage "https://github.com/${REPO}"
  version "${VER}"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/${REPO}/releases/download/${RELEASE_TAG}/maillite-onlyin-${SEMVER}-darwin-arm64.tar.gz"
      sha256 "${DARWIN_ARM64}"
    else
      url "https://github.com/${REPO}/releases/download/${RELEASE_TAG}/maillite-onlyin-${SEMVER}-darwin-amd64.tar.gz"
      sha256 "${DARWIN_AMD64}"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/${REPO}/releases/download/${RELEASE_TAG}/maillite-onlyin-${SEMVER}-linux-arm64.tar.gz"
      sha256 "${LINUX_ARM64}"
    else
      url "https://github.com/${REPO}/releases/download/${RELEASE_TAG}/maillite-onlyin-${SEMVER}-linux-amd64.tar.gz"
      sha256 "${LINUX_AMD64}"
    end
  end

  def install
    target = Dir["maillite-onlyin-*"].first
    bin.install target => "maillite-onlyin"
  end

  service do
    run [opt_bin/"maillite-onlyin", "serve"]
    keep_alive true
    log_path var/"log/maillite-onlyin.log"
    error_log_path var/"log/maillite-onlyin.log"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/maillite-onlyin version")
  end
end
EOF

echo "Generated ${OUT_DIR}/maillite-onlyin.rb for ${RELEASE_TAG} (${SEMVER})"
