export const LIGHTBOX_AUTO_UPSCALE_MAX = 4.5;
export const LIGHTBOX_MIN_ABSOLUTE_SCALE = 0.1;
export const LIGHTBOX_MAX_ABSOLUTE_SCALE = 8;

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface LightboxFitInput {
  naturalWidth: number;
  naturalHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  rotationDeg?: number;
  hasGalleryNav?: boolean;
  bottomToolbarInset?: number;
}

export interface LightboxScaleMetrics {
  /** 图片在当前旋转方向下的自然宽高 */
  rotatedWidth: number;
  rotatedHeight: number;
  /** 图片完整贴合可用视口时的基准缩放比 */
  fitScale: number;
  /** 打开图片时的默认舒适缩放比（小图自动适度放大，大图完整贴合视口） */
  initialScale: number;
  /** 允许缩小的最低比例 */
  minScale: number;
  /** 允许放大的最高比例 */
  maxScale: number;
}

/**
 * 规范化旋转角度至 0 / 90 / 180 / 270。
 */
export function normalizeLightboxRotation(deg?: number): number {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return 0;
  const snapped = Math.round(deg / 90) * 90;
  return ((snapped % 360) + 360) % 360;
}

/**
 * 计算图片旋转 0/90/180/270 度后的视觉包围盒自然尺寸。
 */
export function getRotatedImageDimensions(
  naturalWidth: number,
  naturalHeight: number,
  rotationDeg: number = 0
): ImageDimensions {
  const w = Number.isFinite(naturalWidth) && naturalWidth > 0 ? naturalWidth : 0;
  const h = Number.isFinite(naturalHeight) && naturalHeight > 0 ? naturalHeight : 0;
  const rot = normalizeLightboxRotation(rotationDeg);
  if (rot === 90 || rot === 270) {
    return { width: h, height: w };
  }
  return { width: w, height: h };
}

/**
 * 计算图片灯箱的适应视口比例与舒适初始展示比例：
 * - 大图/全屏截图（fitScale <= 1）：按 fitScale 完整撑满可用画布，不裁切且避免左右画廊箭头遮挡；
 * - 小图/局部裁剪图（fitScale > 1）：不再按 1:1 缩成邮票，自动平滑放大至舒适阅读框内（上限 4.5x 且绝不超出视口）。
 */
export function computeLightboxScaleMetrics(
  input: LightboxFitInput
): LightboxScaleMetrics {
  const { width: rotW, height: rotH } = getRotatedImageDimensions(
    input.naturalWidth,
    input.naturalHeight,
    input.rotationDeg
  );
  const vpW =
    Number.isFinite(input.viewportWidth) && input.viewportWidth > 0
      ? input.viewportWidth
      : 960;
  const vpH =
    Number.isFinite(input.viewportHeight) && input.viewportHeight > 0
      ? input.viewportHeight
      : 640;

  if (rotW <= 0 || rotH <= 0) {
    return {
      rotatedWidth: 0,
      rotatedHeight: 0,
      fitScale: 1,
      initialScale: 1,
      minScale: 0.25,
      maxScale: LIGHTBOX_MAX_ABSOLUTE_SCALE,
    };
  }

  const sidePad = input.hasGalleryNav
    ? Math.max(44, Math.min(72, vpW * 0.08))
    : Math.max(16, Math.min(36, vpW * 0.035));
  const topPad = Math.max(12, Math.min(24, vpH * 0.03));
  const bottomInset =
    typeof input.bottomToolbarInset === 'number' &&
    Number.isFinite(input.bottomToolbarInset) &&
    input.bottomToolbarInset >= 0
      ? input.bottomToolbarInset
      : 64;

  const availW = Math.max(80, vpW - sidePad * 2);
  const availH = Math.max(80, vpH - topPad - bottomInset);

  const fitScale = Math.min(availW / rotW, availH / rotH);

  let initialScale = fitScale;
  if (fitScale > 1) {
    const comfortW = Math.min(availW * 0.82, 920);
    const comfortH = Math.min(availH * 0.82, 660);
    const comfortScale = Math.min(comfortW / rotW, comfortH / rotH);
    initialScale = Math.max(
      1,
      Math.min(fitScale, comfortScale, LIGHTBOX_AUTO_UPSCALE_MAX)
    );
  }

  const minScale = Math.max(
    LIGHTBOX_MIN_ABSOLUTE_SCALE,
    Math.min(0.25, fitScale * 0.5, initialScale * 0.5)
  );
  const maxScale = Math.max(
    LIGHTBOX_MAX_ABSOLUTE_SCALE,
    initialScale * 4,
    fitScale * 4
  );

  return {
    rotatedWidth: rotW,
    rotatedHeight: rotH,
    fitScale,
    initialScale,
    minScale,
    maxScale,
  };
}

export function clampLightboxScale(
  scale: number,
  minScale: number,
  maxScale: number
): number {
  if (!Number.isFinite(scale) || scale <= 0) return minScale;
  return Math.min(maxScale, Math.max(minScale, scale));
}

/**
 * 判断两个缩放值在视觉上是否可视为同一档位（用于高亮或双击归位判断）。
 */
