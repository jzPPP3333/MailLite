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

// OutgoingAttachment 保持结构体类型兼容（Lite 版不编译 net/smtp 发信实现）
type OutgoingAttachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	DataBase64  string `json:"data_base64"`
}

// SendMailInput 保持结构体类型兼容
type SendMailInput struct {
	AccountID        int64                `json:"account_id"`
	To               string               `json:"to"`
	Cc               string               `json:"cc"`
	Bcc              string               `json:"bcc"`
	Subject          string               `json:"subject"`
	TextBody         string               `json:"text_body"`
	ReplyToMsgID     int64                `json:"reply_to_msg_id"`
	ForwardFromMsgID int64                `json:"forward_from_msg_id"`
	Attachments      []OutgoingAttachment `json:"attachments"`
}

// SendMail 在 Lite 纯收件版中物理禁用 SMTP 发信能力
func (m *Manager) SendMail(_ context.Context, _ SendMailInput) (*store.MessageSummary, error) {
	return nil, errors.New("当前运行的是 Lite 纯收件版，已物理移除 SMTP 发信模块")
}
