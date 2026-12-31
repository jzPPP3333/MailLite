import assert from 'node:assert/strict';
import {
  computeOTPFreshness,
  generateMailAlias,
  isCatchAllLikelyDomain,
  loadLastAliasTag,
  saveLastAliasTag,
  supportsGmailDotVariant,
} from '../src/utils/aliasGenerator.ts';

// 1. 自有域名与公共邮箱域名判别
assert.equal(isCatchAllLikelyDomain('me@gmail.com'), false);
assert.equal(isCatchAllLikelyDomain('me@googlemail.com'), false);
assert.equal(isCatchAllLikelyDomain('me@outlook.com'), false);
assert.equal(isCatchAllLikelyDomain('me@hotmail.com'), false);
assert.equal(isCatchAllLikelyDomain('me@live.com'), false);
assert.equal(isCatchAllLikelyDomain('me@qq.com'), false);
assert.equal(isCatchAllLikelyDomain('me@foxmail.com'), false);
assert.equal(isCatchAllLikelyDomain('me@163.com'), false);
assert.equal(isCatchAllLikelyDomain('me@126.com'), false);
assert.equal(isCatchAllLikelyDomain('me@yeah.net'), false);
assert.equal(isCatchAllLikelyDomain('me@icloud.com'), false);
assert.equal(isCatchAllLikelyDomain('me@me.com'), false);
assert.equal(isCatchAllLikelyDomain('me@proton.me'), false);
assert.equal(isCatchAllLikelyDomain('me@protonmail.com'), false);
assert.equal(isCatchAllLikelyDomain('me@fastmail.com'), false);
assert.equal(isCatchAllLikelyDomain('me@yahoo.com'), false);
assert.equal(isCatchAllLikelyDomain('me@zoho.com'), false);
assert.equal(isCatchAllLikelyDomain('me@shop.example'), true);
assert.equal(isCatchAllLikelyDomain('ME@MyCompany.IO'), true);
assert.equal(isCatchAllLikelyDomain(''), false);
assert.equal(isCatchAllLikelyDomain('not-an-email'), false);

// 2. Gmail 点号变体支持判断
assert.equal(supportsGmailDotVariant('me@gmail.com'), true);
assert.equal(supportsGmailDotVariant('me@googlemail.com'), true);
assert.equal(supportsGmailDotVariant('me@outlook.com'), false);
assert.equal(supportsGmailDotVariant('me@shop.example'), false);
assert.equal(supportsGmailDotVariant(''), false);

// 3. Plus 模式：保留原 local（剥离旧 + 后缀）、清理标签、缺省随机
assert.equal(
  generateMailAlias('alice@example.com', { mode: 'plus', tag: 'Cursor' }),
  'alice+cursor@example.com'
);
assert.equal(
  generateMailAlias('alice+old@example.com', { mode: 'plus', tag: 'cursor' }),
  'alice+cursor@example.com'
);
assert.equal(
  generateMailAlias('alice@example.com', { mode: 'plus', tag: ' My Shop!! ' }),
  'alice+myshop@example.com'
);
assert.equal(
  generateMailAlias('alice@example.com', { mode: 'plus', tag: 'a_b-c.d' }),
  'alice+a_b-cd@example.com'
);
assert.equal(
  generateMailAlias('alice@example.com', {
    mode: 'plus',
    tag: 'abcdefghijklmnopqrstuvwxyz0123456789',
  }),
  'alice+abcdefghijklmnopqrstuvwx@example.com'
);
assert.equal(
  generateMailAlias('alice@example.com', { mode: 'plus', tag: '', rand: () => 0 }),
  'alice+aaaa@example.com'
);
assert.match(
  generateMailAlias('alice@example.com', { mode: 'plus' }),
  /^alice\+[a-z0-9]{4}@example\.com$/
);

// 4. Catch-All 模式：tag-reg 或 reg 前缀 + 4 位随机小写字母数字
assert.equal(
  generateMailAlias('me@shop.example', {
    mode: 'catchall',
    tag: 'GitHub',
    rand: () => 0,
  }),
  'github-aaaa@shop.example'
);
assert.equal(
  generateMailAlias('me@shop.example', {
    mode: 'catchall',
    tag: '  ',
    rand: () => 0,
  }),
  'reg-aaaa@shop.example'
);
assert.equal(
  generateMailAlias('me@shop.example', {
    mode: 'catchall',
    tag: '***',
    rand: () => 0.999,
  }),
  'reg-9999@shop.example'
);
assert.match(
  generateMailAlias('me@shop.example', { mode: 'catchall', tag: 'cursor' }),
  /^cursor-[a-z0-9]{4}@shop\.example$/
);

