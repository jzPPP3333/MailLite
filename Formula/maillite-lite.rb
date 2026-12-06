class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.2.1"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.1/maillite-lite-v1.2.1-darwin-arm64.tar.gz"
      sha256 "c9c5df13ddd7f8ef35b79c28f1c313b3643d898db756cc40b08919a7b4985739"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.1/maillite-lite-v1.2.1-darwin-amd64.tar.gz"
      sha256 "cb8bf946bb017e7c55046adea5a6cffc0fedae722d673b4b54aa4de6da68dc80"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.1/maillite-lite-v1.2.1-linux-arm64.tar.gz"
      sha256 "475d7ef51d67f0d783703f77f89b1e88bc680596212b909d7798bc580a4529d2"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.1/maillite-lite-v1.2.1-linux-amd64.tar.gz"
      sha256 "eba80df31b94d2d007c077db0ee8d965affec47c3e4d7248c1a0574f16a5f8f3"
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
