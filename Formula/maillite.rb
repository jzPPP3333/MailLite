class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.14"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.14/maillite-full-v1.3.14-darwin-arm64.tar.gz"
      sha256 "d5df706a77269d829fa3f83c9e71685d9f5cb39c34cab27e75ceb0a3c22a64aa"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.14/maillite-full-v1.3.14-darwin-amd64.tar.gz"
      sha256 "b53134e3f332dda08654d6994aa52fec5919281f8546243ae768de077bc79a30"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.14/maillite-full-v1.3.14-linux-arm64.tar.gz"
      sha256 "cdc3b8749003a6e0383b12cea64b79328b8913c3f0e891825717b5847f071874"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.14/maillite-full-v1.3.14-linux-amd64.tar.gz"
      sha256 "aea8803db8a15ec964af1b280a584bcf743edc8c6b77e7c36749e26f10bdd4bf"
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
