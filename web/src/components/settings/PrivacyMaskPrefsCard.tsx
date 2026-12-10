import React from 'react';
import { Eye, EyeOff, Shield } from 'lucide-react';
import { usePrivacyMask } from '../../hooks/usePrivacyMask';
import { useI18n } from '../../i18n';

/**
 * 外观设置中的「隐私屏蔽（截屏与录屏）」配置卡：
 * - 一键开关（同步全局快捷键 Alt+P）
 * - 屏蔽范围：全部内容 / 仅身份与验证码
 * - 遮蔽风格：柔雾模糊 / 安全涂抹
 * - 进阶选项：悬停临时清晰（默认关闭防录屏误泄密）、隐藏底部浮标（纯净无水印录屏）
 */
export const PrivacyMaskPrefsCard: React.FC = () => {
  const { tr } = useI18n();
  const {
    enabled,
    scope,
    style,
    hoverPeek,
    hideIndicator,
    setEnabled,
    setScope,
    setStyle,
    setHoverPeek,
    setHideIndicator,
  } = usePrivacyMask();

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5">
          <Shield className="w-3.5 h-3.5 text-emerald-500" />
          <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {tr('隐私屏蔽（截屏与录屏）', 'Privacy Shield (Share & Record)')}
          </span>
        </div>
        <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">
          Alt+P / Alt+Shift+P
        </span>
      </div>

      <div className="rounded-xl bg-slate-50/90 dark:bg-tg-input/70 border border-slate-200/80 dark:border-tg-border p-3 space-y-2.5">
        {/* 总开关行 */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              {enabled
                ? tr('隐私屏蔽已开启', 'Privacy Shield Active')
                : tr('开启隐私屏蔽', 'Enable Privacy Shield')}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
              {tr(
                '一键遮蔽邮箱地址、发件人、验证码及邮件内容，便于安全截屏或录屏分享。',
                'Mask email addresses, senders, OTP codes and message content for safe screenshots & screen recordings.'
              )}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            onClick={() => setEnabled(!enabled)}
            className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              enabled
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-2xs'
                : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 dark:bg-tg-elevated dark:hover:bg-tg-hover dark:text-slate-200 dark:border-white/[0.1]'
            }`}
          >
            {enabled ? (
              <>
                <EyeOff className="w-3.5 h-3.5" />
                <span>{tr('已开启', 'On')}</span>
              </>
            ) : (
              <>
                <Eye className="w-3.5 h-3.5" />
                <span>{tr('未开启', 'Off')}</span>
              </>
            )}
          </button>
        </div>

        {/* 屏蔽范围 + 遮蔽风格 */}
        <div className="pt-2 border-t border-slate-200/70 dark:border-tg-border/70 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
              {tr('屏蔽范围', 'Mask Scope')}
            </span>
            <div className="grid grid-cols-2 bg-slate-200/70 dark:bg-tg-panel/90 p-0.5 rounded-lg gap-0.5">
              <button
                type="button"
                onClick={() => setScope('full')}
                aria-pressed={scope === 'full'}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  scope === 'full'
                    ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {tr('全部内容', 'Full Content')}
              </button>
              <button
                type="button"
                onClick={() => setScope('identity')}
                aria-pressed={scope === 'identity'}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  scope === 'identity'
                    ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {tr('仅身份与验证码', 'Identity & OTP')}
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-300">
              {tr('遮蔽风格', 'Mask Style')}
            </span>
            <div className="grid grid-cols-2 bg-slate-200/70 dark:bg-tg-panel/90 p-0.5 rounded-lg gap-0.5">
              <button
                type="button"
                onClick={() => setStyle('blur')}
                aria-pressed={style === 'blur'}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  style === 'blur'
                    ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {tr('柔雾模糊', 'Soft Blur')}
              </button>
              <button
                type="button"
                onClick={() => setStyle('redact')}
                aria-pressed={style === 'redact'}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  style === 'redact'
                    ? 'bg-white text-slate-900 dark:bg-tg-elevated dark:text-white shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {tr('安全涂抹', 'Solid Redact')}
              </button>
            </div>
          </div>
        </div>

        {/* 细节勾选：悬停清晰（默认关）+ 隐藏底部胶囊（无痕录屏） */}
        <div className="pt-2 border-t border-slate-200/70 dark:border-tg-border/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hoverPeek}
              onChange={(e) => setHoverPeek(e.target.checked)}
              className="rounded border-slate-300 dark:border-white/20 text-tg-accent focus:ring-tg-accent/40 cursor-pointer"
            />
            <span>
              {tr('鼠标悬停时临时清晰（录屏建议关闭）', 'Reveal on hover (keep off while recording)')}
            </span>
          </label>

          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hideIndicator}
              onChange={(e) => setHideIndicator(e.target.checked)}
              className="rounded border-slate-300 dark:border-white/20 text-tg-accent focus:ring-tg-accent/40 cursor-pointer"
            />
            <span>
              {tr('隐藏底部状态浮标', 'Hide bottom status pill')}
            </span>
          </label>
        </div>
      </div>
    </div>
  );
};
