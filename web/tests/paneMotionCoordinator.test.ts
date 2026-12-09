import assert from 'node:assert/strict';
import {
  PANE_ANIMATING_ATTR,
  PANE_TRANSITION_SETTLED_EVENT,
  cancelPaneCollapseTransitionForTest,
  isPaneTransitioning,
  markQuietPaneScrolling,
  startPaneCollapseTransition,
} from '../src/utils/paneMotionCoordinator.ts';

const attrs = new Map<string, string>();
let settledCount = 0;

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
    if (ev.type === PANE_TRANSITION_SETTLED_EVENT) {
      settledCount += 1;
    }
    return true;
  },
};

await (async () => {
  cancelPaneCollapseTransitionForTest();
  assert.equal(isPaneTransitioning(), false);

  startPaneCollapseTransition(80);
  assert.equal(isPaneTransitioning(), true);
  assert.equal(attrs.get(PANE_ANIMATING_ATTR), '1');

  await new Promise((r) => setTimeout(r, 45));
  assert.equal(isPaneTransitioning(), true);
  assert.equal(settledCount, 0);

  // 中途反向连点：自动顺延静默锁，仅在最终落定时广播 1 次 settled
  startPaneCollapseTransition(80);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(isPaneTransitioning(), true);
  assert.equal(settledCount, 0);

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(isPaneTransitioning(), false);
  assert.equal(attrs.has(PANE_ANIMATING_ATTR), false);
  assert.equal(settledCount, 1);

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

  console.log('paneMotionCoordinator tests passed');
})();
