//go:build !darwin && !windows

package mail

// readOSProxy 在非 macOS / Windows 平台上不读取桌面注册表，由 ReadSystemProxy 统一回退到标准环境变量。
func readOSProxy() string {
	return ""
}
