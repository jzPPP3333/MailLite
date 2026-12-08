import assert from 'node:assert/strict';
import {
  extractClipboardFiles,
  inferMimeFromFilename,
  isVideoFile,
  MAX_OUTGOING_ATTACHMENT_BYTES,
  MAX_OUTGOING_ATTACHMENT_COUNT,
  resolveClipboardFilePaste,
  validateOutgoingAttachmentAddition,
  type ClipboardDataLike,
  type ClipboardItemLike,
} from '../src/utils/clipboardFiles.ts';

function makeFileItem(
  file: File,
  opts: { isDirectory?: boolean } = {}
): ClipboardItemLike {
  return {
    kind: 'file',
    type: file.type,
    getAsFile: () => file,
    webkitGetAsEntry: () =>
      opts.isDirectory ? { isDirectory: true } : { isDirectory: false },
  };
}

function makeClipboard(params: {
  items?: ClipboardItemLike[];
  files?: File[];
  textPlain?: string;
  textHtml?: string;
}): ClipboardDataLike {
  return {
    items: params.items ?? [],
    files: params.files ?? [],
    getData(format: string) {
      if (format === 'text/plain') return params.textPlain || '';
      if (format === 'text/html') return params.textHtml || '';
      return '';
    },
  };
}

const FIXED_NOW = new Date(2026, 11, 8, 13, 5, 9);

// 1. 粘贴 Windows / macOS 录屏视频文件（含 .mp4 / .mov / 无 MIME 的 .mkv）
{
  const mp4 = new File([new Uint8Array([0, 1, 2, 3])], 'screen-record.mp4', {
    type: 'video/mp4',
  });
  const mkv = new File([new Uint8Array([4, 5, 6])], 'bug-demo.mkv', {
    type: '',
  });
  const clip = makeClipboard({
    items: [makeFileItem(mp4), makeFileItem(mkv)],
    textPlain: 'screen-record.mp4\nbug-demo.mkv',
  });

  const resolved = resolveClipboardFilePaste(clip, {
    isBodyArea: false,
    now: FIXED_NOW,
  });
  assert.equal(resolved.files.length, 2);
  assert.equal(resolved.files[0].name, 'screen-record.mp4');
  assert.equal(resolved.files[0].type, 'video/mp4');
  assert.equal(resolved.files[1].name, 'bug-demo.mkv');
  assert.equal(resolved.files[1].type, 'video/x-matroska');
  assert.equal(isVideoFile(resolved.files[0]), true);
  assert.equal(isVideoFile(resolved.files[1]), true);
  assert.equal(
    resolved.shouldPreventDefault,
    true,
    'copying video files with filename text/plain must prevent pasting filenames into input'
  );
}

// 2. macOS Finder 复制视频时可能同时携带匿名图标 image.png：应保留真实视频、过滤系统图标
{
  const mov = new File([new Uint8Array(64)], '屏幕录制 2026-12-08.mov', {
    type: 'video/quicktime',
  });
  const finderIcon = new File([new Uint8Array(16)], 'image.png', {
    type: 'image/png',
  });
  const clip = makeClipboard({
    items: [makeFileItem(finderIcon), makeFileItem(mov)],
    textPlain: '屏幕录制 2026-12-08.mov',
  });

  const resolved = resolveClipboardFilePaste(clip, {
    isBodyArea: true,
    now: FIXED_NOW,
  });
  assert.equal(resolved.files.length, 1);
  assert.equal(resolved.files[0].name, '屏幕录制 2026-12-08.mov');
  assert.equal(resolved.files[0].type, 'video/quicktime');
  assert.equal(resolved.shouldPreventDefault, true);
}

// 3. 同时复制视频与真实命名图片文件时，两者均保留原文件名
{
  const mp4 = new File([new Uint8Array(32)], 'repro.mp4', { type: 'video/mp4' });
  const png = new File([new Uint8Array(32)], 'error-dialog.png', {
    type: 'image/png',
  });
  const clip = makeClipboard({
    items: [makeFileItem(mp4), makeFileItem(png)],
  });
  const files = extractClipboardFiles(clip, FIXED_NOW);
  assert.deepEqual(
    files.map((f) => f.name),
    ['repro.mp4', 'error-dialog.png']
  );
}

