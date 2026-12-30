package mail

import (
	"context"
	"net"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	mxLookupTimeout      = 1500 * time.Millisecond
	mxPositiveCacheTTL   = 10 * time.Minute
	mxNegativeCacheTTL   = 2 * time.Minute
	maxMXCacheEntries    = 512
)

type mxCacheEntry struct {
	preset    ProviderPreset
	matched   bool
	expiresAt time.Time
}

var (
	mxLookupFunc = func(ctx context.Context, domain string) ([]*net.MX, error) {
		return net.DefaultResolver.LookupMX(ctx, domain)
	}

	mxCacheMu sync.RWMutex
	mxCache   = make(map[string]mxCacheEntry)
)

// shouldQueryDomainMX 过滤保留测试后缀、单段内网主机与 IP 字面量，避免单测或内网环境触发无意义的外网 DNS 查询
func shouldQueryDomainMX(domain string) bool {
	d := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(domain), "."))
	if d == "" || !strings.Contains(d, ".") || strings.ContainsAny(d, " \t\r\n:/[]") {
		return false
	}
	if net.ParseIP(d) != nil {
		return false
	}
	if d == "localhost" {
		return false
	}
	for _, reserved := range []string{
		".test", ".invalid", ".example", ".localhost", ".local", ".lan", ".internal", ".home.arpa",
	} {
		if strings.HasSuffix(d, reserved) {
			return false
		}
	}
	return true
}

