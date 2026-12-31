import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Columns3,
  Image as ImageIcon,
  Languages,
  LayoutPanelLeft,
  MessageSquare,
  MessageSquareText,
  RotateCcw,
} from 'lucide-react';
import type { SystemSettings } from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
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
import { EmptyMoodPrefsCard } from './EmptyMoodPrefsCard';
import { WallpaperPrefsCard } from './WallpaperPrefsCard';
import {
  SettingsDisclosureRow,
  SettingsGroup,
  SettingsRow,
  SettingsSegmented,
  SettingsToggle,
} from './SettingsUI';

export interface AppearancePrefsSectionProps {
  section?: 'appearance' | 'general-mail' | 'all';
  viewContext?: 'classic' | 'tg';
  settings: SystemSettings;
  highlightedAnchor?: string;
  onPatchSettings: (patch: Partial<SystemSettings>) => void;
  onSwitchView?: (target: 'tg' | 'classic') => void;
}

export const AppearancePrefsSection: React.FC<AppearancePrefsSectionProps> = ({
  section = 'all',
  viewContext,
  settings,
  highlightedAnchor,
  onPatchSettings,
  onSwitchView,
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

  const [thumbTuningOpen, setThumbTuningOpen] = useState(false);
  const [bubbleTuningOpen, setBubbleTuningOpen] = useState(false);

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

  const showAppearance = section === 'appearance' || section === 'all';
  const showGeneralMail = section === 'general-mail' || section === 'all';

  return (
    <div className="space-y-4">
      {showAppearance && (
        <>
          {/* 界面视图模式（按需懒加载：切换后自动记住为下次默认启动视图） */}
          {IS_LITE_EDITION && onSwitchView && (
            <SettingsGroup
              id="settings-appearance-view"
              highlighted={highlightedAnchor === 'settings-appearance-view'}
              title={tr('界面视图模式', 'Interface View Mode')}
              action={
                <span className="text-[11px] text-slate-400 dark:text-tg-faint">
                  {tr('随时可切换 · 支持 ⌘K', 'Switch anytime · ⌘K')}
                </span>
              }
            >
              <div data-settings-view-switcher="1" className="p-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-view-mode-opt="tg"
                  aria-pressed={resolvedViewContext === 'tg'}
                  onClick={() => {
                    if (resolvedViewContext !== 'tg') onSwitchView?.('tg');
                  }}
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                    resolvedViewContext === 'tg'
                      ? 'border-emerald-500/70 bg-emerald-50/70 dark:border-emerald-500/60 dark:bg-emerald-500/12 text-slate-900 dark:text-white'
                      : 'border-slate-200 dark:border-tg-border-strong bg-white hover:bg-slate-50 dark:bg-tg-input/70 dark:hover:bg-tg-hover text-slate-700 dark:text-tg-text'
                  }`}
                >
                  <MessageSquare className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold">
                      {tr('TeleMail 对话', 'TeleMail Chat')}
                    </span>
                    <span className="block text-[10.5px] text-slate-500 dark:text-tg-muted mt-0.5 leading-snug">
                      {tr('聚合验证码与对话流（默认）', 'OTP feed & chat stream')}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  data-view-mode-opt="classic"
                  aria-pressed={resolvedViewContext === 'classic'}
                  onClick={() => {
                    if (resolvedViewContext !== 'classic') onSwitchView?.('classic');
                  }}
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                    resolvedViewContext === 'classic'
                      ? 'border-emerald-500/70 bg-emerald-50/70 dark:border-emerald-500/60 dark:bg-emerald-500/12 text-slate-900 dark:text-white'
                      : 'border-slate-200 dark:border-tg-border-strong bg-white hover:bg-slate-50 dark:bg-tg-input/70 dark:hover:bg-tg-hover text-slate-700 dark:text-tg-text'
                  }`}
                >
                  <Columns3 className="w-4 h-4 mt-0.5 shrink-0 text-sky-600 dark:text-sky-400" />
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold">
                      {tr('经典三栏', 'Classic 3-Pane')}
                    </span>
                    <span className="block text-[10.5px] text-slate-500 dark:text-tg-muted mt-0.5 leading-snug">
                      {tr('传统多邮箱列表与正文分栏', 'Classic mailbox & list panes')}
                    </span>
                  </span>
                </button>
              </div>
            </SettingsGroup>
          )}

          <WallpaperPrefsCard
            highlighted={highlightedAnchor === 'settings-appearance-wallpaper'}
          />

          {/* 界面排版与空态陪伴 */}
          <SettingsGroup
            id="settings-appearance-layout"
            highlighted={highlightedAnchor === 'settings-appearance-layout'}
            title={tr('界面排版', 'Layout & Stage')}
            action={
              <span className="text-[11px] text-slate-400 dark:text-tg-faint font-mono">
                {resolvedViewContext === 'classic'
                  ? 'Alt+1 / 2'
                  : 'Alt+1 / 2 / 4 / 0'}
              </span>
            }
          >
            {resolvedViewContext === 'classic' ? (
              <div data-classic-layout-prefs-card="1">
                <SettingsRow
                  icon={<LayoutPanelLeft className="w-4 h-4" />}
                  title={tr('经典三栏布局风格', 'Classic 3-Pane Layout')}
                  description={(() => {
                    const cur =
                      CLASSIC_LAYOUT_OPTIONS.find(
                        (o) => o.key === classicLayoutStyle
                      ) || CLASSIC_LAYOUT_OPTIONS[0];
                    return tr(cur.descZh, cur.descEn);
                  })()}
                  control={
                    <SettingsSegmented
                      size="xs"
                      value={classicLayoutStyle}
                      onChange={setClassicLayoutStyle}
                      options={CLASSIC_LAYOUT_OPTIONS.map((opt) => ({
                        value: opt.key,
                        label: tr(opt.shortZh, opt.shortEn),
                      }))}
                    />
                  }
                />
                <div className="border-t border-slate-200/70 dark:border-tg-border/75">
                  <SettingsRow
                    title={tr('按场景自动切换布局', 'Auto Switch Layout')}
                    description={
                      classicAutoMode !== 'off'
                        ? (() => {
                            const curAuto =
                              CLASSIC_LAYOUT_AUTO_OPTIONS.find(
                                (o) => o.key === classicAutoMode
                              ) || CLASSIC_LAYOUT_AUTO_OPTIONS[0];
                            return tr(curAuto.descZh, curAuto.descEn);
                          })()
                        : tr('固定使用当前手动选择的风格', 'Keep manual layout style')
                    }
                    control={
                      <SettingsSegmented
                        size="xs"
                        value={classicAutoMode}
                        onChange={setClassicAutoMode}
                        options={CLASSIC_LAYOUT_AUTO_OPTIONS.map((opt) => ({
                          value: opt.key,
                          label: tr(opt.shortZh, opt.shortEn),
                        }))}
                      />
                    }
                  />
                </div>
              </div>
            ) : (
              <div>
                <SettingsRow
                  icon={<LayoutPanelLeft className="w-4 h-4" />}
                  title={tr('TeleMail 分栏交界衔接', 'TeleMail Pane Seam')}
                  description={(() => {
                    const cur =
                      TG_SEAM_OPTIONS.find((o) => o.key === seamStyle) ||
                      TG_SEAM_OPTIONS[0];
                    return tr(cur.descZh, cur.descEn);
                  })()}
                  control={
                    <SettingsSegmented
                      size="xs"
                      value={seamStyle}
                      onChange={setSeamStyle}
                      options={TG_SEAM_OPTIONS.map((opt) => ({
                        value: opt.key,
                        label: tr(opt.shortZh, opt.shortEn),
                      }))}
                    />
                  }
                />
                <div className="border-t border-slate-200/70 dark:border-tg-border/75">
                  <SettingsRow
                    title={tr('按场景自动切换衔接', 'Auto Switch Seam')}
                    description={
                      autoMode !== 'off'
                        ? (() => {
                            const curAuto =
                              TG_SEAM_AUTO_OPTIONS.find(
                                (o) => o.key === autoMode
                              ) || TG_SEAM_AUTO_OPTIONS[0];
                            return tr(curAuto.descZh, curAuto.descEn);
                          })()
                        : tr('固定使用当前手动选择的衔接风格', 'Keep manual seam style')
                    }
                    control={
                      <SettingsSegmented
                        size="xs"
                        value={autoMode}
                        onChange={setAutoMode}
                        options={TG_SEAM_AUTO_OPTIONS.map((opt) => ({
                          value: opt.key,
                          label: tr(opt.shortZh, opt.shortEn),
                        }))}
                      />
                    }
                  />
                </div>
              </div>
            )}

            {!IS_LITE_EDITION && <EmptyMoodPrefsCard />}
          </SettingsGroup>

          {/* 阅读显示尺寸（默认紧凑呈现快捷档位，按需展开滑块精调） */}
          <SettingsGroup
            id="settings-appearance-reading"
            highlighted={highlightedAnchor === 'settings-appearance-reading'}
            title={tr('阅读显示尺寸', 'Reading Density')}
          >
            <SettingsDisclosureRow
              icon={<ImageIcon className="w-4 h-4" />}
              title={tr('附件缩略图高度', 'Attachment Thumbnails')}
              description={tr(
                '图片与视频小图显示高度，点击仍可查看原图',
                'Thumbnail height in streams and headers'
              )}
              open={thumbTuningOpen}
              onToggleOpen={() => setThumbTuningOpen((v) => !v)}
              rightSlot={
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-slate-500 dark:text-tg-subtle tabular-nums hidden sm:inline">
                    {attachmentThumbHeight}px
                  </span>
                  <div className="inline-flex items-center bg-slate-200/75 dark:bg-tg-input p-0.5 rounded-lg">
                    {ATTACHMENT_THUMB_HEIGHT_PRESETS.map((preset) => {
                      const active = activeThumbPreset === preset.key;
                      const label =
                        preset.key === 'compact'
                          ? tr('紧凑', 'S')
                          : preset.key === 'standard'
                          ? tr('标准', 'M')
                          : tr('清晰', 'L');
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          onClick={() => setAttachmentThumbHeight(preset.height)}
                          title={`${label} (${preset.height}px)`}
                          className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                              : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              }
            >
              <div className="space-y-3">
                <div className="flex items-center gap-2.5">
                  <span className="text-[11px] text-slate-400 dark:text-tg-faint tabular-nums shrink-0">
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
                    className="flex-1 h-1.5 rounded-lg accent-tg-accent dark:accent-tg-accent-soft cursor-pointer"
                  />
                  <span className="text-[11px] text-slate-400 dark:text-tg-faint tabular-nums shrink-0">
                    {ATTACHMENT_THUMB_HEIGHT_MAX}px
                  </span>

                  <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-panel px-2 py-0.5 focus-within:border-tg-accent shrink-0">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={thumbHeightDraft}
                      onChange={(e) => {
                        const cleaned = e.target.value
                          .replace(/[^\d]/g, '')
                          .slice(0, 3);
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
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitThumbHeightDraft();
                          e.currentTarget.blur();
                        }
                      }}
                      aria-label={tr(
                        '缩略图高度像素值',
                        'Thumbnail height in pixels'
                      )}
                      className="w-8 bg-transparent text-right text-xs font-medium text-slate-800 dark:text-tg-text tabular-nums outline-none"
                    />
                    <span className="ml-0.5 text-[11px] text-slate-400 dark:text-tg-faint select-none">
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
                        `Reset (${ATTACHMENT_THUMB_HEIGHT_DEFAULT}px)`
                      )}
                      aria-label={tr('恢复默认高度', 'Reset default height')}
                      className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* 实时等比高度示意 */}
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
            </SettingsDisclosureRow>

            <SettingsDisclosureRow
              icon={<MessageSquareText className="w-4 h-4" />}
              title={tr('TeleMail 气泡最大高度', 'Message Bubble Max Height')}
              description={
                collapseLongBubbles
                  ? tr(
                      '超长邮件自动折叠并显示「展开全文」',
                      'Auto-collapse long bubbles with an expand button'
                    )
                  : tr(
                      '已开启默认展开完整正文，不按高度自动折叠',
                      'Always renders full message body without height collapse'
                    )
              }
              open={bubbleTuningOpen}
              onToggleOpen={() => setBubbleTuningOpen((v) => !v)}
              rightSlot={
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-mono text-slate-500 dark:text-tg-subtle tabular-nums hidden sm:inline">
                    {collapseLongBubbles
                      ? `${bubbleMaxHeight}px`
                      : tr('全展开', 'Full')}
                  </span>
                  <div className="inline-flex items-center bg-slate-200/75 dark:bg-tg-input p-0.5 rounded-lg">
                    {BUBBLE_MAX_HEIGHT_PRESETS.map((preset) => {
                      const active =
                        collapseLongBubbles &&
                        activeBubbleHeightPreset === preset.key;
                      const label =
                        preset.key === 'compact'
                          ? tr('小', 'S')
                          : preset.key === 'standard'
                          ? tr('中', 'M')
                          : tr('大', 'L');
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          onClick={() => {
                            if (!collapseLongBubbles)
                              setCollapseLongBubbles(true);
                            setBubbleMaxHeight(preset.height);
                          }}
                          title={`${label} (${preset.height}px)`}
                          className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                              : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              }
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[12px] text-slate-700 dark:text-tg-text">
                    {tr(
                      '默认展开完整正文（关闭自动折叠）',
                      'Always expand full body (disable auto-collapse)'
                    )}
                  </span>
                  <SettingsToggle
                    checked={!collapseLongBubbles}
                    ariaLabel={tr('默认展开完整正文', 'Always expand full body')}
                    onChange={(expandAll) => setCollapseLongBubbles(!expandAll)}
                  />
                </div>

                <div
                  className={`flex items-center gap-2.5 transition-opacity ${
                    collapseLongBubbles ? '' : 'opacity-45'
                  }`}
                >
                  <span className="text-[11px] text-slate-400 dark:text-tg-faint tabular-nums shrink-0">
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
                    className="flex-1 h-1.5 rounded-lg accent-tg-accent dark:accent-tg-accent-soft cursor-pointer disabled:cursor-not-allowed"
                  />
                  <span className="text-[11px] text-slate-400 dark:text-tg-faint tabular-nums shrink-0">
                    {BUBBLE_MAX_HEIGHT_MAX}px
                  </span>

                  <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-panel px-2 py-0.5 focus-within:border-tg-accent shrink-0">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={bubbleHeightDraft}
                      disabled={!collapseLongBubbles}
                      onChange={(e) => {
                        const cleaned = e.target.value
                          .replace(/[^\d]/g, '')
                          .slice(0, 4);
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
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitBubbleHeightDraft();
                          e.currentTarget.blur();
                        }
                      }}
                      aria-label={tr(
                        '气泡最大高度像素值',
                        'Bubble max height in pixels'
                      )}
                      className="w-10 bg-transparent text-right text-xs font-medium text-slate-800 dark:text-tg-text tabular-nums outline-none disabled:cursor-not-allowed"
                    />
                    <span className="ml-0.5 text-[11px] text-slate-400 dark:text-tg-faint select-none">
                      px
                    </span>
                  </div>

                  {collapseLongBubbles &&
                    bubbleMaxHeight !== BUBBLE_MAX_HEIGHT_DEFAULT && (
                      <button
                        type="button"
                        onClick={() =>
                          setBubbleMaxHeight(BUBBLE_MAX_HEIGHT_DEFAULT)
                        }
                        title={tr(
                          `恢复默认 (${BUBBLE_MAX_HEIGHT_DEFAULT}px)`,
                          `Reset (${BUBBLE_MAX_HEIGHT_DEFAULT}px)`
                        )}
                        aria-label={tr(
                          '恢复默认气泡高度',
                          'Reset default bubble height'
                        )}
                        className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                </div>
              </div>
            </SettingsDisclosureRow>
          </SettingsGroup>
        </>
      )}

      {showGeneralMail && (
        <>
          {!IS_LITE_EDITION && (
            <SettingsGroup
              id="settings-general-translate"
              highlighted={highlightedAnchor === 'settings-general-translate'}
              title={tr('外文翻译与隐私', 'Translation & Privacy')}
              footer={tr(
                '不含大模型或 AI SDK；在线翻译前会在本地自动遮罩验证码与带参私密链接。',
                'No LLM/AI SDKs included; OTP codes and parameterized private links are masked locally before translation.'
              )}
            >
              <SettingsRow
                icon={<Languages className="w-4 h-4" />}
                title={tr('禁用在线翻译', 'Disable Online Translation')}
                description={tr(
                  '纯本地运行，不向 Google Translate 发起任何外部请求',
                  'Local-only mode without sending requests to Google Translate'
                )}
                control={
                  <SettingsToggle
                    checked={Boolean(settings.disable_online_translate)}
                    ariaLabel={tr('禁用在线翻译', 'Disable Online Translation')}
                    onChange={(next) =>
                      onPatchSettings({ disable_online_translate: next })
                    }
                  />
                }
              />

              {!settings.disable_online_translate && (
                <SettingsRow
                  title={tr('后台预翻译外文邮件', 'Background Pre-Translation')}
                  description={tr(
                    '仅预翻译普通外文邮件，验证码与密码重置邮件自动跳过',
                    'Pre-translate regular foreign mail; OTP & password reset mails are skipped'
                  )}
                  control={
                    <SettingsToggle
                      checked={Boolean(settings.auto_pretranslate)}
                      ariaLabel={tr(
                        '后台预翻译外文邮件',
                        'Background Pre-Translation'
                      )}
                      onChange={(next) =>
                        onPatchSettings({ auto_pretranslate: next })
                      }
                    />
                  }
                />
              )}
            </SettingsGroup>
          )}

          <SettingsGroup
            id="settings-general-sync"
            highlighted={highlightedAnchor === 'settings-general-sync'}
            title={tr('收信与同步', 'Mail Sync')}
          >
            <SettingsRow
              icon={<Clock className="w-4 h-4" />}
              title={tr('IMAP IDLE 保活与垃圾箱巡检', 'IMAP IDLE Keepalive')}
              description={tr(
                '每 2 分钟无损巡检 Spam/Junk，避免误判遗漏验证码邮件',
                'Checks Spam/Junk every 2 min without altering unread status'
              )}
              control={
                <select
                  value={settings.idle_keepalive_sec}
                  onChange={(e) =>
                    onPatchSettings({
                      idle_keepalive_sec: Number(e.target.value),
                    })
                  }
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200/90 dark:border-tg-border-strong bg-white dark:bg-tg-input text-slate-800 dark:text-tg-text text-xs outline-none focus:border-tg-accent shrink-0"
                >
                  <option value={55}>
                    {tr('每 55 秒（推荐）', 'Every 55s (Recommended)')}
                  </option>
                  <option value={120}>{tr('每 2 分钟', 'Every 2 min')}</option>
                  <option value={180}>{tr('每 3 分钟', 'Every 3 min')}</option>
                </select>
              }
            />
          </SettingsGroup>

          {IS_LITE_EDITION && (
            <SettingsGroup
              id="settings-general-clipboard"
              highlighted={highlightedAnchor === 'settings-general-clipboard'}
              title={tr('剪贴板清理', 'Clipboard Cleanup')}
            >
              <SettingsRow
                icon={<Clock className="w-4 h-4" />}
                title={tr(
                  '自动复制验证码后清空剪贴板',
                  'Clear clipboard after auto-copying OTP'
                )}
                description={tr(
                  '倒计时结束后自动清空系统剪贴板，避免验证码长期残留',
                  'Automatically clear clipboard after the countdown to avoid OTP residue'
                )}
                control={
                  <SettingsSegmented
                    size="xs"
                    value={String(settings.clipboard_clear_sec ?? 60)}
                    onChange={(next) =>
                      onPatchSettings({ clipboard_clear_sec: Number(next) })
                    }
                    options={[
                      { value: '0', label: tr('不自动清空', 'Never') },
                      { value: '30', label: tr('30 秒', '30s') },
                      { value: '60', label: tr('60 秒（默认）', '60s (default)') },
                      { value: '90', label: tr('90 秒', '90s') },
                    ]}
                  />
                }
              />
            </SettingsGroup>
          )}
        </>
      )}
    </div>
  );
};
