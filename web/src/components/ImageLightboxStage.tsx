import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Loader2,
  Maximize2,
  Minimize2,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useI18n } from '../i18n';
import {
  clampLightboxPanOffset,
  clampLightboxScale,
  computeDoubleClickZoomTarget,
  computeLightboxScaleMetrics,
  computeZoomAroundPointer,
  formatLightboxZoomPercent,
  isNearlySameScale,
  normalizeLightboxRotation,
  stepLightboxScale,
  type PanOffset,
} from '../utils/imageLightbox';

const BOTTOM_TOOLBAR_INSET = 68;

export interface LightboxImageMeta {
  naturalWidth: number;
  naturalHeight: number;
}

export interface ImageLightboxStageProps {
  src: string;
  alt: string;
  resetKey: string;
  hasGalleryNav?: boolean;
  onBackdropClick: () => void;
  onImageMeta?: (meta: LightboxImageMeta | null) => void;
  onError?: () => void;
  renderError?: () => React.ReactNode;
}

/**
 * 统一图片灯箱高清交互画布（供收件附件预览与待发附件预览共享）：
 * - 小图打开自动按视口舒适比例平滑放大，不再缩成邮票；大图完整贴合画布；
 * - 支持底部悬浮控制条、鼠标滚轮/触控板以光标为中心缩放、双击放大/归位、拖拽平移、顺时针旋转 90° 与键盘快捷键（+/- / 0 / 1 / R）；
 * - 采用真实布局宽高缩放（而非仅 GPU transform scale），避免 macOS WKWebView 放大位图发虚。
 */
