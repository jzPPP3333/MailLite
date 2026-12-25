import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ByteBudgetLRU,
  createByteBudgetedClassicThreadCache,
  createByteBudgetedDetailCache,
  createByteBudgetedTGStreamCache,
  estimateMessageBytes,
  estimateMessageListBytes,
  parseHostVisibilityEvent,
  reportHostDraftState,
} from '../src/utils/byteBudgetLru.ts';

interface TestMessage {
  id: number;
  subject?: string;
  html_body?: string;
  attachments?: unknown[];
}

function makeMessage(id: number, subject = ''): TestMessage {
  return { id, subject };
}

test('ByteBudgetLRU enforces maxEntries and refreshes order on get', () => {
  const cache = new ByteBudgetLRU<string, string>({
    maxEntries: 2,
    maxBytes: 10_000,
    estimateBytes: (value) => value.length,
  });

  cache.set('a', 'aa');
  cache.set('b', 'bb');
  assert.deepEqual(cache.keys(), ['a', 'b']);
  assert.deepEqual(cache.entries(), [
    ['a', 'aa'],
    ['b', 'bb'],
  ]);

  // get 命中后 a 成为最近使用项，再写入 c 时应淘汰 b
  assert.equal(cache.get('a'), 'aa');
  cache.set('c', 'cc');
  assert.equal(cache.size, 2);
  assert.equal(cache.peek('b'), undefined);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('a'), true);
  assert.equal(cache.has('c'), true);
  assert.deepEqual(cache.keys(), ['a', 'c']);
  assert.deepEqual(cache.stats(), {
    entries: 2,
    bytes: 4,
    maxEntries: 2,
    maxBytes: 10_000,
  });

  // peek / has 不刷新 LRU 顺序
  cache.peek('a');
  cache.has('a');
  cache.set('d', 'dd');
  assert.deepEqual(cache.keys(), ['c', 'd']);
});

test('ByteBudgetLRU enforces maxBytes and recalculates bytes on overwrite', () => {
  const cache = new ByteBudgetLRU<string, string>({
    maxEntries: 10,
    maxBytes: 10,
    estimateBytes: (value) => value.length,
  });

  cache.set('a', '1234');
  cache.set('b', '1234');
  assert.equal(cache.stats().bytes, 8);

  // 写入 c 后总字节 12 > 10，淘汰最旧的 a
  cache.set('c', '1234');
  assert.deepEqual(cache.keys(), ['b', 'c']);
  assert.equal(cache.stats().entries, 2);
  assert.equal(cache.stats().bytes, 8);

  // 覆盖写入 b 放大字节数：b(8) + c(4) = 12 > 10，淘汰 c
  cache.set('b', '12345678');
  assert.deepEqual(cache.keys(), ['b']);
  assert.equal(cache.stats().entries, 1);
  assert.equal(cache.stats().bytes, 8);

  // 覆盖写入 b 缩小字节数：仅更新统计
  cache.set('b', '12');
  assert.equal(cache.stats().entries, 1);
  assert.equal(cache.stats().bytes, 2);

  // 删除与清空
  cache.set('c', '34');
  assert.equal(cache.delete('b'), true);
  assert.equal(cache.delete('missing'), false);
  assert.equal(cache.stats().entries, 1);
  assert.equal(cache.stats().bytes, 2);
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.stats().bytes, 0);
});

test('ByteBudgetLRU keeps a single oversized entry and evicts all older entries', () => {
  const cache = new ByteBudgetLRU<string, string>({
    maxEntries: 10,
    maxBytes: 5,
    estimateBytes: (value) => value.length,
  });

  cache.set('a', '1234');
  cache.set('b', '45');
  assert.deepEqual(cache.keys(), ['b']);
  assert.equal(cache.stats().bytes, 2);

  cache.set('huge', '1234567890');
  assert.deepEqual(cache.keys(), ['huge']);
  assert.equal(cache.size, 1);
  assert.equal(cache.stats().entries, 1);
  assert.equal(cache.stats().bytes, 10);
  assert.equal(cache.peek('huge'), '1234567890');

  // 后续写入普通条目时，超限的旧条目被驱逐
  cache.set('small', '12');
  assert.deepEqual(cache.keys(), ['small']);
  assert.equal(cache.stats().bytes, 2);
});

