import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react';
import DOMPurify from 'dompurify';
import type { Attachment } from '../api/client';
import { installHostLinkInterceptor } from '../platform/bridge';
import { ByteBudgetLRU } from '../utils/byteBudgetLru';
import { stripTrackingParamsPreservingOrder } from '../utils/trackingStrip';
import { IS_LITE_EDITION } from '../edition';
import {
  BLANK_PIXEL_URI,
  resolveSafeImgSrc as resolveLiteSafeImgSrc,
} from './mailImagePolicy';
import type { ResolvedTheme } from '../theme';
import {
  PANE_TRANSITION_SETTLED_EVENT,
  isPaneTransitioning,
} from '../utils/paneMotionCoordinator';
import {
  buildRichCollapseCacheKey,
  getCachedRichCollapseState,
  getCachedRichImageDimensions,
  getCachedRichRenderedHeight,
  rememberRichCollapseState,
  rememberRichImageDimensions,
  rememberRichRenderedHeight,
  resolveImageReservationAttrs,
  shouldForceRefitOnImageLoad,
  shouldUseEagerImageLoad,
} from '../utils/richMailStability';
import { resolveStableRichCollapseState } from '../utils/tgScrollState';
import {
  getRenderScope,
  isRenderedBodyVisible,
  registerMemoryReleaser,
  registerRenderedBody,
  setRenderedBodyVisible,
  touchRenderedBody,
} from '../utils/renderMemory';
import {
  adaptCssDeclarationsForDark,
  buildMailDOMPurifyConfig,
  isLikelyTrackingPixelAttrs,
  parseSimpleCssColor,
  remapColorForDark,
  resolveRemoteImageSource,
  sanitizeCssValueUrls,
  sanitizeMailStyleSheet,
  sanitizeMailStyleSheetNativeCSSOM,
  sanitizeSrcset,
  splitCssDeclarations,
  stripCssAtImports,
  type RemoteImageRenderStats,
} from './mailCssSanitizer';
import {
  ORIG_PAPER_BASE_FONT_PX,
  RICH_BODY_BASE_FONT_PX,
  clampOversizedHorizontalPadding,
  computeBoostedRichFontSizePx,
  isFinePrintOrCodeContext,
  isMultiColumnRowMetrics,
  shouldRelaxTightLineHeight,
  type SubstantiveColumnMetric,
} from './mailTypography';

export {
  sanitizeSrcset,
  stripCssAtImports,
  sanitizeCssValueUrls,
  sanitizeMailStyleSheet,
};

const RICH_SANITIZE_CACHE_MAX_ENTRIES = 64;
const RICH_SANITIZE_CACHE_MAX_BYTES = 8 * 1024 * 1024;

interface RichSanitizeCacheEntry {
  purifiedHtml: string;
  collectedStyles: string[];
}

function estimateRichSanitizeCacheEntryBytes(entry: RichSanitizeCacheEntry): number {
  let chars = entry.purifiedHtml.length;
  for (const style of entry.collectedStyles) {
    chars += style.length;
  }
  // UTF-16 码元 2 字节 + 缓存键、Map 节点与对象固定开销
  return 256 + chars * 2;
}

const richSanitizeCache = new ByteBudgetLRU<string, RichSanitizeCacheEntry>({
  maxEntries: RICH_SANITIZE_CACHE_MAX_ENTRIES,
  maxBytes: RICH_SANITIZE_CACHE_MAX_BYTES,
  estimateBytes: estimateRichSanitizeCacheEntryBytes,
});

function fnv1a32Hex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function buildRichSanitizeCacheKey(
  messageId: number,
  html: string,
  allowRemoteCss: boolean,
  adaptDarkColors: boolean
): string {
  return `${messageId}|${html.length}|${fnv1a32Hex(html)}|${allowRemoteCss ? 1 : 0}|${adaptDarkColors ? 1 : 0}`;
}

const pendingRichHydrationJobs = new Map<string, () => void>();
let richHydrationRafId: number | null = null;

function pumpRichHydrationQueue(): void {
  richHydrationRafId = null;
  if (pendingRichHydrationJobs.size === 0) return;
  // 优先唤醒最后入队（最靠近聊天流底部可见视口）的富文本正文，每帧仅水合 1 封以严控帧耗时 < 16ms
  const keys = Array.from(pendingRichHydrationJobs.keys());
  const targetKey = keys[keys.length - 1];
  if (targetKey === undefined) return;
  const job = pendingRichHydrationJobs.get(targetKey);
  pendingRichHydrationJobs.delete(targetKey);
  try {
    job?.();
  } catch {
    // 忽略已卸载节点的恢复回调
  }
  if (
    pendingRichHydrationJobs.size > 0 &&
    typeof window !== 'undefined' &&
    typeof window.requestAnimationFrame === 'function'
  ) {
    richHydrationRafId = window.requestAnimationFrame(pumpRichHydrationQueue);
  }
}

function scheduleRichBodyHydration(id: string, job: () => void): void {
  if (
    typeof window === 'undefined' ||
    typeof window.requestAnimationFrame !== 'function'
  ) {
    job();
    return;
  }
  if (pendingRichHydrationJobs.has(id)) {
    pendingRichHydrationJobs.delete(id);
  }
  pendingRichHydrationJobs.set(id, job);
  if (richHydrationRafId === null) {
    richHydrationRafId = window.requestAnimationFrame(pumpRichHydrationQueue);
  }
}

function cancelRichBodyHydration(id: string): void {
  pendingRichHydrationJobs.delete(id);
  if (
    pendingRichHydrationJobs.size === 0 &&
    richHydrationRafId !== null &&
    typeof window !== 'undefined' &&
    typeof window.cancelAnimationFrame === 'function'
  ) {
    window.cancelAnimationFrame(richHydrationRafId);
    richHydrationRafId = null;
  }
}

registerMemoryReleaser(() => {
  const released = richSanitizeCache.size;
  richSanitizeCache.clear();
  return released;
});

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
  'dm',
]);

function isAllowedSafeAttribute(name: string): boolean {
  if (ALLOWED_COMMON_ATTRS.has(name)) return true;
  if (/^aria-[a-z0-9_-]+$/i.test(name)) return true;
  if (/^data-[a-z0-9_:-]+$/i.test(name) && !name.startsWith('data-allhub-')) {
    return true;
  }
  return false;
}

function isSafeLinkHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  return /^(?:https?:\/\/|mailto:|tel:)/i.test(trimmed);
}

function resolveSafeImgSrc(
  raw: string,
  messageId: number,
  cidMap: Map<string, number>,
  mode: 'strict' | 'smart' | 'always' | 'proxy',
  attrs: { width?: string | null; height?: string | null; style?: string | null }
): RemoteImageRenderStats {
  return resolveRemoteImageSource(raw, messageId, mode, attrs, (cidRaw) => {
    const cidKey = cidRaw
      .slice(4)
      .trim()
      .replace(/^[<\s]+|[>\s]+$/g, '')
      .toLowerCase();
    const attId = cidMap.get(cidKey);
    if (attId && messageId > 0) {
      return `/api/messages/${messageId}/attachments/${attId}?inline=1`;
    }
    return '';
  });
}

function isOpaqueComputedBg(bgColor: string): boolean {
  const v = (bgColor || '').trim().toLowerCase();
  if (!v || v === 'transparent') return false;
  const rgbaZero = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)$/;
  return !rgbaZero.test(v);
}

function hasZeroBoxPadding(cs: CSSStyleDeclaration): boolean {
  return (
    (parseFloat(cs.paddingTop) || 0) === 0 &&
    (parseFloat(cs.paddingRight) || 0) === 0 &&
    (parseFloat(cs.paddingBottom) || 0) === 0 &&
    (parseFloat(cs.paddingLeft) || 0) === 0
  );
}

function firstChildHasOwnContainerPadding(container: HTMLElement): boolean {
  const firstEl = container.firstElementChild as HTMLElement | null;
  if (!firstEl || typeof window === 'undefined' || !window.getComputedStyle) {
    return false;
  }
  const tag = firstEl.tagName.toLowerCase();
  const cs = window.getComputedStyle(firstEl);
  const padL = parseFloat(cs.paddingLeft) || 0;
  const padR = parseFloat(cs.paddingRight) || 0;
  if (padL >= 10 && padR >= 10) {
    return true;
  }
  if (tag === 'table' || tag === 'center') {
    const cellPad = parseFloat(firstEl.getAttribute('cellpadding') || '0') || 0;
    if (cellPad >= 8) return true;
    const firstTd = firstEl.querySelector('td');
    if (firstTd) {
      const tdCS = window.getComputedStyle(firstTd);
      if (
        (parseFloat(tdCS.paddingLeft) || 0) >= 10 &&
        (parseFloat(tdCS.paddingRight) || 0) >= 10
      ) {
        return true;
      }
    }
    if (tag === 'center') return true;
  }
  return false;
}

function computeLuminance(r: number, g: number, b: number): number {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

function hasDirectReadableText(el: Element): boolean {
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (
      child.nodeType === Node.TEXT_NODE &&
      child.textContent &&
      child.textContent.replace(/\u00a0/g, ' ').trim().length > 0
    ) {
      return true;
    }
  }
  return false;
}

const DARK_LOGO_SVG_FILTER_ID = 'mh-dark-logo-lift';
const GLOBAL_DARK_LOGO_SVG_HOST_ID = 'mh-global-dark-logo-svg-defs';

function buildDarkLogoSvgDefsElement(id?: string): SVGSVGElement {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  if (id) svg.setAttribute('id', id);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute(
    'style',
    'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none'
  );
  svg.innerHTML = `<defs><filter id="${DARK_LOGO_SVG_FILTER_ID}" color-interpolation-filters="sRGB"><feColorMatrix in="SourceGraphic" type="matrix" values="1 -1 0 0 0 0 1 -1 0 0 -1 0 1 0 0 0 0 0 0 1" result="chromaParts"/><feColorMatrix in="chromaParts" type="matrix" values="5.5 5.5 5.5 0 -0.66 5.5 5.5 5.5 0 -0.66 5.5 5.5 5.5 0 -0.66 0 0 0 0 1" result="chromaGate"/><feColorMatrix in="SourceGraphic" type="matrix" values="-0.42 -0.42 -0.42 0 0.95 -0.42 -0.42 -0.42 0 0.96 -0.42 -0.42 -0.42 0 0.98 0 0 0 0 1" result="baseLift"/><feComposite in="baseLift" in2="chromaGate" operator="arithmetic" k1="0" k2="1" k3="-1" k4="0" result="darkLift"/><feComponentTransfer in="SourceGraphic" result="opaqueSrc"><feFuncA type="discrete" tableValues="1"/></feComponentTransfer><feComposite in="opaqueSrc" in2="darkLift" operator="arithmetic" k1="0" k2="1" k3="1" k4="0" result="liftedRgb"/><feComposite in="liftedRgb" in2="SourceGraphic" operator="in"/></filter></defs>`;
  return svg;
}

