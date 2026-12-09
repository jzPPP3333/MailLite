import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  PANE_TRANSITION_SETTLED_EVENT,
  isPaneTransitioning,
} from '../utils/paneMotionCoordinator';
import {
  EXPANDED_LIST_DRUM_PRESET,
  MINI_RAIL_DOCK_DRUM_PRESET,
  type AdaptiveDrumResult,
  composeMiniRailItemTransform,
  computeAdaptiveDrumTransform,
  computeDockBellWeight,
  computeDockNeighborPushY,
} from '../utils/verticalDockDrumPhysics';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function supportsFineHover(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

const FLAT_DRUM_RESULT: AdaptiveDrumResult = {
  isFlat: true,
  signedEdgeFactor: 0,
  scaleX: 1,
  scaleY: 1,
  pullYPx: 0,
  opacity: 1,
};

/**
 * 左栏展开态会话列表：仅顶底微距曲面滚筒景深（纯 2D scale3d 等效投影 · 零 Z 轴穿透闪屏）
 */
export function useListDrumScroll(
  scrollRef: React.RefObject<HTMLElement | null>,
  depsKey: unknown,
  enabled = true
): void {
  const rafRef = useRef<number>(0);

  const syncDrumFrame = useCallback(() => {
    rafRef.current = 0;
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;

    const anchors = scrollEl.querySelectorAll<HTMLElement>('[data-drum-anchor="1"]');
    if (anchors.length === 0) return;

    if (
      !enabled ||
      prefersReducedMotion() ||
      isPaneTransitioning() ||
      scrollEl.clientHeight <= 0
    ) {
      anchors.forEach((anchor) => {
        const target =
          anchor.querySelector<HTMLElement>('[data-drum-target="1"]') || anchor;
        if (target.dataset.drumActive === '1') {
          target.style.transform = '';
          target.style.opacity = '';
          delete target.dataset.drumActive;
        }
      });
      return;
    }

    const scrollTop = scrollEl.scrollTop;
    const scrollHeight = scrollEl.scrollHeight;
    const clientHeight = scrollEl.clientHeight;
    const boxRect = scrollEl.getBoundingClientRect();
    const vpTop = boxRect.top;
    const vpBottom = boxRect.bottom;
    const margin = 24;

    const writes: Array<{
      target: HTMLElement;
      transform: string;
      opacity: string;
      clear: boolean;
    }> = [];

    anchors.forEach((anchor) => {
      const target =
        anchor.querySelector<HTMLElement>('[data-drum-target="1"]') || anchor;
      const r = anchor.getBoundingClientRect();

      if (r.bottom < vpTop - margin || r.top > vpBottom + margin) {
        if (target.dataset.drumActive === '1') {
          writes.push({ target, transform: '', opacity: '', clear: true });
        }
        return;
      }

      const centerY = r.top + r.height * 0.5;
      const drum = computeAdaptiveDrumTransform({
        itemCenterY: centerY,
        viewportTop: vpTop,
        viewportBottom: vpBottom,
        scrollTop,
        scrollHeight,
        clientHeight,
        preset: EXPANDED_LIST_DRUM_PRESET,
      });

      if (drum.isFlat) {
        if (target.dataset.drumActive === '1') {
          writes.push({ target, transform: '', opacity: '', clear: true });
        }
      } else {
        writes.push({
          target,
          transform: `translate3d(0, ${drum.pullYPx.toFixed(
            2
          )}px, 0) scale3d(${drum.scaleX.toFixed(4)}, ${drum.scaleY.toFixed(
            4
          )}, 1)`,
          opacity: drum.opacity.toFixed(3),
          clear: false,
        });
      }
    });

    for (const w of writes) {
      if (w.clear) {
        w.target.style.transform = '';
        w.target.style.opacity = '';
        delete w.target.dataset.drumActive;
      } else {
        w.target.style.transform = w.transform;
        w.target.style.opacity = w.opacity;
        w.target.dataset.drumActive = '1';
      }
    }
  }, [enabled, scrollRef]);

  const scheduleDrumSync = useCallback(() => {
    if (rafRef.current !== 0) return;
    rafRef.current = requestAnimationFrame(syncDrumFrame);
  }, [syncDrumFrame]);

  useLayoutEffect(() => {
    syncDrumFrame();
  }, [depsKey, syncDrumFrame]);

  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl || !enabled) return;

    const onScroll = () => scheduleDrumSync();
    const onSettled = () => scheduleDrumSync();
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => scheduleDrumSync());
      ro.observe(scrollEl);
    }

    return () => {
      scrollEl.removeEventListener('scroll', onScroll);
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
      ro?.disconnect();
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [enabled, scheduleDrumSync, scrollRef]);
}

