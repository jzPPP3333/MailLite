/**
 * TeleMail 左上角融合数字刷新胶囊（[● N]）旋转相位锁定与布局宽度辅助函数。
 *
 * 设计目标：
 * 1. 转子采用纯 linear 匀速旋转，杜绝每圈在 3 点钟切点处由缓动函数造成的角速度归零顿挫；
 * 2. 无论 IMAP 同步耗时多长（如 200ms 秒回或 1.8s 跨网同步），结束时始终对齐到下一个完整整圈切点再进入 settling，
 *    使 250° 彗星弧在 200ms 顺时针追收（转子同步顺时针转过 ~95°~104°）结束瞬间恰好在 3 点钟正右侧数字位合拢消失，
 *    彻底消除半圈腰斩断弧与位置瞬移；
 * 3. 胶囊宽度直接基于实测数字像素宽度做单一 width 连续过渡，消除 max-width 空转撞墙死区与 overflow 裁字。
 */

/** 点击后数字顺时针向下入轨至转子起转的前导毫秒数（对应 CSS 0.14s delay） */
export const TG_ORBIT_LEAD_IN_MS = 140;

/** 转子匀速旋转一整圈（360°）的周期毫秒数（对应 CSS 0.76s linear） */
export const TG_ORBIT_PERIOD_MS = 760;

/** 数字完全淡出后静默预置到上方顺时针回落起点的毫秒数 */
export const TG_ORBIT_NUM_ARM_MS = 165;

/**
 * 整圈切点微调偏移（毫秒）：
 * 彗星路径终点（彗头）位于局部 250°，settling 追收弧线耗时 ~200ms（转子顺时针继续转过 ~95°~104°），
 * 在整圈过 12ms（~5.7°）时切入 settling，可使彗头与彗尾最终精准合拢于 360°（3 点钟正右侧数字切点）。
 */
export const TG_ORBIT_PHASE_OFFSET_MS = 12;

/** 切点命中容差（约 1 帧 @ 60Hz），刚好处在切点窗口内时无需额外多等一整圈 */
export const TG_ORBIT_PHASE_TOLERANCE_MS = 16;

/** settling 过渡保持时长（覆盖 240ms 数字落地与胶囊舒展，完成后静默切回同样式的 idle 卸载隐藏动画） */
export const TG_ORBIT_SETTLE_HOLD_MS = 260;

/**
 * 计算同步完成时刻距离下一个整圈最佳收弧切点还需等待的毫秒数。
 * 保证至少完整旋转 1 整圈，且超长同步耗时下始终按整圈相位平滑收尾。
 */
export function computeOrbitSettleDelayMs(elapsedMs: number): number {
  const safeElapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const firstCutPointMs =
    TG_ORBIT_LEAD_IN_MS + TG_ORBIT_PERIOD_MS + TG_ORBIT_PHASE_OFFSET_MS;

  if (safeElapsed <= firstCutPointMs) {
    return Math.max(0, Math.round(firstCutPointMs - safeElapsed));
  }

  const overFirst = safeElapsed - firstCutPointMs;
  const phaseRemainder = overFirst % TG_ORBIT_PERIOD_MS;

  if (phaseRemainder <= TG_ORBIT_PHASE_TOLERANCE_MS) {
    return 0;
  }

  return Math.max(0, Math.round(TG_ORBIT_PERIOD_MS - phaseRemainder));
}

/**
 * 首帧未挂载或测试环境（offsetWidth === 0）下，按数字字符位数估算 11.5px bold tabular-nums 的像素宽度。
 */
export function estimateRefreshDigitWidthPx(accountCount: number): number {
  const safeCount =
    Number.isFinite(accountCount) && accountCount >= 0
      ? Math.floor(accountCount)
      : 0;
  const digits = String(safeCount).length;
  return Number((digits * 7.4).toFixed(1));
}