function ensureGlobalDarkLogoFilterMounted(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (document.getElementById(GLOBAL_DARK_LOGO_SVG_HOST_ID)) return;
  document.body.appendChild(
    buildDarkLogoSvgDefsElement(GLOBAL_DARK_LOGO_SVG_HOST_ID)
  );
}

// 精准识别暗色背景上易隐形的透明底深色文字品牌 Logo / Wordmark，仅提亮纯黑/深炭黑笔画，100% 保留彩色品牌图标与透明通道
function applyDarkLogoFilterIfNeeded(
  img: HTMLImageElement,
  bgLum: number,
  adaptDarkColors: boolean
): void {
  if (!adaptDarkColors || typeof window === 'undefined' || !window.getComputedStyle) {
    return;
  }
  if (bgLum >= 0.35) {
    if (img.dataset.mhLogoFiltered === '1') {
      img.style.removeProperty('filter');
      delete img.dataset.mhLogoFiltered;
    }
    return;
  }

  const src = (img.getAttribute('src') || '').trim();
  if (!src || src === BLANK_PIXEL_URI) return;
  const cleanPath = src.split(/[?#]/)[0].toLowerCase();
  if (/\.(?:jpe?g|bmp)$/i.test(cleanPath)) return;

  const alt = img.getAttribute('alt') || '';
  const cls = img.getAttribute('class') || '';
  const metaText = `${cleanPath} ${alt} ${cls}`;
  if (/\b(?:avatar|user_avatar|portrait|headshot)\b/i.test(metaText)) return;

  const cs = window.getComputedStyle(img);
  const ownBg = parseSimpleCssColor(cs.backgroundColor);
  if (ownBg && ownBg[3] >= 0.2 && computeLuminance(ownBg[0], ownBg[1], ownBg[2]) >= 0.45) {
    return;
  }
  const brRaw = (cs.borderRadius || '').trim();
  if (brRaw.includes('50%') || (parseFloat(brRaw) || 0) >= 10) {
    return;
  }

  const rect = img.getBoundingClientRect();
  let w =
    rect.width ||
    parseFloat(cs.width) ||
    parseFloat(img.getAttribute('width') || '0') ||
    img.naturalWidth ||
    0;
  let h =
    rect.height ||
    parseFloat(cs.height) ||
    parseFloat(img.getAttribute('height') || '0') ||
    img.naturalHeight ||
    0;

  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
    if (w > 0 && h <= 0) {
      h = (w * img.naturalHeight) / img.naturalWidth;
    } else if (h > 0 && w <= 0) {
      w = (h * img.naturalWidth) / img.naturalHeight;
    }
  }

  if (w < 16 || h < 12 || h > 56 || w > 340) return;

  const aspect = w / h;
  const hasLogoHint = /(?:logo|brand|wordmark|lockup)/i.test(metaText);
  if (aspect >= 1.55 || (hasLogoHint && aspect >= 0.85)) {
    const existingFilter = (img.style.filter || '').trim();
    if (!existingFilter || img.dataset.mhLogoFiltered === '1') {
      img.style.filter = `url(#${DARK_LOGO_SVG_FILTER_ID})`;
      img.dataset.mhLogoFiltered = '1';
    }
  }
}

function inspectInlineBgAndAdaptStyle(
  safeStyle: string,
  inheritedBgLum: number,
  isImgTag: boolean,
  hasRemappedLightBgAttr = false
): { style: string; nextBgLum: number; hasExplicitColor: boolean } {
  let nextBgLum = inheritedBgLum;
  let hasExplicitColor = false;
  const segments = splitCssDeclarations(safeStyle);

  // 先扫描背景声明，计算当前元素适配后的真实背景亮度
  for (const seg of segments) {
    const colon = seg.indexOf(':');
    if (colon <= 0) continue;
    const prop = seg.slice(0, colon).trim().toLowerCase();
    const rawVal = seg
      .slice(colon + 1)
      .replace(/!important/gi, '')
      .trim();
    if (!rawVal) continue;
    const hasUrl = rawVal.toLowerCase().includes('url(');
    if (hasUrl && prop !== 'background') continue;

    if (prop === 'background-color' || prop === 'background') {
      const direct = !hasUrl ? parseSimpleCssColor(rawVal) : null;
      if (direct && direct[3] >= 0.05) {
        if (!isImgTag && remapColorForDark(rawVal, true, false)) {
          nextBgLum = 0.13;
        } else {
          const lum = computeLuminance(direct[0], direct[1], direct[2]);
          nextBgLum = lum * direct[3] + nextBgLum * (1 - direct[3]);
        }
      } else if (prop === 'background') {
        const withoutUrls = rawVal.replace(/\burl\s*\([^)]*\)/gi, ' ');
        const tokens =
          withoutUrls.match(
            /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\([^)]+\)|\b[a-z]{3,20}\b/gi
          ) || [];
        for (const tok of tokens) {
          const p = parseSimpleCssColor(tok);
          if (p && p[3] >= 0.05) {
            if (!isImgTag && remapColorForDark(tok, true, false)) {
              nextBgLum = 0.13;
            } else {
              const lum = computeLuminance(p[0], p[1], p[2]);
              nextBgLum = lum * p[3] + nextBgLum * (1 - p[3]);
            }
          }
        }
      }
    } else if (prop === 'color') {
      if (
        parseSimpleCssColor(rawVal) ||
        /^(?:inherit|currentcolor)$/i.test(rawVal)
      ) {
        hasExplicitColor = true;
      }
    }
  }

  // <img> 标签若显式设置了浅白衬底（如 ChatGPT 官方黑色透明 Logo），保留其自备白底不压暗
  if (isImgTag) {
    if (nextBgLum >= 0.72 && !/\bborder-radius\s*:/i.test(safeStyle)) {
      return {
        style: `${safeStyle.replace(/;\s*$/, '')}; border-radius: 6px`,
        nextBgLum,
        hasExplicitColor,
      };
    }
    return { style: safeStyle, nextBgLum, hasExplicitColor };
  }

  // 若当前元素处于高亮度未压暗的彩色表面（如 #c6ff00 荧光绿按钮），保留深色文字不翻白
  if (nextBgLum >= 0.55) {
    return { style: safeStyle, nextBgLum, hasExplicitColor };
  }

  return {
    style: adaptCssDeclarationsForDark(safeStyle, {
      hasLightBgContext: hasRemappedLightBgAttr,
    }),
    nextBgLum,
    hasExplicitColor,
  };
}

// 同帧计算样式对比度兜底护栏：杜绝复杂渐变/局部亮暗卡片或继承异常导致的“黑底黑字”与“白底白字”（自动跳过隐藏的 Preheader 摘要节点）
const PARAGRAPH_BLOCK_TAGS = new Set(['p', 'li', 'blockquote']);

/**
 * 单遍合并对比度护栏与字号可读性托底（Single-Pass Read -> Batch Write）：
 * 每个节点仅调用 1 次 window.getComputedStyle，彻底消除原先双遍全树扫描（3000 + 2500 次）带来的双倍样式重算与同步回流。
 */
function enforceComputedContrastAndTypographyGuard(
  rootEl: HTMLElement,
  baseBgLum: number,
  adaptDarkColors: boolean,
  boostTypography: boolean
): void {
  if (typeof window === 'undefined' || !window.getComputedStyle) return;
  let visited = 0;
  const MAX_VISITED = 1600;
  const pendingWrites: Array<() => void> = [];

  const walk = (
    el: HTMLElement,
    inheritedBgLum: number,
    inFinePrintSubtree: boolean
  ) => {
    if (visited >= MAX_VISITED) return;
    visited++;

    const cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const opacity = parseFloat(cs.opacity);
    if (Number.isFinite(opacity) && opacity < 0.2) return;

    if (el instanceof HTMLImageElement) {
      pendingWrites.push(() => {
        el.dataset.mhBgLum = inheritedBgLum.toFixed(3);
        applyDarkLogoFilterIfNeeded(el, inheritedBgLum, adaptDarkColors);
      });
      return;
    }

    const fontSize = parseFloat(cs.fontSize);
    const maxH = parseFloat(cs.maxHeight);
    if (
      (Number.isFinite(fontSize) && fontSize <= 3) ||
      (Number.isFinite(maxH) && maxH === 0 && cs.overflow === 'hidden')
    ) {
      return;
    }

    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string' ? el.className : '';
    const id = el.id || '';
    const nextFinePrint =
      inFinePrintSubtree ||
      (boostTypography && isFinePrintOrCodeContext(tag, cls, id));

    let currentBgLum = inheritedBgLum;
    const bgParsed = parseSimpleCssColor(cs.backgroundColor);
    if (bgParsed && bgParsed[3] > 0.05) {
      const [r, g, b, a] = bgParsed;
      const lum = computeLuminance(r, g, b);
      currentBgLum = lum * a + inheritedBgLum * (1 - a);
    }

    const bgImg = cs.backgroundImage;
    if (adaptDarkColors && bgImg && bgImg !== 'none' && bgImg.includes('url(')) {
      const subtreeText = (el.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (el.children.length === 0 && subtreeText.length === 0) {
        const rect = el.getBoundingClientRect();
        const boxW = rect.width || parseFloat(cs.width) || 0;
        const boxH = rect.height || parseFloat(cs.height) || 0;
        if (boxH > 0 && boxH <= 80 && boxW >= 240 && boxW / boxH >= 5.5) {
          pendingWrites.push(() => {
            el.style.setProperty('background-image', 'none', 'important');
            el.style.setProperty('height', '0px', 'important');
            el.style.setProperty('min-height', '0px', 'important');
          });
          return;
        }
      } else if (subtreeText.length > 0 && cs.backgroundRepeat === 'repeat-y') {
        const bgSize = (cs.backgroundSize || '').trim().toLowerCase();
        const hasExplicitHeroHeight = /^\S+\s+\d+(?:\.\d+)?px$/.test(bgSize);
        if (!hasExplicitHeroHeight) {
          pendingWrites.push(() => {
            el.style.setProperty('background-image', 'none', 'important');
          });
        }
      }
    }
    if (bgImg && bgImg !== 'none' && bgImg.includes('gradient(')) {
      const rgbMatches = bgImg.match(/rgba?\([^)]+\)|#[0-9a-f]{3,8}\b/gi);
      if (rgbMatches && rgbMatches.length > 0) {
        let sum = 0;
        let cnt = 0;
        for (const token of rgbMatches) {
          const p = parseSimpleCssColor(token);
          if (p && p[3] >= 0.2) {
            sum += computeLuminance(p[0], p[1], p[2]);
            cnt++;
          }
        }
        if (cnt > 0) {
          currentBgLum = sum / cnt;
        }
      }
    }

    const directReadable = hasDirectReadableText(el);
    if (directReadable) {
      const fgParsed = parseSimpleCssColor(cs.color);
      if (fgParsed && fgParsed[3] >= 0.25) {
        const fgLum = computeLuminance(fgParsed[0], fgParsed[1], fgParsed[2]);
        if (currentBgLum <= 0.26 && fgLum <= 0.26) {
          pendingWrites.push(() => {
            el.style.setProperty('color', '#f2f2f7', 'important');
          });
        } else if (adaptDarkColors && currentBgLum >= 0.55 && fgLum >= 0.62) {
          pendingWrites.push(() => {
            el.style.setProperty('color', '#1d1d1f', 'important');
          });
        }
      }
    }

    if (boostTypography && !nextFinePrint) {
      const hasReadable =
        directReadable ||
        (PARAGRAPH_BLOCK_TAGS.has(tag) &&
          Boolean((el.textContent || '').replace(/\u00a0/g, ' ').trim()));
      if (hasReadable) {
        const boostedPx = computeBoostedRichFontSizePx(fontSize);
        if (boostedPx !== null) {
          const lineHeightPx = parseFloat(cs.lineHeight);
          const relaxLineHeight = shouldRelaxTightLineHeight(
            lineHeightPx,
            boostedPx
          );
          pendingWrites.push(() => {
            el.style.setProperty('font-size', `${boostedPx}px`, 'important');
            if (relaxLineHeight) {
              el.style.setProperty('line-height', '1.6', 'important');
            }
          });
        }
      }
    }

    const children = el.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child instanceof HTMLElement) {
        walk(child, currentBgLum, nextFinePrint);
      }
    }
  };

  walk(rootEl, baseBgLum, false);
  for (const apply of pendingWrites) apply();
}

