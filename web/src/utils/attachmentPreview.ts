export type AttachmentPreviewKind = 'image' | 'video' | 'pdf';

/** 附件图片/视频缩略图自定义高度范围与默认值（px） */
export const ATTACHMENT_THUMB_HEIGHT_MIN = 40;
export const ATTACHMENT_THUMB_HEIGHT_MAX = 200;
export const ATTACHMENT_THUMB_HEIGHT_DEFAULT = 78;
export const ATTACHMENT_THUMB_HEIGHT_STEP = 2;

export type AttachmentThumbPresetKey = 'compact' | 'standard' | 'large';

export interface AttachmentThumbPreset {
  key: AttachmentThumbPresetKey;
  height: number;
}

export const ATTACHMENT_THUMB_HEIGHT_PRESETS: readonly AttachmentThumbPreset[] = [
  { key: 'compact', height: 48 },
  { key: 'standard', height: ATTACHMENT_THUMB_HEIGHT_DEFAULT },
  { key: 'large', height: 128 },
] as const;

export type AttachmentThumbVariant =
  | 'bubble-tray'
  | 'card-inline'
  | 'detail'
  | 'inspector';

export interface AttachmentThumbMetrics {
  /** 实际渲染像素高度 */
  height: number;
  /** 图片最小宽度（防止细长竖图缩成细缝） */
  minWidth: number;
  /** 图片最大宽度（约 16:9 封顶，避免超宽全景图撑爆气泡） */
  maxWidth: number;
  /** 图片加载前的骨架占位宽度 */
  skeletonWidth: number;
  /** 视频缩略图固定宽度（约 16:10 比例） */
  videoWidth: number;
  /** 卡片圆角半径（px） */
  borderRadius: number;
  /** 三栏详情头部附件容器的最大高度（最多展示约两行后滚动） */
  detailListMaxHeight: number;
  /** 高度较小时启用更紧凑的角标与右上角下载按钮 */
  compactOverlay: boolean;
  /** 匹配缩略图高度的视频播放按钮视觉尺寸档位 */
  videoThumbVariant: 'compose' | 'detail' | 'bubble';
}

/**
 * 归一化用户自定义的附件缩略图高度（px），
 * 非法或缺失输入回退默认值 78px，合法数值取整并限制在 [40, 200] 安全区间。
 */
export function normalizeAttachmentThumbHeight(raw: unknown): number {
  if (raw === null || raw === undefined) {
    return ATTACHMENT_THUMB_HEIGHT_DEFAULT;
  }
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
      ? Number(raw.trim())
      : NaN;
  if (!Number.isFinite(num)) {
    return ATTACHMENT_THUMB_HEIGHT_DEFAULT;
  }
  const rounded = Math.round(num);
  if (rounded < ATTACHMENT_THUMB_HEIGHT_MIN) {
    return ATTACHMENT_THUMB_HEIGHT_MIN;
  }
  if (rounded > ATTACHMENT_THUMB_HEIGHT_MAX) {
    return ATTACHMENT_THUMB_HEIGHT_MAX;
  }
  return rounded;
}

/**
 * 判断当前高度是否命中内置快捷预设档位，否则归为自定义数值。
 */
export function resolveAttachmentThumbPresetKey(
  height: number
): AttachmentThumbPresetKey | 'custom' {
  const normalized = normalizeAttachmentThumbHeight(height);
  const hit = ATTACHMENT_THUMB_HEIGHT_PRESETS.find((p) => p.height === normalized);
  return hit ? hit.key : 'custom';
}

/**
 * 供 ⌘K 命令面板快速循环切换缩略图高度预设（紧凑 48px -> 标准 78px -> 清晰 128px）。
 */
export function cycleAttachmentThumbHeightPreset(currentHeight: number): number {
  const h = normalizeAttachmentThumbHeight(currentHeight);
  if (h < 64) return 78;
  if (h < 104) return 128;
  return 48;
}

/**
 * 根据用户自定义高度与展示场景，联动推导宽高边界、圆角、骨架宽度与视频尺寸，
 * 确保超小定位图（40~56px）不被角标遮挡，大尺寸缩略图（120~200px）也不撑破容器。
 */
