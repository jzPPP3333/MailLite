class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.0/maillite-lite-v1.3.0-darwin-arm64.tar.gz"
      sha256 "53d0772cb7ac40ee9f6c8ef0644e4953e3de3ff94c06546590e6e6ea7f8ac1ed"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.0/maillite-lite-v1.3.0-darwin-amd64.tar.gz"
      sha256 "46e719c826ffce339d915f4b1f655f776dc8ee99e7664d16e9c3ad5d9ff8e51d"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.0/maillite-lite-v1.3.0-linux-arm64.tar.gz"
      sha256 "86fd57d5c7eb23d0a1e3407d90dad5e247923af7849d8b933cda0322593148c4"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.0/maillite-lite-v1.3.0-linux-amd64.tar.gz"
      sha256 "8718c13846fc4940dc2455b53e8ede9f7f91bbb424ba345f461aefc3fa21517c"
    end
  end

  def install
    target = Dir["maillite-lite-*"].first
    bin.install target => "maillite-lite"
  end

  service do
    run [opt_bin/"maillite-lite", "serve"]
    keep_alive true
    log_path var/"log/maillite-lite.log"
    error_log_path var/"log/maillite-lite.log"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/maillite-lite version")
  end
end
