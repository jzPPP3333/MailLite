/**
 * 侧栏开合过渡期全局布局静默协调器：
 * 在左栏 / 右栏开合过渡期间，在 <html> 根节点挂载 `data-mh-pane-animating="1"` 与方向标记 `data-mh-pane-side="left|right"`，
 * 通知富文本气泡 (NativeRichMailBody)、对话滚动视口 (TelegramBubbleStream) 及列表滚筒观察器
 * 跳过逐帧同步 `scrollWidth / scrollHeight / getComputedStyle` 强制回流（Layout Thrashing），
 * 待 `transitionend` 或兜底定时器落定后统一派发一次 `mh:pane-transition-settled` 事件单帧合并补测。
 */

export const PANE_TRANSITION_SETTLED_EVENT = 'mh:pane-transition-settled';
export const PANE_ANIMATING_ATTR = 'data-mh-pane-animating';
export const PANE_ANIMATING_SIDE_ATTR = 'data-mh-pane-side';

export type PaneTransitionSide = 'left' | 'right';

let activeTransitionTimer: ReturnType<typeof setTimeout> | null = null;
let transitioningFlag = false;
let activeTransitionSide: PaneTransitionSide | null = null;

export function isPaneTransitioning(): boolean {
  if (transitioningFlag) return true;
  if (typeof document !== 'undefined' && document.documentElement) {
    return document.documentElement.getAttribute(PANE_ANIMATING_ATTR) === '1';
  }
  return false;
}

export function getActivePaneTransitionSide(): PaneTransitionSide | null {
  if (activeTransitionSide) return activeTransitionSide;
  if (typeof document !== 'undefined' && document.documentElement) {
    const raw = document.documentElement.getAttribute(PANE_ANIMATING_SIDE_ATTR);
    if (raw === 'left' || raw === 'right') return raw;
  }
  return null;
}

function settleActivePaneTransition(): void {
  if (activeTransitionTimer !== null) {
    clearTimeout(activeTransitionTimer);
    activeTransitionTimer = null;
  }
  const wasTransitioning =
    transitioningFlag ||
    (typeof document !== 'undefined' &&
      Boolean(document.documentElement) &&
      document.documentElement.getAttribute(PANE_ANIMATING_ATTR) === '1');

  transitioningFlag = false;
  activeTransitionSide = null;

  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.removeAttribute(PANE_ANIMATING_ATTR);
    document.documentElement.removeAttribute(PANE_ANIMATING_SIDE_ATTR);
  }

  if (wasTransitioning && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PANE_TRANSITION_SETTLED_EVENT));
  }
}

export function startPaneCollapseTransition(
  durationMs = 320,
  side: PaneTransitionSide = 'left'
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  if (window.innerWidth > 0 && window.innerWidth < 768) {
    return;
  }
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }

  transitioningFlag = true;
  activeTransitionSide = side;
  document.documentElement.setAttribute(PANE_ANIMATING_ATTR, '1');
  document.documentElement.setAttribute(PANE_ANIMATING_SIDE_ATTR, side);

  if (activeTransitionTimer !== null) {
    clearTimeout(activeTransitionTimer);
  }

  activeTransitionTimer = setTimeout(() => {
    settleActivePaneTransition();
  }, Math.max(60, durationMs));
}

/**
 * 由侧栏外壳自身的 `transitionend`（精确匹配自身节点与主轴几何属性）调用，
 * 实现动画真实落定帧 0 延迟精准解锁，同时保留上方定时器防止中断或隐藏态漏事件。
 */
export function finishPaneCollapseTransition(
  expectedSide?: PaneTransitionSide
): void {
  if (!isPaneTransitioning()) return;
  if (
    expectedSide &&
    activeTransitionSide &&
    activeTransitionSide !== expectedSide
  ) {
    return;
  }
  settleActivePaneTransition();
}

export function cancelPaneCollapseTransitionForTest(): void {
  if (activeTransitionTimer !== null) {
    clearTimeout(activeTransitionTimer);
    activeTransitionTimer = null;
  }
  transitioningFlag = false;
  activeTransitionSide = null;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.removeAttribute(PANE_ANIMATING_ATTR);
    document.documentElement.removeAttribute(PANE_ANIMATING_SIDE_ATTR);
  }
}

const quietScrollIdleTimers = new WeakMap<
  HTMLElement,
  ReturnType<typeof setTimeout>
>();

/**
 * 侧栏静默滚动条标记器（零 React state 重渲染）：
 * 仅在实际滚动时为容器挂载 `data-scrolling="1"` 并在停滚 720ms 后自动移除；
 * 侧栏开合动画窗口期内跳过挂载，彻底消除分界线旁常驻亮色滚动条与首末帧闪跳。
 */
export function markQuietPaneScrolling(
  el: HTMLElement | null,
  idleMs = 720
): void {
  if (!el || isPaneTransitioning()) return;
  if (el.getAttribute('data-scrolling') !== '1') {
    el.setAttribute('data-scrolling', '1');
  }
  const prevTimer = quietScrollIdleTimers.get(el);
  if (prevTimer !== undefined) {
    clearTimeout(prevTimer);
  }
  const nextTimer = setTimeout(() => {
    quietScrollIdleTimers.delete(el);
    el.removeAttribute('data-scrolling');
  }, Math.max(180, idleMs));
  quietScrollIdleTimers.set(el, nextTimer);
}
