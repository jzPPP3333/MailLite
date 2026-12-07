package crypto

import (
	"bytes"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type stubKeyProvider struct {
	accounts   map[string][]byte
	loadCalls  []string
	saveCalls  []string
}

func newStubKeyProvider() *stubKeyProvider {
	return &stubKeyProvider{
		accounts: make(map[string][]byte),
	}
}

func (s *stubKeyProvider) Load(account string) ([]byte, error) {
	s.loadCalls = append(s.loadCalls, account)
	key, ok := s.accounts[account]
	if !ok || len(key) != 32 {
		return nil, errors.New("not found")
	}
	return append([]byte(nil), key...), nil
}

func (s *stubKeyProvider) Save(account string, key []byte) error {
	s.saveCalls = append(s.saveCalls, account)
	if s.accounts == nil {
		s.accounts = make(map[string][]byte)
	}
	s.accounts[account] = append([]byte(nil), key...)
	return nil
}

func TestVaultPreferKeyfileSkipsProviderWhenKeyfileExists(t *testing.T) {
	dir := t.TempDir()
	expected := bytes.Repeat([]byte{0x42}, 32)
	if err := os.WriteFile(filepath.Join(dir, ".master.key"), []byte(hex.EncodeToString(expected)+"\n"), 0o600); err != nil {
		t.Fatalf("写入测试密钥文件失败: %v", err)
	}

	prov := newStubKeyProvider()
	prov.accounts[LegacyKeychainAccount] = bytes.Repeat([]byte{0x99}, 32)
	prov.accounts[ScopedKeychainAccount(dir)] = bytes.Repeat([]byte{0x88}, 32)

	v, err := NewVaultFromDirWithOptions(dir, VaultOptions{
		PreferKeyfile: true,
		Provider:      prov,
	})
	if err != nil {
		t.Fatalf("初始化 Vault 失败: %v", err)
	}
	if len(prov.loadCalls) != 0 || len(prov.saveCalls) != 0 {
		t.Fatalf("PreferKeyfile 且 .master.key 存在时绝不应访问系统 Keychain，loads=%v saves=%v", prov.loadCalls, prov.saveCalls)
	}
	enc, err := v.Encrypt("secret-token")
	if err != nil {
		t.Fatalf("加密失败: %v", err)
	}
	vCheck, _ := NewVault(expected)
	dec, err := vCheck.Decrypt(enc)
	if err != nil || dec != "secret-token" {
		t.Fatalf("未使用本地 .master.key 解密: dec=%q err=%v", dec, err)
	}
}

func TestVaultFreshCustomDataDirIsolatesFromLegacyKeychain(t *testing.T) {
	freshDir := t.TempDir()
	prodLegacyKey := bytes.Repeat([]byte{0x7A}, 32)
	prov := newStubKeyProvider()
	prov.accounts[LegacyKeychainAccount] = prodLegacyKey

	v, err := NewVaultFromDirWithOptions(freshDir, VaultOptions{
		PreferKeyfile: true,
		Provider:      prov,
	})
	if err != nil {
		t.Fatalf("全新自定义目录初始化 Vault 失败: %v", err)
	}

	// 只应查询该目录专属作用域账户，绝不能回退读取生产全局 master-key-v1
	wantScoped := ScopedKeychainAccount(freshDir)
	if !strings.HasPrefix(wantScoped, "master-key-v1-") || len(wantScoped) != len("master-key-v1-")+16 {
		t.Fatalf("作用域账户名格式不符合预期: %q", wantScoped)
	}
	if len(prov.loadCalls) != 1 || prov.loadCalls[0] != wantScoped {
		t.Fatalf("全新空目录仅可查询自身作用域账户 %q，实际调用=%v", wantScoped, prov.loadCalls)
	}

	// 验证写入临时目录的 .master.key 绝不是宿主机生产密钥
	rawKeyHex, err := os.ReadFile(filepath.Join(freshDir, ".master.key"))
	if err != nil {
		t.Fatalf("预期生成独立 .master.key: %v", err)
	}
	diskKey, err := hex.DecodeString(strings.TrimSpace(string(rawKeyHex)))
	if err != nil || len(diskKey) != 32 {
		t.Fatalf("生成的 .master.key 格式异常: %v", err)
	}
	if bytes.Equal(diskKey, prodLegacyKey) {
		t.Fatal("严重安全漏洞：全新 --data-dir 误吸出了生产全局 Keychain 主密钥并落盘！")
	}

	enc, _ := v.Encrypt("isolated-check")
	vProd, _ := NewVault(prodLegacyKey)
	if _, err := vProd.Decrypt(enc); err == nil {
		t.Fatal("全新目录 Vault 不应与生产旧密钥相同")
	}
}

func TestVaultExistingDBMigratesLegacyKeychainOnce(t *testing.T) {
	dir := t.TempDir()
	// 模拟老用户历史目录：已存在非空 mailbox.db，但尚未落盘 .master.key
	if err := os.WriteFile(filepath.Join(dir, "mailbox.db"), []byte("SQLite format 3\x00legacy-data"), 0o600); err != nil {
		t.Fatalf("创建模拟历史数据库失败: %v", err)
	}

	legacyKey := bytes.Repeat([]byte{0x5C}, 32)
	prov := newStubKeyProvider()
	prov.accounts[LegacyKeychainAccount] = legacyKey

	v, err := NewVaultFromDirWithOptions(dir, VaultOptions{
		PreferKeyfile: true,
		Provider:      prov,
	})
	if err != nil {
		t.Fatalf("历史目录兼容读取旧钥匙串失败: %v", err)
	}
	// 先查专属账户未命中，再回退读取一次 master-key-v1
	wantScoped := ScopedKeychainAccount(dir)
	if len(prov.loadCalls) != 2 || prov.loadCalls[0] != wantScoped || prov.loadCalls[1] != LegacyKeychainAccount {
		t.Fatalf("历史非空 DB 目录回退顺序异常: %v", prov.loadCalls)
	}

	enc, err := v.Encrypt("legacy-secret")
	if err != nil {
		t.Fatalf("加密失败: %v", err)
	}
	vLegacy, _ := NewVault(legacyKey)
	if dec, err := vLegacy.Decrypt(enc); err != nil || dec != "legacy-secret" {
		t.Fatalf("未正确复用历史钥匙串主密钥: dec=%q err=%v", dec, err)
	}

	// 二次启动应直读自动补写的 .master.key，不再触发 Keychain
	if _, err := os.Stat(filepath.Join(dir, ".master.key")); err != nil {
		t.Fatalf("应自动落盘 .master.key 供后续免弹窗读取: %v", err)
	}
	_, err = NewVaultFromDirWithOptions(dir, VaultOptions{
		PreferKeyfile: true,
		Provider:      prov,
	})
	if err != nil {
		t.Fatalf("二次启动失败: %v", err)
	}
	if len(prov.loadCalls) != 2 {
		t.Fatalf("二次启动应直读 .master.key 不再触发 Keychain，calls=%v", prov.loadCalls)
	}
}

func TestVaultScopedKeychainAccountIsolation(t *testing.T) {
	dirA := t.TempDir()
	dirB := t.TempDir()
	prov := newStubKeyProvider()

	vA, err := NewVaultFromDirWithOptions(dirA, VaultOptions{Provider: prov})
	if err != nil {
		t.Fatalf("dirA 初始化失败: %v", err)
	}
	vB, err := NewVaultFromDirWithOptions(dirB, VaultOptions{Provider: prov})
	if err != nil {
		t.Fatalf("dirB 初始化失败: %v", err)
	}

	accA := ScopedKeychainAccount(dirA)
	accB := ScopedKeychainAccount(dirB)
	if accA == accB {
		t.Fatalf("不同目录必须派生不同的 Keychain 作用域账户: %s vs %s", accA, accB)
	}
	if bytes.Equal(prov.accounts[accA], prov.accounts[accB]) {
		t.Fatal("不同目录不应共享同一把主密钥")
	}

	// 验证指向同一目录的符号链接派生出完全一致的作用域账户名
	symlinkA := filepath.Join(t.TempDir(), "link-to-a")
	if err := os.Symlink(dirA, symlinkA); err == nil {
		if ScopedKeychainAccount(symlinkA) != accA {
			t.Fatalf("符号链接规范化后应命中同一作用域账户: got=%s want=%s", ScopedKeychainAccount(symlinkA), accA)
		}
	}

	encA, _ := vA.Encrypt("msg-a")
	if _, err := vB.Decrypt(encA); err == nil {
		t.Fatal("dirB Vault 绝不能解密 dirA 的密文")
	}
}
