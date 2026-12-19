import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  createScope,
  createTimeline,
  spring,
  stagger,
  svg,
  waapi,
  type Scope,
  type WAAPIAnimation,
} from 'animejs';
import { useI18n } from '../i18n';
import { canRunBrowserAnimation, prefersReducedMotion } from '../utils/animeMotion';
import { isBootDataReady, onBootDataReady } from '../utils/workbenchWarmCache';

export interface BootSplashStageProps {
  initialIsTG: boolean;
  onFinished?: () => void;
}

const MIN_SHOW_MS = 380;
const MAX_WAIT_MS = 1100;

/**
 * MailLite 几何光翼旗舰开机舞台（Anime.js 5.1 驱动）：
 * - 基于官方品牌徽标的立体双柱与交叉信封光翼基因，使用 `svg.createDrawable` 流光描边、
 *   `createTimeline` 多轨重叠编排与 `stagger` 微焦距字标凝结，赋予软件冷启动精密的桌面仪器仪式感；
 * - 与后台真实首屏数据信号（`onBootDataReady`）握手：背后邮件/会话列表真实就绪后再以 310ms 破幕消散，
 *   彻底缓冲并消除冷启动白屏与首屏空列表跳变；
 * - 支持点击或按任意键加速揭幕，并完整兼容 `prefers-reduced-motion` 无障碍模式。
 */
