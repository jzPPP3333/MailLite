class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.15"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/maillite-full-v1.3.15-darwin-arm64.tar.gz"
      sha256 "aa32130256693d7db9474f4a113421b48fba047663338940109eee7ca28b7807"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/maillite-full-v1.3.15-darwin-amd64.tar.gz"
      sha256 "b7e68093188c2d1c76e43f7f5fcd511e94feb924fa2d6d40625070c8a067465f"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/maillite-full-v1.3.15-linux-arm64.tar.gz"
      sha256 "aed21c2d6d65857338cd39be99afa3534aa0e140ee3c6ac7dfae8687ee975808"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.15/maillite-full-v1.3.15-linux-amd64.tar.gz"
      sha256 "ffa80f366e509f894a9c98da08126166f11a2c96c50f6a22620b62a51f4aec06"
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
