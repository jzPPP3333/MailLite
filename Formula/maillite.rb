class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.19"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.19/maillite-full-v1.3.19-darwin-arm64.tar.gz"
      sha256 "c36ac49845d8672b2ca4cd4ec2139d23be022f00745eb52483ddae7c2ad15755"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.19/maillite-full-v1.3.19-darwin-amd64.tar.gz"
      sha256 "e80fe3a665bfda58ba25154e3d3f1280aaf528abd60e8a97c3f822d42152287c"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.19/maillite-full-v1.3.19-linux-arm64.tar.gz"
      sha256 "baac69405da9188038c8a73bfdbcc7ae619b41142c56df39114d0dcad337e1a1"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.19/maillite-full-v1.3.19-linux-amd64.tar.gz"
      sha256 "688f117f3250d7de17553aee4d5091cc96c731f68a319dbc4899e56523039ccf"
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
