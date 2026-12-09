// 邮件智能操作链接提取与纯文本安全自动链接化（同构零 DOM 依赖，浏览器与 Node 单测通用）

export interface SmartMailActionLink {
  url: string;
  label: string;
  isVerify: boolean;
}

export interface ResolveSmartMailLinkInput {
  verifyUrl?: string | null;
  subject?: string | null;
  htmlBody?: string | null;
  textBody?: string | null;
  direction?: string | null;
}

export interface PlainTextSegment {
  type: 'text' | 'link';
  text: string;
  href?: string;
}

const MAX_HTML_SCAN_CHARS = 192 * 1024;
const MAX_TEXT_SCAN_CHARS = 64 * 1024;

const RE_EXPLICIT_PROMO_SUBJECT =
  /(?:[<\[【(（]\s*(?:广告|推广|AD|Sponsored)\s*[>\]】)）]|^\s*(?:广告|推广)[:：\s])/i;

const RE_STATIC_ASSET_EXT =
  /\.(?:png|jpe?g|gif|svg|webp|ico|bmp|avif|css|js|mjs|woff2?|ttf|eot|otf|pdf|zip|gz|mp4|mp3)(?:[?#]|$)/i;

const RE_BAD_ACTION_URL_KEYWORDS =
  /(?:unsubscribe|optout|opt-out|email[-_]?preferences|notification[-_]?settings|manage[-_]?preferences|list-unsubscribe|go\.microsoft\.com\/fwlink|mailto:|tel:|twitter\.com|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|tiktok\.com|play\.google\.com|apps\.apple\.com|itunes\.apple\.com)/i;

const RE_BAD_ACTION_URL_PATH =
  /(?:^|\/)(?:privacy|privacy[-_]?policy|terms|terms[-_]?of[-_]?(?:service|use)|tos|legal|policy|policies|docs|documentation|help|help[-_]?center|support|about|careers|jobs|blog|press|contact|unsubscribe|preferences)(?:\/|$)/i;

const RE_BAD_ANCHOR_EXACT_LABEL =
  /^(?:退订|退訂|取消订阅|取消訂閱|管理订阅|管理訂閱|订阅偏好|訂閱偏好|邮件偏好|郵件偏好|通知设置|通知設定|隐私|隱私|隐私权|隱私權|隐私政策|隱私政策|隐私声明|隱私聲明|隱私權聲明|条款|條款|服务条款|服務條款|使用条款|使用條款|条款与条件|條款與條件|条款及细则|條款及細則|销售条款|銷售條款|法律|法律声明|法律聲明|法律信息|法律資訊|文档|文件|开发文档|開發文件|帮助|幫助|帮助中心|幫助中心|支持|技术支持|技術支援|联系我们|聯絡我們|聯繫我們|联系支持|联系支持部门|联系客服|聯繫客服|报告问题|回報問題|关于|關於|关于我们|關於我們|博客|部落格|加入我们|加入我們|在浏览器中查看|在瀏覽器中檢視|浏览器中查看|网页版查看|查看网页版|了解更多|瞭解更多|进一步了解|進一步瞭解|了解详情|瞭解詳情|点按此处|点击此处|點擊此處|点击这里|點擊這裡|unsubscribe|manage\s+(?:preferences|subscriptions?)|email\s+preferences|notification\s+settings|privacy|privacy\s+(?:policy|notice|statement)|terms|terms\s+of\s+(?:service|use)|terms\s*(?:&|and)\s*conditions|legal|docs|documentation|help|help\s+center|support|contact|contact\s+(?:us|support)|report\s+(?:a\s+)?problem|about|about\s+us|blog|careers|view\s+in\s+browser|view\s+online|web\s+version|open\s+in\s+browser|learn\s+more|read\s+more|more\s+info|click\s+here|tap\s+here)$/i;

const RE_ACTION_VERB_LABEL =
  /^(?:(?:create|open|view|go\s+to|get\s+started|start|launch|resume|continue|accept|join|manage|review|check|recover|reset|verify|confirm|activate|validate|authorize|approve|sign\s*in|log\s*in|complete|finish|set\s+up|upgrade|renew|download|reply|respond|visit|track|pay|claim|redeem|try|explore)\b|(?:创建|建立|新建|打开|開啟|查看|檢視|访问|前往|进入|進入|开始|開始|立即(?:开始|開始|体验|體驗|查看|檢視|前往|登录|登入|登錄|处理|處理|验证|驗證|确认|確認|激活|啟用|啟動|续费|續費|升级|升級|创建|建立|评价|評價|回复|回覆|使用)|继续|繼續|恢复|恢復|重置|重設|验证|驗證|确认|確認|激活|啟用|啟動|校验|校驗|绑定|綁定|登录|登入|登錄|授权|授權|批准|核准|接受|加入|管理|升级|升級|续费|續費|下载|下載|回复|回覆|完成|设置|設定))/i;

const RE_ZH_LEADING_VERB =
  /^(?:打开|開啟|查看|檢視|访问|前往|进入|進入|立即|创建|建立|新建|开始|開始|继续|繼續|恢复|恢復|重置|重設|验证|驗證|确认|確認|激活|啟用|啟動|校验|校驗|绑定|綁定|登录|登入|登錄|授权|授權|批准|核准|接受|加入|管理|升级|升級|续费|續費|下载|下載|回复|回覆|完成|设置|設定)/;

const RE_INVISIBLE_CHARS =
  /[\u00ad\u034f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  middot: '·',
  bull: '•',
  rarr: '→',
  raquo: '»',
  rsaquo: '›',
  ndash: '–',
  mdash: '—',
};

function decodeHtmlEntities(raw: string): string {
  if (!raw || !raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity[0] === '#') {
      const isHex = entity[1] === 'x' || entity[1] === 'X';
      const code = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return full;
    }
    const mapped = NAMED_HTML_ENTITIES[entity.toLowerCase()];
    return mapped !== undefined ? mapped : full;
  });
}

