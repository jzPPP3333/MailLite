import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  ChevronDown,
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
} from 'lucide-react';
import {
  applyAccountOrder,
  type Account,
  type MailFilter,
  type OverviewCounts,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useUpdateAvailability } from '../hooks/useUpdateAvailability';
import { useMiniRailDockDrum } from '../hooks/useVerticalDockDrum';
import { LangSwitchButton, useI18n } from '../i18n';
import type { ResolvedTheme, ThemeMode } from '../theme';
import { maskProxyEndpoint } from '../utils/accountDetail';
import { parseAccountConnectionError } from '../utils/accountError';
import { formatAccountCompactLabel } from '../utils/accountCompactLabel';
import { CompactAccountLabelText } from './CompactAccountLabelText';
import { shouldHideFeedbackBotForOfficialSelf } from '../utils/officialFeedback';
import {
  finishPaneCollapseTransition,
  markQuietPaneScrolling,
} from '../utils/paneMotionCoordinator';
import { formatUpdateBadgeHint } from '../utils/updateAvailability';
import { AccountStatusDot, ProviderBadge } from './ProviderBadge';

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
  const errHint = acc.last_error
    ? ` · ${acc.last_error}`
    : ` · ${tr('右键查看邮箱详情', 'Right-click for mailbox details')}`;
  return `${base}${proxyHint}${errHint}`;
}

interface SidebarProps {
  counts: OverviewCounts;
  accounts: Account[];
  selectedFilter: MailFilter;
  selectedAccountId: number;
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
  onSelectFilter: (filter: MailFilter, accountId?: number) => void;
  onOpenCompose?: () => void;
  onClickFeedback?: () => void;
  onOpenAddAccount: () => void;
  onEditAccount: (acc: Account) => void;
  onSyncAccount: (id: number) => void;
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
  selectedFilter,
  selectedAccountId,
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
  onOpenCompose,
  onClickFeedback,
  onOpenAddAccount,
  onEditAccount,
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

  const classicAccountsRailScrollRef = useRef<HTMLDivElement | null>(null);
  const {
    railShellRef: classicRailShellRef,
    handleDockMouseMove: handleClassicDockMouseMove,
    handleDockMouseLeave: handleClassicDockMouseLeave,
    dismissDockPreview: dismissClassicDockPreview,
    renderDockTooltipPortal: renderClassicDockTooltipPortal,
  } = useMiniRailDockDrum({
    collapsed: desktopCollapsed,
    depsKey: `${accounts.length}:${selectedFilter}:${selectedAccountId}`,
    externalScrollRef: classicAccountsRailScrollRef,
  });

  const [accountsViewMode, setAccountsViewMode] = useState<'list' | 'grid'>(() => {
    try {
      const saved = localStorage.getItem('mh_accounts_view');
      if (saved === 'grid' || saved === 'list') return saved;
    } catch {
      // ignore
    }
    return 'grid';
  });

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

  const renderedAccounts = useMemo(
    () => (dragOrderIds ? applyAccountOrder(accounts, dragOrderIds) : accounts),
    [accounts, dragOrderIds]
  );

