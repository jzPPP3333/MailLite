/**
 * 富文本邮件首帧稳定性与防跳动缓存工具：
 * - 缓存已解码图片的真实自然尺寸，二次进入或切回会话时首帧直接锁定 aspect-ratio / 比例宽高，消除图片从 0px 撑开把折叠框内正文向下推飞的跳动；
 * - 缓存单封邮件的折叠态判定结果，切回已读折叠邮件时首帧直接以折叠态渲染，消除先全展开再截断的双阶段闪跳；
 * - 区分首屏关键图片（eager + sync）与深处长尾图片（lazy + async），避免 WKWebView 对已缓存首屏大图延迟 2~5 帧解码；
 * - 仅在图片加载确实造成水平溢出时才触发全量 forceRefit，杜绝页脚小图标加载导致整封邮件反复拆装 zoom/reflow。
 */

export interface CachedImageDimensions {
  width: number;
  height: number;
}

const MAX_IMAGE_DIM_CACHE_ENTRIES = 600;
const MAX_COLLAPSE_STATE_CACHE_ENTRIES = 300;
const MAX_RENDERED_HEIGHT_CACHE_ENTRIES = 400;
export const RICH_EAGER_IMAGE_COUNT = 6;

const imageDimensionsCache = new Map<string, CachedImageDimensions>();
const collapseStateCache = new Map<string, boolean>();
const renderedHeightCache = new Map<string, number>();

function normalizeCacheKey(raw: string): string {
  return raw.trim();
}

export function rememberRichImageDimensions(
  src: string,
  naturalWidth: number,
  naturalHeight: number
): void {
  const key = normalizeCacheKey(src);
  if (!key || key.startsWith('data:image/gif;base64,R0lGODlhAQAB')) return;
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth < 8 ||
    naturalHeight < 8
  ) {
    return;
  }
  const w = Math.round(naturalWidth);
  const h = Math.round(naturalHeight);
  if (imageDimensionsCache.has(key)) {
    imageDimensionsCache.delete(key);
  } else if (imageDimensionsCache.size >= MAX_IMAGE_DIM_CACHE_ENTRIES) {
    const oldest = imageDimensionsCache.keys().next().value;
    if (oldest !== undefined) {
      imageDimensionsCache.delete(oldest);
    }
  }
  imageDimensionsCache.set(key, { width: w, height: h });
}

export function getCachedRichImageDimensions(
  src: string
): CachedImageDimensions | null {
  const key = normalizeCacheKey(src);
  if (!key) return null;
  const hit = imageDimensionsCache.get(key);
  if (!hit) return null;
  imageDimensionsCache.delete(key);
  imageDimensionsCache.set(key, hit);
  return hit;
}

export function buildRichCollapseCacheKey(params: {
  messageId: number;
  variant: 'rich' | 'original';
  resolvedTheme: string;
  allowRemoteImages: boolean;
  htmlLength: number;
  collapseMaxHeight?: number;
}): string {
  if (!Number.isFinite(params.messageId) || params.messageId <= 0) {
    return '';
  }
  const base = `${params.messageId}|${params.variant}|${params.resolvedTheme}|${
    params.allowRemoteImages ? '1' : '0'
  }|${Math.max(0, Math.floor(params.htmlLength))}`;
  if (
    params.collapseMaxHeight !== undefined &&
    Number.isFinite(params.collapseMaxHeight) &&
    params.collapseMaxHeight > 0
  ) {
    return `${base}|h${Math.round(params.collapseMaxHeight)}`;
  }
  return base;
}

export function rememberRichCollapseState(key: string, isLong: boolean): void {
  const clean = normalizeCacheKey(key);
  if (!clean) return;
  if (collapseStateCache.has(clean)) {
    collapseStateCache.delete(clean);
  } else if (collapseStateCache.size >= MAX_COLLAPSE_STATE_CACHE_ENTRIES) {
    const oldest = collapseStateCache.keys().next().value;
    if (oldest !== undefined) {
      collapseStateCache.delete(oldest);
    }
  }
  collapseStateCache.set(clean, isLong);
}

export function getCachedRichCollapseState(key: string): boolean | undefined {
  const clean = normalizeCacheKey(key);
  if (!clean) return undefined;
  const hit = collapseStateCache.get(clean);
  if (hit === undefined) return undefined;
  collapseStateCache.delete(clean);
  collapseStateCache.set(clean, hit);
  return hit;
}

