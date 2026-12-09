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
  hasReplyTarget?: boolean;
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
  jumpToReplyTarget: boolean;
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
    jumpToReplyTarget: Boolean(input.hasReplyTarget),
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

export interface MenuContainerLike {
  contains?: (node: Node | null) => boolean;
}

/**
 * 判断事件目标是否位于右键菜单元素自身或其后代节点内。
 * 兼容 window / document 等非 Node EventTarget，防止直接调用 contains 抛出 TypeError。
 */
export function isEventTargetInsideMenu(
  target: EventTarget | null | undefined,
  menuEl: MenuContainerLike | null | undefined
): boolean {
  if (!menuEl || !target) return false;
  if (target === (menuEl as unknown as EventTarget)) return true;
  if (typeof Node !== 'undefined' && !(target instanceof Node)) {
    return false;
  }
  try {
    return Boolean(menuEl.contains?.(target as Node));
  } catch {
    return false;
  }
}

/**
 * 判断 scroll / wheel 事件是否应关闭右键菜单：
 * 菜单自身内部滚动（如矮窗口下 max-h-[82vh] overflow-y-auto）必须放行，仅菜单外部滚动时关闭。
 */
export function shouldDismissBubbleMenuOnScroll(
  target: EventTarget | null | undefined,
  menuEl: MenuContainerLike | null | undefined
): boolean {
  return !isEventTargetInsideMenu(target, menuEl);
}

export interface KeyDownDismissEventLike {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * 判断键盘事件是否应关闭右键菜单：IME 组合输入态（isComposing / keyCode === 229）一律放行。
 */
export function shouldDismissBubbleMenuOnKeyDown(
  ev: KeyDownDismissEventLike
): boolean {
  if (ev.isComposing || ev.keyCode === 229) return false;
  return ev.key === 'Escape';
}

interface EditableCandidateNodeLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

const EDITABLE_CONTEXT_SELECTOR =
  'input, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';

function isSingleNodeEditable(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as EditableCandidateNodeLike;
  const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea') return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function') {
    const ce = el.getAttribute('contenteditable');
    if (ce !== null) {
      const normalized = ce.trim().toLowerCase();
      if (normalized === '' || normalized === 'true' || normalized === 'plaintext-only') {
        return true;
      }
    }
  }
  if (typeof el.closest === 'function') {
    try {
      if (el.closest(EDITABLE_CONTEXT_SELECTOR)) return true;
    } catch {
      // ignore selector errors on mock/non-standard nodes
    }
  }
  return false;
}

/**
 * 判断右键或触摸落点是否位于原生表单或可编辑区域（input / textarea / contenteditable），
 * 若命中则放行浏览器原生右键菜单（同时穿透 ShadowDOM composedPath）。
 */
export function isEditableContextMenuTarget(
  target: EventTarget | null | undefined,
  composedPath?: ReadonlyArray<EventTarget> | null
): boolean {
  if (composedPath && composedPath.length > 0) {
    for (let i = 0; i < composedPath.length; i++) {
      if (isSingleNodeEditable(composedPath[i])) {
        return true;
      }
    }
  }
  return isSingleNodeEditable(target);
}

export interface StaticRangeLike {
  collapsed?: boolean;
  startContainer: Node;
  startOffset: number;
  endContainer: Node;
  endOffset: number;
}

export interface SelectionWithComposedRangesLike {
  anchorNode?: Node | null;
  toString: () => string;
  getComposedRanges?: (
    ...args: Array<unknown>
  ) => ReadonlyArray<StaticRangeLike> | null | undefined;
}

export interface ShadowRootSelectionLike {
  host?: Node | null;
  contains: (node: Node | null) => boolean;
  getSelection?: () => { anchorNode?: Node | null; toString: () => string } | null;
}

export interface BubbleRootElementLike {
  shadowRoot?: ShadowRootSelectionLike | null;
  contains: (node: Node | null) => boolean;
  querySelectorAll: (
    selector: string
  ) => ArrayLike<{ shadowRoot?: ShadowRootSelectionLike | null }>;
}

export interface SelectionWindowLike {
  getSelection?: () => SelectionWithComposedRangesLike | null;
}

export interface SelectionDocumentLike {
  createRange?: () => {
    setStart: (node: Node, offset: number) => void;
    setEnd: (node: Node, offset: number) => void;
    toString: () => string;
  };
}

function readTextFromStaticRangeInShadow(
  sr: ShadowRootSelectionLike,
  staticRange: StaticRangeLike | null | undefined,
  doc?: SelectionDocumentLike | null
): string {
  if (!staticRange || staticRange.collapsed) return '';
  const { startContainer, startOffset, endContainer, endOffset } = staticRange;
  if (!startContainer || !endContainer) return '';
  if (!sr.contains(startContainer)) return '';
  if (endContainer !== startContainer && !sr.contains(endContainer)) return '';

  if (doc && typeof doc.createRange === 'function') {
    try {
      const liveRange = doc.createRange();
      liveRange.setStart(startContainer, startOffset);
      liveRange.setEnd(endContainer, endOffset);
      const text = liveRange.toString().trim();
      if (text) return text;
    } catch {
      // 回退到单节点文本切片
    }
  }

  if (
    startContainer === endContainer &&
    typeof startContainer.textContent === 'string'
  ) {
    const start = Math.max(0, Math.min(startOffset, endOffset));
    const end = Math.max(startOffset, endOffset);
    return startContainer.textContent.slice(start, end).trim();
  }
  return '';
}

