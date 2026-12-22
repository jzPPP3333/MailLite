import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createAnimatable, createLayout, type AnimatableObject, type AutoLayout } from 'animejs';
import {
  ANIME_SPRINGS,
  canRunRichMotion,
  prefersReducedMotion,
  runDrawerEnterAnimation,
  runDrawerExitAnimation,
  runFloatingEnterAnimation,
  runFloatingExitAnimation,
  runModalEnterAnimation,
  runModalExitAnimation,
  runPopoverEnterAnimation,
  runPopoverExitAnimation,
  type CancellableMotionHandle,
} from '../utils/animeMotion';
import {
  PANE_TRANSITION_SETTLED_EVENT,
  isPaneResizing,
  isPaneTransitioning,
} from '../utils/paneMotionCoordinator';

/**
 * 1. 模态框双向弹簧生命周期 Hook：
 *    - open=true 时立即挂载并触发 WAAPI 合成器弹簧入场；
 *    - open=false 时保持挂载执行 150ms 不对称退场，落定后再卸载 DOM；
 *    - 关闭途中再次打开时自动中断退场并无缝折返。
 */
export function useModalPresence<
  TBackdrop extends HTMLElement = HTMLDivElement,
  TPanel extends HTMLElement = HTMLDivElement,
>(
  open: boolean,
  options?: {
    variant?: 'modal' | 'lightbox' | 'palette';
    exitDurationMs?: number;
  }
) {
  const variant = options?.variant ?? 'modal';
  const exitDurationMs = options?.exitDurationMs ?? (variant === 'palette' ? 115 : 150);

  const [mounted, setMounted] = useState<boolean>(open);
  const backdropRef = useRef<TBackdrop | null>(null);
  const panelRef = useRef<TPanel | null>(null);
  const handleRef = useRef<CancellableMotionHandle | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  if (open && !mounted) {
    setMounted(true);
  }

  useLayoutEffect(() => {
    if (!mounted) return;
    handleRef.current?.cancel();

    if (open) {
      wasOpenRef.current = true;
      if (backdropRef.current) {
        backdropRef.current.style.pointerEvents = '';
        backdropRef.current.setAttribute('data-mh-modal-open', '1');
        backdropRef.current.setAttribute('aria-modal', 'true');
      }
      if (panelRef.current) {
        panelRef.current.style.pointerEvents = '';
      }
      handleRef.current = runModalEnterAnimation({
        backdropEl: backdropRef.current,
        panelEl: panelRef.current,
        variant,
      });
    } else if (wasOpenRef.current) {
      if (backdropRef.current) {
        backdropRef.current.style.pointerEvents = 'none';
        backdropRef.current.removeAttribute('data-mh-modal-open');
        backdropRef.current.removeAttribute('aria-modal');
      }
      if (panelRef.current) {
        panelRef.current.style.pointerEvents = 'none';
      }
      handleRef.current = runModalExitAnimation({
        backdropEl: backdropRef.current,
        panelEl: panelRef.current,
        durationMs: exitDurationMs,
        onComplete: () => {
          wasOpenRef.current = false;
          setMounted(false);
        },
      });
    } else {
      setMounted(false);
    }

    return () => {
      handleRef.current?.cancel();
    };
  }, [open, mounted, variant, exitDurationMs]);

  return {
    mounted,
    isClosing: mounted && !open,
    backdropRef,
    panelRef,
  };
}

/**
 * 保留最新非空数据快照（用于以 nullable 对象如 `previewItem !== null` 控制开关的弹窗，
 * 确保在 150ms 退场动画期间弹窗内部内容不会因为外层 prop 置 null 而提前变成空白）。
 */
export function useRetainedValue<T>(value: T | null | undefined): T | null {
  const lastRef = useRef<T | null>(value ?? null);
  if (value !== null && value !== undefined) {
    lastRef.current = value;
  }
  return value ?? lastRef.current;
}

/**
 * 2. 移动端抽屉双向滑入滑出生命周期 Hook
 */
export function useDrawerPresence<
  TBackdrop extends HTMLElement = HTMLDivElement,
  TDrawer extends HTMLElement = HTMLElement,
