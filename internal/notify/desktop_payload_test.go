package notify

import (
	"strings"
	"testing"
	"time"

	"mailbox-hub/internal/config"
	"mailbox-hub/internal/store"
)

func TestBuildDesktopNotifyPayloadsRejectsStaleHistoricalOTP(t *testing.T) {
	now := time.Now()

	stale := store.MessageSummary{
		ID:           101,
		AccountEmail: "dev@example.com",
		FromName:     "GitHub",
		Subject:      "Your verification code",
		OTPCode:      "123456",
		ReceivedAt:   now.Add(-16 * time.Minute),
	}
	payloads := BuildDesktopNotifyPayloads([]store.MessageSummary{stale}, true, true)
	if len(payloads) != 1 {
		t.Fatalf("expected 1 payload, got %d", len(payloads))
	}
	if payloads[0].AutoCopyOTP {
		t.Fatalf("超期历史补拉邮件必须禁止自动覆写剪贴板: %+v", payloads[0])
	}

	fresh := stale
	fresh.ID = 102
	fresh.ReceivedAt = now.Add(-10 * time.Second)
	freshPayloads := BuildDesktopNotifyPayloads([]store.MessageSummary{fresh}, true, true)
	if len(freshPayloads) != 1 || !freshPayloads[0].AutoCopyOTP {
		t.Fatalf("鲜码应允许自动覆写剪贴板: %+v", freshPayloads)
	}

	// 显式 OTP TTL 大于 15 分钟时，窗口取更长的一方
	longTTL := stale
	longTTL.ID = 103
	longTTL.OTPTTLSec = 3600
	longTTL.ReceivedAt = now.Add(-30 * time.Minute)
	longPayloads := BuildDesktopNotifyPayloads([]store.MessageSummary{longTTL}, true, true)
	if len(longPayloads) != 1 || !longPayloads[0].AutoCopyOTP {
		t.Fatalf("未超过 OTP TTL 的有效码应允许自动覆写: %+v", longPayloads)
	}

	// ReceivedAt 为零值（模拟通知/单测）保持兼容放行
	zeroTime := fresh
	zeroTime.ID = 104
	zeroTime.ReceivedAt = time.Time{}
	zeroPayloads := BuildDesktopNotifyPayloads([]store.MessageSummary{zeroTime}, true, true)
	if len(zeroPayloads) != 1 || !zeroPayloads[0].AutoCopyOTP {
		t.Fatalf("ReceivedAt 为零值时需兼容放行: %+v", zeroPayloads)
	}
}

func TestBuildDesktopNotifyPayloadsMergedBatchKeepsPureVerifyURL(t *testing.T) {
	now := time.Now()
	msgs := []store.MessageSummary{
		{ID: 201, AccountID: 7, AccountEmail: "dev@example.com", FromName: "Notice", Subject: "Newsletter"},
		{
			ID:           202,
			AccountID:    7,
			AccountEmail: "dev@example.com",
			FromName:     "GitHub",
			Subject:      "Confirm your sign-in",
			VerifyURL:    "https://example.com/verify?token=fresh",
			ReceivedAt:   now.Add(-5 * time.Second),
		},
		{ID: 203, AccountID: 7, AccountEmail: "dev@example.com", FromName: "Cloudflare", Subject: "Alert"},
		{ID: 204, AccountID: 7, AccountEmail: "dev@example.com", FromName: "Stripe", Subject: "Receipt"},
	}
	payloads := BuildDesktopNotifyPayloads(msgs, true, true)
	if len(payloads) != 1 {
		t.Fatalf("超过 3 封应合并为 1 条载荷，got %d", len(payloads))
	}
	p := payloads[0]
	if p.OTPCode != "" {
		t.Fatalf("整批无短码时 OTPCode 应为空: %+v", p)
	}
	if p.AutoCopyOTP {
		t.Fatalf("无短码时不得自动拷码: %+v", p)
	}
	if config.IsLite {
		if p.VerifyURL != "https://example.com/verify?token=fresh" {
			t.Fatalf("合并分支丢失纯确认链接: %+v", p)
		}
		if p.SenderName != "GitHub" {
			t.Fatalf("合并分支发件人元数据异常: %q", p.SenderName)
		}
		if p.MessageID != 202 || p.AccountID != 7 {
			t.Fatalf("合并分支邮件/账户元数据应指向确认链接邮件: id=%d account=%d", p.MessageID, p.AccountID)
		}
	} else {
		if p.VerifyURL != "" {
			t.Fatalf("Full 完整版合并通知不应透传 OnlyIn 纯确认链接: %+v", p)
		}
	}
	if p.Count != 4 {
		t.Fatalf("合并计数异常: %d", p.Count)
	}
}

func TestBuildDesktopNotifyPayloadsSinglePureVerifyURLTitle(t *testing.T) {
	payloads := BuildDesktopNotifyPayloads([]store.MessageSummary{
		{
			ID:           301,
			AccountEmail: "dev@example.com",
			FromName:     "GitHub",
			Subject:      "Magic link",
			VerifyURL:    "https://example.com/verify?token=1",
		},
	}, true, true)
	if len(payloads) != 1 {
		t.Fatalf("expected 1 payload, got %d", len(payloads))
	}
	if config.IsLite {
		if payloads[0].Title != "确认链接 · GitHub" {
			t.Fatalf("纯确认链接标题格式异常: %q", payloads[0].Title)
		}
		if !strings.Contains(payloads[0].Title, "确认链接") {
			t.Fatalf("unexpected title: %q", payloads[0].Title)
		}
	} else {
		if payloads[0].Title != "GitHub" {
			t.Fatalf("Full 完整版不应使用 OnlyIn 专属确认链接标题: %q", payloads[0].Title)
		}
	}
	if payloads[0].VerifyURL != "https://example.com/verify?token=1" || payloads[0].AutoCopyOTP {
		t.Fatalf("纯确认链接载荷字段异常: %+v", payloads[0])
	}
}

func TestBuildDesktopNotifyPayloadsRejectsDefaultTTLExpiredCode(t *testing.T) {
	now := time.Now()
	// 未显式声明 TTL 时默认新鲜度窗口为 10 分钟；12 分钟前的旧码已过期，不得再自动覆写剪贴板
	expiredDefault := store.MessageSummary{
		ID:           201,
		AccountEmail: "dev@example.com",
		FromName:     "GitHub",
		Subject:      "Your verification code",
		OTPCode:      "123456",
		ReceivedAt:   now.Add(-12 * time.Minute),
	}
	payloads := BuildDesktopNotifyPayloads([]store.MessageSummary{expiredDefault}, true, true)
	if len(payloads) != 1 || payloads[0].AutoCopyOTP {
		t.Fatalf("默认 TTL(10m) 已过期验证码不得自动覆写剪贴板: %+v", payloads)
	}
	// 显式声明更短 TTL（5 分钟）时，6 分钟前即过期
	shortTTL := expiredDefault
	shortTTL.ID = 202
	shortTTL.OTPTTLSec = 300
	shortTTL.ReceivedAt = now.Add(-6 * time.Minute)
	shortPayloads := BuildDesktopNotifyPayloads([]store.MessageSummary{shortTTL}, true, true)
	if len(shortPayloads) != 1 || shortPayloads[0].AutoCopyOTP {
		t.Fatalf("显式 TTL(5m) 已过期验证码不得自动覆写剪贴板: %+v", shortPayloads)
	}
}
