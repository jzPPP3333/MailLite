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
import { SettingsModal } from './components/SettingsModal';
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

  const loadMessages = useCallback(
    async (resetOffset = true, currentLen = 0, silent = false) => {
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
        setTotalMessages(res.total);
        if (resetOffset) {
          setMessages(res.items);
        } else {
          setMessages((prev) => [...prev, ...res.items]);
        }
      } finally {
        if (!silent) setLoadingList(false);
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

  useEffect(() => {
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let historyRefreshTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      es = new EventSource('/api/events');
      es.onopen = () => setSseConnected(true);
      es.onerror = () => {
        setSseConnected(false);
        es?.close();
        retryTimer = setTimeout(connect, 2500);
      };
      es.onmessage = (ev) => {
        try {
          const pkt = JSON.parse(ev.data);
          if (pkt.type === 'overview_counts' && pkt.payload) {
            setCounts(pkt.payload);
          } else if (pkt.type === 'account_updated' && pkt.payload) {
            const updated: Account = pkt.payload;
            setAccounts((prev) => {
              const exists = prev.some((a) => a.id === updated.id);
              if (!exists) return [...prev, updated];
              return prev.map((a) => (a.id === updated.id ? updated : a));
            });
          } else if (pkt.type === 'account_deleted' && pkt.payload) {
            const delId = pkt.payload.id;
            setAccounts((prev) => prev.filter((a) => a.id !== delId));
          } else if (
            pkt.type === 'accounts_reordered' &&
            Array.isArray(pkt.payload?.ordered_ids)
          ) {
            setAccounts((prev) =>
              applyAccountOrder(prev, pkt.payload.ordered_ids)
            );
          } else if (pkt.type === 'history_sync_progress' && pkt.payload) {
            const cur = filterRef.current;
            const accId = Number(pkt.payload.account_id || 0);
            if (cur.selectedAccountId === 0 || cur.selectedAccountId === accId) {
              if (pkt.payload.done) {
                if (historyRefreshTimer) {
                  clearTimeout(historyRefreshTimer);
                  historyRefreshTimer = null;
                }
                loadMessagesRef.current(true, 0, true).catch(() => null);
              } else if (!historyRefreshTimer) {
                historyRefreshTimer = setTimeout(() => {
                  historyRefreshTimer = null;
                  loadMessagesRef.current(true, 0, true).catch(() => null);
                }, 2000);
              }
            }
          } else if (pkt.type === 'new_message' && pkt.payload) {
            const incoming: MessageSummary = pkt.payload;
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
              setMessages((prev) => {
                if (prev.some((m) => m.id === incoming.id)) return prev;
                setTotalMessages((t) => t + 1);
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
        } catch {
          // ignore
        }
      };
    };

    connect();
    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      if (historyRefreshTimer) clearTimeout(historyRefreshTimer);
      es?.close();
    };
  }, []);

  const handleSelectFilter = (
    filter: 'all' | 'unread' | 'otp' | 'starred',
    accountId = 0
  ) => {
    setSelectedFilter(filter);
    setSelectedAccountId(accountId);
    setMobileReading(false);
  };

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

  const handleSelectMessage = async (msg: MessageSummary) => {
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
      setDetail(full);
      if (!msg.is_read) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, is_read: true } : m))
        );
      }
    } finally {
      setLoadingDetail(false);
    }
  };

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
  };

  const handleDeleteDetail = async (d: MessageDetailType) => {
    await api.messageAction('delete', [d.id]);
    setMessages((prev) => prev.filter((m) => m.id !== d.id));
    setTotalMessages((t) => Math.max(0, t - 1));
    setDetail(null);
    setSelectedMessageId(null);
    setMobileReading(false);
  };

  const handleMarkAllRead = async () => {
    await api.messageAction('mark_all_read', [], selectedAccountId);
    setMessages((prev) => prev.map((m) => ({ ...m, is_read: true })));
    if (detail) setDetail({ ...detail, is_read: true });
    loadOverview();
  };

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
      await api.syncAccount(id);
      await Promise.all([loadOverview(), loadMessages(true, 0)]);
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

  // 从外部注册页点击“发送验证码”切回本窗口时，自动静默唤醒一次即时同步，告别手动刷新
  useEffect(() => {
    let lastAutoSync = Date.now();
    const onWake = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastAutoSync < 4500) return;
      lastAutoSync = now;
      api
        .syncAll()
        .then(() => {
          loadOverview();
          loadMessages(false, 0).catch(() => null);
        })
        .catch(() => null);
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    return () => {
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [loadOverview, loadMessages]);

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

  const currentListTitle = useMemo(() => {
    if (selectedAccountId > 0) {
      const acc = accounts.find((a) => a.id === selectedAccountId);
      return acc ? acc.display_name || acc.email : tr('账号收件箱', 'Mailbox');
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
  }, [selectedAccountId, selectedFilter, accounts, tr]);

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
      {!sidebarCollapsed ? (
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
      ) : (
        /* 当桌面端侧栏已收起时，仍保留手机端抽屉可用 */
        mobileMenuOpen && (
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
        )
      )}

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
          onSearchChange={setSearchInput}
          onSelectMessage={handleSelectMessage}
          onToggleStar={handleToggleStarInList}
          onMarkAllRead={handleMarkAllRead}
          onSyncAll={handleSyncAll}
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
          onToggleRead={handleToggleReadDetail}
          onToggleStar={handleToggleStarInList}
          onDelete={handleDeleteDetail}
        />
      </div>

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
