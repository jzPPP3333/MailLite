package mail

import (
	"os"
	"strings"
	"testing"

	"mailbox-hub/internal/store"
)

func TestParserHTMLRegexClearedAndBluemondaySanitizesXSS(t *testing.T) {
	parserSrc, err := os.ReadFile("parser.go")
	if err != nil {
		t.Fatalf("read parser.go: %v", err)
	}
	for _, banned := range []string{
		"reStripScript", "reStripUnsafeTags", "reMetaRefresh", "reEventAttrs",
		"reUnsafeHref", "reRemoteLinkCSS", "reNestedDocShell", "reImgTag",
	} {
		if strings.Contains(string(parserSrc), banned) {
			t.Fatalf("parser.go still contains banned HTML regex %q", banned)
		}
	}

	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 42},
		HTMLBody: `<style>@import url("https://evil.test/steal.css"); .card > .hdr { color: #333; }</style>` +
			`<link rel="stylesheet" href="https://evil.test/ext.css">` +
			`<script>alert(1)</script>` +
			`<svg onload="alert(2)"><circle cx="5"/></svg>` +
			`<div class="card" onclick="evil()" title="a &gt; b">` +
			`<a href="javascript:alert(3)">bad</a>` +
			`<a href="https://example.com/ok">good</a>` +
			`<img src="https://tracker.example.com/open.gif" width="1" height="1">` +
			`<img src="https://cdn.example.com/banner.png" width="600" height="200">` +
			`<img src="cid:logo123" alt="logo">` +
			`</div>`,
		Attachments: []store.Attachment{
			{ID: 9, ContentID: "<logo123>", IsInline: true},
		},
	}

	// 1. smart 模式：拦截 1x1 追踪像素，保留正常横幅图与内联 cid 图，彻底清除 XSS
	smartDoc, smartStats := BuildSafeHTMLWithPolicy(detail, SafeHTMLOptions{Mode: RemoteImageSmart})
	if strings.Contains(smartDoc, "<script") || strings.Contains(smartDoc, "onclick=") || strings.Contains(smartDoc, "javascript:") || strings.Contains(smartDoc, "evil.test") {
		t.Fatalf("smartDoc failed to strip XSS or remote CSS: %s", smartDoc)
	}
	if !strings.Contains(smartDoc, `title="a &gt; b"`) {
		t.Fatalf("attribute HTML entity &gt; must remain escaped to prevent attribute breakout: %s", smartDoc)
	}
	if !strings.Contains(smartDoc, `.card > .hdr`) {
		t.Fatalf("style block child selector > should remain intact: %s", smartDoc)
	}
	if strings.Contains(smartDoc, "tracker.example.com") {
		t.Fatalf("smart mode must block 1x1 tracking pixel: %s", smartDoc)
	}
	if !strings.Contains(smartDoc, "https://cdn.example.com/banner.png") {
		t.Fatalf("smart mode should allow normal sized banner image: %s", smartDoc)
	}
	if !strings.Contains(smartDoc, "/api/messages/42/attachments/9?inline=1") {
		t.Fatalf("cid image should rewrite to inline attachment endpoint: %s", smartDoc)
	}
	if smartStats.ExternalTotal != 2 || smartStats.ExternalLoaded != 1 || smartStats.TrackersBlocked != 1 {
		t.Fatalf("unexpected smart stats: %+v", smartStats)
	}

	// 2. strict 模式：全拦外部媒体，零外部图片加载
	strictDoc, strictStats := BuildSafeHTMLWithPolicy(detail, SafeHTMLOptions{Mode: RemoteImageStrict})
	if strings.Contains(strictDoc, "https://cdn.example.com/banner.png") || strings.Contains(strictDoc, "tracker.example.com") {
		t.Fatalf("strict mode must block all external images: %s", strictDoc)
	}
	if strictStats.ExternalLoaded != 0 || strictStats.ExternalTotal != 2 {
		t.Fatalf("unexpected strict stats: %+v", strictStats)
	}

	// 3. proxy 模式：拦截追踪像素，正常外链图片改写为同源代理路径并清空 srcset
	detailWithSrcset := *detail
	detailWithSrcset.HTMLBody = `<img src="https://cdn.example.com/hero.jpg" srcset="https://cdn.example.com/hero-2x.jpg 2x" width="480" height="160"><img src="https://trk.example.com/px.gif" style="display:none">`
	proxyDoc, proxyStats := BuildSafeHTMLWithPolicy(&detailWithSrcset, SafeHTMLOptions{
		Mode: RemoteImageProxy,
		ProxyImageURL: func(rawURL string) string {
			return "/api/messages/42/proxy-image?u=mock&sig=ok"
		},
	})
	if strings.Contains(proxyDoc, "https://cdn.example.com") || strings.Contains(proxyDoc, "srcset=") {
		t.Fatalf("proxy mode must rewrite img src and strip srcset so browser never connects directly: %s", proxyDoc)
	}
	if !strings.Contains(proxyDoc, "/api/messages/42/proxy-image?u=mock&amp;sig=ok") {
		t.Fatalf("proxy mode missing rewritten proxy URL: %s", proxyDoc)
	}
	if !proxyStats.ViaAccountProxy || proxyStats.ExternalLoaded != 1 || proxyStats.TrackersBlocked != 1 {
		t.Fatalf("unexpected proxy stats: %+v", proxyStats)
	}
}
