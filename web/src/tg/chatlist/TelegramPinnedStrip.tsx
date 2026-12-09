import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import {
  copyText,
  type OTPBotSummary,
  type SenderThread,
} from '../../api/client';
import { useI18n } from '../../i18n';
import type { ActiveChatTarget, TGViewMode } from '../TelegramChatList';
import { SenderAvatar } from '../../components/SenderAvatar';
import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from '../../utils/officialFeedback';
import {
  cleanPreviewText,
  getAvatarGradient,
  getAvatarInitials,
  inferLocalSenderCategory,
} from '../tgUtils';
import {
  resolvePinnedStripWheelHandoff,
  scrollChildIntoContainerNearest,
} from '../../utils/tgPinnedStripState';

interface TelegramPinnedStripProps {
  viewMode: TGViewMode;
  otpBot: OTPBotSummary;
  pinnedSenders: SenderThread[];
  showFeedbackBot?: boolean;
  feedbackUnreadCount?: number;
  activeChat: ActiveChatTarget | null;
  open: boolean;
  onToggleCollapse?: () => void;
  onSelectChat: (chat: ActiveChatTarget) => void;
  onOpenContextMenu: (e: React.MouseEvent, thread: SenderThread) => void;
  onForwardVerticalWheel?: (deltaY: number) => void;
}

