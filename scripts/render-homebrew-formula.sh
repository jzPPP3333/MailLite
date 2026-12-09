#!/bin/sh
# Generate Homebrew Formula file (maillite.rb) from official SHA256SUMS.txt
# Usage: ./scripts/render-homebrew-formula.sh <vX.Y.Z> <path/to/SHA256SUMS.txt> <output_dir>

set -eu

RAW_VER="${1:?Usage: render-homebrew-formula.sh <vX.Y.Z> <SHA256SUMS.txt> <out_dir>}"
SUMS_FILE="${2:?Missing SHA256SUMS.txt path}"
OUT_DIR="${3:-Formula}"

case "$RAW_VER" in
  v*) TAG="$RAW_VER"; VER="${RAW_VER#v}" ;;
  *)  TAG="v${RAW_VER}"; VER="$RAW_VER" ;;
esac

resolve_asset_and_hash() {
  target_plat="$1"
  for cand in "maillite-full-${TAG}-${target_plat}.tar.gz" "maillite-${TAG}-${target_plat}.tar.gz"; do
    h="$(awk -v t="$cand" '$2 == t || $2 == "*"t {print $1; exit}' "$SUMS_FILE")"
    if [ -n "$h" ]; then
      printf '%s %s\n' "$cand" "$h"
      return 0
    fi
  done
  echo "Error: missing checksum for maillite[-full]-${TAG}-${target_plat}.tar.gz in $SUMS_FILE" >&2
  exit 1
}

DARWIN_ARM64_PAIR="$(resolve_asset_and_hash "darwin-arm64")"
DARWIN_ARM64_ASSET="${DARWIN_ARM64_PAIR%% *}"
DARWIN_ARM64_SHA="${DARWIN_ARM64_PAIR#* }"

DARWIN_AMD64_PAIR="$(resolve_asset_and_hash "darwin-amd64")"
DARWIN_AMD64_ASSET="${DARWIN_AMD64_PAIR%% *}"
DARWIN_AMD64_SHA="${DARWIN_AMD64_PAIR#* }"

LINUX_ARM64_PAIR="$(resolve_asset_and_hash "linux-arm64")"
LINUX_ARM64_ASSET="${LINUX_ARM64_PAIR%% *}"
LINUX_ARM64_SHA="${LINUX_ARM64_PAIR#* }"

LINUX_AMD64_PAIR="$(resolve_asset_and_hash "linux-amd64")"
LINUX_AMD64_ASSET="${LINUX_AMD64_PAIR%% *}"
LINUX_AMD64_SHA="${LINUX_AMD64_PAIR#* }"

mkdir -p "$OUT_DIR"

cat > "${OUT_DIR}/maillite.rb" <<EOF
class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "${VER}"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/${DARWIN_ARM64_ASSET}"
      sha256 "${DARWIN_ARM64_SHA}"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/${DARWIN_AMD64_ASSET}"
      sha256 "${DARWIN_AMD64_SHA}"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/${LINUX_ARM64_ASSET}"
      sha256 "${LINUX_ARM64_SHA}"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/${LINUX_AMD64_ASSET}"
      sha256 "${LINUX_AMD64_SHA}"
    end
  end

  def install
    target = (Dir["maillite-full-*"] + Dir["maillite-*"]).first
    bin.install target => "maillite"
  end

  service do
    run [opt_bin/"maillite", "serve"]
    keep_alive true
    log_path var/"log/maillite.log"
    error_log_path var/"log/maillite.log"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/maillite version")
  end
end
EOF

echo "Generated ${OUT_DIR}/maillite.rb for ${TAG}"
