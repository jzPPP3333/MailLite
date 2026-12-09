import assert from 'node:assert/strict';
import {
  DEFAULT_TG_SEAM_STYLE,
  TG_SEAM_OPTIONS,
  normalizeTGSeamStyle,
  parseTGSeamQueryOverride,
  resolveSeamShortcutDigit,
} from '../src/utils/tgSeamPrefs.ts';

// 1. 默认交界样式为方案二（悬浮侧栏水晶岛），同时完整保留渐融无界、对称双岛与经典细线备选
assert.equal(DEFAULT_TG_SEAM_STYLE, 'floating-left');
assert.deepEqual(
  TG_SEAM_OPTIONS.map((o) => [o.code, o.key]),
  [
    ['2', 'floating-left'],
    ['1', 'atmospheric'],
    ['4', 'twin-islands'],
    ['0', 'classic'],
  ]
);

// 2. 支持数字简写、语义名及异常值安全回退至默认方案二
assert.equal(normalizeTGSeamStyle('2'), 'floating-left');
assert.equal(normalizeTGSeamStyle('floating-left'), 'floating-left');
assert.equal(normalizeTGSeamStyle('1'), 'atmospheric');
assert.equal(normalizeTGSeamStyle('atmospheric'), 'atmospheric');
assert.equal(normalizeTGSeamStyle('4'), 'twin-islands');
assert.equal(normalizeTGSeamStyle('twin-islands'), 'twin-islands');
assert.equal(normalizeTGSeamStyle('0'), 'classic');
assert.equal(normalizeTGSeamStyle('classic'), 'classic');
assert.equal(normalizeTGSeamStyle('unknown-value'), 'floating-left');
assert.equal(normalizeTGSeamStyle(null), 'floating-left');

// 3. URL 参数直达解析（日常默认隐藏测试条，仅显式 ?seam_lab=1 开启悬浮调试胶囊）
assert.deepEqual(parseTGSeamQueryOverride('?seam=1'), {
  styleOverride: 'atmospheric',
  forceShowLab: false,
});
assert.deepEqual(parseTGSeamQueryOverride('?seam=4&seam_lab=1'), {
  styleOverride: 'twin-islands',
  forceShowLab: true,
});
assert.deepEqual(parseTGSeamQueryOverride('?seam_lab=1'), {
  styleOverride: null,
  forceShowLab: true,
});
assert.deepEqual(parseTGSeamQueryOverride('?chat=otp'), {
  styleOverride: null,
  forceShowLab: false,
});

// 4. macOS Option+数字键（产生特殊符号 key 时依靠物理 Digit code 精准匹配）
assert.equal(resolveSeamShortcutDigit('Digit2', '™'), 'floating-left');
assert.equal(resolveSeamShortcutDigit('Digit1', '¡'), 'atmospheric');
assert.equal(resolveSeamShortcutDigit('Digit4', '¢'), 'twin-islands');
assert.equal(resolveSeamShortcutDigit('Digit0', 'º'), 'classic');
assert.equal(resolveSeamShortcutDigit('Digit3', '£'), null);

console.log('tgSeamPrefs tests passed.');
