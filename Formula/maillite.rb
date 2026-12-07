class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.2.3"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.3/maillite-full-v1.2.3-darwin-arm64.tar.gz"
      sha256 "9a280be7bb9793c8ee881478b3de6ecb0b1bb62fc6e69ae2185c06419d4f73d0"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.3/maillite-full-v1.2.3-darwin-amd64.tar.gz"
      sha256 "e82899ce5554724db4bee9ac07ed3175bd7bf66fdb8c54ffcb4dab16a87ce0e9"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.3/maillite-full-v1.2.3-linux-arm64.tar.gz"
      sha256 "8a1ec3481ae4eabb2b6c3be84360f9a0153741cd53b3ec24dabf3d7c9ec68789"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.3/maillite-full-v1.2.3-linux-amd64.tar.gz"
      sha256 "65b89e8c1c7d26cf113c757f7f346e6f04a1d08269500c0f86ea5f559991cbf0"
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
