import React, { useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  RotateCcw,
} from 'lucide-react';
import type { SystemSettings } from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useAnimeSlidingPill } from '../../hooks/useAnimeMotion';
import { useI18n } from '../../i18n';
import { useMailDisplayPrefs } from '../../mailPrefs';
import {
  ATTACHMENT_THUMB_HEIGHT_DEFAULT,
  ATTACHMENT_THUMB_HEIGHT_MAX,
  ATTACHMENT_THUMB_HEIGHT_MIN,
  ATTACHMENT_THUMB_HEIGHT_PRESETS,
  ATTACHMENT_THUMB_HEIGHT_STEP,
  computeAttachmentThumbMetrics,
  normalizeAttachmentThumbHeight,
  resolveAttachmentThumbPresetKey,
} from '../../utils/attachmentPreview';
import {
  BUBBLE_MAX_HEIGHT_DEFAULT,
  BUBBLE_MAX_HEIGHT_MAX,
  BUBBLE_MAX_HEIGHT_MIN,
  BUBBLE_MAX_HEIGHT_PRESETS,
  BUBBLE_MAX_HEIGHT_STEP,
  normalizeBubbleMaxHeight,
  resolveBubbleMaxHeightPresetKey,
} from '../../utils/bubbleHeight';
import { useTGSeamStyle } from '../../hooks/useTGSeamStyle';
import { TG_SEAM_AUTO_OPTIONS, TG_SEAM_OPTIONS } from '../../utils/tgSeamPrefs';
import { useClassicLayoutStyle } from '../../hooks/useClassicLayoutStyle';
import {
  CLASSIC_LAYOUT_AUTO_OPTIONS,
  CLASSIC_LAYOUT_OPTIONS,
} from '../../utils/classicLayoutPrefs';
import { PrivacyMaskPrefsCard } from './PrivacyMaskPrefsCard';
import { EmptyMoodPrefsCard } from './EmptyMoodPrefsCard';
import { WallpaperPrefsCard } from './WallpaperPrefsCard';

export interface AppearancePrefsSectionProps {
  viewContext?: 'classic' | 'tg';
  settings: SystemSettings;
  onPatchSettings: (patch: Partial<SystemSettings>) => void;
}

