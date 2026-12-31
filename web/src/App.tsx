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
import { Check, RotateCcw, X } from 'lucide-react';
import {
  ApiRequestError,
  api,
  applyAccountOrder,
  copyText,
  type Account,
  type Attachment,
  type MailFilter,
  type MessageDetail as MessageDetailType,
  type MessageSummary,
  type OutboxItemSummary,
  type OverviewCounts,
  type ProviderPreset,
  type SavedSearch,
  type SenderThread,
  type TGCustomFolder,
  type TGCustomFolderInput,
  type TGPrefAction,
} from './api/client';
import { Sidebar } from './components/Sidebar';
import { MessageList } from './components/MessageList';
import {
  MessageDetail,
  type MailTranslationPatch,
} from './components/MessageDetail';
import {
  MEMORY_RELEASED_EVENT,
  registerMemoryReleaser,
  setRenderScope,
  type MemoryReleaseStats,
} from './utils/renderMemory';
import {
  ClassicContactThreadView,
  clearClassicThreadCache,
  patchClassicThreadCacheMessage,
  pruneClassicThreadCacheExcept,
  removeClassicThreadCacheMessage,
} from './components/ClassicContactThreadView';
import type { AccountModalTab } from './components/AccountModal';
import { PaneResizeHandle } from './components/PaneResizeHandle';
import { WallpaperStage } from './components/WallpaperStage';
import {
  OTP_DIAGNOSE_EVENT,
  notifyOTPRadarIncomingMessage,
  primeOTPRadarMessageBaseline,
} from './utils/otpRadarBus';
import { IS_LITE_EDITION } from './edition';
import { parseAccountConnectionError } from './utils/accountError';

const LazyOTPWaitingRadarBar = IS_LITE_EDITION
  ? React.lazy(() =>
      import('./components/OTPWaitingRadarBar').then((m) => ({
        default: m.OTPWaitingRadarBar,
      }))
    )
  : null;

const LazyAccountModal = React.lazy(() =>
  import('./components/AccountModal').then((m) => ({ default: m.AccountModal }))
);
const LazyCommandPalette = React.lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const LazySettingsModal = React.lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const LazyShareLinksModal = React.lazy(() =>
  import('./components/ShareLinksModal').then((m) => ({ default: m.ShareLinksModal }))
);
const LazyShortcutsModal = React.lazy(() =>
  import('./components/ShortcutsModal').then((m) => ({ default: m.ShortcutsModal }))
);
const LazyOTPDiagnoseModal = IS_LITE_EDITION
  ? React.lazy(() =>
      import('./components/OTPDiagnoseModal').then((m) => ({
        default: m.OTPDiagnoseModal,
      }))
    )
  : null;
const LazyUpdateModal = React.lazy(() =>
  import('./components/UpdateModal').then((m) => ({ default: m.UpdateModal }))
);
const LazyTelegramFolderModal = React.lazy(() =>
  import('./tg/TelegramFolderModal').then((m) => ({ default: m.TelegramFolderModal }))
);
const LazyClassicActionCenterPane = !IS_LITE_EDITION
  ? React.lazy(() =>
      import('./components/actions/ClassicActionCenterPane').then((m) => ({
        default: m.ClassicActionCenterPane,
      }))
    )
  : null;
const LazyActionSnoozePopover = !IS_LITE_EDITION
  ? React.lazy(() =>
      import('./components/actions/ActionSnoozePopover').then((m) => ({
        default: m.ActionSnoozePopover,
      }))
    )
  : null;
import { AnimatedFloatingPresence, useRetainedValue } from './hooks/useAnimeMotion';
import {
  clearWarmWorkbenchCache,
  invalidateWarmMessagesAndThreads,
  notifyBootDataReady,
  readWarmDefaultMessages,
  readWarmDefaultTGThreads,
  readWarmOverview,
  readWarmPresets,
} from './utils/workbenchWarmCache';
import { pickNeighborPrefetchIds } from './utils/mailSwitchState';
import {
  createByteBudgetedDetailCache,
  parseHostVisibilityEvent,
  reportHostDraftState,
} from './utils/byteBudgetLru';
import {
  computeSilentRefreshLimit,
  mergeSilentRefreshSnapshot,
  mergeUniquePage,
} from './utils/pagination';
import {
  isPaneResizing,
  runDirectSidebarCollapseFlip,
} from './utils/paneMotionCoordinator';
import {
  CLASSIC_LIST_WIDTH_KEY,
  CLASSIC_SIDEBAR_WIDTH_KEY,
  STORAGE_HARD_LIMITS,
  clearStoredPaneWidth,
  getClassicListBounds,
  getClassicSidebarBounds,
  readStoredPaneWidth,
  resolveEffectivePaneWidth,
  writeStoredPaneWidth,
} from './utils/paneResizeState';
import { useViewportResizeBudget } from './hooks/useViewportResizeBudget';
import {
  clearFocusMessageFromLocation,
  peekFocusMessageFromLocation,
  upsertAccountInList,
  useMailboxSSE,
  useWakeAutoSync,
} from './hooks/useMailboxSSE';
import { useI18n } from './i18n';
import { onHostNavigate, syncHostDraftState, syncHostRoute } from './platform/bridge';
import { buildClassicResumeRoute } from './utils/resumeRoute';
import { useTheme } from './theme';
import type { ComposeMode, ComposeUndoSnapshot } from './tg/TelegramComposeModal';
import {
  OFFICIAL_FEEDBACK_EMAIL,
  findBoundOfficialFeedbackAccount,
  isOfficialFeedbackEmail,
  pickFeedbackSenderAccountId,
} from './utils/officialFeedback';
import { findMatchingSavedSearch } from './utils/savedSearchMatch';
import {
  mergeSenderAccountIds,
  resolveContactMessageListFilter,
  resolveContactRetentionOnScopeChange,
  resolveSidebarDisplayCounts,
  shouldClearSelectedMessageOnScopeChange,
  type ClassicFilterChangeSource,
} from './utils/classicScope';
import {
  buildTaskTitleFromMessage,
  computeDefaultCalendarSlot,
  isActionCenterFilter,
  isActionFilter,
  subscribeActionsChanged,
} from './utils/actionsHelpers';
import { resolveClassicLayoutShortcutDigit } from './utils/classicLayoutPrefs';
import {
  isEditableEventTarget,
  matchGlobalMailShortcut,
  pickBestOTPMessageForShortcut,
} from './utils/mailShortcuts';
import { useClassicLayoutStyle } from './hooks/useClassicLayoutStyle';
import {
  readClassicDetailViewMode,
  readClassicThreadStyle,
  resolveClassicDetailContactTarget,
  writeClassicDetailViewMode,
  writeClassicThreadStyle,
  type ClassicContactDrillTarget,
  type ClassicDetailViewMode,
  type ClassicListViewMode,
  type ClassicThreadStyle,
} from './utils/classicContactView';
import { computeConversationKey } from './tg/tgUtils';

const LazyTelegramComposeModal = !IS_LITE_EDITION
  ? React.lazy(() =>
      import('./tg/TelegramComposeModal').then((m) => ({
        default: m.TelegramComposeModal,
      }))
    )
  : null;

const PAGE_SIZE = 60;
const MAX_SILENT_REFRESH_LIMIT = 200;

interface ActiveComposeConfig {
  open: boolean;
  mode: ComposeMode;
  defaultAccountId?: number;
  defaultTo?: string;
  initialCc?: string;
  initialSubject?: string;
  initialBody?: string;
  replyToMsgId?: number;
  forwardFromMsgId?: number;
  forwardedAttachmentsHint?: Attachment[];
  defaultIdentityId?: number;
  defaultFromEmail?: string;
  defaultFromName?: string;
  defaultReplyTo?: string;
}

interface DeleteUndoSnapshot {
  deletedId: number;
  summary: MessageSummary;
  // 批量删除扩展：一次性恢复全部已删邮件（向后兼容单封删除）
  deletedIds?: number[];
  summaries?: MessageSummary[];
}

interface AppProps {
  onNavigateTelegram?: (query?: string) => void;
}

