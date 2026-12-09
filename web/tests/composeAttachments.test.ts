import {
  createFileObjectUrlPool,
  extractClipboardImageFiles,
  extractQuotedMessagePreview,
  partitionOutgoingFiles,
} from '../src/utils/composeAttachments.ts';
import {
  MAX_INLINE_IMAGE_PREVIEW_BYTES,
  MAX_INLINE_VIDEO_PREVIEW_BYTES,
} from '../src/utils/attachmentPreview.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

function makeFile(name: string, type: string, sizeBytes = 1024): File {
  const data = new Uint8Array(Math.min(sizeBytes, 64));
  const f = new File([data], name, { type, lastModified: 1700000000000 });
  if (sizeBytes > 64) {
    Object.defineProperty(f, 'size', { value: sizeBytes });
  }
  return f;
}

// 1. 分组与“图 1 / 图 2”连续编号、保留 originalIndex
const img1 = makeFile('screenshot-100101.png', 'image/png', 120_000);
const pdf1 = makeFile('report.pdf', 'application/pdf', 350_000);
const img2 = makeFile('capture.jpg', 'application/octet-stream', 85_000);
const svg1 = makeFile('vector.svg', 'image/svg+xml', 4_096);
const hugeImg = makeFile(
  'huge-raw.bmp',
  'image/bmp',
  MAX_INLINE_IMAGE_PREVIEW_BYTES + 1024
);
const img3 = makeFile('photo.webp', '', 42_000);

const mixed = [img1, pdf1, img2, svg1, hugeImg, img3];
const split = partitionOutgoingFiles(mixed);

assert(split.imageItems.length === 3, 'Should extract 3 inline preview images');
assert(
  split.imageItems[0].file === img1 &&
    split.imageItems[0].originalIndex === 0 &&
    split.imageItems[0].imageOrder === 1,
  'First image should have originalIndex=0 and imageOrder=1'
);
assert(
  split.imageItems[1].file === img2 &&
    split.imageItems[1].originalIndex === 2 &&
    split.imageItems[1].imageOrder === 2,
  'Second image (octet-stream .jpg fallback) should have originalIndex=2 and imageOrder=2'
);
assert(
  split.imageItems[2].file === img3 &&
    split.imageItems[2].originalIndex === 5 &&
    split.imageItems[2].imageOrder === 3,
  'Third image (empty mime .webp fallback) should have originalIndex=5 and imageOrder=3'
);

assert(
  split.fileItems.length === 3 &&
    split.fileItems[0].file === pdf1 &&
    split.fileItems[0].originalIndex === 1 &&
    split.fileItems[1].file === svg1 &&
    split.fileItems[1].originalIndex === 3 &&
    split.fileItems[2].file === hugeImg &&
    split.fileItems[2].originalIndex === 4,
  'PDF, SVG, and oversized BMP should stay in compact fileItems with original indices'
);

// 2. 图片加载失败时自动降级到 fileItems，其余图片序号无缝连续
const degraded = partitionOutgoingFiles(mixed, new Set([img2]));
assert(
  degraded.imageItems.length === 2 &&
    degraded.imageItems[0].file === img1 &&
    degraded.imageItems[0].imageOrder === 1 &&
    degraded.imageItems[1].file === img3 &&
    degraded.imageItems[1].imageOrder === 2,
  'Remaining images should stay consecutively numbered after one degrades'
);
assert(
  degraded.fileItems.some((item) => item.file === img2 && item.originalIndex === 2),
  'Failed image should gracefully fallback to fileItems keeping originalIndex'
);

// 3. Object URL 池生命周期管理：复用、精准释放、dispose 与 StrictMode 重建
let seq = 0;
const created: string[] = [];
const revoked: string[] = [];
const pool = createFileObjectUrlPool({
  createObjectURL: () => {
    const url = `blob:mock-${++seq}`;
    created.push(url);
    return url;
  },
  revokeObjectURL: (url) => {
    revoked.push(url);
  },
});

