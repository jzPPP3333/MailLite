import {
  buildAttachmentSelectionKey,
  buildBatchArchiveFilename,
  isVisualMediaAttachment,
  pruneSelectedAttachmentKeys,
  resolveAttachmentDownloadStrategy,
  selectAttachmentKeyRange,
  summarizeAttachmentSelection,
  toAttachmentSelectionItems,
  toggleAttachmentSelectionKey,
  toggleSelectAllAttachmentKeys,
  toggleSelectMediaAttachmentKeys,
} from '../src/utils/attachmentSelection.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

const sampleEntries = [
  {
    messageId: 10,
    attachment: {
      id: 1,
      filename: 'IMG_001.JPG',
      content_type: 'image/jpeg',
      size: 120000,
    },
  },
  {
    messageId: 10,
    attachment: {
      id: 2,
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      size: 480000,
    },
  },
  {
    messageId: 11,
    attachment: {
      id: 3,
      filename: 'invoice.pdf',
      content_type: 'application/pdf',
      size: 55000,
    },
  },
  {
    messageId: 11,
    attachment: {
      id: 4,
      filename: 'notes.txt',
      content_type: 'text/plain',
      size: 1200,
    },
  },
  // 重复项与非法 ID 应被自动过滤
  {
    messageId: 10,
    attachment: {
      id: 1,
      filename: 'IMG_001.JPG',
      content_type: 'image/jpeg',
      size: 120000,
    },
  },
  {
    messageId: 0,
    attachment: {
      id: 99,
      filename: 'bad.png',
      content_type: 'image/png',
      size: 100,
    },
  },
];

// 1. 规范化与去重
const items = toAttachmentSelectionItems(sampleEntries);
assert(items.length === 4, `expected 4 normalized items, got ${items.length}`);
assert(items[0].key === buildAttachmentSelectionKey(10, 1), 'key format should be msgId:attId');
assert(items[0].isMedia === true, 'JPG should be recognized as visual media');
assert(items[1].isMedia === true, 'MP4 should be recognized as visual media');
assert(items[2].isMedia === false, 'PDF should not be recognized as visual media');
assert(items[3].isMedia === false, 'TXT should not be recognized as visual media');
assert(
  isVisualMediaAttachment({ filename: 'evil.svg', content_type: 'image/svg+xml' }) === false,
  'SVG must not be counted as safe visual media'
);

// 2. 单选切换与 Shift 区间连选
const orderedKeys = items.map((i) => i.key);
let sel = new Set<string>();
sel = toggleAttachmentSelectionKey(sel, orderedKeys[0]);
assert(sel.size === 1 && sel.has('10:1'), 'single toggle should select first item');

sel = selectAttachmentKeyRange(sel, orderedKeys, orderedKeys[0], orderedKeys[2]);
assert(
  sel.size === 3 && sel.has('10:1') && sel.has('10:2') && sel.has('11:3'),
  'shift range should select indices 0..2'
);

// 反向区间连选同样生效
const reverseSel = selectAttachmentKeyRange(
  new Set<string>([orderedKeys[3]]),
  orderedKeys,
  orderedKeys[3],
  orderedKeys[1]
);
assert(
  reverseSel.size === 3 &&
    reverseSel.has('10:2') &&
    reverseSel.has('11:3') &&
    reverseSel.has('11:4'),
  'reverse shift range should select indices 1..3'
);

// 3. 全选 / 取消全选 / 仅选媒体
const allSel = toggleSelectAllAttachmentKeys(sel, items);
assert(allSel.size === 4, 'toggle all when partial should select all');
const clearedSel = toggleSelectAllAttachmentKeys(allSel, items);
assert(clearedSel.size === 0, 'toggle all when full should clear all');

const mediaSel = toggleSelectMediaAttachmentKeys(new Set(), items);
assert(
  mediaSel.size === 2 && mediaSel.has('10:1') && mediaSel.has('10:2'),
  'media-only selection should select only image and video items'
);
const mediaSummary = summarizeAttachmentSelection(items, mediaSel);
assert(mediaSummary.mediaCount === 2 && mediaSummary.fileCount === 2, 'counts mismatch');
assert(mediaSummary.allMediaSelected === true, 'allMediaSelected should be true');
assert(mediaSummary.selectedSize === 600000, 'selectedSize should sum media bytes');
assert(mediaSummary.totalSize === 656200, 'totalSize should sum all bytes');
assert(
  toggleSelectMediaAttachmentKeys(mediaSel, items).size === 0,
  'toggling media-only again when already media-only should clear'
);

// 4. 失效选中项自动剪枝
const pruned = pruneSelectedAttachmentKeys(
  new Set(['10:1', '999:888']),
  items
);
assert(pruned.size === 1 && pruned.has('10:1'), 'stale keys should be pruned');

// 5. 下载策略分流：0=none, 1=single（不套 ZIP）, >=2=batch
assert(resolveAttachmentDownloadStrategy([]) === 'none', 'empty should be none');
assert(
  resolveAttachmentDownloadStrategy([items[0]]) === 'single',
  'single item should download directly without zip'
);
assert(
  resolveAttachmentDownloadStrategy([items[0], items[1]]) === 'batch',
  '2+ items should use batch strategy'
);

// 6. ZIP 归档文件名清洗
assert(
  buildBatchArchiveFilename(5, 'Alice / Work:Photos*') === 'Alice-Work-Photos-5.zip',
  'archive filename should strip unsafe chars and append count + .zip'
);
assert(
  buildBatchArchiveFilename(3, '   ') === 'maillite-attachments-3.zip',
  'empty prefix should fallback to maillite-attachments'
);

console.log('attachmentSelection tests passed');
