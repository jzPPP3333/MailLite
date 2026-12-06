class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.2.1"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.1/maillite-full-v1.2.1-darwin-arm64.tar.gz"
      sha256 "f6dc5d38e5c737ec3b286eadcbbe87e13d39cb01c919dfd0590a862cfa134997"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.1/maillite-full-v1.2.1-darwin-amd64.tar.gz"
      sha256 "a73e6b7dba272e5ceb8f560d00e50c4242b5b28c9e87cbfd51eabcf465638ac8"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.1/maillite-full-v1.2.1-linux-arm64.tar.gz"
      sha256 "655dae7febb9475c494f305b9299bafef33176743df3b23a05eebaadfcbf243a"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.1/maillite-full-v1.2.1-linux-amd64.tar.gz"
      sha256 "bbf1f2ec1b422f4806d8583560ec2795d93bd722b74007ac09b1c6e004e92766"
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
