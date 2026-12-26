//go:build !lite

package updater

import (
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	// WindowsUpdateHelperFlag 标识桌面端以脱离式原生自更新助手模式运行（先于 SingleInstance 与 Wails 初始化）
	WindowsUpdateHelperFlag = "--apply-windows-update"

	windowsUpdateHelperExePrefix = "maillite-updater"
	windowsUpdateHelperExeName   = "maillite-updater.exe"
	windowsUpdateLogName         = "last-update.log"

	windowsUpdateModeInstaller = "installer"
	windowsUpdateModePortable  = "portable"
)

type windowsUpdateLaunchPlan struct {
	Script       string
	EnvOverrides []string
	SilentSetup  bool
}

type windowsUpdateHelperConfig struct {
	Mode        string
	ParentPID   int
	SetupExe    string
	InstallDir  string
	RelaunchExe string
	DataDir     string
	LogPath     string
	SilentSetup bool
}

func hasWindowsUpdateHelperFlag(args []string) bool {
	for _, a := range args {
		if strings.TrimSpace(a) == WindowsUpdateHelperFlag {
			return true
		}
	}
	return false
}

// sanitizeWindowsNSISInstallDir 校验并规范化传给 NSIS /D= 的目标安装目录。
// NSIS 要求 /D= 位于命令行末尾且不带引号；若目录为空、是盘符根目录或含双引号/换行符，则回退交互式向导模式。
func sanitizeWindowsNSISInstallDir(exePath string) (installDir string, ok bool) {
	cleanedExe := strings.TrimSpace(exePath)
	if cleanedExe == "" {
		return "", false
	}
	// 同时兼容在非 Windows 宿主单测中传入反斜杠 Windows 路径
	dir := cleanedExe
	if idx := strings.LastIndexAny(cleanedExe, `\/`); idx > 0 {
		dir = cleanedExe[:idx]
	} else {
		dir = filepath.Dir(cleanedExe)
	}
	dir = strings.TrimRight(strings.TrimSpace(dir), `\/`)
	if len(dir) <= 2 || strings.ContainsAny(dir, "\"\r\n\x00") {
		return "", false
	}
	// 拒绝纯盘符（如 C:）作为安装根目录
	if len(dir) == 2 && dir[1] == ':' {
		return "", false
	}
	return dir, true
}

// buildWindowsNSISSilentCmdLine 构造严格符合 NSIS 规范的静默原位升级命令行：
// `"<setupExe>" /S /D=<installDir>`（/D= 位于末尾且不带引号，完整保留中文与空格目录）。
func buildWindowsNSISSilentCmdLine(setupExe, installDir string) (string, bool) {
	setup := strings.TrimSpace(setupExe)
	dir := strings.TrimRight(strings.TrimSpace(installDir), `\/`)
	if setup == "" || strings.ContainsAny(setup, "\"\r\n\x00") {
		return "", false
	}
	if len(dir) <= 2 || strings.ContainsAny(dir, "\"\r\n\x00") {
		return "", false
	}
	if len(dir) == 2 && dir[1] == ':' {
		return "", false
	}
	return fmt.Sprintf(`"%s" /S /D=%s`, setup, dir), true
}

func windowsUpdateLogPath(dataDir, fallbackPkgPath string) string {
	if dir := StagedUpdateDir(dataDir); dir != "" {
		return filepath.Join(dir, windowsUpdateLogName)
	}
	pkg := strings.TrimSpace(fallbackPkgPath)
	if pkg == "" {
		return ""
	}
	if idx := strings.LastIndexAny(pkg, `\/`); idx > 0 {
		return pkg[:idx] + string(filepath.Separator) + windowsUpdateLogName
	}
	return ""
}

