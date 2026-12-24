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
	"unsafe"

	"golang.org/x/sys/windows"
)

func resolveWindowsPowerShellPath() string {
	if sysRoot := strings.TrimSpace(os.Getenv("SystemRoot")); sysRoot != "" {
		cand := filepath.Join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
		if _, err := os.Stat(cand); err == nil {
			return cand
		}
	}
	return "powershell.exe"
}

// startDetachedWindowsCommand 以完全脱离当前进程组与父 Job 的方式拉起更新助手，
// 防止旧进程退出（或被父 Job 回收）连带杀死更新助手或安装程序。
func startDetachedWindowsCommand(cmd *exec.Cmd, hideWindow bool) error {
	flags := uint32(windows.CREATE_NEW_PROCESS_GROUP | windows.DETACHED_PROCESS | windows.CREATE_BREAKAWAY_FROM_JOB)
	if hideWindow {
		flags |= windows.CREATE_NO_WINDOW
	}

	// 仅在当前进程处于允许 breakaway 或带 KILL_ON_JOB_CLOSE 限制的 Job 中时保留 CREATE_BREAKAWAY_FROM_JOB，
	// 避免在禁止 breakaway 的普通 Job 下 CreateProcess 直接返回 ERROR_ACCESS_DENIED。
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	err := windows.QueryInformationJobObject(
		0,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
		nil,
	)
	const breakawayRelevant = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
		windows.JOB_OBJECT_LIMIT_BREAKAWAY_OK |
		windows.JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK
	if err == nil && info.BasicLimitInformation.LimitFlags&breakawayRelevant == 0 {
		flags &^= windows.CREATE_BREAKAWAY_FROM_JOB
	}

	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: flags,
		HideWindow:    hideWindow,
	}
	if err := cmd.Start(); err != nil {
		// 若外层嵌套 Job 拒绝 breakaway（ERROR_ACCESS_DENIED），去掉该标志重试一次
		if flags&windows.CREATE_BREAKAWAY_FROM_JOB != 0 && errors.Is(err, syscall.ERROR_ACCESS_DENIED) {
			cmd.SysProcAttr.CreationFlags &^= windows.CREATE_BREAKAWAY_FROM_JOB
			if retryErr := cmd.Start(); retryErr != nil {
				return retryErr
			}
		} else {
			return err
		}
	}
	if cmd.Process != nil {
		_ = cmd.Process.Release()
	}
	return nil
}

func startWindowsPowerShellPlan(plan windowsUpdateLaunchPlan) error {
	psExe := resolveWindowsPowerShellPath()
	cmd := exec.Command(
		psExe,
		"-NoProfile",
		"-NonInteractive",
		"-ExecutionPolicy", "Bypass",
		"-WindowStyle", "Hidden",
		"-Command", plan.Script,
	)
	cmd.Env = append(os.Environ(), plan.EnvOverrides...)
	return startDetachedWindowsCommand(cmd, true)
}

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
		plan := buildWindowsPortableRelaunchPlan(os.Getpid(), exePath)
		if err := startWindowsPowerShellPlan(plan); err != nil {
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

	exePath, _ := os.Executable()
	if resolved, rErr := filepath.EvalSymlinks(exePath); rErr == nil && resolved != "" {
		exePath = resolved
	}
	installDirWritable := exePath != "" && isDirWritable(filepath.Dir(exePath))
	plan := buildWindowsInstallerLaunchPlan(os.Getpid(), pkgPath, exePath, installDirWritable)
	if err := startWindowsPowerShellPlan(plan); err != nil {
		// 极简系统缺少 PowerShell 时，降级为脱离父进程的直接拉起安装向导
		fallbackCmd := exec.Command(pkgPath)
		if fbErr := startDetachedWindowsCommand(fallbackCmd, false); fbErr != nil {
			return false, fmt.Errorf("启动安装向导失败: %w", fbErr)
		}
	}
	if dataDir != "" {
		ClearStagedUpdate(dataDir)
	}
	return true, nil
}
