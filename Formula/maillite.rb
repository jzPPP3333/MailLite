class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.2.2"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.2/maillite-full-v1.2.2-darwin-arm64.tar.gz"
      sha256 "16471ed5f6eb5b85226bb990e42c2127d02cf23bb6ee1c4d25ea44235f454d60"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.2/maillite-full-v1.2.2-darwin-amd64.tar.gz"
      sha256 "64cb4d0d9eba13fd033a1abe6889032e239e1b794d44afb37929581f0d9264d4"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.2/maillite-full-v1.2.2-linux-arm64.tar.gz"
      sha256 "fae6fbe76588ad455af469a4fcf1c56a7d441e8863f0dcad5e32aff41c7a7b5c"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.2/maillite-full-v1.2.2-linux-amd64.tar.gz"
      sha256 "479c93e21ba1aa623d9a3371cb85f2771d5a786374e50fba968241ccfd7f8c8b"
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
