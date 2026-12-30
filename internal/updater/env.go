package updater

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"

	"mailbox-hub/internal/config"
)

// InstallMethod 标识当前实例的安装与托管渠道
type InstallMethod string

const (
	InstallDocker         InstallMethod = "docker"
	InstallHomebrew       InstallMethod = "homebrew"
	InstallDesktop        InstallMethod = "desktop"
	InstallReadonlyBinary InstallMethod = "readonly_binary"
	InstallStandalone     InstallMethod = "standalone"
)

// RuntimeInfo 描述本地运行时的版本、发行版与自更新能力（100% 纯本地探测，零网络请求，Lite 与 Full 共享）
type RuntimeInfo struct {
	CurrentVersion  string        `json:"current_version"`
	Edition         string        `json:"edition"`
	OS              string        `json:"os"`
	Arch            string        `json:"arch"`
	InstallMethod   InstallMethod `json:"install_method"`
	ExecutablePath  string        `json:"executable_path,omitempty"`
	AppBundlePath   string        `json:"app_bundle_path,omitempty"`
	DesktopPortable bool          `json:"desktop_portable,omitempty"`
	CanSelfUpdate   bool          `json:"can_self_update"`
	UpgradeCommand  string        `json:"upgrade_command"`
}

// DetectMacAppBundleRoot 若可执行文件位于 macOS .app 包内部，返回对应的 .app 根目录（如 /Applications/MailLite.app）
func DetectMacAppBundleRoot(exePath string) string {
	if strings.TrimSpace(exePath) == "" {
		return ""
	}
	slash := filepath.ToSlash(exePath)
	lower := strings.ToLower(slash)
	marker := ".app/contents/macos/"
	idx := strings.Index(lower, marker)
	if idx <= 0 {
		return ""
	}
	return filepath.FromSlash(slash[:idx+4])
}

func isDesktopPortableExe(exePath string) bool {
	if strings.TrimSpace(exePath) == "" {
		return false
	}
	dir := filepath.Dir(exePath)
	if _, err := os.Stat(filepath.Join(dir, "maillite.portable")); err == nil {
		return true
	}
	return false
}

func canDesktopSelfUpdate(exePath, appBundle string, portable bool) bool {
	switch runtime.GOOS {
	case "darwin":
		if appBundle == "" {
			return false
		}
		return isDirWritable(filepath.Dir(appBundle))
	case "windows":
		if portable {
			return exePath != "" && isDirWritable(filepath.Dir(exePath))
		}
		// Windows 安装版可直接下载验签官方 setup.exe 并拉起安装向导
		return true
	case "linux":
		return portable && exePath != "" && isDirWritable(filepath.Dir(exePath))
	default:
		return false
	}
}

// DetectRuntimeEnv 纯离线检测当前运行环境与推荐升级方式
func DetectRuntimeEnv() RuntimeInfo {
	exePath, _ := os.Executable()
	if resolved, err := filepath.EvalSymlinks(exePath); err == nil && resolved != "" {
		exePath = resolved
	}
	// Windows 上次自更新遗留的 .old 备份文件在下次启动探测时静默清理
	if exePath != "" {
		_ = os.Remove(exePath + ".old")
	}

	method := detectInstallMethod(exePath)
	appBundle := DetectMacAppBundleRoot(exePath)
	portable := isDesktopPortableExe(exePath)
	canSelf := false
	if !config.IsLite {
		if method == InstallStandalone {
			canSelf = true
		} else if method == InstallDesktop {
			canSelf = canDesktopSelfUpdate(exePath, appBundle, portable)
		}
	}

	return RuntimeInfo{
		CurrentVersion:  NormalizeTag(config.Version),
		Edition:         config.Edition,
		OS:              runtime.GOOS,
		Arch:            runtime.GOARCH,
		InstallMethod:   method,
		AppBundlePath:   appBundle,
		DesktopPortable: portable,
		CanSelfUpdate:   canSelf,
		UpgradeCommand:  BuildUpgradeCommand(method, config.Edition, runtime.GOOS),
	}
}

