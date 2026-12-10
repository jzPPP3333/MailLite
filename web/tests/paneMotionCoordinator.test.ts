import assert from 'node:assert/strict';
import {
  PANE_ANIMATING_ATTR,
  PANE_ANIMATING_SIDE_ATTR,
  PANE_COLLAPSE_FLIP_EVENT,
  PANE_RESIZING_ATTR,
  PANE_SNAPPING_ATTR,
  PANE_TRANSITION_SETTLED_EVENT,
  PANE_TRANSITION_START_EVENT,
  type PaneCollapseFlipDetail,
  cancelPaneCollapseTransitionForTest,
  finishPaneCollapseTransition,
  finishPaneInteractiveResize,
  getActivePaneTransitionSide,
  isPaneResizing,
  isPaneSnapping,
  isPaneTransitioning,
  markQuietPaneScrolling,
  runDirectSidebarCollapseFlip,
  startPaneCollapseTransition,
  startPaneInteractiveResize,
  startPaneSnapTransition,
} from '../src/utils/paneMotionCoordinator.ts';

const attrs = new Map<string, string>();
let settledCount = 0;
let startCount = 0;

(globalThis as Record<string, unknown>).document = {
  documentElement: {
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    removeAttribute: (k: string) => attrs.delete(k),
  },
};

(globalThis as Record<string, unknown>).window = {
  innerWidth: 1440,
  matchMedia: () => ({ matches: false }),
  dispatchEvent: (ev: Event) => {
    if (ev.type === PANE_TRANSITION_START_EVENT) {
      startCount += 1;
    } else if (ev.type === PANE_TRANSITION_SETTLED_EVENT) {
      settledCount += 1;
    }
    return true;
  },
};