export const App: React.FC<AppProps> = ({ onNavigateTelegram }) => {
  const { isEn, tr } = useI18n();
  const { themeMode, resolvedTheme, toggleQuickTheme } = useTheme();
  const {
    layoutStyle: classicLayoutStyle,
    setLayoutStyle: setClassicLayoutStyle,
  } = useClassicLayoutStyle();
  const isTriIslands = classicLayoutStyle === 'tri-islands';
  const initialWarmOverview = useMemo(() => readWarmOverview(), []);
  const initialWarmPresets = useMemo(() => readWarmPresets(), []);
  const initialWarmMessages = useMemo(() => readWarmDefaultMessages(), []);
  const initialWarmTG = useMemo(() => readWarmDefaultTGThreads(), []);

  const [counts, setCounts] = useState<OverviewCounts>(
    () =>
      initialWarmOverview?.counts ?? {
        total: 0,
        unread: 0,
        otp: 0,
        starred: 0,
      }
  );
  const [scopedOverview, setScopedOverview] = useState<{
    accountId: number;
    counts: OverviewCounts;
  } | null>(null);
  const [accounts, setAccounts] = useState<Account[]>(
    () => initialWarmOverview?.accounts ?? []
  );
  const [accountGroups, setAccountGroups] = useState<Record<string, string>>({});
  const [oauthBannerDismissed, setOauthBannerDismissed] = useState(false);
  const [presets, setPresets] = useState<ProviderPreset[]>(
    () => initialWarmPresets ?? []
  );

  const [selectedFilter, setSelectedFilter] = useState<MailFilter>('all');
  const [selectedAccountId, setSelectedAccountId] = useState<number>(0);
  /** 行动类数据（待办/日程/会议/稍后处理）外部刷新信号：SSE actions_changed 或任意本地行动变更后自增 */
  const [actionRefreshTick, setActionRefreshTick] = useState(0);
  const [snoozeModal, setSnoozeModal] = useState<{
    messageId: number;
    subject?: string;
    snoozedUntil?: number;
    note?: string;
  } | null>(null);
  const [customFolders, setCustomFolders] = useState<TGCustomFolder[]>(
    () => initialWarmTG?.response?.custom_folders ?? []
  );
  const [activeFolderId, setActiveFolderId] = useState<number>(0);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<TGCustomFolder | null>(null);
  const [initialFolderSenderKey, setInitialFolderSenderKey] = useState('');
  const [allKnownSenders, setAllKnownSenders] = useState<SenderThread[]>(
    () => initialWarmTG?.response?.senders ?? []
  );

  const [listViewMode, setListViewMode] = useState<ClassicListViewMode>('messages');
  const [contacts, setContacts] = useState<SenderThread[]>(
    () => initialWarmTG?.response?.senders ?? []
  );
  const [contactsTotal, setContactsTotal] = useState(
    () => initialWarmTG?.response?.total ?? 0
  );
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactsLoadingMore, setContactsLoadingMore] = useState(false);
  const [contactsExhausted, setContactsExhausted] = useState(() => {
    const warmSenders = initialWarmTG?.response?.senders;
    if (!warmSenders) return false;
    return (
      warmSenders.length < 120 ||
      warmSenders.length >= (initialWarmTG?.response?.total || 0)
    );
  });
  const contactsLoadingMoreRef = useRef(false);
  const contactsNextOffsetRef = useRef(
    initialWarmTG?.response?.senders?.length ?? 0
  );
  const contactsLoadedScopeRef = useRef<string>(
    initialWarmTG?.response?.senders?.length ? '0|0|all|time|' : ''
  );
  const [contactSortMode, setContactSortMode] = useState<
    'time' | 'unread_first' | 'volume'
  >('time');
  const [activeContact, setActiveContact] =
    useState<ClassicContactDrillTarget | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [searchSortMode, setSearchSortMode] = useState<'date' | 'relevance'>('date');
  const [searchError, setSearchError] = useState<string | null>(null);

  const [messages, setMessages] = useState<MessageSummary[]>(
    () => initialWarmMessages?.items ?? []
  );

  useEffect(() => {
    if (!IS_LITE_EDITION) return;
    let maxId = 0;
    for (const item of messages) {
      if (typeof item.id === 'number' && item.id > maxId) maxId = item.id;
    }
    if (maxId > 0) primeOTPRadarMessageBaseline(maxId);
  }, [messages]);
  const [totalMessages, setTotalMessages] = useState(
    () => initialWarmMessages?.total ?? 0
  );
  const [loadingList, setLoadingList] = useState(() => !initialWarmMessages);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const [listExhausted, setListExhausted] = useState(() =>
    Boolean(
      initialWarmMessages &&
        (initialWarmMessages.items.length < PAGE_SIZE ||
          initialWarmMessages.items.length >= initialWarmMessages.total)
    )
  );
  const loadingMoreRef = useRef(false);
  const nextOffsetFloorRef = useRef(initialWarmMessages?.items.length ?? 0);
  const messagesLoadedScopeRef = useRef<string>(
    initialWarmMessages ? '0|0||all|' : ''
  );
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingAccountId, setSyncingAccountId] = useState<number | null>(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const [selectedMessageId, setSelectedMessageId] = useState<number | null>(() => {
    const initial = peekFocusMessageFromLocation();
    return typeof initial === 'number' && initial > 0 ? initial : null;
  });
  const selectedMessageIdRef = useRef<number | null>(selectedMessageId);
  selectedMessageIdRef.current = selectedMessageId;
  const [highlightedMessageId, setHighlightedMessageId] = useState<number | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [detail, setDetail] = useState<MessageDetailType | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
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
  const [detailViewMode, setDetailViewMode] = useState<ClassicDetailViewMode>(
    () => readClassicDetailViewMode()
  );
  const [threadStyle, setThreadStyle] = useState<ClassicThreadStyle>(() =>
    readClassicThreadStyle()
  );
  const [threadFocusNonce, setThreadFocusNonce] = useState(0);
  const [threadRefreshToken, setThreadRefreshToken] = useState(0);

  const detailContactTargetRef = useRef<ClassicContactDrillTarget | null>(null);
  const detailViewModeRef = useRef<ClassicDetailViewMode>(detailViewMode);
  detailViewModeRef.current = detailViewMode;
  const singleAnchorSeqRef = useRef<number>(0);
  const handleSelectMessageRef = useRef<
    ((msg: MessageSummary) => Promise<void> | void) | null
  >(null);

  const handleChangeDetailViewMode = useCallback((mode: ClassicDetailViewMode) => {
    const anchorSeq = ++singleAnchorSeqRef.current;
    detailViewModeRef.current = mode;
    setDetailViewMode(mode);
    writeClassicDetailViewMode(mode);
    // 聚合 → 单封无缝锚定：若尚未选中当前联系人的具体单封，自动加载其最新一封邮件，杜绝空白页或错显旧联系人
    if (mode === 'single') {
      const target = detailContactTargetRef.current;
      const curDetail = detailRef.current;
      const curKey = curDetail
        ? (
            curDetail.sender_key ||
            computeConversationKey(
              curDetail.direction,
              curDetail.from_address,
              curDetail.from_name,
              curDetail.to_address
            )
          )
            .trim()
            .toLowerCase()
        : '';
      const hasMatchingSingle =
        Boolean(selectedMessageIdRef.current) &&
        Boolean(curDetail) &&
        (!target || curKey === target.senderKey.trim().toLowerCase());
      if (!hasMatchingSingle && target?.senderKey) {
        const cur = filterRef.current;
        const targetKey = target.senderKey.trim().toLowerCase();
        const effectiveFilter = resolveContactMessageListFilter(
          true,
          cur.selectedFilter
        );
        const [loadedAccountRaw = '', , , loadedFilter = ''] =
          messagesLoadedScopeRef.current.split('|');
        const loadedScopeMatches =
          cur.listViewMode === 'messages' &&
          Number(loadedAccountRaw) === cur.selectedAccountId &&
          loadedFilter === effectiveFilter;
        const localMatch = loadedScopeMatches
          ? messagesRef.current.find((m) => {
              if (cur.selectedAccountId > 0 && m.account_id !== cur.selectedAccountId) {
                return false;
              }
              const mk = (
                m.sender_key ||
                computeConversationKey(
                  m.direction,
                  m.from_address,
                  m.from_name,
                  m.to_address
                )
              )
                .trim()
                .toLowerCase();
              return mk === targetKey;
            })
          : undefined;
        if (localMatch) {
          void handleSelectMessageRef.current?.(localMatch);
        } else {
          const reqAccountId = cur.selectedAccountId;
          void api
            .listMessages({
              account_id: reqAccountId,
              sender_key: targetKey,
              filter: effectiveFilter,
              limit: 1,
              offset: 0,
            })
            .then((res) => {
              if (
                anchorSeq !== singleAnchorSeqRef.current ||
                detailViewModeRef.current !== 'single' ||
                filterRef.current.selectedAccountId !== reqAccountId
              ) {
                return;
              }
              const latestTargetKey =
                detailContactTargetRef.current?.senderKey?.trim().toLowerCase() || '';
              if (latestTargetKey !== targetKey) {
                return;
              }
              const first = res.items?.[0];
              if (first) {
                void handleSelectMessageRef.current?.(first);
              }
            })
            .catch(() => null);
        }
      }
    }
  }, []);

  const handleChangeThreadStyle = useCallback((style: ClassicThreadStyle) => {
    setThreadStyle(style);
    writeClassicThreadStyle(style);
  }, []);

  const { viewportWidth, isMacWindowed } = useViewportResizeBudget();
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mh_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const sidebarCollapsedRef = useRef<boolean>(sidebarCollapsed);
  const sidebarCollapsedStateRef = useRef<boolean>(sidebarCollapsed);
  sidebarCollapsedStateRef.current = sidebarCollapsed;
  const [sidebarPreferredWidth, setSidebarPreferredWidth] = useState<number | null>(() =>
    readStoredPaneWidth(CLASSIC_SIDEBAR_WIDTH_KEY, STORAGE_HARD_LIMITS.classicSidebar)
  );
  const [listPreferredWidth, setListPreferredWidth] = useState<number | null>(() =>
    readStoredPaneWidth(CLASSIC_LIST_WIDTH_KEY, STORAGE_HARD_LIMITS.classicList)
  );

  const sidebarBounds = useMemo(
    () => getClassicSidebarBounds({ viewportWidth, isMacWindowed }),
    [viewportWidth, isMacWindowed]
  );
  const effectiveSidebarWidth = resolveEffectivePaneWidth(
    sidebarPreferredWidth,
    sidebarBounds
  );
  const effectiveLeftFootprint = sidebarCollapsed
    ? sidebarBounds.railWidth ?? 64
    : effectiveSidebarWidth;

  const listBounds = useMemo(
    () => getClassicListBounds({ viewportWidth, effectiveLeftFootprint }),
    [viewportWidth, effectiveLeftFootprint]
  );
  const listWidth = resolveEffectivePaneWidth(listPreferredWidth, listBounds);

  const handleChangeSidebarWidth = useCallback(
    (nextWidth: number | null, commit: boolean) => {
      setSidebarPreferredWidth(nextWidth);
      if (!commit) return;
      if (nextWidth === null) {
        clearStoredPaneWidth(CLASSIC_SIDEBAR_WIDTH_KEY);
      } else {
        writeStoredPaneWidth(CLASSIC_SIDEBAR_WIDTH_KEY, nextWidth);
      }
    },
    []
  );

  const handleChangeListWidth = useCallback(
    (nextWidth: number | null, commit: boolean) => {
      setListPreferredWidth(nextWidth);
      if (!commit) return;
      if (nextWidth === null) {
        clearStoredPaneWidth(CLASSIC_LIST_WIDTH_KEY);
      } else {
        writeStoredPaneWidth(CLASSIC_LIST_WIDTH_KEY, nextWidth);
      }
    },
    []
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileReading, setMobileReading] = useState(false);

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [accountModalTab, setAccountModalTab] =
    useState<AccountModalTab>('single');
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [shareLinksOpen, setShareLinksOpen] = useState(false);
  const [shareLinksAccountId, setShareLinksAccountId] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [sseConnected, setSseConnected] = useState(false);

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

  const [composeConfig, setComposeConfig] = useState<ActiveComposeConfig>({
    open: false,
    mode: 'compose',
  });
  const [composeDirty, setComposeDirty] = useState(false);
  const [composeChunkMounted, setComposeChunkMounted] = useState(false);
  if (composeConfig.open && !composeChunkMounted) {
    setComposeChunkMounted(true);
  }
  const [deleteUndo, setDeleteUndo] = useState<DeleteUndoSnapshot | null>(null);
  const deleteUndoRef = useRef<DeleteUndoSnapshot | null>(null);
  deleteUndoRef.current = deleteUndo;
  const [batchPrefUndo, setBatchPrefUndo] = useState<{
    senderKeys: string[];
    undoAction: TGPrefAction;
    label: string;
  } | null>(null);
  const pendingDeletesRef = useRef<Map<number, Promise<unknown>>>(new Map());
  const [sentToast, setSentToast] = useState<string | null>(null);
  const [restoredUndoSnapshot, setRestoredUndoSnapshot] =
    useState<ComposeUndoSnapshot | null>(null);

  // 写信弹窗打开期间监听输入/变更事件，识别未保存草稿；关闭后立即复位
  useEffect(() => {
    if (!composeConfig.open) {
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
  }, [composeConfig.open]);

  const hasInitialComposeDraft = Boolean(
    composeConfig.mode !== 'compose' ||
      composeConfig.initialBody?.trim() ||
      composeConfig.initialSubject?.trim() ||
      composeConfig.initialCc?.trim() ||
      composeConfig.defaultTo?.trim() ||
      (composeConfig.forwardedAttachmentsHint &&
        composeConfig.forwardedAttachmentsHint.length > 0) ||
      composeConfig.replyToMsgId ||
      composeConfig.forwardFromMsgId ||
      restoredUndoSnapshot?.body?.trim() ||
      restoredUndoSnapshot?.subject?.trim() ||
      restoredUndoSnapshot?.to?.trim() ||
      restoredUndoSnapshot?.cc?.trim() ||
      restoredUndoSnapshot?.bcc?.trim() ||
      (restoredUndoSnapshot?.files && restoredUndoSnapshot.files.length > 0)
  );
  const hasUnsavedComposeDraft = Boolean(
    composeConfig.open && (composeDirty || hasInitialComposeDraft)
  );

  // 宿主路由同步带上当前选中的邮件 id，关窗卸载或休眠后重开能重新打开同一封邮件
  const classicResumeRoute = buildClassicResumeRoute(selectedMessageId);

  useEffect(() => {
    syncHostRoute(classicResumeRoute);
  }, [classicResumeRoute]);

  useEffect(() => {
    syncHostDraftState(hasUnsavedComposeDraft);
    reportHostDraftState({
      hasUnsavedDraft: hasUnsavedComposeDraft,
      route: '/',
    });
  }, [hasUnsavedComposeDraft]);

  useEffect(() => {
    return () => {
      syncHostDraftState(false);
      reportHostDraftState({ hasUnsavedDraft: false, route: '/' });
    };
  }, []);
  const [outboxToast, setOutboxToast] = useState<{
    id: number;
    message: string;
    snapshot: ComposeUndoSnapshot | null;
  } | null>(null);
  const retainedDeleteUndo = useRetainedValue(deleteUndo);
  const retainedBatchPrefUndo = useRetainedValue(batchPrefUndo);
  const retainedSentToast = useRetainedValue(sentToast);
  const retainedOutboxToast = useRetainedValue(outboxToast);

  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const batchPrefUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sentToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outboxToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outboxToastIdRef = useRef<number | null>(null);

  const clearOutboxToastTimer = useCallback(() => {
    if (outboxToastTimerRef.current) {
      clearTimeout(outboxToastTimerRef.current);
      outboxToastTimerRef.current = null;
    }
  }, []);

  const showSentToast = useCallback((text: string, durationMs = 3200) => {
    if (sentToastTimerRef.current) clearTimeout(sentToastTimerRef.current);
    setSentToast(text);
    sentToastTimerRef.current = setTimeout(() => {
      sentToastTimerRef.current = null;
      setSentToast(null);
    }, durationMs);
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

  const handleComposeSentRef = useRef<() => void>(() => {});

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      if (batchPrefUndoTimerRef.current) clearTimeout(batchPrefUndoTimerRef.current);
      if (sentToastTimerRef.current) clearTimeout(sentToastTimerRef.current);
      if (outboxToastTimerRef.current) clearTimeout(outboxToastTimerRef.current);
    };
  }, []);

  const filterRef = useRef({
    selectedFilter,
    selectedAccountId,
    activeFolderId,
    activeContact,
    listViewMode,
    contactSortMode,
    debouncedSearch,
  });
  filterRef.current = {
    selectedFilter,
    selectedAccountId,
    activeFolderId,
    activeContact,
    listViewMode,
    contactSortMode,
    debouncedSearch,
  };
  const accountsRef = useRef<Account[]>(accounts);
  accountsRef.current = accounts;
  const detailRef = useRef<MessageDetailType | null>(detail);
  detailRef.current = detail;
  const authoritativeSenderAccountsRef = useRef<Map<string, number[]>>(
    (() => {
      const m = new Map<string, number[]>();
      const warm = initialWarmTG?.response?.senders;
      if (Array.isArray(warm)) {
        for (const s of warm) {
          const key = s.sender_key.trim().toLowerCase();
          if (!key) continue;
          const ids = mergeSenderAccountIds({
            incomingIds: s.account_ids,
            fallbackAccountId: s.last_account_id,
            replaceAuthoritative: true,
          });
          if (ids.length > 0) m.set(key, ids);
        }
      }
      return m;
    })()
  );
  const contactRetentionVerifySeqRef = useRef(0);

  const getLiveDesktopSidebarCollapsed = useCallback(() => {
    if (typeof document !== 'undefined') {
      const shellEl = document.querySelector<HTMLElement>('.classic-sidebar-shell');
      if (shellEl && (shellEl.dataset.collapsed === '1' || shellEl.dataset.collapsed === '0')) {
        return shellEl.dataset.collapsed === '1';
      }
    }
    return sidebarCollapsedRef.current;
  }, []);

  const toggleDesktopSidebar = useCallback((collapsed: boolean) => {
    const domCollapsed = getLiveDesktopSidebarCollapsed();
    if (
      sidebarCollapsedRef.current === collapsed &&
      domCollapsed === collapsed &&
      sidebarCollapsedStateRef.current === collapsed &&
      !isPaneResizing()
    ) {
      return;
    }
    sidebarCollapsedRef.current = collapsed;
    setTimeout(() => {
      try {
        localStorage.setItem('mh_sidebar_collapsed', collapsed ? '1' : '0');
      } catch {
        // ignore
      }
    }, 0);
    runDirectSidebarCollapseFlip({
      shellSelector: '.classic-sidebar-shell',
      nextCollapsed: collapsed,
      durationMs: 270,
      side: 'left',
      onCommitReactState: (finalCollapsed) => {
        if (sidebarCollapsedRef.current === finalCollapsed) {
          startTransition(() => {
            setSidebarCollapsed(finalCollapsed);
          });
        }
      },
    });
  }, [getLiveDesktopSidebarCollapsed]);

  const loadAccountGroups = useCallback(async () => {
    if (!IS_LITE_EDITION) return;
    try {
      const res = await api.getSettings();
      setAccountGroups(res.settings?.account_groups || {});
      window.dispatchEvent(new Event('mh:account-groups-changed'));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!IS_LITE_EDITION) return;
    void loadAccountGroups();
  }, [loadAccountGroups]);

  const overviewReqSeqRef = useRef(0);
  const loadOverview = useCallback(async (overrideAccountId?: number) => {
    const targetAccountId =
      typeof overrideAccountId === 'number'
        ? overrideAccountId
        : filterRef.current.selectedAccountId;
    const seq = ++overviewReqSeqRef.current;
    try {
      const data = await api.getOverview(targetAccountId);
      if (seq !== overviewReqSeqRef.current) return;
      setCounts(data.counts);
      setAccounts(data.accounts);
      if (
        targetAccountId > 0 &&
        data.scoped_counts &&
        data.scoped_account_id === targetAccountId
      ) {
        setScopedOverview({
          accountId: targetAccountId,
          counts: data.scoped_counts,
        });
      } else if (targetAccountId <= 0) {
        setScopedOverview(null);
      }
    } catch (err) {
      if (
        seq === overviewReqSeqRef.current &&
        err instanceof ApiRequestError &&
        err.status === 401
      ) {
        clearWarmWorkbenchCache();
        setAccounts([]);
        setScopedOverview(null);
        setCounts({ total: 0, unread: 0, otp: 0, starred: 0 });
      }
    }
  }, []);

  const listReqSeqRef = useRef(0);
  const detailReqSeqRef = useRef(0);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const detailCacheRef = useRef(
    createByteBudgetedDetailCache<MessageDetailType>({
      maxEntries: 40,
      maxBytes: 8 * 1024 * 1024,
    })
  );
  const activeClassicScopeKeyRef = useRef<string | null>(null);
  const neighborPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  useEffect(() => {
    return () => {
      if (neighborPrefetchTimerRef.current) {
        clearTimeout(neighborPrefetchTimerRef.current);
      }
    };
  }, []);

  const prefetchMessageDetail = useCallback((id: number) => {
    if (!id || id <= 0) return;
    if (detailCacheRef.current.get(id)) return;
    void detailCacheRef.current
      .fetchOrReuse(id, (targetId) => api.getMessage(targetId, false))
      .catch(() => null);
  }, []);

  const handlePrefetchSummary = useCallback(
    (msg: MessageSummary) => {
      prefetchMessageDetail(msg.id);
    },
    [prefetchMessageDetail]
  );

  const mergeKnownSenders = useCallback(
    (
      incoming: SenderThread[],
      opts?: { isGlobalSnapshot?: boolean }
    ) => {
      if (incoming.length === 0) return;
      const isGlobalSnapshot = Boolean(opts?.isGlobalSnapshot);
      const authMap = authoritativeSenderAccountsRef.current;
      for (const s of incoming) {
        const key = s.sender_key.trim().toLowerCase();
        if (!key) continue;
        const prevIds = authMap.get(key);
        const nextIds = mergeSenderAccountIds({
          prevIds,
          incomingIds: s.account_ids,
          fallbackAccountId: s.last_account_id,
          replaceAuthoritative: isGlobalSnapshot,
        });
        if (isGlobalSnapshot && nextIds.length > 0) {
          authMap.set(key, nextIds);
        } else if (prevIds && nextIds.length > prevIds.length) {
          authMap.set(key, nextIds);
        }
      }
      setAllKnownSenders((prev) => {
        const map = new Map<string, SenderThread>();
        for (const p of prev) map.set(p.sender_key.trim().toLowerCase(), p);
        for (const s of incoming) {
          const key = s.sender_key.trim().toLowerCase();
          if (!key) continue;
          const existing = map.get(key);
          const mergedAccountIds = mergeSenderAccountIds({
            prevIds: existing?.account_ids,
            incomingIds: s.account_ids,
            fallbackAccountId: s.last_account_id,
            replaceAuthoritative: isGlobalSnapshot,
          });
          map.set(key, {
            ...existing,
            ...s,
            account_ids:
              mergedAccountIds.length > 0
                ? mergedAccountIds
                : s.account_ids ?? existing?.account_ids,
            account_count: Math.max(
              mergedAccountIds.length,
              s.account_count || 0,
              isGlobalSnapshot ? 0 : existing?.account_count || 0
            ),
          });
        }
        return Array.from(map.values());
      });
    },
    []
  );

  const foldersReqSeqRef = useRef(0);
  const loadFolders = useCallback(async (overrideAccountId?: number) => {
    const targetAccId =
      typeof overrideAccountId === 'number'
        ? overrideAccountId
        : filterRef.current.selectedAccountId;
    const seq = ++foldersReqSeqRef.current;
    try {
      const res = await api.listTGFolders(targetAccId);
      if (seq !== foldersReqSeqRef.current) return;
      const list = Array.isArray(res?.folders) ? res.folders : [];
      setCustomFolders(list);
      setActiveFolderId((prev) =>
        prev > 0 && !list.some((f) => f.id === prev) ? 0 : prev
      );
    } catch {
      // ignore
    }
  }, []);

  const contactsReqSeqRef = useRef(0);
  const contactsRef = useRef(contacts);
  contactsRef.current = contacts;
  const loadContacts = useCallback(
    async (resetOffset = true, silent = false) => {
      if (!resetOffset && contactsLoadingMoreRef.current) return;
      const seq = ++contactsReqSeqRef.current;
      const CONTACTS_PAGE = 120;
      const MAX_CONTACTS_SILENT_REFRESH_LIMIT = 300;
      if (resetOffset) {
        contactsLoadingMoreRef.current = false;
        setContactsLoadingMore(false);
        if (!silent) {
          setContactsLoading(true);
          setContactsExhausted(false);
          contactsNextOffsetRef.current = 0;
        }
      } else {
        contactsLoadingMoreRef.current = true;
        setContactsLoadingMore(true);
      }

      try {
        const offset = resetOffset
          ? 0
          : Math.max(contactsNextOffsetRef.current, contactsRef.current.length);
        const requestLimit =
          resetOffset && silent
            ? computeSilentRefreshLimit(
                contactsRef.current.length,
                CONTACTS_PAGE,
                MAX_CONTACTS_SILENT_REFRESH_LIMIT
              )
            : CONTACTS_PAGE;
        const mappedFilter =
          selectedFilter === 'unread' ||
          selectedFilter === 'otp' ||
          selectedFilter === 'starred'
            ? selectedFilter
            : 'all';
        const scopeKey = `${selectedAccountId}|${activeFolderId}|${mappedFilter}|${contactSortMode}|${debouncedSearch}`;
        const res = await api.listTGThreads({
          mode: 'sender',
          account_id: selectedAccountId,
          folder_id: activeFolderId,
          category: 'all',
          filter: mappedFilter,
          sort: contactSortMode,
          search: debouncedSearch,
          limit: requestLimit,
          offset,
        });
        if (seq !== contactsReqSeqRef.current) return;
        setSearchError(null);
        const incoming = res.senders || [];
        mergeKnownSenders(incoming, {
          isGlobalSnapshot:
            selectedAccountId === 0 &&
            activeFolderId === 0 &&
            mappedFilter === 'all' &&
            !debouncedSearch,
        });
        if (Array.isArray(res.custom_folders)) {
          setCustomFolders(res.custom_folders);
        }
        const totalCount = res.total || 0;
        contactsLoadedScopeRef.current = scopeKey;
        setContactsTotal(totalCount);
        if (resetOffset) {
          if (silent) {
            const mergedSnap = mergeSilentRefreshSnapshot({
              prev: contactsRef.current,
              freshHead: incoming,
              total: totalCount,
              pageSize: CONTACTS_PAGE,
              requestedLimit: requestLimit,
              maxBackendLimit: MAX_CONTACTS_SILENT_REFRESH_LIMIT,
              getKey: (s) => s.sender_key.trim().toLowerCase(),
            });
            contactsNextOffsetRef.current = mergedSnap.nextOffset;
            setContactsExhausted(mergedSnap.exhausted);
            const prevList = contactsRef.current;
            const nextList = mergedSnap.items;
            const unchanged =
              prevList.length === nextList.length &&
              prevList.every((item, idx) => {
                const next = nextList[idx];
                return (
                  item.sender_key === next.sender_key &&
                  item.unread_count === next.unread_count &&
                  item.total_count === next.total_count &&
                  item.last_received_at === next.last_received_at &&
                  item.last_subject === next.last_subject &&
                  item.is_pinned === next.is_pinned &&
                  item.is_muted === next.is_muted &&
                  item.is_blocked === next.is_blocked
                );
              });
            if (!unchanged) {
              setContacts(nextList);
            }
          } else {
            contactsNextOffsetRef.current = incoming.length;
            setContactsExhausted(
              incoming.length < CONTACTS_PAGE || incoming.length >= totalCount
            );
            setContacts(incoming);
          }
        } else {
          const seen = new Set(contactsRef.current.map((s) => s.sender_key));
          const appended = [
            ...contactsRef.current,
            ...incoming.filter((s) => !seen.has(s.sender_key)),
          ];
          contactsNextOffsetRef.current = offset + incoming.length;
          setContactsExhausted(
            incoming.length < CONTACTS_PAGE || appended.length >= (res.total || 0)
          );
          setContacts(appended);
        }
      } catch (err) {
        if (seq === contactsReqSeqRef.current && debouncedSearch) {
          if (err instanceof ApiRequestError) {
            setSearchError(err.message);
          }
        }
      } finally {
        if (seq === contactsReqSeqRef.current) {
          if (resetOffset) {
            setContactsLoading(false);
            notifyBootDataReady();
          } else {
            contactsLoadingMoreRef.current = false;
            setContactsLoadingMore(false);
          }
        }
      }
    },
    [
      selectedAccountId,
      activeFolderId,
      selectedFilter,
      contactSortMode,
      debouncedSearch,
      mergeKnownSenders,
    ]
  );

  const loadContactsRef = useRef(loadContacts);
  loadContactsRef.current = loadContacts;

  const handleLoadMoreContacts = useCallback(() => {
    if (contactsLoading || contactsLoadingMoreRef.current || contactsExhausted) return;
    if (contactsRef.current.length >= contactsTotal) return;
    void loadContacts(false, false);
  }, [contactsLoading, contactsExhausted, contactsTotal, loadContacts]);

  const hasWarmBootSnapshotRef = useRef(Boolean(initialWarmMessages));

  const loadMessages = useCallback(
    async (resetOffset = true, currentLen = 0, silent = false) => {
      if (!IS_LITE_EDITION && isActionCenterFilter(selectedFilter)) {
        // 行动中心（待办/日程/会议）接管中栏时不请求邮件列表
        listReqSeqRef.current += 1;
        loadingMoreRef.current = false;
        messagesRef.current = [];
        setMessages([]);
        setTotalMessages(0);
        setLoadingList(false);
        setLoadingMore(false);
        return;
      }
      if (!resetOffset && loadingMoreRef.current) return;
      const seq = ++listReqSeqRef.current;
      if (resetOffset) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
        setLoadMoreFailed(false);
        if (!silent) {
          setLoadingList(true);
          setListExhausted(false);
          nextOffsetFloorRef.current = 0;
        }
      } else {
        loadingMoreRef.current = true;
        setLoadingMore(true);
        setLoadMoreFailed(false);
      }

      try {
        const offset = resetOffset
          ? 0
          : Math.max(nextOffsetFloorRef.current, currentLen);
        const requestLimit =
          resetOffset && silent
            ? computeSilentRefreshLimit(
                messagesRef.current.length,
                PAGE_SIZE,
                MAX_SILENT_REFRESH_LIMIT
              )
            : PAGE_SIZE;

        const scopedContact = listViewMode === 'contacts' ? null : activeContact;
        const effectiveFilter = resolveContactMessageListFilter(
          Boolean(scopedContact),
          selectedFilter
        );
        const msgScopeKey = `${selectedAccountId}|${
          scopedContact ? 0 : activeFolderId
        }|${scopedContact?.senderKey || ''}|${effectiveFilter}|${debouncedSearch}|${
          debouncedSearch ? searchSortMode : 'date'
        }`;
        const res = await api.listMessages({
          account_id: selectedAccountId,
          folder_id: scopedContact ? undefined : activeFolderId,
          sender_key: scopedContact?.senderKey,
          filter: effectiveFilter,
          search: debouncedSearch,
          sort: debouncedSearch ? searchSortMode : 'date',
          limit: requestLimit,
          offset,
        });
        if (seq !== listReqSeqRef.current) return;
        setSearchError(null);
        hasWarmBootSnapshotRef.current = false;
        messagesLoadedScopeRef.current = msgScopeKey;
        setTotalMessages(res.total);

        if (resetOffset) {
          if (silent) {
            const deletingIds =
              pendingDeletesRef.current.size > 0
                ? new Set<number>(pendingDeletesRef.current.keys())
                : undefined;
            const mergedSnap = mergeSilentRefreshSnapshot({
              prev: messagesRef.current,
              freshHead: res.items,
              total: res.total,
              pageSize: PAGE_SIZE,
              requestedLimit: requestLimit,
              maxBackendLimit: MAX_SILENT_REFRESH_LIMIT,
              getKey: (m) => m.id,
              excludeKeys: deletingIds,
            });
            nextOffsetFloorRef.current = mergedSnap.nextOffset;
            setListExhausted(mergedSnap.exhausted);
            const prevList = messagesRef.current;
            const nextList = mergedSnap.items;
            const unchanged =
              prevList.length === nextList.length &&
              prevList.every((item, idx) => {
                const next = nextList[idx];
                return (
                  item.id === next.id &&
                  item.is_read === next.is_read &&
                  item.is_starred === next.is_starred &&
                  item.received_at === next.received_at &&
                  item.subject === next.subject &&
                  item.otp_code === next.otp_code
                );
              });
            if (!unchanged) {
              setMessages(nextList);
            }
          } else {
            nextOffsetFloorRef.current = res.items.length;
            setListExhausted(
              res.items.length < PAGE_SIZE || res.items.length >= res.total
            );
            setMessages(res.items);
            for (const topItem of res.items.slice(0, 3)) {
              prefetchMessageDetail(topItem.id);
            }
          }
        } else {
          const merged = mergeUniquePage({
            prev: messagesRef.current,
            incoming: res.items,
            requestOffset: offset,
            total: res.total,
            pageSize: PAGE_SIZE,
            getKey: (m) => m.id,
          });
          nextOffsetFloorRef.current = merged.nextOffset;
          setListExhausted(merged.exhausted);
          setMessages(merged.items);
        }
      } catch (err) {
        if (seq === listReqSeqRef.current) {
          if (err instanceof ApiRequestError && err.status === 401) {
            hasWarmBootSnapshotRef.current = false;
            clearWarmWorkbenchCache();
            setMessages([]);
            setTotalMessages(0);
            setListExhausted(true);
            nextOffsetFloorRef.current = 0;
          } else if (err instanceof ApiRequestError && debouncedSearch) {
            setSearchError(err.message);
          } else if (!resetOffset) {
            setLoadMoreFailed(true);
          }
        }
      } finally {
        if (seq === listReqSeqRef.current) {
          if (resetOffset) {
            setLoadingList(false);
            notifyBootDataReady();
          } else {
            loadingMoreRef.current = false;
            setLoadingMore(false);
          }
        }
      }
    },
    [
      selectedAccountId,
      activeFolderId,
      listViewMode,
      activeContact,
      selectedFilter,
      debouncedSearch,
      searchSortMode,
      prefetchMessageDetail,
    ]
  );

  const handleLoadMoreMessages = useCallback(
    (manual = false) => {
      if (!manual && loadMoreFailed) return;
      if (loadingList || loadingMoreRef.current || listExhausted) return;
      if (messagesRef.current.length >= totalMessages) return;
      void loadMessages(false, messagesRef.current.length);
    },
    [loadMoreFailed, loadingList, listExhausted, totalMessages, loadMessages]
  );

  const loadMessagesRef = useRef(loadMessages);
  loadMessagesRef.current = loadMessages;

  useEffect(() => {
    api.getPresets().then(setPresets).catch(() => null);
    // 预加载常用联系人状态（用于右键菜单置顶/静音/封数/文件夹命中状态提示，并顺手预热默认作用域联系人列表实现首次切换 0ms 瞬开）
    api
      .listTGThreads({ mode: 'sender', limit: 120, offset: 0 })
      .then((res) => {
        if (res.senders) {
          mergeKnownSenders(res.senders, { isGlobalSnapshot: true });
          if (
            contactsReqSeqRef.current === 0 &&
            (!contactsLoadedScopeRef.current ||
              contactsLoadedScopeRef.current === '0|0|all|time|')
          ) {
            const totalCount = res.total || res.senders.length;
            contactsLoadedScopeRef.current = '0|0|all|time|';
            contactsNextOffsetRef.current = res.senders.length;
            setContactsTotal(totalCount);
            setContactsExhausted(
              res.senders.length < 120 || res.senders.length >= totalCount
            );
            setContacts(res.senders);
          }
        }
        if (Array.isArray(res.custom_folders)) setCustomFolders(res.custom_folders);
      })
      .catch(() => null);
  }, [mergeKnownSenders]);

  useEffect(() => {
    if (selectedAccountId <= 0) {
      setScopedOverview(null);
    }
    void loadOverview(selectedAccountId);
    void loadFolders(selectedAccountId);
  }, [selectedAccountId, loadOverview, loadFolders]);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      setSearchError(null);
      return;
    }
    const t = setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, 200);
    return () => clearTimeout(t);
  }, [searchInput]);

  const handleCommitSearch = useCallback((raw: string) => {
    const trimmed = raw.trim();
    setSearchInput(raw);
    setDebouncedSearch(trimmed);
  }, []);

  useEffect(() => {
    if (listViewMode === 'contacts') {
      const mappedFilter =
        selectedFilter === 'unread' ||
        selectedFilter === 'otp' ||
        selectedFilter === 'starred'
          ? selectedFilter
          : 'all';
      const scopeKey = `${selectedAccountId}|${activeFolderId}|${mappedFilter}|${contactSortMode}|${debouncedSearch}`;
      const canReuseCached =
        contactsLoadedScopeRef.current === scopeKey &&
        contactsRef.current.length > 0;
      void loadContacts(true, canReuseCached);
    }
  }, [
    loadContacts,
    listViewMode,
    selectedAccountId,
    activeFolderId,
    selectedFilter,
    contactSortMode,
    debouncedSearch,
  ]);

  useEffect(() => {
    if (listViewMode !== 'contacts') {
      const isDefaultScope =
        selectedAccountId === 0 &&
        activeFolderId === 0 &&
        !activeContact &&
        selectedFilter === 'all' &&
        !debouncedSearch;
      if (!isDefaultScope) {
        hasWarmBootSnapshotRef.current = false;
      }
      const effectiveFilter = resolveContactMessageListFilter(
        Boolean(activeContact),
        selectedFilter
      );
      const msgScopeKey = `${selectedAccountId}|${
        activeContact ? 0 : activeFolderId
      }|${activeContact?.senderKey || ''}|${effectiveFilter}|${debouncedSearch}|${
        debouncedSearch ? searchSortMode : 'date'
      }`;
      const canReuseCached =
        messagesLoadedScopeRef.current === msgScopeKey &&
        messagesRef.current.length > 0;
      const useSilent =
        canReuseCached || (hasWarmBootSnapshotRef.current && isDefaultScope);
      void loadMessages(true, 0, useSilent);
    }
  }, [
    loadMessages,
    listViewMode,
    selectedAccountId,
    activeFolderId,
    activeContact,
    selectedFilter,
    debouncedSearch,
    searchSortMode,
  ]);

  const historyRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  useEffect(() => {
    return () => {
      if (historyRefreshTimerRef.current) {
        clearTimeout(historyRefreshTimerRef.current);
      }
    };
  }, []);

  // 监听 SSE actions_changed：实时刷新概览计数、当前行动面板与稍后处理列表
  const handleActionDataChanged = useCallback(() => {
    setActionRefreshTick((t) => t + 1);
    void loadOverview(filterRef.current.selectedAccountId);
  }, [loadOverview]);
  useEffect(() => {
    if (IS_LITE_EDITION) return;
    return subscribeActionsChanged(() => {
      setActionRefreshTick((t) => t + 1);
      void loadOverview(filterRef.current.selectedAccountId);
      if (filterRef.current.selectedFilter === 'snoozed') {
        void loadMessagesRef.current(true, 0, true).catch(() => null);
      }
    });
  }, [loadOverview]);

  useMailboxSSE({
    onConnectionChange: setSseConnected,
    onReconnect: () => {
      clearWarmWorkbenchCache();
      detailCacheRef.current.clear();
      clearClassicThreadCache();
      contactsLoadedScopeRef.current = '';
      messagesLoadedScopeRef.current = '';
      setThreadRefreshToken((t) => t + 1);
      void loadOverview(filterRef.current.selectedAccountId);
      if (filterRef.current.listViewMode === 'contacts') {
        loadContactsRef.current(true, true).catch(() => null);
      } else {
        loadMessagesRef.current(true, 0, true).catch(() => null);
      }
    },
    onOverviewCounts: (nextGlobalCounts) => {
      setCounts(nextGlobalCounts);
      if (filterRef.current.selectedAccountId > 0) {
        void loadOverview(filterRef.current.selectedAccountId);
      }
    },
    onAccountUpdated: (updated) => {
      setAccounts((prev) => upsertAccountInList(prev, updated));
    },
    onAccountDeleted: (delId) => {
      clearWarmWorkbenchCache();
      detailCacheRef.current.clear();
      clearClassicThreadCache();
      setAccounts((prev) => prev.filter((a) => a.id !== delId));
      setSelectedAccountId((prev) => (prev === delId ? 0 : prev));
      setMessages((prev) => prev.filter((m) => m.account_id !== delId));
      setDetail((prev) => {
        if (prev && prev.account_id === delId) {
          setSelectedMessageId(null);
          return null;
        }
        return prev;
      });
      setThreadRefreshToken((t) => t + 1);
      void loadOverview(
        filterRef.current.selectedAccountId === delId
          ? 0
          : filterRef.current.selectedAccountId
      );
      loadMessagesRef.current(true, 0, true).catch(() => null);
    },
    onAccountsReordered: (orderedIds) => {
      setAccounts((prev) => applyAccountOrder(prev, orderedIds));
    },
    onHistorySyncProgress: (payload) => {
      const cur = filterRef.current;
      const accId = Number(payload.account_id || 0);
      if (cur.selectedAccountId === 0 || cur.selectedAccountId === accId) {
        const refreshCurrentListAndThread = () => {
          clearClassicThreadCache();
          contactsLoadedScopeRef.current = '';
          messagesLoadedScopeRef.current = '';
          setThreadRefreshToken((t) => t + 1);
          if (filterRef.current.listViewMode === 'contacts') {
            loadContactsRef.current(true, true).catch(() => null);
          } else {
            loadMessagesRef.current(true, 0, true).catch(() => null);
          }
        };
        if (payload.done) {
          if (historyRefreshTimerRef.current) {
            clearTimeout(historyRefreshTimerRef.current);
            historyRefreshTimerRef.current = null;
          }
          refreshCurrentListAndThread();
        } else if (!historyRefreshTimerRef.current) {
          historyRefreshTimerRef.current = setTimeout(() => {
            historyRefreshTimerRef.current = null;
            refreshCurrentListAndThread();
          }, 2000);
        }
      }
    },
    onOutboxUpdated: (payload) => {
      if (payload.status === 'sent') {
        dismissOutboxToastById(payload.id);
        handleComposeSentRef.current();
      } else if (payload.status === 'failed') {
        dismissOutboxToastById(payload.id);
        const reason = payload.error || payload.last_error || '';
        showSentToast(
          reason
            ? tr(`邮件发送失败：${reason}`, `Failed to send email: ${reason}`)
            : tr('邮件发送失败', 'Failed to send email'),
          5000
        );
        loadOverview();
        loadMessagesRef.current(true, 0, true).catch(() => null);
      } else if (payload.status === 'canceled') {
        dismissOutboxToastById(payload.id);
      }
    },
    onNewMessage: (incoming) => {
      if (IS_LITE_EDITION) notifyOTPRadarIncomingMessage(incoming);
      const cur = filterRef.current;
      const excludedFromUnified =
        incoming.exclude_from_unified === true ||
        accountsRef.current.some(
          (a) => a.id === incoming.account_id && a.exclude_from_unified === true
        );
      const inGlobalUnified =
        cur.selectedAccountId <= 0 && cur.activeFolderId <= 0;
      if (inGlobalUnified && excludedFromUnified) {
        // 全局统一视图排除保护：避免独立视图账号的新邮件触发瞬时幽灵闪烁
        return;
      }
      invalidateWarmMessagesAndThreads();
      clearClassicThreadCache();
      setThreadRefreshToken((t) => t + 1);
      const incomingSenderKeyForAcc = (
        incoming.sender_key ||
        computeConversationKey(
          incoming.direction,
          incoming.from_address,
          incoming.from_name,
          incoming.to_address
        )
      )
        .trim()
        .toLowerCase();
      if (incomingSenderKeyForAcc && incoming.account_id > 0) {
        const prevAuth = authoritativeSenderAccountsRef.current.get(
          incomingSenderKeyForAcc
        );
        if (prevAuth && !prevAuth.includes(incoming.account_id)) {
          authoritativeSenderAccountsRef.current.set(incomingSenderKeyForAcc, [
            ...prevAuth,
            incoming.account_id,
          ]);
        }
        setAllKnownSenders((prev) => {
          let changed = false;
          const next = prev.map((s) => {
            if (s.sender_key.trim().toLowerCase() !== incomingSenderKeyForAcc) {
              return s;
            }
            const nextIds = mergeSenderAccountIds({
              prevIds: s.account_ids,
              fallbackAccountId: incoming.account_id,
            });
            if (
              s.account_ids &&
              nextIds.length === s.account_ids.length &&
              nextIds.every((id, idx) => id === s.account_ids?.[idx])
            ) {
              return s;
            }
            changed = true;
            return {
              ...s,
              account_ids: nextIds,
              account_count: Math.max(nextIds.length, s.account_count || 0),
            };
          });
          return changed ? next : prev;
        });
      }
      const matchAccount =
        cur.selectedAccountId === 0 ||
        cur.selectedAccountId === incoming.account_id;
      const isOutbound = incoming.direction === 'outbound';
      const isSpamBox =
        !isOutbound &&
        (Boolean(incoming.sender_blocked) ||
          Boolean(incoming.mailbox && incoming.mailbox.toUpperCase() !== 'INBOX'));

      if (cur.activeFolderId > 0) {
        void loadFolders(cur.selectedAccountId);
      }
      if (cur.listViewMode === 'contacts') {
        messagesLoadedScopeRef.current = '';
        void loadContacts(true, true);
        return;
      }
      contactsLoadedScopeRef.current = '';

      if (cur.activeContact) {
        const incomingSenderKey = (
          incoming.sender_key ||
          computeConversationKey(
            incoming.direction,
            incoming.from_address,
            incoming.from_name,
            incoming.to_address
          )
        )
          .trim()
          .toLowerCase();
        const matchContact = incomingSenderKey === cur.activeContact.senderKey;
        const drillFilter = resolveContactMessageListFilter(
          true,
          cur.selectedFilter
        );
        const matchDrillFilter =
          drillFilter === 'all' ||
          (drillFilter === 'unread' && !incoming.is_read && !isOutbound && !isSpamBox) ||
          (drillFilter === 'otp' && Boolean(incoming.otp_code)) ||
          (drillFilter === 'starred' && Boolean(incoming.is_starred)) ||
          (drillFilter === 'sent' && isOutbound) ||
          (drillFilter === 'spam' && isSpamBox);
        const matchSearchDrill =
          !cur.debouncedSearch ||
          incoming.subject
            .toLowerCase()
            .includes(cur.debouncedSearch.toLowerCase()) ||
          incoming.from_address
            .toLowerCase()
            .includes(cur.debouncedSearch.toLowerCase()) ||
          incoming.otp_code.includes(cur.debouncedSearch);
        if (matchAccount && matchContact && matchDrillFilter && matchSearchDrill) {
          const alreadyExists = messagesRef.current.some(
            (m) => m.id === incoming.id
          );
          if (!alreadyExists) {
            setTotalMessages((t) => t + 1);
            nextOffsetFloorRef.current += 1;
            setMessages((prev) => {
              if (prev.some((m) => m.id === incoming.id)) return prev;
              const next = [incoming, ...prev];
              next.sort((a, b) => {
                const ta = new Date(a.received_at).getTime() || 0;
                const tb = new Date(b.received_at).getTime() || 0;
                if (tb !== ta) return tb - ta;
                return b.id - a.id;
              });
              return next;
            });
          }
        }
        return;
      }

      if (cur.activeFolderId > 0) {
        loadMessagesRef.current(true, 0, true).catch(() => null);
        return;
      }

      const isOfficialFeedbackMsg =
        !isOfficialFeedbackEmail(incoming.account_email) &&
        (isOfficialFeedbackEmail(incoming.from_address) ||
          (incoming.to_address || '')
            .split(',')
            .some((addr) => isOfficialFeedbackEmail(addr)));

      const matchFilter =
        (cur.selectedFilter === 'all' && !isOutbound && !isSpamBox) ||
        (cur.selectedFilter === 'unread' &&
          !incoming.is_read &&
          !isOutbound &&
          !isSpamBox) ||
        (cur.selectedFilter === 'otp' && Boolean(incoming.otp_code)) ||
        (cur.selectedFilter === 'starred' && incoming.is_starred) ||
        (cur.selectedFilter === 'sent' && isOutbound) ||
        (cur.selectedFilter === 'spam' && isSpamBox) ||
        (cur.selectedFilter === 'feedback' && isOfficialFeedbackMsg);

      const matchSearch =
        !cur.debouncedSearch ||
        incoming.subject
          .toLowerCase()
          .includes(cur.debouncedSearch.toLowerCase()) ||
        incoming.from_address
          .toLowerCase()
          .includes(cur.debouncedSearch.toLowerCase()) ||
        incoming.otp_code.includes(cur.debouncedSearch);

      if (matchAccount && matchFilter && matchSearch) {
        const alreadyExists = messagesRef.current.some(
          (m) => m.id === incoming.id
        );
        if (!alreadyExists) {
          setTotalMessages((t) => t + 1);
          nextOffsetFloorRef.current += 1;
          setMessages((prev) => {
            if (prev.some((m) => m.id === incoming.id)) return prev;
            const next = [incoming, ...prev];
            next.sort((a, b) => {
              const ta = new Date(a.received_at).getTime() || 0;
              const tb = new Date(b.received_at).getTime() || 0;
              if (tb !== ta) return tb - ta;
              return b.id - a.id;
            });
            return next;
          });
        }
      }
    },
    onFocusMessage: ({ message_id }) => {
      focusMessageByIdRef.current(message_id);
    },
  });

  const handleSelectFilter = useCallback(
    (
      filter: MailFilter,
      accountId = 0,
      source: ClassicFilterChangeSource = 'other'
    ) => {
      singleAnchorSeqRef.current += 1;
      const cur = filterRef.current;
      const curContact = cur.activeContact;
      const curContactKey = curContact?.senderKey?.trim().toLowerCase() || '';

      let knownAccountIds: number[] = [];
      let accountIdsAuthoritative = false;
      if (curContactKey) {
        const authIds = authoritativeSenderAccountsRef.current.get(curContactKey);
        if (authIds && authIds.length > 0) {
          knownAccountIds = mergeSenderAccountIds({ prevIds: authIds });
          accountIdsAuthoritative = true;
        }
        const knownThread = senderThreadByKeyRef.current.get(curContactKey);
        if (knownThread) {
          knownAccountIds = mergeSenderAccountIds({
            prevIds: knownAccountIds,
            incomingIds: knownThread.account_ids,
            fallbackAccountId: knownThread.last_account_id,
          });
        }
        if (
          cur.selectedAccountId > 0 &&
          (cur.listViewMode === 'contacts'
            ? contactsRef.current.some(
                (c) => c.sender_key.trim().toLowerCase() === curContactKey
              )
            : messagesRef.current.some((m) => m.account_id === cur.selectedAccountId))
        ) {
          knownAccountIds = mergeSenderAccountIds({
            prevIds: knownAccountIds,
            fallbackAccountId: cur.selectedAccountId,
          });
        }
      }

      const retention = resolveContactRetentionOnScopeChange({
        source,
        nextFilter: filter,
        nextAccountId: accountId,
        hasActiveContact: Boolean(curContact),
        contactAccountIds: knownAccountIds,
        contactAccountIdsAuthoritative: accountIdsAuthoritative,
      });

      const currentMsgAccountId =
        detailRef.current?.account_id ??
        (selectedMessageIdRef.current
          ? messagesRef.current.find((m) => m.id === selectedMessageIdRef.current)
              ?.account_id ?? 0
          : 0);

      const clearSelectedMsg = shouldClearSelectedMessageOnScopeChange({
        prevAccountId: cur.selectedAccountId,
        nextAccountId: accountId,
        currentMessageAccountId: currentMsgAccountId,
        prevHasContact: Boolean(curContact),
        nextHasContact: retention.keepContact,
      });

      contactRetentionVerifySeqRef.current += 1;

      const forceMessagesMode =
        filter === 'feedback' ||
        filter === 'spam' ||
        filter === 'sent' ||
        isActionFilter(filter);

      if (cur.listViewMode === 'contacts' && !forceMessagesMode) {
        const mappedFilter =
          filter === 'unread' || filter === 'otp' || filter === 'starred'
            ? filter
            : 'all';
        const nextContactScope = `${accountId}|0|${mappedFilter}|${cur.contactSortMode}|${cur.debouncedSearch}`;
        if (contactsLoadedScopeRef.current !== nextContactScope) {
          // 同步标记加载态（不清空旧列表），让中栏等待新数据到达后再播唯一一次平滑叠化，杜绝先闪旧列表再硬切新列表的双跳
          setContactsLoading(true);
        }
      }

      setSelectedFilter(filter);
      setSelectedAccountId(accountId);
      setActiveFolderId(0);
      if (!retention.keepContact) {
        setActiveContact(null);
      }
      if (clearSelectedMsg) {
        detailReqSeqRef.current += 1;
        setDetail(null);
        setSelectedMessageId(null);
      }
      if (forceMessagesMode) {
        setListViewMode('messages');
      }
      setMobileReading(false);

      // 冷门联系人尚未掌握权威全局 account_ids 时，极速探测目标邮箱是否存在该联系人：
      // 有则补录并保持不跳变，无则自动跳变退出该联系人。
      if (
        retention.keepContact &&
        retention.needsVerify &&
        curContactKey &&
        accountId > 0
      ) {
        const verifySeq = contactRetentionVerifySeqRef.current;
        void api
          .listMessages({
            account_id: accountId,
            sender_key: curContactKey,
            filter: 'all',
            limit: 1,
            offset: 0,
          })
          .then((res) => {
            if (verifySeq !== contactRetentionVerifySeqRef.current) return;
            const latest = filterRef.current;
            if (
              latest.selectedAccountId !== accountId ||
              latest.activeContact?.senderKey?.trim().toLowerCase() !==
                curContactKey
            ) {
              return;
            }
            if (res.total > 0) {
              setAllKnownSenders((prev) =>
                prev.map((s) =>
                  s.sender_key.trim().toLowerCase() === curContactKey
                    ? {
                        ...s,
                        account_ids: mergeSenderAccountIds({
                          prevIds: s.account_ids,
                          fallbackAccountId: accountId,
                        }),
                      }
                    : s
                )
              );
              return;
            }
            setActiveContact(null);
            detailReqSeqRef.current += 1;
            setDetail(null);
            setSelectedMessageId(null);
          })
          .catch(() => null);
      }
    },
    []
  );

  const openSnoozeForMessage = useCallback(
    (
      messageId: number,
      subject?: string,
      snoozedUntil?: number,
      note?: string
    ) => {
      if (IS_LITE_EDITION || !messageId || messageId <= 0) return;
      setSnoozeModal({ messageId, subject, snoozedUntil, note });
    },
    []
  );

  const handleClearSnoozeMessage = useCallback(
    async (messageId: number, summary?: Pick<MessageSummary, 'snoozed_until' | 'snooze_note'>) => {
      if (IS_LITE_EDITION || !messageId || messageId <= 0) return;
      try {
        await api.clearMessageSnooze(messageId);
        setActionRefreshTick((t) => t + 1);
        const cleared = { snoozed_until: 0, snooze_note: '' } as const;
        setDetail((prev) =>
          prev && prev.id === messageId ? ({ ...prev, ...cleared } as MessageDetailType) : prev
        );
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, ...cleared } : m))
        );
        void loadMessagesRef.current(true, 0, true).catch(() => null);
        void loadOverview(filterRef.current.selectedAccountId);
        showSentToast(tr('已恢复收件', 'Returned to inbox'));
      } catch (e: unknown) {
        showSentToast(
          e instanceof Error && e.message
            ? e.message
            : tr('提前回流失败', 'Failed to return message')
        );
      }
      void summary;
    },
    [loadOverview, showSentToast, tr]
  );

  const handleConvertMessageToTask = useCallback(
    async (summary: Pick<MessageSummary, 'id' | 'subject'>) => {
      if (IS_LITE_EDITION || !summary || !summary.id) return;
      try {
        await api.createTask({
          message_id: summary.id,
          title: buildTaskTitleFromMessage(summary.subject, isEn),
        });
        setActionRefreshTick((t) => t + 1);
        void loadOverview(filterRef.current.selectedAccountId);
        showSentToast(tr('已转为待办', 'Converted to task'));
      } catch (e: unknown) {
        showSentToast(
          e instanceof Error && e.message
            ? e.message
            : tr('转为待办失败', 'Failed to create task')
        );
      }
    },
    [isEn, loadOverview, showSentToast, tr]
  );

  const handleAddMessageToCalendar = useCallback(
    async (summary: Pick<MessageSummary, 'id' | 'subject'>) => {
      if (IS_LITE_EDITION || !summary || !summary.id) return;
      const slot = computeDefaultCalendarSlot(Date.now());
      try {
        await api.createCalendarEvent({
          message_id: summary.id,
          title: buildTaskTitleFromMessage(summary.subject, isEn),
          start_at: slot.start_at,
          end_at: slot.end_at,
        });
        setActionRefreshTick((t) => t + 1);
        void loadOverview(filterRef.current.selectedAccountId);
        showSentToast(tr('已加入日程', 'Added to calendar'));
      } catch (e: unknown) {
        showSentToast(
          e instanceof Error && e.message
            ? e.message
            : tr('加入日程失败', 'Failed to add to calendar')
        );
      }
    },
    [isEn, loadOverview, showSentToast, tr]
  );

  const handleSelectFolder = useCallback((folderId: number) => {
    setActiveFolderId(folderId);
    setActiveContact(null);
    if (folderId > 0) {
      setSelectedFilter((prev) =>
        prev === 'spam' || prev === 'feedback' || prev === 'sent' ? 'all' : prev
      );
    }
    setMobileReading(false);
  }, []);

  const handleViewContactMessages = useCallback(
    (contact: ClassicContactDrillTarget) => {
      const normalizedKey = (contact.senderKey || '').trim().toLowerCase();
      if (!normalizedKey) return;
      setActiveContact({
        senderKey: normalizedKey,
        senderName: contact.senderName || contact.senderAddress || normalizedKey,
        senderAddress: contact.senderAddress || normalizedKey,
      });
      // 联系人目录模式下中栏保持平铺联系人目录；邮件模式下中栏展示单人筛选胶囊条并可一键清除；右栏统一承载聚合流
      detailReqSeqRef.current += 1;
      setDetail(null);
      setSelectedMessageId(null);
      handleChangeDetailViewMode('thread');
      setMobileReading(
        typeof window !== 'undefined' && window.innerWidth < 768
      );
    },
    [handleChangeDetailViewMode]
  );

  const handleExitContactDrill = useCallback(() => {
    setActiveContact(null);
  }, []);

  const focusMessageById = useCallback(async (target: number | 'latest') => {
    setSettingsOpen(false);
    setPaletteOpen(false);
    setAccountModalOpen(false);
    setMobileMenuOpen(false);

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

    const seq = ++detailReqSeqRef.current;
    setSelectedMessageId(msgId);
    setMobileReading(true);
    const cachedFocus = detailCacheRef.current.get(msgId);
    if (cachedFocus) {
      setDetail(cachedFocus.is_read ? cachedFocus : { ...cachedFocus, is_read: true });
      setLoadingDetail(false);
    } else {
      setDetail((prev) => (prev && prev.id === msgId ? prev : null));
      setLoadingDetail(true);
    }
    try {
      const full = await api.getMessage(msgId, true);
      detailCacheRef.current.set(full);
      if (seq !== detailReqSeqRef.current) return;
      setDetail(full);

    const cur = filterRef.current;
      if (cur.activeContact) {
        setActiveContact(null);
      }
      if (cur.activeFolderId > 0) {
        setActiveFolderId(0);
      }
      if (cur.listViewMode !== 'messages') {
        setListViewMode('messages');
      }
      if (cur.selectedAccountId !== 0 && cur.selectedAccountId !== full.account_id) {
        setSelectedAccountId(0);
      }
      const targetIsOutbound = full.direction === 'outbound';
      const targetMailboxUpper = (full.mailbox || '').trim().toUpperCase();
      const targetIsSpam =
        !targetIsOutbound &&
        targetMailboxUpper !== '' &&
        targetMailboxUpper !== 'INBOX';
      if (targetIsOutbound) {
        if (
          cur.selectedFilter !== 'sent' &&
          cur.selectedFilter !== 'feedback' &&
          !(cur.selectedFilter === 'starred' && full.is_starred) &&
          !(cur.selectedFilter === 'otp' && full.otp_code)
        ) {
          setSelectedFilter('sent');
        }
      } else if (targetIsSpam) {
        if (
          cur.selectedFilter !== 'spam' &&
          !(cur.selectedFilter === 'starred' && full.is_starred) &&
          !(cur.selectedFilter === 'otp' && full.otp_code)
        ) {
          setSelectedFilter('spam');
        }
      } else if (
        cur.selectedFilter === 'unread' ||
        cur.selectedFilter === 'sent' ||
        cur.selectedFilter === 'spam' ||
        isActionFilter(cur.selectedFilter) ||
        (cur.selectedFilter === 'otp' && !full.otp_code) ||
        (cur.selectedFilter === 'starred' && !full.is_starred)
      ) {
        setSelectedFilter('all');
      }
      if (cur.debouncedSearch) {
        setSearchInput('');
        setDebouncedSearch('');
      }

      const summaryItem: MessageSummary = {
        id: full.id,
        account_id: full.account_id,
        account_email: full.account_email,
        account_name: full.account_name,
        account_provider: full.account_provider,
        mailbox: full.mailbox,
        uid: full.uid,
        message_id: full.message_id,
        direction: full.direction,
        subject: full.subject,
        from_name: full.from_name,
        from_address: full.from_address,
        to_address: full.to_address,
        cc_address: full.cc_address,
        reply_to: full.reply_to,
        snippet: full.snippet,
        otp_code: full.otp_code,
        verify_url: full.verify_url,
        is_read: true,
        is_starred: full.is_starred,
        has_attachments: (full.attachments?.length || 0) > 0,
        raw_size: full.raw_size,
        received_at: full.received_at,
      };

      setMessages((prev) => {
        if (prev.some((m) => m.id === full.id)) {
          return prev.map((m) => (m.id === full.id ? { ...m, is_read: true } : m));
        }
        const next = [summaryItem, ...prev];
        next.sort((a, b) => {
          const ta = new Date(a.received_at).getTime() || 0;
          const tb = new Date(b.received_at).getTime() || 0;
          if (tb !== ta) return tb - ta;
          return b.id - a.id;
        });
        return next;
      });

      setHighlightedMessageId(full.id);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedMessageId((prev) => (prev === full.id ? null : prev));
      }, 2600);

      setTimeout(() => {
        document
          .getElementById(`classic-msg-${full.id}`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 80);

      clearFocusMessageFromLocation();
      loadOverview();
    } catch {
      clearFocusMessageFromLocation();
      // 邮件不存在或已被删除：清掉选中态，避免宿主恢复路由继续滞留失效的 message_id
      if (seq === detailReqSeqRef.current) {
        setSelectedMessageId(null);
        setMobileReading(false);
      }
    } finally {
      if (seq === detailReqSeqRef.current) {
        setLoadingDetail(false);
      }
    }
  }, [loadOverview]);

  const focusMessageByIdRef = useRef(focusMessageById);
  focusMessageByIdRef.current = focusMessageById;

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const initialTarget = peekFocusMessageFromLocation();
    if (initialTarget !== null) {
      focusMessageByIdRef.current(initialTarget);
    }
    const onPopState = (ev: PopStateEvent) => {
      if (ev.state?.mhSubView !== 'detail') {
        setMobileReading(false);
      }
      const popTarget = peekFocusMessageFromLocation();
      if (popTarget !== null) {
        focusMessageByIdRef.current(popTarget);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleBackMobileFromDetail = useCallback(() => {
    if (window.history.state?.mhSubView === 'detail') {
      window.history.back();
    } else {
      setMobileReading(false);
    }
  }, []);

  const sseConnectedRef = useRef(sseConnected);
  sseConnectedRef.current = sseConnected;

  const handleChangeListViewMode = useCallback(
    (mode: ClassicListViewMode) => {
      if (mode === listViewMode) return;
      if (mode === 'contacts') {
        const mappedFilter =
          selectedFilter === 'unread' ||
          selectedFilter === 'otp' ||
          selectedFilter === 'starred'
            ? selectedFilter
            : 'all';
        const nextContactScope = `${selectedAccountId}|${activeFolderId}|${mappedFilter}|${contactSortMode}|${debouncedSearch}`;
        if (contactsLoadedScopeRef.current !== nextContactScope) {
          // 同步切入加载态并清掉旧作用域残留，杜绝第一帧闪出「暂无匹配的联系人」空态或上一个账号的旧联系人
          setContacts([]);
          setContactsLoading(true);
        }
      } else {
        const nextMsgScope = `${selectedAccountId}|${activeFolderId}||${selectedFilter}|${debouncedSearch}`;
        if (
          messagesLoadedScopeRef.current !== nextMsgScope ||
          messagesRef.current.length === 0
        ) {
          setLoadingList(true);
        }
        setActiveContact(null);
      }
      setListViewMode(mode);
    },
    [
      listViewMode,
      selectedAccountId,
      activeFolderId,
      selectedFilter,
      contactSortMode,
      debouncedSearch,
    ]
  );

  const handleSelectMessage = useCallback(
    async (msg: MessageSummary) => {
      singleAnchorSeqRef.current += 1;
      const seq = ++detailReqSeqRef.current;
      setSelectedMessageId(msg.id);
      setThreadFocusNonce((n) => n + 1);
      if (
        typeof window !== 'undefined' &&
        window.innerWidth < 768 &&
        window.history.state?.mhSubView !== 'detail'
      ) {
        window.history.pushState({ mhSubView: 'detail' }, '', window.location.href);
      }
      setMobileReading(true);

      if (typeof document !== 'undefined') {
        window.requestAnimationFrame(() => {
          document
            .querySelector<HTMLElement>(`[data-msg-card-id="${msg.id}"]`)
            ?.scrollIntoView({ block: 'nearest' });
        });
      }

      if (!msg.is_read) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, is_read: true } : m))
        );
        detailCacheRef.current.patch(msg.id, (d) => ({ ...d, is_read: true }));
        patchClassicThreadCacheMessage(msg.id, (m) =>
          m.direction === 'outbound' ? m : { ...m, is_read: true }
        );
        api
          .messageAction('mark_read', [msg.id])
          .then(() => {
            if (!sseConnectedRef.current) {
              loadOverview();
            }
          })
          .catch(() => null);
      }

      if (neighborPrefetchTimerRef.current) {
        clearTimeout(neighborPrefetchTimerRef.current);
      }
      neighborPrefetchTimerRef.current = setTimeout(() => {
        neighborPrefetchTimerRef.current = null;
        for (const neighborId of pickNeighborPrefetchIds(
          messagesRef.current,
          msg.id
        )) {
          prefetchMessageDetail(neighborId);
        }
      }, 20);

      const cached = detailCacheRef.current.get(msg.id);
      if (cached) {
        const normalized = cached.is_read ? cached : { ...cached, is_read: true };
        if (!cached.is_read) {
          detailCacheRef.current.set(normalized);
        }
        setDetail(normalized);
        setLoadingDetail(false);
        return;
      }

      // 未命中内存缓存时，立即清退上一封旧邮件详情（由 pendingSummary 0ms 瞬切渲染新邮件表头），并走纯只读通道拉取正文避免写锁阻塞
      setDetail((prev) => (prev && prev.id === msg.id ? prev : null));
      setLoadingDetail(true);
      try {
        const fetched = await detailCacheRef.current.fetchOrReuse(msg.id, (id) =>
          api.getMessage(id, false)
        );
        const readyFull = fetched.is_read
          ? fetched
          : { ...fetched, is_read: true };
        if (!fetched.is_read) {
          detailCacheRef.current.set(readyFull);
        }
        if (seq !== detailReqSeqRef.current) return;
        setDetail(readyFull);
      } finally {
        if (seq === detailReqSeqRef.current) {
          setLoadingDetail(false);
        }
      }
    },
    [loadOverview, prefetchMessageDetail]
  );

  const handleLocateRadarMessage = useCallback(
    async (msgId: number) => {
      const existing = messagesRef.current.find((m) => m.id === msgId);
      if (existing) {
        void handleSelectMessage(existing);
        return;
      }
      try {
        const full = await api.getMessage(msgId, false);
        void handleSelectMessage(full);
      } catch {
        // 原信可能已不存在或无权访问，静默忽略
      }
    },
    [handleSelectMessage]
  );

  const handleFilterBySubaddress = useCallback((address: string) => {
    const next = address.trim();
    if (!next) return;
    setListViewMode('messages');
    setSearchInput(next);
    setMobileReading(false);
  }, []);

  const handleToggleStarInList = useCallback(
    async (msg: MessageSummary | MessageDetailType) => {
      const nextStar = !msg.is_starred;
      detailCacheRef.current.patch(msg.id, (d) => ({
        ...d,
        is_starred: nextStar,
      }));
      patchClassicThreadCacheMessage(msg.id, (m) => ({
        ...m,
        is_starred: nextStar,
      }));
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, is_starred: nextStar } : m))
      );
      setDetail((prev) =>
        prev && prev.id === msg.id ? { ...prev, is_starred: nextStar } : prev
      );
      await api.messageAction(nextStar ? 'star' : 'unstar', [msg.id]);
      loadOverview();
    },
    [loadOverview]
  );

  const handleToggleReadMessage = useCallback(
    async (msg: MessageSummary | MessageDetailType) => {
      const nextRead = !msg.is_read;
      detailCacheRef.current.patch(msg.id, (d) => ({
        ...d,
        is_read: nextRead,
      }));
      patchClassicThreadCacheMessage(msg.id, (m) =>
        m.direction === 'outbound' ? m : { ...m, is_read: nextRead }
      );
      setDetail((prev) =>
        prev && prev.id === msg.id ? { ...prev, is_read: nextRead } : prev
      );
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, is_read: nextRead } : m))
      );
      await api.messageAction(nextRead ? 'mark_read' : 'mark_unread', [msg.id]);
      loadOverview();
    },
    [loadOverview]
  );

  const dismissDeleteUndo = useCallback(() => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setDeleteUndo(null);
  }, []);

  const dismissBatchPrefUndo = useCallback(() => {
    if (batchPrefUndoTimerRef.current) {
      clearTimeout(batchPrefUndoTimerRef.current);
      batchPrefUndoTimerRef.current = null;
    }
    setBatchPrefUndo(null);
  }, []);

  const handleDeleteMessage = useCallback(
    async (targetMsg: MessageSummary | MessageDetailType) => {
      const curList = messagesRef.current;
      const idx = curList.findIndex((m) => m.id === targetMsg.id);
      const nextCandidate =
        idx >= 0 ? curList[idx + 1] || curList[idx - 1] || null : null;
      const summarySnapshot: MessageSummary =
        idx >= 0 ? curList[idx] : targetMsg;

      // 乐观移除并平滑切走下一封（桌面端连续批处理）
      detailCacheRef.current.delete(targetMsg.id);
      removeClassicThreadCacheMessage(targetMsg.id);
      setMessages((prev) => prev.filter((m) => m.id !== targetMsg.id));
      setTotalMessages((t) => Math.max(0, t - 1));
      if (idx >= 0) {
        nextOffsetFloorRef.current = Math.max(0, nextOffsetFloorRef.current - 1);
      }

      if (selectedMessageId === targetMsg.id) {
        const isDesktop =
          typeof window !== 'undefined' && window.innerWidth >= 768;
        if (isDesktop && nextCandidate) {
          void handleSelectMessage(nextCandidate);
        } else {
          detailReqSeqRef.current++;
          setDetail(null);
          setSelectedMessageId(null);
          setMobileReading(false);
        }
      }

      dismissBatchPrefUndo();
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      setDeleteUndo({
        deletedId: targetMsg.id,
        summary: summarySnapshot,
        deletedIds: [targetMsg.id],
        summaries: [summarySnapshot],
      });
      undoTimerRef.current = setTimeout(() => {
        undoTimerRef.current = null;
        setDeleteUndo(null);
      }, 5000);

      const delPromise = api.messageAction('delete', [targetMsg.id]);
      pendingDeletesRef.current.set(targetMsg.id, delPromise);
      try {
        await delPromise;
        loadOverview();
      } catch {
        clearClassicThreadCache();
        if (
          (deleteUndoRef.current?.deletedIds || [deleteUndoRef.current?.deletedId]).includes(
            targetMsg.id
          )
        ) {
          dismissDeleteUndo();
        }
        loadOverview();
        setThreadRefreshToken((t) => t + 1);
        loadMessages(true, 0, true).catch(() => null);
      } finally {
        if (pendingDeletesRef.current.get(targetMsg.id) === delPromise) {
          pendingDeletesRef.current.delete(targetMsg.id);
        }
      }
    },
    [
      selectedMessageId,
      handleSelectMessage,
      loadOverview,
      loadMessages,
      dismissDeleteUndo,
      dismissBatchPrefUndo,
    ]
  );

  const handleUndoDelete = useCallback(async () => {
    if (!deleteUndo) return;
    const snap = deleteUndo;
    dismissDeleteUndo();
    const restoreIds =
      snap.deletedIds && snap.deletedIds.length > 0
        ? snap.deletedIds
        : [snap.deletedId];
    try {
      const inflightList: Promise<unknown>[] = [];
      for (const id of restoreIds) {
        const inflight = pendingDeletesRef.current.get(id);
        if (inflight) inflightList.push(inflight);
      }
      if (inflightList.length > 0) {
        await Promise.allSettled(inflightList);
      }
      // 批量场景：一次性恢复全部已删邮件
      await api.messageAction('restore', restoreIds);
      clearClassicThreadCache();
      await Promise.all([loadOverview(), loadMessages(true, 0, true)]);
      setThreadRefreshToken((t) => t + 1);
      if (restoreIds.length === 1) {
        void handleSelectMessage(snap.summary);
      }
    } catch {
      clearClassicThreadCache();
      loadOverview();
      loadMessages(true, 0, true).catch(() => null);
    }
  }, [deleteUndo, dismissDeleteUndo, loadOverview, loadMessages, handleSelectMessage]);

  const showBatchPrefUndo = useCallback(
    (payload: { senderKeys: string[]; undoAction: TGPrefAction; label: string }) => {
      dismissDeleteUndo();
      if (batchPrefUndoTimerRef.current) {
        clearTimeout(batchPrefUndoTimerRef.current);
      }
      setBatchPrefUndo(payload);
      batchPrefUndoTimerRef.current = setTimeout(() => {
        batchPrefUndoTimerRef.current = null;
        setBatchPrefUndo(null);
      }, 5000);
    },
    [dismissDeleteUndo]
  );

  const showQuickToast = useCallback((text: string, durationMs = 3000) => {
    if (sentToastTimerRef.current) clearTimeout(sentToastTimerRef.current);
    setSentToast(text);
    sentToastTimerRef.current = setTimeout(() => {
      sentToastTimerRef.current = null;
      setSentToast(null);
    }, durationMs);
  }, []);

  const handleSelectSavedSearch = useCallback(
    (item: SavedSearch) => {
      setSearchInput(item.query);
      handleSelectFilter(
        (item.filter || 'all') as MailFilter,
        item.account_id > 0 ? item.account_id : 0
      );
      setPaletteOpen(false);
      setMobileMenuOpen(false);
    },
    [handleSelectFilter]
  );

  const handleDeleteSavedSearch = useCallback(
    async (item: SavedSearch) => {
      try {
        await api.deleteSavedSearch(item.id);
        setSavedSearches((prev) => prev.filter((s) => s.id !== item.id));
        showQuickToast(tr(`已删除搜索「${item.name}」`, `Deleted search "${item.name}"`));
      } catch (err) {
        showQuickToast(
          err instanceof Error
            ? err.message
            : tr('删除已保存搜索失败', 'Failed to delete saved search')
        );
      }
    },
    [showQuickToast, tr]
  );

  const matchedSavedSearch = useMemo(
    () =>
      findMatchingSavedSearch(
        savedSearches,
        searchInput,
        selectedAccountId,
        selectedFilter
      ),
    [searchInput, savedSearches, selectedAccountId, selectedFilter]
  );

  const handleToggleQuickSaveSearch = useCallback(async () => {
    const query = searchInput.trim();
    if (!query) return;
    if (matchedSavedSearch) {
      await handleDeleteSavedSearch(matchedSavedSearch);
      return;
    }
    const name = query.slice(0, 64);
    try {
      await api.createSavedSearch({
        name,
        query,
        account_id: selectedAccountId,
        filter: selectedFilter,
      });
      const refreshed = await api.listSavedSearches().catch(() => null);
      if (refreshed) {
        setSavedSearches(Array.isArray(refreshed) ? refreshed : []);
      }
      showQuickToast(tr(`已保存搜索「${name}」`, `Saved search "${name}"`));
    } catch (err) {
      showQuickToast(
        err instanceof Error
          ? err.message
          : tr('保存搜索条件失败', 'Failed to save search')
      );
    }
  }, [
    searchInput,
    matchedSavedSearch,
    handleDeleteSavedSearch,
    selectedAccountId,
    selectedFilter,
    showQuickToast,
    tr,
  ]);

  const handleSaveCurrentSearch = useCallback(async () => {
    const query = searchInput.trim();
    if (!query) {
      showQuickToast(tr('请先输入搜索关键词', 'Enter a search query first'));
      return;
    }
    const suggested = query.slice(0, 64);
    const rawName =
      typeof window !== 'undefined'
        ? window.prompt(tr('为当前搜索命名', 'Name this search'), suggested)
        : suggested;
    if (rawName === null) return;
    const name = rawName.trim().slice(0, 64);
    if (!name) return;
    try {
      await api.createSavedSearch({
        name,
        query,
        account_id: selectedAccountId,
        filter: selectedFilter,
      });
      const refreshed = await api.listSavedSearches().catch(() => null);
      if (refreshed) {
        setSavedSearches(Array.isArray(refreshed) ? refreshed : []);
      }
      showQuickToast(tr('已保存当前搜索条件', 'Current search saved'));
      setPaletteOpen(false);
    } catch (err) {
      showQuickToast(
        err instanceof Error
          ? err.message
          : tr('保存搜索条件失败', 'Failed to save search')
      );
    }
  }, [searchInput, selectedAccountId, selectedFilter, showQuickToast, tr]);

  const handleCopyOTPForShortcut = useCallback(async () => {
    const best = pickBestOTPMessageForShortcut(detail, selectedMessageId, messages);
    const code = best?.otp_code?.trim();
    if (!code) {
      showQuickToast(tr('当前没有可复制的验证码', 'No verification code available'), 2200);
      return;
    }
    const copied = await copyText(code);
    showQuickToast(
      copied
        ? tr('已一键复制验证码', 'Verification code copied')
        : tr('复制验证码失败', 'Failed to copy verification code'),
      2200
    );
  }, [detail, selectedMessageId, messages, showQuickToast, tr]);

  const handleUndoBatchPref = useCallback(async () => {
    if (!batchPrefUndo) return;
    const snap = batchPrefUndo;
    dismissBatchPrefUndo();
    try {
      await api.updateTGPrefsBatch(snap.senderKeys, snap.undoAction);
    } catch (err) {
      showQuickToast(
        err instanceof Error ? err.message : tr('撤销失败', 'Undo failed')
      );
    }
    loadOverview();
    loadMessages(true, 0, true).catch(() => null);
    loadContacts();
    clearClassicThreadCache();
    setThreadRefreshToken((t) => t + 1);
  }, [
    batchPrefUndo,
    dismissBatchPrefUndo,
    showQuickToast,
    loadOverview,
    loadMessages,
    loadContacts,
    tr,
  ]);

  const handleMarkAllRead = useCallback(async () => {
    if (markingAllRead) return;
    setMarkingAllRead(true);
    try {
      const contact =
        filterRef.current.listViewMode === 'contacts'
          ? null
          : filterRef.current.activeContact;
      const folderId = filterRef.current.activeFolderId;
      const search = filterRef.current.debouncedSearch.trim();
      let affected = 0;
      if (contact?.senderKey) {
        const res = await api.messageAction(
          'mark_view_read',
          [],
          selectedAccountId,
          contact.senderKey,
          {
            search: search || undefined,
          }
        );
        affected = res?.affected ?? 0;
      } else if (folderId > 0) {
        const res = await api.messageAction(
          'mark_view_read',
          [],
          selectedAccountId,
          '',
          {
            folderId,
            filter: selectedFilter !== 'all' ? selectedFilter : undefined,
            search: search || undefined,
          }
        );
        affected = res?.affected ?? 0;
      } else if (
        search !== '' ||
        selectedFilter === 'otp' ||
        selectedFilter === 'starred' ||
        selectedFilter === 'unread' ||
        selectedFilter === 'spam' ||
        selectedFilter === 'feedback' ||
        selectedFilter === 'all'
      ) {
        const res = await api.messageAction(
          'mark_view_read',
          [],
          selectedAccountId,
          '',
          {
            filter: selectedFilter !== 'all' ? selectedFilter : undefined,
            search: search || undefined,
          }
        );
        affected = res?.affected ?? 0;
      } else {
        const res = await api.messageAction(
          'mark_all_read',
          [],
          selectedAccountId
        );
        affected = res?.affected ?? 0;
      }

      const visibleMsgIds = new Set(messagesRef.current.map((m) => m.id));
      const inUnreadScope = !contact && selectedFilter === 'unread';
      if (inUnreadScope) {
        setMessages([]);
        setTotalMessages(0);
        nextOffsetFloorRef.current = 0;
        setListExhausted(true);
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.direction === 'outbound' ? m : { ...m, is_read: true }
          )
        );
      }

      const matchesMarkScope = (item: {
        account_id: number;
        direction?: string;
        mailbox?: string;
        from_address?: string;
        from_name?: string;
        to_address?: string;
        sender_key?: string;
      }) => {
        if (selectedAccountId !== 0 && item.account_id !== selectedAccountId) {
          return false;
        }
        if (item.direction === 'outbound') {
          return false;
        }
        if (contact?.senderKey) {
          const mk = (
            item.sender_key ||
            computeConversationKey(
              item.direction,
              item.from_address,
              item.from_name,
              item.to_address
            )
          )
            .trim()
            .toLowerCase();
          return mk === contact.senderKey.trim().toLowerCase();
        }
        if (selectedFilter === 'feedback') {
          return isOfficialFeedbackEmail(item.from_address);
        }
        const mbUpper = (item.mailbox || '').trim().toUpperCase();
        const isSpam = mbUpper !== '' && mbUpper !== 'INBOX';
        return selectedFilter === 'spam' ? isSpam : !isSpam;
      };

      const hasNarrowScopedFilter =
        folderId > 0 ||
        search !== '' ||
        selectedFilter === 'otp' ||
        selectedFilter === 'starred';
      if (hasNarrowScopedFilter) {
        // 细粒度范围（文件夹/搜索/验证码/星标）下清空详情缓存，防止宽泛 patchAll 污染不命中的缓存详情
        detailCacheRef.current.clear();
        setDetail((prev) => {
          if (!prev || prev.direction === 'outbound') return prev;
          if (!matchesMarkScope(prev)) return prev;
          if (folderId === 0 && search === '') {
            if (selectedFilter === 'otp' && !prev.otp_code) return prev;
            if (selectedFilter === 'starred' && !prev.is_starred) return prev;
            return { ...prev, is_read: true };
          }
          return visibleMsgIds.has(prev.id) ? { ...prev, is_read: true } : prev;
        });
      } else {
        detailCacheRef.current.patchAll((d) =>
          matchesMarkScope(d) ? { ...d, is_read: true } : d
        );
        setDetail((prev) =>
          prev && matchesMarkScope(prev) ? { ...prev, is_read: true } : prev
        );
      }

      if (contact?.senderKey) {
        const skNorm = contact.senderKey.trim().toLowerCase();
        setContacts((prev) =>
          prev.map((c) =>
            c.sender_key.toLowerCase() === skNorm ? { ...c, unread_count: 0 } : c
          )
        );
        setAllKnownSenders((prev) =>
          prev.map((c) =>
            c.sender_key.toLowerCase() === skNorm ? { ...c, unread_count: 0 } : c
          )
        );
      } else {
        void loadContacts(true, true);
      }
      clearClassicThreadCache();
      setThreadRefreshToken((t) => t + 1);
      void loadOverview();
      showQuickToast(
        affected > 0
          ? tr(
              `已将 ${affected} 封邮件标为已读`,
              `Marked ${affected} emails as read`
            )
          : tr('当前视图没有未读邮件', 'No unread emails in current view'),
        2600
      );
    } catch {
      showQuickToast(tr('操作失败，请稍后重试', 'Action failed, try again'), 2600);
    } finally {
      setMarkingAllRead(false);
    }
  }, [
    markingAllRead,
    selectedFilter,
    selectedAccountId,
    loadOverview,
    loadContacts,
    showQuickToast,
    tr,
  ]);

  const handleBatchMessageAction = useCallback(
    async (
      action: 'mark_read' | 'mark_unread' | 'star' | 'unstar' | 'delete',
      ids: number[]
    ): Promise<boolean> => {
      const seen = new Set<number>();
      const validIds: number[] = [];
      for (const raw of ids || []) {
        const id = Number(raw);
        if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        validIds.push(id);
      }
      if (validIds.length === 0) return false;
      const idSet = new Set(validIds);

      if (action === 'delete') {
        const curList = messagesRef.current;
        const snapshots = curList.filter((m) => idSet.has(m.id));
        const firstIdx = curList.findIndex((m) => idSet.has(m.id));
        const nextCandidate =
          firstIdx >= 0
            ? curList.slice(firstIdx).find((m) => !idSet.has(m.id)) ||
              curList
                .slice(0, firstIdx)
                .reverse()
                .find((m) => !idSet.has(m.id)) ||
              null
            : null;
        const removedCount = snapshots.length;

        for (const id of validIds) {
          detailCacheRef.current.delete(id);
          removeClassicThreadCacheMessage(id);
        }
        setMessages((prev) => prev.filter((m) => !idSet.has(m.id)));
        setTotalMessages((t) => Math.max(0, t - removedCount));
        nextOffsetFloorRef.current = Math.max(
          0,
          nextOffsetFloorRef.current - removedCount
        );

        if (selectedMessageId !== null && idSet.has(selectedMessageId)) {
          const isDesktop =
            typeof window !== 'undefined' && window.innerWidth >= 768;
          if (isDesktop && nextCandidate) {
            void handleSelectMessage(nextCandidate);
          } else {
            detailReqSeqRef.current++;
            setDetail(null);
            setSelectedMessageId(null);
            setMobileReading(false);
          }
        }

        dismissBatchPrefUndo();
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        const fallbackSummary: MessageSummary =
          snapshots[0] ||
          ({
            id: validIds[0],
          } as MessageSummary);
        setDeleteUndo({
          deletedId: validIds[0],
          summary: fallbackSummary,
          deletedIds: validIds,
          summaries: snapshots,
        });
        undoTimerRef.current = setTimeout(() => {
          undoTimerRef.current = null;
          setDeleteUndo(null);
        }, 5000);

        const delPromise = api.messageAction('delete', validIds);
        for (const id of validIds) {
          pendingDeletesRef.current.set(id, delPromise);
        }
        try {
          await delPromise;
          loadOverview();
          setThreadRefreshToken((t) => t + 1);
          return true;
        } catch {
          clearClassicThreadCache();
          const curUndoIds = deleteUndoRef.current?.deletedIds || [
            deleteUndoRef.current?.deletedId,
          ];
          if (validIds.some((id) => curUndoIds.includes(id))) {
            dismissDeleteUndo();
          }
          loadOverview();
          setThreadRefreshToken((t) => t + 1);
          loadMessages(true, 0, true).catch(() => null);
          return false;
        } finally {
          for (const id of validIds) {
            if (pendingDeletesRef.current.get(id) === delPromise) {
              pendingDeletesRef.current.delete(id);
            }
          }
        }
      }

      // 标为已读 / 标为未读：仅作用于命中 ID 的入站邮件
      if (action === 'mark_read' || action === 'mark_unread') {
        const nextRead = action === 'mark_read';
        setMessages((prev) =>
          prev.map((m) =>
            idSet.has(m.id) && m.direction !== 'outbound'
              ? { ...m, is_read: nextRead }
              : m
          )
        );
        detailCacheRef.current.patchAll((d) =>
          idSet.has(d.id) && d.direction !== 'outbound'
            ? { ...d, is_read: nextRead }
            : d
        );
        for (const id of validIds) {
          patchClassicThreadCacheMessage(id, (m) =>
            m.direction === 'outbound' ? m : { ...m, is_read: nextRead }
          );
        }
        setDetail((prev) =>
          prev && idSet.has(prev.id) && prev.direction !== 'outbound'
            ? { ...prev, is_read: nextRead }
            : prev
        );
      } else {
        const nextStar = action === 'star';
        setMessages((prev) =>
          prev.map((m) =>
            idSet.has(m.id) ? { ...m, is_starred: nextStar } : m
          )
        );
        detailCacheRef.current.patchAll((d) =>
          idSet.has(d.id) ? { ...d, is_starred: nextStar } : d
        );
        for (const id of validIds) {
          patchClassicThreadCacheMessage(id, (m) => ({
            ...m,
            is_starred: nextStar,
          }));
        }
        setDetail((prev) =>
          prev && idSet.has(prev.id)
            ? { ...prev, is_starred: nextStar }
            : prev
        );
      }

      try {
        await api.messageAction(action, validIds);
        loadOverview();
        setThreadRefreshToken((t) => t + 1);
        const n = validIds.length;
        showQuickToast(
          action === 'mark_read'
            ? tr(`已将 ${n} 封邮件标为已读`, `Marked ${n} emails as read`)
            : action === 'mark_unread'
            ? tr(`已将 ${n} 封邮件标为未读`, `Marked ${n} emails as unread`)
            : action === 'star'
            ? tr(`已为 ${n} 封邮件加星标`, `Starred ${n} emails`)
            : tr(`已取消 ${n} 封邮件的星标`, `Unstarred ${n} emails`),
          2600
        );
        return true;
      } catch {
        // 失败回滚：整体重拉当前列表、聚合流与统计
        clearClassicThreadCache();
        loadOverview();
        setThreadRefreshToken((t) => t + 1);
        loadMessages(true, 0, true).catch(() => null);
        showQuickToast(
          tr('批量操作失败，已刷新列表', 'Batch action failed, list refreshed'),
          2600
        );
        return false;
      }
    },
    [
      selectedMessageId,
      handleSelectMessage,
      loadOverview,
      loadMessages,
      dismissDeleteUndo,
      dismissBatchPrefUndo,
      showQuickToast,
      tr,
    ]
  );

  const handleBatchSenderPrefAction = useCallback(
    async (senderKeys: string[], action: 'archive' | 'mute' | 'block') => {
      const seen = new Set<string>();
      const validKeys: string[] = [];
      for (const raw of senderKeys || []) {
        const key = typeof raw === 'string' ? raw.trim() : '';
        if (!key || seen.has(key)) continue;
        seen.add(key);
        validKeys.push(key);
      }
      if (validKeys.length === 0) return;
      try {
        await api.updateTGPrefsBatch(validKeys, action);
        const n = validKeys.length;
        const undoAction: TGPrefAction =
          action === 'archive' ? 'unarchive' : action === 'mute' ? 'unmute' : 'unblock';
        const label =
          action === 'archive'
            ? tr(`已归档 ${n} 位发件人`, `Archived ${n} senders`)
            : action === 'mute'
              ? tr(`已静音 ${n} 位发件人`, `Muted ${n} senders`)
              : tr(`已屏蔽 ${n} 位发件人`, `Blocked ${n} senders`);
        loadOverview();
        loadContacts();
        clearClassicThreadCache();
        setThreadRefreshToken((t) => t + 1);
        if (action === 'block') {
          loadMessages(true, 0, true).catch(() => null);
        }
        showBatchPrefUndo({ senderKeys: validKeys, undoAction, label });
      } catch (err) {
        showQuickToast(
          err instanceof Error ? err.message : tr('操作失败', 'Action failed')
        );
      }
    },
    [
      loadOverview,
      loadContacts,
      loadMessages,
      showBatchPrefUndo,
      showQuickToast,
      tr,
    ]
  );

  const handleBatchAddSendersToFolder = useCallback(
    async (folderId: number, senderKeys: string[]) => {
      const seen = new Set<string>();
      const validKeys: string[] = [];
      for (const raw of senderKeys || []) {
        const key = typeof raw === 'string' ? raw.trim() : '';
        if (!key || seen.has(key)) continue;
        seen.add(key);
        validKeys.push(key);
      }
      if (validKeys.length === 0) return;
      try {
        await api.updateTGFolderMembershipBatch(folderId, validKeys, 'add');
        const folderName =
          customFolders.find((f) => f.id === folderId)?.name || '';
        await Promise.all([loadFolders(), loadContacts()]);
        showQuickToast(
          tr(
            `已将 ${validKeys.length} 位发件人归入「${folderName}」`,
            `Added ${validKeys.length} senders to "${folderName}"`
          )
        );
      } catch (err) {
        showQuickToast(
          err instanceof Error ? err.message : tr('操作失败', 'Action failed')
        );
      }
    },
    [customFolders, loadFolders, loadContacts, showQuickToast, tr]
  );

  const handleSyncAll = useCallback(async () => {
    setSyncingAll(true);
    try {
      await api.syncAll();
      clearClassicThreadCache();
      contactsLoadedScopeRef.current = '';
      messagesLoadedScopeRef.current = '';
      setThreadRefreshToken((t) => t + 1);
      await Promise.all([
        loadOverview(),
        filterRef.current.listViewMode === 'contacts'
          ? loadContactsRef.current(true, true)
          : loadMessages(true, 0),
      ]);
    } finally {
      setTimeout(() => setSyncingAll(false), 500);
    }
  }, [loadOverview, loadMessages]);

  const handleSyncSingleAccount = useCallback(
    async (id: number) => {
      setSyncingAccountId(id);
      try {
        await api.syncAccount(id);
        clearClassicThreadCache();
        contactsLoadedScopeRef.current = '';
        messagesLoadedScopeRef.current = '';
        setThreadRefreshToken((t) => t + 1);
        await Promise.all([
          loadOverview(),
          filterRef.current.listViewMode === 'contacts'
            ? loadContactsRef.current(true, true)
            : loadMessages(true, 0),
        ]);
      } finally {
        setTimeout(() => {
          setSyncingAccountId((prev) => (prev === id ? null : prev));
        }, 400);
      }
    },
    [loadOverview, loadMessages]
  );

  const handleFullSyncSingleAccount = useCallback(
    async (id: number) => {
      await api.syncAccountFull(id);
      await loadOverview();
    },
    [loadOverview]
  );

  const handleOpenNewCompose = useCallback(() => {
    if (IS_LITE_EDITION) return;
    setComposeConfig({
      open: true,
      mode: 'compose',
      defaultAccountId: selectedAccountId > 0 ? selectedAccountId : undefined,
      defaultTo: '',
      initialCc: '',
      initialSubject: '',
      initialBody: '',
      replyToMsgId: undefined,
      forwardFromMsgId: undefined,
      forwardedAttachmentsHint: undefined,
    });
  }, [selectedAccountId]);

  const handleOpenFeedbackCompose = useCallback(
    (subjectPrefix = '') => {
      if (IS_LITE_EDITION) return;
      const senderAccId = pickFeedbackSenderAccountId(
        accounts,
        selectedAccountId
      );
      setComposeConfig({
        open: true,
        mode: 'compose',
        defaultAccountId: senderAccId,
        defaultTo: OFFICIAL_FEEDBACK_EMAIL,
        initialCc: '',
        initialSubject: subjectPrefix,
        initialBody: '',
        replyToMsgId: undefined,
        forwardFromMsgId: undefined,
        forwardedAttachmentsHint: undefined,
      });
    },
    [accounts, selectedAccountId]
  );

  const handleSidebarFeedbackClick = useCallback(() => {
    if (IS_LITE_EDITION) {
      handleSelectFilter('feedback', 0);
      return;
    }
    if (selectedAccountId === 0 && selectedFilter === 'feedback') {
      handleOpenFeedbackCompose();
      return;
    }
    if ((counts.feedback || 0) > 0) {
      handleSelectFilter('feedback', 0);
      return;
    }
    const nonOfficialCount = accounts.filter(
      (a) => !isOfficialFeedbackEmail(a.email)
    ).length;
    if (nonOfficialCount === 0) {
      const officialAcc = findBoundOfficialFeedbackAccount(accounts);
      if (officialAcc) {
        handleSelectFilter('all', officialAcc.id);
        return;
      }
    }
    if (accounts.length === 0) {
      handleSelectFilter('feedback', 0);
      return;
    }
    handleOpenFeedbackCompose();
  }, [
    accounts,
    counts.feedback,
    selectedAccountId,
    selectedFilter,
    handleSelectFilter,
    handleOpenFeedbackCompose,
  ]);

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
        handleOpenNewCompose();
      }
      if (payload.message_id && payload.message_id > 0) {
        void focusMessageByIdRef.current(payload.message_id);
      }
    });
  }, [handleOpenNewCompose]);

  const handleOpenDetailCompose = useCallback(
    async (targetDetail: MessageDetailType, mode: 'reply' | 'reply_all' | 'forward') => {
      if (IS_LITE_EDITION) return;
      const mod = await import('./tg/TelegramComposeModal');
      const preset = mod.buildComposePresetFromDetail(targetDetail, mode, isEn, {
        accounts,
      });
      setComposeConfig({
        open: true,
        ...preset,
      });
    },
    [isEn, accounts]
  );

  const handleSummaryCompose = useCallback(
    async (msg: MessageSummary, mode: 'reply' | 'reply_all' | 'forward') => {
      if (IS_LITE_EDITION) return;
      const cached =
        (detail && detail.id === msg.id ? detail : null) ||
        detailCacheRef.current.get(msg.id);
      if (cached) {
        await handleOpenDetailCompose(cached, mode);
        return;
      }
      try {
        const fetched = await detailCacheRef.current.fetchOrReuse(msg.id, (id) =>
          api.getMessage(id, false)
        );
        await handleOpenDetailCompose(fetched, mode);
      } catch {
        showQuickToast(tr('读取邮件内容失败', 'Failed to load email'));
      }
    },
    [detail, handleOpenDetailCompose, showQuickToast, tr]
  );

  const handleComposeToContact = useCallback(
    (email: string) => {
      if (IS_LITE_EDITION) return;
      setComposeConfig({
        open: true,
        mode: 'compose',
        defaultAccountId: selectedAccountId > 0 ? selectedAccountId : undefined,
        defaultTo: email,
        initialCc: '',
        initialSubject: '',
        initialBody: '',
        replyToMsgId: undefined,
        forwardFromMsgId: undefined,
        forwardedAttachmentsHint: undefined,
      });
    },
    [selectedAccountId]
  );

  const handleOpenInTelegram = useCallback(
    (contact: ClassicContactDrillTarget) => {
      if (!onNavigateTelegram) return;
      const q = new URLSearchParams();
      q.set('sender', contact.senderKey);
      if (contact.senderName) q.set('name', contact.senderName);
      onNavigateTelegram(`?${q.toString()}`);
    },
    [onNavigateTelegram]
  );

  const handleMarkSenderRead = useCallback(
    async (senderKey: string, accountIdOverride?: number) => {
      const skNorm = senderKey.trim().toLowerCase();
      if (!skNorm) return;
      const targetAccountId =
        typeof accountIdOverride === 'number' && accountIdOverride >= 0
          ? accountIdOverride
          : selectedAccountId;
      await api.messageAction('mark_sender_read', [], targetAccountId, skNorm);
      const matchTargetAccount = (accId: number) =>
        targetAccountId === 0 || accId === targetAccountId;
      setMessages((prev) =>
        prev.map((m) => {
          if (!matchTargetAccount(m.account_id)) return m;
          const mk = (
            m.sender_key ||
            computeConversationKey(m.direction, m.from_address, m.from_name, m.to_address)
          )
            .trim()
            .toLowerCase();
          return mk === skNorm ? { ...m, is_read: true } : m;
        })
      );
      if (targetAccountId === 0 || targetAccountId === selectedAccountId) {
        setContacts((prev) =>
          prev.map((c) =>
            c.sender_key.toLowerCase() === skNorm ? { ...c, unread_count: 0 } : c
          )
        );
      } else if (filterRef.current.listViewMode === 'contacts') {
        void loadContactsRef.current(true, true);
      }
      if (targetAccountId === 0) {
        setAllKnownSenders((prev) =>
          prev.map((c) =>
            c.sender_key.toLowerCase() === skNorm ? { ...c, unread_count: 0 } : c
          )
        );
      }
      detailCacheRef.current.patchAll((d) => {
        if (!matchTargetAccount(d.account_id)) return d;
        const dk = (
          d.sender_key ||
          computeConversationKey(d.direction, d.from_address, d.from_name, d.to_address)
        )
          .trim()
          .toLowerCase();
        return dk === skNorm ? { ...d, is_read: true } : d;
      });
      setDetail((prev) => {
        if (!prev || !matchTargetAccount(prev.account_id)) return prev;
        const pk = (
          prev.sender_key ||
          computeConversationKey(
            prev.direction,
            prev.from_address,
            prev.from_name,
            prev.to_address
          )
        )
          .trim()
          .toLowerCase();
        return pk === skNorm ? { ...prev, is_read: true } : prev;
      });
      clearClassicThreadCache();
      setThreadRefreshToken((t) => t + 1);
      void loadOverview();
      void loadFolders();
      showQuickToast(tr('已将该联系人全部标为已读', 'Marked all from contact as read'));
    },
    [selectedAccountId, loadOverview, loadFolders, showQuickToast, tr]
  );

  const handlePrefAction = useCallback(
    async (senderKey: string, action: TGPrefAction) => {
      const skNorm = senderKey.trim().toLowerCase();
      if (!skNorm) return;
      try {
        await api.updateTGPref(skNorm, action);
        if (action === 'block' || action === 'unblock') {
          const nextBlocked = action === 'block';
          setMessages((prev) =>
            prev.map((m) => {
              const mk = (
                m.sender_key ||
                computeConversationKey(
                  m.direction,
                  m.from_address,
                  m.from_name,
                  m.to_address
                )
              )
                .trim()
                .toLowerCase();
              return mk === skNorm ? { ...m, sender_blocked: nextBlocked } : m;
            })
          );
          detailCacheRef.current.patchAll((d) => {
            const dk = (
              d.sender_key ||
              computeConversationKey(
                d.direction,
                d.from_address,
                d.from_name,
                d.to_address
              )
            )
              .trim()
              .toLowerCase();
            return dk === skNorm ? { ...d, sender_blocked: nextBlocked } : d;
          });
          setDetail((prev) => {
            if (!prev) return prev;
            const pk = (
              prev.sender_key ||
              computeConversationKey(
                prev.direction,
                prev.from_address,
                prev.from_name,
                prev.to_address
              )
            )
              .trim()
              .toLowerCase();
            return pk === skNorm ? { ...prev, sender_blocked: nextBlocked } : prev;
          });
          setAllKnownSenders((prev) =>
            prev.map((c) =>
              c.sender_key.toLowerCase() === skNorm
                ? {
                    ...c,
                    is_blocked: nextBlocked,
                    is_pinned: nextBlocked ? false : c.is_pinned,
                  }
                : c
            )
          );
          clearClassicThreadCache();
          setThreadRefreshToken((t) => t + 1);
          await Promise.all([
            loadOverview(),
            loadFolders(),
            listViewMode === 'contacts'
              ? loadContacts(true, true)
              : loadMessages(true, 0, true),
          ]);
          showQuickToast(
            nextBlocked
              ? tr('已屏蔽该发件人，其来信已移至垃圾邮件', 'Sender blocked; mail moved to Spam')
              : tr('已取消屏蔽该发件人', 'Sender unblocked')
          );
          return;
        }

        if (listViewMode === 'contacts') {
          await loadContacts(true, true);
        } else {
          const res = await api
            .listTGThreads({
              mode: 'sender',
              account_id: selectedAccountId,
              folder_id: activeFolderId,
              category: 'all',
              sort: contactSortMode,
              search: debouncedSearch,
              limit: 160,
              offset: 0,
            })
            .catch(() => null);
          if (res?.senders) {
            mergeKnownSenders(res.senders);
            if (Array.isArray(res.custom_folders)) {
              setCustomFolders(res.custom_folders);
            }
          }
        }
        const labelMap: Partial<Record<TGPrefAction, string>> = {
          pin: tr('已置顶联系人', 'Contact pinned'),
          unpin: tr('已取消置顶', 'Contact unpinned'),
          mute: tr('已静音该联系人', 'Contact muted'),
          unmute: tr('已开启该联系人通知', 'Contact unmuted'),
          archive: tr('已归档该联系人', 'Contact archived'),
          unarchive: tr('已移出归档夹', 'Contact unarchived'),
        };
        if (labelMap[action]) {
          showQuickToast(labelMap[action]!);
        }
      } catch (err) {
        showQuickToast(
          err instanceof Error ? err.message : tr('操作失败', 'Action failed')
        );
      }
    },
    [
      selectedAccountId,
      activeFolderId,
      contactSortMode,
      debouncedSearch,
      listViewMode,
      loadOverview,
      loadFolders,
      loadContacts,
      loadMessages,
      mergeKnownSenders,
      showQuickToast,
      tr,
    ]
  );

  const handleOpenCreateFolder = useCallback((initialSenderKeyArg = '') => {
    setEditingFolder(null);
    setInitialFolderSenderKey(initialSenderKeyArg);
    setFolderModalOpen(true);
  }, []);

  const handleEditFolder = useCallback((folder: TGCustomFolder) => {
    setEditingFolder(folder);
    setInitialFolderSenderKey('');
    setFolderModalOpen(true);
  }, []);

  const handleSaveFolder = useCallback(
    async (input: TGCustomFolderInput, editingId?: number) => {
      if (editingId && editingId > 0) {
        await api.updateTGFolder(editingId, input);
      } else {
        const created = await api.createTGFolder(input);
        if (created?.id) {
          setActiveFolderId(created.id);
          setActiveContact(null);
        }
      }
      await loadFolders();
      if (listViewMode === 'contacts') {
        void loadContacts(true, true);
      } else {
        void loadMessages(true, 0, true);
      }
      showQuickToast(
        editingId
          ? tr('已更新分类文件夹', 'Folder updated')
          : tr('已新建分类文件夹', 'Folder created')
      );
    },
    [loadFolders, loadContacts, loadMessages, listViewMode, showQuickToast, tr]
  );

  const handleDeleteFolder = useCallback(
    async (folderId: number) => {
      await api.deleteTGFolder(folderId);
      setActiveFolderId((prev) => (prev === folderId ? 0 : prev));
      await loadFolders();
      if (listViewMode === 'contacts') {
        void loadContacts(true, true);
      } else {
        void loadMessages(true, 0, true);
      }
      showQuickToast(tr('已删除分类文件夹', 'Folder deleted'));
    },
    [loadFolders, loadContacts, loadMessages, listViewMode, showQuickToast, tr]
  );

  const handleReorderFolders = useCallback(
    async (orderedIds: number[]) => {
      setCustomFolders((prev) => {
        const byId = new Map(prev.map((f) => [f.id, f]));
        const next: TGCustomFolder[] = [];
        for (const id of orderedIds) {
          const item = byId.get(id);
          if (item) {
            next.push(item);
            byId.delete(id);
          }
        }
        for (const rest of byId.values()) next.push(rest);
        return next;
      });
      try {
        const res = await api.reorderTGFolders(orderedIds);
        if (Array.isArray(res?.folders)) setCustomFolders(res.folders);
      } catch {
        void loadFolders();
      }
    },
    [loadFolders]
  );

  const handleToggleFolderMembership = useCallback(
    async (folderId: number, senderKey: string) => {
      const skNorm = senderKey.trim().toLowerCase();
      if (!skNorm) return;
      try {
        const res = await api.updateTGFolderMembership(folderId, skNorm, 'toggle');
        await loadFolders();
        if (activeFolderId === folderId) {
          if (listViewMode === 'contacts') {
            void loadContacts(true, true);
          } else {
            void loadMessages(true, 0, true);
          }
        }
        const targetFolder = customFolders.find((f) => f.id === folderId);
        showQuickToast(
          res.in_folder
            ? tr(
                `已归入「${targetFolder?.name || '文件夹'}」`,
                `Added to ${targetFolder?.name || 'folder'}`
              )
            : tr(
                `已移出「${targetFolder?.name || '文件夹'}」`,
                `Removed from ${targetFolder?.name || 'folder'}`
              )
        );
      } catch (err) {
        showQuickToast(
          err instanceof Error ? err.message : tr('分类操作失败', 'Failed to update folder')
        );
      }
    },
    [
      activeFolderId,
      listViewMode,
      customFolders,
      loadFolders,
      loadContacts,
      loadMessages,
      showQuickToast,
      tr,
    ]
  );

  const handleCopyToast = useCallback(
    (_text: string, toastLabel: string) => {
      showQuickToast(toastLabel);
    },
    [showQuickToast]
  );

  const handleComposeSent = useCallback(
    (_sent?: MessageSummary) => {
      clearClassicThreadCache();
      contactsLoadedScopeRef.current = '';
      messagesLoadedScopeRef.current = '';
      loadOverview();
      if (filterRef.current.listViewMode === 'contacts') {
        loadContactsRef.current(true, true).catch(() => null);
      } else {
        loadMessages(true, 0, true).catch(() => null);
      }
      setThreadRefreshToken((t) => t + 1);
      showSentToast(tr('邮件已发送', 'Email sent'));
    },
    [loadOverview, loadMessages, tr, showSentToast]
  );
  handleComposeSentRef.current = () => handleComposeSent();

  const openComposeFromSnapshot = useCallback((snapshot: ComposeUndoSnapshot) => {
    setRestoredUndoSnapshot(snapshot);
    setComposeConfig({
      open: true,
      mode: snapshot.mode,
      defaultAccountId: snapshot.accountId,
      defaultTo: snapshot.to,
      initialCc: snapshot.cc,
      initialSubject: snapshot.subject,
      initialBody: snapshot.body,
      replyToMsgId: snapshot.replyToMsgId,
      forwardFromMsgId: snapshot.forwardFromMsgId,
      forwardedAttachmentsHint: snapshot.forwardedAttachmentsHint,
      defaultIdentityId: snapshot.identityId > 0 ? snapshot.identityId : undefined,
      defaultFromEmail: snapshot.fromEmail || undefined,
      defaultFromName: snapshot.fromName || undefined,
      defaultReplyTo: snapshot.replyTo || undefined,
    });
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

  const handleOutboxUndo = useCallback(async () => {
    if (!outboxToast) return;
    const cur = outboxToast;
    dismissOutboxToastById(cur.id);
    try {
      await api.cancelOutbox(cur.id);
      if (cur.snapshot) {
        openComposeFromSnapshot(cur.snapshot);
      } else {
        showSentToast(tr('已撤回发送', 'Send canceled'));
      }
    } catch (err: unknown) {
      if (err instanceof ApiRequestError && err.status === 409) {
        showSentToast(tr('邮件已投递，无法撤回', 'Email already sent; cannot undo'), 4200);
      } else {
        showSentToast(
          err instanceof Error
            ? err.message
            : tr('撤回发送失败', 'Failed to cancel send'),
          4200
        );
      }
      clearClassicThreadCache();
      loadOverview();
      loadMessages(true, 0, true).catch(() => null);
    }
  }, [
    outboxToast,
    dismissOutboxToastById,
    openComposeFromSnapshot,
    showSentToast,
    tr,
    loadOverview,
    loadMessages,
  ]);

  const liveEditingAccount = useMemo(() => {
    if (!editingAccount) return null;
    return accounts.find((a) => a.id === editingAccount.id) || editingAccount;
  }, [editingAccount, accounts]);

  useWakeAutoSync(() => {
    loadOverview();
    loadMessages(true, 0, true).catch(() => null);
  });

  // 全局键盘快捷键：⌘K 命令面板、Alt+↑/↓ 或 J/K 切换邮件、S 星标、U 已读/未读、# 删除、C/R/A/F 写信回信
  useEffect(() => {
    const anyModalOpen =
      accountModalOpen ||
      settingsOpen ||
      composeConfig.open ||
      folderModalOpen ||
      shareLinksOpen ||
      shortcutsOpen;

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;

      const hasExternalOverlay =
        typeof document !== 'undefined' &&
        Boolean(document.querySelector('[data-mh-modal-open="1"]'));

      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        if ((anyModalOpen || hasExternalOverlay) && !paletteOpen) return;
        ev.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      const isEditable = isEditableEventTarget(ev.target, ev.isComposing);
      if (!isEditable) {
        const shortcutAction = matchGlobalMailShortcut({
          key: ev.key,
          code: ev.code,
          altKey: ev.altKey,
          metaKey: ev.metaKey,
          ctrlKey: ev.ctrlKey,
          shiftKey: ev.shiftKey,
        });
        if (shortcutAction === 'open_shortcuts') {
          if (!shortcutsOpen && (anyModalOpen || paletteOpen || hasExternalOverlay)) return;
          ev.preventDefault();
          setShortcutsOpen((v) => !v);
          return;
        }
        if (
          shortcutAction &&
          !shortcutsOpen &&
          !paletteOpen &&
          !anyModalOpen &&
          !hasExternalOverlay
        ) {
          ev.preventDefault();
          if (shortcutAction === 'toggle_immersive') {
            toggleDesktopSidebar(!getLiveDesktopSidebarCollapsed());
          } else if (shortcutAction === 'copy_otp') {
            void handleCopyOTPForShortcut();
          }
          return;
        }
      }

      if (anyModalOpen || paletteOpen || hasExternalOverlay) return;

      const stepSelectMessage = (delta: 1 | -1) => {
        if (messages.length === 0) return;
        const curIdx =
          selectedMessageId !== null
            ? messages.findIndex((m) => m.id === selectedMessageId)
            : -1;
        const hasMorePending =
          !listExhausted && messages.length < totalMessages;
        if (
          delta > 0 &&
          curIdx === messages.length - 1 &&
          hasMorePending
        ) {
          handleLoadMoreMessages(false);
          return;
        }
        const nextIdx =
          curIdx < 0
            ? delta > 0
              ? 0
              : messages.length - 1
            : (curIdx + delta + messages.length) % messages.length;
        void handleSelectMessage(messages[nextIdx]);
        if (delta > 0 && nextIdx >= messages.length - 4 && hasMorePending) {
          handleLoadMoreMessages(false);
        }
      };

      if (
        !isEditable &&
        ev.altKey &&
        !ev.metaKey &&
        !ev.ctrlKey &&
        !ev.shiftKey
      ) {
        const nextLayout = resolveClassicLayoutShortcutDigit(ev.code, ev.key);
        if (nextLayout) {
          ev.preventDefault();
          setClassicLayoutStyle(nextLayout);
          return;
        }
      }

      if (
        !isEditable &&
        ((ev.altKey && (ev.key.toLowerCase() === 'b' || ev.code === 'KeyB')) ||
          ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && ev.key === '\\'))
      ) {
        ev.preventDefault();
        toggleDesktopSidebar(!getLiveDesktopSidebarCollapsed());
        return;
      }

      if (
        ev.altKey &&
        !isEditable &&
        (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') &&
        messages.length > 0
      ) {
        ev.preventDefault();
        stepSelectMessage(ev.key === 'ArrowDown' ? 1 : -1);
        return;
      }

      // 纯键盘流单键快捷键（严格要求无 meta / ctrl / alt 修饰键且不在输入框内）
      if (!isEditable && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        const currentSummary =
          selectedMessageId !== null
            ? messages.find((m) => m.id === selectedMessageId) || detail
            : detail;

        if (!ev.shiftKey) {
          const lowKey = ev.key.toLowerCase();
          if (ev.key === '/') {
            ev.preventDefault();
            window.dispatchEvent(new CustomEvent('maillite:focus-search'));
            return;
          }
          if (lowKey === 'j') {
            ev.preventDefault();
            stepSelectMessage(1);
            return;
          }
          if (lowKey === 'k') {
            ev.preventDefault();
            stepSelectMessage(-1);
            return;
          }
          if (lowKey === 's' && currentSummary) {
            ev.preventDefault();
            void handleToggleStarInList(currentSummary);
            return;
          }
          if (lowKey === 'u' && currentSummary) {
            ev.preventDefault();
            void handleToggleReadMessage(currentSummary);
            return;
          }

          if (!IS_LITE_EDITION) {
            if (lowKey === 'h' && currentSummary) {
              ev.preventDefault();
              openSnoozeForMessage(
                currentSummary.id,
                currentSummary.subject,
                (currentSummary as MessageSummary).snoozed_until,
                (currentSummary as MessageSummary).snooze_note
              );
              return;
            }
            if (lowKey === 't' && currentSummary) {
              ev.preventDefault();
              void handleConvertMessageToTask(currentSummary);
              return;
            }
            if (lowKey === 'c') {
              ev.preventDefault();
              handleOpenNewCompose();
              return;
            }
            if (lowKey === 'r' && detail) {
              ev.preventDefault();
              void handleOpenDetailCompose(detail, 'reply');
              return;
            }
            if (lowKey === 'a' && detail) {
              ev.preventDefault();
              void handleOpenDetailCompose(detail, 'reply_all');
              return;
            }
            if (lowKey === 'f' && detail) {
              ev.preventDefault();
              void handleOpenDetailCompose(detail, 'forward');
              return;
            }
          }
        }

        if (
          (ev.key === '#' || ev.key === 'Delete' || ev.key === 'Backspace') &&
          currentSummary
        ) {
          ev.preventDefault();
          void handleDeleteMessage(currentSummary);
          return;
        }
      }

      if (ev.key === 'Escape') {
        if (searchInput) {
          setSearchInput('');
          return;
        }
        if (activeContact) {
          handleExitContactDrill();
          return;
        }
        if (mobileReading) {
          handleBackMobileFromDetail();
          return;
        }
        if (!isEditable && (detail || selectedMessageId !== null)) {
          setDetail(null);
          setSelectedMessageId(null);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    accountModalOpen,
    settingsOpen,
    composeConfig.open,
    folderModalOpen,
    shareLinksOpen,
    paletteOpen,
    shortcutsOpen,
    handleCopyOTPForShortcut,
    activeContact,
    handleExitContactDrill,
    messages,
    selectedMessageId,
    searchInput,
    mobileReading,
    detail,
    handleSelectMessage,
    handleToggleStarInList,
    handleToggleReadMessage,
    handleDeleteMessage,
    handleOpenNewCompose,
    handleOpenDetailCompose,
    handleBackMobileFromDetail,
    listExhausted,
    totalMessages,
    handleLoadMoreMessages,
    getLiveDesktopSidebarCollapsed,
    toggleDesktopSidebar,
    setClassicLayoutStyle,
  ]);

  const handleReorderAccounts = useCallback(
    async (orderedIds: number[]) => {
      setAccounts((prev) => applyAccountOrder(prev, orderedIds));
      try {
        const updated = await api.reorderAccounts(orderedIds);
        setAccounts(updated);
      } catch {
        loadOverview();
      }
    },
    [loadOverview]
  );

  const activeAccount = useMemo(
    () =>
      selectedAccountId > 0
        ? accounts.find((a) => a.id === selectedAccountId) || null
        : null,
    [selectedAccountId, accounts]
  );

  const activeFolder = useMemo(
    () =>
      activeFolderId > 0
        ? customFolders.find((f) => f.id === activeFolderId) || null
        : null,
    [activeFolderId, customFolders]
  );

  const senderThreadByKey = useMemo(() => {
    const map = new Map<string, SenderThread>();
    for (const s of allKnownSenders) {
      map.set(s.sender_key.trim().toLowerCase(), s);
    }
    for (const s of contacts) {
      const key = s.sender_key.trim().toLowerCase();
      const existing = map.get(key);
      const mergedAccountIds = mergeSenderAccountIds({
        prevIds: existing?.account_ids,
        incomingIds: s.account_ids,
        fallbackAccountId: s.last_account_id,
      });
      map.set(key, {
        ...existing,
        ...s,
        account_ids:
          mergedAccountIds.length > 0
            ? mergedAccountIds
            : s.account_ids ?? existing?.account_ids,
        account_count: Math.max(
          mergedAccountIds.length,
          s.account_count || 0,
          existing?.account_count || 0
        ),
      });
    }
    return map;
  }, [allKnownSenders, contacts]);
  const senderThreadByKeyRef = useRef(senderThreadByKey);
  senderThreadByKeyRef.current = senderThreadByKey;

  const activeContactAccountIds = useMemo<ReadonlySet<number> | null>(() => {
    if (!activeContact) return null;
    const key = activeContact.senderKey.trim().toLowerCase();
    if (!key) return null;
    const ids = mergeSenderAccountIds({
      prevIds: authoritativeSenderAccountsRef.current.get(key),
      incomingIds: senderThreadByKey.get(key)?.account_ids,
      fallbackAccountId: senderThreadByKey.get(key)?.last_account_id,
    });
    return ids.length > 0 ? new Set<number>(ids) : null;
  }, [activeContact, senderThreadByKey]);

  const pendingDetailSummary = useMemo(() => {
    if (selectedMessageId === null) return null;
    if (detail && detail.id === selectedMessageId) return null;
    return messages.find((m) => m.id === selectedMessageId) || null;
  }, [selectedMessageId, detail, messages]);

  const detailContactTargetPrevRef = useRef<ClassicContactDrillTarget | null>(null);
  const isWaitingFallbackScope =
    !detail &&
    !pendingDetailSummary &&
    !activeContact &&
    ((listViewMode === 'contacts' && contactsLoading) ||
      (listViewMode !== 'contacts' && loadingList));

  const detailContactTarget = useMemo(() => {
    // 切换左栏邮箱/筛选且原联系人已跳变退出、新列表尚在加载的 ~15ms 期间：
    // 冻结上一个目标，绝不拿旧列表的 contacts[0]/messages[0] 当跳板导致右栏二次连跳
    if (isWaitingFallbackScope && detailContactTargetPrevRef.current) {
      return detailContactTargetPrevRef.current;
    }
    const activeMail = detail || pendingDetailSummary;
    const fallbackContact =
      !activeMail && !activeContact && listViewMode === 'contacts'
        ? contacts[0] || null
        : null;
    const fallbackMail =
      !activeMail && !activeContact && listViewMode !== 'contacts'
        ? messages[0] || null
        : null;
    const refMail = activeMail || (detailViewMode === 'thread' ? fallbackMail : null);
    const rawKey = refMail
      ? (
          refMail.sender_key ||
          computeConversationKey(
            refMail.direction,
            refMail.from_address,
            refMail.from_name,
            refMail.to_address
          )
        )
          .trim()
          .toLowerCase()
      : activeContact?.senderKey ||
        (detailViewMode === 'thread' ? fallbackContact?.sender_key?.trim().toLowerCase() || '' : '');
    const knownSender = rawKey ? senderThreadByKey.get(rawKey) || null : null;
    const next = resolveClassicDetailContactTarget({
      activeMail,
      activeContact,
      knownSender,
      detailViewMode,
      fallbackMail,
      fallbackContact,
    });
    const prev = detailContactTargetPrevRef.current;
    if (
      prev === next ||
      (prev &&
        next &&
        prev.senderKey === next.senderKey &&
        prev.senderName === next.senderName &&
        prev.senderAddress === next.senderAddress)
    ) {
      detailContactTargetPrevRef.current = prev;
      return prev;
    }
    detailContactTargetPrevRef.current = next;
    return next;
  }, [
    isWaitingFallbackScope,
    detail,
    pendingDetailSummary,
    activeContact,
    senderThreadByKey,
    detailViewMode,
    listViewMode,
    messages,
    contacts,
  ]);
  detailContactTargetRef.current = detailContactTarget;

  const detailContactSenderThread = useMemo(() => {
    if (!detailContactTarget) return null;
    return senderThreadByKey.get(detailContactTarget.senderKey) || null;
  }, [detailContactTarget, senderThreadByKey]);

  activeClassicScopeKeyRef.current =
    detailViewMode === 'thread' && detailContactTarget
      ? `${detailContactTarget.senderKey.trim().toLowerCase()}|${selectedAccountId}|${
          selectedFilter === 'spam' ? 'spam' : 'all'
        }`
      : null;

  // 切后台/宿主不可见 60s 后裁剪大正文缓存，仅保留当前正在阅读的条目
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
      detailCacheRef.current.pruneExcept(selectedMessageIdRef.current);
      const activeScopeKey = activeClassicScopeKeyRef.current;
      if (activeScopeKey) {
        pruneClassicThreadCacheExcept(activeScopeKey);
      } else {
        clearClassicThreadCache();
      }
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

  // 宿主菜单「释放内存」：裁剪单封详情缓存与聚合会话快照（不重新加载界面、不丢当前会话）
  useEffect(() => {
    return registerMemoryReleaser(() => {
      const freedDetail = detailCacheRef.current.pruneExcept(
        selectedMessageIdRef.current
      );
      const activeScopeKey = activeClassicScopeKeyRef.current;
      if (activeScopeKey) {
        return freedDetail + pruneClassicThreadCacheExcept(activeScopeKey);
      }
      clearClassicThreadCache();
      return freedDetail;
    });
  }, []);

  // 单封详情切换邮件时释放上一封已渲染的正文；聚合线程视图自己管理作用域
  useLayoutEffect(() => {
    if (detailViewMode === 'thread' && detailContactTarget) return;
    setRenderScope('classic:single:' + (selectedMessageId || 0));
  }, [detailViewMode, detailContactTarget, selectedMessageId]);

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

  // 根组件卸载（如切到 /tg）时彻底释放模块级聚合会话缓存
  useEffect(() => {
    return () => {
      clearClassicThreadCache();
    };
  }, []);

  handleSelectMessageRef.current = handleSelectMessage;

  const handleSelectContactSubMessage = useCallback(
    (msg: MessageSummary, contact: ClassicContactDrillTarget) => {
      const normalizedKey = (contact.senderKey || '').trim().toLowerCase();
      if (normalizedKey) {
        setActiveContact({
          senderKey: normalizedKey,
          senderName: contact.senderName || contact.senderAddress || normalizedKey,
          senderAddress: contact.senderAddress || normalizedKey,
        });
        if (!msg.is_read && msg.direction !== 'outbound') {
          setContacts((prev) =>
            prev.map((c) =>
              c.sender_key.trim().toLowerCase() === normalizedKey
                ? { ...c, unread_count: Math.max(0, c.unread_count - 1) }
                : c
            )
          );
        }
      }
      void handleSelectMessage(msg);
    },
    [handleSelectMessage]
  );

  const handleFilterContactInMessages = useCallback(
    (contact: ClassicContactDrillTarget) => {
      const normalizedKey = (contact.senderKey || '').trim().toLowerCase();
      if (!normalizedKey) return;
      setListViewMode('messages');
      setActiveContact({
        senderKey: normalizedKey,
        senderName: contact.senderName || contact.senderAddress || normalizedKey,
        senderAddress: contact.senderAddress || normalizedKey,
      });
      detailReqSeqRef.current += 1;
      setDetail(null);
      setSelectedMessageId(null);
      handleChangeDetailViewMode('thread');
    },
    [handleChangeDetailViewMode]
  );

  const handleOpenContactThread = useCallback(
    (msg: MessageSummary) => {
      handleChangeDetailViewMode('thread');
      void handleSelectMessage(msg);
    },
    [handleChangeDetailViewMode, handleSelectMessage]
  );

  const handleSelectMessageFromThread = useCallback(
    (msg: MessageSummary, switchToSingle = false) => {
      if (switchToSingle) {
        handleChangeDetailViewMode('single');
      }
      void handleSelectMessage(msg);
    },
    [handleChangeDetailViewMode, handleSelectMessage]
  );

  const handleOpenComposeFromThread = useCallback(
    (params: {
      mode: ComposeMode;
      defaultAccountId?: number;
      defaultTo?: string;
      initialCc?: string;
      initialSubject?: string;
      initialBody?: string;
      replyToMsgId?: number;
      forwardFromMsgId?: number;
      forwardedAttachmentsHint?: Attachment[];
      defaultIdentityId?: number;
      defaultFromEmail?: string;
      defaultFromName?: string;
      defaultReplyTo?: string;
    }) => {
      setComposeConfig({
        open: true,
        ...params,
      });
    },
    []
  );

  const handleTranslationUpdated = useCallback(
    (messageId: number, patch: MailTranslationPatch) => {
      detailCacheRef.current.patch(messageId, (d) => ({ ...d, ...patch }));
      patchClassicThreadCacheMessage(messageId, (m) => ({ ...m, ...patch }));
      setDetail((prev) =>
        prev && prev.id === messageId ? { ...prev, ...patch } : prev
      );
    },
    []
  );

  const sidebarCounts = useMemo(
    () =>
      resolveSidebarDisplayCounts({
        globalCounts: counts,
        scopedCounts: scopedOverview?.counts ?? null,
        scopedAccountId: scopedOverview?.accountId ?? 0,
        selectedAccountId,
        activeAccount,
      }),
    [counts, scopedOverview, selectedAccountId, activeAccount]
  );

  const currentListTitle = useMemo(() => {
    const filterTitle = (() => {
      switch (selectedFilter) {
        case 'unread':
          return tr('未读邮件', 'Unread');
        case 'otp':
          return tr('验证码', 'OTP');
        case 'starred':
          return tr('星标邮件', 'Starred');
        case 'sent':
          return tr('已发送', 'Sent');
        case 'spam':
          return tr('垃圾邮件', 'Spam');
        case 'feedback':
          return tr('官方反馈 Bot', 'Feedback Bot');
        case 'tasks':
          return tr('待办', 'Tasks');
        case 'calendar':
          return tr('日程', 'Calendar');
        case 'meetings':
          return tr('会议', 'Meetings');
        case 'snoozed':
          return tr('稍后处理', 'Snoozed');
        default:
          return tr('全部收件', 'Inbox');
      }
    })();

    if (selectedAccountId > 0) {
      const accTitle = activeAccount
        ? activeAccount.display_name || activeAccount.email
        : tr('账号收件箱', 'Mailbox');
      // 收件箱本身已是默认语义，不再叠加重复后缀
      return selectedFilter === 'all'
        ? accTitle
        : `${accTitle} · ${filterTitle}`;
    }
    // 全部邮箱范围下，标题直接使用当前智能信箱名（如「全部收件」「未读邮件」），避免「全部邮箱 · 全部收件」重复
    return filterTitle;
  }, [selectedAccountId, activeAccount, selectedFilter, tr]);

  const handleSwitchTGLink = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (
        !onNavigateTelegram ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        e.button !== 0
      ) {
        return;
      }
      e.preventDefault();
      onNavigateTelegram();
    },
    [onNavigateTelegram]
  );

  const handleOpenMobileMenu = useCallback(() => setMobileMenuOpen(true), []);
  const handleCloseMobileMenu = useCallback(() => setMobileMenuOpen(false), []);
  const handleCollapseDesktopSidebar = useCallback(
    () => toggleDesktopSidebar(true),
    [toggleDesktopSidebar]
  );
  const handleExpandDesktopSidebar = useCallback(
    () => toggleDesktopSidebar(false),
    [toggleDesktopSidebar]
  );
  const handleOpenPalette = useCallback(() => setPaletteOpen(true), []);
  const handleOpenSettings = useCallback(() => setSettingsOpen(true), []);
  const handleOpenSidebarSettings = useCallback(() => {
    setMobileMenuOpen(false);
    setSettingsOpen(true);
  }, []);
  const handleOpenSidebarAddAccount = useCallback(() => {
    setMobileMenuOpen(false);
    setEditingAccount(null);
    setAccountModalTab('single');
    setAccountModalOpen(true);
  }, []);
  const handleEditSidebarAccount = useCallback((acc: Account) => {
    setMobileMenuOpen(false);
    setEditingAccount(acc);
    setAccountModalOpen(true);
  }, []);
  const oauthReauthAccounts = useMemo(() => {
    if (!IS_LITE_EDITION) return [];
    return accounts.filter(
      (acc) =>
        acc.status === 'error' &&
        Boolean(parseAccountConnectionError(acc.last_error).oauthReauthNeeded)
    );
  }, [accounts]);
  const handleEditAccountModal = useCallback((acc: Account) => {
    setEditingAccount(acc);
    setAccountModalOpen(true);
  }, []);
  const handleOpenShareLinks = useCallback((acc?: Account | null) => {
    setShareLinksAccountId(acc?.id ?? null);
    setShareLinksOpen(true);
  }, []);
  const handleOpenSidebarShareLinks = useCallback(
    (acc?: Account) => {
      setMobileMenuOpen(false);
      handleOpenShareLinks(
        acc ??
          (selectedAccountId > 0
            ? accounts.find((item) => item.id === selectedAccountId) || null
            : null)
      );
    },
    [handleOpenShareLinks, selectedAccountId, accounts]
  );
  const handleDetailReply = useCallback(
    (d: MessageDetailType) => void handleOpenDetailCompose(d, 'reply'),
    [handleOpenDetailCompose]
  );
  const handleDetailReplyAll = useCallback(
    (d: MessageDetailType) => void handleOpenDetailCompose(d, 'reply_all'),
    [handleOpenDetailCompose]
  );
  const handleDetailForward = useCallback(
    (d: MessageDetailType) => void handleOpenDetailCompose(d, 'forward'),
    [handleOpenDetailCompose]
  );

  const handleListReply = useCallback(
    (m: MessageSummary) => void handleSummaryCompose(m, 'reply'),
    [handleSummaryCompose]
  );
  const handleListReplyAll = useCallback(
    (m: MessageSummary) => void handleSummaryCompose(m, 'reply_all'),
    [handleSummaryCompose]
  );
  const handleListForward = useCallback(
    (m: MessageSummary) => void handleSummaryCompose(m, 'forward'),
    [handleSummaryCompose]
  );
  const handleUnblockSender = useCallback(
    (sk: string) => void handlePrefAction(sk, 'unblock'),
    [handlePrefAction]
  );

  return (
    <div
      data-classic-layout={classicLayoutStyle}
      data-mh-palette={resolvedTheme === 'light' ? 'warm-paper' : undefined}
      className={`classic-editorial-workbench h-dvh w-screen flex overflow-hidden relative desktop-workbench-shell ${
        isTriIslands
          ? 'bg-white md:bg-[#ebeef3] text-[#1d1d1f] dark:bg-tg-canvas md:dark:bg-[#111113] dark:text-tg-text md:p-2.5 md:gap-2.5'
          : 'bg-white md:bg-[#EFEEEA] text-[#1C1B19] dark:bg-[#141416] md:dark:bg-[#141416] dark:text-[#F2F1ED] md:p-0 md:gap-0'
      }`}
    >
      <WallpaperStage target="classic" resolvedTheme={resolvedTheme} />
      {IS_LITE_EDITION && LazyOTPWaitingRadarBar && (
        <Suspense fallback={null}>
          <LazyOTPWaitingRadarBar onLocateMessage={handleLocateRadarMessage} />
        </Suspense>
      )}
      {/* 仅在顶部 10px 外沿缝隙提供原生拖窗热区，避免根容器挂载 desktop-drag-region 导致子面板与所有弹窗继承拖拽属性 */}
      <div
        aria-hidden="true"
        className="hidden md:block absolute inset-x-0 top-0 h-2.5 z-1 desktop-drag-region"
      />
      {IS_LITE_EDITION && oauthReauthAccounts.length > 0 && !oauthBannerDismissed && (
        <div className="absolute left-1/2 top-3 -translate-x-1/2 z-40 pointer-events-auto desktop-no-drag flex items-center gap-2 max-w-[92vw] px-3 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/85 border border-amber-300 dark:border-amber-700/70 text-amber-900 dark:text-amber-100 text-[11.5px] shadow-sm">
          <span className="truncate">
            {tr(
              `检测到 ${oauthReauthAccounts.length} 个邮箱 OAuth2 授权已失效（如 ${oauthReauthAccounts[0].email}）`,
              `${oauthReauthAccounts.length} mailbox OAuth2 authorization(s) expired (e.g. ${oauthReauthAccounts[0].email})`
            )}
          </span>
          <button
            type="button"
            onClick={() => handleEditAccountModal(oauthReauthAccounts[0])}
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
      <Sidebar
        counts={sidebarCounts}
        accounts={accounts}
        accountGroups={IS_LITE_EDITION ? accountGroups : undefined}
        selectedFilter={selectedFilter}
        selectedAccountId={selectedAccountId}
        layoutStyle={classicLayoutStyle}
        sseConnected={sseConnected}
        themeMode={themeMode}
        resolvedTheme={resolvedTheme}
        onToggleTheme={toggleQuickTheme}
        onSwitchTelegram={handleSwitchTGLink}
        desktopCollapsed={sidebarCollapsed}
        expandedWidthPx={
          sidebarPreferredWidth !== null ? effectiveSidebarWidth : null
        }
        resizeHandle={
          <PaneResizeHandle
            anchor="left"
            motionSide="left"
            dataHookAttr="classic-left"
            preferredWidth={sidebarPreferredWidth}
            bounds={sidebarBounds}
            collapsed={sidebarCollapsed}
            onChangeWidth={handleChangeSidebarWidth}
            onChangeCollapsed={toggleDesktopSidebar}
            ariaLabel={tr('调整左侧邮箱栏宽度', 'Resize mailbox sidebar')}
            title={
              sidebarCollapsed
                ? tr(
                    '点击或向右拖动展开左侧邮箱栏 (Alt+B)',
                    'Click or drag right to expand sidebar (Alt+B)'
                  )
                : tr(
                    '左右拖动调整宽度 · 双击恢复默认 · 拖至最左收起为窄轨',
                    'Drag to resize · Double-click to reset · Drag far left to collapse'
                  )
            }
            className={
              isTriIslands
                ? 'absolute -right-2.5 inset-y-5 w-2.5 z-20'
                : 'absolute -right-1.5 inset-y-4 w-3 z-20'
            }
          />
        }
        mobileOpen={mobileMenuOpen}
        onCloseMobile={handleCloseMobileMenu}
        onCollapseDesktop={handleCollapseDesktopSidebar}
        onExpandDesktop={handleExpandDesktopSidebar}
        onSelectFilter={handleSelectFilter}
        activeContactAccountIds={activeContactAccountIds}
        savedSearches={savedSearches}
        onSelectSavedSearch={handleSelectSavedSearch}
        onDeleteSavedSearch={handleDeleteSavedSearch}
        customFolders={customFolders}
        activeFolderId={activeFolderId}
        onSelectFolder={handleSelectFolder}
        onOpenCreateFolder={handleOpenCreateFolder}
        onEditFolder={handleEditFolder}
        onReorderFolders={handleReorderFolders}
        onOpenCompose={!IS_LITE_EDITION ? handleOpenNewCompose : undefined}
        onClickFeedback={!IS_LITE_EDITION ? handleSidebarFeedbackClick : undefined}
        onOpenAddAccount={handleOpenSidebarAddAccount}
        onEditAccount={handleEditSidebarAccount}
        onOpenShareLinks={handleOpenSidebarShareLinks}
        onSyncAll={handleSyncAll}
        syncingAll={syncingAll}
        syncingAccountId={syncingAccountId}
        onSyncAccount={handleSyncSingleAccount}
        onFullSyncAccount={handleFullSyncSingleAccount}
        onReorderAccounts={handleReorderAccounts}
        onOpenSettings={handleOpenSidebarSettings}
      />

      <div
        className={`${
          mobileReading ? 'hidden md:flex' : 'flex'
        } w-full md:w-auto h-full shrink-0 relative`}
      >
        {!IS_LITE_EDITION && LazyClassicActionCenterPane && isActionCenterFilter(selectedFilter) ? (
          <Suspense fallback={null}>
            <LazyClassicActionCenterPane
              filter={selectedFilter as 'tasks' | 'calendar' | 'meetings'}
              accountId={selectedAccountId}
              layoutStyle={classicLayoutStyle}
              listWidth={listWidth}
              refreshTick={actionRefreshTick}
              onOpenMessageById={(id) => void focusMessageById(id)}
              onChanged={handleActionDataChanged}
              onOpenMobileMenu={handleOpenMobileMenu}
              onOpenPalette={handleOpenPalette}
            />
          </Suspense>
        ) : (
        <MessageList
          messages={messages}
          total={totalMessages}
          counts={counts}
          selectedFilter={selectedFilter}
          selectedAccountId={selectedAccountId}
          layoutStyle={classicLayoutStyle}
          listWidth={listWidth}
          loading={loadingList}
          syncingAll={syncingAll}
          syncingSingleAccount={
            selectedAccountId > 0 && syncingAccountId === selectedAccountId
          }
          activeAccount={activeAccount}
          accounts={accounts}
          selectedMessageId={selectedMessageId}
          highlightedMessageId={highlightedMessageId}
          searchQuery={searchInput}
          searchSortMode={searchSortMode}
          onChangeSearchSortMode={setSearchSortMode}
          searchError={searchError}
          savedSearches={savedSearches}
          onSelectSavedSearch={handleSelectSavedSearch}
          onCommitSearch={handleCommitSearch}
          title={currentListTitle}
          themeMode={themeMode}
          resolvedTheme={resolvedTheme}
          onToggleTheme={toggleQuickTheme}
          onSwitchTelegram={handleSwitchTGLink}
          onOpenMobileMenu={handleOpenMobileMenu}
          onOpenPalette={handleOpenPalette}
          onOpenCompose={!IS_LITE_EDITION ? handleOpenNewCompose : undefined}
          onClickFeedback={!IS_LITE_EDITION ? handleSidebarFeedbackClick : undefined}
          onOpenFeedbackCompose={
            !IS_LITE_EDITION ? handleOpenFeedbackCompose : undefined
          }
          onEditAccount={handleEditAccountModal}
          onOpenSettings={handleOpenSettings}
          onOpenShareLinks={() => handleOpenSidebarShareLinks()}
          onSearchChange={setSearchInput}
          isCurrentSearchSaved={Boolean(matchedSavedSearch)}
          onToggleSaveCurrentSearch={handleToggleQuickSaveSearch}
          onSelectFilter={handleSelectFilter}
          onSelectMessage={handleSelectMessage}
          onPrefetchMessage={handlePrefetchSummary}
          onToggleStar={handleToggleStarInList}
          onToggleRead={handleToggleReadMessage}
          onDeleteMessage={handleDeleteMessage}
          onReplyMessage={!IS_LITE_EDITION ? handleListReply : undefined}
          onReplyAllMessage={!IS_LITE_EDITION ? handleListReplyAll : undefined}
          onForwardMessage={!IS_LITE_EDITION ? handleListForward : undefined}
          onSnoozeMessage={
            !IS_LITE_EDITION
              ? (m) =>
                  openSnoozeForMessage(
                    m.id,
                    m.subject,
                    m.snoozed_until,
                    m.snooze_note
                  )
              : undefined
          }
          onConvertToTask={
            !IS_LITE_EDITION ? (m) => void handleConvertMessageToTask(m) : undefined
          }
          onAddToCalendar={
            !IS_LITE_EDITION ? (m) => void handleAddMessageToCalendar(m) : undefined
          }
          onClearSnooze={
            !IS_LITE_EDITION ? (m) => void handleClearSnoozeMessage(m.id, m) : undefined
          }
          onComposeToContact={!IS_LITE_EDITION ? handleComposeToContact : undefined}
          onMarkAllRead={handleMarkAllRead}
          markingAllRead={markingAllRead}
          onBatchAction={handleBatchMessageAction}
          onBatchSenderPrefAction={handleBatchSenderPrefAction}
          onBatchAddSendersToFolder={handleBatchAddSendersToFolder}
          onMarkSenderRead={handleMarkSenderRead}
          onSyncAll={handleSyncAll}
          onSyncAccount={handleSyncSingleAccount}
          loadingMore={loadingMore}
          hasMore={!listExhausted && messages.length < totalMessages}
          loadMoreFailed={loadMoreFailed}
          onLoadMore={handleLoadMoreMessages}
          listViewMode={listViewMode}
          onChangeListViewMode={handleChangeListViewMode}
          customFolders={customFolders}
          activeFolder={activeFolder}
          onClearActiveFolder={() => setActiveFolderId(0)}
          onEditFolder={handleEditFolder}
          onOpenCreateFolder={handleOpenCreateFolder}
          onToggleFolderMembership={handleToggleFolderMembership}
          activeContact={activeContact}
          onViewContactMessages={handleViewContactMessages}
          onSelectContactSubMessage={handleSelectContactSubMessage}
          onFilterContactInMessages={handleFilterContactInMessages}
          contactSubMailRefreshToken={threadRefreshToken}
          onOpenContactThread={handleOpenContactThread}
          onExitContactDrill={handleExitContactDrill}
          onOpenInTelegram={onNavigateTelegram ? handleOpenInTelegram : undefined}
          onPrefAction={handlePrefAction}
          onCopyToast={handleCopyToast}
          contacts={contacts}
          contactsTotal={contactsTotal}
          contactsLoading={contactsLoading}
          contactsHasMore={!contactsExhausted && contacts.length < contactsTotal}
          contactsLoadingMore={contactsLoadingMore}
          onLoadMoreContacts={handleLoadMoreContacts}
          contactSortMode={contactSortMode}
          onChangeContactSortMode={setContactSortMode}
          senderThreadByKey={senderThreadByKey}
        />
        )}
        {/* 桌面端中栏与右栏交界隐形拖拽调宽热区（平时完全透明，悬停轻柔提示，支持双击恢复默认宽度） */}
        <PaneResizeHandle
          anchor="left"
          motionSide="left"
          dataHookAttr="classic-list"
          preferredWidth={listPreferredWidth}
          bounds={listBounds}
          onChangeWidth={handleChangeListWidth}
          ariaLabel={tr('调整邮件列表栏宽度', 'Resize message list')}
          title={tr(
            '左右拖动调整邮件列表宽度 · 双击恢复默认宽度',
            'Drag to resize message list · Double-click to reset'
          )}
          className={
            isTriIslands
              ? 'absolute -right-2.5 inset-y-5 w-2.5 z-20'
              : 'absolute -right-1.5 inset-y-4 w-3 z-20'
          }
        />
      </div>

      <div
        className={`${
          mobileReading ? 'flex' : 'hidden md:flex'
        } classic-detail-tray flex-1 min-w-0 h-full relative z-10 ${
          isTriIslands
            ? 'md:p-0 md:bg-transparent'
            : 'md:py-2.5 md:pr-2.5 md:pl-2 md:bg-[#F7F6F3] md:dark:bg-[#19191C]'
        }`}
      >
        <div
          aria-hidden="true"
          className="hidden md:block absolute inset-x-0 top-0 h-3 -z-10 desktop-drag-region"
        />
        {detailViewMode === 'thread' && detailContactTarget ? (
          <ClassicContactThreadView
            contact={detailContactTarget}
            senderThread={detailContactSenderThread}
            accounts={accounts}
            selectedAccountId={selectedAccountId}
            activeFilter={selectedFilter}
            scopePending={isWaitingFallbackScope}
            selectedMessageId={selectedMessageId}
            focusNonce={threadFocusNonce}
            refreshToken={threadRefreshToken}
            detailViewMode={detailViewMode}
            threadStyle={threadStyle}
            layoutStyle={classicLayoutStyle}
            resolvedTheme={resolvedTheme}
            unreadCount={counts.unread}
            accountCount={accounts.length}
            isContactDrilled={
              Boolean(activeContact) &&
              activeContact?.senderKey === detailContactTarget.senderKey
            }
            onClearAccountScope={() =>
              handleSelectFilter(
                selectedFilter === 'feedback' ? 'all' : selectedFilter,
                0,
                'clear_account'
              )
            }
            onChangeDetailViewMode={handleChangeDetailViewMode}
            onChangeThreadStyle={handleChangeThreadStyle}
            onBackMobile={handleBackMobileFromDetail}
            onOpenPalette={handleOpenPalette}
            onSelectMessageFromThread={handleSelectMessageFromThread}
            onViewContactMessages={handleViewContactMessages}
            onToggleRead={handleToggleReadMessage}
            onToggleStar={handleToggleStarInList}
            onDelete={handleDeleteMessage}
            onBatchAction={handleBatchMessageAction}
            onMarkSenderRead={handleMarkSenderRead}
            onOpenComposeWithDraft={
              !IS_LITE_EDITION ? handleOpenComposeFromThread : undefined
            }
            onTranslationUpdated={handleTranslationUpdated}
            onCopyToast={handleCopyToast}
          />
        ) : (
          <MessageDetail
            detail={detail}
            pendingSummary={pendingDetailSummary}
            loading={loadingDetail}
            resolvedTheme={resolvedTheme}
            layoutStyle={classicLayoutStyle}
            unreadCount={counts.unread}
            accountCount={accounts.length}
            accounts={accounts}
            moodMotionDeferred={messages.length > 0}
            detailViewMode={detailViewMode}
            onChangeDetailViewMode={handleChangeDetailViewMode}
            contactMessageCount={detailContactSenderThread?.total_count}
            onBackMobile={handleBackMobileFromDetail}
            onOpenPalette={handleOpenPalette}
            onToggleRead={handleToggleReadMessage}
            onToggleStar={handleToggleStarInList}
            onDelete={handleDeleteMessage}
            onTranslationUpdated={handleTranslationUpdated}
            onReply={!IS_LITE_EDITION ? handleDetailReply : undefined}
            onReplyAll={!IS_LITE_EDITION ? handleDetailReplyAll : undefined}
            onForward={!IS_LITE_EDITION ? handleDetailForward : undefined}
            onViewContactMessages={handleViewContactMessages}
            onUnblockSender={handleUnblockSender}
            onOpenSnooze={
              !IS_LITE_EDITION
                ? (id) => {
                    const d = detail && detail.id === id ? detail : null;
                    openSnoozeForMessage(
                      id,
                      d?.subject,
                      (d as MessageSummary | null)?.snoozed_until,
                      (d as MessageSummary | null)?.snooze_note
                    );
                  }
                : undefined
            }
            onClearSnooze={
              !IS_LITE_EDITION ? (id) => handleClearSnoozeMessage(id) : undefined
            }
            onConvertToTask={
              !IS_LITE_EDITION
                ? (id) => {
                    const target = detail && detail.id === id ? detail : messages.find((m) => m.id === id);
                    if (target) void handleConvertMessageToTask(target);
                  }
                : undefined
            }
            onAddToCalendar={
              !IS_LITE_EDITION
                ? (id) => {
                    const target = detail && detail.id === id ? detail : messages.find((m) => m.id === id);
                    if (target) void handleAddMessageToCalendar(target);
                  }
                : undefined
            }
            actionRefreshTick={actionRefreshTick}
            onDiagnoseOTP={IS_LITE_EDITION ? setDiagnoseMessageId : undefined}
            onFilterByAddress={IS_LITE_EDITION ? handleFilterBySubaddress : undefined}
          />
        )}
      </div>

      {/* 删除 / 发件人治理 5 秒底部无损恢复胶囊 */}
      <div className="fixed inset-x-0 bottom-5 z-50 flex justify-center pointer-events-none px-4">
        <AnimatedFloatingPresence
          show={Boolean(deleteUndo || batchPrefUndo)}
          kind="toast-bottom"
          className="pointer-events-auto desktop-no-drag"
        >
          <div className="px-4 py-2.5 rounded-full bg-slate-900/92 dark:bg-tg-elevated/96 backdrop-blur-xl border border-white/12 text-white text-xs shadow-2xl flex items-center gap-3 max-w-[92vw]">
            <span className="truncate">
              {(batchPrefUndo ?? retainedBatchPrefUndo)
                ? (batchPrefUndo ?? retainedBatchPrefUndo)?.label
                : (() => {
                    const n = (deleteUndo ?? retainedDeleteUndo)?.deletedIds?.length || 1;
                    return n > 1
                      ? tr(`已删除 ${n} 封邮件`, `Deleted ${n} emails`)
                      : tr('已移至删除', 'Moved to Trash');
                  })()}
            </span>
            <button
              type="button"
              onClick={() => {
                if (batchPrefUndo) {
                  void handleUndoBatchPref();
                } else {
                  void handleUndoDelete();
                }
              }}
              className={`mh-pressable shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-white font-semibold cursor-pointer ${
                IS_LITE_EDITION
                  ? 'bg-emerald-600 hover:bg-emerald-500'
                  : 'bg-tg-accent hover:bg-tg-accent-hover'
              }`}
            >
              <RotateCcw className="w-3 h-3" />
              <span>{tr('撤销', 'Undo')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (batchPrefUndo) {
                  dismissBatchPrefUndo();
                } else {
                  dismissDeleteUndo();
                }
              }}
              title={tr('关闭', 'Dismiss')}
              className="mh-pressable p-0.5 rounded-full text-white/60 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </AnimatedFloatingPresence>
      </div>

      {/* 待发/定时邮件胶囊 Toast（含撤销入口） */}
      <div className="fixed inset-x-0 bottom-5 z-50 flex justify-center pointer-events-none px-4">
        <AnimatedFloatingPresence
          show={Boolean(!deleteUndo && !batchPrefUndo && !sentToast && outboxToast)}
          kind="toast-bottom"
          className="pointer-events-auto desktop-no-drag"
        >
          <div className="px-4 py-2 rounded-full bg-slate-900/92 dark:bg-tg-elevated/96 backdrop-blur-xl border border-white/12 text-white text-xs shadow-xl flex items-center gap-2.5 max-w-[92vw]">
            <span className="truncate">
              {outboxToast?.message ?? retainedOutboxToast?.message}
            </span>
            {(outboxToast ?? retainedOutboxToast) ? (
              <button
                type="button"
                onClick={() => void handleOutboxUndo()}
                className="mh-pressable shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-blue-600 hover:bg-blue-500 dark:bg-tg-accent dark:hover:bg-tg-accent-hover text-white font-semibold cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{tr('撤销', 'Undo')}</span>
              </button>
            ) : null}
          </div>
        </AnimatedFloatingPresence>
      </div>

      {/* 发送成功轻量胶囊 Toast */}
      <div className="fixed inset-x-0 bottom-5 z-50 flex justify-center pointer-events-none px-4">
        <AnimatedFloatingPresence
          show={Boolean(!deleteUndo && !batchPrefUndo && !outboxToast && sentToast)}
          kind="toast-bottom"
          className="pointer-events-none desktop-no-drag"
        >
          <div className="px-4 py-2 rounded-full bg-slate-900/92 dark:bg-tg-elevated/96 backdrop-blur-xl border border-white/12 text-white text-xs shadow-xl flex items-center gap-2">
            <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>{sentToast ?? retainedSentToast}</span>
          </div>
        </AnimatedFloatingPresence>
      </div>

      {/* ⌘K / Ctrl+K 聚光灯全局搜索与快捷指令面板及其他重型弹窗（按需懒加载） */}
      <Suspense fallback={null}>
        {paletteOpen && (
          <LazyCommandPalette
            open={paletteOpen}
            counts={counts}
            accounts={accounts}
            recentMessages={messages}
            selectedFilter={selectedFilter}
            selectedAccountId={selectedAccountId}
            sidebarCollapsed={sidebarCollapsed}
            resolvedTheme={resolvedTheme}
            onClose={() => setPaletteOpen(false)}
            onSelectMessage={handleSelectMessage}
            onSelectFilter={handleSelectFilter}
            onSyncAll={handleSyncAll}
            onMarkAllRead={handleMarkAllRead}
            onToggleSidebar={() =>
              toggleDesktopSidebar(!getLiveDesktopSidebarCollapsed())
            }
            onOpenCompose={!IS_LITE_EDITION ? handleOpenNewCompose : undefined}
            onClickFeedback={!IS_LITE_EDITION ? handleSidebarFeedbackClick : undefined}
            onOpenAddAccount={() => {
              setEditingAccount(null);
              setAccountModalTab('single');
              setAccountModalOpen(true);
            }}
            onOpenBackupAccount={() => {
              setEditingAccount(null);
              setAccountModalTab('backup');
              setAccountModalOpen(true);
            }}
            onOpenShareLinks={() =>
              handleOpenShareLinks(
                selectedAccountId > 0
                  ? accounts.find((acc) => acc.id === selectedAccountId) || null
                  : null
              )
            }
            onEditAccount={(acc) => {
              setEditingAccount(acc);
              setAccountModalOpen(true);
            }}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenUpdates={() => setUpdateModalOpen(true)}
            onToggleTheme={toggleQuickTheme}
            onSwitchTelegram={onNavigateTelegram}
            currentSearch={searchInput}
            savedSearches={savedSearches}
            onApplySavedSearch={handleSelectSavedSearch}
            onApplySearchQuery={(q) => {
              handleCommitSearch(q);
              window.dispatchEvent(new CustomEvent('maillite:focus-search', { detail: { focus: false } }));
            }}
            onSaveCurrentSearch={handleSaveCurrentSearch}
            onOpenShortcuts={() => setShortcutsOpen(true)}
          />
        )}

        {shortcutsOpen && (
          <LazyShortcutsModal
            open={shortcutsOpen}
            onClose={() => setShortcutsOpen(false)}
          />
        )}

        {!IS_LITE_EDITION && LazyTelegramComposeModal && composeChunkMounted && (
          <LazyTelegramComposeModal
            open={composeConfig.open}
            accounts={accounts}
            mode={composeConfig.mode}
            defaultAccountId={composeConfig.defaultAccountId}
            defaultTo={composeConfig.defaultTo}
            initialCc={composeConfig.initialCc}
            initialSubject={composeConfig.initialSubject}
            initialBody={composeConfig.initialBody}
            replyToMsgId={composeConfig.replyToMsgId}
            forwardFromMsgId={composeConfig.forwardFromMsgId}
            forwardedAttachmentsHint={composeConfig.forwardedAttachmentsHint}
            defaultIdentityId={composeConfig.defaultIdentityId}
            defaultFromEmail={composeConfig.defaultFromEmail}
            defaultFromName={composeConfig.defaultFromName}
            defaultReplyTo={composeConfig.defaultReplyTo}
            restoredUndoSnapshot={restoredUndoSnapshot}
            onClose={() => {
              setComposeConfig((prev) => ({ ...prev, open: false }));
              setRestoredUndoSnapshot(null);
            }}
            onSent={handleComposeSent}
            onQueued={handleOutboxQueued}
          />
        )}

        {shareLinksOpen && (
          <LazyShareLinksModal
            open={shareLinksOpen}
            accounts={accounts}
            initialAccountId={shareLinksAccountId}
            onClose={() => setShareLinksOpen(false)}
          />
        )}

        {accountModalOpen && (
          <LazyAccountModal
            open={accountModalOpen}
            editingAccount={liveEditingAccount}
            initialTab={accountModalTab}
            accounts={accounts}
            onSelectAccount={setEditingAccount}
            onSyncAccount={handleSyncSingleAccount}
            presets={presets}
            onClose={() => setAccountModalOpen(false)}
            onSaved={() => {
              loadOverview();
              loadMessages(true, 0);
              if (IS_LITE_EDITION) void loadAccountGroups();
            }}
          />
        )}

        {settingsOpen && (
          <LazySettingsModal
            open={settingsOpen}
            viewContext="classic"
            accounts={accounts}
            onSwitchView={
              IS_LITE_EDITION
                ? (target) => {
                    if (target === 'tg') onNavigateTelegram?.();
                  }
                : undefined
            }
            onAccountsChanged={() => {
              loadOverview();
              loadMessages(true, 0);
              if (IS_LITE_EDITION) void loadAccountGroups();
            }}
            onClose={() => {
              setSettingsOpen(false);
              if (IS_LITE_EDITION) void loadAccountGroups();
            }}
          />
        )}

        {folderModalOpen && (
          <LazyTelegramFolderModal
            open={folderModalOpen}
            editingFolder={editingFolder}
            allFolders={customFolders}
            initialSenderKey={initialFolderSenderKey}
            accounts={accounts}
            knownSenders={allKnownSenders}
            onClose={() => {
              setFolderModalOpen(false);
              setEditingFolder(null);
              setInitialFolderSenderKey('');
            }}
            onSave={handleSaveFolder}
            onReorderFolders={handleReorderFolders}
            onDelete={handleDeleteFolder}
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

        {!IS_LITE_EDITION && LazyActionSnoozePopover && snoozeModal && (
          <LazyActionSnoozePopover
            open={Boolean(snoozeModal)}
            messageId={snoozeModal.messageId}
            messageSubject={snoozeModal.subject}
            currentSnoozedUntil={snoozeModal.snoozedUntil}
            currentSnoozeNote={snoozeModal.note}
            onClose={() => setSnoozeModal(null)}
            onDone={(res) => {
              const target = snoozeModal;
              setSnoozeModal(null);
              setActionRefreshTick((t) => t + 1);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === target.messageId
                    ? {
                        ...m,
                        snoozed_until: res.snoozedUntil,
                        snooze_note: res.cleared ? '' : res.note,
                      }
                    : m
                )
              );
              setDetail((prev) =>
                prev && prev.id === target.messageId
                  ? ({
                      ...prev,
                      snoozed_until: res.snoozedUntil,
                      snooze_note: res.cleared ? '' : res.note,
                    } as MessageDetailType)
                  : prev
              );
              void loadMessagesRef.current(true, 0, true).catch(() => null);
              void loadOverview(filterRef.current.selectedAccountId);
              showSentToast(
                res.cleared
                  ? tr('已恢复收件', 'Returned to inbox')
                  : tr('已稍后处理', 'Snoozed')
              );
            }}
            onError={(msg) => showSentToast(msg)}
          />
        )}
      </Suspense>
    </div>
  );
};