>(open: boolean, side: 'left' | 'right' = 'left') {
  const [mounted, setMounted] = useState<boolean>(open);
  const backdropRef = useRef<TBackdrop | null>(null);
  const drawerRef = useRef<TDrawer | null>(null);
  const handleRef = useRef<CancellableMotionHandle | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  if (open && !mounted) {
    setMounted(true);
  }

  useLayoutEffect(() => {
    if (!mounted) return;
    handleRef.current?.cancel();

    if (open) {
      wasOpenRef.current = true;
      if (backdropRef.current) backdropRef.current.style.pointerEvents = '';
      if (drawerRef.current) drawerRef.current.style.pointerEvents = '';
      handleRef.current = runDrawerEnterAnimation({
        backdropEl: backdropRef.current,
        drawerEl: drawerRef.current,
        side,
      });
    } else if (wasOpenRef.current) {
      if (backdropRef.current) backdropRef.current.style.pointerEvents = 'none';
      if (drawerRef.current) drawerRef.current.style.pointerEvents = 'none';
      handleRef.current = runDrawerExitAnimation({
        backdropEl: backdropRef.current,
        drawerEl: drawerRef.current,
        side,
        onComplete: () => {
          wasOpenRef.current = false;
          setMounted(false);
        },
      });
    } else {
      setMounted(false);
    }

    return () => {
      handleRef.current?.cancel();
    };
  }, [open, mounted, side]);

  return {
    mounted,
    backdropRef,
    drawerRef,
  };
}

/**
 * 3. 原点感知下拉菜单 / Portal 浮层双向弹簧生命周期 Hook
 */
export function usePopoverPresence<TMenu extends HTMLElement = HTMLDivElement>(
  open: boolean,
  transformOrigin = 'top right'
) {
  const [mounted, setMounted] = useState<boolean>(open);
  const menuRef = useRef<TMenu | null>(null);
  const handleRef = useRef<CancellableMotionHandle | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  if (open && !mounted) {
    setMounted(true);
  }

  useLayoutEffect(() => {
    if (!mounted) return;
    handleRef.current?.cancel();

    if (open) {
      wasOpenRef.current = true;
      if (menuRef.current) menuRef.current.style.pointerEvents = '';
      handleRef.current = runPopoverEnterAnimation(menuRef.current, transformOrigin);
    } else if (wasOpenRef.current) {
      if (menuRef.current) menuRef.current.style.pointerEvents = 'none';
      handleRef.current = runPopoverExitAnimation(menuRef.current, () => {
        wasOpenRef.current = false;
        setMounted(false);
      });
    } else {
      setMounted(false);
    }

    return () => {
      handleRef.current?.cancel();
    };
  }, [open, mounted, transformOrigin]);

  return {
    mounted,
    menuRef,
  };
}

/**
 * 4. 通用悬浮胶囊 / Toast / 浮动圆球双向进退场包装组件
 */
export const AnimatedFloatingPresence: React.FC<{
  show: boolean;
  kind?: 'toast-bottom' | 'toast-top' | 'orb';
  className?: string;
  style?: React.CSSProperties;
  role?: React.AriaRole;
  ariaLive?: 'polite' | 'assertive' | 'off';
  children: React.ReactNode;
}> = ({
  show,
  kind = 'toast-bottom',
  className,
  style,
  role,
  ariaLive,
  children,
}) => {
  const [mounted, setMounted] = useState<boolean>(show);
  const retainedChildrenRef = useRef<React.ReactNode>(children);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<CancellableMotionHandle | null>(null);
  const wasShownRef = useRef<boolean>(false);

  if (show) {
    retainedChildrenRef.current = children;
    if (!mounted) {
      setMounted(true);
    }
  }

  useLayoutEffect(() => {
    if (!mounted) return;
    handleRef.current?.cancel();

    if (show) {
      wasShownRef.current = true;
      handleRef.current = runFloatingEnterAnimation(wrapRef.current, kind);
    } else if (wasShownRef.current) {
      handleRef.current = runFloatingExitAnimation(
        wrapRef.current,
        () => {
          wasShownRef.current = false;
          setMounted(false);
        },
        kind
      );
    } else {
      setMounted(false);
    }

    return () => {
      handleRef.current?.cancel();
    };
  }, [show, mounted, kind]);

  if (!mounted) return null;

  return (
    <div
      ref={wrapRef}
      role={role}
      aria-live={ariaLive}
      className={className}
      style={{
        ...style,
        pointerEvents: show ? style?.pointerEvents : 'none',
      }}
    >
      {show ? children : retainedChildrenRef.current}
    </div>
  );
};

