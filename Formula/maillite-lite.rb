class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.0.1"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.0.1/maillite-lite-v1.0.1-darwin-arm64.tar.gz"
      sha256 "8136ea011bf7b3dcc0050595c202731950540b1533e0d534a801f79f34f0a1fb"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.0.1/maillite-lite-v1.0.1-darwin-amd64.tar.gz"
      sha256 "6c915317b8e9d9000f434a8a0c4a892a446ed757dd95fa3fe780c837196c0e15"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.0.1/maillite-lite-v1.0.1-linux-arm64.tar.gz"
      sha256 "3db36f8b95e66c197c8935a6c160bedb8f0fe15bf2723c54a9afdb12191788a9"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.0.1/maillite-lite-v1.0.1-linux-amd64.tar.gz"
      sha256 "0099684efb63942cbf0099437c7adf6cfe134662620690310fc3902dd841b698"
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
