import {
  LIGHTBOX_AUTO_UPSCALE_MAX,
  clampLightboxPanOffset,
  clampLightboxScale,
  computeDoubleClickZoomTarget,
  computeLightboxScaleMetrics,
  computeZoomAroundPointer,
  formatLightboxZoomPercent,
  getRotatedImageDimensions,
  normalizeLightboxRotation,
  stepLightboxScale,
} from '../src/utils/imageLightbox.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

function assertApprox(actual: number, expected: number, eps: number, msg: string): void {
  if (Math.abs(actual - expected) > eps) {
    throw new Error(
      `Assertion failed: ${msg} (expected ${expected} ± ${eps}, got ${actual})`
    );
  }
}

// 1. 复现现场：120x100 小图在桌面灯箱视口中应自动舒适放大，不再缩成 120x100 邮票
const tinyShot = computeLightboxScaleMetrics({
  naturalWidth: 120,
  naturalHeight: 100,
  viewportWidth: 1200,
  viewportHeight: 740,
  hasGalleryNav: true,
});
assert(
  tinyShot.initialScale >= 3.5 && tinyShot.initialScale <= LIGHTBOX_AUTO_UPSCALE_MAX,
  `Small 120x100 image should auto-upscale comfortably (got ${tinyShot.initialScale})`
);
assert(
  tinyShot.rotatedWidth * tinyShot.initialScale >= 420,
  'Small 120x100 image rendered width should be comfortably readable (>= 420px)'
);
assert(
  tinyShot.initialScale <= tinyShot.fitScale,
  'Auto-upscaled image must never overflow viewport initially'
);

// 2. 极小图标（32x32）自动放大受 4.5x 上限约束，不会糊成满屏马赛克
const tinyIcon = computeLightboxScaleMetrics({
  naturalWidth: 32,
  naturalHeight: 32,
  viewportWidth: 1200,
  viewportHeight: 740,
});
assertApprox(
  tinyIcon.initialScale,
  LIGHTBOX_AUTO_UPSCALE_MAX,
  0.001,
  '32x32 icon upscale should cap at LIGHTBOX_AUTO_UPSCALE_MAX'
);

// 3. 中等小图（320x220）应自动放大到视口舒适阅读尺寸
const mediumCrop = computeLightboxScaleMetrics({
  naturalWidth: 320,
  naturalHeight: 220,
  viewportWidth: 1200,
  viewportHeight: 740,
  hasGalleryNav: true,
});
assert(
  mediumCrop.initialScale > 2 && mediumCrop.initialScale < 3.2,
  `320x220 crop should upscale cleanly into comfort box (got ${mediumCrop.initialScale})`
);

// 4. 高清大图（1920x1080）应按 fitScale 完整贴合视口，双击可放大到至少 100% 原图清晰度
const fullHd = computeLightboxScaleMetrics({
  naturalWidth: 1920,
  naturalHeight: 1080,
  viewportWidth: 1200,
  viewportHeight: 740,
  hasGalleryNav: true,
});
assert(
  fullHd.initialScale < 1 && fullHd.initialScale > 0.5,
  `1920x1080 image should fit viewport cleanly (got ${fullHd.initialScale})`
);
assertApprox(
  fullHd.initialScale,
  fullHd.fitScale,
  0.0001,
  'Large image initialScale should equal fitScale'
);

const dblZoomed = computeDoubleClickZoomTarget(
  fullHd.initialScale,
  fullHd.initialScale,
  fullHd.minScale,
  fullHd.maxScale
);
assert(
  dblZoomed >= 1,
  `Double-clicking fitted large screenshot should zoom to at least 100% (got ${dblZoomed})`
);
const dblReset = computeDoubleClickZoomTarget(
  dblZoomed,
  fullHd.initialScale,
  fullHd.minScale,
  fullHd.maxScale
);
assertApprox(
  dblReset,
  fullHd.initialScale,
  0.001,
  'Second double-click should reset back to initialScale'
);