test('ByteBudgetLRU pruneExcept keeps target, releases others and resets stats', () => {
  const cache = new ByteBudgetLRU<string, string>({
    maxEntries: 10,
    maxBytes: 100,
    estimateBytes: (value) => value.length,
  });
  cache.set('a', '111');
  cache.set('b', '22');
  cache.set('c', '3333');

  assert.equal(cache.pruneExcept('b'), 2);
  assert.deepEqual(cache.keys(), ['b']);
  assert.equal(cache.size, 1);
  assert.deepEqual(cache.stats(), {
    entries: 1,
    bytes: 2,
    maxEntries: 10,
    maxBytes: 100,
  });

  // 目标不存在时释放全部条目
  assert.equal(cache.pruneExcept('missing'), 1);
  assert.equal(cache.size, 0);
  assert.equal(cache.stats().bytes, 0);

  cache.set('a', '1');
  cache.set('b', '2');
  assert.equal(cache.pruneExcept(null), 2);
  assert.equal(cache.size, 0);
  assert.equal(cache.stats().bytes, 0);
  assert.equal(cache.pruneExcept('a'), 0);
});

test('estimateMessageBytes uses 512B base + UTF-16 string bytes + attachment bytes', () => {
  const msg = {
    html_body: 'ab', // 2 字符 -> 4B
    text_body: 'abc', // 3 -> 6B
    translated_html: 'a', // 1 -> 2B
    translated_body: 'bc', // 2 -> 4B
    subject: 'sub', // 3 -> 6B
    translated_subject: '主题', // 2 UTF-16 码元 -> 4B
    snippet: 'sn', // 2 -> 4B
    from_name: 'Fr', // 2 -> 4B
    from_address: 'a@b.c', // 5 -> 10B
    to_address: 'x@y.z', // 5 -> 10B
    attachments: [{}, {}], // 2 * 128 = 256B
  };
  // 512 + (2+3+1+2+3+2+2+2+5+5) * 2 + 256 = 512 + 54 + 256 = 822
  assert.equal(estimateMessageBytes(msg), 822);

  // 空消息仅保留基础开销
  assert.equal(estimateMessageBytes({}), 512);
  assert.equal(estimateMessageBytes({ attachments: [] }), 512);

  // 代理对（emoji）按 UTF-16 长度 2 计 -> 4B
  assert.equal(estimateMessageBytes({ subject: '😀' }), 512 + 4);

  // 列表估算：256B 基础开销 + 每项估算之和
  const other = makeMessage(2, 'hi');
  assert.equal(estimateMessageListBytes([]), 256);
  assert.equal(
    estimateMessageListBytes([msg, other]),
    256 + 822 + estimateMessageBytes(other)
  );
});

test('createByteBudgetedDetailCache evicts by entries and bytes', () => {
  const entryLimited = createByteBudgetedDetailCache<TestMessage>({
    maxEntries: 2,
    maxBytes: 1024 * 1024,
  });
  entryLimited.set(makeMessage(1, 'a'));
  entryLimited.set(makeMessage(2, 'b'));
  assert.equal(entryLimited.get(1)?.id, 1); // 刷新 1 的访问顺序
  entryLimited.set(makeMessage(3, 'c'));
  assert.equal(entryLimited.size(), 2);
  assert.equal(entryLimited.get(2), undefined);
  assert.equal(entryLimited.get(1)?.id, 1);
  assert.equal(entryLimited.get(3)?.id, 3);
  assert.deepEqual(entryLimited.stats(), {
    entries: 2,
    bytes:
      estimateMessageBytes(makeMessage(1, 'a')) +
      estimateMessageBytes(makeMessage(3, 'c')),
    maxEntries: 2,
    maxBytes: 1024 * 1024,
  });

  const byteLimited = createByteBudgetedDetailCache<TestMessage>({
    maxEntries: 10,
    maxBytes: 1100,
  });
  // 每条约 516B，两条 1032B 可容纳，三条 1548B 超限
  byteLimited.set(makeMessage(1, 'aa'));
  byteLimited.set(makeMessage(2, 'bb'));
  assert.equal(byteLimited.stats().bytes, 1032);
  byteLimited.set(makeMessage(3, 'cc'));
  assert.equal(byteLimited.stats().entries, 2);
  assert.equal(byteLimited.stats().bytes, 1032);
  assert.equal(byteLimited.get(1), undefined);
  assert.equal(byteLimited.get(2)?.id, 2);
  assert.equal(byteLimited.get(3)?.id, 3);

  // 覆盖写入同步更新字节数：2 变成 712B，与 3 合计 1228B 超限，淘汰最旧的 3
  byteLimited.set(makeMessage(2, 'x'.repeat(100)));
  assert.equal(byteLimited.stats().entries, 1);
  assert.equal(
    byteLimited.stats().bytes,
    estimateMessageBytes(makeMessage(2, 'x'.repeat(100)))
  );
  assert.equal(byteLimited.get(3), undefined);
  assert.equal(byteLimited.get(2)?.subject?.length, 100);
});

