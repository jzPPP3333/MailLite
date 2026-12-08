import {
  partitionMessageAttachments,
  shouldInlineDisplayAttachment,
  type AttachmentPreviewMeta,
} from './attachmentPreview.ts';

export interface QuotedMessagePreviewInput<
  T extends AttachmentPreviewMeta & { id: number },
> {
  direction?: string | null;
  from_name?: string | null;
  from_address?: string | null;
  account_name?: string | null;
  account_email?: string | null;
  subject?: string | null;
  snippet?: string | null;
  text_body?: string | null;
  attachments?: readonly T[] | null;
}

export interface QuotedMessagePreview<
  T extends AttachmentPreviewMeta & { id: number },
> {
  senderLabel: string;
  summaryText: string;
  inlineImages: T[];
  extraImageCount: number;
}

/**
 * 提取引用回复预览条所需的紧凑摘要与内联图片附件列表（复刻微信引用条「小小高度也能看清」）：
 * - 优先展示正文摘要/snippet，无正文时回退主题；
 * - 按统一安全光栅图规则过滤可直显缩略图的附件，避免 SVG/大文件误当图片渲染。
 */
export function extractQuotedMessagePreview<
  T extends AttachmentPreviewMeta & { id: number },
>(
  msg: QuotedMessagePreviewInput<T>,
  failedImageIds?: Readonly<Record<number, boolean>>
): QuotedMessagePreview<T> {
  const isOutbound = msg.direction === 'outbound';
  const senderLabel = isOutbound
    ? (msg.account_name || msg.account_email || '').trim()
    : (msg.from_name || msg.from_address || '').trim();

  const collapseWhitespace = (raw?: string | null): string =>
    (raw || '').replace(/\s+/g, ' ').trim();

  const rawBody =
    collapseWhitespace(msg.snippet) ||
    collapseWhitespace(msg.text_body) ||
    collapseWhitespace(msg.subject);
  const summaryText =
    rawBody.length > 120 ? `${rawBody.slice(0, 120).trimEnd()}…` : rawBody;

  const { inlineImages } = partitionMessageAttachments(
    msg.attachments || [],
    failedImageIds
  );

  return {
    senderLabel,
    summaryText,
    inlineImages,
    extraImageCount: Math.max(0, inlineImages.length - 1),
  };
}

export interface ComposeImageAttachmentItem {
  file: File;
  originalIndex: number;
  /** 从 1 开始的图片顺序编号，方便用户在正文中直接对应“如图1 / 如图2” */
  imageOrder: number;
}

export interface ComposeFileAttachmentItem {
  file: File;
  originalIndex: number;
}

/**
 * 从剪贴板 DataTransfer 提取图片文件（自动按时间戳生成易辨识文件名）。
 * 供写信弹窗与 TeleMail 快捷回复栏共享，保持两处粘贴体验完全一致。
 */
export function extractClipboardImageFiles(
  clipboardData: DataTransfer | null
): File[] {
  if (!clipboardData || !clipboardData.items) return [];
  const extracted: File[] = [];
  const now = new Date();
  const stamp = `${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes()
  ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

  for (let i = 0; i < clipboardData.items.length; i++) {
    const item = clipboardData.items[i];
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const blob = item.getAsFile();
      if (!blob) continue;
      const subType = (blob.type.split('/')[1] || 'png')
        .toLowerCase()
        .replace('jpeg', 'jpg')
        .replace(/[^a-z0-9]/g, '');
      const ext = subType || 'png';
      const suffix = extracted.length > 0 ? `-${extracted.length + 1}` : '';
      const filename = `screenshot-${stamp}${suffix}.${ext}`;
      extracted.push(
        new File([blob], filename, {
          type: blob.type || 'image/png',
          lastModified: Date.now(),
        })
      );
    }
  }
  return extracted;
}

/**
 * 将待发送的 File[] 拆分为「可直显缩略图的图片附件」与「普通文件附件（含 PDF、文档、超大图片或解码失败降级图片）」。
 * 保留原始列表下标 originalIndex，确保移除操作与发件附件顺序严格一致。
 */
export function partitionOutgoingFiles(
  files: readonly File[],
  failedFiles?: ReadonlySet<File>
): {
  imageItems: ComposeImageAttachmentItem[];
  fileItems: ComposeFileAttachmentItem[];
} {
  const imageItems: ComposeImageAttachmentItem[] = [];
  const fileItems: ComposeFileAttachmentItem[] = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const isFailed = Boolean(failedFiles?.has(file));
    const canInlineImage =
      !isFailed &&
      shouldInlineDisplayAttachment({
        filename: file.name,
        content_type: file.type,
        size: file.size,
      });

    if (canInlineImage) {
      imageItems.push({
        file,
        originalIndex: i,
        imageOrder: imageItems.length + 1,
      });
    } else {
      fileItems.push({
        file,
        originalIndex: i,
      });
    }
  }

  return { imageItems, fileItems };
}

export interface ObjectUrlAdapter {
  createObjectURL(obj: Blob): string;
  revokeObjectURL(url: string): void;
}

export interface FileObjectUrlPool {
  /** 增量同步当前文件列表对应的 Object URL：复用未变文件避免闪烁，释放已移除文件防内存泄漏 */
  sync(files: readonly File[]): Map<File, string>;
  /** 释放池内全部 Object URL（用于组件卸载清理） */
  dispose(): void;
}

/**
 * 管理待发本地图片 File 对象的 Object URL 生命周期：
 * - 同一 File 对象在增删其它附件时保持同一 URL 引用，图片零闪烁；
 * - 文件被移除或组件卸载时精准调用 revokeObjectURL，杜绝内存泄漏。
 */
export function createFileObjectUrlPool(
  adapter?: ObjectUrlAdapter
): FileObjectUrlPool {
  const urlMap = new Map<File, string>();

  const resolveAdapter = (): ObjectUrlAdapter | null => {
    if (adapter) return adapter;
    if (
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function' &&
      typeof URL.revokeObjectURL === 'function'
    ) {
      return URL;
    }
    return null;
  };

  return {
    sync(files: readonly File[]): Map<File, string> {
      const ops = resolveAdapter();
      if (!ops) {
        urlMap.clear();
        return new Map<File, string>();
      }

      const activeSet = new Set<File>(files);

      for (const [file, url] of urlMap.entries()) {
        if (!activeSet.has(file)) {
          try {
            ops.revokeObjectURL(url);
          } catch {
            // ignore revoke errors in restricted WebViews
          }
          urlMap.delete(file);
        }
      }

      for (const file of files) {
        if (!urlMap.has(file)) {
          urlMap.set(file, ops.createObjectURL(file));
        }
      }

      return new Map<File, string>(urlMap);
    },

    dispose(): void {
      const ops = resolveAdapter();
      if (ops) {
        for (const url of urlMap.values()) {
          try {
            ops.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }
      }
      urlMap.clear();
    },
  };
}
