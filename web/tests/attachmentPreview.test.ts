import {
  MAX_INLINE_IMAGE_PREVIEW_BYTES,
  MAX_INLINE_VIDEO_PREVIEW_BYTES,
  buildVideoPosterSrc,
  formatMediaDuration,
  getAttachmentPreviewKind,
  partitionMessageAttachments,
  shouldInlineDisplayAttachment,
  shouldInlineMediaAttachment,
  shouldInlineVideoAttachment,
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

// 7. 视频识别、octet-stream 安全回退、超大体积降级与工具函数校验
assert(
  getAttachmentPreviewKind({
    filename: 'PixPin_2026-12-08_21-00-14.mp4',
    content_type: 'video/mp4',
    size: 718745,
  }) === 'video',
  'MP4 should be recognized as video'
);
assert(
  shouldInlineVideoAttachment({
    filename: 'PixPin_2026-12-08_21-00-14.mp4',
    content_type: 'application/octet-stream',
    size: 718745,
  }) === true,
  'MP4 with octet-stream should fallback to inline video'
);
assert(
  shouldInlineVideoAttachment({
    filename: 'screen-capture.MOV',
    content_type: '',
    size: 2_048_000,
  }) === true,
  'MOV with empty MIME should fallback to inline video'
);
assert(
  getAttachmentPreviewKind({
    filename: 'clip.m4v',
    content_type: 'video/x-m4v',
    size: 1_024_000,
  }) === 'video',
  'video/x-m4v should be recognized as video'
);
assert(
  getAttachmentPreviewKind({
    filename: 'legacy.avi',
    content_type: 'video/x-msvideo',
    size: 1_024_000,
  }) === null,
  'Legacy AVI should not be treated as inline browser-safe video'
);

const hugeMp4 = {
  id: 205,
  filename: '4k-recording.mp4',
  content_type: 'video/mp4',
  size: MAX_INLINE_VIDEO_PREVIEW_BYTES + 4096,
};
assert(
  getAttachmentPreviewKind(hugeMp4) === 'video',
  'Oversized MP4 is still previewable in modal'
);
assert(
  shouldInlineVideoAttachment(hugeMp4) === false &&
    shouldInlineMediaAttachment(hugeMp4) === false,
  'Oversized MP4 over 25MB should stay as compact file card'
);

const mixedMediaList = [
  { id: 301, filename: 'shot.png', content_type: 'image/png', size: 120000 },
  { id: 302, filename: 'demo.mp4', content_type: 'video/mp4', size: 700000 },
  hugeMp4,
  pdfAtt,
];
const mixedSplit = partitionMessageAttachments(mixedMediaList);
assert(
  mixedSplit.inlineImages.length === 1 &&
    mixedSplit.inlineVideos.length === 1 &&
    mixedSplit.inlineMedia.length === 2 &&
    mixedSplit.inlineMedia[0].id === 301 &&
    mixedSplit.inlineMedia[1].id === 302 &&
    mixedSplit.fileAttachments.length === 2,
  'Mixed attachments should preserve inlineMedia order and keep oversized video & PDF in fileAttachments'
);

const failedVideoSplit = partitionMessageAttachments(mixedMediaList, { 302: true });
assert(
  failedVideoSplit.inlineVideos.length === 0 &&
    failedVideoSplit.inlineMedia.length === 1 &&
    failedVideoSplit.fileAttachments.some((a) => a.id === 302),
  'Failed video thumbnail should gracefully degrade to fileAttachments'
);

assert(
  buildVideoPosterSrc('/api/messages/1/attachments/2?inline=1') ===
    '/api/messages/1/attachments/2?inline=1#t=0.001',
  'buildVideoPosterSrc should append #t=0.001'
);
assert(
  buildVideoPosterSrc('/api/messages/1/attachments/2?inline=1#t=2') ===
    '/api/messages/1/attachments/2?inline=1#t=2',
  'buildVideoPosterSrc should not duplicate existing fragment'
);
assert(formatMediaDuration(0) === '' && formatMediaDuration(NaN) === '', 'Invalid duration returns empty');
assert(formatMediaDuration(0.4) === '0:01', 'Sub-second video clamps to 0:01');
assert(formatMediaDuration(65) === '1:05', '65s formats as 1:05');
assert(formatMediaDuration(3665) === '1:01:05', '3665s formats as 1:01:05');

console.log('attachmentPreview tests passed');
