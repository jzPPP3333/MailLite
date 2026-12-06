import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RotateCcw, X } from 'lucide-react';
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
  type TGCategoryCounts,
  type TGCustomFolder,
  type TGCustomFolderInput,
  type TGListGroupSortMode,
  type TGPrefAction,
  type TGSenderCategoryFilter,
} from '../api/client';
import { AccountModal } from '../components/AccountModal';
import { SettingsModal } from '../components/SettingsModal';
import { IS_LITE_EDITION } from '../edition';
import { trStatic, useI18n } from '../i18n';
import { useTheme } from '../theme';
import {
  TelegramBubbleStream,
  type UnreadBannerSnapshot,
} from './TelegramBubbleStream';
import {
  TelegramChatList,
  type ActiveChatTarget,
  type TGFolderFilter,
  type TGViewMode,
} from './TelegramChatList';
import { TelegramCommandPalette } from './TelegramCommandPalette';
import { TelegramContactInspector } from './TelegramContactInspector';
import { TelegramFolderModal } from './TelegramFolderModal';
import { TelegramHTMLModal } from './TelegramHTMLModal';
import {
  TelegramTriageModal,
  type TriageExecutionResult,
} from './TelegramTriageModal';
import { computeConversationKey } from './tgUtils';
const LazyTelegramComposeModal = !IS_LITE_EDITION
  ? React.lazy(() =>
      import('./TelegramComposeModal').then((m) => ({
        default: m.TelegramComposeModal,
      }))
    )
  : null;

const CHAT_PAGE_SIZE = 40;

interface UndoToastState {
  message: string;
  markedReadOTPIDs: number[];
  archivedSenderKeys: string[];
}

interface TelegramAppProps {
  onNavigateClassic: () => void;
}

