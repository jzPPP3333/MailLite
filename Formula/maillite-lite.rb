class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.1"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.1/maillite-lite-v1.3.1-darwin-arm64.tar.gz"
      sha256 "d9c7c61f63459c67d45ba1ba6311b05ef310f16df523c85978665c185b1d8dad"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.1/maillite-lite-v1.3.1-darwin-amd64.tar.gz"
      sha256 "1dee68a5cd27836a6e1795cb8e0291237fc17e4b9a8a5e96469f13e3764b9c51"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.1/maillite-lite-v1.3.1-linux-arm64.tar.gz"
      sha256 "5b2116763687ea2d8cde2e911c5da9d38f93a1e24b37f3a86e345bb011e7e49d"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.1/maillite-lite-v1.3.1-linux-amd64.tar.gz"
      sha256 "f5f94dd67f4b6c217ce1630161067384be340592c981e2ec0fc7b64bd5019f68"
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