// buildWindowsInstallerHelperConfig 构造 Windows NSIS 原生 Go 更新助手配置。
func buildWindowsInstallerHelperConfig(parentPID int, setupPkgPath, currentExePath, dataDir string, installDirWritable bool) windowsUpdateHelperConfig {
	cfg := windowsUpdateHelperConfig{
		Mode:        windowsUpdateModeInstaller,
		ParentPID:   parentPID,
		SetupExe:    strings.TrimSpace(setupPkgPath),
		RelaunchExe: strings.TrimSpace(currentExePath),
		DataDir:     strings.TrimSpace(dataDir),
		LogPath:     windowsUpdateLogPath(dataDir, setupPkgPath),
	}
	if installDirWritable {
		if installDir, ok := sanitizeWindowsNSISInstallDir(currentExePath); ok {
			cfg.InstallDir = installDir
			cfg.SilentSetup = true
		}
	}
	return cfg
}

// buildWindowsPortableHelperConfig 构造 Windows 便携版原生 Go 重启助手配置。
func buildWindowsPortableHelperConfig(parentPID int, zipPkgPath, currentExePath, dataDir string) windowsUpdateHelperConfig {
	return windowsUpdateHelperConfig{
		Mode:        windowsUpdateModePortable,
		ParentPID:   parentPID,
		SetupExe:    strings.TrimSpace(zipPkgPath),
		RelaunchExe: strings.TrimSpace(currentExePath),
		DataDir:     strings.TrimSpace(dataDir),
		LogPath:     windowsUpdateLogPath(dataDir, zipPkgPath),
	}
}

// EnvOverrides 将原生更新助手配置编码为环境变量列表，彻底规避命令行路径注入与转义失真。
func (c windowsUpdateHelperConfig) EnvOverrides() []string {
	env := []string{
		"MAILLITE_UPDATE_MODE=" + c.Mode,
		"MAILLITE_UPDATE_PARENT_PID=" + strconv.Itoa(c.ParentPID),
	}
	if c.SetupExe != "" {
		env = append(env, "MAILLITE_SETUP_EXE="+c.SetupExe)
	}
	if c.InstallDir != "" {
		env = append(env, "MAILLITE_INSTALL_DIR="+c.InstallDir)
	}
	if c.RelaunchExe != "" {
		env = append(env, "MAILLITE_RELAUNCH_EXE="+c.RelaunchExe)
	}
	if c.DataDir != "" {
		env = append(env, "MAILLITE_UPDATE_DATA_DIR="+c.DataDir)
	}
	if c.LogPath != "" {
		env = append(env, "MAILLITE_UPDATE_LOG="+c.LogPath)
	}
	return env
}

func parseWindowsUpdateHelperConfig(getenv func(string) string) (windowsUpdateHelperConfig, error) {
	mode := strings.TrimSpace(getenv("MAILLITE_UPDATE_MODE"))
	if mode != windowsUpdateModeInstaller && mode != windowsUpdateModePortable {
		return windowsUpdateHelperConfig{}, fmt.Errorf("无效的更新助手模式: %q", mode)
	}
	pidStr := strings.TrimSpace(getenv("MAILLITE_UPDATE_PARENT_PID"))
	pid, err := strconv.Atoi(pidStr)
	if err != nil || pid <= 0 {
		return windowsUpdateHelperConfig{}, fmt.Errorf("无效的父进程 PID: %q", pidStr)
	}
	cfg := windowsUpdateHelperConfig{
		Mode:        mode,
		ParentPID:   pid,
		SetupExe:    strings.TrimSpace(getenv("MAILLITE_SETUP_EXE")),
		InstallDir:  strings.TrimSpace(getenv("MAILLITE_INSTALL_DIR")),
		RelaunchExe: strings.TrimSpace(getenv("MAILLITE_RELAUNCH_EXE")),
		DataDir:     strings.TrimSpace(getenv("MAILLITE_UPDATE_DATA_DIR")),
		LogPath:     strings.TrimSpace(getenv("MAILLITE_UPDATE_LOG")),
	}
	if mode == windowsUpdateModeInstaller && cfg.SetupExe == "" {
		return windowsUpdateHelperConfig{}, errors.New("安装版更新助手缺少 MAILLITE_SETUP_EXE")
	}
	if mode == windowsUpdateModePortable && cfg.RelaunchExe == "" {
		return windowsUpdateHelperConfig{}, errors.New("便携版更新助手缺少 MAILLITE_RELAUNCH_EXE")
	}
	if cfg.InstallDir != "" {
		if _, ok := buildWindowsNSISSilentCmdLine(cfg.SetupExe, cfg.InstallDir); ok {
			cfg.SilentSetup = true
		} else {
			cfg.InstallDir = ""
		}
	}
	return cfg, nil
}

