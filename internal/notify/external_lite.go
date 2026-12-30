//go:build lite

package notify

import (
	"context"
	"errors"

	"mailbox-hub/internal/store"
)

var errLiteNoOutbound = errors.New("当前运行的是 Lite 纯收件版，已物理移除外部推送模块")

// BarkConfig 保持结构体定义兼容（Lite 版不包含任何外部 HTTP 推送实现）
type BarkConfig struct {
	Enabled     bool
	ServerOrKey string
	OnlyOTP     bool
	AutoCopy    bool
	PublicURL   string
	ProxyURL    string
}

// TGBotConfig 保持结构体定义兼容（Lite 版不包含任何 Telegram API 连接逻辑）
type TGBotConfig struct {
	Enabled   bool
	BotToken  string
	ChatID    string
	OnlyOTP   bool
	PublicURL string
	ProxyURL  string
}

// TGBotPoller 在 Lite 版中为空操作占位器，不启动任何外部轮询协程
type TGBotPoller struct{}

func NewTGBotPoller(_ *store.Store, _ func(globalProxy string) string) *TGBotPoller {
	return &TGBotPoller{}
}

func (p *TGBotPoller) Reload() {}
func (p *TGBotPoller) Stop()   {}

func ParseBarkTarget(_ string) (string, string, error) {
	return "", "", errLiteNoOutbound
}

func MaskBarkTarget(_ string) string { return "" }
func MaskBotToken(_ string) string   { return "" }

func SendBarkNotifications(_ context.Context, _ []store.MessageSummary, _ BarkConfig) error {
	return nil
}

func SendTelegramBotNotifications(_ context.Context, _ []store.MessageSummary, _ TGBotConfig) error {
	return nil
}

func SyncTelegramBotCommands(_ context.Context, _ TGBotConfig) error {
	return nil
}

// NtfyConfig 保持结构体定义兼容（Lite 版不包含任何外部 NTFY HTTP 推送实现）
type NtfyConfig struct {
	Enabled  bool
	URL      string
	Token    string
	OnlyOTP  bool
	ProxyURL string
}

// WebhookConfig 保持结构体定义兼容（Lite 版不包含任何外部 Webhook HTTP 推送实现）
type WebhookConfig struct {
	Enabled  bool
	URL      string
	Secret   string
	OnlyOTP  bool
	ProxyURL string
}

func SendNtfyNotifications(_ context.Context, _ []store.MessageSummary, _ NtfyConfig) error {
	return nil
}

func SendWebhookNotifications(_ context.Context, _ []store.MessageSummary, _ WebhookConfig) error {
	return nil
}
