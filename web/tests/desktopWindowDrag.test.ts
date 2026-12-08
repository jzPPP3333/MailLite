import assert from 'node:assert/strict';
import {
  ACTIVE_MODAL_SELECTOR,
  evaluateWindowDragTarget,
  INTERACTIVE_DRAG_EXCLUDE_SELECTOR,
  type DragTargetElementLike,
  type DragTargetStyleLike,
} from '../src/utils/desktopWindowDrag.ts';

function makeElement(opts: {
  matchedSelectors?: string[];
  clientWidth?: number;
  clientHeight?: number;
  scrollWidth?: number;
  scrollHeight?: number;
} = {}): DragTargetElementLike {
  const matched = new Set(opts.matchedSelectors || []);
  return {
    clientWidth: opts.clientWidth ?? 400,
    clientHeight: opts.clientHeight ?? 56,
    scrollWidth: opts.scrollWidth ?? opts.clientWidth ?? 400,
    scrollHeight: opts.scrollHeight ?? opts.clientHeight ?? 56,
    closest(selector: string) {
      for (const token of matched) {
        if (selector.includes(token)) {
          return this;
        }
      }
      return null;
    },
  };
}

function makeStyle(
  props: Record<string, string> = {}
): DragTargetStyleLike {
  return {
    userSelect: props['user-select'] || '',
    webkitUserSelect: props['-webkit-user-select'] || '',
    getPropertyValue(name: string) {
      return props[name] || '';
    },
  };
}

// 1. 主界面顶栏空白区（无弹窗打开）允许拖窗（Windows & macOS）
{
  const el = makeElement();
  for (const platform of ['windows', 'macos', 'linux']) {
    const ok = evaluateWindowDragTarget({
      el,
      ev: { clientX: 240, clientY: 20, offsetX: 120, offsetY: 20 },
      includeMacTopStrip: false,
      platform,
      viewportWidth: 1280,
      hasActiveModal: false,
      getComputedStyle: () => makeStyle({ '--wails-draggable': 'drag' }),
    });
    assert.equal(ok, true, `${platform} topbar should allow dragging when no modal is open`);
  }
}

// 2. 任意模态弹窗处于打开状态时，即使元素继承了 --wails-draggable: drag 也必须禁止拖窗
{
  assert.ok(ACTIVE_MODAL_SELECTOR.includes('[data-mh-modal-open="1"]'));
  assert.ok(ACTIVE_MODAL_SELECTOR.includes('[aria-modal="true"]'));
  const el = makeElement();
  for (const platform of ['windows', 'macos']) {
    const ok = evaluateWindowDragTarget({
      el,
      ev: { clientX: 400, clientY: 160, offsetX: 100, offsetY: 40 },
      includeMacTopStrip: false,
      platform,
      viewportWidth: 1280,
      hasActiveModal: true,
      getComputedStyle: () => makeStyle({ '--wails-draggable': 'drag' }),
    });
    assert.equal(ok, false, `${platform} must block drag while a modal is active`);
  }
}

// 3. 事件目标位于弹窗 / 对话框 / 右键菜单 / desktop-no-drag 内部时必须禁止拖窗
{
  const excludedTokens = [
    '[role="dialog"]',
    '[aria-modal="true"]',
    '[data-mh-modal-open="1"]',
    '[role="menu"]',
    '[role="listbox"]',
    '.desktop-no-drag',
  ];
  for (const token of excludedTokens) {
    assert.ok(
      INTERACTIVE_DRAG_EXCLUDE_SELECTOR.includes(token),
      `exclude selector should include ${token}`
    );
    const el = makeElement({ matchedSelectors: [token] });
    const ok = evaluateWindowDragTarget({
      el,
      ev: { clientX: 300, clientY: 24, offsetX: 100, offsetY: 24 },
      includeMacTopStrip: true,
      platform: 'windows',
      viewportWidth: 1280,
      hasActiveModal: false,
      getComputedStyle: () => makeStyle({ '--wails-draggable': 'drag' }),
    });
    assert.equal(ok, false, `elements inside ${token} must never drag the window`);
  }
}

// 4. macOS 顶部 48px 双击安全带在无弹窗时允许，在弹窗打开时禁止
{
  const el = makeElement();
  const allowedNoModal = evaluateWindowDragTarget({
    el,
    ev: { clientX: 320, clientY: 24, offsetX: 100, offsetY: 24 },
    includeMacTopStrip: true,
    platform: 'macos',
    viewportWidth: 1280,
    hasActiveModal: false,
    getComputedStyle: () => makeStyle({ '--wails-draggable': 'no-drag' }),
  });
  assert.equal(allowedNoModal, true);

  const blockedWithModal = evaluateWindowDragTarget({
    el,
    ev: { clientX: 320, clientY: 24, offsetX: 100, offsetY: 24 },
    includeMacTopStrip: true,
    platform: 'macos',
    viewportWidth: 1280,
    hasActiveModal: true,
    getComputedStyle: () => makeStyle({ '--wails-draggable': 'drag' }),
  });
  assert.equal(blockedWithModal, false);
}

// 5. 允许文本选中的区域（user-select: text）禁止触发窗口拖动
{
  const el = makeElement();
  const ok = evaluateWindowDragTarget({
    el,
    ev: { clientX: 280, clientY: 30, offsetX: 80, offsetY: 12 },
    includeMacTopStrip: false,
    platform: 'windows',
    viewportWidth: 1280,
    hasActiveModal: false,
    getComputedStyle: () =>
      makeStyle({ '--wails-draggable': 'drag', 'user-select': 'text' }),
  });
  assert.equal(ok, false);
}

// 6. 窗口边缘 6px 缩放热区与滚动条区域不触发拖窗
{
  const el = makeElement({
    clientWidth: 300,
    clientHeight: 200,
    scrollHeight: 600,
  });
  assert.equal(
    evaluateWindowDragTarget({
      el,
      ev: { clientX: 4, clientY: 20, offsetX: 4, offsetY: 20 },
      includeMacTopStrip: false,
      platform: 'windows',
      viewportWidth: 1280,
      hasActiveModal: false,
      getComputedStyle: () => makeStyle({ '--wails-draggable': 'drag' }),
    }),
    false
  );
  assert.equal(
    evaluateWindowDragTarget({
      el,
      ev: { clientX: 304, clientY: 100, offsetX: 304, offsetY: 100 },
      includeMacTopStrip: false,
      platform: 'windows',
      viewportWidth: 1280,
      hasActiveModal: false,
      getComputedStyle: () => makeStyle({ '--wails-draggable': 'drag' }),
    }),
    false
  );
}

console.log('desktopWindowDrag tests passed');