// inferPresetFromMXHosts 根据企业/个人自定义域名解析出的 MX 记录主机名指纹识别底层邮件托管服务商
func inferPresetFromMXHosts(domain string, mxRecords []*net.MX) (ProviderPreset, bool) {
	if len(mxRecords) == 0 {
		return ProviderPreset{}, false
	}
	sorted := make([]*net.MX, 0, len(mxRecords))
	for _, rec := range mxRecords {
		if rec != nil && strings.TrimSpace(rec.Host) != "" {
			sorted = append(sorted, rec)
		}
	}
	if len(sorted) == 0 {
		return ProviderPreset{}, false
	}
	sort.Slice(sorted, func(i, j int) bool {
		return sorted[i].Pref < sorted[j].Pref
	})

	for _, rec := range sorted {
		mx := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(rec.Host), "."))
		if mx == "" {
			continue
		}

		switch {
		// 1. Google Workspace 企业/教育自定义域名
		case strings.HasSuffix(mx, ".google.com") || strings.HasSuffix(mx, ".googlemail.com"):
			p := builtinPresets["gmail"]
			p.Label = "Google Workspace"
			p.Category = "enterprise"
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 2. 世纪互联运营的 Microsoft 365 中国区
		case strings.HasSuffix(mx, ".mail.eo.outlook.cn") ||
			strings.HasSuffix(mx, ".partner.onmschina.cn") ||
			strings.HasSuffix(mx, ".outlook.cn"):
			p := builtinPresets["outlook"]
			p.Label = "Microsoft 365 (世纪互联)"
			p.Category = "enterprise"
			p.IMAPHost = "partner.outlook.cn"
			p.DefaultProxyMode = "direct"
			p.DetectedViaMX = true
			p.MXHost = mx
			p.AuthHint = "已通过域名 MX 识别为世纪互联 Microsoft 365 中国区企业邮箱（IMAP: partner.outlook.cn）。"
			return p, true

		// 3. Microsoft 365 / Exchange Online 全球版企业/学校自定义域名
		case strings.HasSuffix(mx, ".mail.protection.outlook.com") ||
			strings.HasSuffix(mx, ".olc.protection.outlook.com") ||
			strings.HasSuffix(mx, ".pamx1.hotmail.com"):
			p := builtinPresets["outlook"]
			p.Label = "Microsoft 365"
			p.Category = "enterprise"
			p.RecommendedAuthType = "oauth2"
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 4. 腾讯企业邮箱（微信企业邮）
		case strings.HasSuffix(mx, ".exmail.qq.com") ||
			(strings.Contains(mx, "mxbiz") && strings.HasSuffix(mx, ".qq.com")):
			p := builtinPresets["exmail_qq"]
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 5. 阿里企业邮箱 / 万网企业邮 / 钉钉企业邮
		case strings.HasSuffix(mx, ".qiye.aliyun.com") ||
			strings.HasSuffix(mx, ".mxhichina.com") ||
			(strings.Contains(mx, "mx") && strings.HasSuffix(mx, ".hichina.com")) ||
			strings.HasSuffix(mx, ".alidns.com") && strings.Contains(mx, "mx"):
			p := builtinPresets["aliyun_qiye"]
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 6. 飞书企业邮箱（国内版）与海外 Lark Mail
		case strings.HasSuffix(mx, ".feishu.cn"):
			p := builtinPresets["feishu"]
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".larksuite.com"):
			p := InferPreset("user@larksuite.com")
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 7. 网易企业邮箱与网易免费企业邮
		case strings.HasSuffix(mx, ".ym.163.com") || strings.Contains(mx, "ym.163.com"):
			p := InferPreset("user@ym.163.com")
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".mxmail.netease.com") ||
			strings.HasSuffix(mx, ".qiye.163.com"):
			p := InferPreset("user@qiye.163.com")
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 8. Apple iCloud+ 自定义域名邮箱
		case strings.HasSuffix(mx, ".mail.icloud.com"):
			p := builtinPresets["icloud"]
			p.Label = "iCloud+ 自定义域名"
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 9. Zoho Mail 各区企业自定义域名（官方企业版推荐 imappro.zoho.*）
		case strings.HasSuffix(mx, ".zoho.com.cn") || strings.HasSuffix(mx, ".zohomail.cn"):
			p := InferPreset("user@zoho.com.cn")
			p.IMAPHost = "imappro.zoho.com.cn"
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".zoho.eu") || strings.HasSuffix(mx, ".zohomail.eu"):
			p := InferPreset("user@zoho.eu")
			p.IMAPHost = "imappro.zoho.eu"
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".zoho.in") || strings.HasSuffix(mx, ".zohomail.in"):
			p := InferPreset("user@zoho.in")
			p.IMAPHost = "imappro.zoho.in"
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".zoho.com.au") || strings.HasSuffix(mx, ".zohomail.com.au"):
			p := InferPreset("user@zoho.com.au")
			p.IMAPHost = "imappro.zoho.com.au"
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".zoho.jp") || strings.HasSuffix(mx, ".zohomail.jp"):
			p := InferPreset("user@zoho.jp")
			p.IMAPHost = "imappro.zoho.jp"
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".zoho.com") || strings.HasSuffix(mx, ".zohomail.com"):
			p := builtinPresets["zoho"]
			p.IMAPHost = "imappro.zoho.com"
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 10. Fastmail 自定义域名
		case strings.HasSuffix(mx, ".messagingengine.com"):
			p := builtinPresets["fastmail"]
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 10.5 LINUX DO 社区邮局
		case mx == "mail.linux.do" || mx == "mail.linuxdo.org":
			p := builtinPresets["linuxdo"]
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 11. Yandex 360 企业域名
		case strings.HasSuffix(mx, ".yandex.net") || strings.HasSuffix(mx, ".yandex.ru") || strings.HasSuffix(mx, ".yandex.com"):
			p := builtinPresets["yandex"]
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 12. 263 企业邮箱 / Purelymail / Migadu / Proton Mail 自定义域名
		case strings.HasSuffix(mx, ".263xmail.com") || strings.HasSuffix(mx, ".263.net"):
			p := InferPreset("user@263.net")
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".purelymail.com"):
			p := InferPreset("user@purelymail.com")
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".migadu.com"):
			p := InferPreset("user@migadu.com")
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true
		case strings.HasSuffix(mx, ".protonmail.ch"):
			p := InferPreset("user@proton.me")
			p.DetectedViaMX = true
			p.MXHost = mx
			return p, true

		// 13. 纯邮件转发路由服务（无独立 IMAP 收件箱，提前预警避免用户误填不存在的 imap.<domain>）
		case strings.HasSuffix(mx, ".mx.cloudflare.net"):
			p := builtinPresets["custom"]
			p.IMAPHost = "imap." + domain
			p.DetectedViaMX = true
			p.MXHost = mx
			p.ForwardingOnlyHint = "检测到该域名使用 Cloudflare Email Routing 邮件转发服务（本身不提供 IMAP 收件箱），请直接添加接收转发邮件的目标邮箱（如您的 Gmail 或 Outlook）。"
			return p, true
		case strings.HasSuffix(mx, ".improvmx.com") || strings.HasSuffix(mx, ".forwardemail.net"):
			p := builtinPresets["custom"]
			p.IMAPHost = "imap." + domain
			p.DetectedViaMX = true
			p.MXHost = mx
			p.ForwardingOnlyHint = "检测到该域名使用纯邮件转发服务（ImprovMX / ForwardEmail，本身无 IMAP 存储），请直接添加接收转发邮件的目标邮箱（若为付费 IMAP 套餐请手动确认主机地址）。"
			return p, true
		}
	}

	return ProviderPreset{}, false
}

