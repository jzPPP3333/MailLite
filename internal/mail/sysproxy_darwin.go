//go:build darwin

package mail

import (
	"context"
	"os/exec"
	"time"
)

// readOSProxy 读取 macOS 当前生效的 SOCKS / HTTPS / HTTP 系统网络代理。
func readOSProxy() string {
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()

	out, err := exec.CommandContext(ctx, "/usr/sbin/scutil", "--proxy").Output()
	if err != nil {
		return ""
	}
	return parseDarwinScutilProxy(string(out))
}
