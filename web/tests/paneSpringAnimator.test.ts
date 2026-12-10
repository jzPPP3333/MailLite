import assert from 'node:assert/strict';
import {
  SNAP_COLLAPSE_SPRING,
  SNAP_EXPAND_SPRING,
  animatePaneSpring,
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

// 3. 临界阻尼收起弹簧（ζ >= 1.0）：无初速从 200px 收起至 68px，单调收敛零过冲、零反向回弹
{
  let pos = 200;
  let vel = 0;
  let prev = pos;
  let settled = false;

  for (let frame = 0; frame < 80; frame++) {
    const res = stepSpringPhysics({
      position: pos,
      velocityPxPerSec: vel,
      target: 68,
      deltaMs: 8.333,
      config: SNAP_COLLAPSE_SPRING,
    });
    assert.ok(
      res.position <= prev + 1e-6,
      `collapse should stay monotonic without rebounding: prev=${prev}, next=${res.position}`
    );
    assert.ok(
      res.position >= 68 - 1e-6,
      `collapse should not undershoot rail floor: pos=${res.position}`
    );
    pos = res.position;
    vel = res.velocityPxPerSec;
    prev = pos;
    if (res.done) {
      settled = true;
      break;
    }
  }

  assert.equal(settled, true);
  assert.equal(pos, 68);
}

// 4. 高速向左轻拂撞及窄轨硬底线（minClamp=68）：隐藏坐标撞墙吸能，绝不蓄力反向弹回超过 68px
{
  const g = globalThis as unknown as {
    window?: unknown;
    performance?: { now: () => number };
  };
  const prevWindow = g.window;
  const prevPerf = g.performance;
  let fakeNow = 0;
  let nextRafId = 1;
  const rafQueue = new Map<number, () => void>();

  g.performance = { now: () => fakeNow };
  g.window = {
    requestAnimationFrame: (cb: () => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
  };

  try {
    const frames: number[] = [];
    let completed = false;
    animatePaneSpring({
      from: 110,
      to: 68,
      initialVelocityPxPerSec: -1400,
      config: SNAP_COLLAPSE_SPRING,
      minClamp: 68,
      maxClamp: 540,
      onUpdate: (p) => frames.push(p),
      onComplete: () => {
        completed = true;
      },
    });

    for (let step = 0; step < 60 && !completed; step++) {
      fakeNow += 8.333;
      const pending = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of pending) cb();
    }

    assert.equal(completed, true);
    assert.ok(frames.length > 0);
    assert.equal(frames[frames.length - 1], 68);
    for (let i = 1; i < frames.length; i++) {
      assert.ok(
        frames[i] <= frames[i - 1] + 1e-6,
        `rebound detected at frame ${i}: ${frames[i - 1]} -> ${frames[i]}`
      );
      assert.ok(frames[i] >= 68, `undershoot detected: ${frames[i]}`);
    }
  } finally {
    g.window = prevWindow;
    g.performance = prevPerf;
  }
}

console.log('paneSpringAnimator tests passed');
