import assert from 'node:assert/strict';
import {
  SNAP_COLLAPSE_SPRING,
  SNAP_EXPAND_SPRING,
  stepSpringPhysics,
} from '../src/utils/paneSpringAnimator.ts';

// 1. 欠阻尼弹开弹簧（ζ ≈ 0.78）：从窄轨 64px 弹向 356px，具备灵动微过冲并在 ~320ms 内平稳收敛落定
{
  let pos = 64;
  let vel = 400; // 继承手指向右释放速度 400 px/s
  let maxObserved = pos;
  let elapsedMs = 0;
  let settled = false;

  for (let frame = 0; frame < 60; frame++) {
    const res = stepSpringPhysics({
      position: pos,
      velocityPxPerSec: vel,
      target: 356,
      deltaMs: 8.333, // 120Hz
      config: SNAP_EXPAND_SPRING,
    });
    pos = res.position;
    vel = res.velocityPxPerSec;
    elapsedMs += 8.333;
    if (pos > maxObserved) maxObserved = pos;
    if (res.done) {
      settled = true;
      break;
    }
  }

  assert.equal(settled, true);
  assert.equal(pos, 356);
  // 存在克制微弹过冲 (约 2~14px)，既灵动又不浮夸
  assert.ok(maxObserved > 357 && maxObserved < 375, `maxObserved=${maxObserved}`);
  assert.ok(elapsedMs < 420, `elapsedMs=${elapsedMs}`);
}

// 2. 60Hz 与 120Hz 帧率一致性（1ms 固定微步积分保证不同刷新率显示器轨迹一致）
{
  let pos60 = 200;
  let vel60 = -500;
  for (let i = 0; i < 6; i++) {
    const r = stepSpringPhysics({
      position: pos60,
      velocityPxPerSec: vel60,
      target: 64,
      deltaMs: 16,
      config: SNAP_COLLAPSE_SPRING,
    });
    pos60 = r.position;
    vel60 = r.velocityPxPerSec;
  }

  let pos120 = 200;
  let vel120 = -500;
  for (let i = 0; i < 12; i++) {
    const r = stepSpringPhysics({
      position: pos120,
      velocityPxPerSec: vel120,
      target: 64,
      deltaMs: 8,
      config: SNAP_COLLAPSE_SPRING,
    });
    pos120 = r.position;
    vel120 = r.velocityPxPerSec;
  }

  assert.ok(Math.abs(pos60 - pos120) < 1e-6);
}

console.log('paneSpringAnimator tests passed');