func detectInstallMethod(exePath string) InstallMethod {
	if strings.TrimSpace(os.Getenv("MAILLITE_DESKTOP_MANAGED")) == "1" {
		return InstallDesktop
	}
	if isRunningInContainer() {
		return InstallDocker
	}
	slashPath := filepath.ToSlash(exePath)
	lowerPath := strings.ToLower(slashPath)
	if strings.Contains(lowerPath, ".app/contents/macos/") {
		return InstallDesktop
	}
	if strings.Contains(lowerPath, "/cellar/") ||
		strings.Contains(lowerPath, "/caskroom/") ||
		strings.Contains(lowerPath, "/linuxbrew/") {
		return InstallHomebrew
	}
	if exePath == "" {
		return InstallReadonlyBinary
	}
	dir := filepath.Dir(exePath)
	if !isDirWritable(dir) {
		return InstallReadonlyBinary
	}
	return InstallStandalone
}

func isRunningInContainer() bool {
	if _, err := os.Stat("/.dockerenv"); err == nil {
		return true
	}
	if _, err := os.Stat("/run/.containerenv"); err == nil {
		return true
	}
	return false
}

// BuildUpgradeCommand 根据安装渠道、版本边界（full/lite）与操作系统生成对应的一键升级命令
func BuildUpgradeCommand(method InstallMethod, edition, goos string) string {
	isLite := strings.EqualFold(edition, "lite")
	switch method {
	case InstallDocker:
		return "docker compose pull && docker compose up -d"
	case InstallHomebrew:
		if isLite {
			return "brew update && brew upgrade maillite-onlyin"
		}
		return "brew update && brew upgrade maillite"
	case InstallDesktop:
		if isLite {
			return "https://github.com/jzPPP3333/MailLite/releases"
		}
		return "https://github.com/jzPPP3333/MailLite/releases/latest"
	default:
		if goos == "windows" {
			if isLite {
				return "https://github.com/jzPPP3333/MailLite/releases (download maillite-onlyin-*-windows-*.zip)"
			}
			return "https://github.com/jzPPP3333/MailLite/releases/latest (download maillite-full-*-windows-*.zip)"
		}
		if isLite {
			return "curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install-onlyin.sh | sh"
		}
		return "curl -fsSL https://raw.githubusercontent.com/jzPPP3333/MailLite/main/install.sh | sh"
	}
}

// ExpectedAssetName 返回当前平台与版本形态对应的官方 Release 默认压缩包文件名
func ExpectedAssetName(edition, tag, goos, goarch string) string {
	normTag := NormalizeTag(tag)
	ed := "full"
	if strings.EqualFold(edition, "lite") {
		ed = "onlyin"
	}
	ext := "tar.gz"
	if goos == "windows" {
		ext = "zip"
	}
	return "maillite-" + ed + "-" + normTag + "-" + goos + "-" + goarch + "." + ext
}

// CandidateAssetNames 返回按优先级匹配的官方 CLI 压缩包候选文件名（Full 版同时兼容无 -full 简洁命名）
func CandidateAssetNames(edition, tag, goos, goarch string) []string {
	primary := ExpectedAssetName(edition, tag, goos, goarch)
	if strings.EqualFold(edition, "lite") {
		return []string{primary}
	}
	normTag := NormalizeTag(tag)
	ext := "tar.gz"
	if goos == "windows" {
		ext = "zip"
	}
	streamlined := "maillite-" + normTag + "-" + goos + "-" + goarch + "." + ext
	return []string{primary, streamlined}
}

// ExpectedBinaryNameInArchive 返回官方压缩包内部的默认可执行文件名称
func ExpectedBinaryNameInArchive(edition, goos, goarch string) string {
	ed := "full"
	if strings.EqualFold(edition, "lite") {
		ed = "onlyin"
	}
	name := "maillite-" + ed + "-" + goos + "-" + goarch
	if goos == "windows" {
		name += ".exe"
	}
	return name
}

