class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.0/maillite-full-v1.3.0-darwin-arm64.tar.gz"
      sha256 "3c43a57163871fe17f10de3a47ac647e4c711d0c5f3b5410707851049ef1c50d"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.0/maillite-full-v1.3.0-darwin-amd64.tar.gz"
      sha256 "9f39b8c4e085b2e9e355d14e5e9431fe05bad8953d6cc09aee053311a7db39da"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.0/maillite-full-v1.3.0-linux-arm64.tar.gz"
      sha256 "5ac0367790c78f57ae70e23aeefd6b440cd6c874cfc4a7b3f73117d85968faf0"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.0/maillite-full-v1.3.0-linux-amd64.tar.gz"
      sha256 "07fa8603fd6df2b773864e6dd8936df0f5031630ec37acedd014cea4e5b97039"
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
