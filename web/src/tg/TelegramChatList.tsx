import React, { useEffect, useState } from 'react';
import {
  Send,
  Search,
  X,
  RefreshCw,
  Plus,
  Settings,
  Sun,
  Moon,
  LayoutPanelLeft,
  Pin,
  PinOff,
  BellOff,
  Bell,
  Archive,
  ArchiveRestore,
  CheckCheck,
  KeyRound,
  Paperclip,
  Star,
  AlertCircle,
  SlidersHorizontal,
  Users,
  Radio,
  SquarePen,
  ArrowLeft,
  Link2,
  MoreVertical,
  Copy,
  Check,
  Inbox,
  Mail,
  Download,
} from 'lucide-react';
import {
  copyText,
  type Account,
  type ArchivedSummary,
  type ChannelThread,
  type OTPBotSummary,
  type OverviewCounts,
  type SenderThread,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { LangSwitchButton, useI18n } from '../i18n';
import type { ResolvedTheme, ThemeMode } from '../theme';
import {
  cleanPreviewText,
  formatTGChatListTime,
  getAvatarGradient,
  getAvatarInitials,
} from './tgUtils';

export type TGViewMode = 'sender' | 'channel';
export type TGFolderFilter = 'all' | 'unread' | 'otp' | 'starred';

export type ActiveChatTarget =
  | { kind: 'otp_bot' }
  | { kind: 'sender'; senderKey: string; senderName: string; senderAddress: string }
  | { kind: 'channel'; accountId: number };

interface ContextMenuState {
  x: number;
  y: number;
  thread: SenderThread;
}

interface TelegramChatListProps {
  viewMode: TGViewMode;
  folder: TGFolderFilter;
  viewingArchived: boolean;
  archived: ArchivedSummary;
  accountScopeId: number;
  accounts: Account[];
  counts: OverviewCounts;
  senders: SenderThread[];
  channels: ChannelThread[];
  otpBot: OTPBotSummary;
  activeChat: ActiveChatTarget | null;
  searchQuery: string;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  loading: boolean;
  syncingAll: boolean;
  sseConnected: boolean;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onChangeViewMode: (mode: TGViewMode) => void;
  onChangeFolder: (folder: TGFolderFilter) => void;
  onToggleArchivedView: (open: boolean) => void;
  onChangeAccountScope: (accountId: number) => void;
  onSearchChange: (q: string) => void;
  onSearchEnterFirst: () => void;
  onSelectChat: (chat: ActiveChatTarget) => void;
  onPrefAction: (
    senderKey: string,
    action: 'pin' | 'unpin' | 'mute' | 'unmute' | 'archive' | 'unarchive'
  ) => void;
  onMarkSenderRead: (senderKey: string) => void;
  onOpenCompose: () => void;
  onSyncAll: () => void;
  onSyncAccount: (id: number) => void;
  onFullSyncAccount?: (id: number) => void;
  onOpenAddAccount: () => void;
  onEditAccount: (acc: Account) => void;
  onOpenSettings: () => void;
  onToggleTheme: () => void;
  onSwitchClassic: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}

export const TelegramChatList: React.FC<TelegramChatListProps> = ({
  viewMode,
  folder,
  viewingArchived,
  archived,
  accountScopeId,
  accounts,
  counts,
  senders,
  channels,
  otpBot,
  activeChat,
  searchQuery,
  searchInputRef,
  loading,
  syncingAll,
  sseConnected,
  themeMode,
  resolvedTheme,
  onChangeViewMode,
  onChangeFolder,
  onToggleArchivedView,
  onChangeAccountScope,
  onSearchChange,
  onSearchEnterFirst,
  onSelectChat,
  onPrefAction,
  onMarkSenderRead,
  onOpenCompose,
  onSyncAll,
  onSyncAccount,
  onFullSyncAccount,
  onOpenAddAccount,
  onEditAccount,
  onOpenSettings,
  onToggleTheme,
  onSwitchClassic,
}) => {
  const { tr } = useI18n();
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [copiedBotOTP, setCopiedBotOTP] = useState(false);

  const handleQuickCopyBotOTP = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!otpBot.last_otp_code) return;
    await copyText(otpBot.last_otp_code);
    setCopiedBotOTP(true);
    setTimeout(() => setCopiedBotOTP(false), 1800);
  };

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [ctxMenu]);

  const openContextMenu = (
    e: React.MouseEvent,
    thread: SenderThread
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(e.clientX, window.innerWidth - 200);
    const y = Math.min(e.clientY, window.innerHeight - 210);
    setCtxMenu({ x, y, thread });
  };

  const sysFollowHint =
    themeMode === 'system' ? tr('（跟随系统）', ' (System)') : '';
  const themeTooltip =
    resolvedTheme === 'dark'
      ? tr(
          `当前：Telegram 夜间模式${sysFollowHint} · 点击切换日间`,
          `Current: Telegram Dark${sysFollowHint} · Click for Light`
        )
      : tr(
          `当前：Telegram 日间模式${sysFollowHint} · 点击切换夜间`,
          `Current: Telegram Light${sysFollowHint} · Click for Dark`
        );

  const folders: Array<{
    key: TGFolderFilter;
    label: string;
    badge: number;
    icon: React.ReactNode;
  }> = [
    {
      key: 'all',
      label: tr('全部', 'All'),
      badge: counts.unread,
      icon: <Inbox className="w-3.5 h-3.5" />,
    },
    {
      key: 'unread',
      label: tr('未读', 'Unread'),
      badge: counts.unread,
      icon: <Mail className="w-3.5 h-3.5" />,
    },
    {
      key: 'otp',
      label: tr('验证码', 'OTP'),
      badge: counts.otp,
      icon: <KeyRound className="w-3.5 h-3.5" />,
    },
    {
      key: 'starred',
      label: tr('星标', 'Starred'),
      badge: counts.starred,
      icon: <Star className="w-3.5 h-3.5" />,
    },
  ];

  const showPinnedOTPBot =
    !viewingArchived &&
    !searchQuery.trim() &&
    (folder === 'all' || folder === 'otp') &&
    otpBot.total_count > 0;

  const showArchiveBanner =
    viewMode === 'sender' &&
    !viewingArchived &&
    !searchQuery.trim() &&
    folder === 'all' &&
    archived.thread_count > 0;

  const isOTPBotSelected = activeChat?.kind === 'otp_bot';
  const fullSyncingAcc = accounts.find((a) => a.syncing_full);

  return (
    <aside className="w-full md:w-[360px] lg:w-[395px] shrink-0 h-full bg-white dark:bg-[#17212b] border-r border-slate-200 dark:border-[#0e1621] flex flex-col select-none relative safe-area-top">
      {/* 顶栏：品牌标识 / 归档夹返回 + 全局快捷工具 */}
      <div className="h-14 px-3.5 flex items-center justify-between gap-2 shrink-0">
        {viewingArchived ? (
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => onToggleArchivedView(false)}
              title={tr('返回会话列表', 'Back to chats')}
              className="p-1.5 -ml-1 rounded-full text-slate-600 dark:text-[#8fa2b7] hover:bg-slate-100 dark:hover:bg-[#232e3c] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {tr('归档会话夹', 'Archived Chats')}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-[#7f91a4]">
                {tr(
                  `共 ${archived.thread_count} 个已折叠发件人`,
                  `${archived.thread_count} archived ${
                    archived.thread_count === 1 ? 'sender' : 'senders'
                  }`
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#37aee2] to-[#1e96c8] flex items-center justify-center text-white shadow-xs shrink-0">
              <Send className="w-4 h-4 -ml-0.5 translate-y-[0.5px]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  TeleMail
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-[#7f91a4]">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    sseConnected ? 'bg-emerald-500' : 'bg-amber-400 animate-pulse'
                  }`}
                />
                <span className="truncate">
                  {!sseConnected
                    ? tr('重连中...', 'Reconnecting...')
                    : fullSyncingAcc
                    ? tr(
                        `全量回填 ${fullSyncingAcc.sync_synced || 0}/${
                          fullSyncingAcc.sync_total || '?'
                        }`,
                        `Backfill ${fullSyncingAcc.sync_synced || 0}/${
                          fullSyncingAcc.sync_total || '?'
                        }`
                      )
                    : tr(
                        `${accounts.length} 邮箱在线`,
                        `${accounts.length} online`
                      )}
                </span>
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center gap-0.5 shrink-0">
          <a
            href="/"
            onClick={onSwitchClassic}
            title={tr(
              '切换到传统三栏邮箱视图',
              'Switch to classic 3-pane mail view'
            )}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c] transition-colors"
          >
            <LayoutPanelLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{tr('三栏', 'Classic')}</span>
          </a>

          {!IS_LITE_EDITION && (
            <button
              onClick={onOpenCompose}
              title={tr('通过 SMTP 发起新邮件对话', 'New email message (SMTP)')}
              className="p-1.5 rounded-lg text-[#2481cc] hover:bg-sky-50 dark:text-[#6ab2f2] dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
            >
              <SquarePen className="w-4 h-4" />
            </button>
          )}

          <LangSwitchButton
            compact
            className="text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c]"
          />

          <button
            onClick={onToggleTheme}
            title={themeTooltip}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          <button
            onClick={onSyncAll}
            title={tr('立即同步全部邮箱', 'Sync all mailboxes now')}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${
                syncingAll ? 'animate-spin text-[#3390ec]' : ''
              }`}
            />
          </button>

          <button
            onClick={onOpenAddAccount}
            title={tr('添加或批量导入邮箱账号', 'Add or batch-import mailboxes')}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>

          <button
            onClick={onOpenSettings}
            title={
              IS_LITE_EDITION
                ? tr(
                    '外观主题、代理分流与手机扫码设置',
                    'Appearance, proxy routing & mobile pairing settings'
                  )
                : tr(
                    '代理分流、TG Bot、API Token 与通知设置',
                    'Proxy routing, TG Bot, API Token & notification settings'
                  )
            }
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Telegram 圆角胶囊搜索框（支持 Cmd/Ctrl+K 一键唤醒） */}
      <div className="px-3 pb-2 shrink-0">
        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-slate-400 dark:text-[#6c7883] absolute left-3.5 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onSearchEnterFirst();
              }
            }}
            placeholder={tr(
              '搜索联系人、主题、验证码或收件号...',
              'Search senders, subjects, OTPs, or mailboxes...'
            )}
            className="w-full pl-9 pr-12 py-2 text-xs rounded-full bg-[#f1f3f5] dark:bg-[#242f3d] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#6c7883] border border-transparent focus:bg-white dark:focus:bg-[#17212b] focus:border-[#3390ec] outline-none transition-all"
          />
          {searchQuery ? (
            <button
              onClick={() => onSearchChange('')}
              title={tr('清空搜索', 'Clear search')}
              className="absolute right-3 text-slate-400 hover:text-slate-600 dark:text-[#6c7883] dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <span className="hidden sm:inline-block absolute right-3 text-[10px] font-mono text-slate-400 dark:text-[#6c7883] pointer-events-none">
              ⌘K
            </span>
          )}
        </div>
      </div>

      {/* 双视图切换栏（归档夹内隐藏频道切换以保持专注） */}
      {!viewingArchived && (
        <div className="px-3 pb-2 space-y-2 shrink-0">
          <div className="grid grid-cols-2 p-0.5 rounded-xl bg-slate-100 dark:bg-[#0e1621] text-xs">
            <button
              onClick={() => onChangeViewMode('sender')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg font-medium transition-all cursor-pointer ${
                viewMode === 'sender'
                  ? 'bg-white dark:bg-[#2b5278] text-[#2481cc] dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-[#7f91a4] hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>{tr('发件人聚合', 'Threads')}</span>
            </button>

            <button
              onClick={() => onChangeViewMode('channel')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg font-medium transition-all cursor-pointer ${
                viewMode === 'channel'
                  ? 'bg-white dark:bg-[#2b5278] text-[#2481cc] dark:text-white shadow-2xs'
                  : 'text-slate-500 dark:text-[#7f91a4] hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              <span>
                {tr('邮箱频道', 'Channels')} ({accounts.length})
              </span>
            </button>
          </div>

          {viewMode === 'sender' && accounts.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              <button
                type="button"
                onClick={() => onChangeAccountScope(0)}
                className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                  accountScopeId === 0
                    ? 'bg-[#3390ec] text-white shadow-2xs'
                    : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#0e1621] dark:hover:bg-[#202b36] text-slate-600 dark:text-[#8fa2b7]'
                }`}
              >
                <span>
                  {tr('全部邮箱', 'All Mailboxes')} ({accounts.length})
                </span>
              </button>

              {accounts.map((acc) => {
                const isScoped = accountScopeId === acc.id;
                const shortLabel =
                  acc.display_name || acc.email.split('@')[0] || acc.email;
                const dotCls =
                  acc.status === 'error'
                    ? 'bg-rose-500'
                    : acc.provider === 'gmail'
                    ? 'bg-rose-500'
                    : acc.provider === 'qq'
                    ? 'bg-sky-500'
                    : acc.status === 'listening'
                    ? 'bg-emerald-500'
                    : 'bg-amber-500';
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() =>
                      onChangeAccountScope(isScoped ? 0 : acc.id)
                    }
                    title={`${acc.email}${
                      acc.status === 'error' && acc.last_error
                        ? tr(
                            ` · 连接异常: ${acc.last_error}`,
                            ` · Connection error: ${acc.last_error}`
                          )
                        : isScoped
                        ? tr(
                            ' · 再次点击恢复全部邮箱聚合',
                            ' · Click again to show all mailboxes'
                          )
                        : tr(
                            ' · 点击仅看此邮箱收到的对话',
                            ' · Click to filter by this mailbox'
                          )
                    }`}
                    className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer max-w-[168px] ${
                      isScoped
                        ? 'bg-[#3390ec] text-white shadow-2xs'
                        : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#0e1621] dark:hover:bg-[#202b36] text-slate-600 dark:text-[#b1c3d5]'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        isScoped ? 'bg-white' : dotCls
                      }`}
                    />
                    <span className="truncate">{shortLabel}</span>
                    {acc.status === 'error' && !isScoped && (
                      <AlertCircle className="w-3 h-3 text-rose-500 shrink-0" />
                    )}
                    {acc.unread_count > 0 && (
                      <span
                        className={`px-1 rounded-full text-[10px] font-semibold leading-3.5 shrink-0 ${
                          isScoped
                            ? 'bg-white/25 text-white'
                            : 'bg-[#3390ec]/15 text-[#2481cc] dark:bg-[#243447] dark:text-[#6ab2f2]'
                        }`}
                      >
                        {acc.unread_count > 99 ? '99+' : acc.unread_count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Telegram Folder Tabs 分组栏 */}
      <div className="px-2 border-b border-slate-200/80 dark:border-[#0e1621] flex items-center gap-1 overflow-x-auto no-scrollbar shrink-0">
        {folders.map((f) => {
          const active = folder === f.key;
          return (
            <button
              key={f.key}
              onClick={() => onChangeFolder(f.key)}
              className={`relative px-3 py-2 text-xs font-medium whitespace-nowrap flex items-center gap-1.5 transition-colors cursor-pointer ${
                active
                  ? 'text-[#3390ec] dark:text-[#6ab2f2]'
                  : 'text-slate-500 dark:text-[#7f91a4] hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {f.icon}
              <span>{f.label}</span>
              {f.badge > 0 && !viewingArchived && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold leading-4 ${
                    active
                      ? 'bg-[#3390ec] text-white'
                      : 'bg-slate-200/90 dark:bg-[#242f3d] text-slate-600 dark:text-[#8fa2b7]'
                  }`}
                >
                  {f.badge > 99 ? '99+' : f.badge}
                </span>
              )}
              {active && (
                <span className="absolute left-2 right-2 bottom-0 h-[2.5px] rounded-t-full bg-[#3390ec] dark:bg-[#6ab2f2]" />
              )}
            </button>
          );
        })}
      </div>

      {/* 会话滚动列表 */}
      <div className="flex-1 overflow-y-auto px-1.5 py-1.5 space-y-0.5 safe-area-bottom">
        {/* 顶部折叠「归档会话夹 (Archived Chats)」入口 */}
        {showArchiveBanner && (
          <div
            onClick={() => onToggleArchivedView(true)}
            className="flex items-center gap-3 px-2.5 py-2 rounded-xl hover:bg-slate-100/90 dark:hover:bg-[#202b36] cursor-pointer transition-colors"
          >
            <div className="w-10 h-10 rounded-full bg-slate-200 dark:bg-[#2b3948] text-slate-600 dark:text-[#9ab1c7] flex items-center justify-center shrink-0">
              <Archive className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-slate-800 dark:text-[#e2eaf2]">
                  {tr('归档聊天 (Archived Chats)', 'Archived Chats')}
                </div>
                <div className="text-[11px] text-slate-400 dark:text-[#7f91a4] truncate">
                  {tr(
                    `已折叠 ${archived.thread_count} 个营销或低频发件人`,
                    `${archived.thread_count} low-priority or promo ${
                      archived.thread_count === 1 ? 'sender' : 'senders'
                    } hidden`
                  )}
                </div>
              </div>
              {archived.unread_count > 0 && (
                <span className="shrink-0 min-w-[20px] h-5 px-1.5 rounded-full bg-slate-300 dark:bg-[#344658] text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center justify-center">
                  {archived.unread_count > 99 ? '99+' : archived.unread_count}
                </span>
              )}
            </div>
          </div>
        )}

        {/* 置顶虚拟会话：验证码速递 Bot */}
        {showPinnedOTPBot && (
          <div
            onClick={() => onSelectChat({ kind: 'otp_bot' })}
            className={`group flex items-center gap-3 px-2.5 py-2.5 rounded-xl cursor-pointer transition-colors ${
              isOTPBotSelected
                ? 'bg-[#3390ec] dark:bg-[#2b5278] text-white'
                : 'hover:bg-slate-100/90 dark:hover:bg-[#202b36]'
            }`}
          >
            <div className="relative w-12 h-12 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-xs shrink-0">
              <KeyRound className="w-5 h-5" />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`text-[13px] font-semibold truncate ${
                      isOTPBotSelected
                        ? 'text-white'
                        : 'text-slate-900 dark:text-[#f5f5f5]'
                    }`}
                  >
                    {tr('验证码速递 Bot', 'OTP Express Bot')}
                  </span>
                  <span
                    className={`text-[10px] px-1.5 py-0.2 rounded font-semibold ${
                      isOTPBotSelected
                        ? 'bg-white/20 text-white'
                        : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    BOT
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <Pin
                    className={`w-3 h-3 rotate-45 ${
                      isOTPBotSelected
                        ? 'text-white/80'
                        : 'text-slate-400 dark:text-[#6c7883]'
                    }`}
                  />
                  <span
                    className={`text-[11px] ${
                      isOTPBotSelected
                        ? 'text-white/90'
                        : 'text-slate-400 dark:text-[#6c7883]'
                    }`}
                  >
                    {formatTGChatListTime(otpBot.last_received_at)}
                  </span>
                </div>
              </div>

              <div className="mt-1 flex items-center justify-between gap-2">
                <div
                  className={`text-xs truncate ${
                    isOTPBotSelected
                      ? 'text-white/90'
                      : 'text-slate-500 dark:text-[#7f91a4]'
                  }`}
                >
                  {otpBot.last_otp_code && (
                    <span
                      className={`font-mono font-bold mr-1.5 ${
                        isOTPBotSelected
                          ? 'text-white'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      [{otpBot.last_otp_code}]
                    </span>
                  )}
                  <span>
                    {otpBot.last_sender_name
                      ? `${otpBot.last_sender_name}: `
                      : ''}
                    {cleanPreviewText(otpBot.last_subject) ||
                      tr(
                        `共收录 ${otpBot.total_count} 条验证码`,
                        `${otpBot.total_count} ${
                          otpBot.total_count === 1 ? 'OTP code' : 'OTP codes'
                        } collected`
                      )}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {otpBot.last_otp_code && (
                    <button
                      type="button"
                      onClick={handleQuickCopyBotOTP}
                      title={tr(
                        '不进会话直接一键复制最新验证码',
                        'Copy latest OTP code directly'
                      )}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
                        copiedBotOTP
                          ? 'bg-emerald-600 text-white'
                          : isOTPBotSelected
                          ? 'bg-white/20 hover:bg-white/30 text-white'
                          : 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {copiedBotOTP ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>{tr('已复制', 'Copied')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>{tr('复制', 'Copy')}</span>
                        </>
                      )}
                    </button>
                  )}

                  {otpBot.unread_count > 0 && (
                    <span
                      className={`shrink-0 min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-semibold flex items-center justify-center ${
                        isOTPBotSelected
                          ? 'bg-white text-[#3390ec] dark:text-[#2b5278]'
                          : 'bg-emerald-500 text-white'
                      }`}
                    >
                      {otpBot.unread_count}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 空状态引导 */}
        {accounts.length === 0 ? (
          <div className="m-3 p-5 rounded-2xl bg-slate-50 dark:bg-[#202b36] border border-slate-200/70 dark:border-[#2b3948] text-center">
            <p className="text-xs text-slate-500 dark:text-[#8fa2b7] leading-relaxed mb-3">
              {IS_LITE_EDITION
                ? tr(
                    '尚未添加任何邮箱账号。添加后即可像刷 Telegram 聊天一样实时收信与接码。',
                    'No mailbox connected yet. Add one to receive emails and OTP codes in a real-time Telegram-style feed.'
                  )
                : tr(
                    '尚未添加任何邮箱账号。添加后即可像刷 Telegram 聊天一样实时收信、接码与回信。',
                    'No mailbox connected yet. Add one to read, grab OTPs, and reply in a real-time Telegram-style chat.'
                  )}
            </p>
            <button
              onClick={onOpenAddAccount}
              className="w-full py-2 px-3 rounded-xl bg-[#3390ec] hover:bg-[#2881d8] text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              {tr('+ 立即添加或批量导入邮箱', '+ Add or Batch-Import Mailboxes')}
            </button>
          </div>
        ) : loading &&
          (viewMode === 'sender' ? senders.length === 0 : channels.length === 0) ? (
          <div className="py-12 text-center text-xs text-slate-400 dark:text-[#6c7883]">
            {tr('正在聚合会话列表...', 'Loading conversations...')}
          </div>
        ) : viewMode === 'sender' ? (
          senders.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400 dark:text-[#6c7883]">
              {viewingArchived
                ? tr('归档夹内暂无会话', 'No archived chats')
                : tr('暂无匹配的联系人对话', 'No matching conversations')}
            </div>
          ) : (
            senders.map((item) => {
              const selected =
                activeChat?.kind === 'sender' &&
                activeChat.senderKey === item.sender_key;
              const grad = getAvatarGradient(item.sender_key);
              const initials = getAvatarInitials(
                item.sender_name,
                item.sender_address
              );

              return (
                <div
                  key={item.sender_key}
                  onContextMenu={(e) => openContextMenu(e, item)}
                  onClick={() =>
                    onSelectChat({
                      kind: 'sender',
                      senderKey: item.sender_key,
                      senderName: item.sender_name,
                      senderAddress: item.sender_address,
                    })
                  }
                  className={`group flex items-center gap-3 px-2.5 py-2.5 rounded-xl cursor-pointer transition-colors ${
                    selected
                      ? 'bg-[#3390ec] dark:bg-[#2b5278] text-white'
                      : 'hover:bg-slate-100/90 dark:hover:bg-[#202b36]'
                  }`}
                >
                  {/* 联系人渐变圆形头像 */}
                  <div
                    className={`w-12 h-12 rounded-full bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-sm shadow-2xs shrink-0`}
                  >
                    {initials}
                  </div>

                  <div className="min-w-0 flex-1">
                    {/* 第一行：发件人名 + 静音/星标图标 + 置顶/时间 + 悬停更多按钮 */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1 min-w-0">
                        <span
                          className={`text-[13.5px] font-semibold truncate ${
                            selected
                              ? 'text-white'
                              : 'text-slate-900 dark:text-[#f5f5f5]'
                          }`}
                        >
                          {item.sender_name}
                        </span>
                        {item.is_muted && (
                          <span
                            title={tr('已静音通知', 'Notifications muted')}
                            className="inline-flex items-center shrink-0"
                          >
                            <BellOff
                              className={`w-3 h-3 ${
                                selected
                                  ? 'text-white/75'
                                  : 'text-slate-400 dark:text-[#6c7883]'
                              }`}
                            />
                          </span>
                        )}
                        {item.starred_count > 0 && (
                          <Star
                            className={`w-3 h-3 shrink-0 ${
                              selected
                                ? 'fill-amber-200 text-amber-200'
                                : 'fill-amber-400 text-amber-400'
                            }`}
                          />
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {item.is_pinned && (
                          <Pin
                            className={`w-3 h-3 rotate-45 ${
                              selected
                                ? 'text-white/85'
                                : 'text-[#3390ec] dark:text-[#6ab2f2]'
                            }`}
                          />
                        )}
                        <span
                          className={`group-hover:hidden text-[11px] ${
                            selected
                              ? 'text-white/90'
                              : item.unread_count > 0
                              ? 'text-[#3390ec] dark:text-[#6ab2f2] font-medium'
                              : 'text-slate-400 dark:text-[#6c7883]'
                          }`}
                        >
                          {formatTGChatListTime(item.last_received_at)}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => openContextMenu(e, item)}
                          title={tr('置顶 / 静音 / 归档', 'Pin / Mute / Archive')}
                          className={`hidden group-hover:inline-flex p-0.5 rounded ${
                            selected
                              ? 'hover:bg-white/20 text-white'
                              : 'hover:bg-slate-200 dark:hover:bg-[#2c3a48] text-slate-500 dark:text-[#8fa2b7]'
                          } cursor-pointer`}
                        >
                          <MoreVertical className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* 第二行：你:/验证码/确认链接/摘要 + 未读胶囊 */}
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <div
                        className={`text-xs truncate flex items-center gap-1 min-w-0 ${
                          selected
                            ? 'text-white/90'
                            : item.unread_count > 0
                            ? 'text-slate-700 dark:text-[#d0dce8]'
                            : 'text-slate-500 dark:text-[#7f91a4]'
                        }`}
                      >
                        {item.last_direction === 'outbound' && (
                          <span
                            className={`font-medium shrink-0 ${
                              selected
                                ? 'text-white'
                                : 'text-[#3390ec] dark:text-[#6ab2f2]'
                            }`}
                          >
                            {tr('你:', 'You:')}
                          </span>
                        )}
                        {item.last_otp_code && (
                          <span
                            className={`font-mono font-semibold shrink-0 ${
                              selected
                                ? 'text-white'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }`}
                          >
                            [{item.last_otp_code}]
                          </span>
                        )}
                        {!item.last_otp_code && item.last_verify_url && (
                          <Link2
                            className={`w-3.5 h-3.5 shrink-0 ${
                              selected
                                ? 'text-white'
                                : 'text-[#3390ec] dark:text-[#6ab2f2]'
                            }`}
                          />
                        )}
                        {item.last_has_attachments && (
                          <Paperclip className="w-3 h-3 shrink-0 opacity-75" />
                        )}
                        <span className="truncate">
                          {cleanPreviewText(item.last_subject) ||
                            cleanPreviewText(item.last_snippet) ||
                            tr('（无主题）', '(No subject)')}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {accounts.length > 1 &&
                          accountScopeId === 0 &&
                          (item.account_count || 0) > 1 && (
                            <span
                              title={tr(
                                `此发件人横跨你的 ${item.account_count} 个收件邮箱 · 最近收件: ${item.last_account_email}`,
                                `Across ${item.account_count} of your mailboxes · Latest: ${item.last_account_email}`
                              )}
                              className={`shrink-0 text-[10px] px-1.5 py-0.2 rounded font-medium ${
                                selected
                                  ? 'bg-white/20 text-white'
                                  : 'bg-[#3390ec]/10 dark:bg-[#243447] text-[#2481cc] dark:text-[#7cc4ff]'
                              }`}
                            >
                              {tr(
                                `跨 ${item.account_count} 邮箱`,
                                `${item.account_count} mailboxes`
                              )}
                            </span>
                          )}

                        {item.unread_count > 0 ? (
                          <span
                            className={`shrink-0 min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-semibold flex items-center justify-center ${
                              selected
                                ? 'bg-white text-[#3390ec] dark:text-[#2b5278]'
                                : item.is_muted
                                ? 'bg-slate-300 dark:bg-[#3a4b5c] text-slate-700 dark:text-slate-200'
                                : 'bg-[#3390ec] text-white'
                            }`}
                          >
                            {item.unread_count > 99 ? '99+' : item.unread_count}
                          </span>
                        ) : (
                          accounts.length > 1 &&
                          !(
                            accountScopeId === 0 &&
                            (item.account_count || 0) > 1
                          ) && (
                            <span
                              title={tr(
                                `关联收件邮箱: ${item.last_account_email}`,
                                `Received by: ${item.last_account_email}`
                              )}
                              className={`shrink-0 text-[10px] px-1.5 py-0.2 rounded max-w-[92px] truncate ${
                                selected
                                  ? 'bg-white/15 text-white/85'
                                  : 'bg-slate-100 dark:bg-[#242f3d] text-slate-400 dark:text-[#6c7883]'
                              }`}
                            >
                              {item.last_account_name ||
                                item.last_account_email.split('@')[0]}
                            </span>
                          )
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )
        ) : channels.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400 dark:text-[#6c7883]">
            {tr('暂无匹配的邮箱频道', 'No matching mailbox channels')}
          </div>
        ) : (
          channels.map((ch) => {
            const selected =
              activeChat?.kind === 'channel' &&
              activeChat.accountId === ch.account_id;
            const title = ch.display_name || ch.email;
            const grad = getAvatarGradient(ch.email);
            const initials = getAvatarInitials(title, ch.email);
            const rawAccount = accounts.find((a) => a.id === ch.account_id);

            return (
              <div
                key={ch.account_id}
                onClick={() =>
                  onSelectChat({ kind: 'channel', accountId: ch.account_id })
                }
                className={`group flex items-center gap-3 px-2.5 py-2.5 rounded-xl cursor-pointer transition-colors ${
                  selected
                    ? 'bg-[#3390ec] dark:bg-[#2b5278] text-white'
                    : 'hover:bg-slate-100/90 dark:hover:bg-[#202b36]'
                }`}
              >
                <div className="relative shrink-0">
                  <div
                    className={`w-12 h-12 rounded-full bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-sm shadow-2xs`}
                  >
                    {initials}
                  </div>
                  <span
                    title={
                      ch.status === 'listening'
                        ? tr('IMAP IDLE 实时监听中', 'IMAP IDLE live listening')
                        : ch.last_error || ch.status
                    }
                    className={`absolute right-0 bottom-0 w-3.5 h-3.5 rounded-full border-2 ${
                      selected
                        ? 'border-[#3390ec] dark:border-[#2b5278]'
                        : 'border-white dark:border-[#17212b]'
                    } ${
                      ch.status === 'listening'
                        ? 'bg-emerald-400'
                        : ch.status === 'syncing' || ch.status === 'connecting'
                        ? 'bg-sky-400 animate-pulse'
                        : ch.status === 'error'
                        ? 'bg-rose-500'
                        : 'bg-slate-400'
                    }`}
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Radio
                        className={`w-3.5 h-3.5 shrink-0 ${
                          selected
                            ? 'text-white/85'
                            : 'text-[#3390ec] dark:text-[#6ab2f2]'
                        }`}
                      />
                      <span
                        className={`text-[13.5px] font-semibold truncate ${
                          selected
                            ? 'text-white'
                            : 'text-slate-900 dark:text-[#f5f5f5]'
                        }`}
                      >
                        {title}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <div className="hidden group-hover:flex items-center gap-0.5">
                        {onFullSyncAccount &&
                          rawAccount &&
                          rawAccount.enabled &&
                          !rawAccount.syncing_full && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                onFullSyncAccount(ch.account_id);
                              }}
                              title={
                                rawAccount.full_sync_done
                                  ? tr(
                                      '重新扫描并补齐全部历史邮件',
                                      'Re-scan & backfill all historical emails'
                                    )
                                  : tr(
                                      '一键拉取此频道全部历史邮件',
                                      'Pull all historical emails for this channel'
                                    )
                              }
                              className={`p-1 rounded ${
                                selected
                                  ? 'hover:bg-white/20 text-white'
                                  : 'hover:bg-slate-200 dark:hover:bg-[#2c3a48] text-slate-500 hover:text-[#3390ec] dark:text-[#8fa2b7] dark:hover:text-[#6ab2f2]'
                              } cursor-pointer`}
                            >
                              <Download className="w-3 h-3" />
                            </button>
                          )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onSyncAccount(ch.account_id);
                          }}
                          title={tr('同步此邮箱频道', 'Sync this mailbox channel')}
                          className={`p-1 rounded ${
                            selected
                              ? 'hover:bg-white/20 text-white'
                              : 'hover:bg-slate-200 dark:hover:bg-[#2c3a48] text-slate-500 dark:text-[#8fa2b7]'
                          } cursor-pointer`}
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${
                              ch.status === 'syncing' ? 'animate-spin' : ''
                            }`}
                          />
                        </button>
                        {rawAccount && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onEditAccount(rawAccount);
                            }}
                            title={tr('编辑频道邮箱配置', 'Edit mailbox settings')}
                            className={`p-1 rounded ${
                              selected
                                ? 'hover:bg-white/20 text-white'
                                : 'hover:bg-slate-200 dark:hover:bg-[#2c3a48] text-slate-500 dark:text-[#8fa2b7]'
                            } cursor-pointer`}
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      <span
                        className={`group-hover:hidden text-[11px] ${
                          selected
                            ? 'text-white/90'
                            : ch.unread_count > 0
                            ? 'text-[#3390ec] dark:text-[#6ab2f2] font-medium'
                            : 'text-slate-400 dark:text-[#6c7883]'
                        }`}
                      >
                        {formatTGChatListTime(ch.last_received_at)}
                      </span>
                    </div>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2">
                    {rawAccount?.syncing_full ? (
                      <div className="min-w-0 flex-1 space-y-1">
                        <div
                          className={`text-xs truncate font-medium ${
                            selected
                              ? 'text-white'
                              : 'text-[#3390ec] dark:text-[#6ab2f2]'
                          }`}
                        >
                          {tr(
                            `正在按批回填历史邮件 · ${rawAccount.sync_synced || 0} / ${
                              rawAccount.sync_total || '?'
                            }`,
                            `Backfilling history · ${rawAccount.sync_synced || 0} / ${
                              rawAccount.sync_total || '?'
                            }`
                          )}
                        </div>
                        <div
                          className={`w-full h-1 rounded-full overflow-hidden ${
                            selected
                              ? 'bg-white/25'
                              : 'bg-slate-200 dark:bg-[#242f3d]'
                          }`}
                        >
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              selected
                                ? 'bg-white'
                                : 'bg-[#3390ec] dark:bg-[#6ab2f2]'
                            }`}
                            style={{
                              width: `${
                                rawAccount.sync_total && rawAccount.sync_total > 0
                                  ? Math.min(
                                      100,
                                      Math.max(
                                        6,
                                        Math.round(
                                          ((rawAccount.sync_synced || 0) /
                                            rawAccount.sync_total) *
                                            100
                                        )
                                      )
                                    )
                                  : 15
                              }%`,
                            }}
                          />
                        </div>
                      </div>
                    ) : ch.status === 'error' && ch.last_error ? (
                      <div
                        title={ch.last_error}
                        className={`text-xs truncate flex items-center gap-1 ${
                          selected
                            ? 'text-rose-100'
                            : 'text-rose-500 dark:text-rose-400'
                        }`}
                      >
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{ch.last_error}</span>
                      </div>
                    ) : ch.last_message_id > 0 ? (
                      <div
                        className={`text-xs truncate ${
                          selected
                            ? 'text-white/90'
                            : 'text-slate-500 dark:text-[#7f91a4]'
                        }`}
                      >
                        {ch.last_otp_code && (
                          <span
                            className={`font-mono font-semibold mr-1 ${
                              selected
                                ? 'text-white'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }`}
                          >
                            [{ch.last_otp_code}]
                          </span>
                        )}
                        <span
                          className={
                            selected
                              ? 'text-white font-medium'
                              : 'text-[#2481cc] dark:text-[#6ab2f2] font-medium'
                          }
                        >
                          {ch.last_direction === 'outbound'
                            ? tr('你: ', 'You: ')
                            : `${ch.last_from_name || ch.last_from_address}: `}
                        </span>
                        <span>
                          {cleanPreviewText(ch.last_subject) ||
                            cleanPreviewText(ch.last_snippet)}
                        </span>
                      </div>
                    ) : (
                      <div
                        className={`text-xs truncate ${
                          selected
                            ? 'text-white/75'
                            : 'text-slate-400 dark:text-[#6c7883]'
                        }`}
                      >
                        {ch.status === 'listening'
                          ? tr(
                              '频道监听就绪 · 暂无邮件',
                              'Listening · No messages yet'
                            )
                          : tr('暂无收件记录', 'No messages yet')}
                      </div>
                    )}

                    {ch.unread_count > 0 && (
                      <span
                        className={`shrink-0 min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-semibold flex items-center justify-center ${
                          selected
                            ? 'bg-white text-[#3390ec] dark:text-[#2b5278]'
                            : 'bg-[#3390ec] text-white'
                        }`}
                      >
                        {ch.unread_count > 99 ? '99+' : ch.unread_count}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Telegram 右键上下文菜单 */}
      {ctxMenu && (
        <div
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 py-1.5 rounded-xl bg-white/95 dark:bg-[#1f2c3a]/95 backdrop-blur-md shadow-xl border border-slate-200/80 dark:border-[#2e3f52] text-xs text-slate-800 dark:text-slate-100"
        >
          <button
            onClick={() => {
              onPrefAction(
                ctxMenu.thread.sender_key,
                ctxMenu.thread.is_pinned ? 'unpin' : 'pin'
              );
              setCtxMenu(null);
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
          >
            {ctxMenu.thread.is_pinned ? (
              <>
                <PinOff className="w-3.5 h-3.5 text-slate-500 dark:text-[#8fa2b7]" />
                <span>{tr('取消置顶', 'Unpin chat')}</span>
              </>
            ) : (
              <>
                <Pin className="w-3.5 h-3.5 text-[#3390ec]" />
                <span>{tr('置顶此对话', 'Pin chat')}</span>
              </>
            )}
          </button>

          <button
            onClick={() => {
              onPrefAction(
                ctxMenu.thread.sender_key,
                ctxMenu.thread.is_muted ? 'unmute' : 'mute'
              );
              setCtxMenu(null);
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
          >
            {ctxMenu.thread.is_muted ? (
              <>
                <Bell className="w-3.5 h-3.5 text-emerald-500" />
                <span>{tr('开启新信通知', 'Unmute notifications')}</span>
              </>
            ) : (
              <>
                <BellOff className="w-3.5 h-3.5 text-amber-500" />
                <span>{tr('静音免打扰', 'Mute notifications')}</span>
              </>
            )}
          </button>

          <button
            onClick={() => {
              onPrefAction(
                ctxMenu.thread.sender_key,
                ctxMenu.thread.is_archived ? 'unarchive' : 'archive'
              );
              setCtxMenu(null);
            }}
            className="w-full px-3 py-2 flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
          >
            {ctxMenu.thread.is_archived ? (
              <>
                <ArchiveRestore className="w-3.5 h-3.5 text-[#3390ec]" />
                <span>{tr('移出归档夹', 'Unarchive chat')}</span>
              </>
            ) : (
              <>
                <Archive className="w-3.5 h-3.5 text-slate-500 dark:text-[#8fa2b7]" />
                <span>{tr('归档折叠会话', 'Archive chat')}</span>
              </>
            )}
          </button>

          {ctxMenu.thread.unread_count > 0 && (
            <button
              onClick={() => {
                onMarkSenderRead(ctxMenu.thread.sender_key);
                setCtxMenu(null);
              }}
              className="w-full px-3 py-2 flex items-center gap-2.5 border-t border-slate-100 dark:border-[#2c3d4f] hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5 text-[#3390ec]" />
              <span>{tr('标为全部已读', 'Mark all as read')}</span>
            </button>
          )}
        </div>
      )}
    </aside>
  );
};
