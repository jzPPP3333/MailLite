class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.5"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/maillite-lite-v1.3.5-darwin-arm64.tar.gz"
      sha256 "130cdeeeb574a0bc5f44d1de416e99064b88896f47d16886c5f422a43a482ba1"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/maillite-lite-v1.3.5-darwin-amd64.tar.gz"
      sha256 "c67ff80be89e783b9421a5f0d6bc9cec1fe5d940089a034fd332c640e7f51558"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/maillite-lite-v1.3.5-linux-arm64.tar.gz"
      sha256 "fe4606cdbb1f055ea119f7b8ed3cea04e69980625c564734935f0695f2edf87f"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.5/maillite-lite-v1.3.5-linux-amd64.tar.gz"
      sha256 "215198bc4c3413adf4b7acd40c54a29a5161315e2e33dae39ed84e4dbe2b080c"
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
