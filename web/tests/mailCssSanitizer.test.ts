import {
  adaptCssDeclarationsForDark,
  isLightPaperBgImageUrl,
  parseSimpleCssColor,
  remapColorForDark,
  rewriteShadowRootSelectors,
  sanitizeCssValueUrls,
  sanitizeMailStyleSheet,
  sanitizeSrcset,
  splitCssDeclarations,
  stripCssAtImports,
} from '../src/tg/mailCssSanitizer.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. Discourse / Apple / ChatGPT / Spaceship 混合 prefers-color-scheme 浅色基准统一求值测试
const mixedMailCss = `
  /* @media (prefers-color-scheme: dark) { html { background: #ff0000; } } */
  :root { --brand: #006699; }
  html > body .post { color: #222222; background: #ffffff; border: 1px solid #e5e7eb; }
  .sm\\:px-6 { padding-left: 24px; }
  @\\69mport "https://evil.example/x.css";
  @media (prefers-color-scheme: light) {
    .apple-light { background: #ffffff; color: #213547; }
  }
  @media only screen and (max-width: 600px) and (prefers-color-scheme: light) {
    .apple-mobile-light { padding: 12px; }
  }
  @media not all and (prefers-color-scheme: dark) {
    .not-dark-fallback { border-color: #e2e8f0; }
  }
  @media(prefers-color-scheme:dark){html{background:#151515!important}body{background-color:#ffffff!important;color:#000000!important}[dm="body"]{background:#222222!important;color:#dddddd!important}.spaceship-bg2{background:#f9f9f9!important}}
  @media only screen and (max-width: 480px) and (prefers-color-scheme: dark ) {
    .dark-mobile { padding: 10px !important; }
  }
`;