interface SlidingPillGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SlidingPillSyncJob {
  read: () => SlidingPillGeometry | null;
  apply: (geometry: SlidingPillGeometry | null) => void;
}

// 同一帧内多个分段滑块（侧栏视图切换、智能信箱、邮箱列表等）会同时挂载/更新：
// 先集中完成全部几何读取，再统一写入样式，把 N 次强制同步布局合并为 1 次。
// 使用微任务而非 rAF：仍在浏览器绘制与新视图快照捕获之前落定，滑块首帧即可就位不闪跳。
const slidingPillSyncJobs = new Set<SlidingPillSyncJob>();
let slidingPillSyncScheduled = false;

function flushSlidingPillSyncJobs(): void {
  slidingPillSyncScheduled = false;
  const jobs = Array.from(slidingPillSyncJobs);
  slidingPillSyncJobs.clear();
  const measured = jobs.map((job) => {
    try {
      return { job, geometry: job.read() };
    } catch {
      return { job, geometry: null };
    }
  });
  for (const { job, geometry } of measured) {
    try {
      job.apply(geometry);
    } catch {
      // 节点在调度与落定之间被卸载时安全忽略
    }
  }
}

function scheduleSlidingPillSync(job: SlidingPillSyncJob): void {
  slidingPillSyncJobs.add(job);
  if (slidingPillSyncScheduled) return;
  slidingPillSyncScheduled = true;
  queueMicrotask(flushSlidingPillSyncJobs);
}

/**
 * 5. Anime.js `createAnimatable` 连续重定目标分段胶囊滑块（Sliding Pill Indicator）：
 *    - 容器挂载 `containerRef`，内部放 `<span ref={pillRef} aria-hidden="true" className="anime-sliding-pill ..." />`，
 *      各按钮标记 `data-pill-key="xxx"`；
 *    - 首次挂载时 0ms 原地贴合无乱飞；后续切换选项或语言字宽改变时，
 *      通过 `createAnimatable` 在当前实时运动位置无缝叠加物理弹簧滑向新目标！
 */
