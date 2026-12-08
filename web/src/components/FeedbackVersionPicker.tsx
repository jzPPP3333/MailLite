import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, RotateCcw, Tag } from 'lucide-react';
import { api, type SystemVersionInfo } from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import {
  getCachedHostState,
  subscribeHostState,
  type HostState,
} from '../platform/bridge';
import {
  FEEDBACK_PLATFORM_ORDER,
  buildDefaultFeedbackVersionSelection,
  buildFeedbackVersionOptions,
  formatFeedbackEditionLabel,
  formatFeedbackPlatformLabel,
  formatFeedbackVersionCompactLabel,
  formatFeedbackVersionSummary,
  isFeedbackVersionCustomized,
  normalizeFeedbackVersionTag,
  type FeedbackEdition,
  type FeedbackPlatform,
  type FeedbackVersionSelection,
} from '../utils/officialFeedback';

let cachedSystemVersion: SystemVersionInfo | null = null;
let inflightSystemVersion: Promise<SystemVersionInfo | null> | null = null;

function fetchCachedSystemVersion(): Promise<SystemVersionInfo | null> {
  if (cachedSystemVersion) {
    return Promise.resolve(cachedSystemVersion);
  }
  if (!inflightSystemVersion) {
    inflightSystemVersion = api
      .getSystemVersion()
      .then((info) => {
        cachedSystemVersion = info;
        return info;
      })
      .catch(() => null)
      .finally(() => {
        inflightSystemVersion = null;
      });
  }
  return inflightSystemVersion;
}

export interface FeedbackVersionState {
  selection: FeedbackVersionSelection;
  detected: FeedbackVersionSelection;
  versionOptions: string[];
  isCustomized: boolean;
  setSelection: (next: FeedbackVersionSelection) => void;
  applyExternalSelection: (
    next: FeedbackVersionSelection | null | undefined
  ) => void;
  resetToDetected: () => void;
}

/**
 * 共享的官方反馈版本状态 Hook：
 * - 自动通过纯本地离线 `/api/system/version` 与桌面宿主状态探测当前版本、发行版与运行端；
 * - 未经用户手改前自动跟随探测结果刷新；一旦用户切换或从草稿恢复则完整保留。
 */
