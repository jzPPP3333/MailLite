import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  RefreshCw,
  CheckCheck,
  Paperclip,
  Star,
  Copy,
  Check,
  ChevronDown,
  Loader2,
  X,
  Inbox,
  MailCheck,
  Send,
  SquarePen,
  Sun,
  Moon,
  Menu,
  Mail,
  MailOpen,
  Trash2,
  AlertCircle,
  KeyRound,
  SlidersHorizontal,
  Settings,
  Bug,
  ExternalLink,
  Lightbulb,
  Sparkles,
  MessageCircleMore,
  Plus,
  MoreVertical,
  Pin,
  PinOff,
  Archive,
  ArchiveRestore,
  BellOff,
  Ban,
  Bookmark,
  Users,
  ArrowUp,
  Link2,
  CheckSquare,
  ListChecks,
  MoreHorizontal,
  Download,
  FolderPlus,
  Folder,
  Languages,
  Clock,
  RotateCcw,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type MailFilter,
  type MessageSummary,
  type OverviewCounts,
  type SavedSearch,
  type SenderThread,
  type TGCustomFolder,
  type TGPrefAction,
} from '../api/client';
import { SearchAssistPopover } from './SearchAssistPopover';
import { SearchHighlightText } from './SearchHighlightText';
import {
  applySearchSuggestion,
  buildSearchSuggestions,
  clearRecentSearches,
  extractSearchHighlightTerms,
  formatSearchMatchBadge,
  parseActiveSearchChips,
  pushRecentSearch,
  readRecentSearches,
  removeRecentSearch,
  removeSearchToken,
  toggleSearchOperatorToken,
  type SearchSuggestionItem,
} from '../utils/searchQuery';
import { IS_LITE_EDITION } from '../edition';
import { useUpdateAvailability } from '../hooks/useUpdateAvailability';
import {
  usePopoverPresence,
  useRetainedValue,
} from '../hooks/useAnimeMotion';
import { useI18n } from '../i18n';
import type { ResolvedTheme, ThemeMode } from '../theme';
import {
  runClassicListSwapStagger,
  runPaperRevealAnimation,
  triggerMicroFeedback,
  type CancellableMotionHandle,
} from '../utils/animeMotion';
import { parseAccountConnectionError } from '../utils/accountError';
import { resolveAccountCompactLabel } from '../utils/accountCompactLabel';
import { CompactAccountLabelText } from './CompactAccountLabelText';
import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  buildOfficialFeedbackMailto,
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from '../utils/officialFeedback';
import { shouldAutoLoadNextOnScroll } from '../utils/pagination';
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
  downloadMessagesEMLBatch,
  downloadMessageAttachmentsBatch,
} from '../platform/bridge';
import { markQuietPaneScrolling } from '../utils/paneMotionCoordinator';
import { formatLocalizedRelativeTime } from '../utils/time';
import {
  formatOtpDisplayCode,
  resolveContactMessageListFilter,
  type ClassicFilterChangeSource,
} from '../utils/classicScope';
import { computeOTPFreshness } from '../utils/aliasGenerator';
import type { ClassicLayoutStyle } from '../utils/classicLayoutPrefs';
import {
  formatSnoozeRemainingLabel,
  formatUnixDateTime,
  snoozeIsActive,
} from '../utils/actionsHelpers';
import { formatUpdateBadgeHint } from '../utils/updateAvailability';
import {
  formatMailTimeBucketLabel,
  groupItemsByTimeBucket,
  type ClassicContactDrillTarget,
  type ClassicListViewMode,
} from '../utils/classicContactView';
import { isEditableContextMenuTarget } from '../utils/tgBubbleContextMenu';
import { renderTGFolderIcon } from '../tg/TelegramFolderModal';
import {
  cleanPreviewText,
  formatTGChatListTime,
  getAvatarGradient,
  getAvatarInitials,
  getFolderColorStyles,
  inferLocalSenderCategory,
} from '../tg/tgUtils';
import {
  ClassicContactContextMenu,
  ClassicMessageContextMenu,
  resolveMessageContactIdentity,
  type ClassicContactContextMenuState,
  type ClassicMessageContextMenuState,
} from './ClassicMessageContextMenu';
import { getProviderDotColor } from './ProviderBadge';
import { SenderAvatar } from './SenderAvatar';
import {
  FeedbackVersionPicker,
  useFeedbackVersionState,
} from './FeedbackVersionPicker';

interface MessageListProps {
  messages: MessageSummary[];
  total: number;
  counts?: OverviewCounts;
  selectedFilter?: MailFilter;
  selectedAccountId?: number;
  layoutStyle?: ClassicLayoutStyle;
  listWidth?: number;
  loading: boolean;
  syncingAll: boolean;
  syncingSingleAccount?: boolean;
  activeAccount?: Account | null;
  accounts?: Account[];
  selectedMessageId: number | null;
  highlightedMessageId?: number | null;
  searchQuery: string;
  searchSortMode?: 'date' | 'relevance';
  onChangeSearchSortMode?: (mode: 'date' | 'relevance') => void;
  searchError?: string | null;
  savedSearches?: SavedSearch[];
  onSelectSavedSearch?: (item: SavedSearch) => void;
  onCommitSearch?: (q: string) => void;
  title: string;
  sidebarCollapsed?: boolean;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onToggleTheme: () => void;
  onSwitchTelegram?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  onMarkAllRead?: () => void;
  markingAllRead?: boolean;
  onExpandSidebar?: () => void;
  onOpenMobileMenu: () => void;
  onOpenPalette?: () => void;
  onOpenCompose?: () => void;
  onClickFeedback?: () => void;
  onOpenFeedbackCompose?: (subjectPrefix?: string) => void;
  onEditAccount?: (acc: Account) => void;
  onOpenSettings?: () => void;
  onOpenShareLinks?: () => void;
  onSearchChange: (q: string) => void;
  isCurrentSearchSaved?: boolean;
  onToggleSaveCurrentSearch?: () => void | Promise<void>;
  onSelectFilter?: (
    filter: MailFilter,
    accountId?: number,
    source?: ClassicFilterChangeSource
  ) => void;
  onSelectMessage: (msg: MessageSummary) => void;
  onPrefetchMessage?: (msg: MessageSummary) => void;
  onToggleStar: (msg: MessageSummary) => void;
  onToggleRead?: (msg: MessageSummary) => void;
  onDeleteMessage?: (msg: MessageSummary) => void;
  onReplyMessage?: (msg: MessageSummary) => void;
  onReplyAllMessage?: (msg: MessageSummary) => void;
  onForwardMessage?: (msg: MessageSummary) => void;
  /** 行动快捷操作：稍后处理 (H) / 转为待办 (T) / 加入日程 */
  onSnoozeMessage?: (msg: MessageSummary) => void;
  onConvertToTask?: (msg: MessageSummary) => void;
  onAddToCalendar?: (msg: MessageSummary) => void;
  /** 稍后处理列表行内一键提前回流 */
  onClearSnooze?: (msg: MessageSummary) => void;
  onComposeToContact?: (email: string) => void;
  onBatchAction?: (
    action: 'mark_read' | 'mark_unread' | 'star' | 'unstar' | 'delete',
    ids: number[]
  ) => Promise<boolean | void> | boolean | void;
  onBatchSenderPrefAction?: (
    senderKeys: string[],
    action: 'archive' | 'mute' | 'block'
  ) => Promise<void>;
  onBatchAddSendersToFolder?: (
    folderId: number,
    senderKeys: string[]
  ) => Promise<void>;
  onMarkSenderRead?: (senderKey: string) => void;
  onSyncAll: () => void;
  onSyncAccount?: (accountId: number) => void;
  loadingMore?: boolean;
  hasMore?: boolean;
  loadMoreFailed?: boolean;
  onLoadMore: (manual?: boolean) => void;
  // 按联系人聚合、联系人钻取子视图与自定义文件夹分类联动
  listViewMode?: ClassicListViewMode;
  onChangeListViewMode?: (mode: ClassicListViewMode) => void;
  customFolders?: TGCustomFolder[];
  activeFolder?: TGCustomFolder | null;
  onClearActiveFolder?: () => void;
  onEditFolder?: (folder: TGCustomFolder) => void;
  onOpenCreateFolder?: (initialSenderKey?: string) => void;
  onToggleFolderMembership?: (folderId: number, senderKey: string) => void;
  activeContact?: ClassicContactDrillTarget | null;
  onViewContactMessages?: (contact: ClassicContactDrillTarget) => void;
  onSelectContactSubMessage?: (
    msg: MessageSummary,
    contact: ClassicContactDrillTarget
  ) => void;
  onFilterContactInMessages?: (contact: ClassicContactDrillTarget) => void;
  contactSubMailRefreshToken?: number;
  onOpenContactThread?: (msg: MessageSummary) => void;
  onExitContactDrill?: () => void;
  onOpenInTelegram?: (contact: ClassicContactDrillTarget) => void;
  onPrefAction?: (senderKey: string, action: TGPrefAction) => void;
  onCopyToast?: (text: string, toastLabel: string) => void;
  contacts?: SenderThread[];
  contactsTotal?: number;
  contactsLoading?: boolean;
  contactsHasMore?: boolean;
  contactsLoadingMore?: boolean;
  onLoadMoreContacts?: () => void;
  contactSortMode?: 'time' | 'unread_first' | 'volume';
  onChangeContactSortMode?: (sort: 'time' | 'unread_first' | 'volume') => void;
  senderThreadByKey?: ReadonlyMap<string, SenderThread>;
}

