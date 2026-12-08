class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.3"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.3/maillite-lite-v1.3.3-darwin-arm64.tar.gz"
      sha256 "fd82e0cabb2373a508643ea965c7d4af26defe0f65b4fc0f1badec51f23a5df3"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.3/maillite-lite-v1.3.3-darwin-amd64.tar.gz"
      sha256 "8e050072fdbc8d87e112a1263b6b6b8e41bc2556d508f03994a5030cd4a7a474"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.3/maillite-lite-v1.3.3-linux-arm64.tar.gz"
      sha256 "e4f68e092bb8b3b07ac7fab50ce2570969fd4ccb02add20cba767641fc36e978"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.3/maillite-lite-v1.3.3-linux-amd64.tar.gz"
      sha256 "577b6967a968650734cc170c233978267878f099270cebef870a2eae98722bb2"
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
