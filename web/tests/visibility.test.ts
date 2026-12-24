import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  HOST_VISIBILITY_EVENT,
  __resetAppVisibilityForTest,
  getAppVisible,
  subscribeAppVisibility,
} from '../src/hooks/useAppVisibility.ts';

class MockDocumentElement {
  attrs = new Map<string, string>();

  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }

  removeAttribute(name: string) {
    this.attrs.delete(name);
  }

  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
}

type MockListener = (event: unknown) => void;

class MockDocument {
  visibilityState = 'visible';
  documentElement = new MockDocumentElement();
  listeners = new Map<string, Set<MockListener>>();

  addEventListener(type: string, listener: MockListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: MockListener) {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type: string) {
    return this.listeners.get(type)?.size ?? 0;
  }

  emit(type: string, event: unknown = { type }) {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener(event);
    }
  }
}

class MockWindow {
  listeners = new Map<string, Set<MockListener>>();

  addEventListener(type: string, listener: MockListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: MockListener) {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type: string) {
    return this.listeners.get(type)?.size ?? 0;
  }

  dispatchEvent(event: Event) {
    for (const listener of Array.from(this.listeners.get(event.type) ?? [])) {
      listener(event);
    }
    return true;
  }
}

function installGlobals(doc: MockDocument | null, win: MockWindow | null) {
  const g = globalThis as Record<string, unknown>;
  if (doc) g.document = doc;
  else delete g.document;
  if (win) g.window = win;
  else delete g.window;
}

function resetEnv(doc: MockDocument, win: MockWindow) {
  installGlobals(doc, win);
  __resetAppVisibilityForTest();
}

// ==================== 1. useAppVisibility 统一可见性 ====================
{
  const doc = new MockDocument();
  const win = new MockWindow();
  resetEnv(doc, win);

  assert.equal(getAppVisible(), true, '初始可见');
  assert.equal(doc.documentElement.getAttribute('data-mh-hidden'), null);
  assert.equal(doc.listenerCount('visibilitychange'), 1, '应绑定 document 可见性监听');
  assert.equal(win.listenerCount(HOST_VISIBILITY_EVENT), 1, '应绑定宿主可见性监听');

  const events: boolean[] = [];
  const unsubscribe = subscribeAppVisibility((visible) => events.push(visible));

  // document hidden <-> visible
  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), false);
  assert.deepEqual(events, [false]);
  assert.equal(doc.documentElement.getAttribute('data-mh-hidden'), '1');

  doc.visibilityState = 'visible';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), true);
  assert.deepEqual(events, [false, true]);
  assert.equal(doc.documentElement.getAttribute('data-mh-hidden'), null);

  // desktop host visibility event
  win.dispatchEvent(
    new CustomEvent(HOST_VISIBILITY_EVENT, { detail: { visible: false } })
  );
  assert.equal(getAppVisible(), false);
  assert.deepEqual(events, [false, true, false]);
  assert.equal(doc.documentElement.getAttribute('data-mh-hidden'), '1');

  // host 隐藏期间 document 事件不能改变有效可见性
  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), false);
  assert.deepEqual(events, [false, true, false]);
  doc.visibilityState = 'visible';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), false, 'host 隐藏时 document 可见仍应不可见');
  assert.deepEqual(events, [false, true, false]);
  assert.equal(doc.documentElement.getAttribute('data-mh-hidden'), '1');

  win.dispatchEvent(
    new CustomEvent(HOST_VISIBILITY_EVENT, { detail: { visible: true } })
  );
  assert.equal(getAppVisible(), true);
  assert.deepEqual(events, [false, true, false, true]);
  assert.equal(doc.documentElement.getAttribute('data-mh-hidden'), null);

  // document 隐藏期间 host 恢复可见仍应保持不可见，两者都可见才恢复
  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), false);
  win.dispatchEvent(
    new CustomEvent(HOST_VISIBILITY_EVENT, { detail: { visible: false } })
  );
  win.dispatchEvent(
    new CustomEvent(HOST_VISIBILITY_EVENT, { detail: { visible: true } })
  );
  assert.equal(getAppVisible(), false, 'document 隐藏时 host 可见仍应不可见');
  assert.equal(doc.documentElement.getAttribute('data-mh-hidden'), '1');
  doc.visibilityState = 'visible';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), true);
  assert.deepEqual(events, [false, true, false, true, false, true]);
  assert.equal(doc.documentElement.getAttribute('data-mh-hidden'), null);

  // 取消订阅后不再触发回调
  unsubscribe();
  const countBeforeUnsubscribe = events.length;
  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), false);
  assert.equal(events.length, countBeforeUnsubscribe, '取消订阅后不应再收到回调');
  doc.visibilityState = 'visible';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), true);
  assert.equal(events.length, countBeforeUnsubscribe);

  // __resetAppVisibilityForTest 清理旧监听器并按新全局环境重新初始化
  const nextDoc = new MockDocument();
  const nextWin = new MockWindow();
  installGlobals(nextDoc, nextWin);
  __resetAppVisibilityForTest();
  assert.equal(doc.listenerCount('visibilitychange'), 0, '旧 document 监听器应被清理');
  assert.equal(win.listenerCount(HOST_VISIBILITY_EVENT), 0, '旧 window 监听器应被清理');
  assert.equal(nextDoc.listenerCount('visibilitychange'), 1, '新 document 应重新绑定');
  assert.equal(nextWin.listenerCount(HOST_VISIBILITY_EVENT), 1, '新 window 应重新绑定');
  assert.equal(getAppVisible(), true);
  assert.equal(nextDoc.documentElement.getAttribute('data-mh-hidden'), null);

  // 旧的 document 事件在 reset 后不应再影响状态
  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), true);

  // reset 时若当前 document 已隐藏，应立即同步状态与属性
  const hiddenDoc = new MockDocument();
  hiddenDoc.visibilityState = 'hidden';
  const hiddenWin = new MockWindow();
  installGlobals(hiddenDoc, hiddenWin);
  __resetAppVisibilityForTest();
  assert.equal(getAppVisible(), false);
  assert.equal(hiddenDoc.documentElement.getAttribute('data-mh-hidden'), '1');

  // 无 DOM 环境（SSR）默认可见
  installGlobals(null, null);
  __resetAppVisibilityForTest();
  assert.equal(getAppVisible(), true, '无 DOM 环境默认可见');
}