export function computeAttachmentThumbMetrics(
  rawHeight: number,
  variant: AttachmentThumbVariant
): AttachmentThumbMetrics {
  const baseHeight = normalizeAttachmentThumbHeight(rawHeight);
  const height =
    variant === 'inspector'
      ? Math.max(52, Math.min(144, baseHeight))
      : baseHeight;

  const minWidth = height;
  const maxWidth = Math.min(360, Math.round(height * 1.75));
  const skeletonWidth = Math.round(height * 1.08);
  const videoWidth = Math.min(320, Math.round(height * 1.6));
  const borderRadius =
    height <= 56 ? 10 : variant === 'detail' ? 12 : 14;
  const detailListMaxHeight = Math.min(360, height * 2 + 20);
  const compactOverlay = height < 56;
  const videoThumbVariant: 'compose' | 'detail' | 'bubble' =
    height < 60 ? 'compose' : height >= 136 ? 'bubble' : 'detail';

  return {
    height,
    minWidth,
    maxWidth,
    skeletonWidth,
    videoWidth,
    borderRadius,
    detailListMaxHeight,
    compactOverlay,
    videoThumbVariant,
  };
}

export interface AttachmentTraySizing {
  /** 是否占满父容器全宽（三栏详情与卡片内联占满可用宽度，气泡托盘保持贴合内容） */
  fillWidth: boolean;
  /** 视频卡片宽度 CSS 表达式 */
  videoWidthCss: string;
  /** 图片卡片最小宽度 CSS 表达式 */
  imageMinWidthCss: string;
  /** 图片卡片最大宽度 CSS 表达式 */
  imageMaxWidthCss: string;
  /** 图片加载骨架宽度 CSS 表达式 */
  imageSkeletonWidthCss: string;
}

/**
 * 计算不同展示变体下的附件托盘宽度约束：
 * - `detail` / `card-inline`：父容器撑满全宽（`w-full`），使用 `min(100%, Npx)` 防止极窄分栏横向溢出；
 * - `bubble-tray`：外层处于 shrink-to-fit 右/左对齐气泡环境，子项严禁混入 `%` 宽度约束，
 *   改用视口绝对表达式 `min(calc(100vw - 48px), Npx)`，避免浏览器在固有宽度阶段将竖图压成单列或将超宽图虚撑至 540px。
 */
export function resolveAttachmentTraySizing(
  metrics: Pick<
    AttachmentThumbMetrics,
    'minWidth' | 'maxWidth' | 'skeletonWidth' | 'videoWidth'
  >,
  variant: Exclude<AttachmentThumbVariant, 'inspector'>
): AttachmentTraySizing {
  const fillWidth = variant !== 'bubble-tray';
  const clampBound = fillWidth ? '100%' : 'calc(100vw - 48px)';

  return {
    fillWidth,
    videoWidthCss: `min(${clampBound}, ${metrics.videoWidth}px)`,
    imageMinWidthCss: `min(${clampBound}, ${metrics.minWidth}px)`,
    imageMaxWidthCss: `min(${clampBound}, ${metrics.maxWidth}px)`,
    imageSkeletonWidthCss: `min(${clampBound}, ${metrics.skeletonWidth}px)`,
  };
}

/**
 * 单张内联直显图片体积安全上限（15 MB），避免极端巨型未压缩位图拖慢列表滚动与带宽。
 * 超过此体积的图片仍保留文件卡片并支持点击弹窗预览或下载。
 */
export const MAX_INLINE_IMAGE_PREVIEW_BYTES = 15 * 1024 * 1024;

/**
 * 单个内联直显视频缩略图体积安全上限（25 MB），避免极端超大视频在消息流中自动探测元数据时拖慢带宽。
 * 超过此体积的视频仍保留文件卡片并支持点击弹窗播放或下载。
 */
export const MAX_INLINE_VIDEO_PREVIEW_BYTES = 25 * 1024 * 1024;

export interface AttachmentPreviewMeta {
  filename?: string | null;
  content_type?: string | null;
  size?: number | null;
}

const SAFE_IMAGE_MIME_RE =
  /^image\/(png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)$/i;

const SAFE_IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i;

const SAFE_VIDEO_MIME_RE = /^video\/(mp4|webm|quicktime|ogg|x-m4v)$/i;

