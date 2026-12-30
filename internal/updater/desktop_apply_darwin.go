//go:build darwin

package updater

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// applyDesktopPackage 在 macOS 下使用已通过 SHA-256 校验的 DMG 安排无感替换 .app 并自动拉起新版本
func applyDesktopPackage(dmgPath string, rt RuntimeInfo, dataDir string) (restarting bool, err error) {
	targetApp := strings.TrimSpace(rt.AppBundlePath)
	if targetApp == "" {
		if rawExe, eErr := os.Executable(); eErr == nil {
			if resolved, rErr := filepath.EvalSymlinks(rawExe); rErr == nil && resolved != "" {
				rawExe = resolved
			}
			targetApp = DetectMacAppBundleRoot(rawExe)
		}
	}
	if targetApp == "" || !strings.HasSuffix(strings.ToLower(targetApp), ".app") {
		return false, errors.New("当前进程未在 macOS .app 应用包内运行，请改用「下载正式版」手动安装")
	}
	parentDir := filepath.Dir(targetApp)
	if !isDirWritable(parentDir) {
		return false, fmt.Errorf("应用所在目录 %q 无写入权限，请使用「下载正式版」手动拖入升级", parentDir)
	}

	expectedAppNames := []string{"MailLite.app"}
	expectedExecNames := []string{"MailLite"}
	if strings.EqualFold(rt.Edition, "lite") {
		expectedAppNames = []string{"MailLite OnlyIn.app", "MailLite Lite.app"}
		expectedExecNames = []string{"MailLite-OnlyIn", "MailLite-Lite"}
	}

	// 先预挂载验证 DMG 内确实包含预期 .app 及可执行体，确保失败在退出当前应用前立即暴露
	mountDir, err := os.MkdirTemp("", "maillite-dmg-mount-*")
	if err != nil {
		return false, fmt.Errorf("创建临时挂载目录失败: %w", err)
	}
	attached := false
	defer func() {
		if attached {
			_ = exec.Command("/usr/bin/hdiutil", "detach", mountDir, "-force").Run()
		}
		_ = os.RemoveAll(mountDir)
	}()

	attachCmd := exec.Command("/usr/bin/hdiutil", "attach", "-nobrowse", "-noautoopen", "-readonly", "-mountpoint", mountDir, dmgPath)
	if out, aErr := attachCmd.CombinedOutput(); aErr != nil {
		return false, fmt.Errorf("挂载更新镜像失败: %w (%s)", aErr, strings.TrimSpace(string(out)))
	}
	attached = true

	var srcApp, srcBin string
	for i := range expectedAppNames {
		candApp := filepath.Join(mountDir, expectedAppNames[i])
		candBin := filepath.Join(candApp, "Contents", "MacOS", expectedExecNames[i])
		if st, sErr := os.Lstat(candApp); sErr == nil && st.IsDir() && st.Mode()&os.ModeSymlink == 0 {
			if bs, bErr := os.Stat(candBin); bErr == nil && !bs.IsDir() {
				srcApp = candApp
				srcBin = candBin
				break
			}
		}
	}
	if srcApp == "" || srcBin == "" {
		return false, fmt.Errorf("更新镜像中未找到合法的 %s 或可执行文件 %s", expectedAppNames[0], expectedExecNames[0])
	}

	// 将新版 .app 先复制到目标父目录的隐藏临时包，尽量把慢操作完成在当前进程退出前
	tmpApp := filepath.Join(parentDir, fmt.Sprintf(".%s.upgrade.%d.tmp", filepath.Base(targetApp), os.Getpid()))
	_ = os.RemoveAll(tmpApp)
	copyCmd := exec.Command("/usr/bin/ditto", srcApp, tmpApp)
	if out, cErr := copyCmd.CombinedOutput(); cErr != nil {
		_ = os.RemoveAll(tmpApp)
		return false, fmt.Errorf("解压新版应用包失败: %w (%s)", cErr, strings.TrimSpace(string(out)))
	}

	// 验证新 .app 代码签名与包结构完整性（MailLite 发布包均含标准签名或 ad-hoc 签名），校验失败立即中止并清理
	if out, csErr := exec.Command("/usr/bin/codesign", "--verify", "--deep", "--strict", tmpApp).CombinedOutput(); csErr != nil {
		_ = os.RemoveAll(tmpApp)
		return false, fmt.Errorf("新版应用包代码签名完整性校验失败: %w (%s)", csErr, strings.TrimSpace(string(out)))
	}

	// 移除可能附带的 quarantine 属性
	_ = exec.Command("/usr/bin/xattr", "-dr", "com.apple.quarantine", tmpApp).Run()

	stagedManifest := ""
	if dir := StagedUpdateDir(dataDir); dir != "" {
		stagedManifest = filepath.Join(dir, stagedManifestName)
	}

	// 启动完全脱离当前会话的极简 POSIX 脚本（全部路径以位置参数传入，零字符串插值注入）：
	// $1=parentPID $2=tmpApp $3=targetApp $4=dmgPath $5=stagedManifest
	helperScript := `
pid="$1"
tmp_app="$2"
target_app="$3"
dmg_path="$4"
staged_manifest="$5"

safe_rm_tmp() {
  case "$tmp_app" in
    ?*".tmp") rm -rf -- "$tmp_app" 2>/dev/null || true ;;
  esac
}

i=0
while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 200 ]; do
  sleep 0.1
  i=$((i + 1))
done

# 若旧进程在 20 秒内仍未退出，放弃覆盖以免撞击 SingleInstance 或损坏运行态
if kill -0 "$pid" 2>/dev/null; then
  safe_rm_tmp
  exit 1
fi

parent_dir="$(dirname -- "$target_app")"
base_name="$(basename -- "$target_app")"
trash_dir="${HOME:-/tmp}/.Trash"
trash_dest="${trash_dir}/maillite_prev_${base_name}_$$_$(date +%s)"
local_backup="${parent_dir}/.${base_name}.prev.$$"

moved_old=""
used_local_backup=0
if [ -e "$target_app" ]; then
  mkdir -p -- "$trash_dir" 2>/dev/null || true
  if mv -- "$target_app" "$trash_dest" 2>/dev/null; then
    moved_old="$trash_dest"
  elif mv -- "$target_app" "$local_backup" 2>/dev/null; then
    moved_old="$local_backup"
    used_local_backup=1
  else
    safe_rm_tmp
    exit 1
  fi
fi

if ! mv -- "$tmp_app" "$target_app"; then
  if [ -n "$moved_old" ] && [ -e "$moved_old" ]; then
    mv -- "$moved_old" "$target_app" 2>/dev/null || true
  fi
  safe_rm_tmp
  exit 1
fi

# 若使用同父目录隐藏备份，尝试移入回收站，失败则安全清理隐藏备份
if [ "$used_local_backup" -eq 1 ] && [ -e "$local_backup" ]; then
  if ! mv -- "$local_backup" "$trash_dest" 2>/dev/null; then
    rm -rf -- "$local_backup" 2>/dev/null || true
  fi
fi

[ -n "$staged_manifest" ] && rm -f -- "$staged_manifest" 2>/dev/null || true
[ -n "$dmg_path" ] && rm -f -- "$dmg_path" 2>/dev/null || true
sleep 0.3
/usr/bin/open -- "$target_app" >/dev/null 2>&1 || true
`
	cmd := exec.Command("/bin/sh", "-c", helperScript, "maillite-updater", strconv.Itoa(os.Getpid()), tmpApp, targetApp, dmgPath, stagedManifest)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		_ = os.RemoveAll(tmpApp)
		return false, fmt.Errorf("启动桌面应用替换助手失败: %w", err)
	}
	if dataDir != "" {
		ClearStagedUpdate(dataDir)
	}
	return true, nil
}