function hasMultiColumnWideContent(
  bodyEl: HTMLElement,
  availWidth: number
): boolean {
  const tables = bodyEl.querySelectorAll('table');
  for (let t = 0; t < tables.length; t++) {
    const tbl = tables[t];
    const tblCS = window.getComputedStyle(tbl);
    if (tblCS.display === 'none' || tblCS.visibility === 'hidden') continue;
    const tblWidth = Math.max(tbl.scrollWidth, tbl.getBoundingClientRect().width);
    if (tblWidth <= availWidth + 3) continue;

    const rows = tbl.querySelectorAll('tr');
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (row.closest('table') !== tbl) continue;
      const rowCS = window.getComputedStyle(row);
      if (rowCS.display === 'none' || rowCS.visibility === 'hidden') continue;

      const cellMetrics: SubstantiveColumnMetric[] = [];
      for (let c = 0; c < row.children.length; c++) {
        const cell = row.children[c];
        if (!(cell instanceof HTMLElement)) continue;
        const cellTag = cell.tagName.toLowerCase();
        if (cellTag !== 'td' && cellTag !== 'th') continue;
        const cellCS = window.getComputedStyle(cell);
        if (cellCS.display === 'none' || cellCS.visibility === 'hidden') continue;

        const text = (cell.textContent || '').replace(/\u00a0/g, ' ').trim();
        const hasReadableText = text.length > 0;
        let hasMeaningfulMedia = false;
        const imgs = cell.querySelectorAll('img');
        for (let m = 0; m < imgs.length; m++) {
          const img = imgs[m];
          const src = (img.getAttribute('src') || '').trim();
          if (!src || src === BLANK_PIXEL_URI) continue;
          const rect = img.getBoundingClientRect();
          const iw =
            rect.width ||
            parseFloat(img.getAttribute('width') || '0') ||
            img.naturalWidth ||
            0;
          const ih =
            rect.height ||
            parseFloat(img.getAttribute('height') || '0') ||
            img.naturalHeight ||
            0;
          if (iw > 24 || ih > 24 || (iw === 0 && ih === 0)) {
            hasMeaningfulMedia = true;
            break;
          }
        }
        cellMetrics.push({
          hasReadableText,
          hasMeaningfulMedia,
          widthPx: cell.getBoundingClientRect().width || cell.offsetWidth || 0,
        });
      }
      if (isMultiColumnRowMetrics(cellMetrics)) {
        return true;
      }
    }
  }

  const allEls = bodyEl.querySelectorAll('*');
  const maxCheck = Math.min(allEls.length, 1500);
  for (let i = 0; i < maxCheck; i++) {
    const el = allEls[i];
    if (!(el instanceof HTMLElement)) continue;
    const cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const disp = cs.display;
    const isRowFlex =
      (disp === 'flex' || disp === 'inline-flex') &&
      !cs.flexDirection.startsWith('column') &&
      cs.flexWrap === 'nowrap';
    const isMultiGrid = disp === 'grid' || disp === 'inline-grid';
    if (!isRowFlex && !isMultiGrid) continue;

    const elW = Math.max(el.scrollWidth, el.getBoundingClientRect().width);
    if (elW <= availWidth + 3) continue;

    const childMetrics: SubstantiveColumnMetric[] = [];
    for (let c = 0; c < el.children.length; c++) {
      const ch = el.children[c];
      if (!(ch instanceof HTMLElement)) continue;
      const chCS = window.getComputedStyle(ch);
      if (chCS.display === 'none' || chCS.visibility === 'hidden') continue;
      const text = (ch.textContent || '').replace(/\u00a0/g, ' ').trim();
      const hasImg = ch.querySelector('img') !== null;
      childMetrics.push({
        hasReadableText: text.length > 0,
        hasMeaningfulMedia: hasImg,
        widthPx: ch.getBoundingClientRect().width || ch.offsetWidth || 0,
      });
    }
    if (isMultiColumnRowMetrics(childMetrics)) {
      return true;
    }
  }

  return false;
}

function reflowSingleColumnContainers(
  bodyEl: HTMLElement,
  availWidth: number
): Array<() => void> {
  const restorers: Array<() => void> = [];
  const candidates: HTMLElement[] = [bodyEl];
  const descendants = bodyEl.querySelectorAll('*');
  const limit = Math.min(descendants.length, 2000);
  for (let i = 0; i < limit; i++) {
    const node = descendants[i];
    if (node instanceof HTMLElement) {
      candidates.push(node);
    }
  }

  type ReflowPatch = {
    el: HTMLElement;
    tag: string;
    rectW: number;
    attrW: number;
    minW: number;
    prevStyle: string | null;
    prevWidthAttr: string | null;
    clampedL: number | null;
    clampedR: number | null;
    hasInlineMinWidth: boolean;
  };
  const patches: ReflowPatch[] = [];

  for (const el of candidates) {
    const cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const tag = el.tagName.toLowerCase();

    const rectW = el.getBoundingClientRect().width;
    const scrollW = el.scrollWidth;
    const attrW = parseFloat(el.getAttribute('width') || '0') || 0;
    const minW = parseFloat(cs.minWidth) || 0;

    const isOversized =
      rectW > availWidth + 2 ||
      scrollW > availWidth + 2 ||
      attrW > availWidth ||
      minW > availWidth;
    if (!isOversized) continue;

    const prevStyle = el.getAttribute('style');
    const prevWidthAttr = el.getAttribute('width');
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    patches.push({
      el,
      tag,
      rectW,
      attrW,
      minW,
      prevStyle,
      prevWidthAttr,
      clampedL: clampOversizedHorizontalPadding(padL, availWidth),
      clampedR: clampOversizedHorizontalPadding(padR, availWidth),
      hasInlineMinWidth: Boolean(el.style.minWidth),
    });
  }

  for (const patch of patches) {
    const {
      el,
      tag,
      rectW,
      attrW,
      minW,
      prevStyle,
      prevWidthAttr,
      clampedL,
      clampedR,
      hasInlineMinWidth,
    } = patch;
    restorers.push(() => {
      if (prevStyle === null) {
        el.removeAttribute('style');
      } else {
        el.setAttribute('style', prevStyle);
      }
      if (prevWidthAttr !== null) {
        el.setAttribute('width', prevWidthAttr);
      }
    });

    if (tag === 'img') {
      el.style.setProperty('max-width', '100%', 'important');
      el.style.setProperty('height', 'auto', 'important');
      continue;
    }

    el.style.setProperty('box-sizing', 'border-box', 'important');
    el.style.setProperty('max-width', '100%', 'important');
    if (minW > availWidth || hasInlineMinWidth) {
      el.style.setProperty('min-width', '0px', 'important');
    }

    if (tag === 'td' || tag === 'th') {
      if (attrW > availWidth || rectW > availWidth + 2) {
        el.style.setProperty('width', 'auto', 'important');
      }
    } else if (
      tag === 'table' ||
      tag === 'div' ||
      tag === 'section' ||
      tag === 'article' ||
      tag === 'main' ||
      tag === 'header' ||
      tag === 'footer' ||
      tag === 'center'
    ) {
      if (attrW > availWidth || rectW > availWidth + 2) {
        el.style.setProperty('width', '100%', 'important');
      }
    }

    if (clampedL !== null) {
      el.style.setProperty('padding-left', `${clampedL}px`, 'important');
    }
    if (clampedR !== null) {
      el.style.setProperty('padding-right', `${clampedR}px`, 'important');
    }
  }

  return restorers;
}

