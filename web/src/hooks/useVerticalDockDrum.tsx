import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  PANE_TRANSITION_SETTLED_EVENT,
  PANE_TRANSITION_START_EVENT,
  getActivePaneTransitionSide,
  isPaneTransitioning,
} from '../utils/paneMotionCoordinator';
import {
  MINI_RAIL_DOCK_DRUM_PRESET,
  type AdaptiveDrumResult,
  composeMiniRailItemTransform,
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

/**
 * 仅拦截影响左栏几何宽度的开合/拖拽过渡，避免开关右栏详情面板时误重置左栏滚筒。
 */
function isLeftPaneTransitioning(): boolean {
  return isPaneTransitioning() && getActivePaneTransitionSide() !== 'right';
}

const FLAT_DRUM_RESULT: AdaptiveDrumResult = {
  isFlat: true,
  signedEdgeFactor: 0,
  scaleX: 1,
  scaleY: 1,
  pullYPx: 0,
  opacity: 1,
};

const dockItemCache = new WeakMap<HTMLElement, HTMLElement>();
function resolveDockItem(slot: HTMLElement): HTMLElement {
  let cached = dockItemCache.get(slot);
  if (!cached || !slot.contains(cached)) {
    cached = slot.querySelector<HTMLElement>('[data-dock-item="1"]') || slot;
    dockItemCache.set(slot, cached);
  }
  return cached;
}

const drumRelaxTimerMap = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

function cancelDrumRelax(el: HTMLElement): void {
  const prev = drumRelaxTimerMap.get(el);
  if (prev !== undefined) {
    clearTimeout(prev);
    drumRelaxTimerMap.delete(el);
  }
  if (el.dataset.drumRelax) {
    delete el.dataset.drumRelax;
  }
}

function resetDrumInlineStyle(el: HTMLElement, smooth: boolean): void {
  if (smooth) {
    const prev = drumRelaxTimerMap.get(el);
    if (prev !== undefined) {
      clearTimeout(prev);
    }
    el.dataset.drumRelax = '1';
    const timer = setTimeout(() => {
      drumRelaxTimerMap.delete(el);
      delete el.dataset.drumRelax;
    }, 210);
    drumRelaxTimerMap.set(el, timer);
  } else {
    cancelDrumRelax(el);
  }
  el.style.transform = '';
  el.style.opacity = '';
}

/**
 * 左栏展开态会话列表滚筒 Hook（安全空操作）：
 * 已移除视口边缘动态缩放与透明度压暗，保持签名兼容并确保零 DOM 改写、零合成层重建闪烁。
 */
export function useListDrumScroll(
  _scrollRef: React.RefObject<HTMLElement | null>,
  _depsKey: unknown,
  _enabled = true
): void {
  // 零 DOM 改写安全空操作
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
 * - 取消滚动边缘滚筒压暗缩放（drum 恒采用 FLAT_DRUM_RESULT，滚动期间保持 1:1 平直无缩放无变暗，仅保留停滚静置态指针悬停微距程序坞放大）
 * - 活跃节点 Set O(k) 定点复位：开合过渡期零 DOM 扫描、零 ResizeObserver 回流风暴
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
  const hasActiveWeightsRef = useRef<boolean>(false);
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const weightsMapRef = useRef<WeakMap<HTMLElement, number>>(new WeakMap());
  const activeDockItemsRef = useRef<Set<HTMLElement>>(new Set());
  const activeDockSlotsRef = useRef<Set<HTMLElement>>(new Set());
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

  const clearAllDockStyles = useCallback((smooth = false) => {
    hasActiveWeightsRef.current = false;
    weightsMapRef.current = new WeakMap();
    const activeSet = activeDockItemsRef.current;
    if (activeSet.size > 0) {
      activeSet.forEach((item) => {
        resetDrumInlineStyle(item, smooth);
        delete item.dataset.dockActive;
      });
      activeSet.clear();
    }
    const activeSlots = activeDockSlotsRef.current;
    if (activeSlots.size > 0) {
      activeSlots.forEach((slot) => {
        delete slot.dataset.dockSlotActive;
      });
      activeSlots.clear();
    }
  }, []);

  const stepPhysicsFrame = useCallback(() => {
    rafRef.current = 0;
    const shellEl = railShellRef.current;
    if (!shellEl) {
      clearAllDockStyles(false);
      hideTooltip();
      return;
    }

    const reduced = prefersReducedMotion();
    const transitioning = isLeftPaneTransitioning();
    if (!collapsed || reduced || transitioning || shellEl.clientHeight <= 0) {
      clearAllDockStyles(transitioning && !reduced);
      hideTooltip();
      return;
    }

    const pointerY = supportsFineHover() ? pointerClientYRef.current : null;
    const targetGain = isScrollingLatchRef.current ? 0 : 1;

    // 当无悬停指针（或滚动锁已将增益归零）且无残余活跃权重/DOM 样式时，直接同步增益并保持 1:1 平直，跳过全列表测量
    if (
      (pointerY === null || (isScrollingLatchRef.current && dockGainRef.current <= 0.004)) &&
      !hasActiveWeightsRef.current &&
      activeDockItemsRef.current.size === 0 &&
      activeDockSlotsRef.current.size === 0
    ) {
      dockGainRef.current = targetGain;
      hideTooltip();
      return;
    }

    const allSlots = shellEl.querySelectorAll<HTMLElement>('[data-dock-slot="1"]');
    if (allSlots.length === 0) {
      clearAllDockStyles(false);
      hideTooltip();
      return;
    }

    // 滚动期间平滑将程序坞总增益压至 0（保持 1:1 平直无缩放无变暗），停滚 140ms 后柔和回升至 1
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
    const scrollBoxRect = hasActiveScrollBox
      ? scrollEl!.getBoundingClientRect()
      : null;

    let peakSlot: HTMLElement | null = null;
    let peakWeight = 0;
    let peakCenterY = 0;
    let anyNonZeroWeight = false;

    const nextActiveItems = new Set<HTMLElement>();
    const nextActiveSlots = new Set<HTMLElement>();
    const writes: Array<{
      slot: HTMLElement;
      item: HTMLElement;
      transform: string;
      opacity: string;
    }> = [];

    for (let i = 0; i < allSlots.length; i++) {
      const slot = allSlots[i];
      const inMainScroll = Boolean(
        hasActiveScrollBox && scrollEl && scrollEl.contains(slot)
      );

      if (
        slot.closest(
          '[inert], [aria-hidden="true"], .classic-fold-grid[data-open="false"]'
        )
      ) {
        weightsMapRef.current.set(slot, 0);
        continue;
      }

      // 主滚动容器外只有窄轨顶部 OTP 槽位与底部工具槽位；在主滚动容器内一旦远低于视口下边界且远离指针影响半径即可提前跳过测量
      const rect = slot.getBoundingClientRect();
      if (
        inMainScroll &&
        scrollBoxRect &&
        rect.top > scrollBoxRect.bottom + 36 &&
        (pointerY === null ||
          rect.top - pointerY > MINI_RAIL_DOCK_DRUM_PRESET.dockRadiusPx + 24)
      ) {
        const prevW = weightsMapRef.current.get(slot) ?? 0;
        if (prevW <= 0.002) {
          continue;
        }
      }

      const hiddenOrCollapsed = rect.height < 4 || rect.width < 4;
      if (hiddenOrCollapsed) {
        weightsMapRef.current.set(slot, 0);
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
      if (nextW < 0.002) {
        nextW = 0;
      } else {
        anyNonZeroWeight = true;
      }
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
        continue;
      }

      const neighborPushY =
        pointerY !== null && effectiveGain > 0.002
          ? computeDockNeighborPushY(
              signedDeltaY,
              MINI_RAIL_DOCK_DRUM_PRESET.dockRadiusPx,
              MINI_RAIL_DOCK_DRUM_PRESET.maxNeighborPushYPx,
              effectiveGain
            )
          : 0;

      const drum = FLAT_DRUM_RESULT;

      const composed = composeMiniRailItemTransform({
        drum,
        dockWeight: nextW,
        neighborPushYPx: neighborPushY,
        preset: MINI_RAIL_DOCK_DRUM_PRESET,
      });

      if (!composed.isIdleFlat) {
        const item = resolveDockItem(slot);
        nextActiveItems.add(item);
        nextActiveSlots.add(slot);
        writes.push({
          slot,
          item,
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

    hasActiveWeightsRef.current = anyNonZeroWeight;

    const prevActive = activeDockItemsRef.current;
    prevActive.forEach((item) => {
      if (!nextActiveItems.has(item)) {
        resetDrumInlineStyle(item, false);
        delete item.dataset.dockActive;
      }
    });
    const prevActiveSlots = activeDockSlotsRef.current;
    prevActiveSlots.forEach((slot) => {
      if (!nextActiveSlots.has(slot)) {
        delete slot.dataset.dockSlotActive;
      }
    });

    // 纯写阶段：仅对微距程序坞悬停活跃槽位写合成层 transform + opacity（绝不改 DOM height/padding/zIndex）
    for (const w of writes) {
      cancelDrumRelax(w.item);
      w.slot.dataset.dockSlotActive = '1';
      w.item.style.transform = w.transform;
      w.item.style.opacity = w.opacity;
      w.item.dataset.dockActive = '1';
    }
    activeDockItemsRef.current = nextActiveItems;
    activeDockSlotsRef.current = nextActiveSlots;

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
    if (isLeftPaneTransitioning()) return;
    if (rafRef.current !== 0) return;
    rafRef.current = requestAnimationFrame(stepPhysicsFrame);
  }, [stepPhysicsFrame]);

  useLayoutEffect(() => {
    const smoothClear = isLeftPaneTransitioning() && !prefersReducedMotion();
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
      clearAllDockStyles(smoothClear);
      hideTooltip();
      return;
    }
    if (isLeftPaneTransitioning()) {
      clearAllDockStyles(smoothClear);
      hideTooltip();
      return;
    }
    stepPhysicsFrame();
  }, [clearAllDockStyles, collapsed, depsKey, hideTooltip, stepPhysicsFrame]);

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
      if (isLeftPaneTransitioning()) return;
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
      ro = new ResizeObserver(() => {
        if (isLeftPaneTransitioning()) return;
        wakePhysics();
      });
      ro.observe(scrollEl);
    }

    // 在 runDirectSidebarCollapseFlip 的 t=0ms 起手瞬间立即柔和展平活跃窄轨程序坞节点
    const onTransitionStart = () => {
      if (!isLeftPaneTransitioning()) return;
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      clearAllDockStyles(!prefersReducedMotion());
      hideTooltip();
    };
    const onSettled = () => wakePhysics();
    window.addEventListener(PANE_TRANSITION_START_EVENT, onTransitionStart);
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
    scrollEl.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener(PANE_TRANSITION_START_EVENT, onTransitionStart);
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
  }, [clearAllDockStyles, collapsed, effectiveScrollRef, hideTooltip, wakePhysics]);

  const handleDockMouseMove = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (!collapsed || isLeftPaneTransitioning()) return;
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
    if (!isLeftPaneTransitioning()) {
      wakePhysics();
    }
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
            data-privacy="identity"
            className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f2f2f7] truncate max-w-[206px]"
          />
          <span
            ref={tooltipBadgeRef}
            data-privacy="identity"
            style={{ display: 'none' }}
            className="shrink-0 px-1.5 py-[0.5px] rounded-full text-[10px] font-semibold tabular-nums bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/28 dark:text-[#8cc6ff]"
          />
        </div>
        <div
          ref={tooltipSubRef}
          data-privacy="content"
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
