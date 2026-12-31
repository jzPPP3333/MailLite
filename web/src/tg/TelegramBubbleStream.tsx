import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive, ArrowDown, ArrowUp, Ban, BellOff, Bug, Check, CheckSquare, ChevronDown, ChevronUp, Copy, Download, ExternalLink, Folder, FolderPlus, HelpCircle,
  CalendarPlus, Clock, KeyRound, Lightbulb, ListTodo, Loader2, Mail, MailOpen, MoreHorizontal, Paperclip,
  Search, ShieldCheck, Sparkles, Square, Star, Trash2, X,
} from 'lucide-react';
import {
  api, copyText, type Account, type Attachment, type BotInlineButton, type ChatBubbleMessage,
  type MessageDetail, type MessageSummary, type OTPBotSummary, type OutboxItemSummary, type SenderThread, type TGCustomFolder, type TGPrefAction,
} from '../api/client';
import {
  AttachmentPreviewModal,
  type PreviewAttachmentTarget,
} from '../components/AttachmentPreviewModal';
import { MessageAttachmentTray } from '../components/MessageAttachmentTray';
import { ToggleableTimestamp } from '../components/ToggleableTimestamp';
import { SenderAvatar } from '../components/SenderAvatar';
import { WallpaperStage } from '../components/WallpaperStage';
import { EmptyStageMood } from '../components/EmptyStageMood';
import { ActionSnoozePopover } from '../components/actions/ActionSnoozePopover';
import { buildTaskTitleFromMessage, computeDefaultCalendarSlot } from '../utils/actionsHelpers';
import {
  filterVisibleMessageAttachments,
  resolveBubbleTextShellState,
} from '../utils/attachmentPreview';
import {
  FeedbackVersionPicker,
  useFeedbackVersionState,
} from '../components/FeedbackVersionPicker';
import { IS_LITE_EDITION } from '../edition';
import {
  AnimatedFloatingPresence,
  usePopoverPresence,
  useRetainedValue,
} from '../hooks/useAnimeMotion';
import {
  runChatRoomSwitchAnimation,
  type CancellableMotionHandle,
  type ChatSwitchDirection,
} from '../utils/animeMotion';
import { useAppVisibility } from '../hooks/useAppVisibility';
import { useI18n } from '../i18n';
import { useMailDisplayPrefs, type DefaultMailBodyMode } from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import type { ActiveChatTarget, TGViewMode } from './TelegramChatList';
import { isStaleSameLangTranslation } from '../utils/mailLanguage';
import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  buildOfficialFeedbackMailto,
  getOfficialFeedbackBotName,
  getOfficialFeedbackQuickTopics,
  isOfficialFeedbackEmail,
  isOfficialFeedbackOutbound,
  resolveOfficialFeedbackDisplayName,
  type FeedbackQuickTopicKey,
  type FeedbackVersionSelection,
} from '../utils/officialFeedback';
import { shouldAutoLoadOlderOnScrollUp } from '../utils/pagination';
import {
  PANE_TRANSITION_SETTLED_EVENT,
  PANE_TRANSITION_START_EVENT,
  isPaneTransitioning,
} from '../utils/paneMotionCoordinator';
import {
  TG_STREAM_LOADING_DELAY_MS,
  computeBodyToggleScrollTop,
  computeBudgetedRichHydrationSet,
  computePaneResizeAnchorScrollTop,
  computePrependScrollCompensation,
  computeReadingAnchorScrollTop,
  evaluateStickyBottomOnScroll,
  resolveInitialStreamScrollAction,
  type BodyToggleScrollAnchor,
  type BodyToggleScrollMode,
  type PaneResizeScrollAnchor,
  type PrependAnchorSnapshot,
  type ReadingScrollAnchor,
  type SnapBottomRequest,
} from '../utils/tgScrollState';
import { buildComposePresetFromDetail, type ComposeMode } from '../utils/mailReply';
import type { ComposeUndoSnapshot } from './TelegramComposeModal';
import {
  extractBubbleSelectedText,
  isEditableContextMenuTarget,
  normalizeContextMenuLinkHref,
  shouldFetchFullDetailForForward,
} from '../utils/tgBubbleContextMenu';
import {
  TelegramBodyModeSwitcher,
  TelegramMessageAccountBadge,
  TelegramMessageBody,
  resolveMessageBodyState,
} from './stream/TelegramMessageBody';
import { SearchHighlightText } from '../components/SearchHighlightText';
import { extractSearchHighlightTerms } from '../utils/searchQuery';
import {
  TelegramMessageContextMenu,
  type BubbleContextMenuState,
} from './stream/TelegramMessageContextMenu';
import { TelegramBubbleReplyQuote } from './stream/TelegramBubbleReplyQuote';
import { resolveAccountCompactLabel } from '../utils/accountCompactLabel';
import { TelegramReplyDock } from './stream/TelegramReplyDock';
import {
  buildReplyLookupIndex,
  clearQuotedReplyDraft,
  resolveBubbleReplyTarget,
  resolveEffectiveQuotedMessage,
  writeQuotedReplyDraft,
} from '../utils/tgReplyQuote';
import {
  TelegramBotComposer,
  type OTPBotSubFilter,
} from './stream/TelegramBotComposer';
import {
  TelegramBotCardStream,
  TelegramBotInfoWelcomeCard,
  type BotStreamEntry,
} from './stream/TelegramBotCardStream';
import {
  TelegramHeaderPinnedBar,
  type FreshPinnedCandidate,
} from './stream/TelegramHeaderPinnedBar';
import { TelegramInlineButtons } from './stream/TelegramInlineButtons';
import {
  TelegramStreamHeader,
  TelegramUnreadDivider,
  resolveStreamHeaderMeta,
  type UnreadBannerSnapshot,
} from './stream/TelegramStreamHeader';
import { collectThreadAccountIds } from '../utils/tgViewSwitchState';
import {
  invertMailSelectionIds,
  pruneSelectedMailIds,
  selectAttachmentMailIds,
  selectMailIdRange,
  selectStarredMailIds,
  selectUnreadMailIds,
  summarizeMailSelection,
  toggleMailSelectionId,
  toggleSelectAllMailIds,
} from '../utils/mailSelection';
import {
  downloadMessageAttachmentsBatch,
  downloadMessagesEMLBatch,
} from '../platform/bridge';
import {
  countRemoteImagesInHTML,
  extractWaitingOnYouQuestions,
  formatTGDatePill,
  getAvatarGradient,
  getAvatarInitials,
  getDayKey,
  normalizeSubjectTopic,
} from './tgUtils';

export type { UnreadBannerSnapshot };

const MAX_REMOTE_TRACKER_COUNT_CACHE = 500;
const remoteTrackerCountCache = new Map<string, number>();

function getCachedRemoteTrackerCount(messageId: number, html: string | undefined): number {
  if (!html) return 0;
  const key = messageId > 0 ? `${messageId}|${html.length}` : '';
  if (key && remoteTrackerCountCache.has(key)) {
    return remoteTrackerCountCache.get(key) ?? 0;
  }
  const count = countRemoteImagesInHTML(html);
  if (key) {
    if (remoteTrackerCountCache.size >= MAX_REMOTE_TRACKER_COUNT_CACHE) {
      const oldest = remoteTrackerCountCache.keys().next().value;
      if (oldest !== undefined) remoteTrackerCountCache.delete(oldest);
    }
    remoteTrackerCountCache.set(key, count);
  }
  return count;
}

export interface FocusedMessageTarget {
  id: number;
  nonce: number;
}

export interface ComposeDraftOptions {
  mode?: ComposeMode;
  initialCc?: string;
  fallbackSubject?: string;
  replyToMsgId?: number;
  forwardFromMsgId?: number;
  forwardedAttachmentsHint?: Attachment[];
  feedbackVersion?: FeedbackVersionSelection;
  defaultIdentityId?: number;
  defaultFromEmail?: string;
  defaultFromName?: string;
  defaultReplyTo?: string;
}

interface TelegramBubbleStreamProps {
  activeChat: ActiveChatTarget | null;
  otpBotSummary?: OTPBotSummary;
  otpBotSubFilter?: OTPBotSubFilter;
  onChangeOTPBotSubFilter?: (next: OTPBotSubFilter) => void;
  onBotsChanged?: () => void;
  viewMode?: TGViewMode;
  viewingArchived?: boolean;
  activeCustomFolderName?: string;
  currentSenderThread?: SenderThread | null;
  accounts: Account[];
  unreadCount?: number;
  accountScopeId?: number;
  sidebarAccountScopeId?: number;
  onChangeAccountScope?: (accountId: number) => void;
  streamKey: string;
  streamReady: boolean;
  isCrossChatSwitching?: boolean;
  chatSwitchDirection?: ChatSwitchDirection;
  snapBottomRequest?: SnapBottomRequest | null;
  messagesDesc: ChatBubbleMessage[];
  total: number;
  hasMoreOlder?: boolean;
  loading: boolean;
  loadingOlder: boolean;
  loadOlderFailed?: boolean;
  unreadBanner?: UnreadBannerSnapshot | null;
  focusedMessageTarget?: FocusedMessageTarget | null;
  chatDisplayMode: 'bubble' | 'card';
  onChangeChatDisplayMode: (mode: 'bubble' | 'card') => void;
  inspectorOpen: boolean;
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
  onOpenPalette?: () => void;
  onToggleInspector: () => void;
  resolvedTheme: ResolvedTheme;
  chatSearch: string;
  onChatSearchChange: (q: string) => void;
  onBackMobile: () => void;
  onLoadOlder: (manual?: boolean) => void;
  onFocusMessage?: (msgId: number) => void;
  onOpenHTMLModal: (msg: ChatBubbleMessage) => void;
  onOpenComposeWithDraft?: (
    presetTo?: string,
    defaultAccountId?: number,
    draftBody?: string,
    draftSubject?: string,
    draftFiles?: File[],
    options?: ComposeDraftOptions
  ) => void;
  onToggleStar: (msg: ChatBubbleMessage) => void;
  onToggleRead: (msg: ChatBubbleMessage) => void;
  onDeleteMessage: (msg: ChatBubbleMessage) => void;
  onMarkChatAllRead: () => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onSentMessage: (
    sent: MessageSummary,
    context?: { stillInOriginChat?: boolean }
  ) => void;
  onOutboxQueued?: (
    queued: OutboxItemSummary,
    snapshot: ComposeUndoSnapshot
  ) => void;
  onSyncAccount: (id: number) => void;
  onEditAccount: (acc: Account) => void;
  onUpdateCachedTranslation: (msgId: number, subject: string, body: string, hasHTML: boolean, translatedHTML?: string) => void;
  onBatchAction?: (
    action: 'mark_read' | 'mark_unread' | 'star' | 'unstar' | 'delete',
    ids: number[]
  ) => Promise<boolean | void>;
  customFolders?: TGCustomFolder[];
  onOpenCreateFolder?: (initialSenderKey?: string) => void;
  onBatchSenderPrefs?: (
    senderKeys: string[],
    action: 'archive' | 'unarchive' | 'mute' | 'unmute' | 'pin' | 'unpin' | 'block'
  ) => Promise<void>;
  onBatchAddSendersToFolder?: (folderId: number, senderKeys: string[]) => Promise<void>;
  onQuickToast?: (text: string) => void;
  onActionsChanged?: () => void;
  dismissSelectionNonce?: number;
  onSelectionModeChange?: (active: boolean) => void;
}

