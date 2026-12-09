import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle, Archive, ArrowLeft, ArrowUpDown, Check, ChevronDown, ChevronUp, Clock,
  Columns3, Filter, Folder, FolderPlus, Inbox, KeyRound, Layers, LayoutGrid,
  ListChecks, Mail, Moon, PanelLeft, Plus, Radio, RefreshCw, Rss, Search,
  Settings, SlidersHorizontal, Sparkles, SquarePen, Star, Sun, Users, X,
} from 'lucide-react';
import type {
  Account, ArchivedSummary, OverviewCounts, TGCategoryCounts, TGCustomFolder,
  TGListGroupSortMode, TGSenderCategoryFilter,
} from '../../api/client';
import {
  AccountStatusDot,
  ProviderBadge,
  getProviderDotColor,
} from '../../components/ProviderBadge';
import { UpdateModal } from '../../components/UpdateModal';
import { IS_LITE_EDITION } from '../../edition';
import { useUpdateAvailability } from '../../hooks/useUpdateAvailability';
import { useI18n } from '../../i18n';
import type { ResolvedTheme, ThemeMode } from '../../theme';
import { resolveAccountStatusBadge } from '../../utils/accountDetail';
import { parseAccountConnectionError } from '../../utils/accountError';
import { formatAccountCompactLabel } from '../../utils/tgViewSwitchState';
import {
  formatUpdateBadgeHint,
  formatUpdateShortLabel,
} from '../../utils/updateAvailability';
import type { TGFolderFilter, TGViewMode } from '../TelegramChatList';
import { renderTGFolderIcon } from '../TelegramFolderModal';
import { getFolderColorStyles } from '../tgUtils';

interface TelegramChatTopBarProps {
  viewMode: TGViewMode;
  category: TGSenderCategoryFilter;
  categoryCounts: TGCategoryCounts;
  folder: TGFolderFilter;
  customFolders: TGCustomFolder[];
  activeFolderId: number;
  groupSortMode: TGListGroupSortMode;
  viewingArchived: boolean;
  archived: ArchivedSummary;
  accountScopeId: number;
  accounts: Account[];
  counts: OverviewCounts;
  triageBadgeCount: number;
  searchQuery: string;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  syncingAll: boolean;
  sseConnected: boolean;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  canShowPinnedStrip?: boolean;
  pinnedStripCollapsed?: boolean;
  pinnedStripExpandTitle?: string;
  onTogglePinnedStrip?: () => void;
  onToggleSidebar?: () => void;
  onChangeViewMode: (mode: TGViewMode) => void;
  onChangeCategory: (cat: TGSenderCategoryFilter) => void;
  onChangeFolder: (folder: TGFolderFilter) => void;
  onChangeActiveFolder: (folderId: number) => void;
  onChangeGroupSortMode: (mode: TGListGroupSortMode) => void;
  onOpenCreateFolder: (initialSenderKey?: string) => void;
  onEditFolder: (folder: TGCustomFolder) => void;
  onReorderFolders: (orderedIds: number[]) => void;
  onToggleArchivedView: (open: boolean) => void;
  onChangeAccountScope: (accountId: number) => void;
  onSearchChange: (q: string) => void;
  onSearchEnterFirst: () => void;
  onOpenPalette: () => void;
  onOpenTriage: () => void;
  onRefreshTriage?: () => void;
  onOpenCompose: () => void;
  onSyncAll: () => void;
  onSyncAccount?: (id: number) => void;
  onOpenAddAccount: () => void;
  onEditAccount?: (acc: Account) => void;
  onOpenSettings: () => void;
  onOpenUpdates?: () => void;
  onToggleTheme: () => void;
  onSwitchClassic: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}

