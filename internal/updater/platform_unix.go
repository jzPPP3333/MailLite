//go:build !windows

package updater

import (
	"os"
	"os/exec"
	"syscall"
)

func isDirWritable(dir string) bool {
	// W_OK = 0x2: 仅通过内核系统调用判断当前进程对目标目录是否具备写权限，零磁盘写入副作用
	return syscall.Access(dir, 0x2) == nil
}

// ExecReplaceProcess 在 Unix 系统下关闭监听句柄与数据库后原位热替换为新版本可执行文件（保持相同 PID 与启动参数）
func ExecReplaceProcess(exePath string, args []string, env []string) error {
	return syscall.Exec(exePath, args, env)
}

// SpawnDetachedHelper Windows 专用的延迟替换辅助，Unix 下无需使用
func SpawnDetachedHelper(_ string, _ []string) error {
	return nil
}

func ensureExecutableMode(path string) error {
	return os.Chmod(path, 0o755)
}

var _ = exec.Command