// ResolvePresetWithMX 优先匹配静态域名预设；当遇到未知企业/个人自定义域名时，通过短超时 DNS MX 记录自动识别底层托管邮局
func ResolvePresetWithMX(ctx context.Context, email string) ProviderPreset {
	base := InferPreset(email)
	domain := extractEmailDomain(email)
	defaultCustomHost := ""
	if domain != "" {
		defaultCustomHost = "imap." + domain
	}
	// 已知服务商或特殊静态自定义域名（如 aliyun.com -> imap.aliyun.com 但已有专属 Label，或 proton.me -> 127.0.0.1）无需再查 MX
	if base.Provider != "custom" || base.IMAPHost != defaultCustomHost || !shouldQueryDomainMX(domain) {
		return base
	}

	now := time.Now()
	mxCacheMu.RLock()
	cached, ok := mxCache[domain]
	mxCacheMu.RUnlock()
	if ok && now.Before(cached.expiresAt) {
		if cached.matched {
			return cached.preset
		}
		return base
	}

	if ctx == nil {
		ctx = context.Background()
	}
	lookupCtx, cancel := context.WithTimeout(ctx, mxLookupTimeout)
	defer cancel()

	records, err := mxLookupFunc(lookupCtx, domain)
	if err != nil || len(records) == 0 {
		// 仅在非调用方主动取消时写入短负缓存，防止离线或无 MX 域名反复阻塞
		if ctx.Err() == nil {
			storeMXCache(domain, mxCacheEntry{
				matched:   false,
				expiresAt: time.Now().Add(mxNegativeCacheTTL),
			})
		}
		return base
	}

	resolved, matched := inferPresetFromMXHosts(domain, records)
	if matched {
		storeMXCache(domain, mxCacheEntry{
			preset:    resolved,
			matched:   true,
			expiresAt: time.Now().Add(mxPositiveCacheTTL),
		})
		return resolved
	}

	storeMXCache(domain, mxCacheEntry{
		matched:   false,
		expiresAt: time.Now().Add(mxNegativeCacheTTL),
	})
	return base
}

func storeMXCache(domain string, entry mxCacheEntry) {
	mxCacheMu.Lock()
	defer mxCacheMu.Unlock()
	if len(mxCache) >= maxMXCacheEntries {
		now := time.Now()
		for k, v := range mxCache {
			if now.After(v.expiresAt) {
				delete(mxCache, k)
			}
		}
		if len(mxCache) >= maxMXCacheEntries {
			mxCache = make(map[string]mxCacheEntry)
		}
	}
	mxCache[domain] = entry
}
