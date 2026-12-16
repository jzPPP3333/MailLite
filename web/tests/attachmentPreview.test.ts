import {
  ATTACHMENT_THUMB_HEIGHT_DEFAULT,
  ATTACHMENT_THUMB_HEIGHT_MAX,
  ATTACHMENT_THUMB_HEIGHT_MIN,
  MAX_INLINE_IMAGE_PREVIEW_BYTES,
  MAX_INLINE_VIDEO_PREVIEW_BYTES,
  buildVideoPosterSrc,
  computeAttachmentThumbMetrics,
  cycleAttachmentThumbHeightPreset,
  filterVisibleMessageAttachments,
  formatMediaDuration,
  getAttachmentPreviewKind,
  normalizeAttachmentThumbHeight,
  partitionMessageAttachments,
  resolveAttachmentChipMeta,
  resolveAttachmentThumbPresetKey,
  resolveAttachmentTraySizing,
  resolveBubbleTextShellState,
  resolvePreviewGallery,
  shouldInlineDisplayAttachment,
  shouldInlineMediaAttachment,
  shouldInlineVideoAttachment,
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

const unknownSizeMp4 = {
  id: 206,
  filename: 'unknown-size.mp4',
  content_type: 'video/mp4',
  size: 0,
};
assert(
  getAttachmentPreviewKind(unknownSizeMp4) === 'video',
  'Unknown-size MP4 is still previewable in modal on explicit click'
);
assert(
  shouldInlineVideoAttachment(unknownSizeMp4) === false &&
    shouldInlineMediaAttachment(unknownSizeMp4) === false,
  'Unknown-size (0) MP4 must NOT auto-inline probe metadata'
);
assert(
  shouldInlineVideoAttachment({
    filename: 'missing-size.mp4',
    content_type: 'video/mp4',
  }) === false &&
    shouldInlineVideoAttachment({
      filename: 'negative-size.mp4',
      content_type: 'video/mp4',
      size: -100,
    }) === false,
  'Missing or negative size video must NOT auto-inline probe'
);

const mixedMediaList = [
  { id: 301, filename: 'shot.png', content_type: 'image/png', size: 120000 },
  { id: 302, filename: 'demo.mp4', content_type: 'video/mp4', size: 700000 },
  hugeMp4,
  unknownSizeMp4,
  pdfAtt,
];
const mixedSplit = partitionMessageAttachments(mixedMediaList);
assert(
  mixedSplit.inlineImages.length === 1 &&
    mixedSplit.inlineVideos.length === 1 &&
    mixedSplit.inlineMedia.length === 2 &&
    mixedSplit.inlineMedia[0].id === 301 &&
    mixedSplit.inlineMedia[1].id === 302 &&
    mixedSplit.fileAttachments.length === 3,
  'Mixed attachments should preserve inlineMedia order and keep oversized/unknown-size video & PDF in fileAttachments'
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
  'buildVideoPosterSrc should append #t=0.001 for same-origin path'
);
assert(
  buildVideoPosterSrc('/api/messages/1/attachments/2?inline=1#t=2') ===
    '/api/messages/1/attachments/2?inline=1#t=2',
  'buildVideoPosterSrc should not duplicate existing fragment'
);
assert(
  buildVideoPosterSrc('blob:http://127.0.0.1:18893/0123-abcd') ===
    'blob:http://127.0.0.1:18893/0123-abcd#t=0.001',
  'buildVideoPosterSrc should allow blob: URLs and append #t=0.001'
);
assert(
  buildVideoPosterSrc('blob:http://127.0.0.1:18893/0123-abcd#t=1') ===
    'blob:http://127.0.0.1:18893/0123-abcd#t=1',
  'buildVideoPosterSrc should preserve existing fragment on blob: URLs'
);
for (const unsafeUrl of [
  '',
  '   ',
  'https://evil.example/video.mp4',
  'http://evil.example/video.mp4',
  '//evil.example/video.mp4',
  '/\\evil.example/video.mp4',
  'javascript:alert(1)',
  'data:video/mp4;base64,AAAA',
  'file:///etc/passwd',
  'relative/video.mp4',
  'blob:',
]) {
  assert(
    buildVideoPosterSrc(unsafeUrl) === '',
    `buildVideoPosterSrc should reject unsafe URL: ${JSON.stringify(unsafeUrl)}`
  );
}
assert(formatMediaDuration(0) === '' && formatMediaDuration(NaN) === '', 'Invalid duration returns empty');
assert(formatMediaDuration(0.4) === '0:01', 'Sub-second video clamps to 0:01');
assert(formatMediaDuration(65) === '1:05', '65s formats as 1:05');
assert(formatMediaDuration(3665) === '1:01:05', '3665s formats as 1:01:05');

// 8. 灯箱多图/视频/多附件画廊筛选与循环翻页
const galleryState = resolvePreviewGallery(sampleList, sampleList[1]);
assert(
  galleryState.items.length === 3 &&
    galleryState.items.map((x) => x.id).join(',') === '101,102,3' &&
    galleryState.activeIndex === 1,
  'Gallery should include only previewable attachments (images + PDF) and locate active item'
);

const mixedGalleryItems = [
  mixedMediaList[0],
  mixedMediaList[1],
  pdfAtt,
  sampleList[3],
];
const mixedGallery = resolvePreviewGallery(mixedGalleryItems, mixedMediaList[1]);
assert(
  mixedGallery.items.length === 3 &&
    mixedGallery.items.map((x) => x.id).join(',') === '301,302,3' &&
    mixedGallery.activeIndex === 1,
  'Mixed gallery should include image, video, and PDF while skipping ZIP'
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

// 9. 外置附件过滤内联 CID 图片 + zcode 风格气泡外壳与分割线状态判断
const visibleOnly = filterVisibleMessageAttachments([
  { id: 1, filename: 'logo.png', is_inline: true },
  { id: 2, filename: 'shot1.png', is_inline: false },
  { id: 3, filename: 'report.pdf' },
]);
assert(
  visibleOnly.length === 2 &&
    visibleOnly[0].id === 2 &&
    visibleOnly[1].id === 3,
  'filterVisibleMessageAttachments should exclude is_inline CID assets'
);

// 连续同话题纯附件发件：隐藏多余空文字气泡，仅呈上方独立附件托盘
const pureAttachmentReply = resolveBubbleTextShellState({
  isOutbound: true,
  subject: 'Re: 需求讨论',
  isRepeatedSubject: true,
  showNativeRich: false,
  displayedText: '   ',
  isLongText: false,
  transErr: '',
  otpCode: '',
  hasSmartActionLink: false,
  hasExternalAttachments: true,
});
assert(
  pureAttachmentReply.hasInnerBody === false &&
    pureAttachmentReply.showSubjectHeader === false &&
    pureAttachmentReply.showSubjectDivider === false &&
    pureAttachmentReply.showTextBubble === false,
  'Attachment-only repeated-topic bubble should hide empty text bubble shell'
);

// 新主题 + 纯附件（无正文）：保留气泡显示主题，但不画底部悬空分割线
const subjectAndAttachmentOnly = resolveBubbleTextShellState({
  isOutbound: false,
  subject: '设计稿对比图',
  isRepeatedSubject: false,
  showNativeRich: false,
  displayedText: '',
  isLongText: false,
  transErr: '',
  otpCode: '',
  hasSmartActionLink: false,
  hasExternalAttachments: true,
});
assert(
  subjectAndAttachmentOnly.hasInnerBody === false &&
    subjectAndAttachmentOnly.showSubjectHeader === true &&
    subjectAndAttachmentOnly.showSubjectDivider === false &&
    subjectAndAttachmentOnly.showTextBubble === true,
  'Subject + attachment without body should render subject without trailing divider'
);

// 有主题 + 正文 + 外置附件：主题与正文之间正常绘制分割线
const fullMessageWithAtts = resolveBubbleTextShellState({
  isOutbound: true,
  subject: '数据统计调整',
  isRepeatedSubject: false,
  showNativeRich: false,
  displayedText: '如图1左下角，需要加统计',
  isLongText: false,
  transErr: '',
  otpCode: '',
  hasSmartActionLink: false,
  hasExternalAttachments: true,
});
assert(
  fullMessageWithAtts.hasInnerBody === true &&
    fullMessageWithAtts.showSubjectHeader === true &&
    fullMessageWithAtts.showSubjectDivider === true &&
    fullMessageWithAtts.showTextBubble === true,
  'Message with subject and body should render divider and text bubble'
);

// 既无附件又无正文且主题折叠时，防御性保留气泡壳避免消息凭空消失
const emptyFallback = resolveBubbleTextShellState({
  isOutbound: false,
  subject: '',
  isRepeatedSubject: true,
  showNativeRich: false,
  displayedText: '',
  isLongText: false,
  transErr: '',
  otpCode: '',
  hasSmartActionLink: false,
  hasExternalAttachments: false,
});
assert(
  emptyFallback.showTextBubble === true,
  'Empty message without external attachments should keep fallback bubble shell'
);

// 10. zcode 单行附件药丸语义化图标与类型映射
const pdfChip = resolveAttachmentChipMeta('提单-TSNB44592-出口发票.pdf', 'application/octet-stream');
assert(
  pdfChip.tone === 'pdf' && pdfChip.extLabel === 'PDF' && pdfChip.iconColorCls.includes('#e13c39'),
  'PDF filename should resolve to red PDF chip tone even with octet-stream MIME'
);

const pdfMimeOnly = resolveAttachmentChipMeta('invoice_without_ext', 'application/pdf; charset=binary');
assert(
  pdfMimeOnly.tone === 'pdf' && pdfMimeOnly.extLabel === 'PDF',
  'application/pdf MIME should resolve to pdf tone without extension'
);

const sheetChip = resolveAttachmentChipMeta('财务台账.xlsx', '');
assert(
  sheetChip.tone === 'spreadsheet' && sheetChip.extLabel === 'XLSX',
  'XLSX should resolve to spreadsheet tone'
);

const zipChip = resolveAttachmentChipMeta('提单打包.zip', 'application/zip');
assert(
  zipChip.tone === 'archive' && zipChip.extLabel === 'ZIP',
  'ZIP should resolve to archive tone'
);

const docChip = resolveAttachmentChipMeta('说明文档.docx', '');
assert(
  docChip.tone === 'document' && docChip.extLabel === 'DOCX',
  'DOCX should resolve to document tone'
);

const codeChip = resolveAttachmentChipMeta('original.eml', 'message/rfc822');
assert(
  codeChip.tone === 'code' && codeChip.extLabel === 'EML',
  'EML should resolve to code tone'
);

const genericChip = resolveAttachmentChipMeta('README', 'application/octet-stream');
assert(
  genericChip.tone === 'generic' && genericChip.extLabel === 'FILE',
  'Unknown file without extension should fallback to generic FILE tone'
);

// 11. 附件图片/视频缩略图自定义高度归一化、预设切换与几何推导
assert(
  normalizeAttachmentThumbHeight(null) === ATTACHMENT_THUMB_HEIGHT_DEFAULT &&
    normalizeAttachmentThumbHeight(undefined) === ATTACHMENT_THUMB_HEIGHT_DEFAULT &&
    normalizeAttachmentThumbHeight('') === ATTACHMENT_THUMB_HEIGHT_DEFAULT &&
    normalizeAttachmentThumbHeight('abc') === ATTACHMENT_THUMB_HEIGHT_DEFAULT &&
    normalizeAttachmentThumbHeight(NaN) === ATTACHMENT_THUMB_HEIGHT_DEFAULT,
  'Invalid or empty thumbnail height should fallback to default (78px)'
);
assert(
  normalizeAttachmentThumbHeight(12) === ATTACHMENT_THUMB_HEIGHT_MIN &&
    normalizeAttachmentThumbHeight('30') === ATTACHMENT_THUMB_HEIGHT_MIN &&
    normalizeAttachmentThumbHeight(500) === ATTACHMENT_THUMB_HEIGHT_MAX &&
    normalizeAttachmentThumbHeight('999') === ATTACHMENT_THUMB_HEIGHT_MAX &&
    normalizeAttachmentThumbHeight('63.6') === 64,
  'Thumbnail height should clamp within [40, 200] and round cleanly'
);

assert(
  resolveAttachmentThumbPresetKey(48) === 'compact' &&
    resolveAttachmentThumbPresetKey(78) === 'standard' &&
    resolveAttachmentThumbPresetKey(128) === 'large' &&
    resolveAttachmentThumbPresetKey(96) === 'custom',
  'Preset resolver should distinguish compact/standard/large/custom accurately'
);

assert(
  cycleAttachmentThumbHeightPreset(48) === 78 &&
    cycleAttachmentThumbHeightPreset(56) === 78 &&
    cycleAttachmentThumbHeightPreset(78) === 128 &&
    cycleAttachmentThumbHeightPreset(96) === 128 &&
    cycleAttachmentThumbHeightPreset(128) === 48 &&
    cycleAttachmentThumbHeightPreset(180) === 48,
  'Command palette preset cycling should loop 48 -> 78 -> 128 -> 48'
);

const compactMetrics = computeAttachmentThumbMetrics(44, 'bubble-tray');
assert(
  compactMetrics.height === 44 &&
    compactMetrics.minWidth === 44 &&
    compactMetrics.maxWidth === 77 &&
    compactMetrics.borderRadius === 10 &&
    compactMetrics.compactOverlay === true &&
    compactMetrics.videoThumbVariant === 'compose',
  'Compact 44px metrics should use tight overlay, 10px radius, and compose-sized video play button'
);

const defaultBubbleMetrics = computeAttachmentThumbMetrics(78, 'bubble-tray');
assert(
  defaultBubbleMetrics.height === 78 &&
    defaultBubbleMetrics.minWidth === 78 &&
    defaultBubbleMetrics.maxWidth === 137 &&
    defaultBubbleMetrics.skeletonWidth === 84 &&
    defaultBubbleMetrics.videoWidth === 125 &&
    defaultBubbleMetrics.borderRadius === 14 &&
    defaultBubbleMetrics.compactOverlay === false &&
    defaultBubbleMetrics.videoThumbVariant === 'detail',
  'Default 78px bubble metrics should preserve v1.3.6 visual proportions'
);

const largeDetailMetrics = computeAttachmentThumbMetrics(160, 'detail');
assert(
  largeDetailMetrics.height === 160 &&
    largeDetailMetrics.maxWidth === 280 &&
    largeDetailMetrics.detailListMaxHeight === 340 &&
    largeDetailMetrics.borderRadius === 12 &&
    largeDetailMetrics.videoThumbVariant === 'bubble',
  'Large 160px detail metrics should scale container max-height and video play button cleanly'
);

const inspectorLowMetrics = computeAttachmentThumbMetrics(40, 'inspector');
const inspectorHighMetrics = computeAttachmentThumbMetrics(200, 'inspector');
assert(
  inspectorLowMetrics.height === 52 && inspectorHighMetrics.height === 144,
  'Inspector grid thumbnails should stay within safe [52, 144] bounds'
);

// 三栏详情与卡片内联占满全宽，气泡托盘禁用百分比避免 shrink-to-fit 竖图强制单列换行
const detailSizing = resolveAttachmentTraySizing(
  computeAttachmentThumbMetrics(78, 'detail'),
  'detail'
);
assert(
  detailSizing.fillWidth === true &&
    detailSizing.imageMinWidthCss === 'min(100%, 78px)' &&
    detailSizing.imageMaxWidthCss === 'min(100%, 137px)' &&
    detailSizing.videoWidthCss === 'min(100%, 125px)',
  'Detail attachment tray should fill available reading pane width with container-clamped bounds'
);

const cardInlineSizing = resolveAttachmentTraySizing(
  computeAttachmentThumbMetrics(78, 'card-inline'),
  'card-inline'
);
assert(
  cardInlineSizing.fillWidth === true &&
    cardInlineSizing.imageMinWidthCss === 'min(100%, 78px)',
  'Card-inline attachment tray should also fill container width cleanly'
);

const bubbleSizing = resolveAttachmentTraySizing(
  computeAttachmentThumbMetrics(78, 'bubble-tray'),
  'bubble-tray'
);
assert(
  bubbleSizing.fillWidth === false &&
    !bubbleSizing.imageMinWidthCss.includes('%') &&
    !bubbleSizing.imageMaxWidthCss.includes('%') &&
    !bubbleSizing.videoWidthCss.includes('%') &&
    !bubbleSizing.imageSkeletonWidthCss.includes('%') &&
    bubbleSizing.imageMinWidthCss === 'min(calc(100vw - 48px), 78px)' &&
    bubbleSizing.imageMaxWidthCss === 'min(calc(100vw - 48px), 137px)',
  'Bubble tray sizing must avoid percentage constraints to prevent intrinsic single-column wrap bug'
);

console.log('attachmentPreview tests passed');
