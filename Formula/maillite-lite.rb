class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.8"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.8/maillite-lite-v1.3.8-darwin-arm64.tar.gz"
      sha256 "e74a5997c512febb9a025534940d59dd8ae683354a94a70887232d33baa085c3"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.8/maillite-lite-v1.3.8-darwin-amd64.tar.gz"
      sha256 "2e378bf1811814140310c83f84da0f5e98ec1e0ef0848c8f978da649acbd9fe2"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.8/maillite-lite-v1.3.8-linux-arm64.tar.gz"
      sha256 "16d43f557e9dfb9c3133314707ee262d04daf317ed90e99735d5fd75311258bb"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.8/maillite-lite-v1.3.8-linux-amd64.tar.gz"
      sha256 "e3b70e9ac1b907d00ff86dfb13d6308deb75e21ebd482098e0701fa97f3b2670"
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
