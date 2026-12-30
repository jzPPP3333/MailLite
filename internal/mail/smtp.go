//go:build !lite

package mail

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	netmail "net/mail"
	"net/smtp"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	gomail "github.com/emersion/go-message/mail"
	"github.com/emersion/go-sasl"

	"mailbox-hub/internal/store"
)

const (
	maxOutgoingAttachmentBytes = 20 * 1024 * 1024
	maxOutgoingAttachmentCount = 50
)

// testSMTPTLSRootCAs 仅供同包单测注入本地自签 SMTP TLS 测试证书池，生产运行态恒为 nil（使用系统根证书池）
var testSMTPTLSRootCAs *x509.CertPool

// SetSMTPTestTLSRootCAs 仅供外部测试包注入本地自签 SMTP TLS 证书池，并返回恢复原值的清理函数。
func SetSMTPTestTLSRootCAs(pool *x509.CertPool) func() {
	prev := testSMTPTLSRootCAs
	testSMTPTLSRootCAs = pool
	return func() { testSMTPTLSRootCAs = prev }
}

// OutgoingAttachment 前端上传的待发送邮件附件
type OutgoingAttachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	DataBase64  string `json:"data_base64"`
}

// SendMailInput 发送、回复或转发邮件参数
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

// InferSMTPTarget 根据邮箱服务商、域名与已配置的 IMAP 主机自动推导最佳 SMTP 主机、端口及是否直连 Implicit TLS (465)
func InferSMTPTarget(provider, email, imapHost string) (host string, port int, implicitTLS bool) {
	p := strings.ToLower(strings.TrimSpace(provider))
	domain := extractEmailDomain(email)
	ih := strings.ToLower(strings.TrimSpace(imapHost))

	// 0. 本地回环桥接（如 Proton Mail Bridge 默认 IMAP 127.0.0.1:1143 -> SMTP 127.0.0.1:1025）
	if ih == "127.0.0.1" || ih == "localhost" || ih == "::1" ||
		domain == "proton.me" || domain == "protonmail.com" || domain == "protonmail.ch" || domain == "pm.me" {
		if ih == "127.0.0.1" || ih == "localhost" || ih == "::1" {
			return ih, 1025, false
		}
		return "127.0.0.1", 1025, false
	}

	switch {
	case p == "gmail" || domain == "gmail.com" || domain == "googlemail.com" || strings.Contains(ih, "gmail.com"):
		return "smtp.gmail.com", 465, true

	case p == "qq" || domain == "qq.com" || domain == "foxmail.com" || domain == "vip.qq.com" || ih == "imap.qq.com":
		return "smtp.qq.com", 465, true
	case p == "exmail_qq" || domain == "exmail.qq.com" || strings.Contains(ih, "exmail.qq.com"):
		return "smtp.exmail.qq.com", 465, true

	case domain == "vip.163.com" || ih == "imap.vip.163.com":
		return "smtp.vip.163.com", 465, true
	case domain == "vip.126.com" || ih == "imap.vip.126.com":
		return "smtp.vip.126.com", 465, true
	case domain == "188.com" || ih == "imap.188.com":
		return "smtp.188.com", 465, true
	case domain == "yeah.net" || ih == "imap.yeah.net":
		return "smtp.yeah.net", 465, true
	case domain == "ym.163.com" || strings.Contains(ih, "ym.163.com"):
		return "smtp.ym.163.com", 465, true
	case domain == "qiye.163.com" || strings.Contains(ih, "qiye.163.com"):
		return "smtp.qiye.163.com", 465, true
	case p == "163" || domain == "163.com" || ih == "imap.163.com":
		return "smtp.163.com", 465, true
	case p == "126" || domain == "126.com" || ih == "imap.126.com":
		return "smtp.126.com", 465, true

	case p == "icloud" || domain == "icloud.com" || domain == "me.com" || domain == "mac.com" || strings.Contains(ih, "mail.me.com"):
		return "smtp.mail.me.com", 587, false

	case p == "linuxdo" || domain == "linux.do" || ih == "mail.linux.do" || strings.HasSuffix(ih, ".linux.do") || ih == "mail.linuxdo.org" || strings.HasSuffix(ih, ".linuxdo.org"):
		return "mail.linux.do", 465, true

	// 微软世纪互联中国版 -> 微软全球个人号 (含多国后缀) -> Microsoft 365 组织号
	case ih == "partner.outlook.cn" || domain == "partner.outlook.cn" || strings.HasSuffix(domain, ".partner.onmschina.cn"):
		return "smtp.partner.outlook.cn", 587, false
	case IsPersonalMicrosoftDomain(domain):
		return "smtp-mail.outlook.com", 587, false
	case p == "outlook" || strings.HasSuffix(domain, ".onmicrosoft.com") ||
		strings.Contains(ih, "office365.com") || strings.Contains(ih, "outlook.office.com") || strings.Contains(ih, "outlook.com"):
		return "smtp.office365.com", 587, false

	// Yahoo 日本与国际版、AOL 严格物理区分
	case domain == "yahoo.co.jp" || domain == "ymail.ne.jp" || strings.Contains(ih, "yahoo.co.jp"):
		return "smtp.mail.yahoo.co.jp", 465, true
	case domain == "aol.com" || domain == "aim.com" || strings.Contains(ih, "aol.com"):
		return "smtp.aol.com", 465, true
	case p == "yahoo" || strings.HasPrefix(domain, "yahoo.") || domain == "ymail.com" || domain == "rocketmail.com" || strings.Contains(ih, "mail.yahoo.com"):
		return "smtp.mail.yahoo.com", 465, true

	case p == "yandex" || strings.HasPrefix(domain, "yandex.") || domain == "ya.ru" || strings.Contains(ih, "yandex."):
		return "smtp.yandex.com", 465, true

	case p == "fastmail" || strings.HasPrefix(domain, "fastmail.") || domain == "messagingengine.com" || strings.Contains(ih, "fastmail.com"):
		return "smtp.fastmail.com", 465, true

	// Zoho 全区域（自动兼容企业版 imappro.zoho.* -> smtppro.zoho.* 与个人版 imap.zoho.* -> smtp.zoho.*）
	case strings.HasPrefix(ih, "imappro.zoho."):
		return "smtppro." + strings.TrimPrefix(ih, "imappro."), 465, true
	case strings.HasPrefix(ih, "imap.zoho."):
		return "smtp." + strings.TrimPrefix(ih, "imap."), 465, true
	case domain == "zoho.com.cn" || domain == "zohomail.cn":
		return "smtp.zoho.com.cn", 465, true
	case domain == "zoho.eu" || domain == "zohomail.eu":
		return "smtp.zoho.eu", 465, true
	case domain == "zoho.in" || domain == "zohomail.in":
		return "smtp.zoho.in", 465, true
	case domain == "zoho.com.au" || domain == "zohomail.com.au":
		return "smtp.zoho.com.au", 465, true
	case domain == "zoho.jp" || domain == "zohomail.jp":
		return "smtp.zoho.jp", 465, true
	case p == "zoho" || domain == "zoho.com" || domain == "zohomail.com":
		return "smtp.zoho.com", 465, true

	// 飞书国内版 vs 海外 Lark
	case domain == "larksuite.com" || strings.Contains(ih, "larksuite.com"):
		return "smtp.larksuite.com", 465, true
	case p == "feishu" || domain == "feishu.cn" || strings.Contains(ih, "feishu.cn"):
		return "smtp.feishu.cn", 465, true

	// 阿里企业邮 vs 阿里云个人邮
	case domain == "aliyun.com" && !strings.Contains(ih, "qiye.aliyun.com"):
		return "smtp.aliyun.com", 465, true
	case p == "aliyun_qiye" || domain == "qiye.aliyun.com" || strings.Contains(ih, "qiye.aliyun.com"):
		return "smtp.qiye.aliyun.com", 465, true

	// WEB.DE 官方要求 587 STARTTLS
	case domain == "web.de" || ih == "imap.web.de":
		return "smtp.web.de", 587, false

	default:
		if strings.HasPrefix(ih, "imap.") {
			return "smtp." + strings.TrimPrefix(ih, "imap."), 465, true
		}
		if domain != "" {
			return "smtp." + domain, 465, true
		}
		return ih, 465, true
	}
}