// ==================== 2. SSE 指数退避与后台合并去重 ====================
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../api/client' || specifier === '../api/client.ts') {
      return { url: 'stub:mailbox-api-client', shortCircuit: true };
    }
    if (specifier === '../platform/bridge' || specifier === '../platform/bridge.ts') {
      return { url: 'stub:mailbox-platform-bridge', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'stub:mailbox-api-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const api = { syncAll: async () => undefined };
          export function applyAccountOrder(ids) { return Array.isArray(ids) ? ids : []; }
        `,
      };
    }
    if (url === 'stub:mailbox-platform-bridge') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function emitHostNavigateLocal() {}
        `,
      };
    }
    return nextLoad(url, context);
  },
});

// 必须先安装 registerHooks 拦截 api/client 与 platform/bridge，静态 import 无法保证该加载顺序
const sse = await import('../src/hooks/useMailboxSSE.ts');

assert.deepEqual(
  [...sse.SSE_RECONNECT_DELAYS_MS],
  [2500, 5000, 10000, 30000],
  '退避序列常量应为 2.5s/5s/10s/30s'
);
assert.equal(sse.SSE_STABLE_RESET_MS, 10_000, '稳定重置窗口应为 10s');
assert.equal(sse.computeSSEReconnectDelayMs(0), 2500);
assert.equal(sse.computeSSEReconnectDelayMs(1), 5000);
assert.equal(sse.computeSSEReconnectDelayMs(2), 10000);
assert.equal(sse.computeSSEReconnectDelayMs(3), 30000);
assert.equal(sse.computeSSEReconnectDelayMs(5), 30000);
assert.equal(sse.computeSSEReconnectDelayMs(-1), 2500, '负数按 0 处理');
assert.equal(sse.computeSSEReconnectDelayMs(Number.NaN), 2500, '非有限数按 0 处理');
assert.equal(sse.computeSSEReconnectDelayMs(Number.POSITIVE_INFINITY), 2500);

