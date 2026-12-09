import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle, Archive, ArrowLeft, ArrowUpDown, Check, Clock,
  Columns3, Folder, FolderPlus, Inbox, KeyRound, Layers, LayoutGrid,
  ListChecks, Mail, Moon, PanelLeft, Plus, Radio, RefreshCw, Search,
  Settings, SlidersHorizontal, Sparkles, SquarePen, Star, Sun, X,
} from 'lucide-react';
import {
  copyText,
  type Account, type ArchivedSummary, type OTPBotSummary,
  type OverviewCounts, type TGCategoryCounts, type TGCustomFolder,
  type TGListGroupSortMode,
} from '../../api/client';
import { getProviderDotColor } from '../../components/ProviderBadge';
import { UpdateModal } from '../../components/UpdateModal';
import { IS_LITE_EDITION } from '../../edition';
import { useUpdateAvailability } from '../../hooks/useUpdateAvailability';
import { useI18n } from '../../i18n';
import type { ResolvedTheme, ThemeMode } from '../../theme';
import { parseAccountConnectionError } from '../../utils/accountError';
import {
  TG_DISMISSED_OTP_PILL_ID_KEY,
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
import { renderTGFolderIcon } from '../TelegramFolderModal';
import { getFolderColorStyles } from '../tgUtils';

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
  counts: OverviewCounts;
  triageBadgeCount: number;
  searchQuery: string;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  syncingAll: boolean;
  sseConnected: boolean;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  canShowPinnedStrip?: boolean;
  pinnedStripCollapsed?: boolean;
  pinnedStripToggleTitle?: string;
  otpBot?: OTPBotSummary;
  pinnedPreviewDots?: Array<{ gradient: string; pulse?: boolean }>;
  onTogglePinnedStrip?: () => void;
  onToggleSidebar?: () => void;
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
  onOpenCompose: () => void;
  onSyncAll: () => void | Promise<unknown>;
  onSyncAccount?: (id: number) => void | Promise<unknown>;
  onOpenAddAccount: () => void;
  onEditAccount?: (acc: Account) => void;
  onOpenSettings: () => void;
  onOpenUpdates?: () => void;
  onToggleTheme: () => void;
  onSwitchClassic: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}

