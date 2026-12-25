package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	closeActionHide           = "hide"
	closeActionDestroyWebview = "destroy_webview"
	closeActionQuit           = "quit"

	connModeLocal  = "local"
	connModeRemote = "remote"
)

// WindowBounds 持久化窗口几何位置与尺寸（最小 960x640）
type WindowBounds struct {
	X         int  `json:"x,omitempty"`
	Y         int  `json:"y,omitempty"`
	Width     int  `json:"width"`
	Height    int  `json:"height"`
	HasPos    bool `json:"has_pos,omitempty"`
	Maximized bool `json:"maximized,omitempty"`
}

// DesktopConfig 保存桌面外壳级偏好设置（不含邮箱密码与业务数据）
type DesktopConfig struct {
	Mode               string       `json:"mode"`                     // local | remote
	RemoteURL          string       `json:"remote_url,omitempty"`     // 远程自托管实例 URL
	LocalPort          int          `json:"local_port"`               // 默认 18888
	DataDir            string       `json:"data_dir,omitempty"`       // 为空时自动使用 ~/.mailbox-hub（或便携目录 data/）
	CloseAction        string       `json:"close_action"`             // hide | destroy_webview | quit
	Language           string       `json:"language"`                 // zh | en
	Theme              string       `json:"theme"`                    // light | dark | system
	LastRoute          string       `json:"last_route,omitempty"`     // / | /tg
	ClassicLayout      string       `json:"classic_layout,omitempty"` // floating-paper | tri-islands
	IdleReleaseMinutes int          `json:"idle_release_minutes"`     // 默认 5，<=0 表示禁用自动释放
	Bounds             WindowBounds `json:"bounds"`                   // 窗口尺寸记忆
}

// DesktopPaths 记录当前启动解析出的配置与便携模式状态
type DesktopPaths struct {
	ConfigFile      string
	Portable        bool
	PortableDataDir string
	DefaultDataDir  string
}

func defaultDesktopConfig() DesktopConfig {
	return DesktopConfig{
		Mode:               connModeLocal,
		LocalPort:          18888,
		CloseAction:        closeActionHide,
		Language:           detectSystemDefaultLang(),
		Theme:              "system",
		IdleReleaseMinutes: 5,
		Bounds: WindowBounds{
			Width:  1240,
			Height: 820,
		},
	}
}

func detectSystemDefaultLang() string {
	for _, key := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		v := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
		if v == "" {
			continue
		}
		if strings.HasPrefix(v, "en") {
			return "en"
		}
		if strings.HasPrefix(v, "zh") {
			return "zh"
		}
	}
	return "zh"
}

// detectDesktopPaths 解析配置文件与便携模式路径（优先级：exe 同级 maillite.portable / data/ > 系统用户配置目录）
func detectDesktopPaths(exePath string) (DesktopPaths, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return DesktopPaths{}, fmt.Errorf("无法获取用户主目录: %w", err)
	}
	defaultDataDir := filepath.Join(home, ".mailbox-hub")

	if exePath == "" {
		if raw, eErr := os.Executable(); eErr == nil {
			if resolved, rErr := filepath.EvalSymlinks(raw); rErr == nil && resolved != "" {
				exePath = resolved
			} else {
				exePath = raw
			}
		}
	}

	if exeDir := resolvePortableBaseDir(exePath); exeDir != "" {
		marker := filepath.Join(exeDir, "maillite.portable")
		portableData := filepath.Join(exeDir, "data")
		if fileExists(marker) || hasPortableDataSignature(portableData) {
			_ = os.MkdirAll(portableData, 0o700)
			return DesktopPaths{
				ConfigFile:      filepath.Join(portableData, desktopConfigName),
				Portable:        true,
				PortableDataDir: portableData,
				DefaultDataDir:  portableData,
			}, nil
		}
	}

	cfgDir, err := os.UserConfigDir()
	if err != nil || strings.TrimSpace(cfgDir) == "" {
		cfgDir = defaultDataDir
	} else {
		cfgDir = filepath.Join(cfgDir, "MailLite")
	}
	_ = os.MkdirAll(cfgDir, 0o700)

	return DesktopPaths{
		ConfigFile:     filepath.Join(cfgDir, desktopConfigName),
		Portable:       false,
		DefaultDataDir: defaultDataDir,
	}, nil
}

func hasPortableDataSignature(portableData string) bool {
	if !dirExists(portableData) {
		return false
	}
	for _, sig := range []string{"desktop.json", "desktop-lite.json", "desktop-onlyin.json", "mailbox.db"} {
		if fileExists(filepath.Join(portableData, sig)) {
			return true
		}
	}
	return false
}

