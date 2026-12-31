import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Code2,
  ExternalLink,
  FileText,
  Languages,
  LayoutList,
  Loader2,
  Mail,
  MailOpen,
  MessageSquare,
  MoreHorizontal,
  Reply,
  ShieldCheck,
  Star,
  Trash2,
  UserSearch,
  Image as ImageIcon,
  ChevronUp,
  X,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type Attachment,
  type ChatBubbleMessage,
  type MailFilter,
  type MessageDetail as MessageDetailType,
  type MessageSummary,
  type SenderThread,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useAnimeSlidingPill } from '../hooks/useAnimeMotion';
import { useI18n } from '../i18n';
import { useMailDisplayPrefs, type DefaultMailBodyMode } from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import { triggerMicroFeedback } from '../utils/animeMotion';
import type { ClassicLayoutStyle } from '../utils/classicLayoutPrefs';
import {
  mergeClassicThreadMessagesDesc,
  shouldAutoScrollClassicThreadOnNewMessage,
  type ClassicContactDrillTarget,
  type ClassicDetailViewMode,
  type ClassicThreadStyle,
} from '../utils/classicContactView';
import { createByteBudgetedClassicThreadCache } from '../utils/byteBudgetLru';
import {
  ATTACHMENT_THUMB_HEIGHT_PRESETS,
  filterVisibleMessageAttachments,
  resolveAttachmentThumbPresetKey,
  resolveBubbleTextShellState,
} from '../utils/attachmentPreview';
import {
  BUBBLE_MAX_HEIGHT_PRESETS,
  resolveBubbleMaxHeightPresetKey,
} from '../utils/bubbleHeight';
import { isStaleSameLangTranslation } from '../utils/mailLanguage';
import { buildComposePresetFromDetail, type ComposeMode } from '../utils/mailReply';
import { summarizeMailSelection } from '../utils/mailSelection';
import {
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from '../utils/officialFeedback';
import {
  extractBubbleSelectedText,
  isEditableContextMenuTarget,
  normalizeContextMenuLinkHref,
  shouldFetchFullDetailForForward,
} from '../utils/tgBubbleContextMenu';
import {
  buildReplyLookupIndex,
  resolveBubbleReplyTarget,
} from '../utils/tgReplyQuote';
import {
  formatTGDatePill,
  getDayKey,
} from '../tg/tgUtils';
import { TelegramHTMLModal } from '../tg/TelegramHTMLModal';
import { TelegramBubbleReplyQuote } from '../tg/stream/TelegramBubbleReplyQuote';
import {
  TelegramMessageAccountBadge,
  TelegramMessageBody,
  resolveMessageBodyState,
} from '../tg/stream/TelegramMessageBody';
import {
  TelegramMessageContextMenu,
  type BubbleContextMenuState,
} from '../tg/stream/TelegramMessageContextMenu';
import {
  AttachmentPreviewModal,
  type PreviewAttachmentTarget,
} from './AttachmentPreviewModal';
import { MessageAttachmentTray } from './MessageAttachmentTray';
import { ToggleableTimestamp } from './ToggleableTimestamp';
import { SenderAvatar } from './SenderAvatar';
import { EmptyStageMood } from './EmptyStageMood';
import { setRenderScope } from '../utils/renderMemory';

const THREAD_PAGE_SIZE = 16;
const MAX_AUTO_FOCUS_PAGES = 4;
// 模块级常驻双上限字节预算快照缓存：即使组件在「单封 ⇄ 聚合」间卸载重挂也能 0ms 秒开
const classicThreadCache = createByteBudgetedClassicThreadCache<ChatBubbleMessage>({
  maxEntries: 12,
  maxBytes: 8 * 1024 * 1024,
});

export function patchClassicThreadCacheMessage(
  msgId: number,
  patcher: (item: ChatBubbleMessage) => ChatBubbleMessage
): void {
  classicThreadCache.patchMessage(msgId, patcher);
}

export function removeClassicThreadCacheMessage(msgId: number): void {
  classicThreadCache.removeMessage(msgId);
}

export function clearClassicThreadCache(): void {
  classicThreadCache.clear();
}

export function pruneClassicThreadCacheExcept(
  keepScopeKey?: string | null
): number {
  return classicThreadCache.pruneExcept(keepScopeKey);
}

const NOOP = () => {};
const FLASH_HIGHLIGHT_CLASSES = [
  'ring-2',
  'ring-[#DC6850]/70',
  'dark:ring-[#E37A63]/75',
];

export interface ClassicContactThreadViewProps {
  contact: ClassicContactDrillTarget | null;
  senderThread?: SenderThread | null;
  accounts: Account[];
  selectedAccountId: number;
  activeFilter?: MailFilter;
  /** 左栏刚切邮箱且原联系人已退出、等待新列表首条目标落地期间冻结右栏，杜绝中间态双跳与无效请求 */
  scopePending?: boolean;
  selectedMessageId: number | null;
  focusNonce: number;
  refreshToken: number;
  detailViewMode: ClassicDetailViewMode;
  threadStyle: ClassicThreadStyle;
  layoutStyle?: ClassicLayoutStyle;
  resolvedTheme: ResolvedTheme;
  unreadCount?: number;
  accountCount?: number;
  isContactDrilled?: boolean;
  onClearAccountScope?: () => void;
  onChangeDetailViewMode: (mode: ClassicDetailViewMode) => void;
  onChangeThreadStyle: (style: ClassicThreadStyle) => void;
  onBackMobile: () => void;
  onOpenPalette?: () => void;
  onSelectMessageFromThread: (msg: MessageSummary, switchToSingle?: boolean) => void;
  onViewContactMessages?: (contact: ClassicContactDrillTarget) => void;
  onToggleRead: (msg: MessageSummary | MessageDetailType) => Promise<void> | void;
  onToggleStar: (msg: MessageSummary | MessageDetailType) => Promise<void> | void;
  onDelete: (msg: MessageSummary | MessageDetailType) => Promise<void> | void;
  onBatchAction?: (
    action: 'mark_read' | 'mark_unread' | 'star' | 'unstar' | 'delete',
    ids: number[]
  ) => Promise<boolean | void> | boolean | void;
  onMarkSenderRead?: (
    senderKey: string,
    accountIdOverride?: number
  ) => Promise<void> | void;
  onOpenComposeWithDraft?: (params: {
    mode: ComposeMode;
    defaultAccountId?: number;
    defaultTo?: string;
    initialCc?: string;
    initialSubject?: string;
    initialBody?: string;
    replyToMsgId?: number;
    forwardFromMsgId?: number;
    forwardedAttachmentsHint?: Attachment[];
    defaultIdentityId?: number;
    defaultFromEmail?: string;
    defaultFromName?: string;
    defaultReplyTo?: string;
  }) => void;
  onTranslationUpdated?: (
    messageId: number,
    patch: {
      translated_subject: string;
      translated_body: string;
      translated_html?: string;
      has_translated_html: boolean;
    }
  ) => void;
  onCopyToast?: (text: string, toastLabel: string) => void;
}

export const ClassicContactThreadView: React.FC<ClassicContactThreadViewProps> = React.memo(({
  contact,
  senderThread = null,
  accounts,
  selectedAccountId,
  activeFilter = 'all',
  scopePending = false,
  selectedMessageId,
  focusNonce,
  refreshToken,
  detailViewMode,
  threadStyle,
  layoutStyle = 'floating-paper',
  resolvedTheme,
  unreadCount,
  accountCount,
  isContactDrilled = false,
  onClearAccountScope,
  onChangeDetailViewMode,
  onChangeThreadStyle,
  onBackMobile,
  onOpenPalette,
  onSelectMessageFromThread,
  onViewContactMessages,
  onToggleRead,
  onToggleStar,
  onDelete,
  onBatchAction,
  onMarkSenderRead,
  onOpenComposeWithDraft,
  onTranslationUpdated,
  onCopyToast,
}) => {
  const { isEn, tr } = useI18n();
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
  } = useMailDisplayPrefs();
  const activeThumbPreset = resolveAttachmentThumbPresetKey(attachmentThumbHeight);
  const activeBubbleHeightPreset = resolveBubbleMaxHeightPresetKey(bubbleMaxHeight);

  const [messagesDesc, setMessagesDesc] = useState<ChatBubbleMessage[]>([]);
  const [loadedScopeKey, setLoadedScopeKey] = useState<string>('');
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [htmlModalMsg, setHtmlModalMsg] = useState<ChatBubbleMessage | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewAttachmentTarget | null>(null);
  const [bubbleCtxMenu, setBubbleCtxMenu] = useState<BubbleContextMenuState | null>(null);
  // 聚合邮件多选（右键「多选此邮件」或点击批量勾选进入）
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set<number>());
  const [batchBusy, setBatchBusy] = useState(false);

  const [copiedId, setCopiedId] = useState<string | number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [richModeOverrideIds, setRichModeOverrideIds] = useState<
    Record<number, DefaultMailBodyMode>
  >({});
  const [fullTextById, setFullTextById] = useState<Record<number, string>>({});
  const [fullHTMLById, setFullHTMLById] = useState<Record<number, string>>({});
  const [fullTransHTMLById, setFullTransHTMLById] = useState<Record<number, string>>({});
  const [loadingFullIds, setLoadingFullIds] = useState<Record<number, boolean>>({});
  const [translatedOpenIds, setTranslatedOpenIds] = useState<Record<number, boolean>>({});
  const [translatingIds, setTranslatingIds] = useState<Record<number, boolean>>({});
  const [translateErrById, setTranslateErrById] = useState<Record<number, string>>({});

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const threadContentRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const messagesDescRef = useRef<ChatBubbleMessage[]>(messagesDesc);
  messagesDescRef.current = messagesDesc;
  const loadedScopeKeyRef = useRef<string>(loadedScopeKey);
  loadedScopeKeyRef.current = loadedScopeKey;
  const threadRevealAnimRef = useRef<Animation | null>(null);
  const reqSeqRef = useRef(0);
  const loadingOlderRef = useRef(false);
  const loadingDelayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightedElRef = useRef<HTMLElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoFocusPageTriesRef = useRef(0);
  const lastHandledFocusRef = useRef<string>('');
  const lastRefreshTokenRef = useRef<number>(refreshToken);
  const prevLatestIdRef = useRef<number>(0);
  const stickToBottomRef = useRef<boolean>(true);
  const pendingPrependScrollRef = useRef<{
    prevScrollHeight: number;
    prevScrollTop: number;
  } | null>(null);

  const senderKey = contact?.senderKey?.trim().toLowerCase() || '';
  const threadQueryFilter = activeFilter === 'spam' ? 'spam' : undefined;
  const scopeKey = `${senderKey}|${selectedAccountId}|${threadQueryFilter || 'all'}`;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const activeScopedAccount = useMemo(
    () =>
      selectedAccountId > 0
        ? accounts.find((a) => a.id === selectedAccountId) || null
        : null,
    [accounts, selectedAccountId]
  );

  // 切换联系人线程且新作用域数据真正落地后，才释放上一线程已渲染的正文（避免过渡期间旧正文被提前卸载变白）
  useLayoutEffect(() => {
    const activeRenderScope = loadedScopeKey || scopeKey;
    setRenderScope('classic:' + activeRenderScope);
  }, [loadedScopeKey, scopeKey]);
  const prevRevealedScopeRef = useRef<string>('');
  const isScopeTransitioning =
    scopePending || (Boolean(senderKey) && loadedScopeKey !== scopeKey);

  const orderedMessages = useMemo(() => [...messagesDesc].reverse(), [messagesDesc]);
  const detailModePill = useAnimeSlidingPill<HTMLDivElement>(
    senderKey ? detailViewMode : null,
    `${isEn ? 'en' : 'zh'}:${Math.max(total, orderedMessages.length)}:${Boolean(
      contact && senderKey
    )}`
  );
  const threadStylePill = useAnimeSlidingPill<HTMLDivElement>(
    senderKey ? threadStyle : null,
    Boolean(contact && senderKey)
  );
  const replyLookupIndex = useMemo(
    () => buildReplyLookupIndex(orderedMessages),
    [orderedMessages]
  );

  const isFeedbackBot = Boolean(
    contact && isOfficialFeedbackEmail(contact.senderAddress || contact.senderKey)
  );
  const headerName = useMemo(() => {
    if (!contact) return '';
    if (isFeedbackBot) return getOfficialFeedbackBotName(tr);
    return (
      senderThread?.custom_name?.trim() ||
      senderThread?.sender_name?.trim() ||
      contact.senderName ||
      contact.senderAddress ||
      contact.senderKey
    );
  }, [contact, isFeedbackBot, senderThread, tr]);

  const unreadInLoaded = useMemo(
    () => orderedMessages.filter((m) => !m.is_read).length,
    [orderedMessages]
  );

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
      if (highlightedElRef.current) {
        highlightedElRef.current.classList.remove(...FLASH_HIGHLIGHT_CLASSES);
        highlightedElRef.current = null;
      }
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (loadingDelayTimerRef.current) clearTimeout(loadingDelayTimerRef.current);
      threadRevealAnimRef.current?.cancel();
      // 卸载时仅保留当前联系人会话快照，释放其余联系人缓存
      classicThreadCache.pruneExcept(scopeKeyRef.current);
    };
  }, []);

  // 点击外部或 Esc 关闭顶栏 ⋯ 更多菜单
  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (
        moreMenuRef.current &&
        !moreMenuRef.current.contains(ev.target as Node)
      ) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector('[data-mh-modal-open="1"]')
      ) {
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [moreMenuOpen]);

  const loadThreadPage = useCallback(
    async (opts: { reset: boolean; offset: number; silent?: boolean }) => {
      if (!senderKey) return;
      if (!opts.reset && loadingOlderRef.current) return;
      const seq = ++reqSeqRef.current;
      if (opts.reset) {
        loadingOlderRef.current = false;
        setLoadingOlder(false);
        if (loadingDelayTimerRef.current) {
          clearTimeout(loadingDelayTimerRef.current);
          loadingDelayTimerRef.current = null;
        }
        if (!opts.silent) {
          // 120ms 延迟计时器：请求足够快时直接渲染，避免“闪一下转圈”
          loadingDelayTimerRef.current = setTimeout(() => {
            loadingDelayTimerRef.current = null;
            if (seq === reqSeqRef.current) setLoading(true);
          }, 120);
        }
      } else {
        loadingOlderRef.current = true;
        setLoadingOlder(true);
        if (scrollRef.current) {
          pendingPrependScrollRef.current = {
            prevScrollHeight: scrollRef.current.scrollHeight,
            prevScrollTop: scrollRef.current.scrollTop,
          };
        }
      }

      try {
        const res = await api.listTGMessages({
          sender_key: senderKey,
          account_id: selectedAccountId > 0 ? selectedAccountId : undefined,
          filter: threadQueryFilter,
          limit: THREAD_PAGE_SIZE,
          offset: opts.offset,
        });
        if (seq !== reqSeqRef.current) return;
        setTotal(res.total);
        setLoadedScopeKey(scopeKey);
        setMessagesDesc((prev) => {
          const isSameScope = loadedScopeKeyRef.current === scopeKey;
          const basePrev = opts.reset && !isSameScope ? [] : prev;
          const next = mergeClassicThreadMessagesDesc(basePrev, res.items, opts.reset);
          const nextHasMore = next.length < res.total && res.items.length > 0;
          setHasMoreOlder(nextHasMore);
          classicThreadCache.set(scopeKey, {
            items: next,
            total: res.total,
            hasMoreOlder: nextHasMore,
            updatedAt: Date.now(),
          });
          return next;
        });
      } catch {
        if (seq === reqSeqRef.current && !opts.reset) {
          pendingPrependScrollRef.current = null;
        }
      } finally {
        if (seq === reqSeqRef.current) {
          if (opts.reset) {
            if (loadingDelayTimerRef.current) {
              clearTimeout(loadingDelayTimerRef.current);
              loadingDelayTimerRef.current = null;
            }
            setLoading(false);
          } else {
            loadingOlderRef.current = false;
            setLoadingOlder(false);
          }
        }
      }
    },
    [senderKey, selectedAccountId, threadQueryFilter, scopeKey]
  );

  // 切换联系人或账号范围时重置局部 UI 状态并加载聚合往来流（SWR 保留旧画面直到新数据就绪，彻底杜绝闪「暂无往来邮件」与白屏大跳）
  useEffect(() => {
    if (scopePending) return;
    setBubbleCtxMenu(null);
    setMoreMenuOpen(false);
    setSelectionMode(false);
    setSelectedIds(new Set<number>());
    setBatchBusy(false);
    setExpandedIds({});
    setRichModeOverrideIds({});
    setFullTextById({});
    setFullHTMLById({});
    setFullTransHTMLById({});
    setTranslatedOpenIds({});
    setTranslateErrById({});
    autoFocusPageTriesRef.current = 0;
    lastHandledFocusRef.current = '';
    prevLatestIdRef.current = 0;
    stickToBottomRef.current = true;
    lastRefreshTokenRef.current = refreshToken;
    if (!senderKey) {
      if (loadingDelayTimerRef.current) {
        clearTimeout(loadingDelayTimerRef.current);
        loadingDelayTimerRef.current = null;
      }
      setLoading(false);
      setLoadedScopeKey('');
      setMessagesDesc([]);
      setTotal(0);
      setHasMoreOlder(false);
      return;
    }
    const cached = classicThreadCache.get(scopeKey);
    if (cached) {
      if (loadingDelayTimerRef.current) {
        clearTimeout(loadingDelayTimerRef.current);
        loadingDelayTimerRef.current = null;
      }
      setLoadedScopeKey(scopeKey);
      setMessagesDesc(cached.items);
      setTotal(cached.total);
      setHasMoreOlder(cached.hasMoreOlder);
      setLoading(false);
      void loadThreadPage({ reset: true, offset: 0, silent: true });
      return;
    }
    // 同一联系人切至某具体邮箱且信箱过滤器未变时，优先从当前已展示消息做 0ms 本地预过滤，避免清空闪烁或错显旧信箱邮件
    const [prevLoadedSender = '', , prevLoadedFilter = 'all'] =
      loadedScopeKeyRef.current.split('|');
    const currentQueryFilter = threadQueryFilter || 'all';
    if (
      prevLoadedSender === senderKey &&
      prevLoadedFilter === currentQueryFilter &&
      selectedAccountId > 0 &&
      messagesDescRef.current.length > 0
    ) {
      const localScoped = messagesDescRef.current.filter(
        (m) => m.account_id === selectedAccountId
      );
      if (localScoped.length > 0) {
        setLoadedScopeKey(scopeKey);
        setMessagesDesc(localScoped);
        setTotal(localScoped.length);
        setHasMoreOlder(false);
        setLoading(false);
        void loadThreadPage({ reset: true, offset: 0, silent: true });
        return;
      }
    }
    // 跨联系人或冷缓存切换：保留旧画面柔和过渡，绝不先 setMessagesDesc([]) 闪出空态图标
    void loadThreadPage({ reset: true, offset: 0, silent: false });
  }, [scopePending, scopeKey, senderKey, selectedAccountId, loadThreadPage]);

  // 外部事件（SSE 新邮件、撤删恢复、同步完成、写信发送等）仅在 refreshToken 真正变化时静默刷新，杜绝切换联系人时双发请求
  useEffect(() => {
    if (lastRefreshTokenRef.current === refreshToken) return;
    lastRefreshTokenRef.current = refreshToken;
    if (!senderKey) return;
    void loadThreadPage({ reset: true, offset: 0, silent: true });
  }, [refreshToken, senderKey, loadThreadPage]);

  // 加载更早历史后补偿 scrollTop 防止视口跳回顶部
  useLayoutEffect(() => {
    const snap = pendingPrependScrollRef.current;
    const sc = scrollRef.current;
    if (!snap || !sc) return;
    pendingPrependScrollRef.current = null;
    const delta = sc.scrollHeight - snap.prevScrollHeight;
    if (delta > 0) {
      sc.scrollTop = snap.prevScrollTop + delta;
    }
  }, [orderedMessages.length]);

  // 仅当新作用域数据真正就绪落地（loadedScopeKey === scopeKey）时，先在绘制前同步静默落位，再对内部消息容器播唯一一次轻柔浮现（不晃动外层底板）
  useLayoutEffect(() => {
    if (!senderKey || scopePending) {
      if (!senderKey) prevRevealedScopeRef.current = '';
      return;
    }
    if (loadedScopeKey !== scopeKey) return;
    if (prevRevealedScopeRef.current === scopeKey) return;
    prevRevealedScopeRef.current = scopeKey;

    const sc = scrollRef.current;
    if (sc && (!selectedMessageId || selectedMessageId <= 0)) {
      sc.scrollTop = sc.scrollHeight;
    }

    const contentEl = threadContentRef.current;
    if (
      contentEl &&
      typeof contentEl.animate === 'function' &&
      !(
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      )
    ) {
      try {
        threadRevealAnimRef.current?.cancel();
        threadRevealAnimRef.current = contentEl.animate(
          [
            { opacity: 0.52, transform: 'translate3d(0, 6px, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ],
          {
            duration: 200,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          }
        );
      } catch {
        // ignore unsupported WAAPI errors
      }
    }
  }, [scopePending, loadedScopeKey, scopeKey, senderKey, selectedMessageId]);

  const clearFlashHighlight = useCallback(() => {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = null;
    if (highlightedElRef.current) {
      highlightedElRef.current.classList.remove(...FLASH_HIGHLIGHT_CLASSES);
      highlightedElRef.current = null;
    }
  }, []);

  const scrollToAndHighlightMessage = useCallback(
    (msgId: number, behavior: ScrollBehavior = 'smooth') => {
      const container = scrollRef.current;
      if (!container) return false;
      const el = container.querySelector<HTMLElement>(
        `[data-classic-thread-msg="${msgId}"]`
      );
      if (!el) return false;
      el.scrollIntoView({ block: 'center', behavior });
      clearFlashHighlight();
      el.classList.add(...FLASH_HIGHLIGHT_CLASSES);
      highlightedElRef.current = el;
      highlightTimerRef.current = setTimeout(() => {
        highlightTimerRef.current = null;
        if (highlightedElRef.current === el) {
          highlightedElRef.current = null;
        }
        el.classList.remove(...FLASH_HIGHLIGHT_CLASSES);
      }, 2200);
      return true;
    },
    [clearFlashHighlight]
  );

  // 中栏目录切换同一联系人的不同邮件时，平滑定位并高亮对应气泡/卡片；不在首屏页时自动翻页补载
  useEffect(() => {
    if (!senderKey || scopePending || loadedScopeKey !== scopeKey || orderedMessages.length === 0) return;
    const latestMsg = orderedMessages[orderedMessages.length - 1];
    const latestId = latestMsg?.id || 0;
    const focusKey = `${scopeKey}:${selectedMessageId ?? 0}:${focusNonce}`;
    if (lastHandledFocusRef.current === focusKey) {
      // 同一会话停留期间收到新邮件（尤其是未点开特定单封时）：若贴底或为本人发信则平滑滚至最新消息
      const prevLatest = prevLatestIdRef.current;
      prevLatestIdRef.current = Math.max(prevLatest, latestId);
      const sc = scrollRef.current;
      if (sc && latestId > prevLatest) {
        const distFromBottom = Math.max(
          0,
          sc.scrollHeight - sc.scrollTop - sc.clientHeight
        );
        if (
          shouldAutoScrollClassicThreadOnNewMessage({
            prevLatestId: prevLatest,
            nextLatestId: latestId,
            latestDirection: latestMsg?.direction,
            selectedMessageId,
            distFromBottom,
            stickToBottom: stickToBottomRef.current,
          })
        ) {
          stickToBottomRef.current = true;
          const raf = requestAnimationFrame(() => {
            const curSc = scrollRef.current;
            if (curSc) {
              curSc.scrollTo({ top: curSc.scrollHeight, behavior: 'smooth' });
            }
          });
          return () => cancelAnimationFrame(raf);
        }
      }
      return;
    }

    if (selectedMessageId && selectedMessageId > 0) {
      const exists = orderedMessages.some((m) => m.id === selectedMessageId);
      if (exists) {
        const isFirstFocusForScope = !lastHandledFocusRef.current.startsWith(
          `${scopeKey}:`
        );
        lastHandledFocusRef.current = focusKey;
        prevLatestIdRef.current = latestId;
        const raf = requestAnimationFrame(() => {
          scrollToAndHighlightMessage(
            selectedMessageId,
            isFirstFocusForScope ? 'auto' : 'smooth'
          );
        });
        return () => cancelAnimationFrame(raf);
      }
      if (
        hasMoreOlder &&
        !loadingOlder &&
        autoFocusPageTriesRef.current < MAX_AUTO_FOCUS_PAGES
      ) {
        autoFocusPageTriesRef.current += 1;
        void loadThreadPage({ reset: false, offset: messagesDesc.length });
        return;
      }
    }

    // 未指定特定消息时，首次打开联系人聚合默认滚至最新一条（底部）
    lastHandledFocusRef.current = focusKey;
    prevLatestIdRef.current = latestId;
    stickToBottomRef.current = true;
    const sc = scrollRef.current;
    if (sc && Math.abs(sc.scrollHeight - sc.clientHeight - sc.scrollTop) > 4) {
      sc.scrollTop = sc.scrollHeight;
    }
  }, [
    senderKey,
    scopePending,
    loadedScopeKey,
    scopeKey,
    selectedMessageId,
    focusNonce,
    orderedMessages,
    hasMoreOlder,
    loadingOlder,
    messagesDesc.length,
    loadThreadPage,
    scrollToAndHighlightMessage,
  ]);

  const handleCopyTextWithKey = useCallback(
    async (
      val: string,
      key: string | number,
      toastLabel?: string,
      feedbackEl?: HTMLElement | null
    ) => {
      if (!val) return;
      if (feedbackEl) {
        triggerMicroFeedback(feedbackEl, 'check');
      }
      await copyText(val);
      setCopiedId(key);
      if (toastLabel && onCopyToast) {
        onCopyToast(val, toastLabel);
      }
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedId((prev) => (prev === key ? null : prev));
      }, 1800);
    },
    [onCopyToast]
  );

  const handleToggleExpand = useCallback(
    async (msg: ChatBubbleMessage) => {
      const nextExpanded = !expandedIds[msg.id];
      setExpandedIds((prev) => ({ ...prev, [msg.id]: nextExpanded }));
      if (!nextExpanded) return;

      const needsFullText = msg.text_truncated && fullTextById[msg.id] === undefined;
      const needsFullHTML = msg.html_truncated && fullHTMLById[msg.id] === undefined;
      if (!needsFullText && !needsFullHTML) return;

      setLoadingFullIds((prev) => ({ ...prev, [msg.id]: true }));
      try {
        const d = await api.getMessage(msg.id, false);
        setFullTextById((prev) => ({ ...prev, [msg.id]: d.text_body || '' }));
        if (d.html_body) {
          setFullHTMLById((prev) => ({ ...prev, [msg.id]: d.html_body }));
        }
        if (d.translated_html) {
          setFullTransHTMLById((prev) => ({
            ...prev,
            [msg.id]: d.translated_html || '',
          }));
        }
      } catch {
        // ignore
      } finally {
        setLoadingFullIds((prev) => ({ ...prev, [msg.id]: false }));
      }
    },
    [expandedIds, fullTextById, fullHTMLById]
  );

  const handleToggleTranslate = useCallback(
    async (msg: ChatBubbleMessage) => {
      if (IS_LITE_EDITION) return;
      const isOpen = Boolean(translatedOpenIds[msg.id]);
      if (isOpen) {
        setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: false }));
        return;
      }

      const staleSameLang = isStaleSameLangTranslation({
        origSubject: msg.subject,
        origText: fullTextById[msg.id] ?? msg.text_body,
        origHTML: fullHTMLById[msg.id] ?? msg.html_body ?? '',
        transSubject: msg.translated_subject,
        transBody: msg.translated_body,
        transHTML: fullTransHTMLById[msg.id] ?? msg.translated_html ?? '',
      });
      const cachedReady =
        !staleSameLang &&
        (Boolean(msg.has_html ? msg.has_translated_html : msg.translated_body) ||
          (!msg.has_html && Boolean(msg.translated_subject)));

      if (cachedReady) {
        setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: true }));
        return;
      }

      setTranslatingIds((prev) => ({ ...prev, [msg.id]: true }));
      setTranslateErrById((prev) => ({ ...prev, [msg.id]: '' }));
      try {
        const res = await api.translateMessage(msg.id, staleSameLang);
        classicThreadCache.patchMessage(msg.id, (item) => ({
          ...item,
          translated_subject: res.translated_subject || '',
          translated_body: res.translated_body || '',
          translated_html: res.translated_html || '',
          has_translated_html: Boolean(res.has_translated_html),
        }));
        setMessagesDesc((prev) =>
          prev.map((m) =>
            m.id === msg.id
              ? {
                  ...m,
                  translated_subject: res.translated_subject || '',
                  translated_body: res.translated_body || '',
                  translated_html: res.translated_html || '',
                  has_translated_html: Boolean(res.has_translated_html),
                }
              : m
          )
        );
        if (res.translated_html) {
          setFullTransHTMLById((prev) => ({
            ...prev,
            [msg.id]: res.translated_html || '',
          }));
        }
        setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: true }));
        onTranslationUpdated?.(msg.id, {
          translated_subject: res.translated_subject || '',
          translated_body: res.translated_body || '',
          translated_html: res.translated_html || '',
          has_translated_html: Boolean(res.has_translated_html),
        });
      } catch (e: unknown) {
        setTranslateErrById((prev) => ({
          ...prev,
          [msg.id]: e instanceof Error ? e.message : tr('翻译失败', 'Translation failed'),
        }));
      } finally {
        setTranslatingIds((prev) => ({ ...prev, [msg.id]: false }));
      }
    },
    [
      translatedOpenIds,
      fullTextById,
      fullHTMLById,
      fullTransHTMLById,
      onTranslationUpdated,
      tr,
    ]
  );

  const handleToggleStarMsg = useCallback(
    async (msg: ChatBubbleMessage) => {
      const nextStar = !msg.is_starred;
      classicThreadCache.patchMessage(msg.id, (item) => ({ ...item, is_starred: nextStar }));
      setMessagesDesc((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, is_starred: nextStar } : m))
      );
      await onToggleStar(msg);
    },
    [onToggleStar]
  );

  const handleToggleReadMsg = useCallback(
    async (msg: ChatBubbleMessage) => {
      const nextRead = !msg.is_read;
      classicThreadCache.patchMessage(msg.id, (item) => ({ ...item, is_read: nextRead }));
      setMessagesDesc((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, is_read: nextRead } : m))
      );
      await onToggleRead(msg);
    },
    [onToggleRead]
  );

  const handleDeleteMsg = useCallback(
    async (msg: ChatBubbleMessage) => {
      classicThreadCache.removeMessage(msg.id);
      setMessagesDesc((prev) => prev.filter((m) => m.id !== msg.id));
      setTotal((prev) => Math.max(0, prev - 1));
      await onDelete(msg);
    },
    [onDelete]
  );

  const handleUnsubscribeMsg = useCallback(
    async (msg: ChatBubbleMessage) => {
      if (IS_LITE_EDITION) {
        onCopyToast?.(
          '',
          tr(
            '当前为纯收件版，已物理禁用外部一键退订请求',
            'Read-only edition disables outbound one-click unsubscribe requests'
          )
        );
        return;
      }
      if (msg.dkim_status !== 'pass') {
        onCopyToast?.(
          '',
          tr(
            '该邮件 DKIM 未通过可信验证，已禁用一键退订',
            'DKIM verification not trusted — one-click unsubscribe disabled'
          )
        );
        return;
      }
      try {
        await api.unsubscribeMessage(msg.id, false);
        onCopyToast?.(
          '',
          tr('已提交一键退订请求', 'One-click unsubscribe request sent')
        );
      } catch (err) {
        onCopyToast?.(
          '',
          err instanceof Error && err.message
            ? err.message
            : tr('退订失败，请稍后重试', 'Unsubscribe failed')
        );
      }
    },
    [onCopyToast, tr]
  );

  const handleForwardMsg = useCallback(
    async (msg: ChatBubbleMessage) => {
      if (IS_LITE_EDITION || !onOpenComposeWithDraft) return;
      let sourceDetail: MessageDetailType | null = null;
      if (shouldFetchFullDetailForForward(msg, fullTextById, fullHTMLById)) {
        try {
          sourceDetail = await api.getMessage(msg.id, false);
        } catch {
          // fallback below
        }
      }
      const effectiveDetail: MessageDetailType = sourceDetail || {
        ...msg,
        text_body: fullTextById[msg.id] ?? msg.text_body ?? '',
        html_body: fullHTMLById[msg.id] ?? msg.html_body ?? '',
        attachments: msg.attachments || [],
      };
      const preset = buildComposePresetFromDetail(effectiveDetail, 'forward', isEn, {
        accounts,
      });
      onOpenComposeWithDraft({
        mode: 'forward',
        defaultAccountId: preset.defaultAccountId,
        defaultTo: preset.defaultTo,
        initialCc: preset.initialCc,
        initialSubject: preset.initialSubject,
        initialBody: preset.initialBody,
        forwardFromMsgId: preset.forwardFromMsgId,
        forwardedAttachmentsHint: effectiveDetail.attachments.filter(
          (a) => !a.is_inline
        ),
      });
    },
    [onOpenComposeWithDraft, fullTextById, fullHTMLById, isEn]
  );

  const handleReplyMsg = useCallback(
    async (msg: ChatBubbleMessage) => {
      if (IS_LITE_EDITION || !onOpenComposeWithDraft) return;
      let sourceDetail: MessageDetailType | null = null;
      if (shouldFetchFullDetailForForward(msg, fullTextById, fullHTMLById)) {
        try {
          sourceDetail = await api.getMessage(msg.id, false);
        } catch {
          // 回退使用当前聚合流中已有正文
        }
      }
      const effectiveDetail: MessageDetailType = sourceDetail || {
        ...msg,
        text_body: fullTextById[msg.id] ?? msg.text_body ?? '',
        html_body: fullHTMLById[msg.id] ?? msg.html_body ?? '',
        attachments: msg.attachments || [],
      };
      const preset = buildComposePresetFromDetail(effectiveDetail, 'reply', isEn, {
        accounts,
      });
      onOpenComposeWithDraft({
        mode: 'reply',
        defaultAccountId: preset.defaultAccountId,
        defaultTo: preset.defaultTo || contact?.senderAddress || senderKey,
        initialCc: preset.initialCc,
        initialSubject: preset.initialSubject,
        initialBody: preset.initialBody,
        replyToMsgId: preset.replyToMsgId,
        defaultIdentityId: preset.defaultIdentityId,
        defaultFromEmail: preset.defaultFromEmail,
        defaultFromName: preset.defaultFromName,
        defaultReplyTo: preset.defaultReplyTo,
      });
    },
    [onOpenComposeWithDraft, fullTextById, fullHTMLById, isEn, contact, senderKey, accounts]
  );

  const handleHeaderReply = useCallback(() => {
    if (!onOpenComposeWithDraft || !contact) return;
    let target: ChatBubbleMessage | null = null;
    for (let i = orderedMessages.length - 1; i >= 0; i--) {
      if (orderedMessages[i].direction !== 'outbound') {
        target = orderedMessages[i];
        break;
      }
    }
    if (!target && orderedMessages.length > 0) {
      target = orderedMessages[orderedMessages.length - 1];
    }
    if (target) {
      void handleReplyMsg(target);
      return;
    }
    const defaultAccountId =
      selectedAccountId > 0 ? selectedAccountId : accounts[0]?.id;
    onOpenComposeWithDraft({
      mode: 'compose',
      defaultAccountId,
      defaultTo: contact.senderAddress || senderKey,
    });
  }, [
    onOpenComposeWithDraft,
    contact,
    orderedMessages,
    handleReplyMsg,
    selectedAccountId,
    accounts,
    senderKey,
  ]);

  const handleJumpToReplyTarget = useCallback(
    async (targetId: number) => {
      if (scrollToAndHighlightMessage(targetId, 'smooth')) return;
      if (!hasMoreOlder || loadingOlder) return;
      await loadThreadPage({ reset: false, offset: messagesDesc.length });
      requestAnimationFrame(() => {
        scrollToAndHighlightMessage(targetId, 'smooth');
      });
    },
    [scrollToAndHighlightMessage, hasMoreOlder, loadingOlder, loadThreadPage, messagesDesc.length]
  );

  const handleMarkAllReadInThread = useCallback(async () => {
    if (!senderKey || !onMarkSenderRead) return;
    messagesDesc.forEach((m) => {
      if (m.direction === 'outbound') return;
      classicThreadCache.patchMessage(m.id, (item) =>
        item.direction === 'outbound' ? item : { ...item, is_read: true }
      );
    });
    setMessagesDesc((prev) =>
      prev.map((m) => (m.direction === 'outbound' ? m : { ...m, is_read: true }))
    );
    await onMarkSenderRead(senderKey, selectedAccountId);
  }, [senderKey, onMarkSenderRead, selectedAccountId, messagesDesc]);

  const handleSelectForBatch = useCallback((msg: ChatBubbleMessage) => {
    if (!onBatchAction) return;
    setSelectionMode(true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (Number.isFinite(msg.id) && msg.id > 0) next.add(msg.id);
      return next;
    });
  }, [onBatchAction]);

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set<number>());
    setBatchBusy(false);
  }, []);

  const toggleThreadSelection = useCallback((id: number) => {
    if (!Number.isFinite(id) || id <= 0) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const allLoadedSelected = useMemo(() => {
    if (orderedMessages.length === 0) return false;
    return orderedMessages.every((m) => selectedIds.has(m.id));
  }, [orderedMessages, selectedIds]);

  const selectionSummary = useMemo(
    () => summarizeMailSelection(selectedIds, orderedMessages),
    [selectedIds, orderedMessages]
  );

  const handleToggleSelectAllLoaded = useCallback(() => {
    setSelectedIds((prev) => {
      const ids = orderedMessages
        .map((m) => m.id)
        .filter((id) => Number.isFinite(id) && id > 0);
      if (ids.length > 0 && ids.every((id) => prev.has(id))) {
        return new Set<number>();
      }
      return new Set<number>(ids);
    });
  }, [orderedMessages]);

  // 消息刷新/删除后裁剪已失效的选中项
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const alive = new Set(orderedMessages.map((m) => m.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<number>();
      prev.forEach((id) => {
        if (alive.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [orderedMessages, selectedIds.size]);

  // 多选模式按 Esc 退出（弹窗打开时避让；若更多菜单打开则先关菜单）
  useEffect(() => {
    if (!selectionMode || bubbleCtxMenu || htmlModalMsg || previewTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector('[data-mh-modal-open="1"]')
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
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    selectionMode,
    bubbleCtxMenu,
    htmlModalMsg,
    previewTarget,
    moreMenuOpen,
    exitSelectionMode,
  ]);

  const runThreadBatchAction = useCallback(
    async (
      action: 'mark_read' | 'mark_unread' | 'star' | 'unstar' | 'delete',
      overrideIds?: number[]
    ) => {
      if (!onBatchAction || batchBusy) return;
      const rawIds = overrideIds ?? Array.from(selectedIds);
      const ids = rawIds.filter((id) => Number.isFinite(id) && id > 0);
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      setBatchBusy(true);
      if (action === 'mark_read' || action === 'mark_unread') {
        const nextRead = action === 'mark_read';
        for (const id of ids) {
          classicThreadCache.patchMessage(id, (item) =>
            item.direction === 'outbound' ? item : { ...item, is_read: nextRead }
          );
        }
        setMessagesDesc((prev) =>
          prev.map((m) =>
            idSet.has(m.id) && m.direction !== 'outbound'
              ? { ...m, is_read: nextRead }
              : m
          )
        );
      } else if (action === 'star' || action === 'unstar') {
        const nextStar = action === 'star';
        for (const id of ids) {
          classicThreadCache.patchMessage(id, (item) => ({ ...item, is_starred: nextStar }));
        }
        setMessagesDesc((prev) =>
          prev.map((m) => (idSet.has(m.id) ? { ...m, is_starred: nextStar } : m))
        );
      } else if (action === 'delete') {
        for (const id of ids) classicThreadCache.removeMessage(id);
        setMessagesDesc((prev) => prev.filter((m) => !idSet.has(m.id)));
        setTotal((prev) => Math.max(0, prev - ids.length));
      }
      try {
        const result = await onBatchAction(action, ids);
        const succeeded = result !== false;
        setBatchBusy(false);
        if (succeeded) {
          setSelectionMode(false);
          setSelectedIds(new Set<number>());
        } else {
          void loadThreadPage({ reset: true, offset: 0, silent: true });
        }
      } catch {
        setBatchBusy(false);
        void loadThreadPage({ reset: true, offset: 0, silent: true });
      }
    },
    [onBatchAction, batchBusy, selectedIds, loadThreadPage]
  );

  const handleBubbleContextMenu = useCallback(
    (
      ev: React.MouseEvent<HTMLElement>,
      msg: ChatBubbleMessage,
      effectiveBodyMode: DefaultMailBodyMode,
      rawBody: string,
      replyTargetId?: number
    ) => {
      if (isEditableContextMenuTarget(ev.target)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const selectedText = extractBubbleSelectedText(ev.currentTarget);
      const targetEl = ev.target instanceof Element ? ev.target : null;
      const anchorEl =
        typeof targetEl?.closest === 'function' ? targetEl.closest('a') : null;
      const linkHref = normalizeContextMenuLinkHref(
        anchorEl?.getAttribute('href') || ''
      );
      setBubbleCtxMenu({
        anchorX: ev.clientX,
        anchorY: ev.clientY,
        msg,
        isOutbound: msg.direction === 'outbound',
        replyTargetId,
        effectiveBodyMode,
        rawBody,
        selectedText,
        linkHref,
      });
    },
    []
  );

  const isTriIslands = layoutStyle === 'tri-islands';
  const islandShellCls = isTriIslands
    ? 'classic-detail-island flex-1 min-h-0 overflow-hidden bg-white dark:bg-tg-canvas md:rounded-2xl md:border md:border-[#dce1e9] md:dark:border-white/[0.10] md:shadow-2xs md:dark:shadow-[0_2px_14px_rgba(0,0,0,0.42)]'
    : 'classic-detail-island flex-1 min-h-0 overflow-hidden bg-white dark:bg-[#1F1F23] md:rounded-[14px] md:border md:border-black/[0.075] md:dark:border-white/[0.085] md:shadow-[0_1px_2px_rgba(24,24,27,0.04),0_12px_30px_rgba(24,24,27,0.05)] md:dark:shadow-[0_4px_24px_rgba(0,0,0,0.48)]';

  if (!contact || !senderKey) {
    return (
      <main className={`${islandShellCls} flex flex-col items-center ${IS_LITE_EDITION ? 'justify-center' : ''} text-slate-400 dark:text-tg-faint select-none h-full px-6 text-center relative`}>
        <div className="hidden md:block absolute inset-x-0 top-0 h-14 z-20 desktop-drag-region" />
        {IS_LITE_EDITION ? (
          <div className="relative z-10 flex flex-col items-center gap-2 max-w-xs">
            <div className="w-11 h-11 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] flex items-center justify-center text-slate-400 dark:text-tg-muted">
              <MailOpen className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-slate-600 dark:text-tg-text">
              {accountCount === 0
                ? tr('尚未添加邮箱', 'No mailboxes yet')
                : (unreadCount ?? 0) > 0
                ? tr(`还有 ${unreadCount ?? 0} 封未读邮件`, `${unreadCount ?? 0} unread emails`)
                : tr('选择联系人查看往来邮件', 'Select a contact to view thread')}
            </p>
            {onOpenPalette && (
              <button
                type="button"
                onClick={onOpenPalette}
                className="mt-1 px-2.5 py-1 rounded-lg bg-black/[0.045] hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-[11px] font-medium text-slate-500 dark:text-tg-muted transition-colors cursor-pointer"
              >
                {tr('按 ⌘K 搜索或切换视图', 'Press ⌘K to search or switch view')}
              </button>
            )}
          </div>
        ) : (
          <EmptyStageMood
            variant="classic"
            unreadCount={unreadCount}
            accountCount={accountCount}
            onOpenPalette={onOpenPalette}
          />
        )}
      </main>
    );
  }

  const iconBtnCls =
    'p-1 @[360px]:p-1.5 rounded-lg text-[#66645E] dark:text-[#989690] hover:text-[#18181B] dark:hover:text-[#F4F3EF] hover:bg-black/[0.05] dark:hover:bg-white/[0.075] transition-colors shrink-0 cursor-pointer';
  const renderThreadSelectCheckbox = (
    msgId: number,
    checked: boolean,
    extraCls = ''
  ) => (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={tr('选择此邮件', 'Select this email')}
      onClick={(e) => {
        e.stopPropagation();
        toggleThreadSelection(msgId);
      }}
      className={`w-4 h-4 shrink-0 rounded-[5px] border flex items-center justify-center transition-colors cursor-pointer ${
        checked
          ? 'bg-[#B45836] border-[#B45836] text-white dark:bg-[#D98B6A] dark:border-[#D98B6A] dark:text-[#1F1714]'
          : 'bg-white/85 dark:bg-white/[0.07] border-black/20 dark:border-white/25 text-transparent hover:border-[#B45836] dark:hover:border-[#D98B6A]'
      } ${extraCls}`}
    >
      <Check className="w-3 h-3 stroke-[2.6]" />
    </button>
  );
  const displayTotal = Math.max(total, orderedMessages.length);
  const anchorIdx =
    selectedMessageId && selectedMessageId > 0
      ? orderedMessages.findIndex((m) => m.id === selectedMessageId)
      : -1;
  const priorityCenterIdx =
    anchorIdx >= 0 ? anchorIdx : orderedMessages.length - 1;

  return (
    <main className={`${islandShellCls} flex flex-col min-w-0 h-full safe-area-top safe-area-bottom`}>
      {/* 顶栏：与单封视图严丝合缝齐平，左侧承接「单封 ⇄ 聚合」分段切换与联系人摘要，右侧收纳样式微切与更多选项 */}
      <div
        className={`classic-detail-topbar classic-detail-surface @container relative z-30 ${
          isTriIslands
            ? 'h-14 bg-white dark:bg-tg-canvas border-b border-[#eef1f6] dark:border-white/[0.08]'
            : 'h-12.5 bg-white dark:bg-[#1F1F23] border-b border-black/[0.055] dark:border-white/[0.065]'
        } px-2 @[380px]:px-2.5 @[420px]:px-3.5 @[560px]:px-5 flex items-center justify-between gap-1 @[380px]:gap-1.5 @[420px]:gap-2 shrink-0 desktop-drag-region`}
      >
        <div className="flex items-center gap-1.5 @[420px]:gap-2 min-w-0 overflow-hidden">
          <button
            type="button"
            onClick={onBackMobile}
            title={tr('返回列表', 'Back to list')}
            aria-label={tr('返回列表', 'Back to list')}
            className="md:hidden inline-flex items-center gap-1 p-1.5 @[580px]:px-2 rounded-lg text-xs font-medium text-[#484641] dark:text-[#D4D2CC] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span className="hidden @[580px]:inline">{tr('返回', 'Back')}</span>
          </button>

          {/* 单封 ⇄ 聚合 分段切换胶囊 */}
          <div
            ref={detailModePill.containerRef}
            role="tablist"
            aria-label={tr('切换阅读模式', 'Switch reading mode')}
            className="relative inline-flex items-center p-0.5 rounded-[9px] bg-[#F2F1EC] dark:bg-white/[0.075] border border-black/[0.06] dark:border-white/[0.08] shrink-0 desktop-no-drag"
          >
            <span
              ref={detailModePill.pillRef}
              aria-hidden="true"
              className="anime-sliding-pill rounded-[7px] bg-white dark:bg-[#2C2C32] shadow-2xs"
            />
            <button
              type="button"
              role="tab"
              data-pill-key="single"
              aria-selected={detailViewMode === 'single'}
              data-classic-detail-mode="single"
              onClick={() => onChangeDetailViewMode('single')}
              className={`relative z-[1] whitespace-nowrap px-1.5 @[400px]:px-2 py-1 rounded-[7px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                detailViewMode === 'single'
                  ? 'text-[#18181B] dark:text-[#F4F3EF]'
                  : 'text-[#6A6862] dark:text-[#989690] hover:text-[#18181B] dark:hover:text-white'
              }`}
            >
              {tr('单封', 'Single')}
            </button>
            <button
              type="button"
              role="tab"
              data-pill-key="thread"
              aria-selected={detailViewMode === 'thread'}
              data-classic-detail-mode="thread"
              onClick={() => onChangeDetailViewMode('thread')}
              className={`relative z-[1] whitespace-nowrap inline-flex items-center gap-1 px-1.5 @[400px]:px-2 py-1 rounded-[7px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                detailViewMode === 'thread'
                  ? 'text-[#18181B] dark:text-[#F4F3EF]'
                  : 'text-[#6A6862] dark:text-[#989690] hover:text-[#18181B] dark:hover:text-white'
              }`}
            >
              <span>{tr('聚合', 'Thread')}</span>
              {displayTotal > 0 && (
                <span className="hidden @[380px]:inline text-[10px] tabular-nums opacity-70">
                  {displayTotal}
                </span>
              )}
            </button>
          </div>

          <div className="hidden @[560px]:block w-px h-4 bg-black/[0.08] dark:bg-white/[0.09] shrink-0" />

          {/* 当前聚合联系人信息（容器宽度充裕时展示，点击在中栏聚焦目录） */}
          <button
            type="button"
            disabled={!onViewContactMessages}
            onClick={() => onViewContactMessages?.(contact)}
            title={
              onViewContactMessages
                ? tr(
                    `点击在中栏目录聚合筛选 ${headerName} 的全部往来邮件`,
                    `Filter message list for ${headerName}`
                  )
                : headerName
            }
            className={`hidden @[560px]:flex items-center gap-2 min-w-0 px-1.5 py-1 rounded-lg transition-colors text-left ${
              onViewContactMessages
                ? 'hover:bg-black/[0.045] dark:hover:bg-white/[0.07] cursor-pointer'
                : 'cursor-default'
            }`}
          >
            <SenderAvatar
              address={contact.senderAddress || senderKey}
              name={isFeedbackBot ? 'MailLite' : headerName}
              sizeClass="w-6.5 h-6.5"
              roundedClass="rounded-full"
            />
            <div className="min-w-0">
              <div
                data-privacy="identity"
                className="text-[12.5px] font-semibold text-[#18181B] dark:text-[#F4F3EF] truncate leading-tight"
              >
                {headerName}
              </div>
              {contact.senderAddress &&
                contact.senderAddress.toLowerCase() !== headerName.toLowerCase() && (
                  <div
                    data-privacy="identity"
                    className="text-[10.5px] text-[#8A8780] dark:text-[#86847E] truncate leading-tight"
                  >
                    {contact.senderAddress}
                  </div>
                )}
            </div>
          </button>
        </div>

        <div className="flex items-center gap-0.5 @[420px]:gap-1 ml-auto shrink-0">
          {!IS_LITE_EDITION && onOpenComposeWithDraft && (
            <>
              <button
                type="button"
                onClick={handleHeaderReply}
                title={tr('回复此联系人最新往来邮件', 'Reply to latest email')}
                aria-label={tr('回复此联系人', 'Reply')}
                className="classic-outline-chip mh-pressable inline-flex items-center gap-1.5 px-1.5 @[360px]:px-2 @[460px]:px-3 py-1.5 rounded-[8px] text-xs font-medium bg-[#F4F3EE] hover:bg-[#EAE8E0] dark:bg-[#2A2A2F] dark:hover:bg-[#333339] border border-black/[0.08] dark:border-white/[0.10] text-[#1C1B19] dark:text-[#F2F1ED] shadow-[0_1px_1px_rgba(24,24,27,0.03)] transition-colors shrink-0 cursor-pointer"
              >
                <Reply className="w-3.5 h-3.5 stroke-[1.85] shrink-0" />
                <span className="hidden @[460px]:inline">{tr('回复', 'Reply')}</span>
              </button>
              <div className="hidden @[380px]:block w-px h-4 bg-black/[0.08] dark:bg-white/[0.09] mx-0.5 shrink-0" />
            </>
          )}

          {/* 紧凑对话 ⇄ 信纸卡片 轻量排版切换 */}
          <div
            ref={threadStylePill.containerRef}
            role="group"
            aria-label={tr('聚合流样式', 'Thread stream style')}
            className="relative inline-flex items-center p-0.5 rounded-[8px] bg-black/[0.045] dark:bg-white/[0.07]"
          >
            <span
              ref={threadStylePill.pillRef}
              aria-hidden="true"
              className="anime-sliding-pill rounded-[6px] bg-white dark:bg-[#2C2C32] shadow-2xs"
            />
            <button
              type="button"
              data-pill-key="bubble"
              onClick={() => onChangeThreadStyle('bubble')}
              aria-pressed={threadStyle === 'bubble'}
              title={tr('紧凑对话流', 'Compact conversation flow')}
              className={`relative z-[1] p-1 rounded-[6px] transition-colors cursor-pointer ${
                threadStyle === 'bubble'
                  ? 'text-[#18181B] dark:text-white'
                  : 'text-[#73716A] dark:text-[#8E8C86] hover:text-[#18181B] dark:hover:text-white'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              data-pill-key="card"
              onClick={() => onChangeThreadStyle('card')}
              aria-pressed={threadStyle === 'card'}
              title={tr('信纸卡片流（按时间堆叠）', 'Email cards timeline')}
              className={`relative z-[1] p-1 rounded-[6px] transition-colors cursor-pointer ${
                threadStyle === 'card'
                  ? 'text-[#18181B] dark:text-white'
                  : 'text-[#73716A] dark:text-[#8E8C86] hover:text-[#18181B] dark:hover:text-white'
              }`}
            >
              <LayoutList className="w-3.5 h-3.5" />
            </button>
          </div>

          {!isContactDrilled && onViewContactMessages && (
            <button
              type="button"
              onClick={() => onViewContactMessages(contact)}
              title={tr('在中栏目录只看此联系人邮件', 'Filter list by this contact')}
              aria-label={tr('在中栏目录只看此联系人邮件', 'Filter list by this contact')}
              className={iconBtnCls}
            >
              <UserSearch className="w-4 h-4" />
            </button>
          )}

          {unreadInLoaded > 0 && onMarkSenderRead && (
            <button
              type="button"
              onClick={() => void handleMarkAllReadInThread()}
              title={tr('将此联系人全部标为已读', 'Mark all from this contact as read')}
              aria-label={tr('全部标为已读', 'Mark all read')}
              className={iconBtnCls}
            >
              <CheckCheck className="w-4 h-4" />
            </button>
          )}

          {/* ⋯ 更多选项 */}
          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title={tr('更多聚合阅读选项', 'More thread options')}
              aria-label={tr('更多选项', 'More options')}
              aria-expanded={moreMenuOpen}
              className={`p-1 @[360px]:p-1.5 rounded-lg transition-colors cursor-pointer ${
                moreMenuOpen
                  ? 'bg-black/[0.08] text-slate-900 dark:bg-white/[0.12] dark:text-white'
                  : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white hover:bg-black/[0.055] dark:hover:bg-white/[0.08]'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {moreMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-64 rounded-2xl tg-mac-menu p-2 z-40 text-xs text-slate-700 dark:text-tg-text space-y-1.5 select-none tg-pop-in">
                <div className="px-1.5 py-1 space-y-1.5">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-tg-subtle px-1">
                    {tr('默认阅读排版', 'Default Body Layout')}
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/[0.08]">
                    {(
                      [
                        { key: 'rich', label: tr('富文本', 'Rich'), icon: Code2 },
                        { key: 'original', label: tr('原信', 'Original'), icon: MailOpen },
                        { key: 'plain', label: tr('纯文本', 'Plain'), icon: FileText },
                      ] as const
                    ).map((opt) => {
                      const Icon = opt.icon;
                      const active = defaultBodyMode === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => setDefaultBodyMode(opt.key)}
                          className={`py-1 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                            active
                              ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          <Icon className="w-3 h-3 shrink-0" />
                          <span className="truncate">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {!IS_LITE_EDITION && (
                  <>
                    <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />

                    <button
                      type="button"
                      onClick={() => setAllowRemoteImages(!allowRemoteImages)}
                      className="w-full px-2.5 py-1.5 rounded-xl hover:bg-black/[0.06] dark:hover:bg-white/[0.09] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        {allowRemoteImages ? (
                          <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
                        ) : (
                          <ImageIcon className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                        )}
                        <span>{tr('自动加载外链图片', 'Auto-load remote images')}</span>
                      </span>
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center border ${
                          allowRemoteImages
                            ? 'bg-tg-accent border-tg-accent text-white'
                            : 'border-slate-300 dark:border-white/25'
                        }`}
                      >
                        {allowRemoteImages && <Check className="w-3 h-3" />}
                      </span>
                    </button>
                  </>
                )}

                <div className="h-px bg-slate-200/80 dark:bg-white/10 mx-1" />

                <div className="px-1.5 py-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-tg-subtle">
                      {tr('图片高度', 'Image Height')}
                    </span>
                    <span className="text-[10.5px] font-mono tabular-nums text-slate-400 dark:text-tg-subtle">
                      {attachmentThumbHeight}px
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/[0.08]">
                    {ATTACHMENT_THUMB_HEIGHT_PRESETS.map((preset) => {
                      const active = activeThumbPreset === preset.key;
                      const label =
                        preset.key === 'compact'
                          ? tr('小', 'Small')
                          : preset.key === 'standard'
                          ? tr('中', 'Medium')
                          : tr('大', 'Large');
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          onClick={() => setAttachmentThumbHeight(preset.height)}
                          className={`py-1 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center transition-colors cursor-pointer ${
                            active
                              ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="px-1.5 py-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-tg-subtle">
                      {tr('卡片高度', 'Card Height')}
                    </span>
                    <span className="text-[10.5px] font-mono tabular-nums text-slate-400 dark:text-tg-subtle">
                      {bubbleMaxHeight}px
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-slate-100 dark:bg-white/[0.08]">
                    {BUBBLE_MAX_HEIGHT_PRESETS.map((preset) => {
                      const active = activeBubbleHeightPreset === preset.key;
                      const label =
                        preset.key === 'compact'
                          ? tr('小', 'Small')
                          : preset.key === 'standard'
                          ? tr('中', 'Medium')
                          : tr('大', 'Large');
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          onClick={() => setBubbleMaxHeight(preset.height)}
                          className={`py-1 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center transition-colors cursor-pointer ${
                            active
                              ? 'bg-white dark:bg-tg-elevated-alt text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-500 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 聚合邮件多选：右键「多选此邮件」后进入，工具条收纳已读 / 未读 / 星标 / 删除 */}
      {onBatchAction && (
        <div
          className="classic-fold-grid shrink-0"
          data-open={selectionMode ? 'true' : 'false'}
          aria-hidden={!selectionMode || undefined}
          inert={!selectionMode || undefined}
        >
          <div className="classic-fold-clip">
            <div className="classic-thread-bulkbar px-4 md:px-6 py-2 flex items-center gap-1.5 flex-wrap bg-white dark:bg-[#1F1F23] border-b border-black/[0.06] dark:border-white/[0.08]">
          <button
            type="button"
            onClick={exitSelectionMode}
            title={tr('退出多选 (Esc)', 'Exit selection (Esc)')}
            aria-label={tr('退出多选', 'Exit selection')}
            className="p-1 rounded-lg text-[#6A6862] dark:text-[#989690] hover:bg-black/[0.06] dark:hover:bg-white/[0.10] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
          <span className="text-[12px] font-semibold text-[#1C1B19] dark:text-[#F2F1ED] tabular-nums">
            {tr(`已选 ${selectedIds.size} 封`, `${selectedIds.size} selected`)}
          </span>
          <button
            type="button"
            onClick={handleToggleSelectAllLoaded}
            className="ml-1 px-2 py-1 rounded-lg text-[11.5px] font-medium text-tg-accent-ink dark:text-tg-accent-soft bg-tg-accent/10 hover:bg-tg-accent/18 dark:bg-tg-accent/20 dark:hover:bg-tg-accent/28 transition-colors cursor-pointer"
          >
            {allLoadedSelected ? tr('取消全选', 'Clear') : tr('全选', 'Select all')}
          </button>
          <div className="flex-1" />
          <div className="flex items-center gap-1 flex-wrap">
            {(
              [
                {
                  action: 'mark_read' as const,
                  label: tr('已读', 'Read'),
                  icon: CheckCheck,
                  ids: selectionSummary.unreadSelectedIds,
                  disabled:
                    batchBusy ||
                    selectionSummary.selectedCount === 0 ||
                    selectionSummary.unreadSelectedIds.length === 0,
                },
                {
                  action: 'mark_unread' as const,
                  label: tr('未读', 'Unread'),
                  icon: Mail,
                  ids: selectionSummary.readSelectedIds,
                  disabled:
                    batchBusy ||
                    selectionSummary.selectedCount === 0 ||
                    selectionSummary.readSelectedIds.length === 0,
                },
                {
                  action: selectionSummary.primaryStarAction,
                  label:
                    selectionSummary.primaryStarAction === 'star'
                      ? tr('星标', 'Star')
                      : tr('取消星标', 'Unstar'),
                  icon: Star,
                  ids: selectionSummary.selectedIds,
                  disabled: batchBusy || selectionSummary.selectedCount === 0,
                },
                {
                  action: 'delete' as const,
                  label: tr('删除', 'Delete'),
                  icon: Trash2,
                  ids: selectionSummary.selectedIds,
                  disabled: batchBusy || selectionSummary.selectedCount === 0,
                },
              ]
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.action}
                  type="button"
                  disabled={item.disabled}
                  onClick={() => void runThreadBatchAction(item.action, item.ids)}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none ${
                    item.action === 'delete'
                      ? 'text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 dark:hover:bg-rose-500/15'
                      : 'text-[#484641] dark:text-[#D4D2CC] hover:bg-black/[0.06] dark:hover:bg-white/[0.09]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
            </div>
          </div>
        </div>
      )}

      {/* 主体聚合消息流 */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const sc = e.currentTarget;
          const dist = Math.max(0, sc.scrollHeight - sc.scrollTop - sc.clientHeight);
          stickToBottomRef.current = dist < 140;
        }}
        data-classic-thread-stream="1"
        className="flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-4 space-y-3 bg-[#FAF9F6] dark:bg-[#19191D]"
      >
        {loading && orderedMessages.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-[#8A8780] dark:text-[#7E7C76] gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{tr('正在聚合此联系人的往来邮件...', 'Loading conversation history...')}</span>
          </div>
        ) : !isScopeTransitioning && !loading && orderedMessages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-xs text-[#8A8780] dark:text-[#7E7C76] gap-2.5 px-6 text-center">
            <MessageSquare className="w-8 h-8 opacity-30" />
            <span>
              {activeScopedAccount
                ? tr(
                    `在 ${activeScopedAccount.display_name || activeScopedAccount.email} 中暂无与 ${headerName} 的往来邮件`,
                    `No messages with ${headerName} in ${activeScopedAccount.display_name || activeScopedAccount.email}`
                  )
                : tr('暂无往来邮件', 'No messages in this conversation')}
            </span>
            {activeScopedAccount && onClearAccountScope && (
              <button
                type="button"
                onClick={onClearAccountScope}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-tg-accent/12 text-tg-accent-ink hover:bg-tg-accent/20 dark:bg-tg-elevated dark:text-tg-accent-soft dark:hover:bg-tg-hover transition-colors cursor-pointer"
              >
                {tr('查看全部邮箱中的往来邮件', 'View conversation across all mailboxes')}
              </button>
            )}
          </div>
        ) : (
          <div
            ref={threadContentRef}
            className={`max-w-3xl mx-auto space-y-3 pb-8 transition-opacity duration-150 ${
              isScopeTransitioning ? 'opacity-70' : 'opacity-100'
            }`}
          >
            {hasMoreOlder && (
              <div className="flex justify-center pb-1">
                <button
                  type="button"
                  disabled={loadingOlder}
                  onClick={() =>
                    void loadThreadPage({ reset: false, offset: messagesDesc.length })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium bg-white dark:bg-[#25252A] hover:bg-[#F3F2ED] dark:hover:bg-[#2E2E35] border border-black/[0.08] dark:border-white/[0.10] text-[#57554F] dark:text-[#C5C3BC] shadow-2xs transition-colors cursor-pointer disabled:opacity-60"
                >
                  {loadingOlder ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <ChevronUp className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {loadingOlder
                      ? tr('正在加载更早邮件...', 'Loading earlier...')
                      : tr(
                          `加载更早邮件（已显示 ${orderedMessages.length} / ${displayTotal}）`,
                          `Load earlier (${orderedMessages.length} / ${displayTotal})`
                        )}
                  </span>
                </button>
              </div>
            )}

            {orderedMessages.map((msg, idx) => {
              const prevMsg = idx > 0 ? orderedMessages[idx - 1] : null;
              const showDateDivider =
                !prevMsg || getDayKey(prevMsg.received_at) !== getDayKey(msg.received_at);
              const isOutbound = msg.direction === 'outbound';
              const isCurrentSelected = selectedMessageId === msg.id;
              const prioritizeImages =
                idx === priorityCenterIdx ||
                (Math.abs(idx - priorityCenterIdx) <= 2 &&
                  (msg.html_body?.length || 0) <= 28_000);
              const isMailSelected = selectionMode && selectedIds.has(msg.id);
              const isTranslatedOpen = Boolean(translatedOpenIds[msg.id]);
              const isTranslating = Boolean(translatingIds[msg.id]);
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
                variant: threadStyle,
              });
              const replyTarget = resolveBubbleReplyTarget(msg, replyLookupIndex);
              const visibleAttachments = filterVisibleMessageAttachments(
                msg.attachments
              );
              const displaySubject =
                isTranslatedOpen && msg.translated_subject
                  ? msg.translated_subject
                  : msg.subject;
              const bubbleShell = resolveBubbleTextShellState({
                isOutbound,
                isRepeatedSubject: false,
                subject: displaySubject,
                showNativeRich: bodyState.showNativeRich,
                displayedText: bodyState.displayedText,
                isLongText: bodyState.isLongText,
                transErr: translateErrById[msg.id],
                otpCode: msg.otp_code,
                hasSmartActionLink: Boolean(bodyState.smartActionLink),
                hasExternalAttachments: visibleAttachments.length > 0,
              });

              const highlightRingCls = isCurrentSelected
                ? 'ring-1 ring-[#DC6850]/45 dark:ring-[#E37A63]/45'
                : '';

              return (
                <React.Fragment key={msg.id}>
                  {showDateDivider && (
                    <div className="flex justify-center py-1">
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-black/[0.05] dark:bg-white/[0.08] text-[#6A6862] dark:text-[#989690] select-none">
                        {formatTGDatePill(msg.received_at)}
                      </span>
                    </div>
                  )}

                  {threadStyle === 'bubble' ? (
                    <div
                      data-classic-thread-msg={msg.id}
                      className={`group flex flex-col ${
                        isOutbound ? 'items-end' : 'items-start'
                      }`}
                    >
                      <div
                        className={`flex items-end gap-2 max-w-[92%] md:max-w-[82%] ${
                          isOutbound ? 'flex-row-reverse' : 'flex-row'
                        }`}
                      >
                        {!isOutbound && (
                          <SenderAvatar
                            address={msg.from_address || senderKey}
                            name={isFeedbackBot ? 'MailLite' : msg.from_name || headerName}
                            sizeClass="w-7 h-7 mb-0.5 shrink-0"
                            roundedClass="rounded-full"
                          />
                        )}

                        <div
                          className={`min-w-0 flex flex-col ${
                            isOutbound ? 'items-end' : 'items-start'
                          } gap-1.5`}
                        >
                          {bubbleShell.showTextBubble && (
                            <div
                              onClick={() => {
                                if (selectionMode) {
                                  toggleThreadSelection(msg.id);
                                  return;
                                }
                                onSelectMessageFromThread(msg, false);
                              }}
                              onContextMenu={(e) =>
                                handleBubbleContextMenu(
                                  e,
                                  msg,
                                  bodyState.effectiveBodyMode,
                                  bodyState.rawBody,
                                  replyTarget?.id
                                )
                              }
                              className={`relative rounded-[16px] px-3.5 py-2.5 border transition-shadow cursor-pointer max-w-full ${
                                isOutbound
                                  ? 'bg-[#E3F0FF] dark:bg-[#1E3A5F] border-[#C5DDFB] dark:border-[#2E5280] text-[#142234] dark:text-[#F2F6FC] rounded-br-[6px]'
                                  : 'bg-white dark:bg-[#242429] border-black/[0.075] dark:border-white/[0.09] text-[#1C1B19] dark:text-[#F2F1ED] rounded-bl-[6px] shadow-[0_1px_2px_rgba(24,24,27,0.03)]'
                              } ${
                                selectionMode
                                  ? isMailSelected
                                    ? 'ring-2 ring-[#B45836]/60 dark:ring-[#E08C6E]/65'
                                    : ''
                                  : highlightRingCls
                              }`}
                            >
                              {replyTarget && (
                                <TelegramBubbleReplyQuote
                                  target={replyTarget}
                                  variant={isOutbound ? 'bubble-out' : 'bubble-in'}
                                  showAccountTag={accounts.length > 1}
                                  accounts={accounts}
                                  onJumpToMessage={(tid) =>
                                    void handleJumpToReplyTarget(tid)
                                  }
                                />
                              )}

                              {/* 主题与收发元信息头 */}
                              <div className="flex items-start justify-between gap-2 mb-1">
                                <div className="min-w-0 flex items-center flex-wrap gap-1.5">
                                  {selectionMode &&
                                    renderThreadSelectCheckbox(msg.id, isMailSelected)}
                                  {!msg.is_read && !isOutbound && (
                                    <span
                                      title={tr('未读邮件', 'Unread')}
                                      className="w-1.5 h-1.5 rounded-full bg-[#DC6850] shrink-0"
                                    />
                                  )}
                                  {displaySubject && (
                                    <span
                                      data-privacy="content"
                                      className="text-[12.5px] font-semibold leading-snug break-words"
                                    >
                                      {displaySubject}
                                    </span>
                                  )}
                                </div>
                                <ToggleableTimestamp
                                  iso={msg.received_at}
                                  className="text-[10.5px] opacity-60 hover:opacity-100 shrink-0 mt-0.5"
                                />
                              </div>

                              <TelegramMessageBody
                                variant="bubble"
                                isOutbound={isOutbound}
                                msg={msg}
                                bodyState={bodyState}
                                expanded={expanded}
                                prioritizeImages={prioritizeImages}
                                hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                                loadingFullContent={Boolean(loadingFullIds[msg.id])}
                                resolvedTheme={resolvedTheme}
                                allowRemoteImages={IS_LITE_EDITION ? false : allowRemoteImages}
                                accountProxyMode={
                                  IS_LITE_EDITION
                                    ? undefined
                                    : msg.account_proxy_mode ||
                                      accounts.find((a) => a.id === msg.account_id)?.proxy_mode
                                }
                                bubbleMaxHeight={bubbleMaxHeight}
                                collapseLongBubbles={collapseLongBubbles}
                                transErr={translateErrById[msg.id]}
                                copiedId={copiedId}
                                hideAttachments={true}
                                onToggleExpand={() => void handleToggleExpand(msg)}
                                onContentResize={NOOP}
                                onCopyTextWithKey={(val, k) =>
                                  void handleCopyTextWithKey(val, k)
                                }
                                onChangeModeOverride={(mode) =>
                                  setRichModeOverrideIds((prev) => ({
                                    ...prev,
                                    [msg.id]: mode,
                                  }))
                                }
                                onOpenHTMLModal={() => setHtmlModalMsg(msg)}
                                onPreviewAttachment={(att) =>
                                  setPreviewTarget({
                                    messageId: msg.id,
                                    attachment: att,
                                    attachments: visibleAttachments,
                                  })
                                }
                              />

                              {/* 气泡底栏：账号徽标 + 克制操作条 */}
                              <div
                                onClick={(e) => e.stopPropagation()}
                                className="mt-2 pt-1.5 border-t border-black/[0.055] dark:border-white/[0.07] flex items-center justify-between gap-2 text-[11px]"
                              >
                                <div className="min-w-0 flex items-center gap-1.5">
                                  <TelegramMessageAccountBadge
                                    msg={msg}
                                    accounts={accounts}
                                    copied={copiedId === `acc-${msg.id}`}
                                    onCopy={() =>
                                      void handleCopyTextWithKey(
                                        msg.account_email,
                                        `acc-${msg.id}`
                                      )
                                    }
                                    showAccountChip={accounts.length > 1}
                                  />
                                  {msg.is_starred && (
                                    <Star className="w-3 h-3 fill-amber-400 text-amber-400 shrink-0" />
                                  )}
                                </div>

                                <div className="flex items-center gap-0.5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0">
                                  {!IS_LITE_EDITION && onOpenComposeWithDraft && (
                                    <button
                                      type="button"
                                      onClick={() => void handleReplyMsg(msg)}
                                      title={tr('回复此邮件', 'Reply')}
                                      className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] cursor-pointer"
                                    >
                                      <Reply className="w-3 h-3" />
                                    </button>
                                  )}
                                  {!IS_LITE_EDITION && (
                                    <button
                                      type="button"
                                      disabled={isTranslating}
                                      onClick={() => void handleToggleTranslate(msg)}
                                      title={
                                        isTranslatedOpen
                                          ? tr('切回原文', 'Show original')
                                          : tr('翻译此邮件', 'Translate')
                                      }
                                      className={`p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] cursor-pointer ${
                                        isTranslatedOpen
                                          ? 'text-tg-accent-ink dark:text-tg-accent-soft'
                                          : ''
                                      }`}
                                    >
                                      {isTranslating ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                      ) : (
                                        <Languages className="w-3 h-3" />
                                      )}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      triggerMicroFeedback(e.currentTarget, 'star');
                                      void handleToggleStarMsg(msg);
                                    }}
                                    title={
                                      msg.is_starred
                                        ? tr('取消星标', 'Unstar')
                                        : tr('加星标', 'Star')
                                    }
                                    className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] cursor-pointer"
                                  >
                                    <Star
                                      className={`w-3 h-3 ${
                                        msg.is_starred
                                          ? 'fill-amber-400 text-amber-400'
                                          : ''
                                      }`}
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onSelectMessageFromThread(msg, true)}
                                    title={tr('切换单封精装信纸细读', 'Open in single-email view')}
                                    className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] cursor-pointer"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteMsg(msg)}
                                    title={tr('删除', 'Delete')}
                                    className="p-1 rounded hover:bg-rose-500/12 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      setBubbleCtxMenu({
                                        anchorX: rect.right,
                                        anchorY: rect.bottom + 4,
                                        msg,
                                        isOutbound,
                                        replyTargetId: replyTarget?.id,
                                        effectiveBodyMode: bodyState.effectiveBodyMode,
                                        rawBody: bodyState.rawBody,
                                        selectedText: '',
                                        linkHref: '',
                                      });
                                    }}
                                    title={tr('更多操作', 'More actions')}
                                    aria-label={tr('更多操作', 'More actions')}
                                    className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] cursor-pointer"
                                  >
                                    <MoreHorizontal className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}

                          {!bubbleShell.showTextBubble && selectionMode && (
                            <div className="flex items-center">
                              {renderThreadSelectCheckbox(msg.id, isMailSelected)}
                            </div>
                          )}

                          {visibleAttachments.length > 0 && (
                            <MessageAttachmentTray
                              messageId={msg.id}
                              attachments={visibleAttachments}
                              variant="bubble-tray"
                              align={isOutbound ? 'end' : 'start'}
                              standaloneFocusClass={
                                !bubbleShell.showTextBubble
                                  ? highlightRingCls
                                  : ''
                              }
                              onContextMenu={(e) =>
                                handleBubbleContextMenu(
                                  e,
                                  msg,
                                  bodyState.effectiveBodyMode,
                                  bodyState.rawBody,
                                  replyTarget?.id
                                )
                              }
                              onPreviewAttachment={(att) =>
                                setPreviewTarget({
                                  messageId: msg.id,
                                  attachment: att,
                                  attachments: visibleAttachments,
                                })
                              }
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* 信纸卡片流模式：全宽精装信纸堆叠，保留收/发标识 */
                    <article
                      data-classic-thread-msg={msg.id}
                      onClick={() => {
                        if (selectionMode) {
                          toggleThreadSelection(msg.id);
                          return;
                        }
                        onSelectMessageFromThread(msg, false);
                      }}
                      onContextMenu={(e) =>
                        handleBubbleContextMenu(
                          e,
                          msg,
                          bodyState.effectiveBodyMode,
                          bodyState.rawBody,
                          replyTarget?.id
                        )
                      }
                      className={`group relative rounded-[14px] bg-white dark:bg-[#232328] border transition-all cursor-pointer overflow-hidden ${
                        selectionMode
                          ? isMailSelected
                            ? 'border-[#B45836]/65 dark:border-[#E08C6E]/70 ring-2 ring-[#B45836]/25 dark:ring-[#E08C6E]/25 shadow-sm'
                            : 'border-black/[0.075] dark:border-white/[0.085] shadow-[0_1px_2px_rgba(24,24,27,0.03)]'
                          : isCurrentSelected
                          ? 'border-[#DC6850]/55 dark:border-[#E37A63]/55 shadow-sm'
                          : 'border-black/[0.075] dark:border-white/[0.085] shadow-[0_1px_2px_rgba(24,24,27,0.03)]'
                      } ${selectionMode ? '' : highlightRingCls}`}
                    >
                      {selectionMode &&
                        renderThreadSelectCheckbox(
                          msg.id,
                          isMailSelected,
                          'absolute left-3 top-[13px] z-10'
                        )}
                      <div className={`${selectionMode ? 'pl-9 pr-4' : 'px-4'} py-3 border-b border-black/[0.05] dark:border-white/[0.06] flex items-center justify-between gap-2 bg-[#FCFBF9] dark:bg-white/[0.02]`}>
                        <div className="min-w-0 flex items-center gap-2">
                          <span
                            className={`px-1.5 py-[1px] rounded text-[10px] font-semibold shrink-0 ${
                              isOutbound
                                ? 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft'
                                : 'bg-black/[0.06] text-[#484641] dark:bg-white/[0.10] dark:text-[#D4D2CC]'
                            }`}
                          >
                            {isOutbound ? tr('我发出', 'Sent') : tr('来信', 'Received')}
                          </span>
                          {!msg.is_read && !isOutbound && (
                            <span className="w-1.5 h-1.5 rounded-full bg-[#DC6850] shrink-0" />
                          )}
                          <h3
                            data-privacy="content"
                            className="text-[13px] font-semibold text-[#18181B] dark:text-[#F4F3EF] truncate"
                          >
                            {displaySubject || tr('（无主题）', '(No subject)')}
                          </h3>
                        </div>

                        <div
                          onClick={(e) => e.stopPropagation()}
                          className={`${selectionMode ? 'hidden' : 'flex'} items-center gap-1 shrink-0`}
                        >
                          <ToggleableTimestamp
                            iso={msg.received_at}
                            className="text-[11px] text-[#8A8780] dark:text-[#7E7C76] mr-1"
                          />
                          {!IS_LITE_EDITION && onOpenComposeWithDraft && (
                            <button
                              type="button"
                              onClick={() => void handleReplyMsg(msg)}
                              title={tr('回复此邮件', 'Reply')}
                              className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] text-[#6A6862] dark:text-[#989690] cursor-pointer"
                            >
                              <Reply className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {!IS_LITE_EDITION && (
                            <button
                              type="button"
                              disabled={isTranslating}
                              onClick={() => void handleToggleTranslate(msg)}
                              title={
                                isTranslatedOpen
                                  ? tr('切回原文', 'Show original')
                                  : tr('翻译此邮件', 'Translate')
                              }
                              className={`p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] cursor-pointer ${
                                isTranslatedOpen
                                  ? 'text-tg-accent-ink dark:text-tg-accent-soft'
                                  : 'text-[#6A6862] dark:text-[#989690]'
                              }`}
                            >
                              {isTranslating ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Languages className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleToggleReadMsg(msg)}
                            title={
                              msg.is_read
                                ? tr('标为未读', 'Mark unread')
                                : tr('标为已读', 'Mark read')
                            }
                            className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] text-[#6A6862] dark:text-[#989690] cursor-pointer"
                          >
                            {msg.is_read ? (
                              <Mail className="w-3.5 h-3.5" />
                            ) : (
                              <MailOpen className="w-3.5 h-3.5 text-tg-accent" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              triggerMicroFeedback(e.currentTarget, 'star');
                              void handleToggleStarMsg(msg);
                            }}
                            title={
                              msg.is_starred
                                ? tr('取消星标', 'Unstar')
                                : tr('加星标', 'Star')
                            }
                            className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] text-[#6A6862] dark:text-[#989690] cursor-pointer"
                          >
                            <Star
                              className={`w-3.5 h-3.5 ${
                                msg.is_starred ? 'fill-amber-400 text-amber-400' : ''
                              }`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectMessageFromThread(msg, true)}
                            title={tr('切换单封精装信纸细读', 'Open in single-email view')}
                            className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] text-[#6A6862] dark:text-[#989690] cursor-pointer"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteMsg(msg)}
                            title={tr('删除', 'Delete')}
                            className="p-1 rounded hover:bg-rose-500/12 text-[#6A6862] hover:text-rose-600 dark:text-[#989690] dark:hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setBubbleCtxMenu({
                                anchorX: rect.right,
                                anchorY: rect.bottom + 4,
                                msg,
                                isOutbound,
                                replyTargetId: replyTarget?.id,
                                effectiveBodyMode: bodyState.effectiveBodyMode,
                                rawBody: bodyState.rawBody,
                                selectedText: '',
                                linkHref: '',
                              });
                            }}
                            title={tr('更多操作', 'More actions')}
                            aria-label={tr('更多操作', 'More actions')}
                            className="p-1 rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.10] text-[#6A6862] dark:text-[#989690] cursor-pointer"
                          >
                            <MoreHorizontal className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="px-4 py-3">
                        {replyTarget && (
                          <TelegramBubbleReplyQuote
                            target={replyTarget}
                            variant="card"
                            showAccountTag={accounts.length > 1}
                            accounts={accounts}
                            onJumpToMessage={(tid) =>
                              void handleJumpToReplyTarget(tid)
                            }
                          />
                        )}
                        <TelegramMessageBody
                          variant="card"
                          isOutbound={isOutbound}
                          msg={msg}
                          bodyState={bodyState}
                          expanded={expanded}
                          prioritizeImages={prioritizeImages}
                          hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                          loadingFullContent={Boolean(loadingFullIds[msg.id])}
                          resolvedTheme={resolvedTheme}
                          allowRemoteImages={IS_LITE_EDITION ? false : allowRemoteImages}
                          accountProxyMode={
                            IS_LITE_EDITION
                              ? undefined
                              : msg.account_proxy_mode ||
                                accounts.find((a) => a.id === msg.account_id)?.proxy_mode
                          }
                          bubbleMaxHeight={bubbleMaxHeight}
                          collapseLongBubbles={collapseLongBubbles}
                          transErr={translateErrById[msg.id]}
                          copiedId={copiedId}
                          hideAttachments={false}
                          onToggleExpand={() => void handleToggleExpand(msg)}
                          onContentResize={NOOP}
                          onCopyTextWithKey={(val, k) =>
                            void handleCopyTextWithKey(val, k)
                          }
                          onChangeModeOverride={(mode) =>
                            setRichModeOverrideIds((prev) => ({
                              ...prev,
                              [msg.id]: mode,
                            }))
                          }
                          onOpenHTMLModal={() => setHtmlModalMsg(msg)}
                          onPreviewAttachment={(att) =>
                            setPreviewTarget({
                              messageId: msg.id,
                              attachment: att,
                              attachments: visibleAttachments,
                            })
                          }
                        />
                      </div>
                    </article>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>

      {/* 右键单条邮件菜单 */}
      {bubbleCtxMenu && (
        <TelegramMessageContextMenu
          menu={bubbleCtxMenu}
          isTranslatedOpen={Boolean(translatedOpenIds[bubbleCtxMenu.msg.id])}
          isTranslating={Boolean(translatingIds[bubbleCtxMenu.msg.id])}
          onClose={() => setBubbleCtxMenu(null)}
          onJumpToReplyTarget={(tid) => void handleJumpToReplyTarget(tid)}
          onQuoteReply={(m) => void handleReplyMsg(m)}
          onForward={
            !IS_LITE_EDITION && onOpenComposeWithDraft
              ? (m) => void handleForwardMsg(m)
              : undefined
          }
          onCopyText={(txt, label) =>
            void handleCopyTextWithKey(txt, `ctx-${bubbleCtxMenu.msg.id}`, label)
          }
          onToggleTranslate={(m) => void handleToggleTranslate(m)}
          onOpenHTMLModal={(m) => setHtmlModalMsg(m)}
          onToggleStar={(m) => void handleToggleStarMsg(m)}
          onToggleRead={(m) => void handleToggleReadMsg(m)}
          onSelectForBatch={onBatchAction ? handleSelectForBatch : undefined}
          onUnsubscribe={
            !IS_LITE_EDITION ? (m) => void handleUnsubscribeMsg(m) : undefined
          }
          onChangeBodyMode={(m, mode) =>
            setRichModeOverrideIds((prev) => ({ ...prev, [m.id]: mode }))
          }
          onDelete={(m) => void handleDeleteMsg(m)}
        />
      )}

      {/* 原信独立大窗 */}
      <TelegramHTMLModal
        message={htmlModalMsg}
        accounts={accounts}
        resolvedTheme={resolvedTheme}
        onClose={() => setHtmlModalMsg(null)}
        onTranslationCached={(msgId, subject, body, hasHTML, translatedHTML) => {
          classicThreadCache.patchMessage(msgId, (item) => ({
            ...item,
            translated_subject: subject,
            translated_body: body,
            translated_html: translatedHTML || '',
            has_translated_html: hasHTML,
          }));
          setMessagesDesc((prev) =>
            prev.map((m) =>
              m.id === msgId
                ? {
                    ...m,
                    translated_subject: subject,
                    translated_body: body,
                    translated_html: translatedHTML || '',
                    has_translated_html: hasHTML,
                  }
                : m
            )
          );
          onTranslationUpdated?.(msgId, {
            translated_subject: subject,
            translated_body: body,
            translated_html: translatedHTML,
            has_translated_html: hasHTML,
          });
        }}
      />

      {/* 附件图片 / 视频 / PDF 灯箱 */}
      <AttachmentPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
    </main>
  );
});
