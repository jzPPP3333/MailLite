import {
  rewriteShadowRootSelectors,
  sanitizeCssValueUrls,
  sanitizeMailStyleSheet,
  sanitizeSrcset,
  stripCssAtImports,
} from '../src/tg/mailCssSanitizer.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. Discourse / Apple / OpenRouter / Google 混合 prefers-color-scheme 偏求值测试
const mixedMailCss = `
  /* @media (prefers-color-scheme: dark) { html { background: #ff0000; } } */
  :root { --brand: #006699; }
  html > body .post { color: #222222; }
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
  @media(prefers-color-scheme:dark){html{background:#151515!important}body{color:#eee}[dm="body"]{background:#222222!important;color:#dddddd!important}.or-cta{background-color:#fcfcfe!important;color:#03080a!important}}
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
  'not all and (prefers-color-scheme: dark) 在浅色模式下应求值为真'
);

// 深色渲染目标（深色界面富文本）
const darkCss = sanitizeMailStyleSheet(mixedMailCss, 1803, true, true);
assert(!darkCss.includes('.apple-light'), '深色模式下应剥离 prefers-color-scheme: light');
assert(!darkCss.includes('.not-dark-fallback'), 'not all and (prefers-color-scheme: dark) 在深色模式下应剥离');
assert(
  darkCss.includes('.mh-rich-root{background:#151515!important}'),
  '零空格压缩 @media{html{...}} 中的 html 应准确映射为 .mh-rich-root'
);
assert(
  darkCss.includes('.mh-rich-body{color:#eee}'),
  '零空格压缩 @media{...body{...}} 中的 body 应准确映射为 .mh-rich-body'
);
assert(
  darkCss.includes('#fcfcfe!important') && darkCss.includes('#03080a!important'),
  '原生 prefers-color-scheme: dark 块内作者显式指定的反转按钮颜色不应被二次反色'
);
assert(
  darkCss.includes('@media only screen and (max-width: 480px)') &&
    darkCss.includes('.dark-mobile'),
  '复合 dark 媒体查询在深色模式下应化简保留视口条件'
);
assert(
  darkCss.includes('#f2f2f7'),
  '非 dark 媒体块之外的基础浅色深灰黑字应自动提亮适配暗色背景'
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

console.log('mailCssSanitizer unit tests passed');
