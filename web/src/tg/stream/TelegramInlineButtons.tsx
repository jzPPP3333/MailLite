import React, { useState } from 'react';
import { ArrowUpRight, Check, Copy, Loader2 } from 'lucide-react';
import { copyText, type BotInlineButton } from '../../api/client';
import { useI18n } from '../../i18n';

interface TelegramInlineButtonsProps {
  rows: BotInlineButton[][];
  pendingCallbackKey?: string | null;
  onCallback?: (callbackData: string) => void;
  onCopied?: (text: string) => void;
}

function isSafeHttpUrl(raw?: string): boolean {
  if (!raw) return false;
  return /^https?:\/\//i.test(raw.trim());
}

/**
 * 复刻 Telegram Web A (Ajaxy/telegram-tt) InlineButtons.tsx：
 * 外置于消息气泡或 Bot 交互卡片正下方，采用半透明毛玻璃等宽网格 + 底行圆角收敛。
 */
export const TelegramInlineButtons: React.FC<TelegramInlineButtonsProps> = ({
  rows,
  pendingCallbackKey,
  onCallback,
  onCopied,
}) => {
  const { tr } = useI18n();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (!rows || rows.length === 0) return null;

  const handleCopy = async (text: string, key: string) => {
    if (!text) return;
    await copyText(text);
    setCopiedKey(key);
    onCopied?.(text);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  return (
    <div className="mt-1 w-full space-y-1 select-none">
      {rows.map((row, rIdx) => {
        if (!row || row.length === 0) return null;
        const isLastRow = rIdx === rows.length - 1;
        return (
          <div
            key={`ib-row-${rIdx}`}
            className="grid gap-1"
            style={{
              gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))`,
            }}
          >
            {row.map((btn, cIdx) => {
              const key = `${rIdx}-${cIdx}-${btn.text}`;
              const isCopied = copiedKey === key;
              const isPending =
                Boolean(btn.callback_data) &&
                pendingCallbackKey === btn.callback_data;

              const roundCls = [
                'rounded-[8px]',
                isLastRow && cIdx === 0 ? 'rounded-bl-[14px]' : '',
                isLastRow && cIdx === row.length - 1 ? 'rounded-br-[14px]' : '',
              ]
                .filter(Boolean)
                .join(' ');

              const toneCls = isCopied
                ? 'bg-emerald-600 text-white border-emerald-500'
                : btn.danger
                ? 'bg-rose-500/12 hover:bg-rose-500/20 text-rose-700 dark:bg-rose-500/18 dark:hover:bg-rose-500/28 dark:text-rose-300 border-rose-500/25'
                : btn.accent
                ? 'bg-emerald-500/14 hover:bg-emerald-500/24 text-emerald-800 dark:bg-emerald-500/20 dark:hover:bg-emerald-500/30 dark:text-emerald-200 border-emerald-500/30'
                : 'bg-black/[0.045] hover:bg-black/[0.085] dark:bg-white/[0.075] dark:hover:bg-white/[0.13] text-[#1d1d1f] dark:text-tg-text border-black/[0.06] dark:border-white/[0.08]';

              if (btn.url && isSafeHttpUrl(btn.url)) {
                return (
                  <a
                    key={key}
                    href={btn.url.trim()}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={btn.url}
                    className={`relative px-3 py-2 backdrop-blur-md border text-[12px] font-semibold flex items-center justify-center text-center transition-colors min-w-0 ${roundCls} ${toneCls}`}
                  >
                    <span className="truncate px-2">{btn.text}</span>
                    <ArrowUpRight className="w-3 h-3 absolute top-1.5 right-1.5 opacity-70" />
                  </a>
                );
              }

              if (btn.copy_text !== undefined && btn.copy_text !== '') {
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => void handleCopy(btn.copy_text!, key)}
                    className={`relative px-3 py-2 backdrop-blur-md border text-[12px] font-semibold flex items-center justify-center text-center transition-colors cursor-pointer min-w-0 ${roundCls} ${toneCls}`}
                  >
                    <span className="truncate px-2 inline-flex items-center gap-1.5">
                      {isCopied && <Check className="w-3.5 h-3.5 shrink-0" />}
                      <span className="truncate">
                        {isCopied ? tr('已复制', 'Copied') : btn.text}
                      </span>
                    </span>
                    <Copy className="w-2.5 h-2.5 absolute top-1.5 right-1.5 opacity-65" />
                  </button>
                );
              }

              return (
                <button
                  key={key}
                  type="button"
                  disabled={isPending}
                  onClick={() => {
                    if (btn.callback_data && onCallback) {
                      onCallback(btn.callback_data);
                    }
                  }}
                  className={`relative px-3 py-2 backdrop-blur-md border text-[12px] font-semibold flex items-center justify-center text-center transition-colors cursor-pointer disabled:opacity-65 min-w-0 ${roundCls} ${toneCls}`}
                >
                  <span className="truncate px-1.5 inline-flex items-center gap-1.5">
                    {isPending && (
                      <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    )}
                    <span className="truncate">{btn.text}</span>
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};
