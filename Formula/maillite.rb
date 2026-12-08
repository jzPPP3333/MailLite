class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.1"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.1/maillite-full-v1.3.1-darwin-arm64.tar.gz"
      sha256 "e8b5aa8ec26bdbe4ad2a8c5bb9c4f010b50131fb6cfb9cc211b9a517a7d92781"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.1/maillite-full-v1.3.1-darwin-amd64.tar.gz"
      sha256 "772a342c0e52f4c729298e2c518220928c54aac953b8d7030a704ecbeddfa7af"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.1/maillite-full-v1.3.1-linux-arm64.tar.gz"
      sha256 "c800ec139e4991a4947674d658cc71e9ee985693aaede706a04e6449096481b0"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.1/maillite-full-v1.3.1-linux-amd64.tar.gz"
      sha256 "c49ebdbfbe8ee9ec45381d6d7e65bba3295dac76af75a301cd21be9339f1a6a1"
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