test('createByteBudgetedDetailCache patch / patchAll keep byte stats in sync', () => {
  const cache = createByteBudgetedDetailCache<TestMessage>({
    maxEntries: 10,
    maxBytes: 1024 * 1024,
  });
  cache.set(makeMessage(1, 'a'));
  cache.set(makeMessage(2, 'b'));
  assert.equal(
    cache.stats().bytes,
    estimateMessageBytes(makeMessage(1, 'a')) +
      estimateMessageBytes(makeMessage(2, 'b'))
  );

  cache.patch(1, (prev) => ({
    ...prev,
    subject: 'a'.repeat(100),
    html_body: 'h'.repeat(10),
  }));
  const patched = cache.get(1);
  assert.ok(patched);
  assert.equal(patched?.subject?.length, 100);
  assert.equal(
    cache.stats().bytes,
    estimateMessageBytes(patched!) + estimateMessageBytes(makeMessage(2, 'b'))
  );

  cache.patchAll((prev) => ({ ...prev, subject: 'zz' }));
  assert.equal(cache.get(1)?.subject, 'zz');
  assert.equal(cache.get(2)?.subject, 'zz');
  // patchAll 保留其余字段（id=1 的 html_body 仍在），字节统计同步更新
  assert.equal(
    cache.stats().bytes,
    estimateMessageBytes({ subject: 'zz', html_body: 'h'.repeat(10) }) +
      estimateMessageBytes(makeMessage(2, 'zz'))
  );

  cache.delete(1);
  assert.equal(cache.size(), 1);
  assert.equal(cache.stats().bytes, estimateMessageBytes(makeMessage(2, 'zz')));
  cache.clear();
  assert.equal(cache.size(), 0);
  assert.equal(cache.stats().entries, 0);
  assert.equal(cache.stats().bytes, 0);
});

test('createByteBudgetedDetailCache pruneExcept releases non-kept details', () => {
  const cache = createByteBudgetedDetailCache<TestMessage>({
    maxEntries: 10,
    maxBytes: 1024 * 1024,
  });
  cache.set(makeMessage(1, 'one'));
  cache.set(makeMessage(2, 'two'));
  cache.set(makeMessage(3, 'three'));

  assert.equal(cache.pruneExcept(2), 2);
  assert.equal(cache.size(), 1);
  assert.equal(cache.get(1), undefined);
  assert.equal(cache.get(3), undefined);
  assert.equal(cache.get(2)?.subject, 'two');
  assert.deepEqual(cache.stats(), {
    entries: 1,
    bytes: estimateMessageBytes(makeMessage(2, 'two')),
    maxEntries: 10,
    maxBytes: 1024 * 1024,
  });

  assert.equal(cache.pruneExcept(null), 1);
  assert.equal(cache.size(), 0);
  assert.equal(cache.stats().entries, 0);
  assert.equal(cache.stats().bytes, 0);
});

