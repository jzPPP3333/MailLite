//go:build windows

package mail

import (
	"golang.org/x/sys/windows/registry"
)

const internetSettingsSubKey = `Software\Microsoft\Windows\CurrentVersion\Internet Settings`

// readOSProxy 通过原生 Win32 注册表 API 直接读取当前用户系统代理配置：
// 零外部子进程开销，彻底消除 Windows 桌面端（-H=windowsgui）打开设置或后台重连时拉起 reg.exe 闪现控制台窗口的问题。
func readOSProxy() string {
	return readWindowsProxyFromRegistry(registry.CURRENT_USER, internetSettingsSubKey)
}

func readWindowsProxyFromRegistry(root registry.Key, subKey string) string {
	key, err := registry.OpenKey(root, subKey, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()

	enabled, _, err := key.GetIntegerValue("ProxyEnable")
	if err != nil || enabled == 0 {
		return ""
	}
	server, _, err := key.GetStringValue("ProxyServer")
	if err != nil {
		return ""
	}
	return parseWindowsProxyServer(server)
}
