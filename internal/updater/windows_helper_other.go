//go:build !windows || lite

package updater

// MaybeRunWindowsUpdateHelper 在非 Windows 平台与 Lite 模式下始终为空操作。
func MaybeRunWindowsUpdateHelper(_ []string) bool {
	return false
}
