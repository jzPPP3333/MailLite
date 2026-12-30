class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.25"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.25/maillite-full-v1.3.25-darwin-arm64.tar.gz"
      sha256 "ff262b3e0227b03e220b1d7cfcab38fd407d318f93fb36b3a3967647dd656f3f"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.25/maillite-full-v1.3.25-darwin-amd64.tar.gz"
      sha256 "94fd5520da82608ae6286a8e7ecd80dbd37ae12253ddc059ac85905717d7e31e"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.25/maillite-full-v1.3.25-linux-arm64.tar.gz"
      sha256 "4644b1d2f238fa118f94efcb733e3b8ce94740d0104ab86838ea546d15d60330"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.25/maillite-full-v1.3.25-linux-amd64.tar.gz"
      sha256 "1162ce29314881fb002a3d16faf7645f20e7c1a88c8f29c4b42234c770da15b2"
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
