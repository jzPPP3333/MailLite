package main

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"mailbox-hub/internal/notify"
	"mailbox-hub/internal/store"
)

// startBackgroundSSEWatcher 在附着模式或远程模式下作为常驻 Go 协程订阅 /api/events，
// 确保即使关闭窗口销毁 WebView，托盘红点、Dock 未读角标、托盘最新验证码与原生通知依然实时工作。
func (c *DesktopController) startBackgroundSSEWatcher(baseURL string, px *localHostProxy) context.CancelFunc {
	ctx, cancel := context.WithCancel(context.Background())
	target := strings.TrimRight(baseURL, "/") + "/api/events"
	authReady := px.AuthReadyNotify()

	go func() {
		client := &http.Client{Timeout: 0}
		backoff := time.Second
		for {
			if ctx.Err() != nil {
				return
			}
			connected := c.consumeSSEOnce(ctx, client, target, px)
			if ctx.Err() != nil {
				return
			}
			if connected {
				backoff = time.Second
			}
			timer := time.NewTimer(backoff)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-authReady:
				timer.Stop()
				backoff = time.Second
			case <-timer.C:
				backoff *= 2
				if backoff > 15*time.Second {
					backoff = 15 * time.Second
				}
			}
		}
	}()

	return cancel
}

func (c *DesktopController) consumeSSEOnce(ctx context.Context, client *http.Client, target string, px *localHostProxy) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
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

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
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
			if json.Unmarshal(env.Payload, &msg) == nil && msg.OTPCode != "" {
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
