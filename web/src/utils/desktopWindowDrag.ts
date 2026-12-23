/**
 * 桌面端原生窗口拖拽命中判定纯逻辑（供 bridge.ts 与单元测试共享）。
 *
 * 根因防护：
 * 1. CSS 自定义属性 `--wails-draggable` 会默认向下继承；
 * 2. 任何打开的模态弹窗（`[data-mh-modal-open="1"]`、`[aria-modal="true"]`、`[role="dialog"]`）、
 *    右键菜单、下拉列表或交互控件内绝对禁止触发原生窗口拖拽（`wails:drag`）与顶部双击缩放。
 */

export const INTERACTIVE_DRAG_EXCLUDE_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], [tabindex], [contenteditable="true"], [data-mh-resize-handle], .desktop-no-drag, [data-mh-modal-open="1"], [role="dialog"], [aria-modal="true"], [role="menu"], [role="listbox"]';

export const ACTIVE_MODAL_SELECTOR =
  '[data-mh-modal-open="1"], [aria-modal="true"]';

export const MAC_TOP_TITLEBAR_HEIGHT = 48;

export interface DragTargetElementLike {
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  closest(selector: string): unknown;
}

export interface DragTargetEventLike {
  clientX: number;
  clientY: number;
  offsetX: number;
  offsetY: number;
}

export interface DragTargetStyleLike {
  getPropertyValue(name: string): string;
  userSelect?: string;
  webkitUserSelect?: string;
}

export interface EvaluateWindowDragTargetParams {
  el: DragTargetElementLike | null;
  ev: DragTargetEventLike;
  includeMacTopStrip: boolean;
  platform: string;
  viewportWidth: number;
  hasActiveModal: boolean;
  getComputedStyle: (el: DragTargetElementLike) => DragTargetStyleLike;
}

/**
 * 判断当前鼠标事件是否允许触发桌面端原生窗口拖拽或双击缩放。
 */
export function evaluateWindowDragTarget({
  el,
  ev,
  includeMacTopStrip,
  platform,
  viewportWidth,
  hasActiveModal,
  getComputedStyle,
}: EvaluateWindowDragTargetParams): boolean {
  if (!el || hasActiveModal) return false;

  if (
    typeof el.closest === 'function' &&
    el.closest(INTERACTIVE_DRAG_EXCLUDE_SELECTOR)
  ) {
    return false;
  }

  // 避开窗口边缘 6px 缩放热区，避免拖窗与原生边角调整尺寸打架
  const edgeThreshold = 6;
  if (
    ev.clientX < edgeThreshold ||
    ev.clientX > viewportWidth - edgeThreshold ||
    ev.clientY < 2
  ) {
    return false;
  }

  const style = getComputedStyle(el);

  // 允许文本选中的区域（如弹窗正文、代码框、邮件标题复制区）禁止触发整窗拖拽
  const userSelect = (
    style.userSelect ||
    style.webkitUserSelect ||
    style.getPropertyValue('user-select') ||
    style.getPropertyValue('-webkit-user-select') ||
    ''
  )
    .trim()
    .toLowerCase();
  if (userSelect === 'text' || userSelect === 'all') {
    return false;
  }

  // macOS 顶部无形标题栏安全带（仅在无弹窗打开且非禁止区域时用于双击缩放）
  if (
    includeMacTopStrip &&
    platform === 'macos' &&
    ev.clientY <= MAC_TOP_TITLEBAR_HEIGHT
  ) {
    return true;
  }

  if (style.getPropertyValue('--wails-draggable').trim() !== 'drag') {
    return false;
  }

  // 仅在存在滚动条的块级容器上忽略点击滚动条区域（内联文字元素 clientWidth/clientHeight 为 0，不应误拦）
  if (el.clientWidth > 0 && el.clientHeight > 0) {
    const hasHScroll = el.scrollWidth > el.clientWidth;
    const hasVScroll = el.scrollHeight > el.clientHeight;
    if (
      (hasVScroll && (ev.offsetX < 0 || ev.offsetX >= el.clientWidth)) ||
      (hasHScroll && (ev.offsetY < 0 || ev.offsetY >= el.clientHeight))
    ) {
      return false;
    }
  }

  return true;
}