test('createByteBudgetedDetailCache fetchOrReuse dedupes inflight and applies pending patches', async () => {
  const cache = createByteBudgetedDetailCache<TestMessage>({
    maxEntries: 4,
    maxBytes: 1024 * 1024,
  });
  cache.set(makeMessage(9, 'cached'));
  let loaderCalls = 0;
  const cached = await cache.fetchOrReuse(9, async () => {
    loaderCalls += 1;
    return makeMessage(9, 'loaded');
  });
  assert.equal(loaderCalls, 0);
  assert.equal(cached.subject, 'cached');
  cache.clear();

  let resolveLoader: (value: TestMessage) => void = () => {};
  const loader = (id: number) => {
    loaderCalls += 1;
    const { promise, resolve } = Promise.withResolvers<TestMessage>();
    resolveLoader = resolve;
    return promise;
  };
  const p1 = cache.fetchOrReuse(7, loader);
  const p2 = cache.fetchOrReuse(7, loader);
  assert.equal(loaderCalls, 1);
  assert.equal(p1, p2);

  cache.patch(7, (prev) => ({ ...prev, subject: `${prev.subject}-patched` }));
  resolveLoader(makeMessage(7, 'hello'));
  const resolved = await p1;
  assert.equal(resolved.subject, 'hello-patched');
  assert.equal(cache.get(7)?.subject, 'hello-patched');
  assert.equal(cache.stats().entries, 1);
  assert.equal(cache.stats().bytes, estimateMessageBytes(resolved));

  const refreshed = await cache.fetchOrReuse(
    9,
    async () => makeMessage(9, 'fresh'),
    true
  );
  assert.equal(refreshed.subject, 'fresh');
  assert.equal(cache.get(9)?.subject, 'fresh');
});

test('createByteBudgetedTGStreamCache evicts by entries and bytes and keeps stats synced on patch', () => {
  const cache = createByteBudgetedTGStreamCache<TestMessage>({
    maxEntries: 2,
    maxBytes: 1024 * 1024,
  });
  cache.set('stream-a', {
    items: [makeMessage(1, 'a')],
    total: 1,
  });
  cache.set('stream-b', {
    items: [makeMessage(2, 'b')],
    total: 1,
  });
  assert.equal(cache.get('stream-a')?.items[0]?.id, 1);
  cache.set('stream-c', {
    items: [makeMessage(3, 'c')],
    total: 1,
  });
  assert.equal(cache.get('stream-b'), undefined);
  assert.equal(cache.get('stream-a')?.items[0]?.id, 1);
  assert.equal(cache.get('stream-c')?.items[0]?.id, 3);
  assert.equal(cache.stats().entries, 2);
  assert.equal(
    cache.stats().bytes,
    estimateMessageListBytes([makeMessage(1, 'a')]) +
      estimateMessageListBytes([makeMessage(3, 'c')])
  );

  const byteLimited = createByteBudgetedTGStreamCache<TestMessage>({
    maxEntries: 10,
    maxBytes: 1600,
  });
  // 空主题快照 = 256 + 512 = 768B；两份 1536B 可容纳，第三份 2304B 超限
  byteLimited.set('s1', { items: [makeMessage(1)], total: 1 });
  byteLimited.set('s2', { items: [makeMessage(2)], total: 1 });
  assert.equal(byteLimited.stats().bytes, 1536);
  byteLimited.set('s3', { items: [makeMessage(3)], total: 1 });
  assert.equal(byteLimited.stats().entries, 2);
  assert.equal(byteLimited.stats().bytes, 1536);
  assert.equal(byteLimited.get('s1'), undefined);
  assert.ok(byteLimited.get('s2'));
  assert.ok(byteLimited.get('s3'));

  const patchCache = createByteBudgetedTGStreamCache<TestMessage>({
    maxEntries: 4,
    maxBytes: 1024 * 1024,
  });
  patchCache.set('p1', {
    items: [makeMessage(1, 'a')],
    total: 5,
  });
  patchCache.set('p2', {
    items: [makeMessage(2, 'b')],
    total: 3,
  });
  const initialBytes = patchCache.stats().bytes;
  assert.equal(initialBytes, 2 * estimateMessageListBytes([makeMessage(0, 'a')]));

  patchCache.patchMessage(1, (msg) => ({
    ...msg,
    subject: 'a'.repeat(50),
    html_body: 'x'.repeat(10),
  }));
  const patchedItems = [patchCache.get('p1')!.items[0]!];
  const otherItems = [patchCache.get('p2')!.items[0]!];
  assert.equal(
    patchCache.stats().bytes,
    estimateMessageListBytes(patchedItems) +
      estimateMessageListBytes(otherItems)
  );
  assert.equal(patchCache.get('p1')?.items[0]?.subject?.length, 50);

  patchCache.patchAllMessages((msg) => ({ ...msg, subject: 'zz' }));
  assert.equal(patchCache.get('p1')?.items[0]?.subject, 'zz');
  assert.equal(patchCache.get('p2')?.items[0]?.subject, 'zz');
  // patchAllMessages 保留其余字段（p1 的 html_body 仍在），字节统计同步更新
  assert.equal(
    patchCache.stats().bytes,
    estimateMessageListBytes([
      { id: 0, subject: 'zz', html_body: 'x'.repeat(10) },
    ]) + estimateMessageListBytes([makeMessage(0, 'zz')])
  );

  patchCache.removeMessage(1);
  assert.equal(patchCache.get('p1')?.items.length, 0);
  assert.equal(patchCache.get('p1')?.total, 4);
  assert.equal(patchCache.get('p2')?.items.length, 1);
  assert.equal(
    patchCache.stats().bytes,
    estimateMessageListBytes([]) +
      estimateMessageListBytes([makeMessage(2, 'zz')])
  );

  patchCache.removeMessage(999);
  assert.equal(patchCache.stats().entries, 2);
});

