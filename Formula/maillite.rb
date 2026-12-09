class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.6"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.6/maillite-full-v1.3.6-darwin-arm64.tar.gz"
      sha256 "c34cfe6461c6bd8dbcba8d0c4fc75183d93c2669c30a27ed45a9277946c38fca"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.6/maillite-full-v1.3.6-darwin-amd64.tar.gz"
      sha256 "8b1da13f63e98b5fb723d32c1d34d8e8856910f0827950189fa18893805512c6"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.6/maillite-full-v1.3.6-linux-arm64.tar.gz"
      sha256 "ad1bccd903ab656c06590cb3aebdb413cf6fd9ffe3a4050fc1e0601199cb9722"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.6/maillite-full-v1.3.6-linux-amd64.tar.gz"
      sha256 "9d2f97db8b7302627c0a3536a2fb107c93030d6d227c2c1caf7952248bcf1225"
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