export function useAnimeSlidingPill<TContainer extends HTMLElement = HTMLDivElement>(
  activeKey: string | number | null | undefined,
  extraDep?: unknown
) {
  const containerElRef = useRef<TContainer | null>(null);
  const pillElRef = useRef<HTMLSpanElement | null>(null);
  const boundPillElRef = useRef<HTMLSpanElement | null>(null);
  const roRef = useRef<ResizeObserver | null>(null);
  const animatableRef = useRef<AnimatableObject | null>(null);
  const initializedRef = useRef<boolean>(false);
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;

  const applyGeometry = useCallback(
    (
      pill: HTMLSpanElement | null,
      geometry: SlidingPillGeometry | null,
      immediate: boolean
    ) => {
      if (!pill || pillElRef.current !== pill) return;

      // 若弹窗或条件分支重新挂载产生了新的 DOM 节点，立即释放旧 Animatable 并重新绑定新节点
      if (boundPillElRef.current !== pill) {
        animatableRef.current?.revert();
        animatableRef.current = null;
        initializedRef.current = false;
        boundPillElRef.current = pill;
      }

      const key = activeKeyRef.current;
      if (key === null || key === undefined || key === '') {
        pill.style.opacity = '0';
        initializedRef.current = false;
        return;
      }

      if (!geometry) {
        pill.style.opacity = '0';
        return;
      }

      const { x, y, width: w, height: h } = geometry;
      const shouldSnap =
        immediate ||
        !initializedRef.current ||
        prefersReducedMotion() ||
        isPaneTransitioning() ||
        isPaneResizing();

      if (!animatableRef.current && canRunRichMotion()) {
        const springEase = ANIME_SPRINGS.pillSlide();
        animatableRef.current = createAnimatable(pill, {
          x: { duration: 265, ease: springEase, unit: 'px' },
          y: { duration: 265, ease: springEase, unit: 'px' },
          width: { duration: 240, ease: 'outQuart', unit: 'px' },
          height: { duration: 240, ease: 'outQuart', unit: 'px' },
        });
      }

      if (shouldSnap || !animatableRef.current) {
        if (animatableRef.current) {
          animatableRef.current.x(x, 0);
          animatableRef.current.y(y, 0);
          animatableRef.current.width(w, 0);
          animatableRef.current.height(h, 0);
        } else {
          pill.style.transform = `translate3d(${x}px, ${y}px, 0)`;
          pill.style.width = `${w}px`;
          pill.style.height = `${h}px`;
        }
        pill.style.opacity = '1';
        initializedRef.current = true;
        return;
      }

      animatableRef.current.x(x);
      animatableRef.current.y(y);
      animatableRef.current.width(w);
      animatableRef.current.height(h);
      pill.style.opacity = '1';
    },
    []
  );

  const measureGeometry = useCallback(
    (container: HTMLElement): SlidingPillGeometry | null => {
      const key = activeKeyRef.current;
      if (key === null || key === undefined || key === '') return null;
      const escapedKey = String(key).replace(/"/g, '\\"');
      const target = container.querySelector<HTMLElement>(
        `[data-pill-key="${escapedKey}"]`
      );
      if (!target) return null;
      const width = target.offsetWidth;
      const height = target.offsetHeight;
      if (width <= 0 || height <= 0) return null;
      return { x: target.offsetLeft, y: target.offsetTop, width, height };
    },
    []
  );

  const syncPosition = useCallback(
    (immediate: boolean) => {
      const container = containerElRef.current;
      const pill = pillElRef.current;
      if (!container || !pill) return;
      applyGeometry(pill, measureGeometry(container), immediate);
    },
    [applyGeometry, measureGeometry]
  );

  const syncPositionRef = useRef(syncPosition);
  syncPositionRef.current = syncPosition;

  const jobRef = useRef<SlidingPillSyncJob>({
    read: () => null,
    apply: () => undefined,
  });

  const scheduleSync = useCallback(
    (immediate: boolean) => {
      if (!containerElRef.current || !pillElRef.current) return;
      jobRef.current.read = () => {
        const liveContainer = containerElRef.current;
        if (!liveContainer) return null;
        return measureGeometry(liveContainer);
      };
      jobRef.current.apply = (geometry) => {
        applyGeometry(pillElRef.current, geometry, immediate);
      };
      scheduleSlidingPillSync(jobRef.current);
    },
    [applyGeometry, measureGeometry]
  );

  const scheduleSyncRef = useRef(scheduleSync);
  scheduleSyncRef.current = scheduleSync;

  const mountedOnceRef = useRef(false);

  const containerRef = useCallback((node: TContainer | null) => {
    if (containerElRef.current === node) return;
    roRef.current?.disconnect();
    roRef.current = null;
    containerElRef.current = node;
    if (node) {
      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => {
          if (isPaneTransitioning() || isPaneResizing()) return;
          scheduleSyncRef.current(true);
        });
        ro.observe(node);
        roRef.current = ro;
      } else {
        // 无 ResizeObserver 的旧引擎：退回下一帧定位
        window.requestAnimationFrame(() => scheduleSyncRef.current(true));
      }
    }
  }, []);

  const pillRef = useCallback((node: HTMLSpanElement | null) => {
    if (pillElRef.current === node) return;
    if (!node) {
      animatableRef.current?.revert();
      animatableRef.current = null;
      boundPillElRef.current = null;
      initializedRef.current = false;
    }
    pillElRef.current = node;
    // 首次挂载交由 ResizeObserver 首轮回调（浏览器完成布局后触发）定位；
    // 仅后续条件分支重挂载滑块节点时才主动调度。
    if (node && containerElRef.current && mountedOnceRef.current) {
      scheduleSyncRef.current(true);
    }
  }, []);

  useLayoutEffect(() => {
    if (!mountedOnceRef.current) {
      mountedOnceRef.current = true;
      // 首次挂载：不在 commit 阶段读取几何（会对整棵新挂载页面触发强制同步布局）。
      // ResizeObserver 会在浏览器完成布局后自动回调一次，此时读取几何不再产生额外回流。
      return;
    }
    // 已挂载后的选项切换/依赖变化：保持同步更新，让弹簧动画立即起步不拖拍。
    if (!initializedRef.current) {
      scheduleSyncRef.current(true);
      return;
    }
    syncPosition(false);
  }, [activeKey, extraDep, syncPosition]);

  useEffect(() => {
    const job = jobRef.current;
    const onPaneSettled = () => {
      syncPositionRef.current(true);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
      }
      slidingPillSyncJobs.delete(job);
      roRef.current?.disconnect();
      roRef.current = null;
      animatableRef.current?.revert();
      animatableRef.current = null;
      boundPillElRef.current = null;
      initializedRef.current = false;
    };
  }, []);

  return {
    containerRef,
    pillRef,
    refreshPill: () => syncPosition(true),
  };
}

