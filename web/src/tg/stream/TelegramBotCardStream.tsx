import React from 'react';
import { Bot, Check, Copy, KeyRound, ShieldCheck } from 'lucide-react';
import { copyText, type BotInteractCard } from '../../api/client';
import { useI18n } from '../../i18n';
import { TelegramInlineButtons } from './TelegramInlineButtons';

export interface BotStreamEntry {
  id: string;
  userCommand?: string;
  sentAt: string;
  card: BotInteractCard;
}

interface TelegramBotInfoWelcomeCardProps {
  onTriggerCommand: (cmd: string) => void;
}

/**
 * 复刻 Telegram BotInfo 流顶居中毛玻璃说明卡（含可点击蓝色 /command 实体）
 */
export const TelegramBotInfoWelcomeCard: React.FC<
  TelegramBotInfoWelcomeCardProps
> = ({ onTriggerCommand }) => {
  const { tr } = useI18n();

  const renderCmdLink = (cmd: string) => (
    <button
      type="button"
      onClick={() => onTriggerCommand(cmd)}
      className="font-mono font-semibold text-tg-accent hover:underline cursor-pointer mx-0.5"
    >
      {cmd}
    </button>
  );

  return (
    <div className="tg-stream-surface-card max-w-xl mx-auto my-2 rounded-[16px] bg-white/92 dark:bg-tg-bubble-in/95 backdrop-blur-md border border-black/[0.07] dark:border-white/[0.09] px-4 py-3 shadow-2xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-[13px] font-bold text-[#1d1d1f] dark:text-tg-text">
          <Bot className="w-4 h-4 text-emerald-500 shrink-0" />
          <span>{tr('这个机器人能做什么？', 'What can this bot do?')}</span>
        </div>
        <span className="px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 text-[10.5px] font-semibold">
          {tr('零大模型 · 纯本地引擎', 'Zero LLM · Pure Local Engine')}
        </span>
      </div>

      <p className="mt-1.5 text-[12px] leading-relaxed text-[#6e6e73] dark:text-tg-muted">
        {tr('自动聚合全邮箱验证码与确认链接，支持', 'Aggregates OTPs & magic links locally. Supports')}
        {renderCmdLink('/fresh')}
        {tr('筛有效鲜码、', 'for active codes,')}
        {renderCmdLink('/newbot')}
        {tr('创建零正文 Agent 子 Bot 令牌、', 'to create zero-content sub-bots,')}
        {renderCmdLink('/mybots')}
        {tr('原地卡片管理白名单与令牌、', 'for in-place management,')}
        {renderCmdLink('/audit')}
        {tr('审计调用、', 'for audit logs, and')}
        {renderCmdLink('/test')}
        {tr('离线诊断规则。', 'to diagnose rules.')}
      </p>
    </div>
  );
};

interface TelegramBotCardStreamProps {
  entries: BotStreamEntry[];
  pendingCallbackKey: string | null;
  onCallback: (cardId: string, callbackData: string) => void;
  onToast?: (msg: string) => void;
}

