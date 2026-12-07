import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Attachment } from '../api/client';
import { installHostLinkInterceptor } from '../platform/bridge';
import type { ResolvedTheme } from '../theme';

const BLANK_PIXEL_URI =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const ALLOWED_TAGS = new Set([
  'div',
  'span',
  'p',
  'br',
  'hr',
  'a',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'strike',
  'del',
  'ins',
  'sub',
  'sup',
  'small',
  'big',
  'mark',
  'code',
  'pre',
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'colgroup',
  'col',
  'img',
  'picture',
  'source',
  'figure',
  'figcaption',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'aside',
  'nav',
  'center',
  'font',
  'abbr',
  'time',
  'address',
  'label',
  'details',
  'summary',
]);

// 彻底跳过不渲染其内部文本的非正文元数据/脚本节点
const DROP_SUBTREE_TAGS = new Set([
  'script',
  'style',
  'head',
  'title',
  'meta',
  'link',
  'base',
  'noscript',
  'template',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'audio',
  'video',
  'canvas',
  'select',
  'option',
  'textarea',
]);

const ALLOWED_COMMON_ATTRS = new Set([
  'class',
  'style',
  'title',
  'alt',
  'align',
  'valign',
  'width',
  'height',
  'bgcolor',
  'color',
  'face',
  'size',
  'border',
  'cellpadding',
  'cellspacing',
  'colspan',
  'rowspan',
  'dir',
  'lang',
  'role',
  'open',
]);

function isSafeLinkHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  return /^(?:https?:\/\/|mailto:|tel:)/i.test(trimmed);
}

function isOwnInlineAttachmentUrl(u: string, messageId: number): boolean {
  if (messageId <= 0) return false;
  const re = new RegExp(
    `^/api/messages/${messageId}/attachments/\\d+(?:\\?inline=1)?$`,
    'i'
  );
  return re.test(u);
}

