import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Attachment } from '../api/client';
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

function sanitizeSrcset(raw: string, allowRemoteImages: boolean): string {
  if (!allowRemoteImages || !raw.trim()) return '';
  // 按描述符后的逗号边界切分，保留 Cloudinary / Substack URL 路径内的 w_424,c_limit 逗号参数
  const candidates = raw
    .trim()
    .split(/,\s+(?=(?:https?:\/\/|\/\/))/i)
    .map((part) => part.trim())
    .filter(Boolean);
  const safeParts: string[] = [];
  for (const item of candidates) {
    const tokens = item.split(/\s+/);
    const url = (tokens[0] || '').replace(/,+$/, '');
    if (/^https?:\/\//i.test(url) || url.startsWith('//')) {
      const normalized = url.startsWith('//') ? `https:${url}` : url;
      const descriptor = tokens.slice(1).join(' ');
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

// 按括号深度平衡扫描 CSS 函数调用（正确处理引号与转义字符，防止嵌套括号绕过非贪婪正则）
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

function sanitizeCssValueUrls(
  css: string,
  messageId: number,
  allowRemoteImages: boolean
): string {
  let out = decodeCssEscapes(css.replace(/\/\*[\s\S]*?\*\//g, ''))
    .replace(/@import\b[^;{}]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/(?:javascript|vbscript)\s*:/gi, '')
    .replace(/(?:-moz-binding|behavior)\s*:[^;{}]*/gi, '')
    .replace(/position\s*:\s*(?:fixed|sticky)\b/gi, 'position: static');

  if (!allowRemoteImages) {
    out = replaceBalancedCssFunction(
      out,
      /(?:-\w+-)?image-set\s*\(/gi,
      () => 'none'
    );
  } else {
    // 将 image-set("https://..." 1x) 内的裸引号地址统一转为 url(...) 以便纳入白名单校验
    out = replaceBalancedCssFunction(
      out,
      /(?:-\w+-)?image-set\s*\(/gi,
      (open, inner) => {
        const normalizedInner = inner.replace(
          /(['"])((?:https?:\/\/|\/\/|\/api\/messages\/|data:image\/)[^'"]*)\1/gi,
          (_qm, _q, addr: string) => `url("${addr}")`
        );
        return `${open}${normalizedInner})`;
      }
    );
  }

  out = replaceBalancedCssFunction(out, /\burl\s*\(/gi, (_open, rawUrl) =>
    sanitizeCssUrlToken(rawUrl, messageId, allowRemoteImages)
  );

  return out;
}

function sanitizeMailStyleSheet(
  rawCss: string,
  messageId: number,
  allowRemoteImages: boolean
): string {
  const cleaned = sanitizeCssValueUrls(rawCss, messageId, allowRemoteImages);
  if (!cleaned.trim()) return '';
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

function hasExplicitPaperColors(html: string): boolean {
  return /(?:bgcolor\s*=|background(?:-color)?\s*:\s*(?:#[0-9a-f]{3,8}|white|rgba?\()|color\s*:\s*(?:#[0-5][0-9a-f]{2,5}|rgba?\(\s*[0-8]?\d\b|black)|border[^;]*#[c-f][0-9a-f]{2,5})/i.test(
    html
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
  const needsDarkPaperCanvas = useMemo(
    () =>
      !isOriginalPaper &&
      resolvedTheme === 'dark' &&
      hasExplicitPaperColors(html),
    [isOriginalPaper, resolvedTheme, html]
  );

  // 构建安全隔离的 Shadow DOM 子树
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
        allowRemoteImages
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

      // 表单展示按钮安全降级为 span，其它未知容器解包保留文本与安全子节点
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
          const safeStyle = sanitizeCssValueUrls(
            val,
            messageId,
            allowRemoteImages
          );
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
          cleanEl.setAttribute(name, val);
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
            ? '#1e293b'
            : resolvedTheme === 'dark'
            ? '#e9f1f8'
            : '#1e293b'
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
        padding: 12px 14px;
        border-radius: 11px;
        background: #ffffff;
        color: #1e293b;
        border: 1px solid ${
          resolvedTheme === 'dark'
            ? 'rgba(148, 163, 184, 0.22)'
            : 'rgba(148, 163, 184, 0.28)'
        };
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
      .mh-rich-body a {
        color: ${
          !isOriginalPaper && resolvedTheme === 'dark' && !needsDarkPaperCanvas
            ? '#6ab2f2'
            : '#2563eb'
        };
      }
      ${
        needsDarkPaperCanvas
          ? `
      .mh-dark-canvas {
        box-sizing: border-box;
        padding: 8px 10px;
        border-radius: 10px;
        background: #eef3fa;
        color: #0f172a;
        filter: invert(0.92) hue-rotate(180deg);
        transform: translateZ(0);
        backface-visibility: hidden;
      }
      .mh-dark-canvas img,
      .mh-dark-canvas picture {
        filter: invert(1) hue-rotate(180deg);
      }
      `
          : ''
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
      : needsDarkPaperCanvas
      ? 'mh-rich-body mh-dark-canvas'
      : 'mh-rich-body';

    if (parsedDoc.body) {
      for (const attr of ['bgcolor', 'style', 'class', 'dir', 'lang']) {
        const val = parsedDoc.body.getAttribute(attr);
        if (!val) continue;
        if (attr === 'style') {
          const safe = sanitizeCssValueUrls(val, messageId, allowRemoteImages);
          if (safe.trim()) bodyContainer.setAttribute('style', safe);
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
    shadow.replaceChildren(
      ...(mailStyleEl
        ? [mailStyleEl, baseStyle, scrollWrap]
        : [baseStyle, scrollWrap])
    );
    measureTargetRef.current = scrollWrap;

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
    needsDarkPaperCanvas,
  ]);

  // 仅在启用折叠模式且正文真实高度显著超过触发阈值时才折叠；三栏阅读器传 collapsible=false 全量直出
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
            className="px-3 py-0.5 rounded-full bg-slate-100/90 hover:bg-slate-200/80 dark:bg-[#243447] dark:hover:bg-[#2e4259] text-[11px] font-semibold text-[#2481cc] dark:text-[#7cc4ff] shadow-2xs transition-colors cursor-pointer select-none"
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
