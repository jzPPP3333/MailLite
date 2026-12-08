//go:build !darwin

package notify

import (
	"errors"

	"mailbox-hub/internal/store"
)

func SendDesktopNotifications(_ []store.MessageSummary, _ bool, _ bool) {}

func SendDesktopNotificationsChecked(_ []store.MessageSummary, _ bool, _ bool) error {
	return nil
}

func OpenSystemNotificationSettings() error {
	return errors.New("当前服务端操作系统不支持直接打开 macOS 系统通知设置")
}
