/**
 * 侧栏开合过渡期全局布局静默协调器：
 * 在左栏 / 右栏开合过渡期间，在 <html> 根节点挂载 `data-mh-pane-animating="1"` 与方向标记 `data-mh-pane-side="left|right"`，
 * 通知富文本气泡 (NativeRichMailBody)、对话滚动视口 (TelegramBubbleStream) 及列表滚筒观察器
 * 跳过逐帧同步 `scrollWidth / scrollHeight / getComputedStyle` 强制回流（Layout Thrashing），
 * 待 `transitionend` 或兜底定时器落定后统一派发一次 `mh:pane-transition-settled` 事件单帧合并补测。
 */

export const PANE_TRANSITION_START_EVENT = 'mh:pane-transition-start';
export const PANE_TRANSITION_SETTLED_EVENT = 'mh:pane-transition-settled';
export const PANE_COLLAPSE_FLIP_EVENT = 'mh:pane-collapse-flip';
export const PANE_ANIMATING_ATTR = 'data-mh-pane-animating';
export const PANE_ANIMATING_SIDE_ATTR = 'data-mh-pane-side';
export const PANE_RESIZING_ATTR = 'data-mh-pane-resizing';
export const PANE_SNAPPING_ATTR = 'data-mh-pane-snapping';

export type PaneTransitionSide = 'left' | 'right';

export interface PaneCollapseFlipDetail {
  side: PaneTransitionSide;
  nextCollapsed: boolean;
}

let activeTransitionTimer: ReturnType<typeof setTimeout> | null = null;
let activeSnapTimer: ReturnType<typeof setTimeout> | null = null;
let settledDispatchRafId: number | null = null;
let transitioningFlag = false;
let resizingFlag = false;
let snappingFlag = false;
let activeTransitionSide: PaneTransitionSide | null = null;

interface PendingDirectFlipCommit {
  cleanup: () => void;
}
const pendingDirectFlips = new Map<string, PendingDirectFlipCommit>();

function cancelPendingDirectFlip(shellSelector?: string): void {
  if (shellSelector) {
    const entry = pendingDirectFlips.get(shellSelector);
    if (entry) {
      pendingDirectFlips.delete(shellSelector);
      entry.cleanup();
    }
    return;
  }
  for (const entry of pendingDirectFlips.values()) {
    entry.cleanup();
  }
  pendingDirectFlips.clear();
}

/**
 * 桌面左栏点击/快捷键零阻塞开合驱动：
 * - 在 Frame 0 同步挂载过渡锁并直接翻转外壳 `data-collapsed`，零 React 首帧阻塞立即启动 CSS 动画
 * - 待过渡真实落定（`mh:pane-transition-settled` 或兜底超时）后再回调提交 React 状态
 * - 中途连点反向切换时直接覆盖 DOM 属性反向过渡，并取消旧的挂起提交，避免中间态重渲染与跳帧
 */
export function runDirectSidebarCollapseFlip(params: {
  shellSelector: string;
  nextCollapsed: boolean;
  durationMs?: number;
  side?: PaneTransitionSide;
  onCommitReactState: (finalCollapsed: boolean) => void;
}): boolean {
  const {
    shellSelector,
    nextCollapsed,
    durationMs = 310,
    side = 'left',
    onCommitReactState,
  } = params;

  cancelPendingDirectFlip(shellSelector);

  const canDirectFlip =
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    !isPaneResizing() &&
    !(window.innerWidth > 0 && window.innerWidth < 768) &&
    !(
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );

  const shellEl =
    canDirectFlip && typeof document.querySelector === 'function'
      ? document.querySelector<HTMLElement>(shellSelector)
      : null;

  if (!shellEl || shellEl.dataset?.motionReady !== '1') {
    if (!isPaneResizing()) {
      startPaneCollapseTransition(durationMs, side);
    }
    onCommitReactState(nextCollapsed);
    return false;
  }

  startPaneCollapseTransition(durationMs, side);
  shellEl.dataset.collapsed = nextCollapsed ? '1' : '0';
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    const flipEvent =
      typeof CustomEvent === 'function'
        ? new CustomEvent<PaneCollapseFlipDetail>(PANE_COLLAPSE_FLIP_EVENT, {
            detail: { side, nextCollapsed },
          })
        : Object.assign(new Event(PANE_COLLAPSE_FLIP_EVENT), {
            detail: { side, nextCollapsed },
          });
    window.dispatchEvent(flipEvent);
  }

  let committed = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const commit = () => {
    if (committed) return;
    committed = true;
    pendingDirectFlips.delete(shellSelector);
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
    }
    onCommitReactState(nextCollapsed);
  };

  const onSettled = () => {
    commit();
  };

  if (typeof window.addEventListener === 'function') {
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
  }
  fallbackTimer = setTimeout(commit, Math.max(100, durationMs + 90));

  pendingDirectFlips.set(shellSelector, {
    cleanup: () => {
      committed = true;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
      }
    },
  });

  return true;
}