const map1 = pool.sync([img1, img2]);
assert(
  map1.get(img1) === 'blob:mock-1' && map1.get(img2) === 'blob:mock-2',
  'Initial sync should allocate URLs for both images'
);
assert(created.length === 2 && revoked.length === 0, 'No URL revoked initially');

// 新增 img3：img1 与 img2 必须复用旧 URL，零闪烁
const map2 = pool.sync([img1, img2, img3]);
assert(
  map2.get(img1) === 'blob:mock-1' &&
    map2.get(img2) === 'blob:mock-2' &&
    map2.get(img3) === 'blob:mock-3',
  'Adding an image should reuse existing URLs without recreating them'
);
assert(created.length === 3 && revoked.length === 0, 'Only 1 new URL created');

// 移除 img2：仅释放 blob:mock-2
const map3 = pool.sync([img1, img3]);
assert(
  map3.size === 2 &&
    map3.get(img1) === 'blob:mock-1' &&
    map3.get(img3) === 'blob:mock-3' &&
    revoked.length === 1 &&
    revoked[0] === 'blob:mock-2',
  'Removing img2 should only revoke its own Object URL'
);

// dispose 模拟卸载（含 StrictMode 双挂载）
pool.dispose();
assert(
  revoked.length === 3 &&
    revoked.includes('blob:mock-1') &&
    revoked.includes('blob:mock-3'),
  'dispose should revoke all active Object URLs'
);

// StrictMode 重挂后再次 sync 应自动重建有效 URL
const map4 = pool.sync([img1, img3]);
assert(
  map4.get(img1) === 'blob:mock-4' && map4.get(img3) === 'blob:mock-5',
  'Re-sync after dispose (StrictMode remount) should recreate fresh Object URLs'
);
pool.dispose();

// 4. 剪贴板图片提取（多图自动追加递增后缀）
const fakeClipboard = {
  items: [
    {
      kind: 'string',
      type: 'text/plain',
      getAsFile: () => null,
    },
    {
      kind: 'file',
      type: 'image/png',
      getAsFile: () => new Blob(['png-a'], { type: 'image/png' }),
    },
    {
      kind: 'file',
      type: 'image/jpeg',
      getAsFile: () => new Blob(['jpg-b'], { type: 'image/jpeg' }),
    },
  ],
} as unknown as DataTransfer;

const pasted = extractClipboardImageFiles(fakeClipboard);
assert(pasted.length === 2, 'Should extract 2 clipboard images');
assert(
  /^screenshot-\d{6}\.png$/.test(pasted[0].name),
  `Unexpected first pasted filename: ${pasted[0].name}`
);
assert(
  /^screenshot-\d{6}-2\.jpg$/.test(pasted[1].name),
  `Unexpected second pasted filename: ${pasted[1].name}`
);

// 5. 引用回复紧凑预览提取（微信风格小高度引用图片 + 安全过滤 + 失败回退）
const quotedInbound = extractQuotedMessagePreview({
  direction: 'inbound',
  from_name: 'Alice',
  from_address: 'alice@example.com',
  subject: '界面截图参考',
  snippet: '  请看下面\n\n这两张对比截图  ',
  attachments: [
    { id: 101, filename: 'doc.pdf', content_type: 'application/pdf', size: 12000 },
    { id: 102, filename: 'shot-1.png', content_type: 'image/png', size: 54000 },
    { id: 103, filename: 'icon.svg', content_type: 'image/svg+xml', size: 1200 },
    { id: 104, filename: 'shot-2.jpg', content_type: 'application/octet-stream', size: 61000 },
  ],
});
assert(quotedInbound.senderLabel === 'Alice', 'Quoted senderLabel should prefer from_name');
assert(
  quotedInbound.summaryText === '请看下面 这两张对比截图',
  `Unexpected collapsed quoted summary: ${quotedInbound.summaryText}`
);
assert(
  quotedInbound.inlineImages.length === 2 &&
    quotedInbound.inlineImages[0].id === 102 &&
    quotedInbound.inlineImages[1].id === 104 &&
    quotedInbound.extraImageCount === 1,
  'Quoted preview should only keep safe raster images and compute extraImageCount'
);

