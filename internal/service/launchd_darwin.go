//go:build darwin

package service

import (
	"fmt"
	"html"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

const LaunchAgentLabel = "com.local.mailboxhub"

// Status 描述 macOS LaunchAgent 自启动状态
type Status struct {
	Supported  bool   `json:"supported"`
	Installed  bool   `json:"installed"`
	PlistPath  string `json:"plist_path"`
	BinaryPath string `json:"binary_path"`
}

func plistPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "LaunchAgents", LaunchAgentLabel+".plist"), nil
}

// GetStatus 查询当前开机自启配置状态
func GetStatus() Status {
	p, err := plistPath()
	if err != nil {
		return Status{Supported: true}
	}
	exe, _ := os.Executable()
	_, statErr := os.Stat(p)
	return Status{
		Supported:  true,
		Installed:  statErr == nil,
		PlistPath:  p,
		BinaryPath: exe,
	}
}

// Install 写入 LaunchAgent plist 并立即加载至 launchctl
func Install(port int, dataDir string) error {
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("定位可执行文件路径失败: %w", err)
	}
	exe, err = filepath.EvalSymlinks(exe)
	if err != nil {
		return err
	}

	pPath, err := plistPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(pPath), 0o755); err != nil {
		return err
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}

	logPath := filepath.Join(dataDir, "mailbox-hub.log")
	content := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>%s</string>
  <key>ProgramArguments</key>
  <array>
    <string>%s</string>
    <string>serve</string>
    <string>--port</string>
    <string>%s</string>
    <string>--data-dir</string>
    <string>%s</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>MAILLITE_LOG_STDERR</key>
    <string>0</string>
  </dict>
  <key>StandardOutPath</key>
  <string>%s</string>
  <key>StandardErrorPath</key>
  <string>%s</string>
</dict>
</plist>
`,
		html.EscapeString(LaunchAgentLabel),
		html.EscapeString(exe),
		strconv.Itoa(port),
		html.EscapeString(dataDir),
		html.EscapeString(logPath),
		html.EscapeString(logPath),
	)

	if err := os.WriteFile(pPath, []byte(content), 0o644); err != nil {
		return fmt.Errorf("写入 LaunchAgent 文件失败: %w", err)
	}

	_ = exec.Command("/bin/launchctl", "unload", pPath).Run()
	if out, err := exec.Command("/bin/launchctl", "load", "-w", pPath).CombinedOutput(); err != nil {
		return fmt.Errorf("launchctl 加载失败 (%v): %s", err, string(out))
	}
	return nil
}

// Uninstall 卸载 LaunchAgent 并将 plist 安全移入系统废纸篓（~/.Trash）
func Uninstall() error {
	pPath, err := plistPath()
	if err != nil {
		return err
	}
	if _, statErr := os.Stat(pPath); os.IsNotExist(statErr) {
		return nil
	}
	_ = exec.Command("/bin/launchctl", "unload", "-w", pPath).Run()
	return MoveFileToTrash(pPath)
}

// MoveFileToTrash 将指定文件安全移动到 macOS 用户废纸篓目录（避免永久删除）
func MoveFileToTrash(src string) error {
	if src == "" {
		return nil
	}
	if _, err := os.Stat(src); os.IsNotExist(err) {
		return nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	trashDir := filepath.Join(home, ".Trash")
	_ = os.MkdirAll(trashDir, 0o700)
	dst := filepath.Join(trashDir, fmt.Sprintf("%s.%d", filepath.Base(src), time.Now().UnixNano()))
	return os.Rename(src, dst)
}
