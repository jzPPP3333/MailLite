import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Attachment } from '../api/client';
import { installHostLinkInterceptor } from '../platform/bridge';
import type { ResolvedTheme } from '../theme';
import {
  adaptCssDeclarationsForDark,
  isOwnInlineAttachmentUrl,
  parseSimpleCssColor,
  remapColorForDark,
  sanitizeCssValueUrls,
  sanitizeMailStyleSheet,
  sanitizeSrcset,
  stripCssAtImports,
} from './mailCssSanitizer';

export {
  sanitizeSrcset,
  stripCssAtImports,
  sanitizeCssValueUrls,
  sanitizeMailStyleSheet,
};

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

  if (
    /^data:image\/(?:png|jpe?g|gif|webp|bmp|x-icon|vnd\.microsoft\.icon);/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')) {
    const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    return allowRemoteImages ? normalized : BLANK_PIXEL_URI;
  }

  return '';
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

// 同帧计算样式对比度兜底护栏：杜绝复杂渐变/局部亮暗卡片或继承异常导致的“黑底黑字”与“白底白字”（自动跳过隐藏的 Preheader 摘要节点）
function enforceComputedContrastGuard(
  rootEl: HTMLElement,
  baseBgLum: number,
  adaptDarkColors: boolean
): void {
  if (typeof window === 'undefined' || !window.getComputedStyle) return;
  let visited = 0;
  const MAX_VISITED = 800;

  const walk = (el: HTMLElement, inheritedBgLum: number) => {
    if (visited >= MAX_VISITED) return;
    visited++;

    const cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const opacity = parseFloat(cs.opacity);
    if (Number.isFinite(opacity) && opacity < 0.2) return;
    const fontSize = parseFloat(cs.fontSize);
    const maxH = parseFloat(cs.maxHeight);
    if (
      (Number.isFinite(fontSize) && fontSize <= 3) ||
      (Number.isFinite(maxH) && maxH === 0 && cs.overflow === 'hidden')
    ) {
      return;
    }

    let currentBgLum = inheritedBgLum;
    const bgParsed = parseSimpleCssColor(cs.backgroundColor);
    if (bgParsed && bgParsed[3] > 0.05) {
      const [r, g, b, a] = bgParsed;
      const lum = computeLuminance(r, g, b);
      currentBgLum = lum * a + inheritedBgLum * (1 - a);
    }

    const bgImg = cs.backgroundImage;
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

    if (hasDirectReadableText(el)) {
      const fgParsed = parseSimpleCssColor(cs.color);
      if (fgParsed && fgParsed[3] >= 0.25) {
        const fgLum = computeLuminance(fgParsed[0], fgParsed[1], fgParsed[2]);
        if (currentBgLum <= 0.24 && fgLum <= 0.26) {
          el.style.setProperty('color', '#f2f2f7', 'important');
        } else if (adaptDarkColors && currentBgLum >= 0.68 && fgLum >= 0.65) {
          el.style.setProperty('color', '#1d1d1f', 'important');
        }
      }
    }

    const children = el.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child instanceof HTMLElement) {
        walk(child, currentBgLum);
      }
    }
  };

  walk(rootEl, baseBgLum);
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
        map.set(
          att.content_id.replace(/^[<\s]+|[>\s]+$/g, '').toLowerCase(),
          att.id
        );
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

        if (
          (targetTag === 'img' || targetTag === 'source') &&
          name === 'srcset'
        ) {
          const safeSet = sanitizeSrcset(val, allowRemoteImages);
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
        color-scheme: ${adaptDarkColors ? 'dark' : 'light'};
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
        box-sizing: border-box;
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
      allowRemoteImages,
      adaptDarkColors
    );
    const bodyZeroSpacing = applyRootElementAttrs(
      parsedDoc.body,
      bodyContainer,
      messageId,
      allowRemoteImages,
      adaptDarkColors
    );

    if (parsedDoc.body) {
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

      // 同帧对比度兜底护栏：确保亮/暗气泡与原信纸张下均不会出现黑底黑字或白底白字
      const hostBaseLum = adaptDarkColors ? 0.16 : 0.96;
      enforceComputedContrastGuard(scrollWrap, hostBaseLum, adaptDarkColors);
    }

    measureTargetRef.current = scrollWrap;

    let lastFittedAvailWidth = -1;
    let isZoomed = false;
    let fittingInProgress = false;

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
        if (forceRefit && isZoomed) {
          bodyContainer.style.removeProperty('zoom');
          bodyContainer.style.removeProperty('width');
          bodyContainer.style.removeProperty('max-width');
          isZoomed = false;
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

        if (isZoomed) {
          bodyContainer.style.removeProperty('zoom');
          bodyContainer.style.removeProperty('width');
          bodyContainer.style.removeProperty('max-width');
          isZoomed = false;
        }

        const naturalWidth = Math.ceil(bodyContainer.scrollWidth);
        if (naturalWidth > availWidth + 3) {
          const ratio = availWidth / naturalWidth;
          // 标准 580~760px 定宽桌面邮件在气泡或窄分屏中等比微缩贴合，彻底消除右侧裁切与内部横向滚动条；极端超宽大表 (<0.56) 保留横向滚动
          if (ratio >= 0.56) {
            bodyContainer.style.width = `${naturalWidth}px`;
            bodyContainer.style.maxWidth = 'none';
            bodyContainer.style.setProperty('zoom', ratio.toFixed(4));
            scrollWrap.style.overflowX = 'hidden';
            isZoomed = true;
            return;
          }
        }
        scrollWrap.style.overflowX = 'auto';
      } finally {
        fittingInProgress = false;
      }
    };

    const syncLayoutAndHeight = (forceRefit = false) => {
      fitToAvailableWidth(forceRefit);
      if (!collapsible) return;
      const h =
        scrollWrap.scrollHeight ||
        scrollWrap.getBoundingClientRect().height ||
        0;
      setContentHeight((prev) => {
        if (Math.abs(prev - h) >= 2) {
          onContentResizeRef.current?.();
          return h;
        }
        return prev;
      });
    };

    syncLayoutAndHeight(true);

    const onImgSettled = () => syncLayoutAndHeight(true);
    const imgs = Array.from(scrollWrap.querySelectorAll('img'));
    imgs.forEach((img) => {
      img.addEventListener('load', onImgSettled);
      img.addEventListener('error', onImgSettled);
    });

    const onWindowResize = () => {
      if (isZoomed || scrollWrap.scrollWidth > scrollWrap.clientWidth + 3) {
        syncLayoutAndHeight(true);
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onWindowResize);
    }

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => syncLayoutAndHeight(false));
      ro.observe(scrollWrap);
      ro.observe(bodyContainer);
    }

    return () => {
      imgs.forEach((img) => {
        img.removeEventListener('load', onImgSettled);
        img.removeEventListener('error', onImgSettled);
      });
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onWindowResize);
      }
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