// accountHasExternalSMTPConfig 判断账号是否显式配置了独立第三方 SMTP 主机或独立 SMTP 密码；
// 微软官方 SMTP 端点（smtp.office365.com 等）不算外部 SMTP，仍允许走 Graph 443 发信。
func accountHasExternalSMTPConfig(acc *store.Account) bool {
	if acc == nil {
		return false
	}
	return !isMicrosoftOfficialSMTPHost(acc.SMTPHost) || strings.TrimSpace(acc.EncryptedSMTPPassword) != ""
}

// isMicrosoftOfficialSMTPHost 判断 SMTPHost 是否为空或微软官方 Outlook/Microsoft 365 SMTP 端点。
func isMicrosoftOfficialSMTPHost(host string) bool {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "", "smtp.office365.com", "smtp-mail.outlook.com", "smtp.outlook.com", "smtp.partner.outlook.cn":
		return true
	default:
		return false
	}
}

// ResolveAccountSMTPTarget 优先应用账号自定义 SMTPHost/SMTPPort 覆盖，未配置时零门槛回退 InferSMTPTarget 自动推导
func ResolveAccountSMTPTarget(acc *store.Account) (host string, port int, implicitTLS bool) {
	if acc == nil {
		return "", 465, true
	}
	customHost := strings.TrimSpace(acc.SMTPHost)
	if customHost != "" {
		port = acc.SMTPPort
		if port <= 0 {
			port = 465
		}
		return customHost, port, port == 465
	}
	host, port, implicitTLS = InferSMTPTarget(acc.Provider, acc.Email, acc.IMAPHost)
	if acc.SMTPPort > 0 {
		port = acc.SMTPPort
		implicitTLS = port == 465
	}
	return host, port, implicitTLS
}

func collectUniqueRecipientEmails(lists ...[]*netmail.Address) []string {
	seen := make(map[string]struct{})
	var out []string
	for _, list := range lists {
		for _, item := range list {
			if item == nil {
				continue
			}
			addr := strings.TrimSpace(item.Address)
			if addr == "" {
				continue
			}
			key := strings.ToLower(addr)
			if _, dup := seen[key]; dup {
				continue
			}
			seen[key] = struct{}{}
			out = append(out, addr)
		}
	}
	return out
}

// loginFallbackAuth 同时兼容标准 PLAIN 与微软/企业邮局常见的 LOGIN 认证机制
type loginFallbackAuth struct {
	username string
	password string
	host     string
}

func saslPlainStart(username, password string) (string, []byte, error) {
	return sasl.NewPlainClient("", username, password).Start()
}

func (a *loginFallbackAuth) Start(server *smtp.ServerInfo) (string, []byte, error) {
	isLocalHost := a.host == "localhost" || a.host == "127.0.0.1" || a.host == "::1"
	if !server.TLS && !isLocalHost {
		return "", nil, errors.New("拒绝在非加密 SMTP 连接上发送凭证")
	}
	for _, mech := range server.Auth {
		if strings.EqualFold(mech, sasl.Plain) {
			return saslPlainStart(a.username, a.password)
		}
	}
	for _, mech := range server.Auth {
		if strings.EqualFold(mech, "LOGIN") {
			return "LOGIN", []byte(a.username), nil
		}
	}
	return saslPlainStart(a.username, a.password)
}

func (a *loginFallbackAuth) Next(fromServer []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	prompt := strings.ToLower(strings.TrimSpace(string(fromServer)))
	if strings.Contains(prompt, "user") || strings.Contains(prompt, "login") {
		return []byte(a.username), nil
	}
	if strings.Contains(prompt, "pass") {
		return []byte(a.password), nil
	}
	return nil, nil
}

// xoauth2SMTPAuth 实现基于 XOAUTH2 SASL 机制的 SMTP 认证（用于 Outlook / Microsoft 365 OAuth2 发信）
type xoauth2SMTPAuth struct {
	username      string
	accessToken   string
	host          string
	done          bool
	lastChallenge string
}

func (a *xoauth2SMTPAuth) Start(server *smtp.ServerInfo) (string, []byte, error) {
	isLocalHost := a.host == "localhost" || a.host == "127.0.0.1" || a.host == "::1"
	if !server.TLS && !isLocalHost {
		return "", nil, errors.New("拒绝在非加密 SMTP 连接上发送 OAuth2 令牌")
	}
	supportsXOAuth2 := len(server.Auth) == 0
	for _, mech := range server.Auth {
		if strings.EqualFold(mech, "XOAUTH2") {
			supportsXOAuth2 = true
			break
		}
	}
	if !supportsXOAuth2 {
		return "", nil, fmt.Errorf("SMTP 服务器未启用 XOAUTH2 认证（服务器支持: %s）", strings.Join(server.Auth, ", "))
	}
	ir := fmt.Sprintf("user=%s\x01auth=Bearer %s\x01\x01", a.username, a.accessToken)
	return "XOAUTH2", []byte(ir), nil
}

