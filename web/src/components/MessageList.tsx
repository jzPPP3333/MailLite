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
  KeyRound,
  MailCheck,
  PanelLeftOpen,
  Send,
  Sun,
  Moon,
  Menu,
} from 'lucide-react';
import { copyText, type Account, type MessageSummary } from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { LangSwitchButton, useI18n } from '../i18n';
import type { ResolvedTheme, ThemeMode } from '../theme';
import { formatLocalizedRelativeTime } from '../utils/time';

type MailFilter = 'all' | 'unread' | 'otp' | 'starred';

interface MessageListProps {
  messages: MessageSummary[];
  total: number;
  loading: boolean;
  syncingAll: boolean;
  syncingSingleAccount?: boolean;
  activeAccount?: Account | null;
  selectedFilter: MailFilter;
  selectedMessageId: number | null;
  searchQuery: string;
  title: string;
  sidebarCollapsed: boolean;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onToggleTheme: () => void;
  onSwitchTelegram?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  onExpandSidebar: () => void;
  onOpenMobileMenu: () => void;
  onOpenPalette?: () => void;
  onSearchChange: (q: string) => void;
  onSelectFilter: (filter: MailFilter, accountId?: number) => void;
  onSelectMessage: (msg: MessageSummary) => void;
  onToggleStar: (msg: MessageSummary) => void;
  onMarkAllRead: () => void;
  onSyncAll: () => void;
  onSyncAccount?: (accountId: number) => void;
  onLoadMore: () => void;
}