const SAFE_VIDEO_EXT_RE = /\.(mp4|m4v|webm|mov|ogv)$/i;

/**
 * 判断附件是否支持内置安全预览（光栅图片、浏览器原生常见视频或 PDF）。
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

  if (SAFE_VIDEO_MIME_RE.test(baseCt)) {
    return 'video';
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
    if (SAFE_VIDEO_EXT_RE.test(fname)) {
      return 'video';
    }
  }

  return null;
}

/**
 * 判断附件是否应在消息卡片/气泡中直接内联显示图片缩略图：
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
 * 判断附件是否应在消息卡片/气泡/待发附件条中直接内联显示视频封面缩略图：
 * - 仅限浏览器原生高兼容视频格式（MP4/M4V/WebM/MOV/OGV）；
 * - 仅当明确已知正数体积且不超过 25 MB 时允许自动内联探测首帧；
 * - 未知大小（`size <= 0` 或缺失）与超过 25 MB 的超大视频统一回退为紧凑文件卡片，待用户主动点击加载或下载。
 */
export function shouldInlineVideoAttachment(
  att: AttachmentPreviewMeta
): boolean {
  if (getAttachmentPreviewKind(att) !== 'video') {
    return false;
  }
  const size = typeof att.size === 'number' ? att.size : 0;
  return size > 0 && size <= MAX_INLINE_VIDEO_PREVIEW_BYTES;
}

/**
 * 判断附件是否可内联展示视觉媒体缩略图（图片或视频）。
 */
export function shouldInlineMediaAttachment(
  att: AttachmentPreviewMeta
): boolean {
  return shouldInlineDisplayAttachment(att) || shouldInlineVideoAttachment(att);
}

/**
 * 为 `<video preload="metadata">` 附加 `#t=0.001` 媒体片段锚点，
 * 促使 Safari / macOS WKWebView 与 Chromium 主动解码并绘制首帧画面而非空白黑框。
 * 协议白名单：仅放行同源相对路径（单 `/` 开头且非 `//` / `/\`）或 `blob:` 本地对象 URL，
 * 其余非法或外部协议一律返回空字符串以触发调用方降级。
 */
export function buildVideoPosterSrc(url: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) {
    return '';
  }
  const isSameOriginRelative =
    trimmed.startsWith('/') &&
    !trimmed.startsWith('//') &&
    !trimmed.startsWith('/\\');
  const isBlobUrl = /^blob:\S+/i.test(trimmed);
  if (!isSameOriginRelative && !isBlobUrl) {
    return '';
  }
  if (trimmed.includes('#')) {
    return trimmed;
  }
  return `${trimmed}#t=0.001`;
}

/**
 * 将视频时长（秒）格式化为紧凑时钟字符串（如 `0:08`、`2:15`、`1:04:09`）。
 */