// CandidateBinaryNamesInArchive 返回官方压缩包内部可接受的可执行文件候选名（Full 版兼容无 -full 简洁名）
func CandidateBinaryNamesInArchive(edition, goos, goarch string) []string {
	primary := ExpectedBinaryNameInArchive(edition, goos, goarch)
	if strings.EqualFold(edition, "lite") {
		return []string{primary}
	}
	suffix := ""
	if goos == "windows" {
		suffix = ".exe"
	}
	return []string{
		primary,
		"maillite-" + goos + "-" + goarch + suffix,
		"maillite" + suffix,
	}
}

func formatDesktopAssetName(prefix, normTag, goos, goarch string, portable bool) string {
	switch goos {
	case "darwin":
		arch := goarch
		if arch == "amd64" {
			arch = "x64"
		}
		return fmt.Sprintf("%s-%s-macos-%s.dmg", prefix, normTag, arch)
	case "windows":
		if portable {
			return fmt.Sprintf("%s-%s-windows-x64-portable.zip", prefix, normTag)
		}
		return fmt.Sprintf("%s-%s-windows-x64-setup.exe", prefix, normTag)
	case "linux":
		arch := goarch
		if arch == "" {
			arch = "amd64"
		}
		if portable {
			return fmt.Sprintf("%s-%s-linux-%s-portable.tar.gz", prefix, normTag, arch)
		}
		return fmt.Sprintf("%s-%s-linux-%s.deb", prefix, normTag, arch)
	default:
		return ""
	}
}

// ExpectedDesktopAssetName 返回当前平台、版本与形态（Full/OnlyIn、便携/安装）对应的官方桌面端默认安装包文件名
func ExpectedDesktopAssetName(edition, tag, goos, goarch string, portable bool) string {
	normTag := NormalizeTag(tag)
	prefix := "MailLite-Full"
	if strings.EqualFold(edition, "lite") {
		prefix = "MailLite-OnlyIn"
	}
	if name := formatDesktopAssetName(prefix, normTag, goos, goarch, portable); name != "" {
		return name
	}
	return ExpectedAssetName(edition, tag, goos, goarch)
}

// CandidateDesktopAssetNames 返回按优先级匹配的官方桌面端安装包候选名（Full 版同时兼容无 -Full 简洁名 MailLite-<tag>-*）
func CandidateDesktopAssetNames(edition, tag, goos, goarch string, portable bool) []string {
	primary := ExpectedDesktopAssetName(edition, tag, goos, goarch, portable)
	if strings.EqualFold(edition, "lite") {
		return []string{primary}
	}
	normTag := NormalizeTag(tag)
	if streamlined := formatDesktopAssetName("MailLite", normTag, goos, goarch, portable); streamlined != "" && streamlined != primary {
		return []string{primary, streamlined}
	}
	return CandidateAssetNames(edition, tag, goos, goarch)
}

var strictSemVerTagRe = regexp.MustCompile(`^[vV]?[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?$`)

// IsValidSemVerTag 严格校验远端版本标签，防止目录穿越或路径注入字符混入 tag_name
func IsValidSemVerTag(v string) bool {
	s := strings.TrimSpace(v)
	if s == "" || len(s) > 64 {
		return false
	}
	if strings.Contains(s, "..") || strings.ContainsAny(s, "/\\ \t\r\n") {
		return false
	}
	return strictSemVerTagRe.MatchString(s)
}

// SanitizeSafeTag 严格校验并规范化 SemVer 标签
func SanitizeSafeTag(v string) (string, error) {
	if !IsValidSemVerTag(v) {
		return "", errors.New("版本标签格式非法")
	}
	return NormalizeTag(v), nil
}

// isPathWithinDir 严格校验 targetPath 位于 baseDir 子树内（拒绝越界与根目录自身）
func isPathWithinDir(baseDir, targetPath string) bool {
	absBase, err1 := filepath.Abs(baseDir)
	absTarget, err2 := filepath.Abs(targetPath)
	if err1 != nil || err2 != nil {
		return false
	}
	rel, err := filepath.Rel(absBase, absTarget)
	if err != nil {
		return false
	}
	if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return false
	}
	return true
}

