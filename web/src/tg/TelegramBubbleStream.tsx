import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive, ArrowDown, ArrowUp, Columns3, Folder, Loader2, Mail, MessageSquare,
  MoreHorizontal, PanelLeft, Radio, ShieldCheck, Sparkles, Star,
} from 'lucide-react';
import {
  api, copyText, type Account, type ChatBubbleMessage, type MessageSummary,
  type SenderThread, type TGPrefAction,
} from '../api/client';
import {
  AttachmentPreviewModal,
  type PreviewAttachmentTarget,
} from '../components/AttachmentPreviewModal';
import { SenderAvatar } from '../components/SenderAvatar';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import { useMailDisplayPrefs, type DefaultMailBodyMode } from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import type { ActiveChatTarget, TGViewMode } from './TelegramChatList';
import { isStaleSameLangTranslation } from '../utils/mailLanguage';
import {
  computeBodyToggleScrollTop,
  decideStreamLayoutScrollAction,
  shouldKeepStickToBottomOnScroll,
  type BodyToggleScrollAnchor,
  type BodyToggleScrollMode,
  type StreamScrollTrackerState,
} from '../utils/tgScrollState';
import {
  TelegramBodyModeSwitcher,
  TelegramMessageAccountBadge,
  TelegramMessageActions,
  TelegramMessageBody,
  resolveMessageBodyState,
} from './stream/TelegramMessageBody';
import { TelegramReplyDock } from './stream/TelegramReplyDock';
import {
  TelegramStreamHeader,
  TelegramUnreadDivider,
  resolveStreamHeaderMeta,
  type UnreadBannerSnapshot,
} from './stream/TelegramStreamHeader';
import {
  countRemoteImagesInHTML,
  extractWaitingOnYouQuestions,
  formatTGBubbleTime,
  formatTGDatePill,
  getAvatarGradient,
  getAvatarInitials,
  getDayKey,
  normalizeSubjectTopic,
} from './tgUtils';

export type { UnreadBannerSnapshot };

export interface FocusedMessageTarget {
  id: number;
  nonce: number;
}

interface TelegramBubbleStreamProps {
  activeChat: ActiveChatTarget | null;
  viewMode?: TGViewMode;
  viewingArchived?: boolean;
  activeCustomFolderName?: string;
  streamScopeKey?: string;
  currentSenderThread?: SenderThread | null;
  accounts: Account[];
  accountScopeId?: number;
  sidebarAccountScopeId?: number;
  onChangeAccountScope?: (accountId: number) => void;
  messagesDesc: ChatBubbleMessage[];
  total: number;
  loading: boolean;
  loadingOlder: boolean;
  unreadBanner?: UnreadBannerSnapshot | null;
  focusedMessageTarget?: FocusedMessageTarget | null;
  chatDisplayMode: 'bubble' | 'card';
  onChangeChatDisplayMode: (mode: 'bubble' | 'card') => void;
  inspectorOpen: boolean;
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
  onSwitchClassic?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
  onOpenPalette?: () => void;
  onToggleInspector: () => void;
  resolvedTheme: ResolvedTheme;
  chatSearch: string;
  onChatSearchChange: (q: string) => void;
  onBackMobile: () => void;
  onLoadOlder: () => void;
  onOpenHTMLModal: (msg: ChatBubbleMessage) => void;
  onOpenComposeWithDraft?: (
    presetTo?: string,
    defaultAccountId?: number,
    draftBody?: string,
    draftSubject?: string,
    draftFiles?: File[]
  ) => void;
  onToggleStar: (msg: ChatBubbleMessage) => void;
  onToggleRead: (msg: ChatBubbleMessage) => void;
  onDeleteMessage: (msg: ChatBubbleMessage) => void;
  onMarkChatAllRead: () => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onSentMessage: (
    sent: MessageSummary,
    context?: { stillInOriginChat?: boolean }
  ) => void;
  onSyncAccount: (id: number) => void;
  onEditAccount: (acc: Account) => void;
  onUpdateCachedTranslation: (msgId: number, subject: string, body: string, hasHTML: boolean, translatedHTML?: string) => void;
}