func (a *xoauth2SMTPAuth) Next(fromServer []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	if a.done {
		return nil, errors.New("SMTP XOAUTH2 服务器返回了多余的质询")
	}
	a.done = true
	if len(fromServer) > 0 {
		a.lastChallenge = strings.TrimSpace(string(fromServer))
	}
	// 发送空行以接收服务器最终的 535 响应文本，保持 SMTP 会话状态同步
	return []byte{}, nil
}

type preparedOutgoingMail struct {
	acc         *store.Account
	identity    *ResolvedOutboundIdentity
	toList      []*netmail.Address
	ccList      []*netmail.Address
	bccList     []*netmail.Address
	rcptEmails  []string
	toPlain     string
	ccPlain     string
	subject     string
	bodyText    string
	inReplyTo   string
	references  string
	now         time.Time
	attachments []smtpAttachment
}

// prepareOutgoingMail 完成收件人/身份解析、线程头推导与附件准备；outbox 投递时直接注入已解密的流式附件
func (m *Manager) prepareOutgoingMail(ctx context.Context, in SendMailInput, providedAtts []smtpAttachment, useProvidedAtts bool, frozenIdentity *ResolvedOutboundIdentity) (*preparedOutgoingMail, error) {
	if in.AccountID <= 0 {
		return nil, errors.New("请选择发件邮箱账号")
	}
	toList, err := ParseRecipientAddresses(in.To)
	if err != nil || len(toList) == 0 {
		return nil, errors.New("请输入有效的收件人邮箱地址")
	}
	ccList, err := ParseRecipientAddresses(in.Cc)
	if err != nil {
		return nil, errors.New("请输入有效的抄送 (Cc) 邮箱地址")
	}
	bccList, err := ParseRecipientAddresses(in.Bcc)
	if err != nil {
		return nil, errors.New("请输入有效的密送 (Bcc) 邮箱地址")
	}

	acc, err := m.store.GetAccount(in.AccountID)
	if err != nil {
		return nil, err
	}
	resolvedIdentity := frozenIdentity
	if resolvedIdentity == nil {
		resolvedIdentity, err = ResolveOutboundIdentity(acc, in)
		if err != nil {
			return nil, err
		}
	}

	if in.ExcludeSelf {
		ownedEmails, ownedDomains, ownErr := m.store.ListOwnedAddressesAndCatchalls()
		if ownErr != nil {
			return nil, fmt.Errorf("读取自有发件地址失败: %w", ownErr)
		}
		isOwnedAddress := func(raw string) bool {
			addr := strings.ToLower(strings.TrimSpace(raw))
			if addr == "" {
				return false
			}
			if _, ok := ownedEmails[addr]; ok {
				return true
			}
			if at := strings.LastIndexByte(addr, '@'); at >= 0 && at+1 < len(addr) {
				_, ok := ownedDomains[addr[at+1:]]
				return ok
			}
			return false
		}
		filterOwned := func(list []*netmail.Address) []*netmail.Address {
			out := make([]*netmail.Address, 0, len(list))
			for _, item := range list {
				if item == nil || isOwnedAddress(item.Address) {
					continue
				}
				out = append(out, item)
			}
			return out
		}
		if len(ccList) > 0 {
			ccList = filterOwned(ccList)
		}
		if len(toList) > 1 {
			if filtered := filterOwned(toList); len(filtered) > 0 {
				toList = filtered
			}
		}
	}

	rcptEmails := collectUniqueRecipientEmails(toList, ccList, bccList)
	if len(rcptEmails) == 0 {
		return nil, errors.New("请输入有效的收件人邮箱地址")
	}
	toPlain := ExtractPlainEmails(toList)
	ccPlain := ExtractPlainEmails(ccList)

	bodyText := strings.TrimSpace(in.TextBody)
	subject := strings.TrimSpace(in.Subject)
	attCount := len(in.Attachments)
	if useProvidedAtts {
		attCount = len(providedAtts)
	}
	if subject == "" && bodyText == "" && attCount == 0 && in.ForwardFromMsgID <= 0 && in.ReplyToMsgID <= 0 {
		return nil, errors.New("请填写邮件主题")
	}

	var inReplyTo, references string
	if in.ReplyToMsgID > 0 {
		if orig, gErr := m.store.GetMessage(in.ReplyToMsgID); gErr == nil && orig != nil {
			inReplyTo, references = BuildReplyThreadHeaders(orig.MessageID, orig.InReplyTo, orig.References)
			if subject == "" && strings.TrimSpace(orig.Subject) != "" {
				if strings.HasPrefix(strings.ToLower(orig.Subject), "re:") {
					subject = orig.Subject
				} else {
					subject = "Re: " + orig.Subject
				}
			}
		}
	}

	now := time.Now()
	var preparedAtts []smtpAttachment
	if useProvidedAtts {
		preparedAtts = providedAtts
	} else {
		if len(in.Attachments) > maxOutgoingAttachmentCount {
			return nil, fmt.Errorf("单封邮件最多允许添加 %d 个附件", maxOutgoingAttachmentCount)
		}
		seenFilenames := make(map[string]bool)
		totalAttBytes := 0

		for idx, att := range in.Attachments {
			b64 := strings.TrimSpace(att.DataBase64)
			if comma := strings.IndexByte(b64, ','); comma >= 0 && strings.Contains(b64[:comma], "base64") {
				b64 = b64[comma+1:]
			}
			rawBytes, decErr := base64.StdEncoding.DecodeString(b64)
			if decErr != nil {
				return nil, fmt.Errorf("解析附件 %q 失败: %w", att.Filename, decErr)
			}
			if len(rawBytes) > maxOutgoingAttachmentBytes {
				return nil, fmt.Errorf("单个附件 %q 超过 20MB 限制", att.Filename)
			}
			totalAttBytes += len(rawBytes)
			if totalAttBytes > maxOutgoingAttachmentBytes {
				return nil, errors.New("邮件附件总大小超过 20MB 限制")
			}
			fn := cleanMIMEHeaderValue(sanitizeFilename(att.Filename))
			if fn == "" {
				fn = fmt.Sprintf("file_%d.bin", idx+1)
			}
			ct := sanitizeAttachmentContentType(att.ContentType)
			seenFilenames[strings.ToLower(fn)] = true

			preparedAtts = append(preparedAtts, smtpAttachment{
				filename:    fn,
				contentType: ct,
				raw:         rawBytes,
				size:        int64(len(rawBytes)),
			})
		}

		if in.ForwardFromMsgID > 0 {
			orig, gErr := m.store.GetMessage(in.ForwardFromMsgID)
			if gErr != nil {
				return nil, fmt.Errorf("读取待转发原邮件失败: %w", gErr)
			}
			if subject == "" && strings.TrimSpace(orig.Subject) != "" {
				lowerOrigSubj := strings.ToLower(strings.TrimSpace(orig.Subject))
				if strings.HasPrefix(lowerOrigSubj, "fwd:") || strings.HasPrefix(lowerOrigSubj, "fw:") {
					subject = orig.Subject
				} else {
					subject = "Fwd: " + orig.Subject
				}
			}
			for idx, origAtt := range orig.Attachments {
				if origAtt.IsInline {
					continue
				}
				fn := cleanMIMEHeaderValue(sanitizeFilename(origAtt.Filename))
				if fn == "" {
					fn = fmt.Sprintf("forwarded_%d.bin", idx+1)
				}
				if seenFilenames[strings.ToLower(fn)] {
					continue
				}
				if len(preparedAtts) >= maxOutgoingAttachmentCount {
					return nil, fmt.Errorf("单封邮件最多允许添加 %d 个附件", maxOutgoingAttachmentCount)
				}
				if origAtt.Size > maxOutgoingAttachmentBytes || totalAttBytes+int(origAtt.Size) > maxOutgoingAttachmentBytes {
					return nil, errors.New("邮件附件总大小超过 20MB 限制")
				}
				attCopy := origAtt
				localPath, fErr := m.FetchAttachmentOnDemand(ctx, &attCopy)
				if fErr != nil {
					return nil, fmt.Errorf("读取转发原信附件 %q 失败: %w", fn, fErr)
				}
				info, sErr := os.Stat(localPath)
				if sErr != nil {
					return nil, fmt.Errorf("读取转发原信附件 %q 本地文件失败: %w", fn, sErr)
				}
				fileSize := info.Size()
				if fileSize > maxOutgoingAttachmentBytes || totalAttBytes+int(fileSize) > maxOutgoingAttachmentBytes {
					return nil, errors.New("邮件附件总大小超过 20MB 限制")
				}
				probe, oErr := os.Open(localPath)
				if oErr != nil {
					return nil, fmt.Errorf("读取转发原信附件 %q 本地文件失败: %w", fn, oErr)
				}
				_ = probe.Close()
				totalAttBytes += int(fileSize)
				seenFilenames[strings.ToLower(fn)] = true
				pathForOpen := localPath
				preparedAtts = append(preparedAtts, smtpAttachment{
					filename:    fn,
					contentType: sanitizeAttachmentContentType(origAtt.ContentType),
					localPath:   pathForOpen,
					size:        fileSize,
					openReader: func() (io.ReadCloser, error) {
						return os.Open(pathForOpen)
					},
				})
			}
		}
	}

	if subject == "" && bodyText == "" && len(preparedAtts) == 0 {
		return nil, errors.New("请填写邮件主题")
	}
	if subject == "" {
		runes := []rune(strings.ReplaceAll(bodyText, "\n", " "))
		if len(runes) > 28 {
			subject = string(runes[:28]) + "…"
		} else if len(runes) > 0 {
			subject = string(runes)
		} else {
			subject = "来自 TeleMail 的消息"
		}
	}

	return &preparedOutgoingMail{
		acc:         acc,
		identity:    resolvedIdentity,
		toList:      toList,
		ccList:      ccList,
		bccList:     bccList,
		rcptEmails:  rcptEmails,
		toPlain:     toPlain,
		ccPlain:     ccPlain,
		subject:     subject,
		bodyText:    bodyText,
		inReplyTo:   inReplyTo,
		references:  references,
		now:         now,
		attachments: preparedAtts,
	}, nil
}

