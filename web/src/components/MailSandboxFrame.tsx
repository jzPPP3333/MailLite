import React, { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  commitSandboxSlotReady,
  computeSandboxSlotVisibility,
  resolveFrameIdentity,
  transitionSandboxSlots,
  type SandboxFrameSlot,
} from '../utils/mailSwitchState';

export interface MailSandboxFrameProps {
  frameKey: string;
  contentIdentity?: string;
  src: string;
  title: string;
  dark: boolean;
  lightSurfaceClassName?: string;
  darkSurfaceClassName?: string;
}

/**
 * 隔离沙箱邮件 iframe（支持跨邮件瞬切零残留 + 同邮件换肤/换译文双缓冲零闪烁）：
 * - 跨邮件切换（contentIdentity 改变）：立即卸载上一封邮件旧帧并以同色底画布直接激活新帧 (opacity-100)，
 *   本地 HTML 返回（数毫秒）即刻呈现正文排版并可滚轮阅读，不被慢速外链图片的 window.onload 阻塞。
 * - 同一封邮件内切换参数（译文/双语/日夜主题/外链图片）：保留顶层已就绪旧帧遮挡，底层新帧就绪后原子替换。
 */
export const MailSandboxFrame: React.FC<MailSandboxFrameProps> = ({
  frameKey,
  contentIdentity,
  src,
  title,
  dark,
  lightSurfaceClassName = 'bg-white border-slate-200 dark:border-white/[0.10] shadow-2xs',
  darkSurfaceClassName = 'bg-tg-canvas border-tg-border shadow-2xs',
}) => {
  const identity = resolveFrameIdentity(frameKey, contentIdentity);
  const [trackedKey, setTrackedKey] = useState(frameKey);
  const [slots, setSlots] = useState<SandboxFrameSlot[]>(() => [
    { key: frameKey, identity, src, title, dark, ready: false },
  ]);

  if (frameKey !== trackedKey) {
    setTrackedKey(frameKey);
    setSlots((prev) =>
      transitionSandboxSlots(prev, {
        key: frameKey,
        identity,
        src,
        title,
        dark,
      })
    );
  }

  const commitSlotReady = useCallback((readyKey: string) => {
    setSlots((prev) => commitSandboxSlotReady(prev, readyKey));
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
    // 仅在存在同邮件双缓冲遮罩且等待超 180ms 时提示右上角微加载标；跨邮件切换已直接显影正文无需遮挡等待
    const indicatorTimer = hasReadyBackdrop
      ? window.setTimeout(() => {
          setShowSlowIndicator(true);
        }, 180)
      : null;
    // 若同邮件新帧内含极慢外部死链图片长期阻塞 window.onload，650ms 兜底晋升避免长期挂起
    const fallbackPromoteTimer = window.setTimeout(() => {
      commitSlotReady(pendingKey);
    }, 650);
    return () => {
      if (indicatorTimer !== null) {
        window.clearTimeout(indicatorTimer);
      }
      window.clearTimeout(fallbackPromoteTimer);
    };
  }, [pendingKey, hasReadyBackdrop, commitSlotReady]);

  const visibleSlot = slots.find((s) => s.ready) || latestSlot;
  const surfaceDark = visibleSlot ? visibleSlot.dark : dark;

  return (
    <div
      className={`relative w-full flex-1 min-h-0 rounded-xl border overflow-hidden desktop-no-drag ${
        surfaceDark ? darkSurfaceClassName : lightSurfaceClassName
      }`}
    >
      {slots.map((slot) => {
        const visibility = computeSandboxSlotVisibility(slot, hasReadyBackdrop);
        // 注意：后台预渲染帧通过 z-0 置于 z-10 已就绪旧帧下方自然遮挡，避免对 iframe 施加 pointer-events:none
        // 导致 macOS WebKit (Safari / WKWebView) 子帧在 onLoad 合成期被排除出异步滚轮命中区 (EventRegion) 而无法滚轮上下滑动
        const stateCls =
          visibility === 'preload_under_backdrop'
            ? 'opacity-100 z-0'
            : 'opacity-100 z-10 pointer-events-auto';

        return (
          <iframe
            key={slot.key}
            title={slot.title}
            src={slot.src}
            data-privacy="media"
            onLoad={() => {
              window.requestAnimationFrame(() => {
                commitSlotReady(slot.key);
              });
            }}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            style={{
              colorScheme: slot.dark ? 'dark' : 'light',
              backgroundColor: slot.dark ? '#1e1e20' : '#ffffff',
            }}
            className={`absolute inset-0 w-full h-full border-0 ${stateCls}`}
          />
        );
      })}
      {showSlowIndicator && pendingKey && hasReadyBackdrop && (
        <div className="pointer-events-none absolute top-2.5 right-2.5 z-20 inline-flex items-center justify-center w-6 h-6 rounded-full bg-black/55 text-white backdrop-blur-xs">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        </div>
      )}
    </div>
  );
};