await (async () => {
  cancelPaneCollapseTransitionForTest();
  assert.equal(isPaneTransitioning(), false);
  assert.equal(getActivePaneTransitionSide(), null);

  startPaneCollapseTransition(80);
  assert.equal(startCount, 1);
  assert.equal(isPaneTransitioning(), true);
  assert.equal(getActivePaneTransitionSide(), 'left');
  assert.equal(attrs.get(PANE_ANIMATING_ATTR), '1');
  assert.equal(attrs.get(PANE_ANIMATING_SIDE_ATTR), 'left');

  await new Promise((r) => setTimeout(r, 45));
  assert.equal(isPaneTransitioning(), true);
  assert.equal(settledCount, 0);

  // 中途反向连点：自动顺延静默锁，不重复覆盖初始 start 锚点，仅在最终落定时广播 1 次 settled
  startPaneCollapseTransition(80, 'left');
  assert.equal(startCount, 1);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(isPaneTransitioning(), true);
  assert.equal(settledCount, 0);

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(isPaneTransitioning(), false);
  assert.equal(getActivePaneTransitionSide(), null);
  assert.equal(attrs.has(PANE_ANIMATING_ATTR), false);
  assert.equal(attrs.has(PANE_ANIMATING_SIDE_ATTR), false);
  assert.equal(settledCount, 1);

  // 右栏滑入滑出方向标记与 transitionend 提前精准解锁（不响应错误方向的事件）
  startPaneCollapseTransition(200, 'right');
  assert.equal(getActivePaneTransitionSide(), 'right');
  assert.equal(attrs.get(PANE_ANIMATING_SIDE_ATTR), 'right');
  finishPaneCollapseTransition('left');
  assert.equal(isPaneTransitioning(), true);
  assert.equal(settledCount, 1);

  finishPaneCollapseTransition('right');
  assert.equal(isPaneTransitioning(), false);
  assert.equal(getActivePaneTransitionSide(), null);
  assert.equal(attrs.has(PANE_ANIMATING_SIDE_ATTR), false);
  assert.equal(settledCount, 2);

  // 静默滚动条协调器：开合动画期跳过挂载防闪跳；正常滚动期挂载 data-scrolling 并在停滚后自动回收
  const elAttrs = new Map<string, string>();
  const fakeScrollEl = {
    getAttribute: (k: string) => elAttrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => elAttrs.set(k, v),
    removeAttribute: (k: string) => elAttrs.delete(k),
  } as unknown as HTMLElement;

  startPaneCollapseTransition(70);
  markQuietPaneScrolling(fakeScrollEl, 180);
  assert.equal(elAttrs.has('data-scrolling'), false);

  cancelPaneCollapseTransitionForTest();
  markQuietPaneScrolling(fakeScrollEl, 180);
  assert.equal(elAttrs.get('data-scrolling'), '1');

  await new Promise((r) => setTimeout(r, 210));
  assert.equal(elAttrs.has('data-scrolling'), false);

  // 交互式分栏拖拽会话：挂载独立 PANE_RESIZING_ATTR（不点亮开合遮罩 PANE_ANIMATING_ATTR），静默回流并在松手帧派发 1 次 settled
  const beforeResizeSettled = settledCount;
  const beforeResizeStart = startCount;
  startPaneInteractiveResize('right');
  assert.equal(startCount, beforeResizeStart + 1);
  assert.equal(isPaneResizing(), true);
  assert.equal(isPaneTransitioning(), true);
  assert.equal(getActivePaneTransitionSide(), 'right');
  assert.equal(attrs.get(PANE_RESIZING_ATTR), '1');
  assert.equal(attrs.has(PANE_ANIMATING_ATTR), false);

  finishPaneInteractiveResize();
  assert.equal(isPaneResizing(), false);
  assert.equal(isPaneTransitioning(), false);
  assert.equal(getActivePaneTransitionSide(), null);
  assert.equal(attrs.has(PANE_RESIZING_ATTR), false);
  assert.equal(settledCount, beforeResizeSettled + 1);

  // 橡皮筋区松手回弹或轻拂收合：finishPaneInteractiveResize({ keepSnapTransition: true }) 将 settled 延后至弹簧动画落定
  const beforeSnapSettled = settledCount;
  startPaneInteractiveResize('left');
  startPaneSnapTransition('left', 70);
  assert.equal(isPaneSnapping(), true);
  assert.equal(attrs.get(PANE_SNAPPING_ATTR), 'left');
  finishPaneInteractiveResize({ keepSnapTransition: true });
  assert.equal(isPaneResizing(), false);
  assert.equal(isPaneSnapping(), true);
  assert.equal(isPaneTransitioning(), true);
  assert.equal(settledCount, beforeSnapSettled);

  await new Promise((r) => setTimeout(r, 85));
  assert.equal(isPaneSnapping(), false);
  assert.equal(isPaneTransitioning(), false);
  assert.equal(attrs.has(PANE_SNAPPING_ATTR), false);
  assert.equal(settledCount, beforeSnapSettled + 1);

  // 首帧零阻塞直写 DOM 开合与中途反向取消测试（含 Frame 0 同步翻转事件验证）
  const mockListeners = new Set<() => void>();
  const flipEvents: PaneCollapseFlipDetail[] = [];
  const mockShell = {
    dataset: { collapsed: '0', motionReady: '1' } as Record<string, string>,
  };
  (globalThis as Record<string, unknown>).document = {
    documentElement: {
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      removeAttribute: (k: string) => attrs.delete(k),
    },
    querySelector: (sel: string) =>
      sel === '.tg-left-pane-shell' ? mockShell : null,
  };
  (globalThis as Record<string, unknown>).window = {
    innerWidth: 1440,
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, fn: () => void) => {
      if (type === PANE_TRANSITION_SETTLED_EVENT) mockListeners.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      if (type === PANE_TRANSITION_SETTLED_EVENT) mockListeners.delete(fn);
    },
    dispatchEvent: (ev: Event) => {
      if (ev.type === PANE_TRANSITION_SETTLED_EVENT) {
        settledCount += 1;
        for (const fn of Array.from(mockListeners)) fn();
      } else if (ev.type === PANE_COLLAPSE_FLIP_EVENT) {
        const detail = (ev as CustomEvent<PaneCollapseFlipDetail>).detail;
        if (detail) flipEvents.push(detail);
      }
      return true;
    },
  };

  const committedValues: boolean[] = [];
  const usedDirect1 = runDirectSidebarCollapseFlip({
    shellSelector: '.tg-left-pane-shell',
    nextCollapsed: true,
    durationMs: 120,
    onCommitReactState: (v) => committedValues.push(v),
  });
  assert.equal(usedDirect1, true);
  assert.equal(mockShell.dataset.collapsed, '1');
  assert.equal(isPaneTransitioning(), true);
  assert.equal(committedValues.length, 0);
  assert.deepEqual(flipEvents, [{ side: 'left', nextCollapsed: true }]);

  // 中途反向点击展开：DOM 立即翻回 '0'，旧的 true 提交被取消，且再次同步派发 Frame 0 翻转事件
  const usedDirect2 = runDirectSidebarCollapseFlip({
    shellSelector: '.tg-left-pane-shell',
    nextCollapsed: false,
    durationMs: 120,
    onCommitReactState: (v) => committedValues.push(v),
  });
  assert.equal(usedDirect2, true);
  assert.equal(mockShell.dataset.collapsed, '0');
  assert.equal(committedValues.length, 0);
  assert.deepEqual(flipEvents, [
    { side: 'left', nextCollapsed: true },
    { side: 'left', nextCollapsed: false },
  ]);

  finishPaneCollapseTransition('left');
  assert.deepEqual(committedValues, [false]);

  console.log('paneMotionCoordinator tests passed');
})();
