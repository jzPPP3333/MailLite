class MailliteLite < Formula
  desc "Privacy-first read-only multi-mailbox inbox & OTP hub (Lite Pure-Inbox Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.7"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.7/maillite-lite-v1.3.7-darwin-arm64.tar.gz"
      sha256 "cca21aaf1943b11b11f127dfc242705b73e29a619f5f1c6d3c416d1e6dab4289"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.7/maillite-lite-v1.3.7-darwin-amd64.tar.gz"
      sha256 "6c8c25b6b99f2338bae1b5c4b804e6f94815d03bbe30732ed7507fef174b0b78"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.7/maillite-lite-v1.3.7-linux-arm64.tar.gz"
      sha256 "a23b9d0cf37b260929ebdf5ca711b1310e3ab3177ce4d997d31a50e8087610ee"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.7/maillite-lite-v1.3.7-linux-amd64.tar.gz"
      sha256 "35c94942ca7e939645b9ad607078496dd83e4b53940c85604b1a8533e6d7f552"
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
