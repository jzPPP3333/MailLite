class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.23"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.23/maillite-full-v1.3.23-darwin-arm64.tar.gz"
      sha256 "8ceef0fdaa282ad85c968df5a9643b866da7dba365eb283ed8ff96a9414a64ea"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.23/maillite-full-v1.3.23-darwin-amd64.tar.gz"
      sha256 "e156834bf45c02a9e58e2c4c0ee86253f0b7327ba3915a57a0134232ce3e4003"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.23/maillite-full-v1.3.23-linux-arm64.tar.gz"
      sha256 "ba755345998f934898ce9944c8fcab7bd5db93169e29dd5368021bb45c911edb"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.23/maillite-full-v1.3.23-linux-amd64.tar.gz"
      sha256 "3c161a9c7f244be6ea2776dbdf8802c3e4d8d185b50d289644cb30b030220f8c"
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
