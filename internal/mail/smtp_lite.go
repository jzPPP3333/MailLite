//go:build lite

package mail

import (
	"context"
	"errors"
	"net"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"

	"mailbox-hub/internal/store"
)

var errLiteNoOutboundMail = errors.New("当前运行的是 Lite 纯收件版，已物理移除 SMTP 与待发队列发信模块")

type sentAppendOp struct{}

func (w *AccountWorker) hasPendingSentAppends() bool {
	return false
}

func (w *AccountWorker) flushSentAppendOps(
	_ context.Context,
	_ *imapclient.Client,
	_ net.Conn,
	_ *store.Account,
	sentMailbox string,
) (*imap.SelectData, string, error) {
	return nil, sentMailbox, nil
}

// outboxWorker 在 Lite 纯收件版中为空占位，不启动任何发信投递协程
type outboxWorker struct{}

func newOutboxWorker(_ *Manager) *outboxWorker {
	return nil
}

func (w *outboxWorker) Stop() {}

func (m *Manager) resetAndStartOutboxWorker() error {
	return nil
}

func (m *Manager) WakeupOutboxWorker() {}

// OutgoingAttachment 保持结构体类型兼容（纯收件版不编译 SMTP 发信实现）
type OutgoingAttachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	DataBase64  string `json:"data_base64"`
}

// SendMailInput 保持结构体类型兼容
type SendMailInput struct {
	AccountID        int64                `json:"account_id"`
	IdentityID       int64                `json:"identity_id,omitempty"`
	FromEmail        string               `json:"from_email,omitempty"`
	FromName         string               `json:"from_name,omitempty"`
	ReplyTo          string               `json:"reply_to,omitempty"`
	ExcludeSelf      bool                 `json:"exclude_self,omitempty"`
	To               string               `json:"to"`
	Cc               string               `json:"cc"`
	Bcc              string               `json:"bcc"`
	Subject          string               `json:"subject"`
	TextBody         string               `json:"text_body"`
	ReplyToMsgID     int64                `json:"reply_to_msg_id"`
	ForwardFromMsgID int64                `json:"forward_from_msg_id"`
	Attachments      []OutgoingAttachment `json:"attachments"`
}

// EnqueueOutboxInput 保持结构体类型兼容（纯收件版不支持待发入队）
type EnqueueOutboxInput struct {
	SendMailInput
	UndoWindowSec *int   `json:"undo_window_sec,omitempty"`
	DeliverAt     string `json:"deliver_at,omitempty"`
}

// SendMail 在 Lite 纯收件版中物理禁用 SMTP 发信能力
func (m *Manager) SendMail(_ context.Context, _ SendMailInput) (*store.MessageSummary, error) {
	return nil, errLiteNoOutboundMail
}

// EnqueueOutbox 在 Lite 纯收件版中物理禁用待发队列入队能力
func (m *Manager) EnqueueOutbox(_ context.Context, _ EnqueueOutboxInput) (*store.OutboxItemSummary, error) {
	return nil, errLiteNoOutboundMail
}

// CancelOutbox 在 Lite 纯收件版中物理禁用待发队列投递与撤回
func (m *Manager) CancelOutbox(_ int64) (bool, string, error) {
	return false, "", errLiteNoOutboundMail
}
