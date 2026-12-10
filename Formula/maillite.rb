class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.10"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.10/maillite-full-v1.3.10-darwin-arm64.tar.gz"
      sha256 "d243fb6d1d42493e58005acc225f00ee8519f1acd1437f28c1fa26314d2186b6"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.10/maillite-full-v1.3.10-darwin-amd64.tar.gz"
      sha256 "7a3c367cdd73424ba0784018d975006f1533771666edce9b85d49168484f3caa"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.10/maillite-full-v1.3.10-linux-arm64.tar.gz"
      sha256 "08d8e6b02097e601dffb64e114989773f83f43d2d67782e1d1b3e5ef6373464d"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.10/maillite-full-v1.3.10-linux-amd64.tar.gz"
      sha256 "53ae32fc040a08d89042f23fbe535c45713dd82a39b3c66219e97bfc572078d7"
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
