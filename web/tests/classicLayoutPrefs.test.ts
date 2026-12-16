import assert from 'node:assert/strict';
import {
  DEFAULT_CLASSIC_LAYOUT_STYLE,
  getNextClassicLayoutStyle,
  normalizeClassicLayoutAutoMode,
  normalizeClassicLayoutStyle,
  parseClassicLayoutQueryOverride,
  resolveClassicLayoutShortcutDigit,
} from '../src/utils/classicLayoutPrefs.ts';

assert.equal(DEFAULT_CLASSIC_LAYOUT_STYLE, 'floating-paper');

assert.equal(normalizeClassicLayoutStyle('floating-paper'), 'floating-paper');
assert.equal(normalizeClassicLayoutStyle('1'), 'floating-paper');
assert.equal(normalizeClassicLayoutStyle('tri-islands'), 'tri-islands');
assert.equal(normalizeClassicLayoutStyle('2'), 'tri-islands');
assert.equal(normalizeClassicLayoutStyle('islands'), 'tri-islands');
assert.equal(normalizeClassicLayoutStyle('unknown'), 'floating-paper');
assert.equal(normalizeClassicLayoutStyle(null), 'floating-paper');

assert.equal(normalizeClassicLayoutAutoMode('off'), 'off');
assert.equal(normalizeClassicLayoutAutoMode('on-launch'), 'on-launch');
assert.equal(normalizeClassicLayoutAutoMode('daily'), 'daily');
assert.equal(normalizeClassicLayoutAutoMode('invalid'), 'off');

assert.equal(resolveClassicLayoutShortcutDigit('Digit1', '1'), 'floating-paper');
assert.equal(resolveClassicLayoutShortcutDigit('Digit2', '2'), 'tri-islands');
assert.equal(resolveClassicLayoutShortcutDigit('Digit3', '3'), null);

assert.equal(getNextClassicLayoutStyle('floating-paper'), 'tri-islands');
assert.equal(getNextClassicLayoutStyle('tri-islands'), 'floating-paper');

assert.equal(
  parseClassicLayoutQueryOverride('?layout=tri-islands'),
  'tri-islands'
);
assert.equal(
  parseClassicLayoutQueryOverride('?classic_layout=1'),
  'floating-paper'
);
assert.equal(parseClassicLayoutQueryOverride('?foo=bar'), null);

console.log('classicLayoutPrefs tests passed');
