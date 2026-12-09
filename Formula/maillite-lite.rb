class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.4"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.4/maillite-lite-v1.3.4-darwin-arm64.tar.gz"
      sha256 "6e5afe5ec2e8b5a3fb0519b0aaf71db8d41ffdb0545b69d14c3703e21d563834"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.4/maillite-lite-v1.3.4-darwin-amd64.tar.gz"
      sha256 "4b62a8e4f882f80439fb3cf22c651be4dd31485bdc29e7f4650a2bfa8d259132"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.4/maillite-lite-v1.3.4-linux-arm64.tar.gz"
      sha256 "7c27a88443191620d44d9ecd55780a1a6e4c4856ddd2f16c38815056948ee0e6"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.4/maillite-lite-v1.3.4-linux-amd64.tar.gz"
      sha256 "df56213843ba650ce80c316e51ae329c4c75e3e7bcce296804bd4699bc61fb18"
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