function applyRootElementAttrs(
  sourceEl: Element | null,
  targetEl: HTMLElement,
  messageId: number,
  allowRemoteImages: boolean,
  adaptDarkColors: boolean
): boolean {
  if (!sourceEl) return false;
  let explicitZeroSpacing = false;

  const idVal = sourceEl.getAttribute('id');
  if (idVal && idVal.trim()) {
    targetEl.setAttribute('id', `mh-m${messageId}-${idVal.trim()}`);
  }

  const bgAttr = sourceEl.getAttribute('bgcolor');
  if (bgAttr && bgAttr.trim()) {
    const mappedBg = adaptDarkColors
      ? remapColorForDark(bgAttr, true, true)
      : null;
    targetEl.style.backgroundColor = mappedBg || bgAttr.trim();
  }

  const textAttr = sourceEl.getAttribute('text');
  if (textAttr && textAttr.trim()) {
    const mappedText = adaptDarkColors
      ? remapColorForDark(textAttr, false, true)
      : null;
    targetEl.style.color = mappedText || textAttr.trim();
  }

  for (const attr of ['style', 'class', 'dir', 'lang']) {
    const val = sourceEl.getAttribute(attr);
    if (!val) continue;
    if (attr === 'style') {
      if (/(?:^|[;\s])(?:margin|padding)\s*:\s*0(?:\b|px)/i.test(val)) {
        explicitZeroSpacing = true;
      }
      let safe = sanitizeCssValueUrls(val, messageId, allowRemoteImages);
      if (adaptDarkColors && safe.trim()) {
        safe = adaptCssDeclarationsForDark(safe);
      }
      if (safe.trim()) {
        const prefixDecls: string[] = [];
        if (targetEl.style.backgroundColor) {
          prefixDecls.push(`background-color: ${targetEl.style.backgroundColor}`);
        }
        if (targetEl.style.color) {
          prefixDecls.push(`color: ${targetEl.style.color}`);
        }
        targetEl.setAttribute(
          'style',
          prefixDecls.length > 0 ? `${prefixDecls.join('; ')}; ${safe}` : safe
        );
      }
    } else if (attr === 'class') {
      targetEl.className = `${targetEl.className} ${val}`;
    } else {
      targetEl.setAttribute(attr, val);
    }
  }

  return explicitZeroSpacing;
}

// 模块级单例全局事件分发器：多封 NativeRichMailBody 实例共享同一个 window resize / pane settled 监听，
// 避免每封邮件各自挂载监听器；派发时使用快照并隔离单个回调异常。
const resizeListeners = new Set<() => void>();
let resizeWindowListenerAttached = false;
const dispatchGlobalResize = () => {
  for (const listener of Array.from(resizeListeners)) {
    try {
      listener();
    } catch {
      // 单个实例的 resize 回调异常不得影响其余实例
    }
  }
};
const subscribeGlobalResize = (listener: () => void): (() => void) => {
  resizeListeners.add(listener);
  if (!resizeWindowListenerAttached && typeof window !== 'undefined') {
    window.addEventListener('resize', dispatchGlobalResize);
    resizeWindowListenerAttached = true;
  }
  return () => {
    resizeListeners.delete(listener);
    if (
      resizeListeners.size === 0 &&
      resizeWindowListenerAttached &&
      typeof window !== 'undefined'
    ) {
      window.removeEventListener('resize', dispatchGlobalResize);
      resizeWindowListenerAttached = false;
    }
  };
};

const paneSettledListeners = new Set<() => void>();
let paneSettledWindowListenerAttached = false;
const dispatchGlobalPaneSettled = () => {
  for (const listener of Array.from(paneSettledListeners)) {
    try {
      listener();
    } catch {
      // 单个实例的 pane settled 回调异常不得影响其余实例
    }
  }
};
const subscribeGlobalPaneSettled = (listener: () => void): (() => void) => {
  paneSettledListeners.add(listener);
  if (!paneSettledWindowListenerAttached && typeof window !== 'undefined') {
    window.addEventListener(
      PANE_TRANSITION_SETTLED_EVENT,
      dispatchGlobalPaneSettled
    );
    paneSettledWindowListenerAttached = true;
  }
  return () => {
    paneSettledListeners.delete(listener);
    if (
      paneSettledListeners.size === 0 &&
      paneSettledWindowListenerAttached &&
      typeof window !== 'undefined'
    ) {
      window.removeEventListener(
        PANE_TRANSITION_SETTLED_EVENT,
        dispatchGlobalPaneSettled
      );
      paneSettledWindowListenerAttached = false;
    }
  };
};

export interface NativeRichMailBodyProps {
  messageId: number;
  html: string;
  variant?: 'rich' | 'original';
  attachments?: Attachment[];
  resolvedTheme: ResolvedTheme;
  allowRemoteImages?: boolean;
  remoteImageMode?: 'strict' | 'smart' | 'always' | 'proxy';
  onRemoteMediaStats?: (stats: {
    externalTotal: number;
    externalLoaded: number;
    trackersBlocked: number;
    viaProxy: boolean;
  }) => void;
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
  prioritizeImages?: boolean;
}

