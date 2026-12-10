/**
 * 帧率无关的二阶物理弹簧动画器（固定 1ms 子步半隐式欧拉积分）：
 * - 直接承接手指释放瞬间的真实速度 (px/s)，消除拖拽与松手动画之间的速度断层
 * - 支持任意中间帧无缝打断并读取当前精确物理位置与速度
 * - 自动兼容 prefers-reduced-motion 无障碍偏好
 */

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
  restDisplacementPx?: number;
  restVelocityPxPerSec?: number;
}

/** 收起入坞弹簧（临界阻尼 ζ ≈ 1.035：干脆收束并精准落座，彻底零过冲零回弹） */
export const SNAP_COLLAPSE_SPRING: SpringConfig = {
  stiffness: 480,
  damping: 43,
  mass: 0.9,
  restDisplacementPx: 0.35,
  restVelocityPxPerSec: 8,
};

/** 弹开/回弹复位弹簧（阻尼比 ζ ≈ 0.78：对标 Apple 流体抽屉 damping 0.8, response 0.32s 的灵动微弹手感） */
export const SNAP_EXPAND_SPRING: SpringConfig = {
  stiffness: 410,
  damping: 30,
  mass: 0.9,
  restDisplacementPx: 0.35,
  restVelocityPxPerSec: 8,
};

export interface SpringStepState {
  position: number;
  velocityPxPerSec: number;
  done: boolean;
}

/**
 * 纯函数：给定当前位置、速度与经过的毫秒时间 deltaMs，按 1ms 固定微步推进弹簧状态，
 * 确保在 60Hz / 120Hz / 240Hz 显示器上物理轨迹与过冲幅度 100% 一致。
 */
export function stepSpringPhysics(params: {
  position: number;
  velocityPxPerSec: number;
  target: number;
  deltaMs: number;
  config: SpringConfig;
}): SpringStepState {
  const { target, config } = params;
  const restDisp = config.restDisplacementPx ?? 0.35;
  const restVel = config.restVelocityPxPerSec ?? 8;
  // 限制单帧最大补偿步长 64ms，防止后台标签页切回时数值爆炸
  const clampedMs = Math.min(64, Math.max(0, params.deltaMs));
  const wholeSteps = Math.floor(clampedMs);
  const remainderMs = clampedMs - wholeSteps;

  let x = params.position;
  let v = params.velocityPxPerSec;

  const integrate = (dtSec: number) => {
    const force = -config.stiffness * (x - target) - config.damping * v;
    const accel = force / config.mass;
    v += accel * dtSec;
    x += v * dtSec;
  };

  for (let i = 0; i < wholeSteps; i++) {
    integrate(0.001);
  }
  if (remainderMs > 1e-4) {
    integrate(remainderMs * 0.001);
  }

  if (Math.abs(x - target) <= restDisp && Math.abs(v) <= restVel) {
    return {
      position: target,
      velocityPxPerSec: 0,
      done: true,
    };
  }

  return {
    position: x,
    velocityPxPerSec: v,
    done: false,
  };
}

export interface ActivePaneSpringController {
  cancel: () => void;
  getCurrentPosition: () => number;
  getCurrentVelocityPxPerSec: () => number;
}

export function animatePaneSpring(params: {
  from: number;
  to: number;
  initialVelocityPxPerSec: number;
  config: SpringConfig;
  minClamp?: number;
  maxClamp?: number;
  onUpdate: (position: number) => void;
  onComplete: () => void;
}): ActivePaneSpringController {
  if (
    typeof window === 'undefined' ||
    typeof window.requestAnimationFrame !== 'function' ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
    (Math.abs(params.from - params.to) <= 0.35 &&
      Math.abs(params.initialVelocityPxPerSec) <= 8)
  ) {
    params.onUpdate(params.to);
    params.onComplete();
    return {
      cancel: () => undefined,
      getCurrentPosition: () => params.to,
      getCurrentVelocityPxPerSec: () => 0,
    };
  }

  let curPos = params.from;
  let curVel = params.initialVelocityPxPerSec;
  let cancelled = false;
  let rafId: number | null = null;
  let lastTime =
    typeof performance !== 'undefined' ? performance.now() : Date.now();

  const applyClamped = (pos: number): number => {
    let out = pos;
    if (params.minClamp !== undefined && out < params.minClamp) {
      out = params.minClamp;
    }
    if (params.maxClamp !== undefined && out > params.maxClamp) {
      out = params.maxClamp;
    }
    return out;
  };

  const tick = () => {
    if (cancelled) return;
    const now =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dt = Math.max(1, now - lastTime);
    lastTime = now;

    const next = stepSpringPhysics({
      position: curPos,
      velocityPxPerSec: curVel,
      target: params.to,
      deltaMs: dt,
      config: params.config,
    });

    curPos = next.position;
    curVel = next.velocityPxPerSec;

    // 边界硬墙碰撞吸能：触及 minClamp / maxClamp 且速度继续朝墙外冲时，直接夹紧坐标并吸收多余动量，
    // 彻底杜绝隐藏坐标深潜墙外蓄力后把分栏反向弹回
    if (params.minClamp !== undefined && curPos <= params.minClamp) {
      curPos = params.minClamp;
      if (curVel < 0) {
        curVel = 0;
      }
    }
    if (params.maxClamp !== undefined && curPos >= params.maxClamp) {
      curPos = params.maxClamp;
      if (curVel > 0) {
        curVel = 0;
      }
    }

    const restDisp = params.config.restDisplacementPx ?? 0.35;
    const restVel = params.config.restVelocityPxPerSec ?? 8;
    const settledAtWall =
      Math.abs(curPos - params.to) <= restDisp &&
      Math.abs(curVel) <= restVel;

    if (next.done || settledAtWall) {
      rafId = null;
      params.onUpdate(params.to);
      params.onComplete();
      return;
    }

    params.onUpdate(applyClamped(curPos));
    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);

  return {
    cancel: () => {
      cancelled = true;
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
    getCurrentPosition: () => applyClamped(curPos),
    getCurrentVelocityPxPerSec: () => curVel,
  };
}
