//go:build windows

package updater

import (
	"os"
	"os/exec"
	"strings"
)

func isDirWritable(dir string) bool {
	lower := strings.ToLower(dir)
	if strings.Contains(lower, `\program files`) || strings.Contains(lower, `\windows\`) {
		f, err := os.CreateTemp(dir, ".maillite-perm-*")
		if err != nil {
			return false
		}
		name := f.Name()
		_ = f.Close()
		_ = os.Remove(name)
		return true
	}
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

// ExecReplaceProcess Windows 不支持 POSIX execve 原位替换，改为拉起新进程后当前进程退出
func ExecReplaceProcess(exePath string, args []string, env []string) error {
	var passArgs []string
	if len(args) > 1 {
		passArgs = args[1:]
	}
	cmd := exec.Command(exePath, passArgs...)
	cmd.Env = env
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	os.Exit(0)
	return nil
}

func SpawnDetachedHelper(_ string, _ []string) error {
	return nil
}

func ensureExecutableMode(_ string) error {
	return nil
}
