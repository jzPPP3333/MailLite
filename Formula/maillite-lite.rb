class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.2.3"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.3/maillite-lite-v1.2.3-darwin-arm64.tar.gz"
      sha256 "4b3e57a7d5b00020ad6b59b1bf155ccca0f2acd043dca26e73a0eae974cd9bb8"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.3/maillite-lite-v1.2.3-darwin-amd64.tar.gz"
      sha256 "8d3bbb5c177ffb2ff3b2c05fee3533111343cb20a105618ae079c909f1472b85"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.3/maillite-lite-v1.2.3-linux-arm64.tar.gz"
      sha256 "cd8b4354b26f0070a5fdb508d5b5db269de0ec91ff9ebbdfcc265a76b5abcca1"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.3/maillite-lite-v1.2.3-linux-amd64.tar.gz"
      sha256 "99c95423820675106c5821d2cda4e03a7503359b946bf6f1078eb46567d4250f"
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
