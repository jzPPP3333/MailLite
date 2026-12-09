import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle, ArrowDown, ArrowLeft, BellOff, Check, CheckCheck, ChevronDown, Code2,
  FileText, Filter, Image as ImageIcon, Inbox, KeyRound, LayoutList, ListFilter,
  MailOpen, MessageSquare, PanelLeft, PanelRight, RefreshCw, Search,
  ShieldCheck, SlidersHorizontal, X,
} from 'lucide-react';
import type { Account, ChatBubbleMessage, SenderThread } from '../../api/client';
import { getProviderDotColor } from '../../components/ProviderBadge';
import { useUpdateAvailability } from '../../hooks/useUpdateAvailability';
import { useI18n } from '../../i18n';
import type { DefaultMailBodyMode } from '../../mailPrefs';
import { parseAccountConnectionError } from '../../utils/accountError';
import { formatUpdateBadgeHint } from '../../utils/updateAvailability';
import {
  collectThreadAccountIds,
  formatAccountCompactLabel,
  shouldSuppressDuplicateEmailSubtitle,
} from '../../utils/tgViewSwitchState';
import type { ActiveChatTarget, TGViewMode } from '../TelegramChatList';
import { getAvatarGradient, getAvatarInitials, inferLocalSenderCategory } from '../tgUtils';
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
  allowRemoteImages: boolean;
  attachmentThumbHeight: number;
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
  onToggleSearchBar: () => void;
  onCloseSearchBar: () => void;
  onChatSearchChange: (q: string) => void;
  onMarkChatAllRead: () => void;
  onSyncAccount: (id: number) => void;
  onEditAccount: (acc: Account) => void;
  onJumpToFirstUnread: () => void;
}