export const ImageLightboxStage: React.FC<ImageLightboxStageProps> = ({
  src,
  alt,
  resetKey,
  hasGalleryNav = false,
  onBackdropClick,
  onImageMeta,
  onError,
  renderError,
}) => {
  const { tr } = useI18n();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const onImageMetaRef = useRef(onImageMeta);
  onImageMetaRef.current = onImageMeta;
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' ? Math.max(320, window.innerHeight - 56) : 680,
  }));
  const [naturalSize, setNaturalSize] = useState<LightboxImageMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [customScale, setCustomScale] = useState<number | null>(null);
  const [offset, setOffset] = useState<PanOffset>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originOffsetX: number;
    originOffsetY: number;
    moved: boolean;
  } | null>(null);
  const suppressNextBackdropClickRef = useRef(false);

  // 切换图片时同步重置缩放、平移与旋转，并即时识别浏览器内存缓存已就绪的图片，避免闪烁或卡在 loading
  useLayoutEffect(() => {
    setRotation(0);
    setCustomScale(null);
    setOffset({ x: 0, y: 0 });
    setDragging(false);
    dragStateRef.current = null;

    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
      const meta = {
        naturalWidth: el.naturalWidth,
        naturalHeight: el.naturalHeight,
      };
      setNaturalSize(meta);
      setLoading(false);
      setHasError(false);
      onImageMetaRef.current?.(meta);
      return;
    }

    setLoading(true);
    setHasError(false);
    setNaturalSize(null);
    onImageMetaRef.current?.(null);
  }, [resetKey, src]);

  // 实时跟踪画布容器尺寸（支持桌面端调整窗口大小）
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewport((prev) =>
          Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: rect.width, height: rect.height }
        );
      }
    };

    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  const metrics = useMemo(
    () =>
      computeLightboxScaleMetrics({
        naturalWidth: naturalSize?.naturalWidth ?? 0,
        naturalHeight: naturalSize?.naturalHeight ?? 0,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        rotationDeg: rotation,
        hasGalleryNav,
        bottomToolbarInset: BOTTOM_TOOLBAR_INSET,
      }),
    [naturalSize, viewport.width, viewport.height, rotation, hasGalleryNav]
  );

  const activeScale = useMemo(() => {
    if (customScale === null) return metrics.initialScale;
    return clampLightboxScale(customScale, metrics.minScale, metrics.maxScale);
  }, [customScale, metrics.initialScale, metrics.minScale, metrics.maxScale]);

  const scaledWidth = metrics.rotatedWidth * activeScale;
  const scaledHeight = metrics.rotatedHeight * activeScale;
  const canPan =
    naturalSize !== null &&
    (scaledWidth > viewport.width + 1 ||
      scaledHeight > Math.max(80, viewport.height - BOTTOM_TOOLBAR_INSET) + 1);

  // 窗口尺寸或旋转变化后，确保当前平移偏移仍处于合法边界内
  useEffect(() => {
    if (!naturalSize) return;
    setOffset((prev) => {
      const clamped = clampLightboxPanOffset({
        offsetX: prev.x,
        offsetY: prev.y,
        scaledWidth,
        scaledHeight,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        bottomToolbarInset: BOTTOM_TOOLBAR_INSET,
      });
      if (Math.abs(clamped.x - prev.x) < 0.5 && Math.abs(clamped.y - prev.y) < 0.5) {
        return prev;
      }
      return clamped;
    });
  }, [naturalSize, scaledWidth, scaledHeight, viewport.width, viewport.height]);

  const commitImageMeta = useCallback((el: HTMLImageElement) => {
    if (el.naturalWidth <= 0 || el.naturalHeight <= 0) return;
    const meta = {
      naturalWidth: el.naturalWidth,
      naturalHeight: el.naturalHeight,
    };
    setNaturalSize((prev) =>
      prev &&
      prev.naturalWidth === meta.naturalWidth &&
      prev.naturalHeight === meta.naturalHeight
        ? prev
        : meta
    );
    setLoading(false);
    setHasError(false);
    onImageMetaRef.current?.(meta);
  }, []);

  const resetToInitialView = useCallback(() => {
    setCustomScale(null);
    setOffset({ x: 0, y: 0 });
  }, []);

  const applyScaleCentered = useCallback(
    (nextScale: number) => {
      const clampedScale = clampLightboxScale(
        nextScale,
        metrics.minScale,
        metrics.maxScale
      );
      if (isNearlySameScale(clampedScale, metrics.initialScale, 0.015)) {
        setCustomScale(null);
        setOffset({ x: 0, y: 0 });
        return;
      }
      setCustomScale(clampedScale);
      setOffset((prev) =>
        clampLightboxPanOffset({
          offsetX: prev.x * (clampedScale / activeScale),
          offsetY: prev.y * (clampedScale / activeScale),
          scaledWidth: metrics.rotatedWidth * clampedScale,
          scaledHeight: metrics.rotatedHeight * clampedScale,
          viewportWidth: viewport.width,
          viewportHeight: viewport.height,
          bottomToolbarInset: BOTTOM_TOOLBAR_INSET,
        })
      );
    },
    [
      activeScale,
      metrics.initialScale,
      metrics.maxScale,
      metrics.minScale,
      metrics.rotatedHeight,
      metrics.rotatedWidth,
      viewport.height,
      viewport.width,
    ]
  );

  const handleZoomStep = useCallback(
    (dir: 'in' | 'out') => {
      if (!naturalSize) return;
      const next = stepLightboxScale(
        activeScale,
        dir,
        metrics.minScale,
        metrics.maxScale
      );
      applyScaleCentered(next);
    },
    [activeScale, applyScaleCentered, metrics.maxScale, metrics.minScale, naturalSize]
  );

  const handleToggleActualOrFit = useCallback(() => {
    if (!naturalSize) return;
    if (isNearlySameScale(activeScale, 1, 0.04)) {
      resetToInitialView();
    } else {
      applyScaleCentered(1);
    }
  }, [activeScale, applyScaleCentered, naturalSize, resetToInitialView]);

  const handleDoubleClick = useCallback(
    (ev: React.MouseEvent<HTMLElement>) => {
      ev.stopPropagation();
      if (!naturalSize) return;
      const targetScale = computeDoubleClickZoomTarget(
        activeScale,
        metrics.initialScale,
        metrics.minScale,
        metrics.maxScale
      );
      if (isNearlySameScale(targetScale, metrics.initialScale, 0.02)) {
        resetToInitialView();
        return;
      }
      const rect = stageRef.current?.getBoundingClientRect();
      if (rect) {
        const ptrX = ev.clientX - (rect.left + rect.width / 2);
        const ptrY = ev.clientY - (rect.top + rect.height / 2);
        const nextOffset = computeZoomAroundPointer({
          prevScale: activeScale,
          nextScale: targetScale,
          offsetX: offset.x,
          offsetY: offset.y,
          pointerFromCenterX: ptrX,
          pointerFromCenterY: ptrY,
          rotatedWidth: metrics.rotatedWidth,
          rotatedHeight: metrics.rotatedHeight,
          viewportWidth: viewport.width,
          viewportHeight: viewport.height,
          bottomToolbarInset: BOTTOM_TOOLBAR_INSET,
        });
        setCustomScale(targetScale);
        setOffset(nextOffset);
      } else {
        applyScaleCentered(targetScale);
      }
    },
    [
      activeScale,
      applyScaleCentered,
      metrics.initialScale,
      metrics.maxScale,
      metrics.minScale,
      metrics.rotatedHeight,
      metrics.rotatedWidth,
      naturalSize,
      offset.x,
      offset.y,
      resetToInitialView,
      viewport.height,
      viewport.width,
    ]
  );

  const handleRotate = useCallback(() => {
    setRotation((prev) => normalizeLightboxRotation(prev + 90));
    setCustomScale(null);
    setOffset({ x: 0, y: 0 });
  }, []);

  // 鼠标滚轮 / 触控板捏合：以指针位置为中心平滑缩放
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !naturalSize || hasError) return;

    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      if (Math.abs(ev.deltaY) < 0.01) return;

      const intensity = ev.ctrlKey ? 0.01 : 0.0018;
      const zoomFactor = Math.exp(-ev.deltaY * intensity);
      const nextScale = clampLightboxScale(
        activeScale * zoomFactor,
        metrics.minScale,
        metrics.maxScale
      );
      if (Math.abs(nextScale - activeScale) < 0.0005) return;

      const rect = el.getBoundingClientRect();
      const ptrX = ev.clientX - (rect.left + rect.width / 2);
      const ptrY = ev.clientY - (rect.top + rect.height / 2);
      const nextOffset = computeZoomAroundPointer({
        prevScale: activeScale,
        nextScale,
        offsetX: offset.x,
        offsetY: offset.y,
        pointerFromCenterX: ptrX,
        pointerFromCenterY: ptrY,
        rotatedWidth: metrics.rotatedWidth,
        rotatedHeight: metrics.rotatedHeight,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        bottomToolbarInset: BOTTOM_TOOLBAR_INSET,
      });

      setCustomScale(nextScale);
      setOffset(nextOffset);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [
    activeScale,
    hasError,
    metrics.maxScale,
    metrics.minScale,
    metrics.rotatedHeight,
    metrics.rotatedWidth,
    naturalSize,
    offset.x,
    offset.y,
    viewport.height,
    viewport.width,
  ]);

  // 键盘快捷键（+/- 缩放、0 适应、1 原图 1:1、R 旋转 90°）
  useEffect(() => {
    if (!naturalSize || hasError) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const activeTag = (document.activeElement?.tagName || '').toUpperCase();
      if (
        activeTag === 'INPUT' ||
        activeTag === 'TEXTAREA' ||
        activeTag === 'SELECT'
      ) {
        return;
      }

      if (ev.key === '+' || ev.key === '=') {
        ev.preventDefault();
        handleZoomStep('in');
      } else if (ev.key === '-' || ev.key === '_') {
        ev.preventDefault();
        handleZoomStep('out');
      } else if (ev.key === '0') {
        ev.preventDefault();
        resetToInitialView();
      } else if (ev.key === '1') {
        ev.preventDefault();
        handleToggleActualOrFit();
      } else if (ev.key === 'r' || ev.key === 'R') {
        ev.preventDefault();
        handleRotate();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleRotate,
    handleToggleActualOrFit,
    handleZoomStep,
    hasError,
    naturalSize,
    resetToInitialView,
  ]);

  const handlePointerDown = (ev: React.PointerEvent<HTMLElement>) => {
    if (ev.button !== 0 || !canPan) return;
    ev.stopPropagation();
    ev.currentTarget.setPointerCapture?.(ev.pointerId);
    dragStateRef.current = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      originOffsetX: offset.x,
      originOffsetY: offset.y,
      moved: false,
    };
    setDragging(true);
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== ev.pointerId) return;
    const dx = ev.clientX - drag.startX;
    const dy = ev.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 4) {
      drag.moved = true;
    }
    const next = clampLightboxPanOffset({
      offsetX: drag.originOffsetX + dx,
      offsetY: drag.originOffsetY + dy,
      scaledWidth,
      scaledHeight,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      bottomToolbarInset: BOTTOM_TOOLBAR_INSET,
    });
    setOffset(next);
  };

  const finishPointerDrag = (ev: React.PointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== ev.pointerId) return;
    if (drag.moved) {
      suppressNextBackdropClickRef.current = true;
      window.setTimeout(() => {
        suppressNextBackdropClickRef.current = false;
      }, 60);
    }
    dragStateRef.current = null;
    setDragging(false);
    try {
      ev.currentTarget.releasePointerCapture?.(ev.pointerId);
    } catch {
      // ignore release failures on synthetic events
    }
  };

  const handleStageClick = (ev: React.MouseEvent<HTMLDivElement>) => {
    ev.stopPropagation();
    if (suppressNextBackdropClickRef.current) {
      suppressNextBackdropClickRef.current = false;
      return;
    }
    onBackdropClick();
  };

  const renderWidth = naturalSize
    ? Math.max(1, Math.round(naturalSize.naturalWidth * activeScale))
    : undefined;
  const renderHeight = naturalSize
    ? Math.max(1, Math.round(naturalSize.naturalHeight * activeScale))
    : undefined;
  const isAtInitial =
    customScale === null || isNearlySameScale(activeScale, metrics.initialScale, 0.03);
  const isAtActual = isNearlySameScale(activeScale, 1, 0.04);
  const canZoomIn = activeScale < metrics.maxScale - 0.01;
  const canZoomOut = activeScale > metrics.minScale + 0.01;

  return (
    <div
      ref={stageRef}
      onClick={handleStageClick}
      className="relative w-full h-full flex items-center justify-center overflow-hidden select-none"
    >
      {loading && !hasError && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <Loader2 className="w-6 h-6 text-white/70 animate-spin" />
        </div>
      )}

      {hasError ? (
        <div onClick={(e) => e.stopPropagation()}>
          {renderError ? (
            renderError()
          ) : (
            <div className="px-6 py-5 rounded-2xl bg-tg-panel/95 border border-white/12 text-center">
              <p className="text-xs text-white/75">
                {tr('该图片无法直接内联渲染', 'Unable to preview this image inline')}
              </p>
            </div>
          )}
        </div>
      ) : (
        <div
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={handleDoubleClick}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointerDrag}
          onPointerCancel={finishPointerDrag}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) rotate(${rotation}deg)`,
          }}
          className={`relative flex items-center justify-center shrink-0 will-change-transform ${
            dragging
              ? 'cursor-grabbing'
              : canPan
              ? 'cursor-grab'
              : isAtInitial
              ? 'cursor-zoom-in'
              : 'cursor-zoom-out'
          }`}
        >
          <img
            key={resetKey}
            ref={imgRef}
            src={src}
            alt={alt}
            draggable={false}
            onLoad={(e) => commitImageMeta(e.currentTarget)}
            onError={() => {
              setLoading(false);
              setHasError(true);
              onImageMetaRef.current?.(null);
              onError?.();
            }}
            style={
              renderWidth && renderHeight
                ? { width: `${renderWidth}px`, height: `${renderHeight}px` }
                : undefined
            }
            className={`${
              renderWidth && renderHeight
                ? 'max-w-none max-h-none'
                : 'max-w-[92vw] max-h-[82vh]'
            } shrink-0 rounded-lg shadow-2xl transition-opacity duration-150 ${
              loading ? 'opacity-0' : 'opacity-100'
            }`}
          />
        </div>
      )}

      {/* 底部极简悬浮缩放控制条（收件与发件灯箱共享） */}
      {!loading && !hasError && naturalSize && (
        <div
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          data-allhub-lightbox-controls="1"
          className="absolute bottom-3.5 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-0.5 px-1.5 py-1 rounded-full bg-black/68 border border-white/15 text-white shadow-xl backdrop-blur-md"
        >
          <button
            type="button"
            disabled={!canZoomOut}
            onClick={() => handleZoomStep('out')}
            title={tr('缩小 (-)', 'Zoom out (-)')}
            aria-label={tr('缩小', 'Zoom out')}
            className="w-7 h-7 rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/14 disabled:opacity-35 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={resetToInitialView}
            title={
              isAtInitial
                ? tr('当前为适应窗口比例 (0)', 'Fitted to view (0)')
                : tr('点击还原适应窗口 (0)', 'Reset to fit (0)')
            }
            aria-label={tr('还原适应窗口', 'Reset zoom to fit')}
            className="min-w-[50px] px-2 h-7 rounded-full text-[11px] font-medium tabular-nums text-white/90 hover:text-white hover:bg-white/14 transition-colors cursor-pointer"
          >
            {formatLightboxZoomPercent(activeScale)}
          </button>

          <button
            type="button"
            disabled={!canZoomIn}
            onClick={() => handleZoomStep('in')}
            title={tr('放大 (+)', 'Zoom in (+)')}
            aria-label={tr('放大', 'Zoom in')}
            className="w-7 h-7 rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/14 disabled:opacity-35 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>

          <span className="w-px h-3.5 bg-white/18 mx-1" aria-hidden="true" />

          <button
            type="button"
            onClick={handleToggleActualOrFit}
            title={
              isAtActual
                ? tr('适应窗口 (0)', 'Fit to screen (0)')
                : tr('原图 1:1 尺寸 (1)', 'Actual size 1:1 (1)')
            }
            aria-label={
              isAtActual
                ? tr('适应窗口', 'Fit to screen')
                : tr('原图 1:1 尺寸', 'Actual size 1:1')
            }
            className={`px-2 h-7 rounded-full inline-flex items-center gap-1 text-[11px] font-medium transition-colors cursor-pointer ${
              isAtActual
                ? 'bg-white/18 text-white'
                : 'text-white/85 hover:text-white hover:bg-white/14'
            }`}
          >
            {isAtActual ? (
              <>
                <Minimize2 className="w-3 h-3" />
                <span>{tr('适应', 'Fit')}</span>
              </>
            ) : (
              <>
                <Maximize2 className="w-3 h-3" />
                <span>1:1</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleRotate}
            title={tr('顺时针旋转 90° (R)', 'Rotate 90° clockwise (R)')}
            aria-label={tr('顺时针旋转 90°', 'Rotate 90° clockwise')}
            className="w-7 h-7 rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/14 transition-colors cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