test('createByteBudgetedTGStreamCache invalidateMatching / pruneExcept / clear', () => {
  const cache = createByteBudgetedTGStreamCache<TestMessage>({
    maxEntries: 10,
    maxBytes: 1024 * 1024,
  });
  cache.set('sender:a|1', { items: [makeMessage(1, 'a')], total: 1 });
  cache.set('sender:b|1', { items: [makeMessage(2, 'b')], total: 1 });
  cache.set('channel:9|1', { items: [makeMessage(3, 'c')], total: 1 });

  assert.equal(
    cache.invalidateMatching((key) => key.startsWith('sender:')),
    2
  );
  assert.equal(cache.get('sender:a|1'), undefined);
  assert.equal(cache.get('sender:b|1'), undefined);
  assert.ok(cache.get('channel:9|1'));
  assert.equal(cache.stats().entries, 1);
  assert.equal(
    cache.stats().bytes,
    estimateMessageListBytes([makeMessage(3, 'c')])
  );

  cache.set('k1', { items: [makeMessage(4, 'd')], total: 1 });
  cache.set('k2', { items: [makeMessage(5, 'e')], total: 1 });
  assert.equal(cache.pruneExcept('k2'), 2);
  assert.equal(cache.get('channel:9|1'), undefined);
  assert.equal(cache.get('k1'), undefined);
  assert.equal(cache.get('k2')?.items[0]?.id, 5);
  assert.deepEqual(cache.stats(), {
    entries: 1,
    bytes: estimateMessageListBytes([makeMessage(5, 'e')]),
    maxEntries: 10,
    maxBytes: 1024 * 1024,
  });

  assert.equal(cache.pruneExcept(null), 1);
  assert.equal(cache.stats().entries, 0);
  assert.equal(cache.stats().bytes, 0);

  cache.set('k3', { items: [makeMessage(6, 'f')], total: 1 });
  cache.clear();
  assert.equal(cache.get('k3'), undefined);
  assert.equal(cache.stats().entries, 0);
  assert.equal(cache.stats().bytes, 0);
});

