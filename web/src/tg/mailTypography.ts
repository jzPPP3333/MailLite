/**
 * TeleMail (/tg) 邮件气泡阅读字号可读性托底与单列定宽信函自适应折行算法
 */

export const RICH_BODY_BASE_FONT_PX = 15;
export const ORIG_PAPER_BASE_FONT_PX = 14;

const FINE_PRINT_TAGS = new Set([
  'small',
  'sub',
  'sup',
  'footer',
  'code',
  'pre',
  'kbd',
  'samp',
  'figcaption',
]);

const FINE_PRINT_HINT_RE =
  /\b(?:footer|unsubscribe|unsub|copyright|disclaimer|fine[-_]?print|legal|caption|badge|pill|tag)\b/i;

export interface SubstantiveColumnMetric {
  hasReadableText: boolean;
  hasMeaningfulMedia: boolean;
  widthPx: number;
}

/**
 * 判断标签名或 class/id 是否属于页脚、免责声明、角标或代码等应保持原字号的辅助节点
 */
export function isFinePrintOrCodeContext(
  tagName: string,
  className = '',
  id = ''
): boolean {
  const tag = tagName.trim().toLowerCase();
  if (FINE_PRINT_TAGS.has(tag)) {
    return true;
  }
  if (className && FINE_PRINT_HINT_RE.test(className)) {
    return true;
  }
  if (id && FINE_PRINT_HINT_RE.test(id)) {
    return true;
  }
  return false;
}

/**
 * 计算智能富文本模式下需要温和托底放大的正文字号（px）：
 * - 13px ~ 14.9px（桌面时代邮件最常见的偏小硬编码主正文）-> 提升至 15px
 * - 12px ~ 12.9px（次级说明正文）-> 温和提升至 13.5px，保留与主正文的微层级差
 * - < 12px（刻意设置的版权/退订极小注释）或 >= 15px（已达标正文及各级标题）-> 返回 null 原样保留
 */
export function computeBoostedRichFontSizePx(computedPx: number): number | null {
  if (!Number.isFinite(computedPx)) return null;
  if (computedPx >= 13 && computedPx < RICH_BODY_BASE_FONT_PX - 0.05) {
    return RICH_BODY_BASE_FONT_PX;
  }
  if (computedPx >= 12 && computedPx < 13) {
    return 13.5;
  }
  return null;
}

/**
 * 当字号被托底放大后，判断原固定像素行高是否过紧（小于 1.48 倍字号），若过紧则放宽至 1.6
 */
export function shouldRelaxTightLineHeight(
  computedLineHeightPx: number,
  targetFontSizePx: number
): boolean {
  if (!Number.isFinite(computedLineHeightPx) || computedLineHeightPx <= 0) {
    return false;
  }
  return computedLineHeightPx < targetFontSizePx * 1.48;
}

/**
 * 判断表格行或横向 Flex/Grid 容器中的一组可见子列是否构成「不可强拆宽的多列宽版布局」：
 * - 空留白垫片列（无文字、无实质媒体且宽度 <= 56px，常见于传统邮件三列居中垫片 table）不计入实质列；
 * - 左小图标/头像列（<= 110px）+ 右主正文列的双列通知结构允许流式折行（返回 false）；
 * - >= 3 个实质内容列，或 >= 2 个宽度均 > 110px 的双栏并排卡片，判定为多列宽版布局（返回 true，保留 zoom 等比微缩）。
 */
export function isMultiColumnRowMetrics(
  cells: readonly SubstantiveColumnMetric[]
): boolean {
  const substantiveWidths: number[] = [];
  for (const cell of cells) {
    const isSpacer =
      !cell.hasReadableText && !cell.hasMeaningfulMedia && cell.widthPx <= 56;
    if (isSpacer) continue;
    if (cell.hasReadableText || cell.hasMeaningfulMedia) {
      substantiveWidths.push(cell.widthPx);
    }
  }

  if (substantiveWidths.length >= 3) {
    return true;
  }
  if (substantiveWidths.length === 2) {
    const sortedDesc = [...substantiveWidths].sort((a, b) => b - a);
    // 第二宽的实质列也超过 110px，说明是真正的双栏图文海报而非「小头像 + 正文」
    if (sortedDesc[1] > 110) {
      return true;
    }
  }
  return false;
}

/**
 * 在窄气泡流式折行时，收敛桌面邮件模板常见的超大左右内边距（如 padding: 0 56px），释放正文行宽
 */
export function clampOversizedHorizontalPadding(
  paddingPx: number,
  availWidthPx: number
): number | null {
  if (!Number.isFinite(paddingPx) || !Number.isFinite(availWidthPx)) {
    return null;
  }
  const limit = availWidthPx < 560 ? 20 : 28;
  if (paddingPx > limit + 4) {
    return limit;
  }
  return null;
}