// SendMail 复用账号已存授权码与代理分流规则通过 SMTP 发送邮件，并将已发邮件落库同步到气泡流
func (m *Manager) SendMail(ctx context.Context, in SendMailInput) (*store.MessageSummary, error) {
	p, err := m.prepareOutgoingMail(ctx, in, nil, false, nil)
	if err != nil {
		return nil, err
	}
	return m.dispatchPreparedMail(ctx, p, in)
}

// dispatchPreparedMail 复用同一套 SMTP / Microsoft Graph 投递、已发附件落盘与广播逻辑
func (m *Manager) dispatchPreparedMail(ctx context.Context, p *preparedOutgoingMail, in SendMailInput) (*store.MessageSummary, error) {
	acc := p.acc
	resolvedIdentity := p.identity
	toList := p.toList
	ccList := p.ccList
	bccList := p.bccList
	rcptEmails := p.rcptEmails
	toPlain := p.toPlain
	ccPlain := p.ccPlain
	bodyText := p.bodyText
	subject := p.subject
	inReplyTo := p.inReplyTo
	references := p.references
	preparedAtts := p.attachments
	now := p.now

	smtpUsername := strings.TrimSpace(acc.SMTPUsername)
	hasDedicatedSMTPPwd := strings.TrimSpace(acc.EncryptedSMTPPassword) != ""
	isOAuth := acc.AuthType == store.AuthTypeOAuth2
	isMSGraph := isOAuth && isMicrosoftOAuthAccount(acc)
	// 用户显式配置了独立第三方 SMTP 主机或独立 SMTP 密码时保持外部 SMTP 解耦语义，不被 Graph 通道绕过或静默回落
	hasExternalSMTPConfig := accountHasExternalSMTPConfig(acc)
	preferGraph := isMSGraph && !hasExternalSMTPConfig && strings.EqualFold(strings.TrimSpace(acc.PreferredTransport), "graph")
	useOAuthSMTP := isOAuth && !hasDedicatedSMTPPwd
	authUsername := strings.TrimSpace(acc.Email)
	if smtpUsername != "" {
		authUsername = smtpUsername
		if isOAuth && strings.TrimSpace(acc.SMTPHost) != "" && strings.TrimSpace(acc.EncryptedPassword) != "" {
			useOAuthSMTP = false
		}
	}
	smtpAuthType := store.AuthTypePassword
	if useOAuthSMTP {
		smtpAuthType = store.AuthTypeOAuth2
	}
	var pwd, oauthToken string
	var err error
	if preferGraph {
		// 显式 Graph 传输只使用 Graph 受众令牌，绝不在发信前额外请求 Outlook IMAP 令牌或解密 SMTP 凭据
	} else if useOAuthSMTP {
		oauthToken, _, err = m.GetValidOAuthAccessToken(ctx, acc, false)
		if err != nil {
			return nil, fmt.Errorf("获取发件账号 OAuth2 访问令牌失败: %w", err)
		}
	} else {
		pwd, err = m.store.DecryptAccountSMTPPassword(acc)
		if err != nil {
			return nil, fmt.Errorf("解密发件账号凭证失败: %w", err)
		}
	}

	msgIDHeader := generateMessageID(resolvedIdentity.Email)
	var replyToAddrs []*netmail.Address
	if strings.TrimSpace(resolvedIdentity.ReplyTo) != "" {
		if parsed, pErr := netmail.ParseAddress(resolvedIdentity.ReplyTo); pErr == nil {
			replyToAddrs = []*netmail.Address{parsed}
		}
	}
	mimeOpts := outgoingMIMEOptions{
		fromName:    resolvedIdentity.DisplayName,
		fromEmail:   resolvedIdentity.Email,
		to:          toList,
		cc:          ccList,
		bcc:         bccList,
		replyTo:     replyToAddrs,
		subject:     subject,
		textBody:    bodyText,
		messageID:   msgIDHeader,
		inReplyTo:   inReplyTo,
		references:  references,
		date:        now,
		attachments: preparedAtts,
	}

	var rawSize int64
	writeMIMETo := func(dst io.Writer) error {
		cw := &countingWriter{w: dst}
		if wErr := writeOutgoingMIME(cw, mimeOpts); wErr != nil {
			return wErr
		}
		rawSize = cw.n
		return nil
	}

	settings, _ := m.store.GetSettings()
	proxyUsed := ResolveEffectiveProxy(acc.ProxyMode, acc.CustomProxy, settings.GlobalProxy)
	smtpHost, smtpPort, implicitTLS := ResolveAccountSMTPTarget(acc)
	isDemoSandbox := store.IsDemoAccount(acc) && strings.EqualFold(strings.TrimSpace(acc.SMTPHost), store.DemoSandboxSMTPHost)
	sentViaGraph := false
	var rawMIMEForGraph []byte

	sendViaGraph := func() error {
		toEmails := addressesToEmails(toList)
		ccEmails := addressesToEmails(ccList)
		bccEmails := addressesToEmails(bccList)
		replyToEmails := []string{}
		if strings.TrimSpace(resolvedIdentity.ReplyTo) != "" {
			replyToEmails = append(replyToEmails, resolvedIdentity.ReplyTo)
		}
		graphAtts := make([]graphOutgoingAttachment, 0, len(preparedAtts))
		for _, pa := range preparedAtts {
			graphAtts = append(graphAtts, graphOutgoingAttachment{
				filename:     pa.filename,
				contentType:  pa.contentType,
				raw:          pa.raw,
				localPath:    pa.localPath,
				size:         pa.byteSize(),
				openReaderAt: pa.openReaderAt,
			})
		}
		// Graph MIME 模式完全依赖报文头决定投递目标，只在进行 Graph 提交的临时副本中写入 Bcc，
		// 既保证密送收件人实际投递，又不让 SMTP / 已发送回写 / IMAP 原信路径泄漏 Bcc 头
		graphMimeOpts := mimeOpts
		graphMimeOpts.includeBcc = true
		if len(rawMIMEForGraph) == 0 && graphMimeOpts.estimatedEncodedSize() <= graphSendMIMEMaxBytes {
			if rendered, rErr := renderOutgoingMIME(graphMimeOpts); rErr == nil {
				rawMIMEForGraph = rendered
			}
		}
		return m.sendMailViaMicrosoftGraph(ctx, acc, graphSendParams{
			fromEmail:   resolvedIdentity.Email,
			fromName:    resolvedIdentity.DisplayName,
			replyTo:     replyToEmails,
			subject:     subject,
			textBody:    bodyText,
			to:          toEmails,
			cc:          ccEmails,
			bcc:         bccEmails,
			inReplyTo:   inReplyTo,
			references:  references,
			attachments: graphAtts,
			rawMIME:     rawMIMEForGraph,
		})
	}

	var smtpErr error
	if preferGraph {
		// 用户显式选择 Graph 传输：直接走 443 HTTPS 发信，不再尝试可能被封禁的 465/587 SMTP AUTH
		if err := sendViaGraph(); err != nil {
			return nil, fmt.Errorf("Microsoft Graph 发送失败: %w", err)
		}
		sentViaGraph = true
	} else if !isDemoSandbox {
		sendOnce := func(secretOrToken string) error {
			return dialAndSendSMTPWithAuth(ctx, smtpHost, smtpPort, implicitTLS, proxyUsed, authUsername, resolvedIdentity.Email, smtpAuthType, secretOrToken, rcptEmails, writeMIMETo)
		}

		if err := sendOnce(func() string {
			if useOAuthSMTP {
				return oauthToken
			}
			return pwd
		}()); err != nil {
			if useOAuthSMTP && ctx.Err() == nil && !IsBasicAuthDisabled(err) && isLikelyOAuthSMTPAuthError(err) {
				if freshTok, _, fErr := m.GetValidOAuthAccessToken(ctx, acc, true); fErr == nil && freshTok != "" {
					oauthToken = freshTok
					err = sendOnce(freshTok)
				}
			}
			if err != nil {
				// 若用户未显式锁死 SMTP 端口且默认 465 直连在网络/TLS 建连阶段失败（排除明确密码错误避免二次撞库），自动回退一次 587 STARTTLS
				if acc.SMTPPort <= 0 && implicitTLS && smtpPort == 465 && !IsAuthFailure(err) && ctx.Err() == nil {
					cred := pwd
					if useOAuthSMTP {
						cred = oauthToken
					}
					if err2 := dialAndSendSMTPWithAuth(ctx, smtpHost, 587, false, proxyUsed, authUsername, resolvedIdentity.Email, smtpAuthType, cred, rcptEmails, writeMIMETo); err2 != nil {
						smtpErr = fmt.Errorf("SMTP 发送失败 (%s:465/587): %w", smtpHost, err)
					}
				} else {
					smtpErr = fmt.Errorf("SMTP 发送失败 (%s:%d): %w", smtpHost, smtpPort, err)
				}
			}
		}
	}
	if smtpErr != nil {
		if isMSGraph && !hasExternalSMTPConfig && ctx.Err() == nil {
			// Microsoft OAuth2 账号 SMTP 端口被代理封锁或 SMTP AUTH 被禁用时，自动切换 443 Graph 发信
			if gErr := sendViaGraph(); gErr != nil {
				return nil, fmt.Errorf("%v；Microsoft Graph 443 发信回退也失败: %w", smtpErr, gErr)
			}
			sentViaGraph = true
		} else {
			return nil, smtpErr
		}
	}

	if rawSize == 0 {
		if len(rawMIMEForGraph) > 0 {
			rawSize = int64(len(rawMIMEForGraph))
		} else {
			counter := &countingWriter{w: io.Discard}
			if cErr := writeOutgoingMIME(counter, mimeOpts); cErr == nil {
				rawSize = counter.n
			}
		}
	}

	// 仅在 SMTP 发送成功后再将附件缓存落盘；若后续写库失败则回滚清理本次写入的附件
	var writtenPaths []string
	if m.attachmentsDir != "" && len(preparedAtts) > 0 {
		subDir := filepath.Join(m.attachmentsDir, fmt.Sprintf("acc_%d_sent", acc.ID))
		if mkErr := os.MkdirAll(subDir, 0o700); mkErr == nil {
			for idx := range preparedAtts {
				savedPath := filepath.Join(subDir, fmt.Sprintf("%d_%d_%s", now.UnixNano(), idx+1, preparedAtts[idx].filename))
				if wErr := saveAttachmentToFile(savedPath, preparedAtts[idx]); wErr == nil {
					preparedAtts[idx].localPath = savedPath
					writtenPaths = append(writtenPaths, savedPath)
				}
			}
		}
	}

	var storeAtts []store.Attachment
	for idx, pa := range preparedAtts {
		storeAtts = append(storeAtts, store.Attachment{
			PartID:      strconv.Itoa(idx + 2),
			Filename:    pa.filename,
			ContentType: pa.contentType,
			Size:        pa.byteSize(),
			LocalPath:   pa.localPath,
		})
	}

	snippet := buildSnippet(bodyText, "")
	summary, err := m.store.SaveOutboundMessage(store.MessageInsert{
		AccountID:      acc.ID,
		MessageID:      strings.Trim(msgIDHeader, "<>"),
		Subject:        subject,
		FromName:       resolvedIdentity.DisplayName,
		FromAddress:    resolvedIdentity.Email,
		ToAddress:      toPlain,
		CcAddress:      ccPlain,
		ReplyTo:        resolvedIdentity.ReplyTo,
		InReplyTo:      inReplyTo,
		References:     references,
		ReceivedAt:     now,
		Snippet:        snippet,
		TextBody:       bodyText,
		HasAttachments: len(storeAtts) > 0,
		RawSize:        rawSize,
		Attachments:    storeAtts,
	})
	if err != nil {
		for _, p := range writtenPaths {
			_ = os.Remove(p)
		}
		return nil, err
	}

	m.hub.Broadcast("new_message", *summary)
	if updatedAcc, aErr := m.store.GetAccount(acc.ID); aErr == nil {
		m.DecorateAccount(updatedAcc)
		m.hub.Broadcast("account_updated", updatedAcc)
	}
	if counts, cErr := m.store.GetOverviewCounts(); cErr == nil {
		m.hub.Broadcast("overview_counts", counts)
	}

	// 异步将本次发出的 RFC822 MIME 原信幂等同步回远端邮箱的「已发送」文件夹（示例沙箱账号跳过远端回写）
	// 经 Microsoft Graph 发出的邮件已由微软服务端自动存入 SentItems，严禁再走 IMAP Sent 二次回写
	if !isDemoSandbox && !sentViaGraph {
		if isAlwaysAutoSavedSMTP(acc, smtpHost) {
			m.enqueueOrRunSentAppend(acc, summary.ID, summary.MessageID, []byte{'\n'}, now, smtpHost)
		} else if appendMIME, rErr := renderOutgoingMIME(mimeOpts); rErr == nil && len(appendMIME) > 0 {
			m.enqueueOrRunSentAppend(acc, summary.ID, summary.MessageID, appendMIME, now, smtpHost)
		}
	}
	return summary, nil
}