export const TelegramBotCardStream: React.FC<TelegramBotCardStreamProps> = ({
  entries,
  pendingCallbackKey,
  onCallback,
  onToast,
}) => {
  const { tr } = useI18n();
  const [copiedCodeId, setCopiedCodeId] = React.useState<string | null>(null);

  if (entries.length === 0) return null;

  const handleCopyCodeBlock = async (id: string, code: string) => {
    await copyText(code);
    setCopiedCodeId(id);
    onToast?.(tr('✓ 已复制命令到剪贴板', '✓ Command copied to clipboard'));
    window.setTimeout(() => {
      setCopiedCodeId((prev) => (prev === id ? null : prev));
    }, 1800);
  };

  return (
    <div className="space-y-3.5 pt-1">
      {entries.map((entry) => {
        const { card } = entry;
        return (
          <div key={entry.id} id={`bot-entry-${card.id}`} className="space-y-2">
            {/* 用户发出的斜杠命令右侧气泡 */}
            {entry.userCommand && (
              <div className="flex justify-end">
                <div className="max-w-[78%] rounded-[16px] rounded-br-[5px] bg-tg-accent text-white px-3.5 py-1.5 text-[13px] font-mono shadow-2xs flex items-baseline gap-2">
                  <span className="break-all">{entry.userCommand}</span>
                  <span className="text-[10px] opacity-80 font-sans shrink-0 tabular-nums">
                    {entry.sentAt} ✓✓
                  </span>
                </div>
              </div>
            )}

            {/* Bot 响应卡片（支持 @BotFather editMessageText 原地单卡片切换，零刷屏） */}
            <div className="flex items-end justify-start gap-2 max-w-full">
              <div className="w-6.5 h-6.5 mb-0.5 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-2xs shrink-0">
                <KeyRound className="w-3.5 h-3.5" />
              </div>

              <div className="w-full max-w-[580px]">
                <div className="rounded-[18px] bg-tg-bubble-in-light dark:bg-tg-bubble-in border border-black/[0.06] dark:border-white/[0.08] px-4 py-3 space-y-2.5 shadow-2xs">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[13.5px] font-bold text-[#1d1d1f] dark:text-tg-text">
                      {card.title}
                    </span>
                    {card.badge && (
                      <span className="px-2 py-0.5 rounded-full bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/22 dark:text-tg-accent-soft text-[10.5px] font-semibold">
                        {card.badge}
                      </span>
                    )}
                  </div>

                  {card.airlock_note && (
                    <div className="rounded-xl bg-emerald-500/8 dark:bg-emerald-500/13 border border-emerald-500/25 px-3 py-2 text-[11.5px] leading-relaxed text-emerald-800 dark:text-emerald-200 flex items-start gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      <span>{card.airlock_note}</span>
                    </div>
                  )}

                  {card.kv_rows && card.kv_rows.length > 0 && (
                    <div className="divide-y divide-black/[0.06] dark:divide-white/[0.07] text-[12px]">
                      {card.kv_rows.map((row, idx) => {
                        const valCls =
                          row.highlight === 'code'
                            ? 'font-mono px-2 py-0.5 rounded-md bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/22 dark:text-tg-accent-soft font-semibold break-all select-all'
                            : row.highlight === 'emerald'
                            ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                            : row.highlight === 'amber'
                            ? 'font-semibold text-amber-600 dark:text-amber-400'
                            : row.highlight === 'rose'
                            ? 'font-semibold text-rose-600 dark:text-rose-400'
                            : 'font-medium text-[#1d1d1f] dark:text-tg-text';
                        return (
                          <div
                            key={`${row.label}-${idx}`}
                            className="py-1.5 flex items-center justify-between gap-3 flex-wrap"
                          >
                            <span className="text-[#6e6e73] dark:text-tg-muted">
                              {row.label}
                            </span>
                            <span className={valCls}>{row.value}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {card.body_lines && card.body_lines.length > 0 && (
                    <div className="space-y-1 text-[12px] leading-relaxed text-[#3a3a3c] dark:text-[#d1d1d6]">
                      {card.body_lines.map((ln, idx) => (
                        <div key={idx} className="break-words">
                          {ln}
                        </div>
                      ))}
                    </div>
                  )}

                  {card.code_block && (
                    <div className="relative rounded-xl bg-[#18181b] text-slate-100 p-2.5 pr-14 font-mono text-[10.5px] leading-relaxed break-all select-text">
                      <pre className="whitespace-pre-wrap font-mono">
                        {card.code_block}
                      </pre>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyCodeBlock(card.id, card.code_block!)
                        }
                        className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-white/12 hover:bg-white/20 text-[10px] font-sans text-white inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedCodeId === card.id ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span>{tr('已复制', 'Copied')}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-2.5 h-2.5" />
                            <span>{tr('复制', 'Copy')}</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  <div className="flex justify-end text-[10.5px] text-[#86868b] dark:text-tg-subtle tabular-nums">
                    {card.edited_at
                      ? tr(`已编辑 ${card.edited_at}`, `edited ${card.edited_at}`)
                      : entry.sentAt}
                  </div>
                </div>

                {card.keyboard && card.keyboard.length > 0 && (
                  <TelegramInlineButtons
                    rows={card.keyboard}
                    pendingCallbackKey={pendingCallbackKey}
                    onCallback={(cb) => onCallback(card.id, cb)}
                    onCopied={() =>
                      onToast?.(tr('✓ 已复制到剪贴板', '✓ Copied to clipboard'))
                    }
                  />
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
