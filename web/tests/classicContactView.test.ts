import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMailTimeBucketLabel,
  getMailTimeBucket,
  groupItemsByTimeBucket,
  mergeClassicThreadMessagesDesc,
  resolveClassicDetailContactTarget,
  shouldAutoScrollClassicThreadOnNewMessage,
} from '../src/utils/classicContactView.ts';

test('getMailTimeBucket 精准划分今天、昨天、本周与更早', () => {
  // 2026-12-16 是周三，周一为 12-14，昨天为 12-15，今天为 12-16
  const now = new Date(2026, 11, 16, 18, 0, 0).getTime();

  assert.equal(
    getMailTimeBucket(new Date(2026, 11, 16, 10, 24, 0).toISOString(), now),
    'today'
  );
  assert.equal(
    getMailTimeBucket(new Date(2026, 11, 15, 23, 9, 0).toISOString(), now),
    'yesterday'
  );
  assert.equal(
    getMailTimeBucket(new Date(2026, 11, 14, 12, 0, 0).toISOString(), now),
    'this_week'
  );
  assert.equal(
    getMailTimeBucket(new Date(2026, 11, 13, 23, 59, 0).toISOString(), now),
    'earlier'
  );
  assert.equal(getMailTimeBucket('', now), 'earlier');
});

test('groupItemsByTimeBucket 保留降序且连续合并相邻时间桶', () => {
  const now = new Date(2026, 11, 16, 18, 0, 0).getTime();
  const rows = [
    { id: 1, ts: new Date(2026, 11, 16, 11, 0, 0).toISOString() },
    { id: 2, ts: new Date(2026, 11, 16, 9, 0, 0).toISOString() },
    { id: 3, ts: new Date(2026, 11, 15, 20, 0, 0).toISOString() },
    { id: 4, ts: new Date(2026, 11, 10, 8, 0, 0).toISOString() },
  ];
  const groups = groupItemsByTimeBucket(rows, (r) => r.ts, now);
  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups.map((g) => [g.bucket, g.items.map((x) => x.id)]),
    [
      ['today', [1, 2]],
      ['yesterday', [3]],
      ['earlier', [4]],
    ]
  );

  const tr = (zh: string) => zh;
  assert.equal(formatMailTimeBucketLabel('today', tr), '今天');
  assert.equal(formatMailTimeBucketLabel('yesterday', tr), '昨天');
  assert.equal(formatMailTimeBucketLabel('this_week', tr), '本周');
  assert.equal(formatMailTimeBucketLabel('earlier', tr), '更早');
});

test('mergeClassicThreadMessagesDesc 去重保序且静默刷新保留已加载的更早历史', () => {
  const prev = [
    { id: 30, received_at: '2026-12-16T12:00:00Z', tag: 'old-30' },
    { id: 20, received_at: '2026-12-15T12:00:00Z', tag: 'old-20' },
    { id: 10, received_at: '2026-12-14T12:00:00Z', tag: 'old-10' },
  ];
  const refreshedHead = [
    { id: 40, received_at: '2026-12-16T13:00:00Z', tag: 'new-40' },
    { id: 30, received_at: '2026-12-16T12:00:00Z', tag: 'fresh-30' },
  ];

  const mergedReset = mergeClassicThreadMessagesDesc(prev, refreshedHead, true);
  assert.deepEqual(
    mergedReset.map((m) => [m.id, m.tag]),
    [
      [40, 'new-40'],
      [30, 'fresh-30'],
      [20, 'old-20'],
      [10, 'old-10'],
    ]
  );

  const olderPage = [
    { id: 10, received_at: '2026-12-14T12:00:00Z', tag: 'dup-10' },
    { id: 5, received_at: '2026-12-13T08:00:00Z', tag: 'old-5' },
  ];
  const mergedOlder = mergeClassicThreadMessagesDesc(mergedReset, olderPage, false);
  assert.deepEqual(
    mergedOlder.map((m) => m.id),
    [40, 30, 20, 10, 5]
  );
});

test('resolveClassicDetailContactTarget 正确解析收件/发件与兜底钻取联系人', () => {
  const inbound = resolveClassicDetailContactTarget({
    activeMail: {
      direction: 'inbound',
      sender_key: 'Alice@Example.com',
      from_name: 'Alice',
      from_address: 'alice@example.com',
      to_address: 'me@example.com',
    },
    activeContact: null,
    knownSender: { custom_name: '产品同学 Alice', sender_address: 'alice@example.com' },
  });
  assert.deepEqual(inbound, {
    senderKey: 'alice@example.com',
    senderName: '产品同学 Alice',
    senderAddress: 'alice@example.com',
  });

  const outbound = resolveClassicDetailContactTarget({
    activeMail: {
      direction: 'outbound',
      from_address: 'me@example.com',
      to_address: 'bob@example.com',
    },
    activeContact: null,
  });
  assert.deepEqual(outbound, {
    senderKey: 'bob@example.com',
    senderName: 'bob@example.com',
    senderAddress: 'bob@example.com',
  });

  const fallback = resolveClassicDetailContactTarget({
    activeMail: null,
    activeContact: {
      senderKey: 'carol@example.com',
      senderName: 'Carol',
      senderAddress: 'carol@example.com',
    },
  });
  assert.equal(fallback?.senderKey, 'carol@example.com');

  // 聚合模式下未点开单封且无锁定联系人：自动只读回退至最新收到的邮件发件人
  const threadFallbackMail = resolveClassicDetailContactTarget({
    activeMail: null,
    activeContact: null,
    detailViewMode: 'thread',
    fallbackMail: {
      direction: 'inbound',
      sender_key: 'notify@vercel.com',
      from_name: 'Vercel',
      from_address: 'notify@vercel.com',
    },
  });
  assert.deepEqual(threadFallbackMail, {
    senderKey: 'notify@vercel.com',
    senderName: 'Vercel',
    senderAddress: 'notify@vercel.com',
  });

  // 聚合模式下中栏为联系人列表且未点开单封：自动只读回退至首条联系人
  const threadFallbackContact = resolveClassicDetailContactTarget({
    activeMail: null,
    activeContact: null,
    detailViewMode: 'thread',
    fallbackContact: {
      sender_key: 'verify@x.com',
      sender_name: 'X',
      sender_address: 'verify@x.com',
    },
  });
  assert.deepEqual(threadFallbackContact, {
    senderKey: 'verify@x.com',
    senderName: 'X',
    senderAddress: 'verify@x.com',
  });

  // 单封模式下未点开任何单封：保持 null 显示空态，不越权展示聚合或误标已读
  const singleNoSelection = resolveClassicDetailContactTarget({
    activeMail: null,
    activeContact: null,
    detailViewMode: 'single',
    fallbackMail: {
      direction: 'inbound',
      sender_key: 'notify@vercel.com',
      from_name: 'Vercel',
      from_address: 'notify@vercel.com',
    },
  });
  assert.equal(singleNoSelection, null);
});