export const BootSplashStage: React.FC<BootSplashStageProps> = ({
  initialIsTG,
  onFinished,
}) => {
  const { tr } = useI18n();
  const uid = useId().replace(/:/g, '');
  const [mounted, setMounted] = useState(true);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const centerActorRef = useRef<HTMLDivElement | null>(null);
  const progressFillRef = useRef<HTMLDivElement | null>(null);
  const barAnimRef = useRef<WAAPIAnimation | null>(null);
  const scopeRef = useRef<Scope | null>(null);

  const mountedAtRef = useRef<number>(
    typeof performance !== 'undefined' ? performance.now() : Date.now()
  );
  const dataReadyRef = useRef<boolean>(isBootDataReady());
  const exitingRef = useRef<boolean>(false);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runUnveilExit = useCallback(() => {
    if (rootRef.current) {
      rootRef.current.style.pointerEvents = 'none';
    }
    if (exitingRef.current) return;
    exitingRef.current = true;
    document.documentElement.removeAttribute('data-mh-booting');

    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    if (maxFallbackTimerRef.current) {
      clearTimeout(maxFallbackTimerRef.current);
      maxFallbackTimerRef.current = null;
    }

    const rootEl = rootRef.current;
    const actorEl = centerActorRef.current;
    const barEl = progressFillRef.current;

    if (barAnimRef.current) {
      try {
        barAnimRef.current.cancel();
      } catch {
        // ignore
      }
      barAnimRef.current = null;
    }

    if (!rootEl || !canRunBrowserAnimation()) {
      setMounted(false);
      onFinished?.();
      return;
    }

    if (barEl && !prefersReducedMotion()) {
      barAnimRef.current = waapi.animate(barEl, {
        transform: 'scaleX(1)',
        duration: 120,
        ease: 'outQuad',
      });
    }

    const exitDuration = prefersReducedMotion() ? 140 : 310;
    let settled = false;
    const finishOnce = () => {
      if (settled) return;
      settled = true;
      setMounted(false);
      onFinished?.();
    };
    const safetyTimer = window.setTimeout(finishOnce, exitDuration + 50);

    if (actorEl && !prefersReducedMotion()) {
      waapi.animate(actorEl, {
        opacity: [1, 0],
        transform: [
          'translate3d(0, 0px, 0) scale(1)',
          'translate3d(0, -10px, 0) scale(1.06)',
        ],
        duration: 260,
        ease: 'cubic-bezier(0.32, 0, 0.67, 0)',
      });
    }

    waapi.animate(rootEl, {
      opacity: [1, 0],
      duration: exitDuration,
      ease: 'cubic-bezier(0.22, 1, 0.36, 1)',
      onComplete: () => {
        window.clearTimeout(safetyTimer);
        finishOnce();
      },
    });
  }, [onFinished]);

  const scheduleUnveilWhenReady = useCallback(() => {
    if (exitingRef.current) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsed = now - mountedAtRef.current;
    const minBudget = prefersReducedMotion() ? 160 : MIN_SHOW_MS;
    const waitMs = Math.max(0, minBudget - elapsed);

    if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = setTimeout(() => {
      runUnveilExit();
    }, waitMs);
  }, [runUnveilExit]);

  // 订阅首屏数据就绪与最大超时兜底
  useEffect(() => {
    document.documentElement.setAttribute('data-mh-booting', '1');

    const unsub = onBootDataReady(() => {
      dataReadyRef.current = true;
      scheduleUnveilWhenReady();
    });

    if (dataReadyRef.current) {
      scheduleUnveilWhenReady();
    }

    window.addEventListener('keydown', runUnveilExit, { once: true });

    maxFallbackTimerRef.current = setTimeout(() => {
      runUnveilExit();
    }, prefersReducedMotion() ? 450 : MAX_WAIT_MS);

    return () => {
      unsub();
      window.removeEventListener('keydown', runUnveilExit);
      document.documentElement.removeAttribute('data-mh-booting');
      if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
      if (maxFallbackTimerRef.current) clearTimeout(maxFallbackTimerRef.current);
    };
  }, [scheduleUnveilWhenReady, runUnveilExit]);

  // 启动 Anime.js 5.1 几何光翼时间轴编排
  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl || !canRunBrowserAnimation()) return;

    const scope = createScope({
      root: rootEl,
      mediaQueries: {
        reduceMotion: '(prefers-reduced-motion: reduce)',
      },
    }).add((self) => {
      const barEl = progressFillRef.current;
      if (self?.matches.reduceMotion) {
        if (barEl) barEl.style.transform = 'scaleX(0.85)';
        return;
      }

      const tl = createTimeline({
        defaults: { ease: 'outQuart' },
      });

      const emblemCard = rootEl.querySelector<HTMLElement>('[data-boot-emblem]');
      const frameStrokes = rootEl.querySelectorAll<SVGGeometryElement>(
        '[data-boot-frame-draw="1"]'
      );
      const pillars = rootEl.querySelectorAll<SVGElement>('[data-boot-pillar="1"]');
      const wings = rootEl.querySelectorAll<SVGGeometryElement>('[data-boot-wing="1"]');
      const sparkDot = rootEl.querySelector<SVGCircleElement>('[data-boot-spark="1"]');
      const auraGlow = rootEl.querySelector<HTMLElement>('[data-boot-aura="1"]');
      const brandChars = rootEl.querySelectorAll<HTMLElement>('[data-boot-char="1"]');
      const subTag = rootEl.querySelector<HTMLElement>('[data-boot-sub="1"]');

      if (auraGlow) {
        tl.add(
          auraGlow,
          {
            opacity: [0, 1],
            scale: [0.75, 1.05],
            duration: 580,
            ease: 'outCubic',
          },
          0
        );
      }

      if (emblemCard) {
        tl.add(
          emblemCard,
          {
            opacity: [0, 1],
            scale: [0.86, 1],
            translateY: [10, 0],
            ease: spring({ bounce: 0.24, duration: 460 }),
          },
          0
        );
      }

      if (frameStrokes.length > 0) {
        const frameDrawables = svg.createDrawable(frameStrokes);
        tl.add(
          frameDrawables,
          {
            draw: ['0 0', '0 1'],
            duration: 440,
            delay: stagger(55),
            ease: 'outCubic',
          },
          20
        );
      }

      if (pillars.length > 0) {
        tl.add(
          pillars,
          {
            opacity: [0, 1],
            scaleY: [0.35, 1],
            transformOrigin: 'center bottom',
            duration: 340,
            delay: stagger(45),
            ease: 'outBack(1.4)',
          },
          95
        );
      }

      if (wings.length > 0) {
        const wingDrawables = svg.createDrawable(wings);
        tl.add(
          wingDrawables,
          {
            draw: ['0 0', '0 1'],
            duration: 390,
            delay: stagger(65),
            ease: 'cubic-bezier(0.22, 1, 0.36, 1)',
          },
          155
        );
      }

      if (sparkDot) {
        tl.add(
          sparkDot,
          {
            opacity: [0, 1],
            scale: [0.2, 1.25, 1],
            transformOrigin: '374px 182px',
            duration: 360,
            ease: 'outBack(2.2)',
          },
          340
        );
      }

      if (brandChars.length > 0) {
        tl.add(
          brandChars,
          {
            opacity: [0, 1],
            translateY: [9, 0],
            filter: ['blur(4px)', 'blur(0px)'],
            duration: 320,
            delay: stagger(24, { ease: 'outQuad' }),
            ease: 'outCubic',
          },
          185
        );
      }

      if (subTag) {
        tl.add(
          subTag,
          {
            opacity: [0, 1],
            translateY: [5, 0],
            duration: 280,
            ease: 'outCubic',
          },
          310
        );
      }

      if (barEl && !exitingRef.current) {
        barAnimRef.current = waapi.animate(barEl, {
          transform: ['scaleX(0.08)', 'scaleX(0.88)'],
          duration: 820,
          ease: 'cubic-bezier(0.22, 1, 0.36, 1)',
        });
      }
    });

    scopeRef.current = scope;
    return () => {
      if (barAnimRef.current) {
        try {
          barAnimRef.current.cancel();
        } catch {
          // ignore
        }
        barAnimRef.current = null;
      }
      scope.revert();
      scopeRef.current = null;
    };
  }, []);

  if (!mounted) return null;

  const brandName = initialIsTG ? 'TeleMail' : 'MailLite';
  const subLabel = initialIsTG
    ? tr('Telegram 对话看信台', 'CHAT-STYLE REALTIME MAILBOX')
    : tr('多邮箱聚合实时收件台', 'MULTI-MAILBOX REALTIME INBOX');

  return (
    <div
      ref={rootRef}
      data-mh-boot-splash="1"
      aria-hidden="true"
      onClick={runUnveilExit}
      className="fixed inset-0 z-[200] flex flex-col items-center justify-center select-none overflow-hidden bg-[#F4F3EF] dark:bg-[#0E1117] text-[#1C1B19] dark:text-[#F2F4F8] desktop-drag-region"
    >
      {/* 柔和径向光学聚光层 */}
      <div
        data-boot-aura="1"
        className="pointer-events-none absolute w-[420px] h-[420px] rounded-full opacity-0"
        style={{
          background:
            'radial-gradient(circle, rgba(56, 189, 248, 0.14) 0%, rgba(37, 99, 235, 0.05) 44%, transparent 72%)',
        }}
      />

      <div
        ref={centerActorRef}
        className="relative z-10 flex flex-col items-center -translate-y-2 desktop-no-drag"
      >
        {/* MailLite 官方几何双翼立体徽标（SVG 分层流光勾勒） */}
        <div
          data-boot-emblem="1"
          className="relative w-[74px] h-[74px] rounded-[20px] shadow-[0_18px_42px_rgba(15,23,42,0.18),0_2px_8px_rgba(15,23,42,0.08)] dark:shadow-[0_22px_50px_rgba(0,0,0,0.58)]"
        >
          <svg
            viewBox="0 0 512 512"
            fill="none"
            className="w-full h-full block overflow-visible"
          >
            <defs>
              <linearGradient
                id={`bootBg-${uid}`}
                x1="32"
                y1="16"
                x2="480"
                y2="496"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#0f172a" />
                <stop offset="52%" stopColor="#172554" />
                <stop offset="100%" stopColor="#1d4ed8" />
              </linearGradient>
              <radialGradient id={`bootAura-${uid}`} cx="50%" cy="46%" r="54%">
                <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.32" />
                <stop offset="100%" stopColor="#1e3a8a" stopOpacity="0" />
              </radialGradient>
              <linearGradient
                id={`bootPillarL-${uid}`}
                x1="138"
                y1="152"
                x2="138"
                y2="368"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#60a5fa" />
                <stop offset="100%" stopColor="#2563eb" />
              </linearGradient>
              <linearGradient
                id={`bootPillarR-${uid}`}
                x1="374"
                y1="152"
                x2="374"
                y2="368"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#34d399" />
                <stop offset="100%" stopColor="#0284c7" />
              </linearGradient>
              <linearGradient
                id={`bootWingR-${uid}`}
                x1="384"
                y1="164"
                x2="244"
                y2="296"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#6ee7b7" />
                <stop offset="100%" stopColor="#38bdf8" />
              </linearGradient>
              <linearGradient
                id={`bootWingL-${uid}`}
                x1="128"
                y1="164"
                x2="268"
                y2="296"
                gradientUnits="userSpaceOnUse"
              >
                <stop offset="0%" stopColor="#ffffff" />
                <stop offset="65%" stopColor="#e0f2fe" />
                <stop offset="100%" stopColor="#7dd3fc" />
              </linearGradient>
            </defs>

            <rect width="512" height="512" rx="116" fill={`url(#bootBg-${uid})`} />
            <rect width="512" height="512" rx="116" fill={`url(#bootAura-${uid})`} />
            <rect
              data-boot-frame-draw="1"
              x="4"
              y="4"
              width="504"
              height="504"
              rx="112"
              stroke="#7dd3fc"
              strokeOpacity="0.42"
              strokeWidth="7"
            />
            <rect
              data-boot-frame-draw="1"
              x="88"
              y="138"
              width="336"
              height="244"
              rx="48"
              fill="#38bdf8"
              fillOpacity="0.08"
              stroke="#7dd3fc"
              strokeOpacity="0.34"
              strokeWidth="5"
            />

            <rect
              data-boot-pillar="1"
              x="108"
              y="152"
              width="60"
              height="216"
              rx="30"
              fill={`url(#bootPillarL-${uid})`}
            />
            <rect
              data-boot-pillar="1"
              x="344"
              y="152"
              width="60"
              height="216"
              rx="30"
              fill={`url(#bootPillarR-${uid})`}
            />

            <path
              data-boot-wing="1"
              d="M374 182L256 286"
              stroke={`url(#bootWingR-${uid})`}
              strokeWidth="60"
              strokeLinecap="round"
            />
            <path
              data-boot-wing="1"
              d="M138 182L256 286"
              stroke={`url(#bootWingL-${uid})`}
              strokeWidth="60"
              strokeLinecap="round"
            />

            <circle
              data-boot-spark="1"
              cx="374"
              cy="182"
              r="15"
              fill="#ffffff"
              fillOpacity="0.96"
            />
          </svg>
        </div>

        {/* 逐字符微焦距凝结字标 */}
        <div className="mt-5 flex items-center tracking-[-0.025em] text-[21px] font-semibold">
          {brandName.split('').map((ch, idx) => (
            <span
              key={`${ch}-${idx}`}
              data-boot-char="1"
              className="inline-block"
            >
              {ch}
            </span>
          ))}
        </div>

        <div
          data-boot-sub="1"
          className="mt-1.5 text-[11.5px] font-medium tracking-[0.08em] text-[#78756E] dark:text-[#8A93A4]"
        >
          {subLabel}
        </div>

        {/* 极细光学缓冲流光轨 */}
        <div className="mt-6 w-16 h-[2.5px] rounded-full bg-black/[0.07] dark:bg-white/[0.09] overflow-hidden">
          <div
            ref={progressFillRef}
            style={{ transformOrigin: 'left center', transform: 'scaleX(0.08)' }}
            className="w-full h-full rounded-full bg-gradient-to-r from-blue-600 via-sky-400 to-emerald-400"
          />
        </div>
      </div>
    </div>
  );
};