export function useFeedbackVersionState(
  initialSelection?: FeedbackVersionSelection | null
): FeedbackVersionState {
  const [sysInfo, setSysInfo] = useState<SystemVersionInfo | null>(
    () => cachedSystemVersion
  );
  const [hostState, setHostState] = useState<HostState>(() =>
    getCachedHostState()
  );

  useEffect(() => {
    let alive = true;
    if (!cachedSystemVersion) {
      void fetchCachedSystemVersion().then((info) => {
        if (alive && info) setSysInfo(info);
      });
    }
    const unsub = subscribeHostState((next) => {
      if (alive) setHostState(next);
    });
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  const detected = useMemo(
    () =>
      buildDefaultFeedbackVersionSelection(sysInfo, hostState, IS_LITE_EDITION),
    [sysInfo, hostState]
  );

  const [overrideSelection, setOverrideSelection] =
    useState<FeedbackVersionSelection | null>(() => initialSelection ?? null);

  const selection = overrideSelection ?? detected;

  const versionOptions = useMemo(
    () => buildFeedbackVersionOptions(detected.version),
    [detected.version]
  );

  const isCustomized = useMemo(
    () => isFeedbackVersionCustomized(selection, detected),
    [selection, detected]
  );

  const setSelection = useCallback((next: FeedbackVersionSelection) => {
    setOverrideSelection(next);
  }, []);

  const applyExternalSelection = useCallback(
    (next: FeedbackVersionSelection | null | undefined) => {
      setOverrideSelection(next ?? null);
    },
    []
  );

  const resetToDetected = useCallback(() => {
    setOverrideSelection(null);
  }, []);

  return {
    selection,
    detected,
    versionOptions,
    isCustomized,
    setSelection,
    applyExternalSelection,
    resetToDetected,
  };
}

export interface FeedbackVersionPickerProps {
  selection: FeedbackVersionSelection;
  detected: FeedbackVersionSelection;
  versionOptions: string[];
  onChange: (next: FeedbackVersionSelection) => void;
  onReset?: () => void;
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right' | 'center';
  size?: 'xs' | 'sm';
  className?: string;
}

interface PopoverPosition {
  left: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
  width: number;
}

const POPOVER_BASE_WIDTH = 296;
const POPOVER_ESTIMATED_HEIGHT = 315;
const VIEWPORT_MARGIN = 12;
const POPOVER_GAP = 8;

export const FeedbackVersionPicker: React.FC<FeedbackVersionPickerProps> = ({
  selection,
  detected,
  versionOptions,
  onChange,
  onReset,
  placement = 'top',
  align = 'right',
  size = 'xs',
  className = '',
}) => {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const [customInput, setCustomInput] = useState('');
  const [popoverPos, setPopoverPos] = useState<PopoverPosition | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const customized = isFeedbackVersionCustomized(selection, detected);
  const compactLabel = formatFeedbackVersionCompactLabel(selection, tr);
  const fullSummary = formatFeedbackVersionSummary(selection, tr);

  const isVersionInPresetList = useMemo(() => {
    const cur = normalizeFeedbackVersionTag(selection.version).toLowerCase();
    return versionOptions.some((v) => v.toLowerCase() === cur);
  }, [selection.version, versionOptions]);

  useEffect(() => {
    if (!open) return;
    if (!isVersionInPresetList && selection.version.trim()) {
      setCustomInput(selection.version.trim());
    } else {
      setCustomInput('');
    }
  }, [open, isVersionInPresetList, selection.version]);

  const updatePopoverPosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn || typeof window === 'undefined') return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(POPOVER_BASE_WIDTH, vw - VIEWPORT_MARGIN * 2);

    let left: number;
    if (align === 'left') {
      left = rect.left;
    } else if (align === 'center') {
      left = rect.left + rect.width / 2 - width / 2;
    } else {
      left = rect.right - width;
    }
    left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(left, vw - width - VIEWPORT_MARGIN)
    );

    const spaceAbove = rect.top - VIEWPORT_MARGIN - POPOVER_GAP;
    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN - POPOVER_GAP;
    const preferTop = placement === 'top';
    const useTop = preferTop
      ? spaceAbove >= POPOVER_ESTIMATED_HEIGHT || spaceAbove >= spaceBelow
      : spaceBelow < POPOVER_ESTIMATED_HEIGHT && spaceAbove > spaceBelow;

    if (useTop) {
      setPopoverPos({
        left,
        bottom: Math.max(VIEWPORT_MARGIN, vh - rect.top + POPOVER_GAP),
        maxHeight: Math.max(180, Math.min(420, spaceAbove)),
        width,
      });
    } else {
      setPopoverPos({
        left,
        top: Math.max(VIEWPORT_MARGIN, rect.bottom + POPOVER_GAP),
        maxHeight: Math.max(180, Math.min(420, spaceBelow)),
        width,
      });
    }
  }, [align, placement]);

  useLayoutEffect(() => {
    if (!open) {
      setPopoverPos(null);
      return;
    }
    updatePopoverPosition();
  }, [open, updatePopoverPosition]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (
        wrapRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        setOpen(false);
      }
    };
    const handleReposition = () => updatePopoverPosition();
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, {
      capture: true,
      passive: true,
    });
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, { capture: true });
    };
  }, [open, updatePopoverPosition]);

  const applyCustomVersion = () => {
    const normalized = normalizeFeedbackVersionTag(customInput);
    if (!normalized) return;
    onChange({
      ...selection,
      enabled: true,
      version: normalized,
    });
    setCustomInput('');
  };

  const handleSelectVersion = (ver: string) => {
    onChange({
      ...selection,
      enabled: true,
      version: ver,
    });
  };

  const handleSelectEdition = (edition: FeedbackEdition) => {
    onChange({
      ...selection,
      enabled: true,
      edition,
    });
  };

  const handleSelectPlatform = (platform: FeedbackPlatform) => {
    const matchesDetected = platform === detected.platform;
    onChange({
      ...selection,
      enabled: true,
      platform,
      arch: matchesDetected ? detected.arch : undefined,
      isCustomPlatform: !matchesDetected,
    });
  };

  const handleToggleEnabled = () => {
    onChange({
      ...selection,
      enabled: !selection.enabled,
      version: selection.version || detected.version,
    });
  };

  const triggerTooltip = selection.enabled
    ? tr(
        `反馈版本：${fullSummary}（点击切换版本或客户端形态）`,
        `Feedback version: ${fullSummary} (click to switch version or platform)`
      )
    : tr(
        '当前发送不附带版本信息（点击选择版本以协助精准定位）',
        'Version info omitted (click to attach version for faster triage)'
      );

  const triggerPaddingClass =
    size === 'sm' ? 'px-2.5 py-1 text-[11.5px]' : 'px-2.5 py-0.5 text-[11px]';

  const popoverNode =
    open && popoverPos && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={tr('选择反馈版本', 'Select feedback version')}
            data-feedback-version-popover="1"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              left: `${popoverPos.left}px`,
              top:
                popoverPos.top !== undefined
                  ? `${popoverPos.top}px`
                  : undefined,
              bottom:
                popoverPos.bottom !== undefined
                  ? `${popoverPos.bottom}px`
                  : undefined,
              width: `${popoverPos.width}px`,
              maxHeight: `${popoverPos.maxHeight}px`,
            }}
            className="z-[70] overflow-y-auto overscroll-contain p-3 rounded-2xl tg-mac-menu tg-pop-in text-left"
          >
            {/* 顶栏：标题 + 恢复本机 / 附带开关 */}
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-black/[0.06] dark:border-white/[0.08]">
              <span className="text-[12px] font-semibold text-[#1d1d1f] dark:text-white">
                {tr('反馈版本', 'Feedback Version')}
              </span>
              <div className="flex items-center gap-1.5">
                {customized && (
                  <button
                    type="button"
                    onClick={() => {
                      if (onReset) {
                        onReset();
                      } else {
                        onChange(detected);
                      }
                    }}
                    title={tr('恢复自动识别的本机版本', 'Reset to detected version')}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium text-[#6e6e73] hover:text-[#1d1d1f] hover:bg-black/[0.05] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    <span>{tr('本机', 'Reset')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleToggleEnabled}
                  aria-pressed={selection.enabled}
                  className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium transition-colors cursor-pointer ${
                    selection.enabled
                      ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft'
                      : 'bg-black/[0.06] text-[#6e6e73] dark:bg-white/[0.09] dark:text-tg-muted'
                  }`}
                >
                  {selection.enabled
                    ? tr('已附带', 'Attached')
                    : tr('不附带', 'Omitted')}
                </button>
              </div>
            </div>

            {selection.enabled ? (
              <div className="mt-2.5 space-y-2.5">
                {/* 1. 近期版本号（2 行 6 项） + 自定义版本输入 */}
                <div>
                  <div className="text-[10.5px] font-medium text-[#86868b] dark:text-tg-subtle mb-1.5">
                    {tr('版本号', 'Version')}
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {versionOptions.map((ver) => {
                      const isSelected =
                        normalizeFeedbackVersionTag(
                          selection.version
                        ).toLowerCase() === ver.toLowerCase();
                      const isDetectedVer =
                        normalizeFeedbackVersionTag(
                          detected.version
                        ).toLowerCase() === ver.toLowerCase();
                      return (
                        <button
                          key={ver}
                          type="button"
                          onClick={() => handleSelectVersion(ver)}
                          className={`px-2 py-1 rounded-lg text-[11px] font-mono font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer truncate ${
                            isSelected
                              ? 'bg-tg-accent text-white shadow-2xs'
                              : 'bg-black/[0.04] hover:bg-black/[0.08] text-[#1d1d1f] dark:bg-white/[0.06] dark:hover:bg-white/[0.12] dark:text-[#e5e5ea]'
                          }`}
                        >
                          <span className="truncate">{ver}</span>
                          {isDetectedVer && (
                            <span
                              className={`text-[9px] font-sans font-semibold shrink-0 ${
                                isSelected
                                  ? 'text-white/90'
                                  : 'text-tg-accent-ink dark:text-tg-accent-soft'
                              }`}
                            >
                              {tr('当前', 'Now')}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* 自定义版本号输入 */}
                  <div className="mt-1.5 flex items-center gap-1">
                    <input
                      type="text"
                      value={customInput}
                      onChange={(e) => setCustomInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) {
                          return;
                        }
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          applyCustomVersion();
                        }
                      }}
                      placeholder={
                        !isVersionInPresetList && selection.version
                          ? tr(
                              `当前自定义：${selection.version}`,
                              `Custom: ${selection.version}`
                            )
                          : tr('其他版本，如 v1.0.1', 'Other, e.g. v1.0.1')
                      }
                      className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-black/[0.04] dark:bg-white/[0.06] border border-black/[0.07] dark:border-white/[0.1] text-[11px] font-mono text-[#1d1d1f] dark:text-white placeholder:font-sans placeholder:text-[#8e8e93] outline-none focus:border-tg-accent"
                    />
                    <button
                      type="button"
                      disabled={!customInput.trim()}
                      onClick={applyCustomVersion}
                      title={tr('应用自定义版本', 'Apply custom version')}
                      className="px-2 py-1 rounded-lg bg-tg-accent hover:bg-tg-accent-hover disabled:opacity-40 text-white text-[11px] font-medium flex items-center justify-center transition-colors cursor-pointer disabled:cursor-default shrink-0"
                    >
                      <Check className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* 2. 发行版（Full / Lite） */}
                <div>
                  <div className="text-[10.5px] font-medium text-[#86868b] dark:text-tg-subtle mb-1.5">
                    {tr('发行版', 'Edition')}
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    {(['full', 'lite'] as const).map((ed) => {
                      const active = selection.edition === ed;
                      return (
                        <button
                          key={ed}
                          type="button"
                          onClick={() => handleSelectEdition(ed)}
                          className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/26 dark:text-white border border-tg-accent/35'
                              : 'bg-black/[0.04] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-tg-muted border border-transparent'
                          }`}
                        >
                          {formatFeedbackEditionLabel(ed, tr)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 3. 运行端 / 平台 */}
                <div>
                  <div className="text-[10.5px] font-medium text-[#86868b] dark:text-tg-subtle mb-1.5">
                    {tr('运行端', 'Platform')}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {FEEDBACK_PLATFORM_ORDER.map((plat) => {
                      const active = selection.platform === plat;
                      return (
                        <button
                          key={plat}
                          type="button"
                          onClick={() => handleSelectPlatform(plat)}
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/26 dark:text-white border border-tg-accent/35'
                              : 'bg-black/[0.04] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-tg-muted border border-transparent'
                          }`}
                        >
                          {formatFeedbackPlatformLabel(plat, tr)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 底部所见即所得预览 */}
                <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] text-[10.5px] leading-relaxed text-[#6e6e73] dark:text-tg-muted">
                  <span className="text-[#86868b] dark:text-tg-subtle">
                    {tr('发送时附带：', 'Will attach: ')}
                  </span>
                  <span className="font-mono text-[#1d1d1f] dark:text-tg-text break-words">
                    {fullSummary}
                  </span>
                </div>
              </div>
            ) : (
              <div className="mt-2.5 text-[11.5px] leading-relaxed text-[#6e6e73] dark:text-tg-muted">
                {tr(
                  '本次发送将不附带版本与运行环境信息。如需协助精准复现，可随时开启附带。',
                  'Version and platform details will not be included in this message. Re-enable anytime to help us pinpoint issues.'
                )}
              </div>
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={wrapRef} className={`relative inline-flex ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        data-feedback-version-trigger="1"
        onClick={() => setOpen((prev) => !prev)}
        title={triggerTooltip}
        aria-label={tr('选择反馈版本', 'Select feedback version')}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`inline-flex items-center gap-1 max-w-[180px] rounded-full font-medium transition-colors cursor-pointer select-none tabular-nums ${triggerPaddingClass} ${
          open
            ? 'bg-tg-accent/15 text-tg-accent-ink dark:bg-tg-accent/26 dark:text-white'
            : !selection.enabled
            ? 'bg-black/[0.035] hover:bg-black/[0.07] text-[#86868b] dark:bg-white/[0.05] dark:hover:bg-white/[0.1] dark:text-tg-subtle border border-dashed border-black/[0.12] dark:border-white/[0.16]'
            : customized
            ? 'bg-tg-accent/12 hover:bg-tg-accent/18 text-tg-accent-ink dark:bg-tg-accent/22 dark:hover:bg-tg-accent/30 dark:text-tg-accent-soft'
            : 'bg-black/[0.045] hover:bg-black/[0.08] text-[#3a3a3c] dark:bg-white/[0.075] dark:hover:bg-white/[0.12] dark:text-[#d8d8de]'
        }`}
      >
        <Tag className="w-3 h-3 shrink-0 opacity-80" />
        <span className="truncate">{compactLabel}</span>
        <ChevronDown
          className={`w-3 h-3 shrink-0 opacity-70 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {popoverNode}
    </div>
  );
};
