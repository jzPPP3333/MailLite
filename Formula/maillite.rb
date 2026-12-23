class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.18"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.18/maillite-full-v1.3.18-darwin-arm64.tar.gz"
      sha256 "4355d11f8ca473230430d831bcf073961b24e3c3feb12c2d44b6f3abab2430aa"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.18/maillite-full-v1.3.18-darwin-amd64.tar.gz"
      sha256 "b64d2975981e6f0d2e09dbf42428c3aaae23bcfa5aa7f038547b9571812b02f9"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.18/maillite-full-v1.3.18-linux-arm64.tar.gz"
      sha256 "b3cd3a755f7edd6c26d795275a8cfbabe03ca2d81c00f9430a5b4a538476e13e"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.18/maillite-full-v1.3.18-linux-amd64.tar.gz"
      sha256 "17a613edc7b2508de04dbcbdfa96e8c85a18f145df8658b5c351f6f4940558bf"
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