function cancelPendingSettledDispatch(): void {
  if (
    settledDispatchRafId !== null &&
    typeof window !== 'undefined' &&
    typeof window.cancelAnimationFrame === 'function'
  ) {
    window.cancelAnimationFrame(settledDispatchRafId);
    settledDispatchRafId = null;
  }
}

function scheduleSettledEventDispatch(): void {
  if (typeof window === 'undefined') return;
  cancelPendingSettledDispatch();
  // 在真实浏览器环境中顺延 1 帧派发 settled 事件，避免落定末帧与同步补测叠加造成收尾微顿；无 rAF 的单测环境同步派发
  if (typeof window.requestAnimationFrame === 'function') {
    settledDispatchRafId = window.requestAnimationFrame(() => {
      settledDispatchRafId = null;
      if (!isPaneTransitioning()) {
        window.dispatchEvent(new Event(PANE_TRANSITION_SETTLED_EVENT));
      }
    });
  } else {
    window.dispatchEvent(new Event(PANE_TRANSITION_SETTLED_EVENT));
  }
}

export function isPaneResizing(): boolean {
  if (resizingFlag) return true;
  if (typeof document !== 'undefined' && document.documentElement) {
    return document.documentElement.getAttribute(PANE_RESIZING_ATTR) === '1';
  }
  return false;
}

export function isPaneSnapping(): boolean {
  if (snappingFlag) return true;
  if (typeof document !== 'undefined' && document.documentElement) {
    const val = document.documentElement.getAttribute(PANE_SNAPPING_ATTR);
    return val === 'left' || val === 'right';
  }
  return false;
}

export function isPaneTransitioning(): boolean {
  if (transitioningFlag || resizingFlag || snappingFlag) return true;
  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    const snap = root.getAttribute(PANE_SNAPPING_ATTR);
    return (
      root.getAttribute(PANE_ANIMATING_ATTR) === '1' ||
      root.getAttribute(PANE_RESIZING_ATTR) === '1' ||
      snap === 'left' ||
      snap === 'right'
    );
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

  cancelPendingSettledDispatch();
  transitioningFlag = false;
  activeTransitionSide = null;

  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.removeAttribute(PANE_ANIMATING_ATTR);
    document.documentElement.removeAttribute(PANE_ANIMATING_SIDE_ATTR);
  }

  if (wasTransitioning) {
    scheduleSettledEventDispatch();
  }
}

function dispatchPaneTransitionStart(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PANE_TRANSITION_START_EVENT));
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
  const wasBusy = isPaneTransitioning();
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    if (!wasBusy) {
      dispatchPaneTransitionStart();
    }
    return;
  }

  if (!wasBusy) {
    dispatchPaneTransitionStart();
  }
  cancelPendingSettledDispatch();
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
  if (!transitioningFlag && (typeof document === 'undefined' || document.documentElement?.getAttribute(PANE_ANIMATING_ATTR) !== '1')) {
    return;
  }
  if (
    expectedSide &&
    activeTransitionSide &&
    activeTransitionSide !== expectedSide
  ) {
    return;
  }
  settleActivePaneTransition();
}

/**
 * 交互式指针拖拽分栏调宽窗口期：
 * 挂载独立的 `data-mh-pane-resizing="1"`（禁用 CSS 宽度/边距过渡以实现 1:1 零迟滞跟手、屏蔽沙箱 iframe 抢指针事件，
 * 同时通过 `isPaneTransitioning()` 暂停富文本气泡与滚筒观察器的逐帧强制回流，松手时统一派发一次 `mh:pane-transition-settled` 补测）。
 */