export const MessageList: React.FC<MessageListProps> = React.memo(({
  messages,
  total,
  counts,
  selectedFilter = 'all',
  selectedAccountId = 0,
  layoutStyle = 'floating-paper',
  listWidth = 388,
  loading,
  syncingAll,
  syncingSingleAccount = false,
  activeAccount = null,
  accounts = [],
  selectedMessageId,
  highlightedMessageId,
  searchQuery,
  searchSortMode = 'date',
  onChangeSearchSortMode,
  searchError = null,
  savedSearches = [],
  onSelectSavedSearch,
  onCommitSearch,
  title,
  themeMode,
  resolvedTheme,
  onToggleTheme,
  onSwitchTelegram,
  onMarkAllRead,
  markingAllRead = false,
  onOpenMobileMenu,
  onOpenCompose,
  onClickFeedback,
  onOpenFeedbackCompose,
  onEditAccount,
  onOpenSettings,
  onOpenShareLinks,
  onSearchChange,
  isCurrentSearchSaved = false,
  onToggleSaveCurrentSearch,
  onSelectFilter,
  onSelectMessage,
  onPrefetchMessage,
  onToggleStar,
  onToggleRead,
  onDeleteMessage,
  onReplyMessage,
  onReplyAllMessage,
  onForwardMessage,
  onSnoozeMessage,
  onConvertToTask,
  onAddToCalendar,
  onClearSnooze,
  onComposeToContact,
  onBatchAction,
  onBatchSenderPrefAction,
  onBatchAddSendersToFolder,
  onMarkSenderRead,
  onSyncAll,
  onSyncAccount,
  loadingMore = false,
  hasMore,
  loadMoreFailed = false,
  onLoadMore,
  listViewMode = 'messages',
  onChangeListViewMode,
  customFolders = [],
  activeFolder = null,
  onClearActiveFolder,
  onEditFolder,
  onOpenCreateFolder,
  onToggleFolderMembership,
  activeContact = null,
  onViewContactMessages,
  onSelectContactSubMessage,
  onFilterContactInMessages,
  contactSubMailRefreshToken = 0,
  onOpenContactThread,
  onExitContactDrill,
  onOpenInTelegram,
  onPrefAction,
  onCopyToast,
  contacts = [],
  contactsTotal = 0,
  contactsLoading = false,
  contactsHasMore = false,
  contactsLoadingMore = false,
  onLoadMoreContacts,
  contactSortMode = 'time',
  onChangeContactSortMode,
  senderThreadByKey,
}) => {
  const { isEn, tr, toggleLang } = useI18n();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [copiedFeedbackAddr, setCopiedFeedbackAddr] = useState(false);
  const [msgCtxMenu, setMsgCtxMenu] =
    useState<ClassicMessageContextMenuState | null>(null);
  const [contactCtxMenu, setContactCtxMenu] =
    useState<ClassicContactContextMenuState | null>(null);
  const [swipedMsgId, setSwipedMsgId] = useState<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; id: number } | null>(
    null
  );
  const liteFeedbackVersion = useFeedbackVersionState();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const listContentRef = useRef<HTMLDivElement | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;
  const isContactListMode = listViewMode === 'contacts';
  const canLoadMore = (hasMore ?? messages.length < total) && messages.length < total;
  const drilledContactKey = isContactListMode
    ? ''
    : activeContact?.senderKey || '';

  // 邮件 ⇄ 联系人切换：在 Paint 前同步启动视口首屏错峰动效（逐行上浮 + 芯片弹性入场，零双闪、零百层卡顿）
  // 左侧邮箱账号 / 智能信箱 / 分类文件夹切换：等待新作用域数据落地后仅播一次单合成层纸页轻柔叠化，避免旧列表先硬砸顶部再瞬闪替换
  const scopeSignature = `${selectedAccountId}:${selectedFilter}:${activeFolder?.id ?? 0}:${drilledContactKey}`;
  const prevScopeSignatureRef = useRef(scopeSignature);
  const prevListViewModeRef = useRef(listViewMode);
  const pendingRevealKindRef = useRef<'none' | 'scope' | 'mode-swap'>('none');
  const pendingScrollResetRef = useRef(false);
  const prevSelectedContactTopRef = useRef<{ key: string; top: number } | null>(null);
  const scopeRevealHandleRef = useRef<CancellableMotionHandle | null>(null);
  const flipAnimRef = useRef<Animation | null>(null);
  const isWaitingListScope = isContactListMode
    ? contactsLoading
    : loading && messages.length === 0;

  useLayoutEffect(() => {
    const modeChanged = prevListViewModeRef.current !== listViewMode;
    const scopeChanged = prevScopeSignatureRef.current !== scopeSignature;
    if (modeChanged || scopeChanged) {
      // 切左栏作用域前捕获当前选中联系人在视口中的纵坐标，用于新列表落地后的 FLIP 平滑滑移
      if (!modeChanged && isContactListMode && activeContact) {
        const curEl = listContentRef.current?.querySelector<HTMLElement>(
          '[data-classic-selected="1"]'
        );
        if (curEl) {
          prevSelectedContactTopRef.current = {
            key: activeContact.senderKey.trim().toLowerCase(),
            top: curEl.getBoundingClientRect().top,
          };
        } else {
          prevSelectedContactTopRef.current = null;
        }
      } else {
        prevSelectedContactTopRef.current = null;
      }
      prevListViewModeRef.current = listViewMode;
      prevScopeSignatureRef.current = scopeSignature;
      pendingRevealKindRef.current = modeChanged ? 'mode-swap' : 'scope';
      pendingScrollResetRef.current = true;
      setSwipedMsgId((prev) => (prev === null ? prev : null));
    }
    if (pendingRevealKindRef.current !== 'none' && !isWaitingListScope) {
      const kind = pendingRevealKindRef.current;
      pendingRevealKindRef.current = 'none';
      const prevAnchor = prevSelectedContactTopRef.current;
      prevSelectedContactTopRef.current = null;

      let keptSelectedRow: HTMLElement | null = null;
      if (pendingScrollResetRef.current) {
        pendingScrollResetRef.current = false;
        const sc = scrollRef.current;
        if (sc) {
          const keptSelectedEl =
            kind === 'scope' && isContactListMode && activeContact
              ? listContentRef.current?.querySelector<HTMLElement>(
                  '[data-classic-selected="1"]'
                ) || null
              : null;
          if (keptSelectedEl) {
            keptSelectedEl.scrollIntoView({ block: 'nearest' });
            keptSelectedRow = keptSelectedEl.closest<HTMLElement>('[data-swap-row="1"]');
          } else {
            sc.scrollTop = 0;
          }
        }
      }
      scopeRevealHandleRef.current?.cancel();
      if (kind === 'mode-swap') {
        scopeRevealHandleRef.current = runClassicListSwapStagger(
          listContentRef.current
        );
      } else {
        // 切左栏作用域采用极克制的微叠化（0.62 -> 1，3px 微上浮），不再出现 0.35 泛暗闪屏
        const targetEl = listContentRef.current;
        if (
          targetEl &&
          typeof targetEl.animate === 'function' &&
          !(
            typeof window !== 'undefined' &&
            window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
          )
        ) {
          try {
            const anim = targetEl.animate(
              [
                { opacity: 0.62, transform: 'translate3d(0, 3px, 0)' },
                { opacity: 1, transform: 'translate3d(0, 0, 0)' },
              ],
              {
                duration: 185,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }
            );
            scopeRevealHandleRef.current = {
              cancel: () => {
                try {
                  anim.cancel();
                } catch {
                  // ignore
                }
              },
            };
          } catch {
            scopeRevealHandleRef.current = runPaperRevealAnimation(
              listContentRef.current ?? scrollRef.current,
              'classic-account-scope-switch'
            );
          }
        }
      }

      // 仅在短距离位移（<= 96px）内叠加轻柔 FLIP 微滑，避免大幅跨行穿插撞车产生割裂感
      if (
        keptSelectedRow &&
        prevAnchor &&
        activeContact &&
        prevAnchor.key === activeContact.senderKey.trim().toLowerCase() &&
        typeof keptSelectedRow.animate === 'function' &&
        !(
          typeof window !== 'undefined' &&
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        )
      ) {
        const nextTop = keptSelectedRow.getBoundingClientRect().top;
        const rawDelta = prevAnchor.top - nextTop;
        if (Math.abs(rawDelta) >= 4 && Math.abs(rawDelta) <= 96) {
          try {
            flipAnimRef.current?.cancel();
            flipAnimRef.current = keptSelectedRow.animate(
              [
                { transform: `translate3d(0, ${rawDelta}px, 0)` },
                { transform: 'translate3d(0, 0, 0)' },
              ],
              {
                duration: 240,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }
            );
          } catch {
            // ignore unsupported WAAPI errors
          }
        }
      }
    }
  }, [
    listViewMode,
    scopeSignature,
    isWaitingListScope,
    isContactListMode,
    activeContact,
  ]);

  useEffect(() => {
    return () => {
      scopeRevealHandleRef.current?.cancel();
      flipAnimRef.current?.cancel();
    };
  }, []);

  // ===== 联系人模式行内手风琴邮件子目录 =====
  const SUB_MAIL_PAGE_SIZE = 8;
  const SUB_MAIL_MORE_SIZE = 12;
  const [expandedContactKeys, setExpandedContactKeys] = useState<
    Record<string, boolean>
  >({});
  const [contactSubMails, setContactSubMails] = useState<
    Record<
      string,
      {
        scopeKey: string;
        items: MessageSummary[];
        total: number;
        loading: boolean;
        showLoader: boolean;
        loadingMore: boolean;
      }
    >
  >({});
  const contactSubMailsRef = useRef(contactSubMails);
  contactSubMailsRef.current = contactSubMails;
  const expandedContactKeysRef = useRef(expandedContactKeys);
  expandedContactKeysRef.current = expandedContactKeys;
  const contactSubMailReqSeqRef = useRef<Record<string, number>>({});
  const subMailLoaderTimersRef = useRef<
    Record<string, ReturnType<typeof setTimeout>>
  >({});

  useEffect(() => {
    return () => {
      for (const timer of Object.values(subMailLoaderTimersRef.current)) {
        clearTimeout(timer);
      }
      subMailLoaderTimersRef.current = {};
    };
  }, []);

  const trimmedSearchQuery = searchQuery.trim();
  const [debouncedSubMailSearch, setDebouncedSubMailSearch] = useState(
    trimmedSearchQuery
  );

  useEffect(() => {
    if (!trimmedSearchQuery) {
      setDebouncedSubMailSearch('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSubMailSearch(trimmedSearchQuery);
    }, 220);
    return () => clearTimeout(timer);
  }, [trimmedSearchQuery]);

  const subMailEffectiveFilter = resolveContactMessageListFilter(
    true,
    selectedFilter
  );
  const subMailScopeKey = `${selectedAccountId}|${subMailEffectiveFilter}|${debouncedSubMailSearch}`;

  const loadContactSubMails = (
    rawSenderKey: string,
    opts: { reset: boolean; silent?: boolean }
  ) => {
    const key = rawSenderKey.trim().toLowerCase();
    if (!key) return;
    const prevEntry = contactSubMailsRef.current[key];
    if (!opts.reset && prevEntry?.loadingMore) return;

    const seq = (contactSubMailReqSeqRef.current[key] || 0) + 1;
    contactSubMailReqSeqRef.current[key] = seq;
    if (subMailLoaderTimersRef.current[key]) {
      clearTimeout(subMailLoaderTimersRef.current[key]);
      delete subMailLoaderTimersRef.current[key];
    }

    const offset = opts.reset ? 0 : prevEntry?.items.length || 0;
    const limit = opts.reset
      ? Math.max(SUB_MAIL_PAGE_SIZE, opts.silent ? prevEntry?.items.length || 0 : 0)
      : SUB_MAIL_MORE_SIZE;

    // SWR 预保留：同账号/全部邮箱切换可保留预过滤子邮件防塌陷；切至具体单账号时严格丢弃非目标账号残影，避免失败后错显旧邮箱邮件
    setContactSubMails((prev) => {
      const existing = prev[key];
      const sameScope = existing?.scopeKey === subMailScopeKey;
      let retainedItems: MessageSummary[] = existing?.items || [];
      if (opts.reset && !sameScope && retainedItems.length > 0 && selectedAccountId > 0) {
        retainedItems = retainedItems.filter(
          (m) => m.account_id === selectedAccountId
        );
      }
      const hasRetained = retainedItems.length > 0;
      return {
        ...prev,
        [key]: {
          scopeKey: sameScope ? subMailScopeKey : existing?.scopeKey || subMailScopeKey,
          items: opts.reset ? (hasRetained ? retainedItems : []) : existing?.items || [],
          total: opts.reset
            ? hasRetained
              ? Math.max(retainedItems.length, sameScope ? existing?.total || 0 : retainedItems.length)
              : 0
            : existing?.total || 0,
          loading: opts.reset && !(opts.silent && sameScope && hasRetained),
          showLoader: false,
          loadingMore: !opts.reset,
        },
      };
    });

    // 160ms 延迟骨架提示：本地请求通常 10ms 内返回，直接一次性从 0fr 丝滑展开到最终高度，彻底消除「加载条→内容」两段弹跳
    if (opts.reset && !(opts.silent && prevEntry?.items.length)) {
      subMailLoaderTimersRef.current[key] = setTimeout(() => {
        delete subMailLoaderTimersRef.current[key];
        if (contactSubMailReqSeqRef.current[key] !== seq) return;
        setContactSubMails((prev) => {
          const cur = prev[key];
          if (!cur || !cur.loading || cur.items.length > 0) return prev;
          return { ...prev, [key]: { ...cur, showLoader: true } };
        });
      }, 160);
    }

    void api
      .listMessages({
        account_id: selectedAccountId,
        sender_key: key,
        filter: subMailEffectiveFilter,
        search: debouncedSubMailSearch,
        limit: Math.min(limit, 80),
        offset,
      })
      .then((res) => {
        if (contactSubMailReqSeqRef.current[key] !== seq) return;
        if (subMailLoaderTimersRef.current[key]) {
          clearTimeout(subMailLoaderTimersRef.current[key]);
          delete subMailLoaderTimersRef.current[key];
        }
        setContactSubMails((prev) => {
          const existing = prev[key];
          let nextItems = res.items || [];
          if (!opts.reset && existing && existing.scopeKey === subMailScopeKey) {
            const seen = new Set(existing.items.map((m) => m.id));
            nextItems = [
              ...existing.items,
              ...nextItems.filter((m) => !seen.has(m.id)),
            ];
          }
          return {
            ...prev,
            [key]: {
              scopeKey: subMailScopeKey,
              items: nextItems,
              total: res.total ?? nextItems.length,
              loading: false,
              showLoader: false,
              loadingMore: false,
            },
          };
        });
      })
      .catch(() => {
        if (contactSubMailReqSeqRef.current[key] !== seq) return;
        if (subMailLoaderTimersRef.current[key]) {
          clearTimeout(subMailLoaderTimersRef.current[key]);
          delete subMailLoaderTimersRef.current[key];
        }
        setContactSubMails((prev) => {
          const existing = prev[key];
          if (!existing) return prev;
          const staleScopeReset =
            opts.reset && existing.scopeKey !== subMailScopeKey;
          return {
            ...prev,
            [key]: {
              ...existing,
              scopeKey: staleScopeReset ? subMailScopeKey : existing.scopeKey,
              items: staleScopeReset ? [] : existing.items,
              total: staleScopeReset ? 0 : existing.total,
              loading: false,
              showLoader: false,
              loadingMore: false,
            },
          };
        });
      });
  };

  const toggleContactAccordion = (contact: ClassicContactDrillTarget) => {
    const key = contact.senderKey.trim().toLowerCase();
    if (!key) return;
    const willOpen = !expandedContactKeysRef.current[key];
    // 单活平滑手风琴：展开新联系人时自动柔和收起上一个已展开的联系人，列表高度稳态不跳乱
    setExpandedContactKeys(willOpen ? { [key]: true } : {});
    if (willOpen) {
      const existing = contactSubMailsRef.current[key];
      const hasFresh =
        existing &&
        existing.scopeKey === subMailScopeKey &&
        existing.items.length > 0 &&
        !existing.loading;
      loadContactSubMails(key, { reset: true, silent: Boolean(hasFresh) });
    }
  };

  // 作用域或外部消息刷新时：
  // 1. 仍在当前列表中的已展开联系人静默 SWR 刷新子目录（零塌陷）；
  // 2. 新联系人列表落地后，自动收起不在当前邮箱里的过期展开键，保持列表整洁。
  useEffect(() => {
    if (!isContactListMode || contactsLoading) return;
    const openKeys = Object.keys(expandedContactKeysRef.current).filter(
      (k) => expandedContactKeysRef.current[k]
    );
    if (openKeys.length === 0) return;
    const visibleKeySet = new Set(
      contacts.map((c) => c.sender_key.trim().toLowerCase())
    );
    const staleKeys = openKeys.filter((k) => !visibleKeySet.has(k));
    if (staleKeys.length > 0) {
      setExpandedContactKeys((prev) => {
        const next = { ...prev };
        for (const k of staleKeys) delete next[k];
        return next;
      });
    }
    for (const k of openKeys) {
      if (!visibleKeySet.has(k)) continue;
      const existing = contactSubMailsRef.current[k];
      const sameScope = existing?.scopeKey === subMailScopeKey;
      loadContactSubMails(k, {
        reset: true,
        silent: Boolean(sameScope && existing && existing.items.length > 0),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isContactListMode, subMailScopeKey, contactSubMailRefreshToken, contactsLoading]);

  // ===== 多选模式（经典视图批量操作） =====
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedMailIds, setSelectedMailIds] = useState<Set<number>>(
    () => new Set<number>()
  );
  const [selectionAnchorId, setSelectionAnchorId] = useState<number | null>(
    null
  );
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
  const activeMoreMenuPos = useRetainedValue(moreMenuPos);

  // Web 端手机窄屏顶栏「更多」毛玻璃菜单：收拢多选、/tg 视图、官方反馈、主题与语言等低频项
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const mobileMoreRef = useRef<HTMLDivElement | null>(null);
  const mobileMoreBtnRef = useRef<HTMLButtonElement | null>(null);
  const mobileMorePopover = usePopoverPresence<HTMLDivElement>(
    mobileMoreOpen,
    'top right'
  );
  const mobileMorePortalRef = mobileMorePopover.menuRef;
  const [mobileMorePos, setMobileMorePos] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
  const activeMobileMorePos = useRetainedValue(mobileMorePos);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [localSearchInput, setLocalSearchInput] = useState(searchQuery);
  const isSearchComposingRef = useRef(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() =>
    readRecentSearches()
  );
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isSearchComposingRef.current) {
      setLocalSearchInput(searchQuery);
    }
  }, [searchQuery]);

  useEffect(() => {
    const onFocusSearch = (ev: Event) => {
      const detail = (ev as CustomEvent<{ focus?: boolean }>).detail;
      setSearchExpanded(true);
      if (detail?.focus === false) return;
      window.requestAnimationFrame(() => {
        const target =
          window.innerWidth < 768
            ? mobileSearchInputRef.current
            : searchInputRef.current;
        target?.focus();
        target?.select();
      });
    };
    window.addEventListener('maillite:focus-search', onFocusSearch);
    return () =>
      window.removeEventListener('maillite:focus-search', onFocusSearch);
  }, []);

  useEffect(() => {
    if (!searchExpanded) return;
    const id = window.requestAnimationFrame(() => {
      if (window.innerWidth >= 768) {
        searchInputRef.current?.focus();
      }
    });
    return () => window.cancelAnimationFrame(id);
  }, [searchExpanded]);

  const searchHighlightTerms = React.useMemo(
    () => extractSearchHighlightTerms(searchQuery),
    [searchQuery]
  );

  const activeSearchChips = React.useMemo(
    () => parseActiveSearchChips(searchQuery),
    [searchQuery]
  );

  const suggestionSenders = React.useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ address: string; name?: string; customName?: string }> = [];
    const pushSender = (address?: string, name?: string, customName?: string) => {
      const addr = (address || '').trim();
      if (!addr) return;
      const key = addr.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ address: addr, name, customName });
    };
    if (senderThreadByKey) {
      for (const th of senderThreadByKey.values()) {
        pushSender(th.sender_address || th.sender_key, th.sender_name);
        if (out.length >= 40) break;
      }
    }
    for (const m of messages) {
      pushSender(m.from_address, m.from_name);
      if (out.length >= 60) break;
    }
    return out;
  }, [senderThreadByKey, messages]);

  const suggestionAccounts = React.useMemo(
    () =>
      accounts.map((a) => ({
        email: a.email,
        displayName: a.display_name,
      })),
    [accounts]
  );

  const searchSuggestions = React.useMemo(
    () =>
      buildSearchSuggestions(localSearchInput, {
        senders: suggestionSenders,
        accounts: suggestionAccounts,
      }),
    [localSearchInput, suggestionSenders, suggestionAccounts]
  );

  useEffect(() => {
    setActiveSuggestionIdx(-1);
  }, [searchSuggestions.length, localSearchInput]);

  const updateSearchValue = (next: string, immediate = false) => {
    setLocalSearchInput(next);
    if (immediate && onCommitSearch) {
      onCommitSearch(next);
    } else {
      onSearchChange(next);
    }
  };

  const commitSearchAndRecordHistory = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed) {
      setRecentSearches(pushRecentSearch(trimmed));
    }
    if (onCommitSearch) {
      onCommitSearch(raw);
    } else {
      onSearchChange(raw);
    }
  };

  const handleApplySuggestion = (item: SearchSuggestionItem) => {
    const next = applySearchSuggestion(localSearchInput, item);
    updateSearchValue(next, item.appendSpace);
    window.requestAnimationFrame(() => {
      const target =
        window.innerWidth < 768
          ? mobileSearchInputRef.current
          : searchInputRef.current;
      target?.focus();
    });
  };

  const handleToggleQuickChip = (token: string, group?: 'date') => {
    const exclusive =
      group === 'date' ? ['newer_than:7d', 'newer_than:30d'] : undefined;
    const next = toggleSearchOperatorToken(localSearchInput, token, exclusive);
    commitSearchAndRecordHistory(next);
  };

  const handleSearchInputKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.nativeEvent.isComposing || isSearchComposingRef.current || e.keyCode === 229) {
      return;
    }
    const assistPopoverVisible =
      searchFocused &&
      searchSuggestions.length > 0 &&
      (typeof window === 'undefined' || window.innerWidth >= 768);
    if (assistPopoverVisible) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveSuggestionIdx((idx) =>
          idx < 0 ? 0 : (idx + 1) % searchSuggestions.length
        );
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveSuggestionIdx((idx) =>
          idx < 0
            ? searchSuggestions.length - 1
            : (idx - 1 + searchSuggestions.length) % searchSuggestions.length
        );
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        handleApplySuggestion(
          searchSuggestions[activeSuggestionIdx >= 0 ? activeSuggestionIdx : 0]
        );
        return;
      }
      if (e.key === 'Enter' && activeSuggestionIdx >= 0) {
        e.preventDefault();
        handleApplySuggestion(
          searchSuggestions[activeSuggestionIdx] || searchSuggestions[0]
        );
        return;
      }
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      commitSearchAndRecordHistory(localSearchInput);
      setSearchFocused(false);
      return;
    }
    if (e.key === 'ArrowDown' && !isContactListMode && messages.length > 0) {
      e.preventDefault();
      setSearchFocused(false);
      onSelectMessage(messages[0]);
      e.currentTarget.blur();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (localSearchInput) {
        updateSearchValue('', true);
      } else {
        setSearchFocused(false);
        setSearchExpanded(false);
        e.currentTarget.blur();
      }
    }
  };

  const orderedMailIds = React.useMemo(
    () => messages.map((m) => m.id),
    [messages]
  );

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedMailIds(new Set<number>());
    setSelectionAnchorId(null);
    setMoreMenuOpen(false);
  };

  const enterSelectionMode = (initialId?: number) => {
    setSelectionMode(true);
    if (typeof initialId === 'number' && initialId > 0) {
      setSelectedMailIds((prev) => toggleMailSelectionId(prev, initialId));
      setSelectionAnchorId(initialId);
    }
  };

  // 切换视图上下文时自动退出多选并清空选中
  useEffect(() => {
    setSelectionMode(false);
    setSelectedMailIds(new Set<number>());
    setSelectionAnchorId(null);
    setMoreMenuOpen(false);
    setMobileMoreOpen(false);
  }, [
    selectedFilter,
    selectedAccountId,
    activeFolder?.id,
    activeContact?.senderKey,
    listViewMode,
  ]);

  // 「更多」弹出菜单：退出多选或无选中邮件时自动关闭
  useEffect(() => {
    if (!selectionMode || isContactListMode || selectedMailIds.size === 0) {
      setMoreMenuOpen(false);
    }
  }, [selectionMode, isContactListMode, selectedMailIds.size]);

  // Web 端手机窄屏顶栏「更多」菜单 Portal 定位与外部点击/Esc 关闭
  useLayoutEffect(() => {
    if (!mobileMoreOpen) return;
    const updatePos = () => {
      const btn = mobileMoreBtnRef.current;
      if (!btn || typeof window === 'undefined') return;
      const rect = btn.getBoundingClientRect();
      const vw = window.innerWidth;
      const pad = 10;
      const width = Math.min(224, Math.max(188, vw - pad * 2));
      const left = Math.min(
        Math.max(pad, rect.right - width),
        Math.max(pad, vw - width - pad)
      );
      const top = Math.max(pad, rect.bottom + 6);
      setMobileMorePos({ top, left, width });
    };
    updatePos();
    const onScrollOrResize = () => updatePos();
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [mobileMoreOpen]);

  useEffect(() => {
    if (!mobileMoreOpen) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target;
      if (target instanceof Node) {
        if (mobileMoreRef.current?.contains(target)) return;
        if (mobileMorePortalRef.current?.contains(target)) return;
      }
      setMobileMoreOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMoreOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('touchstart', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('touchstart', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [mobileMoreOpen, mobileMorePortalRef]);

  // 使用 Portal 渲染「更多」菜单，避免被 tri-islands 的 md:overflow-hidden 裁切，并贴合视口安全边界
  useLayoutEffect(() => {
    if (!moreMenuOpen) {
      return;
    }
    const updatePosition = () => {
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
      const availHeight = Math.max(140, Math.min(440, preferAbove ? spaceAbove : spaceBelow));
      const top = preferAbove
        ? Math.max(pad, rect.top - Math.min(availHeight, 340) - 6)
        : Math.max(pad, rect.bottom + 6);
      setMoreMenuPos({ top, left, width, maxHeight: availHeight });
    };
    updatePosition();
    const onScrollOrResize = (ev: Event) => {
      if (
        ev.type === 'scroll' &&
        moreMenuPortalRef.current &&
        ev.target instanceof Node &&
        moreMenuPortalRef.current.contains(ev.target)
      ) {
        return;
      }
      updatePosition();
    };
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [moreMenuOpen]);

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
  }, [moreMenuOpen]);

  // 列表变化时清理已不在列表中的失效 ID
  useEffect(() => {
    setSelectedMailIds((prev) => {
      if (prev.size === 0) return prev;
      const next = pruneSelectedMailIds(prev, orderedMailIds);
      if (next.size === prev.size) return prev;
      return next;
    });
  }, [orderedMailIds]);

  const selectionSummary = React.useMemo(
    () => summarizeMailSelection(selectedMailIds, messages),
    [selectedMailIds, messages]
  );

  const hasUnreadInList = React.useMemo(
    () =>
      messages.some((m) => m.direction !== 'outbound' && !m.is_read),
    [messages]
  );

  const hasStarredInList = React.useMemo(
    () => messages.some((m) => Boolean(m.is_starred)),
    [messages]
  );

  const hasAttachmentInList = React.useMemo(
    () => messages.some((m) => Boolean(m.has_attachments)),
    [messages]
  );

  const handleToggleSelectAll = () => {
    setSelectedMailIds((prev) => toggleSelectAllMailIds(prev, orderedMailIds));
  };

  const handleToggleMailCheck = (id: number, shiftKey: boolean) => {
    setSelectedMailIds((prev) =>
      shiftKey
        ? selectMailIdRange(prev, orderedMailIds, selectionAnchorId, id)
        : toggleMailSelectionId(prev, id)
    );
    setSelectionAnchorId(id);
  };

  const runBatchAction = async (
    action: 'mark_read' | 'mark_unread' | 'star' | 'unstar' | 'delete',
    ids: number[]
  ) => {
    if (!onBatchAction || batchBusy || ids.length === 0) return;
    setBatchBusy(true);
    try {
      const result = await onBatchAction(action, ids);
      if (result !== false && action === 'delete') {
        exitSelectionMode();
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const runBatchTask = async (task: () => Promise<void>) => {
    if (batchBusy) return;
    setBatchBusy(true);
    try {
      await task();
    } finally {
      setBatchBusy(false);
    }
  };

  const handleSelectForBatch = (msg: MessageSummary) => {
    setSelectionMode(true);
    setSelectedMailIds((prev) => {
      if (prev.has(msg.id)) return prev;
      const next = new Set(prev);
      next.add(msg.id);
      return next;
    });
    setSelectionAnchorId(msg.id);
  };

  // 键盘快捷键：Esc 退出多选；⌘/Ctrl + A 全选/取消全选
  useEffect(() => {
    if (isContactListMode || !selectionMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableContextMenuTarget(e.target)) return;
      if (
        typeof document !== 'undefined' &&
        Boolean(document.querySelector('[data-mh-modal-open="1"]'))
      ) {
        return;
      }
      if (e.key === 'Escape') {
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
        e.preventDefault();
        e.stopPropagation();
        setSelectedMailIds((prev) =>
          toggleSelectAllMailIds(prev, orderedMailIds)
        );
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isContactListMode, selectionMode, orderedMailIds, moreMenuOpen]);

  const groupedMessages = React.useMemo(
    () => groupItemsByTimeBucket(messages, (m) => m.received_at),
    [messages]
  );
  const mailSwapIndexById = React.useMemo(() => {
    const map = new Map<number, number>();
    let i = 0;
    for (const group of groupedMessages) {
      for (const m of group.items) map.set(m.id, i++);
    }
    return map;
  }, [groupedMessages]);

  const folderById = React.useMemo(() => {
    const m = new Map<number, TGCustomFolder>();
    for (const f of customFolders) m.set(f.id, f);
    return m;
  }, [customFolders]);

  const handleOpenMsgContextMenu = (
    e: React.MouseEvent,
    msg: MessageSummary
  ) => {
    if (isEditableContextMenuTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    setContactCtxMenu(null);
    setMsgCtxMenu({ anchorX: e.clientX, anchorY: e.clientY, msg });
  };

  const handleOpenContactContextMenu = (
    e: React.MouseEvent,
    thread: SenderThread
  ) => {
    if (isEditableContextMenuTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    setMsgCtxMenu(null);
    setContactCtxMenu({ anchorX: e.clientX, anchorY: e.clientY, thread });
  };
  useEffect(() => {
    if (!canLoadMore || loading || loadingMore || loadMoreFailed) return;
    const rootEl = scrollRef.current;
    const sentinelEl = loadMoreSentinelRef.current;
    if (!rootEl || !sentinelEl || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (rootEl.clientHeight <= 0) return;
        onLoadMoreRef.current(false);
      },
      {
        root: rootEl,
        rootMargin: '0px 0px 200px 0px',
        threshold: 0,
      }
    );
    observer.observe(sentinelEl);
    return () => observer.disconnect();
  }, [canLoadMore, loading, loadingMore, loadMoreFailed, messages.length]);

  const handleListScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollTop > 0) {
      scopeRevealHandleRef.current?.cancel();
    }
    markQuietPaneScrolling(el);
    if (isContactListMode) {
      if (
        contactsHasMore &&
        !contactsLoading &&
        !contactsLoadingMore &&
        el.scrollHeight - el.scrollTop - el.clientHeight <= 200
      ) {
        onLoadMoreContacts?.();
      }
      return;
    }
    if (
      shouldAutoLoadNextOnScroll({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        thresholdPx: 200,
        hasMore: canLoadMore,
        loading,
        loadingMore,
        failed: loadMoreFailed,
      })
    ) {
      onLoadMoreRef.current(false);
    }
  };

  const activeAccountErr = React.useMemo(
    () =>
      activeAccount &&
      activeAccount.status === 'error' &&
      activeAccount.last_error
        ? parseAccountConnectionError(activeAccount.last_error)
        : null,
    [activeAccount]
  );

  const globalErrorAccounts = React.useMemo(
    () =>
      selectedAccountId === 0
        ? accounts.filter((a) => a.status === 'error' && Boolean(a.last_error))
        : [],
    [selectedAccountId, accounts]
  );

  const freshUnreadOTP = React.useMemo(() => {
    const now = Date.now();
    return messages.find((m) => {
      if (!m.otp_code || m.is_read) return false;
      const ts = new Date(m.received_at).getTime();
      if (Number.isNaN(ts)) return false;
      const ttlMs = Math.max(15 * 60 * 1000, (m.otp_ttl_sec || 0) * 1000);
      return now - ts <= ttlMs;
    });
  }, [messages]);

  const retainedActiveContact = useRetainedValue(activeContact);
  const showActiveContactBar = !isContactListMode && Boolean(activeContact);
  const showFeedbackShortcutBar = Boolean(
    selectedFilter === 'feedback' && onSelectFilter
  );
  const retainedFreshOTP = useRetainedValue(freshUnreadOTP ?? null);
  const showFreshUnreadOTP = Boolean(freshUnreadOTP);

  const handleCopyOTP = async (
    e: React.MouseEvent<HTMLElement>,
    msg: MessageSummary
  ) => {
    e.stopPropagation();
    if (!msg.otp_code) return;
    const btnEl = e.currentTarget;
    triggerMicroFeedback(btnEl, 'check');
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

  const isTriIslands = layoutStyle === 'tri-islands';

  // 顶栏当前范围一键已读动态提示文案（覆盖全视图 / 单邮箱 / 分类文件夹 / 单联系人 / 筛选与搜索态）
  const markAllReadTitle = (() => {
    if (markingAllRead) {
      return tr('正在标为已读...', 'Marking as read...');
    }
    if (!isContactListMode && activeContact) {
      const name =
        activeContact.senderName ||
        activeContact.senderAddress ||
        activeContact.senderKey;
      return tr(
        `将「${name}」的全部邮件标为已读`,
        `Mark all emails from "${name}" as read`
      );
    }
    if (activeFolder) {
      return tr(
        `将「${activeFolder.name}」文件夹内全部邮件标为已读`,
        `Mark all emails in folder "${activeFolder.name}" as read`
      );
    }
    if (searchQuery.trim() !== '') {
      return tr('将搜索结果全部标为已读', 'Mark all search results as read');
    }
    if (selectedFilter === 'unread') {
      return tr('将当前未读全部标为已读', 'Mark all unread as read');
    }
    if (selectedFilter === 'otp') {
      return tr('将验证码邮件全部标为已读', 'Mark all OTP emails as read');
    }
    if (selectedFilter === 'starred') {
      return tr('将星标邮件全部标为已读', 'Mark all starred emails as read');
    }
    if (selectedFilter === 'spam') {
      return tr('将垃圾邮件全部标为已读', 'Mark all spam as read');
    }
    if (selectedFilter === 'feedback') {
      return tr('将官方反馈全部标为已读', 'Mark all feedback as read');
    }
    if (activeAccount) {
      return tr(
        '将此邮箱全部未读标为已读',
        'Mark all unread in this mailbox as read'
      );
    }
    return tr('将全部收件箱标为已读', 'Mark all inboxes as read');
  })();

  const showSearchField = searchExpanded || searchQuery.trim() !== '';
  const canSwitchListView =
    Boolean(onChangeListViewMode) &&
    selectedFilter !== 'feedback' &&
    selectedFilter !== 'spam' &&
    selectedFilter !== 'sent';

  return (
    <section
      style={{ '--mh-list-w': `${listWidth}px` } as React.CSSProperties}
      className={`classic-list-island @container w-full md:w-[var(--mh-list-w)] shrink-0 flex flex-col h-full safe-area-top ${
        isTriIslands
          ? 'bg-white dark:bg-tg-canvas border-r border-black/[0.08] dark:border-white/[0.09] md:border md:border-[#dce1e9] md:dark:border-white/[0.10] md:rounded-2xl md:shadow-2xs md:dark:shadow-[0_2px_14px_rgba(0,0,0,0.42)] md:overflow-hidden'
          : 'bg-[#F7F6F3] dark:bg-[#19191C] border-r border-black/[0.055] dark:border-white/[0.06]'
      }`}
    >
      {/* 顶部栏：桌面端直嵌极简搜索槽（h-14 与左栏齐平，零重复筛选栏）；移动端保留汉堡菜单与动作图标 */}
      <div
        className={`classic-list-topbar h-14 px-3 flex items-center justify-between gap-2 shrink-0 desktop-drag-region ${
          isTriIslands
            ? 'border-b border-[#eef1f6] dark:border-white/[0.08]'
            : ''
        }`}
      >
        {/* Web 端手机窄屏左侧菜单 + 标题（完整展示标题与动态计数，支持单账号/文件夹快捷退出） */}
        <div className="flex md:hidden items-center gap-1.5 min-w-0 flex-1">
          <button
            onClick={onOpenMobileMenu}
            title={
              updateHint
                ? `${tr('打开邮箱导航', 'Open mailbox menu')} · ${updateHint}`
                : tr('打开邮箱导航', 'Open mailbox menu')
            }
            aria-label={
              updateHint
                ? `${tr('打开邮箱导航', 'Open mailbox menu')} · ${updateHint}`
                : tr('打开邮箱导航', 'Open mailbox menu')
            }
            className="relative p-1.5 -ml-1 rounded-lg text-[#57554F] dark:text-[#A4A39D] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer shrink-0"
          >
            <Menu className="w-[18px] h-[18px]" />
            {updateState.hasUpdate && (
              <span
                aria-hidden="true"
                data-update-dot="1"
                className="pointer-events-none absolute top-1 right-1 w-[7px] h-[7px] rounded-full bg-[#DC6850] ring-[1.5px] ring-[#F7F6F3] dark:ring-[#19191C]"
              />
            )}
          </button>

          <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[#1C1B19] dark:text-[#F2F1ED] truncate">
            {title}
          </h2>
          <span className="text-xs font-medium text-[#8A8780] dark:text-[#7E7C76] shrink-0 tabular-nums">
            {isContactListMode ? contactsTotal : total}
          </span>
          {activeFolder && onClearActiveFolder && (
            <button
              type="button"
              onClick={onClearActiveFolder}
              title={tr('退出当前分类文件夹', 'Exit folder filter')}
              aria-label={tr('退出当前分类文件夹', 'Exit folder filter')}
              className="inline-flex items-center justify-center w-5 h-5 rounded-full text-[#6A6862] hover:text-[#1C1B19] bg-black/[0.05] hover:bg-black/[0.09] dark:text-[#A4A39D] dark:hover:text-white dark:bg-white/[0.08] dark:hover:bg-white/[0.14] transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          )}
          {!activeFolder && activeAccount && onSelectFilter && (
            <button
              type="button"
              onClick={() =>
                onSelectFilter(
                  selectedFilter === 'feedback' ? 'all' : selectedFilter,
                  0,
                  'clear_account'
                )
              }
              title={tr(
                '取消单账号限定，查看全部邮箱',
                'Clear account scope and view all mailboxes'
              )}
              aria-label={tr(
                '取消单账号限定，查看全部邮箱',
                'Clear account scope and view all mailboxes'
              )}
              className="inline-flex items-center justify-center w-5 h-5 rounded-full text-[#6A6862] hover:text-[#1C1B19] bg-black/[0.05] hover:bg-black/[0.09] dark:text-[#A4A39D] dark:hover:text-white dark:bg-white/[0.08] dark:hover:bg-white/[0.14] transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* 桌面端统一顶栏：作用域标题 + 紧凑搜索胶囊 + 邮件/联系人磨砂胶囊切换 + 轻操作 */}
        <div className="hidden md:flex items-center justify-between gap-2 flex-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {activeFolder ? (
              <button
                type="button"
                onClick={() => onEditFolder?.(activeFolder)}
                title={tr('点击编辑文件夹分类规则', 'Edit folder rules')}
                className="group inline-flex items-center gap-1.5 min-w-0 px-1 py-0.5 -ml-1 rounded-md hover:bg-black/[0.045] dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
              >
                {renderTGFolderIcon(
                  activeFolder.icon,
                  `w-3.5 h-3.5 shrink-0 ${getFolderColorStyles(activeFolder.color).idleIcon}`
                )}
                <h2 className="text-[13.5px] font-semibold tracking-[-0.015em] text-[#1C1B19] dark:text-[#F2F1ED] truncate">
                  {activeFolder.name}
                </h2>
                <SlidersHorizontal className="w-3 h-3 text-[#96938C] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
              </button>
            ) : activeAccount && onEditAccount ? (
              <button
                type="button"
                onClick={() => onEditAccount(activeAccount)}
                title={tr(
                  `点击查看 ${activeAccount.email} 邮箱详情与配置`,
                  `Click to view details & settings for ${activeAccount.email}`
                )}
                className="group inline-flex items-center gap-1.5 min-w-0 px-1 py-0.5 -ml-1 rounded-md hover:bg-black/[0.045] dark:hover:bg-white/[0.07] transition-colors cursor-pointer"
              >
                <h2
                  data-privacy="identity"
                  className="text-[13.5px] font-semibold tracking-[-0.015em] text-[#1C1B19] dark:text-[#F2F1ED] truncate"
                >
                  {title}
                </h2>
                <SlidersHorizontal className="w-3 h-3 text-[#96938C] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
              </button>
            ) : (
              <h2 className="text-[13.5px] font-semibold tracking-[-0.015em] text-[#1C1B19] dark:text-[#F2F1ED] truncate">
                {title}
              </h2>
            )}
            <span className="text-[11px] text-[#8E8B84] dark:text-[#7E7C76] shrink-0 tabular-nums">
              {isContactListMode ? contactsTotal : total}
            </span>
            {activeFolder && onClearActiveFolder && (
              <button
                type="button"
                onClick={onClearActiveFolder}
                title={tr('退出当前分类文件夹', 'Exit folder filter')}
                className="inline-flex items-center justify-center w-5 h-5 rounded-full text-[#6A6862] hover:text-[#1C1B19] bg-black/[0.045] hover:bg-black/[0.08] dark:text-[#A4A39D] dark:hover:text-white dark:bg-white/[0.07] dark:hover:bg-white/[0.12] transition-colors cursor-pointer shrink-0"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            )}
            {!activeFolder && activeAccount && onSelectFilter && (
              <button
                type="button"
                onClick={() =>
                  onSelectFilter(
                    selectedFilter === 'feedback' ? 'all' : selectedFilter,
                    0,
                    'clear_account'
                  )
                }
                title={tr(
                  '取消单账号限定，查看全部邮箱',
                  'Clear account scope and view all mailboxes'
                )}
                className="inline-flex items-center gap-0.5 px-1.5 h-5 rounded-full text-[10.5px] font-medium text-[#6A6862] hover:text-[#1C1B19] bg-black/[0.045] hover:bg-black/[0.08] dark:text-[#A4A39D] dark:hover:text-white dark:bg-white/[0.07] dark:hover:bg-white/[0.12] transition-colors cursor-pointer shrink-0"
              >
                <span>{tr('全部', 'All')}</span>
                <X className="w-2.5 h-2.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {/* 桌面端搜索开关按钮（点击平滑展开下方全宽智能搜索栏，支持 / 快捷键） */}
            <button
              type="button"
              data-classic-search-toggle="1"
              aria-expanded={showSearchField}
              onClick={() => {
                if (showSearchField && !searchQuery.trim()) {
                  setSearchExpanded(false);
                  setSearchFocused(false);
                } else {
                  setSearchExpanded(true);
                  window.requestAnimationFrame(() => {
                    searchInputRef.current?.focus();
                    searchInputRef.current?.select();
                  });
                }
              }}
              title={tr('搜索邮件 (/ · 支持算子与译文)', 'Search mail (/ · operators & translations)')}
              aria-label={tr('搜索邮件', 'Search mail')}
              className={`inline-flex items-center justify-center w-7 h-7 rounded-full border transition-colors cursor-pointer shrink-0 ${
                showSearchField
                  ? 'bg-tg-accent/12 border-tg-accent/35 text-tg-accent-ink dark:bg-tg-accent/22 dark:border-tg-accent/45 dark:text-tg-accent-soft'
                  : 'bg-white/78 hover:bg-white border-black/[0.08] text-[#6A6862] hover:text-[#1C1B19] dark:bg-white/[0.08] dark:hover:bg-white/[0.13] dark:border-white/[0.1] dark:text-[#A4A39D] dark:hover:text-white'
              }`}
            >
              <Search className="w-3.5 h-3.5" />
            </button>

            {canSwitchListView && (
              <button
                type="button"
                role="switch"
                aria-checked={listViewMode === 'contacts'}
                data-mode={listViewMode === 'contacts' ? 'contacts' : 'mail'}
                aria-label={
                  listViewMode === 'contacts'
                    ? tr('当前为联系人，点击切换到邮件', 'Contacts view · click to switch to Mail')
                    : tr('当前为邮件，点击切换到联系人', 'Mail view · click to switch to Contacts')
                }
                title={
                  listViewMode === 'contacts'
                    ? tr('当前联系人视图 · 点击切回邮件列表', 'Contacts view · click to switch to mail list')
                    : tr('当前邮件视图 · 点击切换到联系人', 'Mail view · click to switch to contacts')
                }
                onClick={() =>
                  onChangeListViewMode?.(
                    listViewMode === 'contacts' ? 'messages' : 'contacts'
                  )
                }
                className="classic-view-capsule relative h-6.5 rounded-full overflow-hidden cursor-pointer shrink-0 select-none"
              >
                <span aria-hidden="true" className="classic-view-capsule-bg is-mail pointer-events-none absolute inset-0" />
                <span aria-hidden="true" className="classic-view-capsule-bg is-contacts pointer-events-none absolute inset-0" />
                <span
                  aria-hidden="true"
                  className="classic-view-capsule-glyph is-mail pointer-events-none absolute inset-0 flex items-center justify-center"
                >
                  <span className="classic-envelope">
                    <span className="classic-envelope-seal" />
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className="classic-view-capsule-glyph is-contacts pointer-events-none absolute inset-0 flex items-center justify-center"
                >
                  <span className="classic-contact-card">
                    <span className="classic-contact-people"><i /><i /></span>
                    <span className="classic-contact-lines"><i /><i /></span>
                  </span>
                </span>
              </button>
            )}

            {onMarkAllRead && (
              <button
                type="button"
                onClick={onMarkAllRead}
                disabled={markingAllRead}
                title={markAllReadTitle}
                aria-label={markAllReadTitle}
                className="p-1.5 rounded-full text-[#73716A] hover:text-[#1C1B19] hover:bg-black/[0.05] disabled:opacity-35 disabled:pointer-events-none dark:text-[#8E8C86] dark:hover:text-white dark:hover:bg-white/[0.075] transition-colors cursor-pointer"
              >
                <CheckCheck className={`w-3.5 h-3.5 ${markingAllRead ? 'animate-pulse' : ''}`} />
              </button>
            )}
            <button
              onClick={() => {
                if (activeAccount && onSyncAccount) onSyncAccount(activeAccount.id);
                else onSyncAll();
              }}
              title={
                activeAccount && onSyncAccount
                  ? tr('立即同步此邮箱', 'Sync this mailbox now')
                  : tr('立即同步全部邮箱', 'Sync all mailboxes now')
              }
              className="p-1.5 rounded-full text-[#73716A] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#8E8C86] dark:hover:text-white dark:hover:bg-white/[0.075] transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  syncingAll ||
                  (activeAccount &&
                    (syncingSingleAccount || activeAccount.status === 'syncing'))
                    ? 'animate-spin text-[#1C1B19] dark:text-[#F2F1ED]'
                    : ''
                }`}
              />
            </button>
          </div>
        </div>

        {/* Web 端手机窄屏顶部高频动作组：精简为写信 / 一键已读 / 刷新 / 更多（⋯），彻底消除顶栏拥挤与标题截断 */}
        <div className="flex md:hidden items-center gap-0.5 shrink-0">
          {!IS_LITE_EDITION && onOpenCompose && (
            <button
              type="button"
              onClick={onOpenCompose}
              title={tr('撰写新邮件 (C)', 'Compose new email (C)')}
              aria-label={tr('写信', 'Compose')}
              className="inline-flex items-center justify-center w-8 h-8 rounded-full text-[#484641] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#D4D2CC] dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <SquarePen className="w-[17px] h-[17px]" />
            </button>
          )}

          {onMarkAllRead && (
            <button
              type="button"
              onClick={onMarkAllRead}
              disabled={markingAllRead}
              title={markAllReadTitle}
              aria-label={markAllReadTitle}
              className="inline-flex items-center justify-center w-8 h-8 rounded-full text-[#57554F] hover:text-[#1C1B19] hover:bg-black/[0.05] disabled:opacity-35 disabled:pointer-events-none dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
            >
              <CheckCheck className={`w-[17px] h-[17px] ${markingAllRead ? 'animate-pulse' : ''}`} />
            </button>
          )}

          <button
            type="button"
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
            aria-label={
              activeAccount && onSyncAccount
                ? tr('立即同步此邮箱', 'Sync this mailbox now')
                : tr('立即同步全部邮箱', 'Sync all mailboxes now')
            }
            className="inline-flex items-center justify-center w-8 h-8 rounded-full text-[#57554F] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <RefreshCw
              className={`w-[17px] h-[17px] ${
                syncingAll ||
                (activeAccount &&
                  (syncingSingleAccount || activeAccount.status === 'syncing'))
                  ? 'animate-spin text-[#1C1B19] dark:text-[#F2F1ED]'
                  : ''
              }`}
            />
          </button>

          <div ref={mobileMoreRef} className="relative">
            <button
              ref={mobileMoreBtnRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={mobileMoreOpen}
              onClick={() => setMobileMoreOpen((prev) => !prev)}
              title={tr('更多操作', 'More actions')}
              aria-label={tr('更多操作', 'More actions')}
              className={`relative inline-flex items-center justify-center w-8 h-8 rounded-full transition-colors cursor-pointer ${
                mobileMoreOpen || selectionMode
                  ? 'text-[#1C1B19] bg-black/[0.07] dark:text-white dark:bg-white/[0.12]'
                  : 'text-[#57554F] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.08]'
              }`}
            >
              <MoreHorizontal className="w-[18px] h-[18px]" />
              {(counts?.feedback_unread || 0) > 0 && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[#DC6850]"
                />
              )}
            </button>

            {mobileMorePopover.mounted &&
              activeMobileMorePos &&
              typeof document !== 'undefined' &&
              createPortal(
                <div
                  ref={mobileMorePortalRef}
                  role="menu"
                  style={{
                    top: `${activeMobileMorePos.top}px`,
                    left: `${activeMobileMorePos.left}px`,
                    width: `${activeMobileMorePos.width}px`,
                    pointerEvents: mobileMoreOpen ? 'auto' : 'none',
                  }}
                  className="fixed z-[80] rounded-[13px] bg-white/95 dark:bg-[#242429]/95 backdrop-blur-md border border-black/[0.09] dark:border-white/[0.12] shadow-[0_12px_32px_rgba(24,24,27,0.16)] dark:shadow-[0_14px_36px_rgba(0,0,0,0.52)] p-1.5 space-y-0.5 desktop-no-drag"
                >
                  {!isContactListMode && onBatchAction && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMobileMoreOpen(false);
                        if (selectionMode) exitSelectionMode();
                        else enterSelectionMode();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[9px] text-left text-[13px] font-medium text-[#1C1B19] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                    >
                      {selectionMode ? (
                        <ListChecks className="w-4 h-4 shrink-0 text-tg-accent dark:text-tg-accent-soft" />
                      ) : (
                        <CheckSquare className="w-4 h-4 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                      )}
                      <span className="truncate">
                        {selectionMode
                          ? tr('退出多选', 'Exit multi-select')
                          : tr('多选批量操作', 'Multi-select emails')}
                      </span>
                    </button>
                  )}

                  {!IS_LITE_EDITION && onSwitchTelegram && (
                    <a
                      href="/tg"
                      role="menuitem"
                      onClick={(e) => {
                        setMobileMoreOpen(false);
                        onSwitchTelegram(e);
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[9px] text-left text-[13px] font-medium text-[#1C1B19] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
                    >
                      <Send className="w-4 h-4 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                      <span className="truncate">
                        {tr('TeleMail 对话视图', 'TeleMail Chat View')}
                      </span>
                    </a>
                  )}

                  {!IS_LITE_EDITION && onClickFeedback && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMobileMoreOpen(false);
                        onClickFeedback();
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[9px] text-left text-[13px] font-medium text-[#1C1B19] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <MessageCircleMore className="w-4 h-4 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                        <span className="truncate">
                          {tr('官方反馈 Bot', 'Feedback Bot')}
                        </span>
                      </span>
                      {(counts?.feedback_unread || 0) > 0 && (
                        <span className="shrink-0 min-w-[18px] h-[18px] px-1.5 rounded-full bg-[#DC6850] text-white text-[10px] font-semibold flex items-center justify-center tabular-nums">
                          {(counts?.feedback_unread || 0) > 99
                            ? '99+'
                            : counts?.feedback_unread}
                        </span>
                      )}
                    </button>
                  )}

                  {onOpenShareLinks && accounts.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMobileMoreOpen(false);
                        onOpenShareLinks();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[9px] text-left text-[13px] font-medium text-[#1C1B19] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                    >
                      <Link2 className="w-4 h-4 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                      <span className="truncate">
                        {tr('免密只读临时分享', 'Read-only Share Links')}
                      </span>
                    </button>
                  )}

                  <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />

                  <button
                    type="button"
                    role="menuitem"
                    title={themeTooltip}
                    onClick={(e) => {
                      triggerMicroFeedback(e.currentTarget, 'theme');
                      onToggleTheme();
                      setMobileMoreOpen(false);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[9px] text-left text-[13px] font-medium text-[#1C1B19] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      {resolvedTheme === 'dark' ? (
                        <Sun className="w-4 h-4 shrink-0 text-amber-400" />
                      ) : (
                        <Moon className="w-4 h-4 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                      )}
                      <span className="truncate">
                        {resolvedTheme === 'dark'
                          ? tr('切换日间模式', 'Light Mode')
                          : tr('切换夜间模式', 'Dark Mode')}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      toggleLang();
                      setMobileMoreOpen(false);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[9px] text-left text-[13px] font-medium text-[#1C1B19] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      <Languages className="w-4 h-4 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                      <span className="truncate">
                        {isEn ? '切换为简体中文' : 'Switch to English'}
                      </span>
                    </span>
                    <span className="shrink-0 text-[11px] font-semibold text-[#8A8780] dark:text-[#7E7C76]">
                      {isEn ? '中文' : 'EN'}
                    </span>
                  </button>
                </div>,
                document.body
              )}
          </div>
        </div>
      </div>

      {/* 作用域主标题行 + 桌面端按需展开全宽智能搜索栏 + 手机端融合搜索条 + 搜索状态/报错条 */}
      <div className="classic-list-filterbar px-3 pt-0.5 pb-1.5 md:pb-1 space-y-2 shrink-0">
        {/* 桌面端全宽智能搜索栏（点击搜索图标或按 / 展开，彻底告别窄胶囊截断，并承载自动补全/历史/快捷筛选浮层） */}
        {showSearchField && (
          <div className="hidden md:block relative z-30">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-[#8A8780] dark:text-[#7E7C76] absolute left-3 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={localSearchInput}
                data-privacy="content"
                onFocus={() => setSearchFocused(true)}
                onBlur={() => {
                  setSearchFocused(false);
                  if (!localSearchInput.trim()) setSearchExpanded(false);
                }}
                onCompositionStart={() => {
                  isSearchComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  isSearchComposingRef.current = false;
                  const next = e.currentTarget.value;
                  setLocalSearchInput(next);
                  onSearchChange(next);
                }}
                onChange={(e) => {
                  const next = e.target.value;
                  setLocalSearchInput(next);
                  if (!isSearchComposingRef.current) {
                    onSearchChange(next);
                  }
                }}
                onKeyDown={handleSearchInputKeyDown}
                placeholder={
                  isContactListMode
                    ? tr(
                        '搜索联系人、备注名、邮箱或正文...',
                        'Search contacts, aliases, or content...'
                      )
                    : tr(
                        '搜索主题、正文、译文、附件或 from: / has:...',
                        'Search subject, body, attachments, or from: / has:...'
                      )
                }
                aria-label={tr('搜索邮件', 'Search mail')}
                className={`classic-list-search-input w-full min-w-0 h-8.5 pl-8.5 ${
                  localSearchInput.trim() && onToggleSaveCurrentSearch
                    ? 'pr-15'
                    : 'pr-9'
                } text-[12.5px] bg-white/95 dark:bg-[#1A1A1E] text-[#1C1B19] dark:text-[#F2F1ED] placeholder:text-[#96938C] dark:placeholder:text-[#6E6C67] border border-black/[0.11] dark:border-white/[0.12] focus:border-tg-accent/65 dark:focus:border-tg-accent-soft/65 focus:ring-2 focus:ring-tg-accent/15 rounded-[11px] outline-none shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-all`}
              />
              <div className="absolute right-1.5 flex items-center gap-0.5">
                {Boolean(localSearchInput.trim()) && onToggleSaveCurrentSearch && (
                  <button
                    type="button"
                    data-classic-save-search-btn="1"
                    aria-pressed={isCurrentSearchSaved}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void onToggleSaveCurrentSearch()}
                    title={
                      isCurrentSearchSaved
                        ? tr('取消保存此搜索', 'Remove saved search')
                        : tr('快捷保存当前搜索', 'Save current search')
                    }
                    aria-label={
                      isCurrentSearchSaved
                        ? tr('取消保存此搜索', 'Remove saved search')
                        : tr('快捷保存当前搜索', 'Save current search')
                    }
                    className={`p-1 rounded-lg transition-colors cursor-pointer ${
                      isCurrentSearchSaved
                        ? 'text-amber-500 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-300'
                        : 'text-[#8A8780] hover:text-[#1C1B19] dark:text-[#7E7C76] dark:hover:text-white'
                    }`}
                  >
                    <Bookmark
                      className={`w-3.5 h-3.5 ${
                        isCurrentSearchSaved ? 'fill-current' : ''
                      }`}
                    />
                  </button>
                )}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (localSearchInput) {
                      updateSearchValue('', true);
                      searchInputRef.current?.focus();
                    } else {
                      setSearchFocused(false);
                      setSearchExpanded(false);
                    }
                  }}
                  title={
                    localSearchInput
                      ? tr('清空搜索', 'Clear search')
                      : tr('收起搜索', 'Collapse search')
                  }
                  aria-label={
                    localSearchInput
                      ? tr('清空搜索', 'Clear search')
                      : tr('收起搜索', 'Collapse search')
                  }
                  className="p-1 rounded-lg text-[#8A8780] hover:text-[#1C1B19] hover:bg-black/[0.05] dark:text-[#7E7C76] dark:hover:text-white dark:hover:bg-white/[0.08] cursor-pointer transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <SearchAssistPopover
              open={searchFocused}
              query={localSearchInput}
              suggestions={searchSuggestions}
              activeSuggestionIndex={activeSuggestionIdx}
              recentSearches={recentSearches}
              savedSearches={savedSearches}
              onApplySuggestion={handleApplySuggestion}
              onToggleQuickChip={handleToggleQuickChip}
              onSelectHistory={(q) => {
                commitSearchAndRecordHistory(q);
                setSearchFocused(false);
              }}
              onRemoveHistory={(q) => setRecentSearches(removeRecentSearch(q))}
              onClearHistory={() => setRecentSearches(clearRecentSearches())}
              onSelectSavedSearch={
                onSelectSavedSearch
                  ? (item) => {
                      onSelectSavedSearch(item);
                      setSearchFocused(false);
                    }
                  : undefined
              }
            />
          </div>
        )}

        {/* Web 端手机窄屏融合功能条：搜索框 + 联系人排序芯片 + 火漆信封⇄联系人切换胶囊 同行紧凑对齐 */}
        <div className="flex md:hidden items-center gap-2 relative z-30">
          <div className="relative flex-1 min-w-0 flex items-center">
            <Search className="w-3.5 h-3.5 text-[#8A8780] dark:text-[#7E7C76] absolute left-3 pointer-events-none" />
            <input
              ref={mobileSearchInputRef}
              type="text"
              value={localSearchInput}
              data-privacy="content"
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              onCompositionStart={() => {
                isSearchComposingRef.current = true;
              }}
              onCompositionEnd={(e) => {
                isSearchComposingRef.current = false;
                const next = e.currentTarget.value;
                setLocalSearchInput(next);
                onSearchChange(next);
              }}
              onChange={(e) => {
                const next = e.target.value;
                setLocalSearchInput(next);
                if (!isSearchComposingRef.current) {
                  onSearchChange(next);
                }
              }}
              onKeyDown={handleSearchInputKeyDown}
              placeholder={
                isContactListMode
                  ? tr('搜索联系人、备注名、邮箱...', 'Search contacts...')
                  : tr('搜索主题、正文、译文、附件...', 'Search mail...')
              }
              className={`classic-list-search-input w-full h-9 pl-8.5 ${
                localSearchInput.trim() && onToggleSaveCurrentSearch
                  ? 'pr-14'
                  : 'pr-8'
              } text-[13px] bg-white dark:bg-[#131315] text-[#1C1B19] dark:text-[#F2F1ED] placeholder:text-[#96938C] dark:placeholder:text-[#6E6C67] border border-black/[0.08] dark:border-white/[0.08] focus:border-black/[0.2] dark:focus:border-white/[0.2] rounded-[11px] outline-none transition-colors`}
            />
            {localSearchInput && (
              <div className="absolute right-2 flex items-center gap-1">
                {Boolean(localSearchInput.trim()) && onToggleSaveCurrentSearch && (
                  <button
                    type="button"
                    aria-pressed={isCurrentSearchSaved}
                    onClick={() => void onToggleSaveCurrentSearch()}
                    title={
                      isCurrentSearchSaved
                        ? tr('取消保存此搜索', 'Remove saved search')
                        : tr('快捷保存当前搜索', 'Save current search')
                    }
                    aria-label={
                      isCurrentSearchSaved
                        ? tr('取消保存此搜索', 'Remove saved search')
                        : tr('快捷保存当前搜索', 'Save current search')
                    }
                    className={`p-0.5 rounded-full transition-colors cursor-pointer ${
                      isCurrentSearchSaved
                        ? 'text-amber-500 hover:text-amber-600 dark:text-amber-400'
                        : 'text-[#8A8780] hover:text-[#1C1B19] dark:text-[#7E7C76] dark:hover:text-white'
                    }`}
                  >
                    <Bookmark
                      className={`w-3.5 h-3.5 ${
                        isCurrentSearchSaved ? 'fill-current' : ''
                      }`}
                    />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => updateSearchValue('', true)}
                  title={tr('清空搜索', 'Clear search')}
                  aria-label={tr('清空搜索', 'Clear search')}
                  className="p-0.5 text-[#8A8780] hover:text-[#1C1B19] dark:text-[#7E7C76] dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {isContactListMode && onChangeContactSortMode && (
            <button
              type="button"
              onClick={() => {
                const order: Array<'time' | 'unread_first' | 'volume'> = [
                  'time',
                  'unread_first',
                  'volume',
                ];
                const next =
                  order[(order.indexOf(contactSortMode) + 1) % order.length];
                onChangeContactSortMode(next);
              }}
              title={tr('点击切换联系人排序方式', 'Click to cycle contact sort order')}
              className="shrink-0 h-8 px-2.5 rounded-full text-[11px] font-medium bg-tg-accent/10 hover:bg-tg-accent/18 text-tg-accent-ink dark:bg-tg-accent/20 dark:hover:bg-tg-accent/24 dark:text-tg-accent-soft transition-colors cursor-pointer"
            >
              {contactSortMode === 'unread_first'
                ? tr('未读优先', 'Unread')
                : contactSortMode === 'volume'
                ? tr('往来最多', 'Volume')
                : tr('最近往来', 'Recent')}
            </button>
          )}

          {canSwitchListView && (
            <button
              type="button"
              role="switch"
              aria-checked={listViewMode === 'contacts'}
              data-mode={listViewMode === 'contacts' ? 'contacts' : 'mail'}
              aria-label={
                listViewMode === 'contacts'
                  ? tr('当前为联系人，点击切换到邮件', 'Contacts view · click to switch to Mail')
                  : tr('当前为邮件，点击切换到联系人', 'Mail view · click to switch to Contacts')
              }
              title={
                listViewMode === 'contacts'
                  ? tr('当前联系人视图 · 点击切回邮件列表', 'Contacts view · click to switch to mail list')
                  : tr('当前邮件视图 · 点击切换到联系人', 'Mail view · click to switch to contacts')
              }
              onClick={() =>
                onChangeListViewMode?.(
                  listViewMode === 'contacts' ? 'messages' : 'contacts'
                )
              }
              className="classic-view-capsule relative h-8 rounded-full overflow-hidden cursor-pointer shrink-0 select-none"
            >
              <span aria-hidden="true" className="classic-view-capsule-bg is-mail pointer-events-none absolute inset-0" />
              <span aria-hidden="true" className="classic-view-capsule-bg is-contacts pointer-events-none absolute inset-0" />
              <span
                aria-hidden="true"
                className="classic-view-capsule-glyph is-mail pointer-events-none absolute inset-0 flex items-center justify-center"
              >
                <span className="classic-envelope">
                  <span className="classic-envelope-seal" />
                </span>
              </span>
              <span
                aria-hidden="true"
                className="classic-view-capsule-glyph is-contacts pointer-events-none absolute inset-0 flex items-center justify-center"
              >
                <span className="classic-contact-card">
                  <span className="classic-contact-people"><i /><i /></span>
                  <span className="classic-contact-lines"><i /><i /></span>
                </span>
              </span>
            </button>
          )}
        </div>

            {/* 经典邮件视图下的单联系人筛选胶囊条：提供清晰的当前过滤状态与一键退出入口 */}
            <div
              className="classic-fold-grid"
              style={{ marginTop: 0 }}
              data-open={showActiveContactBar ? 'true' : 'false'}
              aria-hidden={!showActiveContactBar || undefined}
              inert={!showActiveContactBar || undefined}
            >
              <div className="classic-fold-clip">
                {retainedActiveContact && (
                  <div className="pt-1.5">
                    <div
                      data-classic-contact-filter={
                        showActiveContactBar ? '1' : undefined
                      }
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[10px] bg-tg-accent/10 dark:bg-tg-accent/18 border border-tg-accent/20 dark:border-tg-accent/28"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <SenderAvatar
                          address={
                            retainedActiveContact.senderAddress ||
                            retainedActiveContact.senderKey
                          }
                          name={
                            retainedActiveContact.senderName ||
                            retainedActiveContact.senderAddress ||
                            retainedActiveContact.senderKey
                          }
                          sizeClass="w-5 h-5 shrink-0"
                          roundedClass="rounded-full"
                        />
                        <div className="min-w-0 flex items-baseline gap-1.5">
                          <span
                            data-privacy="identity"
                            className="text-[12px] font-semibold text-[#1C1B19] dark:text-[#F2F1ED] truncate"
                          >
                            {retainedActiveContact.senderName ||
                              retainedActiveContact.senderAddress ||
                              retainedActiveContact.senderKey}
                          </span>
                          {retainedActiveContact.senderAddress &&
                            retainedActiveContact.senderAddress.toLowerCase() !==
                              (
                                retainedActiveContact.senderName || ''
                              ).toLowerCase() && (
                              <span
                                data-privacy="identity"
                                className="text-[10.5px] text-[#73716A] dark:text-[#989690] truncate"
                              >
                                {retainedActiveContact.senderAddress}
                              </span>
                            )}
                        </div>
                      </div>
                      {onExitContactDrill && (
                        <button
                          type="button"
                          onClick={onExitContactDrill}
                          title={tr(
                            '清除联系人筛选，返回全部邮件 (Esc)',
                            'Clear contact filter (Esc)'
                          )}
                          aria-label={tr(
                            '清除联系人筛选',
                            'Clear contact filter'
                          )}
                          className="shrink-0 inline-flex items-center justify-center w-5 h-5 rounded-full text-[#6A6862] hover:text-[#1C1B19] hover:bg-black/[0.08] dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 桌面端联系人聚合视图排序切换（Web 端手机窄屏已并入搜索融合行） */}
            {isContactListMode && onChangeContactSortMode && (
              <div className="hidden md:flex items-center justify-end gap-1.5 px-0.5">
                <button
                  type="button"
                  onClick={() => {
                    const order: Array<'time' | 'unread_first' | 'volume'> = [
                      'time',
                      'unread_first',
                      'volume',
                    ];
                    const next =
                      order[(order.indexOf(contactSortMode) + 1) % order.length];
                    onChangeContactSortMode(next);
                  }}
                  title={tr('点击切换联系人排序方式', 'Click to cycle contact sort order')}
                  className="shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-tg-accent/10 hover:bg-tg-accent/18 text-tg-accent-ink dark:bg-tg-accent/20 dark:hover:bg-tg-accent/24 dark:text-tg-accent-soft transition-colors cursor-pointer"
                >
                  {contactSortMode === 'unread_first'
                    ? tr('未读优先', 'Unread')
                    : contactSortMode === 'volume'
                    ? tr('往来最多', 'Volume')
                    : tr('最近往来', 'Recent')}
                </button>
              </div>
            )}

            {/* 搜索结果状态栏：匹配数、排序切换（最新/最相关）、可删筛选芯片、跨全部邮箱快捷切换与错误提示 */}
            {searchQuery.trim() !== '' && (
              <div
                data-search-status-bar="1"
                className="space-y-1.5 pt-0.5"
              >
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <div className="flex items-center gap-1.5 min-w-0 text-[11px] text-[#73716A] dark:text-[#96948E]">
                    {loading || (isContactListMode && contactsLoading) ? (
                      <span className="inline-flex items-center gap-1">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>{tr('正在检索...', 'Searching...')}</span>
                      </span>
                    ) : (
                      <span className="tabular-nums truncate">
                        {isContactListMode
                          ? tr(
                              `找到 ${contactsTotal} 位联系人`,
                              `${contactsTotal} contacts`
                            )
                          : tr(`找到 ${total} 封邮件`, `${total} results`)}
                      </span>
                    )}
                    {activeAccount && onSelectFilter && (
                      <button
                        type="button"
                        onClick={() =>
                          onSelectFilter(
                            selectedFilter === 'feedback' ? 'all' : selectedFilter,
                            0,
                            'clear_account'
                          )
                        }
                        className="shrink-0 px-1.5 py-[1px] rounded-full text-[10.5px] font-medium bg-black/[0.045] hover:bg-black/[0.09] text-[#57554F] dark:bg-white/[0.07] dark:hover:bg-white/[0.13] dark:text-[#C8C6C0] transition-colors cursor-pointer"
                      >
                        {tr('搜全部邮箱', 'Search all')}
                      </button>
                    )}
                  </div>

                  {!isContactListMode && onChangeSearchSortMode && (
                    <div
                      role="group"
                      aria-label={tr('搜索排序', 'Search sort')}
                      className="inline-flex items-center rounded-full bg-black/[0.045] dark:bg-white/[0.07] p-0.5 shrink-0"
                    >
                      <button
                        type="button"
                        onClick={() => onChangeSearchSortMode('date')}
                        className={`px-2 py-[1px] rounded-full text-[10.5px] font-medium transition-colors cursor-pointer ${
                          searchSortMode === 'date'
                            ? 'bg-white text-[#1C1B19] shadow-2xs dark:bg-[#2E2E33] dark:text-white'
                            : 'text-[#73716A] hover:text-[#1C1B19] dark:text-[#96948E] dark:hover:text-white'
                        }`}
                      >
                        {tr('最新', 'Newest')}
                      </button>
                      <button
                        type="button"
                        onClick={() => onChangeSearchSortMode('relevance')}
                        className={`px-2 py-[1px] rounded-full text-[10.5px] font-medium transition-colors cursor-pointer ${
                          searchSortMode === 'relevance'
                            ? 'bg-white text-[#1C1B19] shadow-2xs dark:bg-[#2E2E33] dark:text-white'
                            : 'text-[#73716A] hover:text-[#1C1B19] dark:text-[#96948E] dark:hover:text-white'
                        }`}
                      >
                        {tr('最相关', 'Relevance')}
                      </button>
                    </div>
                  )}
                </div>

                {activeSearchChips.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 px-0.5">
                    {activeSearchChips.map((chip, idx) => (
                      <span
                        key={`${chip.rawToken}-${idx}`}
                        className={`inline-flex items-center gap-1 pl-2 pr-1 py-[1px] rounded-full text-[10.5px] font-medium border ${
                          chip.kind === 'exclude'
                            ? 'bg-rose-500/10 text-rose-700 border-rose-500/20 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-400/25'
                            : chip.kind === 'date'
                            ? 'bg-amber-500/10 text-amber-800 border-amber-500/20 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-400/25'
                            : 'bg-tg-accent/10 text-tg-accent-ink border-tg-accent/20 dark:bg-tg-accent/18 dark:text-tg-accent-soft dark:border-tg-accent/30'
                        }`}
                      >
                        <span
                          data-privacy={chip.kind === 'scope' ? 'identity' : 'content'}
                          className="max-w-[140px] truncate"
                        >
                          {tr(chip.labelZh, chip.labelEn)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const next = removeSearchToken(
                              localSearchInput,
                              chip.rawToken
                            );
                            updateSearchValue(next, true);
                          }}
                          aria-label={tr('移除条件', 'Remove filter')}
                          className="p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/15 cursor-pointer"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {searchError && (
                  <div
                    role="alert"
                    className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-[9px] bg-rose-50/90 dark:bg-rose-950/40 border border-rose-200/85 dark:border-rose-500/30 text-[11.5px] text-rose-700 dark:text-rose-200"
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                    <span className="min-w-0 break-words">{searchError}</span>
                  </div>
                )}
              </div>
            )}
        {/* 仅在官方反馈 Bot 视图下呈现极简快捷操作条 */}
        {onSelectFilter && (
          <div
            className="classic-fold-grid"
            style={{ marginTop: 0 }}
            data-open={showFeedbackShortcutBar ? 'true' : 'false'}
            aria-hidden={!showFeedbackShortcutBar || undefined}
            inert={!showFeedbackShortcutBar || undefined}
          >
            <div className="classic-fold-clip">
              <div className="pt-1.5 flex items-center justify-between gap-2 px-0.5">
                <span className="text-[11px] font-medium text-[#73716A] dark:text-[#96948E]">
                  {tr('官方反馈往来', 'Official Feedback')}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  {!IS_LITE_EDITION && onOpenFeedbackCompose && (
                    <button
                      type="button"
                      onClick={() => onOpenFeedbackCompose()}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white hover:bg-[#FCFBF9] border border-black/[0.09] text-[#1C1B19] dark:bg-[#242428] dark:hover:bg-[#2C2C31] dark:border-white/[0.10] dark:text-[#F2F1ED] text-[11px] font-medium transition-colors cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>{tr('新反馈', 'New')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectFilter('all', 0)}
                    title={tr('返回全部收件', 'Back to Inbox')}
                    aria-label={tr('返回全部收件', 'Back to Inbox')}
                    className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-black/[0.045] hover:bg-black/[0.08] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[#6A6862] dark:text-[#A4A39D] transition-colors cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeAccount && activeAccountErr && (
          <div className="p-2.5 rounded-[10px] bg-rose-50/90 dark:bg-rose-950/35 border border-rose-200/90 dark:border-rose-500/35 space-y-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-semibold text-rose-800 dark:text-rose-200">
                  <span>
                    {activeAccountErr.kind === 'auth'
                      ? tr('邮箱认证失败 · 暂停收信', 'Authentication Failed · Sync Paused')
                      : activeAccountErr.kind === 'proxy'
                      ? tr('代理或网络连接超时', 'Proxy / Network Timeout')
                      : tr('邮箱连接失败', 'Connection Error')}
                  </span>
                  {activeAccountErr.authFused && (
                    <span className="px-1.5 py-[0.5px] rounded bg-rose-600/12 dark:bg-rose-400/15 text-[10px] font-medium text-rose-700 dark:text-rose-300">
                      {tr('防锁号熔断中', 'Auto-retry paused')}
                    </span>
                  )}
                </div>
                <div className="text-[11px] leading-relaxed text-rose-900 dark:text-rose-100/95 whitespace-pre-wrap break-words">
                  {activeAccountErr.summary}
                </div>
                {activeAccountErr.rawDetail && (
                  <div className="px-2 py-1 rounded bg-white/80 dark:bg-black/30 border border-rose-200/70 dark:border-rose-500/20 font-mono text-[10px] text-rose-800 dark:text-rose-200/85 break-all select-text">
                    {activeAccountErr.rawDetail}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pl-5.5">
              {onEditAccount && (
                <button
                  type="button"
                  onClick={() => onEditAccount(activeAccount)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold shadow-2xs cursor-pointer transition-colors"
                >
                  {activeAccountErr.kind === 'auth' ? (
                    <KeyRound className="w-3 h-3" />
                  ) : (
                    <SlidersHorizontal className="w-3 h-3" />
                  )}
                  <span>
                    {activeAccountErr.kind === 'auth'
                      ? tr('重新认证', 'Re-authenticate')
                      : tr('修改连接配置', 'Fix Settings')}
                  </span>
                </button>
              )}

              {activeAccountErr.kind === 'proxy' && onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white hover:bg-rose-50 dark:bg-white/10 dark:hover:bg-white/15 border border-rose-200 dark:border-rose-400/30 text-rose-800 dark:text-rose-100 text-[11px] font-medium cursor-pointer transition-colors"
                >
                  <Settings className="w-3 h-3" />
                  <span>{tr('全局代理设置', 'Global Proxy')}</span>
                </button>
              )}

              {onSyncAccount && (
                <button
                  type="button"
                  onClick={() => onSyncAccount(activeAccount.id)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/85 hover:bg-white dark:bg-white/[0.08] dark:hover:bg-white/[0.15] border border-rose-200/75 dark:border-white/10 text-slate-700 dark:text-slate-200 text-[11px] font-medium cursor-pointer transition-colors"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${
                      syncingSingleAccount || activeAccount.status === 'syncing'
                        ? 'animate-spin'
                        : ''
                    }`}
                  />
                  <span>{tr('重试连接', 'Retry')}</span>
                </button>
              )}
            </div>
          </div>
        )}

        {!activeAccount && globalErrorAccounts.length > 0 && (() => {
          if (globalErrorAccounts.length === 1) {
            const firstErrAcc = globalErrorAccounts[0];
            const firstParsed = parseAccountConnectionError(firstErrAcc.last_error);
            return (
              <div
                onClick={() => {
                  if (onSelectFilter) {
                    onSelectFilter('all', firstErrAcc.id);
                  } else if (onEditAccount) {
                    onEditAccount(firstErrAcc);
                  }
                }}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] bg-rose-50/90 hover:bg-rose-100/75 dark:bg-rose-950/35 dark:hover:bg-rose-950/50 border border-rose-200/90 dark:border-rose-500/30 cursor-pointer transition-colors"
              >
                <div className="min-w-0 flex items-center gap-1.5 text-[11.5px] text-rose-800 dark:text-rose-200">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                  <span className="truncate">
                    {tr(
                      `${firstErrAcc.display_name || firstErrAcc.email} 连接失败`,
                      `${firstErrAcc.display_name || firstErrAcc.email} failed`
                    )}
                  </span>
                </div>
                {onEditAccount && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEditAccount(firstErrAcc);
                    }}
                    className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer transition-colors"
                  >
                    {firstParsed.kind === 'auth' ? (
                      <KeyRound className="w-3 h-3" />
                    ) : (
                      <SlidersHorizontal className="w-3 h-3" />
                    )}
                    <span>
                      {firstParsed.kind === 'auth'
                        ? tr('重新认证', 'Re-auth')
                        : tr('立即修复', 'Fix')}
                    </span>
                  </button>
                )}
              </div>
            );
          }

          return (
            <div className="p-2 rounded-[10px] bg-rose-50/90 dark:bg-rose-950/35 border border-rose-200/90 dark:border-rose-500/30 space-y-1.5">
              <div className="px-0.5 flex items-center justify-between gap-2 text-[11.5px] font-semibold text-rose-800 dark:text-rose-200">
                <span className="inline-flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                  <span>
                    {tr(
                      `${globalErrorAccounts.length} 个邮箱连接失败`,
                      `${globalErrorAccounts.length} Mailboxes Failed`
                    )}
                  </span>
                </span>
                <span className="text-[10.5px] font-normal text-rose-700/80 dark:text-rose-300/80">
                  {tr('点击对应项查看或修复', 'Select a mailbox to fix')}
                </span>
              </div>

              <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                {globalErrorAccounts.map((errAcc) => {
                  const errParsed = parseAccountConnectionError(errAcc.last_error);
                  return (
                    <div
                      key={errAcc.id}
                      onClick={() => {
                        if (onSelectFilter) {
                          onSelectFilter('all', errAcc.id);
                        } else if (onEditAccount) {
                          onEditAccount(errAcc);
                        }
                      }}
                      title={`${errAcc.email} · ${errParsed.summary}`}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded-[7px] bg-white/85 hover:bg-white dark:bg-black/25 dark:hover:bg-black/40 border border-rose-200/70 dark:border-rose-500/25 cursor-pointer transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-semibold text-rose-900 dark:text-rose-100 truncate">
                          {errAcc.display_name
                            ? `${errAcc.display_name} (${errAcc.email})`
                            : errAcc.email}
                        </div>
                        <div className="text-[10.5px] text-rose-700 dark:text-rose-300/90 truncate">
                          {errParsed.summary}
                        </div>
                      </div>
                      {onEditAccount && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditAccount(errAcc);
                          }}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[10.5px] font-semibold cursor-pointer transition-colors"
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
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        <div
          className="classic-fold-grid"
          style={{ marginTop: 0 }}
          data-open={showFreshUnreadOTP ? 'true' : 'false'}
          aria-hidden={!showFreshUnreadOTP || undefined}
          inert={!showFreshUnreadOTP || undefined}
        >
          <div className="classic-fold-clip">
            {retainedFreshOTP && (
              <div className="pt-1.5">
                <div
                  onMouseEnter={() =>
                    freshUnreadOTP && onPrefetchMessage?.(freshUnreadOTP)
                  }
                  onPointerDown={() =>
                    freshUnreadOTP && onPrefetchMessage?.(freshUnreadOTP)
                  }
                  onClick={() =>
                    freshUnreadOTP && onSelectMessage(freshUnreadOTP)
                  }
                  className="classic-otp-pill flex items-center justify-between gap-2 px-3 py-2 rounded-[11px] bg-[#F2EDE1] hover:bg-[#ECE6D8] dark:bg-[#23211C] dark:hover:bg-[#292620] border border-[#E4DCCB] dark:border-[#363228] transition-colors cursor-pointer"
                >
                  <div className="min-w-0 flex items-center gap-2 text-[12.5px]">
                    <span className="w-2 h-2 rounded-full bg-[#92A875] dark:bg-[#9BB37E] shrink-0" />
                    <span className="text-[#4B4944] dark:text-[#C5C2B9] truncate font-medium">
                      {retainedFreshOTP.from_name ||
                        retainedFreshOTP.from_address}{' '}
                      {tr('验证码', 'OTP')}
                    </span>
                    <span className="text-[#A8A49B] dark:text-[#66635C]">·</span>
                    <span
                      data-privacy="otp"
                      className="font-mono font-semibold text-[13.5px] text-[#1C1B19] dark:text-[#F4F2EC] tracking-[0.06em] shrink-0"
                    >
                      {formatOtpDisplayCode(retainedFreshOTP.otp_code)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => handleCopyOTP(e, retainedFreshOTP)}
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-[7px] bg-white hover:bg-[#FCFBF9] dark:bg-[#2E2C27] dark:hover:bg-[#38352F] border border-black/[0.09] dark:border-white/[0.11] shadow-[0_1px_1.5px_rgba(24,24,27,0.05)] text-[#272623] dark:text-[#F2F1ED] text-[11px] font-medium cursor-pointer transition-colors"
                  >
                    {copiedId === retainedFreshOTP.id ? (
                      <>
                        <Check className="w-3 h-3 text-[#65804B] dark:text-[#9BB37E]" />
                        <span>{tr('已复制', 'Copied')}</span>
                      </>
                    ) : (
                      <span>{tr('复制', 'Copy')}</span>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 多选浮动操作栏（始终挂载并以 grid 行高平滑展开/收起，避免列表跳动） */}
      <div
        className="classic-batch-bar px-3 shrink-0 relative z-30"
        data-open={selectionMode && !isContactListMode}
        aria-hidden={!(selectionMode && !isContactListMode)}
        inert={!(selectionMode && !isContactListMode)}
      >
        <div className="classic-batch-bar-clip">
          <div className="classic-batch-bar-inner px-0.5 pt-0.5 pb-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[#1C1B19] dark:text-[#F2F1ED] truncate tabular-nums">
                {tr(
                  `已选 ${selectionSummary.selectedCount} 封`,
                  `${selectionSummary.selectedCount} selected`
                )}
              </span>

              <button
                type="button"
                disabled={batchBusy}
                onClick={exitSelectionMode}
                title={tr('取消', 'Cancel')}
                aria-label={tr('取消', 'Cancel')}
                className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-[#6A6862] hover:text-[#1C1B19] hover:bg-black/[0.06] dark:text-[#A4A39D] dark:hover:text-white dark:hover:bg-white/[0.1] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
              >
                <X className="w-3.5 h-3.5" />
                <span>{tr('取消', 'Cancel')}</span>
              </button>
            </div>

            {/* 快捷勾选芯片行 */}
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={batchBusy}
                aria-pressed={selectionSummary.allSelected}
                onClick={handleToggleSelectAll}
                title={
                  selectionSummary.allSelected
                    ? tr('取消全选', 'Deselect all')
                    : tr('全选当前列表', 'Select all in list')
                }
                className={`shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none ${
                  selectionSummary.allSelected
                    ? 'bg-tg-accent/14 hover:bg-tg-accent/22 text-tg-accent-ink dark:bg-tg-accent/24 dark:hover:bg-tg-accent/32 dark:text-tg-accent-soft'
                    : 'bg-black/[0.05] hover:bg-black/[0.09] text-[#57554F] dark:bg-white/[0.08] dark:hover:bg-white/[0.13] dark:text-[#C5C2B9]'
                }`}
              >
                {selectionSummary.allSelected
                  ? tr('取消全选', 'Deselect all')
                  : tr('全选', 'Select all')}
              </button>
              <button
                type="button"
                disabled={batchBusy}
                onClick={() =>
                  setSelectedMailIds(
                    invertMailSelectionIds(selectedMailIds, orderedMailIds)
                  )
                }
                title={tr('反选当前列表', 'Invert selection')}
                className="shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-black/[0.05] hover:bg-black/[0.09] text-[#57554F] dark:bg-white/[0.08] dark:hover:bg-white/[0.13] dark:text-[#C5C2B9] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
              >
                {tr('反选', 'Invert')}
              </button>
              {hasUnreadInList && (
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() =>
                    setSelectedMailIds(selectUnreadMailIds(messages))
                  }
                  className="shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-tg-accent/10 hover:bg-tg-accent/18 text-tg-accent-ink dark:bg-tg-accent/20 dark:hover:bg-tg-accent/28 dark:text-tg-accent-soft transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                >
                  {tr('未读', 'Unread')}
                </button>
              )}
              {hasStarredInList && (
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() =>
                    setSelectedMailIds(selectStarredMailIds(messages))
                  }
                  className="shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:bg-amber-400/15 dark:hover:bg-amber-400/25 dark:text-amber-300 transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                >
                  {tr('星标', 'Starred')}
                </button>
              )}
              {hasAttachmentInList && (
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() =>
                    setSelectedMailIds(selectAttachmentMailIds(messages))
                  }
                  className="shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:bg-sky-400/15 dark:hover:bg-sky-400/25 dark:text-sky-300 transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                >
                  {tr('附件', 'Attach')}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={
                  selectionSummary.selectedCount === 0 ||
                  batchBusy ||
                  selectionSummary.unreadSelectedIds.length === 0
                }
                onClick={() =>
                  void runBatchAction(
                    'mark_read',
                    selectionSummary.unreadSelectedIds
                  )
                }
                title={tr('标为已读', 'Mark as read')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none ${
                  selectionSummary.unreadSelectedIds.length > 0
                    ? 'bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/20 dark:hover:bg-tg-accent/30 dark:text-tg-accent-soft'
                    : 'bg-black/[0.045] text-[#57554F] dark:bg-white/[0.07] dark:text-[#A4A39D]'
                }`}
              >
                <MailOpen className="w-3.5 h-3.5" />
                <span>{tr('标为已读', 'Mark read')}</span>
              </button>

              <button
                type="button"
                disabled={
                  selectionSummary.selectedCount === 0 ||
                  batchBusy ||
                  selectionSummary.readSelectedIds.length === 0
                }
                onClick={() =>
                  void runBatchAction(
                    'mark_unread',
                    selectionSummary.readSelectedIds
                  )
                }
                title={tr('标为未读', 'Mark as unread')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium bg-black/[0.045] hover:bg-black/[0.08] text-[#57554F] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] dark:text-[#A4A39D] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>{tr('标为未读', 'Mark unread')}</span>
              </button>

              <button
                type="button"
                disabled={selectionSummary.selectedCount === 0 || batchBusy}
                onClick={() =>
                  void runBatchAction(
                    selectionSummary.primaryStarAction,
                    selectionSummary.selectedIds
                  )
                }
                title={
                  selectionSummary.primaryStarAction === 'star'
                    ? tr('加星标', 'Star')
                    : tr('取消星标', 'Unstar')
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium bg-black/[0.045] hover:bg-amber-500/12 text-[#57554F] hover:text-amber-600 dark:bg-white/[0.07] dark:hover:bg-amber-400/15 dark:text-[#A4A39D] dark:hover:text-amber-300 transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
              >
                <Star className="w-3.5 h-3.5" />
                <span>
                  {selectionSummary.primaryStarAction === 'star'
                    ? tr('加星标', 'Star')
                    : tr('取消星标', 'Unstar')}
                </span>
              </button>

              <button
                type="button"
                disabled={selectionSummary.selectedCount === 0 || batchBusy}
                onClick={() =>
                  void runBatchAction('delete', selectionSummary.selectedIds)
                }
                title={tr('删除', 'Delete')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium bg-rose-500/10 hover:bg-rose-500/18 text-rose-600 dark:bg-rose-500/16 dark:hover:bg-rose-500/26 dark:text-rose-400 transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{tr('删除', 'Delete')}</span>
              </button>

              <div ref={moreMenuRef} className="relative ml-auto shrink-0">
                <button
                  ref={moreMenuBtnRef}
                  type="button"
                  disabled={batchBusy || selectionSummary.selectedCount === 0}
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                  onClick={() => setMoreMenuOpen((prev) => !prev)}
                  title={tr('更多批量操作', 'More batch actions')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none ${
                    moreMenuOpen
                      ? 'bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/30 dark:text-tg-accent-soft'
                      : 'bg-black/[0.045] hover:bg-black/[0.09] text-[#57554F] dark:bg-white/[0.07] dark:hover:bg-white/[0.13] dark:text-[#A4A39D]'
                  }`}
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                  <span>{tr('更多', 'More')}</span>
                </button>

                {batchMorePopover.mounted &&
                  activeMoreMenuPos &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <div
                      ref={moreMenuPortalRef}
                      role="menu"
                      style={{
                        top: `${activeMoreMenuPos.top}px`,
                        left: `${activeMoreMenuPos.left}px`,
                        width: `${activeMoreMenuPos.width}px`,
                        maxHeight: `${activeMoreMenuPos.maxHeight}px`,
                        pointerEvents: moreMenuOpen ? 'auto' : 'none',
                      }}
                      className="fixed z-[80] overflow-y-auto pane-quiet-scrollbar rounded-[12px] bg-white dark:bg-[#26262A] border border-black/[0.1] dark:border-white/[0.12] shadow-[0_10px_30px_rgba(24,24,27,0.18)] dark:shadow-[0_12px_34px_rgba(0,0,0,0.5)] p-1.5 space-y-1.5 desktop-no-drag"
                    >
                      {/* 下载与导出 */}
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
                              await downloadMessagesEMLBatch(
                                selectionSummary.selectedIds
                              );
                            });
                          }}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                        >
                          <Download className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                          <span className="truncate">
                            {tr(
                              `导出原信 .eml (ZIP · ${selectionSummary.selectedCount})`,
                              `Export .eml (ZIP · ${selectionSummary.selectedCount})`
                            )}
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
                              await downloadMessageAttachmentsBatch(
                                selectionSummary.attachmentSelectedIds
                              );
                            });
                          }}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                        >
                          <Paperclip className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                          <span className="truncate">
                            {tr(
                              `打包全部附件 (ZIP · ${selectionSummary.attachmentSelectedIds.length} 封)`,
                              `Download all attachments (ZIP · ${selectionSummary.attachmentSelectedIds.length})`
                            )}
                          </span>
                        </button>
                      </div>

                      {/* 快捷复制 */}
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
                                void runBatchTask(async () => {
                                  const text =
                                    selectionSummary.selectedOtpCodes.join('\n');
                                  await copyText(text);
                                  onCopyToast?.(
                                    text,
                                    tr(`已复制 ${n} 个验证码`, `Copied ${n} OTP codes`)
                                  );
                                });
                              }}
                              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                            >
                              <KeyRound className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                              <span className="truncate">
                                {tr(
                                  `复制验证码 (${selectionSummary.selectedOtpCodes.length})`,
                                  `Copy OTP codes (${selectionSummary.selectedOtpCodes.length})`
                                )}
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
                                void runBatchTask(async () => {
                                  const text =
                                    selectionSummary.selectedAddresses.join(', ');
                                  await copyText(text);
                                  onCopyToast?.(
                                    text,
                                    tr(`已复制 ${n} 个发件人地址`, `Copied ${n} sender addresses`)
                                  );
                                });
                              }}
                              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                            >
                              <Copy className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                              <span className="truncate">
                                {tr(
                                  `复制发件人地址 (${selectionSummary.selectedAddresses.length})`,
                                  `Copy sender addresses (${selectionSummary.selectedAddresses.length})`
                                )}
                              </span>
                            </button>
                          )}
                        </div>
                      )}

                      {/* 发件人批量治理 */}
                      {selectionSummary.selectedSenderKeys.length > 0 &&
                        (onBatchSenderPrefAction || onBatchAddSendersToFolder) && (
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
                                            const keys =
                                              selectionSummary.selectedSenderKeys;
                                            void runBatchTask(() =>
                                              onBatchAddSendersToFolder(f.id, keys)
                                            );
                                          }}
                                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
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
                                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                                  >
                                    <FolderPlus className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                                    <span className="truncate">
                                      {tr('新建文件夹并归入', 'Create folder and add')}
                                    </span>
                                  </button>
                                )}
                              </>
                            )}

                            {onBatchSenderPrefAction && (
                              <>
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={batchBusy}
                                  onClick={() => {
                                    setMoreMenuOpen(false);
                                    const keys = selectionSummary.selectedSenderKeys;
                                    void runBatchTask(() =>
                                      onBatchSenderPrefAction(keys, 'archive')
                                    );
                                  }}
                                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                                >
                                  <Archive className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                                  <span className="truncate">
                                    {tr(
                                      `归档 ${selectionSummary.selectedSenderKeys.length} 位发件人`,
                                      `Archive ${selectionSummary.selectedSenderKeys.length} senders`
                                    )}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={batchBusy}
                                  onClick={() => {
                                    setMoreMenuOpen(false);
                                    const keys = selectionSummary.selectedSenderKeys;
                                    void runBatchTask(() =>
                                      onBatchSenderPrefAction(keys, 'mute')
                                    );
                                  }}
                                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-[#272623] dark:text-[#F2F1ED] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                                >
                                  <BellOff className="w-3.5 h-3.5 shrink-0 text-[#6A6862] dark:text-[#A4A39D]" />
                                  <span className="truncate">
                                    {tr(
                                      `静音 ${selectionSummary.selectedSenderKeys.length} 位发件人`,
                                      `Mute ${selectionSummary.selectedSenderKeys.length} senders`
                                    )}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  disabled={batchBusy}
                                  onClick={() => {
                                    setMoreMenuOpen(false);
                                    const keys = selectionSummary.selectedSenderKeys;
                                    void runBatchTask(() =>
                                      onBatchSenderPrefAction(keys, 'block')
                                    );
                                  }}
                                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left text-[11.5px] font-medium text-rose-600 hover:bg-rose-500/10 dark:text-rose-400 dark:hover:bg-rose-500/15 transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                                >
                                  <Ban className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate">
                                    {tr(
                                      `屏蔽 ${selectionSummary.selectedSenderKeys.length} 位发件人`,
                                      `Block ${selectionSummary.selectedSenderKeys.length} senders`
                                    )}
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
            </div>
          </div>
        </div>
      </div>

      {/* 邮件/联系人滚动列表流（平直稳定滚动 + 静默滚动条 + 渐变融入式悬停快捷操作 + 右键菜单） */}
      <div
        ref={scrollRef}
        onScroll={handleListScroll}
        className="pane-quiet-scrollbar flex-1 overflow-y-auto px-3 pt-1.5 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))]"
      >
        <div ref={listContentRef} className="space-y-1">
        {isContactListMode ? (
          contactsLoading && contacts.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400 dark:text-tg-faint">
              {tr('正在加载联系人列表...', 'Loading contacts...')}
            </div>
          ) : contacts.length === 0 ? (
            <div className="p-10 text-center flex flex-col items-center justify-center text-slate-400 dark:text-tg-faint">
              <Users className="w-9 h-9 text-slate-300 dark:text-white/[0.18] mb-2 stroke-[1.5]" />
              <p className="text-xs">
                {tr('暂无匹配的联系人', 'No matching contacts')}
              </p>
            </div>
          ) : (
            <>
              {contacts.map((thread) => {
                const isFeedbackBot = isOfficialFeedbackEmail(
                  thread.sender_address || thread.sender_key
                );
                const displayName = isFeedbackBot
                  ? getOfficialFeedbackBotName(tr)
                  : thread.sender_name || thread.sender_address || thread.sender_key;
                const cat =
                  thread.category ||
                  inferLocalSenderCategory(
                    thread.sender_address,
                    thread.sender_key,
                    thread.category_override,
                    thread.otp_count,
                    Boolean(thread.last_verify_url),
                    thread.outbound_count || 0
                  );
                const grad = getAvatarGradient(thread.sender_key);
                const initials = getAvatarInitials(displayName, thread.sender_address);
                const primaryFolder =
                  thread.folder_ids && thread.folder_ids.length > 0
                    ? folderById.get(thread.folder_ids[0])
                    : undefined;
                const isPeopleUnread =
                  thread.unread_count > 0 && cat === 'people' && !thread.is_muted;
                const normalizedSenderKey = thread.sender_key.trim().toLowerCase();
                const isSelectedContact = Boolean(
                  activeContact &&
                    activeContact.senderKey.trim().toLowerCase() ===
                      normalizedSenderKey
                );
                const isExpanded = Boolean(expandedContactKeys[normalizedSenderKey]);
                const subEntry = contactSubMails[normalizedSenderKey];
                const subItems = subEntry ? subEntry.items : [];
                const subTotal =
                  subEntry && subEntry.scopeKey === subMailScopeKey
                    ? subEntry.total
                    : Math.max(subItems.length, thread.total_count);
                const subLoading = Boolean(subEntry?.loading);
                const subShowLoader = Boolean(subEntry?.showLoader);
                const subRevalidating =
                  subLoading && subItems.length > 0 && subEntry?.scopeKey !== subMailScopeKey;
                const subLoadingMore = Boolean(subEntry?.loadingMore);
                const hasRenderableSubContent =
                  subItems.length > 0 ||
                  subShowLoader ||
                  (Boolean(subEntry) && !subLoading);
                // 首次点击展开时等 ~10ms 数据到位后再置 open=true（或超 160ms 显示加载提示），一次性从 0fr 丝滑展至最终高度；收起时保留 DOM 完整播完 1fr -> 0fr 动画
                const accordionVisuallyOpen = isExpanded && hasRenderableSubContent;
                const contactTarget: ClassicContactDrillTarget = {
                  senderKey: thread.sender_key,
                  senderName: displayName,
                  senderAddress: thread.sender_address || thread.sender_key,
                };

                return (
                  <div key={thread.sender_key} data-swap-row="1">
                    <div
                      data-classic-selected={isSelectedContact ? '1' : '0'}
                      onContextMenu={(e) =>
                        handleOpenContactContextMenu(e, thread)
                      }
                      onClick={() => onViewContactMessages?.(contactTarget)}
                      onDoubleClick={() => toggleContactAccordion(contactTarget)}
                      className={`classic-mail-row group px-2.5 py-2 rounded-[11px] border transition-[background-color,border-color,box-shadow] duration-150 cursor-pointer relative flex items-center gap-2.5 ${
                        isSelectedContact
                          ? 'bg-white border-black/[0.10] shadow-[0_1px_3px_rgba(24,24,27,0.06)] dark:bg-[#242428] dark:border-white/[0.12]'
                          : 'border-transparent hover:bg-black/[0.03] dark:hover:bg-white/[0.045]'
                      }`}
                    >
                      <div className="relative shrink-0">
                        <SenderAvatar
                          address={thread.sender_address || thread.sender_key}
                          name={isFeedbackBot ? 'MailLite' : displayName}
                          sizeClass="w-9.5 h-9.5 shadow-2xs"
                          roundedClass={
                            isFeedbackBot
                              ? 'rounded-full'
                              : cat === 'feeds'
                              ? 'rounded-[10px]'
                              : 'rounded-full'
                          }
                          tgFallback={
                            <div
                              className={`w-9.5 h-9.5 ${
                                isFeedbackBot
                                  ? 'rounded-full'
                                  : cat === 'feeds'
                                  ? 'rounded-[10px]'
                                  : 'rounded-full'
                              } bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-[12.5px] shadow-2xs shrink-0`}
                            >
                              {initials}
                            </div>
                          }
                        />
                        {thread.is_pinned && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-white dark:bg-tg-elevated border border-black/[0.08] dark:border-white/[0.12] text-tg-accent flex items-center justify-center shadow-2xs"
                          >
                            <Pin className="w-2 h-2 rotate-45" />
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="relative flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1 min-w-0">
                            <span
                              data-privacy="identity"
                              className={`text-[13px] truncate ${
                                thread.unread_count > 0
                                  ? 'font-semibold text-[#18181B] dark:text-[#F4F3EF]'
                                  : 'font-medium text-[#484641] dark:text-[#C5C3BD]'
                              }`}
                            >
                              <SearchHighlightText
                                text={displayName}
                                terms={searchHighlightTerms}
                              />
                            </span>
                            {primaryFolder && (
                              <span
                                data-swap-chip="0"
                                className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded-full text-[9.5px] font-medium max-w-[74px] ${
                                  getFolderColorStyles(primaryFolder.color).miniTag
                                }`}
                              >
                                {renderTGFolderIcon(
                                  primaryFolder.icon,
                                  'w-2.5 h-2.5'
                                )}
                                <span className="truncate">{primaryFolder.name}</span>
                              </span>
                            )}
                            {thread.is_muted && (
                              <BellOff
                                data-swap-chip="0"
                                className="w-3 h-3 shrink-0 text-[#8e8e93] dark:text-tg-faint"
                              />
                            )}
                            {thread.is_blocked && (
                              <span
                                data-swap-chip="0"
                                className="shrink-0 px-1 py-[0.5px] rounded bg-rose-500/14 text-rose-600 dark:text-rose-400 text-[9.5px] font-semibold"
                              >
                                {tr('已屏蔽', 'Blocked')}
                              </span>
                            )}
                          </div>

                          <span
                            data-swap-chip="1"
                            className="classic-mail-row-time text-[11px] text-[#8E8B84] dark:text-tg-subtle shrink-0 tabular-nums"
                          >
                            {formatTGChatListTime(thread.last_received_at)}
                          </span>

                          {/* /tg 同款渐变融入式悬停快捷操作条 */}
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="classic-mail-row-actions hidden md:flex items-center gap-0.5 pl-5 absolute right-0 top-1/2 -translate-y-1/2 z-10"
                          >
                            {thread.unread_count > 0 && onMarkSenderRead && (
                              <button
                                type="button"
                                onClick={() => onMarkSenderRead(thread.sender_key)}
                                title={tr('标为已读', 'Mark as read')}
                                className="p-1 rounded-md hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-tg-accent dark:text-tg-accent-soft transition-colors cursor-pointer"
                              >
                                <CheckCheck className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {onPrefAction && (
                              <button
                                type="button"
                                onClick={() =>
                                  onPrefAction(
                                    thread.sender_key,
                                    thread.is_pinned ? 'unpin' : 'pin'
                                  )
                                }
                                title={
                                  thread.is_pinned
                                    ? tr('取消置顶', 'Unpin')
                                    : tr('置顶联系人', 'Pin contact')
                                }
                                className="p-1 rounded-md hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white transition-colors cursor-pointer"
                              >
                                {thread.is_pinned ? (
                                  <PinOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Pin className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                            {onPrefAction && (
                              <button
                                type="button"
                                onClick={() =>
                                  onPrefAction(
                                    thread.sender_key,
                                    thread.is_archived ? 'unarchive' : 'archive'
                                  )
                                }
                                title={
                                  thread.is_archived
                                    ? tr('移出归档', 'Unarchive')
                                    : tr('归档联系人', 'Archive')
                                }
                                className="p-1 rounded-md hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white transition-colors cursor-pointer"
                              >
                                {thread.is_archived ? (
                                  <ArchiveRestore className="w-3.5 h-3.5" />
                                ) : (
                                  <Archive className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) =>
                                handleOpenContactContextMenu(e, thread)
                              }
                              title={tr('更多操作', 'More options')}
                              className="p-1 rounded-md hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white transition-colors cursor-pointer"
                            >
                              <MoreVertical className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="mt-0.5 flex items-center justify-between gap-2">
                          <div className="text-[12px] truncate flex items-center gap-1 min-w-0 text-[#73716A] dark:text-tg-subtle">
                            {thread.last_direction === 'outbound' && (
                              <ArrowUp className="w-3 h-3 shrink-0 opacity-75" />
                            )}
                            {thread.last_otp_code && (
                              <span
                                data-privacy="otp"
                                className="font-mono font-semibold shrink-0 text-emerald-600 dark:text-emerald-400"
                              >
                                [{thread.last_otp_code}]
                              </span>
                            )}
                            {!thread.last_otp_code && thread.last_verify_url && (
                              <Link2 className="w-3 h-3 shrink-0 text-tg-accent" />
                            )}
                            {thread.last_has_attachments && (
                              <Paperclip className="w-3 h-3 shrink-0 opacity-70" />
                            )}
                            <span data-privacy="content" className="truncate">
                              <SearchHighlightText
                                text={
                                  cleanPreviewText(thread.last_subject) ||
                                  cleanPreviewText(thread.last_snippet) ||
                                  tr('（无主题）', '(No subject)')
                                }
                                terms={searchHighlightTerms}
                              />
                            </span>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              data-swap-chip="2"
                              data-contact-accordion-toggle={normalizedSenderKey}
                              aria-expanded={isExpanded}
                              onClick={(e) => {
                                e.stopPropagation();
                                onViewContactMessages?.(contactTarget);
                                toggleContactAccordion(contactTarget);
                              }}
                              title={
                                isExpanded
                                  ? tr('收起此联系人的邮件目录', 'Collapse message directory')
                                  : tr('就地展开此联系人的邮件目录', 'Expand message directory inline')
                              }
                              className={`inline-flex items-center gap-0.5 text-[10px] px-1.5 py-[1px] rounded-full tabular-nums transition-colors cursor-pointer ${
                                isExpanded
                                  ? 'bg-[#1C1B19] text-white dark:bg-[#ECEAE3] dark:text-[#141416] font-medium'
                                  : 'bg-black/[0.055] hover:bg-black/[0.11] dark:bg-white/[0.085] dark:hover:bg-white/[0.15] text-[#6A6862] hover:text-[#18181B] dark:text-tg-muted dark:hover:text-white'
                              }`}
                            >
                              <span>
                                {tr(`${thread.total_count} 封`, `${thread.total_count}`)}
                              </span>
                              <ChevronDown
                                className={`w-2.5 h-2.5 transition-transform duration-150 ${
                                  isExpanded ? 'rotate-180' : ''
                                }`}
                              />
                            </button>
                            {thread.unread_count > 0 && (
                              <span
                                data-swap-chip="3"
                                className={`min-w-[18px] h-[18px] px-1.5 rounded-full text-[10.5px] font-semibold flex items-center justify-center tabular-nums ${
                                  isPeopleUnread
                                    ? 'bg-tg-accent text-white'
                                    : 'bg-black/26 text-white dark:bg-white/24 dark:text-tg-text'
                                }`}
                              >
                                {thread.unread_count > 99
                                  ? '99+'
                                  : thread.unread_count}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* 方案二：行内手风琴邮件子目录，收起时保留 DOM 完整播放 1fr -> 0fr 动画，展开时数据到位一次从 0fr 丝滑展至最终高度 */}
                    <div
                      className="classic-contact-accordion"
                      data-open={accordionVisuallyOpen ? 'true' : 'false'}
                      data-contact-accordion-panel={normalizedSenderKey}
                      aria-hidden={!accordionVisuallyOpen || undefined}
                      inert={!accordionVisuallyOpen || undefined}
                    >
                      <div className="classic-contact-accordion-clip">
                        {hasRenderableSubContent && (
                          <div
                            className={`mt-1 mb-1.5 ml-5 pl-2.5 border-l border-black/[0.09] dark:border-white/[0.11] space-y-0.5 transition-opacity duration-150 ${
                              subRevalidating ? 'opacity-65' : 'opacity-100'
                            }`}
                          >
                            {subShowLoader && subItems.length === 0 ? (
                              <div className="py-2 px-2 flex items-center gap-1.5 text-[11px] text-[#8E8B84] dark:text-tg-subtle">
                                <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                                <span>{tr('正在展开往来邮件...', 'Loading messages...')}</span>
                              </div>
                            ) : !subLoading && subItems.length === 0 ? (
                              <div className="py-2 px-2 text-[11px] text-[#8E8B84] dark:text-tg-subtle">
                                {tr('当前筛选下暂无往来邮件', 'No messages match current filter')}
                              </div>
                            ) : (
                              <>
                                {subItems.map((subMsg) => {
                                  const subSelected = selectedMessageId === subMsg.id;
                                  const isOut = subMsg.direction === 'outbound';
                                  const shortAcc =
                                    selectedAccountId === 0
                                      ? resolveAccountCompactLabel(
                                          {
                                            accountId: subMsg.account_id,
                                            accountEmail: subMsg.account_email,
                                            accountName: subMsg.account_name,
                                          },
                                          accounts
                                        )
                                      : '';
                                  return (
                                    <div
                                      key={subMsg.id}
                                      data-contact-sub-msg={subMsg.id}
                                      data-sub-selected={subSelected ? '1' : '0'}
                                      onMouseEnter={() => onPrefetchMessage?.(subMsg)}
                                      onContextMenu={(e) =>
                                        handleOpenMsgContextMenu(e, subMsg)
                                      }
                                      onClick={() => {
                                        if (!subMsg.is_read && !isOut) {
                                          setContactSubMails((prev) => {
                                            const cur = prev[normalizedSenderKey];
                                            if (!cur) return prev;
                                            return {
                                              ...prev,
                                              [normalizedSenderKey]: {
                                                ...cur,
                                                items: cur.items.map((it) =>
                                                  it.id === subMsg.id
                                                    ? { ...it, is_read: true }
                                                    : it
                                                ),
                                              },
                                            };
                                          });
                                        }
                                        if (onSelectContactSubMessage) {
                                          onSelectContactSubMessage(subMsg, contactTarget);
                                        } else {
                                          onSelectMessage(subMsg);
                                        }
                                      }}
                                      className={`px-2 py-1.5 rounded-[8px] border transition-colors cursor-pointer ${
                                        subSelected
                                          ? 'bg-white border-black/[0.11] shadow-[0_1px_2px_rgba(24,24,27,0.05)] dark:bg-[#28282E] dark:border-white/[0.13]'
                                          : 'border-transparent hover:bg-black/[0.035] dark:hover:bg-white/[0.055]'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-2 min-w-0">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          {!subMsg.is_read && !isOut && (
                                            <span className="w-1.5 h-1.5 rounded-full bg-tg-accent shrink-0" />
                                          )}
                                          {isOut && (
                                            <ArrowUp className="w-2.5 h-2.5 text-[#8E8B84] dark:text-tg-subtle shrink-0" />
                                          )}
                                          <span
                                            data-privacy="content"
                                            className={`text-[12px] truncate leading-snug ${
                                              !subMsg.is_read && !isOut
                                                ? 'font-semibold text-[#18181B] dark:text-[#F4F3EF]'
                                                : 'font-normal text-[#484641] dark:text-[#C8C6C0]'
                                            }`}
                                          >
                                            {cleanPreviewText(subMsg.subject) ||
                                              cleanPreviewText(subMsg.snippet) ||
                                              tr('（无主题）', '(No subject)')}
                                          </span>
                                        </div>
                                        <span className="text-[10px] text-[#8E8B84] dark:text-tg-subtle shrink-0 tabular-nums">
                                          {formatTGChatListTime(subMsg.received_at)}
                                        </span>
                                      </div>

                                      {(shortAcc ||
                                        subMsg.otp_code ||
                                        subMsg.has_attachments ||
                                        subMsg.is_starred) && (
                                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[#8A8780] dark:text-tg-subtle min-w-0">
                                          {shortAcc && (
                                            <span
                                              data-privacy="identity"
                                              className="truncate max-w-[130px]"
                                            >
                                              <CompactAccountLabelText label={shortAcc} />
                                            </span>
                                          )}
                                          {subMsg.otp_code && (
                                            <span
                                              data-privacy="otp"
                                              className="font-mono font-semibold text-emerald-600 dark:text-emerald-400 shrink-0"
                                            >
                                              {formatOtpDisplayCode(subMsg.otp_code)}
                                            </span>
                                          )}
                                          {subMsg.has_attachments && (
                                            <Paperclip className="w-2.5 h-2.5 opacity-70 shrink-0" />
                                          )}
                                          {subMsg.is_starred && (
                                            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" />
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}

                                {(subTotal > subItems.length ||
                                  (onFilterContactInMessages && subItems.length >= 6)) && (
                                  <div className="pt-1 pb-0.5 px-1 flex items-center justify-between gap-2 text-[10.5px]">
                                    {subTotal > subItems.length ? (
                                      <button
                                        type="button"
                                        disabled={subLoadingMore}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          loadContactSubMails(normalizedSenderKey, {
                                            reset: false,
                                          });
                                        }}
                                        className="inline-flex items-center gap-1 text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer disabled:opacity-60"
                                      >
                                        {subLoadingMore && (
                                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                        )}
                                        <span>
                                          {subLoadingMore
                                            ? tr('正在加载...', 'Loading...')
                                            : tr(
                                                `展开更多（剩余 ${subTotal - subItems.length} 封）`,
                                                `Load more (${subTotal - subItems.length} left)`
                                              )}
                                        </span>
                                      </button>
                                    ) : (
                                      <span />
                                    )}
                                    {onFilterContactInMessages && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onFilterContactInMessages(contactTarget);
                                        }}
                                        className="text-[#7A7770] hover:text-[#18181B] dark:text-[#989690] dark:hover:text-white transition-colors cursor-pointer"
                                      >
                                        {tr('独立筛选全部', 'Open full list')}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {contactsHasMore && onLoadMoreContacts && (
                <div className="p-3 text-center">
                  <button
                    type="button"
                    disabled={contactsLoadingMore}
                    onClick={onLoadMoreContacts}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium text-tg-accent-ink hover:bg-tg-accent/10 dark:text-tg-accent-soft dark:hover:bg-white/[0.07] transition-colors cursor-pointer tabular-nums"
                  >
                    {contactsLoadingMore && (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    )}
                    <span>
                      {contactsLoadingMore
                        ? tr(
                            `正在加载更多联系人... (${contacts.length} / ${contactsTotal})`,
                            `Loading more... (${contacts.length} / ${contactsTotal})`
                          )
                        : tr(
                            `加载更多联系人 (${contacts.length} / ${contactsTotal})`,
                            `Load more contacts (${contacts.length} / ${contactsTotal})`
                          )}
                    </span>
                  </button>
                </div>
              )}
            </>
          )
        ) : loading && messages.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400 dark:text-tg-faint">
            {tr('正在加载邮件列表...', 'Loading messages...')}
          </div>
        ) : messages.length === 0 ? (
          <div className="p-10 text-center flex flex-col items-center justify-center text-slate-400 dark:text-tg-faint">
            {selectedFilter === 'unread' && !searchQuery.trim() ? (
              <>
                <MailCheck className="w-9 h-9 text-slate-300 dark:text-white/[0.18] mb-2 stroke-[1.5]" />
                <p className="text-xs">
                  {activeAccount
                    ? tr('此邮箱当前没有未读邮件', 'No unread emails in this mailbox')
                    : tr('当前没有未读邮件', 'No unread messages')}
                </p>
                {activeAccount && activeAccount.total_count > 0 && onSelectFilter && (
                  <button
                    type="button"
                    onClick={() =>
                      onSelectFilter(
                        'all',
                        activeAccount.id,
                        activeContact ? 'account' : 'other'
                      )
                    }
                    className={`mt-3 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      IS_LITE_EDITION
                        ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/25'
                        : 'bg-tg-accent/12 text-tg-accent-ink hover:bg-tg-accent/20 dark:bg-tg-elevated dark:text-tg-accent-soft dark:hover:bg-tg-hover'
                    }`}
                  >
                    {tr(
                      `查看全部 ${activeAccount.total_count} 封邮件`,
                      `View all ${activeAccount.total_count} emails`
                    )}
                  </button>
                )}
              </>
            ) : selectedFilter === 'feedback' && !searchQuery.trim() ? (
              <div className="max-w-xs mx-auto flex flex-col items-center">
                <SenderAvatar
                  address={OFFICIAL_FEEDBACK_EMAIL}
                  name="MailLite"
                  sizeClass="w-10 h-10 mb-2.5"
                  roundedClass="rounded-xl"
                />
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                  <span>{getOfficialFeedbackBotName(tr)}</span>
                  <span className="px-1.5 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9.5px] font-bold tracking-wider uppercase">
                    BOT
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] font-mono text-slate-400 dark:text-slate-500">
                  {OFFICIAL_FEEDBACK_BOT_HANDLE} · {OFFICIAL_FEEDBACK_EMAIL}
                </div>
                <div className="mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-tg-accent/10 dark:bg-tg-accent/18 text-tg-accent-ink dark:text-tg-accent-soft text-[10.5px] font-semibold">
                  <Sparkles className="w-3 h-3" />
                  <span>{tr('向开发者许愿', 'Make a Wish')}</span>
                </div>
                <p className="mt-2 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                  {IS_LITE_EDITION
                    ? tr(
                        'Bug、改进、新功能都可以通过系统邮件向开发者许愿；详细说清楚你的需求会更快实现。',
                        'Wish for bug fixes, improvements or new features via your mail app — the clearer your request, the sooner it ships.'
                      )
                    : tr(
                        'Bug、改进、新功能都可以直接向开发者许愿；详细说清楚你的需求会更快实现，我们会尽量满足你的一切合理愿望。',
                        'Wish for bug fixes, improvements or new features — the clearer your request, the sooner it ships.'
                      )}
                </p>
                {IS_LITE_EDITION ? (
                  <div className="mt-3 flex flex-col items-center gap-2">
                    <FeedbackVersionPicker
                      selection={liteFeedbackVersion.selection}
                      detected={liteFeedbackVersion.detected}
                      versionOptions={liteFeedbackVersion.versionOptions}
                      onChange={liteFeedbackVersion.setSelection}
                      onReset={liteFeedbackVersion.resetToDetected}
                      placement="bottom"
                      align="center"
                      size="sm"
                    />
                    <div className="flex flex-wrap items-center justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={async (e) => {
                          const btnEl = e.currentTarget;
                          triggerMicroFeedback(btnEl, 'check');
                          await copyText(OFFICIAL_FEEDBACK_EMAIL);
                          setCopiedFeedbackAddr(true);
                          setTimeout(() => setCopiedFeedbackAddr(false), 1800);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors cursor-pointer"
                      >
                        {copiedFeedbackAddr ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {copiedFeedbackAddr
                            ? tr('已复制', 'Copied')
                            : tr('复制邮箱', 'Copy Email')}
                        </span>
                      </button>
                      <a
                        href={buildOfficialFeedbackMailto(
                          tr('[MailLite 反馈]', '[MailLite Feedback]'),
                          liteFeedbackVersion.selection,
                          tr
                        )}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{tr('系统邮件写信', 'System Mail')}</span>
                      </a>
                    </div>
                  </div>
                ) : (
                  onOpenFeedbackCompose && (
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenFeedbackCompose(tr('[许愿] ', '[Wish] '))
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>{tr('许个心愿', 'Make a Wish')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenFeedbackCompose('[Bug] ')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors cursor-pointer"
                      >
                        <Bug className="w-3.5 h-3.5" />
                        <span>{tr('报个 Bug', 'Report Bug')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onOpenFeedbackCompose(tr('[建议] ', '[Idea] '))
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-200 text-xs font-medium transition-colors cursor-pointer"
                      >
                        <Lightbulb className="w-3.5 h-3.5" />
                        <span>{tr('提个改进', 'Improve')}</span>
                      </button>
                    </div>
                  )
                )}
              </div>
            ) : activeContact ? (
              <>
                <Inbox className="w-9 h-9 text-slate-300 dark:text-white/[0.18] mb-2 stroke-[1.5]" />
                <p className="text-xs max-w-[240px] leading-relaxed">
                  {activeAccount
                    ? tr(
                        `在 ${activeAccount.display_name || activeAccount.email} 当前筛选下暂无与 ${activeContact.senderName || activeContact.senderAddress} 的邮件`,
                        `No matching emails with ${activeContact.senderName || activeContact.senderAddress} in ${activeAccount.display_name || activeAccount.email}`
                      )
                    : tr(
                        `当前筛选下暂无与 ${activeContact.senderName || activeContact.senderAddress} 的邮件`,
                        `No matching emails with ${activeContact.senderName || activeContact.senderAddress}`
                      )}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  {selectedFilter !== 'all' && onSelectFilter && (
                    <button
                      type="button"
                      onClick={() =>
                        onSelectFilter('all', selectedAccountId, 'account')
                      }
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-tg-accent/12 text-tg-accent-ink hover:bg-tg-accent/20 dark:bg-tg-elevated dark:text-tg-accent-soft dark:hover:bg-tg-hover transition-colors cursor-pointer"
                    >
                      {tr('查看全部往来', 'Show all messages')}
                    </button>
                  )}
                  {activeAccount && onSelectFilter && (
                    <button
                      type="button"
                      onClick={() =>
                        onSelectFilter(
                          selectedFilter === 'feedback' ? 'all' : selectedFilter,
                          0,
                          'clear_account'
                        )
                      }
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200/80 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                    >
                      {tr('查看全部邮箱', 'All mailboxes')}
                    </button>
                  )}
                  {onExitContactDrill && (
                    <button
                      type="button"
                      onClick={onExitContactDrill}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200/80 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                    >
                      {tr('清除联系人筛选', 'Clear contact')}
                    </button>
                  )}
                </div>
              </>
            ) : searchQuery.trim() !== '' ? (
              <>
                <Search className="w-8 h-8 text-slate-300 dark:text-white/[0.18] mb-2 stroke-[1.5]" />
                <p className="text-xs font-medium text-slate-500 dark:text-tg-muted">
                  {tr('未找到匹配的邮件', 'No matching emails found')}
                </p>
                <p className="mt-1 text-[11px] text-slate-400 dark:text-tg-faint max-w-[240px] leading-relaxed">
                  {tr(
                    '可尝试更短关键词、OR 组合，或切换至全部邮箱检索',
                    'Try shorter keywords, OR terms, or search across all mailboxes'
                  )}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  {activeAccount && onSelectFilter && (
                    <button
                      type="button"
                      onClick={() =>
                        onSelectFilter(
                          selectedFilter === 'feedback' ? 'all' : selectedFilter,
                          0,
                          'clear_account'
                        )
                      }
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-tg-accent/12 text-tg-accent-ink hover:bg-tg-accent/20 dark:bg-tg-elevated dark:text-tg-accent-soft dark:hover:bg-tg-hover transition-colors cursor-pointer"
                    >
                      {tr('在全部邮箱中搜索', 'Search all mailboxes')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => updateSearchValue('', true)}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200/80 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                  >
                    {tr('清空搜索', 'Clear search')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <Inbox className="w-9 h-9 text-slate-300 dark:text-white/[0.18] mb-2 stroke-[1.5]" />
                <p className="text-xs">{tr('暂无匹配的邮件', 'No matching messages')}</p>
              </>
            )}
          </div>
        ) : (
          <>
            {groupedMessages.map((group) => (
              <React.Fragment key={group.bucket}>
                <div className="px-2 pt-1.5 pb-0.5 text-[11px] font-medium text-[#8E8B84] dark:text-[#7E7C76] select-none">
                  {formatMailTimeBucketLabel(group.bucket, tr)}
                </div>
                {group.items.map((msg) => {
                  const selected = selectedMessageId === msg.id;
                  const isOutbound = msg.direction === 'outbound';
                  const isPeerFeedbackBot = isOutbound
                    ? isOfficialFeedbackEmail(msg.to_address)
                    : isOfficialFeedbackEmail(msg.from_address);
                  const sender = isOutbound
                    ? `${tr('发至: ', 'To: ')}${
                        isPeerFeedbackBot
                          ? getOfficialFeedbackBotName(tr)
                          : msg.to_address || tr('未知收件人', 'Unknown')
                      }`
                    : isPeerFeedbackBot
                    ? getOfficialFeedbackBotName(tr)
                    : msg.from_name ||
                      msg.from_address ||
                      tr('未知发件人', 'Unknown Sender');
                  const avatarAddress = isOutbound ? msg.to_address : msg.from_address;
                  const avatarName = isPeerFeedbackBot
                    ? 'MailLite'
                    : isOutbound
                    ? msg.to_address
                    : msg.from_name;
                  const isCopied = copiedId === msg.id;
                  const otpFreshness =
                    IS_LITE_EDITION && msg.otp_code
                      ? computeOTPFreshness(msg.received_at, msg.otp_ttl_sec)
                      : null;
                  const isSwiped = swipedMsgId === msg.id;
                  const shortAcc = resolveAccountCompactLabel(
                    {
                      accountId: msg.account_id,
                      accountEmail: msg.account_email,
                      accountName: msg.account_name,
                    },
                    accounts
                  );

                  const highlighted = highlightedMessageId === msg.id;
                  const isMailChecked =
                    selectionMode && selectedMailIds.has(msg.id);

                  return (
                    <div
                      key={msg.id}
                      data-swap-row="1"
                      className={`relative rounded-[12px] ${
                        isSwiped ? 'overflow-hidden' : ''
                      }`}
                      style={
                        selectionMode
                          ? ({
                              '--swap-i': Math.min(
                                mailSwapIndexById.get(msg.id) ?? 0,
                                8
                              ),
                            } as React.CSSProperties)
                          : undefined
                      }
                    >
                      {/* 移动端左滑露出快捷动作底栏（对齐 /tg 手感） */}
                      {isSwiped && (
                        <div className="absolute inset-y-0 right-0 flex items-center gap-1 pr-1 z-10 md:hidden">
                          {onToggleRead && !isOutbound && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleRead(msg);
                                setSwipedMsgId(null);
                              }}
                              className="h-12 px-2.5 rounded-lg bg-tg-accent text-white text-[10.5px] font-semibold flex flex-col items-center justify-center cursor-pointer"
                            >
                              {msg.is_read ? (
                                <Mail className="w-3.5 h-3.5" />
                              ) : (
                                <MailOpen className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {msg.is_read
                                  ? tr('未读', 'Unread')
                                  : tr('已读', 'Read')}
                              </span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              triggerMicroFeedback(e.currentTarget, 'star');
                              onToggleStar(msg);
                              setSwipedMsgId(null);
                            }}
                            className="h-12 px-2.5 rounded-lg bg-amber-500 text-white text-[10.5px] font-semibold flex flex-col items-center justify-center cursor-pointer"
                          >
                            <Star className="w-3.5 h-3.5" />
                            <span>
                              {msg.is_starred
                                ? tr('取星', 'Unstar')
                                : tr('星标', 'Star')}
                            </span>
                          </button>
                          {onDeleteMessage && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteMessage(msg);
                                setSwipedMsgId(null);
                              }}
                              className="h-12 px-2.5 rounded-lg bg-rose-600 text-white text-[10.5px] font-semibold flex flex-col items-center justify-center cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>{tr('删除', 'Del')}</span>
                            </button>
                          )}
                        </div>
                      )}

                      <div
                        id={`classic-msg-${msg.id}`}
                        data-msg-card-id={msg.id}
                        data-classic-selected={selected ? '1' : '0'}
                        data-classic-highlighted={highlighted ? '1' : '0'}
                        data-classic-checked={isMailChecked ? '1' : undefined}
                        onMouseEnter={() => {
                          if (scrollRef.current?.getAttribute('data-scrolling') === '1') {
                            return;
                          }
                          onPrefetchMessage?.(msg);
                        }}
                        onPointerDown={() => onPrefetchMessage?.(msg)}
                        onMouseDown={(e) => {
                          // 多选 / Shift 区间连选时阻止浏览器默认文本选区
                          if (e.button === 0 && (selectionMode || e.shiftKey)) {
                            e.preventDefault();
                          }
                        }}
                        onContextMenu={(e) => handleOpenMsgContextMenu(e, msg)}
                        onTouchStart={(e) => {
                          const t = e.touches[0];
                          touchStartRef.current = {
                            x: t.clientX,
                            y: t.clientY,
                            id: msg.id,
                          };
                        }}
                        onTouchEnd={(e) => {
                          const start = touchStartRef.current;
                          if (!start || start.id !== msg.id) return;
                          const end = e.changedTouches[0];
                          const dx = end.clientX - start.x;
                          const dy = Math.abs(end.clientY - start.y);
                          if (dy < 30 && dx < -48) setSwipedMsgId(msg.id);
                          else if (dy < 30 && dx > 36 && isSwiped)
                            setSwipedMsgId(null);
                        }}
                        onClick={(e) => {
                          if (selectionMode && !isContactListMode) {
                            // 多选模式下点击整行切换勾选，不再触发单封打开阅读
                            e.preventDefault();
                            handleToggleMailCheck(msg.id, e.shiftKey);
                            return;
                          }
                          if (
                            !isContactListMode &&
                            (e.metaKey || e.ctrlKey || e.shiftKey)
                          ) {
                            // 桌面端快捷手势：Cmd/Ctrl 或 Shift + 点击直接进入多选并勾选
                            e.preventDefault();
                            const anchorId =
                              e.shiftKey && selectedMessageId !== null
                                ? selectedMessageId
                                : null;
                            setSelectionMode(true);
                            setSelectedMailIds(() =>
                              e.shiftKey
                                ? selectMailIdRange(
                                    new Set<number>(),
                                    orderedMailIds,
                                    anchorId,
                                    msg.id
                                  )
                                : toggleMailSelectionId(
                                    new Set<number>(),
                                    msg.id
                                  )
                            );
                            setSelectionAnchorId(msg.id);
                            return;
                          }
                          if (isSwiped) {
                            setSwipedMsgId(null);
                            return;
                          }
                          onSelectMessage(msg);
                        }}
                        className={`classic-mail-row group px-2.5 py-2.5 rounded-[12px] border ${
                          isSwiped
                            ? 'transition-[transform,background-color,border-color,box-shadow] duration-150'
                            : highlighted
                            ? 'transition-[background-color,border-color,box-shadow] duration-300'
                            : 'transition-[background-color,border-color,box-shadow] duration-120'
                        } cursor-pointer relative flex items-start gap-2.5 ${
                          isSwiped ? '-translate-x-36 md:translate-x-0' : ''
                        } ${
                          isMailChecked
                            ? 'bg-tg-accent/[0.07] border-tg-accent/45 dark:bg-tg-accent/[0.14] dark:border-tg-accent/55'
                            : highlighted
                            ? 'bg-white border-black/[0.16] ring-2 ring-[#DC6850]/35 shadow-sm dark:bg-[#27272C] dark:border-white/[0.18] dark:ring-[#E37A63]/35'
                            : selected
                            ? 'bg-white border-black/[0.075] shadow-[0_1px_3px_rgba(24,24,27,0.055),0_4px_12px_rgba(24,24,27,0.025)] dark:bg-[#242428] dark:border-white/[0.09] dark:shadow-[0_2px_8px_rgba(0,0,0,0.34)]'
                            : 'border-transparent hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                        }`}
                      >
                        {selectionMode ? (
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={isMailChecked}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleMailCheck(msg.id, e.shiftKey);
                            }}
                            title={
                              isMailChecked
                                ? tr('取消选择', 'Deselect')
                                : tr('选择此邮件', 'Select this email')
                            }
                            aria-label={
                              isMailChecked
                                ? tr('取消选择', 'Deselect')
                                : tr('选择此邮件', 'Select this email')
                            }
                            className="group/mail-select relative w-8.5 h-8.5 mt-0.5 shrink-0 rounded-full cursor-pointer"
                          >
                            <span
                              aria-hidden="true"
                              className={`classic-select-avatar block w-8.5 h-8.5 rounded-full transition-opacity duration-200 ease-out ${
                                isMailChecked ? 'opacity-55' : 'opacity-100'
                              }`}
                            >
                              <SenderAvatar
                                address={avatarAddress}
                                name={avatarName}
                                sizeClass="w-8.5 h-8.5"
                                roundedClass="rounded-full"
                              />
                            </span>
                            <span
                              aria-hidden="true"
                              className={`classic-select-badge absolute -right-0.5 -bottom-0.5 w-4 h-4 rounded-full flex items-center justify-center border-[1.5px] border-white dark:border-[#1c1c20] transition-[background-color,border-color,box-shadow] duration-200 ease-out ${
                                isMailChecked
                                  ? 'bg-tg-accent text-white shadow-[0_1px_3px_rgba(0,0,0,0.24)]'
                                  : 'bg-white dark:bg-[#2a2a2f] text-transparent shadow-[0_1px_2px_rgba(0,0,0,0.14)] group-hover/mail-select:border-tg-accent/55'
                              }`}
                            >
                              {isMailChecked ? (
                                <Check className="w-2.5 h-2.5 stroke-[3]" />
                              ) : (
                                <span className="w-1.5 h-1.5 rounded-full bg-black/15 dark:bg-white/25 transition-colors duration-200 group-hover/mail-select:bg-tg-accent/50" />
                              )}
                            </span>
                          </button>
                        ) : (
                          <SenderAvatar
                            address={avatarAddress}
                            name={avatarName}
                            sizeClass="w-8.5 h-8.5 mt-0.5"
                            roundedClass="rounded-full shrink-0"
                          />
                        )}

                        <div className="min-w-0 flex-1">
                          {/* 第一行：未读点 + 发件人 + 邮局色点 + 时间 / 渐变融入式悬停快捷操作条（对齐 /tg，零文字跳动） */}
                          <div className="relative flex items-center justify-between gap-2 mb-0.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              {!msg.is_read && (
                                <span
                                  data-swap-chip="0"
                                  className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#DC6850] dark:bg-[#E37A63]"
                                />
                              )}
                              <span
                                data-privacy="identity"
                                className={`text-[13px] truncate ${
                                  !msg.is_read
                                    ? 'font-semibold text-[#18181B] dark:text-[#F4F3EF]'
                                    : 'font-medium text-[#57554F] dark:text-[#A4A39D]'
                                }`}
                              >
                                <SearchHighlightText
                                  text={sender}
                                  terms={searchHighlightTerms}
                                />
                              </span>
                              {isPeerFeedbackBot && (
                                <span className="shrink-0 px-1 py-[0.5px] rounded-[4px] bg-black/[0.06] text-[#484641] dark:bg-white/[0.1] dark:text-[#D4D2CC] text-[9px] font-bold tracking-wider uppercase">
                                  BOT
                                </span>
                              )}

                              {shortAcc && !activeAccount && (
                                <span
                                  title={msg.account_email || shortAcc}
                                  className="inline-flex items-center gap-1 text-[10.5px] text-[#8E8B84] dark:text-[#7E7C76] shrink-0 max-w-[140px] min-w-0 overflow-hidden"
                                >
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full shrink-0 opacity-80 ${getProviderDotColor(
                                      msg.account_provider
                                    )}`}
                                  />
                                  <CompactAccountLabelText label={shortAcc} />
                                </span>
                              )}

                              {msg.sender_blocked ? (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded bg-rose-500/14 text-rose-600 dark:text-rose-400 text-[10px] font-medium shrink-0">
                                  <Ban className="w-2.5 h-2.5" />
                                  <span>{tr('已屏蔽', 'Blocked')}</span>
                                </span>
                              ) : (
                                !isOutbound &&
                                msg.mailbox &&
                                msg.mailbox.toUpperCase() !== 'INBOX' && (
                                  <span
                                    title={msg.mailbox}
                                    className="px-1.5 py-[0.5px] rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-medium shrink-0"
                                  >
                                    {tr('垃圾箱', 'Spam')}
                                  </span>
                                )
                              )}
                              {!IS_LITE_EDITION &&
                                msg.snoozed_until &&
                                msg.snoozed_until > 0 &&
                                (snoozeIsActive(msg.snoozed_until, Date.now()) ||
                                  selectedFilter === 'snoozed') && (
                                  <span
                                    title={
                                      msg.snooze_note
                                        ? `${formatUnixDateTime(msg.snoozed_until)} · ${msg.snooze_note}`
                                        : formatUnixDateTime(msg.snoozed_until)
                                    }
                                    data-snooze-pill="1"
                                    className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-200 text-[10px] font-semibold shrink-0 tabular-nums"
                                  >
                                    <Clock className="w-2.5 h-2.5 shrink-0" />
                                    <span>
                                      {formatSnoozeRemainingLabel(
                                        msg.snoozed_until,
                                        Date.now(),
                                        isEn
                                      )}
                                    </span>
                                  </span>
                                )}
                            </div>

                            <span
                              data-swap-chip="1"
                              className="classic-mail-row-time text-[11px] text-slate-400 dark:text-tg-subtle shrink-0 tabular-nums"
                            >
                              {formatLocalizedRelativeTime(msg.received_at, isEn)}
                            </span>

                            {/* /tg 同款渐变融入式悬停快捷操作条 + ⋮ 更多菜单（多选模式下隐藏，避免与批量勾选混淆） */}
                            {!selectionMode && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="classic-mail-row-actions hidden md:flex items-center gap-0.5 pl-5 absolute right-0 top-1/2 -translate-y-1/2 z-10"
                            >
                              {onBatchAction && !isContactListMode && (
                                <button
                                  type="button"
                                  onClick={() => enterSelectionMode(msg.id)}
                                  title={tr('多选此邮件', 'Select this email')}
                                  aria-label={tr('多选此邮件', 'Select this email')}
                                  className="p-1 rounded-md text-[#6e6e73] hover:text-[#1d1d1f] hover:bg-black/[0.08] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                                >
                                  <CheckSquare className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {onToggleRead && !isOutbound && (
                                <button
                                  type="button"
                                  onClick={() => onToggleRead(msg)}
                                  title={
                                    msg.is_read
                                      ? tr('标为未读 (U)', 'Mark Unread (U)')
                                      : tr('标为已读 (U)', 'Mark Read (U)')
                                  }
                                  className="p-1 rounded-md text-[#6e6e73] hover:text-[#1d1d1f] hover:bg-black/[0.08] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                                >
                                  {msg.is_read ? (
                                    <Mail className="w-3.5 h-3.5" />
                                  ) : (
                                    <MailOpen className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                                  )}
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={(e) => {
                                  triggerMicroFeedback(e.currentTarget, 'star');
                                  onToggleStar(msg);
                                }}
                                title={
                                  msg.is_starred
                                    ? tr('取消星标 (S)', 'Unstar (S)')
                                    : tr('加星标 (S)', 'Star (S)')
                                }
                                className="p-1 rounded-md text-[#6e6e73] hover:text-amber-500 hover:bg-black/[0.08] dark:text-tg-muted dark:hover:text-amber-400 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                              >
                                <Star
                                  className={`w-3.5 h-3.5 ${
                                    msg.is_starred
                                      ? 'fill-amber-400 text-amber-400'
                                      : ''
                                  }`}
                                />
                              </button>

                              {!IS_LITE_EDITION && onClearSnooze && msg.snoozed_until && msg.snoozed_until > 0 && (
                                <button
                                  type="button"
                                  onClick={() => onClearSnooze(msg)}
                                  title={tr('提前回流（立即恢复收件）', 'Return now (restore to inbox)')}
                                  aria-label={tr('提前回流', 'Return now')}
                                  data-clear-snooze="1"
                                  className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-md text-[10.5px] font-semibold text-amber-800 dark:text-amber-200 hover:bg-amber-500/15 dark:hover:bg-amber-500/20 transition-colors cursor-pointer"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>{tr('提前回流', 'Return now')}</span>
                                </button>
                              )}

                              {onDeleteMessage && (
                                <button
                                  type="button"
                                  onClick={() => onDeleteMessage(msg)}
                                  title={tr('删除 (#)', 'Delete (#)')}
                                  className="p-1 rounded-md text-[#6e6e73] hover:text-rose-600 hover:bg-rose-500/12 dark:text-tg-muted dark:hover:text-rose-400 dark:hover:bg-rose-500/18 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={(e) => handleOpenMsgContextMenu(e, msg)}
                                title={tr('更多操作（或右键邮件）', 'More options (or right-click)')}
                                aria-label={tr('更多操作', 'More options')}
                                className="p-1 rounded-md text-[#6e6e73] hover:text-[#1d1d1f] hover:bg-black/[0.08] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                              >
                                <MoreVertical className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            )}
                          </div>

                          {/* 第二行：邮件主题 + 验证码芯片或附件/星标指示 */}
                          <div className="flex items-center justify-between gap-2">
                            <div
                              data-privacy="content"
                              className={`text-xs truncate ${
                                !msg.is_read
                                  ? 'font-medium text-slate-800 dark:text-[#e5e5ea]'
                                  : 'text-slate-500 dark:text-tg-muted'
                              }`}
                            >
                              <SearchHighlightText
                                text={msg.subject || tr('（无主题）', '(No subject)')}
                                terms={searchHighlightTerms}
                              />
                            </div>

                            <div
                              data-swap-chip="2"
                              className="flex items-center gap-1.5 shrink-0"
                            >
                              {msg.otp_code ? (
                                <button
                                  type="button"
                                  onClick={(e) => handleCopyOTP(e, msg)}
                                  title={
                                    !IS_LITE_EDITION || otpFreshness?.fresh
                                      ? tr('点击一键复制验证码', 'Click to copy OTP code')
                                      : tr(
                                          '该验证码可能已过期 · 点击仍可复制',
                                          'This code may have expired · Click to copy anyway'
                                        )
                                  }
                                  className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-[1px] rounded-[5px] text-[10.8px] font-mono font-semibold border transition-all cursor-pointer ${
                                    isCopied
                                      ? 'bg-[#1C1B19] text-white border-[#1C1B19] dark:bg-[#ECEAE3] dark:text-[#141416] dark:border-[#ECEAE3]'
                                      : IS_LITE_EDITION && otpFreshness?.fresh === false
                                      ? 'bg-slate-100 text-slate-400 border-slate-200/90 hover:bg-slate-200/70 dark:bg-white/[0.05] dark:text-slate-500 dark:border-white/[0.08] dark:hover:bg-white/[0.09]'
                                      : 'bg-[#F2EDE1] text-[#35332E] border-[#E4DCCB] hover:bg-[#EAE3D2] dark:bg-[#292620] dark:text-[#E5DEC9] dark:border-[#3A352A] dark:hover:bg-[#332F27]'
                                  }`}
                                >
                                  {isCopied ? (
                                    <>
                                      <Check className="w-2.5 h-2.5" />
                                      <span>{tr('已复制', 'Copied')}</span>
                                    </>
                                  ) : IS_LITE_EDITION && otpFreshness?.fresh === false ? (
                                    <>
                                      <Copy className="w-2.5 h-2.5" />
                                      <span data-privacy="otp">{msg.otp_code}</span>
                                    </>
                                  ) : (
                                    <>
                                      {IS_LITE_EDITION && otpFreshness?.fresh && (
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                                      )}
                                      <Copy className="w-2.5 h-2.5" />
                                      <span data-privacy="otp">{msg.otp_code}</span>
                                      {IS_LITE_EDITION && otpFreshness?.fresh && (
                                        <span className="font-sans text-[9px] font-medium opacity-75 whitespace-nowrap">
                                          {isEn ? otpFreshness.labelEn : otpFreshness.labelZh}
                                        </span>
                                      )}
                                    </>
                                  )}
                                </button>
                              ) : (
                                <>
                                  {msg.has_attachments && (
                                    <Paperclip className="w-3.5 h-3.5 text-slate-400 dark:text-tg-subtle" />
                                  )}
                                  {msg.is_starred && (
                                    <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                                  )}
                                </>
                              )}
                            </div>
                          </div>

                          {/* 第三行：单行摘要（搜索态优先展示后端精准上下文命中片段 + 命中来源微徽标） */}
                          {(() => {
                            const displaySnippet =
                              searchHighlightTerms.length > 0 && msg.search_snippet
                                ? msg.search_snippet
                                : msg.snippet;
                            const secondaryBadgeField =
                              searchHighlightTerms.length > 0 &&
                              Array.isArray(msg.search_matches)
                                ? msg.search_matches.find(
                                    (f) =>
                                      f === 'attachment' ||
                                      f === 'translated' ||
                                      f === 'alias' ||
                                      (f === 'body' &&
                                        !msg.search_matches?.includes('subject'))
                                  )
                                : undefined;
                            const badgeLabel = secondaryBadgeField
                              ? formatSearchMatchBadge(secondaryBadgeField, tr)
                              : '';
                            if (!displaySnippet && !badgeLabel) return null;
                            return (
                              <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                                {badgeLabel && (
                                  <span className="shrink-0 px-1.5 py-[0.5px] rounded bg-amber-500/12 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300 text-[9.5px] font-medium">
                                    {badgeLabel}
                                  </span>
                                )}
                                {displaySnippet && (
                                  <p
                                    data-privacy="content"
                                    className="text-[11.2px] text-slate-400 dark:text-tg-subtle line-clamp-1 min-w-0"
                                  >
                                    <SearchHighlightText
                                      text={displaySnippet}
                                      terms={searchHighlightTerms}
                                    />
                                  </p>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </React.Fragment>
            ))}

            {canLoadMore && (
              <div ref={loadMoreSentinelRef} className="p-3 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => onLoadMore(true)}
                  className={`inline-flex items-center justify-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium transition-colors tabular-nums ${
                    loadingMore
                      ? 'text-slate-400 dark:text-tg-subtle cursor-default'
                      : loadMoreFailed
                      ? 'text-amber-600 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-500/12 cursor-pointer'
                      : IS_LITE_EDITION
                      ? 'text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/12 cursor-pointer'
                      : 'text-tg-accent-ink hover:bg-tg-accent/10 dark:text-tg-accent-soft dark:hover:bg-white/[0.07] cursor-pointer'
                  }`}
                >
                  {loadingMore && (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span>
                    {loadingMore
                      ? tr(
                          `正在加载更多... (${messages.length} / ${total})`,
                          `Loading more... (${messages.length} / ${total})`
                        )
                      : loadMoreFailed
                      ? tr(
                          `加载失败，点击重试 (${messages.length} / ${total})`,
                          `Load failed, tap to retry (${messages.length} / ${total})`
                        )
                      : tr(
                          `加载更多 (${messages.length} / ${total})`,
                          `Load more (${messages.length} / ${total})`
                        )}
                  </span>
                </button>
              </div>
            )}
          </>
        )}
        </div>
      </div>

      {/* 经典三栏邮件毛玻璃右键菜单（对齐 /tg tg-mac-menu 质感） */}
      {msgCtxMenu && (
        <ClassicMessageContextMenu
          menu={msgCtxMenu}
          senderThread={
            senderThreadByKey?.get(
              resolveMessageContactIdentity(msgCtxMenu.msg).senderKey
            ) || null
          }
          customFolders={customFolders}
          accounts={accounts}
          onClose={() => setMsgCtxMenu(null)}
          onOpenMessage={onSelectMessage}
          onSnoozeMessage={!IS_LITE_EDITION ? onSnoozeMessage : undefined}
          onConvertToTask={!IS_LITE_EDITION ? onConvertToTask : undefined}
          onAddToCalendar={!IS_LITE_EDITION ? onAddToCalendar : undefined}
          onReply={onReplyMessage}
          onReplyAll={onReplyAllMessage}
          onForward={onForwardMessage}
          onOpenContactThread={onOpenContactThread}
          onViewContactMessages={(c) => onViewContactMessages?.(c)}
          onMarkSenderRead={(sk) => onMarkSenderRead?.(sk)}
          onOpenInTelegram={onOpenInTelegram}
          onPrefAction={(sk, act) => onPrefAction?.(sk, act)}
          onToggleFolderMembership={(fid, sk) =>
            onToggleFolderMembership?.(fid, sk)
          }
          onEditFolder={(cf) => onEditFolder?.(cf)}
          onOpenCreateFolder={(sk) => onOpenCreateFolder?.(sk)}
          onToggleRead={(m) => onToggleRead?.(m)}
          onToggleStar={onToggleStar}
          onSelectForBatch={
            onBatchAction
              ? (m) => {
                  handleSelectForBatch(m);
                }
              : undefined
          }
          onCopyText={(text, label) => {
            void copyText(text);
            onCopyToast?.(text, label);
          }}
          onDelete={(m) => onDeleteMessage?.(m)}
        />
      )}

      {/* 经典三栏联系人毛玻璃右键菜单 */}
      {contactCtxMenu && (
        <ClassicContactContextMenu
          menu={contactCtxMenu}
          customFolders={customFolders}
          onClose={() => setContactCtxMenu(null)}
          onViewContactMessages={(c) => onViewContactMessages?.(c)}
          onComposeToContact={onComposeToContact}
          onOpenInTelegram={onOpenInTelegram}
          onPrefAction={(sk, act) => onPrefAction?.(sk, act)}
          onToggleFolderMembership={(fid, sk) =>
            onToggleFolderMembership?.(fid, sk)
          }
          onEditFolder={(cf) => onEditFolder?.(cf)}
          onOpenCreateFolder={(sk) => onOpenCreateFolder?.(sk)}
          onMarkSenderRead={(sk) => onMarkSenderRead?.(sk)}
          onCopyText={(text, label) => {
            void copyText(text);
            onCopyToast?.(text, label);
          }}
        />
      )}
    </section>
  );
});