export const MessageList: React.FC<MessageListProps> = ({
  messages,
  total,
  loading,
  syncingAll,
  syncingSingleAccount = false,
  activeAccount = null,
  selectedFilter,
  selectedMessageId,
  searchQuery,
  title,
  sidebarCollapsed,
  themeMode,
  resolvedTheme,
  onToggleTheme,
  onSwitchTelegram,
  onExpandSidebar,
  onOpenMobileMenu,
  onOpenPalette,
  onSearchChange,
  onSelectFilter,
  onSelectMessage,
  onToggleStar,
  onMarkAllRead,
  onSyncAll,
  onSyncAccount,
  onLoadMore,
}) => {
  const { isEn, tr } = useI18n();
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
  }, [activeAccount?.id, selectedFilter]);

  const freshUnreadOTP = React.useMemo(() => {
    // 仅检查时间轴上最新的一封验证码邮件；若最新验证码已读，绝不回退展示更早未读的旧验证码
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

  return (
    <section className="w-full md:w-96 shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col h-full safe-area-top">
      {/* 顶部标题与全局动作栏 */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-100 dark:border-slate-800/80">
        <div className="flex items-center gap-2 min-w-0">
          {/* 手机端菜单按钮 */}
          <button
            onClick={onOpenMobileMenu}
            title={tr('打开邮箱导航', 'Open mailbox menu')}
            aria-label={tr('打开邮箱导航', 'Open mailbox menu')}
            className="md:hidden p-1.5 -ml-1 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Menu className="w-4 h-4" />
          </button>

          {/* 桌面端侧栏收起时的展开按钮 */}
          {sidebarCollapsed && (
            <button
              onClick={onExpandSidebar}
              title={tr('展开左侧邮箱栏', 'Expand sidebar')}
              aria-label={tr('展开左侧邮箱栏', 'Expand sidebar')}
              className="hidden md:inline-flex p-1.5 -ml-1 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          )}

          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            {title}
          </h2>
          <span className="text-xs text-slate-400 dark:text-slate-500 shrink-0">
            ({total})
          </span>
        </div>

        <div className="flex items-center gap-1">
          {onSwitchTelegram && (
            <a
              href="/tg"
              onClick={onSwitchTelegram}
              title={tr('切换 Telegram 对话看信 (/tg)', 'Switch to Telegram Chat View (/tg)')}
              className={`${
                sidebarCollapsed ? 'inline-flex' : 'md:hidden inline-flex'
              } p-1.5 rounded-lg text-tg-accent-ink hover:bg-sky-50 dark:text-tg-accent-soft dark:hover:bg-slate-800 transition-colors`}
            >
              <Send className="w-4 h-4" />
            </a>
          )}

          {/* 当左侧栏在桌面端收起或处于移动端时，在列表顶栏保留语言与日/夜切换入口 */}
          <span className={sidebarCollapsed ? 'inline-flex' : 'md:hidden inline-flex'}>
            <LangSwitchButton
              compact
              className="text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800"
            />
          </span>

          <button
            onClick={onToggleTheme}
            title={themeTooltip}
            className={`${
              sidebarCollapsed ? 'inline-flex' : 'md:hidden inline-flex'
            } p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer`}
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
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-40 disabled:pointer-events-none dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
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
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${
                syncingAll ||
                (activeAccount &&
                  (syncingSingleAccount || activeAccount.status === 'syncing'))
                  ? IS_LITE_EDITION
                    ? 'animate-spin text-emerald-600 dark:text-emerald-400'
                    : 'animate-spin text-blue-600 dark:text-blue-400'
                  : ''
              }`}
            />
          </button>
        </div>
      </div>

      {/* 单邮箱分段切换栏 + 搜索输入框 */}
      <div className="p-3 border-b border-slate-100 dark:border-slate-800/80 space-y-2">
        {activeAccount && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <div
                role="tablist"
                aria-label={tr('单邮箱全部与未读切换', 'Mailbox all and unread filter')}
                className="flex-1 grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-slate-100/95 dark:bg-slate-800/90 border border-slate-200/60 dark:border-slate-700/50"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedFilter === 'all'}
                  onClick={() => onSelectFilter('all', activeAccount.id)}
                  className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs transition-all cursor-pointer ${
                    selectedFilter === 'all'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-semibold shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200 font-medium'
                  }`}
                >
                  <span className="truncate">{tr('全部邮件', 'All Mail')}</span>
                  <span
                    className={`text-[11px] px-1.5 py-0.5 leading-none rounded-full tabular-nums shrink-0 ${
                      selectedFilter === 'all'
                        ? 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {activeAccount.total_count}
                  </span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedFilter === 'unread'}
                  onClick={() => onSelectFilter('unread', activeAccount.id)}
                  className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs transition-all cursor-pointer ${
                    selectedFilter === 'unread'
                      ? IS_LITE_EDITION
                        ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 font-semibold shadow-2xs'
                        : 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 font-semibold shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200 font-medium'
                  }`}
                >
                  {activeAccount.unread_count > 0 && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        IS_LITE_EDITION
                          ? 'bg-emerald-500 dark:bg-emerald-400'
                          : 'bg-blue-600 dark:bg-blue-400'
                      }`}
                    />
                  )}
                  <span className="truncate">{tr('未读邮件', 'Unread')}</span>
                  <span
                    className={`text-[11px] px-1.5 py-0.5 leading-none rounded-full tabular-nums shrink-0 ${
                      selectedFilter === 'unread'
                        ? IS_LITE_EDITION
                          ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/25 dark:text-emerald-300'
                          : 'bg-blue-500/15 text-blue-700 dark:bg-blue-500/25 dark:text-blue-300'
                        : activeAccount.unread_count > 0
                        ? IS_LITE_EDITION
                          ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                          : 'bg-blue-500/15 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {activeAccount.unread_count}
                  </span>
                </button>
              </div>

              {/* 侧栏收起或移动端时，提供一键退回全局「全部收件」的轻量出口 */}
              <button
                type="button"
                onClick={() => onSelectFilter('all', 0)}
                title={tr('退出单邮箱筛选，返回全部收件', 'Exit single mailbox, back to All Mail')}
                aria-label={tr('返回全部收件', 'Back to All Mail')}
                className={`${
                  sidebarCollapsed ? 'inline-flex' : 'md:hidden inline-flex'
                } items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-100/90 hover:bg-slate-200/80 dark:bg-slate-800/90 dark:hover:bg-slate-700/80 text-[11px] font-medium text-slate-600 dark:text-slate-300 shrink-0 transition-colors cursor-pointer`}
              >
                <X className="w-3.5 h-3.5" />
                <span>{tr('全部邮箱', 'All')}</span>
              </button>
            </div>

            {(selectedFilter === 'otp' || selectedFilter === 'starred') && (
              <div className="flex items-center justify-between px-2.5 py-1 rounded-md bg-slate-100/80 dark:bg-slate-800/70 text-[11px] text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  {selectedFilter === 'otp' ? (
                    <KeyRound className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <Star className="w-3 h-3 text-amber-500 shrink-0" />
                  )}
                  <span className="truncate">
                    {selectedFilter === 'otp'
                      ? tr('当前仅展示此邮箱验证码邮件', 'Showing OTP emails in this mailbox')
                      : tr('当前仅展示此邮箱星标邮件', 'Showing starred emails in this mailbox')}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => onSelectFilter('all', activeAccount.id)}
                  className={`font-medium hover:underline shrink-0 ml-2 cursor-pointer ${
                    IS_LITE_EDITION
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-blue-600 dark:text-blue-400'
                  }`}
                >
                  {tr('显示全部', 'Show all')}
                </button>
              </div>
            )}
          </div>
        )}
        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={tr(
              '搜索主题、发件人，或按 ⌘K 聚光灯...',
              'Search subject, sender, or press ⌘K...'
            )}
            className="w-full pl-9 pr-12 py-1.5 text-xs bg-slate-100/80 dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-transparent focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 rounded-lg outline-none transition-all"
          />
          {searchQuery ? (
            <button
              onClick={() => onSearchChange('')}
              title={tr('清空搜索', 'Clear search')}
              aria-label={tr('清空搜索', 'Clear search')}
              className="absolute right-2.5 text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300 cursor-pointer"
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
                className="absolute right-2 px-1.5 py-0.5 rounded-md bg-white/90 hover:bg-white dark:bg-slate-900/90 dark:hover:bg-slate-900 border border-slate-200/80 dark:border-slate-700/80 text-[10px] font-mono text-slate-500 dark:text-slate-400 shadow-2xs cursor-pointer transition-colors"
              >
                ⌘K
              </button>
            )
          )}
        </div>

        {freshUnreadOTP && (
          <div
            onClick={() => onSelectMessage(freshUnreadOTP)}
            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-800/60 cursor-pointer"
          >
            <div className="min-w-0 flex items-center gap-1.5 text-xs">
              <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-semibold shrink-0">
                {tr('新验证码', 'New OTP')}
              </span>
              <span className="font-mono font-bold text-emerald-900 dark:text-emerald-200 tracking-wider">
                {freshUnreadOTP.otp_code}
              </span>
              <span className="text-[11px] text-emerald-700/80 dark:text-emerald-300/75 truncate">
                · {freshUnreadOTP.from_name || freshUnreadOTP.from_address}
              </span>
            </div>
            <button
              type="button"
              onClick={(e) => handleCopyOTP(e, freshUnreadOTP)}
              className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer"
            >
              {copiedId === freshUnreadOTP.id ? (
                <>
                  <Check className="w-3 h-3" />
                  <span>{tr('已复制', 'Copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>{tr('一键复制', 'Copy Code')}</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* 邮件卡片流 */}
      <div
        ref={listScrollRef}
        className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70 safe-area-bottom"
      >
        {loading && messages.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400 dark:text-slate-500">
            {tr('正在加载邮件列表...', 'Loading messages...')}
          </div>
        ) : messages.length === 0 ? (
          <div className="p-10 text-center flex flex-col items-center justify-center text-slate-400 dark:text-slate-500">
            {selectedFilter === 'unread' && !searchQuery.trim() ? (
              <>
                <MailCheck className="w-9 h-9 text-slate-300 dark:text-slate-700 mb-2 stroke-[1.5]" />
                <p className="text-xs">
                  {activeAccount
                    ? tr('此邮箱当前没有未读邮件', 'No unread emails in this mailbox')
                    : tr('当前没有未读邮件', 'No unread messages')}
                </p>
                {activeAccount && activeAccount.total_count > 0 && (
                  <button
                    type="button"
                    onClick={() => onSelectFilter('all', activeAccount.id)}
                    className={`mt-3 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      IS_LITE_EDITION
                        ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25'
                        : 'bg-blue-50 text-blue-600 hover:bg-blue-100 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25'
                    }`}
                  >
                    {tr(
                      `查看全部 ${activeAccount.total_count} 封邮件`,
                      `View all ${activeAccount.total_count} emails`
                    )}
                  </button>
                )}
              </>
            ) : (
              <>
                <Inbox className="w-9 h-9 text-slate-300 dark:text-slate-700 mb-2 stroke-[1.5]" />
                <p className="text-xs">{tr('暂无匹配的邮件', 'No matching messages')}</p>
              </>
            )}
          </div>
        ) : (
          <>
            {messages.map((msg) => {
              const selected = selectedMessageId === msg.id;
              const sender =
                msg.from_name || msg.from_address || tr('未知发件人', 'Unknown Sender');
              const isCopied = copiedId === msg.id;

              return (
                <div
                  key={msg.id}
                  onClick={() => onSelectMessage(msg)}
                  className={`px-4 py-3 transition-colors cursor-pointer relative ${
                    selected
                      ? IS_LITE_EDITION
                        ? 'bg-emerald-50/90 dark:bg-emerald-950/35 ring-1 ring-inset ring-emerald-500/25'
                        : 'bg-blue-50/90 dark:bg-blue-950/45 ring-1 ring-inset ring-blue-500/25'
                      : !msg.is_read
                      ? 'bg-white hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-800/60'
                      : 'bg-slate-50/35 hover:bg-slate-50 dark:bg-slate-900/40 dark:hover:bg-slate-800/50'
                  }`}
                >

                  {/* 第一行：所属收件小号标签 + 时间 */}
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-1 min-w-0">
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-medium max-w-[205px] truncate">
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            msg.account_provider === 'gmail'
                              ? 'bg-rose-500'
                              : msg.account_provider === 'qq'
                              ? 'bg-sky-500'
                              : 'bg-amber-500'
                          }`}
                        />
                        <span className="truncate">
                          {msg.account_name || msg.account_email}
                        </span>
                      </span>
                      {msg.mailbox && msg.mailbox.toUpperCase() !== 'INBOX' && (
                        <span
                          title={tr(
                            `来自垃圾邮件箱巡检 (${msg.mailbox})`,
                            `Rescued from Spam/Junk (${msg.mailbox})`
                          )}
                          className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-medium shrink-0"
                        >
                          {tr('垃圾箱', 'Spam')}
                        </span>
                      )}
                    </div>

                    <span className="text-[11px] text-slate-400 dark:text-slate-500 shrink-0">
                      {formatLocalizedRelativeTime(msg.received_at, isEn)}
                    </span>
                  </div>

                  {/* 第二行：未读蓝点 + 发件人 + 星标/附件 */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {!msg.is_read && (
                        <span className="w-2 h-2 rounded-full bg-blue-600 dark:bg-blue-500 shrink-0" />
                      )}
                      <span
                        className={`text-xs truncate ${
                          !msg.is_read
                            ? 'font-semibold text-slate-900 dark:text-slate-100'
                            : 'font-medium text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {sender}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {msg.has_attachments && (
                        <Paperclip className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleStar(msg);
                        }}
                        title={
                          msg.is_starred
                            ? tr('取消星标', 'Unstar')
                            : tr('加星标', 'Star')
                        }
                        className="text-slate-300 dark:text-slate-600 hover:text-amber-400 transition-colors cursor-pointer"
                      >
                        <Star
                          className={`w-3.5 h-3.5 ${
                            msg.is_starred ? 'fill-amber-400 text-amber-400' : ''
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {/* 第三行：邮件主题 + 一键复制验证码胶囊 */}
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <div
                      className={`text-xs truncate ${
                        !msg.is_read
                          ? 'font-medium text-slate-800 dark:text-slate-200'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {msg.subject || tr('（无主题）', '(No subject)')}
                    </div>

                    {msg.otp_code && (
                      <button
                        onClick={(e) => handleCopyOTP(e, msg)}
                        title={tr('点击一键复制验证码', 'Click to copy OTP code')}
                        className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border transition-all cursor-pointer ${
                          isCopied
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30 dark:hover:bg-emerald-500/25'
                        }`}
                      >
                        {isCopied ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>{tr('已复制', 'Copied')}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>{msg.otp_code}</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {/* 第四行：纯文本摘要 */}
                  {msg.snippet && (
                    <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500 line-clamp-1">
                      {msg.snippet}
                    </p>
                  )}
                </div>
              );
            })}

            {messages.length < total && (
              <div className="p-3 text-center">
                <button
                  onClick={onLoadMore}
                  className="px-4 py-1.5 rounded-lg text-xs font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-500/10 transition-colors cursor-pointer"
                >
                  {tr(
                    `加载更多 (${messages.length} / ${total})`,
                    `Load more (${messages.length} / ${total})`
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
};
