import React, {
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RotateCcw, X } from 'lucide-react';
import {
  api, ApiRequestError, copyText, type Account, type ArchivedSummary, type Attachment, type ChannelThread,
  type ChatBubbleMessage, type MailFilter, type MessageSummary, type OutboxItemSummary, type OTPBotSummary,
  type OverviewCounts, type ProviderPreset, type SavedSearch, type SenderThread,
  type TGCategoryCounts, type TGCustomFolder, type TGCustomFolderInput,
  type TGListGroupSortMode, type TGPrefAction, type TGSceneKey,
} from '../api/client';
import { PaneResizeHandle } from '../components/PaneResizeHandle';
import { WallpaperStage } from '../components/WallpaperStage';
import {
  OTP_DIAGNOSE_EVENT,
  notifyOTPRadarIncomingMessage,
  primeOTPRadarMessageBaseline,
} from '../utils/otpRadarBus';
import { parseAccountConnectionError } from '../utils/accountError';
import { IS_LITE_EDITION } from '../edition';

const LazyOTPWaitingRadarBar = IS_LITE_EDITION
  ? React.lazy(() =>
      import('../components/OTPWaitingRadarBar').then((m) => ({
        default: m.OTPWaitingRadarBar,
      }))
    )
  : null;

const LazyAccountModal = React.lazy(() =>
  import('../components/AccountModal').then((m) => ({ default: m.AccountModal }))
);
const LazySettingsModal = React.lazy(() =>
  import('../components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const ShareLinksModal = React.lazy(() =>
  import('../components/ShareLinksModal').then((m) => ({ default: m.ShareLinksModal }))
);
const ShortcutsModal = React.lazy(() =>
  import('../components/ShortcutsModal').then((m) => ({ default: m.ShortcutsModal }))
);
const LazyOTPDiagnoseModal = IS_LITE_EDITION
  ? React.lazy(() =>
      import('../components/OTPDiagnoseModal').then((m) => ({
        default: m.OTPDiagnoseModal,
      }))
    )
  : null;
const LazyUpdateModal = React.lazy(() =>
  import('../components/UpdateModal').then((m) => ({ default: m.UpdateModal }))
);
const LazyTelegramCommandPalette = React.lazy(() =>
  import('./TelegramCommandPalette').then((m) => ({ default: m.TelegramCommandPalette }))
);
const LazyTelegramFolderModal = React.lazy(() =>
  import('./TelegramFolderModal').then((m) => ({ default: m.TelegramFolderModal }))
);
const LazyTelegramHTMLModal = React.lazy(() =>
  import('./TelegramHTMLModal').then((m) => ({ default: m.TelegramHTMLModal }))
);
const LazyTelegramTriageModal = React.lazy(() =>
  import('./TelegramTriageModal').then((m) => ({ default: m.TelegramTriageModal }))
);
import { AnimatedFloatingPresence, useRetainedValue } from '../hooks/useAnimeMotion';
import type { ChatSwitchDirection } from '../utils/animeMotion';
import {
  clearWarmWorkbenchCache,
  notifyBootDataReady,
  readWarmDefaultMessages,
  readWarmDefaultTGThreads,
  readWarmOverview,
  readWarmPresets,
} from '../utils/workbenchWarmCache';
import {
  applyAccountOrder,
  clearFocusMessageFromLocation,
  peekFocusMessageFromLocation,
  upsertAccountInList,
  useMailboxSSE,
  useWakeAutoSync,
} from '../hooks/useMailboxSSE';
import { useI18n } from '../i18n';
import {
  MEMORY_RELEASED_EVENT,
  registerMemoryReleaser,
  setRenderScope,
  type MemoryReleaseStats,
} from '../utils/renderMemory';
import { onHostNavigate, syncHostDraftState, syncHostRoute } from '../platform/bridge';
import { buildTGResumeRoute, nextTelegramResumeURL } from '../utils/resumeRoute';
import { useTheme } from '../theme';
import {
  computeSilentRefreshLimit,
  mergeSilentRefreshSnapshot,
  mergeUniquePage,
} from '../utils/pagination';
import {
  isPaneResizing,
  runDirectSidebarCollapseFlip,
  startPaneCollapseTransition,
} from '../utils/paneMotionCoordinator';
import {
  STORAGE_HARD_LIMITS,
  TG_INSPECTOR_WIDTH_KEY,
  TG_LEFT_WIDTH_KEY,
  clearStoredPaneWidth,
  getTGInspectorBounds,
  getTGLeftBounds,
  readStoredPaneWidth,
  resolveEffectivePaneWidth,
  writeStoredPaneWidth,
} from '../utils/paneResizeState';
import { useViewportResizeBudget } from '../hooks/useViewportResizeBudget';
import {
  TelegramBubbleStream,
  type ComposeDraftOptions,
  type FocusedMessageTarget,
  type UnreadBannerSnapshot,
} from './TelegramBubbleStream';
import type { ComposeMode } from '../utils/mailReply';
import type { ComposeUndoSnapshot } from './TelegramComposeModal';
import type { OTPBotSubFilter } from './stream/TelegramBotComposer';
import {
  TelegramChatList, type ActiveChatTarget, type TelegramActiveChatTarget, type TGFolderFilter, type TGViewMode,
} from './TelegramChatList';
import { subscribeActionsChanged } from '../utils/actionsHelpers';
import { TelegramContactInspector } from './TelegramContactInspector';
import type { TriageExecutionResult } from './TelegramTriageModal';
import { resolveThreadScene } from './chatlist/TelegramChatRows';
import { shouldHideFeedbackBotForOfficialSelf } from '../utils/officialFeedback';
import { pickBestOTPMessageForShortcut } from '../utils/mailShortcuts';
import { TG_SCENE_ORDER, computeConversationKey } from './tgUtils';
import {
  doesMessageMatchActiveRoom, getChatIdentity, parseInitialChatFromLocation,
  useDebouncedTrimmed, usePersistedState,
  useTelegramShortcuts, useTelegramUndoToast,
} from './useTelegramShortcuts';
import {
  TG_CROSS_CHAT_HOLD_MS,
  TG_STREAM_CACHE_FRESH_MS,
  areTGStreamMessageSnapshotsEqual,
  buildTGStreamKey,
  resolveTGRenderScopeIdentity,
  resolveTGStreamPresentation,
  shouldInvalidateStreamKeyForIncomingMessage,
  type SnapBottomRequest,
} from '../utils/tgScrollState';
import {
  createByteBudgetedTGStreamCache,
  parseHostVisibilityEvent,
  reportHostDraftState,
} from '../utils/byteBudgetLru';
import {
  collectThreadAccountIds,
  resolveInitialTGViewMode,
  resolveRoomAccountScopeOnSidebarChange,
  resolveRoomAndSidebarScopeChange,
  resolveViewModeForSelectedChat,
  resolveViewModeTransition,
  shouldFallbackEmptyScopedRoom,
} from '../utils/tgViewSwitchState';
import {
  TG_ACTION_BOT_PINNED_KEY,
  TG_OTP_BOT_PINNED_KEY,
  TG_PINNED_STRIP_COLLAPSED_KEY,
  findOTPBotTimeInsertIndex,
  parseActionBotPinned,
  parseOTPBotPinned,
  parsePinnedStripCollapsed,
  resolveActionBotListPlacement,
  resolveOTPBotListPlacement,
  serializeActionBotPinned,
  serializeOTPBotPinned,
  serializePinnedStripCollapsed,
  shouldShowActionBotInPinnedStrip,
  shouldShowOTPBotInPinnedStrip,
  shouldShowPinnedStripRail,
} from '../utils/tgPinnedStripState';
import { useTGSeamStyle } from '../hooks/useTGSeamStyle';
import {
  parseTGSeamQueryOverride,
  resolveSeamShortcutDigit,
} from '../utils/tgSeamPrefs';
import { TGSeamQuickSwitcher } from './TGSeamQuickSwitcher';

const LazyTelegramComposeModal = !IS_LITE_EDITION
  ? React.lazy(() => import('./TelegramComposeModal').then((m) => ({ default: m.TelegramComposeModal })))
  : null;
const LazyTelegramActionBotView = !IS_LITE_EDITION
  ? React.lazy(() => import('./TelegramActionBotView').then((m) => ({ default: m.TelegramActionBotView })))
  : null;

const THREADS_PAGE_SIZE = 160;
const MAX_THREADS_SILENT_REFRESH_LIMIT = 300;
const CHAT_PAGE_SIZE = 40;
const MAX_CHAT_SILENT_REFRESH_LIMIT = 150;
const INITIAL_COUNTS: OverviewCounts = { total: 0, unread: 0, otp: 0, starred: 0 };
const INITIAL_CAT_COUNTS: TGCategoryCounts = { all: 0, people: 0, feeds: 0 };
const INITIAL_OTP_BOT: OTPBotSummary = {
  total_count: 0, unread_count: 0, last_message_id: 0,
  last_sender_name: '', last_account: '', last_subject: '', last_otp_code: '',
};

function useStableCallback<Args extends unknown[], R>(
  fn: (...args: Args) => R
): (...args: Args) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: Args) => ref.current(...args), []);
}

