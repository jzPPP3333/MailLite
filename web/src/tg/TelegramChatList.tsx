import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  MoreHorizontal,
  Copy,
  Check,
  Inbox,
  Mail,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  ListChecks,
  Rss,
  RotateCcw,
  Download,
  Folder,
  FolderPlus,
  Layers,
  ArrowUpDown,
  Receipt,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  copyText,
  type Account,
  type ArchivedSummary,
  type ChannelThread,
  type OTPBotSummary,
  type OverviewCounts,
  type SenderThread,
  type TGCategoryCounts,
  type TGCustomFolder,
  type TGListGroupSortMode,
  type TGPrefAction,
  type TGSceneKey,
  type TGSenderCategoryFilter,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import { UpdateModal } from '../components/UpdateModal';
import type { ResolvedTheme, ThemeMode } from '../theme';
import { renderTGFolderIcon } from './TelegramFolderModal';
import {
  TG_SCENE_ORDER,
  cleanPreviewText,
  formatSceneLabel,
  formatSceneShortLabel,
  formatTGChatListTime,
  formatTimeBucketLabel,
  getAvatarGradient,
  getAvatarInitials,
  getFolderColorStyles,
  getThreadTimeBucket,
  inferLocalSenderCategory,
  inferLocalSenderScene,
} from './tgUtils';

export type TGViewMode = 'sender' | 'channel';
export type TGFolderFilter = 'all' | 'unread' | 'otp' | 'starred';

export type ActiveChatTarget =
  | { kind: 'otp_bot' }
  | {
      kind: 'sender';
      senderKey: string;
      senderName: string;
      senderAddress: string;
    }
  | { kind: 'channel'; accountId: number };

interface ContextMenuState {
  x: number;
  y: number;
  thread: SenderThread;
}

