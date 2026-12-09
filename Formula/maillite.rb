class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.7"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.7/maillite-full-v1.3.7-darwin-arm64.tar.gz"
      sha256 "bab3f63c7db010089b1fbf24086f137cd24167c49977dc9d96cc38e07547b4df"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.7/maillite-full-v1.3.7-darwin-amd64.tar.gz"
      sha256 "b693e0ea220b581758247257277becc666b76fc84dd2bb48c890c3febffcccb4"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.7/maillite-full-v1.3.7-linux-arm64.tar.gz"
      sha256 "1ecdde7ce3ed6ec0d17d1bd588acdeac291abf60bb76c712a3b15075084294d3"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.7/maillite-full-v1.3.7-linux-amd64.tar.gz"
      sha256 "90b81d71faeca704a0438ff6f62df34a0ee5fa1903b54471b94e1148418e6050"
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