// applyCLIDataDirIsolation 在显式传入 --data-dir 时隔离桌面配置文件路径与单实例互斥锁 ID，
// 防止开发调试实例污染宿主机生产 desktop.json 或与正式实例撞锁。
func applyCLIDataDirIsolation(paths DesktopPaths, baseSingleInstID, cliDataDir string) (DesktopPaths, string) {
	trimmed := strings.TrimSpace(cliDataDir)
	if trimmed == "" {
		return paths, baseSingleInstID
	}
	cleanDir := cleanAbsPath(trimmed)
	if cleanDir == "" {
		return paths, baseSingleInstID
	}
	paths.ConfigFile = filepath.Join(cleanDir, desktopConfigName)
	paths.Portable = false
	paths.PortableDataDir = ""
	sum := sha256.Sum256([]byte(cleanDir))
	return paths, fmt.Sprintf("%s.d%x", baseSingleInstID, sum[:6])
}

// resolvePortableBaseDir 兼容 macOS .app/Contents/MacOS 与 Windows/Linux 同目录便携检测
func resolvePortableBaseDir(exePath string) string {
	if strings.TrimSpace(exePath) == "" {
		return ""
	}
	exeDir := filepath.Dir(exePath)
	slash := filepath.ToSlash(exeDir)
	if idx := strings.Index(strings.ToLower(slash), ".app/contents/macos"); idx > 0 {
		appBundle := slash[:idx+4]
		return filepath.Dir(filepath.FromSlash(appBundle))
	}
	return exeDir
}

func loadDesktopConfig(paths DesktopPaths) DesktopConfig {
	cfg := defaultDesktopConfig()
	raw, err := os.ReadFile(paths.ConfigFile)
	if err != nil {
		return cfg
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return defaultDesktopConfig()
	}
	normalizeDesktopConfig(&cfg)
	return cfg
}

var desktopConfigSaveMu sync.Mutex

func saveDesktopConfig(paths DesktopPaths, cfg DesktopConfig) error {
	normalizeDesktopConfig(&cfg)
	dir := filepath.Dir(paths.ConfigFile)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	// 串行化写盘并使用独立临时文件：并发请求共用固定 .tmp 会互踩改名失败或覆盖新配置。
	desktopConfigSaveMu.Lock()
	defer desktopConfigSaveMu.Unlock()

	tmpFile, err := os.CreateTemp(dir, "desktop.json.*.tmp")
	if err != nil {
		return err
	}
	tmp := tmpFile.Name()
	defer os.Remove(tmp)
	if err := tmpFile.Chmod(0o600); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if _, err := tmpFile.Write(append(raw, '\n')); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, paths.ConfigFile)
}

func normalizeDesktopConfig(cfg *DesktopConfig) {
	if cfg.Mode != connModeLocal && cfg.Mode != connModeRemote {
		cfg.Mode = connModeLocal
	}
	if cfg.LocalPort <= 0 || cfg.LocalPort > 65535 {
		cfg.LocalPort = 18888
	}
	switch cfg.CloseAction {
	case closeActionHide, closeActionDestroyWebview, closeActionQuit:
	default:
		cfg.CloseAction = closeActionHide
	}
	if cfg.Language != "zh" && cfg.Language != "en" {
		cfg.Language = detectSystemDefaultLang()
	}
	if cfg.Theme != "light" && cfg.Theme != "dark" && cfg.Theme != "system" {
		cfg.Theme = "system"
	}
	if cfg.ClassicLayout != "" && cfg.ClassicLayout != "floating-paper" && cfg.ClassicLayout != "tri-islands" {
		cfg.ClassicLayout = "floating-paper"
	}
	if cfg.Bounds.Width < 960 {
		cfg.Bounds.Width = 1240
	}
	if cfg.Bounds.Height < 640 {
		cfg.Bounds.Height = 820
	}
}

// effectiveDataDir 按优先级返回最终生效的 MailLite 数据目录（CLI 覆盖 > Portable > desktop.json > ~/.mailbox-hub）
func effectiveDataDir(cliOverride string, paths DesktopPaths, cfg DesktopConfig) string {
	if strings.TrimSpace(cliOverride) != "" {
		return cleanAbsPath(cliOverride)
	}
	if paths.Portable && paths.PortableDataDir != "" {
		return cleanAbsPath(paths.PortableDataDir)
	}
	if strings.TrimSpace(cfg.DataDir) != "" {
		return cleanAbsPath(cfg.DataDir)
	}
	return cleanAbsPath(paths.DefaultDataDir)
}

