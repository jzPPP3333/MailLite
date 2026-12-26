//go:build !lite

package updater

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestBuildWindowsInstallerLaunchPlanWritableSilentAndFallback(t *testing.T) {
	setupPath := `C:\Users\张三\.mailbox-hub\updates\v1.3.20\MailLite-Full-v1.3.20-windows-x64-setup.exe`
	exePath := `C:\Users\张三\AppData\Local\Programs\Mail Lite\MailLite.exe`

	plan := buildWindowsInstallerLaunchPlan(4242, setupPath, exePath, true)
	if !plan.SilentSetup {
		t.Fatal("可写安装目录应启用 NSIS 静默原位升级模式")
	}
	// 所有路径必须通过环境变量传入，严禁拼接进脚本正文防注入与中文/空格转义损坏
	if strings.Contains(plan.Script, "张三") || strings.Contains(plan.Script, "Mail Lite") {
		t.Fatalf("脚本正文不得直接插值路径: %s", plan.Script)
	}
	if !strings.Contains(plan.Script, "$p=4242;") {
		t.Fatalf("脚本应等待旧 PID 4242 退出: %s", plan.Script)
	}
	if !strings.Contains(plan.Script, "'/S /D=' + $instDir") {
		t.Fatalf("脚本应按 NSIS 规范传递无引号 /S /D= 末尾参数: %s", plan.Script)
	}
	if !strings.Contains(plan.Script, "$null=$proc.Handle; $proc.WaitForExit()") {
		t.Fatalf("PowerShell 兜底脚本必须先缓存 Handle 再 WaitForExit 避免 PowerShell 5.1 ExitCode 为 null: %s", plan.Script)
	}
	if !strings.Contains(plan.Script, "Start-Process -FilePath $setup") {
		t.Fatalf("静默安装失败时应保留交互式向导回退: %s", plan.Script)
	}

	wantSetupEnv := "MAILLITE_SETUP_EXE=" + setupPath
	wantDirEnv := `MAILLITE_INSTALL_DIR=C:\Users\张三\AppData\Local\Programs\Mail Lite`
	wantExeEnv := "MAILLITE_RELAUNCH_EXE=" + exePath
	for _, want := range []string{wantSetupEnv, wantDirEnv, wantExeEnv} {
		if !slices.Contains(plan.EnvOverrides, want) {
			t.Fatalf("环境变量缺少 %q，实际=%v", want, plan.EnvOverrides)
		}
	}
}

func TestBuildWindowsInstallerLaunchPlanReadOnlyOrUnsafePathFallsBackInteractive(t *testing.T) {
	setupPath := `C:\Users\demo\.mailbox-hub\updates\v1.3.20\MailLite-Full-v1.3.20-windows-x64-setup.exe`

	roPlan := buildWindowsInstallerLaunchPlan(999, setupPath, `C:\Program Files\MailLite\MailLite.exe`, false)
	if roPlan.SilentSetup {
		t.Fatal("只读目录不应启用静默模式，应回退交互式向导")
	}
	for _, kv := range roPlan.EnvOverrides {
		if strings.HasPrefix(kv, "MAILLITE_INSTALL_DIR=") {
			t.Fatalf("只读目录不应注入 MAILLITE_INSTALL_DIR: %v", roPlan.EnvOverrides)
		}
	}

	rootPlan := buildWindowsInstallerLaunchPlan(999, setupPath, `C:\MailLite.exe`, true)
	if rootPlan.SilentSetup {
		t.Fatal("盘符根目录不应作为 /D= 静默安装目标")
	}

	badQuotePlan := buildWindowsInstallerLaunchPlan(999, setupPath, `C:\Bad"Dir\MailLite.exe`, true)
	if badQuotePlan.SilentSetup {
		t.Fatal("含双引号的异常路径不应进入静默参数")
	}
}

func TestBuildWindowsPortableRelaunchPlanWaitsAndAbortsIfParentStuck(t *testing.T) {
	exePath := `D:\绿色工具\Mail Lite\MailLite.exe`
	plan := buildWindowsPortableRelaunchPlan(7788, exePath)
	if !strings.Contains(plan.Script, "$p=7788;") {
		t.Fatalf("便携版重启脚本应绑定父 PID 7788: %s", plan.Script)
	}
	if !strings.Contains(plan.Script, "if(Get-Process -Id $p -ErrorAction SilentlyContinue){ exit 1 }") {
		t.Fatalf("父进程超时未退出时便携版助手应中止重启避免撞 SingleInstance: %s", plan.Script)
	}
	if strings.Contains(plan.Script, "绿色工具") {
		t.Fatalf("便携版脚本不得直接插值路径: %s", plan.Script)
	}
	if !slices.Contains(plan.EnvOverrides, "MAILLITE_RELAUNCH_EXE="+exePath) {
		t.Fatalf("便携版环境变量异常: %v", plan.EnvOverrides)
	}
}

