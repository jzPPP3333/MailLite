package httputil

import (
	"net/http"
	"net/netip"
	"testing"
	"time"
)

func TestShortLivedProxyTransportsDisableKeepAliveAndHaveIdleTimeout(t *testing.T) {
	client, err := NewProxyClient("", 5*time.Second, nil)
	if err != nil {
		t.Fatalf("NewProxyClient: %v", err)
	}
	tr, ok := client.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("unexpected transport type %T", client.Transport)
	}
	if !tr.DisableKeepAlives {
		t.Fatal("短生命周期 NewProxyClient 必须禁用 Keep-Alive，避免空闲连接与协程长期滞留")
	}
	if tr.IdleConnTimeout <= 0 {
		t.Fatalf("短生命周期 Transport 的 IdleConnTimeout 必须为正数，当前 %v", tr.IdleConnTimeout)
	}

	baseTr, err := NewProxyTransport("", nil)
	if err != nil {
		t.Fatalf("NewProxyTransport: %v", err)
	}
	if baseTr.IdleConnTimeout <= 0 || baseTr.MaxIdleConns <= 0 {
		t.Fatalf("NewProxyTransport 必须设置有限空闲超时与连接上限: idle=%v max=%d", baseTr.IdleConnTimeout, baseTr.MaxIdleConns)
	}

	rt, err := NewPinnedPublicTransport("", func(host string) (netip.AddrPort, error) {
		return netip.MustParseAddrPort("93.184.216.34:443"), nil
	}, nil)
	if err != nil {
		t.Fatalf("NewPinnedPublicTransport: %v", err)
	}
	pinnedTr, ok := rt.(*http.Transport)
	if !ok {
		t.Fatalf("unexpected pinned transport type %T", rt)
	}
	if !pinnedTr.DisableKeepAlives || pinnedTr.IdleConnTimeout <= 0 {
		t.Fatalf("NewPinnedPublicTransport 直连分支必须禁用 Keep-Alive 并设置正数空闲超时: keepAliveDisabled=%v idle=%v", pinnedTr.DisableKeepAlives, pinnedTr.IdleConnTimeout)
	}

	// pinnedHTTPProxyRoundTripper 必须实现 CloseIdleConnections 以便 client.CloseIdleConnections() 穿透清理
	inner := &http.Transport{}
	wrapped := &pinnedHTTPProxyRoundTripper{base: inner}
	closer, ok := any(wrapped).(interface{ CloseIdleConnections() })
	if !ok {
		t.Fatal("pinnedHTTPProxyRoundTripper 未实现 CloseIdleConnections")
	}
	closer.CloseIdleConnections()
	client2 := &http.Client{Transport: wrapped}
	client2.CloseIdleConnections()
}