func isLikelyOAuthSMTPAuthError(err error) bool {
	if err == nil {
		return false
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "535") ||
		strings.Contains(lower, "xoauth2") ||
		strings.Contains(lower, "authentication unsuccessful") ||
		strings.Contains(lower, "invalid credentials")
}

func dialAndSendSMTP(
	ctx context.Context,
	host string,
	port int,
	implicitTLS bool,
	proxyURL string,
	fromEmail string,
	password string,
	rcptEmails []string,
	rawMIME []byte,
) error {
	return dialAndSendSMTPWithAuth(ctx, host, port, implicitTLS, proxyURL, fromEmail, fromEmail, store.AuthTypePassword, password, rcptEmails, func(w io.Writer) error {
		_, err := w.Write(rawMIME)
		return err
	})
}

func dialAndSendSMTPWithAuth(
	ctx context.Context,
	host string,
	port int,
	implicitTLS bool,
	proxyURL string,
	authUsername string,
	envelopeFrom string,
	authType string,
	secretOrToken string,
	rcptEmails []string,
	writeMIME func(io.Writer) error,
) error {
	sendCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	targetAddr := net.JoinHostPort(host, strconv.Itoa(port))
	rawConn, err := dialRawOrProxy(sendCtx, targetAddr, proxyURL)
	if err != nil {
		return err
	}
	_ = rawConn.SetDeadline(time.Now().Add(25 * time.Second))

	tlsCfg := &tls.Config{
		ServerName: host,
		MinVersion: tls.VersionTLS12,
		RootCAs:    testSMTPTLSRootCAs,
	}

	var client *smtp.Client
	if implicitTLS {
		tlsConn := tls.Client(rawConn, tlsCfg)
		if err := tlsConn.HandshakeContext(sendCtx); err != nil {
			_ = rawConn.Close()
			return fmt.Errorf("SMTP TLS 握手失败: %w", err)
		}
		client, err = smtp.NewClient(tlsConn, host)
		if err != nil {
			_ = tlsConn.Close()
			return err
		}
	} else {
		client, err = smtp.NewClient(rawConn, host)
		if err != nil {
			_ = rawConn.Close()
			return err
		}
		if ok, _ := client.Extension("STARTTLS"); ok {
			if err := client.StartTLS(tlsCfg); err != nil {
				_ = client.Close()
				return fmt.Errorf("SMTP STARTTLS 升级失败: %w", err)
			}
		} else if host != "localhost" && host != "127.0.0.1" && host != "::1" {
			_ = client.Close()
			return errors.New("SMTP 服务器未启用 STARTTLS 加密，拒绝明文传输邮箱凭证")
		}
	}
	defer func() { _ = client.Close() }()

	var auth smtp.Auth
	var xoAuth *xoauth2SMTPAuth
	if authType == store.AuthTypeOAuth2 {
		xoAuth = &xoauth2SMTPAuth{
			username:    authUsername,
			accessToken: secretOrToken,
			host:        host,
		}
		auth = xoAuth
	} else {
		auth = &loginFallbackAuth{
			username: authUsername,
			password: secretOrToken,
			host:     host,
		}
	}
	if err := client.Auth(auth); err != nil {
		if xoAuth != nil && xoAuth.lastChallenge != "" {
			err = fmt.Errorf("%w (XOAUTH2: %s)", err, xoAuth.lastChallenge)
		}
		if IsBasicAuthDisabled(err) {
			if authType == store.AuthTypeOAuth2 {
				return fmt.Errorf("SMTP 发信受限：微软当前已禁用该账号的 SMTP AUTH（部分个人 Outlook 或未开启 SMTP AUTH 的企业邮箱会返回此限制；IMAP 收信仍可正常使用）: %w", err)
			}
			return fmt.Errorf("SMTP 认证失败：邮件服务器已停用基本认证（Basic Auth / 应用密码不可用，需 OAuth2）: %w", err)
		}
		if authType == store.AuthTypeOAuth2 && strings.Contains(strings.ToLower(err.Error()), "535") {
			return fmt.Errorf("SMTP XOAUTH2 认证失败（若该账号原从 Lite 版或仅 IMAP 授权导入，请编辑账号重新授权并包含 SMTP.Send 权限）: %w", err)
		}
		return fmt.Errorf("SMTP 认证失败: %w", err)
	}
	if err := client.Mail(envelopeFrom); err != nil {
		return err
	}
	for _, rcpt := range rcptEmails {
		if err := client.Rcpt(rcpt); err != nil {
			return err
		}
	}
	wc, err := client.Data()
	if err != nil {
		return err
	}
	if err := writeMIME(wc); err != nil {
		// 加密附件解密鉴权失败等写入异常时直接断开连接，绝不发送 DATA 终止符避免残缺邮件被服务端接收
		return err
	}
	if err := wc.Close(); err != nil {
		return err
	}
	_ = client.Quit()
	return nil
}