// 5. Gmail Dot 模式：去掉原有点号后随机插入 1~2 个点，其它域名不改
assert.equal(
  generateMailAlias('john.doe@gmail.com', { mode: 'dot', rand: () => 0 }),
  'j.ohndoe@gmail.com'
);
assert.equal(
  generateMailAlias('johndoe@googlemail.com', {
    mode: 'dot',
    rand: (() => {
      const seq = [0.999, 0.5, 0.999];
      let i = 0;
      return () => seq[i++ % seq.length];
    })(),
  }),
  'john.do.e@googlemail.com'
);
for (let i = 0; i < 30; i++) {
  const variant = generateMailAlias('john.doe@gmail.com', { mode: 'dot' });
  assert.match(variant, /^[a-z.]+@gmail\.com$/);
  const local = variant.split('@')[0];
  assert.equal(local.replace(/\./g, ''), 'johndoe');
  const dots = local.split('').filter((c) => c === '.').length;
  assert.ok(dots >= 1 && dots <= 2, `unexpected dot count in ${variant}`);
  assert.equal(local.startsWith('.'), false);
  assert.equal(local.endsWith('.'), false);
  assert.equal(local.includes('..'), false);
}
assert.equal(
  generateMailAlias('john.doe@outlook.com', { mode: 'dot' }),
  'john.doe@outlook.com'
);
assert.equal(
  generateMailAlias('a@gmail.com', { mode: 'dot', rand: () => 0 }),
  'a@gmail.com'
);

// 6. 存储安全：localStorage 读写与异常兜底
const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  },
});
saveLastAliasTag('  cursor ');
assert.equal(stored.get('mh_last_alias_tag'), 'cursor');
assert.equal(loadLastAliasTag(), 'cursor');
stored.delete('mh_last_alias_tag');
assert.equal(loadLastAliasTag(), '');
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  },
});
assert.equal(loadLastAliasTag(), '');
assert.doesNotThrow(() => saveLastAliasTag('cursor'));
Reflect.deleteProperty(globalThis, 'localStorage');
assert.equal(loadLastAliasTag(), '');
assert.doesNotThrow(() => saveLastAliasTag('cursor'));

// 7. OTP 新鲜度边界
const now = Date.parse('2026-01-01T12:00:00.000Z');
const at = (offsetSec: number) =>
  new Date(now - offsetSec * 1000).toISOString();

const defaultTtl = computeOTPFreshness(at(120), null, now);
assert.equal(defaultTtl.fresh, true);
assert.equal(defaultTtl.totalSec, 600);
assert.equal(defaultTtl.remainingSec, 480);
assert.equal(defaultTtl.labelZh, '有效 · 约 8m');
assert.equal(defaultTtl.labelEn, 'Valid · ~8m');

const zeroTtl = computeOTPFreshness(at(120), 0, now);
assert.equal(zeroTtl.totalSec, 600);
assert.equal(zeroTtl.remainingSec, 480);

const customTtl = computeOTPFreshness(at(30), 120, now);
assert.equal(customTtl.totalSec, 120);
assert.equal(customTtl.remainingSec, 90);
assert.equal(customTtl.labelZh, '有效 · 约 2m');

const underMinute = computeOTPFreshness(at(20), 30, now);
assert.equal(underMinute.fresh, true);
assert.equal(underMinute.remainingSec, 10);
assert.equal(underMinute.labelZh, '有效 · 约 10s');
assert.equal(underMinute.labelEn, 'Valid · ~10s');

const expired = computeOTPFreshness(at(601), 600, now);
assert.equal(expired.fresh, false);
assert.equal(expired.remainingSec, 0);
assert.equal(expired.totalSec, 600);
assert.equal(expired.labelZh, '已过期');
assert.equal(expired.labelEn, 'Expired');

const boundary = computeOTPFreshness(at(600), 600, now);
assert.equal(boundary.fresh, false);
assert.equal(boundary.remainingSec, 0);

const future = computeOTPFreshness(
  new Date(now + 60 * 1000).toISOString(),
  600,
  now
);
assert.equal(future.fresh, true);
assert.equal(future.remainingSec, 600);

const missing = computeOTPFreshness(null, 600, now);
assert.equal(missing.fresh, false);
assert.equal(missing.remainingSec, 0);
assert.equal(missing.labelZh, '已过期');

const invalid = computeOTPFreshness('not-a-date', 300, now);
assert.equal(invalid.fresh, false);
assert.equal(invalid.totalSec, 300);
assert.equal(invalid.labelZh, '已过期');

console.log('aliasGenerator.test.ts: all assertions passed');
// 8. Catch-All 仅限自有域名：公共邮箱误传 catchall 必须降级为可投递的 +tag 子地址
assert.equal(
  generateMailAlias('alice@gmail.com', {
    mode: 'catchall',
    tag: 'cursor',
    rand: () => 0,
  }),
  'alice+cursor@gmail.com'
);
assert.equal(
  generateMailAlias('alice@outlook.com', {
    mode: 'catchall',
    tag: '',
    rand: () => 0,
  }),
  'alice+aaaa@outlook.com'
);
assert.equal(
  generateMailAlias('me@shop.example', {
    mode: 'catchall',
    tag: 'GitHub',
    rand: () => 0,
  }),
  'github-aaaa@shop.example'
);
