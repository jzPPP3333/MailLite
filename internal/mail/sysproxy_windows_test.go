//go:build windows

package mail

import (
	"fmt"
	"testing"
	"time"

	"golang.org/x/sys/windows/registry"
)

func TestReadWindowsProxyFromRegistry(t *testing.T) {
	subKey := fmt.Sprintf(`Software\MailLiteProxyTest_%d`, time.Now().UnixNano())
	key, _, err := registry.CreateKey(registry.CURRENT_USER, subKey, registry.QUERY_VALUE|registry.SET_VALUE)
	if err != nil {
		t.Fatalf("CreateKey failed: %v", err)
	}
	t.Cleanup(func() {
		_ = key.Close()
		_ = registry.DeleteKey(registry.CURRENT_USER, subKey)
	})

	// 即使同目录下存在 MigrateProxy=1 等其他 0x1 键值，只要 ProxyEnable=0 就绝不能误判开启代理
	if err := key.SetDWordValue("MigrateProxy", 1); err != nil {
		t.Fatalf("SetDWordValue MigrateProxy: %v", err)
	}
	if err := key.SetDWordValue("ProxyEnable", 0); err != nil {
		t.Fatalf("SetDWordValue ProxyEnable=0: %v", err)
	}
	if err := key.SetStringValue("ProxyServer", "127.0.0.1:7890"); err != nil {
		t.Fatalf("SetStringValue ProxyServer: %v", err)
	}
	if got := readWindowsProxyFromRegistry(registry.CURRENT_USER, subKey); got != "" {
		t.Fatalf("disabled proxy should return empty, got %q", got)
	}

	// 开启 ProxyEnable=1 后应准确读取并规范化 ProxyServer
	if err := key.SetDWordValue("ProxyEnable", 1); err != nil {
		t.Fatalf("SetDWordValue ProxyEnable=1: %v", err)
	}
	if got := readWindowsProxyFromRegistry(registry.CURRENT_USER, subKey); got != "http://127.0.0.1:7890" {
		t.Fatalf("enabled proxy = %q, want http://127.0.0.1:7890", got)
	}
}