const NativeRichMailBodyInner: React.FC<NativeRichMailBodyProps> = ({
  messageId,
  html,
  variant = 'rich',
  attachments,
  resolvedTheme,
  allowRemoteImages,
  remoteImageMode,
  onRemoteMediaStats,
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
  prioritizeImages = true,
}) => {
  const prioritizeImagesRef = useRef(prioritizeImages);
  prioritizeImagesRef.current = prioritizeImages;
  const onRemoteMediaStatsRef = useRef(onRemoteMediaStats);
  onRemoteMediaStatsRef.current = onRemoteMediaStats;
  const effectiveRemoteImageMode: 'strict' | 'smart' | 'always' | 'proxy' =
    IS_LITE_EDITION
      ? 'strict'
      : remoteImageMode ?? (allowRemoteImages === false ? 'strict' : 'smart');
  const allowRemoteCss =
    !IS_LITE_EDITION &&
    (effectiveRemoteImageMode === 'smart' || effectiveRemoteImageMode === 'always');
  const allowRemoteImagesFlag =
    !IS_LITE_EDITION && effectiveRemoteImageMode !== 'strict';
  const hostRef = useRef<HTMLDivElement | null>(null);
  const measureTargetRef = useRef<HTMLDivElement | null>(null);

  // 已渲染正文的内存预算：超出全局预算或切换会话时丢掉 Shadow DOM，回退成轻量占位，
  // 重新进入视口再按需重建，避免解析文档、事件监听与排版对象跨会话无限累积。
  const renderedBodyId = useMemo(
    () => 'rich:' + messageId + ':' + variant,
    [messageId, variant]
  );
  const shouldDeferInitialHydration =
    !prioritizeImages &&
    typeof window !== 'undefined' &&
    typeof IntersectionObserver !== 'undefined';
  const [bodyReleased, setBodyReleased] = useState(shouldDeferInitialHydration);
  const bodyReleasedRef = useRef(false);
  bodyReleasedRef.current = bodyReleased;
  const releasedHeightRef = useRef(0);
  // 释放后用于把仍可见的正文重新拉回挂载态：重新布防 IntersectionObserver
  // 会再收到一次初始回调，从而在原位重建正文，不会一直停在空白占位上。
  const rebuildReleasedBodyRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const unregister = registerRenderedBody({
      id: renderedBodyId,
      scope: getRenderScope(),
      isLive: () => !bodyReleasedRef.current,
      // 预读余量与 IO 的 rootMargin 保持一致，屏幕上正在看的正文绝不被预算回收
      isVisible: () => {
        const host = hostRef.current;
        if (!host || typeof window === 'undefined') return false;
        const rect = host.getBoundingClientRect();
        if (rect.height <= 0) return false;
        return rect.bottom > -240 && rect.top < window.innerHeight + 240;
      },
      release: () => {
        cancelRichBodyHydration(renderedBodyId);
        if (bodyReleasedRef.current) return false;
        const host = hostRef.current;
        if (host) {
          const height = host.getBoundingClientRect().height;
          if (height > 0) {
            releasedHeightRef.current = Math.round(height);
          }
        }
        bodyReleasedRef.current = true;
        setBodyReleased(true);
        // 兜底：正文若正处在视口内（调用方未跳过可见项），立刻重新布防以便原位重建，
        // 避免用户面前的正文一直停在空白占位上。
        if (
          typeof IntersectionObserver === 'undefined' ||
          isRenderedBodyVisible(renderedBodyId)
        ) {
          rebuildReleasedBodyRef.current?.();
        }
        return true;
      },
    });
    return () => {
      cancelRichBodyHydration(renderedBodyId);
      unregister();
    };
  }, [renderedBodyId]);

  useEffect(() => {
    if (prioritizeImages && bodyReleased) {
      cancelRichBodyHydration(renderedBodyId);
      touchRenderedBody(renderedBodyId);
      setBodyReleased(false);
    }
  }, [prioritizeImages, bodyReleased, renderedBodyId]);

  // 记录视口可见性：预算回收跳过视口内正文，已释放的离屏正文通过帧预算队列逐帧水合，杜绝同帧集中挂载卡死主线程
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (typeof IntersectionObserver === 'undefined') {
      setRenderedBodyVisible(renderedBodyId, true);
      rebuildReleasedBodyRef.current = () => setBodyReleased(false);
      return () => {
        cancelRichBodyHydration(renderedBodyId);
        rebuildReleasedBodyRef.current = null;
        setRenderedBodyVisible(renderedBodyId, false);
      };
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const visible = entry.isIntersecting;
          setRenderedBodyVisible(renderedBodyId, visible);
          if (visible && bodyReleasedRef.current) {
            if (prioritizeImagesRef.current) {
              cancelRichBodyHydration(renderedBodyId);
              touchRenderedBody(renderedBodyId);
              setBodyReleased(false);
            } else {
              scheduleRichBodyHydration(renderedBodyId, () => {
                if (!bodyReleasedRef.current) return;
                touchRenderedBody(renderedBodyId);
                setBodyReleased(false);
              });
            }
          } else if (!visible) {
            cancelRichBodyHydration(renderedBodyId);
          }
        }
      },
      { rootMargin: '220px 0px' }
    );
    observer.observe(host);
    rebuildReleasedBodyRef.current = () => {
      const currentHost = hostRef.current;
      if (!currentHost) return;
      observer.unobserve(currentHost);
      observer.observe(currentHost);
    };
    return () => {
      cancelRichBodyHydration(renderedBodyId);
      rebuildReleasedBodyRef.current = null;
      observer.disconnect();
      setRenderedBodyVisible(renderedBodyId, false);
    };
  }, [renderedBodyId]);
  const onContentResizeRef = useRef(onContentResize);
  onContentResizeRef.current = onContentResize;
  const onToggleExpandRef = useRef(onToggleExpand);
  onToggleExpandRef.current = onToggleExpand;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const forceCollapsibleRef = useRef(forceCollapsible);
  forceCollapsibleRef.current = forceCollapsible;
  const collapsibleRef = useRef(collapsible);
  collapsibleRef.current = collapsible;
  const collapseTriggerHeightRef = useRef(collapseTriggerHeight);
  collapseTriggerHeightRef.current = collapseTriggerHeight;
  const collapseMaxHeightRef = useRef(collapseMaxHeight);
  collapseMaxHeightRef.current = collapseMaxHeight;
  const recheckCollapseRef = useRef<(() => void) | null>(null);

  const isOriginalPaper = variant === 'original';
  const adaptDarkColors = !isOriginalPaper && resolvedTheme === 'dark';

  const collapseCacheKey = useMemo(
    () =>
      buildRichCollapseCacheKey({
        messageId,
        variant,
        resolvedTheme,
        allowRemoteImages: allowRemoteImagesFlag,
        htmlLength: (html || '').length,
        collapseMaxHeight,
      }),
    [messageId, variant, resolvedTheme, allowRemoteImagesFlag, html, collapseMaxHeight]
  );
  const collapseCacheKeyRef = useRef(collapseCacheKey);
  collapseCacheKeyRef.current = collapseCacheKey;

  const [isMeasuredLong, setIsMeasuredLong] = useState<boolean>(() =>
    collapsible ? Boolean(getCachedRichCollapseState(collapseCacheKey)) : false
  );

  // 稳定化 cid 签名，防止静默刷新/缓存替换带来新的 attachments 数组引用（哪怕同为空数组）时误销毁重建 Shadow DOM 引发折叠内容闪跳
  const cidSignature = useMemo(() => {
    if (!attachments || attachments.length === 0) return '';
    const parts: string[] = [];
    for (const att of attachments) {
      if (att.content_id && att.id > 0) {
        const key = att.content_id
          .replace(/^[<\s]+|[>\s]+$/g, '')
          .toLowerCase();
        parts.push(`${key}=${att.id}`);
      }
    }
    return parts.join('|');
  }, [attachments]);

  const cidMap = useMemo(() => {
    const map = new Map<string, number>();
    if (!cidSignature) return map;
    for (const entry of cidSignature.split('|')) {
      const eq = entry.lastIndexOf('=');
      if (eq > 0) {
        const id = Number(entry.slice(eq + 1));
        if (id > 0) {
          map.set(entry.slice(0, eq), id);
        }
      }
    }
    return map;
  }, [cidSignature]);

  // 构建安全隔离的 Shadow DOM 子树（同帧同步渲染，零 iframe、零全幅反色滤镜白光闪烁）
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    if (bodyReleased) {
      // 仅释放重型 Shadow DOM 节点与事件闭包，保留受 8MB LRU 预算保护的 richSanitizeCache 字符串，
      // 确保来回切换重型富文本会话时零 DOMPurify / CSSOM 重复清洗开销。
      if (shadow.childNodes.length > 0) {
        shadow.replaceChildren();
      }
      measureTargetRef.current = null;
      return;
    }
    const parser = new DOMParser();
    const sanitizeCacheKey = buildRichSanitizeCacheKey(
      messageId,
      html || '',
      allowRemoteCss,
      adaptDarkColors
    );
    const cachedSanitize = richSanitizeCache.get(sanitizeCacheKey);
    let purifiedHtml: string;
    let parsedDoc: Document;
    let collectedStyles: string[];
    if (cachedSanitize) {
      purifiedHtml = cachedSanitize.purifiedHtml;
      collectedStyles = cachedSanitize.collectedStyles;
      parsedDoc = parser.parseFromString(purifiedHtml, 'text/html');
    } else {
      purifiedHtml = DOMPurify.sanitize(html || '', buildMailDOMPurifyConfig());
      parsedDoc = parser.parseFromString(purifiedHtml, 'text/html');
      collectedStyles = [];
      parsedDoc.querySelectorAll('style').forEach((styleNode) => {
        const safeCss = sanitizeMailStyleSheetNativeCSSOM(
          sanitizeMailStyleSheet(
            styleNode.textContent || '',
            messageId,
            allowRemoteCss,
            adaptDarkColors
          )
        );
        if (safeCss.trim()) {
          collectedStyles.push(safeCss);
        }
      });
      richSanitizeCache.set(sanitizeCacheKey, {
        purifiedHtml,
        collectedStyles,
      });
    }

    const remoteMediaStats = {
      externalTotal: 0,
      externalLoaded: 0,
      trackersBlocked: 0,
      viaProxy: false,
    };
    const initialCanvasLum = adaptDarkColors ? 0.13 : 0.96;
    let seenImgCount = 0;

    const sanitizeNode = (
      node: Node,
      inheritedBgLum = initialCanvasLum
    ): Node | null => {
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
          const cleanChild = sanitizeNode(child, inheritedBgLum);
          if (cleanChild) frag.appendChild(cleanChild);
        });
        return frag;
      }

      const cleanEl = document.createElement(targetTag);
      let currentBgLum = inheritedBgLum;
      let hasExplicitColor = false;
      let hasRemappedLightBgAttr = false;
      let pendingColorAttr: string | null = null;
      let srcsetCleared = false;

      // 先处理 bgcolor 属性，确立元素基础背景亮度，供后续 style 与子节点继承使用
      const rawBgAttr = el.getAttribute('bgcolor');
      if (rawBgAttr && rawBgAttr.trim()) {
        if (adaptDarkColors && targetTag !== 'img') {
          const mappedBg = remapColorForDark(rawBgAttr, true, true);
          if (mappedBg) {
            currentBgLum = 0.13;
            hasRemappedLightBgAttr = true;
          } else {
            const p = parseSimpleCssColor(rawBgAttr, true);
            if (p && p[3] >= 0.05) {
              const lum = computeLuminance(p[0], p[1], p[2]);
              currentBgLum = lum * p[3] + currentBgLum * (1 - p[3]);
            }
          }
        } else {
          const p = parseSimpleCssColor(rawBgAttr, true);
          if (p && p[3] >= 0.05) {
            const lum = computeLuminance(p[0], p[1], p[2]);
            currentBgLum = lum * p[3] + currentBgLum * (1 - p[3]);
          }
        }
      }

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
            allowRemoteCss
          );
          if (adaptDarkColors && safeStyle.trim()) {
            const inspected = inspectInlineBgAndAdaptStyle(
              safeStyle,
              currentBgLum,
              targetTag === 'img',
              hasRemappedLightBgAttr
            );
            safeStyle = inspected.style;
            currentBgLum = inspected.nextBgLum;
            hasExplicitColor = inspected.hasExplicitColor;
          }
          if (safeStyle.trim()) {
            cleanEl.setAttribute('style', safeStyle);
          }
          continue;
        }

        if (targetTag === 'a' && name === 'href') {
          if (isSafeLinkHref(val)) {
            const trimmedHref = stripTrackingParamsPreservingOrder(val.trim());
            cleanEl.setAttribute('href', trimmedHref);
            if (!trimmedHref.startsWith('#')) {
              cleanEl.setAttribute('target', '_blank');
              cleanEl.setAttribute('rel', 'noopener noreferrer');
              cleanEl.setAttribute('referrerpolicy', 'no-referrer');
            }
          }
          continue;
        }

        if ((targetTag === 'img' || targetTag === 'source') && name === 'src') {
          if (IS_LITE_EDITION) {
            if (targetTag === 'img') {
              const safeSrc = resolveLiteSafeImgSrc(val, messageId, cidMap);
              if (safeSrc) {
                cleanEl.setAttribute('src', safeSrc);
              }
            }
            continue;
          }
          const decision = resolveSafeImgSrc(
            val,
            messageId,
            cidMap,
            effectiveRemoteImageMode,
            {
              width: el.getAttribute('width'),
              height: el.getAttribute('height'),
              style: el.getAttribute('style'),
            }
          );
          if (decision.external) {
            remoteMediaStats.externalTotal++;
            if (decision.trackingBlocked) remoteMediaStats.trackersBlocked++;
            if (decision.proxied) remoteMediaStats.viaProxy = true;
            if (
              (effectiveRemoteImageMode === 'smart' ||
                effectiveRemoteImageMode === 'always' ||
                effectiveRemoteImageMode === 'proxy') &&
              !decision.trackingBlocked &&
              decision.src &&
              !decision.dropped
            ) {
              remoteMediaStats.externalLoaded++;
            }
          }
          if (decision.clearedSrcset) {
            srcsetCleared = true;
            // srcset 可能排在 src 之前已被写入，命中追踪像素后要立即摘除，不能只置标记
            cleanEl.removeAttribute('srcset');
          }
          if (decision.src) {
            cleanEl.setAttribute('src', decision.src);
          }
          continue;
        }

        if (
          (targetTag === 'img' || targetTag === 'source') &&
          name === 'srcset'
        ) {
          if (IS_LITE_EDITION) {
            cleanEl.removeAttribute('srcset');
            continue;
          }
          if (srcsetCleared) {
            cleanEl.removeAttribute('srcset');
            continue;
          }
          // 仅含 srcset 无 src、或 srcset 排在 src 之前的 1x1 追踪像素：smart 模式下同样必须拦截 srcset
          if (
            targetTag === 'img' &&
            effectiveRemoteImageMode === 'smart' &&
            isLikelyTrackingPixelAttrs({
              width: el.getAttribute('width'),
              height: el.getAttribute('height'),
              style: el.getAttribute('style'),
            })
          ) {
            srcsetCleared = true;
            cleanEl.removeAttribute('srcset');
            const rawSrc = (el.getAttribute('src') || '').trim();
            if (!rawSrc && /^(?:https?:)?\/\//i.test(val.trim())) {
              remoteMediaStats.externalTotal++;
              remoteMediaStats.trackersBlocked++;
            }
            continue;
          }
          const allowSrcset =
            effectiveRemoteImageMode === 'smart' ||
            effectiveRemoteImageMode === 'always';
          const safeSet = sanitizeSrcset(val, allowSrcset);
          if (safeSet) {
            cleanEl.setAttribute('srcset', safeSet);
          }
          continue;
        }

        if (isAllowedSafeAttribute(name)) {
          // 剥离无实际语义的默认图片占位 title（如 Discourse 的 title="image"），避免悬停弹出黑块遮挡左下角邮件正文
          if (
            name === 'title' &&
            /^(?:image|img|photo|picture|图片)$/i.test(val.trim())
          ) {
            continue;
          }
          if (adaptDarkColors && name === 'bgcolor') {
            if (targetTag === 'img') {
              cleanEl.setAttribute(name, val);
            } else {
              const mappedBg = remapColorForDark(val, true, true);
              cleanEl.setAttribute(name, mappedBg || val);
            }
          } else if (adaptDarkColors && name === 'color') {
            pendingColorAttr = val;
          } else {
            cleanEl.setAttribute(name, val);
          }
        }
      }

      if (pendingColorAttr !== null) {
        hasExplicitColor = true;
        if (currentBgLum >= 0.55) {
          cleanEl.setAttribute('color', pendingColorAttr);
        } else {
          const mappedColor = remapColorForDark(pendingColorAttr, false, true);
          cleanEl.setAttribute('color', mappedColor || pendingColorAttr);
        }
      }

      if (
        adaptDarkColors &&
        targetTag !== 'img' &&
        inheritedBgLum < 0.55 &&
        currentBgLum >= 0.62 &&
        !hasExplicitColor
      ) {
        cleanEl.style.color = '#1d1d1f';
      }

      if (targetTag === 'img') {
        const safeSrc = cleanEl.getAttribute('src') || '';
        if (!safeSrc && !cleanEl.getAttribute('srcset')) {
          return null;
        }
        const imgIndex = seenImgCount++;
        const cachedDims = safeSrc ? getCachedRichImageDimensions(safeSrc) : null;
        const reservation = resolveImageReservationAttrs({
          htmlWidth: cleanEl.getAttribute('width'),
          htmlHeight: cleanEl.getAttribute('height'),
          cached: cachedDims,
        });
        if (reservation.fallbackWidth && !cleanEl.getAttribute('width')) {
          cleanEl.setAttribute('width', String(reservation.fallbackWidth));
        }
        if (reservation.fallbackHeight && !cleanEl.getAttribute('height')) {
          cleanEl.setAttribute('height', String(reservation.fallbackHeight));
        }
        if (reservation.aspectRatio && !cleanEl.style.aspectRatio) {
          cleanEl.style.aspectRatio = reservation.aspectRatio;
        }
        if (
          shouldUseEagerImageLoad(
            imgIndex,
            Boolean(cachedDims),
            prioritizeImagesRef.current
          )
        ) {
          cleanEl.setAttribute('loading', 'eager');
          cleanEl.setAttribute('decoding', 'sync');
        } else {
          cleanEl.setAttribute('loading', 'lazy');
          cleanEl.setAttribute('decoding', 'async');
        }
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
        const cleanChild = sanitizeNode(child, currentBgLum);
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
        overflow: clip !important;
        max-width: 100% !important;
        color-scheme: ${adaptDarkColors ? 'dark' : 'light'};
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
        font-size: ${isOriginalPaper ? `${ORIG_PAPER_BASE_FONT_PX}px` : `${RICH_BODY_BASE_FONT_PX}px`};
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
        height: auto !important;
        max-height: none !important;
        overflow-x: clip;
        overflow-y: visible !important;
        word-wrap: break-word;
        overflow-wrap: anywhere;
        box-sizing: border-box;
      }
      .mh-rich-body {
        margin: 0;
        padding: 0;
        max-width: 100%;
        height: auto !important;
        max-height: none !important;
        overflow: visible !important;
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
      .mh-rich-body p:empty {
        display: none;
      }
      :where(.mh-rich-body img) {
        max-width: 100%;
        height: auto;
      }
      .mh-rich-body tr > td:not(:only-child) img,
      .mh-rich-body tr > th:not(:only-child) img {
        max-width: none;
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
        color: ${adaptDarkColors ? '#4da3ff' : '#1273de'};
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
        ${adaptDarkColors ? 'color: #d1d1d6;' : ''}
      }
      ::-webkit-scrollbar { width: 5px; height: 5px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.4); border-radius: 9999px; }
    `;

    const joinedMailCss = collectedStyles.join('\n');
    const mailStyleEl =
      collectedStyles.length > 0 ? document.createElement('style') : null;
    if (mailStyleEl) {
      mailStyleEl.textContent = joinedMailCss;
    }

    const scrollWrap = document.createElement('div');
    scrollWrap.className = isOriginalPaper
      ? 'mh-rich-scroll mh-rich-root mh-orig-paper'
      : 'mh-rich-scroll mh-rich-root';

    const bodyContainer = document.createElement('div');
    bodyContainer.className = 'mh-rich-body';

    const htmlZeroSpacing = applyRootElementAttrs(
      parsedDoc.documentElement,
      scrollWrap,
      messageId,
      allowRemoteCss,
      adaptDarkColors
    );
    const bodyZeroSpacing = applyRootElementAttrs(
      parsedDoc.body,
      bodyContainer,
      messageId,
      allowRemoteCss,
      adaptDarkColors
    );

    if (parsedDoc.body) {
      parsedDoc.body.childNodes.forEach((child) => {
        const cleanChild = sanitizeNode(child, initialCanvasLum);
        if (cleanChild) bodyContainer.appendChild(cleanChild);
      });
    }

    scrollWrap.appendChild(bodyContainer);
    installHostLinkInterceptor(shadow);
    if (adaptDarkColors) {
      ensureGlobalDarkLogoFilterMounted();
    }
    const shadowLogoSvg = adaptDarkColors ? buildDarkLogoSvgDefsElement() : null;
    const shadowChildren: Node[] = [baseStyle];
    if (mailStyleEl) shadowChildren.push(mailStyleEl);
    if (shadowLogoSvg) shadowChildren.push(shadowLogoSvg);
    shadowChildren.push(scrollWrap);
    shadow.replaceChildren(...shadowChildren);

    // 若邮件通过 html/body 设置了非透明画布底色，自动补齐圆角；对未显式重置边距且首层子容器无自备内边距的通知类邮件还原阅读留白
    if (typeof window !== 'undefined' && window.getComputedStyle) {
      const rootCS = window.getComputedStyle(scrollWrap);
      const bodyCS = window.getComputedStyle(bodyContainer);
      const rootOpaque = isOpaqueComputedBg(rootCS.backgroundColor);
      const bodyOpaque = isOpaqueComputedBg(bodyCS.backgroundColor);

      if (rootOpaque && (parseFloat(rootCS.borderRadius) || 0) === 0) {
        scrollWrap.style.borderRadius = '10px';
      } else if (
        !rootOpaque &&
        bodyOpaque &&
        (parseFloat(bodyCS.borderRadius) || 0) === 0
      ) {
        bodyContainer.style.borderRadius = '10px';
      }

      const cssExplicitZeroRootSpacing =
        /\.mh-rich-(?:root|body)[^{]*\{[^}]*(?:margin|padding)\s*:\s*0(?:\b|px)/i.test(
          joinedMailCss
        );
      if (
        (rootOpaque || bodyOpaque) &&
        !(isOriginalPaper && collapsible) &&
        !htmlZeroSpacing &&
        !bodyZeroSpacing &&
        !cssExplicitZeroRootSpacing &&
        hasZeroBoxPadding(rootCS) &&
        hasZeroBoxPadding(bodyCS) &&
        !firstChildHasOwnContainerPadding(bodyContainer)
      ) {
        bodyContainer.style.padding = '12px 14px';
      }

      // 同帧单遍对比度兜底护栏与字号托底：确保亮/暗气泡与原信纸张下均无黑底黑字或白底白字，且仅执行 1 次全树读取
      const hostBaseLum = adaptDarkColors ? 0.16 : 0.96;
      enforceComputedContrastAndTypographyGuard(
        scrollWrap,
        hostBaseLum,
        adaptDarkColors,
        !isOriginalPaper
      );
    }

    onRemoteMediaStatsRef.current?.({ ...remoteMediaStats });
    measureTargetRef.current = scrollWrap;

    let lastFittedAvailWidth = -1;
    let isZoomed = false;
    let zoomBaseNaturalWidth = 0;
    let reflowBaseNaturalWidth = 0;
    let cachedIsMultiColumn: boolean | null = null;
    let lastReflowAvailWidth = -1;
    let reflowRestorers: Array<() => void> = [];
    let fittingInProgress = false;

    const restoreReflowedStyles = () => {
      if (reflowRestorers.length === 0) return;
      for (let i = reflowRestorers.length - 1; i >= 0; i--) {
        reflowRestorers[i]();
      }
      reflowRestorers = [];
      lastReflowAvailWidth = -1;
      reflowBaseNaturalWidth = 0;
    };

    const fitToAvailableWidth = (forceRefit = false) => {
      if (
        fittingInProgress ||
        typeof window === 'undefined' ||
        !window.getComputedStyle
      ) {
        return;
      }
      fittingInProgress = true;
      try {
        if (forceRefit) {
          zoomBaseNaturalWidth = 0;
          reflowBaseNaturalWidth = 0;
          cachedIsMultiColumn = null;
          if (isZoomed) {
            bodyContainer.style.removeProperty('zoom');
            bodyContainer.style.removeProperty('width');
            bodyContainer.style.removeProperty('max-width');
            isZoomed = false;
          }
          restoreReflowedStyles();
        }

        const swCS = window.getComputedStyle(scrollWrap);
        const padX =
          (parseFloat(swCS.paddingLeft) || 0) +
          (parseFloat(swCS.paddingRight) || 0);
        const availWidth = Math.floor(scrollWrap.clientWidth - padX);
        if (availWidth <= 60) return;
        if (!forceRefit && Math.abs(availWidth - lastFittedAvailWidth) < 2) {
          return;
        }
        lastFittedAvailWidth = availWidth;

        // 热路径 1：已处于多列等比 zoom 态且容器仍窄于真实溢出宽度，仅原位更新 zoom 比例，零样式卸载闪烁与零全树回流
        if (
          !forceRefit &&
          isZoomed &&
          zoomBaseNaturalWidth > 0 &&
          availWidth < zoomBaseNaturalWidth - 3
        ) {
          const ratio = availWidth / zoomBaseNaturalWidth;
          if (ratio >= 0.56) {
            bodyContainer.style.setProperty('zoom', ratio.toFixed(4));
            return;
          }
        }

        // 热路径 2：已处于单列流式 reflow 态且容器仍窄于真实溢出宽度，宽幅微变时直接沿用 100% 流式容器免除反复拆装内联样式
        if (
          !forceRefit &&
          reflowRestorers.length > 0 &&
          reflowBaseNaturalWidth > 0 &&
          availWidth < reflowBaseNaturalWidth - 3 &&
          Math.abs(availWidth - lastReflowAvailWidth) < 28 &&
          Math.ceil(bodyContainer.scrollWidth) <= availWidth + 3
        ) {
          return;
        }

        if (isZoomed) {
          bodyContainer.style.removeProperty('zoom');
          bodyContainer.style.removeProperty('width');
          bodyContainer.style.removeProperty('max-width');
          isZoomed = false;
          zoomBaseNaturalWidth = 0;
        }
        restoreReflowedStyles();

        let naturalWidth = Math.ceil(bodyContainer.scrollWidth);
        // 单列定宽通知/信函邮件（如 600px 外壳的 Privatemode/GitHub/Substack）优先自适应流式折行，免除 zoom 等比微缩导致的字体缩水
        if (naturalWidth > availWidth + 3 && !isOriginalPaper) {
          const overflowWidth = naturalWidth;
          if (cachedIsMultiColumn === null) {
            cachedIsMultiColumn = hasMultiColumnWideContent(
              bodyContainer,
              availWidth
            );
          }
          if (!cachedIsMultiColumn) {
            reflowRestorers = reflowSingleColumnContainers(
              bodyContainer,
              availWidth
            );
            reflowBaseNaturalWidth = overflowWidth;
            lastReflowAvailWidth = availWidth;
            naturalWidth = Math.ceil(bodyContainer.scrollWidth);
            if (naturalWidth > availWidth + 3) {
              restoreReflowedStyles();
              naturalWidth = Math.ceil(bodyContainer.scrollWidth);
            }
          }
        }

        if (naturalWidth > availWidth + 3) {
          const ratio = availWidth / naturalWidth;
          // 多列宽版桌面邮件（580~760px）在气泡或窄分屏中等比微缩贴合，消除右侧裁切与内部横向滚动条；极端超宽大表 (<0.56) 保留横向滚动
          if (ratio >= 0.56) {
            zoomBaseNaturalWidth = naturalWidth;
            bodyContainer.style.width = `${naturalWidth}px`;
            bodyContainer.style.maxWidth = 'none';
            bodyContainer.style.setProperty('zoom', ratio.toFixed(4));
            scrollWrap.style.overflowX = 'clip';
            scrollWrap.style.setProperty('overflow-y', 'visible', 'important');
            isZoomed = true;
            return;
          }
          scrollWrap.style.overflowX = 'auto';
          scrollWrap.style.setProperty('overflow-y', 'hidden', 'important');
          return;
        }
        // 非超宽内容使用 overflow-x: clip + overflow-y: visible（遵循 CSS Overflow 3 规范，避免 hidden 将另一轴 visible 提升为 auto 而创建多余 Scroll Container 劫持滚轮）
        scrollWrap.style.overflowX = 'clip';
        scrollWrap.style.setProperty('overflow-y', 'visible', 'important');
      } finally {
        fittingInProgress = false;
      }
    };

    const isHostNearViewport = (): boolean => {
      if (typeof window === 'undefined') return true;
      const rect = host.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) return false;
      const vh = window.innerHeight || 900;
      return rect.bottom >= -160 && rect.top <= vh + 160;
    };

    let lastNotifiedHeight = -1;
    let measuredLongLocal = Boolean(getCachedRichCollapseState(collapseCacheKeyRef.current));
    const measureScrollWrapHeight = () => {
      // zoom 状态下优先以 getBoundingClientRect().height 获取真实渲染高度，避免 WebKit scrollHeight 与视觉高度脱节
      const rectH = scrollWrap.getBoundingClientRect().height || 0;
      const scrollH = scrollWrap.scrollHeight || 0;
      return isZoomed ? rectH || scrollH : scrollH || rectH;
    };
    const syncLayoutAndHeight = (forceRefit = false) => {
      fitToAvailableWidth(forceRefit);
      const h = measureScrollWrapHeight();
      if (!collapsibleRef.current) {
        if (collapseCacheKeyRef.current && h > 16) {
          rememberRichRenderedHeight(collapseCacheKeyRef.current, h);
        }
        return;
      }

      const prevLong = measuredLongLocal;
      const nextLong = resolveStableRichCollapseState({
        collapsible: collapsibleRef.current,
        forceCollapsible: forceCollapsibleRef.current,
        measuredHeight: h,
        collapseTriggerHeight: collapseTriggerHeightRef.current,
        collapseMaxHeight: collapseMaxHeightRef.current,
        prevIsLong: prevLong,
      });
      measuredLongLocal = nextLong;
      if (collapseCacheKeyRef.current) {
        rememberRichCollapseState(collapseCacheKeyRef.current, nextLong);
        const visualH =
          nextLong && !expandedRef.current
            ? Math.min(h, collapseMaxHeightRef.current)
            : h;
        if (visualH > 16) {
          rememberRichRenderedHeight(collapseCacheKeyRef.current, visualH);
        }
      }

      const prevClamped = prevLong && !expandedRef.current;
      const nextClamped = nextLong && !expandedRef.current;

      setIsMeasuredLong((prev) => (prev !== nextLong ? nextLong : prev));

      // 若变更前后均处于折叠裁切态（外框视觉高度恒锁在 collapseMaxHeight），跳过无意义的外层 onContentResize 触发，防止折叠隐藏区异步变动撬动滚动条
      if (prevClamped && nextClamped && lastNotifiedHeight >= 0) {
        lastNotifiedHeight = h;
        return;
      }

      if (
        nextClamped !== prevClamped ||
        lastNotifiedHeight < 0 ||
        Math.abs(lastNotifiedHeight - h) >= 2
      ) {
        lastNotifiedHeight = h;
        onContentResizeRef.current?.();
      }
    };

    recheckCollapseRef.current = () => {
      if (!collapsibleRef.current) {
        measuredLongLocal = false;
        setIsMeasuredLong(false);
        onContentResizeRef.current?.();
        return;
      }
      const h = measureScrollWrapHeight();
      // 阈值档位本身变更时按新阈值直接重算，避免旧档位的滞回状态锁死
      const nextLong = resolveStableRichCollapseState({
        collapsible: collapsibleRef.current,
        forceCollapsible: forceCollapsibleRef.current,
        measuredHeight: h,
        collapseTriggerHeight: collapseTriggerHeightRef.current,
        collapseMaxHeight: collapseMaxHeightRef.current,
        prevIsLong: false,
      });
      measuredLongLocal = nextLong;
      if (collapseCacheKeyRef.current) {
        rememberRichCollapseState(collapseCacheKeyRef.current, nextLong);
      }
      setIsMeasuredLong((prev) => (prev !== nextLong ? nextLong : prev));
      lastNotifiedHeight = h;
      onContentResizeRef.current?.();
    };

    syncLayoutAndHeight(true);

    const onImgSettled = (ev: Event) => {
      if (ev.currentTarget instanceof HTMLImageElement) {
        const imgEl = ev.currentTarget;
        const src = imgEl.getAttribute('src') || '';
        if (src && imgEl.naturalWidth >= 8 && imgEl.naturalHeight >= 8) {
          rememberRichImageDimensions(src, imgEl.naturalWidth, imgEl.naturalHeight);
        }
        if (adaptDarkColors) {
          const savedLum = parseFloat(imgEl.dataset.mhBgLum || '0.13');
          applyDarkLogoFilterIfNeeded(
            imgEl,
            Number.isFinite(savedLum) ? savedLum : 0.13,
            adaptDarkColors
          );
        }
      }
      const needsRefit = shouldForceRefitOnImageLoad({
        lastFittedAvailWidth,
        contentScrollWidth: Math.ceil(bodyContainer.scrollWidth),
        isZoomed,
        hasReflowRestorers: reflowRestorers.length > 0,
      });
      syncLayoutAndHeight(needsRefit);
    };
    const imgs = Array.from(scrollWrap.querySelectorAll('img'));
    imgs.forEach((img) => {
      if (img.complete) {
        const src = img.getAttribute('src') || '';
        if (src && img.naturalWidth >= 8 && img.naturalHeight >= 8) {
          rememberRichImageDimensions(src, img.naturalWidth, img.naturalHeight);
        }
        if (adaptDarkColors) {
          const savedLum = parseFloat(img.dataset.mhBgLum || '0.13');
          applyDarkLogoFilterIfNeeded(
            img,
            Number.isFinite(savedLum) ? savedLum : 0.13,
            adaptDarkColors
          );
        }
      }
      img.addEventListener('load', onImgSettled);
      img.addEventListener('error', onImgSettled);
    });

    const onWindowResize = () => {
      if (
        isZoomed ||
        reflowRestorers.length > 0 ||
        scrollWrap.scrollWidth > scrollWrap.clientWidth + 3
      ) {
        syncLayoutAndHeight(true);
      }
    };
    const unsubscribeGlobalResize = subscribeGlobalResize(onWindowResize);

    let ro: ResizeObserver | null = null;
    let pendingAfterPaneAnim = false;
    let settleRafId: number | null = null;
    let paneSyncRafId: number | null = null;
    const onPaneSettled = () => {
      if (!pendingAfterPaneAnim) return;
      pendingAfterPaneAnim = false;
      if (settleRafId !== null) cancelAnimationFrame(settleRafId);
      settleRafId = requestAnimationFrame(() => {
        settleRafId = null;
        syncLayoutAndHeight(false);
      });
    };
    const unsubscribeGlobalPaneSettled =
      subscribeGlobalPaneSettled(onPaneSettled);
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (isPaneTransitioning()) {
          // 视口内可见的 1~2 封邮件单帧合并实时轻跟宽，彻底消除右栏动画停稳后延迟一帧突然缩放/重排的二段跳；视口外历史邮件仍延后补测保持零回流开销
          if (isHostNearViewport()) {
            pendingAfterPaneAnim = true;
            if (paneSyncRafId === null) {
              paneSyncRafId = requestAnimationFrame(() => {
                paneSyncRafId = null;
                syncLayoutAndHeight(false);
              });
            }
            return;
          }
          pendingAfterPaneAnim = true;
          return;
        }
        syncLayoutAndHeight(false);
      });
      ro.observe(scrollWrap);
      ro.observe(bodyContainer);
    }

    // 兜底护栏：当极端超宽大表 (<0.56) 开启了内部横向滚动条 (overflow-x: auto) 时，若用户主轴为上下滚动滚轮，透传驱动外层阅读滚动容器，防止 WebKit Scroll Latching 吞掉垂直滑动
    const onWheelForwardVertical = (ev: WheelEvent) => {
      if (scrollWrap.style.overflowX !== 'auto') return;
      if (ev.shiftKey || Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
      if (typeof window === 'undefined' || !window.getComputedStyle) return;

      let parent: HTMLElement | null = host.parentElement;
      while (parent && parent !== document.body) {
        const cs = window.getComputedStyle(parent);
        if (
          (cs.overflowY === 'auto' || cs.overflowY === 'scroll') &&
          parent.scrollHeight > parent.clientHeight + 1
        ) {
          const factor =
            ev.deltaMode === 1
              ? 16
              : ev.deltaMode === 2
              ? parent.clientHeight
              : 1;
          const deltaPx = ev.deltaY * factor;
          const prevTop = parent.scrollTop;
          parent.scrollTop += deltaPx;
          if (parent.scrollTop !== prevTop) {
            ev.preventDefault();
          }
          return;
        }
        parent = parent.parentElement;
      }
    };
    scrollWrap.addEventListener('wheel', onWheelForwardVertical, {
      passive: false,
    });

    return () => {
      scrollWrap.removeEventListener('wheel', onWheelForwardVertical);
      imgs.forEach((img) => {
        img.removeEventListener('load', onImgSettled);
        img.removeEventListener('error', onImgSettled);
      });
      unsubscribeGlobalResize();
      unsubscribeGlobalPaneSettled();
      if (settleRafId !== null) {
        cancelAnimationFrame(settleRafId);
      }
      if (paneSyncRafId !== null) {
        cancelAnimationFrame(paneSyncRafId);
      }
      recheckCollapseRef.current = null;
      ro?.disconnect();
      // 卸载/重建前清空 Shadow DOM：解析文档与事件监听不随组件闭包残留
      if (shadow.childNodes.length > 0) {
        try {
          shadow.replaceChildren();
        } catch {
          // Shadow DOM 已被宿主回收时忽略
        }
      }
    };
  }, [
    html,
    messageId,
    cidMap,
    allowRemoteImagesFlag,
    effectiveRemoteImageMode,
    allowRemoteCss,
    resolvedTheme,
    isOriginalPaper,
    adaptDarkColors,
    bodyReleased,
  ]);

  // 当用户实时调节消息气泡最大高度或切换自动折叠开关时，原位重测折叠状态而不销毁重建 Shadow DOM
  useLayoutEffect(() => {
    recheckCollapseRef.current?.();
  }, [collapseMaxHeight, collapseTriggerHeight, collapsible]);

  const isLongRichBody = collapsible && (forceCollapsible || isMeasuredLong);
  const shouldClamp = isLongRichBody && !expanded;

  // 长邮件展开/收起：用显式 px 高度 + max-height 过渡实现丝滑展开，展开落定后解除 maxHeight 钳制避免后续懒加载图片被裁切
  const stageRef = useRef<HTMLDivElement | null>(null);
  const prevExpandedRef = useRef(expanded);
  const expandSettledRef = useRef(expanded);
  const expandRoRef = useRef<ResizeObserver | null>(null);
  const [prevExpandedState, setPrevExpandedState] = useState(expanded);
  const [animatedMaxHeight, setAnimatedMaxHeight] = useState<number | undefined>(() =>
    isLongRichBody && !expanded ? collapseMaxHeight : undefined
  );

  const justCollapsedRender = prevExpandedState && !expanded;
  if (expanded !== prevExpandedState) {
    setPrevExpandedState(expanded);
  }

  useLayoutEffect(() => {
    const wasExpanded = prevExpandedRef.current;
    prevExpandedRef.current = expanded;
    expandRoRef.current?.disconnect();
    expandRoRef.current = null;

    if (!isLongRichBody) {
      expandSettledRef.current = expanded;
      setAnimatedMaxHeight(undefined);
      return;
    }

    if (!expanded) {
      expandSettledRef.current = false;
      if (wasExpanded) {
        const stageEl = stageRef.current;
        const innerEl = hostRef.current;
        const measuredPx = Math.ceil(
          (animatedMaxHeight !== undefined
            ? stageEl?.getBoundingClientRect().height
            : innerEl?.getBoundingClientRect().height ||
              stageEl?.getBoundingClientRect().height) ||
            stageEl?.scrollHeight ||
            collapseMaxHeight
        );
        const startH = Math.max(collapseMaxHeight, measuredPx);
        const reduced =
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (startH > collapseMaxHeight && !reduced && stageEl) {
          stageEl.style.overflow = 'clip';
          stageEl.style.maxHeight = `${startH}px`;
          void stageEl.offsetHeight;
          setAnimatedMaxHeight(startH);
          const raf = requestAnimationFrame(() => {
            setAnimatedMaxHeight(collapseMaxHeight);
          });
          return () => cancelAnimationFrame(raf);
        }
      }
      setAnimatedMaxHeight(collapseMaxHeight);
      return;
    }

    if (!wasExpanded) {
      expandSettledRef.current = false;
      const stageEl = stageRef.current;
      if (stageEl) {
        stageEl.style.overflow = 'clip';
        stageEl.style.maxHeight = `${collapseMaxHeight}px`;
        void stageEl.offsetHeight;
      }
      setAnimatedMaxHeight(collapseMaxHeight);

      const settleExpanded = () => {
        if (expandSettledRef.current) return;
        expandSettledRef.current = true;
        expandRoRef.current?.disconnect();
        expandRoRef.current = null;
        setAnimatedMaxHeight(undefined);
      };

      const raf = requestAnimationFrame(() => {
        if (expandSettledRef.current) return;
        const measure = () => {
          if (expandSettledRef.current) return;
          const target = stageRef.current;
          if (!target) return;
          setAnimatedMaxHeight(Math.max(collapseMaxHeight, target.scrollHeight));
        };
        measure();
        if (typeof ResizeObserver !== 'undefined' && hostRef.current) {
          const ro = new ResizeObserver(measure);
          ro.observe(hostRef.current);
          expandRoRef.current = ro;
        }
      });
      const fallbackTimer = window.setTimeout(settleExpanded, 480);

      return () => {
        cancelAnimationFrame(raf);
        window.clearTimeout(fallbackTimer);
        expandRoRef.current?.disconnect();
        expandRoRef.current = null;
      };
    }

    if (expandSettledRef.current) {
      setAnimatedMaxHeight(undefined);
    }
  }, [expanded, isLongRichBody, collapseMaxHeight, collapseCacheKey]);

  const handleStageTransitionEnd = (e: React.TransitionEvent<HTMLDivElement>) => {
    if (e.target !== stageRef.current || e.propertyName !== 'max-height') {
      return;
    }
    if (expanded) {
      expandSettledRef.current = true;
      expandRoRef.current?.disconnect();
      expandRoRef.current = null;
      setAnimatedMaxHeight(undefined);
    }
  };

  const cachedRenderedHeight = bodyReleased
    ? getCachedRichRenderedHeight(collapseCacheKey)
    : undefined;
  const releasedMinHeightPx = bodyReleased
    ? releasedHeightRef.current > 0
      ? releasedHeightRef.current
      : cachedRenderedHeight !== undefined && cachedRenderedHeight > 0
        ? cachedRenderedHeight
        : collapsible
          ? Math.min(collapseMaxHeight, 160)
          : 140
    : 0;
  const appliedMaxHeight = !isLongRichBody
    ? undefined
    : !expanded
      ? justCollapsedRender
        ? animatedMaxHeight
        : (animatedMaxHeight ?? collapseMaxHeight)
      : animatedMaxHeight;

  return (
    <div className="relative w-full min-w-0">
      <div
        ref={stageRef}
        onTransitionEnd={handleStageTransitionEnd}
        style={
          isLongRichBody && appliedMaxHeight !== undefined
            ? { maxHeight: `${appliedMaxHeight}px`, overflow: 'clip' }
            : undefined
        }
        className={`tg-body-expand-stage${shouldClamp ? ' tg-fade-mask pb-5' : ''}`}
      >
        <div
          ref={hostRef}
          data-privacy="rich"
          data-body-released={bodyReleased ? '1' : undefined}
          style={
            bodyReleased && releasedMinHeightPx > 0
              ? { minHeight: releasedMinHeightPx + 'px' }
              : undefined
          }
          className="w-full min-w-0"
        />
      </div>

      {isLongRichBody &&
        onToggleExpand &&
        (!expanded ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0.5 flex items-center justify-center">
            <button
              type="button"
              data-allhub-bubble-expand-btn="collapsed"
              onClick={() => onToggleExpandRef.current?.()}
              aria-expanded={false}
              title={loadingFullContent && loadingLabel ? loadingLabel : expandLabel}
              aria-label={loadingFullContent && loadingLabel ? loadingLabel : expandLabel}
              className="pointer-events-auto w-7 h-7 rounded-full bg-white/95 hover:bg-white dark:bg-[#323236]/95 dark:hover:bg-[#3c3c42] border border-black/[0.09] dark:border-white/[0.14] text-[#48484a] hover:text-[#1d1d1f] dark:text-tg-text shadow-[0_1px_4px_rgba(15,23,42,0.10)] dark:shadow-[0_2px_8px_rgba(0,0,0,0.40)] flex items-center justify-center transition-all hover:scale-[1.04] cursor-pointer select-none"
            >
              {loadingFullContent ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-tg-accent dark:text-tg-accent-soft" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 stroke-[2.2]" />
              )}
            </button>
          </div>
        ) : (
          <div className="mt-2 flex items-center justify-center">
            <button
              type="button"
              data-allhub-bubble-expand-btn="expanded"
              onClick={() => onToggleExpandRef.current?.()}
              aria-expanded={true}
              title={collapseLabel}
              aria-label={collapseLabel}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/90 hover:bg-white dark:bg-[#323236]/90 dark:hover:bg-[#3c3c42] border border-black/[0.08] dark:border-white/[0.13] text-[11px] font-medium text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white shadow-2xs transition-colors cursor-pointer select-none"
            >
              <ChevronUp className="w-3 h-3 stroke-[2.2]" />
              <span>{collapseLabel.replace(/\s*[▴▾▲▼]\s*$/u, '')}</span>
            </button>
          </div>
        ))}
    </div>
  );
};

function areRichMailAttachmentsEqual(prev?: Attachment[], next?: Attachment[]): boolean {
  if (prev === next) return true;
  const prevLen = prev?.length ?? 0;
  const nextLen = next?.length ?? 0;
  if (prevLen !== nextLen) return false;
  if (prevLen === 0) return true;
  for (let i = 0; i < prevLen; i += 1) {
    const a = prev![i];
    const b = next![i];
    if (a === b) continue;
    if (!a || !b) return false;
    if (a.id !== b.id || a.content_id !== b.content_id) return false;
  }
  return true;
}

export function areRichMailBodyPropsEqual(
  prev: NativeRichMailBodyProps,
  next: NativeRichMailBodyProps
): boolean {
  return (
    prev.messageId === next.messageId &&
    prev.html === next.html &&
    prev.variant === next.variant &&
    areRichMailAttachmentsEqual(prev.attachments, next.attachments) &&
    prev.resolvedTheme === next.resolvedTheme &&
    prev.allowRemoteImages === next.allowRemoteImages &&
    prev.remoteImageMode === next.remoteImageMode &&
    prev.collapsible === next.collapsible &&
    prev.expanded === next.expanded &&
    prev.forceCollapsible === next.forceCollapsible &&
    prev.loadingFullContent === next.loadingFullContent &&
    prev.collapseMaxHeight === next.collapseMaxHeight &&
    prev.collapseTriggerHeight === next.collapseTriggerHeight &&
    prev.expandLabel === next.expandLabel &&
    prev.collapseLabel === next.collapseLabel &&
    prev.loadingLabel === next.loadingLabel &&
    prev.prioritizeImages === next.prioritizeImages
  );
}

export const NativeRichMailBody = React.memo(
  NativeRichMailBodyInner,
  areRichMailBodyPropsEqual
);
