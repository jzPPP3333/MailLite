/**
 * 发件剪贴板粘贴文件提取与附件大小校验工具（支持视频录屏、图片、文档等任意文件）。
 *
 * 兼容要点：
 * 1. 不再仅限 `image/*`：完整支持从 Windows 资源管理器 / macOS 访达复制并粘贴视频（.mp4/.mov/.webm/.mkv 等）与任意文件；
 * 2. 当系统复制文件在 Chromium / WebView2 中 `file.type` 为空时，按扩展名自动补全标准 MIME；
 * 3. 保留磁盘文件的真实文件名（不再一律改名为 `screenshot-*.png`），仅对内存匿名截图/无名二进制按时间戳自动命名；
 * 4. 正确区分「复制真实磁盘文件（附带文件名 `text/plain` 或系统文件图标）」与「Excel/Word/网页复制富文本附带的兼容位图」；
 * 5. 与后端 20 MB 发件附件总大小限制对齐，在粘贴/拖拽/选文件时即时校验并给出清晰反馈。
 */

export const MAX_OUTGOING_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_OUTGOING_ATTACHMENT_COUNT = 50;

const EXT_TO_MIME: Record<string, string> = {
  // 视频格式（录屏与常见视频）
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  ogv: 'video/ogg',
  '3gp': 'video/3gpp',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  ts: 'video/mp2t',
  // 图片格式
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  // 音频格式
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  // 常见文档与压缩包
  pdf: 'application/pdf',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  txt: 'text/plain',
  log: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  xml: 'application/xml',
  md: 'text/markdown',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const MIME_TO_DEFAULT_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
  'video/x-ms-wmv': 'wmv',
  'video/ogg': 'ogv',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/mp4': 'm4a',
  'application/pdf': 'pdf',
};

/** 浏览器对纯内存截图或匿名剪贴板二进制自动生成的占位文件名 */
const GENERIC_CLIPBOARD_FILENAME_RE =
  /^(?:image|clipboard|pasted[-_ ]?image|blob|untitled|video)(?:\.[a-z0-9]+)?$/i;

export interface ClipboardItemLike {
  kind: string;
  type: string;
  getAsFile(): File | null;
  webkitGetAsEntry?: () => { isDirectory?: boolean } | null;
}

export interface ClipboardDataLike {
  items?: ArrayLike<ClipboardItemLike> | null;
  files?: ArrayLike<File> | null;
  getData?: (format: string) => string;
}

export interface ClipboardPasteResolution {
  /** 本次应作为附件添加的文件列表（为空表示不挂附件） */
  files: File[];
  /** 是否应调用 preventDefault() 阻止文件名文本被粘贴进输入框 */
  shouldPreventDefault: boolean;
}

export function inferMimeFromFilename(filename: string): string {
  const trimmed = (filename || '').trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0 || dot === trimmed.length - 1) return '';
  const ext = trimmed.slice(dot + 1).toLowerCase();
  return EXT_TO_MIME[ext] || '';
}

export function isVideoFile(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = (file.type || inferMimeFromFilename(file.name)).toLowerCase();
  return mime.startsWith('video/');
}

function isImageMimeOrName(name: string, mime: string): boolean {
  const effective = (mime || inferMimeFromFilename(name)).toLowerCase();
  return effective.startsWith('image/');
}

function isGenericClipboardName(name: string): boolean {
  const trimmed = (name || '').trim();
  if (!trimmed) return true;
  return GENERIC_CLIPBOARD_FILENAME_RE.test(trimmed);
}

function extensionFromMime(mime: string, fallback: string): string {
  const base = (mime || '').split(';')[0].trim().toLowerCase();
  if (MIME_TO_DEFAULT_EXT[base]) {
    return MIME_TO_DEFAULT_EXT[base];
  }
  const sub = (base.split('/')[1] || '')
    .toLowerCase()
    .replace('jpeg', 'jpg')
    .replace(/^x-/, '')
    .replace(/[^a-z0-9]/g, '');
  return sub || fallback;
}

