class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.26"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.26/maillite-full-v1.3.26-darwin-arm64.tar.gz"
      sha256 "69a8146e8a1645ebb8512a3dbdbd613f264317fb5ceaa3654d0a6d024a203e77"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.26/maillite-full-v1.3.26-darwin-amd64.tar.gz"
      sha256 "41807dcc21e460e1966e7be656667daab7fed2ac40839b60f094b23fb4f4305d"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.26/maillite-full-v1.3.26-linux-arm64.tar.gz"
      sha256 "c5a9db540a1cbbfa663a8175c55c9fd816bb39dc3e7ae6697dca8fe05d3762bc"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.26/maillite-full-v1.3.26-linux-amd64.tar.gz"
      sha256 "98f7ff52381bfbd80521ab0fd27f87118ce6901b2ccb9b983c065c9b1243220d"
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