interface TelegramChatListProps {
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
  senders: SenderThread[];
  pinnedSenders: SenderThread[];
  channels: ChannelThread[];
  otpBot: OTPBotSummary;
  triageBadgeCount: number;
  activeChat: ActiveChatTarget | null;
  searchQuery: string;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  loading: boolean;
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
  onToggleFolderMembership: (folderId: number, senderKey: string) => void;
  onToggleArchivedView: (open: boolean) => void;
  onChangeAccountScope: (accountId: number) => void;
  onSearchChange: (q: string) => void;
  onSearchEnterFirst: () => void;
  onOpenPalette: () => void;
  onOpenTriage: () => void;
  onSelectChat: (chat: ActiveChatTarget) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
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
  category,
  categoryCounts,
  folder,
  customFolders,
  activeFolderId,
  groupSortMode,
  viewingArchived,
  archived,
  accountScopeId,
  accounts,
  counts,
  senders,
  pinnedSenders,
  channels,
  otpBot,
  triageBadgeCount,
  activeChat,
  searchQuery,
  searchInputRef,
  loading,
  syncingAll,
  sseConnected,
  themeMode,
  resolvedTheme,
  onChangeViewMode,
  onChangeCategory,
  onChangeFolder,
  onChangeActiveFolder,
  onChangeGroupSortMode,
  onOpenCreateFolder,
  onEditFolder,
  onReorderFolders,
  onToggleFolderMembership,
  onToggleArchivedView,
  onChangeAccountScope,
  onSearchChange,
  onSearchEnterFirst,
  onOpenPalette,
  onOpenTriage,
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
  const { tr, isEn, toggleLang } = useI18n();
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [copiedBotOTP, setCopiedBotOTP] = useState(false);
  const [draggingFolderId, setDraggingFolderId] = useState<number | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<number | null>(null);
  const [collapsedScenes, setCollapsedScenes] = useState<
    Record<string, boolean>
  >(() => {
    try {
      const raw = localStorage.getItem('mh_tg_collapsed_scenes');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  // 移动端行左滑手势状态
  const [swipedKey, setSwipedKey] = useState<string | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; key: string } | null>(
    null
  );

  const toggleSceneCollapse = (scene: TGSceneKey) => {
    setCollapsedScenes((prev) => {
      const next = { ...prev, [scene]: !prev[scene] };
      try {
        localStorage.setItem('mh_tg_collapsed_scenes', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleQuickCopyBotOTP = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!otpBot.last_otp_code) return;
    await copyText(otpBot.last_otp_code);
    setCopiedBotOTP(true);
    setTimeout(() => setCopiedBotOTP(false), 1800);
  };

  useEffect(() => {
    if (!ctxMenu && !viewMenuOpen && !moreMenuOpen && !sortMenuOpen) return;
    const closeAll = () => {
      setCtxMenu(null);
      setViewMenuOpen(false);
      setMoreMenuOpen(false);
      setSortMenuOpen(false);
    };
    window.addEventListener('click', closeAll);
    window.addEventListener('scroll', closeAll, true);
    return () => {
      window.removeEventListener('click', closeAll);
      window.removeEventListener('scroll', closeAll, true);
    };
  }, [ctxMenu, viewMenuOpen, moreMenuOpen, sortMenuOpen]);

  const openContextMenu = (e: React.MouseEvent, thread: SenderThread) => {
    e.preventDefault();
    e.stopPropagation();
    setViewMenuOpen(false);
    setMoreMenuOpen(false);
    setSortMenuOpen(false);
    const x = Math.min(e.clientX, window.innerWidth - 236);
    const y = Math.max(12, Math.min(e.clientY, window.innerHeight - 380));
    setCtxMenu({ x, y, thread });
  };

  const sysFollowHint =
    themeMode === 'system' ? tr('（跟随系统）', ' (System)') : '';
  const [updateModalOpen, setUpdateModalOpen] = useState(false);

  const quickFilters: Array<{
    key: TGFolderFilter;
    label: string;
    badge: number;
    icon: React.ReactNode;
  }> = [
    {
      key: 'all',
      label: tr('全部', 'All'),
      badge: 0,
      icon: <Inbox className="w-3 h-3" />,
    },
    {
      key: 'unread',
      label: tr('未读', 'Unread'),
      badge: counts.unread,
      icon: <Mail className="w-3 h-3" />,
    },
    {
      key: 'otp',
      label: tr('验证码', 'OTP'),
      badge: counts.otp,
      icon: <KeyRound className="w-3 h-3" />,
    },
    {
      key: 'starred',
      label: tr('星标', 'Starred'),
      badge: counts.starred,
      icon: <Star className="w-3 h-3" />,
    },
  ];

  const showPinnedRail =
    !viewingArchived &&
    !searchQuery.trim() &&
    activeFolderId === 0 &&
    (otpBot.total_count > 0 ||
      (viewMode === 'sender' && pinnedSenders.length > 0));

  const showArchiveBanner =
    viewMode === 'sender' &&
    !viewingArchived &&
    !searchQuery.trim() &&
    activeFolderId === 0 &&
    folder === 'all' &&
    category === 'all' &&
    archived.thread_count > 0;

  const isOTPBotSelected = activeChat?.kind === 'otp_bot';
  const fullSyncingAcc = accounts.find((a) => a.syncing_full);

  const folderMap = useMemo(() => {
    const m = new Map<number, TGCustomFolder>();
    for (const f of customFolders) {
      m.set(f.id, f);
    }
    return m;
  }, [customFolders]);

  const resolveThreadScene = (item: SenderThread): TGSceneKey => {
    const cat =
      item.category ||
      inferLocalSenderCategory(
        item.sender_address,
        item.sender_key,
        item.category_override,
        item.otp_count,
        Boolean(item.last_verify_url),
        item.outbound_count || 0
      );
    return (
      item.scene ||
      inferLocalSenderScene(
        item.sender_address,
        item.sender_key,
        item.sender_name,
        item.last_subject,
        cat,
        item.scene_override,
        item.otp_count,
        Boolean(item.last_verify_url)
      )
    );
  };

  // 计算带时间分段锚点的列表渲染流（默认 time 模式）
  const senderRowsWithBuckets = useMemo(() => {
    return senders.map((item, idx) => {
      const bucket = getThreadTimeBucket(item.last_received_at);
      const prev = idx > 0 ? senders[idx - 1] : null;
      const prevBucket = prev
        ? getThreadTimeBucket(prev.last_received_at)
        : null;
      const showBucketHeader =
        !item.is_pinned && (prev?.is_pinned || bucket !== prevBucket);
      return { item, bucket, showBucketHeader };
    });
  }, [senders]);

  // 计算智能场景 5 大可折叠分组（scene 模式）
  const sceneGroups = useMemo(() => {
    if (groupSortMode !== 'scene') return [];
    const buckets = new Map<TGSceneKey, SenderThread[]>();
    for (const sc of TG_SCENE_ORDER) {
      buckets.set(sc, []);
    }
    for (const item of senders) {
      const sc = resolveThreadScene(item);
      buckets.get(sc)?.push(item);
    }
    return TG_SCENE_ORDER.map((sc) => {
      const items = buckets.get(sc) || [];
      const unreadTotal = items.reduce((sum, x) => sum + (x.unread_count || 0), 0);
      return {
        scene: sc,
        items,
        unreadTotal,
        collapsed: Boolean(collapsedScenes[sc]),
      };
    }).filter((g) => g.items.length > 0);
  }, [senders, groupSortMode, collapsedScenes]);

  // 计算未读与星标优先分段头（unread_first 模式）
  const unreadFirstRows = useMemo(() => {
    if (groupSortMode !== 'unread_first') return [];
    const tierOf = (t: SenderThread): 'unread' | 'starred' | 'read' => {
      if (t.unread_count > 0) return 'unread';
      if (t.starred_count > 0) return 'starred';
      return 'read';
    };
    return senders.map((item, idx) => {
      const tier = tierOf(item);
      const prevTier = idx > 0 ? tierOf(senders[idx - 1]) : null;
      return {
        item,
        tier,
        showTierHeader: tier !== prevTier,
      };
    });
  }, [senders, groupSortMode]);

  const ctxResolvedCat = useMemo(() => {
    if (!ctxMenu) return 'people';
    const t = ctxMenu.thread;
    return (
      t.category ||
      inferLocalSenderCategory(
        t.sender_address,
        t.sender_key,
        t.category_override,
        t.otp_count,
        Boolean(t.last_verify_url),
        t.outbound_count || 0
      )
    );
  }, [ctxMenu]);

  const ctxResolvedScene = useMemo<TGSceneKey>(() => {
    if (!ctxMenu) return 'people';
    return resolveThreadScene(ctxMenu.thread);
  }, [ctxMenu]);

  const renderSceneIcon = (
    scene: TGSceneKey,
    className = 'w-3.5 h-3.5 shrink-0'
  ) => {
    switch (scene) {
      case 'security':
        return <ShieldCheck className={`${className} text-emerald-500`} />;
      case 'people':
        return <Users className={`${className} text-[#3390ec]`} />;
      case 'billing':
        return <Receipt className={`${className} text-amber-500`} />;
      case 'dev':
        return <Code2 className={`${className} text-violet-500`} />;
      default:
        return <Sparkles className={`${className} text-cyan-500`} />;
    }
  };

  const renderSenderRow = (item: SenderThread) => {
    const selected =
      activeChat?.kind === 'sender' &&
      activeChat.senderKey === item.sender_key;
    const grad = getAvatarGradient(item.sender_key);
    const initials = getAvatarInitials(item.sender_name, item.sender_address);
    const cat =
      item.category ||
      inferLocalSenderCategory(
        item.sender_address,
        item.sender_key,
        item.category_override,
        item.otp_count,
        Boolean(item.last_verify_url),
        item.outbound_count || 0
      );
    const isSwiped = swipedKey === item.sender_key;
    const primaryFolder =
      activeFolderId === 0 && item.folder_ids && item.folder_ids.length > 0
        ? folderMap.get(item.folder_ids[0])
        : undefined;

    return (
      <div key={item.sender_key} className="relative overflow-hidden rounded-xl">
        {/* 移动端左滑露出的快捷动作底栏 */}
        {isSwiped && (
          <div className="absolute inset-y-0 right-0 flex items-center gap-1 pr-1 z-10 md:hidden">
            {item.unread_count > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onMarkSenderRead(item.sender_key);
                  setSwipedKey(null);
                }}
                className="h-11 px-2.5 rounded-lg bg-[#3390ec] text-white text-[11px] font-semibold flex flex-col items-center justify-center cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{tr('已读', 'Read')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onPrefAction(item.sender_key, item.is_pinned ? 'unpin' : 'pin');
                setSwipedKey(null);
              }}
              className="h-11 px-2.5 rounded-lg bg-amber-500 text-white text-[11px] font-semibold flex flex-col items-center justify-center cursor-pointer"
            >
              <Pin className="w-3.5 h-3.5" />
              <span>
                {item.is_pinned ? tr('取置', 'Unpin') : tr('置顶', 'Pin')}
              </span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onPrefAction(
                  item.sender_key,
                  item.is_archived ? 'unarchive' : 'archive'
                );
                setSwipedKey(null);
              }}
              className="h-11 px-2.5 rounded-lg bg-slate-600 text-white text-[11px] font-semibold flex flex-col items-center justify-center cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>
                {item.is_archived
                  ? tr('还原', 'Restore')
                  : tr('归档', 'Archive')}
              </span>
            </button>
          </div>
        )}

        <div
          data-tg-selected={selected ? '1' : undefined}
          onContextMenu={(e) => openContextMenu(e, item)}
          onTouchStart={(e) => {
            const t = e.touches[0];
            touchStartRef.current = {
              x: t.clientX,
              y: t.clientY,
              key: item.sender_key,
            };
          }}
          onTouchEnd={(e) => {
            const start = touchStartRef.current;
            if (!start || start.key !== item.sender_key) return;
            const end = e.changedTouches[0];
            const dx = end.clientX - start.x;
            const dy = Math.abs(end.clientY - start.y);
            if (dy < 30 && dx < -48) {
              setSwipedKey(item.sender_key);
            } else if (dy < 30 && dx > 36 && isSwiped) {
              setSwipedKey(null);
            }
          }}
          onClick={() => {
            if (isSwiped) {
              setSwipedKey(null);
              return;
            }
            onSelectChat({
              kind: 'sender',
              senderKey: item.sender_key,
              senderName: item.sender_name,
              senderAddress: item.sender_address,
            });
          }}
          className={`group flex items-center gap-3 px-2.5 py-2 rounded-xl cursor-pointer transition-all ${
            isSwiped ? '-translate-x-36 md:translate-x-0' : ''
          } ${
            selected
              ? 'bg-[#3390ec] dark:bg-[#2b5278] text-white'
              : 'hover:bg-slate-100/90 dark:hover:bg-[#202b36]'
          }`}
        >
          {/* 语义化头像：人物用圆形，机器通知用圆角方形 */}
          <div
            className={`w-11 h-11 ${
              cat === 'feeds' ? 'rounded-2xl' : 'rounded-full'
            } bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-sm shadow-2xs shrink-0`}
          >
            {initials}
          </div>

          <div className="min-w-0 flex-1">
            {/* 第一行：联系人名 + 文件夹徽标/状态图标 + 时间 / 悬停即刻操作条 */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 min-w-0">
                <span
                  className={`text-[13.5px] truncate ${
                    item.unread_count > 0 ? 'font-bold' : 'font-semibold'
                  } ${
                    selected
                      ? 'text-white'
                      : 'text-slate-900 dark:text-[#f5f5f5]'
                  }`}
                >
                  {item.sender_name}
                </span>
                {primaryFolder && (
                  <span
                    className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[9.5px] font-medium max-w-[78px] ${
                      selected
                        ? 'bg-white/20 text-white'
                        : getFolderColorStyles(primaryFolder.color).miniTag
                    }`}
                  >
                    {renderTGFolderIcon(primaryFolder.icon, 'w-2.5 h-2.5')}
                    <span className="truncate">{primaryFolder.name}</span>
                  </span>
                )}
                {item.is_muted && (
                  <BellOff
                    className={`w-3 h-3 shrink-0 ${
                      selected
                        ? 'text-white/75'
                        : 'text-slate-400 dark:text-[#6c7883]'
                    }`}
                  />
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
                {/* 默认展示置顶小钉与时间 */}
                <div className="flex group-hover:hidden items-center gap-1">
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
                    className={`text-[11px] tabular-nums ${
                      selected
                        ? 'text-white/90'
                        : item.unread_count > 0
                        ? 'text-[#3390ec] dark:text-[#6ab2f2] font-semibold'
                        : 'text-slate-400 dark:text-[#6c7883]'
                    }`}
                  >
                    {formatTGChatListTime(item.last_received_at)}
                  </span>
                </div>

                {/* 悬停单行即刻操作（无需点开菜单，一键已读 / 置顶 / 归档） */}
                <div className="hidden group-hover:flex items-center gap-0.5 -my-0.5">
                  {item.unread_count > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onMarkSenderRead(item.sender_key);
                      }}
                      title={tr('标为已读', 'Mark as read')}
                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                        selected
                          ? 'hover:bg-white/20 text-white'
                          : 'hover:bg-slate-200/90 dark:hover:bg-[#2c3a48] text-[#3390ec] dark:text-[#6ab2f2]'
                      }`}
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPrefAction(
                        item.sender_key,
                        item.is_pinned ? 'unpin' : 'pin'
                      );
                    }}
                    title={
                      item.is_pinned
                        ? tr('取消置顶', 'Unpin')
                        : tr('置顶会话', 'Pin chat')
                    }
                    className={`p-1 rounded-md transition-colors cursor-pointer ${
                      selected
                        ? 'hover:bg-white/20 text-white'
                        : 'hover:bg-slate-200/90 dark:hover:bg-[#2c3a48] text-slate-500 hover:text-slate-900 dark:text-[#8fa2b7] dark:hover:text-white'
                    }`}
                  >
                    {item.is_pinned ? (
                      <PinOff className="w-3.5 h-3.5" />
                    ) : (
                      <Pin className="w-3.5 h-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPrefAction(
                        item.sender_key,
                        item.is_archived ? 'unarchive' : 'archive'
                      );
                    }}
                    title={
                      item.is_archived
                        ? tr('移出归档', 'Unarchive')
                        : tr('归档折叠', 'Archive')
                    }
                    className={`p-1 rounded-md transition-colors cursor-pointer ${
                      selected
                        ? 'hover:bg-white/20 text-white'
                        : 'hover:bg-slate-200/90 dark:hover:bg-[#2c3a48] text-slate-500 hover:text-slate-900 dark:text-[#8fa2b7] dark:hover:text-white'
                    }`}
                  >
                    {item.is_archived ? (
                      <ArchiveRestore className="w-3.5 h-3.5" />
                    ) : (
                      <Archive className="w-3.5 h-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={(e) => openContextMenu(e, item)}
                    title={tr('更多选项', 'More options')}
                    className={`p-1 rounded-md transition-colors cursor-pointer ${
                      selected
                        ? 'hover:bg-white/20 text-white'
                        : 'hover:bg-slate-200/90 dark:hover:bg-[#2c3a48] text-slate-500 hover:text-slate-900 dark:text-[#8fa2b7] dark:hover:text-white'
                    }`}
                  >
                    <MoreVertical className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* 第二行：消息摘要 + 频次徽标 / 跨邮箱徽标 / 未读角标 */}
            <div className="mt-0.5 flex items-center justify-between gap-2">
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
                    className={`font-mono font-semibold shrink-0 tabular-nums ${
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
                {groupSortMode === 'volume' && (
                  <span
                    title={tr(
                      `历史往来邮件共 ${item.total_count} 封`,
                      `${item.total_count} total messages`
                    )}
                    className={`shrink-0 text-[10px] px-1.5 py-0.2 rounded-full font-semibold tabular-nums ${
                      selected
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-100 dark:bg-[#243447] text-slate-600 dark:text-[#9ab1c7]'
                    }`}
                  >
                    {tr(`${item.total_count} 封`, `${item.total_count} msgs`)}
                  </span>
                )}

                {accounts.length > 1 &&
                  accountScopeId === 0 &&
                  (item.account_count || 0) > 1 && (
                    <span
                      title={tr(
                        `此发件人横跨你的 ${item.account_count} 个收件邮箱 · 最近收件: ${item.last_account_email}`,
                        `Across ${item.account_count} of your mailboxes · Latest: ${item.last_account_email}`
                      )}
                      className={`shrink-0 text-[10px] px-1.5 py-0.2 rounded font-medium tabular-nums ${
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
                    className={`shrink-0 min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-semibold flex items-center justify-center tabular-nums ${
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
                  !(accountScopeId === 0 && (item.account_count || 0) > 1) && (
                    <span
                      data-allhub-sender-account={item.last_account_email}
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
      </div>
    );
  };

  return (
    <aside className="w-full md:w-[356px] lg:w-[384px] shrink-0 h-full bg-white dark:bg-[#17212b] border-r border-slate-200 dark:border-[#0e1621] flex flex-col select-none relative safe-area-top">
      {/* 第一行：紧凑顶栏（左上视图切换器 + 右上核心快捷图标） */}
      <div className="h-13 px-3 flex items-center justify-between gap-2 shrink-0">
        {viewingArchived ? (
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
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
              <div className="text-[11px] text-slate-500 dark:text-[#7f91a4] tabular-nums">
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
          <div className="relative min-w-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMoreMenuOpen(false);
                setViewMenuOpen((v) => !v);
              }}
              title={tr(
                '点击切换「发件人对话」或「邮箱频道」视图',
                'Switch between Sender Chats and Mailbox Channels'
              )}
              className="flex items-center gap-2.5 py-1 px-1.5 -ml-1.5 rounded-xl hover:bg-slate-100/90 dark:hover:bg-[#232e3c] transition-colors cursor-pointer min-w-0"
            >
              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#37aee2] to-[#1e96c8] flex items-center justify-center text-white shadow-xs shrink-0">
                <Send className="w-4 h-4 -ml-0.5 translate-y-[0.5px]" />
              </div>
              <div className="min-w-0 text-left">
                <div className="flex items-center gap-1">
                  <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                    {viewMode === 'channel'
                      ? tr('邮箱频道', 'Channels')
                      : 'TeleMail'}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 dark:text-[#7f91a4] shrink-0" />
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-[#7f91a4] tabular-nums">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      sseConnected
                        ? 'bg-emerald-500'
                        : 'bg-amber-400 animate-pulse'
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
            </button>

            {/* 左上角视图模式切换浮层 */}
            {viewMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-12 z-40 w-52 p-1.5 rounded-2xl bg-white/98 dark:bg-[#1f2c3a]/98 backdrop-blur-xl shadow-xl border border-slate-200/80 dark:border-[#2e3f52] text-xs tg-pop-in"
              >
                <button
                  type="button"
                  onClick={() => {
                    onChangeViewMode('sender');
                    setViewMenuOpen(false);
                  }}
                  className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    viewMode === 'sender' && !viewingArchived
                      ? 'bg-[#3390ec]/12 text-[#2481cc] dark:bg-[#2b5278] dark:text-white font-semibold'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#283747]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Users className="w-3.5 h-3.5" />
                    <span>{tr('发件人聚合对话', 'Sender Conversations')}</span>
                  </span>
                  <span className="text-[11px] opacity-75 tabular-nums">
                    {categoryCounts.all}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onChangeViewMode('channel');
                    setViewMenuOpen(false);
                  }}
                  className={`w-full mt-0.5 px-3 py-2 rounded-xl flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    viewMode === 'channel'
                      ? 'bg-[#3390ec]/12 text-[#2481cc] dark:bg-[#2b5278] dark:text-white font-semibold'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#283747]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Radio className="w-3.5 h-3.5" />
                    <span>{tr('按收件邮箱频道', 'Mailbox Channels')}</span>
                  </span>
                  <span className="text-[11px] opacity-75 tabular-nums">
                    {accounts.length}
                  </span>
                </button>

                {archived.thread_count > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onChangeViewMode('sender');
                      onToggleArchivedView(true);
                      setViewMenuOpen(false);
                    }}
                    className="w-full mt-1 pt-1.5 border-t border-slate-100 dark:border-[#2c3d4f] px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-slate-600 dark:text-[#9ab1c7] hover:bg-slate-100 dark:hover:bg-[#283747] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Archive className="w-3.5 h-3.5" />
                      <span>{tr('归档会话夹', 'Archived Chats')}</span>
                    </span>
                    <span className="text-[11px] tabular-nums">
                      {archived.thread_count}
                    </span>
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
            title={tr(
              '切换到传统三栏邮箱视图',
              'Switch to classic 3-pane mail view'
            )}
            aria-label={tr(
              '切换到传统三栏邮箱视图',
              'Switch to classic 3-pane mail view'
            )}
            className="p-2 rounded-full text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c] transition-colors shrink-0"
          >
            <LayoutPanelLeft className="w-4 h-4" />
          </a>
          <button
            type="button"
            onClick={onOpenTriage}
            title={tr(
              '一分钟快速分拣：清理未读验证码与折叠机器通知',
              'One-Minute Quick Triage'
            )}
            className="relative p-2 rounded-full text-slate-500 hover:text-[#2481cc] hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
          >
            <ListChecks className="w-4 h-4" />
            {triageBadgeCount > 0 && (
              <span className="absolute top-1 right-1 min-w-[14px] h-[14px] px-1 rounded-full bg-[#3390ec] text-white text-[9px] font-bold flex items-center justify-center tabular-nums">
                {triageBadgeCount > 99 ? '99+' : triageBadgeCount}
              </span>
            )}
          </button>

          {!IS_LITE_EDITION && (
            <button
              type="button"
              onClick={onOpenCompose}
              title={tr('通过 SMTP 发起新邮件对话', 'New email message (SMTP)')}
              className="p-2 rounded-full text-[#2481cc] hover:bg-sky-50 dark:text-[#6ab2f2] dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
            >
              <SquarePen className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={onSyncAll}
            title={tr('立即同步全部邮箱', 'Sync all mailboxes now')}
            className="p-2 rounded-full text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${
                syncingAll ? 'animate-spin text-[#3390ec]' : ''
              }`}
            />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setViewMenuOpen(false);
              setMoreMenuOpen((v) => !v);
            }}
            title={tr('更多工具与设置', 'More tools & settings')}
            aria-label={tr('更多工具与设置', 'More tools & settings')}
            className={`p-2 rounded-full transition-colors cursor-pointer ${
              moreMenuOpen
                ? 'bg-[#3390ec]/15 text-[#2481cc] dark:text-[#6ab2f2]'
                : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:text-white dark:hover:bg-[#232e3c]'
            }`}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {/* 右上角收纳式全局菜单（释放顶栏拥挤空间） */}
          {moreMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-11 z-40 w-56 p-1.5 rounded-2xl bg-white/98 dark:bg-[#1f2c3a]/98 backdrop-blur-xl shadow-xl border border-slate-200/80 dark:border-[#2e3f52] text-xs text-slate-800 dark:text-slate-100 tg-pop-in"
            >
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenAddAccount();
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#283747] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-[#3390ec]" />
                <span>
                  {tr('添加或批量导入邮箱', 'Add / Batch-Import Mailboxes')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onToggleTheme();
                  setMoreMenuOpen(false);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-[#283747] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  {resolvedTheme === 'dark' ? (
                    <Sun className="w-3.5 h-3.5 text-amber-400" />
                  ) : (
                    <Moon className="w-3.5 h-3.5 text-[#3390ec]" />
                  )}
                  <span>
                    {resolvedTheme === 'dark'
                      ? tr('切换日间模式', 'Light Mode')
                      : tr('切换夜间模式', 'Dark Mode')}
                  </span>
                </span>
                {sysFollowHint && (
                  <span className="text-[10px] text-slate-400 dark:text-[#7f91a4]">
                    {tr('自动', 'Auto')}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  toggleLang();
                  setMoreMenuOpen(false);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-[#283747] cursor-pointer"
              >
                <span>{tr('界面语言 (Language)', 'Language (界面语言)')}</span>
                <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#242f3d] text-[10px] font-semibold">
                  {isEn ? '中文' : 'EN'}
                </span>
              </button>

              <div className="my-1 border-t border-slate-100 dark:border-[#2c3d4f]" />

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenSettings();
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#283747] cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5 text-slate-500 dark:text-[#8fa2b7]" />
                <span>{tr('系统与推送设置', 'System & Push Settings')}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  setUpdateModalOpen(true);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#283747] cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#3390ec]" />
                <span>{tr('检查版本更新', 'Check for Updates')}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 第二行：圆角胶囊搜索框（支持即时过滤 + 右侧 ⌘K 呼出聚光灯全文搜索） */}
      <div className="px-3 pb-2 shrink-0">
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-slate-400 dark:text-[#6c7883] absolute left-3.5 pointer-events-none" />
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
              '过滤会话，或按 ⌘K 全文检索...',
              'Filter chats, or press ⌘K to search...'
            )}
            className="w-full pl-9 pr-14 py-1.5 text-xs rounded-full bg-[#f1f3f5] dark:bg-[#242f3d] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#6c7883] border border-transparent focus:bg-white dark:focus:bg-[#17212b] focus:border-[#3390ec] outline-none transition-all"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              title={tr('清空搜索', 'Clear search')}
              className="absolute right-2.5 text-slate-400 hover:text-slate-600 dark:text-[#6c7883] dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenPalette}
              title={tr(
                '打开聚光灯全文搜索与快捷跳转面板 (⌘K)',
                'Open Spotlight Command & Search Palette (⌘K)'
              )}
              className="absolute right-2 px-1.5 py-0.5 rounded-full bg-white/85 hover:bg-white dark:bg-[#17212b]/80 dark:hover:bg-[#17212b] text-[10px] font-mono text-slate-500 dark:text-[#8fa2b7] shadow-2xs cursor-pointer transition-colors"
            >
              ⌘K
            </button>
          )}
        </div>
      </div>

      {/* 第三行：「全部 | 人物 | 通知」智能分流分段器 + 多维分组/排序切换器 + 原生 TG 自定义文件夹栏 */}
      {!viewingArchived && (
        <div className="px-3 pb-2 space-y-1.5 border-b border-slate-200/80 dark:border-[#0e1621] shrink-0">
          {viewMode === 'sender' && (
            <div className="flex items-center gap-1.5">
              <div className="flex-1 grid grid-cols-3 p-0.5 rounded-full bg-slate-100 dark:bg-[#0e1621] text-xs min-w-0">
                <button
                  type="button"
                  onClick={() => onChangeCategory('all')}
                  className={`py-1 px-1.5 rounded-full font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                    category === 'all'
                      ? 'bg-white dark:bg-[#2b5278] text-[#2481cc] dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-[#7f91a4] hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <span className="truncate">{tr('全部', 'All')}</span>
                  {categoryCounts.all > 0 && (
                    <span className="text-[10.5px] opacity-75 tabular-nums">
                      {categoryCounts.all}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onChangeCategory('people')}
                  className={`py-1 px-1.5 rounded-full font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                    category === 'people'
                      ? 'bg-white dark:bg-[#2b5278] text-[#2481cc] dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-[#7f91a4] hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Users className="w-3 h-3 shrink-0" />
                  <span className="truncate">{tr('人物', 'People')}</span>
                  {categoryCounts.people > 0 && (
                    <span className="text-[10.5px] opacity-80 tabular-nums">
                      {categoryCounts.people}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onChangeCategory('feeds')}
                  className={`py-1 px-1.5 rounded-full font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                    category === 'feeds'
                      ? 'bg-white dark:bg-[#2b5278] text-[#2481cc] dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-[#7f91a4] hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Rss className="w-3 h-3 shrink-0" />
                  <span className="truncate">{tr('通知', 'Feeds')}</span>
                  {categoryCounts.feeds > 0 && (
                    <span className="text-[10.5px] opacity-80 tabular-nums">
                      {categoryCounts.feeds}
                    </span>
                  )}
                </button>
              </div>

              {/* 列表多维分组与排序切换器 */}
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
                      ? 'bg-[#3390ec]/14 text-[#2481cc] dark:bg-[#2b5278] dark:text-white'
                      : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#0e1621] dark:hover:bg-[#202b36] text-slate-600 dark:text-[#8fa2b7]'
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
                    className="absolute right-0 top-8 z-40 w-60 p-1.5 rounded-2xl bg-white/98 dark:bg-[#1f2c3a]/98 backdrop-blur-xl shadow-xl border border-slate-200/80 dark:border-[#2e3f52] text-xs tg-pop-in"
                  >
                    <div className="px-2.5 py-1 text-[10.5px] font-semibold text-slate-400 dark:text-[#7f91a4]">
                      {tr('列表组织与排序维度', 'Group & Sort Chats By')}
                    </div>

                    {(
                      [
                        {
                          mode: 'time' as TGListGroupSortMode,
                          title: tr('按时间自然分段', 'Time Buckets'),
                          desc: tr(
                            '置顶在先 · 今天 / 昨天 / 本周 / 更早',
                            'Pinned top · Today / Yesterday / Earlier'
                          ),
                          icon: <Clock className="w-3.5 h-3.5" />,
                        },
                        {
                          mode: 'scene' as TGListGroupSortMode,
                          title: tr('按智能场景折叠分组', 'Smart Scene Groups'),
                          desc: tr(
                            '自动归为安全接码 / 真人 / 账单 / 开发 / 订阅',
                            'Collapsible Security, People, Billing, Dev & Promo'
                          ),
                          icon: <Layers className="w-3.5 h-3.5" />,
                        },
                        {
                          mode: 'unread_first' as TGListGroupSortMode,
                          title: tr('未读与星标优先', 'Unread & Starred First'),
                          desc: tr(
                            '未读待办与星标跟进置顶聚合',
                            'Keep unread and starred threads on top'
                          ),
                          icon: <Mail className="w-3.5 h-3.5" />,
                        },
                        {
                          mode: 'volume' as TGListGroupSortMode,
                          title: tr('按往来频次排序', 'Message Volume'),
                          desc: tr(
                            '按总邮件封数从高到低排列，显示封数',
                            'Rank by total email count descending'
                          ),
                          icon: <ArrowUpDown className="w-3.5 h-3.5" />,
                        },
                      ] as const
                    ).map((opt) => {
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
                              ? 'bg-[#3390ec]/12 text-[#2481cc] dark:bg-[#2b5278] dark:text-white'
                              : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#283747]'
                          }`}
                        >
                          <span className="mt-0.5 shrink-0">{opt.icon}</span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-1 font-semibold">
                              <span>{opt.title}</span>
                              {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                            </span>
                            <span className="block text-[10.5px] opacity-75 mt-0.5 leading-snug">
                              {opt.desc}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 原生 TG 自定义会话文件夹标签栏（当存在自定义文件夹时独立成轨展示） */}
          {viewMode === 'sender' && customFolders.length > 0 && (
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pt-0.5">
              <button
                type="button"
                onClick={() => onChangeActiveFolder(0)}
                className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                  activeFolderId === 0
                    ? 'bg-[#3390ec] text-white shadow-2xs'
                    : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#0e1621] dark:hover:bg-[#202b36] text-slate-600 dark:text-[#8fa2b7]'
                }`}
              >
                <Folder className="w-3 h-3" />
                <span>{tr('全部会话', 'All Chats')}</span>
              </button>

              {customFolders.map((cf) => {
                const isActive = activeFolderId === cf.id;
                const isDragging = draggingFolderId === cf.id;
                const isDragOver =
                  dragOverFolderId === cf.id &&
                  draggingFolderId !== null &&
                  draggingFolderId !== cf.id;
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
                      if (dragOverFolderId !== cf.id) {
                        setDragOverFolderId(cf.id);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverFolderId === cf.id) {
                        setDragOverFolderId(null);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const srcId =
                        draggingFolderId ||
                        Number(e.dataTransfer.getData('text/plain') || 0);
                      setDraggingFolderId(null);
                      setDragOverFolderId(null);
                      if (!srcId || srcId === cf.id) return;
                      const ids = customFolders.map((x) => x.id);
                      const fromIdx = ids.indexOf(srcId);
                      const toIdx = ids.indexOf(cf.id);
                      if (fromIdx < 0 || toIdx < 0) return;
                      const [moved] = ids.splice(fromIdx, 1);
                      ids.splice(toIdx, 0, moved);
                      onReorderFolders(ids);
                    }}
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
                        ? tr(
                            `${cf.name} · 按住拖拽可调整标签顺序，右键可编辑规则`,
                            `${cf.name} · Drag to reorder, right-click to edit`
                          )
                        : tr(
                            `${cf.name} · 右键可编辑规则`,
                            `${cf.name} · Right-click to edit`
                          )
                    }
                    className={`shrink-0 inline-flex items-center rounded-full text-[11px] font-medium transition-all ${
                      isDragging ? 'opacity-55 scale-95' : ''
                    } ${
                      isDragOver
                        ? 'ring-2 ring-[#3390ec] ring-offset-1 ring-offset-white dark:ring-offset-[#17212b]'
                        : ''
                    } ${
                      isActive
                        ? st.activePill
                        : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#0e1621] dark:hover:bg-[#202b36] text-slate-700 dark:text-[#b1c3d5]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onChangeActiveFolder(isActive ? 0 : cf.id)
                      }
                      className="inline-flex items-center gap-1 pl-2.5 pr-2 py-1 cursor-pointer"
                    >
                      {renderTGFolderIcon(
                        cf.icon,
                        `w-3 h-3 ${isActive ? 'text-white' : st.idleIcon}`
                      )}
                      <span className="max-w-[104px] truncate">{cf.name}</span>
                      {cf.unread_count > 0 ? (
                        <span
                          className={`px-1 rounded-full text-[10px] font-semibold leading-3.5 tabular-nums ${
                            isActive
                              ? 'bg-white/25 text-white'
                              : 'bg-[#3390ec] text-white'
                          }`}
                        >
                          {cf.unread_count > 99 ? '99+' : cf.unread_count}
                        </span>
                      ) : (
                        cf.thread_count > 0 && (
                          <span className="text-[10px] opacity-70 tabular-nums">
                            {cf.thread_count}
                          </span>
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
                        title={tr(
                          '编辑或删除此文件夹（右键任意文件夹也可编辑）',
                          'Edit or delete folder'
                        )}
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
                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border border-dashed border-slate-300 hover:border-[#3390ec] text-slate-500 hover:text-[#2481cc] dark:border-[#2c3d4f] dark:text-[#8fa2b7] dark:hover:text-[#6ab2f2] transition-colors cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>{tr('文件夹', 'Folder')}</span>
              </button>
            </div>
          )}

          {/* 单行合并筛选芯片（状态筛选 + 新建文件夹轻量入口 + 多邮箱胶囊） */}
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5">
            {quickFilters.map((f) => {
              const active = folder === f.key;
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => onChangeFolder(f.key)}
                  className={`shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#3390ec] text-white shadow-2xs'
                      : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#0e1621] dark:hover:bg-[#202b36] text-slate-600 dark:text-[#8fa2b7]'
                  }`}
                >
                  {f.icon}
                  <span>{f.label}</span>
                  {f.badge > 0 && (
                    <span
                      className={`px-1 rounded-full text-[10px] font-semibold leading-3.5 tabular-nums ${
                        active
                          ? 'bg-white/25 text-white'
                          : 'bg-[#3390ec]/15 text-[#2481cc] dark:bg-[#243447] dark:text-[#6ab2f2]'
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
                title={tr(
                  '创建 Telegram 自定义会话文件夹（如工作客户 / 财务发票）',
                  'Create custom Telegram chat folder'
                )}
                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border border-dashed border-slate-300/90 hover:border-[#3390ec] text-slate-500 hover:text-[#2481cc] dark:border-[#2c3d4f] dark:text-[#8fa2b7] dark:hover:text-[#6ab2f2] transition-colors cursor-pointer"
              >
                <FolderPlus className="w-3 h-3" />
                <span>{tr('文件夹', 'Folder')}</span>
              </button>
            )}

            {viewMode === 'sender' && accounts.length > 1 && (
              <>
                <span className="w-px h-3.5 bg-slate-200 dark:bg-[#243447] mx-0.5 shrink-0" />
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
                          ? ` · ${acc.last_error}`
                          : ''
                      }`}
                      className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer max-w-[148px] ${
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
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}

      {/* 第四层（按需展示）：置顶横向头像快捷轨（Pinned Avatar Rail + 验证码一键秒拷） */}
      {showPinnedRail && (
        <div className="px-3 pt-2.5 pb-2 border-b border-slate-200/70 dark:border-[#0e1621] flex items-center gap-2.5 overflow-x-auto no-scrollbar shrink-0">
          {/* 置顶槽位 1：验证码速递 Bot + 最新码直拷胶囊 */}
          {otpBot.total_count > 0 && (
            <div className="shrink-0 flex items-center gap-1.5 pr-1">
              <button
                type="button"
                onClick={() => onSelectChat({ kind: 'otp_bot' })}
                title={tr(
                  `验证码速递 Bot · 共 ${otpBot.total_count} 条`,
                  `OTP Express Bot · ${otpBot.total_count} items`
                )}
                className="group flex flex-col items-center gap-1 w-12 cursor-pointer"
              >
                <div
                  className={`relative w-10 h-10 rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white transition-shadow ${
                    isOTPBotSelected
                      ? 'ring-2 ring-[#3390ec] ring-offset-2 ring-offset-white dark:ring-offset-[#17212b]'
                      : 'shadow-2xs'
                  }`}
                >
                  <KeyRound className="w-4 h-4" />
                  {otpBot.unread_count > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-500 border-2 border-white dark:border-[#17212b] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                      {otpBot.unread_count > 99 ? '99+' : otpBot.unread_count}
                    </span>
                  )}
                </div>
                <span
                  className={`text-[10px] truncate w-full text-center ${
                    isOTPBotSelected
                      ? 'font-semibold text-[#2481cc] dark:text-[#6ab2f2]'
                      : 'text-slate-500 dark:text-[#8fa2b7]'
                  }`}
                >
                  {tr('接码Bot', 'OTP Bot')}
                </span>
              </button>

              {otpBot.last_otp_code && (
                <button
                  type="button"
                  onClick={handleQuickCopyBotOTP}
                  title={tr(
                    `不进会话一键复制最新验证码 ${otpBot.last_otp_code}`,
                    `Copy latest OTP ${otpBot.last_otp_code}`
                  )}
                  className={`px-2 py-1 rounded-xl text-[11px] font-mono font-bold flex flex-col items-start leading-tight transition-colors cursor-pointer ${
                    copiedBotOTP
                      ? 'bg-emerald-600 text-white'
                      : 'bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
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
                  <span className="text-[9.5px] font-sans font-normal opacity-80 max-w-[76px] truncate">
                    {copiedBotOTP
                      ? tr('已复制', 'Copied')
                      : otpBot.last_sender_name || tr('最新码', 'Latest')}
                  </span>
                </button>
              )}

              {viewMode === 'sender' && pinnedSenders.length > 0 && (
                <span className="w-px h-7 bg-slate-200 dark:bg-[#243447] ml-1" />
              )}
            </div>
          )}

          {/* 置顶联系人横向头像圆环 */}
          {viewMode === 'sender' &&
            pinnedSenders.map((p) => {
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
                  onContextMenu={(e) => openContextMenu(e, p)}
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
                  className="shrink-0 flex flex-col items-center gap-1 w-12 cursor-pointer group"
                >
                  <div
                    className={`relative w-10 h-10 ${
                      cat === 'feeds' ? 'rounded-2xl' : 'rounded-full'
                    } bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-xs transition-shadow ${
                      selected
                        ? 'ring-2 ring-[#3390ec] ring-offset-2 ring-offset-white dark:ring-offset-[#17212b]'
                        : 'shadow-2xs group-hover:brightness-105'
                    }`}
                  >
                    {ini}
                    {p.unread_count > 0 && (
                      <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#3390ec] border-2 border-white dark:border-[#17212b] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                        {p.unread_count > 99 ? '99+' : p.unread_count}
                      </span>
                    )}
                  </div>
                  <span
                    className={`text-[10px] truncate w-full text-center ${
                      selected
                        ? 'font-semibold text-[#2481cc] dark:text-[#6ab2f2]'
                        : 'text-slate-500 dark:text-[#8fa2b7]'
                    }`}
                  >
                    {p.sender_name}
                  </span>
                </button>
              );
            })}
        </div>
      )}

      {/* 会话主滚动列表 */}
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
                  {tr('归档聊天', 'Archived Chats')}
                </div>
                <div className="text-[11px] text-slate-400 dark:text-[#7f91a4] truncate">
                  {tr(
                    `已折叠 ${archived.thread_count} 个通知或低频发件人`,
                    `${archived.thread_count} low-priority ${
                      archived.thread_count === 1 ? 'sender' : 'senders'
                    } folded`
                  )}
                </div>
              </div>
              {archived.unread_count > 0 && (
                <span className="shrink-0 min-w-[20px] h-5 px-1.5 rounded-full bg-slate-300 dark:bg-[#344658] text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center justify-center tabular-nums">
                  {archived.unread_count > 99 ? '99+' : archived.unread_count}
                </span>
              )}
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
              type="button"
              onClick={onOpenAddAccount}
              className="w-full py-2 px-3 rounded-xl bg-[#3390ec] hover:bg-[#2881d8] text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              {tr('+ 立即添加或批量导入邮箱', '+ Add or Batch-Import Mailboxes')}
            </button>
          </div>
        ) : loading &&
          (viewMode === 'sender'
            ? senders.length === 0
            : channels.length === 0) ? (
          <div className="py-6 px-2.5 space-y-2">
            {[1, 2, 3, 4].map((n) => (
              <div
                key={n}
                className="flex items-center gap-3 p-2 rounded-xl animate-pulse"
              >
                <div className="w-11 h-11 rounded-full bg-slate-200/80 dark:bg-[#242f3d] shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-28 rounded bg-slate-200/80 dark:bg-[#242f3d]" />
                  <div className="h-2.5 w-44 rounded bg-slate-100 dark:bg-[#202b36]" />
                </div>
              </div>
            ))}
          </div>
        ) : viewMode === 'sender' ? (
          senders.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-slate-400 dark:text-[#6c7883] space-y-2">
              <div>
                {viewingArchived
                  ? tr('归档夹内暂无会话', 'No archived chats')
                  : activeFolderId > 0
                  ? tr(
                      '此自定义文件夹内暂无匹配的会话',
                      'No conversations in this custom folder yet'
                    )
                  : category === 'people'
                  ? tr(
                      '暂无人物往来对话（可在通知列表中右键将发件人移入「人物」）',
                      'No people conversations yet (right-click any sender to move to People)'
                    )
                  : category === 'feeds'
                  ? tr('暂无机器通知或订阅邮件', 'No automated feeds or alerts')
                  : tr('暂无匹配的联系人对话', 'No matching conversations')}
              </div>
              {activeFolderId > 0 && folderMap.get(activeFolderId) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = folderMap.get(activeFolderId);
                    if (target) onEditFolder(target);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#3390ec]/12 text-[#2481cc] dark:bg-[#2b5278] dark:text-white font-medium cursor-pointer"
                >
                  <SlidersHorizontal className="w-3 h-3" />
                  <span>
                    {tr(
                      '添加联系人或绑定邮箱到此文件夹',
                      'Add contacts or mailboxes to folder'
                    )}
                  </span>
                </button>
              )}
            </div>
          ) : groupSortMode === 'scene' ? (
            sceneGroups.map((group) => (
              <div key={group.scene} className="mb-1">
                <button
                  type="button"
                  onClick={() => toggleSceneCollapse(group.scene)}
                  className="w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-xs font-semibold text-slate-600 hover:bg-slate-100/80 dark:text-[#9ab1c7] dark:hover:bg-[#202b36] transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <ChevronRight
                      className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                        group.collapsed ? '' : 'rotate-90'
                      }`}
                    />
                    {renderSceneIcon(group.scene)}
                    <span className="truncate">
                      {formatSceneLabel(group.scene, tr)}
                    </span>
                    <span className="text-[11px] font-normal text-slate-400 dark:text-[#6c7883] tabular-nums">
                      {group.items.length}
                    </span>
                  </span>

                  {group.unreadTotal > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-[#3390ec]/14 text-[#2481cc] dark:bg-[#243447] dark:text-[#6ab2f2] text-[10.5px] font-semibold tabular-nums">
                      {tr(
                        `${group.unreadTotal} 未读`,
                        `${group.unreadTotal} unread`
                      )}
                    </span>
                  )}
                </button>

                {!group.collapsed && (
                  <div className="mt-0.5 space-y-0.5">
                    {group.items.map((item) => renderSenderRow(item))}
                  </div>
                )}
              </div>
            ))
          ) : groupSortMode === 'unread_first' ? (
            unreadFirstRows.map(({ item, tier, showTierHeader }) => (
              <React.Fragment key={item.sender_key}>
                {showTierHeader && (
                  <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-semibold text-slate-400 dark:text-[#6c7883] select-none">
                    {tier === 'unread'
                      ? tr('待处理 · 未读会话', 'Needs Attention · Unread')
                      : tier === 'starred'
                      ? tr('重点跟进 · 星标会话', 'Starred Threads')
                      : tr('已读会话', 'Read Conversations')}
                  </div>
                )}
                {renderSenderRow(item)}
              </React.Fragment>
            ))
          ) : groupSortMode === 'volume' ? (
            senders.map((item) => renderSenderRow(item))
          ) : (
            senderRowsWithBuckets.map(({ item, bucket, showBucketHeader }) => (
              <React.Fragment key={item.sender_key}>
                {showBucketHeader && (
                  <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-semibold text-slate-400 dark:text-[#6c7883] select-none">
                    {formatTimeBucketLabel(bucket, tr)}
                  </div>
                )}
                {renderSenderRow(item)}
              </React.Fragment>
            ))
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
                data-tg-selected={selected ? '1' : undefined}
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
                    className={`w-11 h-11 rounded-full bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-sm shadow-2xs`}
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
                    <div
                      data-allhub-channel-email={ch.email}
                      className="flex items-center gap-1.5 min-w-0"
                    >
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
                          !rawAccount.syncing_full &&
                          !rawAccount.sync_queued && (
                            <button
                              type="button"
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
                          type="button"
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
                            type="button"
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
                        className={`group-hover:hidden text-[11px] tabular-nums ${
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

                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    {rawAccount?.syncing_full ? (
                      <div className="min-w-0 flex-1 space-y-1 py-0.5">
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
                    ) : rawAccount?.sync_queued ? (
                      <div
                        className={`text-xs truncate font-medium ${
                          selected
                            ? 'text-white/90'
                            : 'text-slate-500 dark:text-[#8fa2b7]'
                        }`}
                      >
                        {tr(
                          '排队等待全量回填 · 实时收信正常',
                          'Queued for history backfill · Live sync active'
                        )}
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
                            className={`font-mono font-semibold mr-1 tabular-nums ${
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
                        className={`shrink-0 min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-semibold flex items-center justify-center tabular-nums ${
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

      {/* Telegram 毛玻璃右键上下文菜单（支持置顶/静音/归档 + 自定义文件夹归入 + 5 大智能场景覆盖） */}
      {ctxMenu && (
        <div
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-58 max-h-[82vh] overflow-y-auto p-1.5 rounded-2xl bg-white/98 dark:bg-[#1f2c3a]/98 backdrop-blur-xl shadow-xl border border-slate-200/80 dark:border-[#2e3f52] text-xs text-slate-800 dark:text-slate-100 tg-pop-in"
        >
          <button
            type="button"
            onClick={() => {
              onPrefAction(
                ctxMenu.thread.sender_key,
                ctxMenu.thread.is_pinned ? 'unpin' : 'pin'
              );
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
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
            type="button"
            onClick={() => {
              onPrefAction(
                ctxMenu.thread.sender_key,
                ctxMenu.thread.is_muted ? 'unmute' : 'mute'
              );
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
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
            type="button"
            onClick={() => {
              onPrefAction(
                ctxMenu.thread.sender_key,
                ctxMenu.thread.is_archived ? 'unarchive' : 'archive'
              );
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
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

          {/* 快捷归入/移出原生 TG 自定义文件夹 */}
          <div className="my-1 border-t border-slate-100 dark:border-[#2c3d4f]" />
          <div className="px-2.5 py-1 text-[10.5px] font-semibold text-slate-400 dark:text-[#7f91a4]">
            {tr('会话文件夹归属', 'Chat Folders')}
          </div>

          {customFolders.map((cf) => {
            const skNorm = ctxMenu.thread.sender_key.trim().toLowerCase();
            const explicitMember = (cf.sender_keys || []).includes(skNorm);
            const viaAutoRule =
              !explicitMember &&
              (ctxMenu.thread.folder_ids || []).includes(cf.id);
            const active = explicitMember || viaAutoRule;
            const st = getFolderColorStyles(cf.color);
            return (
              <button
                key={cf.id}
                type="button"
                onClick={() => {
                  if (viaAutoRule) {
                    onEditFolder(cf);
                  } else {
                    onToggleFolderMembership(cf.id, ctxMenu.thread.sender_key);
                  }
                  setCtxMenu(null);
                }}
                className="w-full px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  {renderTGFolderIcon(cf.icon, `w-3.5 h-3.5 ${st.idleIcon}`)}
                  <span className="truncate">{cf.name}</span>
                </span>
                {viaAutoRule ? (
                  <span className="text-[10px] text-[#2481cc] dark:text-[#6ab2f2] font-medium shrink-0">
                    {tr('规则命中', 'Auto')}
                  </span>
                ) : (
                  active && (
                    <Check className="w-3.5 h-3.5 text-[#3390ec] shrink-0" />
                  )
                )}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => {
              const sk = ctxMenu.thread.sender_key;
              setCtxMenu(null);
              onOpenCreateFolder(sk);
            }}
            className="w-full px-3 py-1.5 rounded-xl flex items-center gap-2 text-[#2481cc] dark:text-[#6ab2f2] hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5 shrink-0" />
            <span>
              {tr('+ 新建文件夹并归入', '+ New folder with contact')}
            </span>
          </button>

          {/* 5 大智能场景快捷标记与人物/通知分流 */}
          <div className="my-1 border-t border-slate-100 dark:border-[#2c3d4f]" />
          <div className="px-2.5 pt-1 pb-1.5">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10.5px] font-semibold text-slate-400 dark:text-[#7f91a4]">
                {tr('智能场景分类', 'Smart Scene')}
              </span>
              {(ctxMenu.thread.scene_override ||
                ctxMenu.thread.category_override) && (
                <button
                  type="button"
                  onClick={() => {
                    onPrefAction(ctxMenu.thread.sender_key, 'clear_category');
                    setCtxMenu(null);
                  }}
                  className="inline-flex items-center gap-0.5 text-[10px] text-slate-400 hover:text-[#3390ec] cursor-pointer"
                >
                  <RotateCcw className="w-2.5 h-2.5" />
                  <span>{tr('自动', 'Auto')}</span>
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              {TG_SCENE_ORDER.map((sc) => {
                const active = ctxResolvedScene === sc;
                return (
                  <button
                    key={sc}
                    type="button"
                    onClick={() => {
                      onPrefAction(
                        ctxMenu.thread.sender_key,
                        `set_scene:${sc}` as TGPrefAction
                      );
                      setCtxMenu(null);
                    }}
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#3390ec] text-white'
                        : 'bg-slate-100 hover:bg-slate-200 dark:bg-[#283747] dark:hover:bg-[#324559] text-slate-600 dark:text-[#b1c3d5]'
                    }`}
                  >
                    {formatSceneShortLabel(sc, tr)}
                  </button>
                );
              })}
            </div>
          </div>

          {ctxResolvedCat === 'people' ? (
            <button
              type="button"
              onClick={() => {
                onPrefAction(ctxMenu.thread.sender_key, 'set_feeds');
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
            >
              <Rss className="w-3.5 h-3.5 text-[#3390ec]" />
              <span>{tr('移至「通知与订阅」', 'Move to Feeds')}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onPrefAction(ctxMenu.thread.sender_key, 'set_people');
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
            >
              <Users className="w-3.5 h-3.5 text-[#3390ec]" />
              <span>{tr('移至「人物」对话', 'Move to People')}</span>
            </button>
          )}

          {ctxMenu.thread.unread_count > 0 && (
            <>
              <div className="my-1 border-t border-slate-100 dark:border-[#2c3d4f]" />
              <button
                type="button"
                onClick={() => {
                  onMarkSenderRead(ctxMenu.thread.sender_key);
                  setCtxMenu(null);
                }}
                className="w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 hover:bg-slate-100 dark:hover:bg-[#2b3c4e] cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5 text-[#3390ec]" />
                <span>{tr('标为全部已读', 'Mark all as read')}</span>
              </button>
            </>
          )}
        </div>
      )}

      <UpdateModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
      />
    </aside>
  );
};
