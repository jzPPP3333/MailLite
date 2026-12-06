class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.1.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.1.0/maillite-lite-v1.1.0-darwin-arm64.tar.gz"
      sha256 "cdc98871ca787cfd91ed5a0bfbb7618dc17a7ea6ff8cc061818340708bc5abee"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.1.0/maillite-lite-v1.1.0-darwin-amd64.tar.gz"
      sha256 "2ed644512a3b068e6fb0c6ed0e8d6f54259e0b0db0b0dd9df97c21746623cc85"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.1.0/maillite-lite-v1.1.0-linux-arm64.tar.gz"
      sha256 "cf57511d7fab8408717db4ef2d4ecdc4d088c960d721dfc360110700a3ee38b7"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.1.0/maillite-lite-v1.1.0-linux-amd64.tar.gz"
      sha256 "866803405bba8c25808ab9c55137e521d2ea3e72561ce15788d23f1317481cb9"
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
