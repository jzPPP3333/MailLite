class Maillite < Formula
  desc "Privacy-first lightweight multi-mailbox chat inbox & real-time OTP hub (Full Edition)"
  homepage "https://github.com/jzPPP3333/MailLite"
  version "1.3.4"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.4/maillite-full-v1.3.4-darwin-arm64.tar.gz"
      sha256 "2903cff2a4397500dfa495c2a6e0a9a50959c3b0fba60b38cdaf4d18852cafb5"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.4/maillite-full-v1.3.4-darwin-amd64.tar.gz"
      sha256 "0a1a66fbcc84bf20372b192638153d0531ce33452ff5f312a28ebbabde3cf2ce"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.4/maillite-full-v1.3.4-linux-arm64.tar.gz"
      sha256 "3addfb722fa45bc6bd619407d9d259fb21266173ba524fe59896a3ee2b996e47"
    else
      url "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.4/maillite-full-v1.3.4-linux-amd64.tar.gz"
      sha256 "136c836f43f70227742641219fea7550be478aefa5002356b98115ea4ac9dc4d"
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
