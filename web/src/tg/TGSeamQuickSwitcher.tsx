import React from 'react';
import { Columns3, X } from 'lucide-react';
import { AnimatedFloatingPresence, useAnimeSlidingPill } from '../hooks/useAnimeMotion';
import { useI18n } from '../i18n';
import { TG_SEAM_OPTIONS, type TGSeamStyle } from '../utils/tgSeamPrefs';

interface TGSeamQuickSwitcherProps {
  visible: boolean;
  seamStyle: TGSeamStyle;
  onSelect: (next: TGSeamStyle) => void;
  onDismiss: () => void;
}

/**
 * 桌面端左下角非侵入交界样式真机对比胶囊（Anime.js 双向弹簧显隐 + 共享胶囊滑块）：
 * - 远离顶部与左上交界核心观察区，一键原地毫秒级切换 1 / 2 / 4 / 原版
 * - 点击 × 即可丝滑收隐（后续仍可通过 Option/Alt+1/2/4/0 或「设置 -> 外观」随时切换）
 */
export const TGSeamQuickSwitcher: React.FC<TGSeamQuickSwitcherProps> = ({
  visible,
  seamStyle,
  onSelect,
  onDismiss,
}) => {
  const { tr } = useI18n();
  const { containerRef, pillRef } = useAnimeSlidingPill(seamStyle, visible);

  return (
    <AnimatedFloatingPresence
      show={visible}
      kind="toast-bottom"
      role="region"
      className="hidden md:inline-flex fixed left-3 bottom-3 z-45 pointer-events-auto select-none desktop-no-drag"
    >
      <div
        aria-label={tr('分栏交界样式实时对比', 'Pane seam style switcher')}
        data-tg-seam-switcher="1"
        className="inline-flex items-center gap-1 p-1 rounded-full bg-white/94 dark:bg-[#1c1e26]/94 border border-black/[0.09] dark:border-white/[0.13] shadow-[0_10px_28px_rgba(0,0,0,0.16)] dark:shadow-[0_14px_34px_rgba(0,0,0,0.52)] text-[11.5px]"
      >
        <span
          title={tr(
            '快捷键：Option/Alt + 1 / 2 / 4 / 0 秒切（也可在系统设置 → 外观中更改）',
            'Shortcuts: Option/Alt + 1 / 2 / 4 / 0 (also in Settings → Appearance)'
          )}
          className="inline-flex items-center gap-1 pl-2 pr-1 text-[11px] font-semibold text-[#6e6e73] dark:text-tg-muted"
        >
          <Columns3 className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft shrink-0" />
          <span>{tr('交界', 'Seam')}</span>
        </span>

        <div ref={containerRef} className="relative inline-flex items-center gap-0.5">
          <span
            ref={pillRef}
            aria-hidden="true"
            className="anime-sliding-pill rounded-full bg-tg-accent shadow-2xs"
          />
          {TG_SEAM_OPTIONS.map((opt) => {
            const active = seamStyle === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                data-pill-key={opt.key}
                data-seam-opt={opt.key}
                aria-pressed={active}
                title={`${tr(opt.labelZh, opt.labelEn)} · ${tr(
                  opt.descZh,
                  opt.descEn
                )} (Alt+${opt.code})`}
                onClick={() => onSelect(opt.key)}
                className={`relative z-10 px-2.5 py-1 rounded-full font-semibold transition-colors cursor-pointer tabular-nums ${
                  active
                    ? 'text-white'
                    : 'text-[#3a3a3c] hover:bg-black/[0.055] dark:text-tg-text/88 dark:hover:bg-white/[0.09]'
                }`}
              >
                {tr(opt.shortZh, opt.shortEn)}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onDismiss}
          title={tr(
            '收起对比条（仍可按 Alt+1/2/4/0 或在系统设置 → 外观中切换）',
            'Hide bar (still switchable via Alt+1/2/4/0 or Settings → Appearance)'
          )}
          aria-label={tr('收起交界对比条', 'Hide seam switcher')}
          className="mh-pressable w-6 h-6 rounded-full text-[#8e8e93] hover:text-[#1d1d1f] hover:bg-black/[0.06] dark:hover:text-white dark:hover:bg-white/[0.1] flex items-center justify-center cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </AnimatedFloatingPresence>
  );
};
