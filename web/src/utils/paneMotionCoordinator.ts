/**
 * 侧栏开合过渡期全局布局静默协调器：
 * 在左栏 350ms~380ms 原位卷帘收拢/舒展期间，在 <html> 根节点挂载 `data-mh-pane-animating="1"`，
 * 通知富文本气泡 (NativeRichMailBody) 与对话滚动视口 (TelegramBubbleStream) 的 ResizeObserver
 * 跳过逐帧同步 `scrollWidth / scrollHeight / getComputedStyle` 强制回流（Layout Thrashing），
 * 待过渡温润落定后统一派发一次 `mh:pane-transition-settled` 事件单帧合并补测。
 */

export const PANE_TRANSITION_SETTLED_EVENT = 'mh:pane-transition-settled';
export const PANE_ANIMATING_ATTR = 'data-mh-pane-animating';

let activeTransitionTimer: ReturnType<typeof setTimeout> | null = null;
let transitioningFlag = false;

export function isPaneTransitioning(): boolean {
  if (transitioningFlag) return true;
  if (typeof document !== 'undefined' && document.documentElement) {
    return document.documentElement.getAttribute(PANE_ANIMATING_ATTR) === '1';
  }
  return false;
}

export function startPaneCollapseTransition(durationMs = 410): void {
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
  document.documentElement.setAttribute(PANE_ANIMATING_ATTR, '1');

  if (activeTransitionTimer !== null) {
    clearTimeout(activeTransitionTimer);
  }

  activeTransitionTimer = setTimeout(() => {
    activeTransitionTimer = null;
    transitioningFlag = false;
    document.documentElement.removeAttribute(PANE_ANIMATING_ATTR);
    window.dispatchEvent(new Event(PANE_TRANSITION_SETTLED_EVENT));
  }, Math.max(60, durationMs));
}

export function cancelPaneCollapseTransitionForTest(): void {
  if (activeTransitionTimer !== null) {
    clearTimeout(activeTransitionTimer);
    activeTransitionTimer = null;
  }
  transitioningFlag = false;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.removeAttribute(PANE_ANIMATING_ATTR);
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
