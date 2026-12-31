package main

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

var (
	// sseInitialBackoff / sseMaxBackoff / sseStableConnDuration 控制 200-EOF 重连退避；
	// 默认严格为 1s / 30s / 10s，单测可覆盖以加速验证退避递增与上限封顶。
	sseInitialBackoff     = time.Second
	sseMaxBackoff         = 30 * time.Second
	sseStableConnDuration = 10 * time.Second
	// sseWatcherExitHook 在后台协程退出前回调，供单测在恢复包级退避变量前建立 happens-before。
	sseWatcherExitHook func()
)

// startBackgroundSSEWatcher 在附着模式或远程模式下作为常驻 Go 协程订阅 /api/events?client=desktop_host，
// 确保即使关闭窗口销毁 WebView，托盘红点、Dock 未读角标、托盘最新验证码与原生通知依然实时工作。
func (c *DesktopController) startBackgroundSSEWatcher(baseURL string, px *localHostProxy) context.CancelFunc {
	ctx, cancel := context.WithCancel(context.Background())
	target := strings.TrimRight(baseURL, "/") + "/api/events?client=desktop_host"
	authReady := px.AuthReadyNotify()
	var wakeCh <-chan struct{}
	if c != nil {
		c.mu.RLock()
		wakeCh = c.sseWakeCh
		c.mu.RUnlock()
	}

	go func() {
		defer func() {
			if sseWatcherExitHook != nil {
				sseWatcherExitHook()
			}
		}()
		transport := &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			ResponseHeaderTimeout: 15 * time.Second,
		}
		defer transport.CloseIdleConnections()
		client := &http.Client{
			Timeout:   0,
			Transport: transport,
		}
		backoff := sseInitialBackoff
		for {
			if ctx.Err() != nil {
				return
			}
			connStart := time.Now()
			connected := c.consumeSSEOnce(ctx, client, target, px)
			if ctx.Err() != nil {
				return
			}
			// 只有稳定持续超过阈值的连接才重置退避；200-EOF 或短连接一律保留并递增退避
			if connected && time.Since(connStart) >= sseStableConnDuration {
				backoff = sseInitialBackoff
			}
			timer := time.NewTimer(backoff)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-authReady:
				timer.Stop()
				backoff = sseInitialBackoff
			case <-wakeCh:
				timer.Stop()
				backoff = sseInitialBackoff
			case <-timer.C:
				backoff *= 2
				if backoff > sseMaxBackoff {
					backoff = sseMaxBackoff
				}
			}
		}
	}()

	return cancel
}

func (c *DesktopController) consumeSSEOnce(ctx context.Context, client *http.Client, target string, px *localHostProxy) bool {
	reqCtx, cancelReq := context.WithCancel(ctx)
	defer cancelReq()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, target, nil)
	if err != nil {
		return false
	}
	req.Header.Set("Accept", "text/event-stream")
	if ck := px.UpstreamAuthCookie(); ck != nil {
		req.AddCookie(ck)
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}

	idleTimeout := 65 * time.Second
	var wakeCh <-chan struct{}
	if c != nil {
		c.mu.RLock()
		if c.sseIdleTimeout > 0 {
			idleTimeout = c.sseIdleTimeout
		}
		wakeCh = c.sseWakeCh
		c.mu.RUnlock()
	}
	activityCh := make(chan struct{}, 1)
	watchdogDone := make(chan struct{})
	defer close(watchdogDone)
	go func() {
		timer := time.NewTimer(idleTimeout)
		defer timer.Stop()
		for {
			select {
			case <-watchdogDone:
				return
			case <-reqCtx.Done():
				return
			case <-wakeCh:
				cancelReq()
				return
			case <-activityCh:
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(idleTimeout)
			case <-timer.C:
				cancelReq()
				return
			}
		}
	}()

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		select {
		case activityCh <- struct{}{}:
		default:
		}
		if ctx.Err() != nil {
			return true
		}
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		raw := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if raw == "" {
			continue
		}
		var env struct {
			Type    string          `json:"type"`
			Payload json.RawMessage `json:"payload"`
		}
		if json.Unmarshal([]byte(raw), &env) != nil {
			continue
		}
		switch env.Type {
		case "overview_counts":
			var counts store.OverviewCounts
			if json.Unmarshal(env.Payload, &counts) == nil {
				c.updateUnreadCount(counts.Unread)
			}
		case "desktop_notify":
			var payload notify.DesktopNotifyPayload
			if json.Unmarshal(env.Payload, &payload) == nil {
				c.DispatchDesktopNotify(payload)
			}
		case "new_message":
			var msg store.MessageSummary
			if json.Unmarshal(env.Payload, &msg) == nil && (msg.OTPCode != "" || (config.IsLite && msg.VerifyURL != "")) {
				sender := msg.FromName
				if sender == "" {
					sender = msg.FromAddress
				}
				c.recordLatestOTP(msg.OTPCode, sender, msg.VerifyURL, msg.ID)
			}
		}
	}
	return true
}
