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

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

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
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/push" {
			t.Errorf("请求路径应为 /push, got %s", r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&received)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":200,"message":"success"}`))
	})

	origFactory := newBarkHTTPClient
	newBarkHTTPClient = func(_ string) (*http.Client, error) {
		return &http.Client{
			Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, req)
				return rec.Result(), nil
			}),
		}, nil
	}
	t.Cleanup(func() { newBarkHTTPClient = origFactory })

	err = SendBarkNotifications(context.Background(), []store.MessageSummary{
		{
			AccountEmail: "sub01@gmail.com",
			FromName:     "OpenAI",
			Subject:      "Your OpenAI verification code",
			OTPCode:      "492817",
		},
	}, BarkConfig{
		Enabled:     true,
		ServerOrKey: "https://bark.example.test/TestKey999",
		OnlyOTP:     true,
		AutoCopy:    true,
	})
	if err != nil {
		t.Fatalf("SendBarkNotifications 失败: %v", err)
	}
	if received.DeviceKey != "TestKey999" || received.Copy != "492817" || received.AutoCopy != "1" {
		t.Fatalf("推送载荷不符合预期: %+v", received)
	}

	// 验证批量超过 3 封（按 UID 从旧到新排列）合并推送时，优先提取最后一封（最新）验证码而非第一封旧验证码
	err = SendBarkNotifications(context.Background(), []store.MessageSummary{
		{AccountEmail: "sub01@qq.com", Subject: "旧验证码邮件 1", OTPCode: "111111"},
		{AccountEmail: "sub01@qq.com", Subject: "普通通知 2", OTPCode: ""},
		{AccountEmail: "sub01@qq.com", Subject: "旧验证码邮件 3", OTPCode: "222222"},
		{AccountEmail: "sub01@qq.com", Subject: "最新验证码邮件 4", OTPCode: "998877"},
	}, BarkConfig{
		Enabled:     true,
		ServerOrKey: "https://bark.example.test/TestKey999",
		OnlyOTP:     false,
		AutoCopy:    true,
	})
	if err != nil {
		t.Fatalf("批量合并推送失败: %v", err)
	}
	if received.Copy != "998877" || received.Body != "最新验证码邮件 4" {
		t.Fatalf("批量推送未取最新一封验证码: copy=%q body=%q", received.Copy, received.Body)
	}
}
