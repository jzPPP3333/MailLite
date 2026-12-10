/**
 * 列表顶底微距曲面滚筒景深 & 收起态窄轨垂直 macOS 程序坞（Dock）无闪屏物理引擎
 *
 * 无闪屏图形学护栏：
 * 1. 纯 2D GPU 仿射合成（零 3D rotateX / perspective 深度穿透）：
 *    绕 X 轴旋转 θ 的正交光学投影等价于垂直方向乘以 cos(θ) 轻微压扁（scaleY < scaleX），
 *    完全处于 Z=0 合成平面，彻底杜绝 Chromium / macOS WKWebView 滚动容器 Z-fighting 与层重建闪屏。
 * 2. 零文档流回流排挤（Zero-Reflow Dock Push）：
 *    严禁在滚动或悬停期间动态修改 DOM height / padding，所有相邻图标的让位推开全部通过纯 GPU
 *    `translate3d(shiftX, pullY + pushY, 0)` 完成，`scrollHeight` 与滚动锚点恒定零振荡。
 * 3. 停滚稳态保持锁（Scroll Quiet Latch）：
 *    滚动进行期间平滑锁死程序坞增益至 0（彻底消除触控板帧间 dy 锯齿引发的放大抽搐与气泡狂闪），
 *    停滚稳定后再柔和升起。
 */

export interface DrumEdgePreset {
  /** 顶底曲面滚筒影响带高度（px） */
  edgeZonePx: number;
  /** 边缘水平缩放衰减量（如 0.052 代表水平缩至 0.948x） */
  maxScaleXDrop: number;
  /** 边缘垂直投影额外压扁衰减量（模拟立体滚筒曲面 cos(θ) 弧度，零 3D Z 轴翻转冲突） */
  maxScaleYDrop: number;
  /** 边缘向内微卷位移（px） */
  maxPullYPx: number;
  /** 边缘最大透明度衰减量 */
  maxOpacityDrop: number;
  /** 距最顶/最底多少滚动余量内平滑过渡至完全展平（px） */
  flattenRampPx: number;
}

export interface MiniRailDockDrumPreset extends DrumEdgePreset {
  /** 垂直程序坞余弦钟形曲线影响半径（px） */
  dockRadiusPx: number;
  /** 峰值放大增量（如 0.22 代表峰值 1.22x） */
  maxDockScaleBoost: number;
  /** 峰值向右微浮位移（px） */
  maxShiftXPx: number;
  /** 相邻图标纯 GPU 位移柔性推开单侧最大幅度（px，零 DOM 高度修改） */
  maxNeighborPushYPx: number;
}

/** 左栏展开态预设：平直阅读 + 顶底微距 2D 等效滚筒收边（无行放大） */
export const EXPANDED_LIST_DRUM_PRESET: DrumEdgePreset = {
  edgeZonePx: 64,
  maxScaleXDrop: 0.048,
  maxScaleYDrop: 0.082,
  maxPullYPx: 3.5,
  maxOpacityDrop: 0.42,
  flattenRampPx: 36,
};

/** 左栏收起窄轨预设：内敛克制的垂直 macOS 程序坞（峰值 1.22x）+ 顶底滚筒景深 */
export const MINI_RAIL_DOCK_DRUM_PRESET: MiniRailDockDrumPreset = {
  edgeZonePx: 52,
  maxScaleXDrop: 0.11,
  maxScaleYDrop: 0.16,
  maxPullYPx: 3.5,
  maxOpacityDrop: 0.44,
  flattenRampPx: 28,
  dockRadiusPx: 74,
  maxDockScaleBoost: 0.22,
  maxShiftXPx: 1.5,
  maxNeighborPushYPx: 4.5,
};

export function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

/**
 * macOS 程序坞余弦钟形权重曲线
 */
export function computeDockBellWeight(
  distancePx: number,
  radiusPx: number
): number {
  if (radiusPx <= 0) return 0;
  const d = Math.abs(distancePx);
  if (d >= radiusPx) return 0;
  return 0.5 * (1 + Math.cos(Math.PI * (d / radiusPx)));
}

/**
 * 纯 GPU 相邻位移推开量（鼠标中心上方的图标向上微推 < 0，下方图标向下微推 > 0，正中心 = 0）：
 * 采用平滑正弦包络 `sin(π * d / R)`，在 d = R/2 处推开最明显，中心与边界外平滑归零，零布局回流。
 */
export function computeDockNeighborPushY(
  signedDeltaY: number,
  radiusPx: number,
  maxPushPx: number,
  masterGain = 1
): number {
  if (radiusPx <= 0 || maxPushPx <= 0 || masterGain <= 0.001) return 0;
  const absD = Math.abs(signedDeltaY);
  if (absD < 0.5 || absD >= radiusPx) return 0;
  const sign = signedDeltaY < 0 ? -1 : 1;
  const wave = Math.sin(Math.PI * (absD / radiusPx));
  return sign * wave * maxPushPx * clamp01(masterGain);
}

export interface AdaptiveDrumInput {
  itemCenterY: number;
  viewportTop: number;
  viewportBottom: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  preset?: DrumEdgePreset;
  dockFocusWeight?: number;
}