  const canReorder = Boolean(onReorderAccounts) && accounts.length > 1;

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
      if (!onReorderRef.current || accountsRef.current.length <= 1) return;
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest('button')) return;

      const onHandle = Boolean(targetEl?.closest('[data-drag-handle]'));
      if (e.pointerType === 'mouse') {
        if (e.button !== 0) return;
      } else {
        if (!onHandle) return;
        e.preventDefault();
      }

      const container = (e.currentTarget as HTMLElement).closest(
        '[data-accounts-list]'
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
      icon: <Inbox className="w-4 h-4" />,
    },
    {
      key: 'unread',
      label: tr('未读邮件', 'Unread'),
      badge: counts.unread,
      icon: <Mail className="w-4 h-4" />,
    },
    {
      key: 'otp',
      label: tr('验证码', 'OTP'),
      badge: counts.otp,
      icon: <KeyRound className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />,
    },
    {
      key: 'starred',
      label: tr('星标邮件', 'Starred'),
      badge: counts.starred,
      icon: <Star className="w-4 h-4 text-amber-500" />,
    },
    ...(showSentNav
      ? [
          {
            key: 'sent' as const,
            label: tr('已发送', 'Sent'),
            badge: counts.sent ?? 0,
            icon: <Send className="w-4 h-4 text-sky-600 dark:text-sky-400" />,
          },
        ]
      : []),
    {
      key: 'spam',
      label: tr('垃圾邮件', 'Spam'),
      badge: spamBadge,
      icon: <ShieldAlert className="w-4 h-4 text-rose-500 dark:text-rose-400" />,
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
  const showFeedbackPill =
    Boolean(onClickFeedback) &&
    !shouldHideFeedbackBotForOfficialSelf(accounts, 0);
  const feedbackActive =
    selectedAccountId === 0 && selectedFilter === 'feedback';
  const feedbackUnread = counts.feedback_unread || 0;
  const feedbackTotal = counts.feedback || 0;

  const renderInnerBody = (allowDesktopMorph: boolean) => {
    const isRail = allowDesktopMorph && desktopCollapsed;
    const expandTitle = updateHint
      ? `${tr('展开左侧邮箱栏 (Alt+B)', 'Expand sidebar (Alt+B)')} · ${updateHint}`
      : tr('展开左侧邮箱栏 (Alt+B)', 'Expand sidebar (Alt+B)');

    return (
    <>
      {/* 顶部标题栏（严格 h-14 px-3 与中岛、右岛顶栏水平贯通对齐；单颗收合按钮锚定右内缘全程连续跟手滑行） */}
      <div className="classic-topbar-root relative border-b border-[#eef1f6] dark:border-white/[0.08] shrink-0">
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
        <div className="flex items-center gap-2 min-w-0 flex-1 desktop-classic-brand-full">
          <img
            src="/icon.svg?v=3"
            alt="MailLite"
            className="w-7 h-7 rounded-lg shadow-xs shrink-0"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-tg-text leading-tight truncate">
              <span className="truncate">MailLite</span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (accounts.length === 0) {
                  onOpenAddAccount();
                  return;
                }
                const target =
                  (selectedAccountId > 0
                    ? accounts.find((a) => a.id === selectedAccountId)
                    : undefined) || accounts[0];
                if (target) onEditAccount(target);
              }}
              title={
                accounts.length === 0
                  ? tr('尚未添加邮箱 · 点击添加', 'No mailbox yet · Click to add')
                  : tr('点击查看已添加邮箱详情与配置', 'Click to view connected mailbox details')
              }
              className="flex items-center gap-1.5 text-[11px] text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white mt-0.5 cursor-pointer transition-colors max-w-full"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  sseConnected
                    ? 'bg-emerald-500 dark:bg-emerald-400'
                    : 'bg-amber-500 dark:bg-amber-400 animate-pulse'
                }`}
              />
              <span className="truncate">
                {!sseConnected
                  ? tr('重连中...', 'Reconnecting...')
                  : tr(`${accounts.length} 邮箱在线`, `${accounts.length} online`)}
              </span>
            </button>
          </div>
        </div>

        {/* macOS 桌面窗口态：左上角由原生红黄绿三点坐镇，同轴展示轻量实时在线指示胶囊（保持空白区可丝滑拖窗） */}
        <button
          type="button"
          onClick={() => {
            if (accounts.length === 0) {
              onOpenAddAccount();
              return;
            }
            const target =
              (selectedAccountId > 0
                ? accounts.find((a) => a.id === selectedAccountId)
                : undefined) || accounts[0];
            if (target) onEditAccount(target);
          }}
          title={
            !sseConnected
              ? tr('MailLite · 实时通道重连中...', 'MailLite · Reconnecting...')
              : accounts.length === 0
              ? tr('MailLite · 点击添加第一个邮箱', 'MailLite · Click to add mailbox')
              : tr(
                  `MailLite · ${listeningCount} / ${accounts.length} 个邮箱在线监听中 · 点击查看邮箱详情`,
                  `MailLite · ${listeningCount} / ${accounts.length} mailboxes online · Click for details`
                )
          }
          className="items-center gap-1.5 min-w-0 shrink overflow-hidden whitespace-nowrap px-2 py-0.5 rounded-full bg-black/[0.035] hover:bg-black/[0.07] dark:bg-white/[0.055] dark:hover:bg-white/[0.1] border border-black/[0.05] dark:border-white/[0.07] text-[11px] font-medium text-slate-600 dark:text-tg-muted tabular-nums desktop-classic-brand-compact cursor-pointer transition-colors"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              sseConnected
                ? 'bg-emerald-500 dark:bg-emerald-400'
                : 'bg-amber-500 dark:bg-amber-400 animate-pulse'
            }`}
          />
          <span>
            {!sseConnected
              ? tr('重连中', 'Syncing')
              : tr(`${accounts.length} 邮箱`, `${accounts.length} boxes`)}
          </span>
        </button>

        <div className="flex items-center gap-0.5 shrink-0">
          <LangSwitchButton
            compact
            className="text-slate-500 hover:text-slate-900 hover:bg-black/[0.06] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.09]"
          />

          <button
            onClick={onToggleTheme}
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

      {/* 顶部 K1 均衡三胶囊：写信（仅 Full 版） + 官方反馈 + TeleMail 视图切换 + 智能聚合视图（单 DOM 原位连续收束） */}
      <div className="classic-nav-section p-3 space-y-1 shrink-0">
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
              } py-2 leading-4 rounded-[10px] border font-semibold whitespace-nowrap transition-all flex items-center shrink-0 cursor-pointer ${
                feedbackActive
                  ? IS_LITE_EDITION
                    ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                    : 'bg-tg-accent border-tg-accent text-white shadow-xs'
                  : feedbackUnread > 0
                  ? 'bg-tg-accent/12 hover:bg-tg-accent/20 border-tg-accent/30 text-tg-accent-ink dark:text-tg-accent-soft'
                  : 'classic-outline-chip bg-slate-100 hover:bg-slate-200/80 border-slate-200/90 text-slate-700 dark:bg-tg-panel dark:hover:bg-tg-panel-alt dark:border-white/[0.09] dark:text-tg-text'
              }`}
            >
              <MessageCircleMore
                className={`${isEn ? 'w-[13px] h-[13px]' : 'w-3.5 h-3.5'} shrink-0 ${
                  feedbackActive
                    ? 'text-white'
                    : feedbackUnread > 0
                    ? 'text-tg-accent-ink dark:text-tg-accent-soft'
                    : 'text-slate-500 dark:text-tg-muted'
                }`}
              />
              <span>{tr('反馈', 'Feedback')}</span>
              {feedbackUnread > 0 && !feedbackActive && (
                <span className="absolute -top-1.5 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-tg-accent text-white text-[10px] font-bold flex items-center justify-center tabular-nums shadow-2xs">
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
                className={`classic-action-row mb-2 flex items-center ${isEn ? 'gap-1' : 'gap-1.5'}`}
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
                  className={`classic-primary-compose-btn flex-1 min-w-0 flex items-center justify-between overflow-hidden ${
                    isEn ? 'px-2' : 'px-2.5'
                  } py-2 leading-4 rounded-[10px] bg-white dark:bg-tg-panel hover:bg-slate-50 dark:hover:bg-tg-panel-alt border border-slate-200/90 dark:border-white/[0.09] shadow-2xs text-xs font-semibold text-slate-800 dark:text-tg-text cursor-pointer`}
                >
                  <span className={`inline-flex items-center ${isEn ? 'gap-1.5' : 'gap-1.5'} min-w-0`}>
                    <SquarePen className="classic-primary-compose-icon w-3.5 h-3.5 text-tg-accent-ink dark:text-tg-accent-soft shrink-0" />
                    <span className="classic-item-detail whitespace-nowrap">{isEn ? 'Write' : '写信'}</span>
                  </span>
                  {!isEn && (
                    <kbd className="classic-item-detail text-[10px] font-mono text-slate-400 dark:text-tg-subtle ml-1 shrink-0">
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
                    className={`${
                      isEn
                        ? 'px-[7px] gap-1 text-[11.5px] tracking-[-0.01em]'
                        : 'px-2.5 gap-1.5 text-xs'
                    } py-2 leading-4 rounded-[10px] border font-semibold whitespace-nowrap transition-all bg-sky-500/10 hover:bg-sky-500/18 border-tg-accent/25 text-tg-accent-ink dark:text-tg-accent-soft flex items-center shrink-0`}
                  >
                    <MessageSquare className={`${isEn ? 'w-[13px] h-[13px]' : 'w-3.5 h-3.5'} shrink-0`} />
                    <span>/tg</span>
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
              className="classic-action-row mb-2 flex items-center gap-1.5"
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
                className="classic-primary-tg-btn flex-1 min-w-0 flex items-center justify-between overflow-hidden px-2.5 py-2 rounded-[10px] border text-xs font-semibold bg-sky-500/10 hover:bg-sky-500/18 border-tg-accent/25 text-tg-accent-ink dark:text-tg-accent-soft"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                  <span className="classic-item-detail whitespace-nowrap truncate">{tr('TeleMail 对话', 'TeleMail Chat')}</span>
                </span>
                <span className="classic-item-detail text-[10px] opacity-75 shrink-0 ml-1">/tg</span>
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

        <div className="classic-section-caption px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-slate-400 dark:text-tg-subtle whitespace-nowrap overflow-hidden">
          <span className="classic-item-detail">{tr('智能信箱', 'Mailboxes')}</span>
        </div>
        {navItems.map((item) => {
          const active = selectedAccountId === 0 && selectedFilter === item.key;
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
              data-dock-slot={allowDesktopMorph ? '1' : undefined}
              data-dock-title={item.label}
              data-dock-badge={navDockBadge}
            >
            <button
              data-dock-item={allowDesktopMorph ? '1' : undefined}
              onClick={() => {
                onSelectFilter(item.key, 0);
                onCloseMobile();
              }}
              aria-label={item.label}
              className={`classic-nav-item-btn relative w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-sm overflow-hidden cursor-pointer ${
                active
                  ? IS_LITE_EDITION
                    ? 'bg-emerald-600 text-white font-medium shadow-xs'
                    : 'bg-tg-accent text-white font-medium shadow-xs'
                  : 'text-slate-700 hover:bg-black/[0.055] hover:text-slate-900 dark:text-tg-text/90 dark:hover:bg-white/[0.075] dark:hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5 shrink-0">
                <span className="relative inline-flex items-center justify-center shrink-0">
                  {active ? (
                    <span className="text-white">{item.icon}</span>
                  ) : (
                    item.icon
                  )}
                  {showRailBadge && (
                    <span
                      aria-hidden={!isRail}
                      className={`classic-item-rail-badge pointer-events-none absolute -top-1.5 -right-2 min-w-[16px] h-[16px] px-1 rounded-full text-[9.5px] font-bold flex items-center justify-center tabular-nums border-[1.5px] border-[#fafbfd] dark:border-tg-canvas ${
                        item.key === 'otp'
                          ? 'bg-emerald-600 text-white'
                          : item.key === 'spam'
                          ? 'bg-rose-600 text-white'
                          : IS_LITE_EDITION
                          ? 'bg-emerald-600 text-white'
                          : 'bg-tg-accent text-white'
                      }`}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </span>
                <span className="classic-item-detail whitespace-nowrap">{item.label}</span>
              </span>
              {item.badge > 0 && (
                <span
                  className={`classic-item-detail text-xs px-1.5 py-0.5 rounded-full font-medium tabular-nums shrink-0 ${
                    active
                      ? 'bg-white/20 text-white'
                      : item.key === 'otp'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                      : item.key === 'spam' && hasUnreadSpam
                      ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      : 'bg-slate-200/90 text-slate-700 dark:bg-tg-panel dark:text-tg-muted'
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

      {/* 邮箱账号分组标题（含列表 / 2×2 网格视图切换器；窄轨态柔和收拢为居中微线） */}
      <div className="classic-accounts-header px-3 pt-2.5 pb-1.5 border-t border-[#eef1f6] dark:border-white/[0.08] flex items-center justify-between gap-1 shrink-0 overflow-hidden">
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
          className="flex items-center gap-1 px-1 py-1 rounded-md text-[11px] font-semibold tracking-wider text-slate-500 hover:text-slate-900 hover:bg-black/[0.055] dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.075] transition-colors cursor-pointer min-w-0"
        >
          {accountsFolded ? (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="truncate">
            {accountsFolded
              ? tr(`已收起 (${accounts.length})`, `Hidden (${accounts.length})`)
              : tr(`已绑邮箱 (${accounts.length})`, `Accounts (${accounts.length})`)}
          </span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {accounts.length > 0 && (
            <div
              role="group"
              aria-label={tr('切换已绑邮箱视图布局', 'Switch mailbox layout')}
              className="inline-flex items-center p-0.5 rounded-md bg-slate-200/75 dark:bg-[#141416] dark:border dark:border-white/[0.06]"
            >
              <button
                type="button"
                onClick={() => changeAccountsViewMode('list')}
                title={tr('单列拖拽列表视图', 'List view')}
                aria-pressed={accountsViewMode === 'list'}
                className={`w-5.5 h-5 rounded-[5px] flex items-center justify-center transition-colors cursor-pointer ${
                  accountsViewMode === 'list'
                    ? 'bg-white text-slate-900 shadow-2xs dark:bg-tg-panel-alt dark:text-white'
                    : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
                }`}
              >
                <List className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => changeAccountsViewMode('grid')}
                title={tr('2×2 紧凑卡片视图', '2×2 grid view')}
                aria-pressed={accountsViewMode === 'grid'}
                className={`w-5.5 h-5 rounded-[5px] flex items-center justify-center transition-colors cursor-pointer ${
                  accountsViewMode === 'grid'
                    ? 'bg-white text-slate-900 shadow-2xs dark:bg-tg-panel-alt dark:text-white'
                    : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
                }`}
              >
                <LayoutGrid className="w-3 h-3" />
              </button>
            </div>
          )}

          <button
            onClick={onOpenAddAccount}
            className={`flex items-center gap-0.5 text-xs font-semibold px-1.5 py-1 rounded-md transition-colors cursor-pointer ${
              IS_LITE_EDITION
                ? 'text-emerald-600 hover:text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400 dark:hover:bg-white/[0.08]'
                : 'text-tg-accent-ink hover:text-tg-accent-hover hover:bg-tg-accent/10 dark:text-tg-accent-soft dark:hover:text-tg-accent-bright dark:hover:bg-white/[0.08]'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{tr('添加', 'Add')}</span>
          </button>
        </div>
        </div>
      </div>

      {/* 邮箱账号滚动区：展开态支持单列拖拽与 2×2 微卡，收起时定宽无换行柔和叠化为单列服务商徽标轨 */}
      <div className="flex-1 min-h-0 relative flex flex-col overflow-hidden">
        <div
          aria-hidden={isRail || undefined}
          inert={isRail || undefined}
          className="classic-accounts-expanded-stage flex-1 min-h-0 flex flex-col"
        >
      {!accountsFolded ? (
        <div
          data-accounts-list
          onScroll={(e) => markQuietPaneScrolling(e.currentTarget)}
          className="pane-quiet-scrollbar flex-1 overflow-y-auto px-3 pb-3 pt-0.5"
        >
          {renderedAccounts.length === 0 ? (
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
          ) : accountsViewMode === 'grid' ? (
            <div className="grid grid-cols-2 gap-1.5">
              {renderedAccounts.map((acc) => {
                const active = selectedAccountId === acc.id;
                const unreadActive = active && selectedFilter === 'unread';
                const showUnreadBadge = acc.unread_count > 0 || unreadActive;
                const hasError = acc.status === 'error' && Boolean(acc.last_error);
                const parsedErr = hasError
                  ? parseAccountConnectionError(acc.last_error)
                  : null;
                const activeCls = active
                  ? IS_LITE_EDITION
                    ? 'bg-white border-emerald-400 ring-2 ring-emerald-500/15 dark:bg-tg-surface dark:border-emerald-400/55 dark:ring-emerald-500/20'
                    : 'bg-white border-tg-accent/60 ring-2 ring-tg-accent/12 dark:bg-tg-surface dark:border-tg-accent-soft/55 dark:ring-tg-accent/20'
                  : hasError
                  ? 'bg-rose-50/40 hover:bg-rose-50/75 border-rose-300/80 dark:bg-rose-950/25 dark:hover:bg-rose-950/40 dark:border-rose-500/35'
                  : 'bg-white hover:bg-slate-50/90 border-slate-200/85 dark:bg-tg-panel dark:hover:bg-tg-panel-alt dark:border-white/[0.08]';
                const badgeCls = unreadActive
                  ? IS_LITE_EDITION
                    ? 'bg-emerald-600 text-white shadow-2xs ring-1 ring-emerald-500/40'
                    : 'bg-tg-accent text-white shadow-2xs ring-1 ring-tg-accent-soft/40'
                  : IS_LITE_EDITION
                  ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-600 hover:text-white dark:bg-emerald-500/20 dark:text-emerald-300 dark:hover:bg-emerald-500 dark:hover:text-white'
                  : 'bg-tg-accent/10 text-tg-accent-ink hover:bg-tg-accent hover:text-white dark:bg-tg-accent/22 dark:text-tg-accent-soft dark:hover:bg-tg-accent dark:hover:text-white';

                return (
                  <div
                    key={acc.id}
                    onClick={() => {
                      onSelectFilter('all', acc.id);
                      onCloseMobile();
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onEditAccount(acc);
                    }}
                    title={buildAccountHoverTitle(acc, tr)}
                    data-acc-active={active ? '1' : '0'}
                    data-acc-err={hasError ? '1' : '0'}
                    className={`classic-account-grid-card group relative rounded-[10px] border p-2 flex flex-col gap-1.5 transition-all cursor-pointer overflow-hidden ${activeCls}`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <ProviderBadge provider={acc.provider} />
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
                        ) : (
                          <div
                            className={`${
                              active ? 'flex' : 'hidden group-hover:flex'
                            } items-center gap-0.5`}
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSyncAccount(acc.id);
                              }}
                              title={tr('立即同步此邮箱', 'Sync this mailbox now')}
                              className="p-0.5 rounded hover:bg-slate-200/80 text-slate-400 hover:text-slate-800 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-2.5 h-2.5 ${
                                  acc.status === 'syncing'
                                    ? 'animate-spin text-blue-600 dark:text-blue-400'
                                    : ''
                                }`}
                              />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onEditAccount(acc);
                              }}
                              title={tr('查看邮箱详情与配置', 'View mailbox details & settings')}
                              aria-label={tr('查看邮箱详情与配置', 'View mailbox details & settings')}
                              className="p-0.5 rounded hover:bg-slate-200/80 text-slate-400 hover:text-slate-800 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
                            >
                              <SlidersHorizontal className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        )}

                        {showUnreadBadge && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectFilter(unreadActive ? 'all' : 'unread', acc.id);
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
                            className={`text-[10.5px] px-1.5 py-[0.5px] rounded-full font-semibold tabular-nums transition-colors cursor-pointer ${badgeCls}`}
                          >
                            {acc.unread_count}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <AccountStatusDot status={acc.status} error={acc.last_error} />
                        <span className="min-w-0 flex-1 overflow-hidden text-[11.5px] font-semibold text-slate-800 dark:text-tg-text flex">
                          <CompactAccountLabelText
                            label={
                              parsedErr
                                ? formatAccountCompactLabel(acc, accounts) || acc.email
                                : acc.display_name
                                ? formatAccountCompactLabel(acc, accounts)
                                : acc.email.split('@')[0]
                            }
                          />
                        </span>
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
            <div className="space-y-1">
              {renderedAccounts.map((acc) => {
              const active = selectedAccountId === acc.id;
              const unreadActive = active && selectedFilter === 'unread';
              const showUnreadBadge = acc.unread_count > 0 || unreadActive;
              const isDragging = draggingAccountId === acc.id;
              const anyDragging = draggingAccountId !== null;
              const activeRingCls = IS_LITE_EDITION
                ? 'bg-white text-slate-900 shadow-2xs ring-1 ring-emerald-500/45 dark:bg-tg-panel-alt dark:text-white dark:ring-emerald-500/50'
                : 'bg-white text-slate-900 shadow-2xs ring-1 ring-tg-accent/40 dark:bg-tg-panel-alt dark:text-white dark:ring-tg-accent-soft/50';
              const dragRingCls = IS_LITE_EDITION
                ? 'z-10 bg-white text-slate-900 shadow-md ring-2 ring-emerald-500/65 scale-[1.01] dark:bg-tg-elevated dark:text-white dark:ring-emerald-400/65'
                : 'z-10 bg-white text-slate-900 shadow-md ring-2 ring-tg-accent/65 scale-[1.01] dark:bg-tg-elevated dark:text-white dark:ring-tg-accent-soft/65';
              const unreadBadgeCls = unreadActive
                ? IS_LITE_EDITION
                  ? 'bg-emerald-600 text-white shadow-2xs ring-1 ring-emerald-500/40'
                  : 'bg-tg-accent text-white shadow-2xs ring-1 ring-tg-accent-soft/40'
                : IS_LITE_EDITION
                ? 'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-600 hover:text-white dark:bg-emerald-500/20 dark:text-emerald-300 dark:hover:bg-emerald-500 dark:hover:text-white'
                : 'bg-tg-accent/14 text-tg-accent-ink hover:bg-tg-accent hover:text-white dark:bg-tg-accent/22 dark:text-tg-accent-soft dark:hover:bg-tg-accent dark:hover:text-white';

              const hasError = acc.status === 'error' && Boolean(acc.last_error);
              const parsedErr = hasError
                ? parseAccountConnectionError(acc.last_error)
                : null;

              return (
                <div
                  key={acc.id}
                  data-account-id={acc.id}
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
                    onSelectFilter('all', acc.id);
                    onCloseMobile();
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onEditAccount(acc);
                  }}
                  title={buildAccountHoverTitle(acc, tr)}
                  className={`group relative flex flex-col gap-1.5 px-2 py-2 rounded-lg text-sm transition-all ${
                    anyDragging ? 'cursor-grabbing' : 'cursor-pointer'
                  } ${
                    isDragging
                      ? dragRingCls
                      : active
                      ? activeRingCls
                      : anyDragging
                      ? 'text-slate-700 dark:text-tg-text/90'
                      : 'text-slate-700 hover:bg-black/[0.05] hover:text-slate-900 dark:text-tg-text/90 dark:hover:bg-white/[0.065] dark:hover:text-white'
                  }`}
                >
                  {/* 顶部主行：拖拽手柄 + 服务商徽标 + 邮箱标题 + 悬停工具/未读数（水平对齐不随下方多行悬浮错位） */}
                  <div className="flex items-center justify-between gap-1 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      {canReorder && (
                        <span
                          data-drag-handle
                          title={tr('按住上下拖动调整排序', 'Drag to reorder')}
                          className={`-ml-0.5 p-0.5 rounded text-slate-400 dark:text-tg-subtle touch-none shrink-0 transition-opacity ${
                            isDragging
                              ? 'opacity-100 text-tg-accent dark:text-tg-accent-soft cursor-grabbing'
                              : 'opacity-55 md:opacity-0 md:group-hover:opacity-70 hover:!opacity-100 hover:text-slate-700 dark:hover:text-white cursor-grab'
                          }`}
                        >
                          <GripVertical className="w-3.5 h-3.5" />
                        </span>
                      )}
                      <ProviderBadge provider={acc.provider} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <AccountStatusDot status={acc.status} error={acc.last_error} />
                          <span className="min-w-0 flex-1 overflow-hidden text-xs font-medium flex">
                            <CompactAccountLabelText
                              label={
                                acc.display_name
                                  ? formatAccountCompactLabel(acc, accounts)
                                  : acc.email
                              }
                            />
                          </span>
                        </div>
                        {acc.display_name && (
                          <div
                            data-privacy="identity"
                            className="truncate text-[11px] text-slate-400 dark:text-tg-subtle pl-3"
                          >
                            {acc.email}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 ml-1 shrink-0">
                      {!anyDragging && !hasError && (
                        <div
                          className={`${
                            active ? 'flex' : 'hidden group-hover:flex'
                          } items-center gap-0.5`}
                        >
                          {onFullSyncAccount && !acc.syncing_full && !acc.sync_queued && acc.enabled && (
                            <button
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
                          <button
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
                          <button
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
                        </div>
                      )}

                      {showUnreadBadge && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectFilter(unreadActive ? 'all' : 'unread', acc.id);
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
                          className={`text-[11px] min-w-[22px] px-1.5 py-0.5 rounded-full font-medium tabular-nums text-center transition-colors cursor-pointer ${unreadBadgeCls}`}
                        >
                          {acc.unread_count}
                        </button>
                      )}
                    </div>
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
      ) : (
        <div className="px-4 py-2 text-[11px] text-slate-500 dark:text-tg-subtle">
          {tr(
            `${listeningCount} / ${accounts.length} 个邮箱在线监听中`,
            `${listeningCount} / ${accounts.length} listening live`
          )}
        </div>
      )}
        </div>

        {allowDesktopMorph && (
          <div
            ref={classicAccountsRailScrollRef}
            onScroll={(e) => markQuietPaneScrolling(e.currentTarget)}
            aria-hidden={!isRail || undefined}
            inert={!isRail || undefined}
            className="classic-accounts-rail-stage mh-rail-dock-scroll pane-quiet-scrollbar overflow-y-auto py-1.5 flex flex-col items-center gap-1.5"
          >
            {renderedAccounts.map((acc) => {
              const active = selectedAccountId === acc.id;
              const label = acc.display_name || acc.email;
              const accBadge =
                acc.unread_count > 0
                  ? tr(`${acc.unread_count} 未读`, `${acc.unread_count} unread`)
                  : acc.status === 'listening'
                  ? tr('实时监听', 'Live')
                  : acc.status === 'error'
                  ? tr('连接异常', 'Error')
                  : undefined;
              const accSub =
                acc.status === 'error' && acc.last_error
                  ? parseAccountConnectionError(acc.last_error).summary
                  : acc.display_name
                  ? `${acc.email} · ${tr('右键查看配置', 'Right-click for settings')}`
                  : tr('点击筛选收件 · 右键查看邮箱配置', 'Click to filter · Right-click for settings');
              return (
                <div
                  key={acc.id}
                  data-dock-slot="1"
                  data-dock-title={label}
                  data-dock-badge={accBadge}
                  data-dock-sub={accSub}
                  className="mh-rail-dock-slot"
                >
                  <button
                    type="button"
                    data-dock-item="1"
                    onClick={() => onSelectFilter('all', acc.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onEditAccount(acc);
                    }}
                    aria-label={label}
                    className={`relative w-10 h-10 rounded-xl border flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                      active
                        ? IS_LITE_EDITION
                          ? 'bg-white border-emerald-400 ring-2 ring-emerald-500/20 dark:bg-tg-surface dark:border-emerald-400/60'
                          : 'bg-white border-tg-accent/60 ring-2 ring-tg-accent/20 dark:bg-tg-surface dark:border-tg-accent-soft/60'
                        : 'bg-white hover:bg-slate-50 border-slate-200/85 dark:bg-tg-panel dark:hover:bg-tg-panel-alt dark:border-white/[0.08]'
                    }`}
                  >
                    <ProviderBadge provider={acc.provider} size="md" />
                    <span className="absolute -bottom-0.5 -right-0.5 p-[1.5px] rounded-full bg-[#fafbfd] dark:bg-tg-canvas">
                      <AccountStatusDot status={acc.status} error={acc.last_error} />
                    </span>
                    {acc.unread_count > 0 && (
                      <span
                        className={`pointer-events-none absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full text-[9.5px] font-bold flex items-center justify-center tabular-nums text-white border-[1.5px] border-[#fafbfd] dark:border-tg-canvas ${
                          IS_LITE_EDITION ? 'bg-emerald-600' : 'bg-tg-accent'
                        }`}
                      >
                        {acc.unread_count > 99 ? '99+' : acc.unread_count}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}

            <div
              data-dock-slot="1"
              data-dock-title={tr('添加新邮箱', 'Add Mailbox')}
              data-dock-badge="+"
              data-dock-sub={tr('连接 Gmail / Outlook / QQ / 163 / 企业邮箱', 'Connect IMAP / OAuth2 mailbox')}
              className="mh-rail-dock-slot"
            >
              <button
                type="button"
                data-dock-item="1"
                onClick={onOpenAddAccount}
                aria-label={tr('添加新邮箱', 'Add mailbox')}
                className="w-9.5 h-9.5 rounded-xl border border-dashed border-slate-300 hover:border-tg-accent text-slate-400 hover:text-tg-accent dark:border-white/[0.15] dark:hover:border-tg-accent-soft dark:text-tg-muted dark:hover:text-tg-accent-soft flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 窄轨态底部工具座：/tg 视图切换 + 官方反馈 + 主题切换 + 系统设置（展开态 0fr 隐藏零重复） */}
      {allowDesktopMorph && (
        <div
          aria-hidden={!isRail || undefined}
          inert={!isRail || undefined}
          className="classic-rail-bottom-dock-grid shrink-0"
        >
          <div className="classic-rail-bottom-dock-inner">
            <div className="w-full py-2 border-t border-[#eef1f6] dark:border-white/[0.08] flex flex-col items-center gap-1">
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

              {showFeedbackPill && (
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
                onClick={onToggleTheme}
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
    </>
    );
  };

  return (
    <>
      {mobileOpen && (
        <div
          onClick={onCloseMobile}
          className="fixed inset-0 z-40 bg-black/45 dark:bg-black/65 backdrop-blur-xs md:hidden"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="h-full w-64 shadow-2xl"
          >
            <aside className="w-64 h-full shrink-0 bg-[#fafbfd] dark:bg-tg-canvas text-slate-700 dark:text-tg-text flex flex-col border-r border-black/[0.08] dark:border-white/[0.09] select-none safe-area-top safe-area-bottom">
              {renderInnerBody(false)}
            </aside>
          </div>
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
          className="classic-sidebar-shell h-full shrink-0 bg-[#fafbfd] dark:bg-tg-canvas text-slate-700 dark:text-tg-text border border-[#dce1e9] dark:border-white/[0.10] rounded-2xl shadow-2xs dark:shadow-[0_2px_14px_rgba(0,0,0,0.42)] overflow-hidden select-none safe-area-top safe-area-bottom"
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

      {renderClassicDockTooltipPortal()}
    </>
  );
};