// 4. 兜底读取 clipboardData.files（部分 WebView 仅填充 files）
{
  const webm = new File([new Uint8Array(24)], 'capture.webm', {
    type: 'video/webm',
  });
  const clip = makeClipboard({
    items: [],
    files: [webm],
  });
  const files = extractClipboardFiles(clip, FIXED_NOW);
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'capture.webm');
  assert.equal(files[0].type, 'video/webm');
}

// 5. 纯内存截图（匿名 image.png）仍自动按时间戳命名
{
  const rawImg = new File([new Uint8Array(16)], 'image.png', {
    type: 'image/png',
  });
  const clip = makeClipboard({
    items: [makeFileItem(rawImg)],
  });
  const resolved = resolveClipboardFilePaste(clip, {
    isBodyArea: false,
    now: FIXED_NOW,
  });
  assert.equal(resolved.files.length, 1);
  assert.equal(resolved.files[0].name, 'screenshot-130509.png');
  assert.equal(resolved.shouldPreventDefault, true);
}

// 6. Excel / 网页富文本复制附带匿名兼容位图：单行输入框不误挂附件，仅粘贴纯文本
{
  const cellBitmap = new File([new Uint8Array(16)], 'image.png', {
    type: 'image/png',
  });
  const clip = makeClipboard({
    items: [makeFileItem(cellBitmap)],
    textPlain: 'user@example.com',
    textHtml: '<table><tr><td>user@example.com</td></tr></table>',
  });
  const inSingleLine = resolveClipboardFilePaste(clip, {
    isBodyArea: false,
    now: FIXED_NOW,
  });
  assert.equal(inSingleLine.files.length, 0);
  assert.equal(inSingleLine.shouldPreventDefault, false);

  const inBody = resolveClipboardFilePaste(clip, {
    isBodyArea: true,
    now: FIXED_NOW,
  });
  assert.equal(inBody.files.length, 1);
  assert.equal(inBody.shouldPreventDefault, false);
}

// 7. 跳过目录项避免损坏附件（即使 clipboardData.files 同时含该目录对象也不可回退绕过）
{
  const fakeDir = new File([], 'folder', { type: '' });
  const clip = makeClipboard({
    items: [makeFileItem(fakeDir, { isDirectory: true })],
    files: [fakeDir],
  });
  assert.equal(extractClipboardFiles(clip, FIXED_NOW).length, 0);
  const resolved = resolveClipboardFilePaste(clip, {
    isBodyArea: true,
    now: FIXED_NOW,
  });
  assert.equal(resolved.files.length, 0);
  assert.equal(resolved.shouldPreventDefault, false);

  // 7b. 目录与正常文件同时存在时，仅保留正常文件
  const normalPdf = new File([new Uint8Array([1, 2, 3])], 'spec.pdf', {
    type: 'application/pdf',
  });
  const mixedClip = makeClipboard({
    items: [makeFileItem(fakeDir, { isDirectory: true }), makeFileItem(normalPdf)],
    files: [fakeDir, normalPdf],
  });
  const mixedFiles = extractClipboardFiles(mixedClip, FIXED_NOW);
  assert.deepEqual(
    mixedFiles.map((f) => f.name),
    ['spec.pdf']
  );

  // 7c. items 仅包含 string 项、无任何 file 项时，仍允许回退 clipboardData.files
  const stringOnlyItem: ClipboardItemLike = {
    kind: 'string',
    type: 'text/plain',
    getAsFile: () => null,
  };
  const fallbackClip = makeClipboard({
    items: [stringOnlyItem],
    files: [normalPdf],
  });
  const fallbackFiles = extractClipboardFiles(fallbackClip, FIXED_NOW);
  assert.deepEqual(
    fallbackFiles.map((f) => f.name),
    ['spec.pdf']
  );
}

