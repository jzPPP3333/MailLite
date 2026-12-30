import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createAnimatable, type AnimatableObject } from 'animejs';
import { CompactAccountLabelText } from '../components/CompactAccountLabelText';
import { ANIME_SPRINGS, canRunRichMotion, prefersReducedMotion } from '../utils/animeMotion';

export interface OpticalCapsuleVisual {
  key: string;
  icon: React.ReactNode;
  label: string;
  suffix?: string;
  showErrorDot?: boolean;
  isIdentity?: boolean;
}

interface OpticalMailboxCapsuleProps {
  visual: OpticalCapsuleVisual;
  scoped: boolean;
  open: boolean;
  size?: 'md' | 'sm';
  title?: string;
  clearTitle?: string;
  dataTriggerAttr?: boolean;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onClear?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

/**
 * 无箭头光学消融胶囊 + 款式 D 悬停自动滑出柔光微圆叉：
 * - 全部邮箱态：纯净对称显示 [📥 全部邮箱]，无箭头、无右侧槽位；
 * - 单邮箱态：静止时对称显示 [● 邮箱名]，鼠标悬停（或键盘聚焦 / 触控屏）时右侧丝滑滑出 16px 柔光圆底微叉一键退回全部；
 * - 切换文案采用同格双层微焦距光学消融凝结，文本区通过离屏探针精确测量宽度平滑伸缩，零硬跳、零挤压截断。
 */
export const OpticalMailboxCapsule: React.FC<OpticalMailboxCapsuleProps> = ({
  visual,
  scoped,
  open,
  size = 'md',
  title,
  clearTitle,
  dataTriggerAttr = false,
  onClick,
  onClear,
}) => {
  const resolvedVisual = React.useMemo<OpticalCapsuleVisual>(
    () => ({
      ...visual,
      isIdentity: visual.isIdentity ?? scoped,
    }),
    [visual, scoped]
  );
  const [current, setCurrent] = useState<OpticalCapsuleVisual>(() => resolvedVisual);
  const [leaving, setLeaving] = useState<OpticalCapsuleVisual | null>(null);
  const [animatingIn, setAnimatingIn] = useState(false);
  const [measuredTriggerWidth, setMeasuredTriggerWidth] = useState<number | null>(
    null
  );
  const [widthTransitionReady, setWidthTransitionReady] = useState(false);
  const probeRef = useRef<HTMLSpanElement | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    if (resolvedVisual.key !== current.key) {
      setLeaving(current);
      setCurrent(resolvedVisual);
      setAnimatingIn(true);
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = setTimeout(() => {
        setLeaving(null);
        setAnimatingIn(false);
        leaveTimerRef.current = null;
      }, 260);
    } else if (
      resolvedVisual.label !== current.label ||
      resolvedVisual.suffix !== current.suffix ||
      resolvedVisual.showErrorDot !== current.showErrorDot ||
      resolvedVisual.isIdentity !== current.isIdentity
    ) {
      setCurrent(resolvedVisual);
    }
  }, [resolvedVisual, current]);

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    };
  }, []);

  // 离屏探针宽度改由 ResizeObserver 在浏览器完成布局后回报（首次 observe 会自动回调一次），
  // 避免挂载/切换邮箱瞬间在 commit 阶段同步调用 getBoundingClientRect 强迫整棵会话列表立即回流。
  useEffect(() => {
    const el = probeRef.current;
    if (!el) return;
    const applyMeasured = () => {
      const w = Math.ceil(el.getBoundingClientRect().width);
      if (w > 0) {
        setMeasuredTriggerWidth((prev) => (prev === w ? prev : w));
      }
    };
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(applyMeasured);
      ro.observe(el);
      return () => ro.disconnect();
    }
    const raf = requestAnimationFrame(applyMeasured);
    return () => cancelAnimationFrame(raf);
  }, [visual.key, visual.label, visual.suffix, visual.showErrorDot, size]);

  useEffect(() => {
    const raf = requestAnimationFrame(() => setWidthTransitionReady(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  const isSmall = size === 'sm';
  const maxLabelCls = isSmall ? 'max-w-[148px]' : 'max-w-[168px]';
  const shellHeightCls = isSmall
    ? 'h-[23px] text-[10.5px]'
    : 'h-[26px] text-[11px]';
  const triggerPadCls = isSmall ? 'px-2' : 'px-2.5';
  const badgeSizeCls = isSmall ? 'w-[14px] h-[14px]' : 'w-[16px] h-[16px]';

  const renderLayerContent = (item: OpticalCapsuleVisual) => (
    <>
      <span className="inline-flex items-center justify-center shrink-0">
        {item.icon}
      </span>
      <CompactAccountLabelText
        label={item.label}
        className={maxLabelCls}
        privacyMask={Boolean(item.isIdentity)}
      />
      {item.suffix && (
        <span className="text-[10px] opacity-80 shrink-0">{item.suffix}</span>
      )}
      {item.showErrorDot && !open && (
        <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
      )}
    </>
  );

  return (
    <>
      {/* 隐藏离屏测量探针：精确测量左区文本按钮宽度，既保证切换邮箱平滑伸缩，又不阻塞右侧悬停微圆叉滑出 */}
      <span
        ref={probeRef}
        aria-hidden="true"
        className={`pointer-events-none fixed -left-[9999px] -top-[9999px] invisible inline-flex items-center font-medium whitespace-nowrap ${shellHeightCls} ${triggerPadCls}`}
      >
        <span className="inline-flex items-center gap-1.5">
          {renderLayerContent(resolvedVisual)}
        </span>
      </span>

      <div
        data-scoped={scoped ? '1' : '0'}
        data-open={open ? '1' : '0'}
        data-motion-ready={widthTransitionReady ? '1' : '0'}
        className={`tg-optical-pill inline-flex items-center rounded-full border font-medium whitespace-nowrap overflow-hidden ${shellHeightCls}`}
      >
        <button
          type="button"
          {...(dataTriggerAttr ? { 'data-tg-mailbox-picker-trigger': '1' } : {})}
          onClick={onClick}
          title={title}
          style={
            measuredTriggerWidth
              ? { width: `${measuredTriggerWidth}px` }
              : undefined
          }
          className={`tg-optical-trigger h-full inline-flex items-center cursor-pointer ${triggerPadCls}`}
        >
          <span className="tg-optical-stage min-w-0">
            {leaving && (
              <span
                key={`leave-${leaving.key}`}
                aria-hidden="true"
                className="tg-optical-layer tg-optical-leaving"
              >
                {renderLayerContent(leaving)}
              </span>
            )}
            <span
              key={`curr-${current.key}`}
              className={`tg-optical-layer ${
                animatingIn ? 'tg-optical-entering' : ''
              }`}
            >
              {renderLayerContent(current)}
            </span>
          </span>
        </button>

        {onClear && (
          <div className="tg-optical-reset-slot">
            <div className="tg-optical-reset-inner">
              <button
                type="button"
                data-tg-mailbox-reset="1"
                tabIndex={scoped ? 0 : -1}
                aria-hidden={!scoped}
                aria-label={clearTitle || '切回全部邮箱'}
                title={clearTitle}
                onClick={(e) => {
                  e.stopPropagation();
                  if (scoped) onClear(e);
                }}
                className={`tg-optical-reset-badge ${badgeSizeCls}`}
              >
                <svg
                  width={isSmall ? '7.5' : '8.5'}
                  height={isSmall ? '7.5' : '8.5'}
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                >
                  <path d="M3 3l6 6M9 3l-6 6" />
                </svg>
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
};

/**
 * 120fps 零重绘光影跟随轨道 Hook（Anime.js 5.1 createAnimatable 连续重定目标驱动）：
 * - 完全绕过 React setState 重渲染，直接在当前运动速度与像素坐标上平滑混合（Retargeting）；
 * - 首次冷移入菜单时原地即亮（无从 y=0 乱飞拖影），切换激活项带微欠阻尼弹簧滑移，相邻行扫动紧贴鼠标零滞后。
 */
export function useMagneticMenuTrack(open: boolean, activeDependency: unknown) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const activeBgRef = useRef<HTMLDivElement | null>(null);
  const hoverMagnetRef = useRef<HTMLDivElement | null>(null);
  const activeAnimRef = useRef<AnimatableObject | null>(null);
  const hoverAnimRef = useRef<AnimatableObject | null>(null);
  const isWarmRef = useRef(false);
  const activeInitRef = useRef(false);

  const syncActiveBox = useCallback((immediate = false) => {
    const track = trackRef.current;
    const actEl = activeBgRef.current;
    if (!track || !actEl) return;
    const target = track.querySelector<HTMLElement>('[data-active-option="1"]');
    if (!target || target.offsetHeight <= 0) {
      actEl.style.opacity = '0';
      return;
    }
    const top = target.offsetTop;
    const height = target.offsetHeight;

    if (!activeAnimRef.current && canRunRichMotion()) {
      activeAnimRef.current = createAnimatable(actEl, {
        y: { duration: 250, ease: ANIME_SPRINGS.pillSlide(), unit: 'px' },
        height: { duration: 220, ease: 'outQuart', unit: 'px' },
      });
    }

    const shouldSnap = immediate || !activeInitRef.current || prefersReducedMotion();
    if (shouldSnap || !activeAnimRef.current) {
      // 禁用会与 Anime.js/即刻对齐打架的 CSS height/transform 过渡，防止高度停留在旧项或默认 38px 遮挡邻行
      actEl.style.transition = 'opacity 160ms ease';
      if (activeAnimRef.current) {
        activeAnimRef.current.y(top, 0);
        activeAnimRef.current.height(height, 0);
      } else {
        actEl.style.height = `${height}px`;
        actEl.style.transform = `translate3d(0, ${top}px, 0)`;
      }
      actEl.style.opacity = '1';
      activeInitRef.current = true;
      return;
    }

    actEl.style.transition = 'opacity 160ms ease';
    activeAnimRef.current.y(top);
    activeAnimRef.current.height(height);
    actEl.style.opacity = '1';
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      isWarmRef.current = false;
      activeInitRef.current = false;
      if (hoverMagnetRef.current) {
        hoverMagnetRef.current.style.opacity = '0';
      }
      return;
    }
    syncActiveBox(!activeInitRef.current);
    const raf = requestAnimationFrame(() => syncActiveBox(false));
    return () => cancelAnimationFrame(raf);
  }, [open, activeDependency, syncActiveBox]);

  const handleOptionMouseEnter = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const el = e.currentTarget;
      const mag = hoverMagnetRef.current;
      if (!mag || el.offsetHeight <= 0) return;
      const top = el.offsetTop;
      const height = el.offsetHeight;

      if (!hoverAnimRef.current && canRunRichMotion()) {
        hoverAnimRef.current = createAnimatable(mag, {
          y: { duration: 95, ease: 'outQuart', unit: 'px' },
          height: { duration: 95, ease: 'outQuart', unit: 'px' },
        });
      }

      if (!isWarmRef.current || prefersReducedMotion() || !hoverAnimRef.current) {
        if (hoverAnimRef.current) {
          hoverAnimRef.current.y(top, 0);
          hoverAnimRef.current.height(height, 0);
        } else {
          mag.style.height = `${height}px`;
          mag.style.transform = `translate3d(0, ${top}px, 0)`;
        }
        mag.style.transition = 'opacity 90ms ease';
        void mag.offsetHeight;
        mag.style.opacity = '1';
        isWarmRef.current = true;
      } else {
        mag.style.transition = 'opacity 90ms ease';
        hoverAnimRef.current.y(top);
        hoverAnimRef.current.height(height);
        mag.style.opacity = '1';
      }
    },
    []
  );

  const handleTrackMouseLeave = useCallback(() => {
    isWarmRef.current = false;
    if (hoverMagnetRef.current) {
      hoverMagnetRef.current.style.opacity = '0';
    }
  }, []);

  useEffect(() => {
    return () => {
      activeAnimRef.current?.revert();
      hoverAnimRef.current?.revert();
      activeAnimRef.current = null;
      hoverAnimRef.current = null;
    };
  }, []);

  return {
    trackRef,
    activeBgRef,
    hoverMagnetRef,
    handleOptionMouseEnter,
    handleTrackMouseLeave,
  };
}
