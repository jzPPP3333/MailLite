import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  applyAccountOrder,
  type Account,
  type MessageDetail as MessageDetailType,
  type MessageSummary,
  type OverviewCounts,
  type ProviderPreset,
} from './api/client';
import { Sidebar } from './components/Sidebar';
import { MessageList } from './components/MessageList';
import { MessageDetail } from './components/MessageDetail';
import { AccountModal } from './components/AccountModal';
import { CommandPalette } from './components/CommandPalette';
import { SettingsModal } from './components/SettingsModal';
import {
  upsertAccountInList,
  useMailboxSSE,
  useWakeAutoSync,
} from './hooks/useMailboxSSE';
import { useI18n } from './i18n';
import { useTheme } from './theme';

const PAGE_SIZE = 60;

interface AppProps {
  onNavigateTelegram?: () => void;
}

export const App: React.FC<AppProps> = ({ onNavigateTelegram }) => {
  const { tr } = useI18n();
  const { themeMode, resolvedTheme, setThemeMode, toggleQuickTheme } = useTheme();
  const [counts, setCounts] = useState<OverviewCounts>({
    total: 0,
    unread: 0,
    otp: 0,
    starred: 0,
  });
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);

  const [selectedFilter, setSelectedFilter] = useState<
    'all' | 'unread' | 'otp' | 'starred'
  >('all');
  const [selectedAccountId, setSelectedAccountId] = useState<number>(0);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [totalMessages, setTotalMessages] = useState(0);
  const [loadingList, setLoadingList] = useState(true);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingAccountId, setSyncingAccountId] = useState<number | null>(null);

  const [selectedMessageId, setSelectedMessageId] = useState<number | null>(null);
  const [detail, setDetail] = useState<MessageDetailType | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mh_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileReading, setMobileReading] = useState(false);

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);

  const filterRef = useRef({
    selectedFilter,
    selectedAccountId,
    debouncedSearch,
  });
  filterRef.current = { selectedFilter, selectedAccountId, debouncedSearch };

  const toggleDesktopSidebar = (collapsed: boolean) => {
    setSidebarCollapsed(collapsed);
    try {
      localStorage.setItem('mh_sidebar_collapsed', collapsed ? '1' : '0');
    } catch {
      // ignore
    }
  };

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.getOverview();
      setCounts(data.counts);
      setAccounts(data.accounts);
    } catch {
      // ignore
    }
  }, []);

  const listReqSeqRef = useRef(0);
  const detailReqSeqRef = useRef(0);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const loadMessages = useCallback(
    async (resetOffset = true, currentLen = 0, silent = false) => {
      const seq = ++listReqSeqRef.current;
      if (resetOffset && !silent) setLoadingList(true);
      try {
        const offset = resetOffset ? 0 : currentLen;
        const res = await api.listMessages({
          account_id: selectedAccountId,
          filter: selectedFilter,
          search: debouncedSearch,
          limit: PAGE_SIZE,
          offset,
        });
        if (seq !== listReqSeqRef.current) return;
        setTotalMessages(res.total);
        if (resetOffset) {
          setMessages(res.items);
        } else {
          setMessages((prev) => [...prev, ...res.items]);
        }
      } finally {
        if (seq === listReqSeqRef.current && !silent) {
          setLoadingList(false);
        }
      }
    },
    [selectedAccountId, selectedFilter, debouncedSearch]
  );

  const loadMessagesRef = useRef(loadMessages);
  loadMessagesRef.current = loadMessages;

  useEffect(() => {
    api.getPresets().then(setPresets).catch(() => null);
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 220);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    loadMessages(true, 0);
  }, [loadMessages]);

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

  useMailboxSSE({
    onConnectionChange: setSseConnected,
    onOverviewCounts: setCounts,
    onAccountUpdated: (updated) => {
      setAccounts((prev) => upsertAccountInList(prev, updated));
    },
    onAccountDeleted: (delId) => {
      setAccounts((prev) => prev.filter((a) => a.id !== delId));
      setSelectedAccountId((prev) => (prev === delId ? 0 : prev));
    },
    onAccountsReordered: (orderedIds) => {
      setAccounts((prev) => applyAccountOrder(prev, orderedIds));
    },
    onHistorySyncProgress: (payload) => {
      const cur = filterRef.current;
      const accId = Number(payload.account_id || 0);
      if (cur.selectedAccountId === 0 || cur.selectedAccountId === accId) {
        if (payload.done) {
          if (historyRefreshTimerRef.current) {
            clearTimeout(historyRefreshTimerRef.current);
            historyRefreshTimerRef.current = null;
          }
          loadMessagesRef.current(true, 0, true).catch(() => null);
        } else if (!historyRefreshTimerRef.current) {
          historyRefreshTimerRef.current = setTimeout(() => {
            historyRefreshTimerRef.current = null;
            loadMessagesRef.current(true, 0, true).catch(() => null);
          }, 2000);
        }
      }
    },
    onNewMessage: (incoming) => {
      const cur = filterRef.current;
      const matchAccount =
        cur.selectedAccountId === 0 ||
        cur.selectedAccountId === incoming.account_id;
      const matchFilter =
        cur.selectedFilter === 'all' ||
        (cur.selectedFilter === 'unread' && !incoming.is_read) ||
        (cur.selectedFilter === 'otp' && Boolean(incoming.otp_code)) ||
        (cur.selectedFilter === 'starred' && incoming.is_starred);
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
  });

  const handleSelectFilter = useCallback(
    (filter: 'all' | 'unread' | 'otp' | 'starred', accountId = 0) => {
      setSelectedFilter(filter);
      setSelectedAccountId(accountId);
      setMobileReading(false);
    },
    []
  );

  useEffect(() => {
    const onPopState = (ev: PopStateEvent) => {
      if (ev.state?.mhSubView !== 'detail') {
        setMobileReading(false);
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

  const handleSelectMessage = useCallback(async (msg: MessageSummary) => {
    const seq = ++detailReqSeqRef.current;
    setSelectedMessageId(msg.id);
    if (
      typeof window !== 'undefined' &&
      window.innerWidth < 768 &&
      window.history.state?.mhSubView !== 'detail'
    ) {
      window.history.pushState({ mhSubView: 'detail' }, '', window.location.href);
    }
    setMobileReading(true);
    setLoadingDetail(true);
    try {
      const full = await api.getMessage(msg.id, true);
      if (seq !== detailReqSeqRef.current) return;
      setDetail(full);
      if (!msg.is_read) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, is_read: true } : m))
        );
        if (!sseConnectedRef.current) {
          loadOverview();
        }
      }
    } finally {
      if (seq === detailReqSeqRef.current) {
        setLoadingDetail(false);
      }
    }
  }, [loadOverview]);

  const handleToggleStarInList = async (msg: MessageSummary) => {
    const nextStar = !msg.is_starred;
    setMessages((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, is_starred: nextStar } : m))
    );
    if (detail?.id === msg.id) {
      setDetail({ ...detail, is_starred: nextStar });
    }
    await api.messageAction(nextStar ? 'star' : 'unstar', [msg.id]);
  };

  const handleToggleReadDetail = async (d: MessageDetailType) => {
    const nextRead = !d.is_read;
    setDetail({ ...d, is_read: nextRead });
    setMessages((prev) =>
      prev.map((m) => (m.id === d.id ? { ...m, is_read: nextRead } : m))
    );
    await api.messageAction(nextRead ? 'mark_read' : 'mark_unread', [d.id]);
    if (!sseConnectedRef.current) {
      loadOverview();
    }
  };

  const handleDeleteDetail = async (d: MessageDetailType) => {
    await api.messageAction('delete', [d.id]);
    setMessages((prev) => prev.filter((m) => m.id !== d.id));
    setTotalMessages((t) => Math.max(0, t - 1));
    setDetail(null);
    setSelectedMessageId(null);
    setMobileReading(false);
    if (!sseConnectedRef.current) {
      loadOverview();
    }
  };

  const handleMarkAllRead = useCallback(async () => {
    await api.messageAction('mark_all_read', [], selectedAccountId);
    if (filterRef.current.selectedFilter === 'unread') {
      setMessages([]);
      setTotalMessages(0);
    } else {
      setMessages((prev) => prev.map((m) => ({ ...m, is_read: true })));
    }
    setDetail((prev) => (prev ? { ...prev, is_read: true } : prev));
    loadOverview();
  }, [selectedAccountId, loadOverview]);

  const handleSyncAll = useCallback(async () => {
    setSyncingAll(true);
    try {
      await api.syncAll();
      await Promise.all([loadOverview(), loadMessages(true, 0)]);
    } finally {
      setTimeout(() => setSyncingAll(false), 500);
    }
  }, [loadOverview, loadMessages]);

  const handleSyncSingleAccount = useCallback(
    async (id: number) => {
      setSyncingAccountId(id);
      try {
        await api.syncAccount(id);
        await Promise.all([loadOverview(), loadMessages(true, 0)]);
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

  const liveEditingAccount = useMemo(() => {
    if (!editingAccount) return null;
    return accounts.find((a) => a.id === editingAccount.id) || editingAccount;
  }, [editingAccount, accounts]);

  // 从外部注册页切回本窗口时，自动节流触发一次静默同步
  useWakeAutoSync(() => {
    loadOverview();
    loadMessages(true, 0, true).catch(() => null);
  });

  // 全局键盘快捷键：⌘K / Ctrl+K 聚光灯命令面板、Alt+↑/↓ 切换邮件、Esc 逐级退出
  useEffect(() => {
    const anyModalOpen = accountModalOpen || settingsOpen;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;

      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        if (anyModalOpen && !paletteOpen) return;
        ev.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      if (anyModalOpen || paletteOpen) return;

      const target = ev.target as HTMLElement | null;
      const isEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );

      if (
        ev.altKey &&
        !isEditable &&
        (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') &&
        messages.length > 0
      ) {
        ev.preventDefault();
        const delta = ev.key === 'ArrowDown' ? 1 : -1;
        const curIdx =
          selectedMessageId !== null
            ? messages.findIndex((m) => m.id === selectedMessageId)
            : -1;
        const nextIdx =
          curIdx < 0
            ? delta > 0
              ? 0
              : messages.length - 1
            : (curIdx + delta + messages.length) % messages.length;
        handleSelectMessage(messages[nextIdx]);
        return;
      }

      if (ev.key === 'Escape') {
        if (searchInput) {
          setSearchInput('');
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
    paletteOpen,
    messages,
    selectedMessageId,
    searchInput,
    mobileReading,
    detail,
    handleSelectMessage,
    handleBackMobileFromDetail,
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

  const currentListTitle = useMemo(() => {
    if (selectedAccountId > 0) {
      return activeAccount
        ? activeAccount.display_name || activeAccount.email
        : tr('账号收件箱', 'Mailbox');
    }
    switch (selectedFilter) {
      case 'unread':
        return tr('未读邮件', 'Unread');
      case 'otp':
        return tr('验证码专箱', 'OTP Codes');
      case 'starred':
        return tr('星标邮件', 'Starred');
      default:
        return tr('全部收件', 'All Mail');
    }
  }, [selectedAccountId, activeAccount, selectedFilter, tr]);

  const handleSwitchTGLink = (e: React.MouseEvent<HTMLAnchorElement>) => {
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
  };

  return (
    <div className="h-dvh w-screen flex overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Sidebar
        counts={counts}
        accounts={accounts}
        selectedFilter={selectedFilter}
        selectedAccountId={selectedAccountId}
        sseConnected={sseConnected}
        themeMode={themeMode}
        resolvedTheme={resolvedTheme}
        onToggleTheme={toggleQuickTheme}
        onSwitchTelegram={handleSwitchTGLink}
        desktopCollapsed={sidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onCollapseDesktop={() => toggleDesktopSidebar(true)}
        onSelectFilter={handleSelectFilter}
        onOpenAddAccount={() => {
          setMobileMenuOpen(false);
          setEditingAccount(null);
          setAccountModalOpen(true);
        }}
        onEditAccount={(acc) => {
          setMobileMenuOpen(false);
          setEditingAccount(acc);
          setAccountModalOpen(true);
        }}
        onSyncAccount={handleSyncSingleAccount}
        onFullSyncAccount={handleFullSyncSingleAccount}
        onReorderAccounts={handleReorderAccounts}
        onOpenSettings={() => {
          setMobileMenuOpen(false);
          setSettingsOpen(true);
        }}
      />

      {/* 手机端阅读正文时隐藏列表，桌面端始终并排展示 */}
      <div
        className={`${
          mobileReading ? 'hidden md:flex' : 'flex'
        } w-full md:w-auto h-full shrink-0`}
      >
        <MessageList
          messages={messages}
          total={totalMessages}
          loading={loadingList}
          syncingAll={syncingAll}
          syncingSingleAccount={
            selectedAccountId > 0 && syncingAccountId === selectedAccountId
          }
          activeAccount={activeAccount}
          selectedFilter={selectedFilter}
          selectedMessageId={selectedMessageId}
          searchQuery={searchInput}
          title={currentListTitle}
          sidebarCollapsed={sidebarCollapsed}
          themeMode={themeMode}
          resolvedTheme={resolvedTheme}
          onToggleTheme={toggleQuickTheme}
          onSwitchTelegram={handleSwitchTGLink}
          onExpandSidebar={() => toggleDesktopSidebar(false)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenPalette={() => setPaletteOpen(true)}
          onSearchChange={setSearchInput}
          onSelectFilter={handleSelectFilter}
          onSelectMessage={handleSelectMessage}
          onToggleStar={handleToggleStarInList}
          onMarkAllRead={handleMarkAllRead}
          onSyncAll={handleSyncAll}
          onSyncAccount={handleSyncSingleAccount}
          onLoadMore={() => loadMessages(false, messages.length)}
        />
      </div>

      <div
        className={`${
          mobileReading ? 'flex' : 'hidden md:flex'
        } flex-1 min-w-0 h-full`}
      >
        <MessageDetail
          detail={detail}
          loading={loadingDetail}
          resolvedTheme={resolvedTheme}
          onBackMobile={handleBackMobileFromDetail}
          onOpenPalette={() => setPaletteOpen(true)}
          onToggleRead={handleToggleReadDetail}
          onToggleStar={handleToggleStarInList}
          onDelete={handleDeleteDetail}
        />
      </div>

      {/* ⌘K / Ctrl+K 聚光灯全局搜索与快捷指令面板 */}
      <CommandPalette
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
        onToggleSidebar={() => toggleDesktopSidebar(!sidebarCollapsed)}
        onOpenAddAccount={() => {
          setEditingAccount(null);
          setAccountModalOpen(true);
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleTheme={toggleQuickTheme}
        onSwitchTelegram={onNavigateTelegram}
      />

      <AccountModal
        open={accountModalOpen}
        editingAccount={liveEditingAccount}
        presets={presets}
        onClose={() => setAccountModalOpen(false)}
        onSaved={() => {
          loadOverview();
          loadMessages(true, 0);
        }}
      />

      <SettingsModal
        open={settingsOpen}
        themeMode={themeMode}
        onChangeThemeMode={setThemeMode}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
};
