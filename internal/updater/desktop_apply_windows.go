//go:build windows && !lite

package updater

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

func applyDesktopPackage(pkgPath string, rt RuntimeInfo, dataDir string) (restarting bool, err error) {
	lower := strings.ToLower(pkgPath)
	if strings.HasSuffix(lower, ".zip") && rt.DesktopPortable {
		rawBytes, rErr := os.ReadFile(pkgPath)
		if rErr != nil {
			return false, fmt.Errorf("读取更新压缩包失败: %w", rErr)
		}
		expectedBin := "MailLite.exe"
		if strings.EqualFold(rt.Edition, "lite") {
			expectedBin = "MailLite-OnlyIn.exe"
		}
		binBytes, exErr := extractVerifiedBinary(rawBytes, filepath.Base(pkgPath), expectedBin)
		if exErr != nil {
			return false, exErr
		}
		exePath, eErr := os.Executable()
		if eErr != nil {
			return false, eErr
		}
		if resolved, rErr := filepath.EvalSymlinks(exePath); rErr == nil && resolved != "" {
			exePath = resolved
		}
		if err := atomicReplaceExecutable(exePath, binBytes); err != nil {
			return false, err
		}
		// 拉起脱离父进程的延迟重启助手：等待当前 PID 退出后启动新替换的便携版可执行文件
		relaunchPS := fmt.Sprintf(
			"for($i=0;$i -lt 100;$i++){ if(-not (Get-Process -Id %d -ErrorAction SilentlyContinue)){ break }; Start-Sleep -Milliseconds 150 }; Start-Process -FilePath $env:MAILLITE_RELAUNCH_EXE",
			os.Getpid(),
		)
		cmd := exec.Command("powershell.exe", "-NoProfile", "-WindowStyle", "Hidden", "-Command", relaunchPS)
		cmd.Env = append(os.Environ(), "MAILLITE_RELAUNCH_EXE="+exePath)
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x08000000} // CREATE_NO_WINDOW
		if err := cmd.Start(); err != nil {
			return false, fmt.Errorf("启动新版便携客户端重启助手失败: %w", err)
		}
		if dataDir != "" {
			ClearStagedUpdate(dataDir)
		}
		_ = os.Remove(pkgPath)
		return true, nil
	}

	// Windows NSIS 官方安装程序：严格校验后缀为 .exe 且位于 updates/ 子树内再执行
	if !strings.HasSuffix(lower, ".exe") {
		return false, errors.New("安全策略拒绝执行非 .exe 安装程序")
	}
	if baseDir := StagedUpdateDir(dataDir); baseDir != "" {
		realBase, err1 := filepath.EvalSymlinks(baseDir)
		realPkg, err2 := filepath.EvalSymlinks(pkgPath)
		if err1 != nil || err2 != nil || !isPathWithinDir(realBase, realPkg) {
			return false, errors.New("安全策略拒绝执行更新暂存目录之外的安装程序")
		}
		pkgPath = realPkg
	}
	cmd := exec.Command(pkgPath)
	if err := cmd.Start(); err != nil {
		return false, fmt.Errorf("启动安装向导失败: %w", err)
	}
	if dataDir != "" {
		ClearStagedUpdate(dataDir)
	}
	return true, nil
}
