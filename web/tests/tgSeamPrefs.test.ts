import assert from 'node:assert/strict';
import {
  DEFAULT_TG_SEAM_AUTO_MODE,
  DEFAULT_TG_SEAM_STYLE,
  TG_SEAM_AUTO_OPTIONS,
  TG_SEAM_OPTIONS,
  evaluateTGSeamAutoSwitch,
  formatLocalDateKey,
  getNextTGSeamStyle,
  normalizeTGSeamAutoMode,
  normalizeTGSeamStyle,
  parseTGSeamQueryOverride,
  resolveAdaptiveTGSeamStyle,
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

// 5. 自动切换模式归一化与默认关闭
assert.equal(DEFAULT_TG_SEAM_AUTO_MODE, 'off');
assert.deepEqual(
  TG_SEAM_AUTO_OPTIONS.map((o) => o.key),
  ['off', 'on-launch', 'daily', 'adaptive']
);
assert.equal(normalizeTGSeamAutoMode('on-launch'), 'on-launch');
assert.equal(normalizeTGSeamAutoMode('launch'), 'on-launch');
assert.equal(normalizeTGSeamAutoMode('daily'), 'daily');
assert.equal(normalizeTGSeamAutoMode('adaptive'), 'adaptive');
assert.equal(normalizeTGSeamAutoMode('smart'), 'adaptive');
assert.equal(normalizeTGSeamAutoMode('invalid'), 'off');
assert.equal(normalizeTGSeamAutoMode(null), 'off');

// 6. 顺次轮换闭环与本地日期格式
assert.equal(getNextTGSeamStyle('floating-left'), 'atmospheric');
assert.equal(getNextTGSeamStyle('atmospheric'), 'twin-islands');
assert.equal(getNextTGSeamStyle('twin-islands'), 'classic');
assert.equal(getNextTGSeamStyle('classic'), 'floating-left');
assert.equal(formatLocalDateKey(new Date(2026, 11, 5)), '2026-12-05');

// 7. 智能适配（壁纸 × 深浅色四象限映射）
assert.equal(
  resolveAdaptiveTGSeamStyle({ wallpaperActive: true, isDark: true }),
  'floating-left'
);
assert.equal(
  resolveAdaptiveTGSeamStyle({ wallpaperActive: true, isDark: false }),
  'twin-islands'
);
assert.equal(
  resolveAdaptiveTGSeamStyle({ wallpaperActive: false, isDark: true }),
  'atmospheric'
);
assert.equal(
  resolveAdaptiveTGSeamStyle({ wallpaperActive: false, isDark: false }),
  'classic'
);

// 8. 自动切换策略核心评估（含冷启动幂等、每日跨天、URL 参数最高优先级）
assert.deepEqual(
  evaluateTGSeamAutoSwitch({
    currentStyle: 'floating-left',
    autoMode: 'on-launch',
    lastRotateDate: null,
    launchRotated: false,
    todayKey: '2026-12-10',
    adaptiveCtx: { wallpaperActive: false, isDark: true },
  }),
  {
    nextStyle: 'atmospheric',
    changed: true,
    nextLastRotateDate: null,
    markLaunchRotated: true,
  }
);
// 同会话已轮换过，不再重复跳变
assert.deepEqual(
  evaluateTGSeamAutoSwitch({
    currentStyle: 'atmospheric',
    autoMode: 'on-launch',
    lastRotateDate: null,
    launchRotated: true,
    todayKey: '2026-12-10',
    adaptiveCtx: { wallpaperActive: false, isDark: true },
  }),
  {
    nextStyle: 'atmospheric',
    changed: false,
    nextLastRotateDate: null,
    markLaunchRotated: true,
  }
);
// 每日一换：首次无日期仅记今日基准，不突兀跳变
assert.deepEqual(
  evaluateTGSeamAutoSwitch({
    currentStyle: 'classic',
    autoMode: 'daily',
    lastRotateDate: null,
    launchRotated: false,
    todayKey: '2026-12-10',
    adaptiveCtx: { wallpaperActive: false, isDark: false },
  }),
  {
    nextStyle: 'classic',
    changed: false,
    nextLastRotateDate: '2026-12-10',
    markLaunchRotated: false,
  }
);
// 每日一换：跨天触发顺次轮换
assert.deepEqual(
  evaluateTGSeamAutoSwitch({
    currentStyle: 'classic',
    autoMode: 'daily',
    lastRotateDate: '2026-12-09',
    launchRotated: false,
    todayKey: '2026-12-10',
    adaptiveCtx: { wallpaperActive: false, isDark: false },
  }),
  {
    nextStyle: 'floating-left',
    changed: true,
    nextLastRotateDate: '2026-12-10',
    markLaunchRotated: false,
  }
);
// URL ?seam= 显式覆盖时跳过自动切换
assert.deepEqual(
  evaluateTGSeamAutoSwitch({
    currentStyle: 'classic',
    autoMode: 'adaptive',
    lastRotateDate: '2026-12-09',
    launchRotated: false,
    todayKey: '2026-12-10',
    adaptiveCtx: { wallpaperActive: true, isDark: true },
    hasQueryOverride: true,
  }),
  {
    nextStyle: 'classic',
    changed: false,
    nextLastRotateDate: '2026-12-09',
    markLaunchRotated: false,
  }
);

console.log('tgSeamPrefs tests passed.');