export const TelegramChatTopBar: React.FC<TelegramChatTopBarProps> = (props) => {
  const {
    viewMode, category, categoryCounts, folder, customFolders, activeFolderId,
    groupSortMode, viewingArchived, archived, accountScopeId, accounts, counts,
    triageBadgeCount, searchQuery, searchInputRef, syncingAll, sseConnected,
    themeMode, resolvedTheme, canShowPinnedStrip = false, pinnedStripCollapsed = false,
    pinnedStripExpandTitle, onTogglePinnedStrip, onToggleSidebar, onChangeViewMode, onChangeCategory,
    onChangeFolder, onChangeActiveFolder, onChangeGroupSortMode, onOpenCreateFolder,
    onEditFolder, onReorderFolders, onToggleArchivedView, onChangeAccountScope,
    onSearchChange, onSearchEnterFirst, onOpenPalette, onOpenTriage, onRefreshTriage, onOpenCompose,
    onSyncAll, onSyncAccount, onOpenAddAccount, onEditAccount, onOpenSettings, onOpenUpdates, onToggleTheme, onSwitchClassic,
  } = props;

  const { tr, isEn, toggleLang } = useI18n();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const updateShortLabel = formatUpdateShortLabel(updateState, tr);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  const [accountsMenuOpen, setAccountsMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [draggingFolderId, setDraggingFolderId] = useState<number | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<number | null>(null);
  const chipsScrollRef = useRef<HTMLDivElement | null>(null);
  const accountsMenuRef = useRef<HTMLDivElement | null>(null);
  const appMenuRef = useRef<HTMLDivElement | null>(null);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const [chipsFadeRight, setChipsFadeRight] = useState(false);

  const updateChipsFade = useCallback(() => {
    const el = chipsScrollRef.current;
    if (!el) {
      setChipsFadeRight(false);
      return;
    }
    setChipsFadeRight(el.scrollWidth - el.scrollLeft - el.clientWidth > 2);
  }, []);

  useEffect(() => {
    updateChipsFade();
    const el = chipsScrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateChipsFade());
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateChipsFade, viewMode, customFolders.length, accounts.length]);

  useEffect(() => {
    if (!filterMenuOpen && !appMenuOpen && !accountsMenuOpen) return;
    const closeMenus = () => {
      setFilterMenuOpen(false);
      setAppMenuOpen(false);
      setAccountsMenuOpen(false);
    };
    const handleScroll = (e: Event) => {
      const target = e.target;
      if (
        target instanceof Node &&
        (accountsMenuRef.current?.contains(target) ||
          appMenuRef.current?.contains(target) ||
          filterMenuRef.current?.contains(target))
      ) {
        return;
      }
      closeMenus();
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
    window.addEventListener('contextmenu', closeMenus);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('click', closeMenus);
      window.removeEventListener('contextmenu', closeMenus);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [filterMenuOpen, appMenuOpen, accountsMenuOpen]);

  const sysFollowHint = themeMode === 'system' ? tr('（跟随系统）', ' (System)') : '';
  const fullSyncingAcc = accounts.find((a) => a.syncing_full);
  const scopedAccount =
    viewMode === 'sender' && accountScopeId > 0
      ? accounts.find((a) => a.id === accountScopeId)
      : undefined;
  const activeCustomFolder =
    activeFolderId > 0 ? customFolders.find((f) => f.id === activeFolderId) : undefined;

  const quickFilters: Array<{
    key: TGFolderFilter;
    label: string;
    badge: number;
    icon: React.ReactNode;
  }> = [
    {
      key: 'all',
      label: tr('所有聊天', 'All Chats'),
      badge: scopedAccount ? scopedAccount.total_count : categoryCounts.all,
      icon: <Inbox className="w-3.5 h-3.5" />,
    },
    {
      key: 'unread',
      label: tr('未读', 'Unread'),
      badge: scopedAccount ? scopedAccount.unread_count : counts.unread,
      icon: <Mail className="w-3.5 h-3.5" />,
    },
    {
      key: 'otp',
      label: tr('验证码', 'OTP Codes'),
      badge: scopedAccount ? 0 : counts.otp,
      icon: <KeyRound className="w-3.5 h-3.5" />,
    },
    {
      key: 'starred',
      label: tr('已加星标', 'Starred'),
      badge: scopedAccount ? 0 : counts.starred,
      icon: <Star className="w-3.5 h-3.5" />,
    },
  ];

  const sortOptions: Array<{
    mode: TGListGroupSortMode;
    shortLabel: string;
    title: string;
    icon: React.ReactNode;
  }> = [
    {
      mode: 'time',
      shortLabel: tr('时间', 'Time'),
      title: tr('按时间自然分段', 'Time Buckets'),
      icon: <Clock className="w-3.5 h-3.5" />,
    },
    {
      mode: 'scene',
      shortLabel: tr('场景', 'Scenes'),
      title: tr('按智能场景折叠分组', 'Smart Scene Groups'),
      icon: <Layers className="w-3.5 h-3.5" />,
    },
    {
      mode: 'unread_first',
      shortLabel: tr('未读优先', 'Unread First'),
      title: tr('未读与星标优先置顶', 'Unread & Starred First'),
      icon: <Mail className="w-3.5 h-3.5" />,
    },
    {
      mode: 'volume',
      shortLabel: tr('频次', 'Volume'),
      title: tr('按往来频次排序', 'Message Volume'),
      icon: <ArrowUpDown className="w-3.5 h-3.5" />,
    },
  ];

  const handleFolderDrop = (e: React.DragEvent, targetFolderId: number) => {
    e.preventDefault();
    const srcId = draggingFolderId || Number(e.dataTransfer.getData('text/plain') || 0);
    setDraggingFolderId(null);
    setDragOverFolderId(null);
    if (!srcId || srcId === targetFolderId) return;
    const ids = customFolders.map((x) => x.id);
    const fromIdx = ids.indexOf(srcId);
    const toIdx = ids.indexOf(targetFolderId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    onReorderFolders(ids);
  };

  // 计算 ChatInbox 风格左栏主筛选标题（默认「聊天 ▾」，激活筛选或文件夹时实时反映当前上下文）
  const activeFilterHeading = (() => {
    if (viewMode === 'channel') return tr('邮箱频道', 'Channels');
    if (activeCustomFolder) return activeCustomFolder.name;
    if (folder === 'unread') return tr('未读', 'Unread');
    if (folder === 'otp') return tr('验证码', 'OTP');
    if (folder === 'starred') return tr('已加星标', 'Starred');
    if (groupSortMode === 'scene') return tr('智能场景', 'Scenes');
    if (groupSortMode === 'volume') return tr('往来频次', 'Top Volume');
    if (groupSortMode === 'unread_first') return tr('未读优先', 'Unread First');
    return tr('聊天', 'Chats');
  })();

  const hasNonDefaultListFilter =
    viewMode === 'channel' ||
    activeFolderId > 0 ||
    folder !== 'all' ||
    accountScopeId > 0 ||
    groupSortMode !== 'time';

  const showInlineSearch = searchOpen || Boolean(searchQuery);

  return (
    <>
      {/* 第一行：对标 ChatInbox Mac 顶栏（macOS 桌面态原位融合左侧红黄绿交通灯 + 轻量连接态势 + 右侧圆形动作胶囊按钮） */}
      <div className="h-12 px-3 pt-1 flex items-center justify-between gap-2 shrink-0 desktop-tg-topbar desktop-drag-region">
        {viewingArchived ? (
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => onToggleArchivedView(false)}
              title={tr('返回聊天列表', 'Back to chats')}
              className="w-7 h-7 rounded-full tg-mac-icon-btn flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <div className="min-w-0">
              <div className="text-[13.5px] font-bold text-[#1d1d1f] dark:text-tg-text truncate">
                {tr('归档聊天', 'Archived')}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 min-w-0 relative">
            <button
              type="button"
              data-tg-accounts-trigger="1"
              onClick={(e) => {
                e.stopPropagation();
                if (accounts.length === 0) {
                  onOpenAddAccount();
                  return;
                }
                setAppMenuOpen(false);
                setFilterMenuOpen(false);
                setAccountsMenuOpen((prev) => !prev);
              }}
              title={
                accounts.length === 0
                  ? tr('尚未添加邮箱 · 点击立即添加', 'No mailbox yet · Click to add')
                  : !sseConnected
                  ? tr('实时通道重连中 · 点击查看已添加邮箱详情', 'Reconnecting · Click to view connected mailboxes')
                  : tr(
                      `${accounts.length} 个邮箱在线 · 点击查看已添加邮箱详情与状态`,
                      `${accounts.length} mailboxes online · Click to view details & status`
                    )
              }
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer min-w-0 tabular-nums ${
                accountsMenuOpen
                  ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-white/[0.12] dark:text-white'
                  : 'hover:bg-black/[0.05] dark:hover:bg-white/[0.07] text-[#6e6e73] dark:text-tg-muted'
              }`}
            >
              {syncingAll ? (
                <RefreshCw className="w-3 h-3 animate-spin text-tg-accent shrink-0" />
              ) : (
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    !sseConnected
                      ? 'bg-amber-400 animate-pulse'
                      : accounts.some((a) => a.status === 'error' && Boolean(a.last_error))
                      ? 'bg-rose-500'
                      : 'bg-emerald-500'
                  }`}
                />
              )}
              <span className="truncate">
                {!sseConnected
                  ? tr('重连中', 'Reconnecting')
                  : fullSyncingAcc
                  ? tr(
                      `回填 ${fullSyncingAcc.sync_synced || 0}/${fullSyncingAcc.sync_total || '?'}`,
                      `Sync ${fullSyncingAcc.sync_synced || 0}/${fullSyncingAcc.sync_total || '?'}`
                    )
                  : tr(`${accounts.length} 邮箱`, `${accounts.length} boxes`)}
              </span>
              {accounts.length > 0 && (
                <ChevronDown className="w-3 h-3 opacity-65 shrink-0 -ml-0.5" />
              )}
            </button>

            {accountsMenuOpen && accounts.length > 0 && (
              <div
                ref={accountsMenuRef}
                role="menu"
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-9 z-40 w-[304px] max-w-[88vw] p-1.5 rounded-2xl tg-mac-menu text-xs text-[#1d1d1f] dark:text-tg-text tg-pop-in desktop-no-drag"
              >
                <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 border-b border-black/[0.06] dark:border-white/[0.08]">
                  <span className="text-[11px] font-semibold text-[#6e6e73] dark:text-tg-muted">
                    {tr(`已添加邮箱 (${accounts.length})`, `Connected Mailboxes (${accounts.length})`)}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setAccountsMenuOpen(false);
                        onSyncAll();
                      }}
                      title={tr('立即同步全部邮箱', 'Sync all mailboxes')}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md hover:bg-black/[0.06] dark:hover:bg-white/[0.1] text-[10.5px] font-medium text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${syncingAll ? 'animate-spin text-tg-accent' : ''}`} />
                      <span>{tr('同步', 'Sync')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAccountsMenuOpen(false);
                        onOpenAddAccount();
                      }}
                      title={tr('添加新邮箱', 'Add mailbox')}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/22 dark:text-tg-accent-soft text-[10.5px] font-semibold cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>{tr('添加', 'Add')}</span>
                    </button>
                  </div>
                </div>

                <div className="max-h-[54vh] overflow-y-auto py-1 space-y-0.5">
                  {accounts.map((acc) => {
                    const isErr = acc.status === 'error' && Boolean(acc.last_error);
                    const parsedErr = isErr ? parseAccountConnectionError(acc.last_error) : null;
                    const statusBadge = resolveAccountStatusBadge(acc, tr);
                    const isScoped = viewMode === 'sender' && accountScopeId === acc.id;
                    return (
                      <div
                        key={acc.id}
                        role="menuitem"
                        onClick={() => {
                          setAccountsMenuOpen(false);
                          onEditAccount?.(acc);
                        }}
                        title={tr('点击查看此邮箱详情与配置', 'Click to view mailbox details & settings')}
                        className={`group px-2 py-2 rounded-xl flex items-center gap-2 transition-colors cursor-pointer ${
                          isErr
                            ? 'bg-rose-500/8 hover:bg-rose-500/14'
                            : 'hover:bg-black/[0.055] dark:hover:bg-white/[0.08]'
                        }`}
                      >
                        <ProviderBadge provider={acc.provider} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <AccountStatusDot status={acc.status} error={acc.last_error} />
                            <span className="font-semibold text-[12px] truncate">
                              {acc.display_name || acc.email}
                            </span>
                            {acc.unread_count > 0 && (
                              <span className="shrink-0 px-1.5 py-[0.5px] rounded-full bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[10px] font-semibold tabular-nums">
                                {acc.unread_count > 99 ? '99+' : acc.unread_count}
                              </span>
                            )}
                          </div>
                          {acc.display_name && (
                            <div className="text-[10.5px] font-mono text-[#86868b] dark:text-tg-subtle truncate">
                              {acc.email}
                            </div>
                          )}
                          <div
                            className={`text-[10.5px] truncate mt-0.5 ${
                              isErr
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-[#86868b] dark:text-tg-faint'
                            }`}
                          >
                            {parsedErr
                              ? parsedErr.summary
                              : `${statusBadge.label} · ${tr(`${acc.total_count} 封`, `${acc.total_count} msgs`)}`}
                          </div>
                        </div>

                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center gap-0.5 shrink-0"
                        >
                          {accounts.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setAccountsMenuOpen(false);
                                onChangeViewMode('sender');
                                onChangeAccountScope(isScoped ? 0 : acc.id);
                              }}
                              title={
                                isScoped
                                  ? tr('取消筛选此邮箱', 'Clear mailbox filter')
                                  : tr('仅看此邮箱的会话', 'Filter chats by this mailbox')
                              }
                              className={`p-1 rounded-lg transition-colors cursor-pointer ${
                                isScoped
                                  ? 'bg-tg-accent text-white'
                                  : 'text-[#86868b] hover:text-[#1d1d1f] hover:bg-black/[0.07] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.12]'
                              }`}
                            >
                              <Filter className="w-3 h-3" />
                            </button>
                          )}
                          {onSyncAccount && (
                            <button
                              type="button"
                              onClick={() => onSyncAccount(acc.id)}
                              title={tr('立即同步此邮箱', 'Sync this mailbox')}
                              className="p-1 rounded-lg text-[#86868b] hover:text-[#1d1d1f] hover:bg-black/[0.07] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${
                                  acc.status === 'syncing' ? 'animate-spin text-tg-accent' : ''
                                }`}
                              />
                            </button>
                          )}
                          {onEditAccount && (
                            <button
                              type="button"
                              onClick={() => {
                                setAccountsMenuOpen(false);
                                onEditAccount(acc);
                              }}
                              title={tr('查看邮箱详情与配置', 'View mailbox details & settings')}
                              className="px-1.5 py-1 rounded-lg text-[10.5px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:bg-tg-accent/12 dark:hover:bg-white/[0.1] transition-colors cursor-pointer"
                            >
                              {tr('详情', 'Info')}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 右侧 ChatInbox 标志性圆形动作按钮组（经典三栏切换统一收纳于 App 与功能菜单） */}
        <div className="flex items-center gap-1 shrink-0 relative">
          {/* 1. App 与功能菜单 */}
          <button
            type="button"
            data-tg-app-menu-trigger="1"
            onClick={(e) => {
              e.stopPropagation();
              setFilterMenuOpen(false);
              setAccountsMenuOpen(false);
              setAppMenuOpen((prev) => {
                const next = !prev;
                if (next) onRefreshTriage?.();
                return next;
              });
            }}
            title={
              updateHint
                ? `${tr('App 与功能菜单', 'App & Features')} · ${updateHint}`
                : tr('App 与功能菜单', 'App & Features')
            }
            aria-label={
              updateHint
                ? `${tr('App 与功能菜单', 'App & Features')} · ${updateHint}`
                : tr('App 与功能菜单', 'App & Features')
            }
            className={`relative w-7.5 h-7.5 rounded-full flex items-center justify-center transition-all cursor-pointer ${
              appMenuOpen
                ? 'bg-tg-accent text-white shadow-xs'
                : 'tg-mac-icon-btn'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            {updateState.hasUpdate && (
              <span
                aria-hidden="true"
                data-update-dot="1"
                className={`pointer-events-none absolute top-0 right-0 w-2 h-2 rounded-full ring-[1.5px] ${
                  appMenuOpen
                    ? 'bg-white ring-tg-accent'
                    : 'bg-tg-accent dark:bg-tg-accent-soft ring-[#f6f6f8] dark:ring-tg-canvas'
                }`}
              />
            )}
          </button>

          {/* 2. 新邮件（Full 版）或 快速分拣（Lite 版） */}
          {!IS_LITE_EDITION ? (
            <button
              type="button"
              onClick={onOpenCompose}
              title={tr('撰写新邮件', 'New email')}
              aria-label={tr('撰写新邮件', 'New email')}
              className="w-7.5 h-7.5 rounded-full tg-mac-icon-btn flex items-center justify-center transition-all cursor-pointer"
            >
              <SquarePen className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenTriage}
              title={tr('一分钟快速分拣', 'Quick Triage')}
              aria-label={tr('一分钟快速分拣', 'Quick Triage')}
              className="w-7.5 h-7.5 rounded-full tg-mac-icon-btn flex items-center justify-center transition-all cursor-pointer"
            >
              <ListChecks className="w-3.5 h-3.5" />
            </button>
          )}

          {/* 3. 搜索过滤触发按钮 */}
          <button
            type="button"
            onClick={() => {
              if (showInlineSearch && !searchQuery) {
                setSearchOpen(false);
              } else {
                setSearchOpen(true);
                setTimeout(() => searchInputRef?.current?.focus(), 20);
              }
            }}
            title={tr('过滤聊天列表（按 ⌘K 全文搜索）', 'Filter chat list (⌘K for Spotlight)')}
            aria-label={tr('搜索', 'Search')}
            className={`w-7.5 h-7.5 rounded-full flex items-center justify-center transition-all cursor-pointer ${
              showInlineSearch
                ? 'bg-tg-accent text-white shadow-xs'
                : 'tg-mac-icon-btn'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          {/* 4. 隐藏边栏（桌面端对标 ChatInbox 右上角收折图标） */}
          {onToggleSidebar && (
            <button
              type="button"
              onClick={onToggleSidebar}
              title={tr('隐藏边栏', 'Hide sidebar')}
              aria-label={tr('隐藏边栏', 'Hide sidebar')}
              className="hidden md:flex w-7.5 h-7.5 rounded-full tg-mac-icon-btn items-center justify-center transition-all cursor-pointer"
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
          )}

          {/* App 与功能下拉面板 */}
          {appMenuOpen && (
            <div
              ref={appMenuRef}
              role="menu"
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-9 z-40 w-58 p-1.5 rounded-2xl tg-mac-menu text-xs text-[#1d1d1f] dark:text-tg-text tg-pop-in desktop-no-drag"
            >
              <button
                type="button"
                onClick={() => {
                  setAppMenuOpen(false);
                  onOpenTriage();
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <ListChecks className="w-3.5 h-3.5 text-tg-accent" />
                  <span>{tr('一分钟快速分拣', 'Quick Triage')}</span>
                </span>
                {triageBadgeCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-tg-accent/14 text-tg-accent-ink dark:bg-white/[0.12] dark:text-tg-accent-soft text-[10px] font-semibold tabular-nums">
                    {triageBadgeCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setAppMenuOpen(false);
                  onSyncAll();
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-tg-accent ${syncingAll ? 'animate-spin' : ''}`} />
                <span>{tr('立即同步全部邮箱', 'Sync All Mailboxes')}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setAppMenuOpen(false);
                  onOpenAddAccount();
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-tg-accent" />
                <span>{tr('添加或批量导入邮箱', 'Add / Import Mailboxes')}</span>
              </button>

              {accounts.length > 0 && onEditAccount && (
                <button
                  type="button"
                  onClick={() => {
                    setAppMenuOpen(false);
                    const targetAcc =
                      (accountScopeId > 0
                        ? accounts.find((a) => a.id === accountScopeId)
                        : undefined) || accounts[0];
                    if (targetAcc) onEditAccount(targetAcc);
                  }}
                  className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-tg-accent" />
                    <span>{tr('查看已添加邮箱详情', 'Mailbox Details & Settings')}</span>
                  </span>
                  <span className="px-1.5 py-0.5 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[10px] font-semibold tabular-nums text-[#6e6e73] dark:text-tg-muted">
                    {accounts.length}
                  </span>
                </button>
              )}

              <a
                href="/"
                onClick={(e) => {
                  setAppMenuOpen(false);
                  onSwitchClassic(e);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <Columns3 className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                <span>{tr('切换到经典三栏视图', 'Classic 3-Pane View')}</span>
              </a>

              {onTogglePinnedStrip && (
                <button
                  type="button"
                  data-tg-menu-toggle-pinned-strip="1"
                  onClick={() => {
                    onTogglePinnedStrip();
                    setAppMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                >
                  {pinnedStripCollapsed ? (
                    <ChevronDown className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                  ) : (
                    <ChevronUp className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
                  )}
                  <span>
                    {pinnedStripCollapsed
                      ? tr('展开顶部快捷栏', 'Show Quick-Access Strip')
                      : tr('折叠顶部快捷栏', 'Collapse Quick-Access Strip')}
                  </span>
                </button>
              )}

              <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

              <button
                type="button"
                onClick={() => {
                  onToggleTheme();
                  setAppMenuOpen(false);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  {resolvedTheme === 'dark' ? (
                    <Sun className="w-3.5 h-3.5 text-amber-400" />
                  ) : (
                    <Moon className="w-3.5 h-3.5 text-tg-accent" />
                  )}
                  <span>
                    {resolvedTheme === 'dark' ? tr('切换日间模式', 'Light Mode') : tr('切换夜间模式', 'Dark Mode')}
                  </span>
                </span>
                {sysFollowHint && (
                  <span className="text-[10px] text-[#8e8e93]">{tr('自动', 'Auto')}</span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  toggleLang();
                  setAppMenuOpen(false);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <span>{tr('界面语言 (Language)', 'Language (界面语言)')}</span>
                <span className="px-1.5 py-0.5 rounded-md bg-black/[0.06] dark:bg-white/[0.1] text-[10px] font-semibold">
                  {isEn ? '中文' : 'EN'}
                </span>
              </button>

              <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

              <button
                type="button"
                onClick={() => {
                  setAppMenuOpen(false);
                  onOpenSettings();
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
                <span>
                  {IS_LITE_EDITION
                    ? tr('系统设置', 'System Settings')
                    : tr('系统与推送设置', 'System & Push Settings')}
                </span>
              </button>

              <button
                type="button"
                data-tg-menu-check-updates="1"
                onClick={() => {
                  setAppMenuOpen(false);
                  if (onOpenUpdates) {
                    onOpenUpdates();
                  } else {
                    setUpdateModalOpen(true);
                  }
                }}
                title={updateHint || tr('检查版本更新', 'Check for Updates')}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <Sparkles className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft shrink-0" />
                  <span className="truncate">
                    {updateState.hasUpdate
                      ? tr('软件更新', 'Software Update')
                      : tr('检查版本更新', 'Check for Updates')}
                  </span>
                </span>
                {updateState.hasUpdate && (
                  <span
                    data-update-badge="1"
                    className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-full bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/24 dark:text-tg-accent-soft text-[10px] font-semibold tabular-nums shrink-0"
                  >
                    <span
                      aria-hidden="true"
                      className="w-1.5 h-1.5 rounded-full bg-tg-accent dark:bg-tg-accent-soft shrink-0"
                    />
                    <span>{updateShortLabel}</span>
                  </span>
                )}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 按需滑出的内联过滤框（默认折叠保持 ChatInbox 纯净呼吸感，点击右上放大镜或有词时展开） */}
      {showInlineSearch && (
        <div className="px-3 pb-2 shrink-0 tg-pop-in">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[#8e8e93] absolute left-3 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onSearchEnterFirst();
                } else if (e.key === 'Escape') {
                  onSearchChange('');
                  setSearchOpen(false);
                }
              }}
              placeholder={tr('过滤列表，或点 ⌘K 全文搜索...', 'Filter list, or click ⌘K...')}
              className="w-full pl-8.5 pr-16 py-1.5 text-xs rounded-xl bg-black/[0.055] dark:bg-tg-input text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] border border-transparent focus:bg-white dark:focus:bg-tg-input focus:border-tg-accent outline-none transition-all"
            />
            <div className="absolute right-1.5 flex items-center gap-1">
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  title={tr('清空关键词', 'Clear')}
                  className="p-0.5 text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={onOpenPalette}
                title={tr('打开聚光灯全文搜索面板 (⌘K)', 'Open Spotlight Search (⌘K)')}
                className="px-1.5 py-0.5 rounded-md bg-white/90 dark:bg-white/[0.1] text-[10px] font-mono text-[#6e6e73] dark:text-tg-muted shadow-2xs cursor-pointer"
              >
                ⌘K
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 第二行：对标 ChatInbox「聊天 ▾」筛选菜单 + 右侧三段图标胶囊切换器 */}
      {!viewingArchived && (
        <div className="px-3 pb-2 space-y-2 border-b border-black/[0.07] dark:border-white/[0.08] shrink-0">
          <div className="flex items-center justify-between gap-2 relative">
            <div className="flex items-center gap-1 min-w-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setAppMenuOpen(false);
                  setAccountsMenuOpen(false);
                  setFilterMenuOpen((v) => !v);
                }}
                aria-label={tr('筛选列表', 'Filter list')}
                className="inline-flex items-center gap-1 py-0.5 px-1 -ml-1 rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.07] transition-colors cursor-pointer min-w-0"
              >
                <span className="text-[16px] font-bold tracking-tight text-[#1d1d1f] dark:text-tg-text truncate">
                  {activeFilterHeading}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-[#8e8e93] shrink-0 translate-y-[0.5px]" />
              </button>

              {hasNonDefaultListFilter && (
                <button
                  type="button"
                  onClick={() => {
                    onChangeViewMode('sender');
                    onChangeFolder('all');
                    onChangeActiveFolder(0);
                    onChangeAccountScope(0);
                    onChangeGroupSortMode('time');
                  }}
                  title={tr('清除筛选，恢复全部聊天', 'Reset list filters')}
                  className="w-5 h-5 rounded-full bg-black/[0.06] hover:bg-black/[0.12] dark:bg-white/[0.1] dark:hover:bg-white/[0.18] text-[#6e6e73] dark:text-tg-muted flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* 右侧三段纯图标切换胶囊（全部 | 人物 | 订阅）+ 折叠态下的快捷栏展开按钮 */}
            {(viewMode === 'sender' ||
              (canShowPinnedStrip && pinnedStripCollapsed && onTogglePinnedStrip)) && (
              <div className="flex items-center gap-1.5 shrink-0">
                {viewMode === 'sender' && (
                  <div
                    role="tablist"
                    aria-label={tr('发件人类型分段', 'Sender category')}
                    className="inline-flex items-center p-[3px] rounded-full bg-black/[0.06] dark:bg-white/[0.07] shrink-0"
                  >
                    {(
                      [
                        {
                          key: 'all',
                          title: tr(`全部会话 (${categoryCounts.all})`, `All (${categoryCounts.all})`),
                          icon: <Inbox className="w-3.5 h-3.5" />,
                        },
                        {
                          key: 'people',
                          title: tr(`人物往来 (${categoryCounts.people})`, `People (${categoryCounts.people})`),
                          icon: <Users className="w-3.5 h-3.5" />,
                        },
                        {
                          key: 'feeds',
                          title: tr(`订阅与通知 (${categoryCounts.feeds})`, `Feeds (${categoryCounts.feeds})`),
                          icon: <Rss className="w-3.5 h-3.5" />,
                        },
                      ] as const
                    ).map((tab) => {
                      const active = category === tab.key;
                      return (
                        <button
                          key={tab.key}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          title={tab.title}
                          onClick={() => onChangeCategory(tab.key)}
                          className={`w-9.5 h-6.5 rounded-full flex items-center justify-center transition-all cursor-pointer ${
                            active
                              ? 'bg-white dark:bg-tg-elevated-alt text-[#1d1d1f] dark:text-tg-text shadow-[0_1px_2.5px_rgba(0,0,0,0.16)] dark:ring-1 dark:ring-white/[0.08]'
                              : 'text-[#6e6e73] dark:text-tg-subtle hover:text-[#1d1d1f] dark:hover:text-tg-text'
                          }`}
                        >
                          {tab.icon}
                        </button>
                      );
                    })}
                  </div>
                )}

                {canShowPinnedStrip && pinnedStripCollapsed && onTogglePinnedStrip && (
                  <button
                    type="button"
                    data-tg-pinned-strip-toggle="expand"
                    aria-expanded={false}
                    onClick={onTogglePinnedStrip}
                    title={
                      pinnedStripExpandTitle ||
                      tr('展开顶部快捷栏', 'Expand quick-access strip')
                    }
                    aria-label={tr('展开顶部快捷栏', 'Expand quick-access strip')}
                    className="w-7 h-7 rounded-full flex items-center justify-center text-[#86868b] hover:text-[#1d1d1f] hover:bg-black/[0.06] dark:text-tg-subtle dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer shrink-0"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            {/* ChatInbox 风格「聊天 ▾」半透明毛玻璃综合筛选浮层 */}
            {filterMenuOpen && (
              <div
                ref={filterMenuRef}
                role="menu"
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-8 z-40 w-64 max-h-[76vh] overflow-y-auto p-1.5 rounded-2xl tg-mac-menu text-xs text-[#1d1d1f] dark:text-tg-text tg-pop-in desktop-no-drag"
              >
                {quickFilters.map((f) => {
                  const active = viewMode === 'sender' && activeFolderId === 0 && folder === f.key;
                  return (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => {
                        onChangeViewMode('sender');
                        onChangeActiveFolder(0);
                        onChangeFolder(f.key);
                        setFilterMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        active
                          ? 'bg-tg-accent text-white font-semibold'
                          : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <span className={active ? 'text-white' : 'text-[#6e6e73] dark:text-tg-muted'}>
                          {f.icon}
                        </span>
                        <span className="truncate">{f.label}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 shrink-0 tabular-nums">
                        {f.badge > 0 && (
                          <span className={`text-[11px] ${active ? 'text-white/90' : 'text-[#8e8e93]'}`}>
                            {f.badge}
                          </span>
                        )}
                        {active && <Check className="w-3.5 h-3.5" />}
                      </span>
                    </button>
                  );
                })}

                {archived.thread_count > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onChangeViewMode('sender');
                      onToggleArchivedView(true);
                      setFilterMenuOpen(false);
                    }}
                    className="w-full mt-0.5 px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Archive className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
                      <span>{tr('已归档', 'Archived')}</span>
                    </span>
                    <span className="text-[11px] text-[#8e8e93] tabular-nums">{archived.thread_count}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    onChangeViewMode(viewMode === 'channel' ? 'sender' : 'channel');
                    setFilterMenuOpen(false);
                  }}
                  className={`w-full mt-0.5 px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    viewMode === 'channel'
                      ? 'bg-tg-accent text-white font-semibold'
                      : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Radio className={`w-3.5 h-3.5 ${viewMode === 'channel' ? 'text-white' : 'text-[#6e6e73] dark:text-tg-muted'}`} />
                    <span>{tr('按邮箱频道查看', 'Mailbox Channels')}</span>
                  </span>
                  <span className={`text-[11px] tabular-nums ${viewMode === 'channel' ? 'text-white/90' : 'text-[#8e8e93]'}`}>
                    {accounts.length}
                  </span>
                </button>

                {/* 分组与排序维度 */}
                <div className="my-1.5 border-t border-black/[0.07] dark:border-white/[0.09]" />
                <div className="px-2.5 py-0.5 text-[10.5px] font-semibold text-[#8e8e93]">
                  {tr('排列与场景分组', 'Sort & Group By')}
                </div>
                <div className="grid grid-cols-2 gap-1 p-1">
                  {sortOptions.map((opt) => {
                    const active = groupSortMode === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        title={opt.title}
                        onClick={() => {
                          onChangeViewMode('sender');
                          onChangeGroupSortMode(opt.mode);
                          setFilterMenuOpen(false);
                        }}
                        className={`px-2 py-1.5 rounded-lg flex items-center gap-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-white/[0.13] dark:text-white font-semibold'
                            : 'text-[#6e6e73] dark:text-tg-muted hover:bg-black/[0.05] dark:hover:bg-white/[0.07]'
                        }`}
                      >
                        {opt.icon}
                        <span className="truncate">{opt.shortLabel}</span>
                      </button>
                    );
                  })}
                </div>

                {/* 自定义会话文件夹 / 标签（对标 ChatInbox 菜单底部彩色标签） */}
                <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
                <div className="px-2.5 py-0.5 flex items-center justify-between text-[10.5px] font-semibold text-[#8e8e93]">
                  <span>{tr('自定义文件夹', 'Chat Folders')}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setFilterMenuOpen(false);
                      onOpenCreateFolder();
                    }}
                    className="text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                  >
                    {tr('+ 新建', '+ New')}
                  </button>
                </div>

                {customFolders.map((cf) => {
                  const active = viewMode === 'sender' && activeFolderId === cf.id;
                  const st = getFolderColorStyles(cf.color);
                  return (
                    <div
                      key={cf.id}
                      className={`mt-0.5 rounded-xl flex items-center justify-between transition-colors ${
                        active ? 'bg-tg-accent text-white' : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onChangeViewMode('sender');
                          onChangeActiveFolder(active ? 0 : cf.id);
                          setFilterMenuOpen(false);
                        }}
                        className="flex-1 min-w-0 px-2.5 py-1.5 flex items-center gap-2 text-left cursor-pointer"
                      >
                        {renderTGFolderIcon(cf.icon, `w-3.5 h-3.5 shrink-0 ${active ? 'text-white' : st.idleIcon}`)}
                        <span className="truncate font-medium">{cf.name}</span>
                        {(cf.unread_count > 0 || cf.thread_count > 0) && (
                          <span className={`ml-auto text-[11px] tabular-nums ${active ? 'text-white/90' : 'text-[#8e8e93]'}`}>
                            {cf.unread_count > 0 ? cf.unread_count : cf.thread_count}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setFilterMenuOpen(false);
                          onEditFolder(cf);
                        }}
                        title={tr('编辑文件夹规则', 'Edit folder rules')}
                        className={`px-2 py-1.5 cursor-pointer ${active ? 'text-white/80 hover:text-white' : 'text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white'}`}
                      >
                        <SlidersHorizontal className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}

                {customFolders.length === 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setFilterMenuOpen(false);
                      onOpenCreateFolder();
                    }}
                    className="w-full mt-0.5 px-2.5 py-1.5 rounded-xl flex items-center gap-2 text-[#6e6e73] dark:text-tg-muted hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-tg-accent" />
                    <span>{tr('创建文件夹或域名分流规则...', 'Create folder or domain rule...')}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 存在自定义文件夹或多邮箱时保留的一行超紧凑柔和胶囊条（支持拖拽排序与单邮箱未读一键筛选） */}
          {viewMode === 'sender' && (customFolders.length > 0 || accounts.length > 1) && (
            <div
              ref={chipsScrollRef}
              onScroll={updateChipsFade}
              className={`flex items-center gap-1 overflow-x-auto no-scrollbar ${
                chipsFadeRight ? 'tg-scroll-fade-right pr-2' : ''
              }`}
            >
              {customFolders.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => onChangeActiveFolder(0)}
                    className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                      activeFolderId === 0
                        ? 'bg-white dark:bg-tg-selected text-[#1d1d1f] dark:text-tg-text shadow-[0_1px_2px_rgba(0,0,0,0.1)]'
                        : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-[#6e6e73] dark:text-tg-muted'
                    }`}
                  >
                    <Folder className="w-3 h-3" />
                    <span>{tr('全部', 'All')}</span>
                  </button>

                  {customFolders.map((cf) => {
                    const isActive = activeFolderId === cf.id;
                    const isDragging = draggingFolderId === cf.id;
                    const isDragOver =
                      dragOverFolderId === cf.id && draggingFolderId !== null && draggingFolderId !== cf.id;
                    const st = getFolderColorStyles(cf.color);
                    return (
                      <div
                        key={cf.id}
                        draggable={customFolders.length > 1}
                        onDragStart={(e) => {
                          setDraggingFolderId(cf.id);
                          e.dataTransfer.effectAllowed = 'move';
                          try {
                            e.dataTransfer.setData('text/plain', String(cf.id));
                          } catch {
                            // ignore
                          }
                        }}
                        onDragOver={(e) => {
                          if (draggingFolderId === null) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                          if (dragOverFolderId !== cf.id) setDragOverFolderId(cf.id);
                        }}
                        onDragLeave={() => {
                          if (dragOverFolderId === cf.id) setDragOverFolderId(null);
                        }}
                        onDrop={(e) => handleFolderDrop(e, cf.id)}
                        onDragEnd={() => {
                          setDraggingFolderId(null);
                          setDragOverFolderId(null);
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onEditFolder(cf);
                        }}
                        title={
                          customFolders.length > 1
                            ? tr(`${cf.name} · 拖拽排序，右键编辑规则`, `${cf.name} · Drag to reorder, right-click to edit`)
                            : tr(`${cf.name} · 右键编辑规则`, `${cf.name} · Right-click to edit`)
                        }
                        className={`shrink-0 inline-flex items-center rounded-full text-[11px] font-medium transition-all ${
                          isDragging ? 'opacity-55 scale-95' : ''
                        } ${
                          isDragOver
                            ? 'ring-2 ring-tg-accent ring-offset-1 ring-offset-tg-sidebar-light dark:ring-offset-tg-panel'
                            : ''
                        } ${
                          isActive
                            ? st.activePill
                            : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-[#3a3a3c] dark:text-tg-muted'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onChangeActiveFolder(isActive ? 0 : cf.id)}
                          className="inline-flex items-center gap-1 pl-2.5 pr-2 py-0.5 cursor-pointer"
                        >
                          {renderTGFolderIcon(cf.icon, `w-3 h-3 ${isActive ? 'text-white' : st.idleIcon}`)}
                          <span className="max-w-[96px] truncate">{cf.name}</span>
                          {cf.unread_count > 0 ? (
                            <span
                              className={`px-1 rounded-full text-[10px] font-semibold leading-3.5 tabular-nums ${
                                isActive ? 'bg-white/25 text-white' : 'bg-tg-accent text-white'
                              }`}
                            >
                              {cf.unread_count > 99 ? '99+' : cf.unread_count}
                            </span>
                          ) : (
                            cf.thread_count > 0 && (
                              <span className="text-[10px] opacity-70 tabular-nums">{cf.thread_count}</span>
                            )
                          )}
                        </button>

                        {isActive && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onEditFolder(cf);
                            }}
                            title={tr('编辑此文件夹', 'Edit folder')}
                            className="pr-2 pl-0.5 py-0.5 text-white/80 hover:text-white cursor-pointer"
                          >
                            <SlidersHorizontal className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => onOpenCreateFolder()}
                    title={tr('新建自定义会话文件夹', 'New custom folder')}
                    className="shrink-0 w-6 h-5.5 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-[#6e6e73] dark:text-tg-muted flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </>
              )}

              {customFolders.length > 0 && accounts.length > 1 && (
                <span className="w-px h-3.5 bg-black/[0.1] dark:bg-white/[0.12] mx-0.5 shrink-0" />
              )}

              {accounts.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeAccountScope(0);
                      if (folder !== 'all') onChangeFolder('all');
                    }}
                    title={tr('查看全部收件邮箱的会话', 'Show conversations across all mailboxes')}
                    className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                      accountScopeId === 0
                        ? 'bg-white dark:bg-tg-selected text-[#1d1d1f] dark:text-tg-text shadow-[0_1px_2px_rgba(0,0,0,0.1)]'
                        : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-[#6e6e73] dark:text-tg-muted'
                    }`}
                  >
                    <Inbox className="w-3 h-3" />
                    <span>{tr('全部邮箱', 'All Boxes')}</span>
                  </button>
                  {accounts.map((acc) => {
                  const isScoped = accountScopeId === acc.id;
                  const isScopedUnread = isScoped && folder === 'unread';
                  const showUnreadPill = acc.unread_count > 0 || isScopedUnread;
                  const shortLabel = formatAccountCompactLabel(acc, accounts) || acc.email;
                  const dotCls = acc.status === 'error' ? 'bg-rose-500' : getProviderDotColor(acc.provider);
                  return (
                    <div
                      key={acc.id}
                      onContextMenu={(e) => {
                        if (!onEditAccount) return;
                        e.preventDefault();
                        e.stopPropagation();
                        onEditAccount(acc);
                      }}
                      className={`shrink-0 inline-flex items-center rounded-full text-[11px] font-medium transition-colors ${
                        isScoped
                          ? 'bg-tg-accent text-white shadow-2xs'
                          : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-[#6e6e73] dark:text-tg-muted'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (!isScoped) {
                            onChangeAccountScope(acc.id);
                            onChangeFolder('all');
                          } else if (folder !== 'all') {
                            onChangeFolder('all');
                          } else {
                            onChangeAccountScope(0);
                          }
                        }}
                        title={
                          isScoped && folder === 'all'
                            ? tr(
                                `${acc.email} · 当前查看全部会话（再次点击返回全部邮箱，右键查看详情）`,
                                `${acc.email} · Viewing all chats (click again for all mailboxes, right-click for details)`
                              )
                            : `${acc.email}${
                                acc.status === 'error' && acc.last_error
                                  ? ` · ${acc.last_error}`
                                  : tr(' · 右键查看邮箱详情', ' · Right-click for details')
                              }`
                        }
                        className={`inline-flex items-center gap-1.5 pl-2 ${
                          acc.status === 'error' || showUnreadPill || (isScoped && Boolean(onEditAccount))
                            ? 'pr-1'
                            : 'pr-2'
                        } py-0.5 max-w-[136px] cursor-pointer`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isScoped ? 'bg-white' : dotCls
                          }`}
                        />
                        <span className="truncate">{shortLabel}</span>
                      </button>

                      {acc.status === 'error' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (onEditAccount) {
                              onEditAccount(acc);
                            } else {
                              onChangeAccountScope(acc.id);
                            }
                          }}
                          title={tr(
                            `点击修复 ${acc.email} 连接异常${acc.last_error ? ` · ${acc.last_error}` : ''}`,
                            `Click to fix ${acc.email}${acc.last_error ? ` · ${acc.last_error}` : ''}`
                          )}
                          aria-label={tr(`修复 ${acc.email}`, `Fix ${acc.email}`)}
                          className={`${
                            showUnreadPill ? 'px-0.5' : 'pr-1.5 pl-0.5'
                          } py-0.5 inline-flex items-center cursor-pointer`}
                        >
                          <AlertCircle
                            className={`w-3 h-3 shrink-0 ${
                              isScoped
                                ? 'text-rose-200 hover:text-white'
                                : 'text-rose-500 hover:text-rose-600'
                            }`}
                          />
                        </button>
                      )}

                      {showUnreadPill && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!isScoped) {
                              onChangeAccountScope(acc.id);
                              onChangeFolder('unread');
                            } else {
                              onChangeFolder(folder === 'unread' ? 'all' : 'unread');
                            }
                          }}
                          title={
                            isScopedUnread
                              ? tr(
                                  '当前仅看此邮箱未读 · 点击切回此邮箱全部',
                                  'Viewing unread only · Click to show all in this mailbox'
                                )
                              : tr(
                                  `点击仅看此邮箱未读 (${acc.unread_count})`,
                                  `Click to view unread in this mailbox (${acc.unread_count})`
                                )
                          }
                          className={`${
                            isScoped && acc.status !== 'error' && Boolean(onEditAccount)
                              ? 'px-0.5'
                              : 'pr-1.5 pl-0.5'
                          } py-0.5 inline-flex items-center cursor-pointer`}
                        >
                          <span
                            className={`px-1 rounded-full text-[10px] font-semibold leading-3.5 tabular-nums transition-colors ${
                              isScopedUnread
                                ? 'bg-white text-tg-accent-ink shadow-2xs'
                                : isScoped
                                ? 'bg-white/25 hover:bg-white/40 text-white'
                                : 'bg-tg-accent/15 hover:bg-tg-accent hover:text-white text-tg-accent-ink dark:bg-white/[0.12] dark:text-tg-accent-soft dark:hover:bg-tg-accent dark:hover:text-white'
                            }`}
                          >
                            {acc.unread_count > 99 ? '99+' : acc.unread_count}
                          </span>
                        </button>
                      )}

                      {isScoped && acc.status !== 'error' && onEditAccount && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditAccount(acc);
                          }}
                          title={tr(`查看 ${acc.email} 详情与配置`, `View details for ${acc.email}`)}
                          aria-label={tr(`查看 ${acc.email} 详情`, `View ${acc.email} details`)}
                          className="pr-1.5 pl-0.5 py-0.5 inline-flex items-center text-white/80 hover:text-white cursor-pointer"
                        >
                          <SlidersHorizontal className="w-2.5 h-2.5 shrink-0" />
                        </button>
                      )}
                    </div>
                  );
                  })}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {!onOpenUpdates && (
        <UpdateModal open={updateModalOpen} onClose={() => setUpdateModalOpen(false)} />
      )}
    </>
  );
};
