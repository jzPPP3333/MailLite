import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  applyAccountOrder,
  type Account,
  type ArchivedSummary,
  type ChannelThread,
  type ChatBubbleMessage,
  type MessageSummary,
  type OTPBotSummary,
  type OverviewCounts,
  type ProviderPreset,
  type SenderThread,
} from '../api/client';
import { AccountModal } from '../components/AccountModal';
import { SettingsModal } from '../components/SettingsModal';
import { IS_LITE_EDITION } from '../edition';
import { trStatic, useI18n } from '../i18n';
import { useTheme } from '../theme';
import { TelegramBubbleStream } from './TelegramBubbleStream';
import {
  TelegramChatList,
  type ActiveChatTarget,
  type TGFolderFilter,
  type TGViewMode,
} from './TelegramChatList';
const LazyTelegramComposeModal = !IS_LITE_EDITION
  ? React.lazy(() =>
      import('./TelegramComposeModal').then((m) => ({
        default: m.TelegramComposeModal,
      }))
    )
  : null;
import { TelegramHTMLModal } from './TelegramHTMLModal';
import { computeConversationKey } from './tgUtils';

const CHAT_PAGE_SIZE = 40;

interface TelegramAppProps {
  onNavigateClassic: () => void;
}

export const TelegramApp: React.FC<TelegramAppProps> = ({
  onNavigateClassic,
}) => {
  const { themeMode, resolvedTheme, setThemeMode, toggleQuickTheme } = useTheme();
  const { tr } = useI18n();

  const [counts, setCounts] = useState<OverviewCounts>({
    total: 0,
    unread: 0,
    otp: 0,
    starred: 0,
  });
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);

  const [viewMode, setViewModeState] = useState<TGViewMode>(() => {
    try {
      return localStorage.getItem('mh_tg_view_mode') === 'channel'
        ? 'channel'
        : 'sender';
    } catch {
      return 'sender';
    }
  });
  const [folder, setFolder] = useState<TGFolderFilter>('all');
  const [viewingArchived, setViewingArchived] = useState(false);
  const [accountScopeId, setAccountScopeId] = useState<number>(0);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [senders, setSenders] = useState<SenderThread[]>([]);
  const [channels, setChannels] = useState<ChannelThread[]>([]);
  const [otpBot, setOtpBot] = useState<OTPBotSummary>({
    total_count: 0,
    unread_count: 0,
    last_message_id: 0,
    last_sender_name: '',
    last_account: '',
    last_subject: '',
    last_otp_code: '',
  });
  const [archivedSummary, setArchivedSummary] = useState<ArchivedSummary>({
    thread_count: 0,
    unread_count: 0,
  });
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [syncingAll, setSyncingAll] = useState(false);

  const [activeChat, setActiveChat] = useState<ActiveChatTarget | null>(() => {
    if (typeof window === 'undefined') return null;
    const q = new URLSearchParams(window.location.search);
    if (q.get('chat') === 'otp') {
      return { kind: 'otp_bot' };
    }
    const chId = Number(q.get('channel') || 0);
    if (chId > 0) {
      return { kind: 'channel', accountId: chId };
    }
    const senderParam = (q.get('sender') || '').trim().toLowerCase();
    if (senderParam) {
      return {
        kind: 'sender',
        senderKey: senderParam,
        senderName: q.get('name') || senderParam,
        senderAddress: senderParam.includes('@') ? senderParam : '',
      };
    }
    return null;
  });
  const [mobileInRoom, setMobileInRoom] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const q = new URLSearchParams(window.location.search);
    return Boolean(q.get('chat') || q.get('sender') || q.get('channel'));
  });

  const [chatSearchInput, setChatSearchInput] = useState('');
  const [debouncedChatSearch, setDebouncedChatSearch] = useState('');

  const [messagesDesc, setMessagesDesc] = useState<ChatBubbleMessage[]>([]);
  const [totalChatMessages, setTotalChatMessages] = useState(0);
  const [loadingChat, setLoadingChat] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [htmlModalMessage, setHtmlModalMessage] =
    useState<ChatBubbleMessage | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);

  // 动态同步页面标题、图标与 TeleMail PWA Manifest，卸载切回主站时还原为 MailLite
  useEffect(() => {
    document.title = tr(
      'TeleMail · Telegram 对话看信台',
      'TeleMail · Telegram-Style Mail'
    );
  }, [tr]);

  useEffect(() => {
    const mf = document.getElementById('mh-manifest');
    const at = document.getElementById('mh-apple-title');
    const fSvg = document.getElementById('mh-favicon-svg');
    const fPng = document.getElementById('mh-favicon-png');
    const aIcon = document.getElementById('mh-apple-icon');
    mf?.setAttribute('href', '/tg-manifest.webmanifest?v=2');
    at?.setAttribute('content', 'TeleMail');
    fSvg?.setAttribute('href', '/tg-icon.svg?v=2');
    fPng?.setAttribute('href', '/tg-icon-192.png?v=2');
    aIcon?.setAttribute('href', '/tg-icon-180.png?v=2');
    return () => {
      document.title = trStatic(
        'MailLite · 多邮箱聚合收件台',
        'MailLite · Unified Multi-Mailbox Inbox'
      );
      mf?.setAttribute('href', '/manifest.webmanifest?v=2');
      at?.setAttribute('content', 'MailLite');
      fSvg?.setAttribute('href', '/icon.svg?v=2');
      fPng?.setAttribute('href', '/icon-192.png?v=2');
      aIcon?.setAttribute('href', '/icon-180.png?v=2');
    };
  }, []);

  const setViewMode = (next: TGViewMode) => {
    setViewModeState(next);
    setViewingArchived(false);
    try {
      localStorage.setItem('mh_tg_view_mode', next);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchInput.trim()), 200);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const t = setTimeout(
      () => setDebouncedChatSearch(chatSearchInput.trim()),
      200
    );
    return () => clearTimeout(t);
  }, [chatSearchInput]);

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.getOverview();
      setCounts(data.counts);
      setAccounts(data.accounts);
    } catch {
      // ignore
    }
  }, []);

  const loadThreads = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingThreads(true);
      try {
        const res = await api.listTGThreads({
          mode: viewMode,
          account_id: viewMode === 'sender' ? accountScopeId : 0,
          filter: folder,
          archived: viewMode === 'sender' && viewingArchived,
          search: debouncedSearch,
          limit: 160,
          offset: 0,
        });
        setOtpBot(res.otp_bot);
        if (res.archived) {
          setArchivedSummary(res.archived);
        }
        if (res.mode === 'channel') {
          setChannels(res.channels || []);
        } else {
          setSenders(res.senders || []);
        }
      } catch {
        // ignore
      } finally {
        if (!silent) setLoadingThreads(false);
      }
    },
    [viewMode, accountScopeId, folder, viewingArchived, debouncedSearch]
  );

  const loadChatMessages = useCallback(
    async (
      target: ActiveChatTarget | null,
      resetOffset = true,
      currentLen = 0
    ) => {
      if (!target) {
        setMessagesDesc([]);
        setTotalChatMessages(0);
        return;
      }

      if (resetOffset) {
        setLoadingChat(true);
      } else {
        setLoadingOlder(true);
      }

      try {
        const params: {
          sender_key?: string;
          account_id?: number;
          filter?: string;
          search?: string;
          limit: number;
          offset: number;
        } = {
          limit: CHAT_PAGE_SIZE,
          offset: resetOffset ? 0 : currentLen,
          search: debouncedChatSearch,
        };

        if (target.kind === 'otp_bot') {
          params.filter = 'otp';
          if (viewMode === 'sender' && accountScopeId > 0) {
            params.account_id = accountScopeId;
          }
        } else if (target.kind === 'channel') {
          params.account_id = target.accountId;
          if (folder === 'otp' || folder === 'starred') {
            params.filter = folder;
          }
        } else {
          params.sender_key = target.senderKey;
          if (accountScopeId > 0) {
            params.account_id = accountScopeId;
          }
        }

        const res = await api.listTGMessages(params);
        setTotalChatMessages(res.total);

        const unreadIds = res.items.filter((m) => !m.is_read).map((m) => m.id);
        let normalizedItems = res.items;
        if (resetOffset && unreadIds.length > 0) {
          normalizedItems = res.items.map((m) =>
            unreadIds.includes(m.id) ? { ...m, is_read: true } : m
          );
          api
            .messageAction('mark_read', unreadIds)
            .then(() => {
              loadThreads(true);
            })
            .catch(() => null);
        }

        if (resetOffset) {
          setMessagesDesc(normalizedItems);
        } else {
          setMessagesDesc((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            const extra = normalizedItems.filter((x) => !seen.has(x.id));
            return [...prev, ...extra];
          });
        }
      } finally {
        setLoadingChat(false);
        setLoadingOlder(false);
      }
    },
    [debouncedChatSearch, viewMode, accountScopeId, folder, loadThreads]
  );

  useEffect(() => {
    api.getPresets().then(setPresets).catch(() => null);
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    loadThreads(false);
  }, [loadThreads]);

  useEffect(() => {
    loadChatMessages(activeChat, true, 0);
  }, [activeChat, debouncedChatSearch, accountScopeId]);

  const handleSelectChat = useCallback((target: ActiveChatTarget) => {
    setChatSearchInput('');
    setDebouncedChatSearch('');
    setActiveChat(target);
    if (
      typeof window !== 'undefined' &&
      window.innerWidth < 768 &&
      window.history.state?.mhSubView !== 'tg_room'
    ) {
      window.history.pushState({ mhSubView: 'tg_room' }, '', window.location.href);
    }
    setMobileInRoom(true);
  }, []);

  const handleOpenHTMLModal = useCallback((msg: ChatBubbleMessage) => {
    if (
      typeof window !== 'undefined' &&
      window.innerWidth < 768 &&
      window.history.state?.mhSubView !== 'tg_html'
    ) {
      window.history.pushState({ mhSubView: 'tg_html' }, '', window.location.href);
    }
    setHtmlModalMessage(msg);
  }, []);

  const handleCloseHTMLModal = useCallback(() => {
    if (window.history.state?.mhSubView === 'tg_html') {
      window.history.back();
    } else {
      setHtmlModalMessage(null);
    }
  }, []);

  const handleBackMobileRoom = useCallback(() => {
    if (window.history.state?.mhSubView === 'tg_room') {
      window.history.back();
    } else {
      setMobileInRoom(false);
    }
  }, []);

  useEffect(() => {
    const onPopState = (ev: PopStateEvent) => {
      const sub = ev.state?.mhSubView;
      if (sub !== 'tg_html') {
        setHtmlModalMessage(null);
      }
      if (sub !== 'tg_room' && sub !== 'tg_html') {
        setMobileInRoom(false);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // 全局 Telegram 桌面端键盘快捷键：Cmd/Ctrl+K 搜索、Alt+上下切会话、Esc 逐级返回
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        setMobileInRoom(false);
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (ev.altKey && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
        ev.preventDefault();
        const delta = ev.key === 'ArrowDown' ? 1 : -1;
        if (viewMode === 'sender' && senders.length > 0) {
          const curIdx =
            activeChat?.kind === 'sender'
              ? senders.findIndex((s) => s.sender_key === activeChat.senderKey)
              : -1;
          const nextIdx =
            curIdx < 0
              ? 0
              : (curIdx + delta + senders.length) % senders.length;
          const next = senders[nextIdx];
          handleSelectChat({
            kind: 'sender',
            senderKey: next.sender_key,
            senderName: next.sender_name,
            senderAddress: next.sender_address,
          });
        } else if (viewMode === 'channel' && channels.length > 0) {
          const curIdx =
            activeChat?.kind === 'channel'
              ? channels.findIndex((c) => c.account_id === activeChat.accountId)
              : -1;
          const nextIdx =
            curIdx < 0
              ? 0
              : (curIdx + delta + channels.length) % channels.length;
          handleSelectChat({
            kind: 'channel',
            accountId: channels[nextIdx].account_id,
          });
        }
        return;
      }

      if (ev.key === 'Escape') {
        if (htmlModalMessage) {
          setHtmlModalMessage(null);
          return;
        }
        if (composeOpen) {
          setComposeOpen(false);
          return;
        }
        if (accountModalOpen || settingsOpen) {
          return;
        }
        if (chatSearchInput) {
          setChatSearchInput('');
          return;
        }
        if (activeChat) {
          setActiveChat(null);
          setMobileInRoom(false);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    viewMode,
    senders,
    channels,
    activeChat,
    htmlModalMessage,
    composeOpen,
    accountModalOpen,
    settingsOpen,
    chatSearchInput,
    handleSelectChat,
  ]);

  const runtimeRef = useRef({
    activeChat,
    accountScopeId,
    debouncedChatSearch,
    loadThreads,
    loadChatMessages,
  });
  runtimeRef.current = {
    activeChat,
    accountScopeId,
    debouncedChatSearch,
    loadThreads,
    loadChatMessages,
  };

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
            setChannels((prev) =>
              prev.map((ch) =>
                ch.account_id === updated.id
                  ? {
                      ...ch,
                      status: updated.status,
                      last_error: updated.last_error,
                      enabled: updated.enabled,
                      unread_count: updated.unread_count,
                      total_count: updated.total_count,
                    }
                  : ch
              )
            );
          } else if (pkt.type === 'account_deleted' && pkt.payload) {
            const delId = pkt.payload.id;
            setAccounts((prev) => prev.filter((a) => a.id !== delId));
            setChannels((prev) => prev.filter((c) => c.account_id !== delId));
          } else if (
            pkt.type === 'accounts_reordered' &&
            Array.isArray(pkt.payload?.ordered_ids)
          ) {
            setAccounts((prev) =>
              applyAccountOrder(prev, pkt.payload.ordered_ids)
            );
          } else if (pkt.type === 'history_sync_progress' && pkt.payload) {
            const cur = runtimeRef.current;
            const accId = Number(pkt.payload.account_id || 0);
            if (pkt.payload.done) {
              if (historyRefreshTimer) {
                clearTimeout(historyRefreshTimer);
                historyRefreshTimer = null;
              }
              cur.loadThreads(true);
              if (
                cur.activeChat?.kind === 'channel' &&
                cur.activeChat.accountId === accId &&
                !cur.debouncedChatSearch
              ) {
                cur.loadChatMessages(cur.activeChat, true, 0).catch(() => null);
              }
            } else if (!historyRefreshTimer) {
              historyRefreshTimer = setTimeout(() => {
                historyRefreshTimer = null;
                runtimeRef.current.loadThreads(true);
              }, 1200);
            }
          } else if (pkt.type === 'new_message' && pkt.payload) {
            const incoming: MessageSummary = pkt.payload;
            const cur = runtimeRef.current;
            cur.loadThreads(true);

            const target = cur.activeChat;
            if (!target) return;

            const incomingConvKey = computeConversationKey(
              incoming.direction,
              incoming.from_address,
              incoming.from_name,
              incoming.to_address
            );
            let matchesOpenRoom = false;
            if (target.kind === 'otp_bot') {
              matchesOpenRoom =
                Boolean(incoming.otp_code) &&
                (cur.accountScopeId === 0 ||
                  cur.accountScopeId === incoming.account_id);
            } else if (target.kind === 'channel') {
              matchesOpenRoom = target.accountId === incoming.account_id;
            } else if (target.kind === 'sender') {
              matchesOpenRoom =
                target.senderKey === incomingConvKey &&
                (cur.accountScopeId === 0 ||
                  cur.accountScopeId === incoming.account_id);
            }

            if (matchesOpenRoom && !cur.debouncedChatSearch) {
              api
                .getMessage(incoming.id, incoming.direction !== 'outbound')
                .then((detail) => {
                  const bubble: ChatBubbleMessage = {
                    ...detail,
                    sender_key: incomingConvKey,
                    text_truncated: false,
                    has_html: Boolean(detail.html_body?.trim()),
                    attachments: (detail.attachments || []).filter(
                      (a) => !a.is_inline
                    ),
                  };
                  setMessagesDesc((prev) => {
                    if (prev.some((m) => m.id === bubble.id)) return prev;
                    setTotalChatMessages((t) => t + 1);
                    const next = [bubble, ...prev];
                    next.sort((a, b) => {
                      const ta = new Date(a.received_at).getTime() || 0;
                      const tb = new Date(b.received_at).getTime() || 0;
                      if (tb !== ta) return tb - ta;
                      return b.id - a.id;
                    });
                    return next;
                  });
                  cur.loadThreads(true);
                })
                .catch(() => null);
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

  const currentSenderThread = useMemo(() => {
    if (activeChat?.kind !== 'sender') return null;
    return senders.find((s) => s.sender_key === activeChat.senderKey) || null;
  }, [activeChat, senders]);

  const handlePrefAction = async (
    senderKey: string,
    action: 'pin' | 'unpin' | 'mute' | 'unmute' | 'archive' | 'unarchive'
  ) => {
    await api.updateTGPref(senderKey, action);
    if (
      action === 'archive' &&
      activeChat?.kind === 'sender' &&
      activeChat.senderKey === senderKey &&
      !viewingArchived
    ) {
      setActiveChat(null);
      setMobileInRoom(false);
    }
    loadThreads(true);
  };

  const handleMarkSenderReadInList = async (senderKey: string) => {
    await api.messageAction('mark_sender_read', [], accountScopeId, senderKey);
    if (activeChat?.kind === 'sender' && activeChat.senderKey === senderKey) {
      setMessagesDesc((prev) => prev.map((m) => ({ ...m, is_read: true })));
    }
    loadOverview();
    loadThreads(true);
  };

  const handleSearchEnterFirst = () => {
    if (viewMode === 'sender' && senders.length > 0) {
      const first = senders[0];
      handleSelectChat({
        kind: 'sender',
        senderKey: first.sender_key,
        senderName: first.sender_name,
        senderAddress: first.sender_address,
      });
      searchInputRef.current?.blur();
    } else if (viewMode === 'channel' && channels.length > 0) {
      handleSelectChat({
        kind: 'channel',
        accountId: channels[0].account_id,
      });
      searchInputRef.current?.blur();
    }
  };

  const handleSentMessage = async (sent: MessageSummary) => {
    await loadThreads(true);
    const convKey = computeConversationKey(
      'outbound',
      sent.from_address,
      sent.from_name,
      sent.to_address
    );
    if (viewMode === 'sender') {
      if (activeChat?.kind !== 'sender' || activeChat.senderKey !== convKey) {
        setActiveChat({
          kind: 'sender',
          senderKey: convKey,
          senderName: sent.to_address,
          senderAddress: sent.to_address,
        });
        setMobileInRoom(true);
      } else {
        loadChatMessages(activeChat, true, 0);
      }
    } else {
      loadChatMessages(activeChat, true, 0);
    }
  };

  const handleSyncAll = useCallback(async () => {
    setSyncingAll(true);
    try {
      await api.syncAll();
      await Promise.all([
        loadOverview(),
        loadThreads(true),
        activeChat ? loadChatMessages(activeChat, true, 0) : Promise.resolve(),
      ]);
    } finally {
      setTimeout(() => setSyncingAll(false), 500);
    }
  }, [loadOverview, loadThreads, activeChat, loadChatMessages]);

  const handleSyncSingleAccount = useCallback(
    async (id: number) => {
      await api.syncAccount(id);
      await Promise.all([
        loadOverview(),
        loadThreads(true),
        activeChat ? loadChatMessages(activeChat, true, 0) : Promise.resolve(),
      ]);
    },
    [loadOverview, loadThreads, activeChat, loadChatMessages]
  );

  const handleFullSyncSingleAccount = useCallback(
    async (id: number) => {
      await api.syncAccountFull(id);
      await Promise.all([loadOverview(), loadThreads(true)]);
    },
    [loadOverview, loadThreads]
  );

  const liveEditingAccount = useMemo(() => {
    if (!editingAccount) return null;
    return accounts.find((a) => a.id === editingAccount.id) || editingAccount;
  }, [editingAccount, accounts]);

  // 切回 TeleMail 标签页/窗口时静默触发一次即时收件巡检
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
          loadThreads(true);
          const cur = runtimeRef.current;
          if (cur.activeChat && !cur.debouncedChatSearch) {
            loadChatMessages(cur.activeChat, true, 0).catch(() => null);
          }
        })
        .catch(() => null);
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    return () => {
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [loadOverview, loadThreads, loadChatMessages]);

  const handleToggleStar = async (msg: ChatBubbleMessage) => {
    const nextStar = !msg.is_starred;
    setMessagesDesc((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, is_starred: nextStar } : m))
    );
    await api.messageAction(nextStar ? 'star' : 'unstar', [msg.id]);
    loadThreads(true);
  };

  const handleToggleRead = async (msg: ChatBubbleMessage) => {
    const nextRead = !msg.is_read;
    setMessagesDesc((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, is_read: nextRead } : m))
    );
    await api.messageAction(nextRead ? 'mark_read' : 'mark_unread', [msg.id]);
    loadThreads(true);
  };

  const handleDeleteMessage = async (msg: ChatBubbleMessage) => {
    await api.messageAction('delete', [msg.id]);
    setMessagesDesc((prev) => prev.filter((m) => m.id !== msg.id));
    setTotalChatMessages((t) => Math.max(0, t - 1));
    if (htmlModalMessage?.id === msg.id) {
      setHtmlModalMessage(null);
    }
    loadThreads(true);
  };

  const handleMarkChatAllRead = async () => {
    if (!activeChat) return;
    if (activeChat.kind === 'otp_bot') {
      await api.messageAction('mark_otp_read', [], accountScopeId);
    } else if (activeChat.kind === 'channel') {
      await api.messageAction('mark_all_read', [], activeChat.accountId);
    } else {
      await api.messageAction(
        'mark_sender_read',
        [],
        accountScopeId,
        activeChat.senderKey
      );
    }
    setMessagesDesc((prev) => prev.map((m) => ({ ...m, is_read: true })));
    loadOverview();
    loadThreads(true);
  };

  const handleUpdateCachedTranslation = useCallback(
    (msgId: number, subject: string, body: string, hasHTML: boolean) => {
      setMessagesDesc((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                translated_subject: subject,
                translated_body: body,
                has_translated_html: hasHTML,
              }
            : m
        )
      );
      setHtmlModalMessage((prev) =>
        prev && prev.id === msgId
          ? {
              ...prev,
              translated_subject: subject,
              translated_body: body,
              has_translated_html: hasHTML,
            }
          : prev
      );
    },
    []
  );

  const handleSwitchClassicLink = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    onNavigateClassic();
  };

  return (
    <div className="h-dvh w-screen flex overflow-hidden bg-white dark:bg-[#0e1621] text-slate-900 dark:text-slate-100">
      <div
        className={`${
          mobileInRoom && activeChat ? 'hidden md:flex' : 'flex'
        } w-full md:w-auto h-full shrink-0`}
      >
        <TelegramChatList
          viewMode={viewMode}
          folder={folder}
          viewingArchived={viewingArchived}
          archived={archivedSummary}
          accountScopeId={accountScopeId}
          accounts={accounts}
          counts={counts}
          senders={senders}
          channels={channels}
          otpBot={otpBot}
          activeChat={activeChat}
          searchQuery={searchInput}
          searchInputRef={searchInputRef}
          loading={loadingThreads}
          syncingAll={syncingAll}
          sseConnected={sseConnected}
          themeMode={themeMode}
          resolvedTheme={resolvedTheme}
          onChangeViewMode={(m) => {
            setViewMode(m);
            setMobileInRoom(false);
          }}
          onChangeFolder={setFolder}
          onToggleArchivedView={(open) => {
            setViewingArchived(open);
            setActiveChat(null);
            setMobileInRoom(false);
          }}
          onChangeAccountScope={setAccountScopeId}
          onSearchChange={setSearchInput}
          onSearchEnterFirst={handleSearchEnterFirst}
          onSelectChat={handleSelectChat}
          onPrefAction={handlePrefAction}
          onMarkSenderRead={handleMarkSenderReadInList}
          onOpenCompose={() => setComposeOpen(true)}
          onSyncAll={handleSyncAll}
          onSyncAccount={handleSyncSingleAccount}
          onFullSyncAccount={handleFullSyncSingleAccount}
          onOpenAddAccount={() => {
            setEditingAccount(null);
            setAccountModalOpen(true);
          }}
          onEditAccount={(acc) => {
            setEditingAccount(acc);
            setAccountModalOpen(true);
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          onToggleTheme={toggleQuickTheme}
          onSwitchClassic={handleSwitchClassicLink}
        />
      </div>

      <div
        className={`${
          mobileInRoom && activeChat ? 'flex' : 'hidden md:flex'
        } flex-1 min-w-0 h-full`}
      >
        <TelegramBubbleStream
          activeChat={activeChat}
          currentSenderThread={currentSenderThread}
          accounts={accounts}
          accountScopeId={accountScopeId}
          onChangeAccountScope={(id) => {
            if (viewMode === 'sender') {
              setAccountScopeId(id);
            }
          }}
          messagesDesc={messagesDesc}
          total={totalChatMessages}
          loading={loadingChat}
          loadingOlder={loadingOlder}
          chatSearch={chatSearchInput}
          onChatSearchChange={setChatSearchInput}
          onBackMobile={handleBackMobileRoom}
          onLoadOlder={() =>
            loadChatMessages(activeChat, false, messagesDesc.length)
          }
          onOpenHTMLModal={handleOpenHTMLModal}
          onToggleStar={handleToggleStar}
          onToggleRead={handleToggleRead}
          onDeleteMessage={handleDeleteMessage}
          onMarkChatAllRead={handleMarkChatAllRead}
          onPrefAction={handlePrefAction}
          onSentMessage={handleSentMessage}
          onSyncAccount={handleSyncSingleAccount}
          onEditAccount={(acc) => {
            setEditingAccount(acc);
            setAccountModalOpen(true);
          }}
          onUpdateCachedTranslation={handleUpdateCachedTranslation}
        />
      </div>

      <TelegramHTMLModal
        message={htmlModalMessage}
        resolvedTheme={resolvedTheme}
        onClose={handleCloseHTMLModal}
        onTranslationCached={handleUpdateCachedTranslation}
      />

      {!IS_LITE_EDITION && LazyTelegramComposeModal && composeOpen && (
        <Suspense fallback={null}>
          <LazyTelegramComposeModal
            open={composeOpen}
            accounts={accounts}
            defaultAccountId={
              activeChat?.kind === 'channel'
                ? activeChat.accountId
                : accountScopeId || undefined
            }
            onClose={() => setComposeOpen(false)}
            onSent={handleSentMessage}
          />
        </Suspense>
      )}

      <AccountModal
        open={accountModalOpen}
        editingAccount={liveEditingAccount}
        presets={presets}
        onClose={() => setAccountModalOpen(false)}
        onSaved={() => {
          loadOverview();
          loadThreads(true);
          if (activeChat) {
            loadChatMessages(activeChat, true, 0);
          }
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
