import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMailTimeBucketLabel,
  getMailTimeBucket,
  groupItemsByTimeBucket,
  mergeClassicThreadMessagesDesc,
  resolveClassicDetailContactTarget,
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
});
