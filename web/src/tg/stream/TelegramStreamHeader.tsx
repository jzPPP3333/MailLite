import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, ArrowDown, ArrowLeft, BellOff, Check, CheckCheck, CheckSquare, ChevronDown, Code2,
  FileText, Filter, FoldVertical, Image as ImageIcon, KeyRound, LayoutList, ListFilter,
  MailOpen, MessageSquare, PanelRight, RefreshCw, Search,
  ShieldCheck, SlidersHorizontal, UnfoldVertical, X,
} from 'lucide-react';
import type { Account, ChatBubbleMessage, SenderThread } from '../../api/client';
import { getProviderDotColor } from '../../components/ProviderBadge';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import type { DefaultMailBodyMode } from '../../mailPrefs';
import { parseAccountConnectionError } from '../../utils/accountError';
import {
  runChatHeaderSwitchAnimation,
  triggerMicroFeedback,
  type ChatSwitchDirection,
} from '../../utils/animeMotion';
import {
  collectThreadAccountIds,
  formatAccountCompactLabel,
  shouldSuppressDuplicateEmailSubtitle,
} from '../../utils/tgViewSwitchState';
import type { ActiveChatTarget, TGViewMode } from '../TelegramChatList';
import {
  OpticalMailboxCapsule,
  useMagneticMenuTrack,
  type OpticalCapsuleVisual,
} from '../OpticalMailboxCapsule';
import {
  formatSceneShortLabel,
  getAvatarGradient,
  getAvatarInitials,
  inferLocalSenderCategory,
  inferLocalSenderScene,
} from '../tgUtils';
import { SenderAvatar } from '../../components/SenderAvatar';
import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from '../../utils/officialFeedback';
import {
  ATTACHMENT_THUMB_HEIGHT_PRESETS,
  resolveAttachmentThumbPresetKey,
} from '../../utils/attachmentPreview';
import {
  BUBBLE_MAX_HEIGHT_PRESETS,
  resolveBubbleMaxHeightPresetKey,
} from '../../utils/bubbleHeight';

export interface UnreadBannerSnapshot {
  chatKey: string;
  firstUnreadId: number;
  count: number;
}

export interface StreamHeaderMeta {
  headerTitle: string;
  headerSubtitle: string;
  avatarGrad: string;
  avatarInitials: string;
  isOTPBot: boolean;
  isOfficialFeedbackBot?: boolean;
  isFeedSender: boolean;
  channelAccount?: Account;
  crossAccountCount?: number;
}

export function resolveStreamHeaderMeta(params: {
  activeChat: ActiveChatTarget;
  viewMode?: TGViewMode;
  currentSenderThread?: SenderThread | null;
  accounts: Account[];
  accountScopeId: number;
  orderedMessages: ChatBubbleMessage[];
  total: number;
  tr: (zh: string, en: string) => string;
}): StreamHeaderMeta {
  const { activeChat, currentSenderThread, accounts, accountScopeId, orderedMessages, tr } = params;
  let headerTitle = '';
  let headerSubtitle = '';
  let avatarSeed = '';
  let isOTPBot = false;
  let isOfficialFeedbackBot = false;
  let channelAccount: Account | undefined;
  let isFeedSender = false;
  let crossAccountCount = 0;

  if (activeChat.kind === 'otp_bot') {
    isOTPBot = true;
    headerTitle = tr('验证码速递 Bot', 'OTP Express Bot');
    const otpScopedAcc =
      accountScopeId > 0
        ? accounts.find((a) => a.id === accountScopeId)
        : undefined;
    headerSubtitle = otpScopedAcc
      ? tr(
          `@otp_bot · 仅 ${otpScopedAcc.display_name || otpScopedAcc.email} 验证码 · 共 ${params.total} 条`,
          `@otp_bot · OTPs in ${otpScopedAcc.display_name || otpScopedAcc.email} · ${params.total} items`
        )
      : tr(
          `@otp_bot · 本地规则离线提码 · 共 ${params.total} 条`,
          `@otp_bot · Local offline OTP engine · ${params.total} items`
        );
    avatarSeed = 'otp_bot';
  } else if (activeChat.kind === 'channel') {
    channelAccount = accounts.find((a) => a.id === activeChat.accountId);
    headerTitle = channelAccount?.display_name || channelAccount?.email || tr('邮箱频道', 'Mailbox Channel');
    const statusLabel =
      channelAccount?.status === 'listening'
        ? tr('实时监听', 'Live')
        : channelAccount?.status === 'syncing'
        ? tr('正在同步...', 'Syncing...')
        : channelAccount?.status === 'error'
        ? tr(`异常: ${channelAccount.last_error}`, `Error: ${channelAccount.last_error}`)
        : tr('就绪', 'Ready');
    const channelEmail = channelAccount?.email || '';
    headerSubtitle =
      channelEmail && !shouldSuppressDuplicateEmailSubtitle(headerTitle, channelEmail)
        ? `${channelEmail} · ${statusLabel}`
        : statusLabel;
    avatarSeed = channelEmail || String(activeChat.accountId);
  } else {
    isOfficialFeedbackBot = isOfficialFeedbackEmail(
      activeChat.senderAddress || activeChat.senderKey
    );
    headerTitle = isOfficialFeedbackBot
      ? getOfficialFeedbackBotName(tr)
      : currentSenderThread?.custom_name?.trim() ||
        currentSenderThread?.sender_name?.trim() ||
        activeChat.senderName?.trim() ||
        orderedMessages.find((m) => m.direction !== 'outbound' && m.from_name?.trim())?.from_name?.trim() ||
        activeChat.senderAddress ||
        activeChat.senderKey;
    const cat =
      currentSenderThread?.category ||
      inferLocalSenderCategory(
        activeChat.senderAddress,
        activeChat.senderKey,
        currentSenderThread?.category_override,
        currentSenderThread?.otp_count || 0,
        Boolean(currentSenderThread?.last_verify_url),
        currentSenderThread?.outbound_count || 0
      );
    isFeedSender = isOfficialFeedbackBot ? false : cat === 'feeds';

    const linkedIds = collectThreadAccountIds(
      currentSenderThread?.account_ids,
      orderedMessages.map((m) => m.account_id)
    );
    crossAccountCount = Math.max(
      currentSenderThread?.account_count || 0,
      linkedIds.length
    );

    const crossHint =
      accountScopeId <= 0 && crossAccountCount > 1
        ? tr(` · 跨 ${crossAccountCount} 邮箱`, ` · ${crossAccountCount} mailboxes`)
        : '';
    const peerEmail =
      activeChat.senderAddress ||
      (activeChat.senderKey.includes('@') ? activeChat.senderKey : '');
    const duplicateEmailTitle = shouldSuppressDuplicateEmailSubtitle(headerTitle, peerEmail);

    if (isOfficialFeedbackBot) {
      headerSubtitle = `${OFFICIAL_FEEDBACK_BOT_HANDLE} · ${OFFICIAL_FEEDBACK_EMAIL}${crossHint}`;
    } else if (peerEmail && !duplicateEmailTitle) {
      headerSubtitle = `${peerEmail}${crossHint}`;
    } else if (accountScopeId <= 0 && crossAccountCount > 1) {
      headerSubtitle =
        params.total > 0
          ? tr(
              `跨 ${crossAccountCount} 邮箱 · 共 ${params.total} 封邮件`,
              `${crossAccountCount} mailboxes · ${params.total} messages`
            )
          : tr(`跨 ${crossAccountCount} 邮箱`, `${crossAccountCount} mailboxes`);
    } else {
      headerSubtitle = tr(`共 ${params.total} 封邮件`, `${params.total} messages`);
    }
    avatarSeed = activeChat.senderKey;
  }

  return {
    headerTitle,
    headerSubtitle,
    avatarGrad: getAvatarGradient(avatarSeed),
    avatarInitials: getAvatarInitials(headerTitle, avatarSeed),
    isOTPBot,
    isOfficialFeedbackBot,
    isFeedSender,
    channelAccount,
    crossAccountCount,
  };
}

