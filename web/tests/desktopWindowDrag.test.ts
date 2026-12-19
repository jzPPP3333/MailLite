import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

// 7. 经典三栏右栏（聚合视图与单封视图）顶栏空白区必须保持原生拖窗热区，严禁左侧容器以 flex-1 + desktop-no-drag 吞没空白
{
  const testsDir = path.dirname(fileURLToPath(import.meta.url));
  const threadViewSrc = fs.readFileSync(
    path.resolve(testsDir, '../src/components/ClassicContactThreadView.tsx'),
    'utf8'
  );
  const detailViewSrc = fs.readFileSync(
    path.resolve(testsDir, '../src/components/MessageDetail.tsx'),
    'utf8'
  );

  const threadTopbarMatch = threadViewSrc.match(
    /classic-detail-topbar[\s\S]*?desktop-drag-region[\s\S]*?<div\s+className="([^"]+)"/
  );
  assert.ok(threadTopbarMatch, 'ClassicContactThreadView topbar should declare desktop-drag-region');
  const threadLeftCls = threadTopbarMatch[1];
  assert.ok(
    !(threadLeftCls.includes('flex-1') && threadLeftCls.includes('desktop-no-drag')),
    `ClassicContactThreadView topbar left wrapper must not combine flex-1 with desktop-no-drag: "${threadLeftCls}"`
  );
  assert.ok(
    !threadLeftCls.includes('flex-1'),
    `ClassicContactThreadView topbar left wrapper should shrink-wrap content to preserve drag whitespace: "${threadLeftCls}"`
  );

  const detailTopbarMatch = detailViewSrc.match(
    /classic-detail-topbar[\s\S]*?desktop-drag-region[\s\S]*?<div\s+className="([^"]+)"/
  );
  assert.ok(detailTopbarMatch, 'MessageDetail topbar should declare desktop-drag-region');
  const detailLeftCls = detailTopbarMatch[1];
  assert.ok(
    !(detailLeftCls.includes('flex-1') && detailLeftCls.includes('desktop-no-drag')),
    `MessageDetail topbar left wrapper must not combine flex-1 with desktop-no-drag: "${detailLeftCls}"`
  );

  const detailLoadingMatch = detailViewSrc.match(
    /if\s*\(loading && !activeMail && showInitialLoading\)\s*\{[\s\S]*?<\/main>/
  );
  assert.ok(detailLoadingMatch, 'MessageDetail loading branch should exist');
  assert.ok(
    detailLoadingMatch[0].includes('desktop-drag-region'),
    'MessageDetail loading state should keep a top desktop-drag-region'
  );

  // 8. WKWebView user-select 防护与空态 / 侧栏 / 外沿缝隙顶栏拖拽热区完整性回归校验
  const indexCssSrc = fs.readFileSync(
    path.resolve(testsDir, '../src/index.css'),
    'utf8'
  );
  const dragRegionCssMatch = indexCssSrc.match(
    /html\.maillite-desktop\s+\.desktop-drag-region\s*\{([^}]*)\}/
  );
  assert.ok(dragRegionCssMatch, 'index.css must define html.maillite-desktop .desktop-drag-region');
  assert.ok(
    /user-select:\s*none/.test(dragRegionCssMatch[1]) &&
      /-webkit-user-select:\s*none/.test(dragRegionCssMatch[1]),
    'desktop-drag-region must force user-select: none and -webkit-user-select: none so WKWebView does not compute -webkit-user-select: text'
  );

  const detailEmptyMatch = detailViewSrc.match(
    /if\s*\(!activeMail\)\s*\{[\s\S]*?<\/main>/
  );
  assert.ok(detailEmptyMatch, 'MessageDetail empty branch should exist');
  assert.ok(
    /z-20[^"]*desktop-drag-region|desktop-drag-region[^"]*z-20/.test(detailEmptyMatch[0]),
    'MessageDetail empty state drag strip must sit above EmptyStageMood (z-20 > z-10)'
  );

  const threadEmptyMatch = threadViewSrc.match(
    /if\s*\(!contact\s*\|\|\s*!senderKey\)\s*\{[\s\S]*?<\/main>/
  );
  assert.ok(threadEmptyMatch, 'ClassicContactThreadView empty branch should exist');
  assert.ok(
    /z-20[^"]*desktop-drag-region|desktop-drag-region[^"]*z-20/.test(threadEmptyMatch[0]),
    'ClassicContactThreadView empty state drag strip must sit above EmptyStageMood (z-20 > z-10)'
  );

  const bubbleStreamSrc = fs.readFileSync(
    path.resolve(testsDir, '../src/tg/TelegramBubbleStream.tsx'),
    'utf8'
  );
  const tgEmptyMatch = bubbleStreamSrc.match(
    /if\s*\(!activeChat\)\s*\{[\s\S]*?<\/main>/
  );
  assert.ok(tgEmptyMatch, 'TelegramBubbleStream empty branch should exist');
  assert.ok(
    /z-20[^"]*desktop-drag-region|desktop-drag-region[^"]*z-20/.test(tgEmptyMatch[0]),
    'TelegramBubbleStream empty state drag strip must sit above EmptyStageMood (z-20 > z-10)'
  );

  const inspectorSrc = fs.readFileSync(
    path.resolve(testsDir, '../src/tg/TelegramContactInspector.tsx'),
    'utf8'
  );
  const inspectorAsideMatch = inspectorSrc.match(
    /className="([^"]*tg-inspector-floating-drawer[^"]*)"/
  );
  assert.ok(inspectorAsideMatch, 'TelegramContactInspector drawer root should exist');
  assert.ok(
    !inspectorAsideMatch[1].includes('desktop-no-drag'),
    'TelegramContactInspector root aside must not set desktop-no-drag over its topbar'
  );
  assert.ok(
    /tg-inspector-topbar[^"]*desktop-drag-region/.test(inspectorSrc),
    'TelegramContactInspector topbar should declare desktop-drag-region'
  );

  const msgListSrc = fs.readFileSync(
    path.resolve(testsDir, '../src/components/MessageList.tsx'),
    'utf8'
  );
  assert.ok(
    /const\s+drilledContactKey\s*=\s*isContactListMode\s*\?\s*''\s*:\s*activeContact\?\.senderKey/.test(
      msgListSrc
    ),
    'MessageList scroll-to-top effect must ignore activeContact changes while in contacts directory mode'
  );
}

console.log('desktopWindowDrag tests passed');
