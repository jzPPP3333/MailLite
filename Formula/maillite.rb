class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.2.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.0/maillite-full-v1.2.0-darwin-arm64.tar.gz"
      sha256 "d633b5b10bfafa120e56df70321b1d3db3dd7283be82281500825baf9823f562"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.0/maillite-full-v1.2.0-darwin-amd64.tar.gz"
      sha256 "4fe2dafd606c5c8c5d67a258f472abdf12a798b68ac0b62f1cbc9836f2033db8"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.0/maillite-full-v1.2.0-linux-arm64.tar.gz"
      sha256 "5c194da9dccf56bdc531310d97ff7083d18fb42f8afeb801e52e68ebc1bf0b56"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.0/maillite-full-v1.2.0-linux-amd64.tar.gz"
      sha256 "3e8e0f36c9a70c6730675eb92a9cae03f2f553233e872b0664c9a51b04551faa"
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
