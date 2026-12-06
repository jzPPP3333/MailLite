import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Copy,
  Download,
  ExternalLink,
  FileText,
  KeyRound,
  Languages,
  Link2,
  Loader2,
  Mail,
  MailOpen,
  MessageSquare,
  Paperclip,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Star,
  Trash2,
  ArrowUp,
  Filter,
  X,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type ChatBubbleMessage,
  type MessageSummary,
  type OutgoingAttachmentInput,
  type SenderThread,
} from '../api/client';
import type { ActiveChatTarget } from './TelegramChatList';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import {
  formatTGBubbleTime,
  formatTGBytes,
  formatTGDatePill,
  getAvatarGradient,
  getAvatarInitials,
  getDayKey,
  normalizeBubbleText,
  renderLinkedText,
} from './tgUtils';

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
  chatSearch: string;
  onChatSearchChange: (q: string) => void;
  onBackMobile: () => void;
  onLoadOlder: () => void;
  onOpenHTMLModal: (msg: ChatBubbleMessage) => void;
  onToggleStar: (msg: ChatBubbleMessage) => void;
  onToggleRead: (msg: ChatBubbleMessage) => void;
  onDeleteMessage: (msg: ChatBubbleMessage) => void;
  onMarkChatAllRead: () => void;
  onPrefAction: (
    senderKey: string,
    action: 'pin' | 'unpin' | 'mute' | 'unmute' | 'archive' | 'unarchive'
  ) => void;
  onSentMessage: (sent: MessageSummary) => void;
  onSyncAccount: (id: number) => void;
  onEditAccount: (acc: Account) => void;
  onUpdateCachedTranslation: (
    msgId: number,
    subject: string,
    body: string,
    hasHTML: boolean
  ) => void;
}

const COLLAPSE_CHAR_LIMIT = 340;
const COLLAPSE_LINE_LIMIT = 9;