export interface UseMiniRailDockDrumOptions {
  collapsed: boolean;
  depsKey: unknown;
  externalScrollRef?: React.RefObject<HTMLElement | null>;
  onReachBottom?: () => void;
}

/**
 * 左栏收起态窄轨（无闪屏稳态版）：
 * - 零文档流高度修改（不改 height / padding，相邻推开全走纯 GPU translate3d，消除 scrollHeight 抖动闪屏）
 * - 纯 2D scale3d 正交滚筒投影（无 perspective / rotateX / 动态 zIndex，彻底消除合成层重建闪白/闪黑）
 * - 140ms 停滚稳态保持锁（滚动途中平稳冻结程序坞与气泡开关，杜绝触控板帧间速度锯齿引发的闪烁）
 */
export function useMiniRailDockDrum({
  collapsed,
  depsKey,
  externalScrollRef,
  onReachBottom,
}: UseMiniRailDockDrumOptions) {
  const railShellRef = useRef<HTMLElement | null>(null);
  const internalScrollRef = useRef<HTMLDivElement | null>(null);
  const effectiveScrollRef = externalScrollRef ?? internalScrollRef;

  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const tooltipTitleRef = useRef<HTMLSpanElement | null>(null);
  const tooltipBadgeRef = useRef<HTMLSpanElement | null>(null);
  const tooltipSubRef = useRef<HTMLDivElement | null>(null);

  const pointerClientYRef = useRef<number | null>(null);
  const dockGainRef = useRef<number>(1);
  const isScrollingLatchRef = useRef<boolean>(false);
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const weightsMapRef = useRef<WeakMap<HTMLElement, number>>(new WeakMap());
  const rafRef = useRef<number>(0);
  const activeTooltipSlotRef = useRef<HTMLElement | null>(null);
  const onReachBottomRef = useRef(onReachBottom);
  onReachBottomRef.current = onReachBottom;

  const hideTooltip = useCallback(() => {
    activeTooltipSlotRef.current = null;
    const tt = tooltipRef.current;
    if (tt && tt.dataset.visible === '1') {
      tt.dataset.visible = '0';
    }
  }, []);

  const clearAllDockStyles = useCallback((rootEl: HTMLElement | null) => {
    if (!rootEl) return;
    const slots = rootEl.querySelectorAll<HTMLElement>('[data-dock-slot="1"]');
    slots.forEach((slot) => {
      const item =
        slot.querySelector<HTMLElement>('[data-dock-item="1"]') || slot;
      if (item.dataset.dockActive === '1') {
        item.style.transform = '';
        item.style.opacity = '';
        delete item.dataset.dockActive;
      }
    });
  }, []);

  const stepPhysicsFrame = useCallback(() => {
    rafRef.current = 0;
    const shellEl = railShellRef.current;
    if (!shellEl) {
      hideTooltip();
      return;
    }

    const reduced = prefersReducedMotion();
    const transitioning = isPaneTransitioning();
    if (!collapsed || reduced || transitioning || shellEl.clientHeight <= 0) {
      clearAllDockStyles(shellEl);
      hideTooltip();
      return;
    }

    const allSlots = shellEl.querySelectorAll<HTMLElement>('[data-dock-slot="1"]');
    if (allSlots.length === 0) {
      hideTooltip();
      return;
    }

    // 滚动期间平滑将程序坞总增益压至 0（零闪烁纯滚筒），停滚 140ms 后柔和回升至 1
    const targetGain = isScrollingLatchRef.current ? 0 : 1;
    const prevGain = dockGainRef.current;
    const lerpRate = isScrollingLatchRef.current ? 0.36 : 0.2;
    let nextGain = prevGain + (targetGain - prevGain) * lerpRate;
    let anyAnimating = false;
    if (Math.abs(targetGain - nextGain) > 0.004) {
      anyAnimating = true;
    } else {
      nextGain = targetGain;
    }
    dockGainRef.current = nextGain;

    const shellRect = shellEl.getBoundingClientRect();
    const scrollEl = effectiveScrollRef.current;
    const hasActiveScrollBox = Boolean(scrollEl && scrollEl.clientHeight > 0);
    const scrollTop = hasActiveScrollBox ? scrollEl!.scrollTop : 0;
    const scrollHeight = hasActiveScrollBox ? scrollEl!.scrollHeight : 0;
    const clientHeight = hasActiveScrollBox ? scrollEl!.clientHeight : 0;
    const scrollBoxRect = hasActiveScrollBox
      ? scrollEl!.getBoundingClientRect()
      : null;

    const pointerY = supportsFineHover() ? pointerClientYRef.current : null;

    let peakSlot: HTMLElement | null = null;
    let peakWeight = 0;
    let peakCenterY = 0;

    const slotReads: Array<{
      slot: HTMLElement;
      item: HTMLElement;
      rect: DOMRect;
      inMainScroll: boolean;
      hiddenOrCollapsed: boolean;
    }> = [];

    allSlots.forEach((slot) => {
      const item =
        slot.querySelector<HTMLElement>('[data-dock-item="1"]') || slot;
      const rect = slot.getBoundingClientRect();
      const hiddenOrCollapsed =
        rect.height < 4 ||
        rect.width < 4 ||
        Boolean(slot.closest('[inert], [aria-hidden="true"]'));
      const inMainScroll = Boolean(
        hasActiveScrollBox && scrollEl && scrollEl.contains(slot)
      );
      slotReads.push({ slot, item, rect, inMainScroll, hiddenOrCollapsed });
    });

    const writes: Array<{
      item: HTMLElement;
      clearItem: boolean;
      transform: string;
      opacity: string;
    }> = [];

    for (const { slot, item, rect, inMainScroll, hiddenOrCollapsed } of slotReads) {
      if (hiddenOrCollapsed) {
        weightsMapRef.current.set(slot, 0);
        writes.push({
          item,
          clearItem: true,
          transform: '',
          opacity: '',
        });
        continue;
      }

      const centerY = rect.top + rect.height * 0.5;
      const signedDeltaY = pointerY !== null ? centerY - pointerY : 9999;
      const rawBell =
        pointerY !== null
          ? computeDockBellWeight(
              Math.abs(signedDeltaY),
              MINI_RAIL_DOCK_DRUM_PRESET.dockRadiusPx
            )
          : 0;
      const effectiveGain = inMainScroll ? nextGain : 1;
      const targetW = rawBell * effectiveGain;
      const prevW = weightsMapRef.current.get(slot) ?? 0;
      let nextW = prevW + (targetW - prevW) * 0.26;
      if (Math.abs(targetW - nextW) > 0.0025) {
        anyAnimating = true;
      } else {
        nextW = targetW;
      }
      if (nextW < 0.002) nextW = 0;
      weightsMapRef.current.set(slot, nextW);

      if (targetW > peakWeight) {
        const visibleInScroll =
          !inMainScroll ||
          !scrollBoxRect ||
          (centerY >= scrollBoxRect.top - 2 &&
            centerY <= scrollBoxRect.bottom + 2);
        if (visibleInScroll) {
          peakWeight = targetW;
          peakSlot = slot;
          peakCenterY = centerY;
        }
      }

      if (
        inMainScroll &&
        scrollBoxRect &&
        (rect.bottom < scrollBoxRect.top - 36 ||
          rect.top > scrollBoxRect.bottom + 36)
      ) {
        writes.push({
          item,
          clearItem: true,
          transform: '',
          opacity: '',
        });
        continue;
      }

      const neighborPushY =
        pointerY !== null
          ? computeDockNeighborPushY(
              signedDeltaY,
              MINI_RAIL_DOCK_DRUM_PRESET.dockRadiusPx,
              MINI_RAIL_DOCK_DRUM_PRESET.maxNeighborPushYPx,
              effectiveGain
            )
          : 0;

      const drum =
        inMainScroll && scrollBoxRect
          ? computeAdaptiveDrumTransform({
              itemCenterY: centerY,
              viewportTop: scrollBoxRect.top,
              viewportBottom: scrollBoxRect.bottom,
              scrollTop,
              scrollHeight,
              clientHeight,
              preset: MINI_RAIL_DOCK_DRUM_PRESET,
              dockFocusWeight: nextW,
            })
          : FLAT_DRUM_RESULT;

      const composed = composeMiniRailItemTransform({
        drum,
        dockWeight: nextW,
        neighborPushYPx: neighborPushY,
        preset: MINI_RAIL_DOCK_DRUM_PRESET,
      });

      if (composed.isIdleFlat) {
        writes.push({
          item,
          clearItem: true,
          transform: '',
          opacity: '',
        });
      } else {
        writes.push({
          item,
          clearItem: false,
          transform: `translate3d(${composed.translateXPx.toFixed(
            2
          )}px, ${composed.translateYPx.toFixed(
            2
          )}px, 0) scale3d(${composed.scaleX.toFixed(
            4
          )}, ${composed.scaleY.toFixed(4)}, 1)`,
          opacity: composed.opacity.toFixed(3),
        });
      }
    }

    // 纯写阶段：仅写合成层 transform + opacity（绝不改 DOM height/padding/zIndex）
    for (const w of writes) {
      if (w.clearItem) {
        if (w.item.dataset.dockActive === '1') {
          w.item.style.transform = '';
          w.item.style.opacity = '';
          delete w.item.dataset.dockActive;
        }
      } else {
        w.item.style.transform = w.transform;
        w.item.style.opacity = w.opacity;
        w.item.dataset.dockActive = '1';
      }
    }

    // 滚动稳态锁激活期间严格隐藏预览胶囊，彻底杜绝滚动途中胶囊高频闪现
    const tt = tooltipRef.current;
    if (
      tt &&
      !isScrollingLatchRef.current &&
      nextGain > 0.72 &&
      pointerY !== null &&
      peakSlot &&
      peakWeight > 0.38
    ) {
      const titleText = peakSlot.dataset.dockTitle || '';
      if (titleText) {
        if (activeTooltipSlotRef.current !== peakSlot) {
          activeTooltipSlotRef.current = peakSlot;
          const badgeText = peakSlot.dataset.dockBadge || '';
          const subText = peakSlot.dataset.dockSub || '';
          if (tooltipTitleRef.current) {
            tooltipTitleRef.current.textContent = titleText;
          }
          if (tooltipBadgeRef.current) {
            tooltipBadgeRef.current.textContent = badgeText;
            tooltipBadgeRef.current.style.display = badgeText
              ? 'inline-flex'
              : 'none';
          }
          if (tooltipSubRef.current) {
            tooltipSubRef.current.textContent = subText;
            tooltipSubRef.current.style.display = subText ? 'block' : 'none';
          }
        }
        const leftPx = Math.round(shellRect.right + 10);
        const clampedTop = Math.max(
          28,
          Math.min(window.innerHeight - 28, peakCenterY)
        );
        tt.style.transform = `translate3d(${leftPx}px, ${clampedTop.toFixed(
          1
        )}px, 0) translateY(-50%)`;
        tt.dataset.visible = '1';
      } else {
        hideTooltip();
      }
    } else {
      hideTooltip();
    }

    if (anyAnimating) {
      rafRef.current = requestAnimationFrame(stepPhysicsFrame);
    }
  }, [clearAllDockStyles, collapsed, effectiveScrollRef, hideTooltip]);

  const wakePhysics = useCallback(() => {
    if (rafRef.current !== 0) return;
    rafRef.current = requestAnimationFrame(stepPhysicsFrame);
  }, [stepPhysicsFrame]);

  useLayoutEffect(() => {
    if (!collapsed) {
      pointerClientYRef.current = null;
      isScrollingLatchRef.current = false;
      dockGainRef.current = 1;
      if (scrollIdleTimerRef.current) {
        clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      hideTooltip();
    }
    stepPhysicsFrame();
  }, [collapsed, depsKey, hideTooltip, stepPhysicsFrame]);

  useEffect(() => {
    return () => {
      if (scrollIdleTimerRef.current) {
        clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, []);

  useEffect(() => {
    if (!collapsed) return;
    const scrollEl = effectiveScrollRef.current;
    if (!scrollEl) return;

    const handleScroll = () => {
      isScrollingLatchRef.current = true;
      hideTooltip();
      if (scrollIdleTimerRef.current) {
        clearTimeout(scrollIdleTimerRef.current);
      }
      scrollIdleTimerRef.current = setTimeout(() => {
        scrollIdleTimerRef.current = null;
        isScrollingLatchRef.current = false;
        wakePhysics();
      }, 140);

      wakePhysics();

      if (
        onReachBottomRef.current &&
        scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight <= 140
      ) {
        onReachBottomRef.current();
      }
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => wakePhysics());
      ro.observe(scrollEl);
    }

    const onSettled = () => wakePhysics();
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
    scrollEl.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
      scrollEl.removeEventListener('scroll', handleScroll);
      ro?.disconnect();
      if (scrollIdleTimerRef.current) {
        clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [collapsed, effectiveScrollRef, hideTooltip, wakePhysics]);

  const handleDockMouseMove = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (!collapsed) return;
      pointerClientYRef.current = e.clientY;
      if (!isScrollingLatchRef.current) {
        wakePhysics();
      }
    },
    [collapsed, wakePhysics]
  );

  const handleDockMouseLeave = useCallback(() => {
    if (!collapsed) return;
    pointerClientYRef.current = null;
    hideTooltip();
    wakePhysics();
  }, [collapsed, hideTooltip, wakePhysics]);

  const dismissDockPreview = useCallback(() => {
    hideTooltip();
  }, [hideTooltip]);

  const renderDockTooltipPortal = () => {
    if (typeof document === 'undefined') return null;
    return createPortal(
      <div
        ref={tooltipRef}
        data-dock-preview-capsule="1"
        data-visible="0"
        aria-hidden="true"
        className="mh-mini-dock-capsule"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            ref={tooltipTitleRef}
            className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f2f2f7] truncate max-w-[206px]"
          />
          <span
            ref={tooltipBadgeRef}
            style={{ display: 'none' }}
            className="shrink-0 px-1.5 py-[0.5px] rounded-full text-[10px] font-semibold tabular-nums bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/28 dark:text-[#8cc6ff]"
          />
        </div>
        <div
          ref={tooltipSubRef}
          style={{ display: 'none' }}
          className="mt-0.5 text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] truncate max-w-[242px]"
        />
      </div>,
      document.body
    );
  };

  return {
    railShellRef,
    scrollRef: internalScrollRef,
    handleDockMouseMove,
    handleDockMouseLeave,
    dismissDockPreview,
    renderDockTooltipPortal,
  };
}
