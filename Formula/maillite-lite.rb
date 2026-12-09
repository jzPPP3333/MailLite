class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.6"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.6/maillite-lite-v1.3.6-darwin-arm64.tar.gz"
      sha256 "91192aaa220d41afac5d36f8549822ee973bd02e33bc1c7c758768ba5efe0751"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.6/maillite-lite-v1.3.6-darwin-amd64.tar.gz"
      sha256 "99ac305c4a12340d8d45a00ad6bfab41f3c25e6ac07f03d4d72783bd7645fb42"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.6/maillite-lite-v1.3.6-linux-arm64.tar.gz"
      sha256 "77546c7b435f7d93e0408782ff6a745c5715b3999d98980a062bace7d8202cfc"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.6/maillite-lite-v1.3.6-linux-amd64.tar.gz"
      sha256 "f1c5e9b0cb5bb185ea6e3b4060844a556a98638c65beb47b2c232a725094d3eb"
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
