import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, KeyRound, ListTodo, Pin } from 'lucide-react';
import {
  copyText,
  type OTPBotSummary,
  type SenderThread,
} from '../../api/client';
import { useI18n } from '../../i18n';
import type { TelegramActiveChatTarget, TGViewMode } from '../TelegramChatList';
import type { ActionBotCountsSummary } from './TelegramChatRows';
import { SenderAvatar } from '../../components/SenderAvatar';
import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from '../../utils/officialFeedback';
import {
  PANE_TRANSITION_SETTLED_EVENT,
  isPaneTransitioning,
} from '../../utils/paneMotionCoordinator';
import {
  cleanPreviewText,
  formatTGChatListTime,
  getAvatarGradient,
  getAvatarInitials,
  inferLocalSenderCategory,
} from '../tgUtils';
import {
  isOTPTimestampFresh,
  resolvePinnedStripWheelHandoff,
  scrollChildIntoContainerNearest,
} from '../../utils/tgPinnedStripState';

interface TelegramPinnedStripProps {
  viewMode: TGViewMode;
  otpBot: OTPBotSummary;
  pinnedSenders: SenderThread[];
  showQuickBots?: boolean;
  showOTPQuickBot?: boolean;
  showActionQuickBot?: boolean;
  showFeedbackBot?: boolean;
  feedbackUnreadCount?: number;
  otpBotPinned?: boolean;
  actionBotPinned?: boolean;
  actionBotCounts?: ActionBotCountsSummary;
  hasExpandableDialogs?: boolean;
  autoCompacted?: boolean;
  activeChat: TelegramActiveChatTarget | null;
  open: boolean;
  /** 真实无障碍隐藏态（默认同 !open；在侧栏收起态允许与外层覆盖层分离以实现 Frame 0 同步展开） */
  ariaHidden?: boolean;
  /** 滚动连续交接模式：由外层 rAF 直接写 transform/opacity，禁用 CSS transition 防叠加拖尾 */
  scrollDriven?: boolean;
  /** 供外层 rAF 连续交接驱动器直接操作的内层根引用（与外层 PaneResizeHandle 折叠隐退严格隔离） */
  stripRootRef?: React.RefObject<HTMLDivElement | null>;
  onToggleCollapse?: () => void;
  onSelectChat: (chat: TelegramActiveChatTarget) => void;
  onPrefetchChat?: (chat: TelegramActiveChatTarget) => void;
  onOpenContextMenu: (e: React.MouseEvent, thread: SenderThread) => void;
  onOpenOTPBotContextMenu?: (e: React.MouseEvent) => void;
  onOpenActionBotContextMenu?: (e: React.MouseEvent) => void;
  onForwardVerticalWheel?: (deltaY: number) => void;
}

interface HoverPreviewState {
  title: string;
  badge?: string;
  sub?: string;
  x: number;
  y: number;
  minLeft: number;
  maxRight: number;
}

