//go:build !lite

package updater

import (
	"slices"
	"strings"
	"testing"
)

func TestBuildWindowsInstallerLaunchPlanWritableSilentAndFallback(t *testing.T) {
	setupPath := `C:\Users\张三\.mailbox-hub\updates\v1.3.19\MailLite-Full-v1.3.19-windows-x64-setup.exe`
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
	setupPath := `C:\Users\demo\.mailbox-hub\updates\v1.3.19\MailLite-Full-v1.3.19-windows-x64-setup.exe`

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