export function formatMediaDuration(seconds?: number | null): string {
  if (
    typeof seconds !== 'number' ||
    !Number.isFinite(seconds) ||
    seconds <= 0
  ) {
    return '';
  }
  const totalSec = Math.max(1, Math.round(seconds));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const secStr = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${secStr}`;
  }
  return `${mins}:${secStr}`;
}

/**
 * 将附件列表拆分为：
 * - `inlineImages`：可直显的光栅图片
 * - `inlineVideos`：可直显首帧缩略图的视频
 * - `inlineMedia`：按原附件顺序保序排列的图片 + 视频混合列表
 * - `fileAttachments`：紧凑文件卡片（含 PDF、文档、压缩包、超大媒体及解码失败降级项）
 */
export function partitionMessageAttachments<
  T extends AttachmentPreviewMeta & { id: number },
>(
  attachments: readonly T[],
  failedMediaIds?: Readonly<Record<number, boolean>>
): {
  inlineImages: T[];
  inlineVideos: T[];
  inlineMedia: T[];
  fileAttachments: T[];
} {
  const inlineImages: T[] = [];
  const inlineVideos: T[] = [];
  const inlineMedia: T[] = [];
  const fileAttachments: T[] = [];

  for (const att of attachments) {
    if (!failedMediaIds?.[att.id] && shouldInlineDisplayAttachment(att)) {
      inlineImages.push(att);
      inlineMedia.push(att);
    } else if (!failedMediaIds?.[att.id] && shouldInlineVideoAttachment(att)) {
      inlineVideos.push(att);
      inlineMedia.push(att);
    } else {
      fileAttachments.push(att);
    }
  }

  return { inlineImages, inlineVideos, inlineMedia, fileAttachments };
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

/**
 * 过滤掉邮件正文中已通过 cid 内联引用的图片资源，仅保留面向用户展示的独立附件。
 */
export function filterVisibleMessageAttachments<
  T extends { is_inline?: boolean },
>(attachments: readonly T[] | undefined | null): T[] {
  if (!attachments || attachments.length === 0) {
    return [];
  }
  return attachments.filter((att) => !att.is_inline);
}

export interface BubbleTextShellInput {
  isOutbound: boolean;
  subject?: string | null;
  isRepeatedSubject: boolean;
  showNativeRich: boolean;
  displayedText?: string | null;
  isLongText: boolean;
  transErr?: string | null;
  otpCode?: string | null;
  hasSmartActionLink: boolean;
  hideInlineOTPActions?: boolean;
  hasExternalAttachments: boolean;
}

export interface BubbleTextShellState {
  /** 气泡内部除主题和外置附件外，是否包含实际正文、报错或内联操作卡片 */
  hasInnerBody: boolean;
  /** 是否渲染气泡顶部主题行 */
  showSubjectHeader: boolean;
  /** 主题行下方是否需要绘制底部分割线 */
  showSubjectDivider: boolean;
  /** 是否渲染文字气泡外壳（纯附件且折叠重复主题时隐藏多余空壳） */
  showTextBubble: boolean;
}

/**
 * 计算 zcode 风格外置附件布局下，消息文字气泡外壳的显隐与分割线状态：
 * - 附件外置在文字气泡正下方时，避免纯附件消息或仅主题消息渲染空壳或悬空分割线；
 * - 若一条消息既无外置附件又无正文，仍保留气泡外壳用于呈现主题/无主题兜底。
 */
export function resolveBubbleTextShellState(
  input: BubbleTextShellInput
): BubbleTextShellState {
  const hasInnerBody = Boolean(
    input.showNativeRich ||
      (input.displayedText && input.displayedText.trim()) ||
      input.isLongText ||
      (input.transErr && input.transErr.trim()) ||
      (!input.hideInlineOTPActions &&
        (Boolean(input.otpCode) || input.hasSmartActionLink))
  );

  const hasSubjectText = Boolean(input.subject && input.subject.trim());
  const showSubjectHeader = input.isOutbound
    ? !input.isRepeatedSubject && hasSubjectText
    : !input.isRepeatedSubject;

  const showSubjectDivider = showSubjectHeader && hasInnerBody;
  const showTextBubble =
    hasInnerBody || showSubjectHeader || !input.hasExternalAttachments;

  return {
    hasInnerBody,
    showSubjectHeader,
    showSubjectDivider,
    showTextBubble,
  };
}

export type AttachmentIconTone =
  | 'pdf'
  | 'spreadsheet'
  | 'document'
  | 'archive'
  | 'image'
  | 'video'
  | 'audio'
  | 'code'
  | 'generic';

export interface AttachmentChipMeta {
  tone: AttachmentIconTone;
  extLabel: string;
  iconColorCls: string;
}

const PDF_EXT_SET = new Set(['PDF']);
const SPREADSHEET_EXT_SET = new Set(['XLS', 'XLSX', 'CSV', 'ODS', 'NUMBERS']);
const DOCUMENT_EXT_SET = new Set([
  'DOC',
  'DOCX',
  'RTF',
  'TXT',
  'MD',
  'PAGES',
  'ODT',
  'PPT',
  'PPTX',
  'KEY',
]);
const ARCHIVE_EXT_SET = new Set([
  'ZIP',
  'RAR',
  '7Z',
  'TAR',
  'GZ',
  'TGZ',
  'BZ2',
  'XZ',
  'DMG',
]);
const IMAGE_EXT_SET = new Set([
  'PNG',
  'JPG',
  'JPEG',
  'WEBP',
  'GIF',
  'SVG',
  'BMP',
  'AVIF',
  'ICO',
  'HEIC',
]);
const VIDEO_EXT_SET = new Set(['MP4', 'M4V', 'MOV', 'WEBM', 'OGV', 'MKV', 'AVI']);
const AUDIO_EXT_SET = new Set(['MP3', 'WAV', 'M4A', 'AAC', 'FLAC', 'OGG', 'OPUS']);
const CODE_EXT_SET = new Set([
  'JSON',
  'XML',
  'YAML',
  'YML',
  'HTML',
  'HTM',
  'CSS',
  'JS',
  'TS',
  'PY',
  'GO',
  'SH',
  'SQL',
  'EML',
  'ICS',
]);

/**
 * 解析附件的语义化文件类型、后缀短标与图标色阶，
 * 供 zcode 单行圆角药丸（气泡外置/卡片/详情/写信待发条）统一渲染语义化彩色图标。
 */
export function resolveAttachmentChipMeta(
  filename?: string | null,
  contentType?: string | null
): AttachmentChipMeta {
  const cleanName = (filename || '').trim();
  const ct = (contentType || '').trim().toLowerCase().split(';')[0].trim();
  const dotIdx = cleanName.lastIndexOf('.');
  const rawExt =
    dotIdx > 0 && dotIdx < cleanName.length - 1
      ? cleanName.slice(dotIdx + 1).slice(0, 6).toUpperCase()
      : '';

  if (PDF_EXT_SET.has(rawExt) || ct === 'application/pdf') {
    return {
      tone: 'pdf',
      extLabel: 'PDF',
      iconColorCls: 'text-[#e13c39] dark:text-[#fb7185]',
    };
  }
  if (
    SPREADSHEET_EXT_SET.has(rawExt) ||
    ct.includes('spreadsheet') ||
    ct.includes('excel') ||
    ct === 'text/csv'
  ) {
    return {
      tone: 'spreadsheet',
      extLabel: rawExt || 'XLS',
      iconColorCls: 'text-[#16a34a] dark:text-[#4ade80]',
    };
  }
  if (
    ARCHIVE_EXT_SET.has(rawExt) ||
    ct.includes('zip') ||
    ct.includes('compressed') ||
    ct.includes('archive') ||
    ct.includes('tar')
  ) {
    return {
      tone: 'archive',
      extLabel: rawExt || 'ZIP',
      iconColorCls: 'text-[#d97706] dark:text-[#fbbf24]',
    };
  }
  if (IMAGE_EXT_SET.has(rawExt) || ct.startsWith('image/')) {
    return {
      tone: 'image',
      extLabel: rawExt || 'IMG',
      iconColorCls: 'text-[#0284c7] dark:text-[#38bdf8]',
    };
  }
  if (VIDEO_EXT_SET.has(rawExt) || ct.startsWith('video/')) {
    return {
      tone: 'video',
      extLabel: rawExt || 'VID',
      iconColorCls: 'text-[#7c3aed] dark:text-[#a78bfa]',
    };
  }
  if (AUDIO_EXT_SET.has(rawExt) || ct.startsWith('audio/')) {
    return {
      tone: 'audio',
      extLabel: rawExt || 'AUD',
      iconColorCls: 'text-[#0d9488] dark:text-[#2dd4bf]',
    };
  }
  if (
    DOCUMENT_EXT_SET.has(rawExt) ||
    ct.includes('wordprocessing') ||
    ct.includes('msword') ||
    ct.includes('presentation') ||
    ct === 'text/plain' ||
    ct === 'text/markdown'
  ) {
    return {
      tone: 'document',
      extLabel: rawExt || 'DOC',
      iconColorCls: 'text-[#2563eb] dark:text-[#60a5fa]',
    };
  }
  if (
    CODE_EXT_SET.has(rawExt) ||
    ct.includes('json') ||
    ct.includes('xml') ||
    ct.startsWith('text/')
  ) {
    return {
      tone: 'code',
      extLabel: rawExt || 'CODE',
      iconColorCls: 'text-[#475569] dark:text-[#94a3b8]',
    };
  }

  return {
    tone: 'generic',
    extLabel: rawExt || 'FILE',
    iconColorCls: 'text-[#64748b] dark:text-tg-muted',
  };
}