export const TelegramChatTopBar: React.FC<TelegramChatTopBarProps> = (props) => {
  const {
    viewMode, categoryCounts, folder, customFolders, activeFolderId,
    groupSortMode, viewingArchived, archived, accountScopeId, accounts, counts,
    triageBadgeCount, searchQuery, searchInputRef, syncingAll, sseConnected,
    themeMode, resolvedTheme, canShowPinnedStrip = false, pinnedStripCollapsed = true,
    pinnedStripToggleTitle, otpBot, pinnedPreviewDots, onTogglePinnedStrip, onToggleSidebar, onChangeViewMode,
    onChangeFolder, onChangeActiveFolder, onChangeGroupSortMode,
    onOpenCreateFolder, onEditFolder, onReorderFolders, onToggleArchivedView,
    onChangeAccountScope, onSearchChange, onSearchEnterFirst, onOpenPalette,
    onOpenTriage, onRefreshTriage, onOpenCompose, onSyncAll, onSyncAccount,
    onOpenAddAccount, onEditAccount, onOpenSettings, onOpenUpdates, onToggleTheme,
    onSwitchClassic,
  } = props;

  const { tr, isEn, toggleLang } = useI18n();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const updateShortLabel = formatUpdateShortLabel(updateState, tr);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [mailboxMenuOpen, setMailboxMenuOpen] = useState(false);
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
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

  // 右上角灵动岛胶囊：新验证码到达/新鲜未读时丝滑膨胀为一键复制验证码胶囊，复制完自动液态收回
  const [dismissedOtpId, setDismissedOtpId] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(TG_DISMISSED_OTP_PILL_ID_KEY);
      const parsed = Number(raw || 0);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
      return 0;
    }
  });
  const [liveOtpArrivalId, setLiveOtpArrivalId] = useState<number>(0);
  const [otpCopied, setOtpCopied] = useState(false);
  const [otpPillArmed, setOtpPillArmed] = useState(false);
  const prevOtpMsgIdRef = useRef<number>(otpBot?.last_message_id || 0);
  const otpCopyDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  // 首帧挂载 380ms 后再允许新鲜/未读验证码丝滑膨胀出来，避免静态进页瞬间失去液态变形过程
  useEffect(() => {
    const t = setTimeout(() => setOtpPillArmed(true), 380);
    return () => clearTimeout(t);
  }, []);

  // 监测运行期实时到达的新验证码消息
  useEffect(() => {
    const curId = otpBot?.last_message_id || 0;
    const prevId = prevOtpMsgIdRef.current;
    prevOtpMsgIdRef.current = curId;
    if (curId > 0 && prevId > 0 && curId !== prevId && otpBot?.last_otp_code?.trim()) {
      setLiveOtpArrivalId(curId);
      setOtpCopied(false);
    }
  }, [otpBot?.last_message_id, otpBot?.last_otp_code]);

  const rawOtpCode = (otpBot?.last_otp_code || '').trim();
  const rawOtpMsgId = otpBot?.last_message_id || 0;
  const isOtpIslandActive =
    otpPillArmed &&
    shouldShowDynamicOTPPill({
      lastMessageId: rawOtpMsgId,
      lastOtpCode: rawOtpCode,
      unreadCount: otpBot?.unread_count || 0,
      lastReceivedAt: otpBot?.last_received_at || '',
      dismissedMessageId: dismissedOtpId,
      pinnedStripCollapsed,
      isLiveArrival: liveOtpArrivalId > 0 && liveOtpArrivalId === rawOtpMsgId,
    });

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
    updateFoldersFade();
    const el = foldersScrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateFoldersFade());
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateFoldersFade, viewMode, customFolders.length]);

  useEffect(() => {
    if (!chatMenuOpen && !mailboxMenuOpen && !appMenuOpen) return;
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
      window.removeEventListener('click', closeMenus);
      window.removeEventListener('contextmenu', closeMenus);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [chatMenuOpen, mailboxMenuOpen, appMenuOpen]);

  const sysFollowHint = themeMode === 'system' ? tr('（跟随系统）', ' (System)') : '';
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
  useLayoutEffect(() => {
    const el = numMeasureRef.current;
    if (isDefaultMailboxTrigger && el && el.offsetWidth > 0) {
      const measured = Math.round(el.offsetWidth * 2) / 2;
      setNumWidthPx((prev) => (Math.abs(prev - measured) > 0.2 ? measured : prev));
    } else {
      const estimated = estimateRefreshDigitWidthPx(accounts.length);
      setNumWidthPx((prev) => (Math.abs(prev - estimated) > 0.2 ? estimated : prev));
    }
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
  const showSecondControlBar =
    !viewingArchived &&
    (accounts.length > 0 ||
      (viewMode === 'sender' && customFolders.length > 0) ||
      (canShowPinnedStrip && Boolean(onTogglePinnedStrip)));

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

  return (
    <div className="border-b border-black/[0.08] dark:border-white/[0.09] shrink-0">
      {/* 第一行：54px (h-13.5) 顶栏，左侧「邮箱 × 聊天」点击开聊天功能表 + 右侧紧贴刷新按钮 */}
      <div className="h-13.5 px-3 flex items-center justify-between gap-2 shrink-0 desktop-tg-topbar desktop-drag-region">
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
                className="absolute left-0 top-9 z-40 w-[264px] max-w-[88vw] max-h-[78vh] overflow-y-auto p-1.5 rounded-2xl tg-mac-menu tg-menu-spring text-xs text-[#1d1d1f] dark:text-tg-text desktop-no-drag"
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

        {/* 右侧圆形动作按钮组（经典三栏与邮箱详情入口统一收纳于 App 与功能菜单） */}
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

          {/* 4. 隐藏边栏 */}
          {onToggleSidebar && (
            <button
              type="button"
              onClick={onToggleSidebar}
              title={tr('隐藏边栏', 'Hide sidebar')}
              aria-label={tr('隐藏边栏', 'Hide sidebar')}
              className="hidden md:flex w-7.5 h-7.5 rounded-full tg-mac-icon-btn items-center justify-center transition-all cursor-pointer"
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
          )}

          {/* App 与功能下拉面板（同源 2A 双向弹簧弹出，锚点对齐右上角四宫格按钮） */}
          <div
            ref={appMenuRef}
            role="menu"
            data-menu-open={appMenuOpen ? '1' : '0'}
            aria-hidden={!appMenuOpen}
            style={{ '--tg-menu-origin': 'calc(100% - 14px) -6px' } as React.CSSProperties}
            onClick={(e) => e.stopPropagation()}
            className="absolute right-0 top-9 z-40 w-58 p-1.5 rounded-2xl tg-mac-menu tg-menu-spring text-xs text-[#1d1d1f] dark:text-tg-text desktop-no-drag"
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

              <button
                type="button"
                onClick={() => {
                  setAppMenuOpen(false);
                  onSyncAll();
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-tg-accent ${syncingAll ? 'animate-spin' : ''}`} />
                <span>{tr('立即同步全部邮箱', 'Sync All Mailboxes')}</span>
              </button>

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

              {accounts.length > 0 && onEditAccount && (
                <button
                  type="button"
                  onClick={() => {
                    setAppMenuOpen(false);
                    const targetAcc =
                      (accountScopeId > 0
                        ? accounts.find((a) => a.id === accountScopeId)
                        : undefined) || accounts[0];
                    if (targetAcc) onEditAccount(targetAcc);
                  }}
                  className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-tg-accent" />
                    <span>{tr('查看已添加邮箱详情', 'Mailbox Details & Settings')}</span>
                  </span>
                  <span className="px-1.5 py-0.5 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[10px] font-semibold tabular-nums text-[#6e6e73] dark:text-tg-muted">
                    {accounts.length}
                  </span>
                </button>
              )}

              <a
                href="/"
                onClick={(e) => {
                  setAppMenuOpen(false);
                  onSwitchClassic(e);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <Columns3 className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                <span>{tr('切换到经典三栏视图', 'Classic 3-Pane View')}</span>
              </a>

              <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

              <button
                type="button"
                onClick={() => {
                  onToggleTheme();
                  setAppMenuOpen(false);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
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
                  <span className="text-[10px] text-[#8e8e93]">{tr('自动', 'Auto')}</span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  toggleLang();
                  setAppMenuOpen(false);
                }}
                className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
              >
                <span>{tr('界面语言 (Language)', 'Language (界面语言)')}</span>
                <span className="px-1.5 py-0.5 rounded-md bg-black/[0.06] dark:bg-white/[0.1] text-[10px] font-semibold">
                  {isEn ? '中文' : 'EN'}
                </span>
              </button>

              <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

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

      {/* 按需滑出的内联过滤框（默认折叠，点击右上放大镜或有词时展开） */}
      {showInlineSearch && (
        <div className="px-3 pb-2 shrink-0 tg-pop-in">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[#8e8e93] absolute left-3 pointer-events-none" />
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
                } else if (e.key === 'Escape') {
                  onSearchChange('');
                  setSearchOpen(false);
                }
              }}
              placeholder={tr('过滤列表，或点 ⌘K 全文搜索...', 'Filter list, or click ⌘K...')}
              className="w-full pl-8.5 pr-16 py-1.5 text-xs rounded-xl bg-black/[0.055] dark:bg-tg-input text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] border border-transparent focus:bg-white dark:focus:bg-tg-input focus:border-tg-accent outline-none transition-all"
            />
            <div className="absolute right-1.5 flex items-center gap-1">
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  title={tr('清空关键词', 'Clear')}
                  className="p-0.5 text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={onOpenPalette}
                title={tr('打开聚光灯全文搜索面板 (⌘K)', 'Open Spotlight Search (⌘K)')}
                className="px-1.5 py-0.5 rounded-md bg-white/90 dark:bg-white/[0.1] text-[10px] font-mono text-[#6e6e73] dark:text-tg-muted shadow-2xs cursor-pointer"
              >
                ⌘K
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 第二行紧凑控制条：左侧「全部邮箱 ▾」对话框式下拉选择 + 自定义文件夹（若有），右侧置顶快捷栏 0 高度折叠/展开箭头 */}
      {showSecondControlBar && (
        <div className="px-3 pb-2 flex items-center justify-between gap-2 shrink-0 relative">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {accounts.length > 0 && (
              <div className="relative shrink-0">
                {scopedAccount ? (
                  <div className="inline-flex items-center rounded-full bg-tg-accent/14 dark:bg-tg-accent/25 text-tg-accent-ink dark:text-tg-accent-soft text-[11px] font-medium">
                    <button
                      type="button"
                      data-tg-mailbox-picker-trigger="1"
                      onClick={(e) => {
                        e.stopPropagation();
                        setChatMenuOpen(false);
                        setAppMenuOpen(false);
                        setMailboxMenuOpen((prev) => !prev);
                      }}
                      title={tr('切换筛选邮箱', 'Switch mailbox filter')}
                      className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-l-full hover:bg-tg-accent/15 dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                    >
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${scopedAccountDotCls}`} />
                      <span className="max-w-[120px] truncate">{scopedAccountLabel}</span>
                      {folder === 'unread' && (
                        <span className="text-[10px] opacity-80">· {tr('未读', 'Unread')}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMailboxMenuOpen(false);
                        onChangeAccountScope(0);
                        if (folder === 'unread') onChangeFolder('all');
                      }}
                      title={tr('切回全部邮箱', 'Show all mailboxes')}
                      aria-label={tr('切回全部邮箱', 'Show all mailboxes')}
                      className="pr-2 pl-0.5 py-1 rounded-r-full hover:bg-tg-accent/20 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-tg-mailbox-picker-trigger="1"
                    onClick={(e) => {
                      e.stopPropagation();
                      setChatMenuOpen(false);
                      setAppMenuOpen(false);
                      setMailboxMenuOpen((prev) => !prev);
                    }}
                    title={tr('点击从列表选择收件邮箱', 'Select a mailbox from the list')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                      mailboxMenuOpen
                        ? 'bg-tg-accent text-white shadow-2xs'
                        : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[#3a3a3c] dark:text-tg-text'
                    }`}
                  >
                    <Inbox className="w-3 h-3 shrink-0" />
                    <span>{tr('全部邮箱', 'All Boxes')}</span>
                    {hasAnyAccountError && !mailboxMenuOpen && (
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
                    )}
                  </button>
                )}

                {/* 对标右侧对话顶栏的纵向毛玻璃「全部邮箱」下拉选择器（2A 双向弹簧弹出） */}
                <div
                  ref={mailboxMenuRef}
                  role="menu"
                  data-menu-open={mailboxMenuOpen ? '1' : '0'}
                  aria-hidden={!mailboxMenuOpen}
                  onClick={(e) => e.stopPropagation()}
                  className="absolute left-0 top-8 z-40 w-[268px] max-w-[84vw] p-1.5 rounded-2xl tg-mac-menu tg-menu-spring text-xs text-[#1d1d1f] dark:text-tg-text desktop-no-drag"
                >
                    <div className="px-2.5 py-1 flex items-center justify-between gap-2 text-[10.5px] font-semibold text-[#8e8e93]">
                      <span>
                        {tr(
                          `按收件邮箱筛选 (${accounts.length})`,
                          `Filter by Mailbox (${accounts.length})`
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setMailboxMenuOpen(false);
                          onOpenAddAccount();
                        }}
                        className="inline-flex items-center gap-0.5 text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        <span>{tr('添加', 'Add')}</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        onChangeViewMode('sender');
                        onChangeAccountScope(0);
                        if (folder !== 'all') onChangeFolder('all');
                        setMailboxMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        accountScopeId === 0
                          ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft font-semibold'
                          : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <Inbox className="w-3.5 h-3.5 shrink-0 opacity-80" />
                        <span className="truncate">{tr('全部邮箱', 'All Mailboxes')}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 shrink-0 tabular-nums">
                        {counts.unread > 0 && (
                          <span className="text-[10.5px] text-[#8e8e93]">
                            {counts.unread > 99 ? '99+' : counts.unread}
                          </span>
                        )}
                        {accountScopeId === 0 && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </span>
                    </button>

                    <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

                    <div className="max-h-[52vh] overflow-y-auto space-y-0.5 pr-0.5">
                      {accounts.map((acc) => {
                        const isScoped = viewMode === 'sender' && accountScopeId === acc.id;
                        const isScopedUnread = isScoped && folder === 'unread';
                        const isErr = acc.status === 'error' && Boolean(acc.last_error);
                        const parsedErr = isErr ? parseAccountConnectionError(acc.last_error) : null;
                        const primaryLabel = formatAccountCompactLabel(acc, accounts) || acc.email;
                        const showSubEmail =
                          primaryLabel.toLowerCase() !== acc.email.toLowerCase();
                        const dotCls = isErr ? 'bg-rose-500' : getProviderDotColor(acc.provider);

                        return (
                          <div
                            key={acc.id}
                            role="menuitem"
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
                            title={
                              parsedErr
                                ? `${acc.email} · ${parsedErr.summary}`
                                : tr(
                                    `${acc.email} · 点击筛选此邮箱（右键查看详情）`,
                                    `${acc.email} · Click to filter (right-click for details)`
                                  )
                            }
                            className={`w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                              isScoped
                                ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft font-semibold'
                                : isErr
                                ? 'bg-rose-500/6 hover:bg-rose-500/12'
                                : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0 flex-1">
                              <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls}`} />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate leading-tight">{primaryLabel}</span>
                                {parsedErr ? (
                                  <span className="block text-[10px] font-normal text-rose-500 dark:text-rose-400 truncate mt-0.5">
                                    {parsedErr.summary}
                                  </span>
                                ) : (
                                  showSubEmail && (
                                    <span className="block text-[10px] font-normal text-[#86868b] dark:text-tg-subtle truncate mt-0.5">
                                      {acc.email}
                                    </span>
                                  )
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

          {/* 右侧固定：单形态灵动岛变形胶囊（三圆圈 ⇄ 微缩卡片 物理形变；来验证码时液态膨胀为一键复制验证码胶囊） */}
          {canShowPinnedStrip && onTogglePinnedStrip && (() => {
            const dots =
              pinnedPreviewDots && pinnedPreviewDots.length > 0
                ? pinnedPreviewDots
                : [
                    { gradient: 'from-emerald-400 to-teal-500' },
                    { gradient: 'from-sky-400 to-blue-500' },
                    { gradient: 'from-violet-400 to-indigo-500' },
                  ];
            const isStripOpen = !pinnedStripCollapsed;
            const islandMode: 'otp' | 'card' | 'dots' = isOtpIslandActive
              ? 'otp'
              : isStripOpen
              ? 'card'
              : 'dots';
            const isLongOtp = rawOtpCode.length > 6;

            return (
              <button
                type="button"
                data-tg-pinned-strip-toggle={pinnedStripCollapsed ? 'expand' : 'collapse'}
                data-island={islandMode}
                data-otp-long={isLongOtp ? '1' : '0'}
                data-otp-copied={otpCopied ? '1' : '0'}
                aria-expanded={isStripOpen}
                onClick={() => {
                  if (islandMode === 'otp') {
                    void handleCopyIslandOTP();
                    return;
                  }
                  onTogglePinnedStrip();
                }}
                onContextMenu={(e) => {
                  if (islandMode !== 'otp') return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (rawOtpMsgId > 0) persistDismissedOtpId(rawOtpMsgId);
                  onTogglePinnedStrip();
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
                  className="tg-island-otp-text pointer-events-none absolute inset-y-0 left-[25px] right-[7px] flex items-center justify-center font-mono text-[11px] font-bold tracking-tight tabular-nums whitespace-nowrap"
                >
                  {otpCopied ? tr('已复制', 'Copied') : rawOtpCode}
                </span>
              </button>
            );
          })()}
        </div>
      )}

      {!onOpenUpdates && (
        <UpdateModal open={updateModalOpen} onClose={() => setUpdateModalOpen(false)} />
      )}
    </div>
  );
};
