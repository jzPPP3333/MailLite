class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.24"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.24/maillite-full-v1.3.24-darwin-arm64.tar.gz"
      sha256 "bc16c6bf8b2bf4d9f30d7d4c72ae2c9dcfd5fae0a584839a43148df225e42ea8"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.24/maillite-full-v1.3.24-darwin-amd64.tar.gz"
      sha256 "e88c3aa96a0bb1b511320d32cf1d21513864864c2fafbeaec2c2bbb53cce8a4e"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.24/maillite-full-v1.3.24-linux-arm64.tar.gz"
      sha256 "831c83ae92d06e8bdfa9f106a21935e7c68ee9aace1dde767728b4b813aa1a68"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.24/maillite-full-v1.3.24-linux-amd64.tar.gz"
      sha256 "8feca74455a0519cf2f54f3ad32bbf0542965111286d6724a0e4652572c5ded3"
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