export const TelegramPinnedStrip: React.FC<TelegramPinnedStripProps> = React.memo(({
  viewMode,
  otpBot,
  pinnedSenders,
  showQuickBots = true,
  showOTPQuickBot,
  showActionQuickBot,
  showFeedbackBot = false,
  feedbackUnreadCount = 0,
  otpBotPinned = true,
  actionBotPinned = true,
  actionBotCounts,
  autoCompacted = false,
  activeChat,
  open,
  ariaHidden,
  scrollDriven = false,
  stripRootRef,
  onToggleCollapse,
  onSelectChat,
  onPrefetchChat,
  onOpenContextMenu,
  onOpenOTPBotContextMenu,
  onOpenActionBotContextMenu,
  onForwardVerticalWheel,
}) => {
  const { tr } = useI18n();
  const [copiedBotOTP, setCopiedBotOTP] = useState(false);
  const [fadeRight, setFadeRight] = useState(false);
  const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(
    null
  );
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const capsuleRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const effectiveAriaHidden = ariaHidden ?? !open;

  useEffect(() => {
    if (effectiveAriaHidden && hoverPreview) {
      setHoverPreview(null);
    }
  }, [effectiveAriaHidden, hoverPreview]);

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

  // 自动下滑缩略态以置顶联系人圆圈为主角；当 @otp_bot 已被置顶、存在新鲜验证码/未读或正处于选中态时持续保留快捷圆圈
  const hasFreshOTP = Boolean(
    otpBot.last_otp_code && isOTPTimestampFresh(otpBot.last_received_at)
  );
  const allowOTPQuickBot = showOTPQuickBot ?? showQuickBots;
  const renderOTPBotSlot =
    allowOTPQuickBot &&
    (!autoCompacted ||
      otpBotPinned ||
      hasFreshOTP ||
      otpBot.unread_count > 0 ||
      isOTPBotSelected ||
      pinnedSenders.length === 0);
  const actionTasks = actionBotCounts?.tasks_open ?? 0;
  const actionEvents = Math.max(
    actionBotCounts?.upcoming_events ?? 0,
    actionBotCounts?.upcoming_meetings ?? 0
  );
  const actionSnoozed = actionBotCounts?.snoozed ?? 0;
  const actionTotalCount = actionTasks + actionEvents + actionSnoozed;
  const isActionBotSelected = activeChat?.kind === 'action_bot';
  const allowActionQuickBot = showActionQuickBot ?? showQuickBots;
  const renderActionBotSlot =
    allowActionQuickBot &&
    (!autoCompacted ||
      actionBotPinned ||
      actionTotalCount > 0 ||
      isActionBotSelected ||
      pinnedSenders.length === 0);
  const renderFeedbackBotSlot =
    showQuickBots &&
    showFeedbackBot &&
    (!autoCompacted ||
      feedbackUnreadCount > 0 ||
      isFeedbackBotSelected ||
      pinnedSenders.length === 0);

  const visiblePinnedSenders = renderFeedbackBotSlot
    ? pinnedSenders.filter((p) => !isOfficialFeedbackEmail(p.sender_key))
    : pinnedSenders;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      updateFadeRight();
      return;
    }
    // 首次溢出检测交给 ResizeObserver 首轮回调（浏览器完成布局后），避免挂载瞬间读取 scrollWidth 强制整树回流
    if (typeof ResizeObserver === 'undefined') {
      updateFadeRight();
      return;
    }
    let pendingAfterPane = false;
    const onSettled = () => {
      if (!pendingAfterPane) return;
      pendingAfterPane = false;
      updateFadeRight();
    };
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
    const ro = new ResizeObserver(() => {
      if (isPaneTransitioning()) {
        pendingAfterPane = true;
        return;
      }
      updateFadeRight();
    });
    ro.observe(el);
    return () => {
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
      ro.disconnect();
    };
  }, [
    updateFadeRight,
    viewMode,
    renderOTPBotSlot,
    renderActionBotSlot,
    actionTotalCount,
    renderFeedbackBotSlot,
    hasFreshOTP,
    otpBot.last_otp_code,
    visiblePinnedSenders.length,
  ]);

  const showOrbHoverPreview = (
    targetEl: HTMLElement,
    info: { title: string; badge?: string; sub?: string }
  ) => {
    const orbRect = targetEl.getBoundingClientRect();
    const capRect = capsuleRef.current?.getBoundingClientRect() ?? orbRect;
    setHoverPreview({
      ...info,
      x: orbRect.left + orbRect.width / 2,
      y: capRect.bottom + 7,
      minLeft: Math.max(8, capRect.left),
      maxRight: Math.min(window.innerWidth - 8, capRect.right),
    });
  };

  // 横向未溢出或滚至左右尽头时，将纵向滚轮/触控板滑动无缝转递给下方普通会话列表，消除跨区滑动断层
  const handleWheelScroll = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el) return;
    setHoverPreview(null);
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

  // 双击胶囊底座空白处可快速展开/收起置顶对话框
  const handleStripDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onToggleCollapse) return;
    const targetEl = e.target as HTMLElement | null;
    if (typeof targetEl?.closest === 'function' && targetEl.closest('button')) {
      return;
    }
    onToggleCollapse();
  };

  let nextSlotIdx = 0;
  const otpSlotIdx = renderOTPBotSlot ? nextSlotIdx++ : 0;
  const actionSlotIdx = renderActionBotSlot ? nextSlotIdx++ : 0;
  const feedbackSlotIdx = renderFeedbackBotSlot ? nextSlotIdx++ : 0;
  const senderSlotBaseIdx = nextSlotIdx;
  const lastQuickBotSlot: 'otp' | 'action' | 'feedback' | null =
    renderFeedbackBotSlot
      ? 'feedback'
      : renderActionBotSlot
      ? 'action'
      : renderOTPBotSlot
      ? 'otp'
      : null;

  const activeStripKey = !activeChat
    ? ''
    : activeChat.kind === 'otp_bot'
    ? 'otp_bot'
    : activeChat.kind === 'action_bot'
    ? 'action_bot'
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

  const showInlineOtpCodeChip =
    Boolean(otpBot.last_otp_code) && (!autoCompacted || hasFreshOTP);

  return (
    <>
      <div
        ref={stripRootRef}
        data-tg-pinned-strip="1"
        data-auto-compacted={autoCompacted ? '1' : '0'}
        data-genie-open={open ? '1' : '0'}
        data-scroll-driven={scrollDriven ? '1' : '0'}
        aria-hidden={effectiveAriaHidden}
        inert={effectiveAriaHidden || undefined}
        onMouseLeave={() => setHoverPreview(null)}
        className="tg-genie-card absolute inset-x-0 top-0 z-20 px-2.5 pt-1.5 pb-1"
      >
        <div
          ref={capsuleRef}
          onDoubleClick={handleStripDoubleClick}
          className="tg-pinned-capsule-dock w-full h-[42px] px-2 rounded-full flex items-center gap-1.5"
        >
          {/* 胶囊领航微图钉标识（仅在下滑自动缩略态且未前置 Bot 时轻巧点题，零挤占圆圈空间） */}
          {autoCompacted && !renderOTPBotSlot && !renderActionBotSlot && !renderFeedbackBotSlot && (
            <span
              aria-hidden="true"
              className="pl-0.5 pr-0.5 text-tg-accent/80 dark:text-tg-accent-soft/85 shrink-0 flex items-center"
            >
              <Pin className="w-3 h-3 rotate-45" />
            </span>
          )}

          <div
            ref={scrollRef}
            data-tg-strip-scroll="1"
            onScroll={() => {
              updateFadeRight();
              setHoverPreview(null);
            }}
            onWheel={handleWheelScroll}
            className={`flex-1 min-w-0 h-full px-1 flex items-center gap-2 overflow-x-auto no-scrollbar ${
              fadeRight ? 'tg-scroll-fade-right' : ''
            }`}
          >
            {/* 快捷圆圈槽位 1：验证码速递 Bot + 新鲜验证码一键直拷微胶囊 */}
            {renderOTPBotSlot && (
              <div
                data-tg-strip-selected={isOTPBotSelected ? '1' : undefined}
                style={{ '--slot-idx': otpSlotIdx } as React.CSSProperties}
                className="tg-pinned-slot shrink-0 flex items-center gap-1.5"
              >
                <button
                  type="button"
                  onContextMenu={(e) => {
                    if (!onOpenOTPBotContextMenu) return;
                    setHoverPreview(null);
                    onOpenOTPBotContextMenu(e);
                  }}
                  onMouseEnter={(e) =>
                    showOrbHoverPreview(e.currentTarget, {
                      title: tr('验证码速递 Bot', 'OTP Express Bot'),
                      badge: otpBot.last_otp_code
                        ? `[${otpBot.last_otp_code}]`
                        : otpBot.unread_count > 0
                        ? tr(`${otpBot.unread_count} 未读`, `${otpBot.unread_count} unread`)
                        : undefined,
                      sub: otpBot.last_subject
                        ? cleanPreviewText(otpBot.last_subject)
                        : tr('跨邮箱实时聚合一次性验证码', 'Real-time OTP codes across mailboxes'),
                    })
                  }
                  onPointerDown={(e) => {
                    if (e.button === 0 && !isOTPBotSelected) {
                      onPrefetchChat?.({ kind: 'otp_bot' });
                    }
                  }}
                  onClick={() => {
                    setHoverPreview(null);
                    onSelectChat({ kind: 'otp_bot' });
                  }}
                  aria-label={tr('验证码速递 Bot', 'OTP Express Bot')}
                  className="relative cursor-pointer group shrink-0"
                >
                  <div
                    className={`w-7.5 h-7.5 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white transition-transform duration-150 group-hover:scale-[1.08] ${
                      isOTPBotSelected
                        ? 'ring-2 ring-tg-accent ring-offset-[1.5px] ring-offset-white dark:ring-offset-[#2d2d32]'
                        : 'shadow-2xs'
                    }`}
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                  </div>
                  {otpBot.unread_count > 0 && (
                    <span className="pointer-events-none absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-tg-accent border-[1.5px] border-white dark:border-[#2d2d32] text-white text-[9.5px] font-bold flex items-center justify-center tabular-nums">
                      {otpBot.unread_count > 99 ? '99+' : otpBot.unread_count}
                    </span>
                  )}
                </button>

                {showInlineOtpCodeChip && otpBot.last_otp_code && (
                  <button
                    type="button"
                    onClick={handleQuickCopyBotOTP}
                    title={tr(
                      `一键复制最新验证码 ${otpBot.last_otp_code}`,
                      `Copy latest OTP ${otpBot.last_otp_code}`
                    )}
                    className={`h-6.5 px-2 rounded-full text-[10.5px] font-mono font-bold inline-flex items-center gap-1 transition-colors cursor-pointer tabular-nums ${
                      copiedBotOTP
                        ? 'bg-emerald-600 text-white'
                        : 'bg-emerald-500/14 hover:bg-emerald-500/22 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                    }`}
                  >
                    {copiedBotOTP ? (
                      <Check className="w-2.5 h-2.5 shrink-0" />
                    ) : (
                      <Copy className="w-2.5 h-2.5 shrink-0" />
                    )}
                    <span data-privacy="otp">
                      {copiedBotOTP ? tr('已复制', 'Copied') : otpBot.last_otp_code}
                    </span>
                  </button>
                )}

                {lastQuickBotSlot === 'otp' &&
                  viewMode === 'sender' &&
                  visiblePinnedSenders.length > 0 && (
                    <span className="w-px h-4 bg-black/[0.09] dark:bg-white/[0.11] ml-0.5" />
                  )}
              </div>
            )}

            {/* 快捷圆圈槽位 2：行动助手 Bot（待办 / 日程 / 会议 / 稍后处理） */}
            {renderActionBotSlot && (
              <div
                data-tg-strip-selected={isActionBotSelected ? '1' : undefined}
                style={{ '--slot-idx': actionSlotIdx } as React.CSSProperties}
                className="tg-pinned-slot shrink-0 flex items-center gap-1.5"
              >
                <button
                  type="button"
                  data-tg-action-bot-orb="1"
                  onContextMenu={(e) => {
                    if (!onOpenActionBotContextMenu) return;
                    setHoverPreview(null);
                    onOpenActionBotContextMenu(e);
                  }}
                  onMouseEnter={(e) =>
                    showOrbHoverPreview(e.currentTarget, {
                      title: tr('行动助手', 'Action Assistant'),
                      badge:
                        actionTotalCount > 0
                          ? tr(`${actionTotalCount} 项待办`, `${actionTotalCount} actions`)
                          : 'BOT',
                      sub: tr(
                        `待办 ${actionTasks} · 日程 ${actionEvents} · 稍后 ${actionSnoozed}`,
                        `${actionTasks} tasks · ${actionEvents} events · ${actionSnoozed} snoozed`
                      ),
                    })
                  }
                  onPointerDown={(e) => {
                    if (e.button === 0 && !isActionBotSelected) {
                      onPrefetchChat?.({ kind: 'action_bot' });
                    }
                  }}
                  onClick={() => {
                    setHoverPreview(null);
                    onSelectChat({ kind: 'action_bot' });
                  }}
                  aria-label={tr('行动助手', 'Action Assistant')}
                  className="relative cursor-pointer group shrink-0"
                >
                  <div
                    className={`w-7.5 h-7.5 rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center text-white transition-transform duration-150 group-hover:scale-[1.08] ${
                      isActionBotSelected
                        ? 'ring-2 ring-tg-accent ring-offset-[1.5px] ring-offset-white dark:ring-offset-[#2d2d32]'
                        : 'shadow-2xs'
                    }`}
                  >
                    <ListTodo className="w-3.5 h-3.5" />
                  </div>
                  {actionTotalCount > 0 && (
                    <span className="pointer-events-none absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-tg-accent border-[1.5px] border-white dark:border-[#2d2d32] text-white text-[9.5px] font-bold flex items-center justify-center tabular-nums">
                      {actionTotalCount > 99 ? '99+' : actionTotalCount}
                    </span>
                  )}
                </button>

                {lastQuickBotSlot === 'action' &&
                  viewMode === 'sender' &&
                  visiblePinnedSenders.length > 0 && (
                    <span className="w-px h-4 bg-black/[0.09] dark:bg-white/[0.11] ml-0.5" />
                  )}
              </div>
            )}

            {/* 快捷圆圈槽位 3：MailLite 官方反馈 Bot */}
            {renderFeedbackBotSlot && (
              <div
                data-tg-strip-selected={isFeedbackBotSelected ? '1' : undefined}
                style={{ '--slot-idx': feedbackSlotIdx } as React.CSSProperties}
                className="tg-pinned-slot shrink-0 flex items-center gap-1.5"
              >
                <button
                  type="button"
                  onMouseEnter={(e) =>
                    showOrbHoverPreview(e.currentTarget, {
                      title: getOfficialFeedbackBotName(tr),
                      badge:
                        feedbackUnreadCount > 0
                          ? tr(`${feedbackUnreadCount} 未读`, `${feedbackUnreadCount} unread`)
                          : 'BOT',
                      sub: tr(
                        `${OFFICIAL_FEEDBACK_BOT_HANDLE} · 向开发者许愿，报 Bug / 提改进 / 新功能`,
                        `${OFFICIAL_FEEDBACK_BOT_HANDLE} · Wish, report bugs or propose features`
                      ),
                    })
                  }
                  onPointerDown={(e) => {
                    if (e.button === 0 && !isFeedbackBotSelected) {
                      onPrefetchChat?.({
                        kind: 'sender',
                        senderKey: OFFICIAL_FEEDBACK_EMAIL,
                        senderName: getOfficialFeedbackBotName(tr),
                        senderAddress: OFFICIAL_FEEDBACK_EMAIL,
                      });
                    }
                  }}
                  onClick={() => {
                    setHoverPreview(null);
                    onSelectChat({
                      kind: 'sender',
                      senderKey: OFFICIAL_FEEDBACK_EMAIL,
                      senderName: getOfficialFeedbackBotName(tr),
                      senderAddress: OFFICIAL_FEEDBACK_EMAIL,
                    });
                  }}
                  aria-label={getOfficialFeedbackBotName(tr)}
                  className="relative cursor-pointer group shrink-0"
                >
                  <div
                    className={`rounded-full transition-transform duration-150 group-hover:scale-[1.08] ${
                      isFeedbackBotSelected
                        ? 'ring-2 ring-tg-accent ring-offset-[1.5px] ring-offset-white dark:ring-offset-[#2d2d32]'
                        : 'shadow-2xs'
                    }`}
                  >
                    <SenderAvatar
                      address={OFFICIAL_FEEDBACK_EMAIL}
                      name="MailLite"
                      sizeClass="w-7.5 h-7.5"
                      roundedClass="rounded-full"
                    />
                  </div>
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-tg-accent border-[1.5px] border-white dark:border-[#2d2d32] text-white flex items-center justify-center shadow-2xs"
                  >
                    <Check className="w-2 h-2 stroke-[3]" />
                  </span>
                  {feedbackUnreadCount > 0 && (
                    <span className="pointer-events-none absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-tg-accent border-[1.5px] border-white dark:border-[#2d2d32] text-white text-[9.5px] font-bold flex items-center justify-center tabular-nums">
                      {feedbackUnreadCount > 99 ? '99+' : feedbackUnreadCount}
                    </span>
                  )}
                </button>

                {lastQuickBotSlot === 'feedback' &&
                  viewMode === 'sender' &&
                  visiblePinnedSenders.length > 0 && (
                    <span className="w-px h-4 bg-black/[0.09] dark:bg-white/[0.11] ml-0.5" />
                  )}
              </div>
            )}

            {/* 微缩置顶圆圈头像列：全部置顶统一收束为精致纯圆（圆圈类），悬停零延迟浮现毛玻璃名牌，点击秒切 */}
            {viewMode === 'sender' &&
              visiblePinnedSenders.map((p, idx) => {
                const slotIdx = Math.min(7, senderSlotBaseIdx + idx);
                const selected =
                  activeChat?.kind === 'sender' &&
                  activeChat.senderKey === p.sender_key;
                const isFeedback = isOfficialFeedbackEmail(
                  p.sender_address || p.sender_key
                );
                const displayName = isFeedback
                  ? getOfficialFeedbackBotName(tr)
                  : p.sender_name;
                const grad = getAvatarGradient(p.sender_key);
                const ini = getAvatarInitials(displayName, p.sender_address);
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
                const isPeopleUnread =
                  p.unread_count > 0 && cat === 'people' && !p.is_muted;
                const previewSummary =
                  cleanPreviewText(p.last_subject) ||
                  cleanPreviewText(p.last_snippet) ||
                  p.sender_address;
                const timeStr = formatTGChatListTime(p.last_received_at);
                const subText = p.last_otp_code
                  ? `[${p.last_otp_code}] ${previewSummary}`
                  : previewSummary;

                return (
                  <button
                    key={`rail-${p.sender_key}`}
                    type="button"
                    data-tg-strip-selected={selected ? '1' : undefined}
                    data-tg-pinned-orb="1"
                    style={{ '--slot-idx': slotIdx } as React.CSSProperties}
                    onContextMenu={(e) => {
                      setHoverPreview(null);
                      onOpenContextMenu(e, p);
                    }}
                    onMouseEnter={(e) =>
                      showOrbHoverPreview(e.currentTarget, {
                        title: displayName,
                        badge:
                          p.unread_count > 0
                            ? tr(`${p.unread_count} 未读`, `${p.unread_count} unread`)
                            : timeStr || undefined,
                        sub: subText,
                      })
                    }
                    onPointerDown={(e) => {
                      if (e.button === 0 && !selected) {
                        onPrefetchChat?.({
                          kind: 'sender',
                          senderKey: p.sender_key,
                          senderName: displayName,
                          senderAddress: p.sender_address,
                        });
                      }
                    }}
                    onClick={() => {
                      setHoverPreview(null);
                      onSelectChat({
                        kind: 'sender',
                        senderKey: p.sender_key,
                        senderName: displayName,
                        senderAddress: p.sender_address,
                      });
                    }}
                    aria-label={displayName}
                    className="tg-pinned-slot relative shrink-0 cursor-pointer group"
                  >
                    <div
                      className={`rounded-full transition-transform duration-150 group-hover:scale-[1.09] ${
                        selected
                          ? 'ring-2 ring-tg-accent ring-offset-[1.5px] ring-offset-white dark:ring-offset-[#2d2d32]'
                          : 'shadow-2xs'
                      }`}
                    >
                      <SenderAvatar
                        address={p.sender_address || p.sender_key}
                        name={isFeedback ? 'MailLite' : displayName}
                        sizeClass="w-7.5 h-7.5"
                        roundedClass="rounded-full"
                        tgFallback={
                          <div
                            className={`w-7.5 h-7.5 rounded-full bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-[10.5px]`}
                          >
                            {ini}
                          </div>
                        }
                      />
                    </div>
                    {p.unread_count > 0 && (
                      <span
                        className={`pointer-events-none absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full border-[1.5px] border-white dark:border-[#2d2d32] text-white text-[9.5px] font-bold flex items-center justify-center tabular-nums ${
                          isPeopleUnread
                            ? 'bg-tg-accent'
                            : 'bg-[#7c7c82] dark:bg-[#636366]'
                        }`}
                      >
                        {p.unread_count > 99 ? '99+' : p.unread_count}
                      </span>
                    )}
                  </button>
                );
              })}
          </div>
        </div>
      </div>

      {/* 零延迟跟随圆圈头像正下方的毛玻璃悬浮名牌（Portal 逃逸 overflow:hidden 永不裁切） */}
      {!effectiveAriaHidden &&
        hoverPreview &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            aria-hidden="true"
            style={{
              left: `${Math.max(
                hoverPreview.minLeft + 76,
                Math.min(hoverPreview.maxRight - 76, hoverPreview.x)
              )}px`,
              top: `${hoverPreview.y}px`,
            }}
            className="tg-capsule-orb-tooltip pointer-events-none fixed z-50 -translate-x-1/2 max-w-[248px] px-2.5 py-1.5 rounded-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <span
                data-privacy="identity"
                className="text-[11.5px] font-semibold text-[#1d1d1f] dark:text-white truncate"
              >
                {hoverPreview.title}
              </span>
              {hoverPreview.badge && (
                <span
                  data-privacy="otp"
                  className="shrink-0 px-1.5 py-[0.5px] rounded-full bg-tg-accent/14 text-tg-accent-ink dark:bg-white/[0.14] dark:text-tg-accent-soft text-[9.5px] font-semibold tabular-nums"
                >
                  {hoverPreview.badge}
                </span>
              )}
            </div>
            {hoverPreview.sub && (
              <div
                data-privacy="content"
                className="mt-0.5 text-[10.5px] text-[#6e6e73] dark:text-tg-muted truncate"
              >
                {hoverPreview.sub}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
});
