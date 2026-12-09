export type AttachmentPreviewKind = 'image' | 'video' | 'pdf';

/**
 * 单张内联直显图片体积安全上限（15 MB），避免极端巨型未压缩位图拖慢列表滚动与带宽。
 * 超过此体积的图片仍保留文件卡片并支持点击弹窗预览或下载。
 */
export const MAX_INLINE_IMAGE_PREVIEW_BYTES = 15 * 1024 * 1024;

/**
 * 单个内联直显视频缩略图体积安全上限（25 MB），避免极端超大视频在消息流中自动探测元数据时拖慢带宽。
 * 超过此体积的视频仍保留文件卡片并支持点击弹窗播放或下载。
 */
export const MAX_INLINE_VIDEO_PREVIEW_BYTES = 25 * 1024 * 1024;

export interface AttachmentPreviewMeta {
  filename?: string | null;
  content_type?: string | null;
  size?: number | null;
}

const SAFE_IMAGE_MIME_RE =
  /^image\/(png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)$/i;

const SAFE_IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i;

const SAFE_VIDEO_MIME_RE = /^video\/(mp4|webm|quicktime|ogg|x-m4v)$/i;

const SAFE_VIDEO_EXT_RE = /\.(mp4|m4v|webm|mov|ogv)$/i;

/**
 * 判断附件是否支持内置安全预览（光栅图片、浏览器原生常见视频或 PDF）。
 * 当邮件客户端将 Content-Type 设为 application/octet-stream 或留空时，按已知安全后缀回退，严格排除 SVG/HTML。
 */
export function getAttachmentPreviewKind(
  att: AttachmentPreviewMeta
): AttachmentPreviewKind | null {
  const ct = (att.content_type || '').trim().toLowerCase();
  const baseCt = ct.split(';')[0].trim();

  if (baseCt === 'application/pdf') {
    return 'pdf';
  }

  if (SAFE_IMAGE_MIME_RE.test(baseCt)) {
    return 'image';
  }

  if (SAFE_VIDEO_MIME_RE.test(baseCt)) {
    return 'video';
  }

  if (
    baseCt === '' ||
    baseCt === 'application/octet-stream' ||
    baseCt === 'binary/octet-stream'
  ) {
    const fname = (att.filename || '').trim();
    if (/\.pdf$/i.test(fname)) {
      return 'pdf';
    }
    if (SAFE_IMAGE_EXT_RE.test(fname)) {
      return 'image';
    }
    if (SAFE_VIDEO_EXT_RE.test(fname)) {
      return 'video';
    }
  }

  return null;
}

/**
 * 判断附件是否应在消息卡片/气泡中直接内联显示图片缩略图：
 * - 仅限安全光栅图片（PNG/JPG/GIF/WebP/BMP/AVIF/ICO）；
 * - PDF 等文档类型不在消息流内直接嵌 iframe 展开，保持紧凑文件卡片并支持点击弹窗预览。
 */
export function shouldInlineDisplayAttachment(
  att: AttachmentPreviewMeta
): boolean {
  if (getAttachmentPreviewKind(att) !== 'image') {
    return false;
  }
  const size = typeof att.size === 'number' ? att.size : 0;
  return size <= 0 || size <= MAX_INLINE_IMAGE_PREVIEW_BYTES;
}

/**
 * 判断附件是否应在消息卡片/气泡/待发附件条中直接内联显示视频封面缩略图：
 * - 仅限浏览器原生高兼容视频格式（MP4/M4V/WebM/MOV/OGV）；
 * - 仅当明确已知正数体积且不超过 25 MB 时允许自动内联探测首帧；
 * - 未知大小（`size <= 0` 或缺失）与超过 25 MB 的超大视频统一回退为紧凑文件卡片，待用户主动点击加载或下载。
 */
export function shouldInlineVideoAttachment(
  att: AttachmentPreviewMeta
): boolean {
  if (getAttachmentPreviewKind(att) !== 'video') {
    return false;
  }
  const size = typeof att.size === 'number' ? att.size : 0;
  return size > 0 && size <= MAX_INLINE_VIDEO_PREVIEW_BYTES;
}

/**
 * 判断附件是否可内联展示视觉媒体缩略图（图片或视频）。
 */
