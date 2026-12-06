//go:build !darwin

package crypto

import "errors"

func loadFromOSKeychain() ([]byte, error) {
	return nil, errors.New("当前系统不支持 macOS Keychain")
}

func saveToOSKeychain(_ []byte) error {
	return errors.New("当前系统不支持 macOS Keychain")
}
