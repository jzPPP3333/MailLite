class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.1.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.1.0/maillite-full-v1.1.0-darwin-arm64.tar.gz"
      sha256 "8e7f8ae5e1f4e416756b2ff16a16121c5990a6393aa11fdad5a87e052f9eec44"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.1.0/maillite-full-v1.1.0-darwin-amd64.tar.gz"
      sha256 "5b0320ba1f7e904fec9b70e073b685ca02594c652b53b9e50fc48dd3ab7bf779"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.1.0/maillite-full-v1.1.0-linux-arm64.tar.gz"
      sha256 "9f1f83bcfd9297cf874793574098ab5d7ca978a64c368c252d81f53f8c9d40e2"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.1.0/maillite-full-v1.1.0-linux-amd64.tar.gz"
      sha256 "8e312215f40775154056a996761fbd235375419e9f42831accfd4e4b405e90af"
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