func cleanAbsPath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return ""
	}
	if abs, err := filepath.Abs(p); err == nil {
		p = abs
	}
	p = filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(p); err == nil && resolved != "" {
		return filepath.Clean(resolved)
	}
	// 目标尚不存在时向上查找最近已存在的父目录做 EvalSymlinks（防止 macOS /var 与 /private/var 路径失配）
	cur := p
	var suffix []string
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		suffix = append([]string{filepath.Base(cur)}, suffix...)
		cur = parent
		if resolved, err := filepath.EvalSymlinks(cur); err == nil && resolved != "" {
			parts := append([]string{resolved}, suffix...)
			return filepath.Clean(filepath.Join(parts...))
		}
	}
	return p
}

func sameCanonicalDir(a, b string) bool {
	ca := cleanAbsPath(a)
	cb := cleanAbsPath(b)
	if ca == "" || cb == "" {
		return false
	}
	if runtime.GOOS == "windows" || runtime.GOOS == "darwin" {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
}

// copyDataDirSafely 安全复制现有数据目录核心文件至目标目录（保留原目录不删除，确保随时可兜底回退）
func copyDataDirSafely(srcDir, dstDir string) error {
	src := cleanAbsPath(srcDir)
	dst := cleanAbsPath(dstDir)
	if src == "" || dst == "" {
		return errors.New("源目录或目标目录不能为空")
	}
	if sameCanonicalDir(src, dst) {
		return errors.New("新目录与当前数据目录相同")
	}
	// 防止选择当前目录的子目录导致无限递归复制
	rel, err := filepath.Rel(src, dst)
	if err == nil && rel != "." && !strings.HasPrefix(rel, "..") {
		return errors.New("不能选择当前数据目录的子文件夹作为目标目录")
	}
	if err := os.MkdirAll(dst, 0o700); err != nil {
		return fmt.Errorf("无法创建目标目录: %w", err)
	}
	// 校验可写性
	probe := filepath.Join(dst, ".maillite-write-probe")
	if err := os.WriteFile(probe, []byte("ok"), 0o600); err != nil {
		return fmt.Errorf("目标目录不可写: %w", err)
	}
	_ = os.Remove(probe)

	// 在拷贝新数据库前，先隔离移除目标目录可能残留的旧 mailbox.db-wal / mailbox.db-shm，
	// 彻底防止旧目录残留 WAL 重放到新拷贝的主库上引发 SQLite 页损坏
	for _, staleName := range []string{"mailbox.db-wal", "mailbox.db-shm"} {
		stalePath := filepath.Join(dst, staleName)
		if _, statErr := os.Lstat(stalePath); statErr == nil {
			trashDir := filepath.Join(dst, ".trash")
			if err := os.MkdirAll(trashDir, 0o700); err != nil {
				return fmt.Errorf("准备旧数据库日志隔离目录失败: %w", err)
			}
			archived := filepath.Join(trashDir, fmt.Sprintf("%d_%s", time.Now().UnixNano(), staleName))
			if err := os.Rename(stalePath, archived); err != nil {
				return fmt.Errorf("清理目标目录残留 %s 失败: %w", staleName, err)
			}
		}
	}

	// 仅迁移必要核心文件（.master.key + mailbox.db + mailbox.db-wal + attachments/；严禁拷贝共享内存文件 mailbox.db-shm）
	singleFiles := []string{".master.key", "mailbox.db", "mailbox.db-wal"}
	for _, name := range singleFiles {
		srcFile := filepath.Join(src, name)
		if !fileExists(srcFile) {
			continue
		}
		if err := copyFileContents(srcFile, filepath.Join(dst, name), 0o600); err != nil {
			return fmt.Errorf("复制 %s 失败: %w", name, err)
		}
	}

	srcAtt := filepath.Join(src, "attachments")
	if dirExists(srcAtt) {
		dstAtt := filepath.Join(dst, "attachments")
		if err := copyDirRecursive(srcAtt, dstAtt); err != nil {
			return fmt.Errorf("复制附件缓存失败: %w", err)
		}
	}
	return nil
}

func copyDirRecursive(src, dst string) error {
	if err := os.MkdirAll(dst, 0o700); err != nil {
		return err
	}
	entries, err := os.ReadDir(src)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		sp := filepath.Join(src, entry.Name())
		dp := filepath.Join(dst, entry.Name())
		if entry.IsDir() {
			if err := copyDirRecursive(sp, dp); err != nil {
				return err
			}
			continue
		}
		if entry.Type().IsRegular() {
			if err := copyFileContents(sp, dp, 0o600); err != nil {
				return err
			}
		}
	}
	return nil
}

func copyFileContents(src, dst string, perm os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func fileExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && !info.IsDir()
}

func dirExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

func currentPlatformKey() string {
	switch runtime.GOOS {
	case "darwin":
		return "macos"
	case "windows":
		return "windows"
	default:
		return "linux"
	}
}
