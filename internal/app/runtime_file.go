package app

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/updater"
)

// RuntimeMetadata 记录当前活跃实例的本机回环发现信息（绝不包含任何口令、密钥或 Token）
type RuntimeMetadata struct {
	PID            int       `json:"pid"`
	Port           int       `json:"port"`
	URL            string    `json:"url"`
	DataDir        string    `json:"data_dir"`
	Edition        string    `json:"edition"`
	Version        string    `json:"version"`
	DesktopManaged bool      `json:"desktop_managed"`
	StartedAt      time.Time `json:"started_at"`
}

func runtimeFilePath(dataDir string) string {
	return filepath.Join(dataDir, "runtime.json")
}

func writeRuntimeFile(cfg *config.Config) (string, error) {
	if cfg == nil || cfg.DataDir == "" || cfg.Port <= 0 {
		return "", nil
	}
	meta := RuntimeMetadata{
		PID:            os.Getpid(),
		Port:           cfg.Port,
		URL:            fmt.Sprintf("http://127.0.0.1:%d", cfg.Port),
		DataDir:        cfg.DataDir,
		Edition:        config.Edition,
		Version:        updater.NormalizeTag(config.Version),
		DesktopManaged: cfg.DesktopManaged,
		StartedAt:      time.Now(),
	}
	raw, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return "", err
	}
	target := runtimeFilePath(cfg.DataDir)
	tmp := fmt.Sprintf("%s.%d.tmp", target, os.Getpid())
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	return target, nil
}

func removeRuntimeFileIfOwned(path string) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var meta RuntimeMetadata
	if json.Unmarshal(raw, &meta) == nil && meta.PID == os.Getpid() {
		_ = os.Remove(path)
	}
}
