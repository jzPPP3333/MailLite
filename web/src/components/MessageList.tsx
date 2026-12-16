import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  RefreshCw,
  CheckCheck,
  Paperclip,
  Star,
  Copy,
  Check,
  X,
  Inbox,
  MailCheck,
  Send,
  SquarePen,
  Sun,
  Moon,
  Menu,
  Mail,
  MailOpen,
  Trash2,
  AlertCircle,
  KeyRound,
  SlidersHorizontal,
  Settings,
  Bug,
  ExternalLink,
  Lightbulb,
  MessageCircleMore,
  Plus,
} from 'lucide-react';
import {
  copyText,
  type Account,
  type MailFilter,
  type MessageSummary,
  type OverviewCounts,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useUpdateAvailability } from '../hooks/useUpdateAvailability';
import { LangSwitchButton, useI18n } from '../i18n';
import type { ResolvedTheme, ThemeMode } from '../theme';
import { parseAccountConnectionError } from '../utils/accountError';
import { resolveAccountCompactLabel } from '../utils/accountCompactLabel';
import { CompactAccountLabelText } from './CompactAccountLabelText';
import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  buildOfficialFeedbackMailto,
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from '../utils/officialFeedback';
import { shouldAutoLoadNextOnScroll } from '../utils/pagination';
import { formatLocalizedRelativeTime } from '../utils/time';
import { formatOtpDisplayCode } from '../utils/classicScope';
import type { ClassicLayoutStyle } from '../utils/classicLayoutPrefs';
import { formatUpdateBadgeHint } from '../utils/updateAvailability';
import { getProviderDotColor } from './ProviderBadge';
import { SenderAvatar } from './SenderAvatar';
import {
  FeedbackVersionPicker,
  useFeedbackVersionState,
} from './FeedbackVersionPicker';

interface MessageListProps {
  messages: MessageSummary[];
  total: number;
  counts?: OverviewCounts;
  selectedFilter?: MailFilter;
  selectedAccountId?: number;
  layoutStyle?: ClassicLayoutStyle;
  listWidth?: number;
  loading: boolean;
  syncingAll: boolean;
  syncingSingleAccount?: boolean;
  activeAccount?: Account | null;
  accounts?: Account[];
  selectedMessageId: number | null;
  highlightedMessageId?: number | null;
  searchQuery: string;
  title: string;
  sidebarCollapsed?: boolean;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onToggleTheme: () => void;
  onSwitchTelegram?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  onExpandSidebar?: () => void;
  onOpenMobileMenu: () => void;
  onOpenPalette?: () => void;
  onOpenCompose?: () => void;
  onClickFeedback?: () => void;
  onOpenFeedbackCompose?: (subjectPrefix?: string) => void;
  onEditAccount?: (acc: Account) => void;
  onOpenSettings?: () => void;
  onSearchChange: (q: string) => void;
  onSelectFilter?: (filter: MailFilter, accountId?: number) => void;
  onSelectMessage: (msg: MessageSummary) => void;
  onPrefetchMessage?: (msg: MessageSummary) => void;
  onToggleStar: (msg: MessageSummary) => void;
  onToggleRead?: (msg: MessageSummary) => void;
  onDeleteMessage?: (msg: MessageSummary) => void;
  onMarkAllRead: () => void;
  onSyncAll: () => void;
  onSyncAccount?: (accountId: number) => void;
  loadingMore?: boolean;
  hasMore?: boolean;
  loadMoreFailed?: boolean;
  onLoadMore: (manual?: boolean) => void;
}