/**
 * 6. Anime.js `createLayout` 自动 FLIP 布局过渡 Hook（用于附件胶囊条增删、标签组重排等）
 */
export function useAnimeAutoLayout<TRoot extends HTMLElement = HTMLDivElement>(
  layoutTriggerKey: string | number,
  options?: {
    childrenSelector?: string;
    durationMs?: number;
  }
) {
  const rootElRef = useRef<TRoot | null>(null);
  const layoutRef = useRef<AutoLayout | null>(null);
  const prevKeyRef = useRef<string | number>(layoutTriggerKey);
  const justMountedRef = useRef<boolean>(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const initLayoutInstance = useCallback((node: TRoot | null) => {
    layoutRef.current?.revert();
    layoutRef.current = null;
    if (!node || !canRunRichMotion()) return;
    try {
      const inst = createLayout(node, {
        children: optionsRef.current?.childrenSelector,
        duration: optionsRef.current?.durationMs ?? 240,
        ease: 'outQuart',
      });
      inst.record();
      layoutRef.current = inst;
    } catch {
      layoutRef.current = null;
    }
  }, []);

  const rootRef = useCallback(
    (node: TRoot | null) => {
      if (rootElRef.current === node) return;
      rootElRef.current = node;
      if (!node) {
        justMountedRef.current = false;
        layoutRef.current?.revert();
        layoutRef.current = null;
        return;
      }
      justMountedRef.current = true;
      initLayoutInstance(node);
    },
    [initLayoutInstance]
  );

  useEffect(() => {
    if (rootElRef.current) {
      initLayoutInstance(rootElRef.current);
    }
  }, [options?.childrenSelector, options?.durationMs, initLayoutInstance]);

  useEffect(() => {
    return () => {
      layoutRef.current?.revert();
      layoutRef.current = null;
      rootElRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (justMountedRef.current) {
      justMountedRef.current = false;
      prevKeyRef.current = layoutTriggerKey;
      return;
    }
    if (prevKeyRef.current === layoutTriggerKey) return;
    prevKeyRef.current = layoutTriggerKey;
    const layout = layoutRef.current;
    if (!layout || !canRunRichMotion() || isPaneTransitioning() || isPaneResizing()) {
      layout?.record();
      return;
    }
    try {
      layout.animate({
        duration: options?.durationMs ?? 230,
        ease: 'outQuart',
        onComplete: () => {
          try {
            layout.record();
          } catch {
            // ignore
          }
        },
      });
    } catch {
      // 安全降级，防止极端卸载竞态影响业务渲染
    }
  }, [layoutTriggerKey, options?.durationMs]);

  const recordBeforeChange = useCallback(() => {
    if (!layoutRef.current || !canRunRichMotion()) return;
    try {
      layoutRef.current.record();
    } catch {
      // ignore
    }
  }, []);

  return {
    rootRef,
    recordBeforeChange,
  };
}
