class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.13"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.13/maillite-full-v1.3.13-darwin-arm64.tar.gz"
      sha256 "fa010dd230645568ea1649290f9bbe09ec8c72e9431ebbee31a8dbbc8b4efa06"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.13/maillite-full-v1.3.13-darwin-amd64.tar.gz"
      sha256 "32d2a9f9f00f23fbd38fe605144ecb756a7dba2d83879ef547871fb452d48072"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.13/maillite-full-v1.3.13-linux-arm64.tar.gz"
      sha256 "3ad4a875f252467b29a83a5cec38e041a5fa834a087638d235199fb5466467da"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.13/maillite-full-v1.3.13-linux-amd64.tar.gz"
      sha256 "e7ae1062df936dd373c06c9d43e5889516936e0aa1fb6eaf24d02f4bbc9e3708"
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