export const MessageList: React.FC<MessageListProps> = React.memo(({
  messages,
  total,
  counts,
  selectedFilter = 'all',
  selectedAccountId = 0,
  layoutStyle = 'floating-paper',
  listWidth = 388,
  loading,
  syncingAll,
  syncingSingleAccount = false,
  activeAccount = null,
  accounts = [],
  selectedMessageId,
  highlightedMessageId,
  searchQuery,
  title,
  themeMode,
  resolvedTheme,
  onToggleTheme,
  onSwitchTelegram,
  onOpenMobileMenu,
  onOpenPalette,
  onOpenCompose,
  onClickFeedback,
  onOpenFeedbackCompose,
  onEditAccount,
  onOpenSettings,
  onSearchChange,
  onSelectFilter,
  onSelectMessage,
  onPrefetchMessage,
  onToggleStar,
  onToggleRead,
  onDeleteMessage,
  onMarkAllRead,
  onSyncAll,
  onSyncAccount,
  loadingMore = false,
  hasMore,
  loadMoreFailed = false,
  onLoadMore,
}) => {
  const { isEn, tr } = useI18n();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [copiedFeedbackAddr, setCopiedFeedbackAddr] = useState(false);
  const liteFeedbackVersion = useFeedbackVersionState();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;
  const canLoadMore = (hasMore ?? messages.length < total) && messages.length < total;

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [selectedAccountId, activeAccount?.id, selectedFilter]);
  useEffect(() => {
    if (!canLoadMore || loading || loadingMore || loadMoreFailed) return;
    const rootEl = scrollRef.current;
    const sentinelEl = loadMoreSentinelRef.current;
    if (!rootEl || !sentinelEl || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (rootEl.clientHeight <= 0) return;
        onLoadMoreRef.current(false);
      },
      {
        root: rootEl,
        rootMargin: '0px 0px 200px 0px',
        threshold: 0,
      }
    );
    observer.observe(sentinelEl);
    return () => observer.disconnect();
  }, [canLoadMore, loading, loadingMore, loadMoreFailed, messages.length]);

  const handleListScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (
      shouldAutoLoadNextOnScroll({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        thresholdPx: 200,
        hasMore: canLoadMore,
        loading,
        loadingMore,
        failed: loadMoreFailed,
      })
    ) {
      onLoadMoreRef.current(false);
    }
  };

  const activeAccountErr = React.useMemo(
    () =>
      activeAccount &&
      activeAccount.status === 'error' &&
      activeAccount.last_error
        ? parseAccountConnectionError(activeAccount.last_error)
        : null,
    [activeAccount]
  );

  const globalErrorAccounts = React.useMemo(
    () =>
      selectedAccountId === 0
        ? accounts.filter((a) => a.status === 'error' && Boolean(a.last_error))
        : [],
    [selectedAccountId, accounts]
  );

  const freshUnreadOTP = React.useMemo(() => {
    const latestOTP = messages.find((m) => Boolean(m.otp_code));
    if (!latestOTP || latestOTP.is_read) return undefined;
    const ts = new Date(latestOTP.received_at).getTime();
    if (Number.isNaN(ts) || Date.now() - ts > 15 * 60 * 1000) return undefined;
    return latestOTP;
  }, [messages]);

  const handleCopyOTP = async (e: React.MouseEvent, msg: MessageSummary) => {
    e.stopPropagation();
    if (!msg.otp_code) return;
    await copyText(msg.otp_code);
    setCopiedId(msg.id);
    setTimeout(() => {
      setCopiedId((prev) => (prev === msg.id ? null : prev));
    }, 1800);
  };

  const themeTooltip =
    resolvedTheme === 'dark'
      ? tr(
          `当前：夜间深色${themeMode === 'system' ? '（跟随系统）' : ''} · 点击切换日间模式`,
          `Current: Dark${themeMode === 'system' ? ' (System)' : ''} · Click for Light mode`
        )
      : tr(
          `当前：日间浅色${themeMode === 'system' ? '（跟随系统）' : ''} · 点击切换夜间模式`,
          `Current: Light${themeMode === 'system' ? ' (System)' : ''} · Click for Dark mode`
        );

  const isTriIslands = layoutStyle === 'tri-islands';

  return (
    <section
      style={{ '--mh-list-w': `${listWidth}px` } as React.CSSProperties}
      className={`classic-list-island w-full md:w-[var(--mh-list-w)] shrink-0 flex flex-col h-full safe-area-top ${
        isTriIslands
          ? 'bg-white dark:bg-tg-canvas border-r border-black/[0.08] dark:border-white/[0.09] md:border md:border-[#dce1e9] md:dark:border-white/[0.10] md:rounded-2xl md:shadow-2xs md:dark:shadow-[0_2px_14px_rgba(0,0,0,0.42)] md:overflow-hidden'
          : 'bg-[#F7F6F3] dark:bg-[#19191C] border-r border-black/[0.055] dark:border-white/[0.06]'
      }`}
    >
      {/* 顶部栏：桌面端直嵌极简搜索槽（h-14 与左栏齐平，零重复筛选栏）；移动端保留汉堡菜单与动作图标 */}
      <div
        className={`classic-list-topbar h-14 px-3 flex items-center justify-between gap-2 shrink-0 desktop-drag-region ${
          isTriIslands
            ? 'border-b border-[#eef1f6] dark:border-white/[0.08]'
            : ''
        }`}
      >
        {/* 移动端左侧菜单 + 标题 */}
        <div className="flex md:hidden items-center gap-2 min-w-0 flex-1">
          <button
            onClick={onOpenMobileMenu}
            title={
              updateHint
                ? `${tr('打开邮箱导航', 'Open mailbox menu')} · ${updateHint}`
                : tr('打开邮箱导航', 'Open mailbox menu')
            }
            aria-label={
              updateHint
                ? `${tr('打开邮箱导航', 'Open mailbox menu')} · ${updateHint}`
                : tr('打开邮箱导航', 'Open mailbox menu')
            }
            className="relative p-1.5 -ml-1 rounded-lg text-[#57554F] dark:text-[#A4A39D] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <Menu className="w-4 h-4" />
            {updateState.hasUpdate && (
              <span
                aria-hidden="true"
                data-update-dot="1"
                className="pointer-events-none absolute top-1 right-1 w-[7px] h-[7px] rounded-full bg-[#DC6850] ring-[1.5px] ring-[#F7F6F3] dark:ring-[#19191C]"
              />
            )}
          </button>

          <h2 className="text-sm font-semibold text-[#1C1B19] dark:text-[#F2F1ED] truncate">
            {title}
          </h2>
          <span className="text-xs text-[#8A8780] dark:text-[#7E7C76] shrink-0 tabular-nums">
            ({total})
          </span>
        </div>

        {/* 桌面端主搜索槽（融入顶栏，留出清爽顶部节奏） */}
        <div className="hidden md:flex relative items-center flex-1 min-w-0 desktop-no-drag">
          <Search className="w-3.5 h-3.5 text-[#8A8780] dark:text-[#7E7C76] absolute left-3 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={tr('搜索邮件', 'Search mail')}
            className="classic-list-search-input w-full h-8.5 pl-8.5 pr-12 text-[12.5px] bg-white/85 dark:bg-[#131315] text-[#1C1B19] dark:text-[#F2F1ED] placeholder:text-[#96938C] dark:placeholder:text-[#6E6C67] border border-black/[0.08] dark:border-white/[0.08] focus:bg-white dark:focus:bg-[#101012] focus:border-black/[0.2] dark:focus:border-white/[0.2] rounded-[9px] outline-none transition-all shadow-[0_1px_1px_rgba(24,24,27,0.025)]"
          />
          {searchQuery ? (
            <button
              onClick={() => onSearchChange('')}
              title={tr('清空搜索', 'Clear search')}
              aria-label={tr('清空搜索', 'Clear search')}
              className="absolute right-2.5 text-[#8A8780] hover:text-[#1C1B19] dark:text-[#7E7C76] dark:hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            onOpenPalette && (
              <button
                type="button"
                onClick={onOpenPalette}
                title={tr(
                  '打开聚光灯全文搜索与快捷指令面板 (⌘K / Ctrl+K)',
                  'Open Spotlight Command & Search Palette (⌘K / Ctrl+K)'
                )}
                aria-label={tr(
                  '打开聚光灯全文搜索与快捷指令面板',
                  'Open Spotlight Command & Search Palette'
                )}
                className="absolute right-1.5 px-1.5 py-0.5 rounded-[5px] bg-[#F4F3EE] hover:bg-[#ECEAE3] dark:bg-[#232327] dark:hover:bg-[#2C2C31] border border-black/[0.07] dark:border-white/[0.08] text-[10px] font-mono text-[#73716A] dark:text-[#96948E] cursor-pointer transition-colors"
              >
                ⌘K
              </button>
            )
          )}
        </div>

        {/* 移动端顶部快捷图标 */}
        <div className="flex md:hidden items-center gap-1 shrink-0">
          {!IS_LITE_EDITION && onOpenCompose && (
            <button
              type="button"
              onClick={onOpenCompose}
              title={tr('撰写新邮件 (C)', 'Compose new email (C)')}
              aria-label={tr('写信', 'Compose')}
              className="inline-flex p-1.5 rounded-lg text-[#484641] hover:bg-black/[0.05] dark:text-[#D4D2CC] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <SquarePen className="w-4 h-4" />
            </button>
          )}

          {onClickFeedback && (
            <button
              type="button"
              onClick={onClickFeedback}
              title={tr(
                'MailLite 官方反馈 Bot (feedback@maillite.dev)',
                'MailLite Feedback Bot (feedback@maillite.dev)'
              )}
              aria-label={tr('官方反馈 Bot', 'Feedback Bot')}
              className="inline-flex relative p-1.5 rounded-lg text-[#57554F] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <MessageCircleMore className="w-4 h-4" />
              {(counts?.feedback_unread || 0) > 0 && (
                <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[#DC6850]" />
              )}
            </button>
          )}

          {onSwitchTelegram && (
            <a
              href="/tg"
              onClick={onSwitchTelegram}
              title={tr('切换 Telegram 对话看信 (/tg)', 'Switch to Telegram Chat View (/tg)')}
              className="inline-flex p-1.5 rounded-lg text-[#57554F] hover:bg-black/[0.05] dark:text-[#A4A39D] dark:hover:bg-white/[0.08] transition-colors"
            >
              <Send className="w-4 h-4" />
            </a>
          )}

          <span className="inline-flex">
            <LangSwitchButton
              compact
              className="text-[#57554F] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.08]"
            />
          </span>

          <button
            onClick={onToggleTheme}
            title={themeTooltip}
            className="inline-flex p-1.5 rounded-lg text-[#57554F] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          <button
            onClick={onMarkAllRead}
            disabled={Boolean(
              activeAccount &&
                activeAccount.unread_count === 0 &&
                !messages.some((m) => !m.is_read)
            )}
            title={
              activeAccount
                ? activeAccount.unread_count > 0
                  ? tr(
                      `将此邮箱 ${activeAccount.unread_count} 封未读标为已读`,
                      `Mark ${activeAccount.unread_count} unread in this mailbox as read`
                    )
                  : tr('此邮箱已全部已读', 'All emails in this mailbox are read')
                : tr('当前视图全部标为已读', 'Mark all as read')
            }
            className="p-1.5 rounded-lg text-[#57554F] hover:text-[#1C1B19] hover:bg-black/[0.05] disabled:opacity-35 disabled:pointer-events-none dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <CheckCheck className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              if (activeAccount && onSyncAccount) {
                onSyncAccount(activeAccount.id);
              } else {
                onSyncAll();
              }
            }}
            title={
              activeAccount && onSyncAccount
                ? tr('立即同步此邮箱', 'Sync this mailbox now')
                : tr('立即同步全部邮箱', 'Sync all mailboxes now')
            }
            className="p-1.5 rounded-lg text-[#57554F] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${
                syncingAll ||
                (activeAccount &&
                  (syncingSingleAccount || activeAccount.status === 'syncing'))
                  ? 'animate-spin text-[#1C1B19] dark:text-[#F2F1ED]'
                  : ''
              }`}
            />
          </button>
        </div>
      </div>

      {/* 作用域主标题行 + 移动端搜索 + 异常告警 + 暖象牙新鲜验证码微卡（已彻底移除重复的四合一筛选按钮） */}
      <div className="classic-list-filterbar px-3 pt-0.5 pb-2.5 space-y-2.5 shrink-0">
        {/* 移动端搜索槽 */}
        <div className="relative flex md:hidden items-center">
          <Search className="w-3.5 h-3.5 text-[#8A8780] dark:text-[#7E7C76] absolute left-3 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={tr('搜索主题、发件人...', 'Search subject, sender...')}
            className="classic-list-search-input w-full h-8 pl-8.5 pr-9 text-xs bg-white dark:bg-[#131315] text-[#1C1B19] dark:text-[#F2F1ED] placeholder:text-[#96938C] dark:placeholder:text-[#6E6C67] border border-black/[0.08] dark:border-white/[0.08] rounded-[9px] outline-none"
          />
          {searchQuery && (
            <button
              onClick={() => onSearchChange('')}
              title={tr('清空搜索', 'Clear search')}
              aria-label={tr('清空搜索', 'Clear search')}
              className="absolute right-2.5 text-[#8A8780] hover:text-[#1C1B19] dark:text-[#7E7C76] dark:hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* 桌面端方案 A 作用域主标题条（例如「工作主号 · 全部收件」+ 安静的操作图标与单账号一键复位） */}
        <div className="hidden md:flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            {activeAccount && onEditAccount ? (
              <button
                type="button"
                onClick={() => onEditAccount(activeAccount)}
                title={tr(
                  `点击查看 ${activeAccount.email} 邮箱详情与配置`,
                  `Click to view details & settings for ${activeAccount.email}`
                )}
                className="group inline-flex items-center gap-1.5 min-w-0 px-1 py-0.5 -ml-1 rounded-md hover:bg-black/[0.045] dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
              >
                <h2
                  data-privacy="identity"
                  className="text-[14.5px] font-semibold tracking-[-0.015em] text-[#1C1B19] dark:text-[#F2F1ED] truncate"
                >
                  {title}
                </h2>
                <SlidersHorizontal className="w-3 h-3 text-[#96938C] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
              </button>
            ) : (
              <h2 className="text-[14.5px] font-semibold tracking-[-0.015em] text-[#1C1B19] dark:text-[#F2F1ED] truncate">
                {title}
              </h2>
            )}
            <span className="text-[11.5px] text-[#8E8B84] dark:text-[#7E7C76] shrink-0 tabular-nums">
              {total}
            </span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {activeAccount && onSelectFilter && (
              <button
                type="button"
                onClick={() =>
                  onSelectFilter(
                    selectedFilter === 'feedback' ? 'all' : selectedFilter,
                    0
                  )
                }
                title={tr(
                  '取消单账号限定，查看全部邮箱',
                  'Clear account scope and view all mailboxes'
                )}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 mr-0.5 rounded-md text-[11px] font-medium text-[#6A6862] hover:text-[#1C1B19] bg-black/[0.045] hover:bg-black/[0.08] dark:text-[#A4A39D] dark:hover:text-white dark:bg-white/[0.07] dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
              >
                <span>{tr('全部', 'All')}</span>
                <X className="w-2.5 h-2.5" />
              </button>
            )}
            <button
              onClick={onMarkAllRead}
              disabled={Boolean(
                activeAccount &&
                  activeAccount.unread_count === 0 &&
                  !messages.some((m) => !m.is_read)
              )}
              title={
                activeAccount
                  ? activeAccount.unread_count > 0
                    ? tr(
                        `将此邮箱 ${activeAccount.unread_count} 封未读标为已读`,
                        `Mark ${activeAccount.unread_count} unread in this mailbox as read`
                      )
                    : tr('此邮箱已全部已读', 'All emails in this mailbox are read')
                  : tr('当前视图全部标为已读', 'Mark all as read')
              }
              className="p-1.5 rounded-lg text-[#73716A] hover:text-[#1C1B19] hover:bg-black/[0.05] disabled:opacity-35 disabled:pointer-events-none dark:text-[#8E8C86] dark:hover:text-white dark:hover:bg-white/[0.075] transition-colors cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                if (activeAccount && onSyncAccount) {
                  onSyncAccount(activeAccount.id);
                } else {
                  onSyncAll();
                }
              }}
              title={
                activeAccount && onSyncAccount
                  ? tr('立即同步此邮箱', 'Sync this mailbox now')
                  : tr('立即同步全部邮箱', 'Sync all mailboxes now')
              }
              className="p-1.5 rounded-lg text-[#73716A] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#8E8C86] dark:hover:text-white dark:hover:bg-white/[0.075] transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  syncingAll ||
                  (activeAccount &&
                    (syncingSingleAccount || activeAccount.status === 'syncing'))
                    ? 'animate-spin text-[#1C1B19] dark:text-[#F2F1ED]'
                    : ''
                }`}
              />
            </button>
          </div>
        </div>

        {/* 仅在官方反馈 Bot 视图下呈现极简快捷操作条 */}
        {selectedFilter === 'feedback' && onSelectFilter && (
          <div className="flex items-center justify-between gap-2 px-0.5">
            <span className="text-[11px] font-medium text-[#73716A] dark:text-[#96948E]">
              {tr('官方反馈往来', 'Official Feedback')}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              {!IS_LITE_EDITION && onOpenFeedbackCompose && (
                <button
                  type="button"
                  onClick={() => onOpenFeedbackCompose()}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white hover:bg-[#FCFBF9] border border-black/[0.09] text-[#1C1B19] dark:bg-[#242428] dark:hover:bg-[#2C2C31] dark:border-white/[0.10] dark:text-[#F2F1ED] text-[11px] font-medium transition-colors cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>{tr('新反馈', 'New')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onSelectFilter('all', 0)}
                title={tr('返回全部收件', 'Back to Inbox')}
                aria-label={tr('返回全部收件', 'Back to Inbox')}
                className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-black/[0.045] hover:bg-black/[0.08] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[#6A6862] dark:text-[#A4A39D] transition-colors cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}

        {activeAccount && activeAccountErr && (
          <div className="p-2.5 rounded-[10px] bg-rose-50/90 dark:bg-rose-950/35 border border-rose-200/90 dark:border-rose-500/35 space-y-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-semibold text-rose-800 dark:text-rose-200">
                  <span>
                    {activeAccountErr.kind === 'auth'
                      ? tr('邮箱认证失败 · 暂停收信', 'Authentication Failed · Sync Paused')
                      : activeAccountErr.kind === 'proxy'
                      ? tr('代理或网络连接超时', 'Proxy / Network Timeout')
                      : tr('邮箱连接失败', 'Connection Error')}
                  </span>
                  {activeAccountErr.authFused && (
                    <span className="px-1.5 py-[0.5px] rounded bg-rose-600/12 dark:bg-rose-400/15 text-[10px] font-medium text-rose-700 dark:text-rose-300">
                      {tr('防锁号熔断中', 'Auto-retry paused')}
                    </span>
                  )}
                </div>
                <div className="text-[11px] leading-relaxed text-rose-900 dark:text-rose-100/95 whitespace-pre-wrap break-words">
                  {activeAccountErr.summary}
                </div>
                {activeAccountErr.rawDetail && (
                  <div className="px-2 py-1 rounded bg-white/80 dark:bg-black/30 border border-rose-200/70 dark:border-rose-500/20 font-mono text-[10px] text-rose-800 dark:text-rose-200/85 break-all select-text">
                    {activeAccountErr.rawDetail}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pl-5.5">
              {onEditAccount && (
                <button
                  type="button"
                  onClick={() => onEditAccount(activeAccount)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold shadow-2xs cursor-pointer transition-colors"
                >
                  {activeAccountErr.kind === 'auth' ? (
                    <KeyRound className="w-3 h-3" />
                  ) : (
                    <SlidersHorizontal className="w-3 h-3" />
                  )}
                  <span>
                    {activeAccountErr.kind === 'auth'
                      ? tr('重新认证', 'Re-authenticate')
                      : tr('修改连接配置', 'Fix Settings')}
                  </span>
                </button>
              )}

              {activeAccountErr.kind === 'proxy' && onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white hover:bg-rose-50 dark:bg-white/10 dark:hover:bg-white/15 border border-rose-200 dark:border-rose-400/30 text-rose-800 dark:text-rose-100 text-[11px] font-medium cursor-pointer transition-colors"
                >
                  <Settings className="w-3 h-3" />
                  <span>{tr('全局代理设置', 'Global Proxy')}</span>
                </button>
              )}

              {onSyncAccount && (
                <button
                  type="button"
                  onClick={() => onSyncAccount(activeAccount.id)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/85 hover:bg-white dark:bg-white/[0.08] dark:hover:bg-white/[0.15] border border-rose-200/75 dark:border-white/10 text-slate-700 dark:text-slate-200 text-[11px] font-medium cursor-pointer transition-colors"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${
                      syncingSingleAccount || activeAccount.status === 'syncing'
                        ? 'animate-spin'
                        : ''
                    }`}
                  />
                  <span>{tr('重试连接', 'Retry')}</span>
                </button>
              )}
            </div>
          </div>
        )}

        {!activeAccount && globalErrorAccounts.length > 0 && (() => {
          if (globalErrorAccounts.length === 1) {
            const firstErrAcc = globalErrorAccounts[0];
            const firstParsed = parseAccountConnectionError(firstErrAcc.last_error);
            return (
              <div
                onClick={() => {
                  if (onSelectFilter) {
                    onSelectFilter('all', firstErrAcc.id);
                  } else if (onEditAccount) {
                    onEditAccount(firstErrAcc);
                  }
                }}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] bg-rose-50/90 hover:bg-rose-100/75 dark:bg-rose-950/35 dark:hover:bg-rose-950/50 border border-rose-200/90 dark:border-rose-500/30 cursor-pointer transition-colors"
              >
                <div className="min-w-0 flex items-center gap-1.5 text-[11.5px] text-rose-800 dark:text-rose-200">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                  <span className="truncate">
                    {tr(
                      `${firstErrAcc.display_name || firstErrAcc.email} 连接失败`,
                      `${firstErrAcc.display_name || firstErrAcc.email} failed`
                    )}
                  </span>
                </div>
                {onEditAccount && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEditAccount(firstErrAcc);
                    }}
                    className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer transition-colors"
                  >
                    {firstParsed.kind === 'auth' ? (
                      <KeyRound className="w-3 h-3" />
                    ) : (
                      <SlidersHorizontal className="w-3 h-3" />
                    )}
                    <span>
                      {firstParsed.kind === 'auth'
                        ? tr('重新认证', 'Re-auth')
                        : tr('立即修复', 'Fix')}
                    </span>
                  </button>
                )}
              </div>
            );
          }

          return (
            <div className="p-2 rounded-[10px] bg-rose-50/90 dark:bg-rose-950/35 border border-rose-200/90 dark:border-rose-500/30 space-y-1.5">
              <div className="px-0.5 flex items-center justify-between gap-2 text-[11.5px] font-semibold text-rose-800 dark:text-rose-200">
                <span className="inline-flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                  <span>
                    {tr(
                      `${globalErrorAccounts.length} 个邮箱连接失败`,
                      `${globalErrorAccounts.length} Mailboxes Failed`
                    )}
                  </span>
                </span>
                <span className="text-[10.5px] font-normal text-rose-700/80 dark:text-rose-300/80">
                  {tr('点击对应项查看或修复', 'Select a mailbox to fix')}
                </span>
              </div>

              <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                {globalErrorAccounts.map((errAcc) => {
                  const errParsed = parseAccountConnectionError(errAcc.last_error);
                  return (
                    <div
                      key={errAcc.id}
                      onClick={() => {
                        if (onSelectFilter) {
                          onSelectFilter('all', errAcc.id);
                        } else if (onEditAccount) {
                          onEditAccount(errAcc);
                        }
                      }}
                      title={`${errAcc.email} · ${errParsed.summary}`}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded-[7px] bg-white/85 hover:bg-white dark:bg-black/25 dark:hover:bg-black/40 border border-rose-200/70 dark:border-rose-500/25 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-semibold text-rose-900 dark:text-rose-100 truncate">
                          {errAcc.display_name
                            ? `${errAcc.display_name} (${errAcc.email})`
                            : errAcc.email}
                        </div>
                        <div className="text-[10.5px] text-rose-700 dark:text-rose-300/90 truncate">
                          {errParsed.summary}
                        </div>
                      </div>
                      {onEditAccount && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditAccount(errAcc);
                          }}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[10.5px] font-semibold cursor-pointer transition-colors"
                        >
                          {errParsed.kind === 'auth' ? (
                            <KeyRound className="w-2.5 h-2.5" />
                          ) : (
                            <SlidersHorizontal className="w-2.5 h-2.5" />
                          )}
                          <span>
                            {errParsed.kind === 'auth'
                              ? tr('重新认证', 'Re-auth')
                              : tr('修复', 'Fix')}
                          </span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {freshUnreadOTP && (
          <div
            onMouseEnter={() => onPrefetchMessage?.(freshUnreadOTP)}
            onPointerDown={() => onPrefetchMessage?.(freshUnreadOTP)}
            onClick={() => onSelectMessage(freshUnreadOTP)}
            className="classic-otp-pill flex items-center justify-between gap-2 px-3 py-2 rounded-[11px] bg-[#F2EDE1] hover:bg-[#ECE6D8] dark:bg-[#23211C] dark:hover:bg-[#292620] border border-[#E4DCCB] dark:border-[#363228] transition-colors cursor-pointer"
          >
            <div className="min-w-0 flex items-center gap-2 text-[12.5px]">
              <span className="w-2 h-2 rounded-full bg-[#92A875] dark:bg-[#9BB37E] shrink-0" />
              <span className="text-[#4B4944] dark:text-[#C5C2B9] truncate font-medium">
                {freshUnreadOTP.from_name || freshUnreadOTP.from_address}{' '}
                {tr('验证码', 'OTP')}
              </span>
              <span className="text-[#A8A49B] dark:text-[#66635C]">·</span>
              <span
                data-privacy="otp"
                className="font-mono font-semibold text-[13.5px] text-[#1C1B19] dark:text-[#F4F2EC] tracking-[0.06em] shrink-0"
              >
                {formatOtpDisplayCode(freshUnreadOTP.otp_code)}
              </span>
            </div>
            <button
              type="button"
              onClick={(e) => handleCopyOTP(e, freshUnreadOTP)}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-[7px] bg-white hover:bg-[#FCFBF9] dark:bg-[#2E2C27] dark:hover:bg-[#38352F] border border-black/[0.09] dark:border-white/[0.11] shadow-[0_1px_1.5px_rgba(24,24,27,0.05)] text-[#272623] dark:text-[#F2F1ED] text-[11px] font-medium cursor-pointer transition-colors"
            >
              {copiedId === freshUnreadOTP.id ? (
                <>
                  <Check className="w-3 h-3 text-[#65804B] dark:text-[#9BB37E]" />
                  <span>{tr('已复制', 'Copied')}</span>
                </>
              ) : (
                <span>{tr('复制', 'Copy')}</span>
              )}
            </button>
          </div>
        )}
      </div>

      {/* 邮件微卡列表流（严格锁定 px-3 垂直基准线，未读蓝点内置卡片中零越界） */}
      <div
        ref={scrollRef}
        onScroll={handleListScroll}
        className="flex-1 overflow-y-auto px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] space-y-1"
      >
        {loading && messages.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400 dark:text-tg-faint">
            {tr('正在加载邮件列表...', 'Loading messages...')}
          </div>
        ) : messages.length === 0 ? (
          <div className="p-10 text-center flex flex-col items-center justify-center text-slate-400 dark:text-tg-faint">
            {selectedFilter === 'unread' && !searchQuery.trim() ? (
              <>
                <MailCheck className="w-9 h-9 text-slate-300 dark:text-white/[0.18] mb-2 stroke-[1.5]" />
                <p className="text-xs">
                  {activeAccount
                    ? tr('此邮箱当前没有未读邮件', 'No unread emails in this mailbox')
                    : tr('当前没有未读邮件', 'No unread messages')}
                </p>
                {activeAccount && activeAccount.total_count > 0 && onSelectFilter && (
                  <button
                    type="button"
                    onClick={() => onSelectFilter('all', activeAccount.id)}
                    className={`mt-3 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      IS_LITE_EDITION
                        ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25'
                        : 'bg-tg-accent/12 text-tg-accent-ink hover:bg-tg-accent/20 dark:bg-tg-elevated dark:text-tg-accent-soft dark:hover:bg-tg-hover'
                    }`}
                  >
                    {tr(
                      `查看全部 ${activeAccount.total_count} 封邮件`,
                      `View all ${activeAccount.total_count} emails`
                    )}
                  </button>
                )}
              </>
            ) : selectedFilter === 'feedback' && !searchQuery.trim() ? (
              <div className="max-w-xs mx-auto flex flex-col items-center">
                <SenderAvatar
                  address={OFFICIAL_FEEDBACK_EMAIL}
                  name="MailLite"
                  sizeClass="w-10 h-10 mb-2.5"
                  roundedClass="rounded-xl"
                />
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                  <span>{getOfficialFeedbackBotName(tr)}</span>
                  <span className="px-1.5 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9.5px] font-bold tracking-wider uppercase">
                    BOT
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] font-mono text-slate-400 dark:text-slate-500">
                  {OFFICIAL_FEEDBACK_BOT_HANDLE} · {OFFICIAL_FEEDBACK_EMAIL}
                </div>
                <p className="mt-2 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                  {IS_LITE_EDITION
                    ? tr(
                        '通过系统邮件客户端发信至官方邮箱，开发者回复后将自动同步至此处。',
                        'Send feedback via your system mail app; official replies will sync right here.'
                      )
                    : tr(
                        '纯标准邮件直连开发者，支持粘贴截图；发出的反馈与官方回信都会集中展示在这里。',
                        'Direct standard email to the developer. Sent feedback and official replies appear here.'
                      )}
                </p>
                {IS_LITE_EDITION ? (
                  <div className="mt-3 flex flex-col items-center gap-2">
                    <FeedbackVersionPicker
                      selection={liteFeedbackVersion.selection}
                      detected={liteFeedbackVersion.detected}
                      versionOptions={liteFeedbackVersion.versionOptions}
                      onChange={liteFeedbackVersion.setSelection}
                      onReset={liteFeedbackVersion.resetToDetected}
                      placement="bottom"
                      align="center"
                      size="sm"
                    />
                    <div className="flex flex-wrap items-center justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          await copyText(OFFICIAL_FEEDBACK_EMAIL);
                          setCopiedFeedbackAddr(true);
                          setTimeout(() => setCopiedFeedbackAddr(false), 1800);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors cursor-pointer"
                      >
                        {copiedFeedbackAddr ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {copiedFeedbackAddr
                            ? tr('已复制', 'Copied')
                            : tr('复制邮箱', 'Copy Email')}
                        </span>
                      </button>
                      <a
                        href={buildOfficialFeedbackMailto(
                          tr('[MailLite 反馈]', '[MailLite Feedback]'),
                          liteFeedbackVersion.selection,
                          tr
                        )}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{tr('系统邮件写信', 'System Mail')}</span>
                      </a>
                    </div>
                  </div>
                ) : (
                  onOpenFeedbackCompose && (
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenFeedbackCompose('[Bug] ')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
                      >
                        <Bug className="w-3.5 h-3.5" />
                        <span>{tr('报个 Bug', 'Report Bug')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onOpenFeedbackCompose(tr('[建议] ', '[Idea] '))
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors cursor-pointer"
                      >
                        <Lightbulb className="w-3.5 h-3.5" />
                        <span>{tr('提个建议', 'Suggestion')}</span>
                      </button>
                    </div>
                  )
                )}
              </div>
            ) : (
              <>
                <Inbox className="w-9 h-9 text-slate-300 dark:text-white/[0.18] mb-2 stroke-[1.5]" />
                <p className="text-xs">{tr('暂无匹配的邮件', 'No matching messages')}</p>
              </>
            )}
          </div>
        ) : (
          <>
            {messages.map((msg) => {
              const selected = selectedMessageId === msg.id;
              const isOutbound = msg.direction === 'outbound';
              const isPeerFeedbackBot = isOutbound
                ? isOfficialFeedbackEmail(msg.to_address)
                : isOfficialFeedbackEmail(msg.from_address);
              const sender = isOutbound
                ? `${tr('发至: ', 'To: ')}${
                    isPeerFeedbackBot
                      ? getOfficialFeedbackBotName(tr)
                      : msg.to_address || tr('未知收件人', 'Unknown')
                  }`
                : isPeerFeedbackBot
                ? getOfficialFeedbackBotName(tr)
                : msg.from_name ||
                  msg.from_address ||
                  tr('未知发件人', 'Unknown Sender');
              const avatarAddress = isOutbound ? msg.to_address : msg.from_address;
              const avatarName = isPeerFeedbackBot
                ? 'MailLite'
                : isOutbound
                ? msg.to_address
                : msg.from_name;
              const isCopied = copiedId === msg.id;
              const shortAcc = resolveAccountCompactLabel(
                {
                  accountId: msg.account_id,
                  accountEmail: msg.account_email,
                  accountName: msg.account_name,
                },
                accounts
              );

              const highlighted = highlightedMessageId === msg.id;

              return (
                <div
                  key={msg.id}
                  id={`classic-msg-${msg.id}`}
                  data-msg-card-id={msg.id}
                  data-classic-selected={selected ? '1' : '0'}
                  data-classic-highlighted={highlighted ? '1' : '0'}
                  onMouseEnter={() => onPrefetchMessage?.(msg)}
                  onPointerDown={() => onPrefetchMessage?.(msg)}
                  onClick={() => onSelectMessage(msg)}
                  className={`classic-mail-row group px-2.5 py-2.5 rounded-[12px] border ${
                    highlighted
                      ? 'transition-all duration-300'
                      : 'transition-all duration-100'
                  } cursor-pointer relative flex items-start gap-2.5 ${
                    highlighted
                      ? 'bg-white border-black/[0.16] ring-2 ring-[#DC6850]/35 shadow-sm dark:bg-[#27272C] dark:border-white/[0.18] dark:ring-[#E37A63]/35'
                      : selected
                      ? 'bg-white border-black/[0.075] shadow-[0_1px_3px_rgba(24,24,27,0.055),0_4px_12px_rgba(24,24,27,0.025)] dark:bg-[#242428] dark:border-white/[0.09] dark:shadow-[0_2px_8px_rgba(0,0,0,0.34)]'
                      : 'border-transparent hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <SenderAvatar
                    address={avatarAddress}
                    name={avatarName}
                    sizeClass="w-8.5 h-8.5 mt-0.5"
                    roundedClass="rounded-full"
                  />

                  <div className="min-w-0 flex-1">
                    {/* 第一行：克制暖珊瑚未读点 + 发件人 + 轻量化邮局色点标签 + 时间 */}
                    <div className="flex items-center justify-between gap-2 mb-0.5 md:group-hover:pr-32">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {!msg.is_read && (
                          <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#DC6850] dark:bg-[#E37A63]" />
                        )}
                        <span
                          data-privacy="identity"
                          className={`text-[13px] truncate ${
                            !msg.is_read
                              ? 'font-semibold text-[#18181B] dark:text-[#F4F3EF]'
                              : 'font-medium text-[#57554F] dark:text-[#A4A39D]'
                          }`}
                        >
                          {sender}
                        </span>
                        {isPeerFeedbackBot && (
                          <span className="shrink-0 px-1 py-[0.5px] rounded-[4px] bg-black/[0.06] text-[#484641] dark:bg-white/[0.1] dark:text-[#D4D2CC] text-[9px] font-bold tracking-wider uppercase">
                            BOT
                          </span>
                        )}

                        {shortAcc && !activeAccount && (
                          <span
                            title={msg.account_email || shortAcc}
                            className="inline-flex items-center gap-1 text-[10.5px] text-[#8E8B84] dark:text-[#7E7C76] shrink-0 max-w-[140px] min-w-0 overflow-hidden"
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 opacity-80 ${getProviderDotColor(
                                msg.account_provider
                              )}`}
                            />
                            <CompactAccountLabelText label={shortAcc} />
                          </span>
                        )}

                        {!isOutbound &&
                          msg.mailbox &&
                          msg.mailbox.toUpperCase() !== 'INBOX' && (
                            <span
                              title={msg.mailbox}
                              className="px-1.5 py-[0.5px] rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-medium shrink-0"
                            >
                              {tr('垃圾箱', 'Spam')}
                            </span>
                          )}
                      </div>

                      <span className="classic-mail-row-time text-[11px] text-slate-400 dark:text-tg-subtle shrink-0 tabular-nums">
                        {formatLocalizedRelativeTime(msg.received_at, isEn)}
                      </span>
                    </div>

                    {/* 第二行：邮件主题 + 验证码芯片或附件/星标指示 */}
                    <div className="flex items-center justify-between gap-2">
                      <div
                        data-privacy="content"
                        className={`text-xs truncate ${
                          !msg.is_read
                            ? 'font-medium text-slate-800 dark:text-[#e5e5ea]'
                            : 'text-slate-500 dark:text-tg-muted'
                        }`}
                      >
                        {msg.subject || tr('（无主题）', '(No subject)')}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {msg.otp_code ? (
                          <button
                            type="button"
                            onClick={(e) => handleCopyOTP(e, msg)}
                            title={tr('点击一键复制验证码', 'Click to copy OTP code')}
                            className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-[1px] rounded-[5px] text-[10.8px] font-mono font-semibold border transition-all cursor-pointer ${
                              isCopied
                                ? 'bg-[#1C1B19] text-white border-[#1C1B19] dark:bg-[#ECEAE3] dark:text-[#141416] dark:border-[#ECEAE3]'
                                : 'bg-[#F2EDE1] text-[#35332E] border-[#E4DCCB] hover:bg-[#EAE3D2] dark:bg-[#292620] dark:text-[#E5DEC9] dark:border-[#3A352A] dark:hover:bg-[#332F27]'
                            }`}
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-2.5 h-2.5" />
                                <span>{tr('已复制', 'Copied')}</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-2.5 h-2.5" />
                                <span data-privacy="otp">{msg.otp_code}</span>
                              </>
                            )}
                          </button>
                        ) : (
                          <>
                            {msg.has_attachments && (
                              <Paperclip className="w-3.5 h-3.5 text-slate-400 dark:text-tg-subtle" />
                            )}
                            {msg.is_starred && (
                              <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* 第三行：单行摘要 */}
                    {msg.snippet && (
                      <p
                        data-privacy="content"
                        className="mt-0.5 text-[11.2px] text-slate-400 dark:text-tg-subtle line-clamp-1"
                      >
                        {msg.snippet}
                      </p>
                    )}
                  </div>

                  {/* 桌面端行悬停原地快捷操作组 */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="classic-mail-row-actions hidden md:flex items-center gap-0.5 absolute right-2 top-1.5 bg-white dark:bg-tg-elevated border border-slate-200/95 dark:border-white/[0.12] rounded-[7px] px-1 py-0.5 shadow-xs z-10"
                  >
                    {msg.otp_code && (
                      <button
                        type="button"
                        onClick={(e) => handleCopyOTP(e, msg)}
                        title={tr('一键复制验证码', 'Copy OTP code')}
                        className="px-1.5 py-0.5 rounded-[5px] bg-[#F2EDE1] hover:bg-[#EAE3D2] text-[#35332E] dark:bg-[#292620] dark:hover:bg-[#332F27] dark:text-[#E5DEC9] text-[10.5px] font-mono font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        {isCopied ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span data-privacy="otp">{msg.otp_code}</span>
                      </button>
                    )}

                    {onToggleRead && (
                      <button
                        type="button"
                        onClick={() => onToggleRead(msg)}
                        title={
                          msg.is_read
                            ? tr('标为未读 (U)', 'Mark Unread (U)')
                            : tr('标为已读 (U)', 'Mark Read (U)')
                        }
                        className="p-1 rounded-[5px] text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                      >
                        {msg.is_read ? (
                          <Mail className="w-3.5 h-3.5" />
                        ) : (
                          <MailOpen className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onToggleStar(msg)}
                      title={
                        msg.is_starred
                          ? tr('取消星标 (S)', 'Unstar (S)')
                          : tr('加星标 (S)', 'Star (S)')
                      }
                      className="p-1 rounded-[5px] text-slate-500 hover:text-amber-500 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-amber-400 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                    >
                      <Star
                        className={`w-3.5 h-3.5 ${
                          msg.is_starred ? 'fill-amber-400 text-amber-400' : ''
                        }`}
                      />
                    </button>

                    {onDeleteMessage && (
                      <button
                        type="button"
                        onClick={() => onDeleteMessage(msg)}
                        title={tr('删除 (#)', 'Delete (#)')}
                        className="p-1 rounded-[5px] text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:text-tg-muted dark:hover:text-rose-400 dark:hover:bg-rose-500/15 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {canLoadMore && (
              <div ref={loadMoreSentinelRef} className="p-3 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => onLoadMore(true)}
                  className={`inline-flex items-center justify-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium transition-colors tabular-nums ${
                    loadingMore
                      ? 'text-slate-400 dark:text-tg-subtle cursor-default'
                      : loadMoreFailed
                      ? 'text-amber-600 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-500/12 cursor-pointer'
                      : IS_LITE_EDITION
                      ? 'text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/12 cursor-pointer'
                      : 'text-tg-accent-ink hover:bg-tg-accent/10 dark:text-tg-accent-soft dark:hover:bg-white/[0.07] cursor-pointer'
                  }`}
                >
                  {loadingMore && (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span>
                    {loadingMore
                      ? tr(
                          `正在加载更多... (${messages.length} / ${total})`,
                          `Loading more... (${messages.length} / ${total})`
                        )
                      : loadMoreFailed
                      ? tr(
                          `加载失败，点击重试 (${messages.length} / ${total})`,
                          `Load failed, tap to retry (${messages.length} / ${total})`
                        )
                      : tr(
                          `加载更多 (${messages.length} / ${total})`,
                          `Load more (${messages.length} / ${total})`
                        )}
                  </span>
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
});
