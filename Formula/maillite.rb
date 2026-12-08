class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.2"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.2/maillite-full-v1.3.2-darwin-arm64.tar.gz"
      sha256 "93c46bdfb7e6b98dabf898914a3fa53517f1c8bc4bcdacd9c86b6ef73e076edb"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.2/maillite-full-v1.3.2-darwin-amd64.tar.gz"
      sha256 "50def59e7492d97314dd66382d231bf0f2bae0b9234d31e6f3bd8d51ba307499"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.2/maillite-full-v1.3.2-linux-arm64.tar.gz"
      sha256 "6b5d9b523531441a13b28773a662e53754cc8c7b2f1144d58e01ab0489905b1c"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.2/maillite-full-v1.3.2-linux-amd64.tar.gz"
      sha256 "5d6e32bc06d26d6a14622c1c2dc811f76a999e48af543e801e626dc87e15f032"
    end
  end

  def install
    target = Dir["maillite-full-*"].first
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
