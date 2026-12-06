import React from 'react';
import {
  ArrowDown, ArrowLeft, BellOff, Check, CheckCheck, Code2, FileText, Filter,
  Image as ImageIcon, KeyRound, LayoutList, MailOpen, MessageSquare,
  PanelRight, RefreshCw, Search, ShieldCheck, SlidersHorizontal, X,
} from 'lucide-react';
import type { Account, ChatBubbleMessage, SenderThread } from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import type { DefaultMailBodyMode } from '../../mailPrefs';
import type { ActiveChatTarget } from '../TelegramChatList';
import { getAvatarGradient, getAvatarInitials, inferLocalSenderCategory } from '../tgUtils';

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
  isFeedSender: boolean;
  channelAccount?: Account;
}

export function resolveStreamHeaderMeta(params: {
  activeChat: ActiveChatTarget;
  currentSenderThread?: SenderThread | null;
  accounts: Account[];
  accountScopeId: number;
  orderedMessages: ChatBubbleMessage[];
  total: number;
  tr: (zh: string, en: string) => string;
}): StreamHeaderMeta {
  const { activeChat, currentSenderThread, accounts, accountScopeId, orderedMessages, total, tr } = params;
  let headerTitle = '';
  let headerSubtitle = '';
  let avatarSeed = '';
  let isOTPBot = false;
  let channelAccount: Account | undefined;
  let isFeedSender = false;

  if (activeChat.kind === 'otp_bot') {
    isOTPBot = true;
    headerTitle = tr('验证码速递 Bot', 'OTP Express Bot');
    headerSubtitle = tr(
      `自动汇总全部邮箱验证码 · 共 ${total} 条`,
      `Auto-collected OTPs across all mailboxes · ${total} ${total === 1 ? 'item' : 'items'}`
    );
    avatarSeed = 'otp_bot';
  } else if (activeChat.kind === 'channel') {
    channelAccount = accounts.find((a) => a.id === activeChat.accountId);
    headerTitle = channelAccount?.display_name || channelAccount?.email || tr('邮箱频道', 'Mailbox Channel');
    const statusLabel =
      channelAccount?.status === 'listening'
        ? tr('IDLE 实时监听', 'IDLE live')
        : channelAccount?.status === 'syncing'
        ? tr('正在同步...', 'Syncing...')
        : channelAccount?.status === 'error'
        ? tr(`异常: ${channelAccount.last_error}`, `Error: ${channelAccount.last_error}`)
        : tr('就绪', 'Ready');
    headerSubtitle = tr(
      `${channelAccount?.email || ''} · ${statusLabel} · 共 ${total} 封`,
      `${channelAccount?.email || ''} · ${statusLabel} · ${total} ${total === 1 ? 'email' : 'emails'}`
    );
    avatarSeed = channelAccount?.email || String(activeChat.accountId);
  } else {
    headerTitle =
      currentSenderThread?.sender_name ||
      activeChat.senderName ||
      orderedMessages.find((m) => m.direction !== 'outbound' && m.from_name?.trim())?.from_name ||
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
    isFeedSender = cat === 'feeds';

    const scopedAcc = accountScopeId > 0 ? accounts.find((a) => a.id === accountScopeId) : undefined;
    const crossHint =
      !scopedAcc && (currentSenderThread?.account_count || 0) > 1
        ? tr(`跨 ${currentSenderThread?.account_count} 个收件箱 · `, `Across ${currentSenderThread?.account_count} mailboxes · `)
        : scopedAcc
        ? tr(`仅看 ${scopedAcc.display_name || scopedAcc.email} · `, `Filtered to ${scopedAcc.display_name || scopedAcc.email} · `)
        : '';
    const totalSummary = IS_LITE_EDITION
      ? tr(`共 ${total} 封`, `${total} ${total === 1 ? 'email' : 'emails'}`)
      : tr(`共 ${total} 封往来`, `${total} ${total === 1 ? 'message' : 'messages'}`);
    headerSubtitle = activeChat.senderAddress
      ? `${activeChat.senderAddress} · ${crossHint}${totalSummary}`
      : `${crossHint}${totalSummary}`;
    avatarSeed = activeChat.senderKey;
  }

  return {
    headerTitle,
    headerSubtitle,
    avatarGrad: getAvatarGradient(avatarSeed),
    avatarInitials: getAvatarInitials(headerTitle, avatarSeed),
    isOTPBot,
    isFeedSender,
    channelAccount,
  };
}