{
  const doc = new MockDocument();
  const win = new MockWindow();
  resetEnv(doc, win);
  // 模拟切到后台
  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange');
  assert.equal(getAppVisible(), false, '已进入后台态');

  const coalescer = new sse.HiddenSSECoalescer();
  const calls = {
    overviewCounts: [] as Array<{ total: number }>,
    accountUpdated: [] as Array<{ id: number }>,
    accountDeleted: [] as number[],
    accountsReordered: [] as number[][],
    historySyncProgress: [] as Array<{ account_id?: number; synced?: number }>,
    newMessage: [] as Array<{ id: number }>,
    outboxUpdated: [] as Array<{ id: number; subject?: string }>,
  };
  const handlers = {
    onOverviewCounts: (counts: { total: number }) => calls.overviewCounts.push(counts),
    onAccountUpdated: (account: { id: number }) => calls.accountUpdated.push(account),
    onAccountDeleted: (accountId: number) => calls.accountDeleted.push(accountId),
    onAccountsReordered: (ids: number[]) => calls.accountsReordered.push(ids),
    onHistorySyncProgress: (payload: { account_id?: number; synced?: number }) =>
      calls.historySyncProgress.push(payload),
    onNewMessage: (msg: { id: number }) => calls.newMessage.push(msg),
    onOutboxUpdated: (item: { id: number; subject?: string }) =>
      calls.outboxUpdated.push(item),
    onFocusMessage: () => undefined,
  };

  // overview_counts 多条仅保留最新
  for (let total = 10; total <= 30; total += 10) {
    assert.equal(
      coalescer.enqueue({ type: 'overview_counts', payload: { total, unread: total / 2 } }),
      true
    );
  }
  // account_updated 同 ID 多次 + 不同 ID
  coalescer.enqueue({ type: 'account_updated', payload: { id: 7, email: 'v1@example.com' } });
  coalescer.enqueue({ type: 'account_updated', payload: { id: 9, email: 'b1@example.com' } });
  coalescer.enqueue({ type: 'account_updated', payload: { id: 7, email: 'v2@example.com' } });
  coalescer.enqueue({ type: 'account_updated', payload: { id: 7, email: 'v3@example.com' } });
  coalescer.enqueue({ type: 'account_updated', payload: { id: 9, email: 'b2@example.com' } });
  // account_deleted 应清理同账号已入队的 account_updated
  coalescer.enqueue({ type: 'account_updated', payload: { id: 8, email: 'gone@example.com' } });
  coalescer.enqueue({ type: 'account_deleted', payload: { id: 8 } });
  // accounts_reordered 仅保留最新
  coalescer.enqueue({ type: 'accounts_reordered', payload: { ordered_ids: [3, 2, 1] } });
  coalescer.enqueue({ type: 'accounts_reordered', payload: { ordered_ids: [2, 3, 1] } });
  // history_sync_progress 同账号多条按 account_id 去重
  coalescer.enqueue({ type: 'history_sync_progress', payload: { account_id: 5, synced: 10 } });
  coalescer.enqueue({ type: 'history_sync_progress', payload: { account_id: 6, synced: 5 } });
  coalescer.enqueue({ type: 'history_sync_progress', payload: { account_id: 5, synced: 50 } });
  coalescer.enqueue({ type: 'history_sync_progress', payload: { account_id: 5, synced: 90 } });
  coalescer.enqueue({ type: 'history_sync_progress', payload: { account_id: 6, synced: 15 } });
  // new_message 多条仅保留最新
  coalescer.enqueue({ type: 'new_message', payload: { id: 101 } });
  coalescer.enqueue({ type: 'new_message', payload: { id: 102 } });
  coalescer.enqueue({ type: 'new_message', payload: { id: 103 } });
  // outbox_updated 按 id 去重
  coalescer.enqueue({ type: 'outbox_updated', payload: { id: 1, subject: 'old' } });
  coalescer.enqueue({ type: 'outbox_updated', payload: { id: 2, subject: 'second' } });
  coalescer.enqueue({ type: 'outbox_updated', payload: { id: 1, subject: 'new' } });

  // 入队期间不触发任何业务回调
  assert.deepEqual(calls.overviewCounts, []);
  assert.deepEqual(calls.accountUpdated, []);
  assert.deepEqual(calls.accountDeleted, []);
  assert.deepEqual(calls.accountsReordered, []);
  assert.deepEqual(calls.historySyncProgress, []);
  assert.deepEqual(calls.newMessage, []);
  assert.deepEqual(calls.outboxUpdated, []);

  // 一次性导航/宿主事件保持立即派发，不进入合并队列
  assert.equal(coalescer.enqueue({ type: 'focus_message', payload: { message_id: 5 } }), false);
  assert.equal(coalescer.enqueue({ type: 'host_navigate', payload: { route: '/tg' } }), false);
  assert.equal(coalescer.enqueue({ type: 'oauth_flow_updated', payload: { id: 1 } }), false);
  assert.equal(coalescer.enqueue({ type: 'update_staged', payload: { version: 'v1' } }), false);

  coalescer.flush(handlers);

  assert.deepEqual(calls.overviewCounts, [{ total: 30, unread: 15 }], 'overview 仅冲刷最新一条');
  assert.deepEqual(calls.accountUpdated, [
    { id: 7, email: 'v3@example.com' },
    { id: 9, email: 'b2@example.com' },
  ], 'account_updated 按 id 去重且剔除已删除账号');
  assert.deepEqual(calls.accountDeleted, [8], 'account_deleted 应冲刷一次');
  assert.deepEqual(calls.accountsReordered, [[2, 3, 1]], 'reordered 仅冲刷最新');
  assert.deepEqual(calls.historySyncProgress, [
    { account_id: 5, synced: 90 },
    { account_id: 6, synced: 15 },
  ], 'history_sync_progress 按账号保留最新');
  assert.deepEqual(calls.newMessage, [{ id: 103 }], 'new_message 仅冲刷最新');
  assert.deepEqual(
    [...calls.outboxUpdated].sort((a, b) => a.id - b.id),
    [
      { id: 1, subject: 'new' },
      { id: 2, subject: 'second' },
    ],
    'outbox_updated 按 id 去重'
  );

  const flushedSnapshot = JSON.stringify(calls);
  // 重复 flush 不应重复触发
  coalescer.flush(handlers);
  assert.equal(JSON.stringify(calls), flushedSnapshot, '重复 flush 不应再次触发回调');

  // clear 丢弃未冲刷队列
  coalescer.enqueue({ type: 'overview_counts', payload: { total: 99, unread: 9 } });
  coalescer.clear();
  coalescer.flush(handlers);
  assert.equal(JSON.stringify(calls), flushedSnapshot, 'clear 后 flush 不应触发回调');

  // 清理环境
  installGlobals(null, null);
  __resetAppVisibilityForTest();
}

// ==================== 3. CSS 静态护栏 ====================
{
  const cssPath = fileURLToPath(new URL('../src/index.css', import.meta.url));
  const css = readFileSync(cssPath, 'utf8');

  assert.match(
    css,
    /html\[data-mh-hidden="1"\]\s*\*\s*,\s*html\[data-mh-hidden="1"\]\s*\*::before\s*,\s*html\[data-mh-hidden="1"\]\s*\*::after\s*\{[^}]*animation-play-state:\s*paused\s*!important;[^}]*transition-duration:\s*0s\s*!important;/,
    'index.css 应包含后台隐藏态零动画规则'
  );

  const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const declarations = Array.from(
    cssWithoutComments.matchAll(/will-change\s*:\s*([^;}]+)/gi)
  );
  assert.ok(declarations.length > 0, '应仍保留允许的 will-change 声明');
  const bannedTokens = ['width', 'height', 'grid-template-rows', 'flex-grow'];
  for (const match of declarations) {
    const value = match[1].trim().toLowerCase();
    for (const token of bannedTokens) {
      assert.equal(
        value.includes(token),
        false,
        `will-change 不应包含非合成器属性 "${token}": ${match[0].trim()}`
      );
    }
  }
}

console.log('visibility tests passed');
