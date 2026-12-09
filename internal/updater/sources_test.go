//go:build !lite

package updater

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUpdateSourceValidationAndRewrite(t *testing.T) {
	// 1. 合法 HTTPS 镜像源与模板源
	norm, err := ValidateCustomSourceURL("https://mirror.example.com/", false)
	if err != nil || norm != "https://mirror.example.com" {
		t.Fatalf("expected normalized https mirror, got norm=%q err=%v", norm, err)
	}
	tpl, err := ValidateCustomSourceURL("https://mirror.example.com/proxy/{url}", false)
	if err != nil || tpl != "https://mirror.example.com/proxy/{url}" {
		t.Fatalf("expected template mirror, got tpl=%q err=%v", tpl, err)
	}

	// 2. 拒绝非 HTTPS、内网、回环、带凭证、单标签与非标准整数 IP 的 SSRF 地址
	badURLs := []string{
		"http://mirror.example.com",
		"https://127.0.0.1:8080",
		"https://localhost/proxy",
		"https://intranet/proxy",
		"https://2130706433/proxy",
		"https://0x7f000001/proxy",
		"https://0177.0.0.1/proxy",
		"https://192.168.1.10/mirror",
		"https://10.0.0.5/mirror",
		"https://169.254.169.254/latest",
		"https://240.0.0.1/mirror",
		"https://255.255.255.255/mirror",
		"https://[64:ff9b::127.0.0.1]/mirror",
		"https://user:pass@mirror.example.com",
		"https://foo.local/mirror",
	}
	for _, raw := range badURLs {
		if _, err := ValidateCustomSourceURL(raw, false); err == nil {
			t.Fatalf("expected SSRF/unsafe source URL %q to be rejected", raw)
		}
	}
	if !isBlockedTargetIP(net.ParseIP("64:ff9b::7f00:1")) {
		t.Fatal("expected NAT64 IP to be blocked")
	}
	if !isBlockedTargetIP(net.ParseIP("240.1.2.3")) {
		t.Fatal("expected 240.0.0.0/4 IP to be blocked")
	}

	// 3. URL 重写验证
	ghURL := "https://github.com/jzPPP3333/MailLite/releases/download/v1.3.4/MailLite-Full-v1.3.4-macos-arm64.dmg"
	outOfficial, err := RewriteURLForSource(ghURL, BuiltinUpdateSources()[0])
	if err != nil || outOfficial != ghURL {
		t.Fatalf("official source should keep URL untouched, got %q err=%v", outOfficial, err)
	}
	outPrefix, err := RewriteURLForSource(ghURL, UpdateSource{ID: "ghfast", Name: "GHFast", BaseURL: "https://ghfast.top"})
	if err != nil || outPrefix != "https://ghfast.top/"+ghURL {
		t.Fatalf("unexpected prefix rewrite: %q err=%v", outPrefix, err)
	}
	outTpl, err := RewriteURLForSource(ghURL, UpdateSource{ID: "custom_1", Name: "Tpl", BaseURL: "https://m.example.com/p?u={url}"})
	if err != nil || outTpl != "https://m.example.com/p?u="+ghURL {
		t.Fatalf("unexpected template rewrite: %q err=%v", outTpl, err)
	}
}

func TestExpectedDesktopAssetNamesAndStagedManifest(t *testing.T) {
	if got := ExpectedDesktopAssetName("full", "1.3.4", "darwin", "arm64", false); got != "MailLite-Full-v1.3.4-macos-arm64.dmg" {
		t.Fatalf("unexpected darwin arm64 desktop asset: %q", got)
	}
	if got := ExpectedDesktopAssetName("lite", "v1.3.4", "darwin", "amd64", false); got != "MailLite-OnlyIn-v1.3.4-macos-x64.dmg" {
		t.Fatalf("unexpected darwin amd64 lite desktop asset: %q", got)
	}
	if got := ExpectedDesktopAssetName("full", "v1.3.4", "windows", "amd64", true); got != "MailLite-Full-v1.3.4-windows-x64-portable.zip" {
		t.Fatalf("unexpected windows portable asset: %q", got)
	}
	if got := ExpectedDesktopAssetName("full", "v1.3.4", "windows", "amd64", false); got != "MailLite-Full-v1.3.4-windows-x64-setup.exe" {
		t.Fatalf("unexpected windows setup asset: %q", got)
	}
	if got := ExpectedDesktopAssetName("full", "v1.3.4", "linux", "amd64", false); got != "MailLite-Full-v1.3.4-linux-amd64.deb" {
		t.Fatalf("unexpected linux deb asset: %q", got)
	}
	if got := DetectMacAppBundleRoot("/Applications/MailLite.app/Contents/MacOS/MailLite"); got != "/Applications/MailLite.app" {
		t.Fatalf("unexpected mac bundle root: %q", got)
	}

	// 验证 staged.json 越界路径防护与校验
	tmp := t.TempDir()
	outsideFile := filepath.Join(tmp, "outside.dmg")
	_ = os.WriteFile(outsideFile, []byte("evil"), 0o600)
	if err := WriteStagedUpdate(tmp, StagedUpdateInfo{
		Version:   "v1.4.0",
		Edition:   "full",
		AssetName: "outside.dmg",
		AssetPath: outsideFile,
		SHA256:    strings.Repeat("a", 64),
	}); err != nil {
		t.Fatal(err)
	}
	if got := ReadStagedUpdate(tmp); got != nil {
		t.Fatalf("expected ReadStagedUpdate to reject asset outside updates dir, got %+v", got)
	}

	// 验证 staged.json 拒绝符号链接指向目录外文件
	verDir := filepath.Join(StagedUpdateDir(tmp), "v1.4.0")
	_ = os.MkdirAll(verDir, 0o700)
	symlinkAsset := filepath.Join(verDir, "evil.dmg")
	if err := os.Symlink(outsideFile, symlinkAsset); err == nil {
		_ = WriteStagedUpdate(tmp, StagedUpdateInfo{
			Version:   "v1.4.0",
			Edition:   "full",
			AssetName: "evil.dmg",
			AssetPath: symlinkAsset,
			SHA256:    strings.Repeat("b", 64),
		})
		if got := ReadStagedUpdate(tmp); got != nil {
			t.Fatalf("expected ReadStagedUpdate to reject symlink asset, got %+v", got)
		}
	}

	// 验证 SemVer 严格白名单拒绝路径穿越标签
	if IsValidSemVerTag("v1.3.5-../../etc/passwd") || IsValidSemVerTag("v1.3.5/evil") {
		t.Fatal("expected path traversal tag to be rejected")
	}
	if !IsValidSemVerTag("v1.3.5") || !IsValidSemVerTag("1.3.5-rc.1") {
		t.Fatal("expected valid semver tags to pass")
	}
}
