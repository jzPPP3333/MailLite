package mail

import (
	"strings"
	"testing"

	"mailbox-hub/internal/store"
)

func TestAdaptHTMLColorsWithBgContextPreservesBrightButtonDarkText(t *testing.T) {
	// 还原真实用户反馈邮件（box by Simular）：
	// 外层 table 声明深色正文文字 color:#141414，内层 CTA 按钮为高亮度荧光绿 background:#c6ff00 配深黑字 color:#0b0d0a，
	// 页脚含 #e6e6e6 分割线与 #6b6b6b 次级灰字。
	simularHTML := `<!DOCTYPE html><html><head><style>@media (prefers-color-scheme: dark){li::marker{color:#c4c4c4}} .cta-cls{background:#c6ff00;color:#0b0d0a}</style></head><body style="margin:0;padding:0"><table width="100%"><tbody><tr><td><table style="max-width:600px;color:#141414"><tbody><tr><td><img alt="box by Simular" height="24" src="https://resend-attachments.s3.amazonaws.com/dBgkJJVIsiy4mZZ_21Vds6/6e215d1a-ee7e-42b6-96e1-b4a54f577820" style="display:block;height:24px;width:153px" width="153"/><img alt="ChatGPT" width="103" src="https://persistent.oaistatic.com/chatgpt/icons/chatgpt_logo.png" style="display:block;width:103px;background-color:#ffffff"/><p>Hi 太阳,</p><p>Your box “main” was deleted today.</p><table><tbody><tr><td style="background:#c6ff00;border-radius:8px"><p style="margin:0"><a href="https://box.simular.ai/box" style="color:#0b0d0a;font-weight:700">Create a new box</a></p></td></tr></tbody></table><table><tbody><tr><td style="background:#fbbf24;border-radius:8px"><a href="https://box.simular.ai/upgrade" style="text-decoration:none">Inherited Dark Button Text</a></td></tr></tbody></table><hr style="border-top:1px solid #e6e6e6"/><p style="color:#6b6b6b"><a href="https://box.simular.ai/docs" style="color:#6b6b6b">Docs</a></p></td></tr></tbody></table></td></tr></tbody></table></body></html>`

	adapted := adaptHTMLColorsWithBgContext(simularHTML)

	// 0. 透明底黑字品牌横幅 Logo (box by Simular 153x24) 应标记 mh-dark-logo 提亮暗墨；自备白底的 ChatGPT Logo 应保留 background-color:#ffffff 不压暗
	if !strings.Contains(adapted, `class="mh-dark-logo"`) {
		t.Fatalf("暗色背景上的透明横幅品牌 Logo 应自动注入 mh-dark-logo 暗墨提亮类:\n%s", adapted)
	}
	if !strings.Contains(adapted, `background-color:#ffffff`) {
		t.Fatalf("自备浅白衬底的 <img> Logo 不应将 background-color:#ffffff 压暗:\n%s", adapted)
	}

	// 1. 暗底上的主文本 #141414 应提亮为 #f2f2f7，次级文本 #6b6b6b 应提亮为 #d1d1d6
	if !strings.Contains(adapted, "color: #f2f2f7") {
		t.Fatalf("暗色画布上的主正文颜色 #141414 应被提亮为 #f2f2f7:\n%s", adapted)
	}
	if !strings.Contains(adapted, "color: #d1d1d6") {
		t.Fatalf("暗色画布上的页脚颜色 #6b6b6b 应被提亮为 #d1d1d6:\n%s", adapted)
	}

	// 2. 高亮度荧光黄绿按钮 (#c6ff00) 应保留品牌背景色，且内部显式深黑文字 #0b0d0a 绝不能被误翻成白字
	if !strings.Contains(adapted, "background:#c6ff00") {
		t.Fatalf("应保留高饱和品牌按钮背景色 #c6ff00:\n%s", adapted)
	}
	if !strings.Contains(adapted, "color:#0b0d0a") {
		t.Fatalf("高亮荧光绿按钮内的深色文字 #0b0d0a 必须原样保留以维持高对比度，不应被误改成浅白字:\n%s", adapted)
	}

	// 3. <style> 同规则块中的亮色按钮 (.cta-cls) 同样应保留深色文字 #0b0d0a
	if !strings.Contains(adapted, ".cta-cls{background:#c6ff00;color:#0b0d0a}") {
		t.Fatalf("<style> 块中声明了高亮背景的规则应同步保留深色前景文字:\n%s", adapted)
	}

	// 4. 未显式声明 color 的亮色琥珀按钮 (#fbbf24) 应自动注入深色文字兜底，阻止继承外层被翻白的 #e2e8f0
	if !strings.Contains(adapted, "background:#fbbf24;border-radius:8px; color: #0f172a") {
		t.Fatalf("无显式 color 的亮色按钮容器应自动注入深色文字兜底防止继承外层白字:\n%s", adapted)
	}

	// 5. 高亮浅灰白分割线 #e6e6e6 应柔和化为半透明暗色分割线
	if !strings.Contains(adapted, "rgba(148, 163, 184, 0.24)") {
		t.Fatalf("浅白分割线 #e6e6e6 应柔和重映射为半透明暗色分割线:\n%s", adapted)
	}

	// 6. 验证端到端 BuildSafeHTMLWithOptions(darkMode=true) 行为一致
	detail := &store.MessageDetail{
		MessageSummary: store.MessageSummary{ID: 1806},
		HTMLBody:       simularHTML,
	}
	fullDoc := BuildSafeHTMLWithOptions(detail, true, true)
	if !strings.Contains(fullDoc, "color-scheme: dark") {
		t.Fatalf("暗色沙箱文档应声明 color-scheme: dark")
	}
}

