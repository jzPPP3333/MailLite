class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.22"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.22/maillite-full-v1.3.22-darwin-arm64.tar.gz"
      sha256 "3d795deaf278cda1a22ba5c269408a88ad5f6ee664bd7caf46768165d3f287e6"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.22/maillite-full-v1.3.22-darwin-amd64.tar.gz"
      sha256 "ab2d96c8501defeff31eb619aa9a69dc4c4e7f85c30a6abf86ddd78e3474e38b"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.22/maillite-full-v1.3.22-linux-arm64.tar.gz"
      sha256 "4d4ef962aff8440da72eaed3c4325713ce0556981dede0e98e937b24573d2f62"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.22/maillite-full-v1.3.22-linux-amd64.tar.gz"
      sha256 "4fc352747ba83a523cc4c71d77b7e3c45e0f4ae92724999e93079e5e9d53182a"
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
