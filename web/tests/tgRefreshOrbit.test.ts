import assert from 'node:assert/strict';
import {
  TG_ORBIT_LEAD_IN_MS,
  TG_ORBIT_PERIOD_MS,
  TG_ORBIT_PHASE_OFFSET_MS,
  TG_ORBIT_PHASE_TOLERANCE_MS,
  computeOrbitSettleDelayMs,
  estimateRefreshDigitWidthPx,
} from '../src/utils/tgRefreshOrbit.ts';

const FIRST_CUT_MS =
  TG_ORBIT_LEAD_IN_MS + TG_ORBIT_PERIOD_MS + TG_ORBIT_PHASE_OFFSET_MS; // 912ms

// 1. 快速同步保底完整旋转一整圈并在 3 点钟切点收尾
{
  assert.equal(computeOrbitSettleDelayMs(0), FIRST_CUT_MS);
  assert.equal(computeOrbitSettleDelayMs(200), FIRST_CUT_MS - 200);
  assert.equal(computeOrbitSettleDelayMs(FIRST_CUT_MS), 0);
}

// 2. 超 1 秒的跨网同步自动对齐到下一个完整整圈切点，杜绝半空腰斩断弧
{
  const elapsed = 1500;
  const delay = computeOrbitSettleDelayMs(elapsed);
  assert.equal(elapsed + delay, FIRST_CUT_MS + TG_ORBIT_PERIOD_MS);

  const elapsedThird = 1850;
  const delayThird = computeOrbitSettleDelayMs(elapsedThird);
  assert.equal(elapsedThird + delayThird, FIRST_CUT_MS + TG_ORBIT_PERIOD_MS * 2);
}

// 3. 切点后 1 帧容差窗口内立即收尾，超出容差则顺滑等待下一圈
{
  assert.equal(
    computeOrbitSettleDelayMs(FIRST_CUT_MS + TG_ORBIT_PHASE_TOLERANCE_MS),
    0
  );
  assert.equal(
    computeOrbitSettleDelayMs(
      FIRST_CUT_MS + TG_ORBIT_PERIOD_MS + TG_ORBIT_PHASE_TOLERANCE_MS - 2
    ),
    0
  );

  const justPastWindow = FIRST_CUT_MS + TG_ORBIT_PHASE_TOLERANCE_MS + 10;
  assert.equal(
    justPastWindow + computeOrbitSettleDelayMs(justPastWindow),
    FIRST_CUT_MS + TG_ORBIT_PERIOD_MS
  );
}

// 4. 异常/负数输入安全兜底与等宽数字槽位宽度估算
{
  assert.equal(computeOrbitSettleDelayMs(-50), FIRST_CUT_MS);
  assert.equal(computeOrbitSettleDelayMs(Number.NaN), FIRST_CUT_MS);

  assert.equal(estimateRefreshDigitWidthPx(2), 7.4);
  assert.equal(estimateRefreshDigitWidthPx(9), 7.4);
  assert.equal(estimateRefreshDigitWidthPx(12), 14.8);
  assert.equal(estimateRefreshDigitWidthPx(108), 22.2);
}

console.log('tgRefreshOrbit tests passed');