// NormalizeTag 剥离可选 onlyin- 前缀并统一补齐前导 v
func NormalizeTag(v string) string {
	s := strings.TrimSpace(v)
	if len(s) >= len("onlyin-") && strings.EqualFold(s[:len("onlyin-")], "onlyin-") {
		s = strings.TrimSpace(s[len("onlyin-"):])
	}
	if s == "" {
		return "v0.0.0"
	}
	if !strings.HasPrefix(s, "v") && !strings.HasPrefix(s, "V") {
		return "v" + s
	}
	return "v" + s[1:]
}

// CompareSemVer 比较两个语义化版本号（a < b 返回 -1，a == b 返回 0，a > b 返回 1）
// 正式版高于同主次补丁号的预发布版（例如 v1.2.0 > v1.2.0-rc.1）
func CompareSemVer(a, b string) int {
	ma, mia, pa, preA := parseSemVer(a)
	mb, mib, pb, preB := parseSemVer(b)
	if ma != mb {
		if ma < mb {
			return -1
		}
		return 1
	}
	if mia != mib {
		if mia < mib {
			return -1
		}
		return 1
	}
	if pa != pb {
		if pa < pb {
			return -1
		}
		return 1
	}
	if preA == preB {
		return 0
	}
	if preA == "" && preB != "" {
		return 1
	}
	if preA != "" && preB == "" {
		return -1
	}
	return comparePrerelease(preA, preB)
}

func comparePrerelease(a, b string) int {
	partsA := strings.Split(a, ".")
	partsB := strings.Split(b, ".")
	n := len(partsA)
	if len(partsB) < n {
		n = len(partsB)
	}
	for i := 0; i < n; i++ {
		pa, pb := partsA[i], partsB[i]
		if pa == pb {
			continue
		}
		numA := isNumericIdent(pa)
		numB := isNumericIdent(pb)
		if numA && numB {
			if cmp := compareNumericIdent(pa, pb); cmp != 0 {
				return cmp
			}
			continue
		}
		if numA != numB {
			// SemVer 2.0.0 §11.4.3：纯数字预发布段优先级低于含字母的非数字段
			if numA {
				return -1
			}
			return 1
		}
		if pa < pb {
			return -1
		}
		return 1
	}
	if len(partsA) < len(partsB) {
		return -1
	}
	if len(partsA) > len(partsB) {
		return 1
	}
	return 0
}

func isNumericIdent(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func compareNumericIdent(a, b string) int {
	na := strings.TrimLeft(a, "0")
	nb := strings.TrimLeft(b, "0")
	if len(na) != len(nb) {
		if len(na) < len(nb) {
			return -1
		}
		return 1
	}
	if na < nb {
		return -1
	}
	if na > nb {
		return 1
	}
	return 0
}

func parseSemVer(raw string) (major, minor, patch int, prerelease string) {
	s := strings.TrimSpace(raw)
	if len(s) >= len("onlyin-") && strings.EqualFold(s[:len("onlyin-")], "onlyin-") {
		s = strings.TrimSpace(s[len("onlyin-"):])
	}
	s = strings.TrimPrefix(strings.TrimPrefix(s, "v"), "V")
	if idx := strings.IndexByte(s, '+'); idx >= 0 {
		s = s[:idx]
	}
	if idx := strings.IndexByte(s, '-'); idx >= 0 {
		prerelease = s[idx+1:]
		s = s[:idx]
	}
	parts := strings.Split(s, ".")
	if len(parts) > 0 {
		major, _ = strconv.Atoi(parts[0])
	}
	if len(parts) > 1 {
		minor, _ = strconv.Atoi(parts[1])
	}
	if len(parts) > 2 {
		patch, _ = strconv.Atoi(parts[2])
	}
	return
}
