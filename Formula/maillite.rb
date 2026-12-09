class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.8"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.8/maillite-full-v1.3.8-darwin-arm64.tar.gz"
      sha256 "bf30000747cf2d10115c1192118a3390e5ec6ea660e32832393e9249e21250d4"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.8/maillite-full-v1.3.8-darwin-amd64.tar.gz"
      sha256 "075df7a4d1bc12a70822c0383c5c90d35885118ab6b7e6dfa63cd4dda6808794"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.8/maillite-full-v1.3.8-linux-arm64.tar.gz"
      sha256 "ffe54d9c565c380bcc1c0b440556e147a14963700795f4b4f71972309ed1afd0"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.8/maillite-full-v1.3.8-linux-amd64.tar.gz"
      sha256 "70874414c110aa64e990c73e329b2d55a09febd2fa64247b55bcc78352c6dc0a"
    end
  end

  def install
    target = (Dir["maillite-full-*"] + Dir["maillite-*"]).first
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
