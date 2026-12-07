class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.2.2"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.2/maillite-lite-v1.2.2-darwin-arm64.tar.gz"
      sha256 "c73439a939fde80ef8256fa2b40531463c158f7d22bd7319d8e958a9d0f1791a"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.2/maillite-lite-v1.2.2-darwin-amd64.tar.gz"
      sha256 "a16cf85ffd9623ca643b65757cd0a8e2dfb0c0078da0fec4f19a7253c8fb1be5"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.2/maillite-lite-v1.2.2-linux-arm64.tar.gz"
      sha256 "801aa187bdd4fdfdf80a1dc02f8fc9f04f7e9f787f5d477ec0fd034113fe64fd"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.2/maillite-lite-v1.2.2-linux-amd64.tar.gz"
      sha256 "335ba293eec9d831d19c7a1e67220f43872dcdaa2080bd10b47cfe4be9ccfead"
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
