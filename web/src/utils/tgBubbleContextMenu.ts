export interface BubbleMenuPositionInput {
  anchorX: number;
  anchorY: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}

export interface BubbleMenuPoint {
  x: number;
  y: number;
}

/**
 * 计算气泡右键菜单的视口安全坐标：
 * 默认在指针右下方展开；若靠近右边缘或底边缘则优先向左/向上翻转（对标微信桌面端气泡菜单），最后做视口边距夹紧。
 */
export function computeBubbleContextMenuPosition({
  anchorX,
  anchorY,
  menuWidth,
  menuHeight,
  viewportWidth,
  viewportHeight,
  margin = 10,
}: BubbleMenuPositionInput): BubbleMenuPoint {
  const safeMargin = Math.max(4, margin);
  const w = Math.max(120, menuWidth);
  const h = Math.max(40, menuHeight);
  const vw = Math.max(w + safeMargin * 2, viewportWidth);
  const vh = Math.max(h + safeMargin * 2, viewportHeight);

  let x = anchorX + 2;
  if (x + w > vw - safeMargin) {
    const flippedX = anchorX - w - 2;
    x = flippedX >= safeMargin ? flippedX : vw - w - safeMargin;
  }
  x = Math.max(safeMargin, Math.min(x, vw - w - safeMargin));

  let y = anchorY + 2;
  if (y + h > vh - safeMargin) {
    const flippedY = anchorY - h - 2;
    y = flippedY >= safeMargin ? flippedY : vh - h - safeMargin;
  }
  y = Math.max(safeMargin, Math.min(y, vh - h - safeMargin));

  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * 仅提取安全可复制的超链接（http/https/mailto），过滤脚本伪协议与页内锚点。
 */
export function normalizeContextMenuLinkHref(rawHref?: string | null): string {
  const trimmed = (rawHref || '').trim();
  if (!trimmed) return '';
  if (/^(?:https?:\/\/|mailto:)/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

export interface BubbleCopyPayload {
  text: string;
  isSelection: boolean;
}

/**
 * 解析右键菜单的文本复制内容：若用户在气泡内框选了文字则优先复制选中内容，否则复制气泡纯文本正文或主题。
 */
export function resolveBubbleCopyPayload(params: {
  selectedText?: string;
  rawBody?: string;
  subject?: string;
}): BubbleCopyPayload {
  const sel = (params.selectedText || '').trim();
  if (sel) {
    return { text: sel, isSelection: true };
  }
  const fallback = (params.rawBody || '').trim() || (params.subject || '').trim();
  return { text: fallback, isSelection: false };
}

export interface VisibleBubbleMenuActionsInput {
  isLite: boolean;
  isOutbound: boolean;
  hasForwardHandler: boolean;
  hasHTML: boolean;
  hasOTPCode: boolean;
  hasSelectedText: boolean;
  hasCopyableBody: boolean;
  hasLinkHref: boolean;
}

export interface VisibleBubbleMenuActions {
  copySelection: boolean;
  copyLink: boolean;
  copyOTP: boolean;
  reply: boolean;
  forward: boolean;
  copyText: boolean;
  translate: boolean;
  openOriginal: boolean;
  toggleStar: boolean;
  toggleRead: boolean;
  bodyModeSegment: boolean;
  exportEml: boolean;
  deleteMessage: boolean;
}

/**
 * 按双版本（Lite 纯收件版 vs Full 完整版）与消息方向决策气泡右键菜单可见项。
 */
export function resolveVisibleBubbleMenuActions(
  input: VisibleBubbleMenuActionsInput
): VisibleBubbleMenuActions {
  return {
    copySelection: input.hasSelectedText,
    copyLink: input.hasLinkHref,
    copyOTP: input.hasOTPCode,
    reply: !input.isLite && !input.isOutbound,
    forward: !input.isLite && input.hasForwardHandler,
    copyText: !input.hasSelectedText && input.hasCopyableBody,
    translate: !input.isLite,
    openOriginal: true,
    toggleStar: true,
    toggleRead: !input.isOutbound,
    bodyModeSegment: input.hasHTML,
    exportEml: true,
    deleteMessage: true,
  };
}