export function rememberRichRenderedHeight(key: string, heightPx: number): void {
  const clean = normalizeCacheKey(key);
  if (!clean || !Number.isFinite(heightPx) || heightPx <= 16) return;
  const rounded = Math.round(heightPx);
  if (renderedHeightCache.has(clean)) {
    renderedHeightCache.delete(clean);
  } else if (renderedHeightCache.size >= MAX_RENDERED_HEIGHT_CACHE_ENTRIES) {
    const oldest = renderedHeightCache.keys().next().value;
    if (oldest !== undefined) {
      renderedHeightCache.delete(oldest);
    }
  }
  renderedHeightCache.set(clean, rounded);
}

export function getCachedRichRenderedHeight(key: string): number | undefined {
  const clean = normalizeCacheKey(key);
  if (!clean) return undefined;
  const hit = renderedHeightCache.get(clean);
  if (hit === undefined) return undefined;
  renderedHeightCache.delete(clean);
  renderedHeightCache.set(clean, hit);
  return hit;
}

export function clearRichMailStabilityCachesForTest(): void {
  imageDimensionsCache.clear();
  collapseStateCache.clear();
  renderedHeightCache.clear();
}

function parsePositivePixelAttr(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith('%')) return null;
  const match = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(trimmed);
  if (!match) return null;
  const val = parseFloat(match[1]);
  return Number.isFinite(val) && val > 0 ? Math.round(val) : null;
}

export interface ImageReservationResult {
  aspectRatio: string | null;
  fallbackWidth: number | null;
  fallbackHeight: number | null;
}

/**
 * 计算图片在解码完成前的首帧占位尺寸与纵横比：
 * - 已有完整 HTML width + height：直接保留原始尺寸并补充 aspect-ratio；
 * - 仅有 HTML width（缺 height，营销邮件最常见）：按已缓存真实比例换算对应 height，绝不因 2x Retina 像素拉伸变形；
 * - 仅有 HTML height（缺 width）：按已缓存真实比例换算对应 width；
 * - 二者皆缺且命中缓存：按缓存自然宽高占位，避免折叠框内容随图片加载突跳。
 */
export function resolveImageReservationAttrs(params: {
  htmlWidth?: string | null;
  htmlHeight?: string | null;
  cached?: CachedImageDimensions | null;
}): ImageReservationResult {
  const attrW = parsePositivePixelAttr(params.htmlWidth);
  const attrH = parsePositivePixelAttr(params.htmlHeight);
  const cached = params.cached || null;

  if (attrW && attrH) {
    return {
      aspectRatio: `${attrW} / ${attrH}`,
      fallbackWidth: null,
      fallbackHeight: null,
    };
  }

  if (cached && cached.width >= 8 && cached.height >= 8) {
    const ratio = `${cached.width} / ${cached.height}`;
    if (attrW && !attrH) {
      return {
        aspectRatio: ratio,
        fallbackWidth: null,
        fallbackHeight: Math.max(1, Math.round((attrW * cached.height) / cached.width)),
      };
    }
    if (!attrW && attrH) {
      return {
        aspectRatio: ratio,
        fallbackWidth: Math.max(1, Math.round((attrH * cached.width) / cached.height)),
        fallbackHeight: null,
      };
    }
    return {
      aspectRatio: ratio,
      fallbackWidth: cached.width,
      fallbackHeight: cached.height,
    };
  }

  return {
    aspectRatio: null,
    fallbackWidth: null,
    fallbackHeight: null,
  };
}

export function shouldUseEagerImageLoad(
  imageIndex: number,
  hasCachedDimensions: boolean,
  prioritizeEager = true
): boolean {
  if (!prioritizeEager) return false;
  return hasCachedDimensions || imageIndex < RICH_EAGER_IMAGE_COUNT;
}

export function shouldForceRefitOnImageLoad(params: {
  lastFittedAvailWidth: number;
  contentScrollWidth: number;
  isZoomed: boolean;
  hasReflowRestorers: boolean;
}): boolean {
  if (params.lastFittedAvailWidth <= 0) return true;
  if (params.contentScrollWidth > params.lastFittedAvailWidth + 3) {
    return true;
  }
  if (params.isZoomed || params.hasReflowRestorers) {
    return false;
  }
  return false;
}