func TestAdaptHTMLColorsRemapsCoolCharcoalTextWithoutBleachingBrandColors(t *testing.T) {
	// 覆盖 GitHub / Linear / Vercel / Tailwind 常用冷深灰黑正文与标题色（#111827、#0f172a、#1f2937、#1e293b、#27272a），
	// 同时校验高色差深蓝链接（#003399）提亮为 #4da3ff、高色差深红品牌色（#991b1b）及亮色徽章上的深色字原样保留。
	tailwindHTML := `<!DOCTYPE html><html><head><style>.h1{color:#111827}.h2{color:#0f172a}.body{color:#1f2937}.sub{color:#1e293b}.link{color:#003399}.danger{color:#991b1b}</style></head><body style="background:#ffffff;color:#111827"><h1 style="color:#0f172a">Heading</h1><p style="color:#1e293b">Paragraph <a href="https://example.com" style="color:#003399">Action</a> <span style="color:#991b1b">Alert</span> <span style="color:#27272a">Zinc</span></p><span style="background:#fef08a;color:#111827">Bright Badge</span></body></html>`

	adapted := adaptHTMLColorsWithBgContext(tailwindHTML)

	for _, selectorExpect := range []string{
		".h1{color: #f2f2f7}",
		".h2{color: #f2f2f7}",
		".body{color: #f2f2f7}",
		".sub{color: #f2f2f7}",
		".link{color: #4da3ff}",
		".danger{color:#991b1b}",
	} {
		if !strings.Contains(adapted, selectorExpect) {
			t.Fatalf("<style> 暗色重映射结果缺少期望片段 %q:\n%s", selectorExpect, adapted)
		}
	}

	for _, inlineExpect := range []string{
		`style="background: #1e1e20;color: #f2f2f7"`,
		`<h1 style="color: #f2f2f7">`,
		`<p style="color: #f2f2f7">`,
		`style="color: #4da3ff">Action`,
		`style="color:#991b1b">Alert`,
		`style="color: #f2f2f7">Zinc`,
		`style="background:#fef08a;color:#111827">Bright Badge`,
	} {
		if !strings.Contains(adapted, inlineExpect) {
			t.Fatalf("内联样式暗色重映射结果缺少期望片段 %q:\n%s", inlineExpect, adapted)
		}
	}

	// 验证正则兜底分支对极暗低色差冷灰黑与品牌色的判定保持一致
	fallback := adaptHTMLColorsRegexFallback(`<p style="color:#111827">A</p><p style="color:#0f172a">B</p><p style="color:#1e293b">C</p><a style="color:#003399">D</a><span style="color:#991b1b">E</span>`)
	if strings.Contains(fallback, "#111827") || strings.Contains(fallback, "#0f172a") || strings.Contains(fallback, "#1e293b") {
		t.Fatalf("正则回退分支不应遗留冷深灰黑前景字:\n%s", fallback)
	}
	if !strings.Contains(fallback, "#4da3ff") || !strings.Contains(fallback, "#991b1b") {
		t.Fatalf("正则回退分支应提亮深蓝链接并保留深红品牌色:\n%s", fallback)
	}
}

