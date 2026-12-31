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
  Inbox,
  Mail,
  KeyRound,
  Star,
  Plus,
  Settings,
  RefreshCw,
  SlidersHorizontal,
  AlertCircle,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Send,
  ShieldAlert,
  SquarePen,
  Sun,
  Moon,
  X,
  GripVertical,
  Download,
  LayoutGrid,
  List,
  MessageSquare,
  MessageCircleMore,
  Search,
  Link2,
  ListTodo,
  CalendarDays,
  Video,
  Clock,
  Copy,
  Check,
} from 'lucide-react';
import {
  applyAccountOrder,
  copyText,
  type Account,
  type MailFilter,
  type OverviewCounts,
  type SavedSearch,
  type TGCustomFolder,
} from '../api/client';
import { startOTPRadar } from '../utils/otpRadarBus';
import { renderTGFolderIcon } from '../tg/TelegramFolderModal';
import { getFolderColorStyles } from '../tg/tgUtils';
import { IS_LITE_EDITION } from '../edition';

const LazyMailAliasPopover = IS_LITE_EDITION
  ? React.lazy(() =>
      import('./OTPWaitingRadarBar').then((m) => ({
        default: m.MailAliasPopover,
      }))
    )
  : null;
import { useUpdateAvailability } from '../hooks/useUpdateAvailability';
import {
  useAnimeSlidingPill,
  useDrawerPresence,
  useRetainedValue,
} from '../hooks/useAnimeMotion';
import { useMiniRailDockDrum } from '../hooks/useVerticalDockDrum';
import { useI18n } from '../i18n';
import type { ResolvedTheme, ThemeMode } from '../theme';
import {
  runPaperRevealAnimation,
  triggerMicroFeedback,
  type CancellableMotionHandle,
} from '../utils/animeMotion';
import { maskProxyEndpoint } from '../utils/accountDetail';
import { parseAccountConnectionError } from '../utils/accountError';
import { formatAccountCompactLabel } from '../utils/accountCompactLabel';
import { resolveAccountRailIdentity } from '../utils/accountRailIdentity';
import { CompactAccountLabelText } from './CompactAccountLabelText';
import { shouldHideFeedbackBotForOfficialSelf } from '../utils/officialFeedback';
import {
  SIDEBAR_ACTION_ITEMS,
  aggregateActionBadges,
  formatActionBadgeCount,
} from '../utils/actionsHelpers';
import {
  resolveAccountToggleClick,
  resolveSmartMailboxClick,
  type ClassicFilterChangeSource,
} from '../utils/classicScope';
import type { ClassicLayoutStyle } from '../utils/classicLayoutPrefs';
import {
  PANE_COLLAPSE_FLIP_EVENT,
  finishPaneCollapseTransition,
  markQuietPaneScrolling,
  type PaneCollapseFlipDetail,
} from '../utils/paneMotionCoordinator';
import { formatUpdateBadgeHint } from '../utils/updateAvailability';
import {
  TG_ORBIT_NUM_ARM_MS,
  TG_ORBIT_SETTLE_HOLD_MS,
  computeOrbitSettleDelayMs,
  estimateRefreshDigitWidthPx,
} from '../utils/tgRefreshOrbit';
import { AccountStatusDot, ProviderBadge } from './ProviderBadge';

const ACCENT_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function resolveAccountAccentColor(raw?: string): string {
  const value = (raw || '').trim();
  return ACCENT_HEX_RE.test(value) ? value : '';
}

function buildAccountGovernanceMarks(
  acc: Account,
  tr: (zh: string, en: string) => string
): { group: string; exclude: boolean; pause: boolean; labels: string[] } {
  const group = (acc.group_name || '').trim();
  const exclude = Boolean(acc.exclude_from_unified);
  const pause = Boolean(acc.pause_background_poll);
  const labels: string[] = [];
  if (group) labels.push(group);
  if (exclude) labels.push(tr('独立视图', 'Separate View'));
  if (pause) labels.push(tr('已暂停轮询', 'Polling Paused'));
  return { group, exclude, pause, labels };
}

function buildAccountHoverTitle(
  acc: Account,
  tr: (zh: string, en: string) => string
): string {
  const base = `${acc.display_name || acc.email}${
    acc.display_name ? ` (${acc.email})` : ''
  }`;
  const proxyHint =
    acc.proxy_mode === 'custom' && acc.custom_proxy?.trim()
      ? ` · ${tr('独立代理', 'Dedicated Proxy')} ${maskProxyEndpoint(
          acc.custom_proxy
        )}`
      : '';
  const markLabels = buildAccountGovernanceMarks(acc, tr).labels;
  const markHint = markLabels.length ? ` · ${markLabels.join(' · ')}` : '';
  const errHint = acc.last_error
    ? ` · ${acc.last_error}`
    : ` · ${tr('右键查看邮箱详情', 'Right-click for mailbox details')}`;
  return `${base}${proxyHint}${markHint}${errHint}`;
}

interface SidebarProps {
  counts: OverviewCounts;
  accounts: Account[];
  accountGroups?: Record<string, string>;
  selectedFilter: MailFilter;
  selectedAccountId: number;
  layoutStyle?: ClassicLayoutStyle;
  sseConnected: boolean;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onToggleTheme: () => void;
  onSwitchTelegram?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  desktopCollapsed?: boolean;
  expandedWidthPx?: number | null;
  resizeHandle?: React.ReactNode;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onCollapseDesktop: () => void;
  onExpandDesktop?: () => void;
  onSelectFilter: (
    filter: MailFilter,
    accountId?: number,
    source?: ClassicFilterChangeSource
  ) => void;
  activeContactAccountIds?: ReadonlySet<number> | null;
  savedSearches?: SavedSearch[];
  onSelectSavedSearch?: (search: SavedSearch) => void;
  onDeleteSavedSearch?: (search: SavedSearch) => void;
  customFolders?: TGCustomFolder[];
  activeFolderId?: number;
  onSelectFolder?: (folderId: number) => void;
  onOpenCreateFolder?: (initialSenderKey?: string) => void;
  onEditFolder?: (folder: TGCustomFolder) => void;
  onReorderFolders?: (orderedIds: number[]) => void;
  onOpenCompose?: () => void;
  onClickFeedback?: () => void;
  onOpenAddAccount: () => void;
  onEditAccount: (acc: Account) => void;
  onOpenShareLinks?: (acc?: Account) => void;
  onSyncAll?: () => Promise<void> | void;
  syncingAll?: boolean;
  syncingAccountId?: number | null;
  onSyncAccount: (id: number) => Promise<void> | void;
  onFullSyncAccount?: (id: number) => void;
  onReorderAccounts?: (orderedIds: number[]) => void;
  onOpenSettings: () => void;
}

interface DragSession {
  accountId: number;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  lastClientY: number;
  started: boolean;
  initialIds: number[];
  currentIds: number[];
  container: HTMLDivElement;
  rafId: number | null;
}

