import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ChevronDown,
  ChevronRight,
  Code2,
  KeyRound,
  Loader2,
  Receipt,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Users,
} from 'lucide-react';
import type {
  Account,
  ArchivedSummary,
  ChannelThread,
  OTPBotSummary,
  OverviewCounts,
  SenderThread,
  TGCategoryCounts,
  TGCustomFolder,
  TGListGroupSortMode,
  TGPrefAction,
  TGSceneKey,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import type { ResolvedTheme, ThemeMode } from '../theme';
import { parseAccountConnectionError } from '../utils/accountError';
import {
  isOfficialFeedbackEmail,
  shouldHideFeedbackBotForOfficialSelf,
} from '../utils/officialFeedback';
import { shouldAutoLoadNextOnScroll } from '../utils/pagination';
import {
  buildPinnedStripToggleTitle,
  computePinnedScrollSeamProgress,
  partitionPinnedDialogs,
  resolveActivePinnedScrollHost,
  resolvePinnedDialogsWheelForwardDelta,
  scrollChildIntoContainerNearest,
  shouldPinDialogsDock,
  shouldShowPinnedStripRail,
} from '../utils/tgPinnedStripState';
import {
  TelegramChannelRow,
  TelegramChatContextMenu,
  TelegramSenderRow,
  resolveThreadScene,
  type ContextMenuState,
} from './chatlist/TelegramChatRows';
import { TelegramChatTopBar } from './chatlist/TelegramChatTopBar';
import { TelegramPinnedStrip } from './chatlist/TelegramPinnedStrip';
import {
  TG_SCENE_ORDER,
  formatSceneLabel,
  getAvatarGradient,
  getThreadTimeBucket,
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

interface TelegramChatListProps {
  viewMode: TGViewMode;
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
  totalSenders?: number;
  hasMoreThreads?: boolean;
  loadingMoreThreads?: boolean;
  loadMoreThreadsFailed?: boolean;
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
  pinnedStripCollapsed?: boolean;
  onTogglePinnedStrip?: () => void;
  onToggleSidebar?: () => void;
  onChangeViewMode: (mode: TGViewMode) => void;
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
  onRefreshTriage?: () => void;
  onSelectChat: (chat: ActiveChatTarget) => void;
  onLoadMoreThreads?: (manual?: boolean) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onMarkSenderRead: (senderKey: string) => void;
  onEditSenderAlias?: (thread: SenderThread) => void;
  onOpenCompose: () => void;
  onSyncAll: () => void | Promise<unknown>;
  onSyncAccount: (id: number) => void | Promise<unknown>;
  onFullSyncAccount?: (id: number) => void;
  onOpenAddAccount: () => void;
  onEditAccount: (acc: Account) => void;
  onOpenSettings: () => void;
  onOpenUpdates?: () => void;
  onToggleTheme: () => void;
  onSwitchClassic: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}

export const TelegramChatList: React.FC<TelegramChatListProps> = ({
  viewMode,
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
  totalSenders,
  hasMoreThreads,
  loadingMoreThreads = false,
  loadMoreThreadsFailed = false,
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
  pinnedStripCollapsed = true,
  onTogglePinnedStrip,
  onToggleSidebar,
  onChangeViewMode,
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
  onRefreshTriage,
  onSelectChat,
  onLoadMoreThreads,
  onPrefAction,
  onMarkSenderRead,
  onEditSenderAlias,
  onOpenCompose,
  onSyncAll,
  onSyncAccount,
  onFullSyncAccount,
  onOpenAddAccount,
  onEditAccount,
  onOpenSettings,
  onOpenUpdates,
  onToggleTheme,
  onSwitchClassic,
}) => {
  const { tr } = useI18n();
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [swipedKey, setSwipedKey] = useState<string | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollSeamHostRef = useRef<HTMLDivElement | null>(null);
  const pinnedDockRef = useRef<HTMLDivElement | null>(null);
  const pinnedRowsRef = useRef<HTMLDivElement | null>(null);
  const pinnedListScrollRef = useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const [pinnedStripHeight, setPinnedStripHeight] = useState(0);
  const [pinnedRowsHeight, setPinnedRowsHeight] = useState(0);
  const [pinnedDialogsExpanded, setPinnedDialogsExpanded] = useState(false);
  const onLoadMoreThreadsRef = useRef(onLoadMoreThreads);
  onLoadMoreThreadsRef.current = onLoadMoreThreads;

  const effectiveTotalSenders = totalSenders ?? senders.length;
  const canLoadMoreThreads =
    viewMode === 'sender' &&
    Boolean(onLoadMoreThreads) &&
    (hasMoreThreads ?? senders.length < effectiveTotalSenders) &&
    senders.length < effectiveTotalSenders;

  const [collapsedScenes, setCollapsedScenes] = useState<
    Record<string, boolean>
  >(() => {
    try {
      const raw = localStorage.getItem('mh_tg_collapsed_scenes');
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, boolean>;
      }
      return {};
    } catch {
      return {};
    }
  });

  // 切换列表过滤范围或排序模式时回到顶部
  const syncScrollSeamProgress = (scrollTop: number) => {
    const seamHost = scrollSeamHostRef.current;
    if (!seamHost) return;
    const p = computePinnedScrollSeamProgress(scrollTop);
    seamHost.style.setProperty('--tg-seam-progress', String(p));
  };

  useEffect(() => {
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
    if (pinnedListScrollRef.current) {
      pinnedListScrollRef.current.scrollTop = 0;
    }
    syncScrollSeamProgress(0);
    setPinnedDialogsExpanded(false);
  }, [
    viewMode,
    folder,
    activeFolderId,
    groupSortMode,
    viewingArchived,
    accountScopeId,
  ]);

  // 键盘 J/K 或 Alt+↑/↓ 切换对话时保持选中项在滚动视口内可见，并自然衔接底部自动加载
  const activeSelectionKey =
    !activeChat
      ? ''
      : activeChat.kind === 'sender'
      ? `sender:${activeChat.senderKey}`
      : activeChat.kind === 'channel'
      ? `channel:${activeChat.accountId}`
      : 'otp_bot';

    // 实际滚动同步移至 pinnedRailOpen / showPinnedDialogs 计算之后，严格隔离隐藏融转层

  // 底部哨兵观察器：覆盖常规滚动、高分屏首屏未满及场景分组折叠后高度收缩的自动加载
  useEffect(() => {
    if (
      !canLoadMoreThreads ||
      loading ||
      loadingMoreThreads ||
      loadMoreThreadsFailed
    ) {
      return;
    }
    const rootEl = listScrollRef.current;
    const sentinelEl = loadMoreSentinelRef.current;
    if (!rootEl || !sentinelEl || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (rootEl.clientHeight <= 0) return;
        onLoadMoreThreadsRef.current?.(false);
      },
      {
        root: rootEl,
        rootMargin: '0px 0px 220px 0px',
        threshold: 0,
      }
    );
    observer.observe(sentinelEl);
    return () => observer.disconnect();
  }, [
    canLoadMoreThreads,
    loading,
    loadingMoreThreads,
    loadMoreThreadsFailed,
    senders.length,
    groupSortMode,
    collapsedScenes,
  ]);

  const forwardVerticalWheelToMainList = (deltaY: number) => {
    if (!deltaY) return;
    const el = listScrollRef.current;
    if (!el || el.scrollHeight <= el.clientHeight + 1) return;
    el.scrollTop += deltaY;
    syncScrollSeamProgress(el.scrollTop);
  };

  const handlePinnedDialogsWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const innerEl = pinnedListScrollRef.current;
    const forward = resolvePinnedDialogsWheelForwardDelta({
      deltaY: e.deltaY,
      pinnedScrollTop: innerEl?.scrollTop ?? 0,
      pinnedScrollHeight: innerEl?.scrollHeight ?? 0,
      pinnedClientHeight: innerEl?.clientHeight ?? 0,
    });
    if (forward !== 0) {
      forwardVerticalWheelToMainList(forward);
    }
  };

  const handleListScroll = () => {
    const el = listScrollRef.current;
    if (!el) return;
    syncScrollSeamProgress(el.scrollTop);
    if (
      shouldAutoLoadNextOnScroll({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        thresholdPx: 220,
        hasMore: canLoadMoreThreads,
        loading,
        loadingMore: loadingMoreThreads,
        failed: loadMoreThreadsFailed,
      })
    ) {
      onLoadMoreThreadsRef.current?.(false);
    }
  };

  useEffect(() => {
    if (!ctxMenu) return;
    const closeCtx = () => setCtxMenu(null);
    window.addEventListener('click', closeCtx);
    window.addEventListener('scroll', closeCtx, true);
    return () => {
      window.removeEventListener('click', closeCtx);
      window.removeEventListener('scroll', closeCtx, true);
    };
  }, [ctxMenu]);

  const openContextMenu = (e: React.MouseEvent, thread: SenderThread) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(e.clientX, window.innerWidth - 236);
    const y = Math.max(12, Math.min(e.clientY, window.innerHeight - 380));
    setCtxMenu({ x, y, thread });
  };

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

  const showFeedbackBot =
    accounts.length > 0 &&
    !shouldHideFeedbackBotForOfficialSelf(accounts, accountScopeId);
  const feedbackSenderThread = useMemo(
    () => senders.find((s) => isOfficialFeedbackEmail(s.sender_key)),
    [senders]
  );
  const feedbackUnreadCount = feedbackSenderThread
    ? feedbackSenderThread.unread_count
    : counts.feedback_unread || 0;

  const visiblePinnedSendersCount = useMemo(
    () =>
      showFeedbackBot
        ? pinnedSenders.filter((p) => !isOfficialFeedbackEmail(p.sender_key))
            .length
        : pinnedSenders.length,
    [pinnedSenders, showFeedbackBot]
  );

  const canShowPinnedRail = shouldShowPinnedStripRail({
    viewingArchived,
    searchQuery,
    activeFolderId,
    accountsCount: accounts.length,
    otpTotalCount: otpBot.total_count,
    showFeedbackBot,
    viewMode,
    pinnedSendersCount: pinnedSenders.length,
  });

  const pinnedRailOpen = canShowPinnedRail && !pinnedStripCollapsed;

  // 仅在首帧绘制完成后激活 CSS transition，避免刷新页面时闪播过渡；后续点击切换零延迟走合成层与容器平滑插值
  const [genieReady, setGenieReady] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setGenieReady(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  const pinnedStripToggleTitle = useMemo(
    () =>
      buildPinnedStripToggleTitle({
        collapsed: pinnedStripCollapsed,
        lastOtpCode: otpBot.last_otp_code,
        otpUnreadCount: otpBot.unread_count,
        feedbackUnreadCount: showFeedbackBot ? feedbackUnreadCount : 0,
        pinnedSendersCount: viewMode === 'sender' ? visiblePinnedSendersCount : 0,
        tr,
      }),
    [
      pinnedStripCollapsed,
      otpBot.last_otp_code,
      otpBot.unread_count,
      showFeedbackBot,
      feedbackUnreadCount,
      viewMode,
      visiblePinnedSendersCount,
      tr,
    ]
  );

  const showArchiveBanner =
    viewMode === 'sender' &&
    !viewingArchived &&
    !searchQuery.trim() &&
    activeFolderId === 0 &&
    folder === 'all' &&
    archived.thread_count > 0;

  const folderMap = useMemo(() => {
    const m = new Map<number, TGCustomFolder>();
    for (const f of customFolders) {
      m.set(f.id, f);
    }
    return m;
  }, [customFolders]);

  // 计算带时间分段锚点与置顶边界的列表渲染流（默认 time 模式）
  const senderRowsWithBuckets = useMemo(() => {
    return senders.map((item, idx) => {
      const bucket = getThreadTimeBucket(item.last_received_at);
      const prev = idx > 0 ? senders[idx - 1] : null;
      const prevBucket = prev
        ? getThreadTimeBucket(prev.last_received_at)
        : null;
      const showPinnedDivider = Boolean(prev?.is_pinned && !item.is_pinned);
      const showBucketHeader =
        !item.is_pinned && (prev?.is_pinned || bucket !== prevBucket);
      return { item, bucket, showBucketHeader, showPinnedDivider };
    });
  }, [senders]);

  const pinnedRowsInList = useMemo(
    () => senders.filter((item) => item.is_pinned),
    [senders]
  );
  const unpinnedRowsInList = useMemo(
    () => senders.filter((item) => !item.is_pinned),
    [senders]
  );

  // 纵向置顶对话框固定吸顶：在常规时间序列表下像顶部置顶栏一样常驻顶部不随列表滚走，超过 6 项自动折叠
  const hasPinnedDialogsDock = shouldPinDialogsDock({
    viewMode,
    viewingArchived,
    searchQuery,
    groupSortMode,
    pinnedRowsCount: pinnedRowsInList.length,
    isInitialEmptyLoading: loading && senders.length === 0,
  });

  useEffect(() => {
    if (pinnedRowsInList.length <= 6 && pinnedDialogsExpanded) {
      setPinnedDialogsExpanded(false);
    }
  }, [pinnedRowsInList.length, pinnedDialogsExpanded]);

  const activeSenderKey =
    activeChat?.kind === 'sender' ? activeChat.senderKey : '';

  const pinnedPartition = useMemo(
    () =>
      partitionPinnedDialogs(
        pinnedRowsInList,
        pinnedDialogsExpanded,
        activeSenderKey
      ),
    [pinnedRowsInList, pinnedDialogsExpanded, activeSenderKey]
  );

  const showPinnedDialogs = hasPinnedDialogsDock && !pinnedRailOpen;
  useEffect(() => {
    const dockEl = pinnedDockRef.current;
    if (dockEl && dockEl.scrollTop !== 0) {
      dockEl.scrollTop = 0;
    }
    if (!activeSelectionKey) return;

    const host = resolveActivePinnedScrollHost({
      pinnedRailOpen,
      showPinnedDialogs,
    });
    if (host === 'strip') {
      const stripScrollEl = dockEl?.querySelector<HTMLElement>(
        '[data-tg-strip-scroll="1"]'
      );
      const stripSelected = stripScrollEl?.querySelector<HTMLElement>(
        '[data-tg-strip-selected="1"]'
      );
      if (stripScrollEl && stripSelected) {
        scrollChildIntoContainerNearest(stripScrollEl, stripSelected, 'x', 12);
        return;
      }
    } else if (host === 'dialogs') {
      const pinnedScrollEl = pinnedListScrollRef.current;
      if (pinnedScrollEl && pinnedScrollEl.clientHeight > 0) {
        const pinnedSelected = pinnedScrollEl.querySelector<HTMLElement>(
          '[data-tg-selected="1"]'
        );
        if (pinnedSelected) {
          scrollChildIntoContainerNearest(
            pinnedScrollEl,
            pinnedSelected,
            'y',
            4
          );
          return;
        }
      }
    }

    const rootEl = listScrollRef.current;
    if (!rootEl || rootEl.clientHeight <= 0) return;
    const selectedEl = rootEl.querySelector<HTMLElement>(
      '[data-tg-selected="1"]'
    );
    if (
      selectedEl &&
      scrollChildIntoContainerNearest(rootEl, selectedEl, 'y', 6)
    ) {
      syncScrollSeamProgress(rootEl.scrollTop);
    }
  }, [
    activeSelectionKey,
    pinnedDialogsExpanded,
    pinnedRailOpen,
    showPinnedDialogs,
  ]);

  useLayoutEffect(() => {
    if (!canShowPinnedRail) {
      setPinnedStripHeight(0);
      return;
    }
    const dockEl = pinnedDockRef.current;
    const stripEl = dockEl?.querySelector<HTMLElement>(
      '[data-tg-pinned-strip="1"]'
    );
    if (!stripEl) return;
    const measure = () => {
      const h = stripEl.offsetHeight;
      if (h > 0) {
        setPinnedStripHeight((prev) => (prev === h ? prev : h));
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(stripEl);
    return () => ro.disconnect();
  }, [
    canShowPinnedRail,
    viewMode,
    showFeedbackBot,
    otpBot.last_otp_code,
    visiblePinnedSendersCount,
  ]);

  useLayoutEffect(() => {
    if (!hasPinnedDialogsDock) {
      setPinnedRowsHeight(0);
      return;
    }
    const el = pinnedRowsRef.current;
    if (!el) return;
    const measure = () => {
      const h = el.offsetHeight;
      setPinnedRowsHeight((prev) => (prev === h ? prev : h));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [
    hasPinnedDialogsDock,
    pinnedPartition.visibleItems.length,
    pinnedPartition.shouldShowFoldToggle,
    pinnedPartition.isCollapsed,
  ]);

  const pinnedDockTargetHeight = pinnedRailOpen
    ? pinnedStripHeight || 63
    : showPinnedDialogs
    ? pinnedRowsHeight
    : 0;

  const useAutoPinnedDockHeight =
    showPinnedDialogs && pinnedRowsHeight === 0;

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
      const unreadTotal = items.reduce(
        (sum, x) => sum + (x.unread_count || 0),
        0
      );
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

  const renderSceneIcon = (
    scene: TGSceneKey,
    className = 'w-3.5 h-3.5 shrink-0'
  ) => {
    switch (scene) {
      case 'security':
        return <ShieldCheck className={`${className} text-emerald-500`} />;
      case 'people':
        return <Users className={`${className} text-tg-accent`} />;
      case 'billing':
        return <Receipt className={`${className} text-amber-500`} />;
      case 'dev':
        return <Code2 className={`${className} text-violet-500`} />;
      default:
        return <Sparkles className={`${className} text-cyan-500`} />;
    }
  };

  const renderSenderRowItem = (item: SenderThread) => {
    const selected =
      activeChat?.kind === 'sender' &&
      activeChat.senderKey === item.sender_key;
    const primaryFolder =
      activeFolderId === 0 && item.folder_ids && item.folder_ids.length > 0
        ? folderMap.get(item.folder_ids[0])
        : undefined;

    return (
      <TelegramSenderRow
        key={item.sender_key}
        item={item}
        selected={selected}
        isSwiped={swipedKey === item.sender_key}
        primaryFolder={primaryFolder}
        groupSortMode={groupSortMode}
        accountsCount={accounts.length}
        accountScopeId={accountScopeId}
        onSelectChat={onSelectChat}
        onSwipeChange={setSwipedKey}
        onOpenContextMenu={openContextMenu}
        onMarkSenderRead={onMarkSenderRead}
        onPrefAction={onPrefAction}
      />
    );
  };

  return (
    <aside className="w-full md:w-[344px] lg:w-[356px] shrink-0 h-full bg-tg-sidebar-light dark:bg-tg-panel border-r border-black/[0.08] dark:border-white/[0.09] flex flex-col select-none relative safe-area-top">
      <TelegramChatTopBar
        viewMode={viewMode}
        categoryCounts={categoryCounts}
        folder={folder}
        customFolders={customFolders}
        activeFolderId={activeFolderId}
        groupSortMode={groupSortMode}
        viewingArchived={viewingArchived}
        archived={archived}
        accountScopeId={accountScopeId}
        accounts={accounts}
        counts={counts}
        triageBadgeCount={triageBadgeCount}
        searchQuery={searchQuery}
        searchInputRef={searchInputRef}
        syncingAll={syncingAll}
        sseConnected={sseConnected}
        themeMode={themeMode}
        resolvedTheme={resolvedTheme}
        canShowPinnedStrip={canShowPinnedRail}
        pinnedStripCollapsed={pinnedStripCollapsed}
        pinnedStripToggleTitle={pinnedStripToggleTitle}
        otpBot={otpBot}
        pinnedPreviewDots={(() => {
          const dots: Array<{ gradient: string; pulse?: boolean }> = [
            {
              gradient: 'from-emerald-400 to-teal-500',
              pulse: otpBot.unread_count > 0,
            },
          ];
          const extra = pinnedSenders
            .filter((p) => !showFeedbackBot || !isOfficialFeedbackEmail(p.sender_key))
            .slice(0, 2);
          for (const p of extra) {
            dots.push({ gradient: getAvatarGradient(p.sender_key) });
          }
          const fallbacks = ['from-sky-400 to-blue-500', 'from-violet-400 to-indigo-500'];
          let fi = 0;
          while (dots.length < 3) {
            dots.push({ gradient: fallbacks[fi++] });
          }
          return dots;
        })()}
        onTogglePinnedStrip={onTogglePinnedStrip}
        onToggleSidebar={onToggleSidebar}
        onChangeViewMode={onChangeViewMode}
        onChangeFolder={onChangeFolder}
        onChangeActiveFolder={onChangeActiveFolder}
        onChangeGroupSortMode={onChangeGroupSortMode}
        onOpenCreateFolder={onOpenCreateFolder}
        onEditFolder={onEditFolder}
        onReorderFolders={onReorderFolders}
        onToggleArchivedView={onToggleArchivedView}
        onChangeAccountScope={onChangeAccountScope}
        onSearchChange={onSearchChange}
        onSearchEnterFirst={onSearchEnterFirst}
        onOpenPalette={onOpenPalette}
        onOpenTriage={onOpenTriage}
        onRefreshTriage={onRefreshTriage}
        onOpenCompose={onOpenCompose}
        onSyncAll={onSyncAll}
        onSyncAccount={onSyncAccount}
        onOpenAddAccount={onOpenAddAccount}
        onEditAccount={onEditAccount}
        onOpenSettings={onOpenSettings}
        onOpenUpdates={onOpenUpdates}
        onToggleTheme={onToggleTheme}
        onSwitchClassic={onSwitchClassic}
      />

      {/* 顶部常驻置顶区（置顶栏 ↔ 置顶对话框原位融转，固定吸顶不随下方普通列表滚走）+ 会话主滚动列表 */}
      <div
        data-genie-ready={genieReady ? '1' : '0'}
        data-morph-mode={
          canShowPinnedRail && hasPinnedDialogsDock ? 'swap' : 'slide'
        }
        className="tg-genie-stage flex-1 min-h-0 flex flex-col relative overflow-hidden"
      >
        {(canShowPinnedRail || hasPinnedDialogsDock) && (
          <div
            ref={pinnedDockRef}
            data-tg-pinned-dock="1"
            data-dock-open={pinnedRailOpen || showPinnedDialogs ? '1' : '0'}
            style={
              useAutoPinnedDockHeight
                ? undefined
                : { height: `${pinnedDockTargetHeight}px` }
            }
            className="tg-pinned-dock-stage relative shrink-0 overflow-hidden"
          >
            {canShowPinnedRail && (
              <TelegramPinnedStrip
                viewMode={viewMode}
                otpBot={otpBot}
                pinnedSenders={pinnedSenders}
                showFeedbackBot={showFeedbackBot}
                feedbackUnreadCount={feedbackUnreadCount}
                activeChat={activeChat}
                open={pinnedRailOpen}
                onToggleCollapse={onTogglePinnedStrip}
                onSelectChat={onSelectChat}
                onOpenContextMenu={openContextMenu}
                onForwardVerticalWheel={forwardVerticalWheelToMainList}
              />
            )}

            {hasPinnedDialogsDock && (
              <div
                ref={pinnedRowsRef}
                onWheel={handlePinnedDialogsWheel}
                data-tg-pinned-dialogs="1"
                data-pinned-rows-visible={showPinnedDialogs ? '1' : '0'}
                aria-hidden={!showPinnedDialogs}
                inert={!showPinnedDialogs || undefined}
                className={`tg-pinned-rows-group ${
                  useAutoPinnedDockHeight
                    ? 'relative w-full'
                    : 'absolute inset-x-0 top-0'
                } z-10 bg-tg-sidebar-light dark:bg-tg-panel`}
              >
                <div
                  ref={pinnedListScrollRef}
                  className={`px-2 overflow-x-hidden overflow-y-auto space-y-0.5 ${
                    pinnedPartition.shouldShowFoldToggle &&
                    !pinnedPartition.isCollapsed
                      ? 'max-h-[min(520px,54vh)]'
                      : 'max-h-[min(368px,50vh)]'
                  }`}
                >
                  {pinnedPartition.visibleItems.map((item, idx) => (
                    <div
                      key={item.sender_key}
                      style={
                        { '--row-idx': Math.min(5, idx) } as React.CSSProperties
                      }
                      className="tg-pinned-row-item"
                    >
                      {renderSenderRowItem(item)}
                    </div>
                  ))}
                </div>

                {pinnedPartition.shouldShowFoldToggle && (
                  <button
                    type="button"
                    data-tg-pinned-fold-toggle="1"
                    aria-expanded={!pinnedPartition.isCollapsed}
                    onClick={() => setPinnedDialogsExpanded((prev) => !prev)}
                    className="w-full px-[18px] py-1.5 flex items-center justify-between gap-2 text-[11.5px] font-medium bg-[#e7e8ee]/90 hover:bg-[#dfe1e9] dark:bg-[#323338]/95 dark:hover:bg-[#3a3b42] text-[#515154] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white border-t border-black/[0.05] dark:border-white/[0.06] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <ChevronDown
                        className={`w-3.5 h-3.5 shrink-0 text-[#86868b] dark:text-tg-subtle transition-transform duration-200 ${
                          pinnedPartition.isCollapsed ? '' : 'rotate-180'
                        }`}
                      />
                      <span className="truncate">
                        {pinnedPartition.isCollapsed
                          ? tr(
                              `展开其余 ${pinnedPartition.hiddenCount} 个置顶会话`,
                              `Show ${pinnedPartition.hiddenCount} more pinned`
                            )
                          : tr('折叠置顶会话', 'Collapse pinned chats')}
                      </span>
                    </span>

                    {(pinnedPartition.hasHiddenActiveSelection ||
                      pinnedPartition.hiddenUnreadCount > 0) && (
                      <span className="inline-flex items-center gap-1.5 shrink-0">
                        {pinnedPartition.hasHiddenActiveSelection && (
                          <span
                            title={tr(
                              '当前打开的会话位于折叠置顶中',
                              'Active chat is in folded pinned items'
                            )}
                            className="w-1.5 h-1.5 rounded-full bg-tg-accent dark:bg-tg-accent-soft"
                          />
                        )}
                        {pinnedPartition.hiddenUnreadCount > 0 && (
                          <span className="min-w-[18px] h-[17px] px-1.5 rounded-full bg-tg-accent text-white text-[10.5px] font-semibold flex items-center justify-center tabular-nums">
                            {pinnedPartition.hiddenUnreadCount > 99
                              ? '99+'
                              : pinnedPartition.hiddenUnreadCount}
                          </span>
                        )}
                      </span>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* 会话主滚动列表 + 顶部交界动态羽化衔接帷幕（静止态清透微边，滚动态平滑转化余弦渐隐与悬浮纵深微影） */}
        <div
          ref={scrollSeamHostRef}
          data-pinned-dock-active={
            pinnedRailOpen || showPinnedDialogs ? '1' : '0'
          }
          className="tg-scroll-seam-host relative flex-1 min-h-0 flex flex-col"
        >
          <div
            aria-hidden="true"
            data-tg-pinned-hairline="1"
            className="tg-pinned-dock-hairline pointer-events-none absolute inset-x-0 top-0 h-px z-20"
          />
          <div
            aria-hidden="true"
            data-tg-scroll-seam="1"
            className="tg-pinned-scroll-seam pointer-events-none absolute inset-x-0 top-0 h-[26px] z-10"
          />

          <div
            ref={listScrollRef}
            onScroll={handleListScroll}
            className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2 pt-1.5 pb-[calc(4rem+env(safe-area-inset-bottom,0px))] space-y-0.5"
          >
        {/* 联系人视图下的邮箱连接异常提示与逐项一键重认证入口 */}
        {viewMode === 'sender' && (() => {
          const targetErrors =
            accountScopeId > 0
              ? accounts.filter(
                  (a) =>
                    a.id === accountScopeId &&
                    a.status === 'error' &&
                    Boolean(a.last_error)
                )
              : accounts.filter(
                  (a) => a.status === 'error' && Boolean(a.last_error)
                );
          if (targetErrors.length === 0) return null;

          if (targetErrors.length === 1) {
            const primaryAcc = targetErrors[0];
            const parsedErr = parseAccountConnectionError(primaryAcc.last_error);
            return (
              <div
                onClick={() => onEditAccount(primaryAcc)}
                className="mx-0.5 mb-1.5 p-2.5 rounded-xl bg-rose-50/90 hover:bg-rose-100/70 dark:bg-rose-950/35 dark:hover:bg-rose-950/50 border border-rose-200/90 dark:border-rose-500/35 cursor-pointer transition-colors space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-1.5 text-xs font-semibold text-rose-800 dark:text-rose-200">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                    <span className="truncate">
                      {primaryAcc.display_name || primaryAcc.email}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEditAccount(primaryAcc);
                    }}
                    className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold shadow-2xs cursor-pointer transition-colors"
                  >
                    {parsedErr.kind === 'auth' ? (
                      <KeyRound className="w-3 h-3" />
                    ) : (
                      <SlidersHorizontal className="w-3 h-3" />
                    )}
                    <span>
                      {parsedErr.kind === 'auth'
                        ? tr('重新认证', 'Re-auth')
                        : tr('立即修复', 'Fix')}
                    </span>
                  </button>
                </div>
                <div className="text-[11px] leading-snug text-rose-800/95 dark:text-rose-200/90 line-clamp-2 break-words pl-5">
                  {parsedErr.summary}
                </div>
              </div>
            );
          }

          return (
            <div className="mx-0.5 mb-1.5 p-2 rounded-xl bg-rose-50/90 dark:bg-rose-950/35 border border-rose-200/90 dark:border-rose-500/35 space-y-1.5">
              <div className="px-1 flex items-center justify-between gap-2 text-[11.5px] font-semibold text-rose-800 dark:text-rose-200">
                <span className="inline-flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                  <span>
                    {tr(
                      `${targetErrors.length} 个邮箱连接异常`,
                      `${targetErrors.length} Mailboxes Failed`
                    )}
                  </span>
                </span>
                <span className="text-[10.5px] font-normal text-rose-700/80 dark:text-rose-300/80">
                  {tr('点击对应邮箱修复', 'Select to fix')}
                </span>
              </div>

              <div className="space-y-1 max-h-44 overflow-y-auto pr-0.5">
                {targetErrors.map((errAcc) => {
                  const errParsed = parseAccountConnectionError(errAcc.last_error);
                  return (
                    <div
                      key={errAcc.id}
                      onClick={() => onEditAccount(errAcc)}
                      title={`${errAcc.email} · ${errParsed.summary}`}
                      className="px-2 py-1.5 rounded-lg bg-white/80 hover:bg-white dark:bg-black/25 dark:hover:bg-black/40 border border-rose-200/70 dark:border-rose-500/25 cursor-pointer transition-colors space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px] font-semibold text-rose-900 dark:text-rose-100 truncate">
                          {errAcc.display_name
                            ? `${errAcc.display_name} (${errAcc.email})`
                            : errAcc.email}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditAccount(errAcc);
                          }}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[10.5px] font-semibold shadow-2xs cursor-pointer transition-colors"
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
                      </div>
                      <div className="text-[10.5px] leading-snug text-rose-700 dark:text-rose-300/90 truncate">
                        {errParsed.summary}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* 顶部折叠「归档会话夹 (Archived Chats)」入口 */}
        {showArchiveBanner && (
          <div
            onClick={() => onToggleArchivedView(true)}
            className="tg-chat-row flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] cursor-pointer"
          >
            <div className="w-10 h-10 rounded-full bg-black/[0.06] dark:bg-white/[0.08] text-[#6e6e73] dark:text-tg-muted flex items-center justify-center shrink-0">
              <Archive className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[#1d1d1f] dark:text-tg-text">
                  {tr('归档聊天', 'Archived Chats')}
                </div>
                <div className="text-[11.5px] text-[#86868b] dark:text-tg-subtle truncate">
                  {tr(
                    `已折叠 ${archived.thread_count} 个通知或低频发件人`,
                    `${archived.thread_count} low-priority ${
                      archived.thread_count === 1 ? 'sender' : 'senders'
                    } folded`
                  )}
                </div>
              </div>
              {archived.unread_count > 0 && (
                <span className="shrink-0 min-w-[18px] h-[18px] px-1.5 rounded-full bg-black/24 text-white dark:bg-white/22 dark:text-tg-text text-[11px] font-semibold flex items-center justify-center tabular-nums">
                  {archived.unread_count > 99 ? '99+' : archived.unread_count}
                </span>
              )}
            </div>
          </div>
        )}

        {/* 空状态引导 */}
        {accounts.length === 0 ? (
          <div className="m-2.5 p-5 rounded-2xl bg-white dark:bg-tg-input border border-black/[0.07] dark:border-white/[0.08] text-center shadow-2xs">
            <p className="text-xs text-[#6e6e73] dark:text-tg-muted leading-relaxed mb-3">
              {IS_LITE_EDITION
                ? tr(
                    '尚未添加任何邮箱账号。添加后即可像对话一样实时收信与接码。',
                    'No mailbox connected yet. Add one to receive emails and OTP codes in a clean chat feed.'
                  )
                : tr(
                    '尚未添加任何邮箱账号。添加后即可像对话一样实时收信、接码与回信。',
                    'No mailbox connected yet. Add one to read, grab OTPs, and reply in a clean chat feed.'
                  )}
            </p>
            <button
              type="button"
              onClick={onOpenAddAccount}
              className="w-full py-2 px-3 rounded-xl bg-tg-accent hover:bg-tg-accent-hover text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              {tr('+ 添加或批量导入邮箱', '+ Add or Batch-Import Mailboxes')}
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
                <div className="w-11 h-11 rounded-full bg-slate-200/80 dark:bg-tg-input shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-28 rounded bg-slate-200/80 dark:bg-tg-input" />
                  <div className="h-2.5 w-44 rounded bg-slate-100 dark:bg-tg-surface" />
                </div>
              </div>
            ))}
          </div>
        ) : viewMode === 'sender' ? (
          senders.length === 0 ? (
            <div className="py-12 px-4 text-center text-xs text-slate-400 dark:text-tg-faint space-y-2">
              <div>
                {viewingArchived
                  ? tr('归档夹内暂无会话', 'No archived chats')
                  : activeFolderId > 0
                  ? tr(
                      '此自定义文件夹内暂无匹配的会话',
                      'No conversations in this custom folder yet'
                    )
                  : tr('暂无匹配的联系人对话', 'No matching conversations')}
              </div>
              {activeFolderId > 0 && folderMap.get(activeFolderId) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = folderMap.get(activeFolderId);
                    if (target) onEditFolder(target);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-selected dark:text-white font-medium cursor-pointer"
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
                  className="w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-xs font-semibold text-slate-600 hover:bg-slate-100/80 dark:text-tg-muted dark:hover:bg-tg-surface transition-colors cursor-pointer"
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
                    <span className="text-[11px] font-normal text-slate-400 dark:text-tg-faint tabular-nums">
                      {group.items.length}
                    </span>
                  </span>

                  {group.unreadTotal > 0 && (
                    <span className="px-1.5 py-[1px] rounded-full bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-elevated dark:text-tg-accent-soft text-[10.5px] font-semibold tabular-nums">
                      {tr(
                        `${group.unreadTotal} 未读`,
                        `${group.unreadTotal} unread`
                      )}
                    </span>
                  )}
                </button>

                {!group.collapsed && (
                  <div className="mt-0.5 space-y-0.5">
                    {group.items.map((item) => renderSenderRowItem(item))}
                  </div>
                )}
              </div>
            ))
          ) : groupSortMode === 'unread_first' ? (
            unreadFirstRows.map(({ item, tier, showTierHeader }) => (
              <React.Fragment key={item.sender_key}>
                {showTierHeader && (
                  <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-semibold text-slate-400 dark:text-tg-faint select-none">
                    {tier === 'unread'
                      ? tr('待处理 · 未读会话', 'Needs Attention · Unread')
                      : tier === 'starred'
                      ? tr('重点跟进 · 星标会话', 'Starred Threads')
                      : tr('已读会话', 'Read Conversations')}
                  </div>
                )}
                {renderSenderRowItem(item)}
              </React.Fragment>
            ))
          ) : groupSortMode === 'volume' ? (
            senders.map((item) => renderSenderRowItem(item))
          ) : hasPinnedDialogsDock ? (
            unpinnedRowsInList.map((item) => renderSenderRowItem(item))
          ) : (
            senderRowsWithBuckets.map(({ item, showPinnedDivider }) => (
              <React.Fragment key={item.sender_key}>
                {showPinnedDivider && (
                  <div
                    role="separator"
                    data-tg-pinned-divider="1"
                    className="-mx-2 mt-0.5 mb-1.5 h-px bg-black/[0.08] dark:bg-white/[0.11]"
                  />
                )}
                {renderSenderRowItem(item)}
              </React.Fragment>
            ))
          )
        ) : channels.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400 dark:text-tg-faint">
            {tr('暂无匹配的邮箱频道', 'No matching mailbox channels')}
          </div>
        ) : (
          channels.map((ch) => {
            const selected =
              activeChat?.kind === 'channel' &&
              activeChat.accountId === ch.account_id;
            const rawAccount = accounts.find((a) => a.id === ch.account_id);
            return (
              <TelegramChannelRow
                key={ch.account_id}
                channel={ch}
                rawAccount={rawAccount}
                selected={selected}
                onSelectChat={onSelectChat}
                onSyncAccount={onSyncAccount}
                onFullSyncAccount={onFullSyncAccount}
                onEditAccount={onEditAccount}
              />
            );
          })
        )}

        {canLoadMoreThreads && (
          <div ref={loadMoreSentinelRef} className="py-2.5 px-2 text-center">
            <button
              type="button"
              disabled={loadingMoreThreads}
              onClick={() => onLoadMoreThreads?.(true)}
              className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-full text-[11.5px] font-medium transition-colors tabular-nums ${
                loadingMoreThreads
                  ? 'text-[#86868b] dark:text-tg-subtle cursor-default'
                  : loadMoreThreadsFailed
                  ? 'text-amber-600 hover:bg-amber-500/10 dark:text-amber-400 dark:hover:bg-amber-500/15 cursor-pointer'
                  : 'text-tg-accent-ink hover:bg-black/[0.045] dark:text-tg-accent-soft dark:hover:bg-white/[0.07] cursor-pointer'
              }`}
            >
              {loadingMoreThreads && (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              )}
              <span>
                {loadingMoreThreads
                  ? tr(
                      `正在加载更多会话... (${senders.length} / ${effectiveTotalSenders})`,
                      `Loading more chats... (${senders.length} / ${effectiveTotalSenders})`
                    )
                  : loadMoreThreadsFailed
                  ? tr(
                      `加载失败，点击重试 (${senders.length} / ${effectiveTotalSenders})`,
                      `Load failed, tap to retry (${senders.length} / ${effectiveTotalSenders})`
                    )
                  : tr(
                      `加载更多会话 (${senders.length} / ${effectiveTotalSenders})`,
                      `Load more chats (${senders.length} / ${effectiveTotalSenders})`
                    )}
              </span>
            </button>
          </div>
        )}
          </div>
        </div>
      </div>

      {ctxMenu && (
        <TelegramChatContextMenu
          ctxMenu={ctxMenu}
          customFolders={customFolders}
          onClose={() => setCtxMenu(null)}
          onPrefAction={onPrefAction}
          onEditFolder={onEditFolder}
          onToggleFolderMembership={onToggleFolderMembership}
          onOpenCreateFolder={onOpenCreateFolder}
          onMarkSenderRead={onMarkSenderRead}
          onEditSenderAlias={onEditSenderAlias}
        />
      )}
    </aside>
  );
};
