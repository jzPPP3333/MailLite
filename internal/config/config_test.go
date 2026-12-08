package config

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestIsSameDirPathRelativeSymlinkAndCase(t *testing.T) {
	base := t.TempDir()
	realDir := filepath.Join(base, "ProdData")
	if err := os.MkdirAll(realDir, 0o700); err != nil {
		t.Fatalf("mkdir realDir: %v", err)
	}

	// 1. 相对路径指向同一目录
	origWD, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	defer func() { _ = os.Chdir(origWD) }()
	if err := os.Chdir(base); err != nil {
		t.Fatalf("chdir: %v", err)
	}
	if !IsSameDirPath("./ProdData", realDir) {
		t.Fatalf("expected relative path ./ProdData to match %s", realDir)
	}

	// 2. 符号链接指向同一目录
	linkPath := filepath.Join(base, "alias-dir")
	if err := os.Symlink(realDir, linkPath); err == nil {
		if !IsSameDirPath(linkPath, realDir) {
			t.Fatalf("expected symlink %s to match %s", linkPath, realDir)
		}
		// 尚未创建的子目录同样应经父级符号链接解析匹配
		if !IsSameDirPath(filepath.Join(linkPath, "nested"), filepath.Join(realDir, "nested")) {
			t.Fatalf("expected non-existent child via symlink to match")
		}
	}

	// 3. macOS / Windows 大小写不敏感匹配
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		if !IsSameDirPath(strings.ToLower(realDir), realDir) {
			t.Fatalf("expected case-folded path to match on %s", runtime.GOOS)
		}
	}

	// 4. 不同目录不可误判
	otherDir := filepath.Join(base, "IsolatedPreview")
	if IsSameDirPath(otherDir, realDir) {
		t.Fatalf("expected %s not to match %s", otherDir, realDir)
	}
}