// 首图加载失败时自动降级展示下一张可用图片
const quotedFallback = extractQuotedMessagePreview(
  {
    direction: 'outbound',
    account_name: 'Me',
    account_email: 'me@example.com',
    subject: '纯图消息',
    snippet: '',
    text_body: '',
    attachments: [
      { id: 102, filename: 'shot-1.png', content_type: 'image/png', size: 54000 },
      { id: 104, filename: 'shot-2.jpg', content_type: 'image/jpeg', size: 61000 },
    ],
  },
  { 102: true }
);
assert(
  quotedFallback.senderLabel === 'Me' &&
    quotedFallback.summaryText === '纯图消息' &&
    quotedFallback.inlineImages.length === 1 &&
    quotedFallback.inlineImages[0].id === 104 &&
    quotedFallback.extraImageCount === 0,
  'Failed first quoted image should fallback to next valid image and subject summary'
);

// 6. 待发视频缩略图分组（保序 mediaItems、独立 videoOrder、超大/失败降级）与引用视频预览
const vid1 = makeFile('PixPin_2026-12-08.mp4', 'video/mp4', 718_000);
const vid2 = makeFile('demo.mov', 'application/octet-stream', 1_200_000);
const hugeVid = makeFile(
  'too-big.mp4',
  'video/mp4',
  MAX_INLINE_VIDEO_PREVIEW_BYTES + 2048
);
const mixedWithVideo = [img1, vid1, pdf1, vid2, hugeVid];
const splitWithVideo = partitionOutgoingFiles(mixedWithVideo);
assert(
  splitWithVideo.imageItems.length === 1 &&
    splitWithVideo.videoItems.length === 2 &&
    splitWithVideo.videoItems[0].videoOrder === 1 &&
    splitWithVideo.videoItems[0].originalIndex === 1 &&
    splitWithVideo.videoItems[1].videoOrder === 2 &&
    splitWithVideo.videoItems[1].originalIndex === 3 &&
    splitWithVideo.mediaItems.length === 3 &&
    splitWithVideo.mediaItems[0].kind === 'image' &&
    splitWithVideo.mediaItems[1].kind === 'video' &&
    splitWithVideo.mediaItems[2].kind === 'video' &&
    splitWithVideo.fileItems.length === 2,
  'Outgoing files should split inline videos with consecutive videoOrder and preserve mediaItems order'
);

const degradedVideoOutgoing = partitionOutgoingFiles(
  mixedWithVideo,
  new Set([vid1])
);
assert(
  degradedVideoOutgoing.videoItems.length === 1 &&
    degradedVideoOutgoing.videoItems[0].file === vid2 &&
    degradedVideoOutgoing.videoItems[0].videoOrder === 1 &&
    degradedVideoOutgoing.fileItems.some(
      (item) => item.file === vid1 && item.originalIndex === 1
    ),
  'Failed outgoing video should gracefully fallback to fileItems'
);

const quotedVideo = extractQuotedMessagePreview({
  direction: 'outbound',
  account_name: 'HF',
  subject: '录屏反馈',
  snippet: '',
  text_body: '',
  attachments: [
    { id: 201, filename: 'PixPin_2026-12-08.mp4', content_type: 'video/mp4', size: 718000 },
    { id: 202, filename: 'shot.png', content_type: 'image/png', size: 42000 },
  ],
});
assert(
  quotedVideo.inlineVideos.length === 1 &&
    quotedVideo.inlineImages.length === 1 &&
    quotedVideo.inlineMedia.length === 2 &&
    quotedVideo.inlineMedia[0].id === 201 &&
    quotedVideo.extraMediaCount === 1,
  'Quoted preview should preserve video and image media order and compute extraMediaCount'
);

console.log('composeAttachments tests passed');