export const Sidebar: React.FC<SidebarProps> = ({
  counts,
  accounts,
  accountGroups = {},
  selectedFilter,
  selectedAccountId,
  layoutStyle = 'floating-paper',
  sseConnected,
  themeMode,
  resolvedTheme,
  onToggleTheme,
  onSwitchTelegram,
  desktopCollapsed = false,
  expandedWidthPx = null,
  resizeHandle,
  mobileOpen,
  onCloseMobile,
  onCollapseDesktop,
  onExpandDesktop,
  onSelectFilter,
  activeContactAccountIds = null,
  savedSearches = [],
  onSelectSavedSearch,
  onDeleteSavedSearch,
  customFolders = [],
  activeFolderId = 0,
  onSelectFolder,
  onOpenCreateFolder,
  onEditFolder,
  onReorderFolders,
  onOpenCompose,
  onClickFeedback,
  onOpenAddAccount,
  onEditAccount,
  onOpenShareLinks,
  onSyncAll,
  syncingAll = false,
  syncingAccountId = null,
  onSyncAccount,
  onFullSyncAccount,
  onReorderAccounts,
  onOpenSettings,
}) => {
  const { isEn, tr } = useI18n();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const [accountsFolded, setAccountsFolded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mh_accounts_folded') === '1';
    } catch {
      return false;
    }
  });
  const [foldersFolded, setFoldersFolded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mh_classic_folders_folded') === '1';
    } catch {
      return false;
    }
  });
  const [actionsFolded, setActionsFolded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('maillite.classicActionsCollapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleActionsFold = () => {
    setActionsFolded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('maillite.classicActionsCollapsed', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };
  const [draggingFolderId, setDraggingFolderId] = useState<number | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<number | null>(null);
  const [accountMenu, setAccountMenu] = useState<{ acc: Account; x: number; y: number } | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const openAccountMenu = (e: React.MouseEvent, acc: Account) => {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 224;
    const menuH = 96;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));
    setAccountMenu({ acc, x, y });
  };
  useEffect(() => {
    if (!accountMenu) return;
    const close = () => setAccountMenu(null);
    const onPointerDown = (ev: PointerEvent) => {
      if (
        accountMenuRef.current &&
        ev.target instanceof Node &&
        accountMenuRef.current.contains(ev.target)
      ) {
        return;
      }
      close();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [accountMenu]);
  const [accountFilterQuery, setAccountFilterQuery] = useState('');
  const normalizedAccountFilter = accountFilterQuery.trim().toLowerCase();
  const isAccountFilterActive = normalizedAccountFilter.length > 0;
  const showAccountFilter = accounts.length >= 8;
  const accountFilterActiveRef = useRef(isAccountFilterActive);
  accountFilterActiveRef.current = isAccountFilterActive;

  const toggleFoldersFold = () => {
    setFoldersFolded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('mh_classic_folders_folded', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleFolderDrop = (e: React.DragEvent, targetId: number) => {
    e.preventDefault();
    const srcId = draggingFolderId;
    setDraggingFolderId(null);
    setDragOverFolderId(null);
    if (!onReorderFolders || srcId === null || srcId === targetId) return;
    const ids = customFolders.map((f) => f.id);
    const fromIdx = ids.indexOf(srcId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const next = [...ids];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    onReorderFolders(next);
  };

  // 首帧绘制完成后再启用宽度与位移过渡，避免刷新页面时从展开态闪缩至窄轨
  const [motionReady, setMotionReady] = useState(false);
  useEffect(() => {
    if (motionReady) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setMotionReady(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [motionReady]);

  const classicSidebarScrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onCollapseFlip = (ev: Event) => {
      const detail = (ev as CustomEvent<PaneCollapseFlipDetail>).detail;
      if (detail && detail.side !== 'left') return;
      const scrollEl = classicSidebarScrollRef.current;
      if (scrollEl && scrollEl.scrollTop > 0) {
        scrollEl.scrollTop = 0;
      }
    };
    window.addEventListener(PANE_COLLAPSE_FLIP_EVENT, onCollapseFlip);
    return () => {
      window.removeEventListener(PANE_COLLAPSE_FLIP_EVENT, onCollapseFlip);
    };
  }, []);

  const {
    railShellRef: classicRailShellRef,
    handleDockMouseMove: handleClassicDockMouseMove,
    handleDockMouseLeave: handleClassicDockMouseLeave,
    dismissDockPreview: dismissClassicDockPreview,
    renderDockTooltipPortal: renderClassicDockTooltipPortal,
  } = useMiniRailDockDrum({
    collapsed: desktopCollapsed,
    depsKey: `${accounts.length}:${selectedFilter}:${selectedAccountId}`,
    externalScrollRef: classicSidebarScrollRef,
  });

  const [accountsViewMode, setAccountsViewMode] = useState<'list' | 'grid'>(() => {
    try {
      const saved = localStorage.getItem('mh_accounts_view');
      if (saved === 'grid' || saved === 'list') return saved;
    } catch {
      // ignore
    }
    return 'list';
  });

  const mobileDrawer = useDrawerPresence<HTMLDivElement, HTMLElement>(
    Boolean(mobileOpen),
    'left'
  );
  const desktopAccountsViewPill = useAnimeSlidingPill<HTMLDivElement>(
    accounts.length > 0 ? accountsViewMode : null,
    `${accounts.length}:${desktopCollapsed}`
  );
  const mobileAccountsViewPill = useAnimeSlidingPill<HTMLDivElement>(
    mobileDrawer.mounted && accounts.length > 0 ? accountsViewMode : null,
    accounts.length
  );

  const changeAccountsViewMode = (mode: 'list' | 'grid') => {
    setAccountsViewMode(mode);
    if (accountsFolded) {
      setAccountsFolded(false);
      try {
        localStorage.setItem('mh_accounts_folded', '0');
      } catch {
        // ignore
      }
    }
    try {
      localStorage.setItem('mh_accounts_view', mode);
    } catch {
      // ignore
    }
  };

  const toggleAccountsFold = () => {
    setAccountsFolded((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('mh_accounts_folded', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const [draggingAccountId, setDraggingAccountId] = useState<number | null>(null);
  const [dragOrderIds, setDragOrderIds] = useState<number[] | null>(null);
  const [copiedMailboxId, setCopiedMailboxId] = useState<number | null>(null);
  const copiedMailboxTimerRef = useRef<number | null>(null);
  const [aliasPopover, setAliasPopover] = useState<{
    account: Account;
    rect: DOMRect;
  } | null>(null);

  useEffect(
    () => () => {
      if (copiedMailboxTimerRef.current !== null) {
        window.clearTimeout(copiedMailboxTimerRef.current);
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
      if (copiedMailboxTimerRef.current !== null) {
        window.clearTimeout(copiedMailboxTimerRef.current);
      }
      copiedMailboxTimerRef.current = window.setTimeout(() => {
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

  const smartNavActiveKey =
    activeFolderId === 0 && selectedFilter !== 'feedback' ? selectedFilter : null;
  const activeAccountPillKey =
    draggingAccountId === null && !accountsFolded && selectedAccountId > 0
      ? String(selectedAccountId)
      : null;

  const [selectedAccountGroup, setSelectedAccountGroup] = useState<string>('all');

  const desktopSmartNavPill = useAnimeSlidingPill<HTMLDivElement>(
    smartNavActiveKey,
    `${desktopCollapsed}:${selectedAccountId > 0 ? 1 : 0}`
  );
  const mobileSmartNavPill = useAnimeSlidingPill<HTMLDivElement>(
    mobileDrawer.mounted ? smartNavActiveKey : null,
    selectedAccountId > 0 ? 1 : 0
  );
  const desktopAccountsActivePill = useAnimeSlidingPill<HTMLDivElement>(
    activeAccountPillKey,
    `${accountsViewMode}:${accounts.length}:${desktopCollapsed}:${selectedAccountGroup}`
  );
  const mobileAccountsActivePill = useAnimeSlidingPill<HTMLDivElement>(
    mobileDrawer.mounted ? activeAccountPillKey : null,
    `${accountsViewMode}:${accounts.length}:${selectedAccountGroup}`
  );

  const desktopAccountsItemsRef = useRef<HTMLDivElement | null>(null);
  const accountsModeRevealRef = useRef<CancellableMotionHandle | null>(null);
  const prevAccountsViewModeRef = useRef(accountsViewMode);

  useLayoutEffect(() => {
    if (prevAccountsViewModeRef.current === accountsViewMode) return;
    prevAccountsViewModeRef.current = accountsViewMode;
    const wrap = desktopAccountsItemsRef.current;
    if (!wrap) return;
    accountsModeRevealRef.current?.cancel();
    // 容器整体同步显影，确保切换 2×2 图标卡片/列表时邮箱卡片与选中底块同帧显现、零错拍斜飞
    accountsModeRevealRef.current = runPaperRevealAnimation(
      wrap,
      'classic-accounts-view-mode'
    );
  }, [accountsViewMode]);

  useEffect(() => {
    return () => {
      accountsModeRevealRef.current?.cancel();
    };
  }, []);

  const dragSessionRef = useRef<DragSession | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const onReorderRef = useRef(onReorderAccounts);
  onReorderRef.current = onReorderAccounts;

  useEffect(() => {
    return () => {
      cleanupListenersRef.current?.();
    };
  }, []);

  const orderedAccounts = useMemo(
    () => (dragOrderIds ? applyAccountOrder(accounts, dragOrderIds) : accounts),
    [accounts, dragOrderIds]
  );
  const renderedAccounts = useMemo(() => {
    if (!normalizedAccountFilter) return orderedAccounts;
    return orderedAccounts.filter((acc) => {
      const haystack = [acc.email, acc.display_name, acc.group_name, acc.provider];
      return haystack.some((field) =>
        (field || '').toLowerCase().includes(normalizedAccountFilter)
      );
    });
  }, [orderedAccounts, normalizedAccountFilter]);

  const accountGroupNames = useMemo(() => {
    if (!IS_LITE_EDITION) return [];
    const seen: string[] = [];
    for (const acc of accounts) {
      const g = (accountGroups[String(acc.id)] || '').trim();
      if (g && !seen.includes(g)) seen.push(g);
    }
    return seen;
  }, [accounts, accountGroups]);
  const hasUngroupedAccounts = useMemo(
    () =>
      IS_LITE_EDITION &&
      accounts.some((acc) => !(accountGroups[String(acc.id)] || '').trim()),
    [accounts, accountGroups]
  );
  const hasAnyAccountGroup = IS_LITE_EDITION && accountGroupNames.length > 0;
  const accountGroupKeys = useMemo(() => {
    if (!IS_LITE_EDITION) return ['all'];
    const keys = ['all', ...accountGroupNames];
    if (hasUngroupedAccounts) keys.push('__ungrouped__');
    return keys;
  }, [accountGroupNames, hasUngroupedAccounts]);
  const effectiveAccountGroup = accountGroupKeys.includes(selectedAccountGroup)
    ? selectedAccountGroup
    : 'all';
  const visibleAccounts = useMemo(() => {
    if (!IS_LITE_EDITION || !hasAnyAccountGroup || effectiveAccountGroup === 'all') {
      return renderedAccounts;
    }
    if (effectiveAccountGroup === '__ungrouped__') {
      return renderedAccounts.filter(
        (acc) => !(accountGroups[String(acc.id)] || '').trim()
      );
    }
    return renderedAccounts.filter(
      (acc) => (accountGroups[String(acc.id)] || '').trim() === effectiveAccountGroup
    );
  }, [renderedAccounts, accountGroups, hasAnyAccountGroup, effectiveAccountGroup]);

  const canReorder =
    Boolean(onReorderAccounts) && accounts.length > 1 && !isAccountFilterActive;

  const updateReorderByClientY = useCallback(
    (session: DragSession, clientY: number) => {
      const rows = Array.from(
        session.container.querySelectorAll<HTMLElement>('[data-account-id]')
      );
      const currentIds = session.currentIds;
      const fromIdx = currentIds.indexOf(session.accountId);
      if (fromIdx < 0 || rows.length <= 1) return;

      let targetIdx = fromIdx;
      for (let i = 0; i < rows.length; i++) {
        const rowEl = rows[i];
        const id = Number(rowEl.dataset.accountId);
        const idx = currentIds.indexOf(id);
        if (idx < 0 || idx === fromIdx) continue;
        const rect = rowEl.getBoundingClientRect();
        const midY = rect.top + rect.height * 0.5;
        if (idx < fromIdx && clientY < midY) {
          targetIdx = Math.min(targetIdx, idx);
        } else if (idx > fromIdx && clientY > midY) {
          targetIdx = Math.max(targetIdx, idx);
        }
      }

      if (targetIdx !== fromIdx) {
        const next = [...currentIds];
        const [moved] = next.splice(fromIdx, 1);
        next.splice(targetIdx, 0, moved);
        session.currentIds = next;
        setDragOrderIds(next);
      }
    },
    []
  );

  const handleRowPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, accountId: number) => {
      if (accountFilterActiveRef.current) return;
      if (!onReorderRef.current || accountsRef.current.length <= 1) return;
      const targetEl = e.target as HTMLElement | null;
      if (typeof targetEl?.closest === 'function' && targetEl.closest('button')) {
        return;
      }

      const onHandle = Boolean(
        typeof targetEl?.closest === 'function' &&
          targetEl.closest('[data-drag-handle]')
      );
      // 严格限定仅按住左侧专属拖拽握把时才启动排序，避免日常点击切换邮箱时手腕微移 5px 误触拖拽吞掉点击
      if (!onHandle) return;
      if (e.pointerType === 'mouse') {
        if (e.button !== 0) return;
      } else {
        e.preventDefault();
      }

      const currentTargetEl = e.currentTarget as HTMLElement | null;
      const container = (
        typeof currentTargetEl?.closest === 'function'
          ? currentTargetEl.closest('[data-accounts-list]')
          : null
      ) as HTMLDivElement | null;
      if (!container) return;

      cleanupListenersRef.current?.();

      const initialIds = accountsRef.current.map((a) => a.id);
      const session: DragSession = {
        accountId,
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        startX: e.clientX,
        startY: e.clientY,
        lastClientY: e.clientY,
        started: false,
        initialIds,
        currentIds: [...initialIds],
        container,
        rafId: null,
      };
      dragSessionRef.current = session;

      const EDGE_PX = 36;
      const MAX_SPEED = 9;
      const tickAutoScroll = () => {
        const cur = dragSessionRef.current;
        if (!cur || !cur.started) return;
        const cRect = cur.container.getBoundingClientRect();
        let delta = 0;
        if (cur.lastClientY < cRect.top + EDGE_PX) {
          const ratio = Math.min(
            1,
            (cRect.top + EDGE_PX - cur.lastClientY) / EDGE_PX
          );
          delta = -Math.ceil(ratio * MAX_SPEED);
        } else if (cur.lastClientY > cRect.bottom - EDGE_PX) {
          const ratio = Math.min(
            1,
            (cur.lastClientY - (cRect.bottom - EDGE_PX)) / EDGE_PX
          );
          delta = Math.ceil(ratio * MAX_SPEED);
        }
        if (delta !== 0) {
          const prevTop = cur.container.scrollTop;
          cur.container.scrollTop += delta;
          if (cur.container.scrollTop !== prevTop) {
            updateReorderByClientY(cur, cur.lastClientY);
          }
        }
        cur.rafId = window.requestAnimationFrame(tickAutoScroll);
      };

      const finishSession = (commit: boolean) => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown);
        cleanupListenersRef.current = null;

        if (session.rafId !== null) {
          window.cancelAnimationFrame(session.rafId);
          session.rafId = null;
        }
        document.body.style.cursor = '';

        if (dragSessionRef.current !== session) return;
        dragSessionRef.current = null;

        if (session.started) {
          suppressClickRef.current = true;
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 80);

          setDraggingAccountId(null);
          setDragOrderIds(null);

          if (commit) {
            const changed =
              session.currentIds.length === session.initialIds.length &&
              session.currentIds.some(
                (id, idx) => id !== session.initialIds[idx]
              );
            if (changed) {
              onReorderRef.current?.(session.currentIds);
            }
          }
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (ev.pointerId !== session.pointerId) return;
        session.lastClientY = ev.clientY;

        if (!session.started) {
          const dist = Math.hypot(
            ev.clientX - session.startX,
            ev.clientY - session.startY
          );
          const threshold = session.pointerType === 'mouse' ? 5 : 3;
          if (dist < threshold) return;

          session.started = true;
          setDraggingAccountId(session.accountId);
          setDragOrderIds(session.currentIds);
          document.body.style.cursor = 'grabbing';
          session.rafId = window.requestAnimationFrame(tickAutoScroll);
        }

        if (ev.cancelable) ev.preventDefault();
        updateReorderByClientY(session, ev.clientY);
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (ev.pointerId !== session.pointerId) return;
        finishSession(true);
      };

      const onPointerCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== session.pointerId) return;
        finishSession(false);
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape' && session.started) {
          ev.preventDefault();
          finishSession(false);
        }
      };

      cleanupListenersRef.current = () => finishSession(false);
      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown);
    },
    [updateReorderByClientY]
  );

  const showSentNav = !IS_LITE_EDITION || (counts.sent ?? 0) > 0;
  const spamBadge = counts.spam_unread || counts.spam || 0;
  const hasUnreadSpam = (counts.spam_unread ?? 0) > 0;

  const navItems: Array<{
    key: MailFilter;
    label: string;
    badge: number;
    icon: React.ReactNode;
  }> = [
    {
      key: 'all',
      label: tr('全部收件', 'Inbox'),
      badge: counts.total,
      icon: <Inbox className="w-[15px] h-[15px] stroke-[1.75]" />,
    },
    {
      key: 'unread',
      label: tr('未读邮件', 'Unread'),
      badge: counts.unread,
      icon: <Mail className="w-[15px] h-[15px] stroke-[1.75]" />,
    },
    {
      key: 'otp',
      label: tr('验证码', 'OTP'),
      badge: counts.otp,
      icon: <KeyRound className="w-[15px] h-[15px] stroke-[1.75]" />,
    },
    {
      key: 'starred',
      label: tr('星标邮件', 'Starred'),
      badge: counts.starred,
      icon: <Star className="w-[15px] h-[15px] stroke-[1.75]" />,
    },
    ...(showSentNav
      ? [
          {
            key: 'sent' as const,
            label: tr('已发送', 'Sent'),
            badge: counts.sent ?? 0,
            icon: <Send className="w-[15px] h-[15px] stroke-[1.75]" />,
          },
        ]
      : []),
    {
      key: 'spam',
      label: tr('垃圾邮件', 'Spam'),
      badge: spamBadge,
      icon: <ShieldAlert className="w-[15px] h-[15px] stroke-[1.75]" />,
    },
  ];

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

  const listeningCount = accounts.filter((a) => a.status === 'listening').length;
  const activeScopedAccount = useMemo(
    () =>
      selectedAccountId > 0
        ? accounts.find((a) => a.id === selectedAccountId) || null
        : null,
    [accounts, selectedAccountId]
  );
  const hasAnyAccountError = useMemo(
    () => accounts.some((a) => a.status === 'error' && Boolean(a.last_error)),
    [accounts]
  );

  // macOS 左上角同源融合刷新胶囊状态机（复用 TeleMail 彗星弧整圈回落物理曲线）
  const cometGradId = useId();
  const [refreshPhase, setRefreshPhase] = useState<'idle' | 'syncing' | 'settling'>('idle');
  const [refreshNumArmed, setRefreshNumArmed] = useState(false);
  const [localClickSyncing, setLocalClickSyncing] = useState(false);
  const [numWidthPx, setNumWidthPx] = useState<number>(() =>
    estimateRefreshDigitWidthPx(accounts.length)
  );
  const numMeasureRef = useRef<HTMLSpanElement | null>(null);
  const spinStartedAtRef = useRef(0);
  const numArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spinSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleDoneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevEffectiveSyncingRef = useRef(false);
  const mountedRef = useRef(true);

  const isTriggerSyncing =
    syncingAll ||
    Boolean(
      activeScopedAccount &&
        (syncingAccountId === activeScopedAccount.id ||
          activeScopedAccount.status === 'syncing')
    );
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

  // 数字宽度改由 ResizeObserver 在浏览器完成布局后回报（首次 observe 自动触发一次）：
  // 挂载/切回经典三栏时既不在 commit 阶段、也不在首帧 rAF 里同步读取 offsetWidth 触发整树强制回流。
  useLayoutEffect(() => {
    const applyEstimated = () => {
      const estimated = estimateRefreshDigitWidthPx(accounts.length);
      setNumWidthPx((prev) => (Math.abs(prev - estimated) > 0.2 ? estimated : prev));
    };
    const el = numMeasureRef.current;
    if (!el) {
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
  }, [accounts.length]);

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

  const handleTopbarRefreshClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (accounts.length === 0) {
        onOpenAddAccount();
        return;
      }
      if (effectiveSyncing || refreshPhase === 'syncing') return;
      beginOrbitSpin();
      setLocalClickSyncing(true);
      const syncTask = activeScopedAccount
        ? onSyncAccount(activeScopedAccount.id)
        : onSyncAll
        ? onSyncAll()
        : undefined;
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
    },
    [
      accounts.length,
      activeScopedAccount,
      beginOrbitSpin,
      effectiveSyncing,
      onOpenAddAccount,
      onSyncAccount,
      onSyncAll,
      refreshPhase,
    ]
  );

  const compactSyncDotCls = !sseConnected
    ? 'bg-amber-400 animate-pulse'
    : hasAnyAccountError
    ? 'bg-rose-500'
    : 'bg-emerald-500 dark:bg-emerald-400';

  const activeScopedLabel = activeScopedAccount
    ? formatAccountCompactLabel(activeScopedAccount, accounts) || activeScopedAccount.email
    : '';
  const topbarRefreshTooltip =
    accounts.length === 0
      ? tr('尚未添加邮箱 · 点击立即添加', 'No mailbox yet · Click to add')
      : refreshPhase === 'syncing'
      ? tr('正在同步邮箱...', 'Syncing mailboxes...')
      : activeScopedAccount
      ? tr(
          `${listeningCount} / ${accounts.length} 个邮箱在线 · 点击刷新 ${activeScopedLabel}`,
          `${listeningCount} / ${accounts.length} online · Click to sync ${activeScopedLabel}`
        )
      : !sseConnected
      ? tr('实时通道重连中 · 点击立即同步全部邮箱', 'Reconnecting · Click to sync all mailboxes')
      : tr(
          `${listeningCount} / ${accounts.length} 个邮箱在线 · 点击同步全部邮箱`,
          `${listeningCount} / ${accounts.length} online · Click to sync all mailboxes`
        );
  const isTriIslands = layoutStyle === 'tri-islands';
  const showFeedbackPill =
    Boolean(onClickFeedback) &&
    !shouldHideFeedbackBotForOfficialSelf(accounts, 0);
  const feedbackActive =
    selectedAccountId === 0 && selectedFilter === 'feedback';
  const feedbackUnread = counts.feedback_unread || 0;
  const feedbackTotal = counts.feedback || 0;

  const retainedScopedAccount = useRetainedValue(activeScopedAccount ?? null);

  const renderInnerBody = (allowDesktopMorph: boolean) => {
    const isRail = allowDesktopMorph && desktopCollapsed;
    const accountsViewPill = allowDesktopMorph
      ? desktopAccountsViewPill
      : mobileAccountsViewPill;
    const smartNavPill = allowDesktopMorph
      ? desktopSmartNavPill
      : mobileSmartNavPill;
    const accountsActivePill = allowDesktopMorph
      ? desktopAccountsActivePill
      : mobileAccountsActivePill;
    const scopedChipAccount = activeScopedAccount ?? retainedScopedAccount;
    const actionBadges = aggregateActionBadges(counts);
    const expandTitle = updateHint
      ? `${tr('展开左侧邮箱栏 (Alt+B)', 'Expand sidebar (Alt+B)')} · ${updateHint}`
      : tr('展开左侧邮箱栏 (Alt+B)', 'Expand sidebar (Alt+B)');

    return (
    <>
      {/* 顶部标题栏（浮纸雕版暖石膏底盘，单颗收合按钮锚定右内缘全程连续跟手滑行） */}
      <div className="classic-topbar-root relative border-b border-black/[0.05] dark:border-white/[0.055] shrink-0">
        {allowDesktopMorph && (
          <button
            type="button"
            data-classic-sidebar-toggle="1"
            onClick={() => {
              const liveCollapsed = classicRailShellRef.current
                ? classicRailShellRef.current.dataset.collapsed === '1'
                : desktopCollapsed;
              if (liveCollapsed) {
                onExpandDesktop?.();
              } else {
                onCollapseDesktop();
              }
            }}
            title={
              desktopCollapsed
                ? expandTitle
                : tr('收起为窄轨 (Alt+B)', 'Collapse to mini rail (Alt+B)')
            }
            aria-label={
              desktopCollapsed
                ? tr('展开左侧邮箱栏', 'Expand sidebar')
                : tr('收起为窄轨', 'Collapse to mini rail')
            }
            className="classic-top-collapse-anchor hidden md:flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer desktop-no-drag"
          >
            <span className="pane-anchor-icon-collapse inline-flex items-center justify-center">
              <PanelLeftClose className="w-4 h-4" />
            </span>
            <span className="pane-anchor-icon-expand inline-flex items-center justify-center">
              <PanelLeftOpen className="w-4 h-4" />
            </span>
            {desktopCollapsed && updateState.hasUpdate && (
              <span
                aria-hidden="true"
                data-update-dot="1"
                className="pointer-events-none absolute top-1 right-1 w-[7px] h-[7px] rounded-full bg-tg-accent dark:bg-tg-accent-soft ring-[1.5px] ring-[#fafbfd] dark:ring-tg-canvas"
              />
            )}
          </button>
        )}

      <div className="h-14 px-3 flex items-center justify-between gap-1 shrink-0 desktop-classic-sidebar-topbar desktop-drag-region">
        <div
          aria-hidden={isRail || undefined}
          inert={isRail || undefined}
          className={`classic-top-collapsible-row flex items-center justify-between gap-1 w-full min-w-0 ${
            allowDesktopMorph ? 'md:pr-[32px]' : ''
          }`}
        >
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 desktop-classic-brand-full">
            <img
              src="/icon.svg?v=3"
              alt="MailLite"
              className="w-6 h-6 rounded-[7px] shadow-xs shrink-0"
            />
            <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900 dark:text-tg-text leading-none truncate">
              MailLite
            </span>
          </div>

          {/* 全平台统一：与 TeleMail (/tg) 同源的融合在线状态 × 点击即刷新胶囊（macOS 窗口态紧邻红黄绿交通灯一字居中，Web/Win 态紧邻品牌标识） */}
          <button
            type="button"
            data-classic-sync-trigger="1"
            data-rf-state={refreshPhase}
            data-rf-armed={refreshNumArmed ? '1' : '0'}
            data-compact="0"
            style={
              {
                '--tg-sync-num-w': `${numWidthPx}px`,
              } as React.CSSProperties
            }
            onClick={handleTopbarRefreshClick}
            title={topbarRefreshTooltip}
            aria-label={tr('刷新同步', 'Sync now')}
            className={`tg-count-sync-btn inline-flex items-center shrink-0 tabular-nums cursor-pointer active:scale-[0.92] desktop-no-drag ${
              refreshPhase === 'syncing'
                ? !sseConnected
                  ? 'bg-amber-500/12 text-amber-500 dark:bg-amber-400/16 dark:text-amber-300'
                  : hasAnyAccountError
                  ? 'bg-rose-500/12 text-rose-500 dark:bg-rose-400/16 dark:text-rose-400'
                  : 'bg-black/[0.05] text-[#1d1d1f] dark:bg-white/[0.09] dark:text-white'
                : 'bg-white hover:bg-[#f8f9fb] text-[#1d1d1f] shadow-[0_0_0_0.5px_rgba(0,0,0,0.10),0_1px_2px_rgba(0,0,0,0.05)] dark:bg-white/[0.13] dark:hover:bg-white/[0.18] dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.09)]'
            }`}
          >
            <span className="tg-count-orbit-stage" aria-hidden="true">
              <span className={`tg-count-sync-dot w-1.5 h-1.5 rounded-full ${compactSyncDotCls}`} />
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
                    <linearGradient
                      id={`${cometGradId}-${allowDesktopMorph ? 'd' : 'm'}`}
                      x1="95%"
                      y1="52%"
                      x2="32%"
                      y2="10%"
                    >
                      <stop offset="0%" stopColor="currentColor" stopOpacity="0.16" />
                      <stop offset="52%" stopColor="currentColor" stopOpacity="0.62" />
                      <stop offset="100%" stopColor="currentColor" stopOpacity="1" />
                    </linearGradient>
                  </defs>
                  <path
                    className="tg-count-comet-arc"
                    stroke={`url(#${cometGradId}-${allowDesktopMorph ? 'd' : 'm'})`}
                    d="M 22.5 13 A 9.5 9.5 0 1 1 9.75 4.07"
                  />
                </svg>
              </span>
            </span>
            <span
              ref={allowDesktopMorph ? numMeasureRef : undefined}
              className="tg-count-sync-num text-[11.5px] font-bold leading-none"
            >
              {accounts.length}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">

          <button
            onClick={(e) => {
              triggerMicroFeedback(e.currentTarget, 'theme');
              onToggleTheme();
            }}
            title={themeTooltip}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          <button
            onClick={onOpenSettings}
            data-classic-settings-trigger="1"
            title={(() => {
              const base = IS_LITE_EDITION
                ? tr(
                    '外观主题、代理分流与手机扫码直连设置',
                    'Theme, Proxy Routing & Mobile QR Pairing'
                  )
                : tr(
                    '外观主题、代理分流与通知设置',
                    'Theme, Proxy Routing & Notifications'
                  );
              return updateHint ? `${base} · ${updateHint}` : base;
            })()}
            aria-label={
              updateHint
                ? `${tr('系统设置', 'Settings')} · ${updateHint}`
                : tr('系统设置', 'Settings')
            }
            className="relative p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
          >
            <Settings className="w-4 h-4" />
            {updateState.hasUpdate && (
              <span
                aria-hidden="true"
                data-update-dot="1"
                className="pointer-events-none absolute top-1 right-1 w-[7px] h-[7px] rounded-full bg-tg-accent dark:bg-tg-accent-soft ring-[1.5px] ring-[#fafbfd] dark:ring-tg-canvas"
              />
            )}
          </button>

          {!allowDesktopMorph && (
            <button
              onClick={onCollapseDesktop}
              title={tr('收起为窄轨 (Alt+B)', 'Collapse to mini rail (Alt+B)')}
              aria-label={tr('收起为窄轨', 'Collapse to mini rail')}
              className="hidden md:inline-flex p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}

          <button
            onClick={onCloseMobile}
            title={tr('关闭导航栏', 'Close menu')}
            aria-label={tr('关闭导航栏', 'Close menu')}
            className="md:hidden p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        </div>
      </div>

      {/* macOS 桌面非全屏窗口窄轨态：顶栏 h-14 留给居中原生红黄绿交通灯，正下方平滑撑开首格承接滑落的收合按钮 */}
      {allowDesktopMorph && (
        <div aria-hidden="true" className="classic-mac-rail-toggle-slot" />
      )}
      </div>

      {/* 顶栏下方统一滚动容器：展开态写信条 sticky 吸顶、下方各分组一体滚动；收起态写信/导航/邮箱/底栏工具全员整轨一体滚动 */}
      <div
        ref={allowDesktopMorph ? classicSidebarScrollRef : undefined}
        data-sidebar-scroll="1"
        onScroll={(e) => markQuietPaneScrolling(e.currentTarget)}
        className={`classic-sidebar-scroll-body pane-quiet-scrollbar flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col`}
      >
      {/* 顶部 K1 均衡三胶囊：写信（仅 Full 版） + 官方反馈 + TeleMail 视图切换（展开态吸顶，窄轨态随整轨统一滚动；OnlyIn 极简版视图切换已收进设置与 ⌘K） */}
      {!IS_LITE_EDITION && (
      <div
        className={`classic-nav-section classic-nav-sticky-surface sticky top-0 z-20 p-3 pb-2 space-y-1 shrink-0 ${
          isTriIslands
            ? 'bg-[#fafbfd] dark:bg-tg-canvas'
            : 'bg-[#EFEEEA] dark:bg-[#141416]'
        }`}
      >
        {(() => {
          const feedbackBtnNode = showFeedbackPill ? (
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onClickFeedback?.();
              }}
              title={
                feedbackUnread > 0
                  ? tr(
                      `MailLite 官方反馈 Bot · ${feedbackUnread} 封未读官方回复`,
                      `MailLite Feedback Bot · ${feedbackUnread} unread`
                    )
                  : feedbackTotal > 0
                  ? tr(
                      `查看与 MailLite 官方反馈 Bot 的 ${feedbackTotal} 封对话往来`,
                      `View ${feedbackTotal} emails with MailLite Feedback Bot`
                    )
                  : tr(
                      '与 MailLite 官方反馈 Bot 对话 (feedback@maillite.dev)',
                      'Chat with MailLite Feedback Bot (feedback@maillite.dev)'
                    )
              }
              className={`relative ${
                isEn
                  ? 'px-[7px] gap-1 text-[11.5px] tracking-[-0.01em]'
                  : 'px-2.5 gap-1.5 text-xs'
              } py-2 leading-4 rounded-[10px] border font-medium whitespace-nowrap transition-all flex items-center shrink-0 cursor-pointer ${
                feedbackActive
                  ? 'bg-[#1C1B19] border-[#1C1B19] text-white shadow-2xs dark:bg-[#ECEAE3] dark:border-[#ECEAE3] dark:text-[#141416]'
                  : feedbackUnread > 0
                  ? 'bg-white hover:bg-[#fcfbfa] border-black/[0.11] text-[#1C1B19] shadow-[0_1px_2px_rgba(24,24,27,0.05)] dark:bg-[#232327] dark:hover:bg-[#2A2A2F] dark:border-white/[0.13] dark:text-[#F2F1ED]'
                  : 'classic-outline-chip bg-white/75 hover:bg-white border-black/[0.08] text-[#484641] dark:bg-[#1E1E22] dark:hover:bg-[#26262B] dark:border-white/[0.09] dark:text-[#CECDC7]'
              }`}
            >
              <MessageCircleMore
                className={`${isEn ? 'w-[13px] h-[13px]' : 'w-3.5 h-3.5'} shrink-0 ${
                  feedbackActive
                    ? 'text-white dark:text-[#141416]'
                    : 'text-[#6A6862] dark:text-[#A4A39D]'
                }`}
              />
              <span>{tr('反馈', 'Feedback')}</span>
              {feedbackUnread > 0 && !feedbackActive && (
                <span className="absolute -top-1.5 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-[#DC6850] text-white text-[10px] font-semibold flex items-center justify-center tabular-nums shadow-2xs">
                  {feedbackUnread > 99 ? '99+' : feedbackUnread}
                </span>
              )}
            </button>
          ) : null;

          if (!IS_LITE_EDITION && onOpenCompose) {
            return (
              <div
                data-dock-slot={allowDesktopMorph ? '1' : undefined}
                data-dock-title={tr('撰写新邮件', 'Compose Email')}
                data-dock-badge="C"
                data-dock-sub={tr('打开写信窗口发送或自动存草稿', 'Compose a new message')}
                className={`classic-action-row mb-2.5 flex items-center ${isEn ? 'gap-1' : 'gap-1.5'}`}
              >
                <button
                  type="button"
                  data-dock-item={allowDesktopMorph ? '1' : undefined}
                  onClick={() => {
                    onCloseMobile();
                    onOpenCompose();
                  }}
                  title={isRail ? undefined : tr('撰写新邮件 (C)', 'Compose new email (C)')}
                  aria-label={tr('撰写新邮件', 'Compose new email')}
                  className={`classic-primary-compose-btn mh-pressable flex-1 min-w-0 flex items-center justify-start overflow-hidden ${
                    isEn ? 'px-2.5' : 'px-3'
                  } py-2 leading-4 rounded-[10px] bg-white hover:bg-[#FCFBF9] dark:bg-[#232327] dark:hover:bg-[#2A2A2F] border border-black/[0.09] dark:border-white/[0.10] shadow-[0_1px_2px_rgba(24,24,27,0.06),inset_0_1px_0_rgba(255,255,255,0.92)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)] text-xs font-semibold text-[#1C1B19] dark:text-[#F2F1ED] cursor-pointer`}
                >
                  <span className={`classic-item-lead inline-flex items-center ${isEn ? 'gap-1.5' : 'gap-2'} min-w-0`}>
                    <SquarePen className="classic-primary-compose-icon w-3.5 h-3.5 text-[#3B3935] dark:text-[#DEDCD5] shrink-0 stroke-[1.85]" />
                    <span className="classic-item-detail whitespace-nowrap">{isEn ? 'Write' : '写信'}</span>
                  </span>
                  {!isEn && (
                    <kbd className="classic-item-detail ml-auto text-[10px] font-mono text-[#8A8780] dark:text-[#7E7D78] pl-1 shrink-0">
                      C
                    </kbd>
                  )}
                </button>

                <div
                  aria-hidden={isRail || undefined}
                  inert={isRail || undefined}
                  className={`classic-secondary-actions flex items-center shrink-0 ${isEn ? 'gap-1' : 'gap-1.5'}`}
                >
                  {feedbackBtnNode}

                  <a
                    href="/tg"
                    onClick={(e) => {
                      onSwitchTelegram?.(e);
                      if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
                        onCloseMobile();
                      }
                    }}
                    title={tr('进入 TeleMail 对话看信视图 (/tg)', 'Switch to TeleMail Chat View (/tg)')}
                    className={`classic-outline-chip ${
                      isEn
                        ? 'px-[7px] gap-1 text-[11.5px] tracking-[-0.01em]'
                        : 'px-2.5 gap-1.5 text-xs'
                    } py-2 leading-4 rounded-[10px] border font-medium whitespace-nowrap transition-all bg-white/75 hover:bg-white border-black/[0.08] text-[#484641] dark:bg-[#1E1E22] dark:hover:bg-[#26262B] dark:border-white/[0.09] dark:text-[#CECDC7] flex items-center shrink-0`}
                  >
                    <span className="font-mono text-[11.5px]">/tg</span>
                  </a>
                </div>
              </div>
            );
          }

          return (
            <div
              data-dock-slot={allowDesktopMorph ? '1' : undefined}
              data-dock-title={tr('TeleMail 对话视图', 'TeleMail Chat View')}
              data-dock-badge="/tg"
              data-dock-sub={tr('按联系人聚合像即时通讯一样读信', 'Chat-style email conversations')}
              className="classic-action-row mb-2.5 flex items-center gap-1.5"
            >
              <a
                href="/tg"
                data-dock-item={allowDesktopMorph ? '1' : undefined}
                onClick={(e) => {
                  onSwitchTelegram?.(e);
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
                    onCloseMobile();
                  }
                }}
                title={isRail ? undefined : tr('进入 TeleMail 对话看信视图 (/tg)', 'Switch to TeleMail Chat View (/tg)')}
                className="classic-primary-tg-btn flex-1 min-w-0 flex items-center justify-start overflow-hidden px-2.5 py-2 rounded-[10px] border text-xs font-semibold bg-white hover:bg-[#FCFBF9] border-black/[0.09] text-[#1C1B19] dark:bg-[#232327] dark:hover:bg-[#2A2A2F] dark:border-white/[0.10] dark:text-[#F2F1ED]"
              >
                <span className="classic-item-lead flex items-center gap-1.5 min-w-0">
                  <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                  <span className="classic-item-detail whitespace-nowrap truncate">{tr('TeleMail 对话', 'TeleMail Chat')}</span>
                </span>
                <span className="classic-item-detail ml-auto text-[10px] font-mono opacity-65 shrink-0 pl-1">/tg</span>
              </a>

              {feedbackBtnNode && (
                <div
                  aria-hidden={isRail || undefined}
                  inert={isRail || undefined}
                  className="classic-secondary-actions flex items-center shrink-0"
                >
                  {feedbackBtnNode}
                </div>
              )}
            </div>
          );
        })()}
      </div>
      )}

        <div className="classic-smart-nav-wrap px-3 pt-1 pb-2 space-y-1 shrink-0">
        <div className="classic-section-caption px-2 pb-1 flex items-center justify-between gap-1.5 text-[11px] font-medium tracking-wide text-[#8A8780] dark:text-[#7D7C76] whitespace-nowrap overflow-hidden">
          <span className="classic-item-detail">{tr('智能信箱', 'Mailboxes')}</span>
          <span className="classic-item-detail inline-flex shrink-0">
            <button
              type="button"
              tabIndex={activeScopedAccount ? 0 : -1}
              aria-hidden={!activeScopedAccount || undefined}
              onClick={() => {
                if (!activeScopedAccount) return;
                onSelectFilter(
                  selectedFilter === 'feedback' ? 'all' : selectedFilter,
                  0,
                  'clear_account'
                );
                onCloseMobile();
              }}
              title={
                scopedChipAccount
                  ? tr(
                      `当前智能信箱仅筛选：${scopedChipAccount.display_name || scopedChipAccount.email} · 点击取消并查看全部邮箱`,
                      `Filtering: ${scopedChipAccount.display_name || scopedChipAccount.email} · Click to view all mailboxes`
                    )
                  : undefined
              }
              className={`inline-flex items-center gap-1 max-w-[126px] px-1.5 py-0.5 -mr-1 rounded-md bg-black/[0.045] hover:bg-black/[0.08] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[10.5px] font-medium text-[#4B4944] hover:text-[#18181B] dark:text-[#C5C3BC] dark:hover:text-white transition-[opacity,transform,background-color,color] duration-200 cursor-pointer ${
                activeScopedAccount
                  ? 'opacity-100 scale-100 pointer-events-auto'
                  : 'opacity-0 scale-95 pointer-events-none'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-tg-accent shrink-0" />
              <span className="truncate">
                {scopedChipAccount
                  ? scopedChipAccount.display_name || scopedChipAccount.email.split('@')[0]
                  : ''}
              </span>
              <X className="w-2.5 h-2.5 shrink-0 opacity-70" />
            </button>
          </span>
        </div>
        <div ref={smartNavPill.containerRef} className="relative space-y-1">
          <span
            ref={smartNavPill.pillRef}
            aria-hidden="true"
            className={`anime-sliding-pill anime-sliding-pill-fullwidth rounded-[9px] ${
              selectedAccountId > 0
                ? 'bg-black/[0.045] ring-1 ring-black/[0.07] dark:bg-white/[0.05] dark:ring-white/[0.09]'
                : 'bg-[#E4E1D9] dark:bg-white/[0.095]'
            }`}
          />
        {navItems.map((item) => {
          const active = activeFolderId === 0 && selectedFilter === item.key;
          const showRailBadge =
            item.badge > 0 &&
            (item.key === 'unread' ||
              item.key === 'otp' ||
              (item.key === 'spam' && hasUnreadSpam));
          const navDockBadge =
            item.badge > 0
              ? item.key === 'unread'
                ? tr(`${item.badge} 未读`, `${item.badge} unread`)
                : `${item.badge}`
              : undefined;
          return (
            <div
              key={item.key}
              data-pill-key={item.key}
              data-dock-slot={allowDesktopMorph ? '1' : undefined}
              data-dock-title={item.label}
              data-dock-badge={navDockBadge}
              className="relative z-[1]"
            >
            <button
              data-dock-item={allowDesktopMorph ? '1' : undefined}
              onClick={() => {
                const next = resolveSmartMailboxClick(
                  item.key,
                  selectedAccountId,
                  selectedFilter,
                  activeFolderId
                );
                onSelectFilter(next.filter, next.accountId, 'smart_mailbox');
                onCloseMobile();
              }}
              aria-label={item.label}
              className={`classic-nav-item-btn relative w-full flex items-center justify-start px-2.5 py-[7px] rounded-[9px] text-[13.5px] overflow-hidden cursor-pointer transition-colors ${
                active
                  ? 'text-[#18181B] font-semibold dark:text-[#F5F4F0]'
                  : 'text-[#4B4944] hover:bg-black/[0.035] hover:text-[#18181B] dark:text-[#A6A49E] dark:hover:bg-white/[0.045] dark:hover:text-[#F2F1ED]'
              }`}
            >
              <span className="classic-item-lead flex items-center gap-2.5 shrink-0">
                <span
                  className={`relative inline-flex items-center justify-center shrink-0 ${
                    active
                      ? 'text-[#18181B] dark:text-[#F5F4F0]'
                      : 'text-[#73716A] dark:text-[#8E8C86]'
                  }`}
                >
                  {item.icon}
                </span>
                <span className="classic-item-detail whitespace-nowrap">{item.label}</span>
              </span>
              {showRailBadge && (
                <span
                  aria-hidden={!isRail}
                  className={`classic-item-rail-badge pointer-events-none absolute top-0 right-0 min-w-[16px] h-[14px] px-1 rounded-full text-[8.5px] leading-none font-bold flex items-center justify-center tabular-nums border-[1.5px] border-[#EFEEEA] dark:border-[#141416] ${
                    item.key === 'spam'
                      ? 'bg-rose-600 text-white'
                      : 'bg-[#1C1B19] text-white dark:bg-[#E8E6DF] dark:text-[#141416]'
                  }`}
                >
                  {item.badge > 99 ? '99+' : item.badge}
                </span>
              )}
              {item.badge > 0 && (
                <span
                  className={`classic-item-detail ml-auto text-[12px] tabular-nums shrink-0 ${
                    active
                      ? 'text-[#18181B] font-semibold dark:text-[#F5F4F0]'
                      : item.key === 'spam' && hasUnreadSpam
                      ? 'text-[#B8523D] dark:text-[#E2816B] font-medium'
                      : 'text-[#84817A] dark:text-[#7E7C76]'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
            </div>
          );
        })}
        </div>
        </div>

      {/* 行动分组：待办 / 日程 / 会议 / 稍后处理（通过 CSS Grid 0fr 随左栏丝滑同步折叠，零末尾二次跳变；仅 Full 版展示） */}
      {!IS_LITE_EDITION && (
      <div
        className="classic-rail-fold-grid shrink-0"
        aria-hidden={isRail || undefined}
        inert={isRail || undefined}
      >
        <div className="classic-rail-fold-inner">
        <div
          data-sidebar-actions-group="1"
          className="classic-sidebar-actions-section px-3 py-2 border-t border-black/[0.055] dark:border-white/[0.06]"
        >
            <div className="px-1 pb-1 flex items-center justify-between gap-1.5">
              <button
                type="button"
                onClick={toggleActionsFold}
                aria-expanded={!actionsFolded}
                title={
                  actionsFolded
                    ? tr('展开行动分组', 'Expand actions')
                    : tr('收起行动分组', 'Collapse actions')
                }
                className="flex items-center gap-1 px-1 py-0.5 rounded-md text-[11px] font-medium tracking-wide text-[#7E7B74] hover:text-[#18181B] hover:bg-black/[0.045] dark:text-[#86847E] dark:hover:text-[#F2F1ED] dark:hover:bg-white/[0.06] transition-colors cursor-pointer min-w-0"
              >
                <ChevronRight
                  className={`w-3.5 h-3.5 shrink-0 transition-transform duration-300 ${
                    !actionsFolded ? 'rotate-90' : ''
                  }`}
                />
                <span className="truncate">{tr('行动', 'Actions')}</span>
              </button>
              {actionBadges.total > 0 && (
                <span className="tabular-nums text-[10.5px] opacity-80 pr-1">
                  {formatActionBadgeCount(actionBadges.total)}
                </span>
              )}
            </div>
            <div className={actionsFolded ? 'hidden' : 'space-y-0.5'} data-sidebar-actions-body="1" data-open={!actionsFolded}>
              {SIDEBAR_ACTION_ITEMS.map((item) => {
                const active = activeFolderId === 0 && selectedFilter === item.filter;
                const badgeText = formatActionBadgeCount(actionBadges[item.key]);
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-sidebar-action={item.key}
                    data-active={active ? '1' : '0'}
                    onClick={() => {
                      onSelectFilter(item.filter, selectedAccountId);
                      onCloseMobile();
                    }}
                    title={tr(item.labelZh, item.labelEn)}
                    className={`classic-action-nav-btn relative w-full flex items-center justify-between px-2.5 py-[7px] rounded-[9px] text-[13.5px] overflow-hidden cursor-pointer transition-colors ${
                      active
                        ? selectedAccountId > 0
                          ? 'bg-black/[0.045] ring-1 ring-black/[0.07] dark:bg-white/[0.05] dark:ring-white/[0.09] text-[#18181B] font-semibold dark:text-[#F5F4F0]'
                          : 'bg-[#E4E1D9] dark:bg-white/[0.095] text-[#18181B] font-semibold dark:text-[#F5F4F0]'
                        : 'text-[#4B4944] hover:bg-black/[0.035] hover:text-[#18181B] dark:text-[#A6A49E] dark:hover:bg-white/[0.045] dark:hover:text-[#F2F1ED]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 shrink-0">
                      <span
                        className={`inline-flex items-center justify-center shrink-0 ${
                          active
                            ? 'text-[#18181B] dark:text-[#F5F4F0]'
                            : 'text-[#73716A] dark:text-[#8E8C86]'
                        }`}
                      >
                        {item.key === 'tasks' ? (
                          <ListTodo className="w-4 h-4" />
                        ) : item.key === 'calendar' ? (
                          <CalendarDays className="w-4 h-4" />
                        ) : item.key === 'meetings' ? (
                          <Video className="w-4 h-4" />
                        ) : (
                          <Clock className="w-4 h-4" />
                        )}
                      </span>
                      <span className="whitespace-nowrap">
                        {tr(item.labelZh, item.labelEn)}
                      </span>
                    </span>
                    {badgeText && (
                      <span
                        className={`text-[12px] tabular-nums shrink-0 ${
                          active
                            ? 'text-[#18181B] font-semibold dark:text-[#F5F4F0]'
                            : 'text-[#84817A] dark:text-[#7E7C76]'
                        }`}
                      >
                        {badgeText}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      )}

      {/* 已保存搜索：置顶优先，点击立即回填关键词/账号/视图过滤，悬停可删除 */}
      {savedSearches.length > 0 && (
        <div
          className="classic-rail-fold-grid shrink-0"
          aria-hidden={isRail || undefined}
          inert={isRail || undefined}
        >
        <div className="classic-rail-fold-inner">
        <div className="classic-saved-searches-section px-3 py-2 border-t border-black/[0.055] dark:border-white/[0.06] shrink-0 overflow-hidden">
          <div className="flex items-center justify-between gap-1 px-1 mb-1">
            <span className="text-[11px] font-medium tracking-wide text-[#7E7B74] dark:text-[#86847E]">
              {tr(`已保存搜索 (${savedSearches.length})`, `Saved Searches (${savedSearches.length})`)}
            </span>
            <span className="text-[10px] text-[#9A968E] dark:text-[#6F6D67]">
              {tr('⌘K 可保存', 'Save via ⌘K')}
            </span>
          </div>
          <div className="space-y-0.5 max-h-40 overflow-y-auto pane-quiet-scrollbar">
            {savedSearches.map((item) => (
              <div key={item.id} className="group relative flex items-center">
                <button
                  type="button"
                  onClick={() => {
                    onSelectSavedSearch?.(item);
                    onCloseMobile();
                  }}
                  title={`${item.name}\n${item.query}`}
                  className="w-full min-w-0 flex items-center gap-2 pl-2 pr-7 py-1.5 rounded-lg text-left text-[12.5px] text-[#484641] hover:text-[#18181B] hover:bg-black/[0.045] dark:text-[#BDBBB4] dark:hover:text-[#F5F4F0] dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
                  {item.pinned && (
                    <span className="shrink-0 text-[9.5px] px-1 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                      {tr('置顶', 'Pinned')}
                    </span>
                  )}
                </button>
                {onDeleteSavedSearch && (
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onDeleteSavedSearch(item);
                    }}
                    title={tr(`删除已保存搜索「${item.name}」`, `Delete saved search "${item.name}"`)}
                    aria-label={tr(`删除已保存搜索「${item.name}」`, `Delete saved search "${item.name}"`)}
                    className="absolute right-1.5 p-1 rounded-md text-[#9A968E] hover:text-rose-600 hover:bg-rose-50 dark:text-[#777570] dark:hover:text-rose-300 dark:hover:bg-rose-950/40 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
        </div>
        </div>
      )}

      {/* 联系人分类文件夹（与 TeleMail /tg 自定义文件夹双向同步，支持新建、右键编辑与拖拽排序） */}
      {onSelectFolder && (
        <div
          className="classic-rail-fold-grid shrink-0"
          aria-hidden={isRail || undefined}
          inert={isRail || undefined}
        >
        <div className="classic-rail-fold-inner">
        <div className="classic-folders-section px-3 py-2 border-t border-black/[0.055] dark:border-white/[0.06] shrink-0 overflow-hidden">
          <div
            className="classic-accounts-header-inner flex items-center justify-between gap-1 w-full min-w-0 mb-1"
          >
            <button
              type="button"
              onClick={toggleFoldersFold}
              title={
                foldersFolded
                  ? tr('展开分类文件夹', 'Expand contact folders')
                  : tr('收起分类文件夹', 'Collapse contact folders')
              }
              className="flex items-center gap-1 px-1 py-0.5 rounded-md text-[11px] font-medium tracking-wide text-[#7E7B74] hover:text-[#18181B] hover:bg-black/[0.045] dark:text-[#86847E] dark:hover:text-[#F2F1ED] dark:hover:bg-white/[0.06] transition-colors cursor-pointer min-w-0"
            >
              <ChevronRight
                className={`w-3.5 h-3.5 shrink-0 transition-transform duration-300 ${
                  !foldersFolded ? 'rotate-90' : ''
                }`}
              />
              <span className="truncate">
                {customFolders.length > 0
                  ? tr(`分类文件夹 (${customFolders.length})`, `Folders (${customFolders.length})`)
                  : tr('分类文件夹', 'Folders')}
              </span>
            </button>

            {onOpenCreateFolder && (
              <button
                type="button"
                onClick={() => {
                  onCloseMobile();
                  onOpenCreateFolder();
                }}
                title={tr('新建联系人分类文件夹', 'New contact folder')}
                className="flex items-center gap-0.5 text-xs font-medium px-1.5 py-0.5 rounded-md text-[#484641] hover:text-[#18181B] hover:bg-black/[0.055] dark:text-[#BDBBB4] dark:hover:text-white dark:hover:bg-white/[0.075] transition-colors cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{tr('新建', 'New')}</span>
              </button>
            )}
          </div>

          <div
            className="classic-fold-grid"
            data-open={!foldersFolded}
            aria-hidden={foldersFolded || undefined}
            inert={foldersFolded || undefined}
          >
            <div className="classic-fold-clip">
            <div className="space-y-0.5 max-h-36 overflow-y-auto pane-quiet-scrollbar">
              {customFolders.length === 0 ? (
                onOpenCreateFolder && (
                  <button
                    type="button"
                    onClick={() => {
                      onCloseMobile();
                      onOpenCreateFolder();
                    }}
                    className="w-full px-2.5 py-1.5 rounded-[8px] border border-dashed border-black/[0.10] hover:border-black/[0.22] dark:border-white/[0.10] dark:hover:border-white/[0.22] text-[11.5px] text-[#7E7B74] hover:text-[#18181B] dark:text-[#8E8C86] dark:hover:text-[#F2F1ED] flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{tr('按联系人/域名新建分类', 'Create contact folder')}</span>
                  </button>
                )
              ) : (
                customFolders.map((cf) => {
                  const active = activeFolderId === cf.id;
                  const st = getFolderColorStyles(cf.color);
                  const isDragging = draggingFolderId === cf.id;
                  const isDragOver =
                    dragOverFolderId === cf.id &&
                    draggingFolderId !== null &&
                    draggingFolderId !== cf.id;
                  return (
                    <div
                      key={cf.id}
                      draggable={customFolders.length > 1 && Boolean(onReorderFolders)}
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
                      onClick={() => {
                        onSelectFolder(active ? 0 : cf.id);
                        onCloseMobile();
                      }}
                      onContextMenu={(e) => {
                        if (!onEditFolder) return;
                        e.preventDefault();
                        e.stopPropagation();
                        onEditFolder(cf);
                      }}
                      title={tr(
                        `${cf.name} · 点击筛选分类，右键编辑规则`,
                        `${cf.name} · Click to filter, right-click to edit`
                      )}
                      className={`group w-full px-2.5 py-1.5 rounded-[8px] text-[12.5px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isDragging ? 'opacity-50 scale-[0.98]' : ''
                      } ${
                        isDragOver ? 'ring-2 ring-tg-accent/60' : ''
                      } ${
                        active
                          ? 'bg-[#E4E1D9] text-[#18181B] font-semibold dark:bg-white/[0.095] dark:text-[#F5F4F0]'
                          : 'text-[#4B4944] hover:bg-black/[0.04] hover:text-[#18181B] dark:text-[#A6A49E] dark:hover:bg-white/[0.055] dark:hover:text-[#F2F1ED]'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0 flex-1">
                        {renderTGFolderIcon(cf.icon, `w-3.5 h-3.5 shrink-0 ${st.idleIcon}`)}
                        <span className="truncate">{cf.name}</span>
                      </span>

                      <span className="flex items-center gap-1 shrink-0">
                        {onEditFolder && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onEditFolder(cf);
                            }}
                            title={tr('编辑分类规则', 'Edit folder rules')}
                            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#73716A] dark:text-[#96948E] transition-opacity cursor-pointer"
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                          </button>
                        )}
                        {cf.unread_count > 0 ? (
                          <span className="text-[11px] font-semibold tabular-nums text-tg-accent-ink dark:text-tg-accent-soft">
                            {cf.unread_count > 99 ? '99+' : cf.unread_count}
                          </span>
                        ) : cf.thread_count > 0 ? (
                          <span className="text-[11px] tabular-nums text-[#84817A] dark:text-[#7E7C76]">
                            {cf.thread_count}
                          </span>
                        ) : null}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
            </div>
          </div>
        </div>
        </div>
        </div>
      )}

      {/* 邮箱账号分组标题（支持全部复位、列表 / 2×2 网格切换；窄轨态柔和收拢） */}
      <div className="classic-accounts-header px-3 pt-2.5 pb-1.5 border-t border-black/[0.055] dark:border-white/[0.06] flex items-center justify-between gap-1 overflow-hidden">
        <div
          aria-hidden={isRail || undefined}
          inert={isRail || undefined}
          className="classic-accounts-header-inner flex items-center justify-between gap-1 w-full min-w-0"
        >
        <button
          type="button"
          onClick={toggleAccountsFold}
          title={
            accountsFolded
              ? tr('展开邮箱列表', 'Expand mailboxes')
              : tr('收起邮箱列表', 'Collapse mailboxes')
          }
          className="flex items-center gap-1 px-1 py-1 rounded-md text-[11px] font-medium tracking-wide text-[#7E7B74] hover:text-[#18181B] hover:bg-black/[0.045] dark:text-[#86847E] dark:hover:text-[#F2F1ED] dark:hover:bg-white/[0.06] transition-colors cursor-pointer min-w-0"
        >
          <ChevronRight
            className={`w-3.5 h-3.5 shrink-0 transition-transform duration-300 ${
              !accountsFolded ? 'rotate-90' : ''
            }`}
          />
          <span className="truncate">
            {accountsFolded
              ? tr(`已收起 (${accounts.length})`, `Hidden (${accounts.length})`)
              : tr(`邮箱账号 (${accounts.length})`, `Accounts (${accounts.length})`)}
          </span>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {accounts.length > 0 && (
            <div
              ref={accountsViewPill.containerRef}
              role="group"
              aria-label={tr('切换已绑邮箱视图布局', 'Switch mailbox layout')}
              className="relative inline-flex items-center p-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.06]"
            >
              <span
                ref={accountsViewPill.pillRef}
                aria-hidden="true"
                className="anime-sliding-pill rounded-[5px] bg-white shadow-2xs dark:bg-[#2B2B30]"
              />
              <button
                type="button"
                data-pill-key="list"
                onClick={() => changeAccountsViewMode('list')}
                title={tr('单列拖拽列表视图', 'List view')}
                aria-pressed={accountsViewMode === 'list'}
                className={`relative z-[1] w-5.5 h-5 rounded-[5px] flex items-center justify-center transition-colors cursor-pointer ${
                  accountsViewMode === 'list'
                    ? 'text-[#18181B] dark:text-white'
                    : 'text-[#7A7770] hover:text-[#18181B] dark:text-[#8E8C86] dark:hover:text-white'
                }`}
              >
                <List className="w-3 h-3" />
              </button>
              <button
                type="button"
                data-pill-key="grid"
                onClick={() => changeAccountsViewMode('grid')}
                title={tr('2×2 紧凑卡片视图', '2×2 grid view')}
                aria-pressed={accountsViewMode === 'grid'}
                className={`relative z-[1] w-5.5 h-5 rounded-[5px] flex items-center justify-center transition-colors cursor-pointer ${
                  accountsViewMode === 'grid'
                    ? 'text-[#18181B] dark:text-white'
                    : 'text-[#7A7770] hover:text-[#18181B] dark:text-[#8E8C86] dark:hover:text-white'
                }`}
              >
                <LayoutGrid className="w-3 h-3" />
              </button>
            </div>
          )}

          <button
            onClick={onOpenAddAccount}
            className="flex items-center gap-0.5 text-xs font-medium px-1.5 py-1 rounded-md text-[#484641] hover:text-[#18181B] hover:bg-black/[0.055] dark:text-[#BDBBB4] dark:hover:text-white dark:hover:bg-white/[0.075] transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{tr('添加', 'Add')}</span>
          </button>
        </div>
        </div>
      </div>

      {/* 邮箱账号区域：展开态随中段容器一体自然伸展滚动；窄轨态无裁切一体伸展为高辨识彩字方章+短标轨 */}
      <div
        className={`classic-accounts-stage-host relative flex flex-col ${
          accountsFolded ? 'min-h-[38px]' : ''
        }`}
      >
        <div
          aria-hidden={isRail || undefined}
          inert={isRail || undefined}
          className="classic-accounts-expanded-stage relative flex flex-col"
        >
      <div
        className="classic-accounts-list-fold"
        data-open={!accountsFolded}
        aria-hidden={accountsFolded || undefined}
        inert={accountsFolded || undefined}
      >
        <div className="classic-accounts-list-clip flex flex-col">
        {showAccountFilter && (
          <div className="px-3 pt-1 pb-1.5 shrink-0">
            <div className="relative flex items-center">
              <Search className="w-3 h-3 absolute left-2 text-slate-400 dark:text-tg-subtle pointer-events-none" />
              <input
                type="text"
                value={accountFilterQuery}
                onChange={(e) => setAccountFilterQuery(e.target.value)}
                placeholder={tr('搜索邮箱或分组…', 'Filter accounts or groups…')}
                aria-label={tr('搜索邮箱或分组', 'Filter accounts or groups')}
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                className="w-full pl-6 pr-7 py-1 rounded-lg border border-black/[0.07] dark:border-white/[0.08] bg-white/80 dark:bg-white/[0.04] text-[11.5px] text-[#18181B] dark:text-tg-text placeholder:text-slate-400 dark:placeholder:text-tg-subtle outline-none focus:border-tg-accent"
              />
              {accountFilterQuery && (
                <button
                  type="button"
                  onClick={() => setAccountFilterQuery('')}
                  title={tr('清空筛选', 'Clear filter')}
                  aria-label={tr('清空筛选', 'Clear filter')}
                  className="absolute right-1.5 p-0.5 rounded hover:bg-black/[0.07] dark:hover:bg-white/[0.1] text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        )}
        <div
          data-accounts-list
          className="px-3 pb-3 pt-0.5 space-y-0"
        >
          {IS_LITE_EDITION && hasAnyAccountGroup && (
            <div className="flex flex-wrap items-center gap-1 pb-1.5 pt-0.5">
              {[
                { key: 'all', label: tr('全部', 'All') },
                ...accountGroupNames.map((g) => ({ key: g, label: g })),
                ...(hasUngroupedAccounts
                  ? [{ key: '__ungrouped__', label: tr('未分组', 'Ungrouped') }]
                  : []),
              ].map((chip) => {
                const active = effectiveAccountGroup === chip.key;
                return (
                  <button
                    key={chip.key}
                    type="button"
                    onClick={() => setSelectedAccountGroup(chip.key)}
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium border transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#1C1B19] text-white border-[#1C1B19] dark:bg-[#ECEAE3] dark:text-[#141416] dark:border-[#ECEAE3]'
                        : 'bg-black/[0.04] text-[#57554F] border-black/[0.07] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:text-[#C9C7C0] dark:border-white/[0.08] dark:hover:bg-white/[0.1]'
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          )}
          {accounts.length === 0 ? (
            <div className="mt-3 p-4 rounded-xl bg-white dark:bg-tg-input border border-slate-200/90 dark:border-white/[0.08] text-center">
              <p className="text-xs text-slate-500 dark:text-tg-muted leading-relaxed mb-3">
                {tr(
                  '支持无上限挂载 Gmail、QQ 与 163 邮箱，秒级推送收件',
                  'Connect unlimited Gmail, Outlook, iCloud, QQ & 163 mailboxes with instant push.'
                )}
              </p>
              <button
                onClick={onOpenAddAccount}
                className={`w-full py-1.5 px-3 rounded-lg text-white text-xs font-medium transition-colors cursor-pointer ${
                  IS_LITE_EDITION
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-tg-accent hover:bg-tg-accent-hover'
                }`}
              >
                {tr('+ 立即添加邮箱', '+ Add Mailbox')}
              </button>
            </div>
          ) : visibleAccounts.length === 0 ? (
            <div className="mt-3 p-4 rounded-xl bg-white dark:bg-tg-input border border-slate-200/90 dark:border-white/[0.08] text-center">
              <p className="text-xs text-slate-500 dark:text-tg-muted leading-relaxed mb-2">
                {tr('没有匹配的邮箱账号', 'No mailboxes match your filter')}
              </p>
              <button
                type="button"
                onClick={() => {
                  setAccountFilterQuery('');
                  setSelectedAccountGroup('all');
                }}
                className="text-[11px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
              >
                {tr('清空筛选', 'Clear filter')}
              </button>
            </div>
          ) : accountsViewMode === 'grid' ? (
            <div
              key="accounts-grid"
              ref={(node) => {
                accountsActivePill.containerRef(node);
                if (allowDesktopMorph) desktopAccountsItemsRef.current = node;
              }}
              className="relative grid grid-cols-2 gap-1.5"
            >
              <span
                ref={accountsActivePill.pillRef}
                aria-hidden="true"
                className="anime-sliding-pill rounded-[10px] bg-[#E4E1D9] ring-1 ring-black/[0.13] shadow-2xs dark:bg-white/[0.11] dark:ring-white/[0.18]"
              />
              {visibleAccounts.map((acc) => {
                const active = selectedAccountId === acc.id;
                const unreadActive = active && selectedFilter === 'unread';
                const showUnreadBadge = acc.unread_count > 0 || unreadActive;
                const hasError = acc.status === 'error' && Boolean(acc.last_error);
                const parsedErr = hasError
                  ? parseAccountConnectionError(acc.last_error)
                  : null;
                const cardCls = active
                  ? 'border-transparent text-[#18181B] dark:text-[#F5F4F0]'
                  : hasError
                  ? 'bg-rose-50/45 hover:bg-rose-50/80 border-rose-300/75 dark:bg-rose-950/25 dark:hover:bg-rose-950/40 dark:border-rose-500/35'
                  : 'bg-white/75 hover:bg-white border-black/[0.07] dark:bg-white/[0.035] dark:hover:bg-white/[0.065] dark:border-white/[0.07]';
                const badgeCls = unreadActive
                  ? 'bg-[#1C1B19] text-white dark:bg-[#ECEAE3] dark:text-[#141416]'
                  : 'bg-black/[0.06] text-[#4B4944] hover:bg-[#1C1B19] hover:text-white dark:bg-white/[0.09] dark:text-[#D4D2CC] dark:hover:bg-[#ECEAE3] dark:hover:text-[#141416]';
                const accentColor = resolveAccountAccentColor(acc.accent_color);
                const marks = buildAccountGovernanceMarks(acc, tr);

                return (
                  <div
                    key={acc.id}
                    data-account-item="1"
                    data-pill-key={String(acc.id)}
                    style={accentColor ? { borderColor: accentColor } : undefined}
                    onClick={() => {
                      const next = resolveAccountToggleClick(
                        acc.id,
                        selectedAccountId,
                        selectedFilter
                      );
                      onSelectFilter(next.filter, next.accountId, 'account');
                      onCloseMobile();
                    }}
                    onContextMenu={(e) => openAccountMenu(e, acc)}
                    title={
                      activeContactAccountIds?.has(acc.id)
                        ? `${buildAccountHoverTitle(acc, tr)} · ${tr(
                            '包含当前联系人的往来邮件',
                            'Has emails with current contact'
                          )}`
                        : buildAccountHoverTitle(acc, tr)
                    }
                    data-has-active-contact={
                      activeContactAccountIds?.has(acc.id) ? '1' : '0'
                    }
                    data-acc-active={active ? '1' : '0'}
                    data-acc-err={hasError ? '1' : '0'}
                    className={`classic-account-grid-card group relative z-[1] rounded-[10px] border p-2 flex flex-col gap-1.5 transition-colors cursor-pointer overflow-hidden ${cardCls}`}
                  >
                    <div className="relative flex items-center justify-between gap-1">
                      <span
                        className="relative inline-flex shrink-0 rounded-lg"
                        style={
                          accentColor
                            ? { boxShadow: `0 0 0 1.5px ${accentColor}` }
                            : undefined
                        }
                      >
                        <ProviderBadge provider={acc.provider} />
                        <span className="classic-account-status-ring flex items-center justify-center absolute -bottom-0.5 -right-0.5 p-[1px] rounded-full bg-[#F5F4F0] dark:bg-[#1A1A1E]">
                          {accentColor ? (
                            <span
                              className="block w-[7px] h-[7px] rounded-full"
                              style={{ backgroundColor: accentColor }}
                            />
                          ) : (
                            <AccountStatusDot status={acc.status} error={acc.last_error} />
                          )}
                        </span>
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        {parsedErr ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onEditAccount(acc);
                            }}
                            title={
                              parsedErr.kind === 'auth'
                                ? tr(
                                    '查看认证失败原因并重新认证',
                                    'View error details & re-authenticate'
                                  )
                                : tr(
                                    '查看连接失败原因并修复',
                                    'View error details & fix connection'
                                  )
                            }
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold whitespace-nowrap shrink-0 shadow-2xs cursor-pointer transition-colors"
                          >
                            {parsedErr.kind === 'auth' ? (
                              <KeyRound className="w-2.5 h-2.5" />
                            ) : (
                              <SlidersHorizontal className="w-2.5 h-2.5" />
                            )}
                            <span>
                              {parsedErr.kind === 'auth'
                                ? tr('重认证', 'Re-auth')
                                : tr('修复', 'Fix')}
                            </span>
                          </button>
                        ) : showUnreadBadge ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectFilter(
                                unreadActive ? 'all' : 'unread',
                                acc.id,
                                'account'
                              );
                              onCloseMobile();
                            }}
                            title={
                              unreadActive
                                ? tr(
                                    '当前仅看此邮箱未读邮件 · 点击切回全部邮件',
                                    'Viewing unread only · Click to show all emails'
                                  )
                                : tr(
                                    `点击仅看此邮箱 ${acc.unread_count} 封未读邮件`,
                                    `Click to view ${acc.unread_count} unread emails in this mailbox`
                                  )
                            }
                            className={`text-[10.5px] px-1.5 py-[0.5px] rounded-full font-semibold tabular-nums transition-opacity group-hover:opacity-0 cursor-pointer ${badgeCls}`}
                          >
                            {acc.unread_count}
                          </button>
                        ) : null}
                      </div>

                      {(IS_LITE_EDITION || !parsedErr) && (
                        <div className="absolute right-0 top-1/2 -translate-y-1/2 flex items-center gap-0.5 px-1 py-0.5 rounded-md bg-white/92 dark:bg-[#26262C]/95 shadow-2xs border border-black/[0.06] dark:border-white/[0.08] opacity-0 translate-x-1 pointer-events-none group-hover:opacity-100 group-hover:translate-x-0 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:translate-x-0 focus-within:pointer-events-auto transition-[opacity,transform] duration-150 ease-out">
                          {IS_LITE_EDITION && (
                            <>
                              <button
                                type="button"
                                data-alias-popover-anchor={acc.id}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => handleCopyMailboxAndRadar(e, acc)}
                                title={tr(
                                  '一键复制邮箱地址并开启接码待命',
                                  'Copy email & watch for OTP'
                                )}
                                aria-label={tr(
                                  '一键复制邮箱并开启接码待命',
                                  'Copy email & watch for OTP'
                                )}
                                className="p-0.5 rounded hover:bg-black/[0.07] text-slate-500 hover:text-emerald-600 dark:hover:bg-white/12 dark:text-tg-muted dark:hover:text-emerald-400 cursor-pointer"
                              >
                                {copiedMailboxId === acc.id ? (
                                  <Check className="w-2.5 h-2.5 text-emerald-500" />
                                ) : (
                                  <Copy className="w-2.5 h-2.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                data-alias-popover-anchor={acc.id}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => handleToggleAliasPopover(e, acc)}
                                title={tr(
                                  '生成子地址并开启接码待命',
                                  'Generate sub-address & watch for OTP'
                                )}
                                aria-label={tr(
                                  '生成子地址并开启接码待命',
                                  'Generate sub-address & watch for OTP'
                                )}
                                className="p-0.5 rounded hover:bg-black/[0.07] text-slate-500 hover:text-emerald-600 dark:hover:bg-white/12 dark:text-tg-muted dark:hover:text-emerald-400 cursor-pointer"
                              >
                                <Plus className="w-2.5 h-2.5" />
                              </button>
                            </>
                          )}
                          {!parsedErr && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSyncAccount(acc.id);
                              }}
                              title={tr('立即同步此邮箱', 'Sync this mailbox now')}
                              className="p-0.5 rounded hover:bg-black/[0.07] text-slate-500 hover:text-slate-900 dark:hover:bg-white/12 dark:text-tg-muted dark:hover:text-white cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-2.5 h-2.5 ${
                                  acc.status === 'syncing'
                                    ? 'animate-spin text-blue-600 dark:text-blue-400'
                                    : ''
                                }`}
                              />
                            </button>
                          )}
                          {!parsedErr && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onEditAccount(acc);
                              }}
                              title={tr('查看邮箱详情与配置', 'View mailbox details & settings')}
                              aria-label={tr('查看邮箱详情与配置', 'View mailbox details & settings')}
                              className="p-0.5 rounded hover:bg-black/[0.07] text-slate-500 hover:text-slate-900 dark:hover:bg-white/12 dark:text-tg-muted dark:hover:text-white cursor-pointer"
                            >
                              <SlidersHorizontal className="w-2.5 h-2.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="min-w-0 overflow-hidden text-[11.5px] font-semibold text-slate-800 dark:text-tg-text flex">
                        <CompactAccountLabelText
                          label={
                            parsedErr
                              ? formatAccountCompactLabel(acc, accounts) || acc.email
                              : acc.display_name
                              ? formatAccountCompactLabel(acc, accounts)
                              : acc.email.split('@')[0]
                          }
                        />
                      </div>
                      {parsedErr ? (
                        <div className="text-[10px] leading-snug text-rose-600 dark:text-rose-400 mt-0.5 line-clamp-2 break-words">
                          {parsedErr.summary}
                        </div>
                      ) : (
                        <div className="min-w-0 overflow-hidden text-[10px] text-slate-400 dark:text-tg-subtle mt-0.5 flex">
                          <CompactAccountLabelText label={acc.email} />
                        </div>
                      )}
                      {(marks.group || marks.exclude || marks.pause) && (
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          {marks.group && (
                            <span
                              className="max-w-full truncate text-[9px] leading-tight px-1 py-[1px] rounded bg-black/[0.06] dark:bg-white/[0.08] text-slate-600 dark:text-tg-muted"
                              style={accentColor ? { color: accentColor } : undefined}
                            >
                              {marks.group}
                            </span>
                          )}
                          {marks.exclude && (
                            <span className="text-[9px] leading-tight px-1 py-[1px] rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                              {tr('独立视图', 'Separate View')}
                            </span>
                          )}
                          {marks.pause && (
                            <span className="text-[9px] leading-tight px-1 py-[1px] rounded bg-slate-500/15 text-slate-600 dark:text-slate-300">
                              {tr('已暂停轮询', 'Polling Paused')}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {acc.syncing_full && (
                      <div className="w-full h-1 rounded-full bg-slate-200 dark:bg-white/[0.12] overflow-hidden">
                        <div
                          className="h-full bg-tg-accent dark:bg-tg-accent-soft rounded-full transition-all duration-300"
                          style={{
                            width: `${
                              acc.sync_total && acc.sync_total > 0
                                ? Math.min(
                                    100,
                                    Math.max(
                                      8,
                                      Math.round(
                                        ((acc.sync_synced || 0) / acc.sync_total) * 100
                                      )
                                    )
                                  )
                                : 18
                            }%`,
                          }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              key="accounts-list"
              ref={(node) => {
                accountsActivePill.containerRef(node);
                if (allowDesktopMorph) desktopAccountsItemsRef.current = node;
              }}
              className="relative space-y-1"
            >
              <span
                ref={accountsActivePill.pillRef}
                aria-hidden="true"
                className="anime-sliding-pill anime-sliding-pill-fullwidth rounded-[9px] bg-[#E4E1D9]/95 dark:bg-white/[0.095] before:content-[''] before:absolute before:left-0 before:top-2 before:bottom-2 before:w-[2.5px] before:rounded-full before:bg-[#1C1B19] dark:before:bg-[#E7E4DC]"
              />
              {visibleAccounts.map((acc) => {
              const active = selectedAccountId === acc.id;
              const unreadActive = active && selectedFilter === 'unread';
              const showUnreadBadge = acc.unread_count > 0 || unreadActive;
              const isDragging = draggingAccountId === acc.id;
              const anyDragging = draggingAccountId !== null;
              const dragRingCls =
                'z-20 bg-white text-[#18181B] shadow-md ring-1 ring-black/[0.14] scale-[1.01] dark:bg-[#2A2A2F] dark:text-white dark:ring-white/[0.22]';
              const unreadBadgeCls = unreadActive
                ? 'bg-[#1C1B19] text-white dark:bg-[#ECEAE3] dark:text-[#141416]'
                : 'bg-black/[0.055] text-[#57554F] hover:bg-[#1C1B19] hover:text-white dark:bg-white/[0.08] dark:text-[#C9C7C0] dark:hover:bg-[#ECEAE3] dark:hover:text-[#141416]';

              const hasError = acc.status === 'error' && Boolean(acc.last_error);
              const parsedErr = hasError
                ? parseAccountConnectionError(acc.last_error)
                : null;
              const accentColor = resolveAccountAccentColor(acc.accent_color);
              const marks = buildAccountGovernanceMarks(acc, tr);

              return (
                <div
                  key={acc.id}
                  data-account-item="1"
                  data-pill-key={String(acc.id)}
                  data-account-id={acc.id}
                  data-acc-active={active ? '1' : '0'}
                  style={
                    accentColor
                      ? { boxShadow: `inset 3px 0 0 ${accentColor}` }
                      : undefined
                  }
                  onPointerDown={(e) => handleRowPointerDown(e, acc.id)}
                  onClickCapture={(e) => {
                    if (suppressClickRef.current) {
                      e.preventDefault();
                      e.stopPropagation();
                      suppressClickRef.current = false;
                    }
                  }}
                  onClick={() => {
                    if (suppressClickRef.current) return;
                    const next = resolveAccountToggleClick(
                      acc.id,
                      selectedAccountId,
                      selectedFilter
                    );
                    onSelectFilter(next.filter, next.accountId, 'account');
                    onCloseMobile();
                  }}
                  onContextMenu={(e) => openAccountMenu(e, acc)}
                  title={
                    activeContactAccountIds?.has(acc.id)
                      ? `${buildAccountHoverTitle(acc, tr)} · ${tr(
                          '包含当前联系人的往来邮件',
                          'Has emails with current contact'
                        )}`
                      : buildAccountHoverTitle(acc, tr)
                  }
                  data-has-active-contact={
                    activeContactAccountIds?.has(acc.id) ? '1' : '0'
                  }
                  className={`group relative z-[1] flex flex-col gap-1.5 px-2.5 py-2 rounded-[9px] text-sm transition-colors ${
                    anyDragging ? 'cursor-grabbing' : 'cursor-pointer'
                  } ${
                    isDragging
                      ? dragRingCls
                      : active
                      ? anyDragging
                        ? 'bg-[#E4E1D9]/95 text-[#18181B] font-medium dark:bg-white/[0.095] dark:text-[#F5F4F0]'
                        : 'text-[#18181B] font-medium dark:text-[#F5F4F0]'
                      : anyDragging
                      ? 'text-[#4B4944] dark:text-[#A6A49E]'
                      : 'text-[#4B4944] hover:bg-black/[0.035] hover:text-[#18181B] dark:text-[#A6A49E] dark:hover:bg-white/[0.045] dark:hover:text-[#F2F1ED]'
                  }`}
                >
                  {canReorder && (
                    <span
                      data-drag-handle
                      title={tr('按住上下拖动调整排序', 'Drag to reorder')}
                      className={`absolute -left-1.5 top-1/2 -translate-y-1/2 z-20 p-0.5 rounded text-slate-400 dark:text-tg-subtle touch-none transition-opacity ${
                        isDragging
                          ? 'opacity-100 text-tg-accent dark:text-tg-accent-soft cursor-grabbing'
                          : 'opacity-0 group-hover:opacity-65 hover:!opacity-100 hover:text-slate-700 dark:hover:text-white cursor-grab'
                      }`}
                    >
                      <GripVertical className="w-3 h-3" />
                    </span>
                  )}

                  {/* 顶部主行：服务商徽标（右下嵌在线圆点） + 邮箱标题（100% 稳定宽度零挤压） + 未读数 / 悬停悬浮操作舱 */}
                  <div className="relative flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span
                        className="relative inline-flex shrink-0 rounded-lg"
                        style={
                          accentColor
                            ? { boxShadow: `0 0 0 1.5px ${accentColor}` }
                            : undefined
                        }
                      >
                        <ProviderBadge provider={acc.provider} />
                        <span className="classic-account-status-ring flex items-center justify-center absolute -bottom-0.5 -right-0.5 p-[1.5px] rounded-full bg-[#EFEEEA] dark:bg-[#141416]">
                          {accentColor ? (
                            <span
                              className="block w-[7px] h-[7px] rounded-full"
                              style={{ backgroundColor: accentColor }}
                            />
                          ) : (
                            <AccountStatusDot status={acc.status} error={acc.last_error} />
                          )}
                        </span>
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="min-w-0 overflow-hidden text-[12.5px] leading-snug flex">
                          <CompactAccountLabelText
                            label={
                              acc.display_name
                                ? formatAccountCompactLabel(acc, accounts)
                                : acc.email
                            }
                          />
                        </div>
                        {acc.display_name && (
                          <div
                            data-privacy="identity"
                            className="truncate text-[11px] leading-tight text-[#84817A] dark:text-[#7E7C76] mt-0.5"
                          >
                            {acc.email}
                          </div>
                        )}
                        {(marks.group || marks.exclude || marks.pause) && (
                          <div className="flex flex-wrap items-center gap-1 mt-1">
                            {marks.group && (
                              <span
                                className="max-w-full truncate text-[9.5px] leading-tight px-1 py-[1px] rounded bg-black/[0.06] dark:bg-white/[0.08] text-slate-600 dark:text-tg-muted"
                                style={accentColor ? { color: accentColor } : undefined}
                              >
                                {marks.group}
                              </span>
                            )}
                            {marks.exclude && (
                              <span className="text-[9.5px] leading-tight px-1 py-[1px] rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                {tr('独立视图', 'Separate View')}
                              </span>
                            )}
                            {marks.pause && (
                              <span className="text-[9.5px] leading-tight px-1 py-[1px] rounded bg-slate-500/15 text-slate-600 dark:text-slate-300">
                                {tr('已暂停轮询', 'Polling Paused')}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {showUnreadBadge && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectFilter(
                            unreadActive ? 'all' : 'unread',
                            acc.id,
                            'account'
                          );
                          onCloseMobile();
                        }}
                        title={
                          unreadActive
                            ? tr(
                                '当前仅看此邮箱未读邮件 · 点击切回全部邮件',
                                'Viewing unread only · Click to show all emails'
                              )
                            : tr(
                                `点击仅看此邮箱 ${acc.unread_count} 封未读邮件`,
                                `Click to view ${acc.unread_count} unread emails in this mailbox`
                              )
                        }
                        aria-label={
                          unreadActive
                            ? tr('切回此邮箱全部邮件', 'Show all emails in this mailbox')
                            : tr(
                                `查看此邮箱 ${acc.unread_count} 封未读邮件`,
                                `View ${acc.unread_count} unread emails`
                              )
                        }
                        className={`shrink-0 text-[11px] min-w-[22px] px-1.5 py-0.5 rounded-full font-medium tabular-nums text-center transition-[opacity,background-color,color] duration-150 group-hover:opacity-0 cursor-pointer ${unreadBadgeCls}`}
                      >
                        {acc.unread_count}
                      </button>
                    )}

                    {!anyDragging && (IS_LITE_EDITION || !hasError) && (
                      <div className="absolute right-0 top-1/2 -translate-y-1/2 z-20 flex items-center gap-0.5 px-1 py-0.5 rounded-lg bg-[#EAE8E1]/95 dark:bg-[#222227]/95 backdrop-blur-xs shadow-2xs border border-black/[0.06] dark:border-white/[0.08] opacity-0 translate-x-1 pointer-events-none group-hover:opacity-100 group-hover:translate-x-0 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:translate-x-0 focus-within:pointer-events-auto transition-[opacity,transform] duration-150 ease-out">
                        {IS_LITE_EDITION && (
                          <>
                            <button
                              type="button"
                              data-alias-popover-anchor={acc.id}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => handleCopyMailboxAndRadar(e, acc)}
                              title={tr(
                                '一键复制邮箱地址并开启接码待命',
                                'Copy email & watch for OTP'
                              )}
                              aria-label={tr(
                                '一键复制邮箱并开启接码待命',
                                'Copy email & watch for OTP'
                              )}
                              className="p-1 rounded hover:bg-black/[0.07] text-slate-500 hover:text-emerald-600 dark:hover:bg-white/[0.12] dark:text-tg-muted dark:hover:text-emerald-400 cursor-pointer"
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
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => handleToggleAliasPopover(e, acc)}
                              title={tr(
                                '生成子地址并开启接码待命',
                                'Generate sub-address & watch for OTP'
                              )}
                              aria-label={tr(
                                '生成子地址并开启接码待命',
                                'Generate sub-address & watch for OTP'
                              )}
                              className="p-1 rounded hover:bg-black/[0.07] text-slate-500 hover:text-emerald-600 dark:hover:bg-white/[0.12] dark:text-tg-muted dark:hover:text-emerald-400 cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </>
                        )}
                        {!hasError && onFullSyncAccount && !acc.syncing_full && !acc.sync_queued && acc.enabled && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onFullSyncAccount(acc.id);
                            }}
                            title={
                              acc.full_sync_done
                                ? tr(
                                    '重新扫描并补齐全部历史邮件',
                                    'Re-scan & backfill all historical emails'
                                  )
                                : tr(
                                    '一键拉取此邮箱全部历史邮件',
                                    'Pull all historical emails for this mailbox'
                                  )
                            }
                            className="p-1 rounded hover:bg-black/[0.07] text-slate-500 hover:text-tg-accent-ink dark:hover:bg-white/[0.12] dark:text-tg-muted dark:hover:text-tg-accent-soft cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                          </button>
                        )}
                        {!hasError && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSyncAccount(acc.id);
                            }}
                            title={tr('立即同步此邮箱', 'Sync this mailbox now')}
                            className="p-1 rounded hover:bg-black/[0.07] text-slate-500 hover:text-slate-900 dark:hover:bg-white/[0.12] dark:text-tg-muted dark:hover:text-white cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3 h-3 ${
                                acc.status === 'syncing'
                                  ? 'animate-spin text-tg-accent dark:text-tg-accent-soft'
                                  : ''
                              }`}
                            />
                          </button>
                        )}
                        {!hasError && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onEditAccount(acc);
                            }}
                            title={tr('查看邮箱详情与配置', 'View mailbox details & settings')}
                            aria-label={tr('查看邮箱详情与配置', 'View mailbox details & settings')}
                            className="p-1 rounded hover:bg-black/[0.07] text-slate-500 hover:text-slate-900 dark:hover:bg-white/[0.12] dark:text-tg-muted dark:hover:text-white cursor-pointer"
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 底部全宽扩展块：全量回填进度 或 异常原因与操作胶囊（独占整行宽度，绝不被右侧悬停按钮挤压成竖排） */}
                  {acc.syncing_full ? (
                    <div className="pl-6 space-y-1">
                      <div className="truncate text-[10px] font-medium text-tg-accent-ink dark:text-tg-accent-soft">
                        {tr(
                          `全量回填 ${acc.sync_synced || 0} / ${acc.sync_total || '?'}`,
                          `Backfill ${acc.sync_synced || 0} / ${acc.sync_total || '?'}`
                        )}
                      </div>
                      <div className="w-full h-1 rounded-full bg-slate-200 dark:bg-white/[0.12] overflow-hidden">
                        <div
                          className="h-full bg-tg-accent dark:bg-tg-accent-soft rounded-full transition-all duration-300"
                          style={{
                            width: `${
                              acc.sync_total && acc.sync_total > 0
                                ? Math.min(
                                    100,
                                    Math.max(
                                      6,
                                      Math.round(
                                        ((acc.sync_synced || 0) /
                                          acc.sync_total) *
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
                  ) : acc.sync_queued ? (
                    <div className="pl-6 truncate text-[10px] font-medium text-slate-400 dark:text-tg-subtle">
                      {tr('排队等待全量回填 · 实时收信中', 'Queued for backfill · Live')}
                    </div>
                  ) : null}

                  {parsedErr && (
                    <div className="pl-6 space-y-1.5">
                      <div
                        title={acc.last_error}
                        className="flex items-start gap-1 text-[11px] leading-snug text-rose-600 dark:text-rose-400"
                      >
                        <AlertCircle className="w-3 h-3 shrink-0 mt-0.5" />
                        <span
                          className={
                            active
                              ? 'whitespace-normal break-words'
                              : 'line-clamp-2 break-words'
                          }
                        >
                          {parsedErr.summary}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pl-4">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditAccount(acc);
                          }}
                          title={
                            parsedErr.kind === 'auth'
                              ? tr(
                                  '打开重新认证引导并填写新授权码',
                                  'Open re-authentication guide & enter new app password'
                                )
                              : tr(
                                  '查看完整失败原因并修改连接配置',
                                  'View full error reason & fix connection settings'
                                )
                          }
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[10.5px] font-semibold whitespace-nowrap shrink-0 shadow-2xs cursor-pointer transition-colors"
                        >
                          {parsedErr.kind === 'auth' ? (
                            <KeyRound className="w-2.5 h-2.5 shrink-0" />
                          ) : (
                            <SlidersHorizontal className="w-2.5 h-2.5 shrink-0" />
                          )}
                          <span>
                            {parsedErr.kind === 'auth'
                              ? tr('重新认证', 'Re-auth')
                              : tr('查看并修复', 'Fix')}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSyncAccount(acc.id);
                          }}
                          title={tr('立即重试连接此邮箱', 'Retry connecting this mailbox')}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-200/70 hover:bg-slate-300/80 text-slate-700 dark:bg-white/[0.08] dark:hover:bg-white/[0.15] dark:text-slate-200 text-[10.5px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        >
                          <RefreshCw className="w-2.5 h-2.5 shrink-0" />
                          <span>{tr('重试', 'Retry')}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            </div>
          )}
        </div>
        </div>
      </div>
      <div
        className="classic-accounts-fold-summary"
        data-open={accountsFolded}
        aria-hidden={!accountsFolded}
        inert={!accountsFolded || undefined}
      >
        <div className="px-4 py-2 text-[11px] text-slate-500 dark:text-tg-subtle">
          {tr(
            `${listeningCount} / ${accounts.length} 个邮箱在线监听中`,
            `${listeningCount} / ${accounts.length} listening live`
          )}
        </div>
      </div>

        </div>

        {allowDesktopMorph && (
          <div
            aria-hidden={!isRail || undefined}
            inert={!isRail || undefined}
            className="classic-accounts-rail-stage mh-rail-dock-scroll py-2 px-1 flex flex-col items-center gap-1.5"
          >
            {visibleAccounts.map((acc) => {
              const active = selectedAccountId === acc.id;
              const hasError = acc.status === 'error' && Boolean(acc.last_error);
              const identity = resolveAccountRailIdentity(acc, accounts);
              const groupHint = (acc.group_name || '').trim();
              const accBadge =
                acc.unread_count > 0
                  ? tr(`${acc.unread_count} 未读`, `${acc.unread_count} unread`)
                  : acc.status === 'listening'
                  ? tr('实时监听', 'Live')
                  : acc.status === 'error'
                  ? tr('连接异常', 'Error')
                  : undefined;
              const accSub =
                hasError
                  ? parseAccountConnectionError(acc.last_error).summary
                  : [
                      acc.display_name ? acc.email : '',
                      groupHint ? tr(`分组：${groupHint}`, `Group: ${groupHint}`) : '',
                      tr('右键查看配置', 'Right-click for settings'),
                    ]
                      .filter(Boolean)
                      .join(' · ');
              const customHex = identity.tone.customHex;
              return (
                <div
                  key={acc.id}
                  data-dock-slot="1"
                  data-dock-title={identity.fullLabel}
                  data-dock-badge={accBadge}
                  data-dock-sub={accSub}
                  className="mh-rail-dock-slot w-full flex justify-center"
                >
                  <button
                    type="button"
                    data-dock-item="1"
                    data-rail-account-btn="1"
                    data-acc-active={active ? '1' : '0'}
                    data-acc-err={hasError ? '1' : '0'}
                    onClick={() => {
                      const next = resolveAccountToggleClick(
                        acc.id,
                        selectedAccountId,
                        selectedFilter
                      );
                      onSelectFilter(next.filter, next.accountId, 'account');
                    }}
                    onContextMenu={(e) => openAccountMenu(e, acc)}
                    aria-label={`${identity.fullLabel}${acc.email && identity.fullLabel !== acc.email ? ` (${acc.email})` : ''}`}
                    data-has-active-contact={
                      activeContactAccountIds?.has(acc.id) ? '1' : '0'
                    }
                    className={`classic-rail-account-btn group relative w-[calc(100%-4px)] max-w-[64px] py-1.5 px-0.5 rounded-[11px] flex flex-col items-center gap-1 transition-colors cursor-pointer shrink-0 ${
                      active
                        ? 'bg-[#E4E1D9]/95 dark:bg-white/[0.11] text-[#18181B] dark:text-[#F5F4F0]'
                        : 'hover:bg-black/[0.045] dark:hover:bg-white/[0.06] text-[#4B4944] dark:text-[#C5C3BC]'
                    }`}
                  >
                    {active && (
                      <span
                        aria-hidden="true"
                        style={customHex ? { backgroundColor: customHex } : undefined}
                        className="pointer-events-none absolute left-0.5 top-2.5 bottom-2.5 w-[2.5px] rounded-full bg-[#1C1B19] dark:bg-[#ECEAE3]"
                      />
                    )}
                    <span
                      style={
                        customHex
                          ? ({ '--rail-acc-hex': customHex } as React.CSSProperties)
                          : undefined
                      }
                      className={`classic-rail-account-avatar relative w-9 h-9 rounded-[10px] border-[1.5px] flex items-center justify-center shrink-0 transition-transform ${
                        customHex
                          ? 'classic-rail-avatar-custom'
                          : `${identity.tone.surfaceClass} ${identity.tone.borderClass}`
                      } ${
                        hasError
                          ? '!border-rose-500/80 dark:!border-rose-400/80'
                          : active
                          ? 'shadow-[0_2px_8px_rgba(24,24,27,0.12)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.45)]'
                          : ''
                      }`}
                    >
                      <span
                        data-privacy="identity"
                        className="text-[13px] font-extrabold leading-none tracking-[-0.02em] select-none"
                      >
                        {identity.monogram}
                      </span>

                      <span
                        aria-hidden="true"
                        className="classic-account-status-ring flex items-center justify-center absolute -bottom-1 -right-1 p-[1.5px] rounded-[5px] bg-[#EFEEEA] dark:bg-[#141416] shadow-2xs"
                      >
                        <ProviderBadge provider={acc.provider} size="xs" />
                      </span>

                      <span className="classic-account-status-ring flex items-center justify-center absolute -bottom-0.5 -left-0.5 p-[1.5px] rounded-full bg-[#EFEEEA] dark:bg-[#141416]">
                        <AccountStatusDot status={acc.status} error={acc.last_error} />
                      </span>

                      {acc.unread_count > 0 && (
                        <span
                          className="pointer-events-none absolute -top-1.5 -right-1.5 min-w-[16px] h-[14px] px-1 rounded-full text-[8.5px] leading-none font-bold flex items-center justify-center tabular-nums text-white bg-[#1C1B19] dark:bg-[#ECEAE3] dark:text-[#141416] border-[1.5px] border-[#EFEEEA] dark:border-[#141416]"
                        >
                          {acc.unread_count > 99 ? '99+' : acc.unread_count}
                        </span>
                      )}
                    </span>

                    <span
                      data-privacy="identity"
                      className={`classic-rail-account-label block w-full text-center text-[9.5px] leading-[1.18] truncate px-0.5 ${
                        active
                          ? 'font-bold text-[#18181B] dark:text-white'
                          : 'font-medium text-[#57554F] dark:text-[#B5B3AC]'
                      }`}
                    >
                      {identity.shortLabel}
                    </span>
                  </button>
                </div>
              );
            })}

            <div
              data-dock-slot="1"
              data-dock-title={tr('添加新邮箱', 'Add Mailbox')}
              data-dock-badge="+"
              data-dock-sub={tr('连接 Gmail / Outlook / QQ / 163 / 企业邮箱', 'Connect IMAP / OAuth2 mailbox')}
              className="mh-rail-dock-slot w-full flex justify-center pt-0.5"
            >
              <button
                type="button"
                data-dock-item="1"
                onClick={onOpenAddAccount}
                aria-label={tr('添加新邮箱', 'Add mailbox')}
                className="w-9 h-9 rounded-[10px] border border-dashed border-slate-300 hover:border-tg-accent text-slate-400 hover:text-tg-accent dark:border-white/[0.16] dark:hover:border-tg-accent-soft dark:text-tg-muted dark:hover:text-tg-accent-soft flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 窄轨态底部工具座：位于统一滚动流末尾且带 mt-auto（矮屏/多邮箱可顺畅滚到底，高屏自动贴底；展开态 0fr 隐藏零重复） */}
      {allowDesktopMorph && (
        <div
          aria-hidden={!isRail || undefined}
          inert={!isRail || undefined}
          className="classic-rail-bottom-dock-grid shrink-0"
        >
          <div className="classic-rail-bottom-dock-inner">
            <div className="w-full py-2 border-t border-black/[0.06] dark:border-white/[0.08] flex flex-col items-center gap-1">
              {!IS_LITE_EDITION && (
                <a
                  href="/tg"
                  onClick={onSwitchTelegram}
                  title={tr('进入 TeleMail 对话看信视图 (/tg)', 'Switch to TeleMail Chat View (/tg)')}
                  aria-label="TeleMail (/tg)"
                  className="w-9 h-9 rounded-xl text-tg-accent-ink hover:bg-sky-500/12 dark:text-tg-accent-soft dark:hover:bg-white/[0.09] flex items-center justify-center transition-colors"
                >
                  <MessageSquare className="w-4 h-4" />
                </a>
              )}

              {!IS_LITE_EDITION && showFeedbackPill && (
                <button
                  type="button"
                  onClick={onClickFeedback}
                  title={tr(
                    '与 MailLite 官方反馈 Bot 对话 (feedback@maillite.dev)',
                    'Chat with MailLite Feedback Bot (feedback@maillite.dev)'
                  )}
                  aria-label={tr('官方反馈 Bot', 'Feedback Bot')}
                  className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                    feedbackActive
                      ? IS_LITE_EDITION
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'bg-tg-accent text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09]'
                  }`}
                >
                  <MessageCircleMore className="w-4 h-4" />
                  {feedbackUnread > 0 && !feedbackActive && (
                    <span className="pointer-events-none absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-tg-accent text-white text-[9px] font-bold flex items-center justify-center tabular-nums">
                      {feedbackUnread > 99 ? '99+' : feedbackUnread}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  triggerMicroFeedback(e.currentTarget, 'theme');
                  onToggleTheme();
                }}
                title={themeTooltip}
                aria-label={tr('切换日夜主题', 'Toggle theme')}
                className="w-9 h-9 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09] flex items-center justify-center transition-colors cursor-pointer"
              >
                {resolvedTheme === 'dark' ? (
                  <Sun className="w-4 h-4 text-amber-400" />
                ) : (
                  <Moon className="w-4 h-4" />
                )}
              </button>

              {onOpenShareLinks && accounts.length > 0 && (
                <button
                  type="button"
                  onClick={() => onOpenShareLinks(activeScopedAccount ?? undefined)}
                  title={tr('免密只读临时分享', 'Read-only Share Links')}
                  aria-label={tr('免密只读临时分享', 'Read-only Share Links')}
                  className="w-9 h-9 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09] flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Link2 className="w-4 h-4" />
                </button>
              )}

              <button
                type="button"
                onClick={onOpenSettings}
                title={
                  updateHint
                    ? `${tr('系统设置', 'Settings')} · ${updateHint}`
                    : tr('系统设置', 'Settings')
                }
                aria-label={tr('系统设置', 'Settings')}
                className="relative w-9 h-9 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09] flex items-center justify-center transition-colors cursor-pointer"
              >
                <Settings className="w-4 h-4" />
                {updateState.hasUpdate && (
                  <span
                    aria-hidden="true"
                    data-update-dot="1"
                    className="pointer-events-none absolute top-1.5 right-1.5 w-[7px] h-[7px] rounded-full bg-tg-accent dark:bg-tg-accent-soft ring-[1.5px] ring-[#fafbfd] dark:ring-tg-canvas"
                  />
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>

      {/* 底部吸底固定：免密只读临时分享（CSS Grid 0fr 与窄轨工具座平滑接力，零末尾闪现/跳动） */}
      {onOpenShareLinks && accounts.length > 0 && (
        <div
          className="classic-rail-fold-grid classic-share-links-footer shrink-0"
          aria-hidden={isRail || undefined}
          inert={isRail || undefined}
        >
        <div className="classic-rail-fold-inner">
        <div className="px-3 py-2 border-t border-black/[0.055] dark:border-white/[0.06]">
          <button
            type="button"
            data-classic-sidebar-share-links="1"
            onClick={() => {
              onCloseMobile();
              onOpenShareLinks(activeScopedAccount ?? undefined);
            }}
            title={tr(
              '为白名单收件人创建免登录只读临时分享链接',
              'Create read-only temporary guest links for allowed recipients'
            )}
            className="w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-[12px] font-medium text-[#57554F] hover:text-[#18181B] hover:bg-black/[0.04] dark:text-[#A6A49E] dark:hover:text-[#F2F1ED] dark:hover:bg-white/[0.055] transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <Link2 className="w-3.5 h-3.5 shrink-0 text-[#73716A] dark:text-[#8E8C86]" />
              <span className="truncate">
                {tr('免密只读临时分享', 'Read-only Share Links')}
              </span>
            </span>
            <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-60" />
          </button>
        </div>
        </div>
        </div>
      )}
    </>
    );
  };

  return (
    <>
      {mobileDrawer.mounted && (
        <div
          ref={mobileDrawer.backdropRef}
          onClick={onCloseMobile}
          className="fixed inset-0 z-40 bg-black/45 dark:bg-black/65 backdrop-blur-xs md:hidden"
        >
          <aside
            ref={mobileDrawer.drawerRef}
            onClick={(e) => e.stopPropagation()}
            className="w-64 h-full shrink-0 shadow-2xl bg-[#EFEEEA] dark:bg-[#141416] text-[#272623] dark:text-[#ECEBE6] flex flex-col border-r border-black/[0.065] dark:border-white/[0.07] select-none safe-area-top safe-area-bottom"
          >
            {renderInnerBody(false)}
          </aside>
        </div>
      )}

      <div className="hidden md:flex h-full shrink-0 relative z-10">
        <aside
          ref={classicRailShellRef as React.RefObject<HTMLElement>}
          onMouseMove={handleClassicDockMouseMove}
          onMouseLeave={handleClassicDockMouseLeave}
          onTransitionEnd={(e) => {
            if (e.target === e.currentTarget && e.propertyName === 'width') {
              finishPaneCollapseTransition('left');
            }
          }}
          onClickCapture={() => {
            if (desktopCollapsed) dismissClassicDockPreview();
          }}
          data-collapsed={desktopCollapsed ? '1' : '0'}
          data-motion-ready={motionReady ? '1' : '0'}
          style={
            expandedWidthPx
              ? ({ '--mh-classic-left-w': `${expandedWidthPx}px` } as React.CSSProperties)
              : undefined
          }
          className={`classic-sidebar-shell h-full shrink-0 overflow-hidden select-none safe-area-top safe-area-bottom ${
            isTriIslands
              ? 'bg-[#fafbfd] dark:bg-tg-canvas text-slate-700 dark:text-tg-text border border-[#dce1e9] dark:border-white/[0.10] rounded-2xl shadow-2xs dark:shadow-[0_2px_14px_rgba(0,0,0,0.42)]'
              : 'bg-[#EFEEEA] dark:bg-[#141416] text-[#272623] dark:text-[#ECEBE6] border-r border-black/[0.06] dark:border-white/[0.065]'
          }`}
        >
          {/* 右缘同底色光学羽化帷幕：仅在开合动画期与窄轨态激活，柔化经过右边界的导航标签与胶囊 */}
          <div
            aria-hidden="true"
            className="pane-right-feather-veil classic-pane-feather-veil"
          />

          {/* iPhone Duo 折叠磨砂半透明光学玻璃雾面层 */}
          <div
            aria-hidden="true"
            className="pane-duo-frosted-veil classic-duo-frosted-veil"
          />

          <div className="classic-sidebar-morph-stage flex flex-col h-full w-full relative">
            {renderInnerBody(true)}
          </div>
        </aside>

        {resizeHandle ?? (
          <button
            type="button"
            onClick={() => {
              const liveCollapsed = classicRailShellRef.current
                ? classicRailShellRef.current.dataset.collapsed === '1'
                : desktopCollapsed;
              if (liveCollapsed) {
                onExpandDesktop?.();
              } else {
                onCollapseDesktop();
              }
            }}
            title={
              desktopCollapsed
                ? tr('点击展开左侧邮箱栏 (Alt+B)', 'Expand sidebar (Alt+B)')
                : tr('点击收起为微缩窄轨 (Alt+B)', 'Collapse to mini rail (Alt+B)')
            }
            aria-label={
              desktopCollapsed
                ? tr('展开左侧邮箱栏', 'Expand sidebar')
                : tr('收起为微缩窄轨', 'Collapse to mini rail')
            }
            data-classic-seam-toggle="1"
            className="hidden md:flex items-center justify-center absolute -right-2.5 inset-y-6 w-2.5 cursor-pointer z-20 group desktop-no-drag"
          >
            <span
              className={`w-[3px] h-9 rounded-full transition-colors bg-transparent ${
                IS_LITE_EDITION
                  ? 'group-hover:bg-emerald-500/40'
                  : 'group-hover:bg-tg-accent/45'
              }`}
            />
          </button>
        )}
      </div>

      {accountMenu && (
        <div
          ref={accountMenuRef}
          role="menu"
          data-testid="account-context-menu"
          style={{ left: accountMenu.x, top: accountMenu.y }}
          className="fixed z-[100] w-56 rounded-xl border border-black/10 bg-white/95 p-1 text-sm text-slate-700 shadow-xl backdrop-blur-md dark:border-white/15 dark:bg-[#1e1e23]/95 dark:text-zinc-100"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = accountMenu.acc;
              setAccountMenu(null);
              onEditAccount(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-black/[0.06] dark:hover:bg-white/10"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            {tr('查看邮箱详情与配置', 'View mailbox details & settings')}
          </button>
          {onOpenShareLinks && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = accountMenu.acc;
                setAccountMenu(null);
                onOpenShareLinks(target);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-black/[0.06] dark:hover:bg-white/10"
            >
              <Link2 className="w-3.5 h-3.5 shrink-0 text-blue-500" />
              {tr('免密只读临时分享', 'Read-only temporary share')}
            </button>
          )}
        </div>
      )}

      {renderClassicDockTooltipPortal()}
      {IS_LITE_EDITION && LazyMailAliasPopover && aliasPopover && (
        <Suspense fallback={null}>
          <LazyMailAliasPopover
            account={aliasPopover.account}
            anchorRect={aliasPopover.rect}
            onClose={() => setAliasPopover(null)}
            onStarted={() => setAliasPopover(null)}
          />
        </Suspense>
      )}
    </>
  );
};
