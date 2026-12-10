import { useEffect, useState } from 'react';
import { detectMacDesktopWindowed } from '../utils/paneResizeState';

export interface ViewportResizeBudget {
  viewportWidth: number;
  isMacWindowed: boolean;
}

/**
 * 订阅桌面视口宽度与 macOS 窗口/全屏类名变化：
 * 用于动态计算左右分栏在当前窗口尺寸下的最大安全拉伸上限，
 * 既保护中间阅读区/对话流不被挤爆，又不覆盖用户在 localStorage 保存的大屏偏好宽度。
 */
export function useViewportResizeBudget(): ViewportResizeBudget {
  const [state, setState] = useState<ViewportResizeBudget>(() => ({
    viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1440,
    isMacWindowed: detectMacDesktopWindowed(),
  }));

  useEffect(() => {
    if (typeof window === 'undefined') return;

    let rafId: number | null = null;
    const sync = () => {
      rafId = null;
      const nextWidth = window.innerWidth;
      const nextMacWindowed = detectMacDesktopWindowed();
      setState((prev) =>
        prev.viewportWidth === nextWidth &&
        prev.isMacWindowed === nextMacWindowed
          ? prev
          : { viewportWidth: nextWidth, isMacWindowed: nextMacWindowed }
      );
    };

    const scheduleSync = () => {
      if (rafId !== null) return;
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(sync);
      } else {
        sync();
      }
    };

    window.addEventListener('resize', scheduleSync, { passive: true });

    let classObserver: MutationObserver | null = null;
    if (
      typeof MutationObserver !== 'undefined' &&
      typeof document !== 'undefined' &&
      document.documentElement
    ) {
      classObserver = new MutationObserver(scheduleSync);
      classObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }

    return () => {
      window.removeEventListener('resize', scheduleSync);
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      classObserver?.disconnect();
    };
  }, []);

  return state;
}
