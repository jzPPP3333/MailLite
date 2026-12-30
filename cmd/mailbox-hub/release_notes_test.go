package main

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestFormatCLIReleaseNotes_BilingualAndDetails(t *testing.T) {
	cases := []struct {
		name string
		raw  string
	}{
		{
			name: "plain_no_emoji",
			raw:  "### 更新说明（简体中文）\n\n#### 新增与改进\n- **全量同步**：支持断点续传\n\n### What's New (English)\n\n#### Added & Changed\n- **Full Sync**: Resumable backfill\n\n<details>\n<summary>Package Guide</summary>\nHidden details\n</details>\n",
		},
		{
			name: "legacy_headings",
			raw:  "### 🇨🇳 更新说明（简体中文）\n\n#### 新增功能\n- **全量同步**：支持断点续传\n\n### 🌐 What's New (English)\n\n#### New Features\n- **Full Sync**: Resumable backfill\n\n<details>\n<summary>Package Guide</summary>\nHidden details\n</details>\n",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("LC_ALL", "zh_CN.UTF-8")
			zhOut := formatCLIReleaseNotes(tc.raw)
			if !strings.Contains(zhOut, "全量同步") {
				t.Fatalf("expected Chinese notes in zh output, got: %q", zhOut)
			}
			if strings.Contains(zhOut, "What's New") || strings.Contains(zhOut, "<details>") {
				t.Fatalf("expected English and <details> stripped in zh output, got: %q", zhOut)
			}

			t.Setenv("LC_ALL", "en_US.UTF-8")
			enOut := formatCLIReleaseNotes(tc.raw)
			if !strings.Contains(enOut, "Resumable backfill") {
				t.Fatalf("expected English notes in en output, got: %q", enOut)
			}
			if strings.Contains(enOut, "更新说明") || strings.Contains(enOut, "<details>") {
				t.Fatalf("expected Chinese and <details> stripped in en output, got: %q", enOut)
			}
		})
	}
}

func TestFormatCLIReleaseNotes_PlainFallback(t *testing.T) {
	plain := "## Highlights\r\n- Fixed IMAP reconnect\r\n\r\n<details>extra</details>"
	got := formatCLIReleaseNotes(plain)
	want := "## Highlights\n- Fixed IMAP reconnect"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	if formatCLIReleaseNotes("   \n  ") != "" {
		t.Fatal("expected empty string for whitespace-only input")
	}
}

func TestExtractReleaseNotesScript(t *testing.T) {
	script := filepath.Join("..", "..", "scripts", "extract-release-notes.sh")

	// v1.2.0 -> should extract exact [v1.2.0] bilingual section and append <details>
	outV120, err := exec.Command("sh", script, "v1.2.0").CombinedOutput()
	if err != nil {
		t.Fatalf("extract-release-notes.sh v1.2.0 failed: %v\n%s", err, string(outV120))
	}
	sV120 := string(outV120)
	if !strings.Contains(sV120, "### 更新说明（简体中文）") ||
		!strings.Contains(sV120, "### What's New (English)") ||
		!strings.Contains(sV120, "<details>") {
		t.Fatalf("unexpected v1.2.0 extraction output:\n%s", sV120)
	}
	if strings.Contains(sV120, "🇨🇳") || strings.Contains(sV120, "🌐") {
		t.Fatalf("expected emoji-free release notes output:\n%s", sV120)
	}
	if strings.Contains(sV120, "## [v1.1.0]") {
		t.Fatalf("v1.2.0 extraction leaked v1.1.0 section:\n%s", sV120)
	}

	// v1.1.0 -> should match exact [v1.1.0] section without leaking [Unreleased] or [v1.0.0]
	outV110, err := exec.Command("sh", script, "v1.1.0").CombinedOutput()
	if err != nil {
		t.Fatalf("extract-release-notes.sh v1.1.0 failed: %v\n%s", err, string(outV110))
	}
	sV110 := string(outV110)
	if !strings.Contains(sV110, "install.sh") {
		t.Fatalf("expected v1.1.0 notes to mention install.sh, got:\n%s", sV110)
	}
	if strings.Contains(sV110, "首个开源正式版发布") || strings.Contains(sV110, "收件箱全量历史倒序回填") {
		t.Fatalf("v1.1.0 extraction leaked adjacent sections:\n%s", sV110)
	}

	// onlyin-v1.3.18 -> should extract from CHANGELOG.onlyin.md with OnlyIn package guide
	outOnlyIn, err := exec.Command("sh", script, "onlyin-v1.3.18").CombinedOutput()
	if err != nil {
		t.Fatalf("extract-release-notes.sh onlyin-v1.3.18 failed: %v\n%s", err, string(outOnlyIn))
	}
	sOnlyIn := string(outOnlyIn)
	if !strings.Contains(sOnlyIn, "MailLite-OnlyIn-*") ||
		!strings.Contains(sOnlyIn, "maillite-onlyin-*") ||
		!strings.Contains(sOnlyIn, "### 更新说明（简体中文）") {
		t.Fatalf("unexpected onlyin-v1.3.18 extraction output:\n%s", sOnlyIn)
	}
}