function resolveSafeImgSrc(
  raw: string,
  messageId: number,
  cidMap: Map<string, number>,
  allowRemoteImages: boolean
): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  if (/^cid:/i.test(trimmed)) {
    const cidKey = trimmed
      .slice(4)
      .trim()
      .replace(/^[<\s]+|[>\s]+$/g, '')
      .toLowerCase();
    const attId = cidMap.get(cidKey);
    if (attId && messageId > 0) {
      return `/api/messages/${messageId}/attachments/${attId}?inline=1`;
    }
    return BLANK_PIXEL_URI;
  }

  if (isOwnInlineAttachmentUrl(trimmed, messageId)) {
    return trimmed;
  }

  if (/^data:image\/(?:png|jpe?g|gif|webp|bmp|x-icon|vnd\.microsoft\.icon);/i.test(trimmed)) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')) {
    const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    return allowRemoteImages ? normalized : BLANK_PIXEL_URI;
  }

  return '';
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
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return '';
      try {
        return String.fromCodePoint(cp);
      } catch {
        return '';
      }
    })
    .replace(/\\/g, '');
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
  let out = stripCssAtImports(
    decodeCssEscapes(css.replace(/\/\*[\s\S]*?\*\//g, ''))
  );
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

const NAMED_CSS_RGB: Record<string, [number, number, number]> = {
  white: [255, 255, 255],
  whitesmoke: [245, 245, 245],
  snow: [255, 250, 250],
  ivory: [255, 255, 240],
  ghostwhite: [248, 248, 255],
  aliceblue: [240, 248, 255],
  gainsboro: [220, 220, 220],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  black: [0, 0, 0],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  darkgray: [80, 80, 80],
  darkslategray: [47, 79, 79],
  navy: [0, 0, 128],
  darkblue: [0, 0, 139],
  mediumblue: [0, 0, 205],
  blue: [0, 0, 255],
};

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

function parseSimpleCssColor(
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
  return null;
}

function remapColorForDark(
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
  const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  if (isBackground) {
    // 仅将高亮度浅灰白背景平滑压暗为中性石墨灰，与 ChatInbox 暗色气泡融为一体
    if (lum >= 0.78 && sat <= 0.25) {
      return lum >= 0.93 ? '#1e1e20' : '#262628';
    }
    return null;
  }
  if (lum <= 0.48) {
    if (sat <= 0.24) {
      return lum <= 0.28 ? '#f2f2f7' : '#d1d1d6';
    }
    if (b > r + 25 && b > g + 10 && lum <= 0.45) {
      return '#4da3ff';
    }
  }
  return null;
}

function adaptCssDeclarationsForDark(cssText: string): string {
  return cssText.replace(
    /(^|[;{\s])(background-color|background|color)\s*:\s*([^;}"']+)/gi,
    (full, prefix: string, prop: string, rawSegment: string) => {
      let trimmed = rawSegment.trim();
      let impSuffix = '';
      if (/!important$/i.test(trimmed)) {
        impSuffix = ' !important';
        trimmed = trimmed.replace(/\s*!important$/i, '').trim();
      }
      const lowerVal = trimmed.toLowerCase();
      if (!trimmed || lowerVal.includes('url(') || lowerVal.includes('gradient(')) {
        return full;
      }
      const lowerProp = prop.toLowerCase();
      const isBg = lowerProp === 'background' || lowerProp === 'background-color';
      const directMapped = remapColorForDark(trimmed, isBg, false);
      if (directMapped) {
        return `${prefix}${prop}: ${directMapped}${impSuffix}`;
      }
      if (lowerProp === 'background' && /\s/.test(trimmed)) {
        let changed = false;
        const nextTokens = trimmed.split(/\s+/).map((tok) => {
          const mapped = remapColorForDark(tok, true, false);
          if (mapped) {
            changed = true;
            return mapped;
          }
          return tok;
        });
        return changed ? `${prefix}${prop}: ${nextTokens.join(' ')}${impSuffix}` : full;
      }
      return full;
    }
  );
}

function sanitizeMailStyleSheet(
  rawCss: string,
  messageId: number,
  allowRemoteImages: boolean,
  adaptDarkColors: boolean
): string {
  let cleaned = sanitizeCssValueUrls(rawCss, messageId, allowRemoteImages);
  if (!cleaned.trim()) return '';
  if (adaptDarkColors) {
    cleaned = adaptCssDeclarationsForDark(cleaned);
  }
  // 将邮件样式表中针对顶层 html / body / :host 的选择器平滑映射至 Shadow DOM 内的 .mh-rich-body 容器
  return cleaned.replace(
    /(^|[},])\s*((?:@[^{]+\{\s*)?[^{}]+?)\s*(?=\{)/gm,
    (_m, prefix: string, selectorGroup: string) => {
      const rewritten = selectorGroup
        .replace(/:host(?:-context)?(?:\([^)]*\))?/gi, '.mh-rich-body')
        .replace(
          /(^|[\s>+~,]):?(?:html|body)(?=$|[\s>+~,.:#\[])/gi,
          '$1.mh-rich-body'
        );
      return `${prefix} ${rewritten}`;
    }
  );
}

export interface NativeRichMailBodyProps {
  messageId: number;
  html: string;
  variant?: 'rich' | 'original';
  attachments?: Attachment[];
  resolvedTheme: ResolvedTheme;
  allowRemoteImages: boolean;
  collapsible?: boolean;
  expanded?: boolean;
  forceCollapsible?: boolean;
  loadingFullContent?: boolean;
  collapseMaxHeight?: number;
  collapseTriggerHeight?: number;
  onToggleExpand?: () => void;
  onContentResize?: () => void;
  expandLabel?: string;
  collapseLabel?: string;
  loadingLabel?: string;
}

export const NativeRichMailBody: React.FC<NativeRichMailBodyProps> = ({
  messageId,
  html,
  variant = 'rich',
  attachments,
  resolvedTheme,
  allowRemoteImages,
  collapsible = true,
  expanded = true,
  forceCollapsible = false,
  loadingFullContent = false,
  collapseMaxHeight = 480,
  collapseTriggerHeight = 620,
  onToggleExpand,
  onContentResize,
  expandLabel = '',
  collapseLabel = '',
  loadingLabel,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const measureTargetRef = useRef<HTMLDivElement | null>(null);
  const onContentResizeRef = useRef(onContentResize);
  onContentResizeRef.current = onContentResize;

  const [contentHeight, setContentHeight] = useState(0);

  const cidMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const att of attachments || []) {
      if (att.content_id && att.id > 0) {
        map.set(att.content_id.replace(/^[<\s]+|[>\s]+$/g, '').toLowerCase(), att.id);
      }
    }
    return map;
  }, [attachments]);

  const isOriginalPaper = variant === 'original';
  const adaptDarkColors = !isOriginalPaper && resolvedTheme === 'dark';

  // 构建安全隔离的 Shadow DOM 子树（同帧同步渲染，零 iframe、零全幅反色滤镜白光闪烁）
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    const parser = new DOMParser();
    const parsedDoc = parser.parseFromString(html || '', 'text/html');

    const collectedStyles: string[] = [];
    parsedDoc.querySelectorAll('style').forEach((styleNode) => {
      const safeCss = sanitizeMailStyleSheet(
        styleNode.textContent || '',
        messageId,
        allowRemoteImages,
        adaptDarkColors
      );
      if (safeCss.trim()) {
        collectedStyles.push(safeCss);
      }
    });

    const sanitizeNode = (node: Node): Node | null => {
      if (node.nodeType === Node.TEXT_NODE) {
        return document.createTextNode(node.textContent || '');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        return null;
      }

      const el = node as Element;
      const rawTag = el.tagName.toLowerCase();
      if (DROP_SUBTREE_TAGS.has(rawTag)) {
        return null;
      }

      const targetTag = rawTag === 'button' ? 'span' : rawTag;
      if (!ALLOWED_TAGS.has(targetTag)) {
        const frag = document.createDocumentFragment();
        el.childNodes.forEach((child) => {
          const cleanChild = sanitizeNode(child);
          if (cleanChild) frag.appendChild(cleanChild);
        });
        return frag;
      }

      const cleanEl = document.createElement(targetTag);

      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value;

        if (name.startsWith('on')) continue;

        if (name === 'id' && val.trim()) {
          cleanEl.setAttribute('id', `mh-m${messageId}-${val.trim()}`);
          continue;
        }

        if (name === 'style') {
          let safeStyle = sanitizeCssValueUrls(
            val,
            messageId,
            allowRemoteImages
          );
          if (adaptDarkColors && safeStyle.trim()) {
            safeStyle = adaptCssDeclarationsForDark(safeStyle);
          }
          if (safeStyle.trim()) {
            cleanEl.setAttribute('style', safeStyle);
          }
          continue;
        }

        if (targetTag === 'a' && name === 'href') {
          if (isSafeLinkHref(val)) {
            const trimmedHref = val.trim();
            cleanEl.setAttribute('href', trimmedHref);
            if (!trimmedHref.startsWith('#')) {
              cleanEl.setAttribute('target', '_blank');
              cleanEl.setAttribute('rel', 'noopener noreferrer');
            }
          }
          continue;
        }

        if (targetTag === 'img' && name === 'src') {
          const safeSrc = resolveSafeImgSrc(
            val,
            messageId,
            cidMap,
            allowRemoteImages
          );
          if (safeSrc) {
            cleanEl.setAttribute('src', safeSrc);
          }
          continue;
        }

        if ((targetTag === 'img' || targetTag === 'source') && name === 'srcset') {
          const safeSet = sanitizeSrcset(val, allowRemoteImages);
          if (safeSet) {
            cleanEl.setAttribute('srcset', safeSet);
          }
          continue;
        }

        if (ALLOWED_COMMON_ATTRS.has(name)) {
          if (adaptDarkColors && name === 'bgcolor') {
            const mappedBg = remapColorForDark(val, true, true);
            cleanEl.setAttribute(name, mappedBg || val);
          } else if (adaptDarkColors && name === 'color') {
            const mappedColor = remapColorForDark(val, false, true);
            cleanEl.setAttribute(name, mappedColor || val);
          } else {
            cleanEl.setAttribute(name, val);
          }
        }
      }

      if (targetTag === 'img') {
        if (!cleanEl.getAttribute('src') && !cleanEl.getAttribute('srcset')) {
          return null;
        }
        cleanEl.setAttribute('loading', 'lazy');
        cleanEl.setAttribute('decoding', 'async');
        cleanEl.setAttribute('referrerpolicy', 'no-referrer');
      }

      if (targetTag === 'a') {
        cleanEl.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const hrefVal = cleanEl.getAttribute('href') || '';
          if (hrefVal.startsWith('#')) {
            ev.preventDefault();
            const rawAnchor = hrefVal.slice(1).trim();
            if (rawAnchor) {
              const target = shadow.getElementById(
                `mh-m${messageId}-${rawAnchor}`
              );
              target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
          }
        });
      }

      el.childNodes.forEach((child) => {
        const cleanChild = sanitizeNode(child);
        if (cleanChild) cleanEl.appendChild(cleanChild);
      });

      return cleanEl;
    };

    const baseStyle = document.createElement('style');
    baseStyle.textContent = `
      :host {
        display: block !important;
        position: relative !important;
        contain: content !important;
        isolation: isolate !important;
        overflow: hidden !important;
        max-width: 100% !important;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
        font-size: ${isOriginalPaper ? '14px' : '13.5px'};
        line-height: 1.62;
        color: ${
          isOriginalPaper
            ? '#1d1d1f'
            : resolvedTheme === 'dark'
            ? '#f2f2f7'
            : '#1d1d1f'
        };
      }
      .mh-rich-scroll {
        max-width: 100%;
        overflow-x: auto;
        overflow-y: hidden;
        word-wrap: break-word;
        overflow-wrap: anywhere;
      }
      .mh-rich-body {
        margin: 0;
        padding: 0;
        max-width: 100%;
        box-sizing: border-box;
      }
      .mh-orig-paper {
        box-sizing: border-box;
        padding: ${collapsible ? '12px 14px' : '0'};
        border-radius: ${collapsible ? '11px' : '0'};
        background: #ffffff;
        color: #1e293b;
        ${
          collapsible
            ? `border: 1px solid ${
                resolvedTheme === 'dark'
                  ? 'rgba(148, 163, 184, 0.22)'
                  : 'rgba(148, 163, 184, 0.28)'
              };`
            : ''
        }
      }
      .mh-rich-body > :first-child {
        margin-top: 0;
      }
      .mh-rich-body > :last-child {
        margin-bottom: 0;
      }
      .mh-rich-body img {
        max-width: 100%;
        height: auto;
      }
      .mh-rich-body table {
        max-width: 100% !important;
      }
      .mh-rich-body pre,
      .mh-rich-body code {
        white-space: pre-wrap;
        word-break: break-word;
      }
      :where(.mh-rich-body a) {
        color: ${adaptDarkColors ? '#60a5fa' : '#2563eb'};
      }
      .mh-rich-body hr {
        border-color: ${
          adaptDarkColors
            ? 'rgba(148, 163, 184, 0.25)'
            : 'rgba(148, 163, 184, 0.35)'
        };
      }
      :where(.mh-rich-body blockquote) {
        border-left: 3px solid rgba(148, 163, 184, 0.35);
        ${adaptDarkColors ? 'color: #cbd5e1;' : ''}
      }
      ::-webkit-scrollbar { width: 5px; height: 5px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.4); border-radius: 9999px; }
    `;

    const mailStyleEl =
      collectedStyles.length > 0 ? document.createElement('style') : null;
    if (mailStyleEl) {
      mailStyleEl.textContent = collectedStyles.join('\n');
    }

    const scrollWrap = document.createElement('div');
    scrollWrap.className = 'mh-rich-scroll';

    const bodyContainer = document.createElement('div');
    bodyContainer.className = isOriginalPaper
      ? 'mh-rich-body mh-orig-paper'
      : 'mh-rich-body';

    if (parsedDoc.body) {
      const bodyBgAttr = parsedDoc.body.getAttribute('bgcolor');
      if (bodyBgAttr && bodyBgAttr.trim()) {
        const mappedBg = adaptDarkColors
          ? remapColorForDark(bodyBgAttr, true, true)
          : null;
        bodyContainer.style.backgroundColor = mappedBg || bodyBgAttr.trim();
      }
      for (const attr of ['style', 'class', 'dir', 'lang']) {
        const val = parsedDoc.body.getAttribute(attr);
        if (!val) continue;
        if (attr === 'style') {
          let safe = sanitizeCssValueUrls(val, messageId, allowRemoteImages);
          if (adaptDarkColors && safe.trim()) {
            safe = adaptCssDeclarationsForDark(safe);
          }
          if (safe.trim()) {
            const existingBg = bodyContainer.style.backgroundColor;
            bodyContainer.setAttribute(
              'style',
              existingBg ? `background-color: ${existingBg}; ${safe}` : safe
            );
          }
        } else if (attr === 'class') {
          bodyContainer.className = `${bodyContainer.className} ${val}`;
        } else {
          bodyContainer.setAttribute(attr, val);
        }
      }

      parsedDoc.body.childNodes.forEach((child) => {
        const cleanChild = sanitizeNode(child);
        if (cleanChild) bodyContainer.appendChild(cleanChild);
      });
    }

    scrollWrap.appendChild(bodyContainer);
    installHostLinkInterceptor(shadow);
    shadow.replaceChildren(
      ...(mailStyleEl
        ? [baseStyle, mailStyleEl, scrollWrap]
        : [baseStyle, scrollWrap])
    );
    measureTargetRef.current = scrollWrap;

    if (!collapsible) {
      return;
    }

    const updateHeight = () => {
      const h = scrollWrap.scrollHeight || scrollWrap.getBoundingClientRect().height || 0;
      setContentHeight((prev) => {
        if (Math.abs(prev - h) >= 2) {
          onContentResizeRef.current?.();
          return h;
        }
        return prev;
      });
    };

    updateHeight();

    const imgs = Array.from(scrollWrap.querySelectorAll('img'));
    imgs.forEach((img) => {
      img.addEventListener('load', updateHeight);
      img.addEventListener('error', updateHeight);
    });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => updateHeight());
      ro.observe(scrollWrap);
      ro.observe(bodyContainer);
    }

    return () => {
      imgs.forEach((img) => {
        img.removeEventListener('load', updateHeight);
        img.removeEventListener('error', updateHeight);
      });
      ro?.disconnect();
    };
  }, [
    html,
    messageId,
    cidMap,
    allowRemoteImages,
    resolvedTheme,
    isOriginalPaper,
    adaptDarkColors,
    collapsible,
  ]);

  const isLongRichBody =
    collapsible && (forceCollapsible || contentHeight > collapseTriggerHeight);
  const shouldClamp = isLongRichBody && !expanded;

  return (
    <div className="w-full min-w-0">
      <div
        style={
          shouldClamp
            ? { maxHeight: `${collapseMaxHeight}px`, overflow: 'hidden' }
            : undefined
        }
        className={shouldClamp ? 'tg-fade-mask pb-2' : ''}
      >
        <div ref={hostRef} className="w-full min-w-0" />
      </div>

      {isLongRichBody && onToggleExpand && (
        <div className="mt-1.5 flex items-center justify-center">
          <button
            type="button"
            onClick={onToggleExpand}
            className="px-3 py-0.5 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-tg-elevated dark:hover:bg-tg-hover text-[11px] font-semibold text-tg-accent-ink dark:text-tg-accent-soft shadow-2xs transition-colors cursor-pointer select-none"
          >
            {loadingFullContent && loadingLabel
              ? loadingLabel
              : expanded
              ? collapseLabel
              : expandLabel}
          </button>
        </div>
      )}
    </div>
  );
};
