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
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type Attachment,
  type ChatBubbleMessage,
  type MessageDetail as MessageDetailType,
  type MessageSummary,
  type SenderThread,
  type TGPrefAction,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import { useMailDisplayPrefs, type DefaultMailBodyMode } from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import type { ClassicLayoutStyle } from '../utils/classicLayoutPrefs';
import {
  mergeClassicThreadMessagesDesc,
  type ClassicContactDrillTarget,
  type ClassicDetailViewMode,
  type ClassicThreadStyle,
} from '../utils/classicContactView';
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
  formatTGBubbleTime,
  formatTGDatePill,
  getDayKey,
} from '../tg/tgUtils';
import type { ActiveChatTarget } from '../tg/TelegramChatList';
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
import { TelegramReplyDock } from '../tg/stream/TelegramReplyDock';
import {
  AttachmentPreviewModal,
  type PreviewAttachmentTarget,
} from './AttachmentPreviewModal';
import { MessageAttachmentTray } from './MessageAttachmentTray';
import { SenderAvatar } from './SenderAvatar';
import { EmptyStageMood } from './EmptyStageMood';

const THREAD_PAGE_SIZE = 40;
const MAX_AUTO_FOCUS_PAGES = 4;

export interface ClassicContactThreadViewProps {
  contact: ClassicContactDrillTarget | null;
  senderThread?: SenderThread | null;
  accounts: Account[];
  selectedAccountId: number;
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
  onChangeDetailViewMode: (mode: ClassicDetailViewMode) => void;
  onChangeThreadStyle: (style: ClassicThreadStyle) => void;
  onBackMobile: () => void;
  onOpenPalette?: () => void;
  onSelectMessageFromThread: (msg: MessageSummary, switchToSingle?: boolean) => void;
  onViewContactMessages?: (contact: ClassicContactDrillTarget) => void;
  onToggleRead: (msg: MessageSummary | MessageDetailType) => Promise<void> | void;
  onToggleStar: (msg: MessageSummary | MessageDetailType) => Promise<void> | void;
  onDelete: (msg: MessageSummary | MessageDetailType) => Promise<void> | void;
  onMarkSenderRead?: (senderKey: string) => Promise<void> | void;
  onPrefAction?: (senderKey: string, action: TGPrefAction) => Promise<void> | void;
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
  }) => void;
  onSentMessage: (sent: MessageSummary) => void;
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
  onChangeDetailViewMode,
  onChangeThreadStyle,
  onBackMobile,
  onOpenPalette,
  onSelectMessageFromThread,
  onViewContactMessages,
  onToggleRead,
  onToggleStar,
  onDelete,
  onMarkSenderRead,
  onPrefAction,
  onOpenComposeWithDraft,
  onSentMessage,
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
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const [quotedMsg, setQuotedMsg] = useState<ChatBubbleMessage | null>(null);
  const [quotedSelectionNonce, setQuotedSelectionNonce] = useState(0);
  const [htmlModalMsg, setHtmlModalMsg] = useState<ChatBubbleMessage | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewAttachmentTarget | null>(null);
  const [bubbleCtxMenu, setBubbleCtxMenu] = useState<BubbleContextMenuState | null>(null);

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
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const reqSeqRef = useRef(0);
  const loadingOlderRef = useRef(false);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoFocusPageTriesRef = useRef(0);
  const lastHandledFocusRef = useRef<string>('');
  const pendingPrependScrollRef = useRef<{
    prevScrollHeight: number;
    prevScrollTop: number;
  } | null>(null);

  const senderKey = contact?.senderKey?.trim().toLowerCase() || '';
  const scopeKey = `${senderKey}|${selectedAccountId}`;

  const orderedMessages = useMemo(() => [...messagesDesc].reverse(), [messagesDesc]);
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

  const activeChatTarget = useMemo<ActiveChatTarget | null>(() => {
    if (!contact || !senderKey) return null;
    return {
      kind: 'sender',
      senderKey,
      senderName: headerName,
      senderAddress: contact.senderAddress || senderKey,
    };
  }, [contact, senderKey, headerName]);

  const latestOTPMessage = useMemo(() => {
    for (let i = orderedMessages.length - 1; i >= 0; i--) {
      if (orderedMessages[i].otp_code) return orderedMessages[i];
    }
    return null;
  }, [orderedMessages]);

  const latestVerifyMessage = useMemo(() => {
    for (let i = orderedMessages.length - 1; i >= 0; i--) {
      if (orderedMessages[i].verify_url) return orderedMessages[i];
    }
    return null;
  }, [orderedMessages]);

  const unreadInLoaded = useMemo(
    () => orderedMessages.filter((m) => !m.is_read).length,
    [orderedMessages]
  );

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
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
        if (!opts.silent) setLoading(true);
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
          limit: THREAD_PAGE_SIZE,
          offset: opts.offset,
        });
        if (seq !== reqSeqRef.current) return;
        setTotal(res.total);
        setMessagesDesc((prev) => {
          const next = mergeClassicThreadMessagesDesc(prev, res.items, opts.reset);
          setHasMoreOlder(next.length < res.total && res.items.length > 0);
          return next;
        });
      } catch {
        if (seq === reqSeqRef.current && !opts.reset) {
          pendingPrependScrollRef.current = null;
        }
      } finally {
        if (seq === reqSeqRef.current) {
          if (opts.reset) {
            setLoading(false);
          } else {
            loadingOlderRef.current = false;
            setLoadingOlder(false);
          }
        }
      }
    },
    [senderKey, selectedAccountId]
  );

  // 切换联系人或账号范围时重置局部 UI 状态并加载聚合往来流
  useEffect(() => {
    setQuotedMsg(null);
    setBubbleCtxMenu(null);
    setMoreMenuOpen(false);
    setExpandedIds({});
    setRichModeOverrideIds({});
    setFullTextById({});
    setFullHTMLById({});
    setFullTransHTMLById({});
    setTranslatedOpenIds({});
    setTranslateErrById({});
    autoFocusPageTriesRef.current = 0;
    lastHandledFocusRef.current = '';
    if (!senderKey) {
      setMessagesDesc([]);
      setTotal(0);
      setHasMoreOlder(false);
      return;
    }
    setMessagesDesc([]);
    setTotal(0);
    setHasMoreOlder(false);
    void loadThreadPage({ reset: true, offset: 0, silent: false });
  }, [scopeKey, senderKey, loadThreadPage]);

  // 外部事件（SSE 新邮件、撤删恢复、写信弹窗发送等）触发静默刷新
  const refreshMountedRef = useRef(false);
  useEffect(() => {
    if (!refreshMountedRef.current) {
      refreshMountedRef.current = true;
      return;
    }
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

  const scrollToAndHighlightMessage = useCallback(
    (msgId: number, behavior: ScrollBehavior = 'smooth') => {
      const container = scrollRef.current;
      if (!container) return false;
      const el = container.querySelector<HTMLElement>(
        `[data-classic-thread-msg="${msgId}"]`
      );
      if (!el) return false;
      el.scrollIntoView({ block: 'center', behavior });
      setHighlightedId(msgId);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => {
        highlightTimerRef.current = null;
        setHighlightedId((prev) => (prev === msgId ? null : prev));
      }, 2200);
      return true;
    },
    []
  );

  // 中栏目录切换同一联系人的不同邮件时，平滑定位并高亮对应气泡/卡片；不在首屏页时自动翻页补载
  useEffect(() => {
    if (!senderKey || orderedMessages.length === 0) return;
    const focusKey = `${scopeKey}:${selectedMessageId ?? 0}:${focusNonce}`;
    if (lastHandledFocusRef.current === focusKey) return;

    if (selectedMessageId && selectedMessageId > 0) {
      const exists = orderedMessages.some((m) => m.id === selectedMessageId);
      if (exists) {
        const isFirstFocusForScope = !lastHandledFocusRef.current.startsWith(
          `${scopeKey}:`
        );
        lastHandledFocusRef.current = focusKey;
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
    const raf = requestAnimationFrame(() => {
      const sc = scrollRef.current;
      if (sc) sc.scrollTop = sc.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [
    senderKey,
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
    async (val: string, key: string | number, toastLabel?: string) => {
      if (!val) return;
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
      setMessagesDesc((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, is_read: nextRead } : m))
      );
      await onToggleRead(msg);
    },
    [onToggleRead]
  );

  const handleDeleteMsg = useCallback(
    async (msg: ChatBubbleMessage) => {
      setMessagesDesc((prev) => prev.filter((m) => m.id !== msg.id));
      setTotal((prev) => Math.max(0, prev - 1));
      await onDelete(msg);
    },
    [onDelete]
  );

  const handleForwardMsg = useCallback(
    async (msg: ChatBubbleMessage) => {
      if (!onOpenComposeWithDraft) return;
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
      const preset = buildComposePresetFromDetail(effectiveDetail, 'forward', isEn);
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

  const handleQuoteReply = useCallback((msg: ChatBubbleMessage) => {
    setQuotedMsg(msg);
    setQuotedSelectionNonce((n) => n + 1);
    requestAnimationFrame(() => {
      replyInputRef.current?.focus();
    });
  }, []);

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
    setMessagesDesc((prev) => prev.map((m) => ({ ...m, is_read: true })));
    await onMarkSenderRead(senderKey);
  }, [senderKey, onMarkSenderRead]);

  const handleDockSentMessage = useCallback(
    (sent: MessageSummary) => {
      onSentMessage(sent);
      void loadThreadPage({ reset: true, offset: 0, silent: true }).then(() => {
        requestAnimationFrame(() => {
          const sc = scrollRef.current;
          if (sc) sc.scrollTop = sc.scrollHeight;
        });
      });
    },
    [onSentMessage, loadThreadPage]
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
      const anchorEl = (ev.target as HTMLElement | null)?.closest('a');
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
      <main className={`${islandShellCls} flex flex-col items-center text-slate-400 dark:text-tg-faint select-none h-full px-6 text-center relative`}>
        <div className="hidden md:block absolute inset-x-0 top-0 h-14 desktop-drag-region" />
        <EmptyStageMood
          variant="classic"
          unreadCount={unreadCount}
          accountCount={accountCount}
          onOpenPalette={onOpenPalette}
        />
      </main>
    );
  }

  const iconBtnCls =
    'p-1.5 rounded-lg text-[#66645E] dark:text-[#989690] hover:text-[#18181B] dark:hover:text-[#F4F3EF] hover:bg-black/[0.05] dark:hover:bg-white/[0.075] transition-colors shrink-0 cursor-pointer';
  const displayTotal = Math.max(total, orderedMessages.length);

  return (
    <main className={`${islandShellCls} flex flex-col min-w-0 h-full safe-area-top safe-area-bottom`}>
      {/* 顶栏：与单封视图严丝合缝齐平，左侧承接「单封 ⇄ 聚合」分段切换与联系人摘要，右侧收纳样式微切与更多选项 */}
      <div
        className={`classic-detail-topbar classic-detail-surface relative z-30 ${
          isTriIslands
            ? 'h-14 bg-white dark:bg-tg-canvas border-b border-[#eef1f6] dark:border-white/[0.08]'
            : 'h-12.5 bg-white dark:bg-[#1F1F23] border-b border-black/[0.055] dark:border-white/[0.065]'
        } px-3.5 md:px-5 flex items-center justify-between gap-2 shrink-0 desktop-drag-region`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1 desktop-no-drag">
          <button
            type="button"
            onClick={onBackMobile}
            className="md:hidden inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-[#484641] dark:text-[#D4D2CC] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{tr('返回', 'Back')}</span>
          </button>

          {/* 单封 ⇄ 聚合 分段切换胶囊 */}
          <div
            role="tablist"
            aria-label={tr('切换阅读模式', 'Switch reading mode')}
            className="inline-flex items-center p-0.5 rounded-[9px] bg-[#F2F1EC] dark:bg-white/[0.075] border border-black/[0.06] dark:border-white/[0.08] shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={detailViewMode === 'single'}
              data-classic-detail-mode="single"
              onClick={() => onChangeDetailViewMode('single')}
              className={`px-2 py-1 rounded-[7px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                detailViewMode === 'single'
                  ? 'bg-white dark:bg-[#2C2C32] text-[#18181B] dark:text-[#F4F3EF] shadow-2xs'
                  : 'text-[#6A6862] dark:text-[#989690] hover:text-[#18181B] dark:hover:text-white'
              }`}
            >
              {tr('单封', 'Single')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={detailViewMode === 'thread'}
              data-classic-detail-mode="thread"
              onClick={() => onChangeDetailViewMode('thread')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                detailViewMode === 'thread'
                  ? 'bg-white dark:bg-[#2C2C32] text-[#18181B] dark:text-[#F4F3EF] shadow-2xs'
                  : 'text-[#6A6862] dark:text-[#989690] hover:text-[#18181B] dark:hover:text-white'
              }`}
            >
              <span>{tr('聚合', 'Thread')}</span>
              {displayTotal > 0 && (
                <span className="text-[10px] tabular-nums opacity-70">
                  {displayTotal}
                </span>
              )}
            </button>
          </div>

          <div className="hidden sm:block w-px h-4 bg-black/[0.08] dark:bg-white/[0.09] shrink-0" />

          {/* 当前聚合联系人信息（点击在中栏聚焦目录） */}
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
            className={`hidden sm:flex items-center gap-2 min-w-0 px-1.5 py-1 rounded-lg transition-colors text-left ${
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

        <div className="flex items-center gap-1 shrink-0 desktop-no-drag">
          {/* 气泡 ⇄ 卡片 轻量排版切换 */}
          <div
            role="group"
            aria-label={tr('聚合流样式', 'Thread stream style')}
            className="inline-flex items-center p-0.5 rounded-[8px] bg-black/[0.045] dark:bg-white/[0.07]"
          >
            <button
              type="button"
              onClick={() => onChangeThreadStyle('bubble')}
              aria-pressed={threadStyle === 'bubble'}
              title={tr('对话气泡流（类似 TeleMail）', 'Chat bubbles (like TeleMail)')}
              className={`p-1 rounded-[6px] transition-colors cursor-pointer ${
                threadStyle === 'bubble'
                  ? 'bg-white dark:bg-[#2C2C32] text-[#18181B] dark:text-white shadow-2xs'
                  : 'text-[#73716A] dark:text-[#8E8C86] hover:text-[#18181B] dark:hover:text-white'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onChangeThreadStyle('card')}
              aria-pressed={threadStyle === 'card'}
              title={tr('信纸卡片流（按时间堆叠）', 'Email cards timeline')}
              className={`p-1 rounded-[6px] transition-colors cursor-pointer ${
                threadStyle === 'card'
                  ? 'bg-white dark:bg-[#2C2C32] text-[#18181B] dark:text-white shadow-2xs'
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
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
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
                      {tr('气泡高度', 'Bubble Height')}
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

      {/* 主体聚合消息流 */}
      <div
        ref={scrollRef}
        data-classic-thread-stream="1"
        className="flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-4 space-y-3 bg-[#FAF9F6] dark:bg-[#19191D]"
      >
        {loading && orderedMessages.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-[#8A8780] dark:text-[#7E7C76] gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{tr('正在聚合此联系人的往来邮件...', 'Loading conversation history...')}</span>
          </div>
        ) : orderedMessages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-xs text-[#8A8780] dark:text-[#7E7C76] gap-2">
            <MessageSquare className="w-8 h-8 opacity-30" />
            <span>{tr('暂无往来邮件', 'No messages in this conversation')}</span>
          </div>
        ) : (
          <div className="max-w-3xl mx-auto space-y-3 pb-3">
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
              const isFlashHighlighted = highlightedId === msg.id;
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

              const highlightRingCls = isFlashHighlighted
                ? 'ring-2 ring-[#DC6850]/70 dark:ring-[#E37A63]/75'
                : isCurrentSelected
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
                              onClick={() => onSelectMessageFromThread(msg, false)}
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
                              } ${highlightRingCls}`}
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
                                <span className="text-[10.5px] opacity-60 tabular-nums shrink-0 mt-0.5">
                                  {formatTGBubbleTime(msg.received_at)}
                                </span>
                              </div>

                              <TelegramMessageBody
                                variant="bubble"
                                isOutbound={isOutbound}
                                msg={msg}
                                bodyState={bodyState}
                                expanded={expanded}
                                hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                                loadingFullContent={Boolean(loadingFullIds[msg.id])}
                                resolvedTheme={resolvedTheme}
                                allowRemoteImages={allowRemoteImages}
                                bubbleMaxHeight={bubbleMaxHeight}
                                collapseLongBubbles={collapseLongBubbles}
                                transErr={translateErrById[msg.id]}
                                copiedId={copiedId}
                                hideAttachments={true}
                                onToggleExpand={() => void handleToggleExpand(msg)}
                                onContentResize={() => {}}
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
                                  {!IS_LITE_EDITION && (
                                    <button
                                      type="button"
                                      onClick={() => handleQuoteReply(msg)}
                                      title={tr('引用回复此邮件', 'Quote reply')}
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
                                    onClick={() => void handleToggleStarMsg(msg)}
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
                                </div>
                              </div>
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
                      onClick={() => onSelectMessageFromThread(msg, false)}
                      onContextMenu={(e) =>
                        handleBubbleContextMenu(
                          e,
                          msg,
                          bodyState.effectiveBodyMode,
                          bodyState.rawBody,
                          replyTarget?.id
                        )
                      }
                      className={`group rounded-[14px] bg-white dark:bg-[#232328] border transition-all cursor-pointer overflow-hidden ${
                        isCurrentSelected
                          ? 'border-[#DC6850]/55 dark:border-[#E37A63]/55 shadow-sm'
                          : 'border-black/[0.075] dark:border-white/[0.085] shadow-[0_1px_2px_rgba(24,24,27,0.03)]'
                      } ${highlightRingCls}`}
                    >
                      <div className="px-4 py-3 border-b border-black/[0.05] dark:border-white/[0.06] flex items-center justify-between gap-2 bg-[#FCFBF9] dark:bg-white/[0.02]">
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
                          className="flex items-center gap-1 shrink-0"
                        >
                          <span className="text-[11px] text-[#8A8780] dark:text-[#7E7C76] tabular-nums mr-1">
                            {formatTGBubbleTime(msg.received_at)}
                          </span>
                          {!IS_LITE_EDITION && (
                            <button
                              type="button"
                              onClick={() => handleQuoteReply(msg)}
                              title={tr('引用回复', 'Quote reply')}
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
                            onClick={() => void handleToggleStarMsg(msg)}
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
                          hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                          loadingFullContent={Boolean(loadingFullIds[msg.id])}
                          resolvedTheme={resolvedTheme}
                          allowRemoteImages={allowRemoteImages}
                          bubbleMaxHeight={bubbleMaxHeight}
                          collapseLongBubbles={collapseLongBubbles}
                          transErr={translateErrById[msg.id]}
                          copiedId={copiedId}
                          hideAttachments={false}
                          onToggleExpand={() => void handleToggleExpand(msg)}
                          onContentResize={() => {}}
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

      {/* 底部快捷回复栏（复用 TeleMail 成熟发信/引用/贴图/草稿防丢底座，自然浮于聚合画布底部） */}
      {!IS_LITE_EDITION && activeChatTarget && (
        <div className="shrink-0 bg-[#FAF9F6] dark:bg-[#19191D] px-3 pt-1 pb-2.5">
          <div className="max-w-3xl mx-auto">
            <TelegramReplyDock
            activeChat={activeChatTarget}
            chatIdentity={`classic-thread:${senderKey}`}
            headerTitle={headerName}
            isOTPBot={false}
            total={displayTotal}
            unreadInLoaded={unreadInLoaded}
            currentSenderThread={senderThread}
            accounts={accounts}
            orderedMessages={orderedMessages}
            latestOTPMessage={latestOTPMessage}
            latestVerifyMessage={latestVerifyMessage}
            copiedId={copiedId}
            quotedMsg={quotedMsg}
            quotedSelectionNonce={quotedSelectionNonce}
            replyInputRef={replyInputRef}
            onClearQuotedMsg={() => setQuotedMsg(null)}
            onJumpToMessage={(tid) => void handleJumpToReplyTarget(tid)}
            onPreviewQuotedAttachment={(msgId, att) =>
              setPreviewTarget({
                messageId: msgId,
                attachment: att,
                attachments: [att],
              })
            }
            onCopyTextWithKey={(val, key) => void handleCopyTextWithKey(val, key)}
            onPrefAction={(sk, act) => {
              void onPrefAction?.(sk, act);
            }}
            onMarkChatAllRead={() => void handleMarkAllReadInThread()}
            onOpenComposeWithDraft={(
              presetTo,
              defaultAccountId,
              draftBody,
              draftSubject,
              _draftFiles,
              options
            ) => {
              onOpenComposeWithDraft?.({
                mode: options?.replyToMsgId ? 'reply' : 'compose',
                defaultAccountId,
                defaultTo: presetTo,
                initialSubject: draftSubject || options?.fallbackSubject,
                initialBody: draftBody,
                replyToMsgId: options?.replyToMsgId,
              });
            }}
            onSentMessage={handleDockSentMessage}
            />
          </div>
        </div>
      )}

      {/* 右键单条气泡/卡片菜单 */}
      {bubbleCtxMenu && (
        <TelegramMessageContextMenu
          menu={bubbleCtxMenu}
          isTranslatedOpen={Boolean(translatedOpenIds[bubbleCtxMenu.msg.id])}
          isTranslating={Boolean(translatingIds[bubbleCtxMenu.msg.id])}
          onClose={() => setBubbleCtxMenu(null)}
          onJumpToReplyTarget={(tid) => void handleJumpToReplyTarget(tid)}
          onQuoteReply={handleQuoteReply}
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
          onChangeBodyMode={(m, mode) =>
            setRichModeOverrideIds((prev) => ({ ...prev, [m.id]: mode }))
          }
          onDelete={(m) => void handleDeleteMsg(m)}
        />
      )}

      {/* 原信独立大窗 */}
      <TelegramHTMLModal
        message={htmlModalMsg}
        resolvedTheme={resolvedTheme}
        onClose={() => setHtmlModalMsg(null)}
        onTranslationCached={(msgId, subject, body, hasHTML, translatedHTML) => {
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