// buildWindowsPortableRelaunchPlan 生成 Windows 便携版 PowerShell 兜底重启脚本（仅在原生 Go 助手无法创建时使用）。
func buildWindowsPortableRelaunchPlan(parentPID int, exePath string) windowsUpdateLaunchPlan {
	script := fmt.Sprintf(
		"$p=%d; for($i=0;$i -lt 150;$i++){ if(-not (Get-Process -Id $p -ErrorAction SilentlyContinue)){ break }; Start-Sleep -Milliseconds 100 }; if(Get-Process -Id $p -ErrorAction SilentlyContinue){ exit 1 }; Start-Sleep -Milliseconds 200; $exe=$env:MAILLITE_RELAUNCH_EXE; if(-not $exe -or -not (Test-Path -LiteralPath $exe)){ exit 1 }; Remove-Item -LiteralPath ($exe + '.old') -Force -ErrorAction SilentlyContinue; Start-Process -FilePath $exe",
		parentPID,
	)
	return windowsUpdateLaunchPlan{
		Script:       script,
		EnvOverrides: []string{"MAILLITE_RELAUNCH_EXE=" + exePath},
	}
}

// buildWindowsInstallerLaunchPlan 生成 Windows NSIS 安装包 PowerShell 兜底升级脚本（仅在原生 Go 助手无法创建时使用）：
// 1. 等待当前旧进程完全退出并释放窗口/文件锁/SingleInstance 互斥量；
// 2. 若安装目录可写，优先以 NSIS 静默模式 (/S /D=<dir>) 原位升级；显式访问 $proc.Handle 后再 WaitForExit()，
//    规避 Windows PowerShell 5.1 中 Start-Process -PassThru -Wait 导致 $proc.ExitCode 返回 $null 的已知缺陷；
// 3. 若安装目录只读或静默安装失败（退出码非 0），自动回退拉起交互式 NSIS 安装向导。
func buildWindowsInstallerLaunchPlan(parentPID int, setupPkgPath, currentExePath string, installDirWritable bool) windowsUpdateLaunchPlan {
	env := []string{
		"MAILLITE_SETUP_EXE=" + setupPkgPath,
	}
	silent := false
	if installDirWritable {
		if installDir, ok := sanitizeWindowsNSISInstallDir(currentExePath); ok {
			env = append(env,
				"MAILLITE_INSTALL_DIR="+installDir,
				"MAILLITE_RELAUNCH_EXE="+currentExePath,
			)
			silent = true
		}
	}

	script := fmt.Sprintf(
		"$p=%d; for($i=0;$i -lt 150;$i++){ if(-not (Get-Process -Id $p -ErrorAction SilentlyContinue)){ break }; Start-Sleep -Milliseconds 100 }; Start-Sleep -Milliseconds 250; $setup=$env:MAILLITE_SETUP_EXE; $instDir=$env:MAILLITE_INSTALL_DIR; $relaunch=$env:MAILLITE_RELAUNCH_EXE; if(-not $setup -or -not (Test-Path -LiteralPath $setup)){ exit 1 }; if($instDir -and $relaunch){ $proc=Start-Process -FilePath $setup -ArgumentList ('/S /D=' + $instDir) -PassThru; if($proc){ $null=$proc.Handle; $proc.WaitForExit(); if($proc.ExitCode -eq 0 -and (Test-Path -LiteralPath $relaunch)){ Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue; Start-Process -FilePath $relaunch; exit 0 } } }; Start-Process -FilePath $setup",
		parentPID,
	)
	return windowsUpdateLaunchPlan{
		Script:       script,
		EnvOverrides: env,
		SilentSetup:  silent,
	}
}