interface TelegramStreamHeaderProps {
  activeChat: ActiveChatTarget;
  meta: StreamHeaderMeta;
  currentSenderThread?: SenderThread | null;
  accounts: Account[];
  accountScopeId: number;
  latestOTPMessage: ChatBubbleMessage | null;
  copiedId: string | number | null;
  chatDisplayMode: 'bubble' | 'card';
  defaultBodyMode: DefaultMailBodyMode;
  allowRemoteImages: boolean;
  searchBarOpen: boolean;
  chatSearch: string;
  inspectorOpen: boolean;
  activeUnreadBanner: UnreadBannerSnapshot | null;
  showUnreadJumpBar: boolean;
  onBackMobile: () => void;
  onToggleInspector: () => void;
  onChangeAccountScope?: (accountId: number) => void;
  onCopyHeaderOTP: (code: string) => void;
  onChangeChatDisplayMode: (mode: 'bubble' | 'card') => void;
  onChangeDefaultBodyMode: (mode: DefaultMailBodyMode) => void;
  onToggleAllowRemoteImages: () => void;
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
    latestOTPMessage, copiedId, chatDisplayMode, defaultBodyMode,
    allowRemoteImages, searchBarOpen, chatSearch, inspectorOpen,
    activeUnreadBanner, showUnreadJumpBar, onBackMobile, onToggleInspector,
    onChangeAccountScope, onCopyHeaderOTP, onChangeChatDisplayMode,
    onChangeDefaultBodyMode, onToggleAllowRemoteImages, onToggleSearchBar,
    onCloseSearchBar, onChatSearchChange, onMarkChatAllRead, onSyncAccount,
    onEditAccount, onJumpToFirstUnread,
  } = props;
  const { tr } = useI18n();
  const { headerTitle, headerSubtitle, isOTPBot, isFeedSender, avatarGrad, avatarInitials, channelAccount } = meta;
  const scopedAccount = accountScopeId > 0 ? accounts.find((a) => a.id === accountScopeId) : undefined;

  return (
    <>
      <header className="h-13 px-3 sm:px-4 bg-white/95 dark:bg-tg-panel/95 backdrop-blur-md border-b border-slate-200/80 dark:border-tg-canvas flex items-center justify-between gap-2 shrink-0 z-10">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            title={tr('返回会话列表', 'Back to chats')}
            className="md:hidden p-1.5 -ml-1 rounded-full text-slate-600 dark:text-tg-muted hover:bg-slate-100 dark:hover:bg-tg-hover cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={onToggleInspector}
            title={tr('点击查看会话详情、历史验证码与往来附件 (Alt+I)', 'Toggle contact inspector, OTPs & files (Alt+I)')}
            className="flex items-center gap-2.5 py-1 px-1.5 -ml-1 rounded-xl hover:bg-slate-100/90 dark:hover:bg-tg-hover transition-colors cursor-pointer min-w-0 text-left"
          >
            {isOTPBot ? (
              <div className="w-9 h-9 rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-2xs shrink-0">
                <KeyRound className="w-4 h-4" />
              </div>
            ) : (
              <div
                className={`w-9 h-9 ${isFeedSender ? 'rounded-2xl' : 'rounded-full'} bg-gradient-to-br ${avatarGrad} flex items-center justify-center text-white font-bold text-xs shadow-2xs shrink-0`}
              >
                {avatarInitials}
              </div>
            )}

            <div className="min-w-0">
              <div data-allhub-header-email={channelAccount?.email || undefined} className="flex items-center gap-1.5 min-w-0">
                <span className="text-sm font-semibold text-slate-900 dark:text-white truncate leading-tight">
                  {headerTitle}
                </span>
                {currentSenderThread?.is_muted && <BellOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-tg-subtle truncate mt-0.5 tabular-nums">
                {headerSubtitle}
              </div>
            </div>
          </button>

          {activeChat.kind === 'sender' && accountScopeId > 0 && onChangeAccountScope && (
            <button
              type="button"
              onClick={() => onChangeAccountScope(0)}
              title={tr('取消单邮箱过滤，显示全部收件箱消息', 'Clear mailbox filter')}
              className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-bright text-[10px] font-medium shrink-0 cursor-pointer"
            >
              <Filter className="w-2.5 h-2.5" />
              <span className="max-w-[96px] truncate">
                {scopedAccount?.display_name || scopedAccount?.email.split('@')[0] || tr('已过滤', 'Filtered')}
              </span>
              <X className="w-2.5 h-2.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {latestOTPMessage && (
            <button
              type="button"
              onClick={() => onCopyHeaderOTP(latestOTPMessage.otp_code)}
              title={tr('一键复制本会话最新验证码', 'Copy latest OTP in this chat')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] sm:text-xs font-mono font-semibold transition-colors cursor-pointer tabular-nums ${
                copiedId === 'header'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:bg-emerald-500/20 dark:text-emerald-300'
              }`}
            >
              {copiedId === 'header' ? <Check className="w-3.5 h-3.5" /> : <KeyRound className="w-3.5 h-3.5" />}
              <span>{latestOTPMessage.otp_code}</span>
            </button>
          )}

          <div className="inline-flex p-0.5 rounded-full bg-slate-100 dark:bg-tg-canvas text-[11px]">
            <button
              type="button"
              onClick={() => onChangeChatDisplayMode('bubble')}
              title={tr('轻快聊天气泡视图', 'Compact chat bubbles view')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                chatDisplayMode === 'bubble'
                  ? 'bg-white dark:bg-tg-selected text-tg-accent-ink dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-tg-subtle hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <MessageSquare className="w-3 h-3" />
              <span className="hidden sm:inline">{tr('气泡', 'Chat')}</span>
            </button>

            <button
              type="button"
              onClick={() => onChangeChatDisplayMode('card')}
              title={tr('舒展完整邮件卡片视图', 'Full email cards view')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                chatDisplayMode === 'card'
                  ? 'bg-white dark:bg-tg-selected text-tg-accent-ink dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-tg-subtle hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <LayoutList className="w-3 h-3" />
              <span className="hidden sm:inline">{tr('卡片', 'Cards')}</span>
            </button>
          </div>

          <div className="hidden sm:inline-flex p-0.5 rounded-full bg-slate-100 dark:bg-tg-canvas text-[11px]">
            {(
              [
                { key: 'original', label: tr('原信排版', 'Orig'), title: tr('默认打开原信排版（独立原色信纸展示）', 'Default: Original paper layout'), icon: <MailOpen className="w-3 h-3" /> },
                { key: 'rich', label: tr('富文本', 'Rich'), title: tr('默认打开富文本（自适应气泡与深浅色主题）', 'Default: Theme-adaptive rich HTML'), icon: <Code2 className="w-3 h-3" /> },
                { key: 'plain', label: tr('纯文本', 'Plain'), title: tr('默认打开纯文本（仅显示纯文字与超链接）', 'Default: Plain text'), icon: <FileText className="w-3 h-3" /> },
              ] as const
            ).map((opt) => {
              const active = defaultBodyMode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => onChangeDefaultBodyMode(opt.key)}
                  title={opt.title}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-tg-selected text-tg-accent-ink dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-tg-subtle hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.icon}
                  <span className="hidden xl:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onToggleAllowRemoteImages}
            title={
              allowRemoteImages
                ? tr('当前默认展示外链图片（点击切换为默认屏蔽图片）', 'Default: Show remote images (click to block images by default)')
                : tr('当前默认屏蔽外链图片（点击切换为默认展示图片）', 'Default: Block remote images (click to show images by default)')
            }
            className={`hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
              allowRemoteImages
                ? 'bg-slate-100 text-slate-600 hover:text-slate-900 dark:bg-tg-canvas dark:text-tg-muted dark:hover:text-white'
                : 'bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:bg-amber-500/20 dark:text-amber-300'
            }`}
          >
            {allowRemoteImages ? (
              <ImageIcon className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
            )}
            <span className="hidden 2xl:inline">
              {allowRemoteImages ? tr('展示图片', 'Img On') : tr('屏蔽图片', 'Img Off')}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleSearchBar}
            title={tr('在当前对话中搜索', 'Search in this chat')}
            className={`p-2 rounded-full transition-colors cursor-pointer ${
              searchBarOpen || chatSearch
                ? 'bg-tg-accent/15 text-tg-accent dark:text-tg-accent-soft'
                : 'text-slate-500 hover:bg-slate-100 dark:text-tg-muted dark:hover:bg-tg-hover'
            }`}
          >
            <Search className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onMarkChatAllRead}
            title={tr('将本对话全部邮件标为已读', 'Mark all as read')}
            className="hidden sm:inline-flex p-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-tg-muted dark:hover:bg-tg-hover transition-colors cursor-pointer"
          >
            <CheckCheck className="w-4 h-4" />
          </button>

          {channelAccount && (
            <>
              <button
                type="button"
                onClick={() => onSyncAccount(channelAccount.id)}
                title={tr('立即同步此邮箱频道', 'Sync this mailbox channel now')}
                className="p-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-tg-muted dark:hover:bg-tg-hover transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${channelAccount.status === 'syncing' ? 'animate-spin text-tg-accent' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => onEditAccount(channelAccount)}
                title={tr('修改该邮箱频道连接配置', 'Configure mailbox')}
                className="hidden sm:inline-flex p-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-tg-muted dark:hover:bg-tg-hover transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onToggleInspector}
            title={tr('展开/收起联系人信息与附件侧栏 (Alt+I)', 'Toggle contact & attachments inspector (Alt+I)')}
            aria-label={tr('切换联系人信息侧栏', 'Toggle contact inspector')}
            className={`p-2 rounded-full transition-colors cursor-pointer ${
              inspectorOpen
                ? 'bg-tg-accent/15 text-tg-accent-ink dark:text-tg-accent-soft'
                : 'text-slate-500 hover:bg-slate-100 dark:text-tg-muted dark:hover:bg-tg-hover'
            }`}
          >
            <PanelRight className="w-4 h-4" />
          </button>
        </div>
      </header>

      {(searchBarOpen || chatSearch) && (
        <div className="px-4 py-2 bg-white/95 dark:bg-tg-panel/95 border-b border-slate-200/80 dark:border-tg-canvas flex items-center gap-2 shrink-0 z-10">
          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <input
            type="text"
            value={chatSearch}
            onChange={(e) => onChatSearchChange(e.target.value)}
            placeholder={tr('在当前对话内过滤关键字或验证码...', 'Filter keywords or OTPs in this chat...')}
            autoFocus
            className="flex-1 text-xs bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none"
          />
          {chatSearch && (
            <button
              type="button"
              onClick={() => onChatSearchChange('')}
              className="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
            >
              {tr('清空', 'Clear')}
            </button>
          )}
          <button
            type="button"
            onClick={onCloseSearchBar}
            title={tr('关闭搜索', 'Close search')}
            className="p-1 rounded hover:bg-slate-100 dark:hover:bg-tg-hover text-slate-400 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {activeUnreadBanner && showUnreadJumpBar && (
        <div className="px-4 py-1.5 bg-white/95 dark:bg-tg-panel/95 border-b border-slate-200/80 dark:border-tg-canvas flex items-center justify-between gap-2 shrink-0 z-10 text-xs">
          <span className="text-tg-accent-ink dark:text-tg-accent-soft font-medium truncate tabular-nums">
            {tr(
              `本次打开共有 ${activeUnreadBanner.count} 封未读新消息`,
              `${activeUnreadBanner.count} unread ${activeUnreadBanner.count === 1 ? 'message' : 'messages'} in this session`
            )}
          </span>
          <button
            type="button"
            onClick={onJumpToFirstUnread}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-selected dark:text-white text-[11px] font-medium transition-colors cursor-pointer"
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
    <div className="flex items-center gap-3 my-2.5 select-none">
      <div className="h-px flex-1 bg-tg-accent/45 dark:bg-tg-accent-soft/40" />
      <span className="px-2.5 py-0.5 rounded-full bg-tg-accent text-white text-[11px] font-semibold shadow-2xs tabular-nums">
        {tr(`${count} 封新消息`, `${count} new ${count === 1 ? 'message' : 'messages'}`)}
      </span>
      <div className="h-px flex-1 bg-tg-accent/45 dark:bg-tg-accent-soft/40" />
    </div>
  );
};