type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

func addressesToEmails(list []*netmail.Address) []string {
	out := make([]string, 0, len(list))
	for _, item := range list {
		if item == nil {
			continue
		}
		if addr := strings.TrimSpace(item.Address); addr != "" {
			out = append(out, addr)
		}
	}
	return out
}

func generateMessageID(fromEmail string) string {
	var b [10]byte
	_, _ = rand.Read(b[:])
	domain := "mailbox-hub.local"
	if at := strings.LastIndexByte(fromEmail, '@'); at >= 0 && at+1 < len(fromEmail) {
		domain = fromEmail[at+1:]
	}
	return fmt.Sprintf("<%d.%s@%s>", time.Now().UnixNano(), hex.EncodeToString(b[:]), domain)
}

type smtpAttachment struct {
	filename     string
	contentType  string
	raw          []byte
	localPath    string
	size         int64
	openReader   func() (io.ReadCloser, error)
	openReaderAt func() (io.ReaderAt, io.Closer, int64, error)
}

type byteSliceReader struct {
	b   []byte
	off int
}

func (r *byteSliceReader) Read(p []byte) (int, error) {
	if r.off >= len(r.b) {
		return 0, io.EOF
	}
	n := copy(p, r.b[r.off:])
	r.off += n
	return n, nil
}

