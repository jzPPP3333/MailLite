import assert from 'node:assert/strict';
import {
  EXPANDED_LIST_DRUM_PRESET,
  MINI_RAIL_DOCK_DRUM_PRESET,
  blendAdaptiveDrumByGain,
  composeMiniRailItemTransform,
  computeAdaptiveDrumTransform,
  computeDockBellWeight,
  computeDockNeighborPushY,
} from '../src/utils/verticalDockDrumPhysics.ts';

// 1. 余弦钟形曲线：中心峰值 = 1，半程 = 0.5，超出影响半径严格归零
assert.equal(computeDockBellWeight(0, 74), 1);
assert.ok(Math.abs(computeDockBellWeight(37, 74) - 0.5) < 1e-6);
assert.equal(computeDockBellWeight(74, 74), 0);
assert.equal(computeDockBellWeight(120, 74), 0);

// 2. 纯 GPU 相邻推开位移：正中心不偏移，上方图标上移 (<0)，下方图标下移 (>0)，零布局高度抖动
assert.equal(computeDockNeighborPushY(0, 74, 4.5, 1), 0);
assert.ok(computeDockNeighborPushY(-37, 74, 4.5, 1) < -4);
assert.ok(computeDockNeighborPushY(37, 74, 4.5, 1) > 4);
assert.equal(computeDockNeighborPushY(80, 74, 4.5, 1), 0);
assert.equal(computeDockNeighborPushY(37, 74, 4.5, 0), 0);

// 3. 顶底自适应展平 + 纯 2D 正交滚筒投影（scaleY < scaleX 模拟滚筒曲面，无 rotateX Z 轴冲突）
const topAtZero = computeAdaptiveDrumTransform({
  itemCenterY: 118,
  viewportTop: 100,
  viewportBottom: 700,
  scrollTop: 0,
  scrollHeight: 1400,
  clientHeight: 600,
  preset: EXPANDED_LIST_DRUM_PRESET,
});
assert.equal(topAtZero.isFlat, true);
assert.equal(topAtZero.scaleX, 1);
assert.equal(topAtZero.scaleY, 1);

const bottomWithOverflow = computeAdaptiveDrumTransform({
  itemCenterY: 690,
  viewportTop: 100,
  viewportBottom: 700,
  scrollTop: 0,
  scrollHeight: 1400,
  clientHeight: 600,
  preset: EXPANDED_LIST_DRUM_PRESET,
});
assert.equal(bottomWithOverflow.isFlat, false);
assert.ok(bottomWithOverflow.scaleY < bottomWithOverflow.scaleX);
assert.ok(bottomWithOverflow.scaleX < 1);
assert.ok(bottomWithOverflow.opacity < 1);

// 4. 滚到最底部 (remainBottom = 0) 时末行自动展平为 100%
const bottomAtEnd = computeAdaptiveDrumTransform({
  itemCenterY: 690,
  viewportTop: 100,
  viewportBottom: 700,
  scrollTop: 800,
  scrollHeight: 1400,
  clientHeight: 600,
  preset: EXPANDED_LIST_DRUM_PRESET,
});
assert.equal(bottomAtEnd.isFlat, true);
assert.equal(bottomAtEnd.scaleX, 1);
assert.equal(bottomAtEnd.scaleY, 1);

// 5. 收起态窄轨融合合成：峰值 1.22x，零 DOM 高度侵入
const idleCompose = composeMiniRailItemTransform({
  drum: topAtZero,
  dockWeight: 0,
  neighborPushYPx: 0,
  preset: MINI_RAIL_DOCK_DRUM_PRESET,
});
assert.equal(idleCompose.isIdleFlat, true);

const peakCompose = composeMiniRailItemTransform({
  drum: topAtZero,
  dockWeight: 1,
  neighborPushYPx: 0,
  preset: MINI_RAIL_DOCK_DRUM_PRESET,
});
assert.equal(peakCompose.isIdleFlat, false);
assert.ok(Math.abs(peakCompose.scaleX - 1.22) < 1e-6);
assert.ok(Math.abs(peakCompose.scaleY - 1.22) < 1e-6);
assert.ok(Math.abs(peakCompose.translateXPx - 1.5) < 1e-6);

// 6. 滚筒增益平滑混合：gain=0 完全展平，gain=0.5 中间插值，gain=1 保持原值
const zeroGainDrum = blendAdaptiveDrumByGain(bottomWithOverflow, 0);
assert.equal(zeroGainDrum.isFlat, true);
assert.equal(zeroGainDrum.scaleX, 1);
assert.equal(zeroGainDrum.scaleY, 1);
assert.equal(zeroGainDrum.pullYPx, 0);
assert.equal(zeroGainDrum.opacity, 1);

const halfGainDrum = blendAdaptiveDrumByGain(bottomWithOverflow, 0.5);
assert.equal(halfGainDrum.isFlat, false);
assert.ok(halfGainDrum.scaleX > bottomWithOverflow.scaleX && halfGainDrum.scaleX < 1);
assert.ok(halfGainDrum.scaleY > bottomWithOverflow.scaleY && halfGainDrum.scaleY < 1);
assert.ok(halfGainDrum.opacity > bottomWithOverflow.opacity && halfGainDrum.opacity < 1);

const fullGainDrum = blendAdaptiveDrumByGain(bottomWithOverflow, 1);
assert.deepEqual(fullGainDrum, bottomWithOverflow);

console.log('verticalDockDrumPhysics tests passed');