export function shouldInlineMediaAttachment(
  att: AttachmentPreviewMeta
): boolean {
  return shouldInlineDisplayAttachment(att) || shouldInlineVideoAttachment(att);
}

/**
 * 为 `<video preload="metadata">` 附加 `#t=0.001` 媒体片段锚点，
 * 促使 Safari / macOS WKWebView 与 Chromium 主动解码并绘制首帧画面而非空白黑框。
 * 协议白名单：仅放行同源相对路径（单 `/` 开头且非 `//` / `/\`）或 `blob:` 本地对象 URL，
 * 其余非法或外部协议一律返回空字符串以触发调用方降级。
 */
export function buildVideoPosterSrc(url: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) {
    return '';
  }
  const isSameOriginRelative =
    trimmed.startsWith('/') &&
    !trimmed.startsWith('//') &&
    !trimmed.startsWith('/\\');
  const isBlobUrl = /^blob:\S+/i.test(trimmed);
  if (!isSameOriginRelative && !isBlobUrl) {
    return '';
  }
  if (trimmed.includes('#')) {
    return trimmed;
  }
  return `${trimmed}#t=0.001`;
}

/**
 * 将视频时长（秒）格式化为紧凑时钟字符串（如 `0:08`、`2:15`、`1:04:09`）。
 */
export function formatMediaDuration(seconds?: number | null): string {
  if (
    typeof seconds !== 'number' ||
    !Number.isFinite(seconds) ||
    seconds <= 0
  ) {
    return '';
  }
  const totalSec = Math.max(1, Math.round(seconds));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const secStr = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${secStr}`;
  }
  return `${mins}:${secStr}`;
}

/**
 * 将附件列表拆分为：
 * - `inlineImages`：可直显的光栅图片
 * - `inlineVideos`：可直显首帧缩略图的视频
 * - `inlineMedia`：按原附件顺序保序排列的图片 + 视频混合列表
 * - `fileAttachments`：紧凑文件卡片（含 PDF、文档、压缩包、超大媒体及解码失败降级项）
 */
export function partitionMessageAttachments<
  T extends AttachmentPreviewMeta & { id: number },
>(
  attachments: readonly T[],
  failedMediaIds?: Readonly<Record<number, boolean>>
): {
  inlineImages: T[];
  inlineVideos: T[];
  inlineMedia: T[];
  fileAttachments: T[];
} {
  const inlineImages: T[] = [];
  const inlineVideos: T[] = [];
  const inlineMedia: T[] = [];
  const fileAttachments: T[] = [];

  for (const att of attachments) {
    if (!failedMediaIds?.[att.id] && shouldInlineDisplayAttachment(att)) {
      inlineImages.push(att);
      inlineMedia.push(att);
    } else if (!failedMediaIds?.[att.id] && shouldInlineVideoAttachment(att)) {
      inlineVideos.push(att);
      inlineMedia.push(att);
    } else {
      fileAttachments.push(att);
    }
  }

  return { inlineImages, inlineVideos, inlineMedia, fileAttachments };
}

export interface PreviewGalleryState<T extends AttachmentPreviewMeta & { id: number }> {
  items: T[];
  activeIndex: number;
}

/**
 * 从附件列表中筛选支持灯箱预览的条目并定位当前选中项，供多图/多附件左右切换使用。
 */
export function resolvePreviewGallery<
  T extends AttachmentPreviewMeta & { id: number },
>(
  attachments: readonly T[] | undefined | null,
  activeAttachment: T
): PreviewGalleryState<T> {
  const previewable = (attachments || []).filter(
    (item) => getAttachmentPreviewKind(item) !== null
  );
  if (previewable.length === 0) {
    return { items: [activeAttachment], activeIndex: 0 };
  }
  const idx = previewable.findIndex((item) => item.id === activeAttachment.id);
  if (idx >= 0) {
    return { items: previewable, activeIndex: idx };
  }
  return { items: [activeAttachment, ...previewable], activeIndex: 0 };
}

/**
 * 在预览画廊中按步长（-1 / +1）循环切换索引。
 */
export function stepPreviewGalleryIndex(
  currentIndex: number,
  total: number,
  delta: -1 | 1
): number {
  if (total <= 1) return 0;
  const normalized = ((currentIndex % total) + total) % total;
  return (normalized + delta + total) % total;
}
