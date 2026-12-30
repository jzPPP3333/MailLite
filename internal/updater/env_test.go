package updater

import (
	"strings"
	"testing"
)

func TestCompareSemVerAndExpectedNames(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"v1.1.0", "v1.1.0", 0},
		{"1.1.0", "v1.1.0", 0},
		{"v1.1.0", "v1.2.0", -1},
		{"v1.2.0", "v1.1.9", 1},
		{"v1.2.0-rc.1", "v1.2.0", -1},
		{"v1.2.0", "v1.2.0-beta.2", 1},
		{"v1.2.0-rc.2", "v1.2.0-rc.10", -1},
		{"v1.2.0-rc.10", "v1.2.0-rc.2", 1},
		{"v1.2.0-beta.2", "v1.2.0-beta.11", -1},
		{"v1.2.0-alpha", "v1.2.0-alpha.1", -1},
		{"v1.2.0-alpha.1", "v1.2.0-alpha.beta", -1},
		{"v1.2.0-alpha.beta", "v1.2.0-beta", -1},
	}
	for _, tc := range cases {
		if got := CompareSemVer(tc.a, tc.b); got != tc.want {
			t.Fatalf("CompareSemVer(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}

	if got := ExpectedAssetName("full", "1.2.0", "darwin", "arm64"); got != "maillite-full-v1.2.0-darwin-arm64.tar.gz" {
		t.Fatalf("unexpected darwin asset name: %q", got)
	}
	if got := ExpectedAssetName("lite", "v1.2.0", "windows", "amd64"); got != "maillite-onlyin-v1.2.0-windows-amd64.zip" {
		t.Fatalf("unexpected windows asset name: %q", got)
	}

	cmdBrewLite := BuildUpgradeCommand(InstallHomebrew, "lite", "darwin")
	if cmdBrewLite != "brew update && brew upgrade maillite-onlyin" {
		t.Fatalf("unexpected brew lite upgrade command: %q", cmdBrewLite)
	}
	cmdDockerFull := BuildUpgradeCommand(InstallDocker, "full", "linux")
	if cmdDockerFull != "docker compose pull && docker compose up -d" {
		t.Fatalf("unexpected docker full upgrade command: %q", cmdDockerFull)
	}

	cmdWinLite := BuildUpgradeCommand(InstallStandalone, "lite", "windows")
	cmdWinFull := BuildUpgradeCommand(InstallStandalone, "full", "windows")
	if strings.Contains(strings.ToLower(cmdWinLite), "irm ") || strings.Contains(strings.ToLower(cmdWinFull), "irm ") {
		t.Fatalf("Windows 升级指引不应包含无效 irm 命令: lite=%q, full=%q", cmdWinLite, cmdWinFull)
	}
	if cmdWinLite == cmdWinFull {
		t.Fatalf("Windows Lite 与 Full 升级指引应明确区分: %q", cmdWinLite)
	}
	if !strings.Contains(cmdWinLite, "maillite-onlyin-") || !strings.Contains(cmdWinFull, "maillite-full-") {
		t.Fatalf("Windows 升级指引应指明对应发行版压缩包: lite=%q, full=%q", cmdWinLite, cmdWinFull)
	}

	cmdDesktopFull := BuildUpgradeCommand(InstallDesktop, "full", "darwin")
	if cmdDesktopFull != "https://github.com/jzPPP3333/MailLite/releases/latest" {
		t.Fatalf("unexpected desktop upgrade command: %q", cmdDesktopFull)
	}
	cmdDesktopLite := BuildUpgradeCommand(InstallDesktop, "lite", "windows")
	if cmdDesktopLite != "https://github.com/jzPPP3333/MailLite/releases" {
		t.Fatalf("unexpected desktop lite upgrade command: %q", cmdDesktopLite)
	}
	cmdStandaloneLite := BuildUpgradeCommand(InstallStandalone, "lite", "darwin")
	if cmdStandaloneLite != "curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install-onlyin.sh | sh" {
		t.Fatalf("unexpected standalone lite upgrade command: %q", cmdStandaloneLite)
	}
	if got := NormalizeTag("onlyin-v1.4.0"); got != "v1.4.0" {
		t.Fatalf("expected NormalizeTag to strip onlyin- prefix, got %q", got)
	}
	if got := CompareSemVer("onlyin-v1.4.0", "v1.3.23"); got != 1 {
		t.Fatalf("expected CompareSemVer(onlyin-v1.4.0, v1.3.23) = 1, got %d", got)
	}
	if got := CompareSemVer("onlyin-v1.4.0", "v1.4.0"); got != 0 {
		t.Fatalf("expected CompareSemVer(onlyin-v1.4.0, v1.4.0) = 0, got %d", got)
	}
}

func TestDetectInstallMethodDesktop(t *testing.T) {
	t.Setenv("MAILLITE_DESKTOP_MANAGED", "1")
	if got := detectInstallMethod("/usr/local/bin/maillite"); got != InstallDesktop {
		t.Fatalf("expected InstallDesktop when env set, got %q", got)
	}

	t.Setenv("MAILLITE_DESKTOP_MANAGED", "")
	if got := detectInstallMethod("/Applications/MailLite.app/Contents/MacOS/MailLite"); got != InstallDesktop {
		t.Fatalf("expected InstallDesktop for macOS .app bundle, got %q", got)
	}
}
