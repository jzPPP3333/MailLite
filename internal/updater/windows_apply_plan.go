//go:build !lite

package updater

import (
	"fmt"
	"path/filepath"
	"strings"
)

type windowsUpdateLaunchPlan struct {
	Script       string
	EnvOverrides []string
	SilentSetup  bool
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

// buildWindowsPortableRelaunchPlan 生成 Windows 便携版脱离重启脚本（所有路径通过环境变量传入，零插值注入）。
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

// buildWindowsInstallerLaunchPlan 生成 Windows NSIS 安装包脱离升级脚本：
// 1. 等待当前旧进程完全退出并释放窗口/文件锁/SingleInstance 互斥量；
// 2. 若安装目录可写，优先以 NSIS 静默模式 (/S /D=<dir>) 原位升级并在成功后清理安装包、自动重启新版；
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
		"$p=%d; for($i=0;$i -lt 150;$i++){ if(-not (Get-Process -Id $p -ErrorAction SilentlyContinue)){ break }; Start-Sleep -Milliseconds 100 }; Start-Sleep -Milliseconds 250; $setup=$env:MAILLITE_SETUP_EXE; $instDir=$env:MAILLITE_INSTALL_DIR; $relaunch=$env:MAILLITE_RELAUNCH_EXE; if(-not $setup -or -not (Test-Path -LiteralPath $setup)){ exit 1 }; if($instDir -and $relaunch){ $proc=Start-Process -FilePath $setup -ArgumentList ('/S /D=' + $instDir) -PassThru -Wait; if($proc -and $proc.ExitCode -eq 0 -and (Test-Path -LiteralPath $relaunch)){ Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue; Start-Process -FilePath $relaunch; exit 0 } }; Start-Process -FilePath $setup",
		parentPID,
	)
	return windowsUpdateLaunchPlan{
		Script:       script,
		EnvOverrides: env,
		SilentSetup:  silent,
	}
}
