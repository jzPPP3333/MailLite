import { formatBubbleDateTime, formatFullBubbleDateTime } from '../src/utils/time.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

const nowYear = new Date().getFullYear();
const prevYear = nowYear - 1;

const sameYearNoon = new Date(nowYear, 11, 27, 10, 27);
const sameYearIso = sameYearNoon.toISOString();

assert(
  formatBubbleDateTime(sameYearIso, false) === '12月27日 10:27',
  `zh same-year bubble date-time, got ${formatBubbleDateTime(sameYearIso, false)}`
);
assert(
  formatBubbleDateTime(sameYearIso, true) === 'Dec 27, 10:27',
  `en same-year bubble date-time, got ${formatBubbleDateTime(sameYearIso, true)}`
);

const crossYearMorning = new Date(prevYear, 0, 5, 9, 5);
const crossYearIso = crossYearMorning.toISOString();

assert(
  formatBubbleDateTime(crossYearIso, false) === `${prevYear}年1月5日 09:05`,
  `zh cross-year bubble date-time, got ${formatBubbleDateTime(crossYearIso, false)}`
);
assert(
  formatBubbleDateTime(crossYearIso, true) === `Jan 5, ${prevYear}, 09:05`,
  `en cross-year bubble date-time, got ${formatBubbleDateTime(crossYearIso, true)}`
);

const midnight = new Date(nowYear, 11, 27, 0, 5);
assert(
  formatBubbleDateTime(midnight.toISOString(), false) === '12月27日 00:05',
  `zh midnight bubble date-time, got ${formatBubbleDateTime(midnight.toISOString(), false)}`
);

assert(formatBubbleDateTime('', false) === '', 'empty iso returns empty');
assert(formatBubbleDateTime('not-a-date', true) === '', 'invalid iso returns empty');

assert(
  formatFullBubbleDateTime(sameYearIso, false) === `${nowYear}年12月27日 10:27`,
  `zh same-year full bubble date-time, got ${formatFullBubbleDateTime(sameYearIso, false)}`
);
assert(
  formatFullBubbleDateTime(sameYearIso, true) === `Dec 27, ${nowYear}, 10:27`,
  `en same-year full bubble date-time, got ${formatFullBubbleDateTime(sameYearIso, true)}`
);
assert(
  formatFullBubbleDateTime(crossYearIso, false) === `${prevYear}年1月5日 09:05`,
  `zh cross-year full bubble date-time, got ${formatFullBubbleDateTime(crossYearIso, false)}`
);
assert(
  formatFullBubbleDateTime(crossYearIso, true) === `Jan 5, ${prevYear}, 09:05`,
  `en cross-year full bubble date-time, got ${formatFullBubbleDateTime(crossYearIso, true)}`
);
assert(formatFullBubbleDateTime('', false) === '', 'full empty iso returns empty');
assert(formatFullBubbleDateTime('not-a-date', true) === '', 'full invalid iso returns empty');

console.log('timeFormat.test.ts passed');