// 5. 窄屏小窗口下，小图放大绝不会超出当前视口
const narrowViewport = computeLightboxScaleMetrics({
  naturalWidth: 300,
  naturalHeight: 200,
  viewportWidth: 360,
  viewportHeight: 500,
  hasGalleryNav: true,
});
assert(
  narrowViewport.initialScale <= narrowViewport.fitScale,
  'Narrow viewport scale must never exceed fitScale'
);

// 6. 旋转 90/270 度应交换宽高并正确重算适配比例
assert(normalizeLightboxRotation(-90) === 270, 'Negative rotation should normalize to 270');
assert(normalizeLightboxRotation(450) === 90, 'Over-360 rotation should normalize to 90');
const rot90 = getRotatedImageDimensions(1600, 900, 90);
assert(rot90.width === 900 && rot90.height === 1600, '90deg rotation swaps width and height');
const rotMetrics = computeLightboxScaleMetrics({
  naturalWidth: 1600,
  naturalHeight: 900,
  viewportWidth: 1200,
  viewportHeight: 740,
  rotationDeg: 90,
});
assert(
  rotMetrics.rotatedHeight === 1600 && rotMetrics.fitScale < 0.5,
  'Rotated landscape image becomes tall portrait and fits viewport height'
);

// 7. 阶梯缩放接近 100% 时应精准吸附 1.0
const snappedUp = stepLightboxScale(0.84, 'in', 0.2, 8, 1.25);
assertApprox(snappedUp, 1.0, 0.001, 'Zooming in across 100% should snap to 1.0');
const snappedDown = stepLightboxScale(1.18, 'out', 0.2, 8, 1.25);
assertApprox(snappedDown, 1.0, 0.001, 'Zooming out across 100% should snap to 1.0');
assert(
  clampLightboxScale(999, 0.2, 8) === 8 && clampLightboxScale(-5, 0.2, 8) === 0.2,
  'clampLightboxScale should clamp out-of-range inputs'
);

// 8. 以光标为中心缩放应保持光标落点不漂移
const zoomedOffset = computeZoomAroundPointer({
  prevScale: 1,
  nextScale: 2,
  offsetX: 0,
  offsetY: 0,
  pointerFromCenterX: 100,
  pointerFromCenterY: -50,
  rotatedWidth: 1200,
  rotatedHeight: 900,
  viewportWidth: 1000,
  viewportHeight: 700,
});
assertApprox(zoomedOffset.x, -100, 0.1, 'Zoom-to-pointer X should shift image -100px');
assertApprox(zoomedOffset.y, 50, 0.1, 'Zoom-to-pointer Y should shift image +50px');

// 9. 拖拽边界钳制：未超视口居中归零，超出视口允许拖到底部工具栏上方
const centeredPan = clampLightboxPanOffset({
  offsetX: 120,
  offsetY: -80,
  scaledWidth: 600,
  scaledHeight: 400,
  viewportWidth: 1000,
  viewportHeight: 700,
  bottomToolbarInset: 68,
});
assert(centeredPan.x === 0 && centeredPan.y === 0, 'Unoverflowed image should stay centered');

const largePan = clampLightboxPanOffset({
  offsetX: 9999,
  offsetY: -9999,
  scaledWidth: 1600,
  scaledHeight: 1200,
  viewportWidth: 1000,
  viewportHeight: 700,
  bottomToolbarInset: 68,
});
assert(largePan.x === 324, `Max right pan should clamp cleanly (got ${largePan.x})`);
assert(
  largePan.y === -318,
  `Max upward pan should allow clearing bottom toolbar inset (got ${largePan.y})`
);

// 10. 异常尺寸安全兜底与百分比格式化
const invalidMetrics = computeLightboxScaleMetrics({
  naturalWidth: 0,
  naturalHeight: -10,
  viewportWidth: 0,
  viewportHeight: Number.NaN,
});
assert(invalidMetrics.initialScale === 1, 'Invalid dimensions should safely fallback to scale 1');
assert(formatLightboxZoomPercent(1) === '100%', 'formatLightboxZoomPercent(1) should be 100%');
assert(formatLightboxZoomPercent(4.5) === '450%', 'formatLightboxZoomPercent(4.5) should be 450%');

console.log('imageLightbox.test.ts: ALL PASSED');
