//go:build !darwin

package crypto

import "errors"

func loadFromOSKeychain(_ string) ([]byte, error) {
	return nil, errors.New("当前系统不支持 macOS Keychain")
}

func saveToOSKeychain(_ string, _ []byte) error {
	return errors.New("当前系统不支持 macOS Keychain")
}
