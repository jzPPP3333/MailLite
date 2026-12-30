//go:build !windows

package updater

// MaybeRunWindowsUpdateHelper 在非 Windows 平台始终为空操作。
func MaybeRunWindowsUpdateHelper(_ []string) bool {
	return false
}
