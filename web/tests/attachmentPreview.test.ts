import {
  MAX_INLINE_IMAGE_PREVIEW_BYTES,
  getAttachmentPreviewKind,
  partitionMessageAttachments,
  resolvePreviewGallery,
  shouldInlineDisplayAttachment,
  stepPreviewGalleryIndex,
} from '../src/utils/attachmentPreview.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 标准图片 MIME 类型应直接内联显示
assert(
  getAttachmentPreviewKind({
    filename: 'screenshot-083132.png',
    content_type: 'image/png',
    size: 138956,
  }) === 'image',
  'PNG should be recognized as image'
);
assert(
  shouldInlineDisplayAttachment({
    filename: 'screenshot-083132.png',
    content_type: 'image/png',
    size: 138956,
  }) === true,
  'PNG within size limit should render inline directly'
);

// 2. Content-Type 为 application/octet-stream 或为空时，按安全图片后缀回退识别
assert(
  shouldInlineDisplayAttachment({
    filename: 'paste-capture.JPG',
    content_type: 'application/octet-stream',
    size: 204800,
  }) === true,
  'JPG with application/octet-stream should fallback to inline image'
);
assert(
  shouldInlineDisplayAttachment({
    filename: 'demo.webp',
    content_type: '',
    size: 51200,
  }) === true,
  'WebP with empty content_type should fallback to inline image'
);

// 3. PDF 附件保持弹窗预览能力，但不在消息气泡内直接展开内联显示
const pdfAtt = {
  id: 3,
  filename: 'monthly-invoice.pdf',
  content_type: 'application/pdf',
  size: 420000,
};
assert(
  getAttachmentPreviewKind(pdfAtt) === 'pdf',
  'PDF should remain previewable in modal'
);
assert(
  shouldInlineDisplayAttachment(pdfAtt) === false,
  'PDF should NOT inline-expand directly in bubble stream'
);

// 4. SVG 严格禁止内联预览（防止恶意矢量脚本与伪装）
assert(
  getAttachmentPreviewKind({
    filename: 'evil.svg',
    content_type: 'image/svg+xml',
    size: 1024,
  }) === null,
  'SVG MIME must not be treated as safe inline image'
);
assert(
  getAttachmentPreviewKind({
    filename: 'evil.svg',
    content_type: 'application/octet-stream',
    size: 1024,
  }) === null,
  'SVG extension with octet-stream must not fallback to inline image'
);

// 5. 超大图片（> 15MB）自动回退为紧凑卡片，仍保留点击弹窗预览能力
const hugeBmp = {
  id: 5,
  filename: 'raw-scan.bmp',
  content_type: 'image/bmp',
  size: MAX_INLINE_IMAGE_PREVIEW_BYTES + 1024,
};
assert(
  getAttachmentPreviewKind(hugeBmp) === 'image',
  'Huge BMP is still an image for modal preview'
);
assert(
  shouldInlineDisplayAttachment(hugeBmp) === false,
  'Huge BMP over 15MB should not auto-inline load'
);

// 6. 分组与加载失败自动降级为普通文件卡片
const sampleList = [
  { id: 101, filename: 'shot1.png', content_type: 'image/png', size: 120000 },
  { id: 102, filename: 'shot2.png', content_type: 'image/png', size: 180000 },
  pdfAtt,
  { id: 104, filename: 'archive.zip', content_type: 'application/zip', size: 900000 },
];

const initialSplit = partitionMessageAttachments(sampleList);
assert(
  initialSplit.inlineImages.length === 2 &&
    initialSplit.inlineImages[0].id === 101 &&
    initialSplit.inlineImages[1].id === 102,
  'Should extract 2 inline images'
);
assert(
  initialSplit.fileAttachments.length === 2 &&
    initialSplit.fileAttachments[0].id === 3 &&
    initialSplit.fileAttachments[1].id === 104,
  'PDF and ZIP should stay in fileAttachments'
);

const degradedSplit = partitionMessageAttachments(sampleList, { 102: true });
assert(
  degradedSplit.inlineImages.length === 1 &&
    degradedSplit.inlineImages[0].id === 101,
  'Failed image should be removed from inlineImages'
);
assert(
  degradedSplit.fileAttachments.length === 3 &&
    degradedSplit.fileAttachments[0].id === 102,
  'Failed image should gracefully fallback to fileAttachments card'
);

// 7. 灯箱多图/多附件画廊筛选与循环翻页
const galleryState = resolvePreviewGallery(sampleList, sampleList[1]);
assert(
  galleryState.items.length === 3 &&
    galleryState.items.map((x) => x.id).join(',') === '101,102,3' &&
    galleryState.activeIndex === 1,
  'Gallery should include only previewable attachments (images + PDF) and locate active item'
);

const missingFallbackGallery = resolvePreviewGallery(
  [sampleList[3]],
  sampleList[0]
);
assert(
  missingFallbackGallery.items.length === 1 &&
    missingFallbackGallery.items[0].id === 101 &&
    missingFallbackGallery.activeIndex === 0,
  'Gallery should fallback to single active attachment when list has no previewables'
);

assert(
  stepPreviewGalleryIndex(0, 3, -1) === 2 &&
    stepPreviewGalleryIndex(2, 3, 1) === 0 &&
    stepPreviewGalleryIndex(1, 3, 1) === 2 &&
    stepPreviewGalleryIndex(0, 1, 1) === 0,
  'Gallery index stepping should wrap around safely'
);

console.log('attachmentPreview tests passed');
