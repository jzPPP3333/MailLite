import React, {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle, Archive, ArrowLeft, ArrowUpDown, Check, CheckCheck, Clock,
  Columns3, Copy, EyeOff, Folder, FolderPlus, Inbox, KeyRound, Layers, LayoutGrid,
  Link2, ListChecks, Mail, Moon, PanelLeft, PanelLeftOpen, Plus, Radio, Search,
  Settings, SlidersHorizontal, Sparkles, SquarePen, Star, Sun, Trash2, X,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account, type ArchivedSummary, type OTPBotSummary,
  type OverviewCounts, type TGCategoryCounts, type TGCustomFolder,
  type TGListGroupSortMode,
} from '../../api/client';
import { getProviderDotColor } from '../../components/ProviderBadge';
import { startOTPRadar } from '../../utils/otpRadarBus';
import { UpdateModal } from '../../components/UpdateModal';
import { IS_LITE_EDITION } from '../../edition';

const LazyMailAliasPopover = IS_LITE_EDITION
  ? React.lazy(() =>
      import('../../components/OTPWaitingRadarBar').then((m) => ({
        default: m.MailAliasPopover,
      }))
    )
  : null;
import { usePrivacyMask } from '../../hooks/usePrivacyMask';
import { useUpdateAvailability } from '../../hooks/useUpdateAvailability';
import { useI18n } from '../../i18n';
import type { ThemeMode } from '../../theme';
import { parseAccountConnectionError } from '../../utils/accountError';
import { triggerMicroFeedback } from '../../utils/animeMotion';
import {
  PANE_TRANSITION_SETTLED_EVENT,
  isPaneTransitioning,
} from '../../utils/paneMotionCoordinator';
import {
  TG_DISMISSED_OTP_PILL_ID_KEY,
  computeOTPPillExpireDelayMs,
  shouldShowDynamicOTPPill,
} from '../../utils/tgPinnedStripState';
import { formatAccountCompactLabel } from '../../utils/tgViewSwitchState';
import {
  TG_ORBIT_NUM_ARM_MS,
  TG_ORBIT_SETTLE_HOLD_MS,
  computeOrbitSettleDelayMs,
  estimateRefreshDigitWidthPx,
} from '../../utils/tgRefreshOrbit';
import {
  formatUpdateBadgeHint,
  formatUpdateShortLabel,
} from '../../utils/updateAvailability';
import type { TGFolderFilter, TGViewMode } from '../TelegramChatList';
import {
  OpticalMailboxCapsule,
  useMagneticMenuTrack,
  type OpticalCapsuleVisual,
} from '../OpticalMailboxCapsule';
import {
  QUICK_SEARCH_CHIPS,
  hasSearchOperatorToken,
  parseActiveSearchChips,
  pushRecentSearch,
  removeSearchToken,
  toggleSearchOperatorToken,
} from '../../utils/searchQuery';
import { renderTGFolderIcon } from '../TelegramFolderModal';
import { getFolderColorStyles } from '../tgUtils';

const MAILBOX_ACCENT_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function resolveMailboxAccentColor(raw?: string): string {
  const value = (raw || '').trim();
  return MAILBOX_ACCENT_RE.test(value) ? value : '';
}

interface TelegramChatTopBarProps {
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
  accountGroups?: Record<string, string>;
  counts: OverviewCounts;
  triageBadgeCount: number;
  searchQuery: string;
  searchError?: string | null;
  searchTotal?: number;
  searchLoading?: boolean;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  syncingAll: boolean;
  sseConnected: boolean;
  themeMode: ThemeMode;
  canShowPinnedStrip?: boolean;
  pinnedStripCollapsed?: boolean;
  pinnedStripToggleTitle?: string;
  otpBot?: OTPBotSummary;
  pinnedPreviewDots?: Array<{ gradient: string; pulse?: boolean }>;
  desktopCollapsed?: boolean;
  /** 当外层容器已将常驻收合锚点按钮提升至磨砂雾面层之上时隐藏内部重复锚点 */
  hideCollapseAnchor?: boolean;
  onTogglePinnedStrip?: () => void;
  onToggleSidebar?: () => void;
  onExpandSidebar?: () => void;
  onChangeViewMode: (mode: TGViewMode) => void;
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
  onMarkAllChatsRead?: () => void | Promise<unknown>;
  markingAllChatsRead?: boolean;
  onOpenCompose: () => void;
  onSyncAll: () => void | Promise<unknown>;
  onSyncAccount?: (id: number) => void | Promise<unknown>;
  onOpenAddAccount: () => void;
  onOpenShareLinks?: () => void;
  onEditAccount?: (acc: Account) => void;
  onOpenSettings: () => void;
  onOpenUpdates?: () => void;
  onSetThemeMode: (mode: ThemeMode) => void;
  onSwitchClassic: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}

