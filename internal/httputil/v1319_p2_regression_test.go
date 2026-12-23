package httputil

import (
	"bytes"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestPinnedHTTPProxyRoundTripPreservesBodyAndHostPort(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	rawCh := make(chan string, 1)
	go func() {
		conn, aErr := ln.Accept()
		if aErr != nil {
			return
		}
		defer conn.Close()
		_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		buf := make([]byte, 8192)
		var raw []byte
		for !bytes.HasSuffix(raw, []byte("payload-body")) {
			n, rErr := conn.Read(buf)
			if n > 0 {
				raw = append(raw, buf[:n]...)
			}
			if rErr != nil {
				break
			}
		}
		rawCh <- string(raw)
		_, _ = io.WriteString(conn, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
	}()

	resolve := func(host string) (netip.AddrPort, error) {
		if !strings.EqualFold(host, "example.com") {
			t.Fatalf("unexpected resolve host %q", host)
		}
		return netip.AddrPortFrom(netip.MustParseAddr("93.184.216.34"), 8081), nil
	}
	rt, err := NewPinnedPublicTransport("http://"+ln.Addr().String(), resolve, nil)
	if err != nil {
		t.Fatalf("NewPinnedPublicTransport: %v", err)
	}
	cli := &http.Client{Transport: rt}
	req, err := http.NewRequest(http.MethodPost, "http://example.com:8081/submit?x=1", strings.NewReader("payload-body"))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := cli.Do(req)
	if err != nil {
		t.Fatalf("client.Do: %v", err)
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || string(respBody) != "ok" {
		t.Fatalf("unexpected response %d %q", resp.StatusCode, string(respBody))
	}
	wire := <-rawCh
	for _, want := range []string{
		"POST http://93.184.216.34:8081/submit?x=1 HTTP/1.1\r\n",
		"Host: example.com:8081\r\n",
		"Content-Length: 12\r\n",
		"payload-body",
	} {
		if !strings.Contains(wire, want) {
			t.Fatalf("代理转发请求缺少 %q: %q", want, wire)
		}
	}
}
