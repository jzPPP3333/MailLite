import React, { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  BellOff,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Code2,
  Folder,
  FolderPlus,
  KeyRound,
  Loader2,
  PanelLeft,
  PanelLeftOpen,
  Pin,
  Receipt,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Users,
  X,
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
import {
  usePopoverPresence,
  useRetainedValue,
} from '../hooks/useAnimeMotion';
import {
  useMiniRailDockDrum,
} from '../hooks/useVerticalDockDrum';
import { useUpdateAvailability } from '../hooks/useUpdateAvailability';
import { useI18n } from '../i18n';
import type { ThemeMode } from '../theme';
import { parseAccountConnectionError } from '../utils/accountError';
import { formatUpdateBadgeHint } from '../utils/updateAvailability';
import {
  isOfficialFeedbackEmail,
  shouldHideFeedbackBotForOfficialSelf,
} from '../utils/officialFeedback';
import { shouldAutoLoadNextOnScroll } from '../utils/pagination';
import { extractSearchHighlightTerms } from '../utils/searchQuery';
import {
  invertThreadSelectionKeys,
  pruneSelectedThreadKeys,
  selectThreadKeyRange,
  selectUnreadThreadKeys,
  summarizeThreadSelection,
  toggleSelectAllThreadKeys,
  toggleThreadSelectionKey,
} from '../utils/mailSelection';
import {
  PANE_COLLAPSE_FLIP_EVENT,
  PANE_TRANSITION_SETTLED_EVENT,
  type PaneCollapseFlipDetail,
  finishPaneCollapseTransition,
  isPaneTransitioning,
  markQuietPaneScrolling,
} from '../utils/paneMotionCoordinator';
import {
  TG_ACTION_BOT_VIRTUAL_KEY,
  TG_MAX_VISIBLE_PINNED_DIALOGS,
  TG_OTP_BOT_VIRTUAL_KEY,
  buildPinnedFoldToggleTitle,
  buildPinnedStripToggleTitle,
  computePinnedScrollMorphProgress,
  computePinnedScrollMorphRange,
  computePinnedScrollSeamProgress,
  evaluatePinnedScrollMorphVisuals,
  findOTPBotTimeInsertIndex,
  partitionPinnedDialogs,
  resolveActionBotListPlacement,
  resolveActivePinnedScrollHost,
  resolveOTPBotListPlacement,
  resolvePinnedMorphIdleSettleTarget,
  resolveSelectionScrollSyncScope,
  scrollChildIntoContainerNearest,
  shouldDismissPinnedScrollPeek,
  shouldPinDialogsDock,
  shouldShowActionBotInPinnedStrip,
  shouldShowOTPBotInPinnedStrip,
  shouldShowPinnedStripRail,
  stepPinnedMorphFollower,
} from '../utils/tgPinnedStripState';
import {
  TelegramActionBotContextMenu,
  TelegramActionBotRow,
  TelegramChannelRow,
  TelegramChatContextMenu,
  TelegramOTPBotContextMenu,
  TelegramOTPBotRow,
  TelegramSenderRow,
  resolveThreadScene,
  type ActionBotContextMenuState,
  type ContextMenuState,
  type OTPBotContextMenuState,
} from './chatlist/TelegramChatRows';
import { TelegramChatTopBar } from './chatlist/TelegramChatTopBar';
import { TelegramPinnedStrip } from './chatlist/TelegramPinnedStrip';
import {
  TG_SCENE_ORDER,
  cleanPreviewText,
  formatSceneLabel,
  getAvatarGradient,
  getThreadTimeBucket,
} from './tgUtils';

export type TGViewMode = 'sender' | 'channel';
export type TGFolderFilter = 'all' | 'unread' | 'otp' | 'starred' | 'spam';

export type ActiveChatTarget =
  | { kind: 'otp_bot' }
  | {
      kind: 'sender';
      senderKey: string;
      senderName: string;
      senderAddress: string;
    }
  | { kind: 'channel'; accountId: number };

/** 行动助手 Bot 虚拟会话：仅存在于 TeleMail 应用内部，不传给既有对话/回复组件，避免破坏其窄联合类型 */
export type TelegramActionBotTarget = { kind: 'action_bot' };
export type TelegramActiveChatTarget = ActiveChatTarget | TelegramActionBotTarget;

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
  activeChat: TelegramActiveChatTarget | null;
  searchQuery: string;
  searchError?: string | null;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  loading: boolean;
  syncingAll: boolean;
  sseConnected: boolean;
  themeMode: ThemeMode;
  desktopCollapsed?: boolean;
  expandedWidthPx?: number | null;
  pinnedStripCollapsed?: boolean;
  onTogglePinnedStrip?: () => void;
  otpBotPinned?: boolean;
  onToggleOTPBotPinned?: () => void;
  actionBotPinned?: boolean;
  onToggleActionBotPinned?: () => void;
  onToggleSidebar?: () => void;
  onExpandSidebar?: () => void;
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
  onSelectChat: (chat: TelegramActiveChatTarget) => void;
  onPrefetchChat?: (chat: TelegramActiveChatTarget) => void;
  actionBotCounts?: {
    tasks_open?: number;
    snoozed?: number;
    upcoming_events?: number;
    upcoming_meetings?: number;
  };
  onLoadMoreThreads?: (manual?: boolean) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onMarkSenderRead: (senderKey: string) => void;
  onMarkAllChatsRead?: () => void | Promise<unknown>;
  markingAllChatsRead?: boolean;
  onBatchMarkSendersRead?: (senderKeys: string[]) => Promise<void>;
  onBatchSenderPrefs?: (
    senderKeys: string[],
    action: 'archive' | 'unarchive' | 'mute' | 'unmute' | 'pin' | 'unpin' | 'block'
  ) => Promise<void>;
  onBatchAddSendersToFolder?: (folderId: number, senderKeys: string[]) => Promise<void>;
  dismissSelectionNonce?: number;
  onSelectionModeChange?: (active: boolean) => void;
  onEditSenderAlias?: (thread: SenderThread) => void;
  onOpenCompose: () => void;
  onSyncAll: () => void | Promise<unknown>;
  onSyncAccount: (id: number) => void | Promise<unknown>;
  onFullSyncAccount?: (id: number) => void;
  onOpenAddAccount: () => void;
  onOpenShareLinks?: () => void;
  onEditAccount: (acc: Account) => void;
  onOpenSettings: () => void;
  onOpenUpdates?: () => void;
  onSetThemeMode: (mode: ThemeMode) => void;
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
  searchError = null,
  searchInputRef,
  loading,
  syncingAll,
  sseConnected,
  themeMode,
  desktopCollapsed = false,
  expandedWidthPx = null,
  pinnedStripCollapsed = true,
  onTogglePinnedStrip,
  otpBotPinned = true,
  onToggleOTPBotPinned,
  actionBotPinned = true,
  onToggleActionBotPinned,
  onToggleSidebar,
  onExpandSidebar,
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
  onPrefetchChat,
  actionBotCounts,
  onLoadMoreThreads,
  onPrefAction,
  onMarkSenderRead,
  onMarkAllChatsRead,
  markingAllChatsRead = false,
  onBatchMarkSendersRead,
  onBatchSenderPrefs,
  onBatchAddSendersToFolder,
  dismissSelectionNonce = 0,
  onSelectionModeChange,
  onEditSenderAlias,
  onOpenCompose,
  onSyncAll,
  onSyncAccount,
  onFullSyncAccount,
  onOpenAddAccount,
  onOpenShareLinks,
  onEditAccount,
  onOpenSettings,
  onOpenUpdates,
  onSetThemeMode,
  onSwitchClassic,
}) => {
  const { tr } = useI18n();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [otpCtxMenu, setOtpCtxMenu] = useState<OTPBotContextMenuState | null>(null);
  const [actionCtxMenu, setActionCtxMenu] = useState<ActionBotContextMenuState | null>(null);
  const [swipedKey, setSwipedKey] = useState<string | null>(null);

  // ==================== 左侧会话列表多选（仅在 sender 视图生效） ====================
  const [threadSelectionMode, setThreadSelectionMode] = useState(false);
  const [selectedThreadKeys, setSelectedThreadKeys] = useState<Set<string>>(() => new Set());
  const [threadSelectionAnchorKey, setThreadSelectionAnchorKey] = useState<string | null>(null);
  const [threadBatchBusy, setThreadBatchBusy] = useState(false);
  const [threadFolderMenuOpen, setThreadFolderMenuOpen] = useState(false);
  const [threadFolderMenuPos, setThreadFolderMenuPos] = useState<{
    left: number;
    top: number;
    maxHeight: number;
  } | null>(null);
  const threadFolderPopover = usePopoverPresence<HTMLDivElement>(
    threadFolderMenuOpen && customFolders.length > 0,
    'top left'
  );
  const retainedThreadFolderMenuPos = useRetainedValue(threadFolderMenuPos);
  const sendersRef = useRef(senders);
  sendersRef.current = senders;
  const threadSelectionAnchorRef = useRef(threadSelectionAnchorKey);
  threadSelectionAnchorRef.current = threadSelectionAnchorKey;
  const threadFolderTriggerRef = useRef<HTMLButtonElement | null>(null);
  const threadFolderPopupRef = threadFolderPopover.menuRef;

  const loadedThreadKeys = useMemo(
    () => senders.map((item) => item.sender_key),
    [senders]
  );
  const threadSelectionSummary = useMemo(
    () => summarizeThreadSelection(selectedThreadKeys, senders),
    [selectedThreadKeys, senders]
  );
  const hasUnreadSendersInList = useMemo(
    () => senders.some((item) => item.unread_count > 0),
    [senders]
  );
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollSeamHostRef = useRef<HTMLDivElement | null>(null);
  const desktopCollapsedRef = useRef(desktopCollapsed);
  desktopCollapsedRef.current = desktopCollapsed;
  const capsuleOverlayRef = useRef<HTMLDivElement | null>(null);
  const capsuleVeilRef = useRef<HTMLDivElement | null>(null);
  const stripCardRef = useRef<HTMLDivElement | null>(null);
  const pinnedFlowSlotRef = useRef<HTMLDivElement | null>(null);
  const pinnedRowsRef = useRef<HTMLDivElement | null>(null);
  const pinnedDialogsMotionRef = useRef<HTMLDivElement | null>(null);
  const pinnedListScrollRef = useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const [pinnedStripHeight, setPinnedStripHeight] = useState(52);
  const pinnedStripHeightRef = useRef(52);
  pinnedStripHeightRef.current = pinnedStripHeight;
  const pinnedFlowHeightRef = useRef(0);
  const hasPinnedDialogsDockRef = useRef(false);
  const [scrollAutoCompact, setScrollAutoCompact] = useState(false);
  const scrollAutoCompactRef = useRef(false);
  scrollAutoCompactRef.current = scrollAutoCompact;
  const [scrollPeekAnchor, setScrollPeekAnchor] = useState<number | null>(null);
  const scrollPeekAnchorRef = useRef<number | null>(null);
  scrollPeekAnchorRef.current = scrollPeekAnchor;
  const [pinnedDialogsExpanded, setPinnedDialogsExpanded] = useState(false);
  const onLoadMoreThreadsRef = useRef(onLoadMoreThreads);
  onLoadMoreThreadsRef.current = onLoadMoreThreads;

  // 单滚动流连续物理交接状态（纯 ref + rAF 零 React 重渲染驱动 GPU 合成层）
  const lastScrollTopRef = useRef(0);
  const morphVisualPRef = useRef(0);
  const morphTargetPRef = useRef(0);
  const morphRafRef = useRef(0);
  const morphLastTsRef = useRef(0);
  const morphIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isAutoScrollMorphActiveRef = useRef(false);
  const isPinnedPeekingRef = useRef(false);
  const manualStripOpenRef = useRef(false);
  const onTogglePinnedStripRef = useRef(onTogglePinnedStrip);
  onTogglePinnedStripRef.current = onTogglePinnedStrip;
  const pinnedStripCollapsedRef = useRef(pinnedStripCollapsed);
  pinnedStripCollapsedRef.current = pinnedStripCollapsed;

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

  const actionTotalCount = IS_LITE_EDITION
    ? 0
    : (actionBotCounts?.tasks_open ?? 0) +
      Math.max(
        actionBotCounts?.upcoming_events ?? 0,
        actionBotCounts?.upcoming_meetings ?? 0
      ) +
      (actionBotCounts?.snoozed ?? 0);
  const showActionQuickBot =
    !IS_LITE_EDITION &&
    shouldShowActionBotInPinnedStrip({
      viewingArchived,
      activeFolderId,
      folder,
      actionTotalCount,
      accountsCount: accounts.length,
    });
  const collapsedSceneKey = Object.keys(collapsedScenes)
    .filter((k) => collapsedScenes[k])
    .sort()
    .join(',');
  const drumDockDepsKey = `${viewMode}:${folder}:${activeFolderId}:${groupSortMode}:${viewingArchived}:${accountScopeId}:${senders.length}:${pinnedSenders.length}:${channels.length}:${otpBotPinned ? 1 : 0}:${pinnedStripCollapsed ? 1 : 0}:${actionBotPinned ? 1 : 0}:${actionTotalCount}:${collapsedSceneKey}`;

  // 收起态窄轨：启用微距垂直 macOS 程序坞（1.22x）+ 滚动稳态锁平直保护 + 毛玻璃跟随胶囊（复用同一单轨滚动容器零双列表重影）
  const {
    railShellRef: tgRailShellRef,
    handleDockMouseMove: handleTgDockMouseMove,
    handleDockMouseLeave: handleTgDockMouseLeave,
    dismissDockPreview: dismissTgDockPreview,
    renderDockTooltipPortal: renderTgDockTooltipPortal,
  } = useMiniRailDockDrum({
    collapsed: desktopCollapsed,
    depsKey: drumDockDepsKey,
    externalScrollRef: listScrollRef,
    onReachBottom:
      viewMode === 'sender' &&
      canLoadMoreThreads &&
      !loadingMoreThreads &&
      !loadMoreThreadsFailed
        ? () => onLoadMoreThreads?.(false)
        : undefined,
  });

  const prefersReducedMotionNow = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const stopPinnedMorphLoop = useCallback(() => {
    if (morphRafRef.current !== 0) {
      cancelAnimationFrame(morphRafRef.current);
      morphRafRef.current = 0;
    }
    if (morphIdleTimerRef.current !== null) {
      clearTimeout(morphIdleTimerRef.current);
      morphIdleTimerRef.current = null;
    }
  }, []);

  const clearPinnedMorphInlineStyles = useCallback(() => {
    const stripEl = stripCardRef.current;
    if (stripEl) {
      stripEl.style.opacity = '';
      stripEl.style.transform = '';
      stripEl.style.visibility = '';
      stripEl.style.pointerEvents = '';
      stripEl.style.willChange = '';
    }
    const dlgEl = pinnedDialogsMotionRef.current;
    if (dlgEl) {
      dlgEl.style.opacity = '';
      dlgEl.style.transform = '';
      dlgEl.style.pointerEvents = '';
      dlgEl.style.willChange = '';
    }
  }, []);

  const applyPinnedMorphVisualsToDom = useCallback(
    (progress: number, isAnimating = false, forceAutoMorph = false) => {
      const veilEl = capsuleVeilRef.current;
      const overlayEl = capsuleOverlayRef.current;

      if (!forceAutoMorph && !isAutoScrollMorphActiveRef.current) {
        clearPinnedMorphInlineStyles();
        if (veilEl) {
          if (manualStripOpenRef.current && !desktopCollapsedRef.current) {
            const st = listScrollRef.current?.scrollTop ?? 0;
            veilEl.style.opacity = String(computePinnedScrollSeamProgress(st));
          } else {
            veilEl.style.opacity = '0';
          }
        }
        return;
      }

      const v = evaluatePinnedScrollMorphVisuals(progress);
      const stripEl = stripCardRef.current;
      if (stripEl) {
        if (v.capsuleOpacity <= 0.002) {
          stripEl.style.opacity = '0';
          stripEl.style.transform = 'translate3d(0, -10px, 0) scale(0.962)';
          stripEl.style.visibility = 'hidden';
          stripEl.style.pointerEvents = 'none';
          stripEl.style.willChange = isAnimating ? 'transform, opacity' : '';
        } else {
          stripEl.style.opacity = String(v.capsuleOpacity);
          stripEl.style.transform =
            v.capsuleOpacity >= 0.998
              ? 'translate3d(0, 0, 0) scale(1)'
              : `translate3d(0, ${v.capsuleTranslateYPx}px, 0) scale(${v.capsuleScale})`;
          stripEl.style.visibility = 'visible';
          stripEl.style.pointerEvents = v.capsuleInteractive ? 'auto' : 'none';
          stripEl.style.willChange = isAnimating ? 'transform, opacity' : '';
        }
      }

      if (veilEl) {
        veilEl.style.opacity = String(v.veilOpacity);
      }

      const dlgEl = pinnedDialogsMotionRef.current;
      if (dlgEl) {
        if (isPinnedPeekingRef.current || progress <= 0.002) {
          dlgEl.style.opacity = '';
          dlgEl.style.transform = '';
          dlgEl.style.pointerEvents = '';
          dlgEl.style.willChange = '';
        } else {
          dlgEl.style.opacity = String(v.dialogsOpacity);
          dlgEl.style.transform =
            v.dialogsOpacity <= 0.002
              ? 'translate3d(0, -6px, 0) scale(0.968)'
              : `translate3d(0, ${v.dialogsTranslateYPx}px, 0) scale(${v.dialogsScale})`;
          dlgEl.style.pointerEvents = v.dialogsOpacity < 0.25 ? 'none' : '';
          dlgEl.style.willChange = isAnimating ? 'transform, opacity' : '';
        }
      }

      if (overlayEl && !isPinnedPeekingRef.current) {
        const nextMode = v.semanticCompact ? 'capsule-auto' : 'dialogs';
        if (overlayEl.getAttribute('data-dock-mode') !== nextMode) {
          overlayEl.setAttribute('data-dock-mode', nextMode);
        }
      }

      if (
        !isPinnedPeekingRef.current &&
        v.semanticCompact !== scrollAutoCompactRef.current
      ) {
        scrollAutoCompactRef.current = v.semanticCompact;
        startTransition(() => {
          setScrollAutoCompact(v.semanticCompact);
        });
      }
    },
    [clearPinnedMorphInlineStyles]
  );

  const schedulePinnedMorphTick = useCallback(() => {
    if (morphRafRef.current !== 0) return;
    morphLastTsRef.current =
      typeof performance !== 'undefined' ? performance.now() : Date.now();

    const tick = (nowTs: number) => {
      morphRafRef.current = 0;
      const dt = Math.max(1, nowTs - morphLastTsRef.current);
      morphLastTsRef.current = nowTs;

      const step = stepPinnedMorphFollower({
        current: morphVisualPRef.current,
        target: morphTargetPRef.current,
        deltaMs: dt,
      });
      morphVisualPRef.current = step.value;
      applyPinnedMorphVisualsToDom(step.value, !step.settled);

      if (!step.settled && isAutoScrollMorphActiveRef.current) {
        morphRafRef.current = requestAnimationFrame(tick);
      }
    };

    morphRafRef.current = requestAnimationFrame(tick);
  }, [applyPinnedMorphVisualsToDom]);

  const drivePinnedMorphTo = useCallback(
    (targetProgress: number, immediate = false) => {
      morphTargetPRef.current = targetProgress;
      if (immediate || prefersReducedMotionNow()) {
        if (morphRafRef.current !== 0) {
          cancelAnimationFrame(morphRafRef.current);
          morphRafRef.current = 0;
        }
        const snapped = prefersReducedMotionNow()
          ? targetProgress >= 0.5
            ? 1
            : 0
          : targetProgress;
        morphVisualPRef.current = snapped;
        applyPinnedMorphVisualsToDom(snapped, false);
        return;
      }
      if (Math.abs(morphVisualPRef.current - targetProgress) <= 0.0025) {
        morphVisualPRef.current = targetProgress;
        applyPinnedMorphVisualsToDom(targetProgress, false);
        return;
      }
      schedulePinnedMorphTick();
    },
    [applyPinnedMorphVisualsToDom, schedulePinnedMorphTick]
  );

  const syncScrollMorphFromElement = useCallback(
    (el: HTMLDivElement, immediate = false) => {
      if (desktopCollapsedRef.current || isPaneTransitioning()) return;

      if (!isAutoScrollMorphActiveRef.current) {
        if (manualStripOpenRef.current && capsuleVeilRef.current) {
          capsuleVeilRef.current.style.opacity = String(
            computePinnedScrollSeamProgress(el.scrollTop)
          );
        }
        return;
      }

      const dialogsH =
        pinnedFlowHeightRef.current ||
        pinnedRowsRef.current?.offsetHeight ||
        140;
      const capsuleH = pinnedStripHeightRef.current || 52;
      const rawP = computePinnedScrollMorphProgress({
        hasPinnedDialogsDock: hasPinnedDialogsDockRef.current,
        scrollTop: el.scrollTop,
        dialogsHeight: dialogsH,
        capsuleHeight: capsuleH,
      });

      if (scrollPeekAnchorRef.current !== null) {
        const range = computePinnedScrollMorphRange(dialogsH, capsuleH);
        const backNearTop = el.scrollTop <= range.startPx;
        if (
          backNearTop ||
          shouldDismissPinnedScrollPeek({
            scrollTop: el.scrollTop,
            peekAnchorScrollTop: scrollPeekAnchorRef.current,
          })
        ) {
          scrollPeekAnchorRef.current = null;
          isPinnedPeekingRef.current = false;
          setScrollPeekAnchor(null);
          drivePinnedMorphTo(rawP, immediate);
        } else {
          drivePinnedMorphTo(0, immediate);
        }
        return;
      }

      drivePinnedMorphTo(rawP, immediate);

      if (morphIdleTimerRef.current !== null) {
        clearTimeout(morphIdleTimerRef.current);
        morphIdleTimerRef.current = null;
      }
      if (!immediate) {
        const settleTarget = resolvePinnedMorphIdleSettleTarget(rawP);
        if (settleTarget !== null) {
          morphIdleTimerRef.current = setTimeout(() => {
            morphIdleTimerRef.current = null;
            if (
              !isAutoScrollMorphActiveRef.current ||
              isPinnedPeekingRef.current
            ) {
              return;
            }
            drivePinnedMorphTo(settleTarget, false);
          }, 115);
        }
      }
    },
    [drivePinnedMorphTo]
  );

  // 首次挂载列表本就位于顶部：跳过 scrollTop 写入，避免在整树刚挂载后同步刷新滚动几何触发全量强制布局
  const listResetMountedRef = useRef(false);
  useEffect(() => {
    if (!listResetMountedRef.current) {
      listResetMountedRef.current = true;
      return;
    }
    stopPinnedMorphLoop();
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
    lastScrollTopRef.current = 0;
    if (pinnedListScrollRef.current) {
      pinnedListScrollRef.current.scrollTop = 0;
    }
    morphVisualPRef.current = 0;
    morphTargetPRef.current = 0;
    scrollAutoCompactRef.current = false;
    scrollPeekAnchorRef.current = null;
    isPinnedPeekingRef.current = false;
    setScrollAutoCompact(false);
    setScrollPeekAnchor(null);
    setPinnedDialogsExpanded(false);
    applyPinnedMorphVisualsToDom(0, false);
  }, [
    viewMode,
    folder,
    activeFolderId,
    groupSortMode,
    viewingArchived,
    accountScopeId,
    stopPinnedMorphLoop,
    applyPinnedMorphVisualsToDom,
  ]);

  useEffect(() => {
    return () => {
      stopPinnedMorphLoop();
    };
  }, [stopPinnedMorphLoop]);

  // 键盘 J/K 或 Alt+↑/↓ 切换对话时保持选中项在滚动视口内可见，并自然衔接底部自动加载
  const activeSelectionKey =
    !activeChat
      ? ''
      : activeChat.kind === 'sender'
      ? `sender:${activeChat.senderKey}`
      : activeChat.kind === 'channel'
      ? `channel:${activeChat.accountId}`
      : activeChat.kind === 'otp_bot'
      ? 'otp_bot'
      : 'action_bot';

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

  const forwardVerticalWheelToMainList = useCallback((deltaY: number) => {
    if (!deltaY) return;
    const el = listScrollRef.current;
    if (!el || el.scrollHeight <= el.clientHeight + 1) return;
    el.scrollTop += deltaY;
  }, []);

  const handleListScroll = () => {
    const el = listScrollRef.current;
    if (!el) return;
    lastScrollTopRef.current = el.scrollTop;
    markQuietPaneScrolling(el);
    syncScrollMorphFromElement(el, false);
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
    if (!ctxMenu && !otpCtxMenu && !actionCtxMenu) return;
    const closeCtx = () => {
      setCtxMenu(null);
      setOtpCtxMenu(null);
      setActionCtxMenu(null);
    };
    const onCtxKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        closeCtx();
      }
    };
    window.addEventListener('click', closeCtx);
    window.addEventListener('scroll', closeCtx, true);
    window.addEventListener('keydown', onCtxKeyDown, true);
    return () => {
      window.removeEventListener('click', closeCtx);
      window.removeEventListener('scroll', closeCtx, true);
      window.removeEventListener('keydown', onCtxKeyDown, true);
    };
  }, [ctxMenu, otpCtxMenu, actionCtxMenu]);

  const openContextMenu = useCallback((e: React.MouseEvent, thread: SenderThread) => {
    e.preventDefault();
    e.stopPropagation();
    setOtpCtxMenu(null);
    setActionCtxMenu(null);
    const x = Math.min(e.clientX, window.innerWidth - 236);
    const y = Math.max(12, Math.min(e.clientY, window.innerHeight - 380));
    setCtxMenu({ x, y, thread });
  }, []);

  const openOTPBotContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu(null);
    setActionCtxMenu(null);
    const x = Math.min(e.clientX, window.innerWidth - 236);
    const y = Math.max(12, Math.min(e.clientY, window.innerHeight - 200));
    setOtpCtxMenu({ x, y });
  }, []);

  const openActionBotContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu(null);
    setOtpCtxMenu(null);
    const x = Math.min(e.clientX, window.innerWidth - 236);
    const y = Math.max(12, Math.min(e.clientY, window.innerHeight - 200));
    setActionCtxMenu({ x, y });
  }, []);

  const exitThreadSelectionMode = useCallback(() => {
    setThreadSelectionMode(false);
    setSelectedThreadKeys(new Set());
    setThreadSelectionAnchorKey(null);
    setThreadFolderMenuOpen(false);
  }, []);

  // 切换视图/账号范围/文件夹/归档夹时自动退出多选并清空选中
  useEffect(() => {
    setThreadSelectionMode(false);
    setSelectedThreadKeys(new Set());
    setThreadSelectionAnchorKey(null);
    setThreadBatchBusy(false);
    setThreadFolderMenuOpen(false);
  }, [viewMode, accountScopeId, activeFolderId, viewingArchived, folder]);

  // 会话列表变化时清理已失效的选中 key
  useEffect(() => {
    setSelectedThreadKeys((prev) => {
      if (prev.size === 0) return prev;
      const next = pruneSelectedThreadKeys(prev, loadedThreadKeys);
      if (next.size === prev.size) {
        let same = true;
        for (const key of next) {
          if (!prev.has(key)) {
            same = false;
            break;
          }
        }
        if (same) return prev;
      }
      return next;
    });
  }, [loadedThreadKeys]);

  const prevDismissSelectionNonceRef = useRef(dismissSelectionNonce);
  useEffect(() => {
    if (dismissSelectionNonce !== prevDismissSelectionNonceRef.current) {
      prevDismissSelectionNonceRef.current = dismissSelectionNonce;
      if (dismissSelectionNonce > 0) {
        exitThreadSelectionMode();
      }
    }
  }, [dismissSelectionNonce, exitThreadSelectionMode]);

  const prevThreadSelectionModeRef = useRef(threadSelectionMode);
  useEffect(() => {
    if (prevThreadSelectionModeRef.current !== threadSelectionMode) {
      prevThreadSelectionModeRef.current = threadSelectionMode;
      onSelectionModeChange?.(threadSelectionMode);
    }
  }, [threadSelectionMode, onSelectionModeChange]);

  // 多选态键盘支持：Escape 避让全局弹窗/右键菜单并优先关闭文件夹浮层，Cmd/Ctrl + A 全选/取消全选
  useEffect(() => {
    if (!threadSelectionMode) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (document.querySelector('[data-mh-modal-open="1"]')) return;
      const target = ev.target as HTMLElement | null;
      const isEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable ||
            (typeof target.closest === 'function' &&
              target.closest('[contenteditable="true"]')))
      );
      if (ev.key === 'Escape') {
        if (ctxMenu || otpCtxMenu || actionCtxMenu) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (threadFolderMenuOpen) {
          setThreadFolderMenuOpen(false);
          return;
        }
        exitThreadSelectionMode();
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && (ev.key === 'a' || ev.key === 'A')) {
        if (isEditable) return;
        ev.preventDefault();
        ev.stopPropagation();
        const keys = sendersRef.current.map((item) => item.sender_key);
        setSelectedThreadKeys((prev) => toggleSelectAllThreadKeys(prev, keys));
        setThreadSelectionAnchorKey(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [threadSelectionMode, threadFolderMenuOpen, ctxMenu, otpCtxMenu, actionCtxMenu, exitThreadSelectionMode]);

  useEffect(() => {
    if (desktopCollapsed || customFolders.length === 0) {
      setThreadFolderMenuOpen(false);
    }
  }, [desktopCollapsed, customFolders.length]);

  const updateThreadFolderMenuPos = useCallback(() => {
    const triggerEl = threadFolderTriggerRef.current;
    if (!triggerEl || typeof window === 'undefined') return;
    const rect = triggerEl.getBoundingClientRect();
    const menuWidth = 192;
    const pad = 8;
    const gap = 4;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(pad, Math.min(rect.left, vw - menuWidth - pad));
    const spaceBelow = Math.max(80, vh - rect.bottom - pad - gap);
    const spaceAbove = Math.max(80, rect.top - pad - gap);
    const openUpward = spaceBelow < 160 && spaceAbove > spaceBelow;
    const maxHeight = Math.min(224, openUpward ? spaceAbove : spaceBelow);
    const actualHeight = threadFolderPopupRef.current?.offsetHeight || 0;
    const renderedHeight =
      actualHeight > 0 ? Math.min(actualHeight, maxHeight) : maxHeight;
    const rawTop = openUpward ? rect.top - gap - renderedHeight : rect.bottom + gap;
    const top = Math.max(pad, Math.min(rawTop, vh - pad - renderedHeight));
    setThreadFolderMenuPos((prev) =>
      prev &&
      Math.abs(prev.left - left) < 0.5 &&
      Math.abs(prev.top - top) < 0.5 &&
      Math.abs(prev.maxHeight - maxHeight) < 0.5
        ? prev
        : { left, top, maxHeight }
    );
  }, []);

  useLayoutEffect(() => {
    if (!threadFolderMenuOpen) {
      return;
    }
    updateThreadFolderMenuPos();
    const raf = window.requestAnimationFrame(updateThreadFolderMenuPos);
    const onResize = () => updateThreadFolderMenuPos();
    const onScroll = (e: Event) => {
      if (
        e.target instanceof Node &&
        threadFolderPopupRef.current?.contains(e.target)
      ) {
        return;
      }
      updateThreadFolderMenuPos();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [threadFolderMenuOpen, customFolders.length, updateThreadFolderMenuPos]);

  useEffect(() => {
    if (!threadFolderMenuOpen) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target;
      if (
        target instanceof Node &&
        (threadFolderTriggerRef.current?.contains(target) ||
          threadFolderPopupRef.current?.contains(target))
      ) {
        return;
      }
      setThreadFolderMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('touchstart', onPointerDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('touchstart', onPointerDown, true);
    };
  }, [threadFolderMenuOpen]);

  const handleToggleThreadSelect = useCallback((senderKey: string, shiftKey: boolean) => {
    const orderedKeys = sendersRef.current.map((item) => item.sender_key);
    setSelectedThreadKeys((prev) =>
      shiftKey
        ? selectThreadKeyRange(prev, orderedKeys, threadSelectionAnchorRef.current, senderKey)
        : toggleThreadSelectionKey(prev, senderKey)
    );
    setThreadSelectionAnchorKey(senderKey);
    setThreadSelectionMode(true);
  }, []);

  const handleSelectThreadForBatch = useCallback((thread: SenderThread) => {
    const key = (thread.sender_key || '').trim().toLowerCase();
    if (!key) return;
    setThreadSelectionMode(true);
    setSelectedThreadKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setThreadSelectionAnchorKey(thread.sender_key);
  }, []);

  const handleToggleAllThreadsSelection = useCallback(() => {
    const keys = sendersRef.current.map((item) => item.sender_key);
    setSelectedThreadKeys((prev) => toggleSelectAllThreadKeys(prev, keys));
    setThreadSelectionAnchorKey(null);
  }, []);

  const handleInvertThreadsSelection = useCallback(() => {
    const keys = sendersRef.current.map((item) => item.sender_key);
    setSelectedThreadKeys((prev) => invertThreadSelectionKeys(prev, keys));
    setThreadSelectionAnchorKey(null);
  }, []);

  const handleSelectUnreadThreads = useCallback(() => {
    setSelectedThreadKeys(selectUnreadThreadKeys(sendersRef.current));
    setThreadSelectionAnchorKey(null);
  }, []);

  const runThreadBatchTask = useCallback(
    async (task: () => Promise<void>) => {
      if (threadBatchBusy) return;
      setThreadBatchBusy(true);
      try {
        await task();
      } catch {
        // 失败提示由上层统一处理
      } finally {
        setThreadBatchBusy(false);
      }
    },
    [threadBatchBusy]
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

  const showFeedbackBot =
    !IS_LITE_EDITION &&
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
    showActionBot: showActionQuickBot,
    showFeedbackBot,
    viewMode,
    pinnedSendersCount: pinnedSenders.length,
  });

  // 首屏数据落定并完成首帧静态排版后再激活高度/变形 CSS transition，消除进页/刷新时置顶区从 0px 推挤列表的抽屉残帧
  const [genieReady, setGenieReady] = useState(false);
  useEffect(() => {
    if (genieReady) return;
    if (loading && senders.length === 0 && channels.length === 0) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setGenieReady(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [genieReady, loading, senders.length, channels.length]);

  const pinnedStripToggleTitle = useMemo(
    () =>
      buildPinnedStripToggleTitle({
        collapsed: pinnedStripCollapsed,
        lastOtpCode: otpBot.last_otp_code,
        otpUnreadCount: otpBot.unread_count,
        feedbackUnreadCount: showFeedbackBot ? feedbackUnreadCount : 0,
        actionBadgeCount: actionTotalCount,
        pinnedSendersCount: viewMode === 'sender' ? visiblePinnedSendersCount : 0,
        tr,
      }),
    [
      pinnedStripCollapsed,
      otpBot.last_otp_code,
      otpBot.unread_count,
      showFeedbackBot,
      feedbackUnreadCount,
      actionTotalCount,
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

  const searchHighlightTerms = useMemo(
    () => extractSearchHighlightTerms(searchQuery),
    [searchQuery]
  );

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
  const unpinnedTimestamps = useMemo(
    () => unpinnedRowsInList.map((item) => item.last_received_at),
    [unpinnedRowsInList]
  );

  const showOTPQuickBot = shouldShowOTPBotInPinnedStrip({
    viewingArchived,
    activeFolderId,
    folder,
    otpUnreadCount: otpBot.unread_count,
  });
  const showFeedbackQuickBot =
    activeFolderId === 0 && accountScopeId === 0 && folder === 'all';
  const manualStripOpen = canShowPinnedRail && !pinnedStripCollapsed;
  const manualStripShowingOTPBot = manualStripOpen && showOTPQuickBot;
  const manualStripShowingActionBot = manualStripOpen && showActionQuickBot;

  const actionBotPlacement = useMemo(
    () =>
      IS_LITE_EDITION
        ? {
            showInPinnedDock: false,
            showInMainList: false,
            insertBeforeIndex: -1,
          }
        : resolveActionBotListPlacement({
            viewMode,
            viewingArchived,
            activeFolderId,
            folder,
            groupSortMode,
            searchQuery,
            manualStripShowingActionBot,
            desktopCollapsed,
            accountsCount: accounts.length,
            actionBotPinned,
            actionTotalCount,
          }),
    [
      viewMode,
      viewingArchived,
      activeFolderId,
      folder,
      groupSortMode,
      searchQuery,
      manualStripShowingActionBot,
      desktopCollapsed,
      accounts.length,
      actionBotPinned,
      actionTotalCount,
    ]
  );

  const otpBotPlacement = useMemo(
    () =>
      resolveOTPBotListPlacement({
        viewMode,
        viewingArchived,
        activeFolderId,
        folder,
        groupSortMode,
        searchQuery,
        manualStripShowingOTPBot,
        desktopCollapsed,
        accountsCount: accounts.length,
        otpBotPinned,
        otpTotalCount: otpBot.total_count,
        otpUnreadCount: otpBot.unread_count,
        otpLastReceivedAt: otpBot.last_received_at,
        otpLastCode: otpBot.last_otp_code,
        otpLastSenderName: otpBot.last_sender_name,
        otpLastSubject: otpBot.last_subject,
        unpinnedTimestamps,
        leadingPinnedCount: pinnedRowsInList.length,
      }),
    [
      viewMode,
      viewingArchived,
      activeFolderId,
      folder,
      groupSortMode,
      searchQuery,
      manualStripShowingOTPBot,
      desktopCollapsed,
      accounts.length,
      otpBotPinned,
      otpBot.total_count,
      otpBot.unread_count,
      otpBot.last_received_at,
      otpBot.last_otp_code,
      otpBot.last_sender_name,
      otpBot.last_subject,
      unpinnedTimestamps,
      pinnedRowsInList.length,
    ]
  );

  type PinnedDockEntry =
    | {
        kind: 'otp_bot';
        sender_key: typeof TG_OTP_BOT_VIRTUAL_KEY;
        sender_name: string;
        unread_count: number;
        is_muted: false;
      }
    | {
        kind: 'action_bot';
        sender_key: typeof TG_ACTION_BOT_VIRTUAL_KEY;
        sender_name: string;
        unread_count: number;
        is_muted: false;
      }
    | {
        kind: 'sender';
        sender_key: string;
        sender_name: string;
        sender_address: string;
        unread_count: number;
        is_muted: boolean;
        thread: SenderThread;
      };

  const pinnedDockEntries = useMemo<PinnedDockEntry[]>(() => {
    const out: PinnedDockEntry[] = [];
    if (otpBotPlacement.showInPinnedDock) {
      out.push({
        kind: 'otp_bot',
        sender_key: TG_OTP_BOT_VIRTUAL_KEY,
        sender_name: tr('验证码速递 Bot', 'OTP Express Bot'),
        unread_count: otpBot.unread_count,
        is_muted: false,
      });
    }
    if (actionBotPlacement.showInPinnedDock) {
      out.push({
        kind: 'action_bot',
        sender_key: TG_ACTION_BOT_VIRTUAL_KEY,
        sender_name: tr('行动助手', 'Action Assistant'),
        unread_count: actionTotalCount,
        is_muted: false,
      });
    }
    for (const thread of pinnedRowsInList) {
      out.push({
        kind: 'sender',
        sender_key: thread.sender_key,
        sender_name: thread.sender_name,
        sender_address: thread.sender_address,
        unread_count: thread.unread_count,
        is_muted: thread.is_muted,
        thread,
      });
    }
    return out;
  }, [otpBotPlacement.showInPinnedDock, otpBot.unread_count, actionBotPlacement.showInPinnedDock, actionTotalCount, pinnedRowsInList, tr]);

  // 单轨原位架构：纵向置顶对话框在展开与窄轨收起态全程常驻原位（仅在窄轨态隐去托盘外框并将同一列头像平滑水平居中），彻底消除双列表错位重影与拖出空白
  const hasPinnedDialogsDock = shouldPinDialogsDock({
    viewMode,
    viewingArchived,
    searchQuery,
    groupSortMode,
    pinnedRowsCount: pinnedDockEntries.length,
    isInitialEmptyLoading: loading && senders.length === 0,
  });
  hasPinnedDialogsDockRef.current = hasPinnedDialogsDock;

  useEffect(() => {
    if (!hasPinnedDialogsDock) {
      if (scrollAutoCompact) setScrollAutoCompact(false);
      if (scrollPeekAnchor !== null) setScrollPeekAnchor(null);
    }
  }, [hasPinnedDialogsDock, scrollAutoCompact, scrollPeekAnchor]);

  const canMountCapsuleDock = canShowPinnedRail || hasPinnedDialogsDock;
  const isPinnedPeeking =
    hasPinnedDialogsDock &&
    pinnedStripCollapsed &&
    scrollPeekAnchor !== null;
  const isAutoScrollMorphActive =
    !desktopCollapsed && hasPinnedDialogsDock && !manualStripOpen;
  manualStripOpenRef.current = manualStripOpen;
  isPinnedPeekingRef.current = isPinnedPeeking;
  isAutoScrollMorphActiveRef.current = isAutoScrollMorphActive;

  const autoCapsuleOpen =
    hasPinnedDialogsDock && scrollAutoCompact && !isPinnedPeeking;
  // 展开态下胶囊栏的显隐意图（与侧栏收起态正交分离：收起态由外层 .tg-capsule-overlay 在 Frame 0 同步淡隐/淡现）
  const expandedPinnedRailOpen = manualStripOpen || autoCapsuleOpen;
  const pinnedRailOpen = !desktopCollapsed && expandedPinnedRailOpen;
  const effectiveStripCollapsed = !pinnedRailOpen;

  const handleTogglePinnedDockMode = useCallback(() => {
    const isCollapsedPref = pinnedStripCollapsedRef.current;
    const isAutoCompact = scrollAutoCompactRef.current;
    const peekAnchor = scrollPeekAnchorRef.current;
    const hasDialogs = hasPinnedDialogsDockRef.current;

    if (hasDialogs && isAutoCompact && peekAnchor === null && isCollapsedPref) {
      const listEl = listScrollRef.current;
      const curScrollTop = listEl?.scrollTop ?? 0;
      const dialogsH =
        pinnedFlowHeightRef.current ||
        pinnedRowsRef.current?.offsetHeight ||
        180;
      // 距顶部近在咫尺时直接丝滑滚回顶部展开原位对话框；身处列表深处时原地悬浮窥视，不丢失阅读位置
      if (listEl && curScrollTop <= dialogsH + 24) {
        listEl.scrollTo({
          top: 0,
          behavior: prefersReducedMotionNow() ? 'auto' : 'smooth',
        });
        return;
      }
      scrollPeekAnchorRef.current = curScrollTop;
      isPinnedPeekingRef.current = true;
      setScrollPeekAnchor(curScrollTop);
      drivePinnedMorphTo(0, false);
      return;
    }

    if (hasDialogs && isAutoCompact && peekAnchor !== null && isCollapsedPref) {
      scrollPeekAnchorRef.current = null;
      isPinnedPeekingRef.current = false;
      setScrollPeekAnchor(null);
      drivePinnedMorphTo(1, false);
      return;
    }

    // 从手动常驻置顶栏切回置顶对话框时，若列表已滚至深处则同步激活原地窥视，确保立即可见
    if (!isCollapsedPref && hasDialogs) {
      const listEl = listScrollRef.current;
      const curScrollTop = listEl?.scrollTop ?? 0;
      const dialogsH =
        pinnedFlowHeightRef.current ||
        pinnedRowsRef.current?.offsetHeight ||
        180;
      if (listEl && curScrollTop > 24 && curScrollTop <= dialogsH + 24) {
        listEl.scrollTo({
          top: 0,
          behavior: prefersReducedMotionNow() ? 'auto' : 'smooth',
        });
      } else if (curScrollTop > dialogsH + 24) {
        scrollAutoCompactRef.current = true;
        setScrollAutoCompact(true);
        scrollPeekAnchorRef.current = curScrollTop;
        isPinnedPeekingRef.current = true;
        setScrollPeekAnchor(curScrollTop);
      }
    }

    onTogglePinnedStripRef.current?.();
  }, [drivePinnedMorphTo]);

  useEffect(() => {
    if (pinnedDockEntries.length <= TG_MAX_VISIBLE_PINNED_DIALOGS) {
      if (pinnedDialogsExpanded) {
        setPinnedDialogsExpanded(false);
      }
    }
  }, [pinnedDockEntries.length, pinnedDialogsExpanded]);

  const handleTogglePinnedDialogsFold = () => {
    if (pinnedDialogsExpanded && pinnedListScrollRef.current) {
      pinnedListScrollRef.current.scrollTop = 0;
    }
    setPinnedDialogsExpanded((prev) => !prev);
  };

  const activePinnedDockKey =
    activeChat?.kind === 'action_bot'
      ? TG_ACTION_BOT_VIRTUAL_KEY
      : activeChat?.kind === 'otp_bot'
      ? TG_OTP_BOT_VIRTUAL_KEY
      : activeChat?.kind === 'sender'
      ? activeChat.senderKey
      : '';

  const pinnedPartition = useMemo(
    () =>
      partitionPinnedDialogs(
        pinnedDockEntries,
        pinnedDialogsExpanded,
        activePinnedDockKey
      ),
    [pinnedDockEntries, pinnedDialogsExpanded, activePinnedDockKey]
  );

  const showPinnedDialogs =
    hasPinnedDialogsDock && (!pinnedRailOpen || isPinnedPeeking);
  const pinnedStripSenders = useMemo(
    () =>
      hasPinnedDialogsDock && pinnedRowsInList.length > 0
        ? pinnedRowsInList
        : pinnedSenders,
    [hasPinnedDialogsDock, pinnedRowsInList, pinnedSenders]
  );

  const pinnedPreviewDots = useMemo(() => {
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
    const fallbacks = [
      'from-sky-400 to-blue-500',
      'from-violet-400 to-indigo-500',
    ];
    let fi = 0;
    while (dots.length < 3) {
      dots.push({ gradient: fallbacks[fi++] });
    }
    return dots;
  }, [otpBot.unread_count, pinnedSenders, showFeedbackBot]);

  const prevSelectionScrollSyncRef = useRef<{
    selectionKey: string;
    pinnedDialogsExpanded: boolean;
    pinnedRailOpen: boolean;
  }>({
    selectionKey: '',
    pinnedDialogsExpanded: false,
    pinnedRailOpen: false,
  });

  useEffect(() => {
    const prev = prevSelectionScrollSyncRef.current;
    const selectionChanged = prev.selectionKey !== activeSelectionKey;
    const pinnedDialogsExpandedChanged =
      prev.pinnedDialogsExpanded !== pinnedDialogsExpanded;
    const pinnedRailOpenChanged = prev.pinnedRailOpen !== pinnedRailOpen;
    prevSelectionScrollSyncRef.current = {
      selectionKey: activeSelectionKey,
      pinnedDialogsExpanded,
      pinnedRailOpen,
    };

    if (!activeSelectionKey) return;

    const host = resolveActivePinnedScrollHost({
      pinnedRailOpen,
      showPinnedDialogs,
    });
    const scope = resolveSelectionScrollSyncScope({
      selectionChanged,
      pinnedDialogsExpandedChanged,
      pinnedRailOpenChanged,
      host,
    });

    if (scope.allowStripScroll) {
      const stripScrollEl = capsuleOverlayRef.current?.querySelector<HTMLElement>(
        '[data-tg-strip-scroll="1"]'
      );
      const stripSelected = stripScrollEl?.querySelector<HTMLElement>(
        '[data-tg-strip-selected="1"]'
      );
      if (stripScrollEl && stripSelected) {
        scrollChildIntoContainerNearest(stripScrollEl, stripSelected, 'x', 12);
        return;
      }
    } else if (scope.allowPinnedDialogsScroll) {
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

    // 仅在选中会话本身变化时才允许自动滚动主列表，避免上下滑动触发置顶胶囊交接或展开置顶托盘时将左栏强拽回下方选中项
    if (!scope.allowMainListScroll) return;

    const rootEl = listScrollRef.current;
    if (!rootEl || rootEl.clientHeight <= 0) return;
    // 若胶囊栏正吸顶悬浮，只定位普通会话列表内的选中行，避免把流顶已滑出的置顶行强拉回顶
    const selectedEl = pinnedRailOpen
      ? rootEl.querySelector<HTMLElement>(
          '[data-tg-main-stream="1"] [data-tg-selected="1"]'
        )
      : rootEl.querySelector<HTMLElement>('[data-tg-selected="1"]');
    const topSafePad = pinnedRailOpen
      ? (pinnedStripHeightRef.current || 52) + 6
      : 6;
    if (
      selectedEl &&
      scrollChildIntoContainerNearest(rootEl, selectedEl, 'y', 6, topSafePad)
    ) {
      syncScrollMorphFromElement(rootEl, false);
    }
  }, [
    activeSelectionKey,
    pinnedDialogsExpanded,
    pinnedRailOpen,
    showPinnedDialogs,
    syncScrollMorphFromElement,
  ]);

  // 退场保帧：从有置顶邮箱切向 0 置顶邮箱时保留退场行 DOM 随折叠网格同步上收淡出，消除黑洞塌陷
  const [exitingPinned, setExitingPinned] = useState<{
    partition: typeof pinnedPartition;
    scopeId: number;
  } | null>(null);
  const lastLivePinnedRef = useRef<{
    partition: typeof pinnedPartition;
    scopeId: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (hasPinnedDialogsDock) {
      lastLivePinnedRef.current = {
        partition: pinnedPartition,
        scopeId: accountScopeId,
      };
      if (exitingPinned !== null) {
        setExitingPinned(null);
      }
      return;
    }
    if (genieReady && lastLivePinnedRef.current) {
      const snap = lastLivePinnedRef.current;
      lastLivePinnedRef.current = null;
      setExitingPinned(snap);
      const timer = setTimeout(() => {
        setExitingPinned(null);
      }, 300);
      return () => clearTimeout(timer);
    }
    lastLivePinnedRef.current = null;
  }, [hasPinnedDialogsDock, pinnedPartition, accountScopeId, genieReady, exitingPinned]);

  const effectivePinned = hasPinnedDialogsDock
    ? { partition: pinnedPartition, scopeId: accountScopeId }
    : exitingPinned;
  const shouldMountPinnedDialogs = Boolean(
    effectivePinned && effectivePinned.partition.visibleItems.length > 0
  );

  // 主会话列表双缓冲叠化状态：切换 accountScopeId 新数据到达时，旧快照原位柔和消融、新列表同帧微浮叠化
  const currentMainRowsRef = useRef<{ rows: SenderThread[]; scopeId: number }>({
    rows: [],
    scopeId: accountScopeId,
  });
  if (viewMode === 'sender') {
    // 快照覆盖整屏可见行（最多 40 行），避免旧列表条目多时下半截在切换瞬间硬消失
    currentMainRowsRef.current = {
      rows: (hasPinnedDialogsDock ? unpinnedRowsInList : senders).slice(0, 40),
      scopeId: accountScopeId,
    };
  }
  const prevScopeIdForAnimRef = useRef<number>(accountScopeId);
  const pendingScopeSnapshotRef = useRef<{
    rows: SenderThread[];
    scopeId: number;
  } | null>(null);
  const [leavingStreamSnapshot, setLeavingStreamSnapshot] = useState<{
    rows: SenderThread[];
    scopeId: number;
  } | null>(null);
  const [streamEnterEpoch, setStreamEnterEpoch] = useState(0);
  const leavingStreamTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  useLayoutEffect(() => {
    if (prevScopeIdForAnimRef.current !== accountScopeId) {
      prevScopeIdForAnimRef.current = accountScopeId;
      if (genieReady && viewMode === 'sender') {
        pendingScopeSnapshotRef.current = currentMainRowsRef.current;
        const guard = setTimeout(() => {
          pendingScopeSnapshotRef.current = null;
        }, 450);
        return () => clearTimeout(guard);
      }
    }
  }, [accountScopeId, genieReady, viewMode]);

  useLayoutEffect(() => {
    const pending = pendingScopeSnapshotRef.current;
    if (!pending) return;
    pendingScopeSnapshotRef.current = null;
    if (pending.rows.length > 0) {
      setLeavingStreamSnapshot(pending);
      if (leavingStreamTimerRef.current) {
        clearTimeout(leavingStreamTimerRef.current);
      }
      leavingStreamTimerRef.current = setTimeout(() => {
        setLeavingStreamSnapshot(null);
        leavingStreamTimerRef.current = null;
      }, 190);
    }
    setStreamEnterEpoch((n) => n + 1);
  }, [senders]);

  useEffect(() => {
    return () => {
      if (leavingStreamTimerRef.current) {
        clearTimeout(leavingStreamTimerRef.current);
      }
    };
  }, []);

  // 测量悬浮胶囊高度（仅用于手动常驻置顶栏模式时的流顶精确留白，绝不在滚动期间修改高度）
  useLayoutEffect(() => {
    if (!canMountCapsuleDock) {
      setPinnedStripHeight(0);
      return;
    }
    const stripEl = stripCardRef.current;
    if (!stripEl) return;
    const measure = () => {
      const h = stripEl.offsetHeight;
      if (h > 0) {
        pinnedStripHeightRef.current = h;
        setPinnedStripHeight((prev) => (prev === h ? prev : h));
      }
    };
    // 首次高度交由 ResizeObserver 首轮回调（浏览器完成布局后）回报，避免挂载瞬间同步读取 offsetHeight 强制整棵会话列表回流
    if (typeof ResizeObserver === 'undefined') {
      measure();
      return;
    }
    let pendingAfterPane = false;
    const onPaneSettled = () => {
      if (!pendingAfterPane) return;
      pendingAfterPane = false;
      measure();
    };
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
    const ro = new ResizeObserver(() => {
      if (isPaneTransitioning()) {
        pendingAfterPane = true;
        return;
      }
      measure();
    });
    ro.observe(stripEl);
    return () => {
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
      ro.disconnect();
    };
  }, [canMountCapsuleDock]);

  // 轻量缓存流内置顶对话框自然高度至纯 ref（0 React 重渲染），供连续交接进度实时读取
  useLayoutEffect(() => {
    if (!hasPinnedDialogsDock || manualStripOpen) {
      if (!hasPinnedDialogsDock) {
        pinnedFlowHeightRef.current = 0;
      }
      return;
    }
    const el = pinnedRowsRef.current;
    if (!el) return;
    let pendingAfterPane = false;
    const updateFlowHeight = () => {
      const h = el.offsetHeight;
      if (h > 0) {
        pinnedFlowHeightRef.current = h;
        if (listScrollRef.current && isAutoScrollMorphActiveRef.current) {
          syncScrollMorphFromElement(listScrollRef.current, true);
        }
      }
    };
    // 侧栏开合过渡期严禁在 commitLayoutEffects 同步读取 offsetHeight 触发全文档强制回流，顺延至过渡落定帧补测；
    // 常规挂载同样交给 ResizeObserver 首轮回调（布局完成后）测量，避免刚挂载整树时同步回流阻塞首帧
    if (isPaneTransitioning()) {
      pendingAfterPane = true;
    } else if (typeof ResizeObserver === 'undefined') {
      updateFlowHeight();
    }
    const onPaneSettled = () => {
      if (!pendingAfterPane) return;
      pendingAfterPane = false;
      updateFlowHeight();
    };
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (isPaneTransitioning()) {
          pendingAfterPane = true;
          return;
        }
        updateFlowHeight();
      });
      ro.observe(el);
    }
    return () => {
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
      ro?.disconnect();
    };
  }, [
    hasPinnedDialogsDock,
    manualStripOpen,
    desktopCollapsed,
    pinnedDockEntries.length,
    pinnedDialogsExpanded,
    syncScrollMorphFromElement,
  ]);

  const morphMountedRef = useRef(false);

  // 当折叠态 / 手动模式 / 窥视态切换时同步刷新连续交接合成层，避免内联 style 残留
  useLayoutEffect(() => {
    if (!isAutoScrollMorphActive) {
      stopPinnedMorphLoop();
      morphVisualPRef.current = 0;
      morphTargetPRef.current = 0;
      // 侧栏开合过渡期仅清理内联合成层样式，不读取 scrollTop 避免触发强制同步回流
      if (isPaneTransitioning()) {
        clearPinnedMorphInlineStyles();
        if (capsuleVeilRef.current) {
          capsuleVeilRef.current.style.opacity = '0';
        }
      } else {
        applyPinnedMorphVisualsToDom(0, false);
      }
      return;
    }
    if (isPinnedPeeking) {
      drivePinnedMorphTo(0, false);
      return;
    }
    if (isPaneTransitioning()) {
      const onSettled = () => {
        const curEl = listScrollRef.current;
        if (curEl && isAutoScrollMorphActiveRef.current && !isPinnedPeekingRef.current) {
          syncScrollMorphFromElement(curEl, true);
        }
      };
      window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled, { once: true });
      return () => {
        window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
      };
    }
    const el = listScrollRef.current;
    if (el) {
      if (!morphMountedRef.current) {
        // 首次挂载列表必在顶部：直接落位 0 进度，避免在 commit 阶段读取置顶行 offsetHeight 强迫整棵会话树同步回流
        morphMountedRef.current = true;
        applyPinnedMorphVisualsToDom(0, false);
      } else {
        syncScrollMorphFromElement(el, true);
      }
    } else {
      applyPinnedMorphVisualsToDom(0, false);
    }
  }, [
    isAutoScrollMorphActive,
    isPinnedPeeking,
    manualStripOpen,
    desktopCollapsed,
    stopPinnedMorphLoop,
    clearPinnedMorphInlineStyles,
    applyPinnedMorphVisualsToDom,
    drivePinnedMorphTo,
    syncScrollMorphFromElement,
  ]);

  // 侧栏点击收起/展开 Frame 0 同步钩子：在 0ms 即随侧栏宽度动画同步切换置顶胶囊与流内置顶对话框，彻底消除落定后二次变换
  useEffect(() => {
    const onCollapseFlip = (evt: Event) => {
      const detail = (evt as CustomEvent<PaneCollapseFlipDetail>).detail;
      if (!detail || detail.side !== 'left') return;
      if (detail.nextCollapsed) {
        stopPinnedMorphLoop();
        const dlgEl = pinnedDialogsMotionRef.current;
        if (dlgEl) {
          dlgEl.style.opacity = '';
          dlgEl.style.transform = '';
          dlgEl.style.pointerEvents = '';
          dlgEl.style.willChange = '';
        }
        return;
      }
      // 展开侧栏 Frame 0：零强制回流（复用缓存 lastScrollTopRef / pinnedFlowHeightRef）立即就位胶囊合成层
      if (manualStripOpenRef.current) {
        if (capsuleVeilRef.current) {
          capsuleVeilRef.current.style.opacity = String(
            computePinnedScrollSeamProgress(lastScrollTopRef.current)
          );
        }
        return;
      }
      if (hasPinnedDialogsDockRef.current && !isPinnedPeekingRef.current) {
        const dialogsH = pinnedFlowHeightRef.current || 140;
        const capsuleH = pinnedStripHeightRef.current || 52;
        const rawP = computePinnedScrollMorphProgress({
          hasPinnedDialogsDock: true,
          scrollTop: lastScrollTopRef.current,
          dialogsHeight: dialogsH,
          capsuleHeight: capsuleH,
        });
        morphVisualPRef.current = rawP;
        morphTargetPRef.current = rawP;
        applyPinnedMorphVisualsToDom(rawP, false, true);
      }
    };
    window.addEventListener(PANE_COLLAPSE_FLIP_EVENT, onCollapseFlip);
    return () => {
      window.removeEventListener(PANE_COLLAPSE_FLIP_EVENT, onCollapseFlip);
    };
  }, [stopPinnedMorphLoop, applyPinnedMorphVisualsToDom]);

  const expandedManualSpacerHeight = manualStripOpen
    ? Math.max(0, (pinnedStripHeight || 52) - 6)
    : 0;

  // 计算智能场景 5 大可折叠分组（scene 模式；若 @otp_bot 在主列表展示，自然归入「验证码与安全」分组）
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
      const includeOtpBot = sc === 'security' && otpBotPlacement.showInMainList;
      const otpInsertIdx = includeOtpBot
        ? findOTPBotTimeInsertIndex(
            items.map((x) => x.last_received_at),
            otpBot.last_received_at,
            otpBotPinned
          )
        : -1;
      const unreadTotal =
        items.reduce((sum, x) => sum + (x.unread_count || 0), 0) +
        (includeOtpBot ? Math.max(0, otpBot.unread_count || 0) : 0);
      return {
        scene: sc,
        items,
        includeOtpBot,
        otpInsertIdx,
        totalCount: items.length + (includeOtpBot ? 1 : 0),
        unreadTotal,
        collapsed: Boolean(collapsedScenes[sc]),
      };
    }).filter((g) => g.totalCount > 0);
  }, [
    senders,
    groupSortMode,
    collapsedScenes,
    otpBotPlacement.showInMainList,
    otpBot.last_received_at,
    otpBot.unread_count,
    otpBotPinned,
  ]);

  // 计算未读与星标优先分段头（unread_first 模式；若 @otp_bot 在主列表展示，按其未读态自然落入未读/已读层）
  const unreadFirstEntries = useMemo(() => {
    if (groupSortMode !== 'unread_first') return [];
    type Tier = 'unread' | 'starred' | 'read';
    type Entry =
      | { kind: 'sender'; key: string; tier: Tier; item: SenderThread }
      | { kind: 'otp_bot'; key: string; tier: Tier };
    const tierOf = (t: SenderThread): Tier => {
      if (t.unread_count > 0) return 'unread';
      if (t.starred_count > 0) return 'starred';
      return 'read';
    };
    const grouped: Record<Tier, Entry[]> = { unread: [], starred: [], read: [] };
    for (const item of senders) {
      const tier = tierOf(item);
      grouped[tier].push({ kind: 'sender', key: item.sender_key, tier, item });
    }
    if (otpBotPlacement.showInMainList) {
      const otpTier: Tier = otpBot.unread_count > 0 ? 'unread' : 'read';
      const targetList = grouped[otpTier];
      const idx = findOTPBotTimeInsertIndex(
        targetList.map((e) => (e.kind === 'sender' ? e.item.last_received_at : undefined)),
        otpBot.last_received_at,
        otpBotPinned
      );
      targetList.splice(idx, 0, {
        kind: 'otp_bot',
        key: TG_OTP_BOT_VIRTUAL_KEY,
        tier: otpTier,
      });
    }
    const merged: Entry[] = [...grouped.unread, ...grouped.starred, ...grouped.read];
    return merged.map((entry, idx) => ({
      ...entry,
      showTierHeader: idx === 0 || entry.tier !== merged[idx - 1].tier,
    }));
  }, [
    senders,
    groupSortMode,
    otpBotPlacement.showInMainList,
    otpBot.unread_count,
    otpBot.last_received_at,
    otpBotPinned,
  ]);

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

  const renderSenderRowItem = (
    item: SenderThread,
    scopeIdOverride = accountScopeId
  ) => {
    const selected =
      activeChat?.kind === 'sender' &&
      activeChat.senderKey === item.sender_key;
    const primaryFolder =
      activeFolderId === 0 &&
      item.folder_ids &&
      item.folder_ids.length > 0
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
        accounts={accounts}
        accountsCount={accounts.length}
        accountScopeId={scopeIdOverride}
        onSelectChat={onSelectChat}
        onPrefetchChat={onPrefetchChat}
        onSwipeChange={setSwipedKey}
        onOpenContextMenu={openContextMenu}
        onMarkSenderRead={onMarkSenderRead}
        onPrefAction={onPrefAction}
        selectionMode={threadSelectionMode && viewMode === 'sender'}
        checked={selectedThreadKeys.has(item.sender_key.trim().toLowerCase())}
        onToggleSelect={handleToggleThreadSelect}
        highlightTerms={searchHighlightTerms}
        isSearching={Boolean(searchQuery.trim())}
      />
    );
  };

  const otpSelected = activeChat?.kind === 'otp_bot';
  const showRailOtpShortcut = otpBot.total_count > 0 || accounts.length > 0;
  const hasSidebarToggle = Boolean(onToggleSidebar || onExpandSidebar);

  const renderOTPBotRowItem = (isPinnedRow: boolean) => (
    <TelegramOTPBotRow
      key={TG_OTP_BOT_VIRTUAL_KEY}
      otpBot={otpBot}
      selected={otpSelected}
      isPinned={isPinnedRow}
      groupSortMode={groupSortMode}
      accountsCount={accounts.length}
      accountScopeId={accountScopeId}
      desktopCollapsed={desktopCollapsed}
      selectionMode={threadSelectionMode && viewMode === 'sender'}
      onSelectChat={onSelectChat}
      onPrefetchChat={onPrefetchChat}
      onTogglePinned={onToggleOTPBotPinned}
      onOpenContextMenu={onToggleOTPBotPinned ? openOTPBotContextMenu : undefined}
    />
  );

  const actionSelected = activeChat?.kind === 'action_bot';
  const renderActionBotRowItem = (isPinnedRow: boolean) => (
    <TelegramActionBotRow
      key={TG_ACTION_BOT_VIRTUAL_KEY}
      selected={actionSelected}
      isPinned={isPinnedRow}
      counts={actionBotCounts}
      selectionMode={threadSelectionMode && viewMode === 'sender'}
      onSelectChat={onSelectChat}
      onPrefetchChat={onPrefetchChat}
      onTogglePinned={onToggleActionBotPinned}
      onOpenContextMenu={
        onToggleActionBotPinned ? openActionBotContextMenu : undefined
      }
    />
  );

  return (
    <>
      <aside
        ref={tgRailShellRef as React.RefObject<HTMLElement>}
        onMouseMove={handleTgDockMouseMove}
        onMouseLeave={handleTgDockMouseLeave}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && e.propertyName === 'width') {
            finishPaneCollapseTransition('left');
          }
        }}
        onClickCapture={() => {
          if (desktopCollapsed) dismissTgDockPreview();
        }}
        data-collapsed={desktopCollapsed ? '1' : '0'}
        data-motion-ready={genieReady ? '1' : '0'}
        style={
          expandedWidthPx
            ? ({ '--mh-tg-left-w': `${expandedWidthPx}px` } as React.CSSProperties)
            : undefined
        }
        className="tg-left-pane-shell shrink-0 h-full bg-tg-sidebar-light dark:bg-tg-panel border-r border-black/[0.08] dark:border-white/[0.09] select-none safe-area-top"
      >
        {/* 右缘同底色光学羽化帷幕 */}
        <div
          aria-hidden="true"
          className="pane-right-feather-veil tg-pane-feather-veil"
        />

        {/* iPhone Duo 折叠磨砂半透明光学玻璃雾面层：仅在收缩/拖出过渡走廊升起，融化双舞台切换接缝，两端静止态严格归零 */}
        <div
          aria-hidden="true"
          className="pane-duo-frosted-veil tg-duo-frosted-veil"
        />

        {/* 顶层常驻收合锚点按钮：悬浮于磨砂雾面层之上始终清晰锐利，双图标随折叠过半丝滑叠化 */}
        {hasSidebarToggle && (
          <button
            type="button"
            data-tg-sidebar-toggle="1"
            onClick={(e) => {
              e.stopPropagation();
              const liveCollapsed = tgRailShellRef.current
                ? tgRailShellRef.current.dataset.collapsed === '1'
                : desktopCollapsed;
              if (liveCollapsed) {
                onExpandSidebar?.();
              } else {
                onToggleSidebar?.();
              }
            }}
            title={
              desktopCollapsed
                ? updateHint
                  ? `${tr('展开会话边栏 (Alt+B)', 'Expand chat sidebar (Alt+B)')} · ${updateHint}`
                  : tr('展开会话边栏 (Alt+B)', 'Expand chat sidebar (Alt+B)')
                : tr('收起为窄轨 (Alt+B)', 'Collapse to mini rail (Alt+B)')
            }
            aria-label={
              desktopCollapsed
                ? tr('展开会话边栏', 'Expand chat sidebar')
                : tr('收起为窄轨', 'Collapse to mini rail')
            }
            className="tg-top-collapse-anchor hidden md:flex rounded-full tg-mac-icon-btn items-center justify-center cursor-pointer desktop-no-drag"
          >
            <span className="pane-anchor-icon-collapse inline-flex items-center justify-center">
              <PanelLeft className="w-3.5 h-3.5" />
            </span>
            <span className="pane-anchor-icon-expand inline-flex items-center justify-center">
              <PanelLeftOpen className="w-3.5 h-3.5" />
            </span>
            {desktopCollapsed && updateState.hasUpdate && (
              <span
                aria-hidden="true"
                data-update-dot="1"
                className="pointer-events-none absolute top-0.5 right-0.5 w-2 h-2 rounded-full bg-tg-accent dark:bg-tg-accent-soft ring-[1.5px] ring-white dark:ring-tg-panel"
              />
            )}
          </button>
        )}

        <div className="tg-left-morph-stage flex flex-col h-full w-full relative">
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
        searchError={searchError}
        searchTotal={viewMode === 'sender' ? (totalSenders ?? senders.length) : channels.length}
        searchLoading={loading}
        searchInputRef={searchInputRef}
        syncingAll={syncingAll}
        sseConnected={sseConnected}
        themeMode={themeMode}
        canShowPinnedStrip={canMountCapsuleDock}
        pinnedStripCollapsed={effectiveStripCollapsed}
        pinnedStripToggleTitle={pinnedStripToggleTitle}
        otpBot={otpBot}
        desktopCollapsed={desktopCollapsed}
        hideCollapseAnchor
        pinnedPreviewDots={pinnedPreviewDots}
        onTogglePinnedStrip={handleTogglePinnedDockMode}
        onToggleSidebar={onToggleSidebar}
        onExpandSidebar={onExpandSidebar}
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
        onMarkAllChatsRead={onMarkAllChatsRead}
        markingAllChatsRead={markingAllChatsRead}
        onOpenCompose={onOpenCompose}
        onSyncAll={onSyncAll}
        onSyncAccount={onSyncAccount}
        onOpenAddAccount={onOpenAddAccount}
        onOpenShareLinks={onOpenShareLinks}
        onEditAccount={onEditAccount}
        onOpenSettings={onOpenSettings}
        onOpenUpdates={onOpenUpdates}
        onSetThemeMode={onSetThemeMode}
        onSwitchClassic={onSwitchClassic}
      />

      {/* 窄轨顶部快捷槽位（与展开态第二行 .tg-subbar-collapse-grid 同频反向互补伸缩，保持下方头像列垂直坐标守恒零跳变） */}
      {(viewingArchived || showRailOtpShortcut) && (
        <div
          aria-hidden={!desktopCollapsed || undefined}
          inert={!desktopCollapsed || undefined}
          className="tg-rail-otp-collapse-grid hidden md:grid shrink-0"
        >
          <div className="tg-rail-otp-collapse-inner">
            <div className="tg-rail-otp-slot-row pt-1 pb-0.5 flex items-center">
              {viewingArchived ? (
                <div
                  data-dock-slot="1"
                  data-dock-title={tr('返回聊天列表', 'Back to chats')}
                  data-dock-sub={tr('退出归档会话夹视图', 'Exit Archived Chats')}
                  className="tg-rail-otp-anchor-slot"
                >
                  <button
                    type="button"
                    data-dock-item="1"
                    onClick={() => onToggleArchivedView(false)}
                    aria-label={tr('返回聊天列表', 'Back to chats')}
                    className="w-12 h-12 rounded-[14px] hover:bg-black/[0.055] dark:hover:bg-white/[0.08] text-[#1d1d1f] dark:text-tg-text flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div
                  data-dock-slot="1"
                  data-dock-title={tr('验证码速递 Bot', 'OTP Express Bot')}
                  data-dock-badge={
                    otpBot.unread_count > 0
                      ? tr(`${otpBot.unread_count} 未读`, `${otpBot.unread_count} unread`)
                      : otpBot.last_otp_code
                      ? `[${otpBot.last_otp_code}]`
                      : undefined
                  }
                  data-dock-sub={
                    otpBot.last_subject
                      ? cleanPreviewText(otpBot.last_subject)
                      : tr('跨邮箱实时聚合一次性验证码', 'Real-time OTP codes across mailboxes')
                  }
                  className="tg-rail-otp-anchor-slot"
                >
                  <button
                    type="button"
                    data-dock-item="1"
                    onPointerDown={(e) => {
                      if (e.button === 0 && !otpSelected) {
                        onPrefetchChat?.({ kind: 'otp_bot' });
                      }
                    }}
                    onClick={() => onSelectChat({ kind: 'otp_bot' })}
                    aria-label={tr('验证码速递 Bot', 'OTP Express Bot')}
                    className={`group relative w-12 h-12 rounded-[14px] flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                      otpSelected
                        ? 'bg-emerald-500/16 dark:bg-emerald-500/24 ring-1 ring-emerald-500/45 dark:ring-emerald-400/50'
                        : 'hover:bg-black/[0.055] dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    <div className="w-10.5 h-10.5 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-2xs">
                      <KeyRound className="w-4.5 h-4.5" />
                    </div>
                    {otpBot.unread_count > 0 && (
                      <span className="pointer-events-none absolute top-0.5 right-0.5 min-w-[17px] h-[17px] px-1 rounded-full bg-emerald-600 text-white text-[10px] font-bold flex items-center justify-center tabular-nums border-[1.5px] border-tg-sidebar-light dark:border-tg-panel shadow-2xs">
                        {otpBot.unread_count > 99 ? '99+' : otpBot.unread_count}
                      </span>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 吸顶会话批量操作栏：位于顶栏下方、会话列表上方，常驻挂载经 0fr → 1fr 平滑展开/收起 */}
      {(() => {
        const showThreadBatchBar =
          threadSelectionMode && viewMode === 'sender' && !desktopCollapsed;
        return (
          <div
            className="classic-fold-grid shrink-0 z-30"
            data-open={showThreadBatchBar ? 'true' : 'false'}
            aria-hidden={!showThreadBatchBar || undefined}
            inert={!showThreadBatchBar || undefined}
          >
            <div className="classic-fold-clip">
              <div
                data-tg-thread-batch-bar={showThreadBatchBar ? '1' : undefined}
                className="px-2.5 py-1.5 bg-white/80 dark:bg-tg-panel/90 backdrop-blur-xl border-b border-black/[0.07] dark:border-white/[0.09] flex flex-col gap-1.5 text-xs"
              >
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              disabled={threadBatchBusy}
              onClick={handleToggleAllThreadsSelection}
              title={
                threadSelectionSummary.allSelected
                  ? tr('取消全选', 'Clear selection')
                  : tr('全选当前已加载会话', 'Select all loaded chats')
              }
              aria-label={
                threadSelectionSummary.allSelected
                  ? tr('取消全选', 'Clear selection')
                  : tr('全选', 'Select all')
              }
              className={`w-4 h-4 shrink-0 rounded-[5px] border flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${
                threadSelectionSummary.allSelected
                  ? 'bg-tg-accent border-tg-accent text-white'
                  : 'border-black/[0.22] dark:border-white/[0.28] hover:border-tg-accent'
              }`}
            >
              {threadSelectionSummary.allSelected && (
                <Check className="w-3 h-3 text-white" />
              )}
            </button>
            <span className="text-[11.5px] font-medium text-[#1d1d1f] dark:text-tg-text truncate tabular-nums">
              {tr(
                `已选 ${threadSelectionSummary.selectedCount} 个会话`,
                `${threadSelectionSummary.selectedCount} selected`
              )}
            </span>
            <button
              type="button"
              disabled={threadBatchBusy}
              onClick={handleInvertThreadsSelection}
              title={tr('反选当前会话列表', 'Invert selection')}
              className="shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-black/[0.05] hover:bg-black/[0.09] text-[#57554F] dark:bg-white/[0.08] dark:hover:bg-white/[0.13] dark:text-tg-muted transition-colors cursor-pointer disabled:opacity-40"
            >
              {tr('反选', 'Invert')}
            </button>
            {hasUnreadSendersInList && (
              <button
                type="button"
                disabled={threadBatchBusy}
                onClick={handleSelectUnreadThreads}
                title={tr('选中所有未读会话', 'Select unread chats')}
                className="shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-white/[0.12] dark:hover:bg-white/[0.16] dark:text-tg-accent-soft transition-colors cursor-pointer disabled:opacity-40"
              >
                {tr('未读', 'Unread')}
              </button>
            )}
            <div className="flex-1 min-w-0" />
            <button
              type="button"
              onClick={exitThreadSelectionMode}
              title={tr('退出多选会话', 'Exit chat selection')}
              aria-label={tr('退出多选会话', 'Exit chat selection')}
              className="w-6 h-6 shrink-0 rounded-full tg-mac-icon-btn flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {onBatchMarkSendersRead && (
              <button
                type="button"
                disabled={
                  threadSelectionSummary.selectedCount === 0 ||
                  threadBatchBusy ||
                  threadSelectionSummary.unreadSelectedKeys.length === 0
                }
                onClick={() =>
                  void runThreadBatchTask(() =>
                    onBatchMarkSendersRead(threadSelectionSummary.unreadSelectedKeys)
                  )
                }
                title={tr('标为已读', 'Mark as read')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium bg-tg-accent/10 hover:bg-tg-accent/18 text-tg-accent-ink dark:bg-tg-accent/20 dark:hover:bg-tg-accent/30 dark:text-tg-accent-soft transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{tr('标已读', 'Read')}</span>
              </button>
            )}

            {onBatchSenderPrefs && (
              <>
                <button
                  type="button"
                  disabled={
                    threadSelectionSummary.selectedCount === 0 || threadBatchBusy
                  }
                  onClick={() =>
                    void runThreadBatchTask(() =>
                      onBatchSenderPrefs(
                        threadSelectionSummary.selectedKeys,
                        threadSelectionSummary.primaryArchiveAction
                      )
                    )
                  }
                  title={
                    threadSelectionSummary.primaryArchiveAction === 'archive'
                      ? tr('归档所选会话', 'Archive selected chats')
                      : tr('取消归档所选会话', 'Unarchive selected chats')
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-tg-text transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>
                    {threadSelectionSummary.primaryArchiveAction === 'archive'
                      ? tr('归档', 'Archive')
                      : tr('取消归档', 'Unarchive')}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={
                    threadSelectionSummary.selectedCount === 0 || threadBatchBusy
                  }
                  onClick={() =>
                    void runThreadBatchTask(() =>
                      onBatchSenderPrefs(
                        threadSelectionSummary.selectedKeys,
                        threadSelectionSummary.primaryMuteAction
                      )
                    )
                  }
                  title={
                    threadSelectionSummary.primaryMuteAction === 'mute'
                      ? tr('静音所选会话', 'Mute selected chats')
                      : tr('取消静音所选会话', 'Unmute selected chats')
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-tg-text transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                >
                  <BellOff className="w-3.5 h-3.5" />
                  <span>
                    {threadSelectionSummary.primaryMuteAction === 'mute'
                      ? tr('静音', 'Mute')
                      : tr('取消静音', 'Unmute')}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={
                    threadSelectionSummary.selectedCount === 0 || threadBatchBusy
                  }
                  onClick={() =>
                    void runThreadBatchTask(() =>
                      onBatchSenderPrefs(
                        threadSelectionSummary.selectedKeys,
                        threadSelectionSummary.primaryPinAction
                      )
                    )
                  }
                  title={
                    threadSelectionSummary.primaryPinAction === 'pin'
                      ? tr('置顶所选会话', 'Pin selected chats')
                      : tr('取消置顶所选会话', 'Unpin selected chats')
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-tg-text transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                >
                  <Pin className="w-3.5 h-3.5" />
                  <span>
                    {threadSelectionSummary.primaryPinAction === 'pin'
                      ? tr('置顶', 'Pin')
                      : tr('取消置顶', 'Unpin')}
                  </span>
                </button>
              </>
            )}

            <div className="relative">
              <button
                ref={threadFolderTriggerRef}
                type="button"
                disabled={
                  threadSelectionSummary.selectedCount === 0 ||
                  threadBatchBusy ||
                  (!onBatchAddSendersToFolder && customFolders.length > 0)
                }
                aria-haspopup="menu"
                aria-expanded={threadFolderMenuOpen}
                onClick={() => {
                  if (customFolders.length === 0) {
                    if (onOpenCreateFolder) {
                      onOpenCreateFolder(threadSelectionSummary.selectedKeys[0] || '');
                    }
                    return;
                  }
                  setThreadFolderMenuOpen((prev) => !prev);
                }}
                title={tr('归入自定义文件夹', 'Add to folder')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default ${
                  threadFolderMenuOpen
                    ? 'bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/30 dark:text-tg-accent-soft'
                    : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-tg-text'
                }`}
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>{tr('归入文件夹', 'Folder')}</span>
              </button>

              {threadFolderPopover.mounted &&
                customFolders.length > 0 &&
                retainedThreadFolderMenuPos &&
                typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={threadFolderPopupRef}
                    role="menu"
                    style={{
                      position: 'fixed',
                      left: retainedThreadFolderMenuPos.left,
                      top: retainedThreadFolderMenuPos.top,
                      maxHeight: retainedThreadFolderMenuPos.maxHeight,
                      pointerEvents: threadFolderMenuOpen ? 'auto' : 'none',
                    }}
                    className="z-[90] w-48 overflow-y-auto pane-quiet-scrollbar rounded-xl bg-white/95 dark:bg-tg-elevated/95 backdrop-blur-xl border border-black/[0.1] dark:border-white/[0.12] shadow-lg p-1 text-xs desktop-no-drag"
                  >
                    {customFolders.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        role="menuitem"
                        disabled={threadBatchBusy || !onBatchAddSendersToFolder}
                        onClick={() => {
                          setThreadFolderMenuOpen(false);
                          if (!onBatchAddSendersToFolder) return;
                          void runThreadBatchTask(() =>
                            onBatchAddSendersToFolder(
                              f.id,
                              threadSelectionSummary.selectedKeys
                            )
                          );
                        }}
                        className="w-full px-2 py-1.5 rounded-lg flex items-center gap-2 text-left text-[11px] font-medium text-[#1d1d1f] dark:text-tg-text hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer disabled:opacity-35"
                      >
                        <Folder className="w-3.5 h-3.5 shrink-0 text-tg-accent" />
                        <span className="truncate">{f.name}</span>
                      </button>
                    ))}
                  </div>,
                  document.body
                )}
            </div>
          </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 单滚动流置顶架构：流内置顶对话框与普通会话同轨 1:1 自然滑动 + 顶层悬浮毛玻璃胶囊连续 GPU 物理交接（0 重排、0 跳移、0 重影） */}
      <div
        data-genie-ready={genieReady ? '1' : '0'}
        data-morph-mode={
          canMountCapsuleDock && hasPinnedDialogsDock ? 'swap' : 'slide'
        }
        className="tg-genie-stage w-full min-w-0 max-w-full flex-1 min-h-0 flex flex-col relative overflow-hidden"
      >
        {/* 顶层绝对定位悬浮胶囊层（不占文档流高度，滚动交接 100% 纯 GPU transform/opacity，绝不引发下方列表重排与跳移） */}
        {canMountCapsuleDock && (
          <div
            ref={capsuleOverlayRef}
            data-tg-capsule-overlay="1"
            data-dock-mode={
              manualStripOpen
                ? 'capsule-manual'
                : autoCapsuleOpen
                ? 'capsule-auto'
                : showPinnedDialogs
                ? 'dialogs'
                : 'closed'
            }
            className="tg-capsule-overlay pointer-events-none absolute inset-x-0 top-0 z-25"
          >
            <div
              ref={capsuleVeilRef}
              aria-hidden="true"
              className="tg-capsule-top-veil pointer-events-none absolute inset-x-0 top-0"
            />
            <TelegramPinnedStrip
              stripRootRef={stripCardRef}
              scrollDriven={isAutoScrollMorphActive}
              viewMode={viewMode}
              otpBot={otpBot}
              pinnedSenders={pinnedStripSenders}
              showQuickBots={showFeedbackQuickBot}
              showOTPQuickBot={showOTPQuickBot}
              showActionQuickBot={showActionQuickBot}
              showFeedbackBot={showFeedbackBot}
              feedbackUnreadCount={feedbackUnreadCount}
              otpBotPinned={otpBotPinned}
              actionBotPinned={actionBotPinned}
              actionBotCounts={actionBotCounts}
              hasExpandableDialogs={hasPinnedDialogsDock}
              autoCompacted={hasPinnedDialogsDock && pinnedStripCollapsed}
              activeChat={activeChat}
              open={expandedPinnedRailOpen}
              ariaHidden={!pinnedRailOpen}
              onToggleCollapse={handleTogglePinnedDockMode}
              onSelectChat={onSelectChat}
              onPrefetchChat={onPrefetchChat}
              onOpenContextMenu={openContextMenu}
              onOpenOTPBotContextMenu={
                onToggleOTPBotPinned ? openOTPBotContextMenu : undefined
              }
              onOpenActionBotContextMenu={
                onToggleActionBotPinned ? openActionBotContextMenu : undefined
              }
              onForwardVerticalWheel={forwardVerticalWheelToMainList}
            />
          </div>
        )}

        {/* 唯一全高主滚动列表（clientHeight 恒定不变，彻底消除 height 动画导致的 ResizeObserver 与全树重排风暴） */}
        <div
          ref={scrollSeamHostRef}
          data-pinned-dock-active={
            pinnedRailOpen || showPinnedDialogs ? '1' : '0'
          }
          className="tg-scroll-seam-host w-full min-w-0 max-w-full relative flex-1 min-h-0 flex flex-col"
        >
          <div
            ref={listScrollRef}
            onScroll={handleListScroll}
            className="tg-pane-list-scroll pane-quiet-scrollbar relative w-full min-w-0 max-w-full flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2 pt-1.5 pb-[calc(4rem+env(safe-area-inset-bottom,0px))]"
          >
            {leavingStreamSnapshot && leavingStreamSnapshot.rows.length > 0 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 overflow-hidden z-[4]"
              >
                <div className="absolute inset-x-0 top-0 px-2 pt-1.5 space-y-0.5 tg-scope-stream-leaving">
                  {leavingStreamSnapshot.rows.map((item) =>
                    renderSenderRowItem(item, leavingStreamSnapshot.scopeId)
                  )}
                </div>
              </div>
            )}
            <div className="tg-pane-list-clip w-full min-w-0 max-w-full">
              <div className="tg-pane-list-track">
                {/* 手动常驻置顶栏留白占位：仅在手动展开胶囊态时撑出胶囊高度，侧栏收起/展开时由 CSS 在 Frame 0 同步过渡至 0px */}
                {canMountCapsuleDock && (
                  <div
                    aria-hidden="true"
                    data-tg-capsule-spacer="1"
                    style={
                      {
                        '--tg-capsule-spacer-h': `${expandedManualSpacerHeight}px`,
                      } as React.CSSProperties
                    }
                    className="tg-capsule-flow-spacer shrink-0"
                  />
                )}

                {/* 流内置顶对话框（与普通会话同轨自然上滑，支持半途点击灵动岛原地 sticky 悬浮窥视与窄轨同轴居中） */}
                {shouldMountPinnedDialogs && effectivePinned && (() => {
                  const basePinnedItems =
                    effectivePinned.partition.visibleItems.slice(
                      0,
                      TG_MAX_VISIBLE_PINNED_DIALOGS
                    );
                  const extraPinnedItems = effectivePinned.partition.isCollapsed
                    ? effectivePinned.partition.hiddenItems
                    : effectivePinned.partition.visibleItems.slice(
                        TG_MAX_VISIBLE_PINNED_DIALOGS
                      );
                  const hasUrgentHiddenUnread =
                    effectivePinned.partition.hiddenUnmutedUnreadCount > 0;
                  const expandedFlowGridOpen =
                    hasPinnedDialogsDock && !manualStripOpen;
                  const flowGridOpen =
                    hasPinnedDialogsDock && (desktopCollapsed || !manualStripOpen);

                  return (
                    <div
                      ref={pinnedFlowSlotRef}
                      data-tg-pinned-dock="1"
                      data-has-pinned-dock={hasPinnedDialogsDock ? '1' : '0'}
                      data-dock-open={flowGridOpen ? '1' : '0'}
                      data-dock-mode={
                        manualStripOpen
                          ? 'capsule-manual'
                          : autoCapsuleOpen
                          ? 'capsule-auto'
                          : flowGridOpen
                          ? 'dialogs'
                          : 'closed'
                      }
                      data-pinned-grid-open={expandedFlowGridOpen ? '1' : '0'}
                      data-pinned-peek={isPinnedPeeking ? '1' : '0'}
                      className="tg-pinned-flow-grid"
                    >
                      <div className="tg-pinned-flow-grid-inner">
                        <div
                          ref={pinnedRowsRef}
                          data-tg-pinned-dialogs="1"
                          data-pinned-rows-visible={flowGridOpen ? '1' : '0'}
                          aria-hidden={!flowGridOpen || (autoCapsuleOpen && !desktopCollapsed)}
                          inert={!flowGridOpen || (autoCapsuleOpen && !desktopCollapsed) || undefined}
                          className="tg-pinned-rows-group -mx-[3px] pb-1.5"
                        >
                          <div
                            ref={pinnedDialogsMotionRef}
                            className="tg-pinned-dialogs-motion"
                          >
                            <div className="tg-pinned-tray-card rounded-[13px] p-[2px] flex flex-col overflow-hidden">
                              <div
                                ref={pinnedListScrollRef}
                                onScroll={(e) => markQuietPaneScrolling(e.currentTarget)}
                                className={`pane-quiet-scrollbar flex-1 min-h-0 overflow-x-hidden ${
                                  effectivePinned.partition.shouldShowFoldToggle &&
                                  !effectivePinned.partition.isCollapsed
                                    ? 'overflow-y-auto max-h-[min(420px,48vh)]'
                                    : 'overflow-y-hidden'
                                }`}
                              >
                                <div className="space-y-0.5">
                                  {basePinnedItems.map((entry) => (
                                    <div
                                      key={entry.sender_key}
                                      className="tg-pinned-row-item"
                                    >
                                      {entry.kind === 'otp_bot'
                                        ? renderOTPBotRowItem(true)
                                        : entry.kind === 'action_bot'
                                        ? renderActionBotRowItem(true)
                                        : renderSenderRowItem(
                                            entry.thread,
                                            effectivePinned.scopeId
                                          )}
                                    </div>
                                  ))}
                                </div>

                                {extraPinnedItems.length > 0 && (
                                  <div
                                    data-expanded={
                                      !effectivePinned.partition.isCollapsed ? '1' : '0'
                                    }
                                    aria-hidden={
                                      effectivePinned.partition.isCollapsed || undefined
                                    }
                                    inert={
                                      effectivePinned.partition.isCollapsed || undefined
                                    }
                                    className="tg-pinned-extra-grid"
                                  >
                                    <div className="tg-pinned-extra-grid-inner">
                                      <div className="pt-0.5 space-y-0.5">
                                        {extraPinnedItems.map((entry) => (
                                          <div
                                            key={entry.sender_key}
                                            className="tg-pinned-row-item"
                                          >
                                            {entry.kind === 'otp_bot'
                                              ? renderOTPBotRowItem(true)
                                              : entry.kind === 'action_bot'
                                              ? renderActionBotRowItem(true)
                                              : renderSenderRowItem(
                                                  entry.thread,
                                                  effectivePinned.scopeId
                                                )}
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>

                              {effectivePinned.partition.shouldShowFoldToggle && (
                                <button
                                  type="button"
                                  data-tg-pinned-fold-toggle="1"
                                  aria-expanded={!effectivePinned.partition.isCollapsed}
                                  title={buildPinnedFoldToggleTitle({
                                    isCollapsed: effectivePinned.partition.isCollapsed,
                                    hiddenItems: effectivePinned.partition.hiddenItems,
                                    hiddenCount: effectivePinned.partition.hiddenCount,
                                    tr,
                                  })}
                                  onClick={handleTogglePinnedDialogsFold}
                                  className="tg-pinned-fold-btn mt-0.5 shrink-0 w-full px-2.5 py-1 rounded-[9px] flex items-center justify-between gap-2 text-left text-[11px] font-medium hover:bg-black/[0.045] dark:hover:bg-white/[0.06] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white overflow-hidden transition-colors cursor-pointer"
                                >
                                  <span className="inline-flex items-center gap-1.5 min-w-0">
                                    <span className="tg-pinned-fold-chevron-wrap relative inline-flex items-center justify-center shrink-0">
                                      <ChevronDown
                                        className={`w-3.5 h-3.5 shrink-0 text-[#86868b] dark:text-tg-subtle transition-transform duration-200 ${
                                          effectivePinned.partition.isCollapsed
                                            ? ''
                                            : 'rotate-180'
                                        }`}
                                      />
                                      {effectivePinned.partition.isCollapsed &&
                                        (effectivePinned.partition.hiddenUnreadCount > 0 ||
                                          effectivePinned.partition
                                            .hasHiddenActiveSelection) && (
                                          <span
                                            aria-hidden="true"
                                            className={`tg-row-rail-badge pointer-events-none absolute -top-0.5 -right-1 w-1.5 h-1.5 rounded-full ${
                                              hasUrgentHiddenUnread ||
                                              effectivePinned.partition
                                                .hasHiddenActiveSelection
                                                ? 'bg-tg-accent dark:bg-tg-accent-soft'
                                                : 'bg-[#7c7c82] dark:bg-[#8e8e93]'
                                            }`}
                                          />
                                        )}
                                    </span>
                                    <span className="tg-row-detail-col tg-pinned-fold-label truncate">
                                      {effectivePinned.partition.isCollapsed
                                        ? tr(
                                            `展开其余 ${effectivePinned.partition.hiddenCount} 个置顶会话`,
                                            `Show ${effectivePinned.partition.hiddenCount} more pinned`
                                          )
                                        : tr('折叠置顶会话', 'Collapse pinned chats')}
                                    </span>
                                  </span>

                                  {(effectivePinned.partition.hasHiddenActiveSelection ||
                                    effectivePinned.partition.hiddenUnreadCount > 0) && (
                                    <span className="tg-row-detail-col inline-flex items-center gap-1.5 shrink-0">
                                      {effectivePinned.partition
                                        .hasHiddenActiveSelection && (
                                        <span
                                          title={tr(
                                            '当前打开的会话位于折叠置顶中',
                                            'Active chat is in folded pinned items'
                                          )}
                                          className="w-1.5 h-1.5 rounded-full bg-tg-accent dark:bg-tg-accent-soft"
                                        />
                                      )}
                                      {effectivePinned.partition.hiddenUnreadCount > 0 && (
                                        <span
                                          className={`min-w-[18px] h-[17px] px-1.5 rounded-full text-[10.5px] font-semibold flex items-center justify-center tabular-nums ${
                                            hasUrgentHiddenUnread
                                              ? 'bg-tg-accent text-white'
                                              : 'bg-black/26 text-white dark:bg-white/24 dark:text-tg-text'
                                          }`}
                                        >
                                          {effectivePinned.partition.hiddenUnreadCount > 99
                                            ? '99+'
                                            : effectivePinned.partition.hiddenUnreadCount}
                                        </span>
                                      )}
                                    </span>
                                  )}
                                </button>
                              )}
                            </div>
                          </div>

                          {/* 窄轨收起态置顶与普通头像列之间的居中微细分隔线 */}
                          <div
                            aria-hidden="true"
                            data-tg-pinned-hairline="1"
                            className="tg-pinned-dock-hairline pointer-events-none"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })()}

                <div
                  key={`scope-stream-${streamEnterEpoch}`}
                  data-tg-main-stream="1"
                  className={`space-y-0.5 ${
                    streamEnterEpoch > 0 ? 'tg-scope-stream-entering' : ''
                  }`}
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
                className="tg-list-full-row-wrap"
                aria-hidden={desktopCollapsed || undefined}
                inert={desktopCollapsed || undefined}
              >
                <div className="tg-list-full-row-inner">
                  <div
                    onClick={() => onEditAccount(primaryAcc)}
                    className="tg-list-full-only mx-0.5 mb-1.5 p-2.5 rounded-xl bg-rose-50/90 hover:bg-rose-100/70 dark:bg-rose-950/35 dark:hover:bg-rose-950/50 border border-rose-200/90 dark:border-rose-500/35 cursor-pointer transition-colors space-y-1.5"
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
                </div>
              </div>
            );
          }

          return (
            <div
              className="tg-list-full-row-wrap"
              aria-hidden={desktopCollapsed || undefined}
              inert={desktopCollapsed || undefined}
            >
              <div className="tg-list-full-row-inner">
                <div className="tg-list-full-only mx-0.5 mb-1.5 p-2 rounded-xl bg-rose-50/90 dark:bg-rose-950/35 border border-rose-200/90 dark:border-rose-500/35 space-y-1.5">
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
              </div>
            </div>
          );
        })()}

          {/* 顶部折叠「归档会话夹 (Archived Chats)」入口 */}
        {showArchiveBanner && (
          <div
            data-dock-slot="1"
            data-dock-title={tr('归档聊天', 'Archived Chats')}
            data-dock-badge={
              archived.unread_count > 0
                ? tr(`${archived.unread_count} 未读`, `${archived.unread_count} unread`)
                : `${archived.thread_count}`
            }
            data-dock-sub={tr(
              `已折叠 ${archived.thread_count} 个通知或低频发件人`,
              `${archived.thread_count} low-priority ${
                archived.thread_count === 1 ? 'sender' : 'senders'
              } folded`
            )}
          >
            <div
              data-dock-item="1"
              onClick={() => onToggleArchivedView(true)}
              className="tg-chat-row flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] cursor-pointer"
            >
              <div className="relative w-10.5 h-10.5 rounded-full bg-black/[0.06] dark:bg-white/[0.08] text-[#6e6e73] dark:text-tg-muted flex items-center justify-center shrink-0">
                <Archive className="w-4 h-4" />
                {archived.unread_count > 0 && (
                  <span
                    aria-hidden={!desktopCollapsed}
                    className="tg-row-rail-badge pointer-events-none absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#7c7c82] dark:bg-[#636366] text-white text-[10px] font-bold flex items-center justify-center tabular-nums border-[1.5px] border-[var(--tg-row-bg)] shadow-2xs"
                  >
                    {archived.unread_count > 99 ? '99+' : archived.unread_count}
                  </span>
                )}
              </div>
              <div className="tg-row-detail-col min-w-0 flex-1 overflow-hidden flex items-center justify-between gap-2">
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
          senders.length === 0 &&
          !otpBotPlacement.showInMainList &&
          !otpBotPlacement.showInPinnedDock &&
          !actionBotPlacement.showInMainList &&
          !actionBotPlacement.showInPinnedDock ? (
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
            <>
              {actionBotPlacement.showInMainList &&
                renderActionBotRowItem(actionBotPinned)}
              {sceneGroups.map((group) => (
              <div key={group.scene} className="mb-1">
                <button
                  type="button"
                  title={
                    desktopCollapsed
                      ? `${formatSceneLabel(group.scene, tr)} (${group.totalCount})`
                      : undefined
                  }
                  onClick={() => toggleSceneCollapse(group.scene)}
                  className="tg-scene-header-btn w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-xs font-semibold text-slate-600 hover:bg-slate-100/80 dark:text-tg-muted dark:hover:bg-tg-surface overflow-hidden transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <ChevronRight
                      className={`tg-scene-chevron w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-300 ${
                        group.collapsed ? '' : 'rotate-90'
                      }`}
                    />
                    {renderSceneIcon(group.scene)}
                    <span className="tg-row-detail-col truncate">
                      {formatSceneLabel(group.scene, tr)}
                    </span>
                    <span className="tg-row-detail-col text-[11px] font-normal text-slate-400 dark:text-tg-faint tabular-nums">
                      {group.totalCount}
                    </span>
                  </span>

                  {group.unreadTotal > 0 && (
                    <span className="tg-row-detail-col px-1.5 py-[1px] rounded-full bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-elevated dark:text-tg-accent-soft text-[10.5px] font-semibold tabular-nums shrink-0">
                      {tr(
                        `${group.unreadTotal} 未读`,
                        `${group.unreadTotal} unread`
                      )}
                    </span>
                  )}
                </button>

                <div
                  className="classic-fold-grid"
                  data-open={group.collapsed ? 'false' : 'true'}
                  aria-hidden={group.collapsed || undefined}
                  inert={group.collapsed || undefined}
                >
                  <div className="classic-fold-clip">
                    <div className="mt-0.5 space-y-0.5">
                      {group.items.map((item, idx) => (
                        <React.Fragment key={item.sender_key}>
                          {group.includeOtpBot &&
                            idx === group.otpInsertIdx &&
                            renderOTPBotRowItem(otpBotPinned)}
                          {renderSenderRowItem(item)}
                        </React.Fragment>
                      ))}
                      {group.includeOtpBot &&
                        group.otpInsertIdx >= group.items.length &&
                        renderOTPBotRowItem(otpBotPinned)}
                    </div>
                  </div>
                </div>
              </div>
              ))}
            </>
          ) : groupSortMode === 'unread_first' ? (
            <>
              {actionBotPlacement.showInMainList &&
                renderActionBotRowItem(actionBotPinned)}
              {unreadFirstEntries.map((entry) => (
              <React.Fragment key={entry.key}>
                {entry.showTierHeader && (
                  <div
                    className="tg-list-full-row-wrap"
                    aria-hidden={desktopCollapsed || undefined}
                    inert={desktopCollapsed || undefined}
                  >
                    <div className="tg-list-full-row-inner">
                      <div className="tg-list-full-only px-2.5 pt-2.5 pb-1 text-[11px] font-semibold text-slate-400 dark:text-tg-faint select-none whitespace-nowrap">
                        {entry.tier === 'unread'
                          ? tr('待处理 · 未读会话', 'Needs Attention · Unread')
                          : entry.tier === 'starred'
                          ? tr('重点跟进 · 星标会话', 'Starred Threads')
                          : tr('已读会话', 'Read Conversations')}
                      </div>
                    </div>
                  </div>
                )}
                {entry.kind === 'otp_bot'
                  ? renderOTPBotRowItem(otpBotPinned)
                  : renderSenderRowItem(entry.item)}
              </React.Fragment>
              ))}
            </>
          ) : groupSortMode === 'volume' ? (
            (() => {
              const otpInsertIdx = !otpBotPlacement.showInMainList
                ? -1
                : otpBotPinned
                ? 0
                : (() => {
                    const idx = senders.findIndex(
                      (s) => (s.total_count || 0) <= (otpBot.total_count || 0)
                    );
                    return idx === -1 ? senders.length : idx;
                  })();
              return (
                <>
                  {actionBotPlacement.showInMainList &&
                    renderActionBotRowItem(actionBotPinned)}
                  {senders.map((item, idx) => (
                    <React.Fragment key={item.sender_key}>
                      {idx === otpInsertIdx && renderOTPBotRowItem(otpBotPinned)}
                      {renderSenderRowItem(item)}
                    </React.Fragment>
                  ))}
                  {otpInsertIdx >= senders.length &&
                    otpInsertIdx >= 0 &&
                    renderOTPBotRowItem(otpBotPinned)}
                </>
              );
            })()
          ) : hasPinnedDialogsDock ? (
            <>
              {actionBotPlacement.showInMainList &&
                renderActionBotRowItem(false)}
              {unpinnedRowsInList.map((item, idx) => (
                <React.Fragment key={item.sender_key}>
                  {otpBotPlacement.showInMainList &&
                    idx === otpBotPlacement.insertBeforeIndex &&
                    renderOTPBotRowItem(false)}
                  {renderSenderRowItem(item)}
                </React.Fragment>
              ))}
              {otpBotPlacement.showInMainList &&
                otpBotPlacement.insertBeforeIndex >= unpinnedRowsInList.length &&
                renderOTPBotRowItem(false)}
            </>
          ) : (
            <>
              {actionBotPlacement.showInMainList &&
                renderActionBotRowItem(actionBotPinned)}
              {senderRowsWithBuckets.map(({ item, showPinnedDivider }, idx) => (
                <React.Fragment key={item.sender_key}>
                  {showPinnedDivider && (
                    <div
                      role="separator"
                      data-tg-pinned-divider="1"
                      className="-mx-2 mt-0.5 mb-1.5 h-px bg-black/[0.08] dark:bg-white/[0.11]"
                    />
                  )}
                  {otpBotPlacement.showInMainList &&
                    idx === otpBotPlacement.insertBeforeIndex &&
                    renderOTPBotRowItem(otpBotPinned)}
                  {renderSenderRowItem(item)}
                </React.Fragment>
              ))}
              {otpBotPlacement.showInMainList &&
                otpBotPlacement.insertBeforeIndex >= senderRowsWithBuckets.length &&
                renderOTPBotRowItem(otpBotPinned)}
            </>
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
                onPrefetchChat={onPrefetchChat}
                onSyncAccount={onSyncAccount}
                onFullSyncAccount={onFullSyncAccount}
                onEditAccount={onEditAccount}
              />
            );
          })
        )}

        {canLoadMoreThreads && (
          <div ref={loadMoreSentinelRef} className="tg-list-full-only py-2.5 px-2 text-center">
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
          </div>
        </div>
      </div>

      {/* 窄轨底部快捷工具座（左贴窄轨中轴线，与上方唯一头像列同轴垂直收放） */}
      <div
        aria-hidden={!desktopCollapsed || undefined}
        inert={!desktopCollapsed || undefined}
        className="tg-rail-bottom-dock-grid hidden md:grid shrink-0"
      >
        <div className="tg-rail-bottom-dock-inner">
          <div className="tg-rail-bottom-dock-col py-2 border-t border-black/[0.07] dark:border-white/[0.08] flex flex-col items-center gap-1.5">
            {!IS_LITE_EDITION && (
              <button
                type="button"
                onClick={onOpenCompose}
                title={tr('撰写新邮件 (C)', 'Compose new email (C)')}
                aria-label={tr('撰写新邮件', 'New email')}
                className="w-9 h-9 rounded-xl bg-tg-accent hover:bg-tg-accent-hover text-white flex items-center justify-center shadow-2xs transition-colors cursor-pointer"
              >
                <SquarePen className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onOpenPalette}
              title={tr('聚光灯全文搜索 (⌘K)', 'Spotlight Search (⌘K)')}
              aria-label={tr('搜索', 'Search')}
              className="w-9 h-9 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
        </div>
      </aside>

      {renderTgDockTooltipPortal()}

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
          onSelectForBatch={handleSelectThreadForBatch}
        />
      )}

      {otpCtxMenu && onToggleOTPBotPinned && (
        <TelegramOTPBotContextMenu
          ctxMenu={otpCtxMenu}
          otpBot={otpBot}
          isPinned={otpBotPinned}
          onClose={() => setOtpCtxMenu(null)}
          onTogglePinned={onToggleOTPBotPinned}
          onSelectOTPBot={() => onSelectChat({ kind: 'otp_bot' })}
        />
      )}

      {!IS_LITE_EDITION && actionCtxMenu && onToggleActionBotPinned && (
        <TelegramActionBotContextMenu
          ctxMenu={actionCtxMenu}
          isPinned={actionBotPinned}
          onClose={() => setActionCtxMenu(null)}
          onTogglePinned={onToggleActionBotPinned}
          onSelectActionBot={() => onSelectChat({ kind: 'action_bot' })}
        />
      )}
    </>
  );
};
