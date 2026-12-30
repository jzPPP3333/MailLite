class MailliteOnlyin < Formula
  desc "Read-only multi-mailbox IMAP inbox & local OTP hub (Zero non-IMAP outbound code)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.18"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.18/maillite-onlyin-v1.3.18-darwin-arm64.tar.gz"
      sha256 "PENDING_FIRST_ONLYIN_TRACK_RELEASE_SHA256"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.18/maillite-onlyin-v1.3.18-darwin-amd64.tar.gz"
      sha256 "PENDING_FIRST_ONLYIN_TRACK_RELEASE_SHA256"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.18/maillite-onlyin-v1.3.18-linux-arm64.tar.gz"
      sha256 "PENDING_FIRST_ONLYIN_TRACK_RELEASE_SHA256"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.18/maillite-onlyin-v1.3.18-linux-amd64.tar.gz"
      sha256 "PENDING_FIRST_ONLYIN_TRACK_RELEASE_SHA256"
    end
  end

  def install
    target = Dir["maillite-onlyin-*"].first
    bin.install target => "maillite-onlyin"
  end

  service do
    run [opt_bin/"maillite-onlyin", "serve"]
    keep_alive true
    log_path var/"log/maillite-onlyin.log"
    error_log_path var/"log/maillite-onlyin.log"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/maillite-onlyin version")
  end
end