export const AppearancePrefsSection: React.FC<AppearancePrefsSectionProps> = ({
  viewContext,
  settings,
  onPatchSettings,
}) => {
  const { tr } = useI18n();
  const resolvedViewContext: 'classic' | 'tg' =
    viewContext ??
    (typeof window !== 'undefined' &&
    window.location.pathname.startsWith('/tg')
      ? 'tg'
      : 'classic');
  const {
    attachmentThumbHeight,
    bubbleMaxHeight,
    collapseLongBubbles,
    setAttachmentThumbHeight,
    setBubbleMaxHeight,
    setCollapseLongBubbles,
  } = useMailDisplayPrefs();
  const { seamStyle, setSeamStyle, autoMode, setAutoMode } = useTGSeamStyle();
  const {
    layoutStyle: classicLayoutStyle,
    setLayoutStyle: setClassicLayoutStyle,
    autoMode: classicAutoMode,
    setAutoMode: setClassicAutoMode,
  } = useClassicLayoutStyle();

  const [thumbHeightDraft, setThumbHeightDraft] = useState(() =>
    String(attachmentThumbHeight)
  );
  const [bubbleHeightDraft, setBubbleHeightDraft] = useState(() =>
    String(bubbleMaxHeight)
  );

  useEffect(() => {
    setThumbHeightDraft(String(attachmentThumbHeight));
  }, [attachmentThumbHeight]);

  useEffect(() => {
    setBubbleHeightDraft(String(bubbleMaxHeight));
  }, [bubbleMaxHeight]);

  const activeThumbPreset = useMemo(
    () => resolveAttachmentThumbPresetKey(attachmentThumbHeight),
    [attachmentThumbHeight]
  );

  const activeBubbleHeightPreset = useMemo(
    () => resolveBubbleMaxHeightPresetKey(bubbleMaxHeight),
    [bubbleMaxHeight]
  );

  const previewThumbMetrics = useMemo(
    () => computeAttachmentThumbMetrics(attachmentThumbHeight, 'bubble-tray'),
    [attachmentThumbHeight]
  );

  const classicLayoutPill = useAnimeSlidingPill(classicLayoutStyle, resolvedViewContext);
  const classicAutoPill = useAnimeSlidingPill(classicAutoMode, resolvedViewContext);
  const tgSeamPill = useAnimeSlidingPill(seamStyle, resolvedViewContext);
  const tgAutoPill = useAnimeSlidingPill(autoMode, resolvedViewContext);
  const thumbPresetPill = useAnimeSlidingPill(activeThumbPreset);
  const bubblePresetPill = useAnimeSlidingPill(
    collapseLongBubbles ? activeBubbleHeightPreset : null
  );

  const commitThumbHeightDraft = () => {
    const trimmed = thumbHeightDraft.trim();
    if (!trimmed) {
      setThumbHeightDraft(String(attachmentThumbHeight));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setThumbHeightDraft(String(attachmentThumbHeight));
      return;
    }
    const normalized = normalizeAttachmentThumbHeight(parsed);
    setAttachmentThumbHeight(normalized);
    setThumbHeightDraft(String(normalized));
  };

  const commitBubbleHeightDraft = () => {
    const trimmed = bubbleHeightDraft.trim();
    if (!trimmed) {
      setBubbleHeightDraft(String(bubbleMaxHeight));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setBubbleHeightDraft(String(bubbleMaxHeight));
      return;
    }
    const normalized = normalizeBubbleMaxHeight(parsed);
    setBubbleMaxHeight(normalized);
    setBubbleHeightDraft(String(normalized));
  };

  return (
    <>
      {/* 0. 自定义背景壁纸与双视图微透调节 */}
      <WallpaperPrefsCard />

      {/* 0.25 隐私屏蔽（截屏与录屏分享） */}
      <PrivacyMaskPrefsCard />

      {/* 0.35 阅读区空态情绪陪伴 */}
      <EmptyMoodPrefsCard />

      {/* 0.5 当前视图专属布局风格：经典三栏 (/) 显示「经典三栏布局风格」，TeleMail (/tg) 显示「TeleMail 分栏交界衔接」 */}
      {resolvedViewContext === 'classic' ? (
        <div className="space-y-2" data-classic-layout-prefs-card="1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
              {tr('经典三栏布局风格', 'Classic 3-Pane Layout')}
            </span>
            <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">
              Alt+1 / 2
            </span>
          </div>
          <div className="rounded-xl bg-slate-50/90 dark:bg-tg-input/70 border border-slate-200/80 dark:border-tg-border p-2 space-y-1.5">
            <div
              ref={classicLayoutPill.containerRef}
              className="relative grid grid-cols-2 gap-1.5"
            >
              <span
                ref={classicLayoutPill.pillRef}
                aria-hidden="true"
                className="anime-sliding-pill rounded-lg bg-white dark:bg-tg-elevated ring-1 ring-black/[0.12] dark:ring-white/[0.18] shadow-2xs"
              />
              {CLASSIC_LAYOUT_OPTIONS.map((opt) => {
                const active = classicLayoutStyle === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    data-pill-key={opt.key}
                    data-classic-layout-opt={opt.key}
                    onClick={() => setClassicLayoutStyle(opt.key)}
                    aria-pressed={active}
                    className={`relative z-10 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer text-center ${
                      active
                        ? 'text-slate-900 dark:text-white'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/60 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    {tr(opt.shortZh, opt.shortEn)}
                  </button>
                );
              })}
            </div>
            {(() => {
              const cur =
                CLASSIC_LAYOUT_OPTIONS.find((o) => o.key === classicLayoutStyle) ||
                CLASSIC_LAYOUT_OPTIONS[0];
              return (
                <p className="px-1 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {tr(cur.descZh, cur.descEn)}
                </p>
              );
            })()}

            <div className="pt-2 mt-1 border-t border-slate-200/70 dark:border-tg-border/70 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  {tr('自动切换', 'Auto Switch')}
                </span>
                <div
                  ref={classicAutoPill.containerRef}
                  className="relative inline-flex items-center bg-slate-200/70 dark:bg-tg-panel/90 p-0.5 rounded-lg"
                >
                  <span
                    ref={classicAutoPill.pillRef}
                    aria-hidden="true"
                    className="anime-sliding-pill rounded-md bg-white dark:bg-tg-elevated shadow-2xs"
                  />
                  {CLASSIC_LAYOUT_AUTO_OPTIONS.map((opt) => {
                    const active = classicAutoMode === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        data-pill-key={opt.key}
                        onClick={() => setClassicAutoMode(opt.key)}
                        aria-pressed={active}
                        className={`relative z-10 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'text-slate-900 dark:text-white'
                            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                        }`}
                      >
                        {tr(opt.shortZh, opt.shortEn)}
                      </button>
                    );
                  })}
                </div>
              </div>
              {classicAutoMode !== 'off' && (() => {
                const curAuto =
                  CLASSIC_LAYOUT_AUTO_OPTIONS.find(
                    (o) => o.key === classicAutoMode
                  ) || CLASSIC_LAYOUT_AUTO_OPTIONS[0];
                return (
                  <p className="px-1 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {tr(curAuto.descZh, curAuto.descEn)}
                  </p>
                );
              })()}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
              {tr('TeleMail 分栏交界衔接', 'TeleMail Pane Seam')}
            </span>
            <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">
              Alt+1 / 2 / 4 / 0
            </span>
          </div>
          <div className="rounded-xl bg-slate-50/90 dark:bg-tg-input/70 border border-slate-200/80 dark:border-tg-border p-2 space-y-1.5">
            <div
              ref={tgSeamPill.containerRef}
              className="relative grid grid-cols-2 sm:grid-cols-4 gap-1.5"
            >
              <span
                ref={tgSeamPill.pillRef}
                aria-hidden="true"
                className="anime-sliding-pill rounded-lg bg-white dark:bg-tg-elevated ring-1 ring-tg-accent/35 shadow-2xs"
              />
              {TG_SEAM_OPTIONS.map((opt) => {
                const active = seamStyle === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    data-pill-key={opt.key}
                    onClick={() => setSeamStyle(opt.key)}
                    aria-pressed={active}
                    className={`relative z-10 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer text-center ${
                      active
                        ? 'text-tg-accent-ink dark:text-white'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/60 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    {tr(opt.shortZh, opt.shortEn)}
                  </button>
                );
              })}
            </div>
            {(() => {
              const cur =
                TG_SEAM_OPTIONS.find((o) => o.key === seamStyle) ||
                TG_SEAM_OPTIONS[0];
              return (
                <p className="px-1 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {tr(cur.descZh, cur.descEn)}
                </p>
              );
            })()}

            {/* 自动切换策略（极简一行，开启后展开说明） */}
            <div className="pt-2 mt-1 border-t border-slate-200/70 dark:border-tg-border/70 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  {tr('自动切换', 'Auto Switch')}
                </span>
                <div
                  ref={tgAutoPill.containerRef}
                  className="relative inline-flex items-center bg-slate-200/70 dark:bg-tg-panel/90 p-0.5 rounded-lg"
                >
                  <span
                    ref={tgAutoPill.pillRef}
                    aria-hidden="true"
                    className="anime-sliding-pill rounded-md bg-white dark:bg-tg-elevated shadow-2xs"
                  />
                  {TG_SEAM_AUTO_OPTIONS.map((opt) => {
                    const active = autoMode === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        data-pill-key={opt.key}
                        onClick={() => setAutoMode(opt.key)}
                        aria-pressed={active}
                        className={`relative z-10 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'text-slate-900 dark:text-white'
                            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                        }`}
                      >
                        {tr(opt.shortZh, opt.shortEn)}
                      </button>
                    );
                  })}
                </div>
              </div>
              {autoMode !== 'off' && (() => {
                const curAuto =
                  TG_SEAM_AUTO_OPTIONS.find((o) => o.key === autoMode) ||
                  TG_SEAM_AUTO_OPTIONS[0];
                return (
                  <p className="px-1 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {tr(curAuto.descZh, curAuto.descEn)}
                  </p>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* 1. 附件图片/视频缩略图自定义高度 */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="mh-thumb-height-range"
              className="font-semibold text-slate-900 dark:text-slate-100 text-sm"
            >
              {tr('附件缩略图高度', 'Attachment Thumbnails')}
            </label>
            <div
              ref={thumbPresetPill.containerRef}
              className="relative flex items-center bg-slate-100 dark:bg-tg-input p-1 rounded-xl"
            >
              <span
                ref={thumbPresetPill.pillRef}
                aria-hidden="true"
                className="anime-sliding-pill rounded-lg bg-white dark:bg-tg-elevated shadow-2xs"
              />
              {ATTACHMENT_THUMB_HEIGHT_PRESETS.map((preset) => {
                const active = activeThumbPreset === preset.key;
                const label =
                  preset.key === 'compact'
                    ? tr('紧凑', 'Compact')
                    : preset.key === 'standard'
                    ? tr('标准', 'Standard')
                    : tr('清晰', 'Large');
                return (
                  <button
                    key={preset.key}
                    type="button"
                    data-pill-key={preset.key}
                    onClick={() => setAttachmentThumbHeight(preset.height)}
                    title={`${label} (${preset.height}px)`}
                    className={`relative z-10 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'text-slate-900 dark:text-white'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl bg-slate-50/90 dark:bg-tg-input/70 border border-slate-200/80 dark:border-tg-border px-3 py-2.5 space-y-2.5">
            <div className="flex items-center gap-2.5">
              <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                {ATTACHMENT_THUMB_HEIGHT_MIN}px
              </span>
              <input
                id="mh-thumb-height-range"
                type="range"
                min={ATTACHMENT_THUMB_HEIGHT_MIN}
                max={ATTACHMENT_THUMB_HEIGHT_MAX}
                step={ATTACHMENT_THUMB_HEIGHT_STEP}
                value={attachmentThumbHeight}
                onChange={(e) =>
                  setAttachmentThumbHeight(Number(e.target.value))
                }
                aria-label={tr(
                  '自定义附件缩略图高度（像素）',
                  'Custom attachment thumbnail height in pixels'
                )}
                className="flex-1 h-1.5 rounded-lg accent-blue-600 dark:accent-sky-400 cursor-pointer"
              />
              <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                {ATTACHMENT_THUMB_HEIGHT_MAX}px
              </span>

              <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-panel px-2 py-1 focus-within:border-tg-accent shrink-0">
                <input
                  type="text"
                  inputMode="numeric"
                  value={thumbHeightDraft}
                  onChange={(e) => {
                    const cleaned = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
                    setThumbHeightDraft(cleaned);
                    if (cleaned !== '') {
                      const num = Number(cleaned);
                      if (
                        num >= ATTACHMENT_THUMB_HEIGHT_MIN &&
                        num <= ATTACHMENT_THUMB_HEIGHT_MAX
                      ) {
                        setAttachmentThumbHeight(num);
                      }
                    }
                  }}
                  onBlur={commitThumbHeightDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitThumbHeightDraft();
                      e.currentTarget.blur();
                    }
                  }}
                  aria-label={tr('缩略图高度像素值', 'Thumbnail height in pixels')}
                  className="w-8 bg-transparent text-right text-xs font-semibold text-slate-800 dark:text-slate-100 tabular-nums outline-none"
                />
                <span className="ml-0.5 text-[11px] text-slate-400 dark:text-slate-500 select-none">
                  px
                </span>
              </div>

              {attachmentThumbHeight !== ATTACHMENT_THUMB_HEIGHT_DEFAULT && (
                <button
                  type="button"
                  onClick={() =>
                    setAttachmentThumbHeight(ATTACHMENT_THUMB_HEIGHT_DEFAULT)
                  }
                  title={tr(
                    `恢复默认 (${ATTACHMENT_THUMB_HEIGHT_DEFAULT}px)`,
                    `Reset to default (${ATTACHMENT_THUMB_HEIGHT_DEFAULT}px)`
                  )}
                  aria-label={tr('恢复默认高度', 'Reset default height')}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* 实时等比高度示意（直观感受单行定位辨识度与占用空间） */}
            <div className="flex items-end justify-between gap-3 pt-0.5">
              <div className="flex items-end gap-2 overflow-x-auto max-w-full py-0.5">
                <div
                  data-mh-thumb-preview="1"
                  style={{
                    height: `${previewThumbMetrics.height}px`,
                    width: `${Math.min(
                      previewThumbMetrics.maxWidth,
                      Math.round(previewThumbMetrics.height * 1.42)
                    )}px`,
                    borderRadius: `${previewThumbMetrics.borderRadius}px`,
                  }}
                  className="relative shrink-0 overflow-hidden bg-white dark:bg-[#2a2a2d] border border-black/[0.085] dark:border-white/[0.12] shadow-2xs transition-all duration-100"
                >
                  <svg
                    viewBox="0 0 120 84"
                    preserveAspectRatio="xMidYMid slice"
                    aria-hidden="true"
                    className="w-full h-full block"
                  >
                    <rect
                      width="120"
                      height="84"
                      className="fill-sky-100 dark:fill-slate-800"
                    />
                    <circle
                      cx="88"
                      cy="24"
                      r="11"
                      className="fill-amber-300/90 dark:fill-amber-400/75"
                    />
                    <path
                      d="M0 64 L36 36 L66 58 L90 42 L120 66 L120 84 L0 84 Z"
                      className="fill-sky-400/75 dark:fill-sky-500/45"
                    />
                    <path
                      d="M0 72 L48 48 L84 70 L120 56 L120 84 L0 84 Z"
                      className="fill-slate-600/70 dark:fill-slate-600/80"
                    />
                  </svg>
                  <span
                    className={`pointer-events-none absolute bg-slate-950/60 dark:bg-black/72 text-white/95 font-medium leading-none tracking-tight tabular-nums ${
                      previewThumbMetrics.compactOverlay
                        ? 'bottom-0.5 left-0.5 px-1 py-[1.5px] rounded-[5px] text-[9px]'
                        : 'bottom-1 left-1 px-1.5 py-[2px] rounded-[6px] text-[9.5px]'
                    }`}
                  >
                    {tr('图1', '#1')}
                  </span>
                </div>

                <div
                  data-mh-thumb-preview="2"
                  style={{
                    height: `${previewThumbMetrics.height}px`,
                    width: `${previewThumbMetrics.height}px`,
                    borderRadius: `${previewThumbMetrics.borderRadius}px`,
                  }}
                  className="relative shrink-0 overflow-hidden bg-white dark:bg-[#2a2a2d] border border-black/[0.085] dark:border-white/[0.12] shadow-2xs transition-all duration-100"
                >
                  <svg
                    viewBox="0 0 84 84"
                    preserveAspectRatio="xMidYMid slice"
                    aria-hidden="true"
                    className="w-full h-full block"
                  >
                    <rect
                      width="84"
                      height="84"
                      className="fill-emerald-50 dark:fill-slate-800"
                    />
                    <rect
                      x="14"
                      y="14"
                      width="56"
                      height="10"
                      rx="3"
                      className="fill-emerald-500/70 dark:fill-emerald-400/55"
                    />
                    <rect
                      x="14"
                      y="32"
                      width="38"
                      height="7"
                      rx="2.5"
                      className="fill-slate-400/60 dark:fill-slate-500/65"
                    />
                    <rect
                      x="14"
                      y="45"
                      width="50"
                      height="7"
                      rx="2.5"
                      className="fill-slate-300/80 dark:fill-slate-600/80"
                    />
                    <rect
                      x="14"
                      y="58"
                      width="28"
                      height="10"
                      rx="3"
                      className="fill-blue-500/65 dark:fill-sky-400/55"
                    />
                  </svg>
                  <span
                    className={`pointer-events-none absolute bg-slate-950/60 dark:bg-black/72 text-white/95 font-medium leading-none tracking-tight tabular-nums ${
                      previewThumbMetrics.compactOverlay
                        ? 'bottom-0.5 left-0.5 px-1 py-[1.5px] rounded-[5px] text-[9px]'
                        : 'bottom-1 left-1 px-1.5 py-[2px] rounded-[6px] text-[9.5px]'
                    }`}
                  >
                    {tr('图2', '#2')}
                  </span>
                </div>
              </div>
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              {tr(
                '控制消息与详情中的图片/视频小图高度，点击任意缩略图仍可看大图。',
                'Sets thumbnail height in streams and detail headers; click any item for full preview.'
              )}
            </p>
          </div>
      </div>

      {/* 1.5 TeleMail 消息气泡最大折叠高度 */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor="mh-bubble-max-height-range"
            className="font-semibold text-slate-900 dark:text-slate-100 text-sm"
          >
            {tr('消息气泡最大高度', 'Message Bubble Max Height')}
          </label>
          <div
            ref={bubblePresetPill.containerRef}
            className="relative flex items-center bg-slate-100 dark:bg-tg-input p-1 rounded-xl"
          >
            <span
              ref={bubblePresetPill.pillRef}
              aria-hidden="true"
              className="anime-sliding-pill rounded-lg bg-white dark:bg-tg-elevated shadow-2xs"
            />
            {BUBBLE_MAX_HEIGHT_PRESETS.map((preset) => {
              const active =
                collapseLongBubbles && activeBubbleHeightPreset === preset.key;
              const label =
                preset.key === 'compact'
                  ? tr('小', 'Small')
                  : preset.key === 'standard'
                  ? tr('中', 'Medium')
                  : tr('大', 'Large');
              return (
                <button
                  key={preset.key}
                  type="button"
                  data-pill-key={preset.key}
                  onClick={() => {
                    if (!collapseLongBubbles) setCollapseLongBubbles(true);
                    setBubbleMaxHeight(preset.height);
                  }}
                  title={`${label} (${preset.height}px)`}
                  className={`relative z-10 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'text-slate-900 dark:text-white'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl bg-slate-50/90 dark:bg-tg-input/70 border border-slate-200/80 dark:border-tg-border px-3 py-2.5 space-y-2.5">
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
              {tr('默认展开完整正文（不自动折叠）', 'Always expand full body (disable auto-collapse)')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={!collapseLongBubbles}
              onClick={() => setCollapseLongBubbles(!collapseLongBubbles)}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                !collapseLongBubbles
                  ? 'bg-tg-accent'
                  : 'bg-slate-300 dark:bg-slate-600'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                  !collapseLongBubbles ? 'translate-x-4.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </label>

          <div
            className={`flex items-center gap-2.5 transition-opacity ${
              collapseLongBubbles ? '' : 'opacity-45'
            }`}
          >
            <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
              {BUBBLE_MAX_HEIGHT_MIN}px
            </span>
            <input
              id="mh-bubble-max-height-range"
              type="range"
              min={BUBBLE_MAX_HEIGHT_MIN}
              max={BUBBLE_MAX_HEIGHT_MAX}
              step={BUBBLE_MAX_HEIGHT_STEP}
              value={bubbleMaxHeight}
              disabled={!collapseLongBubbles}
              onChange={(e) => setBubbleMaxHeight(Number(e.target.value))}
              aria-label={tr(
                '自定义消息气泡最大高度（像素）',
                'Custom message bubble max height in pixels'
              )}
              className="flex-1 h-1.5 rounded-lg accent-blue-600 dark:accent-sky-400 cursor-pointer disabled:cursor-not-allowed"
            />
            <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
              {BUBBLE_MAX_HEIGHT_MAX}px
            </span>

            <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-panel px-2 py-1 focus-within:border-tg-accent shrink-0">
              <input
                type="text"
                inputMode="numeric"
                value={bubbleHeightDraft}
                disabled={!collapseLongBubbles}
                onChange={(e) => {
                  const cleaned = e.target.value.replace(/[^\d]/g, '').slice(0, 4);
                  setBubbleHeightDraft(cleaned);
                  if (cleaned !== '') {
                    const num = Number(cleaned);
                    if (
                      num >= BUBBLE_MAX_HEIGHT_MIN &&
                      num <= BUBBLE_MAX_HEIGHT_MAX
                    ) {
                      setBubbleMaxHeight(num);
                    }
                  }
                }}
                onBlur={commitBubbleHeightDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitBubbleHeightDraft();
                    e.currentTarget.blur();
                  }
                }}
                aria-label={tr('气泡最大高度像素值', 'Bubble max height in pixels')}
                className="w-10 bg-transparent text-right text-xs font-semibold text-slate-800 dark:text-slate-100 tabular-nums outline-none disabled:cursor-not-allowed"
              />
              <span className="ml-0.5 text-[11px] text-slate-400 dark:text-slate-500 select-none">
                px
              </span>
            </div>

            {collapseLongBubbles && bubbleMaxHeight !== BUBBLE_MAX_HEIGHT_DEFAULT && (
              <button
                type="button"
                onClick={() => setBubbleMaxHeight(BUBBLE_MAX_HEIGHT_DEFAULT)}
                title={tr(
                  `恢复默认 (${BUBBLE_MAX_HEIGHT_DEFAULT}px)`,
                  `Reset to default (${BUBBLE_MAX_HEIGHT_DEFAULT}px)`
                )}
                aria-label={tr('恢复默认气泡高度', 'Reset default bubble height')}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            {collapseLongBubbles
              ? tr(
                  '控制 TeleMail 长邮件气泡默认折叠高度（同时适用于富文本与纯文本），超出后显示“展开全文”。',
                  'Sets default collapsed height for long messages in TeleMail (both rich and plain text); longer messages show an expand button.'
                )
              : tr(
                  '已开启默认展开完整正文，长邮件气泡不再按高度自动折叠（超大邮件仍可按需加载全文）。',
                  'Auto-collapse is off: long message bubbles render in full by default (very large server-truncated emails still load on demand).'
                )}
          </p>
        </div>
      </div>

      {/* 2. 外文翻译与隐私保护（仅 Full 完整版展示） */}
      {!IS_LITE_EDITION && (
        <div className="pt-3.5 border-t border-slate-100 dark:border-tg-border space-y-2.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
              {tr('外文翻译与隐私保护', 'Translation & Privacy')}
            </span>
          </div>

          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">
              {tr(
                '禁用在线翻译（纯本地运行，不请求 Google Translate）',
                'Disable online translation (local-only mode, no Google Translate requests)'
              )}
            </span>
            <input
              type="checkbox"
              checked={Boolean(settings.disable_online_translate)}
              onChange={(e) =>
                onPatchSettings({ disable_online_translate: e.target.checked })
              }
              className="rounded border-slate-300 dark:border-slate-600 text-blue-600 shrink-0"
            />
          </label>

          {!settings.disable_online_translate && (
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-slate-700 dark:text-slate-300">
                {tr(
                  '后台预翻译普通外文邮件（验证码与密码重置邮件自动跳过）',
                  'Pre-translate regular foreign emails in background (OTP & password reset emails skipped)'
                )}
              </span>
              <input
                type="checkbox"
                checked={Boolean(settings.auto_pretranslate)}
                onChange={(e) =>
                  onPatchSettings({ auto_pretranslate: e.target.checked })
                }
                className="rounded border-slate-300 dark:border-slate-600 text-blue-600 shrink-0"
              />
            </label>
          )}

          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            {tr(
              '安全说明：不含大模型或 AI SDK；翻译前会在本地自动遮罩验证码与带参私密链接。',
              'Security note: No LLM/AI SDKs included; OTP codes and private parameterized links are masked locally before translation.'
            )}
          </p>
        </div>
      )}

      {/* 3. IMAP IDLE 心跳与垃圾箱巡检策略 */}
      <div className="pt-3.5 border-t border-slate-100 dark:border-tg-border">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="font-medium text-slate-800 dark:text-slate-200">
              {tr(
                'IMAP IDLE 心跳与垃圾箱巡检',
                'IMAP IDLE Keepalive & Spam Check'
              )}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {tr(
                '每 2 分钟无损检查 Spam/Junk 文件夹，防止误判遗漏验证码邮件',
                'Checks Spam/Junk folders every 2 min without altering unread status'
              )}
            </div>
          </div>
          <select
            value={settings.idle_keepalive_sec}
            onChange={(e) =>
              onPatchSettings({ idle_keepalive_sec: Number(e.target.value) })
            }
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input text-slate-900 dark:text-tg-text shrink-0"
          >
            <option value={55}>
              {tr('每 55 秒（推荐）', 'Every 55s (Recommended)')}
            </option>
            <option value={120}>{tr('每 2 分钟', 'Every 2 min')}</option>
            <option value={180}>{tr('每 3 分钟', 'Every 3 min')}</option>
          </select>
        </div>
      </div>
    </>
  );
};