export const TelegramStreamHeader: React.FC<TelegramStreamHeaderProps> = (props) => {
  const {
    activeChat, meta, currentSenderThread, accounts, accountScopeId,
    linkedAccountIds,
    latestOTPMessage, copiedId, chatDisplayMode, defaultBodyMode,
    allowRemoteImages, attachmentThumbHeight, searchBarOpen, chatSearch, inspectorOpen,
    sidebarCollapsed, activeUnreadBanner, showUnreadJumpBar, onBackMobile,
    onExpandSidebar, onOpenPalette, onToggleInspector, onChangeAccountScope,
    onCopyHeaderOTP, onChangeChatDisplayMode, onChangeDefaultBodyMode,
    onToggleAllowRemoteImages, onChangeAttachmentThumbHeight, onToggleSearchBar, onCloseSearchBar,
    onChatSearchChange, onMarkChatAllRead, onSyncAccount, onEditAccount,
    onJumpToFirstUnread,
  } = props;
  const activeThumbPreset = resolveAttachmentThumbPresetKey(attachmentThumbHeight);
  const { tr } = useI18n();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const { headerTitle, headerSubtitle, isOTPBot, channelAccount } = meta;
  const scopedAccount = accountScopeId > 0 ? accounts.find((a) => a.id === accountScopeId) : undefined;
  const [viewFilterOpen, setViewFilterOpen] = useState(false);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);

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

  useEffect(() => {
    if (!viewFilterOpen && !scopeMenuOpen) return;
    const closeMenus = () => {
      setViewFilterOpen(false);
      setScopeMenuOpen(false);
    };
    window.addEventListener('click', closeMenus);
    return () => window.removeEventListener('click', closeMenus);
  }, [viewFilterOpen, scopeMenuOpen]);

  useEffect(() => {
    setScopeMenuOpen(false);
  }, [activeChat, accountScopeId]);

  const inlineSearchActive = searchBarOpen || Boolean(chatSearch);

  return (
    <>
      <header
        className={`h-13.5 px-3.5 sm:px-5 bg-white/95 dark:bg-tg-canvas/95 backdrop-blur-md border-b border-black/[0.08] dark:border-white/[0.09] flex items-center justify-between gap-2.5 shrink-0 z-20 desktop-drag-region ${
          sidebarCollapsed ? 'desktop-tg-collapsed-header' : ''
        }`}
      >
        {/* 左侧：展开边栏按钮（边栏收起时同步露出三栏切换胶囊）+ 移动端返回 + 联系人标题与邮箱副标题 */}
        <div className="flex items-center gap-2 min-w-0">
          {sidebarCollapsed && onExpandSidebar && (
            <button
              type="button"
              onClick={onExpandSidebar}
              title={
                updateHint
                  ? `${tr('显示边栏', 'Show sidebar')} · ${updateHint}`
                  : tr('显示边栏', 'Show sidebar')
              }
              aria-label={
                updateHint
                  ? `${tr('显示边栏', 'Show sidebar')} · ${updateHint}`
                  : tr('显示边栏', 'Show sidebar')
              }
              className="relative hidden md:flex w-7.5 h-7.5 rounded-full tg-mac-icon-btn items-center justify-center shrink-0 cursor-pointer"
            >
              <PanelLeft className="w-3.5 h-3.5" />
              {updateState.hasUpdate && (
                <span
                  aria-hidden="true"
                  data-update-dot="1"
                  className="pointer-events-none absolute top-0 right-0 w-2 h-2 rounded-full bg-tg-accent dark:bg-tg-accent-soft ring-[1.5px] ring-white dark:ring-tg-canvas"
                />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onBackMobile}
            title={tr('返回会话列表', 'Back to chats')}
            className="md:hidden p-1.5 -ml-1 rounded-full text-[#6e6e73] dark:text-tg-muted hover:bg-black/[0.06] dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={onToggleInspector}
            title={tr('点击查看联系人详情、待办与往来附件 (Alt+I)', 'Toggle contact inspector (Alt+I)')}
            className="flex items-center gap-2 py-1 px-2 -ml-1.5 rounded-xl hover:bg-black/[0.045] dark:hover:bg-white/[0.06] transition-colors cursor-pointer min-w-0 text-left"
          >
            {isOTPBot ? (
              <div className="w-7.5 h-7.5 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-2xs shrink-0">
                <KeyRound className="w-3.5 h-3.5" />
              </div>
            ) : activeChat.kind === 'sender' ? (
              <div className="relative shrink-0">
                <SenderAvatar
                  address={activeChat.senderAddress || activeChat.senderKey}
                  name={meta.isOfficialFeedbackBot ? 'MailLite' : headerTitle}
                  sizeClass="w-7.5 h-7.5 shadow-2xs"
                  roundedClass={
                    meta.isOfficialFeedbackBot
                      ? 'rounded-full'
                      : meta.isFeedSender
                      ? 'rounded-[8px]'
                      : 'rounded-full'
                  }
                  tgFallback={null}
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
                sizeClass="w-7.5 h-7.5 shadow-2xs"
                roundedClass="rounded-full"
              />
            ) : null}

            <div className="min-w-0">
              <div
                data-allhub-header-email={channelAccount?.email || undefined}
                className="flex items-center gap-1.5 min-w-0"
              >
                <span className="text-[14px] font-bold text-[#1d1d1f] dark:text-tg-text truncate leading-tight">
                  {headerTitle}
                </span>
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
              <div className="text-[11.5px] text-[#86868b] dark:text-tg-subtle truncate leading-snug tabular-nums">
                {headerSubtitle}
              </div>
            </div>
          </button>

          {showHeaderScopeControl && onChangeAccountScope && (
            <div className="relative shrink-0">
              {accountScopeId > 0 ? (
                <div className="inline-flex items-center rounded-full bg-tg-accent/12 dark:bg-tg-accent/25 text-tg-accent-ink dark:text-tg-accent-soft text-[10.5px] font-medium">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setViewFilterOpen(false);
                      setScopeMenuOpen((v) => !v);
                    }}
                    title={tr(
                      '点击切换当前对话的收件邮箱筛选范围',
                      'Switch mailbox filter for this conversation'
                    )}
                    className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-l-full hover:bg-tg-accent/15 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <Filter className="w-2.5 h-2.5 shrink-0" />
                    <span className="max-w-[104px] truncate">
                      {formatAccountCompactLabel(scopedAccount, accounts) || tr('已过滤', 'Filtered')}
                    </span>
                    <ChevronDown className="w-2.5 h-2.5 opacity-75 shrink-0" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setScopeMenuOpen(false);
                      onChangeAccountScope(0);
                    }}
                    title={tr('取消单邮箱过滤，显示全部收件箱消息', 'Clear mailbox filter')}
                    aria-label={tr('取消单邮箱过滤', 'Clear mailbox filter')}
                    className="pr-1.5 pl-0.5 py-0.5 rounded-r-full hover:bg-tg-accent/18 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setViewFilterOpen(false);
                    setScopeMenuOpen((v) => !v);
                  }}
                  title={tr(
                    `按单个收件邮箱筛选本会话（共 ${scopeAccounts.length} 个关联邮箱）`,
                    `Filter this conversation by mailbox (${scopeAccounts.length} mailboxes)`
                  )}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium transition-colors cursor-pointer ${
                    scopeMenuOpen
                      ? 'bg-tg-accent text-white shadow-2xs'
                      : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#6e6e73] dark:text-tg-muted'
                  }`}
                >
                  <Filter className="w-2.5 h-2.5 shrink-0" />
                  <span>{tr('全部邮箱', 'All Boxes')}</span>
                  <ChevronDown className="w-2.5 h-2.5 opacity-75 shrink-0" />
                </button>
              )}

              {scopeMenuOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute left-0 top-7.5 z-40 w-60 p-1.5 rounded-2xl tg-mac-menu text-xs text-[#1d1d1f] dark:text-tg-text tg-pop-in"
                >
                  <div className="px-2.5 py-1 text-[10.5px] font-semibold text-[#8e8e93]">
                    {tr('按收件邮箱筛选本对话', 'Filter Conversation by Mailbox')}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeAccountScope(0);
                      setScopeMenuOpen(false);
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      accountScopeId === 0
                        ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft font-semibold'
                        : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <Inbox className="w-3.5 h-3.5 shrink-0 opacity-80" />
                      <span className="truncate">
                        {tr('全部关联邮箱', 'All Connected Mailboxes')}
                      </span>
                    </span>
                    {accountScopeId === 0 && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>

                  <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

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
                        onClick={() => {
                          onChangeAccountScope(active ? 0 : acc.id);
                          setScopeMenuOpen(false);
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                          active
                            ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft font-semibold'
                            : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls}`} />
                          <span className="min-w-0">
                            <span className="block truncate">{primaryLabel}</span>
                            {showSubEmail && (
                              <span className="block text-[10px] font-normal text-[#86868b] dark:text-tg-subtle truncate">
                                {acc.email}
                              </span>
                            )}
                          </span>
                        </span>
                        {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}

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
              )}
            </div>
          )}

          {latestOTPMessage && (
            <button
              type="button"
              onClick={() => onCopyHeaderOTP(latestOTPMessage.otp_code)}
              title={tr('一键复制本会话最新验证码', 'Copy latest OTP in this chat')}
              className={`hidden lg:inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold transition-colors cursor-pointer tabular-nums shrink-0 ${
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
        <div className="flex items-center gap-2 shrink-0">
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

          {/* 1. 筛选对话与排版防护浮层菜单 */}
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
              className={`h-7.5 px-2.5 rounded-full inline-flex items-center gap-1 text-xs font-medium transition-all cursor-pointer ${
                viewFilterOpen
                  ? 'bg-tg-accent text-white shadow-xs'
                  : 'tg-mac-icon-btn'
              }`}
            >
              <ListFilter className="w-3.5 h-3.5" />
              <ChevronDown className="w-3 h-3 opacity-70" />
            </button>

            {viewFilterOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-9.5 z-40 w-62 max-h-[calc(100vh-76px)] overflow-y-auto p-1.5 rounded-2xl tg-mac-menu text-xs text-[#1d1d1f] dark:text-tg-text tg-pop-in"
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
            )}
          </div>

          {/* 2. ChatInbox 原位搜索胶囊（未输入时显示「搜索 ⌘K」，点击可当前会话过滤或点 ⌘K 全局检索） */}
          {inlineSearchActive ? (
            <div className="h-7.5 w-38 sm:w-52 px-2.5 rounded-full bg-black/[0.055] dark:bg-white/[0.08] border border-tg-accent/60 flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-tg-accent shrink-0" />
              <input
                type="text"
                value={chatSearch}
                onChange={(e) => onChatSearchChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Escape') onCloseSearchBar();
                }}
                placeholder={tr('搜索本对话...', 'Search chat...')}
                autoFocus
                className="flex-1 min-w-0 text-xs bg-transparent text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] outline-none"
              />
              <button
                type="button"
                onClick={onCloseSearchBar}
                title={tr('关闭搜索', 'Close search')}
                className="text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="h-7.5 rounded-full bg-black/[0.045] hover:bg-black/[0.075] dark:bg-white/[0.07] dark:hover:bg-white/[0.11] border border-black/[0.05] dark:border-white/[0.06] inline-flex items-center transition-colors">
              <button
                type="button"
                onClick={onToggleSearchBar}
                title={tr('在当前对话中搜索关键词', 'Search within this conversation')}
                className="h-full pl-2.5 pr-2 sm:pr-6 inline-flex items-center gap-1.5 text-xs text-[#86868b] dark:text-tg-subtle cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">{tr('搜索', 'Search')}</span>
              </button>
              {onOpenPalette && (
                <button
                  type="button"
                  onClick={onOpenPalette}
                  title={tr('打开全局聚光灯搜索面板 (⌘K)', 'Open Spotlight Search (⌘K)')}
                  className="hidden sm:inline-flex pr-2.5 pl-1 h-full items-center text-[10.5px] font-mono text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer"
                >
                  ⌘K
                </button>
              )}
            </div>
          )}

          {/* 3. 右侧联系人信息侧栏开关 */}
          <button
            type="button"
            onClick={onToggleInspector}
            title={tr('显示/隐藏联系人信息 (Alt+I)', 'Toggle contact info (Alt+I)')}
            aria-label={tr('显示联系人信息', 'Show contact info')}
            className={`w-7.5 h-7.5 rounded-full flex items-center justify-center transition-all cursor-pointer ${
              inspectorOpen
                ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft ring-1 ring-tg-accent/30'
                : 'tg-mac-icon-btn'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {channelAccount && channelAccount.status === 'error' && channelAccount.last_error && (() => {
        const parsedErr = parseAccountConnectionError(channelAccount.last_error);
        return (
          <div className="px-4 py-2.5 bg-rose-50/95 dark:bg-rose-950/40 border-b border-rose-200/85 dark:border-rose-500/30 flex flex-wrap items-start justify-between gap-2.5 shrink-0 z-10 text-xs">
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
        <div className="px-4 py-1.5 bg-white/95 dark:bg-tg-canvas/95 border-b border-black/[0.07] dark:border-white/[0.08] flex items-center justify-between gap-2 shrink-0 z-10 text-xs">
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
