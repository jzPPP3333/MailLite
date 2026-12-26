//go:build windows && !lite

package updater

import (
	"errors"
	"fmt"
	"io"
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
// 注意：严禁同时传入 DETACHED_PROCESS 与 CREATE_NO_WINDOW（两者在 Win32 CreateProcessW 语义互斥）。
func startDetachedWindowsCommand(cmd *exec.Cmd, hideWindow bool) error {
	flags := uint32(windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_BREAKAWAY_FROM_JOB)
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

	// 切断标准句柄继承，杜绝后台无窗口子进程因管道缓冲满或无效句柄发生阻塞。
	cmd.Stdin = nil
	cmd.Stdout = nil
	cmd.Stderr = nil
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

func copyFileAtomic(srcPath, destDir, destName string) (string, error) {
	src, err := os.Open(srcPath)
	if err != nil {
		return "", err
	}
	defer src.Close()

	if err := os.MkdirAll(destDir, 0o700); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(destDir, ".updater-copy-*.tmp")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	cleanup := func() { _ = os.Remove(tmpPath) }

	if _, err := io.Copy(tmp, src); err != nil {
		_ = tmp.Close()
		cleanup()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return "", err
	}

	destPath := filepath.Join(destDir, destName)
	if !isPathWithinDir(destDir, destPath) {
		cleanup()
		return "", errors.New("安全策略拒绝越界的更新助手路径")
	}
	if lst, lErr := os.Lstat(destPath); lErr == nil {
		if lst.Mode()&os.ModeSymlink != 0 || lst.IsDir() {
			cleanup()
			return "", errors.New("安全策略拒绝覆盖非普通文件更新助手")
		}
		_ = os.Remove(destPath)
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		// 若旧副本仍被短暂占用，改用带 PID 的独立文件名落在同一 updates 目录内
		altName := fmt.Sprintf("%s-%d.exe", windowsUpdateHelperExePrefix, os.Getpid())
		altPath := filepath.Join(destDir, altName)
		if !isPathWithinDir(destDir, altPath) {
			cleanup()
			return "", err
		}
		if altErr := os.Rename(tmpPath, altPath); altErr != nil {
			cleanup()
			return "", err
		}
		return altPath, nil
	}
	return destPath, nil
}

// startNativeWindowsUpdateHelper 复制当前已受信任的桌面端可执行文件到 updates/maillite-updater.exe，
// 并以纯原生 Win32 GUI 脱离方式执行 --apply-windows-update：
//   - 零 PowerShell / cmd.exe 依赖，彻底消除杀软/Defender ASR 对隐藏 PowerShell 命令行拦截；
//   - 进程名为 maillite-updater.exe，不会被 NSIS taskkill /F /IM MailLite.exe 误杀；
//   - 位于 updates/ 目录，不持有安装目录 MailLite.exe 文件锁。
func startNativeWindowsUpdateHelper(currentExePath, dataDir, fallbackPkgPath string, cfg windowsUpdateHelperConfig) error {
	if strings.TrimSpace(currentExePath) == "" {
		return errors.New("缺少当前可执行文件路径")
	}
	updatesDir := StagedUpdateDir(dataDir)
	if updatesDir == "" && strings.TrimSpace(fallbackPkgPath) != "" {
		updatesDir = filepath.Dir(fallbackPkgPath)
	}
	if updatesDir == "" {
		return errors.New("缺少更新助手工作目录")
	}
	helperExe, err := copyFileAtomic(currentExePath, updatesDir, windowsUpdateHelperExeName)
	if err != nil {
		return err
	}
	cmd := exec.Command(helperExe, WindowsUpdateHelperFlag)
	cmd.Env = append(os.Environ(), cfg.EnvOverrides()...)
	if err := startDetachedWindowsCommand(cmd, false); err != nil {
		_ = os.Remove(helperExe)
		return err
	}
	return nil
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
		// 必须在替换 exePath 之前或从原/新二进制复制原生助手：先复制新二进制前的当前 exe 作为独立助手，再原子替换 exePath
		helperCfg := buildWindowsPortableHelperConfig(os.Getpid(), pkgPath, exePath, dataDir)
		updatesDir := StagedUpdateDir(dataDir)
		if updatesDir == "" {
			updatesDir = filepath.Dir(pkgPath)
		}
		var stagedHelperExe string
		if updatesDir != "" {
			stagedHelperExe, _ = copyFileAtomic(exePath, updatesDir, windowsUpdateHelperExeName)
		}
		if err := atomicReplaceExecutable(exePath, binBytes); err != nil {
			if stagedHelperExe != "" {
				_ = os.Remove(stagedHelperExe)
			}
			return false, err
		}
		if stagedHelperExe != "" {
			cmd := exec.Command(stagedHelperExe, WindowsUpdateHelperFlag)
			cmd.Env = append(os.Environ(), helperCfg.EnvOverrides()...)
			if hErr := startDetachedWindowsCommand(cmd, false); hErr == nil {
				return true, nil
			}
			_ = os.Remove(stagedHelperExe)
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
	helperCfg := buildWindowsInstallerHelperConfig(os.Getpid(), pkgPath, exePath, dataDir, installDirWritable)
	if err := startNativeWindowsUpdateHelper(exePath, dataDir, pkgPath, helperCfg); err == nil {
		// 原生助手接管后将在安装完成或回退向导时清理 staged.json，避免中途异常丢失续装机会
		return true, nil
	}

	// 兜底 1：回退修复后的 PowerShell 静默/向导脚本
	plan := buildWindowsInstallerLaunchPlan(os.Getpid(), pkgPath, exePath, installDirWritable)
	if err := startWindowsPowerShellPlan(plan); err != nil {
		// 兜底 2：直接通过 ShellExecuteW 弹出交互式 NSIS 安装向导（天然支持 UAC 提权）
		if seErr := shellExecuteOpen(pkgPath); seErr != nil {
			fallbackCmd := exec.Command(pkgPath)
			if fbErr := startDetachedWindowsCommand(fallbackCmd, false); fbErr != nil {
				return false, fmt.Errorf("启动安装向导失败: %w", fbErr)
			}
		}
	}
	if dataDir != "" {
		ClearStagedUpdate(dataDir)
	}
	return true, nil
}
