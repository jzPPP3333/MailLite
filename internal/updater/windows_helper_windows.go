//go:build windows && !lite

package updater

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"mailbox-hub/internal/obs"
)

var (
	modShell32        = windows.NewLazySystemDLL("shell32.dll")
	procShellExecuteW = modShell32.NewProc("ShellExecuteW")
)

// MaybeRunWindowsUpdateHelper 检测是否以脱离式 Windows 原生更新助手子模式启动。
// 必须在桌面端抢占 Wails SingleInstance 互斥量之前调用，命中后直接执行安装/重启闭环并返回 true。
func MaybeRunWindowsUpdateHelper(args []string) bool {
	if !hasWindowsUpdateHelperFlag(args) {
		return false
	}
	cfg, err := parseWindowsUpdateHelperConfig(os.Getenv)
	if err != nil {
		return true
	}
	_ = runWindowsUpdateHelper(cfg)
	return true
}

func openWindowsHelperLogger(logPath string) (func(string, ...any), func()) {
	p := strings.TrimSpace(logPath)
	if p == "" {
		return func(string, ...any) {}, func() {}
	}
	_ = os.MkdirAll(filepath.Dir(p), 0o700)
	f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return func(string, ...any) {}, func() {}
	}
	logf := func(format string, args ...any) {
		line := fmt.Sprintf("%s %s\r\n", time.Now().Format(time.RFC3339), fmt.Sprintf(format, args...))
		_, _ = f.WriteString(line)
	}
	return logf, func() { _ = f.Close() }
}

// waitForWindowsParentExit 使用 Win32 原生对象等待旧父进程完全退出，超时时兜底强制终止该精确 PID，
// 彻底杜绝旧进程僵死导致文件锁或 SingleInstance 互斥量长期不释放。
func waitForWindowsParentExit(parentPID int, waitTimeout, killWaitTimeout time.Duration, logf func(string, ...any)) {
	if parentPID <= 0 || parentPID == os.Getpid() {
		return
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(parentPID))
	if err != nil {
		logf("parent pid=%d already exited or inaccessible: %v", parentPID, err)
		return
	}
	waitMs := uint32(waitTimeout.Milliseconds())
	event, wErr := windows.WaitForSingleObject(h, waitMs)
	_ = windows.CloseHandle(h)
	if wErr == nil && event == windows.WAIT_OBJECT_0 {
		logf("parent pid=%d exited cleanly", parentPID)
		return
	}

	logf("parent pid=%d still alive after %v (event=%d err=%v), forcing terminate", parentPID, waitTimeout, event, wErr)
	kh, kErr := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, uint32(parentPID))
	if kErr != nil {
		logf("open parent pid=%d for terminate failed: %v", parentPID, kErr)
		return
	}
	defer windows.CloseHandle(kh)
	if tErr := windows.TerminateProcess(kh, 0); tErr != nil {
		logf("terminate parent pid=%d failed: %v", parentPID, tErr)
		return
	}
	_, _ = windows.WaitForSingleObject(kh, uint32(killWaitTimeout.Milliseconds()))
	logf("parent pid=%d force-terminated", parentPID)
}

func shellExecuteOpen(filePath string) error {
	target := strings.TrimSpace(filePath)
	if target == "" {
		return fmt.Errorf("empty target path")
	}
	verbPtr, err := syscall.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	filePtr, err := syscall.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	var dirPtr *uint16
	if dir := filepath.Dir(target); dir != "" && dir != "." {
		if p, dErr := syscall.UTF16PtrFromString(dir); dErr == nil {
			dirPtr = p
		}
	}
	r, _, callErr := procShellExecuteW.Call(
		0,
		uintptr(unsafe.Pointer(verbPtr)),
		uintptr(unsafe.Pointer(filePtr)),
		0,
		uintptr(unsafe.Pointer(dirPtr)),
		uintptr(windows.SW_SHOWNORMAL),
	)
	if r <= 32 {
		if callErr != nil && callErr != syscall.Errno(0) {
			return fmt.Errorf("ShellExecuteW failed (code=%d): %w", r, callErr)
		}
		return fmt.Errorf("ShellExecuteW failed (code=%d)", r)
	}
	return nil
}