export const TelegramBubbleStream: React.FC<TelegramBubbleStreamProps> = React.memo((props) => {
  const {
    activeChat, otpBotSummary, otpBotSubFilter = 'all', onChangeOTPBotSubFilter, onBotsChanged,
    viewMode = 'sender', viewingArchived = false, activeCustomFolderName,
    currentSenderThread, accounts, unreadCount, accountScopeId = 0, sidebarAccountScopeId,
    onChangeAccountScope, streamKey, streamReady, isCrossChatSwitching = false, chatSwitchDirection = 0, snapBottomRequest,
    messagesDesc, total, hasMoreOlder, loading, loadingOlder, loadOlderFailed = false,
    unreadBanner, focusedMessageTarget, chatDisplayMode, onChangeChatDisplayMode, inspectorOpen,
    onOpenPalette, onToggleInspector,
    resolvedTheme, chatSearch, onChatSearchChange, onBackMobile, onLoadOlder,
    onFocusMessage, onOpenHTMLModal, onOpenComposeWithDraft, onToggleStar, onToggleRead,
    onDeleteMessage, onMarkChatAllRead, onPrefAction, onSentMessage, onOutboxQueued,
    onSyncAccount, onEditAccount, onUpdateCachedTranslation,
    onBatchAction,
    customFolders = [],
    onOpenCreateFolder,
    onBatchSenderPrefs,
    onBatchAddSendersToFolder,
    onQuickToast,
    onActionsChanged,
    dismissSelectionNonce = 0,
    onSelectionModeChange,
  } = props;

  const { tr, lang } = useI18n();
  const chatHighlightTerms = useMemo(
    () => extractSearchHighlightTerms(chatSearch),
    [chatSearch]
  );

  const [actionSnoozeMsg, setActionSnoozeMsg] = useState<ChatBubbleMessage | null>(null);
  const notifyActionsChanged = useCallback(() => {
    onActionsChanged?.();
  }, [onActionsChanged]);
  const handleBubbleConvertToTask = useCallback(
    async (msg: ChatBubbleMessage) => {
      try {
        await api.createTask({
          message_id: msg.id,
          title: buildTaskTitleFromMessage(msg.subject || ''),
        });
        onQuickToast?.(tr('已转为待办', 'Converted to task'));
        notifyActionsChanged();
      } catch (err) {
        onQuickToast?.(
          err instanceof Error && err.message
            ? err.message
            : tr('转为待办失败', 'Failed to convert to task')
        );
      }
    },
    [notifyActionsChanged, onQuickToast, tr]
  );
  const handleBubbleAddToCalendar = useCallback(
    async (msg: ChatBubbleMessage) => {
      try {
        const slot = computeDefaultCalendarSlot(Date.now());
        await api.createCalendarEvent({
          message_id: msg.id,
          title: buildTaskTitleFromMessage(msg.subject || ''),
          start_at: slot.start_at,
          end_at: slot.end_at,
        });
        onQuickToast?.(tr('已加入日程', 'Added to calendar'));
        notifyActionsChanged();
      } catch (err) {
        onQuickToast?.(
          err instanceof Error && err.message
            ? err.message
            : tr('加入日程失败', 'Failed to add to calendar')
        );
      }
    },
    [notifyActionsChanged, onQuickToast, tr]
  );
  const renderBubbleQuickActions = (msg: ChatBubbleMessage) => {
    if (IS_LITE_EDITION) return null;
    return (
      <span className="inline-flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          data-bubble-action="snooze"
          title={tr('稍后处理 (H)', 'Snooze (H)')}
          aria-label={tr('稍后处理', 'Snooze')}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setActionSnoozeMsg(msg);
          }}
          className="p-1 rounded-lg text-[#8e8e93] hover:text-amber-700 hover:bg-amber-500/12 dark:text-tg-subtle dark:hover:text-amber-300 dark:hover:bg-amber-500/15 transition-colors cursor-pointer"
        >
          <Clock className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-bubble-action="task"
          title={tr('转为待办 (T)', 'Convert to task (T)')}
          aria-label={tr('转为待办', 'Convert to task')}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void handleBubbleConvertToTask(msg);
          }}
          className="p-1 rounded-lg text-[#8e8e93] hover:text-sky-700 hover:bg-sky-500/12 dark:text-tg-subtle dark:hover:text-sky-300 dark:hover:bg-sky-500/15 transition-colors cursor-pointer"
        >
          <ListTodo className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-bubble-action="calendar"
          title={tr('加入日程', 'Add to calendar')}
          aria-label={tr('加入日程', 'Add to calendar')}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void handleBubbleAddToCalendar(msg);
          }}
          className="p-1 rounded-lg text-[#8e8e93] hover:text-emerald-700 hover:bg-emerald-500/12 dark:text-tg-subtle dark:hover:text-emerald-300 dark:hover:bg-emerald-500/15 transition-colors cursor-pointer"
        >
          <CalendarPlus className="w-3.5 h-3.5" />
        </button>
      </span>
    );
  };
  const {
    defaultBodyMode,
    allowRemoteImages,
    attachmentThumbHeight,
    bubbleMaxHeight,
    collapseLongBubbles,
    setDefaultBodyMode,
    setAllowRemoteImages,
    setAttachmentThumbHeight,
    setBubbleMaxHeight,
    setCollapseLongBubbles,
  } = useMailDisplayPrefs();
  const effectiveAllowRemoteImages = IS_LITE_EDITION ? false : allowRemoteImages;
  const orderedMessages = useMemo(() => [...messagesDesc].reverse(), [messagesDesc]);
  const activeStreamMessages = useMemo(
    () => (isCrossChatSwitching ? [] : orderedMessages),
    [isCrossChatSwitching, orderedMessages]
  );
  const replyLookupIndex = useMemo(
    () => buildReplyLookupIndex(orderedMessages),
    [orderedMessages]
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const dockSlotRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(true);
  const lastKnownScrollTopRef = useRef<number>(0);
  const lastKnownScrollHeightRef = useRef<number>(0);
  const lastKnownClientHeightRef = useRef<number>(0);
  const userUpIntentUntilRef = useRef<number>(0);
  const programmaticBottomUntilRef = useRef<number>(0);
  const touchScrollYRef = useRef<number | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const settledStreamKeyRef = useRef<string>('');
  const prevAnimatedStreamKeyRef = useRef<string>('');
  const chatSwitchDirectionRef = useRef<ChatSwitchDirection>(chatSwitchDirection);
  chatSwitchDirectionRef.current = chatSwitchDirection;
  const roomSwitchAnimRef = useRef<CancellableMotionHandle | null>(null);
  const prevLatestIdRef = useRef<number>(0);
  const lastHandledFocusNonceRef = useRef<number>(0);
  const lastHandledSnapNonceRef = useRef<number>(0);
  const prependAnchorRef = useRef<PrependAnchorSnapshot | null>(null);
  const prependSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const paneResizeAnchorRef = useRef<PaneResizeScrollAnchor | null>(null);
  const paneAnchorClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const orderedMessagesRef = useRef<ChatBubbleMessage[]>(orderedMessages);
  orderedMessagesRef.current = orderedMessages;
  const bodyToggleAnchorRef = useRef<
    (BodyToggleScrollAnchor & { expiresAt: number; initialHeight: number }) | null
  >(null);
  const bodyToggleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readingAnchorRef = useRef<ReadingScrollAnchor | null>(null);
  const programmaticScrollTopRef = useRef<number | null>(null);
  const activeChatIdentityRef = useRef<string>('');
  const expandedIdsRef = useRef<Record<number, boolean>>({});
  const streamKeyLiveRef = useRef<string>(streamKey);
  streamKeyLiveRef.current = streamKey;
  const loadingOlderLiveRef = useRef<boolean>(loadingOlder);
  loadingOlderLiveRef.current = loadingOlder;
  const edgeSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const forwardReqSeqRef = useRef<number>(0);

  const canLoadOlder =
    !isCrossChatSwitching &&
    (hasMoreOlder ?? orderedMessages.length < total) &&
    orderedMessages.length < total;

  const [viewportReadyTick, setViewportReadyTick] = useState(0);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [floatingDockHeight, setFloatingDockHeight] = useState(134);
  const [showDelayedLoading, setShowDelayedLoading] = useState(false);
  const isAwaitingInitialMessages = loading && orderedMessages.length === 0;

  const freshBubbleTrackerRef = useRef<{
    streamKey: string;
    seededReady: boolean;
    lastSearch: string;
    seenIds: Set<number>;
    maxSeenId: number;
    freshIds: Set<number>;
  }>({
    streamKey: '',
    seededReady: false,
    lastSearch: '',
    seenIds: new Set<number>(),
    maxSeenId: 0,
    freshIds: new Set<number>(),
  });

  // 记录当前会话已渲染消息集合：切换会话/首次加载/搜索过滤/向上翻页加载历史均静默记录不播入场动画；
  // 仅当会话已就绪后尾部增量新增的消息（新发回信或 SSE 实时收信）赋予 tg-fresh-bubble-enter
  {
    const tracker = freshBubbleTrackerRef.current;
    if (tracker.streamKey !== streamKey) {
      tracker.streamKey = streamKey;
      tracker.seededReady = false;
      tracker.lastSearch = chatSearch;
      tracker.seenIds.clear();
      tracker.maxSeenId = 0;
      tracker.freshIds.clear();
    }
    const searchChanged = tracker.lastSearch !== chatSearch;
    if (searchChanged) {
      tracker.lastSearch = chatSearch;
    }
    if (!tracker.seededReady) {
      if (!isCrossChatSwitching) {
        for (const m of orderedMessages) {
          tracker.seenIds.add(m.id);
          if (m.id > tracker.maxSeenId) tracker.maxSeenId = m.id;
        }
        if (streamReady && !isAwaitingInitialMessages) {
          tracker.seededReady = true;
        }
      }
    } else if (!isCrossChatSwitching) {
      let nextMaxId = tracker.maxSeenId;
      for (const m of orderedMessages) {
        if (!tracker.seenIds.has(m.id)) {
          tracker.seenIds.add(m.id);
          if (!searchChanged && !loadingOlder && m.id > tracker.maxSeenId) {
            tracker.freshIds.add(m.id);
          }
        }
        if (m.id > nextMaxId) nextMaxId = m.id;
      }
      tracker.maxSeenId = nextMaxId;
    }
  }

  // 本地 SQLite 查询通常 5~35ms 返回：前 180ms 保持纯净画布不闪黑框骨架屏，仅慢速拉取时淡入轻量加载胶囊
  useEffect(() => {
    if (!isAwaitingInitialMessages) {
      setShowDelayedLoading(false);
      return;
    }
    setShowDelayedLoading(false);
    const timer = setTimeout(() => {
      setShowDelayedLoading(true);
    }, TG_STREAM_LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isAwaitingInitialMessages, streamKey]);

  useLayoutEffect(() => {
    const el = dockSlotRef.current;
    if (!el) return;
    const syncHeight = () => {
      const next = Math.max(76, Math.round(el.getBoundingClientRect().height));
      const roomStage = el.closest<HTMLElement>('[data-tg-room-stage="1"]');
      roomStage?.style.setProperty('--tg-reply-dock-h', `${next}px`);
      const scTop = scrollRef.current ? Math.max(52, Math.round(scrollRef.current.offsetTop)) : 52;
      roomStage?.style.setProperty('--tg-inspector-top', `${scTop + 10}px`);
      setFloatingDockHeight((prev) => {
        if (Math.abs(prev - next) <= 1) return prev;
        if (next > prev && stickToBottomRef.current) {
          requestAnimationFrame(() => {
            const sc = scrollRef.current;
            if (sc && stickToBottomRef.current) {
              sc.scrollTop = sc.scrollHeight;
              programmaticScrollTopRef.current = sc.scrollTop;
            }
          });
        }
        return next;
      });
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    let pendingAfterPaneAnim = false;
    const onPaneSettled = () => {
      if (!pendingAfterPaneAnim) return;
      pendingAfterPaneAnim = false;
      requestAnimationFrame(syncHeight);
    };
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
    const ro = new ResizeObserver(() => {
      if (isPaneTransitioning()) {
        pendingAfterPaneAnim = true;
        return;
      }
      syncHeight();
    });
    ro.observe(el);
    return () => {
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
      ro.disconnect();
    };
  }, [activeChat?.kind, streamKey]);
  const [newBelowCount, setNewBelowCount] = useState(0);
  const [searchBarOpen, setSearchBarOpen] = useState(false);
  const [bubbleCtxMenu, setBubbleCtxMenu] = useState<BubbleContextMenuState | null>(null);
  const [quotedByChat, setQuotedByChat] = useState<
    Record<string, ChatBubbleMessage | null>
  >({});
  const [quotedSelectionNonce, setQuotedSelectionNonce] = useState(0);
  const [richModeOverrideIds, setRichModeOverrideIds] = useState<Record<number, DefaultMailBodyMode>>({});
  const [previewTarget, setPreviewTarget] = useState<PreviewAttachmentTarget | null>(null);
  const [presetSubjectRequest, setPresetSubjectRequest] = useState<{
    text: string;
    nonce: number;
  } | null>(null);
  const [feedbackIntroExpanded, setFeedbackIntroExpanded] = useState(false);
  const feedbackPinnedRef = useRef<HTMLDivElement>(null);
  const liteFeedbackVersion = useFeedbackVersionState();

  useEffect(() => {
    if (!feedbackIntroExpanded) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        feedbackPinnedRef.current &&
        !feedbackPinnedRef.current.contains(e.target as Node)
      ) {
        setFeedbackIntroExpanded(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFeedbackIntroExpanded(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [feedbackIntroExpanded]);

  const [copiedId, setCopiedId] = useState<string | number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [fullTextById, setFullTextById] = useState<Record<number, string>>({});
  const [fullHTMLById, setFullHTMLById] = useState<Record<number, string>>({});
  const [fullTransHTMLById, setFullTransHTMLById] = useState<Record<number, string>>({});
  const [loadingFullTextIds, setLoadingFullTextIds] = useState<Record<number, boolean>>({});
  const [translatedOpenIds, setTranslatedOpenIds] = useState<Record<number, boolean>>({});
  const [translatingIds, setTranslatingIds] = useState<Record<number, boolean>>({});
  const [translateErrById, setTranslateErrById] = useState<Record<number, string>>({});

  // 本地持久化每个会话「✦ 等你回复」卡片已完成的最新邮件 ID
  const [waitingDoneMap, setWaitingDoneMap] = useState<Record<string, number>>(() => {
    try {
      const raw = localStorage.getItem('mh_tg_waiting_done');
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, number>;
      }
      return {};
    } catch {
      return {};
    }
  });

  const dismissWaitingCard = (senderKey: string, latestInboundId: number) => {
    setWaitingDoneMap((prev) => {
      const next = { ...prev, [senderKey]: latestInboundId };
      try {
        localStorage.setItem('mh_tg_waiting_done', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const chatIdentity = useMemo(() => {
    if (!activeChat) return '';
    if (activeChat.kind === 'otp_bot') return 'otp_bot';
    if (activeChat.kind === 'channel') return `channel:${activeChat.accountId}`;
    return `sender:${activeChat.senderKey}`;
  }, [activeChat]);

  useEffect(() => {
    setFeedbackIntroExpanded(false);
  }, [chatIdentity, chatSearch]);

  const quotedMsg = useMemo(
    () =>
      resolveEffectiveQuotedMessage(
        chatIdentity,
        quotedByChat,
        activeStreamMessages
      ),
    [chatIdentity, quotedByChat, activeStreamMessages]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      forwardReqSeqRef.current += 1;
      roomSwitchAnimRef.current?.cancel();
      roomSwitchAnimRef.current = null;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    };
  }, []);

  useEffect(() => {
    forwardReqSeqRef.current += 1;
    setSearchBarOpen(false);
    setNewBelowCount(0);
    setShowScrollBottom(false);
    setBubbleCtxMenu(null);
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    setPreviewTarget(null);
    setPresetSubjectRequest(null);
    setFullHTMLById({});
    setFullTextById({});
    setFullTransHTMLById({});
    setExpandedIds({});
    userUpIntentUntilRef.current = 0;
    if (bodyToggleTimerRef.current) {
      clearTimeout(bodyToggleTimerRef.current);
      bodyToggleTimerRef.current = null;
    }
    bodyToggleAnchorRef.current = null;
    readingAnchorRef.current = null;
    programmaticScrollTopRef.current = null;
    paneResizeAnchorRef.current = null;
    if (paneAnchorClearTimerRef.current) {
      clearTimeout(paneAnchorClearTimerRef.current);
      paneAnchorClearTimerRef.current = null;
    }
  }, [chatIdentity]);

  activeChatIdentityRef.current = chatIdentity;
  expandedIdsRef.current = expandedIds;

  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRefineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<number | null>(null);

  const clearPrependAnchor = () => {
    prependAnchorRef.current = null;
    if (prependSettleTimerRef.current) {
      clearTimeout(prependSettleTimerRef.current);
      prependSettleTimerRef.current = null;
    }
  };

  const clearReadingAnchor = () => {
    readingAnchorRef.current = null;
  };

  const captureReadingAnchor = (targetEl: HTMLDivElement) => {
    if (stickToBottomRef.current || targetEl.clientHeight <= 0) {
      readingAnchorRef.current = null;
      return;
    }
    const scrollRect = targetEl.getBoundingClientRect();
    const msgs = orderedMessagesRef.current;
    for (let i = 0; i < msgs.length; i++) {
      const candidateId = msgs[i].id;
      const node = document.getElementById(`tg-msg-${candidateId}`);
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > scrollRect.top + 8) {
        readingAnchorRef.current = {
          streamKey,
          messageId: candidateId,
          topOffset: rect.top - scrollRect.top,
        };
        break;
      }
    }
  };

  const syncActiveReadingAnchor = (targetEl: HTMLDivElement): boolean => {
    const anchor = readingAnchorRef.current;
    if (stickToBottomRef.current || !anchor || targetEl.clientHeight <= 0) {
      return false;
    }
    if (anchor.streamKey !== streamKey) {
      clearReadingAnchor();
      return false;
    }
    if (Math.abs(targetEl.scrollHeight - lastKnownScrollHeightRef.current) < 1) {
      return false;
    }
    const node = document.getElementById(`tg-msg-${anchor.messageId}`);
    if (!node) {
      clearReadingAnchor();
      return false;
    }
    const currentAnchorTopOffset =
      node.getBoundingClientRect().top - targetEl.getBoundingClientRect().top;
    const nextTop = computeReadingAnchorScrollTop({
      anchor,
      currentScrollTop: targetEl.scrollTop,
      scrollHeight: targetEl.scrollHeight,
      clientHeight: targetEl.clientHeight,
      currentAnchorTopOffset,
    });
    if (nextTop === null) {
      lastKnownScrollHeightRef.current = targetEl.scrollHeight;
      return false;
    }
    if (Math.abs(targetEl.scrollTop - nextTop) >= 0.5) {
      targetEl.scrollTop = nextTop;
      programmaticScrollTopRef.current = targetEl.scrollTop;
    }
    lastKnownScrollTopRef.current = targetEl.scrollTop;
    lastKnownScrollHeightRef.current = targetEl.scrollHeight;
    lastKnownClientHeightRef.current = targetEl.clientHeight;
    anchor.topOffset =
      node.getBoundingClientRect().top - targetEl.getBoundingClientRect().top;
    return true;
  };

  const clearPaneResizeAnchor = () => {
    paneResizeAnchorRef.current = null;
    if (paneAnchorClearTimerRef.current) {
      clearTimeout(paneAnchorClearTimerRef.current);
      paneAnchorClearTimerRef.current = null;
    }
  };

  const schedulePaneAnchorCleanup = (delayMs: number) => {
    if (paneAnchorClearTimerRef.current) {
      clearTimeout(paneAnchorClearTimerRef.current);
    }
    paneAnchorClearTimerRef.current = setTimeout(() => {
      paneAnchorClearTimerRef.current = null;
      if (
        paneResizeAnchorRef.current &&
        !isPaneTransitioning() &&
        Date.now() >= paneResizeAnchorRef.current.settleUntil
      ) {
        paneResizeAnchorRef.current = null;
      }
    }, Math.max(40, delayMs));
  };

  const capturePaneResizeAnchor = (el: HTMLDivElement) => {
    clearReadingAnchor();
    if (
      el.clientHeight <= 0 ||
      bodyToggleAnchorRef.current ||
      prependAnchorRef.current
    ) {
      return;
    }
    const activeStreamKey = streamKeyLiveRef.current;
    if (!activeStreamKey) return;
    const distFromBottom = Math.max(
      0,
      el.scrollHeight - el.scrollTop - el.clientHeight
    );
    const settleUntil = Date.now() + 900;
    if (stickToBottomRef.current && distFromBottom <= 110) {
      paneResizeAnchorRef.current = {
        mode: 'bottom',
        streamKey: activeStreamKey,
        settleUntil,
      };
      schedulePaneAnchorCleanup(950);
      return;
    }
    if (el.scrollTop <= 2) {
      paneResizeAnchorRef.current = {
        mode: 'top',
        streamKey: activeStreamKey,
        settleUntil,
      };
      schedulePaneAnchorCleanup(950);
      return;
    }

    const scrollRect = el.getBoundingClientRect();
    const msgs = orderedMessagesRef.current;
    let anchorMessageId = 0;
    let beforeTopOffset = 0;
    for (let i = 0; i < msgs.length; i++) {
      const candidateId = msgs[i].id;
      const node = document.getElementById(`tg-msg-${candidateId}`);
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > scrollRect.top + 8) {
        anchorMessageId = candidateId;
        beforeTopOffset = rect.top - scrollRect.top;
        break;
      }
    }
    if (anchorMessageId > 0) {
      paneResizeAnchorRef.current = {
        mode: 'message',
        streamKey: activeStreamKey,
        anchorMessageId,
        beforeTopOffset,
        settleUntil,
      };
      schedulePaneAnchorCleanup(950);
    }
  };

  const syncActivePaneResizeAnchor = (targetEl: HTMLDivElement): boolean => {
    const anchor = paneResizeAnchorRef.current;
    if (!anchor) return false;
    if (
      anchor.streamKey !== streamKeyLiveRef.current ||
      (!isPaneTransitioning() && Date.now() > anchor.settleUntil)
    ) {
      clearPaneResizeAnchor();
      return false;
    }

    let currentAnchorTopOffset: number | null = null;
    if (anchor.mode === 'message') {
      const node = document.getElementById(`tg-msg-${anchor.anchorMessageId}`);
      if (!node) {
        clearPaneResizeAnchor();
        return false;
      }
      currentAnchorTopOffset =
        node.getBoundingClientRect().top - targetEl.getBoundingClientRect().top;
    }

    const nextTop = computePaneResizeAnchorScrollTop({
      anchor,
      currentScrollTop: targetEl.scrollTop,
      scrollHeight: targetEl.scrollHeight,
      clientHeight: targetEl.clientHeight,
      currentAnchorTopOffset,
    });
    if (nextTop === null) return false;

    if (Math.abs(targetEl.scrollTop - nextTop) >= 0.5) {
      targetEl.scrollTop = nextTop;
      programmaticScrollTopRef.current = targetEl.scrollTop;
    }
    lastKnownScrollTopRef.current = targetEl.scrollTop;
    lastKnownScrollHeightRef.current = targetEl.scrollHeight;
    lastKnownClientHeightRef.current = targetEl.clientHeight;
    return true;
  };

  // 点击气泡内嵌引用条或右键「定位到原邮件」：本页已加载时零延迟平滑滚动并高亮 2.6s，跨页历史邮件自动拉取定位
  const handleJumpToMessage = (targetId: number) => {
    if (!targetId || targetId <= 0) return;
    const localNode =
      typeof document !== 'undefined'
        ? document.getElementById(`tg-msg-${targetId}`)
        : null;
    if (localNode) {
      clearPrependAnchor();
      clearPaneResizeAnchor();
      clearReadingAnchor();
      clearBodyToggleAnchor(false);
      programmaticScrollTopRef.current = null;
      stickToBottomRef.current = false;
      setHighlightedMsgId(targetId);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedMsgId((prev) => (prev === targetId ? null : prev));
      }, 2600);
      localNode.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (scrollRefineTimerRef.current) clearTimeout(scrollRefineTimerRef.current);
      scrollRefineTimerRef.current = setTimeout(() => {
        document
          .getElementById(`tg-msg-${targetId}`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 180);
      return;
    }
    onFocusMessage?.(targetId);
  };

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (scrollRefineTimerRef.current) clearTimeout(scrollRefineTimerRef.current);
      if (prependSettleTimerRef.current) clearTimeout(prependSettleTimerRef.current);
      if (paneAnchorClearTimerRef.current) clearTimeout(paneAnchorClearTimerRef.current);
      if (bodyToggleTimerRef.current) clearTimeout(bodyToggleTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (loadOlderFailed && !loadingOlder) {
      clearPrependAnchor();
    }
  }, [loadOlderFailed, loadingOlder]);

  const syncActivePrependAnchor = (targetEl: HTMLDivElement): boolean => {
    const snap = prependAnchorRef.current;
    if (!snap) return false;
    if (
      snap.streamKey !== streamKeyLiveRef.current ||
      Date.now() > snap.settleUntil
    ) {
      clearPrependAnchor();
      return false;
    }

    const anchorNode =
      snap.anchorMessageId > 0
        ? document.getElementById(`tg-msg-${snap.anchorMessageId}`)
        : null;
    const currentAnchorContentBottom = anchorNode
      ? anchorNode.getBoundingClientRect().bottom -
        targetEl.getBoundingClientRect().top +
        targetEl.scrollTop
      : null;

    const comp = computePrependScrollCompensation({
      currentScrollTop: targetEl.scrollTop,
      currentScrollHeight: targetEl.scrollHeight,
      currentAnchorContentBottom,
      snapshot: snap,
    });

    if (Math.abs(comp.delta) >= 0.5) {
      targetEl.scrollTop = comp.nextScrollTop;
    }
    if (comp.nextAnchorContentBottom > 0) {
      snap.prevAnchorContentBottom = comp.nextAnchorContentBottom;
    }
    snap.prevScrollHeight = targetEl.scrollHeight;
    snap.prevScrollTop = targetEl.scrollTop;
    lastKnownScrollTopRef.current = targetEl.scrollTop;
    lastKnownScrollHeightRef.current = targetEl.scrollHeight;
    lastKnownClientHeightRef.current = targetEl.clientHeight;
    return true;
  };

  const nowPerfMs = () =>
    typeof performance !== 'undefined' ? performance.now() : Date.now();

  const clearBodyToggleAnchor = (recaptureReading = false) => {
    if (bodyToggleTimerRef.current) {
      clearTimeout(bodyToggleTimerRef.current);
      bodyToggleTimerRef.current = null;
    }
    const hadAnchor = bodyToggleAnchorRef.current !== null;
    bodyToggleAnchorRef.current = null;
    if (
      recaptureReading &&
      hadAnchor &&
      scrollRef.current &&
      !stickToBottomRef.current
    ) {
      captureReadingAnchor(scrollRef.current);
    }
  };

  const captureBodyToggleAnchor = (messageId: number, mode: BodyToggleScrollMode) => {
    clearPaneResizeAnchor();
    clearReadingAnchor();
    if (bodyToggleTimerRef.current) {
      clearTimeout(bodyToggleTimerRef.current);
      bodyToggleTimerRef.current = null;
    }
    stickToBottomRef.current = false;
    const scrollEl = scrollRef.current;
    const msgEl =
      typeof document !== 'undefined' ? document.getElementById(`tg-msg-${messageId}`) : null;
    if (!scrollEl || !msgEl) {
      bodyToggleAnchorRef.current = null;
      return;
    }
    const scrollRect = scrollEl.getBoundingClientRect();
    const msgRect = msgEl.getBoundingClientRect();
    const expiresAt = nowPerfMs() + 520;
    bodyToggleAnchorRef.current = {
      messageId,
      mode,
      beforeTopOffset: msgRect.top - scrollRect.top,
      beforeBottomOffset: msgRect.bottom - scrollRect.top,
      initialHeight: msgRect.height,
      expiresAt,
    };
    bodyToggleTimerRef.current = setTimeout(() => {
      bodyToggleTimerRef.current = null;
      if (
        bodyToggleAnchorRef.current &&
        nowPerfMs() >= bodyToggleAnchorRef.current.expiresAt - 8
      ) {
        bodyToggleAnchorRef.current = null;
        if (scrollRef.current && !stickToBottomRef.current) {
          captureReadingAnchor(scrollRef.current);
        }
      }
    }, 530);
  };

  const applyPendingBodyToggleAnchor = (): boolean => {
    const anchor = bodyToggleAnchorRef.current;
    const el = scrollRef.current;
    if (!anchor || !el) return false;
    if (nowPerfMs() > anchor.expiresAt) {
      clearBodyToggleAnchor(true);
      return false;
    }
    const msgEl =
      typeof document !== 'undefined'
        ? document.getElementById(`tg-msg-${anchor.messageId}`)
        : null;
    if (!msgEl) {
      clearBodyToggleAnchor(false);
      return false;
    }
    const scrollRect = el.getBoundingClientRect();
    const msgRect = msgEl.getBoundingClientRect();
    const afterTopOffset = msgRect.top - scrollRect.top;
    const afterHeight = msgRect.height;
    const pad = 16;
    const effectiveMode: 'expand' | 'collapse' =
      anchor.mode === 'auto'
        ? afterHeight < anchor.initialHeight - 4
          ? 'collapse'
          : 'expand'
        : anchor.mode;

    let nextScrollTop: number;
    if (
      effectiveMode === 'collapse' &&
      anchor.beforeTopOffset < pad &&
      el.clientHeight > 0
    ) {
      const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      const targetTopOffset =
        anchor.beforeBottomOffset <= el.clientHeight - pad
          ? Math.max(pad + 48, anchor.beforeBottomOffset) - afterHeight
          : Math.max(
              anchor.beforeTopOffset,
              el.clientHeight - pad - afterHeight
            );
      const delta = afterTopOffset - targetTopOffset;
      nextScrollTop = Math.max(0, Math.min(maxScrollTop, el.scrollTop + delta));
    } else {
      nextScrollTop = computeBodyToggleScrollTop({
        mode: effectiveMode,
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        beforeTopOffset: anchor.beforeTopOffset,
        beforeBottomOffset: anchor.beforeBottomOffset,
        afterTopOffset,
        afterHeight,
      });
    }
    stickToBottomRef.current = false;
    if (Math.abs(el.scrollTop - nextScrollTop) >= 0.5) {
      el.scrollTop = nextScrollTop;
    }
    programmaticScrollTopRef.current = el.scrollTop;
    lastKnownScrollTopRef.current = el.scrollTop;
    lastKnownScrollHeightRef.current = el.scrollHeight;
    lastKnownClientHeightRef.current = el.clientHeight;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const farFromBottom = distFromBottom > 220;
    setShowScrollBottom((prev) => (prev !== farFromBottom ? farFromBottom : prev));
    if (!farFromBottom) {
      setNewBelowCount((prev) => (prev !== 0 ? 0 : prev));
    }
    return true;
  };

  const hasActiveChat = Boolean(activeChat);

  // 同时监听消息总容器与滚动视口尺寸变化：覆盖富文本二阶段折叠收敛、内联/外链图片异步撑高、底部回复框换行长高及移动端房间显隐过渡
  useEffect(() => {
    if (!hasActiveChat) {
      settledStreamKeyRef.current = '';
      prevAnimatedStreamKeyRef.current = '';
      roomSwitchAnimRef.current?.cancel();
      roomSwitchAnimRef.current = null;
      prevLatestIdRef.current = 0;
      stickToBottomRef.current = true;
      clearBodyToggleAnchor(false);
      readingAnchorRef.current = null;
      programmaticScrollTopRef.current = null;
      clearPrependAnchor();
      clearPaneResizeAnchor();
      return;
    }
    const scrollEl = scrollRef.current;
    const contentEl = contentRef.current;
    if (!scrollEl || typeof ResizeObserver === 'undefined') return;

    const syncInspectorTop = () => {
      const roomStage = scrollEl.closest<HTMLElement>('[data-tg-room-stage="1"]');
      const scTop = Math.max(52, Math.round(scrollEl.offsetTop));
      roomStage?.style.setProperty('--tg-inspector-top', `${scTop + 10}px`);
    };
    syncInspectorTop();

    let prevClientH = scrollEl.clientHeight;
    const syncStickBottomOnResize = () => {
      syncInspectorTop();
      const curClientH = scrollEl.clientHeight;
      if (prevClientH <= 0 && curClientH > 0) {
        prevClientH = curClientH;
        setViewportReadyTick((t) => t + 1);
        return;
      }
      prevClientH = curClientH;
      if (curClientH <= 0) return;
      if (bodyToggleAnchorRef.current) {
        if (applyPendingBodyToggleAnchor()) {
          return;
        }
      }
      if (prependAnchorRef.current) {
        if (!loadingOlderLiveRef.current) {
          syncActivePrependAnchor(scrollEl);
        }
        return;
      }
      if (paneResizeAnchorRef.current) {
        if (syncActivePaneResizeAnchor(scrollEl)) {
          return;
        }
      }
      if (stickToBottomRef.current) {
        if (Date.now() < programmaticBottomUntilRef.current) {
          scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: 'smooth' });
        } else {
          scrollEl.scrollTop = scrollEl.scrollHeight;
          programmaticScrollTopRef.current = scrollEl.scrollTop;
        }
        lastKnownScrollTopRef.current = scrollEl.scrollTop;
        lastKnownScrollHeightRef.current = scrollEl.scrollHeight;
        lastKnownClientHeightRef.current = curClientH;
      } else {
        syncActiveReadingAnchor(scrollEl);
      }
    };

    let pendingAfterPaneAnim = false;
    let settleRaf1: number | null = null;
    let settleRaf2: number | null = null;
    const onPaneTransitionStart = () => {
      capturePaneResizeAnchor(scrollEl);
    };
    const onPaneSettled = () => {
      if (paneResizeAnchorRef.current) {
        paneResizeAnchorRef.current.settleUntil = Date.now() + 220;
        schedulePaneAnchorCleanup(240);
      }
      if (!pendingAfterPaneAnim && !paneResizeAnchorRef.current) return;
      pendingAfterPaneAnim = false;
      if (settleRaf1 !== null) cancelAnimationFrame(settleRaf1);
      if (settleRaf2 !== null) cancelAnimationFrame(settleRaf2);
      settleRaf1 = requestAnimationFrame(() => {
        settleRaf1 = null;
        syncStickBottomOnResize();
        settleRaf2 = requestAnimationFrame(() => {
          settleRaf2 = null;
          syncStickBottomOnResize();
        });
      });
    };
    window.addEventListener(PANE_TRANSITION_START_EVENT, onPaneTransitionStart);
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
    const ro = new ResizeObserver(() => {
      if (isPaneTransitioning()) {
        pendingAfterPaneAnim = true;
        // 分栏开合过渡期同步保持阅读锚点（贴底 / 顶部 / 锚点消息），彻底消除 300ms 内漂移与结束帧猛跳
        if (!bodyToggleAnchorRef.current && !prependAnchorRef.current) {
          syncActivePaneResizeAnchor(scrollEl);
        }
        return;
      }
      syncStickBottomOnResize();
    });
    ro.observe(scrollEl);
    if (contentEl) ro.observe(contentEl);
    return () => {
      window.removeEventListener(PANE_TRANSITION_START_EVENT, onPaneTransitionStart);
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onPaneSettled);
      if (settleRaf1 !== null) cancelAnimationFrame(settleRaf1);
      if (settleRaf2 !== null) cancelAnimationFrame(settleRaf2);
      ro.disconnect();
    };
  }, [hasActiveChat, streamKey]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (prependAnchorRef.current && prependAnchorRef.current.streamKey !== streamKey) {
      clearPrependAnchor();
    }

    const latestMsg = orderedMessages.length > 0 ? orderedMessages[orderedMessages.length - 1] : null;
    const latestId = latestMsg ? latestMsg.id : 0;
    const distFromBottom = Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);

    const applyFocusScrollAndHighlight = (targetId: number, nonce: number) => {
      clearPrependAnchor();
      clearPaneResizeAnchor();
      clearReadingAnchor();
      clearBodyToggleAnchor(false);
      programmaticScrollTopRef.current = null;
      lastHandledFocusNonceRef.current = nonce;
      stickToBottomRef.current = false;
      setHighlightedMsgId(targetId);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedMsgId((prev) => (prev === targetId ? null : prev));
      }, 2600);

      const targetNode = document.getElementById(`tg-msg-${targetId}`);
      targetNode?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (scrollRefineTimerRef.current) clearTimeout(scrollRefineTimerRef.current);
      scrollRefineTimerRef.current = setTimeout(() => {
        document
          .getElementById(`tg-msg-${targetId}`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 180);
    };

    const decision = resolveInitialStreamScrollAction({
      streamKey,
      streamReady,
      settledStreamKey: settledStreamKeyRef.current,
      hasPrependAnchor: Boolean(prependAnchorRef.current),
      prependAnchorStreamKey: prependAnchorRef.current?.streamKey,
      viewportClientHeight: el.clientHeight,
      latestId,
      latestDirection: latestMsg?.direction,
      prevLatestId: prevLatestIdRef.current,
      distFromBottom,
      stickToBottom: stickToBottomRef.current,
      focusedMessageTarget,
      lastHandledFocusNonce: lastHandledFocusNonceRef.current,
      hasFocusedMessageInList: Boolean(
        focusedMessageTarget && orderedMessages.some((m) => m.id === focusedMessageTarget.id)
      ),
      snapBottomRequest,
      lastHandledSnapNonce: lastHandledSnapNonceRef.current,
    });

    if (decision.kind === 'restore_prepend_anchor' && prependAnchorRef.current) {
      if (!loadingOlder) {
        syncActivePrependAnchor(el);
        const settleWindowMs = 380;
        prependAnchorRef.current.settleUntil = Date.now() + settleWindowMs;
        if (prependSettleTimerRef.current) {
          clearTimeout(prependSettleTimerRef.current);
        }
        prependSettleTimerRef.current = setTimeout(() => {
          if (
            prependAnchorRef.current &&
            Date.now() >= prependAnchorRef.current.settleUntil
          ) {
            prependAnchorRef.current = null;
          }
          prependSettleTimerRef.current = null;
        }, settleWindowMs + 30);
      }
      return;
    }

    if (decision.kind === 'wait_stream_ready') {
      return;
    }

    const wasNewStreamSettlement = settledStreamKeyRef.current !== streamKey;
    const triggerRoomSwitchRevealIfNeeded = () => {
      if (!wasNewStreamSettlement || !streamKey) return;
      if (prevAnimatedStreamKeyRef.current === streamKey) return;
      const hadPreviousRoom = prevAnimatedStreamKeyRef.current !== '';
      prevAnimatedStreamKeyRef.current = streamKey;
      if (!hadPreviousRoom) return;
      roomSwitchAnimRef.current?.cancel();
      roomSwitchAnimRef.current = runChatRoomSwitchAnimation(
        scrollRef.current,
        'tg-chat-room-switch',
        chatSwitchDirectionRef.current
      );
    };

    if (decision.kind === 'focus_target_message') {
      settledStreamKeyRef.current = streamKey;
      prevLatestIdRef.current = Math.max(prevLatestIdRef.current, latestId);
      if (snapBottomRequest) lastHandledSnapNonceRef.current = snapBottomRequest.nonce;
      setNewBelowCount(0);
      applyFocusScrollAndHighlight(decision.targetId, decision.nonce);
      triggerRoomSwitchRevealIfNeeded();
      return;
    }

    const performScrollToBottom = (targetEl: HTMLDivElement, smooth: boolean) => {
      clearPrependAnchor();
      clearPaneResizeAnchor();
      clearReadingAnchor();
      clearBodyToggleAnchor(false);
      programmaticScrollTopRef.current = null;
      userUpIntentUntilRef.current = 0;
      stickToBottomRef.current = true;
      setNewBelowCount(0);
      setShowScrollBottom(false);

      const maxTop = Math.max(0, targetEl.scrollHeight - targetEl.clientHeight);
      if (!smooth) {
        programmaticBottomUntilRef.current = 0;
        targetEl.scrollTop = targetEl.scrollHeight;
      } else {
        programmaticBottomUntilRef.current = Date.now() + 520;
        if (maxTop - targetEl.scrollTop > 1600) {
          targetEl.scrollTop = Math.max(0, maxTop - 420);
        }
        targetEl.scrollTo({ top: targetEl.scrollHeight, behavior: 'smooth' });
      }
      lastKnownScrollTopRef.current = targetEl.scrollTop;
      lastKnownScrollHeightRef.current = targetEl.scrollHeight;
      lastKnownClientHeightRef.current = targetEl.clientHeight;
    };

    if (decision.kind === 'snap_to_bottom') {
      settledStreamKeyRef.current = streamKey;
      prevLatestIdRef.current = latestId;
      if (snapBottomRequest) lastHandledSnapNonceRef.current = snapBottomRequest.nonce;
      performScrollToBottom(el, decision.smooth);
      triggerRoomSwitchRevealIfNeeded();
      return;
    }

    if (decision.kind === 'new_message_arrived') {
      prevLatestIdRef.current = latestId;
      if (decision.shouldScroll) {
        performScrollToBottom(el, true);
      } else {
        setNewBelowCount((c) => c + 1);
      }
    }
  }, [
    orderedMessages,
    streamKey,
    streamReady,
    loadingOlder,
    focusedMessageTarget,
    snapBottomRequest,
    viewportReadyTick,
  ]);

  // 单条消息展开/收起正文、切换译文或单条排版模式后，在 520ms 动画窗口内持续同步锚定阅读位置，阻止高度坍缩触底跳飞或被 ResizeObserver 强拉至最新邮件
  useLayoutEffect(() => {
    if (!bodyToggleAnchorRef.current) return;
    applyPendingBodyToggleAnchor();
  }, [
    expandedIds,
    fullTextById,
    fullHTMLById,
    fullTransHTMLById,
    translatedOpenIds,
    richModeOverrideIds,
    chatDisplayMode,
  ]);

  const handleRichContentResize = () => {
    const el = scrollRef.current;
    if (!el || el.clientHeight <= 0) return;
    if (bodyToggleAnchorRef.current) {
      if (applyPendingBodyToggleAnchor()) {
        return;
      }
    }
    if (prependAnchorRef.current) {
      if (!loadingOlderLiveRef.current) {
        syncActivePrependAnchor(el);
      }
      return;
    }
    if (paneResizeAnchorRef.current) {
      if (syncActivePaneResizeAnchor(el)) {
        return;
      }
    }
    if (stickToBottomRef.current) {
      if (Date.now() < programmaticBottomUntilRef.current) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      } else {
        el.scrollTop = el.scrollHeight;
        programmaticScrollTopRef.current = el.scrollTop;
      }
      lastKnownScrollTopRef.current = el.scrollTop;
      lastKnownScrollHeightRef.current = el.scrollHeight;
      lastKnownClientHeightRef.current = el.clientHeight;
    } else {
      syncActiveReadingAnchor(el);
    }
  };

  const capturePrependAnchor = (el: HTMLDivElement) => {
    clearReadingAnchor();
    const scrollRect = el.getBoundingClientRect();
    let anchorId = orderedMessages[0]?.id || 0;
    let anchorContentBottom = 0;

    for (let i = 0; i < orderedMessages.length; i++) {
      const candidateId = orderedMessages[i].id;
      const node = document.getElementById(`tg-msg-${candidateId}`);
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > scrollRect.top + 8) {
        anchorId = candidateId;
        anchorContentBottom = rect.bottom - scrollRect.top + el.scrollTop;
        break;
      }
    }

    if (anchorContentBottom <= 0 && anchorId > 0) {
      const fallbackNode = document.getElementById(`tg-msg-${anchorId}`);
      if (fallbackNode) {
        anchorContentBottom =
          fallbackNode.getBoundingClientRect().bottom -
          scrollRect.top +
          el.scrollTop;
      }
    }

    if (prependSettleTimerRef.current) {
      clearTimeout(prependSettleTimerRef.current);
      prependSettleTimerRef.current = null;
    }
    prependAnchorRef.current = {
      streamKey,
      anchorMessageId: anchorId,
      prevAnchorContentBottom: anchorContentBottom,
      prevScrollHeight: el.scrollHeight,
      prevScrollTop: el.scrollTop,
      settleUntil: Date.now() + 8000,
    };
  };

  const triggerLoadOlder = (manual = false) => {
    if (!canLoadOlder || loading || loadingOlder) return;
    if (!manual && loadOlderFailed) return;
    clearBodyToggleAnchor(false);
    programmaticScrollTopRef.current = null;
    const el = scrollRef.current;
    if (el) {
      capturePrependAnchor(el);
    }
    onLoadOlder(manual);
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || el.clientHeight <= 0) return;
    if (
      programmaticScrollTopRef.current !== null &&
      Math.abs(el.scrollTop - programmaticScrollTopRef.current) <= 2
    ) {
      programmaticScrollTopRef.current = null;
      lastKnownScrollTopRef.current = el.scrollTop;
      lastKnownScrollHeightRef.current = el.scrollHeight;
      lastKnownClientHeightRef.current = el.clientHeight;
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      const farFromBottom = distFromBottom > 220;
      setShowScrollBottom(farFromBottom);
      if (!farFromBottom && newBelowCount > 0) setNewBelowCount(0);
      return;
    }
    programmaticScrollTopRef.current = null;

    const now = Date.now();
    const prevScrollTop = lastKnownScrollTopRef.current;
    const userScrolledUp = now < userUpIntentUntilRef.current;

    if (!userScrolledUp && bodyToggleAnchorRef.current) {
      if (applyPendingBodyToggleAnchor()) {
        return;
      }
    }

    // 分栏开合/调宽过渡及补测护栏窗口期内：由分栏锚点接管被动 scrollTop 变化，防止宽度改变导致高度缩水钳制时误改贴底态或误触历史加载
    if (
      !userScrolledUp &&
      (isPaneTransitioning() ||
        (paneResizeAnchorRef.current &&
          now <= paneResizeAnchorRef.current.settleUntil))
    ) {
      if (paneResizeAnchorRef.current) {
        syncActivePaneResizeAnchor(el);
      } else {
        lastKnownScrollTopRef.current = el.scrollTop;
        lastKnownScrollHeightRef.current = el.scrollHeight;
        lastKnownClientHeightRef.current = el.clientHeight;
      }
      return;
    }

    if (!userScrolledUp && now < programmaticBottomUntilRef.current) {
      stickToBottomRef.current = true;
      lastKnownScrollTopRef.current = el.scrollTop;
      lastKnownScrollHeightRef.current = el.scrollHeight;
      lastKnownClientHeightRef.current = el.clientHeight;
      setShowScrollBottom(false);
      if (newBelowCount > 0) setNewBelowCount(0);
      return;
    }
    const evaluation = evaluateStickyBottomOnScroll({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      lastScrollTop: prevScrollTop,
      lastScrollHeight: lastKnownScrollHeightRef.current,
      lastClientHeight: lastKnownClientHeightRef.current,
      prevStickToBottom: stickToBottomRef.current,
      userScrolledUp,
    });
    stickToBottomRef.current = evaluation.stickToBottom;
    if (stickToBottomRef.current) {
      clearReadingAnchor();
    } else {
      captureReadingAnchor(el);
    }
    lastKnownScrollTopRef.current = el.scrollTop;
    lastKnownScrollHeightRef.current = el.scrollHeight;
    lastKnownClientHeightRef.current = el.clientHeight;
    setShowScrollBottom(evaluation.farFromBottom);
    if (!evaluation.farFromBottom && newBelowCount > 0) setNewBelowCount(0);

    if (
      shouldAutoLoadOlderOnScrollUp({
        scrollTop: el.scrollTop,
        prevScrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        thresholdPx: 160,
        chatReady: settledStreamKeyRef.current === streamKey && streamReady,
        hasMore: canLoadOlder,
        loading,
        loadingOlder,
        failed: loadOlderFailed,
      })
    ) {
      triggerLoadOlder(false);
    }
  };

  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    clearPrependAnchor();
    clearPaneResizeAnchor();
    clearReadingAnchor();
    clearBodyToggleAnchor(false);
    programmaticScrollTopRef.current = null;
    userUpIntentUntilRef.current = 0;
    stickToBottomRef.current = true;
    setShowScrollBottom(false);
    setNewBelowCount(0);
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (!smooth) {
      programmaticBottomUntilRef.current = 0;
      el.scrollTop = el.scrollHeight;
    } else {
      programmaticBottomUntilRef.current = Date.now() + 520;
      if (maxTop - el.scrollTop > 1600) {
        el.scrollTop = Math.max(0, maxTop - 420);
      }
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
    lastKnownScrollTopRef.current = el.scrollTop;
    lastKnownScrollHeightRef.current = el.scrollHeight;
    lastKnownClientHeightRef.current = el.clientHeight;
  };

  const handleClickLoadOlder = () => {
    triggerLoadOlder(true);
  };

  const latestOTPMessage = useMemo(() => {
    for (let i = activeStreamMessages.length - 1; i >= 0; i--) {
      if (activeStreamMessages[i].otp_code) return activeStreamMessages[i];
    }
    return null;
  }, [activeStreamMessages]);

  const latestVerifyMessage = useMemo(() => {
    for (let i = activeStreamMessages.length - 1; i >= 0; i--) {
      if (activeStreamMessages[i].verify_url) return activeStreamMessages[i];
    }
    return null;
  }, [activeStreamMessages]);

  const unreadInLoaded = useMemo(
    () => activeStreamMessages.filter((m) => !m.is_read).length,
    [activeStreamMessages]
  );

  const waitingData = useMemo(
    () => extractWaitingOnYouQuestions(activeStreamMessages, 3),
    [activeStreamMessages]
  );

  // ==================== 会话气泡流多选邮件（阶段 1 纯函数工具驱动） ====================
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedMailIds, setSelectedMailIds] = useState<Set<number>>(() => new Set());
  const [selectionAnchorId, setSelectionAnchorId] = useState<number | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const batchMorePopover = usePopoverPresence<HTMLDivElement>(
    moreMenuOpen,
    'top right'
  );
  const moreMenuPortalRef = batchMorePopover.menuRef;
  const [moreMenuPos, setMoreMenuPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const retainedMoreMenuPos = useRetainedValue(moreMenuPos);
  const selectionAnchorRef = useRef<number | null>(null);
  selectionAnchorRef.current = selectionAnchorId;

  const visibleMailIds = useMemo(
    () => orderedMessages.map((m) => m.id),
    [orderedMessages]
  );
  const visibleMailIdsRef = useRef<number[]>(visibleMailIds);
  visibleMailIdsRef.current = visibleMailIds;

  const selectionSummary = useMemo(
    () => summarizeMailSelection(selectedMailIds, orderedMessages),
    [selectedMailIds, orderedMessages]
  );
  const hasUnreadInLoaded = useMemo(
    () => orderedMessages.some((m) => m.direction !== 'outbound' && !m.is_read),
    [orderedMessages]
  );
  const hasStarredInLoaded = useMemo(
    () => orderedMessages.some((m) => m.is_starred),
    [orderedMessages]
  );
  const hasAttachmentInLoaded = useMemo(
    () => orderedMessages.some((m) => m.has_attachments),
    [orderedMessages]
  );

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedMailIds(new Set<number>());
    setSelectionAnchorId(null);
    setMoreMenuOpen(false);
  }, []);

  const handleToggleSelectionMode = useCallback(() => {
    setSelectionMode((prev) => !prev);
    setSelectedMailIds(new Set<number>());
    setSelectionAnchorId(null);
    setMoreMenuOpen(false);
  }, []);

  const handleToggleMailSelection = useCallback((id: number, shiftKey: boolean) => {
    if (!Number.isFinite(id) || id <= 0) return;
    setSelectedMailIds((prev) =>
      shiftKey
        ? selectMailIdRange(prev, visibleMailIdsRef.current, selectionAnchorRef.current, id)
        : toggleMailSelectionId(prev, id)
    );
    setSelectionAnchorId(id);
  }, []);

  const handleToggleSelectAllMails = useCallback(() => {
    setSelectedMailIds((prev) => toggleSelectAllMailIds(prev, visibleMailIdsRef.current));
    setSelectionAnchorId(null);
  }, []);

  const handleSelectUnreadMails = useCallback(() => {
    setSelectedMailIds(selectUnreadMailIds(orderedMessagesRef.current));
    setSelectionAnchorId(null);
  }, []);

  const handleInvertMailSelection = useCallback(() => {
    setSelectedMailIds((prev) =>
      invertMailSelectionIds(prev, visibleMailIdsRef.current)
    );
    setSelectionAnchorId(null);
  }, []);

  const handleSelectStarredMails = useCallback(() => {
    setSelectedMailIds(selectStarredMailIds(orderedMessagesRef.current));
    setSelectionAnchorId(null);
  }, []);

  const handleSelectAttachmentMails = useCallback(() => {
    setSelectedMailIds(selectAttachmentMailIds(orderedMessagesRef.current));
    setSelectionAnchorId(null);
  }, []);

  const handleSelectForBatch = useCallback((msg: ChatBubbleMessage) => {
    setSelectionMode(true);
    setSelectedMailIds((prev) => {
      const next = new Set(prev);
      if (Number.isFinite(msg.id) && msg.id > 0) next.add(msg.id);
      return next;
    });
    setSelectionAnchorId(msg.id);
  }, []);

  const runBatchAction = useCallback(
    async (
      action: 'mark_read' | 'mark_unread' | 'star' | 'unstar' | 'delete',
      ids: number[],
      exitAfter: boolean
    ) => {
      if (!onBatchAction || batchBusy || ids.length === 0) return;
      setBatchBusy(true);
      let ok = false;
      try {
        const res = await onBatchAction(action, ids);
        ok = res !== false;
      } catch {
        // 失败由上层回滚重拉，保留勾选项便于用户重试
        ok = false;
      } finally {
        setBatchBusy(false);
      }
      if (ok && exitAfter) exitSelectionMode();
    },
    [onBatchAction, batchBusy, exitSelectionMode]
  );

  const runBatchTask = useCallback(
    async (task: () => Promise<void>) => {
      if (batchBusy) return;
      setBatchBusy(true);
      try {
        await task();
      } catch {
        onQuickToast?.(tr('操作失败，请稍后重试', 'Action failed, please retry'));
      } finally {
        setBatchBusy(false);
      }
    },
    [batchBusy, onQuickToast, tr]
  );

  // 切换会话（streamKey 变化）自动退出多选并清空选中
  useEffect(() => {
    setSelectionMode(false);
    setSelectedMailIds(new Set<number>());
    setSelectionAnchorId(null);
    setBatchBusy(false);
    setMoreMenuOpen(false);
  }, [streamKey]);

  // 退出多选 / 无选中时自动关闭「更多」浮层
  useEffect(() => {
    if (!selectionMode || selectedMailIds.size === 0) {
      setMoreMenuOpen(false);
    }
  }, [selectionMode, selectedMailIds.size]);

  // 批量栏「更多」Portal 菜单定位与视口安全边界（规避 .classic-fold-clip overflow:hidden 裁切）
  useLayoutEffect(() => {
    if (!moreMenuOpen) return;
    const updatePos = () => {
      const btn = moreMenuBtnRef.current;
      if (!btn || typeof window === 'undefined') return;
      const rect = btn.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const pad = 8;
      const width = Math.min(256, Math.max(180, vw - pad * 2));
      const left = Math.min(
        Math.max(pad, rect.right - width),
        Math.max(pad, vw - width - pad)
      );
      const spaceBelow = vh - rect.bottom - 10;
      const spaceAbove = rect.top - 10;
      const preferAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
      const availHeight = Math.max(
        140,
        Math.min(440, preferAbove ? spaceAbove : spaceBelow)
      );
      const top = preferAbove
        ? Math.max(pad, rect.top - Math.min(availHeight, 340) - 6)
        : Math.max(pad, rect.bottom + 6);
      setMoreMenuPos({ top, left, width, maxHeight: availHeight });
    };
    updatePos();
    const onScrollOrResize = (ev: Event) => {
      if (
        ev.type === 'scroll' &&
        moreMenuPortalRef.current &&
        ev.target instanceof Node &&
        moreMenuPortalRef.current.contains(ev.target)
      ) {
        return;
      }
      updatePos();
    };
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [moreMenuOpen, moreMenuPortalRef]);

  // 「更多」浮层点击外部关闭
  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target;
      if (target instanceof Node) {
        if (moreMenuRef.current?.contains(target)) return;
        if (moreMenuPortalRef.current?.contains(target)) return;
      }
      setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('touchstart', onPointerDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('touchstart', onPointerDown, true);
    };
  }, [moreMenuOpen, moreMenuPortalRef]);

  // 消息列表变化时清理已失效的选中 ID
  useEffect(() => {
    setSelectedMailIds((prev) => {
      if (prev.size === 0) return prev;
      const next = pruneSelectedMailIds(prev, visibleMailIds);
      if (next.size === prev.size) {
        let same = true;
        for (const id of next) {
          if (!prev.has(id)) {
            same = false;
            break;
          }
        }
        if (same) return prev;
      }
      return next;
    });
  }, [visibleMailIds]);

  const prevDismissSelectionNonceRef = useRef(dismissSelectionNonce);
  useEffect(() => {
    if (dismissSelectionNonce !== prevDismissSelectionNonceRef.current) {
      prevDismissSelectionNonceRef.current = dismissSelectionNonce;
      if (dismissSelectionNonce > 0) {
        exitSelectionMode();
      }
    }
  }, [dismissSelectionNonce, exitSelectionMode]);

  const prevSelectionModeRef = useRef(selectionMode);
  useEffect(() => {
    if (prevSelectionModeRef.current !== selectionMode) {
      prevSelectionModeRef.current = selectionMode;
      onSelectionModeChange?.(selectionMode);
    }
  }, [selectionMode, onSelectionModeChange]);

  // 多选模式键盘支持：Escape 优先关浮层/避让全局弹窗与右键菜单，Cmd/Ctrl + A 切换全选/取消全选
  useEffect(() => {
    if (!selectionMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (document.querySelector('[data-mh-modal-open="1"]')) return;
      if (previewTarget) return;
      const target = e.target as HTMLElement | null;
      const inEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable ||
            (typeof target.closest === 'function' &&
              target.closest('[contenteditable="true"]')))
      );
      if (e.key === 'Escape') {
        if (bubbleCtxMenu) return;
        e.preventDefault();
        e.stopPropagation();
        if (moreMenuOpen) {
          setMoreMenuOpen(false);
          return;
        }
        exitSelectionMode();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
        if (inEditable) return;
        e.preventDefault();
        e.stopPropagation();
        setSelectedMailIds((prev) =>
          toggleSelectAllMailIds(prev, visibleMailIdsRef.current)
        );
        setSelectionAnchorId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [selectionMode, exitSelectionMode, moreMenuOpen, bubbleCtxMenu, previewTarget]);

  // ==================== 验证码速递 Bot 2.0 (@otp_bot & @BotFather) 交互状态 ====================
  const [botEntries, setBotEntries] = useState<BotStreamEntry[]>([]);
  const botEntriesRef = useRef<BotStreamEntry[]>([]);
  botEntriesRef.current = botEntries;
  const [botWizardStep, setBotWizardStep] = useState('');
  const [botWizardHint, setBotWizardHint] = useState('');
  const [botWizardDraft, setBotWizardDraft] = useState<Record<string, string>>({});
  const [botBusy, setBotBusy] = useState(false);
  const [pendingCallbackKey, setPendingCallbackKey] = useState<string | null>(null);
  const [botToast, setBotToast] = useState('');
  const botToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const botHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pinCycleIdx, setPinCycleIdx] = useState(0);
  const [unreadKeyCursor, setUnreadKeyCursor] = useState(0);
  const [nowUnixMs, setNowUnixMs] = useState(() => Date.now());
  const appVisible = useAppVisibility();

  useEffect(() => {
    setBotWizardStep('');
    setBotWizardHint('');
    setBotWizardDraft({});
    setPinCycleIdx(0);
    setUnreadKeyCursor(0);
    setBotToast('');
    if (botToastTimerRef.current) {
      clearTimeout(botToastTimerRef.current);
      botToastTimerRef.current = null;
    }
  }, [chatIdentity]);

  const showBotToast = (msg: string) => {
    if (!msg) return;
    setBotToast(msg);
    if (botToastTimerRef.current) clearTimeout(botToastTimerRef.current);
    botToastTimerRef.current = setTimeout(() => setBotToast(''), 2400);
  };

  const flashHighlightMessage = (msgId: number) => {
    setHighlightedMsgId(msgId);
    if (botHighlightTimerRef.current) clearTimeout(botHighlightTimerRef.current);
    botHighlightTimerRef.current = setTimeout(() => {
      setHighlightedMsgId((prev) => (prev === msgId ? null : prev));
    }, 1700);
  };

  useEffect(() => {
    return () => {
      if (botToastTimerRef.current) clearTimeout(botToastTimerRef.current);
      if (botHighlightTimerRef.current) clearTimeout(botHighlightTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (activeChat?.kind !== 'otp_bot' || !appVisible) return;
    setNowUnixMs(Date.now());
    const timer = window.setInterval(() => setNowUnixMs(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, [activeChat?.kind, appVisible]);

  const freshPinnedCandidates = useMemo<FreshPinnedCandidate[]>(() => {
    if (activeChat?.kind !== 'otp_bot') return [];
    const out: FreshPinnedCandidate[] = [];
    for (let i = orderedMessages.length - 1; i >= 0; i--) {
      const m = orderedMessages[i];
      if (!m.otp_code && !m.verify_url) continue;
      const effTTL = m.otp_ttl_sec && m.otp_ttl_sec > 0 ? m.otp_ttl_sec : 600;
      const recvMs = new Date(m.received_at).getTime();
      if (!Number.isFinite(recvMs)) continue;
      const ageSec = Math.max(0, Math.floor((nowUnixMs - recvMs) / 1000));
      const remainingSec = effTTL - ageSec;
      if (remainingSec > 0) {
        out.push({
          msg: m,
          remainingSec,
          platform: m.otp_platform || m.from_name || m.from_address || 'OTP',
        });
      }
    }
    return out;
  }, [activeChat?.kind, orderedMessages, nowUnixMs]);

  const unreadOTPMessages = useMemo(
    () =>
      activeChat?.kind === 'otp_bot'
        ? orderedMessages.filter((m) => !m.is_read && (m.otp_code || m.verify_url))
        : [],
    [activeChat?.kind, orderedMessages]
  );

  const handleCycleFreshPin = () => {
    if (freshPinnedCandidates.length === 0) return;
    const idx = pinCycleIdx % freshPinnedCandidates.length;
    const target = freshPinnedCandidates[idx];
    setPinCycleIdx((prev) => (prev + 1) % freshPinnedCandidates.length);
    stickToBottomRef.current = false;
    document
      .getElementById(`tg-msg-${target.msg.id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    flashHighlightMessage(target.msg.id);
  };

  const handleJumpNextUnreadOTP = () => {
    if (unreadOTPMessages.length === 0) return;
    const idx = unreadKeyCursor % unreadOTPMessages.length;
    const target = unreadOTPMessages[idx];
    setUnreadKeyCursor((prev) => (prev + 1) % unreadOTPMessages.length);
    stickToBottomRef.current = false;
    document
      .getElementById(`tg-msg-${target.id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    flashHighlightMessage(target.id);
  };

  const applyBotInteractResult = (
    res: Awaited<ReturnType<typeof api.interactOTPBot>>,
    userCommand?: string
  ) => {
    if (res.toast) {
      showBotToast(res.toast);
    }
    if (
      res.filter_patch &&
      onChangeOTPBotSubFilter &&
      (res.filter_patch === 'all' ||
        res.filter_patch === 'fresh' ||
        res.filter_patch === 'unconsumed' ||
        res.filter_patch === 'magic')
    ) {
      onChangeOTPBotSubFilter(res.filter_patch);
    }
    if (res.search_patch !== undefined) {
      onChatSearchChange(res.search_patch);
    }
    setBotWizardStep(res.next_wizard || '');
    setBotWizardHint(res.wizard_hint || '');
    setBotWizardDraft(res.wizard_draft || {});

    const nowHM = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });

    if (res.mode === 'edit') {
      const curEntries = botEntriesRef.current;
      const hitIdx = curEntries.findIndex((e) => e.card.id === res.card.id);
      const shouldSnapBottom =
        hitIdx === -1 ||
        (hitIdx === curEntries.length - 1 && stickToBottomRef.current);

      setBotEntries((prev) => {
        const hit = prev.some((e) => e.card.id === res.card.id);
        if (!hit) {
          return [
            ...prev.slice(-19),
            {
              id: `be-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              userCommand,
              sentAt: nowHM,
              card: res.card,
            },
          ];
        }
        return prev.map((e) =>
          e.card.id === res.card.id ? { ...e, card: res.card } : e
        );
      });
      if (shouldSnapBottom) {
        window.requestAnimationFrame(() => scrollToBottom(true));
      }
    } else {
      setBotEntries((prev) => [
        ...prev.slice(-19),
        {
          id: `be-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          userCommand,
          sentAt: nowHM,
          card: res.card,
        },
      ]);
      window.requestAnimationFrame(() => scrollToBottom(true));
    }
  };

  const handleSendBotCommand = async (rawCmd: string) => {
    const trimmed = rawCmd.trim();
    if (!trimmed || botBusy) return;
    setBotBusy(true);
    try {
      const res = await api.interactOTPBot({
        command: trimmed,
        wizard_step: botWizardStep || undefined,
        wizard_draft: botWizardDraft,
        account_id: accountScopeId,
        lang,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
      });
      applyBotInteractResult(res, trimmed);
      if (
        trimmed.startsWith('/newbot') ||
        botWizardStep.startsWith('newbot') ||
        botWizardStep.startsWith('edit_targets')
      ) {
        onBotsChanged?.();
      }
    } catch (err) {
      showBotToast(
        err instanceof Error
          ? err.message
          : tr('Bot 指令执行失败', 'Bot command failed')
      );
    } finally {
      setBotBusy(false);
    }
  };

  const handleTriggerBotCallback = async (cardId: string, callbackData: string) => {
    if (!callbackData || pendingCallbackKey) return;
    setPendingCallbackKey(callbackData);
    try {
      const res = await api.interactOTPBot({
        callback_data: callbackData,
        card_id: cardId,
        account_id: accountScopeId,
        lang,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
      });
      applyBotInteractResult(res);
      if (
        callbackData.startsWith('wiz:create:') ||
        callbackData.startsWith('bot:toggle:') ||
        callbackData.startsWith('bot:del_ok:') ||
        callbackData.startsWith('bot:rotate:') ||
        callbackData.startsWith('bot:targets_set:')
      ) {
        onBotsChanged?.();
      }
    } catch (err) {
      showBotToast(
        err instanceof Error
          ? err.message
          : tr('卡片操作失败', 'Card action failed')
      );
    } finally {
      setPendingCallbackKey(null);
    }
  };

  const handleCopyTextWithKey = async (val: string, key: string | number) => {
    if (!val) return;
    const ok = await copyText(val);
    if (!ok) return;
    setCopiedId(key);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedId((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const clearQuotedForChat = useCallback((targetIdentity?: string) => {
    const id = targetIdentity || activeChatIdentityRef.current;
    if (!id) return;
    clearQuotedReplyDraft(id);
    setQuotedByChat((prev) =>
      Object.prototype.hasOwnProperty.call(prev, id) && prev[id] === null
        ? prev
        : { ...prev, [id]: null }
    );
  }, []);

  const handleQuoteReply = (msg: ChatBubbleMessage) => {
    if (IS_LITE_EDITION || !chatIdentity) return;
    writeQuotedReplyDraft(chatIdentity, msg);
    setQuotedByChat((prev) => ({ ...prev, [chatIdentity]: msg }));
    setQuotedSelectionNonce((n) => n + 1);
    setTimeout(() => replyInputRef.current?.focus(), 20);
  };

  const handleForwardMessage = async (msg: ChatBubbleMessage) => {
    if (IS_LITE_EDITION || !onOpenComposeWithDraft) return;
    const originChat = activeChatIdentityRef.current;
    const reqSeq = ++forwardReqSeqRef.current;

    let detailSource: MessageDetail = {
      ...msg,
      text_body: fullTextById[msg.id] ?? msg.text_body,
      html_body: fullHTMLById[msg.id] ?? msg.html_body ?? '',
    };
    if (shouldFetchFullDetailForForward(msg, fullTextById, fullHTMLById)) {
      try {
        const fetched = await api.getMessage(msg.id, false);
        if (
          !isMountedRef.current ||
          reqSeq !== forwardReqSeqRef.current ||
          activeChatIdentityRef.current !== originChat
        ) {
          return;
        }
        if (fetched.text_body) {
          setFullTextById((prev) => ({ ...prev, [msg.id]: fetched.text_body }));
        }
        if (fetched.html_body) {
          setFullHTMLById((prev) => ({ ...prev, [msg.id]: fetched.html_body }));
        }
        detailSource = fetched;
      } catch {
        if (
          !isMountedRef.current ||
          reqSeq !== forwardReqSeqRef.current ||
          activeChatIdentityRef.current !== originChat
        ) {
          return;
        }
        // 网络或后端暂不可用时回退使用当前已加载文本转发
      }
    }
    const preset = buildComposePresetFromDetail(
      detailSource,
      'forward',
      lang === 'en',
      { accounts }
    );
    onOpenComposeWithDraft(
      preset.defaultTo,
      preset.defaultAccountId,
      preset.initialBody,
      preset.initialSubject,
      [],
      {
        mode: preset.mode,
        initialCc: preset.initialCc,
        forwardFromMsgId: preset.forwardFromMsgId,
        forwardedAttachmentsHint: preset.forwardedAttachmentsHint,
      }
    );
  };

  const extractBubbleSelectionAndLink = (
    nativeEv: Event | null,
    msgRootEl: HTMLElement | null
  ): { selectedText: string; linkHref: string } => {
    let linkHref = '';
    const path = nativeEv?.composedPath?.() || [];
    for (const node of path) {
      if (node instanceof Element && node.tagName.toLowerCase() === 'a') {
        const candidate = normalizeContextMenuLinkHref(node.getAttribute('href'));
        if (candidate) {
          linkHref = candidate;
          break;
        }
      }
    }

    const selectedText = extractBubbleSelectedText(msgRootEl);

    return { selectedText, linkHref };
  };

  const cancelTouchLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  };

  const changeMessageBodyMode = (
    targetMsg: ChatBubbleMessage,
    mode: DefaultMailBodyMode
  ) => {
    captureBodyToggleAnchor(targetMsg.id, 'auto');
    setRichModeOverrideIds((prev) => ({ ...prev, [targetMsg.id]: mode }));
    if (mode !== 'plain') {
      void ensureFullMessageBodies(targetMsg);
    }
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const scrollEl = scrollRef.current;
        const msgEl = document.getElementById(`tg-msg-${targetMsg.id}`);
        if (!scrollEl || !msgEl) return;
        const scrollRect = scrollEl.getBoundingClientRect();
        const msgRect = msgEl.getBoundingClientRect();
        const bottomOverflow = msgRect.bottom - (scrollRect.bottom - 12);
        if (bottomOverflow > 0 && bottomOverflow < 180) {
          scrollEl.scrollBy({
            top: bottomOverflow + 8,
            behavior: 'smooth',
          });
        }
      });
    }
  };

  const captureVisibleMessageExpandAnchor = (messageId: number) => {
    const scrollEl = scrollRef.current;
    const msgEl =
      typeof document !== 'undefined' ? document.getElementById(`tg-msg-${messageId}`) : null;
    if (!scrollEl || !msgEl) return;
    const scrollRect = scrollEl.getBoundingClientRect();
    const msgRect = msgEl.getBoundingClientRect();
    if (msgRect.bottom > scrollRect.top && msgRect.top < scrollRect.bottom) {
      captureBodyToggleAnchor(messageId, 'expand');
    } else {
      stickToBottomRef.current = false;
    }
  };

  const ensureFullMessageBodies = async (msg: ChatBubbleMessage) => {
    if (loadingFullTextIds[msg.id]) return;
    const needText = msg.text_truncated && fullTextById[msg.id] === undefined;
    const needHTML = msg.html_truncated && fullHTMLById[msg.id] === undefined;
    const needTransHTML =
      msg.has_translated_html && !msg.translated_html && fullTransHTMLById[msg.id] === undefined;
    if (!needText && !needHTML && !needTransHTML) return;

    const originChat = activeChatIdentityRef.current;
    setLoadingFullTextIds((prev) => ({ ...prev, [msg.id]: true }));
    try {
      const detail = await api.getMessage(msg.id, false);
      if (
        activeChatIdentityRef.current === originChat &&
        expandedIdsRef.current[msg.id] &&
        (detail.text_body || detail.html_body || detail.translated_html)
      ) {
        captureVisibleMessageExpandAnchor(msg.id);
      }
      if (detail.text_body) setFullTextById((prev) => ({ ...prev, [msg.id]: detail.text_body }));
      if (detail.html_body) setFullHTMLById((prev) => ({ ...prev, [msg.id]: detail.html_body }));
      if (detail.translated_html) {
        setFullTransHTMLById((prev) => ({ ...prev, [msg.id]: detail.translated_html! }));
      }
    } catch {
      // 保持已有内容展示
    } finally {
      setLoadingFullTextIds((prev) => ({ ...prev, [msg.id]: false }));
    }
  };

  const handleToggleBubbleTranslate = async (msg: ChatBubbleMessage) => {
    if (IS_LITE_EDITION) return;
    if (translatedOpenIds[msg.id]) {
      captureBodyToggleAnchor(msg.id, 'auto');
      setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: false }));
      return;
    }

    const effectiveMode: DefaultMailBodyMode = richModeOverrideIds[msg.id] || defaultBodyMode;
    const wantsRichHTML = msg.has_html && effectiveMode !== 'plain';

    if (
      wantsRichHTML &&
      msg.has_translated_html &&
      !msg.translated_html &&
      fullTransHTMLById[msg.id] === undefined
    ) {
      await ensureFullMessageBodies(msg);
    }

    const staleSameLang = isStaleSameLangTranslation({
      origSubject: msg.subject,
      origText: fullTextById[msg.id] ?? msg.text_body,
      origHTML: fullHTMLById[msg.id] ?? msg.html_body,
      transSubject: msg.translated_subject,
      transBody: msg.translated_body,
      transHTML: fullTransHTMLById[msg.id] ?? msg.translated_html,
    });
    const hasReadyTranslation = Boolean(
      !staleSameLang &&
        (msg.translated_body || msg.translated_subject) &&
        (!wantsRichHTML || msg.has_translated_html)
    );
    if (hasReadyTranslation) {
      captureBodyToggleAnchor(msg.id, 'auto');
      setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: true }));
      return;
    }

    const originChat = activeChatIdentityRef.current;
    stickToBottomRef.current = false;
    setTranslatingIds((prev) => ({ ...prev, [msg.id]: true }));
    setTranslateErrById((prev) => ({ ...prev, [msg.id]: '' }));
    try {
      const res = await api.translateMessage(msg.id, false);
      if (activeChatIdentityRef.current === originChat) {
        captureVisibleMessageExpandAnchor(msg.id);
      }
      onUpdateCachedTranslation(
        msg.id,
        res.translated_subject || '',
        res.translated_body || '',
        Boolean(res.has_translated_html),
        res.translated_html
      );
      if (res.translated_html) {
        setFullTransHTMLById((prev) => ({ ...prev, [msg.id]: res.translated_html! }));
      }
      setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: true }));
    } catch (e: any) {
      setTranslateErrById((prev) => ({
        ...prev,
        [msg.id]: e.message || tr('翻译失败', 'Translation failed'),
      }));
    } finally {
      setTranslatingIds((prev) => ({ ...prev, [msg.id]: false }));
    }
  };

  const handleExpandText = async (msg: ChatBubbleMessage, currentlyExpanded: boolean) => {
    const nextExpanded = !currentlyExpanded;
    captureBodyToggleAnchor(msg.id, nextExpanded ? 'expand' : 'collapse');
    setExpandedIds((prev) => ({ ...prev, [msg.id]: nextExpanded }));
    if (nextExpanded) await ensureFullMessageBodies(msg);
  };

  if (!activeChat) {
    const emptyScopeId = sidebarAccountScopeId ?? accountScopeId;
    const scopedAcc =
      viewMode === 'sender' && emptyScopeId > 0
        ? accounts.find((a) => a.id === emptyScopeId)
        : undefined;

    if (IS_LITE_EDITION) {
      const scopeHint = activeCustomFolderName
        ? tr(`分类「${activeCustomFolderName}」`, `Folder "${activeCustomFolderName}"`)
        : viewingArchived
        ? tr('已归档会话', 'Archived chats')
        : scopedAcc
        ? scopedAcc.display_name || scopedAcc.email
        : '';

      return (
        <main className="flex-1 h-full tg-chat-wallpaper flex flex-col items-center justify-center px-6 pt-[calc(1.25rem+env(safe-area-inset-top,0px))] select-none relative text-center">
          <WallpaperStage target="tg-chat" resolvedTheme={resolvedTheme} />
          <div className="hidden md:block absolute inset-x-0 top-0 h-13.5 z-20 desktop-drag-region" />
          <div className="relative z-10 flex flex-col items-center gap-2 max-w-xs">
            <div className="w-11 h-11 rounded-2xl bg-black/[0.045] dark:bg-white/[0.07] flex items-center justify-center text-[#6e6e73] dark:text-tg-muted">
              <MailOpen className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-[#1d1d1f] dark:text-tg-text">
              {accounts.length === 0
                ? tr('添加邮箱以实时接收邮件与验证码', 'Add a mailbox to receive mail & OTPs')
                : (unreadCount ?? 0) > 0
                ? tr(`当前有 ${unreadCount ?? 0} 封未读邮件`, `${unreadCount ?? 0} unread emails`)
                : tr('从左侧选择一个会话开始查看', 'Select a chat on the left')}
            </p>
            {scopeHint && (
              <span className="text-[11px] text-[#86868b] dark:text-tg-subtle">
                {scopeHint}
              </span>
            )}
            {onOpenPalette && (
              <button
                type="button"
                onClick={onOpenPalette}
                className="mt-1 px-2.5 py-1 rounded-lg bg-black/[0.05] hover:bg-black/[0.085] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[11px] font-medium text-[#52525b] dark:text-tg-muted transition-colors cursor-pointer"
              >
                {tr('按 ⌘K 搜索验证码或切换视图', 'Press ⌘K to search or switch view')}
              </button>
            )}
          </div>
        </main>
      );
    }

    return (
      <main className="flex-1 h-full tg-chat-wallpaper flex flex-col items-center px-6 pt-[calc(1.25rem+env(safe-area-inset-top,0px))] select-none relative">
        <WallpaperStage target="tg-chat" resolvedTheme={resolvedTheme} />
        <div className="hidden md:block absolute inset-x-0 top-0 h-13.5 z-20 desktop-drag-region" />

        <EmptyStageMood
          variant="tg"
          unreadCount={unreadCount}
          accountCount={accounts.length}
          tgViewMode={viewMode}
          tgViewingArchived={viewingArchived}
          tgCustomFolderName={activeCustomFolderName}
          tgScopedAccountLabel={
            scopedAcc ? scopedAcc.display_name || scopedAcc.email : undefined
          }
          onOpenPalette={onOpenPalette}
        />
      </main>
    );
  }

  const headerMeta = resolveStreamHeaderMeta({
    activeChat,
    viewMode,
    currentSenderThread,
    accounts,
    accountScopeId,
    orderedMessages: activeStreamMessages,
    total,
    tr,
  });

  const activeUnreadBanner =
    unreadBanner && unreadBanner.chatKey === chatIdentity ? unreadBanner : null;

  const jumpToFirstUnread = () => {
    if (!activeUnreadBanner) return;
    stickToBottomRef.current = false;
    document
      .getElementById(`tg-msg-${activeUnreadBanner.firstUnreadId}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const isOfficialFeedbackChat =
    activeChat.kind === 'sender' &&
    isOfficialFeedbackEmail(activeChat.senderAddress || activeChat.senderKey);

  const feedbackTopicIconMap: Record<
    FeedbackQuickTopicKey,
    React.ComponentType<{ className?: string }>
  > = {
    wish: Sparkles,
    bug: Bug,
    idea: Lightbulb,
    help: HelpCircle,
  };
  const feedbackQuickTopics = getOfficialFeedbackQuickTopics(tr).map((item) => ({
    ...item,
    icon: feedbackTopicIconMap[item.key],
  }));

  const renderOfficialFeedbackCard = (
    compact: boolean,
    options?: { overlay?: boolean; onCloseOverlay?: () => void }
  ) => (
    <div
      className={`tg-stream-surface-card ${
        options?.overlay
          ? 'shadow-xl backdrop-blur-xl bg-white/96 dark:bg-tg-elevated/96 border-tg-accent/25 dark:border-tg-accent-soft/25'
          : compact
          ? 'mb-1 bg-white/95 dark:bg-tg-bubble-in border-black/[0.07] dark:border-white/[0.09] shadow-2xs'
          : 'my-6 max-w-lg mx-auto bg-white/95 dark:bg-tg-bubble-in border-black/[0.07] dark:border-white/[0.09] shadow-2xs'
      } rounded-[16px] border px-4 py-3.5`}
    >
      <div className="flex items-start gap-3">
        <div className="relative shrink-0 mt-0.5">
          <SenderAvatar
            address={OFFICIAL_FEEDBACK_EMAIL}
            name="MailLite"
            sizeClass="w-9 h-9"
            roundedClass="rounded-full"
          />
          <span
            aria-hidden="true"
            className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-tg-accent border-[1.5px] border-white dark:border-tg-bubble-in text-white flex items-center justify-center"
          >
            <Check className="w-2 h-2 stroke-[3]" />
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="text-[13.5px] font-semibold text-[#1d1d1f] dark:text-tg-text">
                {getOfficialFeedbackBotName(tr)}
              </span>
              <span className="px-1.5 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9.5px] font-bold tracking-wider uppercase">
                BOT
              </span>
              <span className="text-[11px] font-mono text-[#86868b] dark:text-tg-subtle">
                {OFFICIAL_FEEDBACK_BOT_HANDLE} · {OFFICIAL_FEEDBACK_EMAIL}
              </span>
            </div>
            {options?.onCloseOverlay && (
              <button
                type="button"
                onClick={options.onCloseOverlay}
                className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[11px] font-medium text-[#57554F] dark:text-tg-muted transition-colors cursor-pointer"
              >
                <span>{tr('收起', 'Hide')}</span>
                <ChevronUp className="w-3 h-3" />
              </button>
            )}
          </div>
          <div className="mt-1.5 flex items-start gap-1.5 rounded-xl bg-tg-accent/[0.08] dark:bg-tg-accent/[0.14] px-2.5 py-2">
            <Sparkles className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft shrink-0 mt-[1.5px]" />
            <p className="text-[11.5px] leading-relaxed font-medium text-tg-accent-ink dark:text-tg-accent-soft">
              {IS_LITE_EDITION
                ? tr(
                    '用系统邮件向开发者许愿：Bug、改进、新功能都可以；详细说清楚你的需求会更快实现。',
                    'Wish for bug fixes, improvements or new features via your mail app — the clearer your request, the sooner it ships.'
                  )
                : tr(
                    '向开发者许愿：Bug、改进、新功能都欢迎；详细说清楚你的需求会更快实现，我们会尽量满足你的一切合理愿望。',
                    'Wish for bug fixes, improvements or new features — the clearer your request, the sooner it ships.'
                  )}
            </p>
          </div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-[#6e6e73] dark:text-tg-muted">
            {IS_LITE_EDITION
              ? tr(
                  'Lite 纯收件版不包含任何发信模块，开发者回复后将自动同步回当前对话。',
                  'Lite edition is receive-only; official replies will appear right here.'
                )
              : options?.overlay
              ? tr(
                  '纯标准邮件直连开发者，无任何第三方数据上报。点选底部快捷主题标签或直接输入（支持 ⌘V 粘贴截图），官方回信将实时推送至此。',
                  'Direct standard email to the developer with zero third-party telemetry. Pick a quick topic above the input bar or type directly (⌘V to paste screenshots).'
                )
              : tr(
                  '纯标准邮件直连开发者，无任何第三方数据上报。点选下方标签或在底部直接输入（支持 ⌘V 粘贴截图），官方回信将实时推送至此。',
                  'Direct standard email to the developer with zero third-party telemetry. Pick a topic below or type directly (⌘V to paste screenshots).'
                )}
          </p>

          {IS_LITE_EDITION ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <FeedbackVersionPicker
                selection={liteFeedbackVersion.selection}
                detected={liteFeedbackVersion.detected}
                versionOptions={liteFeedbackVersion.versionOptions}
                onChange={liteFeedbackVersion.setSelection}
                onReset={liteFeedbackVersion.resetToDetected}
                placement="bottom"
                align="left"
                size="sm"
              />
              <button
                type="button"
                onClick={() =>
                  handleCopyTextWithKey(
                    OFFICIAL_FEEDBACK_EMAIL,
                    'official-feedback-addr'
                  )
                }
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[11.5px] font-medium text-[#1d1d1f] dark:text-tg-text transition-colors cursor-pointer"
              >
                {copiedId === 'official-feedback-addr' ? (
                  <Check className="w-3 h-3 text-emerald-500" />
                ) : (
                  <Copy className="w-3 h-3 text-[#6e6e73] dark:text-tg-muted" />
                )}
                <span>
                  {copiedId === 'official-feedback-addr'
                    ? tr('已复制官方邮箱', 'Copied address')
                    : tr(`复制 ${OFFICIAL_FEEDBACK_EMAIL}`, `Copy ${OFFICIAL_FEEDBACK_EMAIL}`)}
                </span>
              </button>
              <a
                href={buildOfficialFeedbackMailto(
                  tr('[MailLite 反馈]', '[MailLite Feedback]'),
                  liteFeedbackVersion.selection,
                  tr
                )}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:text-tg-accent-soft text-[11.5px] font-medium transition-colors"
              >
                <ExternalLink className="w-3 h-3" />
                <span>{tr('调用系统邮件写信', 'Open System Mail')}</span>
              </a>
            </div>
          ) : !options?.overlay ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {feedbackQuickTopics.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() =>
                      setPresetSubjectRequest({
                        text: item.prefix,
                        nonce: Date.now(),
                      })
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/[0.045] hover:bg-tg-accent/14 dark:bg-white/[0.07] dark:hover:bg-tg-accent/22 text-[11.5px] font-medium text-[#3a3a3c] hover:text-tg-accent-ink dark:text-tg-text dark:hover:text-tg-accent-soft border border-black/[0.06] dark:border-white/[0.08] transition-colors cursor-pointer"
                  >
                    <Icon className="w-3 h-3 opacity-80" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
  const showWaitingCard =
    activeChat.kind === 'sender' &&
    !headerMeta.isFeedSender &&
    !chatSearch.trim() &&
    waitingData.items.length > 0 &&
    waitingDoneMap[activeChat.senderKey] !== waitingData.latestInboundId;

  const linkedAccountIds =
    activeChat.kind === 'sender'
      ? collectThreadAccountIds(
          currentSenderThread?.account_ids,
          activeStreamMessages.map((m) => m.account_id)
        )
      : [];

  return (
    <main
      onTouchStart={(e) => {
        const t = e.touches[0];
        edgeSwipeRef.current = t.clientX <= 32 ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchEnd={(e) => {
        const start = edgeSwipeRef.current;
        edgeSwipeRef.current = null;
        if (!start) return;
        const end = e.changedTouches[0];
        if (end.clientX - start.x > 68 && Math.abs(end.clientY - start.y) < 42) onBackMobile();
      }}
      className="flex-1 min-w-0 min-h-0 overflow-hidden h-full flex flex-col relative tg-chat-wallpaper safe-area-top"
    >
      <WallpaperStage target="tg-chat" resolvedTheme={resolvedTheme} />
      <TelegramStreamHeader
        activeChat={activeChat} viewMode={viewMode} meta={headerMeta} currentSenderThread={currentSenderThread}
        accounts={accounts} accountScopeId={accountScopeId} linkedAccountIds={linkedAccountIds} latestOTPMessage={latestOTPMessage}
        copiedId={copiedId} chatDisplayMode={chatDisplayMode} defaultBodyMode={defaultBodyMode}
        chatSwitchDirection={chatSwitchDirection}
        allowRemoteImages={effectiveAllowRemoteImages} attachmentThumbHeight={attachmentThumbHeight}
        bubbleMaxHeight={bubbleMaxHeight} collapseLongBubbles={collapseLongBubbles}
        searchBarOpen={searchBarOpen} chatSearch={chatSearch}
        inspectorOpen={inspectorOpen}
        activeUnreadBanner={activeUnreadBanner}
        showUnreadJumpBar={Boolean(activeUnreadBanner && activeUnreadBanner.count > 1)}
        onBackMobile={onBackMobile}
        onOpenPalette={onOpenPalette} onToggleInspector={onToggleInspector}
        onChangeAccountScope={onChangeAccountScope}
        onCopyHeaderOTP={(code) => handleCopyTextWithKey(code, 'header')}
        onChangeChatDisplayMode={onChangeChatDisplayMode}
        onChangeDefaultBodyMode={(mode) => { setRichModeOverrideIds({}); setDefaultBodyMode(mode); }}
        onToggleAllowRemoteImages={() => setAllowRemoteImages(!allowRemoteImages)}
        onChangeAttachmentThumbHeight={setAttachmentThumbHeight}
        onChangeBubbleMaxHeight={setBubbleMaxHeight}
        onToggleCollapseLongBubbles={() => setCollapseLongBubbles(!collapseLongBubbles)}
        onToggleSearchBar={() => {
          if (searchBarOpen && chatSearch) onChatSearchChange('');
          setSearchBarOpen((v) => !v);
        }}
        onCloseSearchBar={() => { onChatSearchChange(''); setSearchBarOpen(false); }}
        onChatSearchChange={onChatSearchChange} onMarkChatAllRead={onMarkChatAllRead}
        onSyncAccount={onSyncAccount} onEditAccount={onEditAccount} onJumpToFirstUnread={jumpToFirstUnread}
        selectionMode={selectionMode}
        onToggleSelectionMode={onBatchAction ? handleToggleSelectionMode : undefined}
      />

      <div
        className="classic-fold-grid shrink-0 z-30"
        data-open={selectionMode ? 'true' : 'false'}
        aria-hidden={!selectionMode || undefined}
        inert={!selectionMode || undefined}
      >
        <div className="classic-fold-clip">
          <div className="tg-mail-batch-bar px-3 sm:px-4 py-1.5 bg-white/95 dark:bg-tg-canvas/95 backdrop-blur-md border-b border-black/[0.08] dark:border-white/[0.09] flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={handleToggleSelectAllMails}
            title={
              selectionSummary.allSelected
                ? tr('取消全选', 'Clear selection')
                : tr('全选当前已加载邮件', 'Select all loaded emails')
            }
            aria-label={selectionSummary.allSelected ? tr('取消全选', 'Clear selection') : tr('全选', 'Select all')}
            className="w-7 h-7 rounded-full tg-mac-icon-btn flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            {selectionSummary.allSelected ? (
              <CheckSquare className="w-3.5 h-3.5 text-tg-accent" />
            ) : (
              <Square className="w-3.5 h-3.5" />
            )}
          </button>

          <span className="text-[#3a3a3c] dark:text-tg-text font-medium tabular-nums shrink-0">
            {tr(`已选 ${selectionSummary.selectedCount} 封`, `${selectionSummary.selectedCount} selected`)}
          </span>

          <button
            type="button"
            disabled={batchBusy}
            onClick={handleInvertMailSelection}
            title={tr('反选当前气泡列表', 'Invert selection')}
            className="px-2 py-1 rounded-full bg-black/[0.05] hover:bg-black/[0.09] text-[#57554F] dark:bg-white/[0.08] dark:hover:bg-white/[0.13] dark:text-tg-muted text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 shrink-0"
          >
            {tr('反选', 'Invert')}
          </button>

          {hasUnreadInLoaded && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={handleSelectUnreadMails}
              className="px-2 py-1 rounded-full bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-white/[0.12] dark:text-tg-accent-soft text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            >
              {tr('未读', 'Unread')}
            </button>
          )}

          {hasStarredInLoaded && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={handleSelectStarredMails}
              className="px-2 py-1 rounded-full bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:bg-amber-400/15 dark:hover:bg-amber-400/25 dark:text-amber-300 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            >
              {tr('星标', 'Starred')}
            </button>
          )}

          {hasAttachmentInLoaded && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={handleSelectAttachmentMails}
              className="px-2 py-1 rounded-full bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:bg-sky-400/15 dark:hover:bg-sky-400/25 dark:text-sky-300 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            >
              {tr('附件', 'Attach')}
            </button>
          )}

          <div className="flex-1 min-w-0" />

          <button
            type="button"
            disabled={batchBusy || selectionSummary.unreadSelectedIds.length === 0}
            onClick={() => void runBatchAction('mark_read', selectionSummary.unreadSelectedIds, false)}
            title={tr('标为已读', 'Mark as read')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-tg-text text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-default cursor-pointer shrink-0"
          >
            <MailOpen className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{tr('标为已读', 'Mark as read')}</span>
          </button>

          <button
            type="button"
            disabled={batchBusy || selectionSummary.readSelectedIds.length === 0}
            onClick={() => void runBatchAction('mark_unread', selectionSummary.readSelectedIds, false)}
            title={tr('标为未读', 'Mark as unread')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-tg-text text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-default cursor-pointer shrink-0"
          >
            <Mail className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{tr('标为未读', 'Mark as unread')}</span>
          </button>

          <button
            type="button"
            disabled={batchBusy || selectionSummary.selectedIds.length === 0}
            onClick={() =>
              void runBatchAction(
                selectionSummary.primaryStarAction,
                selectionSummary.primaryStarAction === 'star'
                  ? selectionSummary.unstarredSelectedIds
                  : selectionSummary.starredSelectedIds,
                false
              )
            }
            title={
              selectionSummary.primaryStarAction === 'star'
                ? tr('加星标', 'Star')
                : tr('取消星标', 'Unstar')
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-tg-text text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-default cursor-pointer shrink-0"
          >
            <Star
              className={`w-3.5 h-3.5 ${
                selectionSummary.primaryStarAction === 'unstar' ? 'fill-amber-400 text-amber-400' : ''
              }`}
            />
            <span className="hidden sm:inline">
              {selectionSummary.primaryStarAction === 'star'
                ? tr('加星标', 'Star')
                : tr('取消星标', 'Unstar')}
            </span>
          </button>

          <button
            type="button"
            disabled={batchBusy || selectionSummary.selectedIds.length === 0}
            onClick={() => void runBatchAction('delete', selectionSummary.selectedIds, true)}
            title={tr('删除所选邮件', 'Delete selected emails')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-500/12 hover:bg-rose-500/20 dark:bg-rose-500/20 dark:hover:bg-rose-500/28 text-rose-600 dark:text-rose-400 text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-default cursor-pointer shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{tr('删除', 'Delete')}</span>
          </button>

          <div ref={moreMenuRef} className="relative shrink-0">
            <button
              ref={moreMenuBtnRef}
              type="button"
              disabled={selectionSummary.selectedCount === 0 || batchBusy}
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              onClick={() => setMoreMenuOpen((prev) => !prev)}
              title={tr('更多批量操作', 'More batch actions')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default ${
                moreMenuOpen
                  ? 'bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/30 dark:text-tg-accent-soft'
                  : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-tg-text'
              }`}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{tr('更多', 'More')}</span>
            </button>

            {batchMorePopover.mounted &&
              retainedMoreMenuPos &&
              typeof document !== 'undefined' &&
              createPortal(
                <div
                  ref={moreMenuPortalRef}
                  role="menu"
                  style={{
                    top: `${retainedMoreMenuPos.top}px`,
                    left: `${retainedMoreMenuPos.left}px`,
                    width: `${retainedMoreMenuPos.width}px`,
                    maxHeight: `${retainedMoreMenuPos.maxHeight}px`,
                    pointerEvents: moreMenuOpen ? 'auto' : 'none',
                  }}
                  className="fixed z-[80] overflow-y-auto pane-quiet-scrollbar rounded-[12px] bg-white dark:bg-[#26262A] border border-black/[0.1] dark:border-white/[0.12] shadow-[0_10px_30px_rgba(24,24,27,0.18)] dark:shadow-[0_12px_34px_rgba(0,0,0,0.5)] p-1.5 space-y-1.5 desktop-no-drag"
                >
                <div className="space-y-0.5">
                  <div className="px-1.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#9A968D] dark:text-[#77746C]">
                    {tr('下载与导出', 'Download & export')}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={batchBusy || selectionSummary.selectedCount === 0}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void runBatchTask(async () => {
                        const res = await downloadMessagesEMLBatch(
                          selectionSummary.selectedIds
                        );
                        if (!res.ok && !res.cancelled && res.error) {
                          onQuickToast?.(res.error);
                        }
                      });
                    }}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                  >
                    <Download className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                    <span className="truncate">
                      {tr('导出原信 .eml (ZIP)', 'Export .eml (ZIP)')}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={
                      batchBusy ||
                      selectionSummary.attachmentSelectedIds.length === 0
                    }
                    title={
                      selectionSummary.attachmentSelectedIds.length === 0
                        ? tr('所选邮件中无附件', 'No attachments in selected emails')
                        : undefined
                    }
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void runBatchTask(async () => {
                        const res = await downloadMessageAttachmentsBatch(
                          selectionSummary.attachmentSelectedIds
                        );
                        if (!res.ok && !res.cancelled && res.error) {
                          onQuickToast?.(res.error);
                        }
                      });
                    }}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                  >
                    <Paperclip className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                    <span className="truncate">
                      {tr('打包全部附件 (ZIP)', 'Download all attachments (ZIP)')}
                    </span>
                  </button>
                </div>

                {(selectionSummary.selectedOtpCodes.length > 0 ||
                  selectionSummary.selectedAddresses.length > 0) && (
                  <div className="pt-1 border-t border-black/[0.06] dark:border-white/[0.08] space-y-0.5">
                    <div className="px-1.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#9A968D] dark:text-[#77746C]">
                      {tr('快捷复制', 'Quick copy')}
                    </div>
                    {selectionSummary.selectedOtpCodes.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={batchBusy}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          const n = selectionSummary.selectedOtpCodes.length;
                          const text = selectionSummary.selectedOtpCodes.join('\n');
                          void runBatchTask(async () => {
                            const ok = await copyText(text);
                            if (ok) {
                              onQuickToast?.(
                                tr(`已复制 ${n} 个验证码`, `Copied ${n} OTP codes`)
                              );
                            }
                          });
                        }}
                        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                      >
                        <KeyRound className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                        <span className="truncate">
                          {tr('复制验证码', 'Copy OTP codes')}
                        </span>
                      </button>
                    )}
                    {selectionSummary.selectedAddresses.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={batchBusy}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          const n = selectionSummary.selectedAddresses.length;
                          const text = selectionSummary.selectedAddresses.join(', ');
                          void runBatchTask(async () => {
                            const ok = await copyText(text);
                            if (ok) {
                              onQuickToast?.(
                                tr(
                                  `已复制 ${n} 个发件人地址`,
                                  `Copied ${n} sender addresses`
                                )
                              );
                            }
                          });
                        }}
                        className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                      >
                        <Copy className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                        <span className="truncate">
                          {tr('复制发件人地址', 'Copy sender addresses')}
                        </span>
                      </button>
                    )}
                  </div>
                )}

                {selectionSummary.selectedSenderKeys.length > 0 &&
                  (onBatchSenderPrefs || onBatchAddSendersToFolder) && (
                    <div className="pt-1 border-t border-black/[0.06] dark:border-white/[0.08] space-y-0.5">
                      <div className="px-1.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#9A968D] dark:text-[#77746C]">
                        {tr('发件人批量治理', 'Sender actions')}
                      </div>

                      {onBatchAddSendersToFolder && (
                        <>
                          {customFolders.length > 0 ? (
                            <>
                              <div className="px-1.5 py-0.5 text-[10.5px] font-medium text-[#6A6862] dark:text-[#A4A39D]">
                                {tr('归入自定义文件夹', 'Add to folder')}
                              </div>
                              <div className="max-h-32 overflow-y-auto pane-quiet-scrollbar space-y-0.5">
                                {customFolders.map((f) => (
                                  <button
                                    key={f.id}
                                    type="button"
                                    role="menuitem"
                                    disabled={batchBusy}
                                    onClick={() => {
                                      setMoreMenuOpen(false);
                                      const keys = selectionSummary.selectedSenderKeys;
                                      void runBatchTask(() =>
                                        onBatchAddSendersToFolder(f.id, keys)
                                      );
                                    }}
                                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                                  >
                                    <Folder className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                                    <span className="truncate">{f.name}</span>
                                  </button>
                                ))}
                              </div>
                            </>
                          ) : (
                            <button
                              type="button"
                              role="menuitem"
                              disabled={batchBusy || !onOpenCreateFolder}
                              onClick={() => {
                                setMoreMenuOpen(false);
                                onOpenCreateFolder?.(
                                  selectionSummary.selectedSenderKeys[0]
                                );
                              }}
                              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                            >
                              <FolderPlus className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                              <span className="truncate">
                                {tr('新建文件夹并归入', 'Create folder and add')}
                              </span>
                            </button>
                          )}
                        </>
                      )}

                      {onBatchSenderPrefs && (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={batchBusy}
                            onClick={() => {
                              setMoreMenuOpen(false);
                              const keys = selectionSummary.selectedSenderKeys;
                              void runBatchTask(() => onBatchSenderPrefs(keys, 'archive'));
                            }}
                            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                          >
                            <Archive className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                            <span className="truncate">
                              {tr('归档发件人', 'Archive senders')}
                            </span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={batchBusy}
                            onClick={() => {
                              setMoreMenuOpen(false);
                              const keys = selectionSummary.selectedSenderKeys;
                              void runBatchTask(() => onBatchSenderPrefs(keys, 'mute'));
                            }}
                            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                          >
                            <BellOff className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                            <span className="truncate">
                              {tr('静音发件人', 'Mute senders')}
                            </span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={batchBusy}
                            onClick={() => {
                              setMoreMenuOpen(false);
                              const keys = selectionSummary.selectedSenderKeys;
                              void runBatchTask(() => onBatchSenderPrefs(keys, 'block'));
                            }}
                            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-rose-600 hover:bg-rose-500/10 dark:text-rose-400 dark:hover:bg-rose-500/15 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-default"
                          >
                            <Ban className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              {tr('屏蔽发件人', 'Block senders')}
                            </span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>,
                document.body
              )}
          </div>

          <button
            type="button"
            onClick={exitSelectionMode}
            title={tr('退出多选', 'Exit selection')}
            aria-label={tr('退出多选', 'Exit selection')}
            className="w-7 h-7 rounded-full tg-mac-icon-btn flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
          </div>
        </div>
      </div>

      {headerMeta.isOTPBot && (
        <TelegramHeaderPinnedBar
          otpSummary={otpBotSummary}
          freshItems={freshPinnedCandidates}
          activeIndex={pinCycleIdx}
          onCyclePin={handleCycleFreshPin}
          onOpenMyBots={() => void handleSendBotCommand('/mybots')}
        />
      )}

      {!loading &&
        isOfficialFeedbackChat &&
        !chatSearch.trim() &&
        orderedMessages.length > 0 && (
          <div
            ref={feedbackPinnedRef}
            data-tg-feedback-pinned="1"
            className="relative shrink-0 z-25 px-3.5 sm:px-6 lg:px-8 pt-1.5 pb-0.5 desktop-no-drag"
          >
            <div className="tg-stream-content-col relative">
              <button
                type="button"
                aria-expanded={feedbackIntroExpanded}
                onClick={() => setFeedbackIntroExpanded((v) => !v)}
                className="w-full flex items-center justify-between gap-2.5 px-3 py-1.5 rounded-[12px] bg-white/88 hover:bg-white/95 dark:bg-tg-elevated/84 dark:hover:bg-tg-elevated/95 backdrop-blur-md border border-tg-accent/22 dark:border-tg-accent-soft/22 shadow-2xs transition-colors cursor-pointer text-left"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-5 h-5 rounded-full bg-tg-accent/14 dark:bg-tg-accent/22 text-tg-accent dark:text-tg-accent-soft flex items-center justify-center shrink-0">
                    <Sparkles className="w-3 h-3" />
                  </span>
                  <span className="text-[12px] font-medium text-tg-accent-ink dark:text-tg-accent-soft truncate">
                    {tr(
                      '向开发者许愿：Bug、改进、新功能都欢迎；纯标准邮件直连，无第三方上报',
                      'Wish for bug fixes, improvements or features — direct standard email, zero telemetry'
                    )}
                  </span>
                </div>
                <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[11px] font-medium text-[#57554F] dark:text-tg-muted">
                  <span>
                    {feedbackIntroExpanded
                      ? tr('收起', 'Hide')
                      : tr('展开介绍', 'About')}
                  </span>
                  {feedbackIntroExpanded ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </span>
              </button>

              {feedbackIntroExpanded && (
                <div className="absolute inset-x-0 top-full mt-1.5 z-30 tg-pop-in">
                  {renderOfficialFeedbackCard(true, {
                    overlay: true,
                    onCloseOverlay: () => setFeedbackIntroExpanded(false),
                  })}
                </div>
              )}
            </div>
          </div>
        )}

      <div
        className={`tg-room-centered-toast absolute ${
          headerMeta.isOTPBot ||
          (!loading &&
            isOfficialFeedbackChat &&
            !chatSearch.trim() &&
            orderedMessages.length > 0)
            ? 'top-26'
            : 'top-16'
        } left-1/2 -translate-x-1/2 z-30 pointer-events-none transition-[left] duration-200`}
      >
        <AnimatedFloatingPresence
          show={Boolean(botToast)}
          kind="toast-top"
          role="status"
          ariaLive="polite"
          className="px-3.5 py-1.5 rounded-full bg-[#18181b]/92 dark:bg-tg-elevated/95 backdrop-blur-md border border-white/12 text-white text-xs font-medium shadow-lg pointer-events-none whitespace-nowrap"
        >
          {botToast}
        </AnimatedFloatingPresence>
      </div>

      {chatSearch.trim() !== '' && (
        <div
          data-tg-chat-search-banner="1"
          className="relative shrink-0 z-25 px-3.5 sm:px-6 lg:px-8 pt-1.5 pb-0.5 desktop-no-drag"
        >
          <div className="tg-stream-content-col flex items-center justify-between gap-2 px-3 py-1.5 rounded-[12px] bg-amber-50/90 dark:bg-amber-500/12 border border-amber-300/60 dark:border-amber-400/25 text-[12px]">
            <div className="flex items-center gap-2 min-w-0 text-amber-950 dark:text-amber-100">
              <Search className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-300" />
              <span className="truncate">
                {loading
                  ? tr(`正在检索「${chatSearch.trim()}」...`, `Searching "${chatSearch.trim()}"...`)
                  : tr(
                      `当前对话搜索「${chatSearch.trim()}」· 命中 ${total} 封`,
                      `Search "${chatSearch.trim()}" · ${total} matches`
                    )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onChatSearchChange('')}
              className="shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium bg-white/85 hover:bg-white dark:bg-white/12 dark:hover:bg-white/20 text-amber-900 dark:text-amber-100 transition-colors cursor-pointer"
            >
              {tr('查看全部往来', 'Show all')}
            </button>
          </div>
        </div>
      )}

      {/* 对话正序滚动主视口（纯净无壁纸画布，禁用原生 overflow-anchor 由 DOM 锚点精确接管零跳动历史拼接） */}
      <div
        ref={scrollRef}
        data-tg-chat-switching={isCrossChatSwitching ? '1' : undefined}
        onScroll={handleScroll}
        onPointerDown={(e) => {
          const el = scrollRef.current;
          if (el && e.clientX >= el.getBoundingClientRect().right - 18) {
            clearPaneResizeAnchor();
            clearBodyToggleAnchor(true);
          }
        }}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > 1) {
            clearPaneResizeAnchor();
            clearBodyToggleAnchor(true);
          }
          if (e.deltaY < -1) {
            userUpIntentUntilRef.current = Date.now() + 360;
            stickToBottomRef.current = false;
            const el = scrollRef.current;
            if (
              e.deltaY < -8 &&
              el &&
              el.clientHeight > 0 &&
              el.scrollTop <= 24 &&
              settledStreamKeyRef.current === streamKey &&
              streamReady &&
              canLoadOlder &&
              !loading &&
              !loadingOlder &&
              !loadOlderFailed
            ) {
              triggerLoadOlder(false);
            }
          }
        }}
        onTouchStart={(e) => {
          touchScrollYRef.current = e.touches[0]?.clientY ?? null;
        }}
        onTouchMove={(e) => {
          const prevY = touchScrollYRef.current;
          const curY = e.touches[0]?.clientY;
          if (prevY !== null && curY !== undefined) {
            if (Math.abs(curY - prevY) > 3) {
              clearPaneResizeAnchor();
              clearBodyToggleAnchor(true);
            }
            if (curY - prevY > 3) {
              userUpIntentUntilRef.current = Date.now() + 360;
              stickToBottomRef.current = false;
              const el = scrollRef.current;
              if (
                curY - prevY > 12 &&
                el &&
                el.clientHeight > 0 &&
                el.scrollTop <= 24 &&
                settledStreamKeyRef.current === streamKey &&
                streamReady &&
                canLoadOlder &&
                !loading &&
                !loadingOlder &&
                !loadOlderFailed
              ) {
                triggerLoadOlder(false);
              }
            }
            touchScrollYRef.current = curY;
          }
        }}
        onKeyDown={(e) => {
          if (
            e.key === 'ArrowUp' ||
            e.key === 'ArrowDown' ||
            e.key === 'PageUp' ||
            e.key === 'PageDown' ||
            e.key === 'Home' ||
            e.key === 'End' ||
            e.key === ' '
          ) {
            clearPaneResizeAnchor();
            clearBodyToggleAnchor(true);
          }
          if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home') {
            userUpIntentUntilRef.current = Date.now() + 360;
            stickToBottomRef.current = false;
          }
        }}
        style={{
          paddingBottom: `${floatingDockHeight + 14}px`,
          scrollPaddingBottom: `${floatingDockHeight + 20}px`,
        }}
        className="tg-stream-scroll-viewport relative z-10 flex-1 min-h-0 overflow-y-auto [overflow-anchor:none] px-3.5 sm:px-6 lg:px-8 pt-4 desktop-no-drag"
      >
        <div
          ref={contentRef}
          className="tg-stream-content-col space-y-3.5"
        >
          {canLoadOlder && (
            <div className="flex justify-center pb-1 min-h-[34px]">
              <button
                type="button"
                disabled={loadingOlder}
                onClick={handleClickLoadOlder}
                className={`tg-stream-pill-btn inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full border text-xs font-medium transition-colors tabular-nums ${
                  loadingOlder
                    ? 'bg-[#f6f6f8] dark:bg-tg-bubble-in text-[#86868b] dark:text-tg-subtle border-black/[0.06] dark:border-white/[0.08] cursor-default'
                    : loadOlderFailed
                    ? 'bg-amber-50/90 hover:bg-amber-100/80 dark:bg-amber-950/35 dark:hover:bg-amber-950/55 text-amber-700 dark:text-amber-300 border-amber-300/80 dark:border-amber-500/35 cursor-pointer'
                    : 'bg-[#f6f6f8] hover:bg-black/[0.07] dark:bg-tg-bubble-in dark:hover:bg-tg-hover text-[#3a3a3c] dark:text-tg-text border-black/[0.07] dark:border-white/[0.09] cursor-pointer'
                }`}
              >
                {loadingOlder ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <ArrowUp className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {loadingOlder
                    ? tr(
                        `正在加载更早邮件... (${orderedMessages.length} / ${total})`,
                        `Loading older messages... (${orderedMessages.length} / ${total})`
                      )
                    : loadOlderFailed
                    ? tr(
                        `加载失败，点击重试 (${orderedMessages.length} / ${total})`,
                        `Load failed, tap to retry (${orderedMessages.length} / ${total})`
                      )
                    : tr(
                        `加载更早历史消息（已显示 ${orderedMessages.length} / ${total}）`,
                        `Load older messages (${orderedMessages.length} of ${total})`
                      )}
                </span>
              </button>
            </div>
          )}

          {!loading &&
            headerMeta.isOTPBot &&
            !chatSearch.trim() && (
              <TelegramBotInfoWelcomeCard
                onTriggerCommand={(cmd) => void handleSendBotCommand(cmd)}
              />
            )}
          {isAwaitingInitialMessages ? (
            showDelayedLoading ? (
              <div className="py-14 flex justify-center">
                <div className="tg-stream-surface-card inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-white/75 dark:bg-tg-elevated/75 border border-black/[0.06] dark:border-white/[0.08] text-xs font-medium text-[#6e6e73] dark:text-tg-muted shadow-2xs tg-pop-in">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-tg-accent dark:text-tg-accent-soft shrink-0" />
                  <span>{tr('正在加载对话…', 'Loading conversation…')}</span>
                </div>
              </div>
            ) : null
          ) : orderedMessages.length === 0 ? (
            isOfficialFeedbackChat && !chatSearch.trim() ? (
              renderOfficialFeedbackCard(false)
            ) : headerMeta.isOTPBot && botEntries.length > 0 ? null : (
              <div className="py-10 flex justify-center">
                <div className="tg-stream-surface-card px-5 py-3 rounded-2xl bg-[#f6f6f8] dark:bg-tg-bubble-in text-[#6e6e73] dark:text-tg-muted border border-black/[0.06] dark:border-white/[0.08] text-xs">
                  {headerMeta.isOTPBot
                    ? tr(
                        '当前筛选条件下暂无验证码邮件 · 可在下方输入 /newbot 创建零正文 Agent 子 Bot',
                        'No matching OTP messages · Send /newbot below to create a zero-content sub-bot'
                      )
                    : tr('当前会话暂无邮件消息', 'No messages in this chat yet')}
                </div>
              </div>
            )
          ) : (
            (() => {
              const focusedIndex = focusedMessageTarget
                ? orderedMessages.findIndex(
                    (item) => item.id === focusedMessageTarget.id
                  )
                : -1;
              const prioritizedIndices = computeBudgetedRichHydrationSet(
                orderedMessages,
                focusedIndex
              );
              return orderedMessages.map((msg, idx) => {
                const prioritizeImages = prioritizedIndices.has(idx);
              const prevMsg = idx > 0 ? orderedMessages[idx - 1] : null;
              const showDateDivider =
                !prevMsg || getDayKey(prevMsg.received_at) !== getDayKey(msg.received_at);
              const showUnreadDivider =
                activeUnreadBanner && activeUnreadBanner.firstUnreadId === msg.id;

              const isOutbound = msg.direction === 'outbound';
              const showSenderHeader =
                !isOutbound && (activeChat.kind === 'channel' || activeChat.kind === 'otp_bot');
              const showRecipientHeader = isOutbound && activeChat.kind !== 'sender';

              const isTranslatedOpen = Boolean(translatedOpenIds[msg.id]);
              const transErr = translateErrById[msg.id];
              const expanded = Boolean(expandedIds[msg.id]);

              const bodyState = resolveMessageBodyState({
                msg,
                defaultBodyMode,
                overrideMode: richModeOverrideIds[msg.id],
                isTranslatedOpen,
                expanded,
                fullText: fullTextById[msg.id],
                fullHTML: fullHTMLById[msg.id],
                fullTransHTML: fullTransHTMLById[msg.id],
                bubbleMaxHeight,
                collapseLongBubbles,
                variant: chatDisplayMode,
              });
              const visibleAttachments = filterVisibleMessageAttachments(msg.attachments);
              const hasBubbleBodySection = Boolean(
                bodyState.showNativeRich ||
                  bodyState.displayedText ||
                  bodyState.isLongText ||
                  bodyState.hasRichExtras ||
                  transErr
              );

              const curTopic = normalizeSubjectTopic(msg.subject);
              const prevTopic = prevMsg ? normalizeSubjectTopic(prevMsg.subject) : '';
              const replyTarget = resolveBubbleReplyTarget(msg, replyLookupIndex);
              const isRepeatedSubject =
                chatDisplayMode === 'bubble' &&
                activeChat.kind === 'sender' &&
                hasBubbleBodySection &&
                Boolean(curTopic) &&
                curTopic === prevTopic &&
                !isTranslatedOpen;

              const bubbleShellState = resolveBubbleTextShellState({
                isOutbound,
                subject: isTranslatedOpen && msg.translated_subject ? msg.translated_subject : msg.subject,
                isRepeatedSubject,
                showNativeRich: bodyState.showNativeRich,
                displayedText: bodyState.displayedText,
                isLongText: bodyState.isLongText,
                transErr,
                otpCode: msg.otp_code,
                hasSmartActionLink: Boolean(bodyState.smartActionLink),
                hideInlineOTPActions: !isOutbound && headerMeta.isOTPBot,
                hasExternalAttachments: visibleAttachments.length > 0,
              });
              const showTextBubble =
                bubbleShellState.showTextBubble || Boolean(replyTarget);
              const showSubjectDivider =
                bubbleShellState.showSubjectDivider || Boolean(replyTarget);

              const remoteTrackerCount =
                !isOutbound && !effectiveAllowRemoteImages
                  ? getCachedRemoteTrackerCount(
                      msg.id,
                      fullHTMLById[msg.id] || msg.html_body
                    )
                  : 0;

              const showAccountChip = accounts.length > 1 && activeChat.kind !== 'channel';
              const rawMbox = (msg.mailbox || '').trim().toUpperCase();
              const isSpamMailbox = !isOutbound && rawMbox !== '' && rawMbox !== 'INBOX';
              const accountBadgeNode =
                !isOutbound && (showAccountChip || isSpamMailbox) ? (
                  <TelegramMessageAccountBadge
                    msg={msg}
                    accounts={accounts}
                    copied={copiedId === `acc:${msg.id}`}
                    onCopy={() => handleCopyTextWithKey(msg.account_email, `acc:${msg.id}`)}
                    showAccountChip={showAccountChip}
                  />
                ) : null;

              const hasModeOverride =
                richModeOverrideIds[msg.id] !== undefined &&
                richModeOverrideIds[msg.id] !== defaultBodyMode;

              const changeModeOverride = (mode: DefaultMailBodyMode) =>
                changeMessageBodyMode(msg, mode);

              const openMenuAtPoint = (
                anchorX: number,
                anchorY: number,
                nativeEv: Event | null,
                msgRootEl: HTMLElement | null
              ) => {
                const { selectedText, linkHref } = extractBubbleSelectionAndLink(
                  nativeEv,
                  msgRootEl
                );
                setBubbleCtxMenu({
                  anchorX,
                  anchorY,
                  msg,
                  isOutbound,
                  replyTargetId: replyTarget?.id,
                  effectiveBodyMode: bodyState.effectiveBodyMode,
                  rawBody: bodyState.rawBody,
                  selectedText,
                  linkHref,
                });
              };

              const handleBubbleContextMenu = (e: React.MouseEvent<HTMLElement>) => {
                if (
                  e.shiftKey ||
                  isEditableContextMenuTarget(
                    e.target,
                    e.nativeEvent?.composedPath?.()
                  )
                ) {
                  return;
                }
                e.preventDefault();
                e.stopPropagation();
                openMenuAtPoint(
                  e.clientX,
                  e.clientY,
                  e.nativeEvent,
                  e.currentTarget
                );
              };

              const handleOpenMenuFromButton = (
                e: React.MouseEvent<HTMLButtonElement>
              ) => {
                e.preventDefault();
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                openMenuAtPoint(rect.left, rect.bottom + 4, null, null);
              };

              const handleBubblePointerDown = (
                e: React.PointerEvent<HTMLElement>
              ) => {
                if (
                  e.pointerType !== 'touch' ||
                  isEditableContextMenuTarget(
                    e.target,
                    e.nativeEvent?.composedPath?.()
                  )
                ) {
                  return;
                }
                cancelTouchLongPress();
                const startX = e.clientX;
                const startY = e.clientY;
                const targetEl = e.currentTarget;
                longPressStartRef.current = { x: startX, y: startY };
                longPressTimerRef.current = setTimeout(() => {
                  longPressTimerRef.current = null;
                  longPressStartRef.current = null;
                  const existingSel =
                    typeof window !== 'undefined'
                      ? window.getSelection()?.toString().trim()
                      : '';
                  if (existingSel) return;
                  openMenuAtPoint(startX, startY, null, targetEl);
                }, 460);
              };

              const handleBubblePointerMove = (
                e: React.PointerEvent<HTMLElement>
              ) => {
                if (e.pointerType !== 'touch' || !longPressStartRef.current) return;
                const dx = e.clientX - longPressStartRef.current.x;
                const dy = e.clientY - longPressStartRef.current.y;
                if (Math.hypot(dx, dy) > 10) {
                  cancelTouchLongPress();
                }
              };

              const peerLabel =
                activeChat.kind === 'sender'
                  ? headerMeta.headerTitle
                  : msg.to_address || tr('收件人', 'Recipient');

              const resolvedSenderName = resolveOfficialFeedbackDisplayName(
                msg.from_name,
                msg.from_address,
                tr
              );
              const isOfficialSender =
                isOfficialFeedbackEmail(msg.from_address) ||
                isOfficialFeedbackEmail(msg.from_name);
              const isOfficialOutbound = isOfficialFeedbackOutbound(
                msg.account_email,
                msg.from_address
              );

              const avatarSeed = isOutbound
                ? msg.account_email || 'me'
                : msg.from_address || msg.sender_key;
              const avatarInitials = isOutbound
                ? getAvatarInitials(msg.account_name || msg.account_email || tr('我', 'Me'), msg.account_email)
                : getAvatarInitials(resolvedSenderName || headerMeta.headerTitle, msg.from_address);

              const isFocusedHighlight = highlightedMsgId === msg.id;
              const isMenuActive = bubbleCtxMenu?.msg.id === msg.id;
              const isMailSelected = selectionMode && selectedMailIds.has(msg.id);
              const isFreshBubbleEnter =
                freshBubbleTrackerRef.current.freshIds.has(msg.id);
              const focusRingClass = isFocusedHighlight
                ? ' ring-2 ring-tg-accent ring-offset-2 ring-offset-white dark:ring-offset-tg-canvas shadow-[0_0_20px_rgba(36,129,204,0.28)]'
                : isMenuActive
                ? ' ring-1 ring-tg-accent/45 dark:ring-tg-accent-soft/55'
                : '';

              return (
                <div
                  key={msg.id}
                  id={`tg-msg-${msg.id}`}
                  onAnimationEnd={
                    isFreshBubbleEnter
                      ? (e) => {
                          if (e.target === e.currentTarget) {
                            freshBubbleTrackerRef.current.freshIds.delete(msg.id);
                            e.currentTarget.classList.remove(
                              'tg-fresh-bubble-enter'
                            );
                          }
                        }
                      : undefined
                  }
                  className={`tg-stream-msg-item${
                    isFreshBubbleEnter ? ' tg-fresh-bubble-enter' : ''
                  }${
                    selectionMode ? ' relative pl-7 select-none' : ''
                  }${
                    isMailSelected
                      ? ' rounded-2xl bg-tg-accent/[0.07] dark:bg-tg-accent/15 ring-1 ring-tg-accent/35 dark:ring-tg-accent-soft/40'
                      : ''
                  }`}
                  onClickCapture={
                    selectionMode
                      ? (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          handleToggleMailSelection(msg.id, e.shiftKey);
                        }
                      : undefined
                  }
                  onMouseDownCapture={
                    selectionMode
                      ? (e) => {
                          if (e.shiftKey) e.preventDefault();
                        }
                      : undefined
                  }
                >
                  {selectionMode && (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isMailSelected}
                      aria-label={tr('选择此邮件', 'Select this email')}
                      title={
                        isMailSelected
                          ? tr('取消选择此邮件', 'Deselect this email')
                          : tr('选择此邮件（按住 Shift 可连选）', 'Select this email (Shift-click for a range)')
                      }
                      className={`absolute left-0.5 top-2 z-20 w-5 h-5 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                        isMailSelected
                          ? 'bg-tg-accent text-white shadow-2xs'
                          : 'bg-white/90 dark:bg-tg-elevated/90 border border-black/[0.16] dark:border-white/[0.22]'
                      }`}
                    >
                      {isMailSelected && <Check className="w-3 h-3 stroke-[3]" />}
                    </button>
                  )}
                  {showDateDivider && (
                    <div className="flex justify-center my-3 select-none">
                      <span className="text-[11.5px] font-medium text-[#86868b] dark:text-tg-subtle">
                        {formatTGDatePill(msg.received_at)}
                      </span>
                    </div>
                  )}

                  {showUnreadDivider && <TelegramUnreadDivider count={activeUnreadBanner.count} />}

                  {chatDisplayMode === 'card' ? (
                    <div
                      onContextMenu={handleBubbleContextMenu}
                      onPointerDown={handleBubblePointerDown}
                      onPointerMove={handleBubblePointerMove}
                      onPointerUp={cancelTouchLongPress}
                      onPointerCancel={cancelTouchLongPress}
                      className={`tg-card-msg-surface group/msg relative w-full rounded-[18px] bg-[#f8f8fa] dark:bg-tg-bubble-in border border-black/[0.07] dark:border-white/[0.08] p-4 transition-[box-shadow,border-color] duration-300${focusRingClass}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isOutbound ? (
                            isOfficialOutbound ? (
                              <SenderAvatar
                                address={msg.account_email || msg.from_address || OFFICIAL_FEEDBACK_EMAIL}
                                name="MailLite"
                                sizeClass="w-9 h-9 shadow-2xs"
                                roundedClass="rounded-full"
                              />
                            ) : (
                              <div
                                className={`w-9 h-9 rounded-full bg-gradient-to-br ${getAvatarGradient(
                                  avatarSeed
                                )} text-white font-bold text-xs flex items-center justify-center shrink-0`}
                              >
                                {avatarInitials}
                              </div>
                            )
                          ) : (
                            <SenderAvatar
                              address={msg.from_address || avatarSeed}
                              name={isOfficialSender ? 'MailLite' : msg.from_name}
                              sizeClass="w-9 h-9"
                              roundedClass={headerMeta.isFeedSender ? 'rounded-[9px]' : 'rounded-full'}
                              tgFallback={
                                <div
                                  className={`w-9 h-9 ${
                                    headerMeta.isFeedSender ? 'rounded-[9px]' : 'rounded-full'
                                  } bg-gradient-to-br ${getAvatarGradient(
                                    avatarSeed
                                  )} text-white font-bold text-xs flex items-center justify-center shrink-0`}
                                >
                                  {avatarInitials}
                                </div>
                              }
                            />
                          )}
                          <div className="min-w-0">
                            <div
                              data-privacy="content"
                              className="text-[15px] font-bold text-[#1d1d1f] dark:text-tg-text break-words leading-snug"
                            >
                              <SearchHighlightText
                                text={
                                  isTranslatedOpen && msg.translated_subject
                                    ? msg.translated_subject
                                    : msg.subject || tr('（无主题）', '(No subject)')
                                }
                                terms={chatHighlightTerms}
                              />
                            </div>
                            <div
                              data-privacy="identity"
                              data-allhub-outbound-account={isOutbound ? msg.account_email : undefined}
                              className="text-[11.5px] text-[#86868b] dark:text-tg-muted truncate mt-0.5"
                            >
                              {isOutbound
                                ? activeChat.kind === 'sender'
                                  ? `${
                                      msg.account_name
                                        ? `${msg.account_name} <${msg.account_email}>`
                                        : msg.account_email
                                    } · ${tr('已发送', 'Sent')}`
                                  : `${tr('发给', 'To')} ${peerLabel} (${msg.account_email})`
                                : `${resolvedSenderName || msg.from_address}${
                                    resolvedSenderName &&
                                    msg.from_address &&
                                    resolvedSenderName !== msg.from_address
                                      ? ` <${msg.from_address}>`
                                      : ''
                                  }`}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {accountBadgeNode}
                          {msg.is_starred && (
                            <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />
                          )}
                          <ToggleableTimestamp
                            iso={msg.received_at}
                            className="text-[11px] text-[#86868b] dark:text-tg-subtle"
                          />
                          {renderBubbleQuickActions(msg)}
                          <button
                            type="button"
                            onClick={handleOpenMenuFromButton}
                            title={tr('消息操作（也可直接右键卡片）', 'Message actions (or right-click card)')}
                            className="p-1 rounded-lg text-[#8e8e93] hover:text-[#1d1d1f] hover:bg-black/[0.06] dark:text-tg-subtle dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                          >
                            <MoreHorizontal className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {replyTarget && (
                        <TelegramBubbleReplyQuote
                          target={replyTarget}
                          variant="card"
                          showAccountTag={accounts.length > 1}
                          accounts={accounts}
                          onJumpToMessage={handleJumpToMessage}
                        />
                      )}

                      <TelegramMessageBody
                        variant="card"
                        isOutbound={isOutbound}
                        msg={msg}
                        bodyState={bodyState}
                        expanded={expanded}
                        hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                        loadingFullContent={Boolean(loadingFullTextIds[msg.id])}
                        resolvedTheme={resolvedTheme}
                        allowRemoteImages={effectiveAllowRemoteImages}
                        highlightTerms={chatHighlightTerms}
                        accountProxyMode={
                          msg.account_proxy_mode ||
                          accounts.find((a) => a.id === msg.account_id)?.proxy_mode
                        }
                        bubbleMaxHeight={bubbleMaxHeight}
                        collapseLongBubbles={collapseLongBubbles}
                        transErr={transErr}
                        copiedId={copiedId}
                        prioritizeImages={prioritizeImages}
                        onToggleExpand={() => handleExpandText(msg, expanded)}
                        onContentResize={handleRichContentResize}
                        onCopyTextWithKey={handleCopyTextWithKey}
                        onChangeModeOverride={changeModeOverride}
                        onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                        onPreviewAttachment={(att) =>
                          setPreviewTarget({
                            messageId: msg.id,
                            attachment: att,
                            attachments: visibleAttachments,
                          })
                        }
                      />
                    </div>
                  ) : isOutbound ? (
                    /* 对标 zcode + ChatInbox 发件气泡：上方独立右对齐附件/媒体卡片 + 下方柔和蓝底文字气泡 + 右侧贴底个人小头像 */
                    <div className="group/msg flex flex-col items-end">
                      {showRecipientHeader && (
                        <div className="mb-1 pr-11 flex items-center gap-1.5 text-[11px] text-[#86868b] dark:text-tg-subtle">
                          <span
                            data-privacy="identity"
                            data-allhub-outbound-account={msg.account_email}
                            className="truncate"
                          >
                            {tr(`发给 ${peerLabel}`, `To ${peerLabel}`)}
                          </span>
                        </div>
                      )}

                      <div className="flex items-end justify-end gap-2.5 w-full">
                        <div className="flex flex-col items-end flex-1 min-w-0 max-w-full">
                          {showTextBubble && (
                            <div
                              onContextMenu={handleBubbleContextMenu}
                              onPointerDown={handleBubblePointerDown}
                              onPointerMove={handleBubblePointerMove}
                              onPointerUp={cancelTouchLongPress}
                              onPointerCancel={cancelTouchLongPress}
                              className={`relative w-fit ${
                                bodyState.showNativeRich
                                  ? 'tg-bubble-rich-out min-w-[256px] sm:min-w-[360px] max-w-[88vw] sm:max-w-[648px] md:max-w-[688px]'
                                  : 'tg-bubble-text-out max-w-[85vw] sm:max-w-[540px]'
                              } rounded-[18px] bg-tg-bubble-out-light dark:bg-tg-bubble-out px-4 py-2.5 transition-[box-shadow,border-color] duration-300${focusRingClass}`}
                            >
                              {bubbleShellState.showSubjectHeader && (
                                <div
                                  className={`flex items-center justify-between gap-2 ${
                                    showSubjectDivider
                                      ? 'mb-1.5 pb-1.5 border-b border-[#14263b]/10 dark:border-white/12'
                                      : ''
                                  }`}
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <Mail className="w-3.5 h-3.5 text-tg-accent-ink dark:text-tg-accent-soft shrink-0" />
                                    <span
                                      data-privacy="content"
                                      className="text-[14.5px] font-semibold text-[#14263b] dark:text-white leading-snug break-words"
                                    >
                                      <SearchHighlightText
                                        text={
                                          (isTranslatedOpen && msg.translated_subject
                                            ? msg.translated_subject
                                            : msg.subject) || ''
                                        }
                                        terms={chatHighlightTerms}
                                      />
                                    </span>
                                  </div>
                                </div>
                              )}

                              {replyTarget && (
                                <TelegramBubbleReplyQuote
                                  target={replyTarget}
                                  variant="bubble-out"
                                  showAccountTag={accounts.length > 1}
                                  accounts={accounts}
                                  onJumpToMessage={handleJumpToMessage}
                                />
                              )}

                              <TelegramMessageBody
                                variant="bubble"
                                isOutbound={true}
                                msg={msg}
                                bodyState={bodyState}
                                expanded={expanded}
                                hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                                loadingFullContent={Boolean(loadingFullTextIds[msg.id])}
                                resolvedTheme={resolvedTheme}
                                allowRemoteImages={effectiveAllowRemoteImages}
                                highlightTerms={chatHighlightTerms}
                                accountProxyMode={
                                  msg.account_proxy_mode ||
                                  accounts.find((a) => a.id === msg.account_id)?.proxy_mode
                                }
                                bubbleMaxHeight={bubbleMaxHeight}
                                collapseLongBubbles={collapseLongBubbles}
                                transErr={transErr}
                                copiedId={copiedId}
                                hideAttachments={true}
                                prioritizeImages={prioritizeImages}
                                onToggleExpand={() => handleExpandText(msg, expanded)}
                                onContentResize={handleRichContentResize}
                                onCopyTextWithKey={handleCopyTextWithKey}
                                onChangeModeOverride={changeModeOverride}
                                onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                                onPreviewAttachment={(att) =>
                                  setPreviewTarget({
                                    messageId: msg.id,
                                    attachment: att,
                                    attachments: visibleAttachments,
                                  })
                                }
                              />
                            </div>
                          )}

                          {visibleAttachments.length > 0 && (
                            <MessageAttachmentTray
                              messageId={msg.id}
                              attachments={visibleAttachments}
                              variant="bubble-tray"
                              align="end"
                              className={`${
                                showTextBubble ? 'mt-1' : ''
                              } tg-bubble-tray-out max-w-[85vw] sm:max-w-[540px]`}
                              standaloneFocusClass={
                                !showTextBubble ? focusRingClass : ''
                              }
                              onContentResize={handleRichContentResize}
                              onPreviewAttachment={(att) =>
                                setPreviewTarget({
                                  messageId: msg.id,
                                  attachment: att,
                                  attachments: visibleAttachments,
                                })
                              }
                              onContextMenu={handleBubbleContextMenu}
                              onPointerDown={handleBubblePointerDown}
                              onPointerMove={handleBubblePointerMove}
                              onPointerUp={cancelTouchLongPress}
                              onPointerCancel={cancelTouchLongPress}
                            />
                          )}
                        </div>

                        {isOfficialOutbound ? (
                          <div
                            title={
                              msg.account_email
                                ? tr(`发件邮箱: ${msg.account_email}`, `Sent from: ${msg.account_email}`)
                                : undefined
                            }
                            className="shrink-0 mb-0.5"
                          >
                            <SenderAvatar
                              address={msg.account_email || msg.from_address || OFFICIAL_FEEDBACK_EMAIL}
                              name="MailLite"
                              sizeClass="w-8.5 h-8.5 shadow-2xs"
                              roundedClass="rounded-full"
                            />
                          </div>
                        ) : (
                          <div
                            title={
                              msg.account_email
                                ? tr(`发件邮箱: ${msg.account_email}`, `Sent from: ${msg.account_email}`)
                                : undefined
                            }
                            className={`w-8.5 h-8.5 rounded-full bg-gradient-to-br ${getAvatarGradient(
                              avatarSeed
                            )} text-white font-bold text-[12.5px] flex items-center justify-center shrink-0 mb-0.5 shadow-2xs`}
                          >
                            {avatarInitials}
                          </div>
                        )}
                      </div>

                      <div className="mt-1 pr-11 py-0.5 flex flex-wrap items-center gap-2 text-[11px] leading-normal text-[#86868b] dark:text-tg-subtle tabular-nums select-none">
                        {msg.has_html && hasModeOverride && (
                          <span className="inline-flex items-center gap-1.5">
                            <TelegramBodyModeSwitcher
                              variant="bubble"
                              effectiveBodyMode={bodyState.effectiveBodyMode}
                              onChangeMode={changeModeOverride}
                              onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                            />
                          </span>
                        )}
                        {!IS_LITE_EDITION && isTranslatedOpen && (
                          <button
                            type="button"
                            onClick={() => handleToggleBubbleTranslate(msg)}
                            className="text-[10.5px] leading-[1.35] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                          >
                            {tr('已译 · 原文', 'Translated · Orig')}
                          </button>
                        )}
                        {msg.is_starred && <Star className="w-3 h-3 fill-amber-400 text-amber-400" />}
                        <span
                          data-allhub-outbound-account={
                            !showRecipientHeader ? msg.account_email : undefined
                          }
                          title={
                            accounts.length > 1 && activeChat.kind === 'sender' && msg.account_email
                              ? tr(`发件邮箱: ${msg.account_email}`, `Sent from: ${msg.account_email}`)
                              : undefined
                          }
                          className="inline-flex items-center gap-1"
                        >
                          <ToggleableTimestamp iso={msg.received_at} />
                          <span>
                            · {tr('已发送', 'Sent')}
                            {accounts.length > 1 && activeChat.kind === 'sender' && msg.account_email
                              ? ` · ${resolveAccountCompactLabel(
                                  {
                                    accountId: msg.account_id,
                                    accountEmail: msg.account_email,
                                    accountName: msg.account_name,
                                  },
                                  accounts
                                )}`
                              : ''}
                          </span>
                        </span>
                        <span className="hidden md:inline-flex">{renderBubbleQuickActions(msg)}</span>
                        <button
                          type="button"
                          onClick={handleOpenMenuFromButton}
                          className="md:hidden p-0.5 rounded text-[#8e8e93]"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    /* 对标 ChatInbox 收件气泡：左下侧对方小头像 + 18px 柔灰圆角气泡 + 外侧左下方时间戳与追踪器防护微标 */
                    <div className="group/msg flex flex-col items-start">
                      {showSenderHeader && (
                        <div className="mb-1 pl-11 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-[#6e6e73] dark:text-tg-muted max-w-full">
                          <span data-privacy="identity" className="truncate">
                            {isOfficialSender
                              ? resolvedSenderName
                              : msg.otp_platform ||
                                resolvedSenderName ||
                                tr('未知发件人', 'Unknown sender')}
                          </span>
                          {headerMeta.isOTPBot &&
                            (() => {
                              const effTTL =
                                msg.otp_ttl_sec && msg.otp_ttl_sec > 0
                                  ? msg.otp_ttl_sec
                                  : 600;
                              const recvMs = new Date(msg.received_at).getTime();
                              const remSec = Number.isFinite(recvMs)
                                ? effTTL - Math.max(0, Math.floor((nowUnixMs - recvMs) / 1000))
                                : 0;
                              const fresh = remSec > 0;
                              const mins = Math.max(1, Math.ceil(remSec / 60));
                              return (
                                <>
                                  <span
                                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-medium tabular-nums ${
                                      fresh
                                        ? 'bg-emerald-500/14 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                                        : 'bg-black/[0.05] text-[#8e8e93] dark:bg-white/[0.07] dark:text-tg-subtle'
                                    }`}
                                  >
                                    {fresh
                                      ? tr(`● 有效 · 约 ${mins}m`, `● Fresh · ~${mins}m`)
                                      : tr('已过有效期', 'Expired')}
                                  </span>
                                  {msg.otp_consumed_by && (
                                    <span className="px-1.5 py-0.2 rounded-full bg-indigo-500/14 text-indigo-700 dark:bg-indigo-500/22 dark:text-indigo-300 text-[10px] font-mono font-medium">
                                      {tr(
                                        `🤖 已由 @${msg.otp_consumed_by} 提取`,
                                        `🤖 Claimed by @${msg.otp_consumed_by}`
                                      )}
                                    </span>
                                  )}
                                </>
                              );
                            })()}
                        </div>
                      )}

                      <div className="flex items-end justify-start gap-2.5 w-full">
                        <SenderAvatar
                          address={msg.from_address || avatarSeed}
                          name={isOfficialSender ? 'MailLite' : msg.from_name}
                          sizeClass="w-8.5 h-8.5 mb-0.5 shadow-2xs"
                          roundedClass={headerMeta.isFeedSender ? 'rounded-[9px]' : 'rounded-full'}
                          tgFallback={
                            <div
                              className={`w-8.5 h-8.5 ${
                                headerMeta.isFeedSender ? 'rounded-[9px]' : 'rounded-full'
                              } bg-gradient-to-br ${getAvatarGradient(
                                avatarSeed
                              )} text-white font-bold text-[12.5px] flex items-center justify-center shrink-0`}
                            >
                              {avatarInitials}
                            </div>
                          }
                        />

                        <div className="flex flex-col items-start flex-1 min-w-0 max-w-full">
                          {showTextBubble && (
                            <div
                              onContextMenu={handleBubbleContextMenu}
                              onPointerDown={handleBubblePointerDown}
                              onPointerMove={handleBubblePointerMove}
                              onPointerUp={cancelTouchLongPress}
                              onPointerCancel={cancelTouchLongPress}
                              className={`relative w-fit ${
                                bodyState.showNativeRich
                                  ? 'tg-bubble-rich-in min-w-[256px] sm:min-w-[366px] max-w-[88vw] sm:max-w-[656px] md:max-w-[696px]'
                                  : msg.otp_code || bodyState.smartActionLink
                                  ? 'tg-bubble-text-in min-w-[250px] sm:min-w-[300px] max-w-[85vw] sm:max-w-[550px]'
                                  : 'tg-bubble-text-in max-w-[85vw] sm:max-w-[550px]'
                              } rounded-[18px] bg-tg-bubble-in-light dark:bg-tg-bubble-in px-4 py-2.5 transition-[box-shadow,border-color] duration-300${focusRingClass}`}
                            >
                              {bubbleShellState.showSubjectHeader && (
                                <div
                                  className={`flex items-center justify-between gap-2 ${
                                    showSubjectDivider
                                      ? 'mb-2 pb-1.5 border-b border-black/[0.07] dark:border-white/[0.09]'
                                      : ''
                                  }`}
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <Mail className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted shrink-0" />
                                    <span
                                      data-privacy="content"
                                      className="text-[15px] font-bold text-[#1d1d1f] dark:text-tg-text leading-snug break-words"
                                    >
                                      <SearchHighlightText
                                        text={
                                          isTranslatedOpen && msg.translated_subject
                                            ? msg.translated_subject
                                            : msg.subject || tr('（无主题）', '(No subject)')
                                        }
                                        terms={chatHighlightTerms}
                                      />
                                    </span>
                                  </div>
                                </div>
                              )}

                              {replyTarget && (
                                <TelegramBubbleReplyQuote
                                  target={replyTarget}
                                  variant="bubble-in"
                                  showAccountTag={accounts.length > 1}
                                  accounts={accounts}
                                  onJumpToMessage={handleJumpToMessage}
                                />
                              )}

                              <TelegramMessageBody
                                variant="bubble"
                                isOutbound={false}
                                msg={msg}
                                bodyState={bodyState}
                                expanded={expanded}
                                hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                                loadingFullContent={Boolean(loadingFullTextIds[msg.id])}
                                resolvedTheme={resolvedTheme}
                                allowRemoteImages={effectiveAllowRemoteImages}
                                highlightTerms={chatHighlightTerms}
                                accountProxyMode={
                                  msg.account_proxy_mode ||
                                  accounts.find((a) => a.id === msg.account_id)?.proxy_mode
                                }
                                bubbleMaxHeight={bubbleMaxHeight}
                                collapseLongBubbles={collapseLongBubbles}
                                transErr={transErr}
                                copiedId={copiedId}
                                hideInlineOTPActions={headerMeta.isOTPBot}
                                hideAttachments={true}
                                prioritizeImages={prioritizeImages}
                                onToggleExpand={() => handleExpandText(msg, expanded)}
                                onContentResize={handleRichContentResize}
                                onCopyTextWithKey={handleCopyTextWithKey}
                                onChangeModeOverride={changeModeOverride}
                                onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                                onPreviewAttachment={(att) =>
                                  setPreviewTarget({
                                    messageId: msg.id,
                                    attachment: att,
                                    attachments: visibleAttachments,
                                  })
                                }
                              />
                            </div>
                          )}

                          {visibleAttachments.length > 0 && (
                            <MessageAttachmentTray
                              messageId={msg.id}
                              attachments={visibleAttachments}
                              variant="bubble-tray"
                              align="start"
                              className={`${
                                showTextBubble ? 'mt-1' : ''
                              } tg-bubble-tray-in max-w-[85vw] sm:max-w-[550px]`}
                              standaloneFocusClass={
                                !showTextBubble ? focusRingClass : ''
                              }
                              onContentResize={handleRichContentResize}
                              onPreviewAttachment={(att) =>
                                setPreviewTarget({
                                  messageId: msg.id,
                                  attachment: att,
                                  attachments: visibleAttachments,
                                })
                              }
                              onContextMenu={handleBubbleContextMenu}
                              onPointerDown={handleBubblePointerDown}
                              onPointerMove={handleBubblePointerMove}
                              onPointerUp={cancelTouchLongPress}
                              onPointerCancel={cancelTouchLongPress}
                            />
                          )}

                          {/* 复刻 Telegram Web A 气泡外置毛玻璃 InlineButtons（一键拷码 + 打开/复制确认链接） */}
                          {headerMeta.isOTPBot &&
                            (msg.otp_code ||
                              bodyState.smartActionLink?.url ||
                              msg.verify_url) &&
                            (() => {
                              const row: BotInlineButton[] = [];
                              if (msg.otp_code) {
                                row.push({
                                  text: msg.otp_consumed_by
                                    ? tr(
                                        `📋 复制验证码 ${msg.otp_code}（已由 @${msg.otp_consumed_by} 提取）`,
                                        `📋 Copy ${msg.otp_code} (@${msg.otp_consumed_by})`
                                      )
                                    : tr(
                                        `📋 复制验证码 ${msg.otp_code}`,
                                        `📋 Copy OTP ${msg.otp_code}`
                                      ),
                                  copy_text: msg.otp_code,
                                  accent: !msg.otp_consumed_by,
                                });
                              }
                              const linkUrl =
                                bodyState.smartActionLink?.url || msg.verify_url;
                              if (linkUrl && /^https?:\/\//i.test(linkUrl)) {
                                row.push({
                                  text: tr('🔗 打开确认链接', '🔗 Open Verify Link'),
                                  url: linkUrl,
                                });
                                if (!msg.otp_code) {
                                  row.push({
                                    text: tr('📋 复制链接', '📋 Copy Link'),
                                    copy_text: linkUrl,
                                  });
                                }
                              }
                              return row.length > 0 ? (
                                <TelegramInlineButtons
                                  rows={[row]}
                                  onCopied={(copiedText) =>
                                    showBotToast(
                                      msg.otp_code && copiedText === msg.otp_code
                                        ? tr(
                                            `✓ 已复制验证码 ${msg.otp_code}`,
                                            `✓ Copied OTP ${msg.otp_code}`
                                          )
                                        : tr(
                                            '✓ 已复制确认链接',
                                            '✓ Copied verification link'
                                          )
                                    )
                                  }
                                />
                              ) : null;
                            })()}
                        </div>
                      </div>

                      {/* 气泡外侧左下方元数据条 */}
                      <div className="mt-1 pl-11 py-0.5 flex flex-wrap items-center gap-2 text-[11px] leading-normal text-[#86868b] dark:text-tg-subtle tabular-nums select-none">
                        <ToggleableTimestamp iso={msg.received_at} />
                        {msg.is_starred && <Star className="w-3 h-3 fill-amber-400 text-amber-400" />}

                        {remoteTrackerCount > 0 && (
                          <span
                            title={tr(
                              `已自动拦截 ${remoteTrackerCount} 处外链图片/追踪像素`,
                              `Blocked ${remoteTrackerCount} remote images / tracking pixels`
                            )}
                            className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400"
                          >
                            <ShieldCheck className="w-3 h-3" />
                          </span>
                        )}

                        {accountBadgeNode}

                        {!IS_LITE_EDITION && isTranslatedOpen && (
                          <button
                            type="button"
                            onClick={() => handleToggleBubbleTranslate(msg)}
                            className="text-[10.5px] leading-[1.35] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                          >
                            {tr('已译 · 原文', 'Translated · Orig')}
                          </button>
                        )}

                        {msg.has_html && hasModeOverride && (
                          <span className="inline-flex items-center gap-1.5">
                            <TelegramBodyModeSwitcher
                              variant="bubble"
                              effectiveBodyMode={bodyState.effectiveBodyMode}
                              onChangeMode={changeModeOverride}
                              onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                            />
                          </span>
                        )}

                        <span className="hidden md:inline-flex">{renderBubbleQuickActions(msg)}</span>
                        <button
                          type="button"
                          onClick={handleOpenMenuFromButton}
                          className="md:hidden p-0.5 rounded text-[#8e8e93]"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            });
            })()
          )}

          {/* 流内 @BotFather & @otp_bot 原地交互卡片流 */}
          {headerMeta.isOTPBot && botEntries.length > 0 && (
            <TelegramBotCardStream
              entries={botEntries}
              pendingCallbackKey={pendingCallbackKey}
              onCallback={(cardId, cb) => void handleTriggerBotCallback(cardId, cb)}
              onToast={showBotToast}
            />
          )}

          {/* 对标 ChatInbox 标志性「✦ 等你回复」100% 本地确定性智能待办卡 */}
          {showWaitingCard && activeChat.kind === 'sender' && (
            <div className="tg-stream-surface-card mt-4 rounded-[14px] bg-[#f8f8fa] dark:bg-tg-dock-dark border border-black/[0.08] dark:border-white/[0.11] px-4 py-3 tg-pop-in">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                  <span className="text-[13px] font-bold text-[#1d1d1f] dark:text-tg-text">
                    {tr('等你回复', 'Waiting on you')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    dismissWaitingCard(activeChat.senderKey, waitingData.latestInboundId)
                  }
                  className="text-xs font-medium text-[#86868b] hover:text-[#1d1d1f] dark:text-tg-subtle dark:hover:text-white transition-colors cursor-pointer"
                >
                  {tr('完成', 'Done')}
                </button>
              </div>

              <div className="space-y-1.5">
                {waitingData.items.map((q) => {
                  const sourceMsg = orderedMessages.find((m) => m.id === q.messageId);
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        if (!IS_LITE_EDITION && sourceMsg) {
                          handleQuoteReply(sourceMsg);
                        } else {
                          handleJumpToMessage(q.messageId);
                        }
                      }}
                      title={
                        IS_LITE_EDITION
                          ? tr('点击跳转到对应原邮件', 'Jump to source message')
                          : tr('点击引用该问题并聚焦回复框', 'Quote & focus reply box')
                      }
                      className="w-full py-1 px-2 -mx-2 rounded-lg hover:bg-black/[0.045] dark:hover:bg-white/[0.06] flex items-center justify-between gap-3 text-left transition-colors cursor-pointer group/wq"
                    >
                      <span className="text-[13px] text-[#3a3a3c] dark:text-[#d1d1d6] group-hover/wq:text-[#1d1d1f] dark:group-hover/wq:text-white leading-snug">
                        {q.question}
                      </span>
                      <span className="shrink-0 text-[11.5px] text-[#86868b] dark:text-tg-subtle tabular-nums">
                        {formatTGDatePill(q.receivedAt)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 右下角双层浮动导航球栈：未读验证码钥匙圆球 + 回到底部圆球（动态跟随悬浮岛高度避让 + 双向弹性进退场） */}
      <div
        style={{ bottom: `${floatingDockHeight + 10}px` }}
        className={`pointer-events-none absolute right-5 ${
          inspectorOpen
            ? 'md:right-[calc(var(--tg-inspector-footprint,312px)+12px)]'
            : ''
        } z-20 flex flex-col items-center gap-2.5 transition-[bottom,right] duration-200 ease-out`}
      >
        <AnimatedFloatingPresence
          show={headerMeta.isOTPBot && unreadOTPMessages.length > 0}
          kind="orb"
          className="pointer-events-auto"
        >
          <button
            type="button"
            onClick={handleJumpNextUnreadOTP}
            title={tr(
              `逐条跳读未读验证码 (${unreadOTPMessages.length})`,
              `Jump to unread OTP (${unreadOTPMessages.length})`
            )}
            className="relative w-9.5 h-9.5 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 text-white shadow-md flex items-center justify-center hover:scale-105 transition-transform cursor-pointer"
          >
            <KeyRound className="w-4 h-4" />
            <span className="absolute -top-1.5 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-700 border border-white/30 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
              {unreadOTPMessages.length > 99 ? '99+' : unreadOTPMessages.length}
            </span>
          </button>
        </AnimatedFloatingPresence>

        <AnimatedFloatingPresence
          show={showScrollBottom || newBelowCount > 0}
          kind="orb"
          className="pointer-events-auto"
        >
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            title={tr('回到底部最新消息', 'Jump to latest message')}
            className="relative w-9.5 h-9.5 rounded-full tg-mac-icon-btn flex items-center justify-center hover:scale-105 transition-transform cursor-pointer"
          >
            <ArrowDown className="w-4 h-4" />
            {newBelowCount > 0 && (
              <span className="absolute -top-1.5 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-tg-accent text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                {newBelowCount}
              </span>
            )}
          </button>
        </AnimatedFloatingPresence>
      </div>

      {/* 底部真悬浮毛玻璃输入岛槽位：叠加于消息流之上，滚动时历史消息柔和滑过岛底 */}
      <div
        ref={dockSlotRef}
        data-tg-reply-dock="1"
        className="tg-floating-dock-slot pointer-events-none absolute inset-x-0 bottom-0 z-20"
      >
        {headerMeta.isOTPBot ? (
          <TelegramBotComposer
            otpSummary={otpBotSummary}
            subFilter={otpBotSubFilter}
            unreadInLoaded={unreadInLoaded}
            latestOTPMessage={latestOTPMessage}
            copiedId={copiedId}
            inspectorOpen={inspectorOpen}
            busy={botBusy}
            wizardStep={botWizardStep}
            wizardHint={botWizardHint}
            onChangeSubFilter={(next) => onChangeOTPBotSubFilter?.(next)}
            onSendCommand={(txt) => void handleSendBotCommand(txt)}
            onCancelWizard={() => {
              setBotWizardStep('');
              setBotWizardHint('');
              setBotWizardDraft({});
              void handleSendBotCommand('/cancel');
            }}
            onCopyTextWithKey={handleCopyTextWithKey}
            onToggleInspector={onToggleInspector}
            onMarkChatAllRead={onMarkChatAllRead}
          />
        ) : (
          <TelegramReplyDock
            activeChat={activeChat} chatIdentity={chatIdentity} headerTitle={headerMeta.headerTitle}
            isOTPBot={headerMeta.isOTPBot} total={total} unreadInLoaded={unreadInLoaded}
            currentSenderThread={currentSenderThread} accounts={accounts} orderedMessages={activeStreamMessages}
            latestOTPMessage={latestOTPMessage} latestVerifyMessage={latestVerifyMessage}
            copiedId={copiedId} quotedMsg={quotedMsg} quotedSelectionNonce={quotedSelectionNonce} replyInputRef={replyInputRef}
            inspectorOpen={inspectorOpen} presetSubjectRequest={presetSubjectRequest}
            onToggleInspector={onToggleInspector}
            onClearQuotedMsg={clearQuotedForChat}
            onJumpToMessage={handleJumpToMessage}
            onPreviewQuotedAttachment={(messageId, att) =>
              setPreviewTarget({
                messageId,
                attachment: att,
                attachments: quotedMsg?.id === messageId ? quotedMsg.attachments : undefined,
              })
            }
            onCopyTextWithKey={handleCopyTextWithKey}
            onPrefAction={onPrefAction} onMarkChatAllRead={onMarkChatAllRead}
            onOpenComposeWithDraft={onOpenComposeWithDraft} onSentMessage={onSentMessage}
            onQueued={onOutboxQueued}
          />
        )}
      </div>

      {!IS_LITE_EDITION && actionSnoozeMsg && (
        <ActionSnoozePopover
          open={Boolean(actionSnoozeMsg)}
          messageId={actionSnoozeMsg.id}
          messageSubject={actionSnoozeMsg.subject}
          onClose={() => setActionSnoozeMsg(null)}
          onDone={() => {
            setActionSnoozeMsg(null);
            onQuickToast?.(tr('已稍后处理', 'Snoozed'));
            notifyActionsChanged();
          }}
          onError={(msg) => onQuickToast?.(msg)}
        />
      )}

      {bubbleCtxMenu && (
        <TelegramMessageContextMenu
          menu={bubbleCtxMenu}
          isTranslatedOpen={Boolean(translatedOpenIds[bubbleCtxMenu.msg.id])}
          isTranslating={Boolean(translatingIds[bubbleCtxMenu.msg.id])}
          onClose={() => setBubbleCtxMenu(null)}
          onJumpToReplyTarget={handleJumpToMessage}
          onQuoteReply={handleQuoteReply}
          onForward={
            !IS_LITE_EDITION && onOpenComposeWithDraft
              ? (target) => void handleForwardMessage(target)
              : undefined
          }
          onCopyText={(txt, toastLabel) => {
            void copyText(txt).then((ok) => {
              if (ok) showBotToast(toastLabel);
            });
          }}
          onToggleTranslate={(target) => void handleToggleBubbleTranslate(target)}
          onOpenHTMLModal={onOpenHTMLModal}
          onToggleStar={onToggleStar}
          onToggleRead={onToggleRead}
          onSelectForBatch={onBatchAction ? handleSelectForBatch : undefined}
          onUnsubscribe={
            IS_LITE_EDITION
              ? undefined
              : async (target) => {
                  if (target.dkim_status !== 'pass') {
                    const msg = tr(
                      '该邮件 DKIM 未通过可信验证，已禁用一键退订',
                      'DKIM verification not trusted — one-click unsubscribe disabled'
                    );
                    if (onQuickToast) onQuickToast(msg);
                    else showBotToast(msg);
                    return;
                  }
                  try {
                    await api.unsubscribeMessage(target.id, false);
                    const okMsg = tr(
                      '已提交一键退订请求',
                      'One-click unsubscribe request sent'
                    );
                    if (onQuickToast) onQuickToast(okMsg);
                    else showBotToast(okMsg);
                  } catch (err) {
                    const errMsg =
                      err instanceof Error && err.message
                        ? err.message
                        : tr('退订失败，请稍后重试', 'Unsubscribe failed');
                    if (onQuickToast) onQuickToast(errMsg);
                    else showBotToast(errMsg);
                  }
                }
          }
          onChangeBodyMode={changeMessageBodyMode}
          onDelete={(target) => {
            if (quotedMsg && quotedMsg.id === target.id) {
              clearQuotedForChat(chatIdentity);
            }
            onDeleteMessage(target);
          }}
        />
      )}

      <AttachmentPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
    </main>
  );
});
