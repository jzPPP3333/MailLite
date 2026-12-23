import { stripTrackingParamsPreservingOrder } from '../utils/trackingStrip.ts';

const NAMED_CSS_RGB: Record<string, [number, number, number]> = {
  white: [255, 255, 255],
  whitesmoke: [245, 245, 245],
  snow: [255, 250, 250],
  ivory: [255, 255, 240],
  ghostwhite: [248, 248, 255],
  aliceblue: [240, 248, 255],
  floralwhite: [255, 250, 240],
  linen: [250, 240, 230],
  oldlace: [253, 245, 230],
  seashell: [255, 245, 238],
  mintcream: [245, 255, 250],
  azure: [240, 255, 255],
  honeydew: [240, 255, 240],
  lavenderblush: [255, 240, 245],
  beige: [245, 245, 220],
  antiquewhite: [250, 235, 215],
  cornsilk: [255, 248, 220],
  gainsboro: [220, 220, 220],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  silver: [192, 192, 192],
  black: [0, 0, 0],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  darkgray: [80, 80, 80],
  darkslategray: [47, 79, 79],
  darkslategrey: [47, 79, 79],
  midnightblue: [25, 25, 112],
  darkslateblue: [72, 61, 139],
  indigo: [75, 0, 130],
  maroon: [128, 0, 0],
  darkred: [139, 0, 0],
  darkgreen: [0, 100, 0],
  navy: [0, 0, 128],
  darkblue: [0, 0, 139],
  mediumblue: [0, 0, 205],
  blue: [0, 0, 255],
};