function buildClipboardTimestamp(now: Date): string {
  return `${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes()
  ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
}

interface RawClipboardFile {
  file: File;
  effectiveMime: string;
  hasRealFilename: boolean;
  isImage: boolean;
}

function collectRawClipboardFiles(
  clipboardData: ClipboardDataLike | null
): RawClipboardFile[] {
  if (!clipboardData) return [];

  const collected: File[] = [];
  const items = clipboardData.items;
  let sawFileKindItem = false;

  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || item.kind !== 'file') continue;
      sawFileKindItem = true;
      try {
        const entry = item.webkitGetAsEntry?.();
        if (entry?.isDirectory) continue;
      } catch {
        // ignore WebView entry inspection errors
      }
      const f = item.getAsFile();
      if (f) {
        collected.push(f);
      }
    }
  }

  // 部分 WebView/浏览器仅填充 clipboardData.files，或在 items 中仅提供 string 项；
  // 若 items 已命中过 file 类型项（例如目录项已在上方被跳过），禁止回退 clipboardData.files 以免绕过目录过滤
  if (
    !sawFileKindItem &&
    collected.length === 0 &&
    clipboardData.files &&
    clipboardData.files.length > 0
  ) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      const f = clipboardData.files[i];
      if (f) {
        collected.push(f);
      }
    }
  }

  if (collected.length === 0) return [];

  const normalized: RawClipboardFile[] = collected.map((file) => {
    const rawMime = (file.type || '').trim();
    const inferredMime = inferMimeFromFilename(file.name);
    const effectiveMime =
      rawMime && rawMime !== 'application/octet-stream'
        ? rawMime
        : inferredMime || rawMime || 'application/octet-stream';
    const hasRealFilename = !isGenericClipboardName(file.name);
    const isImage = isImageMimeOrName(file.name, effectiveMime);
    return {
      file,
      effectiveMime,
      hasRealFilename,
      isImage,
    };
  });

  // macOS Finder 复制视频/文档时，剪贴板有时同时带入真实文件和系统文件图标（匿名 image/png）。
  // 当已存在真实非图片文件时，丢弃附带的匿名占位图片，避免莫名多出一张文件图标附件。
  const hasNonImageFile = normalized.some((item) => !item.isImage);
  if (hasNonImageFile) {
    return normalized.filter((item) => !item.isImage || item.hasRealFilename);
  }

  return normalized;
}

function finalizeClipboardFiles(
  items: RawClipboardFile[],
  now: Date = new Date()
): File[] {
  const stamp = buildClipboardTimestamp(now);
  const extracted: File[] = [];

  for (const item of items) {
    const { file, effectiveMime, hasRealFilename, isImage } = item;
    if (hasRealFilename) {
      if (file.type === effectiveMime) {
        extracted.push(file);
      } else {
        extracted.push(
          new File([file], file.name, {
            type: effectiveMime,
            lastModified: file.lastModified || now.getTime(),
          })
        );
      }
      continue;
    }

    const prefix = isImage
      ? 'screenshot'
      : effectiveMime.startsWith('video/')
      ? 'video'
      : 'attachment';
    const ext = extensionFromMime(
      effectiveMime,
      isImage ? 'png' : effectiveMime.startsWith('video/') ? 'mp4' : 'bin'
    );
    const suffix = extracted.length > 0 ? `-${extracted.length + 1}` : '';
    const filename = `${prefix}-${stamp}${suffix}.${ext}`;
    extracted.push(
      new File([file], filename, {
        type: effectiveMime,
        lastModified: file.lastModified || now.getTime(),
      })
    );
  }

  return extracted;
}

/**
 * 从剪贴板 DataTransfer 提取所有可附加的文件（图片截图、录屏视频、文档等）。
 */
export function extractClipboardFiles(
  clipboardData: ClipboardDataLike | null,
  now: Date = new Date()
): File[] {
  const raw = collectRawClipboardFiles(clipboardData);
  return finalizeClipboardFiles(raw, now);
}

/**
 * 判断 text/plain 是否仅是剪贴板所复制文件的文件名/文件路径列表（如 Finder / Explorer 复制文件时附带的纯文本）。
 */
function isPlainTextJustFileNames(
  plainText: string,
  items: RawClipboardFile[]
): boolean {
  const lines = plainText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > items.length) return false;

  const names = new Set(
    items.map((item) => (item.file.name || '').trim().toLowerCase()).filter(Boolean)
  );
  if (names.size === 0) return false;

  return lines.every((line) => {
    const normalized = line.replace(/^["']|["']$/g, '').replace(/\\/g, '/');
    const base = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
    return names.has(base);
  });
}

/**
 * 综合判断本次剪贴板粘贴是否应把文件挂为邮件附件以及是否阻止默认文本粘贴。
 *
 * 规则：
 * - 从系统文件管理器复制的视频、文档、真实磁盘图片文件：在弹窗/回复栏任意位置均直接挂为附件，
 *   且若 text/plain 为空或仅为文件名/路径，则阻止把文件名字符串粘进输入框；
 * - 从 Excel / Word / 网页复制的富文本（含 text/html + 非空 text/plain + 仅附带匿名兼容位图）：
 *   在单行输入框只粘纯文本不误挂位图；在正文区（allowRichTextAttachment=true 时）保留原有行为。
 */
export function resolveClipboardFilePaste(
  clipboardData: ClipboardDataLike | null,
  options: { isBodyArea: boolean; now?: Date }
): ClipboardPasteResolution {
  const raw = collectRawClipboardFiles(clipboardData);
  if (raw.length === 0) {
    return { files: [], shouldPreventDefault: false };
  }

  const plainText = clipboardData?.getData?.('text/plain') || '';
  const htmlText = clipboardData?.getData?.('text/html') || '';
  const hasPlainText = plainText.trim().length > 0;
  const hasHtml = htmlText.trim().length > 0;

  const hasNonImageFile = raw.some((item) => !item.isImage);
  const hasRealNamedFile = raw.some((item) => item.hasRealFilename);
  const plainTextIsFilenames =
    hasPlainText && isPlainTextJustFileNames(plainText, raw);

  // 典型的 Excel / Word / 网页复制文字附带兼容位图：有 html + 有非文件名纯文本 + 仅有匿名图片
  const isRichTextFallbackImage =
    hasHtml && hasPlainText && !plainTextIsFilenames && !hasNonImageFile && !hasRealNamedFile;

  if (isRichTextFallbackImage && !options.isBodyArea) {
    return { files: [], shouldPreventDefault: false };
  }

  const files = finalizeClipboardFiles(raw, options.now);

  // 复制真实磁盘文件或无纯文本时，阻止浏览器把文件名/路径粘到输入框里
  const shouldPreventDefault =
    !hasPlainText || plainTextIsFilenames || (hasNonImageFile && !hasHtml);

  return {
    files,
    shouldPreventDefault,
  };
}

export interface AttachmentAdditionValidation {
  accepted: File[];
  rejected: File[];
  reason: 'single_too_large' | 'total_too_large' | 'too_many_files' | null;
}

export interface AttachmentAdditionValidationOptions {
  maxCount?: number;
  extraExistingBytes?: number;
  extraExistingCount?: number;
}

/**
 * 按单文件大小、累计体积与最大附件个数上限校验新增附件，防止超限录屏/批量附件在点击发送时才被后端拒绝。
 */
export function validateOutgoingAttachmentAddition(
  existing: readonly File[],
  incoming: readonly File[],
  maxBytes: number = MAX_OUTGOING_ATTACHMENT_BYTES,
  options?: AttachmentAdditionValidationOptions
): AttachmentAdditionValidation {
  const maxCount = Math.max(
    1,
    Math.floor(options?.maxCount ?? MAX_OUTGOING_ATTACHMENT_COUNT)
  );
  const extraBytes = Math.max(0, options?.extraExistingBytes || 0);
  const extraCount = Math.max(0, Math.floor(options?.extraExistingCount || 0));

  let runningTotal =
    existing.reduce((sum, f) => sum + (f.size || 0), 0) + extraBytes;
  let runningCount = existing.length + extraCount;
  const accepted: File[] = [];
  const rejected: File[] = [];
  let reason: 'single_too_large' | 'total_too_large' | 'too_many_files' | null =
    null;

  for (const file of incoming) {
    if (runningCount >= maxCount) {
      rejected.push(file);
      if (!reason) reason = 'too_many_files';
      continue;
    }
    const size = file.size || 0;
    if (size > maxBytes) {
      rejected.push(file);
      if (!reason) reason = 'single_too_large';
      continue;
    }
    if (runningTotal + size > maxBytes) {
      rejected.push(file);
      if (!reason) reason = 'total_too_large';
      continue;
    }
    accepted.push(file);
    runningTotal += size;
    runningCount += 1;
  }

  return { accepted, rejected, reason };
}