func runWindowsSilentNSISInstaller(setupExe, installDir string, timeout time.Duration) error {
	cmdLine, ok := buildWindowsNSISSilentCmdLine(setupExe, installDir)
	if !ok {
		return fmt.Errorf("invalid NSIS silent command line arguments")
	}
	cmd := exec.Command(setupExe)
	cmd.Stdin = nil
	cmd.Stdout = nil
	cmd.Stderr = nil
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CmdLine: cmdLine,
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	obs.Go(nil, "windows_nsis_wait", func() {
		done <- cmd.Wait()
	})
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case err := <-done:
		return err
	case <-timer.C:
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		return fmt.Errorf("NSIS silent installer timed out after %v", timeout)
	}
}

func launchRelaunchedApp(exePath string, logf func(string, ...any)) bool {
	cmd := exec.Command(exePath)
	if err := startDetachedWindowsCommand(cmd, false); err == nil {
		logf("relaunched %s via CreateProcess", exePath)
		return true
	} else {
		logf("CreateProcess relaunch failed: %v, trying ShellExecuteW", err)
	}
	if err := shellExecuteOpen(exePath); err == nil {
		logf("relaunched %s via ShellExecuteW", exePath)
		return true
	} else {
		logf("ShellExecuteW relaunch failed: %v", err)
		return false
	}
}

func runWindowsUpdateHelper(cfg windowsUpdateHelperConfig) int {
	logf, closeLog := openWindowsHelperLogger(cfg.LogPath)
	defer closeLog()

	logf("helper started mode=%s parent_pid=%d silent=%v setup=%q install_dir=%q relaunch=%q",
		cfg.Mode, cfg.ParentPID, cfg.SilentSetup, cfg.SetupExe, cfg.InstallDir, cfg.RelaunchExe)

	waitForWindowsParentExit(cfg.ParentPID, 12*time.Second, 3*time.Second, logf)
	// 等待 Windows 内核彻底回收可执行映像映射与 Wails SingleInstance 互斥量
	time.Sleep(350 * time.Millisecond)

	if cfg.Mode == windowsUpdateModePortable {
		oldPath := cfg.RelaunchExe + ".old"
		for i := 0; i < 10; i++ {
			if err := os.Remove(oldPath); err == nil || os.IsNotExist(err) {
				break
			}
			time.Sleep(150 * time.Millisecond)
		}
		if cfg.DataDir != "" {
			ClearStagedUpdate(cfg.DataDir)
		}
		if cfg.SetupExe != "" {
			_ = os.Remove(cfg.SetupExe)
		}
		if st, err := os.Stat(cfg.RelaunchExe); err != nil || st.IsDir() {
			logf("portable target executable missing: %v", err)
			return 1
		}
		if !launchRelaunchedApp(cfg.RelaunchExe, logf) {
			return 1
		}
		return 0
	}

	// NSIS 安装程序模式
	if !strings.HasSuffix(strings.ToLower(cfg.SetupExe), ".exe") {
		logf("refusing non-exe setup path: %q", cfg.SetupExe)
		return 1
	}
	if st, err := os.Stat(cfg.SetupExe); err != nil || st.IsDir() {
		logf("setup executable not found: %v", err)
		return 1
	}

	if cfg.SilentSetup && cfg.InstallDir != "" && cfg.RelaunchExe != "" {
		logf("running silent NSIS installer into %q", cfg.InstallDir)
		if err := runWindowsSilentNSISInstaller(cfg.SetupExe, cfg.InstallDir, 180*time.Second); err != nil {
			logf("silent NSIS installer failed: %v; falling back to interactive wizard", err)
		} else if st, sErr := os.Stat(cfg.RelaunchExe); sErr == nil && !st.IsDir() {
			logf("silent NSIS installer succeeded")
			if cfg.DataDir != "" {
				ClearStagedUpdate(cfg.DataDir)
			}
			_ = os.Remove(cfg.SetupExe)
			if launchRelaunchedApp(cfg.RelaunchExe, logf) {
				return 0
			}
			logf("failed to relaunch after silent install")
			return 1
		} else {
			logf("silent NSIS exited 0 but target exe missing (%v); falling back to interactive wizard", sErr)
		}
	}

	// 安装目录只读、安全路径校验未过或静默安装失败 -> 通过 ShellExecuteW 弹出交互式 NSIS 安装向导（天然支持 UAC 提权）
	if cfg.DataDir != "" {
		ClearStagedUpdate(cfg.DataDir)
	}
	logf("launching interactive NSIS installer via ShellExecuteW")
	if err := shellExecuteOpen(cfg.SetupExe); err != nil {
		logf("ShellExecuteW interactive fallback failed: %v", err)
		return 1
	}
	return 0
}