export const TelegramPinnedStrip: React.FC<TelegramPinnedStripProps> = ({
  viewMode,
  otpBot,
  pinnedSenders,
  showFeedbackBot = false,
  feedbackUnreadCount = 0,
  activeChat,
  open,
  onToggleCollapse,
  onSelectChat,
  onOpenContextMenu,
  onForwardVerticalWheel,
}) => {
  const { tr } = useI18n();
  const [copiedBotOTP, setCopiedBotOTP] = useState(false);
  const [fadeRight, setFadeRight] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const updateFadeRight = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      setFadeRight(false);
      return;
    }
    setFadeRight(el.scrollWidth - el.scrollLeft - el.clientWidth > 2);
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
  const isFeedbackBotSelected =
    activeChat?.kind === 'sender' &&
    isOfficialFeedbackEmail(activeChat.senderKey);
  const visiblePinnedSenders = showFeedbackBot
    ? pinnedSenders.filter((p) => !isOfficialFeedbackEmail(p.sender_key))
    : pinnedSenders;

  useEffect(() => {
    updateFadeRight();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateFadeRight());
    ro.observe(el);
    return () => ro.disconnect();
  }, [
    updateFadeRight,
    viewMode,
    showFeedbackBot,
    otpBot.last_otp_code,
    visiblePinnedSenders.length,
  ]);

  // 横向未溢出或滚至左右尽头时，将纵向滚轮/触控板滑动无缝转递给下方普通会话列表，消除跨区滑动断层
  const handleWheelScroll = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el) return;
    const { horizontalDelta, verticalForwardDelta } =
      resolvePinnedStripWheelHandoff({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        scrollLeft: el.scrollLeft,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      });
    if (horizontalDelta !== 0) {
      el.scrollLeft += horizontalDelta;
    } else if (verticalForwardDelta !== 0) {
      onForwardVerticalWheel?.(verticalForwardDelta);
    }
  };

  // 双击横向置顶栏空白处可快速融转切回置顶对话框
  const handleStripDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onToggleCollapse) return;
    if ((e.target as HTMLElement).closest('button')) return;
    onToggleCollapse();
  };

  const feedbackSlotIdx = 1;
  const senderSlotBaseIdx = showFeedbackBot ? 2 : 1;

  const activeStripKey = !activeChat
    ? ''
    : activeChat.kind === 'otp_bot'
    ? 'otp_bot'
    : activeChat.kind === 'sender'
    ? `sender:${activeChat.senderKey}`
    : '';

  useEffect(() => {
    if (!open || !activeStripKey) return;
    const el = scrollRef.current;
    if (!el || el.clientWidth <= 0) return;
    const selectedSlot = el.querySelector<HTMLElement>(
      '[data-tg-strip-selected="1"]'
    );
    if (selectedSlot) {
      scrollChildIntoContainerNearest(el, selectedSlot, 'x', 12);
    }
  }, [open, activeStripKey]);

  return (
    <div
      data-tg-pinned-strip="1"
      data-genie-open={open ? '1' : '0'}
      aria-hidden={!open}
      inert={!open || undefined}
      className="tg-genie-card absolute inset-x-0 top-0 z-20 bg-[#f1f2f6] dark:bg-[#2a2a2e]"
    >
      <div
        ref={scrollRef}
        data-tg-strip-scroll="1"
        onScroll={updateFadeRight}
        onWheel={handleWheelScroll}
        onDoubleClick={handleStripDoubleClick}
        className={`w-full px-3 py-2.5 flex items-center gap-2.5 overflow-x-auto no-scrollbar ${
          fadeRight ? 'tg-scroll-fade-right' : ''
        }`}
      >
        {/* 置顶槽位 1：验证码速递 Bot（常驻入口，支持 /newbot 创建零正文子 Bot）+ 最新码直拷胶囊 */}
        <div
          data-tg-strip-selected={isOTPBotSelected ? '1' : undefined}
          style={{ '--slot-idx': 0 } as React.CSSProperties}
          className="tg-pinned-slot shrink-0 flex items-center gap-2"
        >
          <button
            type="button"
            onClick={() => onSelectChat({ kind: 'otp_bot' })}
            title={tr(
              `验证码速递 Bot (@otp_bot) · 共 ${otpBot.total_count} 条 · 支持 /newbot 创建零正文子 Bot`,
              `OTP Express Bot (@otp_bot) · ${otpBot.total_count} items · Supports /newbot`
            )}
            className="relative cursor-pointer group shrink-0"
          >
            <div
              className={`w-10.5 h-10.5 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white transition-all ${
                isOTPBotSelected
                  ? 'ring-2 ring-tg-accent ring-offset-2 ring-offset-[#f1f2f6] dark:ring-offset-[#2a2a2e]'
                  : 'shadow-2xs group-hover:brightness-105'
              }`}
            >
              <KeyRound className="w-4 h-4" />
            </div>
            {otpBot.unread_count > 0 && (
              <span className="absolute -top-0.5 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-tg-accent border-2 border-[#f1f2f6] dark:border-[#2a2a2e] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                {otpBot.unread_count > 99 ? '99+' : otpBot.unread_count}
              </span>
            )}
          </button>

          {otpBot.last_otp_code && (
            <button
              type="button"
              onClick={handleQuickCopyBotOTP}
              title={tr(
                `一键复制最新验证码 ${otpBot.last_otp_code}`,
                `Copy latest OTP ${otpBot.last_otp_code}`
              )}
              className={`px-2 py-1 rounded-xl text-[11px] font-mono font-bold flex flex-col items-start leading-tight transition-colors cursor-pointer ${
                copiedBotOTP
                  ? 'bg-emerald-600 text-white'
                  : 'bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300'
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
              <span className="text-[9.5px] font-sans font-normal opacity-80 max-w-[72px] truncate">
                {copiedBotOTP
                  ? tr('已复制', 'Copied')
                  : otpBot.last_sender_name || tr('最新码', 'Latest')}
              </span>
            </button>
          )}

          {!showFeedbackBot &&
            viewMode === 'sender' &&
            visiblePinnedSenders.length > 0 && (
              <span className="w-px h-6 bg-black/[0.08] dark:bg-white/[0.1] ml-0.5" />
            )}
        </div>

        {/* 置顶槽位 2：MailLite 官方反馈 Bot（纯圆原装徽标 + 官方蓝勾 + 未读回复角标） */}
        {showFeedbackBot && (
          <div
            data-tg-strip-selected={isFeedbackBotSelected ? '1' : undefined}
            style={{ '--slot-idx': feedbackSlotIdx } as React.CSSProperties}
            className="tg-pinned-slot shrink-0 flex items-center gap-2"
          >
            <button
              type="button"
              onClick={() =>
                onSelectChat({
                  kind: 'sender',
                  senderKey: OFFICIAL_FEEDBACK_EMAIL,
                  senderName: getOfficialFeedbackBotName(tr),
                  senderAddress: OFFICIAL_FEEDBACK_EMAIL,
                })
              }
              title={tr(
                `MailLite 官方反馈 Bot (${OFFICIAL_FEEDBACK_BOT_HANDLE} · ${OFFICIAL_FEEDBACK_EMAIL}) · 点击直接对话提建议或报 Bug`,
                `MailLite Feedback Bot (${OFFICIAL_FEEDBACK_BOT_HANDLE} · ${OFFICIAL_FEEDBACK_EMAIL}) · Chat with us`
              )}
              className="relative cursor-pointer group shrink-0"
            >
              <div
                className={`rounded-full transition-all ${
                  isFeedbackBotSelected
                    ? 'ring-2 ring-tg-accent ring-offset-2 ring-offset-[#f1f2f6] dark:ring-offset-[#2a2a2e]'
                    : 'shadow-2xs group-hover:brightness-105'
                }`}
              >
                <SenderAvatar
                  address={OFFICIAL_FEEDBACK_EMAIL}
                  name="MailLite"
                  sizeClass="w-10.5 h-10.5"
                  roundedClass="rounded-full"
                />
              </div>
              <span
                aria-hidden="true"
                className="absolute -bottom-0.5 -right-0.5 w-[15px] h-[15px] rounded-full bg-tg-accent border-[1.5px] border-[#f1f2f6] dark:border-[#2a2a2e] text-white flex items-center justify-center shadow-2xs"
              >
                <Check className="w-2.5 h-2.5 stroke-[3]" />
              </span>
              {feedbackUnreadCount > 0 && (
                <span className="absolute -top-0.5 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-tg-accent border-2 border-[#f1f2f6] dark:border-[#2a2a2e] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {feedbackUnreadCount > 99 ? '99+' : feedbackUnreadCount}
                </span>
              )}
            </button>

            {viewMode === 'sender' && visiblePinnedSenders.length > 0 && (
              <span className="w-px h-6 bg-black/[0.08] dark:bg-white/[0.1] ml-0.5" />
            )}
          </div>
        )}

        {/* 纯圆置顶联系人头像条（悬浮展示姓名与最新主题，带折扇级联铺展） */}
        {viewMode === 'sender' &&
          visiblePinnedSenders.map((p, idx) => {
            const slotIdx = Math.min(5, senderSlotBaseIdx + idx);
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
                data-tg-strip-selected={selected ? '1' : undefined}
                style={{ '--slot-idx': slotIdx } as React.CSSProperties}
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
                className="tg-pinned-slot relative shrink-0 cursor-pointer group"
              >
                <div
                  className={`${
                    cat === 'feeds' ? 'rounded-[11px]' : 'rounded-full'
                  } transition-all ${
                    selected
                      ? 'ring-2 ring-tg-accent ring-offset-2 ring-offset-[#f1f2f6] dark:ring-offset-[#2a2a2e]'
                      : 'shadow-2xs group-hover:brightness-105'
                  }`}
                >
                  <SenderAvatar
                    address={p.sender_address || p.sender_key}
                    name={p.sender_name}
                    sizeClass="w-10.5 h-10.5"
                    roundedClass={cat === 'feeds' ? 'rounded-[11px]' : 'rounded-full'}
                    tgFallback={
                      <div
                        className={`w-10.5 h-10.5 ${
                          cat === 'feeds' ? 'rounded-[11px]' : 'rounded-full'
                        } bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-xs`}
                      >
                        {ini}
                      </div>
                    }
                  />
                </div>
                {p.unread_count > 0 && (
                  <span className="absolute -top-0.5 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-tg-accent border-2 border-[#f1f2f6] dark:border-[#2a2a2e] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {p.unread_count > 99 ? '99+' : p.unread_count}
                  </span>
                )}
              </button>
            );
          })}
      </div>
    </div>
  );
};
