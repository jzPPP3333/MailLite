import { getAttachmentPreviewKind, type AttachmentPreviewMeta } from './attachmentPreview.ts';

export interface AttachmentSelectionSource extends AttachmentPreviewMeta {
  id: number;
  filename: string;
  size: number;
}

export interface AttachmentSelectionItem {
  key: string;
  messageId: number;
  attachmentId: number;
  filename: string;
  size: number;
  isMedia: boolean;
}

export interface AttachmentSelectionSummary {
  totalCount: number;
  mediaCount: number;
  fileCount: number;
  selectedCount: number;
  selectedSize: number;
  totalSize: number;
  allSelected: boolean;
  allMediaSelected: boolean;
  selectedItems: AttachmentSelectionItem[];
}

export type AttachmentDownloadStrategy = 'none' | 'single' | 'batch';

/**
 * 为跨消息场景（如联系人侧栏）与单消息托盘生成全局稳定的附件选择键。
 */
export function buildAttachmentSelectionKey(
  messageId: number,
  attachmentId: number
): string {
  return `${messageId}:${attachmentId}`;
}

/**
 * 判断附件是否属于照片或视频媒体，用于「仅选照片/视频」快捷筛选与统计文案。
 */
export function isVisualMediaAttachment(att: AttachmentPreviewMeta): boolean {
  const kind = getAttachmentPreviewKind(att);
  return kind === 'image' || kind === 'video';
}

/**
 * 将单条消息或跨消息的附件列表规范化为统一选择条目。
 */
export function toAttachmentSelectionItems(
  entries: ReadonlyArray<{ messageId: number; attachment: AttachmentSelectionSource }>
): AttachmentSelectionItem[] {
  const seen = new Set<string>();
  const out: AttachmentSelectionItem[] = [];
  for (const { messageId, attachment } of entries) {
    if (!Number.isFinite(messageId) || messageId <= 0) continue;
    if (!Number.isFinite(attachment.id) || attachment.id <= 0) continue;
    const key = buildAttachmentSelectionKey(messageId, attachment.id);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      messageId,
      attachmentId: attachment.id,
      filename: (attachment.filename || '').trim() || `attachment-${attachment.id}.bin`,
      size: typeof attachment.size === 'number' && attachment.size > 0 ? attachment.size : 0,
      isMedia: isVisualMediaAttachment(attachment),
    });
  }
  return out;
}

/**
 * 清理列表刷新后已失效的选中键，避免计数与可下载项不一致。
 */
export function pruneSelectedAttachmentKeys(
  selectedKeys: ReadonlySet<string>,
  availableItems: readonly AttachmentSelectionItem[]
): Set<string> {
  if (selectedKeys.size === 0 || availableItems.length === 0) {
    return new Set();
  }
  const valid = new Set(availableItems.map((it) => it.key));
  const next = new Set<string>();
  for (const key of selectedKeys) {
    if (valid.has(key)) {
      next.add(key);
    }
  }
  return next;
}

/**
 * 切换单个附件的选中状态（不可变返回新集合）。
 */
export function toggleAttachmentSelectionKey(
  selectedKeys: ReadonlySet<string>,
  key: string
): Set<string> {
  const next = new Set(selectedKeys);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  return next;
}

/**
 * 支持 Shift + 点击区间连选：以 anchorKey 到 targetKey 之间的可见项批量加入选中集合；
 * 若 anchorKey 不在当前可见列表中，回退为切换 targetKey 单项。
 */
export function selectAttachmentKeyRange(
  selectedKeys: ReadonlySet<string>,
  orderedKeys: readonly string[],
  anchorKey: string | null,
  targetKey: string
): Set<string> {
  if (!anchorKey) {
    return toggleAttachmentSelectionKey(selectedKeys, targetKey);
  }
  const startIdx = orderedKeys.indexOf(anchorKey);
  const endIdx = orderedKeys.indexOf(targetKey);
  if (startIdx < 0 || endIdx < 0) {
    return toggleAttachmentSelectionKey(selectedKeys, targetKey);
  }
  const low = Math.min(startIdx, endIdx);
  const high = Math.max(startIdx, endIdx);
  const next = new Set(selectedKeys);
  for (let i = low; i <= high; i++) {
    next.add(orderedKeys[i]);
  }
  return next;
}

/**
 * 全选或取消全选当前可见项。
 */
export function toggleSelectAllAttachmentKeys(
  selectedKeys: ReadonlySet<string>,
  items: readonly AttachmentSelectionItem[]
): Set<string> {
  if (items.length === 0) return new Set();
  const allSelected = items.every((it) => selectedKeys.has(it.key));
  if (allSelected) {
    return new Set();
  }
  return new Set(items.map((it) => it.key));
}

/**
 * 一键仅选择照片/视频媒体项（若当前已恰好仅全选全部媒体，则清空选择）。
 */
export function toggleSelectMediaAttachmentKeys(
  selectedKeys: ReadonlySet<string>,
  items: readonly AttachmentSelectionItem[]
): Set<string> {
  const mediaItems = items.filter((it) => it.isMedia);
  if (mediaItems.length === 0) return new Set(selectedKeys);
  const onlyAllMediaSelected =
    selectedKeys.size === mediaItems.length &&
    mediaItems.every((it) => selectedKeys.has(it.key));
  if (onlyAllMediaSelected) {
    return new Set();
  }
  return new Set(mediaItems.map((it) => it.key));
}

/**
 * 汇总当前附件列表的媒体/文件构成、已选数量与体积统计。
 */
export function summarizeAttachmentSelection(
  items: readonly AttachmentSelectionItem[],
  selectedKeys: ReadonlySet<string>
): AttachmentSelectionSummary {
  let mediaCount = 0;
  let fileCount = 0;
  let totalSize = 0;
  let selectedSize = 0;
  const selectedItems: AttachmentSelectionItem[] = [];

  for (const item of items) {
    if (item.isMedia) {
      mediaCount += 1;
    } else {
      fileCount += 1;
    }
    totalSize += item.size;
    if (selectedKeys.has(item.key)) {
      selectedItems.push(item);
      selectedSize += item.size;
    }
  }

  const allSelected = items.length > 0 && selectedItems.length === items.length;
  const allMediaSelected =
    mediaCount > 0 &&
    selectedItems.length === mediaCount &&
    selectedItems.every((it) => it.isMedia);

  return {
    totalCount: items.length,
    mediaCount,
    fileCount,
    selectedCount: selectedItems.length,
    selectedSize,
    totalSize,
    allSelected,
    allMediaSelected,
    selectedItems,
  };
}

/**
 * 根据待下载数量决定直下原文件还是批量打包/目录保存。
 */
export function resolveAttachmentDownloadStrategy(
  items: readonly AttachmentSelectionItem[]
): AttachmentDownloadStrategy {
  if (items.length === 0) return 'none';
  if (items.length === 1) return 'single';
  return 'batch';
}

/**
 * 生成安全、人类可读的 ZIP 归档文件名（自动剔除非法路径字符并确保 .zip 后缀）。
 */
export function buildBatchArchiveFilename(
  count: number,
  prefix?: string
): string {
  const safeCount = Math.max(1, Math.floor(count || 1));
  const rawPrefix = (prefix || '')
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const base = rawPrefix || 'maillite-attachments';
  return `${base}-${safeCount}.zip`;
}