func (a smtpAttachment) byteSize() int64 {
	if a.size > 0 {
		return a.size
	}
	if a.raw != nil {
		return int64(len(a.raw))
	}
	if a.localPath != "" {
		if info, err := os.Stat(a.localPath); err == nil {
			return info.Size()
		}
	}
	return 0
}

func (a smtpAttachment) open() (io.ReadCloser, error) {
	if a.openReader != nil {
		return a.openReader()
	}
	if a.localPath != "" {
		return os.Open(a.localPath)
	}
	return io.NopCloser(&byteSliceReader{b: a.raw}), nil
}

func saveAttachmentToFile(path string, att smtpAttachment) error {
	r, err := att.open()
	if err != nil {
		return err
	}
	defer r.Close()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(f, r)
	closeErr := f.Close()
	if copyErr != nil {
		_ = os.Remove(path)
		return copyErr
	}
	if closeErr != nil {
		_ = os.Remove(path)
		return closeErr
	}
	return nil
}

func cleanMIMEHeaderValue(v string) string {
	v = strings.ReplaceAll(v, "\r", "")
	v = strings.ReplaceAll(v, "\n", "")
	return strings.TrimSpace(v)
}

// sanitizeAttachmentContentType 清洗并校验附件 MIME 类型，防止 \r\n 头注入或恶意参数污染，非法值一律兜底 application/octet-stream
func sanitizeAttachmentContentType(raw string) string {
	if strings.ContainsAny(raw, "\r\n") {
		// 检测到 CR/LF 头注入特征时先彻底剔除换行再校验；仅保留规范 mediaType，防止携带伪造头字段
		cleaned := cleanMIMEHeaderValue(raw)
		if mediaType, _, err := mime.ParseMediaType(cleaned); err == nil && strings.Contains(mediaType, "/") {
			// 若原始串在换行后附带了额外头部文本（例如 "text/plain\r\nBcc: a@b.com"），拒绝直接放行
			firstLine := raw
			if idx := strings.IndexAny(firstLine, "\r\n"); idx >= 0 {
				rest := strings.TrimSpace(raw[idx:])
				if rest != "" {
					return "application/octet-stream"
				}
			}
			return mediaType
		}
		return "application/octet-stream"
	}
	cleaned := cleanMIMEHeaderValue(raw)
	if cleaned == "" {
		return "application/octet-stream"
	}
	mediaType, _, err := mime.ParseMediaType(cleaned)
	if err != nil || !strings.Contains(mediaType, "/") {
		return "application/octet-stream"
	}
	return mediaType
}

