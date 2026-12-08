class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.3"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.3/maillite-full-v1.3.3-darwin-arm64.tar.gz"
      sha256 "af3cb6068753bc6c5b419dded8dafbbfa7f6f82ff2c217f803584968951dc95b"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.3/maillite-full-v1.3.3-darwin-amd64.tar.gz"
      sha256 "4b5ac87ae29a776afa32ddc8fc6ab866d1c784a96247727d5b09582b13d280ad"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.3/maillite-full-v1.3.3-linux-arm64.tar.gz"
      sha256 "a3f6bed529400f1d35fccab8776e3ebb68805c25b7f2506f646e213227272989"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.3/maillite-full-v1.3.3-linux-amd64.tar.gz"
      sha256 "479bdaa3b28f2de6c62624713d90e02c552e67998b5a0682bc6ffdc3a862a059"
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
