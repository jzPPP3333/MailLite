//go:build windows

package main

import (
	"os"

	"golang.org/x/sys/windows"
)

// terminateProcessHard 在后端已完成 SQLite WAL 刷盘与连接关闭后直接通过内核终止当前进程，
// 彻底绕开 kernel32.ExitProcess 在 WebView2/COM DllMain(DLL_PROCESS_DETACH) 期间可能触发的死锁与「未响应」灰窗。
func terminateProcessHard(code int) {
	if err := windows.TerminateProcess(windows.CurrentProcess(), uint32(code)); err != nil {
		os.Exit(code)
	}
	os.Exit(code)
}

// finishDesktopProcessExit 在 Windows 下 Wails 主消息循环退出且后端安全停机后立即结束进程，
// 避免 main() 返回落入 ExitProcess(0) 与未卸载 WebView2 控制器发生死锁。
func finishDesktopProcessExit(code int) {
	terminateProcessHard(code)
}