func TestBuildAndParseWindowsNativeHelperConfigRoundTrip(t *testing.T) {
	setupPath := `C:\Users\张三\.mailbox-hub\updates\v1.3.20\MailLite-Full-v1.3.20-windows-x64-setup.exe`
	exePath := `C:\Users\张三\AppData\Local\Programs\Mail Lite\MailLite.exe`
	dataDir := `C:\Users\张三\.mailbox-hub`

	cfg := buildWindowsInstallerHelperConfig(5150, setupPath, exePath, dataDir, true)
	if !cfg.SilentSetup {
		t.Fatal("可写目录应启用原生静默 NSIS 升级")
	}
	if cfg.InstallDir != `C:\Users\张三\AppData\Local\Programs\Mail Lite` {
		t.Fatalf("InstallDir 解析异常: %q", cfg.InstallDir)
	}

	envMap := make(map[string]string)
	for _, kv := range cfg.EnvOverrides() {
		k, v, ok := strings.Cut(kv, "=")
		if !ok {
			t.Fatalf("环境变量格式异常: %q", kv)
		}
		envMap[k] = v
	}
	parsed, err := parseWindowsUpdateHelperConfig(func(k string) string { return envMap[k] })
	if err != nil {
		t.Fatalf("反序列化原生更新助手配置失败: %v", err)
	}
	if parsed.Mode != windowsUpdateModeInstaller || parsed.ParentPID != 5150 || !parsed.SilentSetup {
		t.Fatalf("反序列化结果不匹配: %+v", parsed)
	}
	if parsed.SetupExe != setupPath || parsed.InstallDir != cfg.InstallDir || parsed.RelaunchExe != exePath || parsed.DataDir != dataDir {
		t.Fatalf("反序列化路径字段不匹配: %+v", parsed)
	}

	cmdLine, ok := buildWindowsNSISSilentCmdLine(parsed.SetupExe, parsed.InstallDir)
	if !ok {
		t.Fatal("应成功构造合法 NSIS 静默命令行")
	}
	wantCmdLine := `"` + setupPath + `" /S /D=C:\Users\张三\AppData\Local\Programs\Mail Lite`
	if cmdLine != wantCmdLine {
		t.Fatalf("NSIS 命令行不匹配:\ngot:  %s\nwant: %s", cmdLine, wantCmdLine)
	}

	if _, bad := buildWindowsNSISSilentCmdLine(`C:\bad"setup.exe`, parsed.InstallDir); bad {
		t.Fatal("含双引号的 setup 路径必须被拒绝")
	}
	if _, bad := buildWindowsNSISSilentCmdLine(setupPath, `C:`); bad {
		t.Fatal("纯盘符安装目录必须被拒绝")
	}
}

func TestBuildAndParseWindowsPortableHelperConfigAndFlag(t *testing.T) {
	if !hasWindowsUpdateHelperFlag([]string{"--apply-windows-update"}) {
		t.Fatal("应识别 --apply-windows-update 参数")
	}
	if hasWindowsUpdateHelperFlag([]string{"--hidden", "--port=18888"}) {
		t.Fatal("普通启动参数不应误触发更新助手模式")
	}

	cfg := buildWindowsPortableHelperConfig(8080, `D:\MailLite\updates\v1.3.20\pkg.zip`, `D:\MailLite\MailLite.exe`, `D:\MailLite\data`)
	envMap := make(map[string]string)
	for _, kv := range cfg.EnvOverrides() {
		k, v, _ := strings.Cut(kv, "=")
		envMap[k] = v
	}
	parsed, err := parseWindowsUpdateHelperConfig(func(k string) string { return envMap[k] })
	if err != nil {
		t.Fatalf("解析便携版配置失败: %v", err)
	}
	if parsed.Mode != windowsUpdateModePortable || parsed.ParentPID != 8080 || parsed.RelaunchExe != `D:\MailLite\MailLite.exe` {
		t.Fatalf("便携版配置异常: %+v", parsed)
	}
}

func TestCleanupWindowsUpdateHelpersOnlyRemovesHelperCopies(t *testing.T) {
	dataDir := t.TempDir()
	updatesDir := filepath.Join(dataDir, "updates")
	if err := os.MkdirAll(updatesDir, 0o700); err != nil {
		t.Fatal(err)
	}
	helper1 := filepath.Join(updatesDir, "maillite-updater.exe")
	helper2 := filepath.Join(updatesDir, "maillite-updater-1234.exe")
	keepSetup := filepath.Join(updatesDir, "MailLite-Full-v1.3.20-windows-x64-setup.exe")
	keepManifest := filepath.Join(updatesDir, "staged.json")
	outside := filepath.Join(dataDir, "maillite-updater.exe")

	for _, p := range []string{helper1, helper2, keepSetup, keepManifest, outside} {
		if err := os.WriteFile(p, []byte("test"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	CleanupWindowsUpdateHelpers(dataDir)

	for _, removed := range []string{helper1, helper2} {
		if _, err := os.Stat(removed); !os.IsNotExist(err) {
			t.Fatalf("应已清理临时更新助手 %s", removed)
		}
	}
	for _, kept := range []string{keepSetup, keepManifest, outside} {
		if _, err := os.Stat(kept); err != nil {
			t.Fatalf("不应误删无关文件 %s: %v", kept, err)
		}
	}
}