export const TelegramApp: React.FC<TelegramAppProps> = ({
  onNavigateClassic,
}) => {
  const { themeMode, resolvedTheme, setThemeMode, toggleQuickTheme } =
    useTheme();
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

  const [category, setCategory] = useState<TGSenderCategoryFilter>('all');
  const [categoryCounts, setCategoryCounts] = useState<TGCategoryCounts>({
    all: 0,
    people: 0,
    feeds: 0,
  });
  const [folder, setFolder] = useState<TGFolderFilter>('all');
  const [customFolders, setCustomFolders] = useState<TGCustomFolder[]>([]);
  const [activeFolderId, setActiveFolderId] = useState<number>(0);
  const [groupSortMode, setGroupSortModeState] =
    useState<TGListGroupSortMode>(() => {
      try {
        const saved = localStorage.getItem('mh_tg_group_sort');
        if (
          saved === 'scene' ||
          saved === 'unread_first' ||
          saved === 'volume' ||
          saved === 'time'
        ) {
          return saved;
        }
        return 'time';
      } catch {
        return 'time';
      }
    });
  const [viewingArchived, setViewingArchived] = useState(false);
  const [accountScopeId, setAccountScopeId] = useState<number>(0);
  const [chatDisplayMode, setChatDisplayModeState] = useState<
    'bubble' | 'card'
  >(() => {
    try {
      return localStorage.getItem('mh_tg_display_mode') === 'card'
        ? 'card'
        : 'bubble';
    } catch {
      return 'bubble';
    }
  });

  const [inspectorOpen, setInspectorOpenState] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mh_tg_inspector_open') === '1';
    } catch {
      return false;
    }
  });

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [senders, setSenders] = useState<SenderThread[]>([]);
  const [pinnedSenders, setPinnedSenders] = useState<SenderThread[]>([]);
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
  const [triageBadgeCount, setTriageBadgeCount] = useState(0);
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
  const [unreadBanner, setUnreadBanner] =
    useState<UnreadBannerSnapshot | null>(null);
  const [loadingChat, setLoadingChat] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [htmlModalMessage, setHtmlModalMessage] =
    useState<ChatBubbleMessage | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeDefaultTo, setComposeDefaultTo] = useState('');
  const [composeDefaultAccountId, setComposeDefaultAccountId] = useState<
    number | undefined
  >(undefined);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [triageOpen, setTriageOpen] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<TGCustomFolder | null>(
    null
  );
  const [initialFolderSenderKey, setInitialFolderSenderKey] = useState('');
  const [allKnownSenders, setAllKnownSenders] = useState<SenderThread[]>([]);
  const [undoToast, setUndoToast] = useState<UndoToastState | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);

  const setGroupSortMode = useCallback((next: TGListGroupSortMode) => {
    setGroupSortModeState(next);
    try {
      localStorage.setItem('mh_tg_group_sort', next);
    } catch {
      // ignore
    }
  }, []);

  const setChatDisplayMode = useCallback((next: 'bubble' | 'card') => {
    setChatDisplayModeState(next);
    try {
      localStorage.setItem('mh_tg_display_mode', next);
    } catch {
      // ignore
    }
  }, []);
  const setInspectorOpen = useCallback((next: boolean) => {
    setInspectorOpenState(next);
    try {
      localStorage.setItem('mh_tg_inspector_open', next ? '1' : '0');
    } catch {
      // ignore
    }
  }, []);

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

  const refreshTriageBadge = useCallback(async () => {
    try {
      const plan = await api.getTGTriage(accountScopeId);
      setTriageBadgeCount(plan.total_cleanable || 0);
    } catch {
      // ignore
    }
  }, [accountScopeId]);

  const threadsReqSeqRef = useRef(0);

  const loadThreads = useCallback(
    async (silent = false, overrideFolderId?: number) => {
      const seq = ++threadsReqSeqRef.current;
      const targetFolderId =
        overrideFolderId !== undefined ? overrideFolderId : activeFolderId;
      if (!silent) setLoadingThreads(true);
      try {
        const effectiveSort =
          groupSortMode === 'unread_first' || groupSortMode === 'volume'
            ? groupSortMode
            : 'time';
        const res = await api.listTGThreads({
          mode: viewMode,
          account_id: viewMode === 'sender' ? accountScopeId : 0,
          folder_id:
            viewMode === 'sender' && !viewingArchived ? targetFolderId : 0,
          category:
            viewMode === 'sender' && !viewingArchived ? category : 'all',
          filter: folder,
          sort: viewMode === 'sender' ? effectiveSort : 'time',
          archived: viewMode === 'sender' && viewingArchived,
          search: debouncedSearch,
          limit: 160,
          offset: 0,
        });
        if (seq !== threadsReqSeqRef.current) return;
        setOtpBot(res.otp_bot);
        if (res.archived) {
          setArchivedSummary(res.archived);
        }
        if (res.category_counts) {
          setCategoryCounts(res.category_counts);
        }
        if (res.custom_folders) {
          setCustomFolders(res.custom_folders);
          if (
            targetFolderId > 0 &&
            !res.custom_folders.some((f) => f.id === targetFolderId)
          ) {
            setActiveFolderId(0);
          }
        }
        if (res.mode === 'channel') {
          setChannels(res.channels || []);
        } else {
          const list = res.senders || [];
          setSenders(list);
          if (list.length > 0) {
            setAllKnownSenders((prev) => {
              const map = new Map<string, SenderThread>();
              for (const p of prev) map.set(p.sender_key, p);
              for (const s of list) map.set(s.sender_key, s);
              return Array.from(map.values());
            });
          }
          if (
            !viewingArchived &&
            activeFolderId === 0 &&
            category === 'all' &&
            folder === 'all' &&
            !debouncedSearch
          ) {
            setPinnedSenders(list.filter((s) => s.is_pinned));
          } else if (!viewingArchived) {
            // 在子分类或自定义文件夹筛选下仍同步更新已知置顶项与联系人名录
            api
              .listTGThreads({
                mode: 'sender',
                account_id: accountScopeId,
                category: 'all',
                filter: 'all',
                archived: false,
                limit: 80,
                offset: 0,
              })
              .then((allRes) => {
                const fullList = allRes.senders || [];
                setPinnedSenders(fullList.filter((s) => s.is_pinned));
                if (fullList.length > 0) {
                  setAllKnownSenders((prev) => {
                    const map = new Map<string, SenderThread>();
                    for (const p of prev) map.set(p.sender_key, p);
                    for (const s of fullList) map.set(s.sender_key, s);
                    return Array.from(map.values());
                  });
                }
              })
              .catch(() => null);
          }
        }
      } catch {
        // ignore
      } finally {
        if (!silent) setLoadingThreads(false);
      }
    },
    [
      viewMode,
      accountScopeId,
      activeFolderId,
      category,
      folder,
      groupSortMode,
      viewingArchived,
      debouncedSearch,
    ]
  );

  const getChatIdentity = (target: ActiveChatTarget | null) => {
    if (!target) return '';
    if (target.kind === 'otp_bot') return 'otp_bot';
    if (target.kind === 'channel') return `channel:${target.accountId}`;
    return `sender:${target.senderKey}`;
  };

  const loadChatMessages = useCallback(
    async (
      target: ActiveChatTarget | null,
      resetOffset = true,
      currentLen = 0
    ) => {
      if (!target) {
        setMessagesDesc([]);
        setTotalChatMessages(0);
        setUnreadBanner(null);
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

        const unreadItems = res.items.filter((m) => !m.is_read);
        const unreadIds = unreadItems.map((m) => m.id);
        let normalizedItems = res.items;

        if (resetOffset) {
          const targetIdentity = getChatIdentity(target);
          if (unreadIds.length > 0) {
            // res.items 为时间倒序，末尾那条未读消息即正序流中的第一条未读起点
            const earliestUnreadId = unreadIds[unreadIds.length - 1];
            setUnreadBanner({
              chatKey: targetIdentity,
              firstUnreadId: earliestUnreadId,
              count: unreadIds.length,
            });
            normalizedItems = res.items.map((m) =>
              unreadIds.includes(m.id) ? { ...m, is_read: true } : m
            );
            api
              .messageAction('mark_read', unreadIds)
              .then(() => {
                loadThreads(true);
                refreshTriageBadge();
              })
              .catch(() => null);
          } else {
            setUnreadBanner((prev) =>
              prev && prev.chatKey === targetIdentity ? prev : null
            );
          }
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
    [
      debouncedChatSearch,
      viewMode,
      accountScopeId,
      folder,
      loadThreads,
      refreshTriageBadge,
    ]
  );

  useEffect(() => {
    api
      .getPresets()
      .then(setPresets)
      .catch(() => null);
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    loadThreads(false);
    refreshTriageBadge();
  }, [loadThreads, refreshTriageBadge]);

  const channelFilter = activeChat?.kind === 'channel' ? folder : 'all';
  useEffect(() => {
    loadChatMessages(activeChat, true, 0);
  }, [activeChat, debouncedChatSearch, accountScopeId, channelFilter]);

  const handleSelectChat = useCallback((target: ActiveChatTarget) => {
    setChatSearchInput('');
    setDebouncedChatSearch('');
    setUnreadBanner(null);
    setActiveChat(target);
    if (
      typeof window !== 'undefined' &&
      window.innerWidth < 768 &&
      window.history.state?.mhSubView !== 'tg_room'
    ) {
      window.history.pushState(
        { mhSubView: 'tg_room' },
        '',
        window.location.href
      );
    }
    setMobileInRoom(true);
  }, []);

  const handleOpenHTMLModal = useCallback((msg: ChatBubbleMessage) => {
    if (
      typeof window !== 'undefined' &&
      window.innerWidth < 768 &&
      window.history.state?.mhSubView !== 'tg_html'
    ) {
      window.history.pushState(
        { mhSubView: 'tg_html' },
        '',
        window.location.href
      );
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

  // 全局桌面端键盘快捷键：⌘K 聚光灯搜索面板、Alt+I 联系人透视侧栏、Alt+↑/↓ 切换对话、Esc 逐级退出
  useEffect(() => {
    const anyModalOpen =
      settingsOpen ||
      accountModalOpen ||
      folderModalOpen ||
      triageOpen ||
      composeOpen ||
      Boolean(htmlModalMessage);
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        if (anyModalOpen && !paletteOpen) return;
        ev.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      if (ev.altKey && !anyModalOpen && !paletteOpen && ev.key.toLowerCase() === 'i') {
        ev.preventDefault();
        if (activeChat) {
          setInspectorOpen(!inspectorOpen);
        }
        return;
      }

      if (
        ev.altKey &&
        !anyModalOpen &&
        !paletteOpen &&
        (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')
      ) {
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
        if (paletteOpen) {
          setPaletteOpen(false);
          return;
        }
        if (triageOpen) {
          setTriageOpen(false);
          return;
        }
        if (htmlModalMessage) {
          setHtmlModalMessage(null);
          return;
        }
        if (composeOpen) {
          setComposeOpen(false);
          return;
        }
        if (accountModalOpen || settingsOpen || folderModalOpen) {
          return;
        }
        if (chatSearchInput) {
          setChatSearchInput('');
          return;
        }
        if (inspectorOpen && window.innerWidth < 1024) {
          setInspectorOpen(false);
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
    paletteOpen,
    triageOpen,
    htmlModalMessage,
    composeOpen,
    accountModalOpen,
    settingsOpen,
    folderModalOpen,
    chatSearchInput,
    inspectorOpen,
    setInspectorOpen,
    handleSelectChat,
  ]);

  const runtimeRef = useRef({
    activeChat,
    accountScopeId,
    debouncedChatSearch,
    loadThreads,
    loadChatMessages,
    refreshTriageBadge,
  });
  runtimeRef.current = {
    activeChat,
    accountScopeId,
    debouncedChatSearch,
    loadThreads,
    loadChatMessages,
    refreshTriageBadge,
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
              cur.refreshTriageBadge();
              if (
                cur.activeChat &&
                !cur.debouncedChatSearch &&
                (cur.activeChat.kind === 'channel'
                  ? cur.activeChat.accountId === accId
                  : cur.accountScopeId === 0 || cur.accountScopeId === accId)
              ) {
                cur.loadChatMessages(cur.activeChat, true, 0).catch(() => null);
              }
            } else if (!historyRefreshTimer) {
              historyRefreshTimer = setTimeout(() => {
                historyRefreshTimer = null;
                runtimeRef.current.loadThreads(true);
                runtimeRef.current.refreshTriageBadge();
              }, 2500);
            }
          } else if (pkt.type === 'new_message' && pkt.payload) {
            const incoming: MessageSummary = pkt.payload;
            const cur = runtimeRef.current;
            cur.loadThreads(true);
            cur.refreshTriageBadge();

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
    return (
      senders.find((s) => s.sender_key === activeChat.senderKey) ||
      pinnedSenders.find((s) => s.sender_key === activeChat.senderKey) ||
      allKnownSenders.find((s) => s.sender_key === activeChat.senderKey) ||
      null
    );
  }, [activeChat, senders, pinnedSenders, allKnownSenders]);

  const showUndoToast = useCallback((nextToast: UndoToastState) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoToast(nextToast);
    undoTimerRef.current = setTimeout(() => {
      setUndoToast(null);
    }, 8500);
  }, []);

  const handlePrefAction = async (senderKey: string, action: TGPrefAction) => {
    await api.updateTGPref(senderKey, action);
    if (action === 'archive') {
      if (
        activeChat?.kind === 'sender' &&
        activeChat.senderKey === senderKey &&
        !viewingArchived
      ) {
        setActiveChat(null);
        setMobileInRoom(false);
      }
      showUndoToast({
        message: tr('已将该会话折叠至归档夹', 'Conversation archived'),
        markedReadOTPIDs: [],
        archivedSenderKeys: [senderKey],
      });
    }
    loadThreads(true);
    refreshTriageBadge();
  };

  const handleOpenCreateFolder = useCallback((senderKey = '') => {
    setEditingFolder(null);
    setInitialFolderSenderKey(senderKey);
    setFolderModalOpen(true);
  }, []);

  const handleOpenEditFolder = useCallback((target: TGCustomFolder) => {
    setEditingFolder(target);
    setInitialFolderSenderKey('');
    setFolderModalOpen(true);
  }, []);

  const handleSaveCustomFolder = async (
    input: TGCustomFolderInput,
    editingId?: number
  ) => {
    if (editingId && editingId > 0) {
      await api.updateTGFolder(editingId, input);
      await loadThreads(true, activeFolderId);
    } else {
      const created = await api.createTGFolder(input);
      setViewModeState('sender');
      setViewingArchived(false);
      setActiveFolderId(created.id);
      await loadThreads(true, created.id);
    }
  };

  const handleDeleteCustomFolder = async (folderId: number) => {
    await api.deleteTGFolder(folderId);
    const nextFolder = activeFolderId === folderId ? 0 : activeFolderId;
    if (activeFolderId === folderId) {
      setActiveFolderId(0);
    }
    await loadThreads(true, nextFolder);
  };

  const handleToggleFolderMembership = async (
    folderId: number,
    senderKey: string
  ) => {
    await api.updateTGFolderMembership(folderId, senderKey, 'toggle');
    await loadThreads(true);
  };

  const handleReorderCustomFolders = useCallback(
    async (orderedIds: number[]) => {
      const prevFolders = customFolders;
      const byId = new Map(prevFolders.map((f) => [f.id, f]));
      const optimistic: TGCustomFolder[] = [];
      for (const id of orderedIds) {
        const hit = byId.get(id);
        if (hit) optimistic.push(hit);
      }
      for (const f of prevFolders) {
        if (!orderedIds.includes(f.id)) optimistic.push(f);
      }
      setCustomFolders(optimistic);

      try {
        const res = await api.reorderTGFolders(orderedIds);
        if (res.folders) {
          setCustomFolders(res.folders);
        }
        await loadThreads(true);
      } catch {
        setCustomFolders(prevFolders);
      }
    },
    [customFolders, loadThreads]
  );

  const handleTriageApplied = (res: TriageExecutionResult) => {
    if (
      activeChat?.kind === 'sender' &&
      res.archivedSenderKeys.includes(activeChat.senderKey) &&
      !viewingArchived
    ) {
      setActiveChat(null);
      setMobileInRoom(false);
    }
    loadOverview();
    loadThreads(true);
    refreshTriageBadge();
    if (activeChat) {
      loadChatMessages(activeChat, true, 0);
    }

    const parts: string[] = [];
    if (res.markedReadOTPIDs.length > 0) {
      parts.push(
        tr(
          `${res.markedReadOTPIDs.length} 封验证码标已读`,
          `${res.markedReadOTPIDs.length} OTPs read`
        )
      );
    }
    if (res.archivedSenderKeys.length > 0) {
      parts.push(
        tr(
          `折叠 ${res.archivedSenderKeys.length} 个通知会话`,
          `${res.archivedSenderKeys.length} feeds archived`
        )
      );
    }
    if (parts.length > 0) {
      showUndoToast({
        message: `${tr('已完成分拣：', 'Triage applied: ')}${parts.join(' · ')}`,
        markedReadOTPIDs: res.markedReadOTPIDs,
        archivedSenderKeys: res.archivedSenderKeys,
      });
    }
  };

  const handleUndoTriage = async () => {
    if (!undoToast) return;
    const snap = undoToast;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoToast(null);

    try {
      if (snap.markedReadOTPIDs.length > 0) {
        await api.messageAction('mark_unread', snap.markedReadOTPIDs);
      }
      if (snap.archivedSenderKeys.length > 0) {
        await api.updateTGPrefsBatch(snap.archivedSenderKeys, 'unarchive');
      }
      loadOverview();
      loadThreads(true);
      refreshTriageBadge();
      if (activeChat) {
        loadChatMessages(activeChat, true, 0);
      }
    } catch {
      // ignore
    }
  };

  const handleMarkSenderReadInList = async (senderKey: string) => {
    await api.messageAction('mark_sender_read', [], accountScopeId, senderKey);
    if (activeChat?.kind === 'sender' && activeChat.senderKey === senderKey) {
      setMessagesDesc((prev) => prev.map((m) => ({ ...m, is_read: true })));
    }
    loadOverview();
    loadThreads(true);
    refreshTriageBadge();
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

  const handleOpenComposeModal = (toEmail = '', accId?: number) => {
    setComposeDefaultTo(toEmail);
    setComposeDefaultAccountId(
      accId ||
        (activeChat?.kind === 'channel'
          ? activeChat.accountId
          : accountScopeId || undefined)
    );
    setComposeOpen(true);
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
        refreshTriageBadge(),
        activeChat ? loadChatMessages(activeChat, true, 0) : Promise.resolve(),
      ]);
    } finally {
      setTimeout(() => setSyncingAll(false), 500);
    }
  }, [
    loadOverview,
    loadThreads,
    refreshTriageBadge,
    activeChat,
    loadChatMessages,
  ]);

  const handleSyncSingleAccount = useCallback(
    async (id: number) => {
      await api.syncAccount(id);
      await Promise.all([
        loadOverview(),
        loadThreads(true),
        refreshTriageBadge(),
        activeChat ? loadChatMessages(activeChat, true, 0) : Promise.resolve(),
      ]);
    },
    [
      loadOverview,
      loadThreads,
      refreshTriageBadge,
      activeChat,
      loadChatMessages,
    ]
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
          refreshTriageBadge();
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
  }, [loadOverview, loadThreads, refreshTriageBadge, loadChatMessages]);

  const handleToggleStar = async (msg: ChatBubbleMessage) => {
    const nextStar = !msg.is_starred;
    setMessagesDesc((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, is_starred: nextStar } : m))
    );
    await api.messageAction(nextStar ? 'star' : 'unstar', [msg.id]);
    loadThreads(true);
    refreshTriageBadge();
  };

  const handleToggleRead = async (msg: ChatBubbleMessage) => {
    const nextRead = !msg.is_read;
    setMessagesDesc((prev) =>
      prev.map((m) => (m.id === msg.id ? { ...m, is_read: nextRead } : m))
    );
    await api.messageAction(nextRead ? 'mark_read' : 'mark_unread', [msg.id]);
    loadOverview();
    loadThreads(true);
    refreshTriageBadge();
  };

  const handleDeleteMessage = async (msg: ChatBubbleMessage) => {
    await api.messageAction('delete', [msg.id]);
    setMessagesDesc((prev) => prev.filter((m) => m.id !== msg.id));
    setTotalChatMessages((t) => Math.max(0, t - 1));
    if (htmlModalMessage?.id === msg.id) {
      setHtmlModalMessage(null);
    }
    loadOverview();
    loadThreads(true);
    refreshTriageBadge();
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
    setUnreadBanner(null);
    loadOverview();
    loadThreads(true);
    refreshTriageBadge();
  };

  const handleUpdateCachedTranslation = useCallback(
    (
      msgId: number,
      subject: string,
      body: string,
      hasHTML: boolean,
      translatedHTML?: string
    ) => {
      setMessagesDesc((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                translated_subject: subject,
                translated_body: body,
                translated_html: translatedHTML || m.translated_html,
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
              translated_html: translatedHTML || prev.translated_html,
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
    <div className="h-dvh w-screen flex overflow-hidden bg-white dark:bg-[#0e1621] text-slate-900 dark:text-slate-100 relative">
      {/* 左侧会话列表栏 */}
      <div
        className={`${
          mobileInRoom && activeChat ? 'hidden md:flex' : 'flex'
        } w-full md:w-auto h-full shrink-0`}
      >
        <TelegramChatList
          viewMode={viewMode}
          category={category}
          categoryCounts={categoryCounts}
          folder={folder}
          customFolders={customFolders}
          activeFolderId={activeFolderId}
          groupSortMode={groupSortMode}
          viewingArchived={viewingArchived}
          archived={archivedSummary}
          accountScopeId={accountScopeId}
          accounts={accounts}
          counts={counts}
          senders={senders}
          pinnedSenders={pinnedSenders}
          channels={channels}
          otpBot={otpBot}
          triageBadgeCount={triageBadgeCount}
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
          onChangeCategory={setCategory}
          onChangeFolder={setFolder}
          onChangeActiveFolder={setActiveFolderId}
          onChangeGroupSortMode={setGroupSortMode}
          onOpenCreateFolder={handleOpenCreateFolder}
          onEditFolder={handleOpenEditFolder}
          onReorderFolders={handleReorderCustomFolders}
          onToggleFolderMembership={handleToggleFolderMembership}
          onToggleArchivedView={(open) => {
            setViewingArchived(open);
            setActiveChat(null);
            setMobileInRoom(false);
          }}
          onChangeAccountScope={setAccountScopeId}
          onSearchChange={setSearchInput}
          onSearchEnterFirst={handleSearchEnterFirst}
          onOpenPalette={() => setPaletteOpen(true)}
          onOpenTriage={() => setTriageOpen(true)}
          onSelectChat={handleSelectChat}
          onPrefAction={handlePrefAction}
          onMarkSenderRead={handleMarkSenderReadInList}
          onOpenCompose={() => handleOpenComposeModal('', undefined)}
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

      {/* 中间对话流 + 右侧可折叠联系人透视抽屉 */}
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
          unreadBanner={unreadBanner}
          chatDisplayMode={chatDisplayMode}
          onChangeChatDisplayMode={setChatDisplayMode}
          inspectorOpen={Boolean(activeChat && inspectorOpen)}
          onToggleInspector={() => setInspectorOpen(!inspectorOpen)}
          resolvedTheme={resolvedTheme}
          chatSearch={chatSearchInput}
          onChatSearchChange={setChatSearchInput}
          onBackMobile={handleBackMobileRoom}
          onLoadOlder={() =>
            loadChatMessages(activeChat, false, messagesDesc.length)
          }
          onOpenHTMLModal={handleOpenHTMLModal}
          onOpenComposeWithDraft={
            !IS_LITE_EDITION ? handleOpenComposeModal : undefined
          }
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

        <TelegramContactInspector
          open={Boolean(activeChat && inspectorOpen)}
          activeChat={activeChat}
          currentSenderThread={currentSenderThread}
          customFolders={customFolders}
          accounts={accounts}
          accountScopeId={accountScopeId}
          messagesDesc={messagesDesc}
          total={totalChatMessages}
          onClose={() => setInspectorOpen(false)}
          onChangeAccountScope={(id) => {
            if (viewMode === 'sender') {
              setAccountScopeId(id);
            }
          }}
          onPrefAction={handlePrefAction}
          onToggleFolderMembership={handleToggleFolderMembership}
          onOpenCreateFolderForSender={handleOpenCreateFolder}
          onEditFolder={handleOpenEditFolder}
          onMarkChatAllRead={handleMarkChatAllRead}
          onOpenComposeTo={
            !IS_LITE_EDITION ? handleOpenComposeModal : undefined
          }
          onSyncAccount={handleSyncSingleAccount}
          onEditAccount={(acc) => {
            setEditingAccount(acc);
            setAccountModalOpen(true);
          }}
        />
      </div>

      {/* 底部可撤销毛玻璃 Toast（分拣与归档一键回滚） */}
      {undoToast && (
        <div className="fixed left-1/2 bottom-5 z-50 px-4 py-2.5 rounded-full bg-slate-900/92 dark:bg-[#243447]/96 backdrop-blur-xl border border-white/12 text-white text-xs shadow-2xl flex items-center gap-3 tg-toast-up max-w-[92vw]">
          <span className="truncate">{undoToast.message}</span>
          <button
            type="button"
            onClick={handleUndoTriage}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#3390ec] hover:bg-[#2881d8] text-white font-semibold cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{tr('撤销', 'Undo')}</span>
          </button>
          <button
            type="button"
            onClick={() => setUndoToast(null)}
            className="p-0.5 rounded-full text-white/60 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ⌘K 聚光灯全局搜索与快捷指令面板 */}
      <TelegramCommandPalette
        open={paletteOpen}
        senders={senders}
        channels={channels}
        customFolders={customFolders}
        groupSortMode={groupSortMode}
        accounts={accounts}
        otpBot={otpBot}
        accountScopeId={accountScopeId}
        resolvedTheme={resolvedTheme}
        chatDisplayMode={chatDisplayMode}
        onClose={() => setPaletteOpen(false)}
        onSelectChat={handleSelectChat}
        onSelectCustomFolder={(fid) => {
          setViewMode('sender');
          setActiveFolderId(fid);
          setMobileInRoom(false);
        }}
        onOpenCreateFolder={() => handleOpenCreateFolder('')}
        onChangeGroupSortMode={setGroupSortMode}
        onOpenTriage={() => setTriageOpen(true)}
        onSyncAll={handleSyncAll}
        onToggleChatDisplayMode={() =>
          setChatDisplayMode(chatDisplayMode === 'bubble' ? 'card' : 'bubble')
        }
        onToggleTheme={toggleQuickTheme}
        onSwitchClassic={onNavigateClassic}
      />

      {/* 一分钟快速分拣弹层 */}
      <TelegramTriageModal
        open={triageOpen}
        accountScopeId={accountScopeId}
        onClose={() => setTriageOpen(false)}
        onApplied={handleTriageApplied}
      />

      {/* 原生 TG 自定义文件夹新建与编辑弹窗 */}
      <TelegramFolderModal
        open={folderModalOpen}
        editingFolder={editingFolder}
        allFolders={customFolders}
        initialSenderKey={initialFolderSenderKey}
        accounts={accounts}
        knownSenders={allKnownSenders.length > 0 ? allKnownSenders : senders}
        onClose={() => setFolderModalOpen(false)}
        onSave={handleSaveCustomFolder}
        onReorderFolders={handleReorderCustomFolders}
        onDelete={handleDeleteCustomFolder}
      />
      {/* 原信富文本安全隔离弹窗 */}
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
            defaultAccountId={composeDefaultAccountId}
            defaultTo={composeDefaultTo}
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
          refreshTriageBadge();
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