export interface AdaptiveDrumResult {
  isFlat: boolean;
  signedEdgeFactor: number;
  scaleX: number;
  scaleY: number;
  pullYPx: number;
  opacity: number;
}

export function computeAdaptiveDrumTransform(
  input: AdaptiveDrumInput
): AdaptiveDrumResult {
  const preset = input.preset ?? EXPANDED_LIST_DRUM_PRESET;
  const {
    itemCenterY,
    viewportTop,
    viewportBottom,
    scrollTop,
    scrollHeight,
    clientHeight,
  } = input;

  if (preset.edgeZonePx <= 0 || viewportBottom <= viewportTop) {
    return {
      isFlat: true,
      signedEdgeFactor: 0,
      scaleX: 1,
      scaleY: 1,
      pullYPx: 0,
      opacity: 1,
    };
  }

  const ramp = Math.max(1, preset.flattenRampPx);
  const topOverflowRamp = clamp01(Math.max(0, scrollTop) / ramp);
  const remainBottom = Math.max(0, scrollHeight - scrollTop - clientHeight);
  const bottomOverflowRamp = clamp01(remainBottom / ramp);

  const distTop = itemCenterY - viewportTop;
  const distBottom = viewportBottom - itemCenterY;

  let signedFactor = 0;
  if (distTop < preset.edgeZonePx && topOverflowRamp > 0.001) {
    const raw = clamp01((preset.edgeZonePx - distTop) / preset.edgeZonePx);
    signedFactor = -raw * topOverflowRamp;
  } else if (distBottom < preset.edgeZonePx && bottomOverflowRamp > 0.001) {
    const raw = clamp01((preset.edgeZonePx - distBottom) / preset.edgeZonePx);
    signedFactor = raw * bottomOverflowRamp;
  }

  const focusSuppress = 1 - clamp01(input.dockFocusWeight ?? 0) * 0.78;
  const effectiveAbs = Math.abs(signedFactor) * focusSuppress;

  if (effectiveAbs < 0.004) {
    return {
      isFlat: true,
      signedEdgeFactor: 0,
      scaleX: 1,
      scaleY: 1,
      pullYPx: 0,
      opacity: 1,
    };
  }

  const sign = signedFactor < 0 ? -1 : 1;
  const eased = 0.5 - 0.5 * Math.cos(Math.PI * clamp01(effectiveAbs));

  return {
    isFlat: false,
    signedEdgeFactor: sign * eased,
    scaleX: 1 - eased * preset.maxScaleXDrop,
    scaleY: 1 - eased * preset.maxScaleYDrop,
    pullYPx: -sign * eased * preset.maxPullYPx,
    opacity: Math.max(0.24, 1 - eased * preset.maxOpacityDrop),
  };
}

/**
 * 按平滑增益 [0, 1] 混合滚筒景深形变，用于侧栏开合落定后的柔和缓入，消除 0ms 硬跳变。
 */
export function blendAdaptiveDrumByGain(
  drum: AdaptiveDrumResult,
  gain: number
): AdaptiveDrumResult {
  const g = clamp01(gain);
  if (drum.isFlat || g <= 0.004) {
    return {
      isFlat: true,
      signedEdgeFactor: 0,
      scaleX: 1,
      scaleY: 1,
      pullYPx: 0,
      opacity: 1,
    };
  }
  if (g >= 0.996) {
    return drum;
  }
  return {
    isFlat: false,
    signedEdgeFactor: drum.signedEdgeFactor * g,
    scaleX: 1 + (drum.scaleX - 1) * g,
    scaleY: 1 + (drum.scaleY - 1) * g,
    pullYPx: drum.pullYPx * g,
    opacity: 1 + (drum.opacity - 1) * g,
  };
}

export interface MiniRailItemTransform {
  isIdleFlat: boolean;
  scaleX: number;
  scaleY: number;
  translateXPx: number;
  translateYPx: number;
  opacity: number;
}

/**
 * 融合窄轨「顶底微距 2D 滚筒投影」与「垂直 macOS 程序坞纯 GPU 放大 & 相邻位移推开」
 */
export function composeMiniRailItemTransform(params: {
  drum: AdaptiveDrumResult;
  dockWeight: number;
  neighborPushYPx?: number;
  preset?: MiniRailDockDrumPreset;
}): MiniRailItemTransform {
  const preset = params.preset ?? MINI_RAIL_DOCK_DRUM_PRESET;
  const w = clamp01(params.dockWeight);
  const pushY = params.neighborPushYPx ?? 0;
  const { drum } = params;

  if (drum.isFlat && w < 0.003 && Math.abs(pushY) < 0.05) {
    return {
      isIdleFlat: true,
      scaleX: 1,
      scaleY: 1,
      translateXPx: 0,
      translateYPx: 0,
      opacity: 1,
    };
  }

  const dockScale = 1 + w * preset.maxDockScaleBoost;
  return {
    isIdleFlat: false,
    scaleX: drum.scaleX * dockScale,
    scaleY: drum.scaleY * dockScale,
    translateXPx: w * preset.maxShiftXPx,
    translateYPx: drum.pullYPx + pushY,
    opacity: Math.min(1, drum.opacity + w * 0.55),
  };
}
