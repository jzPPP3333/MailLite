export type AttachmentPreviewKind = 'image' | 'pdf';

/**
 * 单张内联直显图片体积安全上限（15 MB），避免极端巨型未压缩位图拖慢列表滚动与带宽。
 * 超过此体积的图片仍保留文件卡片并支持点击弹窗预览或下载。
 */
export const MAX_INLINE_IMAGE_PREVIEW_BYTES = 15 * 1024 * 1024;

export interface AttachmentPreviewMeta {
  filename?: string | null;
  content_type?: string | null;
  size?: number | null;
}

const SAFE_IMAGE_MIME_RE =
  /^image\/(png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)$/i;

const SAFE_IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i;

/**
 * 判断附件是否支持内置安全预览（光栅图片或 PDF）。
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
  }

  return null;
}

/**
 * 判断附件是否应在消息卡片/气泡中直接内联显示缩略图：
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
 * 将附件列表拆分为「内联直显图片」与「紧凑文件卡片（含 PDF、文档、压缩包及失败降级图片）」。
 */
export function partitionMessageAttachments<
  T extends AttachmentPreviewMeta & { id: number },
>(
  attachments: readonly T[],
  failedImageIds?: Readonly<Record<number, boolean>>
): { inlineImages: T[]; fileAttachments: T[] } {
  const inlineImages: T[] = [];
  const fileAttachments: T[] = [];

  for (const att of attachments) {
    if (!failedImageIds?.[att.id] && shouldInlineDisplayAttachment(att)) {
      inlineImages.push(att);
    } else {
      fileAttachments.push(att);
    }
  }

  return { inlineImages, fileAttachments };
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
