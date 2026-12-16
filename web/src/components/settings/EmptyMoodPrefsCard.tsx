import React from 'react';
import { Sparkles, VolumeX } from 'lucide-react';
import { useEmptyMoodPrefs } from '../../hooks/useEmptyMoodPrefs';
import { useI18n } from '../../i18n';

/**
 * 外观设置中的「空态情绪陪伴」总开关：
 * - 开启（默认）：未打开邮件时，在时光问候、纸笺邮戳、陪伴小猫与呼吸时钟 4 种克制场景中随机轮换
 * - 关闭：回退到纯工具极简静默空态
 */
export const EmptyMoodPrefsCard: React.FC = () => {
  const { tr } = useI18n();
  const { enabled, setEnabled } = useEmptyMoodPrefs();

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
          <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {tr('阅读区空态情绪陪伴', 'Empty Stage Mood Companion')}
          </span>
        </div>
        <span className="text-[11px] text-slate-400 dark:text-slate-500">
          {tr('经典三栏 & TeleMail 同步', 'Classic & TeleMail')}
        </span>
      </div>

      <div className="rounded-xl bg-slate-50/90 dark:bg-tg-input/70 border border-slate-200/80 dark:border-tg-border p-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              {enabled
                ? tr('4 种情绪场景随机轮换', '4 Mood Scenes Rotating Randomly')
                : tr('极简静默模式', 'Minimal Quiet Mode')}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
              {tr(
                '未打开邮件时随机展示时光问候、纸笺邮戳、守信小猫或呼吸时钟；开启隐私屏蔽时自动隐藏未读数字。',
                'Randomly shows ambient greetings, postmark note, quiet cat or breathing clock when no email is open; auto-hides counts under Privacy Shield.'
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
                ? 'bg-tg-accent hover:bg-tg-accent-hover text-white shadow-2xs'
                : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 dark:bg-tg-elevated dark:hover:bg-tg-hover dark:text-slate-200 dark:border-white/[0.1]'
            }`}
          >
            {enabled ? (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                <span>{tr('已开启', 'On')}</span>
              </>
            ) : (
              <>
                <VolumeX className="w-3.5 h-3.5" />
                <span>{tr('已关闭', 'Off')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
