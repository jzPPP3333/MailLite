class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.9"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.9/maillite-full-v1.3.9-darwin-arm64.tar.gz"
      sha256 "f1e3b73278ff6eb36f3bc4f8170da75a6ebb9c39490375393ea5d040bca5c5eb"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.9/maillite-full-v1.3.9-darwin-amd64.tar.gz"
      sha256 "b654d3d6e65f94fb007b07568c047a5333c1e5290a6ce8fa34134dbcf6a3d883"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.9/maillite-full-v1.3.9-linux-arm64.tar.gz"
      sha256 "378881bd6165867da3d8f1bbd8c007accb9c6c0762dfb4bc587f9928fffe7823"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.9/maillite-full-v1.3.9-linux-amd64.tar.gz"
      sha256 "212a9d1679b3103bd8941cdc45debe841c90fcc52a5362ede1ba87a17dd7001d"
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
