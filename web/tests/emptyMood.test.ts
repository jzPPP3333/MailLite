import assert from 'node:assert/strict';
import {
  ALL_EMPTY_MOOD_SCENES,
  BREATHE_SESSION_TOTAL_MS,
  DEFAULT_EMPTY_MOOD_PREFS,
  buildCompanionBubbles,
  buildInboxMoodLine,
  buildPostmarkDateMeta,
  normalizeEmptyMoodPrefs,
  pickRandomEmptyMoodScene,
  resolveBreathPhase,
  resolveDayPeriod,
  resolveSeason,
} from '../src/utils/emptyMood.ts';

// 1. 偏好归一化默认开启
assert.deepEqual(DEFAULT_EMPTY_MOOD_PREFS, { enabled: true });
assert.deepEqual(normalizeEmptyMoodPrefs(null), { enabled: true });
assert.deepEqual(normalizeEmptyMoodPrefs({ enabled: false }), { enabled: false });
assert.deepEqual(normalizeEmptyMoodPrefs({ enabled: 'yes' }), { enabled: true });

// 2. 随机场景抽取：覆盖全部 4 种场景，且带 exclude 时严禁连续撞车
const pickedAll = new Set([
  pickRandomEmptyMoodScene(null, () => 0.01),
  pickRandomEmptyMoodScene(null, () => 0.30),
  pickRandomEmptyMoodScene(null, () => 0.60),
  pickRandomEmptyMoodScene(null, () => 0.95),
]);
assert.equal(pickedAll.size, ALL_EMPTY_MOOD_SCENES.length);

for (const prev of ALL_EMPTY_MOOD_SCENES) {
  for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
    const next = pickRandomEmptyMoodScene(prev, () => r);
    assert.notEqual(next, prev, `exclude=${prev} 不应重复抽中自身`);
  }
}

// 3. 时段与四季判定
assert.equal(resolveDayPeriod(0), 'lateNight');
assert.equal(resolveDayPeriod(4), 'lateNight');
assert.equal(resolveDayPeriod(5), 'dawn');
assert.equal(resolveDayPeriod(8), 'dawn');
assert.equal(resolveDayPeriod(9), 'morning');
assert.equal(resolveDayPeriod(12), 'afternoon');
assert.equal(resolveDayPeriod(18), 'evening');
assert.equal(resolveDayPeriod(22), 'lateNight');

assert.equal(resolveSeason(2), 'spring');
assert.equal(resolveSeason(6), 'summer');
assert.equal(resolveSeason(9), 'autumn');
assert.equal(resolveSeason(11), 'winter');
assert.equal(resolveSeason(0), 'winter');

// 4. 隐私模式严格脱敏：不泄露具体未读数、邮箱数、账号名与文件夹名
const maskedLine = buildInboxMoodLine({
  unreadCount: 42,
  accountCount: 7,
  privacyMasked: true,
  isEn: false,
  tgCustomFolderName: '财务机密',
  tgScopedAccountLabel: 'ceo@company.com',
});
assert.equal(maskedLine.text.includes('42'), false);
assert.equal(maskedLine.text.includes('财务机密'), false);
assert.equal(maskedLine.text.includes('ceo@company.com'), false);
assert.equal(maskedLine.footSummary.includes('42'), false);
assert.equal(maskedLine.footSummary.includes('7'), false);
assert.equal(maskedLine.badgePill.includes('42'), false);

const maskedBubbles = buildCompanionBubbles({
  period: 'lateNight',
  unreadCount: 19,
  privacyMasked: true,
  isEn: false,
});
assert.equal(
  maskedBubbles.some((b) => b.includes('19')),
  false,
  '隐私模式下小猫气泡严禁暴露未读数'
);

// 5. 正常模式下的 Inbox Zero、未加载/零账号保护与少量未读文案
const unloadedLine = buildInboxMoodLine({
  unreadCount: 0,
  accountCount: 0,
  privacyMasked: false,
  isEn: false,
});
assert.equal(unloadedLine.tone, 'neutral');
assert.equal(unloadedLine.text.includes('清空'), false, '0 账号或首屏加载中不应误报已清空');
assert.equal(unloadedLine.badgePill.includes('清空'), false, '0 账号或首屏加载中 badgePill 不应误报已清空');
assert.equal(unloadedLine.footSummary.includes('已读'), false, '0 账号或首屏加载中 footSummary 不应误报全部已读');

const zeroLine = buildInboxMoodLine({
  unreadCount: 0,
  accountCount: 3,
  privacyMasked: false,
  isEn: false,
});
assert.equal(zeroLine.tone, 'calm');
assert.match(zeroLine.text, /清空/);

const gentleLine = buildInboxMoodLine({
  unreadCount: 3,
  accountCount: 2,
  privacyMasked: false,
  isEn: false,
});
assert.equal(gentleLine.tone, 'gentle');
assert.match(gentleLine.text, /3 封未读/);

// 6. 邮戳日期格式化
const postmarkMeta = buildPostmarkDateMeta(new Date(2026, 11, 15, 0, 29));
assert.equal(postmarkMeta.dayNum, '15');
assert.equal(postmarkMeta.monthShort, 'DEC');
assert.match(postmarkMeta.datelineEn, /DEC 15 · 00:29/);
assert.match(postmarkMeta.headingZh, /冬日夜笺/);

// 7. 15 秒呼吸引导状态机
assert.equal(resolveBreathPhase(0, false).phase, 'idle');
assert.equal(resolveBreathPhase(1000, true).phase, 'inhale');
assert.equal(resolveBreathPhase(4500, true).phase, 'hold');
assert.equal(resolveBreathPhase(7500, true).phase, 'exhale');
assert.equal(resolveBreathPhase(12500, true).phase, 'rest');
assert.equal(resolveBreathPhase(BREATHE_SESSION_TOTAL_MS, true).phase, 'done');

console.log('emptyMood.test.ts passed');
