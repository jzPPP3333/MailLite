class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.21"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.21/maillite-full-v1.3.21-darwin-arm64.tar.gz"
      sha256 "7f5abbc36dd92c7b942d483bf39a275e545d6dfe5fec3c44abd765a0d12bc1ac"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.21/maillite-full-v1.3.21-darwin-amd64.tar.gz"
      sha256 "12ed14ca0b8141b9b8292df3dfbbdfe5601835ed42d997824b42254cd857dadf"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.21/maillite-full-v1.3.21-linux-arm64.tar.gz"
      sha256 "6e42cada21f87ae68ab6294a2746342772514211fdfa5130f38806e06be38805"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.21/maillite-full-v1.3.21-linux-amd64.tar.gz"
      sha256 "069f1406deaaf3813514e13390b632ac1e051d7e2b5c922b21329c5cdf4757ca"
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
