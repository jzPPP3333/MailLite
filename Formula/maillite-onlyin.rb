class MailliteOnlyin < Formula
  desc "Read-only multi-mailbox IMAP inbox & local OTP hub (Zero non-IMAP outbound code)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.20"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.20/maillite-onlyin-v1.3.20-darwin-arm64.tar.gz"
      sha256 "531b92d4db34fcb7c16fc4ba11d561f628ccbc8ac823c57b72a1d83e9b3aae9f"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.20/maillite-onlyin-v1.3.20-darwin-amd64.tar.gz"
      sha256 "caa1e385cbeb0109c6d6e1812058a2ee121c97d677fa7d08dd319166f1599ade"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.20/maillite-onlyin-v1.3.20-linux-arm64.tar.gz"
      sha256 "50d28c6c71779248d2d762e47eecd7ba07ff6924033f6f9387077542479bb860"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/onlyin-v1.3.20/maillite-onlyin-v1.3.20-linux-amd64.tar.gz"
      sha256 "4ffafd545b37710146a2360a1afb6db7a1cdc386684d61291a29a8671a7f2f38"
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
