//go:build !darwin

package service

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

type Status struct {
	Supported  bool   `json:"supported"`
	Installed  bool   `json:"installed"`
	PlistPath  string `json:"plist_path"`
	BinaryPath string `json:"binary_path"`
}

func GetStatus() Status {
	return Status{Supported: false}
}

func Install(_ int, _ string) error {
	return errors.New("仅支持 macOS LaunchAgent（Linux/Docker 环境建议使用 systemd 或容器 restart: unless-stopped）")
}

func Uninstall() error {
	return errors.New("仅支持 macOS LaunchAgent")
}

// MoveFileToTrash 在非 macOS 平台上将待清理文件移入同数据目录下的 .trash 隔离回收夹，避免孤儿文件堆积且支持反悔找回
func MoveFileToTrash(path string) error {
	if path == "" {
		return nil
	}
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return nil
	}
	parent := filepath.Dir(path)
	for cur := parent; cur != "" && cur != filepath.Dir(cur); cur = filepath.Dir(cur) {
		if filepath.Base(cur) == "attachments" {
			parent = filepath.Dir(cur)
			break
		}
	}
	trashDir := filepath.Join(parent, ".trash")
	if err := os.MkdirAll(trashDir, 0o700); err != nil {
		return err
	}
	dst := filepath.Join(trashDir, fmt.Sprintf("%d_%s", time.Now().UnixNano(), filepath.Base(path)))
	return os.Rename(path, dst)
}