export const TelegramBubbleStream: React.FC<TelegramBubbleStreamProps> = (props) => {
  const {
    activeChat, viewMode = 'sender', viewingArchived = false, activeCustomFolderName,
    streamScopeKey, currentSenderThread, accounts, accountScopeId = 0, sidebarAccountScopeId,
    onChangeAccountScope, messagesDesc, total, loading, loadingOlder,
    unreadBanner, focusedMessageTarget, chatDisplayMode, onChangeChatDisplayMode, inspectorOpen,
    sidebarCollapsed, onExpandSidebar, onSwitchClassic, onOpenPalette, onToggleInspector,
    resolvedTheme, chatSearch, onChatSearchChange, onBackMobile, onLoadOlder,
    onOpenHTMLModal, onOpenComposeWithDraft, onToggleStar, onToggleRead,
    onDeleteMessage, onMarkChatAllRead, onPrefAction, onSentMessage,
    onSyncAccount, onEditAccount, onUpdateCachedTranslation,
  } = props;

  const { tr } = useI18n();
  const { defaultBodyMode, allowRemoteImages, setDefaultBodyMode, setAllowRemoteImages } =
    useMailDisplayPrefs();
  const orderedMessages = useMemo(() => [...messagesDesc].reverse(), [messagesDesc]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(true);
  const lastKnownScrollHeightRef = useRef<number>(0);
  const lastKnownClientHeightRef = useRef<number>(0);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollTrackerRef = useRef<StreamScrollTrackerState>({
    settledScopeKey: '',
    prevLatestId: 0,
    lastHandledFocusNonce: 0,
  });
  const prependAnchorRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null);
  const bodyToggleAnchorRef = useRef<BodyToggleScrollAnchor | null>(null);
  const programmaticScrollTopRef = useRef<number | null>(null);
  const activeChatIdentityRef = useRef<string>('');
  const expandedIdsRef = useRef<Record<number, boolean>>({});
  const edgeSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [newBelowCount, setNewBelowCount] = useState(0);
  const [searchBarOpen, setSearchBarOpen] = useState(false);
  const [mobileMenuMsgId, setMobileMenuMsgId] = useState<number | null>(null);
  const [quotedMsg, setQuotedMsg] = useState<ChatBubbleMessage | null>(null);
  const [richModeOverrideIds, setRichModeOverrideIds] = useState<Record<number, DefaultMailBodyMode>>({});
  const [previewTarget, setPreviewTarget] = useState<PreviewAttachmentTarget | null>(null);

  const [copiedId, setCopiedId] = useState<string | number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [fullTextById, setFullTextById] = useState<Record<number, string>>({});
  const [fullHTMLById, setFullHTMLById] = useState<Record<number, string>>({});
  const [fullTransHTMLById, setFullTransHTMLById] = useState<Record<number, string>>({});
  const [loadingFullTextIds, setLoadingFullTextIds] = useState<Record<number, boolean>>({});
  const [translatedOpenIds, setTranslatedOpenIds] = useState<Record<number, boolean>>({});
  const [translatingIds, setTranslatingIds] = useState<Record<number, boolean>>({});
  const [translateErrById, setTranslateErrById] = useState<Record<number, string>>({});

  // 本地持久化每个会话「✦ 等你回复」卡片已完成的最新邮件 ID
  const [waitingDoneMap, setWaitingDoneMap] = useState<Record<string, number>>(() => {
    try {
      const raw = localStorage.getItem('mh_tg_waiting_done');
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, number>;
      }
      return {};
    } catch {
      return {};
    }
  });

  const dismissWaitingCard = (senderKey: string, latestInboundId: number) => {
    setWaitingDoneMap((prev) => {
      const next = { ...prev, [senderKey]: latestInboundId };
      try {
        localStorage.setItem('mh_tg_waiting_done', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const chatIdentity = useMemo(() => {
    if (!activeChat) return '';
    if (activeChat.kind === 'otp_bot') return 'otp_bot';
    if (activeChat.kind === 'channel') return `channel:${activeChat.accountId}`;
    return `sender:${activeChat.senderKey}`;
  }, [activeChat]);
  const effectiveScopeKey = streamScopeKey ?? chatIdentity;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setSearchBarOpen(false);
    setNewBelowCount(0);
    setMobileMenuMsgId(null);
    setQuotedMsg(null);
    setPreviewTarget(null);
    setFullHTMLById({});
    setFullTextById({});
    setFullTransHTMLById({});
    setExpandedIds({});
    bodyToggleAnchorRef.current = null;
    programmaticScrollTopRef.current = null;
  }, [chatIdentity]);

  activeChatIdentityRef.current = chatIdentity;
  expandedIdsRef.current = expandedIds;

  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRefineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<number | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (scrollRefineTimerRef.current) clearTimeout(scrollRefineTimerRef.current);
    };
  }, []);

  const pinScrollToBottomImmediate = () => {
    const el = scrollRef.current;
    if (!el) return;
    bodyToggleAnchorRef.current = null;
    programmaticScrollTopRef.current = null;
    el.scrollTop = el.scrollHeight;
    lastKnownScrollHeightRef.current = el.scrollHeight;
    lastKnownClientHeightRef.current = el.clientHeight;
    stickToBottomRef.current = true;
    setShowScrollBottom((prev) => (prev ? false : prev));
  };

  const captureBodyToggleAnchor = (messageId: number, mode: BodyToggleScrollMode) => {
    stickToBottomRef.current = false;
    const scrollEl = scrollRef.current;
    const msgEl =
      typeof document !== 'undefined' ? document.getElementById(`tg-msg-${messageId}`) : null;
    if (!scrollEl || !msgEl) {
      bodyToggleAnchorRef.current = null;
      return;
    }
    const scrollRect = scrollEl.getBoundingClientRect();
    const msgRect = msgEl.getBoundingClientRect();
    bodyToggleAnchorRef.current = {
      messageId,
      mode,
      beforeTopOffset: msgRect.top - scrollRect.top,
      beforeBottomOffset: msgRect.bottom - scrollRect.top,
    };
  };

  const applyPendingBodyToggleAnchor = () => {
    const anchor = bodyToggleAnchorRef.current;
    const el = scrollRef.current;
    if (!anchor || !el) return;
    const msgEl =
      typeof document !== 'undefined'
        ? document.getElementById(`tg-msg-${anchor.messageId}`)
        : null;
    if (!msgEl) {
      bodyToggleAnchorRef.current = null;
      return;
    }
    const scrollRect = el.getBoundingClientRect();
    const msgRect = msgEl.getBoundingClientRect();
    const nextScrollTop = computeBodyToggleScrollTop({
      mode: anchor.mode,
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      beforeTopOffset: anchor.beforeTopOffset,
      beforeBottomOffset: anchor.beforeBottomOffset,
      afterTopOffset: msgRect.top - scrollRect.top,
      afterHeight: msgRect.height,
    });
    stickToBottomRef.current = false;
    if (Math.abs(el.scrollTop - nextScrollTop) >= 0.5) {
      el.scrollTop = nextScrollTop;
    }
    programmaticScrollTopRef.current = el.scrollTop;
    lastKnownScrollHeightRef.current = el.scrollHeight;
    lastKnownClientHeightRef.current = el.clientHeight;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const farFromBottom = distFromBottom > 220;
    setShowScrollBottom((prev) => (prev !== farFromBottom ? farFromBottom : prev));
    if (!farFromBottom) {
      setNewBelowCount((prev) => (prev !== 0 ? 0 : prev));
    }
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const decision = decideStreamLayoutScrollAction({
      tracker: scrollTrackerRef.current,
      chatIdentity,
      scopeKey: effectiveScopeKey,
      loading,
      orderedMessageIds: orderedMessages.map((m) => m.id),
      hasPrependAnchor: Boolean(prependAnchorRef.current),
      focusedMessageTarget,
      stickToBottom: stickToBottomRef.current,
      distFromBottom,
    });
    scrollTrackerRef.current = decision.nextTracker;

    switch (decision.action.kind) {
      case 'restore_prepend_anchor': {
        if (prependAnchorRef.current) {
          const { prevScrollHeight, prevScrollTop } = prependAnchorRef.current;
          el.scrollTop = prevScrollTop + Math.max(0, el.scrollHeight - prevScrollHeight);
          lastKnownScrollHeightRef.current = el.scrollHeight;
          lastKnownClientHeightRef.current = el.clientHeight;
          prependAnchorRef.current = null;
        }
        return;
      }
      case 'wait_scope_ready':
        return;
      case 'reset_to_bottom': {
        setNewBelowCount((prev) => (prev !== 0 ? 0 : prev));
        pinScrollToBottomImmediate();
        return;
      }
      case 'focus_target': {
        const { targetId } = decision.action;
        bodyToggleAnchorRef.current = null;
        programmaticScrollTopRef.current = null;
        setNewBelowCount((prev) => (prev !== 0 ? 0 : prev));
        stickToBottomRef.current = false;
        setHighlightedMsgId(targetId);
        if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = setTimeout(() => {
          setHighlightedMsgId((prev) => (prev === targetId ? null : prev));
        }, 2600);

        const targetNode = document.getElementById(`tg-msg-${targetId}`);
        targetNode?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (scrollRefineTimerRef.current) clearTimeout(scrollRefineTimerRef.current);
        scrollRefineTimerRef.current = setTimeout(() => {
          document
            .getElementById(`tg-msg-${targetId}`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 180);
        return;
      }
      case 'smooth_to_bottom': {
        bodyToggleAnchorRef.current = null;
        programmaticScrollTopRef.current = null;
        stickToBottomRef.current = true;
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        lastKnownScrollHeightRef.current = el.scrollHeight;
        lastKnownClientHeightRef.current = el.clientHeight;
        setNewBelowCount((prev) => (prev !== 0 ? 0 : prev));
        return;
      }
      case 'increment_new_below': {
        setNewBelowCount((c) => c + 1);
        return;
      }
      case 'none':
      default:
        return;
    }
  }, [orderedMessages, chatIdentity, effectiveScopeKey, loading, focusedMessageTarget]);

  // 单条消息展开/收起正文、切换译文或单条排版模式后，同帧同步锚定阅读位置，阻止高度坍缩触底钳制或被 ResizeObserver 强拉至最新邮件
  useLayoutEffect(() => {
    if (!bodyToggleAnchorRef.current) return;
    applyPendingBodyToggleAnchor();
    const activeAnchor = bodyToggleAnchorRef.current;
    queueMicrotask(() => {
      if (bodyToggleAnchorRef.current === activeAnchor) {
        applyPendingBodyToggleAnchor();
        bodyToggleAnchorRef.current = null;
      }
    });
  }, [
    expandedIds,
    fullTextById,
    fullHTMLById,
    fullTransHTMLById,
    translatedOpenIds,
    richModeOverrideIds,
    chatDisplayMode,
  ]);

  // 监听消息流内容高度变化（异步图片/字体折行等）与滚动视口尺寸变化（底部回复框变高/侧栏开关/移动端显隐），在吸附底部时实时保持贴底
  useEffect(() => {
    const scrollEl = scrollRef.current;
    const contentEl = contentRef.current;
    if (!scrollEl || typeof ResizeObserver === 'undefined') return;

    let prevContentH = contentEl ? contentEl.getBoundingClientRect().height : scrollEl.scrollHeight;
    let prevClientH = scrollEl.clientHeight;

    const ro = new ResizeObserver(() => {
      const curScrollEl = scrollRef.current;
      if (!curScrollEl || prependAnchorRef.current || bodyToggleAnchorRef.current) return;
      const curContentH = contentRef.current
        ? contentRef.current.getBoundingClientRect().height
        : curScrollEl.scrollHeight;
      const curClientH = curScrollEl.clientHeight;
      const sizeChanged =
        Math.abs(curContentH - prevContentH) >= 1 || Math.abs(curClientH - prevClientH) >= 1;
      prevContentH = curContentH;
      prevClientH = curClientH;
      if (!sizeChanged || curClientH <= 0) return;

      if (stickToBottomRef.current) {
        curScrollEl.scrollTop = curScrollEl.scrollHeight;
        lastKnownScrollHeightRef.current = curScrollEl.scrollHeight;
        lastKnownClientHeightRef.current = curClientH;
        setShowScrollBottom((prev) => (prev ? false : prev));
      }
    });

    ro.observe(scrollEl);
    if (contentEl) ro.observe(contentEl);
    return () => ro.disconnect();
  }, [Boolean(activeChat)]);

  const handleRichContentResize = () => {
    const el = scrollRef.current;
    if (!el || prependAnchorRef.current || bodyToggleAnchorRef.current) return;
    if (stickToBottomRef.current) {
      pinScrollToBottomImmediate();
    }
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (
      programmaticScrollTopRef.current !== null &&
      Math.abs(el.scrollTop - programmaticScrollTopRef.current) <= 2
    ) {
      programmaticScrollTopRef.current = null;
      lastKnownScrollHeightRef.current = el.scrollHeight;
      lastKnownClientHeightRef.current = el.clientHeight;
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      const farFromBottom = distFromBottom > 220;
      setShowScrollBottom(farFromBottom);
      if (!farFromBottom && newBelowCount > 0) setNewBelowCount(0);
      return;
    }
    programmaticScrollTopRef.current = null;
    stickToBottomRef.current = shouldKeepStickToBottomOnScroll({
      prevStickToBottom: stickToBottomRef.current,
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      lastKnownScrollHeight: lastKnownScrollHeightRef.current,
      lastKnownClientHeight: lastKnownClientHeightRef.current,
    });
    lastKnownScrollHeightRef.current = el.scrollHeight;
    lastKnownClientHeightRef.current = el.clientHeight;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const farFromBottom = distFromBottom > 220;
    setShowScrollBottom(farFromBottom);
    if (!farFromBottom && newBelowCount > 0) setNewBelowCount(0);
  };

  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    bodyToggleAnchorRef.current = null;
    programmaticScrollTopRef.current = null;
    stickToBottomRef.current = true;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    lastKnownScrollHeightRef.current = el.scrollHeight;
    lastKnownClientHeightRef.current = el.clientHeight;
    setShowScrollBottom(false);
    setNewBelowCount(0);
  };

  const handleClickLoadOlder = () => {
    const el = scrollRef.current;
    bodyToggleAnchorRef.current = null;
    programmaticScrollTopRef.current = null;
    if (el) {
      prependAnchorRef.current = { prevScrollHeight: el.scrollHeight, prevScrollTop: el.scrollTop };
    }
    onLoadOlder();
  };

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

  const waitingData = useMemo(
    () => extractWaitingOnYouQuestions(orderedMessages, 3),
    [orderedMessages]
  );

  const handleCopyTextWithKey = async (val: string, key: string | number) => {
    if (!val) return;
    await copyText(val);
    setCopiedId(key);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedId((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const handleQuoteReply = (msg: ChatBubbleMessage) => {
    if (IS_LITE_EDITION) return;
    setQuotedMsg(msg);
    setTimeout(() => replyInputRef.current?.focus(), 20);
  };

  const captureVisibleMessageExpandAnchor = (messageId: number) => {
    const scrollEl = scrollRef.current;
    const msgEl =
      typeof document !== 'undefined' ? document.getElementById(`tg-msg-${messageId}`) : null;
    if (!scrollEl || !msgEl) return;
    const scrollRect = scrollEl.getBoundingClientRect();
    const msgRect = msgEl.getBoundingClientRect();
    if (msgRect.bottom > scrollRect.top && msgRect.top < scrollRect.bottom) {
      captureBodyToggleAnchor(messageId, 'expand');
    } else {
      stickToBottomRef.current = false;
    }
  };

  const ensureFullMessageBodies = async (msg: ChatBubbleMessage) => {
    if (loadingFullTextIds[msg.id]) return;
    const needText = msg.text_truncated && fullTextById[msg.id] === undefined;
    const needHTML = msg.html_truncated && fullHTMLById[msg.id] === undefined;
    const needTransHTML =
      msg.has_translated_html && !msg.translated_html && fullTransHTMLById[msg.id] === undefined;
    if (!needText && !needHTML && !needTransHTML) return;

    const originChat = activeChatIdentityRef.current;
    setLoadingFullTextIds((prev) => ({ ...prev, [msg.id]: true }));
    try {
      const detail = await api.getMessage(msg.id, false);
      if (
        activeChatIdentityRef.current === originChat &&
        expandedIdsRef.current[msg.id] &&
        (detail.text_body || detail.html_body || detail.translated_html)
      ) {
        captureVisibleMessageExpandAnchor(msg.id);
      }
      if (detail.text_body) setFullTextById((prev) => ({ ...prev, [msg.id]: detail.text_body }));
      if (detail.html_body) setFullHTMLById((prev) => ({ ...prev, [msg.id]: detail.html_body }));
      if (detail.translated_html) {
        setFullTransHTMLById((prev) => ({ ...prev, [msg.id]: detail.translated_html! }));
      }
    } catch {
      // 保持已有内容展示
    } finally {
      setLoadingFullTextIds((prev) => ({ ...prev, [msg.id]: false }));
    }
  };

  const handleToggleBubbleTranslate = async (msg: ChatBubbleMessage) => {
    if (IS_LITE_EDITION) return;
    if (translatedOpenIds[msg.id]) {
      captureBodyToggleAnchor(msg.id, 'auto');
      setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: false }));
      return;
    }

    const effectiveMode: DefaultMailBodyMode = richModeOverrideIds[msg.id] || defaultBodyMode;
    const wantsRichHTML = msg.has_html && effectiveMode !== 'plain';

    if (
      wantsRichHTML &&
      msg.has_translated_html &&
      !msg.translated_html &&
      fullTransHTMLById[msg.id] === undefined
    ) {
      await ensureFullMessageBodies(msg);
    }

    const staleSameLang = isStaleSameLangTranslation({
      origSubject: msg.subject,
      origText: fullTextById[msg.id] ?? msg.text_body,
      origHTML: fullHTMLById[msg.id] ?? msg.html_body,
      transSubject: msg.translated_subject,
      transBody: msg.translated_body,
      transHTML: fullTransHTMLById[msg.id] ?? msg.translated_html,
    });
    const hasReadyTranslation = Boolean(
      !staleSameLang &&
        (msg.translated_body || msg.translated_subject) &&
        (!wantsRichHTML || msg.has_translated_html)
    );
    if (hasReadyTranslation) {
      captureBodyToggleAnchor(msg.id, 'auto');
      setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: true }));
      return;
    }

    const originChat = activeChatIdentityRef.current;
    stickToBottomRef.current = false;
    setTranslatingIds((prev) => ({ ...prev, [msg.id]: true }));
    setTranslateErrById((prev) => ({ ...prev, [msg.id]: '' }));
    try {
      const res = await api.translateMessage(msg.id, false);
      if (activeChatIdentityRef.current === originChat) {
        captureVisibleMessageExpandAnchor(msg.id);
      }
      onUpdateCachedTranslation(
        msg.id,
        res.translated_subject || '',
        res.translated_body || '',
        Boolean(res.has_translated_html),
        res.translated_html
      );
      if (res.translated_html) {
        setFullTransHTMLById((prev) => ({ ...prev, [msg.id]: res.translated_html! }));
      }
      setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: true }));
    } catch (e: any) {
      setTranslateErrById((prev) => ({
        ...prev,
        [msg.id]: e.message || tr('翻译失败', 'Translation failed'),
      }));
    } finally {
      setTranslatingIds((prev) => ({ ...prev, [msg.id]: false }));
    }
  };

  const handleExpandText = async (msg: ChatBubbleMessage, currentlyExpanded: boolean) => {
    const nextExpanded = !currentlyExpanded;
    captureBodyToggleAnchor(msg.id, nextExpanded ? 'expand' : 'collapse');
    setExpandedIds((prev) => ({ ...prev, [msg.id]: nextExpanded }));
    if (nextExpanded) await ensureFullMessageBodies(msg);
  };

  if (!activeChat) {
    return (
      <main className="flex-1 h-full tg-chat-wallpaper flex flex-col items-center justify-center p-6 select-none relative desktop-titlebar-pad">
        <div className="hidden md:block absolute inset-x-0 top-0 h-13.5 desktop-drag-region" />
        {sidebarCollapsed && onExpandSidebar && (
          <div className="hidden md:flex items-center gap-1.5 absolute left-4 top-3.5 desktop-tg-empty-expand z-10">
            <button
              type="button"
              onClick={onExpandSidebar}
              title={tr('显示边栏', 'Show sidebar')}
              aria-label={tr('显示边栏', 'Show sidebar')}
              className="w-7.5 h-7.5 rounded-full tg-mac-icon-btn flex items-center justify-center cursor-pointer"
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
            {onSwitchClassic && (
              <a
                href="/"
                onClick={onSwitchClassic}
                title={tr('切换到经典三栏视图', 'Switch to Classic 3-Pane View')}
                aria-label={tr('切换到经典三栏视图', 'Switch to Classic 3-Pane View')}
                className="w-7.5 h-7.5 rounded-full tg-mac-icon-btn flex items-center justify-center transition-all cursor-pointer"
              >
                <Columns3 className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        )}

        {(() => {
          const emptyScopeId = sidebarAccountScopeId ?? accountScopeId;
          const scopedAcc =
            viewMode === 'sender' && emptyScopeId > 0
              ? accounts.find((a) => a.id === emptyScopeId)
              : undefined;
          const emptyIcon =
            viewMode === 'channel' ? (
              <Radio className="w-5 h-5" />
            ) : viewingArchived ? (
              <Archive className="w-5 h-5" />
            ) : activeCustomFolderName ? (
              <Folder className="w-5 h-5" />
            ) : (
              <MessageSquare className="w-5 h-5" />
            );
          const emptyTitle =
            viewMode === 'channel'
              ? tr(
                  '在左侧选择一个邮箱频道',
                  'Select a mailbox channel on the left'
                )
              : viewingArchived
              ? tr(
                  '在左侧选择一个已归档会话',
                  'Select an archived conversation on the left'
                )
              : activeCustomFolderName
              ? tr(
                  `在左侧选择「${activeCustomFolderName}」中的对话`,
                  `Select a conversation in "${activeCustomFolderName}"`
                )
              : scopedAcc
              ? tr(
                  `在左侧选择「${scopedAcc.display_name || scopedAcc.email}」下的对话`,
                  `Select a conversation in ${scopedAcc.display_name || scopedAcc.email}`
                )
              : tr(
                  '在左侧选择一个联系人或订阅对话',
                  'Select a conversation on the left to start reading'
                );
          const emptySubtitle =
            viewMode === 'channel'
              ? tr(
                  `共 ${accounts.length} 个邮箱频道 · 按收件箱独立浏览邮件流 · Alt+↑/↓ 切换频道`,
                  `${accounts.length} mailbox channels · Browse per-inbox feed · Alt+↑/↓ Switch Channel`
                )
              : tr(
                  '⌘K 聚光灯全文检索 · Alt+↑/↓ 快速切换对话 · Alt+I 联系人信息侧栏',
                  '⌘K Spotlight Search · Alt+↑/↓ Switch Chat · Alt+I Contact Info'
                );

          return (
            <>
              <div className="w-12 h-12 rounded-2xl bg-[#f6f6f8] dark:bg-tg-bubble-in border border-black/[0.06] dark:border-white/[0.08] flex items-center justify-center text-tg-accent dark:text-tg-accent-soft mb-3">
                {emptyIcon}
              </div>
              <div className="text-[14px] font-semibold text-[#1d1d1f] dark:text-tg-text text-center">
                {emptyTitle}
              </div>
              <div className="mt-1.5 text-xs text-[#86868b] dark:text-tg-subtle text-center">
                {emptySubtitle}
              </div>
            </>
          );
        })()}
      </main>
    );
  }

  const headerMeta = resolveStreamHeaderMeta({
    activeChat,
    viewMode,
    currentSenderThread,
    accounts,
    accountScopeId,
    orderedMessages,
    total,
    tr,
  });

  const activeUnreadBanner =
    unreadBanner && unreadBanner.chatKey === chatIdentity ? unreadBanner : null;

  const jumpToFirstUnread = () => {
    if (!activeUnreadBanner) return;
    document
      .getElementById(`tg-msg-${activeUnreadBanner.firstUnreadId}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const showWaitingCard =
    activeChat.kind === 'sender' &&
    !headerMeta.isFeedSender &&
    !chatSearch.trim() &&
    waitingData.items.length > 0 &&
    waitingDoneMap[activeChat.senderKey] !== waitingData.latestInboundId;

  return (
    <main
      onTouchStart={(e) => {
        const t = e.touches[0];
        edgeSwipeRef.current = t.clientX <= 32 ? { x: t.clientX, y: t.clientY } : null;
      }}
      onTouchEnd={(e) => {
        const start = edgeSwipeRef.current;
        edgeSwipeRef.current = null;
        if (!start) return;
        const end = e.changedTouches[0];
        if (end.clientX - start.x > 68 && Math.abs(end.clientY - start.y) < 42) onBackMobile();
      }}
      className="flex-1 min-w-0 min-h-0 overflow-hidden h-full flex flex-col relative tg-chat-wallpaper desktop-titlebar-pad"
    >
      <TelegramStreamHeader
        activeChat={activeChat} viewMode={viewMode} meta={headerMeta} currentSenderThread={currentSenderThread}
        accounts={accounts} accountScopeId={accountScopeId} latestOTPMessage={latestOTPMessage}
        copiedId={copiedId} chatDisplayMode={chatDisplayMode} defaultBodyMode={defaultBodyMode}
        allowRemoteImages={allowRemoteImages} searchBarOpen={searchBarOpen} chatSearch={chatSearch}
        inspectorOpen={inspectorOpen} sidebarCollapsed={sidebarCollapsed}
        activeUnreadBanner={activeUnreadBanner}
        showUnreadJumpBar={Boolean(activeUnreadBanner && activeUnreadBanner.count > 1)}
        onBackMobile={onBackMobile} onExpandSidebar={onExpandSidebar}
        onSwitchClassic={onSwitchClassic}
        onOpenPalette={onOpenPalette} onToggleInspector={onToggleInspector}
        onChangeAccountScope={onChangeAccountScope}
        onCopyHeaderOTP={(code) => handleCopyTextWithKey(code, 'header')}
        onChangeChatDisplayMode={onChangeChatDisplayMode}
        onChangeDefaultBodyMode={(mode) => { setRichModeOverrideIds({}); setDefaultBodyMode(mode); }}
        onToggleAllowRemoteImages={() => setAllowRemoteImages(!allowRemoteImages)}
        onToggleSearchBar={() => {
          if (searchBarOpen && chatSearch) onChatSearchChange('');
          setSearchBarOpen((v) => !v);
        }}
        onCloseSearchBar={() => { onChatSearchChange(''); setSearchBarOpen(false); }}
        onChatSearchChange={onChatSearchChange} onMarkChatAllRead={onMarkChatAllRead}
        onSyncAccount={onSyncAccount} onEditAccount={onEditAccount} onJumpToFirstUnread={jumpToFirstUnread}
      />

      {/* 对话正序滚动主视口（纯净无壁纸画布） */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onClick={() => {
          if (mobileMenuMsgId !== null) setMobileMenuMsgId(null);
        }}
        className="flex-1 min-h-0 overflow-y-auto px-3.5 sm:px-6 lg:px-8 pt-4 pb-6 desktop-no-drag"
      >
        <div ref={contentRef} className="max-w-[812px] mx-auto space-y-3.5">
          {orderedMessages.length < total && (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                disabled={loadingOlder}
                onClick={handleClickLoadOlder}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[#f6f6f8] hover:bg-black/[0.07] dark:bg-tg-bubble-in dark:hover:bg-tg-hover text-[#3a3a3c] dark:text-tg-text border border-black/[0.07] dark:border-white/[0.09] text-xs font-medium transition-colors cursor-pointer tabular-nums"
              >
                {loadingOlder ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUp className="w-3.5 h-3.5" />}
                <span>
                  {loadingOlder
                    ? tr('正在拉取更早邮件...', 'Loading older messages...')
                    : tr(
                        `加载更早历史消息（已显示 ${orderedMessages.length} / ${total}）`,
                        `Load older messages (${orderedMessages.length} of ${total})`
                      )}
                </span>
              </button>
            </div>
          )}

          {loading && orderedMessages.length === 0 ? (
            <div className="py-12 space-y-3.5 max-w-md mx-auto">
              {[1, 2, 3].map((k) => (
                <div
                  key={k}
                  className={`h-20 rounded-[18px] bg-[#eeeef1] dark:bg-tg-bubble-in animate-pulse ${
                    k === 2 ? 'ml-auto w-3/4' : 'w-4/5'
                  }`}
                />
              ))}
            </div>
          ) : orderedMessages.length === 0 ? (
            <div className="py-16 flex justify-center">
              <div className="px-5 py-3 rounded-2xl bg-[#f6f6f8] dark:bg-tg-bubble-in text-[#6e6e73] dark:text-tg-muted border border-black/[0.06] dark:border-white/[0.08] text-xs">
                {tr('当前会话暂无邮件消息', 'No messages in this chat yet')}
              </div>
            </div>
          ) : (
            orderedMessages.map((msg, idx) => {
              const prevMsg = idx > 0 ? orderedMessages[idx - 1] : null;
              const showDateDivider =
                !prevMsg || getDayKey(prevMsg.received_at) !== getDayKey(msg.received_at);
              const showUnreadDivider =
                activeUnreadBanner && activeUnreadBanner.firstUnreadId === msg.id;

              const isOutbound = msg.direction === 'outbound';
              const showSenderHeader =
                !isOutbound && (activeChat.kind === 'channel' || activeChat.kind === 'otp_bot');

              const isTranslatedOpen = Boolean(translatedOpenIds[msg.id]);
              const isTranslating = Boolean(translatingIds[msg.id]);
              const transErr = translateErrById[msg.id];
              const expanded = Boolean(expandedIds[msg.id]);

              const curTopic = normalizeSubjectTopic(msg.subject);
              const prevTopic = prevMsg ? normalizeSubjectTopic(prevMsg.subject) : '';
              const isRepeatedSubject =
                chatDisplayMode === 'bubble' &&
                activeChat.kind === 'sender' &&
                Boolean(curTopic) &&
                curTopic === prevTopic &&
                !isTranslatedOpen;

              const bodyState = resolveMessageBodyState({
                msg,
                defaultBodyMode,
                overrideMode: richModeOverrideIds[msg.id],
                isTranslatedOpen,
                expanded,
                fullText: fullTextById[msg.id],
                fullHTML: fullHTMLById[msg.id],
                fullTransHTML: fullTransHTMLById[msg.id],
              });

              const remoteTrackerCount =
                !isOutbound && !allowRemoteImages
                  ? countRemoteImagesInHTML(fullHTMLById[msg.id] || msg.html_body)
                  : 0;

              const showMobileActions = mobileMenuMsgId === msg.id;

              const actionButtons = (
                <TelegramMessageActions
                  msg={msg}
                  isOutbound={isOutbound}
                  isTranslatedOpen={isTranslatedOpen}
                  isTranslating={isTranslating}
                  onQuoteReply={() => {
                    handleQuoteReply(msg);
                    setMobileMenuMsgId(null);
                  }}
                  onToggleTranslate={() => handleToggleBubbleTranslate(msg)}
                  onOpenHTMLModal={() => {
                    onOpenHTMLModal(msg);
                    setMobileMenuMsgId(null);
                  }}
                  onToggleStar={() => onToggleStar(msg)}
                  onToggleRead={() => onToggleRead(msg)}
                  onDelete={() => {
                    onDeleteMessage(msg);
                    setMobileMenuMsgId(null);
                  }}
                />
              );

              const accountBadgeNode =
                !isOutbound && accounts.length > 1 && activeChat.kind !== 'channel' ? (
                  <TelegramMessageAccountBadge
                    msg={msg}
                    copied={copiedId === `acc:${msg.id}`}
                    onCopy={() => handleCopyTextWithKey(msg.account_email, `acc:${msg.id}`)}
                  />
                ) : null;

              const hasModeOverride =
                richModeOverrideIds[msg.id] !== undefined &&
                richModeOverrideIds[msg.id] !== defaultBodyMode;

              const changeModeOverride = (mode: DefaultMailBodyMode) => {
                captureBodyToggleAnchor(msg.id, 'auto');
                setRichModeOverrideIds((prev) => ({ ...prev, [msg.id]: mode }));
                if (mode !== 'plain') {
                  void ensureFullMessageBodies(msg);
                }
                if (typeof window !== 'undefined') {
                  window.requestAnimationFrame(() => {
                    const scrollEl = scrollRef.current;
                    const msgEl = document.getElementById(`tg-msg-${msg.id}`);
                    if (!scrollEl || !msgEl) return;
                    const scrollRect = scrollEl.getBoundingClientRect();
                    const msgRect = msgEl.getBoundingClientRect();
                    const bottomOverflow = msgRect.bottom - (scrollRect.bottom - 12);
                    if (bottomOverflow > 0 && bottomOverflow < 180) {
                      scrollEl.scrollBy({
                        top: bottomOverflow + 8,
                        behavior: 'smooth',
                      });
                    }
                  });
                }
              };

              const peerLabel =
                activeChat.kind === 'sender'
                  ? headerMeta.headerTitle
                  : msg.to_address || tr('收件人', 'Recipient');

              const avatarSeed = isOutbound
                ? msg.account_email || 'me'
                : msg.from_address || msg.sender_key;
              const avatarInitials = isOutbound
                ? getAvatarInitials(msg.account_name || msg.account_email || tr('我', 'Me'), msg.account_email)
                : getAvatarInitials(msg.from_name || headerMeta.headerTitle, msg.from_address);

              const isFocusedHighlight = highlightedMsgId === msg.id;
              const focusRingClass = isFocusedHighlight
                ? ' ring-2 ring-tg-accent ring-offset-2 ring-offset-white dark:ring-offset-tg-canvas shadow-[0_0_20px_rgba(36,129,204,0.28)]'
                : '';

              return (
                <div key={msg.id} id={`tg-msg-${msg.id}`}>
                  {showDateDivider && (
                    <div className="flex justify-center my-3 select-none">
                      <span className="text-[11.5px] font-medium text-[#86868b] dark:text-tg-subtle">
                        {formatTGDatePill(msg.received_at)}
                      </span>
                    </div>
                  )}

                  {showUnreadDivider && <TelegramUnreadDivider count={activeUnreadBanner.count} />}

                  {chatDisplayMode === 'card' ? (
                    <div className={`group/msg relative w-full rounded-[18px] bg-[#f8f8fa] dark:bg-tg-bubble-in border border-black/[0.07] dark:border-white/[0.08] p-4 transition-all duration-300${focusRingClass}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isOutbound ? (
                            <div
                              className={`w-9 h-9 rounded-full bg-gradient-to-br ${getAvatarGradient(
                                avatarSeed
                              )} text-white font-bold text-xs flex items-center justify-center shrink-0`}
                            >
                              {avatarInitials}
                            </div>
                          ) : (
                            <SenderAvatar
                              address={msg.from_address || avatarSeed}
                              name={msg.from_name}
                              sizeClass="w-9 h-9"
                              roundedClass={headerMeta.isFeedSender ? 'rounded-[9px]' : 'rounded-full'}
                              tgFallback={
                                <div
                                  className={`w-9 h-9 ${
                                    headerMeta.isFeedSender ? 'rounded-[9px]' : 'rounded-full'
                                  } bg-gradient-to-br ${getAvatarGradient(
                                    avatarSeed
                                  )} text-white font-bold text-xs flex items-center justify-center shrink-0`}
                                >
                                  {avatarInitials}
                                </div>
                              }
                            />
                          )}
                          <div className="min-w-0">
                            <div className="text-[14px] font-bold text-[#1d1d1f] dark:text-tg-text break-words leading-snug">
                              {isTranslatedOpen && msg.translated_subject
                                ? msg.translated_subject
                                : msg.subject || tr('（无主题）', '(No subject)')}
                            </div>
                            <div
                              data-allhub-outbound-account={isOutbound ? msg.account_email : undefined}
                              className="text-[11.5px] text-[#86868b] dark:text-tg-muted truncate mt-0.5"
                            >
                              {isOutbound
                                ? `${tr('发给', 'To')} ${peerLabel} (${msg.account_email})`
                                : `${msg.from_name || msg.from_address}${
                                    msg.from_name && msg.from_address ? ` <${msg.from_address}>` : ''
                                  }`}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <div className="flex items-center gap-1.5">
                            {accountBadgeNode}
                            <span className="text-[11px] text-[#86868b] dark:text-tg-subtle tabular-nums">
                              {formatTGBubbleTime(msg.received_at)}
                            </span>
                          </div>
                          <div className="opacity-95">{actionButtons}</div>
                        </div>
                      </div>

                      <TelegramMessageBody
                        variant="card"
                        isOutbound={isOutbound}
                        msg={msg}
                        bodyState={bodyState}
                        expanded={expanded}
                        hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                        loadingFullContent={Boolean(loadingFullTextIds[msg.id])}
                        resolvedTheme={resolvedTheme}
                        allowRemoteImages={allowRemoteImages}
                        transErr={transErr}
                        copiedId={copiedId}
                        onToggleExpand={() => handleExpandText(msg, expanded)}
                        onContentResize={handleRichContentResize}
                        onCopyTextWithKey={handleCopyTextWithKey}
                        onChangeModeOverride={changeModeOverride}
                        onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                        onPreviewAttachment={(att) =>
                          setPreviewTarget({ messageId: msg.id, attachment: att })
                        }
                      />
                    </div>
                  ) : isOutbound ? (
                    /* 对标 ChatInbox 发件气泡：右上方「发给 xxx」+ 柔和蓝底气泡 + 右侧个人小头像 + 右下方「HH:mm · 已发送」 */
                    <div className="group/msg flex flex-col items-end">
                      <div className="mb-1 pr-9 flex items-center gap-1.5 text-[11px] text-[#86868b] dark:text-tg-subtle">
                        <span data-allhub-outbound-account={msg.account_email} className="truncate">
                          {accounts.length > 1
                            ? tr(
                                `通过 ${msg.account_name || msg.account_email.split('@')[0]} 发给 ${peerLabel}`,
                                `To ${peerLabel} via ${msg.account_name || msg.account_email.split('@')[0]}`
                              )
                            : tr(`发给 ${peerLabel}`, `To ${peerLabel}`)}
                        </span>
                      </div>

                      <div className="flex items-end justify-end gap-2 max-w-full">
                        <div
                          className={`relative w-fit ${
                            bodyState.showNativeRich
                              ? 'min-w-[256px] sm:min-w-[360px] max-w-[88vw] sm:max-w-[648px] md:max-w-[688px]'
                              : 'max-w-[85vw] sm:max-w-[540px]'
                          } rounded-[18px] bg-tg-bubble-out-light dark:bg-tg-bubble-out px-4 py-2.5 transition-all duration-300${focusRingClass}`}
                        >
                          <div
                            className={`${
                              showMobileActions ? 'flex' : 'hidden md:group-hover/msg:flex'
                            } absolute -top-4 left-2 z-20`}
                          >
                            {actionButtons}
                          </div>

                          {!isRepeatedSubject && msg.subject && (
                            <div className="flex items-center justify-between gap-2 mb-1.5 pb-1.5 border-b border-[#14263b]/10 dark:border-white/12">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <Mail className="w-3.5 h-3.5 text-tg-accent-ink dark:text-tg-accent-soft shrink-0" />
                                <span className="text-[13px] font-semibold text-[#14263b] dark:text-white leading-snug break-words">
                                  {isTranslatedOpen && msg.translated_subject
                                    ? msg.translated_subject
                                    : msg.subject}
                                </span>
                              </div>
                            </div>
                          )}

                          <TelegramMessageBody
                            variant="bubble"
                            isOutbound={true}
                            msg={msg}
                            bodyState={bodyState}
                            expanded={expanded}
                            hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                            loadingFullContent={Boolean(loadingFullTextIds[msg.id])}
                            resolvedTheme={resolvedTheme}
                            allowRemoteImages={allowRemoteImages}
                            transErr={transErr}
                            copiedId={copiedId}
                            onToggleExpand={() => handleExpandText(msg, expanded)}
                            onContentResize={handleRichContentResize}
                            onCopyTextWithKey={handleCopyTextWithKey}
                            onChangeModeOverride={changeModeOverride}
                            onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                            onPreviewAttachment={(att) =>
                              setPreviewTarget({ messageId: msg.id, attachment: att })
                            }
                          />
                        </div>

                        <div
                          className={`w-6.5 h-6.5 rounded-full bg-gradient-to-br ${getAvatarGradient(
                            avatarSeed
                          )} text-white font-bold text-[10px] flex items-center justify-center shrink-0 mb-0.5 shadow-2xs`}
                        >
                          {avatarInitials}
                        </div>
                      </div>

                      <div className="mt-1 pr-9 py-0.5 flex flex-wrap items-center gap-2 text-[11px] leading-normal text-[#86868b] dark:text-tg-subtle tabular-nums select-none">
                        {msg.has_html && (
                          <span
                            className={`${
                              hasModeOverride
                                ? 'inline-flex'
                                : 'hidden group-hover/msg:inline-flex'
                            } items-center gap-1.5`}
                          >
                            <TelegramBodyModeSwitcher
                              variant="bubble"
                              effectiveBodyMode={bodyState.effectiveBodyMode}
                              onChangeMode={changeModeOverride}
                              onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                            />
                          </span>
                        )}
                        {isTranslatedOpen && (
                          <button
                            type="button"
                            onClick={() => handleToggleBubbleTranslate(msg)}
                            className="text-[10.5px] leading-[1.35] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                          >
                            {tr('已译 · 原文', 'Translated · Orig')}
                          </button>
                        )}
                        {msg.is_starred && <Star className="w-3 h-3 fill-amber-400 text-amber-400" />}
                        <span>
                          {formatTGBubbleTime(msg.received_at)} · {tr('已发送', 'Sent')}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMobileMenuMsgId((prev) => (prev === msg.id ? null : msg.id));
                          }}
                          className="md:hidden p-0.5 rounded text-[#8e8e93]"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    /* 对标 ChatInbox 收件气泡：左下侧对方小头像 + 18px 柔灰圆角气泡 + 外侧左下方时间戳与追踪器防护微标 */
                    <div className="group/msg flex flex-col items-start">
                      {showSenderHeader && (
                        <div className="mb-1 pl-9 text-[11px] font-semibold text-[#6e6e73] dark:text-tg-muted truncate max-w-full">
                          {msg.from_name || msg.from_address || tr('未知发件人', 'Unknown sender')}
                        </div>
                      )}

                      <div className="flex items-end justify-start gap-2 max-w-full">
                        <SenderAvatar
                          address={msg.from_address || avatarSeed}
                          name={msg.from_name}
                          sizeClass="w-6.5 h-6.5 mb-0.5 shadow-2xs"
                          roundedClass={headerMeta.isFeedSender ? 'rounded-[7px]' : 'rounded-full'}
                          tgFallback={
                            <div
                              className={`w-6.5 h-6.5 ${
                                headerMeta.isFeedSender ? 'rounded-[7px]' : 'rounded-full'
                              } bg-gradient-to-br ${getAvatarGradient(
                                avatarSeed
                              )} text-white font-bold text-[10px] flex items-center justify-center shrink-0`}
                            >
                              {avatarInitials}
                            </div>
                          }
                        />

                        <div
                          className={`relative w-fit ${
                            bodyState.showNativeRich
                              ? 'min-w-[256px] sm:min-w-[366px] max-w-[88vw] sm:max-w-[656px] md:max-w-[696px]'
                              : bodyState.hasRichExtras
                              ? 'min-w-[250px] sm:min-w-[320px] max-w-[85vw] sm:max-w-[550px]'
                              : 'max-w-[85vw] sm:max-w-[550px]'
                          } rounded-[18px] bg-tg-bubble-in-light dark:bg-tg-bubble-in px-4 py-2.5 transition-all duration-300${focusRingClass}`}
                        >
                          <div
                            className={`${
                              showMobileActions ? 'flex' : 'hidden md:group-hover/msg:flex'
                            } absolute -top-4 right-2 z-20`}
                          >
                            {actionButtons}
                          </div>

                          {!isRepeatedSubject && (
                            <div className="flex items-center justify-between gap-2 mb-2 pb-1.5 border-b border-black/[0.07] dark:border-white/[0.09]">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <Mail className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted shrink-0" />
                                <span className="text-[13.5px] font-bold text-[#1d1d1f] dark:text-tg-text leading-snug break-words">
                                  {isTranslatedOpen && msg.translated_subject
                                    ? msg.translated_subject
                                    : msg.subject || tr('（无主题）', '(No subject)')}
                                </span>
                              </div>
                            </div>
                          )}

                          <TelegramMessageBody
                            variant="bubble"
                            isOutbound={false}
                            msg={msg}
                            bodyState={bodyState}
                            expanded={expanded}
                            hasCachedFullHTML={fullHTMLById[msg.id] !== undefined}
                            loadingFullContent={Boolean(loadingFullTextIds[msg.id])}
                            resolvedTheme={resolvedTheme}
                            allowRemoteImages={allowRemoteImages}
                            transErr={transErr}
                            copiedId={copiedId}
                            onToggleExpand={() => handleExpandText(msg, expanded)}
                            onContentResize={handleRichContentResize}
                            onCopyTextWithKey={handleCopyTextWithKey}
                            onChangeModeOverride={changeModeOverride}
                            onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                            onPreviewAttachment={(att) =>
                              setPreviewTarget({ messageId: msg.id, attachment: att })
                            }
                          />
                        </div>
                      </div>

                      {/* 气泡外侧左下方元数据条 */}
                      <div className="mt-1 pl-9 py-0.5 flex flex-wrap items-center gap-2 text-[11px] leading-normal text-[#86868b] dark:text-tg-subtle tabular-nums select-none">
                        <span>{formatTGBubbleTime(msg.received_at)}</span>
                        {msg.is_starred && <Star className="w-3 h-3 fill-amber-400 text-amber-400" />}

                        {remoteTrackerCount > 0 && (
                          <span
                            title={tr(
                              `已自动拦截 ${remoteTrackerCount} 处外链图片/追踪像素`,
                              `Blocked ${remoteTrackerCount} remote images / tracking pixels`
                            )}
                            className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400"
                          >
                            <ShieldCheck className="w-3 h-3" />
                          </span>
                        )}

                        {accountBadgeNode}

                        {isTranslatedOpen && (
                          <button
                            type="button"
                            onClick={() => handleToggleBubbleTranslate(msg)}
                            className="text-[10.5px] leading-[1.35] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                          >
                            {tr('已译 · 原文', 'Translated · Orig')}
                          </button>
                        )}

                        {msg.has_html && (
                          <span
                            className={`${
                              hasModeOverride
                                ? 'inline-flex'
                                : 'hidden group-hover/msg:inline-flex'
                            } items-center gap-1.5`}
                          >
                            <TelegramBodyModeSwitcher
                              variant="bubble"
                              effectiveBodyMode={bodyState.effectiveBodyMode}
                              onChangeMode={changeModeOverride}
                              onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                            />
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMobileMenuMsgId((prev) => (prev === msg.id ? null : msg.id));
                          }}
                          className="md:hidden p-0.5 rounded text-[#8e8e93]"
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}

          {/* 对标 ChatInbox 标志性「✦ 等你回复」100% 本地确定性智能待办卡 */}
          {showWaitingCard && activeChat.kind === 'sender' && (
            <div className="mt-4 rounded-[14px] bg-[#f8f8fa] dark:bg-tg-dock-dark border border-black/[0.08] dark:border-white/[0.11] px-4 py-3 tg-pop-in">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                  <span className="text-[13px] font-bold text-[#1d1d1f] dark:text-tg-text">
                    {tr('等你回复', 'Waiting on you')}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    dismissWaitingCard(activeChat.senderKey, waitingData.latestInboundId)
                  }
                  className="text-xs font-medium text-[#86868b] hover:text-[#1d1d1f] dark:text-tg-subtle dark:hover:text-white transition-colors cursor-pointer"
                >
                  {tr('完成', 'Done')}
                </button>
              </div>

              <div className="space-y-1.5">
                {waitingData.items.map((q) => {
                  const sourceMsg = orderedMessages.find((m) => m.id === q.messageId);
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        if (!IS_LITE_EDITION && sourceMsg) {
                          handleQuoteReply(sourceMsg);
                        } else {
                          document
                            .getElementById(`tg-msg-${q.messageId}`)
                            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                      }}
                      title={
                        IS_LITE_EDITION
                          ? tr('点击跳转到对应原邮件', 'Jump to source message')
                          : tr('点击引用该问题并聚焦回复框', 'Quote & focus reply box')
                      }
                      className="w-full py-1 px-2 -mx-2 rounded-lg hover:bg-black/[0.045] dark:hover:bg-white/[0.06] flex items-center justify-between gap-3 text-left transition-colors cursor-pointer group/wq"
                    >
                      <span className="text-[13px] text-[#3a3a3c] dark:text-[#d1d1d6] group-hover/wq:text-[#1d1d1f] dark:group-hover/wq:text-white leading-snug">
                        {q.question}
                      </span>
                      <span className="shrink-0 text-[11.5px] text-[#86868b] dark:text-tg-subtle tabular-nums">
                        {formatTGDatePill(q.receivedAt)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {(showScrollBottom || newBelowCount > 0) && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          title={tr('回到底部最新消息', 'Jump to latest message')}
          className="absolute right-5 bottom-23 z-20 w-9.5 h-9.5 rounded-full tg-mac-icon-btn flex items-center justify-center hover:scale-105 transition-transform cursor-pointer"
        >
          <ArrowDown className="w-4 h-4" />
          {newBelowCount > 0 && (
            <span className="absolute -top-1.5 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-tg-accent text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
              {newBelowCount}
            </span>
          )}
        </button>
      )}

      <TelegramReplyDock
        activeChat={activeChat} chatIdentity={chatIdentity} headerTitle={headerMeta.headerTitle}
        isOTPBot={headerMeta.isOTPBot} total={total} unreadInLoaded={unreadInLoaded}
        currentSenderThread={currentSenderThread} accounts={accounts} orderedMessages={orderedMessages}
        latestOTPMessage={latestOTPMessage} latestVerifyMessage={latestVerifyMessage}
        copiedId={copiedId} quotedMsg={quotedMsg} replyInputRef={replyInputRef}
        inspectorOpen={inspectorOpen} onToggleInspector={onToggleInspector}
        onClearQuotedMsg={() => setQuotedMsg(null)} onCopyTextWithKey={handleCopyTextWithKey}
        onPrefAction={onPrefAction} onMarkChatAllRead={onMarkChatAllRead}
        onOpenComposeWithDraft={onOpenComposeWithDraft} onSentMessage={onSentMessage}
        onScrollToBottom={scrollToBottom}
      />

      <AttachmentPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
    </main>
  );
};
