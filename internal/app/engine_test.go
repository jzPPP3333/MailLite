package app

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/notify"
)

func TestEngineStartRandomPortAndRuntimeFile(t *testing.T) {
	dir := t.TempDir()
	eng, err := Start(Options{
		Config: &config.Config{
			Host:           "127.0.0.1",
			Port:           0,
			DataDir:        dir,
			DisableKey:     true,
			DesktopManaged: true,
		},
	})
	if err != nil {
		t.Fatalf("Engine Start 失败: %v", err)
	}
	if eng.Port() <= 0 {
		t.Fatalf("预期随机分配有效端口，得到 %d", eng.Port())
	}
	if notify.LocalServerPort() != eng.Port() {
		t.Fatalf("动态端口未同步至 notify.LocalServerPort: got=%d want=%d", notify.LocalServerPort(), eng.Port())
	}

	rtPath := filepath.Join(dir, "runtime.json")
	raw, err := os.ReadFile(rtPath)
	if err != nil {
		t.Fatalf("读取 runtime.json 失败: %v", err)
	}
	var meta RuntimeMetadata
	if err := json.Unmarshal(raw, &meta); err != nil {
		t.Fatalf("解析 runtime.json 失败: %v", err)
	}
	if meta.Port != eng.Port() || !meta.DesktopManaged {
		t.Fatalf("runtime.json 内容异常: %+v", meta)
	}

	resp, err := http.Get(eng.BaseURL() + "/api/health")
	if err != nil {
		t.Fatalf("访问 /api/health 失败: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("预期 200，得到 %d", resp.StatusCode)
	}
	var health map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		t.Fatalf("解析 /api/health 失败: %v", err)
	}
	if health["app"] != "maillite" || health["data_dir"] != dir {
		t.Fatalf("回环 /api/health 元信息不符: %+v", health)
	}

	// 验证休眠暂停与唤醒恢复状态切换
	eng.Pause()
	if !eng.Manager().IsPaused() {
		t.Fatal("Pause 后 Manager 应处于暂停态")
	}
	eng.Resume()
	if eng.Manager().IsPaused() {
		t.Fatal("Resume 后 Manager 应恢复运行态")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := eng.Close(ctx); err != nil {
		t.Fatalf("Close 失败: %v", err)
	}
	if _, err := os.Stat(rtPath); !os.IsNotExist(err) {
		t.Fatalf("关闭引擎后应自动清理 runtime.json，当前 err=%v", err)
	}
}

func TestEngineAutoPortFallback(t *testing.T) {
	occupied, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("预占测试端口失败: %v", err)
	}
	defer occupied.Close()
	busyPort := occupied.Addr().(*net.TCPAddr).Port

	dir := t.TempDir()
	eng, err := Start(Options{
		Config: &config.Config{
			Host:       "127.0.0.1",
			Port:       busyPort,
			DataDir:    dir,
			DisableKey: true,
		},
		AutoPortFallback: true,
		SkipRuntimeFile:  true,
	})
	if err != nil {
		t.Fatalf("开启 AutoPortFallback 后应平滑退避空闲端口，失败: %v", err)
	}
	defer eng.Close(context.Background())

	if !eng.PortFallback() {
		t.Fatal("预期 PortFallback() 返回 true")
	}
	if eng.Port() == busyPort || eng.Port() <= 0 {
		t.Fatalf("预期分配新端口而非 %d，实际=%d", busyPort, eng.Port())
	}
	if notify.LocalServerPort() != eng.Port() {
		t.Fatalf("回退端口未同步至 notify.LocalServerPort: got=%d want=%d", notify.LocalServerPort(), eng.Port())
	}
}