interface TelegramStreamHeaderProps {
  activeChat: ActiveChatTarget;
  viewMode?: TGViewMode;
  meta: StreamHeaderMeta;
  currentSenderThread?: SenderThread | null;
  accounts: Account[];
  accountScopeId: number;
  linkedAccountIds?: number[];
  latestOTPMessage: ChatBubbleMessage | null;
  copiedId: string | number | null;
  chatDisplayMode: 'bubble' | 'card';
  defaultBodyMode: DefaultMailBodyMode;
  chatSwitchDirection?: ChatSwitchDirection;
  allowRemoteImages: boolean;
  attachmentThumbHeight: number;
  bubbleMaxHeight: number;
  collapseLongBubbles: boolean;
  searchBarOpen: boolean;
  chatSearch: string;
  inspectorOpen: boolean;
  sidebarCollapsed?: boolean;
  activeUnreadBanner: UnreadBannerSnapshot | null;
  showUnreadJumpBar: boolean;
  onBackMobile: () => void;
  onExpandSidebar?: () => void;
  onOpenPalette?: () => void;
  onToggleInspector: () => void;
  onChangeAccountScope?: (accountId: number) => void;
  onCopyHeaderOTP: (code: string) => void;
  onChangeChatDisplayMode: (mode: 'bubble' | 'card') => void;
  onChangeDefaultBodyMode: (mode: DefaultMailBodyMode) => void;
  onToggleAllowRemoteImages: () => void;
  onChangeAttachmentThumbHeight: (height: number) => void;
  onChangeBubbleMaxHeight: (height: number) => void;
  onToggleCollapseLongBubbles: () => void;
  onToggleSearchBar: () => void;
  onCloseSearchBar: () => void;
  onChatSearchChange: (q: string) => void;
  onMarkChatAllRead: () => void;
  onSyncAccount: (id: number) => void;
  onEditAccount: (acc: Account) => void;
  onJumpToFirstUnread: () => void;
  selectionMode?: boolean;
  onToggleSelectionMode?: () => void;
}