test('createByteBudgetedClassicThreadCache evicts by entries and bytes', () => {
  const cache = createByteBudgetedClassicThreadCache<TestMessage>({
    maxEntries: 2,
    maxBytes: 1024 * 1024,
  });
  const snap = (id: number, subject: string) => ({
    items: [makeMessage(id, subject)],
    total: 1,
    hasMoreOlder: false,
    updatedAt: id,
  });
  cache.set('k1', snap(1, 'a'));
  cache.set('k2', snap(2, 'b'));
  assert.equal(cache.get('k1')?.items[0]?.id, 1);
  cache.set('k3', snap(3, 'c'));
  assert.equal(cache.get('k2'), undefined);
  assert.equal(cache.get('k1')?.items[0]?.id, 1);
  assert.equal(cache.get('k3')?.items[0]?.id, 3);
  assert.equal(cache.stats().entries, 2);
  assert.equal(
    cache.stats().bytes,
    estimateMessageListBytes([makeMessage(1, 'a')]) +
      estimateMessageListBytes([makeMessage(3, 'c')])
  );

  const byteLimited = createByteBudgetedClassicThreadCache<TestMessage>({
    maxEntries: 10,
    maxBytes: 1600,
  });
  byteLimited.set('b1', {
    items: [makeMessage(1)],
    total: 1,
    hasMoreOlder: true,
    updatedAt: 1,
  });
  byteLimited.set('b2', {
    items: [makeMessage(2)],
    total: 1,
    hasMoreOlder: false,
    updatedAt: 2,
  });
  assert.equal(byteLimited.stats().bytes, 1536);
  byteLimited.set('b3', {
    items: [makeMessage(3)],
    total: 1,
    hasMoreOlder: false,
    updatedAt: 3,
  });
  assert.equal(byteLimited.stats().entries, 2);
  assert.equal(byteLimited.stats().bytes, 1536);
  assert.equal(byteLimited.get('b1'), undefined);
  assert.ok(byteLimited.get('b2'));
  assert.ok(byteLimited.get('b3'));
});

test('createByteBudgetedClassicThreadCache patch / remove / pruneExcept / clear keep stats synced', () => {
  const cache = createByteBudgetedClassicThreadCache<TestMessage>({
    maxEntries: 10,
    maxBytes: 1024 * 1024,
  });
  cache.set('k1', {
    items: [makeMessage(1, 'a'), makeMessage(2, 'b')],
    total: 5,
    hasMoreOlder: true,
    updatedAt: 10,
  });
  cache.set('k2', {
    items: [makeMessage(3, 'c')],
    total: 2,
    hasMoreOlder: false,
    updatedAt: 20,
  });

  cache.patchMessage(1, (item) => ({
    ...item,
    subject: 'a'.repeat(40),
    html_body: 'h'.repeat(8),
  }));
  const k1Items = cache.get('k1')!.items;
  const k2Items = cache.get('k2')!.items;
  assert.equal(k1Items[0]?.subject?.length, 40);
  assert.equal(k1Items[1]?.subject, 'b');
  assert.equal(
    cache.stats().bytes,
    estimateMessageListBytes(k1Items) + estimateMessageListBytes(k2Items)
  );

  // 未命中的 patch 不改变字节统计
  const beforeNoopPatch = cache.stats().bytes;
  cache.patchMessage(999, (item) => ({ ...item, subject: 'nope' }));
  assert.equal(cache.stats().bytes, beforeNoopPatch);

  cache.removeMessage(1);
  const k1AfterRemove = cache.get('k1')!;
  assert.equal(k1AfterRemove.items.length, 1);
  assert.equal(k1AfterRemove.items[0]?.id, 2);
  assert.equal(k1AfterRemove.total, 4);
  assert.equal(
    cache.stats().bytes,
    estimateMessageListBytes(k1AfterRemove.items) +
      estimateMessageListBytes(k2Items)
  );

  cache.removeMessage(999);
  assert.equal(cache.stats().entries, 2);

  cache.set('k3', {
    items: [makeMessage(4, 'd')],
    total: 1,
    hasMoreOlder: false,
    updatedAt: 30,
  });
  assert.equal(cache.pruneExcept('k2'), 2);
  assert.equal(cache.get('k1'), undefined);
  assert.equal(cache.get('k3'), undefined);
  assert.equal(cache.get('k2')?.items[0]?.id, 3);
  assert.deepEqual(cache.stats(), {
    entries: 1,
    bytes: estimateMessageListBytes(k2Items),
    maxEntries: 10,
    maxBytes: 1024 * 1024,
  });

  assert.equal(cache.pruneExcept('missing'), 1);
  assert.equal(cache.stats().entries, 0);
  assert.equal(cache.stats().bytes, 0);

  cache.set('k4', {
    items: [makeMessage(5, 'e')],
    total: 1,
    hasMoreOlder: false,
    updatedAt: 40,
  });
  cache.clear();
  assert.equal(cache.get('k4'), undefined);
  assert.equal(cache.stats().entries, 0);
  assert.equal(cache.stats().bytes, 0);
});