export const TelegramBubbleStream: React.FC<TelegramBubbleStreamProps> = ({
  activeChat,
  currentSenderThread,
  accounts,
  accountScopeId = 0,
  onChangeAccountScope,
  messagesDesc,
  total,
  loading,
  loadingOlder,
  chatSearch,
  onChatSearchChange,
  onBackMobile,
  onLoadOlder,
  onOpenHTMLModal,
  onToggleStar,
  onToggleRead,
  onDeleteMessage,
  onMarkChatAllRead,
  onPrefAction,
  onSentMessage,
  onSyncAccount,
  onEditAccount,
  onUpdateCachedTranslation,
}) => {
  const { tr } = useI18n();
  const orderedMessages = useMemo(
    () => [...messagesDesc].reverse(),
    [messagesDesc]
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevChatKeyRef = useRef<string>('');
  const prevLatestIdRef = useRef<number>(0);
  const prependAnchorRef = useRef<{
    prevScrollHeight: number;
    prevScrollTop: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [newBelowCount, setNewBelowCount] = useState(0);
  const [searchBarOpen, setSearchBarOpen] = useState(false);

  const [copiedId, setCopiedId] = useState<string | number | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [fullTextById, setFullTextById] = useState<Record<number, string>>({});
  const [loadingFullTextIds, setLoadingFullTextIds] = useState<
    Record<number, boolean>
  >({});
  const [translatedOpenIds, setTranslatedOpenIds] = useState<
    Record<number, boolean>
  >({});
  const [translatingIds, setTranslatingIds] = useState<Record<number, boolean>>(
    {}
  );
  const [translateErrById, setTranslateErrById] = useState<
    Record<number, string>
  >({});

  // 底部 SMTP 聊天回信框状态
  const [replyFromAccountId, setReplyFromAccountId] = useState<number>(0);
  const [replyToEmail, setReplyToEmail] = useState<string>('');
  const [replySubject, setReplySubject] = useState<string>('');
  const [showSubjectInput, setShowSubjectInput] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [sendingReply, setSendingReply] = useState(false);
  const [sendErr, setSendErr] = useState('');

  const chatIdentity = useMemo(() => {
    if (!activeChat) return '';
    if (activeChat.kind === 'otp_bot') return 'otp_bot';
    if (activeChat.kind === 'channel') return `channel:${activeChat.accountId}`;
    return `sender:${activeChat.senderKey}`;
  }, [activeChat]);

  useEffect(() => {
    setSearchBarOpen(false);
    setNewBelowCount(0);
    setReplyText('');
    setReplyFiles([]);
    setReplySubject('');
    setShowSubjectInput(false);
    setSendErr('');
  }, [chatIdentity]);

  // 自动匹配最合理的发件邮箱账号与回复目标地址
  useEffect(() => {
    if (IS_LITE_EDITION || !activeChat) return;
    if (activeChat.kind === 'channel') {
      setReplyFromAccountId(activeChat.accountId);
      const lastInbound = [...orderedMessages]
        .reverse()
        .find((m) => m.direction !== 'outbound' && m.from_address);
      setReplyToEmail(lastInbound?.from_address || '');
    } else if (activeChat.kind === 'sender') {
      const targetAddr =
        activeChat.senderAddress ||
        (activeChat.senderKey.includes('@') ? activeChat.senderKey : '');
      setReplyToEmail(targetAddr);

      const lastMsg = orderedMessages[orderedMessages.length - 1];
      const preferredId =
        lastMsg?.account_id ||
        currentSenderThread?.last_account_id ||
        accounts.find((a) => a.enabled)?.id ||
        accounts[0]?.id ||
        0;
      setReplyFromAccountId(preferredId);
    }
  }, [activeChat, orderedMessages, currentSenderThread, accounts]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (prependAnchorRef.current) {
      const { prevScrollHeight, prevScrollTop } = prependAnchorRef.current;
      const diff = el.scrollHeight - prevScrollHeight;
      el.scrollTop = prevScrollTop + Math.max(0, diff);
      prependAnchorRef.current = null;
      return;
    }

    const latestId =
      orderedMessages.length > 0
        ? orderedMessages[orderedMessages.length - 1].id
        : 0;

    if (prevChatKeyRef.current !== chatIdentity) {
      if (!loading) {
        el.scrollTop = el.scrollHeight;
        prevChatKeyRef.current = chatIdentity;
        prevLatestIdRef.current = latestId;
        setShowScrollBottom(false);
        setNewBelowCount(0);
      }
      return;
    }

    if (latestId > prevLatestIdRef.current) {
      const distFromBottom =
        el.scrollHeight - el.scrollTop - el.clientHeight;
      prevLatestIdRef.current = latestId;
      if (distFromBottom < 260) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        setNewBelowCount(0);
      } else {
        setNewBelowCount((c) => c + 1);
      }
    }
  }, [orderedMessages, chatIdentity, loading]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const farFromBottom = distFromBottom > 220;
    setShowScrollBottom(farFromBottom);
    if (!farFromBottom && newBelowCount > 0) {
      setNewBelowCount(0);
    }
  };

  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
    setNewBelowCount(0);
  };

  const handleClickLoadOlder = () => {
    const el = scrollRef.current;
    if (el) {
      prependAnchorRef.current = {
        prevScrollHeight: el.scrollHeight,
        prevScrollTop: el.scrollTop,
      };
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

  const handleCopyTextWithKey = async (
    val: string,
    key: string | number
  ) => {
    if (!val) return;
    await copyText(val);
    setCopiedId(key);
    setTimeout(() => {
      setCopiedId((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const handleToggleBubbleTranslate = async (msg: ChatBubbleMessage) => {
    if (IS_LITE_EDITION) return;
    const currentlyShown = Boolean(translatedOpenIds[msg.id]);
    if (currentlyShown) {
      setTranslatedOpenIds((prev) => ({ ...prev, [msg.id]: false }));
      return;
    }

    if (msg.translated_body || msg.translated_subject) {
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
        Boolean(res.has_translated_html)
      );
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

  const handleSendReply = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (IS_LITE_EDITION || sendingReply) return;
    const cleanText = replyText.trim();
    if (!cleanText && replyFiles.length === 0) return;
    if (!replyFromAccountId) {
      setSendErr(tr('请选择发件邮箱账号', 'Please select a sender mailbox'));
      return;
    }
    if (!replyToEmail.trim() || !replyToEmail.includes('@')) {
      setSendErr(
        tr(
          '请填写有效的收件人邮箱地址',
          'Please enter a valid recipient email address'
        )
      );
      return;
    }

    setSendingReply(true);
    setSendErr('');
    try {
      const atts: OutgoingAttachmentInput[] = [];
      if (replyFiles.length > 0) {
        const { fileToOutgoingAttachment } = await import(
          './TelegramComposeModal'
        );
        for (const f of replyFiles) {
          atts.push(await fileToOutgoingAttachment(f));
        }
      }
      const lastInbound = [...orderedMessages]
        .reverse()
        .find((m) => m.direction !== 'outbound');

      const sent = await api.sendTGMail({
        account_id: replyFromAccountId,
        to: replyToEmail.trim(),
        subject: replySubject.trim(),
        text_body: replyText,
        reply_to_msg_id: lastInbound?.id || 0,
        attachments: atts,
      });

      setReplyText('');
      setReplyFiles([]);
      setReplySubject('');
      setShowSubjectInput(false);
      onSentMessage(sent);
      setTimeout(() => scrollToBottom(true), 60);
    } catch (err: any) {
      setSendErr(err.message || tr('SMTP 发送失败', 'SMTP send failed'));
    } finally {
      setSendingReply(false);
    }
  };

  if (!activeChat) {
    return (
      <main className="flex-1 h-full tg-chat-wallpaper flex flex-col items-center justify-center p-6 select-none gap-2">
        <div className="px-5 py-3 rounded-2xl bg-black/25 dark:bg-[#17212b]/85 backdrop-blur-md text-white text-xs sm:text-sm font-medium shadow-sm flex items-center gap-2">
          <MessageSquare className="w-4 h-4 opacity-85" />
          <span>
            {tr(
              '在左侧选择一个联系人对话或邮箱频道开始看信',
              'Select a conversation or mailbox channel on the left to start reading'
            )}
          </span>
        </div>
        <div className="text-[11px] text-slate-700/75 dark:text-[#8fa2b7]/80 font-medium">
          {tr(
            '快捷键: ⌘K 搜索会话 · Alt+↑/↓ 切换对话 · Esc 退出会话',
            'Shortcuts: ⌘K Search · Alt+↑/↓ Switch chat · Esc Close chat'
          )}
        </div>
      </main>
    );
  }

  let headerTitle = '';
  let headerSubtitle = '';
  let avatarSeed = '';
  let isOTPBot = false;
  let channelAccount: Account | undefined;

  if (activeChat.kind === 'otp_bot') {
    isOTPBot = true;
    headerTitle = tr('验证码速递 Bot', 'OTP Express Bot');
    headerSubtitle = tr(
      `自动汇总全部邮箱验证码 · 共 ${total} 条`,
      `Auto-collected OTPs across all mailboxes · ${total} ${
        total === 1 ? 'item' : 'items'
      }`
    );
    avatarSeed = 'otp_bot';
  } else if (activeChat.kind === 'channel') {
    channelAccount = accounts.find((a) => a.id === activeChat.accountId);
    headerTitle =
      channelAccount?.display_name ||
      channelAccount?.email ||
      tr('邮箱频道', 'Mailbox Channel');
    const statusLabel =
      channelAccount?.status === 'listening'
        ? tr('IMAP IDLE 实时监听中', 'IMAP IDLE live')
        : channelAccount?.status === 'syncing'
        ? tr('正在同步新邮件...', 'Syncing new mail...')
        : channelAccount?.status === 'error'
        ? tr(
            `连接异常: ${channelAccount.last_error}`,
            `Connection error: ${channelAccount.last_error}`
          )
        : tr('频道就绪', 'Channel ready');
    headerSubtitle = tr(
      `${channelAccount?.email || ''} · ${statusLabel} · 共 ${total} 封`,
      `${channelAccount?.email || ''} · ${statusLabel} · ${total} ${
        total === 1 ? 'email' : 'emails'
      }`
    );
    avatarSeed = channelAccount?.email || String(activeChat.accountId);
  } else {
    headerTitle = activeChat.senderName || activeChat.senderAddress;
    const scopedAcc =
      accountScopeId > 0
        ? accounts.find((a) => a.id === accountScopeId)
        : undefined;
    const crossHint =
      !scopedAcc && (currentSenderThread?.account_count || 0) > 1
        ? tr(
            `跨 ${currentSenderThread?.account_count} 个收件箱 · `,
            `Across ${currentSenderThread?.account_count} mailboxes · `
          )
        : scopedAcc
        ? tr(
            `仅看 ${scopedAcc.display_name || scopedAcc.email} · `,
            `Filtered to ${scopedAcc.display_name || scopedAcc.email} · `
          )
        : '';
    const totalSummary = IS_LITE_EDITION
      ? tr(
          `共 ${total} 封邮件`,
          `${total} ${total === 1 ? 'email' : 'emails'}`
        )
      : tr(
          `共 ${total} 封往来消息`,
          `${total} ${total === 1 ? 'message' : 'messages'}`
        );
    headerSubtitle = activeChat.senderAddress
      ? `${activeChat.senderAddress} · ${crossHint}${totalSummary}`
      : `${crossHint}${totalSummary}`;
    avatarSeed = activeChat.senderKey;
  }

  const grad = getAvatarGradient(avatarSeed);
  const initials = getAvatarInitials(headerTitle, avatarSeed);

  return (
    <main className="flex-1 min-w-0 h-full flex flex-col relative tg-chat-wallpaper safe-area-top">
      {/* Telegram 聊天室顶栏 */}
      <header className="h-14 px-3 sm:px-5 bg-white/95 dark:bg-[#17212b]/95 backdrop-blur-md border-b border-slate-200/80 dark:border-[#0e1621] flex items-center justify-between gap-2 shrink-0 z-10">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={onBackMobile}
            title={tr('返回会话列表', 'Back to chats')}
            className="md:hidden p-1.5 -ml-1 rounded-full text-slate-600 dark:text-[#8fa2b7] hover:bg-slate-100 dark:hover:bg-[#232e3c] cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          {isOTPBot ? (
            <div className="w-9 h-9 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-2xs shrink-0">
              <KeyRound className="w-4 h-4" />
            </div>
          ) : (
            <div
              className={`w-9 h-9 rounded-full bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-xs shadow-2xs shrink-0`}
            >
              {initials}
            </div>
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-sm font-semibold text-slate-900 dark:text-white truncate leading-tight">
                {headerTitle}
              </span>
              {currentSenderThread?.is_muted && (
                <BellOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              )}
              {activeChat.kind === 'sender' &&
                accountScopeId > 0 &&
                onChangeAccountScope && (
                  <button
                    type="button"
                    onClick={() => onChangeAccountScope(0)}
                    title={tr(
                      '点击取消单邮箱过滤，查看全部收件箱的聚合对话',
                      'Clear single-mailbox filter and show all mailboxes'
                    )}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#3390ec]/12 hover:bg-[#3390ec]/20 text-[#2481cc] dark:bg-[#3390ec]/25 dark:text-[#7cc4ff] text-[10px] font-medium shrink-0 cursor-pointer"
                  >
                    <Filter className="w-2.5 h-2.5" />
                    <span className="max-w-[110px] truncate">
                      {accounts.find((a) => a.id === accountScopeId)
                        ?.display_name ||
                        accounts
                          .find((a) => a.id === accountScopeId)
                          ?.email.split('@')[0] ||
                        tr('单邮箱过滤', 'Filtered')}
                    </span>
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-[#7f91a4] truncate mt-0.5">
              {headerSubtitle}
            </div>
          </div>
        </div>

        {/* 顶栏右侧动作组 */}
        <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
          {latestOTPMessage && (
            <button
              onClick={() =>
                handleCopyTextWithKey(latestOTPMessage.otp_code, 'header')
              }
              title={tr('一键复制本会话最新验证码', 'Copy latest OTP in this chat')}
              className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 sm:py-1.5 rounded-full text-[11px] sm:text-xs font-mono font-semibold transition-colors cursor-pointer ${
                copiedId === 'header'
                  ? 'bg-emerald-600 text-white'
                  : 'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:bg-emerald-500/20 dark:text-emerald-300'
              }`}
            >
              {copiedId === 'header' ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>
                    {tr(
                      `已复制 ${latestOTPMessage.otp_code}`,
                      `Copied ${latestOTPMessage.otp_code}`
                    )}
                  </span>
                </>
              ) : (
                <>
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>{latestOTPMessage.otp_code}</span>
                </>
              )}
            </button>
          )}

          {activeChat.kind === 'sender' && (
            <>
              <button
                onClick={() =>
                  onPrefAction(
                    activeChat.senderKey,
                    currentSenderThread?.is_pinned ? 'unpin' : 'pin'
                  )
                }
                title={
                  currentSenderThread?.is_pinned
                    ? tr('取消置顶', 'Unpin chat')
                    : tr('置顶此对话', 'Pin chat')
                }
                className={`p-2 rounded-full transition-colors cursor-pointer ${
                  currentSenderThread?.is_pinned
                    ? 'text-[#3390ec] bg-[#3390ec]/12'
                    : 'text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c]'
                }`}
              >
                {currentSenderThread?.is_pinned ? (
                  <PinOff className="w-4 h-4" />
                ) : (
                  <Pin className="w-4 h-4" />
                )}
              </button>

              <button
                onClick={() =>
                  onPrefAction(
                    activeChat.senderKey,
                    currentSenderThread?.is_muted ? 'unmute' : 'mute'
                  )
                }
                title={
                  currentSenderThread?.is_muted
                    ? tr('取消静音通知', 'Unmute notifications')
                    : tr(
                        '静音此发件人新信通知',
                        'Mute notifications for this sender'
                      )
                }
                className={`p-2 rounded-full transition-colors cursor-pointer ${
                  currentSenderThread?.is_muted
                    ? 'text-amber-500 bg-amber-500/12'
                    : 'text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c]'
                }`}
              >
                {currentSenderThread?.is_muted ? (
                  <Bell className="w-4 h-4" />
                ) : (
                  <BellOff className="w-4 h-4" />
                )}
              </button>

              <button
                onClick={() =>
                  onPrefAction(
                    activeChat.senderKey,
                    currentSenderThread?.is_archived ? 'unarchive' : 'archive'
                  )
                }
                title={
                  currentSenderThread?.is_archived
                    ? tr('移出归档夹', 'Unarchive chat')
                    : tr('归档折叠此发件人', 'Archive this sender')
                }
                className="p-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
              >
                {currentSenderThread?.is_archived ? (
                  <ArchiveRestore className="w-4 h-4 text-[#3390ec]" />
                ) : (
                  <Archive className="w-4 h-4" />
                )}
              </button>
            </>
          )}

          <button
            onClick={() => {
              if (searchBarOpen && chatSearch) {
                onChatSearchChange('');
              }
              setSearchBarOpen((v) => !v);
            }}
            title={tr('在当前对话中搜索', 'Search in this chat')}
            className={`p-2 rounded-full transition-colors cursor-pointer ${
              searchBarOpen || chatSearch
                ? 'bg-[#3390ec]/15 text-[#3390ec] dark:text-[#6ab2f2]'
                : 'text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c]'
            }`}
          >
            <Search className="w-4 h-4" />
          </button>

          <button
            onClick={onMarkChatAllRead}
            title={tr(
              '将本对话全部邮件标为已读',
              'Mark all messages in this chat as read'
            )}
            className="p-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
          >
            <CheckCheck className="w-4 h-4" />
          </button>

          {channelAccount && (
            <>
              <button
                onClick={() => onSyncAccount(channelAccount!.id)}
                title={tr('立即同步此邮箱频道', 'Sync this mailbox channel now')}
                className="p-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
              >
                <RefreshCw
                  className={`w-4 h-4 ${
                    channelAccount.status === 'syncing'
                      ? 'animate-spin text-[#3390ec]'
                      : ''
                  }`}
                />
              </button>
              <button
                onClick={() => onEditAccount(channelAccount!)}
                title={tr('修改该邮箱频道连接配置', 'Configure mailbox connection')}
                className="p-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#232e3c] transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            </>
          )}
        </div>
      </header>

      {/* 会话内展开式搜索条 */}
      {(searchBarOpen || chatSearch) && (
        <div className="px-4 py-2 bg-white/95 dark:bg-[#17212b]/95 border-b border-slate-200/80 dark:border-[#0e1621] flex items-center gap-2 shrink-0 z-10">
          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <input
            type="text"
            value={chatSearch}
            onChange={(e) => onChatSearchChange(e.target.value)}
            placeholder={tr(
              '在当前对话内搜索关键字或验证码...',
              'Search keywords or OTPs in this chat...'
            )}
            autoFocus
            className="flex-1 text-xs bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#6c7883] outline-none"
          />
          {chatSearch && (
            <button
              onClick={() => onChatSearchChange('')}
              className="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
            >
              {tr('清空', 'Clear')}
            </button>
          )}
          <button
            onClick={() => {
              onChatSearchChange('');
              setSearchBarOpen(false);
            }}
            title={tr('关闭搜索', 'Close search')}
            className="p-1 rounded hover:bg-slate-100 dark:hover:bg-[#232e3c] text-slate-400 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 聊天气泡正序滚动主视口 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-3 sm:px-6 lg:px-10 py-4 space-y-2.5"
      >
        <div className="max-w-3xl mx-auto space-y-3">
          {orderedMessages.length < total && (
            <div className="flex justify-center pb-1">
              <button
                disabled={loadingOlder}
                onClick={handleClickLoadOlder}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-black/25 hover:bg-black/35 dark:bg-[#182533]/90 dark:hover:bg-[#203142] backdrop-blur-md text-white text-xs font-medium shadow-xs transition-colors cursor-pointer"
              >
                {loadingOlder ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ArrowUp className="w-3.5 h-3.5" />
                )}
                <span>
                  {loadingOlder
                    ? tr('正在拉取更早邮件...', 'Loading older messages...')
                    : tr(
                        `加载更早历史消息（已显示 ${orderedMessages.length} / ${total}）`,
                        `Load older messages (showing ${orderedMessages.length} of ${total})`
                      )}
                </span>
              </button>
            </div>
          )}

          {loading && orderedMessages.length === 0 ? (
            <div className="py-16 flex justify-center">
              <div className="px-4 py-2 rounded-full bg-black/25 dark:bg-[#182533]/90 text-white text-xs backdrop-blur-md">
                {tr('正在读取对话消息流...', 'Loading messages...')}
              </div>
            </div>
          ) : orderedMessages.length === 0 ? (
            <div className="py-16 flex justify-center">
              <div className="px-5 py-3 rounded-2xl bg-black/25 dark:bg-[#182533]/90 text-white text-xs backdrop-blur-md">
                {tr('当前会话暂无邮件消息', 'No messages in this chat yet')}
              </div>
            </div>
          ) : (
            orderedMessages.map((msg, idx) => {
              const prevMsg = idx > 0 ? orderedMessages[idx - 1] : null;
              const showDateDivider =
                !prevMsg ||
                getDayKey(prevMsg.received_at) !== getDayKey(msg.received_at);

              const isOutbound = msg.direction === 'outbound';
              const showSenderHeader =
                !isOutbound &&
                (activeChat.kind === 'channel' || activeChat.kind === 'otp_bot');

              const isTranslatedOpen = Boolean(translatedOpenIds[msg.id]);
              const isTranslating = Boolean(translatingIds[msg.id]);
              const transErr = translateErrById[msg.id];

              const resolvedPlainText =
                fullTextById[msg.id] !== undefined
                  ? fullTextById[msg.id]
                  : msg.text_body;
              const rawBody = normalizeBubbleText(
                isTranslatedOpen && msg.translated_body
                  ? msg.translated_body
                  : resolvedPlainText,
                msg.snippet
              );
              const lineCount = rawBody ? rawBody.split('\n').length : 0;
              const isLongText =
                rawBody.length > COLLAPSE_CHAR_LIMIT ||
                lineCount > COLLAPSE_LINE_LIMIT ||
                msg.text_truncated;
              const expanded = Boolean(expandedIds[msg.id]);
              const displayedText =
                isLongText && !expanded
                  ? rawBody
                      .split('\n')
                      .slice(0, COLLAPSE_LINE_LIMIT)
                      .join('\n')
                      .slice(0, COLLAPSE_CHAR_LIMIT)
                      .trimEnd() + '…'
                  : rawBody;

              const isCopiedOTP = copiedId === msg.id;
              const isCopiedVerify = copiedId === `verify:${msg.id}`;

              return (
                <React.Fragment key={msg.id}>
                  {showDateDivider && (
                    <div className="flex justify-center my-2 select-none">
                      <span className="px-3 py-0.5 rounded-full bg-black/25 dark:bg-[#182533]/85 backdrop-blur-xs text-white text-[11px] font-medium shadow-2xs">
                        {formatTGDatePill(msg.received_at)}
                      </span>
                    </div>
                  )}

                  {/* 左收右发双向 Telegram 聊天气泡 */}
                  <div
                    className={`flex items-end gap-2 group ${
                      isOutbound ? 'justify-end' : 'justify-start'
                    }`}
                  >
                    <div
                      className={`relative w-full max-w-[650px] px-3.5 py-2.5 shadow-xs border transition-colors ${
                        isOutbound
                          ? 'rounded-2xl rounded-br-sm bg-[#eeffde] dark:bg-[#2b5278] border-emerald-200/70 dark:border-[#396896]'
                          : !msg.is_read
                          ? 'rounded-2xl rounded-bl-sm bg-white dark:bg-[#182533] border-[#3390ec]/55 dark:border-[#3390ec]/60 ring-1 ring-[#3390ec]/15'
                          : 'rounded-2xl rounded-bl-sm bg-white dark:bg-[#182533] border-black/5 dark:border-white/5'
                      }`}
                    >
                      {/* 气泡首行：发言人 / 发收账号徽章 */}
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="min-w-0 flex items-center gap-1.5">
                          {isOutbound ? (
                            <span className="text-[11px] font-semibold text-emerald-700 dark:text-[#9bd4ff] truncate">
                              {tr('我', 'Me')} ({msg.account_email}) →{' '}
                              {msg.to_address}
                            </span>
                          ) : showSenderHeader ? (
                            <span className="text-xs font-semibold text-[#2481cc] dark:text-[#6ab2f2] truncate">
                              {msg.from_name ||
                                msg.from_address ||
                                tr('未知发件人', 'Unknown sender')}
                              {msg.from_name && msg.from_address && (
                                <span className="font-normal text-[11px] text-slate-400 dark:text-[#6c7883] ml-1">
                                  &lt;{msg.from_address}&gt;
                                </span>
                              )}
                            </span>
                          ) : (
                            <span className="text-[11px] font-medium text-[#2481cc] dark:text-[#6ab2f2] truncate">
                              {msg.from_name || msg.from_address}
                            </span>
                          )}
                        </div>

                        {!isOutbound && (
                          <div className="flex items-center gap-1 shrink-0">
                            {msg.mailbox &&
                              msg.mailbox.toUpperCase() !== 'INBOX' && (
                                <span
                                  title={tr(
                                    `垃圾箱巡检发现 (${msg.mailbox})`,
                                    `Found in spam/junk folder (${msg.mailbox})`
                                  )}
                                  className="px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-medium"
                                >
                                  {tr('垃圾箱', 'Spam')}
                                </span>
                              )}
                            {activeChat.kind !== 'channel' && (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyTextWithKey(
                                      msg.account_email,
                                      `acc:${msg.id}`
                                    )
                                  }
                                  title={tr(
                                    `收件邮箱: ${msg.account_email}（点击一键复制邮箱地址）`,
                                    `Recipient mailbox: ${msg.account_email} (Click to copy)`
                                  )}
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium max-w-[185px] truncate transition-colors cursor-pointer ${
                                    copiedId === `acc:${msg.id}`
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#243447] dark:hover:bg-[#2d4057] text-slate-600 dark:text-[#9ab1c7]'
                                  }`}
                                >
                                  {copiedId === `acc:${msg.id}` ? (
                                    <>
                                      <Check className="w-2.5 h-2.5 shrink-0" />
                                      <span className="truncate">
                                        {tr(
                                          `已复制 ${msg.account_email}`,
                                          `Copied ${msg.account_email}`
                                        )}
                                      </span>
                                    </>
                                  ) : (
                                    <>
                                      <span
                                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                          msg.account_provider === 'gmail'
                                            ? 'bg-rose-500'
                                            : msg.account_provider === 'qq'
                                            ? 'bg-sky-500'
                                            : 'bg-amber-500'
                                        }`}
                                      />
                                      <span className="truncate">
                                        {msg.account_name || msg.account_email}
                                      </span>
                                    </>
                                  )}
                                </button>

                                {activeChat.kind === 'sender' &&
                                  accounts.length > 1 &&
                                  onChangeAccountScope && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onChangeAccountScope(
                                          accountScopeId === msg.account_id
                                            ? 0
                                            : msg.account_id
                                        )
                                      }
                                      title={
                                        accountScopeId === msg.account_id
                                          ? tr(
                                              '恢复显示全部邮箱收到的消息',
                                              'Show messages from all mailboxes'
                                            )
                                          : tr(
                                              `仅筛选 ${msg.account_email} 在此对话中的邮件`,
                                              `Only show messages for ${msg.account_email} in this chat`
                                            )
                                      }
                                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                                        accountScopeId === msg.account_id
                                          ? 'bg-[#3390ec] text-white'
                                          : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#243447] dark:hover:bg-[#2d4057] text-slate-500 dark:text-[#8fa2b7]'
                                      }`}
                                    >
                                      <Filter className="w-2.5 h-2.5" />
                                    </button>
                                  )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* 邮件主题 */}
                      <div className="text-[13.5px] font-semibold text-slate-900 dark:text-white leading-snug break-words">
                        {isTranslatedOpen && msg.translated_subject
                          ? msg.translated_subject
                          : msg.subject || tr('（无主题）', '(No subject)')}
                      </div>
                      {isTranslatedOpen &&
                        msg.translated_subject &&
                        msg.subject &&
                        msg.translated_subject !== msg.subject && (
                          <div className="text-[11px] text-slate-400 dark:text-[#9ab1c7] mt-0.5 break-words">
                            {tr('原题:', 'Original:')} {msg.subject}
                          </div>
                        )}

                      {/* 纯文本正文 */}
                      {displayedText && (
                        <div className="mt-1.5 text-[13px] text-slate-700 dark:text-[#e6eff7] leading-relaxed whitespace-pre-wrap break-words">
                          {renderLinkedText(displayedText)}
                        </div>
                      )}

                      {isLongText && (
                        <div className="mt-1 flex items-center gap-3">
                          <button
                            onClick={async () => {
                              const nextExpanded = !expanded;
                              setExpandedIds((prev) => ({
                                ...prev,
                                [msg.id]: nextExpanded,
                              }));
                              if (
                                nextExpanded &&
                                msg.text_truncated &&
                                fullTextById[msg.id] === undefined &&
                                !loadingFullTextIds[msg.id]
                              ) {
                                setLoadingFullTextIds((prev) => ({
                                  ...prev,
                                  [msg.id]: true,
                                }));
                                try {
                                  const detail = await api.getMessage(
                                    msg.id,
                                    false
                                  );
                                  if (detail.text_body) {
                                    setFullTextById((prev) => ({
                                      ...prev,
                                      [msg.id]: detail.text_body,
                                    }));
                                  }
                                } catch {
                                  // 保持已有文本展示
                                } finally {
                                  setLoadingFullTextIds((prev) => ({
                                    ...prev,
                                    [msg.id]: false,
                                  }));
                                }
                              }
                            }}
                            className="text-xs font-medium text-[#2481cc] dark:text-[#7cc4ff] hover:underline cursor-pointer"
                          >
                            {loadingFullTextIds[msg.id]
                              ? tr('正在加载全文…', 'Loading full text…')
                              : expanded
                              ? tr('收起正文 ▴', 'Collapse ▴')
                              : tr('展开全部正文 ▾', 'Show full text ▾')}
                          </button>
                          {msg.has_html && (
                            <button
                              onClick={() => onOpenHTMLModal(msg)}
                              className="text-xs font-medium text-[#2481cc] dark:text-[#7cc4ff] hover:underline cursor-pointer"
                            >
                              {tr('打开完整富文本排版 ↗', 'Open full HTML view ↗')}
                            </button>
                          )}
                        </div>
                      )}

                      {transErr && (
                        <div className="mt-1.5 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-[11px] text-rose-600 dark:text-rose-300">
                          {transErr}
                        </div>
                      )}

                      {/* Telegram Bot 风格验证码卡片 */}
                      {msg.otp_code && (
                        <div className="mt-2.5 rounded-xl overflow-hidden border border-emerald-200/90 dark:border-emerald-800/60 bg-emerald-50/85 dark:bg-emerald-950/40">
                          <div className="px-3 py-2 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <KeyRound className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              <span className="text-xs text-emerald-800 dark:text-emerald-300 font-medium">
                                {tr('验证码', 'Verification Code')}
                              </span>
                            </div>
                            <span className="font-mono text-base font-bold tracking-widest text-emerald-950 dark:text-emerald-100 select-all">
                              {msg.otp_code}
                            </span>
                          </div>
                          <button
                            onClick={() =>
                              handleCopyTextWithKey(msg.otp_code, msg.id)
                            }
                            className={`w-full py-1.5 text-xs font-semibold flex items-center justify-center gap-1.5 border-t transition-colors cursor-pointer ${
                              isCopiedOTP
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 border-emerald-200/80 dark:border-emerald-800/60'
                            }`}
                          >
                            {isCopiedOTP ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                <span>
                                  {tr(
                                    `已复制验证码 ${msg.otp_code}`,
                                    `Copied OTP ${msg.otp_code}`
                                  )}
                                </span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                <span>
                                  {tr(
                                    `点击复制验证码 ${msg.otp_code}`,
                                    `Click to copy OTP ${msg.otp_code}`
                                  )}
                                </span>
                              </>
                            )}
                          </button>
                        </div>
                      )}

                      {/* Magic Link 确认/激活链接双按钮卡片（支持直开或复制给指纹浏览器） */}
                      {msg.verify_url && (
                        <div className="mt-2 grid grid-cols-5 gap-1.5">
                          <a
                            href={msg.verify_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="col-span-3 py-1.5 px-3 rounded-xl bg-[#3390ec]/12 hover:bg-[#3390ec]/20 dark:bg-[#3390ec]/25 dark:hover:bg-[#3390ec]/35 text-[#1f78d1] dark:text-[#7cc4ff] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <Link2 className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              {tr('打开确认/验证链接', 'Open verification link')}
                            </span>
                            <ExternalLink className="w-3 h-3 shrink-0 opacity-80" />
                          </a>

                          <button
                            type="button"
                            onClick={() =>
                              handleCopyTextWithKey(
                                msg.verify_url!,
                                `verify:${msg.id}`
                              )
                            }
                            title={tr(
                              '复制确认链接（方便粘贴至防关联或无痕浏览器打开）',
                              'Copy verification link (for pasting into incognito or anti-detect browsers)'
                            )}
                            className={`col-span-2 py-1.5 px-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                              isCopiedVerify
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#233344] dark:hover:bg-[#2b3f54] text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {isCopiedVerify ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                <span>{tr('已复制链接', 'Link copied')}</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                <span>
                                  {tr('复制验证链接', 'Copy verify link')}
                                </span>
                              </>
                            )}
                          </button>
                        </div>
                      )}

                      {/* 附件列表 */}
                      {msg.attachments.length > 0 && (
                        <div className="mt-2 space-y-1.5">
                          {msg.attachments.map((att) => (
                            <a
                              key={att.id}
                              href={`/api/messages/${msg.id}/attachments/${att.id}`}
                              download={att.filename}
                              className="flex items-center gap-2.5 p-2 rounded-xl bg-black/5 hover:bg-black/8 dark:bg-black/20 dark:hover:bg-black/30 transition-colors"
                            >
                              <div className="w-9 h-9 rounded-full bg-[#3390ec] text-white flex items-center justify-center shrink-0">
                                <Download className="w-4 h-4" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                                  {att.filename}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-[#9ab1c7]">
                                  {formatTGBytes(att.size)} ·{' '}
                                  {tr('点击下载附件', 'Click to download')}
                                </div>
                              </div>
                            </a>
                          ))}
                        </div>
                      )}

                      {/* 气泡底栏 */}
                      <div className="mt-2 pt-1.5 border-t border-black/5 dark:border-white/10 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          {!IS_LITE_EDITION && !isOutbound && (
                            <button
                              disabled={isTranslating}
                              onClick={() => handleToggleBubbleTranslate(msg)}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                                isTranslatedOpen
                                  ? 'bg-[#3390ec] text-white'
                                  : 'text-slate-500 hover:bg-black/5 dark:text-[#9ab1c7] dark:hover:bg-white/10'
                              }`}
                            >
                              {isTranslating ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Languages className="w-3 h-3" />
                              )}
                              <span>
                                {isTranslatedOpen
                                  ? tr('原文', 'Original')
                                  : tr('译', 'Translate')}
                              </span>
                            </button>
                          )}

                          <button
                            onClick={() => onOpenHTMLModal(msg)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-slate-500 hover:bg-black/5 dark:text-[#9ab1c7] dark:hover:bg-white/10 transition-colors cursor-pointer"
                          >
                            {msg.has_html ? (
                              <ExternalLink className="w-3 h-3" />
                            ) : (
                              <FileText className="w-3 h-3" />
                            )}
                            <span>
                              {msg.has_html
                                ? tr('原信排版', 'Original HTML')
                                : tr('详情', 'Details')}
                            </span>
                          </button>

                          <button
                            onClick={() => onToggleStar(msg)}
                            title={
                              msg.is_starred
                                ? tr('取消星标', 'Unstar')
                                : tr('加星标', 'Star')
                            }
                            className="p-1 rounded-md text-slate-400 hover:text-amber-400 hover:bg-black/5 dark:text-[#9ab1c7] dark:hover:bg-white/10 transition-colors cursor-pointer"
                          >
                            <Star
                              className={`w-3.5 h-3.5 ${
                                msg.is_starred
                                  ? 'fill-amber-400 text-amber-400'
                                  : ''
                              }`}
                            />
                          </button>

                          {!isOutbound && (
                            <button
                              onClick={() => onToggleRead(msg)}
                              title={
                                msg.is_read
                                  ? tr('标为未读', 'Mark as unread')
                                  : tr('标为已读', 'Mark as read')
                              }
                              className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-black/5 dark:text-[#9ab1c7] dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer"
                            >
                              {msg.is_read ? (
                                <Mail className="w-3.5 h-3.5" />
                              ) : (
                                <MailOpen className="w-3.5 h-3.5 text-[#3390ec]" />
                              )}
                            </button>
                          )}

                          <button
                            onClick={() => onDeleteMessage(msg)}
                            title={tr('删除此消息', 'Delete message')}
                            className="p-1 rounded-md text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:text-[#9ab1c7] dark:hover:text-rose-300 dark:hover:bg-rose-950/30 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="flex items-center gap-1 text-[11px] text-slate-400 dark:text-[#9ab1c7] select-none ml-auto">
                          <span>{formatTGBubbleTime(msg.received_at)}</span>
                          {msg.is_read || isOutbound ? (
                            <span
                              title={
                                isOutbound
                                  ? tr('已通过 SMTP 发出', 'Sent via SMTP')
                                  : tr('已读', 'Read')
                              }
                              className="inline-flex items-center"
                            >
                              <CheckCheck
                                className={`w-3.5 h-3.5 ${
                                  isOutbound
                                    ? 'text-emerald-600 dark:text-[#7cc4ff]'
                                    : 'text-[#3390ec] dark:text-[#6ab2f2]'
                                }`}
                              />
                            </span>
                          ) : (
                            <span
                              title={tr('未读新消息', 'Unread message')}
                              className="inline-flex items-center gap-0.5 text-[#3390ec] font-semibold"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </React.Fragment>
              );
            })
          )}
        </div>
      </div>

      {/* 右下角悬浮「回到底部 ↓」按钮 */}
      {(showScrollBottom || newBelowCount > 0) && (
        <button
          onClick={() => scrollToBottom(true)}
          title={tr('回到底部最新消息', 'Jump to latest message')}
          className="absolute right-5 bottom-20 z-20 w-10 h-10 rounded-full bg-white dark:bg-[#243447] text-slate-700 dark:text-white shadow-lg border border-slate-200/80 dark:border-[#32465e] flex items-center justify-center hover:scale-105 transition-transform cursor-pointer"
        >
          <ArrowDown className="w-4 h-4" />
          {newBelowCount > 0 && (
            <span className="absolute -top-1.5 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#3390ec] text-white text-[10px] font-bold flex items-center justify-center">
              {newBelowCount}
            </span>
          )}
        </button>
      )}

      {/* 底部：纯收件/验证码 Bot 快捷栏 vs 完整版联系人/频道真·Telegram SMTP 回信输入栏 */}
      {isOTPBot || IS_LITE_EDITION ? (
        <footer className="min-h-13 px-3 sm:px-6 py-2 safe-area-bottom bg-white/95 dark:bg-[#17212b]/95 backdrop-blur-md border-t border-slate-200/80 dark:border-[#0e1621] shrink-0">
          <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 text-xs text-slate-500 dark:text-[#8fa2b7]">
              {isOTPBot && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 text-[11px] font-semibold shrink-0">
                  <KeyRound className="w-3 h-3" />
                  <span>{tr('验证码聚合', 'OTP Feed')}</span>
                </span>
              )}
              <span className="truncate text-[11px] text-slate-500 dark:text-[#7f91a4]">
                {isOTPBot
                  ? orderedMessages.length < total
                    ? tr(
                        `已显示 ${orderedMessages.length} / ${total} 条验证码`,
                        `Showing ${orderedMessages.length} of ${total} OTPs`
                      )
                    : tr(
                        `共 ${total} 条验证码`,
                        `${total} ${total === 1 ? 'OTP' : 'OTPs'} total`
                      )
                  : orderedMessages.length < total
                  ? tr(
                      `已显示 ${orderedMessages.length} / ${total} 封邮件`,
                      `Showing ${orderedMessages.length} of ${total} emails`
                    )
                  : tr(
                      `共 ${total} 封邮件`,
                      `${total} ${total === 1 ? 'email' : 'emails'} total`
                    )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 ml-auto">
              {latestOTPMessage && (
                <button
                  type="button"
                  onClick={() =>
                    handleCopyTextWithKey(
                      latestOTPMessage.otp_code,
                      'footer_otp'
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  {copiedId === 'footer_otp' ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>
                        {tr(
                          `已复制 ${latestOTPMessage.otp_code}`,
                          `Copied ${latestOTPMessage.otp_code}`
                        )}
                      </span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>
                        {tr(
                          `复制最新码 ${latestOTPMessage.otp_code}`,
                          `Copy latest ${latestOTPMessage.otp_code}`
                        )}
                      </span>
                    </>
                  )}
                </button>
              )}

              {!latestOTPMessage && latestVerifyMessage?.verify_url && (
                <button
                  type="button"
                  onClick={() =>
                    handleCopyTextWithKey(
                      latestVerifyMessage.verify_url!,
                      'footer_verify'
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#3390ec] hover:bg-[#2881d8] text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  {copiedId === 'footer_verify' ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>{tr('已复制确认链接', 'Verify link copied')}</span>
                    </>
                  ) : (
                    <>
                      <Link2 className="w-3.5 h-3.5" />
                      <span>
                        {tr('复制最新确认链接', 'Copy latest verify link')}
                      </span>
                    </>
                  )}
                </button>
              )}

              {activeChat.kind === 'sender' && (
                <button
                  type="button"
                  onClick={() =>
                    onPrefAction(
                      activeChat.senderKey,
                      currentSenderThread?.is_muted ? 'unmute' : 'mute'
                    )
                  }
                  className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                    currentSenderThread?.is_muted
                      ? 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                      : 'bg-slate-100 hover:bg-slate-200/80 dark:bg-[#242f3d] dark:hover:bg-[#2c3a4b] text-slate-700 dark:text-[#b1c3d5]'
                  }`}
                >
                  {currentSenderThread?.is_muted ? (
                    <>
                      <Bell className="w-3.5 h-3.5" />
                      <span>{tr('开启通知', 'Unmute')}</span>
                    </>
                  ) : (
                    <>
                      <BellOff className="w-3.5 h-3.5" />
                      <span>{tr('静音对话', 'Mute chat')}</span>
                    </>
                  )}
                </button>
              )}

              {activeChat.kind === 'channel' && channelAccount && (
                <button
                  type="button"
                  onClick={() => onSyncAccount(channelAccount!.id)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200/80 dark:bg-[#242f3d] dark:hover:bg-[#2c3a4b] text-slate-700 dark:text-[#b1c3d5] text-xs font-medium transition-colors cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      channelAccount.status === 'syncing'
                        ? 'animate-spin text-[#3390ec]'
                        : ''
                    }`}
                  />
                  <span>{tr('同步频道', 'Sync channel')}</span>
                </button>
              )}

              {unreadInLoaded > 0 && (
                <button
                  type="button"
                  onClick={onMarkChatAllRead}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#3390ec]/12 text-[#2481cc] dark:bg-[#3390ec]/25 dark:text-[#6ab2f2] text-xs font-medium cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>{tr('全部已读', 'Mark all read')}</span>
                </button>
              )}
            </div>
          </div>
        </footer>
      ) : (
        <form
          onSubmit={handleSendReply}
          className="px-3 sm:px-6 pt-2.5 pb-2.5 safe-area-bottom bg-white/95 dark:bg-[#17212b]/95 backdrop-blur-md border-t border-slate-200/80 dark:border-[#0e1621] shrink-0"
        >
          <div className="max-w-3xl mx-auto space-y-1.5">
            {/* 发件号、收件人与主题微调条 */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-[#8fa2b7]">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span>{tr('发件号:', 'From:')}</span>
                <select
                  value={replyFromAccountId}
                  onChange={(e) =>
                    setReplyFromAccountId(Number(e.target.value))
                  }
                  className="max-w-[180px] px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#242f3d] text-slate-800 dark:text-slate-100 outline-none truncate"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
                </select>

                <span>→</span>
                <input
                  type="email"
                  value={replyToEmail}
                  onChange={(e) => setReplyToEmail(e.target.value)}
                  placeholder={tr('收件人邮箱...', 'Recipient email...')}
                  className="w-44 sm:w-52 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#242f3d] text-slate-800 dark:text-slate-100 outline-none focus:ring-1 focus:ring-[#3390ec]"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowSubjectInput((v) => !v)}
                className="text-[#2481cc] dark:text-[#6ab2f2] hover:underline cursor-pointer"
              >
                {showSubjectInput
                  ? tr('收起主题', 'Hide subject')
                  : tr('自定义主题', 'Custom subject')}
              </button>
            </div>

            {showSubjectInput && (
              <input
                type="text"
                value={replySubject}
                onChange={(e) => setReplySubject(e.target.value)}
                placeholder={tr(
                  '可选：填写邮件主题（留空默认 Re: 上一封主题）',
                  'Optional: Email subject (defaults to Re: previous subject)'
                )}
                className="w-full px-3 py-1.5 rounded-xl text-xs bg-slate-100 dark:bg-[#242f3d] text-slate-900 dark:text-white outline-none focus:ring-1 focus:ring-[#3390ec]"
              />
            )}

            {replyFiles.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {replyFiles.map((f, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-[#242f3d] text-[11px] text-slate-700 dark:text-slate-200"
                  >
                    <Paperclip className="w-3 h-3 text-[#3390ec]" />
                    <span className="max-w-[140px] truncate">{f.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setReplyFiles((prev) =>
                          prev.filter((_, i) => i !== idx)
                        )
                      }
                      title={tr('移除附件', 'Remove attachment')}
                      className="text-slate-400 hover:text-rose-500 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {sendErr && (
              <div className="text-[11px] text-rose-600 dark:text-rose-400">
                {sendErr}
              </div>
            )}

            {/* 主聊天输入行 */}
            <div className="flex items-end gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const picked = Array.from(e.target.files || []);
                  if (picked.length > 0) {
                    setReplyFiles((prev) => [...prev, ...picked]);
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title={tr('添加附件发送', 'Attach files')}
                className="p-2.5 rounded-full text-slate-500 hover:bg-slate-100 dark:text-[#8fa2b7] dark:hover:bg-[#242f3d] transition-colors shrink-0 cursor-pointer"
              >
                <Paperclip className="w-4 h-4" />
              </button>

              <textarea
                rows={1}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    handleSendReply();
                  }
                }}
                placeholder={tr(
                  '输入回信内容...（⌘+Enter 快捷发送）',
                  'Write a reply... (⌘+Enter to send)'
                )}
                className="flex-1 max-h-28 py-2 px-3.5 rounded-2xl bg-[#f1f3f5] dark:bg-[#242f3d] text-xs sm:text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#6c7883] outline-none focus:ring-1 focus:ring-[#3390ec] resize-none leading-relaxed"
              />

              <button
                type="submit"
                disabled={
                  sendingReply ||
                  (!replyText.trim() && replyFiles.length === 0)
                }
                title={tr('通过 SMTP 发送回信', 'Send reply via SMTP')}
                className="w-9 h-9 rounded-full bg-[#3390ec] hover:bg-[#2881d8] disabled:opacity-45 text-white flex items-center justify-center shadow-xs shrink-0 transition-all cursor-pointer"
              >
                {sendingReply ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Send className="w-4 h-4 -ml-0.5 translate-y-[0.5px]" />
                )}
              </button>
            </div>
          </div>
        </form>
      )}
    </main>
  );
};