export const TelegramApp: React.FC<{ onNavigateClassic: () => void }> = ({ onNavigateClassic }) => {
  const { themeMode, resolvedTheme, toggleQuickTheme } = useTheme();
  const { tr } = useI18n();
  const { seamStyle, setSeamStyle } = useTGSeamStyle();
  const [seamLabVisible, setSeamLabVisible] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const { forceShowLab } = parseTGSeamQueryOverride(window.location.search);
    return forceShowLab;
  });

  const initialWarmOverview = useMemo(() => readWarmOverview(), []);
  const initialWarmPresets = useMemo(() => readWarmPresets(), []);
  const initialWarmTG = useMemo(() => readWarmDefaultTGThreads(), []);

  const [counts, setCounts] = useState<OverviewCounts>(
    () => initialWarmOverview?.counts ?? INITIAL_COUNTS
  );
  const [accounts, setAccounts] = useState<Account[]>(
    () => initialWarmOverview?.accounts ?? []
  );
  const [oauthBannerDismissed, setOauthBannerDismissed] = useState(false);
  const [presets, setPresets] = useState<ProviderPreset[]>(
    () => initialWarmPresets ?? []
  );

  const initialRoute = useMemo(() => parseInitialChatFromLocation(), []);
  // 地址栏同步会把一次性 message_id 参数替换成当前会话路由，挂载前先记下待定位邮件
  const initialFocusTarget = useMemo(() => peekFocusMessageFromLocation(), []);
  const [viewMode, setViewModePersisted] = usePersistedState<TGViewMode>(
    'mh_tg_view_mode',
    (raw) =>
      resolveInitialTGViewMode(
        raw === 'channel' ? 'channel' : 'sender',
        initialRoute.activeChat
      )
  );
  const [folder, setFolder] = useState<TGFolderFilter>('all');
  const [customFolders, setCustomFolders] = useState<TGCustomFolder[]>(
    () => initialWarmTG?.response?.custom_folders ?? []
  );
  const [activeFolderId, setActiveFolderId] = useState<number>(0);
  const [groupSortMode, setGroupSortMode] = usePersistedState<TGListGroupSortMode>(
    'mh_tg_group_sort',
    (raw) => (raw === 'scene' || raw === 'unread_first' || raw === 'volume' || raw === 'time' ? raw : 'time')
  );
  const [viewingArchived, setViewingArchived] = useState(false);
  const [accountScopeId, setAccountScopeId] = useState<number>(0);
  const [roomAccountScopeId, setRoomAccountScopeId] = useState<number>(0);
  const canHydrateInitialWarmTG = Boolean(
    viewMode === 'sender' &&
      accountScopeId === 0 &&
      !viewingArchived &&
      folder === 'all' &&
      activeFolderId === 0 &&
      groupSortMode === 'time' &&
      initialWarmTG?.response?.senders
  );
  const [categoryCounts, setCategoryCounts] = useState<TGCategoryCounts>(
    () =>
      accountScopeId === 0 && !viewingArchived
        ? initialWarmTG?.response?.category_counts ?? INITIAL_CAT_COUNTS
        : INITIAL_CAT_COUNTS
  );
  const [chatDisplayMode, setChatDisplayMode] = usePersistedState<'bubble' | 'card'>(
    'mh_tg_display_mode',
    (raw) => (raw === 'card' ? 'card' : 'bubble')
  );
  const [inspectorOpen, setInspectorOpenRaw] = useState<boolean>(false);
  const inspectorOpenRef = useRef<boolean>(inspectorOpen);
  inspectorOpenRef.current = inspectorOpen;
  const setInspectorOpen = useCallback((next: boolean) => {
    if (inspectorOpenRef.current === next) return;
    if (activeChatRef.current && !isPaneResizing()) {
      startPaneCollapseTransition(330, 'right');
    }
    setInspectorOpenRaw(next);
  }, []);
  const handleToggleInspector = useCallback(() => {
    setInspectorOpen(!inspectorOpenRef.current);
  }, [setInspectorOpen]);
  const handleCloseInspector = useCallback(() => {
    setInspectorOpen(false);
  }, [setInspectorOpen]);
  const [sidebarCollapsed, setSidebarCollapsedRaw] = usePersistedState<boolean>(
    'mh_tg_sidebar_collapsed',
    (raw) => raw === '1',
    (val) => (val ? '1' : '0')
  );
  const sidebarCollapsedRef = useRef<boolean>(sidebarCollapsed);
  const sidebarCollapsedStateRef = useRef<boolean>(sidebarCollapsed);
  sidebarCollapsedStateRef.current = sidebarCollapsed;
  const setSidebarCollapsed = useCallback(
    (next: boolean) => {
      const shellEl =
        typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>('.tg-left-pane-shell')
          : null;
      const domCollapsed =
        shellEl && (shellEl.dataset.collapsed === '1' || shellEl.dataset.collapsed === '0')
          ? shellEl.dataset.collapsed === '1'
          : sidebarCollapsedRef.current;
      if (
        sidebarCollapsedRef.current === next &&
        domCollapsed === next &&
        sidebarCollapsedStateRef.current === next &&
        !isPaneResizing()
      ) {
        return;
      }
      sidebarCollapsedRef.current = next;
      if (next && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('mh:close-tg-topbar-menus'));
      }
      const deferred = runDirectSidebarCollapseFlip({
        shellSelector: '.tg-left-pane-shell',
        nextCollapsed: next,
        durationMs: 310,
        side: 'left',
        onCommitReactState: (finalCollapsed) => {
          if (sidebarCollapsedRef.current === finalCollapsed) {
            startTransition(() => {
              setSidebarCollapsedRaw(finalCollapsed);
            });
          }
        },
      });
      if (deferred) {
        setTimeout(() => {
          try {
            localStorage.setItem('mh_tg_sidebar_collapsed', next ? '1' : '0');
          } catch {
            // ignore
          }
        }, 0);
      }
    },
    [setSidebarCollapsedRaw]
  );

  const { viewportWidth, isMacWindowed } = useViewportResizeBudget();
  const [leftPreferredWidth, setLeftPreferredWidth] = useState<number | null>(() =>
    readStoredPaneWidth(TG_LEFT_WIDTH_KEY, STORAGE_HARD_LIMITS.tgLeft)
  );
  const [inspectorPreferredWidth, setInspectorPreferredWidth] = useState<number | null>(() =>
    readStoredPaneWidth(TG_INSPECTOR_WIDTH_KEY, STORAGE_HARD_LIMITS.tgInspector)
  );

  const tgLeftBounds = useMemo(
    () => getTGLeftBounds({ viewportWidth, isMacWindowed }),
    [viewportWidth, isMacWindowed]
  );
  const effectiveTgLeftWidth = resolveEffectivePaneWidth(
    leftPreferredWidth,
    tgLeftBounds
  );
  const effectiveTgLeftFootprint = sidebarCollapsed
    ? tgLeftBounds.railWidth ?? 64
    : effectiveTgLeftWidth;

  const tgInspectorBounds = useMemo(
    () =>
      getTGInspectorBounds({
        roomStageWidth: Math.max(0, viewportWidth - effectiveTgLeftFootprint),
      }),
    [viewportWidth, effectiveTgLeftFootprint]
  );
  const effectiveInspectorWidth = resolveEffectivePaneWidth(
    inspectorPreferredWidth,
    tgInspectorBounds
  );

  const handleChangeTgLeftWidth = useCallback(
    (nextWidth: number | null, commit: boolean) => {
      setLeftPreferredWidth(nextWidth);
      if (!commit) return;
      if (nextWidth === null) {
        clearStoredPaneWidth(TG_LEFT_WIDTH_KEY);
      } else {
        writeStoredPaneWidth(TG_LEFT_WIDTH_KEY, nextWidth);
      }
    },
    []
  );

  const handleChangeTgInspectorWidth = useCallback(
    (nextWidth: number | null, commit: boolean) => {
      setInspectorPreferredWidth(nextWidth);
      if (!commit) return;
      if (nextWidth === null) {
        clearStoredPaneWidth(TG_INSPECTOR_WIDTH_KEY);
      } else {
        writeStoredPaneWidth(TG_INSPECTOR_WIDTH_KEY, nextWidth);
      }
    },
    []
  );
  const [pinnedStripCollapsed, setPinnedStripCollapsed] =
    usePersistedState<boolean>(
      TG_PINNED_STRIP_COLLAPSED_KEY,
      parsePinnedStripCollapsed,
      serializePinnedStripCollapsed
    );
  const [otpBotPinned, setOtpBotPinned] = usePersistedState<boolean>(
    TG_OTP_BOT_PINNED_KEY,
    parseOTPBotPinned,
    serializeOTPBotPinned
  );
  const [actionBotPinned, setActionBotPinned] = usePersistedState<boolean>(
    TG_ACTION_BOT_PINNED_KEY,
    parseActionBotPinned,
    serializeActionBotPinned
  );

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch] = useDebouncedTrimmed(searchInput, 200);
  const debouncedSearchRef = useRef(debouncedSearch);
  debouncedSearchRef.current = debouncedSearch;
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [senders, setSenders] = useState<SenderThread[]>(
    () => (canHydrateInitialWarmTG ? initialWarmTG?.response?.senders ?? [] : [])
  );
  const sendersRef = useRef(senders);
  sendersRef.current = senders;
  const [totalSenders, setTotalSenders] = useState(
    () => (canHydrateInitialWarmTG ? initialWarmTG?.response?.total ?? 0 : 0)
  );
  const [loadingMoreThreads, setLoadingMoreThreads] = useState(false);
  const [loadMoreThreadsFailed, setLoadMoreThreadsFailed] = useState(false);
  const [threadsExhausted, setThreadsExhausted] = useState(false);
  const loadingMoreThreadsRef = useRef(false);
  const threadsNextOffsetRef = useRef(
    canHydrateInitialWarmTG ? initialWarmTG?.response?.senders?.length ?? 0 : 0
  );
  const [pinnedSenders, setPinnedSenders] = useState<SenderThread[]>(
    () =>
      canHydrateInitialWarmTG && initialWarmTG?.response?.senders
        ? initialWarmTG.response.senders.filter((s) => s.is_pinned)
        : []
  );
  const [channels, setChannels] = useState<ChannelThread[]>([]);
  const [otpBot, setOtpBot] = useState<OTPBotSummary>(
    () =>
      canHydrateInitialWarmTG
        ? initialWarmTG?.response?.otp_bot ?? INITIAL_OTP_BOT
        : INITIAL_OTP_BOT
  );
  const [archivedSummary, setArchivedSummary] = useState<ArchivedSummary>(
    () =>
      canHydrateInitialWarmTG
        ? initialWarmTG?.response?.archived ?? { thread_count: 0, unread_count: 0 }
        : { thread_count: 0, unread_count: 0 }
  );
  const [triageBadgeCount, setTriageBadgeCount] = useState(0);
  const [loadingThreads, setLoadingThreads] = useState(
    () => !canHydrateInitialWarmTG
  );
  const [syncingAll, setSyncingAll] = useState(false);

  const [activeChat, setActiveChat] = useState<ActiveChatTarget | null>(initialRoute.activeChat);
  const [actionBotOpen, setActionBotOpen] = useState(false);
  const [actionRefreshTick, setActionRefreshTick] = useState(0);
  const [chatSwitchDirection, setChatSwitchDirection] = useState<ChatSwitchDirection>(0);
  const activeChatRef = useRef<ActiveChatTarget | null>(activeChat);
  activeChatRef.current = activeChat;
  const [mobileInRoom, setMobileInRoom] = useState<boolean>(initialRoute.mobileInRoom);
  const mobileInRoomRef = useRef<boolean>(mobileInRoom);
  mobileInRoomRef.current = mobileInRoom;

  const [chatSearchInput, setChatSearchInput] = useState('');
  const [debouncedChatSearch, setDebouncedChatSearch] = useDebouncedTrimmed(chatSearchInput, 200);
  const [otpBotSubFilter, setOtpBotSubFilter] = useState<OTPBotSubFilter>('all');
  const [botsRefreshTick, setBotsRefreshTick] = useState(0);

  const [messagesDesc, setMessagesDesc] = useState<ChatBubbleMessage[]>([]);

  useEffect(() => {
    if (!IS_LITE_EDITION) return;
    let maxId = 0;
    for (const item of messagesDesc) {
      if (typeof item.id === 'number' && item.id > maxId) maxId = item.id;
    }
    if (maxId > 0) primeOTPRadarMessageBaseline(maxId);
  }, [messagesDesc]);
  const [diagnoseMessageId, setDiagnoseMessageId] = useState<number | null>(null);

  useEffect(() => {
    if (!IS_LITE_EDITION) return;
    const onDiagnoseEvent = (ev: Event) => {
      const mid = Number(
        (ev as CustomEvent<{ messageId?: number }>).detail?.messageId || 0
      );
      if (mid > 0) setDiagnoseMessageId(mid);
    };
    window.addEventListener(OTP_DIAGNOSE_EVENT, onDiagnoseEvent as EventListener);
    return () =>
      window.removeEventListener(
        OTP_DIAGNOSE_EVENT,
        onDiagnoseEvent as EventListener
      );
  }, []);
  const [messagesChatIdentity, setMessagesChatIdentity] = useState('');
  const [totalChatMessages, setTotalChatMessages] = useState(0);
  const [loadedStreamKey, setLoadedStreamKey] = useState<string>('');
  const loadedStreamKeyRef = useRef<string>('');
  const lastRenderedLoadedStreamKeyRef = useRef(loadedStreamKey);
  if (lastRenderedLoadedStreamKeyRef.current !== loadedStreamKey) {
    lastRenderedLoadedStreamKeyRef.current = loadedStreamKey;
    loadedStreamKeyRef.current = loadedStreamKey;
  }
  const targetStreamKeyRef = useRef<string>('');
  const isLiveStreamSyncedRef = useRef(false);
  const [snapBottomRequest, setSnapBottomRequest] = useState<SnapBottomRequest | null>(null);
  const streamCacheRef = useRef(
    createByteBudgetedTGStreamCache<ChatBubbleMessage>({
      maxEntries: 16,
      maxBytes: 10 * 1024 * 1024,
    })
  );
  const prefetchInFlightRef = useRef<Set<string>>(new Set());
  const [unreadBanner, setUnreadBanner] = useState<UnreadBannerSnapshot | null>(null);
  const [loadingChat, setLoadingChat] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadOlderFailed, setLoadOlderFailed] = useState(false);
  const [chatOlderExhausted, setChatOlderExhausted] = useState(false);
  const loadingOlderRef = useRef(false);
  const chatNextOffsetRef = useRef(0);

  const [htmlModalMessage, setHtmlModalMessage] = useState<ChatBubbleMessage | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeDirty, setComposeDirty] = useState(false);
  const [composeChunkMounted, setComposeChunkMounted] = useState(false);
  if (composeOpen && !composeChunkMounted) {
    setComposeChunkMounted(true);
  }
  const [composeMode, setComposeMode] = useState<ComposeMode>('compose');
  const [composeDefaultTo, setComposeDefaultTo] = useState('');
  const [composeDefaultAccountId, setComposeDefaultAccountId] = useState<number | undefined>(undefined);
  const [composeInitialCc, setComposeInitialCc] = useState('');
  const [composeInitialSubject, setComposeInitialSubject] = useState('');
  const [composeFallbackSubject, setComposeFallbackSubject] = useState('');
  const [composeInitialBody, setComposeInitialBody] = useState('');
  const [composeInitialFiles, setComposeInitialFiles] = useState<File[]>([]);
  const [composeReplyToMsgId, setComposeReplyToMsgId] = useState<number | undefined>(undefined);
  const [composeForwardFromMsgId, setComposeForwardFromMsgId] = useState<number | undefined>(undefined);
  const [composeForwardedAttachmentsHint, setComposeForwardedAttachmentsHint] = useState<
    Attachment[] | undefined
  >(undefined);
  const [composeInitialFeedbackVersion, setComposeInitialFeedbackVersion] =
    useState<import('../utils/officialFeedback').FeedbackVersionSelection | null>(
      null
    );
  const [composeDefaultIdentityId, setComposeDefaultIdentityId] = useState<number | undefined>(undefined);
  const [composeDefaultFromEmail, setComposeDefaultFromEmail] = useState<string | undefined>(undefined);
  const [composeDefaultFromName, setComposeDefaultFromName] = useState<string | undefined>(undefined);
  const [composeDefaultReplyTo, setComposeDefaultReplyTo] = useState<string | undefined>(undefined);
  const [composeRestoredUndoSnapshot, setComposeRestoredUndoSnapshot] =
    useState<ComposeUndoSnapshot | null>(null);

  // 写信弹窗打开期间监听输入/变更事件，识别未保存草稿；关闭后立即复位
  useEffect(() => {
    if (!composeOpen) {
      setComposeDirty(false);
      return;
    }
    const markComposeDirty = () => setComposeDirty(true);
    document.addEventListener('input', markComposeDirty, true);
    document.addEventListener('change', markComposeDirty, true);
    return () => {
      document.removeEventListener('input', markComposeDirty, true);
      document.removeEventListener('change', markComposeDirty, true);
    };
  }, [composeOpen]);

  const hasInitialComposeDraft = Boolean(
    composeMode !== 'compose' ||
      composeInitialBody.trim() ||
      composeInitialSubject.trim() ||
      composeInitialCc.trim() ||
      composeDefaultTo.trim() ||
      composeInitialFiles.length > 0 ||
      composeReplyToMsgId ||
      composeForwardFromMsgId ||
      (composeForwardedAttachmentsHint &&
        composeForwardedAttachmentsHint.length > 0) ||
      composeRestoredUndoSnapshot?.body?.trim() ||
      composeRestoredUndoSnapshot?.subject?.trim() ||
      composeRestoredUndoSnapshot?.to?.trim() ||
      composeRestoredUndoSnapshot?.cc?.trim() ||
      composeRestoredUndoSnapshot?.bcc?.trim() ||
      (composeRestoredUndoSnapshot?.files &&
        composeRestoredUndoSnapshot.files.length > 0)
  );
  const hasUnsavedComposeDraft = Boolean(
    composeOpen && (composeDirty || hasInitialComposeDraft)
  );

  // 宿主路由同步带当前会话参数（sender / channel / chat），关窗卸载或休眠后重开能恢复同一聊天
  const tgResumeRoute = useMemo(() => buildTGResumeRoute(activeChat), [activeChat]);

  useEffect(() => {
    syncHostRoute(tgResumeRoute);
    if (typeof window === 'undefined') return;
    // 地址栏同步为当前会话路由：切换会话后按 Cmd+R 重新加载不会回跳到初始 URL 里的旧会话
    const nextURL = nextTelegramResumeURL(
      window.location.pathname,
      window.location.search,
      tgResumeRoute
    );
    if (nextURL) {
      window.history.replaceState(window.history.state, '', nextURL);
    }
  }, [tgResumeRoute]);

  // 草稿防误休眠上报：挂载及草稿状态变化时同步
  useEffect(() => {
    syncHostDraftState(hasUnsavedComposeDraft);
    reportHostDraftState({
      hasUnsavedDraft: hasUnsavedComposeDraft,
      route: '/tg',
    });
  }, [hasUnsavedComposeDraft]);

  useEffect(() => {
    return () => {
      syncHostDraftState(false);
      reportHostDraftState({ hasUnsavedDraft: false, route: '/tg' });
    };
  }, []);

  // 切后台/宿主不可见 60s 后裁剪大正文会话快照缓存，仅保留当前会话
  useEffect(() => {
    let pruneTimer: ReturnType<typeof setTimeout> | null = null;
    const clearPruneTimer = () => {
      if (pruneTimer !== null) {
        clearTimeout(pruneTimer);
        pruneTimer = null;
      }
    };
    const pruneCaches = () => {
      pruneTimer = null;
      streamCacheRef.current.pruneExcept(
        loadedStreamKeyRef.current || targetStreamKeyRef.current
      );
    };
    const handleHiddenChange = (hidden: boolean) => {
      if (!hidden) {
        clearPruneTimer();
        return;
      }
      if (pruneTimer !== null) return;
      pruneTimer = setTimeout(pruneCaches, 60_000);
    };
    const onVisibilityChange = () => {
      handleHiddenChange(
        document.visibilityState === 'hidden' || document.hidden === true
      );
    };
    const onHostVisibility = (ev: Event) => {
      const visible = parseHostVisibilityEvent(ev);
      if (visible === null) return;
      handleHiddenChange(!visible);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('maillite:host-visibility', onHostVisibility);
    if (
      typeof document !== 'undefined' &&
      (document.visibilityState === 'hidden' || document.hidden === true)
    ) {
      handleHiddenChange(true);
    }
    return () => {
      clearPruneTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('maillite:host-visibility', onHostVisibility);
    };
  }, []);

  // 宿主「释放内存」时同步裁剪会话快照缓存
  useEffect(() => {
    return registerMemoryReleaser(() =>
      streamCacheRef.current.pruneExcept(
        loadedStreamKeyRef.current || targetStreamKeyRef.current || null
      )
    );
  }, []);

  const [outboxToast, setOutboxToast] = useState<{
    id: number;
    message: string;
    snapshot: ComposeUndoSnapshot | null;
  } | null>(null);
  const retainedOutboxToast = useRetainedValue(outboxToast);
  const outboxToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outboxToastIdRef = useRef<number | null>(null);

  const clearOutboxToastTimer = useCallback(() => {
    if (outboxToastTimerRef.current) {
      clearTimeout(outboxToastTimerRef.current);
      outboxToastTimerRef.current = null;
    }
  }, []);

  const showOutboxToast = useCallback(
    (
      id: number,
      message: string,
      snapshot: ComposeUndoSnapshot | null,
      durationMs = 6000
    ) => {
      clearOutboxToastTimer();
      outboxToastIdRef.current = id;
      setOutboxToast({ id, message, snapshot });
      outboxToastTimerRef.current = setTimeout(() => {
        outboxToastTimerRef.current = null;
        if (outboxToastIdRef.current === id) outboxToastIdRef.current = null;
        setOutboxToast((prev) => (prev && prev.id === id ? null : prev));
      }, durationMs);
    },
    [clearOutboxToastTimer]
  );

  const dismissOutboxToastById = useCallback(
    (id: number) => {
      // 只清理与当前展示一致的撤销胶囊：连续发信时上一封邮件的 SSE 到达不得误清下一封邮件的消失定时器
      if (outboxToastIdRef.current !== id) return;
      outboxToastIdRef.current = null;
      clearOutboxToastTimer();
      setOutboxToast((prev) => (prev && prev.id === id ? null : prev));
    },
    [clearOutboxToastTimer]
  );

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [triageOpen, setTriageOpen] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<TGCustomFolder | null>(null);
  const [initialFolderSenderKey, setInitialFolderSenderKey] = useState('');
  const [allKnownSenders, setAllKnownSenders] = useState<SenderThread[]>([]);
  const { undoToast, showUndoToast, dismissUndoToast } = useTelegramUndoToast();
  const undoToastRef = useRef(undoToast);
  undoToastRef.current = undoToast;
  const retainedUndoToast = useRetainedValue(undoToast);
  const pendingDeletesRef = useRef<Map<number, Promise<unknown>>>(new Map());
  const historyRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 全局 / 当前视图一键已读与批量操作共用的轻量提示（2.6 秒自动消失，不带撤销按钮，与 undoToast 互不干扰）
  const [markingAllChatsRead, setMarkingAllChatsRead] = useState(false);
  const [quickToast, setQuickToast] = useState<string | null>(null);
  const retainedQuickToast = useRetainedValue(quickToast);
  const quickToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 协调左侧会话多选与右侧气泡多选互斥，避免两侧同时激活导致 Cmd+A / Esc 串层
  const [dismissThreadSelectionNonce, setDismissThreadSelectionNonce] = useState(0);
  const [dismissBubbleSelectionNonce, setDismissBubbleSelectionNonce] = useState(0);
  const handleThreadSelectionModeChange = useCallback((active: boolean) => {
    if (active) setDismissBubbleSelectionNonce((n) => n + 1);
  }, []);
  const handleBubbleSelectionModeChange = useCallback((active: boolean) => {
    if (active) setDismissThreadSelectionNonce((n) => n + 1);
  }, []);

  const showQuickToast = useCallback((text: string, durationMs = 2600) => {
    if (quickToastTimerRef.current) clearTimeout(quickToastTimerRef.current);
    setQuickToast(text);
    quickToastTimerRef.current = setTimeout(() => {
      quickToastTimerRef.current = null;
      setQuickToast(null);
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (quickToastTimerRef.current) clearTimeout(quickToastTimerRef.current);
      if (outboxToastTimerRef.current) clearTimeout(outboxToastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const onReleased = (ev: Event) => {
      const detail = (ev as CustomEvent<MemoryReleaseStats>).detail;
      const bodies =
        detail && typeof detail.releasedBodies === 'number' ? detail.releasedBodies : 0;
      showQuickToast(
        bodies > 0
          ? tr(
              '已释放内存：' + bodies + ' 处正文已回收',
              'Memory released: ' + bodies + ' bodies reclaimed'
            )
          : tr('已释放内存', 'Memory released'),
        2200
      );
    };
    window.addEventListener(MEMORY_RELEASED_EVENT, onReleased);
    return () => window.removeEventListener(MEMORY_RELEASED_EVENT, onReleased);
  }, [showQuickToast, tr]);


  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [accountModalTab, setAccountModalTab] = useState<'single' | 'batch' | 'backup'>('single');
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shareLinksOpen, setShareLinksOpen] = useState(false);
  const [shareLinksAccountId, setShareLinksAccountId] = useState<number | null>(null);
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [focusAliasNonce, setFocusAliasNonce] = useState(0);
  const [sseConnected, setSseConnected] = useState(false);
  const [focusedMessageTarget, setFocusedMessageTarget] = useState<FocusedMessageTarget | null>(null);
  const pendingFocusBubbleRef = useRef<{ chatKey: string; bubble: ChatBubbleMessage } | null>(null);
  const focusReqSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      if (historyRefreshTimerRef.current) clearTimeout(historyRefreshTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .listSavedSearches()
      .then((items) => {
        if (!cancelled) {
          setSavedSearches(Array.isArray(items) ? items : []);
        }
      })
      .catch(() => {
        // 已保存搜索加载失败不阻塞主界面
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onSeamKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (!ev.altKey || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const next = resolveSeamShortcutDigit(ev.code, ev.key);
      if (!next) return;
      ev.preventDefault();
      setSeamStyle(next);
    };
    window.addEventListener('keydown', onSeamKeyDown);
    return () => window.removeEventListener('keydown', onSeamKeyDown);
  }, [setSeamStyle]);

  const setViewMode = useCallback(
    (next: TGViewMode) => {
      const transition = resolveViewModeTransition({
        prevMode: viewMode,
        nextMode: next,
        activeChat: activeChatRef.current,
        folder,
        accountScopeId,
      });
      setViewModePersisted(next);
      setViewingArchived(transition.nextViewingArchived);
      if (transition.nextFolder !== folder) {
        setFolder(transition.nextFolder);
      }
      if (transition.nextAccountScopeId !== accountScopeId) {
        setAccountScopeId(transition.nextAccountScopeId);
      }
    },
    [viewMode, folder, accountScopeId, setViewModePersisted]
  );

  const loadAccountGroups = useCallback(async () => {
    if (!IS_LITE_EDITION) return;
    // TelegramChatTopBar 自行拉取分组并监听该事件刷新，这里只需广播变更通知
    window.dispatchEvent(new Event('mh:account-groups-changed'));
  }, []);

  useEffect(() => {
    if (!IS_LITE_EDITION) return;
    void loadAccountGroups();
  }, [loadAccountGroups]);

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.getOverview();
      if (data?.counts) setCounts(data.counts);
      if (Array.isArray(data?.accounts)) setAccounts(data.accounts);
    } catch {
      // ignore
    }
  }, []);

  const refreshTriageBadge = useCallback(async () => {
    try {
      const plan = await api.getTGTriage(accountScopeId);
      setTriageBadgeCount(plan.total_cleanable || 0);
    } catch {
      // ignore
    }
  }, [accountScopeId]);

  const threadsReqSeqRef = useRef(0);
  const mergeKnownSenders = useCallback((incoming: SenderThread[]) => {
    if (incoming.length === 0) return;
    setAllKnownSenders((prev) => {
      const map = new Map<string, SenderThread>();
      for (const p of prev) map.set(p.sender_key, p);
      for (const s of incoming) {
        const existing = map.get(s.sender_key);
        if (existing) {
          const hasAuthoritativeIds = Boolean(s.account_ids && s.account_ids.length > 0);
          const nextAccountIds = hasAuthoritativeIds
            ? collectThreadAccountIds(s.account_ids)
            : collectThreadAccountIds(existing.account_ids);
          const nextAccountCount = hasAuthoritativeIds
            ? Math.max(s.account_count || 0, nextAccountIds.length)
            : Math.max(
                s.account_count || 0,
                existing.account_count || 0,
                nextAccountIds.length
              );
          map.set(s.sender_key, {
            ...s,
            account_ids: nextAccountIds.length > 0 ? nextAccountIds : s.account_ids,
            account_count: nextAccountCount > 0 ? nextAccountCount : s.account_count,
          });
        } else {
          map.set(s.sender_key, s);
        }
      }
      return Array.from(map.values());
    });
  }, []);

  const loadThreads = useCallback(
    async (
      silent = false,
      overrideFolderId?: number,
      resetOffset = true,
      excludeSenderKeys?: ReadonlySet<string>
    ) => {
      if (!resetOffset && (viewMode !== 'sender' || loadingMoreThreadsRef.current)) {
        return;
      }
      const seq = ++threadsReqSeqRef.current;
      const targetFolderId = overrideFolderId !== undefined ? overrideFolderId : activeFolderId;
      if (resetOffset) {
        loadingMoreThreadsRef.current = false;
        setLoadingMoreThreads(false);
        setLoadMoreThreadsFailed(false);
        if (!silent) {
          setLoadingThreads(true);
          setThreadsExhausted(false);
          threadsNextOffsetRef.current = 0;
        }
      } else {
        loadingMoreThreadsRef.current = true;
        setLoadingMoreThreads(true);
        setLoadMoreThreadsFailed(false);
      }

      try {
        const effectiveSort =
          groupSortMode === 'unread_first' || groupSortMode === 'volume' ? groupSortMode : 'time';
        const offset = resetOffset
          ? 0
          : Math.max(threadsNextOffsetRef.current, sendersRef.current.length);
        const requestLimit =
          viewMode === 'sender' && resetOffset && silent
            ? computeSilentRefreshLimit(
                sendersRef.current.length,
                THREADS_PAGE_SIZE,
                MAX_THREADS_SILENT_REFRESH_LIMIT
              )
            : THREADS_PAGE_SIZE;

        const res = await api.listTGThreads({
          mode: viewMode,
          account_id: viewMode === 'sender' ? accountScopeId : 0,
          folder_id: viewMode === 'sender' && !viewingArchived ? targetFolderId : 0,
          category: 'all',
          filter: folder,
          sort: viewMode === 'sender' ? effectiveSort : 'time',
          archived: viewMode === 'sender' && viewingArchived,
          search: debouncedSearch,
          limit: requestLimit,
          offset,
        });
        if (seq !== threadsReqSeqRef.current) return;
        setSearchError(null);
        setOtpBot(res.otp_bot || INITIAL_OTP_BOT);
        if (typeof res.triage_cleanable === 'number') {
          setTriageBadgeCount(res.triage_cleanable);
        } else {
          void refreshTriageBadge();
        }
        if (res.archived) setArchivedSummary(res.archived);
        if (res.mode === 'sender' && res.category_counts) setCategoryCounts(res.category_counts);
        if (res.custom_folders) {
          setCustomFolders(res.custom_folders);
          if (targetFolderId > 0 && !res.custom_folders.some((f) => f.id === targetFolderId)) {
            setActiveFolderId(0);
          }
        }
        if (res.mode === 'channel') {
          setChannels(res.channels || []);
          setTotalSenders(0);
          setThreadsExhausted(true);
          threadsNextOffsetRef.current = 0;
        } else {
          const list = res.senders || [];
          setTotalSenders(res.total);
          mergeKnownSenders(list);

          if (resetOffset) {
            if (silent) {
              const mergedSnap = mergeSilentRefreshSnapshot({
                prev: sendersRef.current,
                freshHead: list,
                total: res.total,
                pageSize: THREADS_PAGE_SIZE,
                requestedLimit: requestLimit,
                maxBackendLimit: MAX_THREADS_SILENT_REFRESH_LIMIT,
                getKey: (s) => s.sender_key,
                excludeKeys: excludeSenderKeys,
              });
              threadsNextOffsetRef.current = mergedSnap.nextOffset;
              setThreadsExhausted(mergedSnap.exhausted);
              setSenders(mergedSnap.items);
            } else {
              threadsNextOffsetRef.current = list.length;
              setThreadsExhausted(
                list.length < THREADS_PAGE_SIZE || list.length >= res.total
              );
              setSenders(list);
            }

            const firstPageCoversAllPinned =
              !viewingArchived &&
              targetFolderId === 0 &&
              folder === 'all' &&
              !debouncedSearch &&
              (effectiveSort === 'time' || list.length >= res.total);
            if (firstPageCoversAllPinned) {
              setPinnedSenders(list.filter((s) => s.is_pinned));
            } else if (!viewingArchived) {
              api
                .listTGThreads({
                  mode: 'sender',
                  account_id: accountScopeId,
                  category: 'all',
                  filter: 'all',
                  archived: false,
                  limit: 80,
                  offset: 0,
                })
                .then((allRes) => {
                  if (seq !== threadsReqSeqRef.current) return;
                  const fullList = allRes.senders || [];
                  setPinnedSenders(fullList.filter((s) => s.is_pinned));
                  mergeKnownSenders(fullList);
                })
                .catch(() => null);
            }
          } else {
            const merged = mergeUniquePage({
              prev: sendersRef.current,
              incoming: list,
              requestOffset: offset,
              total: res.total,
              pageSize: THREADS_PAGE_SIZE,
              getKey: (s) => s.sender_key,
            });
            threadsNextOffsetRef.current = merged.nextOffset;
            setThreadsExhausted(merged.exhausted);
            setSenders(merged.items);
          }
        }
      } catch (err) {
        if (seq === threadsReqSeqRef.current) {
          if (debouncedSearch && err instanceof Error) {
            setSearchError(err.message);
          }
          if (!resetOffset) {
            setLoadMoreThreadsFailed(true);
          }
        }
      } finally {
        if (seq === threadsReqSeqRef.current) {
          setLoadingThreads(false);
          notifyBootDataReady();
          if (!resetOffset) {
            loadingMoreThreadsRef.current = false;
            setLoadingMoreThreads(false);
          }
        }
      }
    },
    [viewMode, accountScopeId, activeFolderId, folder, groupSortMode, viewingArchived, debouncedSearch, mergeKnownSenders, refreshTriageBadge]
  );

  const handleLoadMoreThreads = useCallback(
    (manual = false) => {
      if (viewMode !== 'sender') return;
      if (!manual && loadMoreThreadsFailed) return;
      if (loadingThreads || loadingMoreThreadsRef.current || threadsExhausted) return;
      if (sendersRef.current.length >= totalSenders) return;
      void loadThreads(false, undefined, false);
    },
    [viewMode, loadMoreThreadsFailed, loadingThreads, threadsExhausted, totalSenders, loadThreads]
  );

  const chatReqSeqRef = useRef(0);
  const messagesDescRef = useRef(messagesDesc);
  const lastRenderedMessagesDescRef = useRef(messagesDesc);
  if (lastRenderedMessagesDescRef.current !== messagesDesc) {
    lastRenderedMessagesDescRef.current = messagesDesc;
    messagesDescRef.current = messagesDesc;
  }
  const messagesChatIdentityRef = useRef(messagesChatIdentity);
  const lastRenderedChatIdentityRef = useRef(messagesChatIdentity);
  if (lastRenderedChatIdentityRef.current !== messagesChatIdentity) {
    lastRenderedChatIdentityRef.current = messagesChatIdentity;
    messagesChatIdentityRef.current = messagesChatIdentity;
  }
  const loadThreadsRef = useRef(loadThreads);
  loadThreadsRef.current = loadThreads;
  const deferredThreadsSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleDeferredThreadsSync = useCallback((delayMs = 420) => {
    if (deferredThreadsSyncTimerRef.current) {
      clearTimeout(deferredThreadsSyncTimerRef.current);
    }
    deferredThreadsSyncTimerRef.current = setTimeout(() => {
      deferredThreadsSyncTimerRef.current = null;
      loadThreadsRef.current(true);
    }, delayMs);
  }, []);
  useEffect(() => {
    return () => {
      if (deferredThreadsSyncTimerRef.current) {
        clearTimeout(deferredThreadsSyncTimerRef.current);
        deferredThreadsSyncTimerRef.current = null;
      }
    };
  }, []);

  const channelFilter =
    activeChat?.kind === 'channel' && (folder === 'otp' || folder === 'starred')
      ? folder
      : 'all';

  const loadChatMessages = useCallback(
    async (
      target: ActiveChatTarget | null,
      resetOffset = true,
      currentLen = 0,
      silent = false
    ) => {
      if (!target) {
        ++chatReqSeqRef.current;
        loadingOlderRef.current = false;
        chatNextOffsetRef.current = 0;
        setMessagesDesc([]);
        setMessagesChatIdentity('');
        setTotalChatMessages(0);
        setLoadedStreamKey('');
        setUnreadBanner(null);
        setLoadingChat(false);
        setLoadingOlder(false);
        setLoadOlderFailed(false);
        setChatOlderExhausted(false);
        return;
      }

      const targetIdentity = getChatIdentity(target);
      const reqStreamKey = buildTGStreamKey({
        target,
        viewMode,
        accountScopeId: roomAccountScopeId,
        folder:
          target.kind === 'channel'
            ? channelFilter
            : target.kind === 'otp_bot'
            ? (otpBotSubFilter as unknown as TGFolderFilter)
            : folder === 'spam'
            ? 'spam'
            : 'all',
        search: debouncedChatSearch,
      });

      if (!resetOffset) {
        if (loadingOlderRef.current || loadedStreamKeyRef.current !== reqStreamKey) {
          return;
        }
      }

      const seq = ++chatReqSeqRef.current;
      const pendingFocusConflict =
        pendingFocusBubbleRef.current?.chatKey === targetIdentity;
      const cached =
        resetOffset && !silent && !pendingFocusConflict
          ? streamCacheRef.current.get(reqStreamKey)
          : undefined;
      const effectiveSilent = silent || Boolean(cached);

      if (resetOffset) {
        loadingOlderRef.current = false;
        setLoadingOlder(false);
        setLoadOlderFailed(false);
        if (cached) {
          const cachedUnreadIds = cached.items
            .filter((m) => !m.is_read)
            .map((m) => m.id);
          let effectiveCachedItems = cached.items;
          if (cachedUnreadIds.length > 0) {
            setUnreadBanner({
              chatKey: targetIdentity,
              firstUnreadId: cachedUnreadIds[cachedUnreadIds.length - 1],
              count: cachedUnreadIds.length,
            });
            const readCount = cachedUnreadIds.length;
            if (target.kind === 'sender') {
              const sk = target.senderKey;
              const patchSenderUnread = (list: SenderThread[]) => {
                let changed = false;
                const next = list.map((item) => {
                  if (item.sender_key !== sk || item.unread_count <= 0) return item;
                  changed = true;
                  return {
                    ...item,
                    unread_count: Math.max(0, item.unread_count - readCount),
                  };
                });
                return changed ? next : list;
              };
              setSenders(patchSenderUnread);
              setPinnedSenders(patchSenderUnread);
            } else if (target.kind === 'otp_bot') {
              setOtpBot((prev) =>
                prev.unread_count > 0
                  ? { ...prev, unread_count: Math.max(0, prev.unread_count - readCount) }
                  : prev
              );
            }
            setCounts((prev) =>
              prev.unread > 0
                ? { ...prev, unread: Math.max(0, prev.unread - readCount) }
                : prev
            );
            effectiveCachedItems = cached.items.map((m) =>
              cachedUnreadIds.includes(m.id) ? { ...m, is_read: true } : m
            );
            streamCacheRef.current.set(reqStreamKey, {
              items: effectiveCachedItems,
              total: cached.total,
              fetchedAt: cached.fetchedAt ?? Date.now(),
            });
            api
              .messageAction('mark_read', cachedUnreadIds)
              .then(() => {
                scheduleDeferredThreadsSync(420);
              })
              .catch(() => null);
          }

          messagesChatIdentityRef.current = targetIdentity;
          messagesDescRef.current = effectiveCachedItems;
          loadedStreamKeyRef.current = reqStreamKey;
          setMessagesChatIdentity(targetIdentity);
          setTotalChatMessages(cached.total);
          setMessagesDesc((prev) =>
            areTGStreamMessageSnapshotsEqual(prev, effectiveCachedItems)
              ? prev
              : effectiveCachedItems
          );
          setLoadedStreamKey(reqStreamKey);
          chatNextOffsetRef.current = effectiveCachedItems.length;
          setChatOlderExhausted(effectiveCachedItems.length >= cached.total);
          setLoadingChat(false);

          // 12s 内的新鲜缓存且无 SSE 失效：直接复用，跳过冗余的二次网络请求与二次重渲染
          const cacheAgeMs =
            cached.fetchedAt !== undefined ? Date.now() - cached.fetchedAt : Infinity;
          if (cacheAgeMs >= 0 && cacheAgeMs < TG_STREAM_CACHE_FRESH_MS) {
            return;
          }
        } else if (!effectiveSilent) {
          setLoadingChat(true);
          setChatOlderExhausted(false);
          chatNextOffsetRef.current = 0;
        }
      } else {
        loadingOlderRef.current = true;
        setLoadingOlder(true);
        setLoadOlderFailed(false);
      }

      try {
        const isSameStreamSilent =
          resetOffset &&
          effectiveSilent &&
          (Boolean(cached) || loadedStreamKeyRef.current === reqStreamKey);
        const offset = resetOffset
          ? 0
          : Math.max(chatNextOffsetRef.current, currentLen);
        const silentBaseCount = messagesDescRef.current.length;
        const requestLimit = isSameStreamSilent
          ? computeSilentRefreshLimit(
              silentBaseCount,
              CHAT_PAGE_SIZE,
              MAX_CHAT_SILENT_REFRESH_LIMIT
            )
          : CHAT_PAGE_SIZE;

        const params: {
          sender_key?: string;
          account_id?: number;
          filter?: string;
          search?: string;
          limit: number;
          offset: number;
        } = {
          limit: requestLimit,
          offset,
          search: debouncedChatSearch,
        };

        if (target.kind === 'otp_bot') {
          params.filter =
            otpBotSubFilter === 'fresh'
              ? 'otp_fresh'
              : otpBotSubFilter === 'unconsumed'
              ? 'otp_unconsumed'
              : otpBotSubFilter === 'magic'
              ? 'otp_all'
              : 'otp';
          if (roomAccountScopeId > 0) params.account_id = roomAccountScopeId;
        } else if (target.kind === 'channel') {
          params.account_id = target.accountId;
          if (channelFilter === 'otp' || channelFilter === 'starred') {
            params.filter = channelFilter;
          }
        } else {
          params.sender_key = target.senderKey;
          if (folder === 'spam') params.filter = 'spam';
          if (roomAccountScopeId > 0) params.account_id = roomAccountScopeId;
        }

        const res = await api.listTGMessages(params);
        if (seq !== chatReqSeqRef.current) return;
        if (
          resetOffset &&
          shouldFallbackEmptyScopedRoom({
            activeChat: target,
            roomAccountScopeId,
            chatSearch: debouncedChatSearch,
            fetchedTotal: res.total,
          })
        ) {
          setRoomAccountScopeId(0);
          return;
        }
        setTotalChatMessages(res.total);

        const unreadIds = res.items.filter((m) => !m.is_read).map((m) => m.id);
        let normalizedItems = res.items;

        if (resetOffset) {
          if (unreadIds.length > 0) {
            if (!silent) {
              setUnreadBanner({
                chatKey: targetIdentity,
                firstUnreadId: unreadIds[unreadIds.length - 1],
                count: unreadIds.length,
              });
            }
            const readCount = unreadIds.length;
            if (target.kind === 'sender') {
              const sk = target.senderKey;
              const patchSenderUnread = (list: SenderThread[]) => {
                let changed = false;
                const next = list.map((item) => {
                  if (item.sender_key !== sk || item.unread_count <= 0) return item;
                  changed = true;
                  return {
                    ...item,
                    unread_count: Math.max(0, item.unread_count - readCount),
                  };
                });
                return changed ? next : list;
              };
              setSenders(patchSenderUnread);
              setPinnedSenders(patchSenderUnread);
            } else if (target.kind === 'otp_bot') {
              setOtpBot((prev) =>
                prev.unread_count > 0
                  ? { ...prev, unread_count: Math.max(0, prev.unread_count - readCount) }
                  : prev
              );
            }
            setCounts((prev) =>
              prev.unread > 0
                ? { ...prev, unread: Math.max(0, prev.unread - readCount) }
                : prev
            );
            normalizedItems = res.items.map((m) => (unreadIds.includes(m.id) ? { ...m, is_read: true } : m));
            api
              .messageAction('mark_read', unreadIds)
              .then(() => {
                // 错峰防抖同步线程列表，避开右侧 150ms 切换过渡动画窗口并在连点未读会话时自动合并请求
                scheduleDeferredThreadsSync(420);
              })
              .catch(() => null);
          } else if (!silent) {
            setUnreadBanner((prev) => (prev && prev.chatKey === targetIdentity ? prev : null));
          }
          const pendingFocus = pendingFocusBubbleRef.current;
          if (pendingFocus && pendingFocus.chatKey === targetIdentity) {
            if (!normalizedItems.some((m) => m.id === pendingFocus.bubble.id)) {
              normalizedItems = [pendingFocus.bubble, ...normalizedItems].sort((a, b) => {
                const diff =
                  (new Date(b.received_at).getTime() || 0) -
                  (new Date(a.received_at).getTime() || 0);
                return diff !== 0 ? diff : b.id - a.id;
              });
            }
            pendingFocusBubbleRef.current = null;
          }

          setMessagesChatIdentity(targetIdentity);
          if (isSameStreamSilent) {
            const deletingIds =
              pendingDeletesRef.current.size > 0
                ? new Set<number>(pendingDeletesRef.current.keys())
                : undefined;
            const mergedSnap = mergeSilentRefreshSnapshot({
              prev: messagesDescRef.current,
              freshHead: normalizedItems,
              total: res.total,
              pageSize: CHAT_PAGE_SIZE,
              requestedLimit: requestLimit,
              maxBackendLimit: MAX_CHAT_SILENT_REFRESH_LIMIT,
              getKey: (m) => m.id,
              excludeKeys: deletingIds,
            });
            chatNextOffsetRef.current = mergedSnap.nextOffset;
            setChatOlderExhausted(mergedSnap.exhausted);
            const keepPrevRef = areTGStreamMessageSnapshotsEqual(
              messagesDescRef.current,
              mergedSnap.items
            );
            const nextItems = keepPrevRef ? messagesDescRef.current : mergedSnap.items;
            if (!keepPrevRef) {
              setMessagesDesc(nextItems);
            }
            setLoadedStreamKey(reqStreamKey);
            streamCacheRef.current.set(reqStreamKey, {
              items: nextItems,
              total: res.total,
              fetchedAt: Date.now(),
            });
          } else {
            chatNextOffsetRef.current = normalizedItems.length;
            setChatOlderExhausted(
              res.items.length < requestLimit || normalizedItems.length >= res.total
            );
            setMessagesDesc(normalizedItems);
            setLoadedStreamKey(reqStreamKey);
            streamCacheRef.current.set(reqStreamKey, {
              items: normalizedItems,
              total: res.total,
            });
          }
        } else {
          const merged = mergeUniquePage({
            prev: messagesDescRef.current,
            incoming: normalizedItems,
            requestOffset: offset,
            total: res.total,
            pageSize: CHAT_PAGE_SIZE,
            getKey: (m) => m.id,
          });
          chatNextOffsetRef.current = merged.nextOffset;
          setChatOlderExhausted(merged.exhausted);
          setMessagesDesc(merged.items);
          streamCacheRef.current.set(reqStreamKey, {
            items: merged.items,
            total: res.total,
          });
        }
      } catch {
        if (seq === chatReqSeqRef.current) {
          if (!resetOffset) {
            setLoadOlderFailed(true);
          } else if (!effectiveSilent) {
            setMessagesChatIdentity(targetIdentity);
            setMessagesDesc([]);
            setTotalChatMessages(0);
            setLoadedStreamKey(reqStreamKey);
          }
        }
      } finally {
        if (seq === chatReqSeqRef.current) {
          if (resetOffset) {
            setLoadingChat(false);
          } else {
            loadingOlderRef.current = false;
            setLoadingOlder(false);
          }
        }
      }
    },
    [debouncedChatSearch, viewMode, roomAccountScopeId, channelFilter, otpBotSubFilter, folder, scheduleDeferredThreadsSync]
  );

  const consumedWarmTGRef = useRef(canHydrateInitialWarmTG);

  useEffect(() => {
    api.getPresets().then(setPresets).catch(() => null);
    loadOverview();
    // 空闲帧静默预热经典三栏首屏邮件快照，使后续切回 `/` 第 0ms 零空白呈现
    const warmClassicTimer = window.setTimeout(() => {
      if (!readWarmDefaultMessages()) {
        api.listMessages({ filter: 'all', limit: 50, offset: 0 }).catch(() => null);
      }
    }, 520);
    return () => window.clearTimeout(warmClassicTimer);
  }, [loadOverview]);

  useEffect(() => {
    const useSilent = consumedWarmTGRef.current;
    consumedWarmTGRef.current = false;
    loadThreads(useSilent);
  }, [loadThreads]);

  useEffect(() => {
    if (IS_LITE_EDITION) return;
    return subscribeActionsChanged(() => {
      setActionRefreshTick((v) => v + 1);
      void loadOverview();
    });
  }, [loadOverview]);

  const activeChatIdentity = useMemo(() => getChatIdentity(activeChat), [activeChat]);

  useEffect(() => {
    loadChatMessages(activeChat, true, 0);
  }, [activeChat, debouncedChatSearch, roomAccountScopeId, channelFilter, otpBotSubFilter, loadChatMessages]);

  const handlePrefetchChat = useCallback(
    (target: ActiveChatTarget) => {
      const alignedMode = resolveViewModeForSelectedChat(viewMode, target);
      const nextRoomScope =
        target.kind === 'channel' || alignedMode === 'channel'
          ? 0
          : accountScopeId;
      const nextChannelFilter =
        target.kind === 'channel' && (folder === 'otp' || folder === 'starred')
          ? folder
          : 'all';
      const reqStreamKey = buildTGStreamKey({
        target,
        viewMode: alignedMode,
        accountScopeId: nextRoomScope,
        folder:
          target.kind === 'channel'
            ? nextChannelFilter
            : target.kind === 'otp_bot'
            ? (otpBotSubFilter as unknown as TGFolderFilter)
            : folder === 'spam'
            ? 'spam'
            : 'all',
        search: '',
      });
      if (!reqStreamKey) return;
      if (
        loadedStreamKeyRef.current === reqStreamKey ||
        streamCacheRef.current.get(reqStreamKey) !== undefined ||
        prefetchInFlightRef.current.has(reqStreamKey) ||
        prefetchInFlightRef.current.size >= 3
      ) {
        return;
      }

      const params: {
        sender_key?: string;
        account_id?: number;
        filter?: string;
        search?: string;
        limit: number;
        offset: number;
      } = {
        limit: CHAT_PAGE_SIZE,
        offset: 0,
        search: '',
      };
      if (target.kind === 'otp_bot') {
        params.filter =
          otpBotSubFilter === 'fresh'
            ? 'otp_fresh'
            : otpBotSubFilter === 'unconsumed'
            ? 'otp_unconsumed'
            : otpBotSubFilter === 'magic'
            ? 'otp_all'
            : 'otp';
        if (nextRoomScope > 0) params.account_id = nextRoomScope;
      } else if (target.kind === 'channel') {
        params.account_id = target.accountId;
        if (nextChannelFilter === 'otp' || nextChannelFilter === 'starred') {
          params.filter = nextChannelFilter;
        }
      } else {
        params.sender_key = target.senderKey;
        if (folder === 'spam') params.filter = 'spam';
        if (nextRoomScope > 0) params.account_id = nextRoomScope;
      }

      // 纯只读预热：绝不调用 mark_read，不改动任何未读状态
      prefetchInFlightRef.current.add(reqStreamKey);
      api
        .listTGMessages(params)
        .then((res) => {
          if (
            target.kind === 'sender' &&
            nextRoomScope > 0 &&
            res.total === 0
          ) {
            return;
          }
          if (streamCacheRef.current.get(reqStreamKey) === undefined) {
            streamCacheRef.current.set(reqStreamKey, {
              items: res.items,
              total: res.total,
            });
          }
        })
        .catch(() => null)
        .finally(() => {
          prefetchInFlightRef.current.delete(reqStreamKey);
        });
    },
    [viewMode, accountScopeId, folder, otpBotSubFilter]
  );

  const handleSelectChat = useCallback(
    (target: TelegramActiveChatTarget) => {
      if (target.kind === 'action_bot') {
        if (IS_LITE_EDITION) return;
        setActionBotOpen(true);
        setFocusedMessageTarget(null);
        pendingFocusBubbleRef.current = null;
        setMobileInRoom(true);
        return;
      }
      setActionBotOpen(false);
      const prevIdentity = getChatIdentity(activeChatRef.current);
      const nextIdentity = getChatIdentity(target);
      const wasHiddenMobileRoom =
        typeof window !== 'undefined' && window.innerWidth < 768 && !mobileInRoomRef.current;

      setFocusedMessageTarget(null);
      pendingFocusBubbleRef.current = null;
      const alignedMode = resolveViewModeForSelectedChat(viewMode, target);
      if (alignedMode !== viewMode) {
        setViewModePersisted(alignedMode);
        setViewingArchived(false);
        if (alignedMode === 'channel' && folder !== 'all') {
          setFolder('all');
        }
      }
      const nextRoomScope =
        target.kind === 'channel' || alignedMode === 'channel'
          ? 0
          : accountScopeId;

      // 计算列表点击方向（向下切 +1 / 向上切 -1），供右侧视口与顶栏执行同方向丝滑微滑过渡
      let nextSwitchDir: ChatSwitchDirection = 0;
      if (prevIdentity && prevIdentity !== nextIdentity) {
        const orderedIds: string[] = [];
        if (alignedMode === 'channel') {
          orderedIds.push('otp_bot');
          for (const ch of channels) orderedIds.push(`channel:${ch.account_id}`);
        } else {
          orderedIds.push('otp_bot');
          const seenKeys = new Set<string>();
          for (const ps of pinnedSenders) {
            if (!seenKeys.has(ps.sender_key)) {
              seenKeys.add(ps.sender_key);
              orderedIds.push(`sender:${ps.sender_key}`);
            }
          }
          for (const s of sendersRef.current) {
            if (!seenKeys.has(s.sender_key)) {
              seenKeys.add(s.sender_key);
              orderedIds.push(`sender:${s.sender_key}`);
            }
          }
        }
        const prevIdx = orderedIds.indexOf(prevIdentity);
        const nextIdx = orderedIds.indexOf(nextIdentity);
        if (prevIdx >= 0 && nextIdx >= 0 && prevIdx !== nextIdx) {
          nextSwitchDir = nextIdx > prevIdx ? 1 : -1;
        }
      }
      setChatSwitchDirection(nextSwitchDir);

      // 左侧处于搜索态时，点进联系人/频道会话自动延续搜索词过滤并高亮命中邮件，
      // 必须先以 inheritedSearch 构造缓存键，避免误用无搜索缓存水合出全量未过滤消息与虚假命中计数。
      const inheritedSearch =
        target.kind === 'otp_bot' ? '' : debouncedSearchRef.current.trim();

      // 命中会话 LRU 缓存时在同一次事件批处理中原子提交 messagesChatIdentity / messagesDesc / loadedStreamKey：
      // 消除“帧 1 用旧 messagesChatIdentity 渲染缓存 -> 帧 2 setRenderScope 误杀新会话主卡片 Shadow DOM 闪空 1 帧”的竞态。
      const nextChannelFilter =
        target.kind === 'channel' && (folder === 'otp' || folder === 'starred')
          ? folder
          : 'all';
      const nextStreamKey = buildTGStreamKey({
        target,
        viewMode: alignedMode,
        accountScopeId: nextRoomScope,
        folder:
          target.kind === 'channel'
            ? nextChannelFilter
            : target.kind === 'otp_bot'
            ? (otpBotSubFilter as unknown as TGFolderFilter)
            : folder === 'spam'
            ? 'spam'
            : 'all',
        search: inheritedSearch,
      });
      const cachedHit =
        nextStreamKey && nextIdentity !== prevIdentity
          ? streamCacheRef.current.get(nextStreamKey)
          : undefined;
      if (cachedHit) {
        messagesChatIdentityRef.current = nextIdentity;
        messagesDescRef.current = cachedHit.items;
        loadedStreamKeyRef.current = nextStreamKey;
        setMessagesChatIdentity(nextIdentity);
        setTotalChatMessages(cachedHit.total);
        setMessagesDesc(cachedHit.items);
        setLoadedStreamKey(nextStreamKey);
        chatNextOffsetRef.current = cachedHit.items.length;
        setChatOlderExhausted(cachedHit.items.length >= cachedHit.total);
        setLoadingChat(false);
      }

      setRoomAccountScopeId(nextRoomScope);
      setChatSearchInput(inheritedSearch);
      setDebouncedChatSearch(inheritedSearch);
      setUnreadBanner(null);
      setActiveChat(target);
      if (prevIdentity && prevIdentity === nextIdentity) {
        setSnapBottomRequest({
          nonce: Date.now(),
          smooth: !wasHiddenMobileRoom,
        });
      }
      if (typeof window !== 'undefined' && window.innerWidth < 768 && window.history.state?.mhSubView !== 'tg_room') {
        window.history.pushState({ mhSubView: 'tg_room' }, '', window.location.href);
      }
      setMobileInRoom(true);
    },
    [viewMode, folder, accountScopeId, otpBotSubFilter, channels, pinnedSenders, setViewModePersisted, setDebouncedChatSearch]
  );

  // 首屏及当前会话上下相邻会话空闲只读预热：绝不标已读，让用户首次点击列表相邻会话同样 0ms 缓存命中零错拍切换
  useEffect(() => {
    if (debouncedChatSearch.trim() !== '') return;
    if (typeof window === 'undefined') return;
    const candidates: ActiveChatTarget[] = [];
    if (viewMode === 'channel') {
      const curIdx =
        activeChat?.kind === 'channel'
          ? channels.findIndex((c) => c.account_id === activeChat.accountId)
          : -1;
      const pickIndices = new Set<number>([0, 1, 2, 3]);
      if (curIdx >= 0) {
        for (const d of [-2, -1, 1, 2]) {
          if (curIdx + d >= 0 && curIdx + d < channels.length) {
            pickIndices.add(curIdx + d);
          }
        }
      }
      for (const idx of pickIndices) {
        const ch = channels[idx];
        if (ch) candidates.push({ kind: 'channel', accountId: ch.account_id });
      }
    } else {
      const visibleList: SenderThread[] = [];
      const seen = new Set<string>();
      for (const ps of pinnedSenders) {
        if (!seen.has(ps.sender_key)) {
          seen.add(ps.sender_key);
          visibleList.push(ps);
        }
      }
      for (const s of senders) {
        if (!seen.has(s.sender_key)) {
          seen.add(s.sender_key);
          visibleList.push(s);
        }
        if (visibleList.length >= 24) break;
      }
      const curIdx =
        activeChat?.kind === 'sender'
          ? visibleList.findIndex((s) => s.sender_key === activeChat.senderKey)
          : -1;
      const pickIndices: number[] = [];
      if (curIdx >= 0) {
        for (const d of [1, -1, 2, -2]) {
          const i = curIdx + d;
          if (i >= 0 && i < visibleList.length) pickIndices.push(i);
        }
      }
      for (let i = 0; i < Math.min(6, visibleList.length); i++) {
        if (!pickIndices.includes(i)) pickIndices.push(i);
      }
      for (const idx of pickIndices.slice(0, 6)) {
        const s = visibleList[idx];
        if (!s) continue;
        if (activeChat?.kind === 'sender' && activeChat.senderKey === s.sender_key) {
          continue;
        }
        candidates.push({
          kind: 'sender',
          senderKey: s.sender_key,
          senderName: s.sender_name,
          senderAddress: s.sender_address,
        });
      }
    }
    if (candidates.length === 0) return;

    let cancelled = false;
    let stepTimer: ReturnType<typeof setTimeout> | null = null;
    let cursor = 0;
    const pump = () => {
      if (cancelled || cursor >= candidates.length) return;
      handlePrefetchChat(candidates[cursor]);
      cursor += 1;
      if (cursor < candidates.length) {
        stepTimer = setTimeout(pump, 90);
      }
    };
    const startTimer = setTimeout(pump, 180);
    return () => {
      cancelled = true;
      clearTimeout(startTimer);
      if (stepTimer) clearTimeout(stepTimer);
    };
  }, [activeChat, viewMode, senders, pinnedSenders, channels, debouncedChatSearch, handlePrefetchChat]);

  const handleOpenComposeModal = useCallback(
    (
      toEmail = '',
      accId?: number,
      draftBody = '',
      draftSubject = '',
      draftFiles: File[] = [],
      options?: ComposeDraftOptions
    ) => {
      setComposeMode(options?.mode ?? 'compose');
      setComposeDefaultTo(toEmail);
      setComposeDefaultAccountId(
        accId ||
          (activeChat?.kind === 'channel'
            ? activeChat.accountId
            : accountScopeId || roomAccountScopeId || undefined)
      );
      setComposeInitialCc(options?.initialCc ?? '');
      setComposeInitialBody(draftBody);
      setComposeInitialSubject(draftSubject);
      setComposeFallbackSubject(options?.fallbackSubject ?? '');
      setComposeInitialFiles(draftFiles);
      setComposeReplyToMsgId(options?.replyToMsgId);
      setComposeForwardFromMsgId(options?.forwardFromMsgId);
      setComposeForwardedAttachmentsHint(options?.forwardedAttachmentsHint);
      setComposeInitialFeedbackVersion(options?.feedbackVersion ?? null);
      setComposeDefaultIdentityId(options?.defaultIdentityId);
      setComposeDefaultFromEmail(options?.defaultFromEmail);
      setComposeDefaultFromName(options?.defaultFromName);
      setComposeDefaultReplyTo(options?.defaultReplyTo);
      setComposeOpen(true);
    },
    [activeChat, accountScopeId, roomAccountScopeId]
  );

  const openComposeFromUndoSnapshot = useCallback((snap: ComposeUndoSnapshot) => {
    setComposeMode(snap.mode);
    setComposeDefaultTo(snap.to);
    setComposeDefaultAccountId(snap.accountId);
    setComposeInitialCc(snap.cc);
    setComposeInitialSubject(snap.subject);
    setComposeFallbackSubject('');
    setComposeInitialBody(snap.body);
    setComposeInitialFiles([]);
    setComposeReplyToMsgId(snap.replyToMsgId);
    setComposeForwardFromMsgId(snap.forwardFromMsgId);
    setComposeForwardedAttachmentsHint(snap.forwardedAttachmentsHint);
    setComposeInitialFeedbackVersion(null);
    setComposeDefaultIdentityId(snap.identityId > 0 ? snap.identityId : undefined);
    setComposeDefaultFromEmail(snap.fromEmail || undefined);
    setComposeDefaultFromName(snap.fromName || undefined);
    setComposeDefaultReplyTo(snap.replyTo || undefined);
    setComposeRestoredUndoSnapshot(snap);
    setComposeOpen(true);
  }, []);

  const handleOutboxQueued = useCallback(
    (queued: OutboxItemSummary, snapshot: ComposeUndoSnapshot) => {
      const deliverMs = new Date(queued.deliver_at).getTime();
      const isScheduled = Number.isFinite(deliverMs) && deliverMs - Date.now() > 15000;
      if (isScheduled) {
        const d = new Date(deliverMs);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        showOutboxToast(
          queued.id,
          tr(`已设于 ${hh}:${mm} 定时发出`, `Scheduled for ${hh}:${mm}`),
          snapshot,
          8000
        );
      } else {
        showOutboxToast(
          queued.id,
          tr('邮件正在发送（5 秒内可撤回）', 'Sending email (undo within 5s)'),
          snapshot,
          5500
        );
      }
    },
    [showOutboxToast, tr]
  );

  const handleOutboxUndo = useStableCallback(async () => {
    if (!outboxToast) return;
    const cur = outboxToast;
    dismissOutboxToastById(cur.id);
    try {
      await api.cancelOutbox(cur.id);
      if (cur.snapshot) {
        openComposeFromUndoSnapshot(cur.snapshot);
      } else {
        showQuickToast(tr('已撤回发送', 'Send canceled'));
      }
    } catch (err: unknown) {
      if (err instanceof ApiRequestError && err.status === 409) {
        showQuickToast(tr('邮件已投递，无法撤回', 'Email already sent; cannot undo'), 4200);
      } else {
        showQuickToast(
          err instanceof Error
            ? err.message
            : tr('撤回发送失败', 'Failed to cancel send'),
          4200
        );
      }
      streamCacheRef.current.clear();
      loadOverview();
      const curRuntime = runtimeRef.current;
      curRuntime.loadThreads(true);
      if (curRuntime.activeChat && !curRuntime.debouncedChatSearch) {
        curRuntime.loadChatMessages(curRuntime.activeChat, true, 0, true).catch(() => null);
      }
    }
  });

  const senderNavTargets = useMemo<TelegramActiveChatTarget[]>(() => {
    const toSenderTarget = (s: SenderThread): ActiveChatTarget => ({
      kind: 'sender',
      senderKey: s.sender_key,
      senderName: s.sender_name,
      senderAddress: s.sender_address,
    });

    const pinnedTargets: TelegramActiveChatTarget[] = [];
    const unpinnedTargets: TelegramActiveChatTarget[] = [];
    const unpinnedTimestamps: (string | undefined)[] = [];
    for (const s of senders) {
      const target = toSenderTarget(s);
      if (s.is_pinned) {
        pinnedTargets.push(target);
      } else {
        unpinnedTargets.push(target);
        unpinnedTimestamps.push(s.last_received_at);
      }
    }

    const showFeedbackBot =
      !IS_LITE_EDITION &&
      accounts.length > 0 &&
      !shouldHideFeedbackBotForOfficialSelf(accounts, accountScopeId);
    const actionTotalCount = IS_LITE_EDITION
      ? 0
      : (counts.tasks_open ?? 0) +
        Math.max(
          counts.upcoming_events ?? 0,
          counts.upcoming_meetings ?? 0
        ) +
        (counts.snoozed ?? 0);
    const showActionQuickBot =
      !IS_LITE_EDITION &&
      shouldShowActionBotInPinnedStrip({
        viewingArchived,
        activeFolderId,
        folder,
        actionTotalCount,
        accountsCount: accounts.length,
      });
    const canShowRail = shouldShowPinnedStripRail({
      viewingArchived,
      searchQuery: searchInput,
      activeFolderId,
      accountsCount: accounts.length,
      otpTotalCount: otpBot.total_count,
      showActionBot: showActionQuickBot,
      showFeedbackBot,
      viewMode,
      pinnedSendersCount: pinnedSenders.length,
    });
    const manualStripShowingOTPBot =
      canShowRail &&
      !pinnedStripCollapsed &&
      shouldShowOTPBotInPinnedStrip({
        viewingArchived,
        activeFolderId,
        folder,
        otpUnreadCount: otpBot.unread_count,
      });
    const manualStripShowingActionBot =
      !IS_LITE_EDITION &&
      canShowRail &&
      !pinnedStripCollapsed &&
      showActionQuickBot;
    const actionPlacement = IS_LITE_EDITION
      ? { showInPinnedDock: false, showInMainList: false, insertBeforeIndex: -1 }
      : resolveActionBotListPlacement({
          viewMode,
          viewingArchived,
          activeFolderId,
          folder,
          groupSortMode,
          searchQuery: searchInput,
          manualStripShowingActionBot,
          desktopCollapsed: sidebarCollapsed,
          accountsCount: accounts.length,
          actionBotPinned,
          actionTotalCount,
        });
    const actionTarget: TelegramActiveChatTarget = { kind: 'action_bot' };
    const placement = resolveOTPBotListPlacement({
      viewMode,
      viewingArchived,
      activeFolderId,
      folder,
      groupSortMode,
      searchQuery: searchInput,
      manualStripShowingOTPBot,
      desktopCollapsed: sidebarCollapsed,
      accountsCount: accounts.length,
      otpBotPinned,
      otpTotalCount: otpBot.total_count,
      otpUnreadCount: otpBot.unread_count,
      otpLastReceivedAt: otpBot.last_received_at,
      otpLastCode: otpBot.last_otp_code,
      otpLastSenderName: otpBot.last_sender_name,
      otpLastSubject: otpBot.last_subject,
      unpinnedTimestamps,
      leadingPinnedCount: pinnedTargets.length,
    });

    if (groupSortMode === 'scene') {
      const buckets = new Map<TGSceneKey, SenderThread[]>();
      for (const sc of TG_SCENE_ORDER) {
        buckets.set(sc, []);
      }
      for (const s of senders) {
        buckets.get(resolveThreadScene(s))?.push(s);
      }
      const out: TelegramActiveChatTarget[] = [];
      if (actionPlacement.showInMainList) out.push(actionTarget);
      for (const sc of TG_SCENE_ORDER) {
        const items = buckets.get(sc) || [];
        const includeOtpBot = sc === 'security' && placement.showInMainList;
        const otpInsertIdx = includeOtpBot
          ? findOTPBotTimeInsertIndex(
              items.map((x) => x.last_received_at),
              otpBot.last_received_at,
              otpBotPinned
            )
          : -1;
        for (let i = 0; i < items.length; i++) {
          if (includeOtpBot && i === otpInsertIdx) {
            out.push({ kind: 'otp_bot' });
          }
          out.push(toSenderTarget(items[i]));
        }
        if (includeOtpBot && otpInsertIdx >= items.length) {
          out.push({ kind: 'otp_bot' });
        }
      }
      return out;
    }

    if (groupSortMode === 'unread_first') {
      type Tier = 'unread' | 'starred' | 'read';
      const grouped: Record<
        Tier,
        Array<{ target: ActiveChatTarget; lastReceivedAt?: string }>
      > = {
        unread: [],
        starred: [],
        read: [],
      };
      for (const s of senders) {
        const tier: Tier =
          s.unread_count > 0 ? 'unread' : s.starred_count > 0 ? 'starred' : 'read';
        grouped[tier].push({
          target: toSenderTarget(s),
          lastReceivedAt: s.last_received_at,
        });
      }
      if (placement.showInMainList) {
        const otpTier: Tier = otpBot.unread_count > 0 ? 'unread' : 'read';
        const targetList = grouped[otpTier];
        const idx = findOTPBotTimeInsertIndex(
          targetList.map((e) => e.lastReceivedAt),
          otpBot.last_received_at,
          otpBotPinned
        );
        targetList.splice(idx, 0, { target: { kind: 'otp_bot' } });
      }
      const mergedTargets: TelegramActiveChatTarget[] = [
        ...grouped.unread.map((e) => e.target),
        ...grouped.starred.map((e) => e.target),
        ...grouped.read.map((e) => e.target),
      ];
      return actionPlacement.showInMainList
        ? [actionTarget, ...mergedTargets]
        : mergedTargets;
    }

    if (groupSortMode === 'volume') {
      const volumeTargets: TelegramActiveChatTarget[] = senders.map(toSenderTarget);
      if (actionPlacement.showInMainList) {
        volumeTargets.unshift(actionTarget);
      }
      if (!placement.showInMainList) {
        return volumeTargets;
      }
      const otpInsertIdx = otpBotPinned
        ? 0
        : (() => {
            const idx = senders.findIndex(
              (s) => (s.total_count || 0) <= (otpBot.total_count || 0)
            );
            return idx === -1 ? senders.length : idx;
          })();
      volumeTargets.splice(
        Math.max(0, Math.min(volumeTargets.length, otpInsertIdx)),
        0,
        { kind: 'otp_bot' }
      );
      return volumeTargets;
    }

    if (placement.showInPinnedDock || actionPlacement.showInPinnedDock) {
      const dockTargets: TelegramActiveChatTarget[] = [];
      if (placement.showInPinnedDock) dockTargets.push({ kind: 'otp_bot' });
      if (actionPlacement.showInPinnedDock) dockTargets.push(actionTarget);

      const mainTargets: TelegramActiveChatTarget[] = [...unpinnedTargets];
      if (placement.showInMainList) {
        const otpIdx =
          placement.insertBeforeIndex < 0
            ? mainTargets.length
            : Math.max(0, Math.min(mainTargets.length, placement.insertBeforeIndex));
        mainTargets.splice(otpIdx, 0, { kind: 'otp_bot' });
      }
      if (actionPlacement.showInMainList) {
        mainTargets.unshift(actionTarget);
      }
      return [...dockTargets, ...pinnedTargets, ...mainTargets];
    }
    const baseTargets: TelegramActiveChatTarget[] = [
      ...pinnedTargets,
      ...unpinnedTargets,
    ];
    const hasPinnedDock =
      viewMode === 'sender' &&
      !viewingArchived &&
      searchInput.trim().length === 0 &&
      !(loadingThreads && senders.length === 0) &&
      pinnedTargets.length + (placement.showInPinnedDock ? 1 : 0) > 0;
    const actionMainIdx = actionPlacement.showInMainList
      ? hasPinnedDock
        ? pinnedTargets.length
        : 0
      : -1;
    if (!placement.showInMainList) {
      if (actionMainIdx >= 0) {
        baseTargets.splice(
          Math.max(0, Math.min(baseTargets.length, actionMainIdx)),
          0,
          actionTarget
        );
      }
      return baseTargets;
    }
    const rawOtpIdx =
      placement.insertBeforeIndex < 0
        ? baseTargets.length
        : searchInput.trim().length > 0
        ? placement.insertBeforeIndex
        : pinnedTargets.length + placement.insertBeforeIndex;
    const clampedActionIdx =
      actionMainIdx >= 0
        ? Math.max(0, Math.min(baseTargets.length, actionMainIdx))
        : -1;
    let clampedOtpIdx = Math.max(0, Math.min(baseTargets.length, rawOtpIdx));
    if (clampedActionIdx >= 0 && clampedActionIdx <= clampedOtpIdx) {
      clampedOtpIdx = Math.min(baseTargets.length, clampedOtpIdx + 1);
    }
    baseTargets.splice(clampedOtpIdx, 0, { kind: 'otp_bot' });
    if (clampedActionIdx >= 0) {
      baseTargets.splice(clampedActionIdx, 0, actionTarget);
    }
    return baseTargets;
  }, [
    senders,
    accounts,
    accountScopeId,
    viewingArchived,
    searchInput,
    activeFolderId,
    otpBot.total_count,
    otpBot.unread_count,
    otpBot.last_received_at,
    otpBot.last_otp_code,
    otpBot.last_sender_name,
    otpBot.last_subject,
    viewMode,
    pinnedSenders.length,
    pinnedStripCollapsed,
    folder,
    groupSortMode,
    sidebarCollapsed,
    otpBotPinned,
    actionBotPinned,
    counts.tasks_open,
    counts.upcoming_events,
    counts.upcoming_meetings,
    counts.snoozed,
    loadingThreads,
  ]);

  const handleCopyOTPForShortcut = useStableCallback(async () => {
    const roomPicked = pickBestOTPMessageForShortcut(
      htmlModalMessage,
      null,
      messagesDescRef.current
    );
    let code = roomPicked?.otp_code?.trim() || otpBot.last_otp_code?.trim() || '';
    if (!code) {
      try {
        const scoped = await api.listMessages({
          account_id: accountScopeId > 0 ? accountScopeId : undefined,
          filter: 'otp',
          limit: 1,
        });
        code = scoped.items?.[0]?.otp_code?.trim() || '';
        if (!code && accountScopeId > 0) {
          const globalRes = await api.listMessages({
            filter: 'otp',
            limit: 1,
          });
          code = globalRes.items?.[0]?.otp_code?.trim() || '';
        }
      } catch {
        // ignore
      }
    }
    if (!code) {
      showQuickToast(
        tr('当前没有可复制的验证码', 'No verification code available'),
        2200
      );
      return;
    }
    const copied = await copyText(code);
    showQuickToast(
      copied
        ? tr(`已一键复制验证码 ${code}`, `Copied OTP ${code}`)
        : tr('复制验证码失败', 'Failed to copy verification code'),
      2200
    );
  });

  const handleOpenShareLinksModal = useCallback(
    (acc?: Account | null) => {
      const preferredId =
        acc?.id ??
        (accountScopeId > 0
          ? accounts.find((a) => a.id === accountScopeId)?.id ?? null
          : null);
      setShareLinksAccountId(preferredId);
      setShareLinksOpen(true);
    },
    [accountScopeId, accounts]
  );

  const handleApplySavedSearch = useStableCallback((item: SavedSearch) => {
    if (viewMode !== 'sender') {
      setViewModePersisted('sender');
    }
    setViewingArchived(false);
    const allowedFolders: ReadonlyArray<TGFolderFilter> = [
      'all',
      'unread',
      'otp',
      'starred',
      'spam',
    ];
    const nextFolder: TGFolderFilter = allowedFolders.includes(
      item.filter as TGFolderFilter
    )
      ? (item.filter as TGFolderFilter)
      : 'all';
    setFolder(nextFolder);
    if (item.account_id > 0 && accounts.some((a) => a.id === item.account_id)) {
      setAccountScopeId(item.account_id);
    } else if (item.account_id === 0) {
      setAccountScopeId(0);
    }
    setSearchInput(item.query);
    setMobileInRoom(false);
  });

  const handleSaveSearchInTG = useStableCallback(async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) {
      showQuickToast(tr('请先输入搜索关键词', 'Enter a search query first'));
      return;
    }
    try {
      const filterForSave: MailFilter =
        folder === 'unread' ||
        folder === 'otp' ||
        folder === 'starred' ||
        folder === 'spam'
          ? folder
          : 'all';
      await api.createSavedSearch({
        name: trimmed.slice(0, 64),
        query: trimmed,
        account_id: viewMode === 'sender' ? accountScopeId : 0,
        filter: filterForSave,
      });
      const refreshed = await api.listSavedSearches().catch(() => null);
      if (refreshed) {
        setSavedSearches(Array.isArray(refreshed) ? refreshed : []);
      }
      showQuickToast(tr('已保存搜索条件', 'Search saved'));
      setPaletteOpen(false);
    } catch (err) {
      showQuickToast(
        err instanceof Error
          ? err.message
          : tr('保存搜索条件失败', 'Failed to save search')
      );
    }
  });

  const handleDeleteSavedSearchInTG = useStableCallback(
    async (item: SavedSearch) => {
      try {
        await api.deleteSavedSearch(item.id);
        setSavedSearches((prev) => prev.filter((s) => s.id !== item.id));
        showQuickToast(
          tr(`已删除搜索「${item.name}」`, `Deleted search "${item.name}"`)
        );
      } catch (err) {
        showQuickToast(
          err instanceof Error
            ? err.message
            : tr('删除已保存搜索失败', 'Failed to delete saved search')
        );
      }
    }
  );

  const { handleOpenHTMLModal, handleCloseHTMLModal, handleBackMobileRoom } = useTelegramShortcuts({
    viewMode, senders, senderNavTargets: senderNavTargets as unknown as ActiveChatTarget[], channels, activeChat, paletteOpen, triageOpen,
    htmlModalMessage, composeOpen, accountModalOpen, settingsOpen,
    folderModalOpen, shortcutsOpen, shareLinksOpen,
    chatSearchInput, inspectorOpen, sidebarCollapsed,
    setPaletteOpen, setTriageOpen, setShortcutsOpen, setShareLinksOpen, setHtmlModalMessage, setComposeOpen,
    setChatSearchInput, setInspectorOpen, setSidebarCollapsed, setActiveChat,
    setMobileInRoom, onSelectChat: handleSelectChat,
    onOpenCompose: !IS_LITE_EDITION ? () => handleOpenComposeModal('', undefined) : undefined,
    onCopyOTPShortcut: handleCopyOTPForShortcut,
  });

  const runtimeRef = useRef({ activeChat, roomAccountScopeId, debouncedChatSearch, loadThreads, loadChatMessages, accounts, accountScopeId, activeFolderId });
  runtimeRef.current = { activeChat, roomAccountScopeId, debouncedChatSearch, loadThreads, loadChatMessages, accounts, accountScopeId, activeFolderId };

  useMailboxSSE({
    onConnectionChange: setSseConnected,
    onReconnect: () => {
      clearWarmWorkbenchCache();
      streamCacheRef.current.clear();
      const cur = runtimeRef.current;
      cur.loadThreads(true);
      if (cur.activeChat && !cur.debouncedChatSearch) {
        cur.loadChatMessages(cur.activeChat, true, 0, true).catch(() => null);
      }
    },
    onOverviewCounts: setCounts,
    onAccountUpdated: (updated) => {
      setAccounts((prev) => upsertAccountInList(prev, updated));
      setChannels((prev) =>
        prev.map((ch) =>
          ch.account_id === updated.id
            ? { ...ch, status: updated.status, last_error: updated.last_error, enabled: updated.enabled, unread_count: updated.unread_count, total_count: updated.total_count }
            : ch
        )
      );
    },
    onAccountDeleted: (delId) => {
      setAccounts((prev) => prev.filter((a) => a.id !== delId));
      setChannels((prev) => prev.filter((c) => c.account_id !== delId));
      setAccountScopeId((prev) => (prev === delId ? 0 : prev));
      setRoomAccountScopeId((prev) => (prev === delId ? 0 : prev));
      setActiveChat((prev) => (prev?.kind === 'channel' && prev.accountId === delId ? null : prev));
    },
    onAccountsReordered: (orderedIds) => setAccounts((prev) => applyAccountOrder(prev, orderedIds)),
    onHistorySyncProgress: (payload) => {
      const cur = runtimeRef.current;
      const accId = Number(payload.account_id || 0);
      if (payload.done) {
        if (historyRefreshTimerRef.current) {
          clearTimeout(historyRefreshTimerRef.current);
          historyRefreshTimerRef.current = null;
        }
        streamCacheRef.current.clear();
        cur.loadThreads(true);
        const inRoom =
          cur.activeChat &&
          !cur.debouncedChatSearch &&
          (cur.activeChat.kind === 'channel' ? cur.activeChat.accountId === accId : cur.roomAccountScopeId === 0 || cur.roomAccountScopeId === accId);
        if (inRoom) cur.loadChatMessages(cur.activeChat, true, 0, true).catch(() => null);
      } else if (!historyRefreshTimerRef.current) {
        historyRefreshTimerRef.current = setTimeout(() => {
          historyRefreshTimerRef.current = null;
          runtimeRef.current.loadThreads(true);
        }, 2500);
      }
    },
    onOutboxUpdated: (payload) => {
      if (payload.status === 'sent') {
        dismissOutboxToastById(payload.id);
        streamCacheRef.current.clear();
        loadOverview();
        const cur = runtimeRef.current;
        cur.loadThreads(true);
        if (cur.activeChat && !cur.debouncedChatSearch) {
          cur.loadChatMessages(cur.activeChat, true, 0, true).catch(() => null);
        }
        showQuickToast(tr('邮件已发送', 'Email sent'), 3200);
      } else if (payload.status === 'failed') {
        dismissOutboxToastById(payload.id);
        const reason = payload.error || payload.last_error || '';
        showQuickToast(
          reason
            ? tr(`邮件发送失败：${reason}`, `Failed to send email: ${reason}`)
            : tr('邮件发送失败', 'Failed to send email'),
          5000
        );
        streamCacheRef.current.clear();
        loadOverview();
        runtimeRef.current.loadThreads(true);
      } else if (payload.status === 'canceled') {
        dismissOutboxToastById(payload.id);
      }
    },
    onNewMessage: (incoming) => {
      if (IS_LITE_EDITION) notifyOTPRadarIncomingMessage(incoming);
      const cur = runtimeRef.current;
      const excludedFromUnified =
        incoming.exclude_from_unified === true ||
        cur.accounts.some(
          (a) => a.id === incoming.account_id && a.exclude_from_unified === true
        );
      const explicitChannelAccount =
        cur.activeChat?.kind === 'channel' &&
        cur.activeChat.accountId === incoming.account_id;
      const inGlobalUnified =
        cur.accountScopeId <= 0 && cur.activeFolderId <= 0;
      if (inGlobalUnified && excludedFromUnified && !explicitChannelAccount) {
        // 全局统一视图排除保护：跳过瞬时插入与统一列表重刷
        return;
      }
      const incomingConvKey = computeConversationKey(
        incoming.direction,
        incoming.from_address,
        incoming.from_name,
        incoming.to_address
      );
      streamCacheRef.current.invalidateMatching((key) =>
        shouldInvalidateStreamKeyForIncomingMessage({
          streamKey: key,
          senderKey: incomingConvKey,
          accountId: incoming.account_id,
          hasOtpCode: Boolean(incoming.otp_code),
        })
      );
      cur.loadThreads(true);
      const target = cur.activeChat;
      if (!target || cur.debouncedChatSearch) return;

      if (!doesMessageMatchActiveRoom(target, cur.roomAccountScopeId, incoming, incomingConvKey)) return;

      const targetIdentityAtFetch = getChatIdentity(target);
      const scopeAtFetch = cur.roomAccountScopeId;
      api
        .getMessage(incoming.id, incoming.direction !== 'outbound')
        .then((detail) => {
          const latest = runtimeRef.current;
          if (
            getChatIdentity(latest.activeChat) !== targetIdentityAtFetch ||
            messagesChatIdentityRef.current !== targetIdentityAtFetch ||
            latest.roomAccountScopeId !== scopeAtFetch ||
            latest.debouncedChatSearch ||
            !isLiveStreamSyncedRef.current
          ) {
            return;
          }
          const bubble: ChatBubbleMessage = {
            ...detail,
            sender_key: incomingConvKey,
            text_truncated: false,
            has_html: Boolean(detail.html_body?.trim()),
            attachments: (detail.attachments || []).filter((a) => !a.is_inline),
          };
          if (!messagesDescRef.current.some((m) => m.id === bubble.id)) {
            chatNextOffsetRef.current += 1;
            setTotalChatMessages((t) => t + 1);
            setMessagesDesc((prev) => {
              if (prev.some((m) => m.id === bubble.id)) return prev;
              return [bubble, ...prev].sort((a, b) => {
                const diff = (new Date(b.received_at).getTime() || 0) - (new Date(a.received_at).getTime() || 0);
                return diff !== 0 ? diff : b.id - a.id;
              });
            });
          }
          latest.loadThreads(true);
        })
        .catch(() => null);
    },
    onFocusMessage: ({ message_id }) => {
      focusMessageByIdRef.current(message_id);
    },
  });

  const focusMessageById = useCallback(
    async (target: number | 'latest') => {
      setSettingsOpen(false);
      setPaletteOpen(false);
      setTriageOpen(false);
      setFolderModalOpen(false);
      setAccountModalOpen(false);
      setShortcutsOpen(false);
      setShareLinksOpen(false);
      setHtmlModalMessage(null);

      let msgId = typeof target === 'number' ? target : 0;
      if (target === 'latest') {
        try {
          const latestRes = await api.listMessages({ limit: 1, offset: 0 });
          msgId = latestRes.items[0]?.id || 0;
        } catch {
          msgId = 0;
        }
      }
      if (msgId <= 0) {
        clearFocusMessageFromLocation();
        return;
      }

      const fSeq = ++focusReqSeqRef.current;
      try {
        const detail = await api.getMessage(msgId, false);
        if (fSeq !== focusReqSeqRef.current) return;

        if (!detail.is_read && detail.direction !== 'outbound') {
          detail.is_read = true;
          api.messageAction('mark_read', [detail.id]).catch(() => null);
        }

        const convKey = computeConversationKey(
          detail.direction,
          detail.from_address,
          detail.from_name,
          detail.to_address
        );
        const bubble: ChatBubbleMessage = {
          ...detail,
          sender_key: convKey,
          text_truncated: false,
          has_html: Boolean(detail.html_body?.trim()),
          attachments: (detail.attachments || []).filter((a) => !a.is_inline),
        };

        setChatSearchInput('');
        setDebouncedChatSearch('');
        if (accountScopeId !== 0 && accountScopeId !== detail.account_id) {
          setAccountScopeId(0);
        }
        if (roomAccountScopeId !== 0 && roomAccountScopeId !== detail.account_id) {
          setRoomAccountScopeId(0);
        }
        if (folder !== 'all') setFolder('all');
        if (activeFolderId !== 0) setActiveFolderId(0);

        const peerName =
          detail.direction === 'outbound'
            ? detail.to_address
            : detail.from_name || detail.from_address;
        const peerAddr =
          detail.direction === 'outbound' ? detail.to_address : detail.from_address;

        const nextChat: ActiveChatTarget =
          viewMode === 'channel'
            ? { kind: 'channel', accountId: detail.account_id }
            : {
                kind: 'sender',
                senderKey: convKey,
                senderName: peerName,
                senderAddress: peerAddr,
              };

        const nextChatKey = getChatIdentity(nextChat);
        pendingFocusBubbleRef.current = { chatKey: nextChatKey, bubble };

        if (
          getChatIdentity(activeChatRef.current) === nextChatKey &&
          messagesChatIdentityRef.current === nextChatKey
        ) {
          setMessagesDesc((prev) => {
            if (prev.some((m) => m.id === bubble.id)) {
              return prev.map((m) => (m.id === bubble.id ? { ...m, is_read: bubble.is_read } : m));
            }
            return [bubble, ...prev].sort((a, b) => {
              const diff =
                (new Date(b.received_at).getTime() || 0) -
                (new Date(a.received_at).getTime() || 0);
              return diff !== 0 ? diff : b.id - a.id;
            });
          });
        } else {
          setUnreadBanner(null);
        }

        setActiveChat(nextChat);
        setMobileInRoom(true);
        setFocusedMessageTarget({ id: detail.id, nonce: Date.now() + fSeq });
        clearFocusMessageFromLocation();
        loadOverview();
        loadThreads(true);
      } catch {
        clearFocusMessageFromLocation();
      }
    },
    [
      accountScopeId,
      roomAccountScopeId,
      activeFolderId,
      folder,
      loadOverview,
      loadThreads,
      setDebouncedChatSearch,
      viewMode,
    ]
  );

  const focusMessageByIdRef = useRef(focusMessageById);
  focusMessageByIdRef.current = focusMessageById;

  useEffect(() => {
    if (initialFocusTarget !== null) {
      focusMessageByIdRef.current(initialFocusTarget);
    }
    const onPopState = () => {
      const popTarget = peekFocusMessageFromLocation();
      if (popTarget !== null) {
        focusMessageByIdRef.current(popTarget);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useWakeAutoSync(() => {
    loadOverview();
    loadThreads(true);
    const cur = runtimeRef.current;
    if (cur.activeChat && !cur.debouncedChatSearch) {
      cur.loadChatMessages(cur.activeChat, true, 0, true).catch(() => null);
    }
  });

  const currentSenderThread = useMemo(() => {
    if (activeChat?.kind !== 'sender') return null;
    const live =
      senders.find((s) => s.sender_key === activeChat.senderKey) ||
      pinnedSenders.find((s) => s.sender_key === activeChat.senderKey) ||
      null;
    const known =
      allKnownSenders.find((s) => s.sender_key === activeChat.senderKey) || null;
    if (!live) return known;
    if (!known) return live;
    const hasAuthoritativeLiveIds = Boolean(live.account_ids && live.account_ids.length > 0);
    const nextAccountIds = hasAuthoritativeLiveIds
      ? collectThreadAccountIds(live.account_ids)
      : collectThreadAccountIds(known.account_ids);
    const nextAccountCount = hasAuthoritativeLiveIds
      ? Math.max(live.account_count || 0, nextAccountIds.length)
      : Math.max(live.account_count || 0, known.account_count || 0, nextAccountIds.length);
    return {
      ...live,
      account_ids: nextAccountIds.length > 0 ? nextAccountIds : live.account_ids,
      account_count: nextAccountCount > 0 ? nextAccountCount : live.account_count,
    };
  }, [activeChat, senders, pinnedSenders, allKnownSenders]);
  const currentSenderThreadRef = useRef<SenderThread | null>(currentSenderThread);
  currentSenderThreadRef.current = currentSenderThread;

  const activeCustomFolder = useMemo(
    () =>
      activeFolderId > 0
        ? customFolders.find((f) => f.id === activeFolderId) || null
        : null,
    [activeFolderId, customFolders]
  );

  const handleChangeSidebarAccountScope = useCallback(
    (nextAccountId: number) => {
      setAccountScopeId(nextAccountId);
      const curChat = activeChatRef.current;
      const nextRoomScope = resolveRoomAccountScopeOnSidebarChange({
        nextSidebarAccountScopeId: nextAccountId,
        currentRoomAccountScopeId: roomAccountScopeId,
        activeChat: curChat,
        loadedChatIdentity: messagesChatIdentityRef.current,
        activeChatIdentity: getChatIdentity(curChat),
        loadedMessagesAccountIds: messagesDescRef.current.map((m) => m.account_id),
        loadedMessagesCount: messagesDescRef.current.length,
        totalChatMessages,
        chatSearch: debouncedChatSearch,
        isLiveStreamSynced: isLiveStreamSyncedRef.current,
        threadAccountIds: currentSenderThreadRef.current?.account_ids,
      });
      if (nextRoomScope !== roomAccountScopeId) {
        setRoomAccountScopeId(nextRoomScope);
      }
    },
    [roomAccountScopeId, totalChatMessages, debouncedChatSearch]
  );

  const handleChangeAccountScopeFromRoom = useCallback(
    (nextAccountId: number) => {
      if (nextAccountId > 0 && viewMode !== 'sender') {
        setViewModePersisted('sender');
        setViewingArchived(false);
      }
      const next = resolveRoomAndSidebarScopeChange({
        nextAccountId,
        currentSidebarAccountScopeId: accountScopeId,
        currentRoomAccountScopeId: roomAccountScopeId,
      });
      if (next.nextSidebarAccountScopeId !== accountScopeId) {
        setAccountScopeId(next.nextSidebarAccountScopeId);
      }
      if (next.nextRoomAccountScopeId !== roomAccountScopeId) {
        setRoomAccountScopeId(next.nextRoomAccountScopeId);
      }
    },
    [viewMode, accountScopeId, roomAccountScopeId, setViewModePersisted]
  );

  const handleUpdateSenderAlias = useCallback(
    async (senderKey: string, customName: string) => {
      const res = await api.updateTGAlias(senderKey, customName);
      const savedAlias = (res.custom_name || '').trim();
      const serverSenderName = (res.sender_name || '').trim();
      const fallbackInboundName =
        !savedAlias && !serverSenderName
          ? messagesDescRef.current
              .find(
                (m) =>
                  m.sender_key === senderKey &&
                  m.direction !== 'outbound' &&
                  Boolean(m.from_name?.trim())
              )
              ?.from_name?.trim() || ''
          : '';
      const resolvedBaseName = savedAlias || serverSenderName || fallbackInboundName;
      const patchList = (list: SenderThread[]) =>
        list.map((s) =>
          s.sender_key === senderKey
            ? {
                ...s,
                custom_name: savedAlias || undefined,
                sender_name: resolvedBaseName || s.sender_address || s.sender_key,
              }
            : s
        );
      setSenders(patchList);
      setPinnedSenders(patchList);
      setAllKnownSenders(patchList);
      setActiveChat((prev) =>
        prev?.kind === 'sender' && prev.senderKey === senderKey
          ? {
              ...prev,
              senderName: resolvedBaseName || prev.senderAddress || prev.senderKey,
            }
          : prev
      );
      await loadThreads(true);
    },
    [loadThreads]
  );

  const handleRequestEditSenderAlias = useCallback(
    (thread: SenderThread) => {
      handleSelectChat({
        kind: 'sender',
        senderKey: thread.sender_key,
        senderName: thread.sender_name,
        senderAddress: thread.sender_address,
      });
      setInspectorOpen(true);
      setFocusAliasNonce((n) => n + 1);
    },
    [handleSelectChat, setInspectorOpen]
  );

  const handlePrefAction = useStableCallback(async (senderKey: string, action: TGPrefAction) => {
    await api.updateTGPref(senderKey, action);
    if (action === 'archive') {
      if (activeChat?.kind === 'sender' && activeChat.senderKey === senderKey && !viewingArchived) {
        setActiveChat(null);
        setMobileInRoom(false);
      }
      showUndoToast({
        message: tr('已将该会话折叠至归档夹', 'Conversation archived'),
        markedReadOTPIDs: [],
        archivedSenderKeys: [senderKey],
      });
    }
    const removedFromCurrentView =
      (!debouncedSearch && !viewingArchived && action === 'archive') ||
      (!debouncedSearch && viewingArchived && (action === 'unarchive' || action === 'pin'));
    loadThreads(
      true,
      undefined,
      true,
      removedFromCurrentView ? new Set([senderKey]) : undefined
    );
  });

  const handleOpenCreateFolder = useCallback((senderKey = '') => {
    setEditingFolder(null);
    setInitialFolderSenderKey(senderKey);
    setFolderModalOpen(true);
  }, []);

  const loadCustomFolders = useCallback(async () => {
    try {
      const res = await api.listTGFolders();
      if (Array.isArray(res?.folders)) setCustomFolders(res.folders);
    } catch {
      // ignore
    }
  }, []);

  const handleOpenEditFolder = useCallback((target: TGCustomFolder) => {
    setEditingFolder(target);
    setInitialFolderSenderKey('');
    setFolderModalOpen(true);
  }, []);

  const handleSaveCustomFolder = async (input: TGCustomFolderInput, editingId?: number) => {
    if (editingId && editingId > 0) {
      await api.updateTGFolder(editingId, input);
      await loadThreads(true, activeFolderId);
    } else {
      const created = await api.createTGFolder(input);
      setViewMode('sender');
      setActiveFolderId(created.id);
      await loadThreads(true, created.id);
    }
  };

  const handleDeleteCustomFolder = async (folderId: number) => {
    await api.deleteTGFolder(folderId);
    const nextFolder = activeFolderId === folderId ? 0 : activeFolderId;
    if (activeFolderId === folderId) setActiveFolderId(0);
    await loadThreads(true, nextFolder);
  };

  const handleToggleFolderMembership = useStableCallback(async (folderId: number, senderKey: string) => {
    await api.updateTGFolderMembership(folderId, senderKey, 'toggle');
    await loadThreads(true);
  });

  const handleReorderCustomFolders = useCallback(
    async (orderedIds: number[]) => {
      const prevFolders = customFolders;
      const byId = new Map(prevFolders.map((f) => [f.id, f]));
      const optimistic = [
        ...orderedIds.map((id) => byId.get(id)).filter((f): f is TGCustomFolder => Boolean(f)),
        ...prevFolders.filter((f) => !orderedIds.includes(f.id)),
      ];
      setCustomFolders(optimistic);
      try {
        const res = await api.reorderTGFolders(orderedIds);
        if (res.folders) setCustomFolders(res.folders);
        await loadThreads(true);
      } catch {
        setCustomFolders(prevFolders);
      }
    },
    [customFolders, loadThreads]
  );

  const handleTriageApplied = (res: TriageExecutionResult) => {
    if (activeChat?.kind === 'sender' && res.archivedSenderKeys.includes(activeChat.senderKey) && !viewingArchived) {
      setActiveChat(null);
      setMobileInRoom(false);
    }
    streamCacheRef.current.clear();
    loadOverview();
    loadThreads(
      true,
      undefined,
      true,
      !viewingArchived && !debouncedSearch && res.archivedSenderKeys.length > 0
        ? new Set(res.archivedSenderKeys)
        : undefined
    );
    if (activeChat) loadChatMessages(activeChat, true, 0);

    const parts: string[] = [];
    if (res.markedReadOTPIDs.length > 0) {
      parts.push(tr(`${res.markedReadOTPIDs.length} 封验证码标已读`, `${res.markedReadOTPIDs.length} OTPs read`));
    }
    if (res.archivedSenderKeys.length > 0) {
      parts.push(tr(`折叠 ${res.archivedSenderKeys.length} 个通知会话`, `${res.archivedSenderKeys.length} feeds archived`));
    }
    if (parts.length > 0) {
      showUndoToast({
        message: `${tr('已完成分拣：', 'Triage applied: ')}${parts.join(' · ')}`,
        markedReadOTPIDs: res.markedReadOTPIDs,
        archivedSenderKeys: res.archivedSenderKeys,
      });
    }
  };

  const handleUndoTriage = async () => {
    if (!undoToast) return;
    const snap = undoToast;
    dismissUndoToast();
    try {
      if (snap.deletedMessageIds && snap.deletedMessageIds.length > 0) {
        const inflight = snap.deletedMessageIds
          .map((id) => pendingDeletesRef.current.get(id))
          .filter((p): p is Promise<unknown> => Boolean(p));
        if (inflight.length > 0) {
          await Promise.allSettled(inflight);
        }
        await api.messageAction('restore', snap.deletedMessageIds);
      }
      if (snap.markedReadOTPIDs.length > 0) await api.messageAction('mark_unread', snap.markedReadOTPIDs);
      if (snap.archivedSenderKeys.length > 0) await api.updateTGPrefsBatch(snap.archivedSenderKeys, 'unarchive');
      if (snap.prefUndo && snap.prefUndo.senderKeys.length > 0) {
        await api.updateTGPrefsBatch(snap.prefUndo.senderKeys, snap.prefUndo.action);
      }
      streamCacheRef.current.clear();
      loadOverview();
      loadThreads(true);
      if (activeChatRef.current) loadChatMessages(activeChatRef.current, true, 0);
    } catch {
      // ignore
    }
  };

  const handleMarkSenderReadInList = useStableCallback(async (senderKey: string) => {
    await api.messageAction('mark_sender_read', [], accountScopeId, senderKey);
    streamCacheRef.current.patchAllMessages((m) =>
      m.sender_key === senderKey && (accountScopeId === 0 || m.account_id === accountScopeId)
        ? { ...m, is_read: true }
        : m
    );
    if (activeChat?.kind === 'sender' && activeChat.senderKey === senderKey) {
      setMessagesDesc((prev) =>
        prev.map((m) =>
          accountScopeId === 0 || m.account_id === accountScopeId
            ? { ...m, is_read: true }
            : m
        )
      );
    }
    loadOverview();
    loadThreads(true);
  });

  const handleBatchMarkSendersRead = useStableCallback(async (senderKeys: string[]) => {
    const validKeys: string[] = [];
    const seen = new Set<string>();
    for (const raw of senderKeys) {
      const key = typeof raw === 'string' ? raw.trim() : '';
      if (!key || seen.has(key)) continue;
      seen.add(key);
      validKeys.push(key);
    }
    if (validKeys.length === 0) return;
    try {
      await api.messageAction('mark_senders_read', [], accountScopeId, '', { senderKeys: validKeys });
      const keySet = new Set(validKeys.map((k) => k.toLowerCase()));
      const patchRead = (m: ChatBubbleMessage): ChatBubbleMessage => {
        const msgKey = (m.sender_key || '').trim().toLowerCase();
        return keySet.has(msgKey) &&
          m.direction !== 'outbound' &&
          (accountScopeId === 0 || m.account_id === accountScopeId)
          ? { ...m, is_read: true }
          : m;
      };
      streamCacheRef.current.patchAllMessages(patchRead);
      setMessagesDesc((prev) => prev.map(patchRead));
      showQuickToast(
        tr(`已将 ${validKeys.length} 个会话标为已读`, `Marked ${validKeys.length} chats as read`)
      );
    } catch {
      showQuickToast(tr('操作失败，请稍后重试', 'Action failed, please retry'));
    }
    loadOverview();
    loadThreads(true);
  });

  const handleBatchSenderPrefs = useStableCallback(
    async (
      senderKeys: string[],
      action: 'archive' | 'unarchive' | 'mute' | 'unmute' | 'pin' | 'unpin' | 'block'
    ) => {
      const validKeys: string[] = [];
      const seen = new Set<string>();
      for (const raw of senderKeys) {
        const key = typeof raw === 'string' ? raw.trim() : '';
        if (!key || seen.has(key)) continue;
        seen.add(key);
        validKeys.push(key);
      }
      if (validKeys.length === 0) return;
      const undoAction: TGPrefAction =
        action === 'archive'
          ? 'unarchive'
          : action === 'unarchive'
          ? 'archive'
          : action === 'mute'
          ? 'unmute'
          : action === 'unmute'
          ? 'mute'
          : action === 'pin'
          ? 'unpin'
          : action === 'unpin'
          ? 'pin'
          : 'unblock';
      const verb = (() => {
        switch (action) {
          case 'archive':
            return tr('已归档', 'Archived');
          case 'unarchive':
            return tr('已取消归档', 'Unarchived');
          case 'mute':
            return tr('已静音', 'Muted');
          case 'unmute':
            return tr('已取消静音', 'Unmuted');
          case 'pin':
            return tr('已置顶', 'Pinned');
          case 'unpin':
            return tr('已取消置顶', 'Unpinned');
          case 'block':
            return tr('已屏蔽', 'Blocked');
          default:
            return tr('已更新', 'Updated');
        }
      })();
      const message = tr(
        `${verb} ${validKeys.length} 个会话`,
        `${verb} ${validKeys.length} chats`
      );
      try {
        await api.updateTGPrefsBatch(validKeys, action);
        if (action === 'block' || action === 'archive') {
          streamCacheRef.current.clear();
        }
        loadOverview();
        loadThreads(true);
        showUndoToast(
          {
            message,
            markedReadOTPIDs: [],
            archivedSenderKeys: [],
            prefUndo: { senderKeys: validKeys, action: undoAction },
          },
          5000
        );
      } catch {
        showQuickToast(tr('操作失败，请稍后重试', 'Action failed, please retry'));
      }
    }
  );

  const handleBatchAddSendersToFolder = useStableCallback(
    async (folderId: number, senderKeys: string[]) => {
      const validKeys: string[] = [];
      const seen = new Set<string>();
      for (const raw of senderKeys) {
        const key = typeof raw === 'string' ? raw.trim() : '';
        if (!key || seen.has(key)) continue;
        seen.add(key);
        validKeys.push(key);
      }
      if (!Number.isFinite(folderId) || folderId <= 0 || validKeys.length === 0) return;
      const folderName = customFolders.find((f) => f.id === folderId)?.name || '';
      try {
        await api.updateTGFolderMembershipBatch(folderId, validKeys, 'add');
        await loadCustomFolders();
        loadThreads(true);
        showQuickToast(
          tr(
            `已将 ${validKeys.length} 个会话归入「${folderName}」`,
            `Added ${validKeys.length} chats to "${folderName}"`
          )
        );
      } catch {
        showQuickToast(tr('操作失败，请稍后重试', 'Action failed, please retry'));
      }
    }
  );

  const handleSearchEnterFirst = () => {
    if (viewMode === 'sender' && senderNavTargets.length > 0) {
      handleSelectChat(senderNavTargets[0]);
      searchInputRef.current?.blur();
    } else if (viewMode === 'channel' && channels.length > 0) {
      handleSelectChat({ kind: 'channel', accountId: channels[0].account_id });
      searchInputRef.current?.blur();
    }
  };

  const handleSentMessage = useStableCallback(async (
    sent: MessageSummary,
    context?: { stillInOriginChat?: boolean }
  ) => {
    streamCacheRef.current.clear();
    const originIdentityAtCall = getChatIdentity(activeChatRef.current);
    const convKey = computeConversationKey('outbound', sent.from_address, sent.from_name, sent.to_address);
    await loadThreads(true);
    const currentChat = activeChatRef.current;
    // 若来自底部异步回信船坞且用户在发信期间（或刷新列表期间）已切去别的会话，仅静默刷新后台列表，绝不强拽回旧会话
    if (
      context?.stillInOriginChat === false ||
      (context !== undefined && getChatIdentity(currentChat) !== originIdentityAtCall)
    ) {
      if (currentChat && doesMessageMatchActiveRoom(currentChat, roomAccountScopeId, sent, convKey)) {
        await loadChatMessages(currentChat, true, 0);
      }
      return;
    }

    if (viewMode === 'sender' && (currentChat?.kind !== 'sender' || currentChat.senderKey !== convKey)) {
      setFocusedMessageTarget(null);
      pendingFocusBubbleRef.current = null;
      if (roomAccountScopeId > 0 && roomAccountScopeId !== sent.account_id) {
        setRoomAccountScopeId(0);
      }
      setActiveChat({
        kind: 'sender',
        senderKey: convKey,
        senderName: sent.to_address,
        senderAddress: sent.to_address,
      });
      setMobileInRoom(true);
    } else {
      await loadChatMessages(currentChat, true, 0);
      setSnapBottomRequest({ nonce: Date.now(), smooth: true });
    }
  });

  const refreshAfterSync = useCallback(
    () => {
      streamCacheRef.current.clear();
      return Promise.all([
        loadOverview(),
        loadThreads(true),
        activeChat ? loadChatMessages(activeChat, true, 0) : Promise.resolve(),
      ]);
    },
    [loadOverview, loadThreads, activeChat, loadChatMessages]
  );

  useEffect(() => {
    return onHostNavigate((payload) => {
      if (payload.open_settings) {
        setSettingsOpen(true);
      }
      if (payload.open_updates) {
        setUpdateModalOpen(true);
      }
      if (payload.open_palette) {
        setPaletteOpen(true);
      }
      if (payload.compose && !IS_LITE_EDITION) {
        setComposeDefaultTo('');
        setComposeDefaultAccountId(accountScopeId > 0 ? accountScopeId : undefined);
        setComposeInitialBody('');
        setComposeInitialSubject('');
        setComposeInitialFiles([]);
        setComposeDefaultIdentityId(undefined);
        setComposeDefaultFromEmail(undefined);
        setComposeDefaultFromName(undefined);
        setComposeDefaultReplyTo(undefined);
        setComposeOpen(true);
      }
      const isOTPBotTarget =
        payload.chat === 'otp_bot' ||
        payload.chat === 'otp' ||
        (typeof payload.route === 'string' && /[?&]chat=otp(?:_bot)?\b/i.test(payload.route));
      if (isOTPBotTarget) {
        setRoomAccountScopeId(viewMode === 'channel' ? 0 : accountScopeId);
        setActiveChat({ kind: 'otp_bot' });
        setMobileInRoom(true);
        if (payload.message_id && payload.message_id > 0) {
          setFocusedMessageTarget({ id: payload.message_id, nonce: Date.now() });
        }
      } else if (payload.message_id && payload.message_id > 0) {
        void focusMessageByIdRef.current(payload.message_id);
      } else if (payload.sender_key) {
        const hit =
          senders.find((s) => s.sender_key === payload.sender_key) ||
          pinnedSenders.find((s) => s.sender_key === payload.sender_key) ||
          allKnownSenders.find((s) => s.sender_key === payload.sender_key);
        setRoomAccountScopeId(0);
        setActiveChat({
          kind: 'sender',
          senderKey: payload.sender_key,
          senderName: hit?.sender_name || payload.sender_key,
          senderAddress: hit?.sender_address || payload.sender_key,
        });
        setMobileInRoom(true);
      }
    });
  }, [viewMode, accountScopeId, senders, pinnedSenders, allKnownSenders]);

  const waitNextPaintAfterListCommit = useCallback(
    () =>
      new Promise<void>((resolve) => {
        if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
          resolve();
          return;
        }
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => resolve());
        });
      }),
    []
  );

  const handleSyncAll = useCallback(async () => {
    setSyncingAll(true);
    try {
      await api.syncAll();
      await refreshAfterSync();
      await waitNextPaintAfterListCommit();
    } finally {
      setSyncingAll(false);
    }
  }, [refreshAfterSync, waitNextPaintAfterListCommit]);

  const handleSyncSingleAccount = useCallback(
    async (id: number) => {
      await api.syncAccount(id);
      await refreshAfterSync();
      await waitNextPaintAfterListCommit();
    },
    [refreshAfterSync, waitNextPaintAfterListCommit]
  );

  const handleFullSyncSingleAccount = useCallback(
    async (id: number) => {
      await api.syncAccountFull(id);
      await Promise.all([loadOverview(), loadThreads(true)]);
    },
    [loadOverview, loadThreads]
  );

  const liveEditingAccount = useMemo(
    () => (editingAccount ? accounts.find((a) => a.id === editingAccount.id) || editingAccount : null),
    [editingAccount, accounts]
  );

  const handleToggleStar = useStableCallback(async (msg: ChatBubbleMessage) => {
    const nextStar = !msg.is_starred;
    setMessagesDesc((prev) => prev.map((m) => (m.id === msg.id ? { ...m, is_starred: nextStar } : m)));
    streamCacheRef.current.patchMessage(msg.id, (m) => ({ ...m, is_starred: nextStar }));
    await api.messageAction(nextStar ? 'star' : 'unstar', [msg.id]);
    loadThreads(true);
  });

  const handleToggleRead = useStableCallback(async (msg: ChatBubbleMessage) => {
    const nextRead = !msg.is_read;
    setMessagesDesc((prev) => prev.map((m) => (m.id === msg.id ? { ...m, is_read: nextRead } : m)));
    streamCacheRef.current.patchMessage(msg.id, (m) => ({ ...m, is_read: nextRead }));
    await api.messageAction(nextRead ? 'mark_read' : 'mark_unread', [msg.id]);
    loadOverview();
    loadThreads(true);
  });

  const handleDeleteMessage = useStableCallback(async (msg: ChatBubbleMessage) => {
    if (messagesDescRef.current.some((m) => m.id === msg.id)) {
      chatNextOffsetRef.current = Math.max(0, chatNextOffsetRef.current - 1);
    }
    setMessagesDesc((prev) => prev.filter((m) => m.id !== msg.id));
    setTotalChatMessages((t) => Math.max(0, t - 1));
    streamCacheRef.current.removeMessage(msg.id);
    if (htmlModalMessage?.id === msg.id) handleCloseHTMLModal();
    showUndoToast(
      {
        message: tr('已移至删除', 'Moved to Trash'),
        markedReadOTPIDs: [],
        archivedSenderKeys: [],
        deletedMessageIds: [msg.id],
      },
      5000
    );
    const delPromise = api.messageAction('delete', [msg.id]);
    pendingDeletesRef.current.set(msg.id, delPromise);
    try {
      await delPromise;
      loadOverview();
      loadThreads(true);
    } catch {
      streamCacheRef.current.clear();
      if (undoToastRef.current?.deletedMessageIds?.includes(msg.id)) {
        dismissUndoToast();
      }
      loadOverview();
      loadThreads(true);
      if (activeChatRef.current) {
        loadChatMessages(activeChatRef.current, true, 0).catch(() => null);
      }
    } finally {
      if (pendingDeletesRef.current.get(msg.id) === delPromise) {
        pendingDeletesRef.current.delete(msg.id);
      }
    }
  });

  const handleMarkChatAllRead = useStableCallback(async () => {
    if (!activeChat) return;
    if (activeChat.kind === 'otp_bot') {
      await api.messageAction('mark_otp_read', [], roomAccountScopeId);
      streamCacheRef.current.patchAllMessages((m) =>
        m.otp_code && (roomAccountScopeId === 0 || m.account_id === roomAccountScopeId)
          ? { ...m, is_read: true }
          : m
      );
    } else if (activeChat.kind === 'channel') {
      await api.messageAction('mark_all_read', [], activeChat.accountId);
      streamCacheRef.current.patchAllMessages((m) =>
        m.account_id === activeChat.accountId ? { ...m, is_read: true } : m
      );
    } else {
      await api.messageAction('mark_sender_read', [], roomAccountScopeId, activeChat.senderKey);
      streamCacheRef.current.patchAllMessages((m) =>
        m.sender_key === activeChat.senderKey && (roomAccountScopeId === 0 || m.account_id === roomAccountScopeId)
          ? { ...m, is_read: true }
          : m
      );
    }
    setMessagesDesc((prev) => prev.map((m) => ({ ...m, is_read: true })));
    setUnreadBanner(null);
    loadOverview();
    loadThreads(true);
  });

  const handleMarkAllChatsRead = useStableCallback(async () => {
    if (markingAllChatsRead) return;
    setMarkingAllChatsRead(true);
    try {
      const search = debouncedSearch.trim() || undefined;
      const effectiveAccountId = viewMode === 'sender' ? accountScopeId : 0;
      const effectiveFolderId =
        viewMode === 'sender' && !viewingArchived && activeFolderId > 0
          ? activeFolderId
          : undefined;
      const effectiveFilter = folder !== 'all' ? folder : undefined;

      const res = await api.messageAction('mark_view_read', [], effectiveAccountId, '', {
        folderId: effectiveFolderId,
        filter: effectiveFilter,
        search,
      });
      const affected = res?.affected ?? 0;

      if (effectiveFolderId || Boolean(search)) {
        // 自定义文件夹或搜索词范围较细，直接清空本地缓存并重拉当前会话，避免把范围外缓存会话误置为已读
        streamCacheRef.current.clear();
        if (activeChatRef.current) {
          loadChatMessages(activeChatRef.current, true, 0).catch(() => null);
        }
      } else {
        const inMarkScope = (m: ChatBubbleMessage) => {
          if (effectiveAccountId > 0 && m.account_id !== effectiveAccountId) return false;
          if (folder === 'otp') return Boolean(m.otp_code);
          if (folder === 'starred') return Boolean(m.is_starred);
          if (folder === 'spam') {
            const mb = (m.mailbox || '').trim().toUpperCase();
            return (
              (m.direction || 'inbound') !== 'outbound' &&
              (Boolean(m.sender_blocked) || (mb !== '' && mb !== 'INBOX'))
            );
          }
          const mb = (m.mailbox || '').trim().toUpperCase();
          return !Boolean(m.sender_blocked) && (mb === '' || mb === 'INBOX');
        };
        const patchRead = (m: ChatBubbleMessage): ChatBubbleMessage =>
          inMarkScope(m) && m.direction !== 'outbound' ? { ...m, is_read: true } : m;
        streamCacheRef.current.patchAllMessages(patchRead);
        setMessagesDesc((prev) => prev.map(patchRead));
      }
      setUnreadBanner(null);
      loadOverview();
      loadThreads(true);
      showQuickToast(
        affected > 0
          ? tr(`已将 ${affected} 封邮件标为已读`, `Marked ${affected} emails as read`)
          : tr('当前范围没有未读邮件', 'No unread emails in current scope')
      );
    } catch {
      showQuickToast(tr('操作失败，请稍后重试', 'Action failed, please retry'));
    } finally {
      setMarkingAllChatsRead(false);
    }
  });

  const handleBatchBubbleAction = useStableCallback(
    async (
      action: 'mark_read' | 'mark_unread' | 'star' | 'unstar' | 'delete',
      ids: number[]
    ): Promise<boolean> => {
      const validIds: number[] = [];
      const seen = new Set<number>();
      for (const id of ids) {
        if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        validIds.push(id);
      }
      if (validIds.length === 0) return false;
      const idSet = new Set(validIds);

      if (action === 'delete') {
        const removedInLoaded = messagesDescRef.current.filter((m) => idSet.has(m.id)).length;
        if (removedInLoaded > 0) {
          chatNextOffsetRef.current = Math.max(0, chatNextOffsetRef.current - removedInLoaded);
        }
        setMessagesDesc((prev) => prev.filter((m) => !idSet.has(m.id)));
        setTotalChatMessages((t) => Math.max(0, t - removedInLoaded));
        for (const id of validIds) {
          streamCacheRef.current.removeMessage(id);
        }
        showUndoToast(
          {
            message: tr(`已删除 ${validIds.length} 封邮件`, `Deleted ${validIds.length} emails`),
            markedReadOTPIDs: [],
            archivedSenderKeys: [],
            deletedMessageIds: validIds,
          },
          5000
        );
        const delPromise = api.messageAction('delete', validIds);
        for (const id of validIds) {
          pendingDeletesRef.current.set(id, delPromise);
        }
        let ok = false;
        try {
          await delPromise;
          ok = true;
          loadOverview();
          loadThreads(true);
        } catch {
          streamCacheRef.current.clear();
          if (undoToastRef.current?.deletedMessageIds?.some((id) => idSet.has(id))) {
            dismissUndoToast();
          }
          loadOverview();
          loadThreads(true);
          if (activeChatRef.current) {
            loadChatMessages(activeChatRef.current, true, 0).catch(() => null);
          }
        } finally {
          for (const id of validIds) {
            if (pendingDeletesRef.current.get(id) === delPromise) {
              pendingDeletesRef.current.delete(id);
            }
          }
        }
        return ok;
      }

      if (action === 'mark_read' || action === 'mark_unread') {
        const nextRead = action === 'mark_read';
        const patchRead = (m: ChatBubbleMessage): ChatBubbleMessage =>
          idSet.has(m.id) && m.direction !== 'outbound' ? { ...m, is_read: nextRead } : m;
        setMessagesDesc((prev) => prev.map(patchRead));
        streamCacheRef.current.patchAllMessages(patchRead);
        let ok = false;
        try {
          await api.messageAction(action, validIds);
          ok = true;
          showQuickToast(
            nextRead
              ? tr(`已将 ${validIds.length} 封邮件标为已读`, `Marked ${validIds.length} emails as read`)
              : tr(`已将 ${validIds.length} 封邮件标为未读`, `Marked ${validIds.length} emails as unread`)
          );
        } catch {
          showQuickToast(tr('操作失败，请稍后重试', 'Action failed, please retry'));
          streamCacheRef.current.clear();
          if (activeChatRef.current) {
            void loadChatMessages(activeChatRef.current, true, 0).catch(() => null);
          }
        }
        loadOverview();
        loadThreads(true);
        return ok;
      }

      const nextStar = action === 'star';
      const patchStar = (m: ChatBubbleMessage): ChatBubbleMessage =>
        idSet.has(m.id) ? { ...m, is_starred: nextStar } : m;
      setMessagesDesc((prev) => prev.map(patchStar));
      streamCacheRef.current.patchAllMessages(patchStar);
      let ok = false;
      try {
        await api.messageAction(action, validIds);
        ok = true;
        showQuickToast(
          nextStar
            ? tr(`已为 ${validIds.length} 封邮件加星标`, `Starred ${validIds.length} emails`)
            : tr(`已取消 ${validIds.length} 封邮件星标`, `Unstarred ${validIds.length} emails`)
        );
      } catch {
        showQuickToast(tr('操作失败，请稍后重试', 'Action failed, please retry'));
        streamCacheRef.current.clear();
        if (activeChatRef.current) {
          void loadChatMessages(activeChatRef.current, true, 0).catch(() => null);
        }
      }
      loadOverview();
      loadThreads(true);
      return ok;
    }
  );

  const handleUpdateCachedTranslation = useCallback(
    (msgId: number, subject: string, body: string, hasHTML: boolean, translatedHTML?: string) => {
      const patch = <T extends ChatBubbleMessage>(m: T): T =>
        m.id === msgId
          ? {
              ...m,
              translated_subject: subject,
              translated_body: body,
              translated_html: translatedHTML || m.translated_html,
              has_translated_html: hasHTML,
            }
          : m;
      setMessagesDesc((prev) => prev.map(patch));
      streamCacheRef.current.patchMessage(msgId, patch);
      setHtmlModalMessage((prev) => (prev ? patch(prev) : null));
    },
    []
  );

  const openAddAccountModal = useCallback(() => {
    setEditingAccount(null);
    setAccountModalTab('single');
    setAccountModalOpen(true);
  }, []);

  const openBackupAccountModal = useCallback(() => {
    setEditingAccount(null);
    setAccountModalTab('backup');
    setAccountModalOpen(true);
  }, []);

  const openEditAccountModal = useCallback((acc: Account) => {
    setEditingAccount(acc);
    setAccountModalOpen(true);
  }, []);

  const handleSwitchClassicLink = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      onNavigateClassic();
    },
    [onNavigateClassic]
  );

  const targetStreamKey = useMemo(
    () =>
      buildTGStreamKey({
        target: activeChat,
        viewMode,
        accountScopeId: roomAccountScopeId,
        folder:
          activeChat?.kind === 'channel'
            ? channelFilter
            : activeChat?.kind === 'otp_bot'
            ? (otpBotSubFilter as unknown as TGFolderFilter)
            : folder === 'spam'
            ? 'spam'
            : 'all',
        search: debouncedChatSearch,
      }),
    [activeChat, viewMode, roomAccountScopeId, channelFilter, otpBotSubFilter, folder, debouncedChatSearch]
  );
  targetStreamKeyRef.current = targetStreamKey;

  const cachedStreamSnap =
    targetStreamKey && loadedStreamKey !== targetStreamKey
      ? streamCacheRef.current.get(targetStreamKey)
      : undefined;
  const [expiredCrossChatHoldKey, setExpiredCrossChatHoldKey] = useState('');
  const isCrossChatPendingRaw = Boolean(
    targetStreamKey &&
      loadedStreamKey !== targetStreamKey &&
      !cachedStreamSnap &&
      activeChatIdentity &&
      messagesChatIdentity &&
      messagesChatIdentity !== activeChatIdentity &&
      messagesDesc.length > 0
  );
  useEffect(() => {
    if (!isCrossChatPendingRaw) {
      setExpiredCrossChatHoldKey('');
      return;
    }
    const holdKey = targetStreamKey;
    setExpiredCrossChatHoldKey('');
    const timer = window.setTimeout(() => {
      setExpiredCrossChatHoldKey(holdKey);
    }, TG_CROSS_CHAT_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [isCrossChatPendingRaw, targetStreamKey]);

  const fallbackTotalMessages =
    activeChat?.kind === 'sender'
      ? currentSenderThread?.total_count || 0
      : activeChat?.kind === 'otp_bot'
      ? otpBot.total_count
      : 0;
  const streamPresentation = resolveTGStreamPresentation({
    targetStreamKey,
    activeChatIdentity,
    loadedStreamKey,
    messagesChatIdentity,
    messagesDesc,
    totalChatMessages,
    cachedSnapshot: cachedStreamSnap,
    fallbackTotal: fallbackTotalMessages,
    loadingChat,
    crossChatHoldExpired:
      Boolean(targetStreamKey) && expiredCrossChatHoldKey === targetStreamKey,
  });
  const isLiveStreamSynced = streamPresentation.isLiveStreamSynced;
  isLiveStreamSyncedRef.current = isLiveStreamSynced;
  const effectiveMessagesDesc = streamPresentation.effectiveMessagesDesc;
  const inspectorMessagesDesc = streamPresentation.inspectorMessagesDesc;
  const effectiveTotalMessages = streamPresentation.effectiveTotalMessages;
  const effectiveStreamReady = streamPresentation.effectiveStreamReady;
  const effectiveLoadingChat = streamPresentation.effectiveLoadingChat;
  const isCrossChatSwitching = streamPresentation.isCrossChatHolding;
  const renderScopeKey = useMemo(
    () =>
      'tg:' +
      resolveTGRenderScopeIdentity({
        isCrossChatHolding: isCrossChatSwitching,
        activeChatIdentity,
        messagesChatIdentity,
      }),
    [isCrossChatSwitching, activeChatIdentity, messagesChatIdentity]
  );
  useLayoutEffect(() => {
    setRenderScope(renderScopeKey);
  }, [renderScopeKey]);
  const hasMoreThreads =
    viewMode === 'sender' && !threadsExhausted && senders.length < totalSenders;
  const hasMoreOlder = isLiveStreamSynced
    ? !chatOlderExhausted && effectiveMessagesDesc.length < effectiveTotalMessages
    : !isCrossChatSwitching && effectiveMessagesDesc.length < effectiveTotalMessages;

  const handleLoadOlderMessages = useCallback(
    (manual = false) => {
      if (!activeChat || !isLiveStreamSynced) return;
      if (!manual && loadOlderFailed) return;
      if (loadingChat || loadingOlderRef.current || chatOlderExhausted) return;
      if (messagesDescRef.current.length >= totalChatMessages) return;
      void loadChatMessages(activeChat, false, messagesDescRef.current.length);
    },
    [
      activeChat,
      isLiveStreamSynced,
      loadOlderFailed,
      loadingChat,
      chatOlderExhausted,
      totalChatMessages,
      loadChatMessages,
    ]
  );

  const oauthReauthAccounts = useMemo(() => {
    if (!IS_LITE_EDITION) return [];
    return accounts.filter(
      (acc) =>
        acc.status === 'error' &&
        Boolean(parseAccountConnectionError(acc.last_error).oauthReauthNeeded)
    );
  }, [accounts]);

  const handleOpenPalette = useCallback(() => setPaletteOpen(true), []);
  const handleTogglePinnedStrip = useStableCallback(() => {
    setPinnedStripCollapsed(!pinnedStripCollapsed);
  });
  const handleToggleOTPBotPinned = useStableCallback(() => {
    setOtpBotPinned(!otpBotPinned);
  });
  const handleToggleActionBotPinned = useStableCallback(() => {
    setActionBotPinned(!actionBotPinned);
  });
  const handleCollapseSidebar = useCallback(() => setSidebarCollapsed(true), [setSidebarCollapsed]);
  const handleExpandSidebar = useCallback(() => setSidebarCollapsed(false), [setSidebarCollapsed]);
  const handleChangeViewMode = useCallback((m: 'sender' | 'channel') => {
    setViewMode(m);
    setMobileInRoom(false);
  }, []);
  const handleToggleArchivedView = useCallback((open: boolean) => {
    setViewingArchived(open);
    setMobileInRoom(false);
  }, []);
  const handleOpenTriage = useCallback(() => setTriageOpen(true), []);
  const handleOpenComposeNew = useStableCallback(() => handleOpenComposeModal('', undefined));
  const handleOpenSettings = useCallback(() => setSettingsOpen(true), []);
  const handleOpenUpdates = useCallback(() => setUpdateModalOpen(true), []);
  const handleStreamBotsChanged = useStableCallback(() => {
    setBotsRefreshTick((t) => t + 1);
    void loadThreads(true);
  });
  const handleInspectorBotsChanged = useStableCallback(() => {
    void loadThreads(true);
  });
  const handleStreamFocusMessage = useStableCallback((mid: number) => {
    void focusMessageById(mid);
  });

  return (
    <div
      data-tg-seam={seamStyle}
      className="tg-workbench-shell h-dvh w-screen flex overflow-hidden bg-white dark:bg-tg-canvas text-[#1d1d1f] dark:text-tg-text relative"
    >
      <WallpaperStage target="tg-root" resolvedTheme={resolvedTheme} />
      {/* 顶部外沿拖窗热区：当启用悬浮左岛或双圆角岛外边距时，外沿缝隙同样支持原生拖窗 */}
      <div
        aria-hidden="true"
        className="hidden md:block absolute inset-x-0 top-0 h-3 z-1 desktop-drag-region"
      />
      {IS_LITE_EDITION && oauthReauthAccounts.length > 0 && !oauthBannerDismissed && (
        <div className="absolute left-1/2 top-3.5 -translate-x-1/2 z-40 pointer-events-auto desktop-no-drag flex items-center gap-2 max-w-[92vw] px-3 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/85 border border-amber-300 dark:border-amber-700/70 text-amber-900 dark:text-amber-100 text-[11.5px] shadow-sm">
          <span className="truncate">
            {tr(
              `检测到 ${oauthReauthAccounts.length} 个邮箱 OAuth2 授权已失效（如 ${oauthReauthAccounts[0].email}）`,
              `${oauthReauthAccounts.length} mailbox OAuth2 authorization(s) expired (e.g. ${oauthReauthAccounts[0].email})`
            )}
          </span>
          <button
            type="button"
            onClick={() => openEditAccountModal(oauthReauthAccounts[0])}
            className="shrink-0 px-2 py-0.5 rounded-full bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold cursor-pointer"
          >
            {tr('立即重授权', 'Re-authorize')}
          </button>
          <button
            type="button"
            onClick={() => setOauthBannerDismissed(true)}
            title={tr('关闭提示', 'Dismiss')}
            aria-label={tr('关闭提示', 'Dismiss')}
            className="shrink-0 p-0.5 rounded-full hover:bg-amber-500/15 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      <div
        className={`tg-left-pane-slot ${
          mobileInRoom && (activeChat || (!IS_LITE_EDITION && actionBotOpen)) ? 'hidden' : 'flex'
        } md:flex w-full md:w-auto h-full shrink-0 relative z-25`}
      >
        <div
          aria-hidden="true"
          className="hidden md:block absolute inset-x-0 top-0 h-3 -z-10 desktop-drag-region"
        />
        <TelegramChatList
          viewMode={viewMode} categoryCounts={categoryCounts}
          folder={folder} customFolders={customFolders} activeFolderId={activeFolderId}
          groupSortMode={groupSortMode} viewingArchived={viewingArchived} archived={archivedSummary}
          accountScopeId={accountScopeId} accounts={accounts} counts={counts}
          senders={senders} totalSenders={totalSenders} hasMoreThreads={hasMoreThreads}
          loadingMoreThreads={loadingMoreThreads} loadMoreThreadsFailed={loadMoreThreadsFailed}
          pinnedSenders={pinnedSenders} channels={channels}
          otpBot={otpBot} triageBadgeCount={triageBadgeCount} activeChat={!IS_LITE_EDITION && actionBotOpen ? { kind: 'action_bot' as const } : activeChat}
          searchQuery={searchInput} searchError={searchError} searchInputRef={searchInputRef} loading={loadingThreads}
          syncingAll={syncingAll} sseConnected={sseConnected}
          themeMode={themeMode} resolvedTheme={resolvedTheme}
          desktopCollapsed={sidebarCollapsed}
          expandedWidthPx={
            leftPreferredWidth !== null ? effectiveTgLeftWidth : null
          }
          pinnedStripCollapsed={pinnedStripCollapsed}
          onTogglePinnedStrip={handleTogglePinnedStrip}
          otpBotPinned={otpBotPinned}
          onToggleOTPBotPinned={handleToggleOTPBotPinned}
          actionBotPinned={actionBotPinned}
          onToggleActionBotPinned={handleToggleActionBotPinned}
          onToggleSidebar={handleCollapseSidebar}
          onExpandSidebar={handleExpandSidebar}
          onChangeViewMode={handleChangeViewMode}
          onChangeFolder={setFolder}
          onChangeActiveFolder={setActiveFolderId} onChangeGroupSortMode={setGroupSortMode}
          onOpenCreateFolder={handleOpenCreateFolder} onEditFolder={handleOpenEditFolder}
          onReorderFolders={handleReorderCustomFolders} onToggleFolderMembership={handleToggleFolderMembership}
          onToggleArchivedView={handleToggleArchivedView}
          onChangeAccountScope={handleChangeSidebarAccountScope} onSearchChange={setSearchInput}
          onSearchEnterFirst={handleSearchEnterFirst} onOpenPalette={handleOpenPalette}
          onOpenTriage={handleOpenTriage} onRefreshTriage={refreshTriageBadge} onSelectChat={handleSelectChat}
          onPrefetchChat={(t) => { if (t.kind !== 'action_bot') handlePrefetchChat(t); }}
          actionBotCounts={counts}
          onLoadMoreThreads={handleLoadMoreThreads}
          onPrefAction={handlePrefAction} onMarkSenderRead={handleMarkSenderReadInList}
          onMarkAllChatsRead={handleMarkAllChatsRead}
          markingAllChatsRead={markingAllChatsRead}
          onBatchMarkSendersRead={handleBatchMarkSendersRead}
          onBatchSenderPrefs={handleBatchSenderPrefs}
          onBatchAddSendersToFolder={handleBatchAddSendersToFolder}
          dismissSelectionNonce={dismissThreadSelectionNonce}
          onSelectionModeChange={handleThreadSelectionModeChange}
          onEditSenderAlias={handleRequestEditSenderAlias}
          onOpenCompose={handleOpenComposeNew}
          onSyncAll={handleSyncAll} onSyncAccount={handleSyncSingleAccount}
          onFullSyncAccount={handleFullSyncSingleAccount} onOpenAddAccount={openAddAccountModal}
          onOpenShareLinks={() => handleOpenShareLinksModal(null)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onEditAccount={openEditAccountModal} onOpenSettings={handleOpenSettings}
          onOpenUpdates={handleOpenUpdates}
          onToggleTheme={toggleQuickTheme}
          onSwitchClassic={handleSwitchClassicLink}
        />
        {/* 桌面端左栏右边界隐形拖拽调宽与吸附收合热区：平时完全透明零侵入，悬停轻现柔光微条，支持自由拉宽缩小、双击恢复默认宽度、拖至最左收起窄轨 */}
        <PaneResizeHandle
          anchor="left"
          motionSide="left"
          dataHookAttr="tg-left"
          preferredWidth={leftPreferredWidth}
          bounds={tgLeftBounds}
          collapsed={sidebarCollapsed}
          onChangeWidth={handleChangeTgLeftWidth}
          onChangeCollapsed={setSidebarCollapsed}
          ariaLabel={tr('调整左侧会话边栏宽度', 'Resize chat sidebar')}
          title={
            sidebarCollapsed
              ? tr(
                  '点击或向右拖动展开会话边栏 (Alt+B)',
                  'Click or drag right to expand chat sidebar (Alt+B)'
                )
              : tr(
                  '左右拖动调整宽度 · 双击恢复默认 · 拖至最左收起为窄轨',
                  'Drag to resize · Double-click to reset · Drag far left to collapse'
                )
          }
          className="absolute -right-[5px] top-14 bottom-16 w-2.5 z-35"
        />
      </div>

      <div
        data-tg-room-stage="1"
        data-inspector-open={activeChat && inspectorOpen ? '1' : '0'}
        style={
          inspectorPreferredWidth !== null
            ? ({ '--mh-tg-inspector-w': `${effectiveInspectorWidth}px` } as React.CSSProperties)
            : undefined
        }
        className={`${mobileInRoom && (activeChat || (!IS_LITE_EDITION && actionBotOpen)) ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 h-full relative z-10 overflow-hidden`}
      >
        <div
          aria-hidden="true"
          className="hidden md:block absolute inset-x-0 top-0 h-3 -z-10 desktop-drag-region"
        />
        {IS_LITE_EDITION && LazyOTPWaitingRadarBar && (
          <Suspense fallback={null}>
            <LazyOTPWaitingRadarBar
              onLocateMessage={(mid) => {
                if (!IS_LITE_EDITION) setActionBotOpen(false);
                void focusMessageById(mid);
              }}
            />
          </Suspense>
        )}
        {!IS_LITE_EDITION && actionBotOpen && LazyTelegramActionBotView ? (
          <Suspense fallback={null}>
            <LazyTelegramActionBotView
              onLocateMessage={(id) => {
                setActionBotOpen(false);
                void focusMessageById(id);
              }}
              refreshTick={actionRefreshTick}
              onChanged={() => void loadOverview()}
              onToast={showQuickToast}
            />
          </Suspense>
        ) : (
        <>
        <TelegramBubbleStream
          activeChat={activeChat}
          otpBotSummary={otpBot}
          otpBotSubFilter={otpBotSubFilter}
          onChangeOTPBotSubFilter={setOtpBotSubFilter}
          onBotsChanged={handleStreamBotsChanged}
          viewMode={viewMode} viewingArchived={viewingArchived}
          activeCustomFolderName={activeCustomFolder?.name}
          currentSenderThread={currentSenderThread}
          accounts={accounts} unreadCount={counts.unread} accountScopeId={roomAccountScopeId} sidebarAccountScopeId={accountScopeId}
          onChangeAccountScope={handleChangeAccountScopeFromRoom}
          streamKey={targetStreamKey} streamReady={effectiveStreamReady}
          isCrossChatSwitching={isCrossChatSwitching}
          chatSwitchDirection={chatSwitchDirection}
          snapBottomRequest={snapBottomRequest}
          messagesDesc={effectiveMessagesDesc} total={effectiveTotalMessages}
          hasMoreOlder={hasMoreOlder}
          loading={effectiveLoadingChat} loadingOlder={loadingOlder}
          loadOlderFailed={loadOlderFailed} unreadBanner={unreadBanner}
          focusedMessageTarget={focusedMessageTarget}
          chatDisplayMode={chatDisplayMode} onChangeChatDisplayMode={setChatDisplayMode}
          inspectorOpen={Boolean(activeChat && inspectorOpen)}
          onOpenPalette={handleOpenPalette}
          onToggleInspector={handleToggleInspector}
          resolvedTheme={resolvedTheme} chatSearch={chatSearchInput} onChatSearchChange={setChatSearchInput}
          onBackMobile={handleBackMobileRoom}
          onLoadOlder={handleLoadOlderMessages}
          onFocusMessage={handleStreamFocusMessage}
          onOpenHTMLModal={handleOpenHTMLModal}
          onOpenComposeWithDraft={!IS_LITE_EDITION ? handleOpenComposeModal : undefined}
          onToggleStar={handleToggleStar} onToggleRead={handleToggleRead}
          onDeleteMessage={handleDeleteMessage} onMarkChatAllRead={handleMarkChatAllRead}
          onPrefAction={handlePrefAction} onSentMessage={handleSentMessage}
          onOutboxQueued={handleOutboxQueued}
          onSyncAccount={handleSyncSingleAccount} onEditAccount={openEditAccountModal}
          onUpdateCachedTranslation={handleUpdateCachedTranslation}
          onBatchAction={handleBatchBubbleAction}
          customFolders={customFolders}
          onOpenCreateFolder={handleOpenCreateFolder}
          onBatchSenderPrefs={handleBatchSenderPrefs}
          onBatchAddSendersToFolder={handleBatchAddSendersToFolder}
          onQuickToast={showQuickToast}
          onActionsChanged={() => { setActionRefreshTick((v) => v + 1); void loadOverview(); }}
          dismissSelectionNonce={dismissBubbleSelectionNonce}
          onSelectionModeChange={handleBubbleSelectionModeChange}
        />

        <TelegramContactInspector
          open={Boolean(activeChat && inspectorOpen)} activeChat={activeChat}
          currentSenderThread={currentSenderThread} customFolders={customFolders}
          accounts={accounts} accountScopeId={roomAccountScopeId}
          streamReady={isLiveStreamSynced} hasChatSearch={Boolean(debouncedChatSearch)}
          messagesDesc={inspectorMessagesDesc} total={effectiveTotalMessages}
          onClose={handleCloseInspector}
          onChangeAccountScope={handleChangeAccountScopeFromRoom}
          onPrefAction={handlePrefAction} onToggleFolderMembership={handleToggleFolderMembership}
          onOpenCreateFolderForSender={handleOpenCreateFolder} onEditFolder={handleOpenEditFolder}
          onMarkChatAllRead={handleMarkChatAllRead}
          onOpenComposeTo={!IS_LITE_EDITION ? handleOpenComposeModal : undefined}
          onSyncAccount={handleSyncSingleAccount} onEditAccount={openEditAccountModal}
          onUpdateSenderAlias={handleUpdateSenderAlias}
          focusAliasNonce={focusAliasNonce}
          botsRefreshTick={botsRefreshTick}
          onBotsChanged={handleInspectorBotsChanged}
        />

        {activeChat && inspectorOpen && (
          <PaneResizeHandle
            anchor="right"
            motionSide="right"
            dataHookAttr="tg-right"
            preferredWidth={inspectorPreferredWidth}
            bounds={tgInspectorBounds}
            collapsed={false}
            onChangeWidth={handleChangeTgInspectorWidth}
            onChangeCollapsed={(nextCollapsed) => {
              if (nextCollapsed) handleCloseInspector();
            }}
            ariaLabel={tr('调整右侧详情侧栏宽度', 'Resize contact inspector')}
            title={tr(
              '左右拖动调整详情侧栏宽度 · 双击恢复默认 · 拖至最右收起侧栏',
              'Drag to resize inspector · Double-click to reset · Drag far right to close'
            )}
            style={{
              right: 'calc(var(--tg-inspector-footprint, 312px) - 5px)',
            }}
            className="tg-right-resize-handle absolute top-14 bottom-12 w-2.5 z-38"
          />
        )}
        </>
        )}
      </div>

      <div className="fixed inset-x-0 bottom-5 z-50 flex justify-center pointer-events-none px-4">
        <AnimatedFloatingPresence
          show={Boolean(outboxToast)}
          kind="toast-bottom"
          className="pointer-events-auto desktop-no-drag"
        >
          <div className="px-4 py-2.5 rounded-full bg-slate-900/92 dark:bg-tg-elevated/96 backdrop-blur-xl border border-white/12 text-white text-xs shadow-2xl flex items-center gap-3 max-w-[92vw]">
            <span className="truncate">
              {outboxToast?.message ?? retainedOutboxToast?.message}
            </span>
            {(outboxToast ?? retainedOutboxToast) ? (
              <button
                type="button"
                onClick={() => void handleOutboxUndo()}
                className="mh-pressable shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-tg-accent hover:bg-tg-accent-hover text-white font-semibold cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{tr('撤销', 'Undo')}</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                outboxToastIdRef.current = null;
                clearOutboxToastTimer();
                setOutboxToast(null);
              }}
              className="mh-pressable p-0.5 rounded-full text-white/60 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </AnimatedFloatingPresence>
      </div>

      <div
        className={`fixed inset-x-0 z-50 flex justify-center pointer-events-none px-4 ${
          outboxToast ? 'bottom-18' : 'bottom-5'
        }`}
      >
        <AnimatedFloatingPresence
          show={Boolean(undoToast)}
          kind="toast-bottom"
          className="pointer-events-auto desktop-no-drag"
        >
          <div className="px-4 py-2.5 rounded-full bg-slate-900/92 dark:bg-tg-elevated/96 backdrop-blur-xl border border-white/12 text-white text-xs shadow-2xl flex items-center gap-3 max-w-[92vw]">
            <span className="truncate">{(undoToast ?? retainedUndoToast)?.message}</span>
            <button
              type="button"
              onClick={handleUndoTriage}
              className="mh-pressable shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-tg-accent hover:bg-tg-accent-hover text-white font-semibold cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>{tr('撤销', 'Undo')}</span>
            </button>
            <button
              type="button"
              onClick={dismissUndoToast}
              className="mh-pressable p-0.5 rounded-full text-white/60 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </AnimatedFloatingPresence>
      </div>

      <div
        className={`fixed inset-x-0 z-50 flex justify-center pointer-events-none px-4 transition-[bottom] duration-250 ease-out ${
          outboxToast && undoToast
            ? 'bottom-30'
            : outboxToast || undoToast
            ? 'bottom-18'
            : 'bottom-5'
        }`}
      >
        <AnimatedFloatingPresence
          show={Boolean(quickToast)}
          kind="toast-bottom"
          className="pointer-events-none"
        >
          <div className="px-4 py-2 rounded-full bg-slate-900/92 dark:bg-tg-elevated/96 backdrop-blur-xl border border-white/12 text-white text-xs shadow-2xl flex items-center gap-2 max-w-[92vw]">
            <span className="truncate">{quickToast ?? retainedQuickToast}</span>
          </div>
        </AnimatedFloatingPresence>
      </div>

      <Suspense fallback={null}>
        {paletteOpen && (
          <LazyTelegramCommandPalette
            open={paletteOpen} senders={senders} channels={channels}
            customFolders={customFolders} groupSortMode={groupSortMode}
            accounts={accounts} otpBot={otpBot} accountScopeId={accountScopeId}
            resolvedTheme={resolvedTheme} chatDisplayMode={chatDisplayMode}
            pinnedStripCollapsed={pinnedStripCollapsed}
            onClose={() => setPaletteOpen(false)} onSelectChat={handleSelectChat}
            onFocusMessage={(mid) => focusMessageById(mid)}
            onSelectCustomFolder={(fid) => { setViewMode('sender'); setActiveFolderId(fid); setMobileInRoom(false); }}
            onOpenCreateFolder={() => handleOpenCreateFolder('')}
            onChangeGroupSortMode={setGroupSortMode} onOpenTriage={() => setTriageOpen(true)}
            onSyncAll={handleSyncAll}
            onToggleChatDisplayMode={() => setChatDisplayMode(chatDisplayMode === 'bubble' ? 'card' : 'bubble')}
            onTogglePinnedStrip={() =>
              setPinnedStripCollapsed(!pinnedStripCollapsed)
            }
            onToggleTheme={toggleQuickTheme}
            onOpenCompose={!IS_LITE_EDITION ? () => handleOpenComposeModal('', undefined) : undefined}
            onOpenAddAccount={openAddAccountModal}
            onOpenBackupAccount={openBackupAccountModal}
            onEditAccount={openEditAccountModal}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenUpdates={() => setUpdateModalOpen(true)}
            onOpenShareLinks={() => handleOpenShareLinksModal(null)}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onMarkAllRead={handleMarkAllChatsRead}
            currentSearch={searchInput}
            savedSearches={savedSearches}
            onApplySavedSearch={handleApplySavedSearch}
            onSaveSearch={handleSaveSearchInTG}
            onDeleteSavedSearch={handleDeleteSavedSearchInTG}
            onSwitchClassic={onNavigateClassic}
          />
        )}

        {shortcutsOpen && (
          <ShortcutsModal
            open={shortcutsOpen}
            onClose={() => setShortcutsOpen(false)}
          />
        )}

        {shareLinksOpen && (
          <ShareLinksModal
            open={shareLinksOpen}
            accounts={accounts}
            initialAccountId={shareLinksAccountId}
            onClose={() => setShareLinksOpen(false)}
          />
        )}

        {triageOpen && (
          <LazyTelegramTriageModal
            open={triageOpen} accountScopeId={accountScopeId}
            onClose={() => setTriageOpen(false)} onApplied={handleTriageApplied}
          />
        )}

        {folderModalOpen && (
          <LazyTelegramFolderModal
            open={folderModalOpen} editingFolder={editingFolder} allFolders={customFolders}
            initialSenderKey={initialFolderSenderKey} accounts={accounts}
            knownSenders={allKnownSenders.length > 0 ? allKnownSenders : senders}
            onClose={() => setFolderModalOpen(false)} onSave={handleSaveCustomFolder}
            onReorderFolders={handleReorderCustomFolders} onDelete={handleDeleteCustomFolder}
          />
        )}

        {htmlModalMessage && (
          <LazyTelegramHTMLModal
            message={htmlModalMessage} accounts={accounts} resolvedTheme={resolvedTheme}
            onClose={handleCloseHTMLModal} onTranslationCached={handleUpdateCachedTranslation}
          />
        )}

        {!IS_LITE_EDITION && LazyTelegramComposeModal && composeChunkMounted && (
          <LazyTelegramComposeModal
            open={composeOpen}
            accounts={accounts}
            mode={composeMode}
            defaultAccountId={composeDefaultAccountId}
            defaultTo={composeDefaultTo}
            initialCc={composeInitialCc}
            initialSubject={composeInitialSubject}
            fallbackSubject={composeFallbackSubject}
            initialBody={composeInitialBody}
            initialFiles={composeInitialFiles}
            replyToMsgId={composeReplyToMsgId}
            forwardFromMsgId={composeForwardFromMsgId}
            forwardedAttachmentsHint={composeForwardedAttachmentsHint}
            initialFeedbackVersion={composeInitialFeedbackVersion}
            defaultIdentityId={composeDefaultIdentityId}
            defaultFromEmail={composeDefaultFromEmail}
            defaultFromName={composeDefaultFromName}
            defaultReplyTo={composeDefaultReplyTo}
            restoredUndoSnapshot={composeRestoredUndoSnapshot}
            onClose={() => {
              setComposeOpen(false);
              setComposeRestoredUndoSnapshot(null);
              setComposeMode('compose');
              setComposeInitialCc('');
              setComposeInitialSubject('');
              setComposeFallbackSubject('');
              setComposeInitialBody('');
              setComposeInitialFiles([]);
              setComposeReplyToMsgId(undefined);
              setComposeForwardFromMsgId(undefined);
              setComposeForwardedAttachmentsHint(undefined);
              setComposeInitialFeedbackVersion(null);
              setComposeDefaultIdentityId(undefined);
              setComposeDefaultFromEmail(undefined);
              setComposeDefaultFromName(undefined);
              setComposeDefaultReplyTo(undefined);
            }}
            onSent={handleSentMessage}
            onQueued={handleOutboxQueued}
          />
        )}

        {accountModalOpen && (
          <LazyAccountModal
            open={accountModalOpen} editingAccount={liveEditingAccount}
            initialTab={accountModalTab}
            accounts={accounts} onSelectAccount={setEditingAccount}
            onSyncAccount={handleSyncSingleAccount} presets={presets}
            onClose={() => setAccountModalOpen(false)}
            onSaved={() => {
              loadOverview();
              loadThreads(true);
              if (activeChat) loadChatMessages(activeChat, true, 0);
              if (IS_LITE_EDITION) void loadAccountGroups();
            }}
          />
        )}

        {settingsOpen && (
          <LazySettingsModal
            open={settingsOpen}
            viewContext="tg"
            accounts={accounts}
            onSwitchView={
              IS_LITE_EDITION
                ? (target) => {
                    if (target === 'classic') onNavigateClassic();
                  }
                : undefined
            }
            onAccountsChanged={() => {
              loadOverview();
              loadThreads(true);
              if (activeChat) loadChatMessages(activeChat, true, 0);
              if (IS_LITE_EDITION) void loadAccountGroups();
            }}
            onClose={() => {
              setSettingsOpen(false);
              if (IS_LITE_EDITION) void loadAccountGroups();
            }}
          />
        )}

        {IS_LITE_EDITION && LazyOTPDiagnoseModal && diagnoseMessageId !== null && (
          <LazyOTPDiagnoseModal
            messageId={diagnoseMessageId}
            onClose={() => setDiagnoseMessageId(null)}
          />
        )}

        {updateModalOpen && (
          <LazyUpdateModal
            open={updateModalOpen}
            onClose={() => setUpdateModalOpen(false)}
          />
        )}
      </Suspense>

      {!IS_LITE_EDITION && (
        <TGSeamQuickSwitcher
          visible={seamLabVisible}
          seamStyle={seamStyle}
          onSelect={setSeamStyle}
          onDismiss={() => setSeamLabVisible(false)}
        />
      )}
    </div>
  );
};
