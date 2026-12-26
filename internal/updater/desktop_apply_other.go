//go:build !darwin && !windows && !lite

package updater

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

func applyDesktopPackage(pkgPath string, rt RuntimeInfo, dataDir string) (restarting bool, err error) {
	if strings.HasSuffix(strings.ToLower(pkgPath), ".tar.gz") && rt.DesktopPortable {
		rawBytes, rErr := os.ReadFile(pkgPath)
		if rErr != nil {
			return false, fmt.Errorf("读取更新压缩包失败: %w", rErr)
		}
		expectedBin := "maillite-desktop"
		if strings.EqualFold(rt.Edition, "lite") {
			expectedBin = "maillite-onlyin-desktop"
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

		// 拉起脱离会话的重启助手：等待当前 PID 退出后启动新二进制，避免撞击 SingleInstance
		relaunchScript := `
pid="$1"
exe="$2"
i=0
while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 150 ]; do
  sleep 0.1
  i=$((i + 1))
done
if kill -0 "$pid" 2>/dev/null; then
  exit 1
fi
sleep 0.2
exec "$exe" </dev/null >/dev/null 2>&1
`
		cmd := exec.Command("/bin/sh", "-c", relaunchScript, "maillite-relaunch", strconv.Itoa(os.Getpid()), exePath)
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := cmd.Start(); err != nil {
			return false, fmt.Errorf("启动新版便携客户端重启助手失败: %w", err)
		}
		if dataDir != "" {
			ClearStagedUpdate(dataDir)
		}
		_ = os.Remove(pkgPath)
		return true, nil
	}
	return false, fmt.Errorf("已将验签通过的安装包保存至 %q，请在终端执行 sudo apt install %q 完成安装", pkgPath, pkgPath)
}
