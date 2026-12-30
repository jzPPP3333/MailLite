//go:build !lite

package mail

import (
	"errors"
	"fmt"
	netmail "net/mail"
	"strings"

	"mailbox-hub/internal/store"
)

// ResolvedOutboundIdentity 表示一次发信解析并校验后的实际发件身份
type ResolvedOutboundIdentity struct {
	IdentityID  int64
	Email       string
	DisplayName string
	ReplyTo     string
}

// ResolveFrozenOutboundIdentity 校验并还原入队时已固化的发件人快照。
// 定时待发在投递阶段不再按可变 IdentityID 重新解析身份，避免身份被修改后发件人漂移或被删除后投递失败。
func ResolveFrozenOutboundIdentity(fromEmail, fromName, replyTo string) (*ResolvedOutboundIdentity, error) {
	email := strings.ToLower(strings.TrimSpace(fromEmail))
	if _, _, err := normalizeOutboundEmail(email); err != nil {
		return nil, fmt.Errorf("待发邮件固化的发件人地址无效: %w", err)
	}
	cleanReplyTo := strings.TrimSpace(replyTo)
	if cleanReplyTo != "" {
		addr, err := netmail.ParseAddress(cleanReplyTo)
		if err != nil || addr.Address == "" || !strings.Contains(addr.Address, "@") || strings.ContainsAny(cleanReplyTo, "\r\n") {
			return nil, errors.New("待发邮件固化的 Reply-To 地址无效")
		}
		cleanReplyTo = strings.ToLower(strings.TrimSpace(addr.Address))
	}
	return &ResolvedOutboundIdentity{
		Email:       email,
		DisplayName: strings.TrimSpace(cleanMIMEHeaderValue(fromName)),
		ReplyTo:     cleanReplyTo,
	}, nil
}

func normalizeOutboundEmail(raw string) (local, domain string, err error) {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || strings.ContainsAny(s, "\r\n") {
		return "", "", errors.New("请输入有效的发件邮箱地址")
	}
	addr, pErr := netmail.ParseAddress(s)
	if pErr != nil || !strings.EqualFold(addr.Address, s) || !strings.Contains(addr.Address, "@") {
		return "", "", errors.New("发件人邮箱地址格式无效")
	}
	at := strings.LastIndexByte(s, '@')
	if at <= 0 || at+1 >= len(s) {
		return "", "", errors.New("发件人邮箱地址格式无效")
	}
	return s[:at], s[at+1:], nil
}

func matchCatchallDomain(acc *store.Account, domain string) bool {
	if acc == nil {
		return false
	}
	catchall := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(acc.CatchallDomain), "@"))
	return catchall != "" && domain != "" && catchall == strings.ToLower(domain)
}

// ResolveOutboundIdentity 按 identity_id > from_email（主邮箱/别名/Catch-All 域）> 默认身份 > 主邮箱 解析发件身份
func ResolveOutboundIdentity(acc *store.Account, in SendMailInput) (*ResolvedOutboundIdentity, error) {
	if acc == nil {
		return nil, errors.New("发件账号不能为空")
	}
	mainEmail := strings.ToLower(strings.TrimSpace(acc.Email))
	cleanReplyTo := func(raw string) (string, error) {
		s := strings.TrimSpace(raw)
		if s == "" {
			return "", nil
		}
		addr, err := netmail.ParseAddress(s)
		if err != nil || addr.Address == "" || !strings.Contains(addr.Address, "@") || strings.ContainsAny(s, "\r\n") {
			return "", errors.New("Reply-To 邮箱地址无效")
		}
		return strings.ToLower(strings.TrimSpace(addr.Address)), nil
	}

	var resolved *ResolvedOutboundIdentity

	if in.IdentityID > 0 {
		for i := range acc.Identities {
			it := acc.Identities[i]
			if it.ID == in.IdentityID {
				resolved = &ResolvedOutboundIdentity{
					IdentityID:  it.ID,
					Email:       strings.ToLower(strings.TrimSpace(it.Email)),
					DisplayName: strings.TrimSpace(it.DisplayName),
					ReplyTo:     strings.TrimSpace(it.ReplyTo),
				}
				break
			}
		}
		if resolved == nil {
			return nil, errors.New("未找到指定的发件身份（或不属于当前账号）")
		}
	} else if rawFrom := strings.TrimSpace(in.FromEmail); rawFrom != "" {
		_, domain, err := normalizeOutboundEmail(rawFrom)
		if err != nil {
			return nil, err
		}
		fromNorm := strings.ToLower(rawFrom)
		if fromNorm == mainEmail {
			resolved = &ResolvedOutboundIdentity{
				Email:       mainEmail,
				DisplayName: strings.TrimSpace(acc.DisplayName),
			}
		}
		if resolved == nil {
			for i := range acc.Identities {
				it := acc.Identities[i]
				if strings.ToLower(strings.TrimSpace(it.Email)) == fromNorm {
					resolved = &ResolvedOutboundIdentity{
						IdentityID:  it.ID,
						Email:       fromNorm,
						DisplayName: strings.TrimSpace(it.DisplayName),
						ReplyTo:     strings.TrimSpace(it.ReplyTo),
					}
					break
				}
			}
		}
		if resolved == nil {
			if !matchCatchallDomain(acc, domain) {
				return nil, errors.New("未授权使用该发件人地址")
			}
			resolved = &ResolvedOutboundIdentity{
				Email:       fromNorm,
				DisplayName: strings.TrimSpace(acc.DisplayName),
			}
		}
	} else {
		for i := range acc.Identities {
			it := acc.Identities[i]
			if it.IsDefault {
				resolved = &ResolvedOutboundIdentity{
					IdentityID:  it.ID,
					Email:       strings.ToLower(strings.TrimSpace(it.Email)),
					DisplayName: strings.TrimSpace(it.DisplayName),
					ReplyTo:     strings.TrimSpace(it.ReplyTo),
				}
				break
			}
		}
		if resolved == nil {
			resolved = &ResolvedOutboundIdentity{
				Email:       mainEmail,
				DisplayName: strings.TrimSpace(acc.DisplayName),
			}
		}
	}

	if overrideName := strings.TrimSpace(in.FromName); overrideName != "" {
		resolved.DisplayName = overrideName
	}
	if resolved.DisplayName == "" {
		resolved.DisplayName = strings.TrimSpace(acc.DisplayName)
	}
	if strings.TrimSpace(in.ReplyTo) != "" {
		rt, err := cleanReplyTo(in.ReplyTo)
		if err != nil {
			return nil, err
		}
		resolved.ReplyTo = rt
	} else if resolved.ReplyTo != "" {
		rt, err := cleanReplyTo(resolved.ReplyTo)
		if err != nil {
			return nil, errors.New("Reply-To 邮箱地址无效")
		}
		resolved.ReplyTo = rt
	}
	return resolved, nil
}
