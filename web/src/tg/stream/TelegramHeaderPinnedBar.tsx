import React from 'react';
import { Bot, KeyRound, ShieldCheck } from 'lucide-react';
import type { ChatBubbleMessage, OTPBotSummary } from '../../api/client';
import { useI18n } from '../../i18n';

export interface FreshPinnedCandidate {
  msg: ChatBubbleMessage;
  remainingSec: number;
  platform: string;
}

interface TelegramHeaderPinnedBarProps {
  otpSummary?: OTPBotSummary;
  freshItems: FreshPinnedCandidate[];
  activeIndex: number;
  onCyclePin: () => void;
  onOpenMyBots: () => void;
}

function formatRemainingShort(sec: number, isEn: boolean): string {
  if (sec <= 0) return isEn ? '0s' : '0秒';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return isEn ? `${h}h ${m % 60}m` : `${h}小时${m % 60}分`;
  }
  if (m > 0) {
    return isEn ? `${m}m ${s}s` : `${m}m ${s}s`;
  }
  return `${s}s`;
}

/**
 * 复刻 Telegram HeaderPinnedMessage 多段竖线刻度巡航条：
 * 点击在当前会话有效期内的多条新鲜验证码间循环定位并闪烁高亮，右侧直达子 Bot 管理与隔离舱状态。
 */
export const TelegramHeaderPinnedBar: React.FC<TelegramHeaderPinnedBarProps> = ({
  otpSummary,
  freshItems,
  activeIndex,
  onCyclePin,
  onOpenMyBots,
}) => {
  const { tr, lang } = useI18n();
  const isEn = lang === 'en';
  const activeBotCount = otpSummary?.active_bot_count || 0;

  const safeIdx =
    freshItems.length > 0
      ? ((activeIndex % freshItems.length) + freshItems.length) %
        freshItems.length
      : 0;
  const current = freshItems[safeIdx] || null;
  const segmentCount = Math.min(Math.max(freshItems.length, 1), 5);

  return (
    <div className="tg-header-pinned-bar px-3.5 sm:px-5 py-1.5 bg-white/92 dark:bg-tg-panel/92 backdrop-blur-md border-b border-black/[0.07] dark:border-white/[0.08] flex items-center justify-between gap-3 shrink-0 z-15 select-none">
      {current ? (
        <button
          type="button"
          onClick={onCyclePin}
          title={tr(
            '点击循环跳转有效期内的新鲜验证码并闪烁定位',
            'Click to cycle through active unexpired OTPs'
          )}
          className="flex items-center gap-2.5 min-w-0 text-left group cursor-pointer"
        >
          {/* 多段竖线刻度轨道 */}
          <div className="flex flex-col gap-0.5 py-0.5 shrink-0">
            {Array.from({ length: segmentCount }).map((_, idx) => {
              const active = idx === safeIdx % segmentCount;
              return (
                <span
                  key={idx}
                  className={`w-[3px] rounded-full transition-all ${
                    segmentCount === 1
                      ? 'h-6'
                      : segmentCount === 2
                      ? 'h-3'
                      : 'h-1.5'
                  } ${
                    active
                      ? 'bg-emerald-500'
                      : 'bg-emerald-500/25 group-hover:bg-emerald-500/45'
                  }`}
                />
              );
            })}
          </div>

          <div className="min-w-0">
            <div className="text-[10.5px] font-semibold text-emerald-600 dark:text-emerald-400 truncate">
              {tr(
                `有效期内验证码 #${safeIdx + 1} / ${freshItems.length} · 点击循环定位`,
                `Fresh Active OTP #${safeIdx + 1} / ${freshItems.length} · Click to jump`
              )}
            </div>
            <div className="text-[12px] text-[#1d1d1f] dark:text-tg-text truncate tabular-nums">
              <strong className="font-mono font-bold mr-1.5">
                {current.msg.otp_code || tr('确认链接', 'Magic Link')}
              </strong>
              <span className="text-[#6e6e73] dark:text-tg-muted">
                · {current.platform} →{' '}
                {current.msg.to_address || current.msg.account_email}（
                {tr('剩余 ', '')}
                {formatRemainingShort(current.remainingSec, isEn)}
                {tr('', ' left')}）
              </span>
            </div>
          </div>
        </button>
      ) : (
        <div className="flex items-center gap-2 min-w-0 text-[11.5px] text-[#6e6e73] dark:text-tg-muted">
          <KeyRound className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          <span className="truncate">
            {tr(
              '当前暂无 10 分钟内到达的新鲜验证码 · 支持下方发送 /newbot 创建零正文 Agent 子 Bot',
              'No fresh OTPs in the last 10m · Send /newbot below to create a zero-content sub-bot'
            )}
          </span>
        </div>
      )}

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onOpenMyBots}
          title={tr(
            '在对话流内打开 @BotFather 子 Bot 管理卡片 (/mybots)',
            'Open in-stream @BotFather sub-bot manager (/mybots)'
          )}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/22 dark:hover:bg-tg-accent/32 dark:text-tg-accent-soft text-[11px] font-semibold transition-colors cursor-pointer"
        >
          <Bot className="w-3 h-3" />
          <span>
            {tr(
              `子 Bot 管理 (${activeBotCount})`,
              `Sub-Bots (${activeBotCount})`
            )}
          </span>
        </button>

        <span className="hidden xl:inline-flex items-center gap-1 px-2 py-1 rounded-full bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 text-[10.5px] font-medium">
          <ShieldCheck className="w-3 h-3 shrink-0" />
          <span>{tr('零 AI 读信隔离舱运行中', 'Zero-Content Airlock')}</span>
        </span>
      </div>
    </div>
  );
};
