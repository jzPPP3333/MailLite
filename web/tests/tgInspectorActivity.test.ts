import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInspectorActivityStrip,
  type InspectorActivityStrip,
} from '../src/utils/tgInspectorActivity.ts';

function localKey(d: Date): string {
  const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function at(
  year: number,
  month: number,
  day: number,
  hour = 12,
  minute = 0
): string {
  return new Date(year, month - 1, day, hour, minute, 0).toISOString();
}

test('空消息数组返回 7 天、零统计且默认高亮今天', () => {
  const now = new Date(2026, 11, 17, 18, 30, 0);
  const strip: InspectorActivityStrip = buildInspectorActivityStrip([], { now });

  assert.equal(strip.days.length, 7);
  assert.equal(strip.windowTotal, 0);
  assert.equal(strip.activeDaysCount, 0);
  assert.equal(strip.defaultActiveKey, localKey(now));

  // 最右一天为今天，最左一天为 6 天前，且按时间正序排列
  assert.equal(strip.days[6].dayKey, '2026-12-17');
  assert.equal(strip.days[0].dayKey, '2026-12-11');
  assert.equal(strip.days[6].isToday, true);
  assert.equal(strip.days.filter((d) => d.isToday).length, 1);
  assert.ok(
    strip.days.every((d, i) => i === 0 || d.dayKey > strip.days[i - 1].dayKey)
  );
  for (const day of strip.days) {
    assert.equal(day.count, 0);
    assert.equal(day.latestMessageId, null);
  }
});

test('同日多条消息累加计数并选出最新时间戳的 latestMessageId', () => {
  const now = new Date(2026, 11, 17, 20, 0, 0);
  const messages = [
    { id: 11, received_at: at(2026, 12, 16, 9, 15) },
    { id: 12, received_at: at(2026, 12, 16, 21, 40) },
    { id: 13, received_at: at(2026, 12, 16, 13, 5) },
    { id: 14, received_at: at(2026, 12, 15, 8, 0) },
  ];

  const strip = buildInspectorActivityStrip(messages, { now });
  const day16 = strip.days.find((d) => d.dayKey === '2026-12-16');
  const day15 = strip.days.find((d) => d.dayKey === '2026-12-15');

  assert.ok(day16);
  assert.ok(day15);
  assert.equal(day16.count, 3);
  assert.equal(day16.latestMessageId, 12);
  assert.equal(day15.count, 1);
  assert.equal(day15.latestMessageId, 14);

  assert.equal(strip.windowTotal, 4);
  assert.equal(strip.activeDaysCount, 2);
  // 默认高亮窗口内最近一个有消息的日子
  assert.equal(strip.defaultActiveKey, '2026-12-16');
});

test('历史超过 7 天的消息以最新消息日为窗口右端点', () => {
  const now = new Date(2026, 11, 17, 12, 0, 0);
  const messages = [
    { id: 31, received_at: at(2026, 11, 20, 10, 0) },
    { id: 32, received_at: at(2026, 11, 18, 19, 30) },
  ];

  const strip = buildInspectorActivityStrip(messages, { now });

  assert.equal(strip.days.length, 7);
  assert.equal(strip.days[6].dayKey, '2026-11-20');
  assert.equal(strip.days[0].dayKey, '2026-11-14');
  assert.equal(strip.anchorDate.getFullYear(), 2026);
  assert.equal(strip.anchorDate.getMonth(), 10);
  assert.equal(strip.anchorDate.getDate(), 20);

  const rightmost = strip.days[6];
  assert.equal(rightmost.count, 1);
  assert.equal(rightmost.latestMessageId, 31);
  assert.equal(rightmost.isToday, false);
  assert.equal(strip.days.find((d) => d.dayKey === '2026-11-18')?.count, 1);
  assert.equal(strip.windowTotal, 2);
  assert.equal(strip.activeDaysCount, 2);
  assert.equal(strip.defaultActiveKey, '2026-11-20');
});

test('非法 received_at 字符串不抛异常且被安全忽略', () => {
  const now = new Date(2026, 11, 17, 12, 0, 0);
  const messages = [
    { id: 41, received_at: 'not-a-date' },
    { id: 42, received_at: '' },
    { id: 43, received_at: at(2026, 12, 17, 11, 0) },
  ];

  let strip: InspectorActivityStrip | null = null;
  assert.doesNotThrow(() => {
    strip = buildInspectorActivityStrip(messages, { now });
  });

  const result = strip as unknown as InspectorActivityStrip;
  assert.equal(result.days.length, 7);
  assert.equal(result.windowTotal, 1);
  assert.equal(result.activeDaysCount, 1);
  assert.equal(result.days[6].dayKey, '2026-12-17');
  assert.equal(result.days[6].count, 1);
  assert.equal(result.days[6].latestMessageId, 43);
  assert.equal(result.defaultActiveKey, '2026-12-17');
});

test('中英文星期缩写切换正确', () => {
  const now = new Date(2026, 11, 17, 12, 0, 0);
  const zh = buildInspectorActivityStrip([], { now, isZh: true });
  const en = buildInspectorActivityStrip([], { now, isZh: false });

  // 2026-12-11 是周五 ... 2026-12-17 是周四
  assert.deepEqual(
    zh.days.map((d) => d.weekdayShort),
    ['五', '六', '日', '一', '二', '三', '四']
  );
  assert.deepEqual(
    en.days.map((d) => d.weekdayShort),
    ['F', 'S', 'S', 'M', 'T', 'W', 'T']
  );
  assert.deepEqual(
    zh.days.map((d) => d.dayNum),
    [11, 12, 13, 14, 15, 16, 17]
  );
  // 默认英文
  assert.deepEqual(
    buildInspectorActivityStrip([], { now }).days.map((d) => d.weekdayShort),
    en.days.map((d) => d.weekdayShort)
  );
});

console.log('tgInspectorActivity tests passed');
