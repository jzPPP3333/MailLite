import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, Check, CheckCheck, Loader2, Mail, MessageSquare,
  MoreHorizontal, Star,
} from 'lucide-react';
import {
  api, copyText, type Account, type ChatBubbleMessage, type MessageSummary,
  type SenderThread, type TGPrefAction,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import { useMailDisplayPrefs, type DefaultMailBodyMode } from '../mailPrefs';
import type { ResolvedTheme } from '../theme';
import type { ActiveChatTarget } from './TelegramChatList';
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
  formatTGBubbleTime, formatTGDatePill, getAvatarGradient, getAvatarInitials,
  getDayKey, normalizeSubjectTopic,
} from './tgUtils';

export type { UnreadBannerSnapshot };

interface TelegramBubbleStreamProps {
  activeChat: ActiveChatTarget | null;
  currentSenderThread?: SenderThread | null;
  accounts: Account[];
  accountScopeId?: number;
  onChangeAccountScope?: (accountId: number) => void;
  messagesDesc: ChatBubbleMessage[];
  total: number;
  loading: boolean;
  loadingOlder: boolean;
  unreadBanner?: UnreadBannerSnapshot | null;
  chatDisplayMode: 'bubble' | 'card';
  onChangeChatDisplayMode: (mode: 'bubble' | 'card') => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  resolvedTheme: ResolvedTheme;
  chatSearch: string;
  onChatSearchChange: (q: string) => void;
  onBackMobile: () => void;
  onLoadOlder: () => void;
  onOpenHTMLModal: (msg: ChatBubbleMessage) => void;
  onOpenComposeWithDraft?: (toEmail: string, defaultAccountId?: number) => void;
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
    activeChat, currentSenderThread, accounts, accountScopeId = 0,
    onChangeAccountScope, messagesDesc, total, loading, loadingOlder,
    unreadBanner, chatDisplayMode, onChangeChatDisplayMode, inspectorOpen,
    onToggleInspector, resolvedTheme, chatSearch, onChatSearchChange,
    onBackMobile, onLoadOlder, onOpenHTMLModal, onOpenComposeWithDraft,
    onToggleStar, onToggleRead, onDeleteMessage, onMarkChatAllRead,
    onPrefAction, onSentMessage, onSyncAccount, onEditAccount,
    onUpdateCachedTranslation,
  } = props;

  const { tr } = useI18n();
  const { defaultBodyMode, allowRemoteImages, setDefaultBodyMode, setAllowRemoteImages } =
    useMailDisplayPrefs();
  const orderedMessages = useMemo(() => [...messagesDesc].reverse(), [messagesDesc]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(true);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const prevChatKeyRef = useRef<string>('');
  const prevLatestIdRef = useRef<number>(0);
  const prependAnchorRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(null);
  const edgeSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [newBelowCount, setNewBelowCount] = useState(0);
  const [searchBarOpen, setSearchBarOpen] = useState(false);
  const [mobileMenuMsgId, setMobileMenuMsgId] = useState<number | null>(null);
  const [quotedMsg, setQuotedMsg] = useState<ChatBubbleMessage | null>(null);
  const [richModeOverrideIds, setRichModeOverrideIds] = useState<Record<number, DefaultMailBodyMode>>({});

  const [copiedId, setCopiedId] = useState<string | number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [fullTextById, setFullTextById] = useState<Record<number, string>>({});
  const [fullHTMLById, setFullHTMLById] = useState<Record<number, string>>({});
  const [fullTransHTMLById, setFullTransHTMLById] = useState<Record<number, string>>({});
  const [loadingFullTextIds, setLoadingFullTextIds] = useState<Record<number, boolean>>({});
  const [translatedOpenIds, setTranslatedOpenIds] = useState<Record<number, boolean>>({});
  const [translatingIds, setTranslatingIds] = useState<Record<number, boolean>>({});
  const [translateErrById, setTranslateErrById] = useState<Record<number, string>>({});

  const chatIdentity = useMemo(() => {
    if (!activeChat) return '';
    if (activeChat.kind === 'otp_bot') return 'otp_bot';
    if (activeChat.kind === 'channel') return `channel:${activeChat.accountId}`;
    return `sender:${activeChat.senderKey}`;
  }, [activeChat]);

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
    setFullHTMLById({});
    setFullTextById({});
    setFullTransHTMLById({});
    setExpandedIds({});
  }, [chatIdentity]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (prependAnchorRef.current) {
      const { prevScrollHeight, prevScrollTop } = prependAnchorRef.current;
      el.scrollTop = prevScrollTop + Math.max(0, el.scrollHeight - prevScrollHeight);
      prependAnchorRef.current = null;
      return;
    }

    const latestId = orderedMessages.length > 0 ? orderedMessages[orderedMessages.length - 1].id : 0;

    if (prevChatKeyRef.current !== chatIdentity) {
      if (!loading) {
        el.scrollTop = el.scrollHeight;
        stickToBottomRef.current = true;
        prevChatKeyRef.current = chatIdentity;
        prevLatestIdRef.current = latestId;
        setShowScrollBottom(false);
        setNewBelowCount(0);
      }
      return;
    }

    if (latestId > prevLatestIdRef.current) {
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      prevLatestIdRef.current = latestId;
      if (distFromBottom < 260) {
        stickToBottomRef.current = true;
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        setNewBelowCount(0);
      } else {
        setNewBelowCount((c) => c + 1);
      }
    }
  }, [orderedMessages, chatIdentity, loading]);

  const handleRichContentResize = () => {
    const el = scrollRef.current;
    if (!el || prependAnchorRef.current) return;
    if (stickToBottomRef.current) el.scrollTop = el.scrollHeight;
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distFromBottom < 120;
    const farFromBottom = distFromBottom > 220;
    setShowScrollBottom(farFromBottom);
    if (!farFromBottom && newBelowCount > 0) setNewBelowCount(0);
  };

  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    setNewBelowCount(0);
  };

  const handleClickLoadOlder = () => {
    const el = scrollRef.current;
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

  const ensureFullMessageBodies = async (msg: ChatBubbleMessage) => {
    if (loadingFullTextIds[msg.id]) return;
    const needText = msg.text_truncated && fullTextById[msg.id] === undefined;
    const needHTML = msg.html_truncated && fullHTMLById[msg.id] === undefined;
    const needTransHTML =
      msg.has_translated_html && !msg.translated_html && fullTransHTMLById[msg.id] === undefined;
    if (!needText && !needHTML && !needTransHTML) return;

    setLoadingFullTextIds((prev) => ({ ...prev, [msg.id]: true }));
    try {
      const detail = await api.getMessage(msg.id, false);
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

    const hasReadyTranslation = Boolean(
      (msg.translated_body || msg.translated_subject) && (!wantsRichHTML || msg.has_translated_html)
    );
    if (hasReadyTranslation) {
      setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: true }));
      return;
    }

    setTranslatingIds((prev) => ({ ...prev, [msg.id]: true }));
    setTranslateErrById((prev) => ({ ...prev, [msg.id]: '' }));
    try {
      const res = await api.translateMessage(msg.id, false);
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
    setExpandedIds((prev) => ({ ...prev, [msg.id]: nextExpanded }));
    if (nextExpanded) await ensureFullMessageBodies(msg);
  };

  if (!activeChat) {
    return (
      <main className="flex-1 h-full tg-chat-wallpaper flex flex-col items-center justify-center p-6 select-none gap-2.5">
        <div className="px-5 py-3 rounded-2xl bg-black/25 dark:bg-tg-panel/88 backdrop-blur-md text-white text-xs sm:text-sm font-medium shadow-sm flex items-center gap-2">
          <MessageSquare className="w-4 h-4 opacity-85" />
          <span>
            {tr(
              '在左侧选择一个联系人对话或邮箱频道开始看信',
              'Select a conversation or mailbox channel on the left to start reading'
            )}
          </span>
        </div>
        <div className="text-[11px] text-slate-700/80 dark:text-tg-muted/85 font-medium">
          {tr(
            '⌘K 聚光灯全文搜索 · Alt+↑/↓ 切换对话 · Alt+I 联系人透视侧栏',
            '⌘K Spotlight Search · Alt+↑/↓ Switch Chat · Alt+I Contact Inspector'
          )}
        </div>
      </main>
    );
  }

  const headerMeta = resolveStreamHeaderMeta({
    activeChat,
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
      className="flex-1 min-w-0 h-full flex flex-col relative tg-chat-wallpaper safe-area-top"
    >
      <TelegramStreamHeader
        activeChat={activeChat} meta={headerMeta} currentSenderThread={currentSenderThread}
        accounts={accounts} accountScopeId={accountScopeId} latestOTPMessage={latestOTPMessage}
        copiedId={copiedId} chatDisplayMode={chatDisplayMode} defaultBodyMode={defaultBodyMode}
        allowRemoteImages={allowRemoteImages} searchBarOpen={searchBarOpen} chatSearch={chatSearch}
        inspectorOpen={inspectorOpen} activeUnreadBanner={activeUnreadBanner}
        showUnreadJumpBar={Boolean(activeUnreadBanner && activeUnreadBanner.count > 1)}
        onBackMobile={onBackMobile} onToggleInspector={onToggleInspector}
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

      {/* 对话正序滚动主视口 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onClick={() => {
          if (mobileMenuMsgId !== null) setMobileMenuMsgId(null);
        }}
        className="flex-1 overflow-y-auto px-3 sm:px-6 lg:px-8 py-4"
      >
        <div className="max-w-3xl mx-auto space-y-2.5">
          {orderedMessages.length < total && (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                disabled={loadingOlder}
                onClick={handleClickLoadOlder}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-white hover:bg-slate-50 dark:bg-tg-panel-alt dark:hover:bg-tg-hover text-slate-700 dark:text-tg-text border border-slate-200/80 dark:border-tg-border-strong text-xs font-medium shadow-xs transition-colors cursor-pointer tabular-nums"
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
            <div className="py-12 space-y-3 max-w-md mx-auto">
              {[1, 2, 3].map((k) => (
                <div
                  key={k}
                  className={`h-20 rounded-2xl bg-white/75 dark:bg-tg-bubble-in/80 animate-pulse ${
                    k === 2 ? 'ml-auto w-3/4' : 'w-4/5'
                  }`}
                />
              ))}
            </div>
          ) : orderedMessages.length === 0 ? (
            <div className="py-16 flex justify-center">
              <div className="px-5 py-3 rounded-2xl bg-white dark:bg-tg-panel-alt text-slate-600 dark:text-tg-text border border-slate-200/80 dark:border-tg-border text-xs shadow-2xs">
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
                !isOutbound && activeChat.kind !== 'channel' ? (
                  <TelegramMessageAccountBadge
                    msg={msg}
                    copied={copiedId === `acc:${msg.id}`}
                    onCopy={() => handleCopyTextWithKey(msg.account_email, `acc:${msg.id}`)}
                  />
                ) : null;

              const changeModeOverride = (mode: DefaultMailBodyMode) =>
                setRichModeOverrideIds((prev) => ({ ...prev, [msg.id]: mode }));

              return (
                <div key={msg.id} id={`tg-msg-${msg.id}`}>
                  {showDateDivider && (
                    <div className="flex justify-center my-2 select-none">
                      <span className="px-3 py-0.5 rounded-full bg-white dark:bg-tg-panel-alt text-slate-600 dark:text-tg-text border border-slate-200/70 dark:border-tg-border text-[11px] font-medium shadow-2xs">
                        {formatTGDatePill(msg.received_at)}
                      </span>
                    </div>
                  )}

                  {showUnreadDivider && <TelegramUnreadDivider count={activeUnreadBanner.count} />}

                  {chatDisplayMode === 'card' ? (
                    <div className="group/msg relative w-full rounded-2xl bg-white dark:bg-tg-bubble-in border border-slate-200/80 dark:border-white/8 shadow-xs p-4 transition-colors">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-9 h-9 rounded-full bg-gradient-to-br ${getAvatarGradient(
                              isOutbound ? msg.account_email : msg.from_address || msg.sender_key
                            )} text-white font-bold text-xs flex items-center justify-center shrink-0`}
                          >
                            {getAvatarInitials(
                              isOutbound ? tr('我', 'Me') : msg.from_name || msg.from_address,
                              msg.from_address
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-slate-900 dark:text-white break-words leading-snug">
                              {isTranslatedOpen && msg.translated_subject
                                ? msg.translated_subject
                                : msg.subject || tr('（无主题）', '(No subject)')}
                            </div>
                            <div
                              data-allhub-outbound-account={isOutbound ? msg.account_email : undefined}
                              className="text-[11px] text-slate-500 dark:text-tg-muted truncate mt-0.5"
                            >
                              {isOutbound
                                ? `${tr('我', 'Me')} (${msg.account_email}) → ${msg.to_address}`
                                : `${msg.from_name || msg.from_address}${
                                    msg.from_name && msg.from_address ? ` <${msg.from_address}>` : ''
                                  }`}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <div className="flex items-center gap-1.5">
                            {accountBadgeNode}
                            <span className="text-[11px] text-slate-400 dark:text-tg-muted tabular-nums">
                              {formatTGBubbleTime(msg.received_at)}
                            </span>
                          </div>
                          <div className="opacity-95">{actionButtons}</div>
                        </div>
                      </div>

                      <TelegramMessageBody
                        variant="card"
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
                      />
                    </div>
                  ) : (
                    <div className={`group/msg relative flex items-end gap-2 ${isOutbound ? 'justify-end' : 'justify-start'}`}>
                      {showSenderHeader && (
                        <div
                          className={`w-7 h-7 rounded-full bg-gradient-to-br ${getAvatarGradient(
                            msg.from_address || msg.sender_key
                          )} text-white font-bold text-[10px] flex items-center justify-center shrink-0 mb-0.5 shadow-2xs`}
                        >
                          {getAvatarInitials(msg.from_name, msg.from_address)}
                        </div>
                      )}

                      <div
                        className={`relative w-fit ${
                          bodyState.showNativeRich && bodyState.isOriginalMode
                            ? 'min-w-[264px] sm:min-w-[380px] max-w-[96%] sm:max-w-[92%]'
                            : bodyState.showNativeRich
                            ? 'min-w-[248px] sm:min-w-[330px] max-w-[95%] sm:max-w-[85%]'
                            : bodyState.hasRichExtras
                            ? 'min-w-[264px] sm:min-w-[330px] max-w-[90%] sm:max-w-[75%]'
                            : 'min-w-[144px] max-w-[90%] sm:max-w-[75%]'
                        } px-3.5 py-2 shadow-xs border transition-colors ${
                          isOutbound
                            ? 'rounded-2xl rounded-br-sm bg-tg-bubble-out-light dark:bg-tg-bubble-out border-emerald-200/70 dark:border-tg-selected-border'
                            : 'rounded-2xl rounded-bl-sm bg-white dark:bg-tg-bubble-in border-black/5 dark:border-white/6'
                        }`}
                      >
                        <div
                          className={`${
                            showMobileActions ? 'flex' : 'hidden md:group-hover/msg:flex'
                          } absolute -top-4 ${isOutbound ? 'left-2' : 'right-2'} z-20`}
                        >
                          {actionButtons}
                        </div>

                        {(isOutbound ||
                          showSenderHeader ||
                          (accounts.length > 1 && activeChat.kind !== 'channel') ||
                          (msg.mailbox && msg.mailbox.toUpperCase() !== 'INBOX')) && (
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <div className="min-w-0 flex items-center gap-1.5">
                              {isOutbound ? (
                                <span
                                  data-allhub-outbound-account={msg.account_email}
                                  className="text-[11px] font-semibold text-emerald-700 dark:text-tg-accent-bright truncate"
                                >
                                  {tr('我', 'Me')}
                                  {accounts.length > 1 ? ` (${msg.account_name || msg.account_email.split('@')[0]})` : ''}{' '}
                                  → {msg.to_address}
                                </span>
                              ) : showSenderHeader ? (
                                <span className="text-xs font-semibold text-tg-accent-ink dark:text-tg-accent-soft truncate">
                                  {msg.from_name || msg.from_address || tr('未知发件人', 'Unknown sender')}
                                </span>
                              ) : null}
                            </div>

                            <div className="flex items-center gap-1 shrink-0 ml-auto">
                              {accountBadgeNode}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMobileMenuMsgId((prev) => (prev === msg.id ? null : msg.id));
                                }}
                                className="md:hidden p-0.5 rounded text-slate-400 dark:text-tg-muted"
                              >
                                <MoreHorizontal className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        )}

                        {!isRepeatedSubject && (
                          <div className="flex items-start justify-between gap-2 mb-1 pb-1 border-b border-black/5 dark:border-white/8">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Mail className="w-3 h-3 text-tg-accent dark:text-tg-accent-soft shrink-0" />
                              <span className="text-[13px] font-semibold text-slate-900 dark:text-white leading-snug break-words">
                                {isTranslatedOpen && msg.translated_subject
                                  ? msg.translated_subject
                                  : msg.subject || tr('（无主题）', '(No subject)')}
                              </span>
                            </div>

                            {accounts.length <= 1 && !isOutbound && !showSenderHeader && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMobileMenuMsgId((prev) => (prev === msg.id ? null : msg.id));
                                }}
                                className="md:hidden p-0.5 rounded text-slate-400 dark:text-tg-muted shrink-0"
                              >
                                <MoreHorizontal className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}

                        <TelegramMessageBody
                          variant="bubble"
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
                        />

                        <div className="mt-1 flex items-center justify-between gap-3 select-none">
                          <div className="flex items-center gap-2 min-w-0 flex-wrap">
                            {msg.has_html && (
                              <TelegramBodyModeSwitcher
                                variant="bubble"
                                effectiveBodyMode={bodyState.effectiveBodyMode}
                                onChangeMode={changeModeOverride}
                                onOpenHTMLModal={() => onOpenHTMLModal(msg)}
                              />
                            )}
                            {isTranslatedOpen && (
                              <button
                                type="button"
                                onClick={() => handleToggleBubbleTranslate(msg)}
                                className="text-[10.5px] font-medium text-tg-accent dark:text-tg-accent-soft hover:underline cursor-pointer"
                              >
                                {tr('已译 · 看原文', 'Translated · Original')}
                              </button>
                            )}
                          </div>

                          <div className="flex items-center gap-1 text-[11px] text-slate-400 dark:text-tg-muted ml-auto tabular-nums">
                            {msg.is_starred && <Star className="w-3 h-3 fill-amber-400 text-amber-400" />}
                            <span>{formatTGBubbleTime(msg.received_at)}</span>
                            {msg.is_read || isOutbound ? (
                              <CheckCheck
                                className={`w-3.5 h-3.5 ${
                                  isOutbound ? 'text-emerald-600 dark:text-tg-accent-bright' : 'text-tg-accent dark:text-tg-accent-soft'
                                }`}
                              />
                            ) : (
                              <Check className="w-3.5 h-3.5 text-tg-accent" />
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {(showScrollBottom || newBelowCount > 0) && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          title={tr('回到底部最新消息', 'Jump to latest message')}
          className="absolute right-5 bottom-22 z-20 w-10 h-10 rounded-full bg-white dark:bg-tg-elevated text-slate-700 dark:text-white shadow-lg border border-slate-200/80 dark:border-tg-border-strong flex items-center justify-center hover:scale-105 transition-transform cursor-pointer"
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
        onClearQuotedMsg={() => setQuotedMsg(null)} onCopyTextWithKey={handleCopyTextWithKey}
        onPrefAction={onPrefAction} onMarkChatAllRead={onMarkChatAllRead}
        onOpenComposeWithDraft={onOpenComposeWithDraft} onSentMessage={onSentMessage}
        onScrollToBottom={scrollToBottom}
      />
    </main>
  );
};
