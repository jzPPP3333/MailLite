package updater

import (
	"os"
	"path/filepath"
	"strings"
)

// CleanupWindowsUpdateHelpers 静默清理数据目录 updates/ 下上次 Windows 自动更新遗留的临时原生助手副本（maillite-updater*.exe）。
func CleanupWindowsUpdateHelpers(dataDir string) {
	d := strings.TrimSpace(dataDir)
	if d == "" {
		return
	}
	dir := filepath.Join(d, "updates")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		lower := strings.ToLower(name)
		if !strings.HasPrefix(lower, "maillite-updater") || !strings.HasSuffix(lower, ".exe") {
			continue
		}
		target := filepath.Join(dir, name)
		if !isPathWithinDir(dir, target) {
			continue
		}
		if lst, lErr := os.Lstat(target); lErr == nil && lst.Mode()&os.ModeSymlink == 0 && lst.Mode().IsRegular() {
			_ = os.Remove(target)
		}
	}
}