export const TelegramChatTopBar: React.FC<TelegramChatTopBarProps> = React.memo((props) => {
  const {
    viewMode, categoryCounts, folder, customFolders, activeFolderId,
    groupSortMode, viewingArchived, archived, accountScopeId, accounts, accountGroups, counts,
    triageBadgeCount, searchQuery, searchError = null, searchTotal = 0, searchLoading = false, searchInputRef, syncingAll, sseConnected,
    themeMode, canShowPinnedStrip = false, pinnedStripCollapsed = true,
    pinnedStripToggleTitle, otpBot, pinnedPreviewDots, desktopCollapsed = false,
    hideCollapseAnchor = false,
    onTogglePinnedStrip, onToggleSidebar, onExpandSidebar, onChangeViewMode,
    onChangeFolder, onChangeActiveFolder, onChangeGroupSortMode,
    onOpenCreateFolder, onEditFolder, onReorderFolders, onToggleArchivedView,
    onChangeAccountScope, onSearchChange, onSearchEnterFirst, onOpenPalette,
    onOpenTriage, onRefreshTriage, onOpenCompose, onSyncAll, onSyncAccount,
    onMarkAllChatsRead, markingAllChatsRead = false,
    onOpenAddAccount, onOpenShareLinks, onEditAccount, onOpenSettings, onOpenUpdates, onSetThemeMode,
    onSwitchClassic,
  } = props;

  const { tr, lang, isEn, setLang } = useI18n();
  const { enabled: privacyEnabled, toggleEnabled: togglePrivacyEnabled } =
    usePrivacyMask();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const updateShortLabel = formatUpdateShortLabel(updateState, tr);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [mailboxMenuOpen, setMailboxMenuOpen] = useState(false);
  const [mailboxQuery, setMailboxQuery] = useState('');
  const normalizedMailboxQuery = mailboxQuery.trim().toLowerCase();
  const showMailboxFilter = accounts.length >= 8;
  useEffect(() => {
    if (!mailboxMenuOpen) setMailboxQuery('');
  }, [mailboxMenuOpen]);
  const [localAccountGroups, setLocalAccountGroups] = useState<Record<string, string>>({});
  const [selectedMailboxGroup, setSelectedMailboxGroup] = useState<string>('all');

  useEffect(() => {
    if (!IS_LITE_EDITION || accountGroups) return;
    let cancelled = false;
    const loadGroups = () => {
      api
        .getSettings()
        .then((res) => {
          if (!cancelled) setLocalAccountGroups(res.settings.account_groups || {});
        })
        .catch(() => {});
    };
    loadGroups();
    const onChanged = () => loadGroups();
    window.addEventListener('mh:account-groups-changed', onChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('mh:account-groups-changed', onChanged);
    };
  }, [accountGroups]);

  const effectiveAccountGroups = accountGroups ?? localAccountGroups;
  const mailboxGroupNames = React.useMemo(() => {
    if (!IS_LITE_EDITION) return [];
    const seen: string[] = [];
    for (const acc of accounts) {
      const g = (effectiveAccountGroups[String(acc.id)] || '').trim();
      if (g && !seen.includes(g)) seen.push(g);
    }
    return seen;
  }, [accounts, effectiveAccountGroups]);
  const hasUngroupedMailboxes = React.useMemo(
    () =>
      IS_LITE_EDITION &&
      accounts.some((acc) => !(effectiveAccountGroups[String(acc.id)] || '').trim()),
    [accounts, effectiveAccountGroups]
  );
  const hasAnyMailboxGroup = IS_LITE_EDITION && mailboxGroupNames.length > 0;
  const mailboxGroupKeys = React.useMemo(() => {
    if (!IS_LITE_EDITION) return ['all'];
    const keys = ['all', ...mailboxGroupNames];
    if (hasUngroupedMailboxes) keys.push('__ungrouped__');
    return keys;
  }, [mailboxGroupNames, hasUngroupedMailboxes]);
  // 分组被清空/重命名后旧选择回退到“全部”，避免邮箱切换条空白且没有激活芯片
  const effectiveMailboxGroup = mailboxGroupKeys.includes(selectedMailboxGroup)
    ? selectedMailboxGroup
    : 'all';
  const filteredMailboxAccounts = React.useMemo(() => {
    let list = accounts;
    if (IS_LITE_EDITION && hasAnyMailboxGroup && effectiveMailboxGroup !== 'all') {
      if (effectiveMailboxGroup === '__ungrouped__') {
        list = list.filter((acc) => !(effectiveAccountGroups[String(acc.id)] || '').trim());
      } else {
        list = list.filter(
          (acc) => (effectiveAccountGroups[String(acc.id)] || '').trim() === effectiveMailboxGroup
        );
      }
    }
    if (!normalizedMailboxQuery) return list;
    return list.filter((acc) => {
      const haystack = [acc.email, acc.display_name, acc.group_name, acc.provider];
      return haystack.some((field) =>
        (field || '').toLowerCase().includes(normalizedMailboxQuery)
      );
    });
  }, [accounts, effectiveAccountGroups, hasAnyMailboxGroup, effectiveMailboxGroup, normalizedMailboxQuery]);
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [tgLocalSearch, setTgLocalSearch] = useState(searchQuery);
  const tgSearchComposingRef = useRef(false);
  useEffect(() => {
    if (!tgSearchComposingRef.current) {
      setTgLocalSearch(searchQuery);
    }
  }, [searchQuery]);
  useEffect(() => {
    const onFocusTGSearch = () => {
      setSearchOpen(true);
      window.setTimeout(() => {
        searchInputRef?.current?.focus();
        searchInputRef?.current?.select();
      }, 24);
    };
    window.addEventListener('maillite:focus-tg-search', onFocusTGSearch);
    return () =>
      window.removeEventListener('maillite:focus-tg-search', onFocusTGSearch);
  }, [searchInputRef]);
  const activeTGSearchChips = useMemo(
    () => parseActiveSearchChips(searchQuery),
    [searchQuery]
  );
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [draggingFolderId, setDraggingFolderId] = useState<number | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<number | null>(null);
  const [refreshPhase, setRefreshPhase] = useState<'idle' | 'syncing' | 'settling'>('idle');
  const [refreshNumArmed, setRefreshNumArmed] = useState(false);
  const [localClickSyncing, setLocalClickSyncing] = useState(false);
  const [numWidthPx, setNumWidthPx] = useState<number>(() =>
    estimateRefreshDigitWidthPx(accounts.length)
  );
  const cometGradId = `tgCometGrad-${useId().replace(/:/g, '')}`;
  const numMeasureRef = useRef<HTMLSpanElement | null>(null);
  const spinStartedAtRef = useRef<number>(0);
  const numArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spinSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleDoneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevEffectiveSyncingRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const foldersScrollRef = useRef<HTMLDivElement | null>(null);
  const chatMenuRef = useRef<HTMLDivElement | null>(null);
  const mailboxMenuRef = useRef<HTMLDivElement | null>(null);
  const appMenuRef = useRef<HTMLDivElement | null>(null);
  const [foldersFadeRight, setFoldersFadeRight] = useState(false);
  const mailboxTrack = useMagneticMenuTrack(
    mailboxMenuOpen,
    `${viewMode}:${accountScopeId}:${accounts.length}`
  );

  // 右上角灵动岛胶囊：仅在 15 分钟新鲜窗口内的新验证码激活为一键复制胶囊，复制或满 15 分钟自动液态收回
  const [dismissedOtpId, setDismissedOtpId] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(TG_DISMISSED_OTP_PILL_ID_KEY);
      const parsed = Number(raw || 0);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      return 0;
    }
  });
  const [otpCopied, setOtpCopied] = useState(false);
  const [otpPillArmed, setOtpPillArmed] = useState(false);
  const [otpNowMs, setOtpNowMs] = useState<number>(() => Date.now());
  const prevOtpMsgIdRef = useRef<number>(otpBot?.last_message_id || 0);
  const otpCopyDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copiedMailboxId, setCopiedMailboxId] = useState<number | null>(null);
  const copiedMailboxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [aliasPopover, setAliasPopover] = useState<{
    account: Account;
    rect: DOMRect;
  } | null>(null);

  useEffect(
    () => () => {
      if (copiedMailboxTimerRef.current) {
        clearTimeout(copiedMailboxTimerRef.current);
      }
    },
    []
  );

  const handleCopyMailboxAndRadar = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, acc: Account) => {
      if (!IS_LITE_EDITION) return;
      e.stopPropagation();
      e.preventDefault();
      void copyText(acc.email);
      startOTPRadar({
        accountId: acc.id,
        targetAddress: acc.email,
        accountEmail: acc.email,
      });
      setCopiedMailboxId(acc.id);
      if (copiedMailboxTimerRef.current) {
        clearTimeout(copiedMailboxTimerRef.current);
      }
      copiedMailboxTimerRef.current = setTimeout(() => {
        setCopiedMailboxId((prev) => (prev === acc.id ? null : prev));
        copiedMailboxTimerRef.current = null;
      }, 1600);
    },
    []
  );

  const handleToggleAliasPopover = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, acc: Account) => {
      if (!IS_LITE_EDITION) return;
      e.stopPropagation();
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      setAliasPopover((prev) =>
        prev?.account.id === acc.id ? null : { account: acc, rect }
      );
    },
    []
  );

  const persistDismissedOtpId = useCallback((id: number) => {
    setDismissedOtpId(id);
    try {
      localStorage.setItem(TG_DISMISSED_OTP_PILL_ID_KEY, String(id));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    return () => {
      if (otpCopyDismissTimerRef.current) clearTimeout(otpCopyDismissTimerRef.current);
    };
  }, []);

  // 首帧挂载 380ms 后再允许 15 分钟内的新鲜验证码丝滑膨胀出来，避免静态进页瞬间失去液态变形过程
  useEffect(() => {
    const t = setTimeout(() => {
      setOtpNowMs(Date.now());
      setOtpPillArmed(true);
    }, 380);
    return () => clearTimeout(t);
  }, []);

  // 监测运行期新验证码变化：刷新当前判定时钟并重置上一条的复制过渡态
  useEffect(() => {
    setOtpNowMs(Date.now());
    const curId = otpBot?.last_message_id || 0;
    const prevId = prevOtpMsgIdRef.current;
    prevOtpMsgIdRef.current = curId;
    if (curId > 0 && curId !== prevId && otpBot?.last_otp_code?.trim()) {
      if (otpCopyDismissTimerRef.current) {
        clearTimeout(otpCopyDismissTimerRef.current);
        otpCopyDismissTimerRef.current = null;
      }
      setOtpCopied(false);
    }
  }, [otpBot?.last_message_id, otpBot?.last_otp_code, otpBot?.last_received_at]);

  const rawOtpCode = (otpBot?.last_otp_code || '').trim();
  const rawOtpMsgId = otpBot?.last_message_id || 0;
  const rawOtpReceivedAt = otpBot?.last_received_at || '';
  const evalOtpNowMs = Math.max(otpNowMs, Date.now());
  const isOtpIslandActive =
    otpPillArmed &&
    shouldShowDynamicOTPPill({
      lastMessageId: rawOtpMsgId,
      lastOtpCode: rawOtpCode,
      unreadCount: otpBot?.unread_count || 0,
      lastReceivedAt: rawOtpReceivedAt,
      dismissedMessageId: dismissedOtpId,
      pinnedStripCollapsed,
      nowMs: evalOtpNowMs,
    });

  // 15 分钟新鲜窗口到期准点缩回三圆点置顶切换按钮（仅在胶囊激活期间挂单次定时器，零常驻轮询开销）
  useEffect(() => {
    if (!isOtpIslandActive) return;
    const delayMs = computeOTPPillExpireDelayMs(rawOtpReceivedAt, Date.now());
    if (delayMs <= 0) {
      setOtpNowMs(Date.now());
      return;
    }
    const timer = setTimeout(() => {
      setOtpNowMs(Date.now());
    }, delayMs);
    return () => clearTimeout(timer);
  }, [isOtpIslandActive, rawOtpMsgId, rawOtpReceivedAt]);

  const handleCopyIslandOTP = async () => {
    if (!rawOtpCode) return;
    await copyText(rawOtpCode);
    setOtpCopied(true);
    if (otpCopyDismissTimerRef.current) clearTimeout(otpCopyDismissTimerRef.current);
    const targetId = rawOtpMsgId;
    otpCopyDismissTimerRef.current = setTimeout(() => {
      otpCopyDismissTimerRef.current = null;
      setOtpCopied(false);
      if (targetId > 0) persistDismissedOtpId(targetId);
    }, 1050);
  };

  const updateFoldersFade = useCallback(() => {
    const el = foldersScrollRef.current;
    if (!el) {
      setFoldersFadeRight(false);
      return;
    }
    setFoldersFadeRight(el.scrollWidth - el.scrollLeft - el.clientWidth > 2);
  }, []);

  useEffect(() => {
    const el = foldersScrollRef.current;
    if (!el) {
      updateFoldersFade();
      return;
    }
    // 首次溢出检测交给 ResizeObserver 首轮回调（浏览器完成布局后），避免挂载瞬间读取 scrollWidth 强制整树回流
    if (typeof ResizeObserver === 'undefined') {
      updateFoldersFade();
      return;
    }
    let pendingAfterPane = false;
    const onSettled = () => {
      if (!pendingAfterPane) return;
      pendingAfterPane = false;
      updateFoldersFade();
    };
    window.addEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
    const ro = new ResizeObserver(() => {
      if (isPaneTransitioning()) {
        pendingAfterPane = true;
        return;
      }
      updateFoldersFade();
    });
    ro.observe(el);
    return () => {
      window.removeEventListener(PANE_TRANSITION_SETTLED_EVENT, onSettled);
      ro.disconnect();
    };
  }, [updateFoldersFade, viewMode, customFolders.length]);

  useEffect(() => {
    const handleForceClose = () => {
      setChatMenuOpen((v) => (v ? false : v));
      setMailboxMenuOpen((v) => (v ? false : v));
      setAppMenuOpen((v) => (v ? false : v));
      if (!searchQuery) setSearchOpen((v) => (v ? false : v));
    };
    window.addEventListener('mh:close-tg-topbar-menus', handleForceClose);
    return () =>
      window.removeEventListener('mh:close-tg-topbar-menus', handleForceClose);
  }, [searchQuery]);

  useEffect(() => {
    if (!desktopCollapsed) return;
    setChatMenuOpen((v) => (v ? false : v));
    setMailboxMenuOpen((v) => (v ? false : v));
    setAppMenuOpen((v) => (v ? false : v));
    if (!searchQuery) {
      setSearchOpen((v) => (v ? false : v));
    }
  }, [desktopCollapsed, searchQuery]);

  const anyTopbarMenuOpen = chatMenuOpen || mailboxMenuOpen || appMenuOpen;

  useEffect(() => {
    if (!anyTopbarMenuOpen) return;
    const shellEl =
      chatMenuRef.current?.closest<HTMLElement>('.tg-left-pane-shell') ??
      appMenuRef.current?.closest<HTMLElement>('.tg-left-pane-shell') ??
      mailboxMenuRef.current?.closest<HTMLElement>('.tg-left-pane-shell');
    shellEl?.setAttribute('data-topbar-menu-open', '1');
    const closeMenus = () => {
      setChatMenuOpen(false);
      setMailboxMenuOpen(false);
      setAppMenuOpen(false);
    };
    const handleScroll = (e: Event) => {
      const target = e.target;
      if (
        target instanceof Node &&
        (chatMenuRef.current?.contains(target) ||
          mailboxMenuRef.current?.contains(target) ||
          appMenuRef.current?.contains(target))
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
      shellEl?.removeAttribute('data-topbar-menu-open');
      window.removeEventListener('click', closeMenus);
      window.removeEventListener('contextmenu', closeMenus);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [anyTopbarMenuOpen]);

  const fullSyncingAcc = accounts.find((a) => a.syncing_full);
  const hasAnyAccountError = accounts.some(
    (a) => a.status === 'error' && Boolean(a.last_error)
  );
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
    {
      key: 'spam',
      label: tr('垃圾箱', 'Spam'),
      badge: scopedAccount ? 0 : counts.spam || 0,
      icon: <Trash2 className="w-3.5 h-3.5" />,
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

  const hasNonDefaultChatFilter =
    viewMode === 'channel' ||
    activeFolderId > 0 ||
    folder !== 'all' ||
    groupSortMode !== 'time';

  // 顶栏「邮箱 × 聊天」融合主标题：平时采用状态计数微徽章 [● N] + 邮箱，激活筛选/异常态时展示对应标题
  const isDefaultMailboxTrigger =
    sseConnected && !fullSyncingAcc && !hasNonDefaultChatFilter;

  const topTriggerLabel = (() => {
    if (!sseConnected) return tr('重连中', 'Reconnecting');
    if (fullSyncingAcc) {
      return tr(
        `回填 ${fullSyncingAcc.sync_synced || 0}/${fullSyncingAcc.sync_total || '?'}`,
        `Sync ${fullSyncingAcc.sync_synced || 0}/${fullSyncingAcc.sync_total || '?'}`
      );
    }
    if (viewMode === 'channel') return tr('邮箱频道', 'Channels');
    if (activeCustomFolder) return activeCustomFolder.name;
    if (folder === 'unread') return tr('未读', 'Unread');
    if (folder === 'otp') return tr('验证码', 'OTP');
    if (folder === 'starred') return tr('已加星标', 'Starred');
    if (folder === 'spam') return tr('垃圾箱', 'Spam');
    if (groupSortMode === 'scene') return tr('智能场景', 'Scenes');
    if (groupSortMode === 'volume') return tr('往来频次', 'Top Volume');
    if (groupSortMode === 'unread_first') return tr('未读优先', 'Unread First');
    return tr('邮箱', 'Boxes');
  })();

  const statusDotCls = !sseConnected
    ? 'bg-amber-400 animate-pulse shadow-[0_0_0_2.5px_rgba(251,191,36,0.24)]'
    : hasAnyAccountError
    ? 'bg-rose-500 shadow-[0_0_0_2.5px_rgba(244,63,94,0.22)]'
    : 'bg-emerald-500 shadow-[0_0_0_2.5px_rgba(16,185,129,0.22)]';

  const isTriggerSyncing =
    syncingAll || Boolean(scopedAccount && scopedAccount.status === 'syncing');
  const effectiveSyncing = localClickSyncing || isTriggerSyncing;

  const nowTimestamp = () =>
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

  const beginOrbitSpin = useCallback(() => {
    if (spinSettleTimerRef.current) {
      clearTimeout(spinSettleTimerRef.current);
      spinSettleTimerRef.current = null;
    }
    if (settleDoneTimerRef.current) {
      clearTimeout(settleDoneTimerRef.current);
      settleDoneTimerRef.current = null;
    }
    if (numArmTimerRef.current) {
      clearTimeout(numArmTimerRef.current);
      numArmTimerRef.current = null;
    }
    spinStartedAtRef.current = nowTimestamp();
    setRefreshNumArmed(false);
    setRefreshPhase('syncing');
    numArmTimerRef.current = setTimeout(() => {
      numArmTimerRef.current = null;
      if (mountedRef.current) {
        setRefreshNumArmed(true);
      }
    }, TG_ORBIT_NUM_ARM_MS);
  }, []);

  // 测量精确数字像素宽度供胶囊 width 线性插值，避免 max-width 空转死区与首帧闪烁
  // 数字宽度改由 ResizeObserver 在浏览器完成布局后回报（首次 observe 自动触发一次），
  // 避免在 commit 阶段或首帧 rAF 里同步读取 offsetWidth 触发整棵会话列表的强制同步布局
  useLayoutEffect(() => {
    const applyEstimated = () => {
      const estimated = estimateRefreshDigitWidthPx(accounts.length);
      setNumWidthPx((prev) => (Math.abs(prev - estimated) > 0.2 ? estimated : prev));
    };
    const el = numMeasureRef.current;
    if (!isDefaultMailboxTrigger || !el) {
      applyEstimated();
      return;
    }
    const measure = () => {
      const w = el.offsetWidth;
      if (w > 0) {
        const measured = Math.round(w * 2) / 2;
        setNumWidthPx((prev) => (Math.abs(prev - measured) > 0.2 ? measured : prev));
      } else {
        applyEstimated();
      }
    };
    if (typeof ResizeObserver === 'undefined') {
      const raf = window.requestAnimationFrame(measure);
      return () => window.cancelAnimationFrame(raf);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [accounts.length, isDefaultMailboxTrigger]);

  // 融合刷新徽章状态机：整圈相位对齐后再进入 settling，在 3 点钟切点顺时针追收弧线并无断帧滑落回 [● N]
  useEffect(() => {
    const startSettling = () => {
      if (!mountedRef.current) return;
      if (numArmTimerRef.current) {
        clearTimeout(numArmTimerRef.current);
        numArmTimerRef.current = null;
      }
      setRefreshNumArmed(true);
      setRefreshPhase('settling');
      if (settleDoneTimerRef.current) clearTimeout(settleDoneTimerRef.current);
      settleDoneTimerRef.current = setTimeout(() => {
        settleDoneTimerRef.current = null;
        if (!mountedRef.current) return;
        setRefreshPhase('idle');
        setRefreshNumArmed(false);
      }, TG_ORBIT_SETTLE_HOLD_MS);
    };

    if (effectiveSyncing) {
      if (!prevEffectiveSyncingRef.current && refreshPhase !== 'syncing') {
        beginOrbitSpin();
      } else {
        if (spinSettleTimerRef.current) {
          clearTimeout(spinSettleTimerRef.current);
          spinSettleTimerRef.current = null;
        }
        if (settleDoneTimerRef.current) {
          clearTimeout(settleDoneTimerRef.current);
          settleDoneTimerRef.current = null;
        }
      }
    } else if (prevEffectiveSyncingRef.current) {
      const elapsed = Math.max(0, nowTimestamp() - spinStartedAtRef.current);
      const delayMs = computeOrbitSettleDelayMs(elapsed);
      if (spinSettleTimerRef.current) clearTimeout(spinSettleTimerRef.current);
      if (delayMs > 0) {
        spinSettleTimerRef.current = setTimeout(() => {
          spinSettleTimerRef.current = null;
          startSettling();
        }, delayMs);
      } else {
        startSettling();
      }
    }
    prevEffectiveSyncingRef.current = effectiveSyncing;
  }, [effectiveSyncing, refreshPhase, beginOrbitSpin]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (numArmTimerRef.current) clearTimeout(numArmTimerRef.current);
      if (spinSettleTimerRef.current) clearTimeout(spinSettleTimerRef.current);
      if (settleDoneTimerRef.current) clearTimeout(settleDoneTimerRef.current);
    };
  }, []);

  const showInlineSearch = searchOpen || Boolean(searchQuery);
  const showSecondControlBar = !viewingArchived;

  const toggleChatMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (accounts.length === 0) {
      onOpenAddAccount();
      return;
    }
    setAppMenuOpen(false);
    setMailboxMenuOpen(false);
    setChatMenuOpen((prev) => !prev);
  };

  const handleRefreshClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (accounts.length === 0) {
      onOpenAddAccount();
      return;
    }
    if (effectiveSyncing || refreshPhase === 'syncing') return;
    beginOrbitSpin();
    setLocalClickSyncing(true);
    const syncTask =
      scopedAccount && onSyncAccount
        ? onSyncAccount(scopedAccount.id)
        : onSyncAll();
    Promise.resolve(syncTask)
      .catch(() => undefined)
      .finally(() => {
        if (!mountedRef.current) return;
        if (
          typeof window !== 'undefined' &&
          typeof window.requestAnimationFrame === 'function'
        ) {
          window.requestAnimationFrame(() => {
            if (mountedRef.current) setLocalClickSyncing(false);
          });
        } else {
          setLocalClickSyncing(false);
        }
      });
  };

  const scopedAccountLabel = scopedAccount
    ? formatAccountCompactLabel(scopedAccount, accounts) || scopedAccount.email
    : '';
  const scopedAccountDotCls = scopedAccount
    ? scopedAccount.status === 'error'
      ? 'bg-rose-500'
      : getProviderDotColor(scopedAccount.provider)
    : '';

  // 一键全部已读的作用范围说明与当前范围未读数（与 TelegramApp.handleMarkAllChatsRead 的后端范围保持一致）
  const markAllReadScopeHint = (() => {
    const scopeParts: string[] = [];
    if (scopedAccount) {
      scopeParts.push(scopedAccountLabel || scopedAccount.email);
    }
    if (
      viewMode === 'sender' &&
      !viewingArchived &&
      activeFolderId > 0 &&
      activeCustomFolder
    ) {
      scopeParts.push(activeCustomFolder.name);
    }
    if (folder === 'otp') {
      scopeParts.push(tr('验证码', 'OTP'));
    } else if (folder === 'starred') {
      scopeParts.push(tr('已加星标', 'Starred'));
    } else if (folder === 'spam') {
      scopeParts.push(tr('垃圾箱', 'Spam'));
    }
    if (scopeParts.length > 0) return scopeParts.join(' · ');
    return tr('全部邮箱', 'All Boxes');
  })();
  const markAllReadScopeUnread = (() => {
    if (searchQuery.trim()) return 0;
    if (
      viewMode === 'sender' &&
      !viewingArchived &&
      activeFolderId > 0 &&
      activeCustomFolder
    ) {
      if (scopedAccount || folder === 'otp' || folder === 'starred' || folder === 'spam') return 0;
      return activeCustomFolder.unread_count || 0;
    }
    if (folder === 'otp') return scopedAccount ? 0 : otpBot?.unread_count || 0;
    if (folder === 'starred') return 0;
    if (folder === 'spam') return scopedAccount ? 0 : counts.spam_unread || 0;
    return scopedAccount ? scopedAccount.unread_count || 0 : counts.unread;
  })();
  const mailboxCapsuleVisual: OpticalCapsuleVisual = React.useMemo(
    () =>
      scopedAccount
        ? {
            key: `acc:${scopedAccount.id}:${folder === 'unread' ? 'u' : 'a'}:${
              isEn ? 'en' : 'zh'
            }`,
            icon: (
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${scopedAccountDotCls}`}
              />
            ),
            label: scopedAccountLabel,
            suffix:
              folder === 'unread'
                ? `· ${tr('未读', 'Unread')}`
                : undefined,
          }
        : {
            key: `all:${isEn ? 'en' : 'zh'}`,
            icon: <Inbox className="w-3 h-3 shrink-0" />,
            label: tr('全部邮箱', 'All Boxes'),
            showErrorDot: hasAnyAccountError,
          },
    [
      scopedAccount,
      scopedAccountDotCls,
      scopedAccountLabel,
      folder,
      isEn,
      tr,
      hasAnyAccountError,
    ]
  );

  const hasSidebarToggle = Boolean(onToggleSidebar || onExpandSidebar);
  const hasPinnedIsland = Boolean(canShowPinnedStrip && onTogglePinnedStrip);
  const isStripOpen = !pinnedStripCollapsed;
  const islandMode: 'otp' | 'card' | 'dots' = isOtpIslandActive
    ? 'otp'
    : isStripOpen
    ? 'card'
    : 'dots';
  const yieldClassicForOtp = hasPinnedIsland && islandMode === 'otp';

  return (
    <div
      data-topbar-menu-open={anyTopbarMenuOpen ? '1' : undefined}
      className="tg-topbar-root relative z-35 border-b border-black/[0.08] dark:border-white/[0.09] shrink-0"
    >
      {/* 单颗常驻锚定收合按钮：随左栏右边缘同步连续滑行至窄轨居中位（macOS 桌面非全屏窗口态滑落至交通灯正下方），消除按钮闪断 */}
      {hasSidebarToggle && !hideCollapseAnchor && (
        <button
          type="button"
          data-tg-sidebar-toggle="1"
          onClick={(e) => {
            e.stopPropagation();
            setChatMenuOpen(false);
            setMailboxMenuOpen(false);
            setAppMenuOpen(false);
            if (!searchQuery) setSearchOpen(false);
            if (desktopCollapsed) {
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
          {desktopCollapsed ? (
            <PanelLeftOpen className="w-3.5 h-3.5" />
          ) : (
            <PanelLeft className="w-3.5 h-3.5" />
          )}
          {desktopCollapsed && updateState.hasUpdate && (
            <span
              aria-hidden="true"
              data-update-dot="1"
              className="pointer-events-none absolute top-0.5 right-0.5 w-2 h-2 rounded-full bg-tg-accent dark:bg-tg-accent-soft ring-[1.5px] ring-white dark:ring-tg-panel"
            />
          )}
        </button>
      )}

      {/* 第一行：54px (h-13.5) 顶栏，左侧「邮箱 × 聊天」点击开聊天功能表 + 右侧紧贴刷新按钮 */}
      <div className="h-13.5 px-3 flex items-center justify-between gap-2 shrink-0 desktop-tg-topbar desktop-drag-region">
        <div
          aria-hidden={desktopCollapsed || undefined}
          inert={desktopCollapsed || undefined}
          data-topbar-menu-open={anyTopbarMenuOpen ? '1' : undefined}
          className={`tg-top-collapsible-row relative z-20 flex items-center justify-between gap-2 w-full min-w-0 ${
            hasSidebarToggle ? 'md:pr-[34px]' : ''
          }`}
        >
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
          <div className="flex items-center gap-0.5 min-w-0 relative">
            {/* 融合胶囊：左侧 [● 2] 点击即刷新（绿点居心 + 数字弯成 270° 圆弧与 4 点环绕旋转 + 完成 ✓），右侧「邮箱」开聊天功能表 */}
            <div
              className={`inline-flex items-center gap-0.5 -ml-1 rounded-full transition-colors min-w-0 ${
                chatMenuOpen || hasNonDefaultChatFilter
                  ? 'bg-tg-accent/12 dark:bg-white/[0.12]'
                  : 'bg-transparent'
              }`}
            >
              <button
                type="button"
                data-tg-sync-trigger="1"
                data-rf-state={refreshPhase}
                data-rf-armed={refreshNumArmed ? '1' : '0'}
                data-compact={isDefaultMailboxTrigger ? '0' : '1'}
                style={
                  {
                    '--tg-sync-num-w': `${numWidthPx}px`,
                  } as React.CSSProperties
                }
                onClick={handleRefreshClick}
                title={
                  accounts.length === 0
                    ? tr('尚未添加邮箱 · 点击立即添加', 'No mailbox yet · Click to add')
                    : refreshPhase === 'syncing'
                    ? tr('正在同步邮箱...', 'Syncing mailboxes...')
                    : scopedAccount
                    ? tr(`点击刷新同步 ${scopedAccountLabel}`, `Click to sync ${scopedAccountLabel}`)
                    : tr('点击同步全部邮箱', 'Click to sync all mailboxes')
                }
                aria-label={tr('刷新同步', 'Sync now')}
                className={`tg-count-sync-btn inline-flex items-center shrink-0 tabular-nums cursor-pointer active:scale-[0.92] ${
                  refreshPhase === 'syncing'
                    ? !sseConnected
                      ? 'bg-amber-500/12 text-amber-500 dark:bg-amber-400/16 dark:text-amber-300'
                      : hasAnyAccountError
                      ? 'bg-rose-500/12 text-rose-500 dark:bg-rose-400/16 dark:text-rose-400'
                      : 'bg-black/[0.045] text-[#1d1d1f] dark:bg-white/[0.085] dark:text-white'
                    : isDefaultMailboxTrigger
                    ? chatMenuOpen
                      ? 'bg-white/92 text-tg-accent-ink shadow-[0_0_0_0.5px_rgba(18,115,222,0.18),0_1px_2px_rgba(0,0,0,0.05)] dark:bg-white/[0.18] dark:text-white dark:shadow-none'
                      : 'bg-white hover:bg-[#f8f9fb] text-[#1d1d1f] shadow-[0_0_0_0.5px_rgba(0,0,0,0.10),0_1px_2px_rgba(0,0,0,0.05)] dark:bg-white/[0.13] dark:hover:bg-white/[0.18] dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09)]'
                    : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09] text-[#1d1d1f] dark:text-white'
                }`}
              >
                {/* 左侧固定 26×26 同心舞台：绿点死锁圆心 (13,13)，HTML 硬件合成转子包裹渐变彗星单弧匀速旋转 */}
                <span className="tg-count-orbit-stage" aria-hidden="true">
                  <span
                    className={`tg-count-sync-dot rounded-full ${
                      isDefaultMailboxTrigger ? 'w-1.5 h-1.5' : 'w-2 h-2'
                    } ${statusDotCls}`}
                  />
                  <span className="tg-count-orbit-rotor">
                    <svg
                      data-google-cycle={sseConnected && !hasAnyAccountError ? '1' : '0'}
                      className={`tg-count-orbit-svg ${
                        !sseConnected
                          ? 'text-amber-500 dark:text-amber-300'
                          : hasAnyAccountError
                          ? 'text-rose-500 dark:text-rose-400'
                          : 'text-[#4285f4]'
                      }`}
                      viewBox="0 0 26 26"
                    >
                      <defs>
                        <linearGradient id={cometGradId} x1="95%" y1="52%" x2="32%" y2="10%">
                          <stop offset="0%" stopColor="currentColor" stopOpacity="0.16" />
                          <stop offset="52%" stopColor="currentColor" stopOpacity="0.62" />
                          <stop offset="100%" stopColor="currentColor" stopOpacity="1" />
                        </linearGradient>
                      </defs>
                      <path
                        className="tg-count-comet-arc"
                        stroke={`url(#${cometGradId})`}
                        d="M 22.5 13 A 9.5 9.5 0 1 1 9.75 4.07"
                      />
                    </svg>
                  </span>
                </span>
                {/* 邮箱计数数字：点击顺时针入轨，整圈切点处沿单一 GPU transition 顺时针丝滑回落 */}
                {isDefaultMailboxTrigger && (
                  <span
                    ref={numMeasureRef}
                    className="tg-count-sync-num text-[11.5px] font-bold leading-none"
                  >
                    {accounts.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                data-tg-accounts-trigger="1"
                onClick={toggleChatMenu}
                onContextMenu={toggleChatMenu}
                title={
                  accounts.length === 0
                    ? tr('尚未添加邮箱 · 点击立即添加', 'No mailbox yet · Click to add')
                    : tr(
                        '点击打开聊天功能表（分类、筛选、排序与文件夹）',
                        'Open chat filters, categories, sorting & folders'
                      )
                }
                className={`inline-flex items-center px-2 py-1 rounded-full text-[12.5px] font-semibold transition-all duration-150 active:scale-[0.97] cursor-pointer min-w-0 tabular-nums ${
                  chatMenuOpen || hasNonDefaultChatFilter
                    ? 'text-tg-accent-ink dark:text-white'
                    : 'hover:bg-black/[0.05] dark:hover:bg-white/[0.07] text-[#1d1d1f] dark:text-tg-text'
                }`}
              >
                <span className="truncate">{topTriggerLabel}</span>
              </button>
            </div>

            {hasNonDefaultChatFilter && (
              <button
                type="button"
                onClick={() => {
                  onChangeViewMode('sender');
                  onChangeFolder('all');
                  onChangeActiveFolder(0);
                  onChangeGroupSortMode('time');
                }}
                title={tr('清除筛选，恢复全部聊天', 'Reset chat filters')}
                aria-label={tr('清除筛选', 'Reset filters')}
                className="w-5 h-5 rounded-full bg-black/[0.06] hover:bg-black/[0.12] dark:bg-white/[0.1] dark:hover:bg-white/[0.18] text-[#6e6e73] dark:text-tg-muted flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            )}

            {/* 聊天功能表浮层（2A 双向 GPU 锚点弹簧弹出，支持连点无缝折返） */}
            {accounts.length > 0 && (
              <div
                ref={chatMenuRef}
                role="menu"
                data-menu-open={chatMenuOpen ? '1' : '0'}
                aria-hidden={!chatMenuOpen}
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-9 z-50 w-[264px] max-w-[88vw] max-h-[78vh] overflow-y-auto p-1.5 rounded-2xl tg-mac-menu tg-menu-spring text-xs text-[#1d1d1f] dark:text-tg-text desktop-no-drag"
              >
                {/* 1. 聊天视图筛选 */}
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
                        setChatMenuOpen(false);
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
                      setChatMenuOpen(false);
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
                    setChatMenuOpen(false);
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

                {/* 3. 排列与场景分组 */}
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
                          setChatMenuOpen(false);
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

                {/* 4. 自定义文件夹 */}
                <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
                <div className="px-2.5 py-0.5 flex items-center justify-between text-[10.5px] font-semibold text-[#8e8e93]">
                  <span>{tr('自定义文件夹', 'Chat Folders')}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setChatMenuOpen(false);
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
                          setChatMenuOpen(false);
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
                          setChatMenuOpen(false);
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
                      setChatMenuOpen(false);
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
        )}

        {/* 右侧圆形动作按钮组（系统功能统一收纳于 App 与功能菜单；邮箱添加/详情归口至「全部邮箱」下拉菜单） */}
        <div className="flex items-center gap-1 shrink-0 relative">
          {/* 1. App 与功能菜单 */}
          <button
            type="button"
            data-tg-app-menu-trigger="1"
            onClick={(e) => {
              e.stopPropagation();
              setChatMenuOpen(false);
              setMailboxMenuOpen(false);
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

          {/* App 与功能下拉面板（同源 2A 双向弹簧弹出，锚点对齐右上角四宫格按钮） */}
          <div
            ref={appMenuRef}
            role="menu"
            data-menu-open={appMenuOpen ? '1' : '0'}
            aria-hidden={!appMenuOpen}
            style={{ '--tg-menu-origin': 'calc(100% - 14px) -6px' } as React.CSSProperties}
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-9 z-50 w-58 p-1.5 rounded-2xl tg-mac-menu tg-menu-spring text-xs text-[#1d1d1f] dark:text-tg-text desktop-no-drag"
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

              {yieldClassicForOtp && onMarkAllChatsRead && (
                <button
                  type="button"
                  disabled={markingAllChatsRead}
                  onClick={() => {
                    setAppMenuOpen(false);
                    void onMarkAllChatsRead();
                  }}
                  className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer disabled:opacity-50"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <CheckCheck className="w-3.5 h-3.5 text-tg-accent" />
                    <span>{tr('一键全部已读', 'Mark All as Read')}</span>
                  </span>
                  {markAllReadScopeUnread > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-tg-accent/14 text-tg-accent-ink dark:bg-white/[0.12] dark:text-tg-accent-soft text-[10px] font-semibold tabular-nums">
                      {markAllReadScopeUnread > 99 ? '99+' : markAllReadScopeUnread}
                    </span>
                  )}
                </button>
              )}

              {accounts.length === 0 && (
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
              )}

              <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

              {/* 外观主题（日间 / 夜间 / 自动跟随系统）与界面语言（中 / EN）合并控制条 */}
              <div
                data-tg-menu-appearance-lang="1"
                className="px-1.5 py-1 flex items-center gap-1.5"
              >
                <div
                  role="group"
                  aria-label={tr('外观主题', 'Appearance')}
                  className="flex-1 min-w-0 grid grid-cols-[1fr_1fr_1.28fr] p-0.5 rounded-[10px] bg-black/[0.045] dark:bg-white/[0.06] ring-1 ring-inset ring-black/[0.04] dark:ring-white/[0.06]"
                >
                  <button
                    type="button"
                    aria-pressed={themeMode === 'light'}
                    title={tr('浅色模式（日间）', 'Light Mode')}
                    aria-label={tr('浅色模式（日间）', 'Light Mode')}
                    onClick={(e) => {
                      triggerMicroFeedback(e.currentTarget, 'theme');
                      onSetThemeMode('light');
                    }}
                    className={`h-[26px] rounded-[8px] flex items-center justify-center transition-all cursor-pointer ${
                      themeMode === 'light'
                        ? 'bg-white dark:bg-white/[0.15] text-amber-500 dark:text-amber-400 shadow-[0_1px_2px_rgba(15,23,42,0.10)]'
                        : 'text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-tg-text'
                    }`}
                  >
                    <Sun className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-pressed={themeMode === 'dark'}
                    title={tr('深色模式（夜间）', 'Dark Mode')}
                    aria-label={tr('深色模式（夜间）', 'Dark Mode')}
                    onClick={(e) => {
                      triggerMicroFeedback(e.currentTarget, 'theme');
                      onSetThemeMode('dark');
                    }}
                    className={`h-[26px] rounded-[8px] flex items-center justify-center transition-all cursor-pointer ${
                      themeMode === 'dark'
                        ? 'bg-white dark:bg-white/[0.15] text-tg-accent dark:text-tg-accent-soft shadow-[0_1px_2px_rgba(15,23,42,0.10)]'
                        : 'text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-tg-text'
                    }`}
                  >
                    <Moon className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-pressed={themeMode === 'system'}
                    title={tr('跟随系统自动切换浅色/深色', 'Match System Appearance')}
                    aria-label={tr('自动（跟随系统）', 'Auto (System)')}
                    onClick={(e) => {
                      triggerMicroFeedback(e.currentTarget, 'theme');
                      onSetThemeMode('system');
                    }}
                    className={`h-[26px] rounded-[8px] flex items-center justify-center text-[11px] font-medium leading-none transition-all cursor-pointer ${
                      themeMode === 'system'
                        ? 'bg-white dark:bg-white/[0.15] text-[#1d1d1f] dark:text-white shadow-[0_1px_2px_rgba(15,23,42,0.10)]'
                        : 'text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-tg-text'
                    }`}
                  >
                    {tr('自动', 'Auto')}
                  </button>
                </div>

                <div
                  role="group"
                  aria-label={tr('界面语言', 'Language')}
                  className="shrink-0 grid grid-cols-2 w-[78px] p-0.5 rounded-[10px] bg-black/[0.045] dark:bg-white/[0.06] ring-1 ring-inset ring-black/[0.04] dark:ring-white/[0.06]"
                >
                  <button
                    type="button"
                    aria-pressed={lang === 'zh'}
                    title="简体中文"
                    aria-label="简体中文"
                    onClick={() => setLang('zh')}
                    className={`h-[26px] rounded-[8px] flex items-center justify-center text-[11px] font-medium leading-none transition-all cursor-pointer ${
                      lang === 'zh'
                        ? 'bg-white dark:bg-white/[0.15] text-[#1d1d1f] dark:text-white shadow-[0_1px_2px_rgba(15,23,42,0.10)]'
                        : 'text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-tg-text'
                    }`}
                  >
                    中
                  </button>
                  <button
                    type="button"
                    aria-pressed={lang === 'en'}
                    title="English"
                    aria-label="English"
                    onClick={() => setLang('en')}
                    className={`h-[26px] rounded-[8px] flex items-center justify-center text-[11px] font-medium leading-none transition-all cursor-pointer ${
                      lang === 'en'
                        ? 'bg-white dark:bg-white/[0.15] text-[#1d1d1f] dark:text-white shadow-[0_1px_2px_rgba(15,23,42,0.10)]'
                        : 'text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-tg-text'
                    }`}
                  >
                    EN
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  togglePrivacyEnabled();
                  setAppMenuOpen(false);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5">
                  <EyeOff
                    className={`w-3.5 h-3.5 ${
                      privacyEnabled
                        ? 'text-emerald-500'
                        : 'text-[#6e6e73] dark:text-tg-muted'
                    }`}
                  />
                  <span>
                    {privacyEnabled
                      ? tr('关闭隐私屏蔽', 'Disable Privacy Shield')
                      : tr('隐私屏蔽（截屏/录屏）', 'Privacy Shield (Share)')}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  {privacyEnabled && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  )}
                  <span className="text-[10px] font-mono text-[#8e8e93]">Alt+P</span>
                </span>
              </button>

              <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

              {onOpenShareLinks && (
                <button
                  type="button"
                  onClick={() => {
                    setAppMenuOpen(false);
                    onOpenShareLinks();
                  }}
                  className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
                  <span>{tr('免密只读临时分享', 'Read-only Share Links')}</span>
                </button>
              )}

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
        </div>
        </div>
      </div>

      {/* macOS 桌面非全屏窗口窄轨态：顶栏 54px 留给居中红黄绿交通灯，平滑撑开正下方首格承接滑落的收合按钮 */}
      {hasSidebarToggle && (
        <div aria-hidden="true" className="tg-mac-rail-toggle-slot" />
      )}

      {/* 第二行搜索与紧凑控制条：展开静止态保持 overflow:visible 不裁切下拉菜单，收起态经 CSS Grid 0fr 平滑收拢 */}
      <div
        aria-hidden={desktopCollapsed || undefined}
        inert={desktopCollapsed || undefined}
        className="tg-subbar-collapse-grid relative z-10"
      >
        <div className="tg-subbar-collapse-inner">
      {/* 按需滑出的内联过滤框（常驻挂载经 0fr → 1fr 平滑展开/收起，消除会话列表硬跳） */}
      <div
        className="classic-fold-grid shrink-0"
        data-open={showInlineSearch ? 'true' : 'false'}
        aria-hidden={!showInlineSearch || undefined}
        inert={!showInlineSearch || undefined}
      >
        <div className="classic-fold-clip">
          <div className="px-3 pb-2 space-y-1.5">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-[#8e8e93] absolute left-3 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                tabIndex={showInlineSearch ? 0 : -1}
                value={tgLocalSearch}
                data-privacy="content"
                onCompositionStart={() => {
                  tgSearchComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  tgSearchComposingRef.current = false;
                  const next = e.currentTarget.value;
                  setTgLocalSearch(next);
                  onSearchChange(next);
                }}
                onChange={(e) => {
                  const next = e.target.value;
                  setTgLocalSearch(next);
                  if (!tgSearchComposingRef.current) {
                    onSearchChange(next);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || tgSearchComposingRef.current || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (tgLocalSearch.trim()) {
                      pushRecentSearch(tgLocalSearch.trim());
                    }
                    onSearchEnterFirst();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setTgLocalSearch('');
                    onSearchChange('');
                    setSearchOpen(false);
                  }
                }}
                placeholder={tr(
                  '搜索发件人、备注、正文或 from: / has:...',
                  'Search sender, alias, body, or from: / has:...'
                )}
                className="tg-left-search-input w-full pl-8.5 pr-16 py-1.5 text-xs rounded-xl bg-black/[0.055] dark:bg-tg-input text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] border border-transparent focus:bg-white dark:focus:bg-tg-input focus:border-tg-accent outline-none transition-all"
              />
              <div className="absolute right-1.5 flex items-center gap-1">
                {tgLocalSearch && (
                  <button
                    type="button"
                    tabIndex={showInlineSearch ? 0 : -1}
                    onClick={() => {
                      setTgLocalSearch('');
                      onSearchChange('');
                    }}
                    title={tr('清空关键词', 'Clear')}
                    className="p-0.5 text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  tabIndex={showInlineSearch ? 0 : -1}
                  onClick={onOpenPalette}
                  title={tr(
                    '打开聚光灯全文搜索面板 (⌘K)',
                    'Open Spotlight Search (⌘K)'
                  )}
                  className="px-1.5 py-0.5 rounded-md bg-white/90 dark:bg-white/[0.1] text-[10px] font-mono text-[#6e6e73] dark:text-tg-muted shadow-2xs cursor-pointer"
                >
                  ⌘K
                </button>
              </div>
            </div>
            {/* TeleMail 紧凑一键快捷筛选芯片（平滑随搜索框同轨展开） */}
            <div className="flex flex-wrap items-center gap-1">
              {QUICK_SEARCH_CHIPS.slice(0, 6).map((chip) => {
                const active = hasSearchOperatorToken(tgLocalSearch, chip.token);
                return (
                  <button
                    key={chip.id}
                    type="button"
                    tabIndex={showInlineSearch ? 0 : -1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      const exclusive =
                        chip.group === 'date'
                          ? ['newer_than:7d', 'newer_than:30d']
                          : undefined;
                      const next = toggleSearchOperatorToken(
                        tgLocalSearch,
                        chip.token,
                        exclusive
                      );
                      setTgLocalSearch(next);
                      onSearchChange(next);
                    }}
                    className={`px-2 py-[2px] rounded-full text-[10.5px] font-medium border transition-colors cursor-pointer ${
                      active
                        ? 'bg-tg-accent/15 text-tg-accent-ink border-tg-accent/35 dark:bg-tg-accent/25 dark:text-tg-accent-soft dark:border-tg-accent/45'
                        : 'bg-black/[0.04] text-[#57554F] border-transparent hover:bg-black/[0.08] dark:bg-white/[0.06] dark:text-tg-muted dark:hover:bg-white/[0.11]'
                    }`}
                  >
                    {tr(chip.labelZh, chip.labelEn)}
                  </button>
                );
              })}
            </div>
            {/* TeleMail 搜索状态栏：命中计数 + 活跃算子芯片 + 跨邮箱快捷切换 + 报错内联提示 */}
            {searchQuery.trim() !== '' && (
              <div className="space-y-1 pt-0.5">
                <div className="flex items-center justify-between gap-2 px-0.5 text-[11px] text-[#6e6e73] dark:text-[#a1a1aa]">
                  <span className="tabular-nums truncate">
                    {searchLoading
                      ? tr('正在检索...', 'Searching...')
                      : viewMode === 'sender'
                      ? tr(`找到 ${searchTotal} 个匹配会话`, `${searchTotal} matching chats`)
                      : tr(`找到 ${searchTotal} 个频道`, `${searchTotal} matching channels`)}
                  </span>
                  {accountScopeId > 0 && (
                    <button
                      type="button"
                      tabIndex={showInlineSearch ? 0 : -1}
                      onClick={() => onChangeAccountScope(0)}
                      className="shrink-0 px-1.5 py-[1px] rounded-full text-[10.5px] font-medium bg-black/[0.05] hover:bg-black/[0.1] text-[#3a3a3c] dark:bg-white/[0.1] dark:hover:bg-white/[0.16] dark:text-[#e5e5ea] transition-colors cursor-pointer"
                    >
                      {tr('搜全部邮箱', 'Search all')}
                    </button>
                  )}
                </div>

                {activeTGSearchChips.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    {activeTGSearchChips.map((chip, idx) => (
                      <span
                        key={`${chip.rawToken}-${idx}`}
                        className={`inline-flex items-center gap-1 pl-2 pr-1 py-[1px] rounded-full text-[10.5px] font-medium border ${
                          chip.kind === 'exclude'
                            ? 'bg-rose-500/10 text-rose-700 border-rose-500/20 dark:bg-rose-500/18 dark:text-rose-200 dark:border-rose-400/30'
                            : chip.kind === 'date'
                            ? 'bg-amber-500/10 text-amber-800 border-amber-500/20 dark:bg-amber-500/18 dark:text-amber-200 dark:border-amber-400/30'
                            : 'bg-tg-accent/12 text-tg-accent-ink border-tg-accent/25 dark:bg-tg-accent/22 dark:text-[#b6daff] dark:border-tg-accent/35'
                        }`}
                      >
                        <span
                          data-privacy={chip.kind === 'scope' ? 'identity' : 'content'}
                          className="max-w-[132px] truncate"
                        >
                          {tr(chip.labelZh, chip.labelEn)}
                        </span>
                        <button
                          type="button"
                          tabIndex={showInlineSearch ? 0 : -1}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            const next = removeSearchToken(
                              tgLocalSearch,
                              chip.rawToken
                            );
                            setTgLocalSearch(next);
                            onSearchChange(next);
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
                    className="px-2 py-1 rounded-lg bg-rose-500/12 border border-rose-500/25 text-[11px] text-rose-700 dark:text-rose-200 break-words"
                  >
                    {searchError}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 第二行紧凑控制条：左侧「全部邮箱 ▾」对话框式下拉选择 + 自定义文件夹（若有），右侧置顶快捷栏 0 高度折叠/展开箭头 */}
      {showSecondControlBar && (
        <div className="px-3 pb-2 flex items-center justify-between gap-2 shrink-0 relative">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {accounts.length > 0 && (
              <div className="relative shrink-0">
                <OpticalMailboxCapsule
                  visual={mailboxCapsuleVisual}
                  scoped={Boolean(scopedAccount)}
                  open={mailboxMenuOpen}
                  dataTriggerAttr
                  title={
                    scopedAccount
                      ? tr('点击切换其他邮箱', 'Switch to another mailbox')
                      : tr('点击从列表选择收件邮箱', 'Select a mailbox from the list')
                  }
                  clearTitle={tr('切回全部邮箱', 'Show all mailboxes')}
                  onClick={(e) => {
                    e.stopPropagation();
                    setChatMenuOpen(false);
                    setAppMenuOpen(false);
                    setMailboxMenuOpen((prev) => !prev);
                  }}
                  onClear={() => {
                    setMailboxMenuOpen(false);
                    onChangeAccountScope(0);
                    if (folder === 'unread') onChangeFolder('all');
                  }}
                />

                {/* 精简邮箱列表（已省去冗余「全部邮箱」项 + 120fps 原生 DOM 零滞后光影跟随） */}
                <div
                  ref={mailboxMenuRef}
                  role="menu"
                  data-menu-open={mailboxMenuOpen ? '1' : '0'}
                  aria-hidden={!mailboxMenuOpen}
                  onClick={(e) => e.stopPropagation()}
                  className="absolute left-0 top-8 z-50 w-[264px] max-w-[84vw] p-1.5 rounded-2xl tg-mac-menu tg-mailbox-lens-menu text-xs text-[#1d1d1f] dark:text-tg-text desktop-no-drag"
                >
                  {showMailboxFilter && (
                    <div className="relative flex items-center mb-1 px-0.5">
                      <Search className="w-3 h-3 absolute left-2 text-[#8e8e93] dark:text-tg-subtle pointer-events-none" />
                      <input
                        type="text"
                        value={mailboxQuery}
                        onChange={(e) => setMailboxQuery(e.target.value)}
                        onKeyDown={(e) => e.stopPropagation()}
                        placeholder={tr('搜索邮箱或分组…', 'Filter accounts or groups…')}
                        aria-label={tr('搜索邮箱或分组', 'Filter accounts or groups')}
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        className="w-full pl-6 pr-7 py-1.5 rounded-[9px] border border-black/[0.07] dark:border-white/[0.09] bg-black/[0.035] dark:bg-white/[0.06] text-[11.5px] text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] dark:placeholder:text-tg-subtle outline-none focus:border-tg-accent"
                      />
                      {mailboxQuery && (
                        <button
                          type="button"
                          onClick={() => setMailboxQuery('')}
                          title={tr('清空筛选', 'Clear filter')}
                          aria-label={tr('清空筛选', 'Clear filter')}
                          className="absolute right-1.5 p-0.5 rounded text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                  <div className="px-2.5 py-1 flex items-center justify-between gap-2 text-[10.5px] font-semibold text-[#8e8e93]">
                    <span>
                      {tr(
                        `选择收件邮箱 (${accounts.length})`,
                        `Select Mailbox (${accounts.length})`
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setMailboxMenuOpen(false);
                        onOpenAddAccount();
                      }}
                      title={tr('添加或批量导入邮箱', 'Add or batch-import mailboxes')}
                      className="inline-flex items-center gap-0.5 text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>{tr('添加', 'Add')}</span>
                    </button>
                  </div>

                  {IS_LITE_EDITION && hasAnyMailboxGroup && (
                    <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1.5">
                      {[
                        { key: 'all', label: tr('全部', 'All') },
                        ...mailboxGroupNames.map((g) => ({ key: g, label: g })),
                        ...(hasUngroupedMailboxes
                          ? [{ key: '__ungrouped__', label: tr('未分组', 'Ungrouped') }]
                          : []),
                      ].map((chip) => {
                        const active = effectiveMailboxGroup === chip.key;
                        return (
                          <button
                            key={chip.key}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedMailboxGroup(chip.key);
                            }}
                            className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium border transition-colors cursor-pointer ${
                              active
                                ? 'bg-tg-accent text-white border-tg-accent'
                                : 'bg-black/[0.04] dark:bg-white/[0.07] text-[#6e6e73] dark:text-tg-muted border-black/[0.06] dark:border-white/[0.08]'
                            }`}
                          >
                            {chip.label}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div
                    ref={mailboxTrack.trackRef}
                    onMouseLeave={mailboxTrack.handleTrackMouseLeave}
                    className="relative max-h-[56vh] overflow-y-auto pr-0.5 space-y-0.5"
                  >
                    <div
                      ref={mailboxTrack.activeBgRef}
                      aria-hidden="true"
                      className="tg-mailbox-active-bg"
                    />
                    <div
                      ref={mailboxTrack.hoverMagnetRef}
                      aria-hidden="true"
                      className="tg-mailbox-hover-magnet"
                    />

                    {filteredMailboxAccounts.length === 0 && (
                      <div className="px-2.5 py-3 text-center text-[11px] text-[#8e8e93] dark:text-tg-muted">
                        {tr('没有匹配的邮箱账号', 'No mailboxes match your filter')}
                      </div>
                    )}
                    {filteredMailboxAccounts.map((acc) => {
                      const isScoped = viewMode === 'sender' && accountScopeId === acc.id;
                      const isScopedUnread = isScoped && folder === 'unread';
                      const isErr = acc.status === 'error' && Boolean(acc.last_error);
                      const parsedErr = isErr ? parseAccountConnectionError(acc.last_error) : null;
                      const primaryLabel = formatAccountCompactLabel(acc, accounts) || acc.email;
                      const showSubEmail =
                        primaryLabel.toLowerCase() !== acc.email.toLowerCase();
                      const accentColor = resolveMailboxAccentColor(acc.accent_color);
                      const groupName = (acc.group_name || '').trim();
                      const dotCls = isErr ? 'bg-rose-500' : getProviderDotColor(acc.provider);

                      return (
                        <div
                          key={acc.id}
                          role="menuitem"
                          data-active-option={isScoped ? '1' : '0'}
                          onMouseEnter={mailboxTrack.handleOptionMouseEnter}
                          onClick={() => {
                            onChangeViewMode('sender');
                            if (!isScoped) {
                              onChangeAccountScope(acc.id);
                              onChangeFolder('all');
                            } else if (folder !== 'all') {
                              onChangeFolder('all');
                            } else {
                              onChangeAccountScope(0);
                            }
                            setMailboxMenuOpen(false);
                          }}
                          onContextMenu={(e) => {
                            if (!onEditAccount) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setMailboxMenuOpen(false);
                            onEditAccount(acc);
                          }}
                          title={(() => {
                            const markLabels: string[] = [];
                            if (groupName) markLabels.push(groupName);
                            if (acc.exclude_from_unified) {
                              markLabels.push(tr('独立视图', 'Separate View'));
                            }
                            if (acc.pause_background_poll) {
                              markLabels.push(tr('已暂停轮询', 'Polling Paused'));
                            }
                            const markSuffix = markLabels.length
                              ? ` · ${markLabels.join(' · ')}`
                              : '';
                            return parsedErr
                              ? `${acc.email}${markSuffix} · ${parsedErr.summary}`
                              : tr(
                                  `${acc.email}${markSuffix} · 点击筛选此邮箱（再点切回全部，右键查看详情）`,
                                  `${acc.email}${markSuffix} · Click to filter (click again for all, right-click for details)`
                                );
                          })()}
                          className={`relative z-[1] w-full px-2.5 py-1.5 rounded-[11px] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                            isScoped
                              ? 'text-tg-accent-ink dark:text-[#8cc8ff] font-semibold'
                              : isErr
                              ? 'bg-rose-500/6'
                              : ''
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0 flex-1">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${accentColor ? '' : dotCls}`}
                              style={
                                accentColor
                                  ? {
                                      backgroundColor: accentColor,
                                      boxShadow: `0 0 0 1.5px ${accentColor}33`,
                                    }
                                  : undefined
                              }
                            />
                            <span className="min-w-0 flex-1">
                              <span
                                data-privacy="identity"
                                className="block truncate leading-tight"
                              >
                                {primaryLabel}
                              </span>
                              {parsedErr ? (
                                <span className="block text-[10px] font-normal text-rose-500 dark:text-rose-400 truncate mt-0.5">
                                  {parsedErr.summary}
                                </span>
                              ) : (
                                showSubEmail && (
                                  <span
                                    data-privacy="identity"
                                    className="block text-[10px] font-normal text-[#86868b] dark:text-tg-subtle truncate mt-0.5"
                                  >
                                    {acc.email}
                                  </span>
                                )
                              )}
                              {(groupName || acc.exclude_from_unified || acc.pause_background_poll) && (
                                <span className="flex flex-wrap items-center gap-1 mt-1">
                                  {groupName && (
                                    <span
                                      className="max-w-full truncate text-[9.5px] leading-tight px-1 py-[1px] rounded bg-black/[0.06] dark:bg-white/[0.08] font-normal text-[#6e6e73] dark:text-tg-muted"
                                      style={accentColor ? { color: accentColor } : undefined}
                                    >
                                      {groupName}
                                    </span>
                                  )}
                                  {acc.exclude_from_unified && (
                                    <span className="text-[9.5px] leading-tight px-1 py-[1px] rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-normal">
                                      {tr('独立视图', 'Separate View')}
                                    </span>
                                  )}
                                  {acc.pause_background_poll && (
                                    <span className="text-[9.5px] leading-tight px-1 py-[1px] rounded bg-slate-500/15 text-slate-600 dark:text-slate-300 font-normal">
                                      {tr('已暂停轮询', 'Polling Paused')}
                                    </span>
                                  )}
                                </span>
                              )}
                            </span>
                          </span>

                          <span
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 shrink-0"
                          >
                            {isErr && onEditAccount && (
                              <button
                                type="button"
                                onClick={() => {
                                  setMailboxMenuOpen(false);
                                  onEditAccount(acc);
                                }}
                                title={tr('查看并修复连接异常', 'Fix connection error')}
                                className="p-0.5 rounded text-rose-500 hover:bg-rose-500/15 cursor-pointer"
                              >
                                <AlertCircle className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {acc.unread_count > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  onChangeViewMode('sender');
                                  onChangeAccountScope(acc.id);
                                  onChangeFolder(isScopedUnread ? 'all' : 'unread');
                                  setMailboxMenuOpen(false);
                                }}
                                title={tr(
                                  `仅看此邮箱未读 (${acc.unread_count})`,
                                  `Show unread in this mailbox (${acc.unread_count})`
                                )}
                                className={`px-1.5 py-[1px] rounded-full text-[10px] font-semibold tabular-nums transition-colors cursor-pointer ${
                                  isScopedUnread
                                    ? 'bg-tg-accent text-white'
                                    : 'bg-tg-accent/14 hover:bg-tg-accent hover:text-white text-tg-accent-ink dark:bg-white/[0.12] dark:text-tg-accent-soft'
                                }`}
                              >
                                {acc.unread_count > 99 ? '99+' : acc.unread_count}
                              </button>
                            )}
                            {IS_LITE_EDITION && (
                              <>
                                <button
                                  type="button"
                                  data-alias-popover-anchor={acc.id}
                                  onClick={(e) => handleCopyMailboxAndRadar(e, acc)}
                                  title={tr(
                                    '一键复制邮箱地址并开启接码待命',
                                    'Copy email & watch for OTP'
                                  )}
                                  aria-label={tr(
                                    '一键复制邮箱并开启接码待命',
                                    'Copy email & watch for OTP'
                                  )}
                                  className="p-0.5 rounded text-[#8e8e93] hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer"
                                >
                                  {copiedMailboxId === acc.id ? (
                                    <Check className="w-3 h-3 text-emerald-500" />
                                  ) : (
                                    <Copy className="w-3 h-3" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  data-alias-popover-anchor={acc.id}
                                  onClick={(e) => handleToggleAliasPopover(e, acc)}
                                  title={tr(
                                    '生成子地址并开启接码待命',
                                    'Generate sub-address & watch for OTP'
                                  )}
                                  aria-label={tr(
                                    '生成子地址并开启接码待命',
                                    'Generate sub-address & watch for OTP'
                                  )}
                                  className="p-0.5 rounded text-[#8e8e93] hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </>
                            )}
                            {onEditAccount && !isErr && (
                              <button
                                type="button"
                                onClick={() => {
                                  setMailboxMenuOpen(false);
                                  onEditAccount(acc);
                                }}
                                title={tr('查看邮箱详情与配置', 'Mailbox details & settings')}
                                className="p-0.5 rounded text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer"
                              >
                                <SlidersHorizontal className="w-3 h-3" />
                              </button>
                            )}
                            {isScoped && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* 自定义文件夹按需紧贴「全部邮箱 ▾」右侧柔和排布 */}
            {viewMode === 'sender' && customFolders.length > 0 && (
              <div
                ref={foldersScrollRef}
                onScroll={updateFoldersFade}
                className={`flex items-center gap-1 min-w-0 flex-1 overflow-x-auto no-scrollbar ${
                  foldersFadeRight ? 'tg-scroll-fade-right pr-2' : ''
                }`}
              >
                <span className="w-px h-3.5 bg-black/[0.1] dark:bg-white/[0.12] shrink-0" />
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
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 cursor-pointer"
                      >
                        {renderTGFolderIcon(cf.icon, `w-3 h-3 ${isActive ? 'text-white' : st.idleIcon}`)}
                        <span className="max-w-[88px] truncate">{cf.name}</span>
                        {cf.unread_count > 0 && (
                          <span
                            className={`px-1 rounded-full text-[10px] font-semibold leading-3.5 tabular-nums ${
                              isActive ? 'bg-white/25 text-white' : 'bg-tg-accent text-white'
                            }`}
                          >
                            {cf.unread_count > 99 ? '99+' : cf.unread_count}
                          </span>
                        )}
                      </button>
                    </div>
                  );
                })}
                <button
                  type="button"
                  onClick={() => onOpenCreateFolder()}
                  title={tr('新建自定义会话文件夹', 'New custom folder')}
                  className="shrink-0 w-5.5 h-5.5 rounded-full bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-[#6e6e73] dark:text-tg-muted flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Folder className="w-2.5 h-2.5" />
                </button>
              </div>
            )}
          </div>

          {/* 右侧固定停靠微仪组：「一键已读」+「经典三栏 (/)」一键切换 + 单形态灵动岛（三圆圈 ⇄ 微缩卡片 ⇄ 新鲜验证码一键复制） */}
          {(() => {
            const dots =
              pinnedPreviewDots && pinnedPreviewDots.length > 0
                ? pinnedPreviewDots
                : [
                    { gradient: 'from-emerald-400 to-teal-500' },
                    { gradient: 'from-sky-400 to-blue-500' },
                    { gradient: 'from-violet-400 to-indigo-500' },
                  ];
            const isLongOtp = rawOtpCode.length > 6;
            const markAllReadTitle =
              markAllReadScopeUnread > 0
                ? tr(
                    `一键将「${markAllReadScopeHint}」范围内的 ${markAllReadScopeUnread} 封未读标为已读`,
                    `Mark ${markAllReadScopeUnread} unread in "${markAllReadScopeHint}" as read`
                  )
                : tr(
                    `一键将「${markAllReadScopeHint}」范围内的未读标为已读`,
                    `Mark all unread in "${markAllReadScopeHint}" as read`
                  );
            return (
              <div
                data-tg-right-twin-dock="independent"
                data-otp-yield={yieldClassicForOtp ? '1' : '0'}
                className={`inline-flex items-center shrink-0 transition-[gap] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  yieldClassicForOtp ? 'gap-0' : 'gap-1.5'
                }`}
              >
                {onMarkAllChatsRead && (
                  <button
                    type="button"
                    data-tg-mark-all-read="1"
                    disabled={markingAllChatsRead || yieldClassicForOtp}
                    tabIndex={yieldClassicForOtp ? -1 : 0}
                    aria-hidden={yieldClassicForOtp || undefined}
                    onClick={(e) => {
                      if (yieldClassicForOtp || markingAllChatsRead) return;
                      triggerMicroFeedback(e.currentTarget, 'check');
                      setChatMenuOpen(false);
                      setMailboxMenuOpen(false);
                      setAppMenuOpen(false);
                      void onMarkAllChatsRead();
                    }}
                    title={markAllReadTitle}
                    aria-label={markAllReadTitle}
                    className={`group/markread inline-flex items-center justify-center h-6.5 rounded-full bg-black/[0.055] hover:bg-black/[0.095] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#52525b] hover:text-[#18181b] dark:text-[#a6a8b0] dark:hover:text-white transition-[width,opacity,transform,background-color,color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-95 shrink-0 select-none overflow-hidden ${
                      yieldClassicForOtp
                        ? 'w-0 opacity-0 scale-75 pointer-events-none'
                        : markingAllChatsRead
                        ? 'w-6.5 opacity-45 scale-100 cursor-default'
                        : 'w-6.5 opacity-100 scale-100 cursor-pointer'
                    }`}
                  >
                    <CheckCheck
                      className={`w-[13px] h-[13px] shrink-0 stroke-[1.9] transition-transform duration-150 group-hover/markread:scale-[1.06] ${
                        markingAllChatsRead ? 'animate-pulse' : ''
                      }`}
                    />
                  </button>
                )}

                {!IS_LITE_EDITION && (
                <a
                  href="/"
                  data-tg-classic-entry="1"
                  tabIndex={yieldClassicForOtp ? -1 : 0}
                  aria-hidden={yieldClassicForOtp || undefined}
                  onClick={(e) => {
                    if (yieldClassicForOtp) {
                      e.preventDefault();
                      return;
                    }
                    setChatMenuOpen(false);
                    setMailboxMenuOpen(false);
                    setAppMenuOpen(false);
                    onSwitchClassic(e);
                  }}
                  title={tr('切换到经典三栏视图 (/)', 'Switch to Classic 3-Pane View (/)')}
                  aria-label={tr('切换到经典三栏视图', 'Switch to Classic 3-Pane View')}
                  className={`group/classic inline-flex items-center justify-center h-6.5 rounded-full bg-black/[0.055] hover:bg-black/[0.095] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#52525b] hover:text-[#18181b] dark:text-[#a6a8b0] dark:hover:text-white transition-[width,opacity,transform,background-color,color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-95 shrink-0 select-none overflow-hidden ${
                    yieldClassicForOtp
                      ? 'w-0 opacity-0 scale-75 pointer-events-none'
                      : 'w-6.5 opacity-100 scale-100 cursor-pointer'
                  }`}
                >
                  <Columns3 className="w-[13px] h-[13px] shrink-0 stroke-[1.85] transition-transform duration-150 group-hover/classic:scale-[1.06]" />
                </a>
                )}

                {hasPinnedIsland && (
              <button
                type="button"
                data-tg-pinned-strip-toggle={pinnedStripCollapsed ? 'expand' : 'collapse'}
                data-island={islandMode}
                data-otp-long={isLongOtp ? '1' : '0'}
                data-otp-copied={otpCopied ? '1' : '0'}
                aria-expanded={isStripOpen}
                onClick={(e) => {
                  if (islandMode === 'otp') {
                    triggerMicroFeedback(e.currentTarget, 'check');
                    void handleCopyIslandOTP();
                    return;
                  }
                  onTogglePinnedStrip?.();
                }}
                onContextMenu={(e) => {
                  if (islandMode !== 'otp') return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (rawOtpMsgId > 0) persistDismissedOtpId(rawOtpMsgId);
                  onTogglePinnedStrip?.();
                }}
                title={
                  islandMode === 'otp'
                    ? tr(
                        `一键复制验证码 ${rawOtpCode}${
                          otpBot?.last_sender_name ? ` (${otpBot.last_sender_name})` : ''
                        } · 右键直接展开置顶栏`,
                        `Copy OTP ${rawOtpCode}${
                          otpBot?.last_sender_name ? ` (${otpBot.last_sender_name})` : ''
                        } · Right-click to expand pinned strip`
                      )
                    : pinnedStripToggleTitle ||
                      (pinnedStripCollapsed
                        ? tr('展开横向置顶栏', 'Switch to pinned avatar strip')
                        : tr('切回置顶对话框', 'Switch to pinned chat cards'))
                }
                aria-label={
                  islandMode === 'otp'
                    ? tr(`复制验证码 ${rawOtpCode}`, `Copy OTP ${rawOtpCode}`)
                    : pinnedStripCollapsed
                    ? tr('展开横向置顶栏', 'Switch to pinned avatar strip')
                    : tr('切回置顶对话框', 'Switch to pinned chat cards')
                }
                className={`tg-island-btn relative h-6.5 rounded-full overflow-hidden active:scale-95 cursor-pointer shrink-0 select-none ${
                  islandMode === 'otp'
                    ? otpCopied
                      ? 'bg-emerald-600 text-white shadow-[0_2px_10px_rgba(16,185,129,0.38)]'
                      : 'bg-emerald-500/14 hover:bg-emerald-500/20 text-emerald-700 dark:bg-emerald-500/22 dark:hover:bg-emerald-500/28 dark:text-emerald-300 ring-1 ring-emerald-500/32 shadow-[0_2px_10px_rgba(16,185,129,0.16)]'
                    : islandMode === 'card'
                    ? 'bg-tg-accent/12 hover:bg-tg-accent/18 dark:bg-tg-accent/22 dark:hover:bg-tg-accent/28 ring-1 ring-tg-accent/25'
                    : 'bg-black/[0.055] hover:bg-black/[0.095] dark:bg-white/[0.08] dark:hover:bg-white/[0.14]'
                }`}
              >
                {/* 微缩卡片轮廓层（仅在 card 态柔和浮现，包住形变后的头像点与双行文字线） */}
                <span
                  aria-hidden="true"
                  className="tg-island-card-frame pointer-events-none absolute rounded-[5px] bg-white/85 dark:bg-white/[0.12] border border-black/[0.07] dark:border-white/[0.12] shadow-[0_1px_2px_rgba(0,0,0,0.06)]"
                />

                {/* 共享变形形状 1：三圆圈左圆 ⇄ 卡片头像 ⇄ 验证码翠绿钥匙徽章 */}
                <span
                  aria-hidden="true"
                  className={`tg-island-shape tg-island-s1 pointer-events-none absolute flex items-center justify-center bg-gradient-to-br ${
                    islandMode === 'otp'
                      ? otpCopied
                        ? 'from-white/25 to-white/15'
                        : 'from-emerald-400 to-teal-600'
                      : dots[0].gradient
                  } ${
                    dots[0].pulse && islandMode === 'dots'
                      ? 'shadow-[0_0_0_1.5px_rgba(16,185,129,0.32)]'
                      : ''
                  }`}
                >
                  <span className="tg-island-key-icon text-white flex items-center justify-center">
                    {otpCopied ? (
                      <Check className="w-2.5 h-2.5 stroke-[3]" />
                    ) : (
                      <KeyRound className="w-2.5 h-2.5 stroke-[2.4]" />
                    )}
                  </span>
                </span>

                {/* 共享变形形状 2：三圆圈中圆 ⇄ 卡片第一行标题短线 ⇄ 收隐进钥匙徽章 */}
                <span
                  aria-hidden="true"
                  className={`tg-island-shape tg-island-s2 pointer-events-none absolute overflow-hidden bg-gradient-to-br ${dots[1].gradient}`}
                >
                  <span className="tg-island-bar-tint absolute inset-0 bg-[#2c2c2e]/85 dark:bg-white/90" />
                </span>

                {/* 共享变形形状 3：三圆圈右圆 ⇄ 卡片第二行摘要短线 ⇄ 收隐进钥匙徽章 */}
                <span
                  aria-hidden="true"
                  className={`tg-island-shape tg-island-s3 pointer-events-none absolute overflow-hidden bg-gradient-to-br ${dots[2].gradient}`}
                >
                  <span className="tg-island-bar-tint absolute inset-0 bg-[#8e8e93]/80 dark:bg-white/55" />
                </span>

                {/* 验证码灵动岛数字文字层（膨胀时柔和滑入） */}
                <span
                  aria-hidden={islandMode !== 'otp'}
                  data-privacy="otp"
                  className="tg-island-otp-text pointer-events-none absolute inset-y-0 left-[25px] right-[7px] flex items-center justify-center font-mono text-[11px] font-bold tracking-tight tabular-nums whitespace-nowrap"
                >
                  {otpCopied ? tr('已复制', 'Copied') : rawOtpCode}
                </span>
              </button>
                )}
              </div>
            );
          })()}
        </div>
      )}
        </div>
      </div>

      {IS_LITE_EDITION && LazyMailAliasPopover && aliasPopover && (
        <Suspense fallback={null}>
          <LazyMailAliasPopover
            account={aliasPopover.account}
            anchorRect={aliasPopover.rect}
            onClose={() => setAliasPopover(null)}
            onStarted={() => {
              setAliasPopover(null);
              setMailboxMenuOpen(false);
            }}
          />
        </Suspense>
      )}

      {!onOpenUpdates && (
        <UpdateModal open={updateModalOpen} onClose={() => setUpdateModalOpen(false)} />
      )}
    </div>
  );
});