test('shouldAutoScrollClassicThreadOnNewMessage 在未点单封贴底收到新邮件时自动滚动到底部', () => {
  assert.equal(
    shouldAutoScrollClassicThreadOnNewMessage({
      prevLatestId: 100,
      nextLatestId: 105,
      latestDirection: 'inbound',
      selectedMessageId: null,
      distFromBottom: 80,
      stickToBottom: true,
    }),
    true
  );
  // 向上翻阅较远历史时不被强拽回底
  assert.equal(
    shouldAutoScrollClassicThreadOnNewMessage({
      prevLatestId: 100,
      nextLatestId: 105,
      latestDirection: 'inbound',
      selectedMessageId: null,
      distFromBottom: 900,
      stickToBottom: false,
    }),
    false
  );
  // 首次加载（prevLatestId=0）或无新消息（nextLatestId<=prevLatestId）不触发增量滚动
  assert.equal(
    shouldAutoScrollClassicThreadOnNewMessage({
      prevLatestId: 0,
      nextLatestId: 105,
      latestDirection: 'inbound',
      selectedMessageId: null,
      distFromBottom: 0,
      stickToBottom: true,
    }),
    false
  );
  // 本人发出的新回复无条件滚至底部
  assert.equal(
    shouldAutoScrollClassicThreadOnNewMessage({
      prevLatestId: 100,
      nextLatestId: 106,
      latestDirection: 'outbound',
      selectedMessageId: 90,
      distFromBottom: 1200,
      stickToBottom: false,
    }),
    true
  );
});

import { createClassicThreadSnapshotCache } from '../src/utils/classicContactView.ts';

test('createClassicThreadSnapshotCache 命中刷新 LRU 顺序且超限淘汰最久未用', () => {
  const cache = createClassicThreadSnapshotCache<{ id: number; is_read?: boolean }>(2);
  const snap = (ids: number[]) => ({
    items: ids.map((id) => ({ id })),
    total: ids.length,
    hasMoreOlder: false,
    updatedAt: 1,
  });

  cache.set('a', snap([1]));
  cache.set('b', snap([2]));
  // 命中 a 刷新顺序，b 变为最久未用
  assert.equal(cache.get('a')?.items[0]?.id, 1);
  cache.set('c', snap([3]));

  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a')?.items[0]?.id, 1);
  assert.equal(cache.get('c')?.items[0]?.id, 3);
});

test('createClassicThreadSnapshotCache patchMessage 跨槽更新消息且不破坏顺序', () => {
  const cache = createClassicThreadSnapshotCache<{ id: number; is_read?: boolean }>(8);
  cache.set('s1', {
    items: [
      { id: 3, is_read: false },
      { id: 2, is_read: false },
      { id: 1, is_read: false },
    ],
    total: 3,
    hasMoreOlder: false,
    updatedAt: 1,
  });
  cache.set('s2', {
    items: [
      { id: 2, is_read: false },
      { id: 5, is_read: false },
    ],
    total: 2,
    hasMoreOlder: false,
    updatedAt: 2,
  });

  cache.patchMessage(2, (item) => ({ ...item, is_read: true }));

  const s1 = cache.get('s1');
  assert.deepEqual(
    s1?.items.map((m) => [m.id, m.is_read]),
    [
      [3, false],
      [2, true],
      [1, false],
    ]
  );
  const s2 = cache.get('s2');
  assert.deepEqual(
    s2?.items.map((m) => [m.id, m.is_read]),
    [
      [2, true],
      [5, false],
    ]
  );
});

test('createClassicThreadSnapshotCache removeMessage 移除消息并递减 total 且不小于 0', () => {
  const cache = createClassicThreadSnapshotCache<{ id: number }>(8);
  cache.set('s1', {
    items: [{ id: 1 }, { id: 2 }, { id: 3 }],
    total: 10,
    hasMoreOlder: true,
    updatedAt: 1,
  });
  cache.set('zero', {
    items: [{ id: 7 }],
    total: 0,
    hasMoreOlder: false,
    updatedAt: 1,
  });

  cache.removeMessage(2);
  const s1 = cache.get('s1');
  assert.deepEqual(s1?.items.map((m) => m.id), [1, 3]);
  assert.equal(s1?.total, 9);
  assert.equal(s1?.hasMoreOlder, true);

  cache.removeMessage(7);
  assert.equal(cache.get('zero')?.total, 0);
  assert.deepEqual(cache.get('zero')?.items, []);

  cache.removeMessage(999);
  assert.equal(cache.get('s1')?.total, 9);
});
