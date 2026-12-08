class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.2"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.2/maillite-lite-v1.3.2-darwin-arm64.tar.gz"
      sha256 "802481ef9b5993212e1fcda646859a6ccb95c35a8726b832718103ee88baecdc"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.2/maillite-lite-v1.3.2-darwin-amd64.tar.gz"
      sha256 "8cad2e5327fa32c65cf6fc695b4ab46c2951e1da0755bc3f430c1e9012babd8a"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.2/maillite-lite-v1.3.2-linux-arm64.tar.gz"
      sha256 "776079253ee7954a8d2f978c61e7c6c90104dbf8bc09d184ddc11ea4e50c3352"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.2/maillite-lite-v1.3.2-linux-amd64.tar.gz"
      sha256 "e816a133f1e152769db7ef08ddba0a99d0c8f1332fa2b36f505644228d8dac12"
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