export function isNearlySameScale(a: number, b: number, ratioTol = 0.06): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) {
    return false;
  }
  return Math.abs(a - b) / Math.max(a, b) <= ratioTol;
}

/**
 * 按钮 / 键盘阶梯缩放：按平滑倍率步进，并在接近 100% 时吸附对齐。
 */
export function stepLightboxScale(
  currentScale: number,
  direction: 'in' | 'out',
  minScale: number,
  maxScale: number,
  factor: number = 1.25
): number {
  const safeCurrent = clampLightboxScale(currentScale, minScale, maxScale);
  const rawNext = direction === 'in' ? safeCurrent * factor : safeCurrent / factor;

  // 若跨过或非常接近 100% 原图比例，优先吸附到精准 1.0，方便查看 1:1 像素
  if (
    minScale <= 1 &&
    maxScale >= 1 &&
    !isNearlySameScale(safeCurrent, 1, 0.02) &&
    ((direction === 'in' && safeCurrent < 1 && rawNext > 0.94 && rawNext < 1.12) ||
      (direction === 'out' && safeCurrent > 1 && rawNext < 1.06 && rawNext > 0.88))
  ) {
    return 1;
  }

  return clampLightboxScale(rawNext, minScale, maxScale);
}

/**
 * 双击图片快捷缩放目标：
 * - 位于初始视图时：大图至少放大到 100% 原图（或 2x），小图进一步放大 2x；
 * - 已经缩放偏离初始视图时：一键归位到初始舒适视图。
 */
export function computeDoubleClickZoomTarget(
  currentScale: number,
  initialScale: number,
  minScale: number,
  maxScale: number
): number {
  if (!isNearlySameScale(currentScale, initialScale, 0.08)) {
    return clampLightboxScale(initialScale, minScale, maxScale);
  }
  const expanded =
    initialScale < 0.92
      ? Math.max(1, initialScale * 2)
      : initialScale * 2;
  return clampLightboxScale(expanded, minScale, maxScale);
}

export interface PanOffset {
  x: number;
  y: number;
}

/**
 * 钳制拖拽平移偏移：
 * - 缩放后的图片宽度/高度不超过可视区时自动居中归零；
 * - 超出可视区时允许平移到每一处边缘，并在底部为悬浮缩放条预留额外余量，确保最底行不被工具条遮挡。
 */
export function clampLightboxPanOffset(params: {
  offsetX: number;
  offsetY: number;
  scaledWidth: number;
  scaledHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  bottomToolbarInset?: number;
}): PanOffset {
  const {
    offsetX,
    offsetY,
    scaledWidth,
    scaledHeight,
    viewportWidth,
    viewportHeight,
    bottomToolbarInset = 64,
  } = params;

  const safeX = Number.isFinite(offsetX) ? offsetX : 0;
  const safeY = Number.isFinite(offsetY) ? offsetY : 0;

  let nextX = 0;
  if (scaledWidth > viewportWidth) {
    const maxX = (scaledWidth - viewportWidth) / 2 + 24;
    nextX = Math.min(maxX, Math.max(-maxX, safeX));
  }

  let nextY = 0;
  const usableHeight = Math.max(80, viewportHeight - bottomToolbarInset);
  if (scaledHeight > usableHeight) {
    const overflow = Math.max(0, (scaledHeight - viewportHeight) / 2);
    const maxUp = overflow + bottomToolbarInset;
    const maxDown = overflow + 24;
    nextY = Math.min(maxDown, Math.max(-maxUp, safeY));
  }

  return { x: nextX, y: nextY };
}

/**
 * 以指针坐标为中心缩放时计算新的平移偏移，使鼠标所指细节在放大/缩小过程中保持原位不漂移。
 */
export function computeZoomAroundPointer(params: {
  prevScale: number;
  nextScale: number;
  offsetX: number;
  offsetY: number;
  pointerFromCenterX: number;
  pointerFromCenterY: number;
  rotatedWidth: number;
  rotatedHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  bottomToolbarInset?: number;
}): PanOffset {
  const {
    prevScale,
    nextScale,
    offsetX,
    offsetY,
    pointerFromCenterX,
    pointerFromCenterY,
    rotatedWidth,
    rotatedHeight,
    viewportWidth,
    viewportHeight,
    bottomToolbarInset = 64,
  } = params;

  if (!Number.isFinite(prevScale) || prevScale <= 0 || !Number.isFinite(nextScale)) {
    return { x: 0, y: 0 };
  }
  const ratio = nextScale / prevScale;
  const rawX = pointerFromCenterX - (pointerFromCenterX - offsetX) * ratio;
  const rawY = pointerFromCenterY - (pointerFromCenterY - offsetY) * ratio;

  return clampLightboxPanOffset({
    offsetX: rawX,
    offsetY: rawY,
    scaledWidth: rotatedWidth * nextScale,
    scaledHeight: rotatedHeight * nextScale,
    viewportWidth,
    viewportHeight,
    bottomToolbarInset,
  });
}

/**
 * 格式化缩放百分比显示（如 `100%`、`450%`）。
 */
export function formatLightboxZoomPercent(scale: number): string {
  if (!Number.isFinite(scale) || scale <= 0) return '100%';
  return `${Math.max(1, Math.round(scale * 100))}%`;
}