func TestAdaptHTMLColorsStripsLightPaperSlicesAndLiftsLockupWordmark(t *testing.T) {
	// 1. 还原真实 Google Play 取消订阅通知邮件：
	// - 三段式白色信纸切图（email_top.png / email_mid.png / Gmail 代理 #...email_bottom.png 50px 空封边条）
	// - 顶部仅声明 width=162、文件名内嵌 w688px-h140px 的透明底 #5f6368 品牌标志 lockup
	gplayHTML := `<html lang=en><body dir=ltr style="font-family: verdana; font-size: 14px; color: #555555; line-height: 21px;"><div style="max-width: 590px; width: 100%;"><div style="background: url(&#39;http://www.gstatic.com/android/market_images/email/email_top.png&#39;) no-repeat;width:100%; height: 75px; display:block"><div><img alt="Google Play" title="Google Play" width=162 src=https://www.gstatic.com/gumdrop/files/google-play-crm-lockup-ic-h-transparent-w688px-h140px-2x.png style=border:none;></div></div><div style="background: url(&#39;http://www.gstatic.com/android/market_images/email/email_mid.png&#39;) repeat-y;width:100%; display:block"><div>Your Google One subscription has been canceled.</div></div></div><div style="background:url(&#39;https://ci5.googleusercontent.com/proxy/u6KYrqu=s0-d-e1-ft#http://www.gstatic.com/android/market_images/email/email_bottom.png&#39;) no-repeat;width:100%;height:50px;display:block" class=adL></div></body></html>`

	adapted := adaptHTMLColorsWithBgContext(gplayHTML)
	if strings.Contains(adapted, "email_top.png") || strings.Contains(adapted, "email_mid.png") || strings.Contains(adapted, "email_bottom.png") {
		t.Fatalf("暗色模式下应剥离 Google Play 三段式纯白信纸背景切图，杜绝底部刺眼纯白长条与白底白字:\n%s", adapted)
	}
	if !strings.Contains(adapted, "height: 0px") {
		t.Fatalf("剥离底部信纸封边 email_bottom.png 后应同步折叠 50px 空封边高度:\n%s", adapted)
	}
	if !strings.Contains(adapted, `class="mh-dark-logo"`) {
		t.Fatalf("仅声明 width=162 且 URL 带 w688px-h140px 尺寸标记的 Google Play lockup 品牌标志应自动注入 mh-dark-logo:\n%s", adapted)
	}

	// 2. 还原真实 Spaceship 防暗色纯白贴图（bgcolor="#FFFFFF" + legacy background 属性 + inline background-image）及彩色 Hero 保护
	mixedBgImgHTML := `<table><tr><td bgcolor="#FFFFFF" background="https://mktg.spaceship.com/marketing/common/header/white-bg_580x88px.png" style="background-image: url('https://cdn.spaceship.com/tile_hash.png'); width: 580px;"><span style="color:#111111">Header</span></td></tr><tr><td style="background: #ffffff url('https://cdn.example.com/white/badge.png') no-repeat right center;">Badge</td></tr><tr><td><div class="masthead-bg" style="background: url('https://services.google.com/fh/files/emails/g1_ai_lite_mod1_hero_bg_d_2x_720x248.png'); background-size: 100% 170px; background-repeat: no-repeat;">Hero</div></td></tr></table>`

	adaptedMixed := adaptHTMLColorsWithBgContext(mixedBgImgHTML)
	if strings.Contains(adaptedMixed, "white-bg_580x88px.png") || strings.Contains(adaptedMixed, "tile_hash.png") {
		t.Fatalf("显式浅白 bgcolor 容器上的防反色平铺贴图（含 HTML background 属性与 CSS background-image）应同步剥离:\n%s", adaptedMixed)
	}
	if !strings.Contains(adaptedMixed, `background: #1e1e20 url('https://cdn.example.com/white/badge.png') no-repeat right center`) {
		t.Fatalf("带 no-repeat 的局部装饰图标应压暗 #ffffff 底色且不破坏 URL 路径内的 /white/:\n%s", adaptedMixed)
	}
	if !strings.Contains(adaptedMixed, "g1_ai_lite_mod1_hero_bg_d_2x_720x248.png") {
		t.Fatalf("Google One 彩色 Hero 横幅背景图应原样保留:\n%s", adaptedMixed)
	}
}
