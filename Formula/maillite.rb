class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.0.1"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.0.1/maillite-full-v1.0.1-darwin-arm64.tar.gz"
      sha256 "9305c7840c0b503b4c72d3ab0dbe0baae2770d71356b75267c19a1d2a0fe8f2b"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.0.1/maillite-full-v1.0.1-darwin-amd64.tar.gz"
      sha256 "36868ecfec02cf51931b2bd50a36552027b1434b18b2c66b1a3d8979adfcfa83"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.0.1/maillite-full-v1.0.1-linux-arm64.tar.gz"
      sha256 "68b2b9d49c983a1ce6dbf85caa319950ce8667eb2eb0e0b52bdf753540369f33"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.0.1/maillite-full-v1.0.1-linux-amd64.tar.gz"
      sha256 "ee807cf908b0a06f5085e6c3d971bad87f5bdd602daf65407fdbb7a79e5109c7"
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