// 安全保留的选择器标点转义字符（如 Tailwind 的 .sm\:px-6、.w-1\/2、.\!mt-0），防止删去反斜杠后破坏选择器语法
const SAFE_SELECTOR_ESCAPED_PUNCT = /^[:.!#/[\]()%+~>,*&^$=|]$/;

export function isOwnInlineAttachmentUrl(u: string, messageId: number): boolean {
  if (messageId <= 0) return false;
  const re = new RegExp(
    `^/api/messages/${messageId}/attachments/\\d+(?:\\?inline=1)?$`,
    'i'
  );
  return re.test(u);
}

export function sanitizeSrcset(raw: string, allowRemoteImages: boolean): string {
  if (!allowRemoteImages || !raw.trim()) return '';
  // 状态机扫描 URL + 可选合法描述符：保留 Cloudinary/Substack 路径内紧邻无空白的 w_424,c_limit 逗号参数，
  // 同时封死描述符后夹带同源路径（如 `1x, /api/messages/999/attachments/1 2x`）
  const input = raw.trim();
  const len = input.length;
  let i = 0;
  const candidates: string[] = [];

  while (i < len) {
    while (i < len && /[\s,]/.test(input[i])) {
      i++;
    }
    if (i >= len) break;

    const candStart = i;
    while (i < len && !/\s/.test(input[i])) {
      if (input[i] === ',' && (i + 1 >= len || /[\s,]/.test(input[i + 1]))) {
        break;
      }
      i++;
    }

    if (i >= len || input[i] === ',') {
      candidates.push(input.slice(candStart, i).trim());
      if (i < len && input[i] === ',') i++;
      continue;
    }

    while (i < len && input[i] !== ',') {
      i++;
    }
    candidates.push(input.slice(candStart, i).trim());
    if (i < len && input[i] === ',') i++;
  }

  const safeParts: string[] = [];
  for (const item of candidates) {
    if (!item) continue;
    const tokens = item.split(/\s+/).filter(Boolean);
    if (tokens.length === 0 || tokens.length > 2) continue;
    const url = tokens[0].replace(/["'<>\\\u0000-\u001f]/g, '');
    const descriptor = tokens[1] || '';
    if (descriptor && !/^\d+(?:\.\d+)?[wx]$/i.test(descriptor)) {
      continue;
    }
    if (/^https?:\/\//i.test(url) || url.startsWith('//')) {
      const normalized = url.startsWith('//') ? `https:${url}` : url;
      safeParts.push(descriptor ? `${normalized} ${descriptor}` : normalized);
    }
  }
  return safeParts.join(', ');
}

function decodeCssEscapes(css: string): string {
  return css
    .replace(/\\\r?\n/g, '')
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return '';
      try {
        const ch = String.fromCodePoint(cp);
        if (SAFE_SELECTOR_ESCAPED_PUNCT.test(ch)) {
          return `\\${ch}`;
        }
        return ch;
      } catch {
        return '';
      }
    })
    .replace(/\\([\s\S])/g, (_m, ch: string) => {
      if (SAFE_SELECTOR_ESCAPED_PUNCT.test(ch)) {
        return `\\${ch}`;
      }
      return ch;
    });
}

function sanitizeCssUrlToken(
  rawUrl: string,
  messageId: number,
  allowRemoteImages: boolean
): string {
  const u = (rawUrl || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim()
    .replace(/["'()\\\r\n\u0000-\u001f]/g, '');
  if (!u) return 'none';
  if (isOwnInlineAttachmentUrl(u, messageId)) {
    return `url("${u}")`;
  }
  if (/^data:image\/(?:png|jpe?g|gif|webp|bmp|x-icon);/i.test(u)) {
    return `url("${u}")`;
  }
  if (/^https?:\/\//i.test(u) || u.startsWith('//')) {
    if (!allowRemoteImages) return 'none';
    const normalized = u.startsWith('//') ? `https:${u}` : u;
    return `url("${normalized}")`;
  }
  return 'none';
}

function replaceBalancedCssFunction(
  css: string,
  fnStartPattern: RegExp,
  replacer: (fnHeader: string, inner: string) => string
): string {
  const re = new RegExp(
    fnStartPattern.source,
    fnStartPattern.flags.includes('g')
      ? fnStartPattern.flags
      : `${fnStartPattern.flags}g`
  );
  let result = '';
  let cursor = 0;

  while (cursor < css.length) {
    re.lastIndex = cursor;
    const match = re.exec(css);
    if (!match) {
      result += css.slice(cursor);
      break;
    }

    const startIdx = match.index;
    const header = match[0];
    const openParenEnd = startIdx + header.length;

    let depth = 1;
    let i = openParenEnd;
    let quote: string | null = null;
    while (i < css.length && depth > 0) {
      const ch = css[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
      } else {
        if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '(') {
          depth++;
        } else if (ch === ')') {
          depth--;
        }
      }
      i++;
    }

    result += css.slice(cursor, startIdx);
    const innerEnd = depth === 0 ? i - 1 : css.length;
    const inner = css.slice(openParenEnd, innerEnd);
    result += replacer(header, inner);
    cursor = i;
  }

  return result;
}

// 引号与括号感知地循环剥离所有 CSS @import 语句，跳过引号内分号直至顶层 `;`、`}` 或末尾
export function stripCssAtImports(css: string): string {
  let current = css;
  const re = /@import\b/i;
  while (true) {
    const match = re.exec(current);
    if (!match) break;

    const startIdx = match.index;
    let i = startIdx + match[0].length;
    let quote: string | null = null;
    let parenDepth = 0;
    let end = current.length;

    while (i < current.length) {
      const ch = current[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
      } else {
        if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '(') {
          parenDepth++;
        } else if (ch === ')') {
          if (parenDepth > 0) parenDepth--;
        } else if (parenDepth === 0 && ch === ';') {
          end = i + 1;
          break;
        } else if (parenDepth === 0 && ch === '}') {
          end = i;
          break;
        }
      }
      i++;
    }

    current = `${current.slice(0, startIdx)} ${current.slice(end)}`;
  }
  return current;
}

// 引号感知剥离 CSS 注释，避免破坏引号字符串内的 `/*`（如 data URI 或 content 字符串）
function stripCssComments(css: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < css.length) {
    const ch = css[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < css.length) {
        out += css[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      i += 2;
      while (i < css.length && !(css[i] === '*' && css[i + 1] === '/')) {
        i++;
      }
      i += 2;
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

// 将 image-set(...) 内所有非 url(...) / 非合法 type(...) 的裸引号地址统一包为 url("...")，交由后续白名单统一裁决
function normalizeImageSetInnerQuotes(inner: string): string {
  let res = '';
  let i = 0;
  while (i < inner.length) {
    const isIdentStart = i === 0 || !/[a-z0-9_-]/i.test(inner[i - 1]);
    if (isIdentStart) {
      const rest = inner.slice(i);
      const urlPrefix = /^url\s*\(/i.exec(rest);
      if (urlPrefix) {
        let depth = 1;
        let j = i + urlPrefix[0].length;
        let q: string | null = null;
        while (j < inner.length && depth > 0) {
          const c = inner[j];
          if (q) {
            if (c === '\\') {
              j += 2;
              continue;
            }
            if (c === q) q = null;
          } else if (c === '"' || c === "'") {
            q = c;
          } else if (c === '(') {
            depth++;
          } else if (c === ')') {
            depth--;
          }
          j++;
        }
        res += inner.slice(i, j);
        i = j;
        continue;
      }

      const typeMatch = /^type\s*\(\s*(['"])(image\/[a-z0-9.+-]+)\1\s*\)/i.exec(
        rest
      );
      if (typeMatch) {
        res += typeMatch[0];
        i += typeMatch[0].length;
        continue;
      }
    }

    const ch = inner[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < inner.length) {
        if (inner[j] === '\\') {
          j += 2;
          continue;
        }
        if (inner[j] === ch) break;
        j++;
      }
      const rawAddr = inner
        .slice(i + 1, j)
        .replace(/["'()\\\r\n\u0000-\u001f]/g, '');
      res += `url("${rawAddr}")`;
      i = j < inner.length ? j + 1 : inner.length;
      continue;
    }

    res += ch;
    i++;
  }
  return res;
}

export function sanitizeCssValueUrls(
  css: string,
  messageId: number,
  allowRemoteImages: boolean
): string {
  let out = stripCssAtImports(decodeCssEscapes(stripCssComments(css)));
  out = replaceBalancedCssFunction(out, /\bexpression\s*\(/gi, () => ' ');
  out = out
    .replace(/@font-face\s*\{[^}]*(?:https?:)?\/\/[^}]*\}/gi, ' ')
    .replace(/expression\s*\([^)]*\)/gi, ' ')
    .replace(/(?:javascript|vbscript)\s*:/gi, ' ')
    .replace(/(?:-moz-binding|behavior)\s*:[^;{}]*/gi, ' ')
    .replace(/position\s*:\s*(?:fixed|sticky)\b/gi, 'position: static');

  if (!allowRemoteImages) {
    out = replaceBalancedCssFunction(
      out,
      /(?:-\w+-)?image-set\s*\(/gi,
      () => 'none'
    );
  } else {
    out = replaceBalancedCssFunction(
      out,
      /(?:-\w+-)?image-set\s*\(/gi,
      (open, inner) => `${open}${normalizeImageSetInnerQuotes(inner)})`
    );
  }

  out = replaceBalancedCssFunction(out, /\burl\s*\(/gi, (_open, rawUrl) =>
    sanitizeCssUrlToken(rawUrl, messageId, allowRemoteImages)
  );

  // 所有重写完成后再次循环剥离，彻底杜绝链式替换拼合出 @import
  return stripCssAtImports(out);
}

function parseCssChannelValue(token: string, isAlpha: boolean): number {
  const t = token.trim();
  if (!t) return NaN;
  if (t.endsWith('%')) {
    const pct = parseFloat(t.slice(0, -1));
    if (!Number.isFinite(pct)) return NaN;
    const clamped = Math.min(100, Math.max(0, pct));
    return isAlpha ? clamped / 100 : (clamped / 100) * 255;
  }
  const num = parseFloat(t);
  if (!Number.isFinite(num)) return NaN;
  return isAlpha ? Math.min(1, Math.max(0, num)) : Math.min(255, Math.max(0, num));
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const normH = (((h % 360) + 360) % 360) / 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((normH * 6) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  const sector = Math.floor(normH * 6);
  switch (sector) {
    case 0:
      r1 = c; g1 = x; b1 = 0;
      break;
    case 1:
      r1 = x; g1 = c; b1 = 0;
      break;
    case 2:
      r1 = 0; g1 = c; b1 = x;
      break;
    case 3:
      r1 = 0; g1 = x; b1 = c;
      break;
    case 4:
      r1 = x; g1 = 0; b1 = c;
      break;
    default:
      r1 = c; g1 = 0; b1 = x;
      break;
  }
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

export function parseSimpleCssColor(
  raw: string,
  allowBareHex = false
): [number, number, number, number] | null {
  const s = (raw || '')
    .toLowerCase()
    .trim()
    .replace(/!important$/i, '')
    .trim();
  if (
    !s ||
    s === 'transparent' ||
    s === 'inherit' ||
    s === 'initial' ||
    s === 'unset' ||
    s === 'none' ||
    s === 'currentcolor'
  ) {
    return null;
  }
  if (NAMED_CSS_RGB[s]) {
    const [r, g, b] = NAMED_CSS_RGB[s];
    return [r, g, b, 1];
  }
  const hexCandidate = s.startsWith('#')
    ? s.slice(1)
    : allowBareHex && /^[0-9a-f]{3}(?:[0-9a-f]{3})?$/.test(s)
    ? s
    : '';
  if (hexCandidate) {
    if (hexCandidate.length === 3 || hexCandidate.length === 4) {
      const r = parseInt(hexCandidate[0] + hexCandidate[0], 16);
      const g = parseInt(hexCandidate[1] + hexCandidate[1], 16);
      const b = parseInt(hexCandidate[2] + hexCandidate[2], 16);
      const a =
        hexCandidate.length === 4
          ? parseInt(hexCandidate[3] + hexCandidate[3], 16) / 255
          : 1;
      if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, a];
    } else if (hexCandidate.length === 6 || hexCandidate.length === 8) {
      const r = parseInt(hexCandidate.slice(0, 2), 16);
      const g = parseInt(hexCandidate.slice(2, 4), 16);
      const b = parseInt(hexCandidate.slice(4, 6), 16);
      const a =
        hexCandidate.length === 8
          ? parseInt(hexCandidate.slice(6, 8), 16) / 255
          : 1;
      if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, a];
    }
    return null;
  }
  const m = s.match(/^rgba?\(\s*([^)]+)\s*\)$/);
  if (m) {
    const parts = m[1].replace(/\//g, ',').split(/[,\s]+/).filter(Boolean);
    if (parts.length >= 3) {
      const r = parseCssChannelValue(parts[0], false);
      const g = parseCssChannelValue(parts[1], false);
      const b = parseCssChannelValue(parts[2], false);
      const a = parts.length >= 4 ? parseCssChannelValue(parts[3], true) : 1;
      if ([r, g, b, a].every(Number.isFinite)) return [r, g, b, a];
    }
  }
  const hm = s.match(/^hsla?\(\s*([^)]+)\s*\)$/);
  if (hm) {
    const parts = hm[1].replace(/\//g, ',').split(/[,\s]+/).filter(Boolean);
    if (parts.length >= 3) {
      const hueRaw = parts[0].replace(/deg$/i, '');
      const h = parseFloat(hueRaw);
      const satPct = parseFloat(parts[1].replace(/%$/, ''));
      const ligPct = parseFloat(parts[2].replace(/%$/, ''));
      const a = parts.length >= 4 ? parseCssChannelValue(parts[3], true) : 1;
      if ([h, satPct, ligPct, a].every(Number.isFinite)) {
        const [r, g, b] = hslToRgb(
          h,
          Math.min(1, Math.max(0, satPct / 100)),
          Math.min(1, Math.max(0, ligPct / 100))
        );
        return [r, g, b, a];
      }
    }
  }
  return null;
}

export function remapColorForDark(
  raw: string,
  isBackground: boolean,
  allowBareHex = false
): string | null {
  const parsed = parseSimpleCssColor(raw, allowBareHex);
  if (!parsed) return null;
  const [r, g, b, a] = parsed;
  if (a < 0.15) return null;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const chroma = maxC - minC;
  const sat = maxC > 0 ? chroma / maxC : 0;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  if (isBackground) {
    // 仅将高亮度浅灰白背景平滑压暗为中性石墨灰，与暗色阅读容器/气泡自然融合
    if (lum >= 0.78 && sat <= 0.25) {
      return lum >= 0.93 ? '#1e1e20' : '#262628';
    }
    return null;
  }
  if (lum <= 0.48) {
    // 兼顾低 HSV 饱和度灰黑与极暗低色差冷/暖炭黑（如 Tailwind gray-900 #111827、slate-900 #0f172a、slate-800 #1e293b）
    if (sat <= 0.24 || (lum <= 0.24 && chroma <= 36)) {
      return lum <= 0.28 ? '#f2f2f7' : '#d1d1d6';
    }
    if (b > r + 25 && b > g + 10 && lum <= 0.45) {
      return '#4da3ff';
    }
  }
  return null;
}

export function remapBorderColorForDark(raw: string): string | null {
  const parsed = parseSimpleCssColor(raw, false);
  if (!parsed) return null;
  const [r, g, b, a] = parsed;
  if (a < 0.18) return null;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum >= 0.75 && sat <= 0.25) {
    return 'rgba(148, 163, 184, 0.24)';
  }
  return null;
}

const CSS_COLOR_TOKEN_RE =
  /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\(\s*[^)]+\)|(?:\b[a-z]{3,20}\b)/gi;

// 识别邮件浅色信纸三段式边框切图（如 Google Play email_top/mid/bottom.png）及防暗色纯白/浅白底贴图（如 white-bg_580x88px.png）
const LIGHT_PAPER_BG_IMAGE_URL_RE =
  /(?:^|[/#?_-])(?:(?:email|mail|paper|card|box|shadow|border|frame)[_-]?(?:top|mid|middle|bottom|cap|slice)\.(?:png|gif|jpe?g|webp)(?:$|[?#&])|(?:white|light)[_-]?(?:bg|background|tile|pixel|spacer|fill)(?:[_.\-0-9x]|$)|(?:bg|background)[_-]?(?:white|light)(?:[_.\-0-9x]|$))/i;

const LIGHT_PAPER_CAP_URL_RE =
  /(?:^|[/#?_-])(?:email|mail|paper|card|box|shadow|border|frame)[_-]?(?:bottom|cap)\.(?:png|gif|jpe?g|webp)(?:$|[?#&])/i;

function cleanRawCssUrlCandidate(rawUrl: string): string {
  return (rawUrl || '')
    .trim()
    .replace(/^url\s*\(/i, '')
    .replace(/\)$/, '')
    .trim()
    .replace(/^(?:&#0*39;|&apos;|&quot;|['"])+|(?:&#0*39;|&apos;|&quot;|['"])+$/gi, '')
    .replace(/%2f/gi, '/')
    .trim();
}

export function isLightPaperBgImageUrl(rawUrl: string): boolean {
  const cleaned = cleanRawCssUrlCandidate(rawUrl);
  if (!cleaned || /^data:/i.test(cleaned)) return false;
  return LIGHT_PAPER_BG_IMAGE_URL_RE.test(cleaned);
}

export function isLightPaperBottomCapUrl(rawUrl: string): boolean {
  const cleaned = cleanRawCssUrlCandidate(rawUrl);
  if (!cleaned || /^data:/i.test(cleaned)) return false;
  return LIGHT_PAPER_CAP_URL_RE.test(cleaned);
}

// 引号、注释与圆括号深度感知的 CSS 声明切分器，避免劈断 data:image/...;base64,... 或引号字体名中的分号
export function splitCssDeclarations(styleText: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote: string | null = null;
  let parenDepth = 0;
  for (let i = 0; i < styleText.length; i++) {
    const ch = styleText[i];
    if (quote) {
      if (ch === '\\' && i + 1 < styleText.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && styleText[i + 1] === '*') {
      i += 2;
      while (
        i < styleText.length &&
        !(styleText[i] === '*' && styleText[i + 1] === '/')
      ) {
        i++;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
    } else if (parenDepth === 0 && ch === ';') {
      parts.push(styleText.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(styleText.slice(start));
  return parts;
}

// 仅在 url(...) 括号外部对颜色 token 执行映射，避免误改 URL 路径内的颜色英文单词（如 /white/hero.png）
function remapColorTokensOutsideUrls(
  val: string,
  mapper: (tok: string) => string | null
): { text: string; changed: boolean; lastMapped: string | null } {
  let changed = false;
  let lastMapped: string | null = null;
  const segments: string[] = [];
  let cursor = 0;
  const urlRe = /\burl\s*\(/gi;

  while (cursor < val.length) {
    urlRe.lastIndex = cursor;
    const m = urlRe.exec(val);
    if (!m) {
      segments.push(
        val.slice(cursor).replace(CSS_COLOR_TOKEN_RE, (tok) => {
          const mapped = mapper(tok);
          if (mapped) {
            changed = true;
            lastMapped = mapped;
            return mapped;
          }
          return tok;
        })
      );
      break;
    }
    if (m.index > cursor) {
      segments.push(
        val.slice(cursor, m.index).replace(CSS_COLOR_TOKEN_RE, (tok) => {
          const mapped = mapper(tok);
          if (mapped) {
            changed = true;
            lastMapped = mapped;
            return mapped;
          }
          return tok;
        })
      );
    }
    let depth = 1;
    let i = m.index + m[0].length;
    let quote: string | null = null;
    while (i < val.length && depth > 0) {
      const c = val[i];
      if (quote) {
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '(') {
        depth++;
      } else if (c === ')') {
        depth--;
      }
      i++;
    }
    segments.push(val.slice(m.index, i));
    cursor = i;
  }

  return { text: segments.join(''), changed, lastMapped };
}

function extractCssUrlsFromValue(val: string): string[] {
  const urls: string[] = [];
  replaceBalancedCssFunction(val, /\burl\s*\(/gi, (_header, inner) => {
    urls.push(inner);
    return '';
  });
  return urls;
}

// 识别邮件防反色常用的纯浅白渐变（如 linear-gradient(#fff, #fff)）：仅当渐变内全部颜色色标均为浅白底色时统一压暗，保留彩色品牌渐变
function remapPureLightGradientValue(val: string): string | null {
  if (!/gradient\s*\(/i.test(val) || /url\s*\(/i.test(val)) {
    return null;
  }
  let colorCount = 0;
  let allLightBg = true;
  const replaced = replaceBalancedCssFunction(
    val,
    /(?:-\w+-)?(?:linear|radial)-gradient\s*\(/gi,
    (header, inner) => {
      const nextInner = inner.replace(CSS_COLOR_TOKEN_RE, (tok) => {
        const parsed = parseSimpleCssColor(tok, false);
        if (!parsed) return tok;
        colorCount++;
        const mapped = remapColorForDark(tok, true, false);
        if (!mapped) {
          allLightBg = false;
          return tok;
        }
        return mapped;
      });
      return `${header}${nextInner})`;
    }
  );
  return colorCount > 0 && allLightBg ? replaced : null;
}

function remapCompositeColorTokens(
  val: string,
  mapper: (tok: string) => string | null
): string | null {
  let changed = false;
  const next = val.replace(CSS_COLOR_TOKEN_RE, (tok) => {
    const mapped = mapper(tok);
    if (mapped) {
      changed = true;
      return mapped;
    }
    return tok;
  });
  return changed ? next : null;
}

export interface AdaptCssDarkOptions {
  hasLightBgContext?: boolean;
}

function adaptSingleDeclarationBlockForDark(
  blockText: string,
  hasLightBgContext = false
): string {
  const rawDecls = splitCssDeclarations(blockText);
  let hasRemappedLightBg = hasLightBgContext;
  let hasNoRepeatOrCover = false;
  let strippedBottomCap = false;

  // 预扫描同一声明块：识别是否显式带有被压暗的浅白背景色及非平铺修饰（no-repeat / cover / contain）
  for (const seg of rawDecls) {
    const colon = seg.indexOf(':');
    if (colon <= 0) continue;
    const prop = seg.slice(0, colon).trim().toLowerCase();
    const val = seg
      .slice(colon + 1)
      .replace(/\s*!important\s*$/i, '')
      .trim();
    if (!val) continue;
    const lowerVal = val.toLowerCase();

    if (prop === 'background-repeat' && lowerVal.includes('no-repeat')) {
      hasNoRepeatOrCover = true;
    } else if (
      prop === 'background-size' &&
      /\b(?:cover|contain)\b/i.test(lowerVal)
    ) {
      hasNoRepeatOrCover = true;
    } else if (prop === 'background' || prop === 'background-color') {
      if (/\bno-repeat\b/i.test(lowerVal)) {
        hasNoRepeatOrCover = true;
      }
      if (!lowerVal.includes('url(')) {
        if (remapColorForDark(val, true, false)) {
          hasRemappedLightBg = true;
        } else if (prop === 'background') {
          const outside = remapColorTokensOutsideUrls(val, (tok) =>
            remapColorForDark(tok, true, false)
          );
          if (outside.changed) hasRemappedLightBg = true;
        }
      } else if (prop === 'background') {
        const outside = remapColorTokensOutsideUrls(val, (tok) =>
          remapColorForDark(tok, true, false)
        );
        if (outside.changed) hasRemappedLightBg = true;
      }
    }
  }

  let anyChanged = false;
  const adaptedDecls = rawDecls.map((seg) => {
    const colon = seg.indexOf(':');
    if (colon <= 0) return seg;
    const left = seg.slice(0, colon);
    const prop = left.trim();
    const lowerProp = prop.toLowerCase();
    if (
      !/^(?:background-color|background-image|background|color|border(?:-(?:top|right|bottom|left))?(?:-color)?)$/i.test(
        lowerProp
      )
    ) {
      return seg;
    }

    const leadingWSMatch = /^[\s\r\n]*/.exec(left);
    const leadingWS = leadingWSMatch ? leadingWSMatch[0] : '';
    let trimmed = seg.slice(colon + 1).trim();
    let impSuffix = '';
    if (/!important$/i.test(trimmed)) {
      impSuffix = ' !important';
      trimmed = trimmed.replace(/\s*!important$/i, '').trim();
    }
    if (!trimmed) return seg;
    const lowerVal = trimmed.toLowerCase();

    if (lowerVal.includes('url(')) {
      if (lowerProp !== 'background' && lowerProp !== 'background-image') {
        return seg;
      }
      const urls = extractCssUrlsFromValue(trimmed);
      const hasPaperUrl =
        urls.length > 0 && urls.some((u) => isLightPaperBgImageUrl(u));
      if (urls.some((u) => isLightPaperBottomCapUrl(u))) {
        strippedBottomCap = true;
      }
      const localNoRepeat =
        hasNoRepeatOrCover || /\bno-repeat\b/i.test(lowerVal);
      const shouldStripTileOnLightBg =
        urls.length > 0 && hasRemappedLightBg && !localNoRepeat;

      if (hasPaperUrl || shouldStripTileOnLightBg) {
        anyChanged = true;
        if (lowerProp === 'background-image') {
          return `${leadingWS}${prop}: none${impSuffix}`;
        }
        const outside = remapColorTokensOutsideUrls(trimmed, (tok) =>
          remapColorForDark(tok, true, false)
        );
        const replacementBg = outside.lastMapped || 'none';
        return `${leadingWS}${prop}: ${replacementBg}${impSuffix}`;
      }

      if (lowerProp === 'background') {
        const outside = remapColorTokensOutsideUrls(trimmed, (tok) =>
          remapColorForDark(tok, true, false)
        );
        if (outside.changed) {
          anyChanged = true;
          return `${leadingWS}${prop}: ${outside.text}${impSuffix}`;
        }
      }
      return seg;
    }

    if (lowerVal.includes('gradient(')) {
      if (lowerProp === 'background' || lowerProp === 'background-image') {
        const mappedGrad = remapPureLightGradientValue(trimmed);
        if (mappedGrad) {
          anyChanged = true;
          return `${leadingWS}${prop}: ${mappedGrad}${impSuffix}`;
        }
      }
      return seg;
    }

    if (lowerProp.startsWith('border')) {
      const directBorder = remapBorderColorForDark(trimmed);
      if (directBorder) {
        anyChanged = true;
        return `${leadingWS}${prop}: ${directBorder}${impSuffix}`;
      }
      const compBorder = remapCompositeColorTokens(
        trimmed,
        remapBorderColorForDark
      );
      if (compBorder) {
        anyChanged = true;
        return `${leadingWS}${prop}: ${compBorder}${impSuffix}`;
      }
      return seg;
    }

    if (lowerProp === 'background-image') {
      return seg;
    }

    const isBg = lowerProp === 'background' || lowerProp === 'background-color';
    const directMapped = remapColorForDark(trimmed, isBg, false);
    if (directMapped) {
      anyChanged = true;
      return `${leadingWS}${prop}: ${directMapped}${impSuffix}`;
    }
    if (lowerProp === 'background') {
      const compBg = remapCompositeColorTokens(trimmed, (tok) =>
        remapColorForDark(tok, true, false)
      );
      if (compBg) {
        anyChanged = true;
        return `${leadingWS}${prop}: ${compBg}${impSuffix}`;
      }
    }
    return seg;
  });

  // 若剥离了底部信纸阴影封边切片（如 email_bottom.png），同步折叠该装饰条硬编码的 ≤80px 死高度，消除底部多余空白
  if (strippedBottomCap) {
    for (let i = 0; i < adaptedDecls.length; i++) {
      const seg = adaptedDecls[i];
      const colon = seg.indexOf(':');
      if (colon <= 0) continue;
      const left = seg.slice(0, colon);
      if (left.trim().toLowerCase() !== 'height') continue;
      const rawH = seg
        .slice(colon + 1)
        .replace(/\s*!important\s*$/i, '')
        .trim();
      const pxMatch = /^(\d+(?:\.\d+)?)\s*px$/i.exec(rawH);
      if (pxMatch) {
        const hPx = parseFloat(pxMatch[1]);
        if (hPx > 0 && hPx <= 80) {
          const leadingWS = (/^[\s\r\n]*/.exec(left) || [''])[0];
          adaptedDecls[i] = `${leadingWS}${left.trim()}: 0px`;
          anyChanged = true;
        }
      }
    }
  }

  return anyChanged ? adaptedDecls.join(';') : blockText;
}

export function adaptCssDeclarationsForDark(
  cssText: string,
  options?: AdaptCssDarkOptions
): string {
  const hasLightBgContext = Boolean(options?.hasLightBgContext);
  if (!cssText.includes('{')) {
    return adaptSingleDeclarationBlockForDark(cssText, hasLightBgContext);
  }
  // 兼容直接传入完整或片段 CSS 规则集（如 `.a { color: #111; } .b { background: #fff; }`）
  let out = '';
  let cursor = 0;
  while (cursor < cssText.length) {
    const openBrace = cssText.indexOf('{', cursor);
    if (openBrace < 0) {
      out += adaptSingleDeclarationBlockForDark(
        cssText.slice(cursor),
        hasLightBgContext
      );
      break;
    }
    const closeBrace = cssText.indexOf('}', openBrace + 1);
    if (closeBrace < 0) {
      out += cssText.slice(cursor, openBrace + 1);
      out += adaptSingleDeclarationBlockForDark(
        cssText.slice(openBrace + 1),
        hasLightBgContext
      );
      break;
    }
    out += cssText.slice(cursor, openBrace + 1);
    out += adaptSingleDeclarationBlockForDark(
      cssText.slice(openBrace + 1, closeBrace),
      false
    );
    out += '}';
    cursor = closeBrace + 1;
  }
  return out;
}

// 按顶层（括号与引号外）分隔字符拆分，用于解析逗号分隔的 @media 查询列表
function splitTopLevelByChar(input: string, sep: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth++;
    } else if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
    } else if (parenDepth === 0 && ch === sep) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

// 按顶层（括号外）的 `and` 关键字切分单条媒体查询合取子句
function splitMediaConjuncts(clause: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < clause.length; i++) {
    const ch = clause[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
      continue;
    }
    if (parenDepth === 0) {
      const prevOk = i === 0 || /[\s)]/.test(clause[i - 1]);
      if (
        prevOk &&
        /^and(?=$|[\s(])/i.test(clause.slice(i))
      ) {
        parts.push(clause.slice(start, i).trim());
        i += 2; // 跳过 "and"（循环末尾自增 1）
        start = i + 1;
      }
    }
  }
  const tail = clause.slice(start).trim();
  if (tail) parts.push(tail);
  return parts.filter(Boolean);
}

interface MediaClauseEvalResult {
  outcome: 'true' | 'false' | 'keep';
  clause: string;
  matchedDarkScheme: boolean;
}

function evaluateMediaClauseForScheme(
  rawClause: string,
  targetScheme: 'light' | 'dark'
): MediaClauseEvalResult {
  const clause = rawClause.trim();
  if (!clause || !/prefers-color-scheme/i.test(clause)) {
    return { outcome: 'keep', clause, matchedDarkScheme: false };
  }

  const conjuncts = splitMediaConjuncts(clause);
  if (conjuncts.length === 0) {
    return { outcome: 'keep', clause, matchedDarkScheme: false };
  }

  // 检测子句级 `not <media-type>` 前缀（如 `not all and (prefers-color-scheme: dark)`），注意区分局部 `not (prefers-color-scheme: ...)`
  let clauseNegated = false;
  if (/^not\s+(?!\()/i.test(conjuncts[0])) {
    clauseNegated = true;
    conjuncts[0] = conjuncts[0].replace(/^not\s+/i, '').trim();
  }

  let hasFalseAtom = false;
  let matchedDarkScheme = false;
  const remaining: string[] = [];

  for (const part of conjuncts) {
    let localNeg = false;
    let body = part.trim();
    if (/^not\s*\(/i.test(body)) {
      localNeg = true;
      body = body.replace(/^not\s*/i, '').trim();
    }

    const parenMatch = /^\(\s*prefers-color-scheme\s*:\s*([^)]+?)\s*\)$/i.exec(body);
    if (!parenMatch) {
      remaining.push(part.trim());
      continue;
    }

    const schemeVal = parenMatch[1].trim().toLowerCase();
    const baseMatch =
      schemeVal === 'dark' || schemeVal === 'light'
        ? schemeVal === targetScheme
        : false;
    const atomMatch = localNeg ? !baseMatch : baseMatch;

    if (!atomMatch) {
      hasFalseAtom = true;
    } else if (targetScheme === 'dark') {
      matchedDarkScheme = true;
    }
  }

  if (hasFalseAtom) {
    if (!clauseNegated) {
      return { outcome: 'false', clause: '', matchedDarkScheme: false };
    }
    // `not all and (false)` => 恒真
    return {
      outcome: 'true',
      clause: '',
      matchedDarkScheme: targetScheme === 'dark',
    };
  }

  const isTrivialScreenMedia =
    remaining.length === 0 ||
    (remaining.length === 1 && /^(?:only\s+)?(?:all|screen)$/i.test(remaining[0]));

  if (isTrivialScreenMedia) {
    if (clauseNegated) {
      return { outcome: 'false', clause: '', matchedDarkScheme: false };
    }
    return { outcome: 'true', clause: '', matchedDarkScheme };
  }

  const rebuilt = `${clauseNegated ? 'not ' : ''}${remaining.join(' and ')}`;
  return { outcome: 'keep', clause: rebuilt, matchedDarkScheme };
}

// 将邮件选择器中的顶层 :root / :host / html 映射至外层 .mh-rich-root，将 body 映射至内层 .mh-rich-body，保持 `html > body` / `html body` 层级关系完好
export function rewriteShadowRootSelectors(selectorGroup: string): string {
  return selectorGroup
    .replace(/:host(?:-context)?(?:\([^)]*\))?/gi, '.mh-rich-root')
    .replace(/:root(?=$|[\s>+~,.:#[\]()])/gi, '.mh-rich-root')
    .replace(/(^|[\s>+~,(]):?html(?=$|[\s>+~,.:#[\]()])/gi, '$1.mh-rich-root')
    .replace(/(^|[\s>+~,(]):?body(?=$|[\s>+~,.:#[\]()])/gi, '$1.mh-rich-body');
}

function transformCssStatements(
  css: string,
  targetScheme: 'light' | 'dark',
  adaptDarkDeclarations: boolean
): string {
  let out = '';
  let cursor = 0;
  const len = css.length;

  while (cursor < len) {
    // 扫描至下一个顶层 `;` 或 `{`
    let i = cursor;
    let quote: string | null = null;
    let parenDepth = 0;
    while (i < len) {
      const ch = css[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        i++;
        continue;
      }
      if (ch === '(') {
        parenDepth++;
        i++;
        continue;
      }
      if (ch === ')') {
        if (parenDepth > 0) parenDepth--;
        i++;
        continue;
      }
      if (parenDepth === 0 && (ch === '{' || ch === ';')) {
        break;
      }
      i++;
    }

    if (i >= len) {
      const tail = css.slice(cursor);
      out += adaptDarkDeclarations ? adaptCssDeclarationsForDark(tail) : tail;
      break;
    }

    if (css[i] === ';') {
      const stmt = css.slice(cursor, i + 1);
      out += adaptDarkDeclarations ? adaptCssDeclarationsForDark(stmt) : stmt;
      cursor = i + 1;
      continue;
    }

    // css[i] === '{'：定位配对的闭合 `}`
    const prelude = css.slice(cursor, i);
    const bodyStart = i + 1;
    let depth = 1;
    let j = bodyStart;
    let bodyQuote: string | null = null;
    while (j < len && depth > 0) {
      const ch = css[j];
      if (bodyQuote) {
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === bodyQuote) bodyQuote = null;
        j++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        bodyQuote = ch;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
      }
      j++;
    }

    const innerEnd = depth === 0 ? j - 1 : len;
    const innerBody = css.slice(bodyStart, innerEnd);
    cursor = j;

    const trimmedPrelude = prelude.trim();
    if (!trimmedPrelude) {
      continue;
    }

    if (/^@media\b/i.test(trimmedPrelude)) {
      const rawQueryList = trimmedPrelude.replace(/^@media\b/i, '').trim();
      const rawClauses = splitTopLevelByChar(rawQueryList, ',');
      const evals = rawClauses.map((c) =>
        evaluateMediaClauseForScheme(c, targetScheme)
      );
      const activeEvals = evals.filter((e) => e.outcome !== 'false');
      if (activeEvals.length === 0) {
        continue;
      }

      // 若邮件作者显式编写了 prefers-color-scheme: dark 原生暗色样式块，不再对其内部声明做二次自动反色，保留作者精心调校的暗色与高对比按钮
      const isNativeDarkBlock =
        targetScheme === 'dark' &&
        activeEvals.some((e) => e.matchedDarkScheme);
      const nextAdaptDark = adaptDarkDeclarations && !isNativeDarkBlock;
      const transformedInner = transformCssStatements(
        innerBody,
        targetScheme,
        nextAdaptDark
      );
      if (!transformedInner.trim()) {
        continue;
      }

      if (activeEvals.some((e) => e.outcome === 'true')) {
        out += `\n${transformedInner}\n`;
      } else {
        const keptQuery = activeEvals.map((e) => e.clause).join(', ');
        out += `\n@media ${keptQuery} {${transformedInner}}\n`;
      }
      continue;
    }

    if (/^@(?:supports|layer|container|document)\b/i.test(trimmedPrelude)) {
      const transformedInner = transformCssStatements(
        innerBody,
        targetScheme,
        adaptDarkDeclarations
      );
      if (transformedInner.trim()) {
        out += `${prelude}{${transformedInner}}`;
      }
      continue;
    }

    if (trimmedPrelude.startsWith('@')) {
      // @keyframes / @font-face / @page 等非选择器块保持结构完整，不误改百分比或关键帧头
      out += `${prelude}{${innerBody}}`;
      continue;
    }

    const rewrittenPrelude = rewriteShadowRootSelectors(prelude);
    const finalDecls = adaptDarkDeclarations
      ? adaptCssDeclarationsForDark(innerBody)
      : innerBody;
    out += `${rewrittenPrelude}{${finalDecls}}`;
  }

  return out;
}

export function sanitizeMailStyleSheet(
  rawCss: string,
  messageId: number,
  allowRemoteImages: boolean,
  adaptDarkColors: boolean
): string {
  const cleaned = sanitizeCssValueUrls(rawCss, messageId, allowRemoteImages);
  if (!cleaned.trim()) return '';
  // 始终将 prefers-color-scheme 固定归一至浅色基准（剥离 dark 媒体块、解包 light 媒体块），
  // 再按需在统一浅色坐标系上执行对比度守恒的暗色重映射，彻底杜绝系统暗色越界穿透与邮件对抗性 dark media 白底白字冲突
  return transformCssStatements(cleaned, 'light', adaptDarkColors);
}

// 基于浏览器原生 CSSStyleSheet.replaceSync 的二次校验：在支持原生 CSSOM 的 WebView 中解析过滤危险 @import / 外部 @font-face；
// JSDOM 或 Node 环境不支持原生 replaceSync 时平滑回退返回已清洗 CSS。
export function sanitizeMailStyleSheetNativeCSSOM(cleanedCss: string): string {
  if (
    typeof CSSStyleSheet === 'undefined' ||
    typeof CSSStyleSheet.prototype?.replaceSync !== 'function'
  ) {
    return cleanedCss;
  }
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(cleanedCss);
    const rules = Array.from(sheet.cssRules || []);
    const kept: string[] = [];
    for (const rule of rules) {
      const text = (rule as CSSRule).cssText || '';
      if (!text.trim()) continue;
      if (/^@import\b/i.test(text)) continue;
      if (/^@font-face\b/i.test(text) && /(?:https?:)?\/\//i.test(text)) continue;
      if (/expression\s*\(|(?:javascript|vbscript)\s*:/i.test(text)) continue;
      kept.push(text);
    }
    return kept.join('\n');
  } catch {
    return cleanedCss;
  }
}

export interface RemoteImageRenderStats {
  src: string;
  dropped: boolean;
  external: boolean;
  trackingBlocked: boolean;
  clearedSrcset: boolean;
  proxied: boolean;
}

export interface MailDOMPurifyConfigLike {
  WHOLE_DOCUMENT: boolean;
  ADD_TAGS: string[];
  ADD_ATTR: string[];
  ALLOW_DATA_ATTR: boolean;
  ALLOW_ARIA_ATTR: boolean;
  ALLOW_UNKNOWN_PROTOCOLS: boolean;
  ALLOWED_URI_REGEXP: RegExp;
  FORBID_TAGS: string[];
  ADD_DATA_URI_TAGS: string[];
}

export function buildMailDOMPurifyConfig(): MailDOMPurifyConfigLike {
  return {
    // 必须整文档净化：WHOLE_DOCUMENT:false 时 dompurify 只序列化 body.innerHTML，
    // 商业邮件位于 <head><style> 的主样式表与 <html>/<body> 根属性会被整段丢弃
    WHOLE_DOCUMENT: true,
    ADD_TAGS: ['style', 'font', 'center', 'picture', 'source', 'details', 'summary', 'mark', 'abbr', 'time'],
    ADD_ATTR: [
      'style', 'class', 'id', 'align', 'valign', 'width', 'height', 'bgcolor', 'color', 'face', 'size',
      'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'dir', 'lang', 'title', 'alt', 'role', 'open',
      'srcset', 'decoding', 'referrerpolicy', 'loading', 'dm',
    ],
    ALLOW_DATA_ATTR: true,
    ALLOW_ARIA_ATTR: true,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid|data):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
    FORBID_TAGS: ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'form', 'meta', 'link', 'svg', 'math'],
    ADD_DATA_URI_TAGS: ['img', 'source'],
  };
}

export function isLikelyTrackingPixelAttrs(attrs: {
  width?: string | null;
  height?: string | null;
  style?: string | null;
}): boolean {
  const tiny = (raw?: string | null): boolean => {
    if (!raw) return false;
    let s = raw.trim().toLowerCase();
    if (!s) return false;
    if (s.endsWith('px')) s = s.slice(0, -2).trim();
    if (!/^\d+(?:\.\d+)?$/.test(s)) return false;
    const v = parseFloat(s);
    return Number.isFinite(v) && v >= 0 && v <= 2;
  };
  if (tiny(attrs.width) || tiny(attrs.height)) return true;
  const style = (attrs.style || '').trim();
  if (!style) return false;
  if (/display\s*:\s*none\b/i.test(style)) return true;
  if (/visibility\s*:\s*hidden\b/i.test(style)) return true;
  if (/opacity\s*:\s*0(?:\.0+)?(?:\s*(?:;|!|$))/i.test(style)) return true;
  const dimRe = /(?:^|[;\s])(?:width|height)\s*:\s*(\d+(?:\.\d+)?)\s*(px)?(?:\s*(?:;|!|$))/gi;
  let m: RegExpExecArray | null;
  while ((m = dimRe.exec(style)) !== null) {
    const v = parseFloat(m[1]);
    if (Number.isFinite(v) && v >= 0 && v <= 2) return true;
  }
  return false;
}

export function resolveRemoteImageSource(
  raw: string,
  messageId: number,
  mode: 'strict' | 'smart' | 'always' | 'proxy',
  attrs: { width?: string | null; height?: string | null; style?: string | null } = {},
  cidResolver?: (raw: string) => string
): RemoteImageRenderStats {
  const result: RemoteImageRenderStats = {
    src: '',
    dropped: false,
    external: false,
    trackingBlocked: false,
    clearedSrcset: false,
    proxied: false,
  };
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    result.dropped = true;
    return result;
  }
  if (/^cid:/i.test(trimmed)) {
    const resolved = cidResolver ? cidResolver(trimmed) : '';
    if (resolved && isOwnInlineAttachmentUrl(resolved, messageId)) {
      result.src = resolved;
      return result;
    }
    result.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    return result;
  }
  if (isOwnInlineAttachmentUrl(trimmed, messageId)) {
    result.src = trimmed;
    return result;
  }
  if (/^data:image\/(?:png|jpe?g|gif|webp|bmp|x-icon|vnd\.microsoft\.icon);base64,/i.test(trimmed)) {
    result.src = trimmed;
    return result;
  }
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')) {
    const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    result.external = true;
    if (mode === 'strict') {
      result.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      result.trackingBlocked = isLikelyTrackingPixelAttrs(attrs);
      result.clearedSrcset = true;
      return result;
    }
    const tracking = isLikelyTrackingPixelAttrs(attrs);
    if ((mode === 'smart' || mode === 'proxy') && tracking) {
      result.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      result.trackingBlocked = true;
      result.clearedSrcset = true;
      return result;
    }
    if (mode === 'proxy') {
      result.clearedSrcset = true;
      if (messageId > 0) {
        // 代理拉取前保序剥离追踪参数，与后端 StripTrackingParamsPreservingOrder 保持一致
        const proxyTarget = stripTrackingParamsPreservingOrder(normalized);
        result.src = `/api/messages/${messageId}/proxy-image?url=${encodeURIComponent(proxyTarget)}`;
        result.proxied = true;
      } else {
        result.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      }
      return result;
    }
    result.src = normalized;
    return result;
  }
  result.dropped = true;
  return result;
}
