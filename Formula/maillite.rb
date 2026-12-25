class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.20"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.20/maillite-full-v1.3.20-darwin-arm64.tar.gz"
      sha256 "7baad9edba52757e6d17a4e308bb8f0c55cd146390af3e5fd3d6727f4d5b6dd8"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.20/maillite-full-v1.3.20-darwin-amd64.tar.gz"
      sha256 "62b2e9ac1823c90c44b329b58abc04d8bed3269ac6165611ea92b96671b59ee3"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.20/maillite-full-v1.3.20-linux-arm64.tar.gz"
      sha256 "62299e4b9a8d089c828f7016c788d5064e748d5aecb77ef66279caad1f91a676"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.20/maillite-full-v1.3.20-linux-amd64.tar.gz"
      sha256 "3215598150beae0fbc376aeef9998e42571d5e09ac00b816019d102764a2266f"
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
