package crypto

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	// LegacyKeychainAccount 为历史单实例默认主目录 (~/.mailbox-hub) 使用的钥匙串账户名
	LegacyKeychainAccount = "master-key-v1"
	scopedAccountPrefix   = "master-key-v1-"
)

// KeyProvider 抽象平台级主密钥安全存储（如 macOS Keychain、未来 iOS Keychain / Android Keystore 宿主回调），
// 按 account 区分不同 dataDir 作用域，防止测试/便携/自定义目录误读宿主机默认生产主密钥。
type KeyProvider interface {
	Load(account string) ([]byte, error)
	Save(account string, key []byte) error
}

// VaultOptions 控制密钥保险箱在不同运行环境（CLI / 桌面端 / 未来移动端）下的加载策略
type VaultOptions struct {
	// SkipKeychain 完全跳过系统钥匙串，仅使用 dataDir/.master.key（或环境变量 MAILBOX_MASTER_KEY）
	SkipKeychain bool
	// PreferKeyfile 当 dataDir/.master.key 已存在时优先直接读取，避免 macOS ad-hoc 签名每次重编译触发系统钥匙串弹窗；
	// 若 .master.key 尚不存在且未 SkipKeychain，仅在作用域匹配或确认属于历史老库时才从系统钥匙串读取并落盘 0600 文件
	PreferKeyfile bool
	// Provider 可选自定义宿主钥匙串实现；为空时默认使用当前平台的系统钥匙串实现
	Provider KeyProvider
}

type osKeychainProvider struct{}

func (osKeychainProvider) Load(account string) ([]byte, error) {
	return osKeychainLoad(account)
}

func (osKeychainProvider) Save(account string, key []byte) error {
	return osKeychainSave(account, key)
}

// CanonicalizeDataDir 将数据目录解析为消除符号链接与冗余分隔符的规范绝对路径（支持目标子目录尚不存在的情况）
func CanonicalizeDataDir(dataDir string) string {
	p := strings.TrimSpace(dataDir)
	if p == "" {
		return ""
	}
	if abs, err := filepath.Abs(p); err == nil {
		p = abs
	}
	p = filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(p); err == nil && resolved != "" {
		return filepath.Clean(resolved)
	}
	cur := p
	var suffix []string
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		suffix = append([]string{filepath.Base(cur)}, suffix...)
		cur = parent
		if resolved, err := filepath.EvalSymlinks(cur); err == nil && resolved != "" {
			parts := append([]string{resolved}, suffix...)
			return filepath.Clean(filepath.Join(parts...))
		}
	}
	return p
}

// ScopedKeychainAccount 基于规范化 dataDir 的 SHA-256 前 16 位 hex 派生独立作用域钥匙串账户名（与主线 deriveKeychainAccount 严格对齐）
func ScopedKeychainAccount(dataDir string) string {
	canon := CanonicalizeDataDir(dataDir)
	if canon == "" {
		return LegacyKeychainAccount
	}
	sum := sha256.Sum256([]byte("mailbox-hub-datadir:" + canon))
	return scopedAccountPrefix + hex.EncodeToString(sum[:8])
}

// shouldAllowLegacyKeychainFallback 判断是否允许回退读取历史全局 master-key-v1 条目：
// 仅当 dataDir 是默认 ~/.mailbox-hub 目录，或该 dataDir 下已存在非空历史 mailbox.db 时允许兼容回退，
// 确保全新 --data-dir /tmp/... 绝不会吸出宿主机生产主密钥并落盘。
func shouldAllowLegacyKeychainFallback(dataDir string) bool {
	canon := CanonicalizeDataDir(dataDir)
	if canon == "" {
		return false
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		defaultDir := CanonicalizeDataDir(filepath.Join(home, ".mailbox-hub"))
		if defaultDir != "" && sameDataDirPath(canon, defaultDir) {
			return true
		}
	}
	dbPath := filepath.Join(canon, "mailbox.db")
	if info, err := os.Stat(dbPath); err == nil && !info.IsDir() && info.Size() > 0 {
		return true
	}
	return false
}

func sameDataDirPath(a, b string) bool {
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}
