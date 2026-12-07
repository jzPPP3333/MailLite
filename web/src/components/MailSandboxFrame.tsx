import React, { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

export interface MailSandboxFrameProps {
  frameKey: string;
  src: string;
  title: string;
  dark: boolean;
  lightSurfaceClassName?: string;
  darkSurfaceClassName?: string;
}

interface FrameSlot {
  key: string;
  src: string;
  title: string;
  dark: boolean;
  ready: boolean;
}

/**
 * 双缓冲隔离沙箱邮件 iframe：
 * - 切信时保留顶层 (z-10) 已就绪旧帧作为 100% 不透明实体遮挡，新帧在底层 (z-0, opacity-100) 全速完成布局与 GPU 光栅化（避免 opacity:0 光栅化剔除），
 *   待 onLoad + 合成帧提交后原子移除旧帧，实现像素级零闪白无缝切换。
 * - 首次打开无旧帧保底时，新帧以 opacity-0 隐藏 about:blank 期，仅显露外层同色画布底色。
 */
export const MailSandboxFrame: React.FC<MailSandboxFrameProps> = ({
  frameKey,
  src,
  title,
  dark,
  lightSurfaceClassName = 'bg-white border-slate-200 dark:border-slate-700 shadow-2xs',
  darkSurfaceClassName = 'bg-slate-900 border-slate-800 shadow-2xs',
}) => {
  const [trackedKey, setTrackedKey] = useState(frameKey);
  const [slots, setSlots] = useState<FrameSlot[]>(() => [
    { key: frameKey, src, title, dark, ready: false },
  ]);

  if (frameKey !== trackedKey) {
    setTrackedKey(frameKey);
    setSlots((prev) => {
      const lastReady = [...prev].reverse().find((s) => s.ready);
      if (lastReady && lastReady.key === frameKey) {
        return [lastReady];
      }
      const nextSlot: FrameSlot = {
        key: frameKey,
        src,
        title,
        dark,
        ready: false,
      };
      return lastReady ? [lastReady, nextSlot] : [nextSlot];
    });
  }

  const commitSlotReady = useCallback((readyKey: string) => {
    setSlots((prev) => {
      const idx = prev.findIndex((s) => s.key === readyKey);
      if (idx === -1) return prev;
      if (prev[idx].ready && prev.length === 1) return prev;

      const updated = prev.map((s) =>
        s.key === readyKey ? { ...s, ready: true } : s
      );
      if (idx === updated.length - 1) {
        return [updated[idx]];
      }
      return [updated[idx], updated[updated.length - 1]];
    });
  }, []);

  const latestSlot = slots[slots.length - 1];
  const pendingKey = latestSlot && !latestSlot.ready ? latestSlot.key : null;
  const hasReadyBackdrop = slots.some((s) => s.ready);
  const [showSlowIndicator, setShowSlowIndicator] = useState(false);

  useEffect(() => {
    if (!pendingKey) {
      setShowSlowIndicator(false);
      return;
    }
    const indicatorTimer = window.setTimeout(() => {
      setShowSlowIndicator(true);
    }, 150);
    // 若邮件内包含极慢外部死链图片长期阻塞 window.onload，1200ms 兜底晋升避免永久挂起
    const fallbackPromoteTimer = window.setTimeout(() => {
      commitSlotReady(pendingKey);
    }, 1200);
    return () => {
      window.clearTimeout(indicatorTimer);
      window.clearTimeout(fallbackPromoteTimer);
    };
  }, [pendingKey, commitSlotReady]);

  const visibleSlot = slots.find((s) => s.ready) || latestSlot;
  const surfaceDark = visibleSlot ? visibleSlot.dark : dark;

  return (
    <div
      className={`relative w-full flex-1 min-h-0 rounded-xl border overflow-hidden desktop-no-drag ${
        surfaceDark ? darkSurfaceClassName : lightSurfaceClassName
      }`}
    >
      {slots.map((slot) => {
        const isVisibleForeground = slot.ready;
        // 注意：后台预渲染帧通过 z-0 置于 z-10 已就绪旧帧下方自然遮挡，避免对 iframe 施加 pointer-events:none
        // 导致 macOS WebKit (Safari / WKWebView) 子帧在 onLoad 合成期被排除出异步滚轮命中区 (EventRegion) 而无法滚轮上下滑动
        const stateCls = isVisibleForeground
          ? 'opacity-100 z-10 pointer-events-auto'
          : hasReadyBackdrop
          ? 'opacity-100 z-0'
          : 'opacity-0 z-0';

        return (
          <iframe
            key={slot.key}
            title={slot.title}
            src={slot.src}
            onLoad={() => {
              window.requestAnimationFrame(() => {
                window.requestAnimationFrame(() => {
                  commitSlotReady(slot.key);
                });
              });
            }}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            style={{
              colorScheme: slot.dark ? 'dark' : 'light',
              backgroundColor: slot.dark ? '#0f172a' : '#ffffff',
            }}
            className={`absolute inset-0 w-full h-full border-0 ${stateCls}`}
          />
        );
      })}
      {showSlowIndicator && pendingKey && (
        <div className="pointer-events-none absolute top-2.5 right-2.5 z-20 inline-flex items-center justify-center w-6 h-6 rounded-full bg-slate-900/55 text-white backdrop-blur-xs">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        </div>
      )}
    </div>
  );
};
