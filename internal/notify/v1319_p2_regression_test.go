//go:build !lite

package notify

import (
	"context"
	"net/netip"
	"net/url"
	"strings"
	"testing"
)

func TestBuildSafeNotifyClientWithProxyPinsPublicIP(t *testing.T) {
	orig := notifyLookupNetIP
	defer func() { notifyLookupNetIP = orig }()

	target, err := url.Parse("https://notify.example.com/push")
	if err != nil {
		t.Fatal(err)
	}

	notifyLookupNetIP = func(_ context.Context, host string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	if cli, err := buildSafeNotifyHTTPClientWithProxy("http://127.0.0.1:7890", target); err == nil || cli != nil {
		t.Fatalf("代理模式下目标解析到回环地址必须拒绝，got cli=%v err=%v", cli, err)
	}

	notifyLookupNetIP = func(_ context.Context, host string) ([]netip.Addr, error) {
		if host != "notify.example.com" {
			t.Fatalf("unexpected lookup host %q", host)
		}
		return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
	}
	cli, err := buildSafeNotifyHTTPClientWithProxy("http://127.0.0.1:7890", target)
	if err != nil || cli == nil {
		t.Fatalf("公网目标应构造代理客户端: cli=%v err=%v", cli, err)
	}
	if cli.CheckRedirect == nil {
		t.Fatalf("代理客户端必须禁用自动重定向")
	}

	priv, _ := url.Parse("http://127.0.0.1:8080/hook")
	if cli, err := buildSafeNotifyHTTPClientWithProxy("http://127.0.0.1:7890", priv); err == nil || cli != nil || !strings.Contains(err.Error(), "拒绝访问") {
		t.Fatalf("回环 IP 字面量目标必须拒绝，got cli=%v err=%v", cli, err)
	}
}
