import React, { useEffect, useState } from 'react';
import {
  AlertCircle, Archive, ArrowLeft, ArrowUpDown, Check, ChevronDown, Clock,
  Folder, FolderPlus, Inbox, KeyRound, Layers, LayoutPanelLeft, ListChecks,
  Mail, Moon, MoreHorizontal, Plus, Radio, RefreshCw, Rss, Search, Settings,
  SlidersHorizontal, Sparkles, SquarePen, Star, Sun, Users, X,
} from 'lucide-react';
import type {
  Account, ArchivedSummary, OverviewCounts, TGCategoryCounts, TGCustomFolder,
  TGListGroupSortMode, TGSenderCategoryFilter,
} from '../../api/client';
import { getProviderDotColor } from '../../components/ProviderBadge';
import { UpdateModal } from '../../components/UpdateModal';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import type { ResolvedTheme, ThemeMode } from '../../theme';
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
  onOpenCompose: () => void;
  onSyncAll: () => void;
  onOpenAddAccount: () => void;
  onOpenSettings: () => void;
  onToggleTheme: () => void;
  onSwitchClassic: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}

export const TelegramChatTopBar: React.FC<TelegramChatTopBarProps> = (props) => {
  const {
    viewMode, category, categoryCounts, folder, customFolders, activeFolderId,
    groupSortMode, viewingArchived, archived, accountScopeId, accounts, counts,
    triageBadgeCount, searchQuery, searchInputRef, syncingAll, sseConnected,
    themeMode, resolvedTheme, onChangeViewMode, onChangeCategory, onChangeFolder,
    onChangeActiveFolder, onChangeGroupSortMode, onOpenCreateFolder, onEditFolder,
    onReorderFolders, onToggleArchivedView, onChangeAccountScope, onSearchChange,
    onSearchEnterFirst, onOpenPalette, onOpenTriage, onOpenCompose, onSyncAll,
    onOpenAddAccount, onOpenSettings, onToggleTheme, onSwitchClassic,
  } = props;

  const { tr, isEn, toggleLang } = useI18n();
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [draggingFolderId, setDraggingFolderId] = useState<number | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<number | null>(null);

  useEffect(() => {
    if (!viewMenuOpen && !moreMenuOpen && !sortMenuOpen) return;
    const closeMenus = () => {
      setViewMenuOpen(false);
      setMoreMenuOpen(false);
      setSortMenuOpen(false);
    };
    window.addEventListener('click', closeMenus);
    window.addEventListener('contextmenu', closeMenus);
    window.addEventListener('scroll', closeMenus, true);
    return () => {
      window.removeEventListener('click', closeMenus);
      window.removeEventListener('contextmenu', closeMenus);
      window.removeEventListener('scroll', closeMenus, true);
    };
  }, [viewMenuOpen, moreMenuOpen, sortMenuOpen]);

  const sysFollowHint = themeMode === 'system' ? tr('（跟随系统）', ' (System)') : '';
  const fullSyncingAcc = accounts.find((a) => a.syncing_full);

  const quickFilters: Array<{
    key: TGFolderFilter;
    label: string;
    badge: number;
    icon: React.ReactNode;
  }> = [
    { key: 'all', label: tr('全部', 'All'), badge: 0, icon: <Inbox className="w-3 h-3" /> },
    { key: 'unread', label: tr('未读', 'Unread'), badge: counts.unread, icon: <Mail className="w-3 h-3" /> },
    { key: 'otp', label: tr('验证码', 'OTP'), badge: counts.otp, icon: <KeyRound className="w-3 h-3" /> },
    { key: 'starred', label: tr('星标', 'Starred'), badge: counts.starred, icon: <Star className="w-3 h-3" /> },
  ];

  const sortOptions: Array<{
    mode: TGListGroupSortMode;
    title: string;
    desc: string;
    icon: React.ReactNode;
  }> = [
    {
      mode: 'time',
      title: tr('按时间自然分段', 'Time Buckets'),
      desc: tr('置顶在先 · 今天 / 昨天 / 本周 / 更早', 'Pinned top · Today / Yesterday / Earlier'),
      icon: <Clock className="w-3.5 h-3.5" />,
    },
    {
      mode: 'scene',
      title: tr('按智能场景折叠分组', 'Smart Scene Groups'),
      desc: tr('自动归为安全接码 / 真人 / 账单 / 开发 / 订阅', 'Collapsible Security, People, Billing, Dev & Promo'),
      icon: <Layers className="w-3.5 h-3.5" />,
    },
    {
      mode: 'unread_first',
      title: tr('未读与星标优先', 'Unread & Starred First'),
      desc: tr('未读待办与星标跟进置顶聚合', 'Keep unread and starred threads on top'),
      icon: <Mail className="w-3.5 h-3.5" />,
    },
    {
      mode: 'volume',
      title: tr('按往来频次排序', 'Message Volume'),
      desc: tr('按总邮件封数从高到低排列，显示封数', 'Rank by total email count descending'),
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

  return (
    <>
      {/* 第一行：紧凑顶栏（左上视图切换器 + 右上核心快捷图标） */}
      <div className="h-13 px-3 flex items-center justify-between gap-2 shrink-0">
        {viewingArchived ? (
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => onToggleArchivedView(false)}
              title={tr('返回会话列表', 'Back to chats')}
              className="p-1.5 -ml-1 rounded-full text-slate-600 dark:text-tg-muted hover:bg-slate-100 dark:hover:bg-tg-hover cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {tr('归档会话夹', 'Archived Chats')}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-tg-subtle tabular-nums">
                {tr(
                  `共 ${archived.thread_count} 个已折叠发件人`,
                  `${archived.thread_count} archived ${archived.thread_count === 1 ? 'sender' : 'senders'}`
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="relative min-w-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMoreMenuOpen(false);
                setSortMenuOpen(false);
                setViewMenuOpen((v) => !v);
              }}
              title={tr('点击切换「发件人对话」或「邮箱频道」视图', 'Switch between Sender Chats and Mailbox Channels')}
              className="flex items-center gap-2.5 py-1 px-1.5 -ml-1.5 rounded-xl hover:bg-slate-100/90 dark:hover:bg-tg-hover transition-colors cursor-pointer min-w-0"
            >
              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-sky-400 to-tg-accent flex items-center justify-center text-white shadow-xs shrink-0">
                <SendBrandIcon />
              </div>
              <div className="min-w-0 text-left">
                <div className="flex items-center gap-1">
                  <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                    {viewMode === 'channel' ? tr('邮箱频道', 'Channels') : 'TeleMail'}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 dark:text-tg-subtle shrink-0" />
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-tg-subtle tabular-nums">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      sseConnected ? 'bg-emerald-500' : 'bg-amber-400 animate-pulse'
                    }`}
                  />
                  <span className="truncate">
                    {!sseConnected
                      ? tr('重连中...', 'Reconnecting...')
                      : fullSyncingAcc
                      ? tr(
                          `全量回填 ${fullSyncingAcc.sync_synced || 0}/${fullSyncingAcc.sync_total || '?'}`,
                          `Backfill ${fullSyncingAcc.sync_synced || 0}/${fullSyncingAcc.sync_total || '?'}`
                        )
                      : tr(`${accounts.length} 邮箱在线`, `${accounts.length} online`)}
                  </span>
                </div>
              </div>
            </button>

            {viewMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-12 z-40 w-52 p-1.5 rounded-2xl bg-white/98 dark:bg-tg-panel-alt/98 backdrop-blur-xl shadow-xl border border-slate-200/80 dark:border-tg-border-strong text-xs tg-pop-in"
              >
                <button
                  type="button"
                  onClick={() => {
                    onChangeViewMode('sender');
                    setViewMenuOpen(false);
                  }}
                  className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    viewMode === 'sender' && !viewingArchived
                      ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-selected dark:text-white font-semibold'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-tg-elevated-alt'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Users className="w-3.5 h-3.5" />
                    <span>{tr('发件人聚合对话', 'Sender Conversations')}</span>
                  </span>
                  <span className="text-[11px] opacity-75 tabular-nums">{categoryCounts.all}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onChangeViewMode('channel');
                    setViewMenuOpen(false);
                  }}
                  className={`w-full mt-0.5 px-3 py-2 rounded-xl flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    viewMode === 'channel'
                      ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-selected dark:text-white font-semibold'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-tg-elevated-alt'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Radio className="w-3.5 h-3.5" />
                    <span>{tr('按收件邮箱频道', 'Mailbox Channels')}</span>
                  </span>
                  <span className="text-[11px] opacity-75 tabular-nums">{accounts.length}</span>
                </button>

                {archived.thread_count > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onChangeViewMode('sender');
                      onToggleArchivedView(true);
                      setViewMenuOpen(false);
                    }}
                    className="w-full mt-1 pt-1.5 border-t border-slate-100 dark:border-tg-border-strong px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-slate-600 dark:text-tg-muted hover:bg-slate-100 dark:hover:bg-tg-elevated-alt cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Archive className="w-3.5 h-3.5" />
                      <span>{tr('归档会话夹', 'Archived Chats')}</span>
                    </span>
                    <span className="text-[11px] tabular-nums">{archived.thread_count}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* 右上精简动作组 */}
        <div className="flex items-center gap-0.5 shrink-0 relative">
          <a
            href="/"
            onClick={onSwitchClassic}
            title={tr('切换到传统三栏邮箱视图', 'Switch to classic 3-pane mail view')}
            aria-label={tr('切换到传统三栏邮箱视图', 'Switch to classic 3-pane mail view')}
            className="p-2 rounded-full text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover transition-colors shrink-0"
          >
            <LayoutPanelLeft className="w-4 h-4" />
          </a>

          <button
            type="button"
            onClick={onOpenTriage}
            title={tr('一分钟快速分拣：清理未读验证码与折叠机器通知', 'One-Minute Quick Triage')}
            className="relative p-2 rounded-full text-slate-500 hover:text-tg-accent-ink hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover transition-colors cursor-pointer"
          >
            <ListChecks className="w-4 h-4" />
            {triageBadgeCount > 0 && (
              <span className="absolute top-1 right-1 min-w-[14px] h-[14px] px-1 rounded-full bg-tg-accent text-white text-[9px] font-bold flex items-center justify-center tabular-nums">
                {triageBadgeCount > 99 ? '99+' : triageBadgeCount}
              </span>
            )}
          </button>

          {!IS_LITE_EDITION && (
            <button
              type="button"
              onClick={onOpenCompose}
              title={tr('通过 SMTP 发起新邮件对话', 'New email message (SMTP)')}
              className="p-2 rounded-full text-tg-accent-ink hover:bg-sky-50 dark:text-tg-accent-soft dark:hover:bg-tg-hover transition-colors cursor-pointer"
            >
              <SquarePen className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={onSyncAll}
            title={tr('立即同步全部邮箱', 'Sync all mailboxes now')}
            className="p-2 rounded-full text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${syncingAll ? 'animate-spin text-tg-accent' : ''}`} />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setViewMenuOpen(false);
              setSortMenuOpen(false);
              setMoreMenuOpen((v) => !v);
            }}
            title={tr('更多工具与设置', 'More tools & settings')}
            aria-label={tr('更多工具与设置', 'More tools & settings')}
            className={`p-2 rounded-full transition-colors cursor-pointer ${
              moreMenuOpen
                ? 'bg-tg-accent/15 text-tg-accent-ink dark:text-tg-accent-soft'
                : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover'
            }`}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {moreMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-11 z-40 w-56 p-1.5 rounded-2xl bg-white/98 dark:bg-tg-panel-alt/98 backdrop-blur-xl shadow-xl border border-slate-200/80 dark:border-tg-border-strong text-xs text-slate-800 dark:text-slate-100 tg-pop-in"
            >
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenAddAccount();
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-tg-elevated-alt cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-tg-accent" />
                <span>{tr('添加或批量导入邮箱', 'Add / Batch-Import Mailboxes')}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleTheme();
                  setMoreMenuOpen(false);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-tg-elevated-alt cursor-pointer"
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
                  <span className="text-[10px] text-slate-400 dark:text-tg-subtle">{tr('自动', 'Auto')}</span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  toggleLang();
                  setMoreMenuOpen(false);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-tg-elevated-alt cursor-pointer"
              >
                <span>{tr('界面语言 (Language)', 'Language (界面语言)')}</span>
                <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-tg-input text-[10px] font-semibold">
                  {isEn ? '中文' : 'EN'}
                </span>
              </button>

              <div className="my-1 border-t border-slate-100 dark:border-tg-border-strong" />

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenSettings();
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-tg-elevated-alt cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5 text-slate-500 dark:text-tg-muted" />
                <span>
                  {IS_LITE_EDITION
                    ? tr('系统设置', 'System Settings')
                    : tr('系统与推送设置', 'System & Push Settings')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  setUpdateModalOpen(true);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-tg-elevated-alt cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-tg-accent" />
                <span>{tr('检查版本更新', 'Check for Updates')}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 第二行：圆角胶囊搜索框（即时过滤 + 右侧 ⌘K 聚光灯入口） */}
      <div className="px-3 pb-2 shrink-0">
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-slate-400 dark:text-tg-faint absolute left-3.5 pointer-events-none" />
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
              }
            }}
            placeholder={tr('过滤会话，或按 ⌘K 全文检索...', 'Filter chats, or press ⌘K to search...')}
            className="w-full pl-9 pr-14 py-1.5 text-xs rounded-full bg-slate-100 dark:bg-tg-input text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint border border-transparent focus:bg-white dark:focus:bg-tg-panel focus:border-tg-accent outline-none transition-all"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              title={tr('清空搜索', 'Clear search')}
              className="absolute right-2.5 text-slate-400 hover:text-slate-600 dark:text-tg-faint dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenPalette}
              title={tr('打开聚光灯全文搜索与快捷跳转面板 (⌘K)', 'Open Spotlight Command & Search Palette (⌘K)')}
              className="absolute right-2 px-1.5 py-0.5 rounded-full bg-white/85 hover:bg-white dark:bg-tg-panel/80 dark:hover:bg-tg-panel text-[10px] font-mono text-slate-500 dark:text-tg-muted shadow-2xs cursor-pointer transition-colors"
            >
              ⌘K
            </button>
          )}
        </div>
      </div>

      {/* 第三行：分类切换 + 分组排序菜单 + 自定义文件夹拖拽轨道 + 状态与多邮箱筛选轨道 */}
      {!viewingArchived && (
        <div className="px-3 pb-2 space-y-1.5 border-b border-slate-200/80 dark:border-tg-canvas shrink-0">
          {viewMode === 'sender' && (
            <div className="flex items-center gap-1.5">
              <div className="flex-1 grid grid-cols-3 p-0.5 rounded-full bg-slate-100 dark:bg-tg-canvas text-xs min-w-0">
                {(
                  [
                    { key: 'all', label: tr('全部', 'All'), count: categoryCounts.all, icon: null },
                    { key: 'people', label: tr('人物', 'People'), count: categoryCounts.people, icon: <Users className="w-3 h-3 shrink-0" /> },
                    { key: 'feeds', label: tr('通知', 'Feeds'), count: categoryCounts.feeds, icon: <Rss className="w-3 h-3 shrink-0" /> },
                  ] as const
                ).map((tab) => {
                  const active = category === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => onChangeCategory(tab.key)}
                      className={`py-1 px-1.5 rounded-full font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                        active
                          ? 'bg-white dark:bg-tg-selected text-tg-accent-ink dark:text-white shadow-2xs'
                          : 'text-slate-500 dark:text-tg-subtle hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      {tab.icon}
                      <span className="truncate">{tab.label}</span>
                      {tab.count > 0 && (
                        <span className="text-[10.5px] opacity-80 tabular-nums">{tab.count}</span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setViewMenuOpen(false);
                    setMoreMenuOpen(false);
                    setSortMenuOpen((v) => !v);
                  }}
                  title={tr(
                    '切换会话列表分组与排序维度（时间 / 智能场景 / 未读优先 / 往来封数）',
                    'Switch chat list grouping & sorting'
                  )}
                  className={`h-7 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                    groupSortMode !== 'time'
                      ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-selected dark:text-white'
                      : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-tg-canvas dark:hover:bg-tg-surface text-slate-600 dark:text-tg-muted'
                  }`}
                >
                  {groupSortMode === 'scene' ? (
                    <Layers className="w-3 h-3 shrink-0" />
                  ) : (
                    <ArrowUpDown className="w-3 h-3 shrink-0" />
                  )}
                  <span>
                    {groupSortMode === 'scene'
                      ? tr('场景', 'Scenes')
                      : groupSortMode === 'unread_first'
                      ? tr('未读', 'Unread')
                      : groupSortMode === 'volume'
                      ? tr('频次', 'Volume')
                      : tr('时间', 'Time')}
                  </span>
                </button>

                {sortMenuOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute right-0 top-8 z-40 w-60 p-1.5 rounded-2xl bg-white/98 dark:bg-tg-panel-alt/98 backdrop-blur-xl shadow-xl border border-slate-200/80 dark:border-tg-border-strong text-xs tg-pop-in"
                  >
                    <div className="px-2.5 py-1 text-[10.5px] font-semibold text-slate-400 dark:text-tg-subtle">
                      {tr('列表组织与排序维度', 'Group & Sort Chats By')}
                    </div>
                    {sortOptions.map((opt) => {
                      const active = groupSortMode === opt.mode;
                      return (
                        <button
                          key={opt.mode}
                          type="button"
                          onClick={() => {
                            onChangeGroupSortMode(opt.mode);
                            setSortMenuOpen(false);
                          }}
                          className={`w-full mt-0.5 px-2.5 py-2 rounded-xl flex items-start gap-2.5 text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-selected dark:text-white'
                              : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-tg-elevated-alt'
                          }`}
                        >
                          <span className="mt-0.5 shrink-0">{opt.icon}</span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-1 font-semibold">
                              <span>{opt.title}</span>
                              {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                            </span>
                            <span className="block text-[10.5px] opacity-75 mt-0.5 leading-snug">{opt.desc}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 原生 TG 自定义会话文件夹拖拽轨道（右侧柔和渐隐） */}
          {viewMode === 'sender' && customFolders.length > 0 && (
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar tg-scroll-fade-right pt-0.5 pr-3">
              <button
                type="button"
                onClick={() => onChangeActiveFolder(0)}
                className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                  activeFolderId === 0
                    ? 'bg-tg-accent text-white shadow-2xs'
                    : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-tg-canvas dark:hover:bg-tg-surface text-slate-600 dark:text-tg-muted'
                }`}
              >
                <Folder className="w-3 h-3" />
                <span>{tr('全部会话', 'All Chats')}</span>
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
                        ? tr(`${cf.name} · 按住拖拽可调整标签顺序，右键可编辑规则`, `${cf.name} · Drag to reorder, right-click to edit`)
                        : tr(`${cf.name} · 右键可编辑规则`, `${cf.name} · Right-click to edit`)
                    }
                    className={`shrink-0 inline-flex items-center rounded-full text-[11px] font-medium transition-all ${
                      isDragging ? 'opacity-55 scale-95' : ''
                    } ${
                      isDragOver
                        ? 'ring-2 ring-tg-accent ring-offset-1 ring-offset-white dark:ring-offset-tg-panel'
                        : ''
                    } ${
                      isActive
                        ? st.activePill
                        : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-tg-canvas dark:hover:bg-tg-surface text-slate-700 dark:text-tg-muted'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onChangeActiveFolder(isActive ? 0 : cf.id)}
                      className="inline-flex items-center gap-1 pl-2.5 pr-2 py-1 cursor-pointer"
                    >
                      {renderTGFolderIcon(cf.icon, `w-3 h-3 ${isActive ? 'text-white' : st.idleIcon}`)}
                      <span className="max-w-[104px] truncate">{cf.name}</span>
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
                        title={tr('编辑或删除此文件夹（右键任意文件夹也可编辑）', 'Edit or delete folder')}
                        className="pr-2 pl-0.5 py-1 text-white/80 hover:text-white cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={() => onOpenCreateFolder()}
                title={tr('新建自定义会话文件夹', 'New custom chat folder')}
                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border border-dashed border-slate-300 hover:border-tg-accent text-slate-500 hover:text-tg-accent-ink dark:border-tg-border-strong dark:text-tg-muted dark:hover:text-tg-accent-soft transition-colors cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>{tr('文件夹', 'Folder')}</span>
              </button>
            </div>
          )}

          {/* 状态筛选 + 多邮箱胶囊轨道（右侧柔和渐隐 + 复用 getProviderDotColor） */}
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar tg-scroll-fade-right py-0.5 pr-3">
            {quickFilters.map((f) => {
              const active = folder === f.key;
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => onChangeFolder(f.key)}
                  className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-tg-accent text-white shadow-2xs'
                      : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-tg-canvas dark:hover:bg-tg-surface text-slate-600 dark:text-tg-muted'
                  }`}
                >
                  {f.icon}
                  <span>{f.label}</span>
                  {f.badge > 0 && (
                    <span
                      className={`px-1 rounded-full text-[10px] font-semibold leading-3.5 tabular-nums ${
                        active
                          ? 'bg-white/25 text-white'
                          : 'bg-tg-accent/15 text-tg-accent-ink dark:bg-tg-elevated dark:text-tg-accent-soft'
                      }`}
                    >
                      {f.badge > 99 ? '99+' : f.badge}
                    </span>
                  )}
                </button>
              );
            })}

            {viewMode === 'sender' && customFolders.length === 0 && (
              <button
                type="button"
                onClick={() => onOpenCreateFolder()}
                title={tr('创建 Telegram 自定义会话文件夹（如工作客户 / 财务发票）', 'Create custom Telegram chat folder')}
                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border border-dashed border-slate-300/90 hover:border-tg-accent text-slate-500 hover:text-tg-accent-ink dark:border-tg-border-strong dark:text-tg-muted dark:hover:text-tg-accent-soft transition-colors cursor-pointer"
              >
                <FolderPlus className="w-3 h-3" />
                <span>{tr('文件夹', 'Folder')}</span>
              </button>
            )}

            {viewMode === 'sender' && accounts.length > 1 && (
              <>
                <span className="w-px h-3.5 bg-slate-200 dark:bg-tg-elevated mx-0.5 shrink-0" />
                {accounts.map((acc) => {
                  const isScoped = accountScopeId === acc.id;
                  const shortLabel = acc.display_name || acc.email.split('@')[0] || acc.email;
                  const dotCls = acc.status === 'error' ? 'bg-rose-500' : getProviderDotColor(acc.provider);
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => onChangeAccountScope(isScoped ? 0 : acc.id)}
                      title={`${acc.email}${acc.status === 'error' && acc.last_error ? ` · ${acc.last_error}` : ''}`}
                      className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer max-w-[148px] ${
                        isScoped
                          ? 'bg-tg-accent text-white shadow-2xs'
                          : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-tg-canvas dark:hover:bg-tg-surface text-slate-600 dark:text-tg-muted'
                      }`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${isScoped ? 'bg-white' : dotCls}`} />
                      <span className="truncate">{shortLabel}</span>
                      {acc.status === 'error' && !isScoped && (
                        <AlertCircle className="w-3 h-3 text-rose-500 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}

      <UpdateModal open={updateModalOpen} onClose={() => setUpdateModalOpen(false)} />
    </>
  );
};

const SendBrandIcon: React.FC = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className="w-4 h-4 -ml-0.5 translate-y-[0.5px]"
  >
    <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
    <path d="m21.854 2.147-10.94 10.939" />
  </svg>
);