export function isSafeHttpActionUrl(raw?: string | null): boolean {
  const s = (raw || '').trim();
  if (!s || s.length > 2048) return false;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(s)) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function isCandidateCtaUrl(rawHref: string): boolean {
  if (!isSafeHttpActionUrl(rawHref)) return false;
  if (RE_STATIC_ASSET_EXT.test(rawHref)) return false;
  if (RE_BAD_ACTION_URL_KEYWORDS.test(rawHref)) return false;

  try {
    const u = new URL(rawHref);
    const cleanPath = u.pathname.replace(/\/+$/, '');
    if (RE_BAD_ACTION_URL_PATH.test(cleanPath)) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

function cleanAnchorTextLabel(innerHtml: string): string {
  if (!innerHtml) return '';
  const withoutTags = innerHtml.replace(/<[^>]+>/g, ' ');
  const unescaped = decodeHtmlEntities(withoutTags)
    .replace(RE_INVISIBLE_CHARS, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // 剥离尾部装饰性箭头或星号脚注，保留干净的按钮文案
  return unescaped.replace(/[\s→›»*>]+$/g, '').trim();
}

function isDisqualifiedCtaLabel(label: string): boolean {
  if (!label || label.length < 2 || label.length > 36) return true;
  if (/^(?:https?:\/\/|www\.)/i.test(label)) return true;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(label)) return true;
  // 过滤纯金额/数字与无空格纯大写订单编号（如收据号 MLYBHSMVH2）
  if (/^[0-9\s.,:：/¥￥$€£%+-]+$/.test(label)) return true;
  if (/^[A-Z0-9_-]{8,}$/.test(label) && /\d/.test(label)) return true;
  if (RE_BAD_ANCHOR_EXACT_LABEL.test(label)) return true;
  return false;
}

function hasNonWhiteOpaqueBgAttr(tagSnippet: string): boolean {
  if (!tagSnippet) return false;

  // 检查 HTML bgcolor="#c6ff00" 属性
  const bgAttrMatch = tagSnippet.match(/\bbgcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  if (bgAttrMatch) {
    const bgVal = (bgAttrMatch[1] || bgAttrMatch[2] || bgAttrMatch[3] || '').trim().toLowerCase();
    if (
      bgVal &&
      bgVal !== 'transparent' &&
      bgVal !== 'white' &&
      bgVal !== '#fff' &&
      bgVal !== '#ffffff' &&
      bgVal !== '#f8f9fa' &&
      bgVal !== '#f8fafc'
    ) {
      return true;
    }
  }

  // 检查内联 style 中的 background / background-color
  const styleMatch = tagSnippet.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  if (styleMatch) {
    const styleVal = (styleMatch[1] || styleMatch[2] || '').toLowerCase();
    const bgDecl = styleVal.match(/(?:^|[;\s])background(?:-color)?\s*:\s*([^;!]+)/i);
    if (bgDecl) {
      const c = bgDecl[1].trim();
      if (
        c &&
        c !== 'transparent' &&
        c !== 'none' &&
        c !== 'inherit' &&
        c !== 'initial' &&
        !/^(?:white|#fff(?:fff)?|#f[5-9a-f][f5-9a-f][f5-9a-f][f5-9a-f][f5-9a-f]|rgb\(\s*25[0-5]\s*,\s*25[0-5]\s*,\s*25[0-5]\s*\)|rgba\([^)]*,\s*0(?:\.0+)?\s*\))(?:\s|$)/i.test(
          c
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function detectVisualButtonTraits(
  aAttrs: string,
  innerHtml: string,
  beforeCtx: string,
  href: string
): {
  isVisualButton: boolean;
  hasOwnButtonBg: boolean;
  isBold: boolean;
  inFooterHint: boolean;
} {
  const lowerAttrs = aAttrs.toLowerCase();
  const lowerBefore = beforeCtx.toLowerCase();

  const inFooterHint =
    /\b(?:unsubscribe|legal|fine-print)\b/.test(lowerAttrs) ||
    /(?:<footer\b|(?:class|id)\s*=\s*["'][^"']*(?:footer|unsubscribe)[^"']*["'])/i.test(
      lowerBefore
    );

  const isBold =
    /font-weight\s*:\s*(?:bold|[6-9]00)\b/.test(lowerAttrs) ||
    /font-weight\s*:\s*(?:bold|[6-9]00)\b/i.test(innerHtml);

  const hasOwnButtonBg =
    hasNonWhiteOpaqueBgAttr(aAttrs) || hasNonWhiteOpaqueBgAttr(innerHtml);

  // 1. <a> 自身或内部嵌套胶囊表格（如 Google <a><table><td bgcolor="#1a73e8">）带显式按钮背景色、role="button" 或 btn/button/cta 类名
  let isVisualButton =
    hasOwnButtonBg ||
    /\brole\s*=\s*["']?button\b/i.test(aAttrs) ||
    /\bclass\s*=\s*["'][^"']*\b(?:btn|button|cta)\b[^"']*["']/i.test(aAttrs) ||
    /[?&]utm_(?:content|medium)=[^&]*button/i.test(href);

  // 2. <a> 自身呈现块级填充按钮盒模型（display: inline-block/block + padding + border-radius/border）
  if (!isVisualButton) {
    const hasBlockDisplay = /display\s*:\s*(?:inline-block|block|inline-flex|flex)\b/.test(
      lowerAttrs
    );
    const hasPadding = /padding(?:-(?:top|bottom|left|right))?\s*:\s*[1-9]/.test(
      lowerAttrs
    );
    const hasButtonShape = /(?:border-radius\s*:\s*[1-9]|border\s*:\s*[1-9]px\s+solid)/.test(
      lowerAttrs
    );
    if (hasBlockDisplay && hasPadding && (hasButtonShape || isBold)) {
      isVisualButton = true;
    }
  }

  // 3. React Email / MJML / Mailchimp 经典表格按钮：外层紧邻未闭合 <td> / <div> 承载按钮底色（如 <td style="background:#c6ff00"><p><a ...>）
  if (!isVisualButton) {
    const lastTdClose = lowerBefore.lastIndexOf('</td');
    const recentSlice = lastTdClose >= 0 ? beforeCtx.slice(lastTdClose) : beforeCtx;
    const wrapperTags = recentSlice.match(/<(?:td|div|span|p|table)\b[^>]*>/gi) || [];
    for (let i = wrapperTags.length - 1; i >= 0; i--) {
      const tag = wrapperTags[i];
      if (
        hasNonWhiteOpaqueBgAttr(tag) ||
        /\brole\s*=\s*["']?button\b/i.test(tag) ||
        /\bclass\s*=\s*["'][^"']*\b(?:btn|button|cta)\b[^"']*["']/i.test(tag)
      ) {
        isVisualButton = true;
        break;
      }
    }
  }

  return { isVisualButton, hasOwnButtonBg, isBold, inFooterHint };
}

function stripNonVisibleHtmlBlocks(rawHtml: string): string {
  return (
    rawHtml
      .slice(0, MAX_HTML_SCAN_CHARS)
      // 保留 <!--[if !mso]><!--> 现代客户端分支内容，仅剥离纯注释与 MSO 专有 <!--[if mso]>...<![endif]--> 块
      .replace(/<!--\[if\s+mso[^\]]*\]>[\s\S]*?<!\[endif\]-->/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(
        /<(?:script|style|head|title|svg|noscript)\b[^>]*>[\s\S]*?<\/(?:script|style|head|title|svg|noscript)>/gi,
        ' '
      )
      .replace(
        /<(?:div|span|p|td)\b[^>]*style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden)[^"']*["'][^>]*>[^<]*<\/(?:div|span|p|td)>/gi,
        ' '
      )
  );
}

function extractPrimaryCtaFromHtml(htmlBody: string): { url: string; label: string } | null {
  const cleanedHtml = stripNonVisibleHtmlBlocks(htmlBody);
  if (!cleanedHtml.trim()) return null;

  // 标记语义化 <footer>...</footer> 内部范围以便排除页脚链接
  const footerRanges: Array<[number, number]> = [];
  const reFooter = /<footer\b[^>]*>[\s\S]*?<\/footer>/gi;
  let fm: RegExpExecArray | null;
  while ((fm = reFooter.exec(cleanedHtml)) !== null) {
    footerRanges.push([fm.index, fm.index + fm[0].length]);
  }

  interface Candidate {
    url: string;
    label: string;
    score: number;
    isVisualButton: boolean;
    hasActionVerb: boolean;
  }

  const candidates: Candidate[] = [];
  const seenUrls = new Set<string>();
  const reAnchor = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = reAnchor.exec(cleanedHtml)) !== null) {
    const attrs = match[1] || '';
    const inner = match[2] || '';
    const pos = match.index;

    // 跳过隐藏链接（注意保留 mso-hide:all，它在现代非 Outlook 客户端中恰恰是可见的主按钮）
    if (/style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrs)) {
      continue;
    }

    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i);
    if (!hrefMatch) continue;
    const rawHref = decodeHtmlEntities(
      (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '').trim()
    );
    if (!isCandidateCtaUrl(rawHref)) continue;

    const label = cleanAnchorTextLabel(inner);
    if (isDisqualifiedCtaLabel(label)) continue;

    const insideFooterTag = footerRanges.some(([s, e]) => pos >= s && pos < e);
    if (insideFooterTag) continue;

    const beforeCtx = cleanedHtml.slice(Math.max(0, pos - 320), pos);
    const { isVisualButton, hasOwnButtonBg, isBold, inFooterHint } =
      detectVisualButtonTraits(attrs, inner, beforeCtx, rawHref);
    const hasActionVerb = RE_ACTION_VERB_LABEL.test(label);

    // 兼容 Discourse 等将主回复按钮包裹在 <div class="footer highlight"> 内的布局：若自身带显式按钮底色且为动作词则放行，普通灰字页脚链接照常跳过
    if (inFooterHint && !(hasOwnButtonBg && hasActionVerb)) {
      continue;
    }
    let score = 0;
    if (isVisualButton) score += 55;
    if (hasActionVerb) score += 35;
    if (isBold) score += 10;
    if (candidates.length === 0) score += 10;

    seenUrls.add(rawHref);
    candidates.push({
      url: rawHref,
      label,
      score,
      isVisualButton,
      hasActionVerb,
    });
  }

  if (candidates.length === 0) return null;

  // 若整封邮件仅包含 1~2 个聚焦有效操作链接（典型事务通知邮件），为具备动作语义的主链接赋予聚焦加分
  if (seenUrls.size <= 2) {
    for (const c of candidates) {
      if (c.hasActionVerb || c.isVisualButton) {
        c.score += 15;
      }
    }
  }

  let best = candidates[0];
  let secondBestScore = -1;
  for (let i = 1; i < candidates.length; i++) {
    const cur = candidates[i];
    if (cur.score > best.score) {
      secondBestScore = best.score;
      best = cur;
    } else if (cur.score > secondBestScore && cur.url !== best.url) {
      secondBestScore = cur.score;
    }
  }

  // 多链接周报/商品目录邮件防误提：超过 8 个候选链接时，必须同时具备视觉按钮 + 动作动词且显著领先其它链接
  if (seenUrls.size > 8) {
    if (!best.isVisualButton || !best.hasActionVerb || best.score - secondBestScore < 15) {
      return null;
    }
  }

  if (best.score >= 50) {
    return { url: best.url, label: best.label };
  }
  return null;
}

const RE_RAW_HTTP_TOKEN =
  /https?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]+/gi;

function trimUrlTrailingPunctuation(rawToken: string): { url: string; trailing: string } {
  let end = rawToken.length;
  const openParens = (rawToken.match(/\(/g) || []).length;
  let closeParens = (rawToken.match(/\)/g) || []).length;

  while (end > 0) {
    const ch = rawToken[end - 1];
    if (ch === ')') {
      if (closeParens > openParens) {
        closeParens--;
        end--;
        continue;
      }
      break;
    }
    if (/[.,;:!?'"\]}>，。；：！？）》】’”]/.test(ch)) {
      end--;
      continue;
    }
    break;
  }

  return {
    url: rawToken.slice(0, end),
    trailing: rawToken.slice(end),
  };
}

function extractPrimaryCtaFromPlainText(textBody: string): { url: string; label: string } | null {
  const src = textBody.slice(0, MAX_TEXT_SCAN_CHARS);
  if (!src.trim()) return null;

  interface TextCandidate {
    url: string;
    label: string;
    score: number;
  }

  const candidates: TextCandidate[] = [];
  const lines = src.replace(/\r\n/g, '\n').split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    RE_RAW_HTTP_TOKEN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = RE_RAW_HTTP_TOKEN.exec(line)) !== null) {
      const { url } = trimUrlTrailingPunctuation(m[0]);
      if (!isCandidateCtaUrl(url)) continue;

      const prefixOnLine = line
        .slice(0, m.index)
        .replace(/[:：\-\s[\]()（）<>]+$/g, '')
        .trim();
      const prevLine = i > 0 ? lines[i - 1].replace(/[:：\-\s]+$/g, '').trim() : '';
      const rawLabel = prefixOnLine || (prevLine.length <= 36 ? prevLine : '');

      if (rawLabel && RE_BAD_ANCHOR_EXACT_LABEL.test(rawLabel)) {
        continue;
      }

      const cleanLabel =
        rawLabel && !isDisqualifiedCtaLabel(rawLabel) ? rawLabel : '';
      let score = 0;
      if (cleanLabel && RE_ACTION_VERB_LABEL.test(cleanLabel)) {
        score += 55;
      } else if (cleanLabel && prefixOnLine) {
        score += 35;
      }
      if (candidates.length === 0) {
        score += 10;
      }

      candidates.push({ url, label: cleanLabel, score });
    }
  }

  if (candidates.length === 0 || candidates.length > 6) return null;
  if (candidates.length === 1 && candidates[0].label) {
    candidates[0].score += 15;
  }

  let best = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    if (candidates[i].score > best.score) {
      best = candidates[i];
    }
  }

  return best.score >= 50 ? { url: best.url, label: best.label } : null;
}

/**
 * 解析邮件顶部智能胶囊栏应展示的快捷链接：
 * 1. 优先采用后端提取的高置信验证/安全确认链接 `verifyUrl`；
 * 2. 若无 `verifyUrl`，从非广告入站邮件的 HTML CTA 按钮或纯文本引导行中智能提取主操作链接（如 `Create a new box`、`Get started`）。
 */
export function resolveSmartMailActionLink(
  input: ResolveSmartMailLinkInput
): SmartMailActionLink | null {
  const verifyTrimmed = (input.verifyUrl || '').trim();
  if (isSafeHttpActionUrl(verifyTrimmed)) {
    return {
      url: verifyTrimmed,
      label: '',
      isVerify: true,
    };
  }

  if (input.direction === 'outbound') {
    return null;
  }

  const subject = (input.subject || '').trim();
  if (subject && RE_EXPLICIT_PROMO_SUBJECT.test(subject)) {
    return null;
  }

  const htmlBody = input.htmlBody || '';
  if (htmlBody.trim()) {
    const fromHtml = extractPrimaryCtaFromHtml(htmlBody);
    if (fromHtml) {
      return {
        url: fromHtml.url,
        label: fromHtml.label,
        isVerify: false,
      };
    }
  }

  const textBody = input.textBody || '';
  if (!htmlBody.trim() && textBody.trim()) {
    const fromText = extractPrimaryCtaFromPlainText(textBody);
    if (fromText) {
      return {
        url: fromText.url,
        label: fromText.label,
        isVerify: false,
      };
    }
  }

  return null;
}

/**
 * 生成顶部快捷胶囊按钮的显示文案
 */
export function formatSmartActionButtonLabel(
  actionLink: SmartMailActionLink,
  isEn: boolean
): string {
  if (actionLink.isVerify) {
    return isEn ? 'Open Link' : '打开确认链接';
  }
  const label = (actionLink.label || '').trim();
  if (!label) {
    return isEn ? 'Open Link' : '打开操作链接';
  }
  if (isEn) {
    return label;
  }
  if (RE_ZH_LEADING_VERB.test(label)) {
    return label;
  }
  return `打开 · ${label}`;
}

/**
 * 将纯文本邮件正文安全切分为普通文本与可点击 http(s) 链接片段（自动剥离句尾标点，保留成对括号）
 */
export function splitPlainTextWithLinks(text: string): PlainTextSegment[] {
  if (!text) return [];
  const segments: PlainTextSegment[] = [];
  let cursor = 0;

  RE_RAW_HTTP_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RE_RAW_HTTP_TOKEN.exec(text)) !== null) {
    const start = match.index;
    const rawToken = match[0];
    const { url, trailing } = trimUrlTrailingPunctuation(rawToken);

    if (!isSafeHttpActionUrl(url)) {
      continue;
    }

    if (start > cursor) {
      segments.push({
        type: 'text',
        text: text.slice(cursor, start),
      });
    }

    segments.push({
      type: 'link',
      text: url,
      href: url,
    });

    cursor = start + rawToken.length - trailing.length;
  }

  if (cursor < text.length) {
    segments.push({
      type: 'text',
      text: text.slice(cursor),
    });
  }

  return segments;
}