test('parseHostVisibilityEvent parses visible / hidden payload shapes', () => {
  const asEvent = (detail: unknown) => ({ detail }) as unknown as Event;
  assert.equal(parseHostVisibilityEvent(asEvent({ visible: true })), true);
  assert.equal(parseHostVisibilityEvent(asEvent({ visible: false })), false);
  assert.equal(parseHostVisibilityEvent(asEvent({ hidden: true })), false);
  assert.equal(parseHostVisibilityEvent(asEvent({ hidden: false })), true);
  assert.equal(parseHostVisibilityEvent(asEvent({ hidden: 'hidden' })), false);
  assert.equal(parseHostVisibilityEvent(asEvent({ hidden: 'visible' })), true);
  assert.equal(parseHostVisibilityEvent(asEvent('hidden')), false);
  assert.equal(parseHostVisibilityEvent(asEvent('visible')), true);
  assert.equal(parseHostVisibilityEvent(asEvent({ visible: 'hidden' })), false);
  assert.equal(parseHostVisibilityEvent(asEvent({ visible: 'visible' })), true);
  assert.equal(parseHostVisibilityEvent(asEvent({ state: 'hidden' })), false);
  assert.equal(parseHostVisibilityEvent(asEvent({})), null);
  assert.equal(parseHostVisibilityEvent(asEvent(undefined)), null);
  assert.equal(parseHostVisibilityEvent({} as Event), null);
});

test('reportHostDraftState calls host bridges defensively and dispatches CustomEvent', () => {
  const hostCalls: unknown[] = [];
  const events: Array<{ type: string; detail: unknown }> = [];
  const previousWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {
    __MAILLITE_HOST__: {
      setDraftState: (payload: unknown) => {
        hostCalls.push(payload);
      },
    },
    mailliteHost: {
      setDraftState: () => {
        throw new Error('host bridge failure should be isolated');
      },
    },
    maillite: {
      setDraftState: (payload: unknown) => {
        hostCalls.push(payload);
      },
    },
    dispatchEvent: (ev: Event) => {
      events.push({
        type: ev.type,
        detail: (ev as CustomEvent).detail,
      });
      return true;
    },
  };
  try {
    assert.doesNotThrow(() =>
      reportHostDraftState({ hasUnsavedDraft: true, route: '/tg' })
    );
    assert.deepEqual(hostCalls, [
      { hasUnsavedDraft: true, route: '/tg' },
      { hasUnsavedDraft: true, route: '/tg' },
    ]);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, 'maillite:draft-state');
    const detail = events[0]?.detail as {
      hasUnsavedDraft: boolean;
      route: string;
      updatedAt: number;
    };
    assert.equal(detail.hasUnsavedDraft, true);
    assert.equal(detail.route, '/tg');
    assert.equal(typeof detail.updatedAt, 'number');

    // 纯浏览器环境（无宿主桥接）仍派发事件且无异常
    (globalThis as Record<string, unknown>).window = {
      dispatchEvent: (ev: Event) => {
        events.push({
          type: ev.type,
          detail: (ev as CustomEvent).detail,
        });
        return true;
      },
    };
    assert.doesNotThrow(() =>
      reportHostDraftState({ hasUnsavedDraft: false, route: '/' })
    );
    assert.equal(events.length, 2);
    const secondDetail = events[1]?.detail as {
      hasUnsavedDraft: boolean;
      route: string;
    };
    assert.equal(secondDetail.hasUnsavedDraft, false);
    assert.equal(secondDetail.route, '/');
  } finally {
    if (previousWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = previousWindow;
    }
  }

  // 无 window（非浏览器环境）调用无副作用
  assert.doesNotThrow(() =>
    reportHostDraftState({ hasUnsavedDraft: true, route: '/' })
  );
});
