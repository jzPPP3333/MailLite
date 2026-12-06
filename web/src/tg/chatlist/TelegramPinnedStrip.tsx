import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import {
  copyText,
  type OTPBotSummary,
  type SenderThread,
} from '../../api/client';
import { useI18n } from '../../i18n';
import type { ActiveChatTarget, TGViewMode } from '../TelegramChatList';
import {
  cleanPreviewText,
  getAvatarGradient,
  getAvatarInitials,
  inferLocalSenderCategory,
} from '../tgUtils';

interface TelegramPinnedStripProps {
  viewMode: TGViewMode;
  otpBot: OTPBotSummary;
  pinnedSenders: SenderThread[];
  activeChat: ActiveChatTarget | null;
  onSelectChat: (chat: ActiveChatTarget) => void;
  onOpenContextMenu: (e: React.MouseEvent, thread: SenderThread) => void;
}

export const TelegramPinnedStrip: React.FC<TelegramPinnedStripProps> = ({
  viewMode,
  otpBot,
  pinnedSenders,
  activeChat,
  onSelectChat,
  onOpenContextMenu,
}) => {
  const { tr } = useI18n();
  const [copiedBotOTP, setCopiedBotOTP] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleQuickCopyBotOTP = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!otpBot.last_otp_code) return;
    await copyText(otpBot.last_otp_code);
    setCopiedBotOTP(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedBotOTP(false), 1800);
  };

  const isOTPBotSelected = activeChat?.kind === 'otp_bot';

  return (
    <div className="px-3 pt-2.5 pb-2 border-b border-slate-200/70 dark:border-tg-canvas flex items-center gap-2.5 overflow-x-auto no-scrollbar tg-scroll-fade-right shrink-0">
      {/* 置顶槽位 1：验证码速递 Bot + 最新码直拷胶囊 */}
      {otpBot.total_count > 0 && (
        <div className="shrink-0 flex items-center gap-1.5 pr-1">
          <button
            type="button"
            onClick={() => onSelectChat({ kind: 'otp_bot' })}
            title={tr(
              `验证码速递 Bot · 共 ${otpBot.total_count} 条`,
              `OTP Express Bot · ${otpBot.total_count} items`
            )}
            className="group flex flex-col items-center gap-1 w-12 cursor-pointer"
          >
            <div
              className={`relative w-10 h-10 rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white transition-shadow ${
                isOTPBotSelected
                  ? 'ring-2 ring-tg-accent ring-offset-2 ring-offset-white dark:ring-offset-tg-panel'
                  : 'shadow-2xs'
              }`}
            >
              <KeyRound className="w-4 h-4" />
              {otpBot.unread_count > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-500 border-2 border-white dark:border-tg-panel text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {otpBot.unread_count > 99 ? '99+' : otpBot.unread_count}
                </span>
              )}
            </div>
            <span
              className={`text-[10px] truncate w-full text-center ${
                isOTPBotSelected
                  ? 'font-semibold text-tg-accent-ink dark:text-tg-accent-soft'
                  : 'text-slate-500 dark:text-tg-muted'
              }`}
            >
              {tr('接码Bot', 'OTP Bot')}
            </span>
          </button>

          {otpBot.last_otp_code && (
            <button
              type="button"
              onClick={handleQuickCopyBotOTP}
              title={tr(
                `不进会话一键复制最新验证码 ${otpBot.last_otp_code}`,
                `Copy latest OTP ${otpBot.last_otp_code}`
              )}
              className={`px-2 py-1 rounded-xl text-[11px] font-mono font-bold flex flex-col items-start leading-tight transition-colors cursor-pointer ${
                copiedBotOTP
                  ? 'bg-emerald-600 text-white'
                  : 'bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
              }`}
            >
              <span className="inline-flex items-center gap-1 tabular-nums">
                {copiedBotOTP ? (
                  <Check className="w-3 h-3" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{otpBot.last_otp_code}</span>
              </span>
              <span className="text-[9.5px] font-sans font-normal opacity-80 max-w-[76px] truncate">
                {copiedBotOTP
                  ? tr('已复制', 'Copied')
                  : otpBot.last_sender_name || tr('最新码', 'Latest')}
              </span>
            </button>
          )}

          {viewMode === 'sender' && pinnedSenders.length > 0 && (
            <span className="w-px h-7 bg-slate-200 dark:bg-tg-elevated ml-1" />
          )}
        </div>
      )}

      {/* 置顶联系人横向头像圆环 */}
      {viewMode === 'sender' &&
        pinnedSenders.map((p) => {
          const selected =
            activeChat?.kind === 'sender' &&
            activeChat.senderKey === p.sender_key;
          const grad = getAvatarGradient(p.sender_key);
          const ini = getAvatarInitials(p.sender_name, p.sender_address);
          const cat =
            p.category ||
            inferLocalSenderCategory(
              p.sender_address,
              p.sender_key,
              p.category_override,
              p.otp_count,
              Boolean(p.last_verify_url),
              p.outbound_count || 0
            );

          return (
            <button
              key={`rail-${p.sender_key}`}
              type="button"
              onContextMenu={(e) => onOpenContextMenu(e, p)}
              onClick={() =>
                onSelectChat({
                  kind: 'sender',
                  senderKey: p.sender_key,
                  senderName: p.sender_name,
                  senderAddress: p.sender_address,
                })
              }
              title={`${p.sender_name}${
                p.last_subject ? ` · ${cleanPreviewText(p.last_subject)}` : ''
              }`}
              className="shrink-0 flex flex-col items-center gap-1 w-12 cursor-pointer group"
            >
              <div
                className={`relative w-10 h-10 ${
                  cat === 'feeds' ? 'rounded-2xl' : 'rounded-full'
                } bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-xs transition-shadow ${
                  selected
                    ? 'ring-2 ring-tg-accent ring-offset-2 ring-offset-white dark:ring-offset-tg-panel'
                    : 'shadow-2xs group-hover:brightness-105'
                }`}
              >
                {ini}
                {p.unread_count > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-tg-accent border-2 border-white dark:border-tg-panel text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {p.unread_count > 99 ? '99+' : p.unread_count}
                  </span>
                )}
              </div>
              <span
                className={`text-[10px] truncate w-full text-center ${
                  selected
                    ? 'font-semibold text-tg-accent-ink dark:text-tg-accent-soft'
                    : 'text-slate-500 dark:text-tg-muted'
                }`}
              >
                {p.sender_name}
              </span>
            </button>
          );
        })}
    </div>
  );
};
