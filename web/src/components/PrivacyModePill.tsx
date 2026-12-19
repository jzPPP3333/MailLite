import React from 'react';
import { Eye, EyeOff, Shield, Sparkles, X } from 'lucide-react';
import { AnimatedFloatingPresence } from '../hooks/useAnimeMotion';
import { usePrivacyMask } from '../hooks/usePrivacyMask';
import { useI18n } from '../i18n';
import { triggerMicroFeedback } from '../utils/animeMotion';

/**
 * 隐私屏蔽激活时的底部极简微胶囊：
 * - 开启/关闭或隐藏提示条时通过 AnimatedFloatingPresence 执行双向合成器弹簧进退场，关闭落定后彻底卸载 DOM；
 * - 支持一键切换「全部屏蔽 / 仅遮身份」、「柔雾模糊 / 安全涂抹」、隐藏此胶囊（无痕录屏）或退出屏蔽。
 */
export const PrivacyModePill: React.FC = () => {
  const { tr } = useI18n();
  const {
    enabled,
    scope,
    style,
    hideIndicator,
    setEnabled,
    cycleScope,
    toggleStyle,
    setHideIndicator,
  } = usePrivacyMask();

  const visible = enabled && !hideIndicator;

  return (
    <AnimatedFloatingPresence
      show={visible}
      kind="toast-bottom"
      role="status"
      ariaLive="polite"
      className="fixed bottom-3.5 left-1/2 -translate-x-1/2 z-[120] pointer-events-auto select-none desktop-no-drag"
    >
      <div className="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-1 rounded-full bg-slate-900/86 dark:bg-[#1c1c1e]/90 text-white backdrop-blur-xl border border-white/15 shadow-[0_10px_30px_rgba(15,23,42,0.28)] text-[11px]">
        <span className="inline-flex items-center gap-1.5 font-medium text-white/95 pr-1">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]" />
          <Shield className="w-3.5 h-3.5 text-emerald-300" />
          <span>{tr('隐私屏蔽', 'Privacy Shield')}</span>
        </span>

        <span className="w-px h-3 bg-white/15" aria-hidden="true" />

        <button
          type="button"
          onClick={(e) => {
            triggerMicroFeedback(e.currentTarget, 'gentle');
            cycleScope();
          }}
          title={tr(
            '切换屏蔽范围（Alt+Shift+P）：全部内容 / 仅身份与验证码',
            'Switch scope (Alt+Shift+P): Full / Identity & OTP only'
          )}
          className="mh-pressable px-2 py-0.5 rounded-full text-[11px] font-medium text-white/85 hover:text-white hover:bg-white/12 cursor-pointer"
        >
          {scope === 'full'
            ? tr('全部内容', 'Full Mask')
            : tr('仅遮身份', 'Identity Only')}
        </button>

        <button
          type="button"
          onClick={(e) => {
            triggerMicroFeedback(e.currentTarget, 'gentle');
            toggleStyle();
          }}
          title={tr(
            '切换遮蔽风格：柔雾模糊 / 安全涂抹',
            'Switch style: Soft Blur / Solid Redact'
          )}
          className="mh-pressable inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium text-white/85 hover:text-white hover:bg-white/12 cursor-pointer"
        >
          <Sparkles className="w-3 h-3 text-sky-300" />
          <span>
            {style === 'blur'
              ? tr('柔雾', 'Blur')
              : tr('涂抹', 'Redact')}
          </span>
        </button>

        <span className="w-px h-3 bg-white/15" aria-hidden="true" />

        <button
          type="button"
          onClick={() => setHideIndicator(true)}
          title={tr(
            '隐藏此提示条（用于无痕录屏，随时按 Alt+P 关闭隐私屏蔽）',
            'Hide this pill for clean recording (press Alt+P anytime to exit)'
          )}
          aria-label={tr('隐藏提示条', 'Hide indicator')}
          className="mh-pressable p-1 rounded-full text-white/65 hover:text-white hover:bg-white/12 cursor-pointer"
        >
          <EyeOff className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => setEnabled(false)}
          title={tr('退出隐私屏蔽（Alt+P）', 'Exit Privacy Shield (Alt+P)')}
          aria-label={tr('退出隐私屏蔽', 'Exit Privacy Shield')}
          className="mh-pressable inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-white/12 hover:bg-white/22 text-white font-medium cursor-pointer"
        >
          <Eye className="w-3 h-3" />
          <span>{tr('退出', 'Exit')}</span>
          <X className="w-3 h-3 opacity-70" />
        </button>
      </div>
    </AnimatedFloatingPresence>
  );
};
