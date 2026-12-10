import {
  BUBBLE_MAX_HEIGHT_DEFAULT,
  BUBBLE_MAX_HEIGHT_MAX,
  BUBBLE_MAX_HEIGHT_MIN,
  BUBBLE_MAX_HEIGHT_PRESETS,
  computeBubbleCollapseMetrics,
  cycleBubbleMaxHeightPreset,
  normalizeBubbleMaxHeight,
  resolveBubbleMaxHeightPresetKey,
} from '../src/utils/bubbleHeight.ts';
import { buildRichCollapseCacheKey } from '../src/utils/richMailStability.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 缺失、非法与越界值应安全归一化
assert(
  normalizeBubbleMaxHeight(null) === BUBBLE_MAX_HEIGHT_DEFAULT,
  'null should fall back to default 540px'
);
assert(
  normalizeBubbleMaxHeight(undefined) === BUBBLE_MAX_HEIGHT_DEFAULT,
  'undefined should fall back to default 540px'
);
assert(
  normalizeBubbleMaxHeight('') === BUBBLE_MAX_HEIGHT_DEFAULT,
  'empty string should fall back to default'
);
assert(
  normalizeBubbleMaxHeight('not-a-num') === BUBBLE_MAX_HEIGHT_DEFAULT,
  'invalid string should fall back to default'
);
assert(
  normalizeBubbleMaxHeight(80) === BUBBLE_MAX_HEIGHT_MIN,
  'too small value should clamp to min 220px'
);
assert(
  normalizeBubbleMaxHeight(3000) === BUBBLE_MAX_HEIGHT_MAX,
  'too large value should clamp to max 1200px'
);
assert(
  normalizeBubbleMaxHeight('320') === 320,
  'numeric string should parse cleanly'
);
assert(
  normalizeBubbleMaxHeight(539.6) === 540,
  'fractional height should round to nearest integer'
);

// 2. 预设匹配与循环切换
assert(
  BUBBLE_MAX_HEIGHT_PRESETS.map((p) => p.height).join(',') === '320,540,840',
  'presets should be compact 320 / standard 540 / large 840'
);
assert(
  resolveBubbleMaxHeightPresetKey(320) === 'compact',
  '320px should resolve to compact'
);
assert(
  resolveBubbleMaxHeightPresetKey(540) === 'standard',
  '540px should resolve to standard'
);
assert(
  resolveBubbleMaxHeightPresetKey(840) === 'large',
  '840px should resolve to large'
);
assert(
  resolveBubbleMaxHeightPresetKey(660) === 'custom',
  '660px should resolve to custom'
);
assert(
  cycleBubbleMaxHeightPreset(320) === 540 &&
    cycleBubbleMaxHeightPreset(540) === 840 &&
    cycleBubbleMaxHeightPreset(840) === 320,
  'cycle preset should rotate 320 -> 540 -> 840 -> 320'
);

// 3. 默认值与历史折叠阈值保持完全一致，非默认值按比例联动
const defaultBubble = computeBubbleCollapseMetrics(
  BUBBLE_MAX_HEIGHT_DEFAULT,
  'bubble'
);
assert(
  defaultBubble.maxHeight === 540 && defaultBubble.triggerHeight === 680,
  `default bubble collapse metrics mismatch: ${JSON.stringify(defaultBubble)}`
);

const defaultCard = computeBubbleCollapseMetrics(
  BUBBLE_MAX_HEIGHT_DEFAULT,
  'card'
);
assert(
  defaultCard.maxHeight === 640 && defaultCard.triggerHeight === 800,
  `default card collapse metrics mismatch: ${JSON.stringify(defaultCard)}`
);

const compactBubble = computeBubbleCollapseMetrics(320, 'bubble');
assert(
  compactBubble.maxHeight === 320 &&
    compactBubble.triggerHeight > 320 &&
    compactBubble.plainSafeLineCap > compactBubble.plainLineTrigger,
  `compact bubble metrics invalid: ${JSON.stringify(compactBubble)}`
);

const largeBubble = computeBubbleCollapseMetrics(840, 'bubble');
assert(
  largeBubble.maxHeight === 840 && largeBubble.triggerHeight === 1020,
  `large bubble metrics invalid: ${JSON.stringify(largeBubble)}`
);

// 4. 富文本折叠缓存键按最大高度隔离，避免切换档位时命中旧折叠态
const keyCompact = buildRichCollapseCacheKey({
  messageId: 42,
  variant: 'rich',
  resolvedTheme: 'dark',
  allowRemoteImages: true,
  htmlLength: 1024,
  collapseMaxHeight: 320,
});
const keyLarge = buildRichCollapseCacheKey({
  messageId: 42,
  variant: 'rich',
  resolvedTheme: 'dark',
  allowRemoteImages: true,
  htmlLength: 1024,
  collapseMaxHeight: 840,
});
assert(
  keyCompact !== keyLarge && keyCompact.endsWith('|h320') && keyLarge.endsWith('|h840'),
  `rich collapse cache key should isolate by collapseMaxHeight: ${keyCompact} vs ${keyLarge}`
);

console.log('bubbleHeight.test.ts: all assertions passed');