/**
 * 拖拽越过折合临界点吸附收起/展开，或在橡皮筋阻尼预兆区松手回弹/轻拂收起时触发的局部弹簧过渡：
 * 在 `<html>` 挂载 `data-mh-pane-snapping="left|right"`，精确放行对应分栏 240ms~260ms 临界阻尼 CSS 过渡
 *（即使仍处于拖拽会话 `data-mh-pane-resizing="1"` 中，也能从橡皮筋压缩位置连续滑入窄轨而不发生 0ms 瞬切跳变）。
 */
export function startPaneSnapTransition(
  side: PaneTransitionSide = 'left',
  durationMs = 250
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }

  if (activeSnapTimer !== null) {
    clearTimeout(activeSnapTimer);
    activeSnapTimer = null;
  }

  snappingFlag = true;
  activeTransitionSide = side;
  document.documentElement.setAttribute(PANE_SNAPPING_ATTR, side);
  document.documentElement.setAttribute(PANE_ANIMATING_SIDE_ATTR, side);

  activeSnapTimer = setTimeout(() => {
    activeSnapTimer = null;
    snappingFlag = false;
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.removeAttribute(PANE_SNAPPING_ATTR);
      if (!transitioningFlag && !resizingFlag) {
        activeTransitionSide = null;
        document.documentElement.removeAttribute(PANE_ANIMATING_SIDE_ATTR);
      }
    }
    if (!transitioningFlag && !resizingFlag) {
      scheduleSettledEventDispatch();
    }
  }, Math.max(60, durationMs));
}

export function startPaneInteractiveResize(
  side: PaneTransitionSide = 'left'
): void {
  const wasBusy = isPaneTransitioning();
  if (!wasBusy) {
    dispatchPaneTransitionStart();
  }
  if (activeTransitionTimer !== null) {
    clearTimeout(activeTransitionTimer);
    activeTransitionTimer = null;
  }
  if (activeSnapTimer !== null) {
    clearTimeout(activeSnapTimer);
    activeSnapTimer = null;
  }
  cancelPendingDirectFlip();
  cancelPendingSettledDispatch();
  transitioningFlag = false;
  snappingFlag = false;
  resizingFlag = true;
  activeTransitionSide = side;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.removeAttribute(PANE_ANIMATING_ATTR);
    document.documentElement.removeAttribute(PANE_SNAPPING_ATTR);
    document.documentElement.setAttribute(PANE_RESIZING_ATTR, '1');
    document.documentElement.setAttribute(PANE_ANIMATING_SIDE_ATTR, side);
  }
}

export function finishPaneInteractiveResize(options?: {
  keepSnapTransition?: boolean;
}): void {
  const wasResizing =
    resizingFlag ||
    (typeof document !== 'undefined' &&
      Boolean(document.documentElement) &&
      document.documentElement.getAttribute(PANE_RESIZING_ATTR) === '1');

  resizingFlag = false;
  const keepSnap = Boolean(options?.keepSnapTransition && snappingFlag);

  if (!keepSnap && activeSnapTimer !== null) {
    clearTimeout(activeSnapTimer);
    activeSnapTimer = null;
    snappingFlag = false;
  }

  if (!transitioningFlag && !snappingFlag) {
    activeTransitionSide = null;
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.removeAttribute(PANE_RESIZING_ATTR);
    if (!keepSnap) {
      document.documentElement.removeAttribute(PANE_SNAPPING_ATTR);
    }
    if (!transitioningFlag && !snappingFlag) {
      document.documentElement.removeAttribute(PANE_ANIMATING_SIDE_ATTR);
    }
  }
  // 若松手伴随橡皮筋回弹或轻拂收合动画（keepSnapTransition），延后至 activeSnapTimer 落定时再广播 settled
  if (wasResizing && !transitioningFlag && !snappingFlag) {
    scheduleSettledEventDispatch();
  }
}

export function cancelPaneCollapseTransitionForTest(): void {
  cancelPendingDirectFlip();
  cancelPendingSettledDispatch();
  if (activeTransitionTimer !== null) {
    clearTimeout(activeTransitionTimer);
    activeTransitionTimer = null;
  }
  if (activeSnapTimer !== null) {
    clearTimeout(activeSnapTimer);
    activeSnapTimer = null;
  }
  cancelPendingSettledDispatch();
  transitioningFlag = false;
  resizingFlag = false;
  snappingFlag = false;
  activeTransitionSide = null;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.removeAttribute(PANE_ANIMATING_ATTR);
    document.documentElement.removeAttribute(PANE_RESIZING_ATTR);
    document.documentElement.removeAttribute(PANE_SNAPPING_ATTR);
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
