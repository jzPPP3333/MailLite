import React from 'react';
import { ChevronRight } from 'lucide-react';

/**
 * 系统设置统一分组容器：
 * - 顶部克制的分组小标题（与右侧可选补充标签）
 * - 统一表面材质 + 1px 发丝线分隔行，消除卡片套卡片的视觉噪音
 */
export const SettingsGroup: React.FC<{
  id?: string;
  title?: React.ReactNode;
  action?: React.ReactNode;
  footer?: React.ReactNode;
  highlighted?: boolean;
  children: React.ReactNode;
}> = ({ id, title, action, footer, highlighted = false, children }) => {
  return (
    <section
      id={id}
      data-settings-group={id}
      className="space-y-1.5 scroll-mt-4"
    >
      {(title || action) && (
        <div className="flex items-center justify-between gap-2 px-1">
          {title ? (
            <h4 className="text-[11.5px] font-semibold tracking-[0.01em] text-slate-500 dark:text-tg-subtle">
              {title}
            </h4>
          ) : (
            <span />
          )}
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}

      <div
        className={`rounded-xl border bg-slate-50/75 dark:bg-tg-canvas/60 divide-y divide-slate-200/70 dark:divide-tg-border/75 transition-all duration-300 ${
          highlighted
            ? 'border-tg-accent/70 ring-2 ring-tg-accent/20 dark:border-tg-accent-soft/70 dark:ring-tg-accent-soft/20'
            : 'border-slate-200/80 dark:border-tg-border'
        }`}
      >
        {children}
      </div>

      {footer && (
        <div className="px-1 text-[11px] text-slate-500 dark:text-tg-muted leading-relaxed">
          {footer}
        </div>
      )}
    </section>
  );
};

/**
 * 标准设置行：左侧标题 + 一行简短说明，右侧放控件（开关 / 分段 / 下拉 / 按钮）
 */
export const SettingsRow: React.FC<{
  id?: string;
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  control?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}> = ({ id, icon, title, description, badge, control, children, className = '' }) => {
  return (
    <div id={id} className={`px-3.5 py-2.5 ${className}`}>
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          {icon && (
            <span className="mt-0.5 text-slate-500 dark:text-tg-muted shrink-0">
              {icon}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[12.5px] font-medium text-slate-800 dark:text-tg-text leading-snug">
                {title}
              </span>
              {badge}
            </div>
            {description && (
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-tg-muted leading-relaxed">
                {description}
              </div>
            )}
          </div>
        </div>
        {control && <div className="shrink-0 flex items-center gap-2">{control}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
};

/**
 * 统一原生质感拨动开关（替代散落的 checkbox 与矩形按钮开关）
 */
export const SettingsToggle: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}> = ({ checked, onChange, disabled = false, ariaLabel }) => {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full transition-colors duration-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tg-accent/40 ${
        checked
          ? 'bg-tg-accent dark:bg-tg-accent-soft'
          : 'bg-slate-300/90 dark:bg-slate-600/80'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-[16px] w-[16px] rounded-full bg-white shadow-xs transition-transform duration-200 ${
          checked ? 'translate-x-[18px]' : 'translate-x-[2px]'
        }`}
      />
    </button>
  );
};

/**
 * 统一轻量化状态胶囊（克制语义色，避免大面积鲜艳色块）
 */
export const SettingsBadge: React.FC<{
  tone?: 'neutral' | 'accent' | 'success' | 'warning';
  children: React.ReactNode;
}> = ({ tone = 'neutral', children }) => {
  const toneCls =
    tone === 'success'
      ? 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300'
      : tone === 'accent'
      ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/22 dark:text-tg-accent-soft'
      : tone === 'warning'
      ? 'bg-amber-500/15 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300'
      : 'bg-slate-200/75 text-slate-600 dark:bg-white/[0.08] dark:text-tg-muted';

  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium leading-none ${toneCls}`}
    >
      {children}
    </span>
  );
};

/**
 * 渐进式披露折叠行：默认仅占紧凑一行并展示当前状态，展开后露出二级表单或参数调节
 */
export const SettingsDisclosureRow: React.FC<{
  id?: string;
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  summary?: React.ReactNode;
  badge?: React.ReactNode;
  rightSlot?: React.ReactNode;
  open: boolean;
  onToggleOpen: () => void;
  children: React.ReactNode;
}> = ({
  id,
  icon,
  title,
  description,
  summary,
  badge,
  rightSlot,
  open,
  onToggleOpen,
  children,
}) => {
  return (
    <div id={id} className="px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggleOpen}
          className="flex items-start gap-2.5 min-w-0 flex-1 text-left cursor-pointer group"
        >
          <ChevronRight
            className={`w-3.5 h-3.5 mt-[3px] text-slate-400 group-hover:text-slate-600 dark:text-tg-faint dark:group-hover:text-tg-text shrink-0 transition-transform duration-200 ${
              open ? 'rotate-90' : ''
            }`}
          />
          {icon && (
            <span className="mt-0.5 text-slate-500 dark:text-tg-muted shrink-0">
              {icon}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[12.5px] font-medium text-slate-800 dark:text-tg-text leading-snug">
                {title}
              </span>
              {badge}
            </div>
            {description && (
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-tg-muted leading-relaxed">
                {description}
              </div>
            )}
          </div>
        </button>

        <div className="shrink-0 flex items-center gap-2.5">
          {summary && (
            <span className="text-[11px] text-slate-500 dark:text-tg-subtle max-w-[160px] truncate">
              {summary}
            </span>
          )}
          {rightSlot}
        </div>
      </div>

      <div data-open={open ? 'true' : 'false'} className="classic-fold-grid">
        <div inert={!open ? true : undefined} className="classic-fold-clip">
          <div className="pt-3 mt-3 border-t border-slate-200/65 dark:border-tg-border/75">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * 统一紧凑分段选择器
 */
export function SettingsSegmented<T extends string>({
  value,
  options,
  onChange,
  size = 'sm',
}: {
  value: T;
  options: Array<{ value: T; label: React.ReactNode; title?: string }>;
  onChange: (next: T) => void;
  size?: 'xs' | 'sm';
}) {
  return (
    <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/75 dark:bg-tg-input border border-black/[0.04] dark:border-white/[0.06]">
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            title={opt.title}
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={`rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
              size === 'xs' ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-[11.5px]'
            } ${
              active
                ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 统一表单输入框样式
 */
export const SETTINGS_INPUT_CLS =
  'w-full px-2.5 py-1.5 rounded-lg border border-slate-200/90 dark:border-tg-border-strong bg-white dark:bg-tg-input text-slate-900 dark:text-tg-text text-xs placeholder:text-slate-400 dark:placeholder:text-tg-faint focus:border-tg-accent dark:focus:border-tg-accent-soft outline-none transition-colors';

/**
 * 统一次级操作按钮样式
 */
export const SETTINGS_BTN_SECONDARY_CLS =
  'inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200/90 dark:border-tg-border-strong bg-white hover:bg-slate-50 dark:bg-tg-elevated dark:hover:bg-tg-hover text-slate-700 dark:text-tg-text text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed mh-pressable';
