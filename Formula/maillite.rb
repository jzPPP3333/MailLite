class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.5"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/maillite-full-v1.3.5-darwin-arm64.tar.gz"
      sha256 "e5d918116176adbc5de133449889c844069a427144bcf86a9c8fc7c0dd347acc"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/maillite-full-v1.3.5-darwin-amd64.tar.gz"
      sha256 "f142dbe11d3ff6942034a82056f6f41ce9b763588fb6aefabc138d1cbf346ef7"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/maillite-full-v1.3.5-linux-arm64.tar.gz"
      sha256 "b784904748a051c71f441f8411c789393994807ce102c87b9ef25bdf4bb4af26"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/maillite-full-v1.3.5-linux-amd64.tar.gz"
      sha256 "78abe20fc68e365b3ece4a1581d6181fde063d9b718f18ec215d9bd137e72554"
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