export const TelegramStreamHeader: React.FC<TelegramStreamHeaderProps> = (props) => {
  const {
    activeChat, meta, currentSenderThread, accounts, accountScopeId,
    linkedAccountIds,
    latestOTPMessage, copiedId, chatDisplayMode, defaultBodyMode, chatSwitchDirection = 0,
    allowRemoteImages, attachmentThumbHeight, bubbleMaxHeight, collapseLongBubbles, searchBarOpen, chatSearch, inspectorOpen,
    activeUnreadBanner, showUnreadJumpBar, onBackMobile,
    onOpenPalette, onToggleInspector, onChangeAccountScope,
    onCopyHeaderOTP, onChangeChatDisplayMode, onChangeDefaultBodyMode,
    onToggleAllowRemoteImages, onChangeAttachmentThumbHeight, onChangeBubbleMaxHeight, onToggleCollapseLongBubbles, onToggleSearchBar, onCloseSearchBar,
    onChatSearchChange, onMarkChatAllRead, onSyncAccount, onEditAccount,
    onJumpToFirstUnread, selectionMode = false, onToggleSelectionMode,
  } = props;
  const activeThumbPreset = resolveAttachmentThumbPresetKey(attachmentThumbHeight);
  const activeBubbleHeightPreset = resolveBubbleMaxHeightPresetKey(bubbleMaxHeight);
  const { tr, isEn } = useI18n();
  const { headerTitle, headerSubtitle, isOTPBot, channelAccount } = meta;
  const scopedAccount = accountScopeId > 0 ? accounts.find((a) => a.id === accountScopeId) : undefined;
  const [viewFilterOpen, setViewFilterOpen] = useState(false);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const inlineSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [localChatSearch, setLocalChatSearch] = useState(chatSearch);
  const chatSearchComposingRef = useRef(false);
  useEffect(() => {
    if (!chatSearchComposingRef.current) {
      setLocalChatSearch(chatSearch);
    }
  }, [chatSearch]);
  const headerIdentityRef = useRef<HTMLButtonElement | null>(null);
  const headerSwitchDirectionRef = useRef<ChatSwitchDirection>(chatSwitchDirection);
  headerSwitchDirectionRef.current = chatSwitchDirection;
  const headerIdentityKey =
    activeChat.kind === 'otp_bot'
      ? 'otp_bot'
      : activeChat.kind === 'channel'
      ? `channel:${activeChat.accountId}`
      : `sender:${activeChat.senderKey}`;
  const prevHeaderIdentityKeyRef = useRef<string>(headerIdentityKey);

  useLayoutEffect(() => {
    if (prevHeaderIdentityKeyRef.current === headerIdentityKey) return;
    prevHeaderIdentityKeyRef.current = headerIdentityKey;
    const handle = runChatHeaderSwitchAnimation(
      headerIdentityRef.current,
      'tg-chat-header-switch',
      headerSwitchDirectionRef.current
    );
    return () => handle.cancel();
  }, [headerIdentityKey]);

  useEffect(() => {
    if (!searchBarOpen) return;
    const timer = window.setTimeout(() => {
      inlineSearchInputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [searchBarOpen]);

  const scopeAccounts = useMemo(() => {
    if (activeChat.kind === 'otp_bot') {
      return accounts;
    }
    if (activeChat.kind !== 'sender') {
      return [];
    }
    const idSet = new Set<number>(linkedAccountIds || currentSenderThread?.account_ids || []);
    if (accountScopeId > 0) idSet.add(accountScopeId);
    if (idSet.size === 0) return [];
    return accounts.filter((a) => idSet.has(a.id));
  }, [activeChat.kind, accounts, linkedAccountIds, currentSenderThread?.account_ids, accountScopeId]);

  const showHeaderScopeControl =
    (activeChat.kind === 'sender' || activeChat.kind === 'otp_bot') &&
    Boolean(onChangeAccountScope) &&
    (accountScopeId > 0 || scopeAccounts.length > 1);

  const scopeTrack = useMagneticMenuTrack(
    scopeMenuOpen,
    `${accountScopeId}:${scopeAccounts.length}`
  );

  const streamScopeVisual: OpticalCapsuleVisual = useMemo(() => {
    if (accountScopeId > 0) {
      const dotCls = scopedAccount
        ? scopedAccount.status === 'error'
          ? 'bg-rose-500'
          : getProviderDotColor(scopedAccount.provider)
        : 'bg-tg-accent';
      const label = scopedAccount
        ? formatAccountCompactLabel(scopedAccount, accounts) || tr('已过滤', 'Filtered')
        : tr('已过滤', 'Filtered');
      return {
        key: `acc:${accountScopeId}:${isEn ? 'en' : 'zh'}`,
        icon: <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} />,
        label,
      };
    }
    return {
      key: `all:${isEn ? 'en' : 'zh'}`,
      icon: <Filter className="w-2.5 h-2.5 shrink-0" />,
      label: tr('全部邮箱', 'All Boxes'),
    };
  }, [accountScopeId, scopedAccount, accounts, isEn, tr]);

  useEffect(() => {
    if (!viewFilterOpen && !scopeMenuOpen) return;
    const closeMenus = () => {
      setViewFilterOpen(false);
      setScopeMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenus();
      }
    };
    window.addEventListener('click', closeMenus);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('click', closeMenus);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [viewFilterOpen, scopeMenuOpen]);

  useEffect(() => {
    setScopeMenuOpen(false);
  }, [activeChat, accountScopeId]);

  const inlineSearchActive = searchBarOpen || Boolean(chatSearch);

  const senderScenePillLabel = useMemo(() => {
    if (activeChat.kind !== 'sender' || isOTPBot || meta.isOfficialFeedbackBot) return null;
    if (meta.isFeedSender) return tr('订阅通知', 'Feeds');
    const scene = inferLocalSenderScene(
      activeChat.senderAddress,
      activeChat.senderKey,
      headerTitle,
      currentSenderThread?.last_subject,
      currentSenderThread?.category,
      currentSenderThread?.scene_override,
      currentSenderThread?.otp_count || 0,
      Boolean(currentSenderThread?.last_verify_url)
    );
    return formatSceneShortLabel(scene, tr);
  }, [
    activeChat,
    isOTPBot,
    meta.isOfficialFeedbackBot,
    meta.isFeedSender,
    headerTitle,
    currentSenderThread,
    tr,
  ]);

  return (
    <>
      <header
        className="tg-stream-header h-13.5 px-3.5 sm:px-5 bg-white/95 dark:bg-tg-canvas/95 backdrop-blur-md border-b border-black/[0.08] dark:border-white/[0.09] flex items-center justify-between gap-2.5 shrink-0 z-35 desktop-drag-region"
      >
        {/* 左侧：移动端返回 + 联系人标题与邮箱副标题（左栏原位卷帘收拢时，顶栏与底边线一体连续跟进） */}
        <div className="flex items-center gap-2 min-w-0">

          <button
            type="button"
            onClick={onBackMobile}
            title={tr('返回会话列表', 'Back to chats')}
            aria-label={tr('返回会话列表', 'Back to chats')}
            className="md:hidden p-1.5 -ml-1 rounded-full text-[#6e6e73] dark:text-tg-muted hover:bg-black/[0.06] dark:hover:bg-white/[0.08] shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <button
            ref={headerIdentityRef}
            type="button"
            data-tg-inspector-toggle="1"
            onClick={onToggleInspector}
            title={tr('点击查看联系人详情、待办与往来附件 (Alt+I)', 'Toggle contact inspector (Alt+I)')}
            className="flex items-center gap-2 py-1 px-2 -ml-1.5 rounded-xl hover:bg-black/[0.045] dark:hover:bg-white/[0.06] transition-colors cursor-pointer min-w-0 text-left"
          >
            {isOTPBot ? (
              <div className="w-8.5 h-8.5 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-2xs shrink-0">
                <KeyRound className="w-4 h-4" />
              </div>
            ) : activeChat.kind === 'sender' ? (
              <div className="relative shrink-0">
                <SenderAvatar
                  address={activeChat.senderAddress || activeChat.senderKey}
                  name={meta.isOfficialFeedbackBot ? 'MailLite' : headerTitle}
                  sizeClass="w-8.5 h-8.5 shadow-2xs"
                  roundedClass={
                    meta.isOfficialFeedbackBot
                      ? 'rounded-full'
                      : meta.isFeedSender
                      ? 'rounded-[9px]'
                      : 'rounded-full'
                  }
                  tgFallback={
                    <div
                      className={`w-8.5 h-8.5 ${
                        meta.isOfficialFeedbackBot
                          ? 'rounded-full'
                          : meta.isFeedSender
                          ? 'rounded-[9px]'
                          : 'rounded-full'
                      } bg-gradient-to-br ${meta.avatarGrad} flex items-center justify-center text-white font-bold text-xs shadow-2xs`}
                    >
                      {meta.avatarInitials}
                    </div>
                  }
                />
                {meta.isOfficialFeedbackBot && (
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-tg-accent border-[1.5px] border-white dark:border-tg-canvas text-white flex items-center justify-center"
                  >
                    <Check className="w-2 h-2 stroke-[3]" />
                  </span>
                )}
              </div>
            ) : activeChat.kind === 'channel' &&
              meta.channelAccount &&
              isOfficialFeedbackEmail(meta.channelAccount.email) ? (
              <SenderAvatar
                address={meta.channelAccount.email}
                name="MailLite"
                sizeClass="w-8.5 h-8.5 shadow-2xs"
                roundedClass="rounded-full"
              />
            ) : null}

            <div className="min-w-0">
              <div
                data-allhub-header-email={channelAccount?.email || undefined}
                className="flex items-center gap-1.5 min-w-0"
              >
                <span
                  data-privacy={isOTPBot || meta.isOfficialFeedbackBot ? undefined : 'identity'}
                  className="text-[14px] font-bold text-[#1d1d1f] dark:text-tg-text truncate leading-tight"
                >
                  {headerTitle}
                </span>
                {senderScenePillLabel && (
                  <span className="hidden sm:inline-flex shrink-0 px-1.5 py-[1px] rounded-full bg-tg-accent/12 dark:bg-tg-accent/22 text-tg-accent-ink dark:text-tg-accent-soft text-[10px] font-semibold">
                    {senderScenePillLabel}
                  </span>
                )}
                {(isOTPBot || meta.isOfficialFeedbackBot) && (
                  <span className="shrink-0 px-1.5 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9.5px] font-bold tracking-wider uppercase">
                    BOT
                  </span>
                )}
                <ChevronDown className="w-3.5 h-3.5 text-[#8e8e93] shrink-0" />
                {currentSenderThread?.is_muted && (
                  <BellOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                )}
              </div>
              <div
                data-privacy={isOTPBot ? undefined : 'identity'}
                className="text-[11.5px] text-[#86868b] dark:text-tg-subtle truncate leading-snug tabular-nums"
              >
                {headerSubtitle}
              </div>
            </div>
          </button>

          {showHeaderScopeControl && onChangeAccountScope && (
            <div className="relative shrink-0 desktop-no-drag">
              <OpticalMailboxCapsule
                visual={streamScopeVisual}
                scoped={accountScopeId > 0}
                open={scopeMenuOpen}
                size="sm"
                title={
                  accountScopeId > 0
                    ? tr(
                        '点击切换当前对话的其他关联邮箱',
                        'Switch mailbox filter for this conversation'
                      )
                    : tr(
                        `按单个收件邮箱筛选本会话（共 ${scopeAccounts.length} 个关联邮箱）`,
                        `Filter this conversation by mailbox (${scopeAccounts.length} mailboxes)`
                      )
                }
                clearTitle={tr('取消单邮箱过滤，返回全部邮箱', 'Clear mailbox filter')}
                onClick={(e) => {
                  e.stopPropagation();
                  setViewFilterOpen(false);
                  setScopeMenuOpen((v) => !v);
                }}
                onClear={() => {
                  setScopeMenuOpen(false);
                  onChangeAccountScope(0);
                }}
              />

              <div
                role="menu"
                data-menu-open={scopeMenuOpen ? '1' : '0'}
                aria-hidden={!scopeMenuOpen}
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-7.5 z-40 w-60 p-1.5 rounded-2xl tg-mac-menu tg-mailbox-lens-menu text-xs text-[#1d1d1f] dark:text-tg-text desktop-no-drag"
              >
                <div className="px-2.5 py-1 text-[10.5px] font-semibold text-[#8e8e93]">
                  {tr('选择收件邮箱筛选本对话', 'Select Mailbox for Conversation')}
                </div>

                <div
                  ref={scopeTrack.trackRef}
                  onMouseLeave={scopeTrack.handleTrackMouseLeave}
                  className="relative space-y-0.5"
                >
                  <div
                    ref={scopeTrack.activeBgRef}
                    aria-hidden="true"
                    className="tg-mailbox-active-bg"
                  />
                  <div
                    ref={scopeTrack.hoverMagnetRef}
                    aria-hidden="true"
                    className="tg-mailbox-hover-magnet"
                  />

                  {scopeAccounts.map((acc) => {
                    const active = accountScopeId === acc.id;
                    const primaryLabel = formatAccountCompactLabel(acc, accounts);
                    const showSubEmail =
                      primaryLabel.toLowerCase() !== acc.email.toLowerCase();
                    const dotCls =
                      acc.status === 'error'
                        ? 'bg-rose-500'
                        : getProviderDotColor(acc.provider);
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        role="menuitem"
                        data-active-option={active ? '1' : '0'}
                        onMouseEnter={scopeTrack.handleOptionMouseEnter}
                        onClick={() => {
                          onChangeAccountScope(active ? 0 : acc.id);
                          setScopeMenuOpen(false);
                        }}
                        className={`relative z-[1] w-full px-2.5 py-1.5 rounded-[11px] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                          active
                            ? 'text-tg-accent-ink dark:text-[#8cc8ff] font-semibold'
                            : ''
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls}`} />
                          <span className="min-w-0">
                            <span
                              data-privacy="identity"
                              className="block truncate leading-tight"
                            >
                              {primaryLabel}
                            </span>
                            {showSubEmail && (
                              <span
                                data-privacy="identity"
                                className="block text-[10px] font-normal text-[#86868b] dark:text-tg-subtle truncate mt-0.5"
                              >
                                {acc.email}
                              </span>
                            )}
                          </span>
                        </span>
                        {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>

                {activeChat.kind === 'sender' &&
                  scopeAccounts.length <= 1 &&
                  accounts.length > 1 && (
                    <div className="mt-1 px-2.5 py-1 text-[10.5px] text-[#86868b] dark:text-tg-subtle border-t border-black/[0.06] dark:border-white/[0.08]">
                      {tr(
                        '此联系人目前仅在上述邮箱有往来邮件',
                        'This contact only has messages in the mailbox above'
                      )}
                    </div>
                  )}
              </div>
            </div>
          )}

          {latestOTPMessage && (
            <button
              key={`${headerIdentityKey}:${latestOTPMessage.otp_code}`}
              type="button"
              onClick={(e) => {
                triggerMicroFeedback(e.currentTarget, 'check');
                onCopyHeaderOTP(latestOTPMessage.otp_code);
              }}
              title={tr('一键复制本会话最新验证码', 'Copy latest OTP in this chat')}
              className={`tg-header-pill-enter hidden lg:inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold transition-colors cursor-pointer tabular-nums shrink-0 ${
                copiedId === 'header'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:bg-emerald-500/20 dark:text-emerald-300'
              }`}
            >
              {copiedId === 'header' ? <Check className="w-3 h-3" /> : <KeyRound className="w-3 h-3" />}
              <span>{latestOTPMessage.otp_code}</span>
            </button>
          )}
        </div>

        {/* 右侧：对标 ChatInbox 右上角黄金三控件（筛选对话浮层胶囊 + 搜索胶囊 ⌘K + 联系人信息栏开关） */}
        <div className="tg-stream-header-actions-capsule inline-flex items-center gap-1 p-1 rounded-full shrink-0">
          {channelAccount && channelAccount.status === 'error' && channelAccount.last_error && (() => {
            const parsedErr = parseAccountConnectionError(channelAccount.last_error);
            return (
              <button
                type="button"
                onClick={() => onEditAccount(channelAccount)}
                title={
                  parsedErr.kind === 'auth'
                    ? tr('查看认证失败原因并重新认证', 'View error details & re-authenticate')
                    : tr('查看连接失败原因并修复', 'View error details & fix connection')
                }
                className="h-7.5 px-2.5 rounded-full bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-1 shadow-2xs transition-colors cursor-pointer"
              >
                {parsedErr.kind === 'auth' ? (
                  <KeyRound className="w-3.5 h-3.5" />
                ) : (
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                )}
                <span>
                  {parsedErr.kind === 'auth'
                    ? tr('重新认证', 'Re-auth')
                    : tr('修复连接', 'Fix')}
                </span>
              </button>
            );
          })()}

          {channelAccount && (
            <button
              type="button"
              onClick={() => onSyncAccount(channelAccount.id)}
              title={tr('立即同步此邮箱频道', 'Sync this mailbox channel now')}
              className="w-7.5 h-7.5 rounded-full tg-mac-icon-btn flex items-center justify-center transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${channelAccount.status === 'syncing' ? 'animate-spin text-tg-accent' : ''}`} />
            </button>
          )}

          {/* 0. 多选邮件开关（激活态高亮，配合气泡流左侧勾选框与批量操作栏） */}
          {onToggleSelectionMode && (
            <button
              type="button"
              data-tg-selection-toggle="1"
              aria-pressed={selectionMode}
              onClick={onToggleSelectionMode}
              title={
                selectionMode
                  ? tr('退出多选邮件', 'Exit email selection')
                  : tr('多选邮件', 'Select emails')
              }
              aria-label={tr('多选邮件', 'Select emails')}
              className={`w-7.5 h-7.5 rounded-full inline-flex items-center justify-center transition-all active:scale-[0.94] cursor-pointer ${
                selectionMode
                  ? 'bg-tg-accent text-white shadow-xs'
                  : 'tg-mac-icon-btn'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
            </button>
          )}

          {/* 1. 筛选对话与排版防护浮层菜单（去掉冗余下拉箭头，与右侧工具圆钮保持一致） */}
          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setScopeMenuOpen(false);
                setViewFilterOpen((v) => !v);
              }}
              title={tr('对话视图、正文排版与追踪防护', 'Conversation view, layout & privacy shield')}
              aria-label={tr('筛选对话', 'Filter conversation')}
              className={`w-7.5 h-7.5 rounded-full inline-flex items-center justify-center transition-all active:scale-[0.94] cursor-pointer ${
                viewFilterOpen
                  ? 'bg-tg-accent text-white shadow-xs'
                  : 'tg-mac-icon-btn'
              }`}
            >
              <ListFilter className="w-3.5 h-3.5" />
            </button>

            <div
              role="menu"
              data-menu-open={viewFilterOpen ? '1' : '0'}
              aria-hidden={!viewFilterOpen}
              style={{ '--tg-menu-origin': 'calc(100% - 14px) -6px' } as React.CSSProperties}
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-9.5 z-40 w-62 max-h-[calc(100vh-76px)] overflow-y-auto p-1.5 rounded-2xl tg-mac-menu tg-menu-spring text-xs text-[#1d1d1f] dark:text-tg-text desktop-no-drag"
            >
                <div className="px-2.5 py-1 text-[10.5px] font-semibold text-[#8e8e93]">
                  {tr('对话呈现形式', 'Conversation Layout')}
                </div>
                <div className="grid grid-cols-2 gap-1 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      onChangeChatDisplayMode('bubble');
                      setViewFilterOpen(false);
                    }}
                    className={`px-2.5 py-1.5 rounded-xl flex items-center justify-center gap-1.5 font-medium transition-colors cursor-pointer ${
                      chatDisplayMode === 'bubble'
                        ? 'bg-tg-accent text-white'
                        : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09] text-[#6e6e73] dark:text-tg-muted'
                    }`}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>{tr('消息气泡', 'Messages')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeChatDisplayMode('card');
                      setViewFilterOpen(false);
                    }}
                    className={`px-2.5 py-1.5 rounded-xl flex items-center justify-center gap-1.5 font-medium transition-colors cursor-pointer ${
                      chatDisplayMode === 'card'
                        ? 'bg-tg-accent text-white'
                        : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09] text-[#6e6e73] dark:text-tg-muted'
                    }`}
                  >
                    <LayoutList className="w-3.5 h-3.5" />
                    <span>{tr('邮件卡片', 'Threads')}</span>
                  </button>
                </div>

                <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
                <div className="px-2.5 py-1 text-[10.5px] font-semibold text-[#8e8e93]">
                  {tr('默认正文渲染', 'Default Body Mode')}
                </div>
                {(
                  [
                    {
                      key: 'rich',
                      label: tr('智能富文本（随主题自适应）', 'Adaptive Rich Text'),
                      icon: <Code2 className="w-3.5 h-3.5" />,
                    },
                    {
                      key: 'original',
                      label: tr('原信排版（独立原色信纸）', 'Original Paper HTML'),
                      icon: <MailOpen className="w-3.5 h-3.5" />,
                    },
                    {
                      key: 'plain',
                      label: tr('清爽纯文本', 'Plain Text Only'),
                      icon: <FileText className="w-3.5 h-3.5" />,
                    },
                  ] as const
                ).map((opt) => {
                  const active = defaultBodyMode === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        onChangeDefaultBodyMode(opt.key);
                        setViewFilterOpen(false);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <span className="text-[#6e6e73] dark:text-tg-muted">{opt.icon}</span>
                        <span className="truncate">{opt.label}</span>
                      </span>
                      {active && <Check className="w-3.5 h-3.5 text-tg-accent shrink-0" />}
                    </button>
                  );
                })}

                <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
                <div className="px-2.5 py-1 flex items-center justify-between gap-2 text-[10.5px] font-semibold text-[#8e8e93]">
                  <span>{tr('图片高度', 'Image Height')}</span>
                  <span className="font-mono font-normal tabular-nums text-[#8e8e93]/90">
                    {attachmentThumbHeight}px
                  </span>
                </div>
                <div
                  role="group"
                  aria-label={tr('图片高度', 'Image Height')}
                  className="grid grid-cols-3 gap-1 p-1"
                >
                  {ATTACHMENT_THUMB_HEIGHT_PRESETS.map((preset) => {
                    const active = activeThumbPreset === preset.key;
                    const label =
                      preset.key === 'compact'
                        ? tr('小', 'Small')
                        : preset.key === 'standard'
                        ? tr('中', 'Medium')
                        : tr('大', 'Large');
                    return (
                      <button
                        key={preset.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onChangeAttachmentThumbHeight(preset.height)}
                        title={`${label} · ${preset.height}px`}
                        className={`px-2 py-1.5 rounded-xl flex items-center justify-center font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-tg-accent text-white'
                            : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09] text-[#6e6e73] dark:text-tg-muted'
                        }`}
                      >
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
                <div className="px-2.5 py-1 flex items-center justify-between gap-2 text-[10.5px] font-semibold text-[#8e8e93]">
                  <span>{tr('气泡高度', 'Bubble Height')}</span>
                  <span className="font-mono font-normal tabular-nums text-[#8e8e93]/90">
                    {collapseLongBubbles ? `${bubbleMaxHeight}px` : tr('完整展开', 'Full')}
                  </span>
                </div>
                <div
                  role="group"
                  aria-label={tr('气泡高度', 'Bubble Height')}
                  className="grid grid-cols-3 gap-1 p-1"
                >
                  {BUBBLE_MAX_HEIGHT_PRESETS.map((preset) => {
                    const active = collapseLongBubbles && activeBubbleHeightPreset === preset.key;
                    const label =
                      preset.key === 'compact'
                        ? tr('小', 'Small')
                        : preset.key === 'standard'
                        ? tr('中', 'Medium')
                        : tr('大', 'Large');
                    return (
                      <button
                        key={preset.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          if (!collapseLongBubbles) onToggleCollapseLongBubbles();
                          onChangeBubbleMaxHeight(preset.height);
                        }}
                        title={`${label} · ${preset.height}px`}
                        className={`px-2 py-1.5 rounded-xl flex items-center justify-center font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-tg-accent text-white'
                            : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09] text-[#6e6e73] dark:text-tg-muted'
                        }`}
                      >
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={!collapseLongBubbles}
                  onClick={onToggleCollapseLongBubbles}
                  className="w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    {collapseLongBubbles ? (
                      <FoldVertical className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
                    ) : (
                      <UnfoldVertical className="w-3.5 h-3.5 text-tg-accent" />
                    )}
                    <span>{tr('默认展开完整正文', 'Always Expand Long Body')}</span>
                  </span>
                  {!collapseLongBubbles && <Check className="w-3.5 h-3.5 text-tg-accent shrink-0" />}
                </button>

                <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
                {!IS_LITE_EDITION && (
                  <button
                    type="button"
                    onClick={() => {
                      onToggleAllowRemoteImages();
                      setViewFilterOpen(false);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      {allowRemoteImages ? (
                        <ImageIcon className="w-3.5 h-3.5 text-tg-accent" />
                      ) : (
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                      )}
                      <span>{tr('屏蔽外链追踪像素', 'Block Remote Trackers')}</span>
                    </span>
                    {!allowRemoteImages && <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    onToggleSearchBar();
                    setViewFilterOpen(false);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl flex items-center gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5 text-tg-accent" />
                  <span>{tr('在当前对话中搜索', 'Search in Conversation')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onMarkChatAllRead();
                    setViewFilterOpen(false);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl flex items-center gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5 text-tg-accent" />
                  <span>{tr('本会话全部标为已读', 'Mark Conversation Read')}</span>
                </button>

                {channelAccount && (
                  <button
                    type="button"
                    onClick={() => {
                      onEditAccount(channelAccount);
                      setViewFilterOpen(false);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl flex items-center gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
                    <span>{tr('编辑邮箱频道连接', 'Configure Channel')}</span>
                  </button>
                )}
            </div>
          </div>

          {/* 2. 对话内搜索框（常驻 .tg-stream-search-fold 水平 0fr → 1fr 平滑伸缩，不硬挤压左侧按钮） */}
          <div
            className={`tg-stream-search-fold ${
              inlineSearchActive ? 'mx-0' : '-mx-0.5'
            }`}
            data-open={inlineSearchActive ? 'true' : 'false'}
            aria-hidden={!inlineSearchActive || undefined}
            inert={!inlineSearchActive || undefined}
          >
            <div className="tg-stream-search-clip">
              <div className="h-7.5 w-40 sm:w-54 px-2.5 rounded-full bg-black/[0.055] dark:bg-white/[0.08] border border-tg-accent/60 flex items-center gap-1.5">
                <Search className="w-3.5 h-3.5 text-tg-accent shrink-0" />
                <input
                  ref={inlineSearchInputRef}
                  type="text"
                  tabIndex={inlineSearchActive ? 0 : -1}
                  value={localChatSearch}
                  onCompositionStart={() => {
                    chatSearchComposingRef.current = true;
                  }}
                  onCompositionEnd={(e) => {
                    chatSearchComposingRef.current = false;
                    const next = e.currentTarget.value;
                    setLocalChatSearch(next);
                    onChatSearchChange(next);
                  }}
                  onChange={(e) => {
                    const next = e.target.value;
                    setLocalChatSearch(next);
                    if (!chatSearchComposingRef.current) {
                      onChatSearchChange(next);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || chatSearchComposingRef.current || e.keyCode === 229) return;
                    if (e.key === 'Escape') onCloseSearchBar();
                  }}
                  placeholder={tr('搜索本对话...', 'Search chat...')}
                  className="flex-1 min-w-0 text-xs bg-transparent text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] outline-none"
                />
                {onOpenPalette && !chatSearch && (
                  <button
                    type="button"
                    tabIndex={inlineSearchActive ? 0 : -1}
                    onClick={onOpenPalette}
                    title={tr(
                      '打开全局聚光灯搜索面板 (⌘K)',
                      'Open Spotlight Search (⌘K)'
                    )}
                    className="hidden sm:inline-flex px-1 py-0.5 rounded bg-white/80 dark:bg-white/[0.1] text-[10px] font-mono text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer shrink-0"
                  >
                    ⌘K
                  </button>
                )}
                <button
                  type="button"
                  tabIndex={inlineSearchActive ? 0 : -1}
                  onClick={onCloseSearchBar}
                  title={tr('关闭搜索', 'Close search')}
                  className="text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* 3. 右侧联系人信息侧栏开关（方案 B 全高右岛展开时原位交棒给右栏右上角同坐标开关，消除相邻双关闭按钮冗余） */}
          <button
            type="button"
            data-tg-inspector-toggle="1"
            data-tg-header-inspector-btn="1"
            onClick={onToggleInspector}
            title={tr('显示/隐藏联系人信息 (Alt+I)', 'Toggle contact info (Alt+I)')}
            aria-label={tr('显示联系人信息', 'Show contact info')}
            className={`tg-header-inspector-btn w-7.5 h-7.5 rounded-full flex items-center justify-center shrink-0 transition-all cursor-pointer ${
              inspectorOpen
                ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft ring-1 ring-tg-accent/30'
                : 'tg-mac-icon-btn'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5 shrink-0" />
          </button>
        </div>
      </header>

      {channelAccount && channelAccount.status === 'error' && channelAccount.last_error && (() => {
        const parsedErr = parseAccountConnectionError(channelAccount.last_error);
        return (
          <div className="tg-channel-error-bar px-4 py-2.5 bg-rose-50/95 dark:bg-rose-950/40 border-b border-rose-200/85 dark:border-rose-500/30 flex flex-wrap items-start justify-between gap-2.5 shrink-0 z-10 text-xs">
            <div className="min-w-0 flex-1 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0 space-y-1">
                <div className="text-rose-900 dark:text-rose-100 leading-relaxed whitespace-pre-wrap break-words">
                  {parsedErr.summary}
                </div>
                {parsedErr.rawDetail && (
                  <div className="font-mono text-[11px] text-rose-700 dark:text-rose-300/90 break-all select-text">
                    {parsedErr.rawDetail}
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onEditAccount(channelAccount)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11.5px] font-semibold shadow-2xs cursor-pointer transition-colors"
              >
                {parsedErr.kind === 'auth' ? (
                  <KeyRound className="w-3 h-3" />
                ) : (
                  <SlidersHorizontal className="w-3 h-3" />
                )}
                <span>
                  {parsedErr.kind === 'auth'
                    ? tr('重新认证', 'Re-authenticate')
                    : tr('修改连接配置', 'Fix Settings')}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onSyncAccount(channelAccount.id)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/85 hover:bg-white dark:bg-white/10 dark:hover:bg-white/15 border border-rose-200 dark:border-white/10 text-rose-900 dark:text-rose-100 text-[11.5px] font-medium cursor-pointer transition-colors"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{tr('重试', 'Retry')}</span>
              </button>
            </div>
          </div>
        );
      })()}

      {activeUnreadBanner && showUnreadJumpBar && (
        <div className="tg-unread-jump-bar px-4 py-1.5 bg-white/95 dark:bg-tg-canvas/95 backdrop-blur-md border-b border-black/[0.07] dark:border-white/[0.08] flex items-center justify-between gap-2 shrink-0 z-15 text-xs">
          <span className="text-tg-accent-ink dark:text-tg-accent-soft font-medium truncate tabular-nums">
            {tr(
              `本次打开共有 ${activeUnreadBanner.count} 封未读新消息`,
              `${activeUnreadBanner.count} unread ${activeUnreadBanner.count === 1 ? 'message' : 'messages'} in this session`
            )}
          </span>
          <button
            type="button"
            onClick={onJumpToFirstUnread}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-white/[0.12] dark:text-white text-[11px] font-medium transition-colors cursor-pointer"
          >
            <ArrowDown className="w-3 h-3 rotate-180" />
            <span>{tr('跳至首条未读', 'First unread')}</span>
          </button>
        </div>
      )}
    </>
  );
};

export const TelegramUnreadDivider: React.FC<{ count: number }> = ({ count }) => {
  const { tr } = useI18n();
  return (
    <div className="flex items-center gap-3 my-3 select-none">
      <div className="h-px flex-1 bg-tg-accent/35 dark:bg-tg-accent-soft/35" />
      <span className="px-2.5 py-0.5 rounded-full bg-tg-accent text-white text-[11px] font-semibold shadow-2xs tabular-nums">
        {tr(`${count} 封新消息`, `${count} new ${count === 1 ? 'message' : 'messages'}`)}
      </span>
      <div className="h-px flex-1 bg-tg-accent/35 dark:bg-tg-accent-soft/35" />
    </div>
  );
};