function extractTextFromComposedRanges(
  winSel: SelectionWithComposedRangesLike,
  sr: ShadowRootSelectionLike,
  doc?: SelectionDocumentLike | null
): string {
  if (typeof winSel.getComposedRanges !== 'function') return '';
  const attempts: Array<() => ReadonlyArray<StaticRangeLike> | null | undefined> = [
    // Safari 17+ / WKWebView 位置参数签名：getComposedRanges(sr)
    () => winSel.getComposedRanges?.(sr),
    // 新版 W3C 规范对象参数签名：getComposedRanges({ shadowRoots: [sr] })
    () => winSel.getComposedRanges?.({ shadowRoots: [sr] }),
  ];

  for (const invoke of attempts) {
    let ranges: ReadonlyArray<StaticRangeLike> | null | undefined;
    try {
      ranges = invoke();
    } catch {
      continue;
    }
    if (!ranges || ranges.length === 0) continue;
    for (let i = 0; i < ranges.length; i++) {
      const extracted = readTextFromStaticRangeInShadow(sr, ranges[i], doc);
      if (extracted) return extracted;
    }
  }
  return '';
}

/**
 * 提取指定消息气泡内的选中文本：
 * 1. Chromium 非标准 shadowRoot.getSelection() 严格校验 anchorNode 归属当前 ShadowRoot，杜绝跨气泡/输入框串扰；
 * 2. Safari 17+ / macOS WKWebView 通过 window.getSelection().getComposedRanges(sr) 还原 ShadowDOM 内选区；
 * 3. 普通 Light DOM 选区校验 anchorNode 归属当前消息气泡或其 ShadowHost。
 */
export function extractBubbleSelectedText(
  msgRootEl: BubbleRootElementLike | null | undefined,
  win?: SelectionWindowLike | null,
  doc?: SelectionDocumentLike | null
): string {
  const effectiveWin =
    win !== undefined
      ? win
      : typeof window !== 'undefined'
      ? (window as unknown as SelectionWindowLike)
      : null;
  const effectiveDoc =
    doc !== undefined
      ? doc
      : typeof document !== 'undefined'
      ? (document as unknown as SelectionDocumentLike)
      : null;

  if (!msgRootEl || !effectiveWin) return '';

  const winSel = effectiveWin.getSelection?.() || null;

  const shadowRoots: ShadowRootSelectionLike[] = [];
  if (msgRootEl.shadowRoot) {
    shadowRoots.push(msgRootEl.shadowRoot);
  }
  const descendants = msgRootEl.querySelectorAll('*');
  for (let i = 0; i < descendants.length; i++) {
    const sr = descendants[i]?.shadowRoot;
    if (sr) shadowRoots.push(sr);
  }

  for (let i = 0; i < shadowRoots.length; i++) {
    const sr = shadowRoots[i];
    const srSel = sr.getSelection?.();
    if (srSel && srSel.anchorNode && sr.contains(srSel.anchorNode)) {
      const srText = srSel.toString().trim();
      if (srText) {
        return srText;
      }
    }
    if (winSel) {
      const composedText = extractTextFromComposedRanges(winSel, sr, effectiveDoc);
      if (composedText) {
        return composedText;
      }
    }
  }

  const rawSel = winSel?.toString().trim() || '';
  if (rawSel && winSel?.anchorNode) {
    const anchor = winSel.anchorNode;
    const rootNode = anchor.getRootNode?.() as
      | (Node & { host?: Node | null })
      | null
      | undefined;
    const inMsg =
      msgRootEl.contains(anchor) ||
      Boolean(
        rootNode &&
          rootNode !== anchor &&
          rootNode.host &&
          msgRootEl.contains(rootNode.host)
      );
    if (inMsg) {
      return rawSel;
    }
  }

  return '';
}

/**
 * 判断转发气泡邮件前是否需要先向后端补拉完整邮件详情（纯文本或 HTML 任意一项被截断且尚未缓存时触发）。
 */
export function shouldFetchFullDetailForForward(
  msg: { id: number; text_truncated?: boolean; html_truncated?: boolean },
  fullTextById: Readonly<Record<number, string>>,
  fullHTMLById: Readonly<Record<number, string>>
): boolean {
  const needText = Boolean(
    msg.text_truncated && fullTextById[msg.id] === undefined
  );
  const needHTML = Boolean(
    msg.html_truncated && fullHTMLById[msg.id] === undefined
  );
  return needText || needHTML;
}
