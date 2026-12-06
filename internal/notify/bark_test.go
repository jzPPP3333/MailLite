//go:build !lite

package notify

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"mailbox-hub/internal/store"
)

func TestParseBarkTargetAndPush(t *testing.T) {
	ep1, k1, err := ParseBarkTarget("AbCdEf123456")
	if err != nil || ep1 != "https://api.day.app/push" || k1 != "AbCdEf123456" {
		t.Fatalf("纯 Key 解析异常: ep=%q key=%q err=%v", ep1, k1, err)
	}

	ep2, k2, err := ParseBarkTarget("https://api.day.app/MyDeviceKey888/测试标题")
	if err != nil || ep2 != "https://api.day.app/push" || k2 != "MyDeviceKey888" {
		t.Fatalf("完整 URL 解析异常: ep=%q key=%q err=%v", ep2, k2, err)
	}

	masked := MaskBarkTarget("https://api.day.app/MyDeviceKey888/")
	if masked != "https://api.day.app/****y888" {
		t.Fatalf("脱敏格式异常: got %q", masked)
	}

	var received barkPushPayload
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/push" {
			t.Errorf("请求路径应为 /push, got %s", r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&received)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":200,"message":"success"}`))
	}))
	defer ts.Close()

	err = SendBarkNotifications(context.Background(), []store.MessageSummary{
		{
			AccountEmail: "sub01@gmail.com",
			FromName:     "OpenAI",
			Subject:      "Your OpenAI verification code",
			OTPCode:      "492817",
		},
	}, BarkConfig{
		Enabled:     true,
		ServerOrKey: ts.URL + "/TestKey999",
		OnlyOTP:     true,
		AutoCopy:    true,
	})
	if err != nil {
		t.Fatalf("SendBarkNotifications 失败: %v", err)
	}
	if received.DeviceKey != "TestKey999" || received.Copy != "492817" || received.AutoCopy != "1" {
		t.Fatalf("推送载荷不符合预期: %+v", received)
	}
}
