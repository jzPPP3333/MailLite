//go:build darwin

package crypto

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"os/exec"
	"strings"
	"time"
)

const keychainService = "com.local.mailbox-hub"

// loadFromOSKeychain 尝试从 macOS 系统钥匙串按指定 account 标识读取 32 字节主密钥
func loadFromOSKeychain(account string) ([]byte, error) {
	acc := strings.TrimSpace(account)
	if acc == "" {
		acc = legacyKeychainAccount
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "/usr/bin/security", "find-generic-password",
		"-s", keychainService,
		"-a", acc,
		"-w",
	)
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	raw := strings.TrimSpace(out.String())
	key, err := hex.DecodeString(raw)
	if err != nil || len(key) != 32 {
		return nil, errors.New("钥匙串中的主密钥格式无效")
	}
	return key, nil
}

// saveToOSKeychain 将 32 字节主密钥按指定 account 标识存入 macOS 系统钥匙串
func saveToOSKeychain(account string, key []byte) error {
	acc := strings.TrimSpace(account)
	if acc == "" {
		acc = legacyKeychainAccount
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	encoded := hex.EncodeToString(key)
	cmd := exec.CommandContext(ctx, "/usr/bin/security", "add-generic-password",
		"-U",
		"-s", keychainService,
		"-a", acc,
		"-w", encoded,
	)
	return cmd.Run()
}
