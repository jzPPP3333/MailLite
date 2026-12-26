//go:build windows

package updater

import (
	"os"
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

func isDirWritable(dir string) bool {
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return false
	}
	f, err := os.CreateTemp(dir, ".maillite-perm-*")
	if err != nil {
		return false
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return true
}

// ExecReplaceProcess Windows 不支持 POSIX execve 原位替换，以独立进程组拉起新进程并释放句柄后当前进程退出。
func ExecReplaceProcess(exePath string, args []string, env []string) error {
	var passArgs []string
	if len(args) > 1 {
		passArgs = args[1:]
	}
	cmd := exec.Command(exePath, passArgs...)
	cmd.Env = env
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: windows.CREATE_NEW_PROCESS_GROUP,
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	if cmd.Process != nil {
		_ = cmd.Process.Release()
	}
	os.Exit(0)
	return nil
}

func ensureExecutableMode(_ string) error {
	return nil
}