type outgoingMIMEOptions struct {
	fromName  string
	fromEmail string
	to        []*netmail.Address
	cc        []*netmail.Address
	bcc       []*netmail.Address
	// includeBcc 仅在 Microsoft Graph MIME 提交副本中为 true；SMTP/已发送回写默认严禁输出 Bcc 头
	includeBcc  bool
	replyTo     []*netmail.Address
	subject     string
	textBody    string
	messageID   string
	inReplyTo   string
	references  string
	date        time.Time
	attachments []smtpAttachment
}

func (o outgoingMIMEOptions) estimatedEncodedSize() int64 {
	size := int64(len(o.textBody))*4/3 + 8192
	for _, att := range o.attachments {
		size += (att.byteSize()+2)/3*4 + 1024
		if size > graphSendMIMEMaxBytes {
			return size
		}
	}
	return size
}

type sliceWriter struct {
	buf []byte
}

func (w *sliceWriter) Write(p []byte) (int, error) {
	w.buf = append(w.buf, p...)
	return len(p), nil
}

func renderOutgoingMIME(opts outgoingMIMEOptions) ([]byte, error) {
	var sw sliceWriter
	if err := writeOutgoingMIME(&sw, opts); err != nil {
		return nil, err
	}
	return sw.buf, nil
}

func splitMsgIDTokens(raw string) []string {
	cleaned := cleanMIMEHeaderValue(raw)
	if cleaned == "" {
		return nil
	}
	fields := strings.Fields(cleaned)
	out := make([]string, 0, len(fields))
	for _, field := range fields {
		id := strings.Trim(strings.TrimSpace(field), "<>")
		if id != "" {
			out = append(out, id)
		}
	}
	return out
}

func cleanAddressList(input []*netmail.Address) []*netmail.Address {
	out := make([]*netmail.Address, 0, len(input))
	for _, item := range input {
		if item == nil {
			continue
		}
		addr := cleanMIMEHeaderValue(item.Address)
		if addr == "" {
			continue
		}
		out = append(out, &netmail.Address{Name: cleanMIMEHeaderValue(item.Name), Address: addr})
	}
	return out
}

// writeOutgoingMIME 通过 go-message/mail 流式写出 RFC 5322/MIME 出站邮件（默认严禁输出 Bcc 头，防止密送名单泄漏；
// 仅当 opts.includeBcc 为 true 的 Microsoft Graph MIME 提交副本才写入 Bcc）
func writeOutgoingMIME(w io.Writer, opts outgoingMIMEOptions) error {
	var h gomail.Header
	fromEmail := cleanMIMEHeaderValue(opts.fromEmail)
	if fromEmail == "" {
		return errors.New("发件人邮箱不能为空")
	}
	h.SetAddressList("From", []*gomail.Address{{Name: cleanMIMEHeaderValue(opts.fromName), Address: fromEmail}})

	toAddrs := cleanAddressList(opts.to)
	if len(toAddrs) == 0 {
		return errors.New("收件人不能为空")
	}
	h.SetAddressList("To", toAddrs)
	if ccAddrs := cleanAddressList(opts.cc); len(ccAddrs) > 0 {
		h.SetAddressList("Cc", ccAddrs)
	}
	if opts.includeBcc {
		if bccAddrs := cleanAddressList(opts.bcc); len(bccAddrs) > 0 {
			h.SetAddressList("Bcc", bccAddrs)
		}
	}
	if replyToAddrs := cleanAddressList(opts.replyTo); len(replyToAddrs) > 0 {
		h.SetAddressList("Reply-To", replyToAddrs)
	}
	h.SetSubject(cleanMIMEHeaderValue(opts.subject))
	sentAt := opts.date
	if sentAt.IsZero() {
		sentAt = time.Now()
	}
	h.SetDate(sentAt)
	if msgID := strings.Trim(cleanMIMEHeaderValue(opts.messageID), "<>"); msgID != "" {
		h.SetMessageID(msgID)
	}
	if ids := splitMsgIDTokens(opts.inReplyTo); len(ids) > 0 {
		h.SetMsgIDList("In-Reply-To", ids)
	}
	if ids := splitMsgIDTokens(opts.references); len(ids) > 0 {
		h.SetMsgIDList("References", ids)
	}

	body := strings.ReplaceAll(opts.textBody, "\r\n", "\n")
	if len(opts.attachments) == 0 {
		h.SetContentType("text/plain", map[string]string{"charset": "utf-8"})
		pw, err := gomail.CreateSingleInlineWriter(w, h)
		if err != nil {
			return err
		}
		if _, err := io.WriteString(pw, body); err != nil {
			_ = pw.Close()
			return err
		}
		return pw.Close()
	}

	mw, err := gomail.CreateWriter(w, h)
	if err != nil {
		return err
	}
	var ih gomail.InlineHeader
	ih.SetContentType("text/plain", map[string]string{"charset": "utf-8"})
	pw, err := mw.CreateSingleInline(ih)
	if err != nil {
		_ = mw.Close()
		return err
	}
	if _, err := io.WriteString(pw, body); err != nil {
		_ = pw.Close()
		_ = mw.Close()
		return err
	}
	if err := pw.Close(); err != nil {
		_ = mw.Close()
		return err
	}

	for _, att := range opts.attachments {
		var ah gomail.AttachmentHeader
		contentType := sanitizeAttachmentContentType(att.contentType)
		filename := cleanMIMEHeaderValue(att.filename)
		if filename == "" {
			filename = "attachment.bin"
		}
		ah.SetContentType(contentType, map[string]string{"name": filename})
		ah.SetFilename(filename)
		aw, err := mw.CreateAttachment(ah)
		if err != nil {
			_ = mw.Close()
			return err
		}
		r, err := att.open()
		if err != nil {
			_ = aw.Close()
			_ = mw.Close()
			return err
		}
		_, copyErr := io.Copy(aw, r)
		closeR := r.Close()
		closeW := aw.Close()
		if copyErr != nil {
			_ = mw.Close()
			return copyErr
		}
		if closeR != nil {
			_ = mw.Close()
			return closeR
		}
		if closeW != nil {
			_ = mw.Close()
			return closeW
		}
	}
	return mw.Close()
}
