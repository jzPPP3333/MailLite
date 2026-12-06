package updater

import (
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
	}
	for _, tc := range cases {
		if got := CompareSemVer(tc.a, tc.b); got != tc.want {
			t.Fatalf("CompareSemVer(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}

	if got := ExpectedAssetName("full", "1.2.0", "darwin", "arm64"); got != "maillite-full-v1.2.0-darwin-arm64.tar.gz" {
		t.Fatalf("unexpected darwin asset name: %q", got)
	}
	if got := ExpectedAssetName("lite", "v1.2.0", "windows", "amd64"); got != "maillite-lite-v1.2.0-windows-amd64.zip" {
		t.Fatalf("unexpected windows asset name: %q", got)
	}

	cmdBrewLite := BuildUpgradeCommand(InstallHomebrew, "lite", "darwin")
	if cmdBrewLite != "brew update && brew upgrade maillite-lite" {
		t.Fatalf("unexpected brew lite upgrade command: %q", cmdBrewLite)
	}
	cmdDockerFull := BuildUpgradeCommand(InstallDocker, "full", "linux")
	if cmdDockerFull != "docker compose pull && docker compose up -d" {
		t.Fatalf("unexpected docker full upgrade command: %q", cmdDockerFull)
	}
}