// 8. 附件 20MB 大小校验（单文件超限 & 累计超限）
{
  const limit = MAX_OUTGOING_ATTACHMENT_BYTES;
  const okVideo = new File([new Uint8Array(8 * 1024 * 1024)], 'part1.mp4', {
    type: 'video/mp4',
  });
  const hugeVideo = new File([new Uint8Array(limit + 1)], 'huge.mov', {
    type: 'video/quicktime',
  });
  const resSingle = validateOutgoingAttachmentAddition(
    [],
    [okVideo, hugeVideo],
    limit
  );
  assert.equal(resSingle.accepted.length, 1);
  assert.equal(resSingle.accepted[0].name, 'part1.mp4');
  assert.equal(resSingle.rejected.length, 1);
  assert.equal(resSingle.rejected[0].name, 'huge.mov');
  assert.equal(resSingle.reason, 'single_too_large');

  const secondVideo = new File([new Uint8Array(14 * 1024 * 1024)], 'part2.mp4', {
    type: 'video/mp4',
  });
  const resTotal = validateOutgoingAttachmentAddition(
    [okVideo],
    [secondVideo],
    limit
  );
  assert.equal(resTotal.accepted.length, 0);
  assert.equal(resTotal.rejected.length, 1);
  assert.equal(resTotal.reason, 'total_too_large');
}

// 9. 单封邮件最多 50 个附件上限 & 转发模式预扣减原信附件体积与个数
{
  assert.equal(MAX_OUTGOING_ATTACHMENT_COUNT, 50);
  const fiftyOne = Array.from({ length: 51 }, (_, i) => {
    return new File([new Uint8Array(8)], `att-${i + 1}.txt`, {
      type: 'text/plain',
    });
  });
  const resCount = validateOutgoingAttachmentAddition([], fiftyOne);
  assert.equal(resCount.accepted.length, 50);
  assert.equal(resCount.rejected.length, 1);
  assert.equal(resCount.rejected[0].name, 'att-51.txt');
  assert.equal(resCount.reason, 'too_many_files');

  // 转发模式预扣减体积：原信已占 15 MB，当前本地已有 2 MB，新增 4 MB 应超 20 MB，新增 2 MB 应通过
  const existing2MB = new File([new Uint8Array(2 * 1024 * 1024)], 'local.bin', {
    type: 'application/octet-stream',
  });
  const extra4MB = new File([new Uint8Array(4 * 1024 * 1024)], 'over.bin', {
    type: 'application/octet-stream',
  });
  const extra2MB = new File([new Uint8Array(2 * 1024 * 1024)], 'fit.bin', {
    type: 'application/octet-stream',
  });
  const resForwardBytes = validateOutgoingAttachmentAddition(
    [existing2MB],
    [extra4MB, extra2MB],
    MAX_OUTGOING_ATTACHMENT_BYTES,
    { extraExistingBytes: 15 * 1024 * 1024, extraExistingCount: 2 }
  );
  assert.deepEqual(
    resForwardBytes.accepted.map((f) => f.name),
    ['fit.bin']
  );
  assert.deepEqual(
    resForwardBytes.rejected.map((f) => f.name),
    ['over.bin']
  );
  assert.equal(resForwardBytes.reason, 'total_too_large');

  // 转发模式预扣减个数：原信 48 个 + 本地 1 个 = 49 个，新增 3 个应仅接受第 1 个、拒绝后 2 个
  const smallIncoming = [
    new File([new Uint8Array(4)], 'n1.txt', { type: 'text/plain' }),
    new File([new Uint8Array(4)], 'n2.txt', { type: 'text/plain' }),
    new File([new Uint8Array(4)], 'n3.txt', { type: 'text/plain' }),
  ];
  const resForwardCount = validateOutgoingAttachmentAddition(
    [existing2MB],
    smallIncoming,
    MAX_OUTGOING_ATTACHMENT_BYTES,
    { extraExistingBytes: 1024, extraExistingCount: 48 }
  );
  assert.deepEqual(
    resForwardCount.accepted.map((f) => f.name),
    ['n1.txt']
  );
  assert.deepEqual(
    resForwardCount.rejected.map((f) => f.name),
    ['n2.txt', 'n3.txt']
  );
  assert.equal(resForwardCount.reason, 'too_many_files');
}

// 10. 常见录屏扩展名 MIME 推断
assert.equal(inferMimeFromFilename('demo.MP4'), 'video/mp4');
assert.equal(inferMimeFromFilename('clip.mov'), 'video/quicktime');
assert.equal(inferMimeFromFilename('screen.webm'), 'video/webm');
assert.equal(inferMimeFromFilename('rec.avi'), 'video/x-msvideo');

console.log('clipboardFiles tests passed');
