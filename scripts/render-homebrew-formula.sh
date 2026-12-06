#!/bin/sh
# Generate Homebrew Formula files (maillite.rb & maillite-lite.rb) from official SHA256SUMS.txt
# Usage: ./scripts/render-homebrew-formula.sh <vX.Y.Z> <path/to/SHA256SUMS.txt> <output_dir>

set -eu

RAW_VER="${1:?Usage: render-homebrew-formula.sh <vX.Y.Z> <SHA256SUMS.txt> <out_dir>}"
SUMS_FILE="${2:?Missing SHA256SUMS.txt path}"
OUT_DIR="${3:-Formula}"

case "$RAW_VER" in
  v*) TAG="$RAW_VER"; VER="${RAW_VER#v}" ;;
  *)  TAG="v${RAW_VER}"; VER="$RAW_VER" ;;
esac

hash_of() {
  name="$1"
  h="$(awk -v t="$name" '$2 == t || $2 == "*"t {print $1; exit}' "$SUMS_FILE")"
  if [ -z "$h" ]; then
    echo "Error: missing checksum for $name in $SUMS_FILE" >&2
    exit 1
  fi
  echo "$h"
}

FULL_DARWIN_ARM64="$(hash_of "maillite-full-${TAG}-darwin-arm64.tar.gz")"
FULL_DARWIN_AMD64="$(hash_of "maillite-full-${TAG}-darwin-amd64.tar.gz")"
FULL_LINUX_ARM64="$(hash_of "maillite-full-${TAG}-linux-arm64.tar.gz")"
FULL_LINUX_AMD64="$(hash_of "maillite-full-${TAG}-linux-amd64.tar.gz")"

LITE_DARWIN_ARM64="$(hash_of "maillite-lite-${TAG}-darwin-arm64.tar.gz")"
LITE_DARWIN_AMD64="$(hash_of "maillite-lite-${TAG}-darwin-amd64.tar.gz")"
LITE_LINUX_ARM64="$(hash_of "maillite-lite-${TAG}-linux-arm64.tar.gz")"
LITE_LINUX_AMD64="$(hash_of "maillite-lite-${TAG}-linux-amd64.tar.gz")"

mkdir -p "$OUT_DIR"

cat > "${OUT_DIR}/maillite.rb" <<EOF
class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "${VER}"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/maillite-full-${TAG}-darwin-arm64.tar.gz"
      sha256 "${FULL_DARWIN_ARM64}"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/maillite-full-${TAG}-darwin-amd64.tar.gz"
      sha256 "${FULL_DARWIN_AMD64}"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/maillite-full-${TAG}-linux-arm64.tar.gz"
      sha256 "${FULL_LINUX_ARM64}"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/maillite-full-${TAG}-linux-amd64.tar.gz"
      sha256 "${FULL_LINUX_AMD64}"
    end
  end

  def install
    target = Dir["maillite-full-*"].first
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

cat > "${OUT_DIR}/maillite-lite.rb" <<EOF
class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "${VER}"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/maillite-lite-${TAG}-darwin-arm64.tar.gz"
      sha256 "${LITE_DARWIN_ARM64}"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/maillite-lite-${TAG}-darwin-amd64.tar.gz"
      sha256 "${LITE_DARWIN_AMD64}"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/maillite-lite-${TAG}-linux-arm64.tar.gz"
      sha256 "${LITE_LINUX_ARM64}"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/${TAG}/maillite-lite-${TAG}-linux-amd64.tar.gz"
      sha256 "${LITE_LINUX_AMD64}"
    end
  end

  def install
    target = Dir["maillite-lite-*"].first
    bin.install target => "maillite-lite"
  end

  service do
    run [opt_bin/"maillite-lite", "serve"]
    keep_alive true
    log_path var/"log/maillite-lite.log"
    error_log_path var/"log/maillite-lite.log"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/maillite-lite version")
  end
end
EOF

echo "Generated ${OUT_DIR}/maillite.rb and ${OUT_DIR}/maillite-lite.rb for ${TAG}"
