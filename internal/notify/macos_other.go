//go:build !darwin

package notify

import "mailbox-hub/internal/store"

func SendDesktopNotifications(_ []store.MessageSummary, _ bool, _ bool) {}
