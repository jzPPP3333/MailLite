class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.2.0"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.0/maillite-lite-v1.2.0-darwin-arm64.tar.gz"
      sha256 "2fa15ee7ed280fc8d24e1d5df2fb058f65ee2418c261220bc8a37c49e01a49c7"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.0/maillite-lite-v1.2.0-darwin-amd64.tar.gz"
      sha256 "b30a58db44e66549f7595ac120ae7ff3dc0257f1b7dd73526991a9ae1a114857"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.0/maillite-lite-v1.2.0-linux-arm64.tar.gz"
      sha256 "70741b04a88456c30e0c2e4236b8433fa6b48cfc922ad44875db5b0bb24ae29f"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.2.0/maillite-lite-v1.2.0-linux-amd64.tar.gz"
      sha256 "650eef8974a0e0d79dc1a5613984ae35f2ab6f2a5ad5a72e7c3a24c3d067dc81"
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