// 浅色渲染目标（浅色界面富文本 / 原信排版浅色信纸）
const lightCss = sanitizeMailStyleSheet(mixedMailCss, 1803, true, false);
assert(!lightCss.includes('#151515'), '浅色模式下应剥离 prefers-color-scheme: dark 背景块');
assert(!lightCss.includes('.dark-mobile'), '浅色模式下应剥离带视口条件的 dark 媒体查询');
assert(!lightCss.includes('evil.example'), '应拦截十六进制转义混淆的 @import');
assert(!lightCss.includes('prefers-color-scheme'), '所有 prefers-color-scheme 条件应完成静态求值');
assert(/\.mh-rich-root\s*\{\s*--brand:\s*#006699/.test(lightCss), ':root 应映射至 .mh-rich-root 以保留 CSS 变量');
assert(
  lightCss.includes('.mh-rich-root > .mh-rich-body .post'),
  'html > body 层级选择器应分别映射为 .mh-rich-root > .mh-rich-body'
);
assert(lightCss.includes('.sm\\:px-6'), '应保留 Tailwind 等选择器标点反斜杠转义');
assert(lightCss.includes('.apple-light'), '浅色模式下应解包 prefers-color-scheme: light');
assert(
  lightCss.includes('@media only screen and (max-width: 600px)') &&
    lightCss.includes('.apple-mobile-light'),
  '复合 light 媒体查询应化简保留视口条件'
);
assert(
  lightCss.includes('.not-dark-fallback'),
  'not all and (prefers-color-scheme: dark) 在浅色基准下应求值为真'
);

// 深色渲染目标（深色界面富文本：统一归一至浅色基准后执行对比度守恒暗色重映射，防止 ChatGPT/Spaceship 对抗性 dark media 锁死白底撞反白文字）
const darkCss = sanitizeMailStyleSheet(mixedMailCss, 1803, true, true);
assert(
  !darkCss.includes('background-color:#ffffff!important') &&
    !darkCss.includes('.spaceship-bg2') &&
    !darkCss.includes('#151515'),
  '深色富文本应先剥离对抗性/割裂的 prefers-color-scheme: dark 块，与内联样式保持同一浅色基准坐标系'
);
assert(
  darkCss.includes('.apple-light') &&
    darkCss.includes('#1e1e20') &&
    darkCss.includes('#f2f2f7'),
  '深色富文本应在统一浅色基准上将白底压暗为 #1e1e20 并将深色文字提亮为 #f2f2f7'
);
assert(
  darkCss.includes('rgba(148, 163, 184, 0.24)'),
  '深色富文本应将刺眼的高亮浅灰白边框温和重映射为半透明暗色分割线'
);

// 纯浅色防反色渐变与彩色品牌渐变区分测试
const gradAdapted = adaptCssDeclarationsForDark(
  'background-image: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%) !important; border-top: 1px solid #eeeeee;'
);
assert(
  gradAdapted.includes('linear-gradient(180deg, #1e1e20 0%, #1e1e20 100%) !important'),
  '纯浅白防反色 linear-gradient 应在暗色下同步压暗'
);
assert(
  gradAdapted.includes('border-top: 1px solid rgba(148, 163, 184, 0.24)'),
  '复合 border 属性中的高亮浅白边框应柔和化'
);
const brandGrad = adaptCssDeclarationsForDark(
  'background: linear-gradient(135deg, #2563eb 0%, #7c3aed 100%);'
);
assert(
  brandGrad.includes('#2563eb') && brandGrad.includes('#7c3aed'),
  '彩色品牌渐变应原样保留不误改'
);
const hslParsed = parseSimpleCssColor('hsl(210, 20%, 98%)');
assert(
  hslParsed !== null && hslParsed[0] > 240,
  'parseSimpleCssColor 应支持 hsl/hsla 颜色格式解析'
);

// 2. 外链图片屏蔽与 srcset / @import 安全边界回归测试
const blockedUrlCss = sanitizeCssValueUrls(
  'background: url("https://track.example/pixel.gif"); position: fixed;',
  42,
  false
);
assert(blockedUrlCss.includes('background: none'), '屏蔽外链图片时应拦截远程 CSS url()');
assert(blockedUrlCss.includes('position: static'), '应降级 fixed/sticky 定位');
assert(
  stripCssAtImports('@import url("https://a.com/1.css"); .ok { color: red; }').includes('.ok'),
  'stripCssAtImports 应仅移除 @import 并保留后续样式'
);
assert(
  sanitizeSrcset(
    'https://cdn.example.com/w_424,c_limit/pic.png 1x, /api/messages/99/attachments/1 2x',
    true
  ) === 'https://cdn.example.com/w_424,c_limit/pic.png 1x',
  'sanitizeSrcset 应兼容路径内逗号并拦截非外链描述符夹带路径'
);
assert(
  rewriteShadowRootSelectors(':is(html, body) .wrap') ===
    ':is(.mh-rich-root, .mh-rich-body) .wrap',
  'rewriteShadowRootSelectors 应支持伪类括号内的 html/body 重写'
);

// 3. 现代冷深灰黑（Tailwind gray-900 / slate-900 / gray-800 / slate-800）翻白与品牌色保护回归测试
for (const charcoal of ['#111827', '#0f172a', '#1f2937', '#1e293b', '#27272a']) {
  assert(
    remapColorForDark(charcoal, false) === '#f2f2f7',
    `冷/中性深炭黑文字 ${charcoal} 在暗色模式下应提亮为主前景亮色 #f2f2f7`
  );
}
assert(
  remapColorForDark('#003399', false) === '#4da3ff',
  '高色差深品牌蓝链接 #003399 应提亮为 #4da3ff 而非误漂白'
);
assert(
  remapColorForDark('#991b1b', false) === null,
  '高色差深红品牌色 #991b1b 应保持原色不被漂白'
);
const charcoalSheet = adaptCssDeclarationsForDark(
  '.h1 { color: #111827; } .h2 { color: #0f172a; } .p { color: #1e293b; } .a { color: #003399; } .err { color: #991b1b; }'
);
assert(
  charcoalSheet.includes('.h1 { color: #f2f2f7; }') &&
    charcoalSheet.includes('.h2 { color: #f2f2f7; }') &&
    charcoalSheet.includes('.p { color: #f2f2f7; }') &&
    charcoalSheet.includes('.a { color: #4da3ff; }') &&
    charcoalSheet.includes('.err { color: #991b1b; }'),
  'adaptCssDeclarationsForDark 应准确提亮冷深灰黑正文并保留深蓝链接与深红品牌色区分度'
);

// 4. Google Play 三段式白色信纸切图（含 Gmail 代理 #email_bottom.png）与防暗色纯白背景贴图剥离回归测试
assert(
  isLightPaperBgImageUrl(
    'https://ci5.googleusercontent.com/proxy/u6KYrqu=s0-d-e1-ft#http://www.gstatic.com/android/market_images/email/email_bottom.png'
  ),
  '应识别 Gmail 图片代理 fragment 中的 Google Play 底部白色信纸切图 email_bottom.png'
);
assert(
  isLightPaperBgImageUrl(
    'https://mktg.spaceship.com/marketing/common/header/white-bg_580x88px.png'
  ),
  '应识别防暗色纯白背景贴图 white-bg_580x88px.png'
);
assert(
  !isLightPaperBgImageUrl(
    'https://services.google.com/fh/files/emails/g1_ai_lite_mod1_hero_bg_d_2x_720x248.png'
  ) &&
    !isLightPaperBgImageUrl(
      'https://www.gstatic.com/gumdrop/files/g1-storage-hero-fill-w1200px-h684px-2x.png'
    ),
  '真实彩色 Hero 头图不应被误判为浅白信纸切图'
);

const gplayBottomStyle = adaptCssDeclarationsForDark(
  "background:url('https://ci5.googleusercontent.com/proxy/abc=s0#http://www.gstatic.com/android/market_images/email/email_bottom.png') no-repeat;width:100%;height:50px;display:block"
);
assert(
  gplayBottomStyle.includes('background: none') &&
    gplayBottomStyle.includes('height: 0px'),
  `Google Play 底部白色封边切图应在暗色下剥离并折叠 50px 空高，实际: ${gplayBottomStyle}`
);

const spaceshipTileOnWhiteBg = adaptCssDeclarationsForDark(
  "font-family: Helvetica; background-image: url('https://cdn.example.com/hash_9f82a1.png'); width: 580px;",
  { hasLightBgContext: true }
);
assert(
  spaceshipTileOnWhiteBg.includes('background-image: none'),
  `显式浅白 bgcolor 容器上的平铺背景贴图应在暗色下同步剥离，防止盖住暗底产生大白块，实际: ${spaceshipTileOnWhiteBg}`
);

const iconOnWhiteCard = adaptCssDeclarationsForDark(
  'background: #ffffff url("https://cdn.example.com/white/badge.png") no-repeat right center;'
);
assert(
  iconOnWhiteCard.includes(
    'background: #1e1e20 url("https://cdn.example.com/white/badge.png") no-repeat right center'
  ),
  `带 no-repeat 的局部装饰图应仅压暗 #ffffff 底色并保持 URL 路径内 /white/ 原样，实际: ${iconOnWhiteCard}`
);

const g1HeroPreserved = adaptCssDeclarationsForDark(
  "background: url('https://services.google.com/fh/files/emails/g1_ai_lite_mod1_hero_bg_d_2x_720x248.png'); background-size: 100% 170px; background-repeat: no-repeat;"
);
assert(
  g1HeroPreserved.includes('g1_ai_lite_mod1_hero_bg_d_2x_720x248.png'),
  'Google One 彩色 Hero 横幅背景图在暗色下应完整保留'
);

const dataUriDecls = splitCssDeclarations(
  'background-image: url("data:image/png;base64,iVBORw0KGgo="); color: #333333'
);
assert(
  dataUriDecls.length === 2,
  'splitCssDeclarations 不应在 data:image/png;base64 的分号处误切分声明'
);

console.log('mailCssSanitizer unit tests passed');
